/**
 * Persisted suite for `src/gridArranger.js` (5 importers).
 *
 * This is **not a uniform lattice**, and that is the thing worth protecting. Each column takes its width
 * from the widest item in it and each row its height from the tallest, so the arranger keeps four separate
 * extent arrays — left/right per column, up/down per row — rather than one cell size. Every assertion about
 * placement below uses items of *differing* sizes, because a uniform grid cannot tell a per-column width
 * from a global one.
 *
 * Three artifact findings are pinned here, and each is documented in the source:
 *
 *  1. **A fixed corruption (GAPS.md §2h).** The centring line read `-h / 2 + 0` where `+ rowUp[0]` belongs;
 *     the folding pass resolved `y[0]` against the array's *initialiser* rather than its runtime value. Left
 *     as found, the grid was centred correctly in x but offset vertically by the first row's upward extent.
 *     The test for this is that a grid of uniform items centres on the origin in **both** axes — an
 *     x-only check would pass on the corrupt version.
 *  2. **A dead running-mean continuation**, preserved. The placement loop keeps updating `meanSize`, which
 *     is never read again because `gap` was already computed. Behaviourally inert, and asserted to be so.
 *  3. **A deliberate `NaN`**, preserved. `x += colRight[col] + gap + colLeft[col + 1]` reads past the end of
 *     `colLeft` on a full row's last column. Harmless because `x` is reset or the loop ends — asserted, so
 *     that "harmless" is a fact rather than a hope.
 *
 * Run: node core-grid-arranger.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  visitExpandingGroups, normaliseGridShape, gridDimensions, createGridArranger,
} from '../src/gridArranger.js';
import { tightnessToSpacing } from '../src/layoutSizing.js';

/** An item with a bounding box centred on its own origin. */
const sized = (width, height) => ({
  bb: { x1: -width / 2, y1: -height / 2, x2: width / 2, y2: height / 2 },
});

/** An item whose box does NOT straddle its origin, which is the case the four extent arrays exist for. */
const offsetBox = (x1, y1, x2, y2) => ({ bb: { x1, y1, x2, y2 } });

/** `n` uniform items. */
const uniform = (n, width = 20, height = 20) => Array.from({ length: n }, () => sized(width, height));

const at = item => [item.x, item.y];
const round = (value, places = 6) => Number(value.toFixed(places)) + 0;

// --- visitExpandingGroups -------------------------------------------------------------------------
{
  // A plain item is visited directly; a group is replaced by its members. That is the point -- callers
  // that need real items go through this rather than special-casing groups everywhere.
  const itemsById = {
    a: { name: 'a' },
    g: { group: { ids: ['x', 'y'] } },
    b: { name: 'b' },
    x: { name: 'x' },
    y: { name: 'y' },
  };
  const seen = [];
  visitExpandingGroups(['a', 'g', 'b'], itemsById, item => seen.push(item.name));
  assert.deepStrictEqual(seen, ['a', 'x', 'y', 'b'], 'the group expands in place, preserving order');
}
{
  // The GROUP ITSELF is not visited -- only its members. A visitor that saw both would double-count.
  const itemsById = { g: { name: 'g', group: { ids: ['x'] } }, x: { name: 'x' } };
  const seen = [];
  visitExpandingGroups(['g'], itemsById, item => seen.push(item.name));
  assert.deepStrictEqual(seen, ['x'], 'the group is a stand-in, not an item');
}
{
  // An empty group contributes nothing, and an empty id list visits nothing.
  const itemsById = { g: { group: { ids: [] } }, a: { name: 'a' } };
  const seen = [];
  visitExpandingGroups(['g', 'a'], itemsById, item => seen.push(item.name));
  assert.deepStrictEqual(seen, ['a']);
  let called = 0;
  visitExpandingGroups([], itemsById, () => { called += 1; });
  assert.strictEqual(called, 0);
}
{
  // Expansion is ONE LEVEL ONLY -- a nested group is passed to the visitor as-is rather than recursed
  // into. Pinned because "expanding groups" reads like it might be recursive.
  const itemsById = {
    outer: { group: { ids: ['inner'] } },
    inner: { name: 'inner', group: { ids: ['deep'] } },
    deep: { name: 'deep' },
  };
  const seen = [];
  visitExpandingGroups(['outer'], itemsById, item => seen.push(item.name));
  assert.deepStrictEqual(seen, ['inner'], 'the nested group is handed over unexpanded');
}
{
  // A falsy `group` takes the plain path, so an item carrying `group: null` is not mistaken for a group.
  const itemsById = { a: { name: 'a', group: null }, b: { name: 'b', group: undefined } };
  const seen = [];
  visitExpandingGroups(['a', 'b'], itemsById, item => seen.push(item.name));
  assert.deepStrictEqual(seen, ['a', 'b']);
}

