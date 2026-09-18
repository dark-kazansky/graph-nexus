/**
 * Force-directed layout.
 *
 * Repulsion is evaluated with a Barnes-Hut tree, attraction along edges, and the
 * result integrated by an Adam-style optimiser with Nesterov look-ahead: per-node
 * first and second moment estimates (`beta1`, `beta2`) adapt the step size, and
 * the look-ahead term is removed and re-applied each iteration so gradients are
 * sampled slightly ahead of the current position.
 *
 * Each connected group is laid out independently by its own `GroupEngine`, and
 * groups drop out of the rotation as they converge.
 *
 * Edge target lengths are not fixed. Long edges between dbscan clusters get
 * stretched (`calculateEdgeLengths`) so unrelated clusters separate, and edge
 * mass is reweighted over time (`edgeReweightingKernel`) so persistent tension
 * is relieved rather than fought.
 *
 * Refactored from the minified bundle. Names come from the `Pc` namespace at
 * line 5170:
 *   mc -> FORCE_DIRECTED_DEFAULTS   vc -> unbiasedMoment
 *   Lc -> biasedRepulsionKernel     Bc -> attractionKernel
 *   Tc -> edgeReweightingKernel     Oc -> createForceDirected
 * Internal:
 *   yc -> ForceDirected   bc -> GroupEngine   xc -> Schedule
 *   wc -> targetLengthsFor   Mc -> defaultTargetSpeed
 *   Ic -> idealIterationCount   kc -> iterationBounds
 *   Sc -> makeRepulsionKernel
 *   Rc -> createVertexState   Zc -> createEdgeState
 *   Yc -> createClusterState  Dc -> createSharedEdgeState
 */

import { LayoutProperty, ProgressCounter } from '../../layout-core/layoutCommon.js';
import { nodeSizer, circumcircleFromRadiusProp } from '../../layout-core/phasedLayout.js';
import { AdjacencyGraph, SubgraphBuilder } from '../../graph-core/adjacencyGraph.js';
import { BarnesHutTree } from '../../geometry/quadtree.js';
import { ConstantPropertyMap } from '../../geometry/vertexArrays.js';
import { dbscan } from '../../core/dbscan.js';
import { diameter } from '../../graph-core/graphMetrics.js';
import { dot2d } from '../../layout-core/layoutMath.js';
import { MACHINE_EPSILON, SMALL_EPSILON, clamp, logisticBlend } from '../../core/random.js';
import { reduce as reduceIterator } from '../../core/lazyIterators.js';
import { fillTensor, tensorOfShape, unstack } from '../../geometry/tensor.js';
import { swap } from '../../core/arrayOps.js';
import { mergeAll } from '../../core/deepMerge.js';

export const FORCE_DIRECTED_DEFAULTS = {
  iterations: { min: 10, max: 150 },
  speed: undefined,
  liveUpdate: true,
  scale: { base: 0.043, attenuation: 0 },
  maxRepulsionBias: 0.0065,
  momentum: { beta1: 0.9, beta2: 0.95 },
  clustering: {
    minGroupSize: 15,
    maxLength: 300,
    separation: undefined,
    outlierTolerance: 0.33,
    reweightSpeed: 0.06,
  },
  adaptive: false,
};

/* ------------------------------------------------------------ state blocks */

/**
 * Per-vertex state, as two tensors so positions keep double precision while the
 * optimiser's accumulators stay single.
 */
export function createVertexState(count) {
  const positions = tensorOfShape([2, count], 'f64');
  const [xs, ys] = unstack(positions);

  const scratch = tensorOfShape([12, count], 'f32');
  const [dxs, dys, nxs, nys, mass, speed, radius, mxs, mys, m2xs, m2ys, stable] =
    unstack(scratch);

  fillTensor(mass, 1);
  fillTensor(speed, 1);
  fillTensor(radius, 1);

  return {
    position: { xs, ys },
    displacement: { dxs, dys },
    nesterov: { nxs, nys },
    moment: { mxs, mys },
    moment2: { m2xs, m2ys },
    mass, radius, speed, stable,
  };
}

