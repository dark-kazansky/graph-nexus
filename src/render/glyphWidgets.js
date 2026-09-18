/**
 * Building the drawable widgets for a node's glyphs, and the self-link anchor they displace.
 *
 * Artifact provenance (23046-23159):
 *
 *   `ZI` -> `describeGlyphWidget`   `DI` -> `glyphOffsetsAndSelfLink`
 *   `OI` -> `describeNodeGlyphs`    `FI` -> `describeBubbleGlyphs`
 *   `CI`/`SI` -> `BASE_GLYPH_INSET` / `NON_AUTO_EXTRA_INSET`
 *   `PI` -> the sub-id separator
 *
 * `glyphPlacement.js` answers *where on the outline* a glyph goes. This module answers *what shape it
 * is* — a circle for a plain glyph, a rounded pill when the glyph carries text wide enough to need one
 * — and it also produces the **self-link anchor**, the point a node's self-loop attaches to, which has
 * to move out of the way of whatever glyphs are present.
 *
 * Two layouts:
 *  - `describeNodeGlyphs` — glyphs pinned around a node's outline, each at its own position.
 *  - `describeBubbleGlyphs` — glyphs in a horizontal **row**, for a bubble/tooltip.
 */

import { PrimitiveType, ID_SUFFIX_SEPARATOR, STYLE, DEFAULT_OPEN_COMBO_STYLE } from '../core/constants.js';
import { interpolate } from '../chart/coreUtils.js';
import { glyphRadius, glyphStyle, glyphContent, effectiveScale, GLYPH_BORDER_RADIUS_STEPS, GLYPH_MIN_SCALE } from '../text/glyphSizing.js';
import { hasUsableDimensions as usableDimension } from '../layout-core/nodeShape.js';
import { makeCircleDescriptor } from '../items/itemStyleRendering.js';
import { glyphOffset, compassGlyphOffset } from '../text/glyphPlacement.js';

/**
 * How far inside the node's bounding box a glyph's anchor sits, before adjustments.
 *
 * `BASE_GLYPH_INSET` applies always; `NON_AUTO_EXTRA_INSET` is added for a node that is neither
 * fully-dimensioned nor rectangular, where the outline bows away from the box corners and a glyph needs to come
 * further in to stay on it.
 */
const BASE_GLYPH_INSET = 3;
const NON_AUTO_EXTRA_INSET = 2;

/**
 * How far a label-bearing node's secondary adjustment lifts a glyph.
 *
 * Negative because screen y grows downward: content in the node pushes corner glyphs *up*. Kept as the
 * artifact's bare `-8` rather than derived from a font metric, because nothing in the bundle relates it
 * to one.
 */
const CONTENT_GLYPH_LIFT = -8;

/**
 * Whether both of a node's dimensions are **usable** — either the literal `'auto'` or a real number.
 *
 * NOT "is auto-sized", which is what the shape of the test suggests and what I first called it. The
 * predicate is `('auto' === w || (typeof w === 'number' && !isNaN(w)))` on both axes, so it is **true
 * for a fixed size too**; it is false only when a dimension is missing, non-numeric or `NaN`. The same
 * predicate appears in `linkEndpoints.js`'s `nodeDrawsBorderOrFill`, where it is already documented that
 * way.
 *
 * The distinction is not cosmetic: it decides the extra glyph inset and the legacy one-pixel nudge, and
 * reading it as "auto-sized" inverts the behaviour for every explicitly sized node.
 */
function hasUsableDimensions(item) {
  // The predicate itself now lives in `nodeShape.js`, so there is one definition of it. The note above
  // is why it matters that it is not read as "is this auto-sized".
  return usableDimension(item.w) && usableDimension(item.h);
}

/**
 * Whether a glyph has anything to draw. A glyph with no colour, no font icon and no image is a
 * placeholder and is skipped everywhere.
 */
function glyphIsDrawable(glyph) {
  return !!(glyph.c || glyph.fi || glyph.u);
}

