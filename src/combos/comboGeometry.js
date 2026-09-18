/**
 * Combo geometry: padding, glyph allowance, insets, child placement and leaf counting.
 *
 * The undamaged geometry helpers from `ex` (artifact 12425-13288). They sit interleaved in the
 * artifact with the combo *sizing* functions, which are badly corrupted and are not ported — see
 * GAPS section 5 for the per-function verdicts. These five are clean or cleanly recoverable.
 *
 * Artifact provenance:
 *
 *   `Ft` -> `comboPadding`        `Gt` -> `glyphAllowance`      `Vt` -> `padByInsets`
 *   `Ot` -> `applyChildPositions` `jt` -> `countVisibleLeaves`
 */

import { forEachValue, interpolate } from '../chart/coreUtils.js';
import { effectiveScale } from '../text/glyphSizing.js';
import { STYLE } from '../core/constants.js';

/**
 * Tightness is specified 5 (loosest) down to 0 (tightest) and maps onto a padding multiplier of
 * 1 to 6. Note the **inversion**: a lower tightness number means more padding, so the input range
 * runs downward while the output runs upward. Clamped, so values outside 0..5 saturate.
 */
const TIGHTNESS_INPUT_RANGE = [5, 0];
const TIGHTNESS_OUTPUT_RANGE = [1, 6];

// Artifact constants `F`, `G` and `M` from line 213, already named in `constants.js`.
const PADDING_BASE = STYLE.openComboFixedPadding;
const PADDING_PER_UNIT_SIZE = STYLE.openComboFractionalPaddingFactor;
const GLYPH_SIZE_FACTOR = STYLE.glyphBaseRadius;

/**
 * Padding to leave between the children of a combo.
 *
 * The base is absolute, which looks right for default-sized nodes and cramped for large ones, so a
 * proportion of the children's mean size is added. "Size" here is `(width + height) / 2` of each
 * child's bounding box — a mean of the two extents rather than either alone, so a wide flat node and
 * a tall narrow one of the same area get the same allowance.
 *
 * The mean is accumulated incrementally (`mean += (value - mean) / ++count`) rather than by summing
 * and dividing. Preserved from the artifact: it avoids a large intermediate sum, and for the counts
 * involved here the two are equivalent.
 *
 * @param {Object<string, {bb: {x1: number, y1: number, x2: number, y2: number}}>} childrenById
 * @param {number} [tightness] 0 (tightest) to 5 (loosest); omitted means no adjustment
 * @returns {number} padding in world units
 */
export function comboPadding(childrenById, tightness) {
  let meanSize = 0;
  let count = 0;

  forEachValue(childrenById, child => {
    const { x1, x2, y1, y2 } = child.bb;
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    count += 1;
    meanSize += ((width + height) / 2 - meanSize) / count;
  });

  const tightnessMultiplier = tightness !== undefined
    ? interpolate(
      tightness,
      TIGHTNESS_INPUT_RANGE[0], TIGHTNESS_INPUT_RANGE[1],
      TIGHTNESS_OUTPUT_RANGE[0], TIGHTNESS_OUTPUT_RANGE[1],
      true,
    )
    : 1;

  return (PADDING_BASE + PADDING_PER_UNIT_SIZE * meanSize) * tightnessMultiplier;
}

/**
 * Extra room a combo needs for the glyphs drawn on it.
 *
 * Glyphs scale with the combo they sit on, so their size cannot be known until the combo's inner
 * size is. The largest glyph decides the allowance; the rest fit inside it.
 *
 * The `meanRadius` handed to `effectiveScale` is `(width + height) / 4` — the mean of the two
 * extents, halved to convert a diameter to a radius. `comboScale: 1` asks for the glyph's size on a
 * fully open combo, which is the worst case and therefore the one to reserve space for.
 *
 * Rectangular combos get **double** the allowance of circular ones. A glyph on a circle sits on the
 * rim and overhangs in one direction; on a rectangle it can overhang a corner, needing room on both
 * axes.
 *
 * @param {object} deps
 * @param {Function} deps.propertyOf accumulator property reader
 * @param {string} deps.comboShape `'circle'` or `'rectangle'`
 * @param {string} comboId
 * @param {{width: number, height: number}} innerSize
 * @returns {{width: number, height: number}} extra size needed; zero when there are no glyphs
 */
export function glyphAllowance({ propertyOf, comboShape }, comboId, innerSize) {
  const comboStyle = propertyOf(comboId, 'oc') || {};
  const nodeScale = propertyOf(comboId, 'e') ?? 1;
  const allowance = { width: 0, height: 0 };

  if (!Array.isArray(comboStyle.g) || comboStyle.g.length === 0) return allowance;

  const meanRadius = (innerSize.width + innerSize.height) / 4;
  const largestGlyphScale = Math.max(
    ...comboStyle.g.map(glyph => effectiveScale(glyph, {
      e: nodeScale,
      openCombo: { meanRadius, comboScale: 1 },
    })),
  );

  allowance.width = GLYPH_SIZE_FACTOR * largestGlyphScale;
  allowance.height = GLYPH_SIZE_FACTOR * largestGlyphScale;

  if (comboShape === 'rectangle') {
    allowance.width *= 2;
    allowance.height *= 2;
  }

  return allowance;
}

