/**
 * Persisted suite for the straight-link geometry trio:
 *   `src/linkClipping.js`   (2 importers)  artifact 17840-17911, the `PA`..`UA` cluster
 *   `src/linkEndpoints.js`  (4 importers)  artifact 17913-18016, 18139-18163
 *   `src/linkPrimitives.js` (4 importers)  artifact 17925-17951, 17952-17983
 *
 * They are one feature read at three levels: `linkClipping` answers "how far into this node does the
 * link run", `linkEndpoints` turns that into clipped endpoints and label boxes, and `linkPrimitives`
 * emits what a renderer consumes.
 *
 * Fixture policy, learned from what went wrong elsewhere in this project:
 *  - **no left-to-right-only links.** A link along +x makes the rotation into link space the
 *    identity, so sin/cos swaps and sign flips vanish. Every clipping fixture is also run with the
 *    link pointing up or down-right.
 *  - **no square or centred boxes.** Clip boxes are off-centre and non-square, so `x1/y1` and
 *    `x2/y2` cannot be interchanged silently.
 *  - **exact fractions, not `> 0`.** A clip fraction is a number between 0 and 1 for almost any
 *    wrong geometry, so each is asserted as a value derived by hand from the shape.
 *  - **ordered call recording, never buckets.** `emitHiddenLink` is judged on the sequence of
 *    emitter calls and their full argument lists, so a missing or reordered call is visible.
 *
 * Preserved oddities pinned here rather than fixed: `rayExitFraction`'s origin arguments cancel;
 * `shapesExitFractionShrunkAndShifted` reuses a `fraction` declared outside its loop and drops a
 * circle whose fraction is exactly 0; `uprightTextAngle`'s bounds are asymmetric so that -PI/2
 * flips and +PI/2 does not; `accumulateEditRegion` records `fs` only when it creates the entry;
 * `emitLinkLabel`'s vertical padding divides `paddingScale`, not the computed padding.
 *
 * Run: node core-link-geometry.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  toLinkSpace, bandExitFraction, rayExitFraction, boxBandExitFraction, circleExitFraction,
  shapesExitFraction, shapesExitFractionShrunkAndShifted, endpointClipFraction,
  endpointClipFractionShrunk,
} from '../src/links/linkClipping.js';
import {
  nodeDrawsBorderOrFill, tightModeInset, trimLinkEnds, backOffForArrowhead, joinPointUnusable,
  uprightTextAngle, accumulateEditRegion,
} from '../src/links/linkEndpoints.js';
import { emitHiddenLink, emitLinkLabel } from '../src/links/linkPrimitives.js';
import { ARROW_AXIS_RATIO, arrowLength } from '../src/render/arrowheads.js';
import { LinkShape, ID_SUFFIX_SEPARATOR, DEFAULT_OPEN_COMBO_STYLE, STYLE } from '../src/core/constants.js';

globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement() {
    return {
      style: {}, appendChild() {}, removeChild() {},
      set innerHTML(_v) {}, offsetHeight: 10, parentNode: null, parentElement: null,
    };
  },
};

const ctx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);

/** sin/cos of the NEGATED angle, which is what the shrunk family expects. */
const negated = (angle) => ({ sin: Math.sin(-angle), cos: Math.cos(-angle) });

// =================================================================================================
// linkClipping
// =================================================================================================

// --- projection into link space -------------------------------------------------------------------
{
  // A link along +x: the rotation is the identity, so this only checks the division by length.
  const along = negated(0);
  assert.deepStrictEqual(
    toLinkSpace(10, along.sin, along.cos, 5, 5, 15, 7),
    { x: 1, y: 0.2 },
  );
  // A link pointing straight DOWN the screen. The point 10 below the origin must land at x = 1,
  // y = 0 — this is the fixture a +x-only suite cannot produce.
  const down = negated(Math.PI / 2);
  const projected = toLinkSpace(10, down.sin, down.cos, 5, 5, 5, 15);
  near(projected.x, 1, 'a point along a downward link is at x = 1');
  near(projected.y, 0, 'and at y = 0');
  // A point to the left of that downward link has POSITIVE link-space y.
  near(toLinkSpace(10, down.sin, down.cos, 5, 5, 2, 5).y, 0.3, 'sideways offset keeps its sign');
  // Diagonal link, off-axis point: both components are non-trivial.
  const diag = negated(Math.PI / 4);
  const p = toLinkSpace(10, diag.sin, diag.cos, 0, 0, 10, 0);
  near(p.x, Math.SQRT1_2, 'diagonal projection x');
  near(p.y, -Math.SQRT1_2, 'diagonal projection y');
}

// --- one edge against the band --------------------------------------------------------------------
{
  const { sin, cos } = negated(0);
  const band = (ax, ay, bx, by, halfBand = 0.2) =>
    bandExitFraction(halfBand, 10, sin, cos, 0, 0, ax, ay, bx, by);

  // Wholly above the band, and wholly below: no intersection at all.
  assert.strictEqual(band(0, 5, 10, 5), -Infinity);
  assert.strictEqual(band(0, -5, 10, -5), -Infinity);
  // Horizontal inside the band: the further endpoint, whichever way round it is given.
  assert.strictEqual(band(0, 1, 10, 1), 1);
  assert.strictEqual(band(10, 1, 0, 1), 1);
  // Vertical crossing: both clamps land on the same x.
  near(band(2, -5, 2, 5), 0.2, 'a vertical edge exits at its own x');
  // Slanted, crossing both band edges. Hand-derived: the upper clamp is at 0.7 and the lower at
  // 0.3, and the answer is the further of the two — so a `min` here would return 0.3.
  near(band(0, -5, 10, 5), 0.7, 'the further clamp wins');
  near(band(10, 5, 0, -5), 0.7, 'and does not depend on the argument order');
  // Reflected: a downward-slanting edge exits at the same place by symmetry, so also probe one
  // whose two clamps are on the same side of the band.
  near(band(0, 5, 10, -5), 0.7, 'downward slant');
  near(band(3, 0.5, 8, -0.5), 0.8, 'an edge entirely inside the band in x');
  // The UPPER endpoint wins, and it takes the un-interpolated fallback because it is inside the
  // band while the lower one is not. Every other fixture here has the two clamps ordered the other
  // way round, so the upper fallback could be replaced by the lower one unnoticed.
  near(band(8, 0.5, 3, -5), 0.8, 'the upper endpoint is inside the band and is the further one');
  // The "horizontal" shortcut is on the y difference, not the x difference. This edge is nearly
  // VERTICAL in link space (dx of 1e-6, under the 1e-5 epsilon) and steeply crossing in y, so an
  // epsilon applied to x would return `max(a.x, b.x)` = 1e-6 instead of the clamped 7e-7.
  near(band(0, -5, 0.00001, 5), 7.000000000000001e-7, 'the shortcut tests y, not x');
  // A zero band degenerates to the centre line: the crossing point, not the endpoints.
  near(band(2, -5, 2, 5, 0), 0.2, 'zero band, vertical edge');
  near(band(0, -5, 10, 5, 0), 0.5, 'zero band, slanted edge crosses at the middle');
  // An edge lying EXACTLY on the band edge is inside it: the outside test is strict.
  assert.strictEqual(band(0, 2, 10, 2), 1, 'exactly on the upper band edge still clips');
  assert.strictEqual(band(0, -2, 10, -2), 1, 'and on the lower one');
  // A gently slanted edge is NOT the horizontal case: its clamped exit is 0.5, well short of the
  // further endpoint at 1. The horizontal shortcut's epsilon has to stay tiny for this to hold.
  near(band(0, 1, 10, 3), 0.5, 'a shallow slant is still interpolated');
  // The band's height is what decides whether an edge is "outside": 0.4 up is inside a 0.5 band.
  assert.strictEqual(band(0, 4, 10, 4, 0.5), 1);
  assert.strictEqual(band(0, 4, 10, 4, 0.3), -Infinity);
}

