/**
 * Where a link actually starts and stops, and where its labels and edit regions land.
 *
 * Artifact provenance (17913-18016, 18139-18163):
 *
 *   `jA` -> `nodeDrawsBorderOrFill`   `dw` -> `tightModeInset`
 *   `rw` -> `trimLinkEnds`            `sw` -> `backOffForArrowhead`
 *   `fw` -> `joinPointUnusable`       `ew` -> `uprightTextAngle`
 *   `ow` -> `accumulateEditRegion`
 *
 * `trimLinkEnds` is the centre of gravity here. Given the two endpoint positions it decides
 * whether the link is worth drawing at all and, if it is, returns the two *clipped* endpoints
 * — pulled in far enough that the visible line begins at each node's outline rather than under
 * its fill. Everything else in the module either feeds it or handles a special case it left
 * open.
 */

import { endpointClipFraction } from './linkClipping.js';
import { ARROW_AXIS_RATIO, arrowLength } from '../render/arrowheads.js';
import { isOpenCombo } from '../layout-core/nodeShape.js';
import { DEFAULT_OPEN_COMBO_STYLE } from '../core/constants.js';

/** Below this distance the two endpoints are treated as coincident and the link is skipped. */
const COINCIDENT_EPSILON = 0.00001;

/**
 * Shortest drawable link: at least `MIN_VISIBLE_LENGTH` pixels must survive trimming, but never
 * more than `MIN_VISIBLE_FRACTION` of the link's own length.
 *
 * The check is `remaining < min(MIN_VISIBLE_LENGTH / length, MIN_VISIBLE_FRACTION)`, both sides
 * expressed as fractions. Because it is a `min`, the fraction is a **relaxation for short links,
 * not a tightening for long ones**: on anything longer than 60px the 6px floor is the smaller of
 * the two and governs, while below 60px demanding 6px would mean demanding more than 10% of the
 * span, and the 10% cap takes over instead. Without the cap, short links would become
 * undrawable as soon as their nodes touched at all — which for a dense graph is most of them.
 */
const MIN_VISIBLE_LENGTH = 6;
const MIN_VISIBLE_FRACTION = 0.1;

/**
 * Extra clearance demanded when *both* ends carry an arrowhead.
 *
 * Not 2: two arrowheads meeting tip to tip would exactly fill the link, and the result reads as
 * a solid blob rather than a link. 1.5 leaves a visible gap while still allowing shortish links
 * with two arrows to draw.
 */
const DOUBLE_ARROW_CLEARANCE = 1.5;

/** How much of the link tucks under its own arrowhead, as a divisor of the link's width. */
const ARROWHEAD_OVERLAP_DIVISOR = 8;

/** Quarter turn, and the slack allowed around it before a label is flipped upright. */
const QUARTER_TURN = Math.PI / 2;
const UPRIGHT_TOLERANCE = 0.01;

/**
 * Whether a node paints a border or a fill of its own, and so needs the link inset to its edge
 * rather than run to its centre.
 *
 * Three things disqualify a node:
 *   - it has neither a border colour (`b`) nor a fill colour (`c`), so there is no edge to stop
 *     at — the link may as well reach the middle;
 *   - `legacyShapeNodeBehaviour` is on *and* both `w` and `h` are explicitly sized (either
 *     `'auto'` or a non-`NaN` number). Under the legacy behaviour such a node is drawn as a bare
 *     shape and its declared box is not an outline to clip against;
 *   - it is an open combo, whose border is handled separately by `tightModeInset`.
 *
 * When `useSelectedStyle` is set and the options carry a `selectedNode` style, that style's
 * border and fill take precedence — but only where they are present. A selected style that
 * specifies neither falls back to the node's own, so selecting a node cannot make it stop
 * having an outline.
 *
 * @param {object} node item with `b`, `c`, `w`, `h`
 * @param {boolean} useSelectedStyle whether the node is currently selected
 * @param {object} options chart options; reads `selectedNode` and `legacyShapeNodeBehaviour`
 * @returns {boolean}
 */
export function nodeDrawsBorderOrFill(node, useSelectedStyle, options) {
  let borderColour;
  let fillColour;
  if (useSelectedStyle && options.selectedNode) {
    borderColour = options.selectedNode.b || node.b;
    fillColour = options.selectedNode.c || node.c;
  } else {
    borderColour = node.b;
    fillColour = node.c;
  }
  const isLegacySizedShape = true === options.legacyShapeNodeBehaviour
    && (('auto' === node.w || ('number' == typeof node.w && !Number.isNaN(node.w)))
      && ('auto' === node.h || ('number' == typeof node.h && !Number.isNaN(node.h))));
  return !((!borderColour && !fillColour) || isLegacySizedShape || isOpenCombo(node));
}

