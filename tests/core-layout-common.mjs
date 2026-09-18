/**
 * Persisted suite for `src/layoutCommon.js` (14 importers).
 *
 * This is the shared infrastructure every layout stands on: the property-key vocabulary, the random
 * scatter that gives the iterative layouts their starting configuration, progress counting, and the
 * adaptive-group detection that decides which parts of an existing arrangement may be disturbed.
 *
 * Four things carry the risk:
 *
 *  - **the `@@` property keys**, which are a wire format in all but name — a layout reads a bag by these
 *    exact strings, so changing one silently disconnects a producer from its consumer;
 *  - **the scatter's disc sampling**, where the `sqrt` on the radius is the difference between a uniform
 *    disc and a clump at the centre, and is invisible unless asserted;
 *  - **`consistentSeeds`**, whose whole purpose is that an unchanged group scatters identically across
 *    runs even as other groups come and go;
 *  - **`findAdaptiveGroups`**, which answers "what merged since last time" and is the gate on whether an
 *    expand disturbs the existing chart.
 *
 * The group structures are stubbed rather than built from a real graph: the contract is four methods, and
 * stubbing it keeps the fixtures small enough to reason about. The property maps and the generator are the
 * real ones.
 *
 * Run: node core-layout-common.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  LayoutProperty, noopLayout, ProgressCounter, RANDOM_SCATTER_DEFAULTS,
  RandomScatter, createRandomScatter, findAdaptiveGroups, adaptiveExpand, layoutSupport,
} from '../src/layout-core/layoutCommon.js';
import { createSeededGenerator, INT32_MAX } from '../src/core/random.js';
import { fromArray } from '../src/core/lazyIterators.js';

/* --------------------------------------------------------------- stubs */

/** A groups structure: `iterateGroups`, `iterateGroup`, `groupSize`. */
const makeGroups = (groupsToMembers) => ({
  iterateGroups: () => fromArray(Object.keys(groupsToMembers).map(Number)),
  iterateGroup: group => fromArray(groupsToMembers[group] ?? []),
  groupSize: group => (groupsToMembers[group] ?? []).length,
  get: node => Number(Object.keys(groupsToMembers)
    .find(group => groupsToMembers[group].includes(node))),
});

/** A per-node property map over a plain object. */
const makeMap = (values, emptyValue = undefined) => ({
  get: node => values[node],
  set: (node, value) => { values[node] = value; },
  size: Object.keys(values).length,
  emptyValue,
});

/** Positions as mutable point objects, which is what the scatter writes through. */
const makePositions = (points) => ({
  get: node => points[node],
  size: Object.keys(points).length,
});

// --- LayoutProperty: a wire format, so the exact strings matter -----------------------------------
{
  // These are read by name across fourteen modules. A change here is a silent disconnection, not an
  // error, so every key is pinned by value.
  assert.deepStrictEqual({ ...LayoutProperty }, {
    position2d: '@@pos2d',
    group: '@@group',
    groupStress: '@@groupStress',
    radius: '@@radius',
    circumcircle: '@@circumcircle',
    boundingCircle: '@@boundingCircle',
    boundingBox: '@@bb',
    degree: '@@degree',
    avgNeighbourDegree: '@@avgDegree',
    kcore: '@@kcore',
    speed: '@@speed',
    groupSpeed: '@@groupSpeed',
    groupCenter: '@@groupCenter',
    vAdaptive: '@@vAdaptive',
    eAdaptive: '@@eAdaptive',
  });
  assert.ok(Object.isFrozen(LayoutProperty), 'frozen, so a stage cannot repurpose a key at runtime');
  // Every key is `@@`-prefixed: that prefix is what keeps them out of the consumer's own data namespace.
  for (const value of Object.values(LayoutProperty)) {
    assert.ok(value.startsWith('@@'), `${value} is namespaced`);
  }
  assert.strictEqual(new Set(Object.values(LayoutProperty)).size, Object.keys(LayoutProperty).length,
    'and no two keys collide');
}

