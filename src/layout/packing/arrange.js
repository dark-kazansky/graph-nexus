/**
 * The `arrange` operation: placing a chosen set of nodes into a fixed pattern.
 *
 * Two independent choices combine here, which is why this is a dispatcher rather than a function:
 *
 *   **shape**    `grid`, `circle` or `radial` — how the nodes are positioned relative to each other
 *   **position** `average`, `absolute` or `tidy` — where that arrangement is then put
 *
 * The shape placers all work in local coordinates centred on the origin; the position handlers move
 * the result into place. Keeping them separate is what allows any shape with any position.
 *
 * Refactored from the minified bundle: `tm` -> tidyArrange, `em` -> arrange.
 */

import { forEachValue, toArray, applyDefaults } from '../../chart/coreUtils.js';
import { clampTightness, splitIntoComponents } from '../../layout-core/layoutGeometry.js';
import { componentsFromGroups } from '../../graph-core/analysisGraph.js';
import { createLayoutFactory } from '../../layout-core/layoutFactory.js';
import { PACKING_PADDING } from '../../layout-core/layoutProperties.js';
import { makeLayoutCompletionHandler } from '../../layout-core/layoutDrivers.js';
import { gridPlacement, ringPlacement } from './gridPlacement.js';
import { knownIds, radialPlacement, translateArranged } from './radialPlacement.js';

/** Tightness is inverted into a spacing amount: a tighter dial means a smaller gap. */
const GAP_PER_TIGHTNESS_STEP = 10;
const TIGHTNESS_MIDPOINT = 5;

/**
 * Maps the derived gap onto the scale the ring and radial placers expect.
 *
 * Note this is fed the **gap**, not the tightness dial — and the gap is itself
 * `10 * (5 - tightness)`, so the two are inversely related and the composition inverts again:
 *
 *   tightness 10  ->  gap -50  ->  scale 0.15   (tightest)
 *   tightness  5  ->  gap   0  ->  scale 1.15
 *   tightness  0  ->  gap  50  ->  scale 2.15   (loosest)
 *
 * So a tighter dial does produce a smaller scale, but only via that double inversion. Worth spelling
 * out, because reading `1.25 - (5 - x) / 50` as a function of tightness gives the opposite answer.
 */
const scaleFromGap = gap => 1.25 - (TIGHTNESS_MIDPOINT - gap) / 50;

/**
 * Packs disconnected groups of nodes so they do not overlap, preserving each group's internal
 * arrangement.
 *
 * The groups are: one per connected component of nodes *not* being arranged, plus a single group
 * holding everything that *is*. So the arranged set is packed as one unit against the untouched
 * parts of the chart rather than being scattered among them.
 *
 * `groupOrder` names each group by the vertex index of its first member, which is the identity the
 * packing layout uses.
 *
 * @param {object} nodes id -> node, mutated by the pack
 * @param {Array<{vertices: object}>} components components of the wider graph
 * @param {object} arrangedNodes id -> node, the set just arranged
 * @param {object} sizes
 * @param {number} aspectRatio
 * @param {function} onComplete
 */
export function tidyArrange(nodes, components, arrangedNodes, sizes, aspectRatio, onComplete) {
  const groups = components
    .map(component => Object.keys(component.vertices)
      .filter(id => arrangedNodes[id] === undefined))
    .filter(ids => ids.length > 0);

  // The arranged set, as one indivisible group.
  groups.push(Object.keys(arrangedNodes));

  // Edges are deliberately omitted: packing only needs to know what belongs together, and the
  // grouping is already decided.
  const factory = createLayoutFactory({ vertices: nodes, edges: [] }, sizes);
  const vertexMap = factory.state.vertexMap;
  const groupAssignment = componentsFromGroups(factory.state, groups, ids => ids);

  const chartOptions = { tightness: 5, ratio: aspectRatio, absoluteFixed: false };
  const engineOptions = {
    packingOptions: {
      groupOrder: groups.map(ids => groupAssignment.get(vertexMap.getUniqueInverse(ids[0]))),
      padding: PACKING_PADDING,
    },
  };

  // Synchronous: an arrange is a discrete user action, so the result is wanted before returning.
  factory.pack({ klOpts: chartOptions, libgOpts: engineOptions }, groupAssignment, true)(
    () => onComplete(nodes, {}),
  );
}

/**
 * Arranges `idsToArrange` into the named shape and reports completion.
 *
 * @param {string} shape `grid`, `circle` or `radial`; anything else falls back to `grid`
 * @param {object} events
 * @param {object} legacyEvents
 * @param {string[]} idsToArrange
 * @param {{vertices: object, edges: object[]}} graph
 * @param {object} options `tightness`, `position`, `x`, `y`, `ratio`
 * @param {object} sizes provides `legacyRadius`
 * @param {function} onComplete
 */
