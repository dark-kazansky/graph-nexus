/**
 * Persisted suite for `src/treeLayout.js` (3 importers, 275 lines).
 *
 * Hierarchical tree layout. The two axes are computed independently, which is what keeps it simple: x comes from
 * one recursive walk giving each subtree a slot proportional to its descendant count, y from a separate pass over
 * *levels* whose heights depend on the node sizes they contain.
 *
 * The module is pure arithmetic over plain objects, so every expectation here is a closed form written out in the
 * assertion rather than a recorded constant. Two derived quantities recur:
 *
 *     pitch  = 2 * radius + 24 + gap          (CELL_MARGIN is 24)
 *     height = 2 * (max(radius, average) + 12) + yOffset      (LEVEL_PADDING is 12)
 *
 * Four behaviours are load-bearing and none is obvious from a glance:
 *
 *  1. **`assignTreeY` advances y by the PREVIOUS level's height**, so level 0 always sits at y = 0.
 *  2. **The fan-out widening pushes the NEXT level down, not its own.** `height` is raised inside the node loop,
 *     after every node on that level already has its y — so it reaches `previousHeight` and therefore the level
 *     below. Asserting only "the tree got taller" would miss which level moved.
 *  3. **A childless node still occupies a full cell**, via `if (span === 0) span = 1`. Without it a leaf would
 *     claim zero width and its siblings would overlap it.
 *  4. **`right` and `left` are mirror images, not rotations.** Both transpose; only `left` negates. A reader
 *     expecting a rotation pair would get one of them wrong.
 *
 * Run: node core-tree-layout.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  levelCount, xExtent, neighboursAtLevel, levelMetrics, assignTreeX, assignTreeY, orientationTransform,
  assignTreePositions,
} from '../src/layout-core/treeLayout.js';

/** The module's own constants, restated so a change to either fails here. */
const CELL_MARGIN = 24;
const LEVEL_PADDING = 12;
const MAX_FAN_ANGLE = Math.PI * (2 / 3);

const pitchFor = (radius, gap) => 2 * radius + CELL_MARGIN + gap;
const heightFor = (radius, average, yOffset) =>
  2 * ((radius < average ? average : radius) + LEVEL_PADDING) + yOffset;
/** A uniform metrics array, so a fixture only states what it cares about. */
const metricsFor = (count, overrides = {}) =>
  Array.from({ length: count }, (_, level) => ({
    max: 10, average: 10, sum: 10, yOffset: 0, ...(overrides[level] ?? {}),
  }));
const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);

// --- `levelCount` ----------------------------------------------------------------------------------
{
  // The longest level list across all components, which is what makes the metrics array long enough for every
  // component -- a per-component count would leave short components reading past the end.
  assert.strictEqual(levelCount({}), 0, 'no components');
  assert.strictEqual(levelCount({ a: [{}, {}, {}] }), 3);
  assert.strictEqual(levelCount({ a: [{}, {}], b: [{}, {}, {}, {}] }), 4, 'the maximum, not the sum');
  assert.strictEqual(levelCount({ a: [{}, {}, {}, {}], b: [{}] }), 4, 'whichever component is longer');
  assert.strictEqual(levelCount({ a: [] }), 0, 'a component with no levels');
  // `forEachValue` handles arrays and tolerates null, so both forms work.
  assert.strictEqual(levelCount([[{}, {}], [{}]]), 2, 'an array of components');
  assert.strictEqual(levelCount(null), 0, 'and a missing collection does not throw');
  assert.strictEqual(levelCount(undefined), 0);
}

// --- `xExtent` -------------------------------------------------------------------------------------
{
  assert.strictEqual(xExtent([{ x: 1 }, { x: 9 }]), 8, 'max minus min');
  assert.strictEqual(xExtent([{ x: 9 }, { x: -1 }, { x: 3 }]), 10, 'order does not matter');
  assert.strictEqual(xExtent([{ x: -10 }, { x: -2 }]), 8, 'negatives too');
  assert.strictEqual(xExtent([{ x: 5 }]), 0, 'a single node spans nothing');
  assert.strictEqual(xExtent([{ x: 5 }, { x: 5 }]), 0, 'nor do coincident nodes');
  // QUIRK: an empty list gives -Infinity, since the seeds are Infinity and -Infinity and the difference is
  // taken unconditionally. Harmless -- the one caller guards on `children.length > 1` -- but pinned so it is
  // not mistaken for 0.
  assert.strictEqual(xExtent([]), -Infinity, 'empty is -Infinity, NOT 0');
}

