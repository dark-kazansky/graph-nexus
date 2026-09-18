/**
 * Union-find and connected components.
 *
 * Components are exposed as `ComponentGroups`, which stores each component as a
 * circular-ish linked list ("tours") over a single Int32Array rather than as
 * nested arrays. Because vertices are threaded in increasing order, a chain
 * ends where `tours[v] <= v`, which is how iteration terminates without a
 * sentinel or a length table.
 *
 * Refactored from the minified bundle. Names come from the `ka` namespace
 * object at line 3466, which preserves the original public API:
 *   ga -> ComponentGroups          pa -> find
 *   ma -> union                    ba -> connectedComponentsFrom
 *   xa -> all
 *
 * RECONSTRUCTED (declaration lost from the artifact, see GAPS.md §1):
 *   ya -> connectedComponents
 */

import { fillSequential } from '../core/arrayOps.js';
import { fromArray } from '../core/lazyIterators.js';

/**
 * Root of `vertex`'s set.
 *
 * @param {Int32Array} parents each entry points at its parent; a root points at
 *   itself
 * @param {boolean} [compress] re-point every node on the path at the root, so
 *   later lookups are near-constant time
 */
export function find(parents, vertex, compress) {
  let root = vertex;
  while (root >= 0 && parents[root] !== root) root = parents[root];

  if (compress) {
    let current = vertex;
    while (current !== root) {
      const next = parents[current];
      parents[current] = root;
      current = next;
    }
  }

  return root;
}

/**
 * Merges the two sets. Always parents the higher root to the lower one, so a
 * component's root is its lowest-numbered vertex — which `ComponentGroups`
 * relies on for ordering.
 *
 * @returns {boolean} false if they were already in the same set
 */
export function union(parents, left, right) {
  const leftRoot = find(parents, left, true);
  const rightRoot = find(parents, right, true);
  if (leftRoot === rightRoot) return false;

  if (leftRoot > rightRoot) parents[leftRoot] = rightRoot;
  else parents[rightRoot] = leftRoot;

  return true;
}

/** Read-only grouping of vertices into components. */
export class ComponentGroups {
  /**
   * @param {Int32Array} tourStart the union-find parents array; maps any vertex
   *   to its component root
   * @param {Int32Array} tours linked list of members, `tours[v]` is the next
   * @param {number} nTours component count
   */
  constructor(tourStart, tours, nTours) {
    this.tourStart = tourStart;
    this.tours = tours;
    this.nTours = nTours;
    this.defaultValue = -1;
    this.start = 0;
    this.size = tours.length;
    this.end = tours.length;
  }

  /** Iterates the component roots. */
  iterateGroups() {
    const parents = this.tourStart;
    const roots = [];
    let vertex = 0;
    let remaining = this.nTours;

    while (remaining > 0) {
      if (parents[vertex] === vertex) {
        roots.push(vertex);
        remaining--;
      }
      vertex++;
    }

    return fromArray(roots);
  }

  /** Iterates the members of the component containing `vertex`. */
  iterateGroup(vertex) {
    let current = this.tourStart[vertex];
    const tours = this.tours;
    const result = { done: false, value: current };
    let finished = false;

    return {
      next: () => {
        result.value = current;
        result.done = finished;
        // Members are threaded in increasing order, so a non-increasing link
        // means the chain has ended.
        if (!finished) {
          if (tours[current] > current) current = tours[current];
          else finished = true;
        }
        return result;
      },
    };
  }

  groupSize(vertex) {
    let current = this.tourStart[vertex];
    let size = 1;
    while (current < (current = this.tours[current])) size++;
    return size;
  }

  countGroups() {
    return this.nTours;
  }

  /** Component root of `vertex`, usable as a component id. */
  get(vertex) {
    return this.tourStart[vertex];
  }

  set() {
    throw new Error('Readonly');
  }

  has(vertex) {
    return vertex >= this.start && vertex < this.size;
  }

  /** Threads each union-find set into a linked list. */
  static build(parents) {
    const count = parents.length;
    const tours = new Int32Array(count);
    const lastSeen = new Int32Array(count);
    let componentCount = 0;

    for (let vertex = 0; vertex < count; vertex++) {
      const root = find(parents, vertex, true);
      let previous;

      if (root === vertex) {
        componentCount++;
        previous = vertex;
      } else {
        previous = lastSeen[root];
      }

      tours[previous] = vertex;
      lastSeen[root] = vertex;
    }

    return new ComponentGroups(parents, tours, componentCount);
  }
}

/**
 * Components from an iterator of `[from, to]` vertex pairs.
 * Negative endpoints are ignored, so removed vertices are skipped.
 */
export function connectedComponentsFrom(pairs, vertexCount) {
  const parents = fillSequential(new Int32Array(vertexCount), 0);

  for (let step = pairs.next(); step.done === false; step = pairs.next()) {
    const [from, to] = step.value;
    if (from >= 0 && to >= 0) union(parents, from, to);
  }

  return ComponentGroups.build(parents);
}

/**
 * RECONSTRUCTED. Components of a graph.
 *
 * The declaration was lost, but the namespace exports it as
 * `connectedComponents` alongside `connectedComponentsFrom`, and the graph
 * interface supplies exactly the two arguments that one needs. Verify against
 * your own call sites if you have them; nothing in the artifact calls it.
 */
export function connectedComponents(graph) {
  return connectedComponentsFrom(graph.iterateAdjacentPairs(), graph.countVertices());
}

/**
 * A single component containing every vertex. The zero-filled parents array
 * makes vertex 0 the root of everything.
 */
export function all(vertexCount) {
  return ComponentGroups.build(new Int32Array(vertexCount));
}
