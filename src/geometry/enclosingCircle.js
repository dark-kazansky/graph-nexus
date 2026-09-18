/**
 * Smallest enclosing circle of a set of circles, and a path-stress measure.
 *
 * The enclosing circle uses Welzl's algorithm, driven by an explicit state
 * machine rather than recursion so a large input cannot overflow the stack. The
 * support set `R` never exceeds three circles, since three suffice to determine
 * the boundary.
 *
 * Refactored from the minified bundle. `yl` is exported as `radialExtents` and
 * `fl` as `fastStress` by the layout namespace at line 4257:
 *   fl -> fastStress          yl -> radialExtents
 * Internal:
 *   hl -> enclosesCircle      gl -> circleFromTwo
 *   pl -> circleFromThree     ml -> enclosingCircleOf
 *
 * CORRUPTION FIXED in `enclosingCircleOf` — see below and GAPS.md §2.
 */

import { SMALL_EPSILON } from '../core/random.js';
import { normalise } from './delaunay.js';
import { bfs } from '../graph-core/graphTraversal.js';

/**
 * Spreads a per-vertex stress value outward from `seed`, so vertices on paths
 * that bend sharply away from the radial direction score higher.
 *
 * Each vertex inherits half its predecessor's value, raised where the path turns
 * — the cosine term peaks when the step reverses direction relative to the seed.
 *
 * @param {number} seed vertex to measure from
 * @param {object} positions per-vertex `{x, y}`
 * @param {object} graph
 * @param {Int32Array} [predecessors] filled by the traversal
 * @param {Float32Array} [out] receives the per-vertex stress
 * @returns {number} mean stress over the vertices reached
 */
export function fastStress(seed, positions, graph, predecessors, out) {
  const seedPosition = positions.get(seed);
  const search = bfs(seed, graph, predecessors);

  out[seed] = 0;
  let reached = 0;
  let total = 0;

  for (let step = search.next(); step.done === false; step = search.next(), reached++) {
    const vertex = step.value;
    const parent = predecessors[vertex];

    let stress = 0.5 * out[parent];

    if (parent !== seed) {
      const parentPosition = positions.get(parent);
      const vertexPosition = positions.get(vertex);

      // Radial direction from the seed, against the direction of this step.
      const radial = normalise(
        parentPosition.x - seedPosition.x,
        parentPosition.y - seedPosition.y
      );
      const step2 = normalise(
        vertexPosition.x - parentPosition.x,
        vertexPosition.y - parentPosition.y
      );

      const alignment = radial.x * step2.x + radial.y * step2.y;
      // 1 when the step doubles back, 0 when it continues straight out.
      const turn = 0.5 + 0.5 * Math.cos(0.5 * Math.PI * (alignment + 1));
      stress = Math.max(stress, turn * turn * turn);
    }

    out[vertex] = stress;
    total += stress;
  }

  return reached > 0 ? total / reached : 0;
}

/* ------------------------------------------------------ enclosing circle */

/**
 * True when `outer` fully contains `inner`, with a relative tolerance so
 * floating-point noise does not cause an endless refinement loop.
 */
function enclosesCircle(outer, inner) {
  const { x: ox, y: oy, r: outerRadius } = outer;
  const { x: ix, y: iy, r: innerRadius } = inner;

  if (innerRadius > outerRadius) return false;

  const tolerance = SMALL_EPSILON + outerRadius * SMALL_EPSILON;
  const centreDistance = Math.sqrt((ox - ix) * (ox - ix) + (oy - iy) * (oy - iy));

  return centreDistance + innerRadius <= outerRadius + tolerance;
}

/** Smallest circle enclosing two circles: the one spanning their far edges. */
function circleFromTwo(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const radiusDelta = b.r - a.r;
  const centreDistance = Math.sqrt(dx * dx + dy * dy);

  return {
    x: (a.x + b.x + (dx / centreDistance) * radiusDelta) / 2,
    y: (a.y + b.y + (dy / centreDistance) * radiusDelta) / 2,
    r: (centreDistance + a.r + b.r) / 2,
  };
}

/**
 * Smallest circle enclosing three circles — the Apollonius problem for internal
 * tangency, solved as a quadratic in the unknown radius.
 *
 * The near-zero branch is a series expansion used when the quadratic degenerates
 * to linear, which happens when the three circles have nearly equal radii.
 */