// --- `neighboursAtLevel` ---------------------------------------------------------------------------
{
  const levelEdges = {
    0: { edges: [{ id1: 'a', id2: 'b' }] },
    1: { edges: [{ id1: 'a', id2: 'b' }, { id1: 'c', id2: 'a' }, { id1: 'd', id2: 'e' }] },
    2: {},
    3: { edges: [] },
  };
  // Level 0 is excluded outright: it is the root level, whose nodes have no parents.
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', 0), [], 'level 0 is never consulted');
  // Both endpoints match, so an edge is found from either end.
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', 1), ['b', 'c'], 'matched as id1 and as id2');
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'b', 1), ['a']);
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'd', 1), ['e']);
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'unknown', 1), [], 'an absent id has no neighbours');
  // Missing entry, missing `edges`, and an empty `edges` all yield an empty list rather than throwing.
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', 2), [], 'entry with no edges array');
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', 3), [], 'empty edges array');
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', 9), [], 'no entry at all');
  assert.deepStrictEqual(neighboursAtLevel(levelEdges, 'a', -1), [], 'a negative level is below the guard');
  assert.deepStrictEqual(neighboursAtLevel({}, 'a', 1), [], 'an empty map');
}
{
  // The branch is `if (id1 === id) ... else if (id2 === id) ...`, so a self-loop contributes ONE neighbour
  // rather than two. Pinned because a pair of independent `if`s would push twice.
  assert.deepStrictEqual(
    neighboursAtLevel({ 1: { edges: [{ id1: 'a', id2: 'a' }] } }, 'a', 1), ['a'],
    'a self-loop is counted once',
  );
  // A repeated edge does contribute twice -- there is no de-duplication.
  assert.deepStrictEqual(
    neighboursAtLevel({ 1: { edges: [{ id1: 'a', id2: 'b' }, { id1: 'a', id2: 'b' }] } }, 'a', 1), ['b', 'b'],
    'duplicates are not collapsed',
  );
}

