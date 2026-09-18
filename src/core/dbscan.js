/**
 * Density-based clustering over a Delaunay mesh.
 *
 * Rather than a global distance threshold, this measures the *gap* between node
 * circles along each mesh edge, then cuts edges whose gap is large relative to
 * both endpoints' local average. So a dense region tolerates only small gaps
 * while a sparse one tolerates larger ones, which is what makes it adaptive.
 *
 * `evaluate` then condenses each cluster to a single vertex, keeping the
 * shortest edge between any pair of clusters, and `separations` returns a lookup
 * giving the representative node pair that separates two clusters — walking the
 * condensed graph and picking the widest gap along the path when the clusters are
 * not directly adjacent.
 *
 * Refactored from the minified bundle. `vl` is exported as `dbscan` by the `wl`
 * namespace at line 4257:
 *   bl -> Dbscan   vl -> dbscan
 */

import { AdjacencyGraph } from '../graph-core/adjacencyGraph.js';
import { allocateVertexInts, bfs } from '../graph-core/graphTraversal.js';
import { ArrayPropertyMap } from '../geometry/vertexArrays.js';
import { connectedComponentsFrom } from '../graph-core/connectedComponents.js';
import { degrees } from '../graph-core/graphMetrics.js';
import { edgesOf, urquhartEdgesOf, triangulateSubset } from '../geometry/delaunay.js';
import { filter, fromArray, single } from './lazyIterators.js';
import { standardDeviationAndMean, tensorFrom } from '../geometry/tensor.js';
import { fillSequential } from './arrayOps.js';
import { uniform, unseededGenerator } from './random.js';

/**
 * Multiplier for packing an unordered cluster pair into one numeric key.
 * 2^26, so it survives as an exact integer for cluster ids below that.
 */
const CLUSTER_PAIR_STRIDE = 67108864;

export class Dbscan {
  /**
   * @param {number} [maxPerturbations] jitter retries allowed during triangulation
   * @param {Function} [rng]
   * @param {boolean} [urquart] use the Urquhart graph rather than the full
   *   triangulation, dropping each triangle's longest edge. Spelled without the
   *   'h' in the original.
   */
  constructor(maxPerturbations = 0, rng, urquart = true) {
    this.maxPerturbations = maxPerturbations;
    this.rng = rng;
    this.urquart = urquart;
    this.mesh = new AdjacencyGraph('u', false);
    this.clusterState = null;
  }

  get clusters() {
    return this.clusterState === null ? null : this.clusterState.cc;
  }

  /**
   * Triangulates one group, degenerating gracefully below four points by
   * emitting a repeated-vertex triangle so downstream edge iteration still works.
   *
   * @returns {[number, number]|null} null on success
   */
  triangulate(order, xs, ys, out) {
    const count = order.length;

    if (count <= 3) {
      switch (count) {
        case 3:
          out.push(order[0], order[1], order[2]);
          break;
        case 2:
          out.push(order[0], order[1], order[0]);
          break;
        case 1:
          out.push(order[0], order[0], order[0]);
          break;
        default:
          break;
      }
      return null;
    }

    return triangulateSubset(
      order, xs, ys, out, this.maxPerturbations, uniform(0, 1, this.rng)
    );
  }

  /**
   * Builds the mesh from several independent groups of points.
   *
   * @param {{next: Function}} groups iterator of index arrays
   * @returns {[number, number]|null} null on success
   */
  buildSubsets(groups, xs, ys) {
    const triangles = [];

    for (let step = groups.next(); step.done === false; step = groups.next()) {
      const failure = this.triangulate(step.value, xs, ys, triangles);
      if (failure !== null) return failure;
    }

    this.xs = xs;
    this.ys = ys;

    const meshEdges = this.urquart
      ? urquhartEdgesOf(triangles, xs, ys)
      : edgesOf(triangles);

    this.mesh.build(meshEdges, xs.size);
    return null;
  }