// --- noopLayout -----------------------------------------------------------------------------------
{
  // A disabled stage has to satisfy the layout interface, and it must report itself COMPLETE -- a
  // progress of 0 would stall a driver waiting for the stage to finish.
  assert.strictEqual(noopLayout.progress(), 1);
  assert.strictEqual(noopLayout.state(), '<noop>');
  assert.strictEqual(noopLayout.initialize(), undefined);
  assert.strictEqual(noopLayout.run(), undefined);
  for (const method of ['state', 'progress', 'initialize', 'run']) {
    assert.strictEqual(typeof noopLayout[method], 'function', `implements ${method}`);
  }
}

// --- ProgressCounter ------------------------------------------------------------------------------
{
  const counter = new ProgressCounter(4);
  assert.strictEqual(counter.progress(), 0);
  counter.increment();
  counter.increment();
  assert.strictEqual(counter.progress(), 0.5, 'fractional, not a count');
  counter.increment();
  counter.increment();
  assert.strictEqual(counter.progress(), 1);
}
{
  // `increment(true)` jumps to complete, which is how a layout that converged early reports done rather
  // than leaving a driver to keep calling it.
  const counter = new ProgressCounter(100);
  counter.increment();
  counter.increment(true);
  assert.strictEqual(counter.progress(), 1);
  assert.strictEqual(counter.iterations, 100, 'the count is moved to the maximum, not just the ratio');
}
{
  // Zero iterations is COMPLETE, not a division by zero. A layout configured with no work to do must not
  // report NaN progress.
  const counter = new ProgressCounter(0);
  assert.strictEqual(counter.progress(), 1);
  counter.increment();
  assert.strictEqual(counter.progress(), 1);
}
{
  // It does not clamp: a driver that over-runs its maximum sees progress above 1 rather than a lie.
  const counter = new ProgressCounter(2);
  counter.increment();
  counter.increment();
  counter.increment();
  assert.strictEqual(counter.progress(), 1.5, 'transcribed -- unclamped');
}

// --- createRandomScatter: options and seeding ----------------------------------------------------
{
  assert.deepStrictEqual(RANDOM_SCATTER_DEFAULTS, {
    seed: undefined, consistentSeeds: false, scale: undefined, adaptive: false, minGroupSizes: 1,
  });
}
{
  // The defaults are passed LAST to `mergeAll`, which looks wrong and is not: that merge FILLS missing
  // keys rather than overriding present ones, so the caller still wins. Pinned, because reordering the
  // arguments to "fix" it would make the defaults override every caller option.
  const scatter = createRandomScatter({ seed: 5, adaptive: true, minGroupSizes: 3 });
  assert.strictEqual(scatter.opts.adaptive, true, 'the caller\'s value survives');
  assert.strictEqual(scatter.opts.minGroupSizes, 3);
  assert.strictEqual(scatter.opts.consistentSeeds, false, 'and the default fills what was not supplied');
  // The defaults object itself is never written to.
  assert.deepStrictEqual(RANDOM_SCATTER_DEFAULTS, {
    seed: undefined, consistentSeeds: false, scale: undefined, adaptive: false, minGroupSizes: 1,
  });
}
{
  // A POSITIVE seed is honoured, and everything else falls back to a random one. That guard matters more
  // than it looks: seed 0 is a fixed point of the Lehmer recurrence, so honouring it would make every
  // node in the layout draw the same number. See `core-random.mjs`.
  const seeded = createRandomScatter({ seed: 12345 });
  const same = createRandomScatter({ seed: 12345 });
  assert.strictEqual(seeded.rng(), same.rng(), 'the same seed gives the same stream');

  const zero = createRandomScatter({ seed: 0 });
  assert.notStrictEqual(zero.rng(), INT32_MAX - 1,
    'seed 0 is replaced rather than used, so the stream is not the constant one');
  const missing = createRandomScatter({});
  assert.ok(Number.isInteger(missing.rng()), 'and a missing seed still yields a working generator');
  const negative = createRandomScatter({ seed: -1 });
  assert.notStrictEqual(negative.rng(), createRandomScatter({ seed: -1 }).rng(),
    'a negative seed is not honoured either, so two instances differ');
}