// --- normaliseGridShape ---------------------------------------------------------------------------
{
  // The two accepted shapes.
  assert.deepStrictEqual(normaliseGridShape({ rows: 3 }), { rows: 3 });
  assert.deepStrictEqual(normaliseGridShape({ columns: 4 }), { columns: 4 });
  // Only the recognised key is carried through, so extra properties are dropped rather than passed on.
  assert.deepStrictEqual(normaliseGridShape({ rows: 3, other: 'ignored' }), { rows: 3 });
}
{
  // BOTH AT ONCE IS AN ERROR, not a silent preference. The two would usually disagree with the item count,
  // so the caller would get a grid they did not ask for.
  assert.throws(() => normaliseGridShape({ rows: 2, columns: 3 }),
    /expected either "rows" or "columns" but got both/);
  // The check is on USABLE values, so a valid pairing with one unusable half is not "both".
  assert.deepStrictEqual(normaliseGridShape({ rows: 0, columns: 3 }), { columns: 3 },
    'a non-positive rows is not a rows request');
  assert.deepStrictEqual(normaliseGridShape({ rows: null, columns: 3 }), { columns: 3 });
  assert.deepStrictEqual(normaliseGridShape({ rows: NaN, columns: 3 }), { columns: 3 });
  assert.deepStrictEqual(normaliseGridShape({ rows: 2, columns: Infinity }), { rows: 2 },
    'and an infinite columns is not a columns request');
}
{
  // EQUIVALENT MUTANT, recorded rather than chased: swapping the order of the two `return` tests changes
  // nothing, and the source comment claiming columns is "tested first, so an object carrying only columns
  // is honoured" overstates it.
  //
  // By the time those returns are reached, `hasRows && hasColumns` has already thrown. So at most one of
  // the two flags is true, and whichever it is, its branch is the only one that can fire. The order is
  // unobservable for every input -- there is no fixture where it matters.
  assert.deepStrictEqual(normaliseGridShape({ columns: 5 }), { columns: 5 });
  assert.deepStrictEqual(normaliseGridShape({ rows: 5 }), { rows: 5 });
}
{
  // Everything unusable degrades to 'auto' rather than throwing. Each of these fails a different clause.
  ['auto', 'rows', '', 42, 0, true, false, null, undefined, NaN].forEach(shape => {
    assert.strictEqual(normaliseGridShape(shape), 'auto', `${String(shape)} degrades`);
  });
  assert.strictEqual(normaliseGridShape([1, 2]), 'auto', 'an array is excluded explicitly');
  assert.strictEqual(normaliseGridShape([]), 'auto');
  assert.strictEqual(normaliseGridShape(new Date()), 'auto', 'as is a Date');
  assert.strictEqual(normaliseGridShape({}), 'auto', 'an object with neither key');
  assert.strictEqual(normaliseGridShape({ rows: -1 }), 'auto', 'a negative count');
  assert.strictEqual(normaliseGridShape({ columns: 0 }), 'auto', 'and a zero count');
  assert.strictEqual(normaliseGridShape(() => {}), 'auto', 'a function is not an object by typeof');
}
{
  // THE Date AND Array EXCLUSIONS ARE STRUCTURAL, not incidental. A bare `new Date()` or `[]` would degrade
  // anyway, simply for lacking the keys -- so those clauses only earn their place against an object that
  // IS one of those types and DOES carry a usable count. Which is the only fixture that can show they are
  // doing anything.
  assert.strictEqual(normaliseGridShape(Object.assign(new Date(), { rows: 3 })), 'auto',
    'a Date is rejected even when it carries a usable rows');
  assert.strictEqual(normaliseGridShape(Object.assign([], { rows: 3 })), 'auto',
    'and so is an array');
  assert.strictEqual(normaliseGridShape(Object.assign([], { columns: 2 })), 'auto');
  // A plain object with the same property is accepted, which is what makes the above a type check rather
  // than a property check.
  assert.deepStrictEqual(normaliseGridShape({ rows: 3 }), { rows: 3 });
}
{
  // A FRACTIONAL COUNT IS ACCEPTED, because the test is finiteness and positivity rather than
  // integrality. `gridDimensions` then divides by it. Transcribed as found -- no caller produces one, and
  // rejecting it would be a behaviour change on no evidence.
  assert.deepStrictEqual(normaliseGridShape({ rows: 2.5 }), { rows: 2.5 });
  assert.deepStrictEqual(gridDimensions({ rows: 2.5 }, 1, false, 10), { rows: 2.5, cols: 4 },
    'and it flows through to a fractional row count');
}

