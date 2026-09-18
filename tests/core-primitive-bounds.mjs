/**
 * Persisted suite for `src/primitiveBounds.js` (3 importers, 183 lines).
 *
 * World-space bounds of a primitive, plus the two containment tests behind hit testing and "does this fit in the
 * combo". World coordinates rather than view coordinates, because these answer questions about the model.
 *
 * Pure arithmetic, so every expectation is written out from the geometry rather than recorded. Four things are
 * load-bearing and none is obvious:
 *
 *  1. **An arc samples every quarter-turn boundary inside its sweep**, not just its endpoints. An arc's extreme x
 *     and y occur at multiples of 90 degrees, so endpoint-only bounds would collapse a half-circle to a line.
 *  2. **`circleContainsPoint`'s margin is ADDED to the distance**, which *shrinks* the effective circle. Reading
 *     it as a tolerance that widens the hit area gets the sign backwards.
 *  3. **Both containment tests are strict `<`**, so a point or corner exactly on the boundary is *outside*.
 *  4. **A Bezier is bounded by its control hull**, which contains the curve but is loose — correct, not tight.
 *
 * A PRESERVED LIMITATION is pinned too: an anchor's rotation is never applied, so a rotated primitive reports the
 * bounds of its unrotated self.
 *
 * Run: node core-primitive-bounds.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  anchorOffset, primitiveBounds, circleContainsPoint, circleContainsRect,
} from '../src/render/primitiveBounds.js';
import { PrimitiveType } from '../src/core/constants.js';

const QUARTER_TURN = Math.PI / 2;
/** An `itemPrimitives` bag with the three fields `anchorOffset` reads. */
const primitivesWith = (overrides = {}) => ({
  hiddenByGenerator: false,
  positionIndex: [],
  anchorBuffer: { getData: () => [] },
  ...overrides,
});
/** A shape with no anchor, so bounds are reported untranslated. */
const unanchored = { anchorIndex: -1, itemPrimitives: primitivesWith() };
/** A shape anchored at `(x, y)`. */
const anchoredAt = (x, y) => ({
  anchorIndex: 0,
  itemPrimitives: primitivesWith({ positionIndex: [0], anchorBuffer: { getData: () => [x, y] } }),
});
const boundsOf = shape => primitiveBounds({ ...unanchored, ...shape });
const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);
const boundsClose = (actual, expected, why) => {
  for (const key of ['x1', 'y1', 'x2', 'y2']) close(actual[key], expected[key], `${why} ${key}`);
};

// --- `anchorOffset` --------------------------------------------------------------------------------
{
  // The origin for anything unanchored, so a caller never has to special-case it.
  assert.deepStrictEqual(anchorOffset({ anchorIndex: -1, itemPrimitives: primitivesWith() }), { x: 0, y: 0 });
  // A hidden primitive has no meaningful position, so it reports the origin even when it HAS an anchor -- the
  // guard comes before the anchor lookup, and the buffer is never read.
  let bufferRead = false;
  const hidden = {
    anchorIndex: 0,
    itemPrimitives: primitivesWith({
      hiddenByGenerator: true,
      positionIndex: [0],
      anchorBuffer: { getData: () => { bufferRead = true; return [7, 9]; } },
    }),
  };
  assert.deepStrictEqual(anchorOffset(hidden), { x: 0, y: 0 }, 'hidden reports the origin');
  assert.strictEqual(bufferRead, false, 'and short-circuits before touching the buffer');
}
{
  // `anchorIndex` selects a slot in `positionIndex`, whose value is a byte offset into the anchor buffer -- so
  // it is two levels of indirection, and the x/y are adjacent entries from there.
  assert.deepStrictEqual(anchorOffset({
    anchorIndex: 0,
    itemPrimitives: primitivesWith({ positionIndex: [0], anchorBuffer: { getData: () => [7, 9] } }),
  }), { x: 7, y: 9 }, 'slot 0, offset 0');
  assert.deepStrictEqual(anchorOffset({
    anchorIndex: 1,
    itemPrimitives: primitivesWith({
      positionIndex: [0, 4],
      anchorBuffer: { getData: () => [1, 2, 3, 4, 7, 9] },
    }),
  }), { x: 7, y: 9 }, 'slot 1 points at offset 4, not at index 1');
}
{
  // Both `-1` sentinels yield the origin: an absent anchor, and an anchor whose position was never written.
  assert.deepStrictEqual(anchorOffset({
    anchorIndex: 0,
    itemPrimitives: primitivesWith({ positionIndex: [-1], anchorBuffer: { getData: () => [7, 9] } }),
  }), { x: 0, y: 0 }, 'an unwritten position');
  // A fresh object each call, so a caller mutating one cannot affect another.
  const shape = anchoredAt(7, 9);
  const first = anchorOffset(shape);
  first.x = 999;
  assert.strictEqual(anchorOffset(shape).x, 7, 'not a shared object');
}

