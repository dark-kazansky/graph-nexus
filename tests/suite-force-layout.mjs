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
} from '../src/layout/force/forceDirected.js';
import {
  makeQuadNode, insertPoint, visitQuadtree, accumulateCharge, applyRepulsion,
} from '../src/layout/force/nbodyRepulsion.js';
import {
  OrganicPhase, INITIALISATION_MODES, ORGANIC_DEFAULTS, OrganicLayout, createOrganic, organic,
} from '../src/layout/force/organic.js';
import { collapseUnpinnedToCentre, runOrganicComponents } from '../src/layout/force/organicOrchestrator.js';
import {
  LINK_RELAXATION_DEFAULTS, LinkRelaxation, createLinkRelaxation, linkRelaxation,
} from '../src/layout/force/linkRelaxation.js';
import { assignLevelsByDistance, assignLevels } from '../src/layout/force/distanceLevels.js';
import {
  buildLevelIndexMap, assignCustomLevels, assignLevelsFromProperty,
} from '../src/layout/force/customLevels.js';
import { AdjacencyGraph } from '../src/graph-core/adjacencyGraph.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { fromArray } from '../src/core/lazyIterators.js';
// The three collaborators that make `LinkRelaxation.run` drivable: the analysis graph the solver walks,
// the property bag it reads every input through, and the label mapping that is what `@@vAdaptive` /
// `@@eAdaptive` actually are at runtime. All real — see the note above the constraint-solver section.
import { buildAnalysisGraph } from '../src/graph-core/analysisGraph.js';
import { buildLayoutProperties } from '../src/layout-core/layoutProperties.js';
import { buildLabelMapping } from '../src/core/propertyBags.js';
// Only to check the KEY the orchestrator's phantom `fixed` entry lands under, which the assertion there turns
// on. Covered by its own suite; used here so that reasoning is not left as an assumption.
import { toIdLookup } from '../src/chart/coreUtils.js';
import { PhasedLayout } from '../src/layout-core/phasedLayout.js';
// Used to pin the ARGUMENTS `Schedule.theta` passes, which is the part a monotonicity law cannot see. The
// helper itself is covered by its own suite.
import { logisticBlend } from '../src/core/random.js';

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
  // The OFF-DIAGONAL quadrants, which the diagonal fixture above cannot distinguish. `(south ? 2 : 0) +
  // (east ? 1 : 0)` and `(south ? 1 : 0) + (east ? 2 : 0)` agree on NW (0) and SE (3) and disagree only on
  // NE and SW -- so a fixture using only the main diagonal leaves the two weights interchangeable. Pinned
  // with a point in each off-diagonal quadrant: NE is 1 (east, not south) and SW is 2 (south, not east).
  const root = makeQuadNode(0, 0, 10, 10);
  const ne = body(9, 1);
  const sw = body(1, 9);
  insertPoint(root, ne);
  insertPoint(root, sw);
  assert.strictEqual(root.nodes[1].point, ne, 'north-east is quadrant 1, i.e. east contributes 1');
  assert.strictEqual(root.nodes[2].point, sw, 'and south-west is quadrant 2, i.e. south contributes 2');
  assert.deepStrictEqual(
    [root.nodes[1].x1, root.nodes[1].y1, root.nodes[1].x2, root.nodes[1].y2], [5, 0, 10, 5],
    'the NE child box is the east half crossed with the north half',
  );
  assert.deepStrictEqual(
    [root.nodes[2].x1, root.nodes[2].y1, root.nodes[2].x2, root.nodes[2].y2], [0, 5, 5, 10],
  );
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

  // The comparison is STRICT: a separation of exactly COINCIDENT_TOLERANCE is NOT coincident. Nothing else
  // here can see the difference between `<` and `<=`, since every other fixture is either well inside the
  // tolerance or well outside it, and a "close pairs stay, far pairs split" law is satisfied by both. Pinned
  // with a pair exactly 0.01 apart on one axis, which is the single input the two forms disagree on.
  // Measured from the origin, so the difference is exactly the literal 0.01 rather than a float a hair
  // under it -- `5.01 - 5` is 0.009999999999999787 and would land on the wrong side of the test.
  const onTheLine = makeQuadNode(0, 0, 10, 10);
  insertPoint(onTheLine, body(0, 0));
  insertPoint(onTheLine, body(0.01, 0));
  assert.strictEqual(onTheLine.point, null,
    'a Manhattan separation of exactly 0.01 is outside the tolerance, so the leaf releases its point');
  const justInside = makeQuadNode(0, 0, 10, 10);
  const held = body(0, 0);
  insertPoint(justInside, held);
  insertPoint(justInside, body(0.009, 0));
  assert.strictEqual(justInside.point, held, 'while 0.009 is inside it and the point is retained');
}
{
  // An EXISTING child is reused, never replaced. `if (!node.nodes[quadrant])` is the only thing stopping a
  // second point bound for an already-occupied quadrant from overwriting that whole subtree, and the loss
  // would be silent: the tree stays well-formed, it simply holds fewer points than were inserted. Two
  // points in the same quadrant plus one elsewhere, checked through `size`, which is the sum of radii and so
  // counts every point that survived the insert.
  const root = makeQuadNode(0, 0, 10, 10);
  insertPoint(root, body(1, 1));
  insertPoint(root, body(9, 9));
  insertPoint(root, body(4, 4));
  accumulateCharge(root);
  close(root.size, 75, 'all three radii are still in the tree, so no subtree was overwritten', 1e-6);
  assert.strictEqual(root.nodes[0].leaf, false, 'the reused NW child subdivided rather than being replaced');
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

  // The ratio law above is SCALE-FREE: it holds for any overall multiple of the charge, so a mutated
  // normaliser -- `* CHARGE_NORMALISER` instead of `/` -- leaves every ratio, sign and monotonicity
  // assertion in this file intact while multiplying every charge by 27**2.7. The absolute value therefore
  // has to be pinned once, and the source states it exactly: `CHARGE_NORMALISER` exists so that a node of
  // exactly BASE_RADIUS (27) has charge BASE_RADIUS before the link boost, and the boost for a single
  // neighbour is `1 + 1/3`. So 27 * 4/3 = 36, on the nose.
  const baseline = makeQuadNode(0, 0, 10, 10);
  insertPoint(baseline, body(5, 5, { r: 27, lc: 1 }));
  accumulateCharge(baseline);
  close(baseline.charge, 36, 'a node of exactly BASE_RADIUS carries charge 27 * (1 + 1/3)', 1e-12);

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
{
  // Equal-and-opposite with UNEQUAL bodies. The block above uses two identical bodies, which makes
  // `chargeOf(target)` and the subtree's `charge` interchangeable: dropping either factor from
  // `strength * chargeOf(target) * charge` leaves a symmetric product and the law still holds. With
  // different radii AND different connectivity the two factors are distinct numbers, so the third law only
  // survives if BOTH ends' charges enter every interaction.
  const nodes = bodies([{ x: 0, y: 0, r: 25, lc: 1 }, { x: 100, y: 0, r: 100, lc: 5 }]);
  applyRepulsion(nodes, 1);
  close(nodes.n0.dx + nodes.n1.dx, 0, 'unequal bodies still push each other equally and oppositely', 1e-12);
  assert.ok(nodes.n0.dx < 0 && nodes.n1.dx > 0, 'and in the outward direction');
}
{
  // The y axis needs its own SIGNED assertion, not just a magnitude one. The reflection block above compares
  // `Math.abs(alongY.n0.dy)` against the x case and the equal-and-opposite block sums the two dy values, so
  // flipping `target.dy -= ...` to `+=`, or reversing `offsetY`, passes both: the sum of a pair of flipped
  // values is still zero and the magnitudes are unchanged. Only the sign pins the direction.
  const nodes = bodies([{ x: 0, y: 0 }, { x: 0, y: 100 }]);
  applyRepulsion(nodes, 1);
  assert.ok(nodes.n0.dy < 0, 'the lower body is pushed to -y, away from the body at +y');
  assert.ok(nodes.n1.dy > 0, 'and the upper one to +y');
  // Diagonal, so a body displaced on both axes at once has both signs pinned together.
  const diagonal = bodies([{ x: 0, y: 0 }, { x: 100, y: 100 }]);
  applyRepulsion(diagonal, 1);
  assert.ok(diagonal.n0.dx < 0 && diagonal.n0.dy < 0, 'a body to the north-east pushes down and left');
  assert.ok(diagonal.n1.dx > 0 && diagonal.n1.dy > 0);
}
{
  // The clamp's THRESHOLD, and the distance floor beneath it, both need separations far smaller than any
  // other fixture here. `MIN_DISTANCE` (1e-4) floors the distance and `MAX_INVERSE_DISTANCE` (1e5) caps the
  // inverse, so between 1e-4 and 1e-5 of separation the plain inverse-square law still holds untouched --
  // asserted as the ratio, since a law that only says "large when close" is satisfied by any clamp value.
  const magnitudeAt = separation => {
    const nodes = bodies([{ x: 0, y: 0 }, { x: separation, y: 0 }]);
    applyRepulsion(nodes, 1);
    return Math.abs(nodes.n0.dx);
  };
  close(magnitudeAt(2e-4) / magnitudeAt(4e-4), 4,
    'inverse-square still holds at 2e-4 separation: neither clamp has engaged', 1e-6);
  // And the whole point of the clamp is that near-coincidence produces an enormous force, not a floored one.
  // Under a distance floor of 1 unit the 1e-4 pair would be WEAKER than the 100-unit pair, not stronger.
  assert.ok(magnitudeAt(1e-4) > 1e9 * magnitudeAt(100),
    'a hair apart is many orders of magnitude stronger than a hundred units apart');
}
{
  // A far subtree is counted ONCE. Four bodies packed into a single cell two thousand units away pull the
  // probe four times as hard as one body there -- to within the approximation error, and no more. If the
  // collapsed branch failed to stop the descent, the probe would receive the collapsed force AND then the
  // individual bodies, roughly doubling it. A pure monotonicity law cannot see that; the ratio can.
  const probeAgainst = list => {
    const nodes = bodies([{ x: 0, y: 0 }, ...list]);
    applyRepulsion(nodes, 1);
    return Math.abs(nodes.n0.dx);
  };
  const single = probeAgainst([{ x: 2000, y: 0 }]);
  const quadruple = probeAgainst([
    { x: 2000, y: 0 }, { x: 2000.5, y: 0.5 }, { x: 2000.5, y: 0 }, { x: 2000, y: 0.5 },
  ]);
  close(quadruple / single, 4, 'four bodies in one collapsed cell count exactly four times', 1e-2);
}
{
  // The opening angle is BRACKETED from both sides, with two fixtures of identical shape at different
  // distances. THETA is 0.5, and the discriminating quantity is a cell's width over its distance, so a law
  // of the form "far clusters are collapsed" is scale-free -- it holds for any theta at all. These two pin
  // the threshold between them: at 800 units the pair is resolved INDIVIDUALLY and the direction matches the
  // exact pairwise sum; at 2400 the same pair is collapsed and the direction is that of the centre of mass.
  //
  // The direction ratio is used rather than a magnitude because the charges are equal and cancel out of it,
  // so the assertion says something about the tree walk alone.
  const directionOf = distance => {
    const nodes = bodies([{ x: 0, y: 0 }, { x: distance, y: 0 }, { x: distance, y: 400 }]);
    applyRepulsion(nodes, 1);
    return nodes.n0.dy / nodes.n0.dx;
  };
  /** dy/dx if both bodies act individually: sum of `offset / d**3`, charges cancelling. */
  const exactDirection = distance => {
    const far = [[distance, 0], [distance, 400]];
    const sum = axis => far.reduce((total, [x, y]) =>
      total + [x, y][axis] / Math.hypot(x, y) ** 3, 0);
    return sum(1) / sum(0);
  };
  /** dy/dx if the pair is collapsed to its centre of mass -- equal charges, so the midpoint. */
  const centreDirection = distance => 200 / distance;

  close(directionOf(800), exactDirection(800),
    'at 800 units the cell is too wide to collapse, so both bodies act individually', 1e-9);
  assert.ok(Math.abs(directionOf(800) - centreDirection(800)) > 0.04,
    'and the result is measurably NOT the centre-of-mass direction');

  close(directionOf(2400), centreDirection(2400),
    'three times further and the same pair is collapsed to its centre of mass', 1e-12);
  assert.ok(Math.abs(directionOf(2400) - exactDirection(2400)) > 1e-4,
    'measurably NOT the exact pairwise sum, which is the approximation the tree exists to make');
}
{
  // THETA IS BRACKETED PROPERLY HERE, and the block above does not manage it -- worth spelling out, because
  // it reads as though it does. Both of its fixtures put each far body in a leaf of its OWN, and collapsing
  // a single-point leaf to its centre of mass is collapsing it to the point itself: byte-identical. And when
  // two points DO share a cell, subdividing keeps them together until they straddle a midpoint, and the
  // centre of mass of the smaller cell is the same centre of mass. So an opening angle anywhere in
  // [0.3, 0.8] leaves both of those fixtures unchanged. The threshold is only observable at a cell whose
  // subdivision actually SEPARATES its points.
  //
  // These two fixtures do that, and they bracket 0.5 from either side by asserting which regime the whole
  // pass lands in -- no transcribed coordinates, both assertions are laws about the approximation itself:
  //
  //   - on the first, the tree collapses NOTHING, so the result is the exact all-pairs sum;
  //   - on the second, it collapses something, so the result measurably is NOT.
  //
  // Each fixture has a cell whose width-over-distance sits within half a percent of 0.5, so widening the
  // angle at all breaks the first and narrowing it at all breaks the second.
  /** `chargeOf`, transcribed: radius**1.35 normalised by BASE_RADIUS 27, times `1 + lc/3`. */
  const chargeOfBody = ({ r = 25, lc = 1 }) => 27 * r ** 1.35 / 27 ** 1.35 * (1 + (lc || 1) / 3);
  /** What `applyRepulsion` would produce with no Barnes-Hut approximation at all. */
  const exactSum = list => list.map((self) => {
    let dx = 0;
    let dy = 0;
    for (const other of list) {
      if (other === self) continue;
      const offsetX = other.x - self.x;
      const offsetY = other.y - self.y;
      const invDistance = 1 / Math.max(1e-4, Math.hypot(offsetX, offsetY));
      const scale = chargeOfBody(self) * chargeOfBody(other) * invDistance ** 3;
      dx -= offsetX * scale;
      dy -= offsetY * scale;
    }
    return [dx, dy];
  });
  const actual = list => {
    const nodes = bodies(list);
    applyRepulsion(nodes, 1);
    return Object.values(nodes).map(node => [node.dx, node.dy]);
  };
  /** Largest relative disagreement between two displacement lists. */
  const divergence = (a, b) => {
    let worst = 0;
    for (let at = 0; at < a.length; at++) {
      for (let axis = 0; axis < 2; axis++) {
        // Floored, because a symmetric fixture can produce an exact zero on one axis and 0/0 is NaN.
        const scale = Math.max(Math.abs(a[at][axis]), 1e-30);
        worst = Math.max(worst, Math.abs(a[at][axis] - b[at][axis]) / scale);
      }
    }
    return worst;
  };

  // Every multi-point cell in this arrangement is just too wide to collapse, so the tree walk degenerates
  // into the exact calculation. A wider angle collapses one of them and the answer moves by 200%.
  const resolved = [{ x: 0, y: 0 }, { x: 470, y: -1024 }, { x: 259, y: 604 }, { x: 1686, y: -309 }];
  assert.ok(divergence(exactSum(resolved), actual(resolved)) < 1e-9,
    'at this arrangement no cell is collapsed, so the pass IS the exact all-pairs sum');

  // And here one is, so the pass is emphatically not exact -- the whole reason the tree exists. A narrower
  // angle descends instead and the result becomes exact, which this lower bound forbids.
  const approximated = [{ x: 0, y: 0 }, { x: 768, y: -1936 }, { x: -1978, y: -673 }, { x: 498, y: -1116 }];
  assert.ok(divergence(exactSum(approximated), actual(approximated)) > 1,
    'while at this one a subtree IS collapsed, and the approximation is coarse enough to measure');

  // The comparison is STRICT: a cell whose angular width is EXACTLY theta is descended, not collapsed. The
  // two fixtures above bracket the constant to within half a percent but cannot see `<` versus `<=`, which
  // disagree on one input only. This fixture is that input, arranged so the arithmetic is exact rather than
  // nearly so: the pair at x=800 has its centre of mass at (800, 0), exactly 800 from the probe, inside a
  // cell exactly 400 wide, and 400 * (1 / 800) is 0.5 with no rounding. The pair straddles that cell's own
  // midpoint, so descending genuinely separates them and the two readings differ.
  const onTheAngle = [{ x: 0, y: 0 }, { x: 800, y: -150 }, { x: 800, y: 150 }];
  assert.ok(divergence(exactSum(onTheAngle), actual(onTheAngle)) < 1e-9,
    'a cell at exactly the opening angle is resolved individually, so this pass is exact too');
}
{
  // A MIXED node's own point acts individually, with its own `pointCharge`, and the body it belongs to is
  // skipped. That combination produces a specific asymmetry which no symmetry law can see, so it is pinned
  // as a ratio: the retained point ends up displaced exactly twice as hard as the one that descended.
  //
  // Why: the root retains n0 and pushes n1 down into a child. Walking for n0, the root is skipped
  // (`node.point === body`) and only the child's n1 acts, at the true separation. Walking for n1, the root
  // is NOT skipped, so n0 acts through the root -- but at the root's CENTRE OF MASS, which for two equal
  // charges is the midpoint, i.e. half the separation. Half the offset with twice the inverse distance
  // cubed is four times the force... on one component of a force that is itself signed, and the measured
  // consequence is the factor of two below. Equal-and-opposite therefore does NOT hold for a mixed node,
  // which is worth knowing on its own.
  const near = bodies([{ x: 7, y: 7 }, { x: 7.0001, y: 7 }]);
  applyRepulsion(near, 1);
  assert.ok(near.n0.dx < 0 && near.n1.dx > 0, 'they still separate in the right directions');
  close(near.n0.dx / near.n1.dx, -2,
    'and the retained point is displaced exactly twice as hard as the descended one', 1e-9);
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

  // The y axis needs its own fixture, not just `out.y === 0` from an x-only one. Every other assertion in
  // this block puts both bodies on y = 0, which makes `dy` identically zero -- so flipping `otherY - y` to
  // `y - otherY`, or writing `dx * dx - dy * dy`, or dropping the `dy * dy` term altogether, changes nothing
  // any of them can see. A body offset on BOTH axes pins the sign of the y push and forces `dy` into the
  // distance.
  const diagonal = { x: 0, y: 0 };
  biasedRepulsionKernel(0, 0, 0, 1, 60, 80, 1, diagonal);
  assert.ok(diagonal.x < 0 && diagonal.y < 0, 'a body to the north-east pushes the subject down and left');
  close(diagonal.y / diagonal.x, 80 / 60, 'and along the line joining them, so dy carries its own offset', 1e-12);
  // 60/80/100 is a right triangle, so the separation is exactly 100 and the magnitude must match the
  // x-only case at the same separation. A `dx * dx - dy * dy` distance would read 3600 - 6400 here.
  close(Math.hypot(diagonal.x, diagonal.y), Math.abs(out.x),
    'the magnitude depends on the true separation, which is 100 either way', 1e-15);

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

  // "More bias, less force" is monotone for a LINEAR bias term too, so it cannot tell `biased * biased`
  // from `biased`. The exponent is the documented point of the term -- it is what stops the force diverging
  // at close range -- so it is pinned as its own law: once the bias term dominates the denominator, the
  // force goes as 1/bias**2, because `biased` is itself proportional to bias. Doubling the bias therefore
  // QUARTERS the force; under a linear term it would halve it.
  const dominated = bias => {
    const point = { x: 0, y: 0 };
    // Separation 5, so `distanceSquared` is 25 and `biased * biased` is 625 * bias ** 2 -- far larger than
    // 25 for the biases used here, which is what puts the term in charge.
    biasedRepulsionKernel(bias, 0, 0, 1, 5, 0, 1, point);
    return Math.abs(point.x);
  };
  close(dominated(4) / dominated(8), 4, 'in the bias-dominated regime the force falls as 1/bias**2', 0.02);
  close(dominated(8) / dominated(16), 4, 'and again over the next doubling', 0.02);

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
  // `< 25` alone does not require the reset to have happened: WITHOUT it the integral would be
  // 25 + 0.3 * error, and the error here is negative, so it is below 25 either way. What the reset
  // guarantees is stronger -- the integral ends up with the SIGN of the new error, carrying nothing over.
  assert.ok(flipped.int < 0, 'and the integral takes the sign of the new error, not a reduced remnant');
  const continued = edgeReweightingKernel(500, 500, 100, 25, 1, 0.06, 1);
  assert.ok(continued.int > 25, 'while a same-sign error accumulates on top of it');

  // The three gains -- `reweightSpeed` on the length error, 0.3 on the integral, 0.9 on the proportional
  // term -- are a PI controller's tuning, and no ordering or monotonicity law here can separate them: every
  // one of them is a positive multiplier on the same error, so halving any of them leaves all the
  // comparisons above true. They are pinned against the error computed independently from the documented
  // formula, which also pins that `reweightSpeed` multiplies the length term but NOT the velocity term.
  const errorOf = (distance, previous, ceiling, reweightSpeed, scale) =>
    ((distance - ceiling) * reweightSpeed - (previous - distance)) * scale;
  for (const [distance, previous, reweightSpeed, scale] of [
    [500, 500, 0.06, 1], [500, 400, 0.06, 1], [300, 250, 0.2, 0.5], [900, 880, 0.06, 0.25],
  ]) {
    const error = errorOf(distance, previous, 100, reweightSpeed, scale);
    const result = edgeReweightingKernel(distance, previous, 100, 0, 1, reweightSpeed, scale);
    close(result.int, 0.3 * error, `integral gain is 0.3 at d=${distance}, s=${reweightSpeed}`, 1e-9);
    close(result.m, 1 + 0.9 * error + result.int,
      'and the mass moves by 0.9 * error PLUS the integral, not one or the other', 1e-9);
  }
  // The velocity term is un-damped, so the two halves of the error respond differently to `reweightSpeed`:
  // at ten times the speed the length term grows tenfold while the velocity term is untouched. A kernel that
  // dropped `reweightSpeed` entirely would make these two calls identical.
  const slow = edgeReweightingKernel(500, 400, 100, 0, 1, 0.06, 1);
  const fast = edgeReweightingKernel(500, 400, 100, 0, 1, 0.6, 1);
  assert.ok(fast.m > slow.m, 'a larger reweightSpeed weights the length error more heavily');
  close(fast.int - slow.int, 0.3 * (0.6 - 0.06) * (500 - 100),
    'and exactly in proportion to the excess length, which is what makes it a gain on that term alone', 1e-9);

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
  // The f64/f32 SPLIT is the documented reason two tensors exist, and nothing above observes it -- every
  // seeded value (0 and 1) round-trips identically through either width. Pinned with a coordinate that does
  // not survive single precision: 0.1 comes back unchanged from the position tensor and altered from the
  // displacement tensor, which is the split made visible.
  state.position.xs.set(0, 0.1);
  state.displacement.dxs.set(0, 0.1);
  assert.strictEqual(state.position.xs.get(0), 0.1, 'positions are f64, so 0.1 round-trips exactly');
  assert.notStrictEqual(state.displacement.dxs.get(0), 0.1,
    'while the optimiser accumulators are f32 and do not');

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
  // The ramp's SHAPE, which monotonicity cannot see: `1 - exp(-6 * progress**2)` is quadratic in progress,
  // and a cubic exponent is monotone too while ramping in far more slowly at the start. Pinned at half
  // progress, where the quadratic gives 1 - exp(-1.5) and a cubic would give 1 - exp(-0.75).
  schedule.progress = 0.5;
  close(schedule.repulsion() / 0.0065, 1 - Math.E ** -1.5,
    'the ramp is quadratic in progress with a rate of 6', 1e-12);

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

  // WHICH count the ramp is measured against, and the shape of the blend, are invisible to a monotonicity
  // law -- every set of parameters here gives a monotone falling curve. Both are pinned.
  //
  // A normal run reads `iter.ideal`; an adaptive one reads `iter.min`. Held apart with two schedules that
  // agree on one and differ on the other, so swapping the two branches shows up as an unchanged theta where
  // it should have moved.
  const idealDiffers = [
    scheduleOf({ iter: { min: 10, max: 150, ideal: 60 } }),
    scheduleOf({ iter: { min: 10, max: 150, ideal: 120 } }),
  ];
  for (const schedule of idealDiffers) schedule.iteration = 20;
  assert.ok(idealDiffers[1].theta() > idealDiffers[0].theta(),
    'a normal run with more ideal iterations has more remaining, so a wider angle');
  const minDiffers = [
    scheduleOf({ adaptive: true, iter: { min: 30, max: 150, ideal: 100 } }),
    scheduleOf({ adaptive: true, iter: { min: 90, max: 150, ideal: 100 } }),
  ];
  for (const schedule of minDiffers) schedule.iteration = 20;
  assert.ok(minDiffers[1].theta() > minDiffers[0].theta(),
    'while an adaptive run measures the same thing against iter.min');

  // The blend's own parameters. `logisticBlend` has its own suite, so reusing it here pins the ARGUMENTS,
  // which is what a "tightens over time" law cannot reach: the endpoints 1.1 and 5, the window [10, 100]
  // over which the transition happens, and the steepness 8.
  const pinned = scheduleOf({ iter: { min: 10, max: 150, ideal: 100 } });
  for (const iteration of [0, 45, 90, 99]) {
    pinned.iteration = iteration;
    close(pinned.theta(), logisticBlend(1.1, 5, 10, 100, 100 - iteration, 8),
      `theta at iteration ${iteration} is the logistic blend of 1.1..5 over 10..100`, 1e-12);
  }
  // And read as bounds, so the two endpoints are legible without the helper: the angle lives between them
  // and passes through their midpoint halfway across the window.
  pinned.iteration = 45;
  close(pinned.theta(), 0.5 * (1.1 + 5), 'at the midpoint of the window theta is the mean of the endpoints', 1e-9);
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

  // Both thresholds are pinned AT the boundary, which the cases above skip past -- 20 iterations against a
  // minimum of 10 and a convergence of 5 or 99 leave `>= 5` and `>= min` indistinguishable from `>= 4` and
  // `> min`. Four settled iterations are not enough; exactly the minimum iteration count is.
  const nearlySettled = scheduleOf();
  nearlySettled.iteration = 20;
  nearlySettled.convergence = 4;
  assert.strictEqual(nearlySettled.update(), false, 'four settled iterations are one short');
  const atTheMinimum = scheduleOf();
  atTheMinimum.iteration = 9;
  atTheMinimum.convergence = 5;
  assert.strictEqual(atTheMinimum.update(), true,
    'and reaching exactly iter.min is enough, since the test is inclusive');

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
  // The correction is APPLIED, not divided by. At iteration 0 it is exactly 1, which is where the assertion
  // above sits, and the linear-in-targetSpeed law below is a ratio and so blind to the difference too --
  // both hold under `targetSpeed / correction`. Past the first iteration the correction is strictly above 1,
  // so multiplying puts the step above the target speed and dividing puts it below.
  for (let at = 1; at < speeds.length; at++) {
    assert.ok(speeds[at] > 3, 'from the first iteration on, the step is above the bare target speed');
  }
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

  // WHICH beta goes where, the floor's value, and the shape of the correction all survive the bounds above.
  // 0.9 and 0.95 are close enough that swapping them keeps `beta1 < 0.9` and `beta2 < 0.95` true; a floor of
  // 0.5 still raises beta2; and at iteration 0 every arrangement of the correction's terms gives 1. Pinned
  // against `unbiasedMoment`, which is asserted on its own above, so this fixes the wiring rather than the
  // arithmetic.
  close(beta1, unbiasedMoment(0.9, 10), 'beta1 decays moments.beta1 with no floor', 1e-15);
  close(beta2, unbiasedMoment(0.95, 10, 0), 'beta2 decays moments.beta2, floored at 0 on a normal run', 1e-15);
  close(adaptive.momentum().beta2, unbiasedMoment(0.95, 10, 0.66),
    'and at 0.66 on an adaptive one', 1e-15);
  // The correction is `sqrt(1 - beta2) / (1 - beta1)`: inverting it, or moving the square root to the other
  // beta, or dropping it, all agree at iteration 0 and all stay positive afterwards.
  const reported = schedule.momentum();
  close(reported.correction, Math.sqrt(1 - reported.beta2) / (1 - reported.beta1),
    'the correction is the square root of the second moment over the first', 1e-12);
  assert.ok(reported.correction > 1.5, 'and by iteration 10 it is well above 1, so its orientation matters');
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
  // The RATE of the ease-in is invisible to the monotonicity law and to the bound at iteration 0, since the
  // 1.05 offset alone fixes that endpoint. Pinned midway, where a gain of 0.05 per iteration gives
  // 1 - 1/2.05 and a doubled gain would give 1 - 1/3.05.
  adaptive.iteration = 20;
  close(adaptive.edgeReweightingSpeed(), 1 - 1 / 2.05,
    'the ease-in gains 0.05 of the denominator per iteration', 1e-12);
}
{
  // Edge lengths are recomputed periodically, with a GEOMETRICALLY WIDENING interval that stops past 90%
  // progress -- late iterations must not be disturbed by a re-clustering.
  const schedule = scheduleOf();
  schedule.progress = 0.1;
  schedule.iteration = 10;
  assert.strictEqual(schedule.periodicals().edgeLengths, false, 'below the progress threshold: not due');

  // Both halves of the test are pinned AT their boundary, and the iteration half is pinned as load-bearing
  // at all. With progress 0.25 and iteration 10 the two conditions are satisfied together, so dropping the
  // iteration test, or making either comparison strict, changes nothing.
  const onBoundary = scheduleOf();
  onBoundary.progress = 0.2;
  onBoundary.iteration = 4;
  assert.strictEqual(onBoundary.periodicals().edgeLengths, true,
    'exactly at 0.2 progress and exactly 4 iterations: due, since both tests are inclusive');
  const tooEarly = scheduleOf();
  tooEarly.progress = 0.25;
  tooEarly.iteration = 3;
  assert.strictEqual(tooEarly.periodicals().edgeLengths, false,
    'and past the progress threshold but short of the iteration one: not due');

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
  // Pinned WHOLE rather than field by field. Most of these values are consumed only inside the iteration
  // loop, which is out of reach from here (see the partial-coverage note below), so the defaults object is
  // the one place their values are observable at all -- and spot-checking a few of them leaves the rest
  // free to drift. `maxLength`, `outlierTolerance`, `reweightSpeed`, `minGroupSize`, both `scale` terms,
  // `maxRepulsionBias` and the two betas are all in that position.
  assert.deepStrictEqual(FORCE_DIRECTED_DEFAULTS, {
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
  }, 'every default is pinned, since most are only observable here');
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
  // Sized from the right counts. The graph above is empty, which makes edge and vertex counts both 0 and so
  // interchangeable; on a graph where they differ, an edge block sized from the vertex count would be too
  // long and every later `extractState` write would land in the wrong slot without complaint.
  const sized = createForceDirected(graphOf([[0, 1], [1, 2]], 3), {}).state();
  assert.strictEqual(sized.edges.mass.size, 2, 'the edge block is sized from the EDGE count');
  assert.strictEqual(sized.edges.maxTargetLength.size, 2);
  assert.strictEqual(sized.verts.cluster.size, 3, 'and the vertex block from the vertex count');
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
  // PARTIAL COVERAGE, deliberate -- but narrower than it used to be. `initialize` IS driven, in the block
  // after this one, because the four private sizing helpers behind it are unobservable from anywhere else and
  // a mutation sweep found every one of their constants unpinned. What remains out of reach is the iteration
  // loop itself: `run`, `applyRepulsion`, `applyAttraction`, `applyDisplacement`, `calculateEdgeLengths`,
  // `extractPositions`, `extractState` and `incrementalInit`. Those need a dbscan-able arrangement, a
  // SubgraphBuilder-derived index map and a previous run's shared state, and what they compute is only
  // legible as a converged layout -- which is the outer sequence's business, not this module's.
  // What is pinned here is that construction allocates state sized to the subgraph, since a mis-sized
  // allocation is the failure mode that would corrupt every later loop silently.
  const subgraph = graphOf([[0, 1], [1, 2]], 3);
  const engine = new GroupEngine({ ...FORCE_DIRECTED_DEFAULTS }, subgraph, { vs: [0, 1, 2], es: [0, 1] });
  assert.strictEqual(engine.vState.position.xs.size, subgraph.countVertices(),
    'vertex state is sized from the subgraph, not from the map');
  assert.strictEqual(engine.eState.mass.size, subgraph.countEdges(), 'and edge state likewise');
  assert.ok(engine.nbodyModel, 'a Barnes-Hut model is allocated per group, not shared');
  assert.strictEqual(engine.schedule, undefined, 'the schedule only exists after `initialize`');

  // "Sized from the subgraph, not from the map" needs the two to DISAGREE to mean anything -- above they are
  // both 3. Here the map is deliberately short, which is the shape an out-of-step index map would have.
  const mismatched = new GroupEngine({ ...FORCE_DIRECTED_DEFAULTS }, subgraph, { vs: [0, 1], es: [0] });
  assert.strictEqual(mismatched.vState.position.xs.size, 3, 'three vertices in the subgraph, three slots');
  assert.strictEqual(mismatched.eState.mass.size, 2, 'and two edges, two slots');

  // The collaborators' construction ARGUMENTS, which nothing else reads back. Both the tree's depth cap and
  // its split threshold are pure tuning -- they change how the same forces are approximated, never their
  // shape -- so no law over the layout's output could pin them even with the iteration loop in reach.
  assert.strictEqual(engine.nbodyModel.maxDepth, 14, 'the Barnes-Hut depth cap');
  assert.strictEqual(engine.nbodyModel.splitThreshold, 16, 'and its split threshold');
  assert.strictEqual(engine.nbodyModel.dtype, 'f32', 'built at single precision, unlike the positions');
  assert.strictEqual(engine.clustering.urquart, true,
    'and dbscan runs on the Urquhart graph, dropping each triangle longest edge');
  assert.strictEqual(engine.clustering.maxPerturbations, 0, 'with no jitter retries');
}
{
  // `initialize` IS reachable, with a hand-built property bag -- the four sizing helpers behind it
  // (`targetLengthsFor`, `defaultTargetSpeed`, `idealIterationCount`, `iterationBounds`) are module-private
  // and otherwise entirely unobservable, and they decide the iteration count and every edge's rest length.
  // The bag is small: each property is a `.get(node)` lookup, and the nodes are the subgraph's own local
  // indices.
  const mapOf = table => ({ get: at => table[at] });
  const constant = value => ({ get: () => value });
  // Four DISTINCT radii, deliberately. `targetLengthsFor` takes `min(radiusA, radiusB, avgRadius)`, and with
  // equal radii that is indistinguishable from the maximum, from `min(radiusA, radiusB)` alone, and from
  // either endpoint -- the classic degenerate fixture. 6/20/30/40 gives a geometric mean that lies between
  // the endpoints on one edge and below both on another, so all three readings differ.
  const radii = [6, 20, 30, 40];
  const subgraph = graphOf([[0, 1], [1, 2], [2, 3], [3, 0]], 4);
  const properties = {
    [LayoutProperty.radius]: mapOf(radii),
    // A circumcircle radius nothing else could produce, so `sizeOf`'s two arguments are not interchangeable.
    [LayoutProperty.circumcircle]: constant({ r: 999 }),
    [LayoutProperty.degree]: constant(2),
    [LayoutProperty.avgNeighbourDegree]: constant(2),
    [LayoutProperty.kcore]: constant(2),
    [LayoutProperty.speed]: constant(1),
    [LayoutProperty.position2d]: mapOf([
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ]),
  };
  /** `sizeOf` receives `(radius, circleRadius)` in that order, and here keeps only the first. */
  const sizeOf = radius => radius;
  const engineFor = (overrides, propertyOverrides) => {
    const engine = new GroupEngine(
      { ...FORCE_DIRECTED_DEFAULTS, ...overrides }, subgraph, { vs: [0, 1, 2, 3], es: [0, 1, 2, 3] },
    );
    engine.initialize({ ...properties, ...propertyOverrides }, sizeOf);
    return engine;
  };

  const engine = engineFor({});
  const avgRadius = Math.exp(radii.reduce((total, r) => total + Math.log(r), 0) / 4);
  close(engine.avgRadius, avgRadius, 'the average radius is the GEOMETRIC mean of the node radii', 1e-9);
  assert.ok(avgRadius < (6 + 20 + 30 + 40) / 4, 'which is lower than the arithmetic mean here');
  // The circumcircle radius of 999 never reaches the node sizes, so the two `sizeOf` arguments are in the
  // documented order.
  for (let at = 0; at < 4; at++) {
    close(engine.vState.radius.get(at), radii[at], 'node size comes from the radius, not the circumcircle', 1e-3);
  }

  // Every node is at k-core 2, which is `targetLengthsFor`'s generous-ceiling branch: the target length is
  // the combined radii plus the SMALLEST of the two radii and the average, and the ceiling adds
  // `max(4, 0.4 * sqrt(nodeCount))` times that same smallest instead -- 4 at this size. Pinned as values,
  // because the function is private and its two outputs are otherwise only distinguishable by which is
  // larger, a relation any positive ceiling factor preserves.
  //
  // Checked as a SORTED SET rather than per index: `AdjacencyGraph` is built with edge rewriting, which
  // orients each edge toward the higher-degree endpoint and is free to reorder them.
  const lengthsOf = built => {
    const pairs = [];
    for (let edge = 0; edge < 4; edge++) {
      pairs.push([built.eState.targetLength.get(edge), built.eState.maxTargetLength.get(edge)]);
    }
    return pairs.sort((a, b) => a[0] - b[0]);
  };
  const expected = [[0, 1], [1, 2], [2, 3], [3, 0]].map(([a, b]) => {
    const combined = radii[a] + radii[b];
    const smallest = Math.min(radii[a], radii[b], avgRadius);
    return [combined + smallest, combined + 4 * smallest];
  }).sort((a, b) => a[0] - b[0]);
  const actualLengths = lengthsOf(engine);
  for (let at = 0; at < 4; at++) {
    close(actualLengths[at][0], expected[at][0], `target length ${at}: combined radii plus the smallest`, 1e-3);
    close(actualLengths[at][1], expected[at][1], `ceiling ${at}: combined radii plus four times the smallest`, 1e-3);
  }
  // Spelled out on the one edge where the average is below BOTH endpoints, since that is the edge the
  // three-way minimum exists for and the only one where dropping `avgRadius` from it shows.
  close(actualLengths[3][0], 30 + 40 + avgRadius,
    'on the 30/40 edge the average radius is the smallest of the three', 1e-3);

  // A periphery endpoint (k-core 1) gets NO ceiling at all, so a leaf can trail arbitrarily far.
  const peripheral = engineFor({}, { [LayoutProperty.kcore]: mapOf([1, 2, 2, 2]) });
  const uncapped = [0, 1, 2, 3].filter(edge => peripheral.eState.maxTargetLength.get(edge) === Infinity);
  assert.strictEqual(uncapped.length, 2, 'both edges touching the peripheral node are uncapped');
  // While a mid-core pair is capped by `clustering.maxLength` instead of the k-core-2 formula.
  const midCore = engineFor({}, { [LayoutProperty.kcore]: constant(3) });
  close(lengthsOf(midCore)[3][1], 30 + 40 + avgRadius * 300,
    'three-core endpoints are capped by maxLength, not by the node count', 1e-1);

  // The ceiling factor's OTHER branch, which needs more than 100 nodes before `0.4 * sqrt(nodeCount)`
  // overtakes the floor of 4. Below that threshold the coefficient is unobservable at any radius, so a
  // second, larger fixture is the only way to pin it -- a 120-node cycle, all radii 10.
  const bigCycle = graphOf(Array.from({ length: 120 }, (unused, at) => [at, (at + 1) % 120]), 120);
  const bigEngine = new GroupEngine(
    { ...FORCE_DIRECTED_DEFAULTS, iterations: { min: 1, max: 100000 } }, bigCycle,
    { vs: Array.from({ length: 120 }, (unused, at) => at), es: Array.from({ length: 120 }, (unused, at) => at) },
  );
  bigEngine.initialize({
    [LayoutProperty.radius]: constant(10),
    [LayoutProperty.circumcircle]: constant({ r: 999 }),
    [LayoutProperty.degree]: constant(2),
    [LayoutProperty.avgNeighbourDegree]: constant(2),
    [LayoutProperty.kcore]: constant(2),
    [LayoutProperty.speed]: constant(1),
    [LayoutProperty.position2d]: { get: at => ({ x: at, y: 0 }) },
  }, sizeOf);
  close(bigEngine.eState.maxTargetLength.get(0), 20 + 10 * 0.4 * Math.sqrt(120),
    'past a hundred nodes the ceiling factor is 0.4 * sqrt(nodeCount), not the floor of 4', 1e-2);

  // The iteration bounds. A normal run asks for 0.85 of the ideal count as its minimum and the ideal itself
  // as its maximum; an adaptive one asks for 0.2 and three times the ideal.
  const wide = { iterations: { min: 1, max: 100000 } };
  const normalBounds = engineFor(wide).schedule.iter;
  const adaptiveBounds = engineFor({ ...wide, adaptive: true }).schedule.iter;
  close(normalBounds.min, 0.85 * normalBounds.ideal, 'a normal run floors at 0.85 of the ideal count', 1e-6);
  close(normalBounds.max, normalBounds.ideal, 'and caps at the ideal count itself', 1e-6);
  close(adaptiveBounds.min, 0.2 * adaptiveBounds.ideal, 'an adaptive run starts checking much earlier', 1e-6);
  close(adaptiveBounds.max, 3 * adaptiveBounds.ideal, 'and is allowed to run three times as long', 1e-6);
  close(normalBounds.ideal, adaptiveBounds.ideal, 'the ideal count itself does not depend on the mode', 1e-9);
  // Both are then CLAMPED into the caller's own bounds, which the wide bounds above deliberately do not
  // exercise -- with room on either side the clamp is a no-op and could be deleted unnoticed. Bounds that
  // sit entirely above the fitted count force it to show.
  const clamped = engineFor({ iterations: { min: 50, max: 60 } }).schedule.iter;
  assert.ok(clamped.ideal < 50, 'the fitted count for a 4-cycle is well below the requested minimum');
  assert.strictEqual(clamped.min, 50, 'so the minimum is clamped UP into the caller bounds');
  assert.strictEqual(clamped.max, 50, 'and the maximum with it');

  // The ideal count is fitted from log node count and log of diameter over node count. This graph is a
  // 4-cycle, so its diameter is 2 and the ratio is 0.5.
  const logNodes = Math.log(4);
  const logRatio = Math.log(2 / 4);
  close(normalBounds.ideal, 0.55 * (44.34 * logNodes + 26.05 * logRatio + 1.16 * logNodes * logRatio),
    'the fitted iteration count, including its interaction term', 1e-9);

  // Target speed defaults from the same two figures and is otherwise the caller's, verbatim.
  assert.strictEqual(engineFor({ speed: 7 }).schedule.targetSpeed, 7, 'the caller value when given');
  // On the 4-cycle the whole expression falls below 1 and the floor takes over, which hides every coefficient
  // inside it. The 120-cycle clears the floor -- its diameter is 60 -- so the terms are visible there.
  close(engine.schedule.targetSpeed, 1, 'a tiny graph is floored at a target speed of 1', 1e-12);
  const bigRatio = Math.log(60 / 120);
  close(bigEngine.schedule.targetSpeed, 1 + Math.log(1 + 0.005 * 120) + 0.1 * bigRatio,
    'and a larger one reads the fitted value, both of whose gains matter', 1e-9);
  assert.ok(bigEngine.schedule.targetSpeed > 1, 'which is above the floor, so the floor is not hiding it');

  // `maxRepulsionBias` reaches the schedule divided by the average radius, so the bias is in units of the
  // layout scale rather than of pixels.
  close(engine.schedule.maxRepulsionBias, 0.0065 / avgRadius,
    'the repulsion bias is normalised by the average radius', 1e-12);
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
  // WHAT THE OTHER FOUR PHASES ARE HANDED. Everything above inspects `fd().opts` only, which leaves the
  // options of phases 0, 1, 3 and 4 completely unobserved -- and those are exactly where this module's own
  // policy lives, since the physics phase simply receives the whole settings object.
  const graph = graphOf([[0, 1]], 2);
  const layout = createOrganic(graph, {
    adaptive: true,
    tightness: 9,
    scale: { attenuation: 0.7 },
    initializationOptions: { minGroupSize: 5 },
  });
  const scatter = layout.getPhase(OrganicPhase.scatter)[0];
  const relaxation = layout.getPhase(OrganicPhase.linkRelaxation)[0];
  const overlap = layout.getPhase(OrganicPhase.overlapRemoval)[0];
  const packing = layout.getPhase(OrganicPhase.pack)[0];

  // The seeding phases get `initializationOptions` plus `adaptive`, and NOTHING else. `tightness` is a
  // physics setting and must not leak into them -- which is the whole reason the module builds a separate
  // options object rather than passing `settings` through.
  assert.strictEqual(scatter.opts.minGroupSize, 5, 'initializationOptions reach the scatter');
  assert.strictEqual(relaxation.opts.minGroupSize, 5, 'and the relaxation');
  assert.strictEqual(scatter.opts.tightness, undefined, 'while the physics settings do not');
  assert.strictEqual(relaxation.opts.tightness, undefined);
  assert.strictEqual(scatter.opts.adaptive, true, '`adaptive` is the one setting they DO inherit');
  assert.strictEqual(relaxation.opts.adaptive, true);
  // The relaxation phase is constructed with the GRAPH first: it is the only phase here that takes one, and
  // swapping the two arguments would leave a layout holding an options object as its graph.
  assert.strictEqual(relaxation.graph, graph, 'the relaxation holds the real graph');
  assert.ok(relaxation instanceof LinkRelaxation);

  // Overlap removal gets the scale attenuation, still WRAPPED -- it reads `opts.scale.attenuation`, so the
  // wrapper is load-bearing rather than incidental.
  assert.deepStrictEqual(overlap.opts.scale, { attenuation: 0.7 },
    'the attenuation arrives inside a `scale` object');
  assert.strictEqual(overlap.opts.tightness, undefined, 'and nothing else does');

  // Packing is a two-phase layout of its own, and `adaptive` selects the ADAPTIVE packing strategy: the
  // overrides it applies are `initialize: 2` and a minimum of 2 iterations, against 1 and 10 otherwise.
  assert.ok(packing instanceof PhasedLayout, 'the pack phase is itself phased');
  const [strategy, pin] = packing.layouts.map(([impl]) => impl);
  assert.strictEqual(strategy.opts.adaptive, true, 'an adaptive organic run packs adaptively');
  assert.strictEqual(strategy.opts.initialize, 2);
  assert.deepStrictEqual(strategy.opts.iterations, { min: 2, max: 60 });
  // And the pin phase receives the caller's settings, which is how `createPack` is given them.
  assert.strictEqual(pin.opts.tightness, 9, 'the caller\'s settings reach the packing sub-layout');

  // The NON-adaptive shape of the same three, so "adaptive" and "always adaptive" are distinguishable. A
  // fixture with only the adaptive case cannot tell the flag from a constant.
  const plain = createOrganic(graph, { tightness: 9 });
  assert.strictEqual(plain.getPhase(OrganicPhase.scatter)[0].opts.adaptive, false);
  assert.strictEqual(plain.getPhase(OrganicPhase.linkRelaxation)[0].opts.adaptive, false);
  assert.strictEqual(plain.getPhase(OrganicPhase.linkRelaxation)[0].opts.minGroupSize, 2,
    'and the default minGroupSize of 2 comes from ORGANIC_DEFAULTS.initializationOptions');
  const plainStrategy = plain.getPhase(OrganicPhase.pack)[0].layouts[0][0];
  assert.strictEqual(plainStrategy.opts.adaptive, false, 'a normal run packs with the circle strategy');
  assert.strictEqual(plainStrategy.opts.initialize, 1);
  assert.deepStrictEqual(plainStrategy.opts.iterations, { min: 10, max: 60 });
  // With no `scale` at all the attenuation defaults, rather than the wrapper being dropped.
  assert.deepStrictEqual(plain.getPhase(OrganicPhase.overlapRemoval)[0].opts.scale, { attenuation: 0 });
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
/**
 * A deterministic random source that actually VARIES. `constantRandom` above is enough for the blocks that
 * only need reproducibility, but the layout separates coincident nodes through jitter alone -- repulsion
 * cannot, as pinned in the `applyRepulsion` block -- so a constant source leaves every component stacked on
 * the origin after the pre-layout reset, and any assertion about the SHAPE of a component is then vacuous.
 */
const seededRandom = () => {
  let state = 1;
  return { next: () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; } };
};
/** Two disconnected paths, of six and three nodes: nine nodes, two components. */
const twoComponentGraph = () => {
  const vertices = {};
  const edges = [];
  for (let at = 0; at < 6; at++) {
    vertices[`a${at}`] = { id: `a${at}`, x: at * 12, y: 0, r: 5, lc: 2, dx: 0, dy: 0 };
    if (at) edges.push({ id: `ea${at}`, id1: `a${at - 1}`, id2: `a${at}` });
  }
  for (let at = 0; at < 3; at++) {
    vertices[`b${at}`] = { id: `b${at}`, x: 900 + at * 12, y: 900, r: 5, lc: 2, dx: 0, dy: 0 };
    if (at) edges.push({ id: `eb${at}`, id1: `b${at - 1}`, id2: `b${at}` });
  }
  return { vertices, edges };
};
/** Runs the driver to completion, collecting both event buses. Components of 3+ nodes complete on a timer. */
const driveToCompletion = (options) => {
  const fired = [];
  const legacy = [];
  const graph = twoComponentGraph();
  return new Promise((resolve) => {
    runOrganicComponents(
      { fire: (name, payload) => fired.push([name, payload]) },
      { trigger: (...args) => legacy.push(args) },
      graph, boxFor, options, seededRandom(),
      (...args) => resolve({ fired, legacy, graph, completion: args }),
    );
  });
};
{
  // THE PROGRESS ARITHMETIC, which is the one genuinely non-trivial thing this module does and which nothing
  // above could see: the blocks before this one all use components small enough that `runOrganicAsync`
  // short-circuits before reporting anything, so not one progress event was ever fired.
  //
  // Nine nodes in two components. `tidy` scales the whole phase down to `nodeCount / (nodeCount +
  // componentCount)` = 9/11, reserving the rest for packing.
  const tidy = await driveToCompletion({ tightness: 5, tidy: true });
  const loose = await driveToCompletion({ tightness: 5, tidy: false });

  assert.strictEqual(tidy.fired.length, 4, 'four progress reports across the two components');
  assert.deepStrictEqual(tidy.fired.map(([name]) => name), ['progress', 'progress', 'progress', 'progress']);
  assert.deepStrictEqual(tidy.fired.map(([, payload]) => payload.task), ['layout', 'layout', 'layout', 'layout'],
    'each carries the task name the UI filters on');
  // Both buses see the same numbers, in the same order, in the shapes each expects.
  assert.deepStrictEqual(tidy.legacy, tidy.fired.map(([, payload]) => ['progress', 'layout', payload.progress]),
    'the legacy bus gets positional arguments and the modern one a payload object');

  const tidyValues = tidy.fired.map(([, payload]) => payload.progress);
  const looseValues = loose.fired.map(([, payload]) => payload.progress);
  for (let at = 1; at < tidyValues.length; at++) {
    assert.ok(tidyValues[at] > tidyValues[at - 1], 'progress is strictly increasing');
  }
  assert.ok(tidyValues[0] > 0, 'starts above 0, i.e. progressStart really is 0');
  assert.ok(tidyValues[tidyValues.length - 1] < 9 / 11,
    'and stays inside the 9/11 the layout phase owns when packing will follow');
  assert.ok(looseValues[looseValues.length - 1] < 1, 'without tidy the whole range is the layout\'s');

  // THE DISCRIMINATING LAW: turning `tidy` off scales every single report by exactly 11/9, because the only
  // thing it changes is the end of the range. That ties `layoutShare`'s numerator, denominator and the
  // direction of the `tidy` ternary together in one statement -- and a monotone-and-bounded law cannot,
  // since any shrinking factor satisfies it.
  for (let at = 0; at < tidyValues.length; at++) {
    close(tidyValues[at] / looseValues[at], 9 / 11,
      'tidy scales the phase by nodeCount / (nodeCount + componentCount)', 1e-12);
  }
  // And the values themselves, pinned. The slices are cost-proportional -- `params[at].estTime /
  // totalEstimate` accumulated into a running cursor -- and no law available here can see the difference
  // between a correct cursor, a cursor that never advances, and a ratio computed upside down: all three
  // still produce an increasing sequence inside the bound.
  const pinned = [
    0.17602757831455115, 0.3520551566291023, 0.5280827349436535, 0.7041103132582046,
  ];
  for (let at = 0; at < pinned.length; at++) {
    close(tidyValues[at], pinned[at], `progress report ${at}`, 1e-12);
  }
}
{
  // Completion on a NON-empty graph reports `(vertices, {})`, by identity. The empty-graph block above checks
  // the same thing, but through a DIFFERENT call site: the zero-component branch calls `onComplete` directly,
  // while everything else goes through `finish`'s `report` closure. Only this one covers `report`.
  const run = await driveToCompletion({ tightness: 5 });
  assert.strictEqual(run.completion.length, 2, 'two arguments');
  assert.strictEqual(run.completion[0], run.graph.vertices, 'the vertices dictionary, by identity');
  assert.deepStrictEqual(run.completion[1], {}, 'and the empty options object second');
}
{
  // ORIENTATION IS PER COMPONENT, which is what makes each one settle into a reproducible pose. The law: the
  // node furthest from its component's centroid ends up on the POSITIVE X axis through that centroid. It holds
  // for both components at once, which is exactly what orienting the whole graph instead could not achieve --
  // one rotation cannot put the extreme node of two differently-shaped components on the axis together.
  const run = await driveToCompletion({ tightness: 5 });
  const furthestOffset = (ids) => {
    const points = ids.map(id => run.graph.vertices[id]);
    const centreX = points.reduce((total, p) => total + p.x, 0) / points.length;
    const centreY = points.reduce((total, p) => total + p.y, 0) / points.length;
    return points.reduce((best, p) => {
      const offset = [p.x - centreX, p.y - centreY];
      return Math.hypot(...offset) > Math.hypot(...best) ? offset : best;
    }, [0, 0]);
  };
  for (const ids of [['a0', 'a1', 'a2', 'a3', 'a4', 'a5'], ['b0', 'b1', 'b2']]) {
    const [dx, dy] = furthestOffset(ids);
    assert.ok(dx > 1, `${ids[0]}'s component: the furthest node is out along +x`);
    assert.ok(Math.abs(dy) < 1e-9, 'and exactly on the axis, not merely near it');
  }
  // Guard against the whole thing being vacuous: the components really were laid out, not left stacked.
  assert.ok(Math.hypot(...furthestOffset(['a0', 'a1', 'a2', 'a3', 'a4', 'a5'])) > 10,
    'the six-node component has real extent, so the orientation claim is about something');
}
{
  // `options.fixed || []`. With no `fixed` at all, `toArray(undefined)` is `[undefined]` -- a one-element list
  // whose single entry is the *string* "undefined" once it reaches the lookup. That is invisible for every
  // ordinary graph, and visible for exactly one: a graph containing a vertex whose id IS "undefined", which
  // would then be treated as pinned and left where it was.
  // (`toIdLookup` runs each id through `idWithoutSuffix`, which maps `undefined` to `null`, so the phantom
  // entry is keyed "null" -- checked below rather than assumed, since the whole assertion turns on the key.)
  assert.strictEqual(Object.keys(toIdLookup(undefined))[0], 'null',
    'the phantom pin `toArray(undefined)` would create is keyed "null"');
  const vertices = {
    null: { id: 'null', x: 400, y: 300, r: 5, lc: 1, dx: 0, dy: 0 },
    other: { id: 'other', x: -100, y: -100, r: 5, lc: 1, dx: 0, dy: 0 },
  };
  collapseUnpinnedToCentre({}, { vertices });
  assert.deepStrictEqual([vertices.null.x, vertices.null.y], [0, 0],
    'with no `fixed` list, NOTHING is pinned -- not even a node whose id collides with the phantom entry');
  assert.deepStrictEqual([vertices.other.x, vertices.other.y], [0, 0],
    'and the centroid stays at the origin rather than being dragged onto that node');
}
{
  // THREE COMPONENTS, and the reason for a third: with two, only the FIRST fires progress reports in the
  // fixture above, and a first component always starts at cursor 0. So `params[at].start = cursor` and
  // `cursor = stop` are both invisible there -- pinning the start to 0 or never advancing the cursor changes
  // nothing. Here components of 4, 5 and 6 nodes all report, and the second and third slices begin part-way
  // along the range.
  const sizes = [4, 5, 6];
  const vertices = {};
  const edges = [];
  sizes.forEach((size, component) => {
    for (let at = 0; at < size; at++) {
      vertices[`c${component}_${at}`] = {
        id: `c${component}_${at}`, x: component * 3000 + at * 12, y: component * 40, r: 5, lc: 2, dx: 0, dy: 0,
      };
      if (at) {
        edges.push({
          id: `c${component}e${at}`, id1: `c${component}_${at - 1}`, id2: `c${component}_${at}`,
        });
      }
    }
  });
  const drive = options => new Promise((resolve) => {
    const fired = [];
    runOrganicComponents(
      { fire: (_name, payload) => fired.push(payload.progress) }, recordingLegacyEvents(),
      { vertices: JSON.parse(JSON.stringify(vertices)), edges }, boxFor, options, seededRandom(),
      () => resolve(fired),
    );
  });
  const tidy = await drive({ tightness: 5, tidy: true });
  const loose = await drive({ tightness: 5, tidy: false });

  assert.strictEqual(tidy.length, 7, 'seven reports, spread across all three components');
  for (let at = 1; at < tidy.length; at++) {
    assert.ok(tidy[at] > tidy[at - 1], 'still strictly increasing ACROSS component boundaries');
  }
  // 15 nodes in 3 components, so the layout phase owns 15/18.
  for (let at = 0; at < tidy.length; at++) {
    close(tidy[at] / loose[at], 15 / 18, 'and every report scales with the tidy share', 1e-12);
  }
  assert.deepStrictEqual(tidy.map(value => value.toFixed(12)), [
    '0.058667993194', '0.179008077652', '0.264147366193',
    '0.445581256828', '0.559322178626', '0.673063100425', '0.786804022223',
  ], 'the cost-proportional slices, pinned: the jumps at 0.179->0.264 and 0.264->0.446 are the component '
     + 'boundaries, and a cursor that failed to advance would put every slice back at 0');
}
{
  // THE COMPONENT-COUNT YIELD. Between components the driver yields only if it has been running for more than
  // 16ms or has processed more than 1000 components back to back. Two-node components are the only ones that
  // reach that decision at all -- anything larger goes through `runOrganicAsync`'s own timers -- so this is
  // the only shape that can observe it, and the observable is whether completion is synchronous.
  const manyComponents = (count) => {
    const vertices = {};
    const edges = [];
    for (let at = 0; at < count; at++) {
      vertices[`p${at}`] = { id: `p${at}`, x: at * 500, y: 0, r: 5, lc: 1, dx: 0, dy: 0 };
      vertices[`q${at}`] = { id: `q${at}`, x: at * 500 + 7, y: 0, r: 5, lc: 1, dx: 0, dy: 0 };
      edges.push({ id: `pe${at}`, id1: `p${at}`, id2: `q${at}` });
    }
    return { vertices, edges };
  };
  const completesSynchronously = (count) => {
    let stillInCall = true;
    let synchronous = false;
    runOrganicComponents(
      recordingEvents(), recordingLegacyEvents(), manyComponents(count), boxFor,
      { tightness: 5 }, constantRandom(0.5), () => { synchronous = stillInCall; },
    );
    stillInCall = false;
    return synchronous;
  };
  assert.strictEqual(completesSynchronously(2), true,
    'two trivial components run inline: no timer round-trip is paid for cheap work');
  assert.strictEqual(completesSynchronously(1100), false,
    'past YIELD_AFTER_COMPONENTS the loop hands control back, so a huge graph of trivial components cannot '
    + 'block the event loop for its whole run');

  // THE TIME HALF OF THE SAME DECISION, and the 16ms threshold itself.
  //
  // The two assertions above can only see the component *count* half: 1100 two-node components take about
  // 5ms here, so the clock condition never fires and the threshold is unobservable -- 16 could be 0 or a
  // billion and "1100 components complete asynchronously" stays true. What was missing is not a bigger
  // fixture but a CLOCK. The module reads bare `Date.now` and bare `setTimeout`, both of which resolve to
  // globals at call time, so a test can supply both without touching `src/`.
  //
  // The fake clock advances 10ms on every read, which puts consecutive completions on either side of the
  // 16ms line: one completion since the last yield is 10ms (inline), two is 20ms (yield). That alternation
  // is what separates the threshold's value from the yield bookkeeping -- a driver that never resets
  // `lastYield` also yields, just on a different schedule.
  //
  // Recorded as an ordered script rather than a count, because the counts of some of these coincide.
  //
  // The 1100-component run above is still IN FLIGHT at this point -- that is what `false` meant -- and its
  // continuations would otherwise land inside the recorded script. Drained first.
  for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => { setTimeout(resolve, 0); });
  const script = [];
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  let clock = 0;
  try {
    Date.now = () => { clock += 10; script.push(`now:${clock}`); return clock; };
    globalThis.setTimeout = (fn, delay) => {
      script.push(`timer:${delay}`);
      return realSetTimeout(fn, delay);
    };
    await new Promise((resolve) => {
      runOrganicComponents(
        recordingEvents(), recordingLegacyEvents(), manyComponents(6), boxFor,
        { tightness: 5 }, constantRandom(0.5), () => resolve(),
      );
    });
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
  }
  // Six two-node components: `runOrganicAsync` completes each one inline (no timer of its own), so every
  // entry here belongs to the orchestrator. `now:10` is the initial `lastYield`; then completions 1..5 read
  // the clock in turn and the second and fourth of them cross the line.
  assert.deepStrictEqual(script, [
    'now:10',
    'now:20',
    'now:30', 'timer:0',
    'now:40',
    'now:50', 'timer:0',
    'now:60',
  ], 'the loop yields on completions 2 and 4 and runs 1, 3 and 5 inline -- 20ms is past the threshold and '
     + '10ms is not, and each yield rebases the clock so the count starts again from that completion');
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
// ============================================================ linkRelaxation: the constraint solver
/*
 * An earlier session recorded `LinkRelaxation.run` and `initializeContraints` -- and with them the internal
 * `pickGroupSeeds`, `findAnchors`, `spreadCoincident` and `applyConstraints` -- as UNREACHABLE from here, on
 * the grounds that `run` needs the full property bag the dispatcher builds. That is no longer true, and it
 * was never expensive: `buildLayoutProperties` is exported and builds the entire bag (position, radius,
 * degree, average neighbour degree, group, speed) from an `AnalysisGraph`, and `AnalysisGraph.staticGraph`
 * is exactly the `AdjacencyGraph` the solver wants. Eleven lines of harness, no doubles, and the whole
 * solver becomes observable. A mutation run over the module with the old coverage killed 10 of 137 mutants;
 * everything below exists because of the other 127.
 *
 * Two observation channels, both of real outputs rather than internals:
 *
 *   `layout.constraints`  after the first `run`: one plan per seeded group, carrying the group's SEED (as
 *                         `gid`, since the seed doubles as the group key), its chosen ROOT, its remaining
 *                         iteration budget, and every constraint as `{len, a, b, w}` in solve order.
 *   the vertex objects    `position2d` maps each item to itself, so `run` writes coordinates straight back
 *                         into the fixture -- which is how `spreadCoincident`, the leaf pull, the constraint
 *                         pass and the easing are observed.
 *
 * Exact values are pinned alongside the laws, and deliberately. Every law available at this level is
 * SCALE-FREE: "lengths are positive", "weights lie in (0,1]", "anchor constraints come longest-first",
 * "a bigger graph gets more iterations" are all satisfied by any multiple of the real arithmetic, and the
 * arithmetic here is a chain of multiplicative terms (`scaleFactor`, `avgRadius`, `separation`,
 * `sqrt(depth * base)`) that a law cannot separate. Where a comment says a value is pinned, the reason is
 * that the surrounding law could not tell the mutant from the original.
 */

/**
 * The `sizes` interface `buildLayoutProperties` reads. Every method HONOURS its `id` argument -- a sizer
 * that ignored it would make every per-node radius assertion below vacuous, since the whole point of the
 * unequal-radii fixtures is that `sizeOf(parent) + sizeOf(node)` is not `2 * sizeOf(anything)`.
 */
const relaxationSizes = (radii = {}) => {
  const radiusOf = id => (radii[id] === undefined ? 5 : radii[id]);
  return {
    box: id => ({ x1: -radiusOf(id), y1: -radiusOf(id), x2: radiusOf(id), y2: radiusOf(id) }),
    circle: id => ({ x: 0, y: 0, r: radiusOf(id) }),
    bodyRadius: radiusOf,
    legacyRadius: radiusOf,
  };
};

/**
 * A property bag over real vertex objects, plus the index -> id table needed to read the solver's output
 * back in fixture terms. `vertices` are mutated in place by `run`, which is the point.
 */
const relaxationBag = (vertices, edges, { radii, fixed } = {}) => {
  const state = buildAnalysisGraph(vertices, edges);
  const properties = buildLayoutProperties(state, relaxationSizes(radii), fixed);
  const idOf = {};
  vertices.forEach(v => { idOf[state.vertexMap.getUniqueInverse(v.id)] = v.id; });
  return { state, properties, idOf, vertices };
};

const relax = (bag, opts = {}, { previousState, runs = 1 } = {}) => {
  const layout = createLinkRelaxation(bag.state.staticGraph, opts);
  layout.initialize(bag.properties, previousState);
  for (let n = 0; n < runs; n++) layout.run(bag.properties);
  return layout;
};

/** The group plans, in fixture terms. `gid` is the group's SEED node, which is also its key. */
const planOf = (layout, idOf) => layout.constraints.map(group => ({
  seed: idOf[group.gid],
  root: idOf[group.root],
  iterations: group.iterations,
  constraints: group.constraints.map(
    c => `${idOf[c.a]}->${idOf[c.b]} len=${c.len.toFixed(6)} w=${c.w.toFixed(6)}`),
}));

const positionsOf = bag => bag.vertices.map(v => `${v.id} ${v.x.toFixed(6)} ${v.y.toFixed(6)}`);

/** Row 2 of `xysOrigin` is the per-node speed the run resolved, which is what an adaptive pass computes. */
const resolvedSpeeds = (layout, bag) => bag.vertices.map(
  v => [v.id, layout.xysOrigin.get(2, bag.state.vertexMap.getUniqueInverse(v.id))]);

/**
 * Injects the real `@@vAdaptive` / `@@eAdaptive` maps, built the way `AdaptiveProxy` builds them:
 * `buildLabelMapping(newLabels, oldLabels)`, giving the previous index for a surviving node and the map's
 * `emptyValue` (-1) for a new one.
 */
const withAdaptiveMaps = (previous, current) => {
  current.properties[LayoutProperty.vAdaptive] =
    buildLabelMapping(current.state.vertexMap, previous.state.vertexMap);
  current.properties[LayoutProperty.eAdaptive] =
    buildLabelMapping(current.state.edgeMap, previous.state.edgeMap);
  return current;
};

/** A hub `c` with three leaves, one of which carries a tail: enough for anchors, a root and leaf pulls. */
const starTailVertices = () => [
  { id: 'c', x: 0, y: 0 }, { id: 'a', x: 30, y: 0 }, { id: 'b', x: 0, y: 30 },
  { id: 'd', x: -30, y: 0 }, { id: 'e', x: -60, y: 0 },
];
const starTailEdges = [
  { id: 'e0', id1: 'c', id2: 'a' }, { id: 'e1', id1: 'c', id2: 'b' },
  { id: 'e2', id1: 'c', id2: 'd' }, { id: 'e3', id1: 'd', id2: 'e' },
];

{
  // THE REFERENCE PLAN. Uniform radii, default options, one connected group, one pass.
  const bag = relaxationBag(starTailVertices(), starTailEdges);
  const layout = relax(bag);
  const plans = planOf(layout, bag.idOf);

  assert.strictEqual(plans.length, 1, 'one plan per seeded group');
  assert.deepStrictEqual(plans, [{
    seed: 'c',
    root: 'c',
    iterations: 9,
    constraints: [
      // Anchor constraints: weight ANCHOR_CONSTRAINT_WEIGHT, longest first.
      'e->c len=37.869365 w=0.170000',
      'b->d len=37.869365 w=0.170000',
      'a->d len=37.869365 w=0.170000',
      // Tree constraints, appended after the sort, walking out from the root.
      'c->a len=12.882298 w=0.788675',
      'c->b len=14.077616 w=0.788675',
      'c->d len=16.174748 w=0.642229',
      'd->e len=14.994816 w=0.853553',
    ],
  }], 'the whole constraint set, pinned: every law here is scale-free (see the section note)');

  // And the positions the pass produced, which is where `spreadCoincident`, the leaf pull, `applyConstraints`
  // and the easing all land. Pinned for the same reason -- and note `b`/`e`/`d` moved off the axis, which is
  // `spreadCoincident` firing on the SIGNED test, pinned in its own block below.
  assert.deepStrictEqual(positionsOf(bag), [
    'c -3.711399 0.000000',
    'a 16.214167 0.000000',
    'b -1.961201 20.041879',
    'd -21.827595 3.475027',
    'e -40.119384 1.796692',
  ], 'one relaxation pass, pinned');

  // LAWS, stated separately so a future change shows up as a broken law and not only as a broken number.
  const all = layout.constraints[0].constraints;
  const anchors = all.filter(c => c.w === 0.17);
  assert.strictEqual(anchors.length, 3, 'three anchor constraints carry the anchor weight verbatim');
  for (let at = 1; at < anchors.length; at++) {
    assert.ok(anchors[at].len <= anchors[at - 1].len,
      'anchor constraints are sorted DESCENDING by length, so large-scale structure settles first');
  }
  for (const c of all) {
    assert.ok(c.len > 0, 'every target length is positive');
    assert.ok(c.w > 0 && c.w <= 1, 'and every weight is a usable fraction');
    assert.notStrictEqual(c.a, c.b, 'no constraint is between a node and itself');
  }
  // Tree weights are the mean of the two endpoints' inverse-root degrees. `c` has degree 3 and its leaves
  // degree 1, so 0.5 * (1/sqrt(3) + 1) = 0.788675 -- checked against the formula rather than transcribed,
  // because that is the part the pinned string cannot explain.
  close(0.5 * (1 / Math.sqrt(3) + 1), 0.7886751345948129, 'hub-to-leaf tree weight', 1e-12);
  close(0.5 * (1 / Math.sqrt(3) + 1 / Math.sqrt(2)), 0.6422285251880866, 'hub-to-degree-2 tree weight', 1e-12);
}
{
  // The ITERATION BUDGET, and it is a budget rather than a flag. `iterationsFor` floors at 10, so a small
  // group gets exactly 10 and shows 9 after one pass; a 24-node path reaches 20 and shows 19. Both sides of
  // the `Math.max(10, ...)` are therefore exercised, which a single fixture cannot do.
  const small = relaxationBag(starTailVertices(), starTailEdges);
  assert.strictEqual(relax(small).constraints[0].iterations, 9, 'the floor of 10, less the pass just run');

  const bigVertices = [];
  const bigEdges = [];
  for (let at = 0; at < 24; at++) bigVertices.push({ id: `b${at}`, x: (at % 6) * 40, y: Math.floor(at / 6) * 40 });
  for (let at = 1; at < 24; at++) bigEdges.push({ id: `be${at}`, id1: `b${at - 1}`, id2: `b${at}` });
  const big = relaxationBag(bigVertices, bigEdges);
  const bigLayout = relax(big);
  const bigPlan = planOf(bigLayout, big.idOf)[0];
  assert.strictEqual(bigPlan.iterations, 19, 'a 24-node path is above the floor: 20 iterations, 19 left');
  assert.strictEqual(bigPlan.seed, 'b8', 'and its seed and root are pinned too, since both are computed');
  assert.strictEqual(bigPlan.root, 'b12');
  // The progress counter is sized by the LARGEST group's budget, so it is a fraction and not a flag.
  close(bigLayout.progress(), 0.05, 'one pass of twenty', 1e-12);
  close(relax(relaxationBag(starTailVertices(), starTailEdges)).progress(), 0.1, 'one pass of ten', 1e-12);
}
{
  // The budget is SPENT, one iteration per pass, and a group whose budget runs out is REMOVED from the list.
  // That is what `this.constraints.length -= removeInPlace(...)` does, and it is the only thing that ever
  // terminates the layout.
  const bag = relaxationBag(starTailVertices(), starTailEdges);
  const layout = relax(bag, {}, { runs: 2 });
  assert.strictEqual(layout.constraints[0].iterations, 8, 'two passes, two iterations spent');
  close(layout.progress(), 0.2, 'and progress tracks them', 1e-12);
  // The second pass moved things again rather than being a no-op, which is what makes it a solver.
  assert.deepStrictEqual(positionsOf(bag), [
    'c -5.593206 0.092865',
    'a 11.816706 0.045739',
    'b -2.995597 17.926867',
    'd -20.858240 3.263736',
    'e -38.301607 2.796176',
  ], 'the second pass is a real second pass');

  const exhausted = relaxationBag(starTailVertices(), starTailEdges);
  const done = relax(exhausted, {}, { runs: 10 });
  assert.strictEqual(done.constraints.length, 0, 'after ten passes the group has dropped out');
  assert.strictEqual(done.progress(), 1, 'and progress reads exactly 1');
  // Running past exhaustion must not throw or resurrect the group -- `run` is polled by the phased sequence
  // until it advances, so it is called at least once more than strictly needed.
  assert.doesNotThrow(() => done.run(exhausted.properties));
  assert.strictEqual(done.constraints.length, 0);
}
{
  // PINNED ENDPOINTS. Two fixed nodes 500 apart, already further apart than they need to be, KEEP their
  // separation: the target length is the straight-line distance verbatim, not a derived one. That is the
  // `bothPinned && straight > touching` branch, and 500.000000 is the whole point -- a derived length here
  // would drag two user-placed nodes together.
  const bag = relaxationBag([
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 500, y: 0 },
    { id: 'c', x: 250, y: 40 }, { id: 'd', x: 250, y: -40 },
  ], [
    { id: 'x0', id1: 'a', id2: 'b' }, { id: 'x1', id1: 'a', id2: 'c' },
    { id: 'x2', id1: 'b', id2: 'c' }, { id: 'x3', id1: 'a', id2: 'd' },
    { id: 'x4', id1: 'b', id2: 'd' },
  ], { fixed: { nodeIds: ['a', 'b'] } });
  const layout = relax(bag);

  assert.deepStrictEqual(resolvedSpeeds(layout, bag), [['a', 0], ['b', 0], ['c', 1], ['d', 1]],
    'pinning arrives as zero speed, which is what `bothPinned` tests');
  assert.deepStrictEqual(planOf(layout, bag.idOf), [{
    seed: 'a',
    root: 'a',
    iterations: 9,
    constraints: [
      'a->b len=500.000000 w=0.577350',
      'a->c len=19.043861 w=0.642229',
      'a->d len=21.077200 w=0.642229',
      'b->c len=19.043861 w=0.642229',
      'b->d len=21.077200 w=0.642229',
    ],
  }], 'the pinned pair keeps its 500 units exactly; the free nodes get derived lengths');
  // And a zero speed means the easing pulls the node all the way back, so a pinned node never moves at all.
  assert.deepStrictEqual(positionsOf(bag), [
    'a 0.000000 0.000000',
    'b 500.000000 0.000000',
    'c 345.214779 6.309477',
    'd 345.890971 -5.331753',
  ], 'pinned nodes are exactly where the caller put them');
}
{
  // UNEQUAL RADII. Two bodies of equal radius make `sizeOf(parent)` and `sizeOf(node)` interchangeable in
  // `touching`, and make `avgRadius` equal to every individual radius, so the reference fixture above cannot
  // see which of the two a length was derived from. Five distinct radii, and the geometric mean that
  // `avgRadius` is, differ from every one of them.
  const radii = { c: 20, a: 3, b: 8, d: 12, e: 5 };
  const bag = relaxationBag(starTailVertices(), starTailEdges, { radii });
  const layout = relax(bag);
  assert.deepStrictEqual(planOf(layout, bag.idOf), [{
    seed: 'c',
    root: 'c',
    iterations: 9,
    constraints: [
      'b->d len=94.646351 w=0.170000',
      'a->d len=89.648079 w=0.170000',
      'e->c len=83.650152 w=0.170000',
      'c->a len=27.491588 w=0.788675',
      'c->b len=34.353629 w=0.788675',
      'c->d len=41.622145 w=0.642229',
      'd->e len=24.787551 w=0.853553',
    ],
  }], 'lengths with five distinct radii, pinned');
  // The three anchor lengths are now DISTINCT, where with uniform radii they were all equal -- so this
  // fixture is also the one that can see the anchor sort doing anything at all.
  const anchorLengths = layout.constraints[0].constraints.filter(c => c.w === 0.17).map(c => c.len);
  assert.strictEqual(new Set(anchorLengths).size, 3, 'three different anchor lengths');
  assert.deepStrictEqual(anchorLengths, [...anchorLengths].sort((l, r) => r - l),
    'and they are in descending order, which the uniform fixture could not distinguish from any order');
  // Weights depend only on degree, so they are unchanged by the radii -- the two inputs are separable.
  assert.deepStrictEqual(
    layout.constraints[0].constraints.map(c => c.w.toFixed(6)),
    ['0.170000', '0.170000', '0.170000', '0.788675', '0.788675', '0.642229', '0.853553'],
    'weights are a function of degree alone, not of size',
  );
}
{
  // `scaleRatio`, both halves, as a differential against the reference plan. `base` enters the anchor lengths
  // as `sqrt(depth * base)` and NOT the tree lengths at depth-1 edges, and `attenuation` enters `scaleFactor`
  // and so scales everything. Asserted as ratios AND as one pinned number, because a ratio law alone cannot
  // see the `0.33 +` offset in `scaleFactor`.
  const lengthsFor = scaleRatio => {
    const bag = relaxationBag(starTailVertices(), starTailEdges);
    return relax(bag, { scaleRatio }).constraints[0].constraints.map(c => c.len);
  };
  const reference = lengthsFor({ base: 1, attenuation: 0 });
  const quadrupleBase = lengthsFor({ base: 4, attenuation: 0 });
  close(quadrupleBase[0] / reference[0], 2, 'four times the base doubles an anchor length: sqrt(depth*base)', 1e-9);
  assert.deepStrictEqual(quadrupleBase.slice(3), reference.slice(3),
    'while the tree lengths are untouched, since their accumulator carries no `base` term');

  const attenuated = lengthsFor({ base: 1, attenuation: 2 });
  for (let at = 0; at < reference.length; at++) {
    assert.ok(attenuated[at] < reference[at], 'attenuation shrinks every length, anchor and tree alike');
  }
  // `scaleFactor` is `0.33 + 3 ** (-attenuation - 0.365)`, so attenuation 2 gives 0.33 + 3**-2.365 = 0.4038...
  // The RATIO of the two scale factors is what the lengths scale by; pinned so the `0.33` offset, the base 3
  // and the -0.365 exponent are each load-bearing rather than merely "some shrinking factor".
  close(attenuated[3] / reference[3], (0.33 + 3 ** -2.365) / (0.33 + 3 ** -0.365),
    'and by exactly the ratio of the two scale factors', 1e-9);
}
{
  // COINCIDENT ENDPOINTS. Four nodes stacked on one point: without `spreadCoincident` a constraint between
  // them has no direction to act along and the group can never separate. Pinned as positions because the
  // fan-out is the observable, and pinned exactly because "they are no longer coincident" is satisfied by any
  // nudge at all -- including one with the wrong angle step, the wrong sign or the wrong reach.
  const bag = relaxationBag([
    { id: 'p', x: 10, y: 10 }, { id: 'q', x: 10, y: 10 },
    { id: 'r', x: 10, y: 10 }, { id: 's', x: 10, y: 10 },
  ], [
    { id: 'f0', id1: 'p', id2: 'q' }, { id: 'f1', id1: 'q', id2: 'r' }, { id: 'f2', id1: 'r', id2: 's' },
  ]);
  const layout = relax(bag);
  assert.deepStrictEqual(planOf(layout, bag.idOf), [{
    // All four score 0, so the strict comparison keeps the first: the seed is `p`, while the root is
    // re-derived as `q`.
    seed: 'p',
    root: 'q',
    iterations: 9,
    constraints: [
      's->q len=36.200689 w=0.170000',
      'p->r len=36.200689 w=0.170000',
      'q->p len=13.530856 w=0.853553',
      'q->r len=14.994816 w=0.707107',
      'r->s len=14.994816 w=0.853553',
    ],
  }], 'a fully coincident group still produces a well-formed plan');
  assert.deepStrictEqual(positionsOf(bag), [
    'p 10.000000 15.580944',
    'q 10.000000 0.862966',
    'r -1.549190 6.056915',
    's 7.498499 18.938504',
  ], 'and the fan-out, pinned');
  // The law the numbers are there to protect: no two nodes are still on top of each other.
  const seen = new Set(bag.vertices.map(v => `${v.x},${v.y}`));
  assert.strictEqual(seen.size, 4, 'every node ended up somewhere different');
}
{
  // DEFECT PINNED, and it is the one this suite previously recorded in a comment because it could not reach
  // the code. `spreadCoincident`'s test is `b.x - a.x <= EPSILON && b.y - a.y <= EPSILON` -- SIGNED
  // differences, not absolute ones. So any `b` below AND left of `a` satisfies it however far away it is, and
  // is nudged as though the two were stacked. Here every constraint's `b` is 565 units down-left of its `a`,
  // and the whole group is dragged hundreds of units by a routine that is only supposed to break ties between
  // stacked nodes.
  const bag = relaxationBag([
    { id: 'top', x: 0, y: 0 }, { id: 'lo1', x: -400, y: -400 },
    { id: 'lo2', x: -800, y: -800 }, { id: 'lo3', x: -1200, y: -1200 },
  ], [
    { id: 'y0', id1: 'top', id2: 'lo1' }, { id: 'y1', id1: 'lo1', id2: 'lo2' },
    { id: 'y2', id1: 'lo2', id2: 'lo3' },
  ]);
  relax(bag);
  assert.deepStrictEqual(positionsOf(bag), [
    'top -444.016563 -444.670159',
    'lo1 -531.275124 -532.054658',
    'lo2 -580.101354 -576.864503',
    'lo3 -679.542693 -677.589683',
  ], 'PRESERVED ARTIFACT: distant down-left pairs are nudged as though coincident');
  // Stated as the property, so the intent is not lost in the numbers: `top` started at the origin and was
  // moved 628 units by a pass whose constraints ask for lengths of at most 36.
  assert.ok(Math.hypot(bag.vertices[0].x, bag.vertices[0].y) > 600,
    'a node 565 units from its partner was displaced as far as a coincident one would be');
}
{
  // DEFECT PINNED: `pickGroupSeeds` minimises `((cx - x) * (cy - y)) ** 2` -- the PRODUCT of the centroid
  // offsets squared, not the sum of their squares. Suspected corruption, preserved (GAPS.md §2), and now
  // assertable rather than merely recorded.
  //
  // The fixture is chosen so that the artifact and every plausible repair pick DIFFERENT nodes. Centroid is
  // (-23, -6.2); the product rule picks `q3`, the sum-of-squares repair picks `q0`, dropping the square picks
  // the most negative product, an unweighted centroid picks another node again, and reading `x` for `y` in the
  // centroid picks another. A fixture where they agreed would leave all five interchangeable.
  const seedVertices = [
    { id: 'q0', x: -13, y: 22 }, { id: 'q1', x: -31, y: 26 }, { id: 'q2', x: -18, y: -49 },
    { id: 'q3', x: -25, y: -93 }, { id: 'q4', x: -28, y: 63 },
  ];
  const seedEdges = [
    { id: 's0', id1: 'q0', id2: 'q1' }, { id: 's1', id1: 'q1', id2: 'q2' },
    { id: 's2', id1: 'q2', id2: 'q3' }, { id: 's3', id1: 'q3', id2: 'q4' },
    { id: 's4', id1: 'q4', id2: 'q0' },
  ];
  const bag = relaxationBag(seedVertices.map(v => ({ ...v })), seedEdges);
  const layout = relax(bag);
  const plan = planOf(layout, bag.idOf)[0];
  assert.strictEqual(plan.seed, 'q3',
    'PRESERVED ARTIFACT: the seed is the product-minimiser, not the node nearest the centroid');
  // Spelled out, so the assertion above cannot be "corrected" by reading the expected value off the code.
  const centroidX = seedVertices.reduce((total, v) => total + v.x / seedVertices.length, 0);
  const centroidY = seedVertices.reduce((total, v) => total + v.y / seedVertices.length, 0);
  const nearest = seedVertices.reduce((best, v) =>
    ((centroidX - v.x) ** 2 + (centroidY - v.y) ** 2) < ((centroidX - best.x) ** 2 + (centroidY - best.y) ** 2)
      ? v : best);
  assert.strictEqual(nearest.id, 'q0', 'the node actually nearest the centroid is q0, and it is NOT the seed');
  // The seed is also the group key, so the whole plan hangs off it.
  assert.strictEqual(plan.root, 'q4', 'the root is then re-derived from accumulated path length');
  assert.deepStrictEqual(plan.constraints, [
    'q0->q2 len=36.200689 w=0.170000',
    'q0->q3 len=36.200689 w=0.170000',
    'q3->q1 len=36.200689 w=0.170000',
    'q3->q0 len=36.200689 w=0.170000',
    'q4->q3 len=13.530856 w=0.707107',
    'q4->q0 len=14.994816 w=0.707107',
    'q3->q2 len=13.530856 w=0.707107',
    'q0->q1 len=13.530856 w=0.707107',
    'q2->q1 len=13.530856 w=0.707107',
  ], 'and the constraint set that follows from that seed');
}
{
  // The seed comparison is STRICT (`score < bestScore`), so the FIRST of several equally good candidates
  // wins. A symmetric fixture is the only input that can tell `<` from `<=`: here `v1` and `v2` both sit
  // exactly on the vertical line through the centroid and both score 0, and every asymmetric fixture in this
  // file is satisfied by either form.
  const bag = relaxationBag([
    { id: 'v1', x: 0, y: 100 }, { id: 'v2', x: 0, y: -100 },
    { id: 'h1', x: 50, y: 0 }, { id: 'h2', x: -50, y: 0 },
  ], [
    { id: 't0', id1: 'v1', id2: 'h1' }, { id: 't1', id1: 'h1', id2: 'v2' },
    { id: 't2', id1: 'v2', id2: 'h2' }, { id: 't3', id1: 'h2', id2: 'v1' },
  ]);
  const plan = planOf(relax(bag), bag.idOf)[0];
  assert.strictEqual(plan.seed, 'v1', 'the first zero-scoring candidate wins, not the last');
  assert.strictEqual(plan.root, 'h1');
}
{
  // `minGroupSize` is a floor, tested with `<`. A component of exactly 2 is seeded at the default of 2; the
  // same component is dropped at 3; and an isolated node is never seeded at all, which is why the reference
  // fixtures never contain one.
  const vertices = [{ id: 'u', x: 0, y: 0 }, { id: 'v', x: 10, y: 0 }, { id: 'w', x: 400, y: 400 }];
  const edges = [{ id: 'g0', id1: 'u', id2: 'v' }];

  const atTwo = relaxationBag(vertices.map(v => ({ ...v })), edges);
  const twoPlans = planOf(relax(atTwo), atTwo.idOf);
  assert.deepStrictEqual(twoPlans, [{
    seed: 'u', root: 'u', iterations: 9, constraints: ['u->v len=14.994816 w=1.000000'],
  }], 'a component of exactly minGroupSize IS seeded, and the lone node is not');

  const atThree = relaxationBag(vertices.map(v => ({ ...v })), edges);
  const three = relax(atThree, { minGroupSize: 3 });
  assert.strictEqual(three.constraints.length, 0, 'raised to 3, the same component is skipped');
  assert.strictEqual(three.progress(), 1, 'and a run with nothing to do is immediately complete');
  // Nothing moved, which is the difference between "skipped" and "solved trivially".
  assert.deepStrictEqual(positionsOf(atThree),
    ['u 0.000000 0.000000', 'v 10.000000 0.000000', 'w 400.000000 400.000000'],
    'a skipped group is left exactly as it was');
}
{
  // A single node and an empty graph: neither is seeded, neither throws, and neither moves.
  const single = relaxationBag([{ id: 'only', x: 5, y: 5 }], []);
  const layout = relax(single);
  assert.strictEqual(layout.constraints.length, 0, 'one node is below any group size');
  assert.strictEqual(layout.progress(), 1);
  assert.deepStrictEqual(positionsOf(single), ['only 5.000000 5.000000'], 'and it is not moved');

  const empty = relaxationBag([], []);
  assert.doesNotThrow(() => relax(empty), 'an empty graph is a no-op rather than a throw');
}
{
  // THE ADAPTIVE PASS. Run 1 lays out a path a-b-c-d. Run 2 adds a new node `x` joined to `a` and removes the
  // b-c edge, splitting the path in two. The maps are the real `buildLabelMapping` output and the previous
  // state is run 1's real degree property, so this is the shape `AdaptiveProxy` produces.
  //
  // The resolved speeds are where every branch of `adaptiveSpeedsAndSeeds` shows up at once, and they are all
  // DIFFERENT values, which is the point -- a fixture where they collapsed to one number would leave the
  // branches interchangeable:
  //   a  0.5   unchanged degree, so settled at 0.25, then LIFTED to 0.5 as the endpoint of a new edge
  //   b  1     lost the b-c edge: previous degree 2 > current 1, so its old position is no longer justified
  //   c  1     the same, from the other end
  //   d  0.25  untouched, so damped to SETTLED_SPEED
  //   x  1     new, so free
  const previous = relaxationBag([
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 0 }, { id: 'c', x: 40, y: 0 }, { id: 'd', x: 60, y: 0 },
  ], [
    { id: 'p1', id1: 'a', id2: 'b' }, { id: 'p2', id1: 'b', id2: 'c' }, { id: 'p3', id1: 'c', id2: 'd' },
  ]);
  const current = withAdaptiveMaps(previous, relaxationBag([
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 0 }, { id: 'c', x: 40, y: 0 },
    { id: 'd', x: 60, y: 0 }, { id: 'x', x: 0, y: 25 },
  ], [
    { id: 'p1', id1: 'a', id2: 'b' }, { id: 'p3', id1: 'c', id2: 'd' }, { id: 'nx', id1: 'a', id2: 'x' },
  ]));

  // The map itself, checked before anything is asserted through it: a surviving node maps to its OLD index and
  // a new one to `emptyValue`. A map that returned `emptyValue` for everything would make every node look new
  // and quietly turn the assertions below into a test of nothing.
  const vAdaptive = current.properties[LayoutProperty.vAdaptive];
  const indexIn = (bag, id) => bag.state.vertexMap.getUniqueInverse(id);
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.strictEqual(vAdaptive.get(indexIn(current, id)), indexIn(previous, id),
      `${id} survives and maps to its previous index`);
  }
  assert.strictEqual(vAdaptive.get(indexIn(current, 'x')), vAdaptive.emptyValue, 'x is new');

  const layout = relax(current, { adaptive: true },
    { previousState: previous.properties[LayoutProperty.degree] });
  assert.deepStrictEqual(resolvedSpeeds(layout, current),
    [['a', 0.5], ['b', 1], ['c', 1], ['d', 0.25], ['x', 1]],
    'four distinct speeds, one per branch of the adaptive rule');

  // Seeds come from the speeds now, not from `pickGroupSeeds`: the FIRST node in each group whose speed
  // exceeds SETTLED_SPEED. Both groups get one, and the split really did produce two.
  assert.deepStrictEqual(planOf(layout, current.idOf), [
    {
      seed: 'a', root: 'a', iterations: 9,
      constraints: ['a->b len=13.530856 w=0.853553', 'a->x len=14.994816 w=0.853553'],
    },
    {
      seed: 'c', root: 'c', iterations: 9,
      constraints: ['c->d len=14.994816 w=1.000000'],
    },
  ], 'one plan per surviving component, seeded from the adaptive speeds');

  // The easing is by each node's OWN speed, so a settled node barely moves and a free one moves fully.
  assert.deepStrictEqual(positionsOf(current), [
    'a 0.000000 0.000000',
    'b 16.308823 0.000000',
    'c 40.000000 0.000000',
    'd 58.748704 0.000000',
    'x 0.000000 18.290624',
  ], 'positions after one adaptive pass');
}
{
  // `adaptive` WITHOUT previous state is the first pass of an incremental run, and it takes the other branch:
  // seeds come from `pickGroupSeeds`, and a group whose `fastStress` is already below the threshold is skipped
  // entirely. The star fixture is below the default 0.33, so nothing is laid out at all.
  const settled = relaxationBag(starTailVertices(), starTailEdges);
  const skipped = relax(settled, { adaptive: true });
  assert.strictEqual(skipped.constraints.length, 0,
    'a group already well laid out is left alone on the first adaptive pass');
  assert.deepStrictEqual(positionsOf(settled), [
    'c 0.000000 0.000000', 'a 30.000000 0.000000', 'b 0.000000 30.000000',
    'd -30.000000 0.000000', 'e -60.000000 0.000000',
  ], 'and not one node moved');

  // The threshold is what decides that, not the adaptive flag: with the threshold at 0 no group can be below
  // it, so the same graph is solved. Both directions asserted, since "adaptive skips everything" and
  // "the threshold is compared the right way round" are different claims.
  const forced = relaxationBag(starTailVertices(), starTailEdges);
  const built = relax(forced, { adaptive: true, adaptiveStressThreshold: 0 });
  assert.strictEqual(built.constraints.length, 1, 'threshold 0 skips nothing');
  assert.deepStrictEqual(planOf(built, forced.idOf)[0].constraints, [
    'e->c len=37.869365 w=0.170000',
    'b->d len=37.869365 w=0.170000',
    'a->d len=37.869365 w=0.170000',
    'c->a len=12.882298 w=0.788675',
    'c->b len=14.077616 w=0.788675',
    'c->d len=16.174748 w=0.642229',
    'd->e len=14.994816 w=0.853553',
  ], 'and the plan is the same one the non-adaptive run builds');

  // A NON-adaptive run never consults the stress at all, which is why the reference fixture at the top of
  // this section produces a plan for the very same graph.
  const plain = relaxationBag(starTailVertices(), starTailEdges);
  assert.strictEqual(relax(plain).constraints.length, 1, 'the skip is gated on `opts.adaptive`');
}
{
  // `iterationsFor` AS ITS FORMULA, over seven group sizes, rather than as a transcribed number. On a path
  // graph `maxReach` is the diameter -- the anchors land at the two ends -- and `totalSpeed` is the node
  // count when nothing is pinned, so the whole expression is independently computable:
  //
  //     max(10, ceil(sqrt(13 * maxReach) + log(1 + 0.25 * totalSpeed)))
  //
  // A single size cannot pin this: the `13`, the `0.25`, the `1 +`, the argument order and `ceil` versus
  // `floor` each only shift the result on some sizes, because everything is inside a ceiling. Seven sizes
  // from 8 to 40 pin all of them, and the ones below 8 are held by the floor-of-10 fixture above.
  const pathOf = count => {
    const vertices = Array.from({ length: count },
      (_, at) => ({ id: `p${at}`, x: at * 37, y: (at % 3) * 21 }));
    const edges = Array.from({ length: count - 1 },
      (_, at) => ({ id: `pe${at}`, id1: `p${at}`, id2: `p${at + 1}` }));
    return relaxationBag(vertices, edges);
  };
  for (const count of [8, 9, 10, 12, 16, 24, 40]) {
    const bag = pathOf(count);
    const plan = planOf(relax(bag), bag.idOf)[0];
    const formula = Math.max(10, Math.ceil(Math.sqrt(13 * (count - 1)) + Math.log(1 + 0.25 * count))) - 1;
    assert.strictEqual(plan.iterations, formula,
      `a path of ${count} gets ${formula + 1} iterations, one already spent`);
  }
  // Sanity: the sizes chosen really do span the interesting range, rather than all landing on the floor.
  assert.deepStrictEqual(
    [8, 40].map(count => planOf(relax(pathOf(count)), pathOf(count).idOf)[0].iterations), [10, 24],
    'the smallest of them is just above the floor of 10 and the largest well clear of it');
  // The seed and the anchor count for one of those sizes, pinned: they are what `pickGroupSeeds` and
  // `findAnchors` decide between them, and the iteration formula above is blind to both.
  const ten = pathOf(10);
  const tenPlan = planOf(relax(ten), ten.idOf)[0];
  assert.strictEqual(tenPlan.seed, 'p4', 'the product-minimiser of a ten-path');
  assert.strictEqual(tenPlan.root, 'p4');
  assert.strictEqual(tenPlan.constraints.filter(c => c.endsWith('0.170000')).length, 29,
    '29 anchor constraints; the tree walk contributes the other 9, one per edge');
  assert.strictEqual(tenPlan.constraints.length, 38);
}
{
  // `findAnchors`' stopping rule is `depth < minReach && round >= 0`, and the `round >= 0` half is what stops
  // the SEEDING round (-1) from being able to break. A nine-node path with its first two nodes pinned is one
  // of the few shapes where the seeding round's candidate is shallower than `minReach`: without the round
  // guard the anchor list comes back EMPTY and every long-range constraint disappears.
  const vertices = Array.from({ length: 9 }, (_, at) => ({ id: `p${at}`, x: at * 37, y: (at % 3) * 21 }));
  const edges = Array.from({ length: 8 },
    (_, at) => ({ id: `pe${at}`, id1: `p${at}`, id2: `p${at + 1}` }));
  const bag = relaxationBag(vertices, edges, { fixed: { nodeIds: ['p0', 'p1'] } });
  const layout = relax(bag);
  assert.deepStrictEqual(planOf(layout, bag.idOf), [{
    seed: 'p1',
    root: 'p1',
    iterations: 9,
    constraints: [
      // Six anchor constraints, all from p0 -- one anchor, found on the seeding round.
      'p0->p7 len=229.643014 w=0.170000',
      'p0->p6 len=189.970463 w=0.170000',
      'p0->p5 len=153.240809 w=0.170000',
      'p0->p4 len=119.711381 w=0.170000',
      'p0->p3 len=89.721749 w=0.170000',
      'p0->p2 len=63.749967 w=0.170000',
      // p0 and p1 are both pinned and already 42.5 apart, so their tree constraint keeps that distance.
      'p1->p0 len=42.544095 w=0.853553',
      'p1->p2 len=14.994816 w=0.707107',
      'p2->p3 len=14.994816 w=0.707107',
      'p3->p4 len=14.994816 w=0.707107',
      'p4->p5 len=14.994816 w=0.707107',
      'p5->p6 len=14.994816 w=0.707107',
      'p6->p7 len=14.994816 w=0.707107',
      'p7->p8 len=14.994816 w=0.853553',
    ],
  }], 'the seeding round always contributes an anchor, however shallow its candidate');
  assert.ok(layout.constraints[0].constraints.some(c => c.w === 0.17),
    'stated as the property: the long-range constraints exist at all');
}
{
  // PINNED ANCHORS. `bothPinned && straight > touching` appears TWICE -- once in the anchor loop and once in
  // the tree walk -- and every fixture above with pinned nodes reaches only the tree one, because a pinned
  // pair has to be an anchor/reached pair for the first. A six-node path with alternate nodes pinned reaches
  // both, and the six anchor lengths below are straight-line distances rather than derived ones.
  const vertices = Array.from({ length: 6 }, (_, at) => ({ id: `p${at}`, x: at * 37, y: (at % 3) * 21 }));
  const edges = Array.from({ length: 5 },
    (_, at) => ({ id: `pe${at}`, id1: `p${at}`, id2: `p${at + 1}` }));

  const alternate = relaxationBag(vertices.map(v => ({ ...v })), edges,
    { fixed: { nodeIds: ['p0', 'p2', 'p4'] } });
  const layout = relax(alternate);
  assert.deepStrictEqual(resolvedSpeeds(layout, alternate),
    [['p0', 0], ['p1', 1], ['p2', 0], ['p3', 1], ['p4', 0], ['p5', 1]],
    'three pinned, three free, so `bothPinned` is true for some anchor pairs and false for others');
  assert.deepStrictEqual(planOf(layout, alternate.idOf), [{
    seed: 'p1',
    root: 'p1',
    iterations: 9,
    constraints: [
      'p0->p4 len=149.482440 w=0.170000',
      'p0->p3 len=111.059972 w=0.170000',
      'p4->p1 len=102.893819 w=0.170000',
      'p0->p2 len=85.088190 w=0.170000',
      'p4->p2 len=76.922038 w=0.170000',
      'p2->p4 len=76.922038 w=0.170000',
      'p1->p0 len=13.530856 w=0.853553',
      'p1->p2 len=14.994816 w=0.707107',
      'p2->p3 len=14.994816 w=0.707107',
      'p3->p4 len=14.994816 w=0.707107',
      'p4->p5 len=14.994816 w=0.853553',
    ],
  }], 'anchor lengths with a mix of pinned and free endpoints, pinned');
  // p0-p2 and p0-p4 are pinned pairs, and their anchor lengths are EXACTLY the distances between them --
  // which is the whole claim of the `bothPinned` branch, and is checked against the geometry rather than
  // against the code. p2 is at (74,42) and p0 at (0,0); p4 is at (148,21).
  close(85.08819, Math.hypot(74, 42), 'the p0-p2 anchor length is their straight-line distance', 1e-4);
  close(149.48244, Math.hypot(148, 21), 'and so is p0-p4', 1e-4);
  // A pinned pair CLOSER than `touching` does not take that branch, which is why the test is `>` and not
  // simply `bothPinned`: p2 and p4 are 76.9 apart -- far more than two radii -- so this fixture cannot see
  // that half. The all-pinned fixture below can, since it produces one derived length.
  const allPinned = relaxationBag(vertices.map(v => ({ ...v })), edges,
    { fixed: { nodeIds: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'] } });
  const stuck = relax(allPinned);
  assert.deepStrictEqual(planOf(stuck, allPinned.idOf), [{
    seed: 'p1',
    root: 'p1',
    iterations: 9,
    constraints: [
      'p5->p1 len=149.482440 w=0.170000',
      'p0->p4 len=149.482440 w=0.170000',
      'p5->p2 len=111.000000 w=0.170000',
      'p0->p3 len=111.000000 w=0.170000',
      'p5->p3 len=85.088190 w=0.170000',
      'p0->p2 len=85.088190 w=0.170000',
      'p1->p0 len=42.544095 w=0.853553',
      'p1->p2 len=42.544095 w=0.707107',
      'p2->p3 len=55.973208 w=0.707107',
      'p3->p4 len=42.544095 w=0.707107',
      'p4->p5 len=42.544095 w=0.853553',
    ],
  }], 'every node pinned: every length is a measured distance, none is derived');
  assert.deepStrictEqual(positionsOf(allPinned), [
    'p0 0.000000 0.000000', 'p1 37.000000 21.000000', 'p2 74.000000 42.000000',
    'p3 111.000000 0.000000', 'p4 148.000000 21.000000', 'p5 185.000000 42.000000',
  ], 'and nothing moves, because every speed is 0');
  // `totalSpeed` is 0 here, which is the only way to reach the `Math.max(1, 2 * log(totalSpeed + 1))` FLOOR
  // in the `wanted` argument: 2*log(1) is 0, so any free node at all puts the expression above the floor.
  assert.strictEqual(stuck.constraints[0].constraints.filter(c => c.w === 0.17).length, 6,
    'the anchor count that a `wanted` of exactly 1 produces');
}
{
  // The SPEED FALLBACK. `properties[@@speed] ?? ConstantPropertyMap.fromSize(nodeCount, 1)` -- the dispatcher
  // always supplies speeds, so the fallback is only reachable from a caller that does not, and the value
  // matters: a fallback of 0 would pin every node in a graph nobody asked to pin.
  const bag = relaxationBag(starTailVertices(), starTailEdges);
  delete bag.properties[LayoutProperty.speed];
  const layout = relax(bag);
  assert.deepStrictEqual(resolvedSpeeds(layout, bag),
    [['c', 1], ['a', 1], ['b', 1], ['d', 1], ['e', 1]], 'no speed property means every node is free');
  assert.deepStrictEqual(positionsOf(bag), [
    'c -3.711399 0.000000',
    'a 16.214167 0.000000',
    'b -1.961201 20.041879',
    'd -21.827595 3.475027',
    'e -40.119384 1.796692',
  ], 'and the result is identical to the reference run, which supplies speeds of 1 explicitly');
}
{
  // The adaptive branch needs ALL THREE of previous state, `@@vAdaptive` and `@@eAdaptive`. Here the two maps
  // are present but there is no previous state -- what the FIRST run of an incremental sequence looks like --
  // and the run must still take the ordinary `pickGroupSeeds` path. Under an `||` it would call
  // `adaptiveSpeedsAndSeeds` with no previous degrees and read `undefined.get(...)`.
  const bag = relaxationBag(starTailVertices(), starTailEdges);
  withAdaptiveMaps(relaxationBag(starTailVertices(), starTailEdges), bag);
  assert.ok(bag.properties[LayoutProperty.vAdaptive], 'the maps really are present');
  assert.ok(bag.properties[LayoutProperty.eAdaptive]);
  const layout = relax(bag);
  assert.deepStrictEqual(planOf(layout, bag.idOf)[0].constraints, [
    'e->c len=37.869365 w=0.170000',
    'b->d len=37.869365 w=0.170000',
    'a->d len=37.869365 w=0.170000',
    'c->a len=12.882298 w=0.788675',
    'c->b len=14.077616 w=0.788675',
    'c->d len=16.174748 w=0.642229',
    'd->e len=14.994816 w=0.853553',
  ], 'maps without previous state take the non-adaptive path');
  assert.deepStrictEqual(resolvedSpeeds(layout, bag),
    [['c', 1], ['a', 1], ['b', 1], ['d', 1], ['e', 1]], 'so no node is damped');
}
{
  // A NEW EDGE lifts BOTH its endpoints to at least 0.5, and a node next to it that gained no edge stays
  // damped. The split-path fixture above only reaches the `from` end of that rule, because the new edge's
  // other end is a brand-new node already at 1. Here a triangle is CLOSED by a new edge, so both its
  // endpoints are pre-existing and settled, and the third node is left at SETTLED_SPEED.
  const previous = relaxationBag([
    { id: 'q', x: 0, y: 0 }, { id: 'p', x: 40, y: 0 }, { id: 'r', x: 0, y: 40 },
  ], [
    { id: 'z0', id1: 'p', id2: 'q' }, { id: 'z1', id1: 'q', id2: 'r' },
  ]);
  const current = withAdaptiveMaps(previous, relaxationBag([
    { id: 'q', x: 0, y: 0 }, { id: 'p', x: 40, y: 0 }, { id: 'r', x: 0, y: 40 },
  ], [
    { id: 'z0', id1: 'p', id2: 'q' }, { id: 'z1', id1: 'q', id2: 'r' }, { id: 'z2', id1: 'p', id2: 'r' },
  ]));
  const layout = relax(current, { adaptive: true },
    { previousState: previous.properties[LayoutProperty.degree] });
  assert.deepStrictEqual(resolvedSpeeds(layout, current), [['q', 0.25], ['p', 0.5], ['r', 0.5]],
    'both ends of the new p-r edge are lifted to 0.5; q gained nothing and stays at SETTLED_SPEED');
  // q is listed FIRST and is the one still at SETTLED_SPEED, which is what makes the seed test discriminating:
  // the rule is `resolved > SETTLED_SPEED`, strictly, so q is passed over and p becomes the seed. With `>=`
  // the seed would be q, and every fixture where the damped node comes later cannot tell the two apart.
  assert.deepStrictEqual(planOf(layout, current.idOf), [{
    seed: 'p',
    root: 'p',
    iterations: 9,
    constraints: [
      // Every speed is below 1, so every pair is `bothPinned` and every length is a measured distance.
      'p->q len=40.000000 w=0.707107',
      'p->r len=56.568542 w=0.707107',
      'q->r len=40.000000 w=0.707107',
    ],
  }], 'the seed is the first node ABOVE the settled speed, not the first at or above it');
  close(56.568542, Math.hypot(40, 40), 'and p-r really is their straight-line distance', 1e-5);
}
{
  // `iterateAdjacentPairs(false)` DROPS voided edges. `AdjacencyGraph` voids a self-loop rather than
  // rejecting it, leaving `badIncidence > 0`, and a voided edge's endpoints are -1 -- so iterating them
  // means `positions.get(-1)`, which is `undefined`. Nothing else in this file builds a graph with a
  // self-loop, so nothing else can see the flag at all.
  const previous = relaxationBag([
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 40, y: 0 }, { id: 'c', x: 0, y: 40 },
  ], [
    { id: 'l0', id1: 'a', id2: 'b' }, { id: 'l1', id1: 'b', id2: 'c' }, { id: 'l2', id1: 'a', id2: 'c' },
  ]);
  const current = withAdaptiveMaps(previous, relaxationBag([
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 40, y: 0 }, { id: 'c', x: 0, y: 40 },
  ], [
    { id: 'l0', id1: 'a', id2: 'b' }, { id: 'l1', id1: 'b', id2: 'c' }, { id: 'loop', id1: 'a', id2: 'a' },
  ]));
  assert.ok(current.state.staticGraph.badIncidence > 0, 'the self-loop was voided, not rejected');
  const layout = relax(current, { adaptive: true },
    { previousState: previous.properties[LayoutProperty.degree] });
  assert.deepStrictEqual(resolvedSpeeds(layout, current), [['a', 1], ['b', 0.25], ['c', 1]],
    'a and c lost the a-c edge and are freed; b is untouched. No throw from a voided edge.');
  assert.deepStrictEqual(planOf(layout, current.idOf), [{
    seed: 'a', root: 'b', iterations: 9,
    constraints: ['b->a len=13.530856 w=0.853553', 'b->c len=14.994816 w=0.853553'],
  }], 'and the plan is built over the two real edges only');
}
{
  // Determinism. No RNG is involved anywhere in the solver, so two runs over identical input give byte-equal
  // output -- which is what lets the phased layout be reproducible under a seeded scatter.
  const once = () => {
    const bag = relaxationBag(starTailVertices(), starTailEdges);
    const layout = relax(bag, {}, { runs: 3 });
    return [planOf(layout, bag.idOf), positionsOf(bag)];
  };
  assert.deepStrictEqual(once(), once(), 'the constraint solver is deterministic');
}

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
{
  // An EMPTY roots array with `align` TRUTHY must reach the simplex, because the test is `length > 0` and not
  // `length >= 0`. Every other fixture here either has roots or has `align` off, so this is the only input
  // that separates the two -- and the difference is not cosmetic: under `>= 0` the distance strategy runs with
  // no roots at all and levels nothing.
  const items = { a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 } };
  const model = {
    neighbours: () => ({ nodes: [] }),
    distances: () => { throw new Error('the distance strategy must not be reached here'); },
  };
  const result = assignLevels(items, model, [], true, [], undefined);
  assert.strictEqual(items.a.level, 0, 'the simplex ran and levelled the items');
  assert.strictEqual(items.b.level, 0);
  assert.ok(!Number.isNaN(result.maxLevelNum),
    'and returned a real figure, where the distance strategy would have returned NaN');
}
{
  // `maxLevelNum` STARTS AT 0, not at -Infinity, and the difference shows only when the scan runs zero times.
  // Every other fixture has at least one item, and `Math.max(-Infinity, 0)` is 0 -- so the seed is invisible
  // unless `itemsById` is empty. An empty item set is not a contrived input: it is what a graph with no
  // vertices produces.
  const result = assignLevelsByDistance({}, distanceModel({}), []);
  assert.strictEqual(result.maxLevelNum, 0, 'no items at all still reports 0, not -Infinity');
  assert.deepStrictEqual(result.topByComponent, {});
}
{
  // `align` is FORWARDED to the property strategy, and forwarded unaltered. The single-component fixture above
  // cannot see it: with one component the pooled-and-sorted map and the per-component map are identical, so
  // aligned and independent agree on every level and on the count. Two components using DISJOINT level values
  // is the shape that separates them -- pooled gives four levels, independent gives two.
  const items = {
    a: { id: 'a', c: 0 }, b: { id: 'b', c: 0 }, p: { id: 'p', c: 1 }, q: { id: 'q', c: 1 },
  };
  const components = [
    { vertices: { a: { id: 'a', d: { rank: 100 } }, b: { id: 'b', d: { rank: 200 } } }, edges: [] },
    { vertices: { p: { id: 'p', d: { rank: 1 } }, q: { id: 'q', d: { rank: 2 } } }, edges: [] },
  ];
  const model = { neighbours: () => ({ nodes: [] }), distances: () => { throw new Error('unreachable'); } };

  const aligned = assignLevels(items, model, components, true, ['a'], 'rank');
  assert.strictEqual(aligned.maxLevelNum, 4, 'aligned: 1, 2, 100 and 200 pooled into four shared levels');
  assert.deepStrictEqual([items.a.level, items.b.level, items.p.level, items.q.level], [2, 3, 0, 1],
    'and the two components share one vertical scale');

  const independent = assignLevels(items, model, components, false, ['a'], 'rank');
  assert.strictEqual(independent.maxLevelNum, 2, 'independent: each component densifies its own two values');
  assert.deepStrictEqual([items.a.level, items.b.level, items.p.level, items.q.level], [0, 1, 0, 1],
    'so both components start at 0');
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
  // And it is a RUNNING maximum, not the last component's count. Above, the deepest component happens to
  // come last, which makes `Math.max(maxLevelNum, ...)` and a plain assignment agree. Reversed, they do not.
  assert.strictEqual(
    buildLevelIndexMap([{}, {}], { 0: [1, 2, 3], 1: [100, 200] }, false).maxLevelNum, 3,
    'the deepest component still sets the count when it comes first',
  );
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

  // The fixture above cannot actually tell that the fallback was TAKEN: `layerComponent` short-circuits on a
  // component with no edges and returns `[]` having written nothing, which is byte-identical to falling
  // through with no seeds. So the same component is levelled again WITH an edge, where the simplex path
  // produces real levels and falling through would produce none. This is what makes `lowest === Infinity`
  // load-bearing rather than decorative -- `lowest` is read nowhere else in the function.
  const layered = {};
  const withEdges = componentOf({ a: undefined, b: undefined, c: undefined });
  // `links` is what `inferEdgeDirections` reads to orient each edge; one unarrowed link per edge is the
  // minimum it accepts, and leaves the direction to be deduced rather than asserted.
  withEdges.edges = [
    { id: 'e0', id1: 'a', id2: 'b', links: [{ sign: 1 }] },
    { id: 'e1', id1: 'b', id2: 'c', links: [{ sign: 1 }] },
  ];
  const layeredValues = assignCustomLevels('rank', neighbourModel({}), withEdges, layered);
  assert.ok(layeredValues.length > 1, 'network simplex layered the chain across several levels');
  assert.ok(layered.a !== undefined && layered.b !== undefined,
    'and recorded a level for every node, which the property path never would');
  assert.ok(layered.a < layered.b && layered.b < layered.c, 'in graph order along the chain');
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
