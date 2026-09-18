/**
 * Persisted suite for the packing and placement family:
 *
 *   src/binPacking.js       the first-fit grid packer and its lazily subdivided bins
 *   src/rectPacking.js      the group-box packing layout, and the pin layout
 *   src/pack.js             the strategy dispatcher that composes the two phases
 *   src/comboPacking.js     shared combo constants and the padding heuristic
 *   src/concavity.js        concave hull extraction from a triangulation
 *   src/radialPlacement.js  concentric shells, filled outermost first
 *   src/gridPlacement.js    the square grid and the ring
 *   src/arrange.js          the shape x position dispatcher over all of the above
 *
 * The assertions are written as RELATIONSHIPS rather than transcribed coordinates wherever the
 * geometry allows it, because every one of these modules derives its numbers from an area or an
 * angle solve and a transcribed constant would only re-state the arithmetic:
 *
 *   packing        no two packed rectangles overlap, and every one stays inside the reported
 *                  bounds. That pair is the whole contract of a packer; a first-fit bug shows up
 *                  as an overlap long before it shows up as a wrong coordinate.
 *   determinism    the same input packs to the same output. `DynamicBins` mutates shared row and
 *                  column records, so a stale index would make a second run differ from the first.
 *   ring / radial  points sit at a COMMON distance from the origin and at EVENLY SPACED angles.
 *                  Checked as a set of pairwise relationships, so the assertion holds whatever the
 *                  solved radius turns out to be.
 *   hull           the boundary `concave` returns encloses every input point.
 *
 * Degenerate input is covered throughout — empty lists, single items, zero-size rectangles and a
 * zero item radius — because several of these modules reach `NaN` or `Infinity` on such input
 * without throwing, and two of those are documented as preserved artifact behaviour.
 *
 * PARTIAL COVERAGE, and why:
 *
 *  - `arrange`'s `tidy` position handler and `tidyArrange` run a real `createLayoutFactory` pack
 *    over a synthesised analysis graph. Driven here through `arrange` on a small edgeless graph;
 *    what is asserted is the completion contract and that the arranged set stays rigid, not the
 *    packing numerics, which belong to `rectPacking`/`diskPacking` and are asserted directly above.
 *  - `rectPacking`'s `smallestPaddedExtent`, `snapToMultiple` and `paddedExtent` are module-private.
 *    They are exercised through `RectPacking.run` with padding on, and their observable consequence
 *    (boxes grown to a common step, still non-overlapping) is what is asserted.
 *  - `pack.createPackingStrategy`'s `circle`/`adaptive` branches return `diskPacking` layouts. Only
 *    the dispatch and the documented in-place option mutation are asserted here; the layouts
 *    themselves are covered by `core-disk-packing.mjs`.
 *
 * Run: node tests/suite-packing.mjs
 */
import assert from 'node:assert';

import { DynamicBins, estimateDimensions, Solver, binPacking } from '../src/packing-core/binPacking.js';
import {
  RECT_PACKING_DEFAULTS, RectPacking, createRectPacking, rectPacking,
  PinLayout, createPin, pin,
} from '../src/layout/packing/rectPacking.js';
import {
  PACKING_STRATEGIES, PACK_DEFAULTS, ADAPTIVE_PACKING_OVERRIDES,
  createPackingStrategy, createPack, pack,
} from '../src/layout/packing/pack.js';
import {
  COMBO_ID_PREFIX, COMBO_LINK_ID_PREFIX, TWO_PI, HALF_PI, paddingMultiplier,
} from '../src/combos/comboPacking.js';
import {
  longestSideConcavity, circleConcavity, concave, concavity,
} from '../src/geometry/concavity.js';
import {
  placeShell, radialPlacement, knownIds, translateArranged,
} from '../src/layout/packing/radialPlacement.js';
import { gridPlacement, ringPlacement } from '../src/layout/packing/gridPlacement.js';
import { tidyArrange, arrange } from '../src/layout/packing/arrange.js';

import * as boxes from '../src/geometry/box.js';
import { STYLE } from '../src/core/constants.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { noopLayout } from '../src/layout-core/layoutCommon.js';
import { buildProperty } from '../src/core/propertyBags.js';
import { fromArray, drainToArray } from '../src/core/lazyIterators.js';
import { SMALL_EPSILON } from '../src/core/random.js';
import { triangulate } from '../src/geometry/delaunay.js';
import { tensorFrom } from '../src/geometry/tensor.js';
import { GroupPacking } from '../src/packing-core/diskPacking.js';
import { PhasedLayout } from '../src/layout-core/phasedLayout.js';

/* ------------------------------------------------------------------ helpers */

/** A `{tl, br}` rectangle of the given size, with its top-left at the origin. */
const rect = (width, height) => boxes.create(0, width, 0, height);

/** True when two `{tl, br}` boxes share interior area. Touching edges do not count. */
const overlaps = (a, b, tolerance = 1e-9) =>
  a.tl.x < b.br.x - tolerance && b.tl.x < a.br.x - tolerance &&
  a.tl.y < b.br.y - tolerance && b.tl.y < a.br.y - tolerance;

/** Asserts the load-bearing pair: nothing overlaps, and everything is inside `bounds`. */
const assertPacked = (rectangles, bounds, why) => {
  rectangles.forEach((box, i) => {
    assert.ok(
      box.tl.x >= bounds.tl.x - 1e-9 && box.tl.y >= bounds.tl.y - 1e-9 &&
      box.br.x <= bounds.br.x + 1e-9 && box.br.y <= bounds.br.y + 1e-9,
      `${why}: rectangle ${i} is inside the bounds`,
    );
    rectangles.forEach((other, j) => {
      if (i >= j) return;
      assert.ok(!overlaps(box, other), `${why}: rectangles ${i} and ${j} do not overlap`);
    });
  });
};

const corners = rectangles =>
  rectangles.map(box => [box.tl.x, box.tl.y, box.br.x, box.br.y]);

