/**
 * Persisted suite for the whole layered ("sequential") layout pipeline.
 *
 * Fifteen modules, one suite, because they only make sense as a chain: infer a direction per edge, break
 * cycles, assign levels, refine those levels to minimal total edge length, insert dummies for the edges
 * that still span more than one level, bundle interchangeable nodes, order each level to reduce crossings,
 * and finally assign x coordinates. Each stage's output is the next stage's precondition, so the
 * assertions here are mostly *relationships* — "this level is below that one", "this many crossings
 * remain", "these two nodes ended up at the same x" — rather than transcribed coordinates.
 *
 * What is pinned as found rather than fixed (all documented in the module headers, none changed here):
 *   - `findRealChainEnd` returns the starting dummy when a chain has no real end in the direction asked,
 *     which makes `orderLevelByBarycenter` produce `NaN`. Pinned in the dummy-chain block.
 *   - `findCyclicSubgraph` appends an internal edge twice when handed an *undirected* incidence.
 *   - `sortEdgesByEndpointOrder` never returns 0, so it is a formally inconsistent comparator.
 *   - `buildTightTree` recurses forever on a disconnected edge set; pinned as a RangeError.
 *   - `reduceCrossingsBySweeping` throws on an empty `levels` array instead of returning early.
 *   - The barycenter `col` tie-break sorts a *pinned* node AFTER an unpinned one, which is the opposite of
 *     the obvious reading.
 *
 * Run: node tests/suite-layered-layout.mjs
 */
import assert from 'node:assert';

import { orderLevelByBarycenter } from '../src/layout/layered/barycenterOrdering.js';
import {
  sizeSplitFor, alignToMedianNeighbour, placeBlock, alignOnePass, assignOneCorner,
  assignHorizontalCoordinates,
} from '../src/layout/layered/brandesKopf.js';
import {
  sortEdgesByEndpointOrder, compareNeighbourSets, countCrossingsWeighted,
  countCrossingsBetweenLevels,
} from '../src/layout/layered/crossingCount.js';
import { refineLevelBySwaps, refineAllLevelsBySwaps } from '../src/layout/layered/crossingReduction.js';
import { reduceCrossingsBySweeping } from '../src/layout/layered/crossingSweep.js';
import { dummyChainEndpoints, findRealChainEnd } from '../src/layout/layered/dummyChainEnds.js';
import { createDummyInserter } from '../src/layout/layered/dummyChains.js';
import { insertDummiesForEdges, reconnectOrphans } from '../src/layout/layered/dummyInsertion.js';
import {
  buildIncidence, buildDirectedAdjacency, findCyclicSubgraph, enumerateCycles,
} from '../src/layout/layered/cycleDetection.js';
import {
  weakestDirectedEdge, chooseEdgesToReverse, reverseEdges, makeAcyclic,
} from '../src/layout/layered/cycleRemoval.js';
import { assignLevelsByPeeling } from '../src/layout/layered/layerAssignment.js';
import {
  setInTree, addBothEnds, growTightTree, seedTightTree, buildTightTree,
  cutValueAndTailSegment, findNegativeCutEdge, normaliseLevels, optimiseLayering,
  layerComponent, assignLevelsToComponents,
} from '../src/layout/layered/networkSimplex.js';
import { kCores, pageRank } from '../src/layout/layered/nodeRanking.js';
import { mergeTwins } from '../src/layout/layered/twinMerging.js';
import { inferEdgeDirections } from '../src/layout/layered/edgeDirection.js';

/** A link with an arrowhead at end 2, i.e. one that states "id1 -> id2". */
const forwardLink = () => ({ sign: 1, a2: true });
/** A link with no arrowheads: orientation without assertion. */
const bareLink = () => ({ sign: 1 });

/** An edge as the layout phases want it: aggregate id pair plus member links. */
const edge = (id, id1, id2, links = [forwardLink()]) => ({ id, id1, id2, links });

/** A minimal layout item. Every phase reads `parents`/`children`, so they are never omitted. */
function item(id, extra = {}) {
  return {
    id,
    c: '0',
    x: 0,
    y: 0,
    lc: 1,
    level: 0,
    col: undefined,
    orderPos: 0,
    barycenter: Infinity,
    parents: [],
    children: [],
    parentEdges: [],
    childEdges: [],
    extentsAlongLevel: { before: 10, after: 10 },
    extentsBetweenLevels: { before: 10, after: 10 },
    ...extra,
  };
}

const byId = (...items) => {
  const map = {};
  items.forEach((one) => { map[one.id] = one; });
  return map;
};

// --- edgeDirection: the three tiers of evidence ---------------------------------------------------
{
  // Tier 1. An arrowhead at end 2 makes end 2 the head, and the direction counts as STATED --
  // `directionInferred` false is what stops the reversal heuristic from picking this edge first.
  const [resolved] = inferEdgeDirections([{ id: 'e', id1: 'a', id2: 'b', links: [forwardLink()] }]);
  assert.strictEqual(resolved.head, 'b');
  assert.strictEqual(resolved.tail, 'a');
  assert.strictEqual(resolved.directionInferred, false);
  assert.strictEqual(resolved.netDirection, -1);
  // head/tail are always the two declared ends, whichever way round they came out.
  assert.deepStrictEqual([resolved.head, resolved.tail].sort(), ['a', 'b']);
}
{
  // The magnitude of `netDirection` IS the confidence, so agreeing arrowheads accumulate. Three links
  // all pointing a->b must outrank one link pointing the other way.
  const [strong] = inferEdgeDirections([{
    id: 'e', id1: 'a', id2: 'b', links: [forwardLink(), forwardLink(), forwardLink()],
  }]);
  const [weak] = inferEdgeDirections([{ id: 'e', id1: 'a', id2: 'b', links: [forwardLink()] }]);
  assert.strictEqual(strong.head, 'b');
  assert.ok(Math.abs(strong.netDirection) > Math.abs(weak.netDirection),
    'more arrowheads means a more strongly held direction');
}
{
  // Opposing arrowheads cancel exactly, which drops the edge to tier 3 -- and tier 3 reports zero
  // confidence, so this becomes a free-to-reverse edge. That is the seam tier 1 of the reversal
  // heuristic fires on.
  const [split] = inferEdgeDirections([{
    id: 'e', id1: 'a', id2: 'b', links: [{ sign: 1, a1: true }, { sign: 1, a2: true }],
  }]);
  assert.strictEqual(split.netDirection, 0);
  assert.strictEqual(split.directionInferred, true, 'arrowheads spoke but said nothing');
}
{
  // Tier 2. Unarrowed links still orient the edge, but the resolution is marked INFERRED. Note the
  // polarity: `unarrowed -= sign`, so a bare link with sign 1 makes id2 the head, matching what an
  // arrow at end 2 would have said.
  const [resolved] = inferEdgeDirections([{ id: 'e', id1: 'a', id2: 'b', links: [bareLink()] }]);
  assert.strictEqual(resolved.head, 'b');
  assert.strictEqual(resolved.directionInferred, true);
  assert.strictEqual(resolved.netDirection, -1);
  // Declared the other way round, so tier 2 and tier 3 DISAGREE. Above, `a`/`b` with a bare link puts the
  // head at `b`, which is also what the id-order fallback would say -- the two tiers coincide and a gate
  // that dropped negative totals through to tier 3 would look correct. Here tier 2 says `a` and tier 3
  // would say `b`, so the answer names which tier actually fired.
  const [reversed] = inferEdgeDirections([{ id: 'e', id1: 'b', id2: 'a', links: [bareLink()] }]);
  assert.strictEqual(reversed.head, 'a', 'tier 2 decided, not the id-order fallback');
  assert.strictEqual(reversed.tail, 'b');
  assert.strictEqual(reversed.netDirection, -1, 'a negative total is still a decision');
  // An arrowhead anywhere in the bundle overrides every bare link, however many there are.
  const [dominated] = inferEdgeDirections([{
    id: 'e', id1: 'a', id2: 'b', links: [bareLink(), bareLink(), { sign: -1, a2: true }],
  }]);
  assert.strictEqual(dominated.head, 'a', 'the single arrow wins outright');
  assert.strictEqual(dominated.directionInferred, false);
  // And the CONFIDENCE is the winning tier's total alone: +1 from the one arrow, not that plus the -2 the
  // two bare links contributed. Mixing the tiers here would report -1 -- the wrong magnitude AND the wrong
  // sign, which is what `chooseEdgesToReverse` sorts on.
  assert.strictEqual(dominated.netDirection, 1, 'the arrowed total only');
}
{
  // `sign` is what records whether a member link runs WITH or AGAINST the aggregate, and every fixture
  // above uses sign 1 -- which makes each contribution indistinguishable from a constant step. A link
  // against the aggregate has to push the other way.
  const [againstArrow] = inferEdgeDirections([{
    id: 'e', id1: 'a', id2: 'b', links: [{ sign: -1, a1: true }],
  }]);
  assert.strictEqual(againstArrow.head, 'b', 'an arrow at end 1 on a REVERSED link points at end 2');
  assert.strictEqual(againstArrow.netDirection, -1);
  assert.strictEqual(againstArrow.directionInferred, false);

  const [againstBare] = inferEdgeDirections([{ id: 'e', id1: 'a', id2: 'b', links: [{ sign: -1 }] }]);
  assert.strictEqual(againstBare.head, 'a', 'and a reversed bare link orients the other way too');
  assert.strictEqual(againstBare.netDirection, 1);
  assert.strictEqual(againstBare.directionInferred, true);

  // Two links of opposite sign cancel in the bare tier as well, dropping to the id-order fallback.
  const [cancelled] = inferEdgeDirections([{
    id: 'e', id1: 'b', id2: 'a', links: [{ sign: 1 }, { sign: -1 }],
  }]);
  assert.strictEqual(cancelled.netDirection, 0);
  assert.strictEqual(cancelled.head, 'b', 'tier 3: the larger id');
}
{
  // Tier 3. No evidence at all: the LARGER id becomes the head. Arbitrary but deterministic, which is
  // the whole point -- the layout must not shuffle between renders of the same data.
  const [ab] = inferEdgeDirections([{ id: 'e', id1: 'a', id2: 'b', links: [] }]);
  const [ba] = inferEdgeDirections([{ id: 'e', id1: 'b', id2: 'a', links: [] }]);
  assert.strictEqual(ab.head, 'b');
  assert.strictEqual(ba.head, 'b', 'and the answer does not depend on which end was declared first');
  assert.strictEqual(ab.netDirection, 0);
}
{
  // Non-destructive: copies are returned and the input edges keep their own shape.
  const input = [{ id: 'e', id1: 'a', id2: 'b', links: [forwardLink()] }];
  const [out] = inferEdgeDirections(input);
  assert.notStrictEqual(out, input[0]);
  assert.strictEqual(input[0].head, undefined);
  assert.strictEqual(out.links, input[0].links, 'the link list itself is shared, not cloned');
  assert.deepStrictEqual(inferEdgeDirections([]), [], 'empty in, empty out');
}

// --- cycleDetection: incidence ---------------------------------------------------------------------
{
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'c')]);
  // Directed view: only the TAIL records the edge, so `vMap` is a successor-index list. The head still
  // gets an (empty) entry, which is what lets Tarjan iterate `vMap` as its vertex list.
  const out = buildIncidence(directed, true);
  assert.deepStrictEqual(out.vMap, { b: [1], a: [0], c: [] });
  assert.strictEqual(out.V, 3, 'every distinct endpoint counts once');
  assert.deepStrictEqual(out.eMap, { e1: 0, e2: 1 }, 'eMap indexes into `edges` by edge id');
  assert.strictEqual(out.edges, directed, 'the edge array is carried by reference, not copied');

  // Undirected view: each edge is listed at BOTH ends. `b` therefore sees both of its edges.
  const both = buildIncidence(directed, false);
  assert.deepStrictEqual(both.vMap, { b: [0, 1], a: [0], c: [1] });
  assert.strictEqual(both.V, 3, 'V does not depend on the direction flag');
}
{
  assert.deepStrictEqual(buildIncidence([], true), { vMap: {}, eMap: {}, edges: [], V: 0 });
  // A self-loop is ONE vertex, and in the directed view it lists its own edge once -- the head branch
  // finds the entry already created by the tail.
  const loop = inferEdgeDirections([edge('s', 'a', 'a')]);
  const incidence = buildIncidence(loop, true);
  assert.strictEqual(incidence.V, 1);
  assert.deepStrictEqual(incidence.vMap, { a: [0] });
}
{
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'a', 'c')]);
  const { directedAdjacency, incidence } = buildDirectedAdjacency(directed);
  // The adjacency is heads-reachable-in-one-step, and sinks appear with an empty list so callers can
  // iterate it as the vertex set. `assignLevelsByPeeling` relies on exactly that.
  assert.deepStrictEqual(directedAdjacency, { a: ['b', 'c'], b: [], c: [] });
  assert.deepStrictEqual(Object.keys(directedAdjacency).sort(), Object.keys(incidence.vMap).sort());
  // Default is the UNDIRECTED incidence, which is what `layerComponent` goes on to hand the tight-tree
  // builder -- it has to walk edges from either end.
  assert.deepStrictEqual(incidence.vMap.b, [0]);
}

// --- cycleDetection: Tarjan -----------------------------------------------------------------------
{
  const acyclic = buildIncidence(inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'c')]), true);
  assert.strictEqual(findCyclicSubgraph(acyclic, new Set(), true), undefined,
    'a chain has no strongly connected component bigger than one vertex');
  assert.strictEqual(findCyclicSubgraph(acyclic, new Set(), false), undefined);
}
{
  // A self-loop is deliberately NOT reported: the component is a single vertex, and `component.size <= 1`
  // rejects it. That is why `assignLevelsByPeeling` can still hang on self-looping data -- nothing
  // upstream removes them.
  const loop = buildIncidence(inferEdgeDirections([edge('s', 'a', 'a')]), true);
  assert.strictEqual(findCyclicSubgraph(loop, new Set(), true), undefined);
}
{
  // a -> b -> a. Two vertices in one component, so a cycle exists.
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'a')]);
  const graph = buildIncidence(directed, true);
  assert.strictEqual(findCyclicSubgraph(graph, new Set(), false), true,
    'the cheap mode answers only "is there a cycle"');

  const sub = findCyclicSubgraph(graph, new Set(), true);
  assert.strictEqual(sub.V, 2);
  assert.deepStrictEqual(Object.keys(sub.vMap).sort(), ['a', 'b']);
  assert.strictEqual(sub.edges.length, 2, 'the directed view lists each edge at one end only');
  // Every index in vMap must address a real slot in `edges`; that internal consistency is what the
  // enumeration below depends on.
  Object.values(sub.vMap).flat().forEach((index) => {
    assert.ok(sub.edges[index], `edge index ${index} resolves`);
  });
}
{
  // DEVIATION PINNED. Handed an UNDIRECTED incidence, the subgraph rebuild appends an internal edge
  // twice -- once per endpoint -- because the filter tests `edge.head` rather than which end is being
  // walked. Two edges become four. Left as found; the indices stay consistent, so nothing breaks.
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'a')]);
  const undirected = buildIncidence(directed, false);
  const sub = findCyclicSubgraph(undirected, new Set(), true);
  assert.strictEqual(sub.edges.length, 4, 'each of the two edges appears twice');
  assert.strictEqual(sub.V, 2, 'the vertex count is still right');
}
{
  // Excluded vertices are skipped outright, which is how the enumeration loop retires start points.
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'a')]);
  const graph = buildIncidence(directed, true);
  assert.strictEqual(findCyclicSubgraph(graph, new Set(['a']), false), undefined,
    'excluding either end of the cycle makes the rest acyclic');
}

// --- cycleDetection: Johnson ----------------------------------------------------------------------
{
  // Triangle a -> b -> c -> a.
  const directed = inferEdgeDirections([
    edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'a'),
  ]);
  const graph = buildIncidence(directed, true);
  const excluded = new Set();
  const cycles = enumerateCycles(graph, excluded);

  assert.ok(cycles.length >= 1, 'the triangle is found');
  // Every reported cycle is a list of edges drawn from this graph -- the shape callers rely on.
  cycles.forEach((cycle) => {
    assert.ok(Array.isArray(cycle) && cycle.length > 0);
    cycle.forEach(one => assert.ok(directed.includes(one), 'edges are the caller\'s own objects'));
  });
  // The start vertex is retired and `V` decremented, so a caller re-running against the same graph does
  // not see the same loop reported once per rotation.
  assert.ok(excluded.size >= 1);
  assert.ok(graph.V < 3, 'V is mutated as start points are used up');
}
{
  // An acyclic graph yields nothing, but the loop still retires its start points until fewer than three
  // vertices remain -- that is the MIN_CYCLIC_SIZE floor, not a cycle-related decision.
  const directed = inferEdgeDirections([edge('e1', 'a', 'b'), edge('e2', 'b', 'c')]);
  const graph = buildIncidence(directed, true);
  assert.deepStrictEqual(enumerateCycles(graph, new Set()), []);
}
/**
 * Two cycles of DIFFERENT lengths sharing one edge, plus a vertex reachable from the cycle but in
 * neither of them. Nothing here is interchangeable: a triangle on its own makes every vertex, every
 * edge and every rotation equivalent, so it cannot tell a correct enumeration from one that reports the
 * wrong edge list, drops the closing edge, keeps a stale path prefix, or blocks the wrong vertex.
 *
 * a->b->c->a is the 3-cycle; b->c->d->b is the second, sharing `bc`; c->e leaves the component.
 */
const sharedEdgeCycles = () => inferEdgeDirections([
  edge('ab', 'a', 'b'), edge('bc', 'b', 'c'), edge('ca', 'c', 'a'),
  edge('cd', 'c', 'd'), edge('db', 'd', 'b'), edge('ce', 'c', 'e'),
]);

{
  const graph = buildIncidence(sharedEdgeCycles(), true);
  const excluded = new Set();
  const cycles = enumerateCycles(graph, excluded);

  // EXACT edge lists, in order. This is the load-bearing assertion for the whole of Johnson: the second
  // cycle begins with `bc`, which is only on the path because `path.push(edge)` ran on the recursive
  // branch and `path.pop()` unwound it again afterwards; the closing edge (`ca`, `db`) is only present
  // because the cycle is reported as `[...path, edge]` rather than `[...path]`; and the two cycles are
  // reported once each rather than once per rotation only because each start vertex is retired.
  assert.deepStrictEqual(cycles.map(cycle => cycle.map(one => one.id)),
    [['ab', 'bc', 'ca'], ['bc', 'cd', 'db']]);
  // `e` is reachable from the component but in no cycle, so it never appears.
  assert.ok(!cycles.flat().some(one => one.id === 'ce'));
  // Start points are retired in vMap order and only as far as the floor allows: `a` and `b` are used,
  // then V drops to 3 and the cheap acyclic check ends the sweep. Asserted as an ordered list, so a
  // start-index shift or a missing retirement is visible.
  assert.deepStrictEqual([...excluded], ['a', 'b']);
  assert.strictEqual(graph.V, 3, 'V is decremented once per start actually used');
}
{
  // The same graph through Tarjan. The component is {a, b, c, d}; `e` is outside it, so the edge c->e
  // must NOT be pulled into the rebuilt subgraph -- that is the `component.has(edge.head)` half of the
  // filter, and every earlier fixture has a component that swallows every edge, which cannot tell it
  // apart from `component.has(edge.tail)` or from no containment test at all.
  const sub = findCyclicSubgraph(buildIncidence(sharedEdgeCycles(), true), new Set(), true);
  assert.strictEqual(sub.V, 4);
  assert.deepStrictEqual(Object.keys(sub.vMap), ['d', 'c', 'b', 'a'], 'stack pop order, deepest first');
  assert.deepStrictEqual(sub.edges.map(one => one.id), ['db', 'ca', 'cd', 'bc', 'ab']);
  assert.ok(!sub.edges.some(one => one.id === 'ce'),
    'the edge leaving the component is filtered out');
  // vMap indices address the rebuilt `edges` array, not the original one.
  assert.deepStrictEqual(sub.vMap, {
    d: [0], c: [1, 2], b: [3], a: [4],
  });
}
{
  // The DFS root sits OUTSIDE the cycle: z->a, a<->b. So the component is completed inside the
  // recursion, and the only thing that carries it back out to the caller is the `if (found) return
  // found` on the recursive branch. Every earlier fixture starts the walk on a cycle member, where the
  // component is completed at the top-level frame and the inner propagation is never exercised.
  const directed = inferEdgeDirections([edge('za', 'z', 'a'), edge('ab', 'a', 'b'), edge('ba', 'b', 'a')]);
  assert.deepStrictEqual(Object.keys(buildIncidence(directed, true).vMap), ['z', 'a', 'b'],
    'z is the first vertex the outer loop tries, and it is not in the cycle');
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), true);
  const sub = findCyclicSubgraph(buildIncidence(directed, true), new Set(), true);
  assert.strictEqual(sub.V, 2);
  assert.deepStrictEqual(Object.keys(sub.vMap).sort(), ['a', 'b'], 'z is not in the component');
}
{
  // Blocking is what makes Johnson output-sensitive, and it only does any work when a vertex is reached
  // by more than one path. In this diamond `d` is reached through both `b` and `c`, so it is blocked on
  // the first descent and must be unblocked when the cycle through it closes -- otherwise the second
  // cycle is never found. Two cycles, differing only in their middle vertex.
  const directed = inferEdgeDirections([
    edge('ab', 'a', 'b'), edge('ac', 'a', 'c'), edge('bd', 'b', 'd'), edge('cd', 'c', 'd'),
    edge('da', 'd', 'a'),
  ]);
  const graph = buildIncidence(directed, true);
  const cycles = enumerateCycles(graph, new Set());
  assert.deepStrictEqual(cycles.map(cycle => cycle.map(one => one.id)),
    [['ab', 'bd', 'da'], ['ac', 'cd', 'da']],
    'both routes through the diamond are reported, so `d` was unblocked between them');
}
{
  // Disjoint components: the outer loop keeps going after the first component is exhausted, and each
  // component contributes its own cycle. A single-component fixture cannot show that the sweep continues.
  const directed = inferEdgeDirections([
    edge('ab', 'a', 'b'), edge('ba', 'b', 'a'),
    edge('xy', 'x', 'y'), edge('yz', 'y', 'z'), edge('zx', 'z', 'x'),
  ]);
  const graph = buildIncidence(directed, true);
  const excluded = new Set();
  assert.deepStrictEqual(enumerateCycles(graph, excluded).map(cycle => cycle.map(one => one.id)),
    [['ab', 'ba'], ['xy', 'yz', 'zx']]);
  assert.deepStrictEqual([...excluded], ['a', 'b', 'x']);
}
/** A complete digraph on the first `n` letters: every ordered pair is an edge. */
const completeDigraph = (n) => {
  const ids = 'abcdef'.slice(0, n).split('');
  const list = [];
  ids.forEach((tail) => {
    ids.forEach((head) => { if (tail !== head) list.push(edge(`${tail}${head}`, tail, head)); });
  });
  return inferEdgeDirections(list);
};

{
  // The MAX_CYCLES cap. K5 holds 83 cycles, which is under the cap of 100, so the search runs to
  // completion; K6 holds far more, and the cap stops it at 102 -- the search is abandoned mid-vertex, so
  // the count overshoots the cap by however many the current frame had already closed. Both numbers are
  // needed: the uncapped one proves the enumeration is not being truncated by something else, and the
  // capped one is the only fixture in the suite that reaches the `capped` flag at all.
  assert.strictEqual(enumerateCycles(buildIncidence(completeDigraph(5), true), new Set()).length, 83,
    'under the cap, every cycle is reported');
  assert.strictEqual(enumerateCycles(buildIncidence(completeDigraph(6), true), new Set()).length, 102,
    'over the cap, the search unwinds instead of running away');
}
{
  // The UNDIRECTED incidence, which is the other half of what `buildIncidence` is for and what
  // `layerComponent` hands the tight-tree builder. Every edge is listed at both ends, so the enumeration
  // walks each one from either side and a single edge is itself a two-step cycle. That is not a
  // curiosity: it is the only mode in which the blocked set does any real work, because a vertex is now
  // reached repeatedly, and the whole `blockedBy` bookkeeping -- who is waiting on whom, the cascade in
  // `unblock`, clearing the waiting set afterwards, resetting the map between start points -- is dead
  // code against a directed acyclic-ish fixture.
  //
  // a-b, a-c, b-a, b-c, b-d. `d` is a leaf, `c` has two edges, `a` and `b` are doubly joined, so no two
  // vertices have the same degree profile.
  const directed = inferEdgeDirections([
    edge('ab', 'a', 'b'), edge('ac', 'a', 'c'), edge('ba', 'b', 'a'),
    edge('bc', 'b', 'c'), edge('bd', 'b', 'd'),
  ]);
  const graph = buildIncidence(directed, false);
  assert.deepStrictEqual(graph.vMap, {
    a: [0, 1, 2], b: [0, 2, 3, 4], c: [1, 3], d: [4],
  });
  const excluded = new Set();
  // EXACT and in order. Nine cycles: the four self-pairs of an edge walked from both ends, the two
  // orientations of the a/b double edge, two three-edge loops a-b-c-a, and the leaf edge b-d. A vertex
  // that is blocked and never woken loses the `ba`-rooted entries; one that is woken too eagerly, or
  // whose waiting set is never cleared, gains entries that revisit an edge over and over.
  assert.deepStrictEqual(enumerateCycles(graph, excluded).map(cycle => cycle.map(one => one.id)), [
    ['ab', 'ab'], ['ab', 'ba'], ['ab', 'bc', 'ac'], ['ac', 'ac'],
    ['ba', 'ab'], ['ba', 'ba'], ['ba', 'bc', 'ac'], ['bc', 'bc'], ['bd', 'bd'],
  ]);
  assert.deepStrictEqual([...excluded], ['a', 'b']);
  assert.strictEqual(graph.V, 2);
}
{
  // A second undirected fixture whose two start points share a neighbourhood, so the dependency map left
  // over from the FIRST start point is still relevant to the second. Resetting `blockedBy` between
  // starts is what stops those stale entries being followed; without the reset, `cb` gets re-walked and
  // longer spurious loops appear. No single-start fixture can show that.
  const directed = inferEdgeDirections([
    edge('ad', 'a', 'd'), edge('bc', 'b', 'c'), edge('bd', 'b', 'd'),
    edge('cb', 'c', 'b'), edge('cd', 'c', 'd'),
  ]);
  const graph = buildIncidence(directed, false);
  const excluded = new Set();
  assert.deepStrictEqual(enumerateCycles(graph, excluded).map(cycle => cycle.map(one => one.id)), [
    ['ad', 'ad'], ['bd', 'bc', 'cd'], ['bd', 'bd'], ['bd', 'cb', 'cd'],
    ['cd', 'bc', 'bd'], ['cd', 'cb', 'bd'], ['cd', 'cd'],
  ]);
  assert.deepStrictEqual([...excluded], ['a', 'd']);
}
{
  // The cap sits exactly ON its boundary here. Undirected K4 with one arc missing yields precisely 100
  // cycles, which is MAX_CYCLES -- so the last of them is reported and the check `cycles.length <
  // MAX_CYCLES` then trips, ending the search with nothing further to find. A cap tested with `<=`
  // instead would keep unblocking for one more round and return 102. The K6 case above overshoots the
  // cap by two and cannot tell the two tests apart; only a fixture whose true count lands on the
  // boundary can.
  const arcs = [];
  'abcd'.split('').forEach((tail) => {
    'abcd'.split('').forEach((head) => {
      if (tail !== head && `${tail}${head}` !== 'ac') arcs.push(edge(`${tail}${head}`, tail, head));
    });
  });
  const graph = buildIncidence(inferEdgeDirections(arcs), false);
  const excluded = new Set();
  assert.strictEqual(enumerateCycles(graph, excluded).length, 100, 'exactly at the cap');
  assert.deepStrictEqual([...excluded], ['a', 'b']);
}
{
  // Every vertex already excluded. The sweep must still terminate and report nothing: the outer loop's
  // bound has to stop at the last real vertex, because with every start skipped none of the early exits
  // inside the body ever runs. A fixture with any usable start point exits through the level floor long
  // before the bound matters.
  const graph = buildIncidence(inferEdgeDirections([edge('ab', 'a', 'b')]), true);
  const excluded = new Set(['a', 'b']);
  assert.deepStrictEqual(enumerateCycles(graph, excluded), []);
  assert.strictEqual(graph.V, 2, 'nothing was retired, so nothing was decremented');
}
{
  // The rebuilt subgraph's vMap KEY ORDER is the stack pop order, deepest member first -- and it is the
  // order `enumerateCycles` then uses to pick start points, so it decides which cycle is reported first.
  // Here `a` is excluded, leaving the b-c edge as the component; reached from `c`, the pop order is
  // c then b. A root chosen differently (an excluded vertex visited anyway, or a visited one revisited)
  // produces the same member set in the opposite order.
  const graph = buildIncidence(inferEdgeDirections([
    edge('ad', 'a', 'd'), edge('bc', 'b', 'c'), edge('ca', 'c', 'a'),
  ]), false);
  const sub = findCyclicSubgraph(graph, new Set(['a']), true);
  assert.strictEqual(sub.V, 2);
  assert.deepStrictEqual(Object.keys(sub.vMap), ['c', 'b'], 'popped deepest-first from `c`');
  assert.deepStrictEqual(sub.vMap, { c: [0], b: [1] });
  assert.deepStrictEqual(sub.edges.map(one => one.id), ['bc', 'bc'],
    'the undirected duplicate, as pinned above');
}

// --- cycleRemoval: choosing what to flip ----------------------------------------------------------
{
  // An INFERRED edge wins outright over a stated one, even when its direction signal is much stronger --
  // flipping a deduced direction misrepresents nothing the user asserted. This ordering is load-bearing:
  // the magnitude comparison only runs among the preferred class.
  const stated = { id: 'stated', netDirection: 1, directionInferred: false };
  const guessed = { id: 'guessed', netDirection: 9, directionInferred: true };
  assert.strictEqual(weakestDirectedEdge([stated, guessed]).id, 'guessed');
  // With no inferred edges the whole set is considered, and the smallest magnitude wins.
  const strong = { id: 'strong', netDirection: -7, directionInferred: false };
  assert.strictEqual(weakestDirectedEdge([stated, strong]).id, 'stated');
  // Magnitude, not sign: -1 is as weak as +1, and the reduce keeps the first on a tie.
  assert.strictEqual(
    weakestDirectedEdge([{ id: 'neg', netDirection: -1 }, { id: 'pos', netDirection: 1 }]).id, 'neg',
  );
  assert.strictEqual(weakestDirectedEdge([stated]).id, 'stated', 'a single edge is its own answer');
}
{
  // A single cycle needs no cross-cycle comparison, so exactly one edge comes back.
  const cycle = [
    { id: 'e1', netDirection: 5, directionInferred: false },
    { id: 'e2', netDirection: 1, directionInferred: false },
  ];
  assert.deepStrictEqual(chooseEdgesToReverse([cycle], {}), { e2: true });
  // ...and when every edge in it has already been flipped, the FIRST edge is the last resort. Without
  // that fallback the reduce would run on an empty array and throw.
  assert.deepStrictEqual(chooseEdgesToReverse([cycle], { e1: true, e2: true }), { e1: true });
  // An already-flipped edge is simply not a candidate, so the other one is picked despite being stronger.
  assert.deepStrictEqual(chooseEdgesToReverse([cycle], { e2: true }), { e1: true });
  // ...and the other way round. This is the case that shows the `usable.length > 0` gate rather than the
  // fallback: with ONE edge left it must still go through the weakest-edge choice, and here that edge is not
  // the cycle's first -- whereas the line above leaves `e1`, which is the first, so the two paths agree and
  // the gate could just as well have been `> 1`.
  assert.deepStrictEqual(chooseEdgesToReverse([cycle], { e1: true }), { e2: true });
}
{
  // Tier 1: any zero-confidence choice makes the answer ONLY the zero-confidence ones, however many
  // other cycles were examined. Free flips are always preferred to cheap ones.
  const free = { id: 'free', netDirection: 0, directionInferred: true };
  const costly = { id: 'costly', netDirection: 3, directionInferred: false };
  const other = { id: 'other', netDirection: 4, directionInferred: false };
  assert.deepStrictEqual(chooseEdgesToReverse([[free], [costly, other]], {}), { free: true });
}
{
  // Tier 2: no free edge, but one edge sits in both cycles -- flipping it once breaks both, so it is
  // returned alone rather than one edge per cycle.
  const shared = { id: 'shared', netDirection: 1, directionInferred: false };
  const a = { id: 'a', netDirection: 2, directionInferred: false };
  const b = { id: 'b', netDirection: 3, directionInferred: false };
  assert.deepStrictEqual(chooseEdgesToReverse([[shared, a], [shared, b]], {}), { shared: true });
}
{
  // Tier 3: disjoint cycles with nothing free and nothing shared -- one edge per cycle, so both loops
  // are broken in a single round.
  const chosen = chooseEdgesToReverse([
    [{ id: 'p', netDirection: 1, directionInferred: false },
      { id: 'q', netDirection: 2, directionInferred: false }],
    [{ id: 'r', netDirection: 1, directionInferred: false },
      { id: 's', netDirection: 2, directionInferred: false }],
  ], {});
  assert.deepStrictEqual(chosen, { p: true, r: true });
}
{
  // `reverseEdges` swaps the PAIR, and does so from either starting orientation. The second assignment
  // reads the already-updated `head`, which is what makes it a swap rather than two independent tests --
  // so both directions have to be checked or the coupling is unproven.
  const forwards = { id: 'e', id1: 'a', id2: 'b', head: 'b', tail: 'a' };
  const backwards = { id: 'f', id1: 'a', id2: 'b', head: 'a', tail: 'b' };
  reverseEdges([forwards, backwards], { e: true, f: true });
  assert.deepStrictEqual(forwards, { id: 'e', id1: 'a', id2: 'b', head: 'a', tail: 'b' });
  assert.deepStrictEqual(backwards, { id: 'f', id1: 'a', id2: 'b', head: 'b', tail: 'a' });
  // Reversing twice is the identity, which is what makes the `alreadyReversed` bookkeeping necessary.
  reverseEdges([forwards], { e: true });
  assert.strictEqual(forwards.head, 'b');
}
{
  // The walk stops once every named edge has been found, so untouched edges keep their orientation and a
  // long edge list is not traversed in full.
  const edges = [
    { id: 'e1', id1: 'a', id2: 'b', head: 'b', tail: 'a' },
    { id: 'e2', id1: 'b', id2: 'c', head: 'c', tail: 'b' },
  ];
  reverseEdges(edges, { e1: true });
  assert.strictEqual(edges[0].head, 'a');
  assert.strictEqual(edges[1].head, 'c', 'untouched');
  reverseEdges(edges, {});
  assert.strictEqual(edges[0].head, 'a', 'an empty request is a no-op');
}
{
  // The whole point: after `makeAcyclic` no cycle remains, and it gets there by flipping edges rather
  // than dropping them -- the edge count and the id1/id2 pairs are untouched.
  const directed = inferEdgeDirections([
    edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'a'),
  ]);
  const before = directed.map(({ id, id1, id2 }) => ({ id, id1, id2 }));
  makeAcyclic(directed);
  assert.deepStrictEqual(directed.map(({ id, id1, id2 }) => ({ id, id1, id2 })), before);
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), undefined);
  // Every edge still has head/tail drawn from its own declared ends.
  directed.forEach((one) => {
    assert.deepStrictEqual([one.head, one.tail].sort(), [one.id1, one.id2].sort());
  });
  // Idempotent: a second run finds nothing to do, so the orientation is stable.
  const after = directed.map(({ id, head }) => ({ id, head }));
  makeAcyclic(directed);
  assert.deepStrictEqual(directed.map(({ id, head }) => ({ id, head })), after);
}
{
  // Two independent triangles are both broken in one call.
  const directed = inferEdgeDirections([
    edge('a1', 'a', 'b'), edge('a2', 'b', 'c'), edge('a3', 'c', 'a'),
    edge('b1', 'x', 'y'), edge('b2', 'y', 'z'), edge('b3', 'z', 'x'),
  ]);
  makeAcyclic(directed);
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), undefined);
}
{
  // Degenerate inputs. An empty edge list and an already-acyclic one both come back untouched, and a
  // SELF-LOOP survives -- Tarjan will not report a one-vertex component, so nothing here removes it.
  // That is the documented reason `assignLevelsByPeeling` can hang on self-looping data.
  assert.doesNotThrow(() => makeAcyclic([]));
  const loop = inferEdgeDirections([edge('s', 'a', 'a')]);
  makeAcyclic(loop);
  assert.strictEqual(loop[0].head, 'a');
  assert.strictEqual(loop[0].tail, 'a', 'the self-loop is still there');
}