// --- gridDimensions ------------------------------------------------------------------------------
{
  // AN EXPLICIT COUNT IS CLAMPED TO THE ITEM COUNT, so asking for 10 rows of 3 items gives 3 rows rather
  // than 7 empty ones.
  assert.deepStrictEqual(gridDimensions({ rows: 10 }, 1, false, 3), { rows: 3, cols: 1 });
  assert.deepStrictEqual(gridDimensions({ columns: 10 }, 1, false, 3), { rows: 1, cols: 3 });
  // Within range it is honoured, and the other dimension is rounded up to fit.
  assert.deepStrictEqual(gridDimensions({ rows: 2 }, 1, false, 7), { rows: 2, cols: 4 });
  assert.deepStrictEqual(gridDimensions({ columns: 3 }, 1, false, 7), { rows: 3, cols: 3 });
  // The product always covers the count -- that is what `ceil` is for.
  [[{ rows: 3 }, 7], [{ columns: 4 }, 9], [{ rows: 2 }, 5]].forEach(([shape, count]) => {
    const { rows, cols } = gridDimensions(shape, 1, false, count);
    assert.ok(rows * cols >= count, `${JSON.stringify(shape)} of ${count} fits`);
  });
}
{
  // AUTOMATIC SIZING SOLVES FOR THE ASPECT RATIO: above 1 is wider than tall.
  assert.deepStrictEqual(gridDimensions('auto', 1, false, 9), { rows: 3, cols: 3 }, 'square');
  assert.deepStrictEqual(gridDimensions('auto', 2, false, 8), { rows: 2, cols: 4 }, 'wider than tall');
  assert.deepStrictEqual(gridDimensions('auto', 0.5, false, 8), { rows: 4, cols: 2 }, 'taller than wide');
  // The resulting shape tracks the request: a bigger ratio never gives a narrower grid.
  let previous = 0;
  [0.25, 0.5, 1, 2, 4].forEach(aspectRatio => {
    const { rows, cols } = gridDimensions('auto', aspectRatio, false, 24);
    assert.ok(cols / rows >= previous, `aspect ${aspectRatio} is no narrower than the last`);
    previous = cols / rows;
  });
}
{
  // `preferRows` DECIDES WHICH DIMENSION ABSORBS THE ROUNDING, by choosing which is solved first. It is
  // invisible whenever the square root is exact, so a count that does not divide evenly is needed.
  //
  // 12 items at aspect 1: solving columns first gives ceil(sqrt(12)) = 4 columns and 3 rows; solving rows
  // first gives ceil(sqrt(12)) = 4 rows and 3 columns. Same cells, transposed.
  assert.deepStrictEqual(gridDimensions('auto', 1, false, 12), { rows: 3, cols: 4 }, 'columns first');
  assert.deepStrictEqual(gridDimensions('auto', 1, true, 12), { rows: 4, cols: 3 }, 'rows first');
  // With a perfect square it makes no difference, which is why the fixture above avoids one.
  assert.deepStrictEqual(gridDimensions('auto', 1, false, 9), gridDimensions('auto', 1, true, 9));
}
{
  // THE `preferRows` BRANCH ALSO HAS TO HONOUR THE ASPECT RATIO, and every fixture above uses a ratio of 1
  // -- where `count / aspectRatio` is just `count`, so both a dropped ratio and an inverted one look
  // correct. These use ratios away from 1, which is the only way to see that branch's arithmetic.
  //
  // Solving rows first means `rows = ceil(sqrt(count / aspectRatio))`: a WIDER request gives FEWER rows.
  assert.deepStrictEqual(gridDimensions('auto', 4, true, 8), { rows: 2, cols: 4 },
    'wide request, rows solved first: sqrt(8/4) -> 2 rows');
  assert.deepStrictEqual(gridDimensions('auto', 0.25, true, 8), { rows: 6, cols: 2 },
    'tall request: sqrt(8/0.25) -> 6 rows');
  assert.deepStrictEqual(gridDimensions('auto', 2, true, 12), { rows: 3, cols: 4 });
  assert.deepStrictEqual(gridDimensions('auto', 0.5, true, 12), { rows: 5, cols: 3 });
  // Stated as the property: with rows solved first, the row count falls as the request widens.
  let previousRows = Infinity;
  [0.25, 0.5, 1, 2, 4].forEach(aspectRatio => {
    const { rows } = gridDimensions('auto', aspectRatio, true, 24);
    assert.ok(rows <= previousRows, `aspect ${aspectRatio} needs no more rows than the last (${rows})`);
    previousRows = rows;
  });
  // And it is genuinely aspect-sensitive rather than constant.
  assert.notDeepStrictEqual(gridDimensions('auto', 4, true, 8), gridDimensions('auto', 0.25, true, 8));
}
{
  // Degenerate counts do not produce a broken grid.
  assert.deepStrictEqual(gridDimensions('auto', 1, false, 1), { rows: 1, cols: 1 });
  // ZERO ITEMS gives a degenerate result rather than throwing, and it is worth stating exactly which half
  // degenerates: the dimension solved FIRST comes out 0, and the one derived from it is NaN, because the
  // derivation divides by that 0. Which is which therefore follows `preferRows` and the shape, exactly as
  // it does for a non-empty grid.
  //
  // Harmless in practice -- `arrange` places nothing when there are no items -- and pinned so that the NaN
  // is known rather than discovered.
  const autoColumnsFirst = gridDimensions('auto', 1, false, 0);
  assert.strictEqual(autoColumnsFirst.cols, 0, 'columns solved first, so 0');
  assert.ok(Number.isNaN(autoColumnsFirst.rows), 'and rows derived as 0/0');
  const autoRowsFirst = gridDimensions('auto', 1, true, 0);
  assert.strictEqual(autoRowsFirst.rows, 0);
  assert.ok(Number.isNaN(autoRowsFirst.cols), 'the other way round with preferRows');
  const explicitRows = gridDimensions({ rows: 3 }, 1, false, 0);
  assert.strictEqual(explicitRows.rows, 0, 'an explicit count is clamped to zero items');
  assert.ok(Number.isNaN(explicitRows.cols));
}

