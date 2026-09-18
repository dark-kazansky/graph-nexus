/**
 * Packing lines, beziers, textured quads and rectangles into the WebGL vertex buffers.
 *
 * Artifact provenance (26498-26736):
 *
 *   `oC` -> `JOIN_FRACTION_MAX`       `iC` -> `BEZIER_SEGMENTS` (re-exported alias)
 *   `rC` -> `writeBezierPositions`  (26499-26532)
 *   `sC` -> `writeBezierVertices`  (26533-26591)
 *   `aC` -> `packBezierPrimitive`  (26592-26599)
 *   `lC` -> `packTexturedQuad`  (26600-26628)
 *   `cC` -> `packImagePrimitive`  (26629-26635)
 *   `uC` -> `packFontIconPrimitive`  (26636-26641)
 *   `dC` -> `LINE_CORNER_ALONG`       `fC` -> `LINE_CORNER_ACROSS`
 *   `hC` -> `writeLineVertices`  (26642-26689)
 *   `pC` -> `packLinePrimitive`  (26690-26695)
 *   `mC` -> `packRectangleQuad`  (26696-26718)
 *   `yC` -> `packRectanglePrimitive`  (26719-26736)
 *
 * This is the sibling of `webglQuadPacking.js`: same job, different geometry. Quads and arcs live
 * there; lines, beziers, images, text and rectangles live here. Everything the two share —
 * `shadowColourFor`, the four quad attribute writers, the colour constants and `LINE_TYPE` — is
 * imported from there and never re-derived.
 *
 * ### Two buffer disciplines, and why the code looks so different between them
 * Rectangles, images and text go through the **triangle** buffers, which are split one-per-attribute
 * group (positions, colours, shadow, texture) and written by the shared quad writers. Lines and
 * beziers go into a **single interleaved** buffer each — `elementData` — plus an index buffer, and are
 * written here by hand, float by float. `webglShaders.js` documents why: line and bezier geometry is
 * rebuilt whole whenever anything changes, so there is nothing to gain from splitting it.
 *
 * The interleaved writers therefore do something unusual. `elementData` (a `Float32Array`) and
 * `elementIntegerData` (an `Int16Array`-style view over the *same* memory) alias each other, so a
 * vertex's byte-packed attributes are written by converting the float cursor to a byte offset:
 *
 *     byteAt = floatCursor * Float32Array.BYTES_PER_ELEMENT;
 *
 * and then advancing the float cursor past the bytes just written. That is why every write of the byte
 * group is followed by `cursor += 4` — four floats' worth of bytes consumed.
 *
 * ### The join fraction is packed as two signed bytes
 * A two-segment bezier stores where the join sits along the curve as a fraction of `JOIN_FRACTION_MAX`
 * (65535), split across two attribute bytes:
 *
 *     high = (joinScaled / 256 | 0) - 128;
 *     low  = joinScaled % 256 - 128;
 *
 * The `- 128` biases each byte into signed range, since the attribute is uploaded as `BYTE`; the shader
 * adds the bias back. This is transcribed exactly, including the truncating `| 0` and the `%` on a value
 * that is always a non-negative integer. Do not "simplify" it: `joinScaled` is `Math.round`ed by the
 * caller, and any other split changes the low byte.
 *
 * ### Two decoder-table recoveries, both confirmed by `GAPS.md`
 * `writeBezierVertices` and `writeLineVertices` are corruption signature 12 — channel reads replaced by
 * words from the bundle's API-name arrays. `GAPS.md` lines 790 and 791 name both sites and their
 * decodings. See each function.
 */
import { FINE_SAMPLE_COUNT } from '../core/bezierMath.js';
import {
  DEFAULT_ARC_COLOUR,
  LINE_TYPE,
  OPAQUE_WHITE,
  TRANSPARENT_BLACK,
  TRANSPARENT_WHITE,
  shadowColourFor,
  writeQuadColours,
  writeQuadPositions,
  writeQuadShadow,
  writeQuadTexture,
} from '../core/webglQuadPacking.js';
/**
 * The denominator the bezier join fraction is scaled by before being split into two bytes.
 *
 * 65535 rather than 65536, so a join fraction of exactly 1 packs to high `127`, low `127` — both bytes
 * in range — instead of overflowing to 256.
 */
const JOIN_FRACTION_MAX = 65535;
/**
 * How many segments a bezier is tessellated into, per half.
 *
 * The artifact writes `iC = Ud`, and `Ud` is `bezierMath.js`'s `FINE_SAMPLE_COUNT` — the same 50 used
 * for fine curve sampling. Aliased rather than duplicated so the shared origin stays visible.
 */
