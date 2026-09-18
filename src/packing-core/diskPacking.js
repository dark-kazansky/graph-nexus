/**
 * Disk packing layout: arranges whole groups as circles that do not overlap.
 *
 * Each group is reduced to one bounding circle, those circles are packed against
 * each other with the iterative circle-packing solver, and the resulting
 * translation is then applied to every member of the group. So the expensive
 * relaxation runs over group count, not node count.
 *
 * `DefaultSchedule` decides when to stop. It runs attraction and repulsion
 * together until convergence stalls, then switches to repulsion only — which
 * resolves the remaining overlaps without dragging groups back together — and
 * finishes when nothing overlaps or the iteration ceiling is hit.
 *
 * Refactored from the minified bundle. Names come from the `_l` namespace at
 * line 4723:
 *   Hl -> DefaultSchedule   Ql -> createGroupPacking
 * Internal:
 *   Wl -> GroupPacking      Nl -> groupBoundingCircle
 *   Ul -> seedRingFromFixed jl -> weightedFocalNode
 *   Vl, Xl -> defaults
 */

import { LayoutProperty, ProgressCounter } from '../layout-core/layoutCommon.js';
import { nodeSizer } from '../layout-core/phasedLayout.js';
import { circumcircleFromRadiusProp } from '../layout-core/phasedLayout.js';
import { InterleavingCircles } from './circlePacking.js';
import { Solver as PackingSolver } from './circlePacking.js';
import { circleConcavity, concave } from '../geometry/concavity.js';
import { radialExtents } from '../geometry/enclosingCircle.js';
import { triangulateSubset } from '../geometry/delaunay.js';
import { buildProperty } from '../core/propertyBags.js';
import { ConstantPropertyMap } from '../geometry/vertexArrays.js';
import { SMALL_EPSILON, clamp, createSeededGenerator, uniform } from '../core/random.js';
import { drainToArray, filter, forEach as forEachIterator } from '../core/lazyIterators.js';
import { minMax, standardDeviationAndMean, tensorOfShape, unstack } from '../geometry/tensor.js';
import { mergeAll } from '../core/deepMerge.js';

/** Convergence below this counts as stalled, so attraction is switched off. */
const CONVERGENCE_STALL = 0.04;

/** Fixed seed for the solver's jitter, so a packing is reproducible. */
const JITTER_SEED = 37;

/**
 * Two-stage stopping rule for the packing solvers.
 *
 * Stage one moves groups together and apart at once. Once convergence stalls and
 * the minimum iteration count is met, it flips to repulsion only, so the last
 * overlaps can clear without groups being pulled back into each other.
 */
export class DefaultSchedule {
  /**
   * @param {{min: number, max: number}} iterations
   * @param {number} speed attraction strength while stage one lasts
   */
  constructor(iterations, speed) {
    this.opts = iterations;
    this.speed = speed;
    this.repulsionOnly = false;
    this.iteration = -1;
    this.progress = 0;
    this.update(1, 1);
  }

  /** Zero once in repulsion-only mode, which disables the attraction pass. */
  packingSpeed() {
    return this.repulsionOnly ? 0 : this.speed;
  }

  /**
   * @param {number} convergence mean squared separation error from `pack`
   * @param {number} overlapping how many pairs still overlap
   * @returns {number} 1 when finished
   */
  update(convergence, overlapping) {
    const iteration = ++this.iteration;
    const { min, max } = this.opts;

    if (iteration >= min && convergence <= CONVERGENCE_STALL) this.repulsionOnly = true;

    const finished = iteration >= max || (overlapping === 0 && this.repulsionOnly);
    this.progress = finished ? 1 : 0;
    return this.progress;
  }
}

/* ------------------------------------------------------------- defaults */

export const GROUP_PACKING_DEFAULTS = {
  speed: undefined,
  iterations: { min: 10, max: 60 },
  focalPoint: 0,
  padding: { proportion: 0, min: 0, max: 0 },
  cpIterations: 8,
  initialize: 1,
  adaptive: false,
  liveUpdate: false,
  scale: { attenuation: 0 },
};

