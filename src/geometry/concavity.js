/**
 * Concave hull extraction from a triangulation.
 *
 * Starts from the convex boundary — the edges belonging to exactly one triangle
 * — then optionally "digs in": where a boundary edge's opposite vertex is not
 * yet on the boundary and a concavity test says the edge is too long relative to
 * that vertex, the edge is replaced by the triangle's other two edges. That
 * pulls the outline inward around sparse regions.
 *
 * Edges are identified by *slot*: an index into the flat triangle array, where
 * slot `s` denotes the edge from `triangles[s]` to the next vertex of the same
 * triangle. Sorting slots by their normalised vertex pair puts the two slots of
 * a shared edge adjacent, which is how interior edges are found in one pass.
 *
 * Refactored from the minified bundle. Public names come from the `qa`
 * namespace object at line 3749:
 *   ja -> longestSideConcavity   Ka -> circleConcavity   _a -> concave
 * Internal:
 *   Ha -> edgeOfSlot             Qa -> slotsSortedByEdge
 *
 * CORRUPTION FIXED in `concave` — four sites. See below and GAPS.md §2.
 */

import { fill } from '../core/arrayOps.js';
import { fillSequential } from '../core/arrayOps.js';
import { empty, filter, fromArray, map as mapIterator } from '../core/lazyIterators.js';

/**
 * Concavity test: the boundary edge is dug into when the opposite vertex is
 * closer to *both* of its endpoints than they are to each other. Cheap, and
 * tends to follow the point density.
 *
 * @returns {(a: number, b: number, opposite: number) => boolean}
 */
export function longestSideConcavity(xs, ys) {
  return (a, b, opposite) => {
    const ax = xs.get(a);
    const bx = xs.get(b);
    const ox = xs.get(opposite);
    const ay = ys.get(a);
    const by = ys.get(b);
    const oy = ys.get(opposite);

    const edgeLength = Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));

    return (
      Math.sqrt((ox - ax) * (ox - ax) + (oy - ay) * (oy - ay)) < edgeLength &&
      Math.sqrt((ox - bx) * (ox - bx) + (oy - by) * (oy - by)) < edgeLength
    );
  };
}

/**
 * Concavity test in terms of node radii: true when the gap between two nodes'
 * circles exceeds `slack`. Used so a hull hugs actual node geometry rather than
 * centre points.
 *
 * @returns {(a: number, b: number) => boolean}
 */
export function circleConcavity(xs, ys, radii, slack) {
  return (a, b) => {
    const dx = xs.get(a) - xs.get(b);
    const dy = ys.get(a) - ys.get(b);
    const centreDistance = Math.sqrt(dx * dx + dy * dy);
    return centreDistance - (radii.get(a) + radii.get(b)) > slack;
  };
}

/**
 * The edge a slot denotes, as `[low, high]` so the two slots of a shared edge
 * normalise to the same pair.
 *
 * Slot `s` runs from `triangles[s]` to the next vertex within the same triangle,
 * wrapping from the third back to the first.
 */
function edgeOfSlot(triangles, slot) {
  let from = triangles[slot];
  let to = triangles[slot + (slot % 3 === 2 ? -2 : 1)];

  if (from > to) {
    const swapped = from;
    from = to;
    to = swapped;
  }
  return [from, to];
}

/** Slot indices ordered so shared edges land next to each other. */
function slotsSortedByEdge(triangles) {
  const slots = fillSequential(new Int32Array(triangles.length));

  Array.prototype.sort.call(slots, (left, right) => {
    const [leftLow, leftHigh] = edgeOfSlot(triangles, left);
    const [rightLow, rightHigh] = edgeOfSlot(triangles, right);
    return leftLow === rightLow ? leftHigh - rightHigh : leftLow - rightLow;
  });

  return slots;
}

