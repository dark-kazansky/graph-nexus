/**
 * Breadth-first traversal and edge iteration over the flat graph model.
 *
 * Edges are held as a flat `[id1, id2, id1, id2, ...]` buffer; a removed
 * endpoint is marked with `REMOVED` rather than compacted, so indices stay
 * stable. The iterators below reuse a single output triple `[from, to, index]`,
 * so copy it if you need to keep it.
 *
 * Refactored from the minified bundle:
 *   Zs -> REMOVED               Ds -> allocateVertexInts
 *   Os -> iterateEdges          Ps -> iterateRemainingEdges
 *   Fs -> byGroup               Gs -> bfs
 *
 * Names taken from the bundle's own `ka` namespace object at line 3466, which
 * preserves the original public API names. `Ds` is exported there as `items`;
 * `allocateVertexInts` is kept as the clearer local name and `items` is
 * provided as an alias for API fidelity.
 *   zs -> advanceToNextFrontier
 */

import { fill } from '../core/arrayOps.js';

/** Sentinel for an endpoint whose vertex has been removed. */
export const REMOVED = -1;

/**
 * Int32 buffer of `count` entries, optionally pre-filled.
 * Exposed as `items` on the bundle's graph namespace.
 */
export function allocateVertexInts(count, fillValue) {
  const buffer = new Int32Array(count);
  if (fillValue !== undefined && fillValue !== 0) fill(buffer, fillValue);
  return buffer;
}

/**
 * Iterates `[from, to, edgeIndex]` over a flat endpoint buffer.
 *
 * @param {ArrayLike<number>} endpoints flat `[id1, id2, ...]`
 * @param {number} fromEdge first edge index to report
 * @param {number} toEdge one past the last
 * @param {number[]} out reused output triple
 */
export function iterateEdges(endpoints, fromEdge, toEdge, out) {
  const result = { done: false, value: out };
  let cursor = 0;
  let edge = fromEdge;

  return {
    next: () => {
      if (edge < toEdge) {
        out[0] = endpoints[cursor++];
        out[1] = endpoints[cursor++];
        out[2] = edge++;
      } else {
        result.done = true;
      }
      return result;
    },
    size: toEdge - fromEdge,
  };
}

/**
 * As `iterateEdges`, but skips edges with a removed endpoint.
 *
 * The reported index is the edge's original position, not a compacted counter,
 * so indices stay stable as edges are removed.
 *
 * @param {number} removedCount how many edges will be skipped, so `size` stays
 *   accurate without a pre-pass
 */
export function iterateRemainingEdges(endpoints, fromEdge, toEdge, removedCount, out) {
  const result = { done: false, value: out };
  let cursor = 0;
  let edge = fromEdge;

  return {
    next: () => {
      while (edge < toEdge) {
        const from = endpoints[cursor++];
        const to = endpoints[cursor++];

        if (from !== REMOVED && to !== REMOVED) {
          out[0] = from;
          out[1] = to;
          out[2] = edge++;
          return result;
        }
        edge++;
      }

      result.done = true;
      return result;
    },
    size: toEdge - fromEdge - removedCount,
  };
}

/**
 * Flattens an outer iterator over groups against a resettable inner iterator,
 * yielding `[group, value]` pairs.
 *
 * @param {{next: Function}} groups
 * @param {{reset: Function, next: Function}} members reset per group; its
 *   results carry a `group` field
 */
export function byGroup(groups, members) {
  const result = { value: null, done: false };
  let member = { value: null, done: true, group: null };

  return {
    next: () => {
      // Advance through groups until one yields a member.
      while (member.done) {
        const group = groups.next();
        if (group.done) {
          result.done = true;
          return result;
        }
        members.reset(group.value);
        member = members.next();
      }

      result.value = [member.group, member.value];
      member = members.next();
      return result;
    },
  };
}

/**
 * Pulls vertices off the queue until one has neighbours to visit.
 *
 * @returns {boolean} false when the queue is exhausted
 */
function advanceToNextFrontier(queue, adjacency) {
  while (queue.length > 0) {
    const vertex = queue.shift();
    if (adjacency.reset(vertex) > 0) return true;
  }
  return false;
}

/**
 * Lazy breadth-first search.
 *
 * `predecessors` doubles as the visited marker: `-1` means unvisited, and a
 * visited vertex holds the vertex it was reached from. Seeds point at
 * themselves, which is what lets `diameter` walk the chain back without a
 * separate terminator.
 *
 * @param {number|number[]} seeds
 * @param {object} graph must expose `adjacency()` and `countVertices()`
 * @param {Int32Array} [predecessors] filled in as the search proceeds
 * @returns {{next: Function}} yields the adjacency iterator's results, each
 *   carrying `value` (the newly reached vertex) and `group` (its predecessor)
 */
export function bfs(seeds, graph, predecessors = allocateVertexInts(graph.countVertices())) {
  const adjacency = graph.adjacency();
  const queue = Array.isArray(seeds) ? seeds : [seeds];

  fill(predecessors, -1);
  queue.forEach(seed => {
    predecessors[seed] = seed;
  });
  advanceToNextFrontier(queue, adjacency);

  return {
    next: () => {
      for (;;) {
        const step = adjacency.next();

        if (step.done) {
          // Current vertex exhausted; move to the next one with neighbours.
          if (!advanceToNextFrontier(queue, adjacency)) return step;
          continue;
        }

        const vertex = step.value;
        if (predecessors[vertex] < 0) {
          predecessors[vertex] = step.group;
          queue.push(vertex);
          return step;
        }
        // Already visited; keep scanning.
      }
    },
  };
}

/** Alias matching the `items` key on the bundle's graph namespace. */
export const items = allocateVertexInts;
