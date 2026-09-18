/**
 * Geometry helpers for drawing links.
 *
 * Artifact provenance (18164-18240):
 *
 *   `hw` -> `collapseDegenerateHalf`   `gw` -> `isTooShortForDecoration`
 *   `yw` -> `clipShapeBounds`
 */

import { FINE_SAMPLE_COUNT } from '../geometry/bezierMath.js';

/**
 * The linear length ratio at which one half of a two-segment curve is treated as degenerate.
 *
 * The artifact compares **squared** lengths against `Ud * Ud`, so the effective linear threshold is `Ud` — 50.
 * Note `Ud` is also the fine sampling count used elsewhere in the bezier code, ported under that name; it is
 * reused here as a ratio, which is almost certainly incidental rather than meaningful. Kept as the same
 * constant so the artifact's value is traceable, rather than duplicating `50` under a new name that would
 * imply the two uses are independent.
 */
const DEGENERATE_HALF_RATIO = FINE_SAMPLE_COUNT;

/** Longest decoration that will be drawn, and the fraction of link length it may occupy. */
const MAX_DECORATION_LENGTH = 6;
const DECORATION_LENGTH_FRACTION = 0.1;

/**
 * Drops the shorter half of a two-segment cubic when it is degenerately short.
 *
 * A link routed through a midpoint is stored as two joined cubic segments — seven x values and seven y values,
 * sharing the middle point at index 3. When one half is vanishingly short compared with the other, its control
 * points are numerically unstable and drawing it produces a visible kink, so that half is spliced out and the
 * curve becomes a single cubic.
 *
 * **Mutates both arrays in place** and reports which half went: 1 for the first, 2 for the second, 0 for
 * neither. The caller needs the identity because the two cases leave the remaining segment with different
 * endpoints.
 *
 * RECONSTRUCTION (folded `NaN`). The artifact reads:
 *
 *     const n = (t[3] - t[0]) * (t[3] - t[0]) + -NaN,
 *           o = (t[6] - t[3]) * (t[6] - t[3]) + -NaN;
 *
 * Both `-NaN` terms are folded-away expressions, and both make their whole sum `NaN` — so **every comparison
 * below is false** and the function always returns 0, never collapsing anything. The surviving terms are the
 * squared x differences over each half, and the parameters are parallel x and y arrays (both are spliced
 * identically), so the lost terms are the matching squared y differences. That makes each sum a squared
 * distance, which is exactly what a length comparison needs. Predicted in GAPS section 2 before this module was
 * written.
 *
 * @param {number[]} xs seven x values
 * @param {number[]} ys seven y values
 * @returns {0|1|2} which half was removed
 */
export function collapseDegenerateHalf(xs, ys) {
  const firstHalfSquared = (xs[3] - xs[0]) * (xs[3] - xs[0]) + (ys[3] - ys[0]) * (ys[3] - ys[0]);
  const secondHalfSquared = (xs[6] - xs[3]) * (xs[6] - xs[3]) + (ys[6] - ys[3]) * (ys[6] - ys[3]);

  const threshold = DEGENERATE_HALF_RATIO * DEGENERATE_HALF_RATIO;

  if (firstHalfSquared < secondHalfSquared / threshold) {
    xs.splice(1, 3);
    ys.splice(1, 3);
    return 1;
  }

  if (secondHalfSquared < firstHalfSquared / threshold) {
    xs.splice(3, 3);
    ys.splice(3, 3);
    return 2;
  }

  return 0;
}

/**
 * Whether a link is too short to carry a decoration of a given size.
 *
 * The available length is the straight-line distance between the endpoints less twice the node radius — the
 * part of the link actually visible outside the two nodes.
 *
 * The decoration's required length is a tenth of its nominal size, **capped at 6**. The cap is what makes this
 * work across scales: without it a large decoration would suppress itself on links that could easily carry it.
 *
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {number} decorationSize
 * @param {number} nodeRadius
 * @returns {boolean} true when the decoration should be suppressed
 */
export function isTooShortForDecoration(x1, y1, x2, y2, decorationSize, nodeRadius) {
  const visibleLength = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1)) - 2 * nodeRadius;
  const required = Math.min(MAX_DECORATION_LENGTH, DECORATION_LENGTH_FRACTION * decorationSize);
  return required > visibleLength;
}

/**
 * The bounding box of an item's clip shapes.
 *
 * Starts from a box of the item's own radius (`_c`) centred on the origin, then expands to contain every entry
 * in its clip list (`_cl`). Coordinates are **relative to the item**, which is why the seed box is symmetric
 * about zero rather than positioned.
 *
 * Entries come in two shapes and are distinguished by whether they have a radius: a circle contributes
 * `centre ± r`, and anything else is already a box. The `r` test is truthiness, not presence, so a
 * zero-radius circle is treated as a box — which is correct, since a zero-radius circle has no extent to add
 * and its `x1`/`y1` fields are what carry its position.
 *
 * An item with no clip list yields just the radius box, so the result is always usable.
 *
 * @param {{_c?: number, _cl?: object[]}} item
 * @returns {{x1: number, y1: number, x2: number, y2: number}}
 */
export function clipShapeBounds(item) {
  const radius = item._c || 0;

  return (item._cl || []).reduce((bounds, shape) => {
    if (shape.r) {
      bounds.x1 = Math.min(bounds.x1, shape.cx - shape.r);
      bounds.y1 = Math.min(bounds.y1, shape.cy - shape.r);
      bounds.x2 = Math.max(bounds.x2, shape.cx + shape.r);
      bounds.y2 = Math.max(bounds.y2, shape.cy + shape.r);
      return bounds;
    }

    bounds.x1 = Math.min(bounds.x1, shape.x1);
    bounds.y1 = Math.min(bounds.y1, shape.y1);
    bounds.x2 = Math.max(bounds.x2, shape.x2);
    bounds.y2 = Math.max(bounds.y2, shape.y2);
    return bounds;
  }, { x1: -radius, y1: -radius, x2: radius, y2: radius });
}
