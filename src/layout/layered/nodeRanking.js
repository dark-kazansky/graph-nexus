/**
 * Whole-graph node scores: k-core decomposition and PageRank.
 *
 * Refactored from the minified bundle: `ju` -> kCores, `Hu` -> pageRank.
 * PageRank internals: `h` -> weightOf, `g` -> iterate, `p` -> sum.
 */

import { applyDefaults } from '../../chart/coreUtils.js';
import { analysisGraphFromCache, normaliseAllFlag, validateWeights } from '../../graph-core/analysisGraph.js';
import { kCore } from '../../graph-core/graphMetrics.js';

/** Probability of following a link rather than teleporting. */
const DAMPING = 0.85;

/** Iteration count floor, and the per-node coefficient above it. */
const MIN_ITERATIONS = 100;
const ITERATIONS_PER_SQRT_NODE = 5;

/**
 * K-core decomposition: the largest k for which each node still belongs to the
 * k-core.
 *
 * Combos are forced to `toplevel` regardless of what the caller asked, because
 * coreness is only meaningful on a flat graph — expanding combos would let a
 * node's core number depend on how the view happens to be collapsed.
 *
 * Self-links are excluded (`includeSelfLinks: false`): a loop adds two to a
 * node's degree without connecting it to anything, which would inflate its core
 * number.
 *
 * @returns {{maximumK: number, values: Object<string, number>}}
 */
export function kCores(model, opts) {
  const settings = applyDefaults(opts, { all: false, combos: 'toplevel' });
  settings.combos = 'toplevel';
  normaliseAllFlag(settings);

  const graph = analysisGraphFromCache(model.getCache(settings), false);
  const coreness = kCore(graph.staticGraph);

  const values = {};
  let maximumK = 0;
  for (let vertex = 0; vertex < coreness.size; vertex++) {
    const k = coreness.get(vertex);
    values[graph.vertexMap.get(vertex)] = k;
    maximumK = Math.max(maximumK, k);
  }

  return { maximumK, values };
}

/**
 * PageRank over the graph, honouring link direction and weight.
 *
 * Power iteration on a dense-enough graph converges quickly, so the iteration
 * count is fixed rather than tested for convergence: `max(100, 5*sqrt(n))`. That
 * keeps the cost predictable, which matters because this runs synchronously.
 *
 * Dangling nodes (no outgoing weight) would leak rank, since their share has
 * nowhere to flow. Their mass is collected each round and spread evenly over all
 * nodes, which is the standard correction and keeps the vector's sum stable.
 *
 * The initial vector is random rather than uniform. A uniform start is a fixed
 * point of some symmetric graphs, so it can fail to separate nodes at all.
 *
 * Combos are forced to `toplevel` for the same reason as `kCores`.
 *
 * @returns {Object<string, number>} rank per node id, summing to 1
 */
export function pageRank(model, opts) {
  const settings = applyDefaults(opts, {
    all: false,
    combos: 'toplevel',
    directed: true,
    aggregateLinks: 'underlying',
  });
  settings.combos = 'toplevel';
  normaliseAllFlag(settings);
  validateWeights(settings, model);

  const indexById = {};
  const nodeIds = [];
  /** For each node, the indices that send rank into it. */
  const contributors = [];
  /** `incoming[to][from]` is the total weight flowing from `from` into `to`. */
  const incoming = [];
  /** Total outgoing weight per node, the divisor when it shares its rank. */
  const outStrength = [];

  model.eachNode(settings, node => {
    nodeIds.push(node.id);
    indexById[node.id] = nodeIds.length - 1;
    contributors.push([]);
    incoming.push({});
    outStrength.push(0);
  });

  const nodeCount = nodeIds.length;
  const iterations = Math.max(MIN_ITERATIONS, ITERATIONS_PER_SQRT_NODE * Math.sqrt(nodeCount));

  /** A link's weight, from the configured data property, defaulting to 1. */
  function weightOf(link) {
    if (settings.value && link.d) return +link.d[settings.value];
    return 1;
  }

  /** Records weight flowing from `from` into `to`. */
  function addFlow(from, to, weight) {
    if (!incoming[to][from]) {
      incoming[to][from] = 0;
      contributors[to].push(from);
    }
    incoming[to][from] += weight;
    outStrength[from] += weight;
  }

  model.eachLink(settings, link => {
    const from = indexById[link.id1];
    const to = indexById[link.id2];
    const weight = weightOf(link);

    // An undirected view, or an arrow at end 2, lets rank flow id1 -> id2. A link
    // with no arrows at all is treated as flowing both ways.
    const bothWays = !link.a1 && !link.a2;
    if (!settings.directed || link.a2 || bothWays) addFlow(from, to, weight);
    if (!settings.directed || link.a1 || bothWays) addFlow(to, from, weight);
  });

  /** One power-iteration step. */
  function iterate(ranks) {
    const next = [];
    let total = 0;
    let danglingMass = 0;
    for (let at = 0; at < nodeCount; at++) total += ranks[at];

    for (let to = 0; to < nodeCount; to++) {
      let inflow = 0;
      for (let at = 0; at < contributors[to].length; at++) {
        const from = contributors[to][at];
        // `outStrength[from]` is always positive here: it was incremented by the
        // same call that made `from` a contributor.
        inflow += (incoming[to][from] * ranks[from]) / outStrength[from];
      }

      // A node with nowhere to send its rank has it redistributed below.
      if (outStrength[to] === 0) danglingMass += DAMPING * ranks[to];

      inflow *= DAMPING;
      inflow += ((1 - DAMPING) * total) / nodeCount;
      next.push(inflow);
    }

    danglingMass /= nodeCount;
    for (let at = 0; at < nodeCount; at++) next[at] += danglingMass;
    return next;
  }

  function sum(values) {
    let total = 0;
    for (let at = 0; at < values.length; at++) total += values[at];
    return total;
  }

  let ranks = [];
  for (let at = 0; at < nodeCount; at++) ranks.push(Math.random());

  let scale = 1 / sum(ranks);
  for (let at = 0; at < nodeCount; at++) ranks[at] *= scale;

  for (let round = 0; round < iterations; round++) ranks = iterate(ranks);

  // Renormalise: the dangling correction keeps the sum close to 1 but not exact.
  scale = 1 / sum(ranks);
  for (let at = 0; at < nodeCount; at++) ranks[at] *= scale;

  const byId = {};
  for (let at = 0; at < nodeCount; at++) byId[nodeIds[at]] = ranks[at];
  return byId;
}
