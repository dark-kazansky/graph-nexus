/**
 * Persisted suite for `src/adjacencyGraph.js` (4 importers).
 *
 * This is the CSR graph that `graphTraversal.js`, `graphMetrics.js` and `enclosingCircle.js` all consume, and
 * whose contract their suites reproduce with hand-written doubles. Pinning the real thing here is what makes
 * those doubles trustworthy -- if this suite and one of theirs disagree, the double has drifted.
 *
 * Five behaviours carry the module and every one of them looks like a bug until you see why it is load-bearing:
 *
 *  1. **`bufferIndex` means two different things depending on when you read it.** During insertion it
 *     accumulates degrees; `buildAdjacency` converts it in place to CSR start offsets by a prefix sum. There is
 *     no second array and no flag saying which phase you are in. The suite asserts both readings of the same
 *     buffer so the in-place conversion cannot be "clarified" into a copy without a failure.
 *  2. **Invalid and duplicate edges are voided, not rejected.** They become `REMOVED` in `pairs` and are
 *     counted in `badIncidence`. Edge ids of surviving edges never shift, which is the whole point -- callers
 *     hold edge ids across the build.
 *  3. **`rawPairs()` does not trigger the lazy build.** So `rewriteEdges`, which rewrites `pairs` during
 *     `buildAdjacency`, is invisible to a caller who only reads `rawPairs()`. The suite reads it on both sides
 *     of an explicit `buildAdjacency()` to pin that the swap is genuinely deferred.
 *  4. **The `selfLoops` QUIRK: the flag only works on a directed graph** -- and the undirected case leaves the
 *     structure self-inconsistent. See the dedicated section; this is the sharpest finding in the module.
 *  5. **`SubgraphBuilder` hands out views into shared scratch and a LAZY pair iterator.** The views turn out to
 *     be safe (disjoint, monotonically advancing ranges) but the lazy iterator is not, because it reads `vInv`
 *     at drain time and `vInv` is cleared on the next step. The suite pins the actual hazard rather than the
 *     one the doc comment warns about.
 *
 * Fixtures avoid round numbers where a term could cancel: the path graph uses distinct degrees per vertex so a
 * prefix-sum mutant cannot land on the right answer, and the `rewriteEdges` fixture has an asymmetric degree
 * profile (1/3/1/1) so the orientation swap is observable.
 *
 * Every expectation below is transcribed from probed behaviour of this port, never arithmetic done in-head.
 *
 * Run: node core-adjacency-graph.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { AdjacencyGraph, SubgraphBuilder } from '../src/graph-core/adjacencyGraph.js';
import { REMOVED } from '../src/graph-core/graphTraversal.js';
import { fromArray } from '../src/core/lazyIterators.js';

/** Builds a graph from an edge list. `V` is explicit because out-of-range edges are a tested case. */
const graphOf = (edges, { directed = false, selfLoops = false, rewriteEdges = false, V } = {}) => {
  const graph = new AdjacencyGraph(directed ? 'd' : 'u', selfLoops, rewriteEdges);
  graph.build(fromArray(edges), V ?? Math.max(-1, ...edges.flat()) + 1);
  return graph;
};
/** Drains a cursor over one vertex, returning the degree `reset` reported and the values yielded. */
const spanOf = (cursor, vertex) => {
  const degree = cursor.reset(vertex);
  const values = [];
  for (let step = cursor.next(); !step.done; step = cursor.next()) values.push(step.value);
  return { degree, values };
};
/** Drains a triple iterator, copying each value, since the module reuses one output array. */
const drainTriples = iterator => {
  const out = [];
  for (let step = iterator.next(); !step.done; step = iterator.next()) out.push([...step.value]);
  return out;
};