export function createEdgeState(count) {
  const scratch = tensorOfShape([3, count], 'f32', 1);
  const [targetLength, maxTargetLength, mass] = unstack(scratch);
  return { targetLength, maxTargetLength, mass, massIntegral: tensorOfShape([count], 'f64') };
}

export function createClusterState(count) {
  return { cluster: tensorOfShape([count], 'i32') };
}

/** Edge state shared across groups, so an adaptive run can carry it forward. */
export function createSharedEdgeState(count) {
  const scratch = tensorOfShape([2, count], 'f32', 1);
  const [maxTargetLength, mass] = unstack(scratch);
  return { maxTargetLength, mass };
}

/* ---------------------------------------------------------------- kernels */

/**
 * Bias-corrected moment decay.
 *
 * `beta ** (1 + iteration)` is subtracted so early iterations are not dominated
 * by the zero-initialised accumulators. `floor` keeps a residual bias, which the
 * adaptive mode uses to stay responsive rather than settling.
 */
export function unbiasedMoment(beta, iteration, floor = 0) {
  return beta - (1 - floor) * beta ** (1 + iteration);
}

/**
 * Repulsion between a node and a body, with a bias term that softens the
 * inverse-square law at close range.
 *
 * The `d * d` term in the denominator (where `d = distanceSquared * bias`) grows
 * quartically, so very close pairs are pushed apart firmly without the force
 * diverging.
 */
export function biasedRepulsionKernel(bias, x, y, mass, otherX, otherY, otherMass, out) {
  const dx = otherX - x;
  const dy = otherY - y;
  const distanceSquared = dx * dx + dy * dy;
  const biased = distanceSquared * bias;

  const force = (mass * otherMass) / (MACHINE_EPSILON + distanceSquared + biased * biased);

  out.x -= dx * force;
  out.y -= dy * force;
}

/** Binds the bias, giving the signature `runOnPoints` expects. */
function makeRepulsionKernel(bias) {
  return (x, y, mass, otherX, otherY, otherMass, out) =>
    biasedRepulsionKernel(bias, x, y, mass, otherX, otherY, otherMass, out);
}

/**
 * Attraction along one edge, as a fraction of the current separation.
 *
 * Compression (distance below target) is returned linearly, while extension is
 * squared and scaled by edge mass — so a stretched edge pulls far harder than a
 * compressed one pushes.
 */
export function attractionKernel(distance, mass, targetLength) {
  let force = (distance - targetLength) / (MACHINE_EPSILON + distance);
  if (force > 0) force *= force * mass;
  return force;
}

/**
 * Adjusts an edge's mass toward relieving persistent tension.
 *
 * `previous` is the distance a step ago, so `distance - previous` is the edge's
 * velocity: an edge that is long *and* still growing gains mass fastest. The
 * integral term is reset whenever the sign flips, so the accumulated correction
 * does not fight a reversal.
 *
 * @returns {{m: number, int: number}} new mass, new integral
 */
export function edgeReweightingKernel(
  distance, previous, maxTargetLength, integral, mass, reweightSpeed, scale
) {
  const error = ((distance - maxTargetLength) * reweightSpeed - (previous - distance)) * scale;

  let runningIntegral = integral;
  if (error < 0 !== runningIntegral < 0) runningIntegral = 0;

  runningIntegral += 0.3 * error;
  const updated = mass + 0.9 * error + runningIntegral;

  return { m: Math.max(1, updated), int: runningIntegral };
}

/* --------------------------------------------------------- sizing heuristics */

/**
 * Target and maximum length for one edge.
 *
 * The maximum depends on the endpoints' k-core: two deep-core nodes get a
 * generous ceiling scaled by graph size, an endpoint on the periphery (core 1)
 * gets no ceiling at all, and everything else is capped by `maxLength`.
 */