  /** Builds the mesh over every point as a single group. */
  build(xs, ys) {
    const order = fillSequential(new Int32Array(xs.size));
    return this.buildSubsets(single(order), xs, ys);
  }

  /**
   * Cuts the mesh into clusters.
   *
   * An edge survives when its gap is below a cutoff scaled by each endpoint's
   * local average gap, so the test adapts to local density.
   *
   * @param {object} radii per-node radius
   * @param {number} [deviations] how many standard deviations above the mean gap
   *   to allow
   * @param {number} [minCutoff] floor on the cutoff, so a very tight mesh does
   *   not fragment
   * @returns {{cc: object, separations: Float32Array, edgeStats: [number, number]}}
   *
   * Two properties worth knowing, both faithful to the artifact:
   *   - A perfectly UNIFORM mesh fragments completely. Equal gaps make the mean
   *     equal every gap and the deviation zero, so the cutoff equals each gap
   *     exactly and the survival test is a strict `<`. Because the cutoff is
   *     relative, this never reports one cluster spanning an evenly spaced input.
   *   - If every node OVERLAPS its neighbours, all gaps clamp to zero, the
   *     per-vertex average is zero, and the scaling computes `mean / 0` = `0/0`
   *     = NaN. Every comparison against NaN is false, so again each node ends up
   *     in its own cluster.
   *
   *     **`minCutoff` does NOT rescue this**, contrary to what this comment used
   *     to say. The floor is applied as `Math.max(minCutoff, mean + deviation *
   *     deviations)`, but the per-edge limit each gap is tested against is then
   *     scaled by the vertex's own average — `cutoff * (localAverage / mean)` —
   *     and with every gap zero that factor is `0 / 0`. So the limit is
   *     `minCutoff * NaN` = NaN whatever `minCutoff` is, and all four nodes still
   *     land in separate clusters. Pinned from both sides in
   *     `suite-graph-analysis.mjs` (`minCutoff` 0 and 1, four clusters either
   *     way), so the claim cannot quietly come back.
   */
  findClusters(radii, deviations = 0, minCutoff = 0) {
    const { mesh, xs, ys } = this;
    const edgeCount = mesh.countEdges();
    const vertexCount = mesh.countVertices();
    const vertexDegrees = degrees(mesh);

    /** Gap per edge id. */
    const separations = new Float32Array(edgeCount);
    /** Total gap incident to each vertex. */
    const incidentGap = new Float32Array(vertexCount);
    /** Gaps in iteration order, for the statistics. */
    const gapSamples = new Float32Array(edgeCount);

    let sampleCount = 0;
    const edges = mesh.iterateAdjacentPairs(false);

    for (let step = edges.next(); step.done === false; step = edges.next(), sampleCount++) {
      const [from, to, edgeId] = step.value;

      const dx = xs.get(from) - xs.get(to);
      const dy = ys.get(from) - ys.get(to);
      const gap = Math.max(0, Math.sqrt(dx * dx + dy * dy) - (radii.get(from) + radii.get(to)));

      gapSamples[sampleCount] = gap;
      separations[edgeId] = gap;
      incidentGap[from] += gap;
      incidentGap[to] += gap;
    }

    const [deviation, mean] = standardDeviationAndMean(
      tensorFrom(gapSamples, [sampleCount])
    );
    const cutoff = Math.max(minCutoff, mean + deviation * deviations);

    const survivors = filter(mesh.iterateAdjacentPairs(false), ([from, to, edgeId]) => {
      const localFrom = incidentGap[from] / vertexDegrees.get(from);
      const localTo = incidentGap[to] / vertexDegrees.get(to);

      // Scale the cutoff by how each endpoint's neighbourhood compares to the
      // mesh average: a tight neighbourhood gets a tighter limit.
      const limitFrom = cutoff * (mean / localFrom);
      const limitTo = cutoff * (mean / localTo);

      return separations[edgeId] < limitFrom && separations[edgeId] < limitTo;
    });

    const cc = connectedComponentsFrom(survivors, vertexCount);
    return { cc, separations, edgeStats: [deviation, mean] };
  }

