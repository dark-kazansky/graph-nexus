/**
 * The organic (force-directed) layout: attraction, integration and the iteration driver.
 *
 * Simulated annealing over a spring-and-charge model. Repulsion comes from `nbodyRepulsion.js`;
 * everything else is here. Each tick zeroes the accumulators, adds repulsion between all pairs and
 * attraction along every edge, then moves each node by its accumulated displacement — capped by a
 * *temperature* that decays to zero over the run, so early ticks reorganise freely and later ones only
 * settle.
 *
 * Refactored from the minified bundle:
 *   wm -> applyAttraction     Mm -> integrateNode      Im -> separatePair
 *   vm -> separateEdgeEnds    Em -> layoutParameters   Cm -> runIterations
 *   km -> runOrganicSync      Sm -> runOrganicAsync    Lm -> orientToFurthest
 */

import { forEachValue, toArray } from '../chart/coreUtils.js';
import { translateBox, unionBoxList } from '../geometry/geometry.js';
import { boundsOfNodes, nodeBox } from './nodeMetrics.js';
import { clampTightness, jitterPositions } from './layoutGeometry.js';
import { applyRepulsion } from '../layout/force/nbodyRepulsion.js';

/**
 * Guard against dividing by zero when a displacement or separation is nil.
 *
 * Load-bearing in `integrateNode`, where a node with no accumulated displacement would otherwise divide
 * by zero and move to `NaN`. **Dead in `applyAttraction`**, where the floored distance is immediately
 * tested against `MIN_ATTRACTION_DISTANCE` (0.02, two hundred times larger), so any distance small
 * enough for the floor to apply returns early and the floored value is never used. Verified by mutation:
 * removing the floor there changes no observable behaviour. Left in place — it is the artifact's, and it
 * documents the intent of the expression it guards.
 */
const EPSILON = 0.0001;

/**
 * Pairs closer than this are left alone by attraction.
 *
 * Not a performance guard: at this range the direction is numerically meaningless, and pulling on it
 * would amplify floating-point noise into a real displacement.
 */
const MIN_ATTRACTION_DISTANCE = 0.02;

/**
 * How much a node's connectivity lengthens its edges.
 *
 * The rest length adds `spacing * (1 + (lc1 + lc2) / 6)`, so an edge between two hubs is longer than
 * one between two leaves. Without it, a hub's many neighbours would all be pulled to the same short
 * radius and overlap each other.
 */
const CONNECTIVITY_DIVISOR = 6;

/** `separatePair` places the two nodes this much further apart than their rest length. */
const SEPARATION_FACTOR = 1.3;

/** Fewer than this many nodes and orientation normalisation is skipped as meaningless. */
const MIN_NODES_TO_ORIENT = 3;

/**
 * Pulls or pushes the two ends of an edge towards their rest length.
 *
 * The rest length is the two radii plus a connectivity-scaled gap, so nodes are separated by their
 * actual sizes rather than by a constant. A spring, not a rubber band: an edge shorter than its rest
 * length pushes its ends apart, which is what stops connected nodes piling up.
 *
 * Both ends always move, including fixed ones — pinning is enforced later by `integrateNode`, which
 * simply declines to apply the accumulated displacement. So a fixed node accumulates forces it never
 * acts on.
 *
 * @param {object} edge needs `id1`, `id2`
 * @param {Object<string, object>} vertices
 * @param {number} spacing the natural distance
 * @param {number} coefficient overall attraction strength
 */
export function applyAttraction(edge, vertices, spacing, coefficient) {
  const from = vertices[edge.id1];
  const to = vertices[edge.id2];

  const offsetX = from.x - to.x;
  const offsetY = from.y - to.y;

  const connectivity = (from.lc ? from.lc : 1) + (to.lc ? to.lc : 1);
  const restLength = from.r + to.r
    + spacing * (1 + connectivity / CONNECTIVITY_DIVISOR);

  const distance = Math.max(EPSILON, Math.sqrt(offsetX * offsetX + offsetY * offsetY));

  if (distance <= MIN_ATTRACTION_DISTANCE) return;

  // Proportional to the *relative* extension, so the force does not depend on absolute scale.
  const scale = coefficient * ((distance - restLength) / distance);

  const moveX = offsetX * scale;
  const moveY = offsetY * scale;

  from.dx -= moveX;
  from.dy -= moveY;
  to.dx += moveX;
  to.dy += moveY;
}