/**
 * How far a link end should stop short of a node when tight routing is on.
 *
 * "Tight" routing runs links right up to node outlines instead of leaving the usual gap, so it
 * needs an explicit allowance for whatever the node draws at its own edge:
 *   - a node with a border or fill gets `inset`, which callers pass as the link width plus one —
 *     enough for the link's stroke to sit flush against the outline without crossing it;
 *   - an open combo gets its own border width instead, since that is the only thing it paints at
 *     its boundary. `undefined` there means "not overridden", so the shared default is used
 *     rather than treating it as zero.
 *
 * Returns 0 whenever tight routing is off, or when the end carries an arrowhead — the arrowhead
 * already occupies that space and insetting as well would leave a gap.
 *
 * @param {object} options chart options; reads `tight`
 * @param {object} node the endpoint node
 * @param {boolean} hasArrow whether this end draws an arrowhead
 * @param {boolean} isSelected whether the node is selected
 * @param {number} inset allowance for a node that paints its own edge
 * @returns {number}
 */
export function tightModeInset(options, node, hasArrow, isSelected, inset) {
  if (options.tight && !hasArrow) {
    if (nodeDrawsBorderOrFill(node, isSelected, options)) return inset;
    if (isOpenCombo(node)) {
      return (node.oc
        && (undefined === node.oc.bw ? DEFAULT_OPEN_COMBO_STYLE.bw : node.oc.bw)) || 0;
    }
  }
  return 0;
}

/**
 * Clips both ends of a straight link to its endpoint nodes, or reports that there is nothing
 * left to draw.
 *
 * Returns `{ skip: true }` when the link should not be drawn, otherwise
 * `{ skip: false, cx1, cy1, cx2, cy2 }` with the clipped endpoints. Callers that get `skip` fall
 * back to emitting a hidden placeholder so the link still has anchors for its labels and glyphs.
 *
 * The trim at each end is the larger of the node's own clip fraction and the caller-supplied
 * minimum, so a caller can force a gap the node geometry would not have produced. The target end
 * is measured along the reversed direction (`angle + PI`), which is why it uses the negated deltas
 * when the point is finally computed.
 *
 * Three reasons to skip, in order:
 *   - the endpoints are coincident, so there is no direction to trim along;
 *   - what remains after trimming is shorter than `MIN_VISIBLE_LENGTH`, or — on links under 60px,
 *     where that would demand more than a tenth of the span — shorter than
 *     `MIN_VISIBLE_FRACTION` of it;
 *   - what remains cannot fit the arrowheads, scaled up by `DOUBLE_ARROW_CLEARANCE` when both
 *     ends have one.
 *
 * These are folded into one comparison, `remaining < max(lengthFloor, arrowFloor)`, so the
 * strictest applicable rule wins.
 *
 * DEAD PARAMETER — LOST CALL SITE, NOT A DEFECT. `thicknessForTight` defaults to `linkWidth`,
 * and it appears only in `options.tight && hasArrow && thicknessForTight !== linkWidth`, which
 * chooses a *zero* thickness for the clip test. Neither surviving caller passes a fifteenth
 * argument, so the two are always equal and that path is unreachable. The condition is too
 * specific to be accidental — measuring the clip against the link's centre line rather than its
 * full band is exactly what a caller wanting tighter arrowheads would ask for — so this reads as
 * a **third call site that did not survive**, not as broken logic. Transcribed intact so that
 * caller, if it is ever recovered, still works.
 *
 * Argument-order note: the arrowhead measurement is
 * `arrowLength(linkWidth, scale, viewOptions.unzoom, options.arrows)`. The third argument is
 * `arrowLength`'s *size factor*, not a scale — the chart's `unzoom` doubles as the per-arrowhead
 * multiplier here, while this function's own `scale` parameter is the second argument. Recorded
 * because the two are easy to transpose and doing so produces plausible-looking but wrong
 * arrowheads at any zoom other than 1.
 *
 * @returns {{skip: boolean, cx1?: number, cy1?: number, cx2?: number, cy2?: number}}
 */