// --- box as a ray crossing ------------------------------------------------------------------------
{
  const { sin, cos } = negated(0);
  const ray = (box, shiftX, shiftY) => rayExitFraction(10, sin, cos, box, 0, 0, shiftX, shiftY);
  // A box ahead of the origin, off-centre and non-square: two crossings, the far one wins.
  near(ray({ x1: 2, y1: -1, x2: 4, y2: 3 }), 0.4, 'the far crossing');
  // The origin inside the box: only one crossing is at a non-negative fraction, and it is taken
  // even though it is a single crossing.
  near(ray({ x1: -2, y1: -1, x2: 4, y2: 3 }), 0.4, 'one usable crossing when inside');
  // A box the link never leaves within its own length: refused, not clamped.
  assert.strictEqual(ray({ x1: 2, y1: -1, x2: 20, y2: 3 }), -Infinity);
  // The `far <= 1` bound is inclusive: a box whose far edge sits exactly at the link's end is
  // accepted, and reported as exactly 1.
  assert.strictEqual(ray({ x1: 2, y1: -1, x2: 10, y2: 3 }), 1);
  // A box entirely BEHIND the origin: both crossings are finite and negative, and the `>= 0` filter
  // drops them, leaving no crossings at all. A filter that merely rejected `-Infinity` would keep
  // two and report the nearer of them as an exit fraction.
  assert.strictEqual(ray({ x1: -8, y1: -1, x2: -2, y2: 3 }), -Infinity);
  // The cancellation asserted below is exact, so it holds on the REJECTING side too. Adding the
  // origin to the box where it should be added is what keeps the two crossings paired: with the
  // sign wrong, the near edge lands behind the origin, is filtered, and the single remaining
  // crossing at 2.0 is returned instead of being rejected for running past the link.
  assert.strictEqual(rayExitFraction(10, sin, cos, { x1: 2, y1: -1, x2: 20, y2: 3 }, 3, 0), -Infinity);
  // A box entirely off the link's line: no crossings.
  assert.strictEqual(ray({ x1: 2, y1: 5, x2: 4, y2: 7 }), -Infinity);
  // The shift moves the box, and it is SUBTRACTED — a positive shiftX moves the box back toward
  // the origin, lowering the fraction.
  near(ray({ x1: 2, y1: -1, x2: 4, y2: 3 }, 1, 0), 0.3, 'the shift is subtracted');
  near(ray({ x1: 2, y1: -1, x2: 4, y2: 3 }, -1, 0), 0.5, 'a negative shift pushes the box away');
  // A shift on y can move the box off the line entirely.
  assert.strictEqual(ray({ x1: 2, y1: -1, x2: 4, y2: 3 }, 0, -5), -Infinity);
  // A shift big enough to drag the box's near edge BEHIND the origin: the near crossing is filtered
  // out and the single remaining crossing is the far edge. This is the fixture that distinguishes
  // subtracting the shift from adding it, since with only two crossings the near one never wins.
  near(ray({ x1: 2, y1: -1, x2: 6, y2: 3 }, 5, 0), 0.1, 'a shift past the origin leaves one crossing');
  // A crossing at exactly 0 counts, so a box whose near edge sits on the origin has TWO crossings
  // and is therefore subject to the `far <= 1` test — which it fails.
  assert.strictEqual(ray({ x1: 0, y1: -1, x2: 20, y2: 3 }), -Infinity,
    'a crossing at exactly 0 is kept, so the far crossing is rejected for being past the link');
  // PRESERVED: the origin arguments cancel, so passing a non-zero origin changes nothing.
  assert.strictEqual(
    rayExitFraction(10, sin, cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 100, -50),
    rayExitFraction(10, sin, cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 0, 0),
  );
  // On a downward link the same box is not on the line at all, which a +x-only fixture cannot see.
  const down = negated(Math.PI / 2);
  assert.strictEqual(rayExitFraction(10, down.sin, down.cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 0, 0), -Infinity);
  near(rayExitFraction(10, down.sin, down.cos, { x1: -1, y1: 2, x2: 3, y2: 4 }, 0, 0), 0.4, 'downward link, box below');
}

// --- box against the band -------------------------------------------------------------------------
{
  const { sin, cos } = negated(0);
  // thickness 4 over length 10 gives a half-band of 0.2. The box's right edge governs.
  near(boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 0, 0), 0.4, 'right edge');
  // A box whose corner only just reaches the band: the answer comes from the clamped slant, so it
  // is strictly less than the box's own right edge.
  const grazing = boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: 5, x2: 6, y2: 7 }, 0, 0);
  assert.strictEqual(grazing, -Infinity, 'a box above the band clips nothing');
  // Thickness matters: a thicker link reaches a box its centre line misses.
  near(boxBandExitFraction(40, 10, sin, cos, { x1: 2, y1: 5, x2: 6, y2: 7 }, 0, 0), 0.6, 'a wide band reaches it');
  // The half-band is HALF the thickness over the length: a box 0.3 to 0.5 above the centre line is
  // outside a band of 0.2 and inside one of 0.4, so failing to halve it would clip here.
  assert.strictEqual(boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: 3, x2: 6, y2: 5 }, 0, 0), -Infinity);
  near(boxBandExitFraction(8, 10, sin, cos, { x1: 2, y1: 3, x2: 6, y2: 5 }, 0, 0), 0.6, 'twice the thickness reaches it');
  // A TALL box, whose horizontal edges are both outside the band: the answer can then only come from
  // one of the two vertical edges. Every fixture above has a horizontal edge inside the band, and a
  // horizontal edge inside the band returns `max(a.x, b.x)` — the same number the right edge gives —
  // so dropping the right edge entirely changes nothing there.
  near(boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: -5, x2: 4, y2: 5 }, 0, 0), 0.4,
    'a tall box is answered by its right edge alone');
  // A LEFTWARD link, where the box's world-left edge is the one furthest along the link. This is the
  // only arrangement in which the fourth edge is the maximum, so it is the only fixture that can see
  // that edge being mis-specified — a diagonal from (left, bottom) to (right, top) is a chord of the
  // same box and reaches only 0.34.
  const leftward = negated(Math.PI);
  near(
    boxBandExitFraction(4, 10, leftward.sin, leftward.cos, { x1: -4, y1: -5, x2: -2, y2: 5 }, 0, 0),
    0.4,
    'the left edge is the exit on a leftward link',
  );
  // PRESERVED: the origin offsets cancel here too.
  assert.strictEqual(
    boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 7, -3),
    boxBandExitFraction(4, 10, sin, cos, { x1: 2, y1: -1, x2: 4, y2: 3 }, 0, 0),
  );
}

// --- circle -----------------------------------------------------------------------------------------
{
  const { sin, cos } = negated(0);
  // Centred on the origin: the far root is radius / length.
  near(circleExitFraction(10, sin, cos, 3, 0, 0), 0.3, 'centred circle');
  // Offset along the link: (cx + r) / length, i.e. the FAR intersection, not the near one at 0.2.
  near(circleExitFraction(10, sin, cos, 3, 5, 0), 0.8, 'the far root is taken');
  // Offset across the link: the chord is shorter, so the exit is nearer.
  near(circleExitFraction(10, sin, cos, 5, 5, 3), (5 + 4) / 10, 'an off-axis centre');
  // A miss returns -Infinity so a caller's Math.max ignores it.
  assert.strictEqual(circleExitFraction(10, sin, cos, 3, 0, 10), -Infinity);
  // Tangent: discriminant exactly zero is accepted.
  near(circleExitFraction(10, sin, cos, 3, 0, 3), 0, 'a tangent circle exits at 0');
  // A circle BEHIND the origin gives a negative fraction rather than being rejected.
  assert.ok(circleExitFraction(10, sin, cos, 3, -5, 0) < 0, 'a circle behind the origin');
  // On a downward link the centre must be read through the rotation: (0, 5) is now ahead.
  const down = negated(Math.PI / 2);
  near(circleExitFraction(10, down.sin, down.cos, 3, 0, 5), 0.8, 'downward link, centre below');
  assert.strictEqual(circleExitFraction(10, down.sin, down.cos, 3, 5, 0), -Infinity, 'sideways centre misses');
}

// --- shape lists, plain ---------------------------------------------------------------------------
{
  const CIRCLE = { r: 3, cx: 5, cy: 0 };
  const BOX = { x1: 2, y1: -1, x2: 4, y2: 3 };
  // The maximum over the list: the circle reaches 0.8, the box 0.4.
  near(shapesExitFraction(4, 10, 0, [BOX, CIRCLE], 0, 0), 0.8, 'max over shapes');
  near(shapesExitFraction(4, 10, 0, [CIRCLE, BOX], 0, 0), 0.8, 'order does not matter here');
  // An empty list clips nothing, and reports it as -Infinity rather than 0.
  assert.strictEqual(shapesExitFraction(4, 10, 0, [], 0, 0), -Infinity);
  // The angle is negated internally, so callers pass the geometric angle. A downward link with a
  // box below it clips; the same box does not clip a rightward link.
  near(shapesExitFraction(4, 10, Math.PI / 2, [{ x1: -1, y1: 2, x2: 3, y2: 4 }], 0, 0), 0.4, 'angle is negated inside');
  assert.strictEqual(shapesExitFraction(4, 10, 0, [{ x1: -1, y1: 20, x2: 3, y2: 40 }], 0, 0), -Infinity);
  // The early return on > 1: a shape that swallows the link short-circuits, so a LATER shape with
  // a bigger fraction is never seen. That is observable, and pins the return as an early one.
  const HUGE = { r: 30, cx: 0, cy: 0 };
  const HUGER = { r: 60, cx: 0, cy: 0 };
  assert.strictEqual(shapesExitFraction(4, 10, 0, [HUGE, HUGER], 0, 0), 3);
  assert.strictEqual(shapesExitFraction(4, 10, 0, [HUGER, HUGE], 0, 0), 6);
  // The threshold is 1, not some larger figure: a fraction of 1.5 already short-circuits, so the
  // 6 behind it is never reached.
  assert.strictEqual(shapesExitFraction(4, 10, 0, [{ r: 15, cx: 0, cy: 0 }, HUGER], 0, 0), 1.5);
  // ...and the test is STRICT: a fraction of exactly 1 does not short-circuit, so the 6 behind it is
  // still reached. A radius of 10 over a length of 10 is exactly 1.
  assert.strictEqual(shapesExitFraction(4, 10, 0, [{ r: 10, cx: 0, cy: 0 }, HUGER], 0, 0), 6);
  // `!!shape.r` is truthiness, so a zero-radius circle is treated as a box — and a shape with
  // neither radius nor box coordinates yields NaN rather than being skipped.
  assert.ok(Number.isNaN(shapesExitFraction(4, 10, 0, [{ r: 0 }], 0, 0)), 'a zero-radius circle takes the box branch');
}