const BEZIER_SEGMENTS = FINE_SAMPLE_COUNT;
/**
 * A line quad's per-vertex corner codes, written as the first two attribute bytes.
 *
 * `LINE_CORNER_ALONG` is 0 at the start cap and 1 at the end; `LINE_CORNER_ACROSS` is 0 on one side and
 * 2 on the other. The vertex shader offsets by half the width along the normal using the second, and
 * picks which endpoint to expand from using the first, so one attribute pair covers all four vertices.
 *
 * The `2` — rather than `1` — on the across axis is the artifact's; the shader scales it, and the value
 * doubles as the "which triangle" discriminator that `writeQuadShadow`'s corner numbers play for quads.
 */
const LINE_CORNER_ALONG = [0, 1, 0, 1];
const LINE_CORNER_ACROSS = [0, 0, 2, 2];
/**
 * Writes only a bezier's positions and width — the cheap path, taken when a curve moved but nothing
 * about its appearance changed.
 *
 * ### Buffer layout: 14 floats per vertex, `2 * (BEZIER_SEGMENTS + 1)` vertices
 * One vertex of the interleaved bezier buffer, as both views see it:
 *
 * | floats | bytes | attribute | written here? |
 * |---|---|---|---|
 * | 0-7 | | the cubic's four control points, `x1,y1,x2,y2,x3,y3,x4,y4` | yes |
 * | 8 | | line width | yes |
 * | 9 | | flow velocity | **no — slot reserved and skipped** |
 * | 10-13 | 40 | vertex index along the curve | yes |
 * | | 41 | signed half-segment count | yes |
 * | | 42-43 | join fraction, high and low byte | yes |
 * | | 44-55 | colour, second colour, shadow, line style | **no** |
 *
 * 14 floats is `webglShaders.js`'s `BEZIER_VERTEX_FLOATS`, and the last attribute sitting at byte 55 of
 * 56 is the self-check recorded there.
 *
 * This writer advances the cursor over the twelve bytes it does not write, so the vertex stride is
 * identical on both paths and the two can be interleaved across frames for the same curve.
 *
 * ### Why the loop runs twice the segment count
 * A link's curve is stored as either one cubic (four x values) or two joined cubics sharing a midpoint
 * (seven values). Either way the loop emits `2 * (BEZIER_SEGMENTS + 1)` vertices, and at the halfway
 * mark it *re-destructures* from index 3 onward to pick up the second cubic, resets the vertex-index
 * origin, flips the segment count negative and complements the join fraction. For a single cubic the
 * second half simply re-reads the same four points — same geometry, opposite winding — which is how one
 * code path covers both shapes without branching per vertex.
 */