  /**
   * Clusters, then builds the condensed inter-cluster graph and caches it.
   *
   * @returns {[number, number]} the mesh's `[deviation, mean]` gap statistics
   */
  evaluate(radii, deviations = 0, minCutoff = 0) {
    const { separations, cc, edgeStats } = this.findClusters(radii, deviations, minCutoff);
    const mesh = this.mesh;

    /** Packed cluster pair -> index into `bridgeEdges`. */
    const seenPairs = new Map();
    /** The narrowest mesh edge found between each pair of clusters. */
    const bridgeEdges = [];

    const edges = mesh.iterateAdjacentPairs();
    for (let step = edges.next(); step.done === false; step = edges.next()) {
      const [from, to, edgeId] = step.value;
      const fromCluster = cc.get(from);
      const toCluster = cc.get(to);
      if (fromCluster === toCluster) continue;

      const key =
        Math.min(toCluster, fromCluster) + CLUSTER_PAIR_STRIDE * Math.max(toCluster, fromCluster);

      if (seenPairs.has(key)) {
        const at = seenPairs.get(key);
        if (separations[edgeId] < separations[bridgeEdges[at]]) bridgeEdges[at] = edgeId;
      } else {
        seenPairs.set(key, bridgeEdges.push(edgeId) - 1);
      }
    }

    const condensedGraph = new AdjacencyGraph('u', false);
    const edgeLengths = new Float32Array(bridgeEdges.length);

    condensedGraph.build(
      fromArray(bridgeEdges, (edgeId, at) => {
        edgeLengths[at] = separations[edgeId];
        return [cc.get(mesh.source(edgeId)), cc.get(mesh.target(edgeId))];
      }),
      mesh.countVertices()
    );

    this.clusterState = {
      cc,
      edgeMap: ArrayPropertyMap.wrapArray(bridgeEdges),
      edgeLengths: ArrayPropertyMap.wrapArray(edgeLengths),
      condensedGraph,
    };

    return edgeStats;
  }

  /**
   * Returns a lookup giving the node pair that separates two nodes' clusters.
   *
   * Same cluster: the nodes themselves. Adjacent clusters: the bridge edge
   * between them. Otherwise it walks the condensed graph from one cluster to the
   * other and picks the **widest** gap on that path, which is the natural place
   * to consider them split.
   *
   * @returns {(a: number, b: number) => [number, number]}
   */
  separations() {
    const mesh = this.mesh;
    const { cc, condensedGraph, edgeLengths, edgeMap } = this.clusterState;
    const predecessors = allocateVertexInts(mesh.countVertices());

    return (a, b) => {
      const clusterA = cc.get(a);
      const clusterB = cc.get(b);
      if (clusterA === clusterB) return [a, b];

      let bridge = condensedGraph.isAdjacent(clusterA, clusterB);

      if (bridge < 0) {
        // Walk from A to B, then retrace the predecessor chain.
        const search = bfs(clusterA, condensedGraph, predecessors);
        let step = search.next();
        while (step.done === false && step.value !== clusterB) step = search.next();

        let widest = 0;
        for (let at = step.value; at !== clusterA; ) {
          const parent = predecessors[at];
          const candidate = condensedGraph.isAdjacent(at, parent);
          if (edgeLengths.get(candidate) > widest) {
            bridge = candidate;
            widest = edgeLengths.get(candidate);
          }
          at = parent;
        }
      }

      const meshEdge = edgeMap.get(bridge);
      return [mesh.source(meshEdge), mesh.target(meshEdge)];
    };
  }
}

/** Factory matching the bundle's `vl`. */
export function dbscan(maxPerturbations, rng = unseededGenerator, urquart) {
  return new Dbscan(maxPerturbations, rng, urquart);
}