// --- RandomScatter.run: the disc sampling --------------------------------------------------------
{
  // Every node lands inside the group's disc, and the radius distribution is UNIFORM OVER THE AREA --
  // that is what the `sqrt` is for. Without it, points bunch at the centre: the mean radius would be
  // about half the disc rather than two thirds of it.
  const nodeCount = 2000;
  const members = Array.from({ length: nodeCount }, (unused, at) => at);
  const points = {};
  const radii = {};
  members.forEach(node => { points[node] = { x: 0, y: 0 }; radii[node] = 1; });

  const properties = {
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: members }),
    [LayoutProperty.radius]: makeMap(radii),
  };
  const scatter = new RandomScatter(createSeededGenerator(1), {
    ...RANDOM_SCATTER_DEFAULTS, scale: 100,
  });
  scatter.run(properties);

  const distances = members.map(node => Math.hypot(points[node].x, points[node].y));
  assert.ok(distances.every(distance => distance <= 100 + 1e-9), 'all inside the disc');
  const meanFraction = (distances.reduce((total, d) => total + d, 0) / nodeCount) / 100;
  assert.ok(Math.abs(meanFraction - 2 / 3) < 0.05,
    `uniform over the AREA, so the mean radius is about two thirds (${meanFraction})`);

  // And the angles cover the circle rather than a sector.
  const quadrants = new Set(members.map(node => {
    const point = points[node];
    return `${point.x >= 0 ? '+' : '-'}${point.y >= 0 ? '+' : '-'}`;
  }));
  assert.strictEqual(quadrants.size, 4, 'all four quadrants are used');
}
{
  // GOLDEN. One node, seed 1, scale 100. A disc is symmetric about the line x = y, so no statistical
  // assertion can tell `cos` from `sin` on either axis -- only an exact position can. If this fails, the
  // sampling changed even though the distribution still looks right.
  const points = { 0: { x: 0, y: 0 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, scale: 100 }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0] }),
    [LayoutProperty.radius]: makeMap({ 0: 1 }),
  });
  assert.ok(Math.abs(points[0].x - 29.160323554750622) < 1e-9, `golden x (${points[0].x})`);
  assert.ok(Math.abs(points[0].y - 0.004118315772593127) < 1e-9, `golden y (${points[0].y})`);
  assert.ok(Math.abs(points[0].x) > Math.abs(points[0].y) * 100,
    'the first angle drawn is near zero, so x and y are very different -- which is what pins the axes');
}
{
  // `progress` reports 0 until `run`, then 1 -- the scatter is a single-shot stage.
  const scatter = new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS });
  assert.strictEqual(scatter.progress(), 0);
  scatter.run({
    [LayoutProperty.position2d]: makePositions({}),
    [LayoutProperty.group]: makeGroups({}),
    [LayoutProperty.radius]: makeMap({}),
  });
  assert.strictEqual(scatter.progress(), 1);
}
{
  // Each group scatters around ITS OWN centre, and the centre is read per group.
  const points = { 0: { x: 0, y: 0 }, 1: { x: 0, y: 0 } };
  const properties = {
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0], 1: [1] }),
    [LayoutProperty.radius]: makeMap({ 0: 1, 1: 1 }),
    [LayoutProperty.groupCenter]: makeMap({ 0: { x: 1000, y: 0 }, 1: { x: -1000, y: 0 } }),
  };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, scale: 10 })
    .run(properties);
  assert.ok(Math.abs(points[0].x - 1000) <= 10, `group 0 sits near its centre (${points[0].x})`);
  assert.ok(Math.abs(points[1].x + 1000) <= 10, `and group 1 near its own (${points[1].x})`);
}
{
  // With no group centre at all the origin is used, rather than throwing on a missing map.
  const points = { 0: { x: 500, y: 500 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, scale: 10 }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0] }),
    [LayoutProperty.radius]: makeMap({ 0: 1 }),
  });
  assert.ok(Math.hypot(points[0].x, points[0].y) <= 10, 'scattered about the origin');
}
{
  // A node whose speed is effectively zero is PINNED: the caller fixed it, and a starting configuration
  // must not move it.
  const points = { 0: { x: 42, y: 43 }, 1: { x: 0, y: 0 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, scale: 100 }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0, 1] }),
    [LayoutProperty.radius]: makeMap({ 0: 1, 1: 1 }),
    [LayoutProperty.speed]: makeMap({ 0: 0, 1: 1 }),
  });
  assert.deepStrictEqual(points[0], { x: 42, y: 43 }, 'the pinned node did not move');
  assert.notDeepStrictEqual(points[1], { x: 0, y: 0 }, 'while its neighbour did');
}
{
  // With no speed map at all every node is mobile -- the default is a constant 1, not 0, or a layout
  // that did not supply speeds would never start.
  const points = { 0: { x: 0, y: 0 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, scale: 100 }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0] }),
    [LayoutProperty.radius]: makeMap({ 0: 1 }),
  });
  assert.notDeepStrictEqual(points[0], { x: 0, y: 0 });
}

