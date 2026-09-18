/**
 * Sizing a laid-out group of items, and the spacing dial that drives the layouts.
 *
 * Once a layout has positioned its nodes, something has to work out how much room the result
 * occupies so it can be packed alongside other components or fitted to the view. There are two
 * shapes to size against — a rectangle or a circle — and two questions to ask:
 *
 *   `sizeAndCentre`  how big is this, and where is its natural centre? Optionally moves the
 *                    items so that centre becomes the origin.
 *   `sizeAround`     how big is this *if the centre must stay where it is*? Used when a group's
 *                    centre is fixed by something outside it, such as a parent combo.
 *
 * Both accept an array or a keyed object, because layouts hold their node collections in both.
 *
 * Refactored from the minified bundle:
 *   kg -> enclosingCircleOf   Cg -> sizeAndCentre   Sg -> sizeAround
 *   Lg -> assignLegacyRadii   Bg -> tightnessToSpacing
 */

import { forEachValue, interpolate, isFiniteNumber } from '../chart/coreUtils.js';
import { radialExtents } from '../geometry/enclosingCircle.js';
import { clampTightness } from './layoutGeometry.js';
import { boundsOfCachedBoxes } from './nodeMetrics.js';

/** The two shapes a group can be sized against. */
export const GROUP_SHAPE = Object.freeze({ rectangle: 'rectangle', circle: 'circle' });

/** Spacing multiplier at the middle of the tightness dial. */
const NEUTRAL_SPACING = 1;
/** At maximum tightness, spacing is squeezed to a fifth. */
const TIGHTEST_SPACING = 0.2;
/** At minimum tightness, spacing is stretched sevenfold. */
const LOOSEST_SPACING = 7;
/** Middle of the 0..10 tightness dial. */
const NEUTRAL_TIGHTNESS = 5;

/** Applies an item's optional offset, which layouts use for provisional movement. */
const offsetX = item => item.x + (item.dx ?? 0);
const offsetY = item => item.y + (item.dy ?? 0);

/** Runs `visit` over an array or a keyed object. */
function eachItem(items, visit) {
  if (Array.isArray(items)) items.forEach(visit);
  else forEachValue(items, visit);
}

/**
 * Smallest circle enclosing every item, each grown by `padding`.
 *
 * Inputs are validated rather than trusted: a NaN position anywhere would silently poison the
 * enclosing-circle solver and produce a NaN result far from the cause, so this throws at the
 * point the bad value enters.
 *
 * @param {object[]|object} items each with `x`, `y`, optional `r`, `dx`, `dy`
 * @param {number} [padding] added to every radius
 * @returns {{x: number, y: number, r: number}} a zero circle when there is nothing to enclose
 */
export function enclosingCircleOf(items, padding = 0) {
  const circles = [];

  eachItem(items, item => {
    const x = offsetX(item);
    const y = offsetY(item);
    const r = (item.r ?? 0) + padding;
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(r)) {
      throw new Error('Inputs must be finite');
    }
    circles.push({ x, y, r });
  });

  return radialExtents(circles) ?? { x: 0, y: 0, r: 0 };
}

/**
 * Size of a group, and optionally recentres it on the origin.
 *
 * Rectangular sizing uses the items' cached bounding boxes; circular sizing uses the enclosing
 * circle, and reports a square whose side is the diameter so the caller can treat both shapes
 * uniformly.
 *
 * Dimensions are rounded **up**, because a size is later used to reserve space — rounding down
 * would let content spill past the reservation by a fraction of a pixel.
 *
 * @param {boolean} recentre move the items so the group's centre lands on the origin
 * @returns {{width: number, height: number}}
 */
export function sizeAndCentre(items, shape, recentre, padding = 0) {
  let size;
  let centreX = 0;
  let centreY = 0;

  if (shape === GROUP_SHAPE.rectangle) {
    const bounds = boundsOfCachedBoxes(items);
    if (bounds) {
      const { x1, y1, x2, y2 } = bounds;
      centreX = (x1 + x2) / 2;
      centreY = (y1 + y2) / 2;
      size = {
        width: Math.ceil(x2 - x1 + 2 * padding),
        height: Math.ceil(y2 - y1 + 2 * padding),
      };
    } else {
      size = { width: 0, height: 0 };
    }
  } else {
    const circle = enclosingCircleOf(items);
    centreX = circle.x;
    centreY = circle.y;
    const diameter = 2 * Math.ceil(circle.r + padding);
    size = { width: diameter, height: diameter };
  }

  if (recentre) {
    eachItem(items, item => {
      item.x -= centreX;
      item.y -= centreY;
    });
  }

  return size;
}

/**
 * Size of a group measured about a **given** centre, which may not be its natural one.
 *
 * The result is symmetric about that centre: the width is twice the furthest horizontal reach in
 * either direction, not the span between the extremes. An off-centre group therefore reports a
 * larger size than `sizeAndCentre` would — which is correct, because the space has to accommodate
 * the group without moving it.
 *
 * @param {{x: number, y: number}} centre the fixed centre
 */
export function sizeAround(items, shape, centre, padding = 0) {
  const { x: centreX, y: centreY } = centre;

  if (shape === GROUP_SHAPE.rectangle) {
    const bounds = boundsOfCachedBoxes(items);
    if (!bounds) return { width: 0, height: 0 };

    const { x1, y1, x2, y2 } = bounds;
    const reachLeft = Math.abs(centreX - x1);
    const reachRight = Math.abs(centreX - x2);
    const reachUp = Math.abs(centreY - y1);
    const reachDown = Math.abs(centreY - y2);

    return {
      width: Math.ceil(2 * (Math.max(reachLeft, reachRight) + padding)),
      height: Math.ceil(2 * (Math.max(reachUp, reachDown) + padding)),
    };
  }

  /** Distance from the centre to an item's far edge. */
  const reachOf = item => {
    const dx = offsetX(item) - centreX;
    const dy = offsetY(item) - centreY;
    return Math.sqrt(dx * dx + dy * dy) + item.r;
  };

  let reach = 0;
  eachItem(items, item => {
    reach = Math.max(reach, reachOf(item));
  });

  const diameter = 2 * Math.ceil(reach + padding);
  return { width: diameter, height: diameter };
}

/**
 * Stamps each of a component's vertices with its layout radius.
 *
 * Written onto the nodes rather than returned because the force and circular layouts read `r`
 * directly in their inner loops, where a lookup per node per iteration would be the dominant
 * cost.
 */
export function assignLegacyRadii(component, metrics, includeLabels) {
  forEachValue(component.vertices, node => {
    Object.assign(node, { r: metrics.legacyRadius(node.id, includeLabels) });
  });
}

/**
 * Converts the 0..10 tightness dial into a spacing multiplier.
 *
 * Two linear segments meeting at 1 in the middle, so tightness 5 leaves a layout's natural
 * spacing untouched. The segments are deliberately asymmetric: loosening can stretch spacing
 * sevenfold, while tightening only compresses it to a fifth. Squeezing much harder than that
 * makes nodes overlap regardless of the layout, whereas spreading out stays legible.
 *
 * @param {number} tightness 0..10; anything unusable is treated as 5
 * @returns {number} multiplier, 0.2 to 7
 */
export function tightnessToSpacing(tightness) {
  const dial = clampTightness(tightness);
  return dial > NEUTRAL_TIGHTNESS
    ? interpolate(dial, NEUTRAL_TIGHTNESS, 10, NEUTRAL_SPACING, TIGHTEST_SPACING)
    : interpolate(dial, NEUTRAL_TIGHTNESS, 0, NEUTRAL_SPACING, LOOSEST_SPACING);
}