// --- shape lists, shrunk and shifted --------------------------------------------------------------
{
  const { sin, cos } = negated(0);
  const shrunk = (shapes, shiftX, shiftY, shrink) =>
    shapesExitFractionShrunkAndShifted(10, sin, cos, shapes, 0, 0, shiftX, shiftY, shrink);

  // Circles are inset by `shrink`: radius 3 at cx 5 reaches 0.8 unshrunk and 0.7 shrunk by 1.
  near(shrunk([{ r: 3, cx: 5, cy: 0 }], 0, 0, 0), 0.8, 'no shrink');
  near(shrunk([{ r: 3, cx: 5, cy: 0 }], 0, 0, 1), 0.7, 'the circle is inset');
  // The shift is subtracted from the centre.
  near(shrunk([{ r: 3, cx: 5, cy: 0 }], 2, 0, 0), 0.6, 'the centre is shifted back');
  // A circle consumed entirely by the shrink is skipped, leaving -Infinity.
  assert.strictEqual(shrunk([{ r: 3, cx: 5, cy: 0 }], 0, 0, 3), -Infinity, 'shrink equal to the radius skips it');
  assert.strictEqual(shrunk([{ r: 3, cx: 5, cy: 0 }], 0, 0, 4), -Infinity);
  // PRESERVED ASYMMETRY: boxes are NOT shrunk, so the same shrink leaves a box untouched.
  near(shrunk([{ x1: 2, y1: -1, x2: 4, y2: 3 }], 0, 0, 0), 0.4, 'box, no shrink');
  near(shrunk([{ x1: 2, y1: -1, x2: 4, y2: 3 }], 0, 0, 1), 0.4, 'box, shrink ignored');
  // ...but a box IS shifted.
  near(shrunk([{ x1: 2, y1: -1, x2: 4, y2: 3 }], 1, 0, 0), 0.3, 'box, shifted');
  // A box whose ray fraction is non-positive contributes nothing.
  assert.strictEqual(shrunk([{ x1: -8, y1: -1, x2: -2, y2: 3 }], 0, 0, 0), -Infinity);
  // Early return on > 1, same as the plain variant.
  assert.strictEqual(shrunk([{ r: 30, cx: 0, cy: 0 }, { r: 60, cx: 0, cy: 0 }], 0, 0, 0), 3);
  // PRESERVED DEFECT: a fraction of exactly 0 is falsy, so a circle that exits exactly at the link
  // origin is dropped and `best` stays -Infinity. A tangent circle at (0, 3) does exactly that.
  assert.strictEqual(shrunk([{ r: 3, cx: 0, cy: 3 }], 0, 0, 0), -Infinity, 'a zero fraction is discarded');
  // PRESERVED DEFECT: `fraction` lives outside the loop, so a skipped second shape leaves the
  // first shape's value in place and it is folded into `best` twice. Harmless here, and pinned so
  // that "fixing" it by declaring `fraction` inside the loop shows up as a behaviour change... it
  // does not change this result, which is exactly why the artifact's version survives review.
  near(shrunk([{ r: 3, cx: 5, cy: 0 }, { r: 1, cx: 9, cy: 0 }], 0, 0, 2), 0.6, 'a skipped shape keeps the stale value');
  assert.strictEqual(shrunk([], 0, 0, 0), -Infinity);
}

// --- the endpoint entry points --------------------------------------------------------------------
{
  // Bounding radius alone, converted to a fraction by dividing by the link length.
  near(endpointClipFraction(4, 10, 0, 3, undefined, 0, 0), 0.3, 'radius / length');
  // Nothing to clip against gives 0, not -Infinity: the caller wants a trim amount.
  assert.strictEqual(endpointClipFraction(4, 10, 0, 0, undefined, 0, 0), 0);
  // An empty shape list contributes -Infinity, which the Math.max against the seed absorbs — so
  // the answer is 0 and not -Infinity, unlike the shrunk variant below.
  assert.strictEqual(endpointClipFraction(4, 10, 0, undefined, [], 0, 0), 0);
  // A radius bigger than the link short-circuits before the shapes are consulted, so a shape that
  // would give a larger fraction is not seen.
  assert.strictEqual(endpointClipFraction(4, 10, 0, 15, [{ r: 100, cx: 0, cy: 0 }], 0, 0), 1.5);
  // The short-circuit is strict, so a radius of exactly the link's length does NOT skip the shapes.
  assert.strictEqual(endpointClipFraction(4, 10, 0, 10, [{ r: 60, cx: 0, cy: 0 }], 0, 0), 6);
  // Shapes can only increase the fraction.
  near(endpointClipFraction(4, 10, 0, 3, [{ r: 3, cx: 5, cy: 0 }], 0, 0), 0.8, 'shapes raise it');
  near(endpointClipFraction(4, 10, 0, 3, [{ r: 1, cx: 0, cy: 0 }], 0, 0), 0.3, 'and never lower it');
  // The angle reaches the shapes: the same box clips a downward link and not a rightward one.
  near(endpointClipFraction(4, 10, Math.PI / 2, 1, [{ x1: -1, y1: 2, x2: 3, y2: 4 }], 0, 0), 0.4, 'angle passed through');

  // The shrunk variant seeds with -Infinity, so nothing clipping is reported as no intersection.
  assert.strictEqual(endpointClipFractionShrunk(10, 0, 1, 0, undefined, 0, 0, 0, 0, 0), -Infinity);
  near(endpointClipFractionShrunk(10, 0, 1, 3, undefined, 0, 0, 0, 0, 0), 0.3, 'radius as a circle');
  near(endpointClipFractionShrunk(10, 0, 1, 3, undefined, 0, 0, 0, 0, 1), 0.2, 'radius inset by shrink');
  // A radius at or below the shrink is skipped entirely.
  assert.strictEqual(endpointClipFractionShrunk(10, 0, 1, 3, undefined, 0, 0, 0, 0, 3), -Infinity);
  // The shift is NEGATED here, unlike in the shape list: a shift of +2 in x moves the centre to
  // -2, so the exit fraction drops.
  near(endpointClipFractionShrunk(10, 0, 1, 3, undefined, 0, 0, 2, 0, 0), 0.1, 'the shift is negated');
  near(endpointClipFractionShrunk(10, 0, 1, 3, undefined, 0, 0, -2, 0, 0), 0.5, 'and the other way');
  // The y shift is negated too, which only shows on a link that is not axis-aligned in x: on a
  // downward link a shift of +2 in y moves the centre to -2, i.e. behind the source.
  const down = negated(Math.PI / 2);
  near(endpointClipFractionShrunk(10, down.sin, down.cos, 3, undefined, 0, 0, 0, 2, 0), 0.1,
    'a positive y shift moves the circle back along a downward link');
  near(endpointClipFractionShrunk(10, down.sin, down.cos, 3, undefined, 0, 0, 0, -2, 0), 0.5,
    'and a negative one moves it forward');
  // Early return above 1.
  assert.strictEqual(endpointClipFractionShrunk(10, 0, 1, 15, [{ r: 100, cx: 0, cy: 0 }], 0, 0, 0, 0, 0), 1.5);
  // Shapes raise it, with the shift handed on unnegated.
  near(
    endpointClipFractionShrunk(10, 0, 1, 3, [{ r: 3, cx: 7, cy: 0 }], 0, 0, 2, 0, 0),
    0.8,
    'the shape list subtracts the shift itself',
  );
  // The shrink is handed on to the shape list too, not only applied to the bounding radius. With no
  // bounding radius at all, the shape list is the whole answer: radius 3 at cx 5 reaches 0.8
  // unshrunk and 0.7 shrunk by 1.
  near(endpointClipFractionShrunk(10, 0, 1, 0, [{ r: 3, cx: 5, cy: 0 }], 0, 0, 0, 0, 1), 0.7,
    'the shrink reaches the shape list');
  near(endpointClipFractionShrunk(10, 0, 1, 0, [{ r: 3, cx: 5, cy: 0 }], 0, 0, 0, 0, 0), 0.8,
    'and the same list unshrunk');
}