// --- arrange: the grid is content-sized, not a lattice --------------------------------------------
{
  // A 2x2 of uniform items, with the proportional gap component switched off so the arithmetic is exact.
  // Items are 20 wide with a gap of 10, so centres sit 30 apart.
  const arranger = createGridArranger(10, 0);
  const items = uniform(4);
  const result = arranger.arrange(items, 'auto', 1, false, undefined);
  assert.strictEqual(result, items, 'the same array is returned, mutated in place');
  assert.deepStrictEqual(items.map(at), [[-15, -15], [15, -15], [-15, 15], [15, 15]]);
}
{
  // THE CORRUPTION FIX (GAPS.md §2h). A uniform grid centres on the origin in BOTH axes. The artifact's
  // `-h / 2 + 0` centred x correctly and left y offset by the first row's upward extent, so an x-only
  // assertion would pass on the broken version -- the y half is the one that matters.
  // EXACT-FIT GRIDS ONLY. A ragged grid is deliberately not re-centred -- the short row starts at the same
  // x as every other row -- so its mean is legitimately off-centre. That behaviour is pinned separately in
  // the landscape block below; here the point is the centring arithmetic, which needs a grid with no empty
  // cells to isolate. (An earlier version used 6 items at aspect 2, a 2x4 grid with two empty cells, and
  // failed for exactly that reason.)
  const arranger = createGridArranger(10, 0);
  [[4, 1], [9, 1], [8, 2], [12, 0.5]].forEach(([count, aspectRatio]) => {
    const items = uniform(count);
    arranger.arrange(items, 'auto', aspectRatio, false, undefined);
    const rowCounts = new Map();
    items.forEach(item => rowCounts.set(item.y, (rowCounts.get(item.y) || 0) + 1));
    assert.strictEqual(new Set(rowCounts.values()).size, 1,
      `${count} at aspect ${aspectRatio} is an exact fit, as this fixture requires`);
    const meanX = items.reduce((total, item) => total + item.x, 0) / count;
    const meanY = items.reduce((total, item) => total + item.y, 0) / count;
    assert.ok(Math.abs(meanX) < 1e-9, `${count} items at aspect ${aspectRatio}: centred in x (${meanX})`);
    assert.ok(Math.abs(meanY) < 1e-9, `${count} items at aspect ${aspectRatio}: centred in y (${meanY})`);
  });
}
{
  // The bounding box of the whole arrangement is symmetric about the origin, which is the same claim
  // stated without relying on a regular layout.
  const arranger = createGridArranger(10, 0);
  const items = uniform(6);
  arranger.arrange(items, { columns: 3 }, 1, false, undefined);
  const lefts = items.map(item => item.x + item.bb.x1);
  const rights = items.map(item => item.x + item.bb.x2);
  const tops = items.map(item => item.y + item.bb.y1);
  const bottoms = items.map(item => item.y + item.bb.y2);
  assert.ok(Math.abs(Math.min(...lefts) + Math.max(...rights)) < 1e-9, 'symmetric horizontally');
  assert.ok(Math.abs(Math.min(...tops) + Math.max(...bottoms)) < 1e-9, 'symmetric vertically');
}
{
  // PER-COLUMN WIDTHS AND PER-ROW HEIGHTS. This is the fixture that separates a content-sized grid from a
  // lattice: a wide item in column 0 and a tall item in row 1, so both extent families are exercised and
  // neither dimension is uniform.
  //
  //   col 0 holds a 40-wide and a 20-wide item -> width 40
  //   col 1 holds two 20-wide items            -> width 20
  //   row 0 holds two 20-tall items            -> height 20
  //   row 1 holds a 60-tall and a 20-tall item -> height 60
  const arranger = createGridArranger(10, 0);
  const items = [sized(40, 20), sized(20, 20), sized(20, 60), sized(20, 20)];
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);

  // Columns: 40 and 20 wide, gap 10 -> total 70, so column centres are at -15 and +25.
  assert.deepStrictEqual(items.map(item => round(item.x)), [-15, 25, -15, 25],
    'column 1 is pushed right by the wider column 0, not by an average');
  // Rows: 20 and 60 tall, gap 10 -> total 90, so row centres are at -35 and +15.
  assert.deepStrictEqual(items.map(item => round(item.y)), [-35, -35, 15, 15],
    'row 1 is placed by its own 60 height');
  // Nothing overlaps, which is what content sizing buys.
  const boxes = items.map(item => ({
    x1: item.x + item.bb.x1, y1: item.y + item.bb.y1,
    x2: item.x + item.bb.x2, y2: item.y + item.bb.y2,
  }));
  boxes.forEach((a, i) => boxes.forEach((b, j) => {
    if (i >= j) return;
    const overlaps = a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
    assert.ok(!overlaps, `items ${i} and ${j} do not overlap`);
  }));
}
{
  // BOXES THAT DO NOT STRADDLE THEIR ORIGIN are the reason left is tracked separately from right, and up
  // from down. Here every box sits entirely to the right of and below its own origin.
  const arranger = createGridArranger(10, 0);
  const items = [offsetBox(0, 0, 30, 10), offsetBox(0, 0, 10, 10)];
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  // colLeft is 0 for both columns; colRight is 30 and 10. Total width 40 + gap 10 = 50, so the first
  // origin sits at -25 and the second 30 + 10 further along.
  assert.strictEqual(round(items[0].x), -25, 'offset by the first column left extent, which is 0');
  assert.strictEqual(round(items[1].x), 15);
  // Still symmetric about the origin once the boxes are taken into account.
  const lefts = items.map(item => item.x + item.bb.x1);
  const rights = items.map(item => item.x + item.bb.x2);
  assert.ok(Math.abs(Math.min(...lefts) + Math.max(...rights)) < 1e-9, 'centred on the real extents');
}
{
  // An asymmetric box, where left and right extents differ within one item, so a single half-width would
  // place it wrongly.
  const arranger = createGridArranger(10, 0);
  const items = [offsetBox(-30, -5, 10, 5), offsetBox(-5, -5, 5, 5)];
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  // Column 0: left 30, right 10. Column 1: left 5, right 5. Total 50 + gap 10 = 60.
  // colLeft = [30, 5], colRight = [10, 5], so totalWidth = 35 + 15 + gap 10 = 60 and the first origin sits
  // at -60/2 + 30 = 0. The wide left extent of column 0 pushes its origin all the way to the centre.
  assert.strictEqual(round(items[0].x), 0, 'x = -60/2 + colLeft[0] = -30 + 30');
  assert.strictEqual(round(items[1].x), 25, 'then + right 10 + gap 10 + next left 5');
  // The arrangement is still symmetric about the origin on its real extents, which is the invariant that
  // does not depend on my arithmetic being right.
  const spans = items.map(item => [item.x + item.bb.x1, item.x + item.bb.x2]);
  assert.ok(Math.abs(Math.min(...spans.map(s => s[0])) + Math.max(...spans.map(s => s[1]))) < 1e-9,
    'centred on the real extents');
}