// --- the derived radius, when no scale is supplied -----------------------------------------------
{
  // Without `scale`, the disc is sized to hold the group at a packing density: `sqrt(count / 0.75)`
  // times the mean member radius. More members means a bigger disc, which is the property that matters.
  const spread = (count) => {
    const members = Array.from({ length: count }, (unused, at) => at);
    const points = {};
    const radii = {};
    members.forEach(node => { points[node] = { x: 0, y: 0 }; radii[node] = 10; });
    new RandomScatter(createSeededGenerator(3), { ...RANDOM_SCATTER_DEFAULTS }).run({
      [LayoutProperty.position2d]: makePositions(points),
      [LayoutProperty.group]: makeGroups({ 0: members }),
      [LayoutProperty.radius]: makeMap(radii),
    });
    return Math.max(...members.map(node => Math.hypot(points[node].x, points[node].y)));
  };
  const small = spread(10);
  const large = spread(400);
  assert.ok(large > small * 3, `a bigger group gets a bigger disc (${small} -> ${large})`);
  assert.ok(large <= Math.sqrt(400 / 0.75) * 10 + 1e-9, `and no node escapes it (${large})`);
  // The DENSITY is load-bearing, not decoration: at 0.75 the disc holding 4000 members of radius 10 has
  // a radius of 730, where a density of 1 would give 632. With enough members the furthest one lands
  // close to the bound, so the two are distinguishable.
  const crowded = spread(4000);
  const atThreeQuarters = Math.sqrt(4000 / 0.75) * 10;
  const atFullDensity = Math.sqrt(4000) * 10;
  assert.ok(Math.abs(crowded - atThreeQuarters) < atThreeQuarters * 0.02,
    `the disc is sized for a density of 0.75 (${crowded} vs ${atThreeQuarters})`);
  assert.ok(crowded > atFullDensity * 1.1,
    `and is measurably larger than a fully packed one would be (${atFullDensity})`);
}
{
  // `minGroupSizes` decides whether the caller's `scale` applies: a group below the threshold gets the
  // DERIVED radius instead. So a small group is packed tightly rather than sprayed across the full scale.
  const run = (minGroupSizes) => {
    const points = { 0: { x: 0, y: 0 }, 1: { x: 0, y: 0 } };
    new RandomScatter(createSeededGenerator(5), {
      ...RANDOM_SCATTER_DEFAULTS, scale: 10000, minGroupSizes,
    }).run({
      [LayoutProperty.position2d]: makePositions(points),
      [LayoutProperty.group]: makeGroups({ 0: [0, 1] }),
      [LayoutProperty.radius]: makeMap({ 0: 1, 1: 1 }),
    });
    return Math.max(Math.hypot(points[0].x, points[0].y), Math.hypot(points[1].x, points[1].y));
  };
  assert.ok(run(2) > 100, 'a group at the threshold uses the supplied scale');
  assert.ok(run(3) < 100, 'and one below it falls back to the derived radius');
}

