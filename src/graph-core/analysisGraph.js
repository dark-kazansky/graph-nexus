/**
 * Graph analysis: the static graph wrapper, connected components, and the link
 * weighting used by the traversal algorithms.
 *
 * The analysis API works on a snapshot rather than the live model. `AnalysisGraph`
 * pairs an `AdjacencyGraph` with the label maps needed to translate between
 * consumer ids (strings) and the integer vertex/edge indices the algorithms use.
 *
 * Refactored from the minified bundle:
 *   yu -> AnalysisGraph        vu -> buildAnalysisGraph
 *   Au -> analysisGraphFromCache
 *   wu -> componentsFromGroups Iu -> normaliseAllFlag
 *   Eu -> resolveNormalisation ku -> assertNormalisation
 *   Cu -> assertDirection      Su -> components
 *   Tu -> weightSelector       Ru -> inverseLinkWeight
 *   Yu -> linkWeight           Zu -> validateWeights
 *   Du -> resolveTraversalOptions
 *   Ou -> cheapestLinksBetween
 *
 * CORRUPTION FIXED in `analysisGraphFromCache` — see below and GAPS.md §2.
 */

import { AdjacencyGraph } from './adjacencyGraph.js';
import { buildFromLabeledIterators } from '../core/propertyBags.js';
import { connectedComponents, connectedComponentsFrom } from './connectedComponents.js';
import { applyDefaults, isFiniteNumber, isNumber } from '../chart/coreUtils.js';
import {
  drainToArray, empty, flatMap, forEach as forEachIterator, fromArray,
  map as mapIterator,
} from '../core/lazyIterators.js';

/** Normalisation modes accepted by the centrality measures. */
const NORMALISATION_PATTERN = /^(component|chart)$/;
const NORMALISATION_WITH_NONE = /^(chart|component|unnormalized)$/;
const DIRECTION_PATTERN = /^(any|from|to)$/;

/** A snapshot of the graph, plus the label/index translation. */
export class AnalysisGraph {
  constructor(nodeList, edgeList, staticGraph, vertexMap, edgeMap) {
    this.nodeList = nodeList;
    this.edgeList = edgeList;
    this.staticGraph = staticGraph;
    this.vertexMap = vertexMap;
    this.edgeMap = edgeMap;
  }
}

/**
 * Builds the static graph from node and edge lists.
 *
 * Nodes may be bare id strings or objects with an `id`. An edge without an `id`
 * falls back to its own `toString()`.
 *
 * CAVEAT, found while writing `core-analysis-graph.mjs`: that fallback only
 * distinguishes edges whose `toString` is *meaningful*. Two plain object
 * literals both stringify to `[object Object]`, and the label map rejects the
 * duplicate outright — `Error: Value must be unique: [object Object]`. So the
 * fallback works for the model's Link objects, which carry a custom `toString`,
 * and throws for anonymous ones. An earlier version of this comment claimed the
 * fallback was "enough to keep it distinct", which is true only for the callers
 * that exist. Both behaviours are pinned by test.
 *
 * CORRUPTION FIXED: the artifact's edge transform read its endpoints off the
 * wrong parameter — `fromArray(e, (t, e) => [e.id1, e.id2, ...])`, where the
 * arrow's `e` shadows the edge array and is the *index*, not the edge. Every
 * endpoint therefore came back `undefined`, and `AdjacencyGraph.insertEdge`
 * rejected all of them as out of range. The analysis graph was built with zero
 * valid edges, so every measure that walks it — components, centrality, shortest
 * paths — silently saw an edgeless graph. See GAPS.md section 2.
 */
export function buildAnalysisGraph(nodes, edges) {
  // rewriteEdges: true orients each edge toward the higher-degree endpoint,
  // which shortens adjacency probing during traversal.
  const graph = new AdjacencyGraph('u', false, true);

  const { vertexMap, edgeMap } = buildFromLabeledIterators(
    fromArray(nodes, node => (typeof node === 'string' ? node : node.id)),
    fromArray(edges, edge => [
      edge.id1,
      edge.id2,
      edge.id !== undefined ? edge.id : edge.toString(),
    ]),
    graph
  );

  return new AnalysisGraph(nodes, edges, graph, vertexMap, edgeMap);
}

/**
 * Builds an analysis graph from the model cache, optionally folding each
 * vertex's self-links into a single synthetic edge.
 *
 * CORRUPTION FIXED: the synthetic edge was built as `{id: "arrange", ...}` — a
 * substituted string literal. Because every self-link group got the *same* id,
 * the second and later ones were rejected as duplicate edges by
 * `AdjacencyGraph`, so only one vertex's self-links were ever represented. The id
 * is now the vertex key, which is unique by construction. See GAPS.md §2.
 */
export function analysisGraphFromCache(cache, includeSelfLinks) {
  let edges = cache.edges;

  if (includeSelfLinks) {
    const selfEdges = [];

    Object.keys(cache.selfAdjacency).forEach(vertex => {
      const linkIds = cache.selfAdjacency[vertex];
      selfEdges.push({ id: vertex, id1: vertex, id2: vertex, ids: linkIds });
    });

    if (selfEdges.length > 0) edges = edges.concat(selfEdges);
  }

  return buildAnalysisGraph(Object.keys(cache.vertices), edges);
}

/**
 * Components over a derived adjacency, where `relatedTo` returns the ids a given
 * item connects. The first id is treated as the group's representative and every
 * other is joined to it.
 */