{
  // `Math.abs` is applied to BOTH sides of the comparison. A strongly-held NEGATIVE direction is the only
  // fixture that shows the abs on the accumulator: without it the test reads `abs(2) < -9`, which is false,
  // so the strong edge is kept and the weak one discarded. Every other fixture in this suite has a
  // non-negative running best, where dropping that abs changes nothing.
  assert.strictEqual(weakestDirectedEdge([
    { id: 'strongNeg', netDirection: -9, directionInferred: false },
    { id: 'mild', netDirection: 2, directionInferred: false },
  ]).id, 'mild');
}
{
  // NO cycles at all. The single-cycle shortcut must not claim this case -- it indexes `cycles[0]`
  // unconditionally, so a gate of `<= 1` throws here rather than falling through to the empty tiers.
  assert.deepStrictEqual(chooseEdgesToReverse([], {}), {});
}
{
  // ONE cycle listing the same edge twice, which the undirected enumeration really does produce (see the
  // `['ab', 'ab']` cycles above). The shortcut returns the weakest edge; the general path would tally that
  // repeat as an edge shared by two cycles and return it instead. So this is the fixture that shows the
  // `cycles.length === 1` branch is actually taken rather than being a redundant fast path.
  const repeated = [
    { id: 'dup', netDirection: 5, directionInferred: false },
    { id: 'dup', netDirection: 5, directionInferred: false },
    { id: 'weak', netDirection: 1, directionInferred: false },
  ];
  assert.deepStrictEqual(chooseEdgesToReverse([repeated], {}), { weak: true });
}
{
  // MULTI-CYCLE with an already-reversed edge. Every other multi-cycle fixture passes an empty
  // `alreadyReversed`, which makes the per-cycle filter, the `usable.length` gate and the choice of what
  // goes into `usableCycles` all indistinguishable from doing nothing. Here `x` is the strongest edge in
  // both cycles AND the only shared one, so any variant that lets it back into candidacy or into the
  // sharing tally returns `x` instead of the two per-cycle choices.
  const cycles = [
    [{ id: 'x', netDirection: 9, directionInferred: false },
      { id: 'p', netDirection: 1, directionInferred: false }],
    [{ id: 'x', netDirection: 9, directionInferred: false },
      { id: 'q', netDirection: 2, directionInferred: false }],
  ];
  assert.deepStrictEqual(chooseEdgesToReverse(cycles, { x: true }), { p: true, q: true });
}
{
  // A cycle with NOTHING left to offer, alongside one that has. The `usable.length > 0` gate is what stops
  // `weakestDirectedEdge` being handed an empty array -- its `reduce` has no seed, so that throws. The
  // fallback is the cycle's FIRST edge, and the first is weaker here than the second, so picking the last
  // instead is visible in the result rather than only in the ordering.
  const spent = [
    { id: 'a1', netDirection: 3, directionInferred: false },
    { id: 'a2', netDirection: 4, directionInferred: false },
  ];
  const fresh = [
    { id: 'b1', netDirection: 5, directionInferred: false },
    { id: 'b2', netDirection: 6, directionInferred: false },
  ];
  assert.deepStrictEqual(chooseEdgesToReverse([spent, fresh], { a1: true, a2: true }),
    { a1: true, b1: true });
}
{
  // TIER 2 GENUINELY BEATS TIER 3. The existing shared-edge fixture makes the shared edge also the weakest
  // in both cycles, so tier 2 and tier 3 return the same object and the tally is untested. Here the shared
  // edge is the STRONGEST, so each cycle picks its own weak edge and tier 3 would return two edges; only
  // the occurrence tally can produce the single shared one. This is the load-bearing assertion for the
  // whole tally: the seed, the increment, the `>=` update and the `highestCount > 1` gate all feed it.
  const cycles = [
    [{ id: 'shared', netDirection: 5, directionInferred: false },
      { id: 'p', netDirection: 1, directionInferred: false }],
    [{ id: 'shared', netDirection: 5, directionInferred: false },
      { id: 'q', netDirection: 2, directionInferred: false }],
  ];
  assert.deepStrictEqual(chooseEdgesToReverse(cycles, {}), { shared: true });
}
{
  // A TIE at the top of the tally. Two edges both appear in both cycles, so `count >= highestCount` --
  // rather than `>` -- means the LAST one seen wins. Pinned because it decides which edge is reversed, and
  // note the answer is `v`, not the `u` that each cycle chose for itself: tier 2 overrides the per-cycle
  // choice entirely.
  const both = () => [{ id: 'u', netDirection: 1, directionInferred: false },
    { id: 'v', netDirection: 2, directionInferred: false }];
  assert.deepStrictEqual(chooseEdgesToReverse([both(), both()], {}), { v: true });
}
{
  // Tier 1 tests `=== 0`, not "not positive". A NEGATIVE net direction is still a direction the graph
  // argues for, so it is not free to reverse and the answer must come from a later tier. Every other
  // fixture's chosen edges are positive, where `<= 0` and `=== 0` agree.
  const cycles = [
    [{ id: 'n1', netDirection: -1, directionInferred: false }],
    [{ id: 'costly', netDirection: 3, directionInferred: false },
      { id: 'other', netDirection: 4, directionInferred: false }],
  ];
  assert.deepStrictEqual(chooseEdgesToReverse(cycles, {}), { n1: true, costly: true });
}
{
  // Tier 3 records the CHOSEN edge, not the cycle's first. The existing tier-3 fixture lists each cycle's
  // weakest edge first, so the two are the same edge and the distinction is invisible; here the weakest is
  // second in both cycles.
  assert.deepStrictEqual(chooseEdgesToReverse([
    [{ id: 'q', netDirection: 2, directionInferred: false },
      { id: 'p', netDirection: 1, directionInferred: false }],
    [{ id: 's', netDirection: 2, directionInferred: false },
      { id: 'r', netDirection: 1, directionInferred: false }],
  ], {}), { p: true, r: true });
}
{
  // An id in `toReverse` that matches NO edge. `remaining` never reaches zero, so the loop runs to its
  // bound and the bound had better be `< edges.length`: `<=` reads one past the end and dereferences
  // `undefined.id`, and an `||` between the two conditions does the same. Every other call here names only
  // edges that exist, where `remaining` hits zero and the loop leaves early regardless.
  const only = [{ id: 'e1', id1: 'a', id2: 'b', head: 'b', tail: 'a' }];
  assert.doesNotThrow(() => reverseEdges(only, { absent: true }));
  assert.strictEqual(only[0].head, 'b', 'and nothing was touched');
}
{
  // The early exit is REAL WORK AVOIDED, and "the walk stopped" is only observable by watching the reads.
  // A plain assertion on the untouched edges cannot tell a loop that stopped from one that carried on and
  // skipped everything, so the index accesses are counted directly -- otherwise `remaining` could be
  // seeded wrong, never decremented, or guarded with `>= 0` and no assertion would notice.
  const reads = [];
  const backing = [
    { id: 'e1', id1: 'a', id2: 'b', head: 'b', tail: 'a' },
    { id: 'e2', id1: 'c', id2: 'd', head: 'd', tail: 'c' },
    { id: 'e3', id1: 'e', id2: 'f', head: 'f', tail: 'e' },
  ];
  const watched = new Proxy(backing, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads.push(Number(key));
      return target[key];
    },
  });
  reverseEdges(watched, { e1: true });
  assert.deepStrictEqual(reads, [0], 'the one edge asked for was found first, so the walk stopped there');
  assert.strictEqual(backing[0].head, 'a');

  // An empty request must not walk at all -- `remaining > 0` is false before the first iteration.
  reads.length = 0;
  reverseEdges(watched, {});
  assert.deepStrictEqual(reads, [], 'nothing requested, nothing looked at');
}
{
  // The second assignment reads the ALREADY UPDATED `head`, which the module header spells out. On a
  // well-formed edge `tail` is always the complement of `head`, so reading either gives the same answer --
  // which is why every other fixture here is blind to the coupling. An edge whose head and tail are the
  // same end is the only way to observe which of the two is consulted.
  const malformed = { id: 'q', id1: 'a', id2: 'b', head: 'a', tail: 'a' };
  reverseEdges([malformed], { q: true });
  assert.deepStrictEqual(malformed, { id: 'q', id1: 'a', id2: 'b', head: 'b', tail: 'a' },
    'tail follows from the new head, not from the old tail');
}
{
  // MULTI-ROUND. `excluded` is cleared between rounds because the previous round's exclusions were about
  // the old orientation; keeping them makes the next `findCyclicSubgraph` skip the vertices it most needs
  // and the loop exits with a cycle still in the graph. A single-triangle fixture finishes in one round, so
  // nothing between rounds is exercised at all. Two triangles sharing the edge `bc` need two rounds.
  const directed = inferEdgeDirections([
    edge('ab', 'a', 'b'), edge('ac', 'a', 'c'), edge('bc', 'b', 'c'),
    edge('ca', 'c', 'a'), edge('cb', 'c', 'b'),
  ]);
  makeAcyclic(directed);
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), undefined,
    'still acyclic after a round-to-round handover');
}
{
  // The REVERSED SET, asserted through the exact final orientation. Reversed edges accumulate so a later
  // round cannot pick one again; drop either half of that bookkeeping -- the set passed in, or the
  // recording after the fact -- and this graph settles on a different orientation. Both variants still end
  // up acyclic, so only the orientations themselves can tell them apart. Eight arcs on four vertices, six
  // rounds; every smaller fixture in this suite finishes before the set is ever read.
  const directed = inferEdgeDirections([
    edge('ad', 'a', 'd'), edge('bc', 'b', 'c'), edge('bd', 'b', 'd'), edge('cb', 'c', 'b'),
    edge('cd', 'c', 'd'), edge('da', 'd', 'a'), edge('db', 'd', 'b'), edge('dc', 'd', 'c'),
  ]);
  makeAcyclic(directed);
  assert.deepStrictEqual(directed.map(one => `${one.id}:${one.tail}->${one.head}`), [
    'ad:a->d', 'bc:c->b', 'bd:d->b', 'cb:c->b', 'cd:d->c', 'da:a->d', 'db:d->b', 'dc:d->c',
  ]);
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), undefined);
}
{
  // Cycles are enumerated over the CYCLIC SUBGRAPH, not the whole incidence. Here the cycle is `c <-> d`
  // and `a` sits outside it entirely; run against the full graph the enumeration retires `a` and `c` as
  // start points, runs out of vertices before reaching the loop, and returns nothing -- so no edge is
  // chosen, nothing is reversed, and the while loop never terminates. Every other `makeAcyclic` fixture
  // here is entirely cycle, where the subgraph and the graph are the same thing.
  const directed = inferEdgeDirections([
    edge('ae', 'a', 'e'), edge('ca', 'c', 'a'), edge('dc', 'd', 'c'), edge('cd', 'c', 'd'),
  ]);
  makeAcyclic(directed);
  assert.strictEqual(findCyclicSubgraph(buildIncidence(directed, true), new Set(), false), undefined);
  // The edges outside the cycle are left alone -- only the two-vertex loop needed breaking.
  assert.strictEqual(directed.find(one => one.id === 'ae').head, 'e');
  assert.strictEqual(directed.find(one => one.id === 'ca').head, 'a');
}

// --- layerAssignment: longest-path layering by peeling --------------------------------------------
{
  // A chain gives each vertex the level after its only predecessor.
  const levels = {};
  assignLevelsByPeeling({ a: ['b'], b: ['c'], c: [] }, levels);
  assert.deepStrictEqual(levels, { a: 0, b: 1, c: 2 });
}
{
  // LONGEST path, not shortest. `d` is reachable from `a` in one step and in two; it must sit below the
  // deeper of the two, or the edge a->d would point upwards.
  const levels = {};
  assignLevelsByPeeling({ a: ['b', 'd'], b: ['c'], c: ['d'], d: [] }, levels);
  assert.strictEqual(levels.d, 3);
  assert.ok(levels.d > levels.c && levels.c > levels.b && levels.b > levels.a,
    'every edge points strictly downwards');
}
{
  // A diamond: both middle vertices land on the same level, and the join sits below both.
  const levels = {};
  assignLevelsByPeeling({ a: ['b', 'c'], b: ['d'], c: ['d'], d: [] }, levels);
  assert.deepStrictEqual(levels, { a: 0, b: 1, c: 1, d: 2 });
}
{
  // Disconnected components are layered independently, each getting its own level 0. Isolated vertices
  // are sources by definition.
  const levels = {};
  assignLevelsByPeeling({ a: ['b'], b: [], x: [], y: ['z'], z: [] }, levels);
  assert.deepStrictEqual(levels, { a: 0, x: 0, y: 0, b: 1, z: 1 });
}
{
  // Degenerate: no vertices at all, and a single isolated vertex.
  const empty = {};
  assignLevelsByPeeling({}, empty);
  assert.deepStrictEqual(empty, {});
  const single = {};
  assignLevelsByPeeling({ a: [] }, single);
  assert.deepStrictEqual(single, { a: 0 });
}
{
  // A HOLE in a successor list is not an edge. `if (successor)` skips it, and dropping that guard would
  // record a predecessor under the property key `"undefined"` -- which is why the fixture also contains a
  // vertex with that exact id. Without it the guard is unobservable: the bogus key would sit in the
  // predecessor map unread. With it, the hole in `a`'s list would push that vertex down to level 1.
  const levels = {};
  assignLevelsByPeeling({ a: ['b', undefined], b: [], undefined: [] }, levels);
  assert.deepStrictEqual(levels, { a: 0, undefined: 0, b: 1 },
    'the vertex named "undefined" is still a source');
  // Same for a null hole, which coerces to the key "null".
  const nulls = {};
  assignLevelsByPeeling({ a: ['b', null], b: [], null: [] }, nulls);
  assert.deepStrictEqual(nulls, { a: 0, null: 0, b: 1 });
}
{
  // The caller's `levels` object is written into, not replaced, and pre-existing keys survive -- which is
  // how `assignLevelsToComponents` accumulates one shared map across every component.
  const levels = { untouched: 99 };
  assignLevelsByPeeling({ a: [] }, levels);
  assert.deepStrictEqual(levels, { untouched: 99, a: 0 });
}
{
  // The INPUT graph is read-only. The function copies the key set and tracks progress in its own `assigned`
  // map rather than shrinking the graph, and callers rely on that -- `assignLevelsToComponents` hands the
  // same adjacency map on afterwards. Both the successor arrays' identity and their contents are checked,
  // since a shallow copy shares the arrays and a `splice` on one would not show up as a missing key.
  const successorsOfA = ['b', 'c'];
  const graph = { a: successorsOfA, b: ['d'], c: ['d'], d: [] };
  const levels = {};
  assignLevelsByPeeling(graph, levels);
  assert.deepStrictEqual(levels, { a: 0, b: 1, c: 1, d: 2 });
  assert.deepStrictEqual(Object.keys(graph), ['a', 'b', 'c', 'd'], 'no vertex removed');
  assert.strictEqual(graph.a, successorsOfA, 'the caller keeps its own arrays');
  assert.deepStrictEqual(graph, { a: ['b', 'c'], b: ['d'], c: ['d'], d: [] }, 'and their contents');
}

// --- networkSimplex: the small helpers ------------------------------------------------------------
/** An edge already resolved to head/tail, as everything past `inferEdgeDirections` sees them. */
const arc = (id, tail, head) => ({ id, id1: tail, id2: head, tail, head });

{
  // `setInTree` is keyed by the edge's INDEX, looked up through eMap -- not by id. Everything in the
  // simplex reads `inTree[index]` alongside `graph.edges[index]`, so the indirection has to hold.
  const graph = buildIncidence([arc('e1', 'a', 'b'), arc('e2', 'b', 'c')], false);
  const inTree = [false, false];
  setInTree(graph, inTree, 'e2', true);
  assert.deepStrictEqual(inTree, [false, true]);
  setInTree(graph, inTree, 'e2', false);
  assert.deepStrictEqual(inTree, [false, false]);

  // `addBothEnds` records the vertices, not the edge -- the tight tree is tracked as a vertex set.
  const verts = {};
  addBothEnds(verts, arc('e1', 'a', 'b'));
  assert.deepStrictEqual(verts, { a: true, b: true });
}
{
  // Levels drift negative while subtrees are shifted, so they are rebased to a minimum of zero. The
  // RELATIVE layering is what matters and must be preserved exactly.
  const graph = buildIncidence([arc('x', 'a', 'b'), arc('y', 'b', 'c')], false);
  const levels = { a: -2, b: 0, c: 1 };
  const numbers = normaliseLevels(levels, graph);
  assert.deepStrictEqual(levels, { a: 0, b: 2, c: 3 }, 'shifted, and the gaps are unchanged');
  // The returned list is every level number from 0 to the deepest, INCLUSIVE -- so its length is the
  // level count, which is what `assignLevelsToComponents` maxes over.
  assert.deepStrictEqual(numbers, [0, 1, 2, 3]);
  assert.strictEqual(numbers.length, 4);
  // Idempotent once the minimum is already zero.
  assert.deepStrictEqual(normaliseLevels(levels, graph), [0, 1, 2, 3]);
  assert.deepStrictEqual(levels, { a: 0, b: 2, c: 3 });
}

// --- networkSimplex: tight trees ------------------------------------------------------------------
{
  // a->b, a->c, c->b with levels a:0, b:1, c:1. The first two edges are tight; c->b spans zero levels
  // and so is NOT tight, which is exactly the edge that must stay out of the tree.
  const edges = [arc('t1', 'a', 'b'), arc('t2', 'a', 'c'), arc('t3', 'c', 'b')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false];
  const reached = growTightTree(graph, inTree, 'a', { a: 0, b: 1, c: 1 });

  assert.deepStrictEqual(reached, { a: true, b: true, c: true }, 'the tree spans every vertex');
  assert.deepStrictEqual(inTree, [true, true, false]);
  // The invariant that makes a tight tree useful: shifting the whole tree keeps every member tight,
  // which is only true because no slack edge is inside it.
  const levels = { a: 0, b: 1, c: 1 };
  edges.forEach((one, at) => {
    if (inTree[at]) assert.strictEqual(Math.abs(levels[one.id1] - levels[one.id2]), 1);
  });
}
{
  // The walk is RECURSIVE, not one hop. A chain a->b->c reached from `a` only puts b->c in the tree if
  // the walk continues out of `b`; a fixture whose every tight edge touches the root cannot tell the
  // difference. Both edges must come back tight and every vertex must be reached.
  const edges = [arc('r1', 'a', 'b'), arc('r2', 'b', 'c')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false];
  const reached = growTightTree(graph, inTree, 'a', { a: 0, b: 1, c: 2 });
  assert.deepStrictEqual(reached, { a: true, b: true, c: true }, 'the walk went two hops, not one');
  assert.deepStrictEqual(inTree, [true, true]);
}
{
  // MAXIMAL, not merely spanning. In a diamond a->b, a->c, b->d, c->d with b and c on one level every
  // edge is tight, but the depth-first walk only *follows* three of them -- it reaches `c` through d->c
  // and then finds a->c leading back to a vertex already visited. That fourth edge still belongs in the
  // tree, and the only code path that puts it there is the `visited && inTreeVertices[other]` branch.
  // Without this assertion that branch is untested: every earlier fixture sets its edges on the
  // unvisited path first.
  const edges = [
    arc('m1', 'a', 'b'), arc('m2', 'a', 'c'), arc('m3', 'b', 'd'), arc('m4', 'c', 'd'),
  ];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false, false];
  const reached = growTightTree(graph, inTree, 'a', {
    a: 0, b: 1, c: 1, d: 2,
  });
  assert.deepStrictEqual(reached, {
    a: true, b: true, c: true, d: true,
  });
  assert.deepStrictEqual(inTree, [true, true, true, true],
    'every tight edge is recorded, including the one closing the cycle');
}
{
  // `seedTightTree` grows from the first vertex with any tight edge and then reports what is left over.
  // Here the tree already spans everything, so there are no candidates to pull in later.
  const graph = buildIncidence([arc('t1', 'a', 'b'), arc('t2', 'a', 'c'), arc('t3', 'c', 'b')], false);
  const inTree = [false, false, false];
  const seeded = seedTightTree(graph, inTree, { a: 0, b: 1, c: 1 });
  assert.deepStrictEqual(seeded.vertsInTightTree, { a: true, b: true, c: true });
  assert.deepStrictEqual(seeded.nonTreeEdges, [], 'nothing has an end outside the tree');
  assert.deepStrictEqual(inTree, [true, true, false]);
}
{
  // The SEED TEST is "has a tight edge", not "has a slack edge". Every fixture where the whole graph is
  // one tight component cannot tell those apart, because a depth-first walk from any vertex reaches the
  // same tree. This one can: `a-b` is tight and `c-d` is not, so seeding on the wrong predicate lands on
  // `c`, whose only edge is slack -- and `growTightTree` then returns an EMPTY vertex set with every edge
  // left as a candidate. The correct seed is `a`, giving {a, b} and one leftover edge.
  const graph = buildIncidence([arc('s1', 'a', 'b'), arc('s2', 'c', 'd')], false);
  const inTree = [false, false];
  const seeded = seedTightTree(graph, inTree, {
    a: 0, b: 1, c: 0, d: 5,
  });
  assert.deepStrictEqual(seeded.vertsInTightTree, { a: true, b: true },
    'seeded on the tight edge, not the slack one');
  assert.deepStrictEqual(seeded.nonTreeEdges.map(one => one.id), ['s2']);
  assert.deepStrictEqual(inTree, [true, false]);
}
{
  // A slack edge: c starts three levels below a, so a->c cannot be tight. `buildTightTree` shifts the
  // tree wholesale until it is, which is safe precisely because everything inside is already tight.
  const edges = [arc('u1', 'a', 'b'), arc('u2', 'a', 'c')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false];
  const levels = { a: 0, b: 1, c: 3 };
  buildTightTree(graph, inTree, levels);

  assert.deepStrictEqual(inTree, [true, true], 'both edges end up in the spanning tree');
  // The POST-CONDITION is what matters, not the absolute numbers: every tree edge spans exactly one
  // level, which makes the layering feasible for the simplex step that follows.
  edges.forEach((one, at) => {
    if (!inTree[at]) return;
    assert.strictEqual(Math.abs(levels[one.id1] - levels[one.id2]), 1, `${one.id} is tight`);
  });
  // Vertices already adjacent were not torn apart to achieve it.
  assert.strictEqual(levels.b, levels.c, 'both children of `a` sit on one level');
}
{
  /*
   * TIES ARE ALL KEPT, and the SHIFT DIRECTION comes from the FIRST edge of the tie.
   *
   * Tree {a, b} via the tight a->b. Two candidates then tie on slack 1, but they touch the tree from
   * opposite ends: a->c has its TAIL inside, d->b has its HEAD inside. The round shifts by +1 because the
   * first of the tie (a->c) reaches outwards, absorbs a->c, and picks d->b up on a second round at slack
   * 0 -- leaving d where it started.
   *
   * Keeping only the LAST tied edge instead (a `<=` where the code has `<`) takes its head-inside flag
   * too, shifts the tree the other way by -1, and then has to shift back by 2 to reach a->c. Same tree,
   * DIFFERENT levels: d ends at 5 rather than 3. So the exact levels are what pin the tie handling; the
   * `inTree` array alone does not distinguish the two.
   */
  const edges = [arc('y1', 'a', 'b'), arc('y2', 'a', 'c'), arc('y3', 'd', 'b')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false];
  const levels = {
    a: 0, b: 1, c: 2, d: 3,
  };
  buildTightTree(graph, inTree, levels);

  assert.deepStrictEqual(inTree, [true, true, true]);
  assert.deepStrictEqual(levels, {
    a: 1, b: 2, c: 2, d: 3,
  });
  edges.forEach((one, at) => {
    if (inTree[at]) assert.strictEqual(Math.abs(levels[one.id1] - levels[one.id2]), 1, `${one.id} tight`);
  });
}
{
  /*
   * ONLY THE CHOSEN EDGE IS ABSORBED, not every non-tree edge that happens to touch the tree.
   *
   * Only c->a is tight to start with (c:3, a:4), so the seed tree is {a, c}. b->a and d->c are then
   * pulled in one round each -- b->a first, at slack -1 and needing no shift, then d->c at slack 2, which
   * shifts the tree by -2. The whole point is that the tree MOVES: levels end at a:2 b:2 c:1 d:0.
   *
   * Treating "touches the tree" as sufficient (an `||` where the code has `&&` on `chosen[id]`) absorbs
   * every candidate on the first round instead, so no shift is ever needed and the levels come back
   * exactly as they went in. Asserting the levels is therefore the load-bearing part; `inTree` is
   * [true, true, true] either way.
   */
  const edges = [arc('c1', 'b', 'a'), arc('c2', 'c', 'a'), arc('c3', 'd', 'c')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false];
  const levels = {
    a: 4, b: 4, c: 3, d: 0,
  };
  buildTightTree(graph, inTree, levels);
  assert.deepStrictEqual(levels, {
    a: 2, b: 2, c: 1, d: 0,
  }, 'the tree was shifted to reach the candidates');
  assert.deepStrictEqual(inTree, [true, true, true]);
}
{
  /*
   * THE ABSORB BRANCHES DO NOT REQUIRE THE EDGE TO BE TIGHT, and that is what makes the recursion
   * terminate. Both branches read `(headIsInside || leastSlack === 0)`; the first disjunct absorbs at ANY
   * slack. Two fixtures, one per branch, and in both cases an edge ends up marked as a tree edge while
   * spanning more than one level -- which contradicts the "tight tree" name and is pinned here as fact.
   *
   * Head-side branch: b->a is tight (a:1, b:0), so the tree is {a, b}. c->a has slack 2 and its HEAD is
   * the inside end, so `headIsInside` is true and the shift is NEGATIVE -- which moves the tree AWAY from
   * `c` and leaves the edge spanning five levels. It is absorbed regardless.
   */
  const edges = [arc('n1', 'b', 'a'), arc('n2', 'c', 'a')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false];
  const levels = { a: 1, b: 0, c: 4 };
  buildTightTree(graph, inTree, levels);
  assert.deepStrictEqual(levels, { a: -1, b: -2, c: 4 });
  assert.deepStrictEqual(inTree, [true, true]);
  assert.strictEqual(Math.abs(levels.c - levels.a), 5,
    'a TREE edge spanning five levels: the tight-tree invariant does not hold here');
  // Requiring tightness instead (`&&` in place of that `||`) never absorbs it, and the recursion has no
  // other exit -- so the alternative is not a different layering, it is a stack overflow.
}
{
  /*
   * Tail-side branch, same point. a->b is tight; a->c has slack -1 because `a` and `c` share a level.
   * `leastSlack` is -1, so no shift happens at all, yet a->c is absorbed through
   * `(!headIsInside || leastSlack === 0)` on the strength of the first disjunct alone. Levels come back
   * untouched and both edges are tree edges, one of them spanning zero levels.
   */
  const edges = [arc('g1', 'a', 'b'), arc('g2', 'a', 'c')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false];
  const levels = { a: 0, b: 1, c: 0 };
  buildTightTree(graph, inTree, levels);
  assert.deepStrictEqual(levels, { a: 0, b: 1, c: 0 }, 'a negative least slack shifts nothing');
  assert.deepStrictEqual(inTree, [true, true]);
  assert.strictEqual(levels.a, levels.c, 'and this tree edge spans no levels at all');
}
{
  /*
   * THE TWO CLEAN-UP BRANCHES, both of which need an edge that becomes both-ends-inside WITHOUT being
   * absorbed. That takes an earlier edge in the same filter pass pulling in the outside end of a later
   * one, which no simpler fixture produces -- every earlier block leaves `nonTreeEdges` empty by the time
   * the tree spans.
   *
   * Tree {a, w} from the tight a->w. Candidates a->v (slack 2) and v->w (slack 1); v->w wins, is
   * absorbed, and brings `v` in -- so a->v is now both-ends-inside but was never chosen. With three
   * vertices the tree is then spanning, so the check lands in the SPANNING branch, which records the
   * edge as a tree edge only if the shift left it tight. It did not: a->v spans four levels, so
   * `inTree[1]` stays false.
   */
  const edges = [arc('k1', 'a', 'w'), arc('k2', 'a', 'v'), arc('k3', 'v', 'w')];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false];
  const levels = { a: 0, w: 1, v: 3 };
  buildTightTree(graph, inTree, levels);
  assert.deepStrictEqual(levels, { a: -1, w: 0, v: 3 });
  assert.deepStrictEqual(inTree, [true, false, true],
    'the left-over edge is NOT a tree edge, because the shift did not make it tight');
  assert.strictEqual(Math.abs(levels.a - levels.v), 4, 'and it is genuinely slack');
}
{
  // The same construction with one more vertex still outside, so the round is NOT spanning and the
  // left-over edge falls to the `inTreeVertices[tail] && inTreeVertices[head]` branch instead. Same
  // decision, different code path: tight or nothing. a->v spans three levels at the end, so it stays out.
  const edges = [
    arc('j1', 'a', 'w'), arc('j2', 'a', 'v'), arc('j3', 'v', 'w'), arc('j4', 'w', 'z'),
  ];
  const graph = buildIncidence(edges, false);
  const inTree = [false, false, false, false];
  const levels = {
    a: 0, w: 1, v: 3, z: 9,
  };
  buildTightTree(graph, inTree, levels);
  assert.deepStrictEqual(levels, {
    a: 7, w: 8, v: 11, z: 9,
  });
  assert.deepStrictEqual(inTree, [true, false, true, true],
    'left out on the both-ends-inside path, for the same reason');
  assert.strictEqual(Math.abs(levels.a - levels.v), 4);
}
{
  // FRAGILITY PINNED. The recursion's only exit is the tree spanning every vertex, so a DISCONNECTED
  // edge set never terminates. `layerComponent` runs once per connected component, which is why no
  // caller hits this -- but a caller that did gets a stack overflow, not a diagnostic.
  const graph = buildIncidence([arc('v1', 'a', 'b'), arc('v2', 'x', 'y')], false);
  assert.throws(
    () => buildTightTree(graph, [false, false], { a: 0, b: 1, x: 0, y: 1 }),
    RangeError,
  );
}