// --- adaptive mode: nudge in place, and skip what is already placed -------------------------------
{
  // Adaptive placement moves each node RELATIVE to where it already is, by a fraction of its own radius
  // -- the existing arrangement is the thing being preserved.
  const points = { 0: { x: 1000, y: 2000 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, adaptive: true }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0] }),
    [LayoutProperty.radius]: makeMap({ 0: 100 }),
  });
  const moved = Math.hypot(points[0].x - 1000, points[0].y - 2000);
  assert.ok(moved > 0, 'it did move');
  assert.ok(moved <= 50 + 1e-9, `by at most half its radius (${moved}), not across the whole disc`);
  // The reach is a fraction OF THE NODE'S OWN RADIUS, so a bigger node is nudged further. A fixed reach
  // would satisfy the bound above while ignoring the radius entirely.
  const big = { 0: { x: 0, y: 0 } };
  const smallNode = { 0: { x: 0, y: 0 } };
  const runAdaptive = (points_, radius) => {
    new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, adaptive: true }).run({
      [LayoutProperty.position2d]: makePositions(points_),
      [LayoutProperty.group]: makeGroups({ 0: [0] }),
      [LayoutProperty.radius]: makeMap({ 0: radius }),
    });
    return Math.hypot(points_[0].x, points_[0].y);
  };
  const bigMove = runAdaptive(big, 100);
  const smallMove = runAdaptive(smallNode, 1);
  assert.ok(Math.abs(bigMove - smallMove * 100) < 1e-9,
    `the nudge scales exactly with the radius (${bigMove} vs ${smallMove})`);
  assert.ok(bigMove > 10, `and is a real distance for a large node (${bigMove})`);
}
{
  // A node already assigned to an adaptive group is skipped entirely: it was placed by the previous
  // layout and must stay put.
  const points = { 0: { x: 10, y: 20 }, 1: { x: 30, y: 40 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, adaptive: true }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0, 1] }),
    [LayoutProperty.radius]: makeMap({ 0: 100, 1: 100 }),
    [LayoutProperty.vAdaptive]: makeMap({ 0: 'group-a', 1: -1 }, -1),
  });
  assert.deepStrictEqual(points[0], { x: 10, y: 20 }, 'already placed, so untouched');
  assert.notDeepStrictEqual(points[1], { x: 30, y: 40 },
    'while a node at the empty value is free to move');
}
{
  // Adaptive mode still respects a pinned node.
  const points = { 0: { x: 7, y: 8 } };
  new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS, adaptive: true }).run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0] }),
    [LayoutProperty.radius]: makeMap({ 0: 100 }),
    [LayoutProperty.speed]: makeMap({ 0: 0 }),
  });
  assert.deepStrictEqual(points[0], { x: 7, y: 8 });
}