/**
 * Moves a node by its accumulated displacement, capped at `temperature`.
 *
 * The cap is applied to the *magnitude* while preserving direction — `d / |d| * min(|d|, t)` — rather
 * than clamping each axis, which would bend the movement towards the diagonals.
 *
 * This is the only place `fixed` is honoured during a tick.
 */
export function integrateNode(node, temperature) {
  if (node.fixed) return;

  const magnitude = Math.max(EPSILON, Math.sqrt(node.dx * node.dx + node.dy * node.dy));
  const capped = Math.min(magnitude, temperature);

  node.x += node.dx / magnitude * capped;
  node.y += node.dy / magnitude * capped;
}

/**
 * Places two nodes at opposite ends of a random diameter.
 *
 * Used for the two-node case, where the force model has nothing to work with: any separation is as
 * good as any other, so one is chosen outright instead of iterating. The angle is randomised so two
 * two-node graphs do not come out identically aligned.
 *
 * When one end is pinned the other is placed relative to it at *twice* the radius, because the pinned
 * node contributes no movement of its own and the pair must still end up a full rest length apart.
 *
 * @param {object} random needs `next()` in [0, 1)
 */
export function separatePair(first, second, spacing, random) {
  if (first.fixed && second.fixed) return;

  let angle = 2 * random.next() * Math.PI;

  const connectivity = (first.lc ? first.lc : 1) + (second.lc ? second.lc : 1);
  let radius = SEPARATION_FACTOR
    * (first.r + second.r + spacing * (1 + connectivity / CONNECTIVITY_DIVISOR)) / 2;

  let centreX;
  let centreY;

  if (first.fixed || second.fixed) {
    // Anchored on whichever is pinned.
    centreX = first.fixed ? first.x : second.x;
    centreY = first.fixed ? first.y : second.y;
    radius *= 2;
  } else {
    centreX = (first.x + second.x) / 2;
    centreY = (first.y + second.y) / 2;
  }

  if (!first.fixed) {
    first.x = centreX + radius * Math.cos(angle);
    first.y = centreY + radius * Math.sin(angle);
    // Diametrically opposite for the second.
    angle += Math.PI;
  }

  if (!second.fixed) {
    second.x = centreX + radius * Math.cos(angle);
    second.y = centreY + radius * Math.sin(angle);
  }
}

/** `separatePair` for the two ends of an edge. */
export function separateEdgeEnds(vertices, edge, spacing, random) {
  separatePair(vertices[edge.id1], vertices[edge.id2], spacing, random);
}

/**
 * Derives the run's parameters from the graph's size and the tightness dial.
 *
 * Two things scale with node count. **Iterations**, as `count ** 2.5` capped at 100 — superlinear
 * because a larger graph needs proportionally more passes to untangle, but capped so a huge graph does
 * not run forever. And **temperature**, the initial movement cap, taken as the larger of the graph's
 * own extent and `120 * sqrt(count)`: a wide starting layout needs a temperature able to cross it,
 * while a tightly clustered one still needs room to expand into.
 *
 * Tightness enters as `1 / 2 ** (0.4 * (tightness - 5))`, so the midpoint gives exactly 1 and each step
 * scales by about 24%. Repulsion is squared above 1 but not below, so loosening spreads a graph much
 * harder than tightening compresses it.
 *
 * `estTime` is only a cost estimate for progress reporting, not used by the simulation. Note it is
 * **NaN for an empty graph** — `0 * 0 * Math.log(0)` is `0 * -Infinity` — which is preserved because
 * nothing reads it. See GAPS.md §5.
 *
 * @param {?object} bounds box around the nodes, or null
 * @param {number} count node count
 * @param {{tightness: number}} options
 */
