/**
 * Link relaxation layout.
 *
 * A constraint solver rather than a force simulation. For each group it picks a
 * root, breadth-first walks outward assigning each edge a target length derived
 * from graph distance and node sizes, then repeatedly satisfies those length
 * constraints — longest first — while easing every node back toward its original
 * position by its own speed.
 *
 * Constraints are sorted by descending target length so the large-scale structure
 * settles before local detail, which converges far faster than solving them in
 * arbitrary order.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700 (`linkRelaxation: Qc`):
 *   Gc -> LinkRelaxation   Hc -> createLinkRelaxation   Fc -> defaults
 * Internal:
 *   Vc -> iterationsFor          Xc -> separationFor
 *   Wc -> pickGroupSeeds         Nc -> adaptiveSpeedsAndSeeds
 *   Uc -> findAnchors            jc -> spreadCoincident
 *   Kc -> applyConstraints
 */

import { LayoutProperty, ProgressCounter } from '../../layout-core/layoutCommon.js';
import { ArrayPropertyMap, ConstantPropertyMap } from '../../geometry/vertexArrays.js';
import { allocateVertexInts, bfs } from '../../graph-core/graphTraversal.js';
import { fastStress } from '../../geometry/enclosingCircle.js';
import { lerpTowards } from '../../geometry/delaunay.js';
import { SMALL_EPSILON } from '../../core/random.js';
import { fromArray, map as mapIterator } from '../../core/lazyIterators.js';
import { removeInPlace, fill } from '../../core/arrayOps.js';
import { tensorOfShape } from '../../geometry/tensor.js';
import { mergeAll } from '../../core/deepMerge.js';

export const LINK_RELAXATION_DEFAULTS = {
  iterations: 50,
  scaleRatio: { base: 1, attenuation: 0 },
  minGroupSize: 2,
  adaptive: false,
  adaptiveStressThreshold: 0.33,
};

/** Weight applied to constraints between anchors, versus ordinary tree edges. */
const ANCHOR_CONSTRAINT_WEIGHT = 0.17;

/** Speed floor for nodes an adaptive run considers already settled. */
const SETTLED_SPEED = 0.25;

/** Iteration count from the group's reach and total speed. */
function iterationsFor(totalSpeed, maxReach) {
  const estimate = Math.sqrt(13 * maxReach) + Math.log(1 + 0.25 * totalSpeed);
  return Math.max(10, Math.ceil(estimate));
}

/**
 * Extra separation between two nodes, on top of their radii.
 *
 * Grows with the square root of their degrees and with the product of their
 * neighbours' average degrees, so links between two hubs are given more room.
 */
function separationFor(degrees, avgNeighbourDegrees, scale) {
  return (a, b) => {
    const degreeTerm = Math.sqrt(degrees.get(a) + degrees.get(b));
    const hubTerm = Math.log(
      Math.max(1, (avgNeighbourDegrees.get(a) - 1) * (avgNeighbourDegrees.get(b) - 1))
    );
    return scale * Math.max(1, degreeTerm + hubTerm - 1);
  };
}

/**
 * One seed node per group, or -1 for groups below the size threshold.
 *
 * SUSPECTED CORRUPTION, preserved: the selection minimises
 * `((cx - x) * (cy - y)) ** 2` — the *product* of the offsets from the group
 * centroid, not the sum of their squares. As written it favours nodes lying on
 * the horizontal or vertical line through the centroid, where either factor is
 * near zero, rather than the node nearest the centroid.
 *
 * Every other seed-picking site in the bundle uses a real distance, so this looks
 * like two squared terms collapsed into one product, matching the substitution
 * pattern seen elsewhere. It is left as-is because it still returns a valid node
 * and changing it would alter layout output on a guess. See GAPS.md §2.
 * The intended expression was almost certainly:
 *   (cx - x) * (cx - x) + (cy - y) * (cy - y)
 */