// --- CSR layout: offsets, neighbours, incidence ----------------------------------------------------
{
  // Path 0-1-2. Degrees are 1/2/1, deliberately not uniform, so the prefix sum has to be right.
  const graph = graphOf([[0, 1], [1, 2]]);
  assert.strictEqual(graph.countVertices(), 3);
  assert.strictEqual(graph.countEdges(), 2);

  // Before the build, `bufferIndex` holds DEGREES. Reading it here is the documented first meaning.
  assert.deepStrictEqual([...graph.bufferIndex], [1, 2, 1, 0], 'pre-build: degrees, with a spare slot');
  graph.buildAdjacency();
  // After the build, the SAME buffer holds start offsets, with a total in the final slot.
  assert.deepStrictEqual([...graph.bufferIndex], [0, 1, 3, 4], 'post-build: CSR start offsets + total');

  const adjacency = graph.adjacency();
  assert.deepStrictEqual(spanOf(adjacency, 0), { degree: 1, values: [1] });
  assert.deepStrictEqual(spanOf(adjacency, 1), { degree: 2, values: [0, 2] }, 'both directions stored');
  assert.deepStrictEqual(spanOf(adjacency, 2), { degree: 1, values: [1] });

  // `incidence` is the parallel array: same slots, edge ids instead of neighbours.
  const incidence = graph.incidence();
  assert.deepStrictEqual(spanOf(incidence, 0).values, [0]);
  assert.deepStrictEqual(spanOf(incidence, 1).values, [0, 1], 'v1 is reached by both edges');
  assert.deepStrictEqual(spanOf(incidence, 2).values, [1]);

  // `isAdjacent` returns the connecting EDGE ID, so 0 is a hit, not a miss. A truthiness test here breaks.
  assert.strictEqual(graph.isAdjacent(0, 1), 0, 'edge id 0 -- falsy, but a hit');
  assert.strictEqual(graph.isAdjacent(1, 2), 1);
  assert.strictEqual(graph.isAdjacent(0, 2), -1, 'not adjacent');
  assert.strictEqual(graph.isAdjacent(1, 0), 0, 'symmetric when undirected');

  assert.strictEqual(graph.source(0), 0);
  assert.strictEqual(graph.target(0), 1);
  assert.ok(graph.containsEdge(0) && graph.containsEdge(1));
  assert.ok(!graph.containsEdge(2) && !graph.containsEdge(-1), 'edge range is half-open');
  assert.ok(graph.containsVertex(2) && !graph.containsVertex(3) && !graph.containsVertex(-1));
  assert.strictEqual(graph.countInvalidIncidence(), 0, 'a clean graph voids nothing');
}
{
  // Directed stores ONE direction. The offsets shrink accordingly: `buildAdjacency` decrements the target's
  // degree for every edge, because a directed target needs no slot.
  const graph = graphOf([[0, 1], [1, 2]], { directed: true });
  graph.buildAdjacency();
  assert.deepStrictEqual([...graph.bufferIndex], [0, 1, 2, 2], 'one slot per edge, not two');
  const adjacency = graph.adjacency();
  assert.deepStrictEqual(spanOf(adjacency, 0), { degree: 1, values: [1] });
  assert.deepStrictEqual(spanOf(adjacency, 1), { degree: 1, values: [2] }, 'no back-edge to 0');
  assert.deepStrictEqual(spanOf(adjacency, 2), { degree: 0, values: [] });
  assert.strictEqual(graph.isAdjacent(1, 0), -1, 'asymmetric when directed');
}

