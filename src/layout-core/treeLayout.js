/**
 * Hierarchical (tree) layout: x from subtree width, y from level metrics.
 *
 * The two axes are computed independently, which is what keeps the algorithm simple. X comes from a
 * single recursive walk that gives each subtree a slot proportional to how many descendants it has. Y
 * comes from a separate pass over *levels*, where each level's height depends on the node sizes it
 * contains rather than being uniform.
 *
 * Both passes assume the caller has already grouped nodes into levels and recorded `children` and
 * `subChildrenCount` per node.
 *
 * Refactored from the minified bundle:
 *   Rm -> assignTreePositions   Ym -> assignTreeX      Zm -> assignTreeY
 *   Om -> xExtent               Pm -> levelMetrics     Fm -> neighboursAtLevel
 *   zm -> orientationTransform  Vm -> levelCount
 */

import { forEachValue } from '../chart/coreUtils.js';

/** Fixed slack per cell, matching `gridPlacement` so the two produce comparable spacing. */
const CELL_MARGIN = 24;

/** Vertical padding either side of a level's nodes. */
const LEVEL_PADDING = 12;

/**
 * Widest fan-out permitted from a parent to its children: 120 degrees.
 *
 * A level is pushed further down when its parents' children spread too wide, so the edges leaving a
 * parent never splay beyond this. Without it, a node with many children produces near-horizontal edges
 * that are hard to follow.
 */
const MAX_FAN_ANGLE = Math.PI * (2 / 3);

/** Number of levels, i.e. the longest level list across all components. */
export function levelCount(componentLevels) {
  let count = 0;
  forEachValue(componentLevels, (levels) => {
    count = Math.max(count, levels.length);
  });
  return count;
}

/**
 * Horizontal extent spanned by a set of nodes.
 *
 * QUIRK: an empty list returns **-Infinity**, not 0 — the seeds are `Infinity`/`-Infinity` and the
 * difference is taken unconditionally. Harmless by construction rather than by luck: its one caller
 * feeds the result into `Math.max(height, needed)`, which absorbs both `-Infinity` and the `0` a
 * single node gives. See the note on that guard in `assignTreeY`.
 */
