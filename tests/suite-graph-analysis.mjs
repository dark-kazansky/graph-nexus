/**
 * Persisted suite for the graph-analysis stack:
 *   graphAnalysis.js, betweenness.js, eigenCentrality.js, shortestPath.js, shortestPaths.js,
 *   neighbours.js, clusters.js, dbscan.js, analysisCache.js, standaloneAnalysis.js,
 *   nodeGrouping.js, groupTree.js, linkedList.js
 *
 * These thirteen modules are the whole analysis half of the reconstruction, and between them they
 * carry nine repaired corruptions. What makes them worth one suite rather than thirteen is that the
 * repairs are *serial*: `analysisCache.js` reconstructs `getNodes`/`getLinks` (the artifact's
 * resolved to unrelated module bindings, so `getLinks()` returned `false` and the cache could never
 * build), and every measure above it reads the graph through those two accessors. So the only way to
 * pin any centrality result at all is to pin them together, on a real model, against graphs whose
 * answers are known independently of the code:
 *
 *   - a 4-node path: betweenness peaks on the two middle nodes, endpoints score zero
 *   - a 3-leaf star: the centre carries every path and the leaves carry none
 *   - a weighted triangle where the cheap two-hop route beats the expensive direct link
 *   - two triangles joined by a bridge: community detection must cut the bridge
 *   - two well-separated point squares: dbscan must find exactly two clusters
 *
 * Everything asserted below was probed from this port and transcribed; no expectation is arithmetic
 * done in-head. Where a number is stochastic (`eigenCentrality` seeds from unseeded `Math.random`)
 * the assertion is on an *ordering* or a tolerance, never an exact value — see that section.
 *
 * The model is the REAL `createAnalysisModel`; only `handlers` is passed as `null`, which the
 * progress reporter explicitly tolerates. Two modules are covered partially and say why at the site:
 * `nodeGrouping.js` (needs the layout's `sizes`/arranger, stubbed to a fixed box) and the
 * `separations()` widest-path branch of `dbscan.js`.
 *
 * Run: node tests/suite-graph-analysis.mjs
 */
import assert from 'node:assert';

import { createGraphAnalysis, createNullGraphAnalysis } from '../src/graphAnalysis.js';
import { createAnalysisCache, createAnalysisModel } from '../src/analysisCache.js';
import { betweenness } from '../src/betweenness.js';
import { eigenCentrality } from '../src/eigenCentrality.js';
import { closeness, dijkstra, distances } from '../src/shortestPath.js';
import { shortestPaths } from '../src/shortestPaths.js';
import { linkIdsBetween, markLinks, neighbourLinks, neighbours } from '../src/neighbours.js';
import { clusters, weightedDegrees } from '../src/clusters.js';
import { Dbscan, dbscan } from '../src/dbscan.js';
import { createStandaloneAnalysis } from '../src/standaloneAnalysis.js';
import { arrangeGroupMembers, createGroupNode } from '../src/nodeGrouping.js';
import { createGroup, createGroupTree } from '../src/groupTree.js';
import { createLinkedList } from '../src/linkedList.js';

import { components } from '../src/analysisGraph.js';
import { createEventBus } from '../src/events.js';
import { createGridArranger } from '../src/gridArranger.js';
import { ConstantPropertyMap } from '../src/vertexArrays.js';
import { tensorFrom } from '../src/tensor.js';

/**
 * A real analysis model over plain data. Node positions are irrelevant to every measure here except
 * the cache's `vertices`, so they are spaced along x purely to be distinguishable.
 */
const modelOf = (nodeIds, linkDefs) => createAnalysisModel(
  Object.fromEntries(nodeIds.map((id, at) => [id, { id, x: at * 10, y: 0 }])),
  Object.fromEntries(linkDefs.map(link => [link.id, { ...link }])),
  createEventBus(),
  // `null` handlers: `asyncEachNode`'s reporter returns early, so no progress bus is needed.
  null,
);

/** `betweenness`/`closeness` are callback-driven; both call back synchronously on small graphs. */
const collect = (run) => {
  let captured;
  run(scores => { captured = scores; });
  assert.notStrictEqual(captured, undefined, 'the measure called back synchronously');
  return captured;
};

/** Promise-returning assertions from the `graphAnalysis` blocks, drained at the end of the file. */
const asyncChecks = [];

/** Coordinate tensors in the shape `delaunay.js` requires (a plain array map is not enough). */
const coords = values => tensorFrom(Float64Array.from(values), [values.length], 'f64');

/** Sorted community memberships, since `clusters` returns communities in bookkeeping order. */
const normalisedClusters = found => found.map(ids => [...ids].sort()).sort(
  (left, right) => (left[0] < right[0] ? -1 : 1));

/** The three fixtures whose answers are known from the graph, not from the code. */
const pathGraph = () => modelOf(['a', 'b', 'c', 'd'], [
  { id: 'ab', id1: 'a', id2: 'b' },
  { id: 'bc', id1: 'b', id2: 'c' },
  { id: 'cd', id1: 'c', id2: 'd' },
]);
const starGraph = () => modelOf(['hub', 'l1', 'l2', 'l3'], [
  { id: 'e1', id1: 'hub', id2: 'l1' },
  { id: 'e2', id1: 'hub', id2: 'l2' },
  { id: 'e3', id1: 'hub', id2: 'l3' },
]);
const bridgedTriangles = () => modelOf(['a1', 'a2', 'a3', 'b1', 'b2', 'b3'], [
  { id: 'a12', id1: 'a1', id2: 'a2' }, { id: 'a13', id1: 'a1', id2: 'a3' },
  { id: 'a23', id1: 'a2', id2: 'a3' },
  { id: 'b12', id1: 'b1', id2: 'b2' }, { id: 'b13', id1: 'b1', id2: 'b3' },
  { id: 'b23', id1: 'b2', id2: 'b3' },
  { id: 'bridge', id1: 'a1', id2: 'b1' },
]);

// --- analysisCache: the reconstructed accessors, and the memoisation key ---------------------------
{
  const nodes = { a: { id: 'a', x: 1, y: 2 }, b: { id: 'b', x: 3, y: 4 } };
  const links = { ab: { id: 'ab', id1: 'a', id2: 'b' } };
  const model = createAnalysisModel(nodes, links, createEventBus(), null);

  // THE RECONSTRUCTION. In the artifact these two resolved to unrelated module bindings — a boolean
  // and a tokeniser function — and the boolean was also handed to the cache as its `getLinks`
  // accessor, where it is *called*. `false()` throws, so the cache could never be built and nothing
  // downstream in this file could run. Identity, not just shape, is what the call sites need.
  assert.strictEqual(model.getNodes(), nodes);
  assert.strictEqual(model.getLinks(), links);

  const cache = model.getCache({});
  // Vertices carry position only; adjacency is symmetric and *shares* one array per pair, which is
  // why pushing a link once makes it visible from both ends.
  assert.deepStrictEqual(cache.vertices, { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } });
  assert.strictEqual(cache.adjacency.a.b, cache.adjacency.b.a, 'both directions are one array');
  assert.deepStrictEqual(cache.adjacency.a.b, ['ab']);
  // One `edges` entry per connected *pair*, carrying every link that realises it.
  assert.deepStrictEqual(cache.edges, [{ id: 'ab', id1: 'a', id2: 'b', ids: ['ab'] }]);
  assert.deepStrictEqual(cache.connections, [['ab']]);
  // With no self-links the two connection views are literally the same array, not a copy.
  assert.strictEqual(cache.selfConnections, cache.connections);
  assert.deepStrictEqual(cache.selfAdjacency, {});
}
{
  // Memoisation is per option *combination*, and `clearCache` is the only invalidation.
  let builds = 0;
  const links = { ab: { id: 'ab', id1: 'a', id2: 'b' } };
  const nodes = { a: { id: 'a' }, b: { id: 'b' } };
  const cache = createAnalysisCache(
    (opts, visit) => { builds++; Object.values(links).forEach(visit); },
    (opts, visit) => Object.values(nodes).forEach(visit),
    () => links,
  );

  const first = cache.getCache({});
  assert.strictEqual(cache.getCache({}), first, 'a cache hit returns the same object');
  assert.strictEqual(builds, 1, 'and does not rebuild');

  // `all` is part of the key, so flipping it is a miss even though this fixture hides nothing.
  assert.notStrictEqual(cache.getCache({ all: true }), first);
  assert.strictEqual(builds, 2);
  // Options outside the key do not partition the cache: the graph's shape cannot depend on them.
  assert.strictEqual(cache.getCache({ direction: 'from' }), first);
  assert.strictEqual(builds, 2);

  cache.clearCache();
  const rebuilt = cache.getCache({});
  assert.notStrictEqual(rebuilt, first, 'invalidation is real, not a no-op');
  assert.strictEqual(builds, 3);
}
{
  // `privateSetProperties` swaps the collections AND clears the cache. The artifact ended it by
  // calling the link map as a function; without the clear every measure would read a stale graph,
  // which is silent rather than loud, so it is pinned from both sides.
  const model = createAnalysisModel({ a: { id: 'a' } }, {}, createEventBus(), null);
  const stale = model.getCache({});
  model.privateSetProperties({ z: { id: 'z' } }, {});
  assert.deepStrictEqual(Object.keys(model.getNodes()), ['z']);
  assert.notStrictEqual(model.getCache({}), stale, 'the swap invalidated the cache');
  assert.deepStrictEqual(Object.keys(model.getCache({}).vertices), ['z']);
}
{
  // `eachVisible`'s filters: hidden items need `all`, children need a non-toplevel `combos`.
  const model = createAnalysisModel({
    a: { id: 'a' }, hidden: { id: 'hidden', hi: true }, child: { id: 'child', parentId: 'a' },
  }, {}, createEventBus(), null);

  const visible = [];
  model.eachNode({ all: false, combos: 'toplevel' }, node => visible.push(node.id));
  assert.deepStrictEqual(visible, ['a'], 'hidden and child nodes are both excluded by default');

  const everything = [];
  model.eachNode({ all: true, combos: 'all' }, node => everything.push(node.id));
  assert.deepStrictEqual(everything, ['a', 'hidden', 'child']);
}
{
  // `findAdjacency` answers with self-links when both ids match, and `connections` gates the
  // self-link view on `opts.self` — which is why most measures never see a loop at all.
  const model = modelOf(['a', 'b'], [
    { id: 'aa', id1: 'a', id2: 'a' },
    { id: 'ab', id1: 'a', id2: 'b' },
  ]);
  assert.deepStrictEqual(model.findAdjacency({}, 'a', 'a'), ['aa']);
  assert.deepStrictEqual(model.findAdjacency({}, 'a', 'b'), ['ab']);
  assert.strictEqual(model.findAdjacency({}, 'b', 'b'), undefined, 'no loop, no entry');
  assert.deepStrictEqual(model.connections({}), [['ab']], 'loops are held apart');
  assert.deepStrictEqual(model.connections({ self: true }), [['ab'], ['aa']]);
  // The self-link is absent from ordinary adjacency, so it cannot be traversed as an edge.
  assert.strictEqual(model.getCache({}).adjacency.a.a, undefined);
}
{
  // `asyncEachNode` reports progress at 0 and 1 through both the bus and the handler registry, and
  // completes synchronously when nothing forces a yield.
  const bus = createEventBus();
  const fired = [];
  const handlers = { trigger: (...args) => fired.push(args) };
  const model = createAnalysisModel({ a: { id: 'a' }, b: { id: 'b' } }, {}, bus, handlers);

  const seen = [];
  let finished = false;
  model.asyncEachNode({}, 'label', (node, done) => { seen.push(node.id); done(); },
    () => { finished = true; });

  assert.strictEqual(finished, true, 'small graphs never yield, so this is synchronous');
  assert.deepStrictEqual(seen, ['a', 'b']);
  assert.deepStrictEqual(fired, [['progress', 'label', 0], ['progress', 'label', 1]]);
}