export function arrange(
  shape, events, legacyEvents, idsToArrange, graph, options, sizes, onComplete,
) {
  const settings = applyDefaults(options, {
    tightness: 5,
    position: 'average',
    x: 0,
    y: 0,
  });

  /** Where to put the finished arrangement. */
  const positionHandlers = {
    // Packs the arranged set against the rest of the chart.
    tidy(items, context, done) {
      const components = splitIntoComponents(working, graph.edges);
      return tidyArrange(working, components, items, sizes, context.ratio, done);
    },
    // Leaves it centred on where the selection already was, so nothing appears to jump.
    average: (items, context, done) =>
      translateArranged(working, context.centre.x, context.centre.y, done),
    // Moves it to a caller-specified point.
    absolute: (items, context, done) =>
      translateArranged(working, context.absolute.x, context.absolute.y, done),
  };

  /**
   * How to position the nodes relative to one another.
   *
   * All three receive `(ids, items, meanRadius, gap, position)` and each ignores what it does not
   * need. Note `grid` is the only one handed `position`, and it uses it as its *centring mode* — so
   * asking for `position: 'absolute'` also switches the grid to geometric rather than centroid
   * centring. The two meanings of "absolute" line up deliberately: an arrangement being placed at a
   * fixed point wants a predictable rectangle, not one that shifts with the fill.
   */
  const shapePlacers = {
    grid: (ids, items, radius, gap, position) => gridPlacement(ids, radius, gap, position),
    circle: (ids, items, radius, gap) =>
      ringPlacement(items, ids, scaleFromGap(gap)).positions,
    radial: (ids, items, radius, gap) =>
      radialPlacement(ids, radius, scaleFromGap(gap)).positions,
  };

  legacyEvents.trigger('prechange', 'arrange');
  events.fire('prechange', { type: 'arrange' });

  /*
   * A working copy of every node in the graph, carrying a radius.
   *
   * `legacyRadius`'s second argument asks whether to include labels — true for every shape except
   * `radial`, which treats items as uniform discs and so wants the body size alone.
   */
  const working = {};
  forEachValue(graph.vertices, (node) => {
    working[node.id] = { ...node, r: sizes.legacyRadius(node.id, shape !== 'radial') };
  });

  const gap = GAP_PER_TIGHTNESS_STEP * (TIGHTNESS_MIDPOINT - clampTightness(settings.tightness));
  const positionHandler = positionHandlers[settings.position] || positionHandlers.average;
  const placeShapeFor = shapePlacers[shape] || shapePlacers.grid;

  // Coerced, since these come straight from user options and `+undefined` is NaN.
  const absolute = { x: +settings.x || 0, y: +settings.y || 0 };

  const ids = knownIds(working, toArray(idsToArrange));

  if (!ids.length) {
    /*
     * CORRUPTION FIXED (GAPS.md §2e, line 10064). The artifact reads `r(t, [])`, where `r` is the
     * *options* object — used as `applyDefaults(r, {...})` a few lines above, so certainly not
     * callable — and `t` is the shape name. Both the callee and the first argument are wrong, which
     * makes this the least mechanically determined of the ten `X(t, [])` sites.
     *
     * Reconstructed from the completion contract, which three undamaged sites agree on:
     * `makeLayoutCompletionHandler` builds a `(vertices, updatedEdges)` function, and both
     * `translateArranged` and `tidyArrange` invoke their completion as `(nodes, {})`. The committed
     * path below ends with exactly `handler(...)` via `positionHandler`. So an empty selection should
     * take the same completion route with nothing changed, which also keeps the `progress` events
     * paired with the `prechange` already fired above.
     *
     * The `[]` second argument is left as found; only the callee and first argument are altered.
     * Blast radius is one early-return path, and the alternative reading — calling `onComplete`
     * directly — differs only in whether the progress events fire.
     */
    makeLayoutCompletionHandler(events, legacyEvents, settings, onComplete)(working, []);
    return;
  }

  // Mean radius and mean position of the selection.
  let meanRadius = 0;
  const centre = { x: 0, y: 0 };
  for (let at = 0; at < ids.length; at++) {
    meanRadius += working[ids[at]].r;
    centre.x += working[ids[at]].x;
    centre.y += working[ids[at]].y;
  }
  meanRadius /= ids.length;
  centre.x /= ids.length;
  centre.y /= ids.length;

  const placed = placeShapeFor(ids, working, meanRadius, gap, settings.position);

  /*
   * Applied back onto the working copies, and flagged `arranged`.
   *
   * The flag is what the position handlers key off: `translateArranged` shifts only flagged nodes, so
   * the untouched parts of the chart stay put. `arrangedItems` aliases the same objects rather than
   * copying them, so a handler can mutate either view.
   */
  const arrangedItems = {};
  forEachValue(placed, (position, id) => {
    working[id].x = position.x;
    working[id].y = position.y;
    arrangedItems[id] = working[id];
    arrangedItems[id].arranged = true;
  });

  const context = { centre, absolute, ratio: settings.ratio };

  positionHandler(
    arrangedItems, context,
    makeLayoutCompletionHandler(events, legacyEvents, settings, onComplete),
  );
}