/**
 * One glyph's widget: a circle, or a rounded pill when the glyph carries text.
 *
 * ### The open-combo shrink
 * A combo being opened animates from node-sized to container-sized, and its glyphs have to travel with
 * it. `comboScale` drives that, and the three `interpolate(comboScale, 0, 1, …, 0)` calls all run
 * *to zero* — so at full scale the adjustment vanishes and the glyph sits at the plain offset, while at
 * zero scale it is displaced by the full amount. The scale factors are taken against
 * `STYLE.baseRadius`, the nominal node radius, which is what makes the motion proportional to how far
 * the combo has grown beyond a normal node.
 *
 * There are **two separate `comboScale` effects, gated differently**, which is easy to miss:
 *  - the **extent shrink** above is skipped when the node has usable dimensions;
 *  - the **radial inset** below is applied to **any** open combo, regardless.
 *
 * So a fully-dimensioned open combo still moves as `comboScale` changes — by half a glyph radius at
 * full scale — it just does not have its extents rewritten. Asserted both ways, because "such combos
 * ignore comboScale" is the natural and wrong reading.
 *
 * For a **round** open combo there is an extra term, `(√2 - 1) × (baseRadius - xoff)`, and then
 * `halfHeight` is overwritten with `halfWidth`. That squares the box up: a round combo's glyphs must
 * sit on a circle, so both extents have to agree, and `√2 - 1` is the radial slack between a square's
 * half-side and its half-diagonal. Note this term is additionally scaled by the item's own `e`.
 *
 * ### Which placement function
 * A **numeric** position, or a **round open combo**, goes to `glyphOffset` — treated as an angle. A
 * compass position on anything else goes to `compassGlyphOffset` — treated as an edge or corner. The
 * difference decides whether a glyph lands on a box's actual corner or on the circle through it.
 *
 * Both receive the `hasUsableDimensions` flag, which those functions call `useMinExtent` and
 * `skipDiagonalCorrection` respectively. Those names describe each function's local behaviour; the
 * caller's meaning is the same single fact in both cases.
 *
 * ### Pill geometry
 * With a `glyphWidth` the result is a rect of that width and `2 × radius` height, with fully rounded
 * ends (`cornerRadii` all equal to the radius). It is positioned so it **grows away from the node**:
 *  - `left` — the pill's *right* edge sits at the anchor plus a radius, so it extends leftward;
 *  - `centre` — centred on the anchor;
 *  - anything else (`right`) — the *left* edge sits at the anchor minus a radius, extending rightward.
 *
 * Without a `glyphWidth` it is simply a circle at the anchor.
 */
export function describeGlyphWidget(glyph, offsets, shape, glyphWidth, id, sized) {
  const {
    isRect, isOpenCombo, halfWidth, halfHeight, openCombo, e: itemScale,
  } = shape;
  const { secondaryCardinalAdjust, xoff, yoff } = offsets;
  const isRoundOpenCombo = isOpenCombo && !isRect;
  let extentX = halfWidth - xoff;
  let extentY = halfHeight - yoff;

  if (isOpenCombo && !sized) {
    const scaledX = (xoff / STYLE.baseRadius) * (extentX + xoff);
    const scaledY = (yoff / STYLE.baseRadius) * (extentY + yoff);
    extentY += yoff - interpolate(openCombo.comboScale, 0, 1, scaledY, 0);
    extentX += xoff - interpolate(openCombo.comboScale, 0, 1, scaledX, 0);
    if (!isRect) {
      const radialSlack = (Math.SQRT2 - 1) * (STYLE.baseRadius - xoff);
      extentX += interpolate(openCombo.comboScale, 0, 1, radialSlack * itemScale, 0);
      extentY = extentX;
    }
  }

  const radius = glyphRadius(glyph, shape);
  let inset = 0;
  if (isOpenCombo) {
    inset = interpolate(openCombo.comboScale, 0, 1, 0, glyphRadius(glyph, shape) / 2);
  }

  const anchor = Number.isFinite(glyph.p) || isRoundOpenCombo
    ? glyphOffset(glyph.p, extentX, extentY, isOpenCombo ? undefined : glyph.r, sized, shape, inset)
    : compassGlyphOffset(
      glyph.p, extentX, extentY, secondaryCardinalAdjust, sized, shape, inset,
    );
  const { gdx, gdy } = anchor;

  if (glyphWidth) {
    let x1;
    let x2;
    switch (anchor.growDirection) {
      case 'left':
        x2 = gdx + radius;
        x1 = x2 - glyphWidth;
        break;
      case 'centre':
        x1 = gdx - glyphWidth / 2;
        x2 = gdx + glyphWidth / 2;
        break;
      default:
        x1 = gdx - radius;
        x2 = x1 + glyphWidth;
    }
    return {
      id,
      type: PrimitiveType.rectangle,
      x1,
      y1: gdy - radius,
      x2,
      y2: gdy + radius,
      cornerRadii: [radius, radius, radius, radius],
    };
  }
  return { id, type: PrimitiveType.circle, x: gdx, y: gdy, r: radius };
}

