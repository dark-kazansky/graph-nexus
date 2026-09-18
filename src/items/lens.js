/**
 * Lens layout, and the lazy analysis property bag.
 *
 * Unlike the force-directed engine, this solves for positions directly. Each
 * iteration computes a repulsion vector `b`, then solves `M x = b` by conjugate
 * gradient, where `M = (nI - J) + alpha * L`:
 *
 *   L        the graph Laplacian, `D - A`, which pulls adjacent nodes together
 *   nI - J   `n` times identity minus the all-ones matrix, which penalises
 *            deviation from the mean and so removes the translation nullspace
 *            that would otherwise make the system singular
 *   alpha    the attraction weight, dropped sharply after the first phase
 *
 * The two-phase `alpha` schedule is the "lens" effect: a strong attraction pass
 * pulls clusters into shape, then a much weaker one lets repulsion spread them
 * apart without losing that structure.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700 (`lens: du`, `analysisProps: fu`):
 *   nu -> Lens          au -> createLensPhase   cu -> createLens
 *   du -> lens          fu -> analysisProps
 * Internal:
 *   eu -> LENS_DEFAULTS      ou -> createLensVertexState
 *   iu -> lensRepulsionKernel  ru -> centreOnMean
 *   su -> LensSchedule       lu -> LENS_PHASE_DEFAULTS
 */

import * as boxes from '../geometry/box.js';
import { LayoutProperty } from '../layout-core/layoutCommon.js';
import { PhasedLayout, nodeSizer, circumcircleFromRadiusProp } from '../layout-core/phasedLayout.js';
import { createRandomScatter } from '../layout-core/layoutCommon.js';
import { removeOverlaps } from '../packing-core/diskPacking.js';
import { BarnesHutTree } from '../geometry/quadtree.js';
import { connectedComponentsFrom } from '../graph-core/connectedComponents.js';
import { avgNeighborDegree, degrees, kCore } from '../graph-core/graphMetrics.js';
import { defineLazyProperties } from '../core/propertyBags.js';
import { clamp, createSeededGenerator, uniform } from '../core/random.js';
import { forEach as forEachIterator, reduce as reduceIterator } from '../core/lazyIterators.js';
import {
  addScalar, addScaled, cloneTensor, dot, fillTensor, minMax, multiplyScalar,
  sum, tensorOfShape, unstack,
} from '../geometry/tensor.js';
import { mergeAll } from '../core/deepMerge.js';

export const LENS_DEFAULTS = {
  scale: { base: 42, attenuation: 0 },
  iterations: 14,
  clustering: { phase1Iterations: 8, phase1Strength: 10, phase2Strength: 0.025 },
  quadTreeLeafThreshold: 16,
  theta: 1,
  unitNodeSize: 27,
  liveUpdate: true,
};

export const LENS_PHASE_DEFAULTS = { initializationOpts: { seed: undefined } };

/** Fixed seed for the per-iteration bounding-box jitter, so runs reproduce. */
const AABB_JITTER_SEED = 9;

/** Iterations and residual tolerance for the inner conjugate-gradient solve. */
const CG_MAX_ITERATIONS = 20;
const CG_TOLERANCE_PER_NODE = 0.01;

function createLensVertexState(count) {
  const positions = tensorOfShape([2, count], 'f64');
  const [xs, ys] = unstack(positions);

  const scratch = tensorOfShape([2, count], 'f32');
  const [mass, area] = unstack(scratch);
  fillTensor(mass, 1);
  fillTensor(area, 1);

  return { position: { xs, ys }, mass, area };
}

/**
 * Constant-magnitude repulsion along the unit separation direction.
 *
 * Note the magnitude is **independent of distance**: `dx * (mass / distance)` is
 * the unit direction scaled by the other body's mass, so a body 10 units away
 * pushes exactly as hard as one 100 units away. That makes this the gradient of a
 * potential linear in distance, not the inverse-square of the force-directed
 * engine — which is what suits a solver taking one large step per iteration
 * rather than many small ones.
 *
 * The 0.001 floor guards coincident bodies.
 */
export function lensRepulsionKernel(x, y, mass, otherX, otherY, otherMass, out) {
  const dx = x - otherX;
  const dy = y - otherY;
  const scale = otherMass / Math.max(0.001, Math.sqrt(dx * dx + dy * dy));
  out.x += dx * scale;
  out.y += dy * scale;
}

/** Shifts both axes to zero mean, pinning the centroid at the origin. */
function centreOnMean(xs, ys) {
  const count = xs.shape[0];
  addScalar(xs, -(sum(xs) / count));
  addScalar(ys, -(sum(ys) / count));
}

/**
 * Iteration counter that drops the attraction weight after the first phase.
 */
export class LensSchedule {
  constructor(numVerts, maxIterations, phase1Iterations, phase1Strength, phase2Strength) {
    this.numVerts = numVerts;
    this.maxIterations = maxIterations;
    this.ph1Iterations = phase1Iterations;
    this.ph2ClusterStrength = phase2Strength;
    this.progress = 0;
    this.iteration = 0;
    this.alpha = numVerts * phase1Strength;
  }

