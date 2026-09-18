/**
 * Shape lists and the anchor transforms that position them.
 *
 * A chart item (node, link, label) accumulates the primitive shapes that draw it
 * into a `ShapeList`. Alongside them the list holds up to three *anchors* — a
 * position plus a rotation — stored not on the list but in a shared buffer, so all
 * items' anchors sit in one contiguous typed array the renderer can hand to the
 * GPU without copying.
 *
 * `positionIndex` maps anchor slot -> offset in that buffer, and each anchor
 * occupies three floats: `x`, `y`, `angle`.
 *
 * The transform helpers convert shape-local coordinates into world coordinates by
 * rotating about the anchor and then translating to it. They write into a
 * caller-supplied output array rather than returning an object, because they run
 * per shape per frame and allocating there would dominate the cost.
 *
 * Refactored from the minified bundle:
 *   Id -> createShapeList        Ed -> transformPointByAnchor
 *   kd -> transformRectByAnchor  Cd -> transformSegmentByAnchor
 *   Bd -> isOutsideViewport
 */

/**
 * Floats per anchor: x, y, angle.
 *
 * DEAD CONSTANT, kept as documentation. Nothing in this module reads it -- every anchor
 * access below hardcodes the layout as `offset`, `offset + 1`, `offset + 2`. It also
 * duplicates the exported `FLOATS_PER_ANCHOR` in `anchorBuffer.js`, which is the one that
 * actually drives allocation. Left in place rather than deleted because it records the
 * layout those hardcoded offsets assume, and because removing it would be a change to the
 * artifact's structure rather than a fix to a defect. Flagged, not silently altered.
 */
const FLOATS_PER_ANCHOR = 3;

/** An unassigned anchor slot. */
const NO_ANCHOR = -1;

/**
 * A growable list of shapes for one item, plus its anchors.
 *
 * The list doubles as a cursor. `add` appends *and* advances the read position, so
 * a caller can build and walk the list in one pass; `goToBeginning` rewinds
 * without discarding, which is what lets the same shapes be re-read for hit
 * testing after being drawn.
 *
 * `reset` clears the count rather than the backing array, so the slots are reused
 * on the next frame instead of being reallocated.
 *
 * @param {{getUsedSize: () => number, add: () => void, getData: () => ArrayLike<number>}}
 *   anchorBuffer shared storage for every item's anchors
 */
export function createShapeList(anchorBuffer) {
  let count = 0;
  let cursor = 0;
  const shapes = [];

  const list = {
    /** Whether this list contributes to the background layer. */
    bg: false,
    /** Whether this list contributes glyphs. */
    gh: false,
    anchorBuffer,
    /**
     * Shape count as of the last mutation. The renderer compares it against its
     * own record to know whether anything changed.
     */
    dirty: 0,
    positionIndex: [NO_ANCHOR, NO_ANCHOR, NO_ANCHOR],
    hiddenByGenerator: false,
    isHitTested: true,

    /** Rewinds the read cursor, keeping the shapes. */
    goToBeginning: () => {
      cursor = 0;
    },

    /** Empties the list for reuse. Anchors are deliberately kept. */
    reset: () => {
      count = 0;
      cursor = 0;
      list.hiddenByGenerator = false;
    },

    getNext: () => shapes[cursor++],

    getPrevious: () => (cursor > 0 ? shapes[cursor - 1] : null),

    add: shape => {
      shapes[count++] = shape;
      list.dirty = count;
      // Keeps the cursor level with the write position, so interleaved
      // add-then-read sees the shape just added as "previous".
      cursor++;
    },

    forEach: visit => {
      for (let at = 0; at < count; at++) visit(shapes[at]);
    },

    /**
     * Sets an anchor, reserving space in the shared buffer on first use.
     *
     * @param {number} slot which of the three anchors
     */
    setAnchorPosition: (x, y, angle, slot) => {
      let offset = list.positionIndex[slot];

      if (offset === NO_ANCHOR) {
        offset = anchorBuffer.getUsedSize();
        list.positionIndex[slot] = offset;
        anchorBuffer.add();
      }

      const data = anchorBuffer.getData();
      data[offset] = x;
      data[offset + 1] = y;
      data[offset + 2] = angle;
      list.dirty = count;
    },

    getAnchorPosition: slot => {
      const offset = list.positionIndex[slot];
      const data = list.anchorBuffer.getData();
      return { x: data[offset], y: data[offset + 1] };
    },

    getAnchorAngle: slot => {
      const offset = list.positionIndex[slot];
      return list.anchorBuffer.getData()[offset + 2];
    },
  };

  return list;
}

/**
 * Transforms one point from shape-local into world coordinates.
 *
 * Writes `[x, y, angle]`. The angle is passed through so the caller can orient
 * whatever it draws to match the anchor.
 *
 * DOCUMENTATION CORRECTION: the trig is taken of `-angle`, but the matrix it is
 * substituted into is also transposed relative to the usual form, so the two sign
 * flips cancel and **the net rotation is by `+angle`**. Concretely, `(1, 0)` maps to
 * `(cos angle, sin angle)`. An earlier pass described this as "rotation by -angle",
 * reading the trig call and not the matrix; that was wrong and is corrected here.
 * (Verified numerically in `core-anchor-transforms.mjs`.)
 *
 * Rotation is skipped entirely when the angle is zero, which is the common case and
 * avoids two trig calls per shape.
 *
 * With no anchor, the point is returned unchanged with an angle of 0.
 *
 * @param {number[]} out length >= 3, written in place
 * @param {number} slot anchor slot, or -1 for none
 */