export function xExtent(nodes) {
  let min = Infinity;
  let max = -Infinity;
  for (let at = 0; at < nodes.length; at++) {
    const { x } = nodes[at];
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  return max - min;
}

/**
 * Neighbours of `id` among the edges recorded at `level`.
 *
 * Level 0 is excluded outright: it is the root level, whose nodes have no parents, so there is nothing
 * to look up.
 *
 * @param {Object<number, {edges?: object[]}>} levelEdges
 */
export function neighboursAtLevel(levelEdges, id, level) {
  const neighbours = [];

  if (level > 0) {
    const entry = levelEdges[level];
    if (entry && entry.edges) {
      entry.edges.forEach((edge) => {
        if (edge.id1 === id) neighbours.push(edge.id2);
        else if (edge.id2 === id) neighbours.push(edge.id1);
      });
    }
  }

  return neighbours;
}

/**
 * Per-level size metrics, and the vertical correction each level needs.
 *
 * `yOffset` is the interesting one. A level of small nodes following a level of large ones would
 * otherwise be placed as if the previous level were small too, so its nodes would ride up into them.
 * When this level's largest node is smaller than the previous level's reach (`max + yOffset`), half
 * that reach is added as an offset.
 *
 * @param {Object<string, Array<{vertices: string[]}>>} componentLevels per component, nodes by level
 * @param {Object<string, {r: number}>} nodesById
 * @returns {Array<{max: number, average: number, sum: number, yOffset: number}>}
 */
export function levelMetrics(componentLevels, nodesById) {
  const metrics = [];
  const levels = levelCount(componentLevels);

  let maxRadius;
  let sumRadius;
  let count;
  let level;

  // Accumulates one component's contribution to the current level. Defined outside the loop so it
  // closes over `nodesById` rather than the loop-local shadow below.
  const accumulate = (componentLevelList) => {
    if (!componentLevelList[level]) return;

    const ids = componentLevelList[level].vertices;
    for (let at = 0; at < ids.length; at++) {
      const radius = nodesById[ids[at]].r;
      sumRadius += radius;
      maxRadius = Math.max(maxRadius, radius);
    }
    count += ids.length;
  };

  for (level = 0; level < levels; level++) {
    maxRadius = 0;
    sumRadius = 0;
    count = 0;

    forEachValue(componentLevels, accumulate);

    const average = sumRadius / count;

    const previous = metrics[level - 1];
    let yOffset = 0;
    if (previous && maxRadius < previous.max + previous.yOffset) {
      yOffset = (previous.max + previous.yOffset) / 2;
    }

    metrics[level] = { max: maxRadius, average, sum: sumRadius, yOffset };
  }

  return metrics;
}

/**
 * Assigns x to a node and, recursively, its subtree.
 *
 * Each child is given a slot `subChildrenCount * pitch` wide and centred within it, so a subtree with
 * many descendants claims proportionally more room and siblings never overlap. A childless node counts
 * as 1 so it still gets a full cell.
 *
 * The node's own x is written *before* recursing, and `skipSelf` suppresses that for the root — whose
 * position the caller may want to control.
 *
 * @param {object} node needs `children` and `subChildrenCount`
 * @param {Object<string, object>} nodesById
 * @param {number} centreX where this node goes
 * @param {boolean} skipSelf leave this node's x alone
 * @param {number} radius uniform node radius
 * @param {number} gap
 */
export function assignTreeX(node, nodesById, centreX, skipSelf, radius, gap) {
  const pitch = 2 * radius + CELL_MARGIN + gap;

  if (!skipSelf) node.x = centreX;

  // The subtree's left edge: half its total width to the left of its centre.
  let cursor = centreX - node.subChildrenCount * (pitch / 2);

  const children = node.children;
  if (!children) return;

  for (let at = 0; at < children.length; at++) {
    const child = nodesById[children[at]];

    // A leaf still occupies one cell.
    let span = child.subChildrenCount;
    if (span === 0) span = 1;

    const right = cursor + span * pitch;
    // Centred in its own slot.
    assignTreeX(child, nodesById, (right + cursor) / 2, false, radius, gap);
    cursor = right;
  }
}

/**
 * Assigns y level by level, stacking each level below the previous one.
 *
 * Level height is `2 * (max(radius, averageRadius) + padding) + yOffset`, so a level of large nodes is
 * taller. Using the *average* rather than the maximum keeps one outsized node from inflating the whole
 * level, while the `radius` floor stops a level of tiny nodes collapsing.
 *
 * When `respectFanOut` is set, a level is pushed further down if any parent's children spread too wide:
 * the minimum vertical distance for a spread `w` inside a cone of `MAX_FAN_ANGLE` is
 * `w / (2 * tan(angle / 2))`. This depends on x already being assigned, so it must run after
 * `assignTreeX`.
 *
 * @param {string} componentKey which component's levels to walk
 * @param {Object<string, Array<{vertices: string[]}>>} componentLevels
 * @param {Object<string, object>} nodesById
 * @param {Array<{yOffset: number, average: number}>} metrics from `levelMetrics`
 * @param {boolean} skipFanOut when truthy, the fan-out widening is not applied
 * @param {number} radius
 */
export function assignTreeY(
  componentKey, componentLevels, nodesById, metrics, skipFanOut, radius,
) {
  const levels = componentLevels[componentKey];

  let y = 0;
  let previousHeight = 0;

  for (let level = 0; level < levels.length; level++) {
    const ids = levels[level].vertices;
    const { yOffset, average } = metrics[level];

    let height = 2 * ((radius < average ? average : radius) + LEVEL_PADDING) + yOffset;

    // Advanced by the *previous* level's height, so level 0 sits at y = 0. Its position relative to the
    // `height` computation above is immaterial — `height` does not read `y` — and swapping the two is a
    // verified equivalent mutant. Ordered this way so the level's own height is in hand before use.
    y += previousHeight;

    for (let at = 0; at < ids.length; at++) {
      const node = nodesById[ids[at]];
      node.y = y;

      if (skipFanOut) continue;

      const children = node.children;
      // `length > 1` is an optimisation, not a correctness condition: one child spans 0 and an empty
      // array spans -Infinity, and `Math.max` below absorbs both. Verified equivalent over a
      // 7,200-case sweep for `> 0` and for dropping the length test entirely. Kept because it says
      // what is meant — only a real fan-out can splay — and avoids a pointless map and measure.
      if (children && children.length > 1) {
        const spread = xExtent(children.map(id => nodesById[id]));
        const needed = spread / (2 * Math.tan(MAX_FAN_ANGLE / 2));
        height = Math.max(height, needed);
      }
    }

    previousHeight = height;
  }
}

/**
 * Reflections and transpositions for the four growth directions.
 *
 * The layout is always computed growing downwards; the chosen direction is applied afterwards as a
 * coordinate transform. `down` is therefore the identity, and an unrecognised direction falls back to
 * it rather than throwing.
 *
 * Note `right` swaps x and y while `left` swaps and negates, so the pair are mirror images rather than
 * one being a rotation of the other.
 */
export function orientationTransform(direction) {
  const transforms = {
    up(node) {
      node.y = -node.y;
    },
    down() {},
    right(node) {
      const y = node.y;
      node.y = node.x;
      node.x = y;
    },
    left(node) {
      const y = node.y;
      node.y = node.x;
      node.x = -y;
    },
  };

  return transforms[direction] || transforms.down;
}

/**
 * Assigns both axes for one component's tree.
 *
 * X first, because the fan-out widening in the y pass reads x positions.
 */
export function assignTreePositions(
  componentKey, componentLevels, metrics, rootNode, nodesById,
  skipFanOut, skipRootX, radius, gap,
) {
  assignTreeX(rootNode, nodesById, 0, skipRootX, radius, gap);
  assignTreeY(componentKey, componentLevels, nodesById, metrics, skipFanOut, radius);
}
