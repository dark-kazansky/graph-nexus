/**
 * Delaunay triangulation by sweep, plus the Urquhart graph derived from it.
 *
 * The sweep runs right to left over points pre-sorted by descending x. A
 * triangle whose circumcircle lies entirely left of the sweep line can never
 * change again, so it is retired by swapping it below a moving frontier index
 * rather than being removed. Triangles are held flat as `[a, b, c, a, b, c, …]`
 * and the three vertices of the enclosing super-triangle are encoded as the
 * negative indices -1, -2, -3, decoded with `~i`.
 *
 * The Urquhart graph is the triangulation minus each triangle's longest edge —
 * a cheap, close approximation to the relative neighbourhood graph.
 *
 * Refactored from the minified bundle. Public names come from the `Ua`
 * namespace object at line 3672:
 *   Fa -> edgesOf            Ga -> urquhartEdgesOf
 *   Wa -> triangulateSubset
 * Internal:
 *   Sa -> normalise          Ba -> lerpTowards        Ta -> circumcircle
 *   Ra -> boundsOfPoints     Ya -> boundsOfCircles    Za -> boundsOfBoxes
 *   Da -> superTriangle      Oa -> circumcircleOf     Pa -> toggleEdge
 *   Va -> jitterRun          Xa -> sortByDescendingX  Na -> sweep
 *
 * RECONSTRUCTED (declaration lost from the artifact, see GAPS.md §1):
 *   za -> triangulate
 * CORRUPTION FIXED in `urquhartEdgesOf`, see below and GAPS.md §2.
 */

import { MACHINE_EPSILON, SMALL_EPSILON } from '../core/random.js';
import { fillSequential, findSortedRun, swap } from '../core/arrayOps.js';
import { minMax } from './tensor.js';
import { union } from '../graph-core/connectedComponents.js';

/** How far outside the data the super-triangle is placed. */
const SUPER_TRIANGLE_SCALE = 1e3;

export const ORIGIN = { x: 0, y: 0 };

/** Unit vector, or the input unchanged when it is too short to normalise. */
export function normalise(x, y) {
  const length = Math.sqrt(x * x + y * y);
  return length > MACHINE_EPSILON ? { x: x / length, y: y / length } : { x, y };
}

/** Moves `point` toward `target` in place; `weight` 1 leaves it alone. */
export function lerpTowards(point, target, weight) {
  point.x = weight * point.x + (1 - weight) * target.x;
  point.y = weight * point.y + (1 - weight) * target.y;
}

/**
 * Circumcircle of three points.
 *
 * @returns {{x: number, y: number, rSq: number}|null} null when the points are
 *   collinear, so no finite circle exists
 */
export function circumcircle(a, b, c) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const acx = c.x - a.x;
  const acy = c.y - a.y;

  const abLen = abx * (a.x + b.x) + aby * (a.y + b.y);
  const acLen = acx * (a.x + c.x) + acy * (a.y + c.y);

  let determinant = abx * (c.y - b.y) - aby * (c.x - b.x);
  if (Math.abs(determinant) < MACHINE_EPSILON) return null;

  determinant = 0.5 / determinant;
  const x = (acy * abLen - aby * acLen) * determinant;
  const y = (abx * acLen - acx * abLen) * determinant;

  return { x, y, rSq: (a.x - x) * (a.x - x) + (a.y - y) * (a.y - y) };
}

/* ------------------------------------------------------------------ bounds */

export function boundsOfPoints(points) {
  const tl = { x: Infinity, y: Infinity };
  const br = { x: -Infinity, y: -Infinity };

  for (let step = points.next(); step.done === false; step = points.next()) {
    const { x, y } = step.value;
    tl.x = Math.min(tl.x, x);
    tl.y = Math.min(tl.y, y);
    br.x = Math.max(br.x, x);
    br.y = Math.max(br.y, y);
  }

  return { tl, br };
}

