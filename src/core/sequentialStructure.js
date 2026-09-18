/**
 * The sequential layout's coordinate driver, its level structure, and the per-node measurements both depend on.
 *
 * This is the scaffolding around the two coordinate passes. `runSequentialCoordinates` picks a horizontal strategy
 * and then runs the vertical one. `buildLevelStructure` turns a flat item/edge collection into the
 * component → level → {vertices, edges} shape that every other function in the pipeline indexes into.
 * `measureExtents` records how much room each node needs along and between levels, in the layout's own axes rather
 * than the screen's.
 *
 * Refactored from the minified bundle:
 *   Qy -> runSequentialCoordinates   Jy -> SEQUENTIAL_LAYOUT_NAME
 *   _y -> buildLevelStructure        qy -> EXTENT_READERS_BY_DIRECTION
 *   $y -> measureExtents             tb -> initialiseLevelAdjacency
 *   eb -> compactOrderPositions
 */

import { forEachValue } from '../chart/coreUtils.js';
import { defaultDummyBounds } from './layoutGeometry.js';
import { assignHorizontalCoordinates } from '../layout/layered/brandesKopf.js';
import { assignVerticalCoordinates } from '../layout/infra/sequentialVertical.js';
import { spaceAndPackComponents } from '../layout/infra/sequentialSpacing.js';

/** The name this layout is registered under. */
export const SEQUENTIAL_LAYOUT_NAME = 'sequential';

/** The horizontal mode that selects Brandes-Köpf rather than one of the plain spacing modes. */
export const ALIGNED_SPACING = 'auto';

/**
 * Assigns final x and y for a laid-out, ordered, dummy-filled graph.
 *
 * The horizontal pass is a choice of strategy: `'auto'` runs Brandes-Köpf, which aligns nodes with their
 * neighbours to straighten edges, and anything else falls through to the simpler per-level spacing modes. The
 * vertical pass is not a choice — levels are always stacked the same way — but it takes its own spacing mode,
 * which is why there are two mode parameters here.
 *
 * @param {string[]} componentKeys
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {Object<string, object>} itemsById mutated: nodes gain `x` and `y`
 * @param {number} gap
 * @param {Object<string, object>} components
 * @param {string} horizontalMode `'auto'` for Brandes-Köpf, else `'equal'` or justified
 * @param {string} verticalMode `'auto'` keeps per-level gaps
 * @param {{box: Function}} sizes
 * @param {Array<object>} edges
 * @param {number} scale
 * @returns whatever the vertical pass reports — the overall extent
 */
export function runSequentialCoordinates(
  componentKeys, byComponentAndLevel, itemsById, gap, components,
  horizontalMode, verticalMode, sizes, edges, scale,
) {
  if (horizontalMode === ALIGNED_SPACING) {
    assignHorizontalCoordinates(componentKeys, byComponentAndLevel, itemsById, gap);
  } else {
    spaceAndPackComponents(
      componentKeys, byComponentAndLevel, itemsById, gap, components, horizontalMode, sizes,
    );
  }

  return assignVerticalCoordinates(
    byComponentAndLevel, itemsById, edges, gap, verticalMode, scale,
  );
}

