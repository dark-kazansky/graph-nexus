/**
 * Collapsing several nodes into one pseudo-node for the layout to treat as a unit.
 *
 * Nodes that should stay together — a combo's children, or a set the caller has grouped — are arranged among
 * themselves once, measured, and then presented to the layout as a **single node** carrying those relative
 * positions. The layout then places one thing instead of many, and the members are restored afterwards at
 * their recorded offsets.
 *
 * The measurement is deliberately asymmetric. A group sits *on* a level, so its extent **along** the level
 * behaves like a width and is reported symmetrically, while its extent **between** levels is measured from
 * the level line itself and may be lopsided — a group whose members hang mostly below the line needs more
 * room below than above.
 *
 * Refactored from the minified bundle: `Ey` -> arrangeGroupMembers, `ky` -> createGroupNode.
 */

import { forEachValue } from '../chart/coreUtils.js';
import { translateBox, unionBoxList } from '../geometry/geometry.js';
import { defaultDummyBounds } from '../layout-core/layoutGeometry.js';
import { createGridArranger } from '../packing-core/gridArranger.js';

/** Groups of at least this many members may be squared off rather than laid in a line. */
const MIN_MEMBERS_TO_SQUARE = 4;

/** Padding proportion for the group's internal arrangement: none — spacing is all from the base. */
const GROUP_PADDING_PROPORTION = 0;

/** A group's own padding is a third of the layout's when both a divisor and a base are given. */
const GROUP_PADDING_DIVISOR = 3;

/** Bounding box of positioned items, each box translated onto its own position first. */
function boundsOfPositioned(items) {
  const boxes = [];
  const collect = item => boxes.push(translateBox(item.bb, item.x, item.y));

  if (Array.isArray(items)) items.forEach(collect); else forEachValue(items, collect);

  return unionBoxList(boxes);
}

/**
 * Arranges a group's members and measures the result.
 *
 * The aspect ratio is chosen to keep the group compact along the level:
 *
 *   `count >= 4` **and** squaring allowed — 1, a square block
 *   along the x axis — `count`, i.e. a single wide row
 *   along the y axis — `1 / count`, a single tall column
 *
 * So by default a group forms one line *across* the level rather than stacking between levels, because
 * stacking would force the levels apart.
 *
 * Each member records `offsetFromLevel`, its distance from the level line, rebased so the shallowest member
 * sits at zero. Note the rebase minimum starts at 0 rather than at the first value, so a group entirely on
 * one side of the origin is measured from the origin instead of from itself.
 *
 * @param {string[]} ids members
 * @param {Object<string, object>} itemsById mutated: members gain `offsetFromLevel`
 * @param {{box: Function}} sizes `box(id, detail)`
 * @param {{arrange: Function}} arranger
 * @param {'x'|'y'} levelAxis the axis running along a level
 * @param {boolean} allowSquare
 * @returns {{lc: number, positions: number[], extentsAlongLevel: object, extentsBetweenLevels: object}}
 */
export function arrangeGroupMembers(ids, itemsById, sizes, arranger, levelAxis, allowSquare) {
  const alongX = levelAxis === 'x';

  const members = [];
  let totalLinkCount = 0;

  ids.forEach((id) => {
    const item = itemsById[id];
    const box = sizes.box(item.id, 1) ?? defaultDummyBounds();
    members.push({ id: item.id, x: item.x, y: item.y, bb: box });
    totalLinkCount += item.lc;
  });

  const count = ids.length;
  let aspectRatio;
  if (count >= MIN_MEMBERS_TO_SQUARE && allowSquare) aspectRatio = 1;
  else aspectRatio = alongX ? count : 1 / count;

  // preferRows when the level runs vertically, so the grid resolves the dimension that matters first.
  const arranged = arranger.arrange(members, 'auto', aspectRatio, !alongX);

  /** The axis perpendicular to the level, i.e. the direction that separates levels. */
  const crossAxis = alongX ? 'y' : 'x';

  const crossOrigin = arranged.reduce((lowest, item) => Math.min(lowest, item[crossAxis]), 0);

  const positions = arranged.map((item) => {
    itemsById[item.id].offsetFromLevel = item[crossAxis] - crossOrigin;
    return item[levelAxis];
  });

  const bounds = boundsOfPositioned(arranged);

  if (!bounds) {
    return {
      lc: totalLinkCount,
      positions,
      extentsAlongLevel: { before: 0, after: 0 },
      extentsBetweenLevels: { before: 0, after: 0 },
    };
  }

  const { x1, y1, x2, y2 } = bounds;

  let extentsAlongLevel;
  let extentsBetweenLevels;

  if (alongX) {
    // Along the level: symmetric, half the width either side of centre.
    const half = (x2 - x1) / 2;
    extentsAlongLevel = { before: half, after: half };
    // Between levels: measured from the rebase origin, so it can be lopsided.
    extentsBetweenLevels = { before: crossOrigin - y1, after: y2 - crossOrigin };
  } else {
    const half = (y2 - y1) / 2;
    extentsAlongLevel = { before: half, after: half };
    extentsBetweenLevels = { before: crossOrigin - x1, after: x2 - crossOrigin };
  }

  return { lc: totalLinkCount, positions, extentsAlongLevel, extentsBetweenLevels };
}

