/**
 * Persisted suite for `src/analysisGraph.js` (13 importers).
 *
 * Everything the analysis API computes — components, centrality, shortest paths — walks a graph this
 * module builds, so its two repaired corruptions are the highest-consequence repairs in the whole
 * reconstruction: both produced a graph that was *structurally wrong but perfectly well-formed*, so every
 * measure downstream returned a plausible answer to the wrong question.
 *
 *  1. **The edge transform read its endpoints off the wrong parameter.** Every endpoint came back
 *     `undefined`, `AdjacencyGraph.insertEdge` rejected all of them, and the analysis graph had **zero
 *     edges**. Pinned by asserting edges actually arrive, and that connectivity follows them.
 *  2. **Every folded self-link group was given the same id** (`'arrange'`, a substituted literal), so all
 *     but the first were rejected as duplicates. Pinned with *two* self-linked vertices, which is the
 *     smallest fixture that can tell the two apart — one would have passed either way.
 *
 * The rest covers the option guards, the direction semantics of `linkWeight` (which are surprising and are
 * transcribed as found), and the tie-keeping in `cheapestLinksBetween`.
 *
 * The graph, the components and the property bags are the REAL ones; only the model is stubbed, since it
 * is the live chart.
 *
 * Run: node core-analysis-graph.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  AnalysisGraph, buildAnalysisGraph, analysisGraphFromCache, componentsFromGroups,
  normaliseAllFlag, resolveNormalisation, assertNormalisation, assertDirection,
  components, linkWeight, inverseLinkWeight, weightSelector, validateWeights,
  resolveTraversalOptions, cheapestLinksBetween,
} from '../src/graph-core/analysisGraph.js';
import {
  ComponentGroups, all, connectedComponents, connectedComponentsFrom, find, union,
} from '../src/graph-core/connectedComponents.js';
import { drainToArray, fromArray, map as mapIterator } from '../src/core/lazyIterators.js';

/** Component membership as arrays of labels, which is the readable form of a grouping. */
const labelledGroups = (groups, vertexMap) => drainToArray(
  mapIterator(groups.iterateGroups(),
    group => drainToArray(mapIterator(groups.iterateGroup(group), vertex => vertexMap.get(vertex)))),
).map(members => members.sort());

// --- buildAnalysisGraph: THE REPAIRED EDGE TRANSFORM ---------------------------------------------
{
  const graph = buildAnalysisGraph(['a', 'b', 'c'], [{ id: 'l1', id1: 'a', id2: 'b' }]);
  assert.ok(graph instanceof AnalysisGraph);
  assert.strictEqual(graph.staticGraph.countVertices(), 3);
  // THE REPAIR. The artifact built this graph with zero edges, because the endpoints were read off the
  // map callback's index rather than the edge. Every measure downstream then walked an edgeless graph and
  // returned a plausible answer to the wrong question.
  assert.strictEqual(graph.staticGraph.countEdges(), 1, 'the edge arrived');
  // And it connects the right two vertices, which is what an index-shaped bug would also have got wrong.
  assert.deepStrictEqual(labelledGroups(connectedComponents(graph.staticGraph), graph.vertexMap),
    [['a', 'b'], ['c']]);
}
{
  // The label maps translate both ways, which is how every consumer gets from an id to a vertex index.
  const graph = buildAnalysisGraph(['a', 'b'], [{ id: 'l1', id1: 'a', id2: 'b' }]);
  const vertex = graph.vertexMap.getUniqueInverse('a');
  assert.strictEqual(typeof vertex, 'number');
  assert.strictEqual(graph.vertexMap.get(vertex), 'a', 'round trips');
  assert.ok(graph.edgeMap, 'and the edges are labelled too');
  // The original lists are kept as handed in, since callers read node and link properties off them.
  assert.deepStrictEqual(graph.nodeList, ['a', 'b']);
  assert.strictEqual(graph.edgeList.length, 1);
}
{
  // Nodes may be bare strings OR objects with an id, because both shapes reach this from different
  // callers.
  const fromObjects = buildAnalysisGraph([{ id: 'a' }, { id: 'b' }], [{ id: 'l1', id1: 'a', id2: 'b' }]);
  assert.strictEqual(fromObjects.staticGraph.countVertices(), 2);
  assert.strictEqual(fromObjects.staticGraph.countEdges(), 1);
  assert.strictEqual(fromObjects.vertexMap.get(fromObjects.vertexMap.getUniqueInverse('a')), 'a');
}
{
  // An edge with no id falls back to its own toString, which is enough to keep it distinct from another
  // object -- so an unidentified edge is still inserted rather than silently dropped.
  const graph = buildAnalysisGraph(['a', 'b'], [{ id1: 'a', id2: 'b' }]);
  assert.strictEqual(graph.staticGraph.countEdges(), 1);
  // The fallback is load-bearing rather than cosmetic: without it, two unidentified edges would both be
  // labelled `undefined` and the label map rejects a duplicate value outright.
  const identified = edge => ({ ...edge, toString() { return `link:${edge.id1}-${edge.id2}`; } });
  const two = buildAnalysisGraph(['a', 'b', 'c'],
    [identified({ id1: 'a', id2: 'b' }), identified({ id1: 'b', id2: 'c' })]);
  assert.strictEqual(two.staticGraph.countEdges(), 2, 'both survive, because their labels differ');

  // But the fallback only works when `toString` is MEANINGFUL. Two plain object literals both stringify
  // to `[object Object]`, and the map refuses the duplicate. The model's Link objects carry a custom
  // `toString`, which is why no caller trips over this -- and why the module comment used to overstate
  // the guarantee. Pinned from both sides so the dependency on the callers is a recorded fact.
  assert.throws(
    () => buildAnalysisGraph(['a', 'b', 'c'], [{ id1: 'a', id2: 'b' }, { id1: 'b', id2: 'c' }]),
    /Value must be unique: \[object Object\]/,
    'two anonymous id-less edges collide',
  );
}
{
  // The graph is built UNDIRECTED, without self-loops, WITH edge rewriting. Those three constructor
  // arguments are the analysis contract: every measure here treats a link as a connection rather than a
  // direction (direction is applied later, by `linkWeight`), self-links are folded in separately by
  // `analysisGraphFromCache` rather than carried as loops, and rewriting orients each edge toward its
  // higher-degree endpoint to shorten adjacency probing.
  const graph = buildAnalysisGraph(['a', 'b'], [{ id: 'l1', id1: 'a', id2: 'b' }]);
  assert.strictEqual(graph.staticGraph.directedCategory, 'u', 'undirected');
  assert.strictEqual(graph.staticGraph.selfLoops, false);
  assert.strictEqual(graph.staticGraph.rewriteEdges, true);
}
{
  // A larger graph, so connectivity is genuinely traced rather than coincidental.
  const graph = buildAnalysisGraph(['a', 'b', 'c', 'd', 'e'], [
    { id: 'l1', id1: 'a', id2: 'b' },
    { id: 'l2', id1: 'b', id2: 'c' },
    { id: 'l3', id1: 'd', id2: 'e' },
  ]);
  assert.strictEqual(graph.staticGraph.countEdges(), 3);
  assert.deepStrictEqual(labelledGroups(connectedComponents(graph.staticGraph), graph.vertexMap),
    [['a', 'b', 'c'], ['d', 'e']], 'a chain is one component, and the pair is another');
}
{
  assert.strictEqual(buildAnalysisGraph([], []).staticGraph.countVertices(), 0);
}

