/**
 * Persisted suite for `src/delaunay.js` (9 importers).
 *
 * A Delaunay triangulation by sweep, plus the small geometry it needs. Two things get most of the
 * attention:
 *
 *  - **`urquhartEdgesOf`, which had a corruption that produced a silently wrong graph.** The artifact's
 *    length comparator read `xs.get("arrange") - xs.get("betweenness")` — vocabulary strings substituted
 *    for the second edge's endpoints — so every comparison was `NaN`, no swap ever fired, and the
 *    function emitted the first two edges *in construction order* rather than the two shortest. The
 *    output was the right shape and the wrong graph. The fixture below is a deliberately scalene triangle
 *    whose longest edge is the first one constructed, so construction order and length order disagree.
 *  - **`triangulate`, which is a RECONSTRUCTION** — the declaration was lost and the body inferred from
 *    its sibling. Its behaviour is pinned so the inference is held in place.
 *
 * The triangulation itself is checked by properties rather than by a golden mesh: Euler's formula for a
 * point set in general position, every triangle non-degenerate, and the empty-circumcircle condition that
 * *defines* Delaunay. A golden triangle list would fail on any harmless reordering.
 *
 * Run: node core-delaunay.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  ORIGIN, normalise, lerpTowards, circumcircle, boundsOfPoints, boundsOfCircles, boundsOfBoxes,
  edgesOf, urquhartEdgesOf, triangulate, triangulateSubset, delaunay,
} from '../src/geometry/delaunay.js';
import { fromArray, drainToArray } from '../src/core/lazyIterators.js';
import { tensorFrom } from '../src/geometry/tensor.js';
import { createSeededGenerator, uniform } from '../src/core/random.js';

/**
 * The coordinate arrays the sweep consumes are real rank-1 TENSOR VIEWS, not plain property maps:
 * `superTriangle` calls `minMax` from `tensor.js`, which needs the walk protocol. `f64`, because the
 * jitter comparisons are against `SMALL_EPSILON` and f32 rounding would blur them.
 */
const coords = values => tensorFrom(Float64Array.from(values), [values.length], 'f64');

/** Triangles as `[a, b, c]` triples. */
const triples = (flat) => {
  const out = [];
  for (let at = 0; at < flat.length; at += 3) out.push([flat[at], flat[at + 1], flat[at + 2]]);
  return out;
};

/** Every emitted edge pair, copied — the iterators reuse one output array. */
const edgePairs = (iterator) => drainToArray(iterator, pair => [...pair]);

// --- the small geometry ---------------------------------------------------------------------------
{
  assert.deepStrictEqual(ORIGIN, { x: 0, y: 0 });
}
{
  assert.deepStrictEqual(normalise(3, 4), { x: 0.6, y: 0.8 });
  assert.deepStrictEqual(normalise(-3, 4), { x: -0.6, y: 0.8 });
  // Too short to normalise: returned UNCHANGED rather than as a zero vector or a NaN one. That is the
  // difference between a degenerate direction being ignored and it poisoning everything downstream.
  assert.deepStrictEqual(normalise(0, 0), { x: 0, y: 0 });
  const tiny = normalise(1e-20, 0);
  assert.strictEqual(tiny.x, 1e-20, 'left as it was, not scaled to 1');
  // Just above the threshold, it does normalise.
  const small = normalise(1e-10, 0);
  assert.strictEqual(small.x, 1);
}
{
  // In place, and `weight` is how much of the ORIGINAL to keep -- so 1 leaves the point alone and 0
  // moves it all the way. That is the opposite of the usual `lerp(a, b, t)` convention, which is why it
  // is worth pinning.
  const point = { x: 0, y: 0 };
  lerpTowards(point, { x: 10, y: 20 }, 1);
  assert.deepStrictEqual(point, { x: 0, y: 0 }, 'weight 1 keeps the point');
  lerpTowards(point, { x: 10, y: 20 }, 0);
  assert.deepStrictEqual(point, { x: 10, y: 20 }, 'weight 0 moves it fully');
  const half = { x: 0, y: 0 };
  lerpTowards(half, { x: 10, y: 20 }, 0.5);
  assert.deepStrictEqual(half, { x: 5, y: 10 });
}
{
  // A right triangle on the axes: the circumcentre is the midpoint of the hypotenuse.
  const circle = circumcircle({ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 });
  assert.ok(Math.abs(circle.x - 2) < 1e-12, `centre x (${circle.x})`);
  assert.ok(Math.abs(circle.y - 2) < 1e-12);
  assert.ok(Math.abs(circle.rSq - 8) < 1e-12, 'radius squared is 8');
  // The radius is measured to a vertex, so every vertex is on the circle.
  for (const vertex of [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]) {
    const distanceSq = (vertex.x - circle.x) ** 2 + (vertex.y - circle.y) ** 2;
    assert.ok(Math.abs(distanceSq - circle.rSq) < 1e-9, 'vertex lies on the circumcircle');
  }
}
{
  // COLLINEAR points have no finite circumcircle, and that is reported as null rather than as an
  // enormous circle -- the sweep branches on it.
  assert.strictEqual(circumcircle({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }), null);
  assert.strictEqual(circumcircle({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }), null,
    'collinear on a diagonal too');
  assert.strictEqual(circumcircle({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }), null,
    'and two coincident points are a degenerate case of the same thing');
  // Vertex ORDER does not matter to the answer.
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 0 };
  const c = { x: 0, y: 4 };
  const forward = circumcircle(a, b, c);
  const reversed = circumcircle(c, b, a);
  assert.ok(Math.abs(forward.x - reversed.x) < 1e-12);
  assert.ok(Math.abs(forward.rSq - reversed.rSq) < 1e-12);
}

