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
} from '../src/packing-core/gridArranger.js';
import {
  GROUP_SHAPE, assignLegacyRadii, enclosingCircleOf, sizeAndCentre, sizeAround, tightnessToSpacing,
} from '../src/layout-core/layoutSizing.js';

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
  // The expected factors are LITERALS, not `tightnessToSpacing(...)` calls. Written as calls, these
  // three assertions held for any spacing curve whatsoever -- including a constant one -- because the
  // function under test supplied both sides. The multipliers are 1 at neutral, 0.2 at maximum tightness
  // and 7 at minimum, which is the curve pinned independently in the `tightnessToSpacing` block below.
  assert.strictEqual(round(gapAt(undefined)), 10, 'neutral tightness leaves the base padding alone');
  assert.strictEqual(round(gapAt(10)), 2, 'tightest: base padding times 0.2');
  assert.strictEqual(round(gapAt(0)), 70, 'loosest: base padding times 7');
  assert.strictEqual(round(gapAt(7.5)), 6, 'and the segment between');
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

/* ==================================================================================================
 * src/layoutSizing.js
 *
 * The spacing dial this suite already imports, plus the group-sizing functions that sit beside it and
 * had no assertions anywhere. Covered here because `tightnessToSpacing` is the arranger's own gap
 * multiplier and the two have to stay in step -- but the existing arranger assertions used
 * `tightnessToSpacing` on BOTH sides of the comparison, which made them true of any curve at all. The
 * literals above and the curve below replace that.
 *
 * Artifact provenance (8916-8988):
 *   `kg` -> `enclosingCircleOf`   `Cg` -> `sizeAndCentre`   `Sg` -> `sizeAround`
 *   `Lg` -> `assignLegacyRadii`   `Bg` -> `tightnessToSpacing`
 *
 * The facts worth pinning:
 *
 *  - `sizeAndCentre` reports the SPAN between the extremes; `sizeAround` reports TWICE THE FURTHEST
 *    REACH from a given centre. For an off-centre group the second is larger, and that difference is
 *    the whole reason both exist. A centred fixture cannot see it, so none of the fixtures below are
 *    centred.
 *  - Dimensions are rounded **UP**, because a size reserves space. Fractional fixtures throughout.
 *  - `sizeAndCentre`'s shape test is `=== 'rectangle'`, so ANY other value -- including a typo -- takes
 *    the CIRCLE branch. Pinned, because it means the rectangle spelling is load-bearing.
 *  - The circle branch calls `enclosingCircleOf` WITHOUT the padding and applies it as
 *    `2 * Math.ceil(r + padding)`, so the padding is not doubled and the ceiling happens after it.
 *  - `enclosingCircleOf` VALIDATES its inputs and throws, rather than letting a NaN reach the solver.
 *  - `tightnessToSpacing` is TWO segments meeting at 1, deliberately ASYMMETRIC: sevenfold looser,
 *    only fivefold tighter.
 * ================================================================================================== */

/** An item at `(x, y)` with a box of the given half-extents, in the shape `boundsOfCachedBoxes` reads. */
const boxedAt = (x, y, halfWidth, halfHeight) => ({
  x, y, bb: { x1: -halfWidth, y1: -halfHeight, x2: halfWidth, y2: halfHeight },
});

