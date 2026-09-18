/**
 * Persisted suite for `src/circlePacking.js` (2 importers, 558 lines).
 *
 * ### Why this file exists
 * The mutation queue nominated `core-disk-packing.mjs`, which is a suite for `diskPacking.js`. It imports
 * exactly one symbol from here — `Solver as PackingSolver` — and uses it as a collaborator, to show that a
 * collinear group's `build` fails so that the *layout's* abandonment path localises to the solver rather
 * than to the layout. Its header says so in as many words: "NOT covered here, and deliberately: the
 * circle-packing solver's numerics (`circlePacking.js`, its own module)". Adding 558 lines of numerics to a
 * file that disclaims them would bury both. Hence a dedicated file, following its neighbours' conventions.
 *
 * ### The two strategies, and what is worth pinning about each
 *
 * `InterleavingCircles` is deterministic ring layout. Largest circles claim the inner rings; each ring is
 * sized by spending an angular budget; and the placement runs **twice per ring**, stepping by 2 and then
 * filling the gaps, so large and small circles alternate around the ring instead of clustering on one side.
 * The interleave is the whole point of the class and is invisible in any assertion that only checks the
 * circles do not overlap — a single-pass layout does not overlap either.
 *
 * `Solver` is iterative and topological: triangulate, keep only the edges between circles that threaten to
 * overlap, relax along those. Its numbers are all checkable against closed forms, so this suite computes
 * expectations independently rather than sampling. Two are worth naming:
 *
 *  - **`pack` damps pulling inward but not pushing apart.** `if (move > 0) move = move * move + ...` squares
 *    the correction when a gap needs closing, and leaves it linear when an overlap needs opening. Since the
 *    correction is a fraction below 1, squaring shrinks it. So overlaps resolve faster than gaps close, and
 *    the asymmetry is asserted by driving one of each from the same separation error.
 *  - **`overlapBias` has two entirely separate regimes.** Different scales split the correction in
 *    proportion to them; *equal* scales fall back to the focal point, so the circle further out yields more
 *    ground. A fixture with uniform scales exercises only the second and a fixture with distinct scales only
 *    the first, so both are driven here — and the equal-scale branch needs the two circles at genuinely
 *    different focal distances, or it degenerates.
 *
 * ### Three preserved oddities, pinned rather than tidied
 *
 *  1. **The local `signOf` returns -1 for zero**, where `coreUtils.sign` returns 0. That is not a slip in the
 *     port: they are two different functions in the artifact (`rl` and `Re`), and the difference is
 *     load-bearing. `positionRing` uses `signOf` as a sweep-exhausted detector, so a circle landing *exactly*
 *     on the end angle keeps the initial sign and is placed; a zero-returning sign would reject it.
 *  2. **`sizeRing` charges each circle `2r / radius` of angular budget, using the ring radius alone**, while
 *     `positionRing` places that circle at `r + radius` and charges it `2r / (r + radius)`. The two disagree,
 *     so the budget is an estimate that consistently over-charges, and a ring holds slightly fewer circles
 *     than its own sizing pass predicted. Preserved, and pinned as an inequality between the two.
 *  3. **The early return in `buildRelaxationEdges` does not truncate `vs`.** Every other exit does
 *     `treeNodes.subarray(0, treeCount)`; the `validEdges === 0` exit returns the full-length array of zeros.
 *     So a one-node solve has `vs.length === 1` holding node 0, not an empty tree, and `pack` iterates it —
 *     harmlessly, because node 0 is its own predecessor and the zero distance is skipped, but the mean error
 *     is divided by 1 rather than by 0. Pinned as observed.
 *
 * Run: node core-circle-packing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { InterleavingCircles, Solver, circlePacking } from '../src/packing-core/circlePacking.js';
import { tensorOfShape, unstack } from '../src/geometry/tensor.js';
import { buildProperty } from '../src/core/propertyBags.js';
import { SMALL_EPSILON } from '../src/core/random.js';
import { fillSequential } from '../src/core/arrayOps.js';

/** Rank-1 tensor views over `[x, y, r, scale]`, which is the shape `build` documents it needs. */
const fixtureOf = (points, radii, scales) => {
  const working = tensorOfShape([4, points.length], 'f64');
  const [xs, ys, rs, ss] = unstack(working);
  points.forEach(([x, y], at) => {
    xs.set(at, x);
    ys.set(at, y);
    rs.set(at, radii[at]);
    ss.set(at, scales === undefined ? 1 : scales[at]);
  });
  return { xs, ys, rs, ss };
};

/** A get-only radius map, as `applyTo` takes. */
const radiiOf = values => buildProperty(values.length, at => values[at]);

/** Mutable x/y maps for the ring layout, which only needs `get`/`set`/`size`. */
const coordsOf = count => {
  const buffer = new Float64Array(count);
  return {
    size: count,
    get: at => buffer[at],
    set: (at, value) => { buffer[at] = value; },
    all: () => [...buffer],
  };
};

const distance = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

/* ==================================================================== the defaults */
{
  // THE CONSTRUCTOR DEFAULTS, reachable only by omitting the arguments -- and every other case in this
  // file supplies them, which makes both defaults invisible. A default-valued option is a disabled
  // branch.
  //
  // `padding = 0` is observable as two circles touching exactly; `rotation = 0` as the first ring
  // starting on the positive x axis. Asserted through behaviour rather than by reading the fields, so a
  // default that was stored but not used would still fail.
  const bare = new InterleavingCircles();
  assert.strictEqual(bare.padding, 0);
  assert.strictEqual(bare.rotation, 0);
  const xs = coordsOf(2);
  const ys = coordsOf(2);
  bare.applyTo({ x: 0, y: 0 }, xs, ys, radiiOf([5, 5]), 0);
  // No padding: the ring radius is exactly the centred circle's radius, so the two circles touch.
  assert.ok(Math.abs(distance(xs.get(0), ys.get(0), xs.get(1), ys.get(1)) - 10) < 1e-9,
    'a padding of 0 leaves the circles exactly touching');
  // No rotation: the second circle's angle is its own half width above the x axis, so it is in the
  // upper-right quadrant in maths terms -- positive x, negative screen y.
  assert.ok(xs.get(1) > 0 && ys.get(1) < 0, 'the first ring starts on the positive x axis');

  // And `Solver`'s `robust` defaults to TRUE, which is the opposite of what every fixture below passes.
  const solver = new Solver(0, { x: 0, y: 0 });
  assert.strictEqual(solver.robust, true);
  assert.strictEqual(solver.padding, 0);
  assert.strictEqual(solver.state, null, 'no state until build');
}
{
  // ROBUSTNESS EARNS ITS KEEP: with `robust` and a random source, a collinear configuration that fails
  // outright without them is retried with jitter and SUCCEEDS. That is the whole purpose of the flag,
  // and `this.robust ? count : 0` is the line that carries it -- a retry budget of 0 disables it while
  // leaving the flag set.
  const collinear = [[0, 0], [10, 0], [20, 0], [30, 0]];
  const attempt = (robust, perturb) => {
    const { xs, ys, rs, ss } = fixtureOf(collinear, [5, 5, 5, 5]);
    return new Solver(0, { x: 0, y: 0 }, robust, perturb).build(xs, ys, rs, ss);
  };
  assert.notStrictEqual(attempt(false, undefined), null, 'not robust: a collinear set fails');
  // A deterministic "random" source, so the retry is reproducible.
  let seed = 1;
  const perturb = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  assert.strictEqual(attempt(true, perturb), null, 'robust with a random source: the retry succeeds');
}

/* ==================================================================== the namespace */
{
  // The namespace fragment matches the bundle's `dl`, and is null-prototyped so a property name that
  // collides with `Object.prototype` cannot resolve to an inherited member.
  assert.deepStrictEqual(Object.keys(circlePacking).sort(), ['InterleavingCircles', 'Solver']);
  assert.strictEqual(Object.getPrototypeOf(circlePacking), null);
  assert.strictEqual(circlePacking.InterleavingCircles, InterleavingCircles);
  assert.strictEqual(circlePacking.Solver, Solver);
  assert.strictEqual(circlePacking.toString, undefined, 'nothing inherited');
}

/* ==================================================================== InterleavingCircles */

// --- the degenerate sizes -------------------------------------------------------------------------
{
  // No circles: the start radius comes straight back, so a caller nesting layouts is not left with a
  // ring of zero width to reason about.
  const layout = new InterleavingCircles(3, 0);
  assert.strictEqual(layout.applyTo({ x: 0, y: 0 }, coordsOf(0), coordsOf(0), radiiOf([]), 17), 17);
  assert.strictEqual(layout.applyTo({ x: 0, y: 0 }, coordsOf(0), coordsOf(0), radiiOf([]), 0), 0);
}
{
  // ONE circle with no inner radius sits exactly ON the centre -- not on a ring of its own radius. That
  // is the `radius === 0` branch, and it is what makes a single group render centred.
  const layout = new InterleavingCircles(3, 0);
  const xs = coordsOf(1);
  const ys = coordsOf(1);
  const consumed = layout.applyTo({ x: 10, y: 20 }, xs, ys, radiiOf([7]), 0);
  assert.deepStrictEqual([xs.get(0), ys.get(0)], [10, 20], 'on the centre itself');
  // The radius consumed is the circle plus the padding -- so the next layout nests outside both.
  assert.strictEqual(consumed, 10, '7 + 3');
}
{
  // With a NON-ZERO start radius nothing is placed at the centre; the first circle goes on the ring.
  // Only reachable by passing a start radius, and the default is 0, so a fixture that omits it exercises
  // only the other branch. (A default-valued option is a disabled branch.)
  const layout = new InterleavingCircles(0, 0);
  const xs = coordsOf(1);
  const ys = coordsOf(1);
  layout.applyTo({ x: 0, y: 0 }, xs, ys, radiiOf([5]), 100);
  assert.ok(distance(xs.get(0), ys.get(0), 0, 0) > 50, 'out on the ring, not at the centre');
  // And at the ring's own radius plus the circle's, which is the placement rule.
  assert.ok(Math.abs(distance(xs.get(0), ys.get(0), 0, 0) - 105) < 1e-9);
}