// --- shortestPath: dijkstra, distances, closeness --------------------------------------------------
{
  const model = pathGraph();
  const result = dijkstra(model, 'a', { all: false, combos: 'toplevel', direction: 'any' });

  // Hop counts along the path, and one predecessor entry per node carrying the link that reaches it.
  assert.deepStrictEqual(result.distance, { a: 0, b: 1, c: 2, d: 3 });
  assert.strictEqual(result.previous.a, undefined, 'the source has no route in');
  assert.deepStrictEqual(result.previous.d, [{ id: 'c', links: ['cd'] }]);

  // THE REPAIR in `dijkstra`: the artifact's main loop called the queue array as a function and
  // seeded the index from itself, so it threw on the first iteration. `distances` and
  // `shortestPaths` could never have returned anything.
  assert.deepStrictEqual(distances(model, 'a', {}), { a: 0, b: 1, c: 2, d: 3 });
}
{
  // `previous` records EVERY equally-short route, which is what makes the `items` union meaningful.
  const diamond = modelOf(['s', 'x', 'y', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'xt', id1: 'x', id2: 't' }, { id: 'yt', id1: 'y', id2: 't' },
  ]);
  const result = dijkstra(diamond, 's', { all: false, combos: 'toplevel', direction: 'any' });
  assert.strictEqual(result.previous.t.length, 2, 'both two-hop routes into t are kept');
  assert.deepStrictEqual(result.previous.t.map(entry => entry.id).sort(), ['x', 'y']);
}
{
  // Unreachable nodes are omitted from `distances` rather than reported as Infinity, and asking
  // about an absent id is an error rather than an empty answer.
  const disconnected = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'cd', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(distances(disconnected, 'a', {}), { a: 0, b: 1 });
  assert.throws(() => distances(disconnected, 'nope', {}),
    /distances error: id\(s\) must be present in the graph/);
  // A lone node reaches only itself, at zero.
  assert.deepStrictEqual(distances(modelOf(['solo'], []), 'solo', {}), { solo: 0 });
}
{
  // Weights come from `opts.value` off the link's `d` bag. The cheap two-hop route must beat the
  // expensive direct link, and the unweighted answer must differ — otherwise the weight is inert.
  const weighted = modelOf(['a', 'b', 'c'], [
    { id: 'ac', id1: 'a', id2: 'c', d: { cost: 10 } },
    { id: 'ab', id1: 'a', id2: 'b', d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { cost: 2 } },
  ]);
  assert.deepStrictEqual(distances(weighted, 'a', { value: 'cost' }), { a: 0, b: 1, c: 3 });
  assert.deepStrictEqual(distances(weighted, 'a', {}), { a: 0, b: 1, c: 1 });
}
{
  // Parallel links: `cheapestLinksBetween` takes the minimum, so the pair costs 2 not 5.
  const parallel = modelOf(['a', 'b'], [
    { id: 'p1', id1: 'a', id2: 'b', d: { cost: 5 } },
    { id: 'p2', id1: 'a', id2: 'b', d: { cost: 2 } },
  ]);
  assert.deepStrictEqual(distances(parallel, 'a', { value: 'cost' }), { a: 0, b: 2 });
}
{
  // Direction follows arrowheads. `from` walks them outward, `to` inward, and the wrong way round
  // leaves everything unreachable — the sharpest available check that direction is not ignored.
  const chain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a2: true },
  ]);
  assert.deepStrictEqual(distances(chain, 'a', { direction: 'from' }), { a: 0, b: 1, c: 2 });
  assert.deepStrictEqual(distances(chain, 'c', { direction: 'from' }), { c: 0 });
  assert.deepStrictEqual(distances(chain, 'c', { direction: 'to' }), { a: 2, b: 1, c: 0 });
}
{
  // Closeness on a star: the centre is one hop from everything (1/3), a leaf is 1+2+2 = 1/5.
  const star = collect(done => closeness(starGraph(), { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(star, { hub: 1 / 3, l1: 0.2, l2: 0.2, l3: 0.2 });
  assert.ok(star.hub > star.l1, 'the centre dominates, which is the point of the measure');

  // On a path the two middle nodes tie above the two ends, symmetrically.
  const path = collect(done => closeness(pathGraph(), { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(path, { a: 1 / 6, b: 0.25, c: 0.25, d: 1 / 6 });
}
{
  // `component` normalisation (the default) scales by reachable count minus one, so the path's
  // scores all triple. `chart` uses a squared reachable count over the whole graph instead.
  const path = collect(done => closeness(pathGraph(), {}, done));
  assert.deepStrictEqual(path, { a: 0.5, b: 0.75, c: 0.75, d: 0.5 });
}
{
  // Mode selection. `auto` on a disconnected graph picks `disconnected`, which sums reciprocals so
  // an unreachable node contributes nothing instead of poisoning the total with Infinity.
  const disconnected = modelOf(['a', 'b', 'c'], [{ id: 'ab', id1: 'a', id2: 'b' }]);
  const auto = collect(done => closeness(disconnected, { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(auto, { a: 1, b: 1, c: 0 }, 'no Infinity leaked into the totals');
  // Both explicit modes agree here, because the isolated node's only finite distance is to itself.
  assert.deepStrictEqual(
    collect(done => closeness(disconnected, { mode: 'connected', normalization: 'unnormalized' }, done)),
    { a: 1, b: 1, c: 0 });
  assert.deepStrictEqual(
    collect(done => closeness(disconnected, { mode: 'disconnected', normalization: 'unnormalized' }, done)),
    { a: 1, b: 1, c: 0 });
  assert.deepStrictEqual(collect(done => closeness(disconnected, { normalization: 'chart' }, done)),
    { a: 0.5, b: 0.5, c: 0 });

  // THE REPAIR behind `detectMode`: the component's link list was a substituted string literal, so
  // reading `.links.length` threw. Reached only on a *directed* query over one component, which is
  // exactly this call — it returns rather than throwing.
  const directed = modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b', a2: true }]);
  const scores = collect(done => closeness(directed, { direction: 'from', normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(scores, { a: 1, b: 0 }, 'one directed link makes b a dead end');

  assert.throws(() => closeness(disconnected, { mode: 'nonsense' }, () => {}),
    /Option mode property should be either 'connected', 'disconnected' or 'auto'/);
  assert.throws(() => closeness(disconnected, { normalization: 'nonsense' }, () => {}), TypeError);
}
{
  // Degenerate inputs. Both return an empty or single-entry map rather than throwing.
  assert.deepStrictEqual(collect(done => closeness(modelOf([], []), {}, done)), {});
  assert.deepStrictEqual(collect(done => closeness(modelOf(['solo'], []), {}, done)), { solo: 0 });
}

// --- shortestPaths: one route plus the union of all of them ---------------------------------------
{
  const result = shortestPaths(pathGraph(), 'a', 'd', {});
  assert.strictEqual(result.distance, 3);
  assert.deepStrictEqual(result.one, ['a', 'b', 'c', 'd'], 'node ids, source first');
  // `onePath` interleaves the link ids, so it is walkable rather than just orderable.
  assert.deepStrictEqual(result.onePath, ['a', 'ab', 'b', 'bc', 'c', 'cd', 'd']);
  assert.deepStrictEqual([...result.items].sort(), ['a', 'ab', 'b', 'bc', 'c', 'cd', 'd']);
}
{
  // THE REPAIR: the artifact skipped `resolveTraversalOptions`, so `direction` stayed undefined, no
  // link was followable, every weight came back NaN, and this returned Infinity for *every* pair.
  // A finite distance on any graph at all is the pin.
  const diamond = modelOf(['s', 'x', 'y', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'xt', id1: 'x', id2: 't' }, { id: 'yt', id1: 'y', id2: 't' },
  ]);
  const result = shortestPaths(diamond, 's', 't', {});
  assert.strictEqual(result.distance, 2);
  assert.strictEqual(result.one.length, 3, '`one` is a single route through one side');
  // `items` is the whole shortest-path subgraph: both branches, every node and link.
  assert.deepStrictEqual([...result.items].sort(), ['s', 'sx', 'sy', 't', 'x', 'xt', 'y', 'yt']);
}
{
  // Weighted: the route follows cost, not hops, and picks the cheapest of parallel links.
  const weighted = modelOf(['a', 'b', 'c'], [
    { id: 'ac', id1: 'a', id2: 'c', d: { cost: 10 } },
    { id: 'ab', id1: 'a', id2: 'b', d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { cost: 2 } },
  ]);
  assert.deepStrictEqual(shortestPaths(weighted, 'a', 'c', { value: 'cost' }).one, ['a', 'b', 'c']);
  assert.deepStrictEqual(shortestPaths(weighted, 'a', 'c', {}).one, ['a', 'c'], 'unweighted: one hop');
}
{
  // Unreachable, self, and error cases.
  const split = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'cd', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(shortestPaths(split, 'a', 'c', {}),
    { onePath: [], one: [], items: [], distance: Infinity });

  // A node to itself: distance 0, and the node is its own single-element path.
  const solo = modelOf(['solo'], []);
  assert.deepStrictEqual(shortestPaths(solo, 'solo', 'solo', {}),
    { onePath: ['solo'], one: ['solo'], items: ['solo'], distance: 0 });

  assert.throws(() => shortestPaths(split, 'a', 5, {}), /ids must be strings/);
  assert.throws(() => shortestPaths(split, 'a', 'nope', {}), /must be present in the graph/);
  assert.throws(() => shortestPaths(split, 'a', 'b', { direction: 'sideways' }),
    /opts direction property should be either 'from', 'to' or 'any'/);
}

// --- betweenness: known-answer centrality ---------------------------------------------------------
{
  // A 4-node path. Unnormalised, `b` and `c` each lie on two shortest paths and the ends on none —
  // the textbook result, and the reason this fixture is here rather than something larger.
  const scores = collect(done => betweenness(pathGraph(), { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(scores, { a: 0, b: 2, c: 2, d: 0 });
  assert.ok(scores.b > scores.a && scores.c > scores.d, 'betweenness peaks in the middle');
}
{
  // A 3-leaf star. The centre carries all three leaf-to-leaf paths; leaves carry nothing.
  const scores = collect(done => betweenness(starGraph(), { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(scores, { hub: 3, l1: 0, l2: 0, l3: 0 });
}
{
  // `endpoints` additionally credits each path's two ends, so every node gains and the ordering is
  // preserved rather than flattened.
  const scores = collect(done => betweenness(pathGraph(),
    { normalization: 'unnormalized', endpoints: true }, done));
  assert.deepStrictEqual(scores, { a: 3, b: 5, c: 5, d: 3 });
}
{
  // Normalisation. `component` divides by (size-1)(size-2) per component; `chart` uses the whole
  // graph. On one 4-node component they coincide: 1/6 each.
  //
  // Note the raw accumulated score is 4, not the 2 reported unnormalised: only the `unnormalized`
  // branch halves an undirected graph's double-counting. So a normalised score is twice what
  // dividing the unnormalised one would give. Faithful to the artifact, and worth knowing before
  // comparing these numbers against a textbook.
  assert.deepStrictEqual(collect(done => betweenness(pathGraph(), {}, done)),
    { a: 0, b: 4 / 6, c: 4 / 6, d: 0 });
  assert.deepStrictEqual(collect(done => betweenness(pathGraph(), { normalization: 'chart' }, done)),
    { a: 0, b: 4 / 6, c: 4 / 6, d: 0 });
  assert.throws(() => betweenness(pathGraph(), { normalization: 'nonsense' }, () => {}), TypeError);
}
{
  // The dijkstra sweep, selected by a weight or by `directed`. Weighted, `b` becomes the only route
  // between `a` and `c` because the direct link costs more than going round — and unweighted it is
  // not on any shortest path at all, so the two answers must differ.
  const weighted = modelOf(['a', 'b', 'c'], [
    { id: 'ac', id1: 'a', id2: 'c', d: { cost: 10 } },
    { id: 'ab', id1: 'a', id2: 'b', d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { cost: 2 } },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(weighted, { value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 0, b: 1, c: 0 });
  assert.deepStrictEqual(
    collect(done => betweenness(weighted, { normalization: 'unnormalized' }, done)),
    { a: 0, b: 0, c: 0 });
}
{
  // ORDER OF SETTLEMENT. Brandes' backward sweep is only correct if the forward sweep settles nodes
  // in non-decreasing distance, because the dependency of a node must be complete before its
  // predecessors are credited. The three-node weighted fixture above cannot show that: every node
  // is settled before any relaxation can shorten it, so the frontier is never re-ordered and
  // `takeClosest` could pop, shift or pick at random with the same result.
  //
  // This graph forces the re-ordering. `s -> a` costs 10 but `s -> b -> a` costs 2, so `a` enters
  // the frontier at distance 10 alongside `b` at distance 1. Only by taking the CLOSEST does `b`
  // settle first and shorten `a` before `a` is expanded; take the farthest and `a` is settled at 10,
  // re-entered at 2, and appears in the settle order twice, double-crediting the backward sweep.
  const reordering = modelOf(['s', 'a', 'b', 't'], [
    { id: 'sa', id1: 's', id2: 'a', d: { cost: 10 } },
    { id: 'sb', id1: 's', id2: 'b', d: { cost: 1 } },
    { id: 'ba', id1: 'b', id2: 'a', d: { cost: 1 } },
    { id: 'at', id1: 'a', id2: 't', d: { cost: 1 } },
  ]);
  // The cheap route makes the graph behave as the path s-b-a-t: `b` is between {s} and {a,t}, `a` is
  // between {s,b} and {t}. The expensive direct `s-a` link is on no shortest path at all.
  assert.deepStrictEqual(
    collect(done => betweenness(reordering, { value: 'cost', normalization: 'unnormalized' }, done)),
    { s: 0, a: 2, b: 2, t: 0 });
  // Cross-checked against the distances the same relaxation must produce, so a wrong settle order is
  // caught on the forward sweep too and not only through the accumulated scores.
  assert.deepStrictEqual(distances(reordering, 's', { value: 'cost' }), { s: 0, b: 1, a: 2, t: 3 });
}
{
  // A MISSING WEIGHT is not a missing edge. `linkWeight` yields NaN when `opts.value` names a field
  // the link has no `d` bag for, and `costBetween` then falls back to 1 on an undirected graph
  // (Infinity on a directed one) rather than treating the pair as unreachable. That fallback is the
  // only place the constant 1 appears, and no other fixture reaches it: every weighted graph above
  // gives every link a weight.
  //
  // Costs are chosen so the fallback's exact VALUE decides the answer. Via `b` the route costs
  // 1 + (fallback) = 2, against 1.5 direct, so `b` is on no shortest path. Were the fallback 0 the
  // two-hop route would win at 1 and `b` would carry the only path between `a` and `c`.
  const partiallyWeighted = modelOf(['a', 'b', 'c'], [
    { id: 'ac', id1: 'a', id2: 'c', d: { cost: 1.5 } },
    { id: 'ab', id1: 'a', id2: 'b', d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c' },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(partiallyWeighted,
      { value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 0, b: 0, c: 0 });
  assert.deepStrictEqual(distances(partiallyWeighted, 'a', { value: 'cost' }),
    { a: 0, b: 1, c: 1.5 }, 'the direct link wins at 1.5 against 1 + the fallback 1');
  // RECORDED AS FOUND, because it is a genuine divergence between two modules that both claim to
  // measure shortest paths. `shortestPath.js`'s dijkstra has no such fallback: a NaN weight makes the
  // link unfollowable outright, so from `b` it reaches `c` the long way round at 1 + 1.5 = 2.5 rather
  // than across the unweighted link at 1. `betweenness.js` therefore works on a slightly denser graph
  // than `distances` does on identical input, and only `betweenness` is asserted above.
  assert.deepStrictEqual(distances(partiallyWeighted, 'b', { value: 'cost' }),
    { b: 0, a: 1, c: 2.5 });
}
{
  // Directed: `a -> b -> c` gives `b` one path, and unlike the undirected case there is no halving,
  // since each path is only counted from one end.
  const chain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a2: true },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(chain, { directed: true, normalization: 'unnormalized' }, done)),
    { a: 0, b: 1, c: 0 });
}
{
  // DIRECTED *AND* WEIGHTED, which is the only combination in which `costBetween`'s argument order is
  // observable. On an undirected graph the cost of a pair is the same read either way, and on the
  // unweighted directed chain above every cost collapses to Infinity if the arguments are swapped —
  // and Infinity still satisfies the `distances[neighbour] === viaCurrent` branch, so the shortest-path
  // DAG is rebuilt identically and the scores do not move. Here a finite direct link competes with a
  // finite two-hop route, so losing the weights changes the answer.
  const directedWeighted = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true, d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', a2: true, d: { cost: 1 } },
    { id: 'ac', id1: 'a', id2: 'c', a2: true, d: { cost: 1 } },
  ]);
  // The direct `a -> c` link costs 1 against 2 through `b`, so `b` is on no shortest path at all —
  // which is what makes the score zero informative rather than vacuous.
  assert.deepStrictEqual(
    collect(done => betweenness(directedWeighted,
      { directed: true, value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 0, b: 0, c: 0 });
  // Raise the direct link's cost above the detour and `b` becomes the only route, same topology.
  const detour = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true, d: { cost: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', a2: true, d: { cost: 1 } },
    { id: 'ac', id1: 'a', id2: 'c', a2: true, d: { cost: 5 } },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(detour,
      { directed: true, value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 0, b: 1, c: 0 });
  // DIRECTED *ENDPOINTS*. The plain score is invariant under reversing every arrow — the sum runs over
  // ordered pairs, so swapping the direction of the whole graph just relabels which pair contributes.
  // `endpoints` is not invariant, because `scores[source] += settled.length - 1` counts how many nodes
  // the source REACHED, and out-reachability is not in-reachability. This is the only assertion in the
  // file that can see the difference between a digraph and its reverse.
  assert.deepStrictEqual(
    collect(done => betweenness(detour,
      { directed: true, value: 'cost', endpoints: true, normalization: 'unnormalized' }, done)),
    { a: 2, b: 3, c: 2 },
    '`a` reaches two nodes and is an endpoint of none; `c` reaches nothing but is an endpoint twice');
}
{
  // TIED SHORTEST PATHS. Every betweenness fixture above has a unique shortest path between each
  // pair, so `pathCounts` never rises above 1 and the whole share-of-the-path-count arithmetic —
  // `pathCounts[neighbour] += pathCounts[current]` and `(1 + dependency) / pathCounts` — is
  // indistinguishable from a plain assignment. A diamond gives `t` two equally short routes, so each
  // interior node carries exactly half of the s-to-t path.
  const diamond = modelOf(['s', 'x', 'y', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'xt', id1: 'x', id2: 't' }, { id: 'yt', id1: 'y', id2: 't' },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(diamond, { normalization: 'unnormalized' }, done)),
    { s: 0.5, x: 0.5, y: 0.5, t: 0.5 },
    'two tied routes split the credit, so every score is fractional — a diamond is a 4-cycle, so all '
    + 'four nodes are symmetric and `s` sits on the tied x-to-y routes exactly as `t` does');
  // Widen it to three parallel middles: each now carries a third, so the denominator is genuinely the
  // path count and not a hard-coded 2.
  const wide = modelOf(['s', 'x', 'y', 'z', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'sz', id1: 's', id2: 'z' },
    { id: 'xt', id1: 'x', id2: 't' }, { id: 'yt', id1: 'y', id2: 't' },
    { id: 'zt', id1: 'z', id2: 't' },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(wide, { normalization: 'unnormalized' }, done)),
    { s: 1.5, x: 1 / 3, y: 1 / 3, z: 1 / 3, t: 0.5 * 3 },
    'and `s`/`t` each take half of each of the three x-y-z pairs, so 1.5 — three different '
    + 'denominators (3 and 2) in one answer, which a hard-coded share cannot reproduce');
}
{
  // `dependency[current] += pathCounts[current] * share` — the FACTOR, not just the share. Every
  // fixture above has predecessors whose own path count is 1, so multiplying by it is invisible. Here
  // the diamond's meeting point `m` is reached two ways, so `pathCounts[m]` is 2, and `m` is itself a
  // predecessor of the tail `t`. Dropping the factor halves `m`'s dependency.
  const diamondWithTail = modelOf(['s', 'x', 'y', 'm', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'xm', id1: 'x', id2: 'm' }, { id: 'ym', id1: 'y', id2: 'm' },
    { id: 'mt', id1: 'm', id2: 't' },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(diamondWithTail, { normalization: 'unnormalized' }, done)),
    { s: 0.5, x: 1, y: 1, m: 3.5, t: 0 },
    '`m` is a cut vertex for `t` and also splits the tied s-to-m routes, so its score is not an '
    + 'integer — the only fixture here where a predecessor carries a path count above 1');
  // The `endpoints` accumulator carries its own copy of the same arithmetic, so it needs the same
  // fixture: the two blocks are duplicated in the module and a mutant in one is not caught by the other.
  assert.deepStrictEqual(
    collect(done => betweenness(diamondWithTail,
      { endpoints: true, normalization: 'unnormalized' }, done)),
    { s: 4.5, x: 5, y: 5, m: 7.5, t: 4 });
}
{
  // `resolveTraversalOptions` IS CALLED, and it is not decorative: it validates `direction` and every
  // link weight before any sweep starts. Betweenness builds its own `traversal` object and never reads
  // `settings.direction`, so deleting the call changes no score on any valid input — these two throws
  // are the only observable consequence, and both were unasserted.
  const negative = modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b', d: { cost: -1 } }]);
  assert.throws(() => betweenness(negative, { value: 'cost' }, () => {}),
    /Link Weight must be Positive/, 'a negative weight is rejected up front, not silently traversed');
  assert.throws(() => betweenness(pathGraph(), { direction: 'sideways' }, () => {}),
    /opts direction property should be either 'from', 'to' or 'any'/);
}
{
  // TWO CACHES, ONE SWEEP. `adjacency` is read from the cache keyed by `settings`, while `costBetween`
  // reads the cache keyed by the narrower `traversal` object — which carries `all` but not
  // `aggregateLinks`. The two keys therefore coincide for every ordinary call, and only an aggregate
  // link can pull them apart. Recorded because it is faithful to the artifact and easy to "tidy" into
  // one cache.
  //
  // Here the aggregate link `ac` short-circuits the underlying path `a-b-c`. With
  // `aggregateLinks: 'toplevel'` the traversed graph is the single `a-c` link, so `b` is isolated and
  // on nothing; read the underlying cache instead and `b` would score 1.
  const aggregated = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', _parentAggregate: true },
    { id: 'bc', id1: 'b', id2: 'c', _parentAggregate: true },
    { id: 'ac', id1: 'a', id2: 'c', _isAggregate: true },
  ]);
  assert.deepStrictEqual(
    collect(done => betweenness(aggregated,
      { aggregateLinks: 'toplevel', normalization: 'unnormalized' }, done)),
    { a: 0, b: 0, c: 0 }, 'the aggregate link is the only edge, so nothing lies between anything');
  // The same graph read the default way is the path, which is what makes the above discriminating.
  assert.deepStrictEqual(
    collect(done => betweenness(aggregated, { normalization: 'unnormalized' }, done)),
    { a: 0, b: 1, c: 0 });
}
{
  // `combos` IS FORCED to 'toplevel', whatever the caller asked. Betweenness is only defined over the
  // top-level graph, and no other fixture here has a child node at all, so without this the override
  // could be deleted unnoticed. With `combos: 'all'` honoured, the child would appear in the score map
  // and in `nodeCount`; it must not.
  const nested = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
  ]);
  nested.getNodes().kid = { id: 'kid', parentId: 'a', x: 0, y: 0 };
  nested.clearCache();
  assert.deepStrictEqual(
    collect(done => betweenness(nested, { combos: 'all', normalization: 'unnormalized' }, done)),
    { a: 0, b: 1, c: 0 }, 'the child node is absent from the result entirely');
  // The model does see the child when asked directly, so the fixture is not vacuous.
  const seen = [];
  nested.eachNode({ combos: 'all' }, node => seen.push(node.id));
  assert.deepStrictEqual(seen.sort(), ['a', 'b', 'c', 'kid']);
}
{
  // Degenerate: empty graph, single node, and a self-loop-only graph. A loop is not an edge, so it
  // contributes nothing and cannot make a node "between" anything.
  assert.deepStrictEqual(collect(done => betweenness(modelOf([], []), {}, done)), {});
  assert.deepStrictEqual(collect(done => betweenness(modelOf(['solo'], []), {}, done)), { solo: 0 });
  const loop = modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]);
  assert.deepStrictEqual(collect(done => betweenness(loop, { normalization: 'unnormalized' }, done)),
    { a: 0 });
}
{
  // Disconnected: scores stay inside each component, and `component` normalisation leaves a 2-node
  // component untouched because (size-2) would be zero.
  const split = modelOf(['a', 'b', 'c', 'd', 'e'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
    { id: 'de', id1: 'd', id2: 'e' },
  ]);
  const scores = collect(done => betweenness(split, { normalization: 'unnormalized' }, done));
  assert.deepStrictEqual(scores, { a: 0, b: 1, c: 0, d: 0, e: 0 });

  // The claim about the 2-node component is now ASSERTED, not just stated. The `<= 2` guard is what
  // makes it hold: at size exactly 2 the factor would be `1 / ((2-1) * (2-2))` = Infinity, and
  // `0 * Infinity` is NaN, so relaxing the guard to `< 2` poisons `d` and `e` rather than leaving
  // them at zero. The comment above used to assert nothing at all.
  assert.deepStrictEqual(collect(done => betweenness(split, {}, done)),
    { a: 0, b: 2 / 2, c: 0, d: 0, e: 0 },
    'the 3-node component divides by (3-1)(3-2) = 2; the 2-node one is left alone at zero');
}
{
  // The same boundary for `chart`, which reads the WHOLE graph's node count rather than a component's.
  // A 2-node graph is the exact size at which the guard fires; one node fewer or more does not test it.
  const pair = modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b' }]);
  assert.deepStrictEqual(collect(done => betweenness(pair, { normalization: 'chart' }, done)),
    { a: 0, b: 0 }, 'exactly two nodes: no scaling, and no 1/0 leaking in as NaN');
  // Three nodes is the first size that does scale, so the guard is a boundary and not a disable.
  assert.deepStrictEqual(
    collect(done => betweenness(pathGraph(), { normalization: 'chart' }, done)).b, 4 / 6);
}

// --- eigenCentrality: stochastic, so ordering only -----------------------------------------------
{
  // NOTE the module's own warning: power iteration starts from unseeded `Math.random()`, so exact
  // scores vary run to run. Every assertion here is an ordering or a tolerance. That is a real
  // limitation of the module, not of the suite.
  const star = eigenCentrality(starGraph(), {});
  assert.deepStrictEqual(Object.keys(star).sort(), ['hub', 'l1', 'l2', 'l3']);
  assert.ok(star.hub > star.l1, 'the centre of a star dominates');
  // The three leaves are interchangeable by symmetry, so they converge to the same value.
  assert.ok(Math.abs(star.l1 - star.l2) < 1e-6 && Math.abs(star.l1 - star.l3) < 1e-6);
  // Scores are scaled by component size after L1 normalisation, so they sum to the node count.
  const total = Object.values(star).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 4) < 1e-6, 'the component`s scores sum to its size');
}
{
  // A path: the two interior nodes outrank the two ends, and each pair ties by symmetry.
  const path = eigenCentrality(pathGraph(), {});
  assert.ok(path.b > path.a && path.c > path.d);
  assert.ok(Math.abs(path.a - path.d) < 1e-6 && Math.abs(path.b - path.c) < 1e-6);
}
{
  // Small components are answered by definition rather than by iteration, so these ARE exact.
  assert.deepStrictEqual(eigenCentrality(modelOf(['solo'], []), {}), { solo: 1 });
  // A 2-node component is hard-coded to 0.5 each, then scaled by size 2.
  assert.deepStrictEqual(eigenCentrality(modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b' }]), {}),
    { a: 1, b: 1 });
  assert.deepStrictEqual(eigenCentrality(modelOf([], []), {}), {}, 'empty graph, empty result');
  // Four isolated nodes are four size-1 components, each scoring exactly 1 — so a disconnected
  // graph is solved component-wise rather than globally.
  assert.deepStrictEqual(eigenCentrality(modelOf(['a', 'b', 'c', 'd'], []), {}),
    { a: 1, b: 1, c: 1, d: 1 });
  // A self-loop is not in `eachLink`'s adjacency contribution either way: the node is still alone.
  assert.deepStrictEqual(eigenCentrality(modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]), {}),
    { a: 1 });
}
{
  // A triangle with one tail: the tail's only neighbour is in the triangle, so the tail ranks last
  // and its neighbour ranks first. Being connected to well-connected nodes is the whole measure.
  const scores = eigenCentrality(modelOf(['a', 'b', 'c', 't'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
    { id: 'ca', id1: 'c', id2: 'a' }, { id: 'at', id1: 'a', id2: 't' },
  ]), {});
  assert.ok(scores.a > scores.b && scores.b > scores.t, 'hub > triangle peer > pendant');
  assert.ok(Math.abs(scores.b - scores.c) < 1e-6, 'the two symmetric peers tie');
}

// --- clusters and weightedDegrees -----------------------------------------------------------------
{
  // Two triangles joined by one bridge. `consistent: true` (the default) fixes the seed, so the
  // answer is reproducible — asserted twice to pin that, since without it this whole block would be
  // untestable.
  const graph = bridgedTriangles();
  const found = normalisedClusters(clusters(graph, {}));
  assert.deepStrictEqual(found, [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']],
    'modularity cuts the bridge, not a triangle');
  assert.deepStrictEqual(normalisedClusters(clusters(graph, {})), found, 'the seed is fixed');
}
{
  // `factor` maps 0-10 onto a cubed resolution. At 0 there is no penalty for large communities so
  // everything merges; at 10 the penalty dominates and every node is its own community.
  const graph = bridgedTriangles();
  assert.strictEqual(clusters(graph, { factor: 0 }).length, 1, 'no resolution: one community');
  assert.strictEqual(clusters(graph, { factor: 10 }).length, 6, 'maximum resolution: all singletons');
  // A non-numeric factor falls back to the default 5, so it agrees with the default call.
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 'nonsense' })),
    normalisedClusters(clusters(graph, {})));
}
{
  // Disconnected components can never merge, whatever the trials do; and degenerate graphs skip the
  // optimisation entirely (`totalWeight === 0` zeroes the trial budget).
  const split = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'cd', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(normalisedClusters(clusters(split, {})), [['a', 'b'], ['c', 'd']]);
  assert.deepStrictEqual(clusters(modelOf([], []), {}), [], 'empty graph: no communities');
  assert.deepStrictEqual(clusters(modelOf(['solo'], []), {}), [['solo']]);
  // Three isolated nodes with no links: each keeps its starting singleton community.
  assert.strictEqual(clusters(modelOf(['a', 'b', 'c'], []), {}).length, 3);
  // A self-loop only graph has no traversable edge, so the node stays alone.
  assert.deepStrictEqual(clusters(modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]), {}), [['a']]);
}
{
  // Weighted degree. Parallel links both count under `multi` (the default) and only the first does
  // without it, which is the entire difference between the two modes.
  const parallel = modelOf(['a', 'b'], [
    { id: 'p1', id1: 'a', id2: 'b', d: { cost: 5 } },
    { id: 'p2', id1: 'a', id2: 'b', d: { cost: 2 } },
  ]);
  assert.deepStrictEqual(weightedDegrees(parallel, {}), { a: 2, b: 2 });
  assert.deepStrictEqual(weightedDegrees(parallel, { multi: false }), { a: 1, b: 1 });
  assert.deepStrictEqual(weightedDegrees(parallel, { value: 'cost' }), { a: 7, b: 7 });

  // On a path the interior nodes have degree 2 — this is a weighted count, not a neighbour count.
  assert.deepStrictEqual(weightedDegrees(pathGraph(), {}), { a: 1, b: 2, c: 2, d: 1 });
  // A self-loop contributes nothing, because it never enters ordinary adjacency.
  assert.deepStrictEqual(weightedDegrees(modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]), {}),
    { a: 0 });
  assert.deepStrictEqual(weightedDegrees(modelOf([], []), {}), {});
  // A non-positive weight is rejected rather than silently inverted.
  assert.throws(() => weightedDegrees(
    modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b', d: { cost: -1 } }]), { value: 'cost' }),
  /Link Weight must be Positive/);
}

// --- neighbours: node seeds, link seeds, marking ---------------------------------------------------
{
  const model = pathGraph();
  // One hop from an end reaches one node; two hops reach two. Both the nodes and the links crossed
  // are returned, because a caller highlighting a neighbourhood needs both.
  assert.deepStrictEqual(neighbours(model, 'a', {}), { nodes: ['b'], links: ['ab'] });
  assert.deepStrictEqual(neighbours(model, 'a', { hops: 2 }),
    { nodes: ['b', 'c'], links: ['ab', 'bc'] });
  // Hops beyond the graph's diameter stop early rather than spinning: the whole rest of the path.
  assert.deepStrictEqual(neighbours(model, 'a', { hops: 99 }),
    { nodes: ['b', 'c', 'd'], links: ['ab', 'bc', 'cd'] });

  assert.throws(() => neighbours(model, 'a', { hops: 0 }), /hops must be a positive number/);
  assert.throws(() => neighbours(model, 'nope', {}), /ids must be present in the graph/);
}
{
  // A LINK seed reaches its two endpoints, which is why the result has a node list at all.
  const model = pathGraph();
  assert.deepStrictEqual(neighbours(model, 'bc', {}), { nodes: ['c', 'b'], links: [] });
  // NOTE: the link seed itself is not reported in `links`, only its endpoints in `nodes`. Recorded
  // as found — `reachEndpoint` marks the link visited but never adds it to `foundLinks`.
}
{
  // A self-link contributes a link without re-adding its own endpoint as a neighbour.
  const loop = modelOf(['a', 'b'], [
    { id: 'aa', id1: 'a', id2: 'a' }, { id: 'ab', id1: 'a', id2: 'b' },
  ]);
  assert.deepStrictEqual(neighbours(loop, 'a', {}), { nodes: ['b'], links: ['ab', 'aa'] });
}
{
  // Direction on a node seed: `from` requires the arrowhead at the destination.
  const chain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a2: true },
  ]);
  assert.deepStrictEqual(neighbours(chain, 'b', { direction: 'from' }),
    { nodes: ['c'], links: ['bc'] });
  assert.deepStrictEqual(neighbours(chain, 'b', { direction: 'to' }),
    { nodes: ['a'], links: ['ab'] });
  assert.deepStrictEqual(neighbours(chain, 'b', { direction: 'any' }).nodes.sort(), ['a', 'c']);
  // An unrecognised direction permits nothing rather than throwing, so the result is empty.
  assert.deepStrictEqual(neighbours(chain, 'b', { direction: 'sideways' }), { nodes: [], links: [] });
}
{
  // `neighbourLinks` works over the WHOLE graph (hidden included) and de-duplicates, in order.
  const model = pathGraph();
  assert.deepStrictEqual(neighbourLinks(model, ['b']), ['ab', 'bc']);
  assert.deepStrictEqual(neighbourLinks(model, ['a', 'b']), ['ab', 'bc'], 'the shared link once');
  assert.deepStrictEqual(neighbourLinks(model, []), []);
  assert.deepStrictEqual(neighbourLinks(model, ['nope']), [], 'an unknown id contributes nothing');
  // PRESERVED DEVIATION (GAPS.md §5): self-links skip the de-duplication, so a repeated id repeats
  // its loops. Pinned so the deviation cannot be "tidied" without a failure.
  const loop = modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]);
  assert.deepStrictEqual(neighbourLinks(loop, ['a', 'a']), ['aa', 'aa']);
}
{
  // `linkIdsBetween` is a direct-connection query; it appends loops when both ids match.
  const model = modelOf(['a', 'b', 'c'], [
    { id: 'ab1', id1: 'a', id2: 'b' }, { id: 'ab2', id1: 'a', id2: 'b' },
    { id: 'aa', id1: 'a', id2: 'a' },
  ]);
  assert.deepStrictEqual(linkIdsBetween(model, 'a', 'b'), ['ab1', 'ab2']);
  assert.deepStrictEqual(linkIdsBetween(model, 'b', 'a'), ['ab1', 'ab2'], 'symmetric');
  assert.deepStrictEqual(linkIdsBetween(model, 'a', 'c'), [], 'not connected');
  assert.deepStrictEqual(linkIdsBetween(model, 'a', 'a'), ['aa'], 'asking about itself gives loops');
  assert.deepStrictEqual(linkIdsBetween(model, 'nope', 'a'), []);
}
{
  // `markLinks` promotes incident links to 1, but must not downgrade a deliberate 2.
  const model = pathGraph();
  const marks = new Map([['b', 2], ['ab', 2]]);
  markLinks(model, marks);
  assert.strictEqual(marks.get('ab'), 2, 'the stronger mark survives');
  assert.strictEqual(marks.get('bc'), 1, 'the other incident link is marked');
  assert.strictEqual(marks.has('cd'), false, 'a non-incident link is untouched');
  assert.strictEqual(marks.get('b'), 2, 'the node mark is unchanged');

  // An empty mark set does nothing, and a loop counts as incident.
  const empty = new Map();
  markLinks(model, empty);
  assert.strictEqual(empty.size, 0);
  const loop = modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]);
  const loopMarks = new Map([['a', 1]]);
  markLinks(loop, loopMarks);
  assert.strictEqual(loopMarks.get('aa'), 1);
}