function pickGroupSeeds(groupIterator, groups, positions, minGroupSize) {
  return mapIterator(groupIterator, group => {
    const size = groups.groupSize(group);
    if (size < minGroupSize) return -1;

    const weight = 1 / size;
    let centroidX = 0;
    let centroidY = 0;

    const members = groups.iterateGroup(group);
    for (let step = members.next(); step.done === false; step = members.next()) {
      const point = positions.get(step.value);
      centroidX += weight * point.x;
      centroidY += weight * point.y;
    }

    let bestScore = Infinity;
    let best = -1;

    const scan = groups.iterateGroup(group);
    for (let step = scan.next(); step.done === false; step = scan.next()) {
      const point = positions.get(step.value);
      const product = (centroidX - point.x) * (centroidY - point.y);
      const score = product * product;
      if (score < bestScore) {
        best = step.value;
        bestScore = score;
      }
    }

    return best;
  });
}

/**
 * For an adaptive run: per-node speeds and one seed per group.
 *
 * A node is free to move (speed 1) when it is new, or when its previous degree
 * was higher than now — meaning it lost connections and its old position is no
 * longer justified. Everything else is damped to `SETTLED_SPEED`. Endpoints of
 * new or degenerate edges are lifted to at least 0.5 so a new link can take
 * effect.
 */
function adaptiveSpeedsAndSeeds(
  graph, vAdaptive, eAdaptive, positions, degrees, previousDegrees,
  groups, speeds, minGroupSize
) {
  const nodeCount = graph.countVertices();
  const seedByGroup = {};
  const resolved = new Float32Array(nodeCount);
  fill(resolved, SETTLED_SPEED);

  for (let node = 0; node < nodeCount; node++) {
    const previous = vAdaptive.get(node);
    const isNew = previous === vAdaptive.emptyValue;
    const lostEdges = !isNew && previousDegrees.get(previous) > degrees.get(node);
    resolved[node] = isNew || lostEdges ? 1 : SETTLED_SPEED;
  }

  const edges = graph.iterateAdjacentPairs(false);
  for (let step = edges.next(); step.done === false; step = edges.next()) {
    const [from, to, edge] = step.value;
    const dx = positions.get(from).x - positions.get(to).x;
    const dy = positions.get(from).y - positions.get(to).y;
    const coincident = Math.sqrt(dx * dx + dy * dy) <= SMALL_EPSILON;

    if (eAdaptive.get(edge) === eAdaptive.emptyValue || coincident) {
      resolved[from] = Math.max(0.5, resolved[from]);
      resolved[to] = Math.max(0.5, resolved[to]);
    }
  }

  for (let node = 0; node < nodeCount; node++) {
    // A node can never exceed the speed the caller allowed.
    resolved[node] = Math.min(resolved[node], speeds.get(node));

    if (resolved[node] > SETTLED_SPEED && groups.groupSize(node) >= minGroupSize) {
      const group = groups.get(node);
      if (seedByGroup[group] === undefined) seedByGroup[group] = node;
    }
  }

  return {
    speeds: ArrayPropertyMap.wrapArray(resolved),
    groupSeeds: fromArray(Object.keys(seedByGroup), key => seedByGroup[key]),
  };
}

/**
 * Picks anchor nodes spanning the group: repeatedly breadth-first searches from
 * the anchors found so far and takes the slowest, shallowest node reached.
 *
 * @returns {{anchors: number[], maxReach: number}} `maxReach` is the deepest
 *   predecessor chain seen, which sizes the iteration count
 */