// =================================================================================================
// linkEndpoints
// =================================================================================================

// --- does the node paint an edge to clip against? -------------------------------------------------
{
  const NO_OPTIONS = {};
  // Neither border nor fill: nothing to stop at.
  assert.strictEqual(nodeDrawsBorderOrFill({}, false, NO_OPTIONS), false);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red' }, false, NO_OPTIONS), true);
  assert.strictEqual(nodeDrawsBorderOrFill({ c: 'red' }, false, NO_OPTIONS), true);
  // An open combo is excluded whatever it paints — its border is handled by tightModeInset.
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', _combo: { open: true } }, false, NO_OPTIONS), false);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', _combo: { open: false } }, false, NO_OPTIONS), true);

  // The selected style takes precedence where present, and falls back per property.
  const selected = { selectedNode: { b: 'sel-b' } };
  assert.strictEqual(nodeDrawsBorderOrFill({}, true, selected), true, 'a selected border creates an edge');
  assert.strictEqual(nodeDrawsBorderOrFill({}, false, selected), false, 'only when selected');
  assert.strictEqual(nodeDrawsBorderOrFill({}, true, { selectedNode: {} }), false,
    'a selected style with neither falls back to the node, which has neither');
  assert.strictEqual(nodeDrawsBorderOrFill({ c: 'own' }, true, { selectedNode: {} }), true,
    'selecting a node cannot remove its outline');
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'own' }, true, { selectedNode: {} }), true,
    'the border falls back independently of the fill');
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'own' }, true, { selectedNode: { c: 'sel-c' } }), true);

  // The legacy path: BOTH dimensions explicitly sized, and the flag strictly true.
  const legacy = { legacyShapeNodeBehaviour: true };
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10, h: 20 }, false, legacy), false);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 'auto', h: 'auto' }, false, legacy), false);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10, h: 'auto' }, false, legacy), false);
  // One dimension missing, non-numeric or NaN and the node is NOT a legacy shape.
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10 }, false, legacy), true);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10, h: NaN }, false, legacy), true);
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10, h: '20' }, false, legacy), true);
  // A size of 0 counts as explicit.
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 0, h: 0 }, false, legacy), false);
  // The flag is compared with ===, so a truthy non-true value does not enable it.
  assert.strictEqual(nodeDrawsBorderOrFill({ b: 'red', w: 10, h: 20 }, false, { legacyShapeNodeBehaviour: 1 }), true);
}

// --- tight-mode inset -----------------------------------------------------------------------------
{
  const TIGHT = { tight: true };
  // Off entirely unless tight routing is on.
  assert.strictEqual(tightModeInset({}, { b: 'red' }, false, false, 7), 0);
  // An arrowhead already occupies the space.
  assert.strictEqual(tightModeInset(TIGHT, { b: 'red' }, true, false, 7), 0);
  // A node that paints an edge gets the caller's inset.
  assert.strictEqual(tightModeInset(TIGHT, { b: 'red' }, false, false, 7), 7);
  // A bare node gets nothing.
  assert.strictEqual(tightModeInset(TIGHT, {}, false, false, 7), 0);
  // The selected style reaches the predicate.
  assert.strictEqual(tightModeInset(TIGHT, {}, false, true, 7), 0);
  assert.strictEqual(tightModeInset({ tight: true, selectedNode: { c: 'sel' } }, {}, false, true, 7), 7);

  // An open combo uses its own border width instead of the inset.
  const combo = (oc) => tightModeInset(TIGHT, { b: 'red', _combo: { open: true }, oc }, false, false, 7);
  assert.strictEqual(combo({ bw: 4 }), 4);
  // `undefined` means "not overridden", so the shared default applies — not zero.
  assert.strictEqual(combo({}), DEFAULT_OPEN_COMBO_STYLE.bw);
  assert.strictEqual(DEFAULT_OPEN_COMBO_STYLE.bw, 1);
  // An explicit zero border width is honoured, via the trailing `|| 0`.
  assert.strictEqual(combo({ bw: 0 }), 0);
  // No style object at all: 0.
  assert.strictEqual(combo(undefined), 0);
}

