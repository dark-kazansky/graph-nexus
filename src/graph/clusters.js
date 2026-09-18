/**
 * Community detection by randomised modularity optimisation, and weighted
 * degrees.
 *
 * `clusters` is a stochastic Louvain variant. Rather than sweeping nodes in
 * order, it takes a fixed budget of random trials: each picks a node and one of
 * its neighbours and moves the node into the neighbour's community if that raises
 * modularity. Interleaved with those are two rarer perturbations — attempting a
 * whole-community merge (5% of trials) and scattering a community apart (2% of
 * trials, first half only) — which let it escape local optima that a
 * deterministic sweep would settle into.
 *
 * `opts.consistent` fixes the generator seed so the same graph always yields the
 * same communities. Without it the result varies between runs.
 *
 * Refactored from the minified bundle:
 *   Vu -> clusters   Xu -> weightedDegrees
 * Internal:
 *   y -> linkValue          b -> resolveResolution
 *   x -> collectCommunities v -> moveGain
 *   A -> tryMergeCommunities w -> moveNode
 *   M -> scatterCommunity
 */

import {
  applyDefaults, createSeededRandom, forEachValue, isFiniteNumber,
} from '../chart/coreUtils.js';
import { linkWeight, normaliseAllFlag, resolveTraversalOptions } from '../graph-core/analysisGraph.js';

/** Fixed seed used when `consistent` is set. */
const CONSISTENT_SEED = 900736044081;

/** Probability thresholds for the two perturbation moves. */
const MERGE_THRESHOLD = 0.95;
const SCATTER_THRESHOLD = 0.98;

/** Trial budget: enough that every node is touched many times. */
const MIN_TRIALS = 1e4;
const TRIALS_PER_NODE = 50;

/**
 * Detects communities.
 *
 * @returns {string[][]} node ids grouped by community; empty for an empty graph
 */
