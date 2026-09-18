/**
 * The hierarchy layout driver.
 *
 * Threads together every phase ported over the preceding turns, in an order that is almost entirely forced:
 *
 *  1. split into components — each is laid out on its own and repositioned at the end
 *  2. assign levels — from a data property, from nominated roots, or by network simplex
 *  3. insert dummy chains — so multi-level and same-level edges have something to bend around
 *  4. group by component and level, and measure
 *  5. build the parent/child tree the tidy-tree positioner consumes
 *  6. position — x from subtree width, y from level metrics
 *  7. wrap radially, or apply a growth direction
 *  8. discard the dummies and restore each component to where it started
 *
 * Refactored from the minified bundle: `Ry` -> layoutHierarchy.
 */

import { applyDefaults, forEachValue } from '../../chart/coreUtils.js';
import { createUniformBox, unionBoxList } from '../../geometry/geometry.js';
import { clampTightness, DUMMY_ID_PREFIX, splitIntoComponents } from '../../layout-core/layoutGeometry.js';
import { assignLevels } from '../force/distanceLevels.js';
import { insertDummiesForEdges } from '../layered/dummyInsertion.js';
import {
  applyOrientation, groupByComponentAndLevel, layoutRadial, meanRealNodeRadius,
} from './radialHierarchy.js';
import { assignTreePositions, levelMetrics, neighboursAtLevel } from '../../layout-core/treeLayout.js';
import { knownIds } from '../packing/radialPlacement.js';
import { vertexBoxes } from '../../layout-core/organicLayout.js';

/** Matches the synthetic ids created by the dummy phase. */
const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/** Radial mode uses a fixed unit gap; tightness there controls ring spacing instead. */
const RADIAL_GAP = 1;

/** Union of every node's box, positioned. Empty box when nothing is measurable. */
const boundsOf = (vertices, boxFor) =>
  unionBoxList(vertexBoxes(vertices, boxFor)) ?? createUniformBox();

/**
 * @param {{vertices: object, edges: Array}} graph
 * @param {{box: Function}} sizes
 * @param {Function} getModel returns the model, for `distances` / `shortestPaths`
 * @param {object} options `top`, `orientation`, `flatten`, `level`, `tightness`, `tidy`
 * @param {boolean} radial wrap the result into concentric rings
 * @param {Function} onComplete called as `(vertices, {})`
 * @param {Function} runPacking packing runner: `(onComplete, onProgress) => void`
 */
