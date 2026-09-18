/**
 * Dijkstra shortest paths, node distances, and closeness centrality.
 *
 * `dijkstra` returns both the distance map and a predecessor map recording
 * *every* equally-short route into each node, not just one — which is what lets
 * callers reconstruct all shortest paths rather than an arbitrary one.
 *
 * Closeness is the reciprocal of a node's total distance to everything it can
 * reach. Because that is undefined for a disconnected graph, there are two
 * formulations: `connected` sums the distances and inverts once, `disconnected`
 * sums the reciprocals so unreachable nodes contribute nothing instead of
 * poisoning the total with Infinity.
 *
 * Refactored from the minified bundle:
 *   Fu -> dijkstra   Gu -> distances   zu -> closeness
 *
 * THREE CORRUPTIONS FIXED — see the notes at each site and GAPS.md §2/§3.
 */

import { applyDefaults, callSync, forEachValue, isFiniteNumber } from '../chart/coreUtils.js';
import {
  assertNormalisation, cheapestLinksBetween, components,
  normaliseAllFlag, resolveNormalisation, resolveTraversalOptions,
} from '../graph-core/analysisGraph.js';

const MODE_PATTERN = /^(connected|disconnected|auto)$/;

/**
 * Single-source shortest paths.
 *
 * @returns {{distance: Record<string, number>, previous: Record<string, Array>}}
 *   `previous[id]` is a list of `{id, links}` — one entry per equally-short route
 *   in, each carrying the link ids that achieve it
 *
 * CORRUPTION FIXED: the main loop read
 *
 *   for (; r.length > 0;) { const t = r(t, []); c = r[t]; ... }
 *
 * calling the queue array `r` as a function, and initialising `t` from itself.
 * The intended call is the local `a()` helper that returns the index of the
 * closest queued node. As written this threw `r is not a function` on the first
 * iteration, so `distances` and `shortestPaths` were broken outright — they could
 * never have returned a result. See GAPS.md section 3.
 */
export function dijkstra(model, sourceId, opts) {
  const distance = {};
  const previous = {};
  const queue = [];
  const adjacency = model.getCache(opts).adjacency;

  /** Index in `queue` of the closest node. */
  function closestQueuedIndex() {
    let bestAt = 0;
    let bestDistance = Infinity;
    for (let at = 0; at < queue.length; at++) {
      const candidate = distance[queue[at]];
      if (candidate <= bestDistance) {
        bestAt = at;
        bestDistance = candidate;
      }
    }
    return bestAt;
  }

  /** Records an additional equally-short route into `to`. */
  function addRoute(to, from, links) {
    if (!previous[to]) previous[to] = [];
    previous[to].push({ id: from, links });
  }

  model.eachNode(opts, node => {
    distance[node.id] = Infinity;
    previous[node.id] = undefined;
    queue.push(node.id);
  });
  distance[sourceId] = 0;

  let current;

  function relax(_links, neighbour) {
    const cheapest = cheapestLinksBetween(model, current, neighbour, opts);
    const viaCurrent = distance[current] + cheapest.value;

    if (viaCurrent < distance[neighbour]) {
      distance[neighbour] = viaCurrent;
      previous[neighbour] = [{ id: current, links: cheapest.links }];
    } else if (viaCurrent === distance[neighbour]) {
      addRoute(neighbour, current, cheapest.links);
    }
  }

  while (queue.length > 0) {
    const at = closestQueuedIndex();
    current = queue[at];

    // Everything left is unreachable, so there is nothing more to settle.
    if (distance[current] === Infinity) break;

    queue.splice(at, 1);
    forEachValue(adjacency[current], relax);
  }

  return { distance, previous };
}

/**
 * Finite distances from one node to every node it can reach.
 *
 * Unreachable nodes are omitted rather than reported as Infinity.
 *
 * @throws {Error} if `sourceId` is not in the graph
 */
export function distances(model, sourceId, opts) {
  if (!model.getNodes()[sourceId]) {
    throw new Error('distances error: id(s) must be present in the graph');
  }

  const settings = applyDefaults(opts || {}, { combos: 'toplevel', all: false });
  resolveTraversalOptions(settings, model);
  normaliseAllFlag(settings);

  const result = dijkstra(model, sourceId, settings);
  const reachable = {};

  forEachValue(result.distance, (value, id) => {
    if (isFiniteNumber(value)) reachable[id] = value;
  });

  return reachable;
}

/**
 * Closeness centrality.
 *
 * @param {Function} onDone receives the id -> score map
 */
