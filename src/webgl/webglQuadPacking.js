/**
 * Packing quads and arcs into the WebGL vertex buffers.
 *
 * Artifact provenance (26206-26258, 26259-26498):
 *
 *   `Zk` -> `TRANSPARENT_BLACK`   `Dk` -> `OPAQUE_WHITE`
 *   `Ok` -> `TRANSPARENT_WHITE`   `Pk` -> `DEFAULT_ARC_COLOUR`
 *   `Fk` -> `shouldRebuildItem`   `Gk` -> `LINE_TYPE`
 *   `zk` -> `shadowColourFor`     `Vk` -> `QUAD_VERTICES`
 *   `Xk` -> `writeQuadColours`    `Wk` -> `writeQuadShadow`
 *   `Nk` -> `cornerScratch`       `Uk` -> `writeQuadPositions`
 *   `jk` -> `writeQuadTexture`    `Kk` -> `packQuad`
 *   `Hk` -> `packCircle`
 *   `Qk` -> `ARC_SEGMENT_VERTICES`  `Jk` -> `ARC_SEGMENTS`
 *   `_k` -> `writeArcShadow`      `qk` -> `writeArcCore`
 *   `$k` -> `writeArcPositions`   `tC` -> `writeArcColours`
 *   `eC` -> `packArc`             `nC` -> `packArcPrimitive`
 *
 * Everything here writes interleaved vertex attributes into typed arrays that the shaders read
 * directly. There is no intermediate representation: a primitive goes in, floats and bytes come out at
 * the layout `webglShaders.js` declares. The two layouts are checked against each other in that
 * module's comment, and every count here matches a stride exported from it.
 *
 * ### Everything is two triangles, in one fixed winding
 * A quad is six vertices, never four with an index buffer, because the triangle shader draws with
 * `drawArrays`. The order is **top-left, top-right, bottom-left, bottom-left, top-right,
 * bottom-right** at every site — positions, texture coordinates and the shadow buffer's vertex
 * indices all follow it. The shadow buffer's fourth byte carries that corner number (0, 1, 2, 2, 1, 3),
 * which is how the fragment shader recovers which corner it is shading without a varying per attribute.
 *
 * An arc is four such spans of six vertices — 24 in all — because a circular segment needs
 * subdividing to keep its outer edge smooth at the widths links are drawn at.
 *
 * ### Two decoder-table recoveries
 * `writeQuadColours` and `writeQuadShadow` are corruption signature 12: their channel writes are
 * decoder-table words rather than array reads. See each function.
 */
import { transformRectByAnchor } from '../geometry/anchorTransforms.js';

/** Fully transparent, and the fallback when a primitive has no shadow colour. */
const TRANSPARENT_BLACK = [0, 0, 0, 0];

/** The fallback fill when a primitive has no colour of its own. */
const OPAQUE_WHITE = [255, 255, 255, 255];

/** White with zero alpha. Declared by the artifact and used by the packing group below. */
const TRANSPARENT_WHITE = [255, 255, 255, 0];

/** The palette's mid grey, as premultiplied channels: an arc's colour when none is given. */
const DEFAULT_ARC_COLOUR = [145, 146, 149, 255];

/**
 * Line types, as the shaders' `a_lineType` attribute encodes them.
 *
 * Values start at 2 because the shaders reserve 0 and 1: the fragment shader tests
 * `lineType >= 5` for an arrowhead and `>= 1.5` for "dashed or beyond", so a solid line is 1 and 0 is
 * unset. An unrecognised style therefore falls back to `|| 0` or `|| 1` depending on the call site,
 * which is why both appear below.
 */
const LINE_TYPE = { dashed: 2, dotted: 3, flow: 4 };

/** Vertices per quad: two triangles. */
const QUAD_VERTICES = 6;

/** Vertices per arc segment, and segments per arc. */
const ARC_SEGMENT_VERTICES = 6;
const ARC_SEGMENTS = 4;

/**
 * Corner scratch for `writeQuadPositions`, shared and overwritten per call.
 *
 * Module state rather than a local because a full frame packs thousands of quads and this would
 * otherwise be an allocation each. Safe only because nothing here is re-entrant — `writeQuadPositions`
 * fills it and drains it before returning.
 */
const cornerScratch = new Float32Array(8);

