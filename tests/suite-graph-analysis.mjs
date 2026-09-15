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
  assert.deepStrictEqual(Object.keys(api.eigenCentrality({})).sort(), ['a', 'b', 'c']);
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

  // `findClusters` is the same computation without the condensed graph, and is idempotent.
  const direct = clustering.findClusters(radii, 1, 0);
  assert.strictEqual(direct.cc.countGroups(), 2);
  assert.deepStrictEqual([...direct.edgeStats], [deviation, mean]);
  assert.strictEqual(direct.separations.length, 12, 'one gap per Urquhart mesh edge');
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
  assert.ok(full.mesh.countEdges() >= urquhart.mesh.countEdges());
  assert.strictEqual(full.mesh.countVertices(), 4);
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