export function writeBezierPositions(buffers, bezier, lineWidth) {
  const isSingleCubic = bezier.xs.length === 4;
  let [startX, controlAX, controlBX, endX] = bezier.xs;
  let [startY, controlAY, controlBY, endY] = bezier.ys;
  let vertexIndexOrigin = 0;
  let halfSegmentCount = isSingleCubic ? BEZIER_SEGMENTS : BEZIER_SEGMENTS / 2;
  let joinScaled = isSingleCubic
    ? JOIN_FRACTION_MAX
    : Math.round(bezier.joinFraction * JOIN_FRACTION_MAX);
  let joinHighByte = (joinScaled / 256 | 0) - 128;
  let joinLowByte = joinScaled % 256 - 128;
  const vertexCount = 2 * (BEZIER_SEGMENTS + 1);
  const secondHalfStart = 2 * (halfSegmentCount + 1);
  const floatData = buffers.elementData;
  const byteData = buffers.elementIntegerData;
  let floatCursor = buffers.elementDataIndex;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (vertex === secondHalfStart) {
      [, , , startX, controlAX, controlBX, endX] = bezier.xs;
      [, , , startY, controlAY, controlBY, endY] = bezier.ys;
      vertexIndexOrigin = 2 * halfSegmentCount;
      halfSegmentCount -= BEZIER_SEGMENTS;
      joinScaled = JOIN_FRACTION_MAX - joinScaled;
      joinHighByte = (joinScaled / 256 | 0) - 128;
      joinLowByte = joinScaled % 256 - 128;
    }
    floatData[floatCursor++] = startX;
    floatData[floatCursor++] = startY;
    floatData[floatCursor++] = controlAX;
    floatData[floatCursor++] = controlAY;
    floatData[floatCursor++] = controlBX;
    floatData[floatCursor++] = controlBY;
    floatData[floatCursor++] = endX;
    floatData[floatCursor++] = endY;
    floatData[floatCursor++] = lineWidth;
    // The flow-velocity float is left as the buffer last held it: only a full rebuild sets it.
    floatCursor++;
    let byteCursor = floatCursor * Float32Array.BYTES_PER_ELEMENT;
    byteData[byteCursor++] = vertex - vertexIndexOrigin;
    byteData[byteCursor++] = halfSegmentCount;
    byteData[byteCursor++] = joinHighByte;
    byteData[byteCursor++] = joinLowByte;
    floatCursor += 4;
  }
  buffers.elementDataIndex += 28 * (BEZIER_SEGMENTS + 1);
}
/**
 * Writes a bezier's full vertex set: geometry, both colours, shadow and line style, plus the index
 * buffer for its triangle strip.
 *
 * ### Buffer layout: 14 floats per vertex, `2 * (BEZIER_SEGMENTS + 1)` vertices
 *
 * | floats | bytes | attribute |
 * |---|---|---|
 * | 0-7 | | the cubic's four control points, `x1,y1,x2,y2,x3,y3,x4,y4` |
 * | 8 | | line width |
 * | 9 | | flow velocity |
 * | 10-13 | 40 | vertex index along the curve |
 * | | 41 | signed half-segment count |
 * | | 42-43 | join fraction, high and low byte |
 * | | 44-47 | colour: red, green, blue, alpha scaled by `alpha` |
 * | | 48-51 | second colour, the same four |
 * | | 52-54 | shadow colour, RGB only |
 * | | 55 | line style |
 *
 * The shadow is three channels, not four, for the same reason as `writeQuadShadow`: the hit-test
 * framebuffer is RGB.
 *
 * ### Index buffer: two triangles per segment, from a rolling vertex pair
 * The prologue emits `6 * BEZIER_SEGMENTS` indices as `n, n+2, n+1, n+1, n+2, n+3` with `n` advancing by
 * 2 — a strip stitched from pairs of vertices, one pair per station along the curve. It reads
 * `elementMappingIndex` (the buffer's base vertex) but does **not** advance it, nor
 * `elementIndexIndex`; `packBezierPrimitive` does both afterwards. That split is deliberate: the skip
 * path has to advance them without writing anything.
 *
 * RECOVERED (corruption signature 12, `GAPS.md` line 790). The artifact reads
 *
 *     const [c, u, d] = n, f = "map" * l, [h, g, p] = o, m = "closeness" * l;
 *
 * where `n` and `o` are the two colours. `"map"` decodes to `n[3]` and `"closeness"` to `o[3]` — the two
 * alphas — which is both what the decoder table gives and the only reading under which a three-channel
 * destructure followed by a `* alpha` makes sense. It also matches `writeQuadColours` exactly. Fully
 * determined.
 */
