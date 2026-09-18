/**
 * Persisted suite for `src/sequentialStructure.js` (3 importers, 261 lines).
 *
 * The scaffolding around the sequential (hierarchy) layout's two coordinate passes:
 * `buildLevelStructure` turns a flat item/edge collection into the `component → level → {vertices, edges}` index
 * everything else runs on, `measureExtents` records how much room each node needs in the layout's own axes, and
 * `runSequentialCoordinates` picks a horizontal strategy then runs the vertical one.
 *
 * The coordinate passes are used for REAL here, not doubled. Each is its own module with its own suite, and what
 * this one contributes is the *dispatch* and the *shape of the data they consume* — both of which are only
 * meaningful against the real consumers. Doubling them would reduce the dispatch tests to checking a `switch`
 * against itself, and would not show that the structure this module builds is one the passes can actually use.
 *
 * Four things carry the module:
 *
 *  1. **Levels are dense from 0.** Intermediate levels with nothing in them still exist as empty buckets, so the
 *     ordering passes can walk `levels[n]` and `levels[n + 1]` without holes.
 *  2. **An edge is filed under the level of its DEEPER endpoint**, and an upward edge is stored reversed so every
 *     stored edge points downwards. `initialiseLevelAdjacency`'s reset-then-wire order is only safe because of
 *     that, which the suite asserts as an invariant rather than a comment.
 *  3. **The reversed copy is built field by field, so other properties are lost** — a PRESERVED DEVIATION with a
 *     visible consequence: `arrowSize` vanishes, so an upward edge contributes no arrow allowance where an
 *     otherwise identical forward edge does. Pinned by measuring the resulting y.
 *  4. **`level` is tested with `in`, not for a usable value.** A missing `level` is silently dropped, which is the
 *     documented "no-op without a level property" behaviour — but a *present but unusable* one throws.
 *
 * Run: node core-sequential-structure.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  SEQUENTIAL_LAYOUT_NAME, ALIGNED_SPACING, runSequentialCoordinates, buildLevelStructure,
  EXTENT_READERS_BY_DIRECTION, measureExtents, initialiseLevelAdjacency, compactOrderPositions,
} from '../src/layout-core/sequentialStructure.js';
import { defaultDummyBounds } from '../src/layout-core/layoutGeometry.js';

const extent = (before, after) => ({ before, after });
/** An item shaped as the coordinate passes expect. */
const item = (id, level, betweenBefore = 10, betweenAfter = 10) => ({
  id, c: 'C', level, x: 0, y: 0,
  extentsAlongLevel: extent(10, 10),
  extentsBetweenLevels: extent(betweenBefore, betweenAfter),
});
/** A uniform sizer, so measurement never drives the result in the dispatch fixtures. */
const uniformSizes = { box: () => ({ x1: -10, y1: -10, x2: 10, y2: 10 }) };
const positionsOf = (items, ids, axis) => ids.map(id => items[id][axis]);

// --- Constants -------------------------------------------------------------------------------------
{
  // Both are compared by value at call sites, so the literals matter.
  assert.strictEqual(SEQUENTIAL_LAYOUT_NAME, 'sequential');
  assert.strictEqual(ALIGNED_SPACING, 'auto');
}

// --- `buildLevelStructure`: dense levels ----------------------------------------------------------
{
  // Levels run from 0 up to the highest seen, with empty buckets in between -- so a pass stepping from `n` to
  // `n + 1` never finds a hole.
  const structure = buildLevelStructure({ a: { c: 'C', level: 0 }, b: { c: 'C', level: 3 } }, [], {});
  assert.strictEqual(structure.C.length, 4, 'levels 0 to 3 inclusive');
  assert.deepStrictEqual(structure.C, [
    { vertices: ['a'], edges: [] },
    { vertices: [], edges: [] },
    { vertices: [], edges: [] },
    { vertices: ['b'], edges: [] },
  ], 'the two intermediate levels exist but are empty');
  // Every bucket is a distinct object, not one shared blank.
  assert.notStrictEqual(structure.C[1], structure.C[2]);
}
{
  // Components are independent, each with its own dense level array.
  const structure = buildLevelStructure({ a: { c: 'C1', level: 0 }, b: { c: 'C2', level: 2 } }, [], {});
  assert.deepStrictEqual(Object.keys(structure).sort(), ['C1', 'C2']);
  assert.strictEqual(structure.C1.length, 1);
  assert.strictEqual(structure.C2.length, 3, 'sized by its own highest level, not the other component\'s');
}

