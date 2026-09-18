/**
 * Persisted suite for `src/webglQuadPacking.js` (3 importers).
 *
 * This module writes interleaved vertex attributes straight into typed arrays that the shaders read, so
 * the recovered facts are **layouts and orderings** — counts per vertex, the winding, which index advances
 * by how much — and almost none of them produce a wrong number when they are wrong. They produce a
 * plausible buffer that draws the wrong thing. That makes exact buffer contents the only useful assertion,
 * and this suite reads them back element by element.
 *
 * Four of the recoveries here are the reason it exists at all:
 *
 *  - **`writeQuadColours` and `writeQuadShadow` are corruption signature 12** — four channel writes
 *    replaced by decoder-table words. Their reconstruction is pinned channel by channel, with the alpha
 *    scaling on the fourth, because a version that wrote the channels in any other order would be
 *    indistinguishable on a grey fixture.
 *  - **The shadow buffer's fourth byte is a corner number, `0,1,2,2,1,3`** — the one part of that
 *    function that survived intact, and therefore the evidence for the winding used by *every* other
 *    write here. Asserted directly, and the position order `[0,2,4,4,2,6]` is asserted to agree with it.
 *  - **`packArc`'s primary-colour local was lost and resolved outward to the `shadowColour` parameter**,
 *    so as transcribed a forward-facing arc would draw in its encoded item id. The reconstruction is
 *    pinned by the case below that packs an arc with a non-negative offset and checks the colour buffer
 *    holds the *fill* colour, not the shadow colour.
 *  - **`writeArcCore`'s sign-and-magnitude encoding**, `n, n+1, -n, -n, n+1, -(n+1)`, which is how one
 *    attribute carries both the segment index and which edge of the ribbon a vertex is on. Asserted for
 *    all four segments, including the deliberate **gaps**: only components 0 and 1 of each vertex's three
 *    floats are written, and the third is left untouched. A dense fill would look tidier and would
 *    corrupt the stride.
 *
 * Two behaviours are pinned as-written with the discrepancy noted rather than resolved:
 *
 *  - `packQuad`'s doc comment says the radius is zeroed when `isFilled` is false; the code tests
 *    `!colour`. The two coincide at every call site in `packCircle`, so nothing is observably wrong, but
 *    the guard asserted below is the one in the code.
 *  - `shouldRebuildItem` **decrements the dirty counter on every call**, including when it had already
 *    answered true for another reason, and it decrements past zero into negative territory. It is a
 *    countdown, not a flag, and clamping it — which reads like an obvious fix — would change how long an
 *    item stays dirty for.
 *
 * Run: node core-webgl-quad-packing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  shouldRebuildItem, shadowColourFor,
  writeQuadColours, writeQuadShadow, writeQuadPositions, writeQuadTexture,
  packQuad, packCircle,
  writeArcShadow, writeArcCore, writeArcPositions, writeArcColours,
  packArc, packArcPrimitive,
  ARC_SEGMENTS, ARC_SEGMENT_VERTICES, DEFAULT_ARC_COLOUR, LINE_TYPE,
  OPAQUE_WHITE, QUAD_VERTICES, TRANSPARENT_BLACK, TRANSPARENT_WHITE,
} from '../src/webgl/webglQuadPacking.js';
import { transformRectByAnchor } from '../src/geometry/anchorTransforms.js';

/**
 * A buffer set: generously sized typed arrays plus the write cursors the module advances.
 *
 * Real arrays rather than recording proxies, because the point is what ends up in the buffer at what
 * offset — a proxy would let a suite pass while the stride was wrong.
 */
const buffersOf = ({ start = 0 } = {}) => ({
  colourData: new Float32Array(512),
  shadowData: new Float32Array(512),
  positionData: new Float32Array(512),
  textureData: new Float32Array(1024),
  coreData: new Float32Array(512),
  colourIndex: start,
  shadowIndex: start,
  positionIndex: start,
  textureIndex: start,
  coreIndex: start,
});

/** The first `count` elements of a typed array, as a plain array, for readable diffs. */
const head = (data, count, from = 0) => Array.from(data.subarray(from, from + count));

// --- the exported counts and constants -------------------------------------------------------------
{
  // Every count here is a stride the shaders depend on, so they are asserted as values rather than
  // derived. A quad is SIX vertices -- two triangles, never four with an index buffer, because the
  // triangle shader draws with `drawArrays`.
  assert.strictEqual(QUAD_VERTICES, 6);
  assert.strictEqual(ARC_SEGMENT_VERTICES, 6, 'an arc segment is a quad like any other');
  assert.strictEqual(ARC_SEGMENTS, 4, 'four segments keeps the outer edge smooth at link widths');
  assert.strictEqual(ARC_SEGMENTS * ARC_SEGMENT_VERTICES, 24, 'so an arc is 24 vertices');

  assert.deepStrictEqual(TRANSPARENT_BLACK, [0, 0, 0, 0]);
  assert.deepStrictEqual(OPAQUE_WHITE, [255, 255, 255, 255]);
  // White with ZERO alpha, which is a different thing from transparent black once anything blends it.
  assert.deepStrictEqual(TRANSPARENT_WHITE, [255, 255, 255, 0]);
  assert.notDeepStrictEqual(TRANSPARENT_WHITE, TRANSPARENT_BLACK);
  assert.deepStrictEqual(DEFAULT_ARC_COLOUR, [145, 146, 149, 255]);
}
{
  // LINE TYPES START AT 2. The shaders reserve 0 and 1: the fragment shader tests `lineType >= 5` for
  // an arrowhead and `>= 1.5` for "dashed or beyond", so solid is 1 and unset is 0. A table starting at
  // 0 or 1 would make dashed lines read as solid, which is the whole reason the offset exists.
  assert.deepStrictEqual({ ...LINE_TYPE }, { dashed: 2, dotted: 3, flow: 4 });
  Object.values(LINE_TYPE).forEach(value => assert.ok(value >= 2, 'every style is at least 2'));
  assert.strictEqual(LINE_TYPE.solid, undefined,
    'solid is NOT in the table -- it is the `|| 1` fallback at the call site');
  assert.strictEqual(LINE_TYPE.none, undefined);
}

