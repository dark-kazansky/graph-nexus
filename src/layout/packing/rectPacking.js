/**
 * Rectangle packing layout, and the pin layout.
 *
 * `RectPacking` reduces each group to its bounding box, pads and snaps those
 * boxes, packs them with the bin-packing solver, then translates each group by
 * however far its box moved. When the solver cannot fit everything it grows the
 * bounds by 5% and tries again on the next run, so `progress` stays 0 until a
 * complete packing is found.
 *
 * `PinLayout` translates the whole graph so that either a chosen node, or the
 * centre of the graph's bounding circle, lands on a fixed point. It is used as a
 * final phase to stop a layout from wandering between runs.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700 (`rectpacking: rc`, `pin: cc`):
 *   oc -> RectPacking     ic -> createRectPacking   rc -> rectPacking
 *   ac -> PinLayout       lc -> createPin           cc -> pin
 * Internal:
 *   tc -> smallestPaddedExtent   ec -> snapToMultiple   nc -> paddedExtent
 *   ql -> RECT_PACKING_DEFAULTS
 */

import * as boxes from '../../geometry/box.js';
import { LayoutProperty } from '../../layout-core/layoutCommon.js';
import { boundingBoxFromRadiusProp } from '../../layout-core/phasedLayout.js';
import { Solver as BinSolver, estimateDimensions } from '../../packing-core/binPacking.js';
import { boundsOfBoxes, boundsOfCircles } from '../../geometry/delaunay.js';
import { SMALL_EPSILON, clamp } from '../../core/random.js';
import { drainToArray, fromArray, fromRange, map as mapIterator } from '../../core/lazyIterators.js';
import { mergeAll } from '../../core/deepMerge.js';

export const RECT_PACKING_DEFAULTS = {
  aspectRatio: 1.33,
  padding: { proportion: 0, min: 0, max: 0 },
  groupOrder: undefined,
};

/**
 * Smallest padded "average extent" across all groups, used as the grid step that
 * every box is later snapped to.
 *
 * Averaging width and height rather than taking either gives a single figure that
 * suits both tall and wide groups.
 */
function smallestPaddedExtent(groupBoxes, padding) {
  return groupBoxes.reduce((smallest, box) => {
    const averageExtent = 0.5 * (boxes.width(box) + boxes.height(box));
    const padded =
      averageExtent + 2 * clamp(averageExtent * padding.proportion, padding.min, padding.max);
    return Math.min(smallest, padded);
  }, 2 * padding.max);
}

/**
 * Rounds `value` to a multiple of `step`, but never below `floor` — which is
 * itself rounded up to a multiple.
 *
 * Snapping to a common step makes boxes tile without leaving slivers the packer
 * cannot use.
 */
function snapToMultiple(value, floor, step) {
  if (step <= SMALL_EPSILON) return value;
  return Math.max(Math.ceil(floor / step) * step, Math.round(value / step) * step);
}

/**
 * Final extent for one axis of a group box: padded, optionally rounded up to a
 * power-of-two multiple of the grid step, then snapped.
 *
 * The power-of-two step only applies when there are enough groups to be worth
 * tiling, and is capped at 1.33x the original so a box never balloons.
 */
function paddedExtent(extent, step, useBinarySizing, padding) {
  let target = extent;

  if (useBinarySizing && step > SMALL_EPSILON) {
    const inSteps = extent / step;
    const rounded = 2 ** Math.ceil(Math.log(inSteps) / Math.LN2) * step;
    target = clamp(rounded, extent, 1.33 * extent);
  }

  const minimum = Math.max(extent + 2 * padding.min, target);
  const padded = Math.max(extent + 2 * clamp(extent * padding.proportion, padding.min, padding.max), target);

  return snapToMultiple(padded, minimum, step);
}

/** Number of groups above which power-of-two box sizing kicks in. */
const BINARY_SIZING_THRESHOLD = 3;

/** How much to grow the bounds after a failed packing attempt. */
const BOUNDS_GROWTH = 1.05;

export class RectPacking {
  constructor(opts) {
    this.opts = opts;
    this.groupState = [];
    this.packingResult = null;
    this.bounds = null;

    this.progress = () =>
      this.packingResult !== null && this.packingResult.unpacked.length === 0 ? 1 : 0;
  }

  run(properties) {
    const positions = properties[LayoutProperty.position2d];
    const boundingBoxes =
      properties[LayoutProperty.boundingBox] ??
      boundingBoxFromRadiusProp(properties[LayoutProperty.radius]);
    const groups = properties[LayoutProperty.group];
    const groupSpeeds = properties[LayoutProperty.groupSpeed];

    if (this.bounds === null) {
      this.bounds = this.initInternal(positions, boundingBoxes, groups, groupSpeeds);
    } else if (this.packingResult !== null && this.packingResult.unpacked.length > 0) {
      // Previous attempt did not fit; give the packer more room.
      boxes.scale(this.bounds, BOUNDS_GROWTH, BOUNDS_GROWTH);
    }

    this.packingResult = this.solver.solve(this.groupState, this.bounds);
    this.offsetGroups(positions, groups);
  }