// --- analysisGraphFromCache: THE REPAIRED SELF-LINK ID -------------------------------------------
{
  const cache = {
    vertices: { a: 1, b: 1 },
    edges: [],
    selfAdjacency: { a: ['s1'], b: ['s2'] },
  };
  const withSelf = analysisGraphFromCache(cache, true);
  // THE REPAIR, and TWO vertices is the smallest fixture that shows it: the artifact gave every folded
  // group the same substituted id, so the second was rejected as a duplicate edge and one vertex's
  // self-links vanished. A single-vertex fixture would pass either way.
  assert.strictEqual(withSelf.staticGraph.countEdges(), 2, 'both self-link groups are represented');
  const ids = withSelf.edgeList.map(edge => edge.id).sort();
  assert.deepStrictEqual(ids, ['a', 'b'], 'each synthetic edge is identified by its own vertex');
}
{
  const cache = {
    vertices: { a: 1, b: 1 },
    edges: [],
    selfAdjacency: { a: ['s1'] },
  };
  // Self-links are OPTIONAL, and excluding them leaves the graph edgeless rather than throwing.
  assert.strictEqual(analysisGraphFromCache(cache, false).staticGraph.countEdges(), 0);
  assert.strictEqual(analysisGraphFromCache(cache, true).staticGraph.countEdges(), 1);
  // The cache's own edge list is not mutated by the fold -- a concat, not a push.
  assert.deepStrictEqual(cache.edges, []);
}
{
  // The synthetic edge keeps the underlying link ids, which is how `components` reports them.
  const cache = { vertices: { a: 1 }, edges: [], selfAdjacency: { a: ['s1', 's2'] } };
  const graph = analysisGraphFromCache(cache, true);
  assert.deepStrictEqual(graph.edgeList[0].ids, ['s1', 's2']);
  assert.strictEqual(graph.edgeList[0].id1, 'a');
  assert.strictEqual(graph.edgeList[0].id2, 'a', 'both endpoints are the vertex itself');
}
{
  // Real edges and folded self-links coexist.
  const cache = {
    vertices: { a: 1, b: 1, c: 1 },
    edges: [{ id: 'e1', id1: 'a', id2: 'b', ids: ['l1'] }],
    selfAdjacency: { c: ['s1'] },
  };
  assert.strictEqual(analysisGraphFromCache(cache, true).staticGraph.countEdges(), 2);
}

// --- components -----------------------------------------------------------------------------------
{
  const cache = {
    vertices: { a: 1, b: 1, c: 1 },
    edges: [{ id: 'e1', id1: 'a', id2: 'b', ids: ['l1', 'l2'] }],
    selfAdjacency: { c: ['self1'] },
  };
  const result = components({ getCache: () => cache }, {});
  assert.deepStrictEqual(result, [
    { nodes: ['a', 'b'], links: ['l1', 'l2'] },
    { nodes: ['c'], links: ['self1'] },
  ]);
  // A vertex connected only to ITSELF is still a component with its links, which is why `components`
  // asks for self-links unconditionally.
  assert.deepStrictEqual(result[1], { nodes: ['c'], links: ['self1'] });
}
{
  // An edge contributes ALL of its underlying link ids, not one per edge -- an aggregated edge stands for
  // several links.
  const cache = {
    vertices: { a: 1, b: 1 },
    edges: [{ id: 'e1', id1: 'a', id2: 'b', ids: ['l1', 'l2', 'l3'] }],
    selfAdjacency: {},
  };
  assert.deepStrictEqual(components({ getCache: () => cache }, {}),
    [{ nodes: ['a', 'b'], links: ['l1', 'l2', 'l3'] }]);
}
{
  // The `all` flag is normalised to a boolean before the cache is asked for, so a truthy string cannot
  // reach the model as-is.
  let seen;
  const cache = { vertices: {}, edges: [], selfAdjacency: {} };
  components({ getCache: (opts) => { seen = opts; return cache; } }, { all: 'yes' });
  assert.strictEqual(seen.all, true, 'coerced');
  components({ getCache: (opts) => { seen = opts; return cache; } }, {});
  assert.strictEqual(seen.all, false, 'and defaulted');
}
{
  assert.deepStrictEqual(components({ getCache: () => ({ vertices: {}, edges: [], selfAdjacency: {} }) }, {}),
    [], 'an empty chart has no components');
}

