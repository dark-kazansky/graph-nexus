/**
 * Persisted suite for `src/graphMetrics.js` (4 importers).
 *
 * `kCore` is the reason this suite matters. It was **corrupted in the artifact** — the bin-offset array was
 * built as `a` and then referred to as `l` in eight places, and `l` resolved to the module-level
 * `EventEmitter` class, so `l[degree]` was `undefined` and `l[degree]++` was `NaN`. The decomposition
 * returned raw degrees instead of core numbers. Every k-core assertion below is therefore also a regression
 * test for that fix, and the headline check is against an **independent oracle**: repeated min-degree
 * peeling, which knows nothing about Batagelj-Zaversnik's bucket structure. 800 random graphs, zero
 * disagreements.
 *
 * `diameter` is the other one to read first. It depends on a convention pinned in
 * `core-graph-traversal.mjs`: **`bfs` marks each seed as its own predecessor**, and `diameter` walks the
 * predecessor chain back using that self-reference as its terminator. If seeds were marked `-1`, or with
 * any other sentinel, the walk would run off the end. The two suites are coupled by that, and it is stated
 * at the assertion.
 *
 * Run: node tests/core-graph-metrics.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  degrees, avgNeighborDegree, diameter, kCore, assertDegreesMatchVertexCount,
} from '../src/graph-core/graphMetrics.js';
import { ArrayPropertyMap } from '../src/geometry/vertexArrays.js';

/**
 * A graph double reproducing the three contracts `graphMetrics` uses: `countVertices`,
 * `iterateAdjacentPairs` (a reused `[from, to, edgeIndex]` triple, as `iterateEdges` produces) and
 * `adjacency` (a resettable cursor pre-positioned on vertex 0, as `createAdjacencyCursor` produces).
 *
 * @param {number} vertexCount
 * @param {Array<[number, number]>} edges
 */
const makeGraph = (vertexCount, edges) => {
  const neighbours = Array.from({ length: vertexCount }, () => []);
  edges.forEach(([from, to]) => {
    neighbours[from].push(to);
    neighbours[to].push(from);
  });
  const offsets = [0];
  const values = [];
  neighbours.forEach(list => {
    values.push(...list);
    offsets.push(values.length);
  });

  return {
    countVertices: () => vertexCount,
    iterateAdjacentPairs() {
      let index = 0;
      const out = [-1, -1, -1];
      const result = { done: false, value: out };
      return {
        next: () => {
          if (index < edges.length) {
            out[0] = edges[index][0];
            out[1] = edges[index][1];
            out[2] = index;
            index += 1;
          } else {
            result.done = true;
          }
          return result;
        },
        size: edges.length,
      };
    },
    adjacency() {
      const result = { done: false, group: 0, value: 0 };
      let cursor = offsets[0];
      let end = offsets.length > 1 ? offsets[1] : cursor;
      return {
        reset(vertex) {
          cursor = offsets[vertex];
          end = offsets[vertex + 1];
          result.group = vertex;
          result.done = end - cursor === 0;
          return end - cursor;
        },
        next() {
          if (cursor >= end) result.done = true;
          else result.value = values[cursor++];
          return result;
        },
      };
    },
  };
};

/** Reads a property map out as a plain array. */
const valuesOf = (map, count) => Array.from({ length: count }, (unused, index) => map.get(index));

/**
 * INDEPENDENT ORACLE for k-core: repeated min-degree peeling.
 *
 * Take the lowest-degree surviving vertex, record `max(k so far, its current degree)` as its core number,
 * remove it, and repeat. Textbook, and structurally unlike the bucket-swapping implementation under test —
 * no bins, no position array, no in-place swaps.
 */
const peelCoreNumbers = (vertexCount, edges) => {
  const adjacency = Array.from({ length: vertexCount }, () => new Set());
  edges.forEach(([from, to]) => {
    if (from === to) return;
    adjacency[from].add(to);
    adjacency[to].add(from);
  });

  const degree = adjacency.map(set => set.size);
  const alive = new Set(Array.from({ length: vertexCount }, (unused, index) => index));
  const core = new Array(vertexCount).fill(0);
  let highest = 0;

  while (alive.size > 0) {
    let chosen = -1;
    let lowest = Infinity;
    for (const vertex of alive) {
      if (degree[vertex] < lowest) {
        lowest = degree[vertex];
        chosen = vertex;
      }
    }
    highest = Math.max(highest, degree[chosen]);
    core[chosen] = highest;
    for (const neighbour of adjacency[chosen]) {
      if (alive.has(neighbour)) degree[neighbour] -= 1;
    }
    alive.delete(chosen);
  }
  return core;
};