export function writeBezierVertices(
  buffers, bezier, colour, secondColour, shadowColour,
  lineWidth, flowVelocity, lineStyle, alpha,
) {
  {
    const indexData = buffers.elementIndex;
    let indexCursor = buffers.elementIndexIndex;
    let baseVertex = buffers.elementMappingIndex;
    for (let segment = 0; segment < BEZIER_SEGMENTS; segment++) {
      indexData[indexCursor++] = baseVertex;
      indexData[indexCursor++] = baseVertex + 2;
      indexData[indexCursor++] = baseVertex + 1;
      indexData[indexCursor++] = baseVertex + 1;
      indexData[indexCursor++] = baseVertex + 2;
      indexData[indexCursor++] = baseVertex + 3;
      baseVertex += 2;
    }
  }
  const [red, green, blue] = colour;
  const scaledAlpha = colour[3] * alpha;
  const [secondRed, secondGreen, secondBlue] = secondColour;
  const secondScaledAlpha = secondColour[3] * alpha;
  const shadowRgb = shadowColour || [0, 0, 0];
  const [shadowRed, shadowGreen, shadowBlue] = shadowRgb;
  const isSingleCubic = bezier.xs.length === 4;
  let [startX, controlAX, controlBX, endX] = bezier.xs;
  let [startY, controlAY, controlBY, endY] = bezier.ys;
  let vertexIndexOrigin = 0;
  let halfSegmentCount = isSingleCubic ? BEZIER_SEGMENTS : BEZIER_SEGMENTS / 2;
  let joinScaled = isSingleCubic
    ? JOIN_FRACTION_MAX
    : Math.round(bezier.joinFraction * JOIN_FRACTION_MAX);
  let joinHighByte = (joinScaled / 256 | 0) - 128;
  let joinLowByte = joinScaled % 256 - 128;
  const vertexCount = 2 * (BEZIER_SEGMENTS + 1);
  const secondHalfStart = 2 * (halfSegmentCount + 1);
  const floatData = buffers.elementData;
  const byteData = buffers.elementIntegerData;
  let floatCursor = buffers.elementDataIndex;
  let byteCursor = 0;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (vertex === secondHalfStart) {
      [, , , startX, controlAX, controlBX, endX] = bezier.xs;
      [, , , startY, controlAY, controlBY, endY] = bezier.ys;
      vertexIndexOrigin = 2 * halfSegmentCount;
      halfSegmentCount -= BEZIER_SEGMENTS;
      joinScaled = JOIN_FRACTION_MAX - joinScaled;
      joinHighByte = (joinScaled / 256 | 0) - 128;
      joinLowByte = joinScaled % 256 - 128;
    }
    floatData[floatCursor++] = startX;
    floatData[floatCursor++] = startY;
    floatData[floatCursor++] = controlAX;
    floatData[floatCursor++] = controlAY;
    floatData[floatCursor++] = controlBX;
    floatData[floatCursor++] = controlBY;
    floatData[floatCursor++] = endX;
    floatData[floatCursor++] = endY;
    floatData[floatCursor++] = lineWidth;
    floatData[floatCursor++] = flowVelocity;
    byteCursor = floatCursor * Float32Array.BYTES_PER_ELEMENT;
    byteData[byteCursor++] = vertex - vertexIndexOrigin;
    byteData[byteCursor++] = halfSegmentCount;
    byteData[byteCursor++] = joinHighByte;
    byteData[byteCursor++] = joinLowByte;
    byteData[byteCursor++] = red;
    byteData[byteCursor++] = green;
    byteData[byteCursor++] = blue;
    byteData[byteCursor++] = scaledAlpha;
    byteData[byteCursor++] = secondRed;
    byteData[byteCursor++] = secondGreen;
    byteData[byteCursor++] = secondBlue;
    byteData[byteCursor++] = secondScaledAlpha;
    byteData[byteCursor++] = shadowRed;
    byteData[byteCursor++] = shadowGreen;
    byteData[byteCursor++] = shadowBlue;
    byteData[byteCursor++] = lineStyle;
    floatCursor += 4;
  }
  buffers.elementDataIndex += 28 * (BEZIER_SEGMENTS + 1);
}
/**
 * Packs one curved link, choosing the full or positions-only writer by rebuild level.
 *
 * Level 2 (or a forced rebuild) writes everything; level 1 writes positions only; level 0 writes
 * nothing but still advances the index and mapping cursors. All three advance them, which is the point:
 * a curve's slot in the buffer is reserved whether or not it is written this frame, so no other
 * primitive's indices shift.
 *
 * A primitive with no `bezier` is skipped entirely — `skip()` is the buffers' own "reserve and move on".
 */
export function packBezierPrimitive(shouldWrite, layer, link, alpha, force, rebuildLevel) {
  if (shouldWrite && link.bezier) {
    const lineStyle = LINE_TYPE[link.lineStyle] || 1;
    const shadowColour = shadowColourFor(link);
    if (force || rebuildLevel === 2) {
      writeBezierVertices(
        layer.bezierBuffers, link.bezier, link.webglColour,
        link.webglColour2 || link.webglColour, shadowColour,
        link.width, link.flowVelocity, lineStyle, alpha,
      );
    } else if (rebuildLevel === 1) {
      writeBezierPositions(layer.bezierBuffers, link.bezier, link.width);
    }
    layer.bezierBuffers.elementIndexIndex += 6 * BEZIER_SEGMENTS;
    layer.bezierBuffers.elementMappingIndex += 2 * (BEZIER_SEGMENTS + 1);
  } else {
    layer.bezierBuffers.skip();
  }
}
/**
 * Packs an image or a run of text as one textured quad.
 *
 * ### Buffer layout
 * Four groups, all through the shared quad writers, six vertices each: shadow (4 bytes), colour
 * (4 bytes), position (4 floats), texture (14 floats). Strides and orders are documented on those
 * functions in `webglQuadPacking.js`; the winding is the shared top-left, top-right, bottom-left,
 * bottom-left, top-right, bottom-right.
 *
 * ### Positions are written on a superset of the condition
 * Appearance groups go on a full rebuild or a forced write. Positions go then *or* whenever the layer
 * uses absolute positioning, because that is the case where a move invalidates the vertices rather than
 * just the anchor texture. Same split as `packQuad`.
 *
 * ### The `"ci"` branch: a circular image, cropped by the shader
 * A primitive whose specifier is `"ci"` and whose image actually loaded uses the atlas entry's
 * *circular* uv rectangle (`cu1`/`cv1`/`cu2`/`cv2`) and passes a non-zero circle radius — half the
 * shape's smaller dimension, chosen by which side `maxDimension` names — so the fragment shader clips
 * the image to a disc. Everything else passes the plain uv rectangle and radius 0.
 *
 * Note the radius is half the extent of the axis `maxDimension` does *not* name: when the image is
 * wider than tall the height decides the inscribed circle. Transcribed as found.
 *
 * The texture write passes `0,0 → 1,1` as the size pair, so the shader's `texCoord.xy / texCoord.zw`
 * lands on the atlas uv directly — the text-and-image reading described on `writeQuadTexture`.
 */