// --- componentsFromGroups -------------------------------------------------------------------------
{
  // Components over a DERIVED adjacency: the first id of each group is the representative and the rest
  // are joined to it. Vertices no group mentions remain their own components.
  const graph = buildAnalysisGraph(['a', 'b', 'c', 'd'], []);
  const groups = componentsFromGroups(graph, [['a', 'b'], ['c'], []], item => item);
  assert.deepStrictEqual(labelledGroups(groups, graph.vertexMap), [['a', 'b'], ['c'], ['d']]);
}
{
  // Groups sharing a member are merged, because the joins are unioned rather than partitioned.
  const graph = buildAnalysisGraph(['a', 'b', 'c', 'd'], []);
  const groups = componentsFromGroups(graph, [['a', 'b'], ['b', 'c']], item => item);
  assert.deepStrictEqual(labelledGroups(groups, graph.vertexMap), [['a', 'b', 'c'], ['d']]);
}
{
  // An empty relation contributes nothing rather than reading `related[0]` off an empty array.
  const graph = buildAnalysisGraph(['a', 'b'], []);
  const groups = componentsFromGroups(graph, [[]], item => item);
  assert.deepStrictEqual(labelledGroups(groups, graph.vertexMap), [['a'], ['b']]);
  // Note: which member is chosen as the representative is NOT observable -- joining every member to the
  // first or to the last unions the same set either way. Recorded as an equivalent mutant.
  const first = componentsFromGroups(graph, [['a', 'b']], item => item);
  assert.deepStrictEqual(labelledGroups(first, graph.vertexMap), [['a', 'b']]);
}
{
  // `relatedTo` receives the item and its index.
  const graph = buildAnalysisGraph(['a'], []);
  const seen = [];
  componentsFromGroups(graph, ['x', 'y'], (item, at) => { seen.push([item, at]); return []; });
  assert.deepStrictEqual(seen, [['x', 0], ['y', 1]]);
}

// --- option guards --------------------------------------------------------------------------------
{
  const opts = { all: 'truthy' };
  normaliseAllFlag(opts);
  assert.strictEqual(opts.all, true, 'in place, and coerced to a real boolean');
  const missing = {};
  normaliseAllFlag(missing);
  assert.strictEqual(missing.all, false);
}
{
  // Anything not `component` or `chart` is unnormalised -- including `unnormalized` itself, which reaches
  // the same answer by not matching.
  assert.strictEqual(resolveNormalisation({ normalization: 'component' }), 'component');
  assert.strictEqual(resolveNormalisation({ normalization: 'chart' }), 'chart');
  for (const value of ['unnormalized', undefined, null, '', 'CHART', 'components', 'x', 5]) {
    assert.strictEqual(resolveNormalisation({ normalization: value }), 'unnormalized',
      `resolveNormalisation(${JSON.stringify(value)})`);
  }
}
{
  // The ASSERTING form accepts one more value than the resolving form: `unnormalized` must be spelled
  // out. So the two functions have deliberately different vocabularies -- one coerces, one validates.
  for (const value of ['component', 'chart', 'unnormalized']) {
    assert.doesNotThrow(() => assertNormalisation({ normalization: value }));
  }
  for (const value of [undefined, 'none', 'CHART', '']) {
    assert.throws(() => assertNormalisation({ normalization: value }), TypeError,
      `assertNormalisation(${JSON.stringify(value)}) throws`);
  }
  assert.throws(() => assertNormalisation({ normalization: 'x' }),
    /should be either 'component', 'chart' or 'unnormalized'/);
}
{
  // `direction` DEFAULTS in place and is then validated, so a caller may omit it but not misspell it.
  const opts = {};
  assertDirection(opts);
  assert.strictEqual(opts.direction, 'any');
  for (const value of ['any', 'from', 'to']) {
    const target = { direction: value };
    assert.doesNotThrow(() => assertDirection(target));
    assert.strictEqual(target.direction, value, 'and a valid value is left alone');
  }
  // The pattern is ANCHORED, so a value merely containing a valid one is still rejected. `'anything'`
  // contains `'any'` and is the case that shows it.
  for (const value of ['sideways', 'FROM', 'both', 'anything', 'fromage', 'to-and-from']) {
    assert.throws(() => assertDirection({ direction: value }), TypeError,
      `assertDirection(${JSON.stringify(value)}) throws`);
  }
  assert.throws(() => assertDirection({ direction: 'x' }),
    /should be either 'from', 'to' or 'any'/);
}