function findAnchors(seed, maxDegree, wanted, minReach, graph, degrees, speeds, predecessors) {
  const anchors = [];
  let maxReach = 0;

  for (let round = -1; round < wanted; round++) {
    const search = bfs(round < 0 ? seed : anchors.slice(), graph, predecessors);

    let candidate = seed;
    let slowest = speeds.get(seed);

    for (let step = search.next(); step.done === false; step = search.next()) {
      const node = step.value;
      const speed = speeds.get(node);
      if (degrees.get(node) <= maxDegree && speed <= slowest) {
        candidate = node;
        slowest = speed;
      }
    }

    // Depth of this candidate, by walking back to its root.
    let depth = 0;
    for (let at = candidate; predecessors[at] !== at; at = predecessors[at]) depth++;
    maxReach = Math.max(maxReach, depth);

    // Stop once the group is shallow enough that more anchors add nothing.
    if (depth < minReach && round >= 0) break;
    anchors.push(candidate);
  }

  return { anchors, maxReach };
}

/**
 * Nudges coincident constraint endpoints apart, fanning them around a circle.
 *
 * Without this, a constraint between two nodes at the same position has no
 * direction to act along and can never be satisfied.
 */
function spreadCoincident(positions, constraints) {
  const count = constraints.length;
  const angleStep = (2 * Math.PI) / (1 + count);

  for (let at = 0; at < count; at++) {
    const constraint = constraints[at];
    const b = positions.get(constraint.b);
    const a = positions.get(constraint.a);

    if (b.x - a.x <= SMALL_EPSILON && b.y - a.y <= SMALL_EPSILON) {
      const reach = constraint.len * constraint.w;
      b.x -= Math.sin(angleStep * at) * reach;
      b.y -= Math.cos(angleStep * at) * reach;
    }
  }
}

/**
 * One relaxation pass. Only the `b` endpoint moves, by the weighted fraction of
 * the length error — so a constraint pulls its subtree toward its parent rather
 * than splitting the correction.
 */
function applyConstraints(positions, constraints) {
  for (let at = 0; at < constraints.length; at++) {
    const constraint = constraints[at];
    const b = positions.get(constraint.b);
    const a = positions.get(constraint.a);

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance <= SMALL_EPSILON) continue;

    const correction = ((distance - constraint.len) / distance) * constraint.w;
    b.x -= dx * correction;
    b.y -= dy * correction;
  }
}

export class LinkRelaxation {
  constructor(graph, opts) {
    this.graph = graph;
    this.opts = opts;
  }

  progress() {
    return this.counter ? this.counter.progress() : 0;
  }

  initialize(properties, previousState) {
    if (this.opts.adaptive) this.adaptiveState = previousState;
  }

  state(properties) {
    return properties[LayoutProperty.degree];
  }

