/**
 * Compressed-sparse-row graph.
 *
 * Edges live in a flat `pairs` array of `[source, target]` per edge. Adjacency
 * is built lazily on first query into two parallel arrays — `adjacency` holds
 * neighbour vertices, `incidence` the edge ids that reach them — indexed by a
 * per-vertex offset table. So a vertex's neighbours are a contiguous span, and
 * the whole structure is four typed arrays with no per-vertex objects.
 *
 * `bufferIndex` serves two purposes in sequence: it accumulates degrees during
 * insertion, then is converted in place to CSR start offsets by a prefix sum.
 * Reading it before `buildAdjacency` gives degrees, after gives offsets.
 *
 * Invalid and duplicate edges are not an error: they are marked `REMOVED` and
 * counted in `badIncidence`, then compacted out.
 *
 * Refactored from the minified bundle. `va` and `Ea` are named from the `ka`
 * namespace object at line 3466:
 *   va -> AdjacencyGraph        Ea -> SubgraphBuilder
 * Internal helpers:
 *   Aa -> createAdjacencyCursor wa -> allocateAdjacencyBuffers
 *   Ma -> fillAdjacency         Ia -> placeInBucket
 */

import { REMOVED, allocateVertexInts, iterateEdges, iterateRemainingEdges } from './graphTraversal.js';
import { swap } from '../core/arrayOps.js';
import { empty, fromArray, fromRange, map as mapIterator } from '../core/lazyIterators.js';

/**
 * Resettable cursor over one vertex's span.
 *
 * Reuses a single result object across `next()` calls, and carries the current
 * vertex as `group` so consumers such as `bfs` can recover the predecessor.
 *
 * @param {Int32Array} offsets CSR start offsets, length V+1
 * @param {Int32Array} values `adjacency` or `incidence`
 */
function createAdjacencyCursor(offsets, values) {
  const result = { done: false, group: 0, value: 0 };
  let cursor = offsets[0];
  let end = offsets.length > 1 ? offsets[1] : cursor;

  return {
    /** @returns {number} the vertex's degree */
    reset(vertex) {
      cursor = offsets[vertex];
      end = offsets[vertex + 1];
      const degree = end - cursor;
      result.group = vertex;
      result.done = degree === 0;
      return degree;
    },
    next() {
      if (cursor >= end) result.done = true;
      else result.value = values[cursor++];
      return result;
    },
  };
}

function allocateAdjacencyBuffers(size) {
  return {
    incidence: allocateVertexInts(size, REMOVED),
    adjacency: allocateVertexInts(size, REMOVED),
  };
}

/**
 * Claims a free slot for `neighbour` by probing forward from the vertex's
 * bucket start.
 *
 * @returns {number} the slot used, or -1 if the bucket is full or already holds
 *   this neighbour — which is how duplicate edges are rejected
 */
function placeInBucket({ adjacency, incidence }, from, neighbour, edgeId) {
  let slot = from;

  while (slot < adjacency.length) {
    const occupant = adjacency[slot];

    if (occupant === REMOVED) {
      adjacency[slot] = neighbour;
      incidence[slot] = edgeId;
      return slot;
    }
    if (occupant === neighbour) return -1; // duplicate
    slot++;
  }

  return -1;
}

/**
 * Writes every edge into the adjacency buffers, in both directions unless the
 * graph is directed. An edge that cannot be placed either way is voided.
 *
 * @returns {number} how many edges were rejected
 */
function fillAdjacency(pairs, offsets, buffers, directed) {
  let rejected = 0;

  for (let edgeId = 0, at = 0; at < pairs.length; at += 2, edgeId++) {
    const source = pairs[at];
    const target = pairs[at + 1];
    if (source === REMOVED || target === REMOVED) continue;

    const forwardFailed = placeInBucket(buffers, offsets[source], target, edgeId) < 0;
    const backwardFailed =
      !directed && placeInBucket(buffers, offsets[target], source, edgeId) < 0;

    if (forwardFailed || backwardFailed) {
      pairs[at] = REMOVED;
      pairs[at + 1] = REMOVED;
      rejected++;
    }
  }

  return rejected;
}

export class AdjacencyGraph {
  /**
   * @param {string} directedCategory `'d'` for directed; anything else is
   *   undirected and stores both directions
   * @param {boolean} [selfLoops] permit an edge from a vertex to itself.
   *   QUIRK, faithful to the artifact: this only takes effect on a directed
   *   graph. An undirected graph places each edge from both ends, so a
   *   self-loop's second placement finds itself already in the bucket and is
   *   rejected as a duplicate — leaving the loop counted in `badIncidence`
   *   regardless of this flag.
   * @param {boolean} [rewriteEdges] orient each edge so its source is the
   *   higher-degree endpoint, which shortens adjacency probing
   */
  constructor(directedCategory, selfLoops = false, rewriteEdges = false) {
    this.directedCategory = directedCategory;
    this.selfLoops = selfLoops;
    this.rewriteEdges = rewriteEdges;
    this.badIncidence = 0;
    this.initialize(0, 0);
  }