/** Variant with real padding and a shorter schedule, for combo packing. */
export const COMBO_PACKING_DEFAULTS = mergeAll(
  {
    padding: { proportion: 0.025, min: 1, max: Infinity },
    iterations: { min: 1, max: 10 },
  },
  GROUP_PACKING_DEFAULTS
);

/* -------------------------------------------------------------- helpers */

/**
 * Smallest circle enclosing a group, in world coordinates.
 *
 * Each member's circle is its `circumcircle` offset by its position, so a node
 * whose circle is not centred on it is handled correctly.
 */
function groupBoundingCircle(members, positions, circles) {
  return radialExtents(
    drainToArray(members, node => {
      const position = positions.get(node);
      const circle = circles.get(node);
      return { x: position.x + circle.x, y: position.y + circle.y, r: circle.r };
    })
  );
}

/**
 * Node whose position best represents a set: the one closest to the
 * radius-squared-weighted centroid, measured from its own edge.
 *
 * Weighting by area rather than count stops a cloud of small nodes from pulling
 * the focal point away from the large ones.
 */
function weightedFocalNode(nodes, xs, ys, radii) {
  const count = nodes.length;

  let weightTotal = 0;
  for (let at = 0; at < count; at++) {
    const radius = radii.get(nodes[at]);
    weightTotal += radius * radius;
  }

  let centroidX = 0;
  let centroidY = 0;
  const inverseTotal = 1 / weightTotal;
  for (let at = 0; at < count; at++) {
    const node = nodes[at];
    const radius = radii.get(node);
    const weight = inverseTotal * radius * radius;
    centroidX += weight * xs.get(node);
    centroidY += weight * ys.get(node);
  }

  let best = 0;
  let bestGap = Infinity;
  for (let at = 0; at < count; at++) {
    const node = nodes[at];
    const dx = xs.get(node) - centroidX;
    const dy = ys.get(node) - centroidY;
    const gap = Math.sqrt(dx * dx + dy * dy) - radii.get(node);
    if (gap < bestGap) {
      best = node;
      bestGap = gap;
    }
  }

  return { x: xs.get(best), y: ys.get(best) };
}

/**
 * Where to start placing movable groups around already-fixed ones.
 *
 * Triangulates the fixed set, takes its concave hull, and picks the hull edge
 * whose midpoint is nearest the focal point — new groups then start growing from
 * that direction, which is the shortest way out of the existing arrangement.
 *
 * @returns {{rotation: number|undefined, radius: number, mask: object|undefined}}
 *   `mask` marks the nodes on the hull, so attraction can be limited to them
 */
function seedRingFromFixed(xs, ys, radii, focalPoint, padding, fixedNodes) {
  const hullSlack = 6 * padding;
  const triangles = [];

  let rotation;
  let mask;
  let radius = 0;

  if (triangulateSubset(fixedNodes, xs, ys, triangles, 0) === null) {
    mask = tensorOfShape([xs.size], 'i32');

    const isConcave = circleConcavity(xs, ys, radii, hullSlack);
    const hull = concave(xs.size, triangles, isConcave);

    let nearest = Infinity;
    for (let step = hull.next(); step.done === false; step = hull.next()) {
      const [from, to] = step.value;
      mask.set(from, 1);
      mask.set(to, 1);

      const midX = 0.5 * (xs.get(from) + xs.get(to));
      const midY = 0.5 * (ys.get(from) + ys.get(to));
      const distance = Math.hypot(focalPoint.x - midX, focalPoint.y - midY);

      if (distance < nearest) {
        // Screen y is inverted, hence the argument order.
        rotation = Math.atan2(focalPoint.y - midY, midX - focalPoint.x);
        nearest = distance;
      }
    }

    if (rotation < 0) rotation += 2 * Math.PI;
  }

  // Ring must clear the furthest fixed node.
  for (let at = 0; at < fixedNodes.length; at++) {
    const node = fixedNodes[at];
    const reach =
      Math.hypot(focalPoint.x - xs.get(node), focalPoint.y - ys.get(node)) + radii.get(node);
    if (reach > radius) radius = reach;
  }

  radius += padding;
  return { rotation, radius, mask };
}

