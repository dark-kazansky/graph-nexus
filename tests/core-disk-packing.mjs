/**
 * Persisted suite for `src/diskPacking.js` (4 importers, 663 lines).
 *
 * Two layouts sharing a stopping rule. `GroupPacking` reduces each group to one bounding circle, packs those
 * circles apart, and applies the resulting translation to every member — so the expensive relaxation runs over
 * group count, not node count. `OverlapRemoval` moves individual nodes within a group, pulling each toward its
 * *original* position while pushing overlapping pairs apart, so the result stays recognisable as the input.
 *
 * `DefaultSchedule` is the headline and gets the most attention here, because it is the piece that is both pure
 * and load-bearing: a two-stage rule that runs attraction and repulsion together until convergence stalls, then
 * flips to repulsion only so the last overlaps clear without groups being dragged back together. Four properties
 * of it are asserted that a reading of the code does not make obvious:
 *
 *  1. **The constructor already runs one update.** `iteration` starts at -1 and the constructor calls
 *     `update(1, 1)`, so a fresh schedule is at iteration 0, not -1. With `{min: 0, max: 0}` it is therefore
 *     born *finished*, which is exactly how the empty-graph path works.
 *  2. **`repulsionOnly` latches.** Nothing clears it, which matters because `runSolver` reports `convergence: 1`
 *     once the speed is zero — so the very condition that set the flag stops holding immediately afterwards.
 *  3. **Both stopping conditions are needed.** `overlapping === 0` alone does not finish the run; it only
 *     finishes in combination with `repulsionOnly`. So a graph that starts with no overlaps still relaxes.
 *  4. **The convergence test is `<=`.** 0.04 exactly flips to repulsion-only; anything above does not.
 *
 * The two classes are driven with real property maps and a hand-written grouping. The grouping is a genuine
 * alternative implementation of a small documented interface (`countGroups`, `iterateGroups`, `iterateGroup`,
 * `groupSize`), the same approach `core-graph-traversal.mjs` takes with its CSR cursor — not a double of the
 * thing under test.
 *
 * NOT covered here, and deliberately: the circle-packing solver's numerics (`circlePacking.js`, its own module),
 * and the internal `seedRingFromFixed` / `weightedFocalNode` helpers, which are only reachable through the
 * fixed-group seeding path and are not exported. Asserting them through this module would be asserting about
 * `delaunay.js` and `concavity.js` instead.
 *
 * Run: node core-disk-packing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  DefaultSchedule, GROUP_PACKING_DEFAULTS, COMBO_PACKING_DEFAULTS, GroupPacking, createGroupPacking,
  diskPacking, OverlapRemoval, removeOverlaps,
} from '../src/packing-core/diskPacking.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { buildProperty } from '../src/core/propertyBags.js';
import { ConstantPropertyMap } from '../src/geometry/vertexArrays.js';
import { fromArray } from '../src/core/lazyIterators.js';
import { Solver as PackingSolver } from '../src/packing-core/circlePacking.js';
import { tensorOfShape, unstack } from '../src/geometry/tensor.js';

/** Convergence at or below this is "stalled". Restated so a change to the constant fails here. */
const CONVERGENCE_STALL = 0.04;

/** A grouping over contiguous node indices, given as arrays of member ids. */
const groupingOf = groups => ({
  countGroups: () => groups.length,
  iterateGroups: () => fromArray(groups.map((_, index) => index)),
  iterateGroup: group => fromArray(groups[group]),
  groupSize: group => groups[group].length,
});
/** A layout property bag over `coords.length` nodes. */
const propertiesOf = (coords, radii, groups, extra = {}) => ({
  [LayoutProperty.position2d]: buildProperty(coords.length, at => ({ x: coords[at][0], y: coords[at][1] })),
  [LayoutProperty.radius]: buildProperty(coords.length, at => radii[at]),
  [LayoutProperty.group]: groupingOf(groups),
  [LayoutProperty.speed]: ConstantPropertyMap.fromSize(coords.length, 1),
  ...extra,
});
const positionsOf = (properties, count) =>
  Array.from({ length: count }, (_, at) => ({ ...properties[LayoutProperty.position2d].get(at) }));
const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);

// --- `DefaultSchedule`: the constructor already ran one update ------------------------------------
{
  const schedule = new DefaultSchedule({ min: 10, max: 60 }, 3);
  assert.strictEqual(schedule.iteration, 0, 'starts at -1, and the constructor runs update once');
  assert.strictEqual(schedule.repulsionOnly, false, 'stage one');
  assert.strictEqual(schedule.progress, 0, 'not finished');
  assert.strictEqual(schedule.speed, 3);
  assert.strictEqual(schedule.packingSpeed(), 3, 'attraction is on in stage one');
  assert.deepStrictEqual(schedule.opts, { min: 10, max: 60 });
  // The constructor's update passes convergence 1, which is above the stall threshold, so a fresh schedule
  // never starts in repulsion-only mode however low its `min` is.
  assert.strictEqual(new DefaultSchedule({ min: 0, max: 60 }, 3).repulsionOnly, false,
    'min 0 does not flip it on construction, because convergence 1 > 0.04');
}
{
  // With `{min: 0, max: 0}` the schedule is born FINISHED, since iteration 0 >= max 0. This is precisely how
  // `GroupPacking.run` disposes of an empty graph, so it is asserted here rather than only there.
  const schedule = new DefaultSchedule({ min: 0, max: 0 }, 0);
  assert.strictEqual(schedule.iteration, 0);
  assert.strictEqual(schedule.progress, 1, 'finished before any caller touches it');
  assert.strictEqual(schedule.packingSpeed(), 0);
}

