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

import { orderLevelByBarycenter } from '../src/barycenterOrdering.js';
import {
  sizeSplitFor, alignToMedianNeighbour, placeBlock, alignOnePass, assignOneCorner,
  assignHorizontalCoordinates,
} from '../src/brandesKopf.js';
import {
  sortEdgesByEndpointOrder, compareNeighbourSets, countCrossingsWeighted,
  countCrossingsBetweenLevels,
} from '../src/crossingCount.js';
import { refineLevelBySwaps, refineAllLevelsBySwaps } from '../src/crossingReduction.js';
import { reduceCrossingsBySweeping } from '../src/crossingSweep.js';
import { dummyChainEndpoints, findRealChainEnd } from '../src/dummyChainEnds.js';
import { createDummyInserter } from '../src/dummyChains.js';
import { insertDummiesForEdges, reconnectOrphans } from '../src/dummyInsertion.js';
import {
  buildIncidence, buildDirectedAdjacency, findCyclicSubgraph, enumerateCycles,
} from '../src/cycleDetection.js';
import {
  weakestDirectedEdge, chooseEdgesToReverse, reverseEdges, makeAcyclic,
} from '../src/cycleRemoval.js';
import { assignLevelsByPeeling } from '../src/layerAssignment.js';
import {
  setInTree, addBothEnds, growTightTree, seedTightTree, buildTightTree,
  cutValueAndTailSegment, findNegativeCutEdge, normaliseLevels, optimiseLayering,
  layerComponent, assignLevelsToComponents,
} from '../src/networkSimplex.js';
import { kCores, pageRank } from '../src/nodeRanking.js';
import { mergeTwins } from '../src/twinMerging.js';
import { inferEdgeDirections } from '../src/edgeDirection.js';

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
  // An arrowhead anywhere in the bundle overrides every bare link, however many there are.
  const [dominated] = inferEdgeDirections([{
    id: 'e', id1: 'a', id2: 'b', links: [bareLink(), bareLink(), { sign: -1, a2: true }],
  }]);
  assert.strictEqual(dominated.head, 'a', 'the single arrow wins outright');
  assert.strictEqual(dominated.directionInferred, false);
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
  // The caller's `levels` object is written into, not replaced, and pre-existing keys survive -- which is
  // how `assignLevelsToComponents` accumulates one shared map across every component.
  const levels = { untouched: 99 };
  assignLevelsByPeeling({ a: [] }, levels);
  assert.deepStrictEqual(levels, { untouched: 99, a: 0 });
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
  // Early return: when the first non-empty level is the LAST one there is nothing below to order against,
  // so the caller's own array comes straight back by identity.
  const levels = [{ vertices: [], edges: [] }, { vertices: ['a'], edges: [] }];
  assert.strictEqual(reduceCrossingsBySweeping(levels, byId(item('a')), 0, 'ascending'), levels);
  assert.deepStrictEqual(levels[1].vertices, ['a'], 'and untouched');
}
{
  // DEVIATION PINNED. An empty `levels` array throws instead of returning early -- the early return only
  // catches "first non-empty level is the last", and with nothing at all `seedLevel` is 0 while
  // `working.length - 1` is -1. Not corrected: a guard would invent behaviour for an input the artifact
  // never handles.
  assert.throws(() => reduceCrossingsBySweeping([], {}, 0, 'ascending'), TypeError);
  // Same for a levels array whose every level is empty.
  assert.throws(
    () => reduceCrossingsBySweeping([{ vertices: [], edges: [] }, { vertices: [], edges: [] }], {}, 0, 'ascending'),
    TypeError,
  );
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
  assert.ok(group.r > 0, 'and it has a usable radius');
  // Link counts accumulate into the pseudo-node.
  assert.strictEqual(group.lc, 2);

  // The two edges collapse into ONE, carrying the summed link count and the largest arrow size -- the
  // group edge has to be drawn thick enough for everything it now stands for.
  assert.strictEqual(edges.length, 3, 'the originals are kept, one merged edge appended');
  const merged = edges[2];
  assert.strictEqual(merged.numLinks, 7, '2 + 5');
  assert.strictEqual(merged.arrowSize, 7, 'the maximum, not the sum');
  assert.deepStrictEqual([merged.id1, merged.id2].sort(), ['p', groupId].sort());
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

// --- nodeRanking: PageRank ------------------------------------------------------------------------
/*
 * `pageRank` seeds its power iteration RANDOMLY -- a uniform start is a fixed point of some symmetric
 * graphs, so it would fail to separate nodes at all. That means the results below are converged rather
 * than exact, and every equality is asserted within a tolerance. The sum is the exception: it is forced by
 * the final renormalisation, so it holds to floating-point precision.
 */

/** A model exposing just the three seams `pageRank` uses. */
function rankModel(nodes, links) {
  const byLinkId = {};
  links.forEach((link) => { byLinkId[link.id] = link; });
  return {
    eachNode: (_opts, visit) => nodes.forEach(visit),
    eachLink: (_opts, visit) => links.forEach(visit),
    getLinks: () => byLinkId,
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

console.log('suite-layered-layout: all assertions passed');