/* ---------------------------------------------------------------- layout */

export class GroupPacking {
  constructor(opts) {
    this.opts = opts;
    this.groupState = [];
    this.schedule = null;
  }

  progress() {
    return this.counter ? this.counter.progress() : 0;
  }

  initialize(properties) {
    this.counter = new ProgressCounter(this.opts.iterations.max);

    const groups = properties[LayoutProperty.group];
    const positions = properties[LayoutProperty.position2d];
    const circles =
      properties[LayoutProperty.boundingCircle] ??
      circumcircleFromRadiusProp(properties[LayoutProperty.radius]);
    const speeds = properties[LayoutProperty.speed];

    if (!this.opts.adaptive) {
      this.groupState = drainToArray(groups.iterateGroups(), group => ({ x: 0, y: 0, id: group }));
      return;
    }

    const adaptive = properties[LayoutProperty.vAdaptive];

    this.groupState = drainToArray(groups.iterateGroups(), group => {
      let members = groups.iterateGroup(group);

      // In a partly-new group, measure only the pre-existing members, so the
      // group's circle stays anchored to where it already was.
      if (adaptive) {
        let newcomers = 0;
        const counting = groups.iterateGroup(group);
        for (let step = counting.next(); step.done === false; step = counting.next()) {
          if (adaptive.get(step.value) === adaptive.emptyValue) newcomers++;
        }
        if (newcomers > 0 && newcomers < groups.groupSize(group)) {
          members = filter(members, node => adaptive.get(node) !== adaptive.emptyValue);
        }
      }

      const state = groupBoundingCircle(members, positions, circles);
      state.id = group;

      // A pinned member anchors the whole group.
      const all = groups.iterateGroup(group);
      for (let step = all.next(); step.done === false; step = all.next()) {
        if (speeds.get(step.value) < SMALL_EPSILON) {
          const { x, y } = positions.get(step.value);
          state.anchor = { x, y, id: step.value };
          break;
        }
      }

      return state;
    });
  }

  run(properties) {
    const opts = this.opts;
    const groups = properties[LayoutProperty.group];
    const positions = properties[LayoutProperty.position2d];
    const circles =
      properties[LayoutProperty.boundingCircle] ??
      circumcircleFromRadiusProp(properties[LayoutProperty.radius]);

    if (this.schedule === null) {
      const nodeCount = positions.size;

      if (nodeCount === 0) {
        this.schedule = new DefaultSchedule({ min: 0, max: 0 }, 0);
        this.counter.increment(true);
        return;
      }

      const groupSpeeds =
        properties[LayoutProperty.groupSpeed] ?? ConstantPropertyMap.fromSize(nodeCount, 1);
      const speed = this.initInternal(positions, circles, groups, groupSpeeds);
      this.schedule = new DefaultSchedule(opts.iterations, speed);
    }

    const result = this.runSolver(this.schedule.packingSpeed());
    const finished = this.schedule.update(result.convergence, result.broken);

    if (opts.liveUpdate || finished >= 1) this.moveGroups(positions, groups);
    this.counter.increment(this.schedule && this.schedule.progress >= 1);
  }

  runSolver(speed) {
    const { opts, solver, xyrs } = this;
    const [xs, ys, radii, scales] = unstack(xyrs);

    if (solver.build(xs, ys, radii, scales, this.attractionMask) !== null) {
      throw new Error('packing fail');
    }

    return {
      convergence: speed > SMALL_EPSILON ? solver.pack(speed) : 1,
      broken: solver.solve(opts.cpIterations, 0.5),
    };
  }