// --- networkSimplex: cut values -------------------------------------------------------------------
{
  // Removing tree edge a->b splits the tree into {a, c} and {b}. Two edges cross that split heading from
  // the tail side to the head side (a->b itself, and c->b), and none the other way, so the cut value is
  // +2 -- strongly positive, meaning this edge is doing useful work and should stay.
  const graph = buildIncidence([arc('t1', 'a', 'b'), arc('t2', 'a', 'c'), arc('t3', 'c', 'b')], false);
  const inTree = [true, true, false];
  const { cutValue, tailSegmentVerts } = cutValueAndTailSegment(graph, inTree, 'a', 'b');
  assert.strictEqual(cutValue, 2);
  assert.deepStrictEqual(tailSegmentVerts, { a: true, c: true },
    'the tail side is reached through TREE edges only, so `b` is excluded');
  // Nothing to gain, so the layering is already optimal for this tree.
  assert.strictEqual(findNegativeCutEdge(graph, inTree), undefined);
}
{
  // Now two edges run back the other way. The signed count becomes 1 - 2 = -1, so the tree edge is worth
  // exchanging -- and that is precisely what `findNegativeCutEdge` reports.
  const graph = buildIncidence([arc('e1', 'a', 'b'), arc('e2', 'b', 'a'), arc('e3', 'b', 'a')], false);
  const inTree = [true, false, false];
  assert.strictEqual(cutValueAndTailSegment(graph, inTree, 'a', 'b').cutValue, -1);

  const leaving = findNegativeCutEdge(graph, inTree);
  assert.strictEqual(leaving.id, 'e1');
  assert.strictEqual(leaving.tail, 'a');
  assert.strictEqual(leaving.head, 'b');
  // The tail segment is handed back with it, because the exchange step has to shift exactly that set.
  assert.deepStrictEqual(leaving.tailSegmentVerts, { a: true });
  // Non-tree edges are never considered as leaving candidates.
  assert.strictEqual(findNegativeCutEdge(graph, [false, false, false]), undefined);
}
{
  // With nothing to improve, `optimiseLayering` is just the rebase step -- which is the path every
  // already-optimal component takes.
  const graph = buildIncidence([arc('w1', 'a', 'b')], false);
  const levels = { a: 0, b: 1 };
  assert.deepStrictEqual(optimiseLayering(graph, [true], levels), [0, 1]);
  assert.deepStrictEqual(levels, { a: 0, b: 1 });
}
{
  /*
   * AN ACTUAL SIMPLEX EXCHANGE. Every other fixture in this file reaches `optimiseLayering` with nothing
   * to improve -- `buildTightTree`'s shifting already leaves the layering optimal -- so the whole body of
   * the exchange loop goes unexercised unless the tree is handed in by hand. This is that fixture.
   *
   * x1 a->b is the only tree edge. Two edges run back into `a` (x2 from b, x3 from c), so the cut it
   * induces has value 1 - 2 = -1 and x1 is worth exchanging. Of the two edges crossing that cut into the
   * tail segment {a}, only x3 has slack to give: x2 is already tight. So the least slack is 2, the tail
   * segment {a} is shifted DOWN by 2 (`-=`, towards `c` at -3), which makes x3 tight, x3 joins the tree
   * and x1 leaves it.
   *
   * Both halves have to be asserted. The levels alone do not distinguish "x3 became tight and joined"
   * from "x3 became tight and was ignored"; the `inTree` array alone does not distinguish the shift's
   * direction or size. Together they pin the exchange.
   */
  const edges = [arc('x1', 'a', 'b'), arc('x2', 'b', 'a'), arc('x3', 'c', 'a')];
  const graph = buildIncidence(edges, false);
  const inTree = [true, false, false];
  const levels = { a: 0, b: 1, c: -3 };

  const leaving = findNegativeCutEdge(graph, inTree);
  assert.strictEqual(leaving.id, 'x1', 'the exchange candidate exists before we start');
  assert.deepStrictEqual(leaving.tailSegmentVerts, { a: true });

  const numbers = optimiseLayering(graph, inTree, levels);
  assert.deepStrictEqual(inTree, [false, false, true],
    'x1 left the tree and x3 -- made tight by the shift -- joined it');
  // Rebased afterwards, so these are the post-`normaliseLevels` numbers: a moved from 0 to -2, then the
  // whole layering was lifted by 3 to put `c` at zero.
  assert.deepStrictEqual(levels, { a: 1, b: 4, c: 0 });
  assert.deepStrictEqual(numbers, [0, 1, 2, 3, 4]);
  // And the tree edge really is tight, which is the invariant the exchange has to maintain.
  assert.strictEqual(Math.abs(levels.c - levels.a), 1);
  // Nothing left to exchange: one round was enough, which is why the loop terminated.
  assert.strictEqual(findNegativeCutEdge(graph, inTree), undefined);
}

// --- networkSimplex: layering a component ---------------------------------------------------------
{
  /*
   * The fixture that shows simplex actually improving on peeling.
   *
   * Edges a->d, b->d, c->d, a->b. Peeling makes `c` a source and puts it at level 0, so c->d spans two
   * levels; total edge length 6. Pulling `c` down to level 1 costs nothing and shortens that edge, for a
   * total of 5. Asserting the total rather than the individual levels is the point: minimal total edge
   * length is what the method claims, and `c` moving is how it gets there.
   */
  const component = {
    edges: [edge('e1', 'a', 'd'), edge('e2', 'b', 'd'), edge('e3', 'c', 'd'), edge('e4', 'a', 'b')],
  };
  const levels = {};
  const numbers = layerComponent(component, levels);

  const peeled = {};
  assignLevelsByPeeling({ a: ['d', 'b'], b: ['d'], c: ['d'], d: [] }, peeled);
  assert.strictEqual(peeled.c, 0, 'peeling calls `c` a source');
  assert.strictEqual(levels.c, 1, 'simplex pulls it down next to its only neighbour');

  const totalLength = pairs => pairs.reduce((sum, [x, y]) => sum + Math.abs(levels[x] - levels[y]), 0);
  const edgePairs = [['a', 'd'], ['b', 'd'], ['c', 'd'], ['a', 'b']];
  assert.strictEqual(totalLength(edgePairs), 5);
  const peeledTotal = edgePairs.reduce(
    (sum, [x, y]) => sum + Math.abs(peeled[x] - peeled[y]), 0,
  );
  assert.ok(totalLength(edgePairs) < peeledTotal, 'strictly shorter than the feasible starting point');

  // Still a valid layering: levels start at zero and the reported numbers cover every level used.
  assert.strictEqual(Math.min(...Object.values(levels)), 0);
  assert.deepStrictEqual(numbers, [0, 1, 2]);
  assert.strictEqual(numbers.length, Math.max(...Object.values(levels)) + 1);
}
{
  // An edgeless component is not layered at all -- it reports no levels and writes nothing.
  const levels = {};
  assert.deepStrictEqual(layerComponent({ edges: [] }, levels), []);
  assert.deepStrictEqual(levels, {});
}
{
  // A cycle reaches here undetected by the caller, so `layerComponent` has to break it itself -- and it
  // does, via `makeAcyclic`, before any level is assigned. Without that the peel step would never
  // terminate.
  const levels = {};
  const numbers = layerComponent({
    edges: [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'a')],
  }, levels);
  assert.strictEqual(Object.keys(levels).length, 3);
  assert.strictEqual(Math.min(...Object.values(levels)), 0);
  assert.ok(numbers.length >= 2, 'the broken cycle spreads over at least two levels');
}
{
  // `assignLevelsToComponents` stamps the level onto each item and collects the roots per component.
  // An item no component claimed -- an isolated node with no edges -- defaults to level 0 rather than
  // being left undefined, so it appears as a root of its own component.
  const items = { a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 }, iso: { id: 'iso', c: 1 } };
  const result = assignLevelsToComponents([
    { edges: [edge('e1', 'a', 'b')] },
    { edges: [] },
  ], items);

  assert.strictEqual(items.a.level, 0);
  assert.strictEqual(items.b.level, 1);
  assert.strictEqual(items.iso.level, 0, 'defaulted, not undefined');
  assert.deepStrictEqual(result.topByComponent, { 0: ['a'], 1: ['iso'] });
  // maxLevelNum is the deepest component's LEVEL COUNT, not its deepest index -- the dummy phase uses it
  // as an exclusive bound when deciding whether a downward detour has room.
  assert.strictEqual(result.maxLevelNum, 2);
}

// --- dummyChainEnds -------------------------------------------------------------------------------
{
  // A REAL node is its own parent and child end, so callers never have to test whether they are holding
  // a dummy first. That unconditional usability is the whole reason the function is shaped this way.
  const real = item('r');
  const items = byId(real);
  assert.deepStrictEqual(dummyChainEndpoints(real, items), { parent: real, child: real });

  // And a real node with real NEIGHBOURS still answers with itself. The isolated node above cannot show
  // that: with no parents or children the search would return the start whether the early return fired or
  // not. Wired up, dropping the guard hands back the neighbour instead.
  const above = item('above', { level: 0, children: ['mid'] });
  const mid = item('mid', { level: 1, parents: ['above'], children: ['below'] });
  const below = item('below', { level: 2, parents: ['mid'] });
  const wired = byId(above, mid, below);
  assert.deepStrictEqual(dummyChainEndpoints(mid, wired), { parent: mid, child: mid },
    'a real node is its own pair of ends, neighbours or not');
}
{
  // A three-level span: P at 0, two chain dummies at 1 and 2, C at 3. From either dummy the endpoints
  // must be the REAL nodes, not the adjacent dummy -- the coordinate pass interpolates between them.
  const p = item('P', { level: 0, children: ['d1'] });
  const d1 = item('d1', { level: 1, duType: 'chain', parents: ['P'], children: ['d2'] });
  const d2 = item('d2', { level: 2, duType: 'chain', parents: ['d1'], children: ['C'] });
  const c = item('C', { level: 3, parents: ['d2'] });
  const items = byId(p, d1, d2, c);

  assert.deepStrictEqual(dummyChainEndpoints(d1, items), { parent: p, child: c });
  assert.deepStrictEqual(dummyChainEndpoints(d2, items), { parent: p, child: c },
    'both dummies in one chain report the same pair');
  assert.strictEqual(findRealChainEnd(d1, items, 'parents'), p);
  assert.strictEqual(findRealChainEnd(d1, items, 'children'), c);
  // The span the barycenter weighting divides by.
  assert.strictEqual(Math.abs(p.level - c.level), 3);
}
{
  // HAZARD PINNED, not corrected. A chain with no real node in the direction asked returns the STARTING
  // DUMMY. `orderLevelByBarycenter` then divides by `|parent.level - child.level|` over two identical
  // nodes, so the weight is Infinity and the barycenter comes out NaN. One orphaned chain poisons its
  // whole level. Left as found because any alternative is a behaviour change.
  const orphan = item('o', { level: 2, duType: 'chain', parents: [], children: [] });
  const items = byId(orphan);
  const ends = dummyChainEndpoints(orphan, items);
  assert.strictEqual(ends.parent, orphan);
  assert.strictEqual(ends.child, orphan);
  assert.strictEqual(1 / Math.sqrt(Math.abs(ends.parent.level - ends.child.level)), Infinity);
}
{
  // Search stops at the FIRST real node found rather than exploring the rest of the frontier, which is
  // what keeps it cheap. With two real parents either is acceptable; what is pinned is that a real node
  // comes back and it is not the dummy.
  const p1 = item('p1', { level: 0 });
  const p2 = item('p2', { level: 0 });
  const d = item('d', { level: 1, duType: 'chain', parents: ['p1', 'p2'], children: [] });
  const items = byId(p1, p2, d);
  const found = findRealChainEnd(d, items, 'parents');
  assert.ok(found === p1 || found === p2);
  assert.strictEqual(found.duType, undefined, 'a REAL node, always');
  // And WHICH one is not arbitrary: the `break` stops at the first entry in the list, so listing the
  // parents the other way round returns the other node. Without that pinned, a search that kept going and
  // overwrote its answer with the last real neighbour would look identical.
  const reordered = item('d2', { level: 1, duType: 'chain', parents: ['p2', 'p1'], children: [] });
  assert.strictEqual(findRealChainEnd(reordered, byId(p1, p2, reordered), 'parents'), p2,
    'first in the list, not last');
}
{
  // BREADTH-first, and the queue is drained from the FRONT. Two dummy parents each lead to a different real
  // node, so the order the frontier is consumed in decides the answer: `shift` reaches `X` through the
  // first-listed dummy, `pop` or an `unshift` would come back with `Y`. Single-file chains cannot show this
  // -- the queue never holds more than one node.
  const start = item('dq', { level: 2, duType: 'chain', parents: ['d1a', 'd1b'], children: [] });
  const d1a = item('d1a', { level: 1, duType: 'chain', parents: ['X'], children: ['dq'] });
  const d1b = item('d1b', { level: 1, duType: 'chain', parents: ['Y'], children: ['dq'] });
  const x = item('X', { level: 0, children: ['d1a'] });
  const y = item('Y', { level: 0, children: ['d1b'] });
  assert.strictEqual(findRealChainEnd(start, byId(start, d1a, d1b, x, y), 'parents'), x);
}
{
  // A SAME-LEVEL dummy is not part of the chain and is never followed: the guard is `<` when searching up,
  // and neither disjunct accepts an equal level. So this search exhausts its queue and comes back with the
  // start -- the orphan behaviour pinned above -- even though a real node sits one hop beyond.
  const start = item('e1', { level: 1, duType: 'chain', parents: ['s'], children: [] });
  const sideways = item('s', { level: 1, duType: 'chain', parents: ['R2'], children: [] });
  const r2 = item('R2', { level: 0, children: ['s'] });
  const items = byId(start, sideways, r2);
  assert.strictEqual(findRealChainEnd(start, items, 'parents'), start,
    'the sideways dummy is not a route out');
  // CONTROL for that negative result: reachable when the same node is one level UP instead of alongside.
  sideways.level = 0;
  r2.level = -1;
  assert.strictEqual(findRealChainEnd(start, items, 'parents'), r2,
    'and the route really does exist once the level differs');
}
{
  // PRESERVED DEVIATION (GAPS §5), pinned rather than corrected. The follow guard reads
  // `(searchingUp && below) || above`, and the trailing disjunct is NOT gated on the direction -- so
  // searching UPWARDS also follows a neighbour that is DEEPER. `buildLevelStructure` never produces such a
  // graph, which is why it is harmless, but the function is exported and this is what it does. Pinned so
  // that "fixing" it to `searchingUp ? below : above` shows up as a behaviour change rather than a silent
  // one.
  const start = item('f1', { level: 1, duType: 'chain', parents: ['f2'], children: [] });
  const deeper = item('f2', { level: 2, duType: 'chain', parents: ['R3'], children: [] });
  const r3 = item('R3', { level: 3 });
  assert.strictEqual(findRealChainEnd(start, byId(start, deeper, r3), 'parents'), r3,
    'followed downwards while searching up');
}
{
  // EVERY neighbour is examined, at its own index. Here the first entry is a dead end -- a same-level dummy
  // that is neither real nor followable -- and the real node is the SECOND entry, so a walk that only ever
  // looked at index 0, or stepped through the list two at a time, would come back with the start instead.
  const start = item('g1', { level: 1, duType: 'chain', parents: ['s2', 'P'], children: [] });
  const deadEnd = item('s2', { level: 1, duType: 'chain', parents: [], children: [] });
  const parent = item('P', { level: 0, children: ['g1'] });
  assert.strictEqual(findRealChainEnd(start, byId(start, deadEnd, parent), 'parents'), parent,
    'the second entry is reached');
}

// --- barycenterOrdering ---------------------------------------------------------------------------
/** Three settled parents at positions 0, 1, 2 on the level above. */
function threeParents(childSpec) {
  const parents = ['p0', 'p1', 'p2'].map((id, at) => item(id, {
    level: 0, orderPos: at, barycenter: at,
  }));
  const children = Object.entries(childSpec).map(([id, parentIds], at) => item(id, {
    level: 1, orderPos: at, parents: parentIds,
  }));
  return { items: byId(...parents, ...children), ids: children.map(one => one.id) };
}