// --- tightnessToSpacing: the curve, as literals ---------------------------------------------------
{
  // NEUTRAL IS 1, at the middle of the 0..10 dial, so tightness 5 leaves a layout's natural spacing
  // untouched. Everything else is measured against that.
  assert.strictEqual(tightnessToSpacing(5), 1);
  // THE TWO ENDS, and they are NOT symmetric: loosening stretches sevenfold, tightening only compresses
  // to a fifth. Swapping the two constants, or making them symmetric, is the plausible tidy-up.
  assert.strictEqual(round(tightnessToSpacing(10)), 0.2, 'tightest');
  assert.strictEqual(tightnessToSpacing(0), 7, 'loosest');
  assert.notStrictEqual(tightnessToSpacing(0), 1 / tightnessToSpacing(10), 'deliberately asymmetric');
  // THE LOOSE SEGMENT is linear from 7 at 0 to 1 at 5, so a step of 1 on the dial is a step of 1.2.
  assert.strictEqual(round(tightnessToSpacing(1)), 5.8);
  assert.strictEqual(round(tightnessToSpacing(2)), 4.6);
  assert.strictEqual(round(tightnessToSpacing(2.5)), 4);
  assert.strictEqual(round(tightnessToSpacing(4)), 2.2);
  // THE TIGHT SEGMENT is linear from 1 at 5 to 0.2 at 10, so a step of 1 is a step of 0.16.
  assert.strictEqual(round(tightnessToSpacing(6)), 0.84);
  assert.strictEqual(round(tightnessToSpacing(7.5)), 0.6);
  assert.strictEqual(round(tightnessToSpacing(9)), 0.36);
  // THE JOIN. The test is `> 5`, so 5 itself takes the LOOSE segment -- which agrees at the join, and
  // is asserted from both sides so a boundary flip has nowhere to hide.
  assert.strictEqual(tightnessToSpacing(5), 1);
  assert.strictEqual(round(tightnessToSpacing(5.0001)), round(1 - 0.0001 * 0.16));
  assert.strictEqual(round(tightnessToSpacing(4.9999)), round(1 + 0.0001 * 1.2));
  // OUT OF RANGE AND UNUSABLE VALUES ARE CLAMPED to the dial rather than extrapolated, so a dial of 20
  // is not a spacing of -1.4 and a missing dial is neutral rather than NaN.
  assert.strictEqual(round(tightnessToSpacing(20)), 0.2);
  assert.strictEqual(tightnessToSpacing(-5), 7);
  assert.strictEqual(tightnessToSpacing(undefined), 1, 'unusable is treated as 5, not as 0');
  assert.strictEqual(tightnessToSpacing(null), 1);
  assert.strictEqual(tightnessToSpacing(NaN), 1);
  assert.strictEqual(tightnessToSpacing('7'), 1, 'a numeric string is not a number');
  // MONOTONIC DECREASING across the whole dial, which is what makes the dial a dial.
  for (let dial = 0; dial < 10; dial += 0.5) {
    assert.ok(tightnessToSpacing(dial) > tightnessToSpacing(dial + 0.5), `decreasing at ${dial}`);
  }
}

// --- GROUP_SHAPE ---------------------------------------------------------------------------------
{
  assert.deepStrictEqual({ ...GROUP_SHAPE }, { rectangle: 'rectangle', circle: 'circle' });
  assert.strictEqual(Object.isFrozen(GROUP_SHAPE), true);
}

