/**
 * Hierarchy levels taken from the user's own data rather than derived from the graph.
 *
 * A caller can nominate a data property — say `d.rank` — and nodes carrying a number there are placed on
 * that level. The interesting problem is the nodes that *don't* carry one: they still have to go somewhere
 * sensible, and "somewhere sensible" means near their neighbours.
 *
 * The trick is **fractional levels**. An unlevelled node adjacent to level 3, where the next specified
 * level is 7, is placed at 5. That new level then participates in the next round, so the placement spreads
 * outwards transitively. Only at the end are the fractional values collapsed to consecutive integers, so
 * the user's own numbers need not be contiguous — `10, 20, 30` works as well as `0, 1, 2`.
 *
 * Refactored from the minified bundle:
 *   yy -> buildLevelIndexMap   xy -> assignCustomLevels   by -> assignLevelsFromProperty
 */

import { forEachValue, isFiniteNumber } from '../../chart/coreUtils.js';
import { layerComponent } from '../layered/networkSimplex.js';

/**
 * Collapses arbitrary level values into consecutive integer indices.
 *
 * Two modes, and the difference is whether components share a vertical scale:
 *
 *   **aligned** — every distinct level value across *all* components is pooled, sorted, and given one
 *   shared index. So a node at level 20 sits at the same height whichever component it belongs to.
 *
 *   **independent** — each component densifies its own values from 0. A component using `100, 200` and one
 *   using `1, 2` both come out as levels 0 and 1, so neither is pushed down by the other's numbering.
 *
 * @param {Array} components only its length is used, to size the result
 * @param {Object<number, Array<number>>} levelValuesByComponent distinct values per component
 * @param {boolean} align
 * @returns {{customLevelMap: object, maxLevelNum: number}}
 */
export function buildLevelIndexMap(components, levelValuesByComponent, align) {
  const customLevelMap = {};
  let maxLevelNum = 0;

  if (align) {
    // Pool every value seen anywhere, de-duplicated.
    const pooled = [];
    const seen = {};

    for (let component = 0; component < components.length; component++) {
      const values = levelValuesByComponent[component];
      for (let at = 0; at < values.length; at++) {
        if (seen[values[at]]) continue;
        pooled.push(values[at]);
        seen[values[at]] = true;
      }
    }

    // Numeric sort: the values are numbers, and the default lexicographic sort would order 10 before 9.
    pooled.sort((a, b) => a - b);
    maxLevelNum = pooled.length;

    // Every component gets the identical map, which is what makes levels line up.
    for (let component = 0; component < components.length; component++) {
      customLevelMap[component] = {};
      for (let at = 0; at < pooled.length; at++) customLevelMap[component][pooled[at]] = at;
    }

    return { customLevelMap, maxLevelNum };
  }

  for (let component = 0; component < components.length; component++) {
    const values = levelValuesByComponent[component];
    customLevelMap[component] = {};
    for (let at = 0; at < values.length; at++) customLevelMap[component][values[at]] = at;
    maxLevelNum = Math.max(maxLevelNum, values.length);
  }

  return { customLevelMap, maxLevelNum };
}

/**
 * Levels one component from a data property, filling in unlevelled nodes.
 *
 * Falls back to the full network-simplex layering when **no** node in the component carries the property —
 * a component the user said nothing about is laid out normally rather than being flattened to one level.
 *
 * @param {string} property the key within each node's `d`
 * @param {{neighbours: Function}} model supplies adjacency
 * @param {{vertices: object, edges: Array}} component
 * @param {Object<string, number>} levelByNodeId mutated: records each node's level value
 * @returns {number[]} the distinct level values, ascending
 */
