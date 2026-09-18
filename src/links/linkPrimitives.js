/**
 * The two leaf emitters every link renderer shares.
 *
 * Artifact provenance (17925-17951, 17952-17983):
 *
 *   `_A` -> `emitHiddenLink`   `nw` -> `emitLinkLabel`
 *   `QA` -> `OFFSCREEN_ANCHOR`  `JA` -> `DEGENERATE_BEZIER`
 *
 * `emitHiddenLink` is the fallback taken whenever a link turns out to be undrawable — the nodes
 * overlap, or trimming left nothing. It still emits every primitive the link would have had, all
 * collapsed to zero size, so that the primitive list keeps a stable shape from frame to frame.
 *
 * `emitLinkLabel` places one label on a link, shrinking the font until it fits if asked to.
 */

import { LinkShape, ID_SUFFIX_SEPARATOR, STYLE } from '../core/constants.js';
import { measureText } from '../chart/textMeasurement.js';
import { accumulateEditRegion } from './linkEndpoints.js';

/**
 * Where a hidden link's anchors are parked.
 *
 * Anchors carry labels and glyphs, and unlike the link's own primitives they cannot be collapsed
 * to zero size — a glyph at the origin would be drawn at the origin. Moving them far outside any
 * plausible viewport is what actually hides them.
 *
 * The value is `9007199254740`, three digits short of `Number.MAX_SAFE_INTEGER`. Kept exactly:
 * it is large enough to be off any view and small enough that the usual arithmetic on it
 * (scaling, offsetting) stays inside the safe-integer range instead of silently losing precision.
 */
const OFFSCREEN_ANCHOR = 9007199254740;

/**
 * A curve with all four control points at the origin, for a hidden bezier link.
 *
 * Shared and **never cloned**, so nothing downstream may mutate it. That holds in the artifact —
 * the bezier builder stores the reference and the renderers only read it — but it is a live hazard
 * for any future consumer that normalises a curve in place.
 */
const DEGENERATE_BEZIER = Object.freeze({
  xs: [0, 0, 0, 0],
  ys: [0, 0, 0, 0],
  midpoint: 0.5,
  joinFraction: 1,
});

/** How much the font shrinks per attempt when a label is being fitted to a width. */
const LABEL_SHRINK_STEP = 0.85;

/**
 * Emits a link that cannot be drawn, as a full set of zero-sized primitives.
 *
 * Called when the geometry has already been rejected — coincident endpoints, or trimming that
 * left too little to see. The point is **not** to draw nothing: it is to emit the same primitives,
 * with the same ids, that a visible link would have produced. Renderers diff primitive lists
 * between frames, so a link that silently dropped its entries would force a rebuild every time it
 * crossed the visibility threshold, and its labels and glyphs would lose their identity.
 *
 * `setHiddenByGenerator` marks the whole group as suppressed; the zero coordinates are belt and
 * braces for any consumer that draws first and checks later.
 *
 * The body primitive matches the shape the link *would* have had, because the arrowheads are told
 * which shape they belong to and a renderer positions an arrowhead differently on a line, an arc
 * and a bezier. Emitting a line here for a bezier link would leave the arrowheads mis-tagged.
 *
 * The two arrowhead ids are the link's id plus `a1`/`a2`, joined with the sub-id separator — the
 * same convention the visible path uses, which is what lets a link keep its arrowhead identity
 * across the hidden/visible boundary.
 *
 * Note the target arrowhead's `colour2 || colour` fallback: a link with a single colour gives both
 * arrowheads that colour, while a two-colour link gives each end its own. The source arrowhead
 * needs no fallback because it always takes the first colour.
 *
 * Anchors are handled separately from primitives. Slots 0, 1 and 2 are parked at
 * `OFFSCREEN_ANCHOR` rather than zeroed, for the reason given on that constant. Slot 3 upward is
 * left alone, which is a deviation only in appearance — the artifact parks exactly three, and
 * three is the number of label positions a link has (`t`, `t1`, `t2`).
 *
 * `labelItem.pos.t` is still given the **true** midpoint of the two nodes, not the off-screen
 * value. That looks contradictory next to the parked anchors and is not: `pos` is the logical
 * position used for hit testing and for the next frame's layout, whereas the anchor is what the
 * renderer draws against. A hidden link must still answer "where is your label?" correctly.
 *
 * @param {object} emitter primitive emitter (`line`/`arc`/`bezier`/`triangle`/anchor methods)
 * @param {string} id the link's id
 * @param {boolean} hasSourceArrow
 * @param {boolean} hasTargetArrow
 * @param {object} sourceNode read for `_sx`/`_sy`
 * @param {object} targetNode read for `_sx`/`_sy`
 * @param {string} colour
 * @param {string} colour2
 * @param {number} width
 * @param {'arc'|'bezier'|string} shape anything else is treated as straight
 * @param {string} lineStyle
 * @param {number} offset arc offset; ignored for the other shapes
 * @param {*} flow flow-animation state
 * @param {object} [labelItem] carries `pos.t`, which receives the link's midpoint
 */
