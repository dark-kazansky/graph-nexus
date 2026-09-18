/**
 * Persisted suite for `src/enclosingCircle.js` (5 importers).
 *
 * Two unrelated halves, and the enclosing-circle half is unusual in this project: it has a **real
 * independent oracle**. The smallest enclosing circle is a well-defined optimum, so rather than checking
 * the Apollonius algebra against a restatement of itself, the suite checks it against two outside
 * derivations:
 *
 *  1. **An exact brute force, for equal-radius inputs.** The smallest circle enclosing equal-radius circles
 *     is the smallest circle enclosing their centres, grown by the shared radius. That point problem is
 *     solved exactly by trying every point, every pair-diameter, and every circumcircle — standard,
 *     independent of anything in the module, and agreeing to ~1e-15.
 *  2. **A numerical minimiser, for arbitrary radii.** `max(dist(centre, cᵢ) + rᵢ)` is convex in the centre,
 *     and the smallest enclosing circle minimises it. The minimiser never touches the Apollonius algebra.
 *
 * The second is used as a **one-sided** bound, and that matters. The oracle's radius is enclosing by
 * construction, so it is an upper bound on the optimum — but coordinate descent on a non-smooth convex
 * function sometimes stalls short of it. So the assertion is "`radialExtents` is no worse than the
 * minimiser", never "equal to it". See the fixture lesson at the end: an earlier version compared them
 * two-sidedly and appeared to show a 2.3% defect in the module, which was entirely the oracle's fault.
 *
 * The corruption fixed here (GAPS.md §2) was total: the artifact read the support circles as named
 * properties — `t.arrange`, `t.createLink`, `t.filter` — instead of indexing by the support set. All three
 * yield `undefined`, so any input needing two or more support circles threw a TypeError. Every multi-circle
 * assertion below is therefore also a regression test for that fix.
 *
 * Run: node core-enclosing-circle.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { radialExtents, fastStress } from '../src/geometry/enclosingCircle.js';

const circle = (x, y, r) => ({ x, y, r });

/** The enclosing radius needed at a given centre. Convex in the centre; minimised by the answer. */
const enclosingRadiusAt = (circles, x, y) =>
  Math.max(...circles.map(one => Math.hypot(one.x - x, one.y - y) + one.r));

/**
 * INDEPENDENT ORACLE 1 — a numerical minimiser of `enclosingRadiusAt`.
 *
 * Pattern search with diagonal moves and a slowly shrinking step. Deliberately knows nothing about
 * Apollonius, support sets, or Welzl's algorithm; it only evaluates the objective. Its result always
 * encloses every input, so its radius is an upper bound on the true optimum.
 *
 * The step decay is 0.7 rather than 0.5, and the iteration budget 3000 rather than 400: the objective is
 * convex but not smooth, and a faster decay stalls on the kinks. That stall is what produced a spurious
 * 2.3% "defect" in an earlier version of this suite.
 */
const minimiseEnclosingRadius = circles => {
  let x = circles.reduce((total, one) => total + one.x, 0) / circles.length;
  let y = circles.reduce((total, one) => total + one.y, 0) / circles.length;
  let best = enclosingRadiusAt(circles, x, y);
  let step = Math.max(1, ...circles.map(one => Math.hypot(one.x - x, one.y - y) + one.r));

  const moves = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  for (let round = 0; round < 3000 && step > 1e-13; round++) {
    let moved = false;
    for (const [dx, dy] of moves) {
      const candidate = enclosingRadiusAt(circles, x + dx * step, y + dy * step);
      if (candidate < best - 1e-16) {
        best = candidate;
        x += dx * step;
        y += dy * step;
        moved = true;
        break;
      }
    }
    if (!moved) step *= 0.7;
  }
  return { x, y, r: best };
};

/**
 * INDEPENDENT ORACLE 2 — exact smallest enclosing circle of POINTS, by brute force.
 *
 * The optimum is always determined by one point, two points as a diameter, or three on the circumcircle.
 * Enumerating all three families and taking the smallest that contains everything is exact. Written from
 * the standard circumcentre formula, not from anything in the module.
 */
const exactSmallestCircleOfPoints = points => {
  const candidates = points.map(point => ({ x: point.x, y: point.y, r: 0 }));

  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      candidates.push({
        x: (points[i].x + points[j].x) / 2,
        y: (points[i].y + points[j].y) / 2,
        r: Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y) / 2,
      });
    }
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      for (let k = j + 1; k < points.length; k++) {
        const [a, b, c] = [points[i], points[j], points[k]];
        const determinant = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
        if (Math.abs(determinant) < 1e-12) continue;                 // collinear: no circumcircle
        const sq = point => point.x * point.x + point.y * point.y;
        const ux = (sq(a) * (b.y - c.y) + sq(b) * (c.y - a.y) + sq(c) * (a.y - b.y)) / determinant;
        const uy = (sq(a) * (c.x - b.x) + sq(b) * (a.x - c.x) + sq(c) * (b.x - a.x)) / determinant;
        candidates.push({ x: ux, y: uy, r: Math.hypot(a.x - ux, a.y - uy) });
      }
    }
  }

  let best = null;
  for (const candidate of candidates) {
    const encloses = points.every(
      point => Math.hypot(point.x - candidate.x, point.y - candidate.y) <= candidate.r + 1e-9,
    );
    if (encloses && (best === null || candidate.r < best.r)) best = candidate;
  }
  return best;
};