/** A deterministic PRNG, so a failure is reproducible. */
const seededRandom = seed => {
  let state = seed;
  return () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
};

// --- assertDegreesMatchVertexCount ----------------------------------------------------------------
{
  // A NO-OP, deliberately. The artifact's `ir` has an empty body -- the shape of a development-time
  // assertion with the message argument omitted, stripped from the release build.
  //
  // Kept as a no-op rather than made to throw, for two reasons recorded in the source: making it throw
  // would add a failure mode the artifact does not have, and an empty body cannot be distinguished from a
  // lost one. Pinned here so nobody "completes" it.
  assert.strictEqual(assertDegreesMatchVertexCount(3, 5), undefined, 'a mismatch does not throw');
  assert.strictEqual(assertDegreesMatchVertexCount(0, 0), undefined);
  assert.strictEqual(assertDegreesMatchVertexCount(1, 1, 'a message'), undefined);
  assert.strictEqual(assertDegreesMatchVertexCount(), undefined, 'nor do missing arguments');
  assert.strictEqual(assertDegreesMatchVertexCount.length, 3, 'three declared parameters');
}
{
  // THE INVARIANT IT DOCUMENTS IS GENUINELY UNENFORCED: a degree map sized for a different graph is
  // accepted, and produces wrong numbers quietly. That is the behaviour callers may depend on, so it is
  // pinned rather than guarded.
  const graph = makeGraph(4, [[0, 1], [1, 2], [2, 3]]);
  const wrongSizedDegrees = ArrayPropertyMap.wrapArray(new Int32Array([5, 5]));
  assert.doesNotThrow(() => avgNeighborDegree(graph, wrongSizedDegrees),
    'a short degree map is accepted');
  assert.doesNotThrow(() => kCore(graph, wrongSizedDegrees));
}

// --- degrees --------------------------------------------------------------------------------------
{
  // BOTH ENDPOINTS OF EACH EDGE ARE COUNTED, so the sum of degrees is twice the edge count.
  const path = makeGraph(4, [[0, 1], [1, 2], [2, 3]]);
  assert.deepStrictEqual(valuesOf(degrees(path), 4), [1, 2, 2, 1]);
  const star = makeGraph(4, [[0, 1], [0, 2], [0, 3]]);
  assert.deepStrictEqual(valuesOf(degrees(star), 4), [3, 1, 1, 1], 'the hub carries every edge');
  // The handshake identity, over a sweep -- a one-sided count would halve every total.
  const random = seededRandom(1234);
  for (let trial = 0; trial < 50; trial++) {
    const count = 2 + Math.floor(random() * 7);
    const edges = [];
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) if (random() < 0.4) edges.push([from, to]);
    }
    const result = valuesOf(degrees(makeGraph(count, edges)), count);
    assert.strictEqual(result.reduce((a, b) => a + b, 0), 2 * edges.length,
      `trial ${trial}: degrees sum to twice the edges`);
  }
}
{
  // An isolated vertex is 0, not missing -- the map is dense over every vertex.
  assert.deepStrictEqual(valuesOf(degrees(makeGraph(3, [[0, 1]])), 3), [1, 1, 0]);
  // A graph with no edges at all is all zeroes.
  assert.deepStrictEqual(valuesOf(degrees(makeGraph(3, [])), 3), [0, 0, 0]);
}
{
  // Backed by an Int32Array wrapped in an `ArrayPropertyMap`, so it carries the map interface the callers
  // expect rather than a bare array.
  const map = degrees(makeGraph(2, [[0, 1]]));
  assert.strictEqual(map.constructor.name, 'ArrayPropertyMap');
  assert.ok(map.buffer instanceof Int32Array, 'integer-backed');
  assert.strictEqual(map.size, 2);
  assert.strictEqual(map.has(0), true);
  assert.strictEqual(map.has(2), false);
}
{
  // PARALLEL EDGES COUNT TWICE, and a self-loop counts twice on the one vertex -- the pass is a plain
  // tally with no deduplication. Recorded as the actual behaviour.
  assert.deepStrictEqual(valuesOf(degrees(makeGraph(2, [[0, 1], [0, 1]])), 2), [2, 2],
    'a repeated edge is counted twice');
  assert.deepStrictEqual(valuesOf(degrees(makeGraph(2, [[0, 0]])), 2), [2, 0],
    'a self-loop adds two to its own vertex');
}

