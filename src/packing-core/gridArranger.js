/**
 * Arranging items into a grid whose rows and columns are sized to their contents.
 *
 * Not a uniform lattice. Each **column** takes its width from the widest item in it and each **row** its
 * height from the tallest, so a grid of mixed-size items has no wasted space and nothing overlaps. That
 * is why the pass below accumulates four separate extent arrays — left/right per column, up/down per row
 * — rather than a single cell size.
 *
 * Items are positioned from their bounding boxes, which are in item-local coordinates and generally not
 * centred, so the left extent of a column is tracked separately from its right extent.
 *
 * Refactored from the minified bundle:
 *   Nm -> visitExpandingGroups   Um -> normaliseGridShape
 *   jm -> gridDimensions         Km -> createGridArranger
 */

import { tightnessToSpacing } from '../layout-core/layoutSizing.js';

/**
 * Visits each id's item, expanding a group into its members.
 *
 * A grid cell may hold a group standing in for several real items; callers that need to touch the real
 * items go through this rather than special-casing groups at every site.
 */
export function visitExpandingGroups(ids, itemsById, visit) {
  for (let at = 0; at < ids.length; at++) {
    const item = itemsById[ids[at]];
    if (item.group) {
      item.group.ids.forEach(id => visit(itemsById[id]));
    } else {
      visit(item);
    }
  }
}

/**
 * Validates and normalises a `gridShape` option.
 *
 * Specifying both `rows` and `columns` is rejected rather than silently preferring one, because the two
 * would usually disagree with the item count and the caller would get a grid they did not ask for.
 *
 * Anything unusable — a string, a Date, an array, a non-positive count — degrades to `'auto'`.
 *
 * @returns {{rows: number}|{columns: number}|'auto'}
 */
export function normaliseGridShape(shape) {
  const isPlainish = shape
    && typeof shape !== 'string'
    && typeof shape === 'object'
    && shape !== null
    && !(shape instanceof Date)
    && !Array.isArray(shape);

  if (isPlainish) {
    const { rows, columns } = shape;

    const hasRows = Number.isFinite(rows) && rows > 0;
    const hasColumns = Number.isFinite(columns) && columns > 0;

    if (hasRows && hasColumns) {
      throw new Error('Combo gridShape error: expected either "rows" or "columns" but got both.');
    }

    // COMMENT CORRECTED: an earlier pass said "columns tested first, so an object carrying only columns
    // is honoured", which overstates it. The `hasRows && hasColumns` case has already thrown by here, so
    // at most one flag can be true and the order is unobservable -- swapping these two lines is an
    // equivalent mutation. Kept in this order to match the artifact.
    if (hasColumns) return { columns };
    if (hasRows) return { rows };
  }

  return 'auto';
}

/**
 * Chooses row and column counts.
 *
 * An explicit count is clamped to the item count, so asking for 10 rows of 3 items yields 3 rows rather
 * than 7 empty ones.
 *
 * Automatic sizing solves for the requested aspect ratio: `aspectRatio` above 1 means wider than tall.
 * The two auto branches differ only in which dimension is solved first, and therefore which one absorbs
 * the rounding — `preferRows` rounds the row count up, otherwise the column count does.
 *
 * @param {{rows: number}|{columns: number}|'auto'} shape
 * @param {number} aspectRatio width over height
 * @param {boolean} preferRows resolve rows first when automatic
 * @param {number} count
 */
export function gridDimensions(shape, aspectRatio, preferRows, count) {
  let rows;
  let cols;

  if (shape !== 'auto') {
    if ('rows' in shape) {
      rows = Math.min(shape.rows, count);
      cols = Math.ceil(count / rows);
    } else {
      cols = Math.min(shape.columns, count);
      rows = Math.ceil(count / cols);
    }
  } else if (preferRows) {
    rows = Math.ceil(Math.sqrt(count / aspectRatio));
    cols = Math.ceil(count / rows);
  } else {
    cols = Math.ceil(Math.sqrt(count * aspectRatio));
    rows = Math.ceil(count / cols);
  }

  return { rows, cols };
}

/**
 * Builds a grid arranger.
 *
 * @param {number} [basePadding] fixed gap component
 * @param {number} [paddingProportion] gap component proportional to mean item size
 */
