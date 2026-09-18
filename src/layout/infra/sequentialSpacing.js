/**
 * Simple horizontal spacing modes for the sequential layout, and the component packer.
 *
 * These are the alternatives to Brandes-Köpf. Where that method aligns nodes with their neighbours to straighten
 * edges, these two ignore the graph structure entirely and space each level on its own terms:
 *
 *   **equal** — every node gets its own extents plus a fixed gap, and the level is then centred. Levels of
 *   different sizes therefore have different widths.
 *
 *   **justified** (the default) — the widest level sets a target width and every other level distributes its slack
 *   evenly between its nodes, so all levels span the same width. Straight edges are sacrificed for a tidy
 *   rectangle.
 *
 * Refactored from the minified bundle:
 *   Uy -> distributeGroupPosition   Ky -> spaceLevelsEqually
 *   Hy -> spaceLevelsJustified      jy -> spaceAndPackComponents
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { unionBoxList } from '../../geometry/geometry.js';
import { DUMMY_ID_PREFIX } from '../../layout-core/layoutGeometry.js';
import { visitExpandingGroups } from '../../packing-core/gridArranger.js';
import { vertexBoxes } from '../../layout-core/organicLayout.js';

/** Matches the synthetic ids created by the dummy phase. */
const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/** Dummies are not positioned by these modes — only real nodes occupy space on a level. */
const isDummy = item => DUMMY_ID_PATTERN.test(item.id);

/** Pushes a grouped pseudo-node's x out to its members, at their recorded offsets. */
export function distributeGroupPosition(itemsById, { group, x }) {
  group.ids.forEach((memberId, at) => {
    itemsById[memberId].x = x + group.positions[at];
  });
}

/**
 * Lays each level out at its natural width, then centres it.
 *
 * Nodes are placed left to right, each occupying its own `before`/`after` extents with `gap` between them. The
 * level is then shifted left by half its total width so it straddles the origin.
 *
 * Note the centring subtracts `gap` from the running total first: the running position has a trailing gap added
 * after the last node, which is not part of the level's actual width.
 *
 * @param {Array<{vertices: string[]}>} levels
 * @param {Object<string, object>} itemsById mutated: nodes gain `x`
 * @param {number} gap
 */
export function spaceLevelsEqually(levels, itemsById, gap) {
  for (let at = 0; at < levels.length; at++) {
    const ids = levels[at].vertices;

    let cursor = 0;

    ids.forEach((id) => {
      const item = itemsById[id];

      if (!isDummy(item)) {
        cursor += item.extentsAlongLevel.before;
        item.x = cursor;
        cursor += item.extentsAlongLevel.after + gap;
      }

      // Outside the dummy guard, so a grouped node always propagates — though a dummy never has a group.
      if (item.group) distributeGroupPosition(itemsById, item);
    });

    // The trailing gap after the last node is not part of the width.
    const halfWidth = (cursor - gap) / 2;

    // Expanding groups so members shift with their pseudo-node, and dummies move too.
    visitExpandingGroups(ids, itemsById, (item) => {
      item.x -= halfWidth;
    });
  }
}

/**
 * Makes every level span the same width by distributing slack between its nodes.
 *
 * Two passes. The first measures each level's total node width and node count, and derives the target width from
 * the widest level — its nodes plus the minimum gaps between them. The second spreads each level's surplus evenly
 * across its internal gaps.
 *
 * A level with a **single** node cannot distribute anything, so it is centred on the target width instead. That is
 * the only place the target is used directly rather than as a budget.
 *
 * @param {Array<{vertices: string[]}>} levels
 * @param {Object<string, object>} itemsById mutated
 * @param {number} gap minimum gap, used to derive the target
 */
export function spaceLevelsJustified(levels, itemsById, gap) {
  /** Combined node width per level, excluding gaps. */
  const nodeWidths = [];
  /** Real node count per level. */
  const counts = [];

  let targetWidth = 0;

  for (let at = 0; at < levels.length; at++) {
    const ids = levels[at].vertices;
    nodeWidths[at] = 0;
    counts[at] = 0;

    ids.forEach((id) => {
      const item = itemsById[id];
      if (isDummy(item)) return;
      nodeWidths[at] += item.extentsAlongLevel.before + item.extentsAlongLevel.after;
      counts[at]++;
    });

    // This level's minimum width: its nodes plus a gap between each adjacent pair.
    const minimumWidth = nodeWidths[at] + gap * (counts[at] - 1);
    targetWidth = Math.max(targetWidth, minimumWidth);
  }

  for (let at = 0; at < levels.length; at++) {
    const ids = levels[at].vertices;

    if (counts[at] > 1) {
      // Slack shared across the internal gaps.
      const spread = (targetWidth - nodeWidths[at]) / (counts[at] - 1);
      let cursor = 0;

      ids.forEach((id) => {
        const item = itemsById[id];

        if (!isDummy(item)) {
          cursor += item.extentsAlongLevel.before;
          item.x = cursor;
          cursor += item.extentsAlongLevel.after + spread;
        }

        if (item.group) distributeGroupPosition(itemsById, item);
      });
    } else {
      // A lone node has no gaps to widen, so it is simply centred on the target.
      for (let n = 0; n < ids.length; n++) {
        const item = itemsById[ids[n]];
        if (isDummy(item)) continue;
        item.x = targetWidth / 2;
        if (item.group) distributeGroupPosition(itemsById, item);
      }
    }
  }
}

/**
 * Spaces every component's levels, then packs the components side by side.
 *
 * Each component is laid out independently and then shifted so its left edge sits just right of the previous
 * component's right edge, with `gap` between them. Components are packed in the order given.
 *
 * CORRUPTION FIXED (GAPS.md §2o). The artifact reads `r(e[t], [])`, where `r` is the **mode string** — tested as
 * `'equal' === r` two lines above. Two independent proofs:
 *
 *  1. The selected placer, held in the local `a`, is **otherwise never called**, so neither spacing mode would ever
 *     have run.
 *  2. A `const r` is declared *later in the same block*, putting `r` in its temporal dead zone at the point of the
 *     call — so this was a `ReferenceError: Cannot access 'r' before initialization`, not merely a call on a
 *     string. The seventh confirmed hard failure in the layout pipeline.
 *
 * Per the established pattern the **first argument survived**; the remaining two are `itemsById` and the gap, which
 * are the only other values in scope and are otherwise unused by this function.
 *
 * @param {string[]} componentKeys packing order
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {Object<string, object>} itemsById
 * @param {number} gap both the within-level gap and the gap between components
 * @param {Array} components for measuring each component's extent
 * @param {string} mode `'equal'` or anything else for justified
 * @param {{box: Function}} sizes
 */
export function spaceAndPackComponents(
  componentKeys, byComponentAndLevel, itemsById, gap, components, mode, sizes,
) {
  const placeLevels = mode === 'equal' ? spaceLevelsEqually : spaceLevelsJustified;

  let cursor = 0;

  componentKeys.forEach((componentKey) => {
    placeLevels(byComponentAndLevel[componentKey], itemsById, gap);

    const vertices = components[componentKey].vertices;
    const bounds = unionBoxList(vertexBoxes(vertices, sizes.box));
    if (!bounds) return;

    // Shift so this component's left edge lands at the cursor.
    cursor -= bounds.x1;
    forEachValue(vertices, (item) => {
      item.x += cursor;
    });
    cursor += bounds.x2 + gap;
  });
}
