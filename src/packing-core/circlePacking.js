/**
 * Circle packing: resolve overlaps between sized nodes while keeping them near
 * a focal point.
 *
 * Two strategies:
 *
 * `InterleavingCircles` lays circles out deterministically in concentric rings,
 * largest first, sizing each ring by angular budget. It interleaves two passes
 * per ring (stepping by 2, then filling the gaps) so large and small circles
 * alternate around the ring instead of clustering.
 *
 * `Solver` is iterative and topological. It triangulates the centres, keeps only
 * edges between circles that actually threaten to overlap, and relaxes along
 * those edges. A per-node `ss` scale lets some nodes move more than others, and
 * `ul` biases each correction so the node further from the focal point yields
 * more ground.
 *
 * Refactored from the minified bundle. Public names come from the `dl` namespace
 * object at line 4084:
 *   il -> InterleavingCircles   sl -> Solver
 * Internal:
 *   rl -> signOf                al -> focalDistances
 *   ll -> buildRelaxationEdges  cl -> extraOverlapPairs
 *   ul -> overlapBias
 *
 * CORRUPTION FIXED in `buildRelaxationEdges` — see below and GAPS.md §2.
 */

import * as boxes from '../geometry/box.js';
import { SMALL_EPSILON } from '../core/random.js';
import { fillSequential } from '../core/arrayOps.js';
import { AdjacencyGraph } from '../graph-core/adjacencyGraph.js';
import { allocateVertexInts, bfs } from '../graph-core/graphTraversal.js';
import { edgesOf, triangulateSubset } from '../geometry/delaunay.js';
import { empty, fromArray, pairs as pairIterator } from '../core/lazyIterators.js';
import { tensorOfShape } from '../geometry/tensor.js';

const signOf = value => (value > 0 ? 1 : -1);

/* ------------------------------------------------------- ring layout */

export class InterleavingCircles {
  /**
   * @param {number} [padding] gap to leave between circles
   * @param {number} [rotation] angular offset of the first ring, in radians
   */
  constructor(padding = 0, rotation = 0) {
    this.padding = padding;
    this.rotation = rotation;
  }

  /**
   * Positions circles in rings around `centre`, largest first.
   *
   * @param {{x: number, y: number}} centre
   * @param {object} xs mutable per-node x
   * @param {object} ys mutable per-node y
   * @param {object} radii per-node radius
   * @param {number} [startRadius] inner radius to begin at; 0 places the largest
   *   circle at the centre
   * @param {Int32Array} [order] scratch index array, sorted in place
   * @returns {number} the radius consumed, so callers can nest layouts
   */
  applyTo(centre, xs, ys, radii, startRadius = 0, order) {
    if (radii.size === 0) return startRadius;

    let scratch = order;
    if (scratch === undefined) scratch = fillSequential(new Int32Array(radii.size));

    // Largest first, so big circles claim the inner rings.
    Array.prototype.sort.call(scratch, (a, b) => radii.get(b) - radii.get(a));

    let placed = 0;
    let radius = startRadius;

    // With no inner radius the first circle sits on the centre itself.
    if (radius === 0) {
      const first = scratch[placed];
      xs.set(first, centre.x);
      ys.set(first, centre.y);
      radius += radii.get(first) + this.padding;
      placed++;
    }

    const rotation = this.rotation;
    const HALF_TURN = Math.PI;
    const FULL_TURN = 2 * HALF_TURN;
    const total = scratch.length;

    while (placed < total) {
      const ring = this.sizeRing(scratch, placed, radii, radius, HALF_TURN);

      // First pass takes every other circle across the top half...
      let positioned = this.positionRing(
        centre, xs, ys, radii, scratch, placed, 2, rotation, HALF_TURN + rotation, radius
      );

      // ...then the gaps are filled. The last ring winds backwards from a full
      // turn so it closes onto the start rather than leaving a wedge.
      positioned += placed + ring.n >= total
        ? this.positionRing(centre, xs, ys, radii, scratch, placed, 1,
            FULL_TURN + rotation, FULL_TURN + rotation, radius, -1)
        : this.positionRing(centre, xs, ys, radii, scratch, placed, 1,
            HALF_TURN + rotation, FULL_TURN + rotation, radius);

      radius += 2 * ring.meanRadius + this.padding;
      placed += positioned;
    }

    return radius;
  }