/** A deterministic PRNG, so a failure is reproducible. */
const seededRandom = seed => {
  let state = seed;
  return () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
};

// --- radialExtents: the shapes of the answer ------------------------------------------------------
{
  // Empty input is null, not a zero circle -- callers distinguish "nothing to enclose" from "a point".
  assert.strictEqual(radialExtents([]), null);
}
{
  // ONE CIRCLE IS RETURNED BY REFERENCE, not copied. Pinned because a caller mutating the result would
  // then be mutating its input, and because it is the observable difference from a defensive copy.
  const only = circle(3, 4, 5);
  const result = radialExtents([only]);
  assert.strictEqual(result, only, 'the very same object');
  assert.deepStrictEqual(result, { x: 3, y: 4, r: 5 });
}
{
  // Two separate circles: the answer spans their far edges, so its diameter is the centre distance plus
  // both radii.
  const result = radialExtents([circle(0, 0, 1), circle(10, 0, 1)]);
  assert.deepStrictEqual(result, { x: 5, y: 0, r: 6 });
  // With unequal radii the centre shifts toward the bigger one.
  const uneven = radialExtents([circle(0, 0, 1), circle(10, 0, 3)]);
  assert.ok(uneven.x > 5, `the centre leans toward the larger circle (${uneven.x})`);
  assert.ok(Math.abs(uneven.r - (10 + 1 + 3) / 2) < 1e-9, 'radius is (distance + r1 + r2) / 2');
}
{
  // A NESTED CIRCLE IS ABSORBED: the enclosing circle is just the outer one, and it is returned as the
  // single support circle rather than recomputed.
  const outer = circle(0, 0, 10);
  const result = radialExtents([outer, circle(1, 0, 1)]);
  assert.deepStrictEqual(result, { x: 0, y: 0, r: 10 });
  // Order must not matter -- the enclosed circle first is the case where the skip branch has to fire.
  assert.deepStrictEqual(radialExtents([circle(1, 0, 1), outer]), { x: 0, y: 0, r: 10 });
}
{
  // Duplicate and identical circles collapse rather than confusing the support set.
  assert.deepStrictEqual(radialExtents([circle(0, 0, 1), circle(0, 0, 1)]), { x: 0, y: 0, r: 1 });
  assert.deepStrictEqual(
    radialExtents([circle(0, 0, 1), circle(0, 0, 1), circle(0, 0, 1), circle(0, 0, 1)]),
    { x: 0, y: 0, r: 1 },
  );
}
{
  // Three equal circles: centre is the circumcentre of the three centres, radius the circumradius plus the
  // shared radius. Checked against values derived by hand, since this is the three-support case.
  const result = radialExtents([circle(0, 0, 1), circle(10, 0, 1), circle(5, 8, 1)]);
  // Circumcentre of (0,0), (10,0), (5,8): x = 5, and 25 + y² = (y - 8)² gives y = 39/16.
  assert.ok(Math.abs(result.x - 5) < 1e-9);
  assert.ok(Math.abs(result.y - 39 / 16) < 1e-9, `y = 2.4375 (${result.y})`);
  assert.ok(Math.abs(result.r - (Math.hypot(5, 39 / 16) + 1)) < 1e-9, 'circumradius plus 1');
}
{
  // COLLINEAR CENTRES have no circumcircle, so the three-support solve degenerates and the pairwise
  // fallback has to take over. The answer is the outermost pair.
  assert.deepStrictEqual(radialExtents([circle(0, 0, 0), circle(5, 0, 0), circle(10, 0, 0)]),
    { x: 5, y: 0, r: 5 });
  const many = radialExtents([circle(0, 0, 1), circle(3, 0, 1), circle(6, 0, 1), circle(9, 0, 1)]);
  assert.ok(Math.abs(many.x - 4.5) < 1e-9);
  assert.ok(Math.abs(many.r - 5.5) < 1e-9, 'spans 0 - 1 to 9 + 1');
  // Vertical and diagonal collinear runs too, so the degeneracy is not an x-axis special case.
  const vertical = radialExtents([circle(0, 0, 0), circle(0, 5, 0), circle(0, 10, 0)]);
  assert.ok(Math.abs(vertical.y - 5) < 1e-9 && Math.abs(vertical.r - 5) < 1e-9);
  const diagonal = radialExtents([circle(0, 0, 0), circle(3, 3, 0), circle(6, 6, 0)]);
  assert.ok(Math.abs(diagonal.r - Math.hypot(3, 3)) < 1e-9, 'half the diagonal span');
}
{
  // A square of points: the answer is the circumcircle, radius half the diagonal.
  const result = radialExtents([circle(-1, -1, 0), circle(1, -1, 0), circle(-1, 1, 0), circle(1, 1, 0)]);
  assert.ok(Math.abs(result.x) < 1e-9 && Math.abs(result.y) < 1e-9, 'centred');
  assert.ok(Math.abs(result.r - Math.SQRT2) < 1e-9, 'half the diagonal');
}
{
  // Zero-radius circles are legal, and a single one gives a zero-radius answer rather than null.
  assert.deepStrictEqual(radialExtents([circle(7, 8, 0)]), { x: 7, y: 8, r: 0 });
}

