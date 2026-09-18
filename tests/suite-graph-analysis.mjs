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

import { createGraphAnalysis, createNullGraphAnalysis } from '../src/graph-analysis/graphAnalysis.js';
import { createAnalysisCache, createAnalysisModel } from '../src/graph-analysis/analysisCache.js';
import { betweenness } from '../src/graph-analysis/betweenness.js';
import { eigenCentrality } from '../src/graph-analysis/eigenCentrality.js';
import { closeness, dijkstra, distances } from '../src/graph-analysis/shortestPath.js';
import { shortestPaths } from '../src/graph-analysis/shortestPaths.js';
import { linkIdsBetween, markLinks, neighbourLinks, neighbours } from '../src/graph-analysis/neighbours.js';
import { clusters, weightedDegrees } from '../src/graph-analysis/clusters.js';
import { Dbscan, dbscan } from '../src/core/dbscan.js';
import { createStandaloneAnalysis } from '../src/graph-analysis/standaloneAnalysis.js';
import { arrangeGroupMembers, createGroupNode } from '../src/graph-analysis/nodeGrouping.js';
import { createGroup, createGroupTree } from '../src/graph-analysis/groupTree.js';
import { createLinkedList } from '../src/graph-analysis/linkedList.js';

import { components } from '../src/graph-core/analysisGraph.js';
import { createEventBus } from '../src/core/events.js';
import { createGridArranger } from '../src/packing-core/gridArranger.js';
import { ConstantPropertyMap } from '../src/geometry/vertexArrays.js';
import { tensorFrom } from '../src/geometry/tensor.js';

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
  // AN ISOLATED NODE STILL GETS AN ADJACENCY BUCKET. `addAdjacency` creates buckets lazily, so every
  // connected node's bucket would exist without the seeding pass in `buildCache`; the empty `{}` for
  // a node with no links is the only thing that pass contributes, and it is what lets a caller
  // iterate `adjacency[id]` for any node without a presence check. Compared as a whole map, because
  // a missing key is exactly the difference.
  const withIsolate = createAnalysisModel(
    { a: { id: 'a' }, b: { id: 'b' }, d: { id: 'd' } },
    { ab: { id: 'ab', id1: 'a', id2: 'b' } },
    createEventBus(), null,
  );
  assert.deepStrictEqual(withIsolate.getCache({}).adjacency,
    { a: { b: ['ab'] }, b: { a: ['ab'] }, d: {} });
  // `findAdjacency` guards the first hop, so an id that is not in the graph answers rather than
  // throwing. Drop the guard and this line raises a TypeError instead of returning.
  assert.strictEqual(withIsolate.findAdjacency({}, 'nope', 'a'), undefined);
}
{
  // A LINK WHOSE BOTH ENDPOINTS ARE OUTSIDE `eachNode`. `addAdjacency` creates the missing buckets in
  // the order it is given them, and `buildCache` gives it `(id1, id2)`. Everywhere else that order is
  // invisible, because the pair shares one array and both buckets already exist from the node pass —
  // so `id1`/`id2` could be swapped at the call site with no effect on any value. Here neither bucket
  // exists yet, and the argument order becomes the KEY INSERTION ORDER of `adjacency` itself.
  //
  // Kept because callers do iterate `adjacency`: `hopDistances` in shortestPath.js walks it, and its
  // frontier order follows these keys.
  const danglingBoth = createAnalysisModel(
    { z: { id: 'z' } }, { ab: { id: 'ab', id1: 'a', id2: 'b' } }, createEventBus(), null,
  );
  assert.deepStrictEqual(Object.keys(danglingBoth.getCache({}).adjacency), ['z', 'a', 'b'],
    'buckets are created id1 first');
  assert.deepStrictEqual(danglingBoth.getCache({}).adjacency.a.b, ['ab']);
  assert.strictEqual(danglingBoth.getCache({}).adjacency.a.b, danglingBoth.getCache({}).adjacency.b.a);
}
{
  // TWO LOOPS ON ONE NODE. A single self-link cannot see the `if (!selfLinks[id])` guard, because
  // creating the bucket unconditionally gives the same answer when there is only ever one link to
  // put in it. With two, an unconditional reset keeps only the last.
  const twoLoops = createAnalysisModel(
    { a: { id: 'a' } },
    { aa1: { id: 'aa1', id1: 'a', id2: 'a' }, aa2: { id: 'aa2', id1: 'a', id2: 'a' } },
    createEventBus(), null,
  );
  assert.deepStrictEqual(twoLoops.getCache({}).selfAdjacency, { a: ['aa1', 'aa2'] });
  assert.deepStrictEqual(twoLoops.getCache({}).selfConnections, [['aa1', 'aa2']]);
  assert.deepStrictEqual(twoLoops.getCache({}).connections, [], 'a loop is not an edge');
}
{
  // COMBOS AND AGGREGATE LINKS. Every other fixture in this file is a plain graph, which leaves four
  // of `eachVisible`'s five clauses inert: nothing is a combo, nothing is an aggregate, nothing is an
  // aggregate's underlying link. This one item set exercises all of them, and each option value is
  // asserted rather than only the default, since the clauses are pairs of complementary tests.
  const mixed = () => createAnalysisModel({
    a: { id: 'a' }, b: { id: 'b' }, box: { id: 'box', _combo: true }, kid: { id: 'kid', parentId: 'box' },
  }, {
    ab: { id: 'ab', id1: 'a', id2: 'b' },
    agg: { id: 'agg', id1: 'a', id2: 'b', _isAggregate: true },
    und: { id: 'und', id1: 'a', id2: 'b', _parentAggregate: 'agg' },
  }, createEventBus(), null);
  const nodesUnder = opts => { const seen = []; mixed().eachNode(opts, n => seen.push(n.id)); return seen; };
  const linksUnder = opts => { const seen = []; mixed().eachLink(opts, l => seen.push(l.id)); return seen; };

  // `combos: 'toplevel'` keeps the combo itself and drops its child; `'underlying'` is the mirror
  // image — the child, not the combo. `'all'` keeps both. So the two flags are independent, and
  // inverting either test moves a different id.
  assert.deepStrictEqual(nodesUnder({ all: false, combos: 'toplevel' }), ['a', 'b', 'box']);
  assert.deepStrictEqual(nodesUnder({ all: false, combos: 'underlying' }), ['a', 'b', 'kid']);
  assert.deepStrictEqual(nodesUnder({ all: false, combos: 'all' }), ['a', 'b', 'box', 'kid']);

  // Link aggregation is an either/or: `underlying` (the default) takes the constituent link and drops
  // the aggregate, `toplevel` the reverse. Neither ever yields both.
  assert.deepStrictEqual(linksUnder({ combos: 'all', aggregateLinks: 'underlying' }), ['ab', 'und']);
  assert.deepStrictEqual(linksUnder({ combos: 'all', aggregateLinks: 'toplevel' }), ['ab', 'agg']);

  // And the same two decisions reach the cache, where `getCache`'s OWN defaults apply — `eachNode`
  // above was handed explicit options, so this is the only place the default `combos: 'toplevel'` and
  // `aggregateLinks: 'underlying'` are observable.
  const model = mixed();
  assert.deepStrictEqual(Object.keys(model.getCache({}).vertices), ['a', 'b', 'box']);
  assert.deepStrictEqual(model.getCache({}).connections, [['ab', 'und']]);
  assert.deepStrictEqual(model.getCache({ aggregateLinks: 'toplevel' }).connections, [['ab', 'agg']]);

  // `combos` is part of the memoisation key, and this is the fixture that can prove it: two option
  // sets differing only in `combos` describe genuinely different graphs, so sharing one cache entry
  // between them would hand back the wrong vertex set.
  assert.notStrictEqual(model.getCache({ combos: 'toplevel' }), model.getCache({ combos: 'all' }));
  assert.deepStrictEqual(Object.keys(model.getCache({ combos: 'all' }).vertices),
    ['a', 'b', 'box', 'kid']);
}
{
  // `buildCache` HAS ITS OWN AGGREGATE SKIP, and through `createAnalysisModel` it is unreachable:
  // `eachVisible` has already dropped aggregate links before `buildCache` sees them. It is only live
  // for a caller that builds a cache over its own unfiltered iterator — which `createAnalysisCache`
  // is exported to allow, and which the memoisation block below does. So the skip is pinned here,
  // directly, rather than through the adapter.
  const rawNodes = { a: { id: 'a' }, b: { id: 'b' } };
  const rawLinks = {
    ab: { id: 'ab', id1: 'a', id2: 'b' },
    agg: { id: 'agg', id1: 'a', id2: 'b', _isAggregate: true },
  };
  const direct = createAnalysisCache(
    (opts, visit) => Object.values(rawLinks).forEach(visit),
    (opts, visit) => Object.values(rawNodes).forEach(visit),
    () => rawLinks,
  );
  assert.deepStrictEqual(direct.getCache({ aggregateLinks: 'underlying' }).connections, [['ab']],
    'the aggregate is skipped in favour of its underlying link');
  assert.deepStrictEqual(direct.getCache({ aggregateLinks: 'toplevel' }).connections, [['ab', 'agg']],
    'and kept when the caller asked for aggregates');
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
  const onBus = [];
  bus.on('progress', event => onBus.push(event));
  const model = createAnalysisModel({ a: { id: 'a' }, b: { id: 'b' } }, {}, bus, handlers);

  const seen = [];
  let finished = false;
  model.asyncEachNode({}, 'label', (node, done) => { seen.push(node.id); done(); },
    () => { finished = true; });

  assert.strictEqual(finished, true, 'small graphs never yield, so this is synchronous');
  assert.deepStrictEqual(seen, ['a', 'b']);
  assert.deepStrictEqual(fired, [['progress', 'label', 0], ['progress', 'label', 1]]);
  // The reporter writes to BOTH sinks, and with no subscriber on the bus the `events.fire` call could
  // be deleted without the handler list above noticing. Subscribed, so it cannot.
  assert.deepStrictEqual(onBus, [
    { task: 'label', progress: 0 }, { task: 'label', progress: 1 },
  ]);
}
{
  // THE YIELD. Every other fixture in this file has a handful of nodes, so `shouldYield` is false
  // throughout and `asyncEachNode` runs to completion inside the call — which means the slice size,
  // the counter reset, the mid-run progress fraction and the choice of `advance` over `step` as the
  // continuation are all unobservable above. 1200 nodes makes them observable.
  //
  // The count-based clause fires when `sinceYield++` exceeds 500, i.e. after 501 nodes, then again
  // 501 later; the time clause cannot fire, since 1200 trivial callbacks take nothing like 700ms. So
  // the fractions are exactly 0, 500/1200, 1002/1200 and 1 — four reports, and the run is genuinely
  // suspended twice rather than merely reporting that it was.
  const nodes = {};
  for (let at = 0; at < 1200; at++) nodes[`n${at}`] = { id: `n${at}` };
  const bus = createEventBus();
  const busProgress = [];
  bus.on('progress', event => busProgress.push(event.progress));
  const model = createAnalysisModel(nodes, {}, bus, { trigger: () => {} });

  let visited = 0;
  let finished = false;
  model.asyncEachNode({}, 'big', (node, done) => { visited++; done(); }, () => { finished = true; });
  // Suspended at the first slice boundary: 501 nodes done, and NOT complete. A continuation that
  // skipped the yield check would have finished all 1200 before this line.
  assert.strictEqual(finished, false, 'a large graph yields rather than blocking');
  assert.strictEqual(visited, 501, 'the first slice is 501 nodes, not 500');

  // Drained through `asyncChecks` like the rest: the resumption happens on the macrotask queue, so
  // this yields to it until the walk reports completion rather than guessing at a delay.
  const settle = async () => {
    for (let tick = 0; tick < 500 && !finished; tick++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  };
  asyncChecks.push(settle().then(() => {
    assert.strictEqual(finished, true, 'and resumes to completion');
    assert.strictEqual(visited, 1200);
    // Exact list: an unreset counter would yield on every node after the first slice and produce
    // hundreds of entries; an inverted fraction would report 1200/500 rather than 500/1200.
    assert.deepStrictEqual(busProgress, [0, 500 / 1200, 1002 / 1200, 1]);
  }));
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
  // UNSORTED, deliberately. `closestQueuedIndex` breaks a distance tie with `<=`, i.e. in favour of
  // the LAST minimum in the queue, so `y` is settled before `x` and reaches `t` first. Weakening
  // that to `<` still yields a correct minimum and correct distances — the only trace it leaves
  // anywhere in the observable output is this order. Sorting it away, as the line above does, makes
  // the tie-break direction untestable.
  assert.deepStrictEqual(result.previous.t.map(entry => entry.id), ['y', 'x'],
    'the later of two tied nodes settles first');
}
{
  // Unreachable nodes are omitted from `distances` rather than reported as Infinity, and asking
  // about an absent id is an error rather than an empty answer.
  const disconnected = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'cd', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(distances(disconnected, 'a', {}), { a: 0, b: 1 });
  // THE `Infinity` BREAK, from the raw `dijkstra` rather than through `distances`, which filters
  // non-finite entries out and so cannot see it. Without the break an unreachable node is still
  // popped and relaxed: `Infinity + weight === Infinity` satisfies the tie branch, so `addRoute`
  // invents a predecessor list for nodes that were never reached. The distances stay right; only
  // `previous` records it. Compared as a whole map, since an entry holding `undefined` and an entry
  // holding a route array are what has to be distinguished here.
  const raw = dijkstra(disconnected, 'a', { all: false, combos: 'toplevel', direction: 'any' });
  assert.deepStrictEqual(raw.distance, { a: 0, b: 1, c: Infinity, d: Infinity });
  assert.deepStrictEqual(raw.previous, {
    a: undefined, b: [{ id: 'a', links: ['ab'] }], c: undefined, d: undefined,
  }, 'unreachable nodes acquire no routes');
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
  // A LONE NODE UNDER `chart`. The normalisation is gated on `nodeCount > 1`, and the guard is not
  // cosmetic: `chart`'s factor is `(reachable - 1) ** 2 / (nodeCount - 1)`, which for a single node
  // is 0/0 = NaN. Relax the guard to `> 0` and this becomes `{ solo: NaN }`, so 0 here is the only
  // assertion in the file that can see the boundary rather than a plausible-looking zero.
  assert.deepStrictEqual(collect(done => closeness(modelOf(['solo'], []), { normalization: 'chart' }, done)),
    { solo: 0 });
}
{
  // MODE DETECTION UNDER A DIRECTED QUERY, which `detectMode`'s link scan exists for and which the
  // `a2`-only two-node fixture above cannot see: there both scorers agree, because the only finite
  // distance either node has is to itself.
  //
  // One component, every link directed, `direction: 'from'`. The scan finds a directed link and
  // reports `disconnected`, so the score sums RECIPROCALS: `a` reaches b at 1 and c at 2, giving
  // 1 + 1/2. Were the scan to report `connected` the sum would be inverted once instead, 1/3.
  const chain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a2: true },
  ]);
  assert.deepStrictEqual(
    collect(done => closeness(chain, { direction: 'from', normalization: 'unnormalized' }, done)),
    { a: 1.5, b: 1, c: 0 }, 'reciprocals, not one inversion of the total');

  // DOUBLE-HEADED links. `isUndirectedLink` asks for the absence of BOTH arrowheads, and only a link
  // with both present separates that from the absence of either: here every link is traversable in
  // both directions, yet none of them is undirected, so the mode is still `disconnected`. Drop the
  // two negations and every link reads as undirected, the scan falls through to `connected`, and
  // `a` becomes 1/3 instead. Reachability is identical in both, so only the scorer choice moves.
  const bidirectional = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a1: true, a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a1: true, a2: true },
  ]);
  assert.deepStrictEqual(
    collect(done => closeness(bidirectional, { direction: 'from', normalization: 'unnormalized' }, done)),
    { a: 1.5, b: 2, c: 1.5 }, 'two arrowheads is not the same as none');

  // An empty `mode` survives `applyDefaults` (which only substitutes null and undefined), so the
  // `mode || 'auto'` fallback in `assertMode` is the only thing between it and a TypeError from the
  // pattern test. Same answer as the default call, which is what "falls back to auto" means.
  assert.deepStrictEqual(
    collect(done => closeness(pathGraph(), { mode: '', normalization: 'unnormalized' }, done)),
    { a: 1 / 6, b: 0.25, c: 0.25, d: 1 / 6 });
}
{
  // THE TWO SEARCHES ARE NOT INTERCHANGEABLE. `searchKind` picks `regular` (a hop-count BFS over the
  // raw adjacency) only when there is no weight AND no direction; otherwise dijkstra. The suite's
  // other unweighted graphs cannot tell them apart, because unit weights make dijkstra a hop count.
  //
  // This fixture can: the link's far endpoint is hidden, so `eachNode` never yields it, but
  // `buildCache` still creates an adjacency entry for it while walking the visible link. The BFS
  // walks adjacency and therefore reaches it at depth 1; dijkstra seeds `distance` from `eachNode`
  // and therefore never assigns it one. So the unweighted call scores `a` at 1 and the weighted call
  // at 0 over the same topology. Recorded as found — it is a genuine divergence between the two
  // formulations, and it is what makes the `&&` in `usesWeights` load-bearing.
  const hiddenEndpoint = createAnalysisModel(
    { a: { id: 'a' }, b: { id: 'b', hi: true } },
    { ab: { id: 'ab', id1: 'a', id2: 'b' } },
    createEventBus(), null,
  );
  assert.deepStrictEqual(
    collect(done => closeness(hiddenEndpoint, { normalization: 'unnormalized' }, done)),
    { a: 1 }, 'the hop BFS reaches the hidden endpoint through adjacency');
  assert.deepStrictEqual(
    collect(done => closeness(hiddenEndpoint, { value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 0 }, 'dijkstra only knows the nodes `eachNode` yielded');
}
{
  // `traversal.all` is copied out of `settings` AFTER `normaliseAllFlag`, and the dijkstra search is
  // handed `traversal`, not `settings`. So the copy is what lets `all: true` widen the search rather
  // than only the node list: pin it to false and `c` drops out of every distance map while still
  // counting towards `nodeCount`, moving all three scores.
  const withHidden = createAnalysisModel(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c', hi: true } },
    {
      ab: { id: 'ab', id1: 'a', id2: 'b', d: { cost: 1 } },
      bc: { id: 'bc', id1: 'b', id2: 'c', d: { cost: 1 } },
    },
    createEventBus(), null,
  );
  assert.deepStrictEqual(distances(withHidden, 'a', { all: true, value: 'cost' }), { a: 0, b: 1, c: 2 });
  assert.deepStrictEqual(
    collect(done => closeness(withHidden, { all: true, value: 'cost', normalization: 'unnormalized' }, done)),
    { a: 1 / 3, b: 0.5, c: 1 / 3 });
}
{
  // THE `disconnected` SCORER SUMS RECIPROCALS, and every disconnected fixture above puts every
  // reachable node exactly one hop away — where 1/d and d are the same number, so the reciprocal is
  // inert. A three-node component alongside an isolate fixes that: `a` reaches b at 1 and c at 2, so
  // the score is 1 + 1/2 = 1.5 rather than the 3 a distance sum would give.
  const twoComponents = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
  ]);
  assert.deepStrictEqual(
    collect(done => closeness(twoComponents, { normalization: 'unnormalized' }, done)),
    { a: 1.5, b: 2, c: 1.5, d: 0 });

  // And it separates the two normalisations, which every other fixture here collapses: `component`
  // scales by reachable-1 (=2 for `a`), `chart` by (reachable-1)**2/(nodeCount-1) (=4/3). On a single
  // full component those coincide, which is why the squaring needs a graph that is not one.
  assert.deepStrictEqual(collect(done => closeness(twoComponents, {}, done)),
    { a: 3, b: 4, c: 3, d: 0 });
  assert.deepStrictEqual(collect(done => closeness(twoComponents, { normalization: 'chart' }, done)),
    { a: 2, b: 8 / 3, c: 2, d: 0 });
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

  // THE RAW RESULT, UNSORTED AND UNNORMALISED. `consistent: true` is the default and the seed is a
  // literal in the module, so the whole trial sequence is fixed — which makes the bookkeeping order
  // of `activeCommunities` and of each community's members reproducible output, not noise.
  //
  // Pinning it is what makes the trial machinery testable at all. The normalised comparison above is
  // invariant under a different seed, a different trial budget, a different perturbation threshold,
  // a scatter that runs in the wrong half, an unsnapshotted scatter, and a link scan that records
  // only one direction — every one of those still cuts the bridge, and all of them change this line.
  //
  // THIS LINE MOVED WHEN A PORT ERROR IN `createSeededRandom` WAS REVERSED, and that is the best
  // evidence the reversal mattered. It read `[['b2', 'b3', 'b1'], ['a1', 'a3', 'a2']]` while
  // `coreUtils.createSeededRandom` carried an added `Math.floor` on the second term of artifact:465.
  // The artifact truncates neither term, the two streams diverge from the first draw, and both callers
  // seed with `CONSISTENT_SEED` — so the trial trajectory here is different, both in which community
  // is found first and in each community's member order. Everything this assertion was written to
  // catch it still catches; the partition it lands on is unchanged, which is why the normalised
  // comparison above did not move.
  assert.deepStrictEqual(clusters(graph, {}), [['a1', 'a3', 'a2'], ['b1', 'b2', 'b3']],
    'the seeded trajectory, not just the partition it lands on');
}
{
  // THE RESOLUTION LADDER, at four points rather than the two endpoints. `factor` is cubed and
  // divided by 125, so the curve is sharply non-linear and the interior values are where a wrong
  // divisor or a squared-instead-of-cubed term shows. Each step is a strictly finer partition.
  const graph = bridgedTriangles();
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 1 })),
    [['a1', 'a2', 'a3', 'b1', 'b2', 'b3']], 'barely any penalty: everything merges');
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 3 })),
    [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']]);
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 7 })),
    [['a1'], ['a2', 'a3'], ['b1'], ['b2', 'b3']], 'the bridge endpoints split off first');
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 10 })),
    [['a1'], ['a2'], ['a3'], ['b1'], ['b2'], ['b3']]);

  // The clamp is two-sided, and both sides are asserted against a value INSIDE the range rather than
  // against each other: 40 must behave as 10, and -3 as 0.
  assert.deepStrictEqual(normalisedClusters(clusters(graph, { factor: 40 })),
    [['a1'], ['a2'], ['a3'], ['b1'], ['b2'], ['b3']], 'clamped down to 10');
  const split = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b' }, { id: 'cd', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(normalisedClusters(clusters(split, { factor: -3 })), [['a', 'b'], ['c', 'd']],
    'clamped up to 0, and disconnected parts still cannot merge');
}
{
  // WEIGHTS. Every other clusters fixture is unweighted, which makes `linkValue`, `totalWeight`,
  // `nodeStrength` and every weight term in `moveGain` inert — the same two triangles come back
  // whatever the arithmetic does with a weight of 1. Here the bridge carries 50 against the
  // triangles' 1 apiece, and the answer INVERTS: the two bridge endpoints become a community of
  // their own and each triangle loses its hub.
  const weighted = () => modelOf(['a1', 'a2', 'a3', 'b1', 'b2', 'b3'], [
    { id: 'a12', id1: 'a1', id2: 'a2', d: { w: 1 } }, { id: 'a13', id1: 'a1', id2: 'a3', d: { w: 1 } },
    { id: 'a23', id1: 'a2', id2: 'a3', d: { w: 1 } },
    { id: 'b12', id1: 'b1', id2: 'b2', d: { w: 1 } }, { id: 'b13', id1: 'b1', id2: 'b3', d: { w: 1 } },
    { id: 'b23', id1: 'b2', id2: 'b3', d: { w: 1 } },
    { id: 'bridge', id1: 'a1', id2: 'b1', d: { w: 50 } },
  ]);
  assert.deepStrictEqual(normalisedClusters(clusters(weighted(), { value: 'w' })),
    [['a1', 'b1'], ['a2', 'a3'], ['b2', 'b3']], 'the heavy bridge is the strongest tie in the graph');
  // Same topology, weights ignored: back to the triangles. So the two answers cannot both come from
  // a `linkValue` that returns a constant.
  assert.deepStrictEqual(normalisedClusters(clusters(weighted(), {})),
    [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']]);
  assert.deepStrictEqual(normalisedClusters(clusters(weighted(), { value: 'w', factor: 3 })),
    [['a1', 'a2', 'a3', 'b1', 'b2', 'b3']]);
  assert.deepStrictEqual(normalisedClusters(clusters(weighted(), { value: 'w', factor: 40 })),
    [['a1'], ['a2', 'a3'], ['b1'], ['b2', 'b3']], 'weighted, the hubs are the last to give way');

  // `value` naming a field NO link carries falls back to 1 per link rather than to NaN, so it agrees
  // with the unweighted call. Loosen `opts.value && link.d` to an `||` and this throws instead.
  assert.deepStrictEqual(normalisedClusters(clusters(bridgedTriangles(), { value: 'nosuchfield' })),
    [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']]);
}
{
  // PARALLEL LINKS accumulate into one pair weight — three links between `a` and `b` make that pair
  // three times as strong as the single `b-c` link. At `factor: 10`, where every OTHER graph in this
  // file collapses to singletons, the doubled pairs survive as pairs.
  const parallel = () => modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab1', id1: 'a', id2: 'b' }, { id: 'ab2', id1: 'a', id2: 'b' }, { id: 'ab3', id1: 'b', id2: 'a' },
    { id: 'bc', id1: 'b', id2: 'c' },
    { id: 'cd1', id1: 'c', id2: 'd' }, { id: 'cd2', id1: 'd', id2: 'c' },
  ]);
  assert.deepStrictEqual(normalisedClusters(clusters(parallel(), { factor: 10 })),
    [['a', 'b'], ['c', 'd']], 'accumulated pair weights beat the maximum resolution');
  // Note `ab3` is written b->a while `ab1`/`ab2` are a->b: the pair weight is direction-agnostic, so
  // all three land in the same bucket.
  assert.deepStrictEqual(weightedDegrees(parallel(), {}), { a: 3, b: 4, c: 3, d: 2 });
}
{
  // A SPARSE WEIGHTED GRAPH with unequal communities, including a singleton. The perturbation moves
  // only fire on a few per cent of trials and only matter when there is somewhere to move to, so a
  // graph that settles immediately (two triangles) never exercises `scatterCommunity`'s guards. This
  // one does: relax the `count === 1 ||` short circuit either way and `n4` stops being on its own.
  const sparse = modelOf(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'], [
    { id: 'l0', id1: 'n0', id2: 'n1', d: { w: 2 } }, { id: 'l1', id1: 'n0', id2: 'n5', d: { w: 2 } },
    { id: 'l2', id1: 'n1', id2: 'n6', d: { w: 3 } }, { id: 'l3', id1: 'n2', id2: 'n6', d: { w: 3 } },
    { id: 'l4', id1: 'n3', id2: 'n5', d: { w: 3 } }, { id: 'l5', id1: 'n3', id2: 'n6', d: { w: 3 } },
    { id: 'l6', id1: 'n5', id2: 'n6', d: { w: 1 } },
  ]);
  // BOTH OF THESE MOVED WHEN THE `createSeededRandom` PORT ERROR WAS REVERSED, and unlike the
  // trajectory snapshot above, **the partition itself changed** — four communities became three:
  //
  //   floored port (Schrage)     [['n0','n1'], ['n2','n6'], ['n3','n5'], ['n4']]
  //   artifact:465 (as written)   [['n0','n3','n5'], ['n1','n2','n6'], ['n4']]
  //
  // This is the honest cost of the reversal and the reason it is worth stating loudly: `clusters` is a
  // stochastic modularity search, this fixture was chosen precisely because its perturbation moves fire
  // and matter, and a different random stream therefore finds a different local optimum. The new
  // partition is the one the artifact's own generator produces, which is the only correctness criterion
  // this project has. Both are defensible modularity-wise (internal weight 5 and 6 against a 1-weight
  // bridge), so nothing here says the old answer was wrong — only that it was not the library's.
  //
  // `n4` stays a singleton in both, so the `count === 1 ||` short circuit this fixture exists to
  // exercise is still exercised in the same direction.
  assert.deepStrictEqual(normalisedClusters(clusters(sparse, { value: 'w' })),
    [['n0', 'n3', 'n5'], ['n1', 'n2', 'n6'], ['n4']]);
  assert.deepStrictEqual(clusters(sparse, { value: 'w' }),
    [['n4'], ['n5', 'n3', 'n0'], ['n6', 'n2', 'n1']], 'bookkeeping order, seeded');
  // `n4` is isolated, so `weightedDegrees` scores it zero while its neighbours carry real weight.
  assert.deepStrictEqual(weightedDegrees(sparse, { value: 'w' }),
    { n0: 4, n1: 5, n2: 3, n3: 6, n4: 0, n5: 6, n6: 10 });
}
{
  // A WEIGHT-BEARING CHAIN where the middle link is the weak one, so the cut is in the middle and the
  // ordering of the two pairs in the raw result is decided by the trial sequence.
  const chain = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 10 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 1 } },
    { id: 'cd', id1: 'c', id2: 'd', d: { w: 10 } },
  ]);
  assert.deepStrictEqual(normalisedClusters(clusters(chain, { value: 'w' })), [['a', 'b'], ['c', 'd']]);
  assert.deepStrictEqual(clusters(chain, { value: 'w' }), [['d', 'c'], ['b', 'a']]);
}
{
  // AGGREGATE LINKS reach `clusters` through its own `aggregateLinks` default, which no other
  // assertion here can see. The aggregate `b-c` carries 60 and its underlying link carries 1: under
  // the default `underlying` the b-c tie is the weakest in the graph and everything merges, while
  // asking for `toplevel` makes it the strongest and splits the graph in two.
  const aggregated = () => createAnalysisModel({
    a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' }, d: { id: 'd' },
  }, {
    ab: { id: 'ab', id1: 'a', id2: 'b', d: { w: 1 } },
    agg: { id: 'agg', id1: 'b', id2: 'c', _isAggregate: true, d: { w: 60 } },
    und: { id: 'und', id1: 'b', id2: 'c', _parentAggregate: 'agg', d: { w: 1 } },
    cd: { id: 'cd', id1: 'c', id2: 'd', d: { w: 1 } },
    ad: { id: 'ad', id1: 'a', id2: 'd', d: { w: 30 } },
  }, createEventBus(), null);
  assert.deepStrictEqual(normalisedClusters(clusters(aggregated(), { value: 'w', factor: 2 })),
    [['a', 'b', 'c', 'd']], 'default: the underlying link, weight 1');
  assert.deepStrictEqual(
    normalisedClusters(clusters(aggregated(), { value: 'w', factor: 2, aggregateLinks: 'toplevel' })),
    [['a', 'd'], ['b', 'c']], 'the aggregate, weight 60');
  assert.deepStrictEqual(weightedDegrees(aggregated(), { value: 'w' }), { a: 31, b: 2, c: 2, d: 31 });
  assert.deepStrictEqual(weightedDegrees(aggregated(), { value: 'w', aggregateLinks: 'toplevel' }),
    { a: 31, b: 61, c: 61, d: 31 });
}
{
  // A LINK TO A NODE THE OPTIONS EXCLUDE. `clusters` forces `combos: 'toplevel'`, which drops a
  // combo's children from the node pass while `eachLink` still yields a link that ends on one — so
  // the link scan indexes an undefined endpoint and throws. Recorded as found rather than defended:
  // it is the observable consequence of the forced override, and relaxing that override to `all`
  // makes this call succeed instead. The message distinguishes a read of the missing index from a
  // write to it, which is what separates this from a swapped-endpoint scan.
  const withChild = () => createAnalysisModel({
    a: { id: 'a' }, b: { id: 'b' }, box: { id: 'box', _combo: true }, kid: { id: 'kid', parentId: 'box' },
  }, {
    ab: { id: 'ab', id1: 'a', id2: 'b' }, kb: { id: 'kb', id1: 'kid', id2: 'b' },
  }, createEventBus(), null);
  assert.throws(() => clusters(withChild(), {}), /Cannot read properties of undefined/);
  // `weightedDegrees` forces the same override but reads adjacency rather than indexing it, so it
  // answers for the top level only — and passing `combos: 'all'` cannot widen it.
  assert.deepStrictEqual(weightedDegrees(withChild(), {}), { a: 1, b: 2, box: 0 });
  assert.deepStrictEqual(weightedDegrees(withChild(), { combos: 'all' }), { a: 1, b: 2, box: 0 },
    'the override wins over the caller');
}
{
  // DIRECTED weighted degree. Direction is the one option whose effect is invisible on every
  // undirected fixture in this file: `linkWeight` only follows a link when an arrowhead points the
  // right way, and it takes the endpoints in a fixed order. Swap them and `from` becomes `to`.
  const directed = () => modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true, d: { w: 3 } },
    { id: 'bc', id1: 'b', id2: 'c', a2: true, d: { w: 4 } },
  ]);
  assert.deepStrictEqual(weightedDegrees(directed(), { direction: 'from' }), { a: 1, b: 1, c: 0 });
  assert.deepStrictEqual(weightedDegrees(directed(), { direction: 'to' }), { a: 0, b: 1, c: 1 });
  assert.deepStrictEqual(weightedDegrees(directed(), { direction: 'from', value: 'w' }),
    { a: 3, b: 4, c: 0 }, 'out-weight');
  assert.deepStrictEqual(weightedDegrees(directed(), { direction: 'to', value: 'w' }),
    { a: 0, b: 3, c: 4 }, 'in-weight');
  assert.deepStrictEqual(weightedDegrees(directed(), {}), { a: 1, b: 2, c: 1 },
    'and `any` counts both ends');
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