// --- The `selfLoops` QUIRK -------------------------------------------------------------------------
// Faithful to the artifact. `selfLoops` is checked in `insertEdge`, which is direction-agnostic, but the
// second barrier is `placeInBucket`'s duplicate check -- and an UNDIRECTED self-loop is placed twice, so its
// second placement finds itself already in the bucket and is rejected as a duplicate.
//
// The consequence is worse than a miscount: `fillAdjacency` voids the edge in `pairs`, but `compactBuckets`
// only removes slots whose `adjacency[slot] < 0`, and the loop's slot holds vertex 0, which is `>= 0`. So the
// slot SURVIVES. The graph then reports a neighbour for an edge it also reports as removed.
{
  const undirected = graphOf([[0, 0]], { selfLoops: true, V: 1 });
  assert.strictEqual(undirected.countInvalidIncidence(), 1, 'counted bad DESPITE selfLoops: true');
  assert.deepStrictEqual([...undirected.rawPairs()], [REMOVED, REMOVED], 'voided in pairs');
  assert.strictEqual(undirected.source(0), REMOVED);
  assert.strictEqual(undirected.target(0), REMOVED);
  // ...and yet:
  assert.deepStrictEqual(
    spanOf(undirected.adjacency(), 0), { degree: 1, values: [0] },
    'QUIRK: the loop survives in adjacency because compactBuckets keeps any slot >= 0',
  );
  assert.strictEqual(undirected.isAdjacent(0, 0), 0, 'QUIRK: still reported adjacent to itself');

  // Directed is the case the flag actually serves: placed once, so nothing is rejected.
  const directed = graphOf([[0, 0]], { directed: true, selfLoops: true, V: 1 });
  assert.strictEqual(directed.countInvalidIncidence(), 0, 'directed self-loop is clean');
  assert.deepStrictEqual([...directed.rawPairs()], [0, 0], 'and retained in pairs');
  assert.deepStrictEqual(spanOf(directed.adjacency(), 0), { degree: 1, values: [0] });

  // With the flag off, the loop is voided at INSERT time, before any bucket is involved.
  const disallowed = graphOf([[0, 0]], { V: 1 });
  assert.strictEqual(disallowed.badIncidence, 1, 'counted before any build');
  assert.strictEqual(disallowed.buffers, null, 'insertEdge does not build');
  assert.deepStrictEqual([...disallowed.rawPairs()], [REMOVED, REMOVED]);
  assert.deepStrictEqual(
    spanOf(disallowed.adjacency(), 0), { degree: 0, values: [] },
    'no slot was ever claimed, so nothing survives -- unlike the selfLoops: true case above',
  );
}

// --- Voiding: duplicates, out-of-range, and edge-id stability -------------------------------------
{
  // A duplicate is caught in the bucket, so it costs a build.
  const graph = graphOf([[0, 1], [0, 1]]);
  assert.strictEqual(graph.badIncidence, 0, 'insertEdge accepts both -- it only range-checks');
  assert.strictEqual(graph.countInvalidIncidence(), 1, 'the second is rejected during the build');
  assert.deepStrictEqual([...graph.rawPairs()], [0, 1, REMOVED, REMOVED], 'the LATER one is voided');
  assert.deepStrictEqual(spanOf(graph.adjacency(), 0), { degree: 1, values: [1] },
    'compactBuckets squeezed out the hole');
  assert.deepStrictEqual([...graph.bufferIndex], [0, 1, 2], 'offsets adjusted down by the hole count');
}
{
  // Out-of-range is caught at insert. Note edge 0 is voided but edge 1 keeps id 1 -- ids never shift.
  const graph = graphOf([[0, 5], [0, 1]], { V: 2 });
  assert.strictEqual(graph.badIncidence, 1, 'rejected without a build');
  assert.deepStrictEqual([...graph.rawPairs()], [REMOVED, REMOVED, 0, 1]);
  assert.strictEqual(graph.isAdjacent(0, 1), 1, 'the survivor is still edge id 1');
  // The build must NOT re-count an edge that insertion already voided. `fillAdjacency` skips REMOVED pairs
  // up front; without that skip, `offsets[-1]` is `undefined`, placement fails, and the void is counted twice.
  assert.strictEqual(graph.countInvalidIncidence(), 1, 'still 1 after the build -- not double-counted');

  const negative = graphOf([[-1, 0]], { V: 2 });
  assert.strictEqual(negative.badIncidence, 1, 'negative endpoints too');
  assert.strictEqual(negative.countInvalidIncidence(), 1, 'and not re-counted by the build');
}
{
  // The range check is half-open on BOTH endpoints. A vertex id exactly equal to V is the off-by-one that a
  // `<=` would let through, and it would then index one past the end of the offset table.
  const asSource = graphOf([[2, 0], [0, 1]], { V: 2 });
  assert.strictEqual(asSource.badIncidence, 1, 'source === V is out of range');
  assert.deepStrictEqual([...asSource.rawPairs()], [REMOVED, REMOVED, 0, 1]);
  const asTarget = graphOf([[0, 2], [0, 1]], { V: 2 });
  assert.strictEqual(asTarget.badIncidence, 1, 'target === V is out of range');
  assert.deepStrictEqual([...asTarget.rawPairs()], [REMOVED, REMOVED, 0, 1]);
  // The largest legal id is V - 1.
  const legal = graphOf([[1, 0]], { V: 2 });
  assert.strictEqual(legal.badIncidence, 0, 'V - 1 is in range');
}