// --- `buildLevelStructure`: the `level` guard is `in` ---------------------------------------------
{
  // An item with NO `level` is silently dropped. That is the mechanism behind "the hierarchy layout is a no-op
  // without a level property" -- nothing validates that levels were assigned, so an unlevelled graph produces an
  // empty structure and every later pass runs over nothing.
  assert.deepStrictEqual(buildLevelStructure({ a: { c: 'C' }, b: { c: 'C' } }, [], {}), {},
    'an entirely unlevelled graph yields no structure at all');
  const partial = buildLevelStructure({ a: { c: 'C', level: 0 }, b: { c: 'C' } }, [], {});
  assert.deepStrictEqual(partial.C[0].vertices, ['a'], 'and a partly levelled one drops the rest');
}
{
  // But the guard is `'level' in item`, NOT a check that the value is usable. So a PRESENT but unusable level is
  // not dropped -- it reaches the dense-fill loop and throws, because `for (at = 0; at <= level; at++)` either
  // never runs or runs to the wrong place, leaving `levels[level]` undefined.
  //
  // Pinned as the boundary between "silently ignored" and "crashes", which a caller building items by hand needs
  // to know: `{}` is safe, `{ level: undefined }` is not.
  for (const level of [undefined, null, -1, 1.5, NaN]) {
    assert.throws(
      () => buildLevelStructure({ a: { c: 'C', level } }, [], {}), TypeError,
      `level ${String(level)} throws rather than being skipped`,
    );
  }
  // Non-negative integers work, and a numeric string is coerced by both the comparison and the array index.
  assert.doesNotThrow(() => buildLevelStructure({ a: { c: 'C', level: 0 } }, [], {}));
  assert.doesNotThrow(() => buildLevelStructure({ a: { c: 'C', level: 5 } }, [], {}));
  assert.deepStrictEqual(
    buildLevelStructure({ a: { c: 'C', level: '1' } }, [], {}).C[1].vertices, ['a'],
    'a numeric string is coerced, not rejected',
  );
}

// --- `buildLevelStructure`: the exclusion mask ---------------------------------------------------
{
  // Truthiness, not presence -- a mask entry of `false` or `0` does not exclude.
  const items = { a: { c: 'C', level: 0 }, b: { c: 'C', level: 0 } };
  assert.deepStrictEqual(buildLevelStructure(items, [], {}).C[0].vertices, ['a', 'b'], 'no mask');
  assert.deepStrictEqual(buildLevelStructure(items, [], { a: true }).C[0].vertices, ['b'], 'excluded');
  assert.deepStrictEqual(buildLevelStructure(items, [], { a: 1 }).C[0].vertices, ['b'], 'any truthy value');
  assert.deepStrictEqual(buildLevelStructure(items, [], { a: false }).C[0].vertices, ['a', 'b'], 'false does not');
  assert.deepStrictEqual(buildLevelStructure(items, [], { a: 0 }).C[0].vertices, ['a', 'b'], 'nor does 0');
}
{
  // PRESERVED DEVIATION: the mask is applied to VERTICES ONLY. An edge is kept even when an endpoint was masked
  // out, so the adjacency wiring can reference an item that is in no level.
  const items = { a: { c: 'C', level: 0 }, b: { c: 'C', level: 1 } };
  const edges = [{ id: 'e', c: 'C', level: 1, id1: 'a', id2: 'b', numLinks: 1 }];
  const structure = buildLevelStructure(items, edges, { a: true });
  assert.deepStrictEqual(structure.C[0].vertices, [], 'the endpoint was excluded');
  assert.strictEqual(structure.C[1].edges.length, 1, 'yet the edge referencing it survives');
  assert.strictEqual(structure.C[1].edges[0].id1, 'a', 'still naming the excluded item');
}

// --- `buildLevelStructure`: which edges survive ---------------------------------------------------
{
  // Only edges between ADJACENT levels are kept. The dummy phase is what turns long edges into chains of
  // adjacent ones, so a surviving long edge would mean that phase missed it.
  const items = {
    a: { c: 'C', level: 0 }, e: { c: 'C', level: 0 },
    b: { c: 'C', level: 1 }, d: { c: 'C', level: 2 },
  };
  const edgeBetween = (id, id1, id2) => ({ id, c: 'C', level: 1, id1, id2, numLinks: 1 });
  const keptCount = edge => {
    const structure = buildLevelStructure(items, [edge], {});
    return structure.C.reduce((total, level) => total + level.edges.length, 0);
  };
  assert.strictEqual(keptCount(edgeBetween('down', 'a', 'b')), 1, 'a one-level drop is kept');
  assert.strictEqual(keptCount(edgeBetween('up', 'b', 'a')), 1, 'and a one-level rise');
  assert.strictEqual(keptCount(edgeBetween('flat', 'a', 'e')), 0, 'same level is dropped');
  assert.strictEqual(keptCount(edgeBetween('long', 'a', 'd')), 0, 'spanning two levels is dropped');
  assert.strictEqual(keptCount(edgeBetween('longUp', 'd', 'a')), 0, 'in either direction');
}
{
  // An edge with no `level` of its own is skipped before its endpoints are even consulted.
  const items = { a: { c: 'C', level: 0 }, b: { c: 'C', level: 1 } };
  const structure = buildLevelStructure(items, [{ id: 'e', c: 'C', id1: 'a', id2: 'b' }], {});
  assert.deepStrictEqual(structure.C.map(level => level.edges.length), [0, 0]);
}
{
  // An edge is filed under ITS OWN `c` and `level`, not its endpoints' -- so a mislabelled edge lands in a
  // component of its own rather than being placed by inference.
  const items = { a: { c: 'C', level: 0 }, b: { c: 'C', level: 1 } };
  const structure = buildLevelStructure(items,
    [{ id: 'e', c: 'OTHER', level: 5, id1: 'a', id2: 'b', numLinks: 1 }], {});
  assert.deepStrictEqual(Object.keys(structure).sort(), ['C', 'OTHER']);
  assert.strictEqual(structure.OTHER.length, 6, 'the edge\'s own level sized the array');
  assert.strictEqual(structure.OTHER[5].edges.length, 1);
  assert.deepStrictEqual(structure.OTHER[5].vertices, [], 'with no vertices there at all');
}
{
  // An edge naming an absent item throws rather than being skipped -- the level lookup is unguarded.
  assert.throws(
    () => buildLevelStructure({ a: { c: 'C', level: 0 } },
      [{ id: 'e', c: 'C', level: 1, id1: 'a', id2: 'MISSING', numLinks: 1 }], {}),
    TypeError, 'a dangling endpoint is not tolerated',
  );
}