// =================================================================================================
// SECOND MUTATION PASS (fragment: tests/mutation-fragments/graph-analysis-2.md)
//
// Everything below was added to kill survivors from a mutant sweep over neighbours.js,
// nodeGrouping.js, eigenCentrality.js, groupTree.js, linkedList.js, shortestPaths.js and
// standaloneAnalysis.js. Each block names the assertion weakness it repairs. Values were probed from
// this port and transcribed, exactly as for the original blocks.
// =================================================================================================

/** Nodes with arbitrary flags, for the fixtures that need hidden items, combos or aggregates. */
const rawModel = (nodes, linkDefs) => createAnalysisModel(
  nodes,
  Object.fromEntries(linkDefs.map(link => [link.id, { ...link }])),
  createEventBus(),
  null,
);

/** Score maps compared entry-by-entry, for the stochastic-but-converged eigenvector. */
const assertScoresClose = (actual, expected, tolerance = 1e-6) => {
  assert.deepStrictEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  Object.keys(expected).forEach(id => {
    assert.ok(Math.abs(actual[id] - expected[id]) < tolerance,
      `${id}: expected ~${expected[id]}, got ${actual[id]}`);
  });
};

// --- neighbours, second pass ----------------------------------------------------------------------
{
  // `a1` ARROWHEADS. Every directed fixture above sets only `a2`, which leaves the second half of
  // `hasArrowAt` — `link.a1 && link.id1 === id` — untested: the `a2` clause alone answered every
  // query, so the `a1` clause could name either endpoint, or be deleted, without a failure.
  //
  // With the arrow at `id1` the direction sense reverses relative to the `a2` fixture: `from` now
  // walks towards `a`, not `c`.
  const a1chain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a1: true },
    { id: 'bc', id1: 'b', id2: 'c', a1: true },
  ]);
  assert.deepStrictEqual(neighbours(a1chain, 'b', { direction: 'from' }),
    { nodes: ['a'], links: ['ab'] });
  assert.deepStrictEqual(neighbours(a1chain, 'b', { direction: 'to' }),
    { nodes: ['c'], links: ['bc'] });

  // AN UNDECORATED LINK IS FOLLOWABLE IN NEITHER DIRECTION. `hasArrowAt` tests the flag *and* the
  // endpoint; dropping the flag test leaves `link.id2 === id`, which is true for every link's own
  // second endpoint, so a plain graph would become fully traversable under `direction: 'from'`.
  const plain = modelOf(['a', 'b'], [{ id: 'ab', id1: 'a', id2: 'b' }]);
  assert.deepStrictEqual(neighbours(plain, 'a', { direction: 'from' }), { nodes: [], links: [] });
  assert.deepStrictEqual(neighbours(plain, 'a', { direction: 'to' }), { nodes: [], links: [] });
  assert.deepStrictEqual(neighbours(plain, 'b', { direction: 'from' }), { nodes: [], links: [] });
}
{
  // DIRECTION ON A *LINK* SEED, which is the mirror-image rule of GAPS.md §5 and was previously
  // exercised only at `direction: 'any'` — the one value that returns before either arrow test.
  //
  // `ab` points at `b`. From the link seed, `from` yields `a` and `to` yields `b`: the opposite of
  // the node-seed rule, which is the preserved inconsistency. Pinned in both directions so the
  // mirror cannot be "corrected" silently, and swapping the two arguments now fails.
  const dchain = modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', a2: true },
    { id: 'bc', id1: 'b', id2: 'c', a2: true },
  ]);
  assert.deepStrictEqual(neighbours(dchain, 'ab', { direction: 'from' }),
    { nodes: ['a'], links: [] }, 'PRESERVED MIRROR: a link seed`s `from` is the far endpoint');
  assert.deepStrictEqual(neighbours(dchain, 'ab', { direction: 'to' }), { nodes: ['b'], links: [] });
  // An unrecognised direction permits no endpoint either, so the default `return false` is live on
  // this side too.
  assert.deepStrictEqual(neighbours(dchain, 'ab', { direction: 'sideways' }),
    { nodes: [], links: [] });

  // A LINK SEED OVER TWO HOPS. `reachEndpoint` marks the seed link visited even though it never adds
  // it to `foundLinks`; without that mark the second hop would rediscover `ab` from `b` and report
  // it, so the "seed link is absent from `links`" note above only holds for `hops: 1`.
  assert.deepStrictEqual(neighbours(dchain, 'ab', { hops: 2 }),
    { nodes: ['b', 'a', 'c'], links: ['bc'] }, 'the seed link stays out of `links` at hop 2 too');
}
{
  // `reachEndpoint`'s `visited[endpointId]` GUARD, which decides how much of the seed bookkeeping
  // gets done. It is genuinely observable, but only in one shape: three loops on a single node, two
  // of them seeded, over two hops.
  //
  // Seeding `aa1` visits the endpoint `a` twice (a loop's two endpoints are the same node) and marks
  // `aa1` visited. Seeding `aa2` then hits the guard on the FIRST call, and returns *before*
  // `visited[link.id] = true` — so `aa2` is never marked. Hop two expands `a` as a node, walks its
  // self-link list, and picks up `aa2` and `aa3` but not `aa1`. Drop the guard and `aa2` gets marked
  // after all, so it is missing from the result. This was found by a differential sweep over 220
  // random graphs after an equivalence argument for the guard turned out to be wrong.
  const loops = modelOf(['a'], [
    { id: 'aa1', id1: 'a', id2: 'a' },
    { id: 'aa2', id1: 'a', id2: 'a' },
    { id: 'aa3', id1: 'a', id2: 'a' },
  ]);
  assert.deepStrictEqual(neighbours(loops, ['aa1', 'aa2'], { hops: 1 }),
    { nodes: ['a'], links: [] }, 'hop one records endpoints only');
  assert.deepStrictEqual(neighbours(loops, ['aa1', 'aa2'], { hops: 2 }),
    { nodes: ['a'], links: ['aa2', 'aa3'] },
    'the second seed escaped being marked visited, so hop two rediscovers it');
  assert.deepStrictEqual(neighbours(loops, ['aa1', 'aa2', 'aa3'], { hops: 2 }),
    { nodes: ['a'], links: ['aa2', 'aa3'] });
}
{
  // MUTUALLY-CONNECTED SEEDS. `reachLink`'s backfill (`destination in seeds` -> also record
  // `origin`) exists so a pair of adjacent seeds both appear in the result. Every earlier fixture
  // passed a single seed, where the branch is unreachable, so it could be deleted for free.
  //
  // Seeds `b` and `c` are adjacent: expanding `b` reaches the seed `c`, which pulls `b` back in.
  // Without the backfill `b` is missing; the seeds themselves are otherwise never reported, as the
  // `a`/`c` case below shows.
  const model = pathGraph();
  assert.deepStrictEqual(neighbours(model, ['b', 'c'], {}),
    { nodes: ['a', 'c', 'b', 'd'], links: ['ab', 'bc', 'cd'] });
  assert.deepStrictEqual(neighbours(pathGraph(), ['a', 'c'], {}),
    { nodes: ['b', 'd'], links: ['ab', 'bc', 'cd'] }, 'non-adjacent seeds are not reported');
}
{
  // A SUFFIXED SEED. Sub-ids reach the graph as `id\u2704suffix`, and a seed carrying one resolves
  // to its base node. `toIdLookup` has already stripped the suffix by the time the frontier is
  // built, so `neighbours`'s own `idWithoutSuffix` in the presence check is redundant — this pins
  // the *behaviour* (a suffixed seed is accepted and expands as its base) rather than the call.
  const model = pathGraph();
  assert.deepStrictEqual(neighbours(model, `a${'\u2704'}sub`, {}), { nodes: ['b'], links: ['ab'] });
}
{
  // HIDDEN ITEMS AND `all`. Every other neighbours fixture is fully visible, so `settings.all`
  // could be defaulted either way with no failure — and `neighbourLinks`/`linkIdsBetween` are
  // documented as working over the whole graph, which was equally untested.
  //
  // The link is hidden, not the node: `eachVisible` filters links on their own `hi`, so this is the
  // only shape that separates the two flags.
  const hiddenLink = rawModel(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
    [{ id: 'ab', id1: 'a', id2: 'b' }, { id: 'ac', id1: 'a', id2: 'c', hi: true }],
  );
  assert.deepStrictEqual(neighbours(hiddenLink, 'a', {}), { nodes: ['b'], links: ['ab'] },
    'the hidden link is not traversable by default');
  assert.deepStrictEqual(neighbours(hiddenLink, 'a', { all: true }),
    { nodes: ['b', 'c'], links: ['ab', 'ac'] }, 'and is with `all`');

  // `neighbourLinks` and `linkIdsBetween` both use `WHOLE_GRAPH`, i.e. `all: true`, so they see the
  // hidden link regardless.
  assert.deepStrictEqual(neighbourLinks(hiddenLink, ['a']), ['ab', 'ac'],
    'WHOLE_GRAPH means all: true');
  assert.deepStrictEqual(linkIdsBetween(hiddenLink, 'a', 'c'), ['ac']);

  // And `combos: 'all'`, so a combo child is visible to them too. Under `combos: 'toplevel'` the
  // child is filtered out of the cache entirely and both would answer empty.
  const combo = rawModel(
    { a: { id: 'a' }, box: { id: 'box', _combo: true }, kid: { id: 'kid', parentId: 'box' } },
    [{ id: 'ak', id1: 'a', id2: 'kid' }],
  );
  assert.deepStrictEqual(neighbourLinks(combo, ['kid']), ['ak'], 'WHOLE_GRAPH means combos: all');
  assert.deepStrictEqual(linkIdsBetween(combo, 'a', 'kid'), ['ak']);
}
{
  // `linkIdsBetween` IS NOT SYMMETRIC IN ITS GUARD. The pair's link array is shared, so reading it
  // as `adjacency[to][from]` gives the same value whenever both buckets exist — but only `from` is
  // guarded, so an unknown *destination* must answer `[]` while an unknown *source* is the case the
  // guard is for. The old block tested `('nope', 'a')` only, which the reversed lookup also
  // survives.
  const model = pathGraph();
  assert.deepStrictEqual(linkIdsBetween(model, 'a', 'nope'), [],
    'an unknown destination answers, rather than throwing on a missing bucket');

  // THE SELF-LINK BRANCH RETURNS A COPY. `adjacency[a][a]` is always absent — loops are held apart
  // in the cache — so `[].concat(selfAdjacency[a])` and `selfAdjacency[a]` agree on *value*. They
  // differ in identity, and handing the cache's own array to a caller who then mutates it would
  // corrupt every later query.
  const loop = modelOf(['a'], [{ id: 'aa', id1: 'a', id2: 'a' }]);
  const between = linkIdsBetween(loop, 'a', 'a');
  assert.deepStrictEqual(between, ['aa']);
  assert.notStrictEqual(between, loop.getCache({ all: true, combos: 'all' }).selfAdjacency.a,
    'the result is a fresh array, not the cache`s own');

  // THE ORDINARY BRANCH, BY CONTRAST, ALIASES THE CACHE — and it must be the `WHOLE_GRAPH` cache,
  // i.e. `{all: true, combos: 'all'}`, not some other memo entry. Identity is the only thing that
  // distinguishes the two option sets here (a flat graph's adjacency has the same *contents* under
  // any of them), so this is what pins `WHOLE_GRAPH.combos`.
  assert.strictEqual(linkIdsBetween(model, 'a', 'b'),
    model.getCache({ all: true, combos: 'all' }).adjacency.a.b,
    'the pair`s own array, from the WHOLE_GRAPH cache entry');
}
{
  // `markLinks` USES `aggregateLinks: 'toplevel'`, so an aggregate is marked as one thing rather
  // than marking each link it stands for. No earlier fixture had an aggregate, so the option was
  // free to change. `all: false` is equally live once a link is hidden.
  const model = rawModel(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
    [
      { id: 'agg', id1: 'a', id2: 'b', _isAggregate: true },
      { id: 'und', id1: 'a', id2: 'b', _parentAggregate: 'agg' },
      { id: 'ac', id1: 'a', id2: 'c', hi: true },
    ],
  );
  const marks = new Map([['a', 1]]);
  markLinks(model, marks);
  assert.deepStrictEqual([...marks], [['a', 1], ['agg', 1]],
    'the aggregate is marked, its underlying link is not, and the hidden link is invisible');

  // A NODE MARK OTHER THAN 1 OR 2. The mark pass writes only to *link* ids; seeding `incident` with
  // the node ids as well would overwrite this 3 with a 1, which the old fixture (marks of 2, which
  // the downgrade guard protects anyway) could not see.
  const nodeMarks = new Map([['a', 3]]);
  markLinks(pathGraph(), nodeMarks);
  assert.deepStrictEqual([...nodeMarks], [['a', 3], ['ab', 1]], 'the node mark is left alone');
}