function targetLengthsFor(radiusA, coreA, radiusB, coreB, avgRadius, nodeCount, maxLength) {
  const smallest = Math.min(radiusA, radiusB, avgRadius);
  const combined = radiusA + radiusB;
  const onPeriphery = Math.min(coreA, coreB) === 1;

  const ceiling = coreA === 2 && coreB === 2
    ? smallest * Math.max(4, 0.4 * Math.sqrt(nodeCount))
    : onPeriphery
      ? Infinity
      : smallest * maxLength;

  return [combined + smallest, combined + ceiling];
}

/** Default step size, growing slowly with node count and graph diameter. */
function defaultTargetSpeed(nodeCount, graphDiameter) {
  const ratio = Math.log(graphDiameter / nodeCount);
  return Math.max(1, 1 + Math.log(1 + 0.005 * nodeCount) + 0.1 * ratio);
}

/** Empirically fitted iteration count from node count and diameter. */
function idealIterationCount(nodeCount, graphDiameter) {
  const logNodes = Math.log(nodeCount);
  const logRatio = Math.log(graphDiameter / nodeCount);
  return 0.55 * (44.34 * logNodes + 26.05 * logRatio + 1.16 * logNodes * logRatio);
}

/** Clamps the ideal count into the caller's bounds; adaptive runs stop earlier. */
function iterationBounds(ideal, adaptive, bounds) {
  const maxFactor = adaptive ? 3 : 1;
  return {
    min: clamp((adaptive ? 0.2 : 0.85) * ideal, bounds.min, bounds.max),
    max: clamp(maxFactor * ideal, bounds.min, bounds.max),
    ideal,
  };
}

/* --------------------------------------------------------------- schedule */

/**
 * Per-group schedule: iteration counting, momentum ramp, repulsion ramp, and the
 * periodic edge-length recomputation.
 */
export class Schedule {
  constructor(moments, iter, maxRepulsionBias, targetSpeed, adaptive) {
    this.moments = moments;
    this.iter = iter;
    this.maxRepulsionBias = maxRepulsionBias;
    this.targetSpeed = targetSpeed;
    this.adaptive = adaptive;
    this.progress = 0;
    this.iteration = 0;
    this.edgeLengthPeriod = { progress: 0.2, iteration: 4 };
    this.convergence = 0;

    // Adaptive runs recompute edge lengths much earlier, since they start from
    // an existing arrangement rather than noise.
    if (adaptive) this.edgeLengthPeriod.progress = 0.05;
  }

  /**
   * Barnes-Hut opening angle, tightened as the run proceeds: coarse early when
   * only the broad shape matters, accurate later.
   */
  theta() {
    const reference = this.adaptive ? this.iter.min : this.iter.ideal;
    return logisticBlend(1.1, 5, 10, 100, reference - this.iteration, 8);
  }

  speed() {
    return this.targetSpeed * this.momentum().correction;
  }

  /** Adaptive runs ease edge reweighting in; normal runs apply it fully. */
  edgeReweightingSpeed() {
    return this.adaptive ? 1 - 1 / (0.05 * this.iteration + 1.05) : 1;
  }

  /**
   * Records whether this iteration looked settled. Convergence is a counter, not
   * a flag, so a few quiet iterations in a row are needed to stop — and a busy
   * one walks it back.
   */
  report(settled) {
    if (this.iteration <= 0) return;
    if (settled) this.convergence++;
    else if (this.convergence > 0) this.convergence--;
  }

  /** Repulsion ramps in over the first part of a normal run, full on if adaptive. */
  repulsion() {
    const ramp = this.adaptive ? 1 : 1 - Math.exp(-6 * this.progress ** 2);
    return ramp * this.maxRepulsionBias;
  }