// --- linkWeight: the direction semantics, transcribed as found ------------------------------------
const arrowModel = (link) => ({ getLinks: () => ({ L: link }) });
{
  // With `any`, every link is followable and weighs 1 unless a data value is named.
  const model = arrowModel({ id1: 'a', id2: 'b', a1: false, a2: true, d: { w: 5 } });
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'any' }, model), 1);
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'any', value: 'w' }, model), 5,
    'a named value is read from the link\'s data');
}
{
  // TRANSCRIBED: `from` and `to` are tested against the arrow flags in a way that reads backwards --
  // `from` compares the endpoints against the `to` argument, and `to` against `from`. Both are pinned as
  // found rather than "corrected", because every caller was written against this behaviour.
  const forward = arrowModel({ id1: 'a', id2: 'b', a1: false, a2: true });
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'from' }, forward), 1,
    'an arrow at id2 makes a->b followable in the `from` direction');
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L', { direction: 'to' }, forward)),
    'and not in the `to` direction');
  // The mirrored link gives the mirrored answers, which is what shows the two branches are distinct.
  const backward = arrowModel({ id1: 'a', id2: 'b', a1: true, a2: false });
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L', { direction: 'from' }, backward)));
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'to' }, backward), 1);
  // BOTH arrow ends are consulted in each branch. Traversing the same link the other way round -- from
  // 'b' to 'a' -- makes the `a1` half of the `from` test the one that matters, which no fixture starting
  // at 'a' can reach.
  assert.strictEqual(linkWeight('b', 'a', 'L', { direction: 'from' }, backward), 1,
    'the a1 clause carries this case');
  assert.strictEqual(linkWeight('b', 'a', 'L', { direction: 'to' }, forward), 1,
    'and symmetrically for the `to` branch');
}
{
  // A link with no arrows at all is followable only with `any`.
  const undirected = arrowModel({ id1: 'a', id2: 'b' });
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'any' }, undirected), 1);
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L', { direction: 'from' }, undirected)));
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L', { direction: 'to' }, undirected)));
  // A link with arrows at BOTH ends is followable either way.
  const both = arrowModel({ id1: 'a', id2: 'b', a1: true, a2: true });
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'from' }, both), 1);
  assert.strictEqual(linkWeight('a', 'b', 'L', { direction: 'to' }, both), 1);
}
{
  // A named value that the link does not carry gives NaN, not 0 -- so a missing datum makes the link
  // unfollowable rather than free to traverse.
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L',
    { direction: 'any', value: 'missing' }, arrowModel({ id1: 'a', id2: 'b', d: { w: 5 } }))));
  assert.ok(Number.isNaN(linkWeight('a', 'b', 'L',
    { direction: 'any', value: 'w' }, arrowModel({ id1: 'a', id2: 'b' }))),
  'and a link with no data at all is the same');
  // The value is coerced with a unary plus, so a numeric string works.
  assert.strictEqual(linkWeight('a', 'b', 'L',
    { direction: 'any', value: 'w' }, arrowModel({ id1: 'a', id2: 'b', d: { w: '7' } })), 7);
}

// --- inverseLinkWeight and weightSelector --------------------------------------------------------
{
  const model = arrowModel({ id1: 'a', id2: 'b', d: { w: 5 } });
  assert.strictEqual(inverseLinkWeight('a', 'b', 'L', { direction: 'any', value: 'w' }, model), 0.2,
    'a larger data value means a stronger link and so a shorter path');
  assert.strictEqual(inverseLinkWeight('a', 'b', 'L', { direction: 'any' }, model), 1,
    'and an unweighted link is its own reciprocal');
  // NaN passes through, so an unfollowable link stays unfollowable rather than becoming Infinity.
  const undirected = arrowModel({ id1: 'a', id2: 'b' });
  assert.ok(Number.isNaN(inverseLinkWeight('a', 'b', 'L', { direction: 'from' }, undirected)));
}
{
  assert.strictEqual(weightSelector({}), linkWeight, 'no weights, so the direct measure');
  assert.strictEqual(weightSelector({ weights: false }), linkWeight);
  assert.strictEqual(weightSelector({ weights: true }), inverseLinkWeight);
  assert.strictEqual(weightSelector({ weights: 'yes' }), inverseLinkWeight, 'truthy is enough');
}

// --- validateWeights ------------------------------------------------------------------------------
{
  const model = (value) => ({
    eachLink: (opts, visit) => visit({ id1: 'a', id2: 'b', id: 'L' }),
    getLinks: () => ({ L: { id1: 'a', id2: 'b', d: { w: value } } }),
  });
  // A non-positive weight would break the shortest-path algorithms, so it throws rather than producing
  // wrong routes.
  assert.throws(() => validateWeights({ direction: 'any', value: 'w' }, model(0)),
    /Link Weight must be Positive/);
  assert.throws(() => validateWeights({ direction: 'any', value: 'w' }, model(-1)),
    /Link Weight must be Positive/);
  assert.doesNotThrow(() => validateWeights({ direction: 'any', value: 'w' }, model(0.0001)));
}
{
  // An UNFOLLOWABLE link is NaN, and `NaN <= 0` is false, so it passes validation rather than being
  // reported as a bad weight. That is the behaviour a directed traversal needs.
  const model = {
    eachLink: (opts, visit) => visit({ id1: 'a', id2: 'b', id: 'L' }),
    getLinks: () => ({ L: { id1: 'a', id2: 'b' } }),
  };
  assert.doesNotThrow(() => validateWeights({ direction: 'from' }, model));
}
{
  // It returns the NORMALISED options -- three named fields, with `weights` coerced. Anything else the
  // caller passed is dropped, which is what keeps the traversal options a closed set.
  const model = { eachLink: () => {}, getLinks: () => ({}) };
  assert.deepStrictEqual(
    validateWeights({ direction: 'to', value: 'w', weights: 'yes', extra: 1 }, model),
    { direction: 'to', value: 'w', weights: true },
  );
  assert.deepStrictEqual(validateWeights({}, model),
    { direction: undefined, value: undefined, weights: false });
}
{
  // The combined entry point defaults and validates the direction first, then the weights.
  const model = { eachLink: () => {}, getLinks: () => ({}) };
  assert.deepStrictEqual(resolveTraversalOptions({ value: 'w' }, model),
    { direction: 'any', value: 'w', weights: false });
  assert.throws(() => resolveTraversalOptions({ direction: 'sideways' }, model), TypeError,
    'a bad direction is rejected before any weight is read');
}