// --- shortestPaths, second pass -------------------------------------------------------------------
{
  // WHICH PREDECESSOR `one` FOLLOWS. On the diamond the old block asserted only
  // `result.one.length === 3`, so taking the *last* recorded predecessor instead of the first — a
  // different route through the graph — passed. `previous.t` is `[y, x]` (the `<=` tie-break in
  // `closestQueuedIndex` settles the later node first), so index 0 is `y`.
  const diamond = modelOf(['s', 'x', 'y', 't'], [
    { id: 'sx', id1: 's', id2: 'x' }, { id: 'sy', id1: 's', id2: 'y' },
    { id: 'xt', id1: 'x', id2: 't' }, { id: 'yt', id1: 'y', id2: 't' },
  ]);
  const result = shortestPaths(diamond, 's', 't', {});
  assert.deepStrictEqual(result.one, ['s', 'y', 't'], 'the FIRST predecessor, which is y');
  assert.deepStrictEqual(result.onePath, ['s', 'sy', 'y', 'yt', 't']);
}
{
  // A PREDECESSOR ENTRY CARRYING SEVERAL LINKS. `previous[id][n].links` is a list, because parallel
  // links of equal weight are all equally cheap routes; the `items` union must take all of them.
  // With one link per pair — every earlier fixture — a loop over `entry.links` and a read of
  // `entry.links[0]` are indistinguishable.
  const parallel = modelOf(['a', 'b', 'c'], [
    { id: 'ab1', id1: 'a', id2: 'b' }, { id: 'ab2', id1: 'a', id2: 'b' },
    { id: 'bc', id1: 'b', id2: 'c' },
  ]);
  const result = shortestPaths(parallel, 'a', 'c', {});
  assert.deepStrictEqual([...result.items].sort(), ['a', 'ab1', 'ab2', 'b', 'bc', 'c'],
    'both parallel links are on a shortest path');
  // `one`/`onePath` still describe a single route, and take the first of the tied links.
  assert.deepStrictEqual(result.one, ['a', 'b', 'c']);
  assert.deepStrictEqual(result.onePath, ['a', 'ab1', 'b', 'bc', 'c']);
}
{
  // THE OPTION DEFAULTS. `combos: 'toplevel'` and `aggregateLinks: 'underlying'` were both
  // unobservable, because every fixture was a flat graph with no aggregates. This one has both, and
  // each default moves a different id.
  const mixed = () => rawModel({
    a: { id: 'a' }, b: { id: 'b' }, box: { id: 'box', _combo: true },
    kid: { id: 'kid', parentId: 'box' },
  }, [
    { id: 'ab', id1: 'a', id2: 'b' },
    { id: 'agg', id1: 'b', id2: 'box', _isAggregate: true },
    { id: 'und', id1: 'b', id2: 'box', _parentAggregate: 'agg' },
    { id: 'kb', id1: 'kid', id2: 'b' },
  ]);
  // Default: the combo, not its child, and the underlying link, not the aggregate.
  assert.deepStrictEqual(shortestPaths(mixed(), 'a', 'box', {}).onePath, ['a', 'ab', 'b', 'und', 'box']);
  // AND A PRESERVED ODDITY the default exposes. The presence check reads `model.getNodes()`, the
  // *unfiltered* map, so a combo child passes it — but `combos: 'toplevel'` keeps it out of the
  // traversed graph, so Dijkstra never records a distance for it at all. `distance[toId]` is then
  // `undefined`, which is not `=== Infinity`, so the unreachable early return is skipped and the
  // backward walk runs from a node with no predecessor. The result is a one-element path and an
  // `undefined` distance rather than the documented `Infinity`. Recorded as found.
  assert.deepStrictEqual(shortestPaths(mixed(), 'a', 'kid', {}),
    { onePath: ['kid'], one: ['kid'], items: ['kid'], distance: undefined },
    'PRESERVED: a filtered-out target gives `undefined`, not `Infinity`');
  // Under `combos: 'all'` the child is in the graph and the route is ordinary.
  assert.deepStrictEqual(shortestPaths(mixed(), 'a', 'kid', { combos: 'all' }).onePath,
    ['a', 'ab', 'b', 'kb', 'kid']);
  assert.strictEqual(shortestPaths(mixed(), 'a', 'kid', { combos: 'all' }).distance, 2);
  // And `aggregateLinks: 'toplevel'` swaps which of the two parallel realisations is walked.
  assert.deepStrictEqual(
    shortestPaths(mixed(), 'a', 'box', { aggregateLinks: 'toplevel' }).onePath,
    ['a', 'ab', 'b', 'agg', 'box']);
}

