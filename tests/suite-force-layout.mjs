/**
 * Persisted suite for the force / organic layout family:
 *
 *   src/forceDirected.js         kernels, schedule, factory
 *   src/nbodyRepulsion.js        Barnes-Hut pointer tree + repulsion pass
 *   src/organic.js               five-phase composition
 *   src/organicOrchestrator.js   per-component driver + pre-layout reset
 *   src/linkRelaxation.js        constraint-solver layout (factory surface)
 *   src/distanceLevels.js        multi-source BFS levelling + strategy choice
 *   src/customLevels.js          levels from user data, fractional fill-in
 *
 * A physics layout is worthless to test by transcribing coordinates: the numbers mean nothing on their own
 * and any fixture is arbitrary. So the assertions here are *laws*:
 *
 *  - repulsion is equal-and-opposite, falls off with distance, and grows with charge;
 *  - a relaxation/attraction kernel is zero at equilibrium and signed on either side of it;
 *  - the schedule's ramps are monotone and its convergence counter is a counter, not a flag;
 *  - level assignment is monotone in graph distance and idempotent under repetition;
 *  - degenerate inputs (empty graph, single node, exactly coincident nodes) are pinned, including where
 *    the current behaviour is a defect.
 *
 * Collaborators are real, not doubled, except where a module reads through an interface it declares
 * (`model.distances`, `model.neighbours`) — those are supplied as the smallest object satisfying the
 * documented contract, since doubling them is the only way to isolate the levelling arithmetic.
 *
 * Run: node tests/suite-force-layout.mjs
 */
import assert from 'node:assert';

import {
  FORCE_DIRECTED_DEFAULTS, unbiasedMoment, biasedRepulsionKernel, attractionKernel,
  edgeReweightingKernel, createVertexState, createEdgeState, createClusterState,
  createSharedEdgeState, Schedule, GroupEngine, ForceDirected, createForceDirected, forceDirected,
} from '../src/forceDirected.js';
import {
  makeQuadNode, insertPoint, visitQuadtree, accumulateCharge, applyRepulsion,
} from '../src/nbodyRepulsion.js';
import {
  OrganicPhase, INITIALISATION_MODES, ORGANIC_DEFAULTS, OrganicLayout, createOrganic, organic,
} from '../src/organic.js';
import { collapseUnpinnedToCentre, runOrganicComponents } from '../src/organicOrchestrator.js';
import {
  LINK_RELAXATION_DEFAULTS, LinkRelaxation, createLinkRelaxation, linkRelaxation,
} from '../src/linkRelaxation.js';
import { assignLevelsByDistance, assignLevels } from '../src/distanceLevels.js';
import {
  buildLevelIndexMap, assignCustomLevels, assignLevelsFromProperty,
} from '../src/customLevels.js';
import { AdjacencyGraph } from '../src/adjacencyGraph.js';
import { LayoutProperty } from '../src/layoutCommon.js';
import { fromArray } from '../src/lazyIterators.js';

const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);

/**
 * An undirected `AdjacencyGraph` over `[source, target]` pairs. `build` wants one of the bundle's own
 * iterators (it reads `.size` up front to size its arrays), so the pairs go through `fromArray`.
 */
const graphOf = (pairs, vertexCount) => {
  const graph = new AdjacencyGraph('u', false, true);
  graph.build(fromArray(pairs), vertexCount);
  return graph;
};

/** A repulsion body with every field `applyRepulsion` reads. */
const body = (x, y, extra = {}) => ({ x, y, r: 25, lc: 1, dx: 0, dy: 0, ...extra });
/** id -> body. */
const bodies = list => {
  const out = {};
  list.forEach((fields, at) => { out[`n${at}`] = body(0, 0, { id: `n${at}`, ...fields }); });
  return out;
};

// ============================================================ nbodyRepulsion: the tree
{
  // A fresh node is an empty leaf holding its box. `nodes` is a dictionary keyed 0..3 rather than an array,
  // which is why `visitQuadtree` probes each quadrant instead of iterating.
  const node = makeQuadNode(0, 0, 10, 10);
  assert.strictEqual(node.leaf, true, 'a fresh node is a leaf');
  assert.strictEqual(node.point, null, 'and empty');
  assert.deepStrictEqual([node.x1, node.y1, node.x2, node.y2], [0, 0, 10, 10], 'box stored explicitly');
  assert.deepStrictEqual(node.nodes, {}, 'no children yet');
}
{
  // First insert just occupies the leaf: no subdivision, which is what keeps the tree shallow for sparse
  // regions.
  const root = makeQuadNode(0, 0, 10, 10);
  const point = body(1, 1);
  insertPoint(root, point);
  assert.strictEqual(root.point, point, 'the point is held directly');
  assert.strictEqual(root.leaf, true, 'and the node is still a leaf');
}
{
  // Two genuinely distinct points: the leaf splits and keeps NEITHER. Both descend, so a leaf never holds
  // two points -- that invariant is what `accumulateCharge` relies on when it adds `node.point` once.
  const root = makeQuadNode(0, 0, 10, 10);
  const nw = body(1, 1);
  const se = body(9, 9);
  insertPoint(root, nw);
  insertPoint(root, se);
  assert.strictEqual(root.point, null, 'the parent releases its point on splitting');
  assert.strictEqual(root.leaf, false);
  // Quadrant index is (south ? 2 : 0) + (east ? 1 : 0), so NW is 0 and SE is 3.
  assert.strictEqual(root.nodes[0].point, nw, 'north-west is quadrant 0');
  assert.strictEqual(root.nodes[3].point, se, 'south-east is quadrant 3');
  // The child boxes are the parent's halved, not recomputed from the points.
  assert.deepStrictEqual(
    [root.nodes[0].x1, root.nodes[0].y1, root.nodes[0].x2, root.nodes[0].y2], [0, 0, 5, 5],
    'child box is the halved parent box',
  );
  assert.deepStrictEqual(
    [root.nodes[3].x1, root.nodes[3].y1, root.nodes[3].x2, root.nodes[3].y2], [5, 5, 10, 10],
  );
  assert.strictEqual(root.nodes[1], undefined, 'unused quadrants are never allocated');
}
{
  // The mid-point boundary belongs to the EAST/SOUTH child, since the test is `>=`. Pinned because a `>`
  // would silently move every axis-aligned point to the other quadrant.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(5, 5));
  insertPoint(root, body(0, 0));
  assert.ok(root.nodes[3], 'the point exactly on the midpoint went south-east');
  assert.ok(root.nodes[0], 'and the origin north-west');
}
{
  // The coincident case, and the subtle one. Within COINCIDENT_TOLERANCE (0.01, Manhattan) only the NEW
  // point descends; the existing one stays. The node therefore holds a point AND children at once -- an
  // intentionally mixed node. Endless subdivision is the alternative.
  const root = makeQuadNode(0, 0, 10, 10);
  const first = body(5.001, 5.001);
  const second = body(5.002, 5.002);
  insertPoint(root, first);
  insertPoint(root, second);
  assert.strictEqual(root.point, first, 'the existing point stays put');
  assert.strictEqual(root.leaf, false, 'yet the node also has children');
  assert.ok(Object.keys(root.nodes).length === 1, 'exactly one child, holding the newcomer');
  // Exactly coincident points still terminate -- the tolerance test is the only thing preventing infinite
  // recursion here, so it is exercised with a zero separation too.
  const stacked = makeQuadNode(0, 0, 10, 10);
  const a = body(2, 2);
  const b = body(2, 2);
  insertPoint(stacked, a);
  insertPoint(stacked, b);
  assert.strictEqual(stacked.point, a, 'the first of two identical positions is retained');
  assert.strictEqual(stacked.leaf, false);
}
{
  // The tolerance is Manhattan, not Euclidean: |dx| + |dy| < 0.01. A pair 0.009 apart on BOTH axes has a
  // Euclidean distance of 0.0127 but a Manhattan distance of 0.018, so it splits properly.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(4.9955, 4.9955));
  insertPoint(root, body(5.0045, 5.0045));
  assert.strictEqual(root.point, null, 'Manhattan 0.018 exceeds the tolerance, so both descend');
}
{
  // `visitQuadtree`'s predicate return value is an INSTRUCTION, not a result: truthy means "handled, stop
  // descending". That is what lets the Barnes-Hut cutoff live in the visitor rather than in the walk.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(1, 1));
  insertPoint(root, body(9, 9));

  const visitedAll = [];
  visitQuadtree(node => { visitedAll.push(node); return false; }, root);
  assert.strictEqual(visitedAll.length, 3, 'root plus two leaves when nothing stops the walk');
  assert.strictEqual(visitedAll[0], root, 'pre-order: the parent is visited before its children');

  const visitedRoot = [];
  visitQuadtree(node => { visitedRoot.push(node); return true; }, root);
  assert.strictEqual(visitedRoot.length, 1, 'a truthy return prunes the whole subtree');

  // Children are walked in quadrant order 0..3, which makes the pass deterministic regardless of insertion
  // order -- the reason the layout is reproducible under a seeded RNG.
  const other = makeQuadNode(0, 0, 10, 10);
  insertPoint(other, body(9, 9));
  insertPoint(other, body(1, 1));
  const orderA = [];
  const orderB = [];
  visitQuadtree(n => { if (n.point) orderA.push(`${n.point.x},${n.point.y}`); return false; }, root);
  visitQuadtree(n => { if (n.point) orderB.push(`${n.point.x},${n.point.y}`); return false; }, other);
  assert.deepStrictEqual(orderA, orderB, 'walk order is independent of insertion order');
}
{
  // Charge accumulates bottom-up, and the centre of mass is the charge-weighted mean. With two identical
  // nodes it must land exactly at the midpoint -- a plain positional mean would agree here, so the weighting
  // is checked below with unequal radii instead.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(1, 1));
  insertPoint(root, body(9, 9));
  accumulateCharge(root);
  close(root.cx, 5, 'centre of mass, x');
  close(root.cy, 5, 'centre of mass, y');
  close(root.size, 50, 'size is the sum of radii', 1e-6);
  assert.ok(root.charge > 0, 'and the subtree carries charge');
  close(root.charge, root.nodes[0].charge + root.nodes[3].charge, 'charge is the sum of the children', 1e-9);
}
{
  // Charge grows SUPERLINEARLY with radius (exponent 1.35), which is what stops a big node being crowded by
  // small ones that individually out-vote it. Asserted as a ratio law, not a transcribed number.
  const one = makeQuadNode(0, 0, 10, 10);
  insertPoint(one, body(5, 5, { r: 25 }));
  accumulateCharge(one);
  const two = makeQuadNode(0, 0, 10, 10);
  insertPoint(two, body(5, 5, { r: 50 }));
  accumulateCharge(two);
  assert.ok(two.charge > 2 * one.charge, 'twice the radius repels MORE than twice as hard');
  close(two.charge / one.charge, 2 ** 1.35, 'and by exactly 2**CHARGE_EXPONENT', 1e-9);

  // Connectivity is the second factor: `1 + lc/3`, with an absent or zero `lc` counting as 1 so isolated
  // nodes are not left with minimal charge and allowed to clump.
  const hub = makeQuadNode(0, 0, 10, 10);
  insertPoint(hub, body(5, 5, { lc: 6 }));
  accumulateCharge(hub);
  close(hub.charge / one.charge, 3 / (1 + 1 / 3), 'lc 6 gives (1+2)/(1+1/3) times the charge', 1e-9);
  for (const absent of [0, undefined, null]) {
    const node = makeQuadNode(0, 0, 10, 10);
    insertPoint(node, body(5, 5, { lc: absent }));
    accumulateCharge(node);
    close(node.charge, one.charge, `lc ${String(absent)} counts as 1`, 1e-12);
  }
}
{
  // A charge-weighted centre of mass is pulled toward the heavier node. With a plain positional mean the
  // centre would be at 5.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(1, 5, { r: 25 }));
  insertPoint(root, body(9, 5, { r: 100 }));
  accumulateCharge(root);
  assert.ok(root.cx > 5, 'the centre of mass leans toward the larger node');
  assert.ok(root.cx < 9, 'but does not reach it');
}
{
  // A mixed node keeps `pointCharge` SEPARATE from `charge`, because when the subtree is too close to
  // collapse its own point still has to act individually.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(5.001, 5.001));
  insertPoint(root, body(5.002, 5.002));
  accumulateCharge(root);
  assert.ok(root.pointCharge > 0, 'the retained point has its own recorded charge');
  assert.ok(root.charge > root.pointCharge, 'while `charge` also covers the descended child');
  close(root.charge, root.pointCharge + root.nodes[3].charge, 'own point PLUS children, not either/or', 1e-9);
}
{
  // An empty node gets a centre of mass at the origin rather than NaN. Cheap, and it means the opening test
  // never sees a NaN distance.
  const empty = makeQuadNode(0, 0, 10, 10);
  accumulateCharge(empty);
  assert.strictEqual(empty.charge, 0);
  assert.strictEqual(empty.size, 0);
  assert.strictEqual(empty.cx, 0, 'no NaN from dividing by zero charge');
  assert.strictEqual(empty.cy, 0);
}