export function packTexturedQuad(
  primitive, atlasEntry, colour, layer, itemPrimitives, alpha, force, rebuildLevel,
) {
  const isFullRebuild = force || rebuildLevel === 2;
  if (isFullRebuild) {
    const shadowColour = shadowColourFor(primitive);
    writeQuadShadow(layer.triangleBuffers, shadowColour);
    writeQuadColours(layer.triangleBuffers, colour, alpha);
  }
  if (isFullRebuild || layer.useAbsolutePosition) {
    const left = primitive.x1;
    const top = primitive.y1;
    const right = primitive.x2;
    const bottom = primitive.y2;
    const halfInflate = Math.min(primitive.imageInflate || 0, 2) / 2;
    writeQuadPositions(
      layer.triangleBuffers, left, top, right, bottom, halfInflate,
      primitive.anchorIndex, itemPrimitives, layer.useAbsolutePosition,
    );
  }
  if (isFullRebuild) {
    let topV;
    let leftU;
    let bottomV;
    let rightU;
    let circleRadius = 0;
    const entry = atlasEntry;
    if (primitive.specifier !== 'ci' || entry.isMissing) {
      leftU = atlasEntry.u1;
      topV = atlasEntry.v1;
      rightU = atlasEntry.u2;
      bottomV = atlasEntry.v2;
    } else {
      circleRadius = entry.maxDimension === 'width'
        ? (primitive.y2 - primitive.y1) / 2
        : (primitive.x2 - primitive.x1) / 2;
      leftU = entry.cu1;
      topV = entry.cv1;
      rightU = entry.cu2;
      bottomV = entry.cv2;
    }
    writeQuadTexture(
      layer.triangleBuffers, leftU, topV, rightU, bottomV, 0, 0, 1, 1,
      atlasEntry.textureBank, atlasEntry.colourComponentTexture, circleRadius,
      0, 0, [0, 0, 0, 0], 0,
    );
  }
}
/**
 * Packs an image primitive, resolving its atlas entry from the image store by url.
 *
 * An unloaded image is tinted `TRANSPARENT_WHITE` rather than skipped, so it occupies its slot and
 * appears the moment the atlas fills in — no buffer rebuild needed when a download completes.
 *
 * The chart background is special-cased: it gets `TRANSPARENT_BLACK` as its hit-test colour, because it
 * must never win a hit test against anything drawn on top of it.
 */
export function packImagePrimitive(
  shouldWrite, layer, image, alpha, force, rebuildLevel, imageStore,
) {
  if (shouldWrite) {
    if (image.id === '_background') image.webglShadowColour = TRANSPARENT_BLACK;
    const atlasEntry = imageStore.get(image.url);
    packTexturedQuad(
      image, atlasEntry, atlasEntry.isLoaded ? OPAQUE_WHITE : TRANSPARENT_WHITE,
      layer, image.itemPrimitives, alpha, force, rebuildLevel,
    );
  } else {
    layer.triangleBuffers.skip();
  }
}
/**
 * Packs a **font icon** as one textured quad, resolving its atlas entry by the icon's text plus its
 * font family.
 *
 * The key is `text + (fontFamily || '')` — string concatenation, no separator — which is the glyph
 * cache's own key shape, so two fonts rendering the same glyph get separate atlas entries.
 *
 * Named for font icons rather than text on the evidence of the only call site, artifact 27771:
 *
 *     if (s.isFontIcon) uC(n, i, s, a, u, d, o); else { GC(...) }
 *
 * So this is the icon branch and `packTextPrimitive` in `webglPrimitiveWriters.js` (artifact `GC`) is
 * the glyph-run branch. The two are easy to confuse — both pack text through an atlas — but an icon is
 * a single pre-rendered cell while a text run is one quad per glyph.
 */