export function componentsFromGroups(analysisGraph, items, relatedTo) {
  const vertexMap = analysisGraph.vertexMap;
  const vertexCount = analysisGraph.staticGraph.countVertices();

  const pairs = flatMap(fromArray(items), (item, at) => {
    const related = relatedTo(item, at);
    if (related.length < 1) return empty();

    const representative = vertexMap.getUniqueInverse(related[0]);
    return fromArray(related, id => [representative, vertexMap.getUniqueInverse(id)]);
  });

  return connectedComponentsFrom(pairs, vertexCount);
}

/* ------------------------------------------------------- option handling */

export function normaliseAllFlag(opts) {
  opts.all = !!opts.all;
}

/** Anything not `component` or `chart` is treated as unnormalised. */
export function resolveNormalisation(opts) {
  return NORMALISATION_PATTERN.test(opts.normalization) ? opts.normalization : 'unnormalized';
}

export function assertNormalisation(opts) {
  if (!NORMALISATION_WITH_NONE.test(opts.normalization)) {
    throw new TypeError(
      "opts normalization property should be either 'component', 'chart' or 'unnormalized'"
    );
  }
}

/** Defaults `direction` to `any`, then validates it. */
export function assertDirection(opts) {
  opts.direction = opts.direction || 'any';
  if (!DIRECTION_PATTERN.test(opts.direction)) {
    throw new TypeError("opts direction property should be either 'from', 'to' or 'any'");
  }
}

/* ------------------------------------------------------------ components */

/**
 * Connected components of the whole graph, as `{nodes, links}` per component.
 *
 * Self-links are included, so a vertex connected only to itself still appears.
 */
export function components(model, opts) {
  const settings = applyDefaults(opts, { all: false });
  normaliseAllFlag(settings);

  const analysisGraph = analysisGraphFromCache(model.getCache(settings), true);
  const groups = connectedComponents(analysisGraph.staticGraph);
  const vertexMap = analysisGraph.vertexMap;

  const byGroup = {};
  forEachIterator(groups.iterateGroups(), group => {
    byGroup[group] = {
      nodes: drainToArray(mapIterator(groups.iterateGroup(group), v => vertexMap.get(v))),
      links: [],
    };
  });

  // Each edge contributes its underlying link ids to its component.
  const edgeList = analysisGraph.edgeList;
  for (let at = 0; at < edgeList.length; at++) {
    const edge = edgeList[at];
    const component = byGroup[groups.get(vertexMap.getUniqueInverse(edge.id1))];
    for (let n = 0; n < edge.ids.length; n++) component.links.push(edge.ids[n]);
  }

  return Object.values(byGroup);
}

/* --------------------------------------------------------- link weighting */

/**
 * Weight of one link for traversal purposes, or NaN when the link should not be
 * followed in the requested direction.
 *
 * `direction` is interpreted against the link's arrow flags `a1`/`a2`: `from`
 * means the link must point away from `from`, `to` means it must point at it.
 * With no `opts.value` every followable link weighs 1.
 */
export function linkWeight(from, to, linkId, opts, model) {
  const links = model.getLinks();
  const link = links[linkId];
  let weight = NaN;

  const followable =
    opts.direction === 'any' ||
    (opts.direction === 'from' &&
      !!((link.a2 && link.id2 === to) || (link.a1 && link.id1 === to))) ||
    (opts.direction === 'to' &&
      !!((link.a2 && link.id2 === from) || (link.a1 && link.id1 === from)));

  if (followable) {
    if (opts.value) {
      if (link.d) weight = +link.d[opts.value];
    } else {
      weight = 1;
    }
  }

  return weight;
}

/**
 * Reciprocal weight, for measures where a larger data value means a *stronger*
 * connection and therefore a shorter path.
 *
 * NaN passes through unchanged so unfollowable links stay unfollowable.
 */
export function inverseLinkWeight(from, to, linkId, opts, model) {
  const weight = linkWeight(from, to, linkId, opts, model);
  return isNumber(weight) ? 1 / weight : weight;
}

/** Picks the weight function implied by `opts.weights`. */
export function weightSelector(opts) {
  return opts.weights ? inverseLinkWeight : linkWeight;
}

/**
 * Checks every link's weight is usable, and returns the normalised traversal
 * options.
 *
 * @throws {Error} if any followable link has a non-positive weight, which would
 *   break the shortest-path algorithms
 */
export function validateWeights(opts, model) {
  model.eachLink(opts, link => {
    if (linkWeight(link.id1, link.id2, link.id, opts, model) <= 0) {
      throw new Error('Link Weight must be Positive');
    }
  });

  return { direction: opts.direction, value: opts.value, weights: !!opts.weights };
}

export function resolveTraversalOptions(opts, model) {
  assertDirection(opts);
  return validateWeights(opts, model);
}

/**
 * Cheapest link or links directly connecting two vertices.
 *
 * All links tying for the minimum are returned, since callers need every equally
 * short route rather than an arbitrary one.
 *
 * @returns {{value: number, links: string[]|undefined}} `Infinity` and undefined
 *   when the vertices are not directly connected
 */
export function cheapestLinksBetween(model, from, to, opts) {
  const candidates = model.getCache(opts).adjacency[from][to];
  const weightOf = weightSelector(opts);

  let best = Infinity;
  let bestLinks;

  if (!candidates) return { value: best, links: bestLinks };

  for (let at = 0; at < candidates.length; at++) {
    const weight = weightOf(from, to, candidates[at], opts, model);
    if (!isFiniteNumber(weight)) continue;

    if (weight < best) {
      bestLinks = [];
      best = weight;
      bestLinks.push(candidates[at]);
    } else if (weight === best && best !== Infinity) {
      // A tie: keep this one alongside the incumbent.
      bestLinks.push(candidates[at]);
    }
  }

  return { value: best, links: bestLinks };
}