// --- consistentSeeds ------------------------------------------------------------------------------
{
  // The point of the feature: a group's generator state is recorded on the first run and replayed on the
  // next, so an unchanged group scatters identically even though the generator has advanced.
  const build = () => {
    const points = { 0: { x: 0, y: 0 }, 1: { x: 0, y: 0 } };
    return {
      points,
      properties: {
        [LayoutProperty.position2d]: makePositions(points),
        [LayoutProperty.group]: makeGroups({ 0: [0], 1: [1] }),
        [LayoutProperty.radius]: makeMap({ 0: 1, 1: 1 }),
      },
    };
  };
  const scatter = new RandomScatter(createSeededGenerator(9), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true, scale: 100,
  });
  const first = build();
  scatter.run(first.properties);
  const firstPositions = JSON.stringify(first.points);

  const second = build();
  scatter.run(second.properties);
  assert.strictEqual(JSON.stringify(second.points), firstPositions,
    'the second run reproduces the first, group by group');
  assert.strictEqual(scatter.state().size, 2, 'one recorded seed per group');
}
{
  // Without the flag, a second run differs -- the generator simply carries on.
  const build = () => {
    const points = { 0: { x: 0, y: 0 } };
    return {
      points,
      properties: {
        [LayoutProperty.position2d]: makePositions(points),
        [LayoutProperty.group]: makeGroups({ 0: [0] }),
        [LayoutProperty.radius]: makeMap({ 0: 1 }),
      },
    };
  };
  const scatter = new RandomScatter(createSeededGenerator(9), {
    ...RANDOM_SCATTER_DEFAULTS, scale: 100,
  });
  const first = build();
  scatter.run(first.properties);
  const second = build();
  scatter.run(second.properties);
  assert.notStrictEqual(JSON.stringify(second.points), JSON.stringify(first.points));
  assert.strictEqual(scatter.state().size, 0, 'and nothing is recorded');
}
{
  // A group below `minGroupSizes` is NOT given a recorded seed: consistency is bought per group, and it
  // is not worth buying for a group of one.
  const points = { 0: { x: 0, y: 0 }, 1: { x: 0, y: 0 }, 2: { x: 0, y: 0 } };
  const scatter = new RandomScatter(createSeededGenerator(9), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true, minGroupSizes: 2, scale: 100,
  });
  scatter.run({
    [LayoutProperty.position2d]: makePositions(points),
    [LayoutProperty.group]: makeGroups({ 0: [0, 1], 1: [2] }),
    [LayoutProperty.radius]: makeMap({ 0: 1, 1: 1, 2: 1 }),
  });
  assert.deepStrictEqual([...scatter.state().keys()], [0], 'only the group of two is recorded');
}
{
  // `initialize` adopts seeds from a previous run, keyed by ADAPTIVE-GROUP IDENTITY rather than group
  // index -- so they survive renumbering, which is the case that matters when groups come and go.
  const previousSeeds = new Map([['identity-x', 4242]]);
  const scatter = new RandomScatter(createSeededGenerator(1), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true,
  });
  scatter.initialize({
    [LayoutProperty.group]: makeGroups({ 7: [0, 1] }),
    [LayoutProperty.vAdaptive]: makeMap({ 7: 'identity-x' }),
  }, previousSeeds);
  assert.strictEqual(scatter.state().get(7), 4242,
    'the seed is adopted under the NEW group index, from the old identity');
}
{
  // Three separate reasons to adopt nothing, each pinned: the flag off, no previous seeds, or no
  // adaptive identities to key them by.
  const properties = {
    [LayoutProperty.group]: makeGroups({ 7: [0, 1] }),
    [LayoutProperty.vAdaptive]: makeMap({ 7: 'identity-x' }),
  };
  const seeds = new Map([['identity-x', 1]]);

  const flagOff = new RandomScatter(createSeededGenerator(1), { ...RANDOM_SCATTER_DEFAULTS });
  flagOff.initialize(properties, seeds);
  assert.strictEqual(flagOff.state().size, 0, 'consistentSeeds off');

  const noPrevious = new RandomScatter(createSeededGenerator(1), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true,
  });
  noPrevious.initialize(properties, undefined);
  assert.strictEqual(noPrevious.state().size, 0, 'nothing to adopt');

  const noAdaptive = new RandomScatter(createSeededGenerator(1), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true,
  });
  noAdaptive.initialize({ [LayoutProperty.group]: makeGroups({ 7: [0, 1] }) }, seeds);
  assert.strictEqual(noAdaptive.state().size, 0, 'no identities to key by');
}
{
  // An adopted seed is only kept for a group still big enough to deserve one.
  const scatter = new RandomScatter(createSeededGenerator(1), {
    ...RANDOM_SCATTER_DEFAULTS, consistentSeeds: true, minGroupSizes: 5,
  });
  scatter.initialize({
    [LayoutProperty.group]: makeGroups({ 7: [0, 1] }),
    [LayoutProperty.vAdaptive]: makeMap({ 7: 'identity-x' }),
  }, new Map([['identity-x', 4242]]));
  assert.strictEqual(scatter.state().size, 0, 'the group shrank below the threshold');
}