// --- PRESERVED DEVIATION: the reversed copy loses fields -----------------------------------------
{
  // A downward edge is stored BY REFERENCE, keeping every property. An upward one is rebuilt field by field --
  // `{id, id1, id2, numLinks, level}` -- so anything else is lost, and `c` goes too.
  const items = { a: { c: 'C', level: 0 }, b: { c: 'C', level: 1 } };
  const template = { c: 'C', level: 1, numLinks: 2, arrowSize: 40, extra: 'X' };

  const forward = { id: 'f', id1: 'a', id2: 'b', ...template };
  const storedForward = buildLevelStructure(items, [forward], {}).C[1].edges[0];
  assert.strictEqual(storedForward, forward, 'the same object, untouched');
  assert.strictEqual(storedForward.arrowSize, 40);
  assert.strictEqual(storedForward.extra, 'X');

  const upward = { id: 'u', id1: 'b', id2: 'a', ...template };
  const storedUpward = buildLevelStructure(items, [upward], {}).C[1].edges[0];
  assert.notStrictEqual(storedUpward, upward, 'a copy, not the original');
  assert.deepStrictEqual(storedUpward, { id: 'u', id1: 'a', id2: 'b', numLinks: 2, level: 1 },
    'exactly five fields, with the endpoints swapped');
  assert.ok(!('arrowSize' in storedUpward), 'arrowSize is gone');
  assert.ok(!('extra' in storedUpward), 'and so is everything else');
  assert.ok(!('c' in storedUpward), 'including the component key');
  // The endpoints really were swapped, so every stored edge points from shallower to deeper.
  assert.strictEqual(items[storedUpward.id1].level, 0);
  assert.strictEqual(items[storedUpward.id2].level, 1);
}
{
  // The visible consequence, measured through the real vertical pass: `arrowSize` drives an arrow allowance, so
  // an upward edge produces a tighter layout than an otherwise identical forward one. This is why the deviation
  // was not "corrected" -- inventing a spread would change spacing on every graph with upward edges.
  const layoutWith = upward => {
    const items = { a: item('a', 0), b: item('b', 1) };
    const edge = upward
      ? { id: 'e', c: 'C', level: 1, id1: 'b', id2: 'a', numLinks: 1, arrowSize: 40 }
      : { id: 'e', c: 'C', level: 1, id1: 'a', id2: 'b', numLinks: 1, arrowSize: 40 };
    const byLevel = buildLevelStructure(items, [edge], {});
    initialiseLevelAdjacency(byLevel.C, items);
    const stored = byLevel.C[1].edges;
    runSequentialCoordinates(['C'], byLevel, items, 20,
      { C: { vertices: [items.a, items.b] } }, ALIGNED_SPACING, 'auto', uniformSizes, stored, 1);
    return items.b.y;
  };
  const forwardY = layoutWith(false);
  const upwardY = layoutWith(true);
  assert.strictEqual(forwardY, 120, 'the forward edge\'s arrowSize widened the gap');
  assert.strictEqual(upwardY, 60, 'the reversed copy carried none, so the gap is the base one');
  assert.ok(upwardY < forwardY, 'the deviation is observable in the final coordinates');
}