// --- shouldRebuildItem: a countdown, not a flag ----------------------------------------------------
{
  // Three independent ways to qualify. Level 2 is a full rebuild and wins regardless.
  const item = () => ({ itemPrimitives: { dirty: 0 } });
  assert.strictEqual(shouldRebuildItem(item(), false, 2), true, 'a full rebuild');
  assert.strictEqual(shouldRebuildItem(item(), true, 0), true, 'the caller forcing it');
  assert.strictEqual(shouldRebuildItem({ itemPrimitives: { dirty: 1 } }, false, 0), true,
    'the item\'s own dirty counter');
  assert.strictEqual(shouldRebuildItem(item(), false, 0), false, 'and otherwise, no');
  assert.strictEqual(shouldRebuildItem(item(), false, 1), false,
    'level 1 alone is NOT a rebuild -- it is the positions-only level');
}
{
  // THE COUNTER IS DECREMENTED ON EVERY CALL, including when the answer was already true for another
  // reason. So an item marked dirty for 3 frames stays dirty for 3 frames of *asking*, and a forced
  // frame consumes one of them.
  const primitives = { dirty: 3 };
  const item = { itemPrimitives: primitives };
  assert.strictEqual(shouldRebuildItem(item, false, 0), true);
  assert.strictEqual(primitives.dirty, 2);
  assert.strictEqual(shouldRebuildItem(item, true, 2), true, 'forced, and level 2');
  assert.strictEqual(primitives.dirty, 1, 'and the counter still went down');
  assert.strictEqual(shouldRebuildItem(item, false, 0), true, 'one frame of dirtiness left');
  assert.strictEqual(primitives.dirty, 0);
  assert.strictEqual(shouldRebuildItem(item, false, 0), false, 'spent');
  // IT GOES NEGATIVE, and nothing clamps it. Harmless -- `> 0` keeps failing -- but a "fix" that
  // clamped at zero would be a behaviour change, so the drift is pinned.
  assert.strictEqual(primitives.dirty, -1);
  shouldRebuildItem(item, false, 0);
  shouldRebuildItem(item, false, 0);
  assert.strictEqual(primitives.dirty, -3);
  assert.strictEqual(shouldRebuildItem(item, false, 0), false, 'and stays false however far negative');
  // A large negative counter is still overridden by a full rebuild.
  assert.strictEqual(shouldRebuildItem(item, false, 2), true);
}

// --- shadowColourFor: transparent, never skipped ---------------------------------------------------
{
  // A hit-tested primitive with a shadow colour writes it.
  const colour = [1, 2, 3, 255];
  assert.strictEqual(
    shadowColourFor({ itemPrimitives: { isHitTested: true }, webglShadowColour: colour }), colour);
  // Everything else writes TRANSPARENT BLACK rather than being skipped: the vertices exist either way,
  // and skipping would leave whatever the buffer last held -- which is a stale item id, so an old
  // item would stay clickable after it went away.
  assert.strictEqual(
    shadowColourFor({ itemPrimitives: { isHitTested: false }, webglShadowColour: colour }),
    TRANSPARENT_BLACK, 'not hit-tested');
  assert.strictEqual(
    shadowColourFor({ itemPrimitives: { isHitTested: true } }), TRANSPARENT_BLACK, 'no colour');
  assert.strictEqual(shadowColourFor({}), TRANSPARENT_BLACK, 'no itemPrimitives at all');
  // The optional chain means a missing `itemPrimitives` is a fallback, not a throw -- which matters
  // because the shadow pass runs over primitives the item layer has not claimed.
  assert.doesNotThrow(() => shadowColourFor({ webglShadowColour: colour }));
  assert.strictEqual(shadowColourFor({ webglShadowColour: colour }), TRANSPARENT_BLACK);
}

// --- writeQuadColours: the recovered channel order -------------------------------------------------
{
  // FOUR CHANNELS PER VERTEX, SIX VERTICES, the alpha scaled and nothing else. Deliberately distinct
  // channel values so a permutation of the four writes cannot pass.
  const buffers = buffersOf();
  writeQuadColours(buffers, [10, 20, 30, 200], 0.5);
  assert.strictEqual(buffers.colourIndex, 24, '6 vertices x 4 channels');
  assert.deepStrictEqual(head(buffers.colourData, 24), [
    10, 20, 30, 100, 10, 20, 30, 100, 10, 20, 30, 100,
    10, 20, 30, 100, 10, 20, 30, 100, 10, 20, 30, 100,
  ], 'the same colour on all six vertices, alpha scaled');
  // Nothing past the quad is touched.
  assert.strictEqual(buffers.colourData[24], 0);
}
{
  // ONLY the alpha is scaled. That is what makes ghosting and background fades free: the colour is
  // untouched and a fading item needs no new colour computed. A version that scaled all four would
  // darken a fading item towards black instead of fading it.
  const buffers = buffersOf();
  writeQuadColours(buffers, [200, 100, 50, 100], 0.25);
  assert.deepStrictEqual(head(buffers.colourData, 4), [200, 100, 50, 25]);
  // Alpha 1 is the identity, and alpha 0 zeroes only the fourth channel.
  const opaque = buffersOf();
  writeQuadColours(opaque, [200, 100, 50, 100], 1);
  assert.deepStrictEqual(head(opaque.colourData, 4), [200, 100, 50, 100]);
  const invisible = buffersOf();
  writeQuadColours(invisible, [200, 100, 50, 100], 0);
  assert.deepStrictEqual(head(invisible.colourData, 4), [200, 100, 50, 0]);
}
{
  // A colourless quad falls back to OPAQUE WHITE, not to transparent -- an untinted texture has to come
  // through at full brightness, and white is the multiplicative identity in the shader.
  const buffers = buffersOf();
  writeQuadColours(buffers, undefined, 1);
  assert.deepStrictEqual(head(buffers.colourData, 4), [255, 255, 255, 255]);
  assert.deepStrictEqual(head(buffers.colourData, 4), OPAQUE_WHITE);
  // And the fallback's alpha is scaled like any other.
  const half = buffersOf();
  writeQuadColours(half, null, 0.5);
  assert.deepStrictEqual(head(half.colourData, 4), [255, 255, 255, 127.5]);
}
{
  // The cursor is RESUMED, not reset: consecutive quads pack end to end, which is the entire premise of
  // the buffer. Starting from a non-zero offset also proves nothing before the cursor is touched.
  const buffers = buffersOf({ start: 8 });
  writeQuadColours(buffers, [1, 1, 1, 1], 1);
  assert.strictEqual(buffers.colourIndex, 32);
  assert.deepStrictEqual(head(buffers.colourData, 8), [0, 0, 0, 0, 0, 0, 0, 0],
    'the region before the cursor is untouched');
  assert.strictEqual(buffers.colourData[8], 1);
  writeQuadColours(buffers, [2, 2, 2, 2], 1);
  assert.strictEqual(buffers.colourIndex, 56);
  assert.strictEqual(buffers.colourData[32], 2, 'the second quad starts where the first ended');
}