  run(properties) {
    const degrees = properties[LayoutProperty.degree];
    const positions = properties[LayoutProperty.position2d];
    const groups = properties[LayoutProperty.group];
    const radii = properties[LayoutProperty.radius];

    if (this.constraints === undefined) {
      const { opts, graph } = this;
      const nodeCount = graph.countVertices();
      const vAdaptive = properties[LayoutProperty.vAdaptive];
      const eAdaptive = properties[LayoutProperty.eAdaptive];
      const speeds =
        properties[LayoutProperty.speed] ?? ConstantPropertyMap.fromSize(nodeCount, 1);

      let groupSeeds;
      let resolvedSpeeds = speeds;

      if (this.adaptiveState && vAdaptive && eAdaptive) {
        ({ groupSeeds, speeds: resolvedSpeeds } = adaptiveSpeedsAndSeeds(
          graph, vAdaptive, eAdaptive, positions, degrees, this.adaptiveState,
          groups, speeds, opts.minGroupSize
        ));
      } else {
        groupSeeds = pickGroupSeeds(groups.iterateGroups(), groups, positions, opts.minGroupSize);
      }

      // Original positions and speeds, so each pass can ease nodes back.
      const origins = tensorOfShape([3, nodeCount], 'f32');
      this.xysOrigin = origins;
      for (let node = 0; node < nodeCount; node++) {
        const { x, y } = positions.get(node);
        origins.set(0, node, x);
        origins.set(1, node, y);
        origins.set(2, node, resolvedSpeeds.get(node));
      }

      this.constraints = this.initializeContraints(
        groupSeeds, properties, groups, resolvedSpeeds, degrees
      );
      this.constraints.forEach(group => spreadCoincident(positions, group.constraints));
    }

    // removeInPlace keeps groups whose predicate returns true, so a group drops
    // out when its iteration budget is spent.
    this.constraints.length -= removeInPlace(this.constraints, group => {
      // Pull degree-1 leaves in toward the root, so pendants do not fly out.
      const rootPosition = positions.get(group.root);
      const members = groups.iterateGroup(group.gid);
      for (let step = members.next(); step.done === false; step = members.next()) {
        const node = step.value;
        if (degrees.get(node) !== 1) continue;

        const point = positions.get(node);
        const radius = radii.get(node);
        const dx = point.x - rootPosition.x;
        const dy = point.y - rootPosition.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance > radius) lerpTowards(point, rootPosition, 1 + (2.5 * radius) / distance);
      }

      applyConstraints(positions, group.constraints);

      // Ease every node back toward its origin by its own speed.
      const origins = this.xysOrigin;
      const easing = groups.iterateGroup(group.gid);
      for (let step = easing.next(); step.done === false; step = easing.next()) {
        const node = step.value;
        lerpTowards(
          positions.get(node),
          { x: origins.get(0, node), y: origins.get(1, node) },
          origins.get(2, node)
        );
      }

      return --group.iterations > 0;
    });

