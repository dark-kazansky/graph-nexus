/**
 * Hierarchy levels from graph distance, and the choice between the three level strategies.
 *
 * Given a set of root nodes, every other node's level is its **shortest graph distance** to the nearest
 * root. That is a multi-source breadth-first layering: cheaper than network simplex and, more importantly,
 * it honours roots the caller nominated rather than deducing its own.
 *
 * Refactored from the minified bundle: `vy` -> assignLevelsByDistance, `Ay` -> assignLevels.
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { assignLevelsToComponents } from '../layered/networkSimplex.js';
import { assignLevelsFromProperty } from './customLevels.js';

/**
 * Levels every node by its distance to the nearest of `rootIds`.
 *
 * Distances are taken one root at a time and combined with a running minimum, which is what makes it
 * multi-source without needing a combined traversal. A node equidistant from two roots takes that
 * distance once; a node nearer one root than another takes the nearer.
 *
 * `Infinity` is used as the initial value so the first real distance always wins, and the level property
 * is seeded lazily — only on first sight of a node — so a node already levelled by a previous root is not
 * reset.
 *
 * @param {Object<string, object>} itemsById mutated: each reachable item gains `level`
 * @param {{distances: Function}} model `distances(rootId)` returns `{nodeId: distance}`
 * @param {string[]} rootIds
 * @returns {{topByComponent: object, maxLevelNum: number}}
 */
export function assignLevelsByDistance(itemsById, model, rootIds) {
  const topByComponent = {};

  const takeMinimum = (distance, nodeId) => {
    if (!('level' in itemsById[nodeId])) itemsById[nodeId].level = Infinity;
    itemsById[nodeId].level = Math.min(itemsById[nodeId].level, distance);
  };

  for (let at = 0; at < rootIds.length; at++) {
    forEachValue(model.distances(rootIds[at]), takeMinimum);

    const component = itemsById[rootIds[at]].c;
    topByComponent[component] = topByComponent[component] || [];
    topByComponent[component].push(rootIds[at]);
  }

  /*
   * DEVIATION PRESERVED (GAPS.md §5). Two things about this figure:
   *
   *  1. It is the **highest level number**, whereas the other two strategies return a **count** of
   *     levels. So for the same three-level graph this reports 2 and they report 3.
   *  2. A node unreachable from every root never gains a `level`, and `Math.max(n, undefined)` is NaN —
   *     so a single unreachable node makes the whole figure NaN.
   */
  let maxLevelNum = 0;
  forEachValue(itemsById, (item) => {
    maxLevelNum = Math.max(maxLevelNum, item.level);
  });

  return { topByComponent, maxLevelNum };
}

/**
 * Chooses and runs a level strategy.
 *
 * Three strategies, in priority order:
 *
 *  1. **From a data property**, if one is named. The caller's own levels win over anything derived.
 *  2. **By distance**, if roots were nominated — or if `align` is off. That second condition is the
 *     surprising one: see below.
 *  3. **Network simplex**, otherwise.
 *
 * DEVIATION PRESERVED (GAPS.md §5): the condition is `(rootIds && rootIds.length > 0) || !align`. So with
 * no roots *and* `align` falsy it still takes the distance strategy, calling it with no roots — which
 * throws, since `rootIds.length` is read unguarded. Reaching network simplex therefore requires `align` to
 * be truthy, which couples an alignment flag to the choice of algorithm. Left as found and pinned by test.
 *
 * @param {Object<string, object>} itemsById
 * @param {object} model
 * @param {Array} components
 * @param {boolean} align share one vertical scale across components
 * @param {string[]} [rootIds]
 * @param {string} [property] data key holding explicit levels
 */
export function assignLevels(itemsById, model, components, align, rootIds, property) {
  if (property) {
    return assignLevelsFromProperty(itemsById, property, model, components, align);
  }

  if ((rootIds && rootIds.length > 0) || !align) {
    return assignLevelsByDistance(itemsById, model, rootIds);
  }

  return assignLevelsToComponents(components, itemsById);
}