/**
 * The glyph inset pair, and the self-link anchor.
 *
 * Returned together because both depend on the same measurements and the artifact computes them in one
 * pass.
 *
 * ### The insets
 * Start at `BASE_GLYPH_INSET`, then:
 *  - a node that is **missing a dimension and not rectangular** gains `NON_AUTO_EXTRA_INSET` on both axes,
 *    and, if it has content, the same amount on the secondary adjustment;
 *  - a **legacy fully-dimensioned non-combo** gains one further pixel on each axis. A nudge kept
 *    only for the legacy shape behaviour, which is exactly the kind of compatibility detail that cannot
 *    be derived and must be transcribed.
 *
 * The secondary adjustment's `dy` starts at `CONTENT_GLYPH_LIFT` when the node has content, lifting
 * corner glyphs clear of it.
 *
 * ### The self-link anchor
 * Two shapes. For a **round open combo** the anchor is pushed out along the diagonal by the combo's own
 * border, scaled by the ratio of the node's half-width to the nominal radius — and its `e` carries that
 * ratio so the self-loop scales with the combo. For everything else the anchor sits at the node's
 * top-left corner, moved in by the insets net of the secondary adjustment, with `e` of 1.
 *
 * `w: false` on both marks the anchor as not-wide; `describeBubbleGlyphs` produces the `w: true` form.
 *
 * MASKED BINDINGS, PRESERVED. Inside the open-combo branch the artifact shadows **six** outer names at
 * once — `e`, `n`, `o`, `r`, `l` and `c` are all re-declared as local numbers, hiding the shape, the
 * legacy flag, the half-height, the content flag and both inset accumulators. The shadowed `l`/`c` are
 * then adjusted (`-= NON_AUTO_EXTRA_INSET`) and used *instead of* the outer insets, which is why the
 * branch reads as though it ignores them. Renamed here; the arithmetic is unchanged. This is the
 * densest instance of the pattern found in the bundle.
 *
 * The inner `if (isOpenCombo && !isRect)` is **redundant** — the branch is already inside that test —
 * and is kept as written.
 */
export function glyphOffsetsAndSelfLink(item, shape, legacyShapeNodeBehaviour) {
  const { halfHeight, halfWidth, hasContent, isOpenCombo, isRect } = shape;
  const sized = hasUsableDimensions(item);
  const secondaryCardinalAdjust = { dx: 0, dy: hasContent ? CONTENT_GLYPH_LIFT : 0 };
  let xoff = BASE_GLYPH_INSET;
  let yoff = BASE_GLYPH_INSET;

  if (!sized && !isRect) {
    xoff += NON_AUTO_EXTRA_INSET;
    yoff += NON_AUTO_EXTRA_INSET;
    if (hasContent) {
      secondaryCardinalAdjust.dx += NON_AUTO_EXTRA_INSET;
      secondaryCardinalAdjust.dy += NON_AUTO_EXTRA_INSET;
    }
  }
  if (legacyShapeNodeBehaviour && sized && !isOpenCombo) {
    xoff++;
    yoff++;
  }

  let selfLinkInfo;
  if (isOpenCombo && !isRect) {
    const comboStyle = item.oc;
    const borderHalfDiagonal = ((comboStyle.w || DEFAULT_OPEN_COMBO_STYLE.w || 0)
      + (comboStyle.bw || DEFAULT_OPEN_COMBO_STYLE.bw || 0)) / 2 / Math.SQRT2;
    const comboWidthRatio = comboStyle.w / 2 / STYLE.baseRadius;
    const nodeWidthRatio = halfWidth / STYLE.baseRadius;
    let insetX = xoff;
    let insetY = yoff;
    if (isOpenCombo && !isRect) {
      insetX -= NON_AUTO_EXTRA_INSET;
      insetY -= NON_AUTO_EXTRA_INSET;
    }
    const pushOut = (borderHalfDiagonal * nodeWidthRatio) / comboWidthRatio;
    selfLinkInfo = {
      e: nodeWidthRatio,
      x: -pushOut - insetX,
      y: -pushOut - insetY,
      w: false,
    };
  } else {
    selfLinkInfo = {
      e: 1,
      x: -halfWidth + (xoff - secondaryCardinalAdjust.dx),
      y: -halfHeight + (yoff - secondaryCardinalAdjust.dy),
      w: false,
    };
  }

  return { selfLinkInfo, glyphOffsetInfo: { xoff, yoff, secondaryCardinalAdjust } };
}