// --- radialExtents: checked against the exact point oracle ----------------------------------------
{
  // EQUAL-RADIUS INPUTS have an exact independent answer: the smallest circle over the centres, grown by
  // the shared radius. Swept over many random configurations, including the collinear and duplicate cases
  // that integer coordinates produce naturally.
  const random = seededRandom(20260914);
  let worst = 0;
  let checked = 0;
  for (let trial = 0; trial < 300; trial++) {
    const count = 1 + Math.floor(random() * 6);
    const points = Array.from({ length: count }, () => ({
      x: Math.round(random() * 40 - 20),
      y: Math.round(random() * 40 - 20),
    }));
    const sharedRadius = Math.floor(random() * 4);
    const result = radialExtents(points.map(point => circle(point.x, point.y, sharedRadius)));
    const exact = exactSmallestCircleOfPoints(points);
    const expectedRadius = exact.r + sharedRadius;
    worst = Math.max(worst, Math.abs(result.r - expectedRadius));
    checked += 1;
  }
  assert.strictEqual(checked, 300);
  assert.ok(worst < 1e-9, `exact agreement with the brute-force oracle (worst ${worst.toExponential(3)})`);
}

// --- radialExtents: the two universal properties --------------------------------------------------
{
  // ENCLOSING AND TIGHT, over arbitrary radii. "Tight" is the stronger half: the returned radius equals
  // the radius actually required at that centre, so the circle touches at least one input and none pokes
  // out. A merely-enclosing answer could be far too big.
  const random = seededRandom(4242);
  for (let trial = 0; trial < 400; trial++) {
    const count = 1 + Math.floor(random() * 8);
    const circles = Array.from({ length: count }, () =>
      circle(random() * 100 - 50, random() * 100 - 50, random() * 10));
    const result = radialExtents(circles);
    const required = enclosingRadiusAt(circles, result.x, result.y);
    assert.ok(required <= result.r + 1e-6,
      `trial ${trial}: encloses everything (needs ${required}, has ${result.r})`);
    assert.ok(result.r <= required + 1e-6, `trial ${trial}: and is tight, not oversized`);
    // Every individual circle is inside, stated directly as well as through the max.
    circles.forEach((one, index) => {
      assert.ok(Math.hypot(one.x - result.x, one.y - result.y) + one.r <= result.r + 1e-6,
        `trial ${trial}: circle ${index} is enclosed`);
    });
  }
}
{
  // OPTIMAL: never worse than an independent numerical minimiser.
  //
  // ONE-SIDED BY DESIGN. The minimiser's radius encloses everything by construction, so it is an upper
  // bound on the true optimum -- but pattern search on a convex, non-smooth objective sometimes stalls
  // above it. So "no worse than the minimiser" is a sound assertion while "equal to it" is not.
  const random = seededRandom(31337);
  let worstExcess = 0;
  for (let trial = 0; trial < 200; trial++) {
    const count = 1 + Math.floor(random() * 8);
    const circles = Array.from({ length: count }, () =>
      circle(random() * 100 - 50, random() * 100 - 50, random() * 10));
    const result = radialExtents(circles);
    const numerical = minimiseEnclosingRadius(circles);
    const excess = (result.r - numerical.r) / Math.max(1, numerical.r);
    worstExcess = Math.max(worstExcess, excess);
  }
  assert.ok(worstExcess < 1e-6,
    `never larger than the numerical optimum (worst excess ${worstExcess.toExponential(3)})`);
}
{
  // ORDER INDEPENDENCE. The answer is a property of the set, so shuffling the input must not change it.
  // This is a strong check on the Welzl state machine: the skip branch, the support-set growth, and the
  // restart all depend on the order in which circles are visited.
  const random = seededRandom(777);
  for (let trial = 0; trial < 100; trial++) {
    const count = 2 + Math.floor(random() * 6);
    const circles = Array.from({ length: count }, () =>
      circle(Math.round(random() * 40 - 20), Math.round(random() * 40 - 20), Math.floor(random() * 5)));
    const reference = radialExtents(circles);
    for (let shuffle = 0; shuffle < 5; shuffle++) {
      const permuted = [...circles];
      for (let at = permuted.length - 1; at > 0; at--) {
        const swap = Math.floor(random() * (at + 1));
        [permuted[at], permuted[swap]] = [permuted[swap], permuted[at]];
      }
      const result = radialExtents(permuted);
      assert.ok(Math.abs(result.r - reference.r) < 1e-6,
        `trial ${trial} shuffle ${shuffle}: same radius (${result.r} vs ${reference.r})`);
      assert.ok(Math.hypot(result.x - reference.x, result.y - reference.y) < 1e-6, 'and same centre');
    }
  }
}
{
  // LARGE INPUT, to exercise the reason the algorithm is an explicit state machine rather than recursive:
  // a recursive Welzl would risk overflowing the stack. Deeply nested circles maximise the descent depth.
  const nested = Array.from({ length: 3000 }, (unused, index) => circle(0, 0, index + 1));
  const result = radialExtents(nested);
  assert.deepStrictEqual(result, { x: 0, y: 0, r: 3000 }, 'no stack overflow, and the outermost wins');
  // A large scattered input too, where the support set genuinely changes as the walk proceeds.
  const random = seededRandom(5150);
  const scattered = Array.from({ length: 2000 }, () =>
    circle(random() * 1000 - 500, random() * 1000 - 500, random() * 5));
  const scatteredResult = radialExtents(scattered);
  const required = enclosingRadiusAt(scattered, scatteredResult.x, scatteredResult.y);
  assert.ok(Math.abs(required - scatteredResult.r) < 1e-6, '2000 circles: still tight');
}
{
  // The support set never exceeds three circles, which is the algorithm's invariant. Observed indirectly:
  // if it grew without bound the state machine would never terminate, so a 500-circle input completing at
  // all is the evidence. Paired with correctness above, that is the whole claim.
  const random = seededRandom(9001);
  const onCircle = Array.from({ length: 500 }, (unused, index) => {
    const angle = (index / 500) * 2 * Math.PI;
    return circle(Math.cos(angle) * 100, Math.sin(angle) * 100, 0);
  });
  const result = radialExtents(onCircle);
  assert.ok(Math.abs(result.r - 100) < 0.01, `500 co-circular points give the circle back (${result.r})`);
  assert.ok(Math.hypot(result.x, result.y) < 0.01, 'centred at the origin');
  void random;
}
{
  // TOLERANCE: the containment test is relative, so floating-point noise cannot cause endless refinement.
  // Circles that differ by far less than the epsilon are treated as enclosed rather than forcing a new
  // support circle.
  const base = circle(0, 0, 100);
  const barely = circle(1e-12, 0, 100);
  const result = radialExtents([base, barely]);
  assert.ok(Math.abs(result.r - 100) < 1e-6, `noise does not inflate the radius (${result.r})`);
  // And a circle genuinely outside is still detected, so the tolerance is not swallowing real differences.
  const clearlyOutside = radialExtents([circle(0, 0, 100), circle(50, 0, 100)]);
  assert.ok(clearlyOutside.r > 100, `a real overhang still grows the circle (${clearlyOutside.r})`);
}
{
  // THE RADIUS PRECHECK is not redundant. `if (innerRadius > outerRadius) return false` looks implied by
  // the distance test that follows -- a bigger circle cannot fit inside a smaller one -- but the tolerance
  // makes it matter: at zero distance the test becomes `inner <= outer + tolerance`, so an inner circle
  // exceeding the outer by LESS than the tolerance would be accepted as enclosed without the precheck.
  //
  // Concentric circles whose radii differ by around 1e-4 at r = 100 sit exactly in that regime. The
  // largest must win; without the precheck a slightly smaller one can absorb it and the answer is short.
  const nearlyEqual = [
    circle(0, 0, 100.000232), circle(0, 0, 99.99986), circle(0, 0, 99.999648),
    circle(0, 0, 99.999741), circle(0, 0, 100.000181), circle(0, 0, 99.999512),
  ];
  const result = radialExtents(nearlyEqual);
  assert.strictEqual(result.r, 100.000232, 'the largest concentric circle, exactly');
  assert.ok(result.r >= Math.max(...nearlyEqual.map(one => one.r)),
    'never smaller than the biggest input');
}
{
  // THE RELATIVE HALF OF THE TOLERANCE also earns its place. `SMALL_EPSILON + outerRadius * SMALL_EPSILON`
  // scales with the circle, so at r = 100 the tolerance is about 1.01e-4 rather than 1e-6.
  //
  // A circle overhanging by 5e-5 is inside that band: enclosed with the relative term, outside without it.
  // The two answers differ in the sixth decimal place, which is the whole point of a relative tolerance --
  // absolute epsilons stop working once coordinates get large.
  const overhanging = [circle(0, 0, 100), circle(50.00005, 0, 50)];
  const result = radialExtents(overhanging);
  assert.strictEqual(result.r, 100, 'absorbed: the overhang is within the relative tolerance');
  assert.strictEqual(result.x, 0, 'and the centre is unmoved');
  // Ten times further out is beyond the tolerance and does grow the circle, so the band has a real edge.
  const beyond = radialExtents([circle(0, 0, 100), circle(50.005, 0, 50)]);
  assert.ok(beyond.r > 100, `a 5e-3 overhang is not absorbed (${beyond.r})`);
}

