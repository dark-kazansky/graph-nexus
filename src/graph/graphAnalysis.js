/**
 * The public graph-analysis API.
 *
 * `createGraphAnalysis` wires the model adapter to every measure and exposes them
 * as one flat object. Two shapes of method exist:
 *
 *   - synchronous, for measures that finish in one pass
 *   - promise-returning, for `betweenness` and `closeness`, which chunk their work
 *     across event-loop turns so a large graph does not freeze the page
 *
 * The `private*` and `internal*` methods are the chart's own hooks into the cache.
 * They are named to signal they are not part of the supported surface, but they
 * are on the same object because the chart holds no other reference to the model.
 *
 * `createNullGraphAnalysis` is the no-op stand-in used before a graph is loaded, so
 * callers can invoke any method without null-checking first. Every method returns
 * an empty value of the right shape.
 *
 * Refactored from the minified bundle:
 *   $u -> createGraphAnalysis   td -> createNullGraphAnalysis
 */

import { createAnalysisModel } from './analysisCache.js';
import { components } from '../graph-core/analysisGraph.js';
import { betweenness } from './betweenness.js';
import { closeness, distances } from './shortestPath.js';
import { clusters, weightedDegrees } from './clusters.js';
import { eigenCentrality } from './eigenCentrality.js';
import { kCores, pageRank } from '../layout/layered/nodeRanking.js';
import { linkIdsBetween, markLinks, neighbourLinks, neighbours } from './neighbours.js';
import { shortestPaths } from './shortestPaths.js';

/**
 * @param {object} nodes id -> node
 * @param {object} links id -> link
 * @param {object} events public event bus, used to report progress
 * @param {object} handlers handler registry, used to report progress
 */
export function createGraphAnalysis(nodes, links, events, handlers) {
  const model = createAnalysisModel(nodes, links, events, handlers);

  return {
    // chart-internal cache hooks
    internalMarkLinks: marks => markLinks(model, marks),
    privateGetLinkIdsBetween: (from, to) => linkIdsBetween(model, from, to),
    privateNeighbourLinks: ids => neighbourLinks(model, ids),
    privateSetProperties: model.privateSetProperties,
    clearCache: model.clearCache,
    connections: model.connections,
    findAdjacency: model.findAdjacency,

    // measures that yield between chunks, so they resolve asynchronously
    betweenness: opts => new Promise(resolve => betweenness(model, opts, resolve)),
    closeness: opts => new Promise(resolve => closeness(model, opts, resolve)),

    // synchronous measures
    clusters: opts => clusters(model, opts),
    components: opts => components(model, opts),
    degrees: opts => weightedDegrees(model, opts),
    distances: (sourceId, opts) => distances(model, sourceId, opts),
    eigenCentrality: opts => eigenCentrality(model, opts),
    kCores: opts => kCores(model, opts),
    neighbours: (ids, opts) => neighbours(model, ids, opts),
    pageRank: opts => pageRank(model, opts),
    shortestPaths: (fromId, toId, opts) => shortestPaths(model, fromId, toId, opts),
  };
}

/**
 * A stand-in with the same surface, returning empty results.
 *
 * The empty values are deliberately not all `{}`: `components` yields one empty
 * component and `clusters` one empty cluster, matching what those measures return
 * for a graph with no nodes, so callers that index into `[0]` still work.
 */
export function createNullGraphAnalysis() {
  return {
    betweenness: () => Promise.resolve({}),
    clearCache() {},
    closeness: () => Promise.resolve({}),
    clusters: () => [[]],
    components: () => [{ nodes: [] }],
    connections: () => [[]],
    degrees: () => ({}),
    distances: () => ({}),
    eigenCentrality: () => ({}),
    findAdjacency() {},
    internalMarkLinks() {},
    kCores: () => ({}),
    neighbours: () => ({ nodes: [] }),
    pageRank: () => ({}),
    privateGetLinkIdsBetween: () => [],
    privateNeighbourLinks: () => [],
    privateSetProperties() {},
    shortestPaths: () => ({ onePath: [], one: [], items: [], distance: 0 }),
  };
}