export function trimLinkEnds(
  x1, y1, x2, y2,
  linkWidth, scale,
  sourceNode, targetNode,
  hasSourceArrow, hasTargetArrow,
  minSourceTrim, minTargetTrim,
  viewOptions, options,
  thicknessForTight = linkWidth,
) {
  const result = {};
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (Math.abs(length) < COINCIDENT_EPSILON) {
    result.skip = true;
  } else {
    const angle = Math.atan2(dy, dx);
    let sourceTrim = endpointClipFraction(
      options.tight && hasSourceArrow && thicknessForTight !== linkWidth ? 0 : linkWidth,
      length, angle, sourceNode._c, sourceNode._cl, x1, y1,
    );
    let targetTrim = endpointClipFraction(
      options.tight && hasTargetArrow && thicknessForTight !== linkWidth ? 0 : linkWidth,
      length, angle + Math.PI, targetNode._c, targetNode._cl, x2, y2,
    );
    sourceTrim = Math.max(minSourceTrim || 0, sourceTrim);
    targetTrim = Math.max(minTargetTrim || 0, targetTrim);
    const remaining = 1 - (sourceTrim + targetTrim);
    let arrowFloor = 0;
    if (hasSourceArrow || hasTargetArrow) {
      arrowFloor = (ARROW_AXIS_RATIO
        * arrowLength(linkWidth, scale, viewOptions.unzoom, options.arrows)) / length;
      if (hasSourceArrow && hasTargetArrow) arrowFloor *= DOUBLE_ARROW_CLEARANCE;
    }
    result.skip = remaining < Math.max(
      Math.min(MIN_VISIBLE_LENGTH / length, MIN_VISIBLE_FRACTION), arrowFloor,
    );
    if (!result.skip) {
      result.cx1 = x1 + sourceTrim * dx;
      result.cy1 = y1 + sourceTrim * dy;
      result.cx2 = x2 + targetTrim * -dx;
      result.cy2 = y2 + targetTrim * -dy;
    }
  }
  return result;
}

/**
 * Pulls a link end back so the line tucks under its arrowhead instead of poking through the tip.
 *
 * The line is shortened by `arrowheadLength`, then pushed forward again by
 * `ceil(linkWidth / ARROWHEAD_OVERLAP_DIVISOR)` so a sliver of it remains inside the arrowhead's
 * base. Without that overlap, antialiasing leaves a hairline seam between the line and the
 * triangle at the join; with it, the two shapes are guaranteed to touch.
 *
 * Both moves are folded into a single displacement of `overlap - arrowheadLength` **away from**
 * the far end. That is normally negative — an arrowhead is longer than a fraction of the link's
 * width — so the net effect is to move the endpoint inward. For an unusually thick link and a
 * small arrowhead it can go positive and push the endpoint outward, which is the correct
 * response: the line is then wide enough to cover the tip on its own.
 *
 * @param {number} x endpoint to move
 * @param {number} y endpoint to move
 * @param {number} farX the other end, defining the direction
 * @param {number} farY the other end, defining the direction
 * @param {number} arrowheadLength distance the arrowhead reaches back along the link
 * @param {number} linkWidth
 * @returns {{x: number, y: number}}
 */
export function backOffForArrowhead(x, y, farX, farY, arrowheadLength, linkWidth) {
  let movedX = x;
  let movedY = y;
  const overlap = Math.ceil(linkWidth / ARROWHEAD_OVERLAP_DIVISOR);
  const length = Math.sqrt((farX - movedX) * (farX - movedX) + (farY - movedY) * (farY - movedY));
  movedX += ((movedX - farX) / length) * (overlap - arrowheadLength);
  movedY += ((movedY - farY) / length) * (overlap - arrowheadLength);
  return { x: movedX, y: movedY };
}

/**
 * Whether a two-segment curve's join point is unusable against one of its endpoint nodes, in
 * which case the caller drops that half and draws a single cubic.
 *
 * Two independent failures:
 *   - the join lies inside the node. Measured with `endpointClipFraction` over a span of
 *     `distance + width` — the extra width being the same allowance the link's own stroke needs —
 *     and a clip fraction above 1 means the node covers the whole of it.
 *   - the join's projection onto the link direction falls short of `minProjection`. This catches a
 *     join that is outside the node but doubles back, which would draw a curve that leaves the
 *     node and immediately re-enters it.
 *
 * Note the empty shape list: only the node's bounding radius is consulted, never its detailed
 * clip shapes. That is a deliberate coarsening rather than an omission — this is a keep-or-drop
 * decision about a whole curve segment, and using exact shapes would make it flicker as a node's
 * outline changed under it. The `minProjection > 0` guard means the second test is opt-in.
 *
 * @param {number} joinX join point
 * @param {number} joinY join point
 * @param {object} node endpoint node with `x`, `y`, `_c`
 * @param {number} width link width plus one
 * @param {number} minProjection required reach along the link, or 0 to skip the test
 * @param {number} dirX unit link direction
 * @param {number} dirY unit link direction
 * @returns {boolean}
 */