// --- cheapestLinksBetween -------------------------------------------------------------------------
const weightedModel = (adjacency, links) => ({
  getCache: () => ({ adjacency }),
  getLinks: () => links,
});
{
  // ALL links tying for the minimum come back, because a caller needs every equally short route rather
  // than an arbitrary one.
  const model = weightedModel({ a: { b: ['L1', 'L2', 'L3'] } }, {
    L1: { id1: 'a', id2: 'b', d: { w: 5 } },
    L2: { id1: 'a', id2: 'b', d: { w: 3 } },
    L3: { id1: 'a', id2: 'b', d: { w: 3 } },
  });
  assert.deepStrictEqual(cheapestLinksBetween(model, 'a', 'b', { direction: 'any', value: 'w' }),
    { value: 3, links: ['L2', 'L3'] });
  // A cheaper link found later RESETS the tie list rather than appending to it.
  const reordered = weightedModel({ a: { b: ['L2', 'L1'] } }, {
    L1: { id1: 'a', id2: 'b', d: { w: 1 } },
    L2: { id1: 'a', id2: 'b', d: { w: 9 } },
  });
  assert.deepStrictEqual(cheapestLinksBetween(reordered, 'a', 'b', { direction: 'any', value: 'w' }),
    { value: 1, links: ['L1'] });
}
{
  // Unweighted, every followable link weighs 1, so they all tie.
  const model = weightedModel({ a: { b: ['L1', 'L2'] } }, {
    L1: { id1: 'a', id2: 'b' }, L2: { id1: 'a', id2: 'b' },
  });
  assert.deepStrictEqual(cheapestLinksBetween(model, 'a', 'b', { direction: 'any' }),
    { value: 1, links: ['L1', 'L2'] });
}
{
  // Not directly connected: Infinity and NO link list, which is how a caller tells "no route" from
  // "a route of weight 0".
  const model = weightedModel({ a: {} }, {});
  assert.deepStrictEqual(cheapestLinksBetween(model, 'a', 'b', { direction: 'any' }),
    { value: Infinity, links: undefined });
}
{
  // Unfollowable links are skipped, and if that leaves nothing the answer is the same as no candidates.
  const model = weightedModel({ a: { b: ['L1'] } }, { L1: { id1: 'a', id2: 'b' } });
  assert.deepStrictEqual(cheapestLinksBetween(model, 'a', 'b', { direction: 'from' }),
    { value: Infinity, links: undefined });
}
{
  // An INFINITE weight -- the reciprocal of a data value of 0 -- is not a route. It must not be recorded
  // as a tie either, because the tie list does not exist until something beat Infinity: appending to it
  // would throw. So the guard on the tie branch is what keeps this a clean "no route" answer.
  const model = weightedModel({ a: { b: ['L1'] } }, { L1: { id1: 'a', id2: 'b', d: { w: 0 } } });
  assert.deepStrictEqual(
    cheapestLinksBetween(model, 'a', 'b', { direction: 'any', value: 'w', weights: true }),
    { value: Infinity, links: undefined },
  );
  // Two of them, so the tie branch is genuinely reached with `best` still Infinity.
  const pair = weightedModel({ a: { b: ['L1', 'L2'] } }, {
    L1: { id1: 'a', id2: 'b', d: { w: 0 } },
    L2: { id1: 'a', id2: 'b', d: { w: 0 } },
  });
  assert.deepStrictEqual(
    cheapestLinksBetween(pair, 'a', 'b', { direction: 'any', value: 'w', weights: true }),
    { value: Infinity, links: undefined },
  );
}
{
  // TWO OVERLAPPING GUARDS, individually redundant and jointly necessary. The `isFiniteNumber` skip and
  // the `best !== Infinity` test on the tie branch each stop an infinite weight from being appended to a
  // tie list that does not exist yet. Remove either and the behaviour is unchanged; remove BOTH and the
  // Infinity case throws `TypeError: Cannot read properties of undefined (reading 'push')`. Mutation
  // testing applies one change at a time, so neither shows up as a survivor worth chasing -- recorded
  // here instead, because a future reader deleting "the redundant one" needs to know there are two.
  const model = weightedModel({ a: { b: ['L1', 'L2'] } }, {
    L1: { id1: 'a', id2: 'b' },
    L2: { id1: 'a', id2: 'b', a2: true },
  });
  assert.deepStrictEqual(cheapestLinksBetween(model, 'a', 'b', { direction: 'from' }),
    { value: 1, links: ['L2'] }, 'the unfollowable candidate is simply not chosen');
}
{
  // With `weights`, the reciprocal is minimised -- so the link with the LARGEST data value wins.
  const model = weightedModel({ a: { b: ['L1', 'L2'] } }, {
    L1: { id1: 'a', id2: 'b', d: { w: 5 } },
    L2: { id1: 'a', id2: 'b', d: { w: 1 } },
  });
  assert.deepStrictEqual(
    cheapestLinksBetween(model, 'a', 'b', { direction: 'any', value: 'w', weights: true }),
    { value: 0.2, links: ['L1'] },
  );
}

/* ==================================================================================================
 * src/connectedComponents.js
 *
 * The union-find and the `ComponentGroups` grouping that `components` above is built on. Covered here
 * because this suite already drives it -- but only THROUGH `connectedComponents(graph)`, and only via
 * the `labelledGroups` helper at the top of the file, which `.sort()`s each component's members and so
 * cannot see member order at all. Its own API -- `find`, `union`, `groupSize`, `countGroups`, `get`,
 * `has`, `set`, `all`, `ComponentGroups.build` -- had no assertions anywhere in the tree.
 *
 * Artifact provenance (3158-3253), from the `ka` namespace object at 3466:
 *   `ga` -> `ComponentGroups`   `pa` -> `find`   `ma` -> `union`
 *   `ba` -> `connectedComponentsFrom`   `xa` -> `all`
 *   `ya` -> `connectedComponents`  (RECONSTRUCTED; declaration lost, see GAPS.md section 1)
 *
 * What matters here is the REPRESENTATION, not the partition. Components are threaded as linked lists
 * over a single `Int32Array`, and iteration terminates on `tours[v] <= v` rather than on a length or a
 * sentinel. That only works because:
 *
 *  - `union` always parents the HIGHER root to the LOWER one, so a component's root is its
 *    lowest-numbered vertex. Reverse it and the root is no longer the entry point the tours were built
 *    from.
 *  - `build` threads vertices in INCREASING order, appending each to its root's chain, so every link
 *    points forwards. A chain therefore ends exactly where a link stops increasing.
 *  - `iterateGroups` scans upwards for self-parents and stops after `nTours` of them -- so the ROOT
 *    ORDER is ascending, which is the component ordering every consumer inherits.
 *
 * A multi-component fixture with components of different sizes is the minimum: a single component
 * cannot see ordering, and equal-sized ones cannot see which chain a vertex was appended to.
 * ================================================================================================== */