/**
 * Every glyph widget for a node, plus the self-link anchor and the glyphs' lower bound.
 *
 * Returns `{ selfLinkInfo }` alone when the node has no glyphs — the anchor is still needed if
 * `selfLinks` is on, which is why the offsets are computed when *either* glyphs or self-links are
 * present.
 *
 * A glyph's id is its item's id, the separator, then its **position** with its radius appended when one
 * was given (`ne`, or `ne-12`). Two glyphs at the same compass point with different radii therefore get
 * distinct ids, and two at the same point with the same radius collide — which is what makes the
 * position-plus-radius pair the identity of a glyph.
 *
 * ### The two accumulators
 * **`maxOverlapScale`** takes the largest `e` among glyphs landing in the node's **top-left quadrant**
 * (both coordinates negative), and multiplies the self-link's `e` by it at the end. That quadrant is
 * where a self-loop is drawn, so a glyph there has to push the loop outward; glyphs elsewhere do not.
 * The test uses the widget's own coordinates, so it works for both circles and pills.
 *
 * **`bottom`** is the lowest extent among glyphs with **no explicit radius**. Glyphs with a radius are
 * excluded because their reach is caller-specified rather than derived, so they are not allowed to grow
 * the node's reported bounds.
 *
 * The border allowance added to a pill's width is `STYLE.glyphBorderWidth × effectiveScale`, halved —
 * half a border on each side of the text.
 */
export function describeNodeGlyphs(
  item, shape, measureContext, fontDefaults, { selfLinks, legacyShapeNodeBehaviour },
) {
  let selfLinkInfo;
  let glyphOffsetInfo;
  const { isOpenCombo } = shape;
  const glyphs = isOpenCombo ? (item.oc && item.oc.g) : item.g;

  if (glyphs || selfLinks) {
    const computed = glyphOffsetsAndSelfLink(item, shape, legacyShapeNodeBehaviour);
    selfLinkInfo = computed.selfLinkInfo;
    glyphOffsetInfo = computed.glyphOffsetInfo;
  }
  if (!glyphs) return { selfLinkInfo };

  const widgets = [];
  let maxOverlapScale = 1;
  let bottom = 0;
  const sized = hasUsableDimensions(item);

  for (let at = 0; at < glyphs.length; at++) {
    const glyph = glyphs[at];
    if (!glyphIsDrawable(glyph)) continue;
    const borderAllowance = STYLE.glyphBorderWidth * effectiveScale(glyph, shape);
    const id = `${item.id}${ID_SUFFIX_SEPARATOR}${
      glyph.p + (Number.isFinite(glyph.r) ? `-${glyph.r}` : '')}`;
    const { content, glyphWidth } = glyphContent(glyph, measureContext, true, fontDefaults, shape);
    const widget = describeGlyphWidget(
      glyph, glyphOffsetInfo, shape,
      glyphWidth ? glyphWidth + borderAllowance / 2 : undefined,
      id, sized,
    );
    const style = glyphStyle(glyph, shape);
    widgets.push({ ...widget, ...style, content });

    const inTopLeftQuadrant = (widget.type === PrimitiveType.rectangle
      && widget.x1 < 0 && widget.y1 < 0)
      || (widget.type === PrimitiveType.circle && widget.x < 0 && widget.y < 0);
    if (inTopLeftQuadrant && glyph.e) maxOverlapScale = Math.max(maxOverlapScale, glyph.e);

    if (!Number.isFinite(glyph.r)) {
      bottom = Math.max(
        bottom,
        widget.type === PrimitiveType.rectangle ? widget.y2 : widget.y + widget.r,
      );
    }
  }

  if (selfLinkInfo) selfLinkInfo.e *= maxOverlapScale || 1;
  return { glyphWidgetDefs: widgets, glyphBounds: { bottom }, selfLinkInfo };
}