export function createGridArranger(basePadding = 10, paddingProportion = 0.05) {
  /**
   * Positions `items` in place and returns them.
   *
   * Gap is `(basePadding + paddingProportion * meanItemSize) * tightnessSpacing`, so it scales with the
   * content: a grid of large items gets proportionally larger gutters rather than looking cramped.
   * Mean size is the mean of `sqrt(area)`, which is a length rather than an area and so mixes sensibly
   * with the fixed component.
   *
   * @param {Array<{bb: {x1,y1,x2,y2}}>} items mutated in place, gaining `x` and `y`
   * @param {*} [gridShape]
   * @param {number} [aspectRatio]
   * @param {boolean} [preferRows]
   * @param {number} [tightness]
   */
  const arrange = (items, gridShape = 'auto', aspectRatio = 1, preferRows, tightness) => {
    const shape = normaliseGridShape(gridShape);

    /*
     * Running mean of item size, accumulated incrementally as `mean += (value - mean) / n`. Equivalent
     * to summing and dividing, but with no large intermediate.
     */
    let meanSize = 0;
    for (let at = 0; at < items.length; at++) {
      const { x1, y1, x2, y2 } = items[at].bb;
      meanSize += (Math.sqrt((x2 - x1) * (y2 - y1)) - meanSize) / (at + 1);
    }

    const gap = (basePadding + paddingProportion * meanSize) * tightnessToSpacing(tightness);

    const { rows, cols } = gridDimensions(shape, aspectRatio, preferRows, items.length);

    const actualAspect = cols / rows;
    const emptyCells = rows * cols - items.length;

    /*
     * Where the empty cells go.
     *
     * A portrait grid drops **one** column from each of the last `emptyCells` rows, spreading the ragged
     * edge over several rows. A landscape grid drops them **all** from the final row instead. The
     * distinction keeps the ragged edge proportionally small either way: in a tall grid a single short
     * row would barely show, whereas removing several columns from one row of a wide grid is less
     * noticeable than shortening many rows.
     *
     * The square cases are tie-breaks: an exactly square grid follows the requested aspect ratio, and a
     * square grid with a square request follows `preferRows`.
     */
    const isPortrait = actualAspect < 1
      || (actualAspect === 1 && aspectRatio < 1)
      || (actualAspect === 1 && aspectRatio === 1 && preferRows);

    let shrinkBy;
    let shrinkAfterRow;

    if (isPortrait) {
      shrinkBy = 1;
      shrinkAfterRow = rows - emptyCells;
    } else {
      shrinkBy = emptyCells;
      shrinkAfterRow = rows - 1;
    }

    /** Per-row extents above and below each item's own origin. */
    const rowUp = [0];
    const rowDown = [0];
    /** Per-column extents left and right of it. */
    const colLeft = [];
    const colRight = [];

    let rowWidth = cols;

    for (let at = 0, row = 0, col = 0; at < items.length; at++, col++) {
      if (at < cols) {
        // Columns are initialised while traversing the first row, which always fills every column
        // because `gridDimensions` never returns more columns than items.
        colLeft[col] = 0;
        colRight[col] = 0;
      } else if (col === rowWidth) {
        col = 0;
        row++;
        rowUp[row] = 0;
        rowDown[row] = 0;
        if (row === shrinkAfterRow) rowWidth -= shrinkBy;
      }

      const { x1, y1, x2, y2 } = items[at].bb;

      // Negated because these are extents *away from* the origin, and x1/y1 are negative for a box
      // straddling it.
      rowUp[row] = Math.max(rowUp[row], -y1);
      rowDown[row] = Math.max(rowDown[row], y2);
      colLeft[col] = Math.max(colLeft[col], -x1);
      colRight[col] = Math.max(colRight[col], x2);

      /*
       * DEAD IN THE ARTIFACT, PRESERVED (GAPS.md §5). This continues the running mean from where the
       * first loop left it, but `meanSize` is never read again — `gap` was computed above. Kept so the
       * reconstruction matches the artifact; it can be deleted with no behavioural change.
       */
      meanSize += (Math.sqrt((x2 - x1) * (y2 - y1)) - meanSize) / (at + 1);
    }

    const sum = (total, value) => total + value;

    const totalWidth = colLeft.reduce(sum, 0) + colRight.reduce(sum, 0) + gap * (cols - 1);
    const totalHeight = rowUp.reduce(sum, 0) + rowDown.reduce(sum, 0) + gap * (rows - 1);

    /*
     * Centred on the origin, offset by the first column's left extent and the first row's upward
     * extent — the boxes are item-local and need not straddle their origin.
     *
     * CORRUPTION FIXED (GAPS.md §2h — a new signature). The artifact reads:
     *
     *     let M = -A / 2 + x[0], I = -w / 2 + 0;
     *
     * The y term is a literal `0` where `y[0]` belongs. Three pieces of evidence:
     *
     *  1. `= -X / 2 + 0` occurs **exactly once** in the whole bundle, and `+ 0,` never. A minifier that
     *     strips dead arithmetic everywhere else would not have kept it.
     *  2. The x term ten characters earlier is `x[0]`, and every other part of this function treats rows
     *     and columns symmetrically.
     *  3. The mechanism is visible in the declarations: `const y = [0], b = [0]` versus `const x = []`.
     *     The folding pass resolved `y[0]` against the array's **initialiser**, not its runtime value,
     *     and inlined the `0`. `x[0]` survived precisely because `x` was initialised empty and so could
     *     not be folded.
     *
     * Left as found, the grid was centred correctly in x but offset vertically by the first row's
     * upward extent — half an item height for uniform items.
     */
    let x = -totalWidth / 2 + colLeft[0];
    let y = -totalHeight / 2 + rowUp[0];

    const rowStartX = x;
    rowWidth = cols;

    for (let at = 0, row = 0, col = 0; at < items.length; at++, col++) {
      if (col === rowWidth) {
        x = rowStartX;
        // Advance by this row's downward extent, the gap, and the next row's upward extent.
        y += rowDown[row] + gap + rowUp[row + 1];
        col = 0;
        row++;
        if (row === shrinkAfterRow) rowWidth -= shrinkBy;
      }

      items[at].x = x;
      items[at].y = y;

      /*
       * Advance by this column's right extent, the gap, and the next column's left extent. On the last
       * column `colLeft[col + 1]` is undefined, making `x` NaN — harmless, because the next iteration
       * either resets `x` to the row start or the loop ends. Preserved as found.
       */
      x += colRight[col] + gap + colLeft[col + 1];
    }

    return items;
  };

  return { arrange };
}