// --- trimming both ends ---------------------------------------------------------------------------
{
  const bare = { };
  const VIEW = { unzoom: 1 };
  const OPTIONS = { arrows: 'normal' };
  /** A node with a bounding radius and no clip shapes. */
  const node = (r) => ({ _c: r, _cl: undefined });

  const trim = (over = {}) => {
    const {
      x1 = 0, y1 = 0, x2 = 100, y2 = 0, linkWidth = 2, scale = 1,
      source = node(10), target = node(20),
      sourceArrow = false, targetArrow = false, minSource = 0, minTarget = 0,
      view = VIEW, options = OPTIONS,
    } = over;
    return trimLinkEnds(
      x1, y1, x2, y2, linkWidth, scale, source, target,
      sourceArrow, targetArrow, minSource, minTarget, view, options,
    );
  };

  // Coincident endpoints: no direction to trim along.
  assert.deepStrictEqual(trim({ x2: 0, y2: 0 }), { skip: true });
  assert.deepStrictEqual(trim({ x2: 0.000005, y2: 0 }), { skip: true }, 'just inside the epsilon');
  assert.strictEqual(trim({ x2: 0.00002, y2: 0 }).skip, true, 'past the epsilon, but too short to draw');
  // The epsilon is 1e-5, and it is the ONLY thing that stops a sub-pixel link: with no bounding
  // radii nothing is trimmed, so `remaining` is 1 and the length floor is satisfied at any length.
  // A 5e-4 link therefore draws, which a looser epsilon would refuse.
  assert.deepStrictEqual(
    trim({ x2: 0.0005, source: node(0), target: node(0) }),
    { skip: false, cx1: 0, cy1: 0, cx2: 0.0005, cy2: 0 },
  );
  // Exactly ON the epsilon draws: the comparison is strict. `Math.sqrt(1e-5 * 1e-5)` is exactly
  // 1e-5 in doubles, so this really does hit the boundary.
  assert.deepStrictEqual(
    trim({ x2: 0.00001, source: node(0), target: node(0) }),
    { skip: false, cx1: 0, cy1: 0, cx2: 0.00001, cy2: 0 },
  );
  // The epsilon really is tiny: a half-pixel link between half-pixel nodes still draws.
  assert.deepStrictEqual(
    trim({ x2: 0.5, source: node(0.05), target: node(0.05) }),
    { skip: false, cx1: 0.05, cy1: 0, cx2: 0.45, cy2: 0 },
  );

  // A normal link: source radius 10 of 100 trims 0.1, target radius 20 trims 0.2.
  assert.deepStrictEqual(trim(), { skip: false, cx1: 10, cy1: 0, cx2: 80, cy2: 0 });
  // A link running RIGHT TO LEFT, which is where an unnegated target delta shows up: the clipped
  // points must move toward each other, not both to the right.
  assert.deepStrictEqual(
    trim({ x1: 100, x2: 0 }),
    { skip: false, cx1: 90, cy1: 0, cx2: 20, cy2: 0 },
  );
  // A link running DOWN the screen: the trims apply to y.
  assert.deepStrictEqual(
    trim({ x2: 0, y2: 100 }),
    { skip: false, cx1: 0, cy1: 10, cx2: 0, cy2: 80 },
  );
  // A diagonal link, so neither delta is zero and an x/y swap is visible.
  const diagonal = trim({ x2: 60, y2: 80 });
  near(diagonal.cx1, 6, 'diagonal cx1');
  near(diagonal.cy1, 8, 'diagonal cy1');
  near(diagonal.cx2, 48, 'diagonal cx2');
  near(diagonal.cy2, 64, 'diagonal cy2');

  // The caller's minimum wins when it is larger, per end independently.
  const forced = trim({ minSource: 0.3, minTarget: 0.05 });
  near(forced.cx1, 30, 'the caller-supplied source minimum applies');
  near(forced.cx2, 80, 'the target keeps the geometric trim, which is larger');
  // A falsy minimum is treated as zero rather than as a missing argument. Called directly, because
  // the helper's own destructuring default would substitute 0 before the call and prove nothing:
  // without the `|| 0` guard, `Math.max(undefined, trim)` is NaN and every clipped coordinate with it.
  assert.deepStrictEqual(
    trimLinkEnds(0, 0, 100, 0, 2, 1, node(10), node(20), false, false, undefined, undefined, VIEW, OPTIONS),
    { skip: false, cx1: 10, cy1: 0, cx2: 80, cy2: 0 },
  );
  assert.deepStrictEqual(
    trimLinkEnds(0, 0, 100, 0, 2, 1, node(10), node(20), false, false, null, null, VIEW, OPTIONS),
    { skip: false, cx1: 10, cy1: 0, cx2: 80, cy2: 0 },
  );

  // Too little left: 6px of a 100px link is 6%, and the fraction cap of 10% is larger, so the 6px
  // floor governs. Trims of 0.48 each leave 4%.
  assert.strictEqual(trim({ source: node(48), target: node(48) }).skip, true);
  assert.strictEqual(trim({ source: node(46), target: node(46) }).skip, false, '8% of 100px is over the 6px floor');
  // The floor is 6px and not 5: trims of 0.4725 each leave 5.5px, which is refused. The two
  // fixtures above straddle 6px too loosely to see a one-pixel change.
  assert.strictEqual(trim({ source: node(47.25), target: node(47.25) }).skip, true,
    '5.5px left of a 100px link is under the 6px floor');
  assert.strictEqual(trim({ source: node(46.9), target: node(46.9) }).skip, false, '6.2px is over it');
  // On a SHORT link the fraction cap takes over: 6px of a 40px link would be 15%, so the 10% cap
  // relaxes the requirement instead of tightening it.
  const short = { x2: 40, y2: 0 };
  assert.strictEqual(trim({ ...short, source: node(17.5), target: node(17.5) }).skip, false,
    '12.5% of 40px is 5px, under the 6px floor, and still drawn because of the 10% cap');
  assert.strictEqual(trim({ ...short, source: node(19), target: node(19) }).skip, true,
    'below the 10% cap it is skipped');

  // Arrowheads demand clearance. One arrowhead on a 100px link: the floor is
  // ARROW_AXIS_RATIO * arrowLength(2, 1, 1, 'normal') / 100.
  const oneArrow = (ARROW_AXIS_RATIO * arrowLength(2, 1, 1, 'normal')) / 100;
  assert.ok(oneArrow > 0.1, 'the arrow floor exceeds the length floor for this fixture');
  const trimmedTo = (1 - oneArrow) / 2;
  assert.strictEqual(trim({ sourceArrow: true, source: node(100 * trimmedTo * 0.9), target: node(100 * trimmedTo * 0.9) }).skip, false);
  assert.strictEqual(trim({ sourceArrow: true, source: node(100 * trimmedTo * 1.1), target: node(100 * trimmedTo * 1.1) }).skip, true);
  // Both ends: the clearance is multiplied by 1.5, so a link that fitted one arrow may not fit two.
  const bothFloor = oneArrow * 1.5;
  const radius = (100 * (1 - (oneArrow + bothFloor) / 2)) / 2;
  assert.strictEqual(trim({ sourceArrow: true, source: node(radius), target: node(radius) }).skip, false);
  assert.strictEqual(trim({ sourceArrow: true, targetArrow: true, source: node(radius), target: node(radius) }).skip, true);
  // The clearance multiplier is 1.5 and not 2: at radii of 39.5 the remaining 21% clears
  // 1.5 * 12.07% but not 2 * 12.07%, so this fixture is the one that pins the value rather than
  // merely its being greater than 1.
  assert.strictEqual(trim({ sourceArrow: true, targetArrow: true, source: node(39.5), target: node(39.5) }).skip,
    false, 'two arrowheads fit inside 1.5x the single-arrow clearance');
  // An arrowhead on the TARGET alone demands the same clearance — the guard is an `||`, so a
  // source-only test cannot see it being narrowed.
  assert.strictEqual(trim({ targetArrow: true, source: node(44.7), target: node(44.7) }).skip, true,
    'a target-only arrowhead still applies the clearance');
  assert.strictEqual(trim({ source: node(44.7), target: node(44.7) }).skip, false,
    'and the same geometry draws with no arrowhead at all');
  // The arrow size name and the view's unzoom both reach `arrowLength`, and `unzoom` is its size
  // FACTOR — the third argument — while `scale` is the second.
  const large = trim({ sourceArrow: true, options: { arrows: 'large' }, source: node(40), target: node(40) });
  const normal = trim({ sourceArrow: true, options: { arrows: 'normal' }, source: node(40), target: node(40) });
  assert.strictEqual(normal.skip, false);
  assert.strictEqual(large.skip, true, 'a larger arrowhead needs more room');
  assert.strictEqual(trim({ sourceArrow: true, view: { unzoom: 4 }, source: node(40), target: node(40) }).skip, true);
  assert.strictEqual(trim({ sourceArrow: true, scale: 4, source: node(40), target: node(40) }).skip, true);
  // `scale` multiplies the whole arrowhead while `unzoom` multiplies only the named size, so the
  // two are NOT interchangeable: at radii of 28 the same link draws under one and not the other.
  assert.strictEqual(trim({ sourceArrow: true, scale: 4, source: node(28), target: node(28) }).skip, true,
    'scale 4 scales the width contribution too');
  assert.strictEqual(trim({ sourceArrow: true, view: { unzoom: 4 }, source: node(28), target: node(28) }).skip, false,
    'unzoom 4 only multiplies the named size');
  // The axis ratio is applied: the arrowhead only reaches `cos(halfAngle)` of its slant length back
  // along the link, and dropping that would demand 11% more room than it needs.
  assert.strictEqual(trim({ sourceArrow: true, source: node(43.6), target: node(43.6) }).skip, false,
    'the floor is the projected length, not the slant length');
  // Exactly at the floor the link is drawn: the comparison is strict. Every value here is a binary
  // fraction, so `remaining` is exactly 6/64.
  assert.strictEqual(
    trim({ x2: 64, minSource: 0.5, minTarget: 0.40625, source: node(0), target: node(0) }).skip,
    false,
    'remaining exactly equal to the floor still draws',
  );
  // No arrowheads: the floor is not applied at all, so the same geometry draws.
  assert.strictEqual(trim({ source: node(40), target: node(40) }).skip, false);

  // The clip shapes reach `endpointClipFraction` through both ends, at the right angles: a box
  // below the source is only in the way for a downward link.
  const boxed = { _c: 1, _cl: [{ x1: -5, y1: 10, x2: 5, y2: 30 }] };
  assert.strictEqual(trimLinkEnds(
    0, 0, 0, 100, 2, 1, boxed, node(1), false, false, 0, 0, VIEW, OPTIONS,
  ).cy1, 30, 'the source shape list is consulted, in link space');
  // ...and the target end is measured along the reversed direction.
  // Clip boxes are node-local, so the target's box runs 10 to 30 back along the link.
  const targetBoxed = { _c: 1, _cl: [{ x1: -5, y1: -30, x2: 5, y2: -10 }] };
  assert.strictEqual(trimLinkEnds(
    0, 0, 0, 100, 2, 1, node(1), targetBoxed, false, false, 0, 0, VIEW, OPTIONS,
  ).cy2, 70, 'the target shape list is measured from the target, backwards');

  // The dead `thicknessForTight` parameter: passing a different thickness under tight routing with
  // an arrowhead selects a zero-thickness clip test. Unreachable from either surviving caller, and
  // pinned here so the transcription is not "simplified" away.
  const tightOpts = { arrows: 'normal', tight: true };
  const banded = { _c: 0, _cl: [{ x1: 10, y1: 4, x2: 30, y2: 8 }] };
  const withBand = trimLinkEnds(0, 0, 100, 0, 20, 1, banded, node(1), true, false, 0, 0, VIEW, tightOpts);
  const zeroBand = trimLinkEnds(0, 0, 100, 0, 20, 1, banded, node(1), true, false, 0, 0, VIEW, tightOpts, 0);
  assert.strictEqual(withBand.cx1, 30, 'the link band reaches a box beside the centre line');
  assert.strictEqual(zeroBand.cx1, 0, 'a zero-thickness test does not');
  assert.notStrictEqual(withBand.cx1, zeroBand.cx1);
  // The arrowhead is part of that condition: with no arrowhead at this end the differing thickness
  // is ignored and the full band is used again.
  const noArrow = trimLinkEnds(0, 0, 100, 0, 20, 1, banded, node(1), false, false, 0, 0, VIEW, tightOpts, 0);
  assert.strictEqual(noArrow.cx1, 30, 'without an arrowhead the band is measured at full thickness');
  // So is tight routing: the same call under NON-tight options ignores the differing thickness.
  const looseOpts = { arrows: 'normal' };
  assert.strictEqual(
    trimLinkEnds(0, 0, 100, 0, 20, 1, banded, node(1), true, false, 0, 0, VIEW, looseOpts, 0).cx1,
    30,
    'without tight routing the differing thickness is ignored',
  );
  // The two ends read their OWN arrowhead flag. A target-only arrowhead, with a clip box beside the
  // centre line at the target end: the target's test goes to zero thickness and misses the box,
  // while a target end that consulted `hasSourceArrow` would measure the full band and clip to 70.
  const targetBanded = { _c: 0, _cl: [{ x1: -30, y1: 4, x2: -10, y2: 8 }] };
  assert.strictEqual(
    trimLinkEnds(0, 0, 100, 0, 20, 1, node(1), targetBanded, false, true, 0, 0, VIEW, tightOpts, 0).cx2,
    100,
    'the target end reads hasTargetArrow, not hasSourceArrow',
  );
  assert.strictEqual(
    trimLinkEnds(0, 0, 100, 0, 20, 1, node(1), targetBanded, false, true, 0, 0, VIEW, tightOpts).cx2,
    70,
    'and at full thickness the same box does clip',
  );
}