// --- `DefaultSchedule`: the stage-one to repulsion-only flip --------------------------------------
{
  // The flip needs BOTH a stalled convergence and the minimum iteration count. Convergence stays low
  // throughout here, so the only thing gating the flip is `min`.
  const schedule = new DefaultSchedule({ min: 3, max: 60 }, 3);
  const observed = [];
  for (let step = 0; step < 5; step++) {
    schedule.update(0.01, 5);
    observed.push([schedule.iteration, schedule.repulsionOnly, schedule.packingSpeed()]);
  }
  assert.deepStrictEqual(observed, [
    [1, false, 3], [2, false, 3], [3, true, 0], [4, true, 0], [5, true, 0],
  ], 'flips exactly when iteration reaches min, and zeroes the packing speed');
}
{
  // The threshold is inclusive. 0.04 exactly flips; the smallest step above it does not.
  for (const [convergence, expected] of [[0.039, true], [CONVERGENCE_STALL, true], [0.0400001, false], [1, false]]) {
    const schedule = new DefaultSchedule({ min: 0, max: 60 }, 3);
    schedule.update(convergence, 5);
    assert.strictEqual(schedule.repulsionOnly, expected, `convergence ${convergence}`);
  }
}
{
  // `repulsionOnly` LATCHES. This matters because `GroupPacking.runSolver` reports `convergence: 1` whenever
  // the speed is zero -- so the condition that set the flag stops holding on the very next update. Without
  // latching the schedule would oscillate between stages forever.
  const schedule = new DefaultSchedule({ min: 0, max: 60 }, 3);
  schedule.update(0.01, 5);
  assert.strictEqual(schedule.repulsionOnly, true);
  schedule.update(1, 5);
  assert.strictEqual(schedule.repulsionOnly, true, 'convergence 1 does not clear it');
  assert.strictEqual(schedule.packingSpeed(), 0, 'so attraction stays off');
}

// --- `DefaultSchedule`: finishing ----------------------------------------------------------------
{
  // Reaching `max` finishes regardless of overlaps or stage.
  const schedule = new DefaultSchedule({ min: 0, max: 3 }, 3);
  assert.strictEqual(schedule.update(1, 5), 0, 'iteration 1');
  assert.strictEqual(schedule.update(1, 5), 0, 'iteration 2');
  assert.strictEqual(schedule.update(1, 5), 1, 'iteration 3 reaches max');
  assert.strictEqual(schedule.update(1, 5), 1, 'and it stays finished');
  assert.strictEqual(schedule.progress, 1, 'progress mirrors the return value');
}
{
  // Zero overlaps alone does NOT finish the run -- it only finishes together with `repulsionOnly`. So a graph
  // that never overlapped still gets its attraction stage.
  const early = new DefaultSchedule({ min: 5, max: 60 }, 3);
  assert.strictEqual(early.update(1, 0), 0, 'no overlaps, but still in stage one');
  assert.strictEqual(early.progress, 0);
  // Once in repulsion-only, zero overlaps ends it immediately.
  const late = new DefaultSchedule({ min: 0, max: 60 }, 3);
  late.update(0.01, 5);
  assert.strictEqual(late.repulsionOnly, true);
  assert.strictEqual(late.update(0.01, 0), 1, 'repulsion-only plus no overlaps finishes');
}
{
  // Still overlapping in repulsion-only mode keeps going, up to `max`.
  const schedule = new DefaultSchedule({ min: 0, max: 5 }, 3);
  schedule.update(0.01, 5);
  assert.strictEqual(schedule.repulsionOnly, true);
  assert.strictEqual(schedule.update(0.01, 3), 0, 'overlaps remain, so not finished');
  assert.strictEqual(schedule.update(0.01, 3), 0);
}
{
  // `packingSpeed` is the only gate on attraction, and it returns the constructor's speed verbatim -- including
  // a zero or undefined one, which the factories can supply.
  assert.strictEqual(new DefaultSchedule({ min: 1, max: 2 }, 0).packingSpeed(), 0);
  assert.strictEqual(new DefaultSchedule({ min: 1, max: 2 }, 0.03).packingSpeed(), 0.03);
  assert.strictEqual(new DefaultSchedule({ min: 1, max: 2 }, undefined).packingSpeed(), undefined);
}

