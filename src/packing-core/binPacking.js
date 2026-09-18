/**
 * Rectangle bin packing on a lazily subdivided grid.
 *
 * `DynamicBins` starts as a single cell covering the whole area and splits rows
 * and columns only where a rectangle actually lands, so the grid stays as coarse
 * as the content allows. Rows and columns are held as `{index, size}` records:
 * `index` identifies the underlying storage slot and never changes, while the
 * array *position* is the spatial order and shifts as splices insert new
 * divisions. Occupancy lives in `bins[column.index].data[row.index]`, so a split
 * costs one array insert plus one push per existing column.
 *
 * The solver places each rectangle at the first free position scanning columns
 * left to right, rows top to bottom — first-fit, not optimal, but single-pass.
 *
 * Refactored from the minified bundle. Public names come from the `ol` namespace
 * object at line 3866:
 *   $a -> DynamicBins   tl -> estimateDimensions   el -> Solver
 */

import * as boxes from '../geometry/box.js';
import { SMALL_EPSILON } from '../core/random.js';
import { fillSequential } from '../core/arrayOps.js';

/**
 * Grid whose divisions are created on demand.
 *
 * Note the argument order throughout: cell accessors take `(row, column)`,
 * while `fillRange` takes `(fromRow, toRow, fromColumn, toColumn)`.
 */
export class DynamicBins {
  constructor(width, height) {
    /** Columns, in spatial order. */
    this.xs = [{ index: 0, size: width }];
    /** Rows, in spatial order. */
    this.ys = [{ index: 0, size: height }];
    /** One entry per column, keyed by the column's stable `index`. */
    this.bins = [{ filled: 0, data: [false] }];
  }

  rows() {
    return this.ys.length;
  }

  cols() {
    return this.xs.length;
  }

  /**
   * Splits row `row`, taking `size` off it for a new row inserted below.
   *
   * Every column gains a slot carrying the original row's occupancy, so both
   * halves start out matching the row they came from.
   *
   * @returns {number} the shrunken size of the original row
   */
  splitRow(row, size) {
    const { xs, ys, bins } = this;
    const newRowIndex = ys.length;
    const sourceRowIndex = ys[row].index;

    // One new slot per column. Iterating by position is safe because each bin
    // only ever copies its own value.
    for (let column = 0; column < xs.length; column++) {
      bins[column].data.push(bins[column].data[sourceRowIndex]);
    }

    ys.splice(row + 1, 0, { index: newRowIndex, size });
    ys[row].size -= size;
    return ys[row].size;
  }

  /**
   * Splits column `column`, taking `size` off it for a new column to its right.
   * The new column starts as a copy of the original's occupancy.
   *
   * @returns {number} the shrunken size of the original column
   */
  splitColumn(column, size) {
    const { xs, bins } = this;
    const newColumnIndex = xs.length;
    const sourceColumnIndex = xs[column].index;

    bins.push({
      data: bins[sourceColumnIndex].data.slice(0),
      filled: bins[sourceColumnIndex].filled,
    });

    xs.splice(column + 1, 0, { index: newColumnIndex, size });
    xs[column].size -= size;
    return xs[column].size;
  }

  isEmpty(row, column) {
    return !this.bins[this.xs[column].index].data[this.ys[row].index];
  }

  /** Total occupied height within a column. */
  totalFilled(column) {
    return this.bins[this.xs[column].index].filled;
  }

  /** Marks a rectangular block of cells occupied. */
  fillRange(fromRow, toRow, fromColumn, toColumn) {
    const { xs, ys, bins } = this;

    for (let column = fromColumn; column <= toColumn; column++) {
      const bin = bins[xs[column].index];
      for (let row = fromRow; row <= toRow; row++) {
        bin.data[ys[row].index] = true;
        bin.filled += ys[row].size;
      }
    }
  }

  width(column) {
    return this.xs[column].size;
  }

  height(row) {
    return this.ys[row].size;
  }
}

/**
 * A starting area for packing: total rectangle area inflated by a slack factor,
 * shaped to `aspectRatio`, but never narrower or shorter than the largest single
 * rectangle.
 *
 * This is only a heuristic and routinely under-provides — three 10x10 squares
 * estimate to about 18.97 square, which cannot hold two of them side by side. A
 * caller relying on `solve`'s default bounds should expect `unpacked` to be
 * non-empty and grow the area itself.
 *
 * @param {object[]} rectangles boxes in `{tl, br}` form
 * @param {number} aspectRatio width divided by height
 */