// --- `levelMetrics` --------------------------------------------------------------------------------
{
  // Per level: the largest radius, the mean radius, the total, and a vertical correction.
  const nodesById = { n1: { r: 10 }, n2: { r: 20 }, n3: { r: 5 }, n4: { r: 5 }, n5: { r: 30 } };
  const componentLevels = {
    c1: [{ vertices: ['n1', 'n2'] }, { vertices: ['n3', 'n4'] }, { vertices: ['n5'] }],
  };
  assert.deepStrictEqual(levelMetrics(componentLevels, nodesById), [
    { max: 20, average: 15, sum: 30, yOffset: 0 },
    { max: 5, average: 5, sum: 10, yOffset: 10 },
    { max: 30, average: 30, sum: 30, yOffset: 0 },
  ]);
  // Reading the yOffset rule off that: level 1's largest node (5) is smaller than level 0's reach (20 + 0), so
  // half that reach is added -- otherwise a level of small nodes would ride up into the large ones above it.
  // Level 2's largest (30) exceeds level 1's reach (5 + 10), so it needs no correction.
}
{
  // The offset compounds through `previous.max + previous.yOffset`, so a run of shrinking levels keeps being
  // pushed down rather than the correction being forgotten after one level.
  const nodesById = { big: { r: 100 }, small: { r: 1 } };
  const componentLevels = {
    c1: [{ vertices: ['big'] }, { vertices: ['small'] }, { vertices: ['small'] }, { vertices: ['small'] }],
  };
  const metrics = levelMetrics(componentLevels, nodesById);
  assert.strictEqual(metrics[0].yOffset, 0, 'the first level needs no correction');
  assert.strictEqual(metrics[1].yOffset, 50, 'half of 100 + 0');
  assert.strictEqual(metrics[2].yOffset, 25.5, 'half of 1 + 50 -- the previous OFFSET is included');
  assert.strictEqual(metrics[3].yOffset, 13.25, 'half of 1 + 25.5');
}
{
  // The correction fires only when this level's largest node is strictly smaller than the previous reach.
  const nodesById = { a: { r: 10 }, b: { r: 10 }, c: { r: 11 } };
  const equal = levelMetrics({ c1: [{ vertices: ['a'] }, { vertices: ['b'] }] }, nodesById);
  assert.strictEqual(equal[1].yOffset, 0, 'equal radii need no correction');
  const larger = levelMetrics({ c1: [{ vertices: ['a'] }, { vertices: ['c'] }] }, nodesById);
  assert.strictEqual(larger[1].yOffset, 0, 'a larger level needs none either');
}
{
  // Every component contributes to the same level, so `sum` and the count span all of them while `max` is the
  // largest anywhere on that level.
  const nodesById = { a: { r: 10 }, b: { r: 30 } };
  const metrics = levelMetrics({ c1: [{ vertices: ['a'] }], c2: [{ vertices: ['b'] }] }, nodesById);
  assert.strictEqual(metrics.length, 1, 'both components have one level');
  assert.deepStrictEqual(metrics[0], { max: 30, average: 20, sum: 40, yOffset: 0 },
    'pooled across components: sum 40 over two nodes');
}
{
  // A component shorter than the longest one simply contributes nothing to the levels it lacks -- the
  // `if (!componentLevelList[level]) return;` guard.
  const nodesById = { a: { r: 10 }, b: { r: 20 } };
  const metrics = levelMetrics({
    short: [{ vertices: ['a'] }],
    long: [{ vertices: ['a'] }, { vertices: ['b'] }],
  }, nodesById);
  assert.strictEqual(metrics.length, 2);
  assert.deepStrictEqual(metrics[0], { max: 10, average: 10, sum: 20, yOffset: 0 }, 'both contributed');
  assert.deepStrictEqual(metrics[1], { max: 20, average: 20, sum: 20, yOffset: 0 }, 'only the long one did');
}
{
  // A level that NO component reaches leaves the count at 0, so `average` is `0 / 0` -- NaN. That value flows
  // into `assignTreeY`, where `radius < NaN` is false and the radius wins, so it degrades to the floor rather
  // than corrupting the layout. Both halves are pinned, here and in the y section.
  const metrics = levelMetrics({ c1: [{ vertices: ['a'] }, null] }, { a: { r: 10 } });
  assert.strictEqual(metrics.length, 2);
  assert.strictEqual(metrics[1].max, 0);
  assert.strictEqual(metrics[1].sum, 0);
  assert.ok(Number.isNaN(metrics[1].average), 'an unreached level averages NaN, not 0');
  assert.strictEqual(metrics[1].yOffset, 5, 'and still gets a correction, from 10 + 0 halved');
}

