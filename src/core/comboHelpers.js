/**
 * Small helpers used by the combo data manager.
 *
 * Ported ahead of their caller (`ex`, lines 12425–13288), which is deferred — see GAPS §0. Both are self-contained
 * and neither depends on the chart state, so they can stand alone.
 *
 * Refactored from the minified bundle:
 *   nx -> normaliseAdaptMode   ox -> addMissing
 */

import { oneOf } from '../chart/coreUtils.js';

/** How much of the chart a combo operation adapts. */
export const ADAPT_MODES = ['all', 'inCombo', 'none'];

/**
 * Validates an `adapt` option, falling back when it is not one of the three modes.
 *
 * The artifact writes this as `indexOf` followed by reading the element back out of the list — which returns the
 * caller's own value, since a match means they are equal. Written here as the equivalent `oneOf`.
 */
export function normaliseAdaptMode(mode, fallback) {
  return oneOf(ADAPT_MODES, mode, fallback);
}

/**
 * Appends every id from `additions` that `target` does not already contain.
 *
 * Mutates `target` and reports whether anything was added, which is what lets the caller skip writing the combo
 * back when nothing changed.
 *
 * The single-addition fast path avoids building a lookup table for the overwhelmingly common case of adding one
 * item; for more than one it builds a set first, so the whole operation stays linear rather than quadratic.
 *
 * CORRUPTION FIXED (GAPS §2). The fast path in the artifact reads:
 *
 * ```js
 * if (-1 === t.indexOf("arrange")) { t.push("arrange"); return true; }
 * ```
 *
 * `"arrange"` is a **substituted literal**, not a real string — it is `e[0]` in the decoder table built up in
 * GAPS §2, the same substitution already confirmed at a dozen other sites. Left as found, the fast path would test
 * for and append the literal string `"arrange"` instead of the caller's id, so adding a single node to a combo
 * would add a phantom member and never the intended one. Since the branch is guarded by
 * `additions.length === 1`, `additions[0]` is the only value it can mean.
 *
 * @param {string[]} target mutated
 * @param {string[]} additions
 * @returns {boolean} whether `target` changed
 */
export function addMissing(target, additions) {
  if (additions.length === 1) {
    const only = additions[0];
    if (target.indexOf(only) === -1) {
      target.push(only);
      return true;
    }
    return false;
  }

  const present = {};
  for (let at = 0; at < target.length; at++) present[target[at]] = true;

  let changed = false;
  for (let at = 0; at < additions.length; at++) {
    if (present[additions[at]]) continue;
    target.push(additions[at]);
    changed = true;
  }

  return changed;
}