// --- writeQuadShadow: three channels plus the corner number ----------------------------------------
{
  // THREE channels, not four: the hit-test encoding is RGB only, which is also why the shadow
  // framebuffer is created as RGB. The fourth byte is the CORNER NUMBER, and its sequence survived the
  // corruption intact -- so it is the evidence for the winding every other write here follows.
  const buffers = buffersOf();
  writeQuadShadow(buffers, [7, 8, 9, 255]);
  assert.strictEqual(buffers.shadowIndex, 24);
  assert.deepStrictEqual(head(buffers.shadowData, 24), [
    7, 8, 9, 0,
    7, 8, 9, 1,
    7, 8, 9, 2,
    7, 8, 9, 2,
    7, 8, 9, 1,
    7, 8, 9, 3,
  ], 'RGB per vertex, plus the corner: 0,1,2,2,1,3');
  // The fourth channel of the supplied colour is IGNORED -- it is not an alpha here.
  const opaque = buffersOf();
  writeQuadShadow(opaque, [7, 8, 9, 0]);
  assert.deepStrictEqual(head(opaque.shadowData, 24), head(buffers.shadowData, 24));
}
{
  // THE WINDING, stated once and asserted against both writers.
  //
  // Corner numbering: 0 = top-left, 1 = top-right, 2 = bottom-left, 3 = bottom-right. The two triangles
  // are (0,1,2) and (2,1,3), which share the 1-2 diagonal.
  const buffers = buffersOf();
  writeQuadShadow(buffers, [0, 0, 0, 0]);
  const corners = [0, 1, 2, 3, 4, 5].map(vertex => buffers.shadowData[vertex * 4 + 3]);
  assert.deepStrictEqual(corners, [0, 1, 2, 2, 1, 3]);
  // Two triangles sharing an edge: vertices 2,3 are the same corner and 1,4 are the same corner.
  assert.strictEqual(corners[2], corners[3], 'bottom-left is the shared diagonal start');
  assert.strictEqual(corners[1], corners[4], 'top-right is the shared diagonal end');
  assert.deepStrictEqual(corners.slice(0, 3), [0, 1, 2], 'first triangle');
  assert.deepStrictEqual(corners.slice(3), [2, 1, 3], 'second triangle');
}
{
  // No shadow colour is transparent black, for the same reason as `shadowColourFor`.
  const buffers = buffersOf();
  writeQuadShadow(buffers, undefined);
  assert.deepStrictEqual(head(buffers.shadowData, 4), [0, 0, 0, 0]);
}

// --- writeQuadPositions: four floats per vertex, two paths -----------------------------------------
{
  // Each vertex is `x, y, width, anchorOffset`. The unanchored path writes the four corners
  // axis-aligned, in the shared winding, with the anchor sentinel -1.
  const buffers = buffersOf();
  writeQuadPositions(buffers, 10, 20, 30, 40, 2, -1, null, false);
  assert.strictEqual(buffers.positionIndex, 24, '6 vertices x 4 floats');
  assert.deepStrictEqual(head(buffers.positionData, 24), [
    10, 20, 2, -1,     // top-left
    30, 20, 2, -1,     // top-right
    10, 40, 2, -1,     // bottom-left
    10, 40, 2, -1,     // bottom-left again
    30, 20, 2, -1,     // top-right again
    30, 40, 2, -1,     // bottom-right
  ]);
}
{
  // THE POSITION ORDER AGREES WITH THE SHADOW BUFFER'S CORNER NUMBERS. Asserted as a cross-check
  // rather than as two independent literals, because these two writers are the pair that has to agree
  // and each looks self-consistent on its own.
  const positions = buffersOf();
  const shadow = buffersOf();
  writeQuadPositions(positions, 0, 0, 1, 1, 0, -1, null, false);
  writeQuadShadow(shadow, [0, 0, 0, 0]);
  // (x,y) of each corner number, in the unanchored layout: (x1,y1), (x2,y1), (x1,y2), (x2,y2).
  const cornerXY = [[0, 0], [1, 0], [0, 1], [1, 1]];
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    const corner = shadow.shadowData[vertex * 4 + 3];
    assert.deepStrictEqual(
      [positions.positionData[vertex * 4], positions.positionData[vertex * 4 + 1]],
      cornerXY[corner],
      `vertex ${vertex} sits at the corner the shadow buffer numbers it`,
    );
  }
}
{
  // WIDTH is per-vertex but constant, and a NEGATIVE width is meaningful -- `packQuad` uses the sign to
  // signal a dashed border to the shader. So it is written through verbatim, not clamped.
  const buffers = buffersOf();
  writeQuadPositions(buffers, 0, 0, 1, 1, -3, -1, null, false);
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    assert.strictEqual(buffers.positionData[vertex * 4 + 2], -3);
  }
}
{
  // UNANCHORED BUT ABSOLUTE, and ANCHORED BUT NOT ABSOLUTE, are both the axis-aligned path -- the
  // transform needs both conditions. The second case is the interesting one: the corners stay
  // axis-aligned and the ANCHOR'S BUFFER OFFSET is written into every vertex, so the *vertex shader*
  // resolves the position from the anchor texture. That is what makes panning an anchored layer free.
  const shapeList = { positionIndex: [-1, 99, 7] };
  const buffers = buffersOf();
  writeQuadPositions(buffers, 0, 0, 1, 1, 0, 2, shapeList, false);
  assert.deepStrictEqual(head(buffers.positionData, 4), [0, 0, 0, 7],
    'the anchor offset, not -1');
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    assert.strictEqual(buffers.positionData[vertex * 4 + 3], 7, 'on every vertex');
  }
  // Slot -1 means no anchor, and leaves the sentinel. `> -1` is the test, so 0 IS a valid slot.
  const none = buffersOf();
  writeQuadPositions(none, 0, 0, 1, 1, 0, -1, shapeList, false);
  assert.strictEqual(none.positionData[3], -1);
  const slotZero = buffersOf();
  writeQuadPositions(slotZero, 0, 0, 1, 1, 0, 0, shapeList, false);
  assert.strictEqual(slotZero.positionData[3], -1,
    'slot 0 is valid, but ITS OWN offset is -1 here, so the sentinel is written anyway');
}
{
  // ANCHORED AND ABSOLUTE: the corners are rotated on the CPU by `transformRectByAnchor` and the anchor
  // offset stays at -1, meaning "already positioned". The two uses of -1 -- no anchor, and already
  // transformed -- are the artifact's, and they work because the shader tests `anchor > -1`.
  const angle = Math.PI / 6;
  const anchorData = new Float32Array([100, 200, angle]);
  const shapeList = {
    positionIndex: [0],
    anchorBuffer: { getData: () => anchorData },
  };
  const buffers = buffersOf();
  writeQuadPositions(buffers, 1, 2, 3, 4, 5, 0, shapeList, true);

  // Compared against the shared transform rather than against recomputed trigonometry, since the
  // rotation convention belongs to `anchorTransforms.js` and is pinned by its own suite.
  const expected = new Float32Array(8);
  transformRectByAnchor(expected, 1, 2, 3, 4, shapeList, 0);
  const order = [0, 2, 4, 4, 2, 6];
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    const corner = order[vertex];
    assert.ok(Math.abs(buffers.positionData[vertex * 4] - expected[corner]) < 1e-6,
      `vertex ${vertex} x`);
    assert.ok(Math.abs(buffers.positionData[vertex * 4 + 1] - expected[corner + 1]) < 1e-6,
      `vertex ${vertex} y`);
    assert.strictEqual(buffers.positionData[vertex * 4 + 2], 5, 'width');
    assert.strictEqual(buffers.positionData[vertex * 4 + 3], -1,
      'ALREADY POSITIONED -- the offset stays at the sentinel');
  }
  // The rotation actually happened, so this is not accidentally the axis-aligned path.
  assert.notStrictEqual(buffers.positionData[0], 1);
}
{
  // The corner scratch is MODULE STATE, shared between calls, and it is filled and drained within one
  // call. Two consecutive packs must therefore not contaminate each other -- which is the property that
  // makes the shared array safe, and the one a future re-entrant caller would break.
  const first = buffersOf();
  const second = buffersOf();
  writeQuadPositions(first, 0, 0, 1, 1, 0, -1, null, false);
  writeQuadPositions(second, 100, 200, 300, 400, 0, -1, null, false);
  assert.deepStrictEqual(head(first.positionData, 4), [0, 0, 0, -1]);
  assert.deepStrictEqual(head(second.positionData, 4), [100, 200, 0, -1]);
}