/** Seven vertices: {0,1}, {2}, {3,4,5}, {6}. Sizes 2, 1, 3, 1 -- deliberately all different. */
const fourComponents = () => connectedComponentsFrom(fromArray([[0, 1], [3, 4], [4, 5]]), 7);

// --- find -----------------------------------------------------------------------------------------
{
  // A root points at itself; everything else walks up. No compression, so the array is left as it was.
  const parents = Int32Array.from([0, 0, 1, 3]);
  assert.strictEqual(find(parents, 0), 0, 'a root is its own answer');
  assert.strictEqual(find(parents, 2), 0, 'two hops up');
  assert.strictEqual(find(parents, 3), 3);
  assert.deepStrictEqual(Array.from(parents), [0, 0, 1, 3], 'untouched without compression');
  // WITH compression, every node on the path is re-pointed AT THE ROOT -- not at its grandparent, and
  // not only the starting node. Vertex 2's chain was 2 -> 1 -> 0, and afterwards both 2 and 1 point
  // straight at 0.
  const compressed = Int32Array.from([0, 0, 1, 2]);
  assert.strictEqual(find(compressed, 3, true), 0);
  assert.deepStrictEqual(Array.from(compressed), [0, 0, 0, 0], 'the whole path was flattened');
  // A longer chain, so "flattened" is not just "the parent happened to be the root".
  const chain = Int32Array.from([0, 0, 1, 2, 3, 4]);
  assert.strictEqual(find(chain, 5, true), 0);
  assert.deepStrictEqual(Array.from(chain), [0, 0, 0, 0, 0, 0]);
  // Compression is OPT-IN and the flag is a plain truthy test, so the default is no rewriting.
  const untouched = Int32Array.from([0, 0, 1]);
  find(untouched, 2);
  assert.deepStrictEqual(Array.from(untouched), [0, 0, 1]);
  // A NEGATIVE parent stops the walk and is returned as-is: that is how a removed vertex is
  // represented, and the `root >= 0` guard is what stops the loop reading off the front of the array.
  const removed = Int32Array.from([-1, 0, 1]);
  assert.strictEqual(find(removed, 2), -1, 'the walk stops at the negative marker');
  assert.strictEqual(find(removed, 0), -1);
}

// --- union: the DIRECTION is the invariant --------------------------------------------------------
{
  // THE HIGHER ROOT IS PARENTED TO THE LOWER ONE, whichever order the arguments come in. Everything
  // downstream -- the tours, `iterateGroups`, `get` as a component id -- depends on a component's root
  // being its lowest-numbered vertex.
  const ascending = Int32Array.from([0, 1, 2, 3]);
  assert.strictEqual(union(ascending, 1, 3), true, 'a genuine merge reports true');
  assert.deepStrictEqual(Array.from(ascending), [0, 1, 2, 1], '3 now points at 1, not the reverse');
  const descending = Int32Array.from([0, 1, 2, 3]);
  assert.strictEqual(union(descending, 3, 1), true);
  assert.deepStrictEqual(Array.from(descending), [0, 1, 2, 1], 'and the argument order does not matter');
  // Already-merged reports FALSE and changes nothing -- callers use the return value to count edges
  // that actually joined something.
  assert.strictEqual(union(ascending, 1, 3), false);
  assert.strictEqual(union(ascending, 3, 1), false);
  assert.deepStrictEqual(Array.from(ascending), [0, 1, 2, 1]);
  // A vertex with itself is the same no-op.
  assert.strictEqual(union(ascending, 2, 2), false);
  // Merging two NON-ROOTS finds both roots first, and the lower ROOT wins -- not the lower argument.
  // Here vertex 5's root is 4 and vertex 1's root is 0, so 4 is parented to 0 even though 5 > 1.
  const nested = Int32Array.from([0, 0, 0, 4, 4, 4]);
  assert.strictEqual(union(nested, 5, 1), true);
  assert.strictEqual(nested[4], 0, 'the higher ROOT was parented to the lower ROOT');
  assert.strictEqual(find(nested, 3), 0);
  // Compression happens BEFORE the merge, so vertex 5 -- whose parent was already its root at that
  // point -- still points at 4 rather than at the new root 0. Two hops, and the next compressing
  // `find` is what flattens it. Pinned because it looks like a compression bug and is not one.
  assert.strictEqual(nested[5], 4);
  assert.strictEqual(find(nested, 5, true), 0);
  assert.strictEqual(nested[5], 0, 'now flattened');
}
{
  // BOTH `find` calls compress. A two-hop chain on the LEFT argument is flattened as a side effect of
  // the merge, which is what stops repeated unions degrading into linear walks. Vertex 2's chain is
  // 2 -> 1 -> 0, so the compression is observable on `parents[2]`.
  const parents = Int32Array.from([0, 0, 1, 3]);
  assert.strictEqual(union(parents, 2, 3), true);
  assert.strictEqual(parents[2], 0, 'the left argument\'s path was compressed');
  // And on the right argument, with the roles swapped.
  const mirrored = Int32Array.from([0, 0, 1, 3]);
  assert.strictEqual(union(mirrored, 3, 2), true);
  assert.strictEqual(mirrored[2], 0, 'the right argument\'s path too');
}
{
  // THE COMPARISON IS BETWEEN ROOTS, NOT ARGUMENTS. Here vertex 0's root is 3 and vertex 1's root is 1,
  // so the ARGUMENT order (0 < 1) and the ROOT order (3 > 1) disagree -- which is the only shape that
  // separates the two. Root 3 is the higher, so it is parented to root 1.
  const parents = Int32Array.from([3, 1, 2, 3]);
  assert.strictEqual(union(parents, 0, 1), true);
  assert.strictEqual(parents[3], 1, 'the higher root was parented to the lower');
  assert.strictEqual(parents[1], 1, 'and the lower root is still a root');
  assert.strictEqual(find(parents, 0), 1);
}