// --- `EXTENT_READERS_BY_DIRECTION` ---------------------------------------------------------------
{
  // Four directions, and the layout's own axes: "along a level" is the direction levels run in, "between levels"
  // the direction they stack. A deliberately asymmetric box with fractional edges catches both an axis mix-up and
  // a missing `ceil`.
  const box = { x1: -3.2, y1: -7.4, x2: 11.6, y2: 5.1 };
  const read = direction => {
    const target = {};
    EXTENT_READERS_BY_DIRECTION[direction](target, box);
    return [target.extentsAlongLevel, target.extentsBetweenLevels];
  };
  assert.deepStrictEqual(Object.keys(EXTENT_READERS_BY_DIRECTION), ['right', 'left', 'up', 'down']);

  // `right`/`down` map directly. Note extents are measured OUTWARD from the origin, so the near side is negated.
  assert.deepStrictEqual(read('right'), [extent(8, 6), extent(4, 12)]);
  assert.deepStrictEqual(read('down'), [extent(4, 12), extent(8, 6)]);
  // For `left`/`up` the BETWEEN-LEVELS pair is swapped, because the flow runs against the axis: what is visually
  // the box's far side is the side facing the previous level.
  assert.deepStrictEqual(read('left'), [extent(8, 6), extent(12, 4)]);
  assert.deepStrictEqual(read('up'), [extent(4, 12), extent(6, 8)]);
  // The along-level pair is NOT swapped, so a left-flowing graph orders its levels exactly as a right-flowing
  // one does. Asserted as the relationship, since that is the claim worth protecting.
  assert.deepStrictEqual(read('left')[0], read('right')[0], 'left and right agree along the level');
  assert.deepStrictEqual(read('up')[0], read('down')[0], 'up and down likewise');
  assert.deepStrictEqual(read('left')[1], extent(read('right')[1].after, read('right')[1].before),
    'and the between-levels pair is exactly reversed');
  assert.deepStrictEqual(read('up')[1], extent(read('down')[1].after, read('down')[1].before));
}
{
  // Rounded UP, so a node never claims less room than it occupies. Checked against a box whose every edge is
  // fractional, in both signs.
  const target = {};
  EXTENT_READERS_BY_DIRECTION.down(target, { x1: -0.1, y1: -0.1, x2: 0.1, y2: 0.1 });
  assert.deepStrictEqual(target.extentsAlongLevel, extent(1, 1), 'a sub-pixel box still claims a whole unit');
  assert.deepStrictEqual(target.extentsBetweenLevels, extent(1, 1));
  // An exact integer is not inflated.
  const exact = {};
  EXTENT_READERS_BY_DIRECTION.down(exact, { x1: -2, y1: -3, x2: 4, y2: 5 });
  assert.deepStrictEqual(exact.extentsAlongLevel, extent(2, 4));
  assert.deepStrictEqual(exact.extentsBetweenLevels, extent(3, 5));
}

// --- `measureExtents` ----------------------------------------------------------------------------
{
  // Detail level 1 -- the node shape without labels or glyphs -- because these extents drive node-to-node
  // separation, and letting labels push nodes apart would make spacing depend on text length.
  const requested = [];
  const items = { a: { id: 'a' }, b: { id: 'b' } };
  measureExtents(items, { box: (id, detail) => { requested.push([id, detail]); return null; } });
  assert.deepStrictEqual(requested, [['a', 1], ['b', 1]], 'every item measured at detail 1');
}
{
  // An unmeasurable node falls back to the default dummy bounds rather than being skipped, so it still has the
  // pair every later pass reads unguarded.
  const items = { measured: { id: 'measured' }, unmeasurable: { id: 'unmeasurable' } };
  const box = { x1: -3.2, y1: -7.4, x2: 11.6, y2: 5.1 };
  measureExtents(items, { box: id => (id === 'measured' ? box : null) }, 'down');
  assert.deepStrictEqual(items.measured.extentsAlongLevel, extent(4, 12));
  const fallback = {};
  EXTENT_READERS_BY_DIRECTION.down(fallback, defaultDummyBounds());
  assert.deepStrictEqual(items.unmeasurable.extentsAlongLevel, fallback.extentsAlongLevel,
    'the dummy bounds were used');
  assert.deepStrictEqual(items.unmeasurable.extentsBetweenLevels, fallback.extentsBetweenLevels);
  assert.deepStrictEqual(items.unmeasurable.extentsAlongLevel, extent(10, 10), 'which are +/- 10');
  // `undefined` also falls back -- the guard is `??`, so only null-ish triggers it.
  const undef = { a: { id: 'a' } };
  measureExtents(undef, { box: () => undefined }, 'down');
  assert.deepStrictEqual(undef.a.extentsAlongLevel, extent(10, 10));
  // ...and ONLY null-ish. `??` rather than `||` means a falsy non-null value is passed through as a box rather
  // than replaced -- which for a `0` means reading `0.x1` as `undefined` and producing NaN extents. No real
  // sizer returns `0`, so this pins the operator rather than a live path, but the two are not interchangeable.
  const falsy = { a: { id: 'a' } };
  measureExtents(falsy, { box: () => 0 }, 'down');
  assert.ok(Number.isNaN(falsy.a.extentsAlongLevel.before), '`0` was used as the box, not replaced');
  assert.notDeepStrictEqual(falsy.a.extentsAlongLevel, extent(10, 10), 'so it is not the dummy fallback');
}
{
  // The direction defaults to `'down'` when falsy, so a missing option is safe...
  const box = { x1: -3.2, y1: -7.4, x2: 11.6, y2: 5.1 };
  const expectedDown = {};
  EXTENT_READERS_BY_DIRECTION.down(expectedDown, box);
  for (const direction of [undefined, null, '', 0, false]) {
    const items = { a: { id: 'a' } };
    measureExtents(items, { box: () => box }, direction);
    assert.deepStrictEqual(items.a.extentsBetweenLevels, expectedDown.extentsBetweenLevels,
      `${String(direction)} falls back to down`);
  }
  // ...but a TYPO throws, because the lookup misses and the result is called unguarded. So "missing" and
  // "misspelled" behave quite differently, which is worth knowing before adding a fifth direction.
  for (const direction of ['sideways', 'DOWN', 'Up', 'north']) {
    assert.throws(() => measureExtents({ a: { id: 'a' } }, { box: () => box }, direction), TypeError,
      `${direction} is not tolerated`);
  }
  // An explicit direction is honoured.
  const items = { a: { id: 'a' } };
  measureExtents(items, { box: () => box }, 'left');
  const expectedLeft = {};
  EXTENT_READERS_BY_DIRECTION.left(expectedLeft, box);
  assert.deepStrictEqual(items.a.extentsBetweenLevels, expectedLeft.extentsBetweenLevels);
}

