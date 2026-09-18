/**
 * The crossing-reduction driver: sweep the barycenter heuristic down and back up the levels until it stops
 * improving, keep the best ordering seen, then hand what is left to the swap refinement.
 *
 * The loop has two phases and switches between them on its own. While any level still has nodes without a
 * barycenter it runs **extra strict passes** to propagate values outwards, and does not bother counting crossings —
 * there is no point scoring an ordering that is still settling. Once everything has a barycenter it stops the extra
 * passes, starts counting, and snapshots the ordering at the top of each round so it can roll back the moment a
 * round makes things worse.
 *
 * Refactored from the minified bundle: `gb` -> `reduceCrossingsBySweeping` (lines 11989–12053).
 */

import { cloneDeep } from '../../chart/coreUtils.js';
import { dummyChainEndpoints } from './dummyChainEnds.js';
import { compactOrderPositions } from '../../layout-core/sequentialStructure.js';
import { orderLevelByBarycenter } from './barycenterOrdering.js';
import { countCrossingsBetweenLevels } from './crossingCount.js';
import { refineAllLevelsBySwaps } from './crossingReduction.js';

/** Rounds of sweeping before giving up, however the count is trending. */
const MAX_ROUNDS = 100;

/** Above this many edges the swap refinement is skipped — it is the expensive part. */
const REFINEMENT_EDGE_LIMIT = 1e4;

/**
 * Seeds positions from a previous drawing so a re-layout keeps its shape.
 *
 * Dummies are placed by **interpolating** along the level axis between the real nodes at either end of their chain,
 * proportionally to how far down the chain they sit. Where an end is itself new and so has no meaningful old
 * coordinate, the dummy snaps to the other end instead.
 *
 * A new node, or a group whose every member is new, takes the coordinate of its first neighbour that is **not**
 * new — so additions appear next to the existing material they attach to rather than at the origin.
 *
 * Each level is then ordered by that coordinate. This is the only place the incoming drawing influences the order;
 * from here on it is the barycenter sweep, which `orderLevelByBarycenter` keeps anchored via the same context.
 *
 * @param {Array<{vertices: string[]}>} levels
 * @param {Object<string, object>} itemsById mutated
 * @param {{newNodes: Object, axisAlongLevel: string}} context
 */
function seedFromExistingDrawing(levels, itemsById, context) {
  const { newNodes, axisAlongLevel: axis } = context;

  levels.forEach((level) => {
    level.vertices.forEach((id) => {
      const item = itemsById[id];

      if (item.duType) {
        const { parent, child } = dummyChainEndpoints(item, itemsById);

        const parentLevel = parent.level || 0;
        const childLevel = child.level || 0;

        // How far along the chain this dummy sits, as a fraction towards the child.
        let towardsChild = 0.5;
        if (parentLevel - childLevel !== 0) {
          towardsChild = (item.level - parentLevel) / (childLevel - parentLevel);
        }

        // If an end is new its coordinate means nothing, so collapse onto the other end.
        if (newNodes[child.id]) towardsChild = 0;
        if (newNodes[parent.id]) towardsChild = 1;

        item[axis] = towardsChild * child[axis] + (1 - towardsChild) * parent[axis];
        return;
      }

      const wholeGroupIsNew = item.group
        && item.group.ids.every(memberId => newNodes[memberId] !== undefined);

      if (newNodes[item.id] || wholeGroupIsNew) {
        // Borrow the position of the first neighbour that already existed.
        for (const neighbourId of item.parents.concat(item.children)) {
          if (newNodes[neighbourId] === undefined) {
            item[axis] = itemsById[neighbourId][axis];
            break;
          }
        }
      }
    });

    level.vertices.sort((a, b) => itemsById[a][axis] - itemsById[b][axis]);
    level.vertices.forEach((id, at) => {
      itemsById[id].orderPos = at;
    });
  });
}