export function transformPointByAnchor(out, x, y, shapeList, slot) {
  out[0] = x;
  out[1] = y;
  out[2] = 0;

  if (slot <= NO_ANCHOR) return;

  const offset = shapeList.positionIndex[slot];
  if (offset <= NO_ANCHOR) return;

  const data = shapeList.anchorBuffer.getData();
  const angle = data[offset + 2];

  if (angle) {
    const sin = Math.sin(-angle);
    const cos = Math.cos(-angle);
    out[0] = x * cos + y * sin;
    out[1] = y * cos - x * sin;
  }

  out[0] += data[offset];
  out[1] += data[offset + 1];
  out[2] = angle;
}

/**
 * Transforms an axis-aligned rectangle into world coordinates as four corners.
 *
 * Writes eight values — `[x,y]` for top-left, top-right, bottom-left,
 * bottom-right. Corners rather than bounds, because a rotated rectangle is no
 * longer axis-aligned and cannot be described by two points.
 *
 * @param {number[]} out length >= 8, written in place
 */
export function transformRectByAnchor(out, x1, y1, x2, y2, shapeList, slot) {
  out[0] = x1;
  out[1] = y1;
  out[2] = x2;
  out[3] = y1;
  out[4] = x1;
  out[5] = y2;
  out[6] = x2;
  out[7] = y2;

  if (slot <= NO_ANCHOR) return;

  const offset = shapeList.positionIndex[slot];
  if (offset <= NO_ANCHOR) return;

  const data = shapeList.anchorBuffer.getData();
  const anchorX = data[offset];
  const anchorY = data[offset + 1];
  const angle = data[offset + 2];

  if (angle) {
    const sin = Math.sin(-angle);
    const cos = Math.cos(-angle);
    out[0] = x1 * cos + y1 * sin;
    out[1] = y1 * cos - x1 * sin;
    out[2] = x2 * cos + y1 * sin;
    out[3] = y1 * cos - x2 * sin;
    out[4] = x1 * cos + y2 * sin;
    out[5] = y2 * cos - x1 * sin;
    out[6] = x2 * cos + y2 * sin;
    out[7] = y2 * cos - x2 * sin;
  }

  for (let at = 0; at < 8; at += 2) {
    out[at] += anchorX;
    out[at + 1] += anchorY;
  }
}

/**
 * Translates a line segment to its anchor and reports the anchor's angle.
 *
 * Writes `[x1, y1, x2, y2, angle]`.
 *
 * PRESERVED DEVIATION (GAPS.md §5): unlike the point and rectangle versions, this
 * does **not** rotate. It only translates, and hands the angle back in `out[4]`.
 * That is consistent across the whole function rather than a damaged branch, so
 * the callers presumably rotate segments themselves — a stroked line's rotation
 * usually has to be combined with its width and cap geometry. Adding a rotation
 * here would double-apply it.
 *
 * @param {number[]} out length >= 5, written in place
 */
export function transformSegmentByAnchor(out, x1, y1, x2, y2, shapeList, slot) {
  out[0] = x1;
  out[1] = y1;
  out[2] = x2;
  out[3] = y2;
  out[4] = 0;

  if (slot <= NO_ANCHOR) return;

  const offset = shapeList.positionIndex[slot];
  if (offset <= NO_ANCHOR) return;

  const data = shapeList.anchorBuffer.getData();
  const anchorX = data[offset];
  const anchorY = data[offset + 1];

  out[0] += anchorX;
  out[1] += anchorY;
  out[2] += anchorX;
  out[3] += anchorY;
  out[4] = data[offset + 2];
}

/**
 * Whether a segment lies wholly outside the viewport and can be skipped.
 *
 * `lineWidth` is halved and used as a margin on every side, because a stroke
 * straddles its path — a line exactly on the edge is still half visible.
 *
 * Conservative by design: it tests each edge independently, so a segment crossing
 * a corner diagonally is reported as visible even when it is not. A false
 * "visible" costs one wasted draw; a false "hidden" drops something the user
 * should see.
 *
 * @param {{scale: (n: number) => number, width: () => number, height: () => number}}
 *   viewport
 * @returns {boolean} true when it is safe not to draw
 */
export function isOutsideViewport(x1, y1, x2, y2, lineWidth, viewport) {
  const margin = lineWidth / 2;
  const right = viewport.scale(viewport.width());
  const bottom = viewport.scale(viewport.height());

  const offLeft = x1 + margin < 0 && x2 + margin < 0;
  const offTop = y1 + margin < 0 && y2 + margin < 0;
  const offRight = x1 - margin > right && x2 - margin > right;
  const offBottom = y1 - margin > bottom && y2 - margin > bottom;

  return offLeft || offTop || offRight || offBottom;
}