// --- linkedList, second pass ----------------------------------------------------------------------
{
  // `insertAfter(undefined, ...)`. `item._prev = node || null` normalises a missing predecessor to
  // `null`; `append` and `insertBefore` only ever pass `tail` or `node._prev || null`, which are
  // already `null`, so nothing above could see the normalisation. A caller passing `undefined`
  // directly can, and `getPrevious` must answer `null` rather than `undefined`.
  const list = createLinkedList();
  const first = { id: 'first' };
  list.insertAfter(undefined, first);
  assert.strictEqual(list.getPrevious(first), null, 'a missing predecessor is normalised to null');
  assert.strictEqual(list.getFirst(), first);
  assert.strictEqual(list.getLast(), first);
}
{
  // REMOVING THE TAIL RE-POINTS `tail` AT ITS PREDECESSOR. The old block removed the middle, then
  // the head, then the last remaining item — by which point the survivor's `_prev` was already
  // `null`, so `tail = item._prev` and `tail = item._next` agreed. Removing the tail of a
  // two-element list separates them.
  const list = createLinkedList();
  const a = { id: 'a' }; const b = { id: 'b' };
  list.append(a); list.append(b);
  list.remove(b);
  assert.strictEqual(list.getLast(), a, 'the tail moved back to a, not to null');
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['a']);
  // And appending after that still lands at the end rather than in front of the stale tail.
  const c = { id: 'c' };
  list.append(c);
  assert.deepStrictEqual(list.toArray().map(node => node.id), ['a', 'c']);
}

