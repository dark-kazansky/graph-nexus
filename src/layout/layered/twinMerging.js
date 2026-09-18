/**
 * Bundling interchangeable nodes before layout.
 *
 * Nodes that share a level, a column and **exactly the same set of neighbours** are indistinguishable as far
 * as the layout is concerned: any ordering of them produces the same number of edge crossings and the same
 * edge lengths. So they are collapsed into one grouped pseudo-node, laid out once, and expanded afterwards.
 *
 * The saving is not just speed. The crossing-reduction phase that follows is heuristic, and giving it twenty
 * interchangeable nodes to permute wastes its effort on a choice that cannot matter — whereas one grouped
 * node leaves it free to work on the orderings that do.
 *
 * Refactored from the minified bundle: `Cy` -> mergeTwins.
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { buildAdjacencyMap } from '../../layout-core/layoutGeometry.js';
import { createGroupNode } from '../../graph-analysis/nodeGrouping.js';

/**
 * Separator for composite keys.
 *
 * A character no id will contain, so `level ✄ col ✄ neighbours...` cannot be ambiguous. Using a printable
 * but exotic character rather than a control code keeps the keys legible when debugging.
 */
const KEY_SEPARATOR = '✄';

/** Below this many members there is nothing to bundle. */
const MIN_GROUP_SIZE = 2;

/**
 * Collapses twin nodes into grouped pseudo-nodes and re-points the edges.
 *
 * @param {Object<string, object>} itemsById mutated: group nodes added
 * @param {Array} edges mutated: merged group edges appended
 * @param {object} sizes
 * @param {'x'|'y'} levelAxis
 * @param {boolean} allowSquare passed to the group arranger
 * @param {number} padding passed to the group arranger
 * @param {boolean} [requireCrowdedLevel] only bundle where the level actually holds several nodes, and
 *   order members along the level axis. See the note below.
 * @returns {Object<string, string>} member id -> group id, for expanding afterwards
 */
export function mergeTwins(
  itemsById, edges, sizes, levelAxis, allowSquare, padding, requireCrowdedLevel = false,
) {
  const groupIdByMember = {};
  const neighbours = buildAdjacencyMap(edges);
  const membersByKey = {};
  const mergedEdges = {};

  /**
   * How many nodes occupy each `component-level` pair.
   *
   * Only computed when `requireCrowdedLevel` is set, because that is the only mode that consults it. Used to
   * suppress bundling where a node's neighbours all sit on sparsely-populated levels — with nothing to be
   * confused with, bundling buys nothing and costs the members their individual identity.
   */
  const countByComponentLevel = new Map();

  if (requireCrowdedLevel) {
    Object.entries(itemsById).forEach(([, item]) => {
      const key = `${item.c ?? 0}-${item.level ?? 0}`;
      countByComponentLevel.set(key, (countByComponentLevel.get(key) ?? 0) + 1);
    });
  }

  forEachValue(neighbours, (neighbourIds, nodeId) => {
    // Sorted so the key is order-independent: two nodes with the same neighbours in different discovery
    // order must produce the same key.
    neighbourIds.sort();

    /*
     * Whether any neighbour sits on this node's own level. A node with a same-level neighbour is *not*
     * bundled: an edge along a level is what the detour machinery handles, and grouping the two ends of it
     * would hide that edge inside a group where it cannot be routed.
     */
    const hasSameLevelNeighbour = neighbourIds
      .map(id => itemsById[id].level)
      .indexOf(itemsById[nodeId].level) >= 0;

    const crowding = requireCrowdedLevel
      ? neighbourIds.reduce((widest, id) => {
        const neighbour = itemsById[id];
        const key = `${neighbour.c ?? 0}-${neighbour.level ?? 0}`;
        return Math.max(widest, countByComponentLevel.get(key));
      }, 0)
      : Infinity;

    if (crowding <= 1 || hasSameLevelNeighbour) return;

    const item = itemsById[nodeId];
    const key = `${item.level}${KEY_SEPARATOR}${item.col}${KEY_SEPARATOR}`
      + `${neighbourIds.join(KEY_SEPARATOR)}`;

    membersByKey[key] = membersByKey[key] || [];
    membersByKey[key].push(nodeId);
  });

  forEachValue(membersByKey, (memberIds, key) => {
    if (memberIds.length < MIN_GROUP_SIZE) return;

    // Ordered along the level so the group's internal arrangement matches where the members already were,
    // which keeps the collapse from visibly shuffling them.
    if (requireCrowdedLevel) {
      memberIds.sort((a, b) => itemsById[a][levelAxis] - itemsById[b][levelAxis]);
    }

    const groupId = `_group${key}`;
    itemsById[groupId] = createGroupNode(
      groupId, memberIds, itemsById, sizes, levelAxis, allowSquare, padding,
    );

    memberIds.forEach((memberId) => {
      groupIdByMember[memberId] = groupId;
    });
  });

  /*
   * Re-point every edge that touched a member onto its group, merging duplicates.
   *
   * Several edges collapse onto one when both their ends were bundled, so the survivor accumulates the link
   * counts and takes the largest arrow size — the group edge has to be drawn thick enough for everything it
   * now represents.
   *
   * The original edges are left in place; only the merged group edges are appended. Consistent with how the
   * dummy phase keeps spanning edges alongside their chains.
   */
  edges.forEach((edge) => {
    if (!groupIdByMember[edge.id1] && !groupIdByMember[edge.id2]) return;

    const from = groupIdByMember[edge.id1] || edge.id1;
    const to = groupIdByMember[edge.id2] || edge.id2;
    // Sorted, so an edge and its reverse merge into the same entry.
    const key = [from, to].sort().join(KEY_SEPARATOR);

    const existing = mergedEdges[key];
    if (existing) {
      existing.numLinks += edge.numLinks || 0;
      existing.arrowSize = Math.max(existing.arrowSize || 0, edge.arrowSize || 0);
      return;
    }

    mergedEdges[key] = {
      id: key,
      id1: from,
      id2: to,
      c: edge.c,
      numLinks: edge.numLinks || 0,
      arrowSize: edge.arrowSize || 0,
    };
  });

  edges.push(...Object.values(mergedEdges));

  return groupIdByMember;
}