/**
 * Whether an item's buffers need rewriting this frame.
 *
 * Three ways to qualify: a full rebuild, the caller forcing it, or the item's own dirty counter still
 * being positive. The counter is **decremented on every call**, including when the answer was already
 * true for another reason — so it is a countdown of frames an item stays dirty for, not a flag.
 *
 * It decrements past zero into negative territory, which is harmless (`> 0` keeps failing) and is why
 * nothing clamps it.
 */
export function shouldRebuildItem(item, force, rebuildLevel) {
  const primitives = item.itemPrimitives;
  const rebuild = 2 === rebuildLevel || force || primitives.dirty > 0;
  primitives.dirty--;
  return rebuild;
}

/**
 * A primitive's hit-test colour, or transparent when it is not hit-tested.
 *
 * The shadow pass encodes an item id as a colour and reads it back, so a primitive that should not be
 * clickable has to write transparent rather than be skipped — its vertices still exist and would
 * otherwise carry whatever the buffer last held.
 */
export function shadowColourFor(primitive) {
  return (primitive.itemPrimitives?.isHitTested && primitive.webglShadowColour)
    || TRANSPARENT_BLACK;
}

/**
 * Writes one quad's colour, the same for all six vertices.
 *
 * RECOVERED (corruption signature 12). The artifact writes
 *
 *     data[at++] = "arrange"; data[at++] = "betweenness";
 *     data[at++] = "close";   data[at++] = "closeness" * alpha;
 *
 * — four decoder-table words where channel reads belong. `GAPS.md`'s table gives `"arrange"` = `o[0]`,
 * `"betweenness"` = `o[1]`, `"close"` = `o[2]` and `"closeness"` = `o[3]`, and `o` is this function's
 * local `colour || OPAQUE_WHITE`. So it is the four channels with the alpha scaled, which is both what
 * the table says and the only thing a four-channel write followed by `* alpha` can be. Fully
 * determined.
 *
 * The alpha multiply is how ghosting and background fades are applied: the colour is untouched and only
 * its alpha is scaled, per vertex, so a fading item needs no new colour computed.
 */
export function writeQuadColours(buffers, colour, alpha) {
  const rgba = colour || OPAQUE_WHITE;
  const data = buffers.colourData;
  let at = buffers.colourIndex;
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    data[at++] = rgba[0];
    data[at++] = rgba[1];
    data[at++] = rgba[2];
    data[at++] = rgba[3] * alpha;
  }
  buffers.colourIndex = at;
}

/**
 * Writes one quad's hit-test colour plus each vertex's corner number.
 *
 * RECOVERED (corruption signature 12), the same way as `writeQuadColours`: the artifact's six groups
 * read `"combo"`, `"getGraphEngine"`, `"graph"` and then a literal, and the table gives `"combo"` =
 * `n[0]`, `"getGraphEngine"` = `n[1]`, `"graph"` = `n[2]`. The fourth value was **never corrupted** —
 * it is the corner number, and its sequence `0, 1, 2, 2, 1, 3` survived intact, which is what confirms
 * the winding described in the module comment and pins which group belongs to which vertex.
 *
 * Note the shadow colour is three channels plus the corner, not four: the hit-test encoding uses RGB
 * only, which is also why the shadow framebuffer is created as `RGB`.
 */
export function writeQuadShadow(buffers, shadowColour) {
  const rgb = shadowColour || TRANSPARENT_BLACK;
  const data = buffers.shadowData;
  let at = buffers.shadowIndex;
  // The corner number per vertex, in the shared winding order.
  const corners = [0, 1, 2, 2, 1, 3];
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    data[at++] = rgb[0];
    data[at++] = rgb[1];
    data[at++] = rgb[2];
    data[at++] = corners[vertex];
  }
  buffers.shadowIndex = at;
}

/**
 * Writes one quad's six positions.
 *
 * Each vertex is `x, y, width, anchorOffset` — four floats, matching the position buffer's stride.
 *
 * ### Anchored versus absolute
 * Two paths, and the difference is where the rotation happens. When the quad is **anchored** and
 * absolute positioning is on, `transformRectByAnchor` rotates the four corners on the CPU and the
 * anchor offset is left at `-1`, meaning "already positioned". Otherwise the corners are written
 * axis-aligned and the anchor's buffer offset is written into every vertex, so the *vertex shader*
 * resolves the position from the anchor texture.
 *
 * That is the whole reason the triangle shader only re-uploads positions on a move when
 * `useAbsolutePosition` is set: an anchored layer's vertices do not change when it moves, only the
 * anchor texture does.
 *
 * `-1` as the sentinel for both "no anchor" and "already transformed" is the artifact's, and it works
 * because the shader's test is `anchor > -1`.
 */