// --- groupTree, second pass -----------------------------------------------------------------------
{
  // RESOLVING A NESTED PATH. `get` was only ever asked for a root or for a path that fails, and
  // both answers survive replacing the child-map hop with a second `roots` lookup: `get(['outer',
  // 'missing'])` still throws naming `outer`. Asking for the path that must SUCCEED is what
  // distinguishes them.
  const list = createLinkedList();
  const tree = createGroupTree(list);
  const outer = tree.append({ id: 'outer' });
  const inner = tree.append({ id: 'inner' }, outer);
  const deep = tree.append({ id: 'deep' }, inner);

  assert.strictEqual(tree.get(['outer', 'inner']), inner, 'the second hop reads the child map');
  assert.strictEqual(tree.get(['outer', 'inner', 'deep']), deep);
  assert.strictEqual(tree.hasPath(['outer', 'inner', 'deep']), true);
  assert.strictEqual(tree.hasPath(['outer', 'deep']), false, 'grandchildren are not children');

  // Three levels of nesting are three nested ranges, and each group's children map holds exactly
  // its own children — so a shared map, or registering the value instead of the group, fails here.
  assert.deepStrictEqual(list.toArray().map(node => `${node.id}:${node.isStart ? 's' : 'e'}`),
    ['outer:s', 'inner:s', 'deep:s', 'deep:e', 'inner:e', 'outer:e']);
  assert.deepStrictEqual([...outer.getChildren().keys()], ['inner']);
  assert.deepStrictEqual([...inner.getChildren().keys()], ['deep']);
  assert.strictEqual(deep.getChildren().size, 0);
  assert.notStrictEqual(outer.getChildren(), inner.getChildren(), 'each group owns its own map');
  assert.strictEqual(deep.getParent(), inner);
}