// --- `primitiveBounds`: the simple types ----------------------------------------------------------
{
  // A circle spans its radius in both axes about its centre.
  assert.deepStrictEqual(boundsOf({ type: PrimitiveType.circle, x: 10, y: 20, r: 5 }),
    { x1: 5, y1: 15, x2: 15, y2: 25 });
  // A zero radius is a point, not an error.
  assert.deepStrictEqual(boundsOf({ type: PrimitiveType.circle, x: 3, y: 4, r: 0 }),
    { x1: 3, y1: 4, x2: 3, y2: 4 });
}
{
  // Four types share the two-opposite-corners branch, and the corners may be given in ANY order -- the min/max
  // is what normalises them, so a caller need not sort.
  for (const type of ['line', 'rectangle', 'image', 'text']) {
    assert.deepStrictEqual(
      boundsOf({ type: PrimitiveType[type], x1: 30, y1: 40, x2: 10, y2: 20 }),
      { x1: 10, y1: 20, x2: 30, y2: 40 }, `${type} normalises reversed corners`,
    );
    assert.deepStrictEqual(
      boundsOf({ type: PrimitiveType[type], x1: 10, y1: 20, x2: 30, y2: 40 }),
      { x1: 10, y1: 20, x2: 30, y2: 40 }, `${type} leaves ordered corners alone`,
    );
    // Mixed order on the two axes independently.
    assert.deepStrictEqual(
      boundsOf({ type: PrimitiveType[type], x1: 30, y1: 20, x2: 10, y2: 40 }),
      { x1: 10, y1: 20, x2: 30, y2: 40 }, `${type} handles one axis reversed`,
    );
  }
}
{
  // A triangle takes the min and max of all three vertices, so no vertex can be omitted.
  assert.deepStrictEqual(
    boundsOf({ type: PrimitiveType.triangle, x1: 5, y1: 9, x2: -3, y2: 2, x3: 11, y3: -4 }),
    { x1: -3, y1: -4, x2: 11, y2: 9 },
  );
  // Each extreme comes from a different vertex here, so dropping any one of the three is visible.
  assert.deepStrictEqual(
    boundsOf({ type: PrimitiveType.triangle, x1: 0, y1: 0, x2: 100, y2: 1, x3: 1, y3: 100 }),
    { x1: 0, y1: 0, x2: 100, y2: 100 },
  );
}
{
  // A Bezier is bounded by its CONTROL HULL, which always contains the curve -- correct but loose. The extremes
  // are taken over every control point, including the first, which is the loop's seed.
  assert.deepStrictEqual(
    boundsOf({ type: PrimitiveType.bezier, bezier: { xs: [0, 10, -5, 3], ys: [1, -2, 8, 4] } }),
    { x1: -5, y1: -2, x2: 10, y2: 8 },
  );
  // The seed matters: an extreme held only by point 0 must survive.
  assert.deepStrictEqual(
    boundsOf({ type: PrimitiveType.bezier, bezier: { xs: [-99, 0, 1], ys: [99, 0, 1] } }),
    { x1: -99, y1: 0, x2: 1, y2: 99 },
  );
  // A single control point is a degenerate box rather than a failure.
  assert.deepStrictEqual(
    boundsOf({ type: PrimitiveType.bezier, bezier: { xs: [5], ys: [6] } }),
    { x1: 5, y1: 6, x2: 5, y2: 6 },
  );
}
{
  // An unrecognised type yields a degenerate box at the anchor rather than throwing, so an unknown primitive
  // cannot break a bounds walk.
  assert.deepStrictEqual(boundsOf({ type: 'nonsense' }), { x1: 0, y1: 0, x2: 0, y2: 0 });
  assert.deepStrictEqual(boundsOf({}), { x1: 0, y1: 0, x2: 0, y2: 0 }, 'or no type at all');
  // ...and it is at the ANCHOR, not at the origin, which is what makes it a usable answer.
  assert.deepStrictEqual(
    primitiveBounds({ ...anchoredAt(50, 60), type: 'nonsense' }),
    { x1: 50, y1: 60, x2: 50, y2: 60 },
  );
}