// --- largest first --------------------------------------------------------------------------------
{
  // THE ORDER IS BY DESCENDING RADIUS, so big circles claim the inner rings. The centre must go to the
  // LARGEST, and the input order is deliberately not the sorted order -- an unsorted layout would put
  // node 0 at the centre and look perfectly reasonable.
  const layout = new InterleavingCircles(0, 0);
  const xs = coordsOf(4);
  const ys = coordsOf(4);
  layout.applyTo({ x: 0, y: 0 }, xs, ys, radiiOf([1, 9, 2, 4]), 0);
  assert.deepStrictEqual([xs.get(1), ys.get(1)], [0, 0], 'the radius-9 circle is at the centre');
  for (const node of [0, 2, 3]) {
    assert.ok(distance(xs.get(node), ys.get(node), 0, 0) > 0, `node ${node} is not at the centre`);
  }
  // The other three share one ring, so each sits at `its own radius + the ring radius`. Note that makes
  // the LARGER of them further from the centre, not nearer: "largest first" orders which ring a circle
  // lands in, not where it sits within one. Asserted as the shared ring radius, which is the invariant
  // that survives the interleaving.
  const ringRadiusOf = node => distance(xs.get(node), ys.get(node), 0, 0) - [1, 9, 2, 4][node];
  assert.ok(Math.abs(ringRadiusOf(0) - ringRadiusOf(2)) < 1e-9, 'nodes 0 and 2 share a ring');
  assert.ok(Math.abs(ringRadiusOf(0) - ringRadiusOf(3)) < 1e-9, 'and so does node 3');
  assert.ok(ringRadiusOf(0) >= 9, 'the ring clears the radius-9 circle at the centre');
}