  update() {
    this.iteration++;
    if (this.iteration === this.ph1Iterations) {
      this.alpha = this.numVerts * this.ph2ClusterStrength;
    }
    this.progress = clamp((this.iteration + 1) / this.maxIterations, 0, 1);
    return this.progress;
  }
}

export class Lens {
  constructor(graph, opts = {}) {
    this.g = graph;
    this.opts = opts;
    this.aabbScale = uniform(1, 1.5, createSeededGenerator(AABB_JITTER_SEED));
    this.nbodyModel = new BarnesHutTree('f64', undefined, opts.quadTreeLeafThreshold);
    this.vState = createLensVertexState(graph.countVertices());
  }

  progress() {
    return this.schedule ? this.schedule.progress : 0;
  }

  /**
   * Seeds positions, and mass and area from the sized radii.
   *
   * Mass is normalised by the mean so the repulsion scale is independent of the
   * absolute node sizes.
   */
  initializeVertexState(properties, sizeOf) {
    const radii = properties[LayoutProperty.radius];
    const positions = properties[LayoutProperty.position2d];
    const circles = properties[LayoutProperty.circumcircle];

    const { g: graph, vState } = this;
    const count = graph.countVertices();
    if (count === 0) return;

    const meanSize =
      reduceIterator(
        graph.iterateVertices(),
        (total, node) => total + sizeOf(radii.get(node), circles.get(node).r),
        0
      ) / count;

    forEachIterator(graph.iterateVertices(), (node, at) => {
      const point = positions.get(node);
      const size = sizeOf(radii.get(node), circles.get(node).r);

      vState.position.xs.set(at, point.x);
      vState.position.ys.set(at, point.y);
      vState.mass.set(at, size / meanSize);
      // Area of the node's bounding square, used only by the scale heuristic.
      vState.area.set(at, 4 * size * size);
    });
  }

  run(properties) {
    if (this.schedule) {
      // Work in unscaled space, so undo the display scaling applied last time.
      if (this.opts.liveUpdate) this.scalePositions(1 / this.overallScale);
    } else {
      const { iterations, clustering, scale } = this.opts;
      const count = this.g.countVertices();

      this.schedule = new LensSchedule(
        count, iterations, clustering.phase1Iterations,
        clustering.phase1Strength, clustering.phase2Strength
      );

      const radii = properties[LayoutProperty.radius];
      const sizer = nodeSizer(count, scale.attenuation, { min: 1.5, max: 4 });

      this.initializeVertexState({
        [LayoutProperty.radius]: radii,
        [LayoutProperty.position2d]: properties[LayoutProperty.position2d],
        [LayoutProperty.circumcircle]:
          properties[LayoutProperty.circumcircle] ?? circumcircleFromRadiusProp(radii),
      }, sizer);

      this.setOverallScale();
    }

    // x and y are solved independently, so a seed with no variation on one axis
    // stays fixed on that axis. `createLens` runs random scatter first for this
    // reason; a caller driving `Lens` directly must supply genuinely 2D seeds.
    this.setupIteration();
    this.computeBVectors();

    const [bx, by] = unstack(this.bVec);
    const { xs, ys } = this.vState.position;
    this.conjugateGradientMethod(bx, xs);
    this.conjugateGradientMethod(by, ys);
    centreOnMean(xs, ys);

    const progress = this.schedule.update();
    if (this.opts.liveUpdate || progress >= 1) {
      this.scalePositions(this.overallScale);
      this.updatePositions(properties[LayoutProperty.position2d]);
    }
  }

  /**
   * Display scale for the solved coordinates, which come out normalised.
   *
   * Grows with the square root of node count, shrinks for sparse graphs (below
   * one edge per node), and is nudged by how the mean node area compares to the
   * nominal unit size.
   */
  setOverallScale() {
    const { area } = this.vState;
    const { scale } = this.opts;
    const count = area.size;
    const edgeCount = this.g.countEdges();

    this.overallScale = Math.sqrt(count) * (2 - scale.attenuation) * scale.base;

    if (edgeCount / count < 1) {
      const floor = 0.65;
      const density = edgeCount / count;
      this.overallScale *= floor + density * (1 - floor);
    }

    let areaTotal = 0;
    for (let at = 0; at < count; at++) areaTotal += Math.max(1, area.get(at));
    const meanArea = areaTotal / this.g.countVertices();

    this.overallScale *= 1 + 0.015 * (Math.sqrt(meanArea) - 2 * this.opts.unitNodeSize);
  }

  scalePositions(factor) {
    const { xs, ys } = this.vState.position;
    multiplyScalar(xs, factor);
    multiplyScalar(ys, factor);
  }

  /**
   * Allocates this iteration's `b` vector and rebuilds the n-body tree.
   *
   * The bounding box is jittered by a random 1.0-1.5x each iteration, which
   * shifts the quadtree's cell boundaries and stops artefacts from the
   * subdivision aligning with the layout.
   */
  setupIteration() {
    const { vState: { position: { xs, ys }, mass }, aabbScale } = this;
    const count = this.g.countVertices();

    this.bVec = tensorOfShape([2, count], 'f64');

    const [minX, maxX] = minMax(xs);
    const [minY, maxY] = minMax(ys);
    const bounds = boxes.create(minX, maxX, minY, maxY);
    const jitter = aabbScale();
    boxes.scale(bounds, jitter, jitter);

    this.nbodyModel.build(xs, ys, bounds, mass);
  }