// --- backing off for an arrowhead -----------------------------------------------------------------
{
  // A rightward link, moving the far end back: overlap is ceil(8/8) = 1, so the displacement is
  // 1 - 10 = -9 away from the far end, i.e. 9 toward it.
  assert.deepStrictEqual(backOffForArrowhead(100, 0, 0, 0, 10, 8), { x: 91, y: 0 });
  // The overlap is a CEILING: a width of 9 still gives 2, not 1.125.
  assert.deepStrictEqual(backOffForArrowhead(100, 0, 0, 0, 10, 9), { x: 92, y: 0 });
  assert.deepStrictEqual(backOffForArrowhead(100, 0, 0, 0, 10, 16), { x: 92, y: 0 });
  // A thick link and a short arrowhead pushes the endpoint OUTWARD, which is the documented case.
  assert.deepStrictEqual(backOffForArrowhead(100, 0, 0, 0, 1, 80), { x: 109, y: 0 });
  // Direction: the displacement is along the link, so a downward link moves in y.
  assert.deepStrictEqual(backOffForArrowhead(0, 100, 0, 0, 10, 8), { x: 0, y: 91 });
  // A leftward link moves the other way — this is the fixture a rightward-only one cannot see.
  assert.deepStrictEqual(backOffForArrowhead(0, 0, 100, 0, 10, 8), { x: 9, y: 0 });
  // Diagonal 3-4-5: the displacement splits by the direction cosines.
  const diag = backOffForArrowhead(30, 40, 0, 0, 10, 8);
  near(diag.x, 30 - (3 / 5) * 9, 'diagonal x');
  near(diag.y, 40 - (4 / 5) * 9, 'diagonal y');
  // Coincident ends divide by zero and yield NaN. Transcribed as found; callers screen for this
  // via `trimLinkEnds` before getting here.
  assert.ok(Number.isNaN(backOffForArrowhead(0, 0, 0, 0, 10, 8).x));
}

// --- is the curve's join point usable? ------------------------------------------------------------
{
  const node = { x: 0, y: 0, _c: 10 };
  // Inside the node: the clip fraction over `distance + width` exceeds 1.
  assert.strictEqual(joinPointUnusable(5, 0, node, 2, 0, 1, 0), true);
  // Outside it by more than the width allowance: usable.
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, 0, 1, 0), false);
  // The span measured is `distance + width`, so the boundary is at `distance = radius - width`: a
  // join 7 out of a radius-10 node with a width of 2 is unusable, and one 9 out is fine.
  assert.strictEqual(joinPointUnusable(7, 0, node, 2, 0, 1, 0), true);
  assert.strictEqual(joinPointUnusable(9, 0, node, 2, 0, 1, 0), false);
  // Widening the link moves that boundary, which is what shows the width is added to the span.
  assert.strictEqual(joinPointUnusable(9, 0, node, 0.5, 0, 1, 0), true);
  // The node's own centre is used, not the origin.
  assert.strictEqual(joinPointUnusable(20, 0, { x: 15, y: 0, _c: 10 }, 2, 0, 1, 0), true);
  // Off-axis: distance is Euclidean, so a join 20 above a radius-10 node is fine.
  assert.strictEqual(joinPointUnusable(0, 20, node, 2, 0, 1, 0), false);

  // The projection test is opt-in and independent: a join outside the node that does not reach far
  // enough ALONG the link is still unusable.
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, 30, 1, 0), true, 'projection short of the minimum');
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, 20, 1, 0), false, 'exactly the minimum is enough');
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, 0, 1, 0), false, 'zero disables the test');
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, -5, 1, 0), false, 'so does a negative minimum');
  // The direction decides the projection: the same join projects to 0 along a perpendicular link.
  assert.strictEqual(joinPointUnusable(20, 0, node, 2, 5, 0, 1), true, 'projected onto y instead');
  assert.strictEqual(joinPointUnusable(0, 20, node, 2, 5, 0, 1), false);
  // A join behind the node projects negative, which fails any positive minimum...
  assert.strictEqual(joinPointUnusable(-20, 0, node, 2, 5, 1, 0), true);
  // ...but NOT a minimum of 0, because the guard makes the whole test opt-in. A negative projection
  // with no minimum asked for is still usable.
  assert.strictEqual(joinPointUnusable(-20, 0, node, 2, 0, 1, 0), false);
  // A clip fraction of exactly 1 is usable: radius 10 over a span of distance 8 plus width 2.
  assert.strictEqual(joinPointUnusable(8, 0, node, 2, 0, 1, 0), false, 'exactly covered is still usable');
  assert.strictEqual(joinPointUnusable(7.9, 0, node, 2, 0, 1, 0), true);
  // PRESERVED COARSENING: the node's detailed clip shapes are deliberately NOT consulted, only its
  // bounding radius — so a shape list that would swallow the join changes nothing.
  const shaped = { x: 0, y: 0, _c: 10, _cl: [{ r: 100, cx: 0, cy: 0 }] };
  assert.strictEqual(joinPointUnusable(20, 0, shaped, 2, 0, 1, 0), false, 'shape lists are ignored here');
}

// --- upright label angles -------------------------------------------------------------------------
{
  const QUARTER = Math.PI / 2;
  // Comfortably readable: unchanged.
  assert.strictEqual(uprightTextAngle(0), 0);
  assert.strictEqual(uprightTextAngle(1), 1);
  assert.strictEqual(uprightTextAngle(-1), -1);
  // Past vertical: flipped by half a turn.
  near(uprightTextAngle(3), 3 + Math.PI, 'past vertical');
  near(uprightTextAngle(QUARTER + 0.02), QUARTER + 0.02 + Math.PI, 'just past the tolerance');
  // Inside the tolerance: not flipped, so a label a hair off vertical does not oscillate.
  assert.strictEqual(uprightTextAngle(QUARTER + 0.005), QUARTER + 0.005);
  // THE ASYMMETRY. `+PI/2` does not flip...
  assert.strictEqual(uprightTextAngle(QUARTER), QUARTER);
  // ...while `-PI/2` does, and lands on `+PI/2` — so both verticals render at the same angle.
  near(uprightTextAngle(-QUARTER), QUARTER, 'the two verticals agree');
  // The lower bound is `-PI/2 + tolerance`, not `-PI/2 - tolerance`: an angle just ABOVE -PI/2
  // still flips.
  near(uprightTextAngle(-QUARTER + 0.005), -QUARTER + 0.005 + Math.PI, 'inside the asymmetric bound');
  assert.strictEqual(uprightTextAngle(-QUARTER + 0.02), -QUARTER + 0.02, 'and above it, it does not');
  // Both comparisons are strict, so an angle exactly on either bound is left alone.
  assert.strictEqual(uprightTextAngle(QUARTER + 0.01), QUARTER + 0.01, 'exactly on the upper bound');
  assert.strictEqual(uprightTextAngle(-QUARTER + 0.01), -QUARTER + 0.01, 'exactly on the lower bound');
}