export function packFontIconPrimitive(
  shouldWrite, layer, fontIcon, alpha, force, rebuildLevel, fontIconAtlas,
) {
  if (shouldWrite) {
    packTexturedQuad(
      fontIcon, fontIconAtlas[fontIcon.text + (fontIcon.fontFamily || '')],
      fontIcon.webglFontColour,
      layer, fontIcon.itemPrimitives, alpha, force, rebuildLevel,
    );
  } else {
    layer.triangleBuffers.skip();
  }
}
/**
 * Writes one straight line as four vertices plus six indices.
 *
 * ### Buffer layout: 10 floats per vertex, 4 vertices
 *
 * | floats | bytes | attribute | condition |
 * |---|---|---|---|
 * | 0-3 | | `x1, y1, x2, y2`, the segment's endpoints | positions |
 * | 4 | | line width | positions |
 * | 5 | | flow velocity | appearance |
 * | 6-9 | 24 | corner code along the line, from `LINE_CORNER_ALONG` | appearance |
 * | | 25 | corner code across the line, from `LINE_CORNER_ACROSS` | appearance |
 * | | 26 | 0 — reserved, always zero | appearance |
 * | | 27 | **never written**, carries whatever the buffer held | — |
 * | | 28-31 | colour: red, green, blue, alpha scaled by `alpha` | appearance |
 * | | 32-35 | second colour, the same four | appearance |
 * | | 36-38 | shadow colour, RGB only | appearance |
 * | | 39 | line style | appearance |
 *
 * 10 floats is `webglShaders.js`'s `LINE_VERTEX_FLOATS`, and the last attribute at byte 39 of 40 is that
 * module's other self-check.
 *
 * Byte 27 is genuinely untouched by the artifact — not erased text, an actual gap. Both the shader's
 * attribute pointers and the stride arithmetic account for it, so it is left unwritten here too rather
 * than zeroed, which would be a behaviour change on a re-pack.
 *
 * ### Index buffer: `n, n+1, n+2, n+2, n+1, n+3`
 * Written only on a full rebuild, and only once — not per vertex — because the four vertices are always
 * stitched the same way. Unlike the bezier writer this one *does* advance both `elementIndexIndex` and
 * `elementMappingIndex` itself, unconditionally, so a line that skips its data still reserves its slot.
 *
 * ### Positions and appearance are written on different conditions
 * Positions go on a forced write or any non-zero rebuild level; appearance only on a full rebuild
 * (level 2) or a forced write. Level 1 therefore moves a line without touching its colours.
 *
 * ### Colour defaults chain
 * An absent colour falls back to `DEFAULT_ARC_COLOUR` and an absent second colour to the first, so a
 * single-colour line writes the same channels twice and the shader's gradient collapses to flat. The
 * checks are `!= null`, so a colour of `0` would survive — irrelevant here, since colours are arrays,
 * but transcribed as found.
 *
 * RECOVERED (corruption signature 12, `GAPS.md` line 791). The artifact reads
 *
 *     p[y + 8] = "arrange"; p[y + 9] = "createLink"; p[y + 10] = "filter";
 *     p[y + 11] = "foreground" * d;
 *     …
 *     p[y + 12] = "combo"; p[y + 13] = "getGraphEngine"; p[y + 14] = "graph";
 *
 * `GAPS.md` decodes the first group as `e[0..2]` and `e[3] * d` — the second colour and its scaled alpha
 * — and the second as `n[0..2]`, the shadow RGB, with `n` the local `shadowColour || [0, 0, 0]` declared
 * two lines above its own first use. The channel order and the `* alpha` on the fourth match
 * `writeBezierVertices` and `writeQuadColours` at every site. Fully determined.
 */
