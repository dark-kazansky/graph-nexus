/**
 * Eigenvector centrality, by power iteration.
 *
 * A node's score is proportional to the sum of its neighbours' scores, so being
 * connected to well-connected nodes matters more than raw degree. That fixed
 * point is the dominant eigenvector of the weighted adjacency matrix, found here
 * by repeated multiplication with periodic renormalisation.
 *
 * Each connected component is solved independently — an eigenvector is only
 * meaningful within a component — and the result is then scaled by component
 * size so scores are comparable across a disconnected graph.
 *
 * Refactored from the minified bundle:
 *   Wu -> eigenCentrality
 * Internal:
 *   l -> componentEigenvector   f -> linkValue
 *   h -> multiplyByAdjacency    g -> normaliseInPlace
 *   p -> l1Norm
 */

import { applyDefaults, forEachValue } from '../chart/coreUtils.js';
import { components, normaliseAllFlag, validateWeights } from '../graph-core/analysisGraph.js';

/** Iteration budget: a floor of 100, growing slowly with component size. */
const MIN_ITERATIONS = 100;
const ITERATIONS_PER_SQRT_NODE = 5;

/** Renormalise every this many iterations, to stop values overflowing. */
const RENORMALISE_EVERY = 10;

/**
 * @returns {Record<string, number>} id -> score
 *
 * NOTE: the power iteration starts from `Math.random()` values and is **not
 * seeded**, so scores vary slightly between runs on the same graph. Faithful to
 * the artifact. The variation is small once converged, but it is not zero — do
 * not rely on exact reproducibility.
 */
export function eigenCentrality(model, opts) {
  const settings = applyDefaults(opts, {
    all: false,
    combos: 'toplevel',
    direction: 'any',
    aggregateLinks: 'underlying',
  });
  settings.combos = 'toplevel';
  // Eigenvector centrality is only defined on the undirected graph.
  settings.direction = 'any';

  normaliseAllFlag(settings);
  validateWeights(settings, model);

  const scores = {};
  const found = components(model, settings);

  for (let at = 0; at < found.length; at++) {
    const memberSet = {};
    for (let n = 0; n < found[at].nodes.length; n++) memberSet[found[at].nodes[n]] = true;

    const componentScores = componentEigenvector(memberSet);

    // Scale by component size. Since the vector is L1-normalised, this makes
    // scores comparable across components rather than diluted by size: a node in
    // a uniformly-connected component scores exactly 1 whatever the component's
    // size, and non-uniform components spread around 1.
    forEachValue(componentScores, (value, id) => {
      scores[id] = value * found[at].nodes.length;
    });
  }

  return scores;

  /** Dominant eigenvector of one component's weighted adjacency matrix. */
  function componentEigenvector(memberSet) {
    const indexById = {};
    const memberIds = [];
    const neighbours = [];
    const weightBetween = [];

    let weightTotal = 0;
    let linkCount = 0;

    model.eachNode(settings, node => {
      if (!memberSet[node.id]) return;
      memberIds.push(node.id);
      indexById[node.id] = memberIds.length - 1;
      neighbours.push([]);
      weightBetween.push({});
    });

    /** Weight of one link, from `opts.value` or 1. */
    function linkValue(link, linkOpts) {
      return linkOpts.value && link.d ? +link.d[linkOpts.value] : 1;
    }

    model.eachLink(settings, link => {
      if (!memberSet[link.id1] || !memberSet[link.id2]) return;

      const from = indexById[link.id1];
      const to = indexById[link.id2];

      if (!weightBetween[from][to]) {
        neighbours[from].push(to);
        neighbours[to].push(from);
        weightBetween[to][from] = 0;
        weightBetween[from][to] = 0;
      }

      const value = linkValue(link, settings);
      weightBetween[from][to] += value;
      weightBetween[to][from] += value;
      weightTotal += value;
      linkCount++;
    });

    const result = {};

    // Components too small for an eigenvector get their scores by definition.
    if (memberIds.length === 0) return result;
    if (memberIds.length === 1) {
      result[memberIds[0]] = 1;
      return result;
    }
    if (memberIds.length === 2) {
      result[memberIds[0]] = 0.5;
      result[memberIds[1]] = 0.5;
      return result;
    }

    // Mean link weight, used below as a diagonal shift.
    const meanWeight = weightTotal / linkCount;

    const iterations = Math.max(
      MIN_ITERATIONS, ITERATIONS_PER_SQRT_NODE * Math.sqrt(memberIds.length)
    );

    let vector = [];
    for (let at = 0; at < memberIds.length; at++) vector.push(Math.random());

    /**
     * One multiplication by the adjacency matrix, plus a diagonal shift of the
     * mean weight.
     *
     * The shift keeps every eigenvalue positive, which guarantees the iteration
     * converges to the dominant eigenvector rather than oscillating between two
     * of equal magnitude and opposite sign — as it would on a bipartite graph.
     */
    function multiplyByAdjacency(current) {
      const next = [];
      for (let row = 0; row < memberIds.length; row++) {
        let total = 0;
        for (let at = 0; at < neighbours[row].length; at++) {
          const neighbour = neighbours[row][at];
          total += weightBetween[row][neighbour] * current[neighbour];
        }
        total += meanWeight * current[row];
        next.push(total);
      }
      return next;
    }

    /** L1 norm, so the scores sum to 1 and read as proportions. */
    function l1Norm(values) {
      let total = 0;
      for (let at = 0; at < values.length; at++) total += Math.abs(values[at]);
      return total;
    }

    function normaliseInPlace() {
      const scale = 1 / l1Norm(vector);
      for (let at = 0; at < memberIds.length; at++) vector[at] *= scale;
    }

    for (let step = 0; step < iterations; step++) {
      vector = multiplyByAdjacency(vector);
      if (step % RENORMALISE_EVERY === 0) normaliseInPlace();
    }
    normaliseInPlace();

    for (let at = 0; at < memberIds.length; at++) result[memberIds[at]] = vector[at];
    return result;
  }
}