export function clusters(model, opts) {
  const settings = applyDefaults(opts, {
    all: false,
    combos: 'toplevel',
    consistent: true,
    factor: 5,
    aggregateLinks: 'underlying',
  });
  settings.combos = 'toplevel';
  normaliseAllFlag(settings);

  /** Node ids, indexed; and the reverse lookup. */
  const nodeIds = [];
  const indexById = {};

  /** Neighbour index lists, and the weight between each connected pair. */
  const neighbours = [];
  const weightBetween = [];

  /** Weighted degree per node, and total weight per community. */
  const nodeStrength = [];
  const communityStrength = [];

  /** Members of each community, and each node's community. */
  const members = [];
  const communityOf = [];

  /** Community indices currently in use, and those left empty. */
  const activeCommunities = [];
  const emptyCommunities = [];

  let totalWeight = 0;

  /** Weight of one link, from `opts.value` or 1. */
  function linkValue(link, linkOpts) {
    let value = 1;
    if (linkOpts.value && link.d) value = +link.d[linkOpts.value];
    return value;
  }

  model.eachNode(settings, node => {
    nodeIds.push(node.id);
    neighbours.push([]);
    weightBetween.push([]);
    indexById[node.id] = nodeIds.length - 1;

    // Every node starts in its own community.
    members.push([nodeIds.length - 1]);
    communityOf.push(nodeIds.length - 1);
    activeCommunities.push(nodeIds.length - 1);

    nodeStrength.push(0);
    communityStrength.push(0);
  });

  model.eachLink(settings, link => {
    const value = linkValue(link, settings);
    totalWeight += value;

    const from = indexById[link.id1];
    const to = indexById[link.id2];

    if (!weightBetween[from][to]) {
      weightBetween[from][to] = 0;
      weightBetween[to][from] = 0;
    }
    weightBetween[from][to] += value;
    weightBetween[to][from] += value;

    nodeStrength[from] += value;
    nodeStrength[to] += value;
    communityStrength[from] += value;
    communityStrength[to] += value;

    neighbours[from].push(to);
    neighbours[to].push(from);
  });

  if (nodeIds.length === 0) return [];

  let trials = Math.max(MIN_TRIALS, TRIALS_PER_NODE * nodeIds.length);
  // With no edges there is nothing to optimise, so skip straight to the result.
  if (totalWeight === 0) trials = 0;

  const random = createSeededRandom();
  random.setSeed(settings.consistent ? CONSISTENT_SEED : null);

  /**
   * Maps the caller's 0-10 `factor` onto a resolution parameter.
   *
   * The cube makes the control sharply non-linear: low values barely penalise
   * large communities, high ones strongly favour splitting.
   */
  function resolveResolution(factor) {
    let value = +factor;
    if (!isFiniteNumber(value)) value = 5;
    value = Math.max(0, Math.min(10, value));
    return (value * value * value) / 125;
  }
  const resolution = resolveResolution(settings.factor);

  /**
   * Modularity gain from moving `node` out of community `from` into `to`.
   *
   * The first term is the expected-weight penalty; the loop then adds the actual
   * weight to the destination and subtracts that to the origin.
   */
  function moveGain(from, to, node) {
    const strength = nodeStrength[node];

    // Expected-weight penalty. Note the sign: the ORIGIN's strength is the
    // positive term, because leaving a heavy community is what earns the gain.
    let gain =
      (communityStrength[from] - communityStrength[to] - strength) * strength * resolution;
    gain /= 2 * totalWeight;

    // Actual weight: edges retained inside the origin count against the move,
    // edges into the destination count for it.
    for (let at = 0; at < neighbours[node].length; at++) {
      const neighbour = neighbours[node][at];
      if (communityOf[neighbour] === from) gain -= weightBetween[node][neighbour];
      else if (communityOf[neighbour] === to) gain += weightBetween[node][neighbour];
    }

    return gain / totalWeight;
  }

  /** Moves one node into a community, maintaining the active/empty bookkeeping. */
  function moveNode(node, to) {
    const from = communityOf[node];
    communityOf[node] = to;

    const remaining = [];
    for (let at = 0; at < members[from].length; at++) {
      if (members[from][at] !== node) remaining.push(members[from][at]);
    }

    // The destination is being revived, so it moves back to the active list.
    if (members[to].length === 0) {
      activeCommunities.push(to);
      emptyCommunities.splice(emptyCommunities.indexOf(to), 1);
    }

    members[from] = remaining;
    members[to].push(node);
    communityStrength[to] += nodeStrength[node];
    communityStrength[from] -= nodeStrength[node];

    // The origin is now empty, so it is retired.
    if (members[from].length === 0) {
      emptyCommunities.push(from);
      activeCommunities.splice(activeCommunities.indexOf(from), 1);
    }
  }

  /** Merges every member of `from` into `to` if the combined gain is positive. */
  function tryMergeCommunities(from, to) {
    if (to === from || members[from].length === 0 || members[to].length === 0) return;

    let gain = -(resolution * communityStrength[from] * communityStrength[to]) / totalWeight;

    for (let at = 0; at < members[from].length; at++) {
      const member = members[from][at];
      for (let n = 0; n < neighbours[member].length; n++) {
        if (communityOf[neighbours[member][n]] === to) {
          gain += weightBetween[member][neighbours[member][n]];
        }
      }
    }

    gain /= totalWeight;
    if (gain <= 0) return;

    // moveNode mutates members[from], so always take the new first element.
    const count = members[from].length;
    for (let at = 0; at < count; at++) moveNode(members[from][0], to);
  }

  /** Redistributes a community's members into currently empty communities. */
  function scatterCommunity(community) {
    const count = members[community].length;
    if (count === 1 || !emptyCommunities.length) return;

    const snapshot = [];
    for (let at = 0; at < count; at++) snapshot.push(members[community][at]);

    for (let at = 0; at < count && emptyCommunities.length; at++) {
      moveNode(snapshot[at], emptyCommunities[0]);
    }
  }

  const randomActive = () =>
    activeCommunities[Math.floor(random.next() * activeCommunities.length)];

  for (let trial = 0; trial < trials; trial++) {
    if (random.next() > MERGE_THRESHOLD) tryMergeCommunities(randomActive(), randomActive());

    // Scattering only helps early; later it just undoes settled structure.
    if (trial < 0.5 * trials && random.next() > SCATTER_THRESHOLD) {
      scatterCommunity(randomActive());
    }

    const node = Math.floor(nodeIds.length * random.next());
    const neighbourList = neighbours[node];
    const neighbour = neighbourList[Math.floor(random.next() * neighbourList.length)];

    const to = communityOf[neighbour];
    const from = communityOf[node];

    if (to !== from && moveGain(from, to, node) >= 0) moveNode(node, to);
  }

  /** Active communities, as lists of node ids. */
  function collectCommunities() {
    const result = [];
    for (let at = 0; at < activeCommunities.length; at++) {
      const community = activeCommunities[at];
      const ids = [];
      for (let n = 0; n < members[community].length; n++) {
        ids.push(nodeIds[members[community][n]]);
      }
      result.push(ids);
    }
    return result;
  }

  return collectCommunities();
}

/**
 * Weighted degree per node — the sum of its followable links' weights.
 *
 * Exported as `degrees` on the analysis API. Named differently here because
 * `graphMetrics` already exports a `degrees` that counts unweighted neighbours
 * over the static graph.
 *
 * @param {boolean} [opts.multi] count every parallel link between a pair; when
 *   false only the first followable one per neighbour is counted
 */
export function weightedDegrees(model, opts) {
  const settings = applyDefaults(opts, {
    all: false,
    combos: 'toplevel',
    multi: true,
    aggregateLinks: 'underlying',
  });
  settings.combos = 'toplevel';

  resolveTraversalOptions(settings, model);
  normaliseAllFlag(settings);

  const adjacency = model.getCache(settings).adjacency;
  const result = {};

  model.eachNode(settings, node => {
    const id = node.id;
    result[id] = 0;

    forEachValue(adjacency[id], (linkIds, neighbour) => {
      for (let at = 0; at < linkIds.length; at++) {
        const weight = linkWeight(id, neighbour, linkIds[at], settings, model);
        if (!isFiniteNumber(weight)) continue;

        result[id] += weight;
        if (!settings.multi) break;
      }
    });
  });

  return result;
}
