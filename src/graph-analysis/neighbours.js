/**
 * Neighbourhood queries over the adjacency cache.
 *
 * Refactored from the minified bundle:
 *   Ku -> neighbours   Qu -> neighbourLinks   Ju -> linkIdsBetween   _u -> markLinks
 * Internal to `neighbours`: `y` -> reachLink, `b` -> expandOneHop.
 *
 * Seeds may be node ids *or* link ids. A link seed reaches its two endpoints; a
 * node seed reaches everything adjacent to it. That is why `neighbours` returns
 * both a node list and a link list.
 */

import { applyDefaults, forEachValue, idWithoutSuffix, toArray, toIdLookup } from '../chart/coreUtils.js';
import { normaliseAllFlag } from '../graph-core/analysisGraph.js';

/** Options that expose the complete graph, combos expanded, nothing hidden. */
const WHOLE_GRAPH = { all: true, combos: 'all' };

/** True when either of the link's arrowheads sits on `id`. */
function hasArrowAt(link, id) {
  return !!((link.a2 && link.id2 === id) || (link.a1 && link.id1 === id));
}

/**
 * Whether direction permits stepping from a node seed to a neighbour.
 *
 * `from` follows arrows outward, so the arrowhead must be at the destination;
 * `to` follows them inward, so it must be at the origin.
 */
function directionAllowsStep(direction, link, destination, origin) {
  if (direction === 'any') return true;
  if (direction === 'from') return hasArrowAt(link, destination);
  if (direction === 'to') return hasArrowAt(link, origin);
  return false;
}

/**
 * Whether direction permits stepping from a *link* seed to one of its endpoints.
 *
 * PRESERVED INCONSISTENCY (GAPS.md §5): this is the mirror image of
 * `directionAllowsStep` — here `from` tests the arrow at the *far* endpoint and
 * `to` tests the one at the destination, the opposite of the node-seed rule. Both
 * branches of the artifact agree with each other, so this is not local damage,
 * and with no oracle to check against, flipping it would change results on a
 * guess.
 */
function directionAllowsEndpoint(direction, link, endpointId, farEndpointId) {
  if (direction === 'any') return true;
  if (direction === 'from') return hasArrowAt(link, farEndpointId);
  if (direction === 'to') return hasArrowAt(link, endpointId);
  return false;
}

/**
 * Everything within `hops` steps of the given seeds.
 *
 * @param {string|string[]} ids node and/or link ids to start from
 * @param {object} [opts] `{all, direction: 'any'|'from'|'to', hops}`
 * @returns {{nodes: string[], links: string[]}}
 * @throws {Error} if `hops < 1`, or a seed is not in the graph
 */
export function neighbours(model, ids, opts) {
  const nodes = model.getNodes();
  const links = model.getLinks();

  const settings = applyDefaults(opts, { all: false, direction: 'any', hops: 1 });
  if (settings.hops < 1) {
    throw new Error('neighbours error: hops must be a positive number');
  }
  normaliseAllFlag(settings);

  const foundNodes = {};
  const foundLinks = {};
  /** Ids already dealt with, so each is expanded once across all hops. */
  const visited = {};

  let frontier = toIdLookup(ids);
  let nextFrontier = {};
  /** The original seeds, kept because they get special treatment below. */
  const seeds = frontier;
  let frontierSize = 0;

  forEachValue(frontier, (unused, id) => {
    const baseId = idWithoutSuffix(id);
    if (!nodes[baseId] && !links[baseId]) {
      throw new Error('neighbours error: ids must be present in the graph');
    }
    frontierSize++;
  });

  const cache = model.getCache(settings);
  const adjacency = cache.adjacency;
  const selfAdjacency = cache.selfAdjacency;

  /**
   * Steps across one link from `origin` to `destination`.
   *
   * The link is recorded whenever direction permits. The node is recorded only
   * when it is genuinely a different node, so self-links contribute a link
   * without re-adding their own endpoint.
   */
  function reachLink(destination, linkId, origin) {
    if (visited[linkId]) return;
    if (!directionAllowsStep(settings.direction, links[linkId], destination, origin)) return;

    foundLinks[linkId] = true;
    visited[linkId] = true;

    if (destination === origin) return;

    foundNodes[destination] = true;
    // Reaching one of the original seeds also pulls in the node we came from, so
    // that a pair of mutually-connected seeds both appear in the result.
    if (destination in seeds) foundNodes[origin] = true;

    if (!(destination in frontier)) {
      frontierSize++;
      nextFrontier[destination] = true;
    }
  }

  /** Records a link seed's endpoint, if direction permits. */
  function reachEndpoint(link, endpointId, farEndpointId) {
    if (visited[endpointId]) return;
    if (!directionAllowsEndpoint(settings.direction, link, endpointId, farEndpointId)) return;

    foundNodes[endpointId] = true;
    visited[endpointId] = true;
    visited[link.id] = true;

    if (!(endpointId in frontier)) {
      frontierSize++;
      nextFrontier[endpointId] = true;
    }
  }

  function expandOneHop() {
    forEachValue(frontier, (unused, id) => {
      if (nodes[id]) {
        forEachValue(adjacency[id], (linkIds, neighbourId) => {
          for (let at = 0; at < linkIds.length; at++) {
            reachLink(neighbourId, idWithoutSuffix(linkIds[at]), id);
          }
        });

        const selfLinkIds = selfAdjacency[id];
        if (selfLinkIds) {
          for (let at = 0; at < selfLinkIds.length; at++) reachLink(id, selfLinkIds[at], id);
        }
      } else if (links[id]) {
        const link = links[id];
        reachEndpoint(link, link.id2, link.id1);
        reachEndpoint(link, link.id1, link.id2);
      }
    });
  }

  // Stop early once a hop discovers nothing new, rather than spinning out the
  // remaining hops over an empty frontier.
  while (settings.hops-- && frontierSize) {
    frontierSize = 0;
    expandOneHop();
    frontier = nextFrontier;
    nextFrontier = {};
  }

  return { nodes: Object.keys(foundNodes), links: Object.keys(foundLinks) };
}