{
  // The core claim: a level ends up ordered by the average position of its neighbours above. Each child
  // has one parent, so its barycenter IS that parent's position and the sort follows exactly.
  const { items, ids } = threeParents({ c0: ['p2'], c1: ['p0'], c2: ['p1'] });
  const settled = orderLevelByBarycenter(ids, items, true, 'parents', 1);

  assert.strictEqual(settled, true, 'every node had a usable barycenter');
  assert.deepStrictEqual(ids, ['c1', 'c2', 'c0']);
  assert.deepStrictEqual([items.c0.barycenter, items.c1.barycenter, items.c2.barycenter], [2, 0, 1]);
  // `orderPos` is recompacted to the new array order, which is the contract every later pass reads.
  ids.forEach((id, at) => assert.strictEqual(items[id].orderPos, at));
  // Running it again changes nothing: the ordering is a fixed point once the barycenters agree with it.
  const before = [...ids];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);
  assert.deepStrictEqual(ids, before, 'idempotent');
}
{
  // Two parents average. A child of p0 and p2 sits between children of p0 and of p2.
  const { items, ids } = threeParents({ mid: ['p0', 'p2'], low: ['p0'], high: ['p2'] });
  orderLevelByBarycenter(ids, items, true, 'parents', 1);
  assert.strictEqual(items.mid.barycenter, 1, 'the mean of 0 and 2');
  assert.deepStrictEqual(ids, ['low', 'mid', 'high']);
}
{
  // Descending direction. Only the `col` tier consults `directionSign`, so the barycenter order itself is
  // unaffected -- worth pinning, because the sign looks like it ought to reverse the whole sort.
  const { items, ids } = threeParents({ c0: ['p2'], c1: ['p0'] });
  orderLevelByBarycenter(ids, items, true, 'parents', -1);
  assert.deepStrictEqual(ids, ['c1', 'c0'], 'still ascending by barycenter');
}
{
  // Ordering by CHILDREN instead, which is the upward half of the sweep. Same machinery, other side.
  const c0 = item('c0', { level: 1, orderPos: 0, barycenter: 0 });
  const c1 = item('c1', { level: 1, orderPos: 1, barycenter: 1 });
  const p0 = item('p0', { level: 0, orderPos: 0, children: ['c1'] });
  const p1 = item('p1', { level: 0, orderPos: 1, children: ['c0'] });
  const items = byId(c0, c1, p0, p1);
  const ids = ['p0', 'p1'];
  orderLevelByBarycenter(ids, items, true, 'children', 1);
  assert.deepStrictEqual(ids, ['p1', 'p0'], 'the parents follow their children');
}
{
  // A DUMMY neighbour pulls more weakly than a real one, by 1/sqrt(chain span). Asserted as a
  // relationship rather than a number: with a real neighbour at 10 and a weak dummy at 0, the result must
  // land above the unweighted midpoint of 5, i.e. nearer the real node.
  const p = item('P', { level: 0, orderPos: 0, barycenter: 0, children: ['dum'] });
  const c = item('C', { level: 4, orderPos: 0, barycenter: 0, parents: ['dum'] });
  const dummy = item('dum', {
    level: 2, orderPos: 0, barycenter: 0, duType: 'chain', parents: ['P'], children: ['C'],
  });
  const real = item('real', { level: 2, orderPos: 10, barycenter: 10 });
  const target = item('t', { level: 3, orderPos: 0, parents: ['dum', 'real'] });
  const items = byId(p, c, dummy, real, target);

  orderLevelByBarycenter(['t'], items, true, 'parents', 1);
  assert.ok(items.t.barycenter > 5,
    'the real neighbour outweighs a dummy standing in for a 4-level span');
  // And the exact weighting, since the span is what decides it: 1/sqrt(4) = 0.5.
  assert.strictEqual(items.t.barycenter, (0 * 0.5 + 10 * 1) / 1.5);
}
{
  // A GROUP pulls as sqrt(member count), so a group of nine counts triple -- enough to dominate a single
  // node but not, by design, to dictate the order outright.
  const group = item('g', {
    level: 0, orderPos: 0, barycenter: 0, group: { ids: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'] },
  });
  const single = item('s', { level: 0, orderPos: 8, barycenter: 8 });
  const target = item('t', { level: 1, orderPos: 0, parents: ['g', 's'] });
  const items = byId(group, single, target);
  orderLevelByBarycenter(['t'], items, true, 'parents', 1);
  assert.strictEqual(items.t.barycenter, (0 * 3 + 8 * 1) / 4, 'weight 3 against weight 1');
  assert.ok(items.t.barycenter < 4, 'pulled towards the group, past the unweighted midpoint');
}
{
  // ORPHANED CHAIN, the consequence of the hazard above: the weight is Infinity and the barycenter NaN.
  // Pinned so the failure mode is a recorded fact rather than a mystery.
  const orphan = item('o', { level: 2, duType: 'chain', orderPos: 0, barycenter: 0 });
  const target = item('t', { level: 3, orderPos: 0, parents: ['o'] });
  const items = byId(orphan, target);
  orderLevelByBarycenter(['t'], items, true, 'parents', 1);
  assert.ok(Number.isNaN(items.t.barycenter), 'one orphaned dummy poisons its level');
}
{
  // `allowUncomputed: false` bails at the FIRST node without a barycenter and reports false, which is how
  // the sweep's strict passes propagate values outwards a level at a time.
  const { items, ids } = threeParents({ c0: ['p0'], c1: ['p1'] });
  items.c0.barycenter = Infinity;
  assert.strictEqual(orderLevelByBarycenter(ids, items, false, 'parents', 1), false);
  // A neighbour with no barycenter contributes nothing AND makes the level unsettled, even in the
  // permissive mode -- so the caller knows to keep sweeping.
  const { items: items2, ids: ids2 } = threeParents({ c0: ['p0'] });
  items2.p0.barycenter = Infinity;
  assert.strictEqual(orderLevelByBarycenter(ids2, items2, true, 'parents', 1), false);
}
{
  // The strict-mode bail is a `break`, so it abandons the WHOLE level, not just the offending node. The
  // return value alone cannot show that -- it is false either way -- so this asserts that no barycenter
  // was computed at all: both nodes have usable parents and would otherwise have been given values.
  const { items, ids } = threeParents({ c0: ['p2'], c1: ['p0'] });
  items.c0.barycenter = Infinity;
  items.c1.barycenter = Infinity;
  assert.strictEqual(orderLevelByBarycenter(ids, items, false, 'parents', 1), false);
  assert.strictEqual(items.c0.barycenter, Infinity, 'bailed before computing anything');
  assert.strictEqual(items.c1.barycenter, Infinity, 'and never reached the second node');
}
{
  // The mean is over the neighbours' `orderPos`, NOT their `barycenter`. Everywhere else in this file the
  // two happen to be equal, which makes them indistinguishable; here they are deliberately different.
  // `orderPos` is the position the neighbour actually occupies on its level, which is what the heuristic
  // is defined over -- its barycenter is only the value that got it there.
  const p = item('p', { level: 0, orderPos: 2, barycenter: 7 });
  const target = item('t', { level: 1, orderPos: 0, parents: ['p'] });
  orderLevelByBarycenter(['t'], byId(p, target), true, 'parents', 1);
  assert.strictEqual(target.barycenter, 2, 'the parent POSITION, not the parent barycenter');
}
{
  /*
   * The "first node is pinned to 0" rule, pinned as it ACTUALLY behaves.
   *
   * The module header says a neighbourless first node is assigned 0 rather than skipped. The code only
   * reaches that branch when the node already CARRIES a finite barycenter -- an entirely neighbourless
   * node hits the earlier `barycenter === Infinity` branch instead and keeps Infinity. So the guarantee
   * the header claims (an anchor always exists behind a gap) does not hold on the very first pass. Not
   * changed; recorded here from both sides.
   */
  const untouched = item('untouched', { level: 1, orderPos: 0 });
  const items = byId(untouched);
  assert.strictEqual(orderLevelByBarycenter(['untouched'], items, true, 'parents', 1), false);
  assert.strictEqual(untouched.barycenter, Infinity, 'NOT pinned to 0');
  // With a value carried over from a previous pass, the pin does fire -- and it OVERWRITES.
  const carried = item('carried', { level: 1, orderPos: 0, barycenter: 7 });
  orderLevelByBarycenter(['carried'], byId(carried), true, 'parents', 1);
  assert.strictEqual(carried.barycenter, 0);
  // ...but only at index 0. Elsewhere a carried value is left alone and the node is not an anchor.
  const head = item('head', { level: 1, orderPos: 0, barycenter: 1 });
  const tail = item('tail', { level: 1, orderPos: 1, barycenter: 7 });
  orderLevelByBarycenter(['head', 'tail'], byId(head, tail), true, 'parents', 1);
  assert.strictEqual(head.barycenter, 0);
  assert.strictEqual(tail.barycenter, 7);
}
{
  // Interpolation across a gap. `first` and `last` get real barycenters (0 and 9); the two neighbourless
  // nodes between them are spread EVENLY rather than collapsing to one end, so they keep their place
  // relative to the array.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const p9 = item('p9', { level: 0, orderPos: 9, barycenter: 9 });
  const first = item('first', { level: 1, orderPos: 0, parents: ['p0'] });
  const gapA = item('gapA', { level: 1, orderPos: 1, barycenter: 4 });
  const gapB = item('gapB', { level: 1, orderPos: 2, barycenter: 4 });
  const last = item('last', { level: 1, orderPos: 3, parents: ['p9'] });
  const items = byId(p0, p9, first, gapA, gapB, last);
  const ids = ['first', 'gapA', 'gapB', 'last'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);

  assert.strictEqual(items.first.barycenter, 0);
  assert.strictEqual(items.last.barycenter, 9);
  // Evenly spaced between the two anchors, in array order.
  assert.strictEqual(items.gapA.barycenter, 3);
  assert.strictEqual(items.gapB.barycenter, 6);
  assert.deepStrictEqual(ids, ['first', 'gapA', 'gapB', 'last'], 'so the run keeps its order');
}
{
  // The same gap with the anchors the OTHER way round: 9 at the front, 0 at the back. Interpolation runs
  // from the lower of the two, so the run still gets 3 and 6 -- but ascending, which means the gap nodes
  // now sort BETWEEN the two anchors in reverse. The load-bearing extra here is that the interpolation
  // loop starts at n = 1: starting at n = 0 would write `from` over the PREVIOUS ANCHOR itself, silently
  // dragging `first` from 9 down to 0. Only a descending pair of anchors exposes that, because with an
  // ascending pair `from` already equals the previous anchor's value.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const p9 = item('p9', { level: 0, orderPos: 9, barycenter: 9 });
  const first = item('first', { level: 1, orderPos: 0, parents: ['p9'] });
  const gapA = item('gapA', { level: 1, orderPos: 1, barycenter: 4 });
  const gapB = item('gapB', { level: 1, orderPos: 2, barycenter: 4 });
  const last = item('last', { level: 1, orderPos: 3, parents: ['p0'] });
  const items = byId(p0, p9, first, gapA, gapB, last);
  const ids = ['first', 'gapA', 'gapB', 'last'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);

  assert.strictEqual(items.first.barycenter, 9, 'the anchor itself is not overwritten');
  assert.strictEqual(items.last.barycenter, 0);
  assert.strictEqual(items.gapA.barycenter, 3);
  assert.strictEqual(items.gapB.barycenter, 6);
  assert.deepStrictEqual(ids, ['last', 'gapA', 'gapB', 'first'], 'and the level reverses accordingly');
}
{
  // THE COL POLARITY, verified against the artifact rather than assumed: ascending, a node that HAS a
  // pinned `col` sorts AFTER one that does not, so unpinned nodes gather at the low end. The obvious
  // reading is the other way round, which is why this is pinned explicitly.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const pinned = item('pinned', { level: 1, orderPos: 0, barycenter: 0, col: 3, parents: ['p0'] });
  const loose = item('loose', { level: 1, orderPos: 1, barycenter: 5, parents: ['p0'] });
  const items = byId(p0, pinned, loose);
  const ids = ['pinned', 'loose'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);
  assert.deepStrictEqual(ids, ['loose', 'pinned'], 'despite `pinned` having the lower barycenter');
  // Descending flips that tier, and only that tier.
  const ids2 = ['loose', 'pinned'];
  orderLevelByBarycenter(ids2, items, true, 'parents', -1);
  assert.deepStrictEqual(ids2, ['pinned', 'loose']);
}
{
  // Two pinned nodes compare by `col`, ascending, and that beats the barycenter outright.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const high = item('high', { level: 1, orderPos: 0, barycenter: 0, col: 9, parents: ['p0'] });
  const low = item('low', { level: 1, orderPos: 1, barycenter: 5, col: 1, parents: ['p0'] });
  const items = byId(p0, high, low);
  const ids = ['high', 'low'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);
  assert.deepStrictEqual(ids, ['low', 'high']);
}
{
  // INCREMENTAL context: two pre-existing nodes keep their relative order however their barycenters came
  // out, so adding a node does not reshuffle the drawing the user is already looking at.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const p9 = item('p9', { level: 0, orderPos: 9, barycenter: 9 });
  const oldA = item('oldA', { level: 1, orderPos: 0, parents: ['p9'] });
  const oldB = item('oldB', { level: 1, orderPos: 1, parents: ['p0'] });
  const items = byId(p0, p9, oldA, oldB);
  const ids = ['oldA', 'oldB'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1, { newNodes: {}, axisAlongLevel: 'x' });
  assert.deepStrictEqual(ids, ['oldA', 'oldB'], 'existing order preserved, barycenters ignored');

  // Without the context the same fixture reorders, which is what proves the context tier fired above.
  const fresh = byId(
    item('p0', { level: 0, orderPos: 0, barycenter: 0 }),
    item('p9', { level: 0, orderPos: 9, barycenter: 9 }),
    item('oldA', { level: 1, orderPos: 0, parents: ['p9'] }),
    item('oldB', { level: 1, orderPos: 1, parents: ['p0'] }),
  );
  const ids2 = ['oldA', 'oldB'];
  orderLevelByBarycenter(ids2, fresh, true, 'parents', 1);
  assert.deepStrictEqual(ids2, ['oldB', 'oldA']);
}
{
  // A NEW node is placed by its barycenter even under an incremental context -- the order-preserving tier
  // needs BOTH nodes to be pre-existing.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const p9 = item('p9', { level: 0, orderPos: 9, barycenter: 9 });
  const existing = item('existing', { level: 1, orderPos: 0, parents: ['p9'] });
  const added = item('added', { level: 1, orderPos: 1, parents: ['p0'] });
  const items = byId(p0, p9, existing, added);
  const ids = ['existing', 'added'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1,
    { newNodes: { added: true }, axisAlongLevel: 'x' });
  assert.deepStrictEqual(ids, ['added', 'existing']);
}
{
  // Ties fall back to the ORIGINAL index, so the sort is stable and a re-layout of identical data does
  // not shuffle.
  const p0 = item('p0', { level: 0, orderPos: 0, barycenter: 0 });
  const twins = ['t0', 't1', 't2'].map((id, at) => item(id, {
    level: 1, orderPos: at, parents: ['p0'],
  }));
  const items = byId(p0, ...twins);
  const ids = ['t0', 't1', 't2'];
  orderLevelByBarycenter(ids, items, true, 'parents', 1);
  assert.deepStrictEqual(ids, ['t0', 't1', 't2']);
}
{
  // Degenerate: an empty level is settled by definition.
  const ids = [];
  assert.strictEqual(orderLevelByBarycenter(ids, {}, true, 'parents', 1), true);
  assert.deepStrictEqual(ids, []);
}

// --- crossingCount --------------------------------------------------------------------------------
/** A two-level fixture: `pairs` maps a parent position to the child position it links to. */
function twoLevels(pairs, weights = {}) {
  const items = {};
  const edges = [];
  const parents = new Set();
  const children = new Set();
  pairs.forEach(([from, to], at) => {
    parents.add(from);
    children.add(to);
    edges.push({ id: `e${at}`, id1: `p${from}`, id2: `c${to}`, numLinks: weights[at] ?? 1 });
  });
  parents.forEach((at) => { items[`p${at}`] = item(`p${at}`, { level: 0, orderPos: at }); });
  children.forEach((at) => { items[`c${at}`] = item(`c${at}`, { level: 1, orderPos: at }); });
  return { items, edges };
}

{
  // Sorted lexicographically by (fixed position, free position), which is the order the sweep has to see
  // the edges in for the accumulator tree to be right.
  const { items, edges } = twoLevels([[1, 1], [0, 2], [0, 0]]);
  sortEdgesByEndpointOrder(edges, items, 'id1', 'id2');
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]),
    [['p0', 'c0'], ['p0', 'c2'], ['p1', 'c1']]);
  // The same edges sorted by the OTHER end give a different order, which is what the level-size choice in
  // `countCrossingsBetweenLevels` exploits.
  sortEdgesByEndpointOrder(edges, items, 'id2', 'id1');
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]),
    [['p0', 'c0'], ['p1', 'c1'], ['p0', 'c2']]);
}
{
  // PRESERVED DEVIATION: the comparator returns 1 for two edges with identical endpoint positions, never
  // 0 -- so it claims a > b AND b > a. Formally inconsistent, and the resulting order for equal elements
  // is unspecified. Harmless, because parallel edges between the same pair cross zero times whatever the
  // arrangement; pinned here as an observable fact rather than corrected.
  const { items } = twoLevels([[0, 0]]);
  const parallel = [
    { id: 'a', id1: 'p0', id2: 'c0', numLinks: 1 },
    { id: 'b', id1: 'p0', id2: 'c0', numLinks: 1 },
  ];
  sortEdgesByEndpointOrder(parallel, items, 'id1', 'id2');
  assert.strictEqual(parallel.length, 2, 'nothing is lost, whichever way they land');
  // The order it actually lands in, pinned. `1` for an equal pair means "keep them as they are", so the
  // input order survives; a comparator that answered -1 on equality (`leftFree <= rightFree`) would
  // reverse them, and the caller goes on to use this array. Asserting only the length cannot see that.
  assert.deepStrictEqual(parallel.map(one => one.id), ['a', 'b'], 'equal edges keep their input order');
  assert.strictEqual(countCrossingsWeighted(parallel, items, 'id1', 'id2'), 0,
    'and the count is zero either way, which is why the inconsistency is tolerable');
}
{
  // `common` means the two nodes connect to exactly the same neighbours, once each -- so swapping them
  // cannot change any count and the caller skips it entirely.
  const same = compareNeighbourSets(
    [{ id1: 'p0' }], [{ id1: 'p0' }], 'id1',
  );
  assert.deepStrictEqual(same.verts, ['p0']);
  assert.strictEqual(same.edges.length, 2, 'the pooled list keeps both edges');
  assert.strictEqual(same.common, true);

  // Different neighbour sets: not interchangeable, so the count has to be done.
  const differing = compareNeighbourSets([{ id1: 'p0' }, { id1: 'p1' }], [{ id1: 'p0' }], 'id1');
  assert.deepStrictEqual(differing.verts.sort(), ['p0', 'p1']);
  assert.strictEqual(differing.common, false);
  // Two nodes each linked twice to the same TWO neighbours are still interchangeable.
  const doubled = compareNeighbourSets(
    [{ id1: 'p0' }, { id1: 'p1' }], [{ id1: 'p0' }, { id1: 'p1' }], 'id1',
  );
  assert.strictEqual(doubled.common, true);
  // Degenerate: nothing pooled means nothing distinct, and `common` is vacuously true (0 === 0).
  assert.deepStrictEqual(compareNeighbourSets([], [], 'id1'), { verts: [], edges: [], common: true });
}
{
  // The pooled list is LEFT then RIGHT, and `verts` is in first-seen order over that pooling. Every
  // fixture above pools symmetric lists, where swapping the two sides is invisible; this one uses three
  // distinguishable edges reaching three distinct neighbours, so both orders are observable. The caller
  // hands `edges` straight to the crossing count, whose sort is only a partial order, so the incoming
  // order is load-bearing.
  const asymmetric = compareNeighbourSets(
    [{ id: 'L1', id1: 'p2' }, { id: 'L2', id1: 'p0' }], [{ id: 'R1', id1: 'p1' }], 'id1',
  );
  assert.deepStrictEqual(asymmetric.verts, ['p2', 'p0', 'p1'], 'first-seen order, left side first');
  assert.deepStrictEqual(asymmetric.edges.map(one => one.id), ['L1', 'L2', 'R1']);
  assert.strictEqual(asymmetric.common, false);
  // `common` needs EXACT equality, not "at least as many": two edges from the left to the same single
  // neighbour is one distinct vertex and two edges, which is a multi-edge, not interchangeability. A
  // `>=` test would call these two nodes swappable and skip a count that is genuinely needed.
  const doubledToOne = compareNeighbourSets([{ id1: 'p0' }, { id1: 'p0' }], [{ id1: 'p0' }], 'id1');
  assert.deepStrictEqual(doubledToOne.verts, ['p0']);
  assert.strictEqual(doubledToOne.common, false, 'two edges to one neighbour is not "once each"');
}
{
  // The defining case: p0->c1 and p1->c0 must cross exactly once. Reordering the same two edges so they
  // do not cross gives zero, which is the relationship the whole ordering phase is trying to maximise.
  const crossed = twoLevels([[0, 1], [1, 0]]);
  assert.strictEqual(countCrossingsWeighted(crossed.edges, crossed.items, 'id1', 'id2'), 1);
  const parallel = twoLevels([[0, 0], [1, 1]]);
  assert.strictEqual(countCrossingsWeighted(parallel.edges, parallel.items, 'id1', 'id2'), 0);
  // Symmetric: counting from the other side gives the same answer, which is what lets the caller pick
  // whichever level is cheaper to treat as fixed.
  assert.strictEqual(countCrossingsWeighted(crossed.edges, crossed.items, 'id2', 'id1'), 1);
}
{
  // Weighted by `numLinks`: a bundle standing in for five links crosses five times, so a crossing between
  // a 5-bundle and a 3-bundle costs 15. That PRODUCT is the rule, not the sum.
  const heavy = twoLevels([[0, 1], [1, 0]], { 0: 5, 1: 3 });
  assert.strictEqual(countCrossingsWeighted(heavy.edges, heavy.items, 'id1', 'id2'), 15);
  const single = twoLevels([[0, 1], [1, 0]]);
  assert.ok(
    countCrossingsWeighted(heavy.edges, heavy.items, 'id1', 'id2')
    > countCrossingsWeighted(single.edges, single.items, 'id1', 'id2'),
    'a heavier bundle is a more expensive crossing',
  );
}
{
  // Three mutually crossing edges: a full reversal of three positions gives 3 pairwise crossings, which is
  // the maximum for three edges. Counting pairs is the definition, so this checks the accumulator tree
  // rather than a coincidence of two.
  const reversed = twoLevels([[0, 2], [1, 1], [2, 0]]);
  assert.strictEqual(countCrossingsWeighted(reversed.edges, reversed.items, 'id1', 'id2'), 3);
  // Reversing four gives 6 -- n(n-1)/2, so the tree is genuinely accumulating and not capping out.
  const four = twoLevels([[0, 3], [1, 2], [2, 1], [3, 0]]);
  assert.strictEqual(countCrossingsWeighted(four.edges, four.items, 'id1', 'id2'), 6);
}
{
  // Degenerate: fewer than two edges cannot cross, and edges sharing an endpoint never cross each other.
  const one = twoLevels([[0, 0]]);
  assert.strictEqual(countCrossingsWeighted(one.edges, one.items, 'id1', 'id2'), 0);
  assert.strictEqual(countCrossingsWeighted([], one.items, 'id1', 'id2'), 0);
  const fan = twoLevels([[0, 0], [0, 1], [0, 2]]);
  assert.strictEqual(countCrossingsWeighted(fan.edges, fan.items, 'id1', 'id2'), 0,
    'a fan from one parent has no crossings');
}
{
  // TWO edges arriving at the SAME child, so two insertions land on the same leaf slot. That is the only
  // configuration where the leaf accumulator has to ADD rather than overwrite -- every fixture above
  // gives each edge its own slot, where `tree[node] = multiplier` and `tree[node] += multiplier` agree.
  // p0->c1 crosses p1->c0 and p2->c0; the two edges into c0 share an endpoint and so cross nothing.
  const shared = twoLevels([[0, 1], [1, 0], [2, 0]]);
  assert.strictEqual(countCrossingsWeighted(shared.edges, shared.items, 'id1', 'id2'), 2);
  // Weighted, with three DIFFERENT weights, so no pair of multipliers is interchangeable: 2*3 + 2*4 = 14.
  const weighted = twoLevels([[0, 1], [1, 0], [2, 0]], { 0: 2, 1: 3, 2: 4 });
  assert.strictEqual(countCrossingsWeighted(weighted.edges, weighted.items, 'id1', 'id2'), 14);
}
{
  // Five edges, five distinct weights, a duplicated free position and a crossing pattern that is not a
  // reversal -- so the leaf count rounds up from 5 to 8 and the tree is genuinely incomplete at the
  // bottom. 1*(3+5) + 2*(3+5) + 4*(3+5)... worked out: 50. A power-of-two-sized fixture cannot see the
  // rounding at all.
  const uneven = twoLevels([[0, 2], [1, 1], [2, 0], [3, 1], [4, 0]], {
    0: 1, 1: 2, 2: 3, 3: 4, 4: 5,
  });
  assert.strictEqual(countCrossingsWeighted(uneven.edges, uneven.items, 'id1', 'id2'), 50);
}
{
  // `countCrossingsBetweenLevels` reads the edges off the DEEPER level and counts against the one above.
  const { items, edges } = twoLevels([[0, 1], [1, 0]]);
  const levels = [
    { vertices: ['p0', 'p1'], edges: [] },
    { vertices: ['c0', 'c1'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 1);
  // Out-of-range indices return 0 rather than throwing, so callers can sweep without bounds checks.
  assert.strictEqual(countCrossingsBetweenLevels(levels, 0, items), 0, 'nothing above level 0');
  assert.strictEqual(countCrossingsBetweenLevels(levels, 2, items), 0);
  assert.strictEqual(countCrossingsBetweenLevels(levels, -1, items), 0);
}
{
  // The larger level takes the FIXED role, which changes the internal sort but must not change the
  // answer. Asserted by making the two levels different sizes both ways round.
  const items = byId(
    item('p0', { level: 0, orderPos: 0 }), item('p1', { level: 0, orderPos: 1 }),
    item('p2', { level: 0, orderPos: 2 }),
    item('c0', { level: 1, orderPos: 0 }), item('c1', { level: 1, orderPos: 1 }),
  );
  const edges = [
    { id: 'e0', id1: 'p0', id2: 'c1', numLinks: 1 },
    { id: 'e1', id1: 'p2', id2: 'c0', numLinks: 1 },
  ];
  const wideAbove = [
    { vertices: ['p0', 'p1', 'p2'], edges: [] },
    { vertices: ['c0', 'c1'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(wideAbove, 1, items), 1);
  // Swap the roles: now the deeper level is the larger one, so the other branch runs.
  const wideBelow = [
    { vertices: ['c0', 'c1'], edges: [] },
    { vertices: ['p0', 'p1', 'p2'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(wideBelow, 1, items), 1,
    'the same crossing, counted from the other side');
}
{
  // WHICH level took the fixed role is observable, even though the count is the same either way: the
  // edge array is sorted IN PLACE by the chosen fixed end, and the caller keeps using it. Asserting only
  // the returned count cannot distinguish the two branches -- nor a size test reversed, made `>=`, or
  // collapsed so that both arms sort the same way.
  const items = byId(
    item('p0', { level: 0, orderPos: 0 }), item('p1', { level: 0, orderPos: 1 }),
    item('p2', { level: 0, orderPos: 2 }),
    item('c0', { level: 1, orderPos: 0 }), item('c1', { level: 1, orderPos: 1 }),
  );
  const edges = [
    { id: 'e0', id1: 'p0', id2: 'c1', numLinks: 1 },
    { id: 'e1', id1: 'p2', id2: 'c0', numLinks: 1 },
  ];
  // Three above, two here: the larger level above is fixed, so the sort is by the p-end -- e0 (p0) first.
  const wideAbove = [
    { vertices: ['p0', 'p1', 'p2'], edges: [] },
    { vertices: ['c0', 'c1'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(wideAbove, 1, items), 1);
  assert.deepStrictEqual(edges.map(one => one.id), ['e0', 'e1'], 'sorted by the level above');
  // Two above, three here: the deeper level is now the larger one, so the sort is by the c-end instead
  // -- e1 (c0) first. Same count, opposite order.
  const wideBelow = [
    { vertices: ['c0', 'c1'], edges: [] },
    { vertices: ['p0', 'p1', 'p2'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(wideBelow, 1, items), 1);
  assert.deepStrictEqual(edges.map(one => one.id), ['e1', 'e0'], 'sorted by the deeper level instead');
  // Equal-sized levels take the second branch (`above.length > here.length` is false), which is the
  // boundary the size test sits on.
  const equalSized = [
    { vertices: ['p0', 'p1'], edges: [] },
    { vertices: ['c0', 'c1'], edges },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(equalSized, 1, items), 1);
  assert.deepStrictEqual(edges.map(one => one.id), ['e1', 'e0'], 'a tie is not "above is larger"');
}

// --- crossingReduction ----------------------------------------------------------------------------
/** Two levels, a fixed top and a swappable bottom, wired to cross. */
function swappableFixture() {
  const e1 = { id: 'e1', id1: 'p0', id2: 'c1', numLinks: 1 };
  const e2 = { id: 'e2', id1: 'p1', id2: 'c0', numLinks: 1 };
  const items = byId(
    item('p0', { level: 0, orderPos: 0, children: ['c1'], childEdges: [e1] }),
    item('p1', { level: 0, orderPos: 1, children: ['c0'], childEdges: [e2] }),
    item('c0', { level: 1, orderPos: 0, parents: ['p1'], parentEdges: [e2] }),
    item('c1', { level: 1, orderPos: 1, parents: ['p0'], parentEdges: [e1] }),
  );
  const levels = [
    { vertices: ['p0', 'p1'], edges: [] },
    { vertices: ['c0', 'c1'], edges: [e1, e2] },
  ];
  return { items, levels };
}

{
  // The swap pass finds what barycenters cannot: one adjacent exchange removes the single crossing.
  const { items, levels } = swappableFixture();
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 1, 'before');
  const removed = refineLevelBySwaps(levels, 1, items);
  assert.strictEqual(removed, 1, 'the return value is the number of crossings removed');
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 0, 'after');
  // Both the level's `vertices` array AND `orderPos` are updated -- the two have to stay in agreement or
  // every later pass reads a different ordering depending on which it consults.
  assert.deepStrictEqual(levels[1].vertices, ['c1', 'c0']);
  assert.strictEqual(items.c1.orderPos, 0);
  assert.strictEqual(items.c0.orderPos, 1);
  // Idempotent: a second run finds no strict improvement, which is what makes the driver loop terminate.
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 0);
  assert.deepStrictEqual(levels[1].vertices, ['c1', 'c0']);
}
{
  // The BACKWARD walk, in one call. Three children whose single parents run in reverse order: a plain
  // left-to-right sweep fixes the pair at 0, then the pair at 1, and never returns to the pair at 0 that
  // the second swap re-inverted -- it would report 2 removed and leave one crossing behind. Reversing after
  // each successful swap is what gets all three. Asserting on the SINGLE call matters: the outer driver
  // loops until nothing improves, so it hides the difference entirely.
  const es = [
    { id: 'x0', id1: 'p2', id2: 'c0', numLinks: 1 },
    { id: 'x1', id1: 'p1', id2: 'c1', numLinks: 1 },
    { id: 'x2', id1: 'p0', id2: 'c2', numLinks: 1 },
  ];
  const items = byId(
    item('p0', { level: 0, orderPos: 0, childEdges: [es[2]] }),
    item('p1', { level: 0, orderPos: 1, childEdges: [es[1]] }),
    item('p2', { level: 0, orderPos: 2, childEdges: [es[0]] }),
    item('c0', { level: 1, orderPos: 0, parentEdges: [es[0]] }),
    item('c1', { level: 1, orderPos: 1, parentEdges: [es[1]] }),
    item('c2', { level: 1, orderPos: 2, parentEdges: [es[2]] }),
  );
  const levels = [
    { vertices: ['p0', 'p1', 'p2'], edges: [] },
    { vertices: ['c0', 'c1', 'c2'], edges: es },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 3, 'fully reversed: three crossings');
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 3, 'all three removed in ONE call');
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 0);
  assert.deepStrictEqual(levels[1].vertices, ['c2', 'c1', 'c0']);
  assert.deepStrictEqual([items.c0.orderPos, items.c1.orderPos, items.c2.orderPos], [2, 1, 0]);
}
{
  // `hasLevelBelow` is `levelIndex < levels.length - 1`, and the off-by-one is observable: these bottom-level
  // nodes DO carry child edges, into a level the caller did not pass in. Those edges must be ignored -- here
  // counting them would make the swap look break-even (1 crossing gained below for 1 removed above) and
  // `before <= after` would roll it back.
  const e1 = { id: 'e1', id1: 'p0', id2: 'c1', numLinks: 1 };
  const e2 = { id: 'e2', id1: 'p1', id2: 'c0', numLinks: 1 };
  const b0 = { id: 'b0', id1: 'c0', id2: 'g0', numLinks: 1 };
  const b1 = { id: 'b1', id1: 'c1', id2: 'g1', numLinks: 1 };
  const items = byId(
    item('p0', { level: 0, orderPos: 0, childEdges: [e1] }),
    item('p1', { level: 0, orderPos: 1, childEdges: [e2] }),
    item('c0', { level: 1, orderPos: 0, parentEdges: [e2], childEdges: [b0] }),
    item('c1', { level: 1, orderPos: 1, parentEdges: [e1], childEdges: [b1] }),
    item('g0', { level: 2, orderPos: 0, parentEdges: [b0] }),
    item('g1', { level: 2, orderPos: 1, parentEdges: [b1] }),
  );
  const levels = [
    { vertices: ['p0', 'p1'], edges: [] },
    { vertices: ['c0', 'c1'], edges: [e1, e2] },
  ];
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 1, 'the level below is not there to cross');
  assert.deepStrictEqual(levels[1].vertices, ['c1', 'c0']);
}
{
  // A swap that leaves the count UNCHANGED is rejected. `before <= after` rolls back, so only strict
  // improvements survive -- which is exactly why the outer loop is guaranteed to stop.
  const items = byId(
    item('p0', { level: 0, orderPos: 0 }),
    item('c0', { level: 1, orderPos: 0, parents: ['p0'], parentEdges: [{ id: 'e1', id1: 'p0', id2: 'c0', numLinks: 1 }] }),
    item('c1', { level: 1, orderPos: 1, parents: ['p0'], parentEdges: [{ id: 'e2', id1: 'p0', id2: 'c1', numLinks: 1 }] }),
  );
  const levels = [
    { vertices: ['p0'], edges: [] },
    { vertices: ['c0', 'c1'], edges: [] },
  ];
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 0);
  assert.deepStrictEqual(levels[1].vertices, ['c0', 'c1'], 'left alone');
}
{
  // Nodes pinned to DIFFERENT columns are never swapped, however many crossings that costs. The pin is a
  // user instruction and outranks the heuristic.
  const { items, levels } = swappableFixture();
  items.c0.col = 0;
  items.c1.col = 1;
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 0);
  assert.deepStrictEqual(levels[1].vertices, ['c0', 'c1']);
  // The SAME column is not a constraint, so the swap goes ahead.
  items.c1.col = 0;
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 1);

  // Nor is ONE pinned node a constraint: the pin fixes nothing about a neighbour that has no column, so
  // BOTH `col`s must be defined before the pair is skipped. Checking only the left one would freeze this.
  const half = swappableFixture();
  half.items.c0.col = 0;
  assert.strictEqual(half.items.c1.col, undefined, 'right end genuinely unpinned');
  assert.strictEqual(refineLevelBySwaps(half.levels, 1, half.items), 1);
  assert.deepStrictEqual(half.levels[1].vertices, ['c1', 'c0']);
  // And the mirror image, so neither end is special.
  const otherHalf = swappableFixture();
  otherHalf.items.c1.col = 3;
  assert.strictEqual(refineLevelBySwaps(otherHalf.levels, 1, otherHalf.items), 1);
}
{
  // The neighbour-set comparison BELOW is keyed on `id2`, the far end. Keyed on `id1` instead it would see
  // only the two nodes themselves -- two distinct endpoints -- and call any pair with exactly two child
  // edges each "interchangeable", skipping the count and leaving four crossings in place. Both middles here
  // have exactly two children, which is what makes that miscount reachable; the parents are shared so the
  // level above contributes nothing and the decision rests entirely on the level below.
  const up0 = { id: 'u0', id1: 'p0', id2: 'm0', numLinks: 1 };
  const up1 = { id: 'u1', id1: 'p0', id2: 'm1', numLinks: 1 };
  const down = [
    { id: 'd0', id1: 'm0', id2: 'g2', numLinks: 1 },
    { id: 'd1', id1: 'm0', id2: 'g3', numLinks: 1 },
    { id: 'd2', id1: 'm1', id2: 'g0', numLinks: 1 },
    { id: 'd3', id1: 'm1', id2: 'g1', numLinks: 1 },
  ];
  const items = byId(
    item('p0', { level: 0, orderPos: 0, childEdges: [up0, up1] }),
    item('m0', { level: 1, orderPos: 0, parentEdges: [up0], childEdges: [down[0], down[1]] }),
    item('m1', { level: 1, orderPos: 1, parentEdges: [up1], childEdges: [down[2], down[3]] }),
    item('g0', { level: 2, orderPos: 0, parentEdges: [down[2]] }),
    item('g1', { level: 2, orderPos: 1, parentEdges: [down[3]] }),
    item('g2', { level: 2, orderPos: 2, parentEdges: [down[0]] }),
    item('g3', { level: 2, orderPos: 3, parentEdges: [down[1]] }),
  );
  const levels = [
    { vertices: ['p0'], edges: [] },
    { vertices: ['m0', 'm1'], edges: [up0, up1] },
    { vertices: ['g0', 'g1', 'g2', 'g3'], edges: down },
  ];
  assert.strictEqual(countCrossingsBetweenLevels(levels, 2, items), 4, 'four crossings below');
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 4, 'one swap removes all four');
  assert.deepStrictEqual(levels[1].vertices, ['m1', 'm0']);
  assert.strictEqual(countCrossingsBetweenLevels(levels, 2, items), 0);
}
{
  // Interchangeable nodes -- identical neighbour sets -- are detected and skipped without counting, which
  // is what `compareNeighbourSets` exists for.
  const shared = { id: 'e1', id1: 'p0', id2: 'c0', numLinks: 1 };
  const shared2 = { id: 'e2', id1: 'p0', id2: 'c1', numLinks: 1 };
  const items = byId(
    item('p0', { level: 0, orderPos: 0, childEdges: [shared, shared2] }),
    item('c0', { level: 1, orderPos: 0, parentEdges: [shared] }),
    item('c1', { level: 1, orderPos: 1, parentEdges: [shared2] }),
  );
  const levels = [{ vertices: ['p0'], edges: [] }, { vertices: ['c0', 'c1'], edges: [] }];
  assert.strictEqual(refineLevelBySwaps(levels, 1, items), 0);
}
{
  // The top level has nothing ABOVE it, so only its child edges are counted -- and swapping the top pair
  // is an equally valid way to remove the same crossing.
  const { items, levels } = swappableFixture();
  assert.strictEqual(refineLevelBySwaps(levels, 0, items), 1);
  assert.deepStrictEqual(levels[0].vertices, ['p1', 'p0']);
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 0);

  // A SINGLE-level graph has neither side, so no pair is ever worth swapping -- otherwise this would count
  // crossings against a level that does not exist.
  const solo = swappableFixture();
  assert.strictEqual(refineLevelBySwaps([solo.levels[1]], 0, solo.items), 0);

  // Degenerate: a level with fewer than two nodes has no adjacent pair to try.
  assert.strictEqual(refineLevelBySwaps([{ vertices: ['only'], edges: [] }], 0, byId(item('only'))), 0);
  assert.strictEqual(refineLevelBySwaps([{ vertices: [], edges: [] }], 0, {}), 0);
}
{
  // The driver sweeps every level until nothing improves, so the end state is crossing-free here rather
  // than merely better.
  const { items, levels } = swappableFixture();
  refineAllLevelsBySwaps(levels, items);
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 0);
  // And it is stable: running it on an already-refined arrangement changes nothing.
  const settled = levels.map(level => [...level.vertices]);
  refineAllLevelsBySwaps(levels, items);
  assert.deepStrictEqual(levels.map(level => [...level.vertices]), settled);
}
{
  // MORE THAN ONE ROUND. Every other driver fixture here is settled after a single top-to-bottom sweep, so
  // the round loop is doing nothing observable in them. This one is not: sweeping all three levels once
  // removes a single crossing, and only then do two further swaps on level 0 become profitable. A driver
  // capped at one round, or one that tracks only the LAST level's improvement instead of the sum, stops
  // here and leaves two crossings behind.
  const spec = [['a1', 'b0'], ['a2', 'b1'], ['a1', 'b2'], ['b1', 'c0'], ['b0', 'c1'], ['b0', 'c2']];
  const buildRounds = () => {
    const names = [['a0', 'a1', 'a2'], ['b0', 'b1', 'b2'], ['c0', 'c1', 'c2']];
    const items = {};
    names.forEach((ids, level) => ids.forEach((id, i) => {
      items[id] = item(id, { level, orderPos: i });
    }));
    const levels = names.map(ids => ({ vertices: [...ids], edges: [] }));
    spec.forEach(([from, to]) => {
      const e = { id: `${from}_${to}`, id1: from, id2: to, numLinks: 1 };
      items[from].childEdges.push(e);
      items[to].parentEdges.push(e);
      levels[items[to].level].edges.push(e);
    });
    return { items, levels };
  };
  const totalCrossings = (levels, items) => levels
    .reduce((sum, unused, at) => sum + countCrossingsBetweenLevels(levels, at, items), 0);

  // One manual round, level by level, to show a single sweep is NOT enough.
  const manual = buildRounds();
  assert.strictEqual(totalCrossings(manual.levels, manual.items), 3, 'three crossings to start');
  const firstRound = manual.levels
    .map((unused, at) => refineLevelBySwaps(manual.levels, at, manual.items));
  assert.deepStrictEqual(firstRound, [0, 1, 0], 'round one gains one crossing, and NOT on the last level');
  assert.strictEqual(totalCrossings(manual.levels, manual.items), 2, 'two still left after one sweep');
  const secondRound = manual.levels
    .map((unused, at) => refineLevelBySwaps(manual.levels, at, manual.items));
  assert.deepStrictEqual(secondRound, [2, 0, 0], 'the second round finds two more, on level 0');
  assert.strictEqual(totalCrossings(manual.levels, manual.items), 0);

  // The driver keeps going until a whole round gains nothing, so it reaches the same crossing-free state.
  const driven = buildRounds();
  refineAllLevelsBySwaps(driven.levels, driven.items);
  assert.strictEqual(totalCrossings(driven.levels, driven.items), 0, 'the driver finishes the job');
  assert.deepStrictEqual(driven.levels.map(level => level.vertices),
    [['a0', 'a2', 'a1'], ['b1', 'b0', 'b2'], ['c0', 'c1', 'c2']]);
}
{
  // The LAST level is swept too. With the top level pinned into fixed columns the only available fix is on
  // the bottom level, so a loop bound of `levels.length - 1` would leave the crossing in place.
  const { items, levels } = swappableFixture();
  items.p0.col = 0;
  items.p1.col = 1;
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 1);
  refineAllLevelsBySwaps(levels, items);
  assert.strictEqual(countCrossingsBetweenLevels(levels, 1, items), 0, 'fixed on the bottom level');
  assert.deepStrictEqual(levels[0].vertices, ['p0', 'p1'], 'the pinned level did not move');
  assert.deepStrictEqual(levels[1].vertices, ['c1', 'c0']);
}
{
  // Three levels, with a crossing in each gap, so the driver has to fix more than one level.
  const edges1 = [
    { id: 'a1', id1: 'p0', id2: 'm1', numLinks: 1 },
    { id: 'a2', id1: 'p1', id2: 'm0', numLinks: 1 },
  ];
  const edges2 = [
    { id: 'b1', id1: 'm0', id2: 'c0', numLinks: 1 },
    { id: 'b2', id1: 'm1', id2: 'c1', numLinks: 1 },
  ];
  const items = byId(
    item('p0', { level: 0, orderPos: 0, childEdges: [edges1[0]] }),
    item('p1', { level: 0, orderPos: 1, childEdges: [edges1[1]] }),
    item('m0', { level: 1, orderPos: 0, parentEdges: [edges1[1]], childEdges: [edges2[0]] }),
    item('m1', { level: 1, orderPos: 1, parentEdges: [edges1[0]], childEdges: [edges2[1]] }),
    item('c0', { level: 2, orderPos: 0, parentEdges: [edges2[0]] }),
    item('c1', { level: 2, orderPos: 1, parentEdges: [edges2[1]] }),
  );
  const levels = [
    { vertices: ['p0', 'p1'], edges: [] },
    { vertices: ['m0', 'm1'], edges: edges1 },
    { vertices: ['c0', 'c1'], edges: edges2 },
  ];
  const before = countCrossingsBetweenLevels(levels, 1, items)
    + countCrossingsBetweenLevels(levels, 2, items);
  assert.strictEqual(before, 1);
  refineAllLevelsBySwaps(levels, items);
  const after = countCrossingsBetweenLevels(levels, 1, items)
    + countCrossingsBetweenLevels(levels, 2, items);
  assert.ok(after <= before, 'never worse');
  assert.strictEqual(after, 0);
}
{
  // THE ROUND CAP, which is 100 rounds and not 101. `--roundsLeft > 0` is checked after each round, so
  // rounds 1..100 run and round 101 does not; `>= 0` would run it. Separating them needs a graph that is
  // still improving on round 101, and the earlier note here recorded that as unbuilt.
  //
  // It is buildable, because the driver sweeps levels TOP DOWN and improvements propagate UPWARDS. Fixing
  // level k can open an improvement on level k - 1, which this round has already passed, so that one waits
  // for the next round: information travels exactly one level per round. A chain of 103 two-node levels
  // whose bottom level is pinned by `col` therefore takes 102 improving rounds, one per level, from the
  // bottom up.
  //
  // The weights are what make it work. Level k's pair is judged on the crossings above it AND below it, so
  // with equal weights untwisting level k costs as much above as it saves below and the swap is rejected.
  // `numLinks` increasing by one per level downwards makes the level below always dominate by exactly 1.
  const CHAIN = 103;
  const chainItems = {};
  const chainLevels = [];
  for (let at = 0; at < CHAIN; at++) {
    chainItems[`u${at}`] = { id: `u${at}`, parentEdges: [], childEdges: [] };
    chainItems[`v${at}`] = { id: `v${at}`, parentEdges: [], childEdges: [] };
    // Every level starts reversed except the bottom one, which is pinned into fixed columns and so is the
    // only level whose order the pass cannot touch — the anchor the untwisting propagates up from.
    const order = at < CHAIN - 1 ? [`v${at}`, `u${at}`] : [`u${at}`, `v${at}`];
    order.forEach((id, position) => { chainItems[id].orderPos = position; });
    chainLevels.push({ vertices: order.slice(), edges: [] });
  }
  chainItems[`u${CHAIN - 1}`].col = 0;
  chainItems[`v${CHAIN - 1}`].col = 1;
  for (let at = 0; at < CHAIN - 1; at++) {
    for (const side of ['u', 'v']) {
      const edge = {
        id: `${side}e${at}`, id1: `${side}${at}`, id2: `${side}${at + 1}`, numLinks: at + 1,
      };
      chainItems[`${side}${at}`].childEdges.push(edge);
      chainItems[`${side}${at + 1}`].parentEdges.push(edge);
      chainLevels[at].edges.push(edge);
    }
  }

  refineAllLevelsBySwaps(chainLevels, chainItems);

  // 100 rounds untwist levels 102 down to 2 — one per round — and stop. Levels 1 and 0 are the two the cap
  // cut off, and they are still reversed. Under `>= 0` round 101 runs and level 1 reads ['u1', 'v1'].
  assert.deepStrictEqual(chainLevels[0].vertices, ['v0', 'u0'],
    'level 0 needed round 102 and never got it');
  assert.deepStrictEqual(chainLevels[1].vertices, ['v1', 'u1'],
    'level 1 needed round 101, which the cap of 100 does not run — this is the whole difference between '
    + '`--roundsLeft > 0` and `>= 0`');
  assert.deepStrictEqual(chainLevels[2].vertices, ['u2', 'v2'],
    'level 2 is the last one the 100 rounds reached');
  // And everything below it is untwisted, which is what makes the two above a cap and not a failure.
  for (let at = 2; at < CHAIN; at++) {
    assert.deepStrictEqual(chainLevels[at].vertices, [`u${at}`, `v${at}`], `level ${at} is aligned`);
    assert.strictEqual(chainItems[`u${at}`].orderPos, 0, `and level ${at}'s orderPos agrees`);
    assert.strictEqual(chainItems[`v${at}`].orderPos, 1);
  }
  // `orderPos` and `vertices` stay in step on the unfinished levels too.
  assert.strictEqual(chainItems.v1.orderPos, 0);
  assert.strictEqual(chainItems.u1.orderPos, 1);
}

// --- crossingSweep: the driver --------------------------------------------------------------------
/** Three parents, three children, wired by (parent index, child index) pairs. */
function sweepFixture(pairs) {
  const items = {};
  ['p0', 'p1', 'p2'].forEach((id, at) => { items[id] = item(id, { level: 0, orderPos: at }); });
  ['c0', 'c1', 'c2'].forEach((id, at) => { items[id] = item(id, { level: 1, orderPos: at }); });

  const edges = pairs.map(([from, to], at) => ({
    id: `e${at}`, id1: `p${from}`, id2: `c${to}`, numLinks: 1, level: 1,
  }));
  edges.forEach((one) => {
    items[one.id1].children.push(one.id2);
    items[one.id1].childEdges.push(one);
    items[one.id2].parents.push(one.id1);
    items[one.id2].parentEdges.push(one);
  });

  return {
    items,
    levels: [
      { vertices: ['p0', 'p1', 'p2'], edges: [] },
      { vertices: ['c0', 'c1', 'c2'], edges },
    ],
  };
}

/** The pairs used below. Dense enough that barycenters propagate to every node and the sweep settles. */
const SWEEP_PAIRS = [[0, 1], [0, 2], [1, 0], [1, 1], [2, 0], [2, 2]];

/**
 * A fixture of arbitrary depth. `widths` gives the node count per level; each link is
 * `[levelIndex, fromIndex, toIndex]` and joins that level to the one below it.
 *
 * Needed because two-level fixtures cannot exercise the sweep's *propagation* at all -- with one gap the
 * downward and upward passes see the same pair of levels, so the strict extra passes have nothing to
 * carry outwards and the round count never rises.
 */
function deepFixture(widths, links) {
  const items = {};
  const names = widths.map((width, level) => Array.from({ length: width }, (_, at) => `n${level}_${at}`));
  names.forEach((row, level) => row.forEach((id, at) => {
    items[id] = item(id, { level, orderPos: at });
  }));

  const levels = names.map(row => ({ vertices: [...row], edges: [] }));
  links.forEach(([level, from, to], at) => {
    const parent = names[level][from];
    const child = names[level + 1][to];
    const one = {
      id: `d${at}`, id1: parent, id2: child, numLinks: 1, level: level + 1,
    };
    items[parent].children.push(child);
    items[parent].childEdges.push(one);
    items[child].parents.push(parent);
    items[child].parentEdges.push(one);
    levels[level + 1].edges.push(one);
  });

  return { items, levels };
}

/** Total crossings over every gap, which is what the sweep is actually minimising. */
function totalCrossings(levels, itemsById) {
  let sum = 0;
  for (let at = 1; at < levels.length; at++) sum += countCrossingsBetweenLevels(levels, at, itemsById);
  return sum;
}