/**
 * Groups items and edges into `{[componentKey]: [level]: {vertices, edges}}`.
 *
 * This is the index the rest of the pipeline runs on. Levels are a dense array from 0 up to the highest level
 * seen, so intermediate levels with nothing in them still exist as empty buckets and the ordering passes can walk
 * `levels[n]` and `levels[n + 1]` without gaps.
 *
 * Only items carrying a `level` are included. **An item with no `level` is silently dropped**, which is the
 * mechanism behind the "hierarchy layout is a no-op without a level property" behaviour recorded in GAPS §5 —
 * nothing validates that levels were assigned, so an unlevelled graph produces an empty structure and every later
 * pass runs over nothing.
 *
 * Note the guard is `'level' in item`, a **presence** test rather than a usable-value one. So a *missing* level is
 * skipped quietly while a *present but unusable* one — `undefined`, `null`, negative, fractional or `NaN` —
 * reaches the dense-fill loop and throws a `TypeError`, because `levels[level]` is never created. Only
 * non-negative integers work (a numeric string is coerced). Worth knowing before building items by hand: `{}` is
 * safe, `{ level: undefined }` is not. Pinned by `tests/core-sequential-structure.mjs`.
 *
 * Edges are kept only when their endpoints sit on **adjacent** levels. An edge spanning more than one level, or
 * joining two nodes on the same level, is dropped here; the dummy phase is what turns long edges into chains of
 * adjacent ones, so by this point a surviving long edge means the dummy phase did not cover it.
 *
 * An edge running "upwards" is stored as a **reversed copy** so that every stored edge points from the shallower
 * level to the deeper one, letting the adjacency wiring below treat `id1` as parent and `id2` as child
 * unconditionally.
 *
 * PRESERVED DEVIATION (GAPS §5), two of them:
 *
 *  1. The reversed copy is built field by field — `{id, id1, id2, numLinks, level}` — so **any other property is
 *     lost**. `assignVerticalCoordinates` reads `arrowSize` off edges, so a reversed edge contributes no arrow
 *     allowance while an equivalent forward edge does. Not corrected: the field list is explicit in the artifact,
 *     not a decode artefact, and inventing a spread would change spacing on every graph with upward edges.
 *  2. The mask is applied to **vertices only**. An edge is kept even when one of its endpoints was masked out, so
 *     the adjacency wiring can reference an item that is not in any level.
 *
 * @param {Object<string, object>} itemsById each item needs `c` (component key) and `level`
 * @param {Array<object>} edges
 * @param {Object<string, boolean>} excluded ids to leave out
 */
export function buildLevelStructure(itemsById, edges, excluded) {
  const byComponentAndLevel = {};

  /** Files a value under a component and level, growing the level array to fit. */
  function add(componentKey, level, kind, value) {
    byComponentAndLevel[componentKey] = byComponentAndLevel[componentKey] || [];

    // Dense from 0, so later passes can step between neighbouring levels without holes.
    for (let at = 0; at <= level; at++) {
      byComponentAndLevel[componentKey][at] =
        byComponentAndLevel[componentKey][at] || { vertices: [], edges: [] };
    }

    byComponentAndLevel[componentKey][level][kind].push(value);
  }

  forEachValue(itemsById, (item, id) => {
    if (!('level' in item) || excluded[id]) return;
    add(item.c, item.level, 'vertices', id);
  });

  for (let at = 0; at < edges.length; at++) {
    const edge = edges[at];
    if (!('level' in edge)) continue;

    const drop = itemsById[edge.id2].level - itemsById[edge.id1].level;

    if (drop === 1) {
      add(edge.c, edge.level, 'edges', edge);
    } else if (drop === -1) {
      // Runs upwards: store a reversed copy so stored edges always point downwards.
      add(edge.c, edge.level, 'edges', {
        id: edge.id,
        id1: edge.id2,
        id2: edge.id1,
        numLinks: edge.numLinks,
        level: edge.level,
      });
    }
    // Anything else — same level, or spanning more than one — is dropped.
  }

  return byComponentAndLevel;
}

/**
 * Turns a node's bounding box into extents along and between levels, one reader per layout direction.
 *
 * The layout works in its own axes: "along a level" is the direction levels run in, and "between levels" is the
 * direction they stack. Which screen axis each corresponds to, and which way round, depends on the direction the
 * graph flows.
 *
 * For `right`/`down` the mapping is direct. For `left`/`up` the *between-levels* pair is **swapped**, because the
 * flow runs against the axis: what is visually the box's far side is the side facing the previous level. The
 * along-level pair is not swapped, so a left-flowing graph orders its levels top to bottom exactly as a
 * right-flowing one does.
 *
 * Extents are rounded **up** so a node never claims less room than it occupies.
 */
export const EXTENT_READERS_BY_DIRECTION = {
  right: (item, box) => {
    item.extentsAlongLevel = { before: Math.ceil(-box.y1), after: Math.ceil(box.y2) };
    item.extentsBetweenLevels = { before: Math.ceil(-box.x1), after: Math.ceil(box.x2) };
  },
  left: (item, box) => {
    item.extentsAlongLevel = { before: Math.ceil(-box.y1), after: Math.ceil(box.y2) };
    item.extentsBetweenLevels = { before: Math.ceil(box.x2), after: Math.ceil(-box.x1) };
  },
  up: (item, box) => {
    item.extentsAlongLevel = { before: Math.ceil(-box.x1), after: Math.ceil(box.x2) };
    item.extentsBetweenLevels = { before: Math.ceil(box.y2), after: Math.ceil(-box.y1) };
  },
  down: (item, box) => {
    item.extentsAlongLevel = { before: Math.ceil(-box.x1), after: Math.ceil(box.x2) };
    item.extentsBetweenLevels = { before: Math.ceil(-box.y1), after: Math.ceil(box.y2) };
  },
};