// --- `assignTreeX` ---------------------------------------------------------------------------------
{
  // Two leaves under a root: each takes one cell, and they sit half a pitch either side of the centre.
  const nodesById = {
    r: { children: ['c1', 'c2'], subChildrenCount: 2 },
    c1: { subChildrenCount: 0 },
    c2: { subChildrenCount: 0 },
  };
  assignTreeX(nodesById.r, nodesById, 0, false, 10, 0);
  const pitch = pitchFor(10, 0);
  assert.strictEqual(pitch, 44);
  assert.strictEqual(nodesById.r.x, 0, 'the root sits where it was told');
  assert.strictEqual(nodesById.c1.x, -pitch / 2);
  assert.strictEqual(nodesById.c2.x, pitch / 2);
  assert.strictEqual(nodesById.c2.x - nodesById.c1.x, pitch, 'siblings are exactly one pitch apart');
}
{
  // `gap` widens the pitch, and nothing else -- the separation tracks it linearly.
  for (const gap of [0, 10, 100]) {
    const nodesById = {
      r: { children: ['a', 'b'], subChildrenCount: 2 },
      a: { subChildrenCount: 0 },
      b: { subChildrenCount: 0 },
    };
    assignTreeX(nodesById.r, nodesById, 0, false, 10, gap);
    assert.strictEqual(nodesById.b.x - nodesById.a.x, pitchFor(10, gap), `gap ${gap}`);
  }
  // As does `radius`.
  for (const radius of [1, 10, 50]) {
    const nodesById = {
      r: { children: ['a', 'b'], subChildrenCount: 2 },
      a: { subChildrenCount: 0 },
      b: { subChildrenCount: 0 },
    };
    assignTreeX(nodesById.r, nodesById, 0, false, radius, 0);
    assert.strictEqual(nodesById.b.x - nodesById.a.x, pitchFor(radius, 0), `radius ${radius}`);
  }
}
{
  // A subtree's slot is proportional to its descendant count, so a bushy child claims more room than a leaf and
  // the two never overlap. Every position here follows from the pitch, written out rather than recorded.
  const nodesById = {
    r: { children: ['c1', 'c2'], subChildrenCount: 4 },
    c1: { children: ['g1', 'g2', 'g3'], subChildrenCount: 3 },
    c2: { subChildrenCount: 0 },
    g1: { subChildrenCount: 0 },
    g2: { subChildrenCount: 0 },
    g3: { subChildrenCount: 0 },
  };
  assignTreeX(nodesById.r, nodesById, 0, false, 10, 0);
  const pitch = pitchFor(10, 0);
  // The root spans 4 cells, so its left edge is 2 pitches left of centre.
  const left = -4 * (pitch / 2);
  // c1 takes the first three cells, centred at left + 1.5 pitches.
  assert.strictEqual(nodesById.c1.x, left + 1.5 * pitch);
  // c2 takes the fourth, centred at left + 3.5 pitches.
  assert.strictEqual(nodesById.c2.x, left + 3.5 * pitch);
  // c1's own children divide c1's three cells.
  assert.strictEqual(nodesById.g1.x, left + 0.5 * pitch);
  assert.strictEqual(nodesById.g2.x, left + 1.5 * pitch);
  assert.strictEqual(nodesById.g3.x, left + 2.5 * pitch);
  // No sibling overlaps: every gap is at least one pitch.
  assert.ok(nodesById.c2.x - nodesById.g3.x >= pitch, 'the bushy subtree does not run into its sibling');
}
{
  // A childless node counts as ONE cell, not zero -- `if (span === 0) span = 1`. Without it the leaf would take
  // no width and the following sibling would be placed on top of it.
  const nodesById = {
    r: { children: ['leaf', 'other'], subChildrenCount: 2 },
    leaf: { subChildrenCount: 0 },
    other: { subChildrenCount: 0 },
  };
  assignTreeX(nodesById.r, nodesById, 0, false, 10, 0);
  assert.notStrictEqual(nodesById.leaf.x, nodesById.other.x, 'the two leaves are not coincident');
  assert.strictEqual(nodesById.other.x - nodesById.leaf.x, pitchFor(10, 0), 'each got a full cell');
}
{
  // `skipSelf` leaves this node's own x alone while still positioning its children about `centreX` -- which is
  // what lets the caller own the root's position.
  const nodesById = {
    r: { children: ['c1', 'c2'], subChildrenCount: 2 },
    c1: { subChildrenCount: 0 },
    c2: { subChildrenCount: 0 },
  };
  assignTreeX(nodesById.r, nodesById, 100, true, 10, 0);
  assert.strictEqual(nodesById.r.x, undefined, 'the root was not written');
  const pitch = pitchFor(10, 0);
  assert.strictEqual(nodesById.c1.x, 100 - pitch / 2, 'but the children are still centred on 100');
  assert.strictEqual(nodesById.c2.x, 100 + pitch / 2);
  // And `skipSelf` applies only to the root: the children were written.
  assert.notStrictEqual(nodesById.c1.x, undefined);
}
{
  // A leaf root returns after writing its own x, since `children` is absent.
  const nodesById = { r: { subChildrenCount: 0 } };
  assignTreeX(nodesById.r, nodesById, 7, false, 10, 0);
  assert.strictEqual(nodesById.r.x, 7);
  // An empty children array is also safe.
  const empty = { r: { children: [], subChildrenCount: 0 } };
  assignTreeX(empty.r, empty, 7, false, 10, 0);
  assert.strictEqual(empty.r.x, 7);
}
{
  // Recursion reaches arbitrary depth, and a single chain stays vertically aligned -- each only child is centred
  // in its parent's whole span, so x never drifts.
  const nodesById = {
    a: { children: ['b'], subChildrenCount: 3 },
    b: { children: ['c'], subChildrenCount: 2 },
    c: { children: ['d'], subChildrenCount: 1 },
    d: { subChildrenCount: 0 },
  };
  assignTreeX(nodesById.a, nodesById, 0, false, 10, 0);
  const pitch = pitchFor(10, 0);
  assert.strictEqual(nodesById.a.x, 0);
  // b occupies 2 of a's 3 cells, so it is centred left of a.
  assert.strictEqual(nodesById.b.x, -3 * (pitch / 2) + pitch);
  assert.ok(Number.isFinite(nodesById.d.x), 'the deepest node was reached');
}