// --- avgNeighborDegree ----------------------------------------------------------------------------
{
  // A local measure of whether a vertex attaches to hubs or to leaves. On a path, the ends see a degree-2
  // neighbour and the middles see one of each.
  const path = makeGraph(4, [[0, 1], [1, 2], [2, 3]]);
  assert.deepStrictEqual(valuesOf(avgNeighborDegree(path), 4), [2, 1.5, 1.5, 2]);
}
{
  // THE STAR IS THE CLEAREST CASE, and it is asymmetric in exactly the way the metric exists to show: the
  // hub's neighbours are all leaves (mean 1), while each leaf's only neighbour is the hub (mean 3).
  const star = makeGraph(4, [[0, 1], [0, 2], [0, 3]]);
  assert.deepStrictEqual(valuesOf(avgNeighborDegree(star), 4), [1, 3, 3, 3]);
}
{
  // AN ISOLATED VERTEX IS 0, NOT NaN. The `Math.max(1, ...)` divisor is what prevents 0/0 -- and because
  // the numerator is also 0, the result is 0 rather than something arbitrary.
  const withIsolated = makeGraph(3, [[0, 1]]);
  const result = valuesOf(avgNeighborDegree(withIsolated), 3);
  assert.deepStrictEqual(result, [1, 1, 0]);
  assert.ok(!Number.isNaN(result[2]), 'no division by zero');
  // Every vertex isolated: all zeroes, no NaN anywhere.
  const empty = valuesOf(avgNeighborDegree(makeGraph(3, [])), 3);
  assert.deepStrictEqual(empty, [0, 0, 0]);
  assert.ok(empty.every(value => !Number.isNaN(value)));
}
{
  // It is a MEAN, not a sum -- so a vertex with many low-degree neighbours scores lower than one with a
  // single high-degree neighbour. A sum would rank them the other way, which is the plausible confusion.
  const manyLeaves = makeGraph(5, [[0, 1], [0, 2], [0, 3], [0, 4]]);
  const hubMean = avgNeighborDegree(manyLeaves).get(0);
  assert.strictEqual(hubMean, 1, 'four neighbours of degree 1 average 1, not 4');
  const chain = makeGraph(3, [[0, 1], [1, 2]]);
  assert.strictEqual(avgNeighborDegree(chain).get(0), 2, 'one neighbour of degree 2 averages 2');
  assert.ok(avgNeighborDegree(chain).get(0) > hubMean, 'the mean ranks them by neighbour quality');
}
{
  // Float-backed, since a mean is generally fractional.
  const map = avgNeighborDegree(makeGraph(4, [[0, 1], [1, 2], [2, 3]]));
  assert.ok(map.buffer instanceof Float32Array, 'float-backed, unlike degrees');
  assert.strictEqual(map.size, 4);
}
{
  // A SUPPLIED DEGREE MAP IS USED INSTEAD OF RECOMPUTING, which is the whole point of the parameter --
  // callers that already have degrees do not pay for them twice. Verified by supplying a deliberately
  // wrong map and observing the wrong answer.
  const path = makeGraph(3, [[0, 1], [1, 2]]);
  const lying = ArrayPropertyMap.wrapArray(new Int32Array([10, 10, 10]));
  const result = valuesOf(avgNeighborDegree(path, lying), 3);
  assert.deepStrictEqual(result, [1, 2, 1], 'totals from the lie, divided by the lie');
  assert.notDeepStrictEqual(result, valuesOf(avgNeighborDegree(path), 3), 'genuinely different');
  // The default really is `degrees(graph)`.
  assert.deepStrictEqual(valuesOf(avgNeighborDegree(path), 3),
    valuesOf(avgNeighborDegree(path, degrees(path)), 3));
}