// --- The defaults, and the direction `mergeAll` merges in -----------------------------------------
{
  assert.deepStrictEqual(GROUP_PACKING_DEFAULTS.iterations, { min: 10, max: 60 });
  assert.deepStrictEqual(GROUP_PACKING_DEFAULTS.padding, { proportion: 0, min: 0, max: 0 },
    'group packing has NO padding by default');
  assert.strictEqual(GROUP_PACKING_DEFAULTS.cpIterations, 8);
  assert.strictEqual(GROUP_PACKING_DEFAULTS.adaptive, false);
  assert.strictEqual(GROUP_PACKING_DEFAULTS.liveUpdate, false);
  assert.strictEqual(GROUP_PACKING_DEFAULTS.focalPoint, 0);
  assert.strictEqual(GROUP_PACKING_DEFAULTS.initialize, 1);
  assert.deepStrictEqual(GROUP_PACKING_DEFAULTS.scale, { attenuation: 0 });
  // The key exists with an undefined value, which is what lets `opts.speed ?? 0.03` fall through.
  assert.ok('speed' in GROUP_PACKING_DEFAULTS, 'the key is present...');
  assert.strictEqual(GROUP_PACKING_DEFAULTS.speed, undefined, '...but unset');
}
{
  // `mergeAll(target, source)` fills gaps in `target` from `source` -- the TARGET wins. So writing
  // `mergeAll({ padding, iterations }, GROUP_PACKING_DEFAULTS)` keeps the combo values and inherits the rest.
  // The naive reading of "merge" is the opposite way round, which is why this is pinned.
  assert.deepStrictEqual(COMBO_PACKING_DEFAULTS.iterations, { min: 1, max: 10 },
    'combo keeps its own shorter schedule, NOT the group default of 10/60');
  assert.strictEqual(COMBO_PACKING_DEFAULTS.padding.proportion, 0.025, 'and its own padding');
  assert.strictEqual(COMBO_PACKING_DEFAULTS.padding.min, 1);
  assert.strictEqual(COMBO_PACKING_DEFAULTS.padding.max, Infinity, 'Infinity survives -- it is not JSON');
  // ...while everything unmentioned is inherited.
  assert.strictEqual(COMBO_PACKING_DEFAULTS.cpIterations, 8, 'inherited');
  assert.strictEqual(COMBO_PACKING_DEFAULTS.adaptive, false, 'inherited');
  assert.strictEqual(COMBO_PACKING_DEFAULTS.focalPoint, 0, 'inherited');
  assert.deepStrictEqual(COMBO_PACKING_DEFAULTS.scale, { attenuation: 0 }, 'inherited');
}
{
  // Nested objects are CLONED, not shared, so mutating one default cannot reach through to the other. Both
  // are module-level singletons, which makes this the difference between a local change and a global one.
  assert.notStrictEqual(COMBO_PACKING_DEFAULTS.padding, GROUP_PACKING_DEFAULTS.padding);
  assert.notStrictEqual(COMBO_PACKING_DEFAULTS.scale, GROUP_PACKING_DEFAULTS.scale);
  assert.notStrictEqual(COMBO_PACKING_DEFAULTS.iterations, GROUP_PACKING_DEFAULTS.iterations);
}

// --- The factories ---------------------------------------------------------------------------------
{
  // Caller options WIN over the defaults, because they are merged as the target.
  const packing = createGroupPacking({ iterations: { min: 2, max: 3 }, speed: 9, adaptive: true });
  assert.ok(packing instanceof GroupPacking);
  assert.deepStrictEqual(packing.opts.iterations, { min: 2, max: 3 }, 'caller wins');
  assert.strictEqual(packing.opts.speed, 9);
  assert.strictEqual(packing.opts.adaptive, true);
  assert.strictEqual(packing.opts.cpIterations, 8, 'and the rest is filled in');
}
{
  // Empty options give the defaults verbatim, and each call gets a FRESH options object -- so one layout's
  // options cannot be mutated through another, and `GROUP_PACKING_DEFAULTS` itself is never written to.
  const first = createGroupPacking({});
  const second = createGroupPacking({});
  assert.notStrictEqual(first.opts, second.opts, 'a new object per call');
  assert.deepStrictEqual(first.opts.iterations, { min: 10, max: 60 });
  first.opts.iterations.min = 999;
  assert.deepStrictEqual(GROUP_PACKING_DEFAULTS.iterations, { min: 10, max: 60 },
    'the module-level defaults are not reachable from a built options object');
  assert.deepStrictEqual(second.opts.iterations, { min: 10, max: 60 }, 'nor is a sibling');
}
{
  // `removeOverlaps` builds against the COMBO defaults, which is the whole reason that second constant exists.
  const removal = removeOverlaps({ speed: 2 });
  assert.ok(removal instanceof OverlapRemoval);
  assert.strictEqual(removal.opts.speed, 2);
  assert.deepStrictEqual(removal.opts.iterations, { min: 1, max: 10 }, 'the combo schedule, not 10/60');
  assert.strictEqual(removal.opts.padding.proportion, 0.025);
  assert.strictEqual(removal.initialized, false, 'nothing is built until the first run');
  assert.deepStrictEqual(removal.groups, []);
}
{
  // The namespace object matches the bundle's `_l`, with `removeOverlaps` attached after declaration.
  assert.deepStrictEqual(Object.keys(diskPacking).sort(), ['DefaultSchedule', 'createGroupPacking', 'removeOverlaps']);
  assert.strictEqual(diskPacking.DefaultSchedule, DefaultSchedule, 'the same objects, not copies');
  assert.strictEqual(diskPacking.createGroupPacking, createGroupPacking);
  assert.strictEqual(diskPacking.removeOverlaps, removeOverlaps);
}

