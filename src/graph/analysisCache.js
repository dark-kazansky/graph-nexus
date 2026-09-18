/**
 * The adjacency cache and the model adapter every analysis function runs on.
 *
 * `createAnalysisCache` builds, from the node and link collections, the structure
 * the algorithms consume:
 *
 *   vertices        id -> {x, y}
 *   adjacency       id -> id -> link ids
 *   selfAdjacency   id -> link ids, for self-links only
 *   edges           one entry per connected pair, not per link
 *   connections     the link-id groups, parallel to `edges`
 *
 * Self-links are held apart because most measures must ignore them, and the
 * `selfConnections` variant exists for the few that must not.
 *
 * Caches are memoised per option combination, since visibility, combo handling
 * and link aggregation each change the graph the algorithms see.
 *
 * Refactored from the minified bundle:
 *   Nu -> createAnalysisCache   Uu -> createAnalysisModel
 * Internal:
 *   r -> addAdjacency   s -> pushEdge   a -> buildCache   l -> getCache
 *   c -> eachVisible    p -> asyncEachNode   m -> findAdjacency
 *
 * FOUR CORRUPTIONS FIXED in `createAnalysisModel` — see the notes at each site
 * and GAPS.md §3. Between them they left the adapter unable to return its own
 * nodes or links.
 */

import { applyDefaults, delay, forEachValue } from '../chart/coreUtils.js';

/** Yield to the event loop after this many nodes, or this many milliseconds. */
const NODES_PER_SLICE = 500;
const MS_PER_SLICE = 700;

/**
 * Builds and memoises the adjacency cache.
 *
 * @param {Function} eachLink `(opts, fn)` over the links in scope
 * @param {Function} eachNode `(opts, fn)` over the nodes in scope
 * @param {Function} getLinks returns the id -> link map
 */
export function createAnalysisCache(eachLink, eachNode, getLinks) {
  let cachesByKey = null;

  function clearCache() {
    cachesByKey = null;
  }

  /**
   * Records a link between two vertices.
   *
   * Both directions share the *same* array, so pushing once makes the link
   * visible from either end. `edgeOrder` gets one entry per connected pair, the
   * first time that pair is seen.
   */
  function addAdjacency(adjacency, edgeOrder, from, to, linkId) {
    if (!adjacency[from]) adjacency[from] = {};
    if (!adjacency[to]) adjacency[to] = {};

    if (!adjacency[from][to]) {
      adjacency[to][from] = [];
      adjacency[from][to] = adjacency[to][from];
      edgeOrder.push(linkId);
    }

    adjacency[from][to].push(linkId);
  }

  /** Adds one connected pair to the cache, with the links that realise it. */
  function pushEdge(cache, link, linkIds) {
    cache.edges.push({ id: link.id, id1: link.id1, id2: link.id2, ids: linkIds });
    cache.connections.push(linkIds);
  }

  function buildCache(opts) {
    const cache = {
      connections: [],
      adjacency: {},
      vertices: {},
      edges: [],
      selfAdjacency: {},
      selfConnections: [],
    };

    eachNode(opts, node => {
      cache.vertices[node.id] = { x: node.x, y: node.y };
      cache.adjacency[node.id] = {};
    });

    const edgeOrder = [];
    const selfLinks = {};

    eachLink(opts, link => {
      // An aggregate link is skipped only when the caller asked for the
      // underlying links instead.
      const skipAggregate = opts.aggregateLinks === 'underlying' && link._isAggregate;
      if (skipAggregate) return;

      if (link.id1 === link.id2) {
        if (!selfLinks[link.id1]) selfLinks[link.id1] = [];
        selfLinks[link.id1].push(link.id);
      } else {
        addAdjacency(cache.adjacency, edgeOrder, link.id1, link.id2, link.id);
      }
    });

    const links = getLinks();
    for (let at = 0; at < edgeOrder.length; at++) {
      const link = links[edgeOrder[at]];
      pushEdge(cache, link, cache.adjacency[link.id1][link.id2]);
    }

    if (Object.keys(selfLinks).length > 0) {
      const withSelf = cache.connections.slice();
      forEachValue(selfLinks, linkIds => withSelf.push(linkIds));
      cache.selfConnections = withSelf;
    } else {
      // No self-links, so the two views are the same array.
      cache.selfConnections = cache.connections;
    }

    cache.selfAdjacency = selfLinks;
    return cache;
  }

  /**
   * Cache for one option combination, built on first use.
   *
   * The key covers only the three options that change the graph's shape;
   * anything else does not affect the cache.
   */
  function getCache(opts) {
    const settings = applyDefaults(opts, {
      all: false,
      combos: 'toplevel',
      aggregateLinks: 'underlying',
    });
    const key = `${settings.all ? 'all' : 'visible'}-${settings.combos}-${settings.aggregateLinks}`;

    if (!cachesByKey) cachesByKey = {};
    if (!cachesByKey[key]) cachesByKey[key] = buildCache(settings);
    return cachesByKey[key];
  }

  return { getCache, clearCache };
}

/**
 * The model adapter the analysis functions are given.
 *
 * @param {object} nodes id -> node
 * @param {object} links id -> link
 * @param {object} events public event bus, for progress reporting
 * @param {object} handlers handler registry, for progress reporting
 */