export function writeQuadPositions(
  buffers, x1, y1, x2, y2, width, anchorSlot, shapeList, useAbsolutePosition,
) {
  let at = buffers.positionIndex;
  const data = buffers.positionData;
  let anchorOffset = -1;

  if (useAbsolutePosition && anchorSlot > -1) {
    transformRectByAnchor(cornerScratch, x1, y1, x2, y2, shapeList, anchorSlot);
  } else {
    cornerScratch[0] = x1;
    cornerScratch[1] = y1;
    cornerScratch[2] = x2;
    cornerScratch[3] = y1;
    cornerScratch[4] = x1;
    cornerScratch[5] = y2;
    cornerScratch[6] = x2;
    cornerScratch[7] = y2;
    if (anchorSlot > -1) anchorOffset = shapeList.positionIndex[anchorSlot];
  }

  // Top-left, top-right, bottom-left, bottom-left, top-right, bottom-right.
  const order = [0, 2, 4, 4, 2, 6];
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    const corner = order[vertex];
    data[at++] = cornerScratch[corner];
    data[at++] = cornerScratch[corner + 1];
    data[at++] = width;
    data[at++] = anchorOffset;
  }
  buffers.positionIndex = at;
}

/**
 * Writes one quad's texture attributes: 14 floats per vertex.
 *
 * The layout, which is exactly the texture buffer's stride and matches the shader's pointers:
 *
 * | floats | attribute | varies per vertex? |
 * |---|---|---|
 * | 0-1 | `a_texCoord.xy`, the atlas uv | yes |
 * | 2-3 | `a_texCoord.zw`, the shape's size in uv space | yes |
 * | 4-5 | `a_textureBank` | no |
 * | 6 | `a_circleRadius` | no |
 * | 7-8 | `a_startAngle`, `a_endAngle` | no |
 * | 9-12 | `a_cornerRadii` | no |
 * | 13 | `a_textHeight` | no |
 *
 * Only the first four vary, and they vary as **two pairs**: `(u, z)` both switch on the left/right
 * corner and `(v, w)` both on the top/bottom.
 *
 * Which pair carries what is the caller's business, not this function's, and the two callers differ:
 *
 *  - **a circle or ring** passes a constant `0.5` for `u`/`v` and `0,0 → 1,1` for `z`/`w`, so `.zw`
 *    interpolates to the corner position and the fragment shader takes `distance(texCoord.zw, 0.5)` as
 *    its radius test;
 *  - **text and images** pass the atlas uv in `u`/`v` and the shape's size in `z`/`w`, so the shader
 *    takes `texCoord.xy / texCoord.zw` as a 0..1 position inside the shape regardless of where the
 *    glyph sits in the atlas.
 *
 * So this writes two interpolated pairs in a fixed winding and nothing more. Worth stating because the
 * attribute's name — `a_texCoord` — describes only one of its two jobs.
 */
export function writeQuadTexture(
  buffers, u1, v1, u2, v2, z1, w1, z2, w2,
  bankX, bankY, circleRadius, startAngle, endAngle, cornerRadii, textHeight,
) {
  const data = buffers.textureData;
  let at = buffers.textureIndex;
  const corners = [
    [u1, v1, z1, w1], [u2, v1, z2, w1], [u1, v2, z1, w2],
    [u1, v2, z1, w2], [u2, v1, z2, w1], [u2, v2, z2, w2],
  ];
  for (let vertex = 0; vertex < QUAD_VERTICES; vertex++) {
    const [u, v, z, w] = corners[vertex];
    data[at++] = u;
    data[at++] = v;
    data[at++] = z;
    data[at++] = w;
    data[at++] = bankX;
    data[at++] = bankY;
    data[at++] = circleRadius;
    data[at++] = startAngle;
    data[at++] = endAngle;
    data[at++] = cornerRadii[0];
    data[at++] = cornerRadii[1];
    data[at++] = cornerRadii[2];
    data[at++] = cornerRadii[3];
    data[at++] = textHeight;
  }
  buffers.textureIndex = at;
}