{
  const { items, levels } = sweepFixture(SWEEP_PAIRS);
  const before = countCrossingsBetweenLevels(levels, 1, items);
  assert.strictEqual(before, 6, 'the starting arrangement is bad');

  const result = reduceCrossingsBySweeping(levels, items, 6, 'ascending');
  const after = countCrossingsBetweenLevels(result, 1, items);
  assert.ok(after < before, 'the sweep strictly improves on the input order');
  assert.strictEqual(after, 2);

  // THE RETURN VALUE MATTERS. A rolled-back round hands back the SNAPSHOT, not the caller's own array, so
  // a caller that ignores the result reads a stale ordering. Pinned because it is silent when got wrong.
  assert.notStrictEqual(result, levels, 'a snapshot was restored here');
  // The snapshot is still a well-formed levels array over exactly the same vertices.
  assert.deepStrictEqual(result.map(level => [...level.vertices].sort()),
    [['p0', 'p1', 'p2'], ['c0', 'c1', 'c2']]);
  // Once the sweep is done every node has a real barycenter, which is the condition that let it start
  // scoring rounds in the first place.
  Object.values(items).forEach((one) => {
    assert.ok(Number.isFinite(one.barycenter), `${one.id} settled`);
  });
}
{
  /*
   * A ROUND IS ONLY SCORED WHEN THE DOWNWARD SWEEP REPORTED EVERYTHING SETTLED, and the way to see that
   * from outside is the RETURN IDENTITY. Scoring a round means snapshotting it first, and a snapshot that
   * exists is always what gets returned -- so if the caller's own array comes back, no round was ever
   * scored. This fixture never settles by that measure, and the ordering it produces is already optimal,
   * so the two facts can be asserted together.
   *
   * Force `allSettled` true after the downward sweep and a snapshot is taken on the next round; the
   * ordering is unchanged but the caller gets a copy, which is the silent-breakage case the block above
   * warns about.
   */
  const { items, levels } = deepFixture([3, 5], [[0, 1, 4], [0, 1, 3], [0, 0, 4], [0, 2, 2], [0, 0, 2]]);
  assert.strictEqual(totalCrossings(levels, items), 4, 'before');

  const result = reduceCrossingsBySweeping(levels, items, 9999, 'descending');
  assert.strictEqual(result, levels, 'no round was ever scored, so no snapshot was taken');
  assert.strictEqual(totalCrossings(result, items), 0, 'and it is crossing-free anyway');
  assert.deepStrictEqual(result.map(level => level.vertices),
    [['n0_2', 'n0_0', 'n0_1'], ['n1_2', 'n1_4', 'n1_3', 'n1_0', 'n1_1']]);
}
{
  /*
   * FOUR LEVELS, so the EXTRA STRICT PASSES have somewhere to propagate to.
   *
   * The switch that turns them on starts ON -- `extraPasses = true` before the first round -- and that
   * initial value is only observable across three or more gaps: with two levels the strict passes see the
   * same pair the ordinary pass just handled, and every arrangement converges to the same place either
   * way. Here it does not. Starting with the strict passes off leaves 3 crossings instead of 2.
   *
   * The count is asserted rather than the ordering, because the ordering is a long list of arbitrary tie
   * resolutions and the count is the thing the module claims to reduce.
   */
  const widths = [1, 5, 5, 2];
  const links = [
    [0, 0, 2], [0, 0, 4], [0, 0, 1], [0, 0, 0],
    [1, 4, 0], [1, 0, 0], [1, 0, 3], [1, 0, 4], [1, 3, 3], [1, 2, 1], [1, 0, 2], [1, 4, 3],
    [2, 2, 1], [2, 2, 0], [2, 0, 0],
  ];
  const { items, levels } = deepFixture(widths, links);
  assert.strictEqual(totalCrossings(levels, items), 10, 'the starting arrangement');

  // Refinement deliberately off (edgeCount at the limit), so what is measured is the sweep alone.
  const result = reduceCrossingsBySweeping(levels, items, 10000, 'ascending');
  assert.strictEqual(totalCrossings(result, items), 2, 'the sweep alone gets it to 2');
  // A snapshot was rolled back here, on a graph deep enough for rounds to be scored at all.
  assert.notStrictEqual(result, levels);
  assert.deepStrictEqual(result.map(level => level.vertices.length), widths,
    'and every level still holds exactly its own nodes');
}
{
  // Deterministic: identical input gives an identical ordering, so a re-layout of unchanged data does not
  // visibly move. Nothing here consults a random source.
  const a = sweepFixture(SWEEP_PAIRS);
  const b = sweepFixture(SWEEP_PAIRS);
  const first = reduceCrossingsBySweeping(a.levels, a.items, 6, 'ascending');
  const second = reduceCrossingsBySweeping(b.levels, b.items, 6, 'ascending');
  assert.deepStrictEqual(first.map(level => level.vertices), second.map(level => level.vertices));
}
{
  // Direction only reaches the `col` tie-break, and nothing here is pinned to a column -- so descending
  // produces the same ordering. Worth pinning: the name suggests it reverses the sweep.
  const ascending = sweepFixture(SWEEP_PAIRS);
  const descending = sweepFixture(SWEEP_PAIRS);
  assert.deepStrictEqual(
    reduceCrossingsBySweeping(ascending.levels, ascending.items, 6, 'ascending')
      .map(level => level.vertices),
    reduceCrossingsBySweeping(descending.levels, descending.items, 6, 'descending')
      .map(level => level.vertices),
  );
}
{
  // With an incremental context the sweep SEEDS from the existing drawing's coordinate along the level,
  // so the result reflects where things already were rather than the busiest-node-first heuristic.
  const seeded = sweepFixture(SWEEP_PAIRS);
  Object.values(seeded.items).forEach((one, at) => { one.x = 10 - at; });
  const result = reduceCrossingsBySweeping(
    seeded.levels, seeded.items, 6, 'ascending', { newNodes: {}, axisAlongLevel: 'x' },
  );
  const plain = sweepFixture(SWEEP_PAIRS);
  const unseeded = reduceCrossingsBySweeping(plain.levels, plain.items, 6, 'ascending');
  assert.notDeepStrictEqual(result.map(level => level.vertices),
    unseeded.map(level => level.vertices), 'the seed changed the outcome');
  // Still a valid arrangement over the same vertices.
  assert.deepStrictEqual(result.map(level => [...level.vertices].sort()),
    [['p0', 'p1', 'p2'], ['c0', 'c1', 'c2']]);
}
{
  /*
   * THE INCREMENTAL SEED, in detail. `seedFromExistingDrawing` is the only place the incoming drawing
   * reaches the ordering, and everything in it -- the dummy interpolation, the two collapse rules, the
   * borrow-from-an-existing-neighbour rule -- shows up only as a coordinate on `itemsById`. The sweep
   * that follows sorts by those coordinates but never rewrites them, so they can be read back afterwards.
   *
   * A chain P(level 0, x 0) -> d1 -> d2 -> C(level 3, x 30). Each dummy sits a fraction of the way down
   * the chain and takes the coordinate at that fraction: d1 one third along, d2 two thirds. The starting
   * coordinates of the dummies are deliberately nonsense (-99) so that anything failing to write them is
   * obvious.
   */
  const chainSeed = (newNodes) => {
    const p = item('P', { level: 0, x: 0, children: ['d1'] });
    const d1 = item('d1', {
      level: 1, x: -99, duType: 'chain', parents: ['P'], children: ['d2'],
    });
    const d2 = item('d2', {
      level: 2, x: -99, duType: 'chain', parents: ['d1'], children: ['C'],
    });
    const c = item('C', { level: 3, x: 30, parents: ['d2'] });
    const items = byId(p, d1, d2, c);
    const levels = [
      { vertices: ['P'], edges: [] }, { vertices: ['d1'], edges: [] },
      { vertices: ['d2'], edges: [] }, { vertices: ['C'], edges: [] },
    ];
    reduceCrossingsBySweeping(levels, items, 3, 'ascending', { newNodes, axisAlongLevel: 'x' });
    return { d1: items.d1.x, d2: items.d2.x };
  };

  // Interpolated by LEVEL fraction, from the parent end towards the child end.
  assert.deepStrictEqual(chainSeed({}), { d1: 10, d2: 20 });
  // A NEW child has no meaningful old coordinate, so the whole chain collapses onto the PARENT.
  assert.deepStrictEqual(chainSeed({ C: true }), { d1: 0, d2: 0 });
  // A NEW parent collapses it the other way, onto the child -- and this test runs second, so it also
  // pins that the parent rule is applied AFTER the child rule and therefore wins when both are new.
  assert.deepStrictEqual(chainSeed({ P: true }), { d1: 30, d2: 30 });
  assert.deepStrictEqual(chainSeed({ P: true, C: true }), { d1: 30, d2: 30 },
    'both new: the parent rule, applied last, decides');
  // A dummy that is ITSELF new keeps its interpolated coordinate: the dummy branch returns, so the
  // borrow-a-neighbour rule below never sees it. Falling through instead would hand d1 its parent's
  // coordinate and throw the interpolation away.
  assert.deepStrictEqual(chainSeed({ d1: true, d2: true }), { d1: 10, d2: 20 });
}
{
  // Each level is then ORDERED by that coordinate, ascending. Three siblings seeded at 30, 10 and 20 come
  // back as 10, 20, 30 with `orderPos` following -- and since they are otherwise indistinguishable, the
  // seed order is the only thing that can have decided it.
  const sibling = (id, x) => item(id, { level: 1, x, parents: ['top'] });
  const top = item('top', { level: 0, x: 0, children: ['a', 'b', 'c'] });
  const a = sibling('a', 30);
  const b = sibling('b', 10);
  const c = sibling('c', 20);
  const items = byId(top, a, b, c);
  const levels = [{ vertices: ['top'], edges: [] }, { vertices: ['a', 'b', 'c'], edges: [] }];
  const result = reduceCrossingsBySweeping(levels, items, 3, 'ascending',
    { newNodes: {}, axisAlongLevel: 'x' });
  assert.deepStrictEqual(result[1].vertices, ['b', 'c', 'a']);
  assert.deepStrictEqual([a.orderPos, b.orderPos, c.orderPos], [2, 0, 1]);
}
{
  // An ORPHANED chain -- the hazard pinned in the dummy-chain block -- reports itself as both ends. The
  // level difference is then 0, so the same-level fallback fraction is used, but since both ends are the
  // SAME OBJECT any fraction gives that object's own coordinate back. So the dummy keeps its position and
  // the fallback constant is unobservable here.
  const orphan = item('o', { level: 2, x: 42, duType: 'chain' });
  const below = item('z', { level: 3, x: 1 });
  const levels = [
    { vertices: [], edges: [] }, { vertices: [], edges: [] },
    { vertices: ['o'], edges: [] }, { vertices: ['z'], edges: [] },
  ];
  reduceCrossingsBySweeping(levels, byId(orphan, below), 1, 'ascending',
    { newNodes: {}, axisAlongLevel: 'x' });
  assert.strictEqual(orphan.x, 42);
}
{
  /*
   * NEW NODES borrow from a neighbour that already existed, and the search runs PARENTS FIRST.
   *
   * `N` is new and sits between P0 (x 100, existing) and C0 (x 7, existing). It takes 100, which is what
   * pins the order of the concatenation as well as the "not new" test -- reversing either gives 7, and
   * looking for a NEW neighbour instead finds none and leaves N at 0.
   *
   * `G` is a group with one new member and one old one, so it is NOT wholly new and must be left exactly
   * where it was. `some` in place of `every` would move it to 100.
   */
  const p0 = item('P0', { level: 0, x: 100, children: ['N', 'G'] });
  const fresh = item('N', { level: 1, x: 0, parents: ['P0'], children: ['C0'] });
  const group = item('G', {
    level: 1, x: 55, parents: ['P0'], group: { ids: ['m1', 'm2'] },
  });
  const c0 = item('C0', { level: 2, x: 7, parents: ['N'] });
  const items = byId(p0, fresh, group, c0);
  const levels = [
    { vertices: ['P0'], edges: [] },
    { vertices: ['N', 'G'], edges: [] },
    { vertices: ['C0'], edges: [] },
  ];
  reduceCrossingsBySweeping(levels, items, 3, 'ascending',
    { newNodes: { N: true, m1: true }, axisAlongLevel: 'x' });

  assert.strictEqual(fresh.x, 100, 'borrowed from the first EXISTING neighbour, parents first');
  assert.strictEqual(group.x, 55, 'a partly-new group is not treated as new');
  assert.strictEqual(p0.x, 100, 'existing nodes are not touched');
  assert.strictEqual(c0.x, 7);
}
{
  /*
   * THE ROUND-TO-ROUND BOOKKEEPING: the extra strict passes go OFF once everything is settled, and the
   * loop stops at the first round that fails to IMPROVE rather than the first that fails to match.
   *
   * Four levels, dense enough to be scored and to keep one crossing at the end. Both `extraPasses` being
   * driven by `!allSettled` and the strict `<` in the loop condition are visible here as the order the
   * middle level ends in; the crossing count is 1 either way, which is why the ordering is what is
   * asserted.
   */
  const { items, levels } = deepFixture([2, 2, 3, 2], [
    [0, 0, 0], [0, 1, 0], [0, 0, 1],
    [1, 0, 1], [1, 1, 2], [1, 0, 0], [1, 0, 2],
    [2, 0, 0], [2, 1, 0], [2, 2, 0], [2, 1, 1],
  ]);
  const result = reduceCrossingsBySweeping(levels, items, 10000, 'descending');
  assert.deepStrictEqual(result.map(level => level.vertices), [
    ['n0_1', 'n0_0'], ['n1_0', 'n1_1'], ['n2_0', 'n2_2', 'n2_1'], ['n3_0', 'n3_1'],
  ]);
  assert.strictEqual(totalCrossings(result, items), 1);
  assert.notStrictEqual(result, levels, 'a round was scored, so a snapshot came back');
}
{
  // Early return: when the first non-empty level is the LAST one there is nothing below to order against,
  // so the caller's own array comes straight back by identity.
  const levels = [{ vertices: [], edges: [] }, { vertices: ['a'], edges: [] }];
  const only = item('a');
  assert.strictEqual(reduceCrossingsBySweeping(levels, byId(only), 0, 'ascending'), levels);
  assert.deepStrictEqual(levels[1].vertices, ['a'], 'and untouched');
  // Untouched means the ITEM too. Identity of the returned array is not enough to prove the early return
  // fired -- the function returns `working` on the ordinary path as well, whenever no snapshot was rolled
  // back. What only the early return can explain is that `a` never got pinned: past that point the seed
  // node's barycenter is forced to 0.
  assert.strictEqual(only.barycenter, Infinity, 'never pinned, so the sweep never started');
}
{
  /*
   * THE REFINEMENT BOUNDARY, and with it the fact that the swap refinement is load-bearing.
   *
   * This arrangement is one the barycenter sweep cannot finish: it settles on p1/p2/p0 over c0/c1/c2 with
   * one crossing left, and only the adjacent-swap pass gets that last crossing out. So the same input
   * gives two different answers depending on `edgeCount` alone, which is what makes the guard observable.
   *
   * The comparison is strict (`edgeCount < REFINEMENT_EDGE_LIMIT`), so 9999 refines and 10000 does not.
   * Both sides are asserted; a fixture that only ever refines cannot tell the limit from zero.
   */
  const REFINEMENT_PAIRS = [[2, 1], [1, 0], [1, 1], [0, 2]];

  const cheap = sweepFixture(REFINEMENT_PAIRS);
  const refined = reduceCrossingsBySweeping(cheap.levels, cheap.items, 9999, 'ascending');
  assert.deepStrictEqual(refined.map(level => level.vertices),
    [['p1', 'p0', 'p2'], ['c0', 'c1', 'c2']]);
  assert.strictEqual(countCrossingsBetweenLevels(refined, 1, cheap.items), 0, 'refinement finished it');

  const dear = sweepFixture(REFINEMENT_PAIRS);
  const unrefined = reduceCrossingsBySweeping(dear.levels, dear.items, 10000, 'ascending');
  assert.deepStrictEqual(unrefined.map(level => level.vertices),
    [['p1', 'p2', 'p0'], ['c0', 'c1', 'c2']]);
  assert.strictEqual(countCrossingsBetweenLevels(unrefined, 1, dear.items), 1,
    'at the limit the expensive pass is skipped and the crossing survives');

  // BUSIEST NODE FIRST. `p1` carries two of the four edges, `p0` and `p2` one each, so the seed level is
  // reordered to put p1 at the front before any barycenter is computed -- and it is still at the front
  // afterwards. Every other sweep fixture here gives all three parents the same out-degree, which makes
  // that sort a no-op and its direction unobservable.
  assert.deepStrictEqual(cheap.items.p1.childEdges.length, 2);
  assert.strictEqual(refined[0].vertices[0], 'p1', 'the busiest parent anchors the sweep');
}
{
  // `directionSign` reaches ONLY the `col` tie-break, so it is invisible unless something is pinned to a
  // column -- which is why the fixtures above get the same answer either way. Pin two children to columns
  // and the two directions come apart, exactly reversing each other.
  const cols = { c0: 1, c2: 5 };
  const up = sweepFixture(SWEEP_PAIRS);
  Object.entries(cols).forEach(([id, col]) => { up.items[id].col = col; });
  const down = sweepFixture(SWEEP_PAIRS);
  Object.entries(cols).forEach(([id, col]) => { down.items[id].col = col; });

  const ascending = reduceCrossingsBySweeping(up.levels, up.items, 6, 'ascending');
  const descending = reduceCrossingsBySweeping(down.levels, down.items, 6, 'descending');
  assert.deepStrictEqual(ascending.map(level => level.vertices),
    [['p1', 'p0', 'p2'], ['c1', 'c0', 'c2']]);
  assert.deepStrictEqual(descending.map(level => level.vertices),
    [['p2', 'p0', 'p1'], ['c2', 'c0', 'c1']]);
  // Each level is the exact reverse of the other, which is what "only the col tier flips" looks like.
  ascending.forEach((level, at) => {
    assert.deepStrictEqual([...level.vertices].reverse(), descending[at].vertices);
  });
}
{
  // DEVIATION PINNED. An empty `levels` array throws instead of returning early -- the early return only
  // catches "first non-empty level is the last", and with nothing at all `seedLevel` is 0 while
  // `working.length - 1` is -1. Not corrected: a guard would invent behaviour for an input the artifact
  // never handles.
  assert.throws(() => reduceCrossingsBySweeping([], {}, 0, 'ascending'), TypeError);
  // A SINGLE empty level throws too, and that is the case that pins `seedLevel`'s initial value. It starts
  // at `working.length`, i.e. one past the end, so with nothing non-empty to find it stays at 1 while
  // `working.length - 1` is 0 -- the early return does not fire and the seed lookup walks off the array.
  // Had it started at 0 the two would have matched and this would have returned quietly instead.
  assert.throws(
    () => reduceCrossingsBySweeping([{ vertices: [], edges: [] }], {}, 0, 'ascending'),
    TypeError,
  );
  // Same for a levels array whose every level is empty.
  assert.throws(
    () => reduceCrossingsBySweeping([{ vertices: [], edges: [] }, { vertices: [], edges: [] }], {}, 0, 'ascending'),
    TypeError,
  );
}
{
  /*
   * THE ROUND SCORE ITSELF, gap by gap. Everything above pins that scoring *happens*; this pins WHAT IS
   * SUMMED. The accumulator is `crossings += countCrossingsBetweenLevels(working, at, itemsById)` inside
   * the upward loop, and the level index it is handed is load-bearing in both directions:
   *
   *  - counting the gap BELOW instead (`at + 1`) shifts the whole sum by one gap. The top gap then falls
   *    off the end and returns 0, and the gap just above the seed level is never counted at all.
   *  - `-=` in place of `+=` drives the sum negative, so every round looks like an improvement.
   *
   * Both change the score, the score decides how many rounds run, and the ordering that comes back is the
   * snapshot taken at the top of the LAST round -- so a wrong score lands on a different snapshot. Here
   * the middle level comes back n1_0/n1_2/n1_1 with one crossing left; both mutants stop a round earlier
   * or later and hand back n1_0/n1_1/n1_2 with two. The count is asserted alongside the ordering because
   * it is the thing the module claims to minimise, and the ordering because it is what callers read.
   *
   * Found by a differential sweep over randomised layered graphs; minimised by dropping links while the
   * divergence survived, so every link below is required.
   */
  const { items, levels } = deepFixture([3, 3, 2], [
    [0, 0, 1], [0, 1, 1], [0, 2, 0], [0, 2, 2],
    [1, 0, 0], [1, 2, 1], [1, 1, 0],
  ]);
  const result = reduceCrossingsBySweeping(levels, items, 9999, 'ascending');
  assert.deepStrictEqual(result.map(level => level.vertices), [
    ['n0_2', 'n0_0', 'n0_1'], ['n1_0', 'n1_2', 'n1_1'], ['n2_0', 'n2_1'],
  ]);
  assert.strictEqual(totalCrossings(result, items), 1, 'and one crossing, not two');
  assert.notStrictEqual(result, levels, 'a snapshot was taken, so the accumulator did run');
}
{
  /*
   * THE LOOP CONDITION IS STRICT, and `previousCrossings` really carries the PREVIOUS round's score.
   *
   * `while (... crossings === Infinity || crossings < previousCrossings)`. Two ways to break it that the
   * fixtures above cannot see:
   *
   *  - `<=` lets a round that merely MATCHES the previous score run again, so the loop goes one round
   *    further and the snapshot it returns is one round later.
   *  - `previousCrossings = Infinity` instead of `= crossings` makes every finite score look like an
   *    improvement, so the loop runs to MAX_ROUNDS.
   *
   * Both leave the crossing count at 2 -- the sweep has converged by then -- and differ only in the
   * ORDERING, which is why the ordering is what is asserted. The top level is the clearest tell: the
   * original settles on n0_0/n0_1 and both mutants come back with it reversed.
   *
   * Note this only bites on a graph where the scored rounds are NOT all identical. A fixture whose first
   * scored round is already a fixed point gives the same answer however many extra rounds run, which is
   * why these two survived every earlier attempt.
   */
  const { items, levels } = deepFixture([2, 5, 2, 1], [
    [0, 1, 1], [0, 1, 2], [0, 0, 1], [0, 0, 3], [0, 0, 0],
    [1, 2, 1], [1, 2, 0], [1, 3, 1], [1, 0, 0], [1, 4, 1],
    [2, 0, 0],
  ]);
  const result = reduceCrossingsBySweeping(levels, items, 9999, 'ascending');
  assert.deepStrictEqual(result.map(level => level.vertices), [
    ['n0_0', 'n0_1'], ['n1_0', 'n1_1', 'n1_2', 'n1_3', 'n1_4'], ['n2_0', 'n2_1'], ['n3_0'],
  ]);
  assert.strictEqual(totalCrossings(result, items), 2);
  assert.notStrictEqual(result, levels, 'rounds were scored here, so the condition is live');
}
{
  /*
   * THE TOLERANCE WINDOW `at < round + 2` on the upward pass.
   *
   * That flag is `allowUncomputed`: while it is true the pass places nodes whose barycenter has not been
   * computed yet, giving values time to propagate up from the bottom; while it is false the pass bails out
   * at the first such node and leaves the level alone. `round + 2` admits the top two gaps in round 0 and
   * widens by one gap per round. Narrowing it to `round + 1` admits one fewer, so in the early rounds one
   * level near the bottom is left unordered that the original reorders.
   *
   * This fixture never settles -- the caller's own array comes back by identity, so no round was ever
   * scored -- which is the case the window actually decides, because once the extra strict passes go off
   * `round` has already outgrown the window either way. The original leaves 3 crossings and the narrowed
   * window leaves 2: a MUTANT THAT PRODUCES A BETTER ANSWER, which is exactly why only an ordering
   * assertion catches it and a "no worse than" assertion never would.
   *
   * Four levels with two five-wide middles: three gaps are the minimum for the window to admit a
   * different set of levels in round 0 than in round 1.
   */
  const { items, levels } = deepFixture([3, 5, 5, 2], [
    [0, 1, 0], [0, 0, 3], [0, 1, 4], [0, 2, 1], [0, 0, 4],
    [1, 0, 3], [1, 1, 4], [1, 3, 0], [1, 3, 3], [1, 4, 1], [1, 3, 4],
    [2, 0, 0], [2, 1, 1], [2, 4, 1],
  ]);
  const result = reduceCrossingsBySweeping(levels, items, 9999, 'ascending');
  assert.strictEqual(result, levels, 'never settled, so no snapshot was taken');
  assert.deepStrictEqual(result.map(level => level.vertices), [
    ['n0_0', 'n0_2', 'n0_1'],
    ['n1_3', 'n1_1', 'n1_4', 'n1_0', 'n1_2'],
    ['n2_0', 'n2_4', 'n2_3', 'n2_1', 'n2_2'],
    ['n3_0', 'n3_1'],
  ]);
  // Pinned as found: the narrower window would have got this to 2. The artifact leaves 3.
  assert.strictEqual(totalCrossings(result, items), 3);
}
{
  /*
   * THE PREMISE BEHIND THE REFINEMENT GUARD, pinned so it cannot rot.
   *
   * `if (crossings > 0 && edgeCount < REFINEMENT_EDGE_LIMIT)` skips the swap refinement when the last
   * round scored zero. That is only safe because a zero score means the arrangement being RETURNED is
   * itself crossing-free -- and it is, for a reason: the score for gap `at` is taken immediately after the
   * upward pass reorders level `at - 1`, and neither level touching that gap is reordered again in the
   * same round. So a round's score is the exact total crossing count of the arrangement that round ends
   * with, which is the snapshot the NEXT round takes. The loop only exits on `crossings >= previous`, so a
   * zero exit score forces `previous` to zero as well, and `previous` is the score of the arrangement that
   * comes back.
   *
   * This fixture exits with a zero score and comes back crossing-free with a snapshot, which is the
   * conjunction the guard relies on. If a future change ever makes a zero-scoring round return an
   * arrangement with crossings in it, the guard becomes a real bug and this assertion is where to look.
   */
  const { items, levels } = deepFixture([2, 3, 3], [
    [0, 0, 0], [0, 1, 2],
    [1, 0, 2], [1, 2, 2], [1, 2, 0], [1, 2, 1], [1, 1, 2],
  ]);
  const result = reduceCrossingsBySweeping(levels, items, 9999, 'ascending');
  assert.notStrictEqual(result, levels, 'scored, so the guard was reached with a finite value');
  assert.strictEqual(totalCrossings(result, items), 0, 'zero score, zero crossings in what came back');
  assert.deepStrictEqual(result.map(level => level.vertices), [
    ['n0_0', 'n0_1'], ['n1_0', 'n1_1', 'n1_2'], ['n2_2', 'n2_0', 'n2_1'],
  ]);
}

// --- dummyChains: the inserter closure ------------------------------------------------------------
/** Fresh mutable collections for one inserter, since everything here is a closure over them. */
function inserterFor(items, maxLevelNum = 4) {
  const edges = [];
  const components = { 0: { vertices: {}, edges: [] } };
  const hasParent = {};
  return {
    edges,
    components,
    hasParent,
    inserter: createDummyInserter(items, edges, components, hasParent, maxLevelNum),
  };
}

{
  // A three-level span, a -> d. Two dummies are needed, one per intervening level, and they must form an
  // unbroken path from the shallow end to the deep one -- that is the entire point of the chain.
  const items = byId(item('a', { level: 0 }), item('d', { level: 3 }));
  const { edges, components, hasParent, inserter } = inserterFor(items);
  inserter.insertChain(items.d, items.a, { id: 'orig', id1: 'a', id2: 'd', c: 0, numLinks: 2 });

  const dummies = Object.values(items).filter(one => one.duType !== undefined);
  assert.strictEqual(dummies.length, 2);
  assert.deepStrictEqual(dummies.map(one => one.level).sort(), [1, 2], 'one per crossed level');
  // `origId` is PROPAGATED, not overwritten, so every dummy in the chain names the same original node
  // however long the chain gets -- which is how the routing phase associates them back.
  dummies.forEach(one => assert.strictEqual(one.origId, 'd'));
  assert.deepStrictEqual(dummies.map(one => one.duType), ['chain', 'chain']);

  // Trace the path a -> ... -> d through the synthetic edges. Every hop drops exactly one level, which is
  // the precondition the ordering and coordinate phases assume.
  const nextFrom = {};
  edges.forEach((one) => { nextFrom[one.id1] = one.id2; });
  let at = 'a';
  const walked = ['a'];
  while (nextFrom[at] !== undefined) { at = nextFrom[at]; walked.push(at); }
  assert.strictEqual(walked.length, 4, 'a, two dummies, d');
  assert.strictEqual(walked[3], 'd');
  walked.slice(1).forEach((id, n) => {
    assert.strictEqual(items[id].level - items[walked[n]].level, 1, 'each hop drops one level');
  });

  // The bundle weight is carried onto every synthetic link, or the crossing count would treat a heavy
  // long edge as weightless once it was replaced.
  assert.strictEqual(edges.length, 3);
  edges.forEach(one => assert.strictEqual(one.numLinks, 2));
  // Every dummy is registered as anchored from above, which keeps the orphan pass off it.
  assert.deepStrictEqual(Object.keys(hasParent).sort(), dummies.map(one => one.id).sort());
  // And each dummy plus each synthetic edge is filed under the component.
  assert.deepStrictEqual(Object.keys(components[0].vertices).sort(), dummies.map(one => one.id).sort());
  assert.strictEqual(components[0].edges.length, 3);
}
{
  // ORIENTATION. The chain reads in the same direction as the edge it replaces, so arrowheads still point
  // the way the user drew them. Declared d -> a, every synthetic link runs deep-to-shallow.
  const items = byId(item('a', { level: 0 }), item('d', { level: 3 }));
  const { edges, inserter } = inserterFor(items);
  inserter.insertChain(items.d, items.a, { id: 'o', id1: 'd', id2: 'a', c: 0, numLinks: 1 });
  edges.forEach((one) => {
    assert.ok(items[one.id1].level > items[one.id2].level,
      `${one.id1} -> ${one.id2} runs downwards to upwards, matching the original`);
  });
  // Whereas declared a -> d, every link runs the other way. Both directions have to be checked or the
  // orientation logic is unproven.
  const other = byId(item('a', { level: 0 }), item('d', { level: 3 }));
  const forward = inserterFor(other);
  forward.inserter.insertChain(other.d, other.a, { id: 'o', id1: 'a', id2: 'd', c: 0, numLinks: 1 });
  forward.edges.forEach((one) => {
    assert.ok(other[one.id1].level < other[one.id2].level);
  });
}
{
  // The shortest chain worth building: a two-level span needs exactly one dummy and two links.
  const items = byId(item('a', { level: 0 }), item('c', { level: 2 }));
  const { edges, inserter } = inserterFor(items);
  inserter.insertChain(items.c, items.a, { id: 'o', id1: 'a', id2: 'c', c: 0, numLinks: 1 });
  assert.strictEqual(Object.values(items).filter(one => one.duType).length, 1);
  assert.strictEqual(edges.length, 2);
}
{
  // `insertEdge` only stamps a level when BOTH ends have one, and the DEEPER end wins -- that convention
  // is what lets a later pass sort edges by the level they arrive at.
  const { inserter } = inserterFor({});
  assert.deepStrictEqual(inserter.insertEdge({ id: 'x' }, { id: 'y' }, 0),
    { id: '_dummyx-y', id1: 'x', id2: 'y', c: 0, numLinks: 0 });
  assert.strictEqual(inserter.insertEdge({ id: 'x', level: 1 }, { id: 'y', level: 5 }, 0, 3).level, 5);
  assert.strictEqual(inserter.insertEdge({ id: 'y', level: 5 }, { id: 'x', level: 1 }, 0).level, 5,
    'the deeper end regardless of declaration order');
  // A level of 0 still counts as having one -- `in` rather than truthiness.
  assert.strictEqual(inserter.insertEdge({ id: 'a', level: 0 }, { id: 'b', level: 0 }, 0).level, 0);
}
{
  // A same-level edge in the middle of the graph becomes TWO parallel two-hop detours, one above and one
  // below. Both are kept, which is documented and deliberate rather than an oversight.
  const items = byId(item('m', { level: 1 }), item('n', { level: 1 }));
  const { edges, inserter } = inserterFor(items, 4);
  inserter.insertInternalLink(items.m, items.n, { id: 'i', c: 0, numLinks: 1 });

  const dummies = Object.values(items).filter(one => one.duType !== undefined);
  assert.strictEqual(dummies.length, 2);
  assert.deepStrictEqual(dummies.map(one => one.duType), ['intra', 'intra']);
  // One a level up, one a level down. The downward one is built by the upward helper and then shifted two
  // levels, which is why it is created and adjusted rather than positioned directly.
  assert.deepStrictEqual(dummies.map(one => one.level).sort(), [0, 2]);
  assert.strictEqual(edges.length, 4, 'two hops each');
  // Every detour runs m -> dummy -> n, so the original endpoints are still connected.
  dummies.forEach((dummy) => {
    assert.ok(edges.some(one => one.id1 === 'm' && one.id2 === dummy.id));
    assert.ok(edges.some(one => one.id1 === dummy.id && one.id2 === 'n'));
  });
}
{
  // No room above level 0, so only the downward detour is built. Note it lands at level 1: created one
  // level up (at -1) and then shifted two.
  const top = byId(item('m', { level: 0 }), item('n', { level: 0 }));
  const first = inserterFor(top, 4);
  first.inserter.insertInternalLink(top.m, top.n, { id: 'i', c: 0, numLinks: 1 });
  const topDummies = Object.values(top).filter(one => one.duType !== undefined);
  assert.strictEqual(topDummies.length, 1);
  assert.strictEqual(topDummies[0].level, 1);
  assert.strictEqual(first.edges.length, 2);

  // And nothing below `maxLevelNum - 1`, so only the upward detour is built.
  const bottom = byId(item('m', { level: 3 }), item('n', { level: 3 }));
  const second = inserterFor(bottom, 4);
  second.inserter.insertInternalLink(bottom.m, bottom.n, { id: 'i', c: 0, numLinks: 1 });
  const bottomDummies = Object.values(bottom).filter(one => one.duType !== undefined);
  assert.strictEqual(bottomDummies.length, 1);
  assert.strictEqual(bottomDummies[0].level, 2);
  assert.strictEqual(second.edges.length, 2);
}
{
  // The sequence counter distinguishes dummies created for the same original node, so two chains from one
  // node cannot collide on an id.
  const items = byId(item('a', { level: 0 }), item('d', { level: 3 }), item('e', { level: 3 }));
  const { inserter } = inserterFor(items);
  inserter.insertChain(items.d, items.a, { id: 'o1', id1: 'a', id2: 'd', c: 0, numLinks: 1 });
  inserter.insertChain(items.e, items.a, { id: 'o2', id1: 'a', id2: 'e', c: 0, numLinks: 1 });
  const ids = Object.values(items).filter(one => one.duType).map(one => one.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'all distinct');
  assert.strictEqual(ids.length, 4);
}