  momentum() {
    const { moments, iteration } = this;
    const floor = this.adaptive ? 0.66 : 0;
    const beta1 = unbiasedMoment(moments.beta1, iteration);
    const beta2 = unbiasedMoment(moments.beta2, iteration, floor);
    return { beta1, beta2, correction: Math.sqrt(1 - beta2) / (1 - beta1) };
  }

  /**
   * Whether to recompute edge lengths this iteration. The interval widens
   * geometrically and stops entirely past 90% progress, so late iterations are
   * not disturbed.
   */
  periodicals() {
    const { edgeLengthPeriod, progress, iteration } = this;
    const due =
      progress >= edgeLengthPeriod.progress && iteration >= edgeLengthPeriod.iteration && progress < 0.9;

    if (due) {
      edgeLengthPeriod.progress = 1.5 * progress;
      edgeLengthPeriod.iteration = iteration + 4;
    }

    return { edgeLengths: due };
  }

  /** @returns {boolean} true when this group is finished */
  update() {
    const iteration = ++this.iteration;
    this.progress = clamp(iteration / this.iter.ideal, 0, 1);
    return (iteration >= this.iter.min && this.convergence >= 5) || iteration >= this.iter.max;
  }
}

/* ------------------------------------------------------------ group engine */

/** Barnes-Hut tree parameters: max depth and split threshold. */
const NBODY_MAX_DEPTH = 14;
const NBODY_SPLIT_THRESHOLD = 16;

export class GroupEngine {
  constructor(opts, subgraph, map) {
    this.opts = opts;
    this.subg = subgraph;
    this.map = map;
    this.nbodyModel = new BarnesHutTree('f32', NBODY_MAX_DEPTH, NBODY_SPLIT_THRESHOLD);
    this.vState = createVertexState(subgraph.countVertices());
    this.eState = createEdgeState(subgraph.countEdges());
    this.clustering = dbscan(0, undefined, true);
  }

  /**
   * Seeds per-node mass, radius and speed, per-edge target lengths, and builds
   * the schedule.
   *
   * @param {Function} sizeOf combines radius and circle radius, from `nodeSizer`
   * @param {object} [adaptiveState] edge state carried over from a previous run
   */
  initialize(properties, sizeOf, adaptiveState) {
    const radii = properties[LayoutProperty.radius];
    const circles =
      properties[LayoutProperty.circumcircle] ?? circumcircleFromRadiusProp(radii);
    const degrees = properties[LayoutProperty.degree];
    const avgNeighbourDegrees = properties[LayoutProperty.avgNeighbourDegree];
    const kcores = properties[LayoutProperty.kcore];
    const speeds = properties[LayoutProperty.speed];
    const positions = properties[LayoutProperty.position2d];
    const edgeAdaptive = properties[LayoutProperty.eAdaptive];

    const { subg, eState, vState, opts, map: { vs, es } } = this;
    const nodeCount = vs.length;
    const edgeCount = es.length;

    let logRadiusSum = 0;

    for (let at = 0; at < nodeCount; at++) {
      const node = vs[at];
      const degree = degrees.get(node);
      const avgNeighbourDegree = avgNeighbourDegrees.get(node);
      const position = positions.get(node);
      const radius = radii.get(node);
      const sized = sizeOf(radius, circles.get(node).r);

      // Mass rises with how structurally central the node is, so hubs resist
      // being pushed around by their many neighbours.
      const mass =
        1 + Math.log(Math.max(kcores.get(node) ** 2, avgNeighbourDegree, 1)) * Math.sqrt(degree);

      logRadiusSum += Math.log(radius);

      vState.position.xs.set(at, position.x);
      vState.position.ys.set(at, position.y);
      vState.radius.set(at, sized);
      vState.mass.set(at, mass);
      vState.speed.set(at, speeds.get(node));
      vState.stable.set(at, Math.sqrt(degree));
    }

    // Geometric mean, so a few huge nodes do not dominate the scale.
    const avgRadius = Math.exp(logRadiusSum / nodeCount);
    this.avgRadius = avgRadius;

    {
      const stableScale = Math.sqrt(1 / opts.scale.base);
      const massScale = 2.2 * Math.log(1 + 0.00003 * nodeCount) * avgRadius ** 2;

      for (let at = 0; at < nodeCount; at++) {
        let radius = vState.radius.get(at);
        // Compress radii above the average, so one outsized node cannot dictate
        // the whole layout's scale.
        if (radius > avgRadius) radius = avgRadius + 0.5 * (radius - avgRadius);

        vState.mass.set(at, (vState.mass.get(at) * radius) / massScale);
        vState.stable.set(at, 1 / (vState.stable.get(at) * stableScale));
      }
    }

    const maxLength = opts.clustering.maxLength;
    for (let edge = 0; edge < edgeCount; edge++) {
      const from = subg.source(edge);
      const to = subg.target(edge);
      const [target, ceiling] = targetLengthsFor(
        vState.radius.get(from), kcores.get(vs[from]),
        vState.radius.get(to), kcores.get(vs[to]),
        avgRadius, nodeCount, maxLength
      );
      eState.targetLength.set(edge, target);
      eState.maxTargetLength.set(edge, ceiling);
    }

    const graphDiameter = diameter(subg).diameter;
    const targetSpeed = opts.speed === undefined
      ? defaultTargetSpeed(nodeCount, graphDiameter)
      : opts.speed;
    const bounds = iterationBounds(
      idealIterationCount(nodeCount, graphDiameter), opts.adaptive, opts.iterations
    );

    if (opts.adaptive && adaptiveState) this.incrementalInit(adaptiveState, edgeAdaptive);

    this.schedule = new Schedule(
      opts.momentum, bounds, opts.maxRepulsionBias / avgRadius, targetSpeed, opts.adaptive
    );
  }