// --- `initialiseLevelAdjacency` ------------------------------------------------------------------
{
  // Every node gets the four adjacency lists, an `orderPos` giving its index within the level, and a
  // `barycenter` of Infinity meaning "not yet computed".
  const items = { p: { id: 'p' }, q: { id: 'q' }, r: { id: 'r' } };
  const first = { id: 'e1', id1: 'p', id2: 'q' };
  const second = { id: 'e2', id1: 'p', id2: 'r' };
  const levels = [
    { vertices: ['p'], edges: [] },
    { vertices: ['q', 'r'], edges: [first, second] },
  ];
  initialiseLevelAdjacency(levels, items);
  assert.deepStrictEqual(items.p.children, ['q', 'r'], 'id1 is the parent');
  assert.deepStrictEqual(items.p.parents, []);
  assert.deepStrictEqual(items.p.childEdges, [first, second], 'the edge OBJECTS, not copies');
  assert.deepStrictEqual(items.p.parentEdges, []);
  assert.deepStrictEqual(items.q.parents, ['p'], 'and id2 the child');
  assert.deepStrictEqual(items.q.parentEdges, [first]);
  assert.deepStrictEqual(items.q.children, []);
  assert.deepStrictEqual(items.r.parentEdges, [second]);
  // `orderPos` is the index within the level, so it restarts per level.
  assert.strictEqual(items.p.orderPos, 0);
  assert.strictEqual(items.q.orderPos, 0, 'restarted at the new level');
  assert.strictEqual(items.r.orderPos, 1);
  // Infinity means "no barycenter yet", not "very far right".
  for (const id of ['p', 'q', 'r']) assert.strictEqual(items[id].barycenter, Infinity);
}
{
  // Calling it twice must RESET rather than accumulate -- the lists are reassigned, not appended to.
  const items = { p: { id: 'p' }, q: { id: 'q' } };
  const edge = { id: 'e', id1: 'p', id2: 'q' };
  const levels = () => [{ vertices: ['p'], edges: [] }, { vertices: ['q'], edges: [edge] }];
  initialiseLevelAdjacency(levels(), items);
  initialiseLevelAdjacency(levels(), items);
  assert.deepStrictEqual(items.p.children, ['q'], 'not duplicated');
  assert.deepStrictEqual(items.p.childEdges, [edge]);
  assert.deepStrictEqual(items.q.parents, ['p']);
}
{
  // THE INVARIANT the reset-then-wire order depends on: an edge is filed under its DEEPER endpoint's level.
  // Processing level n resets level n's nodes and then writes `parentEdges` onto those same nodes, plus
  // `childEdges` onto level n-1 nodes that were reset on the previous iteration. Were edges filed under the
  // shallower endpoint, each iteration would wipe the `parentEdges` written by the one before it.
  //
  // A three-level chain is the smallest fixture that shows it: `q` must end up with both a parentEdge (written
  // while level 1 was processed) and a childEdge (written while level 2 was).
  const items = { p: { id: 'p' }, q: { id: 'q' }, r: { id: 'r' } };
  const upper = { id: 'e1', id1: 'p', id2: 'q' };
  const lower = { id: 'e2', id1: 'q', id2: 'r' };
  initialiseLevelAdjacency([
    { vertices: ['p'], edges: [] },
    { vertices: ['q'], edges: [upper] },
    { vertices: ['r'], edges: [lower] },
  ], items);
  assert.deepStrictEqual(items.q.parentEdges, [upper], 'survived the next level\'s reset');
  assert.deepStrictEqual(items.q.childEdges, [lower], 'and gained its own');
  assert.deepStrictEqual(items.q.parents, ['p']);
  assert.deepStrictEqual(items.q.children, ['r']);
}
{
  // `sortKey` sorts each level's ids IN PLACE by that numeric property, before `orderPos` is assigned -- so the
  // positions reflect the sorted order, and the caller's array is reordered too.
  const items = { a: { id: 'a', k: 3 }, b: { id: 'b', k: 1 }, c: { id: 'c', k: 2 } };
  const levels = [{ vertices: ['a', 'b', 'c'], edges: [] }];
  initialiseLevelAdjacency(levels, items, 'k');
  assert.deepStrictEqual(levels[0].vertices, ['b', 'c', 'a'], 'the caller\'s array was sorted');
  assert.deepStrictEqual([items.b.orderPos, items.c.orderPos, items.a.orderPos], [0, 1, 2],
    'and orderPos follows the sorted order');
}
{
  // Without a sortKey the given order is preserved.
  const items = { a: { id: 'a', k: 3 }, b: { id: 'b', k: 1 } };
  const levels = [{ vertices: ['a', 'b'], edges: [] }];
  initialiseLevelAdjacency(levels, items);
  assert.deepStrictEqual(levels[0].vertices, ['a', 'b'], 'untouched');
  assert.deepStrictEqual([items.a.orderPos, items.b.orderPos], [0, 1]);
}
{
  // The guard is `sortKey !== undefined`, NOT truthiness -- so a falsy-but-usable key still sorts. A numeric key
  // of `0` is the case that separates them, and it is a legitimate property name.
  const items = { a: { id: 'a', 0: 3 }, b: { id: 'b', 0: 1 }, c: { id: 'c', 0: 2 } };
  const levels = [{ vertices: ['a', 'b', 'c'], edges: [] }];
  initialiseLevelAdjacency(levels, items, 0);
  assert.deepStrictEqual(levels[0].vertices, ['b', 'c', 'a'], 'sorted by the `0` property');
  assert.deepStrictEqual([items.b.orderPos, items.c.orderPos, items.a.orderPos], [0, 1, 2]);
}
{
  // An empty level is handled, and a level with edges but no vertices does not throw before the wiring.
  assert.doesNotThrow(() => initialiseLevelAdjacency([{ vertices: [], edges: [] }], {}));
  assert.doesNotThrow(() => initialiseLevelAdjacency([], {}));
}