// --- `assignTreeY` ---------------------------------------------------------------------------------
{
  // y advances by the PREVIOUS level's height, so level 0 sits at 0 -- a common off-by-one would put it at one
  // height already.
  const nodesById = { a: {}, b: {}, c: {} };
  const componentLevels = { c1: [{ vertices: ['a'] }, { vertices: ['b'] }, { vertices: ['c'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(3), true, 10);
  const height = heightFor(10, 10, 0);
  assert.strictEqual(height, 44);
  assert.deepStrictEqual([nodesById.a.y, nodesById.b.y, nodesById.c.y], [0, height, 2 * height]);
}
{
  // The height floor is `max(radius, average)`: the average stops one outsized node inflating the level, and the
  // radius stops a level of tiny nodes collapsing. Both sides of the comparison are exercised.
  for (const [radius, average] of [[10, 10], [10, 50], [50, 10], [10, 0]]) {
    const nodesById = { a: {}, b: {} };
    const componentLevels = { c1: [{ vertices: ['a'] }, { vertices: ['b'] }] };
    const metrics = metricsFor(2, { 0: { average }, 1: { average } });
    assignTreeY('c1', componentLevels, nodesById, metrics, true, radius);
    assert.strictEqual(nodesById.b.y, heightFor(radius, average, 0), `radius ${radius}, average ${average}`);
  }
}
{
  // `yOffset` is added to the level's own height, so it displaces every level below it.
  for (const yOffset of [0, 10, 100]) {
    const nodesById = { a: {}, b: {} };
    const componentLevels = { c1: [{ vertices: ['a'] }, { vertices: ['b'] }] };
    assignTreeY('c1', componentLevels, nodesById, metricsFor(2, { 0: { yOffset } }), true, 10);
    assert.strictEqual(nodesById.a.y, 0, 'the offset does not move the level it belongs to');
    assert.strictEqual(nodesById.b.y, heightFor(10, 10, yOffset), 'it moves the one below');
  }
}
{
  // A NaN average -- from a level no component reaches -- degrades to the radius floor, because `radius < NaN`
  // is false. So the layout stays finite rather than propagating NaN into every y below.
  const nodesById = { a: {}, b: {} };
  const componentLevels = { c1: [{ vertices: ['a'] }, { vertices: ['b'] }] };
  const metrics = metricsFor(2, { 0: { average: NaN }, 1: { average: NaN } });
  assignTreeY('c1', componentLevels, nodesById, metrics, true, 10);
  assert.strictEqual(nodesById.b.y, heightFor(10, 0, 0), 'the radius won, giving 44');
  assert.ok(Number.isFinite(nodesById.b.y));
}
{
  // The fan-out widening: a parent whose children spread `w` needs `w / (2 * tan(angle / 2))` of vertical room,
  // so edges never splay beyond MAX_FAN_ANGLE. Crucially it raises `height` AFTER every node on this level has
  // its y, so it pushes the level BELOW down and leaves its own level where it was.
  const build = () => ({ p: { children: ['x', 'y'] }, x: { x: -500 }, y: { x: 500 }, q: {} });
  const componentLevels = { c1: [{ vertices: ['p'] }, { vertices: ['q'] }] };
  const needed = 1000 / (2 * Math.tan(MAX_FAN_ANGLE / 2));

  const widened = build();
  assignTreeY('c1', componentLevels, widened, metricsFor(2), false, 10);
  const plain = build();
  assignTreeY('c1', componentLevels, plain, metricsFor(2), true, 10);

  assert.strictEqual(plain.q.y, heightFor(10, 10, 0), 'without widening, the ordinary height');
  close(widened.q.y, needed, 'with widening, the fan-out distance', 1e-9);
  assert.ok(widened.q.y > plain.q.y, 'so the level below moved down');
  assert.strictEqual(widened.p.y, plain.p.y, 'while the parent level did NOT move');
  assert.strictEqual(widened.p.y, 0);
}
{
  // The widening takes the LARGER of the ordinary height and the fan-out need, so a narrow spread changes
  // nothing -- it is a floor, not a replacement.
  const nodesById = { p: { children: ['x', 'y'] }, x: { x: -1 }, y: { x: 1 }, q: {} };
  const componentLevels = { c1: [{ vertices: ['p'] }, { vertices: ['q'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(2), false, 10);
  assert.strictEqual(nodesById.q.y, heightFor(10, 10, 0), 'a 2-unit spread needs less than the level height');
}
{
  // Widening requires MORE than one child: a single child cannot splay, and `xExtent` of one node is 0 anyway,
  // but the guard is on `children.length > 1` and is what keeps `xExtent([])` from being consulted.
  for (const [children, widens] of [[null, false], [undefined, false], [[], false], [['x'], false], [['x', 'y'], true]]) {
    const nodesById = { p: { children }, x: { x: -500 }, y: { x: 500 }, q: {} };
    const componentLevels = { c1: [{ vertices: ['p'] }, { vertices: ['q'] }] };
    assignTreeY('c1', componentLevels, nodesById, metricsFor(2), false, 10);
    const ordinary = heightFor(10, 10, 0);
    if (widens) assert.ok(nodesById.q.y > ordinary, `${JSON.stringify(children)} widens`);
    else assert.strictEqual(nodesById.q.y, ordinary, `${JSON.stringify(children)} does not widen`);
  }
}
{
  // The widest parent on a level governs it, and the widening survives more than one parent -- the `Math.max`
  // accumulates across the node loop rather than the last parent winning.
  const nodesById = {
    wide: { children: ['a', 'b'] }, narrow: { children: ['c', 'd'] },
    a: { x: -500 }, b: { x: 500 }, c: { x: -1 }, d: { x: 1 }, q: {},
  };
  // The narrow parent comes LAST, so a "last one wins" implementation would lose the widening.
  const componentLevels = { c1: [{ vertices: ['wide', 'narrow'] }, { vertices: ['q'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(2), false, 10);
  close(nodesById.q.y, 1000 / (2 * Math.tan(MAX_FAN_ANGLE / 2)), 'the wide parent still governs', 1e-9);
}
{
  // `skipFanOut` suppresses the widening entirely, and is checked per node -- so it also means the children
  // arrays are never read, which is what lets the y pass run before x is assigned.
  const nodesById = { p: { children: ['x', 'y'] }, x: {}, y: {}, q: {} };   // no x on the children at all
  const componentLevels = { c1: [{ vertices: ['p'] }, { vertices: ['q'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(2), true, 10);
  assert.strictEqual(nodesById.q.y, heightFor(10, 10, 0), 'unassigned x did not matter');
}
{
  // Only the named component is walked, so a sibling component is untouched.
  const nodesById = { a: {}, b: {} };
  const componentLevels = { c1: [{ vertices: ['a'] }], c2: [{ vertices: ['b'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(1), true, 10);
  assert.strictEqual(nodesById.a.y, 0);
  assert.strictEqual(nodesById.b.y, undefined, 'the other component was not touched');
}
{
  // Every node on a level shares its y.
  const nodesById = { a: {}, b: {}, c: {}, d: {} };
  const componentLevels = { c1: [{ vertices: ['a', 'b'] }, { vertices: ['c', 'd'] }] };
  assignTreeY('c1', componentLevels, nodesById, metricsFor(2), true, 10);
  assert.strictEqual(nodesById.a.y, nodesById.b.y);
  assert.strictEqual(nodesById.c.y, nodesById.d.y);
  assert.strictEqual(nodesById.c.y, heightFor(10, 10, 0));
  // An empty level still advances y, so a gap in the tree leaves a gap in the layout.
  const gapped = { a: {}, c: {} };
  const gappedLevels = { c1: [{ vertices: ['a'] }, { vertices: [] }, { vertices: ['c'] }] };
  assignTreeY('c1', gappedLevels, gapped, metricsFor(3), true, 10);
  assert.strictEqual(gapped.c.y, 2 * heightFor(10, 10, 0), 'the empty level still occupied its height');
}

// --- `orientationTransform` ------------------------------------------------------------------------
{
  // The layout is always computed growing downwards; the direction is applied afterwards as a transform.
  const applied = direction => {
    const node = { x: 3, y: 7 };
    orientationTransform(direction)(node);
    return [node.x, node.y];
  };
  assert.deepStrictEqual(applied('down'), [3, 7], 'down is the identity');
  assert.deepStrictEqual(applied('up'), [3, -7], 'up negates y only');
  assert.deepStrictEqual(applied('right'), [7, 3], 'right transposes');
  assert.deepStrictEqual(applied('left'), [-7, 3], 'left transposes AND negates the new x');
  // `right` and `left` are mirror images, not a rotation pair: both put the old x into y, and only `left`
  // negates. A rotation would have given [-7, 3] and [7, -3].
  assert.strictEqual(applied('right')[1], applied('left')[1], 'both transpose x into y');
  assert.strictEqual(applied('right')[0], -applied('left')[0], 'and differ only in the sign of the new x');
}
{
  // An unrecognised direction falls back to `down` rather than throwing, so a bad option degrades quietly.
  for (const direction of ['sideways', '', undefined, null, 0, 'DOWN', 'Up']) {
    const node = { x: 3, y: 7 };
    orientationTransform(direction)(node);
    assert.deepStrictEqual([node.x, node.y], [3, 7], `${String(direction)} falls back to down`);
  }
  // The transform table is rebuilt on every call, so the returned functions are never reference-equal across
  // calls -- not even for the same direction. A caller cannot therefore identify a transform by identity, nor
  // corrupt another caller's by mutating the table.
  assert.notStrictEqual(orientationTransform('up'), orientationTransform('up'), 'a fresh table each call');
  assert.notStrictEqual(orientationTransform('down'), orientationTransform('nonsense'));
  // The fallback is nonetheless `down` behaviourally, which is what matters -- asserted above by value.
}
{
  // The transforms are involutions or near enough to be checked: applying `up` twice restores the original,
  // and applying `right` twice does too.
  const twice = direction => {
    const node = { x: 3, y: 7 };
    const transform = orientationTransform(direction);
    transform(node);
    transform(node);
    return [node.x, node.y];
  };
  assert.deepStrictEqual(twice('up'), [3, 7], 'up is its own inverse');
  assert.deepStrictEqual(twice('right'), [3, 7], 'and so is right');
  assert.deepStrictEqual(twice('left'), [-3, -7], 'left twice is a half turn, NOT the identity');
}

// --- `assignTreePositions` -------------------------------------------------------------------------
{
  // Both axes for one component. X runs FIRST, because the fan-out widening in the y pass reads x positions --
  // the whole reason the order is fixed.
  const nodesById = {
    r: { children: ['a', 'b'], subChildrenCount: 2 },
    a: { subChildrenCount: 0 },
    b: { subChildrenCount: 0 },
  };
  const componentLevels = { c1: [{ vertices: ['r'] }, { vertices: ['a', 'b'] }] };
  assignTreePositions('c1', componentLevels, metricsFor(2), nodesById.r, nodesById, false, false, 10, 0);
  const pitch = pitchFor(10, 0);
  assert.deepStrictEqual([nodesById.r.x, nodesById.r.y], [0, 0], 'the root at the origin');
  assert.deepStrictEqual([nodesById.a.x, nodesById.a.y], [-pitch / 2, heightFor(10, 10, 0)]);
  assert.deepStrictEqual([nodesById.b.x, nodesById.b.y], [pitch / 2, heightFor(10, 10, 0)]);
}
{
  // The root is always placed at x = 0; a caller wanting otherwise passes `skipRootX`.
  const nodesById = { r: { children: ['a'], subChildrenCount: 1 }, a: { subChildrenCount: 0 } };
  const componentLevels = { c1: [{ vertices: ['r'] }, { vertices: ['a'] }] };
  assignTreePositions('c1', componentLevels, metricsFor(2), nodesById.r, nodesById, true, true, 10, 0);
  assert.strictEqual(nodesById.r.x, undefined, 'skipRootX left the root alone');
  assert.strictEqual(nodesById.a.x, 0, 'while the only child is centred under it');
  assert.strictEqual(nodesById.r.y, 0, 'and y is assigned regardless');
}
{
  // With x assigned first, the fan-out widening in the y pass has real positions to read -- so a wide root
  // pushes its children's level down. Running y first could not do this, which is what makes the order
  // load-bearing rather than incidental.
  const wide = {
    r: { children: ['a', 'b'], subChildrenCount: 20 },
    a: { subChildrenCount: 10 },
    b: { subChildrenCount: 10 },
  };
  const componentLevels = { c1: [{ vertices: ['r'] }, { vertices: ['a', 'b'] }] };
  assignTreePositions('c1', componentLevels, metricsFor(2), wide.r, wide, false, false, 10, 0);
  const spread = Math.abs(wide.b.x - wide.a.x);
  assert.ok(spread > 400, `the children really are far apart (${spread})`);
  close(wide.a.y, spread / (2 * Math.tan(MAX_FAN_ANGLE / 2)),
    'and their level sits at the fan-out distance, computed from the x the first pass assigned', 1e-9);
}

console.log('MODULE: all assertions passed');