export function emitHiddenLink(
  emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
  colour, colour2, width, shape, lineStyle, offset, flow, labelItem,
) {
  emitter.setHiddenByGenerator();
  let arrowheadShape = LinkShape.Line;
  if ('arc' === shape) {
    emitter.arc(0, 0, 0, 0, 0, colour, colour2, width, id, lineStyle, false, offset, flow);
    arrowheadShape = LinkShape.Arc;
  } else if ('bezier' === shape) {
    emitter.bezier(DEGENERATE_BEZIER, colour, colour2, width, id, lineStyle, flow);
    arrowheadShape = LinkShape.Bezier;
  } else {
    emitter.line(0, 0, 0, 0, colour, colour2, width, id, lineStyle, flow);
  }
  if (hasSourceArrow) {
    emitter.triangle(
      0, 0, 0, 0, 0, 0, colour, -1, colour, true,
      `${id + ID_SUFFIX_SEPARATOR}a1`, -1, arrowheadShape,
    );
  }
  if (hasTargetArrow) {
    emitter.triangle(
      0, 0, 0, 0, 0, 0, colour2 || colour, -1, colour2 || colour, true,
      `${id + ID_SUFFIX_SEPARATOR}a2`, -1, arrowheadShape,
    );
  }
  if (labelItem) {
    labelItem.pos.t.lx = (sourceNode._sx + targetNode._sx) / 2;
    labelItem.pos.t.ly = (sourceNode._sy + targetNode._sy) / 2;
  }
  emitter.setAnchorPosition(id, OFFSCREEN_ANCHOR, OFFSCREEN_ANCHOR, 0, 0);
  emitter.setAnchorPosition(id, OFFSCREEN_ANCHOR, OFFSCREEN_ANCHOR, 0, 1);
  emitter.setAnchorPosition(id, OFFSCREEN_ANCHOR, OFFSCREEN_ANCHOR, 0, 2);
}