  /**
   * How many of the remaining circles fit in one ring at `radius`, by spending
   * an angular budget.
   *
   * @returns {{n: number, meanRadius: number}}
   */
  sizeRing(order, from, radii, radius, budget = 2 * Math.PI) {
    let count = 0;
    let radiusSum = 0;
    let remaining = budget;

    let at = from;
    while (at < order.length) {
      const node = order[at++];
      remaining -= (2 * (radii.get(node) + 0.5 * this.padding)) / radius;
      if (remaining < 0) break;

      radiusSum += radii.get(node);
      count++;
    }

    return { n: count, meanRadius: count > 0 ? radiusSum / count : 0 };
  }

  /**
   * Walks circles onto an arc, consuming each one's angular width.
   *
   * Stops when the next circle would cross `endAngle` — detected by the sign of
   * the remaining sweep flipping. Placed entries are marked -1 in `order` so the
   * interleaved second pass skips them.
   *
   * @param {number} step stride through `order`; 2 on the first pass, 1 on the second
   * @param {number} direction 1 for anticlockwise, -1 for clockwise
   * @returns {number} how many circles were placed
   */
  positionRing(centre, xs, ys, radii, order, from, step, startAngle, endAngle, radius, direction = 1) {
    let placed = 0;
    let angle = startAngle;
    const initialSign = signOf(startAngle - endAngle);

    for (let at = from; at < order.length; at += step) {
      const node = order[at];
      if (node < 0) continue; // already placed by the other pass

      const nodeRadius = radii.get(node) + 0.5 * this.padding;
      const halfWidth = direction * (nodeRadius / (nodeRadius + radius));

      if (initialSign !== signOf(angle + 2 * halfWidth - endAngle)) break;

      xs.set(node, centre.x + Math.cos(angle + halfWidth) * (nodeRadius + radius));
      // Screen y grows downward, so subtract.
      ys.set(node, centre.y - Math.sin(angle + halfWidth) * (nodeRadius + radius));

      order[at] = -1;
      angle += 2 * halfWidth;
      placed++;
    }

    return placed;
  }
}

/* --------------------------------------------------- iterative solver */

/**
 * Distance from `focalPoint` to each node, plus its radius, and the index of the
 * nearest node.
 *
 * The `distance + radius` ordering is what makes the relaxation tree grow
 * outward from the focal point.
 */
function focalDistances(focalPoint, xs, ys, radii) {
  const count = xs.size;
  const distances = new Float32Array(count);
  let nearest = -1;
  let nearestDistance = Infinity;

  for (let node = 0; node < count; node++) {
    const dx = xs.get(node) - focalPoint.x;
    const dy = ys.get(node) - focalPoint.y;
    const distance = Math.sqrt(dx * dx + dy * dy);

    distances[node] = distance + radii.get(node);

    if (distance < nearestDistance) {
      nearest = node;
      nearestDistance = distance;
    }
  }

  return { min: nearest, distances };
}

/**
 * Selects the edges to relax along, and a predecessor tree pointing inward.
 *
 * Walking breadth-first from the focal node, each node keeps only neighbours
 * that are closer to the focal point than it is, of which the closest becomes
 * its predecessor.
 *
 * CORRUPTION FIXED: the artifact used a single name `d` for two different
 * things — the `vs` output array (`let d = Ds(a)`, written as `d[h++] = t`) and
 * a running minimum distance (`d = g`, compared as `g < d`). Once the first
 * assignment turned it into a number, the array write became a no-op property
 * set on a primitive, and before that `g < d` compared a number against a typed
 * array, which is always false. So no predecessor was ever recorded and `vs`
 * came back empty, leaving `pack()` with nothing to relax.
 *
 * The two are separated here. The minimum is reset per node, which is what the
 * per-node "closest inward neighbour" semantics require; the artifact's single
 * shared variable makes the original intent unrecoverable on this point.
 *
 * @param {Function} shouldRelax `(a, b) => boolean`
 * @param {object} [weights] optional per-node weights; a node with weight <= 0
 *   is not eligible to be a predecessor
 */