// --- enclosingCircleOf ---------------------------------------------------------------------------
{
  // The smallest circle containing every item's circle. Two radius-5 discs 10 apart give a radius-10
  // circle centred between them -- and the centre is NOT the origin, so a fixture-independent centre
  // calculation is visible.
  const items = [{ x: 0, y: 0, r: 5 }, { x: 10, y: 0, r: 5 }];
  assert.deepStrictEqual(enclosingCircleOf(items), { x: 5, y: 0, r: 10 });
  // PADDING GROWS EVERY RADIUS, so the enclosing radius grows by the same amount -- once, not twice.
  assert.deepStrictEqual(enclosingCircleOf(items, 2), { x: 5, y: 0, r: 12 });
  assert.strictEqual(enclosingCircleOf(items, 0).r, 10, 'and zero padding is the default');
  // A MISSING RADIUS IS ZERO, not undefined: a point item still participates.
  assert.deepStrictEqual(enclosingCircleOf([{ x: 0, y: 0 }, { x: 10, y: 0 }]), { x: 5, y: 0, r: 5 });
  assert.deepStrictEqual(enclosingCircleOf([{ x: 4, y: 6 }]), { x: 4, y: 6, r: 0 });
  // NOTHING TO ENCLOSE is a zero circle at the origin, rather than undefined.
  assert.deepStrictEqual(enclosingCircleOf([]), { x: 0, y: 0, r: 0 });
  assert.deepStrictEqual(enclosingCircleOf({}), { x: 0, y: 0, r: 0 });
  // Padding is applied to the radii, so an empty collection is still a ZERO circle -- the padding has
  // nothing to pad.
  assert.deepStrictEqual(enclosingCircleOf([], 5), { x: 0, y: 0, r: 0 });
}
{
  // A KEYED OBJECT works as well as an array, because layouts hold node collections in both shapes.
  assert.deepStrictEqual(
    enclosingCircleOf({ a: { x: 0, y: 0, r: 5 }, b: { x: 10, y: 0, r: 5 } }),
    { x: 5, y: 0, r: 10 },
  );
  // THE OPTIONAL OFFSET is added to the position, which is how a layout sizes a provisional move
  // without committing it. `dx` and `dy` are separate and distinct here.
  assert.deepStrictEqual(enclosingCircleOf([{ x: 1, y: 2, r: 0, dx: 10, dy: 20 }]),
    { x: 11, y: 22, r: 0 });
  // A missing offset contributes 0, not NaN.
  assert.deepStrictEqual(enclosingCircleOf([{ x: 1, y: 2, r: 0, dx: 10 }]), { x: 11, y: 2, r: 0 });
  // A ZERO offset is honoured rather than being replaced by the default -- `?? 0`, not `|| 0`, so this
  // is the same answer either way; asserted because a `||` spelling would also drop a NEGATIVE offset
  // of -0 and is the plausible respelling.
  assert.deepStrictEqual(enclosingCircleOf([{ x: 1, y: 2, r: 0, dx: 0, dy: 0 }]), { x: 1, y: 2, r: 0 });
}
{
  // INPUTS ARE VALIDATED AT THE DOOR. A NaN anywhere would otherwise poison the enclosing-circle solver
  // and surface as a NaN size far from its cause. All three coordinates are checked, so each is
  // exercised alone.
  assert.throws(() => enclosingCircleOf([{ x: NaN, y: 0, r: 1 }]), /Inputs must be finite/);
  assert.throws(() => enclosingCircleOf([{ x: 0, y: NaN, r: 1 }]), /Inputs must be finite/);
  assert.throws(() => enclosingCircleOf([{ x: 0, y: 0, r: NaN }]), /Inputs must be finite/);
  assert.throws(() => enclosingCircleOf([{ x: Infinity, y: 0, r: 1 }]), /Inputs must be finite/);
  // The PADDED radius is what is checked, so an infinite padding is caught even with finite radii.
  assert.throws(() => enclosingCircleOf([{ x: 0, y: 0, r: 1 }], Infinity), /Inputs must be finite/);
  // And the OFFSET is checked as part of the position rather than separately.
  assert.throws(() => enclosingCircleOf([{ x: 0, y: 0, r: 1, dx: NaN }]), /Inputs must be finite/);
  // A valid item alongside an invalid one still throws -- the check is per item, not on the result.
  assert.throws(
    () => enclosingCircleOf([{ x: 0, y: 0, r: 1 }, { x: NaN, y: 0, r: 1 }]),
    /Inputs must be finite/,
  );
}