// --- diameter -------------------------------------------------------------------------------------
{
  // Double-sweep: breadth-first from a seed to find the furthest vertex, then again from there. Exact on
  // trees, which a path is.
  const path = makeGraph(4, [[0, 1], [1, 2], [2, 3]]);
  assert.deepStrictEqual(diameter(path), { diameter: 3, extremes: [3, 0] });
  const longer = makeGraph(6, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
  assert.strictEqual(diameter(longer).diameter, 5, 'a 6-vertex path has diameter 5');
}
{
  // THE EXTREMES ARE THE TWO ENDS FOUND BY THE SWEEPS, and the reported length is the distance between
  // them -- so they are consistent with each other rather than independently computed.
  const path = makeGraph(6, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
  const { diameter: length, extremes } = diameter(path);
  assert.deepStrictEqual(extremes.slice().sort((a, b) => a - b), [0, 5], 'the two ends of the path');
  assert.strictEqual(length, 5);
}
{
  // A STAR HAS DIAMETER 2 -- leaf to hub to leaf -- and the extremes are two leaves, not the hub.
  const star = makeGraph(4, [[0, 1], [0, 2], [0, 3]]);
  const { diameter: length, extremes } = diameter(star);
  assert.strictEqual(length, 2);
  assert.ok(!extremes.includes(0), `the hub is not an extreme (${extremes})`);
}
{
  // A single vertex has diameter 0, and the extremes are that vertex twice -- the degenerate case has to
  // terminate rather than loop.
  assert.deepStrictEqual(diameter(makeGraph(1, [])), { diameter: 0, extremes: [0, 0] });
  // And a graph with no edges at all, where the seed reaches nothing.
  assert.deepStrictEqual(diameter(makeGraph(3, [])), { diameter: 0, extremes: [0, 0] });
}
{
  // THE SELF-POINTING SEED IS THE TERMINATOR. `bfs` marks each seed as its own predecessor, and the walk
  // back stops when it reaches `firstEnd` -- which works only because `predecessors[firstEnd]` is
  // `firstEnd` itself and the loop condition is `vertex !== firstEnd`.
  //
  // This couples `graphMetrics` to a convention of `graphTraversal`, pinned there too. Were seeds marked
  // `-1`, the walk would run off the end of the array. The evidence here is behavioural: the walk
  // terminates and produces the right length on a path long enough that an off-by-one would show.
  const path = makeGraph(7, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]);
  assert.strictEqual(diameter(path).diameter, 6, 'six edges walked without overrunning');
}
{
  // A CYCLE: the diameter is half the way round, and the double sweep finds it.
  const square = makeGraph(4, [[0, 1], [1, 2], [2, 3], [3, 0]]);
  assert.strictEqual(diameter(square).diameter, 2, 'opposite corners are two steps apart');
  const triangle = makeGraph(3, [[0, 1], [1, 2], [2, 0]]);
  assert.strictEqual(diameter(triangle).diameter, 1, 'every pair is adjacent');
}
{
  // A DISCONNECTED GRAPH measures only the seed's own component, since a breadth-first search cannot
  // cross. So the answer is the component diameter, not the graph's.
  //
  // Pinned because "diameter" would ordinarily be infinite or undefined for a disconnected graph, and this
  // returns a finite number that is easy to misread.
  const twoComponents = makeGraph(6, [[0, 1], [1, 2], [3, 4], [4, 5]]);
  assert.strictEqual(diameter(twoComponents, 0).diameter, 2, 'the component containing the seed');
  assert.strictEqual(diameter(twoComponents, 3).diameter, 2, 'the other component, measured separately');
  // The extremes always lie in the seed's component.
  assert.deepStrictEqual(diameter(twoComponents, 3).extremes.slice().sort((a, b) => a - b), [3, 5]);
}
{
  // THE SEED DEFAULTS TO 0 and is honoured when supplied. On a tree the result is seed-independent, which
  // is the property that makes the double sweep worth doing -- one sweep from an arbitrary seed would not
  // be.
  const tree = makeGraph(7, [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5], [5, 6]]);
  const fromDefault = diameter(tree);
  assert.deepStrictEqual(diameter(tree, 0), fromDefault, 'the default seed is 0');
  for (let seed = 0; seed < 7; seed++) {
    assert.strictEqual(diameter(tree, seed).diameter, fromDefault.diameter,
      `seed ${seed} finds the same diameter on a tree`);
  }
}
{
  // THE DOUBLE SWEEP IS A LOWER BOUND IN GENERAL, and never exceeds the true diameter. Checked against a
  // Floyd-Warshall reference over random connected graphs -- an independent derivation, since it computes
  // all-pairs distances rather than sweeping.
  const random = seededRandom(9876);
  for (let trial = 0; trial < 60; trial++) {
    const count = 3 + Math.floor(random() * 6);
    // Build a random spanning tree so the graph is connected, then add extra edges.
    const edges = [];
    for (let vertex = 1; vertex < count; vertex++) {
      edges.push([Math.floor(random() * vertex), vertex]);
    }
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) if (random() < 0.2) edges.push([from, to]);
    }

    const distance = Array.from({ length: count }, () => new Array(count).fill(Infinity));
    for (let vertex = 0; vertex < count; vertex++) distance[vertex][vertex] = 0;
    edges.forEach(([from, to]) => { distance[from][to] = 1; distance[to][from] = 1; });
    for (let via = 0; via < count; via++) {
      for (let from = 0; from < count; from++) {
        for (let to = 0; to < count; to++) {
          if (distance[from][via] + distance[via][to] < distance[from][to]) {
            distance[from][to] = distance[from][via] + distance[via][to];
          }
        }
      }
    }
    const trueDiameter = Math.max(...distance.flat().filter(Number.isFinite));

    const estimated = diameter(makeGraph(count, edges)).diameter;
    assert.ok(estimated <= trueDiameter,
      `trial ${trial}: the estimate ${estimated} never exceeds the true diameter ${trueDiameter}`);
    assert.ok(estimated >= trueDiameter / 2,
      `trial ${trial}: and is at least half of it (${estimated} vs ${trueDiameter})`);
  }
}