  /**
   * Restores edge mass and ceilings from a previous run, so an adaptive layout
   * does not re-fight tension it already resolved.
   */
  incrementalInit(previous, edgeAdaptive) {
    const { subg, eState, map: { es } } = this;
    const edgeCount = subg.countEdges();
    const floor = Math.max(3, 0.75 * Math.sqrt(subg.countVertices()));

    for (let edge = 0; edge < edgeCount; edge++) {
      const previousEdge = edgeAdaptive.get(es[edge]);
      if (previousEdge === edgeAdaptive.emptyValue) continue;

      const mass = previous.edges.mass.get(previousEdge);
      const ceiling = previous.edges.maxTargetLength.get(previousEdge);

      if (mass > 1 + SMALL_EPSILON && eState.targetLength.get(edge) < ceiling) {
        eState.mass.set(edge, mass);
        eState.maxTargetLength.set(edge, Math.max(1.01 * ceiling, floor));
      }
    }
  }

  /** @returns {boolean} true when this group has converged */
  run() {
    const finished = this.schedule.update();
    if (finished) return true;

    this.setupIteration();
    this.applyRepulsion();
    this.applyAttraction();
    this.applyDisplacement();
    return false;
  }

  /**
   * Applies the Nesterov look-ahead, clears displacements, and periodically
   * recomputes edge lengths.
   *
   * The look-ahead magnitude, weighted by each node's stability, is the
   * convergence signal: once the mean falls below 1 the group is settling.
   */
  setupIteration() {
    const { position: { xs, ys }, nesterov: { nxs, nys }, displacement, stable } = this.vState;
    const count = xs.size;

    let movement = 0;
    for (let at = 0; at < count; at++) {
      const lookAheadX = nxs.get(at);
      const lookAheadY = nys.get(at);
      xs.set(at, xs.get(at) + lookAheadX);
      ys.set(at, ys.get(at) + lookAheadY);
      movement += (lookAheadX * lookAheadX + lookAheadY * lookAheadY) * stable.get(at);
    }

    this.schedule.report(movement / count < 1);

    fillTensor(displacement.dxs, 0);
    fillTensor(displacement.dys, 0);

    const bigEnough = count >= this.opts.clustering.minGroupSize;
    if (bigEnough && this.schedule.periodicals().edgeLengths &&
        this.clustering.build(xs, ys) === null) {
      this.calculateEdgeLengths();
    }
  }

