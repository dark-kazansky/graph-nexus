/**
 * Structural graph metrics.
 *
 * Each takes a graph exposing `countVertices()`, `adjacency()` and
 * `iterateAdjacentPairs()`, and returns an `ArrayPropertyMap` indexed by vertex.
 *
 * Refactored from the minified bundle:
 *   ta -> degrees          ea -> avgNeighborDegree
 *   na -> diameter         oa -> kCore
 *   ir -> assertDegreesMatchVertexCount
 *
 * CORRUPTION FIXED in `kCore`, see below and GAPS.md §2.
 */

import { ArrayPropertyMap } from '../geometry/vertexArrays.js';
import { allocateVertexInts, bfs } from './graphTraversal.js';
import { last } from '../core/lazyIterators.js';
import { swap } from '../core/arrayOps.js';

/**
 * A **no-op**. The artifact's `ir` (line 1868) has an empty body.
 *
 * It is declared with three parameters and called with two, at 5571 and 5574, in both cases as
 * `ir(precomputedDegrees.size, graph.countVertices())` immediately before deriving
 * `avgNeighborDegree` and `kCore` from a caller-supplied degree map. That is the exact shape of a
 * development-time assertion — `assert(actual, expected, message)` with the message omitted — and a
 * release build with assertions stripped is the ordinary explanation for the empty body.
 *
 * Kept as a no-op rather than made to throw. Two reasons:
 *
 *  - **Faithfulness.** Making it throw would add a failure mode the artifact does not have. A
 *    mismatched degree map currently produces wrong numbers quietly, and callers may well depend on
 *    that, since `avgNeighborDegree` and `kCore` both accept a degree map computed against a
 *    *different* graph without complaint.
 *  - **It cannot be distinguished from a lost body.** An empty function is what corruption signature
 *    4 would also leave behind. Either way the shipped behaviour is "does nothing", and that is what
 *    is reproduced.
 *
 * It exists as a named export purely so the invariant is written down: **a degree map passed to
 * `avgNeighborDegree` or `kCore` is expected to have one entry per vertex of the graph it is used
 * with.** Nothing enforces that.
 *
 * @param {number} _degreeMapSize
 * @param {number} _vertexCount
 * @param {string} [_message] never supplied by either call site
 */
export function assertDegreesMatchVertexCount(_degreeMapSize, _vertexCount, _message) {}

/** Neighbour count per vertex. Both endpoints of each edge are counted. */
export function degrees(graph) {
  const pairs = graph.iterateAdjacentPairs();
  const counts = new Int32Array(graph.countVertices());

  for (let step = pairs.next(); step.done === false; step = pairs.next()) {
    counts[step.value[0]]++;
    counts[step.value[1]]++;
  }

  return ArrayPropertyMap.wrapArray(counts);
}

/**
 * Mean degree of each vertex's neighbours — a local measure of whether a vertex
 * attaches to hubs or to leaves.
 */
export function avgNeighborDegree(graph, vertexDegrees = degrees(graph)) {
  const count = graph.countVertices();
  const pairs = graph.iterateAdjacentPairs();
  const totals = new Float32Array(count);

  for (let step = pairs.next(); step.done === false; step = pairs.next()) {
    const [from, to] = step.value;
    totals[from] += vertexDegrees.get(to);
    totals[to] += vertexDegrees.get(from);
  }

  for (let vertex = 0; vertex < count; vertex++) {
    // max(1, …) leaves isolated vertices at 0 rather than dividing by zero.
    totals[vertex] /= Math.max(1, vertexDegrees.get(vertex));
  }

  return ArrayPropertyMap.wrapArray(totals);
}

/**
 * Double-sweep estimate of the graph diameter: breadth-first from a seed to
 * find the furthest vertex, then again from there. Exact on trees and a good
 * lower bound otherwise.
 *
 * @returns {{diameter: number, extremes: [number, number]}}
 */
