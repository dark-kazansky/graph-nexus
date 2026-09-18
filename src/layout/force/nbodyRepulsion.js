/**
 * Barnes-Hut repulsion for the organic layout.
 *
 * **There are two quadtrees in this codebase.** `quadtree.js` holds a Morton-order one: points sorted
 * once by Z-order code, nodes as `[begin, end]` index ranges into that array, no box stored per node,
 * nothing allocated per query. This is the *other* kind — a classic pointer tree, one object per node
 * with an explicit box and at most one point per leaf. They are not interchangeable and neither is
 * dead code: this one is built fresh each tick from a plain `{id: node}` dictionary, which is what the
 * organic layout works with, whereas the Morton tree needs its points marshalled into parallel typed
 * arrays first.
 *
 * The approximation is the usual one: a subtree far enough away is collapsed to its centre of mass, so
 * the pass is O(n log n) instead of O(n²).
 *
 * Refactored from the minified bundle:
 *   cm/um/dm charge constants   fm -> makeQuadNode   hm -> insertIntoChild
 *   gm -> insertPoint           pm -> visitQuadtree  mm -> accumulateCharge
 *   bm -> applyRepulsion
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { boxAroundPoints } from '../../geometry/geometry.js';
import { STYLE } from '../../core/constants.js';

const BASE_RADIUS = STYLE.baseRadius;

/**
 * Charge grows with radius raised to this power.
 *
 * Above 1, so a node twice the size repels more than twice as hard — which is what keeps a large node
 * from being crowded by small ones that individually out-vote it.
 */
const CHARGE_EXPONENT = 1.35;

/** Normaliser, so a node of exactly `BASE_RADIUS` has charge `BASE_RADIUS` before the link boost. */
const CHARGE_NORMALISER = BASE_RADIUS ** CHARGE_EXPONENT;

/**
 * Below this inverse distance a repulsion is skipped as negligible.
 *
 * `1e-3.8`, i.e. a separation beyond about 6300 units. Cheap early-out for the far field, which the
 * Barnes-Hut opening test alone would still walk.
 */
const MIN_INVERSE_DISTANCE = 0.00015848931924611142;

/**
 * Inverse distance is clamped here, bounding the force between very close nodes.
 *
 * Note this bounds the *magnitude* only. Two **exactly** coincident nodes still receive zero
 * displacement, because the force is applied as `offset * scale` and both offset components are 0 —
 * there is no direction to push along. So the clamp rescues near-coincidence, not coincidence, and
 * genuinely stacked nodes never separate through repulsion alone. See GAPS.md §5.
 */
const MAX_INVERSE_DISTANCE = 1e5;

/** Barnes-Hut opening angle: a node is collapsed when `width / distance` falls below this. */
const THETA = 0.5;

/**
 * Guard against dividing by zero for coincident points.
 *
 * Prevents an Infinity or NaN inverse distance. It does *not* give coincident nodes a direction to
 * separate along — see `MAX_INVERSE_DISTANCE`.
 */
const MIN_DISTANCE = 0.0001;

/** Points closer than this are treated as the same location and forced into a deeper cell. */
const COINCIDENT_TOLERANCE = 0.01;

/**
 * A node's repulsive charge.
 *
 * Two factors. Radius, superlinearly. And connectivity: a node with more distinct neighbours gets more
 * charge, so hubs clear space around themselves rather than being buried by their own neighbours.
 *
 * Note `lc || 1` — an isolated node counts as having one neighbour, so it is not left with minimal
 * charge and allowed to clump with other isolated nodes.
 */
function chargeOf(node) {
  const bySize = BASE_RADIUS * node.r ** CHARGE_EXPONENT / CHARGE_NORMALISER;
  const byConnectivity = 1 + (node.lc ? node.lc : 1) / 3;
  return bySize * byConnectivity;
}

/** An empty leaf covering the given box. */
export function makeQuadNode(x1, y1, x2, y2) {
  return { leaf: true, nodes: {}, point: null, x1, y1, x2, y2 };
}

/**
 * Pushes a point down into the appropriate quadrant, subdividing as needed.
 *
 * Quadrant index is `(south ? 2 : 0) + (east ? 1 : 0)`, so children are keyed 0..3 in reading order.
 * The parent's box is halved in place to derive the child's, and the parent stops being a leaf.
 */
function insertIntoChild(node, point) {
  let { x1, y1, x2, y2 } = node;

  const midX = 0.5 * (x1 + x2);
  const midY = 0.5 * (y1 + y2);

  const east = point.x >= midX;
  const south = point.y >= midY;
  const quadrant = (south ? 2 : 0) + (east ? 1 : 0);

  node.leaf = false;

  if (east) x1 = midX; else x2 = midX;
  if (south) y1 = midY; else y2 = midY;

  if (!node.nodes[quadrant]) node.nodes[quadrant] = makeQuadNode(x1, y1, x2, y2);

  insertPoint(node.nodes[quadrant], point);
}

/**
 * Inserts a point, splitting a leaf that already holds one.
 *
 * The coincident case is the subtle part. Two points at the same place would subdivide forever, so when
 * the existing point is within `COINCIDENT_TOLERANCE` (by Manhattan distance) only the *new* point is
 * pushed down and the existing one stays put. The leaf therefore ends up holding a point *and*
 * children — an intentionally mixed node, which is why `accumulateCharge` adds a node's own point on
 * top of its children rather than treating the two as alternatives.
 */