// --- writeQuadTexture: 14 floats per vertex, two interpolated pairs --------------------------------
{
  // The stride is 14, and only the first four floats vary -- as TWO PAIRS: (u, z) both switch on the
  // left/right corner and (v, w) both on top/bottom. Everything from float 4 on is constant across the
  // quad, which is why those are single parameters rather than per-corner ones.
  const buffers = buffersOf();
  writeQuadTexture(
    buffers,
    0.1, 0.2, 0.3, 0.4,        // u1 v1 u2 v2
    0.5, 0.6, 0.7, 0.8,        // z1 w1 z2 w2
    3, 4,                      // bank
    12,                        // circle radius
    1.5, 2.5,                  // angles
    [9, 8, 7, 6],              // corner radii
    16,                        // text height
  );
  assert.strictEqual(buffers.textureIndex, 84, '6 vertices x 14 floats');

  const vertexAt = index => head(buffers.textureData, 14, index * 14).map(
    value => Math.round(value * 1e6) / 1e6);
  const tail = [3, 4, 12, 1.5, 2.5, 9, 8, 7, 6, 16];
  assert.deepStrictEqual(vertexAt(0), [0.1, 0.2, 0.5, 0.6, ...tail], 'top-left:     u1 v1 z1 w1');
  assert.deepStrictEqual(vertexAt(1), [0.3, 0.2, 0.7, 0.6, ...tail], 'top-right:    u2 v1 z2 w1');
  assert.deepStrictEqual(vertexAt(2), [0.1, 0.4, 0.5, 0.8, ...tail], 'bottom-left:  u1 v2 z1 w2');
  assert.deepStrictEqual(vertexAt(3), vertexAt(2), 'the repeated bottom-left');
  assert.deepStrictEqual(vertexAt(4), vertexAt(1), 'the repeated top-right');
  assert.deepStrictEqual(vertexAt(5), [0.3, 0.4, 0.7, 0.8, ...tail], 'bottom-right: u2 v2 z2 w2');
}
{
  // The pairing is the claim. u never appears with w2 and v never with z2 -- so a version that varied
  // the four independently would produce a sheared texture on the two triangles.
  const buffers = buffersOf();
  writeQuadTexture(buffers, 1, 2, 3, 4, 10, 20, 30, 40, 0, 0, 0, 0, 0, [0, 0, 0, 0], 0);
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    const [u, v, z, w] = head(buffers.textureData, 4, vertex * 14);
    assert.strictEqual(u === 1, z === 10, `vertex ${vertex}: u and z switch together`);
    assert.strictEqual(v === 2, w === 20, `vertex ${vertex}: v and w switch together`);
  }
  // The corner radii are four separate floats in order, not a packed value -- so an independently
  // rounded corner survives into the shader.
  const radii = buffersOf();
  writeQuadTexture(radii, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, [1, 2, 3, 4], 0);
  assert.deepStrictEqual(head(radii.textureData, 4, 9), [1, 2, 3, 4]);
}

// --- packQuad: two independent write groups --------------------------------------------------------
/** A layer double whose triangle buffers are a real buffer set, plus a skip counter. */
const layerOf = ({ useAbsolutePosition = false } = {}) => {
  let skips = 0;
  const triangleBuffers = buffersOf();
  triangleBuffers.skip = () => { skips += 1; };
  const arcBuffers = buffersOf();
  arcBuffers.skip = () => { skips += 1; };
  return { useAbsolutePosition, triangleBuffers, arcBuffers, skips: () => skips };
};