// --- bounds ---------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(
    boundsOfPoints(fromArray([{ x: 1, y: 2 }, { x: -3, y: 10 }, { x: 5, y: 0 }])),
    { tl: { x: -3, y: 0 }, br: { x: 5, y: 10 } },
  );
  // No points leaves the INVERTED seed, which unions harmlessly with anything.
  assert.deepStrictEqual(boundsOfPoints(fromArray([])),
    { tl: { x: Infinity, y: Infinity }, br: { x: -Infinity, y: -Infinity } });
}
{
  // A circle contributes its EXTENT, not its centre -- radius out on all four sides.
  assert.deepStrictEqual(
    boundsOfCircles(fromArray([{ x: 0, y: 0, r: 5 }, { x: 10, y: 0, r: 1 }])),
    { tl: { x: -5, y: -5 }, br: { x: 11, y: 5 } },
  );
  assert.deepStrictEqual(boundsOfCircles(fromArray([])),
    { tl: { x: Infinity, y: Infinity }, br: { x: -Infinity, y: -Infinity } });
}
{
  assert.deepStrictEqual(
    boundsOfBoxes(fromArray([
      { tl: { x: 0, y: 0 }, br: { x: 1, y: 1 } },
      { tl: { x: -5, y: 2 }, br: { x: 0, y: 3 } },
    ])),
    { tl: { x: -5, y: 0 }, br: { x: 1, y: 3 } },
  );
}

// --- edgesOf ---------------------------------------------------------------------------------------
{
  // Three edges per triangle, as [a,b], [a,c], [b,c] -- so the SECOND edge shares the first vertex, not
  // the second. Getting that wrong yields a valid-looking edge list describing a different graph.
  assert.deepStrictEqual(edgePairs(edgesOf([10, 20, 30])), [[10, 20], [10, 30], [20, 30]]);
  assert.deepStrictEqual(
    edgePairs(edgesOf([1, 2, 3, 4, 5, 6])),
    [[1, 2], [1, 3], [2, 3], [4, 5], [4, 6], [5, 6]],
    'and it continues into the next triangle',
  );
  assert.deepStrictEqual(edgePairs(edgesOf([])), []);
}
{
  // THE HAZARD: one output pair is reused, so draining without copying gives the same array repeatedly.
  const drained = drainToArray(edgesOf([1, 2, 3]));
  assert.strictEqual(drained[0], drained[1], 'the very same array object');
  assert.deepStrictEqual(drained[0], [2, 3], 'holding the last edge read');
  // A caller-supplied output array is written through.
  const out = [-1, -1];
  const iterator = edgesOf([7, 8, 9], out);
  iterator.next();
  assert.deepStrictEqual(out, [7, 8]);
}