// --- `compactOrderPositions` ---------------------------------------------------------------------
{
  // Renumbers to match the array order, STOPPING at the first uncomputed node. The stop is deliberate: the
  // ordering passes sort a level by barycenter and nodes with none sort to the end, so renumbering them would
  // claim positions the sort never decided.
  const items = {
    a: { barycenter: 1, orderPos: 99 },
    b: { barycenter: 2, orderPos: 99 },
    c: { barycenter: Infinity, orderPos: 77 },
    d: { barycenter: 3, orderPos: 88 },
  };
  compactOrderPositions(['a', 'b', 'c', 'd'], items);
  assert.strictEqual(items.a.orderPos, 0);
  assert.strictEqual(items.b.orderPos, 1);
  assert.strictEqual(items.c.orderPos, 77, 'the uncomputed node keeps what it had');
  assert.strictEqual(items.d.orderPos, 88,
    'and so does everything AFTER it, even though it has a barycenter -- the loop breaks, it does not continue');
}
{
  // An uncomputed node first means nothing is renumbered at all.
  const items = { a: { barycenter: Infinity, orderPos: 5 }, b: { barycenter: 1, orderPos: 6 } };
  compactOrderPositions(['a', 'b'], items);
  assert.strictEqual(items.a.orderPos, 5);
  assert.strictEqual(items.b.orderPos, 6);
}
{
  // The sentinel is positive Infinity specifically -- `-Infinity` is a legitimate barycenter and must not stop
  // the walk.
  const items = { a: { barycenter: -Infinity, orderPos: 5 }, b: { barycenter: 0, orderPos: 6 } };
  compactOrderPositions(['a', 'b'], items);
  assert.strictEqual(items.a.orderPos, 0, '-Infinity is not the sentinel');
  assert.strictEqual(items.b.orderPos, 1, 'so the walk continued');
  // A zero barycenter is also fine, which a truthiness test would break.
  const zeroed = { a: { barycenter: 0, orderPos: 9 } };
  compactOrderPositions(['a'], zeroed);
  assert.strictEqual(zeroed.a.orderPos, 0);
}
{
  // Every node computed means a full renumbering, and an empty list is a no-op.
  const items = { a: { barycenter: 5, orderPos: 9 }, b: { barycenter: 6, orderPos: 9 } };
  compactOrderPositions(['a', 'b'], items);
  assert.deepStrictEqual([items.a.orderPos, items.b.orderPos], [0, 1]);
  assert.doesNotThrow(() => compactOrderPositions([], {}));
}