function buildRelaxationEdges(focalNode, distances, scales, graph, shouldRelax, weights) {
  const validEdges = graph.countEdges() - graph.countInvalidIncidence();
  const vertexCount = graph.countVertices();
  const weighted = weights !== undefined;

  const predecessors = allocateVertexInts(vertexCount);
  let relaxEdges = allocateVertexInts(2 * validEdges);
  let treeNodes = allocateVertexInts(vertexCount);

  if (vertexCount === 0 || validEdges === 0) {
    return { predecessors, es: relaxEdges, vs: treeNodes };
  }

  const adjacency = graph.adjacency();
  const search = bfs(focalNode, graph, predecessors);

  let edgeCount = 0;
  let treeCount = 0;
  let step = { value: focalNode, done: false };

  for (; step.done === false; step = search.next()) {
    const node = step.value;
    const scale = scales.get(node);
    const nodeDistance = distances[node];

    adjacency.reset(node);

    let nearest = -1;
    let nearestDistance = Infinity;

    for (let neighbourStep = adjacency.next(); neighbourStep.done === false; neighbourStep = adjacency.next()) {
      const neighbour = neighbourStep.value;
      const neighbourScale = scales.get(neighbour);
      const neighbourDistance = distances[neighbour];

      // Only look inward, and skip pairs that cannot move at all.
      if (neighbourDistance > nodeDistance || scale + neighbourScale < SMALL_EPSILON) continue;

      if (shouldRelax(node, neighbour)) {
        relaxEdges[edgeCount++] = node;
        relaxEdges[edgeCount++] = neighbour;
      }

      const eligible = !weighted || weights.get(neighbour) > 0;
      if (neighbourDistance < nearestDistance && eligible) {
        nearest = neighbour;
        nearestDistance = neighbourDistance;
      }
    }

    if (nearest >= 0 && scale > SMALL_EPSILON) {
      predecessors[node] = nearest;
      treeNodes[treeCount++] = node;
    }
  }

  relaxEdges = relaxEdges.subarray(0, edgeCount);
  treeNodes = treeNodes.subarray(0, treeCount);

  return { predecessors, es: relaxEdges, vs: treeNodes };
}

/**
 * Extra overlap candidates the triangulation misses: pairs two hops apart whose
 * circles are close enough relative to their combined radius to be worth
 * relaxing.
 */
function extraOverlapPairs(graph, xs, ys, radii) {
  const vertexCount = graph.countVertices();
  const outer = graph.adjacency();
  const inner = graph.adjacency();
  const extra = [];

  for (let node = 0; node < vertexCount; node++) {
    outer.reset(node);
    const nodeRadius = radii.get(node);

    for (let step = outer.next(); !step.done; step = outer.next()) {
      const neighbour = step.value;

      // Only bridge through a smaller neighbour, to avoid duplicating work.
      if (radii.get(neighbour) < nodeRadius) {
        inner.reset(neighbour);

        for (let farStep = inner.next(); !farStep.done; farStep = inner.next()) {
          const far = farStep.value;
          if (far <= node) continue;

          const combined = nodeRadius + radii.get(far);
          const dx = xs.get(far) - xs.get(node);
          const dy = ys.get(far) - ys.get(node);
          const gap = Math.sqrt(dx * dx + dy * dy) - combined;

          if (gap < 0.5 * combined) extra.push(node, far);
        }
      }

      if (node < neighbour) extra.push(node, neighbour);
    }
  }

  return extra;
}