{
  // A full rebuild writes everything: shadow, colour, texture AND positions.
  const layer = layerOf();
  packQuad(50, 60, 10, [1, 2, 3, 255], [4, 5, 6, 255], 2, 0.5, 0.5,
    layer, null, 1, false, 2, null, null, false, -1);
  const { triangleBuffers: buffers } = layer;
  assert.strictEqual(buffers.shadowIndex, 24);
  assert.strictEqual(buffers.colourIndex, 24);
  assert.strictEqual(buffers.textureIndex, 84);
  assert.strictEqual(buffers.positionIndex, 24);
  // The geometry: a square of side 2r centred on the given point.
  assert.deepStrictEqual(head(buffers.positionData, 2), [40, 50], 'left = cx - r, top = cy - r');
  assert.deepStrictEqual(head(buffers.positionData, 2, 4), [60, 50], 'right = left + 2r');
  assert.deepStrictEqual(head(buffers.positionData, 2, 20), [60, 70], 'bottom = top + 2r');
  // A circle is NOT tessellated: the radius and both angles are vertex attributes, and the fragment
  // shader discards outside the radius. That is why an arc segment and a full disc are the same
  // geometry with different attributes.
  assert.strictEqual(buffers.textureData[6], 10, 'the radius is an attribute');
  assert.deepStrictEqual(head(buffers.textureData, 2), [0.5, 0.5], 'a circle passes a constant 0.5 uv');
  assert.deepStrictEqual(head(buffers.textureData, 2, 2), [0, 0], 'and 0,0 -> 1,1 for zw');
  assert.deepStrictEqual(head(buffers.textureData, 2, 14 * 5 + 2), [1, 1]);
}
{
  // LEVEL 1 WITHOUT ABSOLUTE POSITIONING WRITES NOTHING AT ALL. That is the saving that makes panning
  // a large chart cheap -- everything stays on the GPU.
  const layer = layerOf({ useAbsolutePosition: false });
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    layer, null, 1, false, 1, null, null, false, -1);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 0);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 0);
}
{
  // WITH absolute positioning, level 1 writes POSITIONS ONLY -- those are the vertices a move
  // invalidates. Two independent conditions, not one: this is the case that separates them.
  const layer = layerOf({ useAbsolutePosition: true });
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    layer, null, 1, false, 1, null, null, false, -1);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24, 'positions written');
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0, 'and nothing else');
  assert.strictEqual(layer.triangleBuffers.shadowIndex, 0);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 0);
}
{
  // `force` alone writes everything, regardless of level.
  const layer = layerOf();
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    layer, null, 1, true, 0, null, null, false, -1);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 24);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24);
}
{
  // A DASHED BORDER IS SIGNALLED AS A NEGATIVE WIDTH. There is no separate attribute for it, so the
  // sign is load-bearing and an `Math.abs` anywhere along this path would silently make every dashed
  // border solid.
  const solid = layerOf();
  packQuad(0, 0, 5, [1, 1, 1, 1], null, 3, 0.5, 0.5,
    solid, null, 1, false, 2, null, null, false, -1);
  assert.strictEqual(solid.triangleBuffers.positionData[2], 3);

  const dashed = layerOf();
  packQuad(0, 0, 5, [1, 1, 1, 1], null, 3, 0.5, 0.5,
    dashed, null, 1, false, 2, null, null, true, -1);
  assert.strictEqual(dashed.triangleBuffers.positionData[2], -3);
}
{
  // NO COLOUR ZEROES THE RADIUS AND THE BORDER, so the shader draws nothing -- rather than the caller
  // skipping the quad, which would misalign every later vertex in the buffer. Reserving the space and
  // emitting a degenerate shape is what keeps buffer positions stable across frames.
  //
  // Note this guard is on `colour`, not on an `isFilled` flag as the module comment says. Pinned as the
  // code behaves; the two coincide at every `packCircle` call site.
  const layer = layerOf();
  packQuad(50, 60, 10, null, null, 4, 0.5, 0.5,
    layer, null, 1, false, 2, null, null, false, -1);
  assert.strictEqual(layer.triangleBuffers.textureData[6], 0, 'radius zeroed');
  assert.strictEqual(layer.triangleBuffers.positionData[2], 0, 'border zeroed');
  // The quad still occupies its full space in every buffer -- that is the point.
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 24);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 84);
  // And it collapses to a zero-size square at the centre, not to the original bounds.
  assert.deepStrictEqual(head(layer.triangleBuffers.positionData, 2), [50, 60]);
  assert.deepStrictEqual(head(layer.triangleBuffers.positionData, 2, 20), [50, 60]);
}
{
  // The shadow colour falls back to OPAQUE WHITE here -- not transparent black, which is
  // `writeQuadShadow`'s own fallback. `packQuad` substitutes first, so the two never disagree in
  // practice, but they are different defaults and this is the one that applies.
  const layer = layerOf();
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    layer, null, 1, false, 2, null, null, false, -1);
  assert.deepStrictEqual(head(layer.triangleBuffers.shadowData, 3), [255, 255, 255]);
}
{
  // The angles default to 0 via `|| 0`, so a `null` angle is a zero-length sweep rather than NaN in the
  // buffer -- which would poison the whole draw call.
  const layer = layerOf();
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    layer, null, 1, false, 2, null, null, false, -1);
  assert.deepStrictEqual(head(layer.triangleBuffers.textureData, 2, 7), [0, 0]);
  const swept = layerOf();
  packQuad(0, 0, 1, [1, 1, 1, 1], null, 0, 0.5, 0.5,
    swept, null, 1, false, 2, 1.25, 2.5, false, -1);
  assert.deepStrictEqual(head(swept.triangleBuffers.textureData, 2, 7), [1.25, 2.5]);
}