const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${why}: ${actual} !== ${expected}`);

/** A grouping over contiguous node indices, matching the interface `RectPacking` uses. */
const groupingOf = groups => ({
  countGroups: () => groups.length,
  iterateGroups: () => fromArray(groups.map((unused, index) => index)),
  iterateGroup: group => fromArray(groups[group]),
  groupSize: group => groups[group].length,
});

/** A property bag for the layouts: positions, radii and a grouping. */
const propertiesOf = (coords, radii, groups, extra = {}) => ({
  [LayoutProperty.position2d]:
    buildProperty(coords.length, at => ({ x: coords[at][0], y: coords[at][1] })),
  [LayoutProperty.radius]: buildProperty(coords.length, at => radii[at]),
  [LayoutProperty.group]: groupingOf(groups),
  ...extra,
});

const positionsOf = (properties, count) =>
  Array.from({ length: count }, (unused, at) => ({ ...properties[LayoutProperty.position2d].get(at) }));

/**
 * Coordinates as the tensor the triangulator wants. `f64` because the sweep's degeneracy checks are
 * against `SMALL_EPSILON` and f32 rounding would blur them. Same helper as `core-delaunay.mjs`.
 */
const coords = values => tensorFrom(Float64Array.from(values), [values.length], 'f64');

/**
 * Walks an unordered set of `[a, b]` edges into a single vertex cycle, or throws if they do not form
 * one. Used to turn a hull edge list into a polygon without assuming which edges came back.
 */
const cycleOf = edges => {
  const neighbours = new Map();
  edges.forEach(([a, b]) => {
    if (!neighbours.has(a)) neighbours.set(a, []);
    if (!neighbours.has(b)) neighbours.set(b, []);
    neighbours.get(a).push(b);
    neighbours.get(b).push(a);
  });
  const start = edges[0][0];
  const walk = [start];
  let previous = -1;
  let current = start;
  for (;;) {
    const next = neighbours.get(current).find(candidate => candidate !== previous);
    assert.ok(next !== undefined, `the boundary is a cycle at ${current}`);
    if (next === start) break;
    walk.push(next);
    previous = current;
    current = next;
    assert.ok(walk.length <= edges.length, 'the walk closes within the edge count');
  }
  assert.strictEqual(walk.length, neighbours.size, 'one cycle, not several');
  return walk;
};

/** Ray-crossing point-in-polygon, with boundary points counted as inside. */
const pointInPolygon = (x, y, polygon) => {
  let inside = false;
  for (let at = 0, previous = polygon.length - 1; at < polygon.length; previous = at++) {
    const [ax, ay] = polygon[at];
    const [bx, by] = polygon[previous];
    // On the segment counts as inside, which matters because hull vertices are input points.
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const onSegment = Math.abs(cross) < 1e-9 &&
      x >= Math.min(ax, bx) - 1e-9 && x <= Math.max(ax, bx) + 1e-9 &&
      y >= Math.min(ay, by) - 1e-9 && y <= Math.max(ay, by) + 1e-9;
    if (onSegment) return true;
    if ((ay > y) !== (by > y) && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside;
  }
  return inside;
};

/** Distance from the origin. */
const norm = point => Math.hypot(point.x, point.y);

/** Angle of a point, normalised to [0, 2*PI). */
const bearing = point => (Math.atan2(point.y, point.x) + 2 * Math.PI) % (2 * Math.PI);

/**
 * Asserts that `points` sit on a common circle at evenly spaced angles.
 *
 * Both halves matter and neither implies the other: a placer that got the step wrong would still
 * put every point on one circle, and one that solved a per-item radius would still space the
 * angles evenly.
 */
const assertEvenRing = (points, why, expectedRadius) => {
  const radii = points.map(norm);
  radii.forEach(radius => close(radius, radii[0], `${why}: common radius`, 1e-9));
  if (expectedRadius !== undefined) close(radii[0], expectedRadius, `${why}: requested radius`, 1e-9);

  const step = 2 * Math.PI / points.length;
  const angles = points.map(bearing).sort((a, b) => a - b);
  for (let at = 1; at < angles.length; at++) {
    close(angles[at] - angles[at - 1], step, `${why}: gap ${at} is one step`, 1e-9);
  }
};

// --- DynamicBins: rows and columns are spatial order, `index` is storage ---------------------------
{
  // A fresh grid is one cell covering everything.
  const bins = new DynamicBins(100, 60);
  assert.strictEqual(bins.rows(), 1);
  assert.strictEqual(bins.cols(), 1);
  assert.strictEqual(bins.width(0), 100);
  assert.strictEqual(bins.height(0), 60);
  assert.ok(bins.isEmpty(0, 0), 'nothing is occupied yet');
  assert.strictEqual(bins.totalFilled(0), 0);
}
{
  // A SPLIT TAKES `size` OFF THE ORIGINAL and gives it to the new division, so the total is preserved.
  // That is what keeps the grid a partition of the bounds rather than growing it.
  const bins = new DynamicBins(100, 60);
  assert.strictEqual(bins.splitRow(0, 20), 40, 'the shrunken original is returned');
  assert.strictEqual(bins.rows(), 2);
  assert.strictEqual(bins.height(0) + bins.height(1), 60, 'height is conserved');
  assert.deepStrictEqual([bins.height(0), bins.height(1)], [40, 20]);

  assert.strictEqual(bins.splitColumn(0, 30), 70);
  assert.strictEqual(bins.cols(), 2);
  assert.strictEqual(bins.width(0) + bins.width(1), 100, 'width is conserved');
}
{
  // BOTH HALVES OF A SPLIT INHERIT THE OCCUPANCY of the division they came from. If they did not, a
  // split would silently free occupied space and the packer would place two rectangles on top of
  // each other.
  const bins = new DynamicBins(100, 60);
  bins.fillRange(0, 0, 0, 0);
  assert.ok(!bins.isEmpty(0, 0), 'filled');
  bins.splitRow(0, 20);
  assert.ok(!bins.isEmpty(0, 0) && !bins.isEmpty(1, 0), 'the new row is occupied too');
  bins.splitColumn(0, 30);
  assert.ok(!bins.isEmpty(0, 1) && !bins.isEmpty(1, 1), 'and so is the new column');
  // A COLUMN SPLIT ALSO COPIES `filled`, not just the cell flags. The two are separate fields and
  // the cell-flag assertions above cannot see the difference: `isEmpty` reads `data`, `totalFilled`
  // reads `filled`. A new column starting at `filled: 0` would look empty to the solver's
  // column-skip test while its cells were occupied, and the solver would descend into it. Pinned as
  // the numeric occupied height because that is the only observable that discriminates.
  assert.strictEqual(bins.totalFilled(0), 60, 'the original column carries its occupied height');
  assert.strictEqual(bins.totalFilled(1), 60, 'and the new column inherits it verbatim');
}
{
  // ROW AND COLUMN SPLITS DIFFER ON `filled`, and the difference is load-bearing. `splitColumn`
  // copies the accumulated height wholesale; `splitRow` pushes a cell flag per column but leaves
  // `filled` alone, so the accounting is NOT re-derived from the new row sizes. Asserted because a
  // "fix" that halved or recomputed either one would change which columns the solver skips.
  const bins = new DynamicBins(100, 60);
  bins.fillRange(0, 0, 0, 0); // the whole 100x60 cell: filled = 60
  assert.strictEqual(bins.totalFilled(0), 60);
  bins.splitRow(0, 20); // rows of 40 and 20; both occupied, but `filled` is untouched
  assert.strictEqual(bins.totalFilled(0), 60, 'a row split does not re-accumulate');
  bins.splitColumn(0, 30);
  assert.strictEqual(bins.totalFilled(1), 60, 'a column split copies whatever the total then was');
}
{
  // `totalFilled` IS AN OCCUPIED HEIGHT, not a cell count -- it accumulates each filled cell's row
  // size. The solver uses it to skip a column outright, so a count would reject columns that still
  // have room.
  const bins = new DynamicBins(100, 60);
  bins.splitRow(0, 20); // rows of 40 and 20
  bins.splitColumn(0, 30); // columns of 70 and 30
  bins.fillRange(0, 0, 0, 0); // the 70x40 cell
  assert.strictEqual(bins.totalFilled(0), 40, 'the row size, not 1');
  assert.strictEqual(bins.totalFilled(1), 0, 'the other column is untouched');
  bins.fillRange(1, 1, 0, 0);
  assert.strictEqual(bins.totalFilled(0), 60, 'both rows of column 0');
}
{
  // `fillRange` TAKES (fromRow, toRow, fromColumn, toColumn) while the cell accessors take
  // (row, column). The argument orders differ, which the source calls out, so a block fill is
  // asserted against per-cell reads to pin the mapping.
  const bins = new DynamicBins(90, 90);
  bins.splitRow(0, 30);
  bins.splitRow(0, 30); // three rows of 30
  bins.splitColumn(0, 30);
  bins.splitColumn(0, 30); // three columns of 30
  assert.strictEqual(bins.rows(), 3);
  assert.strictEqual(bins.cols(), 3);

  bins.fillRange(0, 1, 1, 2); // rows 0-1, columns 1-2
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      const expectFilled = row <= 1 && column >= 1;
      assert.strictEqual(bins.isEmpty(row, column), !expectFilled,
        `cell (${row}, ${column}) matches the (fromRow, toRow, fromColumn, toColumn) reading`);
    }
  }
}
{
  // SPLITTING A ROW COSTS ONE SLOT PER COLUMN, and the spatial order of the surviving divisions is
  // preserved regardless of the storage index they carry. Splitting the FIRST row after several
  // columns exist is the case where an index/position confusion shows up.
  const bins = new DynamicBins(100, 100);
  bins.splitColumn(0, 40); // columns: 60, 40
  bins.splitColumn(1, 10); // columns: 60, 30, 10
  assert.deepStrictEqual([0, 1, 2].map(c => bins.width(c)), [60, 30, 10],
    'the new column is inserted immediately to the right of the one it split');
  bins.splitRow(0, 25);
  assert.deepStrictEqual([bins.height(0), bins.height(1)], [75, 25]);
  // A NON-SQUARE GRID separates `rows()` from `cols()`. Every other fixture here has equal counts, so
  // the two accessors are interchangeable in them -- and `cols()` is what `tryToFit` uses as its
  // column budget, so a grid that reported the row count would refuse or accept spans wrongly.
  assert.strictEqual(bins.rows(), 2, 'two rows');
  assert.strictEqual(bins.cols(), 3, 'and three columns, counted from the other axis');
  // Every one of the six cells is addressable and empty, i.e. no column lost its new row slot.
  for (let row = 0; row < 2; row++) {
    for (let column = 0; column < 3; column++) {
      assert.ok(bins.isEmpty(row, column), `cell (${row}, ${column}) exists`);
    }
  }
}
{
  /*
   * A ROW WHOSE STORAGE INDEX IS NOT ITS POSITION. `splitRow` copies occupancy from
   * `bins[column].data[ys[row].index]` -- the STORAGE slot -- and every fixture above splits in an
   * order that leaves position and index equal, so `ys[row].index` and `row` are interchangeable in
   * them. Splitting an EARLIER row a second time is what separates the two: the new record is pushed
   * with the next free index while being spliced in ahead of records that already hold higher indices.
   *
   * Rows here, after the two splits: position 0 -> index 0, position 1 -> index 2, position 2 -> index 1.
   * Positions 1 and 2 therefore carry SWAPPED indices, and only one of them is occupied, so a split of
   * position 2 copies `true` under the correct reading and `false` under the positional one.
   *
   * The no-overlap/inside-bounds pair cannot see this: reading the wrong slot loses occupancy, and lost
   * occupancy is only observable as a later overlap if the solver happens to revisit that exact cell.
   */
  const bins = new DynamicBins(100, 100);
  bins.splitRow(0, 20); // rows: 80, 20   -- indices 0, 1
  bins.splitRow(0, 10); // rows: 70, 10, 20 -- indices 0, 2, 1
  assert.deepStrictEqual([0, 1, 2].map(r => bins.height(r)), [70, 10, 20], 'the spatial order');
  bins.fillRange(2, 2, 0, 0); // the LAST row, which holds storage index 1
  assert.ok(bins.isEmpty(1, 0), 'the middle row is untouched');
  assert.ok(!bins.isEmpty(2, 0), 'the last row is occupied');
  bins.splitRow(2, 5); // rows: 70, 10, 15, 5
  assert.strictEqual(bins.rows(), 4);
  assert.ok(!bins.isEmpty(3, 0),
    'the split inherited occupancy from the row it came from, addressed by storage index');
  assert.ok(bins.isEmpty(1, 0), 'and the middle row, whose index is the position, stayed empty');
}

// --- estimateDimensions: a heuristic that under-provides on purpose -------------------------------
{
  // Total area inflated by the 1.2 slack, shaped to the aspect ratio.
  const rectangles = [rect(10, 10), rect(10, 10), rect(10, 10)];
  const bounds = estimateDimensions(rectangles, 1);
  const expected = Math.sqrt(3 * 100 * 1.2);
  close(boxes.width(bounds), expected, 'width of a square estimate');
  close(boxes.height(bounds), expected, 'height of a square estimate');
  // The estimate is BIGGER than the content but SMALLER than a grid that could hold it -- the source
  // says so, and a caller relying on the default bounds must expect `unpacked` to be non-empty.
  assert.ok(boxes.width(bounds) * boxes.height(bounds) > 300, 'more than the bare area');
  assert.ok(boxes.width(bounds) < 20, 'yet too narrow for two 10-wide rectangles side by side');
}
{
  // The aspect ratio is width over height, and area is preserved as it changes. Twenty small
  // rectangles, so the largest-single-rectangle floor below is not the binding constraint -- with
  // only two the floor wins and the ratio is not honoured at all.
  const rectangles = Array.from({ length: 20 }, () => rect(4, 4));
  const square = estimateDimensions(rectangles, 1);
  const wide = estimateDimensions(rectangles, 4);
  close(boxes.width(wide) / boxes.height(wide), 4, 'the requested aspect ratio');
  close(boxes.width(wide) * boxes.height(wide), boxes.width(square) * boxes.height(square),
    'the same area, reshaped', 1e-6);
}
{
  // NEVER NARROWER OR SHORTER THAN THE LARGEST SINGLE RECTANGLE, whatever the aspect ratio asks for.
  // Without this floor an extreme ratio would produce bounds nothing could be placed in.
  const rectangles = [rect(200, 5)];
  const bounds = estimateDimensions(rectangles, 0.01);
  assert.ok(boxes.width(bounds) >= 200, 'at least as wide as the widest');
  assert.ok(boxes.height(bounds) >= 5, 'and as tall as the tallest');
  const tall = estimateDimensions([rect(5, 200)], 100);
  assert.ok(tall.br.y - tall.tl.y >= 200, 'the same floor on the other axis');
}
{
  // An empty list gives a degenerate zero box rather than throwing, which is what makes
  // `solve([])` work through the default-bounds path.
  const bounds = estimateDimensions([], 1);
  assert.deepStrictEqual(bounds, { tl: { x: 0, y: 0 }, br: { x: 0, y: 0 } });
}

// --- Solver: the packing contract -----------------------------------------------------------------
{
  // Four 10x10 squares into a 20x20 area. An exact fit, so every cell is used and the result is
  // fully determined: first-fit fills column 0 top to bottom, then column 1.
  const rectangles = [rect(10, 10), rect(10, 10), rect(10, 10), rect(10, 10)];
  const bounds = rect(20, 20);
  const result = new Solver().solve(rectangles, bounds);
  assert.deepStrictEqual([...result.unpacked], [], 'everything fitted');
  assert.strictEqual(result.bounds, bounds, 'the bounds are handed back, not copied');
  assertPacked(rectangles, bounds, 'exact fit');
  // Column-major fill order, which is what "scanning columns left to right, rows top to bottom" means.
  assert.deepStrictEqual(corners(rectangles), [
    [0, 0, 10, 10], [0, 10, 10, 20], [10, 0, 20, 10], [10, 10, 20, 20],
  ]);
  // THE GRID IS EXACTLY 2x2 AFTERWARDS -- no degenerate divisions. An exact fit produces a zero
  // overhang at every step, so both trims must be skipped; a split by zero would leave extra
  // zero-extent rows or columns that are geometrically invisible but make every later scan longer.
  assert.strictEqual(result.bins.rows(), 2, 'two rows, not three');
  assert.strictEqual(result.bins.cols(), 2, 'two columns, not three');
}
{
  // MIXED SIZES: the invariant pair holds without any coordinate being transcribed. This is the
  // fixture that a first-fit or split bug breaks -- an overlap or an escape, not a shifted number.
  const sizes = [[30, 20], [10, 40], [25, 15], [15, 15], [40, 10], [5, 50], [20, 20]];
  const rectangles = sizes.map(([width, height]) => rect(width, height));
  const bounds = rect(120, 120);
  const result = new Solver().solve(rectangles, bounds);
  assert.deepStrictEqual([...result.unpacked], [], 'the area is generous enough for all seven');
  assertPacked(rectangles, bounds, 'mixed sizes');
  // Sizes are preserved: placement is a move, never a resize.
  rectangles.forEach((box, at) => {
    assert.deepStrictEqual([boxes.width(box), boxes.height(box)], sizes[at],
      `rectangle ${at} kept its size`);
  });
  /*
   * `totalFilled` IS EXACT AFTER A REAL SOLVE: for every column it equals the summed height of that
   * column's occupied rows, no more and no less. Splits are where this could drift -- `splitRow`
   * pushes an occupied cell into every column without touching `filled`, which is only correct
   * because the source row shrank by exactly the new row's size.
   *
   * Asserted because the solver's column-skip test compares `totalFilled` against the bounds height,
   * and that comparison is what guarantees a fully occupied column is skipped BEFORE the descent
   * loop runs. If `filled` ever undercounted, the descent would walk off the end of the row list.
   * The no-overlap/inside-bounds pair cannot see this: it is an accounting invariant, not a
   * geometric one.
   */
  const bins = result.bins;
  for (let column = 0; column < bins.cols(); column++) {
    let occupied = 0;
    for (let row = 0; row < bins.rows(); row++) {
      if (!bins.isEmpty(row, column)) occupied += bins.height(row);
    }
    close(bins.totalFilled(column), occupied,
      `column ${column}: totalFilled is the occupied height exactly`, 1e-9);
    assert.ok(bins.totalFilled(column) <= boxes.height(bounds) + 1e-9,
      `column ${column}: and never exceeds the bounds height`);
  }
}
{
  // DETERMINISM. `DynamicBins` mutates shared row and column records and addresses them by a stable
  // storage index, so a stale index would make a second run diverge from the first while each run
  // still looked plausible on its own.
  const sizes = [[30, 20], [10, 40], [25, 15], [15, 15], [40, 10], [5, 50], [20, 20]];
  const runOnce = () => {
    const rectangles = sizes.map(([width, height]) => rect(width, height));
    new Solver().solve(rectangles, rect(120, 120));
    return corners(rectangles);
  };
  assert.deepStrictEqual(runOnce(), runOnce(), 'the same input packs to the same output');
  // And a fresh solver instance carries nothing over from a previous solve.
  const solver = new Solver();
  const first = sizes.map(([w, h]) => rect(w, h));
  const second = sizes.map(([w, h]) => rect(w, h));
  solver.solve(first, rect(120, 120));
  solver.solve(second, rect(120, 120));
  assert.deepStrictEqual(corners(first), corners(second), 'the solver holds no state between solves');
}
{
  // BOUNDS WITH A NON-ZERO ORIGIN. Placement is relative to `bounds.tl`, which `addRectangle` adds
  // back on -- so a translated area gives a translated packing, not a packing at the origin.
  const atOrigin = [rect(10, 10), rect(10, 10), rect(10, 10)];
  new Solver().solve(atOrigin, boxes.create(0, 40, 0, 40));
  const offset = [rect(10, 10), rect(10, 10), rect(10, 10)];
  const offsetBounds = boxes.create(100, 140, -50, -10);
  const result = new Solver().solve(offset, offsetBounds);
  assert.deepStrictEqual([...result.unpacked], []);
  assertPacked(offset, offsetBounds, 'translated bounds');
  offset.forEach((box, at) => {
    close(box.tl.x - 100, atOrigin[at].tl.x, `rectangle ${at} x is the same, shifted`);
    close(box.tl.y + 50, atOrigin[at].tl.y, `rectangle ${at} y is the same, shifted`);
  });
}
{
  // `unpacked` HOLDS EVERY INDEX FROM THE FIRST FAILURE ONWARD, not just the ones that would not
  // fit -- the solver stops at the first failure rather than skipping past it. So a small rectangle
  // after a large one is reported unpacked even though it would have fitted.
  const rectangles = [rect(10, 10), rect(100, 100), rect(1, 1)];
  const result = new Solver().solve(rectangles, rect(20, 20));
  assert.deepStrictEqual([...result.unpacked], [1, 2], 'from the failure to the end');
  assert.ok(result.unpacked instanceof Int32Array, 'as an Int32Array of indices');
  // The one that did fit was still moved into place, and the failures were left where they were.
  assert.deepStrictEqual(corners(rectangles)[0], [0, 0, 10, 10]);
  assert.deepStrictEqual(corners(rectangles)[2], [0, 0, 1, 1], 'untouched');
}
{
  // THE DOCUMENTED UNDER-PROVISION of the default bounds. Three 10x10 squares estimate to about
  // 18.97 square, which cannot hold two side by side, so the default path leaves work undone. Pinned
  // because it is a trap for a caller that omits `bounds`.
  const rectangles = [rect(10, 10), rect(10, 10), rect(10, 10)];
  const result = new Solver().solve(rectangles);
  assert.ok(result.unpacked.length > 0, 'the estimate does not fit its own input');
  // THE DEFAULT BOUNDS ARE A SQUARE: `solve` asks `estimateDimensions` for an aspect ratio of 1. The
  // ratio has to be pinned here rather than inferred from `unpacked`, because a differently shaped
  // estimate of the same area also fails to fit and would look identical from the outside.
  close(boxes.width(result.bounds), boxes.height(result.bounds), 'the default estimate is square');
  assert.deepStrictEqual(result.bounds, estimateDimensions(rectangles, 1),
    'and it is exactly the aspect-ratio-1 estimate');
  assertPacked(rectangles.filter((unused, at) => ![...result.unpacked].includes(at)),
    result.bounds, 'whatever did fit is still legally placed');
}
{
  // EMPTY INPUT. Nothing to place, nothing unpacked, and the default bounds are the degenerate zero
  // box -- so a `DynamicBins(0, 0)` is constructed and never used.
  const result = new Solver().solve([]);
  assert.deepStrictEqual([...result.unpacked], []);
  assert.deepStrictEqual(result.bounds, { tl: { x: 0, y: 0 }, br: { x: 0, y: 0 } });
  assert.strictEqual(result.bins.rows(), 1);
  // With explicit bounds an empty solve leaves the grid untouched.
  const explicit = new Solver().solve([], rect(50, 50));
  assert.strictEqual(explicit.bins.cols(), 1);
  assert.ok(explicit.bins.isEmpty(0, 0), 'nothing was claimed');
}
{
  // A SINGLE RECTANGLE lands at the top-left corner, and one exactly the size of the bounds still
  // fits -- the scan condition is `x <= width - needWidth`, so a zero-slack fit is legal.
  const one = [rect(10, 20)];
  const result = new Solver().solve(one, rect(30, 30));
  assert.deepStrictEqual([...result.unpacked], []);
  assert.deepStrictEqual(corners(one), [[0, 0, 10, 20]]);

  const exact = [rect(30, 30)];
  assert.deepStrictEqual([...new Solver().solve(exact, rect(30, 30)).unpacked], [],
    'a rectangle the size of the bounds fits');
  // One larger by any margin does not.
  assert.deepStrictEqual([...new Solver().solve([rect(30.001, 30)], rect(30, 30)).unpacked], [0]);
}
{
  // ZERO-SIZE RECTANGLES. They fit anywhere, so they pack successfully, and they claim a cell that
  // the trailing-overhang split has already shrunk to nothing -- which is why a zero-size rectangle
  // does NOT consume space that a subsequent real rectangle needs.
  const rectangles = [rect(0, 0), rect(10, 10), rect(0, 0)];
  const bounds = rect(20, 20);
  const result = new Solver().solve(rectangles, bounds);
  assert.deepStrictEqual([...result.unpacked], [], 'a zero-size rectangle always fits');
  assertPacked(rectangles, bounds, 'zero-size mixed in');
  assert.deepStrictEqual([boxes.width(rectangles[0]), boxes.height(rectangles[0])], [0, 0],
    'and it stays zero-size');
  // The real rectangle still got its full 10x10 somewhere inside the bounds.
  assert.strictEqual(boxes.width(rectangles[1]), 10);
  /*
   * DEFECT, NOT ASSERTED BECAUSE IT DOES NOT TERMINATE. `new Solver().solve([rect(0, 0), rect(0, 0)])`
   * — two zero-size rectangles with the DEFAULT bounds, which `estimateDimensions` returns as a
   * degenerate 0x0 box — spins forever in `addRectangle`.
   *
   * The scan loop's only exit is `x > lastX`, and `x` advances solely via `x += bins.width(column++)`
   * on the skip branch. With zero-size bounds `lastX` is 0 and neither skip condition fires, so the
   * loop reaches the "descend past occupied cells" step; on the second rectangle the single cell is
   * already claimed, `row` reaches `rowCount`, the placement `if` is skipped, and nothing has changed
   * — `x`, `y`, `row` and `column` are all where they started. Next iteration is identical.
   *
   * Verified by running it in a subprocess and killing it. Reachable only through the default-bounds
   * path with zero extent, which `RectPacking` never takes (its bounds come from real group boxes), so
   * it is pinned here in prose rather than as a test that would hang the suite. src/ is left as found.
   * A single zero-size rectangle is fine — it packs, since the first claim always succeeds.
   */
  assert.deepStrictEqual([...new Solver().solve([rect(0, 0)]).unpacked], [],
    'one zero-size rectangle into zero-size bounds terminates; two do not');
}
{
  /*
   * THE TOLERANCE is slack on the two span tests in `tryToFit`: a rectangle marginally larger than the
   * cells available is accepted rather than rejected. This is what `RectPacking` passes
   * `0.01 * padding.min` for.
   *
   * It has to be shown through `tryToFit` rather than `solve`, because inside a solve the span simply
   * grows across the next column and the tolerance never binds. It only bites when the span has run out
   * of divisions altogether -- here, a rectangle wider than the entire grid.
   */
  assert.strictEqual(new Solver(0).tryToFit(new DynamicBins(10, 10), 0, 0, 10.05, 10, 0), false,
    'no tolerance: 10.05 does not fit a 10-wide grid');
  assert.strictEqual(new Solver(0.1).tryToFit(new DynamicBins(10, 10), 0, 0, 10.05, 10, 0.1), true,
    'a 0.1 tolerance lets it through');
  // The same on the other axis, so the slack is not applied to width alone.
  assert.strictEqual(new Solver().tryToFit(new DynamicBins(10, 10), 0, 0, 10, 10.05, 0), false);
  assert.strictEqual(new Solver().tryToFit(new DynamicBins(10, 10), 0, 0, 10, 10.05, 0.1), true);
  // Accepting within tolerance means the claimed region can be up to that much smaller than the
  // rectangle, so the caller trades a sliver of overlap for a fit. Stated because it is the price.
  const bins = new DynamicBins(10, 10);
  new Solver(0.1).tryToFit(bins, 0, 0, 10.05, 10, 0.1);
  assert.strictEqual(bins.cols(), 1, 'no split happened: there was no overhang to trim');
  // AND NO ROW SPLIT EITHER. Both overhang trims are guarded by `> tolerance`, and the row guard has
  // to be asserted separately from the column one: dropping it inserts a zero-height row, which no
  // geometric invariant can see -- the placements stay legal, the grid just accumulates degenerate
  // divisions on every fit, and with them a growing per-rectangle scan cost.
  assert.strictEqual(bins.rows(), 1, 'and the row overhang guard held too');
  // The default tolerance is a small epsilon rather than zero, so exact-fit floating point survives.
  assert.strictEqual(new Solver().tolerance, SMALL_EPSILON, 'SMALL_EPSILON by default');
  assert.strictEqual(new Solver(0.5).tolerance, 0.5, 'and it is taken from the constructor');
}
{
  /*
   * `addRectangle` FORWARDS `this.tolerance` TO `tryToFit`, and that call is the only route by which
   * the constructor argument reaches the span tests during a real placement. The block above calls
   * `tryToFit` directly with an explicit tolerance, so it pins the span arithmetic but says nothing
   * about WHICH tolerance `addRectangle` hands over -- passing a literal 0 there leaves every
   * assertion above intact.
   *
   * A full `solve` cannot see the difference: there the bins are constructed at the bounds' size, so
   * a rectangle wide enough for the tolerance to bind is also wider than `lastX` and never reaches
   * `tryToFit`. It takes BOUNDS WIDER THAN THE GRID -- which only the direct `addRectangle` entry
   * point can arrange -- for the forwarded tolerance to decide the answer.
   *
   * Grid 10x10, bounds 11x10, rectangle 10.05x10: the single column falls 0.05 short of spanning it,
   * and there is no second column to grow into, so the tolerance is the whole verdict. The observable
   * is the BOOLEAN, because a refusal here is indistinguishable from a legal packing that simply left
   * the rectangle out -- no overlap, no escape.
   */
  const bounds = boxes.create(0, 11, 0, 10);
  const bins = new DynamicBins(10, 10);
  const box = rect(10.05, 10);
  assert.strictEqual(new Solver(0.1).addRectangle(bounds, bins, box), true,
    "the solver's own tolerance is what tryToFit sees");
  assert.deepStrictEqual([box.tl.x, box.tl.y], [0, 0], 'placed at the first corner');
  assert.ok(!bins.isEmpty(0, 0), 'and the cell was claimed');
  // The same geometry on a zero-tolerance solver refuses. This is the pair: if `addRectangle` passed
  // a constant instead of `this.tolerance`, one of these two calls would give the other answer.
  const strictBins = new DynamicBins(10, 10);
  assert.strictEqual(new Solver(0).addRectangle(bounds, strictBins, rect(10.05, 10)), false,
    'a zero-tolerance solver cannot span the 0.05 shortfall');
  assert.ok(strictBins.isEmpty(0, 0), 'and claims nothing');
}
{
  // `addRectangle` and `tryToFit` used directly, since both are public. `tryToFit` CLAIMS the cells
  // it tests, so a second attempt at the same corner fails.
  const solver = new Solver();
  const bins = new DynamicBins(20, 20);
  assert.strictEqual(solver.tryToFit(bins, 0, 0, 10, 10, 1e-9), true);
  assert.ok(!bins.isEmpty(0, 0), 'the cells are now occupied');
  assert.strictEqual(solver.tryToFit(bins, 0, 0, 10, 10, 1e-9), false, 'and cannot be claimed twice');
  // A rectangle bigger than the whole grid cannot be spanned.
  assert.strictEqual(new Solver().tryToFit(new DynamicBins(10, 10), 0, 0, 50, 5, 1e-9), false);
  assert.strictEqual(new Solver().tryToFit(new DynamicBins(10, 10), 0, 0, 5, 50, 1e-9), false);

  // `addRectangle` reports placement as a boolean and mutates the rectangle.
  const bounds = rect(20, 20);
  const fresh = new DynamicBins(20, 20);
  const box = rect(20, 20);
  assert.strictEqual(solver.addRectangle(bounds, fresh, box), true);
  assert.strictEqual(solver.addRectangle(bounds, fresh, rect(5, 5)), false, 'the grid is full');
}
{
  /*
   * THE `columnTooFull` SKIP IS NOT MERELY A SHORTCUT. It compares the column's remaining free height
   * against the rectangle, and it does so with NO TOLERANCE -- while `tryToFit`'s span test allows the
   * span to fall short by up to the tolerance. So there is a band, exactly one tolerance wide, where
   * the skip rejects a column that `tryToFit` would have accepted. Inside that band the two disagree
   * about WHICH COLUMN the rectangle lands in, and dropping the skip changes the answer.
   *
   * Every other Solver fixture here runs with a tolerance of 0 or a generous grid, where the skip only
   * saves work: a column with less free height than the rectangle needs also fails `tryToFit`, one
   * iteration later. That makes the skip look removable, and the no-overlap/inside-bounds pair cannot
   * tell the difference either -- both placements are legal. Only the coordinate discriminates.
   *
   * Grid: two 20-wide columns; rows of 9 then 11, with the 11 row occupied in column 0 only. So
   * column 0 has 9 of free height, the rectangle wants 10, and the tolerance is 1.5.
   */
  const bins = new DynamicBins(40, 20);
  bins.splitColumn(0, 20); // columns: 20, 20
  bins.splitRow(0, 11); // rows: 9, 11
  bins.fillRange(1, 1, 0, 0); // the tall row of column 0 only
  assert.strictEqual(bins.totalFilled(0), 11, 'column 0 has 9 of its 20 free');
  assert.strictEqual(bins.totalFilled(1), 0, 'column 1 is untouched');

  const box = rect(20, 10);
  assert.strictEqual(new Solver(1.5).addRectangle(rect(40, 20), bins, box), true, 'it is placed');
  // Column 1, not column 0: the skip fired on column 0 even though the 1.5 tolerance would have let
  // `tryToFit` squeeze a 10-tall rectangle into 9 of free height there.
  assert.deepStrictEqual([box.tl.x, box.tl.y], [20, 0], 'placed in the second column');
  assert.ok(bins.isEmpty(0, 0), 'and column 0 row 0 was left free');
}
{
  /*
   * A SPAN THAT GROWS ACROSS ROWS, ON A GRID WHOSE ROW HEIGHTS ARE NOTHING LIKE ITS COLUMN WIDTHS.
   *
   * `tryToFit` accumulates `spannedHeight += bins.height(lastRow)` and `spannedWidth +=
   * bins.width(lastColumn)`. Every other fixture here either fits inside a single division -- so
   * neither loop body runs -- or uses a square grid of equal divisions, where `width(i)` and
   * `height(i)` are the same number and the two accumulators are interchangeable.
   *
   * Here columns are 10 and 20 while rows are 18 and 12, so no index agrees on the two axes. The
   * rectangle is 10x25: it fits column 0 exactly and needs both rows, which makes the row loop run
   * once with `lastRow = 1`.
   *
   * What discriminates is the RESULTING ROW SIZES, not the placement: a wrong accumulator overstates
   * the span, so the trailing overhang trimmed off the last row is wrong by that much and the grid ends
   * up with a NEGATIVE-height division. The occupied region is the same two rows either way, so no
   * overlap or escape follows -- the damage is to the grid the next rectangle is measured against.
   */
  const bins = new DynamicBins(30, 30);
  bins.splitColumn(0, 20); // columns: 10, 20
  bins.splitRow(0, 12); // rows: 18, 12
  assert.deepStrictEqual([bins.width(0), bins.width(1)], [10, 20]);
  assert.deepStrictEqual([bins.height(0), bins.height(1)], [18, 12]);

  assert.strictEqual(new Solver(0).tryToFit(bins, 0, 0, 10, 25, 0), true, '10x25 spans both rows');
  assert.strictEqual(bins.rows(), 3, 'the trailing row was split to trim the overhang');
  // 18 + 12 = 30 spanned for a 25-tall rectangle, so the trim is 5 off the second row: 18, 7, 5.
  assert.deepStrictEqual([0, 1, 2].map(r => bins.height(r)), [18, 7, 5],
    'the overhang trimmed is the row span minus the height, not the column span');
  assert.ok(!bins.isEmpty(0, 0) && !bins.isEmpty(1, 0), 'rows 0 and 1 of column 0 are claimed');
  assert.ok(bins.isEmpty(2, 0), 'and the trimmed remainder is still free');
  assert.ok(bins.isEmpty(0, 1), 'the wider column was never touched');
}
{
  /*
   * THE TWO SPAN BUDGETS ARE READ FROM DIFFERENT AXES. `tryToFit` bounds the row walk by `bins.rows()`
   * and the column walk by `bins.cols()`. Both existing "bigger than the whole grid" cases use a square
   * 10x10 single-cell grid, where the two counts are both 1 and therefore interchangeable.
   *
   * These two grids are deliberately 3x1 and 1x3, so each budget is 3 on one axis and 1 on the other.
   * Swapping the two lets the walk run off the end of the shorter axis, and what it reads there is
   * `undefined`, which silently poisons the span rather than failing the test -- so the observable is
   * that these calls REFUSE, not that they throw.
   */
  const tallGrid = new DynamicBins(10, 30);
  tallGrid.splitRow(0, 10);
  tallGrid.splitRow(0, 10); // three rows of 10, one column of 10
  assert.strictEqual(tallGrid.rows(), 3);
  assert.strictEqual(tallGrid.cols(), 1);
  assert.strictEqual(new Solver(0).tryToFit(tallGrid, 0, 0, 25, 10, 0), false,
    'too wide for a one-column grid, however many rows it has');
  assert.ok(tallGrid.isEmpty(0, 0), 'and a refusal claims nothing');
  assert.strictEqual(tallGrid.cols(), 1, 'nor splits anything');

  const wideGrid = new DynamicBins(30, 10);
  wideGrid.splitColumn(0, 10);
  wideGrid.splitColumn(0, 10); // three columns of 10, one row of 10
  assert.strictEqual(wideGrid.rows(), 1);
  assert.strictEqual(wideGrid.cols(), 3);
  assert.strictEqual(new Solver(0).tryToFit(wideGrid, 0, 0, 10, 25, 0), false,
    'too tall for a one-row grid, however many columns it has');
  assert.ok(wideGrid.isEmpty(0, 0));
}
{
  /*
   * THE OVERHANG TRIMS ARE GUARDED STRICTLY, and at ZERO TOLERANCE that is the only thing standing
   * between an exact fit and a zero-extent division. The exact-fit solve above runs with the default
   * `SMALL_EPSILON` tolerance, where a zero overhang is below the guard either way -- so `>` and `>=`
   * are indistinguishable there. It takes tolerance 0 AND overhang 0 together to separate them.
   *
   * A zero-extent row or column is geometrically invisible: nothing overlaps, nothing escapes, and the
   * placement is identical. It just makes every later scan of the grid longer, permanently. So the
   * division COUNTS are what has to be pinned.
   */
  const bins = new DynamicBins(10, 10);
  assert.strictEqual(new Solver(0).tryToFit(bins, 0, 0, 10, 10, 0), true, 'an exact fit at zero slack');
  assert.strictEqual(bins.cols(), 1, 'a zero width overhang is not trimmed');
  assert.strictEqual(bins.rows(), 1, 'and neither is a zero height one');
}
{
  /*
   * A FAILED `tryToFit` MUST ADVANCE THE SCAN PAST THE ROW IT TRIED. This is the one branch of
   * `addRectangle` no other fixture reaches: everywhere else the first free cell either fits or the
   * column is skipped outright, so `y += bins.height(row++)` after a refusal never runs.
   *
   * The grid needed is a column with a free cell TOO SMALL for the rectangle, an occupied cell below
   * it, and a large free cell below that. Rows of 5, 5 and 20 with the middle one occupied: a 10-tall
   * rectangle spans rows 0 and 1 from the top, which fails on the occupied row, and then fits at row 2.
   *
   * If the scan advanced `y` without advancing `row` it would re-test the same corner with the same
   * result until the remaining height ran out, and report the rectangle unplaceable -- so the
   * observable is that the placement SUCCEEDS at all, and at the lower corner rather than the upper.
   */
  const bins = new DynamicBins(20, 30);
  bins.splitRow(0, 25); // rows: 5, 25
  bins.splitRow(1, 20); // rows: 5, 5, 20
  assert.deepStrictEqual([0, 1, 2].map(r => bins.height(r)), [5, 5, 20]);
  bins.fillRange(1, 1, 0, 0); // the middle row blocks the span from the top
  assert.strictEqual(bins.totalFilled(0), 5, 'the column is far from full, so it is not skipped');

  const box = rect(20, 10);
  assert.strictEqual(new Solver(0).addRectangle(rect(20, 30), bins, box), true,
    'the scan moved past the row that refused and found room below');
  assert.deepStrictEqual([box.tl.x, box.tl.y], [0, 10], 'at the third row, not the first');
  assert.ok(bins.isEmpty(0, 0), 'the too-small free cell at the top was left alone');
}
{
  // The namespace object mirrors the bundle's `ol`, and has a null prototype so a key like
  // `constructor` cannot be inherited.
  assert.deepStrictEqual(Object.keys(binPacking).sort(),
    ['DynamicBins', 'Solver', 'estimateDimensions']);
  assert.strictEqual(Object.getPrototypeOf(binPacking), null);
  assert.strictEqual(binPacking.DynamicBins, DynamicBins);
  assert.strictEqual(binPacking.Solver, Solver);
  assert.strictEqual(binPacking.estimateDimensions, estimateDimensions);
}

// --- comboPacking: constants and the padding heuristic --------------------------------------------
{
  assert.strictEqual(COMBO_ID_PREFIX, '_combo_');
  assert.strictEqual(COMBO_LINK_ID_PREFIX, '_combolink_');
  // Distinct prefixes, and neither a prefix of the other -- the id namespaces must not collide, or a
  // combo link would be mistaken for a combo.
  assert.ok(!COMBO_ID_PREFIX.startsWith(COMBO_LINK_ID_PREFIX));
  assert.ok(!COMBO_LINK_ID_PREFIX.startsWith(COMBO_ID_PREFIX));
  close(TWO_PI, 2 * Math.PI, 'a full turn');
  close(HALF_PI, Math.PI / 2, 'a quarter turn');
  close(TWO_PI / 4, HALF_PI, 'and they are consistent with each other');
}
{
  // RETURNS 1 FOR DEFAULT-SIZED NODES, which is the property the whole heuristic is built around: the
  // correction vanishes when the ratio is 1, so padding is passed through untouched.
  close(paddingMultiplier([STYLE.baseRadius]), 1, 'one default-sized node');
  close(paddingMultiplier([STYLE.baseRadius, STYLE.baseRadius, STYLE.baseRadius]), 1, 'several');
  // It is the MEAN that matters, not the individual radii -- a mix averaging to the base radius also
  // gives 1.
  close(paddingMultiplier([STYLE.baseRadius / 2, 1.5 * STYLE.baseRadius]), 1, 'the mean is the input');
}
{
  // THE 0.35 DAMPING is the point of the function: doubling the mean radius does NOT double the
  // padding, it moves 35% of the way there. Asserted as that relationship rather than as 1.35.
  const doubled = paddingMultiplier([2 * STYLE.baseRadius]);
  close(doubled, 1 + 0.35 * 1, 'twice the size gives 35% of the way to twice the padding');
  assert.ok(doubled < 2, 'and emphatically not double');
  // Monotonic in the mean, and below 1 for nodes smaller than default.
  const halved = paddingMultiplier([STYLE.baseRadius / 2]);
  assert.ok(halved < 1 && halved > 0, `smaller nodes get less padding (${halved})`);
  let previous = -Infinity;
  [1, 10, 27, 50, 100, 500].forEach(radius => {
    const multiplier = paddingMultiplier([radius]);
    assert.ok(multiplier > previous, `radius ${radius} pads more than the last`);
    previous = multiplier;
  });
}
{
  // DEGENERATE INPUT, PINNED. An empty list divides 0 by 0, so the multiplier is NaN rather than the
  // neutral 1 a caller might expect. Left as found -- a combo with no children has nothing to pad --
  // and asserted so it is known rather than latent.
  assert.ok(Number.isNaN(paddingMultiplier([])), 'no radii gives NaN, not 1');
  // A zero radius is finite and simply asks for less padding than the base.
  close(paddingMultiplier([0]), 1 - 0.35, 'a zero radius is the strongest downward correction');
}

// --- gridPlacement: rows filled in order, centred two ways ----------------------------------------
{
  // The documented shape: floor(sqrt(n)) rows by ceil(n / rows) columns, so the grid is always wide
  // rather than tall. Six items give 2 rows of 3, and the row-major fill order is what makes the
  // arrangement predictable.
  const positions = gridPlacement(['a', 'b', 'c', 'd', 'e', 'f'], 10, 0);
  const pitch = 2 * 10 + 24 + 0;
  // Rows: a b c then d e f, left to right.
  ['a', 'b', 'c'].forEach(id => close(positions[id].y, positions.a.y, `${id} shares the first row`));
  ['d', 'e', 'f'].forEach(id => close(positions[id].y, positions.d.y, `${id} shares the second row`));
  assert.ok(positions.a.x < positions.b.x && positions.b.x < positions.c.x, 'left to right');
  assert.ok(positions.d.y > positions.a.y, 'and the second row is below the first');
  close(positions.b.x - positions.a.x, pitch, 'one pitch apart in x');
  close(positions.d.y - positions.a.y, pitch, 'and in y');
  // The pitch includes the fixed 24 margin on top of the item size and the gap.
  const wider = gridPlacement(['a', 'b'], 10, 6);
  close(wider.b.x - wider.a.x, 2 * 10 + 24 + 6, 'the gap widens the pitch');
  const bigger = gridPlacement(['a', 'b'], 30, 0);
  close(bigger.b.x - bigger.a.x, 2 * 30 + 24, 'and so does the item radius');
}
{
  // AN EXACT-FIT GRID IS CENTRED ON THE ORIGIN, and both centring modes agree on it -- the modes only
  // differ when the last row is partial, which is what the next block is for.
  const ids = ['a', 'b', 'c', 'd'];
  const centroid = gridPlacement(ids, 10, 0);
  const absolute = gridPlacement(ids, 10, 0, 'absolute');
  ids.forEach(id => {
    close(centroid[id].x, absolute[id].x, `${id} x agrees on an exact fit`);
    close(centroid[id].y, absolute[id].y, `${id} y agrees on an exact fit`);
  });
  const meanX = ids.reduce((total, id) => total + centroid[id].x, 0) / ids.length;
  const meanY = ids.reduce((total, id) => total + centroid[id].y, 0) / ids.length;
  close(meanX, 0, 'centred in x');
  close(meanY, 0, 'centred in y');
}
{
  // A PARTIAL LAST ROW is where the two modes part company. Five items give 2 rows of 3, so the last
  // row holds two of three cells.
  //
  //   centroid mode  the ITEMS average to the origin, so the arrangement looks balanced
  //   absolute mode  the GRID's geometric middle is the origin, so the occupied items average
  //                  LEFT of it -- and successive calls with different counts stay registered
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const centroid = gridPlacement(ids, 10, 0);
  const absolute = gridPlacement(ids, 10, 0, 'absolute');
  const mean = positions => ({
    x: ids.reduce((total, id) => total + positions[id].x, 0) / ids.length,
    y: ids.reduce((total, id) => total + positions[id].y, 0) / ids.length,
  });
  close(mean(centroid).x, 0, 'centroid mode centres the items');
  close(mean(centroid).y, 0);
  assert.ok(mean(absolute).x < -1e-9, 'absolute mode leaves the items off-centre, to the left');
  // Both are the same arrangement, differing by a single translation -- which is the claim that makes
  // "two centring modes" rather than "two layouts" the right description.
  const dx = absolute.a.x - centroid.a.x;
  const dy = absolute.a.y - centroid.a.y;
  ids.forEach(id => {
    close(absolute[id].x - centroid[id].x, dx, `${id} is shifted by the same dx`);
    close(absolute[id].y - centroid[id].y, dy, `${id} is shifted by the same dy`);
  });
  // Absolute centring is a pure function of the grid shape, so the top-left cell of a 2x3 grid sits at
  // minus half the grid extent whatever is in it.
  const pitch = 44;
  close(absolute.a.x, -pitch * (3 - 1) / 2, 'half the grid width');
  close(absolute.a.y, -pitch * (2 - 1) / 2, 'and half its height');
}
{
  // AN EMPTY CELL STAYS A GAP. The final row's x still advances past cells the id list does not reach,
  // so the short row is left-aligned with the rows above rather than being spread out.
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const positions = gridPlacement(ids, 10, 0, 'absolute');
  close(positions.d.x, positions.a.x, 'the short row begins under the first column');
  close(positions.e.x, positions.b.x, 'and its second item under the second column');
}
{
  // Row and column counts across a sweep, stated as the invariant rather than transcribed: the grid is
  // never taller than wide, and always has at least as many cells as items.
  [1, 2, 3, 4, 5, 6, 7, 9, 10, 12, 15, 16, 17, 25].forEach(count => {
    const ids = Array.from({ length: count }, (unused, at) => `n${at}`);
    const positions = gridPlacement(ids, 10, 0, 'absolute');
    const rows = new Set(ids.map(id => positions[id].y)).size;
    const columns = new Set(ids.map(id => positions[id].x)).size;
    assert.strictEqual(rows, Math.floor(Math.sqrt(count)), `${count} items: floor(sqrt) rows`);
    assert.ok(columns >= rows, `${count} items: no taller than wide (${rows}x${columns})`);
    assert.ok(rows * Math.ceil(count / rows) >= count, `${count} items: enough cells`);
    // Every id was placed, and no two share a cell.
    assert.strictEqual(Object.keys(positions).length, count);
    assert.strictEqual(new Set(ids.map(id => `${positions[id].x},${positions[id].y}`)).size, count);
  });
}
{
  // ONE ITEM sits exactly at the origin in both modes: a 1x1 grid has nothing to centre against.
  assert.deepStrictEqual(gridPlacement(['only'], 10, 0), { only: { x: 0, y: 0 } });
  assert.deepStrictEqual(gridPlacement(['only'], 10, 0, 'absolute'), { only: { x: 0, y: 0 } });
  // A zero radius and zero gap collapse the grid to the 24 margin, which still separates the items.
  const flat = gridPlacement(['a', 'b'], 0, 0);
  close(flat.b.x - flat.a.x, 24, 'the fixed margin is the only spacing left');
}
{
  // EMPTY INPUT returns an empty map rather than throwing, even though the row count is 0 and the
  // column count is therefore NaN -- both loops are simply skipped. Pinned as found.
  assert.deepStrictEqual(gridPlacement([], 10, 0), {});
  assert.deepStrictEqual(gridPlacement([], 10, 0, 'absolute'), {});
}
{
  // A DUPLICATED ID IS SHIFTED ONCE, not twice. The centring loop walks `ids` rather than the map's
  // keys, so a repeat would double-apply the offset -- the source calls this out and it is the kind of
  // thing a refactor to `Object.keys` would silently break. Here the LAST cell wins the position, and
  // the offset is applied twice to it.
  const positions = gridPlacement(['a', 'a', 'b', 'c'], 10, 0);
  const distinct = gridPlacement(['x', 'a', 'b', 'c'], 10, 0);
  const pitch = 44;
  assert.strictEqual(Object.keys(positions).length, 3, 'three keys from four slots');
  // The centroid is computed over all four SLOTS, so it is the same (22, 22) as the distinct case, and
  // `b`/`c` land exactly where they would have.
  close(positions.b.x, distinct.b.x, 'the other ids are unaffected');
  close(positions.c.y, distinct.c.y);
  // `a` keeps the LATER of its two writes -- slot 1, at (pitch, 0) -- and then has the centring offset
  // subtracted twice, once per appearance in `ids`.
  close(positions.a.x, pitch - 2 * (pitch / 2), 'slot 1 x, less the offset twice');
  close(positions.a.y, 0 - 2 * (pitch / 2), 'slot 1 y, less the offset twice');
  assert.notStrictEqual(positions.a.y, distinct.a.y, 'so the duplicate is displaced');
}
{
  // A FALSY ID THROWS, and it throws in the centring loop rather than in the fill. The fill guards
  // with `if (ids[at])` and so never records a position for `''` or a hole; the centring loop does
  // NOT guard, and dereferences `positions[ids[at]]`.
  //
  // Worth pinning precisely, because this throw is what makes the `x += pitch` advance outside the
  // fill guard unobservable. That advance only changes a coordinate when an unfilled cell precedes a
  // filled one in the SAME row -- and past the end of the list every remaining cell is unfilled, so
  // the only way to get a mid-row hole is a falsy entry, which lands here instead of returning.
  assert.throws(() => gridPlacement(['a', '', 'b', 'c'], 10, 4), TypeError,
    'an empty-string id is skipped by the fill and then dereferenced by the centring loop');
  const sparse = ['a', 'b', 'c', 'd'];
  delete sparse[1];
  assert.throws(() => gridPlacement(sparse, 10, 4), TypeError, 'and so is a genuine hole');
  // Trailing unfilled cells, by contrast, are fine: five items make 2 rows x 3 columns, so the sixth
  // cell is empty, and the result comes back normally with the row-2 items still on the 3-column
  // pitch. Distinct radius and gap so the pitch is not a round number either.
  const pitch5 = 2 * 10 + 24 + 4;
  const partial = gridPlacement(['a', 'b', 'c', 'd', 'e'], 10, 4, 'absolute');
  close(partial.d.x - partial.a.x, 0, 'd sits under a');
  close(partial.e.x - partial.b.x, 0, 'e sits under b');
  close(partial.d.y - partial.a.y, pitch5, 'one row down');
  close(partial.b.x - partial.a.x, pitch5, 'and the columns keep the pitch');
  close(partial.c.x - partial.a.x, 2 * pitch5, 'including the third, next to the empty cell');
}

// --- gridPlacement: ringPlacement -----------------------------------------------------------------
{
  // EIGHT ITEMS: evenly spaced on one circle. The radius comes from the SUM of the item radii, so the
  // ring grows with what it contains rather than with its largest member.
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const sizes = Object.fromEntries(ids.map(id => [id, { r: 10 }]));
  const { positions, radius } = ringPlacement(sizes, ids, 1);
  assert.strictEqual(radius, 80, 'the reported radius is the RADIUS SUM, not the ring radius');
  const points = ids.map(id => positions[id]);
  // The ring radius is scale * sum / 4, which for eight 10s at scale 1 is 20 -- a fifth of what the
  // function reports. Asserted because the two numbers are easy to confuse.
  assertEvenRing(points, 'eight items', 1 * 80 / 4);
  // Order follows `ids`: consecutive ids are one step apart, going anticlockwise from the start angle.
  const step = 2 * Math.PI / 8;
  for (let at = 1; at < ids.length; at++) {
    const turn = (bearing(points[at]) - bearing(points[at - 1]) + 2 * Math.PI) % (2 * Math.PI);
    close(turn, step, `${ids[at]} follows ${ids[at - 1]} by one step`);
  }
  // Doubling the scale doubles the ring but not the reported radius.
  const scaled = ringPlacement(sizes, ids, 2);
  close(norm(scaled.positions.a), 2 * norm(positions.a), 'the scale multiplies the ring radius');
  assert.strictEqual(scaled.radius, 80, 'and leaves the reported radius alone');
}
{
  // THE SUM, NOT THE LARGEST. Many small items and few large ones both get room proportional to their
  // contents, which is the stated design.
  const many = Object.fromEntries(Array.from({ length: 8 }, (unused, at) => [`n${at}`, { r: 5 }]));
  const manyIds = Object.keys(many);
  const few = { a: { r: 20 }, b: { r: 20 } };
  assert.strictEqual(ringPlacement(many, manyIds, 1).radius, 40);
  assert.strictEqual(ringPlacement(few, ['a', 'b'], 1).radius, 40 * 1.5, 'small rings are inflated');
  // A single large item dominating the sum still only contributes its own radius.
  const mixed = { big: { r: 100 }, small: { r: 1 }, tiny: { r: 1 }, wee: { r: 1 } };
  assert.strictEqual(ringPlacement(mixed, Object.keys(mixed), 1).radius, 103);
}
{
  // THE START ANGLES are chosen per count so small rings sit on sensible axes: a pair sits VERTICALLY,
  // a quad sits SQUARE (starting on the x axis), and anything else starts at 45 degrees.
  const sizes = { a: { r: 10 }, b: { r: 10 }, c: { r: 10 }, d: { r: 10 }, e: { r: 10 } };
  const pair = ringPlacement(sizes, ['a', 'b'], 1).positions;
  close(bearing(pair.a), Math.PI / 2, 'a pair starts pointing up');
  close(Math.abs(pair.a.x), 0, 'so the pair is vertical', 1e-9);
  const quad = ringPlacement(sizes, ['a', 'b', 'c', 'd'], 1).positions;
  close(bearing(quad.a), 0, 'a quad starts on the x axis');
  const five = ringPlacement(sizes, ['a', 'b', 'c', 'd', 'e'], 1).positions;
  close(bearing(five.a), Math.PI / 4, 'anything else starts at 45 degrees');
  const three = ringPlacement(sizes, ['a', 'b', 'c'], 1).positions;
  close(bearing(three.a), Math.PI / 4, 'including three');
}
{
  // THE SMALL-RING INFLATION applies to counts below four, and it feeds BOTH the reported radius and
  // the ring the items sit on -- the multiplication happens before the ring radius is derived.
  const sizes = { a: { r: 10 }, b: { r: 10 }, c: { r: 10 }, d: { r: 10 } };
  const three = ringPlacement(sizes, ['a', 'b', 'c'], 1);
  assert.strictEqual(three.radius, 30 * 1.5, 'reported radius includes the inflation');
  assertEvenRing(['a', 'b', 'c'].map(id => three.positions[id]), 'three items', 45 / 4);
  // Four is NOT inflated -- the threshold is exclusive.
  const four = ringPlacement(sizes, ['a', 'b', 'c', 'd'], 1);
  assert.strictEqual(four.radius, 40, 'four items get no inflation');
  assertEvenRing(['a', 'b', 'c', 'd'].map(id => four.positions[id]), 'four items', 40 / 4);
}
{
  // THE ONE-ITEM CORRUPTION FIX (GAPS.md 2d). The artifact assigned to a property literally named
  // `arrange`, so a one-item ring came back with the item unplaced under a key no caller reads. The
  // load-bearing assertion is that the ITEM'S OWN ID is the key -- a test that only checked the
  // coordinates would pass on the broken version, since `{x: 0, y: 0}` was the value either way.
  const result = ringPlacement({ solo: { r: 12 } }, ['solo'], 1);
  assert.deepStrictEqual(Object.keys(result.positions), ['solo'], 'keyed by the id, not "arrange"');
  assert.deepStrictEqual(result.positions.solo, { x: 0, y: 0 }, 'a lone item is the centre');
  assert.ok(!('arrange' in result.positions), 'and no stray key');
  // The radius is still reported, so a caller reserves space for the single item.
  assert.strictEqual(result.radius, 12, 'un-inflated: the single-item branch skips the ring maths');
}
{
  // EMPTY INPUT gives an empty ring and a zero radius. Internally the step is `2 * PI / 0`, i.e.
  // Infinity, but the placement loop never runs so it never escapes. Pinned as found.
  const result = ringPlacement({}, [], 1);
  assert.deepStrictEqual(result.positions, {});
  assert.strictEqual(result.radius, 0);
}
{
  // ZERO-SIZE ITEMS collapse the ring to the origin rather than producing NaN -- every item is placed,
  // all at (0, 0). Worth pinning: `ringPlacement` divides by nothing, so unlike `radialPlacement`
  // below it survives a zero radius.
  const ids = ['a', 'b', 'c', 'd'];
  const sizes = Object.fromEntries(ids.map(id => [id, { r: 0 }]));
  const result = ringPlacement(sizes, ids, 1);
  assert.strictEqual(result.radius, 0);
  ids.forEach(id => {
    assert.ok(Number.isFinite(result.positions[id].x) && Number.isFinite(result.positions[id].y),
      `${id} is finite`);
    close(norm(result.positions[id]), 0, `${id} is at the origin`);
  });
}
{
  // DETERMINISTIC: no randomness, no state. The same call twice gives identical output.
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const sizes = Object.fromEntries(ids.map((id, at) => [id, { r: 5 + at }]));
  assert.deepStrictEqual(ringPlacement(sizes, ids, 1.3), ringPlacement(sizes, ids, 1.3));
  assert.deepStrictEqual(gridPlacement(ids, 10, 4), gridPlacement(ids, 10, 4));
}

// --- radialPlacement: shells filled outermost first ------------------------------------------------
{
  // TEN ITEMS FIT IN ONE SHELL. Capacity is how many items of diameter `d` fit around a circle whose
  // area equals the combined square-area of the items, i.e. floor(2 * sqrt(PI * k)) -- 11 for k = 10,
  // capped at the 10 actually left. So all ten land on one ring, evenly spaced, starting on the x axis.
  const ids = Array.from({ length: 10 }, (unused, at) => `n${at}`);
  const { positions, radius } = radialPlacement(ids, 5, 2);
  assert.strictEqual(Object.keys(positions).length, 10, 'every id placed');
  const points = ids.map(id => positions[id]);
  // The solved shell radius satisfies PI * r^2 = k * d^2, and `scale / 2` is applied afterwards.
  const solved = 10 * Math.sqrt(10 / Math.PI);
  assertEvenRing(points, 'a single ten-item shell', solved * 2 / 2);
  close(bearing(positions.n9), 0, 'a well-populated shell starts on the x axis');
  // The reported extent is the widest shell inflated by the count multiplier, 2 by default.
  close(radius, solved * 2, 'the extent is the shell radius times the default multiplier');
}
{
  // MORE THAN ONE SHELL, and the OUTERMOST TAKES THE LAST IDS. That is the whole reason the placement
  // walks backwards, and it is invisible with a single shell.
  const ids = Array.from({ length: 30 }, (unused, at) => `n${at}`);
  const { positions } = radialPlacement(ids, 5, 2);
  assert.strictEqual(Object.keys(positions).length, 30, 'every id placed');
  // Group by distance from the origin: that is the shell structure, without assuming how many there are.
  const shells = new Map();
  ids.forEach(id => {
    const key = norm(positions[id]).toFixed(6);
    if (!shells.has(key)) shells.set(key, []);
    shells.get(key).push(id);
  });
  assert.ok(shells.size >= 2, `30 items need more than one shell (${shells.size})`);
  // Each shell is itself an even ring.
  [...shells.entries()].forEach(([key, members], index) => {
    if (members.length < 2) return;
    assertEvenRing(members.map(id => positions[id]), `shell ${index} of radius ${key}`);
  });
  // The last ids are on the widest shell, the first ids on the narrowest.
  const widest = Math.max(...ids.map(id => norm(positions[id])));
  const outer = ids.filter(id => Math.abs(norm(positions[id]) - widest) < 1e-9);
  const outerIndices = outer.map(id => Number(id.slice(1)));
  assert.strictEqual(Math.max(...outerIndices), 29, 'the last id is on the outer shell');
  assert.strictEqual(Math.min(...ids.map(id => norm(positions[id]))) < widest, true);
  const innermost = ids.reduce((best, id) => (norm(positions[id]) < norm(positions[best]) ? id : best), ids[0]);
  assert.ok(Number(innermost.slice(1)) < Math.min(...outerIndices), 'the first ids are inside');
  // Shells do not interleave: every id on the outer shell has a higher index than every id inside it.
  assert.ok(ids.every(id => (Math.abs(norm(positions[id]) - widest) < 1e-9
    ? Number(id.slice(1)) >= Math.min(...outerIndices)
    : Number(id.slice(1)) < Math.min(...outerIndices))), 'the shells partition the id list in order');
}
{
  // `placeShell` DIRECTLY. It mutates the map handed to it and reports where to continue -- `index` is
  // the next `highest`, or -1 when there is nothing left inside.
  const ids = Array.from({ length: 10 }, (unused, at) => `n${at}`);
  const into = {};
  const shell = placeShell(ids, 5, 9, into, 2);
  assert.strictEqual(shell.index, -1, 'ten items are consumed by one shell');
  assert.strictEqual(Object.keys(into).length, 10, 'placed into the map it was given');
  assert.ok(shell.radius > 0);

  // A shell that cannot take everything reports a positive continuation index, and the count it took
  // is exactly the drop in `highest`.
  const partial = {};
  const big = Array.from({ length: 60 }, (unused, at) => `n${at}`);
  const first = placeShell(big, 5, 59, partial, 2);
  assert.ok(first.index >= 0, 'more to do');
  assert.strictEqual(Object.keys(partial).length, 59 - first.index, 'took exactly what it reported');
}
{
  // THE `highest === 0` BRANCH is the centre, and it returns the ITEM radius rather than a solved shell
  // radius -- the only path where the returned `radius` is not a shell. Pinned because
  // `radialPlacement` feeds that value into its `widest` maximum.
  const into = {};
  const shell = placeShell(['solo'], 7, 0, into, 2);
  assert.deepStrictEqual(into, { solo: { x: 0, y: 0 } });
  assert.strictEqual(shell.radius, 7, 'the item radius comes straight back out');
  assert.strictEqual(shell.index, -1);
  // Which is why a one-item radial placement reports the item radius as its extent: multiplier 1.
  const one = radialPlacement(['solo'], 7, 2);
  assert.deepStrictEqual(one.positions, { solo: { x: 0, y: 0 } });
  assert.strictEqual(one.radius, 7);
}
{
  // THE SPARSE-SHELL CORRECTIONS pull a small shell in and start it on a sensible axis. A two-item
  // shell sits VERTICALLY and is pulled to 75% of its solved radius; the factors are asserted as
  // ratios against the uncorrected solve, so the arithmetic is not transcribed.
  const solvedFor = count => 2 * 5 * Math.sqrt(count / Math.PI);
  const two = radialPlacement(['a', 'b'], 5, 2);
  close(bearing(two.positions.b), Math.PI / 2, 'a pair starts pointing up');
  close(norm(two.positions.a) / (solvedFor(2) * 2 / 2), 0.75, 'and is pulled in to 75%');
  const three = radialPlacement(['a', 'b', 'c'], 5, 2);
  close(bearing(three.positions.c), Math.PI / 3, 'a triple starts at 60 degrees');
  close(norm(three.positions.a) / (solvedFor(3) * 2 / 2), 0.85, 'pulled in to 85%');
  const four = radialPlacement(['a', 'b', 'c', 'd'], 5, 2);
  close(bearing(four.positions.d), 0, 'a quad starts on the x axis');
  close(norm(four.positions.a) / (solvedFor(4) * 2 / 2), 0.85);
  const five = radialPlacement(['a', 'b', 'c', 'd', 'e'], 5, 2);
  close(norm(five.positions.a) / (solvedFor(5) * 2 / 2), 0.9, 'five is the last corrected count');
  // ...and it starts on the x axis, like the quad. Asserted separately from the radius factor: a
  // correction entry carries BOTH numbers, and checking only the factor left the start angle free.
  close(bearing(five.positions.e), 0, 'a five-shell starts on the x axis too');
  // Six is uncorrected: the capacity of a six-item set is 8, and 8 has no correction entry -- the
  // corrections are keyed by CAPACITY, not by the number of items placed.
  const six = radialPlacement(['a', 'b', 'c', 'd', 'e', 'f'], 5, 2);
  close(norm(six.positions.a) / (solvedFor(6) * 2 / 2), 1, 'no correction at capacity 6');
}
{
  // THE EXTENT MULTIPLIERS: 1, 3 and 2.5 for one, two and three items, and 2 for everything else --
  // including four, which shares the default. The multiplier is applied to the widest shell, so it is
  // observable as the ratio between the reported radius and the actual placement radius.
  const ratio = count => {
    const ids = Array.from({ length: count }, (unused, at) => `n${at}`);
    const { positions, radius } = radialPlacement(ids, 5, 2);
    const widest = Math.max(...ids.map(id => norm(positions[id])));
    return radius / (widest || 1);
  };
  close(ratio(2), 3, 'two items are inflated three-fold');
  close(ratio(3), 2.5);
  close(ratio(4), 2, 'four shares the default');
  close(ratio(10), 2, 'and so does ten');
}
{
  // SCALE SPREADS THE RESULT WITHOUT REDISTRIBUTING IT: the capacity decision is made before the scale
  // is applied, so doubling the scale doubles every radius and moves nobody between shells.
  const ids = Array.from({ length: 30 }, (unused, at) => `n${at}`);
  const single = radialPlacement(ids, 5, 1);
  const double = radialPlacement(ids, 5, 2);
  ids.forEach(id => {
    close(norm(double.positions[id]), 2 * norm(single.positions[id]), `${id} scaled uniformly`);
    close(bearing(double.positions[id]), bearing(single.positions[id]), `${id} kept its angle`);
  });
  close(double.radius, 2 * single.radius, 'and the reported extent scales too');
}
{
  // EMPTY INPUT terminates with nothing placed and a zero extent. Internally `highest` starts at -1, so
  // the do-while body runs once with a zero span and a capacity of 0, then reports -1 and stops.
  const result = radialPlacement([], 5, 2);
  assert.deepStrictEqual(result.positions, {});
  assert.strictEqual(result.radius, 0);
}
{
  // DEGENERATE INPUT, PRESERVED (GAPS.md 5). A ZERO ITEM RADIUS makes the area solve `0 / (PI * 0)`,
  // i.e. NaN, so the capacity is NaN, the placement loop never runs, and NOTHING IS PLACED while the
  // extent comes back NaN. It terminates only because `NaN >= 0` is false.
  //
  // Pinned rather than fixed: the cause is unambiguous but the intended behaviour is not, and a zero
  // radius should be unreachable via `legacyRadius`.
  const result = radialPlacement(['a', 'b', 'c'], 0, 2);
  assert.deepStrictEqual(result.positions, {}, 'no item is placed at all');
  assert.ok(Number.isNaN(result.radius), 'and the extent is NaN');
  // The single-item path is immune, because it never reaches the area solve.
  assert.deepStrictEqual(radialPlacement(['a'], 0, 2), { positions: { a: { x: 0, y: 0 } }, radius: 0 });
}
{
  // DETERMINISTIC, and the same fixture twice gives structurally identical output.
  const ids = Array.from({ length: 17 }, (unused, at) => `n${at}`);
  assert.deepStrictEqual(radialPlacement(ids, 6, 1.5), radialPlacement(ids, 6, 1.5));
}

{
  // THE SHELL SIZES ARE EXACT, AND THE SHELLS PARTITION THE ID LIST AT EXACT INDICES. The block above
  // asserts the shape of the partition without pinning where it falls, which leaves the capacity
  // arithmetic free: `floor` could be `ceil` and thirty items would still come out as two well-formed
  // rings, just 20/10 instead of 19/11. Capacity is floor(2 * sqrt(PI * k)) capped at what is left, so
  // for k = 30 the outer shell takes 19 -- and the members are named, outermost first.
  const ids = Array.from({ length: 30 }, (unused, at) => `n${at}`);
  const { positions } = radialPlacement(ids, 5, 2);
  const byShell = new Map();
  ids.forEach(id => {
    const key = norm(positions[id]).toFixed(6);
    if (!byShell.has(key)) byShell.set(key, []);
    byShell.get(key).push(id);
  });
  const ordered = [...byShell.entries()].sort((left, right) => Number(right[0]) - Number(left[0]));
  assert.deepStrictEqual(ordered.map(entry => entry[1].length), [19, 11],
    'thirty items are 19 outside and 11 inside, not 20 and 10');
  assert.deepStrictEqual(ordered[0][1],
    ['n11', 'n12', 'n13', 'n14', 'n15', 'n16', 'n17', 'n18', 'n19',
      'n20', 'n21', 'n22', 'n23', 'n24', 'n25', 'n26', 'n27', 'n28', 'n29'],
    'the outer shell is exactly the last nineteen ids');
  assert.deepStrictEqual(ordered[1][1],
    ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10'],
    'and the inner shell exactly the first eleven');
}
{
  // THE ANGLE ADVANCES ANTICLOCKWISE, and it advances as the id index DESCENDS -- the shell is filled
  // backwards from the end, so `n9` sits at the start angle and `n8` one positive step on from it. An
  // even ring is even in either direction, so `assertEvenRing` above cannot see a sign flip on `step`;
  // this walks the actual sequence.
  const ids = Array.from({ length: 10 }, (unused, at) => `n${at}`);
  const { positions } = radialPlacement(ids, 5, 2);
  const step = 2 * Math.PI / 10;
  close(bearing(positions.n9), 0, 'the last id is at the start angle');
  for (let at = 9; at > 0; at--) {
    const turn = (bearing(positions[`n${at - 1}`]) - bearing(positions[`n${at}`]) + 2 * Math.PI)
      % (2 * Math.PI);
    close(turn, step, `n${at - 1} is one POSITIVE step on from n${at}`);
  }
  // The two-item shell shows the same thing on the corrected start angle: `b` is at PI/2 and `a` is a
  // positive step (PI) beyond it, i.e. pointing down, not a negative step back to zero.
  const two = radialPlacement(['a', 'b'], 5, 2);
  close(bearing(two.positions.b), Math.PI / 2, 'b takes the start angle');
  close(two.positions.a.y / norm(two.positions.a), -1, 'and a is a positive step on, pointing down');
}
{
  // A SHELL SEQUENCE THAT LANDS EXACTLY ON `highest === 0` still places the centre item. Thirteen items
  // is the smallest such count: one shell of 12 consumes n1..n12 and reports `index` 0, so the loop
  // condition has to be `>= 0` rather than `> 0` or n0 is silently dropped.
  const ids = Array.from({ length: 13 }, (unused, at) => `n${at}`);
  const { positions } = radialPlacement(ids, 5, 2);
  assert.strictEqual(Object.keys(positions).length, 13, 'all thirteen placed, n0 included');
  assert.deepStrictEqual(positions.n0, { x: 0, y: 0 }, 'and n0 is the centre');
  assert.ok(ids.slice(1).every(id => norm(positions[id]) > 1e-9), 'the other twelve are on the shell');
  assertEvenRing(ids.slice(1).map(id => positions[id]), 'the twelve-item shell of thirteen');
  // Thirty-three items is the same situation two shells deep: 20, then 12, then the centre.
  const many = Array.from({ length: 33 }, (unused, at) => `n${at}`);
  const placed = radialPlacement(many, 5, 2);
  assert.strictEqual(Object.keys(placed.positions).length, 33);
  assert.deepStrictEqual(placed.positions.n0, { x: 0, y: 0 }, 'n0 is still the centre');
}

// --- radialPlacement: knownIds and translateArranged ----------------------------------------------
{
  // ORDER COMES FROM `ids`, NOT `items`. Every placement in this family is order-dependent, so this is
  // load-bearing: filtering by iterating `items` would silently reorder the arrangement.
  const items = { a: {}, b: {}, c: {} };
  assert.deepStrictEqual(knownIds(items, ['c', 'a', 'b']), ['c', 'a', 'b'], 'the caller sequence wins');
  assert.deepStrictEqual(knownIds(items, ['c', 'zz', 'a', 'nope']), ['c', 'a'], 'unknown ids dropped');
  assert.deepStrictEqual(knownIds(items, []), []);
  assert.deepStrictEqual(knownIds({}, ['a']), [], 'nothing is known of an empty map');
  // Duplicates are kept -- the filter is on presence, not uniqueness.
  assert.deepStrictEqual(knownIds(items, ['a', 'a']), ['a', 'a']);
  // The test is TRUTHINESS of the entry, so a falsy value is treated as absent. Pinned as found; real
  // callers store node objects.
  assert.deepStrictEqual(knownIds({ a: 0, b: {} }, ['a', 'b']), ['b'], 'a falsy entry counts as absent');
  // THE ID ITSELF IS PUSHED, not a copy of it coerced to a string. `idsToArrange` comes from user
  // options via `toArray`, so a numeric id reaches here unconverted, and the placers then use the
  // result to index `items` -- which was keyed by the same untyped value. `deepStrictEqual` on the
  // array is what catches a coercion; `['5']` and `[5]` both look right printed.
  const numeric = knownIds({ 5: { id: 5 } }, [5]);
  assert.deepStrictEqual(numeric, [5], 'a numeric id survives as a number');
  assert.strictEqual(typeof numeric[0], 'number', 'not stringified on the way through');
  // `ids` IS NOT READ PAST ITS END. Ordinarily an over-run is invisible, because `items[undefined]` is
  // itself undefined -- but a map carrying a literal `undefined` key makes the extra probe observable,
  // and it would push `undefined` into the id list for the placers to index by.
  const withStrayKey = { a: { id: 'a' }, undefined: { id: 'stray' } };
  assert.deepStrictEqual(knownIds(withStrayKey, ['a']), ['a'], 'no phantom entry off the end');
  assert.deepStrictEqual(knownIds(withStrayKey, []), [], 'and none from an empty id list');
}
{
  // ONLY FLAGGED ITEMS MOVE. This is what keeps the untouched part of the chart still while the
  // arranged set is translated into place.
  const items = {
    moved: { x: 10, y: 20, arranged: true },
    still: { x: 10, y: 20 },
    alsoStill: { x: 0, y: 0, arranged: false },
  };
  let seen = null;
  translateArranged(items, 5, -3, (result, context) => { seen = [result, context]; });
  assert.deepStrictEqual(items.moved, { x: 15, y: 17, arranged: true });
  assert.deepStrictEqual(items.still, { x: 10, y: 20 }, 'unflagged, so untouched');
  assert.deepStrictEqual(items.alsoStill, { x: 0, y: 0, arranged: false });
  // The completion contract the arrange dispatcher relies on: `(items, {})`, with the SAME object.
  assert.strictEqual(seen[0], items, 'the items map itself is handed back');
  assert.deepStrictEqual(seen[1], {}, 'and an empty second argument');
}
{
  // A zero offset still calls back -- there is no early return -- and an empty map is fine.
  let calls = 0;
  translateArranged({ a: { x: 1, y: 1, arranged: true } }, 0, 0, () => { calls += 1; });
  translateArranged({}, 5, 5, () => { calls += 1; });
  assert.strictEqual(calls, 2, 'completion always fires');
}

// --- concavity: the tests -------------------------------------------------------------------------
{
  // `longestSideConcavity`: dig in when the opposite vertex is closer to BOTH endpoints than they are
  // to each other. Both conditions are needed, so the two one-sided cases are asserted false.
  const xs = coords([0, 10, 5, 0]);
  const ys = coords([0, 0, 1, 100]);
  const isConcave = longestSideConcavity(xs, ys);
  // 0-1 is 10 long; vertex 2 is about 5.1 from each end, so both are shorter: dig in.
  assert.strictEqual(isConcave(0, 1, 2), true, 'a near opposite vertex digs in');
  // Vertex 3 is 100 away from vertex 0's end, so the edge is not too long relative to it.
  assert.strictEqual(isConcave(0, 1, 3), false, 'a far opposite vertex does not');
  // Asymmetric case: close to one endpoint, far from the other. STRICTLY closer to both is required.
  const nearOne = longestSideConcavity(coords([0, 10, 0]), coords([0, 0, 9]));
  assert.strictEqual(nearOne(0, 1, 2), false, 'closer to one endpoint only is not enough');
  // THE COMPARISON IS STRICT. An opposite vertex exactly the edge length from one endpoint does not
  // qualify, which is what stops a uniformly spaced point cloud being eaten away. Distances chosen to
  // be exact in floating point: edge 0-1 is 4, and vertex 2 is exactly 4 from vertex 0.
  const exact = longestSideConcavity(coords([0, 4, 0]), coords([0, 0, 4]));
  assert.strictEqual(exact(0, 1, 2), false, 'a distance equal to the edge does not qualify');
  // Nudge that vertex inwards and it does.
  const nudged = longestSideConcavity(coords([0, 4, 2]), coords([0, 0, 1.5]));
  assert.strictEqual(nudged(0, 1, 2), true, 'strictly closer to both ends');
  /*
   * STRICTNESS, ONE ENDPOINT AT A TIME. The `exact` fixture above has the opposite vertex exactly the
   * edge length from vertex 0 AND further than the edge from vertex 1, so the second conjunct is
   * false regardless and relaxing EITHER comparison to `<=` leaves the answer false. It therefore
   * pins neither.
   *
   * These two do. Both use a 3-4-5 triple so the equal distance is exact in binary floating point,
   * and each puts the other endpoint strictly inside -- so exactly one conjunct sits on the boundary
   * and the verdict flips if that one comparison is relaxed.
   */
  // Edge 0-1 is 5 long. Vertex 2 is exactly 5 from vertex 0 and sqrt(20) from vertex 1.
  const equalAtA = longestSideConcavity(coords([0, 5, 3]), coords([0, 0, 4]));
  assert.strictEqual(equalAtA(0, 1, 2), false, 'equal at the FIRST endpoint does not qualify');
  // Mirrored: exactly 5 from vertex 1, sqrt(20) from vertex 0.
  const equalAtB = longestSideConcavity(coords([0, 5, 2]), coords([0, 0, 4]));
  assert.strictEqual(equalAtB(0, 1, 2), false, 'nor equal at the SECOND endpoint');
  /*
   * A SLANTED EDGE. Every other fixture in this block puts both endpoints on the x axis, which makes
   * `ay` and `by` interchangeable -- so the two distance formulas could draw their y term from the
   * wrong endpoint and no horizontal fixture would notice. Vertex 0 is (0, 0), vertex 1 is (3, 4)
   * so the edge is 5 long and the endpoints differ in BOTH coordinates.
   *
   * Vertex 2 at (4, 1) is sqrt(17) from vertex 0 and sqrt(10) from vertex 1: strictly inside both,
   * so it digs in. Reading `by` where `ay` belongs makes the first distance exactly 5 and the verdict
   * false, which is what this fixture discriminates.
   */
  const slanted = longestSideConcavity(coords([0, 3, 4]), coords([0, 4, 1]));
  assert.strictEqual(slanted(0, 1, 2), true, 'a slanted edge digs in on a near vertex');
  assert.strictEqual(slanted(1, 0, 2), true, 'and the test is symmetric in the two endpoints');
  // A vertex beyond the far end of the same slanted edge does not.
  const slantedFar = longestSideConcavity(coords([0, 3, 30]), coords([0, 4, 40]));
  assert.strictEqual(slantedFar(0, 1, 2), false, 'a distant vertex on a slanted edge does not');
  /*
   * NOTHING AT THE ORIGIN. Every fixture above -- the slanted one included -- puts the FIRST endpoint
   * at (0, 0), where `ax` and `ay` are both zero and therefore interchangeable. So `ys.get(a)` could
   * be read from the x tensor and no fixture would notice; the slanted case does exercise a non-origin
   * `a` when called as `slanted(1, 0, 2)`, but the verdict happens to come out the same either way.
   *
   * Here the first endpoint is (2, 10): swapping its y for its x shortens the edge from sqrt(104) to
   * sqrt(8), which is shorter than the opposite vertex's distance to it, so the verdict flips from
   * true to false. The tall-and-narrow shape is deliberate -- an endpoint with |x| < |y| is what makes
   * the wrong read shrink the edge rather than grow it, and a growing edge only makes the predicate
   * more willing to dig in, which is much harder to observe.
   */
  const offOrigin = longestSideConcavity(coords([2, 0, 7]), coords([10, 0, 5]));
  assert.strictEqual(offOrigin(0, 1, 2), true,
    'the first endpoint is read from both tensors, not the x one twice');
  // The mirror, so the same claim covers the SECOND endpoint's y as well.
  const offOriginMirrored = longestSideConcavity(coords([0, 2, 7]), coords([0, 10, 5]));
  assert.strictEqual(offOriginMirrored(0, 1, 2), true, 'and so is the second endpoint');
}
{
  // `circleConcavity` measures the GAP BETWEEN CIRCLES, not between centres, so it hugs node geometry.
  // Centres 10 apart, radii 3 and 4, so the gap is 3.
  const xs = coords([0, 10]);
  const ys = coords([0, 0]);
  const radii = coords([3, 4]);
  assert.strictEqual(circleConcavity(xs, ys, radii, 2)(0, 1), true, 'a 3 gap exceeds a slack of 2');
  assert.strictEqual(circleConcavity(xs, ys, radii, 3)(0, 1), false, 'the comparison is strict');
  assert.strictEqual(circleConcavity(xs, ys, radii, 4)(0, 1), false, 'and a bigger slack tolerates it');
  /*
   * A FIXTURE WITH NOTHING AT THE ORIGIN AND NO SHARED AXIS. The pair above sits at (0, 0) and
   * (10, 0), which makes the fixture blind twice over: with one x at zero a difference and a sum have
   * the same magnitude, and with both y at zero the y term vanishes entirely. So `xs.get(a) - xs.get(b)`,
   * `xs.get(a) + xs.get(b)`, and a distance that SUBTRACTS the y term are all indistinguishable there.
   *
   * Here vertex 0 is (3, -4) and vertex 1 is (15, 1): dx is -12, dy is -5, so the centre distance is
   * exactly 13 and the gap over radii 3 and 4 is exactly 6. Every mutated form of that arithmetic
   * gives a different number, and the three slacks below bracket them.
   */
  const offAxis = slack => circleConcavity(coords([3, 15]), coords([-4, 1]), coords([3, 4]), slack)(0, 1);
  assert.strictEqual(offAxis(5.5), true, 'a gap of exactly 6 exceeds a slack of 5.5');
  assert.strictEqual(offAxis(6), false, 'and equals, rather than exceeds, a slack of 6');
  // A slack above the gap but below what a summed dx would produce: pins the sign of the difference.
  assert.strictEqual(offAxis(7), false, 'a slack of 7 tolerates it');
  // Overlapping circles give a negative gap, which no non-negative slack can exceed.
  const overlapping = circleConcavity(coords([0, 5]), coords([0, 0]), coords([4, 4]), 0);
  assert.strictEqual(overlapping(0, 1), false, 'touching or overlapping nodes are never a concavity');
  // Symmetric in its arguments, since it is a distance.
  const test = circleConcavity(xs, ys, radii, 2);
  assert.strictEqual(test(0, 1), test(1, 0));
  // It ignores the third argument `concave` passes it, which is the vertex opposite -- so a radius-based
  // hull is decided by the edge alone.
  assert.strictEqual(test(0, 1, 999), test(0, 1), 'the opposite vertex is not consulted');
}

// --- concavity: the convex boundary ---------------------------------------------------------------
{
  // A SQUARE WITH A POINT IN THE MIDDLE. With no concavity test the result is the convex boundary, so
  // the four square edges and nothing else -- the interior point contributes only interior edges.
  //
  // This is the fixture for "the hull contains its input points": every input point, the interior one
  // included, lies inside the polygon the boundary traces.
  const xs = coords([0, 10, 10, 0, 5]);
  const ys = coords([0, 0, 10, 10, 5]);
  const triangles = [];
  assert.strictEqual(triangulate(xs, ys, triangles), null, 'the fixture triangulates');
  assert.strictEqual(triangles.length / 3, 4, 'four triangles around the interior point');

  const hull = drainToArray(concave(5, triangles), edge => edge.slice());
  assert.strictEqual(hull.length, 4, 'four boundary edges');
  // Edges come back normalised as [low, high], which is what makes them comparable.
  hull.forEach(([low, high]) => assert.ok(low < high, `[${low}, ${high}] is normalised`));
  const asKeys = hull.map(edge => edge.join('-')).sort();
  assert.deepStrictEqual(asKeys, ['0-1', '0-3', '1-2', '2-3'], 'exactly the square perimeter');
  /*
   * THE EMITTED ORDER, UNSORTED. Boundary slots are collected while walking the edge-sorted slot list,
   * so the edges come back in ascending `[low, high]` order -- and this is the one assertion that
   * pins the SORT DIRECTION. Reversing either key of the comparator still puts the two slots of a
   * shared edge adjacent, so the interior-edge pairing, the boundary SET, the cycle property and the
   * contains-every-point property all survive it unchanged; only the sequence changes.
   *
   * It is load-bearing beyond tidiness: `boundary` is the array the dig-in loop walks, and the
   * `onBoundary` gate makes digging in order-dependent, so the order here decides which concavities
   * a real predicate is allowed to cut. Both keys are exercised -- `0-1` before `0-3` is the
   * secondary key, `0-*` before `1-*` the primary.
   */
  assert.deepStrictEqual(hull.map(edge => edge.join('-')), ['0-1', '0-3', '1-2', '2-3'],
    'ascending by low vertex, then by high vertex');
  // The interior point is on no boundary edge, which is the same claim from the other direction.
  assert.ok(hull.every(edge => !edge.includes(4)), 'the interior point is not on the hull');
  // The boundary is a simple CYCLE: every hull vertex has exactly two incident hull edges.
  const degree = new Map();
  hull.forEach(edge => edge.forEach(v => degree.set(v, (degree.get(v) || 0) + 1)));
  assert.deepStrictEqual([...new Set(degree.values())], [2], 'each hull vertex has degree two');

  // AND THE HULL CONTAINS EVERY INPUT POINT. Checked by walking the cycle into a polygon and testing
  // each point against it, so the claim does not rest on the edge list being the one I predicted.
  const polygon = cycleOf(hull);
  assert.strictEqual(polygon.length, 4);
  for (let vertex = 0; vertex < 5; vertex++) {
    assert.ok(pointInPolygon(xs.get(vertex), ys.get(vertex), polygon.map(v => [xs.get(v), ys.get(v)])),
      `input point ${vertex} is inside the hull`);
  }
}
{
  // A LARGER CONVEX SET: a 4x4 lattice. The convex boundary is the twelve perimeter points, and the
  // hull-contains-every-point property is asserted over all sixteen.
  const points = [];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) points.push([column, row]);
  const xs = coords(points.map(point => point[0]));
  const ys = coords(points.map(point => point[1]));
  const triangles = [];
  assert.strictEqual(triangulate(xs, ys, triangles), null);

  const hull = drainToArray(concave(points.length, triangles), edge => edge.slice());
  const onHull = new Set(hull.flat());
  // The four interior lattice points are excluded, the twelve perimeter ones are not.
  points.forEach(([x, y], at) => {
    const isInterior = x > 0 && x < 3 && y > 0 && y < 3;
    assert.strictEqual(onHull.has(at), !isInterior, `point (${x}, ${y}) on the hull: ${!isInterior}`);
  });
  // Still a simple cycle, and it encloses everything.
  const polygon = cycleOf(hull).map(v => [xs.get(v), ys.get(v)]);
  assert.strictEqual(polygon.length, onHull.size, 'the cycle visits every hull vertex once');
  points.forEach(([x, y]) => {
    assert.ok(pointInPolygon(x, y, polygon), `(${x}, ${y}) is inside the hull`);
  });
}
{
  // THE FIXED CORRUPTION (four substitutions, GAPS.md 2). Left as found, EVERY slot was treated as a
  // boundary edge, so the result was all three edges of every triangle rather than a hull.
  //
  // The load-bearing assertion is therefore a COUNT: a triangulation of n points into t triangles has
  // 3t slots, and the boundary is strictly fewer. A test that only checked the edges were valid would
  // have passed on the broken version.
  const xs = coords([0, 10, 10, 0, 5]);
  const ys = coords([0, 0, 10, 10, 5]);
  const triangles = [];
  triangulate(xs, ys, triangles);
  const hull = drainToArray(concave(5, triangles), edge => edge.slice());
  assert.ok(hull.length < triangles.length, `${hull.length} boundary edges from ${triangles.length} slots`);
  // Interior edges are paired and dropped: 3t slots = 2 * interior + boundary, exactly.
  const distinct = new Set();
  for (let slot = 0; slot < triangles.length; slot++) {
    const from = triangles[slot];
    const to = triangles[slot + (slot % 3 === 2 ? -2 : 1)];
    distinct.add([Math.min(from, to), Math.max(from, to)].join('-'));
  }
  const interior = triangles.length - hull.length;
  assert.strictEqual(interior % 2, 0, 'interior slots come in pairs');
  assert.strictEqual(distinct.size, interior / 2 + hull.length, 'every slot is accounted for');
}
{
  // A SINGLE TRIANGLE has no interior edges, so all three slots are boundary. This is also the case
  // that exercises the "final unpaired slot" tail: three slots is an odd count, so the while loop
  // leaves one behind for the tail to pick up.
  const xs = coords([0, 10, 5]);
  const ys = coords([0, 0, 8]);
  const triangles = [];
  triangulate(xs, ys, triangles);
  assert.strictEqual(triangles.length, 3);
  const hull = drainToArray(concave(3, triangles), edge => edge.join('-')).sort();
  assert.deepStrictEqual(hull, ['0-1', '0-2', '1-2'], 'all three edges, none dropped');
}
{
  // EMPTY INPUT returns an empty iterator rather than throwing, which is the guard `diskPacking` relies
  // on when the fixed set is too small to triangulate.
  assert.deepStrictEqual(drainToArray(concave(0, []), edge => edge), []);
  assert.deepStrictEqual(drainToArray(concave(5, []), edge => edge), [], 'and with a vertex count');
  // Fewer than three points produce no triangles, so the same path is reached from real input.
  const triangles = [];
  triangulate(coords([0, 1]), coords([0, 1]), triangles);
  assert.deepStrictEqual(triangles, []);
  assert.deepStrictEqual(drainToArray(concave(2, triangles), edge => edge), []);
}
{
  /*
   * `vertexCount` IS THE SIZE OF THE `onBoundary` TABLE, AND IT IS INDEXED BY VERTEX. Every other
   * fixture here feeds `concave` a real triangulation of a dense point set, where the slot count
   * `3 * triangles` always exceeds the vertex count -- so sizing the table from the slot list instead
   * of from `vertexCount` gives an array that is merely bigger than needed, and nothing observable
   * changes. That is the whole reason the parameter's role went unpinned.
   *
   * SPARSE VERTEX NUMBERING separates them. `concave` is purely combinatorial -- it never reads a
   * coordinate -- so a hand-built triangle fan is legitimate input, and the ids in it need not be
   * dense. Here three triangles (nine slots) fan around vertex 20, which is the ONLY interior vertex
   * and therefore the only one `onBoundary` is consulted for. A table sized 9 cannot hold index 20:
   * the write is silently dropped and the read comes back `undefined`, so `onBoundary[opposite] === 0`
   * is false and the dig-in never happens.
   *
   * The observable has to be the dug-in boundary, because the CONVEX boundary is identical either way
   * -- the gate is only reached once there is a predicate.
   */
  const fan = [0, 1, 20, 1, 2, 20, 2, 0, 20];
  assert.deepStrictEqual(drainToArray(concave(21, fan), edge => edge.join('-')),
    ['0-1', '0-2', '1-2'], 'the convex boundary of a fan is its outer triangle');
  // Vertex 20 is interior, so an always-true predicate digs into the first outer edge and reaches it.
  assert.deepStrictEqual(drainToArray(concave(21, fan, () => true), edge => edge.join('-')),
    ['0-2', '1-2', '1-20', '0-20'],
    'the dig-in reaches vertex 20, so onBoundary was big enough to hold it');
  // And the gate closed for the other two outer edges once 20 was marked: the predicate is consulted
  // exactly once, which is what makes the emitted sequence above the full story.
  const seen = [];
  drainToArray(concave(21, fan, (a, b, opposite) => {
    seen.push([a, b, opposite]);
    return true;
  }), edge => edge);
  assert.deepStrictEqual(seen, [[0, 1, 20]], 'consulted once, with the interior vertex as opposite');
}

// --- concavity: digging in ------------------------------------------------------------------------
{
  // WITH A CONCAVITY TEST THE BOUNDARY GROWS. An always-true test digs into every boundary edge whose
  // opposite vertex is not already on the hull, replacing one edge with two -- so the result is longer
  // than the convex boundary and reaches interior vertices.
  const points = [];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) points.push([column, row]);
  const xs = coords(points.map(point => point[0]));
  const ys = coords(points.map(point => point[1]));
  const triangles = [];
  triangulate(xs, ys, triangles);

  const convexHull = drainToArray(concave(points.length, triangles), edge => edge.slice());
  const dug = drainToArray(concave(points.length, triangles, () => true), edge => edge.slice());
  assert.ok(dug.length > convexHull.length, `dug in: ${dug.length} edges vs ${convexHull.length}`);
  // Interior vertices are now reached, which is the point of digging in.
  const dugVertices = new Set(dug.flat());
  const convexVertices = new Set(convexHull.flat());
  assert.ok([...dugVertices].some(vertex => !convexVertices.has(vertex)),
    'the boundary now includes vertices the convex hull did not');
  // Every returned edge is still a real triangle edge, normalised.
  const realEdges = new Set();
  for (let slot = 0; slot < triangles.length; slot++) {
    const from = triangles[slot];
    const to = triangles[slot + (slot % 3 === 2 ? -2 : 1)];
    realEdges.add([Math.min(from, to), Math.max(from, to)].join('-'));
  }
  dug.forEach(([low, high]) => {
    assert.ok(low < high, `[${low}, ${high}] is normalised`);
    assert.ok(realEdges.has(`${low}-${high}`), `[${low}, ${high}] is a triangulation edge`);
  });
}
{
  // AN ALWAYS-FALSE TEST IS THE CONVEX BOUNDARY, unchanged. So the presence of a test is not itself
  // what changes the answer -- a mutant that dug in regardless of the predicate would fail here.
  const xs = coords([0, 10, 10, 0, 5]);
  const ys = coords([0, 0, 10, 10, 5]);
  const triangles = [];
  triangulate(xs, ys, triangles);
  const convexHull = drainToArray(concave(5, triangles), edge => edge.join('-')).sort();
  const withFalse = drainToArray(concave(5, triangles, () => false), edge => edge.join('-')).sort();
  assert.deepStrictEqual(withFalse, convexHull, 'nothing dug in');
  // The predicate is called with (from, to, opposite): three vertex indices, all in range, and the
  // first two are the endpoints of a boundary edge. Vertex-indexed, not slot-indexed -- which is one of
  // the four things the corruption got wrong.
  const seen = [];
  drainToArray(concave(5, triangles, (a, b, opposite) => {
    seen.push([a, b, opposite]);
    return false;
  }), edge => edge);
  assert.ok(seen.length > 0, 'the predicate was consulted');
  seen.forEach(([a, b, opposite]) => {
    [a, b, opposite].forEach(vertex => {
      assert.ok(Number.isInteger(vertex) && vertex >= 0 && vertex < 5,
        `${vertex} is a vertex index, not a slot`);
    });
    assert.notStrictEqual(a, b, 'an edge has two distinct ends');
    assert.ok(opposite !== a && opposite !== b, 'and the opposite vertex is a third one');
  });
  // Every pair handed to the predicate is a boundary edge of the convex hull.
  seen.forEach(([a, b]) => {
    assert.ok(convexHull.includes([Math.min(a, b), Math.max(a, b)].join('-')),
      `[${a}, ${b}] is a boundary edge`);
  });
}
{
  // DIGGING IN DOES NOT REVISIT A HULL VERTEX. `onBoundary` gates it, which is what keeps the boundary
  // a simple cycle -- so no vertex gains more than two incident edges even with an always-true test.
  const points = [];
  for (let row = 0; row < 5; row++) for (let column = 0; column < 5; column++) points.push([column, row]);
  const xs = coords(points.map(point => point[0]));
  const ys = coords(points.map(point => point[1]));
  const triangles = [];
  triangulate(xs, ys, triangles);
  const dug = drainToArray(concave(points.length, triangles, () => true), edge => edge.slice());
  const degree = new Map();
  dug.forEach(edge => edge.forEach(v => degree.set(v, (degree.get(v) || 0) + 1)));
  assert.deepStrictEqual([...new Set(degree.values())].sort(), [2],
    'every boundary vertex still has exactly two edges');
  // Determinism holds with a predicate too -- the dig-in loop appends to the array it is iterating, so
  // a stale bound would show up as a different result on a second call.
  const again = drainToArray(concave(points.length, triangles, () => true), edge => edge.join('-'));
  assert.deepStrictEqual(dug.map(edge => edge.join('-')), again, 'the same hull twice');
}
{
  // WITH A REAL PREDICATE: a dense cluster and one far-flung point. `longestSideConcavity` digs in
  // around the sparse region, so the point count on the boundary changes with the geometry rather than
  // with a flag.
  const cluster = [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]];
  const points = [...cluster, [1, 12]];
  const xs = coords(points.map(point => point[0]));
  const ys = coords(points.map(point => point[1]));
  const triangles = [];
  triangulate(xs, ys, triangles);
  const convexHull = drainToArray(concave(points.length, triangles), edge => edge.slice());
  const concaveHull = drainToArray(
    concave(points.length, triangles, longestSideConcavity(xs, ys)), edge => edge.slice(),
  );
  // The far point is on the convex boundary either way -- it cannot be dug away, only around.
  assert.ok(convexHull.some(edge => edge.includes(9)), 'the outlier is on the convex hull');
  // The long edges to the outlier are exactly what the predicate targets, so the concave boundary is
  // different from the convex one and no smaller.
  assert.ok(concaveHull.length >= convexHull.length);
  assert.notDeepStrictEqual(
    concaveHull.map(edge => edge.join('-')).sort(),
    convexHull.map(edge => edge.join('-')).sort(),
    'the geometry actually triggered a dig-in',
  );
}
{
  /*
   * THREE IRREGULAR FIVE-POINT SETS, dug in with an always-true predicate and their emitted edge
   * sequence pinned. Each one discriminates a different piece of the dig-in bookkeeping that the
   * lattice fixtures cannot, because a lattice is symmetric in exactly the ways these mutations are:
   *
   *   which of the triangle's two remaining slots is `to` and which is `opposite`. `switch (slot % 3)`
   *     assigns `secondSlot` and `thirdSlot` per slot position, and swapping them within a case still
   *     names the same two edges -- so the boundary stays a valid normalised edge list of the right
   *     length. What changes is the vertex handed to the predicate as `opposite`, the vertex the
   *     `onBoundary` gate consults, and the order the two replacements are appended in. Only pinned
   *     coordinates and a pinned ORDER see it. Cases 0 and 2 need separate fixtures: whether a dug-in
   *     boundary slot happens to sit at position 0, 1 or 2 of its triangle is a property of the
   *     triangulation, not something a caller controls.
   *
   *   that BOTH ends of a boundary edge are marked on `onBoundary`. Edges are normalised to
   *     `[low, high]`, so the largest hull vertex is never any edge's `edge[0]` -- dropping the
   *     `edge[1]` mark leaves it looking un-visited and lets a later dig-in cut through to it,
   *     breaking the simple cycle. A degree check catches that only if the extra visit lands on the
   *     same vertex twice, which it need not.
   */
  const digAll = (px, py) => {
    const xs = coords(px);
    const ys = coords(py);
    const triangles = [];
    assert.strictEqual(triangulate(xs, ys, triangles), null, `${px} triangulates`);
    const dug = drainToArray(concave(px.length, triangles, () => true), edge => edge.slice());
    // Whatever the sequence, digging in must leave a single simple cycle over the points it reaches.
    const degree = new Map();
    dug.forEach(edge => edge.forEach(v => degree.set(v, (degree.get(v) || 0) + 1)));
    assert.deepStrictEqual([...new Set(degree.values())], [2], `${px}: every vertex has degree two`);
    assert.strictEqual(cycleOf(dug).length, degree.size, `${px}: one cycle`);
    return dug.map(edge => edge.join('-'));
  };
  // Discriminates `slot % 3 === 0`: the dug-in slot here is the first of its triangle.
  assert.deepStrictEqual(digAll([18, 7, 7, 0, 13], [12, 21, 22, 19, 13]),
    ['0-2', '0-4', '3-4', '1-2', '1-3'], 'case 0 assigns second/third in that order');
  // Discriminates the `default` case, `slot % 3 === 2`, where both other slots are behind it.
  assert.deepStrictEqual(digAll([6, 16, 7, 8, 3], [14, 18, 11, 19, 19]),
    ['1-3', '2-4', '3-4', '0-2', '0-1'], 'case 2 assigns second/third in that order');
  // Discriminates the `onBoundary[edge[1]]` mark: vertex 4 is a hull vertex reachable only that way.
  assert.deepStrictEqual(digAll([20, 23, 7, 5, 12], [9, 7, 19, 15, 14]),
    ['1-3', '0-1', '0-2', '2-4', '3-4'], 'both ends of every boundary edge are marked visited');
  /*
   * AND THE `onBoundary[edge[0]]` MARK, WHICH IS THE MIRROR CASE THE COMMENT ABOVE ARGUES FOR BUT DOES
   * NOT COVER. The reasoning there is about the LARGEST hull vertex never appearing as an `edge[0]`;
   * the same reasoning says the SMALLEST never appears as an `edge[1]`, so dropping the low mark
   * leaves vertex 0 looking un-visited. Neither of the three fixtures above notices: they all still
   * come back as one simple cycle of five normalised edges, just a different five.
   *
   * On these points, dropping the low mark digs through to vertex 1 and emits `1-2` where the correct
   * boundary has `2-3` -- so only the pinned sequence discriminates it. The degree and cycle checks in
   * `digAll` pass either way.
   */
  assert.deepStrictEqual(digAll([15, 14, 17, 22, 2], [8, 25, 14, 23, 25]),
    ['0-4', '1-3', '1-4', '0-2', '2-3'], 'the LOW end of every boundary edge is marked too');
}
{
  /*
   * THE `twin` TABLE: A DIG-IN CONTINUES IN THE NEIGHBOURING TRIANGLE, NOT THE SAME ONE.
   *
   * When an edge is dug into, the two replacement slots pushed onto `boundary` are the TWINS of the
   * triangle's other two slots -- the slots describing the same two edges from the adjacent triangles'
   * side. That matters because the dig-in loop keeps walking the array it is appending to: the slot's
   * position decides which triangle the NEXT dig-in considers. Pushing the near-side slot instead
   * would name the same edge and pass every structural check while sending the walk back into the
   * triangle just abandoned.
   *
   * That is why none of the invariants above catch it. `edgeOfSlot` normalises both slots of a shared
   * edge to the same `[low, high]` pair, so a self-twin yields identical EDGES at the moment it is
   * pushed; the divergence only appears one dig-in later, and the result is still a normalised list
   * of real triangulation edges. The lattice fixtures are too regular to expose it -- their symmetry
   * makes both continuations reach the same set. So the coordinates are pinned here, deliberately
   * irregular: no two x equal except by chance, no shared y column, no symmetry to hide behind.
   *
   * Vertices, in order: (7,12) (15,14) (4,12) (20,15) (3,8) (6,12). Six points, one long thin fan,
   * which `longestSideConcavity` cuts into twice.
   */
  const xs = coords([7, 15, 4, 20, 3, 6]);
  const ys = coords([12, 14, 12, 15, 8, 12]);
  const triangles = [];
  assert.strictEqual(triangulate(xs, ys, triangles), null, 'the fixture triangulates');
  const dug = drainToArray(concave(6, triangles, longestSideConcavity(xs, ys)), edge => edge.slice());
  // The exact sequence. Both a wrong twin and a wrong push order change it, and nothing weaker does:
  // a self-twin still gives six normalised real edges here, just a different six.
  assert.deepStrictEqual(dug.map(edge => edge.join('-')),
    ['2-4', '3-4', '1-3', '2-5', '0-1', '0-5'],
    'the concave boundary, in emission order');
  // Still a simple cycle over all six vertices, which is the property the twin lookup protects.
  const degree = new Map();
  dug.forEach(edge => edge.forEach(v => degree.set(v, (degree.get(v) || 0) + 1)));
  assert.deepStrictEqual([...new Set(degree.values())], [2], 'every vertex has degree two');
  assert.strictEqual(degree.size, 6, 'and every input vertex is on the boundary');
  assert.strictEqual(cycleOf(dug).length, 6, 'one cycle, not two');
  // It really did dig in: the convex hull of these six points is strictly smaller.
  const convexHull = drainToArray(concave(6, triangles), edge => edge.join('-'));
  assert.ok(dug.length > convexHull.length, `${dug.length} concave edges vs ${convexHull.length} convex`);
}
{
  // The namespace object mirrors the bundle's `qa`.
  assert.deepStrictEqual(Object.keys(concavity).sort(),
    ['circleConcavity', 'concave', 'longestSideConcavity']);
  assert.strictEqual(Object.getPrototypeOf(concavity), null);
  assert.strictEqual(concavity.concave, concave);
  assert.strictEqual(concavity.longestSideConcavity, longestSideConcavity);
  assert.strictEqual(concavity.circleConcavity, circleConcavity);
}

// --- rectPacking: defaults and construction -------------------------------------------------------
{
  assert.deepStrictEqual(RECT_PACKING_DEFAULTS, {
    aspectRatio: 1.33,
    padding: { proportion: 0, min: 0, max: 0 },
    groupOrder: undefined,
  });
  // `createRectPacking` merges the caller's options over a FRESH object, so the defaults are not
  // mutated -- worth pinning, because `mergeAll` mutates its target and the target here is `{}`.
  const layout = createRectPacking({ aspectRatio: 2 });
  assert.ok(layout instanceof RectPacking);
  assert.strictEqual(layout.opts.aspectRatio, 2, 'the caller wins');
  assert.deepStrictEqual(layout.opts.padding, { proportion: 0, min: 0, max: 0 }, 'defaults fill in');
  assert.strictEqual(RECT_PACKING_DEFAULTS.aspectRatio, 1.33, 'the defaults object is untouched');
  // A fresh layout has nothing packed, so progress is 0 and there are no bounds yet.
  assert.strictEqual(layout.progress(), 0);
  assert.strictEqual(layout.bounds, null);
  assert.strictEqual(layout.packingResult, null);
  assert.deepStrictEqual(layout.groupState, []);
  // Namespaces mirror the bundle's `rc` and `cc`.
  assert.strictEqual(Object.getPrototypeOf(rectPacking), null);
  assert.deepStrictEqual(Object.keys(rectPacking), ['create']);
  assert.strictEqual(rectPacking.create, createRectPacking);
  assert.strictEqual(Object.getPrototypeOf(pin), null);
  assert.strictEqual(pin.create, createPin);
}
{
  // THE PACKING CONTRACT AT THE GROUP LEVEL. Three groups of two nodes each, all starting on top of one
  // another, driven until it reports done. What is asserted is the same pair as for the solver -- group
  // boxes do not overlap and stay inside the bounds -- plus the thing only this layout can get wrong:
  // each group is translated RIGIDLY, so its internal arrangement survives.
  const coordinates = [
    [0, 0], [10, 0], // group 0
    [0, 0], [0, 10], // group 1
    [5, 5], [15, 5], // group 2
  ];
  const properties = propertiesOf(coordinates, [5, 5, 5, 5, 5, 5], [[0, 1], [2, 3], [4, 5]]);
  const before = positionsOf(properties, 6);
  const layout = createRectPacking({});

  let runs = 0;
  while (layout.progress() < 1 && runs < 50) {
    layout.run(properties);
    runs += 1;
  }
  assert.strictEqual(layout.progress(), 1, `it converges (${runs} runs)`);
  assert.ok(runs >= 1);
  assert.deepStrictEqual([...layout.packingResult.unpacked], []);
  assertPacked(layout.groupState, layout.bounds, 'group boxes');
  assert.strictEqual(layout.groupState.length, 3, 'one box per group');

  const after = positionsOf(properties, 6);
  // Rigid translation: within a group every node moved by the same delta.
  [[0, 1], [2, 3], [4, 5]].forEach(members => {
    const dx = after[members[0]].x - before[members[0]].x;
    const dy = after[members[0]].y - before[members[0]].y;
    members.forEach(node => {
      close(after[node].x - before[node].x, dx, `node ${node} moved with its group in x`);
      close(after[node].y - before[node].y, dy, `node ${node} moved with its group in y`);
    });
  });
  // And the groups actually separated: no two nodes from different groups are on top of each other.
  const separated = [0, 2, 4].every(a => [0, 2, 4].every(b => (a >= b
    ? true
    : Math.hypot(after[a].x - after[b].x, after[a].y - after[b].y) > 1e-6)));
  assert.ok(separated, 'the groups were pulled apart');
  // Each group box is centred on its members, which is what makes the translation meaningful.
  layout.groupState.forEach(box => {
    const centre = boxes.center(box);
    assert.ok(Number.isFinite(centre.x) && Number.isFinite(centre.y));
  });
}
{
  /*
   * THE MEMBERS END UP INSIDE THEIR OWN BOX -- which pins the DIRECTION of the offset, not just its
   * rigidity.
   *
   * The rigid-translation check above compares each member's delta against its group-mate's, so it is
   * blind to the sign: negate `dx` and every member of a group still moves together. `assertPacked`
   * is blind too, because it only looks at the group BOXES, which the solver placed and which are
   * legal whatever the nodes then do. The nodes could be translated the wrong way and land anywhere.
   *
   * The observable that does pin it is the correspondence: with no padding, a group's box IS the
   * bounding box of its members, so after any number of runs the box recomputed from the positions
   * must equal `groupState[g]` exactly. Both axes are checked, and the fixture is asymmetric in every
   * respect -- four groups of different sizes, node boxes of different widths and heights, none of them
   * square, starting positions not at the origin -- so no coordinate stands in for another.
   */
  const nodeSizes = [[6, 4], [8, 12], [3, 9], [14, 5], [7, 7], [5, 13], [9, 6]];
  const asymmetric = [[0, 0], [11, 3], [0, 0], [2, 17], [5, 5], [23, 9], [-4, 2]];
  const memberships = [[0, 1], [2, 3], [4, 5], [6]];
  const followProperties = {
    [LayoutProperty.position2d]:
      buildProperty(7, at => ({ x: asymmetric[at][0], y: asymmetric[at][1] })),
    [LayoutProperty.boundingBox]: buildProperty(7, at => ({
      tl: { x: -nodeSizes[at][0] / 2, y: -nodeSizes[at][1] / 2 },
      br: { x: nodeSizes[at][0] / 2, y: nodeSizes[at][1] / 2 },
    })),
    [LayoutProperty.group]: groupingOf(memberships),
  };
  const following = createRectPacking({});
  let followRuns = 0;
  while (following.progress() < 1 && followRuns < 100) {
    following.run(followProperties);
    followRuns += 1;
  }
  assert.strictEqual(following.progress(), 1, `it converges (${followRuns} runs)`);
  assert.ok(followRuns > 1, 'and it took a growth retry, so the offsets were applied more than once');
  memberships.forEach((members, group) => {
    let tlx = Infinity; let tly = Infinity; let brx = -Infinity; let bry = -Infinity;
    members.forEach(node => {
      const point = followProperties[LayoutProperty.position2d].get(node);
      tlx = Math.min(tlx, point.x - nodeSizes[node][0] / 2);
      tly = Math.min(tly, point.y - nodeSizes[node][1] / 2);
      brx = Math.max(brx, point.x + nodeSizes[node][0] / 2);
      bry = Math.max(bry, point.y + nodeSizes[node][1] / 2);
    });
    const box = following.groupState[group];
    close(tlx, box.tl.x, `group ${group}: members line up with their box on the left`, 1e-9);
    close(tly, box.tl.y, `group ${group}: and on the top`, 1e-9);
    close(brx, box.br.x, `group ${group}: and on the right`, 1e-9);
    close(bry, box.br.y, `group ${group}: and on the bottom`, 1e-9);
  });
}
{
  // REPEATED RUNS ARE INCREMENTAL, NOT CUMULATIVE. `offsetGroups` tracks each box's last centre, so
  // running again after convergence moves nothing -- if it re-applied the whole offset the graph would
  // drift a little further every frame.
  const coordinates = [[0, 0], [10, 0], [0, 0], [0, 10]];
  const properties = propertiesOf(coordinates, [5, 5, 5, 5], [[0, 1], [2, 3]]);
  const layout = createRectPacking({});
  let runs = 0;
  while (layout.progress() < 1 && runs < 50) {
    layout.run(properties);
    runs += 1;
  }
  const settled = positionsOf(properties, 4);
  layout.run(properties);
  layout.run(properties);
  assert.deepStrictEqual(positionsOf(properties, 4), settled, 'a converged layout is a fixed point');
}
{
  // THE 5% BOUNDS GROWTH after a failed attempt, and `progress` staying 0 until everything fits. The
  // estimate under-provides by design, so a first run on several equal groups typically fails -- which
  // is exactly the case this retry loop exists for.
  const coordinates = Array.from({ length: 12 }, (unused, at) => [at * 3, 0]);
  const properties = propertiesOf(coordinates, coordinates.map(() => 5),
    coordinates.map((unused, at) => [at]));
  const layout = createRectPacking({});
  layout.run(properties);
  const firstBounds = boxes.copy(layout.bounds);
  if (layout.packingResult.unpacked.length > 0) {
    assert.strictEqual(layout.progress(), 0, 'not done while anything is unpacked');
    layout.run(properties);
    close(boxes.width(layout.bounds) / boxes.width(firstBounds), 1.05, 'bounds grew 5% in width');
    close(boxes.height(layout.bounds) / boxes.height(firstBounds), 1.05, 'and 5% in height');
    // Growth is about the centre, so the area does not wander.
    close(boxes.center(layout.bounds).x, boxes.center(firstBounds).x, 'centred growth');
  }
  let runs = 0;
  while (layout.progress() < 1 && runs < 100) {
    layout.run(properties);
    runs += 1;
  }
  assert.strictEqual(layout.progress(), 1, 'the growth loop terminates');
  assertPacked(layout.groupState, layout.bounds, 'after growth');
}
{
  /*
   * THE 5% GROWTH, ASSERTED UNCONDITIONALLY AND ON BOTH AXES.
   *
   * The block above wraps its growth assertions in `if (unpacked.length > 0)` -- and on that fixture,
   * twelve equal radius-5 groups, the FIRST attempt already fits. The guard is false, so neither ratio
   * is ever checked and the whole retry path went unasserted: the 1.05 constant and the fact that
   * `boxes.scale` is called with the factor on BOTH axes were both free.
   *
   * These four groups are unequal in every extent and sized so `estimateDimensions` under-provides:
   * the first run is asserted to leave work undone, which is what makes the retry branch certain
   * rather than incidental. The default aspect ratio is 1.33, so the bounds are NOT square and the two
   * factors are separately observable -- scaling one axis alone leaves the other ratio at exactly 1,
   * which a square fixture could not distinguish from a correct call.
   */
  const sizes = [[13, 29], [41, 11], [23, 37], [7, 19]];
  const properties = {
    [LayoutProperty.position2d]: buildProperty(sizes.length, () => ({ x: 0, y: 0 })),
    [LayoutProperty.boundingBox]: buildProperty(sizes.length, at => ({
      tl: { x: -sizes[at][0] / 2, y: -sizes[at][1] / 2 },
      br: { x: sizes[at][0] / 2, y: sizes[at][1] / 2 },
    })),
    [LayoutProperty.group]: groupingOf(sizes.map((unused, at) => [at])),
  };
  const layout = createRectPacking({});
  layout.run(properties);
  assert.deepStrictEqual([...layout.packingResult.unpacked], [2, 3],
    'the first attempt genuinely fails, so the retry branch is reached');
  assert.strictEqual(layout.progress(), 0, 'and progress stays 0 while it does');
  const first = boxes.copy(layout.bounds);
  assert.ok(Math.abs(boxes.width(first) - boxes.height(first)) > 1,
    'the bounds are non-square, so the two scale factors are distinguishable');

  layout.run(properties);
  close(boxes.width(layout.bounds) / boxes.width(first), 1.05, 'width grew by exactly 1.05', 1e-12);
  close(boxes.height(layout.bounds) / boxes.height(first), 1.05, 'and height by exactly 1.05', 1e-12);
  // Growth is about the centre on both axes, so the area does not drift as it grows.
  close(boxes.center(layout.bounds).x, boxes.center(first).x, 'centred in x', 1e-9);
  close(boxes.center(layout.bounds).y, boxes.center(first).y, 'centred in y', 1e-9);
}
{
  // A PINNED GROUP IS PACKED AROUND BUT NEVER MOVED. `groupSpeed` below the epsilon marks it, and the
  // source uses the box's `filter` flag to skip it in `offsetGroups`.
  const coordinates = [[0, 0], [10, 0], [0, 0], [0, 10]];
  const properties = propertiesOf(coordinates, [5, 5, 5, 5], [[0, 1], [2, 3]], {
    [LayoutProperty.groupSpeed]: buildProperty(2, at => (at === 0 ? 0 : 1)),
  });
  const before = positionsOf(properties, 4);
  const layout = createRectPacking({});
  let runs = 0;
  while (layout.progress() < 1 && runs < 50) {
    layout.run(properties);
    runs += 1;
  }
  assert.strictEqual(layout.groupState[0].filter, true, 'group 0 is marked pinned');
  assert.strictEqual(layout.groupState[1].filter, false, 'group 1 is not');
  const after = positionsOf(properties, 4);
  assert.deepStrictEqual([after[0], after[1]], [before[0], before[1]], 'the pinned group did not move');
  // Without a `groupSpeed` property nothing is pinned -- the flag is `undefined` rather than false.
  const unpinned = createRectPacking({});
  const plain = propertiesOf(coordinates, [5, 5, 5, 5], [[0, 1], [2, 3]]);
  unpinned.run(plain);
  assert.strictEqual(unpinned.groupState[0].filter, undefined, 'no groupSpeed means no pinning');
  /*
   * THE PIN TEST IS STRICT. Speeds of 0 and 1 above sit far either side of the epsilon, so `<` and
   * `<=` are indistinguishable in them -- it takes a speed EXACTLY at `SMALL_EPSILON` to separate
   * the two, and at that value the group is NOT pinned.
   *
   * Worth pinning because the boundary is the difference between a group that a later phase may still
   * move and one it must not: relaxing it silently freezes groups that are barely-but-genuinely
   * moving, and no packing invariant can see the difference -- both layouts pack legally.
   */
  const atThreshold = createRectPacking({});
  atThreshold.run(propertiesOf(coordinates, [5, 5, 5, 5], [[0, 1], [2, 3]], {
    [LayoutProperty.groupSpeed]:
      buildProperty(2, at => (at === 0 ? SMALL_EPSILON : SMALL_EPSILON / 2)),
  }));
  assert.strictEqual(atThreshold.groupState[0].filter, false, 'a speed exactly at the epsilon is NOT pinned');
  assert.strictEqual(atThreshold.groupState[1].filter, true, 'one just below it is');
}
{
  // AN EXPLICIT `groupOrder` DECIDES PACKING ORDER, overriding the grouping's own iteration order. The
  // observable consequence is the order of `groupState`, which carries each box's group id.
  const coordinates = [[0, 0], [0, 0], [0, 0]];
  const properties = propertiesOf(coordinates, [5, 5, 5], [[0], [1], [2]]);
  const layout = createRectPacking({ groupOrder: [2, 0, 1] });
  layout.run(properties);
  assert.deepStrictEqual(layout.groupState.map(box => box.id), [2, 0, 1], 'the caller order is used');
  // And without it, the grouping's order.
  const natural = createRectPacking({});
  natural.run(propertiesOf(coordinates, [5, 5, 5], [[0], [1], [2]]));
  assert.deepStrictEqual(natural.groupState.map(box => box.id), [0, 1, 2]);
}
{
  // AN EXPLICIT `boundingBox` PROPERTY IS PREFERRED over one derived from the radius. Boxes here are
  // deliberately wider than tall, so a layout that fell back to the radius would produce square boxes.
  const coordinates = [[0, 0], [0, 0]];
  const properties = propertiesOf(coordinates, [5, 5], [[0], [1]], {
    [LayoutProperty.boundingBox]: buildProperty(2, () => ({
      tl: { x: -20, y: -2 }, br: { x: 20, y: 2 },
    })),
  });
  const layout = createRectPacking({});
  layout.run(properties);
  layout.groupState.forEach((box, at) => {
    close(boxes.width(box), 40, `group ${at} took its width from the bounding box`);
    close(boxes.height(box), 4, `group ${at} took its height from the bounding box`);
  });
  // Falling back to the radius gives a square of side 2r.
  const fallback = createRectPacking({});
  fallback.run(propertiesOf(coordinates, [5, 5], [[0], [1]]));
  fallback.groupState.forEach(box => {
    close(boxes.width(box), 10, 'a radius-derived box is 2r wide');
    close(boxes.height(box), 10, 'and 2r tall');
  });
}
{
  // PADDING GROWS THE BOXES AND SNAPS THEM TO A COMMON STEP -- the module-private
  // `smallestPaddedExtent`/`snapToMultiple`/`paddedExtent` trio, observed through their effect. Five
  // groups, so the power-of-two sizing threshold (more than three) is also crossed.
  const coordinates = Array.from({ length: 5 }, () => [0, 0]);
  const radii = [5, 7, 9, 11, 13];
  const groups = coordinates.map((unused, at) => [at]);
  const bare = createRectPacking({});
  bare.run(propertiesOf(coordinates, radii, groups));
  const padded = createRectPacking({ padding: { proportion: 0.5, min: 4, max: 20 } });
  padded.run(propertiesOf(coordinates, radii, groups));

  padded.groupState.forEach((box, at) => {
    assert.ok(boxes.width(box) > boxes.width(bare.groupState[at]),
      `group ${at} is wider once padded`);
    assert.ok(boxes.height(box) > boxes.height(bare.groupState[at]));
  });
  // Every padded extent is a multiple of a single step, which is the point of snapping -- otherwise the
  // packer is left with slivers it cannot use. The step is the smallest padded average extent.
  const extents = padded.groupState.flatMap(box => [boxes.width(box), boxes.height(box)]);
  const step = Math.min(...extents);
  extents.forEach(extent => {
    close(extent / step, Math.round(extent / step), `${extent} is a multiple of the step ${step}`, 1e-9);
  });
  // The solver's tolerance is derived from the padding, `0.01 * padding.min`.
  close(padded.solver.tolerance, 0.04, 'tolerance follows padding.min');
  close(bare.solver.tolerance, 0, 'and is zero when there is no padding');
}
{
  /*
   * `aspectRatio` REACHES THE BOUNDS AS GIVEN, not inverted. `initInternal` hands it to
   * `estimateDimensions`, which is width over height -- and nothing above reads the SHAPE of the
   * bounds a layout produced. The convergence and no-overlap assertions hold for any shape of the
   * same area, and `estimateDimensions` is only tested with an aspect ratio directly.
   *
   * Twenty small groups, so the largest-single-box floor is not the binding constraint (with a
   * handful of groups the floor wins and the ratio is not honoured at all -- which is why this needs
   * its own fixture rather than an assertion bolted onto one above). Ratios on both sides of 1, so an
   * inverted reading is caught whichever way it leans.
   */
  const sizes = Array.from({ length: 20 }, (unused, at) => [3 + (at % 5), 4 + (at % 3)]);
  const ratioOf = aspectRatio => {
    const properties = {
      [LayoutProperty.position2d]: buildProperty(sizes.length, () => ({ x: 0, y: 0 })),
      [LayoutProperty.boundingBox]: buildProperty(sizes.length, at => ({
        tl: { x: -sizes[at][0] / 2, y: -sizes[at][1] / 2 },
        br: { x: sizes[at][0] / 2, y: sizes[at][1] / 2 },
      })),
      [LayoutProperty.group]: groupingOf(sizes.map((unused, at) => [at])),
    };
    const layout = createRectPacking({ aspectRatio, padding: { proportion: 0, min: 0, max: 0 } });
    layout.run(properties);
    return boxes.width(layout.bounds) / boxes.height(layout.bounds);
  };
  close(ratioOf(4), 4, 'a wide request gives wide bounds', 1e-9);
  close(ratioOf(0.25), 0.25, 'and a tall request gives tall bounds', 1e-9);
  close(ratioOf(1.33), 1.33, 'the default ratio too', 1e-9);
}
/*
 * THE PADDING PIPELINE, PINNED NUMERICALLY.
 *
 * The block above asserts that padded boxes are all multiples of a common step. That property is
 * SCALE-FREE: it holds for any step, so every arithmetic error inside `smallestPaddedExtent`,
 * `snapToMultiple` and `paddedExtent` that merely changes the step passes it. It is also blind by
 * construction, because radius-derived group boxes are SQUARE -- width and height are the same number,
 * so `0.5 * (width + height)` is indistinguishable from `width`, from `height`, and from either one
 * alone.
 *
 * The fixtures below therefore use EXPLICIT bounding boxes that are non-square, all of different
 * sizes, with no two extents equal, and they pin the resulting extents exactly. Each one is chosen so
 * that a different link in the chain decides the answer.
 */
/** One group per node, each node its own `[width, height]` bounding box centred on the origin. */
const packBoxes = (sizes, padding) => {
  const properties = {
    [LayoutProperty.position2d]: buildProperty(sizes.length, () => ({ x: 0, y: 0 })),
    [LayoutProperty.boundingBox]: buildProperty(sizes.length, at => ({
      tl: { x: -sizes[at][0] / 2, y: -sizes[at][1] / 2 },
      br: { x: sizes[at][0] / 2, y: sizes[at][1] / 2 },
    })),
    [LayoutProperty.group]: groupingOf(sizes.map((unused, at) => [at])),
  };
  const layout = createRectPacking({ padding });
  layout.run(properties);
  return layout;
};
{
  /*
   * THE STEP COMES FROM THE SMALLEST PADDED AVERAGE EXTENT, and the average is a HALF-SUM.
   *
   * Three groups, so power-of-two sizing is off (the threshold is more than three) and the only things
   * deciding these numbers are `smallestPaddedExtent` and `snapToMultiple`.
   *
   *   averages   0.5*(40+10) = 25, 0.5*(24+60) = 42, 0.5*(14+22) = 18
   *   padding    proportion 0.02 of each average is 0.5, 0.84, 0.36 -- all below `min`, so `clamp`
   *              lifts every one to 1 and each padded average is its average plus 2
   *   step       min(2*max = 80, 27, 44, 20) = 20, i.e. the SMALLEST box's padded average wins
   *
   * Then each of the six extents is padded by 2 and snapped UP to a multiple of 20 via the `floor`
   * argument, which is `Math.ceil`-ed -- so 24 becomes 40 rather than the nearer 20. That asymmetry
   * between the two arms of the `Math.max` is the whole content of `snapToMultiple` and nothing weaker
   * than the exact extents reads it.
   */
  const layout = packBoxes([[40, 10], [24, 60], [14, 22]], { proportion: 0.02, min: 1, max: 40 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[60, 20], [40, 80], [20, 40]],
    'each extent padded by 2 and snapped up to a multiple of the 20 step',
  );
  close(layout.solver.tolerance, 0.01, 'and the tolerance is a hundredth of padding.min');
}
{
  /*
   * THE SEED OF THE `reduce` IS `2 * padding.max`, AND IT CAN WIN. Same three boxes, but a `max` of 11
   * makes the seed 22, which is below every box's padded average (37.5, 63, 27) -- so the step is the
   * seed rather than any box. Without the factor of two the step would be 11 and every extent would
   * snap to a different multiple.
   *
   * Here the proportional padding is what binds rather than `min`: 0.25 of each average is 6.25, 10.5
   * and 4.5, all inside [3, 11], so `clamp` passes them through. That makes this fixture the one that
   * reads `padding.proportion` at full strength, and the extents below are not multiples of the
   * unpadded sizes.
   */
  const layout = packBoxes([[40, 10], [24, 60], [14, 22]], { proportion: 0.25, min: 3, max: 11 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[66, 22], [44, 88], [22, 44]],
    'snapped to the 2 * padding.max step of 22',
  );
}
{
  /*
   * A STEP OF EXACTLY `SMALL_EPSILON` IS TREATED AS NO STEP AT ALL. `snapToMultiple` guards with
   * `step <= SMALL_EPSILON`, and the boundary is only observable when the step lands exactly on it --
   * which takes `2 * padding.max === SMALL_EPSILON` and every box average above it, so the seed wins.
   *
   * Relaxing that guard to a strict `<` sends these extents through the rounding arithmetic. TWO of the
   * four extents here are chosen because they do NOT survive that round trip: an INTEGER extent divided
   * by 1e-6, ceiled and multiplied back is exactly itself, so an all-integer fixture cannot tell the
   * two guards apart at all. `0.1` comes back as 0.10000099999999999 and `1.2345678` as
   * 1.2345679999999999. The other two are integers, kept so the fixture also shows the ordinary case.
   *
   * The differences are at the seventh decimal place, so no tolerance-based assertion would see them:
   * the extents are pinned as strictly equal.
   *
   * FIVE groups, not three, so power-of-two sizing is ALSO in play -- `paddedExtent` guards it with
   * `step > SMALL_EPSILON`, the same boundary from the other side. Relaxing THAT to `>=` turns the
   * binary sizing on at a step of 1e-6, where `extent / step` is in the tens of millions and rounding it
   * up to a power of two blows every extent out to its 1.33 cap. So one fixture pins both guards, and it
   * has to have more than three groups to pin the second one.
   */
  const layout = packBoxes([[0.1, 40], [24, 1.2345678], [14, 22], [7, 31], [55, 3]],
    { proportion: 0, min: 0, max: SMALL_EPSILON / 2 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[0.1, 40], [24, 1.2345678], [14, 22], [7, 31], [55, 3]],
    'a step at the epsilon is no step: the sizes come through untouched, bit for bit',
  );
}
{
  /*
   * THE VALUE ARM OF `snapToMultiple` ROUNDS TO NEAREST WHILE THE FLOOR ARM ROUNDS UP. The two arms use
   * DIFFERENT roundings, and every fixture above happens to land where nearest and up agree -- so
   * `Math.round(value / step)` could be `Math.ceil` and nothing would notice.
   *
   * These three boxes are chosen so two of the six extents have a padded value just past a step
   * boundary, where nearest rounds back DOWN and up would not:
   *
   *   step        seed 2*max = 20; every box's padded average (25, 27.5, 47.5) is larger, so 20 it is
   *   extent 15   padded to 25 -- 1.25 steps, so nearest gives 20 while up would give 40
   *   extent 42   padded to 62 -- 3.1 steps, so nearest gives 60 while up would give 80
   *   extent 27   padded to 45 -- 2.25 steps, so nearest gives 40 while up would give 60
   *
   * The `floor` arm keeps those from collapsing below the padded minimum, which is why the result is
   * still never smaller than the unpadded extent.
   */
  const layout = packBoxes([[15, 42], [33, 9], [6, 27]], { proportion: 1 / 3, min: 1, max: 10 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[20, 60], [60, 20], [20, 40]],
    'the padded value is snapped to the NEAREST multiple, not up to the next one',
  );
}
{
  /*
   * THE FLOOR ARM PADS BOTH SIDES: `Math.max(extent + 2 * padding.min, target)`, not one `min`.
   *
   * That factor of two is invisible in every fixture above, and not because the numbers are small --
   * because the floor is only ever read through `Math.ceil(floor / step) * step`, so halving it
   * changes nothing unless it drops the floor into a LOWER step bucket. With a step of 20 and a
   * `min` of 1 that needs an extent within 1 of a step multiple, and every extent above sits well
   * inside its bucket.
   *
   * Extent 19 is chosen to sit exactly there: `19 + 2*1 = 21` ceils to the SECOND bucket, 40, while
   * `19 + 1 = 20` ceils to the first, 20. The value arm gives 20 either way (21/20 rounds to 1), so
   * the floor arm is the whole verdict and the two readings differ by a full step.
   *
   * Three groups, so binary sizing is off; `proportion` 0 with `min` 1 so the proportional padding
   * clamps up to 1 and the padded value is `extent + 2`. Box averages are 30, 30 and 48, all above
   * the `2 * max` seed of 20, so the step is the seed -- pinned by the other extents, which land in
   * buckets a wrong step would move.
   */
  const layout = packBoxes([[19, 41], [37, 23], [45, 51]], { proportion: 0, min: 1, max: 10 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[40, 60], [40, 40], [60, 60]],
    'the floor is extent + 2 * padding.min, so 19 clears the first step bucket',
  );
}
{
  /*
   * POWER-OF-TWO SIZING, AND ITS 1.33 CAP. Five groups crosses the `> 3` threshold, so `paddedExtent`
   * rounds each extent up to a power-of-two multiple of the step before snapping. Padding is set to
   * nothing but a large `max`, so the seed is 2000 and the step is the smallest box average,
   * 0.5*(10+30) = 20 -- leaving the binary sizing as the only thing that moves these numbers.
   *
   *   extent 45   45/20 = 2.25 steps, rounded up to 4 steps = 80, but capped at 1.33*45 = 59.85,
   *               which snaps up to 60. Without the cap it would be 80.
   *   extent 100  5 steps, rounded up to 8 steps = 160, capped at 133, which snaps up to 140.
   *   extent 200  exactly 10 steps, rounded up to 16 = 320, capped at 266, which snaps to 280.
   *
   * So the cap binds three times, and each time the snapped result differs from the uncapped one. The
   * multiple-of-the-step property cannot see any of this: 60, 80, 140 and 160 are all multiples of 20.
   */
  const layout = packBoxes([[10, 30], [45, 61], [24, 90], [100, 33], [12, 200]],
    { proportion: 0, min: 0, max: 1000 });
  assert.deepStrictEqual(
    layout.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[20, 40], [60, 80], [40, 120], [140, 40], [20, 280]],
    'power-of-two multiples of the step, capped at 1.33x and snapped',
  );
  // FOUR groups is above the threshold too, and THREE is not -- the comparison is `>`, not `>=`. Same
  // first three boxes either way, so the extents are directly comparable.
  const three = packBoxes([[10, 30], [45, 61], [24, 90]], { proportion: 0, min: 0, max: 1000 });
  assert.deepStrictEqual(
    three.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[20, 40], [60, 80], [40, 100]],
    'three groups get no power-of-two sizing: 90 snaps to 100, not 120',
  );
  /*
   * FOUR groups, which the comment above claims is above the threshold but never checked -- the two
   * fixtures are 5 and 3, and every count in between was free. So a threshold of 4 rather than 3
   * survived: `5 > 4` and `3 > 4` give the same answers as `5 > 3` and `3 > 3`.
   *
   * Same first four boxes as the five-group fixture, so the extents are directly comparable to it:
   * with binary sizing on, 90 goes to 120 and 100 to 140. With it off they would be 100 and 100.
   */
  const four = packBoxes([[10, 30], [45, 61], [24, 90], [100, 33]], { proportion: 0, min: 0, max: 1000 });
  assert.deepStrictEqual(
    four.groupState.map(box => [boxes.width(box), boxes.height(box)]),
    [[20, 40], [60, 80], [40, 120], [140, 40]],
    'four groups DO get power-of-two sizing: the threshold is 3, not 4',
  );
}
{
  // NO GROUPS AT ALL. Nothing to pack, so the layout reports done on its first run and the bounds are
  // the degenerate zero box from `estimateDimensions([])`.
  const properties = propertiesOf([], [], []);
  const layout = createRectPacking({});
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1, 'an empty pack is a complete pack');
  assert.deepStrictEqual(layout.groupState, []);
  assert.deepStrictEqual(layout.bounds, { tl: { x: 0, y: 0 }, br: { x: 0, y: 0 } });
}
{
  // ONE GROUP fits its own estimate, since the estimate is floored at the largest single box -- so a
  // single group always converges on the first run, and it lands at the bounds' top-left.
  const properties = propertiesOf([[3, 4], [3, 14]], [5, 5], [[0, 1]]);
  const layout = createRectPacking({});
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1, 'one group always fits');
  assert.strictEqual(layout.groupState.length, 1);
  assertPacked(layout.groupState, layout.bounds, 'a single group');
  // Its members kept their relative offset, which for one group is the whole of what packing can do.
  const after = positionsOf(properties, 2);
  close(after[1].y - after[0].y, 10, 'the internal arrangement is preserved');
  close(after[1].x - after[0].x, 0);
}
{
  /*
   * ZERO-SIZE GROUPS: radius 0 nodes, so every group box is a degenerate point and the estimated bounds
   * are the 0x0 box.
   *
   * ONE such group is fine, and is asserted below. TWO OR MORE HANG, for the reason pinned against
   * `Solver.solve` above: `addRectangle` cannot advance `x` when every column has zero width, so the
   * second rectangle spins. So `createRectPacking({}).run(...)` on two zero-size groups does not
   * return, and it is reachable from this layout rather than only from `solve`'s default-bounds path --
   * `estimateDimensions` produces the degenerate bounds from the degenerate boxes.
   *
   * Unreachable in practice: group boxes come from node bounding boxes, and `legacyRadius` does not
   * return 0. Recorded here in prose rather than as a test that would hang the suite. src/ left as found.
   */
  const properties = propertiesOf([[0, 0], [4, 0]], [0, 0], [[0, 1]]);
  const layout = createRectPacking({});
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1, 'a single zero-height group still packs');
  close(boxes.height(layout.groupState[0]), 0, 'the box is a horizontal segment');
  close(boxes.width(layout.groupState[0]), 4);
  assert.deepStrictEqual(positionsOf(properties, 2), [{ x: 0, y: 0 }, { x: 4, y: 0 }],
    'and nothing moved, there being nothing to separate');
}
{
  // DETERMINISM at the layout level: the same graph packs to the same positions.
  const build = () => {
    const coordinates = [[0, 0], [10, 0], [0, 0], [0, 10], [5, 5], [15, 5], [-4, 2]];
    const properties = propertiesOf(coordinates, [5, 5, 5, 5, 5, 5, 5], [[0, 1], [2, 3], [4, 5], [6]]);
    const layout = createRectPacking({ aspectRatio: 1.33 });
    let runs = 0;
    while (layout.progress() < 1 && runs < 100) {
      layout.run(properties);
      runs += 1;
    }
    return { positions: positionsOf(properties, 7), corners: corners(layout.groupState), runs };
  };
  const first = build();
  const second = build();
  assert.deepStrictEqual(first.positions, second.positions, 'the same positions');
  assert.deepStrictEqual(first.corners, second.corners, 'from the same group boxes');
  assert.strictEqual(first.runs, second.runs, 'in the same number of runs');
}

// --- rectPacking: the pin layout ------------------------------------------------------------------
{
  // PINNING A NODE INDEX. `initialize` SNAPSHOTS that node's position, so a later phase moving the node
  // does not change where the graph is pinned to -- the graph is translated back so the node returns to
  // where it was when the pin was taken. That snapshot is the whole reason the class exists, and it is
  // only observable if something moves the node in between.
  const properties = propertiesOf([[10, 20], [30, 40], [0, 0]], [5, 5, 5], [[0, 1, 2]]);
  const layout = createPin({ pinTo: 1 });
  layout.initialize(properties);
  assert.deepStrictEqual(layout.pinPoint, { x: 30, y: 40 }, 'the snapshot');
  assert.strictEqual(layout.progress(), 0);

  // Simulate a packing phase shifting everything by (100, -50).
  for (let node = 0; node < 3; node++) {
    const point = properties[LayoutProperty.position2d].get(node);
    point.x += 100;
    point.y -= 50;
  }
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1, 'one run finishes it');
  const after = positionsOf(properties, 3);
  assert.deepStrictEqual(after[1], { x: 30, y: 40 }, 'the pinned node is back on its snapshot');
  // The whole graph moved with it, rigidly.
  assert.deepStrictEqual(after[0], { x: 10, y: 20 });
  assert.deepStrictEqual(after[2], { x: 0, y: 0 });
}
{
  // A `{x, y}` PIN USES THE BOUNDING-CIRCLE CENTRE, not a node. Two unit-radius nodes symmetric about
  // the origin, so the centre is the origin and the translation is the target itself.
  const properties = propertiesOf([[-10, 0], [10, 0]], [1, 1], [[0, 1]]);
  const layout = createPin({ pinTo: { x: 100, y: 7 } });
  layout.initialize(properties);
  assert.deepStrictEqual(layout.pinPoint, { x: 100, y: 7 }, 'the point is taken as given');
  layout.run(properties);
  const after = positionsOf(properties, 2);
  close(after[0].x, 90, 'translated by the offset from the circle centre');
  close(after[1].x, 110);
  close(after[0].y, 7);
  // The RADII are part of the centre, so an asymmetric pair of radii moves it -- which is the
  // difference between `boundsOfCircles` and a centroid of points.
  const lopsided = propertiesOf([[-10, 0], [10, 0]], [1, 21], [[0, 1]]);
  const second = createPin({ pinTo: { x: 0, y: 0 } });
  second.initialize(lopsided);
  second.run(lopsided);
  const moved = positionsOf(lopsided, 2);
  assert.ok(moved[0].x < -10, `the big node's circle pushed the centre right (${moved[0].x})`);
}
{
  // NO `pinTo` MEANS NO PIN. `initialize` returns early, `pinPoint` stays null, and `run` only marks
  // itself done -- so a layout with no pin configured is a cheap no-op rather than a translation to
  // the origin.
  const properties = propertiesOf([[10, 20], [30, 40]], [5, 5], [[0, 1]]);
  const layout = createPin();
  layout.initialize(properties);
  assert.strictEqual(layout.pinPoint, null);
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1);
  assert.deepStrictEqual(positionsOf(properties, 2), [{ x: 10, y: 20 }, { x: 30, y: 40 }],
    'nothing moved');
  // `run` without `initialize` is also safe, for the same reason.
  const uninitialised = createPin({ pinTo: 0 });
  uninitialised.run(properties);
  assert.deepStrictEqual(positionsOf(properties, 2), [{ x: 10, y: 20 }, { x: 30, y: 40 }]);
}
{
  // A NODE INDEX THAT IS NOT IN THE GRAPH leaves the pin unset rather than throwing -- `positions.has`
  // guards it, so a stale id from a previous graph is simply ignored.
  const properties = propertiesOf([[1, 2]], [5], [[0]]);
  const layout = createPin({ pinTo: 99 });
  layout.initialize(properties);
  assert.strictEqual(layout.pinPoint, null, 'an absent node does not pin');
  layout.run(properties);
  assert.deepStrictEqual(positionsOf(properties, 1), [{ x: 1, y: 2 }]);
}
{
  // A NEGLIGIBLE OFFSET IS SKIPPED ENTIRELY, so a graph already on its pin is not jittered by floating
  // point. The threshold is `SMALL_EPSILON` on each axis independently.
  const properties = propertiesOf([[0, 0], [10, 0]], [1, 1], [[0, 1]]);
  const layout = createPin({ pinTo: { x: 5 + SMALL_EPSILON / 2, y: 0 } });
  layout.initialize(properties);
  layout.run(properties);
  assert.deepStrictEqual(positionsOf(properties, 2), [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    'a sub-epsilon offset is not applied');
  // Just above the threshold it is applied.
  const bigger = propertiesOf([[0, 0], [10, 0]], [1, 1], [[0, 1]]);
  const second = createPin({ pinTo: { x: 5 + 0.001, y: 0 } });
  second.initialize(bigger);
  second.run(bigger);
  close(positionsOf(bigger, 2)[0].x, 0.001, 'a supra-epsilon offset is');
  /*
   * THE THRESHOLD IS INCLUSIVE: an offset of EXACTLY `SMALL_EPSILON` is skipped, not applied. The two
   * fixtures above straddle the boundary at half the epsilon and at a thousand times it, so `<=` and
   * `<` behave identically in both -- it takes an offset landing exactly on the epsilon to separate
   * them.
   *
   * Pinning a NODE INDEX rather than a point is what makes the offset exact: the reference is that
   * node's live position, so moving it by exactly `-SMALL_EPSILON` makes `dx` exactly `SMALL_EPSILON`
   * in binary floating point. Going through the bounding-circle branch instead would put a radius
   * solve between the fixture and the comparison and blur the boundary.
   */
  const exact = propertiesOf([[0, 0], [7, 3]], [1, 1], [[0, 1]]);
  const atThreshold = createPin({ pinTo: 0 });
  atThreshold.initialize(exact);
  assert.deepStrictEqual(atThreshold.pinPoint, { x: 0, y: 0 }, 'the snapshot');
  exact[LayoutProperty.position2d].get(0).x = -SMALL_EPSILON;
  atThreshold.run(exact);
  assert.deepStrictEqual(positionsOf(exact, 2), [{ x: -SMALL_EPSILON, y: 0 }, { x: 7, y: 3 }],
    'an offset of exactly the epsilon is not applied, on either node');
  // JUST PAST the epsilon it IS applied, which brackets the threshold from above. 1.5 epsilons, so a
  // threshold loosened by any factor at all lets this one through as negligible.
  const justPast = propertiesOf([[0, 0], [7, 3]], [1, 1], [[0, 1]]);
  const above = createPin({ pinTo: 0 });
  above.initialize(justPast);
  justPast[LayoutProperty.position2d].get(0).x = -1.5 * SMALL_EPSILON;
  above.run(justPast);
  close(positionsOf(justPast, 2)[1].x, 7 + 1.5 * SMALL_EPSILON,
    'an offset of one and a half epsilons is applied', 1e-15);
  /*
   * AND THE TWO AXES ARE CONJOINED: a negligible dx does NOT excuse a large dy. Every fixture above
   * moves along x with dy at zero, so the `&&` could be dropped to its first operand and nothing would
   * notice -- a pure-y pin would then be silently ignored.
   */
  const yOnly = propertiesOf([[0, 0], [7, 3]], [1, 1], [[0, 1]]);
  const vertical = createPin({ pinTo: 0 });
  vertical.initialize(yOnly);
  yOnly[LayoutProperty.position2d].get(0).y = -0.5;
  vertical.run(yOnly);
  assert.deepStrictEqual(positionsOf(yOnly, 2), [{ x: 0, y: 0 }, { x: 7, y: 3.5 }],
    'a zero dx with a real dy still translates the graph');
}
{
  // `PinLayout` is what `createPin` builds, and `progress` latches on the first run.
  const layout = new PinLayout({ pinTo: { x: 0, y: 0 } });
  assert.strictEqual(layout.done, false);
  assert.strictEqual(layout.progress(), 0);
  const properties = propertiesOf([[1, 1]], [1], [[0]]);
  layout.initialize(properties);
  layout.run(properties);
  assert.strictEqual(layout.done, true);
  assert.strictEqual(layout.progress(), 1);
  layout.run(properties);
  assert.strictEqual(layout.progress(), 1, 'and stays finished');
}

// --- pack: the strategy dispatcher ----------------------------------------------------------------
{
  assert.deepStrictEqual(PACKING_STRATEGIES, ['rectangle', 'circle', 'adaptive', 'none']);
  assert.deepStrictEqual(PACK_DEFAULTS, { packing: undefined, packingOptions: {} });
  assert.deepStrictEqual(ADAPTIVE_PACKING_OVERRIDES, {
    adaptive: true,
    initialize: 2,
    iterations: { min: 2, max: 60 },
    speed: 0.5,
  });
  // The adaptive schedule is SHORTER than a build from scratch, since it refines an existing layout.
  assert.ok(ADAPTIVE_PACKING_OVERRIDES.iterations.max < 100);
  assert.ok(ADAPTIVE_PACKING_OVERRIDES.speed < 1, 'and slower per step');
}
{
  // EACH NAME DISPATCHES TO ITS OWN STRATEGY.
  assert.ok(createPackingStrategy({ packing: 'rectangle', packingOptions: {} }) instanceof RectPacking);
  assert.ok(createPackingStrategy({ packing: 'circle', packingOptions: {} }) instanceof GroupPacking);
  assert.ok(createPackingStrategy({ packing: 'adaptive', packingOptions: {} }) instanceof GroupPacking);
  assert.strictEqual(createPackingStrategy({ packing: 'none', packingOptions: {} }), noopLayout,
    "'none' is the shared no-op, not a fresh object");
}
{
  // AN UNRECOGNISED NAME FALLS BACK, and if the fallback is also unrecognised the result is
  // `undefined` -- which `createPack` would then hand to `PhasedLayout` as a phase. Pinned as found;
  // every caller in the bundle passes a valid fallback.
  assert.ok(createPackingStrategy({ packing: 'nonsense', packingOptions: {} }, 'rectangle')
    instanceof RectPacking, 'the fallback is used');
  assert.ok(createPackingStrategy({ packingOptions: {} }, 'circle') instanceof GroupPacking,
    'an unset packing also falls back');
  assert.strictEqual(createPackingStrategy({ packing: 'nonsense', packingOptions: {} }, 'also nonsense'),
    undefined, 'with no usable fallback there is no strategy');
  assert.strictEqual(createPackingStrategy({ packingOptions: {} }), undefined);
}
{
  // THE ADAPTIVE BRANCH MUTATES `packingOptions` IN PLACE, because `mergeAll` mutates its target and
  // the target here is the caller's object. The source calls this out; it means reusing one options
  // object across calls leaks the adaptive settings into a later non-adaptive pack.
  const shared = { speed: 3 };
  createPackingStrategy({ packing: 'adaptive', packingOptions: shared });
  assert.strictEqual(shared.adaptive, true, 'the caller object gained the overrides');
  assert.deepStrictEqual(shared.iterations, { min: 2, max: 60 });
  assert.strictEqual(shared.speed, 3, 'though the caller value wins where they collide');
  // The non-adaptive branches leave the options alone.
  const untouched = { speed: 3 };
  createPackingStrategy({ packing: 'circle', packingOptions: untouched });
  assert.deepStrictEqual(untouched, { speed: 3 }, 'circle does not rewrite its options');
}
{
  // `createPack` IS TWO PHASES, numbered 0 and 1: the chosen packing, then the pin.
  const layout = createPack({ packing: 'rectangle' });
  assert.ok(layout instanceof PhasedLayout);
  assert.strictEqual(layout.layouts.length, 2);
  assert.ok(layout.layouts[0][0] instanceof RectPacking);
  assert.strictEqual(layout.layouts[0][1], 0, 'phases are numbers, not names');
  assert.ok(layout.layouts[1][0] instanceof PinLayout);
  assert.strictEqual(layout.layouts[1][1], 1);
  assert.strictEqual(layout.phase(), 0, 'it starts on the packing phase');
  assert.strictEqual(layout.progress(), 0);
  assert.deepStrictEqual(layout.getPhase(1), [layout.layouts[1][0]], 'addressable by phase number');
}
{
  // THE DEFAULT FALLBACK IS 'circle', and the pin phase is built from the same merged settings -- so
  // `pinTo` given to `createPack` reaches the pin.
  assert.ok(createPack().layouts[0][0] instanceof GroupPacking, "no packing name means 'circle'");
  assert.ok(createPack({}, 'rectangle').layouts[0][0] instanceof RectPacking,
    'and the fallback is honoured');
  const pinned = createPack({ packing: 'none', pinTo: { x: 3, y: 4 } });
  assert.deepStrictEqual(pinned.layouts[1][0].opts.pinTo, { x: 3, y: 4 }, 'the pin sees the options');
  assert.strictEqual(pinned.layouts[0][0], noopLayout);
}
{
  // BOTH PHASES ARE BUILT FROM THE *MERGED* SETTINGS, NOT THE CALLER'S RAW OPTIONS, and the merge is
  // `mergeAll({}, opts, PACK_DEFAULTS)` -- a fresh target, the caller's options first, the defaults
  // filling what is left. All three of those details are separately observable on the pin, which
  // stores the settings object it was handed verbatim, so this is where they get pinned.
  //
  // `pinTo` uses distinct, opposite-signed axes: an x/y mix-up in the pin phase would be invisible
  // against a square point.
  const options = { packing: 'none', pinTo: { x: 3, y: -7 } };
  const built = createPack(options);
  const settings = built.layouts[1][0].opts;

  // KEY ORDER, not just key presence. The caller's keys are copied first and the defaults land after,
  // so `packingOptions` is LAST. Merging the defaults in first would produce the same values in a
  // different order, and a bucketed "has the right keys" check could not see the difference.
  assert.deepStrictEqual(Object.keys(settings), ['packing', 'pinTo', 'packingOptions'],
    'caller keys first, defaults appended');
  assert.deepStrictEqual(settings,
    { packing: 'none', pinTo: { x: 3, y: -7 }, packingOptions: {} },
    'and the defaulted packingOptions is present, so the strategy never sees undefined');

  // A FRESH TARGET: the caller's object is neither reused as the settings nor written through.
  assert.notStrictEqual(settings, options, 'the settings are a copy');
  assert.deepStrictEqual(Object.keys(options), ['packing', 'pinTo'],
    "createPack does not graft defaults onto the caller's object");
  assert.deepStrictEqual(options, { packing: 'none', pinTo: { x: 3, y: -7 } });
  assert.notStrictEqual(settings.pinTo, options.pinTo, 'nested options are cloned too');
}
{
  // WHY THE DEFAULTED `packingOptions: {}` MATTERS, and it is not cosmetic. The adaptive branch is
  // `mergeAll(opts.packingOptions, ADAPTIVE_PACKING_OVERRIDES)`, and `mergeAll` returns a non-plain
  // target untouched -- so with `packingOptions` left undefined the overrides are silently DISCARDED
  // and the "adaptive" pack comes back as a plain circle pack. Building the strategy from the merged
  // settings is what stops that.
  const adaptive = createPack({ packing: 'adaptive' }).layouts[0][0];
  assert.ok(adaptive instanceof GroupPacking);
  assert.strictEqual(adaptive.opts.adaptive, true, 'the overrides actually arrived');
  assert.strictEqual(adaptive.opts.initialize, 2);
  assert.strictEqual(adaptive.opts.speed, 0.5);
  assert.deepStrictEqual(adaptive.opts.iterations, { min: 2, max: 60 },
    'and the shorter schedule with it');
  // Contrast: hand the raw shape straight to the strategy and the overrides vanish. This is the
  // difference the assertions above are guarding, stated explicitly.
  const dropped = createPackingStrategy({ packing: 'adaptive' });
  assert.strictEqual(dropped.opts.adaptive, false,
    'no packingOptions object means nothing to merge into');
  assert.deepStrictEqual(dropped.opts.iterations, { min: 10, max: 60 });
}
{
  // `createPack` DRIVEN END TO END on a real graph: the rectangle strategy packs, then the pin lands
  // the result on a fixed point, and `progress` reaches 1 across both phases.
  const properties = propertiesOf([[0, 0], [10, 0], [0, 0], [0, 10]], [5, 5, 5, 5], [[0, 1], [2, 3]]);
  const layout = createPack({ packing: 'rectangle', pinTo: { x: 0, y: 0 } });
  layout.initialize(properties);
  let runs = 0;
  while (layout.progress() < 1 && runs < 200) {
    layout.run(properties);
    runs += 1;
  }
  assert.strictEqual(layout.progress(), 1, `both phases finished (${runs} runs)`);
  assert.strictEqual(layout.phase(), null, 'and there is no current phase');
  // The pin ran last, so the bounding-circle centre is on the origin.
  const after = positionsOf(properties, 4);
  const radii = [5, 5, 5, 5];
  const left = Math.min(...after.map((point, at) => point.x - radii[at]));
  const right = Math.max(...after.map((point, at) => point.x + radii[at]));
  const top = Math.min(...after.map((point, at) => point.y - radii[at]));
  const bottom = Math.max(...after.map((point, at) => point.y + radii[at]));
  close(left + right, 0, 'centred horizontally on the pin', 1e-6);
  close(top + bottom, 0, 'and vertically', 1e-6);
  // The packing phase's own state is reachable, and it reports itself done.
  const [packing] = layout.getPhase(0);
  assert.strictEqual(packing.progress(), 1);
  assertPacked(packing.groupState, packing.bounds, 'through the dispatcher');
  // `state()` collects per-phase state keyed by phase number.
  const state = layout.state(properties);
  assert.ok(state instanceof Map);
}
{
  // The namespace matches the bundle's `pc`.
  assert.strictEqual(Object.getPrototypeOf(pack), null);
  assert.deepStrictEqual(Object.keys(pack), ['create']);
  assert.strictEqual(pack.create, createPack);
}

// --- arrange: the shape x position dispatcher -----------------------------------------------------

/** Recording doubles for the two event buses the dispatcher fires on. */
const buses = () => {
  const modern = [];
  const legacy = [];
  return {
    modern,
    legacy,
    events: { fire: (name, payload) => modern.push([name, payload]) },
    legacyEvents: { trigger: (...args) => legacy.push(args) },
  };
};

/**
 * A sizes provider that records how `legacyRadius` was asked.
 *
 * `box`, `circle` and `bodyRadius` are only needed by the `tidy` path, which goes through
 * `buildLayoutProperties` -- the other positions use `legacyRadius` alone. Uniform sizes throughout,
 * since none of the assertions below turn on a per-node size.
 */
const sizesOf = (radius = 10) => {
  const asked = [];
  return {
    asked,
    legacyRadius: (id, withLabels) => {
      asked.push([id, withLabels]);
      return radius;
    },
    box: () => ({ x1: -radius, y1: -radius, x2: radius, y2: radius }),
    circle: () => ({ x: 0, y: 0, r: radius }),
    bodyRadius: () => radius,
  };
};

/**
 * A sizes provider with a DISTINCT radius per id.
 *
 * `sizesOf` above is uniform, which makes the mean, the sum and the first radius all the same number
 * -- so it cannot tell which of them `arrange` hands to a placer. Every assertion that turns on the
 * *mean* radius uses this instead.
 */
const sizesPerId = (radii) => {
  const asked = [];
  return {
    asked,
    legacyRadius: (id, withLabels) => {
      asked.push([id, withLabels]);
      return radii[id];
    },
    box: id => ({ x1: -radii[id], y1: -radii[id], x2: radii[id], y2: radii[id] }),
    circle: id => ({ x: 0, y: 0, r: radii[id] }),
    bodyRadius: id => radii[id],
  };
};

/**
 * Records BOTH event buses into one ordered list.
 *
 * `buses()` above keeps a separate array per bus, so the relative order of the legacy `trigger` and
 * the modern `fire` is discarded -- and `arrange` fires one of each, legacy first, as its very first
 * action. Two arrays cannot see that swap; one interleaved log can.
 */
const interleavedBuses = () => {
  const log = [];
  return {
    log,
    events: { fire: (name, payload) => log.push(['modern', name, payload]) },
    legacyEvents: { trigger: (...args) => log.push(['legacy', ...args]) },
  };
};

/** A graph of positioned nodes, `{id: [x, y]}`. */
const graphOf = (spec, edges = []) => ({
  vertices: Object.fromEntries(Object.entries(spec).map(([id, [x, y]]) => [id, { id, x, y }])),
  edges,
});

/** Runs an arrange and returns everything observable about it. */
const runArrange = (shape, ids, spec, options = {}, radius = 10, edges = []) => {
  const { modern, legacy, events, legacyEvents } = buses();
  const sizes = sizesOf(radius);
  const completions = [];
  arrange(shape, events, legacyEvents, ids, graphOf(spec, edges), options, sizes,
    (result, context) => completions.push([result, context]));
  return { modern, legacy, sizes, completions };
};

{
  // THE COMPLETION CONTRACT, and the events around it. `prechange` fires on both buses before any work,
  // `progress` fires on both when it finishes, and the callback receives `{vertices, updatedEdges}` plus
  // the settings object as its context.
  const { modern, legacy, completions } = runArrange(
    'grid', ['a', 'b', 'c', 'd'], { a: [0, 0], b: [1, 0], c: [0, 1], d: [1, 1] },
  );
  assert.strictEqual(completions.length, 1, 'completed exactly once');
  assert.deepStrictEqual(modern.map(entry => entry[0]), ['prechange', 'progress'], 'in that order');
  assert.deepStrictEqual(modern[0][1], { type: 'arrange' });
  assert.deepStrictEqual(modern[1][1], { task: 'layout', progress: 1 });
  assert.deepStrictEqual(legacy, [['prechange', 'arrange'], ['progress', 'layout', 1]]);
  const [result, context] = completions[0];
  assert.deepStrictEqual(Object.keys(result).sort(), ['updatedEdges', 'vertices']);
  assert.deepStrictEqual(result.updatedEdges, {}, 'an arrange changes no edges');
  assert.strictEqual(context.position, 'average', 'the defaults are the context');
  assert.strictEqual(context.tightness, 5);
}
{
  // THE WORKING COPY IS NOT THE GRAPH. Every vertex is copied and given an `r`, so the caller's own node
  // objects are left alone -- which is what lets a caller discard an arrange it does not like.
  const graph = graphOf({ a: [0, 0], b: [50, 0] });
  const { events, legacyEvents } = buses();
  let result = null;
  arrange('grid', events, legacyEvents, ['a', 'b'], graph, {}, sizesOf(),
    (produced) => { result = produced; });
  assert.deepStrictEqual(graph.vertices.a, { id: 'a', x: 0, y: 0 }, 'the input node is untouched');
  assert.notStrictEqual(result.vertices.a, graph.vertices.a, 'a copy was arranged');
  assert.strictEqual(result.vertices.a.r, 10, 'carrying a radius');
  // EVERY vertex is in the result, not only the arranged ones -- the position handlers need the whole
  // graph to move the arranged set against.
  const wider = runArrange('grid', ['a'], { a: [0, 0], b: [50, 0], c: [70, 0] });
  assert.deepStrictEqual(Object.keys(wider.completions[0][0].vertices).sort(), ['a', 'b', 'c']);
}
{
  // ONLY THE SELECTION IS ARRANGED AND FLAGGED. The `arranged` flag is what `translateArranged` keys
  // off, so a node outside the selection must not carry it -- otherwise the whole chart would shift.
  const { completions } = runArrange('grid', ['a', 'b'], { a: [0, 0], b: [5, 0], c: [100, 100] });
  const { vertices } = completions[0][0];
  assert.strictEqual(vertices.a.arranged, true);
  assert.strictEqual(vertices.b.arranged, true);
  assert.strictEqual(vertices.c.arranged, undefined, 'the untouched node is not flagged');
  assert.deepStrictEqual({ x: vertices.c.x, y: vertices.c.y }, { x: 100, y: 100 },
    'and it did not move');
}
{
  // `average` POSITION CENTRES THE RESULT ON WHERE THE SELECTION ALREADY WAS, so nothing appears to
  // jump. Four nodes around (50, 50) arranged into a grid stay centred there.
  const { completions } = runArrange(
    'grid', ['a', 'b', 'c', 'd'],
    { a: [40, 40], b: [60, 40], c: [40, 60], d: [60, 60] },
  );
  const { vertices } = completions[0][0];
  const ids = ['a', 'b', 'c', 'd'];
  const meanX = ids.reduce((total, id) => total + vertices[id].x, 0) / 4;
  const meanY = ids.reduce((total, id) => total + vertices[id].y, 0) / 4;
  close(meanX, 50, 'centred on the old centroid in x');
  close(meanY, 50, 'and in y');
  // It really is a grid: two rows of two, evenly pitched.
  assert.strictEqual(new Set(ids.map(id => vertices[id].y)).size, 2, 'two rows');
  assert.strictEqual(new Set(ids.map(id => vertices[id].x)).size, 2, 'two columns');
}
{
  // `absolute` POSITION MOVES THE RESULT TO THE GIVEN POINT, and the coordinates are COERCED because
  // they come straight from user options -- `+undefined` would be NaN, so a missing axis becomes 0.
  const placed = runArrange('grid', ['a', 'b'], { a: [0, 0], b: [5, 0] },
    { position: 'absolute', x: '200', y: -30 });
  const first = placed.completions[0][0].vertices;
  close((first.a.x + first.b.x) / 2, 200, 'a string x is coerced, not concatenated');
  close((first.a.y + first.b.y) / 2, -30);

  const missing = runArrange('grid', ['a', 'b'], { a: [0, 0], b: [5, 0] }, { position: 'absolute' });
  const second = missing.completions[0][0].vertices;
  close((second.a.x + second.b.x) / 2, 0, 'a missing x is 0, not NaN');
  close((second.a.y + second.b.y) / 2, 0);
  const rubbish = runArrange('grid', ['a', 'b'], { a: [0, 0], b: [5, 0] },
    { position: 'absolute', x: 'nope', y: {} });
  const third = rubbish.completions[0][0].vertices;
  assert.ok(Number.isFinite(third.a.x) && Number.isFinite(third.a.y), 'and so is nonsense');
}
{
  // AN UNRECOGNISED POSITION FALLS BACK TO `average`, and an unrecognised SHAPE falls back to `grid`.
  const spec = { a: [40, 40], b: [60, 40], c: [40, 60], d: [60, 60] };
  const ids = ['a', 'b', 'c', 'd'];
  const fallbackPosition = runArrange('grid', ids, spec, { position: 'nonsense' });
  const averaged = runArrange('grid', ids, spec, { position: 'average' });
  ids.forEach(id => {
    close(fallbackPosition.completions[0][0].vertices[id].x,
      averaged.completions[0][0].vertices[id].x, `${id} took the average path`);
  });
  const fallbackShape = runArrange('nonsense', ids, spec);
  const grid = runArrange('grid', ids, spec);
  ids.forEach(id => {
    close(fallbackShape.completions[0][0].vertices[id].x,
      grid.completions[0][0].vertices[id].x, `${id} took the grid path`);
    close(fallbackShape.completions[0][0].vertices[id].y,
      grid.completions[0][0].vertices[id].y);
  });
}
{
  // THE THREE SHAPES PRODUCE GENUINELY DIFFERENT ARRANGEMENTS. A grid has repeated coordinates along
  // its rows and columns; a circle and a radial placement put everything on a ring instead.
  const spec = Object.fromEntries(Array.from({ length: 8 }, (unused, at) => [`n${at}`, [at, 0]]));
  const ids = Object.keys(spec);
  const shapeOf = shape => {
    const { completions } = runArrange(shape, ids, spec);
    const { vertices } = completions[0][0];
    return ids.map(id => ({ x: vertices[id].x, y: vertices[id].y }));
  };
  const grid = shapeOf('grid');
  const circle = shapeOf('circle');
  const radial = shapeOf('radial');
  // The grid has exactly two distinct row coordinates for eight items (floor(sqrt(8)) = 2 rows).
  assert.strictEqual(new Set(grid.map(point => point.y.toFixed(6))).size, 2, 'the grid has two rows');
  // The circle puts all eight on one ring about the selection centroid.
  const centre = { x: 3.5, y: 0 };
  const distances = circle.map(point => Math.hypot(point.x - centre.x, point.y - centre.y));
  distances.forEach(distance => close(distance, distances[0], 'the circle is a circle', 1e-9));
  // The radial placement of eight is also a single shell, but a DIFFERENT radius -- it solves from an
  // area estimate rather than summing radii, so the two shapes are not interchangeable.
  const radialDistances = radial.map(point => Math.hypot(point.x - centre.x, point.y - centre.y));
  radialDistances.forEach(distance => close(distance, radialDistances[0], 'the shell is a circle', 1e-9));
  assert.ok(Math.abs(radialDistances[0] - distances[0]) > 1e-6,
    `circle ${distances[0]} and radial ${radialDistances[0]} differ`);
}
{
  // LABELS ARE INCLUDED IN THE RADIUS FOR EVERY SHAPE EXCEPT `radial`, which treats items as uniform
  // discs and so wants the body size alone. That second argument is the only thing distinguishing the
  // two calls, and it is invisible unless the sizes provider is asked.
  ['grid', 'circle', 'nonsense'].forEach(shape => {
    const { sizes } = runArrange(shape, ['a', 'b'], { a: [0, 0], b: [5, 0] });
    assert.ok(sizes.asked.every(([, withLabels]) => withLabels === true),
      `${shape} asks for the label-inclusive radius`);
  });
  const { sizes } = runArrange('radial', ['a', 'b'], { a: [0, 0], b: [5, 0] });
  assert.ok(sizes.asked.every(([, withLabels]) => withLabels === false),
    'radial asks for the body radius alone');
  // Every vertex is sized, not only the arranged ones, since the working copy covers the whole graph.
  const wider = runArrange('grid', ['a'], { a: [0, 0], b: [5, 0], c: [9, 9] });
  assert.deepStrictEqual(wider.sizes.asked.map(entry => entry[0]).sort(), ['a', 'b', 'c']);
}
{
  // TIGHTNESS TIGHTENS. The dial is inverted twice on its way to the ring scale, which the source warns
  // about -- so the property worth asserting is the end-to-end one: a higher tightness gives a smaller
  // arrangement. Asserted for the circle and the grid, which take the gap by different routes.
  const spec = Object.fromEntries(Array.from({ length: 6 }, (unused, at) => [`n${at}`, [at, 0]]));
  const ids = Object.keys(spec);
  const spreadOf = (shape, tightness) => {
    const { completions } = runArrange(shape, ids, spec, { tightness });
    const { vertices } = completions[0][0];
    const xs = ids.map(id => vertices[id].x);
    const ys = ids.map(id => vertices[id].y);
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  };
  assert.ok(spreadOf('circle', 10) < spreadOf('circle', 5), 'a tighter circle is smaller');
  assert.ok(spreadOf('circle', 5) < spreadOf('circle', 0), 'and a looser one bigger');
  assert.ok(spreadOf('grid', 10) < spreadOf('grid', 0), 'the same for the grid');
  assert.ok(spreadOf('radial', 10) < spreadOf('radial', 0), 'and the radial shells');
  // The dial is clamped, so out-of-range values behave like the ends rather than inverting the sign.
  close(spreadOf('circle', 99), spreadOf('circle', 10), 'clamped at the tight end');
  close(spreadOf('circle', -99), spreadOf('circle', 0), 'and at the loose end');
}
{
  // `position: 'absolute'` ALSO SWITCHES THE GRID TO GEOMETRIC CENTRING, because `grid` is the only
  // placer handed the position and it uses it as its centring mode. The two meanings of "absolute" are
  // deliberately aligned, and this is the fixture that shows the coupling: five items give a partial
  // last row, which is the only case where the two centrings differ.
  const spec = Object.fromEntries(Array.from({ length: 5 }, (unused, at) => [`n${at}`, [0, 0]]));
  const ids = Object.keys(spec);
  const centroidCentred = runArrange('grid', ids, spec, { position: 'average' });
  const gridCentred = runArrange('grid', ids, spec, { position: 'absolute', x: 0, y: 0 });
  const meanOf = run => {
    const { vertices } = run.completions[0][0];
    return ids.reduce((total, id) => total + vertices[id].x, 0) / ids.length;
  };
  close(meanOf(centroidCentred), 0, 'centroid centring puts the items on the target');
  assert.ok(meanOf(gridCentred) < -1e-9,
    `absolute centring leaves them left of it (${meanOf(gridCentred)})`);
  // The circle shape ignores the position argument entirely, so both agree there.
  const circleAverage = runArrange('circle', ids, spec, { position: 'average' });
  const circleAbsolute = runArrange('circle', ids, spec, { position: 'absolute', x: 0, y: 0 });
  ids.forEach(id => {
    close(circleAverage.completions[0][0].vertices[id].x,
      circleAbsolute.completions[0][0].vertices[id].x, `${id} is unaffected for a circle`);
  });
}
{
  // UNKNOWN IDS ARE DROPPED, via `knownIds`, and the caller's ORDER survives -- every placer here is
  // order-dependent, so a reordering would silently change the arrangement.
  const spec = { a: [0, 0], b: [0, 0], c: [0, 0] };
  const straight = runArrange('grid', ['a', 'b', 'c'], spec);
  const padded = runArrange('grid', ['a', 'ghost', 'b', 'missing', 'c'], spec);
  ['a', 'b', 'c'].forEach(id => {
    close(padded.completions[0][0].vertices[id].x, straight.completions[0][0].vertices[id].x,
      `${id} landed where it would have without the unknown ids`);
  });
  assert.strictEqual(Object.keys(padded.completions[0][0].vertices).length, 3, 'no ghosts appear');
  // A different order gives a different arrangement, which is what makes the above meaningful.
  const reversed = runArrange('grid', ['c', 'b', 'a'], spec);
  assert.notStrictEqual(reversed.completions[0][0].vertices.a.x,
    straight.completions[0][0].vertices.a.x, 'order matters');
}
{
  // THE EMPTY-SELECTION CORRUPTION FIX (GAPS.md 2e). The artifact called the OPTIONS OBJECT with the
  // SHAPE NAME. Reconstructed as the same completion route the committed path takes, so an empty
  // selection still pairs its `progress` events with the `prechange` already fired.
  //
  // The load-bearing assertions are therefore: it does not throw, it completes exactly once with the
  // whole working copy, and BOTH progress events fire -- a version that called `onComplete` directly
  // would satisfy the first two and leave a progress indicator spinning.
  const { modern, legacy, completions } = runArrange('grid', [], { a: [1, 2], b: [3, 4] });
  assert.strictEqual(completions.length, 1, 'an empty selection still completes');
  assert.deepStrictEqual(modern.map(entry => entry[0]), ['prechange', 'progress'],
    'the progress event is paired with the prechange');
  assert.deepStrictEqual(legacy[1], ['progress', 'layout', 1], 'on the legacy bus too');
  // NOTHING MOVED, and the second argument is the `[]` left as found rather than the `{}` the committed
  // path uses. Pinned as the difference it is.
  const [result, context] = completions[0];
  assert.deepStrictEqual({ x: result.vertices.a.x, y: result.vertices.a.y }, { x: 1, y: 2 });
  assert.deepStrictEqual({ x: result.vertices.b.x, y: result.vertices.b.y }, { x: 3, y: 4 });
  assert.deepStrictEqual(result.updatedEdges, [], 'the artifact\'s `[]`, not the committed path\'s `{}`');
  assert.strictEqual(context.position, 'average', 'the settings still arrive as the context');
  // No node is flagged, since nothing was arranged.
  assert.ok(Object.values(result.vertices).every(node => node.arranged === undefined));
  // A selection of ids that are ALL unknown takes the same path, since `knownIds` empties it.
  const ghosts = runArrange('grid', ['nope', 'also-nope'], { a: [1, 2] });
  assert.strictEqual(ghosts.completions.length, 1);
  assert.strictEqual(ghosts.completions[0][0].vertices.a.x, 1, 'nothing moved');
}
{
  // A SINGLE ARRANGED NODE. Each shape puts one item at its own local origin, so `average` positioning
  // leaves it exactly where it was -- an arrange of one node is a no-op, which is the right answer.
  ['grid', 'circle', 'radial'].forEach(shape => {
    const { completions } = runArrange(shape, ['a'], { a: [17, -4], b: [0, 0] });
    const { vertices } = completions[0][0];
    close(vertices.a.x, 17, `${shape}: the lone node stays put in x`);
    close(vertices.a.y, -4, `${shape}: and in y`);
    assert.strictEqual(vertices.a.arranged, true, `${shape}: it was still arranged`);
  });
  // With `absolute` it moves to the target instead.
  const { completions } = runArrange('circle', ['a'], { a: [17, -4] },
    { position: 'absolute', x: 5, y: 6 });
  close(completions[0][0].vertices.a.x, 5);
  close(completions[0][0].vertices.a.y, 6);
}
{
  // ZERO-SIZE ITEMS. A zero radius is where `radialPlacement` returns NaN and places nothing, and
  // `arrange` does NOT guard against it -- the arranged nodes keep their original coordinates because
  // the placement map comes back empty, so `forEachValue` has nothing to apply.
  //
  // Pinned as the observable consequence of the preserved degenerate case: no NaN reaches the nodes,
  // but the arrange silently does nothing. The grid and circle shapes survive a zero radius intact.
  const radial = runArrange('radial', ['a', 'b', 'c'], { a: [1, 1], b: [2, 2], c: [3, 3] }, {}, 0);
  const radialNodes = radial.completions[0][0].vertices;
  ['a', 'b', 'c'].forEach(id => {
    assert.ok(Number.isFinite(radialNodes[id].x) && Number.isFinite(radialNodes[id].y),
      `${id} is not NaN`);
    assert.strictEqual(radialNodes[id].arranged, undefined, `${id} was never placed, so never flagged`);
  });
  const grid = runArrange('grid', ['a', 'b', 'c'], { a: [1, 1], b: [2, 2], c: [3, 3] }, {}, 0);
  const gridNodes = grid.completions[0][0].vertices;
  assert.strictEqual(new Set(['a', 'b', 'c'].map(id => `${gridNodes[id].x},${gridNodes[id].y}`)).size, 3,
    'a zero-radius grid still separates its items, on the fixed 24 margin');
  const circle = runArrange('circle', ['a', 'b', 'c'], { a: [1, 1], b: [2, 2], c: [3, 3] }, {}, 0);
  const circleNodes = circle.completions[0][0].vertices;
  ['a', 'b', 'c'].forEach(id => {
    assert.ok(Number.isFinite(circleNodes[id].x), `${id} is finite for a zero-radius circle`);
  });
}
{
  // DETERMINISTIC end to end: the same arrange twice gives the same coordinates.
  const spec = Object.fromEntries(Array.from({ length: 9 }, (unused, at) => [`n${at}`, [at, at % 3]]));
  const ids = Object.keys(spec);
  const once = runArrange('circle', ids, spec, { tightness: 7 });
  const twice = runArrange('circle', ids, spec, { tightness: 7 });
  ids.forEach(id => {
    assert.deepStrictEqual(
      [once.completions[0][0].vertices[id].x, once.completions[0][0].vertices[id].y],
      [twice.completions[0][0].vertices[id].x, twice.completions[0][0].vertices[id].y],
      `${id} is deterministic`,
    );
  });
}

{
  // THE ARITHMETIC OF THE GAP AND THE SCALE, ASSERTED AS NUMBERS RATHER THAN AS A TREND.
  //
  // Everything above checks that a tighter dial gives a smaller arrangement, which is true of any
  // monotonic function of the tightness -- so it pins the SIGN of the two inversions and nothing else.
  // The constants themselves (`10` per step, the `5` midpoint, the `1.25` base, the `/50`) are all
  // invisible to a monotonicity check. Here each is derived from the documented formula and compared
  // exactly.
  //
  // Six ids with SIX DIFFERENT radii, so the mean radius (19) is distinct from the sum (114) and from
  // any single item's radius -- a placer handed the wrong one of those cannot hide.
  const radii = { a: 4, b: 10, c: 16, d: 22, e: 28, f: 34 };
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const meanRadius = 19;
  assert.strictEqual(ids.reduce((total, id) => total + radii[id], 0) / ids.length, meanRadius);
  // Deliberately asymmetric, opposite-signed starting positions whose centroid is (7, -5): a fixture
  // centred on the origin, or with x === y, would hide an axis swap in the average handler.
  const spec = {
    a: [0, -30], b: [12, 5], c: [-8, 40], d: [30, -12], e: [4, -3], f: [4, -30],
  };
  const centroid = { x: 7, y: -5 };
  ids.forEach(() => {});
  close(ids.reduce((total, id) => total + spec[id][0], 0) / 6, centroid.x, 'fixture centroid x');
  close(ids.reduce((total, id) => total + spec[id][1], 0) / 6, centroid.y, 'fixture centroid y');

  const runWith = (shape, tightness) => {
    const { events, legacyEvents } = buses();
    let out = null;
    arrange(shape, events, legacyEvents, ids,
      graphOf(Object.fromEntries(Object.entries(spec).map(([id, [x, y]]) => [id, [x, y]]))),
      { tightness }, sizesPerId(radii), (produced) => { out = produced; });
    return out.vertices;
  };

  // tightness 8 -> gap = 10 * (5 - 8) = -30. A NEGATIVE gap, which is the normal case for a tight
  // dial and the one where a sign error is easiest to make.
  const tightness = 8;
  const gap = 10 * (5 - tightness);
  assert.strictEqual(gap, -30);

  // GRID. pitch = 2 * meanRadius + 24 + gap = 38 + 24 - 30 = 32. Six ids give floor(sqrt(6)) = 2 rows
  // by ceil(6/2) = 3 columns, filled row by row, centroid-centred, then moved to the selection centre.
  const pitch = 2 * meanRadius + 24 + gap;
  assert.strictEqual(pitch, 32);
  const grid = runWith('grid', tightness);
  // The local centroid of a full 2x3 grid is (pitch, pitch / 2).
  const expectGrid = { a: [0, 0], b: [1, 0], c: [2, 0], d: [0, 1], e: [1, 1], f: [2, 1] };
  ids.forEach((id) => {
    const [column, row] = expectGrid[id];
    close(grid[id].x, column * pitch - pitch + centroid.x, `grid ${id} x`, 1e-9);
    close(grid[id].y, row * pitch - pitch / 2 + centroid.y, `grid ${id} y`, 1e-9);
  });

  // CIRCLE. scale = 1.25 - (5 - gap) / 50 = 1.25 - 35/50 = 0.55, and the ring radius is
  // scale * sum(r) / 4 -- the SUM, 114, not the mean. Six items so no small-ring inflation, and the
  // start angle is the default 45 degrees.
  const scale = 1.25 - (5 - gap) / 50;
  close(scale, 0.55, 'the scale derived from the gap');
  const radiusSum = 114;
  const ringRadius = scale * radiusSum / 4;
  close(ringRadius, 15.675, 'the ring radius');
  const circle = runWith('circle', tightness);
  ids.forEach((id, at) => {
    const angle = Math.PI / 4 + at * (2 * Math.PI / 6);
    close(circle[id].x, ringRadius * Math.cos(angle) + centroid.x, `circle ${id} x`, 1e-9);
    close(circle[id].y, ringRadius * Math.sin(angle) + centroid.y, `circle ${id} y`, 1e-9);
  });

  // RADIAL. Uses the MEAN radius, not the sum: diameter = 38, six items in one shell of
  // 38 * sqrt(6 / PI), no correction (capacity 6 is past the correction table), then halved against
  // the scale. This is the assertion that separates the mean from the sum.
  const diameter = 2 * meanRadius;
  const shellRadius = Math.sqrt(6 * diameter / (Math.PI * diameter)) * diameter * (scale / 2);
  const radial = runWith('radial', tightness);
  // Filled OUTERMOST FIRST and BACKWARDS, so `f` -- the last id -- takes the start angle of 0.
  ids.forEach((id, at) => {
    const angle = (ids.length - 1 - at) * (2 * Math.PI / 6);
    close(radial[id].x, shellRadius * Math.cos(angle) + centroid.x, `radial ${id} x`, 1e-9);
    close(radial[id].y, shellRadius * Math.sin(angle) + centroid.y, `radial ${id} y`, 1e-9);
  });
  // And the three shapes really did produce three different radii from the same input, so none of the
  // three assertions above was accidentally checking the same number.
  assert.strictEqual(new Set([pitch, ringRadius, shellRadius].map(v => v.toFixed(6))).size, 3);
}
{
  // THE TWO PRECHANGE EVENTS FIRE LEGACY-FIRST. Recorded on one interleaved log, because a per-bus
  // array discards exactly the ordering this asserts.
  const { log, events, legacyEvents } = interleavedBuses();
  arrange('grid', events, legacyEvents, ['a', 'b'], graphOf({ a: [0, -4], b: [9, 3] }), {},
    sizesOf(), () => {});
  assert.deepStrictEqual(log.map(entry => `${entry[0]}:${entry[1]}`),
    ['legacy:prechange', 'modern:prechange', 'modern:progress', 'legacy:progress'],
    'the prechange pair is legacy-first; the completion pair is modern-first');
  assert.deepStrictEqual(log[0], ['legacy', 'prechange', 'arrange']);
  assert.deepStrictEqual(log[1], ['modern', 'prechange', { type: 'arrange' }]);
  // An empty selection takes the early-return path and must keep the same interleaving.
  const empty = interleavedBuses();
  arrange('grid', empty.events, empty.legacyEvents, [], graphOf({ a: [0, 0] }), {}, sizesOf(),
    () => {});
  assert.deepStrictEqual(empty.log.map(entry => `${entry[0]}:${entry[1]}`),
    ['legacy:prechange', 'modern:prechange', 'modern:progress', 'legacy:progress'],
    'including on the early return');
}
{
  // BOTH TRANSLATING HANDLERS ARE HANDED THE WHOLE WORKING COPY, not just the arranged set. The shift
  // itself only touches flagged nodes either way, so the difference is invisible in the coordinates --
  // it shows in what reaches the completion callback, which is the map `translateArranged` was given.
  // So the unselected node has to be present in the result, and unmoved.
  ['average', 'absolute'].forEach((position) => {
    const { completions } = runArrange('grid', ['a', 'b'],
      { a: [0, -4], b: [9, 3], spectator: [-40, 55] }, { position, x: 11, y: -6 });
    const { vertices } = completions[0][0];
    assert.deepStrictEqual(Object.keys(vertices).sort(), ['a', 'b', 'spectator'],
      `${position} completes with the whole graph`);
    assert.deepStrictEqual({ x: vertices.spectator.x, y: vertices.spectator.y },
      { x: -40, y: 55 }, `${position} left the unselected node exactly where it was`);
    assert.strictEqual(vertices.spectator.arranged, undefined);
  });
}

// --- arrange: the tidy position, and tidyArrange --------------------------------------------------
/*
 * WHAT IS *NOT* OBSERVABLE ON THE TIDY PATH, and why -- recorded so a later reader does not spend a
 * day writing assertions for options that cannot reach anything.
 *
 * `tidyArrange` builds its own `chartOptions` with no `packing` and no `mode`. `layoutFactory.pack`
 * therefore passes `packing: undefined`, and `createLayout(LayoutName.pack, ...)` calls
 * `createPack(opts)` whose fallback is `'circle'` -- so the strategy is always `createGroupPacking`,
 * the DISK packer, never `RectPacking`. Three of the options `tidyArrange` assembles are read only by
 * `RectPacking`, so on this path they are dead:
 *
 *   `packingOptions.groupOrder`     read only at rectPacking.js:125. Its contents AND its order are
 *                                   unobservable here, which is why the group-naming expression and
 *                                   the position of the arranged group in `groups` cannot be pinned.
 *   `packingOptions.aspectRatio`    same reader, via `estimateDimensions`. So `options.ratio`, and
 *                                   with it `context.ratio`, reaches nothing measurable.
 *   `chartOptions.tightness`        read only by `layoutFactory`'s `organic`, via `attenuationOf`;
 *                                   `pack` never looks at it.
 *
 * `chartOptions.absoluteFixed` is a fourth: it becomes `fixed.absolute`, whose only use
 * (layoutProperties.js:104) needs a non-empty `fixed.nodeIds`, and `nodeIds` comes from
 * `klOpts.fixed`, which `tidyArrange` never sets. So it gates a branch over an empty id list.
 *
 * `padding` IS live -- the disk packer reads it -- which is what the distance assertions below rest on.
 */
{
  // `position: 'tidy'` PACKS THE ARRANGED SET AGAINST THE REST OF THE CHART. It is the one handler that
  // goes through a real layout: `tidyArrange` builds an analysis graph, groups the untouched components
  // one per component plus the arranged set as ONE indivisible group, and packs those.
  //
  // What is asserted is the contract, not the packing numerics -- those belong to `rectPacking`, which
  // is driven directly above. Specifically: it completes, every node has finite coordinates, and the
  // arranged set stays RIGID, since it was packed as a single group.
  const spec = {
    a: [0, 0], b: [0, 0], c: [0, 0], d: [0, 0], // the selection
    x: [5, 5], y: [400, 400], // untouched, in two separate components
  };
  const { completions } = runArrange('grid', ['a', 'b', 'c', 'd'], spec, { position: 'tidy', ratio: 1.33 });
  assert.strictEqual(completions.length, 1, 'the tidy path completes synchronously');
  const { vertices } = completions[0][0];
  Object.entries(vertices).forEach(([id, node]) => {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `${id} has finite coordinates`);
  });
  // The arranged set is still the grid it was placed into: a rigid translation of the four items, so
  // every pairwise distance within the selection is unchanged by the pack.
  const plain = runArrange('grid', ['a', 'b', 'c', 'd'], spec, { position: 'average' });
  const before = plain.completions[0][0].vertices;
  const selection = ['a', 'b', 'c', 'd'];
  selection.forEach(left => selection.forEach(right => {
    if (left >= right) return;
    close(
      Math.hypot(vertices[left].x - vertices[right].x, vertices[left].y - vertices[right].y),
      Math.hypot(before[left].x - before[right].x, before[left].y - before[right].y),
      `${left}-${right} kept its distance through the pack`,
      1e-6,
    );
  }));
  // The selection did not end up on top of an untouched node, which is what packing buys.
  selection.forEach(id => {
    ['x', 'y'].forEach(other => {
      assert.ok(Math.hypot(vertices[id].x - vertices[other].x, vertices[id].y - vertices[other].y) > 1e-6,
        `${id} is clear of ${other}`);
    });
  });
}
{
  // `tidyArrange` CALLED DIRECTLY, with the components it expects. The grouping is: one group per
  // component of NOT-arranged nodes, plus one group for the arranged set. So an empty component list
  // still packs the arranged set as a single group, and the completion is `(nodes, {})`.
  const nodes = {
    a: { id: 'a', x: 0, y: 0, r: 10 },
    b: { id: 'b', x: 20, y: 0, r: 10 },
    c: { id: 'c', x: 300, y: 300, r: 10 },
  };
  const arranged = { a: nodes.a, b: nodes.b };
  const components = [{ vertices: { a: nodes.a, b: nodes.b, c: nodes.c } }];
  const completions = [];
  tidyArrange(nodes, components, arranged, sizesOf(), 1.33,
    (result, updatedEdges) => completions.push([result, updatedEdges]));
  assert.strictEqual(completions.length, 1, 'synchronous: an arrange is a discrete user action');
  assert.strictEqual(completions[0][0], nodes, 'the nodes map itself comes back');
  assert.deepStrictEqual(completions[0][1], {}, 'with an empty second argument');
  Object.entries(nodes).forEach(([id, node]) => {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `${id} is finite after the pack`);
  });
  // `c` was NOT in the arranged set, so it formed its own group -- the component's arranged members are
  // filtered out, which is what stops the selection being scattered among the untouched parts.
  assert.ok(Math.hypot(nodes.a.x - nodes.c.x, nodes.a.y - nodes.c.y) > 1e-6, 'the groups are apart');
  // The arranged pair kept its 20-unit separation: packed as one unit, so translated rigidly.
  close(Math.hypot(nodes.a.x - nodes.b.x, nodes.a.y - nodes.b.y), 20, 'the selection stayed rigid', 1e-6);
}
{
  // A COMPONENT MADE ENTIRELY OF ARRANGED NODES CONTRIBUTES NO GROUP -- the filter empties it and the
  // empty list is dropped. So the pack sees exactly one group and has nothing to pack it against.
  const nodes = { a: { id: 'a', x: 0, y: 0, r: 10 }, b: { id: 'b', x: 20, y: 0, r: 10 } };
  const completions = [];
  tidyArrange(nodes, [{ vertices: { a: nodes.a, b: nodes.b } }], nodes, sizesOf(), 1.33,
    (result) => completions.push(result));
  assert.strictEqual(completions.length, 1, 'still completes');
  close(Math.hypot(nodes.a.x - nodes.b.x, nodes.a.y - nodes.b.y), 20, 'and nothing was torn apart');
}
{
  // EVERY GROUP IS RIGID, AND EVERY GROUP ACTUALLY MOVES. The two claims the `Number.isFinite` sweep
  // above cannot make, and between them they pin the whole grouping.
  //
  // The fixture: two untouched components -- (p, q) which shares a component with the selection, and
  // (r) alone -- plus an arranged trio. So the filter has real work to do: it has to strip a, b, c out
  // of the first component and leave p and q behind as a group of their own.
  //
  //   RIGID    p and q are one group, so the pack translates them together. Inverting the filter
  //            puts a, b, c into a group and leaves p and q ungrouped, so they are packed as separate
  //            singletons and their 40-unit separation changes. Only a per-component distance check
  //            sees that; a whole-graph "is finite" check does not.
  //   MOVED    the untouched components start 500 to 600 units away and are packed in tight against
  //            the selection. Building the layout from `arrangedNodes` instead of `nodes` leaves them
  //            out of the graph entirely, so NOTHING moves at all -- and every coordinate is still
  //            perfectly finite.
  //
  // Deliberately asymmetric: p/q are separated in x only, the arranged trio in both axes, and r sits
  // at a negative x with a positive y, so an axis mix-up cannot hide.
  const nodes = {
    a: { id: 'a', x: 0, y: 0, r: 10 },
    b: { id: 'b', x: 30, y: 0, r: 10 },
    c: { id: 'c', x: 0, y: -40, r: 10 },
    p: { id: 'p', x: 500, y: 500, r: 10 },
    q: { id: 'q', x: 540, y: 500, r: 10 },
    r: { id: 'r', x: -600, y: 300, r: 10 },
  };
  const started = Object.fromEntries(
    Object.entries(nodes).map(([id, node]) => [id, { x: node.x, y: node.y }]),
  );
  const arranged = { a: nodes.a, b: nodes.b, c: nodes.c };
  const components = [
    { vertices: { a: nodes.a, b: nodes.b, c: nodes.c, p: nodes.p, q: nodes.q } },
    { vertices: { r: nodes.r } },
  ];
  let completions = 0;
  tidyArrange(nodes, components, arranged, sizesOf(), 1.6, () => { completions += 1; });
  assert.strictEqual(completions, 1);
  const gap = (left, right) => Math.hypot(nodes[left].x - nodes[right].x, nodes[left].y - nodes[right].y);
  // The untouched pair is ONE group and kept its exact separation, on the axis it started on.
  close(gap('p', 'q'), 40, 'p and q were packed as one group, so they kept their 40', 1e-9);
  close(nodes.p.y - nodes.q.y, 0, 'and they are still level, not re-packed as singletons', 1e-9);
  close(nodes.q.x - nodes.p.x, 40, 'with q still to the right of p', 1e-9);
  // The arranged trio is rigid too, in both axes.
  close(gap('a', 'b'), 30, 'the selection kept its internal x spacing', 1e-9);
  close(gap('a', 'c'), 40, 'and its y spacing', 1e-9);
  // THE PACK ACTUALLY RAN: both untouched components were dragged in from hundreds of units away to
  // sit next to the selection, and neither is anywhere near where it began.
  ['p', 'q', 'r'].forEach(id => {
    assert.ok(Math.hypot(nodes[id].x - started[id].x, nodes[id].y - started[id].y) > 100,
      `${id} was packed in, not left where it started`);
    assert.ok(Math.hypot(nodes[id].x - nodes.a.x, nodes[id].y - nodes.a.y) < 400,
      `${id} ended up close to the selection`);
  });
}
{
  // A BARE ID, NOT AN ARRAY. `idsToArrange` comes from user options and goes through `toArray`, so a
  // caller may hand over a single id. Without that wrapper `knownIds` would iterate the STRING and
  // look up its characters, finding none of them, and the arrange would silently take the
  // empty-selection path instead -- completing normally with nothing moved.
  // The id has to be MORE THAN ONE CHARACTER for this to bite. A string is indexable and carries a
  // `length`, so `knownIds` handed the bare `'a'` walks it as a one-element list and finds `'a'` --
  // dropping `toArray` is invisible against a single-character id, which is exactly the fixture a
  // first attempt reaches for.
  const bare = runArrange('grid', 'sel', { sel: [17, -4], other: [0, 0] },
    { position: 'absolute', x: 60, y: -25 });
  const { vertices } = bare.completions[0][0];
  assert.strictEqual(vertices.sel.arranged, true, 'a bare string id is still arranged');
  close(vertices.sel.x, 60, 'and moved to the absolute target in x');
  close(vertices.sel.y, -25, 'and in y');
  assert.strictEqual(vertices.other.arranged, undefined, 'while the unselected node is untouched');
}