export function boundsOfCircles(circles) {
  const tl = { x: Infinity, y: Infinity };
  const br = { x: -Infinity, y: -Infinity };

  for (let step = circles.next(); step.done === false; step = circles.next()) {
    const { x, y, r } = step.value;
    tl.x = Math.min(tl.x, x - r);
    tl.y = Math.min(tl.y, y - r);
    br.x = Math.max(br.x, x + r);
    br.y = Math.max(br.y, y + r);
  }

  return { tl, br };
}

export function boundsOfBoxes(boxIterator) {
  const tl = { x: Infinity, y: Infinity };
  const br = { x: -Infinity, y: -Infinity };

  for (let step = boxIterator.next(); step.done === false; step = boxIterator.next()) {
    const box = step.value;
    tl.x = Math.min(tl.x, box.tl.x);
    tl.y = Math.min(tl.y, box.tl.y);
    br.x = Math.max(br.x, box.br.x);
    br.y = Math.max(br.y, box.br.y);
  }

  return { tl, br };
}

/* -------------------------------------------------------------- machinery */

/**
 * Triangle enclosing every point, so the sweep always has something to insert
 * into. Its vertices are referenced as -1, -2, -3.
 *
 * @returns {object[]|null} null when the points are degenerate (all coincident)
 */
function superTriangle(xs, ys, scale) {
  const [minX, maxX] = minMax(xs);
  const [minY, maxY] = minMax(ys);

  const width = maxX - minX;
  const height = maxY - minY;
  if (width < SMALL_EPSILON && height < SMALL_EPSILON) return null;

  const size = Math.max(width, height);
  const cx = minX + 0.5 * width;
  const cy = minY + 0.5 * height;

  return [
    { x: cx - scale * size, y: cy - size },
    { x: cx, y: cy + scale * size },
    { x: cx + scale * size, y: cy - size },
  ];
}

/** Resolves an index, negative meaning a super-triangle corner. */
const pointAt = (superCorners, xs, ys, index) =>
  index < 0 ? superCorners[~index] : { x: xs.get(index), y: ys.get(index) };

/** Circumcircle of three vertex indices, tagged with those indices. */
function circumcircleOf(superCorners, xs, ys, a, b, c) {
  const circle = circumcircle(
    pointAt(superCorners, xs, ys, a),
    pointAt(superCorners, xs, ys, b),
    pointAt(superCorners, xs, ys, c)
  );

  if (circle !== null) {
    circle.adx = a;
    circle.bdx = b;
    circle.cdx = c;
  }
  return circle;
}

/**
 * Adds the edge if absent, removes it if present.
 *
 * Run over every edge of the triangles being deleted, this leaves exactly the
 * edges seen once — the boundary of the cavity to be re-triangulated. Removal
 * swaps the pair to the end and truncates, so it stays O(1).
 */
function toggleEdge(edges, from, to) {
  const lastPair = edges.length - 1;

  for (let at = edges.length - 1; at > 0; at -= 2) {
    const b = edges[at];
    const a = edges[at - 1];
    if ((from === b && to === a) || (from === a && to === b)) {
      swap(edges, at, lastPair);
      swap(edges, at - 1, lastPair - 1);
      edges.length -= 2;
      return;
    }
  }

  edges.push(from, to);
}

/** Descending by x, which is the order the sweep consumes. */
function sortByDescendingX(order, xs) {
  Array.prototype.sort.call(order, (a, b) => xs.get(b) - xs.get(a));
}

/**
 * Nudges a run of coincident points apart, so the sweep can make progress.
 * The displacement scales with the run length to keep the perturbation small.
 */
function jitterRun(xs, ys, order, random, [from, to]) {
  const spread = Math.sqrt(to - from);
  for (let at = from; at < to; at++) {
    const point = order[at];
    xs.set(point, xs.get(point) + random() * spread);
    ys.set(point, ys.get(point) + random() * spread);
  }
}

/* ----------------------------------------------------------- edge streams */

