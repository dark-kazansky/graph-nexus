/**
 * Finding the real nodes at the ends of a dummy chain.
 *
 * A long edge is replaced during the dummy phase by a chain of synthetic nodes, one per level it crosses. Several
 * later passes need to know which *real* nodes a given dummy ultimately sits between — the barycenter weighting
 * uses the chain's span to decide how hard the chain should pull, and the coordinate pass interpolates a dummy's
 * position between its two real ends.
 *
 * Separate from `dummyChains.js`, which builds the chains; this only reads them.
 *
 * Refactored from the minified bundle:
 *   db -> dummyChainEndpoints   fb -> findRealChainEnd
 */

/**
 * The real nodes at either end of the chain a dummy belongs to.
 *
 * A real node is its own parent and child end, so callers can use the result unconditionally without first testing
 * whether they are holding a dummy.
 *
 * @param {object} item
 * @param {Object<string, object>} itemsById
 * @returns {{parent: object, child: object}}
 */
export function dummyChainEndpoints(item, itemsById) {
  if (item.duType === undefined) return { parent: item, child: item };

  return {
    parent: findRealChainEnd(item, itemsById, 'parents'),
    child: findRealChainEnd(item, itemsById, 'children'),
  };
}

/**
 * Walks outwards through dummies until a real node is reached.
 *
 * Breadth-first, and it stops the moment any real node turns up — the loop condition is "still holding the node we
 * started from", so the search ends on first success rather than exploring the rest of the frontier.
 *
 * HAZARD, not corrected. If the chain has **no** real node in the requested direction the search exhausts its queue
 * and returns the **starting dummy itself**. `orderLevelByBarycenter` then computes
 * `1 / Math.sqrt(Math.abs(parent.level - child.level))` over two identical nodes, which is `1 / 0` — so the weight
 * becomes `Infinity`, the weighted total becomes `Infinity`, and the resulting barycenter is `NaN`. A single
 * orphaned dummy chain therefore poisons the ordering of its whole level. Left as found because returning the
 * dummy is what the artifact does and any alternative (throwing, or a weight of 1) is a behaviour change; but this
 * is worth knowing if you ever see `NaN` positions.
 *
 * PRESERVED DEVIATION (GAPS §5). The guard deciding whether to follow a neighbour reads, in effect,
 * `(searchingUp && neighbour.level < start.level) || neighbour.level > start.level`. The trailing disjunct is not
 * guarded by the direction, so when searching *upwards* the condition accepts a neighbour at **any** level other
 * than the start's. It is harmless in practice: `buildLevelStructure` guarantees every stored edge drops exactly
 * one level, so a node reached through `parents` is always shallower and the second disjunct never fires. Almost
 * certainly meant to be `searchingUp ? below : above`. Not changed — it cannot be shown to alter any reachable
 * behaviour, so a change here would be unverifiable.
 *
 * @param {object} start the dummy to search out from
 * @param {Object<string, object>} itemsById
 * @param {'parents'|'children'} direction
 * @returns {object} the real node, or `start` if there is none
 */
export function findRealChainEnd(start, itemsById, direction) {
  const searchingUp = direction === 'parents';

  let found = start;
  const queue = [start];

  // "found === start" means still searching.
  while (queue.length > 0 && found === start) {
    const neighbourIds = queue.shift()[direction];

    for (let at = 0; at < neighbourIds.length; at++) {
      const neighbour = itemsById[neighbourIds[at]];

      if (neighbour.duType === undefined) {
        found = neighbour;
        break;
      }

      // See the note above: the second disjunct is unreachable given adjacent-level edges.
      if ((searchingUp && neighbour.level < start.level) || neighbour.level > start.level) {
        queue.push(neighbour);
      }
    }
  }

  return found;
}