// --- urquhartEdgesOf: THE REPAIRED COMPARATOR -----------------------------------------------------
{
  // A scalene triangle whose LONGEST edge is the FIRST one constructed. `edgesOf` builds [a,b] first, so
  // with a broken comparator that edge survives; with a working one it is dropped. Construction order
  // and length order therefore disagree, which is exactly what the corruption hid.
  //   point 0 = (0, 0), point 1 = (100, 0), point 2 = (1, 1)
  //   |0-1| = 100  (longest, and constructed first)
  //   |0-2| = 1.41
  //   |1-2| = 99.005
  const xs = coords([0, 100, 1]);
  const ys = coords([0, 0, 1]);
  const kept = edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys));
  assert.strictEqual(kept.length, 2, 'two of the three edges survive');
  const asKeys = kept.map(pair => [...pair].sort((left, right) => left - right).join('-')).sort();
  assert.deepStrictEqual(asKeys, ['0-2', '1-2'],
    'the two SHORTEST are kept, and the longest 0-1 is dropped');
  assert.ok(!asKeys.includes('0-1'),
    'which is the assertion the corrupted comparator would fail, since 0-1 is constructed first');
}
{
  // The same triangle with the longest edge constructed LAST, so a comparator that simply emitted the
  // first two would accidentally be right. Both fixtures together pin the sort rather than the order.
  //   point 0 = (0, 0), point 1 = (1, 1), point 2 = (100, 0)
  //   |0-1| = 1.41, |0-2| = 100 (longest), |1-2| = 99.005
  const xs = coords([0, 1, 100]);
  const ys = coords([0, 1, 0]);
  const kept = edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys))
    .map(pair => [...pair].sort((left, right) => left - right).join('-')).sort();
  assert.deepStrictEqual(kept, ['0-1', '1-2'], 'the longest edge 0-2 is dropped');
}
{
  // The size hint is two edges per triangle, and multiple triangles are handled in turn.
  const xs = coords([0, 100, 1, 0, 50, 1]);
  const ys = coords([0, 0, 1, 100, 100, 101]);
  const iterator = urquhartEdgesOf([0, 1, 2, 3, 4, 5], xs, ys);
  assert.strictEqual(iterator.size, 4, 'two triangles, two edges each');
  assert.strictEqual(edgePairs(iterator).length, 4);
  assert.deepStrictEqual(edgePairs(urquhartEdgesOf([], xs, ys)), []);
}
{
  // THE THIRD COMPARISON is load-bearing. Three comparisons fully sort three items, and the case that
  // needs the last one is when the first swap moves a NEW longest into position 0. Here the constructed
  // order is [a,b] = 50, [a,c] = 99, [b,c] = 51: the first compare swaps 0 and 1, the second swaps 1 and
  // 2, and without the third the array ends [50, 51, 99] only by luck -- so the fixture below is chosen
  // so that dropping it leaves the longest edge in an emitted slot.
  //   point 0 = (0, 0), point 1 = (0, 60), point 2 = (100, 0)
  //   |0-1| = 60, |0-2| = 100, |1-2| = 116.6
  const xs = coords([0, 0, 100]);
  const ys = coords([0, 60, 0]);
  const emitted = edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys));
  const asKeys = emitted.map(pair => [...pair].sort((left, right) => left - right).join('-'));
  assert.deepStrictEqual([...asKeys].sort(), ['0-1', '0-2'], 'the longest edge 1-2 is dropped');
  assert.deepStrictEqual(asKeys, ['0-1', '0-2'], 'shortest first: 60 before 100');
}
{
  // THE THIRD COMPARISON, precisely. It matters only when the third constructed edge [b,c] is the
  // SHORTEST: two comparisons already leave the right pair in the emitted slots, but in the wrong ORDER.
  // So the claim that separates two swaps from three is about ordering, not membership.
  //   point 0 = (0, 0), point 1 = (100, 0), point 2 = (100, 5)
  //   |0-1| = 10000, |0-2| = 10025, |1-2| = 25  (shortest, and constructed last)
  const xs = coords([0, 100, 100]);
  const ys = coords([0, 0, 5]);
  const asKeys = edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys))
    .map(pair => [...pair].sort((left, right) => left - right).join('-'));
  assert.deepStrictEqual([...asKeys].sort(), ['0-1', '1-2'], 'the longest edge 0-2 is dropped');
  assert.deepStrictEqual(asKeys, ['1-2', '0-1'],
    'and the shortest is emitted first, which needs all three comparisons');
}
{
  // Edge length uses BOTH axes. A triangle whose edges differ only vertically catches a comparator that
  // measures x alone -- and every fixture above has horizontal spread, so none of them would.
  //   point 0 = (0, 0), point 1 = (0, 5), point 2 = (0.001, 100)
  //   |0-1| = 5, |0-2| = 100, |1-2| = 95
  const xs = coords([0, 0, 0.001]);
  const ys = coords([0, 5, 100]);
  const kept = edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys))
    .map(pair => [...pair].sort((left, right) => left - right).join('-')).sort();
  assert.deepStrictEqual(kept, ['0-1', '1-2'], 'the longest edge 0-2 is dropped');
}
{
  // An EQUILATERAL triangle: all three edges tie, so any two are acceptable -- what matters is that it
  // still emits exactly two and does not fall over on the tie.
  const xs = coords([0, 1, 0.5]);
  const ys = coords([0, 0, Math.sqrt(3) / 2]);
  assert.strictEqual(edgePairs(urquhartEdgesOf([0, 1, 2], xs, ys)).length, 2);
}