// --- radialExtents: the series-expansion branch ---------------------------------------------------
{
  // `circleFromThree` has a SERIES-EXPANSION BRANCH for when the quadratic in the unknown radius
  // degenerates to linear -- `|quadratic| < SMALL_EPSILON`, where `quadratic = xSlope² + ySlope² - 1`.
  //
  // Finding inputs that reach it took instrumenting the module and searching: it fires for **small integer
  // coordinates with small integer radii**, not for the smooth random floats the other sweeps use. In
  // 60,000 inputs from six float-heavy generators it never fired once; with integer generators it fired 173
  // times in 40,000. Both fixtures below are from that search.
  //
  // Reaching it matters because the alternative path divides by `2 * quadratic`, which is ~0 here: taking
  // the quadratic formula instead does not merely lose precision, it sends `radialExtents` into a
  // non-terminating refinement loop. So these assertions are what stand between the series branch and a
  // hang.
  const cases = [
    {
      circles: [circle(-5, -2, 0), circle(0, 2, 0), circle(-2, 0, 2), circle(1, -2, 0)],
      x: -2, y: -0.625, r: 3.3000946956110213,
    },
    {
      circles: [
        circle(2, -1, 1), circle(-4, 4, 1), circle(4, -1, 1),
        circle(2, -3, 1), circle(3, -2, 0), circle(-3, -2, 0),
      ],
      x: -0.1923076923076925, y: 1.1923076923076925, r: 5.730925575903062,
    },
    {
      circles: [
        circle(-3, -5, 2), circle(-3, -1, 2), circle(4, 1, 2), circle(1, 2, 1), circle(-1, -5, 1),
        circle(-4, -4, 1), circle(0, 3, 0), circle(-1, -3, 0), circle(2, -4, 2),
      ],
      x: 0.5, y: -2, r: 6.6097722286464435,
    },
    {
      circles: [
        circle(-4, 3, 1), circle(1, -5, 0), circle(-3, -1, 0), circle(2, -3, 2),
        circle(3, 2, 1), circle(1, -1, 1), circle(5, -2, 2), circle(3, -4, 1),
      ],
      x: 0.9370786380607689, y: 0.25717853441068395, r: 6.6478150704935,
    },
  ];

  cases.forEach(({ circles, x, y, r }, index) => {
    const result = radialExtents(circles);
    // Golden values, since the series expansion's exact output is the thing under test. Every one was
    // cross-checked for tightness and enclosure below, so these are not merely transcribed.
    assert.ok(Math.abs(result.r - r) < 1e-12, `case ${index}: radius ${result.r} (expected ${r})`);
    assert.ok(Math.abs(result.x - x) < 1e-12, `case ${index}: x ${result.x}`);
    assert.ok(Math.abs(result.y - y) < 1e-12, `case ${index}: y ${result.y}`);
    // And the universal properties still hold, which is what makes the golden values trustworthy rather
    // than just recorded.
    const required = enclosingRadiusAt(circles, result.x, result.y);
    assert.ok(Math.abs(required - result.r) < 1e-9, `case ${index}: tight`);
    const numerical = minimiseEnclosingRadius(circles);
    assert.ok(result.r <= numerical.r + 1e-6, `case ${index}: no worse than the numerical optimum`);
  });
}