// --- connectedComponentsFrom ----------------------------------------------------------------------
{
  const groups = fourComponents();
  // FOUR components over seven vertices, and the isolated ones are components in their own right
  // rather than being dropped.
  assert.strictEqual(groups.countGroups(), 4);
  assert.strictEqual(groups.nTours, 4);
  // ROOT ORDER IS ASCENDING, because `iterateGroups` scans upwards. Every consumer's component
  // ordering is this list, so it is asserted as an exact array rather than as a set.
  assert.deepStrictEqual(drainToArray(groups.iterateGroups()), [0, 2, 3, 6]);
  // MEMBERS ARE IN INCREASING ORDER within each component -- which is what makes `tours[v] <= v` a
  // valid terminator. Asserted unsorted, unlike `labelledGroups` above.
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(0)), [0, 1]);
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(2)), [2], 'a singleton is one member, not zero');
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(3)), [3, 4, 5]);
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(6)), [6]);
  // Every vertex is in exactly one component, and the four sizes are all different so a size read off
  // the wrong chain is visible.
  assert.strictEqual(groups.groupSize(0), 2);
  assert.strictEqual(groups.groupSize(2), 1);
  assert.strictEqual(groups.groupSize(3), 3);
  assert.strictEqual(groups.groupSize(6), 1);
  assert.strictEqual([0, 2, 3, 6].reduce((sum, root) => sum + groups.groupSize(root), 0), 7);
}
{
  const groups = fourComponents();
  // `iterateGroup` and `groupSize` START FROM THE ROOT, so asking about a non-root member gives the
  // whole component rather than a tail of it. That is `t = this.tourStart[t]` on entry, and it is why
  // a caller never has to find the root itself.
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(5)), [3, 4, 5]);
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(4)), [3, 4, 5]);
  assert.strictEqual(groups.groupSize(5), 3);
  assert.strictEqual(groups.groupSize(1), 2);
  // `get` is the component id, and it is the ROOT -- so two vertices are in the same component exactly
  // when their `get` agrees.
  assert.strictEqual(groups.get(0), 0);
  assert.strictEqual(groups.get(1), 0);
  assert.strictEqual(groups.get(4), 3);
  assert.strictEqual(groups.get(5), 3);
  assert.strictEqual(groups.get(2), 2, 'a singleton is its own id');
  assert.notStrictEqual(groups.get(1), groups.get(4));
}
{
  // NEGATIVE ENDPOINTS ARE IGNORED, which is how a removed vertex is skipped: the pair is dropped
  // rather than merging vertex 0 with something. BOTH ends are checked, so each is exercised alone.
  const fromLeft = connectedComponentsFrom(fromArray([[-1, 2], [0, 1]]), 3);
  assert.strictEqual(fromLeft.countGroups(), 2, '{0,1} and {2}');
  assert.deepStrictEqual(drainToArray(fromLeft.iterateGroup(2)), [2], '2 was not joined to anything');
  const fromRight = connectedComponentsFrom(fromArray([[2, -1], [0, 1]]), 3);
  assert.strictEqual(fromRight.countGroups(), 2);
  assert.deepStrictEqual(drainToArray(fromRight.iterateGroup(2)), [2]);
  // And a pair with both ends negative is dropped too.
  assert.strictEqual(connectedComponentsFrom(fromArray([[-1, -2]]), 2).countGroups(), 2);
}
{
  // No edges at all: every vertex is its own component, in ascending order.
  const isolated = connectedComponentsFrom(fromArray([]), 3);
  assert.strictEqual(isolated.countGroups(), 3);
  assert.deepStrictEqual(drainToArray(isolated.iterateGroups()), [0, 1, 2]);
  // No vertices at all is an empty grouping rather than an error.
  const empty = connectedComponentsFrom(fromArray([]), 0);
  assert.strictEqual(empty.countGroups(), 0);
  assert.strictEqual(empty.size, 0);
  assert.deepStrictEqual(drainToArray(empty.iterateGroups()), []);
  // A duplicated edge does not merge twice, and a self-edge merges nothing.
  const duplicated = connectedComponentsFrom(fromArray([[0, 1], [0, 1], [2, 2]]), 3);
  assert.strictEqual(duplicated.countGroups(), 2);
  // ONE CHAIN, whatever order the edges arrive in: the same partition from a reversed edge list.
  const forwards = connectedComponentsFrom(fromArray([[0, 1], [1, 2], [2, 3]]), 4);
  const backwards = connectedComponentsFrom(fromArray([[2, 3], [1, 2], [0, 1]]), 4);
  assert.deepStrictEqual(drainToArray(forwards.iterateGroup(0)), [0, 1, 2, 3]);
  assert.deepStrictEqual(drainToArray(backwards.iterateGroup(0)), [0, 1, 2, 3]);
  assert.strictEqual(backwards.get(3), 0, 'and the root is still the lowest vertex');
}
{
  // The iterator PROTOCOL, since it is hand-rolled rather than a generator: the first `next()` yields
  // the first member with `done: false`, and the run ends with a `done: true` step. `drainToArray`
  // hides that, so it is asserted directly once.
  const groups = fourComponents();
  const iterator = groups.iterateGroup(3);
  assert.deepStrictEqual({ ...iterator.next() }, { done: false, value: 3 });
  assert.deepStrictEqual({ ...iterator.next() }, { done: false, value: 4 });
  assert.deepStrictEqual({ ...iterator.next() }, { done: false, value: 5 });
  // THE FINISHING STEP repeats the last value rather than clearing it. A consumer that reads `value`
  // before checking `done` therefore sees a duplicate rather than `undefined`, which is the artifact's
  // shape and is why the assignment order inside `next` matters.
  assert.deepStrictEqual({ ...iterator.next() }, { done: true, value: 5 });
  // And it stays there however many times it is asked -- the advance is skipped once finished, and the
  // vertex it finished on is by construction one whose link does not increase.
  assert.deepStrictEqual({ ...iterator.next() }, { done: true, value: 5 });
  // A singleton yields exactly one member before finishing -- the `tours[v] > v` test has to fail on
  // the first step, not after it.
  const singleton = groups.iterateGroup(2);
  assert.deepStrictEqual({ ...singleton.next() }, { done: false, value: 2 });
  assert.deepStrictEqual({ ...singleton.next() }, { done: true, value: 2 });
}