/**
 * Orders every level to reduce crossings, and returns the levels to use from here on.
 *
 * **The return value matters.** When a snapshot was rolled back this returns the *snapshot*, not the array passed
 * in, so callers must use the result rather than assuming their own array was updated in place.
 *
 * **Why the rollback lands on the right ordering.** Each round records the ordering it starts from and then measures
 * the ordering it produces. The loop exits when a round fails to improve, at which point the recorded ordering is
 * the output of the previous, better round. So restoring the snapshot undoes exactly the round that went backwards.
 *
 * PRESERVED DEVIATIONS (GAPS §5), four:
 *
 *  1. The snapshot is a **deep clone**, which copies the `edges` arrays as well as the vertex id lists. If a
 *     rollback happens, the returned levels hold edge objects that are *copies* — not the objects in `itemsById`'s
 *     `parentEdges`/`childEdges`, nor those in the flat edge list. Anything downstream that writes to
 *     `levels[n].edges[k]` would be writing to orphaned duplicates. Nothing inside this function is affected,
 *     because the only reader of `levels[].edges` after the rollback is the swap refinement, which goes through
 *     `itemsById`. Left as found; a shallow snapshot of just the vertex arrays would be the fix if this ever bites.
 *  2. Restoring a snapshot applies it through `compactOrderPositions`, which **stops at the first node lacking a
 *     barycenter**. So a rollback can be applied only partially, leaving some nodes at positions from the round
 *     that was meant to be discarded.
 *  3. The crossing count is accumulated *during* the upward sweep, interleaved with the passes that reorder the
 *     levels, so it scores a partially-updated arrangement rather than a settled one.
 *  4. An **empty** `levels` array, or one where every level is empty, throws a `TypeError` on the seed step rather
 *     than returning early — the early return only catches the case where the first non-empty level is the last one.
 *     Not corrected: adding a guard would invent behaviour for an input the artifact never handles.
 *
 * @param {Array<{vertices: string[], edges: Array}>} levels
 * @param {Object<string, object>} itemsById mutated
 * @param {number} edgeCount used only to decide whether refinement is affordable
 * @param {string} direction `'ascending'` or otherwise
 * @param {{newNodes: Object, axisAlongLevel: string}} [context] for incremental re-layout
 * @returns {Array} the levels to use — possibly a restored snapshot
 */
export function reduceCrossingsBySweeping(levels, itemsById, edgeCount, direction, context) {
  const directionSign = direction === 'ascending' ? 1 : -1;

  let working = levels;

  /** The first level with anything in it; sweeps start here. */
  let seedLevel = working.length;
  for (let at = 0; at < working.length; at++) {
    if (working[at].vertices.length > 0) {
      seedLevel = at;
      break;
    }
  }

  // Nothing below the seed to order against.
  if (seedLevel === working.length - 1) return working;

  if (context) {
    seedFromExistingDrawing(working, itemsById, context);
  } else {
    // Busiest node first, so the level with the most outgoing edges anchors the sweep.
    working[seedLevel].vertices.sort(
      (a, b) => itemsById[b].childEdges.length - itemsById[a].childEdges.length,
    );
  }

  // Pin the seed node, giving the whole sweep a fixed reference.
  itemsById[working[seedLevel].vertices[0]].barycenter = 0;
  itemsById[working[seedLevel].vertices[0]].orderPos = 0;

  /** Ordering recorded at the top of the current round, for rollback. */
  let snapshot;

  /** True when the last pass reported every node settled. */
  let settled = false;
  let allSettled = false;

  /** Extra strict passes, on until everything has a barycenter. */
  let extraPasses = true;

  let round = 0;
  let crossings = Infinity;

  /** The previous round's score. Hoisted so the loop condition can see it. */
  let previousCrossings;

  do {
    previousCrossings = crossings;

    if (allSettled) {
      // Settled, so this round can be scored — and rolled back to if it goes badly.
      crossings = 0;
      snapshot = cloneDeep(working);
    } else {
      crossings = Infinity;
    }

    // Downward: order each level against the one above it.
    for (let at = seedLevel; at < working.length - 1; at++) {
      settled = orderLevelByBarycenter(
        working[at + 1].vertices, itemsById, true, 'parents', directionSign, context,
      );

      if (extraPasses) {
        orderLevelByBarycenter(
          working[at].vertices, itemsById, false, 'children', directionSign, context,
        );
        settled = orderLevelByBarycenter(
          working[at + 1].vertices, itemsById, false, 'parents', directionSign, context,
        );
      }
    }

    allSettled = settled;

    // Upward: order each level against the one below it.
    for (let at = working.length - 1; at > seedLevel; at--) {
      // Early rounds tolerate uncomputed nodes near the top, giving values time to propagate.
      settled = orderLevelByBarycenter(
        working[at - 1].vertices, itemsById, at < round + 2, 'children', directionSign, context,
      );

      if (extraPasses) {
        orderLevelByBarycenter(
          working[at].vertices, itemsById, false, 'parents', directionSign, context,
        );
        settled = orderLevelByBarycenter(
          working[at - 1].vertices, itemsById, false, 'children', directionSign, context,
        );
      } else {
        crossings += countCrossingsBetweenLevels(working, at, itemsById);
      }

      if (!settled) allSettled = false;
    }

    extraPasses = !allSettled;

    // Infinity means "not scoring yet", so keep going; otherwise stop unless it improved.
  } while (round++ < MAX_ROUNDS && (crossings === Infinity || crossings < previousCrossings));

  if (snapshot) {
    working = snapshot;
    working.forEach((level) => {
      compactOrderPositions(level.vertices, itemsById);
    });
  }

  if (crossings > 0 && edgeCount < REFINEMENT_EDGE_LIMIT) {
    refineAllLevelsBySwaps(working, itemsById);
  }

  return working;
}