/**
 * Grows a size to accommodate insets, and to meet a minimum.
 *
 * **Mutates and returns its first argument.** Preserved from the artifact, which relies on the
 * caller seeing the change; flagged because the return value makes it look pure.
 *
 * The order matters: insets are added first, and only then is the minimum applied. So a `width`
 * floor is a floor on the *final* padded width, not on the content width.
 *
 * @param {{width: number, height: number}} size mutated in place
 * @param {{top: number, right: number, bottom: number, left: number, width: number, height: number}} insets
 * @returns {{width: number, height: number}} the same object
 */
export function padByInsets(size, insets) {
  size.height += insets.top + insets.bottom;
  size.width += insets.left + insets.right;
  size.width = Math.max(size.width, insets.width);
  size.height = Math.max(size.height, insets.height);
  return size;
}

/**
 * Moves a combo's children to positions produced by a layout.
 *
 * The layout works in its own coordinate space, so each child is translated by the delta between
 * where it is and where the combo's origin plus the layout's offset puts it. `translateSubtree` is
 * used rather than assignment so that a child which is itself a combo carries its own contents.
 *
 * Asymmetric insets shift the whole arrangement: `(left - right) / 2` and `(top - bottom) / 2`
 * re-centre the children inside a combo whose padding is uneven, which happens when a combo has a
 * label along one edge.
 *
 * When `dragAnchor` is supplied, each child also records an `_offset` — its position relative to the
 * combo, adjusted by the anchor. That is what lets a drag continue to move children coherently after
 * the layout has repositioned them.
 *
 * Hidden children are skipped: they have no position worth setting.
 *
 * @param {object} deps
 * @param {object} deps.pending the combo pending-change accumulator
 * @param {string} comboId
 * @param {Object<string, {x: number, y: number}>} positions layout output, keyed by child id
 * @param {{dx: number, dy: number}|null} dragAnchor
 * @param {{left?: number, right?: number, bottom?: number, top?: number}} [insets]
 */
export function applyChildPositions(
  { pending },
  comboId,
  positions,
  dragAnchor,
  { left = 0, right = 0, bottom = 0, top = 0 } = {},
) {
  const childIds = pending.comboOf(comboId).nodeIds;
  const comboX = pending.propertyOf(comboId, 'x');
  const comboY = pending.propertyOf(comboId, 'y');

  for (let i = 0; i < childIds.length; i += 1) {
    const childId = childIds[i];
    if (pending.propertyOf(childId, 'hi')) continue;

    const childX = pending.propertyOf(childId, 'x');
    const childY = pending.propertyOf(childId, 'y');

    if (dragAnchor) {
      pending.patchItem({
        id: childId,
        _offset: {
          x: comboX - childX - dragAnchor.dx,
          y: comboY - childY - dragAnchor.dy,
        },
      });
    }

    pending.translateSubtree(
      childId,
      comboX + positions[childId].x - childX + (left - right) / 2,
      comboY + positions[childId].y - childY + (top - bottom) / 2,
    );
  }
}

/**
 * Counts the visible leaf nodes at or beneath an item.
 *
 * A combo contributes the sum of its children's counts; a plain node contributes 1 if visible and 0
 * if hidden. So an empty combo, or one whose every descendant is hidden, counts 0 — which is what
 * lets callers tell a combo that will draw as something from one that will draw as nothing.
 *
 * RECONSTRUCTION (corruption signature 10). The artifact reads:
 *
 *     e.nodeIds.reduce((t, e) => t + e.lastIndexOf("✄"), 0)
 *
 * summing **character indices** of the sub-id separator, which is meaningless as a count — indices
 * are not addends. The recursive call is the only reading that makes the accumulator, the base cases
 * and the function's own recursion on a tree consistent with one another, and it also explains why
 * this function is otherwise dead in the artifact: its only self-reference was inside the statement
 * that was destroyed.
 *
 * @param {object} deps
 * @param {object} deps.pending the combo pending-change accumulator
 * @param {string} itemId
 * @returns {number}
 */
export function countVisibleLeaves({ pending }, itemId) {
  const combo = pending.comboOf(itemId);
  if (!combo) return pending.propertyOf(itemId, 'hi') ? 0 : 1;

  return combo.nodeIds.reduce(
    (total, childId) => total + countVisibleLeaves({ pending }, childId),
    0,
  );
}