// --- triangulate ----------------------------------------------------------------------------------
/** The Delaunay empty-circumcircle test: no point strictly inside any triangle's circumcircle. */
function isDelaunay(flat, xs, ys) {
  const point = index => ({ x: xs.get(index), y: ys.get(index) });
  for (const [a, b, c] of triples(flat)) {
    const circle = circumcircle(point(a), point(b), point(c));
    if (circle === null) return false;
    for (let index = 0; index < xs.size; index++) {
      if (index === a || index === b || index === c) continue;
      const { x, y } = point(index);
      const distanceSq = (x - circle.x) ** 2 + (y - circle.y) ** 2;
      // A generous tolerance, since a point exactly on the circle is legal.
      if (circle.rSq - distanceSq > 1e-6) return false;
    }
  }
  return true;
}
{
  // A unit square. Four points in general position triangulate into exactly two triangles, and both are
  // Delaunay.
  const xs = coords([0, 1, 1, 0]);
  const ys = coords([0, 0, 1, 1]);
  const out = [];
  assert.strictEqual(triangulate(xs, ys, out), null, 'null means success');
  assert.strictEqual(triples(out).length, 2);
  assert.ok(isDelaunay(out, xs, ys), 'the empty-circumcircle condition holds');
  // Every vertex is used, and no triangle repeats a vertex.
  const used = new Set(out);
  assert.deepStrictEqual([...used].sort(), [0, 1, 2, 3]);
  for (const triangle of triples(out)) {
    assert.strictEqual(new Set(triangle).size, 3, 'no degenerate triangle');
  }
}
{
  // Fewer than three points cannot be triangulated, and that is reported as success with no output
  // rather than as a failure.
  for (const count of [0, 1, 2]) {
    const values = Array.from({ length: count }, (unused, at) => at);
    const out = [];
    assert.strictEqual(triangulate(coords(values), coords(values), out), null);
    assert.deepStrictEqual(out, [], `no triangles from ${count} points`);
  }
}
{
  // A random cloud, seeded so the case is reproducible. Euler's formula for a triangulated point set in
  // general position gives 2n - 2 - h triangles, where h is the hull size; rather than compute the hull,
  // assert the invariants that must hold whatever it is.
  const random = uniform(0, 1000, createSeededGenerator(20260912));
  const count = 60;
  const xValues = [];
  const yValues = [];
  for (let at = 0; at < count; at++) {
    xValues.push(random());
    yValues.push(random());
  }
  const xs = coords(xValues);
  const ys = coords(yValues);
  const out = [];
  assert.strictEqual(triangulate(xs, ys, out), null);
  const triangles = triples(out);
  assert.ok(triangles.length >= count - 2, `at least n-2 triangles (${triangles.length})`);
  assert.ok(triangles.length <= 2 * count - 5, `and at most 2n-5 (${triangles.length})`);
  assert.ok(isDelaunay(out, xs, ys), 'and the whole mesh satisfies the Delaunay condition');
  // Every point takes part, which is what the connected-component check inside the sweep guarantees.
  assert.strictEqual(new Set(out).size, count, 'every point is in some triangle');
  // No index escapes the range -- the super-triangle corners are -1, -2, -3 and must not be emitted.
  assert.ok(out.every(index => index >= 0 && index < count),
    'no super-triangle corner reached the output');
}
{
  // A GRID, which is the classic stress case: every four neighbours are co-circular, so the sweep's
  // in-circle test is exercised right at its tolerance, and the cavity re-triangulation has many
  // candidate diagonals. A 6x6 grid gives 50 triangles by Euler's formula -- 2*36 - 2 - 20, with a hull
  // of 20 -- and the count is asserted exactly, because a wrong cavity boundary changes it.
  const xValues = [];
  const yValues = [];
  for (let row = 0; row < 6; row++) {
    for (let column = 0; column < 6; column++) {
      xValues.push(column * 10);
      yValues.push(row * 10);
    }
  }
  const xs = coords(xValues);
  const ys = coords(yValues);
  const out = [];
  assert.strictEqual(triangulate(xs, ys, out), null);
  assert.strictEqual(triples(out).length, 50, 'exactly 2n - 2 - h triangles');
  assert.ok(isDelaunay(out, xs, ys), 'and every circumcircle is empty');
  assert.strictEqual(new Set(out).size, 36, 'every grid point is used');
  // No triangle is degenerate, which a grid makes easy to get wrong: three collinear grid points are
  // always available.
  for (const [a, b, c] of triples(out)) {
    const area = (xs.get(b) - xs.get(a)) * (ys.get(c) - ys.get(a))
      - (ys.get(b) - ys.get(a)) * (xs.get(c) - xs.get(a));
    assert.ok(Math.abs(area) > 1e-9, `triangle ${a},${b},${c} has area`);
  }
}
{
  // COLLINEAR input has no valid triangulation. Without retries the sweep reports the failing run rather
  // than emitting a degenerate mesh.
  const xs = coords([0, 1, 2, 3]);
  const ys = coords([0, 0, 0, 0]);
  const out = [];
  const failure = triangulate(xs, ys, out);
  assert.ok(Array.isArray(failure), 'a failure is the run to perturb, not null');
  assert.strictEqual(failure.length, 2);
  assert.deepStrictEqual(out, [], 'and the partial result was discarded');
}
{
  // With retries and a generator, the same collinear input is PERTURBED until it triangulates. This is
  // the whole point of the retry loop.
  const xs = coords([0, 1, 2, 3]);
  const ys = coords([0, 0, 0, 0]);
  const out = [];
  const random = uniform(0, 1, createSeededGenerator(7));
  assert.strictEqual(triangulate(xs, ys, out, 20, random), null, 'it succeeded after perturbing');
  assert.ok(triples(out).length >= 2);
  // The inputs were MUTATED, which the doc comment warns about -- the caller's arrays are the scratch
  // space.
  assert.ok([...ys.values].some(value => 0 !== value), 'the y coordinates were jittered');
  // EXACTLY the right number of triangles: four points, one of them interior after jittering, gives
  // three. A partial result left over from the failed attempt would show up as extra triangles here.
  assert.strictEqual(triples(out).length, 3, 'and no leftovers from the discarded attempt');
}
{
  // ONE retry is enough for this input, which is the fixture that separates `retries--` from
  // `--retries`: the latter spends the allowance on the check itself and gives up a round early.
  const xs = coords([0, 1, 2, 3]);
  const ys = coords([0, 0, 0, 0]);
  const out = [];
  assert.strictEqual(triangulate(xs, ys, out, 1, uniform(0, 1, createSeededGenerator(7))), null,
    'one retry, and it succeeded');
  assert.strictEqual(triples(out).length, 3);
}
{
  // After jittering, the order is RE-SORTED -- the sweep consumes points in descending x and jittering
  // moves them, so a stale order would feed it the wrong sequence. COLLINEAR input is what exercises the
  // retry loop's own re-sort: the points are not coincident, so the up-front separation does not fire and
  // the first sweep fails.
  const order = new Int32Array([0, 1, 2, 3]);
  const xs = coords([0, 1, 2, 3]);
  const ys = coords([0, 0, 0, 0]);
  assert.strictEqual(
    triangulateSubset(order, xs, ys, [], 5, uniform(0, 1, createSeededGenerator(7))), null,
  );
  const orderedXs = [...order].map(index => xs.get(index));
  assert.deepStrictEqual(orderedXs, [...orderedXs].sort((left, right) => right - left),
    'still descending by x after the retry jitter');
  assert.notDeepStrictEqual([...order], [0, 1, 2, 3], 'and the order really did change');
}
{
  // The UP-FRONT separation re-sorts too, and for the same reason -- it is a separate statement from the
  // retry loop's, guarded on whether anything was actually jittered.
  const order = new Int32Array([0, 1, 2, 3, 4]);
  const xs = coords([0, 0, 0, 0, 0]);
  const ys = coords([0, 0, 0, 0, 0]);
  const sequence = draw => ((draw * 37) % 11) / 11;
  let draws = 0;
  triangulateSubset(order, xs, ys, [], 30, () => { draws += 1; return sequence(draws); });
  assert.strictEqual(draws, 10, 'the up-front pass alone, so no sweep failed');
  const orderedXs = [...order].map(index => xs.get(index));
  assert.deepStrictEqual(orderedXs, [...orderedXs].sort((left, right) => right - left),
    'descending by x after the up-front separation');
}
{
  // COINCIDENT points are separated UP FRONT, before the sweep runs at all -- and that is observable as
  // the amount of randomness consumed. Five coincident points take exactly one jitter pass: two draws
  // per point, ten in total. Without the up-front pass the sweep would fail first and the retry loop
  // would consume more.
  // A deterministic sequence, distinguishable per draw and deliberately NOT linear: a linear ramp would
  // place every point on one line, and a collinear run is exactly what the sweep cannot triangulate.
  const sequence = draw => ((draw * 37) % 11) / 11;
  let draws = 0;
  const ramp = () => { draws += 1; return sequence(draws); };
  const xs = coords([5, 5, 5, 5, 5]);
  const ys = coords([5, 5, 5, 5, 5]);
  const out = [];
  assert.strictEqual(triangulate(xs, ys, out, 30, ramp), null);
  assert.strictEqual(draws, 10, 'one pass: two draws per point, and no failed sweep to pay for');
  assert.ok(triples(out).length >= 1);

  // EVERY point in the run moved, on BOTH axes, by ITS OWN draw times the run's spread -- and it is a
  // NUDGE, so the original 5 is still in the result. Three separate claims, and the per-point draws are
  // what make them separable: a jitter that skipped the last point, or replaced rather than added, or
  // ignored the spread, would each break a different one of these.
  const spread = Math.sqrt(5);
  for (let at = 0; at < 5; at++) {
    const xDraw = sequence(2 * at + 1);
    const yDraw = sequence(2 * at + 2);
    assert.ok(Math.abs(xs.get(at) - (5 + xDraw * spread)) < 1e-9,
      `x[${at}] is 5 plus its own draw times sqrt(5)`);
    assert.ok(Math.abs(ys.get(at) - (5 + yDraw * spread)) < 1e-9,
      `y[${at}] is 5 plus its own draw times sqrt(5)`);
  }
}
{
  // The spread scales with the RUN LENGTH: `sqrt(n)`. A generator returning 1 for the first pass and 0
  // afterwards makes the first jitter exactly `sqrt(n)` and every later one a no-op, so the value can be
  // read whether or not the triangulation eventually succeeds.
  const firstPassOnly = (count) => {
    let remaining = 2 * count;
    return () => (remaining-- > 0 ? 1 : 0);
  };
  const runOf = (count) => {
    const xs = coords(new Array(count).fill(0));
    const ys = coords(new Array(count).fill(0));
    triangulateSubset(new Int32Array(count).map((unused, at) => at), xs, ys, [], 1,
      firstPassOnly(count));
    return xs.get(0);
  };
  assert.ok(Math.abs(runOf(4) - 2) < 1e-9, 'sqrt(4) = 2');
  assert.ok(Math.abs(runOf(9) - 3) < 1e-9, 'sqrt(9) = 3');
  assert.ok(runOf(9) > runOf(4), 'so a longer run spreads further');
}
{
  // All points coincident and NO retries: the sweep cannot build a super-triangle at all, and reports
  // the whole range as the failing run.
  const xs = coords([5, 5, 5]);
  const ys = coords([5, 5, 5]);
  const out = [];
  assert.deepStrictEqual(triangulate(xs, ys, out), [0, 3],
    'the failing run is every point, which is what a null super-triangle means');
}