/**
 * Builds the single pseudo-node that stands in for a group.
 *
 * Its position is the **mean** of its members' positions, so collapsing does not move the group as a whole.
 * Its radius is the diagonal of its two largest extents, giving the layout a circle that encloses the block
 * — a group's repulsion then accounts for its real footprint rather than a point.
 *
 * CORRUPTION FIXED (GAPS.md §2k). The artifact reads `const d = n.arrange;`, then uses `d.c`, `d.level` and
 * `d.col`. `n` is the item dictionary, so `n.arrange` is `undefined` unless some node happens to be called
 * `arrange`, and `d.c` throws immediately — this function could never have run.
 *
 * `"arrange"` decodes to `e[0]`, and `e` is the member id list, so the intended expression is `n[e[0]]`: the
 * **first member**, from which the pseudo-node inherits its component, level and column. That is the same
 * `obj[array[0]]` -> `obj.<literal>` collapse as bundle line 9954, and it was flagged in advance by
 * `npm run audit:propnames`.
 *
 * @param {string} id for the pseudo-node
 * @param {string[]} memberIds
 * @param {Object<string, object>} itemsById
 * @param {object} sizes
 * @param {'x'|'y'} levelAxis
 * @param {boolean} allowSquare
 * @param {number} [padding] base padding for the internal arrangement
 */
export function createGroupNode(
  id, memberIds, itemsById, sizes, levelAxis, allowSquare, padding,
) {
  // A grouped block is packed tighter than the surrounding layout: a third of the padding when both a
  // squaring allowance and a base padding are supplied.
  const arranger = createGridArranger(
    allowSquare && padding ? padding / GROUP_PADDING_DIVISOR : padding,
    GROUP_PADDING_PROPORTION,
  );

  const arranged = arrangeGroupMembers(
    memberIds, itemsById, sizes, arranger, levelAxis, allowSquare,
  );

  let sumY = 0;
  let sumX = 0;
  memberIds.forEach((memberId) => {
    sumX += itemsById[memberId].x;
    sumY += itemsById[memberId].y;
  });
  const meanY = sumY / memberIds.length;
  const meanX = sumX / memberIds.length;

  // Hierarchy attributes are inherited from the first member; every member shares them by construction.
  const first = itemsById[memberIds[0]];

  const widestAlong = Math.max(
    arranged.extentsAlongLevel.before, arranged.extentsAlongLevel.after,
  );
  const widestBetween = Math.max(
    arranged.extentsBetweenLevels.before, arranged.extentsBetweenLevels.after,
  );

  return {
    id,
    c: first.c,
    x: meanX,
    y: meanY,
    fixed: false,
    lc: arranged.lc,
    level: first.level,
    col: first.col,
    group: { ids: memberIds, positions: arranged.positions },
    extentsAlongLevel: arranged.extentsAlongLevel,
    extentsBetweenLevels: arranged.extentsBetweenLevels,
    // Floored away from zero so a degenerate group still has a usable radius.
    r: Math.max(0.0001, Math.sqrt(widestAlong * widestAlong + widestBetween * widestBetween)),
  };
}