// --- arrange: where the empty cells go ------------------------------------------------------------
{
  // A LANDSCAPE GRID drops every empty cell from the FINAL ROW. Five items in a 2x3 grid: rows of 3 and 2.
  const arranger = createGridArranger(10, 0);
  const items = uniform(5);
  arranger.arrange(items, { columns: 3 }, 1, false, undefined);
  const rowsByY = new Map();
  items.forEach(item => rowsByY.set(item.y, (rowsByY.get(item.y) || 0) + 1));
  assert.deepStrictEqual([...rowsByY.values()], [3, 2], 'the ragged edge is all in the last row');
  // And the short row is still centred on its own contents rather than left-aligned.
  const lastRowY = Math.max(...items.map(item => item.y));
  const lastRow = items.filter(item => item.y === lastRowY).map(item => item.x);
  assert.ok(Math.abs(lastRow.reduce((a, b) => a + b, 0) / lastRow.length) > 0,
    'the short row starts at the row origin, so it is NOT re-centred -- pinned as found');
  assert.deepStrictEqual(lastRow.map(round), [-30, 0], 'it begins at the same x as every other row');
}
{
  // A LANDSCAPE GRID WITH THREE ROWS is needed to pin `shrinkAfterRow = rows - 1`. In a two-row grid the
  // shrink is invisible: the final row runs out of items at exactly the same place whether or not its
  // width was reduced, so an off-by-one there changes nothing.
  //
  // Ten items at aspect 1.6 gives a 3x4 grid with two empty cells. Correctly, rows 0 and 1 hold 4 and the
  // last holds 2. Shrinking one row too early would reduce the width from row 1, giving 4 + 2 + 2 and
  // pushing the remaining two items onto a FOURTH row that should not exist.
  const arranger = createGridArranger(10, 0);
  const items = uniform(10);
  arranger.arrange(items, 'auto', 1.6, false, undefined);
  const counts = new Map();
  items.forEach(item => counts.set(item.y, (counts.get(item.y) || 0) + 1));
  assert.deepStrictEqual([...counts.values()], [4, 4, 2], 'three rows, both empty cells in the last');
  assert.strictEqual(counts.size, 3, 'and exactly three rows, not four');
}
{
  // A PORTRAIT GRID drops ONE column from each of the last `emptyCells` rows, spreading the ragged edge.
  // Seven items at aspect 0.5 gives a 4x2 grid with one empty cell, so the last row has one item.
  const arranger = createGridArranger(10, 0);
  const items = uniform(7);
  arranger.arrange(items, 'auto', 0.5, false, undefined);
  const counts = new Map();
  items.forEach(item => counts.set(item.y, (counts.get(item.y) || 0) + 1));
  assert.deepStrictEqual([...counts.values()], [2, 2, 2, 1], 'four rows, the last one short');
}
{
  // A portrait grid with SEVERAL empty cells shortens SEVERAL ROWS BY ONE COLUMN EACH -- not one row by
  // several columns. That is the whole point of the branch: in a tall grid a single short row would barely
  // show, so the raggedness is spread instead.
  //
  // The counts here were found by probe rather than derived, since `ceil(sqrt(count * aspect))` makes the
  // number of empty cells hard to predict -- an earlier attempt used 12 items at aspect 0.25, which turns
  // out to be an exact 6x2 fit with no empty cells at all and so proved nothing.
  const arranger = createGridArranger(10, 0);
  const rowCountsFor = (count, aspectRatio) => {
    const items = uniform(count);
    arranger.arrange(items, 'auto', aspectRatio, false, undefined);
    const counts = new Map();
    items.forEach(item => counts.set(item.y, (counts.get(item.y) || 0) + 1));
    return [...counts.values()];
  };

  // 10 items at aspect 0.5 is a 4x3 grid with two empty cells, and the two short rows are the last two.
  assert.deepStrictEqual(rowCountsFor(10, 0.5), [3, 3, 2, 2], 'two rows short by one column each');
  // 25 at aspect 0.4 is a 7x4 grid with three empty, so three rows are short -- still by one each.
  assert.deepStrictEqual(rowCountsFor(25, 0.4), [4, 4, 4, 4, 3, 3, 3], 'three rows, one column each');

  // Stated as the general property across every portrait grid with spare cells: no row is more than one
  // column short, and the short rows are the trailing ones.
  [[10, 0.5], [13, 0.5], [16, 0.4], [19, 0.25], [22, 0.25], [25, 0.4], [26, 0.5]].forEach(
    ([count, aspectRatio]) => {
      const perRow = rowCountsFor(count, aspectRatio);
      const widest = Math.max(...perRow);
      const short = perRow.filter(n => n < widest);
      assert.ok(short.every(n => n === widest - 1),
        `${count}@${aspectRatio}: every short row is exactly one column shorter (${perRow})`);
      const firstShort = perRow.findIndex(n => n < widest);
      if (firstShort >= 0) {
        assert.ok(perRow.slice(firstShort).every(n => n < widest),
          `${count}@${aspectRatio}: the short rows are the trailing ones (${perRow})`);
      }
      assert.strictEqual(perRow.reduce((a, b) => a + b, 0), count, `${count}: every item was placed`);
    },
  );
}
{
  // THE SQUARE TIE-BREAKS. An exactly square grid follows the requested aspect ratio; a square grid with a
  // square request follows `preferRows`. Both branches produce a valid full placement, which is the
  // observable consequence -- the distinction is which rows end up short.
  // The observable consequence is WHICH ROWS END UP SHORT, not merely that a placement happens -- an
  // earlier version of this block only checked finiteness and so proved nothing about the tie-breaks.
  //
  // Seven items always give a 3x3 grid with two empty cells, so `actualAspect` is exactly 1 and the
  // tie-breaks decide. Landscape drops both cells from the final row, `[3, 3, 1]`; portrait drops one from
  // each of the last two, `[3, 2, 2]`. Those are plainly different, which is what makes the clauses testable.
  const arranger = createGridArranger(10, 0);
  const rowCountsFor = (count, aspectRatio, prefer) => {
    const items = uniform(count);
    arranger.arrange(items, 'auto', aspectRatio, prefer, undefined);
    const counts = new Map();
    items.forEach(item => counts.set(item.y, (counts.get(item.y) || 0) + 1));
    return [...counts.values()];
  };

  // A square grid with a square request and no `preferRows` falls through every clause: landscape.
  assert.deepStrictEqual(rowCountsFor(7, 1, false), [3, 3, 1], 'square + square + !preferRows: landscape');
  // The same grid with `preferRows` takes the third clause: portrait.
  assert.deepStrictEqual(rowCountsFor(7, 1, true), [3, 2, 2], 'square + square + preferRows: portrait');
  // A square grid with a TALL request takes the second clause, regardless of `preferRows`.
  assert.deepStrictEqual(rowCountsFor(7, 0.9, false), [3, 2, 2], 'square grid, tall request: portrait');
  // And a square grid with a wide request stays landscape.
  assert.deepStrictEqual(rowCountsFor(7, 1.1, false), [3, 3, 1], 'square grid, wide request: landscape');

  // Every one of those placed all seven items, which the row counts already imply but is worth stating.
  [[7, 1, false], [7, 1, true], [7, 0.9, false], [7, 1.1, false]].forEach(([count, aspectRatio, prefer]) => {
    const items = uniform(count);
    arranger.arrange(items, 'auto', aspectRatio, prefer, undefined);
    assert.ok(items.every(item => Number.isFinite(item.x) && Number.isFinite(item.y)),
      `${count}@${aspectRatio}/${prefer}: finite coordinates`);
    assert.strictEqual(new Set(items.map(item => `${round(item.x)},${round(item.y)}`)).size, count);
  });
}
{
  // EVERY ITEM IS PLACED, AND NOTHING SHARES A CELL, across a sweep of counts and shapes. This is the
  // property that a wrong `shrinkAfterRow` or `shrinkBy` breaks -- it either loses items off the end of a
  // row or stacks two in one place, while individual coordinates stay plausible.
  const arranger = createGridArranger(10, 0);
  [1, 2, 3, 5, 7, 8, 11, 13, 16, 17].forEach(count => {
    [[1, false], [1, true], [2, false], [0.5, false], [3, true]].forEach(([aspectRatio, prefer]) => {
      const items = uniform(count);
      arranger.arrange(items, 'auto', aspectRatio, prefer, undefined);
      const positions = new Set(items.map(item => `${round(item.x)},${round(item.y)}`));
      assert.strictEqual(positions.size, count,
        `${count} items at aspect ${aspectRatio} prefer=${prefer}: all distinct`);
      items.forEach(item => {
        assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y),
          `${count}/${aspectRatio}/${prefer}: finite coordinates`);
      });
    });
  });
}
{
  // ROWS ARE FILLED LEFT TO RIGHT, TOP TO BOTTOM, in the array's own order. A grid that placed items
  // column-major would still satisfy the distinctness sweep above.
  const arranger = createGridArranger(10, 0);
  const items = uniform(6);
  arranger.arrange(items, { columns: 3 }, 1, false, undefined);
  assert.ok(items[0].y === items[1].y && items[1].y === items[2].y, 'the first three share a row');
  assert.ok(items[0].x < items[1].x && items[1].x < items[2].x, 'and run left to right');
  assert.ok(items[3].y > items[0].y, 'the fourth starts a lower row');
  assert.strictEqual(round(items[3].x), round(items[0].x), 'back at the row start');
}