// --- edit regions ---------------------------------------------------------------------------------
{
  const BOX = { x1: 10, y1: 20, x2: 30, y2: 26 };
  // First call creates the entry, records the font size, and clears `hib`.
  const item = {};
  accumulateEditRegion(item, BOX, 12, false, {});
  assert.deepStrictEqual(item._edit, [{ fs: 12, x1: 10, y1: 20, x2: 30, y2: 26, hib: false }]);
  // The box is COPIED, not stored: mutating the caller's box afterwards must not move the region.
  const mutable = { x1: 0, y1: 0, x2: 1, y2: 1 };
  const copied = {};
  accumulateEditRegion(copied, mutable, 12, false, {});
  mutable.x2 = 99;
  assert.strictEqual(copied._edit[0].x2, 1);

  // A second call for the same index UNIONS, taking the outer bound on each side...
  accumulateEditRegion(item, { x1: 5, y1: 25, x2: 20, y2: 40 }, 30, false, {});
  assert.deepStrictEqual(item._edit[0], { fs: 12, x1: 5, y1: 20, x2: 30, y2: 40, hib: false });
  // ...and PRESERVED: `fs` keeps the FIRST font size, not the largest.
  assert.strictEqual(item._edit[0].fs, 12);
  // A union never shrinks the box.
  accumulateEditRegion(item, { x1: 15, y1: 30, x2: 16, y2: 31 }, 8, false, {});
  assert.deepStrictEqual(item._edit[0], { fs: 12, x1: 5, y1: 20, x2: 30, y2: 40, hib: false });
  // `hib` is cleared on every call, not only on creation.
  item._edit[0].hib = true;
  accumulateEditRegion(item, BOX, 12, false, {});
  assert.strictEqual(item._edit[0].hib, false);

  // Separate slots are independent, and the array is sparse where slots were skipped.
  const indexed = {};
  accumulateEditRegion(indexed, BOX, 12, false, {}, 2);
  assert.strictEqual(indexed._edit.length, 3);
  assert.strictEqual(indexed._edit[0], undefined);
  assert.deepStrictEqual(indexed._edit[2], { fs: 12, x1: 10, y1: 20, x2: 30, y2: 26, hib: false });
  // The default index is 0.
  accumulateEditRegion(indexed, { x1: 0, y1: 0, x2: 1, y2: 1 }, 9, false, {});
  assert.strictEqual(indexed._edit[0].fs, 9);
  assert.deepStrictEqual(indexed._edit[2], { fs: 12, x1: 10, y1: 20, x2: 30, y2: 26, hib: false });

  // `_cl` gains a copy only when avoidance is on, the label is visible, and `_cl` exists.
  const avoided = { _cl: [] };
  accumulateEditRegion(avoided, BOX, 12, true, { avoidLabels: true });
  assert.deepStrictEqual(avoided._cl, [{ x1: 10, y1: 20, x2: 30, y2: 26 }]);
  // ...and the entry has no `fs` or `hib`, unlike the edit region.
  assert.deepStrictEqual(Object.keys(avoided._cl[0]), ['x1', 'y1', 'x2', 'y2']);
  // The avoidance entry is a COPY too, as the edit region is: pushing the caller's box would let a
  // caller that reuses one scratch box for every label overwrite the whole list.
  const reused = { x1: 1, y1: 2, x2: 3, y2: 4 };
  const reusing = { _cl: [] };
  accumulateEditRegion(reusing, reused, 12, true, { avoidLabels: true });
  reused.x1 = 77;
  reused.y2 = 88;
  assert.deepStrictEqual(reusing._cl[0], { x1: 1, y1: 2, x2: 3, y2: 4 });
  assert.notStrictEqual(reusing._cl[0], reused);
  accumulateEditRegion(avoided, BOX, 12, false, { avoidLabels: true });
  assert.strictEqual(avoided._cl.length, 1, 'an invisible label is not avoided');
  accumulateEditRegion(avoided, BOX, 12, true, {});
  assert.strictEqual(avoided._cl.length, 1, 'nor is one when avoidance is off');
  const noList = {};
  accumulateEditRegion(noList, BOX, 12, true, { avoidLabels: true });
  assert.strictEqual(noList._cl, undefined, 'the list is not created here');
  // Every visible call appends, so a two-part label contributes two entries.
  accumulateEditRegion(avoided, { x1: 1, y1: 2, x2: 3, y2: 4 }, 12, true, { avoidLabels: true });
  assert.deepStrictEqual(avoided._cl[1], { x1: 1, y1: 2, x2: 3, y2: 4 });
}

// =================================================================================================
// linkPrimitives
// =================================================================================================

/** Records every emitter call in order, with its full argument list. */
const recorder = () => {
  const calls = [];
  const record = (name) => (...args) => { calls.push([name, args]); };
  return {
    calls,
    names: () => calls.map(([name]) => name),
    line: record('line'),
    arc: record('arc'),
    bezier: record('bezier'),
    triangle: record('triangle'),
    text: record('text'),
    setHiddenByGenerator: record('setHiddenByGenerator'),
    setAnchorPosition: record('setAnchorPosition'),
  };
};

// --- the hidden link ------------------------------------------------------------------------------
{
  const source = { _sx: 10, _sy: 20 };
  const target = { _sx: 30, _sy: 90 };
  const hidden = (shape, hasSourceArrow = true, hasTargetArrow = true, colour2 = 'c2', labelItem = undefined) => {
    const emitter = recorder();
    emitHiddenLink(
      emitter, 'L1', hasSourceArrow, hasTargetArrow, source, target,
      'c1', colour2, 3, shape, 'dashed', 7, 'flow', labelItem,
    );
    return emitter;
  };

  // A straight link: hide first, then the body, then the two arrowheads, then exactly three
  // anchors. The ORDER is the assertion — a bucketed count could not see a missing hide call.
  assert.deepStrictEqual(hidden('line').names(), [
    'setHiddenByGenerator', 'line', 'triangle', 'triangle',
    'setAnchorPosition', 'setAnchorPosition', 'setAnchorPosition',
  ]);
  // Anything unrecognised is a straight line too.
  assert.deepStrictEqual(hidden('spline').names()[1], 'line');
  // An arc emits an arc, with its offset, and a bezier the shared degenerate curve.
  assert.deepStrictEqual(hidden('arc').names()[1], 'arc');
  assert.deepStrictEqual(hidden('bezier').names()[1], 'bezier');

  // Every argument of the body primitive, zeroed but not otherwise altered.
  assert.deepStrictEqual(hidden('line').calls[1], ['line', [0, 0, 0, 0, 'c1', 'c2', 3, 'L1', 'dashed', 'flow']]);
  assert.deepStrictEqual(hidden('arc').calls[1],
    ['arc', [0, 0, 0, 0, 0, 'c1', 'c2', 3, 'L1', 'dashed', false, 7, 'flow']]);
  const bezierCall = hidden('bezier').calls[1];
  assert.deepStrictEqual(bezierCall[1].slice(1), ['c1', 'c2', 3, 'L1', 'dashed', 'flow']);
  assert.deepStrictEqual(bezierCall[1][0], { xs: [0, 0, 0, 0], ys: [0, 0, 0, 0], midpoint: 0.5, joinFraction: 1 });
  // Shared and frozen, so nothing downstream can mutate it into a real curve.
  assert.ok(Object.isFrozen(bezierCall[1][0]));
  assert.strictEqual(hidden('bezier').calls[1][1][0], bezierCall[1][0], 'the same object every time');

  // The arrowheads carry the SHAPE they belong to, so a renderer positions them correctly.
  assert.strictEqual(hidden('line').calls[2][1][12], LinkShape.Line);
  assert.strictEqual(hidden('arc').calls[2][1][12], LinkShape.Arc);
  assert.strictEqual(hidden('bezier').calls[2][1][12], LinkShape.Bezier);
  assert.strictEqual(hidden('spline').calls[2][1][12], LinkShape.Line);
  // Both arrowheads carry it, not just the source one — the second triangle's tag is a separate
  // literal in the source and can be hardcoded without any source-side assertion noticing.
  assert.strictEqual(hidden('arc').calls[3][1][12], LinkShape.Arc);
  assert.strictEqual(hidden('bezier').calls[3][1][12], LinkShape.Bezier);
  assert.strictEqual(hidden('line').calls[3][1][12], LinkShape.Line);

  // The ids: base id, separator, then `a1` and `a2`.
  assert.strictEqual(hidden('line').calls[2][1][10], `L1${ID_SUFFIX_SEPARATOR}a1`);
  assert.strictEqual(hidden('line').calls[3][1][10], `L1${ID_SUFFIX_SEPARATOR}a2`);
  // Colours: the source always takes the first, the target falls back to it.
  assert.deepStrictEqual(hidden('line').calls[2][1].slice(0, 12),
    [0, 0, 0, 0, 0, 0, 'c1', -1, 'c1', true, `L1${ID_SUFFIX_SEPARATOR}a1`, -1]);
  assert.deepStrictEqual(hidden('line').calls[3][1],
    [0, 0, 0, 0, 0, 0, 'c2', -1, 'c2', true, `L1${ID_SUFFIX_SEPARATOR}a2`, -1, LinkShape.Line]);
  assert.deepStrictEqual(hidden('line', true, true, '').calls[3][1].slice(6, 10), ['c1', -1, 'c1', true]);
  {
    const emitter = recorder();
    emitHiddenLink(emitter, 'L1', true, true, source, target, 'c1', undefined, 3, 'line', 'dashed', 7, 'flow');
    assert.deepStrictEqual(emitter.calls[3][1].slice(6, 10), ['c1', -1, 'c1', true],
      'a single-colour link gives both arrowheads that colour');
    assert.strictEqual(emitter.calls[1][1][5], undefined, 'the body keeps the absent second colour');
  }

  // Each arrowhead is emitted only when it exists, and the anchors still follow.
  assert.deepStrictEqual(hidden('line', false, true).names(), [
    'setHiddenByGenerator', 'line', 'triangle',
    'setAnchorPosition', 'setAnchorPosition', 'setAnchorPosition',
  ]);
  assert.strictEqual(hidden('line', false, true).calls[2][1][10], `L1${ID_SUFFIX_SEPARATOR}a2`);
  assert.strictEqual(hidden('line', true, false).calls[2][1][10], `L1${ID_SUFFIX_SEPARATOR}a1`);
  assert.deepStrictEqual(hidden('line', false, false).names(), [
    'setHiddenByGenerator', 'line',
    'setAnchorPosition', 'setAnchorPosition', 'setAnchorPosition',
  ]);

  // The three anchors are parked off-screen at the documented magnitude, with slot indices 0, 1, 2.
  const anchors = hidden('line').calls.slice(4);
  assert.deepStrictEqual(anchors.map(([, args]) => args), [
    ['L1', 9007199254740, 9007199254740, 0, 0],
    ['L1', 9007199254740, 9007199254740, 0, 1],
    ['L1', 9007199254740, 9007199254740, 0, 2],
  ]);
  assert.ok(9007199254740 < Number.MAX_SAFE_INTEGER);

  // The label position is the TRUE midpoint of the two nodes, not the parked value — a hidden link
  // must still answer where its label is. The two nodes differ on both axes.
  const labelItem = { pos: { t: {} } };
  hidden('line', true, true, 'c2', labelItem);
  assert.deepStrictEqual(labelItem.pos.t, { lx: 20, ly: 55 });
}

