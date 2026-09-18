/**
 * Persisted suite for `src/organicLayout.js` (4 importers, 422 lines).
 *
 * Simulated annealing over a spring-and-charge model: each tick zeroes the accumulators, adds repulsion
 * between all pairs and attraction along every edge, then moves each node by its accumulated displacement,
 * capped by a temperature that decays to zero over the run.
 *
 * A force layout is a bad thing to test by asserting positions -- the numbers mean nothing on their own and any
 * fixture is arbitrary. So this suite asserts the *laws* the model obeys, at the level where each one is
 * individually falsifiable:
 *
 *  1. **Attraction has a closed form.** `offset * coeff * (distance - restLength) / distance` reduces to
 *     `coeff * unitVector * (distance - restLength)` -- the displacement magnitude is just the extension, and
 *     the direction is along the edge. Asserted as that identity rather than as probed constants, so the
 *     fixture cannot be the thing carrying the test.
 *  2. **It is a spring, not a rubber band.** An edge shorter than its rest length pushes its ends apart. That
 *     sign flip is what stops connected nodes piling up, and the suite asserts both sides of it.
 *  3. **The temperature cap is applied to the magnitude, preserving direction.** Clamping per axis would bend
 *     movement toward the diagonals; the suite pins the direction, not just the distance.
 *  4. **Annealing is linear over the whole run, not over the chunk.** `state.temperature * (1 - i / iterations)`
 *     -- so a chunked run and a single-pass run agree, which is the whole reason `state` is external.
 *  5. **Both ends of an edge always accumulate force, including fixed ones.** Pinning is honoured *only* in
 *     `integrateNode`. A fixed node therefore accumulates displacement it never acts on, and a "tidy-up" that
 *     skipped fixed nodes in `applyAttraction` would change the unfixed end's force too.
 *
 * Collaborators are real, not doubled: `applyRepulsion`, `jitterPositions`, `clampTightness` and
 * `boundsOfNodes` all have their own suites, and doubling them here would test the doubles. Determinism comes
 * from a constant-valued `random` instead. Where a probe would otherwise be reading through several modules,
 * the assertion is on an invariant rather than a magic number.
 *
 * Run: node core-organic-layout.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  applyAttraction, integrateNode, separatePair, separateEdgeEnds, layoutParameters, runIterations,
  runOrganicSync, vertexBoxes, runOrganicAsync, orientToFurthest,
} from '../src/layout-core/organicLayout.js';
import { boundsOfNodes } from '../src/layout-core/nodeMetrics.js';

/** The module's own constants, restated so a change to them fails here rather than silently. */
const CONNECTIVITY_DIVISOR = 6;
const SEPARATION_FACTOR = 1.3;

const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);
/** A vertex with the fields the force model reads. */
const vertex = (id, x, y, extra = {}) => ({ id, x, y, r: 5, lc: 1, dx: 0, dy: 0, ...extra });
/** id -> vertex, from a list of partial vertices. */
const graphOf = list => {
  const vertices = {};
  list.forEach((fields, index) => {
    vertices[`n${index}`] = vertex(`n${index}`, 0, 0, fields);
  });
  return vertices;
};
/** A `random` that always returns the same value, so every angle and jitter is predictable. */
const constantRandom = value => ({ next: () => value });
/** Rest length as the module computes it, for use in the closed-form assertions. */
const restLengthOf = (from, to, spacing) => {
  const connectivity = (from.lc ? from.lc : 1) + (to.lc ? to.lc : 1);
  return from.r + to.r + spacing * (1 + connectivity / CONNECTIVITY_DIVISOR);
};
const parameters = overrides => ({
  repulsionFactor: 40, coeff: 1, naturalDistance: 20, iterations: 10, chunk: 20,
  temperature: 100, estTime: 0, ...overrides,
});