/**
 * All three edges of each triangle, as `[a, b]` then `[a, c]` then `[b, c]`.
 * Reuses one output pair, so copy it if you need to keep it.
 */
export function edgesOf(triangles, out = [-1, -1]) {
  const result = { value: out, done: false };
  let at = 0;
  let phase = 0;
  let a = -1;
  let b = -1;
  let c = -1;

  return {
    next: () => {
      if (at >= triangles.length && phase === 0) {
        result.done = true;
        return result;
      }

      switch (phase) {
        case 0:
          a = triangles[at++];
          b = triangles[at++];
          c = triangles[at++];
          out[0] = a;
          out[1] = b;
          phase++;
          break;
        case 1:
          out[1] = c;
          phase++;
          break;
        default:
          out[0] = b;
          phase = 0;
      }
      return result;
    },
    size: triangles.length,
  };
}

/**
 * The Urquhart graph: each triangle's two shortest edges, dropping its longest.
 *
 * CORRUPTION FIXED: the artifact's length comparator read
 * `xs.get("arrange") - xs.get("betweenness")` — vocabulary strings substituted
 * for the second edge's endpoints. `get` on a string key yields undefined, so
 * every comparison was NaN, no swap ever fired, and the function emitted the
 * first two edges in construction order rather than the two shortest. It
 * silently produced a wrong graph. Restored to compare real edge lengths.
 */
export function urquhartEdgesOf(triangles, xs, ys, out = [-1, -1]) {
  const result = { value: out, done: false };
  let at = 0;
  let phase = 0;

  const edges = [[-1, -1], [-1, -1], [-1, -1]];

  const lengthSq = edge => {
    const dx = xs.get(edge[0]) - xs.get(edge[1]);
    const dy = ys.get(edge[0]) - ys.get(edge[1]);
    return dx * dx + dy * dy;
  };

  // Negative when `right` is shorter, which the swaps below use to sort
  // ascending by length.
  const compare = (left, right) => lengthSq(right) - lengthSq(left);

  return {
    next: () => {
      if (at >= triangles.length && phase === 0) {
        result.done = true;
        return result;
      }

      if (phase === 0) {
        const a = triangles[at++];
        const b = triangles[at++];
        const c = triangles[at++];

        edges[0][0] = a; edges[0][1] = b;
        edges[1][0] = a; edges[1][1] = c;
        edges[2][0] = b; edges[2][1] = c;

        // Three comparisons fully sort three items.
        if (compare(edges[0], edges[1]) < 0) swap(edges, 0, 1);
        if (compare(edges[1], edges[2]) < 0) swap(edges, 1, 2);
        if (compare(edges[0], edges[1]) < 0) swap(edges, 0, 1);

        out[0] = edges[0][0];
        out[1] = edges[0][1];
        phase++;
      } else {
        out[0] = edges[1][0];
        out[1] = edges[1][1];
        phase = 0;
      }

      return result;
    },
    // Two of every three edges survive.
    size: (triangles.length / 3) * 2,
  };
}

/* --------------------------------------------------------------- the sweep */

/**
 * One triangulation attempt.
 *
 * @param {Int32Array} order point indices, sorted by descending x
 * @param {number[]} out receives `[a, b, c]` per triangle, appended
 * @returns {[number, number]|null} null on success; otherwise the run of points
 *   to perturb before retrying
 */
