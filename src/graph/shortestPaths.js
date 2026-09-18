/**
 * Shortest paths between two nodes.
 *
 * Refactored from the minified bundle: `qu` -> shortestPaths, `d` -> predecessorsOf.
 */

import { applyDefaults } from '../chart/coreUtils.js';
import { normaliseAllFlag, resolveTraversalOptions } from '../graph-core/analysisGraph.js';
import { dijkstra } from './shortestPath.js';

/**
 * One shortest path plus the union of every shortest path.
 *
 * Two views are returned because callers want different things: a route to walk,
 * and a set to highlight.
 *
 *   one       node ids along a single shortest path, source first
 *   onePath   the same route with the link ids interleaved between the nodes
 *   items     node *and* link ids lying on any shortest path, unordered
 *   distance  the path cost, `Infinity` when unreachable
 *
 * `items` is collected by walking Dijkstra's predecessor lists backwards from the
 * target. Those lists hold every equally-cheap route into each node, so the walk
 * covers the whole shortest-path subgraph rather than just the one route.
 *
 * CORRUPTION FIXED (GAPS.md §2): the artifact called only the weight validator
 * here, not the traversal-option resolver its siblings use, so `opts.direction`
 * was never defaulted to `'any'`. `linkWeight` returns NaN for a link it may not
 * follow, and with `direction` undefined *no* link is followable — so every link
 * weighed NaN and the function returned `Infinity` for every pair of nodes,
 * always. The weight validator did not catch it either, since its check is
 * `weight <= 0` and `NaN <= 0` is false.
 *
 * `resolveTraversalOptions` defaults and validates `direction` and then validates
 * the weights, which is what `distances`, `closeness` and `betweenness` all do.
 * There is no behaviour to preserve here: the function could not return a path.
 *
 * @throws {Error} if either id is not a string, or is not in the graph
 * @throws {TypeError} if `opts.direction` is not `from`, `to` or `any`
 */
export function shortestPaths(model, fromId, toId, opts) {
  const nodes = model.getNodes();

  if (typeof fromId !== 'string' || typeof toId !== 'string') {
    throw new Error('shortestPaths error: ids must be strings');
  }
  if (!nodes[fromId] || !nodes[toId]) {
    throw new Error('shortestPaths error: ids must be present in the graph');
  }

  const settings = applyDefaults(opts, {
    combos: 'toplevel',
    all: false,
    aggregateLinks: 'underlying',
  });
  resolveTraversalOptions(settings, model);
  normaliseAllFlag(settings);

  const result = dijkstra(model, fromId, settings);
  const previous = result.previous;

  if (result.distance[toId] === Infinity) {
    return { onePath: [], one: [], items: [], distance: Infinity };
  }

  // Walk back from the target, taking the first recorded predecessor at each
  // step. `unshift` builds both lists in source-to-target order as we go.
  const one = [];
  const onePath = [];
  let at = toId;
  while (previous[at]) {
    one.unshift(at);
    onePath.unshift(at);
    onePath.unshift(previous[at][0].links[0]);
    at = previous[at][0].id;
  }
  // The loop stops on the source, which has no predecessor, so add it by hand.
  one.unshift(at);
  onePath.unshift(at);

  /** Every predecessor entry of every node in `entries`. */
  function predecessorsOf(entries) {
    let out = [];
    for (let index = 0; index < entries.length; index++) {
      const found = previous[entries[index].id];
      if (found) out = out.concat(found);
    }
    return out;
  }

  const items = {};
  items[toId] = true;

  let layer = predecessorsOf([{ id: toId }]);
  while (layer.length > 0) {
    for (let index = 0; index < layer.length; index++) {
      const entry = layer[index];
      items[entry.id] = true;
      for (let linkAt = 0; linkAt < entry.links.length; linkAt++) {
        items[entry.links[linkAt]] = true;
      }
    }
    layer = predecessorsOf(layer);
  }

  return { onePath, one, items: Object.keys(items), distance: result.distance[toId] };
}