    this.counter.increment(this.constraints.length === 0);
  }

  /**
   * Builds the constraint set for every seeded group.
   *
   * Two kinds of constraint are produced: long-range ones between anchors and the
   * nodes their searches reach, weighted lightly, and tree edges from a
   * breadth-first walk of the whole group, weighted by degree.
   */
  initializeContraints(groupSeeds, properties, groups, speeds, degrees) {
    const radii = properties[LayoutProperty.radius];
    const positions = properties[LayoutProperty.position2d];
    const avgNeighbourDegrees = properties[LayoutProperty.avgNeighbourDegree];

    const { graph, opts } = this;
    const nodeCount = graph.countVertices();

    const scaleFactor = 0.33 + 3 ** (-opts.scaleRatio.attenuation - 0.365);
    const sizeOf = node => radii.get(node) * scaleFactor;

    const groupPlans = [];
    const predecessors = allocateVertexInts(nodeCount);
    const lengthTo = new Float32Array(nodeCount);
    const depthOf = new Float32Array(nodeCount);
    const lengthTotal = new Float32Array(nodeCount);

    let maxIterations = 0;
    const adjacency = graph.adjacency();

    for (let seedStep = groupSeeds.next(); seedStep.done === false; seedStep = groupSeeds.next()) {
      const group = seedStep.value;
      if (group < 0) continue; // below the size threshold

      let totalSpeed = 0;
      let logRadiusSum = 0;

      const members = groups.iterateGroup(group);
      for (let step = members.next(); step.done === false; step = members.next()) {
        logRadiusSum += Math.log(sizeOf(step.value));
        totalSpeed += speeds.get(step.value);
      }

      const size = groups.groupSize(group);
      const avgRadius = Math.exp(logRadiusSum / size);

      const separation = separationFor(degrees, avgNeighbourDegrees, avgRadius);
      const base = opts.scaleRatio.base;
      const constraints = [];

      const { maxReach, anchors } = findAnchors(
        group, size - 2, Math.max(1, 2 * Math.log(totalSpeed + 1)), 2,
        graph, degrees, speeds, predecessors
      );

      // Long-range constraints: accumulate a target length along each path.
      for (let at = 0; at < anchors.length; at++) {
        const anchor = anchors[at];
        const search = bfs(anchor, graph, predecessors);
        lengthTo[anchor] = 0;
        depthOf[anchor] = 0;

        for (let step = search.next(); step.done === false; step = search.next()) {
          const node = step.value;
          const parent = predecessors[node];
          const depth = depthOf[parent] + 1;
          const touching = sizeOf(parent) + sizeOf(node);

          const straight = Math.hypot(
            positions.get(anchor).x - positions.get(node).x,
            positions.get(anchor).y - positions.get(node).y
          );

          // Two pinned nodes already further apart than they need to be keep
          // their current separation rather than being pulled together.
          const bothPinned = speeds.get(node) < 1 && speeds.get(anchor) < 1;
          const length = bothPinned && straight > touching
            ? straight
            : lengthTo[parent] + Math.sqrt(depth * base) * (touching + separation(parent, node));

          if (parent !== anchor && degrees.get(node) > 1) {
            constraints.push({ len: length, a: anchor, b: node, w: ANCHOR_CONSTRAINT_WEIGHT });
          }

          lengthTo[node] = length;
          lengthTotal[node] += length;
          depthOf[node] = depth;
        }
      }

      // Root the group at the node with the least accumulated path length, i.e.
      // the most central one.
      let root = group;
      const rooting = groups.iterateGroup(group);
      for (let step = rooting.next(); step.done === false; step = rooting.next()) {
        const node = step.value;
        if (degrees.get(node) > 1 && lengthTotal[node] < lengthTotal[root]) root = node;
      }

      // On a first adaptive pass, skip groups that are already well laid out.
      if (opts.adaptive && !this.adaptiveState) {
        if (fastStress(root, positions, graph, predecessors, lengthTo) < opts.adaptiveStressThreshold) {
          continue;
        }
      }

      // Longest first, so large-scale structure settles before local detail.
      constraints.sort((left, right) => right.len - left.len);

      // Tree constraints over the whole group, walking out from the root.
      {
        let node = root;
        const search = bfs(node, graph, predecessors);

        while (node >= 0) {
          const point = positions.get(node);
          const speed = speeds.get(node);
          const radius = sizeOf(node);
          const weight = 1 / Math.sqrt(degrees.get(node));
          const step = 1 / degrees.get(node);

          adjacency.reset(node);
          let accumulated = step;

          for (let n = adjacency.next(); n.done === false; n = adjacency.next(), accumulated += step) {
            const neighbour = n.value;
            if (predecessors[neighbour] >= 0) continue; // already reached

            const touching = radius + sizeOf(neighbour);
            const straight = Math.hypot(
              point.x - positions.get(neighbour).x, point.y - positions.get(neighbour).y
            );
            const bothPinned = speed < 1 && speeds.get(neighbour) < 1;
            const length = bothPinned && straight > touching
              ? straight
              : touching + Math.sqrt(accumulated) * separation(node, neighbour);

            constraints.push({
              len: length, a: node, b: neighbour,
              w: 0.5 * (weight + 1 / Math.sqrt(degrees.get(neighbour))),
            });
          }

          const next = search.next();
          node = next.done === false ? next.value : -1;
        }
      }

      // NOTE: in the artifact this reads `Vc(t, w)`, where `t` is a local
      // shadowing the parameter of the same name -- it is the accumulated group
      // speed, not the seed iterator.
      const iterations = iterationsFor(totalSpeed, maxReach);
      maxIterations = Math.max(iterations, maxIterations);
      groupPlans.push({ root, gid: group, iterations, constraints });
    }

    this.counter = new ProgressCounter(maxIterations);
    return groupPlans;
  }
}

export function createLinkRelaxation(graph, opts) {
  return new LinkRelaxation(graph, mergeAll({}, opts, LINK_RELAXATION_DEFAULTS));
}

/** Namespace matching the bundle's `Qc`. */
export const linkRelaxation = {
  __proto__: null,
  defaultOpts: LINK_RELAXATION_DEFAULTS,
  create: createLinkRelaxation,
};