/**
 * Glyph widgets laid out in a horizontal row, for a bubble.
 *
 * Returns `{}` — not `undefined` — when there are no glyphs, so callers can destructure the result
 * unconditionally.
 *
 * ### The layout
 * The total span is measured first, summing each adjacent pair as
 * `radius(left) + gap + radius(right)`. Note this sums **pairs**, so a run of three glyphs counts the
 * middle one's radius twice — which is correct, since it is adjacent on both sides.
 *
 * Glyphs are then walked **right to left** and `unshift`ed, so the result comes out left to right while
 * the cursor only ever moves in one direction. The cursor starts at 0 — flush right — unless the item
 * has **no label**, in which case the row is centred by
 * `(span + radius(first) - radius(last)) / 2`. The asymmetric correction is what centres the *visual*
 * extent rather than the anchor positions, since the first and last glyphs may differ in size.
 *
 * `right` in the returned bounds is the cursor plus the last glyph's radius plus
 * `GLYPH_BORDER_RADIUS_STEPS` as a trailing margin.
 *
 * The self-link anchor here is the `w: true` form, offset left of the row by half of
 * `STYLE.selfLinkOff` scaled by the first glyph's `e`.
 *
 * NAMING NOTE. `GLYPH_BORDER_RADIUS_STEPS` and `GLYPH_MIN_SCALE` are this project's names for the
 * artifact's `kp` and `Cp`, chosen from their *other* call sites. Here they serve as a trailing margin
 * and an inter-glyph gap respectively — the same constants doing an unrelated job, which is ordinary in
 * a minified bundle. Imported under their existing names rather than duplicated, with the mismatch
 * recorded so nobody assumes the names describe this use.
 *
 * Ids are sequential (`0`, `1`, …) over the **drawable** glyphs only, so a skipped placeholder does not
 * consume an index — unlike `describeNodeGlyphs`, where ids come from the position and skipping leaves a
 * gap. The two schemes differ because a row has no position to name.
 */
export function describeBubbleGlyphs(item, shape, measureContext, fontDefaults) {
  const glyphs = shape.isOpenCombo ? (item.oc && item.oc.g) : item.g;
  if (!glyphs || 0 === glyphs.length) return {};

  const widgets = [];
  const y = 0;
  const lastIndex = glyphs.length - 1;
  let span = 0;
  for (let at = 0; at < lastIndex; at++) {
    span += glyphRadius(glyphs[at], shape) + GLYPH_MIN_SCALE + glyphRadius(glyphs[at + 1], shape);
  }

  let cursor = 0;
  const hasNoLabel = !item.t || ('string' == typeof item.t && 0 === item.t.length);
  if (hasNoLabel) {
    cursor = (span + glyphRadius(glyphs[0], shape) - glyphRadius(glyphs[lastIndex], shape)) / 2;
  }
  const right = cursor + (glyphRadius(glyphs[lastIndex], shape) + GLYPH_BORDER_RADIUS_STEPS);
  const firstScale = glyphs[0].e || 1;
  const selfLinkInfo = {
    w: true,
    x: cursor - span - (firstScale * STYLE.selfLinkOff) / 2,
    y,
    e: firstScale,
  };

  let idIndex = 0;
  for (let at = lastIndex; at >= 0; at--) {
    const glyph = glyphs[at];
    if (!glyphIsDrawable(glyph)) continue;
    const id = `${item.id}${ID_SUFFIX_SEPARATOR}${idIndex++}`;
    const { content } = glyphContent(glyph, measureContext, false, fontDefaults);
    const style = glyphStyle(glyph, shape);
    widgets.unshift(makeCircleDescriptor(
      id, cursor, y, glyphRadius(glyph, shape), style.border, style.fill, content,
    ));
    if (at > 0) {
      cursor -= glyphRadius(glyphs[at], shape) + GLYPH_MIN_SCALE
        + glyphRadius(glyphs[at - 1], shape);
    }
  }

  return { glyphWidgetDefs: widgets, selfLinkInfo, glyphBounds: { right } };
}