export function createAnalysisModel(nodes, links, events, handlers) {
  let nodeMap = nodes;
  let linkMap = links;

  /**
   * RECONSTRUCTED (see GAPS.md §3). The artifact returned `getLinks: f,
   * getNodes: h` with no local `f` or `h` declared, so both resolved to
   * module-level bindings from an unrelated part of the bundle — `f` is a
   * boolean suppression flag and `h` is the event-name tokeniser. So
   * `getLinks()` returned `false` and `getNodes()` returned a function.
   *
   * Worse, that same `f` was passed to `createAnalysisCache` as its `getLinks`
   * accessor, where it is invoked — `false()` throws. The cache could never be
   * built, so nothing in the analysis API worked.
   *
   * The collections are the adapter's own `nodeMap`/`linkMap`, which is what
   * every `getNodes()[id]` / `getLinks()[id]` call site expects.
   */
  function getLinks() {
    return linkMap;
  }

  function getNodes() {
    return nodeMap;
  }

  const cache = createAnalysisCache(eachLink, eachNode, getLinks);
  const clearCache = cache.clearCache;
  const getCache = cache.getCache;

  /**
   * Iterates a collection, applying the visibility and combo filters.
   *
   * Each clause skips an item unless the corresponding option permits it:
   * hidden items need `all`, children need a non-toplevel `combos`, combos
   * themselves need `combos !== 'underlying'`, and aggregate links depend on
   * `aggregateLinks`.
   */
  function eachVisible(collection, opts, visit) {
    const includeHidden = opts.all;
    const includeChildren = opts.combos !== 'toplevel';
    const includeCombos = opts.combos !== 'underlying';
    const wantsAggregates = opts.aggregateLinks === 'toplevel';
    const wantsUnderlying = opts.aggregateLinks !== 'toplevel';

    forEachValue(collection, item => {
      if (!includeHidden && item.hi) return;
      if (!includeChildren && item.parentId) return;
      if (!includeCombos && item._combo) return;
      if (!wantsAggregates && item._isAggregate) return;
      if (!wantsUnderlying && item._parentAggregate) return;
      visit(item);
    });
  }

  function eachLink(opts, visit) {
    eachVisible(linkMap, opts, visit);
  }

  function eachNode(opts, visit) {
    eachVisible(nodeMap, opts, visit);
  }

  /**
   * Replaces the node and link collections.
   *
   * CORRUPTION FIXED: the artifact ended this with `r(t, [])`, calling the link
   * map as a function. The cache must be invalidated when the collections change,
   * and `clearCache` is the only thing that fits — swapping the data without
   * clearing would leave every measure reading a stale graph.
   */
  function privateSetProperties(nextNodes, nextLinks) {
    nodeMap = nextNodes;
    linkMap = nextLinks;
    clearCache();
  }

  /**
   * Visits every node, yielding to the event loop periodically and reporting
   * progress, so a large graph does not block.
   *
   * CORRUPTION FIXED: the time-based yield compared `h - g` where `g` was the
   * enclosing `privateSetProperties` function rather than a timestamp, making the
   * comparison `NaN > 700` and therefore always false. Only the count-based check
   * ever fired, so a graph of fewer than 500 nodes never yielded however long each
   * node took. A real timestamp is used here.
   *
   * @param {string} task name reported in the progress event
   */
  function asyncEachNode(opts, task, perNode, onComplete) {
    const queue = [];
    eachNode(opts, node => queue.push(node));

    const total = queue.length;
    let at = -1;
    let sinceYield = 0;
    let lastYieldAt = Date.now();

    function reportProgress(fraction) {
      if (!handlers) return;
      events.fire('progress', { task, progress: fraction });
      handlers.trigger('progress', task, fraction);
    }

    /** True when enough work has been done to warrant yielding. */
    function shouldYield() {
      const now = Date.now();
      if (sinceYield++ > NODES_PER_SLICE || now - lastYieldAt > MS_PER_SLICE) {
        sinceYield = 0;
        lastYieldAt = Date.now();
        return true;
      }
      return false;
    }

    function step() {
      at++;
      if (at >= total) {
        reportProgress(1);
        onComplete();
        return;
      }
      perNode(queue[at], advance);
    }

    function advance() {
      if (shouldYield()) {
        reportProgress(at / total);
        delay(step, 0);
      } else {
        step();
      }
    }

    reportProgress(0);
    advance();
  }

  /** Link ids directly connecting two nodes, or the self-links when they match. */
  function findAdjacency(opts, from, to) {
    const built = getCache(opts);
    if (from === to) return built.selfAdjacency[from];
    const adjacency = built.adjacency;
    return adjacency[from] && adjacency[from][to];
  }

  /** The link-id groups, including self-links when `opts.self` is set. */
  function connections(opts) {
    const built = getCache(opts);
    return opts.self ? built.selfConnections : built.connections;
  }

  return {
    asyncEachNode,
    clearCache,
    connections,
    eachLink,
    eachNode,
    findAdjacency,
    getCache,
    getLinks,
    getNodes,
    privateSetProperties,
  };
}