// --- `GroupPacking.initialize` -------------------------------------------------------------------
{
  // Before initialize there is no counter, and `progress` must not throw on that.
  assert.strictEqual(createGroupPacking({}).progress(), 0);
}
{
  // Non-adaptive: the group state is a bare stub at the ORIGIN. No measurement happens at all, because the
  // solver seeds its own positions -- the early return is the whole point.
  const packing = createGroupPacking({ iterations: { min: 1, max: 4 } });
  const properties = propertiesOf([[0, 0], [10, 0], [100, 100], [110, 100]], [5, 5, 5, 5], [[0, 1], [2, 3]]);
  packing.initialize(properties);
  assert.deepStrictEqual(packing.groupState, [{ x: 0, y: 0, id: 0 }, { x: 0, y: 0, id: 1 }],
    'stubs at the origin, with no radius');
  assert.strictEqual(packing.progress(), 0, 'the counter now exists and reads 0');
}
{
  // The progress counter is sized to `iterations.max`, not `min`. Asserted on the counter directly, because
  // `progress()` reaches 1 either way once a run completes -- `increment(true)` jumps straight to the maximum.
  for (const [iterations, expected] of [
    [{ min: 1, max: 4 }, 4], [{ min: 3, max: 20 }, 20], [{ min: 2, max: 7 }, 7],
  ]) {
    const packing = createGroupPacking({ iterations });
    packing.initialize(propertiesOf([[0, 0], [9, 0]], [4, 4], [[0, 1]]));
    assert.strictEqual(packing.counter.maxIterations, expected, `sized to max for ${JSON.stringify(iterations)}`);
  }
}
{
  // Adaptive: each group is measured to its enclosing circle in WORLD coordinates. Two r=5 nodes at x 0 and 10
  // enclose in a circle at (5, 0) with r 10 -- the radius spans both bodies, not just their centres.
  const packing = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  const properties = propertiesOf([[0, 0], [10, 0], [100, 100], [110, 100]], [5, 5, 5, 5], [[0, 1], [2, 3]]);
  packing.initialize(properties);
  assert.strictEqual(packing.groupState.length, 2);
  close(packing.groupState[0].x, 5, 'group 0 centre x');
  close(packing.groupState[0].y, 0, 'group 0 centre y');
  close(packing.groupState[0].r, 10, 'group 0 radius spans both bodies');
  assert.strictEqual(packing.groupState[0].id, 0);
  close(packing.groupState[1].x, 105, 'group 1 is measured where it actually is');
  close(packing.groupState[1].y, 100);
  close(packing.groupState[1].r, 10);
  assert.strictEqual(packing.groupState[1].id, 1);
  assert.ok(!('anchor' in packing.groupState[0]), 'no pinned member, so no anchor');
}
{
  // A member's circle need NOT be centred on the member. `groupBoundingCircle` adds the circle's own offset to
  // the position, so an off-centre circle is measured where it actually sits. Every fixture above supplies
  // circles via `circumcircleFromRadiusProp`, whose offsets are all zero -- which makes the offset arithmetic
  // invisible, so this case supplies real ones.
  const coords = [[0, 0], [10, 0]];
  const offset = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  offset.initialize(propertiesOf(coords, [5, 5], [[0, 1]], {
    [LayoutProperty.boundingCircle]: buildProperty(2, () => ({ x: 100, y: 50, r: 5 })),
  }));
  close(offset.groupState[0].x, 105, 'the centre carries the circle offset');
  close(offset.groupState[0].y, 50);
  close(offset.groupState[0].r, 10, 'while the radius still spans both circles');
  // The same geometry with centred circles measures at (5, 0), so the offset is doing real work.
  const centred = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  centred.initialize(propertiesOf(coords, [5, 5], [[0, 1]], {
    [LayoutProperty.boundingCircle]: buildProperty(2, () => ({ x: 0, y: 0, r: 5 })),
  }));
  close(centred.groupState[0].x, 5, 'without an offset, the plain midpoint');
  close(centred.groupState[0].y, 0);
}
{
  // `boundingCircle` is used when present; otherwise it is derived from the radii. Both paths must agree when
  // the supplied circles are the centred ones the derivation would have produced.
  const coords = [[0, 0], [10, 0]];
  const derived = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  derived.initialize(propertiesOf(coords, [5, 5], [[0, 1]]));
  const supplied = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  supplied.initialize(propertiesOf(coords, [5, 5], [[0, 1]], {
    [LayoutProperty.boundingCircle]: buildProperty(2, () => ({ x: 0, y: 0, r: 5 })),
  }));
  assert.deepStrictEqual(supplied.groupState, derived.groupState,
    'the derived default matches an explicitly centred circle property');
}
{
  // A pinned member (speed below SMALL_EPSILON) anchors its whole group, and the anchor records which node did
  // it. Only the FIRST such member is taken -- the loop breaks.
  const packing = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  const properties = propertiesOf(
    [[0, 0], [10, 0], [100, 100], [110, 100]], [5, 5, 5, 5], [[0, 1], [2, 3]],
    { [LayoutProperty.speed]: buildProperty(4, at => (at === 1 ? 0 : 1)) },
  );
  packing.initialize(properties);
  assert.deepStrictEqual(packing.groupState[0].anchor, { x: 10, y: 0, id: 1 },
    'anchored on the pinned node, at its position');
  assert.ok(!('anchor' in packing.groupState[1]), 'the other group has no pinned member');
}
{
  // Both members pinned: the anchor is the first encountered, not the last.
  const packing = createGroupPacking({ adaptive: true, iterations: { min: 1, max: 4 } });
  const properties = propertiesOf(
    [[0, 0], [10, 0]], [5, 5], [[0, 1]],
    { [LayoutProperty.speed]: ConstantPropertyMap.fromSize(2, 0) },
  );
  packing.initialize(properties);
  assert.strictEqual(packing.groupState[0].anchor.id, 0, 'the loop breaks on the first match');
}