  initInternal(positions, boundingBoxes, groups, groupSpeeds) {
    const { padding, aspectRatio, groupOrder } = this.opts;

    // An explicit groupOrder controls packing order, which is otherwise the
    // grouping's own iteration order.
    const source = groupOrder !== undefined ? fromArray(groupOrder) : groups.iterateGroups();

    const groupBoxes = drainToArray(
      source,
      group => {
        const box = boundsOfBoxes(
          mapIterator(groups.iterateGroup(group), node => {
            const { x, y } = positions.get(node);
            const nodeBox = boundingBoxes.get(node);
            return {
              tl: { x: x + nodeBox.tl.x, y: y + nodeBox.tl.y },
              br: { x: x + nodeBox.br.x, y: y + nodeBox.br.y },
            };
          })
        );

        // `filter` marks a pinned group: packed around, but never moved.
        box.filter = groupSpeeds && groupSpeeds.get(group) < SMALL_EPSILON;
        box.cxcy = boxes.center(box);
        box.id = group;
        return box;
      },
      this.groupState
    );

    const step = smallestPaddedExtent(groupBoxes, padding);
    const useBinarySizing = groupBoxes.length > BINARY_SIZING_THRESHOLD;

    groupBoxes.forEach(box => {
      boxes.resize(
        box,
        paddedExtent(boxes.width(box), step, useBinarySizing, padding),
        paddedExtent(boxes.height(box), step, useBinarySizing, padding)
      );
    });

    this.solver = new BinSolver(0.01 * padding.min);
    return estimateDimensions(groupBoxes, aspectRatio);
  }

  /**
   * Translates each group's members by however far its box moved, tracking the
   * new centre so repeated runs are incremental rather than cumulative.
   */
  offsetGroups(positions, groups) {
    const groupState = this.groupState;

    for (let at = 0; at < groupState.length; at++) {
      const box = groupState[at];
      if (box.filter) continue; // pinned

      const centre = boxes.center(box);
      const dx = centre.x - box.cxcy.x;
      const dy = centre.y - box.cxcy.y;

      const members = groups.iterateGroup(box.id);
      for (let step = members.next(); !step.done; step = members.next()) {
        const point = positions.get(step.value);
        point.x += dx;
        point.y += dy;
      }

      box.cxcy = centre;
    }
  }
}

export function createRectPacking(opts) {
  return new RectPacking(mergeAll({}, opts, RECT_PACKING_DEFAULTS));
}

/** Namespace matching the bundle's `rc`. */
export const rectPacking = { __proto__: null, create: createRectPacking };

/* ------------------------------------------------------------------- pin */

/**
 * Translates the whole graph so a reference point lands on a fixed location.
 *
 * `pinTo` is either a node index — pin that node's position — or a `{x, y}`
 * point, in which case the graph's bounding-circle centre is pinned there
 * instead. Nothing moves if the offset is negligible.
 */
export class PinLayout {
  constructor(opts) {
    this.opts = opts;
    this.pinPoint = null;
    this.done = false;
    this.progress = () => (this.done ? 1 : 0);
  }

  /**
   * Captures the target. For a node index this snapshots that node's position at
   * initialise time, so later phases moving it do not change where the graph is
   * pinned to.
   */
  initialize(properties) {
    const pinTo = this.opts.pinTo;
    if (pinTo === undefined) return;

    if (typeof pinTo === 'number') {
      const positions = properties[LayoutProperty.position2d];
      if (positions.has(pinTo)) {
        const { x, y } = positions.get(pinTo);
        this.pinPoint = { x, y };
      }
      return;
    }

    this.pinPoint = pinTo;
  }

  run(properties) {
    this.done = true;

    const target = this.pinPoint;
    if (!target) return;

    const positions = properties[LayoutProperty.position2d];
    const pinTo = this.opts.pinTo;

    let reference;
    if (typeof pinTo === 'number') {
      reference = positions.get(pinTo);
    } else {
      // Pin by the centre of the circle enclosing every node.
      const radii = properties[LayoutProperty.radius];
      const circles = mapIterator(fromRange(0, positions.size), node => {
        const point = positions.get(node);
        return { x: point.x, y: point.y, r: radii.get(node) };
      });
      reference = boxes.center(boundsOfCircles(circles));
    }

    const dx = target.x - reference.x;
    const dy = target.y - reference.y;
    if (Math.abs(dx) <= SMALL_EPSILON && Math.abs(dy) <= SMALL_EPSILON) return;

    for (let node = 0, count = positions.size; node < count; node++) {
      const point = positions.get(node);
      point.x += dx;
      point.y += dy;
    }
  }
}

export function createPin(opts = {}) {
  return new PinLayout(opts);
}

/** Namespace matching the bundle's `cc`. */
export const pin = { __proto__: null, create: createPin };