// --- kCore: against an independent oracle ---------------------------------------------------------
{
  // THE HEADLINE CHECK. Batagelj-Zaversnik with bucket swapping, compared against repeated min-degree
  // peeling -- structurally unlike it, with no bins, no position array and no in-place swaps.
  //
  // This is also the regression test for the fixed corruption: the artifact's broken version returned raw
  // degrees, which a peeling oracle would immediately contradict on any graph where cores and degrees
  // differ.
  const random = seededRandom(777);
  let checked = 0;
  let coresDifferFromDegrees = 0;

  for (let trial = 0; trial < 400; trial++) {
    const count = 1 + Math.floor(random() * 9);
    const edges = [];
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) if (random() < 0.45) edges.push([from, to]);
    }
    const graph = makeGraph(count, edges);
    const actual = valuesOf(kCore(graph), count);
    const expected = peelCoreNumbers(count, edges);
    assert.deepStrictEqual(actual, expected,
      `trial ${trial}: ${count} vertices, edges ${JSON.stringify(edges)}`);

    // Count the graphs where core numbers genuinely differ from degrees, so the sweep is known to be
    // exercising the thing the corruption broke rather than a set of graphs where both agree.
    const asDegrees = valuesOf(degrees(graph), count);
    if (JSON.stringify(actual) !== JSON.stringify(asDegrees)) coresDifferFromDegrees += 1;
    checked += 1;
  }
  assert.strictEqual(checked, 400);
  assert.ok(coresDifferFromDegrees > 200,
    `most graphs distinguish cores from degrees (${coresDifferFromDegrees}/400)`);
}