// --- graphAnalysis: the assembled public surface --------------------------------------------------
{
  const api = createGraphAnalysis(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
    { ab: { id: 'ab', id1: 'a', id2: 'b' }, bc: { id: 'bc', id1: 'b', id2: 'c' } },
    createEventBus(), null);

  // The surface is pinned exactly, and matches the null stand-in key for key — that equality is the
  // stand-in's entire contract, since callers use it before a graph is loaded without null-checking.
  const expectedKeys = [
    'betweenness', 'clearCache', 'closeness', 'clusters', 'components', 'connections', 'degrees',
    'distances', 'eigenCentrality', 'findAdjacency', 'internalMarkLinks', 'kCores', 'neighbours',
    'pageRank', 'privateGetLinkIdsBetween', 'privateNeighbourLinks', 'privateSetProperties',
    'shortestPaths',
  ];
  assert.deepStrictEqual(Object.keys(api).sort(), expectedKeys);
  assert.deepStrictEqual(Object.keys(createNullGraphAnalysis()).sort(), expectedKeys);

  // Synchronous measures, each delegating to the module already pinned above.
  assert.deepStrictEqual(api.components({}), [{ nodes: ['a', 'b', 'c'], links: ['ab', 'bc'] }]);
  assert.deepStrictEqual(api.degrees({}), { a: 1, b: 2, c: 1 });
  assert.deepStrictEqual(api.distances('a', {}), { a: 0, b: 1, c: 2 });
  assert.deepStrictEqual(api.shortestPaths('a', 'c', {}).one, ['a', 'b', 'c']);
  assert.deepStrictEqual(api.neighbours('a', {}), { nodes: ['b'], links: ['ab'] });
  assert.strictEqual(api.clusters({}).length, 1, 'one path, one community');
  // `eigenCentrality` is stochastic, so this cannot be an exact comparison — but a key list alone does
  // not identify the measure, since every centrality here returns a map keyed by node id. Two
  // scale-free properties do: eigen scores are L1-normalised and then multiplied by the component size,
  // so they sum to the node count, whereas pageRank sums to 1. Without this the wiring could hand back
  // any of the other measures.
  const eigen = api.eigenCentrality({});
  assert.deepStrictEqual(Object.keys(eigen).sort(), ['a', 'b', 'c']);
  assert.ok(Math.abs(Object.values(eigen).reduce((sum, value) => sum + value, 0) - 3) < 1e-6,
    'the three scores sum to the component size, which is eigenCentrality`s scaling and no other`s');
  assert.ok(eigen.b > eigen.a && eigen.b > eigen.c, 'and the middle of a path leads');
  assert.deepStrictEqual(api.kCores({}), { maximumK: 1, values: { a: 1, b: 1, c: 1 } });
  // pageRank is stochastic-free but iterative; the middle node of a path must lead.
  const rank = api.pageRank({});
  assert.ok(rank.b > rank.a && rank.b > rank.c);

  // The chart-internal hooks.
  assert.deepStrictEqual(api.privateGetLinkIdsBetween('a', 'b'), ['ab']);
  assert.deepStrictEqual(api.privateNeighbourLinks(['b']), ['ab', 'bc']);
  assert.deepStrictEqual(api.connections({}), [['ab'], ['bc']]);
  assert.deepStrictEqual(api.findAdjacency({}, 'a', 'b'), ['ab']);
  const marks = new Map([['b', 1]]);
  api.internalMarkLinks(marks);
  assert.deepStrictEqual([...marks.keys()].sort(), ['ab', 'b', 'bc']);

  // `clearCache` and `privateSetProperties` are the model's own, exposed unwrapped.
  api.clearCache();
  assert.deepStrictEqual(api.degrees({}), { a: 1, b: 2, c: 1 }, 'the cache rebuilds transparently');
  api.privateSetProperties({ z: { id: 'z' } }, {});
  assert.deepStrictEqual(api.components({}), [{ nodes: ['z'], links: [] }]);
}
{
  // The two async measures return promises, so they must be awaited rather than collected.
  const api = createGraphAnalysis(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
    { ab: { id: 'ab', id1: 'a', id2: 'b' }, bc: { id: 'bc', id1: 'b', id2: 'c' } },
    createEventBus(), null);

  const pending = api.betweenness({ normalization: 'unnormalized' });
  assert.ok(pending instanceof Promise);
  // Verified below in the async tail, because a rejected assertion inside `.then` would otherwise
  // be swallowed. `asyncChecks` is drained at the end of the file.
  asyncChecks.push(pending.then(scores => {
    assert.deepStrictEqual(scores, { a: 0, b: 1, c: 0 }, 'the middle of a 3-path carries one path');
  }));
  asyncChecks.push(api.closeness({ normalization: 'unnormalized' }).then(scores => {
    assert.deepStrictEqual(scores, { a: 1 / 3, b: 0.5, c: 1 / 3 });
  }));
}
{
  // The null stand-in. The empty values are deliberately not all `{}`: `components` yields one empty
  // component and `clusters` one empty cluster, so a caller indexing `[0]` still works.
  const nul = createNullGraphAnalysis();
  assert.deepStrictEqual(nul.clusters(), [[]]);
  assert.deepStrictEqual(nul.components(), [{ nodes: [] }]);
  assert.deepStrictEqual(nul.connections(), [[]]);
  assert.deepStrictEqual(nul.neighbours(), { nodes: [] });
  assert.deepStrictEqual(nul.shortestPaths(), { onePath: [], one: [], items: [], distance: 0 });
  assert.deepStrictEqual(nul.degrees(), {});
  assert.deepStrictEqual(nul.distances(), {});
  assert.deepStrictEqual(nul.eigenCentrality(), {});
  assert.deepStrictEqual(nul.kCores(), {});
  assert.deepStrictEqual(nul.pageRank(), {});
  assert.deepStrictEqual(nul.privateGetLinkIdsBetween(), []);
  assert.deepStrictEqual(nul.privateNeighbourLinks(), []);
  // The no-op methods return undefined rather than throwing, which is the whole point.
  assert.strictEqual(nul.clearCache(), undefined);
  assert.strictEqual(nul.findAdjacency(), undefined);
  assert.strictEqual(nul.internalMarkLinks(), undefined);
  assert.strictEqual(nul.privateSetProperties(), undefined);
  asyncChecks.push(nul.betweenness().then(scores => assert.deepStrictEqual(scores, {})));
  asyncChecks.push(nul.closeness().then(scores => assert.deepStrictEqual(scores, {})));
}