  initialize(vertexCount, edgeCount) {
    this.V = vertexCount;
    this.E = edgeCount;
    this.bufferIndex = allocateVertexInts(vertexCount + 1);
    this.pairs = allocateVertexInts(2 * edgeCount, REMOVED);
    this.badIncidence = 0;
    this.buffers = null;
  }

  /* ------------------------------------------------------------ accessors */

  rawPairs() {
    return this.pairs;
  }

  iterateEdges() {
    return fromRange(0, this.E);
  }

  iterateVertices() {
    return fromRange(0, this.V);
  }

  countVertices() {
    return this.V;
  }

  countEdges() {
    return this.E;
  }

  countInvalidIncidence() {
    this.buildAdjacency();
    return this.badIncidence;
  }

  source(edgeId) {
    return this.pairs[2 * edgeId];
  }

  target(edgeId) {
    return this.pairs[2 * edgeId + 1];
  }

  containsEdge(edgeId) {
    return edgeId >= 0 && edgeId < this.E;
  }

  containsVertex(vertex) {
    return vertex >= 0 && vertex < this.V;
  }

  /** Cursor yielding edge ids incident to a vertex. */
  incidence() {
    this.buildAdjacency();
    return createAdjacencyCursor(this.bufferIndex, this.buffers.incidence);
  }

  /** Cursor yielding neighbouring vertices. */
  adjacency() {
    this.buildAdjacency();
    return createAdjacencyCursor(this.bufferIndex, this.buffers.adjacency);
  }

  /**
   * Iterates `[source, target, edgeId]` over all edges.
   *
   * @param {boolean} [includeInvalid] keep voided edges in the stream
   */
  iterateAdjacentPairs(includeInvalid, out = [-1, -1, -1]) {
    if (this.countEdges() === 0) return empty();
    this.buildAdjacency();

    if (!includeInvalid && this.badIncidence > 0) {
      return iterateRemainingEdges(this.pairs, 0, this.E, this.badIncidence, out);
    }
    return iterateEdges(this.pairs, 0, this.E, out);
  }

  /** @returns {number} the connecting edge id, or -1 */
  isAdjacent(from, to) {
    this.buildAdjacency();
    const { buffers, bufferIndex } = this;

    for (let slot = bufferIndex[from], end = bufferIndex[from + 1]; slot !== end; slot++) {
      if (buffers.adjacency[slot] === to) return buffers.incidence[slot];
    }
    return -1;
  }

  isIncident() {
    throw new Error('not impl');
  }

  /* ------------------------------------------------------------ building */

  /**
   * Records one edge and bumps both endpoints' degrees. An out-of-range or
   * disallowed self-loop is voided rather than rejected loudly.
   */
  insertEdge(edgeId, [source, target]) {
    const at = 2 * edgeId;

    const valid =
      source >= 0 && source < this.V &&
      target >= 0 && target < this.V &&
      (this.selfLoops || source !== target);

    if (valid) {
      this.pairs[at] = source;
      this.pairs[at + 1] = target;
      this.bufferIndex[source]++;
      this.bufferIndex[target]++;
    } else {
      this.badIncidence++;
      this.pairs[at] = REMOVED;
      this.pairs[at + 1] = REMOVED;
    }
  }

  /** Idempotent; the first query pays for the build. */
  buildAdjacency() {
    if (this.buffers !== null) return;

    const pairs = this.pairs;
    const offsets = this.bufferIndex;
    const directed = this.directedCategory === 'd';
    const vertexCount = this.countVertices();

    // `offsets` still holds degrees here.
    for (let at = 0; at < pairs.length; at += 2) {
      if (pairs[at] === REMOVED) continue;

      if (this.rewriteEdges && offsets[pairs[at]] < offsets[pairs[at + 1]]) {
        swap(pairs, at, at + 1);
      }
      // A directed graph stores one direction, so the target needs no slot.
      if (directed) offsets[pairs[at + 1]]--;
    }

    // Degrees become start offsets.
    let total = 0;
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const degree = offsets[vertex];
      offsets[vertex] = total;
      total += degree;
    }
    offsets[vertexCount] = total;

    this.buffers = allocateAdjacencyBuffers(total);
    const rejected = fillAdjacency(pairs, offsets, this.buffers, directed);