// --- fastStress -----------------------------------------------------------------------------------
/** A CSR graph double matching the contract `bfs` needs, including the pre-positioned cursor. */
const graphOf = neighbours => {
  const offsets = [0];
  const values = [];
  neighbours.forEach(list => {
    values.push(...list);
    offsets.push(values.length);
  });
  return {
    countVertices: () => neighbours.length,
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

const stressOver = (neighbours, points, seed = 0) => {
  const predecessors = new Int32Array(neighbours.length);
  const out = new Float32Array(neighbours.length);
  const mean = fastStress(seed, { get: index => points[index] }, graphOf(neighbours), predecessors, out);
  return { mean, out: [...out], predecessors: [...predecessors] };
};

{
  // A PATH RUNNING STRAIGHT OUT from the seed scores zero everywhere. Every step continues in the radial
  // direction, so `alignment` is 1, the cosine term is 0, and each vertex only inherits half of its
  // parent's zero.
  const line = stressOver(
    [[1], [0, 2], [1, 3], [2]],
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }],
  );
  assert.deepStrictEqual(line.out, [0, 0, 0, 0], 'no stress on a radial path');
  assert.strictEqual(line.mean, 0);
}
{
  // A PATH THAT DOUBLES BACK scores the maximum. `alignment` is -1, so the cosine term is 1 and the cube
  // is 1 -- the peak of the measure.
  const back = stressOver(
    [[1], [0, 2], [1]],
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }],
  );
  assert.deepStrictEqual(back.out, [0, 0, 1], 'the doubling-back vertex scores 1');
  assert.strictEqual(back.mean, 0.5, 'mean over the two vertices reached');
}
{
  // A RIGHT-ANGLE TURN sits exactly between the two: `alignment` is 0, the cosine term is 0.5, and the
  // cube is 0.125. That the measure is CUBED is what this pins -- an uncubed 0.5 would be four times
  // larger, and squaring would give 0.25.
  const corner = stressOver(
    [[1], [0, 2], [1]],
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
  );
  assert.ok(Math.abs(corner.out[2] - 0.125) < 1e-6, `0.5 cubed (${corner.out[2]})`);
  assert.ok(Math.abs(corner.mean - 0.0625) < 1e-6, 'mean of 0 and 0.125');
}
{
  // The turn measure is MONOTONIC in the turn angle: the sharper the reversal, the higher the score, from
  // 0 running straight out to 1 doubling back. Swept over angles rather than spot-checked.
  let previous = -1;
  for (let degrees = 0; degrees <= 180; degrees += 10) {
    const radians = (degrees * Math.PI) / 180;
    // Vertex 1 sits out along +x; vertex 2 leaves it at `degrees` from the radial direction.
    const stress = stressOver(
      [[1], [0, 2], [1]],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10 + Math.cos(radians), y: Math.sin(radians) }],
    );
    assert.ok(stress.out[2] >= previous - 1e-6, `${degrees} degrees scores no less than the last`);
    assert.ok(stress.out[2] >= -1e-6 && stress.out[2] <= 1 + 1e-6, `${degrees} degrees stays in 0..1`);
    previous = stress.out[2];
  }
  assert.ok(Math.abs(previous - 1) < 1e-6, 'and a full reversal reaches 1');
}
{
  // DEPTH-1 VERTICES ARE ALWAYS ZERO, because the turn term needs a grandparent to measure against --
  // guarded by `parent !== seed`. So a star scores nothing however its arms are arranged.
  const star = stressOver(
    [[1, 2, 3], [0], [0], [0]],
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }],
  );
  assert.deepStrictEqual(star.out, [0, 0, 0, 0], 'no grandparent, no turn');
  assert.strictEqual(star.mean, 0);
}
{
  // STRESS DECAYS ALONG A PATH: each vertex inherits half its predecessor's, so a sharp turn's score
  // halves with every subsequent straight step rather than persisting.
  const decaying = stressOver(
    [[1], [0, 2], [1, 3], [2, 4], [3]],
    [
      { x: 0, y: 0 }, { x: 10, y: 0 },
      { x: 5, y: 0 },                                  // doubles back: scores 1
      { x: 4, y: 0 }, { x: 3, y: 0 },                  // then continues inward
    ],
  );
  assert.ok(Math.abs(decaying.out[2] - 1) < 1e-6, 'the reversal scores 1');
  // Vertices 3 and 4 continue inward, which is itself a reversal relative to the seed, so they take the
  // larger of the inherited half and their own turn -- both of which are high here. The point is that the
  // inheritance is a floor, never ignored.
  assert.ok(decaying.out[3] >= 0.5 - 1e-6, `at least half of its parent (${decaying.out[3]})`);
  assert.ok(decaying.out[4] >= 0.5 * decaying.out[3] - 1e-6, 'and so on');
}
{
  // The inherited half is a FLOOR, not a replacement: a straight step after a sharp turn keeps half the
  // turn's score even though its own turn term is 0.
  const afterTurn = stressOver(
    [[1], [0, 2], [1, 3], [2]],
    [
      { x: 0, y: 0 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },                                // right-angle turn: 0.125
      { x: 20, y: 10 },                                // continues outward from the seed
    ],
  );
  assert.ok(Math.abs(afterTurn.out[2] - 0.125) < 1e-6, 'the corner scores 0.125');
  // EXACTLY half, not all of it. A `>=` bound here is satisfied by a mutant that inherits the parent's
  // full value, so the halving needs an equality -- vertex 3's own turn term is 0, which leaves the
  // inherited half as the entire score and makes the factor directly observable.
  assert.ok(Math.abs(afterTurn.out[3] - 0.0625) < 1e-6,
    `its successor keeps exactly half (${afterTurn.out[3]}, not ${afterTurn.out[2]})`);
  assert.ok(afterTurn.out[3] < afterTurn.out[2], 'strictly less than its parent');
}
{
  // THE SEED IS ZEROED and is not counted in the mean. `out[seed] = 0` happens before the walk, and the
  // accumulator only sees vertices the traversal reaches.
  const out = new Float32Array(3).fill(99);
  const predecessors = new Int32Array(3);
  const mean = fastStress(
    0,
    { get: index => [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }][index] },
    graphOf([[1], [0, 2], [1]]),
    predecessors,
    out,
  );
  assert.strictEqual(out[0], 0, 'the seed is reset even from a dirty buffer');
  assert.strictEqual(mean, 0.5, 'mean over the 2 reached, not the 3 vertices');
}
{
  // AN ISOLATED SEED reaches nothing, and the mean is 0 rather than NaN -- the `reached > 0` guard. This is
  // the division-by-zero case, and a NaN here would poison whatever consumes the stress.
  const isolated = stressOver(
    [[], [2], [1]],
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
  );
  assert.strictEqual(isolated.mean, 0, 'no division by zero');
  assert.ok(!Number.isNaN(isolated.mean));
  assert.deepStrictEqual(isolated.out, [0, 0, 0], 'and the unreached vertices are untouched');
  // A single-vertex graph is the same situation.
  const alone = stressOver([[]], [{ x: 0, y: 0 }]);
  assert.strictEqual(alone.mean, 0);
}
{
  // UNREACHABLE VERTICES keep whatever the buffer held, since the walk never assigns to them. Pinned as
  // the actual behaviour: the function does not clear `out`, so callers must.
  const out = new Float32Array(4).fill(7);
  const predecessors = new Int32Array(4);
  fastStress(
    0,
    { get: index => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 50, y: 0 }, { x: 51, y: 0 }][index] },
    graphOf([[1], [0], [3], [2]]),
    predecessors,
    out,
  );
  assert.strictEqual(out[0], 0, 'the seed is explicitly zeroed');
  assert.strictEqual(out[1], 0, 'a depth-1 vertex is written');
  assert.deepStrictEqual([out[2], out[3]], [7, 7], 'the other component keeps the stale buffer values');
}
{
  // COINCIDENT POSITIONS give a zero-length step, which `normalise` returns unchanged rather than dividing
  // by zero. So the alignment is 0 and the score is finite -- no NaN escapes.
  const coincident = stressOver(
    [[1], [0, 2], [1]],
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }],
  );
  assert.ok(Number.isFinite(coincident.out[2]), `finite despite a zero-length step (${coincident.out[2]})`);
  assert.ok(!Number.isNaN(coincident.mean));
  // And a vertex coincident with the seed, so the radial direction is the degenerate one.
  const atSeed = stressOver(
    [[1], [0, 2], [1]],
    [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 0 }],
  );
  assert.ok(Number.isFinite(atSeed.out[2]) && !Number.isNaN(atSeed.mean), 'still finite');
}
{
  // Every score is bounded in 0..1, across a random sweep -- so the measure cannot blow up whatever the
  // geometry, which is what makes it usable as a weight.
  const random = seededRandom(60613);
  for (let trial = 0; trial < 100; trial++) {
    const count = 3 + Math.floor(random() * 8);
    const neighbours = Array.from({ length: count }, () => []);
    for (let at = 1; at < count; at++) {
      const parent = Math.floor(random() * at);
      neighbours[parent].push(at);
      neighbours[at].push(parent);
    }
    const points = Array.from({ length: count }, () => ({
      x: random() * 100 - 50,
      y: random() * 100 - 50,
    }));
    const { mean, out } = stressOver(neighbours, points);
    out.forEach((value, index) => {
      assert.ok(value >= 0 && value <= 1, `trial ${trial} vertex ${index}: ${value} is in 0..1`);
      assert.ok(!Number.isNaN(value), `trial ${trial} vertex ${index}: not NaN`);
    });
    assert.ok(mean >= 0 && mean <= 1 && !Number.isNaN(mean), `trial ${trial}: mean ${mean} in 0..1`);
  }
}
{
  // `predecessors` IS FILLED BY THE TRAVERSAL and is what the stress walk reads to find each parent. The
  // seed points at itself, which is `bfs`'s convention.
  const path = stressOver(
    [[1], [0, 2], [1, 3], [2]],
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }],
  );
  assert.deepStrictEqual(path.predecessors, [0, 0, 1, 2], 'a chain back to the self-pointing seed');
}
{
  // A NON-ZERO SEED works the same way, so nothing assumes vertex 0. Measuring the same path from its far
  // end reverses which vertices are considered to be turning.
  const fromFarEnd = stressOver(
    [[1], [0, 2], [1]],
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }],
    2,
  );
  assert.strictEqual(fromFarEnd.out[2], 0, 'the seed itself');
  assert.strictEqual(fromFarEnd.predecessors[2], 2, 'points at itself');
  assert.ok(Number.isFinite(fromFarEnd.mean));
}