{
  // OPTIONS ARE PASSED THROUGH. Every call in the block above hands `{}` to the API, so for nine of
  // these methods the `opts` parameter could have been dropped from the delegation entirely and no
  // assertion in the file would have noticed. `{}` and `undefined` are the same thing to
  // `applyDefaults`, which is exactly why the omission is invisible. Each method below is called with
  // an option that moves its answer.
  const api = createGraphAnalysis(
    {
      a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' },
      ghost: { id: 'ghost', hi: true },
    },
    {
      ab: { id: 'ab', id1: 'a', id2: 'b' },
      bc: { id: 'bc', id1: 'b', id2: 'c' },
      cghost: { id: 'cghost', id1: 'c', id2: 'ghost', hi: true },
    },
    createEventBus(), null);

  // `all` reaches the hidden node and its hidden link; the default view stops at `c`.
  assert.deepStrictEqual(Object.keys(api.degrees({ all: true })).sort(),
    ['a', 'b', 'c', 'ghost']);
  assert.deepStrictEqual(Object.keys(api.degrees({})).sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual(api.distances('a', { all: true }), { a: 0, b: 1, c: 2, ghost: 3 });
  assert.deepStrictEqual(api.distances('a', {}), { a: 0, b: 1, c: 2 });
  assert.deepStrictEqual(Object.keys(api.kCores({ all: true }).values).sort(),
    ['a', 'b', 'c', 'ghost']);
  assert.deepStrictEqual(Object.keys(api.kCores({}).values).sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual(Object.keys(api.pageRank({ all: true })).sort(),
    ['a', 'b', 'c', 'ghost']);
  assert.deepStrictEqual(Object.keys(api.pageRank({})).sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual(Object.keys(api.eigenCentrality({ all: true })).sort(),
    ['a', 'b', 'c', 'ghost']);
  assert.deepStrictEqual(api.shortestPaths('a', 'ghost', { all: true }).one,
    ['a', 'b', 'c', 'ghost']);
  // DEFECT PINNED, not repaired. A hidden endpoint is addressable either way, because id validation
  // reads the raw node map rather than the filtered view — but it is only *reachable* with `all`.
  // Without it the target is unreachable AND unvalidated, and the result is neither an error nor the
  // documented unreachable shape: it is a one-element path consisting of the target alone, with an
  // `undefined` distance. Compare the `split` fixture in the shortestPaths section, where an
  // unreachable but *visible* target correctly yields empty lists and Infinity.
  assert.deepStrictEqual(api.shortestPaths('a', 'ghost', {}),
    { onePath: ['ghost'], one: ['ghost'], items: ['ghost'], distance: undefined });

  // Two measures take a more characteristic option than `all`.
  assert.deepStrictEqual(api.neighbours('a', { hops: 2 }), { nodes: ['b', 'c'], links: ['ab', 'bc'] });
  assert.deepStrictEqual(api.neighbours('a', {}), { nodes: ['b'], links: ['ab'] });
  assert.strictEqual(api.clusters({ factor: 10 }).length, 3, 'maximum resolution: three singletons');
  assert.strictEqual(api.clusters({}).length, 1);

  // `betweenness` is the async one; `endpoints` is used rather than `normalization` because on a
  // 3-path the default component normalisation happens to give the same score as `unnormalized`.
  asyncChecks.push(api.betweenness({ endpoints: true, normalization: 'unnormalized' })
    .then(scores => assert.deepStrictEqual(scores, { a: 2, b: 3, c: 2 })));
  asyncChecks.push(api.betweenness({ normalization: 'unnormalized' })
    .then(scores => assert.deepStrictEqual(scores, { a: 0, b: 1, c: 0 })));
}

// --- standaloneAnalysis: measures with no chart ---------------------------------------------------
{
  const engine = createStandaloneAnalysis();
  engine.load({ items: [
    { type: 'node', id: 'a' }, { type: 'node', id: 'b' },
    { type: 'node', id: 'ghost', hi: true },
    { type: 'link', id: 'ab', id1: 'a', id2: 'b' },
  ] });

  // The hidden node is excluded from every default-visibility measure, and so is its link — that is
  // `propagateFlagThroughCombos` doing its job, without which measures would walk straight through
  // a node the caller excluded.
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['a', 'b'], links: ['ab'] }]);
  assert.deepStrictEqual(engine.degrees({}), { a: 1, b: 1 });
  assert.deepStrictEqual(engine.shortestPaths('a', 'b', {}).one, ['a', 'b']);
  // With `all` the hidden node reappears as its own component.
  assert.strictEqual(engine.components({ all: true }).length, 2);

  // `clear` empties the graph without disturbing the surface.
  engine.clear();
  assert.deepStrictEqual(engine.components({}), []);
  assert.deepStrictEqual(engine.degrees({}), {});

  // Reloading works, so `load` is genuinely a replacement rather than a one-shot.
  engine.load({ items: [{ type: 'node', id: 'x' }] });
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['x'], links: [] }]);
  // And the input is deep-cloned: mutating the caller's array afterwards cannot reach the graph.
  const items = [{ type: 'node', id: 'q' }];
  engine.load({ items });
  items[0].id = 'mutated';
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['q'], links: [] }]);
}
{
  // PRESERVED LATENT DEFECT (GAPS.md §5): `load({})` dies inside the normalizer, because
  // `toArray(undefined)` is `[undefined]` rather than `[]`. Pinned as a defect, not repaired.
  const engine = createStandaloneAnalysis();
  assert.throws(() => engine.load({}), TypeError);
  // `load({items: []})` is the working way to load nothing.
  engine.load({ items: [] });
  assert.deepStrictEqual(engine.components({}), []);
}
{
  // `selfLinks` decides whether loops survive the load at all — the flag is on the factory, not the
  // measure, so it cannot be changed per query.
  const kept = createStandaloneAnalysis({ selfLinks: true });
  kept.load({ items: [{ type: 'node', id: 'a' }, { type: 'link', id: 'aa', id1: 'a', id2: 'a' }] });
  assert.deepStrictEqual(kept.privateGetLinkIdsBetween('a', 'a'), ['aa']);

  const dropped = createStandaloneAnalysis();
  dropped.load({ items: [{ type: 'node', id: 'a' }, { type: 'link', id: 'aa', id1: 'a', id2: 'a' }] });
  assert.deepStrictEqual(dropped.privateGetLinkIdsBetween('a', 'a'), [], 'the loop was filtered out');
}
{
  // The full analysis surface is present on the standalone engine, plus `load` and `clear`.
  const engine = createStandaloneAnalysis();
  ['betweenness', 'closeness', 'clusters', 'components', 'degrees', 'distances', 'eigenCentrality',
    'kCores', 'neighbours', 'pageRank', 'shortestPaths', 'load', 'clear'].forEach(name => {
    assert.strictEqual(typeof engine[name], 'function', `${name} is exposed`);
  });
}