export function layoutParameters(bounds, count, options) {
  let nodeCount = 0;
  let temperature = 0;

  if (bounds) {
    nodeCount = count;
    const extent = Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1);
    const bySize = 120 * Math.sqrt(nodeCount);
    temperature = Math.max(extent, bySize) / 2;
  }

  let iterations = 0;
  if (nodeCount > 1) iterations = Math.min(nodeCount ** 2.5, 100);

  const estTime = iterations * nodeCount * Math.log(nodeCount);

  const looseness = 1 / 2 ** (0.4 * (clampTightness(options.tightness) - 5));

  return {
    // Squared when loosening, linear when tightening.
    repulsionFactor: 40 * (looseness > 1 ? looseness ** 2 : looseness),
    coeff: 1,
    naturalDistance: 20 * looseness,
    iterations,
    chunk: 20,
    temperature,
    estTime,
  };
}

/**
 * Runs up to `chunk` more iterations, advancing `state.i`.
 *
 * Designed to be called repeatedly so the work can be spread across ticks; `state` carries the
 * position in the run between calls.
 *
 * The one- and two-node cases short-circuit to completion rather than iterating, because the force
 * model is degenerate for them: a single node has nothing to react to, and a pair has no preferred
 * orientation. Note the count is recomputed each pass from the reset walk rather than cached, so a
 * graph that changes between chunks is handled.
 *
 * @param {{i: number, temperature: number}} state
 * @param {{vertices: object, edges: object[]}} graph
 * @param {object} params from `layoutParameters`
 * @param {object} random
 */
export function runIterations(state, graph, params, random) {
  const until = Math.min(state.i + params.chunk, params.iterations);

  let count;
  let temperature;

  const reset = (node) => {
    node.dx = 0;
    node.dy = 0;
    count++;
  };

  const integrate = node => integrateNode(node, temperature);

  while (state.i < until) {
    const vertices = graph.vertices;
    const edges = graph.edges;

    count = 0;
    forEachValue(vertices, reset);

    // A small deterministic nudge each pass, which breaks the symmetry of a perfectly regular
    // starting layout — otherwise opposing forces can cancel exactly and nothing moves.
    jitterPositions(vertices, random, 2);

    if (count === 1) {
      state.i = until;
      return;
    }

    if (count === 2) {
      if (edges[0]) {
        separateEdgeEnds(vertices, edges[0], params.naturalDistance, random);
      } else {
        const pair = Object.values(vertices);
        separatePair(pair[0], pair[1], params.naturalDistance, random);
      }
      state.i = until;
      return;
    }

    applyRepulsion(vertices, params.repulsionFactor);

    for (let at = 0; at < edges.length; at++) {
      applyAttraction(edges[at], vertices, params.naturalDistance, params.coeff);
    }

    // Linear annealing to zero over the whole run, not over this chunk.
    temperature = state.temperature * (1 - state.i / params.iterations);

    forEachValue(vertices, integrate);
    state.i++;
  }
}

/**
 * Runs a short organic layout to completion, blocking.
 *
 * Deliberately curtailed — 5 iterations in one chunk — and the temperature is raised to the power 0.72
 * rather than used directly. This is the "tidy up a bit" path, not a full layout: a lower temperature
 * on a very short run keeps nodes near where the user last saw them.
 */
export function runOrganicSync(graph, sizes, options, random, onComplete) {
  // PORT CORRECTION. This took a bare `boxFor` function and measured via
  // `unionBoxList(vertexBoxes(...))`. The **parameter** was genuinely wrong: the artifact reads
  // `Mg(t.vertices, e.box)`, so it is the *sizes object*, and the old signature failed with
  // `boxFor is not a function` when the dispatcher's `tweak` path was run.
  //
  // The **measurement** change was a provenance fix, not a behavioural one: `boundsOfNodes` unions
  // `nodeBoxAt` boxes at `DETAIL.EVERYTHING`, which is `2` — the same level `vertexBoxes` requests, with
  // the same translation and the same skipping of unmeasurable nodes. Mutation confirms the two are
  // indistinguishable. `boundsOfNodes` is used because it is what the artifact calls, not because the
  // other was wrong.
  const bounds = boundsOfNodes(graph.vertices, sizes.box);
  const params = layoutParameters(bounds, Object.keys(graph.vertices).length, options);

  // `chunk` is redundant given `iterations`: `runIterations` clamps its stopping point to
  // `min(state.i + chunk, iterations)`, so the 5 iterations bound the run whatever the chunk is. Verified
  // by mutation — removing this line changes nothing. Kept because it states the intent (one chunk, no
  // yielding) and because the artifact sets both.
  params.chunk = 5;
  params.iterations = 5;

  const state = { temperature: params.temperature ** 0.72, i: 0 };

  runIterations(state, graph, params, random);
  onComplete(graph.vertices, {});
}

