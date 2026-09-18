/**
 * Packing the children of an open combo into a circle.
 *
 * Shared constants and the padding heuristic. The packing algorithm itself follows.
 *
 * Refactored from the minified bundle:
 *   `wp` -> `COMBO_ID_PREFIX`        `Mp` -> `COMBO_LINK_ID_PREFIX`
 *   `Yp` -> `TWO_PI`                 `Zp` -> `HALF_PI`
 *   `Dp` -> `paddingMultiplier`
 *
 * The two id prefixes were previously noted here only in prose ("`wp`/`Mp` id prefixes"), which is why
 * `npm run audit:provenance` could not find them — and why I later spent a turn declaring `ex`'s lost
 * combo-link id generator unrecoverable when `Mp` was already sitting in this file. Provenance belongs
 * in the `X -> name` form so it is indexable, not just readable. See GAPS.
 */

import { STYLE } from '../core/constants.js';

/** Prefixes marking synthetic items that represent a combo, rather than user data. */
export const COMBO_ID_PREFIX = '_combo_';
export const COMBO_LINK_ID_PREFIX = '_combolink_';

/** A full turn, and a quarter turn. */
export const TWO_PI = 2 * Math.PI;
export const HALF_PI = Math.PI / 2;

/**
 * Scales padding to the size of the things being packed.
 *
 * Padding is specified in absolute units, which looks right for default-sized nodes and wrong for
 * anything else: the same gap reads as cramped between large nodes and cavernous between small ones.
 * So the mean radius is compared against the default node radius and the padding nudged towards the
 * ratio.
 *
 * The 0.35 damping is the point. A multiplier of exactly `mean / baseRadius` would over-correct —
 * doubling every gap for nodes twice the normal size. Blending 35% of the way towards that ratio
 * tracks the trend while keeping padding close to what was asked for.
 *
 * Returns 1 for default-sized nodes, since the ratio is then 1 and the correction vanishes.
 *
 * @param {number[]} radii
 */
export function paddingMultiplier(radii) {
  const count = radii.length;

  let total = 0;
  for (let i = 0; i < count; i++) total += radii[i];

  const mean = total / count;
  return 1 + 0.35 * (mean / STYLE.baseRadius - 1);
}