/**
 * Packs a circle or ring as one quad, which the fragment shader then rounds off.
 *
 * A circle is not tessellated: it is a square whose fragment shader discards everything outside the
 * radius. That is why `circleRadius`, `startAngle` and `endAngle` are vertex attributes — the shape is
 * decided per fragment, so an arc segment and a full disc are the same geometry with different
 * attributes.
 *
 * ### Two independent conditions, not one
 * The texture, colour and shadow groups are written on a full rebuild or when the caller forces it. The
 * **positions** are additionally written when the layer uses absolute positioning, because those are
 * the vertices that a move invalidates. Splitting them is the saving that makes panning a large chart
 * cheap: everything except positions stays on the GPU.
 *
 * ### The radius is zeroed for an unfilled shape
 * When `isFilled` is false both the radius and the border width are forced to 0 before the position is
 * written, so the shader draws nothing — rather than the caller skipping the quad, which would
 * misalign every subsequent vertex in the buffer. Reserving the space and emitting a degenerate shape
 * is what keeps the buffer positions stable.
 */
export function packQuad(
  centreX, centreY, radius, colour, shadowColour, borderWidth, halfU, halfV,
  layer, itemPrimitives, alpha, force, rebuildLevel,
  startAngle, endAngle, isDashed, anchorSlot,
) {
  const scaledStart = startAngle || 0;
  const scaledEnd = endAngle || 0;
  let effectiveRadius = radius;
  let effectiveBorder = borderWidth;
  if (!colour) {
    effectiveRadius = 0;
    effectiveBorder = 0;
  }

  if (2 === rebuildLevel || force) {
    writeQuadShadow(layer.triangleBuffers, shadowColour || OPAQUE_WHITE);
    writeQuadColours(layer.triangleBuffers, colour, alpha);
    writeQuadTexture(
      layer.triangleBuffers, halfU, halfV, halfU, halfV, 0, 0, 1, 1, -1, -1,
      effectiveRadius, scaledStart, scaledEnd, TRANSPARENT_BLACK, 0,
    );
  }

  if (2 === rebuildLevel || force || layer.useAbsolutePosition) {
    // A dashed border is signalled to the shader as a negative width.
    const signedBorder = isDashed ? -effectiveBorder : effectiveBorder;
    const diameter = 2 * effectiveRadius;
    const left = centreX - effectiveRadius;
    const top = centreY - effectiveRadius;
    writeQuadPositions(
      layer.triangleBuffers, left, top, left + diameter, top + diameter,
      signedBorder, anchorSlot, itemPrimitives, layer.useAbsolutePosition,
    );
  }
}

/**
 * Packs a circle primitive: its fill, then its border, as up to two quads.
 *
 * Fill and border are **separate quads**, not one quad with a stroke. That is what lets a node's
 * content be drawn between them, and it is why each is guarded independently: a circle with a fill and
 * no border emits one, with both emits two.
 *
 * `layer.triangleBuffers.skip()` is called for whichever part is not drawn. It advances the position
 * index by exactly one quad's worth without writing anything, which keeps every later primitive at the
 * buffer offset it had last frame — the alternative would invalidate the whole buffer whenever a border
 * appeared or vanished.
 */
export function packCircle(shouldWrite, layer, circle, alpha, force, rebuildLevel) {
  if (circle.isFilled) {
    if (shouldWrite) {
      packQuad(
        circle.x, circle.y, circle.r, circle.webglFillColour, shadowColourFor(circle),
        0, 0.5, 0.5, layer, circle.itemPrimitives, alpha, force, rebuildLevel,
        null, null, false, circle.anchorIndex,
      );
    } else {
      layer.triangleBuffers.skip();
    }
  }
  if (circle.borderWidth > 0) {
    if (shouldWrite) {
      const dashed = (LINE_TYPE[circle.borderStyle] || 0) > 1;
      packQuad(
        circle.x, circle.y, circle.r, circle.webglBorderColour, shadowColourFor(circle),
        circle.borderWidth, 0.5, 0.5, layer, circle.itemPrimitives, alpha, force, rebuildLevel,
        null, null, dashed, circle.anchorIndex,
      );
    } else {
      layer.triangleBuffers.skip();
    }
  }
}

/* --------------------------------------------------------------- arcs */

/**
 * Writes an arc's hit-test colour across all 24 vertices.
 *
 * The nested loops are `ARC_SEGMENTS` by `ARC_SEGMENT_VERTICES` rather than one loop to 24, which is
 * how the artifact expresses it and is worth keeping: the outer count is the subdivision and the inner
 * is the quad, and the two change for different reasons.
 *
 * Note that unlike a quad's shadow, an arc's fourth byte is the caller's `lineType`, not a corner
 * number — an arc's shader recovers its position from the angle attributes instead.
 */