// --- standaloneAnalysis, second pass --------------------------------------------------------------
{
  // `typeCheck` COERCES, IT DOES NOT MERELY VALIDATE. The old blocks all passed clean string ids, so
  // dropping the call, or emptying the `strings` category, changed nothing. A numeric id must come
  // back as a string, because every id in the graph is used as an object key downstream and a
  // caller comparing `id === 5` would silently never match.
  const engine = createStandaloneAnalysis();
  engine.load({ items: [
    { type: 'node', id: 5 }, { type: 'node', id: 'b' },
    { type: 'link', id: 7, id1: 5, id2: 'b' },
  ] });
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['5', 'b'], links: ['7'] }],
    'ids are coerced to strings by the normalizer');
  assert.deepStrictEqual(engine.degrees({}), { 5: 1, b: 1 });
}
{
  // HIDDEN PROPAGATION NEEDS A HIDDEN NODE WITH A LINK. The old fixture's `ghost` had no links at
  // all, so `propagateFlagThroughCombos` could be deleted, or handed a different flag, without any
  // observable change — the assertion that "its link" was excluded was actually vacuous.
  const engine = createStandaloneAnalysis();
  engine.load({ items: [
    { type: 'node', id: 'a' }, { type: 'node', id: 'b' }, { type: 'node', id: 'g', hi: true },
    { type: 'link', id: 'ab', id1: 'a', id2: 'b' },
    { type: 'link', id: 'ag', id1: 'a', id2: 'g' },
  ] });
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['a', 'b'], links: ['ab'] }],
    'the hidden node`s link was flagged hidden too');
  assert.deepStrictEqual(engine.degrees({}), { a: 1, b: 1 }, 'a`s degree does not count `ag`');
  // With `all` both come back, so the link was flagged rather than dropped.
  assert.deepStrictEqual(engine.degrees({ all: true }), { a: 2, b: 1, g: 1 });

  // PRESERVED ODDITY: the propagation tests `node[flag] === true`, and the `booleans` schema
  // category is never applied by the coercion pass — `coerceByCategory` dispatches on `strings`,
  // `numbers`, `numOrString`, `colours` and `mapPos` only. So a truthy-but-not-`true` `hi` hides the
  // node (`eachVisible` tests truthiness) and does NOT hide its link. Recorded, not repaired.
  const loose = createStandaloneAnalysis();
  loose.load({ items: [
    { type: 'node', id: 'a' }, { type: 'node', id: 'b' }, { type: 'node', id: 'g', hi: 'yes' },
    { type: 'link', id: 'ab', id1: 'a', id2: 'b' },
    { type: 'link', id: 'ag', id1: 'a', id2: 'g' },
  ] });
  assert.deepStrictEqual(loose.components({}), [{ nodes: ['a', 'b'], links: ['ab', 'ag'] }],
    'PRESERVED: `hi: "yes"` hides the node but not its link');
}
{
  // COMBOS ON LOAD: the parent is dropped because its child is present, and then `parentId` is
  // stripped from what remains. Both steps were untested, because no earlier fixture had a combo —
  // and they cancel out in opposite directions, so each has its own assertion.
  const engine = createStandaloneAnalysis();
  engine.load({ items: [
    { type: 'node', id: 'box', _combo: true }, { type: 'node', id: 'kid', parentId: 'box' },
    { type: 'node', id: 'a' },
    { type: 'link', id: 'ak', id1: 'a', id2: 'kid', parentId: 'box' },
  ] });
  // `box` is gone (`filterComboNodes`), `kid` is present and reachable (`parentId` stripped from
  // both the node and the link — the cache's default `combos: 'toplevel'` drops anything carrying
  // one, so leaving either in place would make `kid` or `ak` vanish from every measure).
  assert.deepStrictEqual(engine.components({}), [{ nodes: ['kid', 'a'], links: ['ak'] }]);
  assert.deepStrictEqual(engine.degrees({}), { kid: 1, a: 1 });
}
{
  // `d` IS SHARED BY REFERENCE, not cloned — `cloneDeep.dPropFilter` excludes it deliberately,
  // because user data bags can be large or cyclic. The old block proved the *items* are cloned;
  // nothing proved the exception, so passing no filter (a full deep clone) survived.
  const engine = createStandaloneAnalysis();
  const bag = { cost: 5 };
  engine.load({ items: [
    { type: 'node', id: 'a' }, { type: 'node', id: 'b' },
    { type: 'link', id: 'ab', id1: 'a', id2: 'b', d: bag },
  ] });
  assert.deepStrictEqual(engine.distances('a', { value: 'cost' }), { a: 0, b: 5 });
  bag.cost = 9;
  assert.deepStrictEqual(engine.distances('a', { value: 'cost' }), { a: 0, b: 9 },
    'the `d` bag is the caller`s own object, by design');
}
{
  // KEY ORDER OF THE RETURNED SURFACE. `{ ...analysis, load, clear }` puts the measures first and
  // the two lifecycle methods last. `analysis` carries neither name, so swapping the spread past
  // them changes no *value* — only the enumeration order, which is all that is left to pin.
  const keys = Object.keys(createStandaloneAnalysis());
  assert.strictEqual(keys[0], 'internalMarkLinks', 'the analysis surface comes first');
  assert.deepStrictEqual(keys.slice(-2), ['load', 'clear'], 'and load/clear are appended');
}