// --- arrange: the gap ----------------------------------------------------------------------------
{
  // The gap is `(basePadding + paddingProportion * meanSize) * tightnessSpacing`. With the proportional
  // term at zero and neutral tightness, it is the base padding exactly.
  const spacing = tightnessToSpacing(undefined);
  const arranger = createGridArranger(10, 0);
  const items = uniform(2, 20, 20);
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  assert.strictEqual(round(items[1].x - items[0].x), round(20 + 10 * spacing),
    'centre spacing is item width plus the gap');
}
{
  // THE PROPORTIONAL TERM SCALES WITH CONTENT, so a grid of large items gets proportionally larger
  // gutters rather than looking cramped. Mean size is the mean of sqrt(area), a length.
  const spacing = tightnessToSpacing(undefined);
  const arranger = createGridArranger(10, 0.5);
  const small = uniform(2, 20, 20);
  arranger.arrange(small, { columns: 2 }, 1, false, undefined);
  const smallGap = (small[1].x - small[0].x) - 20;
  assert.strictEqual(round(smallGap), round((10 + 0.5 * 20) * spacing), 'sqrt(20*20) = 20');

  const large = uniform(2, 100, 100);
  arranger.arrange(large, { columns: 2 }, 1, false, undefined);
  const largeGap = (large[1].x - large[0].x) - 100;
  assert.strictEqual(round(largeGap), round((10 + 0.5 * 100) * spacing), 'sqrt(100*100) = 100');
  assert.ok(largeGap > smallGap, 'larger items, larger gutters');
}
{
  // MEAN SIZE IS THE MEAN OF sqrt(area), NOT sqrt(mean area) and not a mean of widths. A mix of a big and
  // a small square separates them: sqrt(area) gives (40 + 20) / 2 = 30, while sqrt of the mean area would
  // be sqrt((1600 + 400) / 2) = 31.62.
  const spacing = tightnessToSpacing(undefined);
  const arranger = createGridArranger(0, 1);
  const items = [sized(40, 40), sized(20, 20)];
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  // Column 0 is 40 wide, column 1 is 20, so centre spacing is 20 + gap + 10.
  const gap = (items[1].x - items[0].x) - 30;
  assert.strictEqual(round(gap), round(30 * spacing), 'mean of sqrt(area) = 30');
  assert.notStrictEqual(round(gap), round(Math.sqrt(1000) * spacing), 'not sqrt of the mean area');
}
{
  // A NON-SQUARE box uses sqrt(w*h), so a 40x10 item contributes 20 rather than 40 or 25.
  const spacing = tightnessToSpacing(undefined);
  const arranger = createGridArranger(0, 1);
  const items = [sized(40, 10), sized(40, 10)];
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  const gap = (items[1].x - items[0].x) - 40;
  assert.strictEqual(round(gap), round(20 * spacing), 'sqrt(40 * 10) = 20');
}
{
  // TIGHTNESS MULTIPLIES the whole gap. A tighter dial gives a smaller gutter, and the relationship is
  // exactly the `tightnessToSpacing` factor -- so the two modules stay in step.
  const arranger = createGridArranger(10, 0);
  const gapAt = tightness => {
    const items = uniform(2, 20, 20);
    arranger.arrange(items, { columns: 2 }, 1, false, tightness);
    return (items[1].x - items[0].x) - 20;
  };
  assert.strictEqual(round(gapAt(undefined)), round(10 * tightnessToSpacing(undefined)));
  assert.strictEqual(round(gapAt(10)), round(10 * tightnessToSpacing(10)), 'tightest');
  assert.strictEqual(round(gapAt(0)), round(10 * tightnessToSpacing(0)), 'loosest');
  assert.ok(gapAt(10) < gapAt(0), 'a tighter dial is a smaller gutter');
}
{
  // The constructor defaults are 10 and 0.05, and they are used when nothing is passed.
  const spacing = tightnessToSpacing(undefined);
  const defaults = createGridArranger();
  const items = uniform(2, 20, 20);
  defaults.arrange(items, { columns: 2 }, 1, false, undefined);
  assert.strictEqual(round((items[1].x - items[0].x) - 20), round((10 + 0.05 * 20) * spacing));
}
{
  // `arrange`'s own defaults: 'auto' shape and an aspect ratio of 1.
  const arranger = createGridArranger(10, 0);
  const explicit = uniform(4);
  const implicit = uniform(4);
  arranger.arrange(explicit, 'auto', 1, undefined, undefined);
  arranger.arrange(implicit);
  assert.deepStrictEqual(implicit.map(at), explicit.map(at), 'the defaults match an explicit call');
}