// --- packCircle: fill and border as separate quads -------------------------------------------------
{
  // Fill and border are SEPARATE QUADS, not one quad with a stroke -- which is what lets a node's
  // content be drawn between them. Each is guarded independently.
  const layer = layerOf();
  packCircle(true, layer, {
    x: 0, y: 0, r: 10, isFilled: true, borderWidth: 2, borderStyle: 'solid',
    webglFillColour: [1, 2, 3, 255], webglBorderColour: [4, 5, 6, 255],
    itemPrimitives: { isHitTested: false }, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 48, 'two quads');
  assert.deepStrictEqual(head(layer.triangleBuffers.colourData, 3), [1, 2, 3], 'the fill goes first');
  assert.deepStrictEqual(head(layer.triangleBuffers.colourData, 3, 24), [4, 5, 6],
    'then the border');
  // Only the border quad carries a width.
  assert.strictEqual(layer.triangleBuffers.positionData[2], 0);
  assert.strictEqual(layer.triangleBuffers.positionData[24 + 2], 2);
}
{
  // Fill with no border is one quad; border with no fill is also one. A circle that is neither is
  // nothing at all -- and crucially, nothing is skipped either, so it consumes no buffer space.
  const fillOnly = layerOf();
  packCircle(true, fillOnly, {
    x: 0, y: 0, r: 1, isFilled: true, borderWidth: 0,
    webglFillColour: [1, 1, 1, 1], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(fillOnly.triangleBuffers.colourIndex, 24);

  const borderOnly = layerOf();
  packCircle(true, borderOnly, {
    x: 0, y: 0, r: 1, isFilled: false, borderWidth: 3,
    webglBorderColour: [1, 1, 1, 1], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(borderOnly.triangleBuffers.colourIndex, 24);

  const neither = layerOf();
  packCircle(true, neither, {
    x: 0, y: 0, r: 1, isFilled: false, borderWidth: 0, itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(neither.triangleBuffers.colourIndex, 0);
  assert.strictEqual(neither.skips(), 0, 'and nothing is skipped either');
}
{
  // `shouldWrite: false` SKIPS instead of writing, once per part that would have been drawn. `skip()`
  // advances the buffer by exactly one quad without writing, which keeps every later primitive at the
  // offset it had last frame -- the alternative would invalidate the whole buffer whenever a border
  // appeared or vanished.
  const layer = layerOf();
  packCircle(false, layer, {
    x: 0, y: 0, r: 1, isFilled: true, borderWidth: 2, itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(layer.skips(), 2, 'one skip per part, fill and border');
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0, 'and nothing written');
  // A fill-only circle skips once, not twice: the skip count tracks the parts, not a fixed budget.
  const fillOnly = layerOf();
  packCircle(false, fillOnly, {
    x: 0, y: 0, r: 1, isFilled: true, borderWidth: 0, itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(fillOnly.skips(), 1);
}
{
  // THE BORDER'S DASH TEST IS `> 1` ON THE LINE-TYPE TABLE, with a `|| 0` fallback -- so an
  // unrecognised style is solid, and every style actually in the table is dashed. That is the whole
  // reason the table starts at 2.
  const dashSignOf = borderStyle => {
    const layer = layerOf();
    packCircle(true, layer, {
      x: 0, y: 0, r: 5, isFilled: false, borderWidth: 3, borderStyle,
      webglBorderColour: [1, 1, 1, 1], itemPrimitives: {}, anchorIndex: -1,
    }, 1, false, 2);
    return Math.sign(layer.triangleBuffers.positionData[2]);
  };
  assert.strictEqual(dashSignOf('dashed'), -1);
  assert.strictEqual(dashSignOf('dotted'), -1);
  assert.strictEqual(dashSignOf('flow'), -1);
  assert.strictEqual(dashSignOf('solid'), 1, 'not in the table, so solid');
  assert.strictEqual(dashSignOf(undefined), 1);
  assert.strictEqual(dashSignOf('nonsense'), 1);
}

// --- writeArcShadow -------------------------------------------------------------------------------
{
  // 24 vertices, four bytes each -- and unlike a quad's shadow, the fourth byte is the LINE TYPE, not a
  // corner number. An arc's shader recovers its position from the angle attributes instead, so the
  // corner slot is free for something else.
  const buffers = buffersOf();
  writeArcShadow(buffers.shadowData, buffers, 11, 22, 33, 4);
  assert.strictEqual(buffers.shadowIndex, 96, '24 vertices x 4');
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.deepStrictEqual(head(buffers.shadowData, 4, vertex * 4), [11, 22, 33, 4],
      `vertex ${vertex}`);
  }
  assert.strictEqual(buffers.shadowData[96], 0, 'and nothing past it');
}

// --- writeArcCore: the sign-and-magnitude encoding -------------------------------------------------
{
  // THE ENCODING. Per segment n (1-based), the six vertices get `n, n+1, -n, -n, n+1, -(n+1)` in the
  // first component: the SIGN distinguishes the inner edge of the ribbon from the outer, and the
  // MAGNITUDE gives the segment. The vertex shader reads `sign(a_core.r)` and `abs(a_core.r) - 1`,
  // which is exactly this -- one attribute carrying two things without a second varying.
  const buffers = buffersOf();
  writeArcCore(buffers.coreData, buffers, 0.75);
  assert.strictEqual(buffers.coreIndex, 72, '24 vertices x 3 floats');

  const expectedFirsts = [];
  for (let segment = 1; segment <= ARC_SEGMENTS; segment++) {
    expectedFirsts.push(segment, segment + 1, -segment, -segment, segment + 1, -(segment + 1));
  }
  const actualFirsts = [];
  for (let vertex = 0; vertex < 24; vertex++) actualFirsts.push(buffers.coreData[vertex * 3]);
  assert.deepStrictEqual(actualFirsts, expectedFirsts);
  assert.deepStrictEqual(actualFirsts.slice(0, 6), [1, 2, -1, -1, 2, -2], 'segment 1');
  assert.deepStrictEqual(actualFirsts.slice(18), [4, 5, -4, -4, 5, -5], 'segment 4');
  // Magnitudes reach ARC_SEGMENTS + 1, because the last segment needs its far edge.
  assert.strictEqual(Math.max(...actualFirsts.map(Math.abs)), ARC_SEGMENTS + 1);
  // Every vertex carries the same flow offset.
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.strictEqual(buffers.coreData[vertex * 3 + 1], 0.75, `vertex ${vertex} flow`);
  }
}
{
  // THE GAPS ARE DELIBERATE. Only components 0 and 1 of each vertex's three floats are written; the
  // third is left at whatever the buffer held, because the arc shader reads only `.xy`. A dense fill
  // would look tidier and would corrupt the stride, so the untouched third component is asserted by
  // pre-poisoning it.
  const buffers = buffersOf();
  buffers.coreData.fill(-999);
  buffers.coreIndex = 0;
  writeArcCore(buffers.coreData, buffers, 1);
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.strictEqual(buffers.coreData[vertex * 3 + 2], -999,
      `vertex ${vertex}: the third component is not written`);
    assert.notStrictEqual(buffers.coreData[vertex * 3], -999, 'but the first two are');
    assert.notStrictEqual(buffers.coreData[vertex * 3 + 1], -999);
  }
  assert.strictEqual(buffers.coreData[72], -999, 'and nothing past the arc');
}

// --- writeArcPositions ----------------------------------------------------------------------------
{
  // Six floats per vertex, IDENTICAL on all 24: every vertex carries the whole arc, and the vertex
  // shader works out where it goes from the core attribute. So an arc costs 24 identical writes rather
  // than 24 computed positions -- which is also why a level-1 rebuild can rewrite positions cheaply.
  const buffers = buffersOf();
  writeArcPositions(buffers.positionData, buffers, 5, 6, 7, 0.1, 0.2, 3);
  assert.strictEqual(buffers.positionIndex, 144, '24 vertices x 6 floats');
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.deepStrictEqual(
      head(buffers.positionData, 6, vertex * 6).map(v => Math.round(v * 1e6) / 1e6),
      [5, 6, 7, 0.1, 0.2, 3], `vertex ${vertex}`);
  }
}

// --- writeArcColours: two colours, so an arc can carry a gradient ----------------------------------
{
  // EIGHT bytes per vertex: two RGBA colours, because an arc link can carry a gradient. Both alphas are
  // scaled, so a fading arc fades along its whole gradient rather than fading only one end.
  const buffers = buffersOf();
  writeArcColours(buffers.colourData, buffers, [1, 2, 3, 200], [4, 5, 6, 100], 0.5);
  assert.strictEqual(buffers.colourIndex, 192, '24 vertices x 8');
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.deepStrictEqual(head(buffers.colourData, 8, vertex * 8),
      [1, 2, 3, 100, 4, 5, 6, 50], `vertex ${vertex}`);
  }
}
{
  // The second colour defaults to the FIRST -- so a solid arc is a gradient between one colour and
  // itself, and the shader needs no separate solid path.
  const buffers = buffersOf();
  writeArcColours(buffers.colourData, buffers, [1, 2, 3, 255], undefined, 1);
  assert.deepStrictEqual(head(buffers.colourData, 8), [1, 2, 3, 255, 1, 2, 3, 255]);
  // And the first defaults to the palette's mid grey.
  const defaulted = buffersOf();
  writeArcColours(defaulted.colourData, defaulted, undefined, undefined, 1);
  assert.deepStrictEqual(head(defaulted.colourData, 4), DEFAULT_ARC_COLOUR);
  assert.deepStrictEqual(head(defaulted.colourData, 4, 4), DEFAULT_ARC_COLOUR);
}
{
  // `!= null`, NOT a truthiness test. An explicitly transparent colour -- all zeroes, which is a
  // perfectly ordinary array and perfectly truthy, but whose *contents* mean invisible -- is honoured
  // rather than replaced by the default. The distinguishing case is a colour that is nullish versus one
  // that is present-but-empty.
  const transparent = buffersOf();
  writeArcColours(transparent.colourData, transparent, [0, 0, 0, 0], null, 1);
  assert.deepStrictEqual(head(transparent.colourData, 4), [0, 0, 0, 0],
    'an explicit transparent stays transparent');
  assert.deepStrictEqual(head(transparent.colourData, 4, 4), [0, 0, 0, 0],
    'and the second inherits it, rather than falling back to grey');
  // `null` and `undefined` both take the default; nothing else does.
  for (const nullish of [null, undefined]) {
    const buffers = buffersOf();
    writeArcColours(buffers.colourData, buffers, nullish, nullish, 1);
    assert.deepStrictEqual(head(buffers.colourData, 4), DEFAULT_ARC_COLOUR);
  }
}

// --- packArc: the recovered primary colour, and the level split ------------------------------------
{
  // THE RECOVERED LOCAL. As transcribed, an arc with a non-negative offset was drawn in `shadowColour`
  // -- an encoded item id -- because the primary-colour local was lost and resolved outward to the
  // parameter. This case is the one that pins the reconstruction: the colour buffer must hold the FILL
  // colour, and must not hold the shadow colour.
  const buffers = buffersOf();
  const fill = [10, 20, 30, 255];
  const second = [40, 50, 60, 255];
  const shadow = [111, 112, 113, 255];
  packArc(buffers, 0, 0, 5, 1, 0, 1, fill, second, shadow, 2, 0.5, 2, 1, false, 2);
  assert.deepStrictEqual(head(buffers.colourData, 4), fill, 'the fill colour, not the item id');
  assert.deepStrictEqual(head(buffers.colourData, 4, 4), second);
  assert.notDeepStrictEqual(head(buffers.colourData, 3), shadow.slice(0, 3));
  // The shadow colour goes where it belongs -- the shadow buffer -- and its fourth byte is the line
  // type, which is what makes the parameter already-consumed by the time the colours are written.
  assert.deepStrictEqual(head(buffers.shadowData, 4), [111, 112, 113, 2]);
}
{
  // A NEGATIVE OFFSET SWAPS THE TWO COLOURS AND NEGATES THE FLOW. That keeps a gradient running
  // source-to-target and a flow animation travelling the same way whichever direction the arc bows --
  // and it is the symmetry of this branch that over-determines the recovered initialiser above.
  const buffers = buffersOf();
  packArc(buffers, 0, 0, 5, -1, 0, 1, [10, 20, 30, 255], [40, 50, 60, 255], null, 2, 0.5, 2, 1, false, 2);
  assert.deepStrictEqual(head(buffers.colourData, 4), [40, 50, 60, 255], 'colour2 leads');
  assert.deepStrictEqual(head(buffers.colourData, 4, 4), [10, 20, 30, 255]);
  assert.strictEqual(buffers.coreData[1], -0.5, 'and the flow is reversed');

  // Zero is NOT negative, so a straight arc keeps the forward order. That boundary is the one an
  // `<= 0` would get wrong, and it would reverse every straight link's gradient.
  const straight = buffersOf();
  packArc(straight, 0, 0, 5, 0, 0, 1, [10, 20, 30, 255], [40, 50, 60, 255], null, 2, 0.5, 2, 1, false, 2);
  assert.deepStrictEqual(head(straight.colourData, 4), [10, 20, 30, 255]);
  assert.strictEqual(straight.coreData[1], 0.5);
}
{
  // A full rebuild writes all four buffers.
  const buffers = buffersOf();
  packArc(buffers, 1, 2, 3, 1, 0.1, 0.2, [1, 1, 1, 1], null, null, 4, 0, 2, 1, false, 2);
  assert.strictEqual(buffers.shadowIndex, 96);
  assert.strictEqual(buffers.colourIndex, 192);
  assert.strictEqual(buffers.coreIndex, 72);
  assert.strictEqual(buffers.positionIndex, 144);
}
{
  // LEVEL 1 IS POSITIONS ONLY, and it is an `else if` -- so it does NOT fall through to the colour and
  // shadow writes. Transcribed as found, and asserted here because two independent guards, as in
  // `packQuad`, would be the natural way to write it and would behave differently.
  const buffers = buffersOf();
  packArc(buffers, 1, 2, 3, 1, 0.1, 0.2, [1, 1, 1, 1], null, null, 4, 0, 2, 1, false, 1);
  assert.strictEqual(buffers.positionIndex, 144, 'positions rewritten on a move');
  assert.strictEqual(buffers.colourIndex, 0);
  assert.strictEqual(buffers.shadowIndex, 0);
  assert.strictEqual(buffers.coreIndex, 0);
}
{
  // Level 0 with no force writes nothing at all.
  const buffers = buffersOf();
  packArc(buffers, 1, 2, 3, 1, 0.1, 0.2, [1, 1, 1, 1], null, null, 4, 0, 2, 1, false, 0);
  assert.strictEqual(buffers.positionIndex, 0);
  assert.strictEqual(buffers.colourIndex, 0);
  // And `force` at level 0 writes everything -- the two are ORed, so force wins over the level.
  const forced = buffersOf();
  packArc(forced, 1, 2, 3, 1, 0.1, 0.2, [1, 1, 1, 1], null, null, 4, 0, 2, 1, true, 0);
  assert.strictEqual(forced.positionIndex, 144);
  assert.strictEqual(forced.colourIndex, 192);
}
{
  // No shadow colour is transparent black, and the line type still lands in the fourth byte -- so an
  // untested arc is still tagged with its style.
  const buffers = buffersOf();
  packArc(buffers, 0, 0, 1, 1, 0, 1, null, null, null, 1, 0, 3, 1, true, 2);
  assert.deepStrictEqual(head(buffers.shadowData, 4), [0, 0, 0, 3]);
}

// --- packArcPrimitive: donut versus link ----------------------------------------------------------
{
  // A DONUT GOES THROUGH THE QUAD PATH -- it is a ring around a node, positioned by the node's anchor,
  // and the fragment shader's angular clipping is enough. So it lands in the TRIANGLE buffers.
  const layer = layerOf();
  packArcPrimitive(true, layer, {
    isDonut: true, x: 1, y: 2, r: 3, width: 4,
    startAngle: 0.5, endAngle: 1.5, webglColour: [9, 9, 9, 255],
    itemPrimitives: { isHitTested: false, positionIndex: [42] },
  }, 1, false, 2);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 24, 'one quad');
  assert.strictEqual(layer.arcBuffers.colourIndex, 0, 'and nothing in the arc buffers');
  assert.deepStrictEqual(head(layer.triangleBuffers.textureData, 2, 7), [0.5, 1.5],
    'the angles clip the ring');
  // A DONUT IS PACKED AT ANCHOR SLOT 0, hard-coded, and its shape list is the primitive's own
  // `itemPrimitives` -- which is how the ring follows the node it surrounds. So the anchor's buffer
  // offset lands in every vertex rather than the -1 sentinel.
  assert.strictEqual(layer.triangleBuffers.positionData[3], 42);
}
{
  // A LINK ARC goes through the arc path, which subdivides and supports gradients and flow.
  const layer = layerOf();
  packArcPrimitive(true, layer, {
    isDonut: false, x: 1, y: 2, r: 3, offset: 1, startAngle: 0, endAngle: 1,
    width: 2, flowVelocity: 0.25, lineStyle: 'dashed',
    webglColour: [7, 7, 7, 255], itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.strictEqual(layer.arcBuffers.colourIndex, 192, '24 vertices worth');
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0);
  assert.strictEqual(layer.arcBuffers.shadowData[3], LINE_TYPE.dashed);
  // With no second colour, the arc is a gradient from its colour to itself.
  assert.deepStrictEqual(head(layer.arcBuffers.colourData, 4), [7, 7, 7, 255]);
  assert.deepStrictEqual(head(layer.arcBuffers.colourData, 4, 4), [7, 7, 7, 255]);
}
{
  // THE LINE-TYPE FALLBACK IS `|| 1` HERE, NOT `|| 0` as in `packCircle`: an arc link with no
  // recognised style is SOLID, and the shaders encode solid as 1. Both fallbacks appear in this module
  // and they are not interchangeable -- 0 means unset, and would make the shader take a different
  // branch entirely.
  const lineTypeOf = lineStyle => {
    const layer = layerOf();
    packArcPrimitive(true, layer, {
      isDonut: false, x: 0, y: 0, r: 1, offset: 1, startAngle: 0, endAngle: 1,
      width: 1, flowVelocity: 0, lineStyle,
      webglColour: [1, 1, 1, 1], itemPrimitives: {},
    }, 1, false, 2);
    return layer.arcBuffers.shadowData[3];
  };
  assert.strictEqual(lineTypeOf('dashed'), 2);
  assert.strictEqual(lineTypeOf('dotted'), 3);
  assert.strictEqual(lineTypeOf('flow'), 4);
  assert.strictEqual(lineTypeOf('solid'), 1, 'unrecognised means solid, which is 1');
  assert.strictEqual(lineTypeOf(undefined), 1);
  assert.notStrictEqual(lineTypeOf(undefined), 0);
}
{
  // THE TWO PATHS SKIP DIFFERENT BUFFERS. A donut occupies triangle-buffer space; a link occupies arc
  // space. Skipping the wrong one would shift every later primitive in the other buffer -- the whole
  // chart would draw at the wrong offsets, one buffer at a time.
  const donutLayer = layerOf();
  let triangleSkips = 0;
  let arcSkips = 0;
  donutLayer.triangleBuffers.skip = () => { triangleSkips += 1; };
  donutLayer.arcBuffers.skip = () => { arcSkips += 1; };
  packArcPrimitive(false, donutLayer, { isDonut: true, itemPrimitives: {} }, 1, false, 2);
  assert.strictEqual(triangleSkips, 1);
  assert.strictEqual(arcSkips, 0);

  packArcPrimitive(false, donutLayer, { isDonut: false, itemPrimitives: {} }, 1, false, 2);
  assert.strictEqual(triangleSkips, 1, 'the link did not touch the triangle buffers');
  assert.strictEqual(arcSkips, 1);
}
{
  // `webglColour2 || webglColour` is resolved at this level, not inside `packArc` -- so a link with an
  // explicit second colour keeps its gradient, and one without gets a flat arc.
  const layer = layerOf();
  packArcPrimitive(true, layer, {
    isDonut: false, x: 0, y: 0, r: 1, offset: 1, startAngle: 0, endAngle: 1,
    width: 1, flowVelocity: 0,
    webglColour: [1, 1, 1, 255], webglColour2: [2, 2, 2, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.deepStrictEqual(head(layer.arcBuffers.colourData, 4), [1, 1, 1, 255]);
  assert.deepStrictEqual(head(layer.arcBuffers.colourData, 4, 4), [2, 2, 2, 255]);
}
{
  // The shadow colour comes from `shadowColourFor`, so a non-hit-tested arc writes transparent -- and
  // does so on both paths.
  const link = layerOf();
  packArcPrimitive(true, link, {
    isDonut: false, x: 0, y: 0, r: 1, offset: 1, startAngle: 0, endAngle: 1,
    width: 1, flowVelocity: 0, webglColour: [1, 1, 1, 255],
    webglShadowColour: [5, 5, 5, 255], itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.deepStrictEqual(head(link.arcBuffers.shadowData, 3), [0, 0, 0]);

  const hitTested = layerOf();
  packArcPrimitive(true, hitTested, {
    isDonut: false, x: 0, y: 0, r: 1, offset: 1, startAngle: 0, endAngle: 1,
    width: 1, flowVelocity: 0, webglColour: [1, 1, 1, 255],
    webglShadowColour: [5, 6, 7, 255], itemPrimitives: { isHitTested: true },
  }, 1, false, 2);
  assert.deepStrictEqual(head(hitTested.arcBuffers.shadowData, 3), [5, 6, 7]);
}

console.log('MODULE: all assertions passed');