/**
 * How to split an overlap correction between two circles, as a fraction to give
 * the first.
 *
 * Different scales split in proportion to them; equal scales fall back to the
 * focal point, so the circle further out yields more.
 */
function overlapBias(ax, ay, bx, by, aRadius, bRadius, aScale, bScale, focalPoint) {
  let bias = 0;

  if (aScale !== bScale) {
    bias = (aScale - bScale) / (aScale + bScale);
  } else {
    const aFocal = Math.sqrt((ax - focalPoint.x) ** 2 + (ay - focalPoint.y) ** 2);
    const bFocal = Math.sqrt((bx - focalPoint.x) ** 2 + (by - focalPoint.y) ** 2);
    const nearestEdge = Math.min(aFocal - aRadius, bFocal - bRadius);
    bias = (aFocal - aRadius - (bFocal - bRadius)) /
           (Math.max(aFocal + aRadius, bFocal + bRadius) - nearestEdge);
  }

  return 0.5 * (1 + bias);
}

export class Solver {
  /**
   * @param {number} [padding]
   * @param {{x: number, y: number}} focalPoint circles are pulled toward this
   * @param {boolean} [robust] allow the triangulation to retry with jitter
   * @param {Function} [perturb] random source, required when `robust`
   */
  constructor(padding = 0, focalPoint, robust = true, perturb) {
    this.padding = padding;
    this.focalPoint = focalPoint;
    this.robust = robust;
    this.perturb = perturb;
    this.state = null;
  }

  /**
   * Prepares the relaxation structure. Must be called before `pack` or `solve`.
   *
   * `xs` and `ys` must be rank-1 tensor views, not plain property maps: with
   * more than two nodes this triangulates them, and the triangulation calls
   * `minMax`, which needs the tensor iteration protocol. They are also mutated,
   * so they must be writable. `radii` and `scales` only need `get`.
   *
   * @param {object} scales optional per-node movement scale; defaults to 1
   * @returns {[number, number]|null} null on success, or the triangulation
   *   failure range
   */
  build(xs, ys, radii, scales, weights) {
    const count = xs.size;
    const padding = this.padding;

    const nodeScales = scales != null ? scales : tensorOfShape([count], 'f32', 1);
    const graph = new AdjacencyGraph('u', false);
    const triangles = [];

    if (count > 2) {
      const failure = triangulateSubset(
        fillSequential(new Int32Array(count)), xs, ys, triangles,
        this.robust ? count : 0, this.perturb
      );
      if (failure !== null) return failure;

      graph.build(edgesOf(triangles), count);

      const extra = extraOverlapPairs(graph, xs, ys, radii);
      if (extra.length > 0) graph.build(pairIterator(fromArray(extra)), count);
    } else if (count === 2) {
      graph.build(fromArray([[0, 1]]), count);

      // Coincident pair: nudge them apart so the direction is defined.
      const dx = xs.get(0) - xs.get(1);
      const dy = ys.get(0) - ys.get(1);
      if (Math.sqrt(dx * dx + dy * dy) < SMALL_EPSILON) {
        xs.set(1, xs.get(1) + 2 * SMALL_EPSILON);
      }
    } else {
      graph.build(empty(), count);
    }

    const shouldRelax = (a, b) => {
      const dx = xs.get(a) - xs.get(b);
      const dy = ys.get(a) - ys.get(b);
      const distance = Math.sqrt(dx * dx + dy * dy);
      const needed = radii.get(a) + radii.get(b) + padding;
      // Relax when they are closer than twice the required separation.
      return distance - needed < needed;
    };

    const { min: root, distances } = focalDistances(this.focalPoint, xs, ys, radii);
    const tree = buildRelaxationEdges(root, distances, nodeScales, graph, shouldRelax, weights);

    this.state = {
      root, xs, ys, rs: radii, es: tree.es, triangles,
      predecessors: tree.predecessors, vs: tree.vs, ss: nodeScales,
    };

    return null;
  }