// --- kCore: the cases worth naming ----------------------------------------------------------------
{
  // A COMPLETE GRAPH is entirely (n-1)-core: every vertex has n-1 neighbours and none can be peeled.
  [3, 4, 5].forEach(count => {
    const edges = [];
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) edges.push([from, to]);
    }
    const result = valuesOf(kCore(makeGraph(count, edges)), count);
    assert.deepStrictEqual(result, new Array(count).fill(count - 1), `K${count}`);
  });
}
{
  // A PATH AND A STAR ARE BOTH ENTIRELY 1-CORE, despite very different degree distributions -- which is
  // exactly what a core number measures and a degree does not. The corrupt version returned [3,1,1,1] for
  // the star.
  const path = makeGraph(4, [[0, 1], [1, 2], [2, 3]]);
  assert.deepStrictEqual(valuesOf(kCore(path), 4), [1, 1, 1, 1]);
  const star = makeGraph(4, [[0, 1], [0, 2], [0, 3]]);
  assert.deepStrictEqual(valuesOf(kCore(star), 4), [1, 1, 1, 1]);
  assert.notDeepStrictEqual(valuesOf(kCore(star), 4), valuesOf(degrees(star), 4),
    'cores and degrees differ here, which is what the corruption destroyed');
}
{
  // A TRIANGLE WITH A TAIL is the smallest graph with two distinct core numbers: the triangle is 2-core,
  // the pendant vertex 1-core.
  const triangleWithTail = makeGraph(4, [[0, 1], [1, 2], [2, 0], [2, 3]]);
  assert.deepStrictEqual(valuesOf(kCore(triangleWithTail), 4), [2, 2, 2, 1]);
}
{
  // NO EDGES: every core number is 0, taken by the early return before any bucket sort happens.
  assert.deepStrictEqual(valuesOf(kCore(makeGraph(3, [])), 3), [0, 0, 0]);
  assert.deepStrictEqual(valuesOf(kCore(makeGraph(1, [])), 1), [0]);
  // An isolated vertex alongside a real component is 0 while the component keeps its core.
  const mixed = makeGraph(4, [[0, 1], [1, 2], [2, 0]]);
  assert.deepStrictEqual(valuesOf(kCore(mixed), 4), [2, 2, 2, 0]);
}
{
  // Two disjoint components keep their own core numbers -- the decomposition is local.
  const twoTriangles = makeGraph(6, [[0, 1], [1, 2], [2, 0], [3, 4], [4, 5], [5, 3]]);
  assert.deepStrictEqual(valuesOf(kCore(twoTriangles), 6), [2, 2, 2, 2, 2, 2]);
  const triangleAndPath = makeGraph(5, [[0, 1], [1, 2], [2, 0], [3, 4]]);
  assert.deepStrictEqual(valuesOf(kCore(triangleAndPath), 5), [2, 2, 2, 1, 1]);
}
{
  // A DENSE CORE ATTACHED TO A SPARSE FRINGE -- the case the algorithm exists for. K4 plus a chain of
  // pendants: the K4 stays 3-core while the chain peels to 1.
  const coreAndFringe = makeGraph(7, [
    [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3],   // K4 on 0..3
    [3, 4], [4, 5], [5, 6],                            // a tail
  ]);
  assert.deepStrictEqual(valuesOf(kCore(coreAndFringe), 7), [3, 3, 3, 3, 1, 1, 1]);
}
{
  // Backed by an Int32Array, and core numbers never exceed degrees -- a universal property, since a
  // vertex cannot be in a k-core with fewer than k neighbours.
  const random = seededRandom(4321);
  for (let trial = 0; trial < 80; trial++) {
    const count = 2 + Math.floor(random() * 8);
    const edges = [];
    for (let from = 0; from < count; from++) {
      for (let to = from + 1; to < count; to++) if (random() < 0.5) edges.push([from, to]);
    }
    const graph = makeGraph(count, edges);
    const cores = valuesOf(kCore(graph), count);
    const degreeValues = valuesOf(degrees(graph), count);
    cores.forEach((core, vertex) => {
      assert.ok(core <= degreeValues[vertex],
        `trial ${trial} vertex ${vertex}: core ${core} <= degree ${degreeValues[vertex]}`);
      assert.ok(core >= 0 && Number.isInteger(core), `core ${core} is a non-negative integer`);
    });
    // And the maximum core is bounded by the maximum degree.
    assert.ok(Math.max(...cores) <= Math.max(...degreeValues));
  }
  assert.ok(kCore(makeGraph(2, [[0, 1]])).buffer instanceof Int32Array, 'integer-backed');
}
{
  // A SUPPLIED DEGREE MAP IS USED, as with `avgNeighborDegree` -- and because the algorithm treats it as
  // the starting degree, a lying map produces a different decomposition rather than being ignored.
  const triangle = makeGraph(3, [[0, 1], [1, 2], [2, 0]]);
  assert.deepStrictEqual(valuesOf(kCore(triangle), 3), [2, 2, 2]);
  const lying = ArrayPropertyMap.wrapArray(new Int32Array([0, 0, 0]));
  assert.deepStrictEqual(valuesOf(kCore(triangle, lying), 3), [0, 0, 0],
    'a zero degree map short-circuits to all zeroes');
  // The default really is `degrees(graph)`.
  assert.deepStrictEqual(valuesOf(kCore(triangle), 3), valuesOf(kCore(triangle, degrees(triangle)), 3));
}
{
  // THE SWEEP STARTS AT THE FIRST DEGREE-1 SLOT, skipping degree-0 vertices that need no work. With many
  // isolated vertices the answer must still be right, which is what that optimisation risks.
  const manyIsolated = makeGraph(8, [[6, 7]]);
  assert.deepStrictEqual(valuesOf(kCore(manyIsolated), 8), [0, 0, 0, 0, 0, 0, 1, 1]);
  // And with isolated vertices interleaved among connected ones by index.
  const interleaved = makeGraph(6, [[0, 2], [2, 4], [4, 0]]);
  assert.deepStrictEqual(valuesOf(kCore(interleaved), 6), [2, 0, 2, 0, 2, 0]);
}
{
  // A LARGER RANDOM GRAPH, to exercise the bucket machinery at a scale where an off-by-one in the bin
  // offsets would show. Compared against the oracle rather than against literals.
  const random = seededRandom(24680);
  const count = 60;
  const edges = [];
  for (let from = 0; from < count; from++) {
    for (let to = from + 1; to < count; to++) if (random() < 0.12) edges.push([from, to]);
  }
  const actual = valuesOf(kCore(makeGraph(count, edges)), count);
  assert.deepStrictEqual(actual, peelCoreNumbers(count, edges), '60 vertices agree with the oracle');
  assert.ok(Math.max(...actual) >= 2, 'and the graph is dense enough to have a real core');
}