  applyRepulsion() {
    const { schedule, vState: { position, displacement, mass } } = this;
    this.nbodyModel.build(position.xs, position.ys, undefined, mass);
    const kernel = makeRepulsionKernel(schedule.repulsion());
    this.nbodyModel.runOnPoints(kernel, displacement.dxs, displacement.dys, schedule.theta());
  }

  applyAttraction() {
    const { mass, targetLength, maxTargetLength, massIntegral } = this.eState;
    const {
      displacement: { dxs, dys }, position: { xs, ys }, nesterov: { nxs, nys },
    } = this.vState;

    const scale = this.schedule.edgeReweightingSpeed() / this.avgRadius;
    const reweightSpeed = this.opts.clustering.reweightSpeed;
    const endpoints = this.subg.rawPairs();
    const edgeCount = mass.size;

    for (let edge = 0, at = 0; edge < edgeCount; edge++) {
      const from = endpoints[at++];
      const to = endpoints[at++];

      let dx = xs.get(to) - xs.get(from);
      let dy = ys.get(to) - ys.get(from);
      let edgeMass = mass.get(edge);

      const distance = Math.sqrt(dx * dx + dy * dy);
      const ceiling = maxTargetLength.get(edge);

      if (distance > ceiling || edgeMass > 1) {
        // Separation before the look-ahead was applied, i.e. one step back.
        const previousDx = xs.get(to) - nxs.get(to) - (xs.get(from) - nxs.get(from));
        const previousDy = ys.get(to) - nys.get(to) - (ys.get(from) - nys.get(from));
        const previous = Math.sqrt(previousDx * previousDx + previousDy * previousDy);

        const reweighted = edgeReweightingKernel(
          distance, previous, ceiling, massIntegral.get(edge), edgeMass, reweightSpeed, scale
        );
        mass.set(edge, reweighted.m);
        massIntegral.set(edge, reweighted.int);
        edgeMass = reweighted.m;
      }

      const force = attractionKernel(distance, edgeMass, targetLength.get(edge));
      dx *= force;
      dy *= force;

      // Written through `values` to skip repeated index arithmetic in this loop.
      dxs.values[dxs.index(to)] -= dx;
      dys.values[dys.index(to)] -= dy;
      dxs.values[dxs.index(from)] += dx;
      dys.values[dys.index(from)] += dy;
    }
  }

  /** Adam update with Nesterov look-ahead re-applied for the next iteration. */
  applyDisplacement() {
    const { schedule, vState, avgRadius } = this;
    const {
      moment: { mxs, mys }, moment2: { m2xs, m2ys },
      displacement: { dxs, dys }, position: { xs, ys },
      nesterov: { nxs, nys }, speed, mass,
    } = vState;

    const { beta1, beta2 } = schedule.momentum();
    const stepScale = schedule.speed() * avgRadius;

    for (let at = 0, count = xs.size; at < count; at++) {
      let dx = dxs.get(at);
      let dy = dys.get(at);

      const momentX = beta1 * mxs.get(at) + (1 - beta1) * dx;
      const momentY = beta1 * mys.get(at) + (1 - beta1) * dy;
      mxs.set(at, momentX);
      mys.set(at, momentY);

      const varianceX = beta2 * m2xs.get(at) + (1 - beta2) * (dx * dx);
      const varianceY = beta2 * m2ys.get(at) + (1 - beta2) * (dy * dy);
      m2xs.set(at, varianceX);
      m2ys.set(at, varianceY);

      const step = stepScale * speed.get(at);
      // Node mass acts as Adam's epsilon, so heavy nodes take smaller steps.
      const nodeMass = mass.get(at);
      dx = step * (momentX / (Math.sqrt(varianceX) + nodeMass));
      dy = step * (momentY / (Math.sqrt(varianceY) + nodeMass));

      // Undo the previous look-ahead, take the step, then look ahead again.
      xs.set(at, xs.get(at) - nxs.get(at) + dx);
      ys.set(at, ys.get(at) - nys.get(at) + dy);
      nxs.set(at, dx * beta1);
      nys.set(at, dy * beta1);
    }
  }