export function layoutHierarchy(
  graph, sizes, getModel, options, radial, onComplete, runPacking,
) {
  const settings = applyDefaults(options, {
    top: [],
    orientation: 'down',
    flatten: false,
  });

  const model = getModel();
  const itemsById = graph.vertices;
  const edges = graph.edges;

  const components = splitIntoComponents(itemsById, edges);

  /**
   * Where each component sat before layout.
   *
   * Captured up front because the layout moves everything to the origin, and unless `tidy` is set each
   * component is translated back afterwards so the chart does not appear to jump.
   */
  const originalBounds = components.map(component => boundsOf(component.vertices, sizes.box));

  const levelProperty = settings.level;
  const gap = radial ? RADIAL_GAP : 10 * (5 - clampTightness(settings.tightness));

  // An explicit level property makes nominated roots meaningless, so they are dropped.
  const roots = levelProperty ? [] : knownIds(itemsById, settings.top);

  // Flattening is a Cartesian notion; a radial layout has no level lines to flatten onto.
  const flatten = !radial && settings.flatten;

  const levelInfo = assignLevels(itemsById, model, components, false, roots, levelProperty);

  insertDummiesForEdges(
    itemsById, edges, components, 'hierarchy', [], {}, Boolean(levelProperty), model, levelInfo,
  );

  const byComponentAndLevel = groupByComponentAndLevel(itemsById, edges);
  const nodeRadius = meanRealNodeRadius(itemsById);
  const metrics = levelMetrics(byComponentAndLevel, itemsById);

  /**
   * Sums the subtree sizes of a set of nodes, counting a leaf as 1.
   *
   * A leaf reports `subChildrenCount: 0`, but it still occupies a slot, so it must contribute 1 — otherwise a
   * parent of three leaves would be allocated no width at all.
   */
  const subtreeWidth = (ids) => {
    let total = 0;
    for (let at = 0; at < ids.length; at++) {
      const count = itemsById[ids[at]].subChildrenCount;
      total += count === 0 ? 1 : count;
    }
    return total;
  };

  /**
   * Builds the parent/child tree the tidy-tree positioner needs.
   *
   * Works **from the deepest level upwards**, which is what allows `subChildrenCount` to be computed in a
   * single pass: by the time a node is visited, all of its children already know their own subtree sizes.
   *
   * A node's children are its neighbours one level deeper, minus any already claimed by a sibling. The graph
   * is not a tree — a node may have several parents — so the first claimant wins and the rest of that level's
   * nodes treat it as taken. That is what turns an arbitrary layered DAG into the tree the positioner assumes.
   */
  const buildTree = () => {
    forEachValue(byComponentAndLevel, (levels) => {
      for (let level = levels.length - 1; level >= 0; level--) {
        const ids = levels[level].vertices;
        const claimed = [];

        for (let at = 0; at < ids.length; at++) {
          const id = ids[at];
          const candidates = neighboursAtLevel(levels, id, level + 1);

          itemsById[id].children = [];
          itemsById[id].subChildrenCount = 0;

          if (candidates.length === 0) continue;

          const unclaimed = [];
          for (let c = 0; c < candidates.length; c++) {
            if (claimed.indexOf(candidates[c]) < 0) unclaimed.push(candidates[c]);
          }

          if (unclaimed.length === 0) continue;

          itemsById[id].children = unclaimed;
          itemsById[id].subChildrenCount = subtreeWidth(unclaimed);

          for (let c = 0; c < unclaimed.length; c++) {
            claimed.push(unclaimed[c]);
            itemsById[unclaimed[c]].parent = id;
          }
        }
      }
    });
  };

  buildTree();

  /*
   * Position each component from a synthetic super-root above level 0.
   *
   * Level 0 may hold several nodes with no common parent, and the tidy-tree walk needs a single entry point —
   * so a throwaway object standing for "the whole component" supplies one. `skipRootX` is set because it has
   * no position of its own to write.
   */
  forEachValue(byComponentAndLevel, (levels, componentKey) => {
    const superRoot = {
      children: levels[0].vertices,
      subChildrenCount: subtreeWidth(levels[0].vertices),
    };
    assignTreePositions(
      componentKey, byComponentAndLevel, metrics, superRoot, itemsById,
      flatten, true, nodeRadius, gap,
    );
  });

  if (radial) {
    layoutRadial(itemsById, byComponentAndLevel, components, nodeRadius, settings.tightness);
  } else {
    applyOrientation(itemsById, byComponentAndLevel, settings.orientation);
  }

  /*
   * Dummies are discarded now that they have done their work — they existed only to shape the real nodes'
   * positions, and nothing downstream should see them as items.
   *
   * Note the synthetic **edges** referring to them are left in place; see GAPS.md §5.
   */
  forEachValue(itemsById, (item) => {
    if (DUMMY_ID_PATTERN.test(item.id)) delete itemsById[item.id];
  });

  /*
   * Unless tidying, translate each component back so its bounding box centre is where it was before. The
   * layout works around the origin, so without this every component would pile up there.
   */
  if (!settings.tidy) {
    forEachValue(byComponentAndLevel, (levels, componentKey) => {
      const before = originalBounds[componentKey];
      const after = boundsOf(components[componentKey].vertices, sizes.box);

      let shiftX = 0;
      let shiftY = 0;

      if (before && after) {
        shiftX = (before.x1 + before.x2 - (after.x1 + after.x2)) / 2;
        shiftY = (before.y1 + before.y2 - (after.y1 + after.y2)) / 2;
      }

      for (let level = 0; level < levels.length; level++) {
        const ids = levels[level].vertices;
        for (let at = 0; at < ids.length; at++) {
          // Dummies were deleted above, so a missing entry is expected here.
          const item = itemsById[ids[at]];
          if (!item) continue;
          item.x += shiftX;
          item.y += shiftY;
        }
      }
    });
  }

  // Packs the components, then reports. See the naming note above.
  runPacking(() => onComplete(itemsById, {}));
}
