/**
 * Translating chart items into the property bags the layout engine reads.
 *
 * The layout engine does not know about nodes or links. It works on integer vertex indices and
 * **property bags** — flat, index-addressed arrays, one per property. So every layout run starts by
 * projecting the chart's items through the vertex map into that form.
 *
 * Refactored from the minified bundle:
 *   Gp/zp/Vp constants   Xp -> buildLayoutProperties   Wp -> buildFixedGroupProperties
 */

import { toIdLookup } from '../chart/coreUtils.js';
import { createUniformBox } from '../geometry/geometry.js';
import { center } from '../geometry/box.js';
import { boundsOfPoints } from '../geometry/delaunay.js';
import { fromArray } from '../core/lazyIterators.js';
import { buildPropertyBagFrom } from '../core/propertyBags.js';
import { LayoutProperty } from './layoutCommon.js';
import { analysisProps } from '../items/lens.js';

/**
 * Padding used when a layout packs disconnected components.
 *
 * Proportional to the content with absolute bounds either side, so packing stays sensible for a
 * handful of tiny components and for hundreds of large ones alike.
 */
export const PACKING_PADDING = { proportion: 0.12, min: 20, max: 200 };

/** Base scale for the lens layout. */
export const LENS_BASE = 42;

/**
 * Fallback size for an item the sizer cannot measure.
 *
 * Deliberately tiny rather than zero: a genuinely zero-sized vertex makes overlap-removal and
 * packing degenerate, since there is no separation to solve for.
 */
const FALLBACK_EXTENT = 0.5;

/** Speed 0 pins a vertex in place; 1 lets the layout move it freely. */
const PINNED = 0;
const FREE = 1;

/**
 * Builds the property bag for a layout run.
 *
 * Three different size properties are supplied because different layouts need different notions of
 * "how big is this":
 *
 *   `boundingBox`     level-2 box — the full extent including labels, for overlap removal
 *   `boundingCircle`  level-2 circle — the same extent as a circle, for packing
 *   `circumcircle`    level-1 circle — the node body only, for force-directed repulsion
 *   `radius`          the body radius as a scalar
 *
 * `position2d` maps each item to *itself*, which looks odd but is deliberate: an item already has
 * `x` and `y`, so the item object doubles as its own position record and no copy is made. The layout
 * then writes positions back through the same reference.
 *
 * @param {object} analysisGraph carries `nodeList`, `vertexMap` and `staticGraph`
 * @param {object} sizes provides `box`, `circle` and `bodyRadius` per id
 * @param {?object} fixed `{ nodeIds, absolute }` — nodes the caller wants held still
 * @param {object} [groups] optional group assignment property
 */
export function buildLayoutProperties(analysisGraph, sizes, fixed, groups) {
  const fixedLookup = toIdLookup(fixed ? fixed.nodeIds : []);
  const { vertexMap, nodeList, staticGraph } = analysisGraph;

  const properties = buildPropertyBagFrom(
    // Each item is labelled with its vertex index, which is what the bag is addressed by.
    fromArray(nodeList, item => [vertexMap.getUniqueInverse(item.id), item]),
    {
      [LayoutProperty.position2d]: item => item,

      [LayoutProperty.boundingBox]: (item) => {
        const box = sizes.box(item.id, 2) ?? createUniformBox(FALLBACK_EXTENT);
        // The sizer speaks x1/y1/x2/y2; the layout engine speaks tl/br.
        return { tl: { x: box.x1, y: box.y1 }, br: { x: box.x2, y: box.y2 } };
      },

      [LayoutProperty.boundingCircle]: item =>
        sizes.circle(item.id, 2) ?? { x: 0, y: 0, r: FALLBACK_EXTENT },

      [LayoutProperty.circumcircle]: item =>
        sizes.circle(item.id, 1) ?? { x: 0, y: 0, r: FALLBACK_EXTENT },

      [LayoutProperty.radius]: item => sizes.bodyRadius(item.id),

      // Pinning is expressed as zero speed rather than a separate flag, so every layout honours it
      // without needing to know what "fixed" means.
      [LayoutProperty.speed]: item => (fixedLookup[item.id] !== undefined ? PINNED : FREE),
    },
  );

  if (groups) properties[LayoutProperty.group] = groups;

  // Derives whatever else the engine needs from the graph structure — degrees, components and so on.
  const withAnalysis = analysisProps(staticGraph, properties);

  /*
   * `absolute` means the fixed nodes should hold their real world positions, not merely stay still
   * relative to each other. That is expressed by pinning their *groups* to the centroid of where
   * those nodes currently are, so the layout cannot drift the group as a whole.
   */
  const groupPinning = fixed && fixed.absolute
    ? buildFixedGroupProperties(
      analysisGraph,
      withAnalysis[LayoutProperty.position2d],
      withAnalysis[LayoutProperty.group],
      fixed.nodeIds,
    )
    : {};

  return Object.assign(withAnalysis, groupPinning);
}

/**
 * Pins each group that contains a fixed node to the centre of those nodes' current positions.
 *
 * The centre is the middle of the *bounding box* of the fixed positions, not their mean. That
 * matters when the fixed nodes are unevenly distributed: a mean would be pulled towards whichever
 * side has more of them, whereas the box centre reflects the space they occupy.
 *
 * Groups with no fixed node get `groupCenter: null` and `groupSpeed: 1`, i.e. free to move — which is
 * why those defaults, not the pinned values, are the fallbacks.
 *
 * Note the bag is sized by **vertex** count while being addressed by **group** id. That is safe
 * rather than a mistake: group ids are themselves vertex indices, so they cannot exceed the vertex
 * count. It over-allocates for a graph with few groups, and is preserved as found.
 *
 * @param {number[]|string[]} fixedNodeIds
 */
export function buildFixedGroupProperties({ vertexMap }, positions, groupOf, fixedNodeIds) {
  const vertexCount = vertexMap.size;

  const positionsByGroup = new Map();
  const groupsSeen = [];

  for (let at = 0; at < fixedNodeIds.length; at++) {
    const vertex = vertexMap.getUniqueInverse(fixedNodeIds[at]);
    const group = groupOf.get(vertex);
    const position = positions.get(vertex);

    if (!positionsByGroup.has(group)) {
      // Tracked separately so the bag is built only over groups that actually have fixed nodes.
      groupsSeen.push(group);
      positionsByGroup.set(group, []);
    }

    // Copied rather than referenced: `position` is the live item, which the layout will move.
    positionsByGroup.get(group).push({ x: position.x, y: position.y });
  }

  const centreOf = points => center(boundsOfPoints(fromArray(points)));

  return buildPropertyBagFrom(
    fromArray(groupsSeen, group => [group, positionsByGroup.get(group)]),
    {
      [LayoutProperty.groupCenter]: { map: centreOf, defaultValue: null },
      [LayoutProperty.groupSpeed]: { map: () => PINNED, defaultValue: FREE },
    },
    vertexCount,
  );
}