// --- eigenCentrality, second pass -----------------------------------------------------------------
// The iteration is stochastic in its SEED but deterministic in its fixed point: re-running the
// measure on the fixtures below reproduces every score to under 1e-15. So the earlier "ordering
// only" restriction was stronger than it needed to be — it left the whole of the weighted adjacency
// arithmetic (accumulation of parallel weights, the mean-weight diagonal shift, the matrix-vector
// product's indexing) unpinned, because every fixture was unweighted and symmetric enough that any
// of those could be wrong and still rank the nodes correctly. The values here were probed from this
// port and are asserted to 1e-6, which is four orders of magnitude looser than the observed spread.
{
  // A WEIGHTED 5-NODE GRAPH with no two weights alike and no symmetry. This one fixture is what
  // makes `linkValue`, `meanWeight` and the product's indexing observable at all.
  const w5 = () => modelOf(['a', 'b', 'c', 'd', 'e'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 5 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 1 } },
    { id: 'cd', id1: 'c', id2: 'd', d: { w: 3 } },
    { id: 'da', id1: 'd', id2: 'a', d: { w: 1 } },
    { id: 'ae', id1: 'a', id2: 'e', d: { w: 2 } },
  ]);
  assertScoresClose(eigenCentrality(w5(), { value: 'w' }), {
    a: 1.6708541594, b: 1.5609084808, c: 0.5861039921, d: 0.5987013553, e: 0.5834320124,
  });
  // The unweighted answer over the same shape differs everywhere, so `opts.value` is not inert.
  assertScoresClose(eigenCentrality(w5(), {}), {
    a: 1.2766319430, b: 1.0644340193, c: 0.9967641007, d: 1.0644340193, e: 0.5977359176,
  });
  // A link with no `d` bag falls back to weight 1 rather than throwing, which is what the `link.d`
  // half of `linkValue`'s guard is for.
  assertScoresClose(eigenCentrality(modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 2 } },
    { id: 'bc', id1: 'b', id2: 'c' },
    { id: 'ca', id1: 'c', id2: 'a', d: { w: 1 } },
  ]), { value: 'w' }), { a: 1.0980762114, b: 1.0980762114, c: 0.8038475773 });
}
{
  // PARALLEL LINKS ACCUMULATE. `weightBetween` is seeded to 0 on first sight of a pair and then
  // `+=`d per link, and the neighbour lists are appended to only once — three separate decisions,
  // all invisible on a graph with one link per pair.
  //
  // A 4-cycle with a doubled `a`-`b` edge: `a` and `b` outrank `c` and `d` purely because their
  // shared weight is 2. Replace the `+=` with `=` and all four weights are 1, so all four tie at
  // exactly 1; seed the pair at 1 instead of 0 and every weight is one too big; drop the
  // first-sight guard and `b` appears twice in `a`'s neighbour list, double-counting the edge.
  const par = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab1', id1: 'a', id2: 'b' }, { id: 'ab2', id1: 'a', id2: 'b' },
    { id: 'bc', id1: 'b', id2: 'c' }, { id: 'cd', id1: 'c', id2: 'd' },
    { id: 'da', id1: 'd', id2: 'a' },
  ]);
  assertScoresClose(eigenCentrality(par, {}),
    { a: 1.2360679775, b: 1.2360679775, c: 0.7639320225, d: 0.7639320225 });

  // PARALLEL LINKS OF **UNEQUAL** WEIGHT are what separates accumulation from the first-sight
  // guard. Dropping the guard pushes the pair into the neighbour lists once per link and resets the
  // stored weight each time, so the product becomes `k * w_last` instead of `w_1 + ... + w_k` —
  // identical whenever the parallel weights agree, which the unweighted fixture above and every
  // other fixture in the file do. Here 1 + 7 = 8 must beat 2 x 7 = 14.
  const uneven = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab1', id1: 'a', id2: 'b', d: { w: 1 } },
    { id: 'ab2', id1: 'a', id2: 'b', d: { w: 7 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 2 } },
    { id: 'cd', id1: 'c', id2: 'd', d: { w: 2 } },
    { id: 'da', id1: 'd', id2: 'a', d: { w: 2 } },
  ]);
  assertScoresClose(eigenCentrality(uneven, { value: 'w' }),
    { a: 1.5351837585, b: 1.5351837585, c: 0.4648162415, d: 0.4648162415 });
}
{
  // VERY SMALL WEIGHTS, which is what makes the diagonal shift's MAGNITUDE observable.
  //
  // The shift is `weightTotal / linkCount`, the mean link weight. As a shift it changes the
  // eigen*value* but not the eigen*vector*, so on every fixture above — where the iteration
  // converges comfortably — the shift could be any positive number and the answer would be the same
  // to 1e-15. What it does change is the CONVERGENCE RATE: a shift much larger than the weights
  // clusters every eigenvalue together and the hundred iterations are no longer enough.
  //
  // Weights around 0.002 make the mean about 0.002. Invert the division and the shift becomes ~500,
  // i.e. five orders of magnitude larger than the matrix it is added to, and the iteration no longer
  // converges at all — the result then varies by order 1 between runs of the same call. The
  // assertion below is on a graph where the correct shift converges exactly (spread 0 over eight
  // runs), so it is stable, and it fails outright for the inverted shift.
  const tiny = () => modelOf(['a', 'b', 'c', 't'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 0.001 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 0.002 } },
    { id: 'ca', id1: 'c', id2: 'a', d: { w: 0.001 } },
    { id: 'at', id1: 'a', id2: 't', d: { w: 0.004 } },
  ]);
  assertScoresClose(eigenCentrality(tiny(), { value: 'w' }),
    { a: 1.4680108391, b: 0.6035679161, c: 0.6035679161, t: 1.3248533286 });
  // Scale-invariance of the measure, as a cross-check that these are the same graph: multiplying
  // every weight by 1000 must not move any score.
  const scaled = modelOf(['a', 'b', 'c', 't'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 1 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 2 } },
    { id: 'ca', id1: 'c', id2: 'a', d: { w: 1 } },
    { id: 'at', id1: 'a', id2: 't', d: { w: 4 } },
  ]);
  assertScoresClose(eigenCentrality(scaled, { value: 'w' }),
    { a: 1.4680108391, b: 0.6035679161, c: 0.6035679161, t: 1.3248533286 });
}
{
  // `all` IS LIVE. Every earlier fixture was fully visible, so the default could flip for free.
  const hidden = () => rawModel(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' }, h: { id: 'h', hi: true } },
    [
      { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
      { id: 'ca', id1: 'c', id2: 'a' }, { id: 'ah', id1: 'a', id2: 'h', hi: true },
    ],
  );
  assert.deepStrictEqual(eigenCentrality(hidden(), {}), { a: 1, b: 1, c: 1 },
    'a uniform triangle scores exactly 1 each; the hidden node is absent');
  assertScoresClose(eigenCentrality(hidden(), { all: true }),
    { a: 1.2617952276, b: 1.0783777456, c: 1.0783777456, h: 0.5814492811 });
}
{
  // `settings.combos` IS FORCED TO `'toplevel'`, overriding whatever the caller asked for —
  // eigenvector centrality over a graph containing both a combo and its children would count the
  // same structure twice. Untestable until a fixture has a combo child, and the child has to be
  // *visible* under `combos: 'all'` for the override to show.
  const combo = () => rawModel({
    a: { id: 'a' }, b: { id: 'b' }, box: { id: 'box', _combo: true },
    kid: { id: 'kid', parentId: 'box' },
  }, [
    { id: 'ab', id1: 'a', id2: 'b' },
    { id: 'abox', id1: 'a', id2: 'box' }, { id: 'bbox', id1: 'b', id2: 'box' },
  ]);
  // The combo triangle, and no `kid` — under `combos: 'all'` `kid` would be an extra isolated
  // component scoring 1, and under `'underlying'` `box` would give way to it.
  assert.deepStrictEqual(eigenCentrality(combo(), {}), { a: 1, b: 1, box: 1 });
  assert.deepStrictEqual(eigenCentrality(combo(), { combos: 'all' }), { a: 1, b: 1, box: 1 },
    'the caller`s `combos` is overridden, not honoured');
  assert.deepStrictEqual(eigenCentrality(combo(), { combos: 'underlying' }),
    { a: 1, b: 1, box: 1 });
}
{
  // A LINK WITH ONE ENDPOINT OUTSIDE THE COMPONENT. `eachLink` is not filtered by endpoint
  // visibility, so a link to a combo child survives into the scan while the child does not survive
  // into `memberSet`. The `||` in the membership guard is what discards it; with `&&` the link is
  // processed, `indexById[kid]` is `undefined`, and `neighbours[undefined].push(...)` throws.
  const dangling = rawModel(
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' }, kid: { id: 'kid', parentId: 'box' } },
    [
      { id: 'ab', id1: 'a', id2: 'b' }, { id: 'bc', id1: 'b', id2: 'c' },
      { id: 'ca', id1: 'c', id2: 'a' }, { id: 'ak', id1: 'a', id2: 'kid' },
    ],
  );
  assert.deepStrictEqual(eigenCentrality(dangling, {}), { a: 1, b: 1, c: 1 },
    'the link to a filtered-out node is skipped, not half-processed');
}
{
  // `validateWeights` AND THE FORCED `direction`. Both are one line each and both were free to
  // delete: no fixture had a non-positive weight, and no fixture could tell `any` from `from`
  // because neither `components` nor `eachLink` consults `direction` at all.
  //
  // The two interact, and that interaction is the only place `direction` is observable here:
  // `linkWeight` returns NaN for a link it may not follow, and `NaN <= 0` is false, so a
  // zero-weight link only trips the validator while the direction is `any`. This graph has no
  // arrowheads, so under `from` nothing is followable and the zero would slip through.
  const zeroWeight = () => modelOf(['a', 'b', 'c'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 0 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 1 } },
    { id: 'ca', id1: 'c', id2: 'a', d: { w: 1 } },
  ]);
  assert.throws(() => eigenCentrality(zeroWeight(), { value: 'w' }),
    /Link Weight must be Positive/, 'the weights are validated');
  // And the caller cannot escape the check by asking for a direction: it is overridden to `any`
  // before the validator runs.
  assert.throws(() => eigenCentrality(zeroWeight(), { value: 'w', direction: 'from' }),
    /Link Weight must be Positive/, '`direction` is forced to `any`, so the check still bites');
  assert.throws(() => eigenCentrality(zeroWeight(), { value: 'w', direction: 'to' }),
    /Link Weight must be Positive/);
}
{
  // PERIODIC RENORMALISATION IS NOT COSMETIC. Every ten iterations the vector is rescaled to unit
  // L1 norm; with weights around 1 the growth per step is small enough that a hundred iterations
  // never overflow, which is why no earlier fixture could see the rescale at all. At weights of
  // 1e6 the growth is ~1e6 per step, so a hundred unrescaled steps reach ~1e600 — every score
  // becomes NaN once `Infinity / Infinity` is taken.
  const heavy = modelOf(['a', 'b', 'c', 'd'], [
    { id: 'ab', id1: 'a', id2: 'b', d: { w: 1e6 } },
    { id: 'bc', id1: 'b', id2: 'c', d: { w: 1e6 } },
    { id: 'cd', id1: 'c', id2: 'd', d: { w: 2e6 } },
    { id: 'da', id1: 'd', id2: 'a', d: { w: 1e6 } },
    { id: 'ac', id1: 'a', id2: 'c', d: { w: 1e6 } },
  ]);
  const scores = eigenCentrality(heavy, { value: 'w' });
  Object.entries(scores).forEach(([id, value]) => {
    assert.ok(Number.isFinite(value), `${id} stayed finite: ${value}`);
  });
  assertScoresClose(scores,
    { a: 0.9679048807, b: 0.7026298935, c: 1.2331798678, d: 1.0962853580 });
}
{
  // THE ITERATION BUDGET, PINNED. Everything above is a graph that converges, and on a converged
  // graph the budget is invisible: one more multiplication, five more, or a renormalisation a step
  // out of phase all land on the same fixed point to the last bit. The three things the budget
  // expression can be — `MIN_ITERATIONS`, `ITERATIONS_PER_SQRT_NODE * sqrt(n)`, and the loop's own
  // bound — therefore need a graph that has NOT converged when the loop stops.
  //
  // A path graph is that graph. Its adjacency eigenvalues are `2cos(k.pi/(n+1))`, so the gap
  // between the top two shrinks as the path lengthens and the error after `s` steps decays like
  // `(lambda2/lambda1)^s`: at n=20 a hundred steps still leave about 10% error, and at n=441 the
  // ratio is so close to 1 that the vector is nowhere near the eigenvector. On such a graph the
  // scores are a function of exactly how many multiplications ran.
  //
  // The module seeds from `Math.random` and says at its own docblock not to rely on exact
  // reproducibility — so the seed is PINNED here, not the wall-clock kind of nondeterminism that a
  // ground rule forbids but the module's own stated one. With a fixed generator the whole
  // computation is deterministic and the scores below are exact doubles, transcribed from this
  // port. That is what makes a non-converged graph assertable at all.
  const pathOf = count => modelOf(
    Array.from({ length: count }, (unused, at) => `n${at}`),
    Array.from({ length: count - 1 }, (unused, at) => ({
      id: `l${at}`, id1: `n${at}`, id2: `n${at + 1}`,
    })),
  );
  /** A pinned linear congruential generator standing in for `Math.random`, restored afterwards. */
  const withSeed = (seed, body) => {
    const real = Math.random;
    let state = seed >>> 0;
    Math.random = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
    try { return body(); } finally { Math.random = real; }
  };

  // 441 nodes: `5 * sqrt(441) = 105`, so the sqrt term BEATS the floor of 100 and the budget is 105.
  // This is the only fixture in the file where `ITERATIONS_PER_SQRT_NODE` is live at all — below 400
  // nodes the floor wins and the constant could be anything.
  const long = withSeed(12345, () => eigenCentrality(pathOf(441), {}));
  assert.strictEqual(long.n0, 0.10273299212687387, '441-node path, 105 iterations, pinned seed');
  assert.strictEqual(long.n1, 0.20422731551231868);
  assert.strictEqual(long.n220, 1.1715518302339658);
  assert.strictEqual(long.n440, 0.09182204366951016);

  // 20 nodes: `5 * sqrt(20) = 22.4`, the floor of 100 wins, and 100 steps still leave the vector
  // visibly short of the eigenvector — so the loop bound and the renormalisation phase are both
  // live here even though the sqrt term is not.
  const short = withSeed(12345, () => eigenCentrality(pathOf(20), {}));
  assert.strictEqual(short.n0, 0.21992404129178286, '20-node path, 100 iterations, pinned seed');
  assert.strictEqual(short.n1, 0.43511351549966637);
  assert.strictEqual(short.n10, 1.4952085636422092);
  assert.strictEqual(short.n19, 0.22763634890930368);

  // And the pinning itself is honest: the same seed twice gives byte-identical scores, and
  // `Math.random` is back to the real one afterwards.
  const again = withSeed(12345, () => eigenCentrality(pathOf(20), {}));
  assert.deepStrictEqual(again, short, 'the seeded run is reproducible, which is the whole point');
  assert.notStrictEqual(Math.random(), Math.random(), '`Math.random` was restored');
}

