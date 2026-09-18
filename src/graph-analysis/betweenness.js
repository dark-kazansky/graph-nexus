/**
 * Betweenness centrality, by Brandes' algorithm.
 *
 * Each node's score is how often it lies on a shortest path between two others.
 * Brandes computes this in two sweeps per source: a forward sweep building the
 * shortest-path DAG (predecessors and path counts), then a backward sweep over
 * the same visit order accumulating dependency. That is what makes it O(VE)
 * rather than the O(V^3) of enumerating all pairs.
 *
 * Unweighted graphs use a plain BFS; weighted or directed ones use a Dijkstra
 * variant, which needs the frontier re-sorted rather than taken in order.
 *
 * The work is driven through `asyncEachNode`, so a large graph yields between
 * sources and reports progress instead of blocking.
 *
 * Refactored from the minified bundle's `Pu` closure (lines 5806-5948).
 */

import { cloneDeep, callSync, forEachValue, isFiniteNumber, applyDefaults } from '../chart/coreUtils.js';
import {
  assertNormalisation, cheapestLinksBetween, components,
  normaliseAllFlag, resolveNormalisation, resolveTraversalOptions,
} from '../graph-core/analysisGraph.js';

const BETWEENNESS_DEFAULTS = {
  all: false,
  combos: 'toplevel',
  directed: false,
  endpoints: false,
  normalization: 'component',
  weights: false,
  aggregateLinks: 'underlying',
};

/**
 * @param {object} model the chart model, supplying `eachNode`, `getCache`,
 *   `getLinks` and `asyncEachNode`
 * @param {object} opts
 * @param {Function} onDone receives the id -> score map
 */
