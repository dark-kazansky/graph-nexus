/**
 * Node shape resolution, corner-radius padding, and halo bounds.
 *
 * Refactored from the minified bundle:
 *   Tg -> cornerRadiiToPadding   Og -> resolveNodeShape   Pg -> isOpenCombo
 *   Fg -> effectiveScaleFactor   Gg -> createHaloScratch  zg -> writeHaloBounds
 */

import { STYLE } from '../core/constants.js';

/**
 * How far a quarter-circle corner bulges inward from the square corner it replaces, as a
 * fraction of its radius: `1 - 1/sqrt(2)`, the arc's sagitta.
 *
 * This is why a rounded box needs padding at all. The arc cuts the corner off, so content that
 * would have fitted into the square corner no longer does, and the box has to grow to compensate.
 */
const CORNER_SAGITTA = STYLE.borderRadiusFactor;

/** Convergence threshold for the padding solver. */
const EPSILON = STYLE.epsilon;

/** Upper bound on solver rounds, in case it fails to settle. */
const MAX_ROUNDS = 30;

/** Shapes a node can be measured as. */
export const NODE_SHAPE = Object.freeze({ box: 'box', circle: 'circle' });

/** Padding contributed by each side's two adjacent corner radii, capped at `maxRadius`. */
function paddingFor([topLeft, topRight, bottomRight, bottomLeft], maxRadius) {
  const contribution = radius => CORNER_SAGITTA * Math.min(radius, maxRadius);
  return {
    top: Math.max(contribution(topLeft), contribution(topRight)),
    right: Math.max(contribution(topRight), contribution(bottomRight)),
    bottom: Math.max(contribution(bottomRight), contribution(bottomLeft)),
    left: Math.max(contribution(bottomLeft), contribution(topLeft)),
  };
}

/**
 * Padding needed so content still fits inside a box with rounded corners.
 *
 * Each side is padded by the sagitta of its *larger* adjacent corner, capped at half the box's
 * smaller dimension — a radius beyond that is geometrically impossible, since the two corners on
 * a side would overlap.
 *
 * **This has to be solved iteratively**, not computed. The cap depends on the box's dimensions,
 * but the padding *changes* those dimensions, which raises the cap, which can raise the padding
 * again. It is a fixed point. When every radius is already within the cap the first answer is
 * final and the loop is skipped; otherwise it iterates until the cap stops moving, bounded at 30
 * rounds so a pathological input cannot spin.
 *
 * @param {{width: number, height: number}} size
 * @param {number[]} radii top-left, top-right, bottom-right, bottom-left
 * @returns {{top: number, right: number, bottom: number, left: number}}
 */
export function cornerRadiiToPadding(size, radii) {
  let maxRadius = Math.min(size.height, size.width) / 2;
  let padding = paddingFor(radii, maxRadius);

  // Nothing was capped, so growing the box cannot change the answer.
  if (radii.every(radius => radius <= maxRadius)) return padding;

  let rounds = 0;
  while (rounds++ <= MAX_ROUNDS) {
    const paddedWidth = size.width + padding.left + padding.right;
    const paddedHeight = size.height + padding.top + padding.bottom;
    const nextMax = Math.min(paddedWidth, paddedHeight) / 2;

    if (Math.abs(nextMax - maxRadius) <= EPSILON) break;

    maxRadius = nextMax;
    padding = paddingFor(radii, maxRadius);
  }

  return padding;
}

/**
 * Which shape a node should be measured as.
 *
 * Four cases, in precedence order:
 *
 *   forced        the caller is laying out a group and wants everything measured alike, so the
 *                 group's own shape decides
 *   restricted    only a circle stays a circle; anything else is treated as a box
 *   explicit      the node names `box` or `circle` itself
 *   inferred      a square node becomes a box, everything else a circle
 *
 * @param {object} node reads `sh` (declared shape) and `sq` (is square)
 * @param {boolean} forced use the group shape regardless of the node
 * @param {boolean} restricted collapse anything non-circular to a box
 * @param {string} groupShape `'rectangle'` or otherwise
 */
export function resolveNodeShape(node, forced, restricted, groupShape) {
  if (forced) return groupShape === 'rectangle' ? NODE_SHAPE.box : NODE_SHAPE.circle;
  if (restricted) return node.sh === NODE_SHAPE.circle ? node.sh : NODE_SHAPE.box;
  if (node.sh === NODE_SHAPE.box || node.sh === NODE_SHAPE.circle) return node.sh;
  return node.sq ? NODE_SHAPE.box : NODE_SHAPE.circle;
}