// --- `runSequentialCoordinates`: the horizontal strategy ------------------------------------------
// Real coordinate passes, because the dispatch is only meaningful against them. The fixture is two levels with
// one node above and two below, which the two strategies place differently.
const dispatchFixture = () => {
  const items = { a: item('a', 0), b: item('b', 1), d: item('d', 1) };
  const edges = [{ id: 'e1', c: 'C', level: 1, id1: 'a', id2: 'b', numLinks: 1, arrowSize: 0 }];
  const byLevel = buildLevelStructure(items, edges, {});
  initialiseLevelAdjacency(byLevel.C, items);
  return { items, edges, byLevel, components: { C: { vertices: [items.a, items.b, items.d] } } };
};
{
  // `'auto'` runs Brandes-Köpf, which aligns a node with its neighbours to straighten edges -- so `a` ends up at
  // the same x as its only child `b`. Any other mode falls through to per-level spacing, which centres each
  // level instead.
  const aligned = dispatchFixture();
  runSequentialCoordinates(['C'], aligned.byLevel, aligned.items, 20, aligned.components,
    ALIGNED_SPACING, 'auto', uniformSizes, aligned.edges, 1);
  assert.deepStrictEqual(positionsOf(aligned.items, ['a', 'b', 'd'], 'x'), [0, 0, 40]);
  assert.strictEqual(aligned.items.a.x, aligned.items.b.x, 'the parent was aligned with its child');

  const spaced = dispatchFixture();
  runSequentialCoordinates(['C'], spaced.byLevel, spaced.items, 20, spaced.components,
    'equal', 'auto', uniformSizes, spaced.edges, 1);
  assert.deepStrictEqual(positionsOf(spaced.items, ['a', 'b', 'd'], 'x'), [30, 10, 50]);
  assert.notStrictEqual(spaced.items.a.x, spaced.items.b.x, 'no alignment on the spacing path');
}
{
  // The test is `=== ALIGNED_SPACING` exactly, so EVERY other value takes the spacing path -- including the
  // empty string and an unrecognised mode. This module only decides auto versus not-auto; which spacing mode
  // runs is the spacing module's business.
  for (const mode of ['equal', 'justified', '', 'anything', 'AUTO']) {
    const fixture = dispatchFixture();
    runSequentialCoordinates(['C'], fixture.byLevel, fixture.items, 20, fixture.components,
      mode, 'auto', uniformSizes, fixture.edges, 1);
    assert.deepStrictEqual(positionsOf(fixture.items, ['a', 'b', 'd'], 'x'), [30, 10, 50],
      `${JSON.stringify(mode)} took the spacing path`);
  }
}
{
  // The mode reaching the spacing pass must be the HORIZONTAL one. On most fixtures `'equal'` and `'justified'`
  // coincide -- so passing `verticalMode` by mistake is invisible, and a mutant doing exactly that survived.
  //
  // They diverge when one level is NARROWER than the widest: `justified` shares the slack across that level's
  // internal gaps while `equal` uses a fixed gap. Two nodes against four is the smallest case, and it is used
  // here so the argument really is pinned.
  const unevenCounts = () => {
    const items = {};
    for (const [id, level] of [['a', 0], ['b', 0], ['c', 1], ['d', 1], ['e', 1], ['f', 1]]) {
      items[id] = item(id, level);
    }
    const byLevel = buildLevelStructure(items, [], {});
    initialiseLevelAdjacency(byLevel.C, items);
    return { items, byLevel, components: { C: { vertices: Object.values(items) } } };
  };
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const equally = unevenCounts();
  runSequentialCoordinates(['C'], equally.byLevel, equally.items, 20, equally.components,
    'equal', 'auto', uniformSizes, [], 1);
  const justified = unevenCounts();
  runSequentialCoordinates(['C'], justified.byLevel, justified.items, 20, justified.components,
    'justified', 'auto', uniformSizes, [], 1);
  assert.deepStrictEqual(positionsOf(equally.items, ids, 'x'), [50, 90, 10, 50, 90, 130],
    'equal keeps a fixed gap, so the narrow level stays narrow and is centred');
  assert.deepStrictEqual(positionsOf(justified.items, ids, 'x'), [10, 130, 10, 50, 90, 130],
    'justified stretches the narrow level to the full width');
  assert.notDeepStrictEqual(
    positionsOf(equally.items, ids, 'x'), positionsOf(justified.items, ids, 'x'),
    'so the two modes are distinguishable here, which is what makes the argument order testable',
  );
}
{
  // `gap` reaches the horizontal pass: a wider gap spreads the level.
  const spread = [0, 20, 100].map(gap => {
    const fixture = dispatchFixture();
    runSequentialCoordinates(['C'], fixture.byLevel, fixture.items, gap, fixture.components,
      ALIGNED_SPACING, 'auto', uniformSizes, fixture.edges, 1);
    return fixture.items.d.x - fixture.items.b.x;
  });
  assert.deepStrictEqual(spread, [20, 40, 120], 'the sibling separation tracks the gap');
}