// --- `GroupPacking.run` --------------------------------------------------------------------------
{
  // An empty graph short-circuits to a `{min: 0, max: 0}` schedule, which is born finished, and the counter is
  // driven straight to complete. Without that path the solver would be handed a zero-length tensor.
  const packing = createGroupPacking({ iterations: { min: 1, max: 4 } });
  const properties = propertiesOf([], [], []);
  packing.initialize(properties);
  packing.run(properties);
  assert.deepStrictEqual(packing.schedule.opts, { min: 0, max: 0 }, 'the degenerate schedule');
  assert.strictEqual(packing.schedule.progress, 1);
  assert.strictEqual(packing.progress(), 1, 'reported complete');
}
{
  // The schedule is built ONCE, on the first run, and carried across ticks -- that is what makes the annealing
  // and the stage flip cumulative. Asserted by identity and by the iteration count advancing, since a rebuilt
  // schedule would silently restart at iteration 0 every tick and still reach completion via the counter.
  const packing = createGroupPacking({ iterations: { min: 2, max: 12 }, speed: 1 });
  const properties = propertiesOf([[0, 0], [10, 0], [5, 5], [15, 5]], [8, 8, 8, 8], [[0, 1], [2, 3]]);
  packing.initialize(properties);
  assert.strictEqual(packing.schedule, null, 'not built until the first run');
  packing.run(properties);
  const built = packing.schedule;
  assert.notStrictEqual(built, null);
  const iterations = [built.iteration];
  for (let tick = 0; tick < 3; tick++) {
    packing.run(properties);
    assert.strictEqual(packing.schedule, built, `tick ${tick}: the same schedule object`);
    iterations.push(packing.schedule.iteration);
  }
  assert.deepStrictEqual(iterations, [1, 2, 3, 4], 'and its iteration count accumulates');
}
{
  // The attraction speed defaults to 0.75 for group packing -- `opts.speed ?? 0.75` inside `initInternal`,
  // which is a different default from the one `OverlapRemoval` uses. Observable on the schedule it builds.
  const byDefault = createGroupPacking({ iterations: { min: 1, max: 8 } });
  const properties = propertiesOf([[0, 0], [10, 0], [5, 5], [15, 5]], [8, 8, 8, 8], [[0, 1], [2, 3]]);
  byDefault.initialize(properties);
  byDefault.run(properties);
  assert.strictEqual(byDefault.schedule.speed, 0.75, 'the group-packing default');

  const explicit = createGroupPacking({ iterations: { min: 1, max: 8 }, speed: 0.2 });
  const other = propertiesOf([[0, 0], [10, 0], [5, 5], [15, 5]], [8, 8, 8, 8], [[0, 1], [2, 3]]);
  explicit.initialize(other);
  explicit.run(other);
  assert.strictEqual(explicit.schedule.speed, 0.2, 'and a caller value is used verbatim');
}
{
  // `runSolver` reports `convergence: 1` -- not 0 -- whenever the packing speed is at or below SMALL_EPSILON.
  // With `speed: 0` the attraction is off from the very first tick while `repulsionOnly` is still false, so
  // that reported value is the only thing deciding whether the stage flip ever happens. Reporting 1 means it
  // never does, and the run ends purely on `iterations.max`.
  //
  // This is also the case that shows why the branch is not merely defensive: for every other speed the flip
  // has already latched by the time the branch is reachable, which makes the value unobservable.
  const stalled = createGroupPacking({ iterations: { min: 1, max: 8 }, speed: 0 });
  const properties = propertiesOf([[0, 0], [10, 0], [5, 5], [15, 5]], [8, 8, 8, 8], [[0, 1], [2, 3]]);
  stalled.initialize(properties);
  for (let tick = 0; tick < 10; tick++) {
    stalled.run(properties);
    assert.strictEqual(stalled.schedule.repulsionOnly, false,
      `tick ${tick}: convergence is reported as 1, so the stall test never passes`);
  }
  assert.strictEqual(stalled.progress(), 1, 'it still terminates, via the iteration ceiling');
  assert.strictEqual(stalled.schedule.packingSpeed(), 0, 'attraction was off throughout');

  // With a real speed the flip happens immediately, so the assertion above is not vacuous.
  const moving = createGroupPacking({ iterations: { min: 1, max: 8 }, speed: 1 });
  const others = propertiesOf([[0, 0], [10, 0], [5, 5], [15, 5]], [8, 8, 8, 8], [[0, 1], [2, 3]]);
  moving.initialize(others);
  moving.run(others);
  assert.strictEqual(moving.schedule.repulsionOnly, true, 'contrast: a real speed does flip');
}
{
  // The headline invariant: a group is translated RIGIDLY. Every member moves by the identical delta and every
  // internal distance is preserved exactly -- the packing decides where a group goes, never its shape.
  const coords = [[0, 0], [10, 0], [3, 9], [5, 5], [15, 5], [8, 14]];
  const groups = [[0, 1, 2], [3, 4, 5]];
  const packing = createGroupPacking({ iterations: { min: 1, max: 5 }, speed: 1 });
  const properties = propertiesOf(coords, [8, 8, 8, 8, 8, 8], groups);
  packing.initialize(properties);
  for (let tick = 0; tick < 8; tick++) packing.run(properties);
  const after = positionsOf(properties, coords.length);

  let anyMoved = false;
  for (const members of groups) {
    const deltas = members.map(node => [after[node].x - coords[node][0], after[node].y - coords[node][1]]);
    for (const [dx, dy] of deltas) {
      close(dx, deltas[0][0], 'every member shares one x delta');
      close(dy, deltas[0][1], 'every member shares one y delta');
    }
    if (Math.hypot(deltas[0][0], deltas[0][1]) > 1e-6) anyMoved = true;
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        close(
          Math.hypot(after[members[a]].x - after[members[b]].x, after[members[a]].y - after[members[b]].y),
          Math.hypot(coords[members[a]][0] - coords[members[b]][0], coords[members[a]][1] - coords[members[b]][1]),
          `internal distance ${members[a]}-${members[b]} preserved`,
        );
      }
    }
  }
  assert.ok(anyMoved, 'and the packing was not a no-op -- at least one group really moved');
  assert.strictEqual(packing.progress(), 1, 'the run completed');
  assert.strictEqual(packing.schedule.repulsionOnly, true, 'having passed through both stages');
}
{
  // The two groups started overlapping and must end clear of each other. Measured on the group circles, which
  // is what the packing actually separates.
  const coords = [[0, 0], [10, 0], [5, 5], [15, 5]];
  const groups = [[0, 1], [2, 3]];
  const packing = createGroupPacking({ iterations: { min: 1, max: 6 }, speed: 1 });
  const properties = propertiesOf(coords, [8, 8, 8, 8], groups);
  packing.initialize(properties);
  const circleOf = positions => members => {
    const xs = members.map(node => positions[node].x);
    const ys = members.map(node => positions[node].y);
    const centreX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centreY = (Math.min(...ys) + Math.max(...ys)) / 2;
    return { x: centreX, y: centreY, r: Math.max(...members.map(
      node => Math.hypot(positions[node].x - centreX, positions[node].y - centreY) + 8)) };
  };
  const before = groups.map(circleOf(coords.map(([x, y]) => ({ x, y }))));
  const beforeGap = Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y)
    - (before[0].r + before[1].r);
  assert.ok(beforeGap < 0, `precondition: the groups start overlapping (gap ${beforeGap})`);

  for (let tick = 0; tick < 10; tick++) packing.run(properties);
  const after = positionsOf(properties, coords.length);
  const settled = groups.map(circleOf(after));
  const afterGap = Math.hypot(settled[0].x - settled[1].x, settled[0].y - settled[1].y)
    - (settled[0].r + settled[1].r);
  assert.ok(afterGap > beforeGap, `the groups were pushed apart (${beforeGap} -> ${afterGap})`);
}
{
  // A lone group has nothing to pack against, so it stays exactly where it was. Pinned because "the layout
  // moved nothing" must be the right answer here rather than a sign the run failed.
  const coords = [[0, 0], [10, 0], [3, 9]];
  const packing = createGroupPacking({ iterations: { min: 1, max: 5 }, speed: 1 });
  const properties = propertiesOf(coords, [8, 8, 8], [[0, 1, 2]]);
  packing.initialize(properties);
  for (let tick = 0; tick < 8; tick++) packing.run(properties);
  const after = positionsOf(properties, coords.length);
  after.forEach((point, at) => {
    close(point.x, coords[at][0], `node ${at} x unmoved`);
    close(point.y, coords[at][1], `node ${at} y unmoved`);
  });
  assert.strictEqual(packing.progress(), 1, 'and it still reaches completion');
}
{
  // `liveUpdate: false` (the default) writes positions back only on the finishing pass, so an unfinished run
  // leaves the graph untouched. That is what lets a caller render mid-relaxation without seeing churn.
  const coords = [[0, 0], [10, 0], [5, 5], [15, 5]];
  const packing = createGroupPacking({ iterations: { min: 3, max: 20 }, speed: 1 });
  const properties = propertiesOf(coords, [8, 8, 8, 8], [[0, 1], [2, 3]]);
  packing.initialize(properties);
  packing.run(properties);
  assert.ok(packing.progress() < 1, 'precondition: not finished after one pass');
  const after = positionsOf(properties, coords.length);
  after.forEach((point, at) => {
    close(point.x, coords[at][0], `node ${at} x still untouched mid-run`);
    close(point.y, coords[at][1], `node ${at} y still untouched mid-run`);
  });
}