export function estimateDimensions(rectangles, aspectRatio) {
  /** Slack for the gaps first-fit packing inevitably leaves. */
  const SLACK = 1.2;

  let totalArea = 0;
  let widest = 0;
  let tallest = 0;

  for (let at = 0; at < rectangles.length; at++) {
    const width = boxes.width(rectangles[at]);
    const height = boxes.height(rectangles[at]);
    totalArea += width * height * SLACK;
    widest = Math.max(widest, width);
    tallest = Math.max(tallest, height);
  }

  const height = Math.sqrt(totalArea / aspectRatio);
  const width = height * aspectRatio;

  return boxes.create(0, Math.max(widest, width), 0, Math.max(tallest, height));
}

/** First-fit rectangle packer. */
export class Solver {
  constructor(tolerance = SMALL_EPSILON) {
    this.tolerance = tolerance;
  }

  /**
   * Places `rectangle` into the first position it fits, mutating it to its new
   * location.
   *
   * @returns {boolean} false if it does not fit anywhere in `bounds`
   */
  addRectangle(bounds, bins, rectangle) {
    const needHeight = boxes.height(rectangle);
    const needWidth = boxes.width(rectangle);

    let x = 0;
    let column = 0;
    let y = 0;
    let row = 0;

    const rowCount = bins.rows();
    const lastX = boxes.width(bounds) - needWidth;
    const boundsHeight = boxes.height(bounds);

    while (x <= lastX) {
      // Skip the column when the remaining height cannot hold the rectangle, or
      // the column is already too full for it to fit anywhere below.
      const noRoomBelow = needHeight - (boxes.height(bounds) - y) > 0;
      const columnTooFull = boundsHeight - bins.totalFilled(column) < needHeight;

      if (noRoomBelow || columnTooFull) {
        x += bins.width(column++);
        y = 0;
        row = 0;
        continue;
      }

      // Descend past occupied cells in this column.
      while (row < rowCount && !bins.isEmpty(row, column)) y += bins.height(row++);

      if (row < rowCount && needHeight - (boxes.height(bounds) - y) <= 0) {
        if (this.tryToFit(bins, row, column, needWidth, needHeight, this.tolerance)) {
          boxes.moveTo(rectangle, bounds.tl.x + x, bounds.tl.y + y);
          return true;
        }
        y += bins.height(row++);
      }
    }

    return false;
  }

  /**
   * Tests whether a `width` x `height` rectangle fits with its top-left at
   * `(row, column)`, and claims the cells if so, splitting the trailing row and
   * column to match the rectangle exactly.
   */
  tryToFit(bins, row, column, width, height, tolerance) {
    let spannedWidth = bins.width(column);
    let spannedHeight = bins.height(row);

    const columnCount = bins.cols();
    const rowCount = bins.rows();

    let lastColumn = column;
    let lastRow = row;

    // Grow the span until it covers the rectangle, failing if we run out.
    while (spannedHeight < height - tolerance) {
      if (++lastRow >= rowCount) return false;
      spannedHeight += bins.height(lastRow);
    }
    while (spannedWidth < width - tolerance) {
      if (++lastColumn >= columnCount) return false;
      spannedWidth += bins.width(lastColumn);
    }

    // Every cell in the span must be free.
    for (let c = column; c <= lastColumn; c++) {
      for (let r = row; r <= lastRow; r++) {
        if (!bins.isEmpty(r, c)) return false;
      }
    }

    // Trim the overhang so the occupied region matches the rectangle.
    const overhangWidth = spannedWidth - width;
    if (overhangWidth > tolerance) bins.splitColumn(lastColumn, overhangWidth);

    const overhangHeight = spannedHeight - height;
    if (overhangHeight > tolerance) bins.splitRow(lastRow, overhangHeight);

    bins.fillRange(row, lastRow, column, lastColumn);
    return true;
  }

  /**
   * Packs every rectangle, stopping at the first that does not fit.
   *
   * Rectangles are mutated in place to their packed positions.
   *
   * @returns {{bounds: object, bins: DynamicBins, unpacked: ArrayLike<number>}}
   *   `unpacked` holds the indices from the first failure onward
   */
  solve(rectangles, bounds = estimateDimensions(rectangles, 1)) {
    const bins = new DynamicBins(boxes.width(bounds), boxes.height(bounds));

    for (let at = 0; at < rectangles.length; at++) {
      if (!this.addRectangle(bounds, bins, rectangles[at])) {
        return {
          bounds,
          bins,
          unpacked: fillSequential(new Int32Array(rectangles.length - at), at),
        };
      }
    }

    return { bounds, bins, unpacked: [] };
  }
}

/** Namespace matching the bundle's `ol`. */
export const binPacking = {
  __proto__: null,
  DynamicBins,
  estimateDimensions,
  Solver,
};