// --- arrange: the preserved artifact oddities -----------------------------------------------------
{
  // THE DELIBERATE NaN, preserved. `x += colRight[col] + gap + colLeft[col + 1]` reads past the end of
  // `colLeft` on the last column of a full row, making the running `x` NaN. It is harmless because the
  // next iteration resets `x` to the row start, or the loop ends -- but "harmless" should be a fact, so
  // every placement above and here is checked for finiteness.
  //
  // The case that would expose it is a full final row, where the NaN is produced on the very last
  // iteration and nothing resets it. Nothing reads `x` after that, so no item is affected.
  const arranger = createGridArranger(10, 0);
  const exactFit = uniform(6);
  arranger.arrange(exactFit, { columns: 3 }, 1, false, undefined);
  assert.ok(exactFit.every(item => Number.isFinite(item.x) && Number.isFinite(item.y)),
    'a grid with no empty cells still places every item finitely');
  // A single item is the smallest version of the same situation: one full row of one column.
  const single = uniform(1);
  arranger.arrange(single, 'auto', 1, false, undefined);
  assert.deepStrictEqual(single.map(at), [[0, 0]], 'one item sits exactly on the origin');
}
{
  // THE DEAD RUNNING-MEAN CONTINUATION, preserved. The placement loop keeps updating `meanSize`, but the
  // gap was already computed from the first pass, so the second accumulation cannot affect anything.
  //
  // Asserted as an equivalence: the gap for a given item set depends only on that set, so arranging the
  // same items twice through the same arranger gives identical results. If the dead update leaked into
  // the gap, a second call would differ -- the accumulator would carry forward.
  const arranger = createGridArranger(10, 0.5);
  const first = uniform(4, 30, 30);
  const second = uniform(4, 30, 30);
  arranger.arrange(first, 'auto', 1, false, undefined);
  arranger.arrange(second, 'auto', 1, false, undefined);
  assert.deepStrictEqual(second.map(at), first.map(at), 'the arranger is stateless across calls');
  // And the same array arranged twice is idempotent, since `bb` is not modified.
  const repeated = uniform(4, 30, 30);
  arranger.arrange(repeated, 'auto', 1, false, undefined);
  const once = repeated.map(at);
  arranger.arrange(repeated, 'auto', 1, false, undefined);
  assert.deepStrictEqual(repeated.map(at), once, 'arranging twice changes nothing');
}
{
  // Items are mutated IN PLACE and their boxes left alone, which callers depend on -- `bb` is read again
  // on the next arrange.
  const arranger = createGridArranger(10, 0);
  const items = uniform(2, 20, 20);
  const boxes = items.map(item => ({ ...item.bb }));
  arranger.arrange(items, { columns: 2 }, 1, false, undefined);
  items.forEach((item, index) => {
    assert.deepStrictEqual(item.bb, boxes[index], `item ${index} kept its box`);
    assert.strictEqual(typeof item.x, 'number', 'and gained coordinates');
  });
}
{
  // An empty item list does not throw, and returns the same empty array.
  const arranger = createGridArranger(10, 0);
  const items = [];
  assert.strictEqual(arranger.arrange(items, 'auto', 1, false, undefined), items);
}

console.log('MODULE: all assertions passed');