  /**
   * Builds the per-group circle set the solver works on, seeds initial
   * positions, and returns the attraction speed to use.
   *
   * The group data is a `[4, groupCount]` tensor of x, y, radius and scale, so
   * the solver sees ordinary rank-1 views via `unstack`.
   */
  initInternal(positions, circles, groups, groupSpeeds) {
    const { padding } = this.opts;
    const groupCount = groups.countGroups();

    const xyrs = tensorOfShape([4, groupCount], 'f64');
    this.xyrs = xyrs;
    const [xs, ys, radii, scales] = unstack(xyrs);
    const minPadding = padding.min;

    this.groupState.forEach((state, at) => {
      const circle = groupBoundingCircle(groups.iterateGroup(state.id), positions, circles);

      let x = circle.x;
      let y = circle.y;

      if (this.opts.adaptive) {
        if (state.anchor) {
          // Keep the anchor node where it is and carry the group with it.
          const anchorNow = positions.get(state.anchor.id);
          x = state.anchor.x + circle.x - anchorNow.x;
          y = state.anchor.y + circle.y - anchorNow.y;
        } else {
          x = state.x;
          y = state.y;
        }
      }

      state.x = circle.x;
      state.y = circle.y;

      // Proportional padding, clamped so it never falls below zero or exceeds
      // the configured maximum.
      const extra = clamp(circle.r * padding.proportion - minPadding, 0, padding.max - minPadding);

      xs.set(at, x);
      ys.set(at, y);
      radii.set(at, circle.r + extra);
      scales.set(at, 1);
    });

    if (this.opts.adaptive) this.moveGroups(positions, groups);

    // Split groups into pinned and movable by their speed.
    const pinned = [];
    const movable = [];
    this.groupState.forEach((state, at) => {
      const speed = groupSpeeds.get(state.id);
      if (speed > SMALL_EPSILON) movable.push(at);
      else pinned.push(at);
      scales.set(at, speed);
    });

    let focalPoint = null;
    const configured = this.opts.focalPoint;
    if (typeof configured !== 'object') {
      // 0 means "derive from the pinned groups if there are any".
      const source = configured === 0 && pinned.length > 0 ? pinned : movable;
      focalPoint = weightedFocalNode(source, xs, ys, radii);
    } else {
      focalPoint = configured;
    }

    // initialize 2 means "auto": seed around the pinned groups when some exist,
    // otherwise skip seeding entirely (3).
    const mode = this.opts.initialize === 2 ? (pinned.length > 0 ? 1 : 3) : this.opts.initialize;

    if (mode !== 3) {
      let rotation;
      let startRadius = 0;

      if (mode === 1 && pinned.length > 0) {
        const seed = seedRingFromFixed(xs, ys, radii, focalPoint, minPadding, pinned);
        rotation = seed.rotation;
        startRadius = seed.radius;

        if (seed.mask) {
          this.attractionMask = seed.mask;
          // Movable groups are always eligible for attraction.
          movable.forEach(at => this.attractionMask.set(at, 1));
        }
      }

      new InterleavingCircles(2 * minPadding, rotation)
        .applyTo(focalPoint, xs, ys, radii, startRadius, movable);
    }

    // Jitter proportional to the largest group, from a fixed seed so a given
    // input always packs the same way.
    const [, largestRadius] = minMax(radii);
    const jitter = uniform(
      -0.01 * largestRadius, 0.01 * largestRadius, createSeededGenerator(JITTER_SEED)
    );
    this.solver = new PackingSolver(2 * minPadding, focalPoint, true, jitter);

    return this.opts.speed ?? 0.75;
  }

  /**
   * Applies each group's accumulated translation to its members, scaled by the
   * group's own speed so a slow group lags rather than jumping.
   */
  moveGroups(positions, groups) {
    const { groupState, xyrs } = this;

    for (let at = 0; at < groupState.length; at++) {
      const state = groupState[at];
      const dx = xyrs.get(0, at) - state.x;
      const dy = xyrs.get(1, at) - state.y;
      const scale = xyrs.get(3, at);

      const members = groups.iterateGroup(state.id);
      for (let step = members.next(); !step.done; step = members.next()) {
        const point = positions.get(step.value);
        point.x += dx * scale;
        point.y += dy * scale;
      }

      state.x += dx;
      state.y += dy;
    }
  }
}