  /**
   * One inward pass: pulls the root toward the focal point, then draws each node
   * to its predecessor's separation distance.
   *
   * @returns {number} mean squared separation error, for convergence testing
   */
  pack(strength = 0.5) {
    const { xs, ys, rs, predecessors, vs, ss, root } = this.state;
    const { focalPoint, padding } = this;

    if (root >= 0) {
      const weight = ss.get(root) * strength;
      xs.set(root, weight * focalPoint.x + (1 - weight) * xs.get(root));
      ys.set(root, weight * focalPoint.y + (1 - weight) * ys.get(root));
    }

    const paddingBias = padding * strength * 0.5;
    const count = vs.length;
    let squaredError = 0;

    for (let at = 0; at < count; at++) {
      const node = vs[at];
      const parent = predecessors[node];

      const x = xs.get(node);
      const y = ys.get(node);
      const dx = xs.get(parent) - x;
      const dy = ys.get(parent) - y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const wanted = rs.get(node) + rs.get(parent) + padding;

      if (distance <= SMALL_EPSILON) continue;

      const inverse = 1 / distance;
      let move = (distance - wanted) * inverse;
      squaredError += move * move;

      // Pulling inward is damped more than pushing apart, so overlaps resolve
      // faster than gaps close.
      if (move > 0) move = move * move + paddingBias * inverse;

      move *= strength * ss.get(node);
      xs.set(node, x + dx * move);
      ys.set(node, y + dy * move);
    }

    return count > 0 ? squaredError / count : 0;
  }

  /** Blends every node toward the given target positions. */
  packTowards(targetXs, targetYs, strength = 0.5) {
    const { xs, ys, ss } = this.state;
    const count = xs.size;

    for (let node = 0; node < count; node++) {
      const weight = ss.get(node) * strength;
      xs.set(node, weight * targetXs.get(node) + (1 - weight) * xs.get(node));
      ys.set(node, weight * targetYs.get(node) + (1 - weight) * ys.get(node));
    }
  }

  /**
   * Iteratively separates overlapping pairs.
   *
   * @param {number} iterations maximum passes
   * @param {number} [strength] fraction of each overlap to correct per pass
   * @param {number} [tolerance] overlap small enough to ignore
   * @returns {number} how many pairs still overlapped on the final pass
   */
  solve(iterations, strength = 0.5, tolerance) {
    const slack = tolerance != null ? tolerance : Math.max(0.25 * this.padding, SMALL_EPSILON);
    const { padding, focalPoint } = this;
    const { xs, ys, rs, es, ss } = this.state;

    let remaining = iterations;
    let overlapping = 0;

    do {
      overlapping = 0;

      for (let at = 0; at < es.length; ) {
        const a = es[at++];
        const b = es[at++];

        const ax = xs.get(a);
        const ay = ys.get(a);
        const aRadius = rs.get(a);
        const bx = xs.get(b);
        const by = ys.get(b);
        const bRadius = rs.get(b);

        let dx = bx - ax;
        let dy = by - ay;
        const distance = Math.sqrt(dx * dx + dy * dy);
        const wanted = aRadius + bRadius + padding;

        if (distance + slack >= wanted || distance <= 0) continue;

        overlapping++;

        const bias = overlapBias(ax, ay, bx, by, aRadius, bRadius, ss.get(a), ss.get(b), focalPoint);
        const correction = strength * ((distance - wanted) / distance);

        dx *= correction;
        dy *= correction;

        xs.set(a, ax + bias * dx);
        ys.set(a, ay + bias * dy);
        xs.set(b, bx - (1 - bias) * dx);
        ys.set(b, by - (1 - bias) * dy);
      }
    } while (--remaining > 0 && overlapping > 0);

    return overlapping;
  }
}

/** Namespace matching the bundle's `dl`. */
export const circlePacking = {
  __proto__: null,
  InterleavingCircles,
  Solver,
};