// --- `applyAttraction` -----------------------------------------------------------------------------
{
  // The closed form. `offset * (d - rest) / d` is the unit vector times the extension, so the displacement
  // magnitude is |d - rest| regardless of how far apart the nodes are.
  const spacing = 20;
  for (const [dx, dy] of [[100, 0], [0, 100], [60, 80], [-60, 80], [-30, -40]]) {
    const from = vertex('a', 0, 0);
    const to = vertex('b', dx, dy);
    const distance = Math.hypot(dx, dy);
    const rest = restLengthOf(from, to, spacing);
    applyAttraction({ id1: 'a', id2: 'b' }, { a: from, b: to }, spacing, 1);
    // `from` is pulled toward `to` when the edge is over-extended.
    close(Math.hypot(from.dx, from.dy), Math.abs(distance - rest), `magnitude for (${dx},${dy})`, 1e-9);
    close(from.dx, (dx / distance) * (distance - rest), `x component for (${dx},${dy})`);
    close(from.dy, (dy / distance) * (distance - rest), `y component for (${dx},${dy})`);
    // Equal and opposite: the edge exerts no net force on the pair.
    close(from.dx + to.dx, 0, 'net x force is zero');
    close(from.dy + to.dy, 0, 'net y force is zero');
  }
}
{
  // A spring, not a rubber band. Over-extended pulls together, compressed pushes apart, and the sign of the
  // displacement along the edge is what distinguishes them.
  const spacing = 20;
  const rest = restLengthOf(vertex('a', 0, 0), vertex('b', 0, 0), spacing);
  close(rest, 5 + 5 + 20 * (1 + 2 / CONNECTIVITY_DIVISOR), 'rest length formula');

  const stretched = { a: vertex('a', 0, 0), b: vertex('b', 100, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, stretched, spacing, 1);
  assert.ok(stretched.a.dx > 0, 'over-extended: a moves toward b (+x)');
  assert.ok(stretched.b.dx < 0, 'and b toward a');

  const compressed = { a: vertex('a', 0, 0), b: vertex('b', 10, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, compressed, spacing, 1);
  assert.ok(compressed.a.dx < 0, 'compressed: a is pushed AWAY from b (-x)');
  assert.ok(compressed.b.dx > 0, 'and b away from a');

  // Exactly at rest length there is no force at all -- the equilibrium the model settles toward.
  const atRest = { a: vertex('a', 0, 0), b: vertex('b', rest, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, atRest, spacing, 1);
  close(atRest.a.dx, 0, 'no force at rest length');
  close(atRest.b.dx, 0, 'no force at rest length');
}
{
  // Connectivity lengthens the edge, so hubs sit further from their neighbours than leaves do. Without it a
  // hub's many neighbours would all be pulled to one radius and overlap.
  const spacing = 20;
  const leaves = { a: vertex('a', 0, 0, { lc: 1 }), b: vertex('b', 100, 0, { lc: 1 }) };
  const hubs = { a: vertex('a', 0, 0, { lc: 10 }), b: vertex('b', 100, 0, { lc: 10 }) };
  close(restLengthOf(leaves.a, leaves.b, spacing), 36.66666666666667, 'leaf-to-leaf rest length', 1e-9);
  close(restLengthOf(hubs.a, hubs.b, spacing), 96.66666666666667, 'hub-to-hub rest length', 1e-9);
  applyAttraction({ id1: 'a', id2: 'b' }, leaves, spacing, 1);
  applyAttraction({ id1: 'a', id2: 'b' }, hubs, spacing, 1);
  assert.ok(hubs.a.dx < leaves.a.dx, 'the same geometry pulls hubs together less');
  // Radii enter the rest length directly, so bigger nodes are separated by more.
  const large = { a: vertex('a', 0, 0, { r: 30 }), b: vertex('b', 100, 0, { r: 30 }) };
  close(restLengthOf(large.a, large.b, spacing) - restLengthOf(leaves.a, leaves.b, spacing), 50,
    'the two extra radii, exactly', 1e-9);
}
{
  // A missing or zero `lc` counts as 1, not as 0 -- the `from.lc ? from.lc : 1` guard. Zero would shorten the
  // rest length below what two touching nodes need.
  const spacing = 20;
  const withOne = { a: vertex('a', 0, 0, { lc: 1 }), b: vertex('b', 100, 0, { lc: 1 }) };
  for (const absent of [undefined, 0, null]) {
    const subject = { a: vertex('a', 0, 0, { lc: absent }), b: vertex('b', 100, 0, { lc: absent }) };
    applyAttraction({ id1: 'a', id2: 'b' }, subject, spacing, 1);
    const reference = { a: vertex('a', 0, 0, { lc: 1 }), b: vertex('b', 100, 0, { lc: 1 }) };
    applyAttraction({ id1: 'a', id2: 'b' }, reference, spacing, 1);
    close(subject.a.dx, reference.a.dx, `lc ${absent} behaves as 1`);
  }
  assert.ok(withOne !== null);
}
{
  // Below `MIN_ATTRACTION_DISTANCE` the direction is numerically meaningless, so the pair is left alone. This
  // is not a performance guard -- pulling on that direction would amplify float noise into real movement.
  // 0.02 exactly is INCLUDED, since the test is `<=`. That boundary is the only thing separating this from a
  // `<`, so it is asserted directly rather than approached.
  for (const separation of [0, 0.001, 0.01, 0.0199, 0.02]) {
    const pair = { a: vertex('a', 0, 0), b: vertex('b', separation, 0) };
    applyAttraction({ id1: 'a', id2: 'b' }, pair, 20, 1);
    assert.strictEqual(pair.a.dx, 0, `separation ${separation} is left alone`);
    assert.strictEqual(pair.a.dy, 0);
    assert.strictEqual(pair.b.dx, 0);
  }
  // And the EPSILON floor on the distance is dead code here: any raw distance below it is also below
  // MIN_ATTRACTION_DISTANCE, so the guard returns before the floored value is ever used. Recorded as dead
  // rather than asserted -- there is no input that distinguishes it. See GAPS.md.
  // Just above the threshold it acts, and hard -- the extension is nearly the whole rest length.
  const acting = { a: vertex('a', 0, 0), b: vertex('b', 0.03, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, acting, 20, 1);
  assert.ok(acting.a.dx < -30, 'and the force is large, being almost the full rest length');
}
{
  // Displacement ACCUMULATES; it is not assigned. Every edge on a node contributes, which is what makes the
  // per-tick reset in `runIterations` necessary.
  const pair = { a: vertex('a', 0, 0), b: vertex('b', 100, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, pair, 20, 1);
  const afterOne = pair.a.dx;
  applyAttraction({ id1: 'a', id2: 'b' }, pair, 20, 1);
  close(pair.a.dx, 2 * afterOne, 'a second application doubles it');
}
{
  // A FIXED node still accumulates. Pinning is honoured only by `integrateNode`, so the unfixed end feels
  // exactly the force it would if neither were pinned.
  const pinned = { a: vertex('a', 0, 0, { fixed: true }), b: vertex('b', 100, 0) };
  const free = { a: vertex('a', 0, 0), b: vertex('b', 100, 0) };
  applyAttraction({ id1: 'a', id2: 'b' }, pinned, 20, 1);
  applyAttraction({ id1: 'a', id2: 'b' }, free, 20, 1);
  assert.notStrictEqual(pinned.a.dx, 0, 'the pinned end accumulates force it will never act on');
  close(pinned.a.dx, free.a.dx, 'and fixedness changes nothing here');
  close(pinned.b.dx, free.b.dx, 'including for the unfixed end');
}
{
  // `coefficient` scales the whole force linearly.
  const at = coefficient => {
    const pair = { a: vertex('a', 0, 0), b: vertex('b', 100, 0) };
    applyAttraction({ id1: 'a', id2: 'b' }, pair, 20, coefficient);
    return pair.a.dx;
  };
  const unit = at(1);
  close(at(2), 2 * unit, 'doubling the coefficient doubles the force');
  close(at(0.5), unit / 2, 'and halving halves it');
  close(at(0), 0, 'a zero coefficient disables attraction');
}

// --- `integrateNode` -------------------------------------------------------------------------------
{
  // The cap applies to the MAGNITUDE, preserving direction. Clamping per axis would pull movement toward the
  // diagonals, so the direction is asserted, not just the distance travelled.
  const node = { x: 0, y: 0, dx: 30, dy: 40 };   // magnitude 50, a 3-4-5 triangle
  integrateNode(node, 5);
  assert.deepStrictEqual([node.x, node.y], [3, 4], 'scaled to length 5 along the same direction');
  close(Math.hypot(node.x, node.y), 5, 'moved exactly the temperature');
  close(Math.atan2(node.y, node.x), Math.atan2(40, 30), 'direction preserved');
}
{
  // Under the cap the full displacement is applied.
  const under = { x: 0, y: 0, dx: 3, dy: 4 };
  integrateNode(under, 10);
  assert.deepStrictEqual([under.x, under.y], [3, 4], 'magnitude 5 < cap 10, so applied in full');
  // Exactly at the cap is also applied in full -- `Math.min` makes the boundary inclusive either way.
  const exact = { x: 0, y: 0, dx: 3, dy: 4 };
  integrateNode(exact, 5);
  assert.deepStrictEqual([exact.x, exact.y], [3, 4]);
  // Negative directions are capped identically.
  const negative = { x: 0, y: 0, dx: -30, dy: -40 };
  integrateNode(negative, 5);
  assert.deepStrictEqual([negative.x, negative.y], [-3, -4]);
  // Position is ADDED to, not replaced.
  const offset = { x: 100, y: 200, dx: 30, dy: 40 };
  integrateNode(offset, 5);
  assert.deepStrictEqual([offset.x, offset.y], [103, 204]);
}
{
  // Zero displacement must not produce NaN -- that is what the EPSILON floor on the magnitude is for.
  const still = { x: 7, y: 9, dx: 0, dy: 0 };
  integrateNode(still, 5);
  assert.deepStrictEqual([still.x, still.y], [7, 9], 'no movement, and no NaN');
  // A zero temperature freezes everything, which is where annealing ends up.
  const frozen = { x: 1, y: 2, dx: 30, dy: 40 };
  integrateNode(frozen, 0);
  assert.deepStrictEqual([frozen.x, frozen.y], [1, 2]);
  // This is the ONLY place `fixed` is honoured during a tick.
  const pinned = { x: 7, y: 9, dx: 30, dy: 40, fixed: true };
  integrateNode(pinned, 5);
  assert.deepStrictEqual([pinned.x, pinned.y], [7, 9], 'fixed nodes do not move');
  assert.deepStrictEqual([pinned.dx, pinned.dy], [30, 40], 'and their accumulator is left as it was');
}

// --- `separatePair` --------------------------------------------------------------------------------
// The two-node case, where the force model is degenerate: any separation is as good as any other, so one is
// chosen outright. The angle is randomised so two two-node graphs do not come out identically aligned.
{
  const spacing = 20;
  const first = vertex('a', 0, 0);
  const second = vertex('b', 10, 0);
  const rest = restLengthOf(first, second, spacing);
  const radius = SEPARATION_FACTOR * rest / 2;
  separatePair(first, second, spacing, constantRandom(0));   // angle 0
  // Placed on a diameter about their former midpoint, which was (5, 0).
  close(first.x, 5 + radius, 'first at +radius from the midpoint');
  close(first.y, 0);
  close(second.x, 5 - radius, 'second diametrically opposite');
  close(second.y, 0);
  close(Math.hypot(first.x - second.x, first.y - second.y), 2 * radius, 'separated by the full diameter');
  // 1.3x the rest length, so they end up further apart than equilibrium rather than exactly at it.
  close(2 * radius, SEPARATION_FACTOR * rest, 'the diameter is SEPARATION_FACTOR times the rest length');
}
{
  // The angle comes from `2 * random.next() * PI`, so 0.25 gives a quarter turn.
  const first = vertex('a', 0, 0);
  const second = vertex('b', 10, 0);
  const radius = SEPARATION_FACTOR * restLengthOf(first, second, 20) / 2;
  separatePair(first, second, 20, constantRandom(0.25));
  close(first.x, 5, 'quarter turn puts them on the vertical through the midpoint');
  close(first.y, radius);
  close(second.x, 5);
  close(second.y, -radius);
  // The midpoint is preserved for two free nodes, whatever the angle.
  close((first.x + second.x) / 2, 5, 'centre unchanged');
  close((first.y + second.y) / 2, 0);
}
{
  // With one end pinned the pair is anchored on it and the radius is DOUBLED, because the pinned node
  // contributes no movement of its own and the pair must still end up a full separation apart.
  const spacing = 20;
  const pinned = vertex('a', 100, 200, { fixed: true });
  const free = vertex('b', 10, 0);
  const radius = SEPARATION_FACTOR * restLengthOf(pinned, free, spacing) / 2;
  separatePair(pinned, free, spacing, constantRandom(0));
  assert.deepStrictEqual([pinned.x, pinned.y], [100, 200], 'the pinned end does not move');
  close(free.x, 100 + 2 * radius, 'the free end is placed at twice the radius from it');
  close(free.y, 200);
  close(Math.hypot(pinned.x - free.x, pinned.y - free.y), 2 * radius,
    'so the final separation matches the both-free case');
}
{
  // Symmetric in which end is pinned: the anchor is whichever is fixed.
  const spacing = 20;
  const free = vertex('a', 10, 0);
  const pinned = vertex('b', 100, 200, { fixed: true });
  const radius = SEPARATION_FACTOR * restLengthOf(free, pinned, spacing) / 2;
  separatePair(free, pinned, spacing, constantRandom(0));
  assert.deepStrictEqual([pinned.x, pinned.y], [100, 200], 'still the pinned end that stays');
  close(free.x, 100 + 2 * radius, 'and the free end placed relative to it');
  close(free.y, 200);
}
{
  // Both pinned: nothing to do, and it must not consume a random value either, or the sequence would shift
  // for every later caller.
  const first = vertex('a', 1, 2, { fixed: true });
  const second = vertex('b', 3, 4, { fixed: true });
  let draws = 0;
  separatePair(first, second, 20, { next: () => { draws++; return 0.5; } });
  assert.deepStrictEqual([first.x, first.y, second.x, second.y], [1, 2, 3, 4], 'untouched');
  assert.strictEqual(draws, 0, 'and it returns before drawing an angle');
}
{
  // `separateEdgeEnds` is `separatePair` resolved through the vertex map.
  const vertices = { n0: vertex('n0', 0, 0), n1: vertex('n1', 10, 0) };
  const radius = SEPARATION_FACTOR * restLengthOf(vertices.n0, vertices.n1, 20) / 2;
  separateEdgeEnds(vertices, { id1: 'n0', id2: 'n1' }, 20, constantRandom(0));
  close(Math.hypot(vertices.n0.x - vertices.n1.x, vertices.n0.y - vertices.n1.y), 2 * radius);
  close(vertices.n0.x, 5 + radius, 'id1 takes the role of `first`');
}

// --- `layoutParameters` ----------------------------------------------------------------------------
const boxOf = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
{
  // Null bounds means no nodes to measure: no temperature and no iterations, but the tightness-derived
  // figures are still produced, because they do not depend on the graph.
  const params = layoutParameters(null, 10, { tightness: 5 });
  assert.strictEqual(params.temperature, 0);
  assert.strictEqual(params.iterations, 0);
  assert.strictEqual(params.repulsionFactor, 40, 'tightness 5 is the neutral midpoint');
  assert.strictEqual(params.naturalDistance, 20);
  assert.strictEqual(params.coeff, 1);
  assert.strictEqual(params.chunk, 20);
}
{
  // Temperature is the larger of the graph's own extent and `120 * sqrt(count)`, halved. A wide starting
  // layout needs a temperature able to cross it; a tightly clustered one still needs room to expand.
  const wide = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 5 });
  assert.strictEqual(wide.temperature, 200, 'extent 400 beats 120*sqrt(4) = 240, halved to 200');
  const tiny = layoutParameters(boxOf(0, 0, 10, 10), 4, { tightness: 5 });
  assert.strictEqual(tiny.temperature, 120, 'extent 10 loses to 240, halved');
  // The extent is the LARGER axis, not the diagonal or the width.
  const tall = layoutParameters(boxOf(0, 0, 10, 900), 4, { tightness: 5 });
  assert.strictEqual(tall.temperature, 450, 'height wins');
  const negative = layoutParameters(boxOf(-200, -150, 200, 150), 4, { tightness: 5 });
  assert.strictEqual(negative.temperature, 200, 'extent is a span, so it is origin-independent');
}
{
  // Iterations grow as `count ** 2.5`, capped at 100 -- and are NOT rounded to an integer, which the driver
  // has to cope with.
  assert.strictEqual(layoutParameters(boxOf(0, 0, 100, 100), 1, { tightness: 5 }).iterations, 0,
    'a single node needs none');
  assert.strictEqual(layoutParameters(boxOf(0, 0, 100, 100), 0, { tightness: 5 }).iterations, 0);
  close(layoutParameters(boxOf(0, 0, 100, 100), 2, { tightness: 5 }).iterations, 2 ** 2.5, 'exactly n**2.5');
  const six = layoutParameters(boxOf(0, 0, 100, 100), 6, { tightness: 5 }).iterations;
  close(six, 6 ** 2.5, 'still under the cap at 6 nodes');
  assert.ok(!Number.isInteger(six), 'and fractional -- 88.18..., not 88');
  assert.strictEqual(layoutParameters(boxOf(0, 0, 100, 100), 7, { tightness: 5 }).iterations, 100,
    '7 nodes would want 129.6, so the cap bites');
  assert.strictEqual(layoutParameters(boxOf(0, 0, 100, 100), 1000, { tightness: 5 }).iterations, 100,
    'and holds however large the graph');
}
{
  // Tightness enters as `1 / 2 ** (0.4 * (t - 5))`, so 5 is exactly neutral and each step scales by ~24%.
  // Repulsion is SQUARED above 1 but linear below, so loosening spreads much harder than tightening compresses.
  const looseness = tightness => 1 / 2 ** (0.4 * (tightness - 5));
  const neutral = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 5 });
  assert.strictEqual(neutral.repulsionFactor, 40, 'midpoint gives exactly 40');
  assert.strictEqual(neutral.naturalDistance, 20, 'and exactly 20');

  const loose = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 1 });
  close(loose.repulsionFactor, 40 * looseness(1) ** 2, 'squared when loosening', 1e-6);
  close(loose.naturalDistance, 20 * looseness(1), 'natural distance stays linear', 1e-6);
  assert.ok(loose.repulsionFactor > 40 * looseness(1), 'so repulsion outruns the linear term');

  const tight = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 10 });
  close(tight.repulsionFactor, 40 * looseness(10), 'linear when tightening -- NOT squared', 1e-9);
  assert.strictEqual(tight.repulsionFactor, 10, 'looseness 0.25 gives 10');
  assert.strictEqual(tight.naturalDistance, 5);
  // Squaring below 1 would make repulsion 40 * 0.0625 = 2.5, so the asymmetry is observable.
  assert.notStrictEqual(tight.repulsionFactor, 40 * looseness(10) ** 2);
}
{
  // Tightness is clamped and defaulted through `clampTightness`, so out-of-range and non-numeric dials do not
  // produce absurd parameters.
  const atTen = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 10 });
  const beyond = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 99 });
  assert.deepStrictEqual(beyond, atTen, 'clamped to the maximum');
  const neutral = layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: 5 });
  for (const invalid of [NaN, undefined, null, 'x', Infinity]) {
    assert.deepStrictEqual(
      layoutParameters(boxOf(0, 0, 400, 300), 4, { tightness: invalid }), neutral,
      `tightness ${String(invalid)} falls back to the default`,
    );
  }
}
{
  // `estTime` is only a cost estimate for progress reporting and nothing reads it, which is why its NaN on an
  // empty graph is preserved rather than guarded. Pinned so the NaN is deliberate, not an accident nobody saw.
  const empty = layoutParameters(boxOf(0, 0, 100, 100), 0, { tightness: 5 });
  assert.ok(Number.isNaN(empty.estTime), 'NaN for an empty graph: 0 * 0 * Math.log(0) is 0 * -Infinity');
  const nullBounds = layoutParameters(null, 10, { tightness: 5 });
  assert.ok(Number.isNaN(nullBounds.estTime), 'and for null bounds, since nodeCount stays 0');
  const single = layoutParameters(boxOf(0, 0, 100, 100), 1, { tightness: 5 });
  assert.strictEqual(single.estTime, 0, 'but 0 for one node, since log(1) is 0');
  const many = layoutParameters(boxOf(0, 0, 100, 100), 6, { tightness: 5 });
  close(many.estTime, many.iterations * 6 * Math.log(6), 'iterations * count * log(count)', 1e-9);
}