// --- the ComponentGroups surface ------------------------------------------------------------------
{
  const groups = fourComponents();
  // The property-map interface a `ComponentGroups` also satisfies: a -1 default, a zero start, and a
  // size and end that are both the vertex count. `end` and `size` are separate fields with the same
  // value, and different consumers read each.
  assert.strictEqual(groups.defaultValue, -1);
  assert.strictEqual(groups.start, 0);
  assert.strictEqual(groups.size, 7);
  assert.strictEqual(groups.end, 7);
  // `has` is a RANGE test, not a membership test -- it answers "is this a vertex of the graph", so it
  // is false past the end and for anything negative. Both ends of the range are asserted.
  assert.strictEqual(groups.has(0), true, 'the range is inclusive at the start');
  assert.strictEqual(groups.has(6), true, 'and inclusive of the last vertex');
  assert.strictEqual(groups.has(7), false, 'but exclusive at the end');
  assert.strictEqual(groups.has(-1), false);
  // READ-ONLY: `set` throws rather than silently doing nothing, because a grouping written to would
  // desynchronise the tours from the parents.
  assert.throws(() => groups.set(0, 1), /Readonly/);
}
{
  // `ComponentGroups.build` is the threading step, and it can be driven directly from a parents array.
  // Here the parents are ALREADY a valid union-find forest with root 0 for {0,1,2} and root 3 for {3}.
  const groups = ComponentGroups.build(Int32Array.from([0, 0, 1, 3]));
  assert.strictEqual(groups.countGroups(), 2);
  assert.deepStrictEqual(drainToArray(groups.iterateGroups()), [0, 3]);
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(0)), [0, 1, 2]);
  // build COMPRESSES the parents array it is given, as a side effect of finding each root -- so
  // vertex 2, which pointed at 1, points at 0 afterwards. Callers rely on that: `get` reads the same
  // array and expects one hop.
  const parents = Int32Array.from([0, 0, 1, 3]);
  const built = ComponentGroups.build(parents);
  assert.strictEqual(parents[2], 0, 'compressed in place');
  assert.strictEqual(built.get(2), 0, 'which is what makes `get` a single lookup');
  assert.strictEqual(built.tourStart, parents, 'and the grouping keeps that very array');
}
{
  // `all` is the degenerate grouping: ONE component containing everything, made by zero-filling the
  // parents so vertex 0 is everyone's root. Used when a caller wants to treat a graph as connected.
  const everything = all(4);
  assert.strictEqual(everything.countGroups(), 1);
  assert.deepStrictEqual(drainToArray(everything.iterateGroups()), [0]);
  assert.deepStrictEqual(drainToArray(everything.iterateGroup(0)), [0, 1, 2, 3]);
  assert.deepStrictEqual(drainToArray(everything.iterateGroup(3)), [0, 1, 2, 3],
    'asked from any member');
  assert.strictEqual(everything.groupSize(0), 4);
  assert.strictEqual(everything.get(3), 0, 'every vertex reports component 0');
  assert.strictEqual(everything.size, 4);
  assert.strictEqual(everything.has(3), true);
  assert.strictEqual(everything.has(4), false);
  // Zero vertices is an empty grouping with no components, not one empty component.
  assert.strictEqual(all(0).countGroups(), 0);
  assert.deepStrictEqual(drainToArray(all(0).iterateGroups()), []);
  // One vertex is one component of one.
  assert.strictEqual(all(1).countGroups(), 1);
  assert.strictEqual(all(1).groupSize(0), 1);
}
{
  // `connectedComponents(graph)` is the RECONSTRUCTED entry point: it supplies the graph's adjacent
  // pairs and its vertex count to `connectedComponentsFrom`, in that order. Driven above through
  // `buildAnalysisGraph`; here the two arguments are pinned against a graph double, since a
  // reconstruction is exactly where an argument could have been guessed wrong.
  const calls = [];
  const graph = {
    iterateAdjacentPairs() { calls.push('pairs'); return fromArray([[0, 1]]); },
    countVertices() { calls.push('count'); return 3; },
  };
  const groups = connectedComponents(graph);
  assert.deepStrictEqual(calls, ['pairs', 'count'], 'both asked, pairs first');
  assert.strictEqual(groups.size, 3, 'the vertex count sized the grouping');
  assert.strictEqual(groups.countGroups(), 2, 'and the pairs merged 0 with 1');
  assert.deepStrictEqual(drainToArray(groups.iterateGroup(0)), [0, 1]);
}

console.log('MODULE: all assertions passed');