function circleFromThree(a, b, c) {
  const abx = 2 * (a.x - b.x);
  const aby = 2 * (a.y - b.y);
  const abr = 2 * (b.r - a.r);
  const abConst = a.x * a.x + (a.y * a.y - a.r * a.r - b.x * b.x - b.y * b.y) + b.r * b.r;

  const acx = 2 * (a.x - c.x);
  const acy = 2 * (a.y - c.y);
  const acr = 2 * (c.r - a.r);
  const acConst = a.x * a.x + (a.y * a.y - a.r * a.r - c.x * c.x - c.y * c.y) + c.r * c.r;

  const determinant = acx * aby - abx * acy;

  const xOffset = (aby * acConst - acy * abConst) / determinant - a.x;
  const xSlope = (acy * abr - aby * acr) / determinant;
  const yOffset = (acx * abConst - abx * acConst) / determinant - a.y;
  const ySlope = (abx * acr - acx * abr) / determinant;

  const quadratic = xSlope * xSlope + ySlope * ySlope - 1;
  const linear = 2 * (xOffset * xSlope + yOffset * ySlope + a.r);
  const constant = xOffset * xOffset + yOffset * yOffset - a.r * a.r;

  const radius =
    Math.abs(quadratic) < SMALL_EPSILON
      ? -constant / linear - (quadratic * constant * constant) / (linear * linear) / linear
      : (-linear - Math.sqrt(linear * linear - constant * (4 * quadratic))) / (2 * quadratic);

  return {
    x: xOffset + xSlope * radius + a.x,
    y: yOffset + ySlope * radius + a.y,
    r: radius,
  };
}

/**
 * Circle determined by a support set of up to three circles.
 *
 * CORRUPTION FIXED: the artifact read the support circles as named properties of
 * the circle array — `t.arrange`, `t.createLink`, `t.filter` — instead of
 * indexing it by the support set. Eight substitutions in this one function. All
 * three reads yield `undefined`, so `circleFromTwo`/`circleFromThree` would
 * destructure undefined and throw a TypeError, meaning `radialExtents` was
 * broken outright for any input needing two or more support circles.
 *
 * @param {object[]} circles
 * @param {number[]} support indices into `circles`, length 0-3
 */
function enclosingCircleOf(circles, support) {
  switch (support.length) {
    case 0:
      return { x: 0, y: 0, r: 0 };

    case 1:
      return circles[support[0]];

    case 2:
      return circleFromTwo(circles[support[0]], circles[support[1]]);

    default: {
      let candidate = circleFromThree(circles[support[0]], circles[support[1]], circles[support[2]]);

      // A negative radius means the three-circle solution is degenerate; fall
      // back to the largest of the pairwise circles.
      if (!(candidate.r >= 0)) {
        const ab = circleFromTwo(circles[support[0]], circles[support[1]]);
        const ac = circleFromTwo(circles[support[0]], circles[support[2]]);
        const bc = circleFromTwo(circles[support[1]], circles[support[2]]);

        candidate = ab.r > ac.r ? ab : ac;
        candidate = candidate.r > bc.r ? candidate : bc;
      }

      return candidate;
    }
  }
}

/**
 * Smallest circle enclosing every circle in `circles`.
 *
 * Welzl's algorithm, iterative: each frame holds the index reached, the support
 * set, and the circle computed so far. A circle already enclosed is skipped;
 * otherwise it joins the support set and the search restarts from there.
 *
 * @param {object[]} circles `{x, y, r}`
 * @returns {{x: number, y: number, r: number}|null} null for empty input
 */
export function radialExtents(circles) {
  if (circles.length === 0) return null;

  const total = circles.length;
  let frame = { i: 0, prev: null, R: [], c: null };

  for (;;) {
    const { i: at, R: support, prev, c: current } = frame;

    if (at === total || support.length === 3) {
      // Boundary is determined; hand the result back up.
      prev.c = enclosingCircleOf(circles, support);
      frame = prev;
    } else if (current === null) {
      // Descend to solve the sub-problem without this circle.
      frame = { i: at + 1, prev: frame, R: support, c: null };
    } else if (enclosesCircle(current, circles[at])) {
      // Already covered; this frame's answer stands.
      if (prev === null) return current;
      prev.c = current;
      frame = prev;
    } else {
      // Not covered: it must lie on the boundary.
      frame = { i: at + 1, prev: frame, R: support.concat([at]), c: null };
    }
  }
}
