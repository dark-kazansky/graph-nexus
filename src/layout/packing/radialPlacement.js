/**
 * Radial placement: filling concentric shells from the outside in.
 *
 * Unlike `comboConcentricLayout`, which sorts by size and grows rings to fit, this assumes a single
 * uniform item radius and *solves* for each shell's radius from an area estimate. That makes it much
 * cheaper, and appropriate for the `radial` arrange mode where every item is treated alike.
 *
 * Shells are filled **outermost first**, walking backwards through the id list, because the outer
 * shell's capacity is what determines how many items are left for the interior.
 *
 * DEGENERATE INPUT, PRESERVED (GAPS.md §5). A zero item radius makes the area solve `0 / (PI * 0)`,
 * i.e. NaN, so capacity is NaN, the placement loop never executes, and nothing is placed — the extent
 * comes back NaN. It terminates rather than hanging only because `NaN >= 0` is false. Left as found:
 * the cause is unambiguous but the intended behaviour is not, and a zero radius should be unreachable
 * via `legacyRadius`. Pinned by an explicit test so it is visible rather than latent.
 *
 * Refactored from the minified bundle:
 *   Jp -> placeShell   _p -> radialPlacement   qp -> knownIds   $p -> translateArranged
 */

import { forEachValue } from '../../chart/coreUtils.js';

/**
 * Per-shell-population corrections.
 *
 * The area estimate below is derived for a well-populated shell and comes out too generous for a
 * sparse one, where a handful of items would sit on a needlessly wide circle. These pull the shell in
 * and pick a start angle so small shells land on sensible axes — the same instinct as
 * `ringPlacement`, tuned separately because here the radius is solved rather than summed.
 */
const SHELL_CORRECTIONS = {
  2: { startAngle: Math.PI / 2, radiusFactor: 0.75 },
  3: { startAngle: Math.PI / 3, radiusFactor: 0.85 },
  4: { startAngle: 0, radiusFactor: 0.85 },
  5: { startAngle: 0, radiusFactor: 0.9 },
};

/** Applied to a well-populated shell: no correction, starting on the x axis. */
const NO_SHELL_CORRECTION = { startAngle: 0, radiusFactor: 1 };

/**
 * Final radius multiplier, by total item count.
 *
 * A handful of items produces a tiny solved radius, so the reported extent is inflated to leave the
 * arrangement room to breathe. Note `4` shares the `default`, so four items and forty are treated
 * alike.
 */
const EXTENT_MULTIPLIER = { 1: 1, 2: 3, 3: 2.5 };
const DEFAULT_EXTENT_MULTIPLIER = 2;

/**
 * Places one shell and reports where to continue.
 *
 * The shell radius comes from an area argument: choose `shellRadius` so that the area it encloses
 * equals the combined square-area of the items still to place. Writing `d` for the item diameter and
 * `k` for the remaining count, the artifact computes
 *
 *     shellRadius = sqrt(k * d / (PI * d)) * d  =  d * sqrt(k / PI)
 *
 * which satisfies `PI * shellRadius^2 = k * d^2`. The original arithmetic is kept rather than the
 * simplified form, so the floating-point result is bit-identical.
 *
 * Capacity is then how many items of diameter `d` fit around that circumference, capped at the number
 * actually remaining. The scale is applied *after* the capacity decision, so scaling spreads the
 * result without changing how items are distributed between shells.
 *
 * @param {string[]} ids
 * @param {number} radius uniform item radius
 * @param {number} highest index of the outermost unplaced item
 * @param {Object<string, {x, y}>} into mutated in place
 * @param {number} scale
 * @returns {{radius: number, index: number}} `index` is the next `highest`, or -1 when done
 */
export function placeShell(ids, radius, highest, into, scale) {
  // One item left: it is the centre, and there is nothing inside it.
  if (highest === 0) {
    into[ids[0]] = { x: 0, y: 0 };
    return { radius, index: -1 };
  }

  const diameter = 2 * radius;
  const remainingSpan = (highest + 1) * diameter;

  let shellRadius = Math.sqrt(remainingSpan / (Math.PI * diameter)) * diameter;

  let capacity = Math.floor(2 * Math.PI * shellRadius / diameter);
  // Never claim more than are left, or the interior would be asked for a negative count.
  capacity = Math.min(capacity, highest + 1);

  const step = 2 * Math.PI / capacity;

  const { startAngle, radiusFactor } = SHELL_CORRECTIONS[capacity] ?? NO_SHELL_CORRECTION;
  shellRadius *= radiusFactor;

  // Halved because `scale` is expressed against the diameter, not the radius.
  shellRadius *= scale / 2;

  let angle = startAngle;
  for (let placed = 0; placed < capacity; placed++) {
    // Backwards from the end: the outermost shell takes the last ids.
    into[ids[highest - placed]] = {
      x: shellRadius * Math.cos(angle),
      y: shellRadius * Math.sin(angle),
    };
    angle += step;
  }

  return { radius: shellRadius, index: highest - capacity };
}

/**
 * Places every id into concentric shells, and reports the overall extent.
 *
 * The reported radius is the **widest** shell — necessarily the first one placed — inflated by a
 * count-dependent multiplier.
 *
 * @param {string[]} ids
 * @param {number} radius uniform item radius
 * @param {number} scale
 * @returns {{positions: Object<string, {x, y}>, radius: number}}
 */
export function radialPlacement(ids, radius, scale) {
  const positions = {};

  let widest = 0;
  let highest = ids.length - 1;

  do {
    const shell = placeShell(ids, radius, highest, positions, scale);
    widest = Math.max(shell.radius, widest);
    highest = shell.index;
  } while (highest >= 0);

  const multiplier = EXTENT_MULTIPLIER[ids.length] ?? DEFAULT_EXTENT_MULTIPLIER;

  return { positions, radius: widest * multiplier };
}

/**
 * Keeps only the ids that are actually present in `items`.
 *
 * Order is taken from `ids`, not from `items`, so the caller's sequence survives — which matters
 * because every placement here is order-dependent.
 */
export function knownIds(items, ids) {
  const present = [];
  for (let at = 0; at < ids.length; at++) {
    if (items[ids[at]]) present.push(ids[at]);
  }
  return present;
}

/**
 * Shifts every already-arranged item by a fixed offset, then reports completion.
 *
 * Only items flagged `arranged` move: this runs after a placement pass, and anything the pass did not
 * touch should stay where the user left it.
 *
 * @param {Object<string, object>} items mutated in place
 * @param {function} onComplete called as `(items, {})`
 */
export function translateArranged(items, dx, dy, onComplete) {
  forEachValue(items, (item) => {
    if (item.arranged) {
      item.x += dx;
      item.y += dy;
    }
  });

  onComplete(items, {});
}