// --- The lazy build -------------------------------------------------------------------------------
{
  const graph = graphOf([[0, 1], [1, 2]]);
  assert.strictEqual(graph.buffers, null, 'nothing built by build()');
  // These accessors deliberately do NOT build -- they read `pairs`, which insertion already populated.
  graph.rawPairs(); graph.source(0); graph.target(0); graph.countVertices(); graph.countEdges();
  graph.containsEdge(0); graph.containsVertex(0);
  assert.strictEqual(graph.buffers, null, 'raw accessors stay lazy');
  // These do.
  assert.strictEqual(graph.countInvalidIncidence(), 0);
  assert.notStrictEqual(graph.buffers, null, 'countInvalidIncidence forces the build');
}
{
  // Idempotent, and specifically it must not re-run the prefix sum, which would corrupt the offsets.
  const graph = graphOf([[0, 1], [1, 2]]);
  graph.buildAdjacency();
  const offsets = [...graph.bufferIndex];
  const buffers = graph.buffers;
  graph.buildAdjacency();
  assert.deepStrictEqual([...graph.bufferIndex], offsets, 'offsets unchanged by a second build');
  assert.strictEqual(graph.buffers, buffers, 'and the buffers are not reallocated');
}
{
  // `initialize` returns the graph to the pre-build phase. The fixture must arrive here with a NON-ZERO
  // `badIncidence` -- the duplicate supplies one -- or the reset assertion below cannot fail.
  const graph = graphOf([[0, 1], [0, 1]]);
  graph.buildAdjacency();
  assert.strictEqual(graph.badIncidence, 1, 'precondition: something to reset');
  graph.initialize(5, 2);
  assert.strictEqual(graph.countVertices(), 5);
  assert.strictEqual(graph.countEdges(), 2);
  assert.strictEqual(graph.buffers, null, 'buffers dropped');
  assert.strictEqual(graph.badIncidence, 0, 'and the bad count reset');
  assert.deepStrictEqual([...graph.bufferIndex], [0, 0, 0, 0, 0, 0], 'V + 1 slots, zeroed');
  assert.deepStrictEqual([...graph.rawPairs()], [REMOVED, REMOVED, REMOVED, REMOVED], '2E slots, voided');
}

// --- `rewriteEdges` -------------------------------------------------------------------------------
// Orients each edge so its source is the higher-degree endpoint, which shortens probing. It happens inside
// `buildAdjacency` while `bufferIndex` still holds degrees -- so it is INVISIBLE until the build runs.
{
  // Degrees here are 1/3/1/1, so edge [0,1] is the one that gets flipped and [1,2]/[1,3] are already oriented.
  const edges = [[0, 1], [1, 2], [1, 3]];
  for (const directed of [false, true]) {
    const plain = graphOf(edges, { directed });
    plain.buildAdjacency();
    assert.deepStrictEqual([...plain.rawPairs()], [0, 1, 1, 2, 1, 3], `rewrite off, directed=${directed}`);

    const rewritten = graphOf(edges, { directed, rewriteEdges: true });
    assert.deepStrictEqual(
      [...rewritten.rawPairs()], [0, 1, 1, 2, 1, 3],
      `rewrite=true is NOT yet applied before the build, directed=${directed}`,
    );
    rewritten.buildAdjacency();
    assert.deepStrictEqual(
      [...rewritten.rawPairs()], [1, 0, 1, 2, 1, 3],
      `edge 0 flipped to the higher-degree source, directed=${directed}`,
    );
  }
}

// --- `iterateAdjacentPairs` -----------------------------------------------------------------------
{
  const graph = graphOf([[0, 1], [0, 1], [1, 2]]);   // edge 1 is a duplicate and gets voided
  assert.deepStrictEqual(
    drainTriples(graph.iterateAdjacentPairs(false)), [[0, 1, 0], [1, 2, 2]],
    'voided edges skipped, and edge 2 keeps its ORIGINAL id',
  );
  assert.deepStrictEqual(
    drainTriples(graph.iterateAdjacentPairs(true)), [[0, 1, 0], [REMOVED, REMOVED, 1], [1, 2, 2]],
    'includeInvalid keeps the void in the stream, positionally',
  );
  // An edgeless graph short-circuits before the build -- which is why this does not throw on null buffers.
  const empty = new AdjacencyGraph('u');
  assert.deepStrictEqual(drainTriples(empty.iterateAdjacentPairs(false)), []);
  assert.strictEqual(empty.buffers, null, 'and it stayed lazy');
}