// --- sizeAndCentre -------------------------------------------------------------------------------
{
  // RECTANGULAR SIZING is the SPAN of the union of the items' boxes. Two 10x10 boxes at (0,0) and
  // (20,10) span x from -5 to 25 and y from -5 to 15: 30 by 20. Deliberately unequal, and deliberately
  // not centred on the origin.
  const items = [boxedAt(0, 0, 5, 5), boxedAt(20, 10, 5, 5)];
  assert.deepStrictEqual(sizeAndCentre(items, GROUP_SHAPE.rectangle, false), { width: 30, height: 20 });
  // PADDING IS ADDED ON BOTH SIDES -- `2 * padding`, not one.
  assert.deepStrictEqual(sizeAndCentre(items, GROUP_SHAPE.rectangle, false, 3),
    { width: 36, height: 26 });
  // ROUNDED UP, because a size reserves space and rounding down would let content spill out. A
  // fractional span is the only fixture that can see it.
  const fractional = [boxedAt(0, 0, 0.25, 1.75)];
  assert.deepStrictEqual(sizeAndCentre(fractional, GROUP_SHAPE.rectangle, false),
    { width: 1, height: 4 }, '0.5 and 3.5 both round up');
  assert.deepStrictEqual(sizeAndCentre([boxedAt(0, 0, 5, 5)], GROUP_SHAPE.rectangle, false, 0.5),
    { width: 11, height: 11 }, 'and so does a fractional padding');
  // NOTHING TO SIZE is a zero size rather than undefined or a throw.
  assert.deepStrictEqual(sizeAndCentre([], GROUP_SHAPE.rectangle, false), { width: 0, height: 0 });
  assert.deepStrictEqual(sizeAndCentre({}, GROUP_SHAPE.rectangle, false), { width: 0, height: 0 });
  // Padding does not conjure a size out of an empty group.
  assert.deepStrictEqual(sizeAndCentre([], GROUP_SHAPE.rectangle, false, 10), { width: 0, height: 0 });
}
{
  // RECENTRING moves the items so the group's centre lands on the ORIGIN, and it is OPT-IN. The centre
  // of the fixture above is (10, 5), so the items end up at (-10, -5) and (10, 5) -- distinct numbers
  // in x and y, so a transposed centre cannot pass.
  const items = [boxedAt(0, 0, 5, 5), boxedAt(20, 10, 5, 5)];
  const size = sizeAndCentre(items, GROUP_SHAPE.rectangle, true);
  assert.deepStrictEqual(size, { width: 30, height: 20 }, 'the size is unchanged by recentring');
  assert.deepStrictEqual(items.map(item => [item.x, item.y]), [[-10, -5], [10, 5]]);
  // Without the flag, nothing moves.
  const still = [boxedAt(0, 0, 5, 5), boxedAt(20, 10, 5, 5)];
  sizeAndCentre(still, GROUP_SHAPE.rectangle, false);
  assert.deepStrictEqual(still.map(item => [item.x, item.y]), [[0, 0], [20, 10]]);
  // The MOVE IS APPLIED TO x AND y, not to the offsets -- an offset is provisional and is not committed.
  const offset = [{ x: 10, y: 20, dx: 1, dy: 2, bb: { x1: 0, y1: 0, x2: 0, y2: 0 } }];
  sizeAndCentre(offset, GROUP_SHAPE.rectangle, true);
  assert.deepStrictEqual([offset[0].x, offset[0].y, offset[0].dx, offset[0].dy], [0, 0, 1, 2]);
  // A keyed collection recentres too.
  const keyed = { a: boxedAt(0, 0, 5, 5), b: boxedAt(20, 10, 5, 5) };
  sizeAndCentre(keyed, GROUP_SHAPE.rectangle, true);
  assert.deepStrictEqual([keyed.a.x, keyed.a.y], [-10, -5]);
  // An EMPTY group with recentring on is a no-op rather than a move by NaN.
  const empty = [];
  assert.deepStrictEqual(sizeAndCentre(empty, GROUP_SHAPE.rectangle, true), { width: 0, height: 0 });
}
{
  // CIRCULAR SIZING reports a SQUARE whose side is the diameter, so a caller can treat both shapes
  // uniformly. Two radius-5 discs 11 apart enclose in a radius-10.5 circle: diameter 21, but the radius
  // is ceilinged FIRST, so the answer is 22 rather than 21.
  const items = [{ x: 0, y: 0, r: 5 }, { x: 11, y: 0, r: 5 }];
  assert.deepStrictEqual(sizeAndCentre(items, GROUP_SHAPE.circle, false), { width: 22, height: 22 });
  // `2 * Math.ceil(r + padding)`: the padding is added BEFORE the ceiling and the doubling, so 1.5 of
  // padding on a 10.5 radius is ceil(12) = 12, i.e. 24 -- not 21 + 3 and not 22 + 3.
  assert.deepStrictEqual(sizeAndCentre(items, GROUP_SHAPE.circle, false, 1.5),
    { width: 24, height: 24 });
  // Recentring uses the CIRCLE's centre, which is (5.5, 0) here -- not the box centre and not the mean.
  const recentred = [{ x: 0, y: 0, r: 5 }, { x: 11, y: 0, r: 5 }];
  sizeAndCentre(recentred, GROUP_SHAPE.circle, true);
  assert.deepStrictEqual(recentred.map(item => [item.x, item.y]), [[-5.5, 0], [5.5, 0]]);
  // An empty group is a zero-by-zero square, via the zero circle.
  assert.deepStrictEqual(sizeAndCentre([], GROUP_SHAPE.circle, false), { width: 0, height: 0 });
}
{
  // THE SHAPE TEST IS `=== 'rectangle'`, so ANY other value falls through to the circle branch --
  // including a misspelling. That is worth pinning rather than "fixing": a caller passing `'rect'`
  // gets a circle, silently.
  const items = [{ x: 0, y: 0, r: 5 }, { x: 11, y: 0, r: 5 }];
  const circular = sizeAndCentre(items, GROUP_SHAPE.circle, false);
  assert.deepStrictEqual(sizeAndCentre(items, 'rect', false), circular, 'a typo is a circle');
  assert.deepStrictEqual(sizeAndCentre(items, undefined, false), circular);
  assert.deepStrictEqual(sizeAndCentre(items, 'Rectangle', false), circular, 'and it is case sensitive');
}