// --- dbscan: density clustering over a Delaunay mesh -----------------------------------------------
{
  // Two squares of four points, 190 units apart. The only correct answer is two clusters, and the
  // membership must split exactly along the gap.
  const points = [
    [0, 0], [10, 0], [0, 10], [10, 10],
    [200, 0], [210, 0], [200, 10], [210, 10],
  ];
  const clustering = dbscan(0, undefined, true);
  assert.strictEqual(clustering.clusters, null, 'no clusters before evaluation');
  assert.strictEqual(
    clustering.build(coords(points.map(p => p[0])), coords(points.map(p => p[1]))), null,
    'null means the triangulation succeeded');

  const radii = ConstantPropertyMap.fromSize(points.length, 1);
  const [deviation, mean] = clustering.evaluate(radii, 1, 0);
  assert.strictEqual(mean, 44, 'mean edge gap across the whole mesh');
  assert.strictEqual(deviation, 72);

  const groups = clustering.clusters;
  assert.strictEqual(groups.countGroups(), 2, 'exactly two clusters');
  const membership = points.map((unused, at) => groups.get(at));
  assert.deepStrictEqual(membership, [0, 0, 0, 0, 4, 4, 4, 4],
    'the split follows the 190-unit gap, and group ids are representative vertices');

  // `separations` answers with the node pair that divides two clusters, or the nodes themselves.
  const separationOf = clustering.separations();
  assert.deepStrictEqual(separationOf(0, 1), [0, 1], 'same cluster: the nodes as given');
  assert.deepStrictEqual(separationOf(0, 4), [1, 4], 'adjacent clusters: the narrowest bridge edge');

  // The bridge is the NARROWEST edge between the pair — but this fixture cannot show that, because it
  // is symmetric: both mesh edges crossing the 190-unit gap are the same length, so keeping the widest
  // instead gives the same answer. See the asymmetric pair immediately below.

  // `findClusters` is the same computation without the condensed graph, and is idempotent.
  const direct = clustering.findClusters(radii, 1, 0);
  assert.strictEqual(direct.cc.countGroups(), 2);
  assert.deepStrictEqual([...direct.edgeStats], [deviation, mean]);
  assert.strictEqual(direct.separations.length, 12, 'one gap per Urquhart mesh edge');
}
{
  // ADAPTIVE DENSITY, which is the whole claim of the module and which the two-squares fixture above
  // cannot check: there, both halves are equally tight, so every vertex's local average gap equals
  // every other's and the per-endpoint scaling `cutoff * (mean / localAverage)` is the same number
  // everywhere. Any mutant that mis-accumulates `incidentGap` — keeping only the last gap rather than
  // the running total, or crediting one endpoint and not the other — leaves a *uniform* error, which
  // a uniform fixture cannot see.
  //
  // A dense 3x3 grid plus three loosely scattered points does discriminate. The grid's local averages
  // are small and the outliers' are large, so the two limits differ per edge, and the answer depends
  // on both endpoints' totals being right.
  const mixed = [
    [0, 0], [6, 1], [12, 0], [1, 6], [7, 7], [13, 6], [0, 12], [6, 13], [12, 12],
    [300, 0], [400, 40], [350, 120],
  ];
  const clustering = dbscan(0, undefined, true);
  assert.strictEqual(
    clustering.build(coords(mixed.map(p => p[0])), coords(mixed.map(p => p[1]))), null);
  const found = clustering.findClusters(ConstantPropertyMap.fromSize(mixed.length, 1), 1, 0);
  assert.deepStrictEqual([...found.edgeStats], [127.26670868917249, 87.23373111925623]);
  assert.strictEqual(found.cc.countGroups(), 4,
    'the grid holds together as one cluster and each scattered point stands alone');
  assert.deepStrictEqual(mixed.map((unused, at) => found.cc.get(at)),
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 10, 11],
    'exactly which points merge is what a per-vertex accumulation error changes');
}
{
  // BOTH ENDPOINTS' LIMITS, and each with its OWN degree. The survival test is a conjunction of two
  // separately scaled limits, and every fixture above is symmetric enough that the two agree: drop the
  // `to` half of the conjunction, drop the `mean / localTo` scaling from it, or compute `localTo` with
  // the `from` vertex's degree, and the answer does not move. These two fixtures are asymmetric in
  // exactly the way that matters — a tight square joined to a loose rectangle, and a tight pair beside
  // a scattered cloud, so the mesh has vertices of different degree AND different local density facing
  // each other across the same edge.
  const lopsided = [
    [0, 0], [4, 0], [0, 4], [4, 4],
    [120, 0], [180, 0], [120, 60], [180, 60],
  ];
  const uneven = dbscan(0, undefined, true);
  assert.strictEqual(
    uneven.build(coords(lopsided.map(p => p[0])), coords(lopsided.map(p => p[1]))), null);
  const radii = ConstantPropertyMap.fromSize(lopsided.length, 1);
  const memberships = deviations => lopsided.map(
    (unused, at) => uneven.findClusters(radii, deviations, 0).cc.get(at));

  // One deviation of slack: the two blocks stay apart. Testing only the `from` limit merges them.
  assert.deepStrictEqual(memberships(1), [0, 0, 0, 0, 4, 4, 4, 4]);
  // Two deviations: still two blocks. Using the wrong vertex's degree for `localTo`, or dropping the
  // scaling from `limitTo` altogether, collapses them into one here.
  assert.deepStrictEqual(memberships(2), [0, 0, 0, 0, 4, 4, 4, 4]);
  // No slack at all fragments the loose block completely while the tight one survives — the clearest
  // single reading of "the cutoff is relative to local density", and it needs both limits to be right.
  assert.deepStrictEqual(memberships(0), [0, 0, 0, 0, 4, 5, 6, 7]);

  const pairPlusCloud = [[0, 0], [3, 1], [60, 0], [63, 2], [61, 40], [2, 41], [30, 20]];
  const cloud = dbscan(0, undefined, true);
  assert.strictEqual(
    cloud.build(coords(pairPlusCloud.map(p => p[0])), coords(pairPlusCloud.map(p => p[1]))), null);
  // A fractional `deviations` puts the cutoff between the mean and mean-plus-one-deviation, which is
  // the only setting under which `mean + deviation * deviations` and `deviation + mean * deviations`
  // differ — at 1 the two expressions are the same sum, and at 0 they are rarely decisive. Four
  // clusters, with the central point joining the tight pair rather than standing alone.
  assert.deepStrictEqual(
    pairPlusCloud.map((unused, at) => cloud.findClusters(
      ConstantPropertyMap.fromSize(pairPlusCloud.length, 1), 0.5, 0).cc.get(at)),
    [0, 0, 2, 2, 4, 5, 0]);
}
{
  // THE DEFAULT ARGUMENTS. Every other call in this file passes `deviations` and `minCutoff`
  // explicitly, so `= 0` on either could be any value at all. Both defaults are read here, on
  // fixtures whose answer moves if either changes.
  //
  // A chain of growing gaps: at `deviations = 0` the cutoff is the mean gap, and the fourth point
  // separates. Allow one standard deviation and it does not, so the default is pinned to 0 rather
  // than merely to "small".
  const chain = [[0, 0], [10, 1], [20, -1], [55, 2], [120, -2], [230, 1], [400, 0]];
  const growing = dbscan(0, undefined, true);
  growing.build(coords(chain.map(p => p[0])), coords(chain.map(p => p[1])));
  const radii = ConstantPropertyMap.fromSize(chain.length, 1);
  assert.deepStrictEqual(growing.findClusters(radii).cc.countGroups(), 4, 'deviations defaults to 0');
  assert.deepStrictEqual(growing.findClusters(radii, 1, 0).cc.countGroups(), 3,
    'one deviation of slack merges a boundary, so the default is not just any small number');

  // `minCutoff` defaults to 0, i.e. no floor. Its effect is only visible where the mean gap is *below*
  // the floor, since the cutoff is `max(minCutoff, ...)`; every other fixture here has gaps in the
  // tens or hundreds, so a default of 1 would be swallowed by the `max`. Here the radii leave gaps of
  // 0.1 along each side of a square, and a floor of 1 would hold the whole square together instead of
  // fragmenting it.
  const square = [[0, 0], [10, 0], [0, 10], [10, 10]];
  const tight = dbscan(0, undefined, true);
  tight.build(coords(square.map(p => p[0])), coords(square.map(p => p[1])));
  const nearlyTouching = ConstantPropertyMap.fromSize(4, 4.95);
  assert.strictEqual(tight.findClusters(nearlyTouching).cc.countGroups(), 4,
    'no floor: a uniform mesh fragments completely, as the module documents');
  assert.strictEqual(tight.findClusters(nearlyTouching, 0, 1).cc.countGroups(), 1,
    'a floor of 1 against gaps of 0.1 keeps every edge, so the default of 0 is load-bearing');
}
{
  // THE NARROWEST BRIDGE, on a pair of clusters joined by two mesh edges of DIFFERENT length. The right
  // square is taller than the left one, so the lower crossing (10,0)-(200,0) is shorter than the upper
  // (10,10)-(200,40). `evaluate` must keep the shorter one. Two mutants live here and neither is visible
  // on a symmetric fixture: reversing the comparison keeps the wider edge, and dropping the `- 1` from
  // `bridgeEdges.push(edgeId) - 1` stores an index one past the entry, so the incumbent read back is
  // `undefined`, every comparison against it is false, and the first edge seen is kept regardless.
  const twoWidths = [
    [0, 0], [10, 0], [0, 10], [10, 10],
    [200, 0], [210, 0], [200, 40], [210, 40],
  ];
  const clustering = dbscan(0, undefined, true);
  assert.strictEqual(
    clustering.build(coords(twoWidths.map(p => p[0])), coords(twoWidths.map(p => p[1]))), null);
  const [deviation, mean] = clustering.evaluate(
    ConstantPropertyMap.fromSize(twoWidths.length, 1), 1, 0);
  assert.deepStrictEqual([deviation, mean], [78.00599911456078, 62.78334600275213]);
  assert.deepStrictEqual(twoWidths.map((unused, at) => clustering.clusters.get(at)),
    [0, 0, 0, 0, 4, 4, 4, 4], 'still two clusters, so only the bridge choice is under test');

  const separationOf = clustering.separations();
  assert.deepStrictEqual(separationOf(0, 4), [1, 4],
    'the shorter of the two crossings; keeping the wider would answer [3, 6]');
}
{
  // A lone far-off point. dbscan has no separate noise label — an outlier becomes its own
  // single-member cluster, which is how a caller identifies it. Pinned because the distinction
  // matters to anyone expecting a DBSCAN-style noise marker.
  const points = [[0, 0], [5, 0], [0, 5], [5, 5], [500, 500]];
  const clustering = dbscan(0, undefined, true);
  clustering.build(coords(points.map(p => p[0])), coords(points.map(p => p[1])));
  clustering.evaluate(ConstantPropertyMap.fromSize(points.length, 1), 1, 0);

  const groups = clustering.clusters;
  assert.strictEqual(groups.countGroups(), 2);
  const membership = points.map((unused, at) => groups.get(at));
  assert.deepStrictEqual(membership, [0, 0, 0, 0, 4], 'the outlier is alone in its own cluster');
}
{
  // Three squares in a line. Cluster 0 and cluster 2 are NOT adjacent in the condensed graph, which
  // is the only way to reach `separations`' breadth-first widest-gap branch.
  const points = [
    [0, 0], [8, 0], [0, 8], [8, 8],
    [200, 0], [208, 0], [200, 8], [208, 8],
    [400, 0], [408, 0], [400, 8], [408, 8],
  ];
  const clustering = dbscan(0, undefined, true);
  clustering.build(coords(points.map(p => p[0])), coords(points.map(p => p[1])));
  clustering.evaluate(ConstantPropertyMap.fromSize(points.length, 1), 1, 0);
  assert.strictEqual(clustering.clusters.countGroups(), 3);

  const separationOf = clustering.separations();
  // Non-adjacent: it walks 0 -> 4 -> 8 and returns the WIDEST gap on the path, which is where the
  // clusters are most naturally considered split.
  assert.deepStrictEqual(separationOf(0, 8), [5, 8]);
  assert.deepStrictEqual(separationOf(0, 4), [1, 4], 'the adjacent pair still short-circuits');
}
{
  // `triangulate` degenerates gracefully below four points, emitting a repeated-vertex triangle so
  // downstream edge iteration still has something well-formed to walk.
  const xs = coords([0, 1, 2, 3]);
  const ys = coords([0, 1, 0, 1]);
  const instance = new Dbscan();

  const three = [];
  assert.strictEqual(instance.triangulate([0, 1, 2], xs, ys, three), null);
  assert.deepStrictEqual(three, [0, 1, 2], 'three points are already a triangle');

  // THE BOUNDARY IS AT THREE, and taking the fast path is not merely a shortcut. `triangulateSubset`
  // SORTS the order array in place and emits its own canonical winding, so routing three points
  // through it would both rewrite the caller's array and change the emitted order. An already-sorted
  // input like the case above cannot see either effect; a reversed one sees both.
  const reversed = [2, 1, 0];
  const backwards = [];
  assert.strictEqual(instance.triangulate(reversed, xs, ys, backwards), null);
  assert.deepStrictEqual(backwards, [2, 1, 0], 'the caller`s vertex order is emitted verbatim');
  assert.deepStrictEqual(reversed, [2, 1, 0], 'and the caller`s array is left alone');

  const two = [];
  instance.triangulate([1, 2], xs, ys, two);
  assert.deepStrictEqual(two, [1, 2, 1], 'a pair repeats its first vertex');

  const one = [];
  instance.triangulate([3], xs, ys, one);
  assert.deepStrictEqual(one, [3, 3, 3], 'a single point becomes a degenerate triangle');

  const none = [];
  assert.strictEqual(instance.triangulate([], xs, ys, none), null);
  assert.deepStrictEqual(none, [], 'nothing at all emits nothing');
}
{
  // DEFECT PINNED, not repaired. The module's doc says a non-zero `minCutoff` avoids the
  // total-overlap NaN. It does not: with every node overlapping, `mean` is 0 and each vertex's local
  // average is 0, so the limit is `minCutoff * (0 / 0)` = NaN whatever `minCutoff` is. Every edge
  // fails the comparison and each node is its own cluster either way.
  const points = [[0, 0], [3, 0], [0, 3], [3, 3]];
  const clustering = dbscan(0, undefined, true);
  clustering.build(coords(points.map(p => p[0])), coords(points.map(p => p[1])));
  const overlapping = ConstantPropertyMap.fromSize(points.length, 50);

  assert.strictEqual(clustering.findClusters(overlapping, 0, 0).cc.countGroups(), 4);
  assert.strictEqual(clustering.findClusters(overlapping, 0, 1).cc.countGroups(), 4,
    'minCutoff does not rescue the NaN, contrary to the module comment');
}
{
  // The factory's defaults, and the `urquart` flag (spelled without the 'h' in the original) which
  // chooses the Urquhart graph over the full triangulation.
  const defaults = dbscan();
  assert.ok(defaults instanceof Dbscan);
  assert.strictEqual(defaults.maxPerturbations, 0);
  assert.strictEqual(typeof defaults.rng, 'function', 'an unseeded generator by default');
  assert.strictEqual(defaults.urquart, true);
  assert.strictEqual(new Dbscan(3, undefined, false).urquart, false);
  assert.strictEqual(new Dbscan(3).maxPerturbations, 3);

  // The full triangulation keeps more edges than the Urquhart graph, since Urquhart drops each
  // triangle's longest edge — the mesh edge counts must differ on the same points.
  const xs = coords([0, 10, 0, 10]);
  const ys = coords([0, 0, 10, 10]);
  const full = new Dbscan(0, undefined, false);
  full.build(xs, ys);
  const urquhart = new Dbscan(0, undefined, true);
  urquhart.build(xs, ys);
  // EXACT counts, not `>=`. The inequality was satisfied by 0 >= 0, so a mutant that emitted no
  // triangles at all for a four-point group — the `count <= 3` boundary moved to `<= 4`, where the
  // switch's `default` falls through and pushes nothing — walked straight through this block, and
  // through every other four-point fixture in the file, because they all count *components* or
  // *vertices* and an empty mesh still has four of each.
  //
  // A square's Delaunay triangulation is two triangles: four sides plus the shared diagonal, listed
  // once per triangle, so six edges. Urquhart drops each triangle's longest edge, which is the
  // diagonal in both, leaving the four sides.
  assert.strictEqual(full.mesh.countEdges(), 6, 'the full triangulation of a square');
  assert.strictEqual(urquhart.mesh.countEdges(), 4, 'Urquhart drops the diagonal from both triangles');
  assert.ok(full.mesh.countEdges() >= urquhart.mesh.countEdges());
  assert.strictEqual(full.mesh.countVertices(), 4);
  assert.strictEqual(urquhart.mesh.countVertices(), 4);
}
{
  // THE CLUSTER-PAIR KEY. `evaluate` packs an unordered pair of cluster ids into one number as
  // `min + 2^26 * max`. Nothing above can see the stride: with two or three clusters whose ids are
  // 0, 4 and 8, almost any stride separates every pair. A collision needs the SMALLER id of one pair
  // to reach or exceed the stride, so it takes many clusters with large representative ids.
  //
  // Eleven points on a circle, each given a radius large enough to overlap its neighbours, is the
  // shortest route there: all gaps clamp to zero, the local-average scaling is 0/0, every edge fails
  // the NaN comparison, and each point becomes its own cluster — so the cluster ids are exactly the
  // vertex ids 0..10. The pairs {8,9} and {0,10} then collide under any stride of 8 (8 + 8*9 = 80 =
  // 0 + 8*10), while under 2^26 they stay distinct, and each pair's bridge edge is its own.
  const ring = [];
  for (let at = 0; at < 11; at++) {
    const angle = (2 * Math.PI * at) / 11;
    ring.push([Math.round(1000 * Math.cos(angle)), Math.round(1000 * Math.sin(angle))]);
  }
  const clustering = dbscan(0, undefined, true);
  assert.strictEqual(
    clustering.build(coords(ring.map(p => p[0])), coords(ring.map(p => p[1]))), null);
  const [deviation, mean] = clustering.evaluate(ConstantPropertyMap.fromSize(11, 5000), 1, 0);
  assert.deepStrictEqual([deviation, mean], [0, 0], 'total overlap: every gap clamps to zero');
  assert.strictEqual(clustering.clusters.countGroups(), 11, 'eleven singleton clusters, ids 0..10');
  assert.deepStrictEqual(ring.map((unused, at) => clustering.clusters.get(at)),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const separationOf = clustering.separations();
  // Both colliding pairs are adjacent in the condensed graph and each must resolve to its OWN mesh
  // edge. Share one slot and one of these two comes back as the other pair's endpoints.
  assert.deepStrictEqual(separationOf(8, 9), [9, 8]);
  assert.deepStrictEqual(separationOf(0, 10), [10, 0]);
  assert.deepStrictEqual(separationOf(0, 1), [1, 0], 'a small-id pair is unaffected either way');

  // DEFECT PINNED, not repaired. Two clusters that are NOT adjacent take the widest-gap walk, which
  // seeds `widest = 0` and only replaces the bridge on a strictly greater length. Every gap here is
  // zero, so no candidate ever wins, `bridge` stays at the -1 that `isAdjacent` returned, and
  // `edgeMap.get(-1)` is undefined. The function returns a pair of undefineds rather than throwing or
  // reporting the split. Recorded as found; a caller cannot distinguish it from a missing cluster.
  assert.deepStrictEqual(separationOf(3, 7), [undefined, undefined]);
}

// --- linkedList: insert and remove ordering -------------------------------------------------------
{
  const list = createLinkedList();
  assert.strictEqual(list.getFirst(), null, 'RECONSTRUCTED accessors: an empty list has no head');
  assert.strictEqual(list.getLast(), null);
  assert.deepStrictEqual(list.toArray(), []);

  const a = { id: 'a' }; const b = { id: 'b' }; const c = { id: 'c' };
  list.append(a); list.append(b); list.append(c);

  // THE RECONSTRUCTION. In the artifact `getFirst`/`getLast` resolved to two unrelated adapter
  // functions, so neither reported the list's ends. They must be getters, since head and tail are
  // reassigned on every insert — pinned by reading them after mutation, not just once.
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['a', 'b', 'c']);
  assert.strictEqual(list.getFirst(), a);
  assert.strictEqual(list.getLast(), c);
  assert.strictEqual(list.getNext(a), b);
  assert.strictEqual(list.getPrevious(c), b);
  assert.strictEqual(list.getNext(c), null, 'the tail has no next');
  assert.strictEqual(list.getPrevious(a), null);
}
{
  const list = createLinkedList();
  const a = { id: 'a' }; const b = { id: 'b' };
  list.append(a); list.append(b);

  // `insertAfter(null, ...)` is a head insert, which is the only way to prepend.
  const front = { id: 'front' };
  list.insertAfter(null, front);
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['front', 'a', 'b']);
  assert.strictEqual(list.getFirst(), front);

  const middle = { id: 'middle' };
  list.insertAfter(a, middle);
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['front', 'a', 'middle', 'b']);

  const beforeB = { id: 'beforeB' };
  list.insertBefore(b, beforeB);
  assert.deepStrictEqual(list.toArray().map(node => node.id),
    ['front', 'a', 'middle', 'beforeB', 'b']);

  // `insertBefore(null, ...)` appends instead, which is what makes the group tree's root case work.
  const last = { id: 'last' };
  list.insertBefore(null, last);
  assert.strictEqual(list.getLast(), last);
  assert.deepStrictEqual(list.toArray().map(node => node.id),
    ['front', 'a', 'middle', 'beforeB', 'b', 'last']);
}
{
  const list = createLinkedList();
  const a = { id: 'a' }; const b = { id: 'b' }; const c = { id: 'c' };
  list.append(a); list.append(b); list.append(c);

  list.remove(b);
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['a', 'c']);
  assert.strictEqual(list.getNext(a), c, 'the neighbours were rejoined');
  assert.strictEqual(list.getPrevious(c), a);
  // The removed item's own links are deliberately LEFT SET, so a `forEach` mid-walk holding it can
  // still continue. Clearing them would silently end the walk early.
  assert.strictEqual(b._next, c);
  assert.strictEqual(b._prev, a);

  // Removing the head and the tail updates the ends rather than leaving a dangling reference.
  list.remove(a);
  assert.strictEqual(list.getFirst(), c);
  list.remove(c);
  assert.strictEqual(list.getFirst(), null);
  assert.strictEqual(list.getLast(), null);
  assert.deepStrictEqual(list.toArray(), []);
}
{
  const list = createLinkedList();
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  nodes.forEach(node => list.append(node));

  const walked = [];
  list.forEach(node => { walked.push(node.id); });
  assert.deepStrictEqual(walked, ['a', 'b', 'c', 'd'], 'head to tail');

  // A visitor returning a node JUMPS there, and iteration continues from *after* it. This is how the
  // group tree skips a whole nested range in one step.
  const jumped = [];
  list.forEach(node => {
    jumped.push(node.id);
    if (node.id === 'a') return nodes[2];
    return undefined;
  });
  assert.deepStrictEqual(jumped, ['a', 'd'], 'b and c were skipped wholesale');

  // Jumping to the tail therefore ends the walk immediately.
  const toTail = [];
  list.forEach(node => { toTail.push(node.id); return list.getLast(); });
  assert.deepStrictEqual(toTail, ['a']);

  // Items must be objects, because the links live on them.
  assert.throws(() => list.insertAfter(null, 'string'), /Object Required/);
  assert.throws(() => list.append(null), /Object Required/);

  list.clear();
  assert.deepStrictEqual(list.toArray(), []);
  assert.strictEqual(list.getFirst(), null);
  assert.strictEqual(list.getLast(), null);
  // `clear` drops the list's ends but does not unlink the items, so appending a used item still works.
  list.append(nodes[0]);
  assert.strictEqual(list.getFirst(), nodes[0]);
}