export function createGroupPacking(opts) {
  return new GroupPacking(mergeAll({}, opts, GROUP_PACKING_DEFAULTS));
}

/** Namespace matching the bundle's `_l`. `removeOverlaps` is added below. */
export const diskPacking = {
  DefaultSchedule,
  createGroupPacking,
};

/* --------------------------------------------------- overlap removal */

/**
 * Removes node overlaps within each group, one group at a time.
 *
 * Unlike `GroupPacking`, this moves individual nodes. It pulls each node toward
 * its *original* position while pushing overlapping pairs apart, so the result
 * stays recognisable as the input rather than being re-laid out. Groups are
 * processed sequentially so a large graph can be spread over many frames — the
 * progress counter is sized as `maxIterations * groupCount`.
 *
 * Singleton groups are skipped: one node cannot overlap itself.
 *
 * Note this does not guarantee zero overlaps. It is a bounded relaxation
 * balancing attraction to the original positions against separation, so a
 * tightly packed group can finish still overlapping. Raise `iterations.max` or
 * `speed` if a stronger result is needed.
 *
 * **A degenerate group is abandoned entirely, not merely under-relaxed.**
 * `runSolver` returns 0 overlapping when `solver.build` fails, and the schedule
 * is fed a hard-coded convergence of 0 — so it flips to repulsion-only as soon
 * as `iterations.min` is met, and a build failure then satisfies
 * `overlapping === 0 && repulsionOnly` and finishes the group on the first run
 * with its overlaps untouched. The configurations that fail the build are the
 * ones the Delaunay step cannot triangulate: **three or more collinear points,
 * or coincident points.** Both are ordinary in practice — a row of nodes from a
 * grid or a linear arrangement is exactly collinear — so a badly overlapping
 * line of nodes is returned unchanged. A two-node group is fine, needing no
 * triangulation, so the common pair case still works.
 *
 * This is a distinct failure mode from the bounded-relaxation caveat above and
 * is not something the artifact comments on. Transcribed as-written and pinned
 * by `tests/core-disk-packing.mjs`; fixing it would mean detecting degeneracy
 * and falling back to a non-triangulating separation, which is new behaviour
 * rather than a repair.
 *
 * Refactored from the minified bundle:
 *   Kl -> OverlapRemoval   Jl -> removeOverlaps
 */
export class OverlapRemoval {
  constructor(opts) {
    this.opts = opts;
    this.initialized = false;
    this.groups = [];
  }

  progress() {
    return this.counter ? this.counter.progress() : 0;
  }

  run(properties) {
    const positions = properties[LayoutProperty.position2d];
    const groups = properties[LayoutProperty.group];

    if (!this.initialized) {
      this.initialized = true;
      this.initInternal(positions, groups);
      this.counter = new ProgressCounter(this.opts.iterations.max * this.groups.length);
    }

    let current = this.currGroup;
    if (!current) {
      if (this.groups.length === 0) {
        this.counter.increment(true);
        return;
      }
      current = this.currGroup = this.createGroup(properties, this.groups[0]);
    }

    const overlapping = this.runSolver(this.currGroup);
    // Convergence is passed as 0, so the schedule switches to repulsion-only as
    // soon as its minimum iteration count is met.
    const finished = current.schedule.update(0, overlapping);

    if (this.opts.liveUpdate || finished >= 1) {
      this.moveGroup(
        positions, groups.iterateGroup(this.groups[0]),
        current.xs, current.ys, current.dxs, current.dys
      );
    }

    if (finished >= 1) {
      this.currGroup = undefined;
      this.groups.shift();
    }

    this.counter.increment(this.initialized && this.groups.length === 0);
  }

