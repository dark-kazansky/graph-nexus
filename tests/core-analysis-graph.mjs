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
} from '../src/analysisGraph.js';
import { connectedComponents } from '../src/connectedComponents.js';
import { drainToArray, map as mapIterator } from '../src/lazyIterators.js';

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

console.log('MODULE: all assertions passed');