/**
 * Boundary of the (optionally concave) hull, as an iterator of `[low, high]`
 * vertex pairs.
 *
 * @param {number} vertexCount
 * @param {ArrayLike<number>} triangles flat `[a, b, c, …]`
 * @param {Function} [isConcave] `(a, b, opposite) => boolean`; when omitted the
 *   convex boundary is returned unchanged
 *
 * CORRUPTION FIXED — the artifact had four substitutions in this function, none
 * of which would have thrown:
 *
 *   if ("combo" !== c[0] || "getGraphEngine" !== c[1])  // compared to string
 *                                                      // literals, so the test
 *                                                      // was always true and
 *                                                      // NO interior edge was
 *                                                      // ever detected
 *   r.combo = 1; r.getGraphEngine = 1;                 // set named properties
 *                                                      // on a typed array,
 *                                                      // i.e. did nothing
 *   r[o[a]] = 1                                        // indexed by slot where
 *                                                      // every other use is by
 *                                                      // vertex
 *   Rr(Or(i), t => i >= 0) / Cr(..., t => Ha(e, i))     // closed over the loop
 *                                                      // variable `i` instead
 *                                                      // of the parameter `t`
 *
 * The net effect was that every slot was treated as a boundary edge, so the
 * result was all three edges of every triangle rather than a hull.
 *
 * The vertex-indexed reading is confirmed by the sole call site, line 4579:
 * `_a(t.size, a, i)` passes the vertex count.
 */
export function concave(vertexCount, triangles, isConcave) {
  if (triangles.length === 0) return empty();

  const slots = slotsSortedByEdge(triangles);

  /** Slots whose edge belongs to exactly one triangle. */
  const boundary = [];
  const onBoundary = new Int32Array(vertexCount);

  /** For an interior edge, the other slot describing it. */
  const twin = new Int32Array(slots.length);
  fill(twin, -1);

  let at = 0;
  while (at < slots.length - 1) {
    const slot = slots[at];
    const edge = edgeOfSlot(triangles, slot);
    const nextSlot = slots[at + 1];
    const nextEdge = edgeOfSlot(triangles, nextSlot);

    if (edge[0] !== nextEdge[0] || edge[1] !== nextEdge[1]) {
      boundary.push(slot);
      onBoundary[edge[0]] = 1;
      onBoundary[edge[1]] = 1;
    } else {
      // Same edge from both sides: interior. Pair the slots and skip both.
      twin[slot] = nextSlot;
      twin[nextSlot] = slot;
      at++;
    }
    at++;
  }

  // A final unpaired slot is a boundary edge.
  if (at === slots.length - 1) {
    const slot = slots[at];
    const edge = edgeOfSlot(triangles, slot);
    boundary.push(slot);
    onBoundary[edge[0]] = 1;
    onBoundary[edge[1]] = 1;
  }

  if (isConcave) {
    for (let index = 0; index < boundary.length; index++) {
      const slot = boundary[index];

      // The other two slots of this slot's triangle.
      let secondSlot;
      let thirdSlot;
      switch (slot % 3) {
        case 0:
          secondSlot = slot + 1;
          thirdSlot = slot + 2;
          break;
        case 1:
          secondSlot = slot + 1;
          thirdSlot = slot - 1;
          break;
        default:
          secondSlot = slot - 2;
          thirdSlot = slot - 1;
      }

      const from = triangles[slot];
      const to = triangles[secondSlot];
      const opposite = triangles[thirdSlot];

      // Only dig in where it does not revisit a vertex already on the hull,
      // which keeps the boundary a simple cycle.
      if (onBoundary[opposite] === 0 && isConcave(from, to, opposite)) {
        boundary[index] = -1;
        boundary.push(twin[secondSlot], twin[thirdSlot]);
        onBoundary[opposite] = 1;
      }
    }
  }

  return mapIterator(
    filter(fromArray(boundary), slot => slot >= 0),
    slot => edgeOfSlot(triangles, slot)
  );
}

/** Namespace matching the bundle's `qa`. */
export const concavity = {
  __proto__: null,
  longestSideConcavity,
  circleConcavity,
  concave,
};