export function joinPointUnusable(
  joinX, joinY, node, width, minProjection, dirX, dirY,
) {
  const distance = Math.sqrt(
    (joinX - node.x) * (joinX - node.x) + (joinY - node.y) * (joinY - node.y),
  );
  const angle = Math.atan2(joinY - node.y, joinX - node.x);
  const projection = (joinX - node.x) * dirX + (joinY - node.y) * dirY;
  return endpointClipFraction(0, distance + width, angle, node._c, [], node.x, node.y) > 1
    || (minProjection > 0 && projection < minProjection);
}

/**
 * Flips a label's rotation by half a turn when it would otherwise render upside down.
 *
 * Text laid along a link should stay readable, so any angle that has tipped past vertical is
 * rotated by PI to bring it back the right way up. The `UPRIGHT_TOLERANCE` slack keeps a label
 * that is a hair off vertical from flipping back and forth as the link is dragged.
 *
 * The two bounds are **deliberately asymmetric**: `> QUARTER_TURN + tolerance` but
 * `< -QUARTER_TURN + tolerance`, where symmetry would want `-QUARTER_TURN - tolerance`. The
 * consequence is that exactly `-PI/2` flips and exactly `+PI/2` does not — and since
 * `-PI/2 + PI === +PI/2`, both vertical cases end up rendered at the *same* angle. A symmetric
 * pair would leave the two verticals rendered half a turn apart, so a link crossing the vertical
 * would visibly snap. Transcribed as-is; the asymmetry is the point.
 *
 * @param {number} angle radians
 * @returns {number} radians, upright
 */
export function uprightTextAngle(angle) {
  let upright = angle;
  if (upright > QUARTER_TURN + UPRIGHT_TOLERANCE
    || upright < -QUARTER_TURN + UPRIGHT_TOLERANCE) {
    upright += Math.PI;
  }
  return upright;
}

/**
 * Records the screen box a label occupies, for in-place text editing and for label avoidance.
 *
 * Two separate consumers, which is why this does two things that look unrelated:
 *   - `item._edit[index]` is the region an editing caret is placed over. Repeat calls for the same
 *     index **union** the boxes rather than replacing them, because a multi-line or multi-part
 *     label arrives one piece at a time and the caret needs to cover all of it.
 *   - `item._cl` gains a copy of the box when `avoidLabels` is on and the label is actually
 *     visible, so layout and link routing treat the label as part of the node's footprint.
 *
 * `hib` ("hidden by base"?) is cleared on every call: reaching here at all means this label is
 * being drawn, so any earlier suppression no longer holds.
 *
 * Note that `fs` is recorded only when the entry is **created**. A later union keeps the first
 * font size rather than the largest, so an entry built from pieces at differing sizes reports the
 * size of whichever piece arrived first. Transcribed as-is: the caret is sized from the union box,
 * not from `fs`, so nothing downstream reads a stale value — but it is a trap for a future caller
 * that does.
 *
 * @param {object} item the link or node owning the label
 * @param {{x1: number, y1: number, x2: number, y2: number}} box the label's screen box
 * @param {number} fontSize
 * @param {boolean} isVisible whether the label is drawn
 * @param {object} options chart options; reads `avoidLabels`
 * @param {number} [index] which label slot this is
 */
export function accumulateEditRegion(item, box, fontSize, isVisible, options, index = 0) {
  if (!item._edit) item._edit = [];
  let region = item._edit[index];
  if (region) {
    region.hib = false;
    region.x1 = Math.min(region.x1, box.x1);
    region.x2 = Math.max(region.x2, box.x2);
    region.y1 = Math.min(region.y1, box.y1);
    region.y2 = Math.max(region.y2, box.y2);
  } else {
    region = { fs: fontSize, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, hib: false };
  }
  item._edit[index] = region;
  if (options.avoidLabels && isVisible && item._cl) {
    item._cl.push({ x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 });
  }
}