// ============================================================ nbodyRepulsion: applyRepulsion
{
  // Newton's third law. Two bodies push each other apart with equal and opposite displacement, so the pass
  // never translates the graph as a whole.
  const nodes = bodies([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  applyRepulsion(nodes, 1);
  assert.ok(nodes.n0.dx < 0, 'n0 is pushed away from n1 (-x)');
  assert.ok(nodes.n1.dx > 0, 'and n1 the other way');
  close(nodes.n0.dx + nodes.n1.dx, 0, 'net x displacement is zero', 1e-12);
  close(nodes.n0.dy + nodes.n1.dy, 0, 'net y displacement is zero', 1e-12);
}
{
  // Falls off with distance, monotonically, at the inverse-square rate. The `invDistance ** 3` in the source
  // looks like an inverse cube; two of those powers normalise the component offsets into a direction, so the
  // magnitude law is inverse-square, and that is what is asserted.
  const magnitudeAt = separation => {
    const nodes = bodies([{ x: 0, y: 0 }, { x: separation, y: 0 }]);
    applyRepulsion(nodes, 1);
    return Math.abs(nodes.n0.dx);
  };
  const separations = [50, 100, 200, 400, 800];
  const magnitudes = separations.map(magnitudeAt);
  for (let at = 1; at < magnitudes.length; at++) {
    assert.ok(magnitudes[at] < magnitudes[at - 1],
      `repulsion falls off: ${separations[at]} weaker than ${separations[at - 1]}`);
  }
  // Doubling the separation quarters the force.
  for (let at = 1; at < magnitudes.length; at++) {
    close(magnitudes[at - 1] / magnitudes[at], 4, 'inverse-square in the magnitude', 1e-6);
  }
}
{
  // Symmetric under reflection and rotation: the force depends on the offset, not on absolute position or
  // orientation. A per-axis bug would show here as an asymmetry between the two arrangements.
  const alongX = bodies([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  const alongY = bodies([{ x: 0, y: 0 }, { x: 0, y: 100 }]);
  applyRepulsion(alongX, 1);
  applyRepulsion(alongY, 1);
  close(Math.abs(alongX.n0.dx), Math.abs(alongY.n0.dy), 'the axes behave identically', 1e-12);
  close(alongX.n0.dy, 0, 'and no cross-axis leakage');
  close(alongY.n0.dx, 0);

  const shifted = bodies([{ x: 1000, y: -500 }, { x: 1100, y: -500 }]);
  applyRepulsion(shifted, 1);
  close(shifted.n0.dx, alongX.n0.dx, 'translation-invariant', 1e-9);
}
{
  // `strength` scales the whole pass linearly, which is what the schedule ramps.
  const at = strength => {
    const nodes = bodies([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
    applyRepulsion(nodes, strength);
    return nodes.n0.dx;
  };
  const unit = at(1);
  close(at(2), 2 * unit, 'doubling strength doubles the displacement', 1e-9);
  close(at(0), 0, 'zero strength disables repulsion');
  assert.ok(at(-1) > 0, 'and a negative strength attracts, which nothing should ever ask for');
}
{
  // Bigger and better-connected bodies repel harder, since both factors enter `chargeOf` for BOTH ends of
  // every interaction.
  const plain = bodies([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  const large = bodies([{ x: 0, y: 0 }, { x: 100, y: 0, r: 100 }]);
  const hub = bodies([{ x: 0, y: 0 }, { x: 100, y: 0, lc: 20 }]);
  applyRepulsion(plain, 1);
  applyRepulsion(large, 1);
  applyRepulsion(hub, 1);
  assert.ok(Math.abs(large.n0.dx) > Math.abs(plain.n0.dx), 'a larger neighbour pushes harder');
  assert.ok(Math.abs(hub.n0.dx) > Math.abs(plain.n0.dx), 'so does a better-connected one');
}
{
  // DEFECT PINNED (GAPS.md §5). Exactly coincident nodes receive ZERO displacement. The force is applied as
  // `offset * scale`, and both offset components are 0, so there is no direction to push along -- the
  // MAX_INVERSE_DISTANCE clamp bounds the magnitude but cannot invent a direction. Genuinely stacked nodes
  // therefore never separate through repulsion alone; the layout relies on jitter for that.
  const stacked = bodies([{ x: 7, y: 7 }, { x: 7, y: 7 }]);
  applyRepulsion(stacked, 1);
  assert.strictEqual(stacked.n0.dx, 0, 'coincident nodes are not separated');
  assert.strictEqual(stacked.n0.dy, 0);
  assert.strictEqual(stacked.n1.dx, 0);
  assert.strictEqual(stacked.n1.dy, 0);
  assert.ok(!Number.isNaN(stacked.n0.dx), 'but no NaN either -- MIN_DISTANCE keeps the arithmetic finite');

  // Near-coincidence IS rescued, and hard. This is the asymmetry the clamp creates.
  const near = bodies([{ x: 7, y: 7 }, { x: 7.0001, y: 7 }]);
  applyRepulsion(near, 1);
  assert.ok(Math.abs(near.n0.dx) > 0, 'a hair apart, and they fly apart');
}
{
  // Degenerate graphs must not throw. `boxAroundPoints` on no points yields the uniform box, and a lone body
  // is skipped because the only tree node holds it (`node.point !== body` is false).
  const empty = {};
  applyRepulsion(empty, 1);
  assert.deepStrictEqual(empty, {}, 'an empty graph is a no-op');

  const single = bodies([{ x: 3, y: 4 }]);
  applyRepulsion(single, 1);
  assert.strictEqual(single.n0.dx, 0, 'a single node has nothing to react to');
  assert.strictEqual(single.n0.dy, 0);
  assert.deepStrictEqual([single.n0.x, single.n0.y], [3, 4], 'and positions are never touched here');
}
{
  // Displacement ACCUMULATES rather than being assigned -- the caller zeroes it each tick. Two consecutive
  // passes therefore double it.
  const nodes = bodies([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  applyRepulsion(nodes, 1);
  const first = nodes.n0.dx;
  applyRepulsion(nodes, 1);
  close(nodes.n0.dx, 2 * first, 'a second pass adds to the first', 1e-12);
}
{
  // Determinism: identical input, identical output, with no RNG involved anywhere in this pass. That is what
  // makes the layout reproducible once its seeding is seeded.
  const run = () => {
    const nodes = bodies([
      { x: 0, y: 0 }, { x: 100, y: 20 }, { x: -40, y: 90 }, { x: 300, y: -150 }, { x: 12, y: 12 },
    ]);
    applyRepulsion(nodes, 1.5);
    return Object.values(nodes).map(n => [n.dx, n.dy]);
  };
  assert.deepStrictEqual(run(), run(), 'the repulsion pass is deterministic');
}
{
  // A far cluster is collapsed to one body by the opening test, so its internal arrangement is invisible from
  // a distance: the probe is pushed away along the line to the cluster's centre of mass, with almost nothing
  // across it.
  const spread = bodies([
    { x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 10 }, { x: 2010, y: 0 }, { x: 2010, y: 10 },
  ]);
  applyRepulsion(spread, 1);
  assert.ok(spread.n0.dx < 0, 'the distant cluster pushes the probe away');
  assert.ok(Math.abs(spread.n0.dy) < 0.01 * Math.abs(spread.n0.dx),
    'and almost purely along x, since the cluster is collapsed to a point nearly on the axis');
}
{
  // The far-field cutoff is a HARD zero, not a taper. `MIN_INVERSE_DISTANCE` is 1/6309.57..., so any pair
  // separated by more than about 6310 units exerts no force at all -- the interaction is dropped before the
  // scale is even computed. Worth pinning: it means a graph whose components have drifted that far apart
  // stops repelling entirely and can only be brought together by packing.
  const cutoff = 1 / 0.00015848931924611142;
  const inside = bodies([{ x: 0, y: 0 }, { x: 0.99 * cutoff, y: 0 }]);
  applyRepulsion(inside, 1);
  assert.ok(Math.abs(inside.n0.dx) > 0, `just inside ${cutoff.toFixed(0)} units still acts`);

  const outside = bodies([{ x: 0, y: 0 }, { x: 1.01 * cutoff, y: 0 }]);
  applyRepulsion(outside, 1);
  assert.strictEqual(outside.n0.dx, 0, 'and just outside it is dropped outright');
  assert.strictEqual(outside.n1.dx, 0);
}

// ============================================================ forceDirected: kernels
{
  // Bias-corrected moment decay. `beta - beta**(1+i)` starts at 0 and rises toward `beta`, so the
  // zero-initialised Adam accumulators do not dominate the first iterations.
  close(unbiasedMoment(0.9, 0), 0, 'at iteration 0 the moment is fully discounted');
  const ramp = [0, 1, 2, 5, 10, 50].map(i => unbiasedMoment(0.9, i));
  for (let at = 1; at < ramp.length; at++) {
    assert.ok(ramp[at] > ramp[at - 1], 'the correction ramps monotonically');
    assert.ok(ramp[at] < 0.9, 'and never reaches beta');
  }
  close(unbiasedMoment(0.9, 500), 0.9, 'converging to beta in the limit', 1e-9);
  // `floor` keeps a RESIDUAL bias, which the adaptive mode uses to stay responsive instead of settling.
  close(unbiasedMoment(0.9, 0, 0.66), 0.66 * 0.9, 'a floor of 0.66 leaves 66% of beta at iteration 0', 1e-12);
  assert.ok(unbiasedMoment(0.9, 3, 0.66) > unbiasedMoment(0.9, 3, 0),
    'a floor raises the correction at every iteration');
  close(unbiasedMoment(0.9, 0, 1), 0.9, 'a floor of 1 disables the correction entirely', 1e-12);
}
{
  // `biasedRepulsionKernel` writes into `out` by SUBTRACTING the offset, i.e. it pushes `out` away from the
  // other body. Equal and opposite is a property of the caller running it both ways, so here the direction and
  // the accumulation are what matter.
  const out = { x: 0, y: 0 };
  biasedRepulsionKernel(0, 0, 0, 1, 100, 0, 1, out);
  assert.ok(out.x < 0, 'the subject is pushed away from a body to its +x');
  close(out.y, 0, 'and not sideways');

  const before = out.x;
  biasedRepulsionKernel(0, 0, 0, 1, 100, 0, 1, out);
  close(out.x, 2 * before, 'it accumulates rather than assigns', 1e-15);

  // Antisymmetry: swapping the roles reverses the sign, with the same magnitude.
  const mirrored = { x: 0, y: 0 };
  biasedRepulsionKernel(0, 100, 0, 1, 0, 0, 1, mirrored);
  close(mirrored.x, -before, 'the other body feels an equal and opposite push', 1e-15);
}
{
  // Inverse-square with zero bias: `mass * otherMass / distanceSquared` on the magnitude AFTER the direction
  // is normalised... except it is not normalised. The kernel multiplies the raw offset by `1/d^2`, so the
  // magnitude actually falls off as 1/d, not 1/d^2. Pinned as an observation about the kernel's shape, since
  // it differs from `nbodyRepulsion.applyRepulsion` which does divide by the extra power.
  const magnitudeAt = separation => {
    const out = { x: 0, y: 0 };
    biasedRepulsionKernel(0, 0, 0, 1, separation, 0, 1, out);
    return Math.abs(out.x);
  };
  close(magnitudeAt(100) / magnitudeAt(200), 2, 'magnitude falls off as 1/d, not 1/d**2', 1e-9);
  const decreasing = [10, 50, 100, 500, 1000].map(magnitudeAt);
  for (let at = 1; at < decreasing.length; at++) {
    assert.ok(decreasing[at] < decreasing[at - 1], 'but it is still monotonically decreasing');
  }
  // Mass enters as a product, symmetrically.
  const out = { x: 0, y: 0 };
  biasedRepulsionKernel(0, 0, 0, 3, 100, 0, 5, out);
  const reference = { x: 0, y: 0 };
  biasedRepulsionKernel(0, 0, 0, 5, 100, 0, 3, reference);
  close(out.x, reference.x, 'mass is symmetric between the two bodies', 1e-15);
  close(Math.abs(out.x), 15 * magnitudeAt(100), 'and enters as the product', 1e-12);
}
{
  // The bias term SOFTENS close range. `d = distanceSquared * bias` is added as `d*d`, growing quartically, so
  // very close pairs are pushed apart firmly without the force diverging.
  const withBias = bias => {
    const out = { x: 0, y: 0 };
    biasedRepulsionKernel(bias, 0, 0, 1, 5, 0, 1, out);
    return Math.abs(out.x);
  };
  assert.ok(withBias(0.01) < withBias(0), 'bias reduces the close-range force');
  assert.ok(withBias(1) < withBias(0.01), 'and more bias reduces it further');

  // At exactly coincident positions MACHINE_EPSILON keeps the result finite, but the offset is zero so there
  // is still no direction -- the same degeneracy as the Barnes-Hut pass. Pinned.
  const stacked = { x: 0, y: 0 };
  biasedRepulsionKernel(0.0065, 7, 7, 1, 7, 7, 1, stacked);
  assert.strictEqual(stacked.x, 0, 'coincident bodies produce no displacement');
  assert.strictEqual(stacked.y, 0);
  assert.ok(!Number.isNaN(stacked.x), 'and no NaN: MACHINE_EPSILON floors the denominator');

  // Far bias-free behaviour is unchanged by a small bias, so the softening is genuinely local.
  close(withBias(0), Math.abs((() => {
    const out = { x: 0, y: 0 };
    biasedRepulsionKernel(0, 0, 0, 1, 5, 0, 1, out);
    return out.x;
  })()), 'zero bias is the plain inverse law', 1e-15);
}
{
  // `attractionKernel` returns a FRACTION of the current separation, not an absolute force. Zero at the target
  // length is the equilibrium the layout settles toward, and the sign either side of it is what distinguishes
  // a spring from a rubber band.
  close(attractionKernel(100, 1, 100), 0, 'no force at exactly the target length', 1e-9);
  assert.ok(attractionKernel(200, 1, 100) > 0, 'stretched: positive, so the endpoints are pulled together');
  assert.ok(attractionKernel(50, 1, 100) < 0, 'compressed: negative, so they are pushed apart');

  // Extension is SQUARED and scaled by edge mass; compression stays linear. So a stretched edge pulls far
  // harder than a compressed one pushes -- the asymmetry that keeps long edges from persisting.
  const stretched = attractionKernel(200, 1, 100);
  close(stretched, 0.5 * 0.5, 'extension is the linear fraction, squared', 1e-12);
  const compressed = attractionKernel(50, 1, 100);
  close(compressed, -1, 'compression is linear: (50-100)/50', 1e-12);
  assert.ok(attractionKernel(200, 4, 100) > attractionKernel(200, 1, 100),
    'edge mass amplifies extension');
  assert.strictEqual(attractionKernel(50, 4, 100), attractionKernel(50, 1, 100),
    'but has no effect at all under compression');

  // Monotone in distance across the stretched range, so there is no fold-back where pulling harder helps less.
  const pulls = [110, 150, 200, 400, 1000].map(d => attractionKernel(d, 1, 100));
  for (let at = 1; at < pulls.length; at++) {
    assert.ok(pulls[at] > pulls[at - 1], 'the pull grows with extension');
    assert.ok(pulls[at] < 1, 'and is bounded by 1, being a fraction of the separation');
  }
  // A zero separation must not divide by zero.
  assert.ok(Number.isFinite(attractionKernel(0, 1, 100)), 'MACHINE_EPSILON floors the denominator');
}
{
  // `edgeReweightingKernel` relieves persistent tension. Mass is floored at 1, so reweighting can only ever
  // STRENGTHEN an edge relative to the default -- it never lets an edge go slack.
  const relaxed = edgeReweightingKernel(50, 50, 100, 0, 1, 0.06, 1);
  assert.ok(relaxed.m >= 1, 'a comfortably short edge keeps mass 1');
  const overlong = edgeReweightingKernel(500, 500, 100, 0, 1, 0.06, 1);
  assert.ok(overlong.m > 1, 'an over-long edge gains mass');
  assert.ok(overlong.m > relaxed.m, 'and more than a short one');

  // The velocity term: an edge that is long AND still growing gains mass fastest. `previous` is the separation
  // one step back, so `previous - distance` is negative while the edge is stretching.
  const growing = edgeReweightingKernel(500, 400, 100, 0, 1, 0.06, 1);
  const steady = edgeReweightingKernel(500, 500, 100, 0, 1, 0.06, 1);
  const shrinking = edgeReweightingKernel(500, 600, 100, 0, 1, 0.06, 1);
  assert.ok(growing.m > steady.m, 'a stretching edge gains mass faster than a static one');
  assert.ok(shrinking.m < steady.m || shrinking.m === 1,
    'and a contracting one is not reinforced further');

  // The integral RESETS on a sign flip, so an accumulated correction does not fight a reversal. This is the
  // load-bearing bit of the controller: without it the mass would overshoot every time the edge turned round.
  const flipped = edgeReweightingKernel(50, 50, 100, 25, 1, 0.06, 1);
  assert.ok(flipped.int < 25, 'a positive integral is discarded when the error turns negative');
  const continued = edgeReweightingKernel(500, 500, 100, 25, 1, 0.06, 1);
  assert.ok(continued.int > 25, 'while a same-sign error accumulates on top of it');

  // Scale is a linear gain on the error, which the schedule uses to ease reweighting in on adaptive runs.
  const gentle = edgeReweightingKernel(500, 500, 100, 0, 1, 0.06, 0.1);
  assert.ok(gentle.m < overlong.m, 'a smaller scale reweights less aggressively');
  close(gentle.int, 0.1 * overlong.int, 'the integral is linear in the scale', 1e-12);

  // Deterministic and stateless: the integral is threaded through the return value, not held in the module.
  assert.deepStrictEqual(
    edgeReweightingKernel(300, 250, 100, 4, 2, 0.06, 1),
    edgeReweightingKernel(300, 250, 100, 4, 2, 0.06, 1),
    'the kernel is pure',
  );
}

// ============================================================ forceDirected: state blocks
{
  // Positions are f64 while the optimiser's accumulators are f32: the split exists so coordinates keep double
  // precision without paying for it twelve times over per node.
  const state = createVertexState(4);
  assert.strictEqual(state.position.xs.size, 4);
  assert.strictEqual(state.displacement.dxs.size, 4);
  // Mass, speed and radius are seeded to 1 rather than 0, so a group that is never initialised still divides
  // safely in `applyDisplacement` (node mass is Adam's epsilon there -- a zero would be a division by zero).
  for (let at = 0; at < 4; at++) {
    assert.strictEqual(state.mass.get(at), 1, 'mass starts at 1');
    assert.strictEqual(state.speed.get(at), 1, 'speed at 1');
    assert.strictEqual(state.radius.get(at), 1, 'radius at 1');
    assert.strictEqual(state.position.xs.get(at), 0, 'positions start at the origin');
    assert.strictEqual(state.moment.mxs.get(at), 0, 'and the moments at zero');
    assert.strictEqual(state.nesterov.nxs.get(at), 0, 'as does the look-ahead');
  }
  // Zero-length is legal: a group with no vertices must not throw during allocation.
  const none = createVertexState(0);
  assert.strictEqual(none.position.xs.size, 0);
}
{
  // Edge state is seeded to 1 across the board -- note the `1` fill argument -- because `mass > 1` is the
  // predicate that decides whether an edge is being reweighted at all. A zero fill would make every edge look
  // reweighted from the first iteration.
  const state = createEdgeState(3);
  for (let at = 0; at < 3; at++) {
    assert.strictEqual(state.mass.get(at), 1, 'edge mass starts at exactly 1');
    assert.strictEqual(state.targetLength.get(at), 1);
    assert.strictEqual(state.maxTargetLength.get(at), 1);
    assert.strictEqual(state.massIntegral.get(at), 0, 'but the integral starts empty');
  }
  const shared = createSharedEdgeState(2);
  assert.strictEqual(shared.mass.get(0), 1, 'the shared block agrees, so an adaptive carry-over is neutral');
  assert.strictEqual(shared.maxTargetLength.get(1), 1);
  assert.strictEqual(shared.targetLength, undefined,
    'and it carries only what an adaptive run needs, not the per-group target lengths');

  const clusters = createClusterState(2);
  assert.strictEqual(clusters.cluster.get(0), 0, 'cluster ids start at 0');
  assert.strictEqual(clusters.cluster.size, 2);
}

// ============================================================ forceDirected: Schedule
const scheduleOf = (overrides = {}) => new Schedule(
  overrides.moments ?? { beta1: 0.9, beta2: 0.95 },
  overrides.iter ?? { min: 10, max: 150, ideal: 100 },
  overrides.maxRepulsionBias ?? 0.0065,
  overrides.targetSpeed ?? 2,
  overrides.adaptive ?? false,
);
{
  // Repulsion RAMPS IN over the first part of a normal run: `1 - exp(-6 * progress^2)`. Starting at full
  // strength would blow a randomly scattered graph apart before the edges could organise it.
  const schedule = scheduleOf();
  close(schedule.repulsion(), 0, 'no repulsion at all on the first iteration', 1e-12);
  const ramp = [0.1, 0.25, 0.5, 0.75, 1].map(progress => {
    schedule.progress = progress;
    return schedule.repulsion();
  });
  for (let at = 1; at < ramp.length; at++) {
    assert.ok(ramp[at] > ramp[at - 1], 'the ramp is monotone in progress');
    assert.ok(ramp[at] <= 0.0065 + 1e-12, 'and bounded by maxRepulsionBias');
  }
  close(ramp[ramp.length - 1], 0.0065, 'reaching it at full progress', 1e-4);

  // Adaptive runs skip the ramp: they start from an existing arrangement, not from noise, so there is nothing
  // to protect.
  const adaptive = scheduleOf({ adaptive: true });
  close(adaptive.repulsion(), 0.0065, 'an adaptive run is at full repulsion from iteration 0', 1e-15);
}
{
  // Theta TIGHTENS as the run proceeds -- coarse early when only the broad shape matters, accurate later. It
  // is driven by iterations REMAINING, so the assertion is on the direction of travel.
  const schedule = scheduleOf();
  const thetas = [];
  for (const iteration of [0, 25, 50, 75, 99]) {
    schedule.iteration = iteration;
    thetas.push(schedule.theta());
  }
  for (let at = 1; at < thetas.length; at++) {
    assert.ok(thetas[at] <= thetas[at - 1], 'the opening angle never widens as the run proceeds');
  }
  assert.ok(thetas[thetas.length - 1] < thetas[0], 'and is strictly tighter by the end');
  for (const theta of thetas) assert.ok(theta > 0, 'always a usable angle');
}
{
  // Convergence is a COUNTER, not a flag: a few quiet iterations in a row are needed to stop, and a busy one
  // walks it back. A flag would let a single lucky iteration end the run.
  const schedule = scheduleOf();
  schedule.iteration = 1;
  schedule.report(true);
  schedule.report(true);
  assert.strictEqual(schedule.convergence, 2, 'settled iterations accumulate');
  schedule.report(false);
  assert.strictEqual(schedule.convergence, 1, 'and a busy one walks it back');
  schedule.report(false);
  schedule.report(false);
  assert.strictEqual(schedule.convergence, 0, 'but it never goes negative');

  // Before the first iteration a report is IGNORED, so the zero-initialised state cannot be mistaken for
  // convergence.
  const fresh = scheduleOf();
  assert.strictEqual(fresh.iteration, 0);
  fresh.report(true);
  assert.strictEqual(fresh.convergence, 0, 'iteration 0 reports are discarded');
}
{
  // `update` returns true only when the run is over: either the minimum was reached AND five settled
  // iterations accumulated, or the hard maximum was hit. Both branches are exercised, since either alone
  // would let a run either never stop or stop instantly.
  const early = scheduleOf();
  early.iteration = 20;
  early.convergence = 5;
  assert.strictEqual(early.update(), true, 'past min with 5 settled iterations: finished');

  const notYet = scheduleOf();
  notYet.iteration = 5;
  notYet.convergence = 99;
  assert.strictEqual(notYet.update(), false, 'converged but below min: keeps going');

  const exhausted = scheduleOf();
  exhausted.iteration = 149;
  exhausted.convergence = 0;
  assert.strictEqual(exhausted.update(), true, 'and the hard max stops an unconverged run');

  // Progress is iteration/ideal, clamped, so it can reach 1 well before `iter.max`.
  const progressing = scheduleOf();
  progressing.iteration = 49;
  progressing.update();
  close(progressing.progress, 0.5, 'progress is iteration over the IDEAL count', 1e-12);
  progressing.iteration = 500;
  progressing.update();
  assert.strictEqual(progressing.progress, 1, 'clamped at 1 rather than overrunning');
}
{
  // The momentum correction, `sqrt(1 - beta2) / (1 - beta1)`, is what makes early steps small and later ones
  // full-sized. Speed is that correction times the target speed, so a rising correction means a rising step.
  const schedule = scheduleOf({ targetSpeed: 3 });
  const speeds = [];
  for (const iteration of [0, 1, 5, 20, 100]) {
    schedule.iteration = iteration;
    speeds.push(schedule.speed());
  }
  close(speeds[0], 3, 'at iteration 0 both corrections vanish, so speed is exactly the target', 1e-12);
  for (const speed of speeds) assert.ok(speed > 0, 'the step is always forward');
  const schedule2 = scheduleOf({ targetSpeed: 6 });
  schedule2.iteration = 20;
  schedule.iteration = 20;
  close(schedule2.speed(), 2 * schedule.speed(), 'targetSpeed scales the step linearly', 1e-12);

  // `momentum` reports the two decayed betas, both bounded by their inputs.
  schedule.iteration = 10;
  const { beta1, beta2 } = schedule.momentum();
  assert.ok(beta1 > 0 && beta1 < 0.9, 'beta1 is still ramping at iteration 10');
  assert.ok(beta2 > 0 && beta2 < 0.95, 'as is beta2');
  // Adaptive runs floor beta2, keeping a residual bias so the layout stays responsive.
  const adaptive = scheduleOf({ adaptive: true });
  adaptive.iteration = 10;
  assert.ok(adaptive.momentum().beta2 > beta2, 'the adaptive floor raises beta2');
  assert.strictEqual(adaptive.momentum().beta1, beta1, 'while beta1 is unaffected by the floor');
}
{
  // Edge reweighting is applied in FULL on a normal run and eased in on an adaptive one, so an incremental
  // relayout does not immediately re-fight tension the previous run resolved.
  const normal = scheduleOf();
  for (const iteration of [0, 5, 50]) {
    normal.iteration = iteration;
    assert.strictEqual(normal.edgeReweightingSpeed(), 1, 'a normal run reweights fully from the start');
  }
  const adaptive = scheduleOf({ adaptive: true });
  const eased = [0, 1, 5, 20, 100].map(iteration => {
    adaptive.iteration = iteration;
    return adaptive.edgeReweightingSpeed();
  });
  for (let at = 1; at < eased.length; at++) {
    assert.ok(eased[at] > eased[at - 1], 'the adaptive ease-in is monotone');
    assert.ok(eased[at] < 1, 'and never reaches full strength');
  }
  assert.ok(eased[0] < 0.06, 'starting nearly disabled');
}
{
  // Edge lengths are recomputed periodically, with a GEOMETRICALLY WIDENING interval that stops past 90%
  // progress -- late iterations must not be disturbed by a re-clustering.
  const schedule = scheduleOf();
  schedule.progress = 0.1;
  schedule.iteration = 10;
  assert.strictEqual(schedule.periodicals().edgeLengths, false, 'below the progress threshold: not due');

  schedule.progress = 0.25;
  schedule.iteration = 10;
  assert.strictEqual(schedule.periodicals().edgeLengths, true, 'past 0.2 progress and 4 iterations: due');
  assert.strictEqual(schedule.periodicals().edgeLengths, false,
    'and immediately not due again -- the interval was pushed out by the firing');
  close(schedule.edgeLengthPeriod.progress, 1.5 * 0.25, 'the next threshold is 1.5x the progress at firing');
  assert.strictEqual(schedule.edgeLengthPeriod.iteration, 14, 'and four iterations later');

  schedule.progress = 0.95;
  schedule.iteration = 200;
  assert.strictEqual(schedule.periodicals().edgeLengths, false, 'past 90% it never fires again');

  // Adaptive runs start recomputing far earlier, since they begin from a real arrangement.
  const adaptive = scheduleOf({ adaptive: true });
  assert.strictEqual(adaptive.edgeLengthPeriod.progress, 0.05, 'adaptive threshold is 0.05, not 0.2');
  const normalFresh = scheduleOf();
  assert.strictEqual(normalFresh.edgeLengthPeriod.progress, 0.2);
}

// ============================================================ forceDirected: factory surface
{
  // The factory merges the caller's options OVER the defaults -- `mergeAll` fills only what is unset, and the
  // defaults are passed last, so a caller's value always wins.
  const graph = graphOf([], 0);

  const plain = createForceDirected(graph, {});
  assert.ok(plain instanceof ForceDirected);
  assert.deepStrictEqual(plain.opts.iterations, { min: 10, max: 150 }, 'defaults come through');
  assert.strictEqual(plain.opts.liveUpdate, true);
  assert.strictEqual(plain.opts.adaptive, false);

  const tuned = createForceDirected(graph, { iterations: { max: 20 }, speed: 7 });
  assert.strictEqual(tuned.opts.iterations.max, 20, 'the caller wins');
  assert.strictEqual(tuned.opts.iterations.min, 10, 'and unset keys still fall back, one level deep');
  assert.strictEqual(tuned.opts.speed, 7);
  assert.strictEqual(FORCE_DIRECTED_DEFAULTS.iterations.max, 150,
    'and the defaults object itself is not mutated by the merge');

  // Before any run there is no counter, so progress reads a flat 0 rather than throwing.
  assert.strictEqual(plain.progress(), 0, 'no counter yet');
  assert.strictEqual(plain.activeGroups, -1, 'and no groups until initInternal');

  // `initialize` only latches previous state on an ADAPTIVE run: a non-adaptive layout must ignore whatever it
  // is handed, or it would silently carry edge masses across an unrelated layout.
  plain.initialize({}, { edges: 'previous' });
  assert.strictEqual(plain.adaptiveState, null, 'a non-adaptive run discards previous state');
  const incremental = createForceDirected(graph, { adaptive: true });
  incremental.initialize({}, { edges: 'previous' });
  assert.deepStrictEqual(incremental.adaptiveState, { edges: 'previous' }, 'an adaptive one keeps it');
  // Note the guard is `previousState !== undefined`, so re-initialising with nothing does NOT clear what was
  // latched before -- the field is only ever written, never reset. Pinned: a caller reusing one layout object
  // across two runs would carry the first run's edge state into a second run it did not ask to be adaptive.
  incremental.initialize({}, undefined);
  assert.deepStrictEqual(incremental.adaptiveState, { edges: 'previous' },
    'a second initialize with no state leaves the old state in place');

  // `state()` on an un-run layout yields neutral shared blocks -- the shape a later adaptive run expects.
  const state = plain.state();
  assert.ok(state.edges.mass, 'shared edge state present');
  assert.ok(state.verts.cluster, 'and cluster state');
}
{
  // The exported namespace is the bundle's `Pc`, and the kernels are re-exported through it by identity rather
  // than being wrapped -- so tuning through the namespace and importing directly cannot diverge.
  assert.strictEqual(forceDirected.unbiasedMoment, unbiasedMoment);
  assert.strictEqual(forceDirected.biasedRepulsionKernel, biasedRepulsionKernel);
  assert.strictEqual(forceDirected.attractionKernel, attractionKernel);
  assert.strictEqual(forceDirected.edgeReweightingKernel, edgeReweightingKernel);
  assert.strictEqual(forceDirected.create, createForceDirected);
  assert.strictEqual(forceDirected.defaultOpts, FORCE_DIRECTED_DEFAULTS);
  assert.strictEqual(Object.getPrototypeOf(forceDirected), null,
    'null-prototyped, so a namespace lookup cannot hit Object.prototype');
}
{
  // PARTIAL COVERAGE, deliberate. `GroupEngine` is imported and its constructor is exercised, but its
  // iteration methods (`initialize`, `run`, `applyRepulsion`, `applyAttraction`, `applyDisplacement`,
  // `calculateEdgeLengths`, `extractPositions`, `extractState`, `incrementalInit`) need the full property bag
  // the layout dispatcher assembles -- k-core, average neighbour degree, dbscan-able positions and a
  // SubgraphBuilder-derived index map. Standing that up here would be testing the harness, not the engine.
  // What is pinned is that construction allocates state sized to the subgraph, since a mis-sized allocation is
  // the failure mode that would corrupt every later loop silently.
  const subgraph = graphOf([[0, 1], [1, 2]], 3);
  const engine = new GroupEngine({ ...FORCE_DIRECTED_DEFAULTS }, subgraph, { vs: [0, 1, 2], es: [0, 1] });
  assert.strictEqual(engine.vState.position.xs.size, subgraph.countVertices(),
    'vertex state is sized from the subgraph, not from the map');
  assert.strictEqual(engine.eState.mass.size, subgraph.countEdges(), 'and edge state likewise');
  assert.ok(engine.nbodyModel, 'a Barnes-Hut model is allocated per group, not shared');
  assert.strictEqual(engine.schedule, undefined, 'the schedule only exists after `initialize`');
}

// ============================================================ organic: the five-phase composition
{
  // Phase indices are exported and FROZEN so callers do not hard-code the literals, and `fd()` can find the
  // physics phase by name. A renumbering here would silently break `OrganicLayout.fd`.
  assert.deepStrictEqual({ ...OrganicPhase }, {
    scatter: 0, linkRelaxation: 1, forceDirected: 2, overlapRemoval: 3, pack: 4,
  });
  assert.ok(Object.isFrozen(OrganicPhase));
  assert.deepStrictEqual(INITIALISATION_MODES, ['random', 'none']);
  assert.strictEqual(ORGANIC_DEFAULTS.initialization, 'random');
}
{
  // The default composition is all five phases in order: scatter, relaxation, physics, overlap removal, pack.
  const layout = createOrganic(graphOf([[0, 1], [1, 2]], 3), {});
  assert.ok(layout instanceof OrganicLayout);
  assert.deepStrictEqual(layout.layouts.map(([, phase]) => phase), [0, 1, 2, 3, 4],
    'phases are registered in execution order');
  // `fd()` reaches the force-directed phase by name, and it is the real layout, not a wrapper.
  assert.ok(layout.fd() instanceof ForceDirected, 'fd() returns the physics layout itself');
  assert.strictEqual(layout.fd(), layout.getPhase(OrganicPhase.forceDirected)[0]);
  // Nothing has run yet, so progress is 0 and the current phase is the scatter.
  assert.strictEqual(layout.progress(), 0);
  assert.strictEqual(layout.phase(), OrganicPhase.scatter);
}
{
  // `initialization: 'none'` drops the two seeding phases and goes straight to the physics -- which is exactly
  // what an incremental relayout of an existing arrangement wants, since scattering would throw away the
  // positions it is meant to preserve.
  const layout = createOrganic(graphOf([[0, 1]], 2), { initialization: 'none' });
  assert.deepStrictEqual(layout.layouts.map(([, phase]) => phase), [2, 3, 4],
    'only physics, overlap removal and pack');
  assert.ok(layout.fd() instanceof ForceDirected, 'and fd() still resolves, being found by name not index');
  assert.strictEqual(layout.phase(), OrganicPhase.forceDirected, 'the run starts at the physics');
}
{
  // An unrecognised mode falls back to the default through `oneOf` rather than skipping the seeding phases --
  // failing open to "scatter" is the safe direction, since the alternative is laying out from stacked nodes.
  for (const invalid of ['nope', undefined, null, 0, 'RANDOM']) {
    const layout = createOrganic(graphOf([[0, 1]], 2), { initialization: invalid });
    assert.strictEqual(layout.layouts.length, 5, `initialization ${String(invalid)} falls back to random`);
  }
}
{
  // The physics phase receives the caller's whole settings object, so tuning organic tunes the force layout.
  const layout = createOrganic(graphOf([[0, 1]], 2), { iterations: { max: 33 }, speed: 4 });
  assert.strictEqual(layout.fd().opts.iterations.max, 33, 'options reach the force-directed phase');
  assert.strictEqual(layout.fd().opts.speed, 4);
  // And `adaptive` propagates to the physics phase, which is what selects the incremental behaviour.
  const adaptive = createOrganic(graphOf([[0, 1]], 2), { adaptive: true });
  assert.strictEqual(adaptive.fd().opts.adaptive, true);
  assert.strictEqual(layout.fd().opts.adaptive, false, 'and defaults to off');
}
{
  // A missing `scale` must not throw: the overlap-removal options read `settings.scale?.attenuation` through
  // optional chaining precisely so a caller can omit it.
  assert.doesNotThrow(() => createOrganic(graphOf([], 0), {}), 'no scale, no throw');
  assert.doesNotThrow(() => createOrganic(graphOf([], 0), { scale: { attenuation: 0.5 } }));
  // An empty graph composes fine -- the phases are built without inspecting the graph's contents.
  const empty = createOrganic(graphOf([], 0), {});
  assert.strictEqual(empty.layouts.length, 5);
}
{
  // The exported namespace is the bundle's `tu`, wired by identity.
  assert.strictEqual(organic.Impl, OrganicLayout);
  assert.strictEqual(organic.create, createOrganic);
  assert.strictEqual(Object.getPrototypeOf(organic), null);
}

// ============================================================ organicOrchestrator: collapseUnpinnedToCentre
const verticesOf = list => {
  const out = {};
  // `r`/`lc`/`dx`/`dy` are the fields the force model reads; a vertex missing them yields NaN positions.
  list.forEach((fields, at) => {
    out[`n${at}`] = { id: `n${at}`, x: 0, y: 0, r: 5, lc: 1, dx: 0, dy: 0, ...fields };
  });
  return out;
};
{
  // With nothing pinned the centroid is the ORIGIN, not the graph's own centre. That is deliberate: the reset
  // exists to discard whatever arrangement existed so the result depends only on the graph, and the origin is
  // the neutral choice.
  const vertices = verticesOf([{ x: 100, y: 200 }, { x: -50, y: 70 }, { x: 3, y: 4 }]);
  collapseUnpinnedToCentre({}, { vertices });
  for (const vertex of Object.values(vertices)) {
    assert.deepStrictEqual([vertex.x, vertex.y], [0, 0], 'every free node lands on the origin');
  }
}
{
  // With pinned nodes the free ones collapse onto the pinned centroid, so they start inside the region the
  // pinned nodes define rather than being dragged across the canvas on the first iteration.
  const vertices = verticesOf([
    { x: 100, y: 100 }, { x: 300, y: 300 }, { x: -999, y: 555 },
  ]);
  collapseUnpinnedToCentre({ fixed: ['n0', 'n1'] }, { vertices });
  assert.deepStrictEqual([vertices.n0.x, vertices.n0.y], [100, 100], 'pinned nodes do not move');
  assert.deepStrictEqual([vertices.n1.x, vertices.n1.y], [300, 300]);
  assert.deepStrictEqual([vertices.n2.x, vertices.n2.y], [200, 200], 'the free node takes their centroid');
}
{
  // Idempotent: running it twice changes nothing the second time, since the free nodes are already at the
  // centroid and the pinned ones never move. The orchestrator calls it once per run, so a non-idempotent reset
  // would make two consecutive layouts of the same graph differ.
  const vertices = verticesOf([{ x: 10, y: 20, }, { x: 90, y: 80 }]);
  const options = { fixed: ['n0'] };
  collapseUnpinnedToCentre(options, { vertices });
  const first = JSON.stringify(vertices);
  collapseUnpinnedToCentre(options, { vertices });
  assert.strictEqual(JSON.stringify(vertices), first, 'the reset is idempotent');
}
{
  // A single pinned node makes itself the centroid, so the whole graph stacks on it.
  const vertices = verticesOf([{ x: 42, y: -7 }, { x: 500, y: 500 }, { x: -100, y: 0 }]);
  collapseUnpinnedToCentre({ fixed: ['n0'] }, { vertices });
  assert.deepStrictEqual([vertices.n1.x, vertices.n1.y], [42, -7]);
  assert.deepStrictEqual([vertices.n2.x, vertices.n2.y], [42, -7]);
  // Stacking is harmless here only because the layout's jitter separates them -- repulsion alone cannot, as
  // pinned in the `applyRepulsion` coincident-nodes block above.
}
{
  // DEVIATION PINNED (GAPS.md §5): the centroid is divided by the number of fixed ids REQUESTED, not the number
  // found. A fixed id naming a node absent from this graph therefore drags the centroid toward the origin.
  const vertices = verticesOf([{ x: 100, y: 100 }]);
  collapseUnpinnedToCentre({ fixed: ['n0', 'ghost'] }, { vertices: { ...vertices, n1: { id: 'n1', x: 0, y: 0 } } });
  const withGhost = verticesOf([{ x: 100, y: 100 }, { x: 0, y: 0 }]);
  collapseUnpinnedToCentre({ fixed: ['n0', 'ghost'] }, { vertices: withGhost });
  assert.deepStrictEqual([withGhost.n1.x, withGhost.n1.y], [50, 50],
    'one real pin at (100,100) plus a phantom gives (50,50), not (100,100)');
  // The caller is expected to have filtered its fixed list, and `layoutFactory` does exactly that.
  const filtered = verticesOf([{ x: 100, y: 100 }, { x: 0, y: 0 }]);
  collapseUnpinnedToCentre({ fixed: ['n0'] }, { vertices: filtered });
  assert.deepStrictEqual([filtered.n1.x, filtered.n1.y], [100, 100], 'filtered, it behaves as intended');
}
{
  // `fixed` accepts a single id as well as an array, via `toArray`.
  const vertices = verticesOf([{ x: 8, y: 9 }, { x: 0, y: 0 }]);
  collapseUnpinnedToCentre({ fixed: 'n0' }, { vertices });
  assert.deepStrictEqual([vertices.n1.x, vertices.n1.y], [8, 9], 'a bare id is treated as a one-element list');
  // An empty graph is a no-op rather than a division by zero.
  assert.doesNotThrow(() => collapseUnpinnedToCentre({ fixed: ['n0'] }, { vertices: {} }));
}
{
  // Pinning is keyed on the vertex's OWN `id`, not on the dictionary key -- matching the artifact. So a
  // dictionary whose keys disagree with the ids honours the id. Pinned because the two are normally the same
  // and a "tidy-up" to the key would be invisible until they diverged.
  const vertices = { slot: { id: 'real', x: 60, y: 60 }, other: { id: 'other', x: 0, y: 0 } };
  collapseUnpinnedToCentre({ fixed: ['real'] }, { vertices });
  assert.deepStrictEqual([vertices.slot.x, vertices.slot.y], [60, 60],
    'the SKIP test is keyed on the vertex id, so the pinned node stays put');
  // DEFECT PINNED, and it is the same function disagreeing with itself: the centroid loop guards with
  // `id in graph.vertices`, i.e. it keys on the DICTIONARY KEY. So with keys and ids diverging the pin is
  // honoured for "do not move me" but contributes nothing to the centroid, which stays at the origin and is
  // then divided by the requested count anyway. Free nodes therefore collapse to (0,0) rather than onto the
  // pinned node. Not recorded in GAPS.md; found here.
  assert.deepStrictEqual([vertices.other.x, vertices.other.y], [0, 0],
    'while the CENTROID test is keyed on the dictionary key, so the pin is not counted');
}

// ============================================================ organicOrchestrator: runOrganicComponents
const recordingEvents = () => {
  const fired = [];
  return { fired, fire: (name, payload) => fired.push([name, payload]) };
};
const recordingLegacyEvents = () => {
  const fired = [];
  return { fired, trigger: (...args) => fired.push(args) };
};
/** A box provider of the shape `vertexBoxes` expects: `(id, detail) => box`. */
const boxFor = () => ({ x1: -10, y1: -10, x2: 10, y2: 10 });
const constantRandom = value => ({ next: () => value });
{
  // An empty graph completes immediately, synchronously, and with the documented `(vertices, {})` shape. The
  // `components.length > 0` guard is the only thing stopping `runFrom(0)` indexing off the end.
  const calls = [];
  const vertices = {};
  runOrganicComponents(
    recordingEvents(), recordingLegacyEvents(), { vertices, edges: [] }, boxFor,
    { tightness: 5 }, constantRandom(0.5), (result, extra) => calls.push([result, extra]),
  );
  assert.strictEqual(calls.length, 1, 'completion is reported exactly once');
  assert.strictEqual(calls[0][0], vertices, 'the vertices dictionary is passed through by identity');
  assert.deepStrictEqual(calls[0][1], {}, 'and the second argument is the empty options object');
}
{
  // With a packing runner supplied, packing runs BEFORE completion is reported -- the reconstruction argued for
  // in the source comment. Asserted through ordering, which is the observable consequence: a caller that
  // reported completion first would show the user an unpacked layout.
  const order = [];
  runOrganicComponents(
    recordingEvents(), recordingLegacyEvents(), { vertices: {}, edges: [] }, boxFor,
    { tightness: 5 }, constantRandom(0.5), () => order.push('complete'),
    () => order.push('pack'),
  );
  assert.deepStrictEqual(order, ['complete'],
    'PINNED: on an EMPTY graph the packing runner is bypassed entirely, because the zero-component branch '
    + 'calls onComplete directly rather than going through `finish`');
}
{
  // A real single-component run. One node needs no iterations, so `runOrganicAsync` completes on its first
  // step and the whole thing is synchronous -- which also means the packing runner is threaded through
  // `finish` and must run first.
  const order = [];
  const vertices = verticesOf([{ x: 30, y: 40 }]);
  runOrganicComponents(
    recordingEvents(), recordingLegacyEvents(), { vertices, edges: [] }, boxFor,
    { tightness: 5 }, constantRandom(0.5), () => order.push('complete'),
    report => { order.push('pack'); report(); },
  );
  assert.deepStrictEqual(order, ['pack', 'complete'], 'packing precedes the completion report');
  // The pre-layout reset ran, so the lone node was moved to the origin before anything else happened.
  close(Math.hypot(vertices.n0.x, vertices.n0.y), 0, 'the free node was collapsed to the origin first', 1);
}
{
  // Two disconnected components are laid out one at a time and each is orientation-normalised on its own, so
  // the result is reproducible. Here the interest is that every component is visited and completion still
  // fires exactly once however many there are.
  const vertices = verticesOf([
    { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 500, y: 500 }, { x: 505, y: 500 },
  ]);
  const edges = [{ id: 'e0', id1: 'n0', id2: 'n1' }, { id: 'e1', id1: 'n2', id2: 'n3' }];
  let completions = 0;
  runOrganicComponents(
    recordingEvents(), recordingLegacyEvents(), { vertices, edges }, boxFor,
    { tightness: 5 }, constantRandom(0.5), () => { completions++; },
  );
  assert.strictEqual(completions, 1, 'one completion for the whole graph, not one per component');
  // Both pairs were separated: `runIterations` short-circuits a two-node component onto a diameter.
  assert.ok(Math.hypot(vertices.n0.x - vertices.n1.x, vertices.n0.y - vertices.n1.y) > 1,
    'the first component was separated');
  assert.ok(Math.hypot(vertices.n2.x - vertices.n3.x, vertices.n2.y - vertices.n3.y) > 1,
    'and so was the second');
  // Determinism under a fixed random source: the same input gives the same output.
  const repeat = () => {
    const fresh = verticesOf([
      { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 500, y: 500 }, { x: 505, y: 500 },
    ]);
    runOrganicComponents(
      recordingEvents(), recordingLegacyEvents(),
      { vertices: fresh, edges: [{ id: 'e0', id1: 'n0', id2: 'n1' }, { id: 'e1', id1: 'n2', id2: 'n3' }] },
      boxFor, { tightness: 5 }, constantRandom(0.5), () => {},
    );
    return Object.values(fresh).map(v => [v.x, v.y]);
  };
  assert.deepStrictEqual(repeat(), repeat(), 'seeded, the driver is deterministic');
}

// ============================================================ linkRelaxation
{
  // Defaults, and the same merge direction as the force layout: the caller's value wins, one level deep.
  const graph = graphOf([[0, 1], [1, 2]], 3);
  const layout = createLinkRelaxation(graph, {});
  assert.ok(layout instanceof LinkRelaxation);
  assert.strictEqual(layout.opts.iterations, 50);
  assert.strictEqual(layout.opts.minGroupSize, 2);
  assert.strictEqual(layout.opts.adaptive, false);
  assert.deepStrictEqual(layout.opts.scaleRatio, { base: 1, attenuation: 0 });
  assert.strictEqual(layout.opts.adaptiveStressThreshold, 0.33);

  const tuned = createLinkRelaxation(graph, { iterations: 5, scaleRatio: { attenuation: 2 } });
  assert.strictEqual(tuned.opts.iterations, 5, 'the caller wins');
  assert.strictEqual(tuned.opts.scaleRatio.base, 1, 'and unset nested keys still default');
  assert.strictEqual(tuned.opts.scaleRatio.attenuation, 2);
  assert.strictEqual(LINK_RELAXATION_DEFAULTS.iterations, 50, 'the defaults object is not mutated');
  assert.strictEqual(layout.graph, graph, 'the graph is held by reference, not copied');
}
{
  // Before any run there is no counter, so `progress()` reads 0 rather than throwing -- the phased sequence
  // polls this to decide whether to advance.
  const layout = createLinkRelaxation(graphOf([[0, 1]], 2), {});
  assert.strictEqual(layout.progress(), 0);
  assert.strictEqual(layout.constraints, undefined, 'and constraints are built lazily, on first run');
}
{
  // `initialize` latches previous state ONLY when adaptive, same as the force layout: a non-adaptive pass must
  // not silently treat a previous run's degrees as current.
  const nonAdaptive = createLinkRelaxation(graphOf([[0, 1]], 2), {});
  nonAdaptive.initialize({}, 'previous-degrees');
  assert.strictEqual(nonAdaptive.adaptiveState, undefined, 'ignored on a normal run');
  const adaptive = createLinkRelaxation(graphOf([[0, 1]], 2), { adaptive: true });
  adaptive.initialize({}, 'previous-degrees');
  assert.strictEqual(adaptive.adaptiveState, 'previous-degrees', 'kept on an adaptive one');
  // Unlike the force layout, this one assigns unconditionally when adaptive, so re-initialising with nothing
  // DOES clear it. The two modules differ here; pinned so the asymmetry is deliberate rather than assumed.
  adaptive.initialize({}, undefined);
  assert.strictEqual(adaptive.adaptiveState, undefined, 'and cleared by a second initialize with no state');
}
{
  // `state()` returns the degree property verbatim, which is what the next adaptive run compares against to
  // decide which nodes lost connections and may therefore move freely.
  const layout = createLinkRelaxation(graphOf([[0, 1]], 2), {});
  const degrees = { get: () => 3 };
  assert.strictEqual(layout.state({ [LayoutProperty.degree]: degrees }), degrees,
    'the degree map is passed through by identity');
  assert.strictEqual(layout.state({}), undefined, 'and a bag without degrees yields undefined, not a throw');
}
{
  // The exported namespace is the bundle's `Qc`.
  assert.strictEqual(linkRelaxation.create, createLinkRelaxation);
  assert.strictEqual(linkRelaxation.defaultOpts, LINK_RELAXATION_DEFAULTS);
  assert.strictEqual(Object.getPrototypeOf(linkRelaxation), null);
}
// PARTIAL COVERAGE, deliberate. `LinkRelaxation.run` and `initializeContraints` -- and with them the internal
// `pickGroupSeeds`, `findAnchors`, `spreadCoincident` and `applyConstraints` helpers -- are not reachable from
// here. None of those four are exported, and `run` needs the full property bag the layout dispatcher builds:
// a grouping property map with `iterateGroups`/`iterateGroup`/`groupSize`, position, radius, degree and
// average-neighbour-degree maps, plus a graph supporting `adjacency()` and BFS. Standing that up would be
// testing the harness rather than the solver, and the constraint arithmetic would still be observed only
// through several modules' worth of indirection.
//
// Two defects in the unreachable code are recorded here rather than asserted, since no input from this level
// distinguishes them:
//   1. `pickGroupSeeds` minimises `((cx - x) * (cy - y)) ** 2` -- the PRODUCT of the centroid offsets, not the
//      sum of their squares. As written it favours nodes lying on the horizontal or vertical line through the
//      centroid over the node actually nearest it. Flagged as suspected corruption in the source. See GAPS.md §2.
//   2. `spreadCoincident`'s coincidence test is `b.x - a.x <= EPSILON && b.y - a.y <= EPSILON` -- SIGNED
//      differences, not absolute ones. Any `b` below and left of `a` satisfies it however far away it is, so
//      distant pairs are nudged as though coincident. Not flagged in the source; recorded here.

// ============================================================ distanceLevels
/** The `model.distances(rootId) -> {nodeId: distance}` contract, from a fixture table. */
const distanceModel = table => ({ distances: rootId => table[rootId] });
const itemsOf = ids => {
  const items = {};
  ids.forEach(id => { items[id] = { id, c: 0 }; });
  return items;
};
{
  // A node's level is its graph distance from the root. Monotone by construction, and asserted as a monotone
  // sequence rather than as transcribed numbers, since that is the property the tree layout depends on.
  const items = itemsOf(['r', 'a', 'b', 'c']);
  const result = assignLevelsByDistance(items, distanceModel({
    r: { r: 0, a: 1, b: 2, c: 3 },
  }), ['r']);
  assert.deepStrictEqual([items.r.level, items.a.level, items.b.level, items.c.level], [0, 1, 2, 3]);
  for (const id of ['a', 'b', 'c']) {
    assert.ok(items[id].level > items.r.level, `${id} sits below the root`);
  }
  assert.deepStrictEqual(result.topByComponent, { 0: ['r'] }, 'the root is the component top');
}
{
  // Multi-source: each root's distances are combined with a RUNNING MINIMUM, so a node takes its distance to
  // the NEAREST root. That is what makes the layering multi-source without a combined traversal.
  const items = itemsOf(['r1', 'r2', 'mid', 'far']);
  assignLevelsByDistance(items, distanceModel({
    r1: { r1: 0, mid: 3, far: 9, r2: 6 },
    r2: { r2: 0, mid: 1, far: 4, r1: 6 },
  }), ['r1', 'r2']);
  assert.strictEqual(items.mid.level, 1, 'the nearer root wins');
  assert.strictEqual(items.far.level, 4);
  assert.strictEqual(items.r1.level, 0, 'each root is at 0 in its own traversal');
  assert.strictEqual(items.r2.level, 0);

  // Order-independent, which it must be for a minimum: reversing the roots gives the same levels.
  const reversed = itemsOf(['r1', 'r2', 'mid', 'far']);
  assignLevelsByDistance(reversed, distanceModel({
    r1: { r1: 0, mid: 3, far: 9, r2: 6 },
    r2: { r2: 0, mid: 1, far: 4, r1: 6 },
  }), ['r2', 'r1']);
  assert.deepStrictEqual(
    ['r1', 'r2', 'mid', 'far'].map(id => reversed[id].level),
    ['r1', 'r2', 'mid', 'far'].map(id => items[id].level),
    'the result does not depend on root order',
  );
}
{
  // Idempotent: re-running over already-levelled items cannot raise a level, because the seeding is lazy
  // (`'level' in item`) and every write is a minimum. An incremental relayout re-runs this, so a non-idempotent
  // pass would let levels drift downward on every call.
  const items = itemsOf(['r', 'a', 'b']);
  const table = distanceModel({ r: { r: 0, a: 1, b: 2 } });
  assignLevelsByDistance(items, table, ['r']);
  const first = ['r', 'a', 'b'].map(id => items[id].level);
  assignLevelsByDistance(items, table, ['r']);
  assert.deepStrictEqual(['r', 'a', 'b'].map(id => items[id].level), first, 'a second pass changes nothing');

  // And a LATER, larger distance for the same node is discarded -- the minimum, not the last write.
  assignLevelsByDistance(items, distanceModel({ r: { r: 0, a: 99, b: 99 } }), ['r']);
  assert.deepStrictEqual(['r', 'a', 'b'].map(id => items[id].level), first, 'a worse distance is ignored');
}
{
  // Roots in different components each seed their own top list, which is what the tree layout consumes.
  const items = { r0: { id: 'r0', c: 0 }, r1: { id: 'r1', c: 1 }, a: { id: 'a', c: 1 } };
  const result = assignLevelsByDistance(items, distanceModel({
    r0: { r0: 0 }, r1: { r1: 0, a: 1 },
  }), ['r0', 'r1']);
  assert.deepStrictEqual(result.topByComponent, { 0: ['r0'], 1: ['r1'] }, 'tops are grouped by component');
  // Two roots in one component accumulate into the same list, in the order given.
  const shared = { p: { id: 'p', c: 7 }, q: { id: 'q', c: 7 } };
  const sharedResult = assignLevelsByDistance(shared, distanceModel({
    p: { p: 0, q: 1 }, q: { q: 0, p: 1 },
  }), ['p', 'q']);
  assert.deepStrictEqual(sharedResult.topByComponent, { 7: ['p', 'q'] });
}
{
  // DEVIATION PINNED (GAPS.md §5), point 1: this strategy returns the HIGHEST LEVEL NUMBER while the other two
  // return a COUNT of levels. For the same three-level graph this reports 2 and they report 3. Anything
  // consuming `maxLevelNum` across strategies is therefore off by one for this one.
  const items = itemsOf(['r', 'a', 'b']);
  const result = assignLevelsByDistance(items, distanceModel({ r: { r: 0, a: 1, b: 2 } }), ['r']);
  assert.strictEqual(result.maxLevelNum, 2, 'three levels (0,1,2) reported as 2, not 3');
  // A single root alone reports 0, not 1.
  const alone = itemsOf(['r']);
  assert.strictEqual(assignLevelsByDistance(alone, distanceModel({ r: { r: 0 } }), ['r']).maxLevelNum, 0);
}
{
  // DEVIATION PINNED (GAPS.md §5), point 2: a node unreachable from EVERY root never gains a `level`, and
  // `Math.max(n, undefined)` is NaN -- so one unreachable node poisons the whole figure. Load-bearing because
  // the failure is silent: the levels themselves are all correct, only the reported count is NaN.
  const items = itemsOf(['r', 'a', 'orphan']);
  const result = assignLevelsByDistance(items, distanceModel({ r: { r: 0, a: 1 } }), ['r']);
  assert.strictEqual(items.a.level, 1, 'the reachable nodes are levelled correctly');
  assert.strictEqual(items.orphan.level, undefined, 'the unreachable one has no level at all');
  assert.ok(Number.isNaN(result.maxLevelNum), 'and maxLevelNum is NaN');
}
{
  // `assignLevels` is the strategy chooser. A named property wins over everything, even when roots are given --
  // the caller's own levels are authoritative.
  const items = { a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 } };
  const components = [{
    vertices: { a: { id: 'a', d: { rank: 10 } }, b: { id: 'b', d: { rank: 20 } } },
    edges: [{ id1: 'a', id2: 'b' }],
  }];
  const model = { neighbours: () => ({ nodes: [] }), distances: () => { throw new Error('unreachable'); } };
  const result = assignLevels(items, model, components, true, ['a'], 'rank');
  assert.deepStrictEqual([items.a.level, items.b.level], [0, 1],
    'the property strategy ran, and its own numbering (10, 20) was densified');
  assert.strictEqual(result.maxLevelNum, 2, 'reported as a COUNT here, unlike the distance strategy');
}
{
  // With roots and no property, the distance strategy is chosen.
  const items = itemsOf(['r', 'a']);
  const result = assignLevels(
    items, distanceModel({ r: { r: 0, a: 1 } }), [], true, ['r'], undefined,
  );
  assert.deepStrictEqual([items.r.level, items.a.level], [0, 1]);
  assert.deepStrictEqual(result.topByComponent, { 0: ['r'] });
}
{
  // DEVIATION PINNED (GAPS.md §5): the condition is `(rootIds && rootIds.length > 0) || !align`. So with NO
  // roots and `align` falsy it STILL takes the distance strategy and calls it with no roots, which throws on
  // `rootIds.length`. Reaching network simplex therefore REQUIRES `align` to be truthy -- an alignment flag
  // coupled to the choice of algorithm.
  const throwsOnNoRoots = () => assignLevels(itemsOf(['a']), distanceModel({}), [], false, undefined, undefined);
  assert.throws(throwsOnNoRoots, TypeError, 'no roots and align off: throws rather than falling through');
  assert.throws(() => assignLevels(itemsOf(['a']), distanceModel({}), [], 0, null, undefined), TypeError,
    'any falsy align does it');
  // An EMPTY roots array takes the same path when align is off, since `length > 0` fails but `!align` holds.
  // Here it does not throw -- the loop simply never runs -- so the only observable effect is an empty result.
  const emptyRoots = itemsOf(['a']);
  const result = assignLevels(emptyRoots, distanceModel({}), [], false, [], undefined);
  assert.deepStrictEqual(result.topByComponent, {}, 'no roots, no tops');
  assert.strictEqual(emptyRoots.a.level, undefined, 'and nothing was levelled');
  assert.ok(Number.isNaN(result.maxLevelNum), 'so maxLevelNum is NaN again');
}
{
  // With `align` truthy and no roots, network simplex is reached -- the only route to it.
  const items = { a: { id: 'a', c: 0 } };
  const result = assignLevels(items, { neighbours: () => ({ nodes: [] }) }, [], true, undefined, undefined);
  assert.ok(result, 'the simplex strategy returned');
  assert.strictEqual(items.a.level, 0, 'a vertex no component claimed defaults to the top');
}

// ============================================================ customLevels: buildLevelIndexMap
{
  // Independent mode: each component densifies its OWN values from 0, so a component using 100/200 and one
  // using 1/2 both come out as 0 and 1. Neither is pushed down by the other's numbering.
  const { customLevelMap, maxLevelNum } = buildLevelIndexMap(
    [{}, {}], { 0: [100, 200], 1: [1, 2, 3] }, false,
  );
  assert.deepStrictEqual(customLevelMap[0], { 100: 0, 200: 1 });
  assert.deepStrictEqual(customLevelMap[1], { 1: 0, 2: 1, 3: 2 });
  assert.strictEqual(maxLevelNum, 3, 'the count is the DEEPEST component, not the total');
}
{
  // Aligned mode: every distinct value across ALL components is pooled and given one shared index, so a node at
  // level 20 sits at the same height whichever component it belongs to. That shared scale is the whole point of
  // the flag, so it is asserted as identity between the per-component maps.
  const { customLevelMap, maxLevelNum } = buildLevelIndexMap(
    [{}, {}], { 0: [10, 30], 1: [20, 30] }, true,
  );
  assert.deepStrictEqual(customLevelMap[0], { 10: 0, 20: 1, 30: 2 }, 'the pooled, de-duplicated scale');
  assert.deepStrictEqual(customLevelMap[1], customLevelMap[0], 'and every component gets the identical map');
  assert.strictEqual(maxLevelNum, 3, 'three distinct values across the pool');
  // De-duplication is load-bearing: 30 appears in both components but takes one index.
  assert.strictEqual(Object.keys(customLevelMap[0]).length, 3);
}
{
  // The pooled sort is NUMERIC. A default lexicographic sort would order 10 before 9 and invert the hierarchy,
  // which is the kind of bug that only shows up once a user's levels reach double digits.
  const { customLevelMap } = buildLevelIndexMap([{}], { 0: [9, 10, 100, 2] }, true);
  assert.deepStrictEqual(customLevelMap[0], { 2: 0, 9: 1, 10: 2, 100: 3 }, 'ascending numerically');
  // Monotone: a higher level value always gets a higher index, which is the invariant the layout renders.
  const values = [2, 9, 10, 100];
  for (let at = 1; at < values.length; at++) {
    assert.ok(customLevelMap[0][values[at]] > customLevelMap[0][values[at - 1]],
      'index order follows value order');
  }
  // Negative and fractional values sort correctly too -- fractional ones are exactly what the fill-in produces.
  const fractional = buildLevelIndexMap([{}], { 0: [-5, 0.5, -2.5, 3] }, true).customLevelMap[0];
  assert.deepStrictEqual(fractional, { '-5': 0, '-2.5': 1, 0.5: 2, 3: 3 });
}
{
  // Idempotent and side-effect free: the inputs are only read, so calling it twice gives an identical result.
  const values = { 0: [5, 1, 3] };
  const first = buildLevelIndexMap([{}], values, true);
  const second = buildLevelIndexMap([{}], values, true);
  assert.deepStrictEqual(second, first, 'repeatable');
  assert.deepStrictEqual(values, { 0: [5, 1, 3] }, 'and the caller\'s arrays are not sorted in place');
}
{
  // Degenerate inputs. No components: an empty map and a zero count, in both modes.
  for (const align of [true, false]) {
    const result = buildLevelIndexMap([], {}, align);
    assert.deepStrictEqual(result.customLevelMap, {}, `no components, align ${align}`);
    assert.strictEqual(result.maxLevelNum, 0);
  }
  // A component with no levelled nodes gets an empty map rather than being omitted, so the later
  // `customLevelMap[item.c]` lookup still finds an object.
  const empty = buildLevelIndexMap([{}], { 0: [] }, false);
  assert.deepStrictEqual(empty.customLevelMap, { 0: {} });
  assert.strictEqual(empty.maxLevelNum, 0);
}

// ============================================================ customLevels: assignCustomLevels
/** `model.neighbours(ids) -> {nodes: [...]}`, from an adjacency table. */
const neighbourModel = adjacency => ({
  neighbours: (ids) => {
    const nodes = [];
    (ids || []).forEach(id => (adjacency[id] || []).forEach(other => {
      if (!nodes.includes(other)) nodes.push(other);
    }));
    return { nodes };
  },
});
const componentOf = (spec, edges = []) => {
  const vertices = {};
  Object.keys(spec).forEach(id => {
    vertices[id] = spec[id] === undefined ? { id } : { id, d: { rank: spec[id] } };
  });
  return { vertices, edges };
};
{
  // Nodes carrying the property are seeded directly, and the distinct values come back ASCENDING -- the order
  // `buildLevelIndexMap` relies on in independent mode, where it does not sort for itself.
  const levels = {};
  const values = assignCustomLevels(
    'rank', neighbourModel({}), componentOf({ a: 30, b: 10, c: 20 }), levels,
  );
  assert.deepStrictEqual(values, [10, 20, 30], 'sorted ascending');
  assert.deepStrictEqual(levels, { a: 30, b: 10, c: 20 }, 'and each node records its raw value');
}
{
  // The fractional fill-in. An unlevelled node adjacent to level 0, where the next specified level is 4, is
  // placed at 2 -- and the ORDER is what matters: it must sit strictly between its neighbours' levels.
  const levels = {};
  const values = assignCustomLevels(
    'rank', neighbourModel({ a: ['mid'], mid: ['a', 'b'], b: ['mid'] }),
    componentOf({ a: 0, b: 4, mid: undefined }), levels,
  );
  assert.strictEqual(levels.mid, 2, 'the midpoint of 0 and its next level, 4');
  assert.ok(levels.a < levels.mid && levels.mid < levels.b, 'and it is strictly between the two');
  assert.deepStrictEqual(values, [0, 2, 4], 'the new level joins the list, in order');
}
{
  // The fill spreads TRANSITIVELY, and by a mechanism worth pinning: `levelValues` is mutated while being
  // iterated. The new fractional level is spliced in immediately after the current one and the loop re-reads
  // `length`, so it visits the new level too and fills that level's own unlevelled neighbours. A snapshot of
  // the array before the loop would stop the fill one hop from the user's own levels.
  const levels = {};
  assignCustomLevels(
    'rank',
    neighbourModel({ a: ['x'], x: ['a', 'y'], y: ['x', 'z'], z: ['y'], b: [] }),
    componentOf({ a: 0, b: 8, x: undefined, y: undefined, z: undefined }), levels,
  );
  assert.strictEqual(levels.x, 4, 'one hop from level 0: the midpoint of 0 and 8');
  assert.ok(levels.y !== undefined, 'two hops out, reached only because the new level was itself visited');
  assert.ok(levels.z !== undefined, 'and three hops out');
  // Monotone outward: each further hop sits below the last, which is what makes the hierarchy readable.
  assert.ok(levels.x < levels.y && levels.y < levels.z, 'levels increase with distance from the seed');
  assert.ok(levels.z < 8, 'and stay above the next specified level');
}
{
  // An already-levelled node is never overwritten by the fill, so a user's own level always wins over a
  // derived one. Checked with a node adjacent to a lower level that would otherwise claim it.
  const levels = {};
  assignCustomLevels(
    'rank', neighbourModel({ a: ['b'], b: ['a'] }), componentOf({ a: 0, b: 5 }), levels,
  );
  assert.strictEqual(levels.b, 5, 'b keeps its specified level rather than being pulled to a midpoint');
}
{
  // When NO node in the component carries the property, it falls through to network-simplex layering rather
  // than being flattened onto one level -- a component the user said nothing about is laid out normally. With
  // no edges the simplex path returns an empty value set, which is the observable signal that it was taken.
  const levels = {};
  const values = assignCustomLevels(
    'rank', neighbourModel({}), componentOf({ a: undefined, b: undefined }), levels,
  );
  assert.deepStrictEqual(values, [], 'the simplex path returned, not a single pooled level');
  assert.deepStrictEqual(levels, {}, 'and nothing was seeded from the absent property');
}
{
  // Non-finite property values are IGNORED rather than seeded, so a string or a NaN in the user's data does not
  // become a level. `isFiniteNumber` is the guard, and it is load-bearing: a NaN level would poison every
  // midpoint downstream of it.
  const levels = {};
  const component = componentOf({ a: 1 });
  component.vertices.bad = { id: 'bad', d: { rank: 'three' } };
  component.vertices.nan = { id: 'nan', d: { rank: NaN } };
  component.vertices.inf = { id: 'inf', d: { rank: Infinity } };
  component.vertices.none = { id: 'none' };
  const values = assignCustomLevels('rank', neighbourModel({}), component, levels);
  assert.deepStrictEqual(values, [1], 'only the finite number seeded a level');
  assert.deepStrictEqual(levels, { a: 1 }, 'and the rest are left unlevelled');
}
{
  // DEVIATION PINNED (GAPS.md §5): `levelValues[at + 1] || level + 1` treats a next level of EXACTLY 0 as
  // absent, because 0 is falsy. For level -5 with a genuine next level of 0, the fallback substitutes -4 as the
  // "next", giving a midpoint of -4.5 where -2.5 is correct. Ordering survives, so the layout still renders in
  // the right order, but the node is placed far closer to its lower neighbour than intended. Only reachable
  // when a user's levels straddle zero.
  const levels = {};
  assignCustomLevels(
    'rank', neighbourModel({ low: ['mid'], mid: ['low', 'zero'], zero: ['mid'] }),
    componentOf({ low: -5, zero: 0, mid: undefined }), levels,
  );
  assert.strictEqual(levels.mid, -4.5, 'the falsy-zero fallback, not the correct -2.5');
  assert.ok(levels.low < levels.mid && levels.mid < levels.zero, 'ordering is nevertheless preserved');

  // With a non-zero next level the same shape gives the true midpoint, which is what makes the above a defect
  // rather than the intended behaviour.
  const control = {};
  assignCustomLevels(
    'rank', neighbourModel({ low: ['mid'], mid: ['low', 'top'], top: ['mid'] }),
    componentOf({ low: -5, top: 1, mid: undefined }), control,
  );
  assert.strictEqual(control.mid, -2, 'a next level of 1 gives the genuine midpoint of -5 and 1');
}

// ============================================================ customLevels: assignLevelsFromProperty
{
  // End to end: raw user values become consecutive integer levels, and the level-0 items are collected per
  // component as the tree layout's roots.
  const items = {
    a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 }, c: { id: 'c', c: 0 },
  };
  const components = [componentOf({ a: 10, b: 20, c: 30 })];
  const result = assignLevelsFromProperty(items, 'rank', neighbourModel({}), components, false);
  assert.deepStrictEqual([items.a.level, items.b.level, items.c.level], [0, 1, 2],
    'non-contiguous user values (10, 20, 30) densify to 0, 1, 2');
  assert.deepStrictEqual(result.topByComponent, { 0: ['a'] }, 'only the level-0 item is a top');
  assert.strictEqual(result.maxLevelNum, 3, 'reported as a count of levels');
}
{
  // Alignment across components, which is the flag's whole purpose: with `align` on, the same user value maps
  // to the same level in both components; with it off, each component densifies independently.
  const build = () => ({
    a: { id: 'a', c: 0 }, b: { id: 'b', c: 1 },
  });
  const components = [componentOf({ a: 10 }), componentOf({ b: 20 })];

  const aligned = build();
  assignLevelsFromProperty(aligned, 'rank', neighbourModel({}), components, true);
  assert.deepStrictEqual([aligned.a.level, aligned.b.level], [0, 1],
    'aligned: 10 and 20 share one scale, so they sit at different heights');

  const independent = build();
  assignLevelsFromProperty(independent, 'rank', neighbourModel({}), components, false);
  assert.deepStrictEqual([independent.a.level, independent.b.level], [0, 0],
    'independent: each component starts from 0, so both are at the top of their own');
}
{
  // The `|| 0` fallback: an item whose level value is not in the map lands at level 0, i.e. at the top, rather
  // than being left undefined. Undefined would render as NaN geometry.
  const items = { a: { id: 'a', c: 0 }, stray: { id: 'stray', c: 0 } };
  const result = assignLevelsFromProperty(
    items, 'rank', neighbourModel({}), [componentOf({ a: 10 })], false,
  );
  assert.strictEqual(items.stray.level, 0, 'an unmapped item is placed at the top');
  assert.deepStrictEqual(result.topByComponent[0], ['a', 'stray'], 'and counts as a top');
}
{
  // FRAGILITY PINNED (GAPS.md §5): the COMPONENT lookup has no such guard. `customLevelMap[item.c]` is indexed
  // directly, so an item whose `c` names no component -- or ANY item at all when `components` is empty --
  // throws a TypeError. The derived-level equivalent, `assignLevelsToComponents`, tolerates exactly that input,
  // so the two strategies differ in robustness for the same malformed data.
  assert.throws(
    () => assignLevelsFromProperty({ a: { id: 'a', c: 5 } }, 'rank', neighbourModel({}), [componentOf({})], false),
    TypeError, 'an item naming a non-existent component throws',
  );
  assert.throws(
    () => assignLevelsFromProperty({ a: { id: 'a', c: 0 } }, 'rank', neighbourModel({}), [], false),
    TypeError, 'and so does any item at all when there are no components',
  );
  // No items and no components is fine, though -- the loop simply never runs.
  const result = assignLevelsFromProperty({}, 'rank', neighbourModel({}), [], false);
  assert.deepStrictEqual(result, { topByComponent: {}, maxLevelNum: 0 });
}
{
  // Idempotent: running it twice over the same items gives the same levels, since each pass recomputes from the
  // source data rather than from the levels it wrote last time.
  const items = { a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 } };
  const components = [componentOf({ a: 3, b: 7 })];
  const first = assignLevelsFromProperty(items, 'rank', neighbourModel({}), components, true);
  const levels = [items.a.level, items.b.level];
  const second = assignLevelsFromProperty(items, 'rank', neighbourModel({}), components, true);
  assert.deepStrictEqual([items.a.level, items.b.level], levels, 'levels are stable across repeated runs');
  assert.deepStrictEqual(second, first, 'and so is the returned summary');
}

console.log('suite-force-layout: all assertions passed');