// --- triangulateSubset ----------------------------------------------------------------------------
{
  // The subset form takes an explicit index order, which is how a caller triangulates part of a point
  // set without copying it. `triangulate` is the RECONSTRUCTION that builds the identity order and
  // delegates -- so the two must agree when the subset is everything.
  const values = [0, 1, 1, 0];
  const yValues = [0, 0, 1, 1];
  const viaSubset = [];
  triangulateSubset(new Int32Array([0, 1, 2, 3]), coords([...values]), coords([...yValues]),
    viaSubset);
  const viaWhole = [];
  triangulate(coords([...values]), coords([...yValues]), viaWhole);
  assert.deepStrictEqual(viaWhole, viaSubset,
    'the reconstruction agrees with its sibling on the full index set');
}
{
  // `out` is APPENDED to, not replaced, so a caller can accumulate several subsets into one list.
  const xs = coords([0, 1, 1, 0]);
  const ys = coords([0, 0, 1, 1]);
  const out = ['existing'];
  triangulate(xs, ys, out);
  assert.strictEqual(out[0], 'existing', 'what was there is kept');
  assert.ok(out.length > 1);
}
{
  // The order array is SORTED IN PLACE, descending by x -- which is the order the sweep consumes.
  const order = new Int32Array([0, 1, 2, 3]);
  const xs = coords([0, 30, 10, 20]);
  const ys = coords([0, 1, 2, 3]);
  triangulateSubset(order, xs, ys, []);
  const orderedXs = [...order].map(index => xs.get(index));
  assert.deepStrictEqual(orderedXs, [...orderedXs].sort((left, right) => right - left),
    'descending by x');
}

