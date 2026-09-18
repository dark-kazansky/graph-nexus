/**
 * Persisted suite for `src/box.js` (7 importers).
 *
 * This module was **the most heavily damaged part of the artifact**: eight of its fifteen exports had lost
 * their local declarations, and because the assignments still resolved to unrelated module-level bindings
 * they failed *silently* rather than raising a ReferenceError. `Hr.width` was the combo async-method array;
 * `Hr.equals` was the EventEmitter class. Nine functions here are reconstructions.
 *
 * That makes this suite's job unusual. For most modules a test pins recovered behaviour against the
 * artifact. Here, four functions — `equals`, `containsPoint`, `intersects`, `union` — have **no call site
 * anywhere in the bundle**, so nothing constrains them and the port marks them UNVERIFIED. Pinning them
 * does not make them right. What it does is make them *explicit*: if a real caller ever turns up and
 * contradicts one, the correction shows as a failing assertion with a comment explaining what was assumed,
 * rather than as a silent change of meaning. Each is labelled below with which category it is in.
 *
 * `contains` is the interesting one in between: its signature *is* constrained, by a single call site, and
 * an earlier version of the port had it wrong.
 *
 * Run: node core-box.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  create, copy, copyTo, width, height, moveTo, center, equals, contains, containsPoint,
  intersects, union, resize, resizeBy, scale, boxes,
} from '../src/geometry/box.js';

const box = (x1, y1, x2, y2) => ({ tl: { x: x1, y: y1 }, br: { x: x2, y: y2 } });

// --- create: RECONSTRUCTED, and the corruption it replaced -----------------------------------------
{
  // NOTE THE ARGUMENT ORDER: (x1, x2, y1, y2), not (x1, y1, x2, y2). Both x values, then both y values.
  assert.deepStrictEqual(create(0, 10, 0, 20), box(0, 0, 10, 20));
  // Corners in EITHER order, which is the whole point of the reconstruction: the artifact tried to
  // normalise them and, having lost its temporary variable, assigned a y coordinate to an x.
  assert.deepStrictEqual(create(10, 0, 20, 0), box(0, 0, 10, 20));
  assert.deepStrictEqual(create(10, 0, 0, 20), box(0, 0, 10, 20));
  assert.deepStrictEqual(create(0, 10, 20, 0), box(0, 0, 10, 20));
  // Negative and degenerate spans.
  assert.deepStrictEqual(create(-5, 5, -1, 1), box(-5, -1, 5, 1));
  assert.deepStrictEqual(create(3, 3, 4, 4), box(3, 4, 3, 4), 'a zero-area box is allowed');
  // The x and y axes do not leak into each other, which is exactly what the corruption did.
  const made = create(1, 2, 100, 200);
  assert.strictEqual(made.tl.x, 1);
  assert.strictEqual(made.br.x, 2);
  assert.strictEqual(made.tl.y, 100);
  assert.strictEqual(made.br.y, 200);
}

// --- copy and copyTo ------------------------------------------------------------------------------
{
  // RECONSTRUCTED, verified against real call sites. A DEEP copy: the corner objects are fresh, or
  // mutating the copy would reach back into the original -- and these boxes are mutated in place
  // everywhere, so a shallow copy would be worse than useless.
  const original = box(0, 0, 10, 20);
  const duplicate = copy(original);
  assert.deepStrictEqual(duplicate, original);
  assert.notStrictEqual(duplicate, original);
  assert.notStrictEqual(duplicate.tl, original.tl, 'the top-left is a fresh object');
  assert.notStrictEqual(duplicate.br, original.br);
  duplicate.tl.x = 99;
  assert.strictEqual(original.tl.x, 0, 'and the original is untouched');
}
{
  // `copyTo` writes into an existing box and allocates NOTHING -- the corner objects of the target are
  // reused, which is what the quadtree relies on.
  const source = box(1, 2, 3, 4);
  const target = box(0, 0, 0, 0);
  const targetTopLeft = target.tl;
  assert.strictEqual(copyTo(source, target), undefined, 'in place, so nothing is returned');
  assert.deepStrictEqual(target, source);
  assert.strictEqual(target.tl, targetTopLeft, 'the same corner object, not a replacement');
  source.tl.x = 99;
  assert.strictEqual(target.tl.x, 1, 'and the copy is independent afterwards');
}

// --- width and height: RECONSTRUCTED, verified -----------------------------------------------------
{
  assert.strictEqual(width(box(0, 0, 10, 20)), 10);
  assert.strictEqual(height(box(0, 0, 10, 20)), 20, 'height is the Y span, width the X span');
  assert.strictEqual(width(box(-5, 0, 5, 0)), 10, 'across the origin');
  assert.strictEqual(height(box(0, -5, 0, 5)), 10);
  assert.strictEqual(width(box(3, 3, 3, 3)), 0);
  // An inverted box reports a NEGATIVE span rather than an absolute one. These are raw subtractions, and
  // `create` is what guarantees a box is well-formed in the first place.
  assert.strictEqual(width(box(10, 0, 0, 0)), -10);
}

// --- moveTo ---------------------------------------------------------------------------------------
{
  // Moves so the TOP-LEFT lands at (x, y), preserving the size -- so it is a translation defined by its
  // destination rather than by a delta.
  const target = box(100, 200, 110, 230);
  moveTo(target, 0, 0);
  assert.deepStrictEqual(target, box(0, 0, 10, 30), 'size preserved');
  moveTo(target, -5, -5);
  assert.deepStrictEqual(target, box(-5, -5, 5, 25));
  // The size is read BEFORE the top-left is written, which is the ordering that matters: writing tl first
  // and then deriving br from the stale size would leave the box wrong.
  const degenerate = box(0, 0, 0, 0);
  moveTo(degenerate, 7, 8);
  assert.deepStrictEqual(degenerate, box(7, 8, 7, 8));
}

// --- center ---------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(center(box(0, 0, 10, 20)), { x: 5, y: 10 });
  assert.deepStrictEqual(center(box(-10, -10, 10, 10)), { x: 0, y: 0 });
  // The output point is REUSED and returned, so a hot loop allocates nothing.
  const into = { x: -1, y: -1 };
  assert.strictEqual(center(box(0, 0, 4, 4), into), into);
  assert.deepStrictEqual(into, { x: 2, y: 2 });
  // It does not mutate the box.
  const source = box(0, 0, 10, 20);
  center(source);
  assert.deepStrictEqual(source, box(0, 0, 10, 20));
}

// --- contains: RECONSTRUCTED, and its signature IS constrained -------------------------------------
{
  // The sole call site is `Hr.contains(aabb, x, y, 0)` in the quadtree build, so this takes a raw
  // COORDINATE PAIR with a tolerance -- not another box. An earlier version of the port assumed
  // box-in-box containment, which would have broken that call. The shape of the signature is the
  // recovered fact, so it is asserted directly.
  assert.strictEqual(contains.length, 3, 'box, x, y, and a defaulted tolerance');
  const target = box(0, 0, 10, 10);
  assert.strictEqual(contains(target, 5, 5, 0), true, 'inside');
  assert.strictEqual(contains(target, 15, 5, 0), false, 'outside');
  // EDGES COUNT AS INSIDE, at zero tolerance -- a quadtree that excluded them would drop points sitting
  // exactly on a cell boundary.
  for (const [x, y] of [[0, 0], [10, 10], [0, 10], [10, 0], [0, 5], [5, 10]]) {
    assert.strictEqual(contains(target, x, y, 0), true, `edge point ${x},${y} is inside`);
  }
}
{
  // The tolerance grows the box on EVERY side.
  const target = box(0, 0, 10, 10);
  assert.strictEqual(contains(target, -1, 5, 0), false);
  assert.strictEqual(contains(target, -1, 5, 1), true, 'left');
  assert.strictEqual(contains(target, 11, 5, 1), true, 'right');
  assert.strictEqual(contains(target, 5, -1, 1), true, 'top');
  assert.strictEqual(contains(target, 5, 11, 1), true, 'bottom');
  assert.strictEqual(contains(target, -1.5, 5, 1), false, 'and it is a limit, not an escape hatch');
  // The tolerance defaults to 0, so an omitted argument is the strict test rather than an undefined
  // comparison that would answer false for everything.
  assert.strictEqual(contains(target, 5, 5), true);
  assert.strictEqual(contains(target, 10, 10), true);
  assert.strictEqual(contains(target, 10.5, 10), false);
  // A NEGATIVE tolerance shrinks it, which follows from the arithmetic and is worth knowing.
  assert.strictEqual(contains(target, 0, 5, -1), false);
}

// --- UNVERIFIED: equals, containsPoint, intersects, union -----------------------------------------
/*
 * The four below have NO call site in the bundle. Their semantics are guesses, and these assertions
 * record the guess rather than confirm it. Read them as documentation of an assumption.
 */
{
  // ASSUMED: exact corner equality, by value.
  assert.strictEqual(equals(box(0, 0, 1, 1), box(0, 0, 1, 1)), true);
  assert.strictEqual(equals(box(0, 0, 1, 1), box(0, 0, 1, 2)), false, 'one corner differs');
  assert.strictEqual(equals(box(0, 0, 1, 1), box(0, 1, 1, 1)), false);
  // Each of the four coordinates is checked -- a test that compared only the top-left, or only three of
  // the four, would pass a symmetric fixture.
  const reference = box(1, 2, 3, 4);
  assert.strictEqual(equals(reference, box(9, 2, 3, 4)), false, 'tl.x');
  assert.strictEqual(equals(reference, box(1, 9, 3, 4)), false, 'tl.y');
  assert.strictEqual(equals(reference, box(1, 2, 9, 4)), false, 'br.x');
  assert.strictEqual(equals(reference, box(1, 2, 3, 9)), false, 'br.y');
  // By value, not by identity: a copy is equal.
  assert.strictEqual(equals(reference, copy(reference)), true);
  assert.strictEqual(equals(reference, reference), true);
}
{
  // ASSUMED: the `{x, y}` counterpart to `contains`, with edges inside and NO tolerance parameter. If a
  // real caller ever needs a tolerance here, this is the assertion that will have to change.
  const target = box(0, 0, 10, 10);
  assert.strictEqual(containsPoint(target, { x: 5, y: 5 }), true);
  assert.strictEqual(containsPoint(target, { x: 15, y: 5 }), false);
  assert.strictEqual(containsPoint(target, { x: 0, y: 0 }), true, 'edges count as inside');
  assert.strictEqual(containsPoint(target, { x: 10, y: 10 }), true);
  assert.strictEqual(containsPoint(target, { x: -0.001, y: 5 }), false);
  assert.strictEqual(containsPoint.length, 2, 'no tolerance parameter, unlike `contains`');
  // It agrees with `contains` at zero tolerance, which is the consistency the port was aiming for.
  for (const [x, y] of [[5, 5], [0, 0], [10, 10], [11, 5], [5, -1]]) {
    assert.strictEqual(containsPoint(target, { x, y }), contains(target, x, y, 0),
      `agrees with contains at ${x},${y}`);
  }
}
{
  // ASSUMED: overlap, with TOUCHING EDGES COUNTING as intersecting -- chosen for consistency with
  // `contains` treating edges as inside. That choice is the guess most likely to be wrong, so it is
  // asserted on its own line.
  const target = box(0, 0, 10, 10);
  assert.strictEqual(intersects(target, box(5, 5, 15, 15)), true, 'overlapping corners');
  assert.strictEqual(intersects(target, box(-5, -5, 5, 5)), true);
  assert.strictEqual(intersects(target, box(2, 2, 3, 3)), true, 'fully contained');
  assert.strictEqual(intersects(target, box(-5, -5, 15, 15)), true, 'fully containing');
  assert.strictEqual(intersects(target, box(20, 20, 30, 30)), false, 'disjoint');
  assert.strictEqual(intersects(target, box(10, 0, 20, 10)), true,
    'THE ASSUMPTION: sharing an edge counts as intersecting');
  assert.strictEqual(intersects(target, box(10.001, 0, 20, 10)), false, 'a hair apart does not');
  // Separated on one axis only, in each of the four directions -- a test missing one of the four
  // rejection clauses would pass three of these.
  assert.strictEqual(intersects(target, box(11, 0, 20, 10)), false, 'to the right');
  assert.strictEqual(intersects(target, box(-20, 0, -11, 10)), false, 'to the left');
  assert.strictEqual(intersects(target, box(0, 11, 10, 20)), false, 'below');
  assert.strictEqual(intersects(target, box(0, -20, 10, -11)), false, 'above');
  // Symmetric, which any sane reading must be.
  const other = box(5, 5, 15, 15);
  assert.strictEqual(intersects(target, other), intersects(other, target));
}
{
  // ASSUMED: the smallest box containing both, with an optional reused output.
  assert.deepStrictEqual(union(box(0, 0, 1, 1), box(10, 10, 11, 11)), box(0, 0, 11, 11));
  assert.deepStrictEqual(union(box(0, 0, 10, 10), box(2, 2, 3, 3)), box(0, 0, 10, 10),
    'a contained box changes nothing');
  assert.deepStrictEqual(union(box(-5, -5, 0, 0), box(0, 0, 5, 5)), box(-5, -5, 5, 5));
  // The output box is reused and returned; neither input is mutated.
  const into = box(0, 0, 0, 0);
  const left = box(0, 0, 1, 1);
  const right = box(2, 2, 3, 3);
  assert.strictEqual(union(left, right, into), into);
  assert.deepStrictEqual(into, box(0, 0, 3, 3));
  assert.deepStrictEqual(left, box(0, 0, 1, 1), 'the left input is untouched');
  assert.deepStrictEqual(right, box(2, 2, 3, 3));
  // Symmetric.
  assert.deepStrictEqual(union(left, right), union(right, left));
  // Unioning a box with itself is a copy of it, not a reference to it.
  const self = box(1, 2, 3, 4);
  const merged = union(self, self);
  assert.deepStrictEqual(merged, self);
  assert.notStrictEqual(merged, self);
}