// --- `OverlapRemoval` ----------------------------------------------------------------------------
{
  // Before the first run there is no counter, and `progress` tolerates that.
  assert.strictEqual(removeOverlaps({}).progress(), 0);
}
{
  // Singleton groups are skipped -- one node cannot overlap itself -- and the progress counter is sized as
  // `iterations.max * (number of QUEUED groups)`, so the skipping is visible in the counter.
  const cases = [
    [[[0, 1, 2], [3, 4, 5]], 3, 6, 'two multi-node groups'],
    [[[0, 1, 2], [3]], 3, 3, 'the singleton is not queued'],
    [[[0], [1], [2]], 3, 0, 'all singletons queue nothing'],
    [[[0, 1], [2, 3], [4], [5]], 5, 10, 'two of four queued'],
  ];
  const coords = [[0, 0], [1, 2], [5, 1], [100, 100], [110, 105], [105, 112]];
  for (const [groups, max, expected, why] of cases) {
    const removal = removeOverlaps({ iterations: { min: 1, max }, speed: 1 });
    removal.run(propertiesOf(coords, Array(6).fill(4), groups));
    assert.strictEqual(removal.counter.maxIterations, expected, why);
  }
}
{
  // With nothing queued the counter is driven straight to complete, and `ProgressCounter` reads a zero
  // maximum as finished rather than dividing by zero.
  const removal = removeOverlaps({ iterations: { min: 1, max: 5 }, speed: 1 });
  const properties = propertiesOf([[0, 0], [50, 50]], [4, 4], [[0], [1]]);
  removal.run(properties);
  assert.strictEqual(removal.progress(), 1, 'immediately complete');
  assert.deepStrictEqual(positionsOf(properties, 2), [{ x: 0, y: 0 }, { x: 50, y: 50 }], 'and nothing moved');
}
{
  // Overlaps within a group really are reduced, and the group is processed to completion.
  const coords = [[0, 0], [0.5, 0], [1, 0], [0, 0.5]];
  const removal = removeOverlaps({ iterations: { min: 1, max: 20 }, speed: 1 });
  const properties = propertiesOf(coords, [10, 10, 10, 10], [[0, 1, 2, 3]]);
  const minimumSeparation = points => {
    let smallest = Infinity;
    for (let a = 0; a < points.length; a++) {
      for (let b = a + 1; b < points.length; b++) {
        smallest = Math.min(smallest, Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y));
      }
    }
    return smallest;
  };
  const before = minimumSeparation(coords.map(([x, y]) => ({ x, y })));
  for (let tick = 0; tick < 40; tick++) removal.run(properties);
  const after = minimumSeparation(positionsOf(properties, 4));
  assert.ok(after > before, `nodes were spread apart (${before} -> ${after})`);
  assert.strictEqual(removal.progress(), 1);
  assert.deepStrictEqual(removal.groups, [], 'the queue drained');
}
{
  // `OverlapRemoval`'s attraction speed defaults to 0.03 -- far gentler than group packing's 0.75, because it
  // is pulling individual nodes back toward where the user last saw them. A `min` above 1 keeps the group
  // unfinished after one run so the schedule is still inspectable.
  const properties = propertiesOf([[0, 0], [1, 1], [2, 0]], [6, 6, 6], [[0, 1, 2]]);
  const byDefault = removeOverlaps({ iterations: { min: 5, max: 20 } });
  byDefault.run(properties);
  assert.notStrictEqual(byDefault.currGroup, undefined, 'precondition: the group is still in progress');
  assert.strictEqual(byDefault.currGroup.schedule.speed, 0.03, 'the overlap-removal default');

  const explicit = removeOverlaps({ iterations: { min: 5, max: 20 }, speed: 0.5 });
  explicit.run(propertiesOf([[0, 0], [1, 1], [2, 0]], [6, 6, 6], [[0, 1, 2]]));
  assert.strictEqual(explicit.currGroup.schedule.speed, 0.5, 'and a caller value wins');
}
{
  // `moveGroup` writes `xs - dxs`, undoing the circumcircle offset to recover node CENTRES from circle
  // centres. With the derived circles that offset is zero, so this supplies a real one: the same relaxation
  // run with and without an offset must land the nodes in the same places, because the offset is applied on
  // the way in and removed on the way out.
  const coords = [[0, 0], [1, 1], [2, 0]];
  const runWith = circumcircle => {
    const removal = removeOverlaps({ iterations: { min: 1, max: 6 }, speed: 1 });
    const properties = propertiesOf(coords, [6, 6, 6], [[0, 1, 2]],
      circumcircle ? { [LayoutProperty.circumcircle]: circumcircle } : {});
    for (let tick = 0; tick < 20; tick++) removal.run(properties);
    return positionsOf(properties, 3);
  };
  const centred = runWith(buildProperty(3, () => ({ x: 0, y: 0, r: 6 })));
  const offset = runWith(buildProperty(3, () => ({ x: 7, y: -3, r: 6 })));
  for (let at = 0; at < 3; at++) {
    close(offset[at].x, centred[at].x, `node ${at} x: the offset was undone`, 1e-9);
    close(offset[at].y, centred[at].y, `node ${at} y: the offset was undone`, 1e-9);
  }
  // And the relaxation genuinely moved things, so agreeing is not the trivial case of nothing happening.
  assert.ok(
    Math.hypot(centred[0].x - coords[0][0], centred[0].y - coords[0][1]) > 1e-6,
    'precondition: the nodes really were relaxed',
  );
}
{
  // DOCUMENTED LIMIT, pinned: this does not guarantee zero overlaps. It is a bounded relaxation balancing
  // attraction to the original positions against separation, so a tightly packed group can finish still
  // overlapping. Four r=10 circles need 20 between centres to clear; they end well short of that.
  const coords = [[0, 0], [0.5, 0], [1, 0], [0, 0.5]];
  const removal = removeOverlaps({ iterations: { min: 1, max: 20 }, speed: 1 });
  const properties = propertiesOf(coords, [10, 10, 10, 10], [[0, 1, 2, 3]]);
  for (let tick = 0; tick < 40; tick++) removal.run(properties);
  const after = positionsOf(properties, 4);
  let smallest = Infinity;
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      smallest = Math.min(smallest, Math.hypot(after[a].x - after[b].x, after[a].y - after[b].y));
    }
  }
  assert.strictEqual(removal.progress(), 1, 'it reports itself finished...');
  assert.ok(smallest < 20, `...while overlaps remain (closest pair ${smallest}, needs 20)`);
}