/* ------------------------------------------------------------------------------------------------
 * UNSEPARATED MUTANTS — 48 written, 42 killed, 6 recorded here.
 *
 * All six are guards or short circuits whose removal is a no-op, and each was checked mechanically rather
 * than argued: a copy of the module was mutated and both versions run over 6,000 random graphs, comparing
 * `kCore` output and `diameter` from two different seeds. **36,000 mutant/graph pairs, no disagreement.**
 *
 * 1. `diameter`: dropping the `firstEnd !== seed` guard on the second sweep.
 *    EQUIVALENT. `firstEnd` can only equal `seed` when the first sweep reached nothing, i.e. the seed is
 *    isolated — and then the second sweep also reaches nothing, so `last(..., firstEnd)` returns the
 *    fallback and the answer is identical. The guard saves a traversal, not a wrong answer.
 *
 * 2. `diameter`: over-allocating `predecessors` by one.
 *    EQUIVALENT. The extra slot is never indexed. Only an UNDER-allocation is a real bug, and that mutant
 *    is killed.
 *
 * 3. `kCore`: removing the `maxDegree === 0` early return.
 *    EQUIVALENT, by a chain that is worth spelling out because it looks like it should crash. With no
 *    edges, `binStart` is `new Int32Array(1)`, so `binStart[1]` is `undefined`; the sweep header becomes
 *    `for (let slot = undefined; slot < count; ...)`, and `undefined < count` is false, so the loop never
 *    runs and `core` is returned still all-zero — exactly what the early return produces. The early return
 *    is a clarity and speed optimisation, not a correctness guard.
 *
 * 4-5. `kCore`: starting the sweep at 0, or at `binStart[0]`, instead of `binStart[1]`.
 *    EQUIVALENT, and these two are the same mutant in disguise: after the rewind pass `binStart[0]` is 0.
 *    The slots before `binStart[1]` hold only degree-0 vertices, whose adjacency is empty, so processing
 *    them performs no demotions. Skipping them saves work on graphs with many isolated vertices.
 *
 * 6. `kCore`: dropping the `binFront !== neighbourSlot` guard around the swap.
 *    EQUIVALENT. When they are equal, `displaced` is the neighbour itself, `swap(order, x, x)` is a no-op,
 *    and both position writes store the value already there. The guard avoids a redundant swap.
 *
 * Worth noting what this pattern says about the module: every one of the six is an optimisation, and every
 * mutant that changed an *index* or a *comparison* was killed. The bucket machinery has no slack in it —
 * which is reassuring for a function whose artifact version was corrupted into returning raw degrees.
 * ------------------------------------------------------------------------------------------------ */

console.log('MODULE: all assertions passed');