// --- resize, resizeBy, scale ----------------------------------------------------------------------
{
  // `resizeBy` splits the delta EVENLY about the centre, so the centre does not move.
  const target = box(0, 0, 10, 10);
  resizeBy(target, 4, 2);
  assert.deepStrictEqual(target, box(-2, -1, 12, 11));
  assert.deepStrictEqual(center(target), { x: 5, y: 5 }, 'the centre is unchanged');
  // A negative delta shrinks it, again about the centre.
  resizeBy(target, -4, -2);
  assert.deepStrictEqual(target, box(0, 0, 10, 10));
}
{
  // `resize` sets an ABSOLUTE size, keeping the centre fixed -- so it is `resizeBy` of the difference.
  const target = box(0, 0, 10, 10);
  resize(target, 20, 4);
  assert.deepStrictEqual(target, box(-5, 3, 15, 7));
  assert.deepStrictEqual(center(target), { x: 5, y: 5 });
  assert.strictEqual(width(target), 20, 'exactly the requested width');
  assert.strictEqual(height(target), 4);
  // Resizing to the current size is a no-op.
  const unchanged = box(1, 2, 3, 4);
  resize(unchanged, width(unchanged), height(unchanged));
  assert.deepStrictEqual(unchanged, box(1, 2, 3, 4));
  // A zero size collapses to the centre rather than inverting.
  const collapsed = box(0, 0, 10, 10);
  resize(collapsed, 0, 0);
  assert.deepStrictEqual(collapsed, box(5, 5, 5, 5));
}
{
  // `scale` is multiplicative about the centre, and the two axes are independent.
  const target = box(0, 0, 10, 20);
  scale(target, 2, 0.5);
  assert.strictEqual(width(target), 20);
  assert.strictEqual(height(target), 10);
  assert.deepStrictEqual(center(target), { x: 5, y: 10 }, 'the centre holds');
  // A scale of 1 changes nothing; a scale of 0 collapses.
  const identity = box(1, 2, 3, 4);
  scale(identity, 1, 1);
  assert.deepStrictEqual(identity, box(1, 2, 3, 4));
  const flat = box(0, 0, 10, 10);
  scale(flat, 0, 1);
  assert.strictEqual(width(flat), 0);
  assert.strictEqual(height(flat), 10, 'and only the scaled axis collapses');
}

// --- the namespace --------------------------------------------------------------------------------
{
  // Fifteen exports, matching the bundle's `Hr`. Eight of them were the silently-broken assignments, so
  // the membership of this object is itself a recovered fact.
  assert.deepStrictEqual(Object.keys(boxes).sort(), [
    'center', 'contains', 'containsPoint', 'copy', 'copyTo', 'create', 'equals', 'height',
    'intersects', 'moveTo', 'resize', 'resizeBy', 'scale', 'union', 'width',
  ]);
  assert.strictEqual(Object.keys(boxes).length, 15);
  // Each entry is the function of the same name, not one of the unrelated module-level bindings the
  // artifact's assignments resolved to.
  const expected = {
    center, contains, containsPoint, copy, copyTo, create, equals, height,
    intersects, moveTo, resize, resizeBy, scale, union, width,
  };
  Object.entries(expected).forEach(([name, fn]) => {
    assert.strictEqual(boxes[name], fn, `boxes.${name}`);
    assert.strictEqual(typeof boxes[name], 'function');
  });
}

console.log('MODULE: all assertions passed');