// --- A degenerate group is abandoned, not relaxed -------------------------------------------------
// `OverlapRemoval.runSolver` returns 0 overlapping when `solver.build` fails, and the comment says that is to
// end the group "rather than looping on an unsolvable configuration". Combined with the schedule -- which is
// fed a hard-coded convergence of 0, so it flips to repulsion-only as soon as `min` is met -- a build failure
// therefore satisfies `overlapping === 0 && repulsionOnly` and finishes the group on the spot.
//
// The configurations that fail the build are the DEGENERATE ones: three or more collinear points, or
// coincident points. Both are ordinary in practice -- a row of nodes from a grid or linear arrangement is
// exactly collinear -- so a badly overlapping line of nodes is left completely untouched. The module's own
// caveat attributes residual overlap to bounded relaxation; this is a separate and total failure mode.
{
  // First: the solver itself, so the cause localises here rather than in the layout.
  const solverBuild = points => {
    const working = tensorOfShape([4, points.length], 'f64');
    const [xs, ys, radii, speeds] = unstack(working);
    points.forEach(([x, y], at) => {
      xs.set(at, x); ys.set(at, y); radii.set(at, 5); speeds.set(at, 1);
    });
    return new PackingSolver(0, { x: 0, y: 0 }, false).build(xs, ys, radii, speeds);
  };
  assert.notStrictEqual(solverBuild([[0, 0], [1, 0], [2, 0]]), null, '3 collinear points fail the build');
  assert.notStrictEqual(solverBuild([[0, 0], [100, 0], [200, 0]]), null, 'however far apart');
  assert.notStrictEqual(solverBuild([[0, 0], [1, 0], [2, 0], [3, 0]]), null, '4 collinear too');
  assert.notStrictEqual(solverBuild([[0, 0], [0, 0], [0, 0]]), null, 'coincident points as well');
  assert.strictEqual(solverBuild([[0, 0], [1, 0], [0, 1]]), null, 'but a triangle is fine');
  assert.strictEqual(solverBuild([[0, 0], [1, 0]]), null, 'and two points need no triangulation');
}
{
  // Then the consequence: a collinear group finishes on the FIRST run with its overlaps intact.
  const coords = [[0, 0], [1, 0], [2, 0]];
  const removal = removeOverlaps({ iterations: { min: 1, max: 20 }, speed: 1 });
  const properties = propertiesOf(coords, [5, 5, 5], [[0, 1, 2]]);
  assert.ok(Math.hypot(coords[0][0] - coords[1][0], coords[0][1] - coords[1][1]) < 10,
    'precondition: these circles badly overlap');
  removal.run(properties);
  assert.strictEqual(removal.progress(), 1, 'declared complete after one run');
  assert.deepStrictEqual(removal.groups, [], 'the group was dropped from the queue');
  assert.deepStrictEqual(
    positionsOf(properties, 3), [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
    'and every node is exactly where it started -- the overlap was never addressed',
  );
}
{
  // A two-node group is NOT degenerate for this purpose, since no triangulation is needed -- so the common
  // pair-overlap case is handled even though three-in-a-line is not.
  const coords = [[0, 0], [1, 0]];
  const removal = removeOverlaps({ iterations: { min: 1, max: 20 }, speed: 1 });
  const properties = propertiesOf(coords, [10, 10], [[0, 1]]);
  for (let tick = 0; tick < 40; tick++) removal.run(properties);
  const after = positionsOf(properties, 2);
  const separation = Math.hypot(after[0].x - after[1].x, after[0].y - after[1].y);
  assert.ok(separation > 1, `the pair was separated (1 -> ${separation})`);
}

console.log('MODULE: all assertions passed');