  /**
   * Stretches edges that cross a cluster boundary, so unrelated clusters are
   * pushed apart rather than being held together by a few long links.
   *
   * The new ceiling blends the component of the cluster separation along the
   * edge with the current ceiling, and never drops below twice the edge's target.
   */
  calculateEdgeLengths() {
    const {
      vState: { position, radius }, eState: { targetLength, maxTargetLength },
      subg, clustering, opts: { clustering: clusteringOpts },
    } = this;

    const separation =
      clusteringOpts.separation || Math.max(3, 0.75 * Math.sqrt(subg.countVertices()));

    clustering.evaluate(radius, clusteringOpts.outlierTolerance, this.avgRadius * separation);

    const clusters = clustering.clusters;
    if (clusters.countGroups() <= 1) return;

    const { xs, ys } = position;
    const separatingPair = clustering.separations();
    const endpoints = subg.rawPairs();

    for (let edge = 0, at = 0; at < endpoints.length; edge++) {
      const from = endpoints[at++];
      const to = endpoints[at++];
      const ceiling = maxTargetLength.get(edge);

      if (clusters.get(from) === clusters.get(to) || ceiling === Infinity) continue;

      const dx = xs.get(from) - xs.get(to);
      const dy = ys.get(from) - ys.get(to);
      const distance = Math.sqrt(dx * dx + dy * dy);

      // How far apart the clusters are, measured along this edge's direction.
      const [pairA, pairB] = separatingPair(from, to);
      const across = { x: xs.get(pairA) - xs.get(pairB), y: ys.get(pairA) - ys.get(pairB) };
      const along = { x: dx / distance, y: dy / distance };
      const projected = Math.abs(dot2d(across, along));

      const gap = projected - separation * Math.min(radius.get(from), radius.get(to));
      const stretched = 0.33 * (distance - gap) + 0.67 * Math.min(ceiling, distance);

      maxTargetLength.set(edge, Math.max(stretched, 2 * targetLength.get(edge)));
    }
  }

  extractPositions(positions) {
    const nodes = this.map.vs;
    const count = this.subg.countVertices();
    const { xs, ys } = this.vState.position;

    for (let at = 0; at < count; at++) {
      const point = positions.get(nodes[at]);
      point.x = xs.get(at);
      point.y = ys.get(at);
    }
  }

  /** Writes this group's edge masses and cluster ids into shared state. */
  extractState(shared) {
    const { es, vs } = this.map;
    const eState = this.eState;

    for (let at = 0; at < es.length; at++) {
      const edge = es[at];
      shared.edges.mass.set(edge, eState.mass.get(at));
      shared.edges.maxTargetLength.set(edge, eState.maxTargetLength.get(at));
    }

    if (this.clustering.clusters) {
      const clusters = this.clustering.clusters;
      for (let at = 0; at < vs.length; at++) {
        shared.verts.cluster.set(vs[at], clusters.get(at));
      }
    }
  }
}

/* ------------------------------------------------------------ outer layout */

export class ForceDirected {
  constructor(graph, opts) {
    this.graph = graph;
    this.opts = opts;
    this.activeGroups = -1;
    this.groups = [];
    this.adaptiveState = null;
  }

  progress() {
    return this.counter ? this.counter.progress() : 0;
  }