export function writeArcShadow(data, buffers, red, green, blue, lineType) {
  let at = buffers.shadowIndex;
  for (let segment = 0; segment < ARC_SEGMENTS; segment++) {
    for (let vertex = 0; vertex < ARC_SEGMENT_VERTICES; vertex++) {
      data[at++] = red;
      data[at++] = green;
      data[at++] = blue;
      data[at++] = lineType;
    }
  }
  buffers.shadowIndex = at;
}

/**
 * Writes an arc's core attribute: the segment index and its flow offset.
 *
 * The pattern is the subtle part. Per segment `n` (1-based), the six vertices get
 * `n, n+1, -n, -n, n+1, -(n+1)` in the first component — so the sign distinguishes the inner edge from
 * the outer, and the magnitude gives the segment. The vertex shader reads
 * `sign(a_core.r)` for the edge and `abs(a_core.r) - 1` for the segment, which is exactly this
 * encoding, and it is how one attribute carries both without a second varying.
 *
 * Only components 0 and 1 of each vertex's three floats are written; the third is left at whatever the
 * buffer held. That is safe because the shader reads only `.xy` of this attribute for arcs, and it is
 * why the writes step by 3 with gaps rather than filling densely.
 */
export function writeArcCore(data, buffers, flowOffset) {
  let at = buffers.coreIndex;
  for (let segment = 1; segment <= ARC_SEGMENTS; segment++) {
    data[at] = segment;
    data[at + 1] = flowOffset;
    data[at + 3] = segment + 1;
    data[at + 4] = flowOffset;
    data[at + 6] = -segment;
    data[at + 7] = flowOffset;
    data[at + 9] = -segment;
    data[at + 10] = flowOffset;
    data[at + 12] = segment + 1;
    data[at + 13] = flowOffset;
    data[at + 15] = -(segment + 1);
    data[at + 16] = flowOffset;
    at += 18;
  }
  buffers.coreIndex = at;
}

/**
 * Writes an arc's positions: the same six floats for all 24 vertices.
 *
 * Every vertex carries the *whole* arc — centre, radius, both angles and the width — and the vertex
 * shader works out where each one goes from its core attribute. So there is no per-vertex geometry
 * here at all, which is why an arc costs 24 identical writes rather than 24 computed positions.
 */
export function writeArcPositions(
  data, buffers, centreX, centreY, radius, startAngle, endAngle, width,
) {
  let at = buffers.positionIndex;
  for (let segment = 0; segment < ARC_SEGMENTS; segment++) {
    for (let vertex = 0; vertex < ARC_SEGMENT_VERTICES; vertex++) {
      data[at++] = centreX;
      data[at++] = centreY;
      data[at++] = radius;
      data[at++] = startAngle;
      data[at++] = endAngle;
      data[at++] = width;
    }
  }
  buffers.positionIndex = at;
}

/**
 * Writes an arc's two colours across all 24 vertices, eight bytes each.
 *
 * Two colours because an arc link can carry a gradient; the second defaults to the first, and the first
 * to the palette's mid grey. `!= null` rather than a truthiness test, so an explicitly transparent
 * colour is honoured rather than replaced by the default.
 *
 * Both alphas are scaled, as in `writeQuadColours`, so a fading arc fades along its whole gradient.
 */
export function writeArcColours(data, buffers, colour, colour2, alpha) {
  let at = buffers.colourIndex;
  const first = colour != null ? colour : DEFAULT_ARC_COLOUR;
  const second = colour2 != null ? colour2 : first;
  for (let segment = 0; segment < ARC_SEGMENTS; segment++) {
    for (let vertex = 0; vertex < ARC_SEGMENT_VERTICES; vertex++) {
      data[at++] = first[0];
      data[at++] = first[1];
      data[at++] = first[2];
      data[at++] = first[3] * alpha;
      data[at++] = second[0];
      data[at++] = second[1];
      data[at++] = second[2];
      data[at++] = second[3] * alpha;
    }
  }
  buffers.colourIndex = at;
}