// --- one link label -------------------------------------------------------------------------------
{
  const label = (over = {}) => {
    const {
      lines = ['AB'], centreX = 100, topY = 50, baseId = 'L1', shrinkToFit = false,
      useFullOffset = false, maxWidth = 1000, measuredWidth = 12, fontSize = 10,
      anchorKey = undefined, paddingScale = 2, options = { labelOffset: 5 }, item = undefined,
      anchorIndex = 0, isBold = true, context = ctx, fontFamily = 'Text-Face',
    } = over;
    const emitter = recorder();
    const visible = emitLinkLabel(
      context, emitter, lines, centreX, topY, baseId, false, 'fc', 'bc', isBold, item, shrinkToFit,
      useFullOffset, maxWidth, measuredWidth, 'the-unused-argument', fontSize, fontFamily,
      anchorKey, paddingScale, options, anchorIndex,
    );
    return { emitter, visible };
  };

  // The box. padding = wmargin * paddingScale = 8; left = 100 - 6 = 94;
  // baseline = 50 + 5 + paddingScale/2 = 56; y1 = baseline - size = 46.
  const { emitter, visible } = label();
  assert.strictEqual(visible, true);
  assert.deepStrictEqual(emitter.names(), ['text']);
  const args = emitter.calls[0][1];
  assert.strictEqual(STYLE.wmargin, 4);
  assert.deepStrictEqual(args.slice(13, 20), [86, 46, 114, 56, 'bc', 8, 0]);
  // The text's y is the box's vertical centre, not the baseline.
  assert.strictEqual(args[1], 51);
  // The rest of the call, in order.
  assert.deepStrictEqual(args.slice(0, 13),
    [100, 51, ['AB'], 'fc', 10, true, `L1${ID_SUFFIX_SEPARATOR}t`, 0, 'Text-Face', true, 12, false, false]);

  // The anchor key defaults to `t` and is otherwise appended verbatim.
  assert.strictEqual(label({ anchorKey: 't2' }).emitter.calls[0][1][6], `L1${ID_SUFFIX_SEPARATOR}t2`);
  assert.strictEqual(label({ anchorKey: '' }).emitter.calls[0][1][6], `L1${ID_SUFFIX_SEPARATOR}t`);

  // `useFullOffset` does double duty: full vertical padding, and the option's label offset.
  const full = label({ useFullOffset: true }).emitter.calls[0][1];
  assert.deepStrictEqual(full.slice(13, 20), [86, 47, 114, 57, 'bc', 8, 5]);
  // The vertical padding divides `paddingScale`, NOT the computed padding. Transcribed as found:
  // with paddingScale 2 the half offset is 1, not 4.
  const scaled = label({ paddingScale: 8 }).emitter.calls[0][1];
  assert.deepStrictEqual(scaled.slice(13, 20), [62, 49, 138, 59, 'bc', 32, 0]);

  // Empty text: nothing emitted, `false` returned, but the edit region is still recorded so a
  // click where the label would be starts an edit.
  const empty = label({ lines: [], item: {} });
  assert.strictEqual(empty.visible, false);
  assert.deepStrictEqual(empty.emitter.names(), []);

  // The edit region uses the box and the FINAL size, and passes visibility through.
  const item = {};
  label({ item });
  assert.deepStrictEqual(item._edit, [{ fs: 10, x1: 86, y1: 46, x2: 114, y2: 56, hib: false }]);
  const avoided = { _cl: [] };
  label({ item: avoided, options: { labelOffset: 5, avoidLabels: true } });
  assert.deepStrictEqual(avoided._cl, [{ x1: 86, y1: 46, x2: 114, y2: 56 }]);

  // The fitting loop. It is entered on the CALLER's width, then re-measures itself: 'AB' at 10pt
  // measures round(2*6*10/26) = 5, so a maxWidth of 4 forces steps of 0.85 until it fits.
  const fitted = label({ shrinkToFit: true, maxWidth: 4, measuredWidth: 12 });
  const fittedArgs = fitted.emitter.calls[0][1];
  assert.ok(fittedArgs[4] < 10, 'the size shrank');
  near(fittedArgs[4], 10 * 0.85, 'exactly one shrink step, which is all it takes to fit');
  assert.strictEqual(fittedArgs[10], 4, 'the emitted width is the re-measured one');
  // Not asked to fit: the caller's width is emitted unchanged even though it overflows.
  const unfitted = label({ shrinkToFit: false, maxWidth: 4, measuredWidth: 12 }).emitter.calls[0][1];
  assert.strictEqual(unfitted[4], 10);
  assert.strictEqual(unfitted[10], 12);
  // PRESERVED: the entry test uses the caller's figure, so a caller who understates the width
  // keeps the full font size even though the real text does not fit.
  const understated = label({ shrinkToFit: true, maxWidth: 4, measuredWidth: 3 }).emitter.calls[0][1];
  assert.strictEqual(understated[4], 10, 'the loop is never entered');
  assert.strictEqual(understated[10], 3, "and the caller's width is emitted");
  // A width exactly at the limit does not shrink: the test is strict.
  assert.strictEqual(label({ shrinkToFit: true, maxWidth: 12, measuredWidth: 12 }).emitter.calls[0][1][4], 10);
  // Multi-line text is measured as the joined array, which is what `measureText` receives.
  const twoLines = label({ shrinkToFit: true, maxWidth: 4, lines: ['AB', 'CD'] }).emitter.calls[0][1];
  assert.deepStrictEqual(twoLines[2], ['AB', 'CD']);
  assert.ok(twoLines[4] < 10 * 0.85, 'a longer measurement takes more steps');
  assert.ok(twoLines[10] <= 4, 'and still ends up inside the limit');

  // The re-measurement inside the loop carries the label's own weight. This face measures bold text
  // wider, so a loop that dropped `isBold` would stop a step early.
  const boldFace = {
    font: '',
    measureText(text) {
      return { width: String(text).length * (this.font.includes(' bold ') ? 30 : 6) };
    },
  };
  const bolded = label({
    shrinkToFit: true, maxWidth: 4, measuredWidth: 99, context: boldFace,
    fontFamily: 'Weighted-Face', isBold: true,
  }).emitter.calls[0][1];
  const unbolded = label({
    shrinkToFit: true, maxWidth: 4, measuredWidth: 99, context: boldFace,
    fontFamily: 'Weighted-Face', isBold: false,
  }).emitter.calls[0][1];
  assert.ok(bolded[4] < unbolded[4], 'bold text has to shrink further to fit');

  // The anchor index is passed through, not defaulted.
  assert.strictEqual(label({ anchorIndex: 3 }).emitter.calls[0][1][7], 3);

  // The edit region gets the FINAL size, so a shrunken label reports the size it was drawn at.
  const shrunkItem = {};
  label({ shrinkToFit: true, maxWidth: 4, measuredWidth: 12, item: shrunkItem });
  near(shrunkItem._edit[0].fs, 10 * 0.85, 'the edit region records the shrunken size');
  // ...and an invisible label is not added to the avoidance list, though it does get a region.
  const invisible = { _cl: [] };
  label({ lines: [], item: invisible, options: { labelOffset: 5, avoidLabels: true } });
  assert.strictEqual(invisible._cl.length, 0, 'an empty label is not avoided');
  assert.strictEqual(invisible._edit.length, 1, 'but it still has an edit region');
}

console.log('core-link-geometry: all assertions passed');