    if (rejected > 0) this.compactBuckets(vertexCount, rejected);
  }

  /**
   * Squeezes out the slots left empty by rejected edges, shifting each bucket
   * down by the number of holes before it and adjusting the offsets to match.
   */
  compactBuckets(vertexCount, rejected) {
    const { adjacency, incidence } = this.buffers;
    const offsets = this.bufferIndex;
    let holes = 0;

    for (let vertex = 0; vertex < vertexCount; vertex++) {
      let slot = offsets[vertex];
      const end = offsets[vertex + 1];
      offsets[vertex] -= holes;

      while (slot < end) {
        if (adjacency[slot] >= 0) {
          adjacency[slot - holes] = adjacency[slot];
          incidence[slot - holes] = incidence[slot];
        } else {
          holes++;
        }
        slot++;
      }
    }

    offsets[vertexCount] -= holes;
    this.badIncidence += rejected;
  }

  /**
   * Builds from an iterator of `[source, target, key]` triples, yielding
   * `[edgeId, key]` pairs so the caller can index edges by their own key.
   */
  buildKeyed(triples, vertexCount) {
    this.initialize(vertexCount, triples.size);

    let nextEdgeId = 0;
    const result = { value: [-1, undefined], done: false };

    return {
      next: () => {
        const step = triples.next();
        if (step.done) {
          result.done = true;
        } else {
          this.insertEdge(nextEdgeId, step.value);
          result.value[0] = nextEdgeId++;
          result.value[1] = step.value[2];
        }
        return result;
      },
      start: 0,
      end: triples.size,
    };
  }

  /** Builds from an iterator of `[source, target]` pairs. */
  build(pairs, vertexCount) {
    this.initialize(vertexCount, pairs.size);
    for (let edgeId = 0, step = pairs.next(); !step.done; step = pairs.next(), edgeId++) {
      this.insertEdge(edgeId, step.value);
    }
  }
}

/**
 * Extracts induced subgraphs from a parent graph.
 *
 * `vInv` maps a parent vertex to its index within the subgraph currently being
 * induced, or `REMOVED` when it is not a member. It is reused across calls and
 * only the previous group's entries are cleared, so inducing many small
 * subgraphs costs nothing per parent vertex.
 */
export class SubgraphBuilder {
  constructor(parent) {
    this.parent = parent;
    this.vInv = allocateVertexInts(parent.countVertices(), REMOVED);
  }

  /** One subgraph per group of the parent's grouping. */
  induceAll(grouping) {
    return this.induceFrom(
      mapIterator(grouping.iterateGroups(), group => grouping.iterateGroup(group))
    );
  }

  /**
   * @param {{next: Function}} vertexGroups iterator of vertex iterators
   * @param {Function} [keepEdge] predicate on parent edge id
   * @returns {{next: Function}} yields `[edgePairs, {vs, es}]`, where the arrays
   *   are subarray views into shared scratch buffers and are only valid until
   *   the next step
   */
  induceFrom(vertexGroups, keepEdge = () => true) {
    const { vInv, parent } = this;
    const incidence = parent.incidence();
    const edgeScratch = allocateVertexInts(parent.countEdges());
    const vertexScratch = allocateVertexInts(parent.countVertices());

    let vertexEnd = 0;
    let vertexStart = 0;
    let edgeEnd = 0;
    let edgeStart = 0;

    return mapIterator(vertexGroups, members => {
      edgeStart = edgeEnd;

      // Retire the previous group's membership marks.
      while (vertexStart < vertexEnd) vInv[vertexScratch[vertexStart++]] = REMOVED;

      for (let step = members.next(); step.done === false; step = members.next(), vertexEnd++) {
        vertexScratch[vertexEnd] = step.value;
        vInv[step.value] = vertexEnd - vertexStart;
      }

      // Keep edges whose other endpoint is also a member. Each is seen from
      // both ends, so the `source !== target` guard also prevents duplicates.
      for (let at = vertexStart; at < vertexEnd; at++) {
        const vertex = vertexScratch[at];
        incidence.reset(vertex);

        for (let step = incidence.next(); step.done === false; step = incidence.next()) {
          const edgeId = step.value;
          const other = parent.target(edgeId);
          if (vertex !== other && vInv[other] >= 0 && keepEdge(edgeId)) {
            edgeScratch[edgeEnd++] = edgeId;
          }
        }
      }

      const subgraph = {
        vs: vertexScratch.subarray(vertexStart, vertexEnd),
        es: edgeScratch.subarray(edgeStart, edgeEnd),
      };

      // Endpoints re-expressed as subgraph-local indices.
      const localPairs = fromArray(subgraph.es, edgeId => [
        vInv[parent.source(edgeId)],
        vInv[parent.target(edgeId)],
        edgeId,
      ]);

      return [localPairs, subgraph];
    });
  }
}