/* ------------------------------------------------------------------------------------------------
 * UNSEPARATED MUTANTS — 68 written, 60 killed, 8 recorded here.
 *
 * Each of these was investigated rather than assumed. Two tools were built for it, both kept in the
 * repository: `find-separator.mjs`, which applies a mutant to a copy of the module and searches random
 * inputs for a disagreement, and a throwaway instrumented copy that counted how often each branch was
 * reached. Together they turned "probably equivalent" into "unreachable, and here is the number".
 *
 * TOTAL SEARCH: 240,000 mutant/input pairs across six generators — small integer coordinates, equal radii,
 * points exactly on a circle, wildly mixed radii, near-collinear centres with near-equal radii, and radii
 * differing by around the containment tolerance. No disagreement.
 *
 * 1. `enclosesCircle`: `<` instead of `<=`.
 *    EQUIVALENT. The tolerance is `SMALL_EPSILON + outerRadius * SMALL_EPSILON`, which is strictly
 *    positive for any non-negative radius. So separating the two would need
 *    `centreDistance + innerRadius` to equal `outerRadius + tolerance` in exact floating point — a
 *    measure-zero coincidence no fixture can arrange deliberately.
 *
 * 2. `circleFromThree`: dropping the series correction
 *    `- (quadratic * constant² / linear²) / linear`.
 *    EQUIVALENT ON EVERY REACHABLE INPUT, and the reason is sharper than "the term is small". The branch
 *    is guarded by `|quadratic| < SMALL_EPSILON`, and on all 14 near-zero triples reachable from the
 *    fixtures above, `quadratic` is **exactly 0** — not merely small. Integer coordinates and integer radii
 *    make `xSlope² + ySlope²` come out to exactly 1. With `quadratic === 0` the correction is identically
 *    zero, so it cannot change the answer. A separate 600,000-triple float search never brought `|quadratic|`
 *    below 8.8e-4, so the band where the correction would matter — strictly between 0 and 1e-6 — appears
 *    unreachable. The term is a defensive second-order refinement that never fires.
 *
 * 3-6. `enclosingCircleOf`'s degenerate fallback: removing it, picking the smallest pairwise circle instead
 *    of the largest, ignoring `bc`, and accepting a NaN radius.
 *    UNREACHABLE. The fallback is guarded by `!(candidate.r >= 0)` — a negative or NaN radius from the
 *    three-circle solve. An instrumented copy counted **zero** entries across 100,000 inputs.
 *
 *    The reason is structural, and worth stating because it explains why four mutants are stuck together:
 *    the fallback's natural trigger is collinear centres, where the determinant vanishes and the radius
 *    comes out NaN. But three collinear circles never *become* a support set. Welzl only adds a circle when
 *    it lies outside the current answer, and the middle of three collinear circles is always inside the
 *    circle spanning the outer two. So the degenerate case the fallback defends against cannot arise from
 *    this caller. It is real defensive code for an unreachable state.
 *
 *    Not removed: the artifact has it, and "unreachable in 100,000 random inputs" is not proof.
 *
 * 7. `radialExtents`: raising the support cap from 3 to 4.
 *    EQUIVALENT. The cap looks load-bearing — the module's own comment says three circles suffice to
 *    determine the boundary — but it is a safety net the algorithm never leans on. An instrumented copy
 *    *with the cap already raised to 4* still never saw a support set exceed 3, across 40,000 inputs. The
 *    growth stops on its own, because a fourth circle outside a circle already determined by three cannot
 *    occur. The cap only matters if that reasoning is wrong.
 *
 * 8. `radialExtents`: the support-growth frame not advancing (`i: at` instead of `i: at + 1`).
 *    EQUIVALENT. It adds one extra descent rather than skipping a circle. The new frame has
 *    `current === null`, so the next pass immediately descends to `{ i: at + 1, R: support + [at] }` —
 *    exactly the frame the original creates directly. The only difference is an extra ancestor frame, and
 *    when control returns to it, `circles[at]` is by then a member of the support set and therefore lies on
 *    the boundary, so the enclosure test passes and it propagates straight up. An extra no-op round trip,
 *    never a different answer.
 * ------------------------------------------------------------------------------------------------ */

console.log('MODULE: all assertions passed');