/**
 * Records every item's extents for the given flow direction.
 *
 * Detail level 1 — the node shape without labels or glyphs — because these extents drive node-to-node separation,
 * and letting labels push nodes apart would make spacing depend on text length.
 *
 * A node the sizer cannot measure falls back to the default dummy bounds rather than being skipped, so it still
 * has the `extentsAlongLevel`/`extentsBetweenLevels` pair every later pass reads unguarded.
 *
 * @param {Object<string, object>} itemsById mutated
 * @param {{box: Function}} sizes
 * @param {string} [direction] defaults to `'down'`
 */
export function measureExtents(itemsById, sizes, direction) {
  const readExtents = EXTENT_READERS_BY_DIRECTION[direction || 'down'];

  forEachValue(itemsById, (item) => {
    const box = sizes.box(item.id, 1);
    readExtents(item, box ?? defaultDummyBounds());
  });
}

/**
 * Resets each level's adjacency lists and rebuilds them from that level's edges.
 *
 * Every node gets `children`/`parents` (ids) and `childEdges`/`parentEdges` (the edge objects), an `orderPos`
 * giving its index within the level, and a `barycenter` of `Infinity` meaning "not yet computed" — the sentinel
 * the ordering passes test against.
 *
 * The reset-then-wire order is only safe because of an invariant established in `buildLevelStructure`: an edge is
 * filed under the level of its **deeper** endpoint. Processing level *n* therefore resets level *n*'s nodes and
 * then writes `parentEdges` onto those same nodes, plus `childEdges` onto level *n-1* nodes that were reset on the
 * previous iteration. Were edges filed under the shallower endpoint instead, each iteration would wipe the
 * `parentEdges` written by the one before it. Worth knowing before changing where edges are filed.
 *
 * @param {Array<{vertices: string[], edges: Array}>} levels
 * @param {Object<string, object>} itemsById mutated
 * @param {string} [sortKey] if given, each level's ids are sorted by this numeric property first
 */
export function initialiseLevelAdjacency(levels, itemsById, sortKey) {
  for (let at = 0; at < levels.length; at++) {
    const ids = levels[at].vertices;

    // `!== undefined` rather than truthiness, so a falsy-but-usable key such as `0` still sorts. Widening it to
    // `!= null` would be an equivalent mutant: sorting by `item[null]` gives `undefined` for every item, and a
    // NaN comparator leaves a stable sort's order untouched — exactly what skipping the sort does.
    if (sortKey !== undefined) {
      ids.sort((a, b) => itemsById[a][sortKey] - itemsById[b][sortKey]);
    }

    for (let n = 0; n < ids.length; n++) {
      const item = itemsById[ids[n]];
      item.childEdges = [];
      item.parentEdges = [];
      item.children = [];
      item.parents = [];
      // Infinity means "no barycenter yet", not "very far right".
      item.barycenter = Infinity;
      item.orderPos = n;
    }

    levels[at].edges.forEach((edge) => {
      itemsById[edge.id1].childEdges.push(edge);
      itemsById[edge.id1].children.push(edge.id2);
      itemsById[edge.id2].parentEdges.push(edge);
      itemsById[edge.id2].parents.push(edge.id1);
    });
  }
}

/**
 * Renumbers `orderPos` to match the current array order, stopping at the first uncomputed node.
 *
 * The stop is deliberate rather than a guard: the ordering passes sort a level by barycenter, and nodes with no
 * barycenter sort to the end. Renumbering them would claim positions the sort never actually decided, so they keep
 * whatever `orderPos` they had. Everything before the first `Infinity` is in a sorted prefix and can be trusted.
 *
 * @param {string[]} ids in their new order
 * @param {Object<string, object>} itemsById mutated
 */
export function compactOrderPositions(ids, itemsById) {
  for (let at = 0; at < ids.length; at++) {
    const item = itemsById[ids[at]];
    if (item.barycenter === Infinity) break;
    item.orderPos = at;
  }
}