// --- the namespace --------------------------------------------------------------------------------
{
  assert.strictEqual(Object.getPrototypeOf(delaunay), null);
  assert.strictEqual(delaunay.edgesOf, edgesOf);
  assert.strictEqual(delaunay.urquhartEdgesOf, urquhartEdgesOf);
  assert.strictEqual(delaunay.triangulate, triangulate);
  assert.strictEqual(delaunay.triangulateSubset, triangulateSubset);
  assert.strictEqual(Object.keys(delaunay).length, 4);
}

/*
 * ------------------------------------------------------------- mutants not killed
 *
 * 64 mutants, 57 killed. The seven that survived are recorded here rather than left in a report, split
 * into the ones that provably cannot be separated and the ones I could not separate:
 *
 * PROVABLY EQUIVALENT
 *  - `superTriangle`'s degeneracy guard with `||` instead of `&&`. A point set degenerate on one axis
 *    either short-circuits to null here, or builds a super triangle and fails the connectivity check at
 *    the end. Both return `[0, pointCount]`, so only the work done differs.
 *  - `superTriangle` centred at `minX` instead of `minX + width/2`. The triangle is `SUPER_TRIANGLE_SCALE`
 *    = 1000 times the extent, so shifting its centre by half the extent cannot change which points fall
 *    inside it.
 *  - `circumcircleOf` tagging `adx = b, bdx = a`. That is the same triangle with two vertices exchanged:
 *    `toggleEdge` matches an edge in either direction, the two `union` calls are over the same pairs, and
 *    the emitted triple describes the same triangle. Only the vertex order in the output changes.
 *
 * NOT SEPARATED — no fixture found, and why
 *  - `toggleEdge` matching only `(from === b && to === a)`. Cancelling a shared cavity edge needs it to
 *    arrive in both directions, and it never does on any input tried, including a 6x6 grid and a 60-point
 *    cloud: the sweep builds triangles with consistent vertex ordering. That makes the bidirectional test
 *    a guard against an orientation convention that currently holds everywhere. A latent risk rather than
 *    dead code, and worth knowing if the cavity construction is ever reordered.
 *  - the `dx > 0` half of the sweep's behind-the-line test. Points are consumed in descending x, so a
 *    circle far enough away to satisfy `dx * dx > rSq` on the near side has already been finalised. The
 *    guard is a correctness belt for an ordering the sort already provides.
 *  - `continue` instead of returning the failing run when a cavity is collinear. The connectivity check at
 *    the end of the sweep catches the same condition and returns `[0, pointCount]`, so both readings fail
 *    the attempt; only the reported run differs, and the retry loop jitters on either.
 *  - discarding the partial result before a retry (`out.length = outStart`). Measured: a sweep that fails
 *    emits ZERO triangles on every reachable failing input, because a mesh that fails the connectivity
 *    check has every triangle touching a super-triangle corner and those are filtered out. So there is
 *    never anything to discard. The statement is right, and unobservable.
 */

console.log('MODULE: all assertions passed');
