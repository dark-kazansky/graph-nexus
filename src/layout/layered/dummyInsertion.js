/**
 * Deciding which edges need dummy chains, and rescuing nodes that ended up unreachable from above.
 *
 * Runs after layering. Each real edge is stamped with a level and classified: spanning more than one level
 * means it needs a chain; spanning none means it may need a same-level detour; spanning exactly one is
 * already fine.
 *
 * The second pass exists because layering does not guarantee every node has an edge coming *down* to it. A
 * node at level 3 whose only edges go sideways or further down has nothing anchoring it to the hierarchy
 * above, and the ordering phase would have no basis for placing it. So a synthetic edge is added to the
 * nearest shallower node on the path to a root.
 *
 * Refactored from the minified bundle: `wy` -> insertDummiesForEdges, `My` -> reconnectOrphans.
 */

import { forEachValue, isFiniteNumber } from '../../chart/coreUtils.js';
import { createDummyInserter } from './dummyChains.js';

/**
 * Levels each edge and inserts dummies where needed.
 *
 * Edges touching an excluded node are skipped entirely, as are edges whose ends were never levelled — a
 * node with a non-finite level cannot be positioned relative to anything, so guessing would be worse than
 * leaving it out.
 *
 * An edge's own `level` is the **deeper** of its two ends. That is what lets a later pass sort edges by the
 * level they arrive at.
 *
 * @param {Object<string, object>} itemsById mutated: dummies added, edges gain `level`
 * @param {Array} edges mutated
 * @param {Array} components mutated
 * @param {string} mode `'sequential'` enables same-level detours
 * @param {Array} internalLinks collects the same-level edges that got a detour
 * @param {Object<string, true>} excluded ids to leave alone
 * @param {boolean} reconnect whether to run the orphan pass
 * @param {object} model needs `shortestPaths`, only used when reconnecting
 * @param {{maxLevelNum: number, topByComponent: object}} levelInfo
 */
export function insertDummiesForEdges(
  itemsById, edges, components, mode, internalLinks, excluded, reconnect, model, levelInfo,
) {
  /** Nodes with at least one edge arriving from a shallower level, i.e. anchored from above. */
  const hasParent = {};

  const inserter = createDummyInserter(
    itemsById, edges, components, hasParent, levelInfo.maxLevelNum,
  );

  for (let at = 0, total = edges.length; at < total; at++) {
    const edge = edges[at];
    const from = itemsById[edge.id1];
    const to = itemsById[edge.id2];

    const fromLevel = from.level;
    const toLevel = to.level;

    if (excluded[edge.id1] || excluded[edge.id2]) continue;
    if (!(isFiniteNumber(fromLevel) && isFiniteNumber(toLevel))) continue;

    edge.level = Math.max(fromLevel, toLevel);

    let deeper;
    let shallower;

    if (fromLevel < toLevel) {
      // `to` is deeper, so it has a parent above it.
      hasParent[to.id] = true;
      shallower = from;
      deeper = to;
    } else if (toLevel < fromLevel) {
      hasParent[from.id] = true;
      shallower = to;
      deeper = from;
    }

    const span = Math.abs(fromLevel - toLevel);

    if (span > 1) {
      inserter.insertChain(deeper, shallower, edge);
    } else if (mode === 'sequential' && span === 0) {
      // Same level: route it around rather than along.
      inserter.insertInternalLink(from, to, edge);
      internalLinks.push(edge);
    }
  }

  if (reconnect) {
    reconnectOrphans(itemsById, model, inserter, hasParent, levelInfo.topByComponent);
  }
}

/**
 * Gives every node below level 0 an edge from something shallower.
 *
 * A node with no parent is not necessarily disconnected — it may have plenty of edges, all of them going
 * sideways or downwards. What it lacks is an anchor *above*, and the ordering phase places nodes by
 * reference to their parents, so without one it would float.
 *
 * The fix walks the shortest path to the nearest root and takes the **first** node on it that sits at a
 * shallower level. Nearest-root rather than any root, so the synthetic edge is as short as possible; first
 * shallower node rather than the root itself, so it attaches locally instead of reaching all the way up.
 *
 * FRAGILITY PRESERVED (GAPS.md §5): if the component has no roots, or none is reachable, the best-path
 * variable is never assigned and `bestPath.one` throws a TypeError. Left as found — a component with no
 * level-0 node should not arise, since layering always produces one.
 *
 * @param {object} inserter from `createDummyInserter`
 * @param {Object<string, true>} hasParent
 * @param {Object<number, string[]>} topByComponent roots per component
 */
export function reconnectOrphans(itemsById, model, inserter, hasParent, topByComponent) {
  forEachValue(itemsById, (item, id) => {
    if (hasParent[id] || item.level === 0) return;

    const roots = topByComponent[item.c];

    let bestPath;
    let bestDistance = Infinity;

    for (let at = 0; at < roots.length; at++) {
      const path = model.shortestPaths(id, roots[at]);
      if (path.distance < bestDistance) {
        bestPath = path;
        bestDistance = path.distance;
      }
    }

    for (let at = 0; at < bestPath.one.length; at++) {
      const candidateId = bestPath.one[at];
      const candidate = itemsById[candidateId];

      // The first node on the path that is genuinely above this one.
      if (!(candidate && 'level' in candidate && candidate.level < item.level)) continue;

      const edge = inserter.insertEdge(item, candidate, item.c);
      // Reaching several levels up needs the intermediate dummies too.
      if (item.level - candidate.level > 1) inserter.insertChain(item, candidate, edge);
      break;
    }
  });
}