export function writeLineVertices(
  x1, y1, x2, y2, colour, secondColour, shadowColour, lineStyle,
  lineWidth, flowVelocity, buffers, alpha, force, rebuildLevel,
) {
  const floatData = buffers.elementData;
  const byteData = buffers.elementIntegerData;
  let floatCursor = buffers.elementDataIndex;
  if (force || rebuildLevel === 2) {
    const indexData = buffers.elementIndex;
    const indexCursor = buffers.elementIndexIndex;
    const baseVertex = buffers.elementMappingIndex;
    indexData[indexCursor] = baseVertex;
    indexData[indexCursor + 1] = baseVertex + 1;
    indexData[indexCursor + 2] = baseVertex + 2;
    indexData[indexCursor + 3] = baseVertex + 2;
    indexData[indexCursor + 4] = baseVertex + 1;
    indexData[indexCursor + 5] = baseVertex + 3;
  }
  buffers.elementIndexIndex += 6;
  buffers.elementMappingIndex += 4;
  let byteCursor = 0;
  for (let vertex = 0; vertex < 4; vertex++) {
    if (force || rebuildLevel !== 0) {
      floatData[floatCursor] = x1;
      floatData[floatCursor + 1] = y1;
      floatData[floatCursor + 2] = x2;
      floatData[floatCursor + 3] = y2;
      floatData[floatCursor + 4] = lineWidth;
    }
    if (force || rebuildLevel === 2) {
      const rgba = colour != null ? colour : DEFAULT_ARC_COLOUR;
      const secondRgba = secondColour != null ? secondColour : rgba;
      floatData[floatCursor + 5] = flowVelocity;
      byteCursor = (floatCursor + 6) * Float32Array.BYTES_PER_ELEMENT;
      byteData[byteCursor] = LINE_CORNER_ALONG[vertex];
      byteData[byteCursor + 1] = LINE_CORNER_ACROSS[vertex];
      byteData[byteCursor + 2] = 0;
      byteData[byteCursor + 4] = rgba[0];
      byteData[byteCursor + 5] = rgba[1];
      byteData[byteCursor + 6] = rgba[2];
      byteData[byteCursor + 7] = rgba[3] * alpha;
      byteData[byteCursor + 8] = secondRgba[0];
      byteData[byteCursor + 9] = secondRgba[1];
      byteData[byteCursor + 10] = secondRgba[2];
      byteData[byteCursor + 11] = secondRgba[3] * alpha;
      const shadowRgb = shadowColour || [0, 0, 0];
      byteData[byteCursor + 12] = shadowRgb[0];
      byteData[byteCursor + 13] = shadowRgb[1];
      byteData[byteCursor + 14] = shadowRgb[2];
      byteData[byteCursor + 15] = lineStyle;
    }
    buffers.elementDataIndex += 10;
    floatCursor = buffers.elementDataIndex;
  }
}
/**
 * Packs one straight link.
 *
 * Note the line style falls back to `0`, not `1` as the bezier and arc packers do: the line shader
 * treats 0 as "solid" while the curve shaders reserve it. That difference is the artifact's, and is the
 * reason `LINE_TYPE`'s values start at 2.
 */
export function packLinePrimitive(shouldWrite, layer, link, alpha, force, rebuildLevel) {
  if (shouldWrite) {
    const shadowColour = shadowColourFor(link);
    const lineStyle = LINE_TYPE[link.lineStyle] || 0;
    writeLineVertices(
      link.x1, link.y1, link.x2, link.y2, link.webglColour,
      link.webglColour2 || link.webglColour, shadowColour, lineStyle,
      link.width, link.flowVelocity, layer.lineBuffers, alpha, force, rebuildLevel,
    );
  } else {
    layer.lineBuffers.skip();
  }
}
/**
 * Packs a rectangle as one quad, leaving the corner rounding to the fragment shader.
 *
 * ### Buffer layout
 * The same four triangle groups as `packTexturedQuad`, but the texture group is used for geometry
 * rather than an atlas lookup — this shape has no texture. What goes where:
 *
 * | `writeQuadTexture` slot | carries |
 * |---|---|
 * | `u1, v1` | the rectangle's width and height |
 * | `u2, v2` | `0, 0` |
 * | `z1, w1`, `z2, w2` | width and height again, both pairs |
 * | `bankX` | `shapeKind` — a negative code, not a texture bank |
 * | `bankY` | `0` |
 * | `circleRadius` | `-1`, the "not a circle" sentinel |
 * | `startAngle, endAngle` | the first two entries of `margins` |
 * | `cornerRadii`, `textHeight` | as passed |
 *
 * Reusing the angle slots for margins and the bank slot for a shape code is why the triangle shader's
 * attribute names read oddly: one buffer serves circles, images, text and rectangles, and each shape
 * reads the slots it needs. Worth writing down because nothing in the code says it.
 *
 * `shapeKind` is a small negative number the fragment shader switches on: `-1` plain, `-3` a
 * multi-dash border, `-4` a label backing, `-5` a selection border. Its values come from
 * `packRectanglePrimitive`.
 *
 * ### A missing colour becomes a degenerate rectangle, not a skip
 * When `colour` is falsy all four coordinates are zeroed before anything is written, so the quad
 * collapses to a point and the shader draws nothing — while still consuming its slot. Same reasoning as
 * `packQuad` zeroing an unfilled circle's radius: the alternative would shift every later vertex.
 *
 * ### The absolute-position tail
 * On the non-rebuild path, a layer with absolute positioning still re-writes positions and nothing
 * else. That single call is what makes panning cheap for unanchored layers.
 */