// --- sizeAround: TWICE THE REACH, not the span ---------------------------------------------------
{
  // The same fixture as `sizeAndCentre`, measured about the ORIGIN, which is not its natural centre.
  // Reaches are 5 left / 25 right and 5 up / 15 down, so the size is 2*25 by 2*15 -- LARGER than the
  // 30x20 span, which is the entire point: the space has to hold the group without moving it.
  const items = [boxedAt(0, 0, 5, 5), boxedAt(20, 10, 5, 5)];
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.rectangle, { x: 0, y: 0 }),
    { width: 50, height: 30 });
  assert.deepStrictEqual(sizeAndCentre(items, GROUP_SHAPE.rectangle, false), { width: 30, height: 20 },
    'and the span is smaller, which is the difference between the two functions');
  // PADDING IS INSIDE THE DOUBLING: `2 * (max + padding)`, so 2 of padding adds 4 to each dimension.
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.rectangle, { x: 0, y: 0 }, 2),
    { width: 54, height: 34 });
  // THE MAXIMUM OF THE TWO REACHES, so a centre outside the group entirely still reports a size that
  // contains it. Here both x reaches are to the right of the centre, and the further one wins.
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.rectangle, { x: -100, y: 0 }),
    { width: 250, height: 30 }, '2 * (100 + 25)');
  // At the natural centre the two agree -- which is exactly why a centred fixture proves nothing.
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.rectangle, { x: 10, y: 5 }),
    { width: 30, height: 20 });
  // ROUNDED UP here too.
  assert.deepStrictEqual(sizeAround([boxedAt(0, 0, 0.25, 0.25)], GROUP_SHAPE.rectangle, { x: 0, y: 0 }),
    { width: 1, height: 1 }, '2 * 0.25 = 0.5, ceiled to 1');
  // No boxes at all is a zero size, returned EARLY rather than falling through to the circle branch.
  assert.deepStrictEqual(sizeAround([], GROUP_SHAPE.rectangle, { x: 0, y: 0 }), { width: 0, height: 0 });
  assert.deepStrictEqual(sizeAround([], GROUP_SHAPE.rectangle, { x: 0, y: 0 }, 10),
    { width: 0, height: 0 });
}
{
  // CIRCULAR: the reach is the DISTANCE TO THE ITEM'S FAR EDGE -- centre distance plus its radius --
  // and the largest wins. A disc of radius 5 at (11, 0) reaches 16 from the origin; the one at the
  // origin reaches 5. So 2 * ceil(16) = 32.
  const items = [{ x: 0, y: 0, r: 5 }, { x: 11, y: 0, r: 5 }];
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.circle, { x: 0, y: 0 }),
    { width: 32, height: 32 });
  // Padding is inside the ceiling, as in `sizeAndCentre`: ceil(16 + 1.5) = 18, so 36.
  assert.deepStrictEqual(sizeAround(items, GROUP_SHAPE.circle, { x: 0, y: 0 }, 1.5),
    { width: 36, height: 36 });
  // THE RUNNING MAXIMUM, not the last item's reach. The fixture above happens to end on its furthest
  // item, so it passes a "last one wins" implementation; this one puts the furthest FIRST.
  const furthestFirst = [{ x: 11, y: 0, r: 5 }, { x: 0, y: 0, r: 5 }];
  assert.deepStrictEqual(sizeAround(furthestFirst, GROUP_SHAPE.circle, { x: 0, y: 0 }),
    { width: 32, height: 32 }, 'the first item still sets the size');
  // THE DISTANCE IS EUCLIDEAN, not axis-aligned: a disc at (3, 4) is 5 away, not 7 and not 4.
  assert.deepStrictEqual(sizeAround([{ x: 3, y: 4, r: 1 }], GROUP_SHAPE.circle, { x: 0, y: 0 }),
    { width: 12, height: 12 }, '2 * (5 + 1)');
  // And the centre is subtracted from the item, so an offset centre shortens the reach.
  assert.deepStrictEqual(sizeAround([{ x: 3, y: 4, r: 1 }], GROUP_SHAPE.circle, { x: 3, y: 4 }),
    { width: 2, height: 2 });
  // THE OFFSET participates here too.
  assert.deepStrictEqual(
    sizeAround([{ x: 0, y: 0, r: 1, dx: 3, dy: 4 }], GROUP_SHAPE.circle, { x: 0, y: 0 }),
    { width: 12, height: 12 },
  );
  // THE REACH STARTS AT ZERO, so an empty group is zero-by-zero rather than negative or NaN.
  assert.deepStrictEqual(sizeAround([], GROUP_SHAPE.circle, { x: 0, y: 0 }), { width: 0, height: 0 });
  assert.deepStrictEqual(sizeAround({}, GROUP_SHAPE.circle, { x: 5, y: 5 }), { width: 0, height: 0 });
  // A keyed collection, again.
  assert.deepStrictEqual(
    sizeAround({ a: { x: 0, y: 0, r: 5 }, b: { x: 11, y: 0, r: 5 } }, GROUP_SHAPE.circle,
      { x: 0, y: 0 }),
    { width: 32, height: 32 },
  );
  // And the same `=== 'rectangle'` fall-through.
  assert.deepStrictEqual(sizeAround(items, 'rect', { x: 0, y: 0 }), { width: 32, height: 32 });
}