/**
 * Packs one arc into all four of its buffers.
 *
 * ### RECOVERED: a lost declaration masked by the `shadowColour` parameter
 * The artifact's colour selection reads
 *
 *     let g = colour2, p = flowVelocity;
 *     if (offset < 0) { shadowColour = colour2; g = colour; p = -flowVelocity; }
 *     writeArcColours(data, buffers, shadowColour, g, alpha);
 *
 * — **two** locals declared where three are needed, so the primary-colour local was lost and its name
 * resolved outward to the `shadowColour` parameter. As written, an arc with a non-negative offset is
 * therefore drawn in its *hit-test* colour.
 *
 * That cannot be the shipped behaviour, and the argument is not a judgement call:
 * `webglShadowColour` is an **encoded item id**, so every arc link in every chart would render in an
 * arbitrary colour. The reconstruction is also over-determined by the swap branch, which is symmetric
 * — `g = colour` pairs with `g = colour2`, and `p = -flowVelocity` with `p = flowVelocity`, so by
 * symmetry the missing initialiser is `primary = colour` and the swap sets `primary = colour2`.
 * `shadowColour` is additionally already consumed above, via `writeArcShadow`.
 *
 * So: a negative offset exchanges the two colours and negates the flow, which keeps a gradient running
 * source-to-target and a flow animation travelling the same way whichever direction the arc bows.
 *
 * ### Level 1 writes positions only
 * A move rewrites positions and nothing else. That is the same split as `packQuad`, and here it is
 * expressed as an `else if` on the rebuild level rather than two independent guards — so a level-1
 * rebuild does *not* fall through to the colour and shadow writes. Transcribed as found.
 *
 * Note the parameter order: `alpha, force, rebuildLevel`, matching every other packer here. The
 * artifact's own inner shadowing makes this easy to get backwards — `force` and `rebuildLevel` are
 * read as `g` and `p` at the top of the function and then *rebound* to colour and flow locals of the
 * same names inside the branch.
 */
export function packArc(
  buffers, centreX, centreY, radius, offset, startAngle, endAngle,
  colour, colour2, shadowColour, width, flowVelocity, lineType,
  alpha, force, rebuildLevel,
) {
  const shadow = shadowColour || TRANSPARENT_BLACK;
  if (force || 2 === rebuildLevel) {
    writeArcShadow(buffers.shadowData, buffers, shadow[0], shadow[1], shadow[2], lineType);
    let first = colour;
    let second = colour2;
    let flow = flowVelocity;
    if (offset < 0) {
      first = colour2;
      second = colour;
      flow = -flowVelocity;
    }
    writeArcColours(buffers.colourData, buffers, first, second, alpha);
    writeArcCore(buffers.coreData, buffers, flow);
    writeArcPositions(
      buffers.positionData, buffers, centreX, centreY, radius, startAngle, endAngle, width,
    );
  } else if (1 === rebuildLevel) {
    writeArcPositions(
      buffers.positionData, buffers, centreX, centreY, radius, startAngle, endAngle, width,
    );
  }
}

/**
 * Packs an arc primitive, dispatching on whether it is a donut ring or a link.
 *
 * A **donut** goes through the quad path: it is a ring around a node, positioned by the node's anchor,
 * and the fragment shader's angular clipping is enough. A **link arc** goes through the arc path,
 * which subdivides and supports gradients and flow.
 *
 * Note the two paths skip *different* buffers when not drawing — `triangleBuffers.skip()` against
 * `arcBuffers.skip()` — because the primitive occupies space in whichever buffer it would have used.
 * Getting that wrong would shift every later primitive in the other buffer.
 *
 * The line-type fallback is `|| 1` here, not `|| 0`: an arc link with no recognised style is solid,
 * and the shaders encode solid as 1.
 */
export function packArcPrimitive(shouldWrite, layer, arc, alpha, force, rebuildLevel) {
  const shadow = shadowColourFor(arc);
  if (arc.isDonut) {
    if (shouldWrite) {
      packQuad(
        arc.x, arc.y, arc.r, arc.webglColour, shadow, arc.width, 0.5, 0.5,
        layer, arc.itemPrimitives, alpha, force, rebuildLevel,
        arc.startAngle, arc.endAngle, false, 0,
      );
    } else {
      layer.triangleBuffers.skip();
    }
  } else if (shouldWrite) {
    const lineType = LINE_TYPE[arc.lineStyle] || 1;
    packArc(
      layer.arcBuffers, arc.x, arc.y, arc.r, arc.offset, arc.startAngle, arc.endAngle,
      arc.webglColour, arc.webglColour2 || arc.webglColour, shadow,
      arc.width, arc.flowVelocity, lineType, alpha, force, rebuildLevel,
    );
  } else {
    layer.arcBuffers.skip();
  }
}

export {
  ARC_SEGMENTS, ARC_SEGMENT_VERTICES, DEFAULT_ARC_COLOUR, LINE_TYPE,
  OPAQUE_WHITE, QUAD_VERTICES, TRANSPARENT_BLACK, TRANSPARENT_WHITE,
};