// --- findAdaptiveGroups ---------------------------------------------------------------------------
/** `parts` plus `labels`: a grouping and the label<->node mapping either side of a layout. */
const makeSnapshot = (groupsToNodes, labelByNode) => ({
  parts: {
    ...makeGroups(groupsToNodes),
    get: node => Number(Object.keys(groupsToNodes)
      .find(group => groupsToNodes[group].includes(node))),
  },
  labels: {
    get: node => labelByNode[node],
    getUniqueInverse: label => Object.keys(labelByNode)
      .map(Number)
      .find(node => labelByNode[node] === label),
  },
});
{
  // A group whose members all came from ONE previous part is stable, and reports nothing.
  const previous = makeSnapshot({ 0: [0, 1] }, { 0: 'a', 1: 'b' });
  const current = makeSnapshot({ 0: [0, 1] }, { 0: 'a', 1: 'b' });
  assert.deepStrictEqual(findAdaptiveGroups(previous, current), [],
    'nothing merged, so nothing needs re-laying out');
}
{
  // A group whose members trace back to DIFFERENT parts has merged something, so all of its labels are
  // collected -- the whole group is disturbed, not just the newcomers.
  const previous = makeSnapshot({ 0: [0], 1: [1] }, { 0: 'a', 1: 'b' });
  const current = makeSnapshot({ 0: [0, 1] }, { 0: 'a', 1: 'b' });
  assert.deepStrictEqual(findAdaptiveGroups(previous, current).sort(), ['a', 'b']);
}
{
  // Members the previous layout never saw are SKIPPED rather than counted as a disagreement: a brand new
  // node joining a group does not by itself make the group unstable.
  const previous = makeSnapshot({ 0: [0] }, { 0: 'a' });
  const current = makeSnapshot({ 0: [0, 1] }, { 0: 'a', 1: 'brand-new' });
  assert.deepStrictEqual(findAdaptiveGroups(previous, current), [],
    'an unknown label contributes no opinion');
}
{
  // Only the unstable groups are reported, and the result is FLAT -- labels, not groups of labels.
  const previous = makeSnapshot({ 0: [0], 1: [1], 2: [2, 3] }, { 0: 'a', 1: 'b', 2: 'c', 3: 'd' });
  const current = makeSnapshot({ 0: [0, 1], 1: [2, 3] }, { 0: 'a', 1: 'b', 2: 'c', 3: 'd' });
  const unstable = findAdaptiveGroups(previous, current);
  assert.deepStrictEqual(unstable.sort(), ['a', 'b'], 'the merged group only');
  assert.ok(unstable.every(label => typeof label === 'string'), 'flattened, not nested');
}
{
  // A group SPLIT is not a merge: each half traces back to one part, so neither is reported. That
  // asymmetry is the whole point -- an expand adds, so only merges disturb an existing arrangement.
  const previous = makeSnapshot({ 0: [0, 1] }, { 0: 'a', 1: 'b' });
  const current = makeSnapshot({ 0: [0], 1: [1] }, { 0: 'a', 1: 'b' });
  assert.deepStrictEqual(findAdaptiveGroups(previous, current), []);
}
{
  // An unstable group's labels are collected ONCE, however many members disagree. Without the `break`
  // the collection runs per disagreeing member, so a three-way merge would report each label three
  // times -- and a caller marking those as touched would do the work repeatedly.
  const previous = makeSnapshot({ 0: [0], 1: [1], 2: [2] }, { 0: 'a', 1: 'b', 2: 'c' });
  const current = makeSnapshot({ 0: [0, 1, 2] }, { 0: 'a', 1: 'b', 2: 'c' });
  const unstable = findAdaptiveGroups(previous, current);
  assert.deepStrictEqual(unstable.sort(), ['a', 'b', 'c'], 'each label exactly once');
  assert.strictEqual(unstable.length, 3, 'no duplicates from continuing the scan');
}
{
  assert.deepStrictEqual(findAdaptiveGroups(makeSnapshot({}, {}), makeSnapshot({}, {})), []);
}

// --- namespaces -----------------------------------------------------------------------------------
{
  assert.strictEqual(Object.getPrototypeOf(adaptiveExpand), null);
  assert.strictEqual(adaptiveExpand.findAdaptiveGroups, findAdaptiveGroups);
  assert.strictEqual(Object.getPrototypeOf(layoutSupport), null);
  assert.strictEqual(layoutSupport.adaptiveExpand, adaptiveExpand);
  assert.strictEqual(layoutSupport.ProgressCounter, ProgressCounter);
}

console.log('MODULE: all assertions passed');