/** Whether a node is a combo currently showing its contents. */
export function isOpenCombo(node) {
  return (node._combo && node._combo.open) || false;
}

/**
 * Whether a dimension is usable: `'auto'`, or a real number.
 *
 * DEFECT FIXED. This was `isAutoDimension`, `value === 'auto' || (typeof value === 'number' &&
 * Number.isNaN(value))` — which is the **inverse** of the artifact's test for every explicitly sized
 * node. The artifact inlines
 *
 *     'auto' === t.w || 'number' == typeof t.w && !ht(t.w)      // ht is Number.isNaN
 *
 * at more than a dozen sites, including the default parameter of `Fg` (artifact 9011) that
 * `effectiveScaleFactor` below reproduces. Note the un-negated `!`: the predicate is **true for a fixed
 * size too**, and false only when a dimension is missing, non-numeric or `NaN`. Reading it as
 * "is this auto-sized" inverts the answer for every node with real dimensions.
 *
 * `glyphWidgets.js` had already documented this trap for its own private copy of the predicate; that
 * copy now imports this one, so there is a single definition. Equivalent copies still exist as
 * `hasExplicitSize` in `itemGenerator.js` and inside `nodeDrawsBorderOrFill` in `linkEndpoints.js`.
 *
 * @see effectiveScaleFactor for the consumer the old version got wrong
 */
export function hasUsableDimensions(value) {
  return value === 'auto' || (typeof value === 'number' && !Number.isNaN(value));
}

/**
 * The scale factor to apply to a node's measurements.
 *
 * Forced to 1 for an open combo or a fully auto-sized node: both derive their size *from* their
 * contents, so scaling the result would feed back into the measurement it came from. Everything
 * else uses the node's own factor.
 *
 * DEFECT FIXED alongside `hasUsableDimensions`. The `sizesItself` default used to read
 * `isAutoDimension`, so an explicitly sized node with an `e` of 3 was scaled by 3 where the artifact
 * scales it by 1. The one caller that relies on the default — `interactionController.js`, refreshing a
 * cached scale factor — was therefore wrong for every sized node. `nodeWidgetBuilder.js` passes the
 * value explicitly and was unaffected.
 *
 * @param {boolean} [open] defaults to the node's combo state
 * @param {boolean} [sizesItself] defaults to both dimensions being usable
 */
export function effectiveScaleFactor(
  node,
  open = isOpenCombo(node),
  sizesItself = hasUsableDimensions(node.w) && hasUsableDimensions(node.h)
) {
  return open || sizesItself ? 1 : node.e || 1;
}

/**
 * Scratch for halo bounds: `[x1, y1, x2, y2, centreX, centreY]`.
 *
 * Reused across calls, since halo bounds are recomputed per node per frame.
 */
export function createHaloScratch() {
  return new Float32Array(6);
}

/**
 * Writes a halo's bounds and centre into `out`.
 *
 * A halo is expressed *relative to the node it surrounds*: `dx`/`dy` offset its centre as a
 * percentage of the node's half-extents, and `e` scales its radius against them. That keeps a
 * halo definition reusable across nodes of different sizes.
 *
 * With no halo, the node's own bounds are written and the centre left at the origin.
 *
 * @param {Float32Array|number[]} out length >= 6, written in place
 * @param {{dx: number, dy: number, e: number}|undefined} halo
 * @returns {Float32Array|number[]} `out`
 */
export function writeHaloBounds(out, halo, halfWidth, halfHeight) {
  if (!halo) {
    out[0] = -halfWidth;
    out[1] = -halfHeight;
    out[2] = halfWidth;
    out[3] = halfHeight;
    out[4] = 0;
    out[5] = 0;
    return out;
  }

  out[4] = (halo.dx / 100) * halfWidth;
  out[5] = (halo.dy / 100) * halfHeight;

  const radiusX = halo.e * halfWidth;
  const radiusY = halo.e * halfHeight;
  out[0] = out[4] - radiusX;
  out[1] = out[5] - radiusY;
  out[2] = out[4] + radiusX;
  out[3] = out[5] + radiusY;

  return out;
}