/**
 * Emits one label, optionally shrinking the font until it fits a width limit.
 *
 * Returns whether the label was actually drawn. Empty text emits nothing but **still records an
 * edit region**, so clicking where a label would be starts an edit on an empty label rather than
 * doing nothing.
 *
 * The label's id is `baseId + separator + anchorKey`, defaulting the key to `'t'`. That is the
 * same join used for arrowheads, so a link's label and its arrowheads share one id namespace and a
 * label survives being retargeted between anchor positions.
 *
 * ### The fitting loop
 * `for (; shrinkToFit && width > maxWidth;) { size *= 0.85; width = measure(...); }`
 *
 * Two things are worth knowing about it:
 *
 * - The **first** comparison uses `measuredWidth` as supplied by the caller, and every subsequent
 *   one uses a width this function measures itself. If the caller's figure disagrees with
 *   `measureText`, the loop can enter on a stale value or decline to enter when it should. Left
 *   as-is: the caller's measurement is the one the layout was computed from, so using it for the
 *   entry test is arguably the correct choice, and changing it would move label positions.
 * - There is **no lower bound on the font size**. It terminates, because each pass multiplies the
 *   width by roughly 0.85 and the limit is fixed, but it can shrink text to illegibility rather
 *   than give up. See the note on the discarded parameter below.
 *
 * ### The label box
 * `y` is the *baseline-ish* anchor `topY + size / 2 + padding`, and the box runs from `y - size` to
 * `y`. Its height is therefore exactly **one** font size regardless of how many lines were passed,
 * so for multi-line text the box describes the first line rather than the block. The horizontal
 * padding `wmargin * paddingScale` is applied outside the measured width on both sides.
 *
 * `useFullOffset` does double duty: it selects the full rather than half vertical padding, *and*
 * it selects whether the emitted text carries `options.labelOffset`. The two always move together
 * in both surviving callers.
 *
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {object} emitter primitive emitter
 * @param {string[]} lines the label's text
 * @param {number} centreX
 * @param {number} topY
 * @param {string} baseId
 * @param {boolean} hasBacking
 * @param {string} fontColour
 * @param {string} backColour
 * @param {boolean} isBold
 * @param {object} [item] receives an edit region, if given
 * @param {boolean} shrinkToFit
 * @param {boolean} useFullOffset
 * @param {number} maxWidth
 * @param {number} measuredWidth the caller's width for `lines` at `fontSize`
 * @param {*} unused see below — supplied by both callers, read by neither
 * @param {number} fontSize
 * @param {string} fontFamily
 * @param {string} [anchorKey] one of `t`, `t1`, `t2`; defaults to `t`
 * @param {number} paddingScale
 * @param {object} options reads `labelOffset`, and `avoidLabels` via `accumulateEditRegion`
 * @param {number} anchorIndex
 * @returns {boolean} whether the text was emitted
 *
 * ### A parameter that is supplied and never read
 * The sixteenth parameter is passed by **both** surviving callers — `false` at 18450 and `S` at
 * 18964 — and referenced nowhere in the body. Two different kinds of value means something read
 * it, so this is a **lost use**, not a vestigial argument.
 *
 * The shape of the gap suggests a minimum font size for the fitting loop
 * (`for (; shrinkToFit && width > maxWidth && size > minimum;)`), which would explain both the
 * missing lower bound noted above and a `false` meaning "no floor". That is a hypothesis and it is
 * **not** implemented — guessing a floor would silently change every label that currently shrinks
 * past it. The parameter is kept in position so the call shape stays intact and so a recovered
 * call site still lines up.
 */
export function emitLinkLabel(
  measureContext, emitter, lines, centreX, topY, baseId, hasBacking, fontColour, backColour,
  isBold, item, shrinkToFit, useFullOffset, maxWidth, measuredWidth, unused, fontSize,
  fontFamily, anchorKey, paddingScale, options, anchorIndex,
) {
  let isVisible = true;
  let width = measuredWidth;
  let size = fontSize;
  if (0 === lines.length) isVisible = false;
  const labelId = baseId + ID_SUFFIX_SEPARATOR + (anchorKey || 't');
  while (shrinkToFit && width > maxWidth) {
    size *= LABEL_SHRINK_STEP;
    width = measureText(measureContext, lines, size, isBold, fontFamily).width;
  }
  const padding = STYLE.wmargin * paddingScale;
  const left = centreX - width / 2;
  const baseline = topY + size / 2 + paddingScale / (useFullOffset ? 1 : 2);
  const box = {
    x1: left - padding,
    y1: baseline - size,
    x2: left + width + padding,
    y2: baseline,
  };
  if (isVisible) {
    const yOffset = useFullOffset ? options.labelOffset : 0;
    emitter.text(
      centreX, (box.y1 + box.y2) / 2, lines, fontColour, size, isBold, labelId, anchorIndex,
      fontFamily, true, width, false, hasBacking,
      box.x1, box.y1, box.x2, box.y2, backColour, padding, yOffset,
    );
  }
  if (item) accumulateEditRegion(item, box, size, isVisible, options);
  return isVisible;
}