  computeBVectors() {
    const [bx, by] = unstack(this.bVec);
    this.nbodyModel.runOnPoints(lensRepulsionKernel, bx, by, this.opts.theta);
    centreOnMean(bx, by);
  }

  updatePositions(positions) {
    const { xs, ys } = this.vState.position;
    forEachIterator(this.g.iterateVertices(), (node, at) => {
      const point = positions.get(node);
      point.x = xs.get(at);
      point.y = ys.get(at);
    });
  }

  /** Graph Laplacian applied to a vector: `(Lv)_i = deg_i * v_i - sum_{j~i} v_j`. */
  multiplyByL(vector) {
    const count = vector.shape[0];
    const result = tensorOfShape([count], 'f64');
    const adjacency = this.g.adjacency();

    for (let node = 0; node < count; node++) {
      let neighbourSum = 0;
      let degree = 0;

      adjacency.reset(node);
      for (let step = adjacency.next(); step.done === false; step = adjacency.next()) {
        neighbourSum -= vector.get(step.value);
        degree++;
      }

      result.set(node, neighbourSum + degree * vector.get(node));
    }

    return result;
  }

  /**
   * The full system operator: `(nI - J) v + alpha * L v`.
   *
   * `J v` is the all-ones matrix applied to `v`, i.e. every entry becomes the
   * sum of `v` — computed as one scalar subtraction rather than a matrix product.
   */
  multiplyByLM(vector) {
    const count = vector.shape[0];
    const vectorSum = sum(vector);

    const laplacian = this.multiplyByL(vector);
    multiplyScalar(laplacian, this.schedule.alpha);

    const result = cloneTensor(vector);
    multiplyScalar(result, count);
    addScalar(result, -vectorSum);
    addScaled(result, laplacian);

    return result;
  }

  /**
   * Solves `M x = b` in place, `M` being `multiplyByLM`.
   *
   * Standard conjugate gradient, capped at 20 iterations — the system is only an
   * approximation of the layout objective, so solving it exactly is wasted work.
   */
  conjugateGradientMethod(b, x) {
    const tolerance = CG_TOLERANCE_PER_NODE * this.g.countVertices();

    // residual = b - M x
    const residual = this.multiplyByLM(x);
    multiplyScalar(residual, -1);
    addScaled(residual, b);

    const direction = cloneTensor(residual);
    let residualNorm = dot(residual, residual);

    for (let step = 0; step < CG_MAX_ITERATIONS && residualNorm > tolerance; step++) {
      const applied = this.multiplyByLM(direction);
      const stepSize = residualNorm / dot(applied, direction);

      addScaled(x, direction, stepSize);
      addScaled(residual, applied, -stepSize);

      const nextNorm = dot(residual, residual);
      const beta = nextNorm / residualNorm;
      residualNorm = nextNorm;

      // direction = residual + beta * direction
      multiplyScalar(direction, beta);
      addScaled(direction, residual);
    }
  }
}

export function createLensPhase(graph, opts) {
  return new Lens(graph, mergeAll({}, opts, LENS_DEFAULTS));
}

/** Scatter, then the lens solve, then overlap removal. */
export function createLens(graph, opts = {}) {
  const settings = mergeAll({}, opts, LENS_PHASE_DEFAULTS);
  const overlapOptions = { scale: { attenuation: settings.scale?.attenuation } };

  return new PhasedLayout([
    [createRandomScatter(settings.initializationOpts), 0],
    [createLensPhase(graph, settings), 1],
    [removeOverlaps(overlapOptions), 2],
  ]);
}

/** Namespace matching the bundle's `du`. */
export const lens = { __proto__: null, create: createLens };

/* ------------------------------------------------------- analysis properties */

/**
 * Adds the derived graph metrics to a property bag, lazily.
 *
 * Each is defined as a memoised getter, so a layout that never reads `kcore`
 * never pays for the decomposition. `avgNeighbourDegree` and `kcore` both read
 * `degree` off the bag, which triggers its getter in turn.
 *
 * Existing keys are left untouched, so a caller can supply precomputed metrics.
 *
 * @param {object} graph
 * @param {object} [properties] mutated and returned
 */
export function analysisProps(graph, properties) {
  const bag = properties ?? {};

  defineLazyProperties(bag, {
    [LayoutProperty.group]: () =>
      connectedComponentsFrom(graph.iterateAdjacentPairs(false), graph.countVertices()),
    [LayoutProperty.degree]: () => degrees(graph),
    // The artifact called a stripped no-op assertion here checking that the
    // degree property's size matched the vertex count.
    [LayoutProperty.avgNeighbourDegree]: self => avgNeighborDegree(graph, self[LayoutProperty.degree]),
    [LayoutProperty.kcore]: self => kCore(graph, self[LayoutProperty.degree]),
  });

  return bag;
}