{
  // THE `true` IN `factory.pack(..., groupAssignment, true)` — the choice of the SYNCHRONOUS driver.
  //
  // Every fixture above asserts `completions.length === 1` straight after the call, and every one of them
  // passes with the asynchronous driver too. The reason is in `SetTimeoutRunner.start`: it calls `nextStep`
  // inline, `nextStep` runs a batch and fires `onComplete` immediately if `progress() === 1`, so the two
  // drivers are INDISTINGUISHABLE for any pack that finishes inside its first batch. All the small fixtures
  // do.
  //
  // What bounds that first batch is `ASYNC_BATCH_BUDGET`, 100ms: `work` keeps iterating while
  // `clock < deadline`, then yields to `setTimeout`. So the fixture that separates the two drivers is simply
  // a pack with more than 100ms of work in it — five thousand singleton groups plus the arranged one, which
  // takes several times the budget on this machine. Under the synchronous driver the completion has already
  // happened when the call returns; under the asynchronous one it has not.
  //
  // This is the one assertion in the file that depends on how fast the machine is. It is safe in the
  // direction that matters — a slower machine only widens the margin — and on a machine fast enough to pack
  // five thousand groups in under 100ms it would stop discriminating rather than start failing.
  const GROUPS = 5000;
  const nodes = {};
  const components = [];
  for (let at = 0; at < GROUPS; at++) {
    nodes[`n${at}`] = { id: `n${at}`, x: (at % 20) * 60, y: Math.floor(at / 20) * 60, r: 10 };
    components.push({ vertices: { [`n${at}`]: nodes[`n${at}`] } });
  }
  nodes.sel = { id: 'sel', x: -500, y: -500, r: 10 };
  const started = { x: nodes.sel.x, y: nodes.sel.y };

  const completions = [];
  tidyArrange(nodes, components, { sel: nodes.sel }, sizesOf(), 1.33,
    (result, updatedEdges) => completions.push([result, updatedEdges]));

  assert.strictEqual(completions.length, 1,
    'the completion has ALREADY run when `tidyArrange` returns, even though this pack needs more than one '
    + 'asynchronous batch — which is what the `true` buys');
  assert.strictEqual(completions[0][0], nodes);
  assert.deepStrictEqual(completions[0][1], {});
  // And the pack is not vacuous at this size: the arranged node was moved in from where it started.
  assert.ok(Math.hypot(nodes.sel.x - started.x, nodes.sel.y - started.y) > 1,
    'the pack actually placed the arranged group');
  Object.values(nodes).forEach((node) => {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  });
}

console.log('suite-packing: all assertions passed');