  initInternal(positions, groups) {
    const nodeCount = positions.size;

    this.sizer = nodeSizer(nodeCount, this.opts.scale.attenuation, { min: 1, max: 4 });

    // Original positions are kept separately, so repeated runs always pull back
    // to where the nodes started rather than drifting.
    const origins = tensorOfShape([2, nodeCount], 'f64');
    this.xyOrigin = origins;
    for (let node = 0; node < nodeCount; node++) {
      const point = positions.get(node);
      origins.set(0, node, point.x);
      origins.set(1, node, point.y);
    }

    forEachIterator(groups.iterateGroups(), group => {
      if (groups.groupSize(group) > 1) this.groups.push(group);
    });
  }

  /**
   * Builds the working set for one group.
   *
   * Rows of the `[8, size]` tensor are origin x/y, current x/y, radius, speed,
   * and the circumcircle offset dx/dy. The offset is tracked because a node's
   * circle need not be centred on the node, and the solver works on circles.
   */
  createGroup(properties, group) {
    const groups = properties[LayoutProperty.group];
    const size = groups.groupSize(group);

    const radii = properties[LayoutProperty.radius];
    const circles =
      properties[LayoutProperty.circumcircle] ?? circumcircleFromRadiusProp(radii);
    const speeds = properties[LayoutProperty.speed] ?? ConstantPropertyMap.fromSize(size, 1);

    const working = tensorOfShape([8, size], 'f64');
    const [originXs, originYs, xs, ys, rs, ss, dxs, dys] = unstack(working);

    const padding = this.opts.padding;
    const minPadding = padding.min;
    const sizer = this.sizer;

    forEachIterator(groups.iterateGroup(group), (node, at) => {
      const circle = circles.get(node);
      const radius = radii.get(node);
      const sized = sizer(radius, circle.r);
      const speed = speeds.get(node);

      const extra = clamp(sized * padding.proportion - minPadding, 0, padding.max - minPadding);

      // Scale the circle's offset in step with how much the radius was scaled,
      // so an off-centre circle stays proportionally placed.
      const offsetScale = circle.r === radius ? 1 : (sized - radius) / (circle.r - radius);
      const dx = circle.x * offsetScale;
      const dy = circle.y * offsetScale;

      const x = this.xyOrigin.get(0, node) + dx;
      const y = this.xyOrigin.get(1, node) + dy;

      originXs.set(at, x);
      originYs.set(at, y);
      xs.set(at, x);
      ys.set(at, y);
      rs.set(at, sized + extra);
      ss.set(at, speed);
      dxs.set(at, dx);
      dys.set(at, dy);
    });

    // Focal point is the mean position, so the group contracts toward its own
    // centre rather than some external origin.
    const focalPoint = {
      x: standardDeviationAndMean(xs)[1],
      y: standardDeviationAndMean(ys)[1],
    };

    return {
      schedule: new DefaultSchedule(this.opts.iterations, this.opts.speed ?? 0.03),
      solver: new PackingSolver(2 * minPadding, focalPoint, false),
      originXs, originYs, xs, ys, rs, ss, dxs, dys,
    };
  }

  /**
   * One relaxation step: attract toward the origins, then separate overlaps.
   *
   * @returns {number} how many pairs still overlap; 0 if the build failed, which
   *   ends the group rather than looping on an unsolvable configuration
   */
  runSolver(groupState) {
    const { opts } = this;
    const { originXs, originYs, xs, ys, rs, ss, schedule, solver } = groupState;

    if (solver.build(xs, ys, rs, ss) !== null) return 0;

    const speed = schedule.packingSpeed();
    if (speed > SMALL_EPSILON) solver.packTowards(originXs, originYs, speed);

    return solver.solve(opts.cpIterations, 0.5);
  }

  /** Writes results back, undoing the circumcircle offset to recover centres. */
  moveGroup(positions, members, xs, ys, dxs, dys) {
    let at = 0;
    for (let step = members.next(); step.done === false; step = members.next(), at++) {
      const point = positions.get(step.value);
      point.x = xs.get(at) - dxs.get(at);
      point.y = ys.get(at) - dys.get(at);
    }
  }
}

export function removeOverlaps(opts) {
  return new OverlapRemoval(mergeAll({}, opts, COMBO_PACKING_DEFAULTS));
}

diskPacking.removeOverlaps = removeOverlaps;