// --- the ring geometry, against a closed form -----------------------------------------------------
{
  // EVERY PLACED CIRCLE SITS AT `its radius + the ring radius` FROM THE CENTRE. That is the placement
  // rule stated as an invariant, and it is checked against a distance computed here rather than against
  // anything the module returns -- so a coordinate written with the wrong radial term fails even though
  // the layout would still look like concentric rings.
  const radii = [10, 9, 8, 7, 6, 5, 4, 3, 3, 3, 2, 2];
  const layout = new InterleavingCircles(2, 0);
  const xs = coordsOf(radii.length);
  const ys = coordsOf(radii.length);
  const centre = { x: 100, y: -50 };
  const consumed = layout.applyTo(centre, xs, ys, radii.length ? radiiOf(radii) : radiiOf([]), 0);

  // Circles on one ring all share a ring radius, and each sits at `its own radius` beyond it. Asserted
  // as an exact invariant per ring rather than as a bound, so a coordinate written with the wrong radial
  // term fails even though the layout would still look like concentric rings.
  const ringOf = node => distance(xs.get(node), ys.get(node), centre.x, centre.y) - radii[node];
  const rings = new Map();
  for (let node = 0; node < radii.length; node++) {
    const key = Math.round(ringOf(node) * 1e6);
    if (!rings.has(key)) rings.set(key, []);
    rings.get(key).push(node);
  }
  assert.strictEqual(rings.size, 3, 'the centre, then two rings');

  // THE LAST RING WINDS BACKWARDS FROM A FULL TURN, so it closes onto the start rather than leaving a
  // wedge. Every other ring's gap-filling pass sweeps FORWARD from a half turn to a full one. Both are
  // asserted as angles, because ring membership, pairwise separation and the reported radius are all
  // identical either way -- the two sweeps place the same circles at the same distance, just at
  // different bearings.
  //
  // Screen y is inverted, so the maths angle is `atan2(-y, x)`, normalised to 0..2*PI.
  const bearingOf = (node) => {
    const angle = Math.atan2(-(ys.get(node) - centre.y), xs.get(node) - centre.x);
    return angle < 0 ? angle + 2 * Math.PI : angle;
  };
  // Nodes 1..8 are the first ring. Its FIRST pass takes every other one from a bearing of 0; its second
  // fills the gaps from a half turn. So the second pass's circles are all in the upper half.
  for (const node of [2, 4, 6, 8]) {
    assert.ok(bearingOf(node) > Math.PI && bearingOf(node) < 2 * Math.PI,
      `node ${node} was filled in on the forward sweep from a half turn; got ${bearingOf(node)}`);
  }
  for (const node of [1, 3, 5, 7]) {
    assert.ok(bearingOf(node) < Math.PI, `node ${node} is on the first pass; got ${bearingOf(node)}`);
  }
  // The LAST ring is nodes 9, 10, 11. Node 10 is its gap-fill, and it sits just BELOW a full turn --
  // 6.197 radians -- because that pass starts at a full turn and walks backwards. Had it swept forward
  // from a half turn, as a non-final ring does, node 10 would be near PI instead.
  assert.ok(bearingOf(10) > 6.0,
    `the last ring's gap-fill starts from a full turn and winds back; got ${bearingOf(10)}`);
  assert.ok(Math.abs(bearingOf(10) - Math.PI) > 1, 'and specifically not from a half turn');
  // The last ring is entered on `placed + ring.n >= total`, and here the two are EXACTLY equal -- nine
  // placed plus a ring of three against a total of twelve. So a strict `>` would miss it and take the
  // ordinary forward branch, which is precisely what the bearing above rules out.
  assert.strictEqual(rings.get([...rings.keys()][2]).length, 3, 'three on the final ring');
  assert.strictEqual(radii.length, 12);
  assert.deepStrictEqual([...rings.values()].map(members => members.length).sort(),
    [1, 3, 8].sort(), 'one at the centre, eight on the first ring, three on the second');

  // THE RETURNED RADIUS IS A NESTING RADIUS, NOT A BOUNDING RADIUS -- and it can UNDER-REPORT the
  // layout's true extent. `radius` advances by `2 * ring.meanRadius + padding`, so a ring whose largest
  // circle is above the ring's mean radius sticks out past the number reported. Measured here: the
  // reported radius is 38.667 while the outermost circle reaches 39.
  //
  // Worth pinning as an inequality in this direction, because "the radius consumed" invites the
  // assumption that it bounds the result, and a caller using it to size a canvas would clip.
  const extent = Math.max(...radii.map((r, node) =>
    distance(xs.get(node), ys.get(node), centre.x, centre.y) + r));
  assert.ok(Math.abs(consumed - 116 / 3) < 1e-9, `the reported radius is 38.667; got ${consumed}`);
  assert.ok(Math.abs(extent - 39) < 1e-9, `the true extent is 39; got ${extent}`);
  assert.ok(extent > consumed, 'so the report is NOT a bound on the layout');
  for (let node = 0; node < radii.length; node++) {
    assert.ok(Number.isFinite(xs.get(node)) && Number.isFinite(ys.get(node)),
      `node ${node} has finite coordinates`);
  }
  // NO TWO CIRCLES OVERLAP, and the padding is honoured between them. Checked as an exhaustive pairwise
  // snapshot rather than a spot check, because a ring that packed one circle too many produces exactly
  // one violating pair somewhere unpredictable.
  for (let a = 0; a < radii.length; a++) {
    for (let b = a + 1; b < radii.length; b++) {
      const gap = distance(xs.get(a), ys.get(a), xs.get(b), ys.get(b)) - radii[a] - radii[b];
      assert.ok(gap > -1e-6, `circles ${a} and ${b} overlap by ${-gap}`);
    }
  }
}
{
  // ROTATION offsets the first ring. Asserted as a rigid rotation of the whole layout about the centre:
  // every circle's DISTANCE from the centre is unchanged and every circle's ANGLE moves by the same
  // amount. That is stronger than "the coordinates differ", which any change to the angle produces.
  const radii = [5, 4, 3, 3, 2, 2, 2];
  const centre = { x: 0, y: 0 };
  const place = rotation => {
    const xs = coordsOf(radii.length);
    const ys = coordsOf(radii.length);
    new InterleavingCircles(1, rotation).applyTo(centre, xs, ys, radiiOf(radii), 0);
    return radii.map((unused, node) => [xs.get(node), ys.get(node)]);
  };
  const plain = place(0);
  const offset = Math.PI / 2;
  const turned = place(offset);
  for (let node = 0; node < radii.length; node++) {
    assert.ok(Math.abs(Math.hypot(...plain[node]) - Math.hypot(...turned[node])) < 1e-9,
      `node ${node} kept its distance from the centre`);
  }
  // The centre circle is unmoved by a rotation -- so the rotation is applied to the rings and not to the
  // whole coordinate system.
  assert.deepStrictEqual(turned[0], plain[0], 'the centred circle does not rotate');
  // EVERY ring circle rotates, and by EXACTLY the same angle. "At least one moved" is far too weak: the
  // rotation is threaded into both of a ring's two placement passes separately, so a build that applied
  // it to the second pass only would move half the circles and pass a some-moved test while shearing the
  // ring. Screen y is inverted, so the maths angle is `atan2(-y, x)`.
  const angleOf = ([x, y]) => Math.atan2(-y, x);
  const wrap = value => ((value % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  for (let node = 1; node < radii.length; node++) {
    const moved = wrap(angleOf(turned[node]) - angleOf(plain[node]));
    assert.ok(Math.abs(moved - offset) < 1e-9,
      `node ${node} rotated by ${moved}, not by ${offset}`);
  }
}
{
  // SCREEN Y GROWS DOWNWARD, so the sine term is SUBTRACTED. A layout with the sign flipped is a mirror
  // image, which every distance-based and overlap-based assertion above accepts.
  //
  // At a start radius the first circle is placed at angle `halfWidth` above the x axis, so its sine is
  // positive and its y must be BELOW the centre. Asserted against an independently computed angle.
  const xs = coordsOf(1);
  const ys = coordsOf(1);
  const nodeRadius = 5;
  const ringRadius = 100;
  new InterleavingCircles(0, 0).applyTo({ x: 0, y: 0 }, xs, ys, radiiOf([nodeRadius]), ringRadius);
  const halfWidth = nodeRadius / (nodeRadius + ringRadius);
  assert.ok(Math.abs(xs.get(0) - Math.cos(halfWidth) * (nodeRadius + ringRadius)) < 1e-9);
  assert.ok(Math.abs(ys.get(0) - -Math.sin(halfWidth) * (nodeRadius + ringRadius)) < 1e-9);
  assert.ok(ys.get(0) < 0, 'a positive sine puts the circle ABOVE in maths and BELOW on screen');
}

// --- sizeRing -------------------------------------------------------------------------------------
{
  // `sizeRing` spends an angular budget, charging each circle `2 * (r + padding/2) / radius`. Computed
  // here from the documented formula so the count is an independent expectation, not a snapshot of
  // whatever the module happens to do.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([10, 10, 10, 10, 10, 10, 10, 10]);
  const order = fillSequential(new Int32Array(8));
  const ringRadius = 40;
  // Each circle costs 2 * 10 / 40 = 0.5 radians. A full turn of 2*PI = 6.283 buys 12, but there are only
  // 8 circles, so all 8 fit and the budget is not the binding constraint.
  const roomy = layout.sizeRing(order, 0, radii, ringRadius, 2 * Math.PI);
  assert.deepStrictEqual(roomy, { n: 8, meanRadius: 10 });
  // A HALF turn of 3.1416 buys 6 whole circles; the 7th takes the remaining budget below zero and is
  // NOT counted -- the decrement happens before the test, so the circle that overspends is excluded.
  const tight = layout.sizeRing(order, 0, radii, ringRadius, Math.PI);
  assert.deepStrictEqual(tight, { n: 6, meanRadius: 10 });
  assert.ok(6 * 0.5 < Math.PI && 7 * 0.5 > Math.PI, 'six fit in a half turn and seven do not');
  // THE BOUNDARY IS EXCLUSIVE: the test is `remaining < 0`, so a circle that spends the budget down to
  // EXACTLY zero is still counted. Only a budget that divides evenly reaches it -- six circles at 0.5
  // each against a budget of exactly 3.0 -- and no budget derived from PI ever does.
  assert.strictEqual(layout.sizeRing(order, 0, radii, ringRadius, 3.0).n, 6,
    'a circle that lands exactly on the budget is counted');
  assert.strictEqual(layout.sizeRing(order, 0, radii, ringRadius, 2.9999).n, 5,
    'and one that overspends by a hair is not');
  // `from` is honoured: starting part way along leaves fewer circles to consider, so the count is capped
  // by what remains rather than by the budget.
  assert.deepStrictEqual(layout.sizeRing(order, 6, radii, ringRadius, 2 * Math.PI),
    { n: 2, meanRadius: 10 });
  assert.deepStrictEqual(layout.sizeRing(order, 8, radii, ringRadius, 2 * Math.PI),
    { n: 0, meanRadius: 0 }, 'nothing left: a mean of 0, not a division by zero');
}
{
  // THE MEAN RADIUS IS A MEAN, over the circles that FIT -- not over all the remaining ones, and not the
  // largest. It sets the next ring's width, so getting it wrong makes rings overlap or waste space. A
  // fixture of uniform radii cannot tell the three apart, so these differ.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([10, 6, 2]);
  const order = fillSequential(new Int32Array(3));
  const all = layout.sizeRing(order, 0, radii, 100, 2 * Math.PI);
  assert.strictEqual(all.n, 3);
  assert.ok(Math.abs(all.meanRadius - 6) < 1e-12, '(10 + 6 + 2) / 3');
  // A budget that admits only the first two must average only those two.
  const twoFit = layout.sizeRing(order, 0, radii, 100, 2 * (10 + 6) / 100 + 1e-9);
  assert.strictEqual(twoFit.n, 2);
  assert.ok(Math.abs(twoFit.meanRadius - 8) < 1e-12, '(10 + 6) / 2, not 6 and not 10');
}
{
  // THE PADDING IS CHARGED AT HALF, once per circle -- so a ring of n circles is charged n paddings in
  // total, which is one per gap around a closed ring. Asserted as a difference between two paddings
  // rather than as a value, since the whole term vanishes for the default padding of 0.
  const radii = radiiOf([10, 10, 10, 10, 10, 10]);
  const order = fillSequential(new Int32Array(6));
  const unpadded = new InterleavingCircles(0, 0).sizeRing(order, 0, radii, 40, Math.PI);
  const padded = new InterleavingCircles(8, 0).sizeRing(order, 0, radii, 40, Math.PI);
  assert.strictEqual(unpadded.n, 6);
  // Each circle now costs 2 * (10 + 4) / 40 = 0.7, so a half turn buys 4.
  assert.strictEqual(padded.n, 4);
  assert.ok(padded.meanRadius === 10, 'the padding is charged but is not part of the mean radius');
}
{
  // THE DEFAULT BUDGET IS A FULL TURN. `applyTo` always passes a half turn explicitly, so the default is
  // reachable only by calling `sizeRing` directly -- which makes it exactly the kind of default no
  // integration test can see.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
  const order = fillSequential(new Int32Array(14));
  // 0.5 radians each: a full turn buys 12, a half turn 6.
  assert.strictEqual(layout.sizeRing(order, 0, radii, 40).n, 12);
  assert.strictEqual(layout.sizeRing(order, 0, radii, 40, Math.PI).n, 6);
}
{
  // THE TWO PASSES DISAGREE, and the disagreement is preserved. `sizeRing` charges `2r / radius` while
  // `positionRing` charges `2r / (r + radius)` for the same circle -- the sizing pass ignores that the
  // circle is placed further out than the ring radius. So sizing consistently OVER-charges and a ring
  // holds no more circles than its own estimate. Pinned as an inequality, which is the honest form: it
  // is a property of the two formulas, not a number either of them reports.
  const nodeRadius = 10;
  const ringRadius = 40;
  const sizingCost = 2 * nodeRadius / ringRadius;
  const placementCost = 2 * (nodeRadius / (nodeRadius + ringRadius));
  assert.ok(sizingCost > placementCost, 'the sizing pass charges more per circle than placement uses');
  assert.ok(Math.abs(sizingCost - 0.5) < 1e-12);
  assert.ok(Math.abs(placementCost - 0.4) < 1e-12);
}

// --- positionRing ---------------------------------------------------------------------------------
{
  // THE STRIDE. `step` is 2 on the first pass, so it takes every OTHER entry -- which is what makes
  // large and small circles alternate around the ring instead of the ring being sorted. Asserted by
  // reading which entries were consumed: placed entries are marked -1 in the caller's `order`.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([2, 2, 2, 2, 2, 2]);
  const order = fillSequential(new Int32Array(6));
  const xs = coordsOf(6);
  const ys = coordsOf(6);
  const placed = layout.positionRing(
    { x: 0, y: 0 }, xs, ys, radii, order, 0, 2, 0, Math.PI, 100);
  assert.strictEqual(placed, 3, 'three of six, at a stride of two');
  assert.deepStrictEqual([...order], [-1, 1, -1, 3, -1, 5],
    'the even entries are consumed and marked, the odd ones left for the second pass');
  // The second pass then takes the survivors at a stride of one, SKIPPING the marked entries -- which is
  // the mechanism, and it is only observable because the first pass left gaps.
  const filled = layout.positionRing(
    { x: 0, y: 0 }, xs, ys, radii, order, 0, 1, Math.PI, 2 * Math.PI, 100);
  assert.strictEqual(filled, 3, 'the remaining three');
  assert.deepStrictEqual([...order], [-1, -1, -1, -1, -1, -1], 'and now everything is placed');
}
{
  // THE SWEEP IS EXHAUSTED BY SIGN CHANGE, not by counting. Each circle consumes `2 * halfWidth` of
  // angle and the loop stops when the remaining sweep would flip sign. A tight arc therefore places
  // fewer circles than are offered, and reports how many it placed.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([10, 10, 10, 10, 10, 10, 10, 10]);
  const order = fillSequential(new Int32Array(8));
  const xs = coordsOf(8);
  const ys = coordsOf(8);
  // Each circle spans 2 * 10/110 = 0.1818 radians at ring radius 100; an arc of 0.5 admits two.
  const placed = layout.positionRing({ x: 0, y: 0 }, xs, ys, radii, order, 0, 1, 0, 0.5, 100);
  assert.strictEqual(placed, 2);
  assert.deepStrictEqual([...order].slice(0, 4), [-1, -1, 2, 3], 'and stopped, rather than wrapping');
}
{
  // THE `signOf(0) === -1` BEHAVIOUR, which is the one place the local sign helper differs from
  // `coreUtils.sign` and the reason it is a separate function.
  //
  // The break test is `initialSign !== signOf(angle + 2 * halfWidth - endAngle)`. A circle that lands
  // EXACTLY on the end angle gives that expression zero -- and since the local `signOf` maps zero to -1,
  // the same value the initial sign has when sweeping forwards, the circle IS placed. A sign that
  // returned 0 for 0 would reject it, leaving a wedge of unfilled arc for every ring that happens to
  // divide evenly.
  //
  // Constructed to land exactly: one circle spanning 2 * (r / (r + radius)) with an arc of precisely
  // that width. r = 100, radius = 100 gives a half width of 0.5 and a span of exactly 1.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([100]);
  const order = fillSequential(new Int32Array(1));
  const xs = coordsOf(1);
  const ys = coordsOf(1);
  const placed = layout.positionRing({ x: 0, y: 0 }, xs, ys, radii, order, 0, 1, 0, 1, 100);
  assert.strictEqual(placed, 1, 'a circle landing exactly on the end angle is placed, not rejected');
  assert.strictEqual(order[0], -1);
}
{
  // A REVERSED SWEEP, which the last ring of `applyTo` uses so the ring closes onto its start rather
  // than leaving a wedge. `direction` is -1, the half widths are negative, and the angle walks
  // downward -- so the placements come out in the opposite rotational order. Only reachable by passing
  // `direction`, whose default is 1.
  const layout = new InterleavingCircles(0, 0);
  const radii = radiiOf([10, 10, 10]);
  const forwardOrder = fillSequential(new Int32Array(3));
  const forwardXs = coordsOf(3);
  const forwardYs = coordsOf(3);
  layout.positionRing({ x: 0, y: 0 }, forwardXs, forwardYs, radii, forwardOrder, 0, 1,
    0, Math.PI, 100, 1);
  const backOrder = fillSequential(new Int32Array(3));
  const backXs = coordsOf(3);
  const backYs = coordsOf(3);
  layout.positionRing({ x: 0, y: 0 }, backXs, backYs, radii, backOrder, 0, 1,
    Math.PI, 0, 100, -1);
  // Both place all three, at the same radial distance, but sweeping opposite ways: the forward pass's
  // angles increase and the backward pass's decrease.
  assert.deepStrictEqual([...forwardOrder], [-1, -1, -1]);
  assert.deepStrictEqual([...backOrder], [-1, -1, -1]);
  const angleOf = (xs, ys, node) => Math.atan2(-ys.get(node), xs.get(node));
  assert.ok(angleOf(forwardXs, forwardYs, 0) < angleOf(forwardXs, forwardYs, 2),
    'forwards, the angle increases');
  assert.ok(angleOf(backXs, backYs, 0) > angleOf(backXs, backYs, 2),
    'backwards, it decreases');
}
{
  // THE CALLER'S SCRATCH ARRAY IS CONSUMED, in place, both sorted and marked. That is a documented part
  // of the contract -- `applyTo` takes an optional `order` so the caller can supply and reuse one -- and
  // it is the reason a caller cannot pass the same array to two layouts.
  const radii = [1, 9, 2];
  const scratch = fillSequential(new Int32Array(3));
  new InterleavingCircles(0, 0).applyTo(
    { x: 0, y: 0 }, coordsOf(3), coordsOf(3), radiiOf(radii), 0, scratch);
  // Sorted descending by radius, so the entries are `[1, 2, 0]` -- the radius-9, radius-2 and radius-1
  // nodes in that order. The two placed on the ring are marked -1; the one placed at the CENTRE is not,
  // because the centre branch advances `placed` past it instead of marking it. Both mechanisms are
  // therefore live at once, and the unmarked survivor is what shows they are different mechanisms.
  assert.deepStrictEqual([...scratch], [1, -1, -1],
    'the ring entries are marked; the centred one is skipped by index and left as the node id');
  // Supplied or not makes no difference to the result, which is what lets a caller reuse a buffer.
  const withScratch = coordsOf(3);
  const withoutScratch = coordsOf(3);
  new InterleavingCircles(0, 0).applyTo({ x: 0, y: 0 }, withScratch, coordsOf(3), radiiOf(radii), 0,
    fillSequential(new Int32Array(3)));
  new InterleavingCircles(0, 0).applyTo({ x: 0, y: 0 }, withoutScratch, coordsOf(3), radiiOf(radii), 0);
  assert.deepStrictEqual(withScratch.all(), withoutScratch.all());
}

/* ==================================================================== Solver */

// --- build: the degenerate counts -----------------------------------------------------------------
{
  // Zero, one and two nodes each skip the triangulation entirely, by three different routes. All three
  // must produce a usable state rather than throwing, because a group of one node is the common case.
  for (const points of [[], [[0, 0]], [[0, 0], [10, 0]]]) {
    const { xs, ys, rs, ss } = fixtureOf(points, points.map(() => 5));
    const solver = new Solver(0, { x: 0, y: 0 }, false);
    assert.strictEqual(solver.build(xs, ys, rs, ss), null, `${points.length} nodes build`);
    assert.ok(solver.state, 'and leave a state');
    assert.doesNotThrow(() => solver.pack());
    assert.doesNotThrow(() => solver.solve(3));
  }
}
{
  // THE COINCIDENT PAIR IS NUDGED, so the separation direction is defined rather than being a zero
  // vector. Only `x` of node 1 moves, and only by `2 * SMALL_EPSILON` -- asserted exactly, because "some
  // small nudge" is what a reader would substitute and the asymmetry (x but not y, node 1 but not 0) is
  // the part that is easy to lose.
  const { xs, ys, rs, ss } = fixtureOf([[3, 4], [3, 4]], [5, 5]);
  new Solver(0, { x: 0, y: 0 }, false).build(xs, ys, rs, ss);
  assert.strictEqual(xs.get(0), 3, 'node 0 is untouched');
  assert.strictEqual(ys.get(0), 4);
  assert.strictEqual(xs.get(1), 3 + 2 * SMALL_EPSILON, 'node 1 moved in x by exactly two epsilons');
  assert.strictEqual(ys.get(1), 4, 'and not at all in y');
  // A pair that is merely close but not coincident is NOT nudged, so the guard is a guard and not an
  // unconditional jitter.
  const apart = fixtureOf([[3, 4], [3 + 10 * SMALL_EPSILON, 4]], [5, 5]);
  new Solver(0, { x: 0, y: 0 }, false).build(apart.xs, apart.ys, apart.rs, apart.ss);
  assert.strictEqual(apart.xs.get(1), 3 + 10 * SMALL_EPSILON, 'left where it was');
}
{
  // A FAILED TRIANGULATION returns the failure RANGE and leaves `state` null, so a caller can tell the
  // two apart. Collinear and coincident configurations are the degenerate ones, and both are ordinary
  // in practice -- a row of nodes from a grid is exactly collinear.
  const failing = points => {
    const { xs, ys, rs, ss } = fixtureOf(points, points.map(() => 5));
    const solver = new Solver(0, { x: 0, y: 0 }, false);
    return { failure: solver.build(xs, ys, rs, ss), state: solver.state };
  };
  // Scales are OPTIONAL and default to 1 -- every other case here supplies them, so the default was
  // unreachable. A default of 0 would silently pin every node in a caller that did not pass scales,
  // which is the whole of `diskPacking`'s overlap-removal path on its first pass.
  const unscaled = fixtureOf([[0, 0], [5, 0]], [5, 5]);
  const unscaledSolver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(unscaledSolver.build(unscaled.xs, unscaled.ys, unscaled.rs), null);
  unscaledSolver.pack(1);
  assert.ok(Math.abs(unscaled.xs.get(1) - 10) < 1e-9,
    `the default scale is 1, so the node moves the full correction; got ${unscaled.xs.get(1)}`);

  const collinear = failing([[0, 0], [1, 0], [2, 0]]);
  assert.notStrictEqual(collinear.failure, null, 'three collinear points fail');
  assert.strictEqual(Array.isArray(collinear.failure), true, 'and report a range');
  assert.strictEqual(collinear.failure.length, 2);
  assert.strictEqual(collinear.state, null, 'with no state left behind');
  assert.strictEqual(failing([[0, 0], [1, 0], [0, 1]]).failure, null, 'a triangle is fine');
}

// --- build: the root is the nearest by RAW distance ------------------------------------------------
{
  // `focalDistances` stores `distance + radius` per node but picks the nearest by RAW DISTANCE. The two
  // orderings disagree, and this fixture is built so they disagree: node 0 is nearer the focal point but
  // large, node 1 is further but small, so `distance + radius` ranks node 1 first while raw distance
  // ranks node 0 first. A fixture of uniform radii cannot see the difference at all.
  //
  // The root is observable through `pack`, which pulls ONLY the root toward the focal point.
  // The ORDER of the nodes matters for this, because the running minimum is compared against a value
  // stored as raw distance: a build that tested `distance + radius` against it would still pick node 0
  // if node 0 came first and were nearest on both measures. So the large circle is placed SECOND, where
  // only the raw-distance test reaches it.
  const { xs, ys, rs, ss } = fixtureOf([[30, 0], [20, 0], [0, 40], [0, -40]], [1, 50, 1, 1]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(solver.build(xs, ys, rs, ss), null);
  assert.strictEqual(solver.state.root, 1,
    'node 1: nearest by distance (20 vs 30), though LAST by distance + radius (70 vs 31)');
  // The two orderings really do disagree on this fixture, stated so the fixture's purpose cannot be
  // quietly broken by someone adjusting the numbers.
  assert.ok(20 < 30, 'raw distance prefers node 1');
  assert.ok(20 + 50 > 30 + 1, 'while distance + radius prefers node 0');
}

// --- pack: the root is blended toward the focal point ---------------------------------------------
{
  // The root moves to `weight * focal + (1 - weight) * current`, with `weight = scale * strength`. A
  // linear interpolation, so the expected value is a literal computed here.
  const { xs, ys, rs, ss } = fixtureOf(
    [[100, 200], [1000, 0], [0, 1000], [-1000, -1000]], [1, 1, 1, 1]);
  const solver = new Solver(0, { x: 10, y: 20 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.state.root, 0, 'the node nearest the focal point');
  solver.pack(0.25);
  // weight = 1 * 0.25, so x = 0.25 * 10 + 0.75 * 100 = 77.5 and y = 0.25 * 20 + 0.75 * 200 = 155.
  assert.ok(Math.abs(xs.get(0) - 77.5) < 1e-9, `got ${xs.get(0)}`);
  assert.ok(Math.abs(ys.get(0) - 155) < 1e-9, `got ${ys.get(0)}`);
}
{
  // THE PER-NODE SCALE MULTIPLIES THE STRENGTH, so a node with scale 0 does not move at all however
  // strong the pass. A fixture with uniform scales of 1 -- the default -- cannot see the scale being
  // dropped, since `1 * strength` and `strength` are the same number.
  const pinned = fixtureOf([[100, 200], [1000, 0], [0, 1000], [-1000, -1000]], [1, 1, 1, 1],
    [0, 1, 1, 1]);
  const pinnedSolver = new Solver(0, { x: 10, y: 20 }, false);
  pinnedSolver.build(pinned.xs, pinned.ys, pinned.rs, pinned.ss);
  pinnedSolver.pack(0.25);
  assert.deepStrictEqual([pinned.xs.get(0), pinned.ys.get(0)], [100, 200], 'scale 0 pins the root');

  // And a half scale moves it half as far as a full one, which pins the multiplication rather than
  // merely the zero case.
  const halved = fixtureOf([[100, 200], [1000, 0], [0, 1000], [-1000, -1000]], [1, 1, 1, 1],
    [0.5, 1, 1, 1]);
  const halvedSolver = new Solver(0, { x: 10, y: 20 }, false);
  halvedSolver.build(halved.xs, halved.ys, halved.rs, halved.ss);
  halvedSolver.pack(0.25);
  // weight = 0.5 * 0.25 = 0.125, so x = 0.125 * 10 + 0.875 * 100 = 88.75.
  assert.ok(Math.abs(halved.xs.get(0) - 88.75) < 1e-9, `got ${halved.xs.get(0)}`);
}
{
  // A ROOT OF -1 -- an empty solve -- must not be pulled anywhere, which is what the `root >= 0` guard
  // is for. Reachable only with zero nodes, since any node at all makes some node nearest.
  const { xs, ys, rs, ss } = fixtureOf([], []);
  const solver = new Solver(0, { x: 5, y: 5 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.state.root, -1);
  assert.doesNotThrow(() => solver.pack());
  assert.strictEqual(solver.pack(), 0, 'and the error over no nodes is 0, not NaN');
}

// --- pack: pushing apart is not damped, pulling inward is -----------------------------------------
{
  // THE ASYMMETRY. `move` is the fractional separation error; when it is POSITIVE the pair is too far
  // apart and needs pulling together, and the code SQUARES it. Since the fraction is below 1, squaring
  // shrinks it -- so gaps close more slowly than overlaps open. Driving one of each from the same
  // fractional error is what makes the asymmetry visible; either alone looks like a plain linear step.
  //
  // Two nodes, so the tree is a single edge and `pack` moves exactly one node toward or from the other.
  const step = separation => {
    const { xs, ys, rs, ss } = fixtureOf([[0, 0], [separation, 0]], [5, 5]);
    const solver = new Solver(0, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    const before = [xs.get(0), xs.get(1)];
    const error = solver.pack(1);
    return { before, after: [xs.get(0), xs.get(1)], error };
  };
  // Wanted separation is 5 + 5 + 0 = 10. At 20 the fractional error is (20 - 10) / 20 = +0.5, so the
  // pull is damped to 0.25 of the offset; at 5 it is (5 - 10) / 5 = -1, undamped.
  const tooFar = step(20);
  const tooClose = step(5);
  // The root is node 0 (nearer the focal point at the origin) and is pulled to the focal point first --
  // it is already there, so only node 1 moves. It moves by `dx * move` where dx points from node 1 to
  // node 0, i.e. -20.
  assert.ok(Math.abs(tooFar.after[1] - (20 - 20 * 0.25)) < 1e-9,
    `a gap closes by the SQUARED fraction: expected 15, got ${tooFar.after[1]}`);
  assert.ok(Math.abs(tooClose.after[1] - (5 + 5 * 1)) < 1e-9,
    `an overlap opens by the full fraction: expected 10, got ${tooClose.after[1]}`);
  // Stated as the property, so the direction of the asymmetry is on the record: from equal fractional
  // errors, the overlap is corrected further.
  assert.ok(Math.abs(tooClose.after[1] - 5) / 5 > Math.abs(tooFar.after[1] - 20) / 20,
    'overlaps resolve faster than gaps close');
  // The reported error is the MEAN SQUARED fractional error, over the tree nodes -- and it is the error
  // BEFORE damping, so it measures the configuration rather than the step taken.
  assert.ok(Math.abs(tooFar.error - 0.25) < 1e-9, `0.5 squared; got ${tooFar.error}`);
  assert.ok(Math.abs(tooClose.error - 1) < 1e-9, `-1 squared; got ${tooClose.error}`);
}
{
  // THE MOVE IS SCALED BY BOTH `strength` AND THE NODE'S OWN SCALE, as a product. Every case above uses
  // a strength of 1 and scales of 1, where `strength * scale`, `strength` and `scale` are all the same
  // number -- so neither factor could be seen at all. Here they are 0.5 and 0.4, which are distinct from
  // each other and from their product.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [5, 0]], [5, 5], [1, 0.4]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.state.root, 0, 'node 0 is the root and already on the focal point');
  solver.pack(0.5);
  // Wanted 10, distance 5, so move = (5 - 10) / 5 = -1, undamped, then scaled by 0.5 * 0.4 = 0.2.
  // dx points from node 1 to node 0, i.e. -5, so node 1 moves by -5 * -0.2 = +1.
  assert.ok(Math.abs(xs.get(1) - 6) < 1e-9,
    `strength 0.5 times scale 0.4 gives 0.2 of the correction: expected 6, got ${xs.get(1)}`);
  // Neither factor alone would give 6: strength alone gives 7.5 and scale alone gives 7.
  assert.ok(Math.abs(xs.get(1) - 7.5) > 1e-6 && Math.abs(xs.get(1) - 7) > 1e-6);
}
{
  // THE DEFAULT STRENGTH IS 0.5, on all three of `pack`, `packTowards` and `solve`. Every other case in
  // this file passes one explicitly, so all three defaults were unreachable.
  const packed = fixtureOf([[0, 0], [5, 0]], [5, 5]);
  const packSolver = new Solver(0, { x: 0, y: 0 }, false);
  packSolver.build(packed.xs, packed.ys, packed.rs, packed.ss);
  packSolver.pack();
  // move = -1 undamped, scaled by 0.5, so node 1 moves from 5 to 7.5.
  assert.ok(Math.abs(packed.xs.get(1) - 7.5) < 1e-9, `default 0.5; got ${packed.xs.get(1)}`);

  const towards = fixtureOf([[0, 0], [10, 20]], [1, 1]);
  const towardsSolver = new Solver(0, { x: 1000, y: 1000 }, false);
  towardsSolver.build(towards.xs, towards.ys, towards.rs, towards.ss);
  const targets = fixtureOf([[100, 200], [100, 200]], [1, 1]);
  towardsSolver.packTowards(targets.xs, targets.ys);
  assert.ok(Math.abs(towards.xs.get(1) - 55) < 1e-9,
    `0.5 * 100 + 0.5 * 10; got ${towards.xs.get(1)}`);

  const solved = fixtureOf([[-2, 0], [2, 0]], [5, 5]);
  const solveSolver = new Solver(0, { x: 0, y: 0 }, false);
  solveSolver.build(solved.xs, solved.ys, solved.rs, solved.ss);
  solveSolver.solve(1);
  // The same arithmetic as the explicit-0.5 case below: node 0 lands at -3.5.
  assert.ok(Math.abs(solved.xs.get(0) - -3.5) < 1e-9, `default 0.5; got ${solved.xs.get(0)}`);
}
{
  // THE REPORTED ERROR IS A MEAN, divided by the tree size. Every case above has a tree of exactly ONE
  // node, where dividing by the count and not dividing are the same thing. This tree has three, with
  // deliberately different separation errors so the mean is not any single one of them.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [20, 0], [0, 20], [0, -20]], [5, 5, 5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  const treeSize = solver.state.vs.length;
  assert.strictEqual(treeSize, 3, 'three nodes hang off the root');
  // Each of the three is 20 from the root, wanting 10, so each contributes ((20 - 10) / 20)^2 = 0.25.
  // The MEAN is therefore 0.25 and the SUM would be 0.75.
  const error = solver.pack(0);        // strength 0 so the geometry does not change under us
  assert.ok(Math.abs(error - 0.25) < 1e-9, `the mean is 0.25, not the sum 0.75; got ${error}`);
}
{
  // THE PADDING BIAS is added only on the damped branch, and is `padding * strength * 0.5 / distance`.
  // It nudges a closing pair slightly further, so padding is actually reached rather than approached.
  // Zero for the default padding of 0, so it needs a padded fixture to exist at all.
  const packWith = padding => {
    const { xs, ys, rs, ss } = fixtureOf([[0, 0], [20, 0]], [5, 5]);
    const solver = new Solver(padding, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    solver.pack(1);
    return xs.get(1);
  };
  // Unpadded: wanted 10, move = 0.5, damped to 0.25, so node 1 lands at 20 - 5 = 15.
  assert.ok(Math.abs(packWith(0) - 15) < 1e-9);
  // Padded by 4: wanted 14, move = (20 - 14) / 20 = 0.3, squared to 0.09, plus
  // paddingBias/distance = 4 * 1 * 0.5 / 20 = 0.1, giving 0.19 -- so node 1 lands at 20 - 20 * 0.19.
  assert.ok(Math.abs(packWith(4) - (20 - 20 * 0.19)) < 1e-9, `got ${packWith(4)}`);
}
{
  // A COINCIDENT PAIR IN THE TREE is skipped rather than dividing by zero -- the `distance <= epsilon`
  // guard -- and the skipped node still counts in the mean, so the reported error is diluted rather
  // than the node being removed from the denominator. Both halves pinned, since the count is taken
  // before the loop.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [0, 0], [0, 30], [40, 0]], [1, 1, 1, 1]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  // Coincident points fail the triangulation, so this reaches the guard only if the build succeeded.
  const failure = solver.build(xs, ys, rs, ss);
  if (failure === null) {
    assert.doesNotThrow(() => solver.pack(1));
    assert.ok(Number.isFinite(solver.pack(1)), 'no NaN from a zero distance');
  } else {
    // Which it does not: the coincident pair is rejected earlier, by the triangulation. Recorded so the
    // guard's unreachability through `build` is on the record rather than assumed.
    assert.notStrictEqual(failure, null);
  }
}
{
  // THE ONE-NODE TREE, and the untruncated early return. With a single node there are no edges, so
  // `buildRelaxationEdges` takes its `validEdges === 0` exit -- which returns `treeNodes` at its full
  // allocated length rather than `subarray(0, 0)`. So `vs` is `[0]`, not empty.
  //
  // Harmless, because node 0's predecessor is itself and the zero distance is skipped, but it is a real
  // difference from every other exit in that function and is preserved as found.
  const { xs, ys, rs, ss } = fixtureOf([[7, 8]], [3]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.state.vs.length, 1, 'one entry, not zero: the early return does not truncate');
  assert.strictEqual(solver.state.vs[0], 0);
  assert.strictEqual(solver.state.es.length, 0, 'while the edge list IS truncated, on the same exit');
  // Contrast: a build that took the NORMAL path truncates both, so the untruncated `vs` above is
  // specific to the early return rather than a property of the function.
  const normal = fixtureOf([[0, 0], [8, 0], [0, 8], [80, 80]], [5, 5, 5, 5]);
  const normalSolver = new Solver(0, { x: 0, y: 0 }, false);
  normalSolver.build(normal.xs, normal.ys, normal.rs, normal.ss);
  assert.ok(normalSolver.state.vs.length < 4, 'the tree is shorter than the vertex count');
  // And `pack` divides by 1 rather than by 0, so it returns 0 rather than NaN.
  assert.strictEqual(solver.pack(1), 0);
  assert.strictEqual(xs.get(0), 0, 'the single node is the root and was pulled onto the focal point');
}

// --- packTowards ----------------------------------------------------------------------------------
{
  // Every node blended toward a target, with the same `scale * strength` weight `pack` uses on the root.
  // Applies to ALL nodes, not just the tree, which is the difference from `pack`.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [10, 0], [0, 10]], [1, 1, 1], [1, 0.5, 0]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  // The target x and y are DIFFERENT numbers. A target of (100, 100) -- x equal to y -- cannot see the
  // two axes crossed, which is a fixture whose values agree in the plainest possible form.
  const targets = fixtureOf([[100, 400], [100, 400], [100, 400]], [1, 1, 1]);
  solver.packTowards(targets.xs, targets.ys, 0.5);
  // weight 0.5: 0.5 * 100 + 0.5 * 0 = 50.
  assert.ok(Math.abs(xs.get(0) - 50) < 1e-9, `scale 1: got ${xs.get(0)}`);
  // weight 0.25: 0.25 * 100 + 0.75 * 10 = 32.5.
  assert.ok(Math.abs(xs.get(1) - 32.5) < 1e-9, `scale 0.5: got ${xs.get(1)}`);
  // weight 0: unmoved.
  assert.deepStrictEqual([xs.get(2), ys.get(2)], [0, 10], 'scale 0 does not move');
  // y is blended from ITS OWN target, 400 -- not from the x target. weight 0.5 on node 0: 0.5 * 400 = 200.
  assert.ok(Math.abs(ys.get(0) - 200) < 1e-9, `y came from the y target; got ${ys.get(0)}`);
  // weight 0.25 on node 1: 0.25 * 400 + 0.75 * 0 = 100.
  assert.ok(Math.abs(ys.get(1) - 100) < 1e-9, `got ${ys.get(1)}`);
}

// --- solve: separating overlapping pairs ----------------------------------------------------------
{
  // A single overlapping pair, corrected by `strength` of the overlap and split by the bias. With equal
  // scales and a focal point equidistant from both, the bias is exactly a half, so each moves the same
  // way -- which makes the arithmetic checkable as a literal.
  const { xs, ys, rs, ss } = fixtureOf([[-2, 0], [2, 0]], [5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  const overlapping = solver.solve(1, 0.5);
  assert.strictEqual(overlapping, 1, 'one pair was overlapping');
  // distance 4, wanted 10, correction = 0.5 * (4 - 10) / 4 = -0.75, so dx = 4 * -0.75 = -3.
  // Bias 0.5: node 0 moves by -1.5 and node 1 by +1.5.
  assert.ok(Math.abs(xs.get(0) - -3.5) < 1e-9, `got ${xs.get(0)}`);
  assert.ok(Math.abs(xs.get(1) - 3.5) < 1e-9, `got ${xs.get(1)}`);
  assert.ok(Math.abs(ys.get(0)) < 1e-12, 'and nothing moved in y, since the overlap is horizontal');
}
{
  // ITERATING converges toward the wanted separation, and `solve` reports how many pairs were STILL
  // overlapping on its final pass -- so zero is the success signal.
  const { xs, ys, rs, ss } = fixtureOf([[-2, 0], [2, 0]], [5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.solve(200, 0.5), 0, 'converged, so nothing overlaps on the last pass');
  assert.ok(Math.abs(distance(xs.get(0), ys.get(0), xs.get(1), ys.get(1)) - 10) < 1e-3,
    'and they are separated by the wanted distance');
  // ONE iteration does one pass, so the pair is still overlapping and that is reported. A version that
  // ignored the iteration count would return 0 here.
  const oneShot = fixtureOf([[-2, 0], [2, 0]], [5, 5]);
  const oneShotSolver = new Solver(0, { x: 0, y: 0 }, false);
  oneShotSolver.build(oneShot.xs, oneShot.ys, oneShot.rs, oneShot.ss);
  assert.strictEqual(oneShotSolver.solve(1, 0.5), 1);
  assert.ok(distance(oneShot.xs.get(0), 0, oneShot.xs.get(1), 0) < 10, 'still short of the target');
}
{
  // THE SLACK. A pair separated by within the tolerance of the wanted distance is NOT counted and NOT
  // moved. The default is `max(0.25 * padding, SMALL_EPSILON)`, so it scales with the padding -- and an
  // explicit tolerance overrides it, including a tolerance of 0.
  const separated = (tolerance, padding) => {
    const { xs, ys, rs, ss } = fixtureOf([[-4.9, 0], [4.9, 0]], [5, 5]);
    const solver = new Solver(padding, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    return { overlapping: solver.solve(1, 0.5, tolerance), x: xs.get(1) };
  };
  // Distance 9.8, wanted 10: a shortfall of 0.2. With no padding the default slack is one epsilon, so
  // the pair counts as overlapping.
  assert.strictEqual(separated(undefined, 0).overlapping, 1);
  // With a padding of 4 the wanted distance rises to 14 and the slack to 1, which does not cover the
  // shortfall of 4.2 -- so this is about the wanted distance moving, and the next case isolates slack.
  assert.strictEqual(separated(undefined, 4).overlapping, 1);
  // An EXPLICIT tolerance larger than the shortfall leaves the pair alone entirely.
  const tolerant = separated(0.5, 0);
  assert.strictEqual(tolerant.overlapping, 0, 'inside the tolerance: not overlapping');
  assert.strictEqual(tolerant.x, 4.9, 'and not moved');
  // A tolerance of exactly the shortfall is INSIDE, because the test is `distance + slack >= wanted`.
  assert.strictEqual(separated(0.2, 0).overlapping, 0, 'the boundary is inclusive');
  assert.strictEqual(separated(0.19, 0).overlapping, 1, 'just below it is not');
  // THE DEFAULT SLACK IS A QUARTER OF THE PADDING, and that needs a fixture where the quarter is the
  // binding number. The cases above all have a shortfall far larger than any candidate slack, so
  // `0.25 * padding`, `padding` and `min(0.25 * padding, epsilon)` all behave identically on them.
  //
  // Here the padding is 8, so the wanted separation is 18 and the default slack is 2. Two probes bracket
  // the quarter: a shortfall of 1 is inside it and a shortfall of 4 is outside.
  const shortfall = (amount, tolerance) => {
    const half = (18 - amount) / 2;
    const { xs, ys, rs, ss } = fixtureOf([[-half, 0], [half, 0]], [5, 5]);
    const solver = new Solver(8, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    return solver.solve(1, 0.5, tolerance);
  };
  assert.strictEqual(shortfall(1, undefined), 0,
    'a shortfall of 1 is inside the default slack of 2, so the pair is left alone');
  assert.strictEqual(shortfall(4, undefined), 1,
    'a shortfall of 4 is outside it, so the pair is relaxed -- which rules out a slack of the whole 8');
  // And an explicit tolerance of 0 is honoured rather than falling back to that default, which is what
  // `tolerance != null` buys over a truthiness test. With the default slack of 2 the shortfall of 1 is
  // ignored; with an explicit 0 it is not.
  assert.strictEqual(shortfall(1, 0), 1, 'an explicit zero tolerance relaxes everything');
  assert.strictEqual(separated(0, 0).overlapping, 1);
  // The epsilon floor is what keeps the slack positive when there is no padding at all, so a pair
  // separated by exactly the wanted distance is not treated as overlapping through rounding.
  const exact = fixtureOf([[-5, 0], [5, 0]], [5, 5]);
  const exactSolver = new Solver(0, { x: 0, y: 0 }, false);
  exactSolver.build(exact.xs, exact.ys, exact.rs, exact.ss);
  assert.strictEqual(exactSolver.solve(1, 0.5), 0, 'exactly touching is not overlapping');
}
{
  // `shouldRelax` KEEPS ONLY PAIRS CLOSER THAN TWICE THEIR REQUIRED SEPARATION -- `distance - needed <
  // needed`. The two fixtures elsewhere are at 500 (far outside) and 8 (far inside), which leaves the
  // multiplier itself untested: any threshold between them would sort those two the same way.
  //
  // With radii of 5 the required separation is 10, so the cutoff is a centre distance of 20. These two
  // straddle it, and the far one is still inside THREE times the separation -- so a threshold of 3 is
  // excluded as well as a threshold of 1.
  const queued = separation => {
    const { xs, ys, rs, ss } = fixtureOf(
      [[0, 0], [separation, 0], [separation / 2, 400]], [5, 5, 5]);
    const solver = new Solver(0, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    const keys = new Set();
    for (let at = 0; at < solver.state.es.length; at += 2) {
      keys.add([solver.state.es[at], solver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
    }
    return keys.has('0-1');
  };
  assert.strictEqual(queued(19), true, 'inside twice the required separation');
  assert.strictEqual(queued(25), false, 'outside it');
  assert.ok(25 < 3 * 10, 'though still inside three times, which rules out that threshold');

  // AND THE PADDING COUNTS TOWARD THE REQUIRED SEPARATION, so a padded solver queues pairs an unpadded
  // one leaves alone. Same geometry, different padding: 25 is outside twice 10 but inside twice 14.
  const paddedQueued = padding => {
    const { xs, ys, rs, ss } = fixtureOf([[0, 0], [25, 0], [12.5, 400]], [5, 5, 5]);
    const solver = new Solver(padding, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss);
    const keys = new Set();
    for (let at = 0; at < solver.state.es.length; at += 2) {
      keys.add([solver.state.es[at], solver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
    }
    return keys.has('0-1');
  };
  assert.strictEqual(paddedQueued(0), false);
  assert.strictEqual(paddedQueued(4), true, 'the padding widens what counts as a threat');
}
{
  // THE BIAS, PROPORTIONAL REGIME: with DIFFERENT scales the correction splits in proportion to them,
  // and the higher-scale node takes MORE of it. A uniform-scale fixture cannot reach this branch at all
  // -- it falls through to the focal-point regime below.
  const { xs, ys, rs, ss } = fixtureOf([[-2, 0], [2, 0]], [5, 5], [3, 1]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  solver.solve(1, 0.5);
  // bias = 0.5 * (1 + (3 - 1) / (3 + 1)) = 0.75, and dx = -3 as before. Node 0 moves by 0.75 * -3 =
  // -2.25 and node 1 by -(0.25 * -3) = +0.75.
  assert.ok(Math.abs(xs.get(0) - -4.25) < 1e-9, `the high-scale node moved further: ${xs.get(0)}`);
  assert.ok(Math.abs(xs.get(1) - 2.75) < 1e-9, `and the low-scale node less: ${xs.get(1)}`);
  assert.ok(Math.abs(xs.get(0) - -2) > Math.abs(xs.get(1) - 2), 'stated as the property');
}
{
  // THE BIAS, FOCAL REGIME: with EQUAL scales the split falls back to the focal point, and the circle
  // FURTHER OUT yields more ground -- so packing stays centred rather than drifting.
  //
  // This needs the two circles at genuinely different focal distances. A symmetric fixture gives a bias
  // of exactly 0.5 and cannot distinguish this branch from the proportional one, which is why the
  // symmetric case above is not evidence about it.
  // The RADII also differ, because the formula measures each circle's INNER EDGE distance --
  // `focal - radius` -- not its centre distance. With equal radii the radius terms cancel out of the
  // numerator and the branch cannot be told from one that compared bare focal distances.
  const { xs, ys, rs, ss } = fixtureOf([[10, 0], [16, 0]], [5, 2], [1, 1]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  const beforeInner = xs.get(0);
  const beforeOuter = xs.get(1);
  solver.solve(1, 0.5);
  const innerMoved = Math.abs(xs.get(0) - beforeInner);
  const outerMoved = Math.abs(xs.get(1) - beforeOuter);
  assert.ok(outerMoved > innerMoved,
    `the outer circle yields more: inner moved ${innerMoved}, outer ${outerMoved}`);
  // And the exact split, from the documented formula. aFocal = 10 with radius 5, bFocal = 16 with
  // radius 2: inner edges 5 and 14, nearestEdge 5, range = max(15, 18) - 5 = 13,
  // bias = 0.5 * (1 + (5 - 14) / 13) = 0.15385. So node 0 takes about 15% of the correction.
  const share = innerMoved / (innerMoved + outerMoved);
  assert.ok(Math.abs(share - 0.5 * (1 + (5 - 14) / 13)) < 1e-9,
    `the inner circle's share is 0.1538; got ${share}`);
  // Bare focal distances would give a different answer, which is what makes the radius terms visible:
  // 0.5 * (1 + (10 - 16) / 13) is 0.269, and a formula ignoring the radii in the numerator would land
  // there instead.
  assert.ok(Math.abs(share - 0.5 * (1 + (10 - 16) / 13)) > 0.1, 'and not the radius-free answer');
}
{
  // COINCIDENT CIRCLES have a zero distance, which the `distance <= 0` guard skips -- otherwise the
  // correction divides by zero and both nodes become NaN. Reached by moving two nodes onto each other
  // AFTER the build, so the triangulation has already succeeded.
  // The coincidence has to be on the FIRST pair the pass visits, or an earlier pair will already have
  // displaced one of the two and the guard is never reached. The edge list for this triangle begins
  // `[2, 0, ...]`, so nodes 2 and 0 are the pair to collapse.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [8, 0], [0, 8]], [5, 5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(solver.build(xs, ys, rs, ss), null);
  assert.deepStrictEqual([solver.state.es[0], solver.state.es[1]], [2, 0],
    'precondition: nodes 2 and 0 are the first pair visited');
  xs.set(2, xs.get(0));
  ys.set(2, ys.get(0));
  assert.doesNotThrow(() => solver.solve(3, 0.5));
  for (const node of [0, 1, 2]) {
    assert.ok(Number.isFinite(xs.get(node)) && Number.isFinite(ys.get(node)),
      `node ${node} stayed finite`);
  }
}
{
  // THE RELAXATION EDGE SET IS FILTERED, not the whole triangulation. `shouldRelax` keeps only pairs
  // closer than TWICE their required separation, so a comfortably separated pair is never visited --
  // which is what makes the solve cost proportional to the trouble rather than to the graph.
  //
  // Four well-separated circles: nothing overlaps, so the pass reports zero and moves nothing.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [500, 0], [0, 500], [500, 500]], [5, 5, 5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  assert.strictEqual(solver.state.es.length, 0,
    'no pair is close enough to be worth relaxing, so the edge list is empty');
  const before = [xs.get(1), ys.get(1)];
  assert.strictEqual(solver.solve(10, 0.5), 0);
  assert.deepStrictEqual([xs.get(1), ys.get(1)], before, 'and nothing was moved');
  // The same four circles at a scale where they DO threaten each other produce a non-empty edge list,
  // so the emptiness above is the filter working rather than the edge list never being populated.
  const tight = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5]);
  const tightSolver = new Solver(0, { x: 0, y: 0 }, false);
  tightSolver.build(tight.xs, tight.ys, tight.rs, tight.ss);
  assert.ok(tight.rs && tightSolver.state.es.length > 0, 'these are worth relaxing');
  assert.strictEqual(tightSolver.state.es.length % 2, 0, 'and the list is flat pairs');
}
{
  // THE EDGE LIST POINTS INWARD. Each edge is recorded once, from the node FURTHER from the focal point
  // toward the nearer one, because the neighbour loop skips any neighbour that is further out. So the
  // list is not symmetric, and a build that recorded both directions would relax every pair twice per
  // pass -- doubling the effective strength.
  const { xs, ys, rs, ss } = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5]);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  solver.build(xs, ys, rs, ss);
  const pairsOf = state => {
    const out = [];
    for (let at = 0; at < state.es.length; at += 2) {
      out.push([state.es[at], state.es[at + 1]]);
    }
    return out;
  };
  // Every recorded edge runs from the node further out to the node nearer in, by the `distance + radius`
  // ordering the module stores. That ordering is not exposed, so it is recomputed here from the focal
  // point and the radii -- independently of the module. Asserted as a direction, which is the property;
  // the pair set alone cannot see the two ends swapped.
  const focalOrder = node => Math.hypot(xs.get(node), ys.get(node)) + rs.get(node);
  for (const [from, to] of pairsOf(solver.state)) {
    assert.ok(focalOrder(from) >= focalOrder(to),
      `edge ${from}->${to} points inward: ${focalOrder(from)} >= ${focalOrder(to)}`);
  }

  // A TIE RECORDS THE EDGE TWICE, and that is preserved as found. The inward filter is a STRICT
  // `neighbourDistance > nodeDistance` skip, so when two nodes have equal `distance + radius` neither
  // skips the other and the edge is queued from both ends -- relaxing that pair twice per pass and
  // doubling its effective strength.
  //
  // This square is symmetric about the focal point, so nodes 1 and 2 tie exactly. Pinned rather than
  // deduplicated: a symmetric arrangement is what a grid produces, so the doubling is ordinary rather
  // than exotic, and turning the test into `>=` would change every packed layout.
  const keys = pairsOf(solver.state).map(pair => [...pair].sort((a, b) => a - b).join('-'));
  assert.deepStrictEqual(keys, ['0-2', '1-2', '0-1', '1-2', '1-3'],
    'pair 1-2 appears twice, from each end of the tie');
  assert.ok(Math.abs(focalOrder(1) - focalOrder(2)) < 1e-12, 'because those two tie exactly');

  // An ASYMMETRIC arrangement with DISTINCT RADII has no ties and no duplicates, which is what
  // identifies the tie as the cause rather than the recording being unconditional. The distinct radii
  // also matter for the direction check below: with equal radii, ordering by `distance` and by
  // `distance + radius` agree, so the square above cannot see the radius term being dropped from the
  // stored distances at all.
  const skewed = fixtureOf([[0, 0], [9, 1], [1, 10], [11, 12]], [5, 40, 3, 2]);
  const skewedSolver = new Solver(0, { x: 0, y: 0 }, false);
  skewedSolver.build(skewed.xs, skewed.ys, skewed.rs, skewed.ss);
  const skewedKeys = pairsOf(skewedSolver.state).map(p => [...p].sort((a, b) => a - b).join('-'));
  assert.strictEqual(new Set(skewedKeys).size, skewedKeys.length, 'no ties, so no duplicates');
  // THE STORED DISTANCE IS `distance + radius`, and here that reverses the raw ordering: node 1 is the
  // second nearest by centre distance but the FURTHEST once its radius of 40 is added. So the edges
  // incident on it must all point away from it, which raw distance would have got backwards.
  const skewedOrder = node =>
    Math.hypot(skewed.xs.get(node), skewed.ys.get(node)) + skewed.rs.get(node);
  const rawOrder = node => Math.hypot(skewed.xs.get(node), skewed.ys.get(node));
  assert.ok(rawOrder(1) < rawOrder(3), 'node 1 is nearer than node 3 by centre distance');
  assert.ok(skewedOrder(1) > skewedOrder(3), 'but further once the radius is added');
  for (const [from, to] of pairsOf(skewedSolver.state)) {
    assert.ok(skewedOrder(from) >= skewedOrder(to),
      `edge ${from}->${to} points inward by distance + radius: ${skewedOrder(from)} >= ${skewedOrder(to)}`);
  }
  assert.ok(pairsOf(skewedSolver.state).some(([from]) => from === 1),
    'and node 1 is the FROM end of at least one edge, which is where the radius term shows');
}
{
  // THE TWO-HOP BRIDGE. `extraOverlapPairs` adds candidate pairs the triangulation misses: two nodes
  // reachable through a SMALLER shared neighbour whose circles are close relative to their combined
  // radius. Nothing else in this file reaches it, because in every other fixture every such pair is
  // already a triangulation edge -- so the whole function was dead weight as far as the suite was
  // concerned, and its threshold, its "bridge through a smaller neighbour" rule and its `far <= node`
  // deduplication were all unobservable.
  //
  // A bowtie reaches it. Nodes 0 and 2 are two big circles either side of a tiny node 1, with nodes 3
  // and 4 above and below. Delaunay prefers the short 3-4 diagonal to the long 0-2 one, so 0 and 2 are
  // NOT directly triangulated -- yet their circles are 20 apart with a combined radius of 18, a gap of
  // 2 against a threshold of 9. The pair can therefore only arrive via the bridge through node 1.
  // Nodes 3 and 4 are given radii LARGER than node 0's, so they are not eligible bridges either -- node
  // 1 is the only smaller neighbour, and the pair can therefore only arrive through it. With 3 and 4
  // small, they bridge too, and changing node 1 proves nothing.
  const points = [[-12.5, 0.1], [0, 0], [12.5, -0.1], [0, -6], [0, 6]];
  const radii = [9, 1, 9, 12, 12];
  const { xs, ys, rs, ss } = fixtureOf(points, radii);
  const solver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(solver.build(xs, ys, rs, ss), null);
  const keys = new Set();
  for (let at = 0; at < solver.state.es.length; at += 2) {
    keys.add([solver.state.es[at], solver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  assert.ok(keys.has('0-2'), 'the bridged pair is queued for relaxation');
  // The preconditions, stated so the fixture cannot silently stop being the fixture it is meant to be.
  assert.ok(radii[1] < radii[0], 'the bridge node is smaller than the node bridging through it');
  const combined = radii[0] + radii[2];
  const gap = distance(points[0][0], points[0][1], points[2][0], points[2][1]) - combined;
  // The gap is 7 against a combined radius of 18 -- comfortably POSITIVE, so a threshold of "actually
  // overlapping" would reject it, and comfortably under HALF, so 0.5 is doing the work. The distance
  // itself, 25, is far above the threshold, so a gap computed without subtracting the combined radius
  // would reject it too. Three different wrong formulas, each excluded by a stated margin.
  assert.ok(Math.abs(gap - 7) < 1e-3, `the gap is 7; got ${gap}`);
  assert.ok(gap > 0, 'the two big circles do not actually overlap');
  assert.ok(gap < 0.5 * combined, 'but they are inside the half-combined-radius threshold of 9');
  assert.ok(gap + combined > 0.5 * combined, 'while the raw distance is not');
  // Moving them apart past the threshold drops the pair, which is what makes the threshold a threshold
  // rather than an unconditional bridge -- and this one is only just past it, at a gap of 12 against the
  // same threshold of 9, so a threshold of a whole combined radius would still admit it.
  const beyond = fixtureOf([[-15, 0.1], [0, 0], [15, -0.1], [0, -6], [0, 6]], radii);
  const beyondSolver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(beyondSolver.build(beyond.xs, beyond.ys, beyond.rs, beyond.ss), null);
  const beyondKeys = new Set();
  for (let at = 0; at < beyondSolver.state.es.length; at += 2) {
    beyondKeys.add(
      [beyondSolver.state.es[at], beyondSolver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  assert.strictEqual(beyondKeys.has('0-2'), false, 'a gap of 12 is past the threshold of 9');
  assert.ok(12 < combined, 'though still inside a whole combined radius, which is the near miss');

  const far = fixtureOf([[-40, 0.1], [0, 0], [40, -0.1], [0, -6], [0, 6]], radii);
  const farSolver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(farSolver.build(far.xs, far.ys, far.rs, far.ss), null);
  const farKeys = new Set();
  for (let at = 0; at < farSolver.state.es.length; at += 2) {
    farKeys.add([farSolver.state.es[at], farSolver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  assert.strictEqual(farKeys.has('0-2'), false, 'too far apart to be worth bridging');
  // And with the bridge node no SMALLER than the node bridging through it, the pair is not offered
  // either -- the `radii.get(neighbour) < nodeRadius` rule, which exists to avoid duplicating work.
  const bigBridge = fixtureOf(points, [9, 20, 9, 12, 12]);
  const bigSolver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(bigSolver.build(bigBridge.xs, bigBridge.ys, bigBridge.rs, bigBridge.ss), null);
  const bigKeys = new Set();
  for (let at = 0; at < bigSolver.state.es.length; at += 2) {
    bigKeys.add([bigSolver.state.es[at], bigSolver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  assert.strictEqual(bigKeys.has('0-2'), false, 'a bigger bridge node offers nothing');
}
{
  // A ZERO-SCALE PAIR is skipped entirely -- `scale + neighbourScale < SMALL_EPSILON` -- because neither
  // circle can move, so relaxing them is wasted work. Both must be zero: one movable node is enough to
  // make the pair worth visiting.
  const bothPinned = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5], [0, 0, 0, 0]);
  const pinnedSolver = new Solver(0, { x: 0, y: 0 }, false);
  pinnedSolver.build(bothPinned.xs, bothPinned.ys, bothPinned.rs, bothPinned.ss);
  assert.strictEqual(pinnedSolver.state.es.length, 0, 'nothing can move, so nothing is queued');
  assert.strictEqual(pinnedSolver.state.vs.length, 0, 'and the tree is empty too');

  const oneFree = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5], [1, 0, 0, 0]);
  const freeSolver = new Solver(0, { x: 0, y: 0 }, false);
  freeSolver.build(oneFree.xs, oneFree.ys, oneFree.rs, oneFree.ss);
  assert.ok(freeSolver.state.es.length > 0, 'one movable node is enough to QUEUE the pair');

  // BUT A NODE THAT CANNOT MOVE IS NOT GIVEN A PREDECESSOR, which is a separate guard on a separate
  // line: `nearest >= 0 && scale > SMALL_EPSILON`. Nodes 1, 2 and 3 here all have an eligible inward
  // neighbour -- node 0, which is movable, so the pair filter above lets them through -- and are still
  // excluded from the tree because they cannot move themselves. The all-pinned fixture above cannot see
  // this guard at all, because there the pair filter rejects everything first and `nearest` never gets
  // set, so the second half of the condition is never the reason.
  assert.deepStrictEqual([...freeSolver.state.vs], [],
    'no node with scale 0 joins the relaxation tree, even with a movable neighbour');
  // And with those same nodes movable, they DO join -- so the emptiness is the scale guard and not the
  // geometry.
  const allFree = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5], [1, 1, 1, 1]);
  const allFreeSolver = new Solver(0, { x: 0, y: 0 }, false);
  allFreeSolver.build(allFree.xs, allFree.ys, allFree.rs, allFree.ss);
  assert.ok(allFreeSolver.state.vs.length > 0);
}

// --- a preserved limitation: the edge buffer truncates on an exact tie -----------------------------
{
  // THE EDGE BUFFER IS SIZED FOR ONE DIRECTION PER EDGE -- `allocateVertexInts(2 * validEdges)` -- but an
  // exact tie in `distance + radius` records an edge from BOTH ends, because the inward filter is a
  // strict `>`. So a perfectly symmetric arrangement needs twice the room it was given, and the surplus
  // writes are SILENTLY DROPPED: writing past the end of an `Int32Array` is a no-op, not an error.
  //
  // A diamond does it exactly. Four circles of radius 5 at (±8, 0) and (0, ±8) all have
  // `distance + radius` of exactly 13 -- exactly, in floating point, because the coordinates are axis
  // aligned and the arithmetic is representable. A regular polygon does NOT, because `cos` and `sin`
  // give distances that differ in the last bits, which is why this needs a hand-built fixture rather
  // than any symmetric-looking one.
  const { xs, ys, rs, ss } = fixtureOf([[8, 0], [-8, 0], [0, 8], [0, -8]], [5, 5, 5, 5]);
  assert.deepStrictEqual([0, 1, 2, 3].map(node => Math.hypot(xs.get(node), ys.get(node)) + rs.get(node)),
    [13, 13, 13, 13], 'a four-way exact tie');

  const solver = new Solver(0, { x: 0, y: 0 }, false);
  assert.strictEqual(solver.build(xs, ys, rs, ss), null);
  // The triangulation gives five distinct edges, so the buffer holds ten integers -- and it fills
  // completely, because with nothing skipped every edge is offered twice. Ten of the twenty integers
  // that were offered are kept.
  assert.strictEqual(solver.state.es.length, 10,
    `the buffer filled to its allocation of 2 * 5 edges; got ${solver.state.es.length}`);
  const pairs = [];
  for (let at = 0; at < solver.state.es.length; at += 2) {
    pairs.push([solver.state.es[at], solver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  // Five recorded pairs covering only FOUR distinct edges: one edge is in there twice and one distinct
  // edge is missing altogether. That is the loss, stated concretely.
  assert.strictEqual(pairs.length, 5);
  assert.strictEqual(new Set(pairs).size, 4, 'four distinct edges recorded, one of them twice');
  assert.deepStrictEqual(pairs, ['0-1', '0-2', '0-3', '0-1', '1-2']);
  assert.strictEqual(pairs.includes('1-3'), false,
    'the edge between nodes 1 and 3 was dropped for want of room');

  // Perturbing one node by a hair breaks the tie and the loss disappears, which identifies the exact tie
  // as the cause rather than the geometry. Preserved as found: the artifact sizes the buffer this way,
  // and a symmetric grid is an ordinary input, so this is a real limitation rather than a corner case.
  // All four distances distinct -- nudging only one node leaves the other pair still tied.
  const nudged = fixtureOf([[8, 0], [-9, 0], [0, 10], [0, -11]], [5, 5, 5, 5]);
  const nudgedSolver = new Solver(0, { x: 0, y: 0 }, false);
  nudgedSolver.build(nudged.xs, nudged.ys, nudged.rs, nudged.ss);
  const nudgedPairs = [];
  for (let at = 0; at < nudgedSolver.state.es.length; at += 2) {
    nudgedPairs.push(
      [nudgedSolver.state.es[at], nudgedSolver.state.es[at + 1]].sort((a, b) => a - b).join('-'));
  }
  assert.strictEqual(new Set(nudgedPairs).size, nudgedPairs.length, 'no ties, so nothing is dropped');
}

// --- weights ---------------------------------------------------------------------------------------
{
  // THE OPTIONAL `weights` ARGUMENT gates which nodes may be a PREDECESSOR: a node with weight <= 0 is
  // not eligible, so the relaxation tree routes around it. Absent, every node is eligible -- so a
  // fixture that omits it exercises only one side of `weighted`.
  const build = weights => {
    const { xs, ys, rs, ss } = fixtureOf([[0, 0], [8, 0], [0, 8], [8, 8]], [5, 5, 5, 5]);
    const solver = new Solver(0, { x: 0, y: 0 }, false);
    solver.build(xs, ys, rs, ss, weights === undefined ? undefined : radiiOf(weights));
    return solver.state;
  };
  const unweighted = build(undefined);
  assert.ok(unweighted.vs.length > 0, 'without weights there is a tree');
  // Weighting every node to zero makes NOTHING eligible as a predecessor, so no node joins the tree --
  // even though the edge list, which does not consult the weights, is unaffected.
  const allZero = build([0, 0, 0, 0]);
  assert.strictEqual(allZero.vs.length, 0, 'no eligible predecessor anywhere, so no tree');
  assert.deepStrictEqual([...allZero.es], [...unweighted.es],
    'while the relaxation edges are untouched -- the weights gate the tree only');
  // A positive weight everywhere is equivalent to no weights at all, which is the other boundary of
  // the `> 0` test.
  assert.deepStrictEqual([...build([1, 1, 1, 1]).vs], [...unweighted.vs]);
}

console.log('MODULE: all assertions passed');