// --- `primitiveBounds`: the arc ------------------------------------------------------------------
{
  // The whole point of the quarter-turn sampling: a half-circle from 0 to PI reaches x = -10 at PI and y = 10 at
  // PI/2, neither of which is an endpoint. Bounded by endpoints alone it would be the segment y = 0.
  const halfCircle = boundsOf({ type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0, endAngle: Math.PI });
  boundsClose(halfCircle, { x1: -10, y1: 0, x2: 10, y2: 10 }, 'half circle');
  assert.ok(halfCircle.y2 > 0, 'the sweep past PI/2 was captured');
  assert.ok(halfCircle.x1 < 0, 'and the endpoint at PI');
}
{
  // A full sweep reaches all four extremes.
  boundsClose(
    boundsOf({ type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0, endAngle: 2 * Math.PI }),
    { x1: -10, y1: -10, x2: 10, y2: 10 }, 'full circle',
  );
  // And it agrees with the equivalent circle primitive, which is a good cross-check on the sampling.
  const asArc = boundsOf({ type: PrimitiveType.arc, x: 3, y: 4, r: 10, startAngle: 0, endAngle: 2 * Math.PI });
  const asCircle = boundsOf({ type: PrimitiveType.circle, x: 3, y: 4, r: 10 });
  boundsClose(asArc, asCircle, 'a full arc matches the circle', 1e-9);
}
{
  // An arc entirely inside one quadrant crosses no boundary, so its bounds ARE its endpoints.
  const eighth = boundsOf({
    type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0, endAngle: QUARTER_TURN / 2,
  });
  boundsClose(eighth, {
    x1: 10 * Math.cos(QUARTER_TURN / 2), y1: 0, x2: 10, y2: 10 * Math.sin(QUARTER_TURN / 2),
  }, 'quarter-quadrant arc');
}
{
  // The first sampled boundary is the next multiple of PI/2 STRICTLY after the start, and the loop is
  // `angle < endAngle` -- so a boundary exactly at the end is not sampled. It does not need to be: the endpoint
  // is already included. Asserted on an arc from 0 to exactly PI/2, whose y2 comes from the endpoint.
  const quadrant = boundsOf({
    type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0, endAngle: QUARTER_TURN,
  });
  close(quadrant.y2, 10, 'the endpoint at PI/2 gives y2');
  close(quadrant.x2, 10, 'and the start gives x2');
  close(quadrant.x1, 0, 'x1 is the endpoint, ~0');
  close(quadrant.y1, 0, 'y1 the start');
}
{
  // A negative start angle: `floor(startAngle / QUARTER_TURN) + 1` must still land on the next boundary up.
  // From -PI/2 to PI/2 the only interior boundary is 0, and the endpoints supply y = -10 and y = 10.
  boundsClose(
    boundsOf({
      type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: -QUARTER_TURN, endAngle: QUARTER_TURN,
    }),
    { x1: 0, y1: -10, x2: 10, y2: 10 }, 'arc spanning zero',
  );
  // A sweep starting mid-quadrant still picks up the boundaries it crosses.
  boundsClose(
    boundsOf({
      type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0.1, endAngle: Math.PI + 0.1,
    }),
    { x1: -10, y1: 10 * Math.sin(Math.PI + 0.1), x2: 10 * Math.cos(0.1), y2: 10 }, 'offset half circle',
  );
}
{
  // LIMITATION: a reversed arc (`endAngle < startAngle`) samples nothing, so it is bounded by its endpoints
  // alone. The loop condition can never hold, and there is no normalisation. Transcribed; pinned so the
  // asymmetry with a forward arc is visible.
  const reversed = boundsOf({
    type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: Math.PI, endAngle: 0,
  });
  boundsClose(reversed, { x1: -10, y1: 0, x2: 10, y2: 0 }, 'reversed arc collapses to its chord');
  const forward = boundsOf({
    type: PrimitiveType.arc, x: 0, y: 0, r: 10, startAngle: 0, endAngle: Math.PI,
  });
  assert.ok(forward.y2 > reversed.y2, 'the same two endpoints, but only the forward sweep is sampled');
}
{
  // The arc is measured about its own centre, so a non-origin centre translates everything.
  boundsClose(
    boundsOf({ type: PrimitiveType.arc, x: 100, y: 200, r: 10, startAngle: 0, endAngle: 2 * Math.PI }),
    { x1: 90, y1: 190, x2: 110, y2: 210 }, 'centred arc',
  );
}