// --- nodeGrouping, second pass --------------------------------------------------------------------
// Still partial in the sense described above — `sizes.box` is a stub — but no longer *degenerate*.
// Every earlier fixture used a centred, square 10x10 box and one or two members in a single flat
// row, which made the two axes interchangeable, the level/cross distinction invisible, the rebase
// origin always 0, and both extents always symmetric. The fixtures below break each of those.
const SQUARE_BOX = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };
/** A box that is neither centred nor square, and that reads the `detail` argument. */
const LOPSIDED_BOX = {
  box: (id, detail) => (detail === 1
    ? { x1: -2, y1: -8, x2: 6, y2: 4 }
    : { x1: 0, y1: 0, x2: 1, y2: 1 }),
};
const groupMembers = count => Object.fromEntries(
  Array.from({ length: count }, (unused, at) => [`n${at + 1}`, {
    id: `n${at + 1}`, x: at * 10, y: at * 3, lc: at + 1, c: 7, level: 3, col: 1,
  }]),
);
const memberIdsUpTo = count => Array.from({ length: count }, (unused, at) => `n${at + 1}`);
{
  // FOUR MEMBERS, SQUARING ALLOWED — the only shape that reaches `aspectRatio = 1`. This pins
  // `MIN_MEMBERS_TO_SQUARE` from above (a 2x2 block, so the group is genuinely two-dimensional and
  // the level/cross axes are no longer interchangeable) and, because the block straddles the level
  // line, gives the first LOPSIDED `extentsBetweenLevels` in the file.
  const items = groupMembers(4);
  const arranged = arrangeGroupMembers(memberIdsUpTo(4), items, SQUARE_BOX,
    createGridArranger(0, 0), 'x', true);
  assert.deepStrictEqual(arranged.positions, [-5, 5, -5, 5], 'two columns, walked row by row');
  assert.deepStrictEqual(arranged.extentsAlongLevel, { before: 10, after: 10 });
  assert.deepStrictEqual(arranged.extentsBetweenLevels, { before: 5, after: 15 },
    'LOPSIDED: measured from the rebase origin, not from the block`s centre');
  assert.strictEqual(arranged.lc, 10, 'link counts are summed, not counted');
  // Two rows, so the offsets are two distinct values rebased to start at zero.
  assert.deepStrictEqual(memberIdsUpTo(4).map(id => items[id].offsetFromLevel), [0, 0, 10, 10]);

  // THE SAME FOUR MEMBERS WITHOUT the squaring allowance form one wide row instead, which is what
  // `allowSquare` is for and what the `count >= 4` test guards.
  const rowItems = groupMembers(4);
  const row = arrangeGroupMembers(memberIdsUpTo(4), rowItems, SQUARE_BOX,
    createGridArranger(0, 0), 'x', false);
  assert.deepStrictEqual(row.positions, [-15, -5, 5, 15], 'a single row of four');
  assert.deepStrictEqual(row.extentsAlongLevel, { before: 20, after: 20 });
  assert.deepStrictEqual(row.extentsBetweenLevels, { before: 5, after: 5 });
  assert.deepStrictEqual(memberIdsUpTo(4).map(id => rowItems[id].offsetFromLevel), [0, 0, 0, 0]);

  // AND THREE MEMBERS WITH the allowance are still a line, because 3 < 4. Together with the two
  // cases above this pins the boundary from both sides and rules out `count > 4`, `count >= 3` and
  // an `||` in place of the `&&`.
  const three = groupMembers(3);
  const line = arrangeGroupMembers(memberIdsUpTo(3), three, SQUARE_BOX,
    createGridArranger(0, 0), 'y', true);
  assert.deepStrictEqual(line.positions, [-10, 0, 10], 'a single column of three');
  assert.deepStrictEqual(line.extentsAlongLevel, { before: 15, after: 15 });
  assert.deepStrictEqual(line.extentsBetweenLevels, { before: 5, after: 5 });
}
{
  // A RAGGED SQUARE — five members, squaring allowed. This is the only shape in the file where
  // `preferRows` changes the grid at all. With `preferRows: false` (which is what `!alongX` gives on
  // an `x` level) the arranger solves columns first: ceil(sqrt(5)) = 3 columns, 2 rows, one empty
  // cell, a landscape grid whose ragged edge comes off the final row. Flip the flag and it solves
  // rows first instead — 3 rows of 2 — and every position moves. With 4 members, or with any
  // count whose square is exact, both orders agree, which is why the 2x2 block above cannot see it.
  const items = groupMembers(5);
  const arranged = arrangeGroupMembers(memberIdsUpTo(5), items, SQUARE_BOX,
    createGridArranger(0, 0), 'x', true);
  assert.deepStrictEqual(arranged.positions, [-10, 0, 10, -10, 0], 'three columns, then two');
  assert.deepStrictEqual(arranged.extentsAlongLevel, { before: 15, after: 15 });
  assert.deepStrictEqual(arranged.extentsBetweenLevels, { before: 5, after: 15 });
  assert.deepStrictEqual(memberIdsUpTo(5).map(id => items[id].offsetFromLevel), [0, 0, 0, 10, 10]);
  assert.strictEqual(arranged.lc, 15);
}
{
  // THE LEVEL AXIS IS `y`, AND THE BLOCK IS SQUARE. Along a vertical level the roles of the two
  // extents swap, so the same 2x2 block reports its *x* spread symmetrically and its *y* spread
  // from the rebase origin. With a square box and a flat row this was indistinguishable from the
  // `x` case; a 2x2 block distinguishes them, and the positions differ from the `x` case too
  // (column-major rather than row-major), which is `preferRows` doing its job.
  const items = groupMembers(4);
  const arranged = arrangeGroupMembers(memberIdsUpTo(4), items, SQUARE_BOX,
    createGridArranger(0, 0), 'y', true);
  assert.deepStrictEqual(arranged.positions, [-5, -5, 5, 5],
    'along y the two members of a row share a position');
  assert.deepStrictEqual(arranged.extentsAlongLevel, { before: 10, after: 10 });
  assert.deepStrictEqual(arranged.extentsBetweenLevels, { before: 5, after: 15 });
  assert.deepStrictEqual(memberIdsUpTo(4).map(id => items[id].offsetFromLevel), [0, 10, 0, 10],
    'the cross axis is x here, so the offsets alternate');
}
{
  // A BOX THAT IS NEITHER CENTRED NOR SQUARE, and that reads `detail`.
  //
  // Three things become observable only here. `sizes.box(id, 1)` — the detail argument was never
  // checked, so any value passed. The `(x2 - x1) / 2` halving — with a 10-wide box the half and the
  // whole were both plausible round numbers. And, most importantly, the REBASE ORIGIN: this box's
  // upward extent (8) exceeds its downward one (4), so the grid arranger centres the row at
  // `y = +2`, every member's cross coordinate is POSITIVE, and `Math.min(..., 0)` therefore keeps
  // 0 rather than the members' own minimum. That is exactly the "starts at 0 rather than at the
  // first value" note in the module docstring, and no fixture above could reach it — a centred box
  // always puts the row at y = 0.
  const items = groupMembers(2);
  const arranged = arrangeGroupMembers(['n1', 'n2'], items, LOPSIDED_BOX,
    createGridArranger(0, 0), 'x', false);
  assert.deepStrictEqual(arranged.positions, [-6, 2], 'an 8-wide box, so the row spans 16');
  assert.deepStrictEqual(arranged.extentsAlongLevel, { before: 8, after: 8 });
  assert.deepStrictEqual(arranged.extentsBetweenLevels, { before: 6, after: 6 },
    'measured from the ORIGIN, which is above the row, so before === after despite the lopsided box');
  assert.strictEqual(items.n1.offsetFromLevel, 2, 'the row sits BELOW the rebase origin');
  assert.strictEqual(items.n2.offsetFromLevel, 2);

  // The same box along a `y` level: now the cross axis is x, the row becomes a column, and the
  // between-levels extent IS lopsided.
  const yItems = groupMembers(2);
  const alongY = arrangeGroupMembers(['n1', 'n2'], yItems, LOPSIDED_BOX,
    createGridArranger(0, 0), 'y', false);
  assert.deepStrictEqual(alongY.positions, [-4, 8], 'a 12-tall box, so the column spans 24');
  assert.deepStrictEqual(alongY.extentsAlongLevel, { before: 12, after: 12 },
    'half the HEIGHT here, not half the width');
  assert.deepStrictEqual(alongY.extentsBetweenLevels, { before: 2, after: 6 },
    'LOPSIDED, and in this order: before is `crossOrigin - x1`');
  assert.deepStrictEqual(['n1', 'n2'].map(id => yItems[id].offsetFromLevel), [0, 0]);
}
{
  // AN EMPTY GROUP is the only way to reach the `!bounds` branch: `unionBoxList([])` is undefined,
  // and `boxes` is empty exactly when `ids` is.
  const arranged = arrangeGroupMembers([], {}, SQUARE_BOX, createGridArranger(0, 0), 'x', false);
  assert.deepStrictEqual(arranged, {
    lc: 0,
    positions: [],
    extentsAlongLevel: { before: 0, after: 0 },
    extentsBetweenLevels: { before: 0, after: 0 },
  });
}
{
  // `createGroupNode` WITH THE SQUARING ALLOWANCE *AND* A PADDING, which is the only combination
  // that divides the padding — the old fixtures passed `allowSquare: false` with a padding, and
  // `allowSquare: true` with a padding of 0, so the divisor itself was never applied to anything.
  //
  // Padding 9 becomes 3, which shows up as the gap between the two columns: positions ±6.5 rather
  // than the ±5 of the unpadded 2x2 block above. A divisor of 1 or 2 gives ±8 or ±7.25.
  const items = groupMembers(4);
  const group = createGroupNode('grp', memberIdsUpTo(4), items, SQUARE_BOX, 'x', true, 9);
  assert.deepStrictEqual(group.group,
    { ids: memberIdsUpTo(4), positions: [-6.5, 6.5, -6.5, 6.5] });
  assert.deepStrictEqual(group.extentsAlongLevel, { before: 11.5, after: 11.5 });
  assert.deepStrictEqual(group.extentsBetweenLevels, { before: 5, after: 18 });
  // The mean of x = 0,10,20,30 and y = 0,3,6,9. Distinct means, so an x/y swap fails.
  assert.strictEqual(group.x, 15);
  assert.strictEqual(group.y, 4.5);
  assert.strictEqual(group.lc, 10);
  // THE RADIUS TAKES THE WIDER OF EACH PAIR. `extentsBetweenLevels` is lopsided here (5 vs 18), so
  // `Math.max` and `Math.min` differ — with the symmetric fixtures above they did not, and neither
  // did taking the along-level pair twice.
  assert.ok(Math.abs(group.r - Math.sqrt(11.5 * 11.5 + 18 * 18)) < 1e-9,
    `r was ${group.r}`);
}
{
  // HIERARCHY ATTRIBUTES COME FROM THE **FIRST** MEMBER. Every earlier fixture gave all members the
  // same `c`/`level`/`col`, which is the documented invariant but also meant "first" and "last"
  // were the same answer — the repaired `n[e[0]]` could have decoded to any member.
  const items = {
    head: { id: 'head', x: 0, y: 0, lc: 1, c: 1, level: 5, col: 2 },
    tail: { id: 'tail', x: 8, y: 4, lc: 2, c: 9, level: 6, col: 8 },
  };
  const group = createGroupNode('grp', ['head', 'tail'], items, SQUARE_BOX, 'x', false, 0);
  assert.strictEqual(group.c, 1, 'the FIRST member`s component');
  assert.strictEqual(group.level, 5);
  assert.strictEqual(group.col, 2);
  assert.strictEqual(group.x, 4);
  assert.strictEqual(group.y, 2);
}
{
  // THE RADIUS FLOOR, reached only when BOTH extents are zero — a zero-size box. The old
  // one-member fixture asserted `r >= 0.0001` but its true radius was `sqrt(50)`, so the floor was
  // never the answer and could have been any value at all, or absent.
  const items = { z: { id: 'z', x: 3, y: 7, lc: 0, c: 2, level: 1, col: 4 } };
  const zeroBox = { box: () => ({ x1: 0, y1: 0, x2: 0, y2: 0 }) };
  const group = createGroupNode('deg', ['z'], items, zeroBox, 'x', false, 0);
  assert.deepStrictEqual(group.extentsAlongLevel, { before: 0, after: 0 });
  assert.deepStrictEqual(group.extentsBetweenLevels, { before: 0, after: 0 });
  assert.strictEqual(group.r, 0.0001, 'the floor IS the answer here, exactly');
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