export function diameter(graph, seed = 0) {
  const predecessors = allocateVertexInts(graph.countVertices());

  const firstEnd = last(bfs(seed, graph, predecessors), seed);
  const secondEnd =
    firstEnd !== seed ? last(bfs(firstEnd, graph, predecessors), firstEnd) : firstEnd;

  // Walk the predecessor chain back. Seeds point at themselves, so reaching
  // `firstEnd` terminates the loop.
  let length = 0;
  for (let vertex = secondEnd; vertex !== firstEnd; length++) {
    vertex = predecessors[vertex];
  }

  return { diameter: length, extremes: [firstEnd, secondEnd] };
}

/**
 * k-core decomposition: the largest k for which each vertex belongs to a
 * subgraph where every vertex has degree at least k.
 *
 * Batagelj-Zaversnik: bucket vertices by current degree, then repeatedly take
 * the lowest-degree vertex and decrement its higher-degree neighbours, moving
 * each to a lower bucket by swapping it to the front of its bin. Linear time.
 *
 * CORRUPTION FIXED: the artifact built the bin-offset array as `a`, then
 * referred to it as `l` in eight places (lines 2999-3023). `l` resolved to the
 * module-level `EventEmitter` class, so `l[degree]` was `undefined` and
 * `l[degree]++` was `NaN` — the decomposition returned raw degrees rather than
 * core numbers. `npm run audit:missing` detects this class now.
 */
export function kCore(graph, vertexDegrees = degrees(graph)) {
  const count = graph.countVertices();

  /** Current degree per vertex, decremented into the final core number. */
  const core = new Int32Array(count);
  /** position[vertex] -> its slot in `order`. */
  const position = new Int32Array(count);
  /** Vertices sorted by current degree. */
  const order = new Int32Array(count);

  let maxDegree = 0;
  for (let vertex = 0; vertex < count; vertex++) {
    const degree = vertexDegrees.get(vertex);
    maxDegree = Math.max(maxDegree, degree);
    core[vertex] = degree;
  }

  // No edges: every core number is already 0.
  if (maxDegree === 0) return ArrayPropertyMap.wrapArray(core);

  // Counting sort by degree. `binStart[d]` ends up as the first slot of bin d.
  const binStart = new Int32Array(maxDegree + 1);
  for (let vertex = 0; vertex < count; vertex++) binStart[core[vertex]]++;

  for (let degree = 0, offset = 0; degree <= maxDegree; degree++) {
    const size = binStart[degree];
    binStart[degree] = offset;
    offset += size;
  }

  for (let vertex = 0; vertex < count; vertex++) {
    const slot = binStart[core[vertex]];
    order[slot] = vertex;
    binStart[core[vertex]]++;
    position[vertex] = slot;
  }

  // Rewind each bin start, which the placement pass advanced past its bin.
  for (let degree = 0, previous = 0; degree <= maxDegree; degree++) {
    const advanced = binStart[degree];
    binStart[degree] = previous;
    previous = advanced;
  }

  const adjacency = graph.adjacency();

  // Degree-0 vertices need no work, so start at the first degree-1 slot.
  for (let slot = binStart[1]; slot < count; slot++) {
    const vertex = order[slot];
    const vertexCore = core[vertex];
    adjacency.reset(vertex);

    for (let step = adjacency.next(); step.done === false; step = adjacency.next()) {
      const neighbour = step.value;
      const neighbourCore = core[neighbour];

      // Only neighbours still above this vertex can be demoted.
      if (neighbourCore <= vertexCore) continue;

      const neighbourSlot = position[neighbour];
      const binFront = binStart[neighbourCore];

      // Swap the neighbour to the front of its bin, then shrink the bin.
      if (binFront !== neighbourSlot) {
        const displaced = order[binFront];
        swap(order, binFront, neighbourSlot);
        position[neighbour] = binFront;
        position[displaced] = neighbourSlot;
      }

      binStart[neighbourCore]++;
      core[neighbour]--;
    }
  }

  return ArrayPropertyMap.wrapArray(core);
}