// --- `build` and `buildKeyed` --------------------------------------------------------------------
{
  // `buildKeyed` inserts as the caller drains, yielding [edgeId, key] so the caller can index by its own key.
  const graph = new AdjacencyGraph('u');
  const keyed = graph.buildKeyed(fromArray([[0, 1, 'kA'], [1, 2, 'kB']]), 3);
  assert.strictEqual(keyed.start, 0);
  assert.strictEqual(keyed.end, 2, 'end is the triple count, exposed before any draining');
  assert.deepStrictEqual(drainTriples(keyed), [[0, 'kA'], [1, 'kB']], 'edge ids assigned in order');
  // Only after draining is the graph populated -- the insertion is driven by the consumer.
  assert.deepStrictEqual(spanOf(graph.adjacency(), 1), { degree: 2, values: [0, 2] });
}
{
  // The yielded pair is ONE reused array, like the rest of the module's iterators.
  const graph = new AdjacencyGraph('u');
  const keyed = graph.buildKeyed(fromArray([[0, 1, 'kA'], [1, 2, 'kB']]), 3);
  const first = keyed.next().value;
  const second = keyed.next().value;
  assert.strictEqual(first, second, 'same array object handed back');
  assert.deepStrictEqual([...first], [1, 'kB'], 'so the earlier value is gone');
}
{
  // `build` sizes itself from the iterator's `size`, which is why it can allocate up front.
  const graph = new AdjacencyGraph('u');
  graph.build(fromArray([[0, 1], [1, 2], [2, 3]]), 4);
  assert.strictEqual(graph.countEdges(), 3);
  assert.strictEqual(graph.countVertices(), 4);
  assert.deepStrictEqual([...graph.rawPairs()], [0, 1, 1, 2, 2, 3]);
}

// --- `isIncident` is not implemented -------------------------------------------------------------
{
  // Present in the artifact as a throwing stub. Kept so the class shape matches, and pinned so nobody
  // "implements" it on a guess about what it was meant to do.
  assert.throws(() => new AdjacencyGraph('u').isIncident(), /not impl/);
}