// --- `primitiveBounds`: the anchor translation ---------------------------------------------------
{
  // Bounds are computed in the primitive's own space and then translated by the anchor.
  assert.deepStrictEqual(
    primitiveBounds({ ...anchoredAt(100, 200), type: PrimitiveType.circle, x: 10, y: 20, r: 5 }),
    { x1: 105, y1: 215, x2: 115, y2: 225 },
  );
  // The translation is applied to every branch, so an unanchored and an anchored shape differ by exactly the
  // offset. Checked across the types rather than for one, since the translation is at the end and shared.
  const shapes = [
    { type: PrimitiveType.circle, x: 1, y: 2, r: 3 },
    { type: PrimitiveType.rectangle, x1: 0, y1: 0, x2: 4, y2: 5 },
    { type: PrimitiveType.triangle, x1: 0, y1: 0, x2: 4, y2: 1, x3: 1, y3: 5 },
    { type: PrimitiveType.bezier, bezier: { xs: [0, 4], ys: [0, 5] } },
    { type: PrimitiveType.arc, x: 0, y: 0, r: 3, startAngle: 0, endAngle: Math.PI },
    { type: 'unknown' },
  ];
  for (const shape of shapes) {
    const plain = primitiveBounds({ ...unanchored, ...shape });
    const moved = primitiveBounds({ ...anchoredAt(7, -11), ...shape });
    boundsClose(moved, { x1: plain.x1 + 7, y1: plain.y1 - 11, x2: plain.x2 + 7, y2: plain.y2 - 11 },
      `${shape.type} translates by the anchor`);
  }
}
{
  // PRESERVED LIMITATION (GAPS §5): an anchor's ROTATION is never applied. Bounds are computed unrotated and
  // then translated, so a rotated primitive reports the bounds of its unrotated self. There is no rotation
  // input at all -- asserted by showing that adding one to the shape changes nothing, which is the only way to
  // pin the absence of a feature.
  const base = { type: PrimitiveType.rectangle, x1: 0, y1: 0, x2: 10, y2: 2 };
  const upright = boundsOf(base);
  for (const rotation of [Math.PI / 4, Math.PI / 2, 1, -1]) {
    assert.deepStrictEqual(boundsOf({ ...base, rotation, angle: rotation }), upright,
      `a rotation of ${rotation} is ignored`);
  }
  // A 90-degree rotation of a 10x2 rectangle would be 2x10 if rotation were honoured.
  assert.strictEqual(upright.x2 - upright.x1, 10, 'still 10 wide');
  assert.strictEqual(upright.y2 - upright.y1, 2, 'and 2 tall');
}

// --- `circleContainsPoint` ----------------------------------------------------------------------
{
  // Strictly inside: a point exactly on the circumference is OUT.
  assert.strictEqual(circleContainsPoint(0, 0, 10, 0, 0), true, 'the centre is in');
  assert.strictEqual(circleContainsPoint(9.9, 0, 10, 0, 0), true, 'just inside');
  assert.strictEqual(circleContainsPoint(10, 0, 10, 0, 0), false, 'exactly on the edge is OUT');
  assert.strictEqual(circleContainsPoint(10.1, 0, 10, 0, 0), false, 'outside');
  // Measured from the given centre, in both axes.
  assert.strictEqual(circleContainsPoint(3, 4, 10, 3, 4), true, 'a moved centre');
  assert.strictEqual(circleContainsPoint(13, 4, 10, 3, 4), false, 'exactly r away from it');
  assert.strictEqual(circleContainsPoint(0, 9.9, 10, 0, 0), true, 'the y axis too');
  assert.strictEqual(circleContainsPoint(7, 7, 10, 0, 0), true, 'and the diagonal, at ~9.9');
  assert.strictEqual(circleContainsPoint(7.1, 7.1, 10, 0, 0), false, 'just past it');
}
{
  // The margin is ADDED TO THE DISTANCE, so a positive margin SHRINKS the effective circle -- a point must be
  // that far inside the edge to count. Reading it as a tolerance that widens the hit area gets the sign wrong,
  // so both directions are asserted.
  assert.strictEqual(circleContainsPoint(9, 0, 10, 0, 0, 2), false,
    'one unit inside the edge, but the margin needs two');
  assert.strictEqual(circleContainsPoint(7, 0, 10, 0, 0, 2), true, 'three units inside is enough');
  assert.strictEqual(circleContainsPoint(8, 0, 10, 0, 0, 2), false, 'exactly on the inset edge is OUT');
  assert.strictEqual(circleContainsPoint(7.9, 0, 10, 0, 0, 2), true, 'just within it');
  // A NEGATIVE margin widens the circle, which follows from the same arithmetic.
  assert.strictEqual(circleContainsPoint(10.5, 0, 10, 0, 0, -1), true, 'a negative margin admits a point outside');
  assert.strictEqual(circleContainsPoint(11, 0, 10, 0, 0, -1), false, 'but only by that much');
  // Absent or zero margin behaves identically -- `margin || 0`.
  for (const margin of [undefined, 0, null, NaN && 0]) {
    assert.strictEqual(circleContainsPoint(9.9, 0, 10, 0, 0, margin), true, `margin ${String(margin)}`);
    assert.strictEqual(circleContainsPoint(10, 0, 10, 0, 0, margin), false, `margin ${String(margin)} at the edge`);
  }
}

