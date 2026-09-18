/**
 * Vertical coordinate assignment for the sequential layout.
 *
 * Levels are stacked, and the gap between each adjacent pair is derived rather than fixed: it must clear the
 * lower extent of the level above, the upper extent of the level below, and any arrowheads arriving at the lower
 * level. So a level of tall nodes, or one whose incoming edges carry large arrows, pushes itself further from its
 * neighbour.
 *
 * A non-`auto` spacing mode then forces every gap to the largest, giving uniform level spacing at the cost of
 * some wasted space.
 *
 * Refactored from the minified bundle: `Wy` -> levelExtents, `Xy` -> gapBetweenLevels,
 * `Vy` -> assignVerticalCoordinates.
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { visitExpandingGroups } from '../../packing-core/gridArranger.js';

/**
 * Per-level vertical extents, pooled across every component.
 *
 * Pooled because the sequential layout puts all components on shared level lines — so a tall node in one component
 * pushes the levels apart for all of them. Taking the maximum is what guarantees no node overlaps the level above
 * or below regardless of which component it belongs to.
 *
 * @param {Object<string, Array<{vertices: string[]}>>} byComponentAndLevel
 * @param {Object<string, object>} itemsById
 * @returns {Array<{before: number, after: number}>} indexed by level
 */
export function levelExtents(byComponentAndLevel, itemsById) {
  const extents = [];

  forEachValue(byComponentAndLevel, (levels) => {
    levels.forEach((level, at) => {
      let { before, after } = extents[at] || { before: 0, after: 0 };

      level.vertices.forEach((id) => {
        const item = itemsById[id];
        before = Math.max(item.extentsBetweenLevels.before, before);
        after = Math.max(item.extentsBetweenLevels.after, after);
      });

      extents[at] = { before, after };
    });
  });

  return extents;
}

/**
 * The gap needed between level `level - 1` and `level`.
 *
 * Three contributions: how far the upper level reaches down, how far the lower level reaches up, and a clearance
 * that is the greater of the caller's base gap and whatever the arrowheads arriving at this level require.
 *
 * Taking the maximum rather than the sum means the base gap doubles as a floor — arrowheads only widen the gap
 * when they need more room than the caller already asked for.
 *
 * @param {number} level
 * @param {number} baseGap
 * @param {Array<{before: number, after: number}>} extents
 * @param {Object<number, number>} arrowAllowance by level
 */
export function gapBetweenLevels(level, baseGap, extents, arrowAllowance) {
  const arrows = arrowAllowance[level] || 0;
  return extents[level - 1].after + extents[level].before + Math.max(baseGap, arrows);
}

/**
 * Assigns `y` to every node, and reports the gap used between each level pair.
 *
 * Arrowhead allowance is twice the arrow size, since an arrow needs room at both ends of the gap it crosses.
 *
 * Group members are reached through `visitExpandingGroups`, so a grouped pseudo-node distributes the level's y to
 * its members. Each node's own `offsetFromLevel` is added, which is what lets a group's members sit at different
 * heights within one level.
 *
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {Object<string, object>} itemsById mutated: nodes gain `y`
 * @param {Array<{level: number, arrowSize?: number}>} edges
 * @param {number} baseGap
 * @param {string} spacingMode `'auto'` keeps per-level gaps; anything else makes them uniform
 * @param {number} scale
 * @returns {number[]} the gap used below each level
 */
export function assignVerticalCoordinates(
  byComponentAndLevel, itemsById, edges, baseGap, spacingMode, scale,
) {
  /** The y of the level currently being placed. Held here so the visitor can close over it. */
  let levelY;

  const place = (item) => {
    item.y = levelY + (item.offsetFromLevel || 0);
  };

  /** Twice each level's largest arriving arrow, since an arrow needs room at both ends. */
  const arrowAllowance = {};
  edges.forEach((edge) => {
    const level = edge.level;
    const arrowSize = edge.arrowSize || 0;
    arrowAllowance[level] = Math.max(arrowAllowance[level] || 0, 2 * arrowSize);
  });

  const extents = levelExtents(byComponentAndLevel, itemsById);

  /*
   * One gap per adjacent pair, hence `length - 1`.
   *
   * DEVIATION PRESERVED (GAPS.md §5): `baseGap` is applied twice — once inside `gapBetweenLevels` as the floor
   * against the arrow allowance, and again here as an additive term. So the base gap contributes to the spacing
   * twice over. Left as found: it is consistent across every gap, so it reads as a scale choice rather than an
   * error, and changing it would alter the spacing of every sequential chart.
   */
  const gaps = Array.from({ length: extents.length - 1 }, (_unused, at) => {
    const needed = gapBetweenLevels(at + 1, baseGap, extents, arrowAllowance);
    return (baseGap + needed) * scale;
  });

  // Anything but `auto` forces uniform spacing, at the cost of space below the shallower levels.
  if (spacingMode !== 'auto') {
    const widest = Math.max(...gaps);
    for (let at = 0; at < gaps.length; at++) gaps[at] = widest;
  }

  forEachValue(byComponentAndLevel, (levels) => {
    levelY = 0;
    for (let at = 0; at < levels.length; at++) {
      visitExpandingGroups(levels[at].vertices, itemsById, place);
      /*
       * `gaps` is one shorter than `levels`, so the final iteration adds `undefined` and leaves `levelY` NaN.
       * Harmless — nothing is placed afterwards — and preserved. See GAPS.md §5.
       */
      levelY += gaps[at];
    }
  });

  return gaps;
}