// --- `runIterations`: the degenerate short circuits ------------------------------------------------
{
  // One node has nothing to react to, so the run is declared finished rather than iterated. `state.i` jumps to
  // `until`, which is what lets the async driver see completion.
  const vertices = graphOf([{ x: 5, y: 5 }]);
  const state = { i: 0, temperature: 100 };
  runIterations(state, { vertices, edges: [] }, parameters({ iterations: 10, chunk: 3 }), constantRandom(0.5));
  assert.strictEqual(state.i, 3, 'advanced straight to `until`, not to `iterations`');
  assert.deepStrictEqual([vertices.n0.x, vertices.n0.y], [5, 5], 'and a lone node does not move');
}
{
  // But the jitter runs BEFORE the count is known, so even a one-node graph is nudged. `constantRandom(0.5)`
  // hides this, because the jitter is centred on zero -- so this uses a value that does not cancel.
  const vertices = graphOf([{ x: 5, y: 5 }]);
  const state = { i: 0, temperature: 100 };
  runIterations(state, { vertices, edges: [] }, parameters({ iterations: 10, chunk: 3 }), constantRandom(1));
  assert.deepStrictEqual([vertices.n0.x, vertices.n0.y], [6, 6],
    'jittered by spread 2 * (1 - 0.5) before the short circuit');
}
{
  // Two nodes have no preferred orientation, so they are placed on a random diameter and the run ends.
  const spacing = 20;
  const withEdge = graphOf([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
  const state = { i: 0, temperature: 100 };
  runIterations(
    state, { vertices: withEdge, edges: [{ id1: 'n0', id2: 'n1' }] },
    parameters({ iterations: 10, chunk: 4, naturalDistance: spacing }), constantRandom(0.5),
  );
  assert.strictEqual(state.i, 4);
  const expected = SEPARATION_FACTOR * restLengthOf(withEdge.n0, withEdge.n1, spacing);
  close(
    Math.hypot(withEdge.n0.x - withEdge.n1.x, withEdge.n0.y - withEdge.n1.y), expected,
    'separated via the edge', 1e-9,
  );
}
{
  // Two nodes and NO edge takes the `Object.values` branch instead, and must reach the same separation --
  // otherwise a disconnected pair would be handled differently from a connected one.
  const spacing = 20;
  const noEdge = graphOf([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
  const state = { i: 0, temperature: 100 };
  runIterations(
    state, { vertices: noEdge, edges: [] },
    parameters({ iterations: 10, chunk: 4, naturalDistance: spacing }), constantRandom(0.5),
  );
  assert.strictEqual(state.i, 4);
  const expected = SEPARATION_FACTOR * restLengthOf(noEdge.n0, noEdge.n1, spacing);
  close(Math.hypot(noEdge.n0.x - noEdge.n1.x, noEdge.n0.y - noEdge.n1.y), expected, 'same separation', 1e-9);
}
{
  // The count is recomputed from the reset walk each pass rather than cached, so a graph that changes between
  // chunks is handled. Here the graph SHRINKS to two nodes between chunks and the short circuit then fires.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  const graph = { vertices, edges: [] };
  const state = { i: 0, temperature: 100 };
  const params = parameters({ iterations: 20, chunk: 2, naturalDistance: 20 });
  runIterations(state, graph, params, constantRandom(0.5));
  assert.strictEqual(state.i, 2, 'three nodes: iterated normally');
  delete graph.vertices.n2;
  runIterations(state, graph, params, constantRandom(0.5));
  assert.strictEqual(state.i, 4, 'now two nodes: short-circuited to `until`');
  const expected = SEPARATION_FACTOR * restLengthOf(vertices.n0, vertices.n1, 20);
  close(Math.hypot(vertices.n0.x - vertices.n1.x, vertices.n0.y - vertices.n1.y), expected, 'and separated');
}

// --- `runIterations`: chunking and annealing -------------------------------------------------------
{
  // `state` carries the position between calls, so the work can be spread across ticks.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  const graph = { vertices, edges: [{ id1: 'n0', id2: 'n1' }] };
  const state = { i: 0, temperature: 100 };
  const params = parameters({ iterations: 10, chunk: 3 });
  runIterations(state, graph, params, constantRandom(0.5));
  assert.strictEqual(state.i, 3, 'one chunk');
  runIterations(state, graph, params, constantRandom(0.5));
  assert.strictEqual(state.i, 6, 'and another');
  // `until` is clamped to `iterations`, so an oversized chunk cannot overrun the run.
  runIterations(state, graph, { ...params, chunk: 99 }, constantRandom(0.5));
  assert.strictEqual(state.i, 10, 'clamped to iterations, not 6 + 99');
  // A run already at its end is a no-op.
  runIterations(state, graph, params, constantRandom(0.5));
  assert.strictEqual(state.i, 10);
}
{
  // Annealing is linear over the WHOLE run, from `state.temperature` at i=0 to 0 at i=iterations. The cap is
  // isolated here by pinning two nodes far away, so the third's displacement always exceeds the cap and it
  // therefore moves exactly the temperature.
  for (const [startAt, expectedCap] of [[0, 100], [5, 50], [9, 10]]) {
    const vertices = graphOf([
      { x: 0, y: 0, fixed: true }, { x: 1000, y: 0, fixed: true }, { x: 0, y: 1 },
    ]);
    const state = { i: startAt, temperature: 100 };
    const before = { x: vertices.n2.x, y: vertices.n2.y };
    runIterations(
      state, { vertices, edges: [] }, parameters({ iterations: 10, chunk: 1 }), constantRandom(0.5),
    );
    const moved = Math.hypot(vertices.n2.x - before.x, vertices.n2.y - before.y);
    close(moved, expectedCap, `cap at i=${startAt} is temperature * (1 - i/iterations)`, 1e-6);
  }
}
{
  // Because annealing reads `state.i` and not a chunk-local counter, a run split into chunks reaches the same
  // place as a run done in one pass. That equivalence is the reason `state` is external, so it is asserted
  // directly rather than assumed.
  const layout = chunk => {
    const vertices = graphOf([
      { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }, { x: 30, y: 30 }, { x: -20, y: 5 },
    ]);
    const graph = { vertices, edges: [{ id1: 'n0', id2: 'n1' }, { id1: 'n2', id2: 'n3' }] };
    const params = parameters({ iterations: 12, chunk });
    const state = { i: 0, temperature: 100 };
    while (state.i < params.iterations) runIterations(state, graph, params, constantRandom(0.5));
    return Object.values(vertices).map(node => [node.x, node.y]);
  };
  const inOnePass = layout(12);
  for (const chunk of [1, 2, 3, 5]) {
    const chunked = layout(chunk);
    for (let at = 0; at < inOnePass.length; at++) {
      close(chunked[at][0], inOnePass[at][0], `chunk ${chunk}, node ${at} x`, 1e-9);
      close(chunked[at][1], inOnePass[at][1], `chunk ${chunk}, node ${at} y`, 1e-9);
    }
  }
}
{
  // Fractional `iterations` from `layoutParameters` flows straight into the loop bounds. The loop increments
  // `state.i` by whole numbers but compares against a fractional limit, so it OVERSHOOTS -- 88.18 iterations
  // finishes with `state.i` at 89. Benign, because the loop test still precedes each pass, so the annealed
  // temperature can never go negative. Both halves are pinned.
  const params = layoutParameters(boxOf(0, 0, 100, 100), 6, { tightness: 5 });
  assert.ok(!Number.isInteger(params.iterations));
  const vertices = graphOf([
    { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }, { x: 30, y: 30 }, { x: -20, y: 5 }, { x: 9, y: -30 },
  ]);
  const graph = { vertices, edges: [] };
  const state = { i: 0, temperature: params.temperature };
  let chunks = 0;
  while (state.i < params.iterations) {
    runIterations(state, graph, params, constantRandom(0.5));
    chunks += 1;
    assert.ok(chunks < 100, 'terminates despite the fractional bound');
    // The temperature used on the last pass was for an `i` strictly below `iterations`, so it was positive.
    assert.ok(state.temperature * (1 - (state.i - 1) / params.iterations) > 0, 'temperature stayed positive');
  }
  assert.strictEqual(state.i, 89, 'overshoots the fractional 88.18 by less than one iteration');
  assert.ok(state.i > params.iterations, 'so the final index exceeds the nominal count');
  assert.ok(state.i - params.iterations < 1, 'but never by a whole iteration');
}
{
  // Every node's accumulator is zeroed at the start of each pass, so forces do not compound across ticks.
  //
  // Asserting a BOUND on the movement cannot show this, because the temperature caps the step whether or not
  // the accumulator was reset. The DIRECTION can: a stale displacement pointing one way is overwritten by a
  // real force pointing the other. Here the free node sits to the left of a much closer neighbour, so
  // repulsion drives it further left, while the planted accumulator points hard right.
  // Both axes are planted, and both are checked -- one stale component surviving is as wrong as two.
  for (const axis of ['x', 'y']) {
    const along = axis === 'x';
    const vertices = graphOf([
      { x: 0, y: 0, fixed: true },
      along ? { x: 1000, y: 0, fixed: true } : { x: 0, y: 1000, fixed: true },
      along ? { x: -20, y: 0 } : { x: 0, y: -20 },
    ]);
    // Points hard in the +axis direction, opposite to where repulsion will actually drive it.
    vertices.n2.dx = along ? 1e9 : 0;
    vertices.n2.dy = along ? 0 : 1e9;
    const startAt = vertices.n2[axis];
    runIterations(
      { i: 0, temperature: 100 }, { vertices, edges: [] },
      parameters({ iterations: 10, chunk: 1 }), constantRandom(0.5),
    );
    assert.ok(
      vertices.n2[axis] < startAt,
      `the planted +${axis} accumulator was discarded (${axis} moved to ${vertices.n2[axis]} from ${startAt})`,
    );
  }
}
{
  // `runIterations` must actually APPLY attraction, not merely repulsion. A badly over-extended edge between
  // two nodes pulls them together hard enough to beat the repulsion pushing them apart, so their separation
  // shrinks; with attraction removed, repulsion alone can only increase it.
  const withEdge = graphOf([{ x: -500, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 30 }]);
  const withoutEdge = graphOf([{ x: -500, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 30 }]);
  const params = parameters({ iterations: 10, chunk: 4, naturalDistance: 20, repulsionFactor: 40 });
  runIterations({ i: 0, temperature: 100 }, { vertices: withEdge, edges: [{ id1: 'n0', id2: 'n1' }] },
    params, constantRandom(0.5));
  runIterations({ i: 0, temperature: 100 }, { vertices: withoutEdge, edges: [] },
    params, constantRandom(0.5));
  const spanWith = Math.hypot(withEdge.n0.x - withEdge.n1.x, withEdge.n0.y - withEdge.n1.y);
  const spanWithout = Math.hypot(withoutEdge.n0.x - withoutEdge.n1.x, withoutEdge.n0.y - withoutEdge.n1.y);
  assert.ok(spanWith < 1000, `the edge pulled its ends together (span ${spanWith})`);
  assert.ok(spanWith < spanWithout, 'and closer than the same graph with no edge at all');
}
{
  // Attraction is applied for EVERY edge, not just the first -- the loop bound is load-bearing.
  const oneEdge = graphOf([{ x: -500, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 400 }]);
  const twoEdges = graphOf([{ x: -500, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 400 }]);
  const params = parameters({ iterations: 10, chunk: 4, naturalDistance: 20 });
  runIterations({ i: 0, temperature: 100 }, { vertices: oneEdge, edges: [{ id1: 'n0', id2: 'n1' }] },
    params, constantRandom(0.5));
  runIterations(
    { i: 0, temperature: 100 },
    { vertices: twoEdges, edges: [{ id1: 'n0', id2: 'n1' }, { id1: 'n0', id2: 'n2' }] },
    params, constantRandom(0.5),
  );
  const reach = map => Math.hypot(map.n0.x - map.n2.x, map.n0.y - map.n2.y);
  assert.ok(reach(twoEdges) < reach(oneEdge), 'the second edge also pulled, so n2 is closer to n0');
}

// --- `runOrganicSync` ------------------------------------------------------------------------------
{
  // PORT CORRECTION under test. This once took a bare `boxFor` function; the artifact reads
  // `Mg(t.vertices, e.box)`, so the parameter is the SIZES OBJECT and the measurement is `boundsOfNodes`.
  // Asserting the call shape is what stops that regressing -- a bare function would throw here.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  const measured = [];
  const sizes = {
    box: (id, detail) => {
      measured.push([id, detail]);
      return { x1: -5, y1: -5, x2: 5, y2: 5 };
    },
  };
  let completion = null;
  runOrganicSync(
    { vertices, edges: [{ id1: 'n0', id2: 'n1' }] }, sizes, { tightness: 5 }, constantRandom(0.5),
    (resultVertices, extra) => { completion = [resultVertices, extra]; },
  );
  assert.ok(measured.length > 0, 'sizes.box was consulted');
  assert.deepStrictEqual(measured[0][0], 'n0', 'called with the node id');
  assert.strictEqual(completion[0], vertices, 'completion receives the same vertices object');
  assert.deepStrictEqual(completion[1], {}, 'and an empty second argument');
}
{
  // Deliberately curtailed: 5 iterations in one chunk, with the temperature raised to the power 0.72 rather
  // than used directly. This is the "tidy up a bit" path -- a lower temperature over a short run keeps nodes
  // near where the user last saw them.
  //
  // A bound on the movement is too weak to pin any of that (the cap limits the step either way), so the whole
  // pipeline is reconstructed explicitly and the two are required to agree EXACTLY. That pins the curtailed
  // iteration count, the chunk, the 0.72 power and the use of `boundsOfNodes` in one assertion, and it fails if
  // any of them drifts.
  const startFrom = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 0, y: 300 }, { x: 400, y: 300 }];
  const edges = [{ id1: 'n0', id2: 'n1' }];
  const sizes = { box: () => ({ x1: -5, y1: -5, x2: 5, y2: 5 }) };

  const viaSync = graphOf(startFrom);
  runOrganicSync({ vertices: viaSync, edges }, sizes, { tightness: 5 }, constantRandom(0.5), () => {});

  const viaParts = graphOf(startFrom);
  const bounds = boundsOfNodes(viaParts, sizes.box);
  const params = layoutParameters(bounds, Object.keys(viaParts).length, { tightness: 5 });
  params.chunk = 5;
  params.iterations = 5;
  runIterations(
    { temperature: params.temperature ** 0.72, i: 0 }, { vertices: viaParts, edges },
    params, constantRandom(0.5),
  );

  for (const id of Object.keys(viaParts)) {
    close(viaSync[id].x, viaParts[id].x, `${id} x matches the explicit reconstruction`, 1e-12);
    close(viaSync[id].y, viaParts[id].y, `${id} y matches the explicit reconstruction`, 1e-12);
  }
  // And the reconstruction is not vacuous: the graph really did move, and the 0.72 power really is a reduction.
  assert.notStrictEqual(viaSync.n0.x, 0, 'the layout actually ran');
  assert.ok(params.temperature ** 0.72 < params.temperature, 'the 0.72 power lowers the temperature');
  assert.strictEqual(params.iterations, 5, 'curtailed to 5, whatever the graph size would have asked for');
  assert.ok(layoutParameters(bounds, 4, { tightness: 5 }).iterations > 5, 'which is fewer than 4 nodes want');
}

// --- `vertexBoxes` ---------------------------------------------------------------------------------
{
  // Boxes come back in the node's own coordinates and must be translated onto its position before they can
  // contribute to the layout bounds.
  const vertices = graphOf([{ x: 100, y: 200 }, { x: 0, y: 0 }]);
  const boxes = vertexBoxes(vertices, id => (id === 'n1' ? null : { x1: -5, y1: -5, x2: 5, y2: 5 }));
  assert.deepStrictEqual(boxes, [{ x1: 95, y1: 195, x2: 105, y2: 205 }],
    'translated onto the vertex, and the unmeasurable node contributes nothing');
  // Detail level 2 -- the full extent including labels and glyphs -- because the bounds set the initial
  // temperature and must cover what the user actually sees.
  const requested = [];
  vertexBoxes(vertices, (id, detail) => { requested.push([id, detail]); return null; });
  assert.deepStrictEqual(requested, [['n0', 2], ['n1', 2]], 'every vertex measured at detail 2');
  assert.deepStrictEqual(vertexBoxes({}, () => null), [], 'no vertices, no boxes');
  assert.deepStrictEqual(vertexBoxes(vertices, () => null), [], 'nothing measurable, no boxes');
}

// --- `runOrganicAsync` -----------------------------------------------------------------------------
{
  // Progress is interpolated between `progressFrom` and `progressTo`, letting the caller reserve a slice of an
  // overall progress bar, and is reported on BOTH buses -- the legacy trigger and the modern fire.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  const legacy = [];
  const modern = [];
  const completion = await new Promise(resolve => {
    runOrganicAsync(
      { fire: (name, payload) => modern.push([name, { ...payload }]) },
      { trigger: (...args) => legacy.push(args) },
      { vertices, edges: [] },
      parameters({ iterations: 8, chunk: 2 }),
      0.2, 0.6,
      constantRandom(0.5),
      (resultVertices, extra) => resolve([resultVertices, extra]),
    );
  });
  assert.strictEqual(completion[0], vertices, 'completion receives the vertices');
  assert.deepStrictEqual(completion[1], {}, 'and an empty second argument -- matching runOrganicSync');
  // Chunks of 2 over 8 iterations report at i = 2, 4, 6 and then complete at 8 without a further report.
  const expected = [2, 4, 6].map(at => 0.2 + (0.6 - 0.2) * (at / 8));
  assert.strictEqual(modern.length, 3, 'no progress event on the completing pass');
  modern.forEach(([name, payload], at) => {
    assert.strictEqual(name, 'progress');
    assert.strictEqual(payload.task, 'layout');
    close(payload.progress, expected[at], `modern progress ${at}`, 1e-9);
  });
  legacy.forEach((args, at) => {
    assert.strictEqual(args[0], 'progress');
    assert.strictEqual(args[1], 'layout', 'legacy bus takes the task as a positional argument');
    close(args[2], expected[at], `legacy progress ${at}`, 1e-9);
  });
  assert.strictEqual(legacy.length, modern.length, 'both buses see the same number of reports');
}
{
  // A run with nothing to do completes without reporting progress at all.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  const events = [];
  await new Promise(resolve => {
    runOrganicAsync(
      { fire: (...args) => events.push(args) }, { trigger: (...args) => events.push(args) },
      { vertices, edges: [] }, parameters({ iterations: 0, chunk: 3 }), 0, 1,
      constantRandom(0.5), () => resolve(),
    );
  });
  assert.strictEqual(events.length, 0, 'i 0 >= iterations 0, so it completes immediately');
}
{
  // The degenerate short circuits reach completion through the async driver too, because they set `state.i`
  // to `until` rather than merely returning -- otherwise a one-node graph would spin forever.
  for (const [label, list] of [['one node', [{ x: 0, y: 0 }]], ['two nodes', [{ x: 0, y: 0 }, { x: 9, y: 0 }]]]) {
    const vertices = graphOf(list);
    const events = [];
    const done = await new Promise(resolve => {
      runOrganicAsync(
        { fire: (...args) => events.push(args) }, { trigger: () => {} },
        { vertices, edges: [] }, parameters({ iterations: 10, chunk: 20 }), 0, 1,
        constantRandom(0.5), () => resolve(true),
      );
    });
    assert.strictEqual(done, true, `${label} completes`);
    assert.strictEqual(events.length, 0, `${label} needs no progress reports`);
  }
}
{
  // The driver keeps its position in a local `state`, so `params` is not written to -- it can be shared
  // between concurrent runs.
  const params = parameters({ iterations: 6, chunk: 2 });
  const snapshot = JSON.stringify(params);
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]);
  await new Promise(resolve => {
    runOrganicAsync(
      { fire: () => {} }, { trigger: () => {} }, { vertices, edges: [] }, params, 0, 1,
      constantRandom(0.5), () => resolve(),
    );
  });
  assert.strictEqual(JSON.stringify(params), snapshot, 'params untouched');
}