{
  // THE DUMMY'S OWN FIELDS, in full. Every other assertion in this block reads `level`, `origId` and
  // `duType` and nothing else, so the rest of the record -- the radius, both extent pairs, the component,
  // the label class, the pinned flag -- was entirely unasserted. The source node is deliberately given
  // extents of 3/7 and a radius nowhere near the default, so "the dummy carries the DEFAULT radius and
  // matching extents" is distinguishable from "the dummy copies its origin"; the shared `item()` fixture
  // uses 10 for its extents, which is also the default and therefore tells the two apart not at all.
  const items = byId(
    item('a', { level: 0 }),
    item('d', {
      level: 2,
      c: '0',
      lc: 42,
      r: 99,
      extentsAlongLevel: { before: 3, after: 7 },
      extentsBetweenLevels: { before: 4, after: 6 },
    }),
  );
  const { inserter } = inserterFor(items);
  inserter.insertChain(items.d, items.a, { id: 'o', id1: 'a', id2: 'd', c: 0, numLinks: 1 });

  const dummy = Object.values(items).find(one => one.duType !== undefined);
  assert.deepStrictEqual(dummy, {
    id: '_dummyd-0',
    level: 1,
    origId: 'd',
    x: 0,
    y: 0,
    c: '0',
    r: 10,
    fixed: false,
    col: undefined,
    lc: 42,
    duType: 'chain',
    extentsAlongLevel: { before: 10, after: 10 },
    extentsBetweenLevels: { before: 10, after: 10 },
  });
  // `fixed: false` matters on its own: a pinned node is exempted from the spacing passes, and a dummy that
  // could not be moved would make the chain unstraightenable. `lc` is carried across because the label
  // class decides which spacing table applies.
  assert.strictEqual(dummy.fixed, false);
  assert.notStrictEqual(dummy.extentsAlongLevel, items.d.extentsAlongLevel, 'a fresh pair, not shared');
}
{
  // The level is stamped only when BOTH ends have one. With exactly one end levelled the `&&` is the only
  // thing standing between the caller and `Math.max(2, undefined)`, which is NaN -- and a NaN level sorts
  // and compares as nothing at all downstream. The existing fixture gives NEITHER end a level, where an
  // `||`, a one-sided test and the real `&&` all agree.
  const { inserter } = inserterFor({});
  const fromOnly = inserter.insertEdge({ id: 'x', level: 2 }, { id: 'y' }, 0);
  assert.ok(!('level' in fromOnly), 'a half-levelled edge gets no level rather than a NaN one');
  const toOnly = inserter.insertEdge({ id: 'p' }, { id: 'q', level: 2 }, 0);
  assert.ok(!('level' in toOnly), 'and the same whichever end is the levelled one');
}
{
  // The component an edge is filed under comes from the EDGE, not from the nodes it joins. Every other
  // fixture here has the edge and both nodes in the same component, which cannot tell the two apart. The
  // dummy still goes in the node's component -- `createDummy` reads `from.c` -- so the two really are
  // separate decisions and both are asserted.
  const items = byId(item('a', { level: 0, c: 'nodes' }), item('d', { level: 2, c: 'nodes' }));
  const edges = [];
  const components = { nodes: { vertices: {}, edges: [] }, links: { vertices: {}, edges: [] } };
  const inserter = createDummyInserter(items, edges, components, {}, 4);
  inserter.insertChain(items.d, items.a, { id: 'o', id1: 'a', id2: 'd', c: 'links', numLinks: 5 });

  edges.forEach(one => assert.strictEqual(one.c, 'links'));
  assert.strictEqual(components.links.edges.length, 2, 'the links go in the edge\'s component');
  assert.strictEqual(components.nodes.edges.length, 0);
  assert.strictEqual(Object.keys(components.nodes.vertices).length, 1,
    'while the dummy goes in the node\'s component');
  assert.strictEqual(Object.keys(components.links.vertices).length, 0);
}
{
  // The same split for a same-level detour, plus the bundle weight on each of the four synthetic links.
  // The existing internal-link fixture passes `numLinks: 1` and then never reads it back, so an off-by-one
  // there was invisible -- and 1 is a bad witness anyway, being both the default-ish value and its own
  // successor's neighbour. 5 is not.
  const items = byId(item('m', { level: 1, c: 'nodes' }), item('n', { level: 1, c: 'nodes' }));
  const edges = [];
  const components = { nodes: { vertices: {}, edges: [] }, links: { vertices: {}, edges: [] } };
  const inserter = createDummyInserter(items, edges, components, {}, 4);
  inserter.insertInternalLink(items.m, items.n, { id: 'i', c: 'links', numLinks: 5 });

  assert.strictEqual(edges.length, 4);
  edges.forEach((one) => {
    assert.strictEqual(one.numLinks, 5, 'the bundle weight survives the detour');
    assert.strictEqual(one.c, 'links');
  });
  assert.strictEqual(components.links.edges.length, 4);
  assert.strictEqual(components.nodes.edges.length, 0);
}
{
  // PINNED AS FOUND. `insertChain` stops when the new dummy lands exactly one level above the shallower
  // end, tested with `===`. Called with the two ends on the SAME level -- which `insertDummiesForEdges`
  // never does, it routes those through `insertInternalLink` -- the dummy starts one level above the
  // shallower node and every recursion takes it further up, so the equality is never reached and the
  // recursion runs until the stack gives out. A `<=` there would quietly close the chain instead, so this
  // is the assertion that pins the exact test rather than merely a sufficient one.
  const items = byId(item('u', { level: 1 }), item('v', { level: 1 }));
  const { inserter } = inserterFor(items);
  assert.throws(
    () => inserter.insertChain(items.u, items.v, { id: 'o', id1: 'v', id2: 'u', c: 0, numLinks: 1 }),
    RangeError,
  );
}

// --- dummyInsertion -------------------------------------------------------------------------------
{
  const items = byId(
    item('a', { level: 0 }), item('b', { level: 1 }), item('d', { level: 3 }),
    item('s1', { level: 2 }), item('s2', { level: 2 }), item('unlevelled', { level: NaN }),
  );
  const edges = [
    { id: 'ab', id1: 'a', id2: 'b', c: 0, numLinks: 1 },
    { id: 'ad', id1: 'a', id2: 'd', c: 0, numLinks: 1 },
    { id: 'ss', id1: 's1', id2: 's2', c: 0, numLinks: 1 },
    { id: 'nope', id1: 'unlevelled', id2: 'b', c: 0, numLinks: 1 },
  ];
  const components = { 0: { vertices: {}, edges: [] } };
  const internalLinks = [];
  insertDummiesForEdges(items, edges, components, 'sequential', internalLinks, {}, false, null,
    { maxLevelNum: 4, topByComponent: {} });

  // Every levelled edge is stamped with the DEEPER of its two ends.
  assert.strictEqual(edges[0].level, 1);
  assert.strictEqual(edges[1].level, 3);
  assert.strictEqual(edges[2].level, 2);
  // An edge whose end was never levelled is skipped entirely -- no level, no dummies. Positioning it
  // relative to anything would be a guess.
  assert.strictEqual(edges[3].level, undefined);

  // Span 1 needs nothing; span 3 gets a chain; span 0 gets detours AND is recorded for the router.
  assert.deepStrictEqual(internalLinks.map(one => one.id), ['ss']);
  const chainDummies = Object.values(items).filter(one => one.duType === 'chain');
  const intraDummies = Object.values(items).filter(one => one.duType === 'intra');
  assert.strictEqual(chainDummies.length, 2, 'the 3-level span');
  assert.strictEqual(intraDummies.length, 2, 'the same-level edge, routed both ways round');
  // The original edges are NOT removed, only added to -- consistent with how twin merging keeps its
  // originals too.
  assert.ok(edges.slice(0, 4).every(one => edges.includes(one)));
  assert.strictEqual(edges.length, 4 + 3 + 4);
  // The loop's bound is captured before any insertion, so the synthetic edges are not themselves
  // reprocessed -- otherwise chains would be built on chains without end.
  assert.ok(edges.slice(4).every(one => one.level !== undefined));
  // And the reason re-examining them would be harmless anyway: EVERY edge the inserter appends spans
  // exactly one level, so it takes neither the `span > 1` arm nor the `span === 0` arm. This is the
  // invariant the captured bound is protecting, stated rather than assumed.
  edges.slice(4).forEach((one) => {
    assert.strictEqual(Math.abs(items[one.id1].level - items[one.id2].level), 1,
      `${one.id} spans exactly one level`);
  });
}
{
  // An UPWARD edge with a span of more than one: id1 is the DEEPER end. Every other fixture here points
  // downwards, which leaves the `toLevel < fromLevel` arm -- and therefore the deeper/shallower
  // assignment it makes, and the signed-vs-absolute span -- completely untested. Without this the chain
  // is built from `undefined`.
  const items = byId(item('deep', { level: 3 }), item('shallow', { level: 1 }));
  const edges = [{ id: 'up', id1: 'deep', id2: 'shallow', c: 0, numLinks: 1 }];
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [], {},
    false, null, { maxLevelNum: 4, topByComponent: {} });

  assert.strictEqual(edges[0].level, 3, 'the deeper end, whichever way the edge was declared');
  // Span 2, so exactly one intervening dummy, and it sits on the one level between them.
  const dummies = Object.values(items).filter(one => one.duType !== undefined);
  assert.deepStrictEqual(dummies.map(one => one.level), [2]);
  // The chain runs deep -> dummy -> shallow. The ids record which end each link was built from, so an
  // inserter called with the two ends swapped is visible here and not in the level list alone.
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]), [
    ['deep', 'shallow'], ['deep', '_dummydeep-0'], ['_dummydeep-0', 'shallow'],
  ]);
}
{
  // Span EXACTLY 2 is the boundary of `span > 1`: one dummy, not none. Above, span 1 and span 3 are
  // covered, which cannot tell `> 1` from `> 2`.
  const items = byId(item('a', { level: 0 }), item('c', { level: 2 }));
  const edges = [{ id: 'ac', id1: 'a', id2: 'c', c: 0, numLinks: 1 }];
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [], {},
    false, null, { maxLevelNum: 4, topByComponent: {} });
  assert.strictEqual(Object.values(items).filter(one => one.duType).length, 1,
    'a two-level span still needs its one intervening dummy');
  assert.strictEqual(edges.length, 3);
}
{
  // The same-level detour is not symmetric: the two dummies go one level ABOVE and one BELOW, and both
  // are named after `from`. Counting them cannot tell that from a pair built around `to` instead, so the
  // ids and levels are asserted.
  const items = byId(item('s1', { level: 2 }), item('s2', { level: 2 }));
  const edges = [{ id: 'ss', id1: 's1', id2: 's2', c: 0, numLinks: 1 }];
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [], {},
    false, null, { maxLevelNum: 4, topByComponent: {} });
  const intra = Object.values(items).filter(one => one.duType === 'intra');
  assert.deepStrictEqual(intra.map(one => one.id), ['_dummys1-0', '_dummys1-1'],
    'both detour nodes are named after the first end');
  assert.deepStrictEqual(intra.map(one => one.level), [1, 3], 'one above, one below');
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]), [
    ['s1', 's2'],
    ['s1', '_dummys1-0'], ['_dummys1-0', 's2'],
    ['s1', '_dummys1-1'], ['_dummys1-1', 's2'],
  ]);
}
{
  // The reconnect pass driven through `insertDummiesForEdges`, which is the only way `hasParent` is
  // observable at all: the map is filled in by the edge loop AND by the dummy inserter, and then read
  // here to decide who is an orphan. No fixture above runs with `reconnect` true, so both writers were
  // untested -- a detached map would make every chain dummy look parentless.
  //
  // r(0) -> deep(3) is a three-level span, so two chain dummies are created at levels 1 and 2 and both
  // are anchored by the chain itself. `mid`(1) and `orph`(2) have no edges at all, so both are orphans.
  const items = byId(
    item('r', { level: 0 }), item('mid', { level: 1 }), item('deep', { level: 3 }),
    item('orph', { level: 2 }),
  );
  const edges = [{ id: 'rd', id1: 'r', id2: 'deep', c: 0, numLinks: 1 }];
  const asked = [];
  const model = {
    shortestPaths: (from, to) => {
      asked.push(`${from}->${to}`);
      return { distance: 2, one: [from, 'mid', 'r'] };
    },
  };
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [], {},
    true, model, { maxLevelNum: 4, topByComponent: { 0: ['r'] } });

  // Exactly two nodes were treated as orphans. `deep` was anchored by the edge loop; the two chain
  // dummies were anchored by the inserter; `r` is at level 0 and is never even looked up.
  assert.deepStrictEqual(asked, ['mid->r', 'orph->r']);
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]), [
    ['r', 'deep'],
    ['_dummydeep-0', 'deep'], ['_dummydeep-1', '_dummydeep-0'], ['r', '_dummydeep-1'],
    ['mid', 'r'], ['orph', 'mid'],
  ]);
  // `mid` reaches all the way to the root because nothing shallower lies between; `orph` stops at `mid`.
  assert.strictEqual(edges[5].level, 2);
}
{
  // WHICH end of an edge gets marked as anchored, for the two cases the downward test does not cover.
  // Only the reconnect pass can see `hasParent` at all, and it is the difference between a node being
  // left to float and being given a synthetic parent.
  //
  //   r(0) -> p(1)      a plain downward edge: `p` is anchored.
  //   p(1)  - q(1)      SAME LEVEL: neither end is anchored, because neither is above the other. If the
  //                     downward test were `<=`, `q` would be marked and would never be rescued.
  //   deep(2) -> p(1)   UPWARD as declared: the DEEPER end (`deep`) is the one with a parent above it,
  //                     not the shallower end it points at.
  //
  // So `q` is the only orphan: `r` is at level 0, `p` is anchored by the first edge, `deep` by the third.
  const items = byId(
    item('r', { level: 0 }), item('p', { level: 1 }), item('q', { level: 1 }), item('deep', { level: 2 }),
  );
  const edges = [
    { id: 'rp', id1: 'r', id2: 'p', c: 0, numLinks: 1 },
    { id: 'pq', id1: 'p', id2: 'q', c: 0, numLinks: 1 },
    { id: 'dp', id1: 'deep', id2: 'p', c: 0, numLinks: 1 },
  ];
  const asked = [];
  const model = {
    shortestPaths: (from, to) => { asked.push(`${from}->${to}`); return { distance: 2, one: [from, 'p', 'r'] }; },
  };
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [], {},
    true, model, { maxLevelNum: 4, topByComponent: { 0: ['r'] } });

  assert.deepStrictEqual(asked, ['q->r'], 'exactly one orphan, and it is the same-level end');
  assert.deepStrictEqual(edges[edges.length - 1].id, '_dummyq-r');
  assert.strictEqual(edges.length, 8, 'three originals, four detour links, one rescue');
}
{
  // A rescue spanning exactly TWO levels: the synthetic edge alone would skip a level, so one dummy is
  // still needed. Span 1 and span 3 are covered above, which cannot tell `> 1` from `> 2`.
  const items = byId(item('r', { level: 0 }), item('o', { level: 2 }));
  const { edges, inserter } = inserterFor(items);
  reconnectOrphans(items, { shortestPaths: () => ({ distance: 2, one: ['o', 'r'] }) },
    inserter, {}, { 0: ['r'] });
  assert.deepStrictEqual(Object.values(items).filter(one => one.duType).map(one => one.level), [1],
    'the one intervening level gets its dummy');
  assert.strictEqual(edges.length, 3, 'the direct edge plus the two chain links');
}
{
  // NEAREST root, and the search is a running minimum over every root -- so the second root has to be
  // able to win. A single-root fixture cannot see a comparison at all, and one where the first root is
  // already nearest cannot see whether the minimum is tracked or the index is.
  const items = byId(
    item('r1', { level: 0 }), item('r2', { level: 0 }),
    item('n1', { level: 1 }), item('n2', { level: 1 }), item('o', { level: 2 }),
  );
  const { edges, inserter } = inserterFor(items);
  const asked = [];
  const model = {
    shortestPaths: (from, to) => {
      asked.push(`${from}->${to}`);
      return to === 'r1'
        ? { distance: 5, one: [from, 'n1', 'r1'] }
        : { distance: 3, one: [from, 'n2', 'r2'] };
    },
  };
  reconnectOrphans(items, model, inserter, {}, { 0: ['r1', 'r2'] });

  // Called as (orphan, root), in that order and for every root. The argument order is load-bearing: a
  // swapped call would ask for the path from the root instead.
  assert.deepStrictEqual(asked, ['n1->r1', 'n1->r2', 'n2->r1', 'n2->r2', 'o->r1', 'o->r2']);
  // Every orphan attached along the r2 path, because r2 is nearer -- so the minimum really was tracked.
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]),
    [['n1', 'r2'], ['n2', 'r2'], ['o', 'n2']]);
}
{
  // A TIE between two roots keeps the FIRST, because the test is strictly `<`. Equal distances are the
  // boundary that decides it, and no fixture with distinct distances sits on it.
  const items = byId(
    item('r1', { level: 0 }), item('r2', { level: 0 }),
    item('n1', { level: 1 }), item('n2', { level: 1 }), item('o', { level: 2 }),
  );
  const { edges, inserter } = inserterFor(items);
  const model = {
    shortestPaths: (from, to) => (to === 'r1'
      ? { distance: 4, one: [from, 'n1', 'r1'] }
      : { distance: 4, one: [from, 'n2', 'r2'] }),
  };
  reconnectOrphans(items, model, inserter, {}, { 0: ['r1', 'r2'] });
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]),
    [['n1', 'r1'], ['n2', 'r1'], ['o', 'n1']], 'the first root of an equal pair wins');
}
{
  // A level-0 node is skipped before the model is consulted, and a level-1 orphan is not. Asserting the
  // CALL LIST rather than the edge list is what makes the first half observable: a root that is
  // processed anyway finds no shallower candidate and so adds no edge, which an edge-count assertion
  // could not tell from never having looked.
  const items = byId(item('r', { level: 0 }), item('lone', { level: 0 }), item('m', { level: 1 }));
  const { edges, inserter } = inserterFor(items);
  const asked = [];
  const model = {
    shortestPaths: (from, to) => { asked.push(`${from}->${to}`); return { distance: 1, one: [from, 'r'] }; },
  };
  reconnectOrphans(items, model, inserter, {}, { 0: ['r'] });
  assert.deepStrictEqual(asked, ['m->r'], 'neither level-0 node was looked up');
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2, one.level]), [['m', 'r', 1]]);
}
{
  // The path may run through an id the layout is not placing -- the model and the item map are separate
  // structures. `ghost` is on the shortest path but absent from `itemsById`, and the existence half of
  // the candidate guard is what keeps that from throwing. The walk then continues to `m`.
  const items = byId(item('r', { level: 0 }), item('m', { level: 1 }), item('o', { level: 2 }));
  const { edges, inserter } = inserterFor(items);
  const model = { shortestPaths: () => ({ distance: 3, one: ['o', 'ghost', 'm', 'r'] }) };
  reconnectOrphans(items, model, inserter, {}, { 0: ['r'] });
  assert.deepStrictEqual(edges.map(one => [one.id1, one.id2]), [['m', 'r'], ['o', 'm']],
    'the unknown id is stepped over, not dereferenced');
}
{
  // Without `sequential` mode a same-level edge is left alone: no detour, nothing recorded.
  const items = byId(item('s1', { level: 2 }), item('s2', { level: 2 }));
  const edges = [{ id: 'ss', id1: 's1', id2: 's2', c: 0, numLinks: 1 }];
  const internalLinks = [];
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'other', internalLinks,
    {}, false, null, { maxLevelNum: 4, topByComponent: {} });
  assert.deepStrictEqual(internalLinks, []);
  assert.strictEqual(edges.length, 1);
  assert.strictEqual(edges[0].level, 2, 'but it is still levelled');
}
{
  // An excluded endpoint skips the edge outright, including the level stamp.
  const items = byId(item('a', { level: 0 }), item('d', { level: 3 }));
  const edges = [{ id: 'ad', id1: 'a', id2: 'd', c: 0, numLinks: 1 }];
  insertDummiesForEdges(items, edges, { 0: { vertices: {}, edges: [] } }, 'sequential', [],
    { d: true }, false, null, { maxLevelNum: 4, topByComponent: {} });
  assert.strictEqual(edges.length, 1, 'no chain');
  assert.strictEqual(edges[0].level, undefined);
}
{
  // Degenerate: no edges at all is a no-op rather than an error.
  const edges = [];
  assert.doesNotThrow(() => insertDummiesForEdges({}, edges, {}, 'sequential', [], {}, false, null,
    { maxLevelNum: 0, topByComponent: {} }));
  assert.deepStrictEqual(edges, []);
}
{
  // An orphan is a node with edges but none arriving from ABOVE, so the ordering phase has no parent to
  // place it against. The fix attaches it to the FIRST node on the shortest path to a root that is
  // genuinely shallower -- locally, rather than reaching all the way up.
  const items = byId(item('r', { level: 0 }), item('m', { level: 1 }), item('o', { level: 2 }));
  const { edges, inserter } = inserterFor(items);
  const model = { shortestPaths: () => ({ distance: 2, one: ['o', 'm', 'r'] }) };
  reconnectOrphans(items, model, inserter, { m: true }, { 0: ['r'] });

  assert.strictEqual(edges.length, 1);
  assert.strictEqual(edges[0].id1, 'o');
  assert.strictEqual(edges[0].id2, 'm', 'the nearest shallower node, not the root');
  assert.strictEqual(edges[0].level, 2);
  // Level-0 nodes and already-anchored nodes are skipped, or every root would get a parent of its own.
  assert.strictEqual(Object.values(items).filter(one => one.duType).length, 0, 'span 1, so no chain');
}
{
  // Reaching several levels up needs the intermediate dummies too, otherwise the synthetic edge would
  // itself violate the adjacent-levels invariant the rest of the pipeline assumes.
  const items = byId(item('r', { level: 0 }), item('o', { level: 3 }));
  const { edges, inserter } = inserterFor(items, 5);
  reconnectOrphans(items, { shortestPaths: () => ({ distance: 3, one: ['o', 'r'] }) },
    inserter, {}, { 0: ['r'] });
  assert.deepStrictEqual(Object.values(items).filter(one => one.duType).map(one => one.level).sort(),
    [1, 2]);
  assert.strictEqual(edges.length, 4, 'the direct edge plus the three chain links');
}
{
  // FRAGILITY PINNED (as documented, not corrected). A component with no reachable root leaves the
  // best-path variable unassigned, so `bestPath.one` throws. A component without a level-0 node should
  // not arise, since layering always produces one -- but nothing here checks.
  const items = byId(item('o', { level: 2 }));
  const { inserter } = inserterFor(items);
  assert.throws(
    () => reconnectOrphans(items, { shortestPaths: () => ({ distance: Infinity, one: [] }) },
      inserter, {}, { 0: [] }),
    TypeError,
  );
}

// --- twinMerging ----------------------------------------------------------------------------------
/** The only seam `createGroupNode` needs: a bounding box per member. */
const boxSizes = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };

{
  // Two nodes on one level with exactly the same single neighbour are interchangeable, so they collapse
  // into one pseudo-node. That is the whole claim: any ordering of them gives the same crossings, so
  // leaving them separate would waste the heuristic's effort on a choice that cannot matter.
  const items = byId(
    item('p', { level: 0 }),
    item('t1', { level: 1, x: 0 }),
    item('t2', { level: 1, x: 20 }),
  );
  const edges = [
    { id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 2, arrowSize: 3 },
    { id: 'e2', id1: 'p', id2: 't2', c: 0, numLinks: 5, arrowSize: 7 },
  ];
  const groupIdByMember = mergeTwins(items, edges, boxSizes, 'x', false, 4);

  assert.strictEqual(groupIdByMember.t1, groupIdByMember.t2, 'both twins joined one group');
  const groupId = groupIdByMember.t1;
  const group = items[groupId];
  assert.deepStrictEqual(group.group.ids, ['t1', 't2']);
  assert.strictEqual(group.group.positions.length, 2, 'one offset per member, for expanding afterwards');
  // THE REPAIRED INHERITANCE: hierarchy attributes come from the FIRST MEMBER, not from a stray `arrange`
  // lookup. `level` is the observable consequence -- a group on the wrong level is placed in the wrong row.
  assert.strictEqual(group.level, 1);
  assert.strictEqual(group.c, items.t1.c);
  assert.strictEqual(group.col, undefined);
  // Position is the MEAN of the members', so collapsing does not move the group as a whole.
  assert.strictEqual(group.x, 10);
  // `padding` and `allowSquare` are FORWARDED to the group arranger, and the member offsets are where that
  // shows. With padding 4 the two 10-wide boxes sit at -7 and +7; drop the padding, or swap the two
  // arguments so `padding` arrives as `false`, and they close up to -5 and +5. `assert.ok(r > 0)` alone
  // could not tell those apart.
  assert.deepStrictEqual(group.group.positions, [-7, 7], 'padding 4 spaces the members apart');
  assert.deepStrictEqual(group.extentsAlongLevel, { before: 12, after: 12 });
  assert.strictEqual(group.r, 13, 'the diagonal of the two widest extents');
  // Link counts accumulate into the pseudo-node.
  assert.strictEqual(group.lc, 2);

  // The two edges collapse into ONE, carrying the summed link count and the largest arrow size -- the
  // group edge has to be drawn thick enough for everything it now stands for.
  assert.strictEqual(edges.length, 3, 'the originals are kept, one merged edge appended');
  const merged = edges[2];
  assert.strictEqual(merged.numLinks, 7, '2 + 5');
  assert.strictEqual(merged.arrowSize, 7, 'the maximum, not the sum');
  // The ENDS keep their sides: `id1` is whatever the original `id1` re-pointed to, `id2` likewise. A sorted
  // comparison here would accept the pair swapped, and `id1`/`id2` are read as tail/head downstream.
  // The merged edge's own id IS the composite key, both ends in sorted order -- not one end's id. Later
  // passes index edges by id, so two group edges sharing an id would overwrite each other.
  assert.strictEqual(merged.id, `${groupId}\u2704p`, 'the group id sorts before "p"');
  assert.strictEqual(merged.id1, 'p');
  assert.strictEqual(merged.id2, groupId);
  assert.strictEqual(merged.c, 0);
}
{
  // A node with a SAME-LEVEL neighbour is never bundled: an along-level edge is what the detour machinery
  // handles, and hiding it inside a group would leave it unroutable.
  const items = byId(
    item('p', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const edges = [
    { id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'p', id2: 't2', c: 0, numLinks: 1 },
    { id: 'e3', id1: 't1', id2: 't2', c: 0, numLinks: 1 },
  ];
  assert.deepStrictEqual(mergeTwins(items, edges, boxSizes, 'x', false, 4), {});
  assert.strictEqual(edges.length, 3, 'nothing appended');
}
{
  // The same-level guard again, but with the fixture symmetry removed. In the block above the along-level
  // edge is BETWEEN the two candidates, so it also makes their neighbour sets differ -- they would be left
  // alone even with no guard at all. Here the along-level neighbour is a THIRD node `a` shared by both, so
  // the twins keep identical neighbour sets and only the guard stops them bundling.
  //
  // `a` is also named so it sorts FIRST in the neighbour list: the guard is `indexOf(level) >= 0`, and with
  // the same-level neighbour at index 0 a `> 0` boundary would miss it. Both mutants -- dropping the guard
  // and tightening it to `> 0` -- bundle this fixture, so the empty result is load-bearing twice over.
  const items = byId(
    item('z', { level: 0 }),
    item('a', { level: 1 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const sameLevelEdges = [
    { id: 'e1', id1: 'z', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'z', id2: 't2', c: 0, numLinks: 1 },
    { id: 'e3', id1: 'a', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e4', id1: 'a', id2: 't2', c: 0, numLinks: 1 },
  ];
  assert.deepStrictEqual(mergeTwins(items, sameLevelEdges, boxSizes, 'x', false, 4), {});
  assert.strictEqual(sameLevelEdges.length, 4, 'no merged edge appended either');

  // CONTROL. The same fixture with `a` moved up a level -- so nothing is along-level any more -- DOES
  // bundle. Without this the empty result above could just as well mean the twins were never candidates.
  const lifted = byId(
    item('z', { level: 0 }),
    item('a', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const liftedMap = mergeTwins(lifted, sameLevelEdges.map(e => ({ ...e })), boxSizes, 'x', false, 4);
  assert.strictEqual(liftedMap.t1, liftedMap.t2);
  assert.ok(liftedMap.t1, 'the twins really are bundleable once the along-level edge is gone');
}
{
  // Different neighbour sets are not twins, however alike they otherwise look.
  const items = byId(
    item('p1', { level: 0 }), item('p2', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const edges = [
    { id: 'e1', id1: 'p1', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'p2', id2: 't2', c: 0, numLinks: 1 },
  ];
  assert.deepStrictEqual(mergeTwins(items, edges, boxSizes, 'x', false, 4), {});
}
{
  // Different LEVELS or different pinned COLUMNS are not twins either -- both are part of the composite
  // key, so either difference keeps them apart.
  const byLevel = byId(item('p', { level: 0 }), item('t1', { level: 1 }), item('t2', { level: 2 }));
  assert.deepStrictEqual(mergeTwins(byLevel, [
    { id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'p', id2: 't2', c: 0, numLinks: 1 },
  ], boxSizes, 'x', false, 4), {});

  const byCol = byId(
    item('p', { level: 0 }),
    item('t1', { level: 1, col: 0 }), item('t2', { level: 1, col: 1 }),
  );
  assert.deepStrictEqual(mergeTwins(byCol, [
    { id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'p', id2: 't2', c: 0, numLinks: 1 },
  ], boxSizes, 'x', false, 4), {});
}
{
  // Neighbour order does not matter: the key is built from a SORTED list, so two nodes discovered in
  // different orders still produce the same key.
  const items = byId(
    item('p1', { level: 0 }), item('p2', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const edges = [
    { id: 'a', id1: 'p1', id2: 't1', c: 0, numLinks: 1 },
    { id: 'b', id1: 'p2', id2: 't1', c: 0, numLinks: 1 },
    // t2's neighbours arrive in the opposite order.
    { id: 'c', id1: 'p2', id2: 't2', c: 0, numLinks: 1 },
    { id: 'd', id1: 'p1', id2: 't2', c: 0, numLinks: 1 },
  ];
  const map = mergeTwins(items, edges, boxSizes, 'x', false, 4);
  assert.strictEqual(map.t1, map.t2, 'grouped despite the discovery order');
  // The parents are twins of each other too, by the same rule, so BOTH levels collapse.
  assert.strictEqual(map.p1, map.p2);
  assert.notStrictEqual(map.p1, map.t1, 'but into different groups, being on different levels');
  // All four edges then collapse onto ONE, since both ends re-point to the same pair -- and the key is
  // sorted, so an edge and its reverse land in the same slot rather than making two.
  assert.strictEqual(edges.length, 4 + 1);
  assert.strictEqual(edges[4].numLinks, 4, 'the merged edge stands for all four');
}
{
  // The merged-edge key is SORTED, so an edge and its reverse land in the same slot. The block above cannot
  // show that: all four of its edges are declared parent-first, so from/to come out in the same order every
  // time and an unsorted key would merge them just as well. Here `d` is declared CHILD-FIRST, which is the
  // only arrangement that separates the two.
  const items = byId(
    item('p1', { level: 0 }), item('p2', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const edges = [
    { id: 'a', id1: 'p1', id2: 't1', c: 0, numLinks: 1, arrowSize: 9 },
    { id: 'b', id1: 'p2', id2: 't1', c: 0, numLinks: 1, arrowSize: 2 },
    { id: 'c', id1: 'p1', id2: 't2', c: 0, numLinks: 1, arrowSize: 1 },
    { id: 'd', id1: 't2', id2: 'p2', c: 0, numLinks: 1, arrowSize: 4 },
  ];
  const map = mergeTwins(items, edges, boxSizes, 'x', false, 4);
  assert.strictEqual(map.t1, map.t2, 'still twins: adjacency is undirected');
  assert.strictEqual(map.p1, map.p2);
  assert.strictEqual(edges.length, 5, 'ONE merged edge, not one per declared direction');
  assert.strictEqual(edges[4].numLinks, 4, 'and it carries all four link counts, none stranded');
  // The largest arrow size is DECLARED FIRST here, so it can only survive if the first edge seeds the
  // merged entry with its own size rather than with zero. Elsewhere the maximum arrives last and a
  // zero seed is indistinguishable.
  assert.strictEqual(edges[4].arrowSize, 9, 'the max, carried from the first edge seen');
}
{
  // Only the GROUPED end is re-pointed; the other end is carried through untouched. Every other fixture
  // declares the grouped node as `id2`, so a re-point that read the wrong end for `to` would be invisible.
  // Here the twins are declared FIRST and the ungrouped node `z` second.
  const items = byId(
    item('z', { level: 0 }),
    item('t1', { level: 1 }), item('t2', { level: 1 }),
  );
  const edges = [
    { id: 'a', id1: 't1', id2: 'z', c: 0, numLinks: 1 },
    { id: 'b', id1: 't2', id2: 'z', c: 0, numLinks: 1 },
  ];
  const map = mergeTwins(items, edges, boxSizes, 'x', false, 4);
  assert.strictEqual(map.t1, map.t2);
  assert.strictEqual(edges.length, 3);
  assert.strictEqual(edges[2].id1, map.t1, 'the grouped end became the group');
  assert.strictEqual(edges[2].id2, 'z', 'and the ungrouped end is still z, not a copy of the other end');
}
{
  // `requireCrowdedLevel` suppresses bundling where the neighbours sit on sparsely populated levels: with
  // nothing to be confused with, bundling buys nothing and costs the members their identity. Here `p` is
  // alone on level 0, so its crowding is 1 and the twins are left as they are.
  const items = byId(item('p', { level: 0 }), item('t1', { level: 1 }), item('t2', { level: 1 }));
  const edges = [
    { id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 1 },
    { id: 'e2', id1: 'p', id2: 't2', c: 0, numLinks: 1 },
  ];
  assert.deepStrictEqual(mergeTwins(items, edges, boxSizes, 'x', false, 4, true), {});
  // Without the flag the same fixture DOES bundle, which is what proves the crowding gate fired.
  const loose = byId(item('p', { level: 0 }), item('t1', { level: 1 }), item('t2', { level: 1 }));
  assert.notDeepStrictEqual(mergeTwins(loose, [...edges], boxSizes, 'x', false, 4), {});
}
{
  // With a crowded neighbour level the flag lets bundling through, and members are ordered along the level
  // axis so the collapse does not visibly shuffle them.
  const items = byId(
    item('p1', { level: 0 }), item('p2', { level: 0 }),
    item('t1', { level: 1, x: 30 }), item('t2', { level: 1, x: 10 }),
  );
  const edges = [
    { id: 'a', id1: 'p1', id2: 't1', c: 0, numLinks: 1 },
    { id: 'b', id1: 'p2', id2: 't1', c: 0, numLinks: 1 },
    { id: 'c', id1: 'p1', id2: 't2', c: 0, numLinks: 1 },
    { id: 'd', id1: 'p2', id2: 't2', c: 0, numLinks: 1 },
  ];
  const map = mergeTwins(items, edges, boxSizes, 'x', false, 4, true);
  assert.strictEqual(map.t1, map.t2);
  assert.deepStrictEqual(items[map.t1].group.ids, ['t2', 't1'], 'ordered by x, so t2 comes first');
}
{
  // Degenerate: nothing to merge. A lone node has no twin, and an empty graph is a no-op.
  const items = byId(item('p', { level: 0 }), item('t1', { level: 1 }));
  const edges = [{ id: 'e1', id1: 'p', id2: 't1', c: 0, numLinks: 1 }];
  assert.deepStrictEqual(mergeTwins(items, edges, boxSizes, 'x', false, 4), {});
  assert.strictEqual(edges.length, 1);
  assert.deepStrictEqual(mergeTwins({}, [], boxSizes, 'x', false, 4), {});
}

// --- brandesKopf: the size split ------------------------------------------------------------------
{
  // A rightward pass measures from the opposite edge, so the extents swap. Without that, an asymmetric
  // node would bias every rightward pass the same way as the leftward ones and the four-pass median would
  // be pointless.
  const asymmetric = item('a', { extentsAlongLevel: { before: 2, after: 8 } });
  assert.strictEqual(sizeSplitFor(asymmetric, true), asymmetric.extentsAlongLevel,
    'leftward uses the extents as they are, by reference');
  assert.deepStrictEqual(sizeSplitFor(asymmetric, false), { before: 8, after: 2 });
  // Mirroring twice is the identity, which is what makes the two directions comparable.
  assert.deepStrictEqual(
    sizeSplitFor({ extentsAlongLevel: sizeSplitFor(asymmetric, false) }, false),
    asymmetric.extentsAlongLevel,
  );
  // A symmetric node is unaffected, so the mirror only shows up where it matters.
  const symmetric = item('s');
  assert.deepStrictEqual(sizeSplitFor(symmetric, false), { before: 10, after: 10 });
}

// --- brandesKopf: alignment -----------------------------------------------------------------------
{
  // Two children of one parent. The FIRST aligns with the parent; the second cannot, because the
  // `lastPos` guard rejects a candidate at or before the last successful alignment -- that guard is the
  // only thing preventing blocks from crossing.
  const items = byId(
    item('p', { level: 0, orderPos: 0, children: ['c0', 'c1'] }),
    item('c0', { level: 1, orderPos: 0, parents: ['p'] }),
    item('c1', { level: 1, orderPos: 1, parents: ['p'] }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['c0', 'c1'], edges: [] }];
  const { order, details } = alignOnePass(levels, items, true, true);

  assert.deepStrictEqual(order, ['p', 'c0', 'c1'], 'top-down, left-to-right');
  assert.strictEqual(details.c0.root, 'p', 'c0 joined the parent\'s block');
  assert.strictEqual(details.c1.root, 'c1', 'c1 is its own block');
  // `pos` is the index within the level, and `predecessor` is the node to its left on the same level --
  // reset at each level boundary, or a block would be separated from a node on another row.
  assert.strictEqual(details.c0.predecessor, undefined);
  assert.strictEqual(details.c1.predecessor, 'c0');
  assert.strictEqual(details.p.pos, 0);
  assert.strictEqual(details.c1.pos, 1);
}
{
  // Bottom-up aligns with CHILDREN instead, so the traversal order reverses and the block forms the other
  // way round. Running the sweep both ways is the whole reason four passes exist.
  const items = byId(
    item('p', { level: 0, orderPos: 0, children: ['c0'] }),
    item('c0', { level: 1, orderPos: 0, parents: ['p'] }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['c0'], edges: [] }];
  const upwards = alignOnePass(levels, items, true, false);
  assert.deepStrictEqual(upwards.order, ['c0', 'p'], 'deepest level first');
  assert.strictEqual(upwards.details.p.root, 'c0');
  // A rightward pass walks each level backwards.
  const wide = byId(
    item('a', { level: 0, orderPos: 0 }), item('b', { level: 0, orderPos: 1 }),
  );
  const rightward = alignOnePass([{ vertices: ['a', 'b'], edges: [] }], wide, false, true);
  assert.deepStrictEqual(rightward.order, ['b', 'a']);
  assert.strictEqual(rightward.details.a.predecessor, 'b', 'the neighbour on the other side');
}
{
  // Medians are computed over SLOTS, not neighbours: a grouped pseudo-node occupies one slot per member,
  // so a group of three has its middle slot at index 1. The `groupIdx` reaching `sizeSplit` is what pins
  // that -- it is the only observable trace of the slot arithmetic.
  const items = byId(
    item('g', { level: 0, orderPos: 0, group: { ids: ['x', 'y', 'w'], positions: [0, 0, 0] } }),
    item('t', { level: 1, orderPos: 0, parents: ['g'] }),
  );
  const stub = extra => ({
    id: extra, pos: 0, align: extra, root: extra, sink: extra, shiftData: [],
    sizeSplit: { before: 1, after: 1 },
  });
  const details = { g: stub('g'), t: { ...stub('t'), parents: ['g'], children: [] } };

  let captured;
  const sizeSplit = (id, groupIdx) => { captured = [id, groupIdx]; return { before: 2, after: 2 }; };
  const lastPos = alignToMedianNeighbour(details.t, 'parents', -1, details, true, items, sizeSplit);

  assert.strictEqual(lastPos, 0, 'aligned with the group at position 0');
  assert.deepStrictEqual(captured, ['g', 1], 'the middle of three slots');
  assert.strictEqual(details.t.root, 'g');
  assert.strictEqual(details.g.align, 't', 'the block is a cycle through both members');
  // DEVIATION PRESERVED: the supplied `sizeSplit` in the real caller ignores `groupIdx`, so a grouped
  // neighbour contributes the group's overall extents rather than the member's. The argument is genuinely
  // passed -- the intent was per-member -- but the function to consume it does not exist.
  assert.deepStrictEqual(details.g.sizeSplit, { before: 2, after: 2 });
}
{
  // A node with no neighbours on the chosen side aligns with nothing and `lastPos` is returned unchanged,
  // so the guard is not disturbed for the nodes that follow.
  const items = byId(item('lone', { level: 0, orderPos: 0 }));
  const details = {
    lone: {
      id: 'lone', pos: 0, align: 'lone', root: 'lone', sink: 'lone', shiftData: [],
      sizeSplit: { before: 1, after: 1 }, parents: [], children: [],
    },
  };
  assert.strictEqual(
    alignToMedianNeighbour(details.lone, 'parents', 3, details, true, items, () => ({})), 3,
  );
  assert.strictEqual(details.lone.root, 'lone');
}

/*
 * THE MEDIAN SLOT WALK. Everything above hands `alignToMedianNeighbour` one or two neighbours, at most one
 * of them grouped -- and with so few candidates the two `while` loops that walk to the median's owner never
 * take a step, so their tests, their step directions and even their starting index are all dead. So is the
 * arithmetic that turns a median SLOT back into an index within the chosen candidate's group.
 *
 * Each scene below is a target with several neighbours whose group sizes are all different, chosen so the
 * cumulative slot offsets straddle the median and the walk has somewhere to go.
 */

/**
 * A target `t` whose neighbours on `parents` have the given group sizes, at positions 0, 1, 2...
 * Records what `sizeSplit` was asked for, which is the only window onto the slot arithmetic.
 */
function medianScene(groupSizes) {
  const itemsById = { t: { id: 't' } };
  const detailsById = {};
  const ids = [];
  groupSizes.forEach((size, n) => {
    const id = `p${n}`;
    ids.push(id);
    itemsById[id] = size > 1
      ? { id, group: { ids: Array.from({ length: size }, (_, k) => `${id}m${k}`) } }
      : { id };
    detailsById[id] = {
      id, pos: n, align: id, root: `root_${id}`, sink: id, shiftData: [],
      sizeSplit: { before: 1, after: 1 },
    };
  });
  detailsById.t = {
    id: 't', pos: 0, align: 't', root: 't', sink: 't', shiftData: [],
    sizeSplit: { before: 1, after: 1 }, parents: ids, children: [],
  };
  const captured = [];
  return {
    itemsById,
    details: detailsById,
    ids,
    captured,
    sizeSplit: (id, groupIdx) => { captured.push([id, groupIdx]); return { before: 2, after: 2 }; },
  };
}

{
  // Five neighbours of sizes 3, 2, 1, 1, 1 -- so eight slots, starting at 0, 3, 5, 6, 7 -- swept RIGHTWARD.
  // Eight slots means two medians, 3 and 4, which fall in different candidates; the walk starts at index 2
  // and has to step back to reach the owner of slot 3. That backward step is what no earlier fixture makes,
  // and it is the only thing standing between this and aligning with the wrong neighbour entirely.
  const scene = medianScene([3, 2, 1, 1, 1]);
  const lastPos = alignToMedianNeighbour(
    scene.details.t, 'parents', -1, scene.details, false, scene.itemsById, scene.sizeSplit,
  );
  assert.strictEqual(lastPos, 1, 'aligned with the second neighbour');
  assert.deepStrictEqual(scene.captured, [['p1', 1]], 'its second group member owns the median slot');
  assert.strictEqual(scene.details.t.root, 'root_p1', 'and the target joined that neighbour\'s block');
  assert.strictEqual(scene.details.t.align, 'root_p1');
  // Exactly one neighbour was claimed, and it is the one the walk landed on.
  assert.deepStrictEqual(scene.ids.map(id => scene.details[id].align), ['p0', 't', 'p2', 'p3', 'p4']);
}
{
  // Sizes 1, 1, 2, 4 -- eight slots again but starting at 0, 1, 2, 4, and swept LEFTWARD, so the walk has to
  // step FORWARD from its start index of 1 instead. Both walk directions have to be exercised or one of the
  // two loops can be deleted outright with nothing to show it.
  const scene = medianScene([1, 1, 2, 4]);
  assert.strictEqual(alignToMedianNeighbour(
    scene.details.t, 'parents', -1, scene.details, true, scene.itemsById, scene.sizeSplit,
  ), 2);
  assert.deepStrictEqual(scene.captured, [['p2', 1]], 'the second of that neighbour\'s two slots');
  assert.strictEqual(scene.details.t.root, 'root_p2');
}
{
  // The smallest scene where the median slot is not the first of its candidate's: sizes 1, 2, so three slots
  // and a single median at index 1, which is the SECOND neighbour's first slot. `groupIdx` of 0 here versus
  // 1 in the scenes above is what pins the subtraction of the slot start rather than the raw slot number.
  const scene = medianScene([1, 2]);
  assert.strictEqual(alignToMedianNeighbour(
    scene.details.t, 'parents', -1, scene.details, true, scene.itemsById, scene.sizeSplit,
  ), 1);
  assert.deepStrictEqual(scene.captured, [['p1', 0]]);
}
{
  // PINNED AS FOUND, and it is a real defect rather than a nicety. Sizes 2, 1, 1 give four slots starting at
  // 0, 2, 3, so the lower median slot 1 belongs to the FIRST neighbour. The walk starts at index 1 and the
  // backward test asks whether `slotStarts[at - 1]` is at or past the median -- `slotStarts[0]` is 0, which
  // is not, so it does not step back. It therefore reports the second neighbour with a groupIdx of
  // `1 - 2 = -1`: a NEGATIVE member index into a group that has no such member.
  //
  // Nothing downstream notices, because the supplied `sizeSplit` ignores `groupIdx` entirely (the deviation
  // recorded above). Asserted rather than corrected, so a change to either the walk or to `sizeSplit`
  // consuming its second argument shows up here instead of silently.
  const scene = medianScene([2, 1, 1]);
  assert.strictEqual(alignToMedianNeighbour(
    scene.details.t, 'parents', -1, scene.details, true, scene.itemsById, scene.sizeSplit,
  ), 1);
  assert.deepStrictEqual(scene.captured, [['p1', -1]],
    'the walk overshoots and reports a negative group index');
}
{
  // Neighbours EXIST but every median is ruled out by `lastPos`, so the function falls out of the loop and
  // returns the guard unchanged. The lone-node fixture above leaves through the `slotCount <= 0` gate long
  // before this, so the fallthrough return was never reached -- and returning 0 rather than `lastPos` would
  // reopen the crossing it exists to prevent.
  const scene = medianScene([1, 1]);
  assert.strictEqual(alignToMedianNeighbour(
    scene.details.t, 'parents', 5, scene.details, true, scene.itemsById, scene.sizeSplit,
  ), 5, 'the guard is handed straight back');
  assert.strictEqual(scene.details.t.root, 't', 'and nothing was aligned');
  assert.deepStrictEqual(scene.captured, []);
}
{
  // BOTH medians are tried, in turn. Two neighbours means medians at slots 0 and 1, i.e. both candidates; a
  // `lastPos` of 0 rules out the first and the second is taken instead. Without the second attempt this
  // node would align with nothing at all -- and every other fixture here succeeds on the first try, so the
  // loop could run once and no assertion would tell.
  const scene = medianScene([1, 1]);
  assert.strictEqual(alignToMedianNeighbour(
    scene.details.t, 'parents', 0, scene.details, true, scene.itemsById, scene.sizeSplit,
  ), 1, 'the second median was usable');
  assert.strictEqual(scene.details.t.root, 'root_p1');
  assert.strictEqual(scene.details.p0.align, 'p0', 'the first candidate was left alone');
  assert.strictEqual(scene.details.p1.align, 't');
}
{
  // A REAL node that happens to carry `duType: 'intra'`. The exclusion is for same-level detour DUMMIES, so
  // it tests the id pattern as well as the field -- an ordinary node with that field set must stay in the
  // neighbour lists. Every other fixture's `duType` sits on something with a dummy id, where dropping the
  // pattern test changes nothing.
  const items = byId(
    item('p', { level: 0, orderPos: 0, children: ['plain', 'looksIntra'] }),
    item('plain', { level: 1, orderPos: 0, parents: ['p'] }),
    item('looksIntra', { level: 1, orderPos: 1, parents: ['p'], duType: 'intra' }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['plain', 'looksIntra'], edges: [] }];
  const pass = alignOnePass(levels, items, true, false);
  assert.deepStrictEqual(pass.details.p.children, ['plain', 'looksIntra'],
    'a dummy id is required, not just the field');
}
{
  // And the converse: a genuine intra dummy IS removed from its neighbours' lists, while keeping its own --
  // `usable` filters the list being stored, so the dummy still aligns upwards itself.
  const items = byId(
    item('a', { level: 0, orderPos: 0, children: ['_dummyi-0', 'real'] }),
    item('_dummyi-0', {
      level: 1, orderPos: 0, duType: 'intra', parents: ['a'],
      extentsAlongLevel: { before: 3, after: 8 },
    }),
    item('real', {
      level: 1, orderPos: 1, parents: ['a'], extentsAlongLevel: { before: 6, after: 2 },
    }),
  );
  const levels = [{ vertices: ['a'], edges: [] }, { vertices: ['_dummyi-0', 'real'], edges: [] }];
  const pass = alignOnePass(levels, items, true, true);
  assert.deepStrictEqual(pass.details.a.children, ['real'], 'the detour dummy is not a candidate');
  assert.deepStrictEqual(pass.details['_dummyi-0'].parents, ['a'], 'but it keeps its own list');
  assert.strictEqual(pass.details['_dummyi-0'].root, 'a', 'so it still joins the block above it');
  assert.strictEqual(pass.details.real.root, 'real');
}

// --- brandesKopf: block placement -----------------------------------------------------------------
{
  // Two singleton blocks, `b` immediately right of `a`. The gap is the sum of the facing extents plus the
  // separation -- that relationship, not the absolute number, is the contract.
  const detail = (id, extra) => ({
    id, pos: 0, align: id, root: id, sink: id, shiftData: [],
    sizeSplit: { before: 10, after: 10 }, ...extra,
  });
  const details = { a: detail('a'), b: detail('b', { predecessor: 'a' }) };
  const xs = {};
  placeBlock(details.a, details, xs, 5);
  placeBlock(details.b, details, xs, 5);
  assert.strictEqual(xs.a, 0, 'the first block sits at the origin');
  assert.strictEqual(xs.b - xs.a, 10 + 10 + 5);
  // Same class, so nothing was deferred to the class shift.
  assert.strictEqual(details.b.sink, 'a', 'the first predecessor decides the class');
  assert.deepStrictEqual(details.a.shiftData, []);
  // Already placed: a repeat call is a no-op, which is what makes the depth-first recursion safe.
  placeBlock(details.b, details, xs, 5);
  assert.strictEqual(xs.b, 25);
}
{
  // When the predecessor belongs to a DIFFERENT class the requirement is recorded on that class's sink
  // instead of applied. That split is the crux of the method: it keeps each pass linear rather than
  // iterating to a fixed point.
  const detail = (id, extra) => ({
    id, pos: 0, align: id, root: id, sink: id, shiftData: [],
    sizeSplit: { before: 10, after: 10 }, ...extra,
  });
  const details = {
    a: detail('a'),
    b: detail('b', { predecessor: 'a', sink: 'other' }),
    other: detail('other'),
  };
  const xs = {};
  placeBlock(details.a, details, xs, 5);
  placeBlock(details.b, details, xs, 5);
  assert.strictEqual(xs.b, 0, 'not moved here');
  assert.deepStrictEqual(details.a.shiftData, [{ vert: 'other', dist: -25 }],
    'the separation is deferred, recorded against the other class');
}

/** A block-placement record. Extents default asymmetric, since equal ones hide most of the arithmetic. */
const placeDetail = (id, extra) => ({
  id, pos: 0, align: id, root: id, sink: id, shiftData: [],
  sizeSplit: { before: 10, after: 10 }, ...extra,
});

{
  /*
   * MULTI-MEMBER BLOCKS, which is what `placeBlock` is actually for. The two fixtures above are singletons,
   * so the alignment cycle is one step long: the `do ... while` runs exactly once, `member = detailsById[
   * member.align]` could read `root` instead, only one predecessor is ever seen so the `Math.max` never
   * compares anything, and every extent is 10 so `before` and `after` are interchangeable.
   *
   * Here three blocks each hold two members, every `sizeSplit` differs, and each block's members have
   * predecessors in *different* blocks -- so the running maximum has two candidates to choose between.
   * `py`'s predecessor `qx` is itself a block ROOT while `sy`'s is not, which is what separates reading the
   * predecessor's `root` from reading the predecessor itself.
   */
  const details = {
    // block P: px (root) <-> py
    px: placeDetail('px', { align: 'py', sizeSplit: { before: 3, after: 11 } }),
    py: placeDetail('py', {
      align: 'px', root: 'px', sink: 'px', predecessor: 'qx', sizeSplit: { before: 5, after: 7 },
    }),
    // block Q: qx (root) <-> qy, whose predecessor sits in a class of its own
    qx: placeDetail('qx', { align: 'qy', sizeSplit: { before: 2, after: 13 } }),
    qy: placeDetail('qy', {
      align: 'qx', root: 'qx', sink: 'qx', predecessor: 'rx', sizeSplit: { before: 4, after: 9 },
    }),
    rx: placeDetail('rx', { sink: 'far', sizeSplit: { before: 6, after: 1 } }),
    far: placeDetail('far', { sizeSplit: { before: 1, after: 1 } }),
    // block S: BOTH members have predecessors, in different blocks, imposing different requirements
    sx: placeDetail('sx', { align: 'sy', predecessor: 'px', sizeSplit: { before: 8, after: 2 } }),
    sy: placeDetail('sy', {
      align: 'sx', root: 'sx', sink: 'sx', predecessor: 'qx', sizeSplit: { before: 1, after: 15 },
    }),
  };
  const xs = {};
  ['rx', 'qx', 'px', 'sx'].forEach(id => placeBlock(details[id], details, xs, 7));

  // rx at the origin; qx cleared of it by qy.before(4) + rx.after(1) + 7; px cleared of qx by
  // py.before(5) + qx.after(13) + 7 on top of qx; sx by the LARGER of its two members' requirements --
  // sx.before(8) + px.after(11) + 7 = 26 over px at 37, against sy.before(1) + qx.after(13) + 7 = 21 over
  // qx at 12. 63 beats 33, so the running maximum is doing real work.
  assert.deepStrictEqual(xs, { rx: 0, qx: 12, px: 37, sx: 63 });

  // The CLASS cascades: the first predecessor encountered hands its sink down, and because rx already
  // belonged to `far` every block that reaches it ends up there too. Members keep pointing at their own
  // root's original sink, which is what `shiftedX` later walks.
  assert.strictEqual(details.rx.sink, 'far');
  assert.strictEqual(details.qx.sink, 'far', 'adopted from rx');
  assert.strictEqual(details.px.sink, 'far', 'and on down the chain');
  assert.strictEqual(details.sx.sink, 'far');
  // Everything ended in one class, so nothing was deferred.
  Object.values(details).forEach(one => assert.deepStrictEqual(one.shiftData, [],
    `${one.id} resolved locally`));

  // Placing an already-placed block is a no-op, which is what makes the depth-first recursion safe when
  // several members reach the same predecessor.
  placeBlock(details.sx, details, xs, 7);
  placeBlock(details.qx, details, xs, 7);
  assert.deepStrictEqual(xs, { rx: 0, qx: 12, px: 37, sx: 63 });
}
{
  /*
   * TWO DEFERRALS ONTO ONE SINK, with a non-zero coordinate behind them. The cross-class fixture above
   * records a single entry, from a block sitting at x = 0 against a predecessor also at 0 -- so the recorded
   * distance is `0 - 0 - required` and cannot tell which way round the subtraction goes, and one entry
   * cannot tell an appended list from a list that is replaced each time.
   *
   * Block P's sink is pre-set to a foreign record, so the "first predecessor decides the class" step is
   * skipped and every predecessor is cross-class. Member `px` resolves locally first, lifting the block to
   * 23; members `py` and `pz` then defer, both onto the SAME sink, from two different distances.
   */
  const details = {
    px: placeDetail('px', {
      align: 'py', sink: 'own', predecessor: 'g1', sizeSplit: { before: 3, after: 11 },
    }),
    py: placeDetail('py', {
      align: 'pz', root: 'px', sink: 'own', predecessor: 'fa', sizeSplit: { before: 5, after: 7 },
    }),
    pz: placeDetail('pz', {
      align: 'px', root: 'px', sink: 'own', predecessor: 'fb', sizeSplit: { before: 4, after: 2 },
    }),
    own: placeDetail('own', { sizeSplit: { before: 1, after: 1 } }),
    g1: placeDetail('g1', { sink: 'own', sizeSplit: { before: 6, after: 13 } }),
    fa: placeDetail('fa', { sink: 'shared', sizeSplit: { before: 2, after: 9 } }),
    fb: placeDetail('fb', { sink: 'shared', sizeSplit: { before: 8, after: 15 } }),
    shared: placeDetail('shared', { sizeSplit: { before: 1, after: 1 } }),
  };
  const xs = {};
  ['g1', 'fa', 'fb', 'px'].forEach(id => placeBlock(details[id], details, xs, 7));

  // `g1` shares P's class, so that one requirement is applied: 3 + 13 + 7 = 23.
  assert.deepStrictEqual(xs, {
    g1: 0, fa: 0, fb: 0, px: 23,
  });
  // Both foreign requirements land on `shared`, in the order the block was walked, and each names P's class
  // rather than P's root. The distances are 23 - 0 - 21 and 23 - 0 - 26: different from each other, and
  // neither symmetric under reversing the subtraction.
  assert.deepStrictEqual(details.shared.shiftData, [
    { vert: 'own', dist: 2 },
    { vert: 'own', dist: -3 },
  ]);
  assert.deepStrictEqual(details.own.shiftData, [], 'nothing is recorded against its own class');

  // And a repeat call adds nothing: the placed guard is what stops a block being charged twice, which a
  // no-op assertion on the coordinates alone cannot show -- the coordinate would come out the same either
  // way while the shift list quietly doubled.
  placeBlock(details.px, details, xs, 7);
  assert.deepStrictEqual(details.shared.shiftData, [
    { vert: 'own', dist: 2 },
    { vert: 'own', dist: -3 },
  ], 'still two entries');
}

// --- brandesKopf: one corner and the median of four -----------------------------------------------
{
  const items = byId(
    item('p', { level: 0, orderPos: 0, children: ['c0', 'c1'] }),
    item('c0', { level: 1, orderPos: 0, parents: ['p'] }),
    item('c1', { level: 1, orderPos: 1, parents: ['p'] }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['c0', 'c1'], edges: [] }];

  const leftward = assignOneCorner(levels, items, 'ul', 5);
  // The leftward pass packs towards the origin: the aligned child shares the parent's coordinate and the
  // other is pushed out by extents-plus-separation.
  assert.strictEqual(leftward.xs.p, leftward.xs.c0);
  assert.strictEqual(leftward.xs.c1 - leftward.xs.c0, 25);
  // The extents span every node's outer edge, which is what the caller normalises the four passes against.
  assert.strictEqual(leftward.extents.min, leftward.xs.c0 - 10);
  assert.strictEqual(leftward.extents.max, leftward.xs.c1 + 10);

  const rightward = assignOneCorner(levels, items, 'ur', 5);
  // A rightward pass is computed mirrored and then flipped back, so it packs towards the OTHER side --
  // here the parent lands on `c1` instead. That asymmetry is exactly what the median of four averages out;
  // the artifact hardcoded both directions, so all four passes were identical and the median was a no-op.
  assert.strictEqual(rightward.xs.p, rightward.xs.c1);
  assert.strictEqual(rightward.xs.c1 - rightward.xs.c0, 25, 'the same gap, the other way round');
  assert.ok(rightward.extents.max > rightward.extents.min);
}
{
  // THE PAYOFF of doing it four ways: the parent ends up CENTRED between its two children. No single sweep
  // gives that -- leftward puts it on one child, rightward on the other -- so this is the median doing its
  // job, and it is the assertion that would fail if the corner parameter were ignored again.
  const items = byId(
    item('p', { level: 0, orderPos: 0, children: ['c0', 'c1'] }),
    item('c0', { level: 1, orderPos: 0, parents: ['p'] }),
    item('c1', { level: 1, orderPos: 1, parents: ['p'] }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['c0', 'c1'], edges: [] }];
  assignHorizontalCoordinates([0], { 0: levels }, items, 5);

  assert.strictEqual(items.c1.x - items.c0.x, 25, 'siblings separated by extents plus separation');
  assert.strictEqual(items.p.x, (items.c0.x + items.c1.x) / 2, 'and the parent is centred');
}
{
  /*
   * A LONG EDGE IS DRAWN STRAIGHT, which is the reason the whole dummy-chain apparatus exists.
   *
   * `a -> z` spans two levels and so passes through a chain dummy; `a -> m -> z` is the ordinary route.
   * Inner segments -- links whose far end is a dummy -- take priority when choosing an alignment partner,
   * so a, the dummy and z all end up in one block and share an x. `m` is pushed aside instead.
   *
   * This is the assertion covering the RECONSTRUCTED predicate: the artifact's token here was undefined,
   * so alignment threw outright. If the reconstruction were wrong -- if inner segments did not win -- the
   * dummy would align with nothing in particular and the three coordinates would diverge.
   */
  const items = byId(
    item('a', { level: 0, orderPos: 0, children: ['_dummyz-0', 'm'] }),
    item('_dummyz-0', {
      level: 1, orderPos: 0, duType: 'chain', parents: ['a'], children: ['z'],
    }),
    item('m', { level: 1, orderPos: 1, parents: ['a'], children: ['z'] }),
    item('z', { level: 2, orderPos: 0, parents: ['_dummyz-0', 'm'] }),
  );
  const levels = [
    { vertices: ['a'], edges: [] },
    { vertices: ['_dummyz-0', 'm'], edges: [] },
    { vertices: ['z'], edges: [] },
  ];
  assignHorizontalCoordinates([0], { 0: levels }, items, 5);

  assert.strictEqual(items.a.x, items['_dummyz-0'].x);
  assert.strictEqual(items['_dummyz-0'].x, items.z.x, 'the long edge is perfectly vertical');
  assert.strictEqual(items.m.x - items.a.x, 25, 'and the sibling is pushed clear of it');
}
{
  // A grouped node distributes its final coordinate to its members, offset by the arrangement -- so the
  // group is laid out once and expanded afterwards, which is what twin merging was for.
  const items = byId(
    item('g', {
      level: 0, orderPos: 0, group: { ids: ['m1', 'm2'], positions: [-7, 7] },
    }),
    item('m1'), item('m2'),
  );
  const levels = [{ vertices: ['g'], edges: [] }, { vertices: [], edges: [] }];
  assignHorizontalCoordinates([0], { 0: levels }, items, 5);
  assert.strictEqual(items.m1.x, items.g.x - 7);
  assert.strictEqual(items.m2.x, items.g.x + 7);
  assert.strictEqual(items.m2.x - items.m1.x, 14, 'the members keep their relative arrangement');
}
{
  // Internal failures are replaced with actionable advice, deliberately: the Brandes-Kopf internals are
  // not something a caller can act on. Handing it a level whose vertex is missing from `itemsById` is the
  // cheapest way in.
  // A node naming a parent that is not in `itemsById` fails inside the corner pass, which is where the
  // replacement happens. (The level-pooling step ahead of the try has no such protection -- pinned in the
  // next block.)
  const dangling = byId(item('x', { level: 0, orderPos: 0, parents: ['ghost'] }));
  assert.throws(
    () => assignHorizontalCoordinates([0], { 0: [{ vertices: ['x'], edges: [] }] }, dangling, 5),
    /Unable to calculate a sequential layout/,
  );
  // The original cause is deliberately discarded rather than chained: the Brandes-Kopf internals are not
  // actionable by a caller, so the message is advice instead.
  assert.throws(
    () => assignHorizontalCoordinates([0], { 0: [{ vertices: ['x'], edges: [] }] }, dangling, 5),
    error => error.constructor === Error && error.cause === undefined,
  );
}
{
  // The pooling step runs BEFORE the try block, so a vertex missing from `itemsById` entirely leaks a raw
  // TypeError past the friendly message. Pinned as found rather than widened.
  assert.throws(
    () => assignHorizontalCoordinates([0], { 0: [{ vertices: ['ghost'], edges: [] }] }, {}, 5),
    TypeError,
  );
}
{
  // Degenerate: a single node lands somewhere finite rather than at NaN, and no levels at all is a no-op.
  const items = byId(item('only', { level: 0, orderPos: 0 }));
  assignHorizontalCoordinates([0], { 0: [{ vertices: ['only'], edges: [] }] }, items, 5);
  assert.ok(Number.isFinite(items.only.x));
  assert.doesNotThrow(() => assignHorizontalCoordinates([0], { 0: [] }, {}, 5));
}

/*
 * ASYMMETRY, which is the whole difficulty with testing this method.
 *
 * Every fixture above gives each node the same extents either side of its alignment point, and mostly the
 * same extents as every other node. Under those conditions the mirror in `sizeSplitFor` is the identity, so
 * the leftward and rightward passes measure the same distances; the four passes come out in mirror-image
 * pairs of equal WIDTH, so whichever is picked as the reference frame makes no difference; and reading
 * `before` where `after` belongs, or normalising a pass against the wrong end of its own extents, changes
 * nothing at all.
 *
 * The two fixtures below have no two quantities alike: every node's `before` differs from its `after` and
 * from every other node's, and they are shaped so the four passes come out four DIFFERENT widths with the
 * narrowest not being the first one tried.
 */

/** Three levels, seven nodes, fourteen distinct extents. The four pass widths are 80, 103, 84 and 74. */
const asymmetricLevels = () => {
  const items = byId(
    item('v0', {
      level: 0, orderPos: 0, extentsAlongLevel: { before: 2, after: 15 }, children: ['v3'],
    }),
    item('v1', {
      level: 0, orderPos: 1, extentsAlongLevel: { before: 3, after: 11 }, children: ['v3'],
    }),
    item('v2', {
      level: 0, orderPos: 2, extentsAlongLevel: { before: 14, after: 15 }, children: ['v3'],
    }),
    item('v3', {
      level: 1,
      orderPos: 0,
      extentsAlongLevel: { before: 1, after: 14 },
      parents: ['v0', 'v1', 'v2'],
      children: ['v4', 'v6'],
    }),
    item('v4', {
      level: 2, orderPos: 0, extentsAlongLevel: { before: 12, after: 6 }, parents: ['v3'],
    }),
    item('v5', { level: 2, orderPos: 1, extentsAlongLevel: { before: 2, after: 9 } }),
    item('v6', {
      level: 2, orderPos: 2, extentsAlongLevel: { before: 13, after: 9 }, parents: ['v3'],
    }),
  );
  return {
    items,
    levels: [
      { vertices: ['v0', 'v1', 'v2'], edges: [] },
      { vertices: ['v3'], edges: [] },
      { vertices: ['v4', 'v5', 'v6'], edges: [] },
    ],
  };
};

{
  // THE FOUR CORNERS, each on its own, with their exact coordinates and the extents they report. This is the
  // assertion that pins `sizeSplitFor` being applied per pass, the low and high extents reading `before` and
  // `after` respectively, the mirror-back on a rightward pass, and the extents being swapped along with it.
  const results = {};
  ['ul', 'ur', 'dl', 'dr'].forEach((corner) => {
    const { items, levels } = asymmetricLevels();
    results[corner] = assignOneCorner(levels, items, corner, 7);
  });

  assert.deepStrictEqual(results.ul, {
    xs: {
      v0: 0, v1: 25, v2: 57, v5: 40, v6: 69, v3: 25, v4: 25,
    },
    extents: { max: 78, min: -2 },
  });
  // A rightward pass is computed mirrored and flipped back, so its coordinates are negative and its extents
  // are the negated, swapped pair. Note it is NOT the mirror image of `ul`: the widths differ (52 against
  // 80), because which node each block aligns with depends on the sweep direction.
  assert.deepStrictEqual(results.ur, {
    xs: {
      // -0 rather than 0: the rightward passes are computed mirrored and multiplied by -1, and the sign
      // on zero is the trace of that multiplication actually happening.
      v2: -0, v1: -32, v0: -57, v5: -61, v4: -76, v3: -32, v6: -32,
    },
    extents: { max: 15, min: -88 },
  });
  assert.deepStrictEqual(results.dl, {
    xs: {
      v4: 0, v5: 15, v6: 44, v1: 25, v2: 57, v3: 0, v0: 0,
    },
    extents: { max: 72, min: -12 },
  });
  assert.deepStrictEqual(results.dr, {
    xs: {
      v6: -0, v5: -29, v4: -44, v1: -32, v0: -57, v3: -0, v2: -0,
    },
    extents: { max: 15, min: -59 },
  });

  // FOUR DIFFERENT WIDTHS, and the narrowest is the LAST pass rather than the first. That is what makes the
  // reference-frame choice observable: with the four widths equal, or with the narrowest happening to be
  // `ul`, every normalisation term reduces to the coordinate itself and the whole normalisation step could
  // be deleted.
  const widths = ['ul', 'ur', 'dl', 'dr'].map(c => results[c].extents.max - results[c].extents.min);
  assert.deepStrictEqual(widths, [80, 103, 84, 74]);
  assert.strictEqual(new Set(widths).size, 4, 'no two passes agree on how wide the drawing is');
  assert.strictEqual(widths.indexOf(Math.min(...widths)), 3, 'the narrowest is `dr`');

  // The traversal ORDER differs per corner too, which is what decides each node's `pos` and therefore its
  // predecessor. Key order in `xs` is the order blocks were placed.
  assert.deepStrictEqual(Object.keys(results.ul.xs), ['v0', 'v1', 'v2', 'v5', 'v6', 'v3', 'v4']);
  assert.deepStrictEqual(Object.keys(results.dl.xs), ['v4', 'v5', 'v6', 'v1', 'v2', 'v3', 'v0']);
}
{
  // And the median of the four on that same fixture. Each pass is shifted onto the reference frame -- the
  // leftward ones by their own minimum, the rightward ones by their own maximum -- and the middle two of the
  // four candidates are averaged. With the reference being `dr`, three of the four normalisation terms are
  // non-trivial, so a term reading the wrong extent or applying it the wrong way round moves the answer.
  const { items, levels } = asymmetricLevels();
  assignHorizontalCoordinates([0], { 0: levels }, items, 7);
  assert.deepStrictEqual(Object.fromEntries(Object.keys(items).map(id => [id, items[id].x])), {
    v0: -57, v1: -32, v2: 0, v3: -32, v4: -45.5, v5: -30.5, v6: -1.5,
  });
  // `v3` has three parents, so its median neighbour is the middle one -- and it lands exactly on `v1`.
  assert.strictEqual(items.v3.x, items.v1.x, 'the single child sits under its median parent');
}
{
  // A NODE WITH TWO PARENTS, reached bottom-up as well as top-down, on a fixture whose narrowest pass is
  // `ul`. The fixture above has its reference at `dr`, which leaves the `dr` normalisation term reducing to
  // the coordinate itself; here it is the other way round, so the two fixtures between them make all four
  // terms non-trivial. `g`'s two parents also give the bottom-up passes a median list to sort -- with a
  // single parent, sorting it either way is the same list.
  const items = byId(
    item('p', {
      level: 0,
      orderPos: 0,
      children: ['c0', 'c1', 'c2'],
      extentsAlongLevel: { before: 2, after: 14 },
    }),
    item('c0', {
      level: 1,
      orderPos: 0,
      parents: ['p'],
      children: ['g'],
      extentsAlongLevel: { before: 5, after: 3 },
    }),
    item('c1', {
      level: 1, orderPos: 1, parents: ['p'], extentsAlongLevel: { before: 11, after: 1 },
    }),
    item('c2', {
      level: 1,
      orderPos: 2,
      parents: ['p'],
      children: ['g'],
      extentsAlongLevel: { before: 4, after: 9 },
    }),
    item('g', {
      level: 2, orderPos: 0, parents: ['c0', 'c2'], extentsAlongLevel: { before: 6, after: 12 },
    }),
  );
  const levels = [
    { vertices: ['p'], edges: [] },
    { vertices: ['c0', 'c1', 'c2'], edges: [] },
    { vertices: ['g'], edges: [] },
  ];
  assignHorizontalCoordinates([0], { 0: levels }, items, 7);
  assert.deepStrictEqual(Object.fromEntries(Object.keys(items).map(id => [id, items[id].x])), {
    p: 19.5, c0: -1.5, c1: 19.5, c2: 31.5, g: 14,
  });
  // `g` lands between its two parents but not centred on them -- its own extents are asymmetric, and the
  // four passes disagree about which parent to follow, so the median pair straddles the midpoint.
  assert.ok(items.g.x > items.c0.x && items.g.x < items.c2.x);
  assert.notStrictEqual(items.g.x, (items.c0.x + items.c2.x) / 2);
}
{
  // A CROSS-CLASS DEFERRAL reached through the real pipeline, rather than assembled by hand. `v4` records a
  // requirement against `v0`'s class, which only `shiftedX` can resolve -- so this is the fixture where the
  // third stage of the method does any work at all. Everywhere else in this suite every block resolves
  // locally, and the `xs[id] = shiftedX(...)` line could be replaced by `xs[details.root]`.
  const items = byId(
    item('v0', {
      level: 0, orderPos: 0, extentsAlongLevel: { before: 1, after: 9 }, children: ['v3'],
    }),
    item('v1', {
      level: 0, orderPos: 1, extentsAlongLevel: { before: 5, after: 9 }, children: ['v3'],
    }),
    item('v2', {
      level: 0, orderPos: 2, extentsAlongLevel: { before: 1, after: 6 }, children: ['v3'],
    }),
    item('v3', {
      level: 1,
      orderPos: 0,
      extentsAlongLevel: { before: 2, after: 7 },
      parents: ['v0', 'v1', 'v2'],
      children: ['v6'],
    }),
    item('v4', { level: 2, orderPos: 0, extentsAlongLevel: { before: 3, after: 9 } }),
    item('v5', { level: 2, orderPos: 1, extentsAlongLevel: { before: 1, after: 15 } }),
    item('v6', {
      level: 2, orderPos: 2, extentsAlongLevel: { before: 8, after: 10 }, parents: ['v3'],
    }),
  );
  const levels = [
    { vertices: ['v0', 'v1', 'v2'], edges: [] },
    { vertices: ['v3'], edges: [] },
    { vertices: ['v4', 'v5', 'v6'], edges: [] },
  ];

  // First the pass on its own, so the deferral is visible before it is resolved.
  const pass = alignOnePass(levels, items, true, true);
  const xs = {};
  Object.values(pass.details).forEach((details) => {
    if (details.root === details.id) placeBlock(details, pass.details, xs, 4);
  });
  assert.deepStrictEqual(pass.details.v4.shiftData, [{ vert: 'v0', dist: -23 }],
    'v4 is in a class of its own and defers to v0\'s');
  assert.deepStrictEqual(xs, {
    v0: 0, v1: 18, v5: 14, v4: 0, v2: 32,
  });

  // Then the same fixture through the whole thing. `v4` ends up left of `v5`, which is only true because the
  // class shift moved it -- unresolved, the two blocks would overlap.
  assignHorizontalCoordinates([0], { 0: levels }, items, 4);
  assert.deepStrictEqual(Object.fromEntries(Object.keys(items).map(id => [id, items[id].x])), {
    v0: -23, v1: -5, v2: 9, v3: 0, v4: -41, v5: -27, v6: 0,
  });
  assert.ok(items.v4.x < items.v5.x && items.v5.x < items.v6.x,
    'the bottom level keeps its declared order once the class shift is resolved');
}
{
  // NEIGHBOUR LISTS ARRIVE OUT OF ORDER, and the median is meaningless until they are sorted by level
  // position. Four children, so the two medians fall in DIFFERENT candidates -- with three the middle slot
  // is the same node whichever way the list is sorted, which is why an odd count cannot show the sort
  // direction. Declared `c3, c1, c0, c2`; only if that becomes `c0, c1, c2, c3` do the medians land on
  // `c1` and `c2`.
  const items = byId(
    item('p', {
      level: 0,
      orderPos: 0,
      children: ['c3', 'c1', 'c0', 'c2'],
      extentsAlongLevel: { before: 2, after: 14 },
    }),
    item('c0', {
      level: 1, orderPos: 0, parents: ['p'], extentsAlongLevel: { before: 5, after: 3 },
    }),
    item('c1', {
      level: 1, orderPos: 1, parents: ['p'], extentsAlongLevel: { before: 11, after: 1 },
    }),
    item('c2', {
      level: 1, orderPos: 2, parents: ['p'], extentsAlongLevel: { before: 4, after: 9 },
    }),
    item('c3', {
      level: 1, orderPos: 3, parents: ['p'], extentsAlongLevel: { before: 7, after: 13 },
    }),
  );
  const levels = [{ vertices: ['p'], edges: [] }, { vertices: ['c0', 'c1', 'c2', 'c3'], edges: [] }];
  assignHorizontalCoordinates([0], { 0: levels }, items, 7);
  assert.deepStrictEqual(Object.fromEntries(Object.keys(items).map(id => [id, items[id].x])), {
    p: 27, c0: 0, c1: 21, c2: 33, c3: 56,
  });
  // The list was sorted in place, so the caller's item now carries it in level order.
  assert.deepStrictEqual(items.p.children, ['c0', 'c1', 'c2', 'c3']);
  // Siblings are separated by their facing extents plus the separation, all four gaps different.
  assert.deepStrictEqual([items.c1.x - items.c0.x, items.c2.x - items.c1.x, items.c3.x - items.c2.x],
    [21, 12, 23]);
}
{
  // A GROUPED node with asymmetric extents, so the recentring term is not zero. The group fixture above has
  // `before === after`, which makes `(after - before) / 2` zero -- so the recentring could be reversed,
  // undivided, subtracted, or gated the other way round and the coordinates would be identical.
  const items = byId(
    item('g', {
      level: 0,
      orderPos: 0,
      children: ['t'],
      group: { ids: ['m1', 'm2', 'm3'], positions: [-9, 2, 13] },
      extentsAlongLevel: { before: 4, after: 16 },
    }),
    item('t', {
      level: 1, orderPos: 0, parents: ['g'], extentsAlongLevel: { before: 7, after: 3 },
    }),
    item('m1'), item('m2'), item('m3'),
  );
  const levels = [{ vertices: ['g'], edges: [] }, { vertices: ['t'], edges: [] }];
  assignHorizontalCoordinates([0], { 0: levels }, items, 7);

  assert.strictEqual(items.g.x, 6, 'shifted by (16 - 4) / 2 off its alignment point');
  assert.strictEqual(items.t.x, 0, 'while the ungrouped child is not recentred');
  // Three members at three different offsets, so a dropped or negated offset is visible on each.
  assert.deepStrictEqual([items.m1.x, items.m2.x, items.m3.x], [-3, 8, 19]);
}

// --- nodeRanking: k-cores -------------------------------------------------------------------------
{
  // A triangle with a pendant. Each triangle member has two neighbours inside the triangle, so all three
  // are in the 2-core; the pendant has one neighbour and drops to 1. Coreness as a RELATIONSHIP -- the
  // densely connected part outranks the fringe -- is what the measure is for.
  const cache = {
    vertices: { a: 1, b: 1, c: 1, d: 1 },
    edges: [
      { id: 'ab', id1: 'a', id2: 'b', ids: ['ab'] },
      { id: 'bc', id1: 'b', id2: 'c', ids: ['bc'] },
      { id: 'ca', id1: 'c', id2: 'a', ids: ['ca'] },
      { id: 'cd', id1: 'c', id2: 'd', ids: ['cd'] },
    ],
    selfAdjacency: {},
  };
  let seen;
  const result = kCores({ getCache: (opts) => { seen = opts; return cache; } },
    { combos: 'expandall', all: 'yes' });

  assert.deepStrictEqual(result.values, { a: 2, b: 2, c: 2, d: 1 });
  assert.strictEqual(result.maximumK, 2, 'the largest k any node reached');
  assert.ok(result.values.c > result.values.d, 'the triangle outranks the pendant');
  // Combos are FORCED to toplevel whatever the caller asked, because coreness is only meaningful on a flat
  // graph -- otherwise a node's core number would depend on how the view happens to be collapsed.
  assert.strictEqual(seen.combos, 'toplevel', 'the caller\'s `expandall` is overridden');
  assert.strictEqual(seen.all, true, 'and `all` is coerced to a boolean before the model sees it');
}
{
  // Degenerate: an edgeless graph puts every node in the 0-core, and an empty one has no maximum at all.
  const isolated = { vertices: { a: 1, b: 1 }, edges: [], selfAdjacency: {} };
  assert.deepStrictEqual(kCores({ getCache: () => isolated }, {}),
    { maximumK: 0, values: { a: 0, b: 0 } });
  assert.deepStrictEqual(kCores({ getCache: () => ({ vertices: {}, edges: [], selfAdjacency: {} }) }, {}),
    { maximumK: 0, values: {} });
}
{
  // THE DEFAULTS, with nothing supplied. The fixture above passes `all: 'yes'` explicitly, so it pins the
  // coercion but not what happens when the caller says nothing -- and `all` defaulting the other way would
  // silently widen every coreness query to the whole chart.
  let seen;
  kCores({ getCache: (opts) => { seen = opts; return { vertices: {}, edges: [], selfAdjacency: {} }; } }, {});
  assert.strictEqual(seen.all, false, 'the default is the current view, not everything');
  assert.strictEqual(seen.combos, 'toplevel');
}
{
  // SELF-LINKS ARE NOT FOLDED IN. `analysisGraphFromCache` only reads `cache.selfAdjacency` when asked to
  // include self-links, so a cache that does not carry the map at all is proof the flag is false: with it
  // set, `Object.keys(undefined)` throws. Asserting coreness numbers cannot show this -- a loop contributes
  // nothing to k-core either way, so every value comes out identical whichever flag is passed, which is why
  // the fixtures above are blind to it.
  const withoutSelfLinks = {
    vertices: { a: 1, b: 1, c: 1 },
    edges: [
      { id: 'ab', id1: 'a', id2: 'b', ids: ['ab'] },
      { id: 'bc', id1: 'b', id2: 'c', ids: ['bc'] },
      { id: 'ca', id1: 'c', id2: 'a', ids: ['ca'] },
    ],
  };
  assert.deepStrictEqual(kCores({ getCache: () => withoutSelfLinks }, {}),
    { maximumK: 2, values: { a: 2, b: 2, c: 2 } });
}

// --- nodeRanking: PageRank ------------------------------------------------------------------------
/*
 * `pageRank` seeds its power iteration RANDOMLY -- a uniform start is a fixed point of some symmetric
 * graphs, so it would fail to separate nodes at all. That means the results below are converged rather
 * than exact, and every equality is asserted within a tolerance. The sum is the exception: it is forced by
 * the final renormalisation, so it holds to floating-point precision.
 */

/**
 * A model exposing just the three seams `pageRank` uses.
 *
 * The double RECORDS the options it is handed rather than discarding them. It previously took `_opts`
 * and ignored it on both iterators, which made every settings decision in `pageRank` -- the defaults,
 * the forced `combos`, the boolean coercion of `all` -- completely unobservable: the module could have
 * passed anything at all, or nothing, and no assertion in this file would have noticed. A double that
 * accepts an argument and throws it away is a hole in the suite regardless of what is currently asserted.
 */
function rankModel(nodes, links) {
  const byLinkId = {};
  links.forEach((link) => { byLinkId[link.id] = link; });
  const calls = { eachNode: [], eachLink: [], getLinks: 0 };
  return {
    calls,
    eachNode: (opts, visit) => { calls.eachNode.push(opts); nodes.forEach(visit); },
    eachLink: (opts, visit) => { calls.eachLink.push(opts); links.forEach(visit); },
    getLinks: () => { calls.getLinks++; return byLinkId; },
  };
}

{
  // The vector SUMS TO 1. That is the defining property, and it is the one the dangling-mass correction
  // plus the final renormalisation exist to preserve -- so it is worth asserting rather than assuming.
  const ranks = pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'l1', id1: 'a', id2: 'b', a2: true },
      { id: 'l2', id1: 'b', id2: 'c', a2: true },
      { id: 'l3', id1: 'c', id2: 'a', a2: true }],
  ), {});
  const total = Object.values(ranks).reduce((sum, one) => sum + one, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `sums to 1, got ${total}`);
  // A symmetric cycle gives every node the same share, which is what says direction is being followed
  // consistently rather than accumulating somewhere.
  Object.values(ranks).forEach((one) => {
    assert.ok(Math.abs(one - 1 / 3) < 1e-6, 'each third of a 3-cycle');
  });
}
{
  // Direction MATTERS: with both other nodes pointing at `c` and nothing leaving it, `c` must outrank
  // them. The two donors are symmetric and so must tie.
  const ranks = pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'l1', id1: 'a', id2: 'c', a2: true }, { id: 'l2', id1: 'b', id2: 'c', a2: true }],
  ), {});
  assert.ok(ranks.c > ranks.a, 'the sink collects rank');
  assert.ok(Math.abs(ranks.a - ranks.b) < 1e-6, 'and the two donors tie');
  // `c` is a DANGLING node -- no outgoing weight -- so its mass would leak without the redistribution.
  // The sum still holds, which is the observable consequence of that correction.
  const total = Object.values(ranks).reduce((sum, one) => sum + one, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
}
{
  // An UNDIRECTED view ignores the arrows entirely, so the same fixture that made `c` dominant now leaves
  // the graph a plain star and `c`, with two neighbours to their one, still leads -- but by less.
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const links = [{ id: 'l1', id1: 'a', id2: 'c', a2: true }, { id: 'l2', id1: 'b', id2: 'c', a2: true }];
  const directed = pageRank(rankModel(nodes, links), { directed: true });
  const undirected = pageRank(rankModel(nodes, links), { directed: false });
  assert.ok(undirected.c > undirected.a);
  assert.ok(undirected.c < directed.c, 'rank can flow back out, so less of it piles up on `c`');
}
{
  // A link with NO arrowheads at all is treated as flowing both ways even under a directed view, so it
  // behaves like the undirected case.
  const bothWays = pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'l1', id1: 'a', id2: 'b' }],
  ), { directed: true });
  assert.ok(Math.abs(bothWays.a - bothWays.b) < 1e-6, 'symmetric, because neither end is arrowed');
}
{
  // Weighted by a data property: the heavier target takes the larger share of what `a` sends.
  const ranks = pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'l1', id1: 'a', id2: 'b', a2: true, d: { w: 9 } },
      { id: 'l2', id1: 'a', id2: 'c', a2: true, d: { w: 1 } }],
  ), { value: 'w' });
  assert.ok(ranks.b > ranks.c, 'the 9-weighted link carries more rank than the 1-weighted one');
  const total = Object.values(ranks).reduce((sum, one) => sum + one, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
}
{
  // Degenerate inputs. A single node holds all the rank; an edgeless graph splits it evenly; an empty
  // graph gives an empty result rather than dividing by zero.
  assert.deepStrictEqual(pageRank(rankModel([{ id: 'only' }], []), {}), { only: 1 });
  const isolated = pageRank(rankModel([{ id: 'a' }, { id: 'b' }], []), {});
  assert.ok(Math.abs(isolated.a - 0.5) < 1e-6);
  assert.ok(Math.abs(isolated.b - 0.5) < 1e-6);
  assert.deepStrictEqual(pageRank(rankModel([], []), {}), {});
}
{
  // THE DEFAULTS, read back off the model. Called with no options at all, `pageRank` must ask for a
  // top-level, non-`all`, DIRECTED view aggregated over underlying links. Every other call here passes the
  // options it cares about explicitly, so the defaults themselves were never exercised -- and the two
  // iterators are the only place a caller can see what was decided.
  const model = rankModel([{ id: 'a' }, { id: 'b' }], [{ id: 'l', id1: 'a', id2: 'b', a2: true }]);
  pageRank(model, {});
  const [settings] = model.calls.eachNode;
  assert.strictEqual(settings.all, false);
  assert.strictEqual(settings.combos, 'toplevel');
  assert.strictEqual(settings.directed, true, 'direction is honoured unless the caller opts out');
  assert.strictEqual(settings.aggregateLinks, 'underlying');
  // Both iterators see the same settings object, and the link walk happens TWICE: once to validate the
  // weights and once to build the flows. A call count is the only way to see the validation pass at all
  // when it has nothing to complain about.
  assert.strictEqual(model.calls.eachLink.length, 2, 'validated, then walked');
  assert.strictEqual(model.calls.eachLink[0], settings);
}
{
  // The caller's `combos` is OVERRIDDEN and `all` is COERCED, exactly as in `kCores` and for the same
  // reason. Asserted through what the model was handed, since `pageRank` returns only the ranks.
  const model = rankModel([{ id: 'a' }], []);
  pageRank(model, { combos: 'expandall', all: 'yes', directed: false });
  const [settings] = model.calls.eachNode;
  assert.strictEqual(settings.combos, 'toplevel', 'expandall is refused');
  assert.strictEqual(settings.all, true, 'and the truthy string becomes a boolean');
  assert.strictEqual(settings.directed, false, 'while an option with no such rule is left alone');
}
{
  // Weights are VALIDATED before any iteration. With `direction` supplied the weight function actually
  // resolves a number rather than NaN, so a negative data value is rejected outright -- and that rejection
  // is the only observable trace of the validation call. Without a direction every weight comes back NaN,
  // `NaN <= 0` is false, and the check passes vacuously, which is why no existing fixture reaches it.
  const bad = rankModel(
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'l', id1: 'a', id2: 'b', a2: true, d: { w: -1 } }],
  );
  assert.throws(() => pageRank(bad, { direction: 'any', value: 'w' }), /Link Weight must be Positive/);
  // A positive weight under the same options is accepted and ranked.
  const good = rankModel(
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'l', id1: 'a', id2: 'b', a2: true, d: { w: 1 } }],
  );
  assert.doesNotThrow(() => pageRank(good, { direction: 'any', value: 'w' }));
}
/*
 * EXACT CONVERGED VALUES. Everything above asserts inequalities, ties and the sum -- and the sum is
 * algebraically invariant, so it says almost nothing. That leaves the damping factor, the teleport term,
 * the dangling redistribution, the accumulator seeds and the two normalisation steps all unpinned: a 3-cycle
 * gives 1/3 apiece for ANY damping factor, and a symmetric star only ever gets compared with `>`.
 *
 * The fixture below has no symmetry left to hide behind: five nodes, six links, six distinct weights, five
 * distinct out-strengths (9, 3, 11, 1, 0), a back-link so it is not a DAG, and one dangling node. The values
 * are what the module produces, reproducible to well inside the tolerance because the iteration is an affine
 * contraction with a single fixed point -- see the note on the random seed below.
 */