/**
 * Boxes for every vertex that has one, positioned at the vertex.
 *
 * `boxFor` returns a box in the node's *own* coordinates, so it has to be translated onto the vertex's
 * current position before it can contribute to the layout's bounds. Detail level 2 — the full extent
 * including labels and glyphs — because the bounds set the initial temperature and must cover what the
 * user actually sees.
 *
 * A node the sizer cannot measure contributes nothing rather than a degenerate box.
 */
export function vertexBoxes(vertices, boxFor) {
  const boxes = [];
  forEachValue(vertices, (vertex) => {
    const box = boxFor(vertex.id, 2);
    if (box) boxes.push(translateBox(box, vertex.x, vertex.y));
  });
  return boxes;
}

/**
 * Runs the full organic layout across timer ticks, reporting progress.
 *
 * Yields via `setTimeout(0)` between chunks so the UI keeps painting. Progress is reported as a
 * fraction interpolated between `progressFrom` and `progressTo`, letting the caller reserve a slice of
 * an overall progress bar for this phase.
 *
 * CORRUPTION FIXED (GAPS.md §2f, line ~10352). The completion read `r(t, [])`, where `r` is the
 * progress *end value* — a number, used two lines later as `(r - i)` in the interpolation — and `t` is
 * the events bus. Both callee and arguments are wrong, as in the `arrange` site.
 *
 * Resolved from `runOrganicSync` immediately above, which is the undamaged synchronous sibling with the
 * same parameter roles and ends with exactly `onComplete(graph.vertices, {})`. That gives both the
 * callee (the trailing completion callback) and the argument shape directly, so this reconstruction is
 * better corroborated than the `arrange` one.
 */
export function runOrganicAsync(
  events, legacyEvents, graph, params, progressFrom, progressTo, random, onComplete,
) {
  const state = { i: 0, temperature: params.temperature };

  const step = () => {
    runIterations(state, graph, params, random);

    if (state.i >= params.iterations) {
      onComplete(graph.vertices, {});
      return;
    }

    const fraction = state.i / params.iterations;
    const progress = progressFrom + (progressTo - progressFrom) * fraction;

    legacyEvents.trigger('progress', 'layout', progress);
    events.fire('progress', { task: 'layout', progress });

    setTimeout(step, 0);
  };

  step();
}

/**
 * Rotates the layout so its most distant node lies along the positive x axis.
 *
 * Purely cosmetic, and it is about *stability* rather than aesthetics: the force model has no preferred
 * orientation, so two runs on the same graph can settle into the same shape at different angles.
 * Pinning the rotation to a property of the result — the direction of the furthest node from the
 * centroid — makes successive layouts comparable.
 *
 * Skipped when any node is fixed, since those positions are meaningful and must not be rotated away,
 * and for fewer than three nodes, where orientation carries no information.
 */
export function orientToFurthest(vertices) {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  let anyFixed = false;

  forEachValue(vertices, (vertex) => {
    sumX += vertex.x;
    sumY += vertex.y;
    count += 1;
    anyFixed = anyFixed || vertex.fixed;
  });

  if (count < MIN_NODES_TO_ORIENT || anyFixed) return;

  const centreX = sumX / count;
  const centreY = sumY / count;

  let furthest = 0;
  let angle = 0;

  forEachValue(vertices, (vertex) => {
    const dx = vertex.x - centreX;
    const dy = vertex.y - centreY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > furthest) {
      furthest = distance;
      angle = Math.atan2(dy, dx);
    }
  });

  // Negated: rotate *back* by that angle to bring the furthest node onto the axis.
  angle = -angle;

  const sin = Math.sin(angle);
  const cos = Math.cos(angle);

  forEachValue(vertices, (vertex) => {
    const dx = vertex.x - centreX;
    const dy = vertex.y - centreY;
    vertex.x = centreX + dx * cos - dy * sin;
    vertex.y = centreY + dx * sin + dy * cos;
  });
}