// --- groupTree: ranges of sentinel markers in one flat list ---------------------------------------
{
  const list = createLinkedList();
  const tree = createGroupTree(list);

  const outer = tree.append({ id: 'outer' });
  const inner = tree.append({ id: 'inner' }, outer);
  const primitive = { id: 'p1' };
  inner.insert(primitive);

  // A group is a PAIR of markers in the same flat list, so nesting is nesting of ranges and drawing
  // is one linear walk. The inner range must sit strictly inside the outer one.
  assert.deepStrictEqual(list.toArray().map(node => (
    node.isGroup ? `${node.id}:${node.isStart ? 'start' : 'end'}` : node.id)),
  ['outer:start', 'inner:start', 'p1', 'inner:end', 'outer:end']);

  // Markers are shallow copies of the value, so a marker carries the group's own fields and the draw
  // loop can treat it as an ordinary node. Each holds a reference to its partner.
  assert.strictEqual(outer.getStartMarker().isStart, true);
  assert.strictEqual(outer.getEndMarker().isStart, false);
  assert.strictEqual(outer.getStartMarker().endMarker, outer.getEndMarker());
  assert.strictEqual(outer.getEndMarker().startMarker, outer.getStartMarker());
  assert.strictEqual(outer.getStartMarker().id, 'outer');
  assert.notStrictEqual(outer.getStartMarker(), outer.getValue(), 'a copy, not the value itself');

  assert.deepStrictEqual(outer.getValue(), { id: 'outer' });
  assert.strictEqual(inner.getParent(), outer);
  assert.strictEqual(outer.getParent(), undefined, 'a root has no parent');
  assert.deepStrictEqual([...outer.getChildren().keys()], ['inner']);
  assert.strictEqual(outer.getChildren().get('inner'), inner);
  assert.strictEqual(inner.getChildren().size, 0);

  // `insert` places an item as the group's LAST child, so z-order within a group is positional.
  const second = { id: 'p2' };
  inner.insert(second);
  assert.deepStrictEqual(list.toArray().map(node => node.id),
    ['outer', 'inner', 'p1', 'p2', 'inner', 'outer']);
}
{
  const list = createLinkedList();
  const tree = createGroupTree(list);
  const outer = tree.append({ id: 'outer' });
  tree.append({ id: 'inner' }, outer);
  const sibling = tree.append({ id: 'sibling' });

  // Two root groups are appended in order, and their ranges do not interleave.
  assert.deepStrictEqual(list.toArray().map(node => (
    `${node.id}:${node.isStart ? 'start' : 'end'}`)),
  ['outer:start', 'inner:start', 'inner:end', 'outer:end', 'sibling:start', 'sibling:end']);

  // Path resolution walks the child maps, so an inner id is only reachable through its parent.
  assert.strictEqual(tree.hasPath(['outer']), true);
  assert.strictEqual(tree.hasPath(['outer', 'inner']), true);
  assert.strictEqual(tree.hasPath(['inner']), false, 'a nested id is not a root');
  assert.strictEqual(tree.hasPath(['outer', 'missing']), false);
  assert.strictEqual(tree.hasPath(['missing']), false);
  // An EMPTY path is vacuously true from `every`, and `get` then returns undefined rather than
  // throwing. Recorded as found; no caller passes one.
  assert.strictEqual(tree.hasPath([]), true);
  assert.strictEqual(tree.get([]), undefined);

  assert.strictEqual(tree.get(['outer']), outer);
  assert.strictEqual(tree.get(['sibling']), sibling);
  // The error names the last id that DID resolve, so a caller can see how far the path got.
  assert.throws(() => tree.get(['outer', 'missing']),
    /Path not found: outer,missing\. Last entry: outer/);
  assert.throws(() => tree.get(['missing']), /Last entry: undefined/);
}
{
  // `createGroup` alone inserts nothing — placement is the tree's job, which is what lets the tree
  // choose between the root and nested orderings.
  const list = createLinkedList();
  const orphan = createGroup({ id: 'orphan' }, undefined, list);
  assert.deepStrictEqual(list.toArray(), [], 'the markers exist but are unplaced');
  assert.strictEqual(orphan.getChildren().size, 0);
  assert.strictEqual(orphan.getParent(), undefined);

  // Its `insert` still works once a marker is in a list, because it inserts before the end marker.
  list.append(orphan.getStartMarker());
  list.append(orphan.getEndMarker());
  const item = { id: 'p' };
  orphan.insert(item);
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['orphan', 'p', 'orphan']);
}