export function closeness(model, opts, onDone) {
  const settings = applyDefaults(opts, {
    all: false,
    combos: 'toplevel',
    direction: 'any',
    mode: 'auto',
    normalization: 'component',
    value: undefined,
    weights: false,
    aggregateLinks: 'underlying',
  });
  settings.combos = 'toplevel';

  const adjacency = model.getCache(settings).adjacency;

  /** How many entries of a distance map are finite, i.e. reachable. */
  function countReachable(distanceMap) {
    let reached = 0;
    forEachValue(distanceMap, value => {
      reached += isFiniteNumber(value) ? 1 : 0;
    });
    return reached;
  }

  /** True when a link has no arrowhead at either end. */
  function isUndirectedLink(linkId) {
    const links = model.getLinks();
    return !links[linkId].a1 && !links[linkId].a2;
  }

  /** Unweighted breadth-first distances, as a plain hop count. */
  function hopDistances(sourceId) {
    const depths = {};
    let depth = 0;
    let frontier = { [sourceId]: true };

    function visit(_marker, id) {
      if (depths[id] !== null && depths[id] !== undefined) return;
      depths[id] = depth;
      forEachValue(adjacency[id], (_links, neighbour) => {
        nextFrontier[neighbour] = true;
      });
    }

    let nextFrontier = {};
    while (Object.keys(frontier).length !== 0) {
      const currentFrontier = frontier;
      nextFrontier = {};
      forEachValue(currentFrontier, visit);
      frontier = nextFrontier;
      depth += 1;
    }

    return depths;
  }

  function assertMode() {
    settings.mode = settings.mode || 'auto';
    if (!MODE_PATTERN.test(settings.mode)) {
      throw new TypeError(
        "Option mode property should be either 'connected', 'disconnected' or 'auto'"
      );
    }
  }

  /**
   * Detects connectivity for `mode: auto`.
   *
   * A single component is only genuinely connected for a *directed* query if
   * every link is undirected; one directed link can make a node unreachable even
   * within one component.
   *
   * CORRUPTION FIXED: the link scan read `"combo".links` — a substituted string
   * literal whose `.links` is `undefined`, so `.length` threw a TypeError. It
   * should be the single component's own link list. See GAPS.md section 2.
   */
  function detectMode() {
    const found = components(model, settings);
    if (found.length !== 1) return 'disconnected';

    if (settings.direction !== 'any') {
      const componentLinks = found[0].links;
      for (let at = 0; at < componentLinks.length; at++) {
        if (isUndirectedLink(componentLinks[at])) continue;
        return 'disconnected';
      }
    }

    return 'connected';
  }

  function resolveMode() {
    assertMode();
    return settings.mode === 'auto' ? detectMode() : settings.mode;
  }

  const traversal = resolveTraversalOptions(settings, model);
  assertNormalisation(settings);
  normaliseAllFlag(settings);
  traversal.all = settings.all;

  const usesWeights = settings.value !== null && settings.value !== undefined;
  const searchKind = usesWeights || settings.direction !== 'any' ? 'dijkstra' : 'regular';

  const mode = resolveMode();

  const searches = {
    regular: sourceId => hopDistances(sourceId),
    dijkstra: (sourceId, searchOpts) => distances(model, sourceId, searchOpts),
  };

  const scorers = {
    /** Sum the distances, then invert once. */
    connected(_sourceId, distanceMap) {
      let total = 0;
      forEachValue(distanceMap, value => {
        total += isFiniteNumber(value) ? value : 0;
      });
      return total ? 1 / total : 0;
    },

    /**
     * Sum the reciprocals, so an unreachable node contributes nothing rather
     * than making the whole total infinite.
     */
    disconnected(sourceId, distanceMap) {
      let total = 0;
      forEachValue(distanceMap, (value, id) => {
        total += sourceId !== id ? 1 / value : 0;
      });
      return total;
    },
  };

  const search = searches[searchKind] || searches.regular;
  const score = scorers[mode];

  let nodeCount = 0;
  model.eachNode(settings, () => {
    nodeCount++;
  });

  const scores = {};

  /**
   * CORRUPTION FIXED: the normalisation factor was chosen by
   * `Eu(o).match(/chart/)`, where `o` was a local holding the *reachable count*
   * that shadowed the options object. `resolveNormalisation` reads a
   * `.normalization` property, so a number always yielded `"unnormalized"`, both
   * branches missed, and the factor was always 1 — normalisation silently never
   * applied. The options object is used here, and the count is kept under a
   * distinct name. See GAPS.md section 3.
   */
  function processNode(node, done) {
    const distanceMap = search(node.id, traversal);
    const reachableCount = countReachable(distanceMap);

    scores[node.id] = score(node.id, distanceMap);

    if (nodeCount > 1) {
      const normalisation = resolveNormalisation(settings);
      let factor = 1;
      if (normalisation === 'chart') factor = (reachableCount - 1) ** 2 / (nodeCount - 1);
      else if (normalisation === 'component') factor = reachableCount - 1;
      scores[node.id] *= factor;
    }

    done();
  }

  function finish() {
    callSync(onDone, scores);
  }

  // "closeness" is the progress-event task label, not a substituted identifier.
  model.asyncEachNode(settings, 'closeness', processNode, finish);
}