export function betweenness(model, opts, onDone) {
  const settings = applyDefaults(opts, BETWEENNESS_DEFAULTS);

  // Betweenness is only defined over the top-level graph, so this is forced
  // regardless of what the caller asked for.
  settings.combos = 'toplevel';

  assertNormalisation(settings);
  normaliseAllFlag(settings);

  const usesWeights = settings.value !== null && settings.value !== undefined;
  const searchKind = usesWeights || settings.directed ? 'dijkstra' : 'regular';
  const accumulateKind = settings.endpoints ? 'endpoints' : 'regular';
  const normalisation = resolveNormalisation(settings);

  const traversal = {
    direction: settings.directed ? 'from' : 'any',
    value: settings.value,
    weights: !!settings.weights,
    all: settings.all,
  };
  resolveTraversalOptions(settings, model);

  /** The result: id -> score. */
  const scores = {};

  /** Frontier of the current sweep, and the order nodes were settled in. */
  const frontier = [];
  const settled = [];

  /** Per-source working state, keyed by node id. */
  const predecessors = {};
  const pathCounts = {};
  const dependency = {};
  const distances = {};

  let current;
  let backtrack;
  let factor;
  let componentSizes;
  let nodeCount = 0;

  // Reset descriptors, so one pass can clear every per-source map.
  const perSourceState = [
    { dict: pathCounts, value: 0 },
    { dict: distances, value: Infinity },
    { dict: predecessors, value: [] },
    { dict: dependency, value: 0 },
  ];

  /** Ascending by distance, for the Dijkstra frontier. */
  const byDistance = (left, right) => distances[left] - distances[right];

  /** Removes and returns the closest frontier node. */
  function takeClosest(queue) {
    queue.sort(byDistance);
    return queue.shift();
  }

  /** Re-sorts the frontier and adds `node` if it is not already queued. */
  function enqueue(queue, node) {
    queue.sort(byDistance);
    if (queue.indexOf(node) === -1) queue.push(node);
  }

  /**
   * Edge cost between two nodes.
   *
   * An unreachable pair costs `Infinity` in a directed graph but 1 in an
   * undirected one, which keeps an unweighted undirected graph traversable even
   * where no usable weight exists.
   */
  function costBetween(from, to) {
    const cheapest = cheapestLinksBetween(model, from, to, traversal).value;
    if (isFiniteNumber(cheapest)) return cheapest;
    return settings.directed ? Infinity : 1;
  }

  /**
   * Assigns `value` to `target[id]`, reusing an existing array rather than
   * replacing it so held references stay valid.
   */
  function reset(target, id, value) {
    if (Array.isArray(value) && value.length > 0 && target[id]) target[id].length = 0;
    else target[id] = cloneDeep(value);
  }

  function resetAllNodes(nodeOpts, target, value) {
    model.eachNode(nodeOpts, node => reset(target, node.id, value));
  }

  /** Clears the working state before each source's sweep. */
  function clearPerSourceState() {
    frontier.length = 0;
    settled.length = 0;
    model.eachNode(settings, node => {
      for (let at = 0; at < perSourceState.length; at++) {
        reset(perSourceState[at].dict, node.id, perSourceState[at].value);
      }
    });
  }

  /** Node id -> the size of its component, for component normalisation. */
  function componentSizeById() {
    const found = components(model, settings);
    const sizes = {};
    for (let at = 0; at < found.length; at++) {
      const component = found[at];
      for (let n = 0; n < component.nodes.length; n++) {
        sizes[component.nodes[n]] = component.nodes.length;
      }
    }
    return sizes;
  }

  const adjacency = model.getCache(settings).adjacency;

  /* ------------------------------------------------------ forward sweeps */

  /** BFS relaxation: equal-depth arrivals accumulate path counts. */
  function relaxUnweighted(_links, neighbour) {
    if (!isFiniteNumber(distances[neighbour])) {
      distances[neighbour] = distances[current] + 1;
      frontier.push(neighbour);
    }

    if (distances[neighbour] === distances[current] + 1) {
      pathCounts[neighbour] += pathCounts[current];
      predecessors[neighbour].push(current);
    }
  }

  /** Dijkstra relaxation: a shorter route discards the previous DAG entry. */
  function relaxWeighted(_links, neighbour) {
    const viaCurrent = distances[current] + costBetween(current, neighbour);

    if (distances[neighbour] > viaCurrent) {
      distances[neighbour] = viaCurrent;
      enqueue(frontier, neighbour);
      pathCounts[neighbour] = 0;
      predecessors[neighbour] = [];
    }

    if (distances[neighbour] === viaCurrent) {
      pathCounts[neighbour] += pathCounts[current];
      predecessors[neighbour].push(current);
    }
  }

  const searches = {
    regular(source) {
      pathCounts[source] = 1;
      distances[source] = 0;
      frontier.push(source);

      while (frontier.length > 0) {
        current = frontier.shift();
        settled.push(current);
        forEachValue(adjacency[current], relaxUnweighted);
      }
    },

    dijkstra(source) {
      pathCounts[source] = 1;
      distances[source] = 0;
      frontier.push(source);

      while (frontier.length > 0) {
        current = takeClosest(frontier);
        settled.push(current);
        forEachValue(adjacency[current], relaxWeighted);
      }
    },
  };

  /* ----------------------------------------------------- backward sweeps */

  const accumulators = {
    /**
     * Walks the settle order in reverse, pushing each node's dependency back to
     * its predecessors in proportion to their share of the path count.
     */
    regular(source) {
      while (settled.length > 0) {
        backtrack = settled.pop();
        const share = (1 + dependency[backtrack]) / pathCounts[backtrack];

        for (let at = 0; at < predecessors[backtrack].length; at++) {
          current = predecessors[backtrack][at];
          dependency[current] += pathCounts[current] * share;
        }

        // The source is not between anything, so it is excluded.
        if (backtrack !== source) scores[backtrack] += dependency[backtrack];
      }
    },

    /**
     * As `regular`, but counts the endpoints of each path too: the source gains
     * one per node it reached, and every other node gains one for being an
     * endpoint itself.
     */
    endpoints(source) {
      scores[source] += settled.length - 1;

      while (settled.length > 0) {
        backtrack = settled.pop();
        const share = (1 + dependency[backtrack]) / pathCounts[backtrack];

        for (let at = 0; at < predecessors[backtrack].length; at++) {
          current = predecessors[backtrack][at];
          dependency[current] += pathCounts[current] * share;
        }

        if (backtrack !== source) scores[backtrack] += dependency[backtrack] + 1;
      }
    },
  };

  /* -------------------------------------------------------- normalisation */

  const normalisers = {
    /** Scale by the whole graph's node count. */
    chart() {
      if (nodeCount <= 2) return;
      factor = 1 / ((nodeCount - 1) * (nodeCount - 2));
      forEachValue(scores, (_score, id) => {
        scores[id] *= factor;
      });
    },

    /** Scale each node by the size of its own component. */
    component() {
      componentSizes = componentSizeById();
      forEachValue(scores, (_score, id) => {
        if (componentSizes[id] <= 2) return;
        factor = 1 / ((componentSizes[id] - 1) * (componentSizes[id] - 2));
        scores[id] *= factor;
      });
    },

    /**
     * No scaling, except that an undirected graph counts every path twice — once
     * from each end — so scores are halved.
     */
    unnormalized() {
      if (settings.directed) return;
      factor = 0.5;
      forEachValue(scores, (_score, id) => {
        scores[id] *= factor;
      });
    },
  };

  const search = searches[searchKind] || searches.regular;
  const accumulate = accumulators[accumulateKind] || accumulators.regular;
  const normalise = normalisers[normalisation] || normalisers.chart;

  model.eachNode(settings, () => {
    nodeCount++;
  });
  resetAllNodes(settings, scores, 0);

  /** One source's contribution. */
  function processSource(node, done) {
    clearPerSourceState();
    search(node.id);
    accumulate(node.id);
    done();
  }

  function finish() {
    normalise();
    callSync(onDone, scores);
  }

  // "betweenness" here is the progress-event task label, not a substituted
  // identifier -- see the note in audit-corruption.mjs.
  model.asyncEachNode(settings, 'betweenness', processSource, finish);
}