// --- `circleContainsRect` -----------------------------------------------------------------------
{
  // All four corners must be inside. A convex region containing every corner contains the rectangle.
  assert.strictEqual(circleContainsRect(0, 0, 10, -1, -1, 1, 1), true, 'a small rect at the centre');
  assert.strictEqual(circleContainsRect(0, 0, 10, -7, -7, 7, 7), true, 'corners at ~9.9');
  assert.strictEqual(circleContainsRect(0, 0, 10, -7.1, -7.1, 7.1, 7.1), false, 'corners just past the edge');
  // A single corner outside is enough to fail -- asserted for each corner in turn, so no corner is skipped.
  const nearlyR = 9.9;
  assert.strictEqual(circleContainsRect(0, 0, 10, -1, -1, nearlyR, nearlyR), false, 'x2/y2 corner out');
  assert.strictEqual(circleContainsRect(0, 0, 10, -nearlyR, -nearlyR, 1, 1), false, 'x1/y1 corner out');
  assert.strictEqual(circleContainsRect(0, 0, 10, -nearlyR, -1, 1, nearlyR), false, 'x1/y2 corner out');
  assert.strictEqual(circleContainsRect(0, 0, 10, -1, -nearlyR, nearlyR, 1), false, 'x2/y1 corner out');
}
{
  // Strictly inside here too: a corner exactly on the circumference is out. The corner (r/sqrt2, r/sqrt2) is at
  // exactly r.
  const onEdge = Math.sqrt(50);
  assert.strictEqual(circleContainsRect(0, 0, 10, -onEdge, -onEdge, onEdge, onEdge), false,
    'corners exactly at radius are OUT');
  assert.strictEqual(circleContainsRect(0, 0, 10, -onEdge + 0.001, -onEdge + 0.001, onEdge - 0.001, onEdge - 0.001),
    true, 'a hair inside is in');
}
{
  // Corner order does not matter -- the four tests cover every combination of the two x and two y values.
  assert.strictEqual(circleContainsRect(0, 0, 10, 7, 7, -7, -7), true, 'reversed corners');
  assert.strictEqual(circleContainsRect(0, 0, 10, -7, 7, 7, -7), true, 'one axis reversed');
  // A degenerate rectangle is just a point test.
  assert.strictEqual(circleContainsRect(0, 0, 10, 5, 5, 5, 5), true, 'a point inside');
  assert.strictEqual(circleContainsRect(0, 0, 10, 50, 50, 50, 50), false, 'a point outside');
  // Measured from the given centre.
  assert.strictEqual(circleContainsRect(100, 100, 10, 97, 97, 103, 103), true, 'an offset circle');
  assert.strictEqual(circleContainsRect(100, 100, 10, -3, -3, 3, 3), false, 'the same rect at the origin is not');
}
{
  // A zero or negative radius contains nothing, since the squared comparison is strict.
  assert.strictEqual(circleContainsRect(0, 0, 0, 0, 0, 0, 0), false, 'a zero radius contains not even its centre');
  assert.strictEqual(circleContainsPoint(0, 0, 0, 0, 0), false, 'nor does the point test');
  // A negative radius squares positive, so `circleContainsRect` treats it as its magnitude -- worth pinning as
  // the actual behaviour rather than assuming it rejects.
  assert.strictEqual(circleContainsRect(0, 0, -10, -1, -1, 1, 1), true,
    'a negative radius behaves as its magnitude, because the test squares it');
  assert.strictEqual(circleContainsPoint(1, 0, -10, 0, 0), false,
    'while the point test compares against the signed radius, so nothing is ever inside');
}

console.log('MODULE: all assertions passed');
