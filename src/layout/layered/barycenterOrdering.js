/**
 * Ordering one level by the average position of its neighbours on the adjacent level.
 *
 * The barycenter heuristic: give each node the mean position of its neighbours, then sort the level by that mean.
 * Nodes end up near the things they connect to, which is what removes most crossings. Sweeping this down and back
 * up the levels repeatedly is the crossing-reduction phase.
 *
 * Two departures from the textbook mean, both deliberate weightings:
 *
 *   - A **dummy** contributes `1 / sqrt(chain span)`, so a long edge passing through pulls less than a real
 *     neighbour. Long edges are already going to be bent; letting them dominate would drag real nodes around to
 *     straighten something that cannot be straightened.
 *   - A **group** contributes `sqrt(member count)`, so a group of nine pulls three times as hard as a single node.
 *     Square root rather than linear, so one large group cannot completely dictate the order.
 *
 * Refactored from the minified bundle: `nb` -> `orderLevelByBarycenter`.
 */

import { dummyChainEndpoints } from './dummyChainEnds.js';
import { compactOrderPositions } from '../../layout-core/sequentialStructure.js';

/** Marks a node whose barycenter has not been computed. */
const NO_BARYCENTER = Infinity;

/**
 * How hard one neighbour pulls on the node being placed.
 *
 * See the module note. A real, ungrouped node has weight 1.
 */
function pullWeight(neighbour, itemsById) {
  if (neighbour.duType !== undefined) {
    const { parent, child } = dummyChainEndpoints(neighbour, itemsById);
    // Beware: an orphaned chain gives parent === child and hence Infinity. See dummyChains.js.
    return 1 / Math.sqrt(Math.abs(parent.level - child.level));
  }

  if (neighbour.group) return Math.sqrt(neighbour.group.ids.length);

  return 1;
}

/**
 * Computes barycenters for one level and re-sorts it.
 *
 * **Interpolation across gaps.** A node with no usable neighbours gets no barycenter of its own. Rather than
 * leaving it to sort arbitrarily, runs of such nodes are given values spread evenly between the last node that did
 * get one and the next — so an isolated node keeps its place relative to its neighbours in the array instead of
 * collapsing to one end. Where the two anchors are `Infinity` apart the step falls back to 1, which just spaces
 * the run out in array order.
 *
 * The first node of the level is a special case, **but it does not guarantee what an earlier version of this
 * comment claimed.** The branch order at artifact 11855 is
 *   `d > 0 ? … : c.barycenter === Infinity ? s = false : 0 === i ? c.barycenter = 0 : f = false`
 * — the `=== Infinity` test comes FIRST. So a genuinely neighbourless first node still carries the initial
 * `Infinity` and takes that branch; the `index === 0` pin only fires for a node that already holds a finite
 * value from a previous pass, and when it fires it overwrites that value with 0.
 *
 * The old comment said the pin was what "guarantees an anchor exists before any interpolation is attempted, so
 * the lookup of the previous anchor can never run off the front of the array". That guarantee does not hold on
 * the first pass. What actually keeps the lookup safe is the `Infinity` seed itself: an unresolved node counts
 * as an anchor at `Infinity`, and the fallback step of 1 handles a run bounded by one. Both sides are pinned in
 * `suite-layered-layout.mjs`, so the assertions are the thing to trust over this paragraph.
 *
 * **The sort has three tiers.** A pinned `col` wins outright. Note the polarity: ascending, a node that *has* a
 * `col` sorts **after** one that does not, so unpinned nodes gather at the low end. Verified against the artifact
 * rather than assumed — the obvious reading is the other way round.
 * Otherwise, when an incremental context is supplied and *neither* node is new, the existing order is kept — new
 * nodes are placed around the existing drawing rather than the whole level being reshuffled. Only then does
 * barycenter decide, with the node's original index as a stable tie-break.
 *
 * @param {string[]} ids the level's vertices, sorted in place
 * @param {Object<string, object>} itemsById mutated: `barycenter` and `orderPos`
 * @param {boolean} allowUncomputed when false, bail out at the first node lacking a barycenter
 * @param {'parents'|'children'} neighbourSide which adjacent level to average over
 * @param {number} directionSign 1 for ascending, -1 for descending
 * @param {{newNodes: Object, axisAlongLevel: string}} [context] incremental-layout context
 * @returns {boolean} true if every node involved had a usable barycenter
 */
export function orderLevelByBarycenter(
  ids, itemsById, allowUncomputed, neighbourSide, directionSign, context,
) {
  let allComputed = true;

  /** Index of the last node that received a barycenter of its own. */
  let lastAnchor = -1;

  /** Original index per id, for a stable tie-break after sorting. */
  const originalIndex = {};

  for (let at = 0; at < ids.length; at++) {
    const id = ids[at];
    const item = itemsById[id];
    originalIndex[id] = at;

    if (!allowUncomputed && item.barycenter === NO_BARYCENTER) {
      allComputed = false;
      break;
    }

    let weightedSum = 0;
    let weightTotal = 0;

    const neighbourIds = item[neighbourSide];
    for (let n = 0; n < neighbourIds.length; n++) {
      const neighbour = itemsById[neighbourIds[n]];

      if (neighbour.barycenter === NO_BARYCENTER) {
        // A neighbour with no barycenter contributes nothing, and the level is not fully settled.
        allComputed = false;
        continue;
      }

      const weight = pullWeight(neighbour, itemsById);
      weightedSum += neighbour.orderPos * weight;
      weightTotal += weight;
    }

    /** Whether this node ends up anchoring the interpolation. */
    let isAnchor = true;

    if (weightTotal > 0) {
      item.barycenter = weightedSum / weightTotal;
    } else if (item.barycenter === NO_BARYCENTER) {
      // No neighbours and nothing carried over. Still counts as an anchor, at Infinity.
      allComputed = false;
    } else if (at === 0) {
      // The first node is pinned to 0 so a later gap always has an anchor behind it.
      item.barycenter = 0;
    } else {
      isAnchor = false;
    }

    if (!isAnchor) continue;

    const gapLength = at - lastAnchor - 1;

    if (gapLength > 0) {
      const previous = itemsById[ids[lastAnchor]].barycenter;
      const from = Math.min(previous, item.barycenter);
      const spread = Math.abs(previous - item.barycenter);
      const step = spread === NO_BARYCENTER ? 1 : spread / (gapLength + 1);

      for (let n = 1; n <= gapLength; n++) {
        itemsById[ids[lastAnchor + n]].barycenter = from + step * n;
      }
    }

    lastAnchor = at;
  }

  ids.sort((leftId, rightId) => {
    const left = itemsById[leftId];
    const right = itemsById[rightId];

    if (left.col !== right.col) {
      if (left.col !== undefined && right.col !== undefined) {
        return left.col > right.col ? directionSign : -directionSign;
      }
      // Only one is pinned: ascending, the pinned one sorts LATER. See the note above.
      return left.col !== undefined ? directionSign : -directionSign;
    }

    // Incremental layout: two pre-existing nodes keep their relative order.
    if (context !== undefined
      && context.newNodes[left.id] === undefined
      && context.newNodes[right.id] === undefined) {
      return left.orderPos - right.orderPos;
    }

    if (left.barycenter !== right.barycenter) return left.barycenter - right.barycenter;

    return originalIndex[leftId] - originalIndex[rightId];
  });

  compactOrderPositions(ids, itemsById);

  return allComputed;
}