export function insertPoint(node, point) {
  if (!node.leaf) {
    insertIntoChild(node, point);
    return;
  }

  const existing = node.point;

  if (!existing) {
    node.point = point;
    return;
  }

  if (Math.abs(existing.x - point.x) + Math.abs(existing.y - point.y) < COINCIDENT_TOLERANCE) {
    insertIntoChild(node, point);
    return;
  }

  // Genuinely distinct: both go down, and this node keeps neither.
  node.point = null;
  insertIntoChild(node, existing);
  insertIntoChild(node, point);
}

/**
 * Walks the tree, descending only where `visit` returns falsy.
 *
 * The predicate's return value is an instruction, not a result: truthy means "handled, do not descend".
 * That is what makes the Barnes-Hut cutoff a property of the visitor rather than of the walk.
 */
export function visitQuadtree(visit, node) {
  if (visit(node)) return;

  const children = node.nodes;
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    if (children[quadrant]) visitQuadtree(visit, children[quadrant]);
  }
}

/**
 * Accumulates total charge, total size and centre of mass, bottom-up.
 *
 * `pointCharge` is kept separately from `charge` because a mixed node — one holding both a point and
 * children, per the coincident case above — needs to apply its own point individually when the subtree
 * is too close to collapse.
 *
 * A node with no charge gets a centre of mass at the origin rather than NaN.
 */
export function accumulateCharge(node) {
  let weightedX = 0;
  let weightedY = 0;

  node.charge = 0;
  node.size = 0;

  if (!node.leaf) {
    const children = node.nodes;
    for (let quadrant = 0; quadrant < 4; quadrant++) {
      const child = children[quadrant];
      if (!child) continue;

      accumulateCharge(child);
      node.charge += child.charge;
      node.size += child.size;
      weightedX += child.charge * child.cx;
      weightedY += child.charge * child.cy;
    }
  }

  if (node.point) {
    const charge = chargeOf(node.point);
    node.pointCharge = charge;
    node.charge += charge;
    node.size += node.point.r;
    weightedX += charge * node.point.x;
    weightedY += charge * node.point.y;
  }

  node.cx = node.charge ? weightedX / node.charge : 0;
  node.cy = node.charge ? weightedY / node.charge : 0;
}

/**
 * Accumulates repulsive displacement into every node's `dx`/`dy`.
 *
 * The force is inverse-square despite the `invDistance ** 3` below: two of those powers normalise the
 * component offsets `(dx, dy)` into a direction, leaving one for the magnitude.
 *
 * @param {Object<string, object>} nodes each needs `x`, `y`, `r`, `lc`, `dx`, `dy`
 * @param {number} strength
 */
export function applyRepulsion(nodes, strength) {
  const bounds = boxAroundPoints(nodes);
  const { x1, y1 } = bounds;
  let { x2, y2 } = bounds;

  // Squared off: a quadtree halves both axes together, so a non-square root would give
  // progressively more elongated cells with depth and weaken the opening test.
  const width = x2 - x1;
  const height = y2 - y1;
  if (width > height) y2 = y1 + width; else x2 = x1 + height;

  /** The body currently being pushed. Held here so the visitor can close over it. */
  let body;

  /** Applies one repulsion. Note `invDistance` is last, matching the artifact's inner helper. */
  const push = (target, charge, offsetX, offsetY, invDistance) => {
    if (invDistance < MIN_INVERSE_DISTANCE) return;

    /*
     * The target's own charge is recomputed here rather than read from a cached field. Wasteful —
     * it is recalculated for every interaction the body takes part in — but preserved: caching it
     * would change nothing observable and the artifact never stores it on the vertex.
     */
    const scale = strength * chargeOf(target) * charge
      * invDistance * invDistance * invDistance;

    target.dx -= offsetX * scale;
    target.dy -= offsetY * scale;
  };

  const pushClamped = (target, charge, invDistance, offsetX, offsetY) =>
    push(target, charge, offsetX, offsetY, Math.min(invDistance, MAX_INVERSE_DISTANCE));

  /**
   * Decides whether a subtree can be collapsed for the current body.
   *
   * Returns truthy to stop descending: either the subtree was far enough to treat as one body, or it
   * carries no charge at all so there is nothing below worth visiting.
   */
  const considerNode = (node) => {
    if (node.point !== body) {
      const offsetX = node.cx - body.x;
      const offsetY = node.cy - body.y;
      const invDistance = 1 / Math.max(
        MIN_DISTANCE, Math.sqrt(offsetX * offsetX + offsetY * offsetY),
      );

      // The Barnes-Hut test: angular width below theta means the detail cannot matter.
      if ((node.x2 - node.x1) * invDistance < THETA) {
        pushClamped(body, node.charge, invDistance, offsetX, offsetY);
        return true;
      }

      // Too close to collapse, but a mixed node's own point still acts individually.
      if (node.point) pushClamped(body, node.pointCharge, invDistance, offsetX, offsetY);
    }

    return !node.charge;
  };

  const root = makeQuadNode(x1, y1, x2, y2);
  forEachValue(nodes, (node) => {
    insertPoint(root, node);
  });

  accumulateCharge(root);

  forEachValue(nodes, (node) => {
    body = node;
    visitQuadtree(considerNode, root);
  });
}