export function assignCustomLevels(property, model, component, levelByNodeId) {
  /** Node ids grouped by level value. */
  const nodesByLevel = {};
  /** The distinct level values, kept sorted once seeding is done. */
  const levelValues = [];

  let lowest = Infinity;

  const seed = (node) => {
    if (!node.d || !isFiniteNumber(node.d[property])) return;

    const level = node.d[property];
    if (!nodesByLevel[level]) {
      nodesByLevel[level] = [];
      levelValues.push(level);
    }

    nodesByLevel[level].push(node.id);
    levelByNodeId[node.id] = level;
    if (level < lowest) lowest = level;
  };

  /**
   * Places unlevelled neighbours at the midpoint between each level and the next.
   *
   * `levelValues` is **mutated while being iterated**, and deliberately so: `r.splice(t + 1, 0, ...)`
   * inserts the new fractional level immediately after the current one, and because the loop re-reads
   * `length` each step it then visits that new level too. That is what makes the fill spread outwards
   * transitively rather than only one hop from the user's own levels.
   */
  const fillUnlevelled = () => {
    for (let at = 0; at < levelValues.length; at++) {
      const level = levelValues[at];

      /*
       * DEVIATION PRESERVED (GAPS.md §5): `levelValues[at + 1] || level + 1` treats a *next level of
       * exactly 0* as absent, because 0 is falsy. For level -5 with a genuine next level of 0, the
       * fallback substitutes -4 as the "next", giving a midpoint of -4.5 where -2.5 is correct.
       * Ordering survives (-5 < -4.5 < 0) but the node is placed far closer to its lower neighbour
       * than intended. Only reachable when a user's levels straddle zero.
       */
      const nextLevel = levelValues[at + 1] || level + 1;
      const midpoint = (nextLevel + level) / 2;

      const unlevelled = [];
      const adjacent = model.neighbours(nodesByLevel[level]);

      for (let n = 0; n < adjacent.nodes.length; n++) {
        const id = adjacent.nodes[n];
        if (levelByNodeId[id] !== null && levelByNodeId[id] !== undefined) continue;
        unlevelled.push(id);
        levelByNodeId[id] = midpoint;
      }

      if (unlevelled.length) {
        levelValues.splice(at + 1, 0, midpoint);
        nodesByLevel[midpoint] = unlevelled;
      }
    }
  };

  forEachValue(component.vertices, seed);

  // Nothing specified at all: this component gets the ordinary layout.
  if (lowest === Infinity) return layerComponent(component, levelByNodeId);

  levelValues.sort((a, b) => a - b);
  fillUnlevelled();

  return levelValues;
}

/**
 * Assigns levels to every item from a data property, across all components.
 *
 * `topByComponent` collects the level-0 items per component, which the tree layout uses as roots.
 *
 * Note the `|| 0` fallback: an item whose level *value* is not in the map — or whose mapped index is
 * genuinely 0 — lands at level 0. So an item with no specified level is placed at the top rather than
 * left undefined.
 *
 * FRAGILITY PRESERVED (GAPS.md §5): the *component* lookup has no such guard. `customLevelMap[item.c]`
 * is indexed directly, so an item whose `c` names no component — or any item at all when `components`
 * is empty — throws a TypeError. The derived-level equivalent, `assignLevelsToComponents`, reads
 * `levels[item.id] || 0` with no component lookup and tolerates exactly that input, so the two paths
 * differ in robustness.
 *
 * @param {Object<string, object>} itemsById mutated: each gains `level`
 * @param {string} property
 * @param {object} model
 * @param {Array} components
 * @param {boolean} align share one vertical scale across components
 */
export function assignLevelsFromProperty(itemsById, property, model, components, align) {
  const levelByNodeId = {};
  const levelValuesByComponent = {};

  for (let at = 0; at < components.length; at++) {
    levelValuesByComponent[at] = assignCustomLevels(
      property, model, components[at], levelByNodeId,
    );
  }

  const indexed = buildLevelIndexMap(components, levelValuesByComponent, align);
  const topByComponent = {};

  forEachValue(itemsById, (item) => {
    item.level = indexed.customLevelMap[item.c][levelByNodeId[item.id]] || 0;
    if (item.level === 0) {
      topByComponent[item.c] = topByComponent[item.c] || [];
      topByComponent[item.c].push(item.id);
    }
  });

  return { topByComponent, maxLevelNum: indexed.maxLevelNum };
}