// --- `orientToFurthest` ----------------------------------------------------------------------------
// Cosmetic, but about STABILITY rather than aesthetics: the force model has no preferred orientation, so two
// runs on one graph can settle into the same shape at different angles. Pinning the rotation to a property of
// the result makes successive layouts comparable.
{
  // The furthest node from the centroid ends up on the positive x axis.
  const vertices = graphOf([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 1, y: 1 }, { x: -1, y: -1 }]);
  orientToFurthest(vertices);
  const nodes = Object.values(vertices);
  const centreX = nodes.reduce((sum, node) => sum + node.x, 0) / nodes.length;
  const centreY = nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length;
  const furthest = nodes.reduce(
    (best, node) => (Math.hypot(node.x - centreX, node.y - centreY) > Math.hypot(best.x - centreX, best.y - centreY)
      ? node : best),
  );
  close(Math.atan2(furthest.y - centreY, furthest.x - centreX), 0, 'furthest node lies along +x', 1e-9);
  assert.ok(furthest.x - centreX > 0, 'positive x, not negative');
}
{
  // A rotation about the centroid: the centroid is fixed, and every pairwise distance is preserved.
  const before = graphOf([{ x: 10, y: 3 }, { x: -40, y: 90 }, { x: 7, y: -22 }, { x: 60, y: 15 }]);
  const after = graphOf([{ x: 10, y: 3 }, { x: -40, y: 90 }, { x: 7, y: -22 }, { x: 60, y: 15 }]);
  const centroid = map => {
    const nodes = Object.values(map);
    return [nodes.reduce((s, n) => s + n.x, 0) / nodes.length, nodes.reduce((s, n) => s + n.y, 0) / nodes.length];
  };
  const [beforeX, beforeY] = centroid(before);
  orientToFurthest(after);
  const [afterX, afterY] = centroid(after);
  close(afterX, beforeX, 'centroid x preserved', 1e-9);
  close(afterY, beforeY, 'centroid y preserved', 1e-9);
  const ids = Object.keys(before);
  for (let a = 0; a < ids.length; a++) {
    for (let b = a + 1; b < ids.length; b++) {
      close(
        Math.hypot(after[ids[a]].x - after[ids[b]].x, after[ids[a]].y - after[ids[b]].y),
        Math.hypot(before[ids[a]].x - before[ids[b]].x, before[ids[a]].y - before[ids[b]].y),
        `distance ${ids[a]}-${ids[b]} preserved`, 1e-9,
      );
    }
  }
  // Idempotent: once oriented, orienting again changes nothing.
  const twice = Object.values(after).map(node => [node.x, node.y]);
  orientToFurthest(after);
  Object.values(after).forEach((node, at) => {
    close(node.x, twice[at][0], `re-orienting is a no-op (x, node ${at})`, 1e-9);
    close(node.y, twice[at][1], `re-orienting is a no-op (y, node ${at})`, 1e-9);
  });
}
{
  // Skipped below three nodes, where orientation carries no information.
  for (const list of [[], [{ x: 3, y: 4 }], [{ x: 0, y: 0 }, { x: 100, y: 100 }]]) {
    const vertices = graphOf(list);
    const snapshot = JSON.stringify(vertices);
    orientToFurthest(vertices);
    assert.strictEqual(JSON.stringify(vertices), snapshot, `${list.length} nodes: untouched`);
  }
  // And skipped entirely when ANY node is fixed, since those positions are the caller's instruction and
  // must not be rotated away.
  for (const fixedAt of ['n0', 'n1', 'n2']) {
    const vertices = graphOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]);
    vertices[fixedAt].fixed = true;
    const snapshot = JSON.stringify(vertices);
    orientToFurthest(vertices);
    assert.strictEqual(JSON.stringify(vertices), snapshot, `${fixedAt} fixed: whole layout untouched`);
  }
  // Three nodes with none fixed IS rotated -- otherwise the guards above could not fail.
  const rotated = graphOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]);
  const snapshot = JSON.stringify(rotated);
  orientToFurthest(rotated);
  assert.notStrictEqual(JSON.stringify(rotated), snapshot, 'the unguarded case does rotate');
}
{
  // Ties keep the FIRST of the equally distant nodes, because the comparison is strict `>`. Pinned because a
  // `>=` would make the result depend on iteration order.
  const vertices = graphOf([{ x: 100, y: 0 }, { x: -100, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]);
  orientToFurthest(vertices);
  // n0 and n1 are equidistant from the centroid at (0,0); n0 wins and lands on +x, so it keeps its position.
  close(vertices.n0.y, 0, 'the first of the tied nodes is the one brought onto the axis');
  assert.ok(vertices.n0.x > 0, 'and it lands on positive x');
}

console.log('MODULE: all assertions passed');