/**
 * Every link touching any of `ids`, over the whole graph.
 *
 * Order is preserved and ordinary links are de-duplicated, since a link between
 * two of the given ids would otherwise appear twice.
 *
 * PRESERVED DEVIATION (GAPS.md §5): self-links skip the de-duplication check.
 * Each vertex owns its own self-link group, so this only matters if the same id is
 * passed twice, in which case its self-links repeat.
 *
 * @param {string[]} ids
 * @returns {string[]} link ids
 */
export function neighbourLinks(model, ids) {
  const cache = model.getCache(WHOLE_GRAPH);
  const adjacency = cache.adjacency;
  const selfAdjacency = cache.selfAdjacency;

  const seen = {};
  const result = [];

  ids.forEach(id => {
    forEachValue(adjacency[id], linkIds => {
      linkIds.forEach(linkId => {
        if (seen[linkId]) return;
        result.push(linkId);
        seen[linkId] = true;
      });
    });

    const selfLinkIds = selfAdjacency[id];
    if (selfLinkIds) {
      for (let at = 0; at < selfLinkIds.length; at++) result.push(selfLinkIds[at]);
    }
  });

  return result;
}

/**
 * The links directly joining two nodes, over the whole graph.
 *
 * When both ids are the same the node's self-links are appended, so asking a node
 * about itself returns its loops.
 *
 * @returns {string[]} empty when the nodes are not directly connected
 */
export function linkIdsBetween(model, from, to) {
  const cache = model.getCache(WHOLE_GRAPH);
  let result = [];

  if (cache.adjacency[from]) result = cache.adjacency[from][to] || [];
  if (from === to && cache.selfAdjacency[from]) {
    result = result.concat(cache.selfAdjacency[from]);
  }

  return result;
}

/**
 * Marks every link incident to an already-marked node.
 *
 * `marks` is a Map of id -> mark, mutated in place. A link gets mark 1 unless it
 * already holds 2, which is a stronger mark the caller set deliberately and must
 * not be downgraded.
 *
 * Uses `aggregateLinks: 'toplevel'` so an aggregate link is marked as one thing
 * rather than marking each link it stands for.
 *
 * @param {Map<string, number>} marks
 */
export function markLinks(model, marks) {
  const cache = model.getCache({ combos: 'all', all: false, aggregateLinks: 'toplevel' });
  const adjacency = cache.adjacency;
  const selfAdjacency = cache.selfAdjacency;

  const incident = {};

  marks.forEach((unusedMark, id) => {
    forEachValue(adjacency[id], linkIds => {
      for (let at = 0; at < linkIds.length; at++) incident[linkIds[at]] = true;
    });

    const selfLinkIds = selfAdjacency[id];
    if (selfLinkIds) {
      for (let at = 0; at < selfLinkIds.length; at++) incident[selfLinkIds[at]] = true;
    }
  });

  forEachValue(incident, (unused, linkId) => {
    const existing = marks.get(linkId);
    if (existing === 2) return;
    marks.set(linkId, 1);
  });
}