export function packRectangleQuad(
  primitive, x1, y1, x2, y2, colour, layer, itemPrimitives, alpha,
  borderWidth, shapeKind, force, rebuildLevel, margins,
  cornerRadii = [0, 0, 0, 0], textHeight = 0,
) {
  const strokeWidth = borderWidth || 0;
  let firstMargin = 0;
  let secondMargin = 0;
  if (margins) {
    firstMargin = margins[0] || 0;
    secondMargin = margins[1] || 0;
  }
  let left = x1;
  let top = y1;
  let right = x2;
  let bottom = y2;
  if (!colour) {
    left = 0;
    right = 0;
    top = 0;
    bottom = 0;
  }
  if (force || rebuildLevel === 2) {
    const shadowColour = shadowColourFor(primitive);
    writeQuadShadow(layer.triangleBuffers, shadowColour);
    writeQuadColours(layer.triangleBuffers, colour, alpha);
    writeQuadPositions(
      layer.triangleBuffers, left, top, right, bottom, strokeWidth,
      primitive.anchorIndex, itemPrimitives, layer.useAbsolutePosition,
    );
    const width = right - left;
    const height = bottom - top;
    writeQuadTexture(
      layer.triangleBuffers, width, height, 0, 0, width, height, width, height,
      shapeKind, 0, -1, firstMargin, secondMargin, cornerRadii, textHeight,
    );
  } else if (layer.useAbsolutePosition) {
    writeQuadPositions(
      layer.triangleBuffers, left, top, right, bottom, strokeWidth,
      primitive.anchorIndex, itemPrimitives, layer.useAbsolutePosition,
    );
  }
}
/**
 * Packs a rectangle primitive as up to two quads: its fill and its border.
 *
 * The two are independent — either, both or neither may be present — and the skip path mirrors that
 * exactly, skipping once per quad that would have been written. Getting that count wrong is what
 * misaligns a buffer, which is why the branch is duplicated rather than folded.
 *
 * ### The margin list grows for a bordered fill
 * The fill's margins start as `[selectionMargin]` and gain `borderWidth / 2` when the shape is both
 * filled and has a non-negative border width, so the fill is inset by half the border rather than
 * bleeding under it. The border quad always passes `[selectionMargin]` alone.
 *
 * ### Shape codes
 * Fill: `-4` for a label backing, `-1` otherwise. Border: `-5` for a selection border, `-4` for a label
 * backing, `-3` when the border style is dashed-or-beyond (`LINE_TYPE` value above 1), `-1` otherwise —
 * checked in that order, so a selection border wins over a dashed one.
 *
 * ### `borderColour` versus `borderWidth`
 * The border is drawn when `borderColour` is defined, but the *fill's* inset depends on
 * `borderWidth >= 0` — two separate tests, and a shape can have a colour with a negative width. The
 * negative width is the artifact's "no border reserved" encoding.
 *
 * Note the border quad passes `cornerRadii ? cornerRadii : undefined`, letting
 * `packRectangleQuad`'s default fill in, while the fill quad passes the value straight through. Same
 * outcome for an absent value; transcribed as found.
 */
export function packRectanglePrimitive(shouldWrite, layer, rectangle, alpha, force, rebuildLevel) {
  const isFilled = rectangle.isFilled;
  const hasBorder = rectangle.borderColour !== undefined;
  const hasBorderWidth = rectangle.borderWidth >= 0;
  if (shouldWrite) {
    const fillMargins = [rectangle.selectionMargin || 0];
    if (isFilled && hasBorderWidth) fillMargins.push(rectangle.borderWidth / 2);
    if (isFilled) {
      const fillShapeKind = rectangle.isLabelBacking ? -4 : -1;
      packRectangleQuad(
        rectangle, rectangle.x1, rectangle.y1, rectangle.x2, rectangle.y2,
        rectangle.webglFillColour, layer, rectangle.itemPrimitives, alpha,
        0, fillShapeKind, force, rebuildLevel, fillMargins,
        rectangle.cornerRadii, rectangle.textHeight,
      );
    }
    if (hasBorder) {
      const isDashedOrBeyond = (LINE_TYPE[rectangle.borderStyle] || 0) > 1;
      let borderShapeKind = -1;
      if (rectangle.isSelectionBorder) borderShapeKind = -5;
      else if (rectangle.isLabelBacking) borderShapeKind = -4;
      else if (isDashedOrBeyond) borderShapeKind = -3;
      packRectangleQuad(
        rectangle, rectangle.x1, rectangle.y1, rectangle.x2, rectangle.y2,
        rectangle.webglBorderColour, layer, rectangle.itemPrimitives, alpha,
        rectangle.borderWidth, borderShapeKind, force, rebuildLevel,
        [rectangle.selectionMargin || 0],
        rectangle.cornerRadii ? rectangle.cornerRadii : undefined,
        rectangle.textHeight,
      );
    }
  } else {
    if (isFilled) layer.triangleBuffers.skip();
    if (hasBorder) layer.triangleBuffers.skip();
  }
}
export { BEZIER_SEGMENTS, JOIN_FRACTION_MAX, LINE_CORNER_ACROSS, LINE_CORNER_ALONG };