// --- nodeGrouping: PARTIAL COVERAGE --------------------------------------------------------------
// PARTIAL. These two functions sit inside the layout and need a live `sizes` provider and a real
// grid arranger. The arranger IS real here; `sizes.box` is stubbed to a fixed 10x10 box, so the
// numbers below pin the *measurement and offset arithmetic* rather than any interaction with real
// node metrics. The layout-level behaviour (how a group node is placed and then expanded) belongs to
// the layout suites and is not reachable from here.
{
  const itemsById = {
    n1: { id: 'n1', x: 0, y: 0, lc: 2, c: 7, level: 3, col: 1 },
    n2: { id: 'n2', x: 20, y: 0, lc: 1, c: 7, level: 3, col: 1 },
  };
  const sizes = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };
  const arranged = arrangeGroupMembers(
    ['n1', 'n2'], itemsById, sizes, createGridArranger(0, 0), 'x', false);

  // Two members along x form one wide row, so their positions straddle the centre and the extent
  // ALONG the level is reported symmetrically as half the width either side.
  assert.deepStrictEqual(arranged.positions, [-5, 5]);
  assert.deepStrictEqual(arranged.extentsAlongLevel, { before: 10, after: 10 });
  // Between levels it is measured from the rebase origin and may be lopsided; here the row is flat
  // so it is not.
  assert.deepStrictEqual(arranged.extentsBetweenLevels, { before: 5, after: 5 });
  // Link counts are summed, since the pseudo-node stands in for all of them.
  assert.strictEqual(arranged.lc, 3);
  // Each member records its distance from the level line, rebased so the shallowest sits at zero.
  assert.strictEqual(itemsById.n1.offsetFromLevel, 0);
  assert.strictEqual(itemsById.n2.offsetFromLevel, 0);
}
{
  // THE REPAIR in `createGroupNode`: the artifact read `itemsById.arrange` and immediately
  // dereferenced `.c` off `undefined`, so this function could never have run. `"arrange"` decodes to
  // `memberIds[0]`, the first member, from which the pseudo-node inherits its hierarchy attributes.
  // Those three inherited fields are the pin.
  const itemsById = {
    n1: { id: 'n1', x: 0, y: 0, lc: 2, c: 7, level: 3, col: 1 },
    n2: { id: 'n2', x: 20, y: 0, lc: 1, c: 7, level: 3, col: 1 },
  };
  const sizes = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };
  const group = createGroupNode('grp', ['n1', 'n2'], itemsById, sizes, 'x', false, 6);

  assert.strictEqual(group.c, 7, 'component inherited from the first member');
  assert.strictEqual(group.level, 3);
  assert.strictEqual(group.col, 1);
  assert.strictEqual(group.id, 'grp');
  // The position is the MEAN of the members', so collapsing does not move the group as a whole.
  assert.strictEqual(group.x, 10);
  assert.strictEqual(group.y, 0);
  assert.strictEqual(group.fixed, false);
  assert.strictEqual(group.lc, 3);
  assert.deepStrictEqual(group.group, { ids: ['n1', 'n2'], positions: [-8, 8] });
  // Padding was applied: a squaring allowance was NOT given, so the full 6 is used and the members
  // sit further apart than in the unpadded arrangement above.
  assert.deepStrictEqual(group.extentsAlongLevel, { before: 13, after: 13 });
  // The radius is the diagonal of the two widest extents, giving the layout a circle that encloses
  // the block rather than a point.
  assert.ok(Math.abs(group.r - Math.sqrt(13 * 13 + 5 * 5)) < 1e-9);
}
{
  // A one-member group: positions collapse to a single zero, and the radius is still usable rather
  // than degenerate — floored away from zero by construction.
  const itemsById = { only: { id: 'only', x: 4, y: 9, lc: 0, c: 1, level: 2, col: 5 } };
  const sizes = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };
  const group = createGroupNode('solo', ['only'], itemsById, sizes, 'y', true, 0);

  assert.deepStrictEqual(group.group.positions, [0]);
  assert.strictEqual(group.x, 4, 'the mean of one is itself');
  assert.strictEqual(group.y, 9);
  assert.strictEqual(group.lc, 0);
  assert.ok(group.r >= 0.0001, 'the radius floor keeps a degenerate group usable');
  assert.ok(Math.abs(group.r - Math.sqrt(5 * 5 + 5 * 5)) < 1e-9);
  assert.strictEqual(group.level, 2);
}
{
  // `sizes.box` returning nullish falls back to the default dummy bounds rather than throwing, which
  // is what keeps a group of unmeasured nodes arrangeable.
  const itemsById = {
    n1: { id: 'n1', x: 0, y: 0, lc: 1, c: 0, level: 0, col: 0 },
    n2: { id: 'n2', x: 2, y: 0, lc: 1, c: 0, level: 0, col: 0 },
  };
  const arranged = arrangeGroupMembers(
    ['n1', 'n2'], itemsById, { box: () => null }, createGridArranger(0, 0), 'y', false);
  assert.strictEqual(arranged.lc, 2);
  assert.strictEqual(arranged.positions.length, 2);
  // Along the level is symmetric in the y case too — the asymmetry is only between levels.
  assert.strictEqual(arranged.extentsAlongLevel.before, arranged.extentsAlongLevel.after);
}