// --- assignLegacyRadii ---------------------------------------------------------------------------
{
  // Writes `r` onto each of a component's vertices, from the metrics' own `legacyRadius(id, includeLabels)`.
  // Written rather than returned because the force and circular layouts read `r` in their inner loops.
  const asked = [];
  const metrics = {
    legacyRadius(id, includeLabels) {
      asked.push([id, includeLabels]);
      return includeLabels ? { a: 10, b: 20 }[id] : { a: 5, b: 7 }[id];
    },
  };
  const component = { vertices: { a: { id: 'a', x: 1 }, b: { id: 'b', x: 2 } } };
  assert.strictEqual(assignLegacyRadii(component, metrics, true), undefined, 'nothing is returned');
  assert.strictEqual(component.vertices.a.r, 10);
  assert.strictEqual(component.vertices.b.r, 20, 'and the two radii differ');
  assert.strictEqual(component.vertices.a.x, 1, 'existing properties survive the assign');
  // THE ID COMES FROM THE VERTEX, and `includeLabels` is passed THROUGH -- so a hardcoded `true` or a
  // vertex key used as the id would be visible. The keys and the ids are deliberately the same here,
  // so a third case separates them below.
  assert.deepStrictEqual(asked, [['a', true], ['b', true]]);
  // With labels EXCLUDED the radii are different, which is what makes the flag observable at all.
  assignLegacyRadii(component, metrics, false);
  assert.strictEqual(component.vertices.a.r, 5);
  assert.strictEqual(component.vertices.b.r, 7);
  // THE VERTEX'S OWN `id`, not its key in the collection.
  const renamed = { vertices: { key1: { id: 'a' } } };
  assignLegacyRadii(renamed, metrics, true);
  assert.strictEqual(renamed.vertices.key1.r, 10, 'looked up by id, not by key');
  // An empty component is a no-op.
  const bare = { vertices: {} };
  assignLegacyRadii(bare, metrics, true);
  assert.deepStrictEqual(bare.vertices, {});
}

console.log('MODULE: all assertions passed');
