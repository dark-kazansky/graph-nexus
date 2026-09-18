/**
 * World-space bounds of a primitive, plus the two containment tests used for hit
 * testing and for deciding whether a shape fits inside a circular region.
 *
 * These work in *world* coordinates, unlike the renderers, because they answer questions
 * about the model ("what is under the pointer", "does this fit in the combo") rather than
 * about the current view.
 *
 * Refactored from the minified bundle:
 *   dh -> anchorOffset       fh -> primitiveBounds
 *   gh -> circleContainsPoint  mh -> circleContainsRect
 */

import { PrimitiveType } from '../core/constants.js';

/**
 * Arcs are sampled at every quarter turn, where their extremes lie.
 *
 * Because those points ARE the extremes, sampling more finely cannot change the answer — stepping by an
 * eighth turn is a verified equivalent mutant, as is including the boundary that coincides with the end
 * angle. The step is the coarsest one that is still correct, not a tolerance to be tuned.
 */
const QUARTER_TURN = Math.PI / 2;

/**
 * The world position an anchored primitive is measured from.
 *
 * Returns the origin for anything unanchored, and for anything the generator has hidden —
 * a hidden primitive has no meaningful position, and returning zero keeps callers from
 * having to special-case it.
 */
export function anchorOffset(shape) {
  const offset = { x: 0, y: 0 };
  const primitives = shape.itemPrimitives;

  if (primitives.hiddenByGenerator) return offset;

  // Redundant, and verified so: `positionIndex[-1]` is `undefined` and `undefined > -1` is false, so the
  // inner guard already rejects an absent anchor. Kept as the artifact has it — it states the intent, and
  // guards a non-array `positionIndex`.
  if (shape.anchorIndex > -1) {
    const at = primitives.positionIndex[shape.anchorIndex];
    if (at > -1) {
      const data = primitives.anchorBuffer.getData();
      offset.x = data[at];
      offset.y = data[at + 1];
    }
  }

  return offset;
}

/**
 * Axis-aligned world bounds of a primitive.
 *
 * An arc is bounded by sampling its two endpoints *plus every quarter-turn boundary it
 * crosses*. That matters: an arc's extreme x and y occur at multiples of 90°, so bounding
 * it by its endpoints alone would clip any arc that sweeps past one — a half-circle bounded
 * by its endpoints would collapse to a line.
 *
 * A Bezier is bounded by its control hull rather than by the curve. The hull always
 * contains the curve, so the result is correct but loose.
 *
 * PRESERVED LIMITATION (GAPS.md §5): an anchor's *rotation* is not applied. Bounds are
 * computed unrotated and then translated, so a rotated primitive reports the bounds of its
 * unrotated self. Consistent across every branch, so this is the artifact's design rather
 * than local damage.
 *
 * An unrecognised type yields a degenerate box at the anchor rather than throwing.
 *
 * @returns {{x1: number, y1: number, x2: number, y2: number}}
 */
export function primitiveBounds(shape) {
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;

  const offset = anchorOffset(shape);

  switch (shape.type) {
    case PrimitiveType.circle:
      minX = shape.x - shape.r;
      maxX = shape.x + shape.r;
      minY = shape.y - shape.r;
      maxY = shape.y + shape.r;
      break;

    // All four are defined by two opposite corners, in any order.
    case PrimitiveType.line:
    case PrimitiveType.rectangle:
    case PrimitiveType.image:
    case PrimitiveType.text:
      minX = Math.min(shape.x1, shape.x2);
      maxX = Math.max(shape.x1, shape.x2);
      minY = Math.min(shape.y1, shape.y2);
      maxY = Math.max(shape.y1, shape.y2);
      break;

    case PrimitiveType.triangle:
      minX = Math.min(shape.x1, shape.x2, shape.x3);
      maxX = Math.max(shape.x1, shape.x2, shape.x3);
      minY = Math.min(shape.y1, shape.y2, shape.y3);
      maxY = Math.max(shape.y1, shape.y2, shape.y3);
      break;

    case PrimitiveType.arc: {
      const startX = shape.x + shape.r * Math.cos(shape.startAngle);
      const startY = shape.y + shape.r * Math.sin(shape.startAngle);
      const endX = shape.x + shape.r * Math.cos(shape.endAngle);
      const endY = shape.y + shape.r * Math.sin(shape.endAngle);

      minX = Math.min(startX, endX);
      maxX = Math.max(startX, endX);
      minY = Math.min(startY, endY);
      maxY = Math.max(startY, endY);

      // Every quarter-turn boundary strictly inside the sweep is an extreme.
      let angle = (Math.floor(shape.startAngle / QUARTER_TURN) + 1) * QUARTER_TURN;
      while (angle < shape.endAngle) {
        const x = shape.x + shape.r * Math.cos(angle);
        const y = shape.y + shape.r * Math.sin(angle);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        angle += QUARTER_TURN;
      }
      break;
    }

    case PrimitiveType.bezier: {
      const xs = shape.bezier.xs;
      const ys = shape.bezier.ys;
      minX = xs[0];
      maxX = xs[0];
      minY = ys[0];
      maxY = ys[0];
      // From 1, since point 0 seeded the extremes above. Starting from 0 is equivalent, just one
      // redundant comparison per axis.
      for (let at = 1; at < xs.length; at++) {
        minX = Math.min(minX, xs[at]);
        maxX = Math.max(maxX, xs[at]);
        minY = Math.min(minY, ys[at]);
        maxY = Math.max(maxY, ys[at]);
      }
      break;
    }

    default:
      break;
  }

  return {
    x1: minX + offset.x,
    y1: minY + offset.y,
    x2: maxX + offset.x,
    y2: maxY + offset.y,
  };
}

/**
 * Whether a point lies inside a circle, by at least `margin`.
 *
 * The margin is *added to the distance*, so a positive margin shrinks the effective
 * circle: a point must be that far inside the edge to count. Used to keep a hit from
 * registering right on a boundary.
 */
export function circleContainsPoint(pointX, pointY, radius, centreX, centreY, margin) {
  const inset = margin || 0;
  const dx = pointX - centreX;
  const dy = pointY - centreY;
  return Math.sqrt(dx * dx + dy * dy) + inset < radius;
}

/**
 * Whether a circle contains a rectangle entirely.
 *
 * Tests all four corners. A convex region containing every corner contains the whole
 * rectangle, so four point tests are sufficient — and cheaper than any exact form, since
 * the squared radius avoids four square roots.
 */
export function circleContainsRect(centreX, centreY, radius, x1, y1, x2, y2) {
  const radiusSquared = radius * radius;
  const withinRadius = (x, y) => {
    const dx = centreX - x;
    const dy = centreY - y;
    return dx * dx + dy * dy < radiusSquared;
  };
  return (
    withinRadius(x1, y1) && withinRadius(x1, y2) && withinRadius(x2, y1) && withinRadius(x2, y2)
  );
}
