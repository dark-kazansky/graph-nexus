/**
 * Mutable axis-aligned boxes, represented as `{ tl: {x, y}, br: {x, y} }`.
 *
 * Distinct from the `{x1, y1, x2, y2}` boxes in geometry.js: those are treated
 * as immutable values, whereas these are mutated in place and reused, for the
 * quadtree and layout hot paths. Several operations take an output parameter
 * for the same reason.
 *
 * Refactored from the bundle's `Hr` namespace (lines 2399-2458).
 *
 * WARNING: this namespace was the most heavily damaged part of the artifact.
 * Eight of its fifteen exports had lost their local declarations, and because
 * the assignments still resolved to unrelated module-level bindings, they
 * failed silently rather than raising a ReferenceError:
 *
 *   Hr.copy = e           // e was the array of API method names
 *   Hr.width = o          // o was the combo async-method array
 *   Hr.height = i         // i was expectsCallback()
 *   Hr.equals = l         // l was the EventEmitter class
 *   Hr.contains = c       // c was createEventBus()
 *   Hr.containsPoint = u  // u was the null event bus object
 *   Hr.intersects = g     // g was createHandlerRegistry()
 *   Hr.union = p          // p was the null handler registry
 *
 * All eight are RECONSTRUCTED here, plus `create`, which was separately
 * corrupted. See GAPS.md section 3; `npm run audit:namespaces` re-checks.
 *
 * Confidence varies by call site, so treat these differently:
 *   copy, width, height  - verified against real call sites
 *   contains             - signature fixed by its one call site,
 *                          `Hr.contains(aabb, x, y, 0)`: a point test with a
 *                          tolerance, NOT box-in-box containment
 *   equals, containsPoint, intersects, union
 *                        - never called anywhere in the bundle, so nothing
 *                          constrains them. Marked UNVERIFIED. Check them
 *                          against your own usage before relying on them.
 */

/** @typedef {{ tl: {x: number, y: number}, br: {x: number, y: number} }} Box */

/**
 * Box spanning the two corners, in either order.
 *
 * RECONSTRUCTED. The artifact's version attempted to normalize the corners but
 * had lost its temporary variable, so the swap corrupted the coordinates:
 *
 *   if (t > e) { e = t; t = n; }   // assigns a y-coordinate to x
 *   if (n > o) { o = n; n = t; }
 *
 * Rewritten as an explicit min/max, which is what the callers expect.
 */
export function create(x1, x2, y1, y2) {
  return {
    tl: { x: Math.min(x1, x2), y: Math.min(y1, y2) },
    br: { x: Math.max(x1, x2), y: Math.max(y1, y2) },
  };
}

/** RECONSTRUCTED. Independent copy. */
export function copy(box) {
  return {
    tl: { x: box.tl.x, y: box.tl.y },
    br: { x: box.br.x, y: box.br.y },
  };
}

/** Copies `from` into the existing box `into`, allocating nothing. */
export function copyTo(from, into) {
  into.tl.x = from.tl.x;
  into.tl.y = from.tl.y;
  into.br.x = from.br.x;
  into.br.y = from.br.y;
}

/** RECONSTRUCTED. */
export function width(box) {
  return box.br.x - box.tl.x;
}

/** RECONSTRUCTED. */
export function height(box) {
  return box.br.y - box.tl.y;
}

/** Moves the box so its top-left sits at (x, y), preserving its size. */
export function moveTo(box, x, y) {
  const currentWidth = box.br.x - box.tl.x;
  const currentHeight = box.br.y - box.tl.y;
  box.tl.x = x;
  box.tl.y = y;
  box.br.x = x + currentWidth;
  box.br.y = y + currentHeight;
}

/** @param {{x: number, y: number}} into reused output point */
export function center(box, into = { x: 0, y: 0 }) {
  into.x = box.tl.x + 0.5 * (box.br.x - box.tl.x);
  into.y = box.tl.y + 0.5 * (box.br.y - box.tl.y);
  return into;
}

/**
 * RECONSTRUCTED, UNVERIFIED. Exact corner equality.
 * No call site in the bundle constrains this. See GAPS.md section 3.
 */
export function equals(left, right) {
  return (
    left.tl.x === right.tl.x &&
    left.tl.y === right.tl.y &&
    left.br.x === right.br.x &&
    left.br.y === right.br.y
  );
}

/**
 * RECONSTRUCTED. True when the point (x, y) lies inside the box, edges
 * included, after growing the box by `tolerance` on every side.
 *
 * The signature is fixed by the sole call site, `Hr.contains(aabb, x, y, 0)` in
 * the quadtree build (line 2493), which tests a raw coordinate pair rather than
 * a box. An earlier version of this port assumed box-in-box containment, which
 * would have broken that call.
 */
export function contains(box, x, y, tolerance = 0) {
  return (
    x >= box.tl.x - tolerance &&
    x <= box.br.x + tolerance &&
    y >= box.tl.y - tolerance &&
    y <= box.br.y + tolerance
  );
}

/**
 * RECONSTRUCTED, UNVERIFIED. The `{x, y}` counterpart to `contains`.
 *
 * Nothing in the bundle calls this, so its intended signature and semantics
 * are guesses. See GAPS.md section 3.
 */
export function containsPoint(box, point) {
  return (
    point.x >= box.tl.x &&
    point.x <= box.br.x &&
    point.y >= box.tl.y &&
    point.y <= box.br.y
  );
}

/**
 * RECONSTRUCTED, UNVERIFIED. True when the boxes overlap; touching edges count
 * as intersecting, for consistency with `contains` treating edges as inside.
 * No call site in the bundle constrains this. See GAPS.md section 3.
 */
export function intersects(left, right) {
  return !(
    right.tl.x > left.br.x ||
    right.br.x < left.tl.x ||
    right.tl.y > left.br.y ||
    right.br.y < left.tl.y
  );
}

/**
 * RECONSTRUCTED, UNVERIFIED. Smallest box containing both.
 * No call site in the bundle constrains this. See GAPS.md section 3.
 *
 * @param {Box} [into] reused output; defaults to a new box
 */
export function union(left, right, into) {
  const target = into ?? { tl: { x: 0, y: 0 }, br: { x: 0, y: 0 } };
  target.tl.x = Math.min(left.tl.x, right.tl.x);
  target.tl.y = Math.min(left.tl.y, right.tl.y);
  target.br.x = Math.max(left.br.x, right.br.x);
  target.br.y = Math.max(left.br.y, right.br.y);
  return target;
}

/** Grows the box to exactly the given size, keeping its centre fixed. */
export function resize(box, newWidth, newHeight) {
  resizeBy(box, newWidth - (box.br.x - box.tl.x), newHeight - (box.br.y - box.tl.y));
}

/** Grows the box by the given amounts, split evenly about the centre. */
export function resizeBy(box, deltaWidth, deltaHeight) {
  const halfWidth = 0.5 * deltaWidth;
  const halfHeight = 0.5 * deltaHeight;
  box.tl.x -= halfWidth;
  box.tl.y -= halfHeight;
  box.br.x += halfWidth;
  box.br.y += halfHeight;
}

/** Scales the box about its centre. */
export function scale(box, scaleX, scaleY) {
  resize(box, (box.br.x - box.tl.x) * scaleX, (box.br.y - box.tl.y) * scaleY);
}

/** Namespace matching the bundle's `Hr`. */
export const boxes = {
  copy,
  copyTo,
  width,
  height,
  create,
  moveTo,
  center,
  equals,
  contains,
  containsPoint,
  resize,
  resizeBy,
  scale,
  intersects,
  union,
};
