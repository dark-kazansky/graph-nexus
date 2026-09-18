/**
 * Reducing crossings by swapping adjacent nodes, as a cleanup pass after the barycenter heuristic.
 *
 * The barycenter method gets the order roughly right but leaves crossings that no averaging can see, typically
 * where two nodes have equal or near-equal means. This pass walks each level trying every adjacent pair, counts the
 * crossings before and after swapping them, and keeps the swap only if it strictly improves things.
 *
 * The walk is not a plain left-to-right sweep. After a successful swap it **reverses**, re-examining the pairs it
 * has already passed, because moving a node can open up an improvement behind it. When the backward walk stops
 * paying off it jumps forward to where it turned around and resumes. That is a good deal cheaper than restarting
 * the level from the left after every swap.
 *
 * Refactored from the minified bundle:
 *   cb -> refineLevelBySwaps   ub -> refineAllLevelsBySwaps
 */

import { compareNeighbourSets, countCrossingsWeighted } from './crossingCount.js';

/** Crossings above and below a pair of nodes, given the edge sets that differ between them. */
function crossingsAround(parentEdges, childEdges, itemsById) {
  return countCrossingsWeighted(parentEdges, itemsById, 'id1', 'id2')
    + countCrossingsWeighted(childEdges, itemsById, 'id2', 'id1');
}

/**
 * Tries swapping each adjacent pair on one level, keeping only the swaps that reduce crossings.
 *
 * A pair is skipped when both nodes carry a **different** pinned `col`, since their relative order is fixed. Two
 * nodes with the same `col`, or with none, are free to swap.
 *
 * Only the edges that actually **differ** between the two nodes are counted. If both connect to precisely the same
 * neighbours then swapping cannot change anything, and `compareNeighbourSets` reports that so the count is skipped
 * entirely. Edge sets above are ignored on the top level and below on the bottom level, there being nothing there
 * to cross.
 *
 * The swap is applied to `orderPos`, measured, and rolled back if it did not help — so `orderPos` is the working
 * state here, with the level's `vertices` array updated only for swaps that are kept.
 *
 * Note the comparison is `before <= after` for rolling back, meaning a swap that leaves the count **unchanged** is
 * rejected. Only strict improvements are kept, which is what makes the outer loop terminate.
 *
 * @param {Array<{vertices: string[], edges: Array}>} levels
 * @param {number} levelIndex
 * @param {Object<string, object>} itemsById mutated: `orderPos`
 * @returns {number} total crossings removed
 */
export function refineLevelBySwaps(levels, levelIndex, itemsById) {
  const ids = levels[levelIndex].vertices;

  /** +1 walking forward, -1 walking back over ground already covered. */
  let step = 1;

  let improvement = 0;

  /** The furthest point reached going forward, to resume from after a backward excursion. */
  let resumeAt = 0;

  const hasLevelAbove = levelIndex > 0;
  const hasLevelBelow = levelIndex < levels.length - 1;

  for (let at = 0; at < ids.length - 1; at += step) {
    const leftId = ids[at];
    const rightId = ids[at + 1];
    const left = itemsById[leftId];
    const right = itemsById[rightId];

    let swapped = false;

    const pinnedApart = left.col !== undefined
      && right.col !== undefined
      && left.col !== right.col;

    if (!pinnedApart) {
      const above = hasLevelAbove
        ? compareNeighbourSets(left.parentEdges || [], right.parentEdges || [], 'id1')
        : { common: true, edges: [] };
      const below = hasLevelBelow
        ? compareNeighbourSets(left.childEdges || [], right.childEdges || [], 'id2')
        : { common: true, edges: [] };

      // Identical neighbour sets cannot produce a difference, so there is nothing to count.
      const aboveEdges = above.common ? [] : above.edges;
      const belowEdges = below.common ? [] : below.edges;

      const before = crossingsAround(aboveEdges, belowEdges, itemsById);

      const rightPos = right.orderPos;
      right.orderPos = left.orderPos;
      left.orderPos = rightPos;

      const after = crossingsAround(aboveEdges, belowEdges, itemsById);

      if (before <= after) {
        // No strict gain: put them back.
        left.orderPos = right.orderPos;
        right.orderPos = rightPos;
      } else {
        swapped = true;
        improvement += before - after;

        ids[at] = rightId;
        ids[at + 1] = leftId;

        if (step === 1) {
          // Turn around and re-check the ground behind this swap.
          resumeAt = Math.max(resumeAt, at);
          step = -1;
        }

        if (at === 0) {
          // Reached the front; carry on from where we turned around.
          at = resumeAt;
          step = 1;
        }
      }
    }

    if (!swapped && step === -1) {
      // The backward walk stopped paying off.
      at = resumeAt;
      step = 1;
    }
  }

  return improvement;
}

/**
 * Runs the swap pass over every level until no level improves, or 100 rounds have gone by.
 *
 * The cap is a safety net rather than a tuning knob: since only strict improvements are kept and the crossing count
 * is a non-negative integer, the loop has to terminate on its own. It is there in case a caller supplies a graph
 * where the counts are not integral — weighted by `numLinks`, they always are — or where an orphaned dummy chain
 * has put a `NaN` into the mix, in which case `> 0` is false and the loop exits on the first round anyway.
 *
 * @param {Array<{vertices: string[], edges: Array}>} levels
 * @param {Object<string, object>} itemsById mutated
 */
export function refineAllLevelsBySwaps(levels, itemsById) {
  let roundsLeft = 100;
  let improvement;

  do {
    improvement = 0;
    for (let at = 0; at < levels.length; at++) {
      improvement += refineLevelBySwaps(levels, at, itemsById);
    }
  } while (improvement > 0 && --roundsLeft > 0);
}