// --- cross-check: the measures agree with each other ---------------------------------------------
{
  // Independent measures over one graph must tell a consistent story. On the bridged triangles the
  // bridge endpoints are the only cut vertices, so they must top betweenness — and community
  // detection must still separate them, which is the interesting tension.
  const graph = bridgedTriangles();
  const scores = collect(done => betweenness(graph, { normalization: 'unnormalized' }, done));
  const ranked = Object.entries(scores).sort((left, right) => right[1] - left[1]).map(e => e[0]);
  assert.deepStrictEqual(ranked.slice(0, 2).sort(), ['a1', 'b1'], 'the bridge endpoints lead');
  assert.strictEqual(scores.a2, 0, 'a triangle peer is on no shortest path between others');

  // One component, but two communities: connectivity and modularity are answering different
  // questions, and both answers are pinned above.
  assert.strictEqual(components(graph, {}).length, 1);
  assert.strictEqual(clusters(graph, {}).length, 2);
  // Degree agrees with the construction: bridge endpoints have three links, peers two.
  assert.deepStrictEqual(weightedDegrees(graph, {}),
    { a1: 3, a2: 2, a3: 2, b1: 3, b2: 2, b3: 2 });
}

// Drain the promise-returning assertions collected from the `graphAnalysis` blocks. They are queued
// rather than awaited inline so a failure inside `.then` surfaces as a rejection here instead of
// being swallowed.
await Promise.all(asyncChecks);

console.log('suite-graph-analysis: all assertions passed');