  initialize(properties, previousState) {
    if (this.opts.adaptive && previousState !== undefined) this.adaptiveState = previousState;
  }

  run(properties) {
    if (!this.counter) {
      const nodeCount = this.graph.countVertices();
      const radii = properties[LayoutProperty.radius];

      this.initInternal(properties[LayoutProperty.group], {
        [LayoutProperty.position2d]: properties[LayoutProperty.position2d],
        [LayoutProperty.radius]: radii,
        [LayoutProperty.circumcircle]:
          properties[LayoutProperty.circumcircle] ?? circumcircleFromRadiusProp(radii),
        [LayoutProperty.degree]: properties[LayoutProperty.degree],
        [LayoutProperty.avgNeighbourDegree]: properties[LayoutProperty.avgNeighbourDegree],
        [LayoutProperty.kcore]: properties[LayoutProperty.kcore],
        [LayoutProperty.speed]:
          properties[LayoutProperty.speed] ?? ConstantPropertyMap.fromSize(nodeCount, 1),
        [LayoutProperty.eAdaptive]: properties[LayoutProperty.eAdaptive],
        [LayoutProperty.vAdaptive]: properties[LayoutProperty.vAdaptive],
      });
    }

    const groups = this.groups;
    const positions = properties[LayoutProperty.position2d];

    for (let at = 0; at < this.activeGroups; at++) {
      const group = groups[at];
      const finished = group.run();

      // Swap a finished group past the active boundary and re-test this slot.
      if (finished) {
        swap(groups, at--, --this.activeGroups);
      }

      this.counter.increment(this.activeGroups === 0);

      // Without liveUpdate, only one group is stepped per run.
      if (!finished && !this.opts.liveUpdate) break;

      group.extractPositions(positions);
    }
  }

  initInternal(groups, properties) {
    const scale = this.opts.scale;
    const nodeCount = this.graph.countVertices();
    const builder = new SubgraphBuilder(this.graph);

    const sizer = nodeSizer(nodeCount, scale.attenuation, { min: 1.5, max: 4 });
    const scaleFactor = 0.33 + 3 ** (-scale.attenuation - 0.365);
    const sizeOf = (radius, circleRadius) => sizer(radius, circleRadius) * scaleFactor;

    let totalIterations = 0;

    this.groups = reduceIterator(
      builder.induceAll(groups),
      (collected, [localPairs, subgraph]) => {
        const size = subgraph.vs.length;
        if (size <= 1) return collected; // nothing to lay out

        // rewriteEdges orients each edge toward the higher-degree endpoint,
        // which shortens adjacency probing in the inner loops.
        const subg = new AdjacencyGraph('u', false, true);
        subg.build(localPairs, size);

        const engine = new GroupEngine(this.opts, subg, subgraph);
        engine.initialize(properties, sizeOf, this.adaptiveState);
        totalIterations += Math.ceil(engine.schedule.iter.max);
        collected.push(engine);
        return collected;
      },
      []
    );

    this.activeGroups = this.groups.length;
    this.counter = new ProgressCounter(totalIterations);
  }

  /** Shared edge and cluster state, for a later adaptive run. */
  state() {
    const shared = {
      edges: createSharedEdgeState(this.graph.countEdges()),
      verts: createClusterState(this.graph.countVertices()),
    };
    this.groups.forEach(group => group.extractState(shared));
    return shared;
  }
}

export function createForceDirected(graph, opts) {
  return new ForceDirected(graph, mergeAll({}, opts, FORCE_DIRECTED_DEFAULTS));
}

/** Namespace matching the bundle's `Pc`. */
export const forceDirected = {
  __proto__: null,
  defaultOpts: FORCE_DIRECTED_DEFAULTS,
  unbiasedMoment,
  biasedRepulsionKernel,
  attractionKernel,
  edgeReweightingKernel,
  create: createForceDirected,
};