function sweep(order, xs, ys, out) {
  const pointCount = xs.size;
  const superCorners = superTriangle(xs, ys, SUPER_TRIANGLE_SCALE);
  if (superCorners === null) return [0, pointCount];

  // Live circumcircles. Those below `frontier` are finalised.
  const circles = [circumcircleOf(superCorners, xs, ys, -1, -2, -3)];
  let frontier = -1;

  for (let position = order.length - 1; position >= 0; position--) {
    const point = order[position];
    const cavity = [];
    const px = xs.get(point);
    const py = ys.get(point);

    for (let at = circles.length - 1; at > frontier; ) {
      const { x, y, rSq, adx, bdx, cdx } = circles[at];
      const dx = px - x;

      // Circle is wholly behind the sweep line; it can never change again.
      if (dx > 0 && dx * dx > rSq) {
        swap(circles, ++frontier, at);
        continue;
      }

      at--;
      const dy = py - y;
      if (dx * dx + dy * dy - rSq > MACHINE_EPSILON) continue; // point outside

      // Point is inside: delete the triangle and record its boundary edges.
      toggleEdge(cavity, adx, bdx);
      toggleEdge(cavity, bdx, cdx);
      toggleEdge(cavity, cdx, adx);
      swap(circles, at + 1, circles.length - 1);
      circles.pop();
    }

    // Re-triangulate the cavity against the new point.
    for (let at = 0, end = cavity.length - 1; at < end; ) {
      const circle = circumcircleOf(superCorners, xs, ys, cavity[at++], cavity[at++], point);
      if (circle === null) return [position, position + 1];
      circles.push(circle);
    }
  }

  // Emit triangles that use no super-triangle corner, and check the result is
  // one connected component - if not, the sweep produced a degenerate mesh.
  let components = order.length;
  const parents = fillSequential(new Int32Array(pointCount), 0);

  for (let at = circles.length - 1; at >= 0; at--) {
    const { adx, bdx, cdx } = circles[at];
    if (adx >= 0 && bdx >= 0 && cdx >= 0) {
      out.push(adx, bdx, cdx);
      if (union(parents, adx, bdx)) components--;
      if (union(parents, adx, cdx)) components--;
    }
  }

  return components !== 1 ? [0, pointCount] : null;
}

/**
 * Triangulates a subset of points, retrying with perturbation when the sweep
 * fails on coincident or collinear input.
 *
 * `xs` and `ys` are mutated when jittering, and `order` is sorted in place.
 *
 * @param {Int32Array} order indices to include
 * @param {number[]} out receives `[a, b, c]` per triangle
 * @param {number} [retries] how many perturb-and-retry rounds to allow
 * @param {Function} [random] required if `retries > 0`
 * @returns {[number, number]|null} null on success
 */
export function triangulateSubset(order, xs, ys, out, retries = 0, random) {
  if (xs.size < 3) return null;

  sortByDescendingX(order, xs);

  // Separate coincident points up front, so the sweep starts from valid input.
  if (retries > 0) {
    let from = 0;
    for (;;) {
      const run = findSortedRun(
        order,
        (a, b) => {
          const dx = xs.get(b) - xs.get(a);
          const dy = ys.get(b) - ys.get(a);
          return dx * dx + dy * dy < SMALL_EPSILON;
        },
        from
      );
      if (run === null) break;
      jitterRun(xs, ys, order, random, run);
      from = run[1];
    }
    if (from > 0) sortByDescendingX(order, xs);
  }

  const outStart = out.length;
  for (;;) {
    const failure = sweep(order, xs, ys, out);
    if (failure === null || retries-- <= 0) return failure;

    // Discard the partial result and perturb the offending run.
    out.length = outStart;
    jitterRun(xs, ys, order, random, failure);
    sortByDescendingX(order, xs);
  }
}

/**
 * RECONSTRUCTED. Triangulates every point.
 *
 * The declaration was lost, but the `Ua` namespace exports it as `triangulate`
 * beside `triangulateSubset`, and the only difference such a pair can have is
 * the index set — so this builds the identity order and delegates. This mirrors
 * `build`/`buildSubset` on `BarnesHutTree`. Nothing in the artifact calls it, so
 * the argument order is inferred from `triangulateSubset`.
 */
export function triangulate(xs, ys, out, retries = 0, random) {
  const order = fillSequential(new Int32Array(xs.size), 0);
  return triangulateSubset(order, xs, ys, out, retries, random);
}

/** Namespace matching the bundle's `Ua`. */
export const delaunay = {
  __proto__: null,
  edgesOf,
  urquhartEdgesOf,
  triangulate,
  triangulateSubset,
};