const weightedFixture = () => rankModel(
  [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }],
  [{ id: 'ab', id1: 'a', id2: 'b', a2: true, d: { w: 2 } },
    { id: 'ac', id1: 'a', id2: 'c', a2: true, d: { w: 7 } },
    { id: 'bd', id1: 'b', id2: 'd', a2: true, d: { w: 3 } },
    { id: 'cd', id1: 'c', id2: 'd', a2: true, d: { w: 5 } },
    { id: 'ca', id1: 'c', id2: 'a', a2: true, d: { w: 6 } },
    { id: 'de', id1: 'd', id2: 'e', a2: true, d: { w: 1 } }],
);

/** Asserts every rank against an expected map, to a tolerance the iteration comfortably beats. */
function assertRanks(actual, expected, why, tolerance = 1e-9) {
  assert.deepStrictEqual(Object.keys(actual), Object.keys(expected), `${why}: same nodes, same order`);
  Object.keys(expected).forEach((id) => {
    assert.ok(Math.abs(actual[id] - expected[id]) < tolerance,
      `${why}: ${id} expected ${expected[id]}, got ${actual[id]}`);
  });
}

{
  assertRanks(pageRank(weightedFixture(), { value: 'w' }), {
    a: 0.166631125306,
    b: 0.110426182246,
    c: 0.189113102529,
    d: 0.245880095019,
    e: 0.287949494899,
  }, 'weighted, with a dangling sink');
  // Sanity on the shape of that answer, so a future edit to the numbers cannot quietly invert the ranking:
  // `a` sends seven ninths of its rank to `c` and two ninths to `b`, so `c` must lead `b`, and everything
  // funnels into `e`.
  const ranks = pageRank(weightedFixture(), { value: 'w' });
  assert.ok(ranks.c > ranks.b, 'the heavier of the two links out of `a` carries more');
  assert.ok(ranks.e > ranks.d, 'and the dangling sink at the end collects the most');
}
{
  // ALL FOUR ARROW CONFIGURATIONS in one directed graph: an arrow at end 2, an arrow at end 1, arrows at
  // both ends, and none. Under a directed view the last two both flow both ways -- for different reasons,
  // one through `link.a1 || link.a2` and one through `bothWays` -- which is precisely why a fixture holding
  // only one of them cannot tell the two tests apart. The existing unarrowed fixture is a two-node graph
  // where "no flow at all" and "flow both ways" both come out symmetric, so it is blind to `bothWays`
  // being dropped, inverted, or hardcoded either way.
  const arrowNodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const arrowLinks = [
    { id: 'a2only', id1: 'a', id2: 'b', a2: true },
    { id: 'a1only', id1: 'b', id2: 'c', a1: true },
    { id: 'botharrows', id1: 'c', id2: 'd', a1: true, a2: true },
    { id: 'noarrows', id1: 'd', id2: 'e' },
  ];
  assertRanks(pageRank(rankModel(arrowNodes, arrowLinks), { directed: true }), {
    a: 0.065108966473,
    b: 0.206523332193,
    c: 0.202521751103,
    d: 0.323324199129,
    e: 0.202521751103,
  }, 'four arrow configurations, directed');
  // `a` is the poorest: its one link points away from it and nothing points back. `b` receives from `a`
  // AND from the a1-only link, which flows c -> b.
  const directed = pageRank(rankModel(arrowNodes, arrowLinks), { directed: true });
  assert.ok(directed.a < directed.b, 'the a1-only link flows towards end 1, not away from it');

  // The same links with direction switched off: every one becomes two-way, so the path a-b-c-d-e is
  // symmetric about `c` and the ends are the poorest. Asserting the undirected numbers as well is what
  // pins the `!settings.directed` disjunct rather than merely the arrow tests.
  assertRanks(pageRank(rankModel(arrowNodes, arrowLinks), { directed: false }), {
    a: 0.134527029154,
    b: 0.245945941693,
    c: 0.239054058307,
    d: 0.245945941693,
    e: 0.134527029154,
    // A symmetric graph converges more slowly than the weighted ones -- the ranks are still moving in the
    // eleventh place at round 100 -- so this one gets a looser tolerance. Still four orders of magnitude
    // tighter than any change to the damping factor, the teleport term or an accumulator seed would cause.
  }, 'four arrow configurations, undirected', 1e-7);
}
{
  // PARALLEL LINKS between the same ordered pair. `addFlow` is called twice for the same (from, to), so the
  // first-time guard must record the contributor ONCE while the weight ACCUMULATES to 3 + 4 = 7. Dropping
  // the guard lists `a` as a contributor to `b` twice and resets the running weight; overwriting instead of
  // adding keeps only the second link. Neither is visible without two links joining one pair, and every
  // other fixture in this file joins each pair at most once.
  assertRanks(pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    [{ id: 'p1', id1: 'a', id2: 'b', a2: true, d: { w: 3 } },
      { id: 'p2', id1: 'a', id2: 'b', a2: true, d: { w: 4 } },
      { id: 'q', id1: 'a', id2: 'c', a2: true, d: { w: 2 } },
      { id: 'r', id1: 'b', id2: 'd', a2: true, d: { w: 5 } },
      { id: 's', id1: 'c', id2: 'd', a2: true, d: { w: 1 } }],
  ), { value: 'w' }), {
    a: 0.137504297009,
    b: 0.228409915588,
    c: 0.163477330889,
    d: 0.470608456514,
  }, 'parallel links accumulate into one contributor');
}
{
  // `value` IS SET but one link carries no `d`. Both halves of `settings.value && link.d` are needed here:
  // without the `link.d` half this dereferences `undefined` and throws. The bare link's weight defaults to
  // 1 against the other's 8, so the default is not merely non-crashing but numerically pinned -- and the
  // asymmetry is what makes a sign flip on the weighted branch visible, since a uniform sign cancels
  // exactly in `incoming / outStrength`.
  const model = rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'weighted', id1: 'a', id2: 'b', a2: true, d: { w: 8 } },
      { id: 'bare', id1: 'a', id2: 'c', a2: true },
      { id: 'back', id1: 'b', id2: 'a', a2: true, d: { w: 3 } }],
  );
  assertRanks(pageRank(model, { value: 'w' }), {
    a: 0.447069879889,
    b: 0.424246492539,
    c: 0.128683627572,
  }, 'a weighted link beside an unweighted one');
}
{
  // The OTHER half: links carrying `d` while the caller asked for no `value`. Reading the data anyway gives
  // `+link.d[undefined]`, which is NaN, and a single NaN poisons every rank. So every weight here must be
  // 1 despite one link advertising 99.
  const ranks = pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'l1', id1: 'a', id2: 'b', a2: true, d: { w: 99 } },
      { id: 'l2', id1: 'b', id2: 'c', a2: true, d: { w: 1 } },
      { id: 'l3', id1: 'c', id2: 'a', a2: true, d: { w: 1 } },
      { id: 'l4', id1: 'a', id2: 'c', a2: true, d: { w: 1 } }],
  ), {});
  Object.values(ranks).forEach(one => assert.ok(Number.isFinite(one), 'no NaN leaked in'));
  assertRanks(ranks, {
    a: 0.387789711702,
    b: 0.214810627473,
    c: 0.397399660825,
  }, 'unrequested link data is ignored');
}
{
  // A NEGATIVE weight, which nothing rejects when no `direction` is given -- the validation resolves NaN
  // and lets it through, pinned above. So an out-strength can be BELOW zero rather than only at or above
  // it, and the dangling test is `=== 0` rather than `<= 0`: `a` here has out-strength -4 + 2 = -2 and is
  // emphatically not dangling. Every other fixture has non-negative weights, where the two agree.
  assertRanks(pageRank(rankModel(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    [{ id: 'n', id1: 'a', id2: 'b', a2: true, d: { w: -4 } },
      { id: 'p', id1: 'b', id2: 'c', a2: true, d: { w: 3 } },
      { id: 'q', id1: 'a', id2: 'c', a2: true, d: { w: 2 } }],
  ), { value: 'w' }), {
    a: 0.162733930024,
    b: 0.439381611066,
    c: 0.397884458910,
  }, 'a negative out-strength is not a dangling node');
}

console.log('suite-layered-layout: all assertions passed');