// --- SubgraphBuilder ----------------------------------------------------------------------------
// Parent: two triangles 0-1-2 and 3-4-5, joined by a bridge 2-3 (edge id 6).
const parentGraph = () => graphOf([[0, 1], [1, 2], [0, 2], [3, 4], [4, 5], [3, 5], [2, 3]], { V: 6 });
{
  const builder = new SubgraphBuilder(parentGraph());
  assert.strictEqual(builder.vInv.length, 6, 'membership map is sized to the PARENT vertex count');
  assert.ok([...builder.vInv].every(entry => entry === REMOVED), 'nobody is a member initially');
}
{
  const groups = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0, 1, 2]), fromArray([3, 4, 5])]));

  const [pairsA, subA] = groups.next().value;
  assert.deepStrictEqual([...subA.vs], [0, 1, 2]);
  // Edge order is per-member incidence order, not edge-id order: v0 is the source of edges 0 and 2, v1 of 1.
  assert.deepStrictEqual([...subA.es], [0, 2, 1], 'collected by walking each member, source end only');
  // Endpoints are re-expressed as subgraph-LOCAL indices; the third element stays the PARENT edge id.
  assert.deepStrictEqual(drainTriples(pairsA), [[0, 1, 0], [0, 2, 2], [1, 2, 1]]);

  const [pairsB, subB] = groups.next().value;
  assert.deepStrictEqual([...subB.vs], [3, 4, 5]);
  assert.deepStrictEqual([...subB.es], [3, 5, 4]);
  // Local indices restart at 0 for the second group even though parent vertices are 3/4/5.
  assert.deepStrictEqual(drainTriples(pairsB), [[0, 1, 3], [0, 2, 5], [1, 2, 4]]);

  assert.ok(groups.next().done);
  // The bridge, edge 6, appears in NEITHER subgraph: an induced subgraph keeps only internal edges.
  assert.ok(![...subA.es, ...subB.es].includes(6), 'bridge excluded from both');
}
{
  // Each undirected edge is captured exactly once, from its SOURCE end. From the target end,
  // `parent.target(edgeId)` equals the vertex being walked, so the `vertex !== other` guard drops it.
  // That is the dedup mechanism, and it is why the count is 3 and not 6 for a triangle.
  const [, sub] = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0, 1, 2])])).next().value;
  assert.strictEqual(sub.es.length, 3, 'a triangle yields 3 edges, not 6');
}
{
  // `keepEdge` filters by parent edge id.
  const [, sub] = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0, 1, 2])]), edgeId => edgeId !== 1).next().value;
  assert.deepStrictEqual([...sub.es], [0, 2], 'edge 1 filtered out');
}
{
  // A singleton group has a member but no internal edge.
  const [pairs, sub] = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0])])).next().value;
  assert.deepStrictEqual([...sub.vs], [0]);
  assert.deepStrictEqual([...sub.es], []);
  assert.deepStrictEqual(drainTriples(pairs), []);
}
{
  // `vInv` is reused across steps, and only the PREVIOUS group's marks are retired. Overlapping and repeated
  // groups are where a sloppy reset shows up: group 2 shares vertex 1 with group 1, and group 3 repeats
  // group 1 exactly. If stale marks leaked, group 2 would pick up edge 0.
  const groups = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0, 1]), fromArray([1, 2]), fromArray([0, 1])]));
  const seen = [];
  for (let step = groups.next(); !step.done; step = groups.next()) {
    const [, sub] = step.value;
    seen.push([[...sub.vs], [...sub.es]]);
  }
  assert.deepStrictEqual(seen, [[[0, 1], [0]], [[1, 2], [1]], [[0, 1], [0]]]);
}
{
  // `induceAll` is `induceFrom` over a grouping's groups. The grouping is doubled to the two methods it uses,
  // and the group HANDLES (10, 20) are deliberately not indices, so a mutant that passes the wrong thing to
  // `iterateGroup` cannot accidentally work.
  const grouping = {
    iterateGroups: () => fromArray([10, 20]),
    iterateGroup: handle => fromArray(handle === 10 ? [0, 1, 2] : [3, 4, 5]),
  };
  const groups = new SubgraphBuilder(parentGraph()).induceAll(grouping);
  const seen = [];
  for (let step = groups.next(); !step.done; step = groups.next()) {
    const [, sub] = step.value;
    seen.push([[...sub.vs], [...sub.es]]);
  }
  assert.deepStrictEqual(seen, [[[0, 1, 2], [0, 2, 1]], [[3, 4, 5], [3, 5, 4]]],
    'same result as the equivalent induceFrom');
}
{
  // The scratch-buffer contract, measured rather than assumed.
  //
  // The doc comment says the returned arrays are "only valid until the next step". For `vs`/`es` that is
  // stricter than reality: the ranges advance monotonically and never overlap, so an earlier view keeps its
  // contents. What genuinely goes stale is the LAZY pair iterator, which reads `vInv` at drain time.
  const groups = new SubgraphBuilder(parentGraph())
    .induceFrom(fromArray([fromArray([0, 1, 2]), fromArray([3, 4, 5])]));
  const [lazyPairs, subA] = groups.next().value;
  const [, subB] = groups.next().value;

  assert.strictEqual(subA.vs.buffer, subB.vs.buffer, 'both views share one scratch buffer');
  assert.deepStrictEqual([...subA.vs], [0, 1, 2], 'but the earlier view is NOT clobbered -- disjoint ranges');
  assert.deepStrictEqual([...subA.es], [0, 2, 1]);

  // Drained late, after advancing: the parent edge ids survive but the local indices are gone, because
  // group A's membership marks were retired when group B was induced.
  assert.deepStrictEqual(
    drainTriples(lazyPairs), [[REMOVED, REMOVED, 0], [REMOVED, REMOVED, 2], [REMOVED, REMOVED, 1]],
    'THE real hazard: local indices read from a cleared vInv',
  );
}

console.log('MODULE: all assertions passed');