// --- `runSequentialCoordinates`: the vertical pass ------------------------------------------------
{
  // The return value is whatever the vertical pass reports -- the per-level gaps -- and it is returned
  // unchanged rather than being summarised.
  const fixture = dispatchFixture();
  const reported = runSequentialCoordinates(['C'], fixture.byLevel, fixture.items, 20, fixture.components,
    ALIGNED_SPACING, 'auto', uniformSizes, fixture.edges, 1);
  assert.deepStrictEqual(reported, [60], 'one gap for two levels');
  assert.strictEqual(fixture.items.a.y, 0, 'level 0 sits at 0');
  assert.strictEqual(fixture.items.b.y, 60, 'and level 1 one gap below');
}
{
  // `scale` reaches the vertical pass and multiplies the gaps.
  for (const scale of [1, 2, 3]) {
    const fixture = dispatchFixture();
    const gaps = runSequentialCoordinates(['C'], fixture.byLevel, fixture.items, 20, fixture.components,
      ALIGNED_SPACING, 'auto', uniformSizes, fixture.edges, scale);
    assert.deepStrictEqual(gaps, [60 * scale], `scale ${scale}`);
    assert.strictEqual(fixture.items.b.y, 60 * scale);
  }
}
{
  // `verticalMode` reaches the vertical pass, where `'auto'` keeps per-level gaps and anything else forces the
  // widest onto all of them. TWO levels cannot show this -- there is a single gap, so the widest IS it -- so
  // this fixture has three levels with a tall middle node, giving uneven gaps.
  const unevenFixture = () => {
    const items = { a: item('a', 0), b: item('b', 1, 80, 10), d: item('d', 2) };
    const edges = [
      { id: 'e1', c: 'C', level: 1, id1: 'a', id2: 'b', numLinks: 1, arrowSize: 0 },
      { id: 'e2', c: 'C', level: 2, id1: 'b', id2: 'd', numLinks: 1, arrowSize: 0 },
    ];
    const byLevel = buildLevelStructure(items, edges, {});
    initialiseLevelAdjacency(byLevel.C, items);
    return { items, edges, byLevel, components: { C: { vertices: [items.a, items.b, items.d] } } };
  };
  const perLevel = unevenFixture();
  const auto = runSequentialCoordinates(['C'], perLevel.byLevel, perLevel.items, 20, perLevel.components,
    ALIGNED_SPACING, 'auto', uniformSizes, perLevel.edges, 1);
  assert.deepStrictEqual(auto, [130, 60], 'auto keeps the two gaps distinct');
  assert.deepStrictEqual(positionsOf(perLevel.items, ['a', 'b', 'd'], 'y'), [0, 130, 190]);

  for (const mode of ['equal', 'uniform', '']) {
    const uniformed = unevenFixture();
    const gaps = runSequentialCoordinates(['C'], uniformed.byLevel, uniformed.items, 20, uniformed.components,
      ALIGNED_SPACING, mode, uniformSizes, uniformed.edges, 1);
    assert.deepStrictEqual(gaps, [130, 130], `${JSON.stringify(mode)} forces the widest gap onto both`);
    assert.deepStrictEqual(positionsOf(uniformed.items, ['a', 'b', 'd'], 'y'), [0, 130, 260]);
  }
}
{
  // The two modes are independent: the horizontal choice does not affect the vertical one, and vice versa.
  const combinations = [];
  for (const horizontal of [ALIGNED_SPACING, 'equal']) {
    for (const vertical of ['auto', 'equal']) {
      const fixture = dispatchFixture();
      const gaps = runSequentialCoordinates(['C'], fixture.byLevel, fixture.items, 20, fixture.components,
        horizontal, vertical, uniformSizes, fixture.edges, 1);
      combinations.push([horizontal, vertical, fixture.items.a.x, gaps[0]]);
    }
  }
  assert.deepStrictEqual(combinations, [
    [ALIGNED_SPACING, 'auto', 0, 60],
    [ALIGNED_SPACING, 'equal', 0, 60],
    ['equal', 'auto', 30, 60],
    ['equal', 'equal', 30, 60],
  ], 'x depends only on the horizontal mode, the gap only on the vertical one');
}

console.log('MODULE: all assertions passed');
