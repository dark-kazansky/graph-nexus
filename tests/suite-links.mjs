/**
 * Persisted suite for the link stack:
 *
 *   src/linkGeometry.js          src/arcLinkGeometry.js     src/bezierLinkGeometry.js
 *   src/linkRendering.js         src/arcLinkRendering.js    src/internalLinkDetours.js
 *   src/linkAggregation.js       src/bezierEasing.js
 *
 * Everything here is asserted as a RELATIONSHIP rather than as a transcribed coordinate, because the
 * coordinates are the output of four or five composed helpers and pinning them literally would pin the
 * composition rather than the behaviour. So: endpoints land on node boundaries at the node's own radius;
 * a self loop closes; parallel links fan symmetrically about the straight line; an arc's sagitta grows
 * with its index; easing is monotone with f(0)=0 and f(1)=1; aggregation groups parallel links and
 * conserves the child count.
 *
 * Rendering is exercised through a recording emitter double, and the assertions are about the emitted
 * PRIMITIVE SEQUENCE — `['line']`, `['arc', 'triangle', 'triangle']`, `['hidden', 'bezier', 'anchor',
 * 'anchor', 'anchor']` — because that sequence is the module's actual contract with the renderer. A
 * renderer diffs primitive lists between frames, so the ORDER and the COUNT matter as much as the
 * coordinates.
 *
 * Run: node tests/suite-links.mjs
 */
import assert from 'node:assert';

import {
  clipShapeBounds, collapseDegenerateHalf, isTooShortForDecoration,
} from '../src/linkGeometry.js';
import {
  arcEndpointsInsideShape, arcEndpointsVisible, circleBoxAngles, circleCircleAngles,
  circleHorizontalSegmentAngles, circleVerticalSegmentAngles, foldTrimAngle, trimArcAngleToNode,
} from '../src/arcLinkGeometry.js';
import {
  clipBezierToNodes, clipFractionWithProjectionLimit, findBezierEndpoint,
  measureBezierMidpoint, trimBezierControlPoints,
} from '../src/bezierLinkGeometry.js';
import {
  buildBezierControlPoints, emitBezierLink, emitStraightLink, LABEL_FRACTIONS, placeBezierAnchors,
} from '../src/linkRendering.js';
import { emitArcArrowhead, emitArcLink, emitLinkHalos } from '../src/arcLinkRendering.js';
import {
  applyOrientationToLevels, assignInternalLinkOffsets, ORIENTATIONS, toNonNegativeNumber,
} from '../src/internalLinkDetours.js';
import { createAggregateLinkManager } from '../src/linkAggregation.js';
import { cubicBezierEase, defaultEase, linearEase } from '../src/bezierEasing.js';
import { FINE_QUADRATURE, FINE_SAMPLE_COUNT } from '../src/bezierMath.js';
import { LAYER } from '../src/layerStack.js';
import { INTERNAL_HALO_KEYS } from '../src/styleProperties.js';
import { STYLE } from '../src/constants.js';

// ==================================================================================================
// Harness
// ==================================================================================================

/**
 * An emitter double that records the primitive sequence.
 *
 * The method names are the ones the link emitters actually call: `line`, `arc`, `bezier`, `triangle`
 * (arrowheads), `setAnchorPosition` (label anchors), `setHiddenByGenerator` (the whole-group
 * suppression flag), and `getLayer`/`setLayer` for the halo pass. Recording `setLayer` as a primitive
 * is deliberate — the halo pass's contract includes RESTORING the previous layer, and that is only
 * observable as a second call at the end of the sequence.
 */
const recordingEmitter = () => {
  const calls = [];
  let layer = 'BASE';
  const record = kind => (...args) => calls.push({ kind, args });
  return {
    calls,
    /** The primitive sequence, which is what most of the rendering assertions compare. */
    kinds: () => calls.map(call => call.kind),
    of: kind => calls.filter(call => call.kind === kind),
    line: record('line'),
    arc: record('arc'),
    bezier: record('bezier'),
    triangle: record('triangle'),
    text: record('text'),
    setAnchorPosition: record('anchor'),
    setHiddenByGenerator: record('hidden'),
    getLayer: () => layer,
    setLayer(next) {
      layer = next;
      calls.push({ kind: 'setLayer', args: [next] });
    },
  };
};

/**
 * A node double. `x`/`y` are the model position and `_sx`/`_sy` the screen position; the modules read
 * one or the other and the difference matters (see the note in `trimArcAngleToNode`), so both are set
 * and kept equal unless a test is specifically about the split. `_c` is the bounding radius, `b`/`c`
 * the border and fill that make `nodeDrawsBorderOrFill` true.
 */
const node = (over = {}) => ({
  x: 0, y: 0, _sx: 0, _sy: 0, _c: 20, b: '#000', c: '#fff', ...over,
});

/** A node placed at one point, with model and screen coordinates agreeing. */
const nodeAt = (x, y, over = {}) => node({ x, y, _sx: x, _sy: y, ...over });

const viewOptions = () => ({ unzoom: 1 });
const options = (over = {}) => ({ arrows: 'normal', tight: false, ...over });

/** A label item with the main position present and one of the two end positions. */
const labelItem = () => ({ pos: { t: {}, t1: {}, t2: {} }, present: { t1: true, t2: false } });

/** Emits a straight link with the module's positional argument shape, and returns the emitter. */
const straight = (source, target, over = {}) => {
  const emitter = recordingEmitter();
  const settings = {
    id: 'L', a1: false, a2: false, minSource: 0, minTarget: 0, offset: 0,
    colour: '#f00', colour2: undefined, width: 2, scale: 1, lineStyle: 'solid',
    selected: false, label: undefined, options: options(), ...over,
  };
  const drawn = emitStraightLink(
    emitter, settings.id, source, target, settings.a1, settings.a2,
    settings.minSource, settings.minTarget, settings.offset,
    settings.colour, settings.colour2, settings.width, settings.scale, settings.lineStyle,
    settings.selected, undefined, settings.label, viewOptions(), settings.options,
  );
  return { emitter, drawn, settings };
};

/** Emits an arc link with the same positional shape, and returns the emitter plus the arc call. */
const arc = (source, target, over = {}) => {
  const emitter = recordingEmitter();
  const view = over.viewOptions || viewOptions();
  const settings = {
    id: 'A', a1: false, a2: false, minSource: 0, minTarget: 0, offset: 30,
    colour: '#f00', colour2: undefined, width: 2, scale: 1, lineStyle: 'solid',
    selected: false, label: undefined, options: options(), ...over,
  };
  const drawn = emitArcLink(
    emitter, settings.id, source, target, settings.a1, settings.a2,
    settings.minSource, settings.minTarget, settings.offset,
    settings.colour, settings.colour2, settings.width, settings.scale, settings.lineStyle,
    settings.selected, undefined, settings.label, view, settings.options,
  );
  const arcCall = emitter.of('arc')[0];
  const shape = arcCall && {
    cx: arcCall.args[0], cy: arcCall.args[1], r: arcCall.args[2],
    start: arcCall.args[3], end: arcCall.args[4], offset: arcCall.args[11],
  };
  return { emitter, drawn, shape, view };
};

/** A point on an arc, given the recorded `{cx, cy, r}` and an angle. */
const onArc = (shape, angle) => ({
  x: shape.cx + shape.r * Math.cos(angle),
  y: shape.cy + shape.r * Math.sin(angle),
});

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// ==================================================================================================
// bezierEasing.js -- monotone on [0,1], pinned at both ends
// ==================================================================================================
{
  // `linearEase` is the fraction itself, CLAMPED. The clamp is the whole content of the function, so
  // it is checked on both sides and at the two boundaries.
  assert.strictEqual(linearEase(0), 0);
  assert.strictEqual(linearEase(1), 1);
  assert.strictEqual(linearEase(0.37), 0.37, 'inside the range it is the identity');
  assert.strictEqual(linearEase(-5), 0, 'clamped below');
  assert.strictEqual(linearEase(4), 1, 'clamped above');

  // THE THREE PROPERTIES EVERY EASING CURVE MUST HAVE: f(0) = 0, f(1) = 1, and monotone in between.
  // An animation that violated any of them would jump at its start, overshoot its end, or run
  // backwards mid-flight. Asserted for `defaultEase` and for a spread of control points.
  const curves = [
    ['default', defaultEase],
    ['identity', f => cubicBezierEase(f, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1)],
    ['ease-in', f => cubicBezierEase(f, 0.42, 0, 1, 1, 1)],
    ['ease-out', f => cubicBezierEase(f, 0, 0, 0.58, 1, 1)],
    ['ease-in-out', f => cubicBezierEase(f, 0.42, 0, 0.58, 1, 1)],
    ['flat start', f => cubicBezierEase(f, 0.25, 0.01, 0.25, 1, 1)],
  ];
  for (const [name, ease] of curves) {
    assert.ok(Math.abs(ease(0)) < 1e-9, `${name}: f(0) = 0`);
    assert.ok(Math.abs(ease(1) - 1) < 1e-6, `${name}: f(1) = 1 (${ease(1)})`);
    let previous = -Infinity;
    for (let step = 0; step <= 40; step++) {
      const value = ease(step / 40);
      assert.ok(value >= previous - 1e-9, `${name}: monotone at ${step / 40} (${value} < ${previous})`);
      assert.ok(value >= -1e-9 && value <= 1 + 1e-6, `${name}: stays in [0,1] (${value})`);
      previous = value;
    }
  }
}
{
  // THE IDENTITY CURVE IS THE SOLVER'S OWN CHECK. `cubic-bezier(1/3, 1/3, 2/3, 2/3)` is the straight
  // line through (0,0) and (1,1) evenly parameterised, so easing must be a no-op. This is the one
  // curve whose answer is known in closed form, which makes it the only assertion here that catches a
  // solver that converges to the wrong root.
  for (const fraction of [0.05, 0.25, 0.5, 0.75, 0.95]) {
    const eased = cubicBezierEase(fraction, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1);
    assert.ok(Math.abs(eased - fraction) < 1e-4, `identity at ${fraction} (${eased})`);
  }

  // AN EASE-IN CURVE SITS BELOW THE DIAGONAL and an ease-out above it. That is what "slow start" and
  // "slow finish" mean numerically, and it distinguishes the two directions -- which a monotonicity
  // check alone cannot.
  for (const fraction of [0.2, 0.4, 0.6]) {
    assert.ok(cubicBezierEase(fraction, 0.42, 0, 1, 1, 1) < fraction, `ease-in lags at ${fraction}`);
    assert.ok(cubicBezierEase(fraction, 0, 0, 0.58, 1, 1) > fraction, `ease-out leads at ${fraction}`);
  }
  // The default curve is an ease-in-out with a near-flat start, so it lags early and leads late.
  assert.ok(defaultEase(0.1) < 0.1, 'the default barely moves at first');
  assert.ok(defaultEase(0.9) > 0.9, 'and is nearly done by the end');
}
{
  // `defaultEase` CLAMPS BEFORE SOLVING, so out-of-range input never reaches the solver at all --
  // which matters because the bisection branch assumes `target` is inside [0,1].
  assert.strictEqual(defaultEase(-1), 0);
  assert.strictEqual(defaultEase(2), 1);
  // And it pins the documented control points: `cubic-bezier(0.25, 0.01, 0.25, 1)`.
  for (const fraction of [0.15, 0.5, 0.85]) {
    assert.ok(Math.abs(defaultEase(fraction) - cubicBezierEase(fraction, 0.25, 0.01, 0.25, 1, 1)) < 1e-12,
      `default is that curve at ${fraction}`);
  }

  // DEGENERATE CURVE: all control points at zero makes x(t) = t^3 and y(t) = t^3, which is still a
  // valid monotone easing -- pinned because the flat-slope guard (`MIN_SLOPE`) is what keeps Newton
  // from dividing by zero at t = 0 here, and the bisection fallback is what actually returns.
  assert.ok(Math.abs(cubicBezierEase(0, 0, 0, 0, 0, 1)) < 1e-9);
  assert.ok(Math.abs(cubicBezierEase(1, 0, 0, 0, 0, 1) - 1) < 1e-4);
  const middle = cubicBezierEase(0.5, 0, 0, 0, 0, 1);
  assert.ok(middle >= 0 && middle <= 1, `still in range (${middle})`);
  // A longer duration asks for a finer solution, so the identity curve gets no worse. Stated as a
  // bound rather than an equality because the two solves stop at different epsilons.
  const coarse = cubicBezierEase(0.3, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1);
  const fine = cubicBezierEase(0.3, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 1000);
  assert.ok(Math.abs(fine - 0.3) <= Math.abs(coarse - 0.3) + 1e-9,
    `a longer duration is at least as accurate (${fine} vs ${coarse})`);
}

// ==================================================================================================
// linkGeometry.js
// ==================================================================================================
{
  // `collapseDegenerateHalf` drops the FIRST half when it is degenerately short, splicing the seven
  // control points down to four and reporting 1. The remaining cubic must be the second half, so its
  // endpoints are the join and the original far end.
  const xs = [0, 0, 0, 0, 30, 60, 100];
  const ys = [0, 0, 0, 0, 0, 0, 0];
  assert.strictEqual(collapseDegenerateHalf(xs, ys), 1, 'the first half went');
  assert.deepStrictEqual(xs, [0, 30, 60, 100], 'leaving the second half as a plain cubic');
  assert.strictEqual(ys.length, 4, 'and y was spliced identically');
}
{
  // The mirror case: a degenerate SECOND half reports 2, and the surviving cubic keeps the ORIGINAL
  // start. The two cases leave different endpoints, which is exactly why the caller needs the identity
  // back rather than just a boolean.
  const xs = [0, 10, 20, 100, 100, 100, 100];
  const ys = [0, 0, 0, 0, 0, 0, 0];
  assert.strictEqual(collapseDegenerateHalf(xs, ys), 2);
  assert.deepStrictEqual(xs, [0, 10, 20, 100]);
}
{
  // A BALANCED curve is left completely alone -- nothing spliced, 0 returned. This is the case that
  // proves the folded-`NaN` repair did not go too far: before the repair the function returned 0 for
  // EVERY input, so a suite that only checked the balanced case would have passed on the broken code.
  const xs = [0, 1, 2, 50, 60, 80, 100];
  const ys = [0, 0, 0, 0, 0, 0, 0];
  assert.strictEqual(collapseDegenerateHalf(xs, ys), 0);
  assert.strictEqual(xs.length, 7, 'untouched');
  // The threshold is a ratio of 50 on LINEAR length, i.e. 2500 on squared length. Just inside and
  // just outside it, with the difference carried entirely by `y` -- which is the term the artifact
  // had folded away, so this is the assertion that would fail if it were dropped again.
  const inside = { xs: [0, 0, 0, 0, 0, 0, 0], ys: [0, 0, 0, 1, 0, 0, 60] };
  assert.strictEqual(collapseDegenerateHalf(inside.xs, inside.ys), 1,
    'a 1:60 split in y alone collapses, so the y term is present');
  const outside = { xs: [0, 0, 0, 0, 0, 0, 0], ys: [0, 0, 0, 2, 0, 0, 60] };
  assert.strictEqual(collapseDegenerateHalf(outside.xs, outside.ys), 0, 'a 2:60 split does not');
}
{
  // `isTooShortForDecoration` measures the length VISIBLE OUTSIDE THE TWO NODES: the straight span
  // less twice the radius. So a long link carries anything, and the same link between larger nodes
  // may not.
  assert.strictEqual(isTooShortForDecoration(0, 0, 100, 0, 10, 20), false, '60px visible, 1px needed');
  assert.strictEqual(isTooShortForDecoration(0, 0, 40.5, 0, 10, 20), true, '0.5px visible, 1px needed');
  // Zero-radius nodes make the whole span visible, which is the degenerate-but-valid case.
  assert.strictEqual(isTooShortForDecoration(0, 0, 5, 0, 10, 0), false, '5px visible, 1px needed');
  // COINCIDENT ENDPOINTS: nothing is visible, so any decoration with a positive requirement is
  // suppressed -- but a zero-size decoration needs zero length and is not.
  assert.strictEqual(isTooShortForDecoration(7, 7, 7, 7, 10, 0), true);
  assert.strictEqual(isTooShortForDecoration(7, 7, 7, 7, 0, 0), false, '0 > 0 is false');

  // THE CAP AT 6 IS WHAT MAKES THIS SCALE-INDEPENDENT. A tenth of a huge decoration would suppress
  // itself on every link; capped, it never demands more than 6px. Shown by a link with 4px visible:
  // a decoration of 40 needs 4 and just fits, while one of 100000 needs 6 and does not -- and would
  // have needed 10000 uncapped.
  assert.strictEqual(isTooShortForDecoration(0, 0, 44, 0, 40, 20), false, '4px needed, 4px available');
  assert.strictEqual(isTooShortForDecoration(0, 0, 44, 0, 100000, 20), true, 'capped at 6, not 10000');
  assert.strictEqual(isTooShortForDecoration(0, 0, 47, 0, 100000, 20), false, '7px clears the cap');
}
{
  // `clipShapeBounds` SEEDS FROM THE RADIUS, symmetric about the origin, because the coordinates are
  // item-relative. An item with no clip list yields exactly that box, so the result is always usable.
  assert.deepStrictEqual(clipShapeBounds({ _c: 10 }), { x1: -10, y1: -10, x2: 10, y2: 10 });
  // No radius and no list is a zero box rather than an error or an infinite one.
  const empty = clipShapeBounds({});
  assert.strictEqual(empty.x2 - empty.x1, 0, 'a degenerate but finite box');
  assert.strictEqual(empty.y2 - empty.y1, 0);
  assert.deepStrictEqual(clipShapeBounds({ _cl: [] }), { x1: -0, y1: -0, x2: 0, y2: 0 });

  // A circle in the clip list contributes `centre +/- r`, expanding the seed box.
  assert.deepStrictEqual(
    clipShapeBounds({ _c: 5, _cl: [{ cx: 20, cy: 0, r: 5 }] }),
    { x1: -5, y1: -5, x2: 25, y2: 5 },
  );
  // A ZERO-RADIUS CIRCLE falls into the box branch, because the test is truthiness rather than
  // presence. Correct rather than accidental: a zero-radius circle adds no extent, and its `x1..y2`
  // are what carry its position. Here the box it carries is inside the seed, so nothing changes.
  assert.deepStrictEqual(
    clipShapeBounds({ _c: 5, _cl: [{ cx: 20, cy: 0, r: 0, x1: -1, y1: -1, x2: 1, y2: 1 }] }),
    { x1: -5, y1: -5, x2: 5, y2: 5 },
  );
  // Several shapes fold into one union, and the box can only ever grow.
  const bounds = clipShapeBounds({
    _c: 2,
    _cl: [{ x1: -30, y1: -1, x2: 0, y2: 1 }, { cx: 0, cy: 40, r: 3 }],
  });
  assert.deepStrictEqual(bounds, { x1: -30, y1: -2, x2: 3, y2: 43 });
}

// ==================================================================================================
// arcLinkGeometry.js -- crossing angles, asserted as points on both shapes
// ==================================================================================================
{
  // A HORIZONTAL SEGMENT THROUGH THE CENTRE crosses the circle twice. Rather than pin the two angles,
  // check that each one names a point that is on the circle AND on the segment -- which is the whole
  // specification, and needs no reference implementation.
  const angles = circleHorizontalSegmentAngles(0, 0, 10, 0, -20, 20);
  assert.strictEqual(angles.length, 2, 'a chord through the centre crosses twice');
  for (const angle of angles) {
    const point = { x: 10 * Math.cos(angle), y: 10 * Math.sin(angle) };
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 10) < 1e-9, 'on the circle');
    assert.ok(Math.abs(point.y - 0) < 1e-9, 'on the segment line');
    assert.ok(point.x >= -20 - 1e-9 && point.x <= 20 + 1e-9, 'within the segment');
  }
  // And they are the two ends of the diameter, i.e. distinct.
  const points = angles.map(a => 10 * Math.cos(a));
  assert.ok(Math.abs(points[0] + points[1]) < 1e-9, 'symmetric about the centre');
  assert.ok(Math.abs(points[0] - points[1]) > 1, 'and genuinely two crossings');

  // THE TWO EARLY REJECTIONS, both necessary. Without the second, a segment far to one side would
  // report the crossings of the infinite LINE through it -- which is the bug the x-range test exists
  // to prevent, and it is invisible unless tested with a segment that misses.
  assert.deepStrictEqual(circleHorizontalSegmentAngles(0, 0, 10, 50, -20, 20), [],
    'the line is further than the radius');
  assert.deepStrictEqual(circleHorizontalSegmentAngles(0, 0, 10, 0, 100, 200), [],
    'the x ranges do not overlap, so no crossing despite the line passing through');
  // A segment spanning only ONE of the two crossings returns one angle, because each crossing is
  // checked against the endpoints individually.
  assert.strictEqual(circleHorizontalSegmentAngles(0, 0, 10, 0, 0, 20).length, 1);
  // Tangent from above: the line grazes the top of the circle, giving the single crossing at PI/2.
  const tangent = circleHorizontalSegmentAngles(0, 0, 10, 10, -20, 20);
  assert.ok(tangent.length >= 1, 'a tangent still reports a crossing');
  for (const angle of tangent) {
    assert.ok(Math.abs(10 * Math.sin(angle) - 10) < 1e-6, 'at the top of the circle');
  }
}
{
  // THE VERTICAL MIRROR. `acos` gives the upper crossing and its negation the lower, so a vertical
  // crossing always comes back inside [-PI, PI] -- unlike the horizontal case, which may sit just
  // outside it. That asymmetry is load-bearing for `foldTrimAngle`'s half-turn window, so it is
  // pinned as a range rather than left implicit.
  const angles = circleVerticalSegmentAngles(0, 0, 10, 0, -20, 20);
  assert.strictEqual(angles.length, 2);
  assert.ok(Math.abs(angles[0] + angles[1]) < 1e-12, 'a symmetric pair');
  for (const angle of angles) {
    assert.ok(angle >= -Math.PI && angle <= Math.PI, `inside one turn (${angle})`);
    assert.ok(Math.abs(10 * Math.cos(angle) - 0) < 1e-9, 'on the segment line');
  }
  // THE HORIZONTAL FAMILY CHOOSES BETWEEN TWO REPRESENTATIVES of the left-hand crossing, and picks
  // the one sharing the sign of `dy`. Both name the same POINT -- sin and cos agree for either -- so
  // the only way to observe the choice is on the angle itself. Just above and just below the centre
  // line the left crossing flips from just under +PI to just above -PI, a full turn apart, while the
  // crossing point barely moves. That is the behaviour `foldTrimAngle`'s half-turn window depends on.
  const above = circleHorizontalSegmentAngles(0, 0, 10, 0.0001, -20, 20)[0];
  const below = circleHorizontalSegmentAngles(0, 0, 10, -0.0001, -20, 20)[0];
  assert.ok(above > 0 && above < Math.PI, `above the centre it is just under +PI (${above})`);
  assert.ok(below < 0 && below > -Math.PI, `below it is just above -PI (${below})`);
  assert.ok(Math.abs((above - below) - 2 * Math.PI) < 1e-3, 'a full turn apart');
  assert.ok(Math.abs(Math.cos(above) - Math.cos(below)) < 1e-6, 'but the same point on the circle');
  // On the centre line itself the representative is exactly -PI, not +PI, because `dy > 0` is false.
  assert.strictEqual(circleHorizontalSegmentAngles(0, 0, 10, 0, -20, 20)[0], -Math.PI);
  // Same two rejections as the horizontal case.
  assert.deepStrictEqual(circleVerticalSegmentAngles(0, 0, 10, 50, -20, 20), []);
  assert.deepStrictEqual(circleVerticalSegmentAngles(0, 0, 10, 0, 100, 200), []);
}
{
  // A BOX ENTIRELY INSIDE THE CIRCLE has no crossings at all -- the four edges are all short of the
  // outline. This is the case a naive "closest edge" implementation gets wrong.
  assert.deepStrictEqual(circleBoxAngles(0, 0, 10, { x1: -5, y1: -5, x2: 5, y2: 5 }, 0, 0), []);
  // A box straddling the circle crosses on all four of its long-edge intersections. Each angle is
  // checked as a point that is BOTH on the circle and on the box's outline.
  const box = { x1: -20, y1: -5, x2: 20, y2: 5 };
  const angles = circleBoxAngles(0, 0, 10, box, 0, 0);
  assert.strictEqual(angles.length, 4, 'two crossings on each of the two horizontal edges');
  for (const angle of angles) {
    const point = { x: 10 * Math.cos(angle), y: 10 * Math.sin(angle) };
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 10) < 1e-9, 'on the circle');
    const onEdge = Math.abs(Math.abs(point.y) - 5) < 1e-9 || Math.abs(Math.abs(point.x) - 20) < 1e-9;
    assert.ok(onEdge, `on the box outline (${point.x}, ${point.y})`);
  }
  // THE OFFSET PLACES THE BOX, which is what makes the coordinates node-local. Shifting the box by
  // 1000 moves it out of reach entirely.
  assert.deepStrictEqual(circleBoxAngles(0, 0, 10, box, 1000, 0), []);
  // And shifting the CIRCLE's centre by the same amount brings it back, so the offset is a
  // translation of the box rather than a scale or a no-op.
  assert.strictEqual(circleBoxAngles(1000, 0, 10, box, 1000, 0).length, 4);
}
{
  // TWO CIRCLES: the returned angles are measured from the FIRST circle's centre, and each names a
  // point on both circles. That is the entire contract, and it is checkable directly.
  const angles = circleCircleAngles(0, 0, 10, 10, 0, 10);
  assert.strictEqual(angles.length, 2);
  for (const angle of angles) {
    const point = { x: 10 * Math.cos(angle), y: 10 * Math.sin(angle) };
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 10) < 1e-9, 'on the first circle');
    assert.ok(Math.abs(Math.hypot(point.x - 10, point.y) - 10) < 1e-9, 'and on the second');
  }
  // Symmetric about the line joining the centres, which here is the x axis.
  assert.ok(Math.abs(angles[0] + angles[1]) < 1e-12, 'a mirrored pair');
  // Away from the axis too, so the check is not passing on a coincidence of the fixture.
  const skew = circleCircleAngles(0, 0, 30, 20, 25, 20);
  assert.strictEqual(skew.length, 2);
  for (const angle of skew) {
    const point = { x: 30 * Math.cos(angle), y: 30 * Math.sin(angle) };
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 30) < 1e-9);
    assert.ok(Math.abs(Math.hypot(point.x - 20, point.y - 25) - 20) < 1e-9);
  }

  // THE THREE DEGENERATE CONFIGURATIONS are rejected, and they are genuinely different failures:
  // too far apart, one wholly inside the other, and concentric. All three would otherwise produce a
  // negative discriminant or a division by zero.
  assert.deepStrictEqual(circleCircleAngles(0, 0, 10, 100, 0, 10), [], 'too far apart');
  assert.deepStrictEqual(circleCircleAngles(0, 0, 10, 0.5, 0, 2), [], 'one inside the other');
  assert.deepStrictEqual(circleCircleAngles(0, 0, 10, 0, 0, 10), [], 'concentric, so no separation');
  // ZERO RADIUS is the "one inside the other" case, so it too comes back empty rather than throwing.
  assert.deepStrictEqual(circleCircleAngles(0, 0, 0, 5, 0, 10), []);
  // TANGENT CIRCLES ARE NOT REJECTED: the half-chord is 0 and the same angle comes back twice, which
  // the caller's fold absorbs. Kept as behaviour because the alternative -- rejecting them -- would
  // make an arrowhead vanish at exactly the length where its circle grazes the link's.
  const tangent = circleCircleAngles(0, 0, 10, 20, 0, 10);
  assert.strictEqual(tangent.length, 2);
  assert.strictEqual(tangent[0], tangent[1], 'the same angle twice');
  assert.ok(Math.abs(10 * Math.cos(tangent[0]) - 10) < 1e-9, 'at the point of tangency');
}
{
  // `foldTrimAngle`'s DIRECTION FLAG. With `takeMax` the source end pushes forward to the largest
  // acceptable crossing; without it the target end pulls back to the smallest. Same candidates, same
  // bounds, opposite answers -- which is the cleanest way to pin the flag.
  assert.strictEqual(foldTrimAngle(1, [1.5, 2.5, 0.5], 0, 3, true), 2.5, 'pushed forward');
  assert.strictEqual(foldTrimAngle(2.9, [1.5, 2.5, 0.5], 0, 3, false), 0.5, 'pulled back');
  // It can only ever move the angle INWARD: with no candidates in range the original comes back, so
  // a node the arc misses costs nothing.
  assert.strictEqual(foldTrimAngle(1, [], 0, 3, true), 1);
  assert.strictEqual(foldTrimAngle(1, [9, -9], 0, 3, true), 1, 'candidates outside the bounds');
  // The bounds are STRICT, so a crossing exactly at the sweep's own endpoint is ignored and the arc
  // is left alone. Otherwise every link would be trimmed to nothing by its own endpoints.
  assert.strictEqual(foldTrimAngle(1, [0, 3], 0, 3, true), 1, 'exactly at the bounds, so ignored');

  // THE HALF-TURN WINDOW is the guard against clipping to the wrong side of the circle. A candidate
  // more than PI from the value being refined is on the returning limb and is discarded, even though
  // it is inside the sweep and is a legitimate solution to the geometry.
  assert.strictEqual(foldTrimAngle(0.1, [3.9], 0, 4, true), 0.1, '3.8 away, so rejected');
  assert.strictEqual(foldTrimAngle(0.1, [3.1], 0, 4, true), 3.1, '3.0 away, so accepted');
  // THE FULL-TURN LIFT, and the fact that it MUTATES the candidate list. A crossing expressed as -3
  // is lifted into a sweep running 1..4, which is how an angle from `atan2` is compared against a
  // sweep that has already had a turn added to its end.
  const candidates = [-3];
  const folded = foldTrimAngle(2, candidates, 1, 4, true);
  assert.ok(Math.abs(folded - (-3 + 2 * Math.PI)) < 1e-12, 'lifted by a full turn and accepted');
  assert.ok(Math.abs(candidates[0] - (-3 + 2 * Math.PI)) < 1e-12,
    'and the caller\'s array was mutated, which is why a list cannot be reused across two folds');
}
{
  // `trimArcAngleToNode` returns the bound UNCHANGED when the node is nowhere near the arc. This is
  // the common case -- most nodes are not on most links -- so it is the one worth being sure about.
  const far = { _sx: 0, _sy: 0, _c: 5 };
  assert.strictEqual(trimArcAngleToNode(500, 0, 100, 0, 1, far, true), 0, 'start untouched');
  assert.strictEqual(trimArcAngleToNode(500, 0, 100, 0, 1, far, false), 1, 'end untouched');
  // A node sitting ON the arc moves the start FORWARD, into the sweep, and the trimmed angle names a
  // point on the node's own outline -- which is the actual requirement, and is checkable without
  // knowing the angle.
  const on = { _sx: 0, _sy: 100, _c: 30 };
  const trimmed = trimArcAngleToNode(0, 0, 100, 0, 3, on, true);
  assert.ok(trimmed > 0 && trimmed < 3, `moved inward (${trimmed})`);
  const point = { x: 100 * Math.cos(trimmed), y: 100 * Math.sin(trimmed) };
  assert.ok(Math.abs(Math.hypot(point.x, point.y) - 100) < 1e-9, 'still on the arc');
  assert.ok(Math.abs(Math.hypot(point.x, point.y - 100) - 30) < 1e-6,
    'and on the node outline, 30 from its centre');
  // The same node pulls the END back, to the node's OTHER crossing -- also on its outline.
  const pulled = trimArcAngleToNode(0, 0, 100, 0, 3, on, false);
  assert.ok(pulled > 0 && pulled < 3, `end pulled back to ${pulled}`);
  const pulledPoint = { x: 100 * Math.cos(pulled), y: 100 * Math.sin(pulled) };
  assert.ok(Math.abs(Math.hypot(pulledPoint.x, pulledPoint.y - 100) - 30) < 1e-6,
    'the end lands on the node outline too');
  // The two answers CROSS OVER -- the pulled end sits BELOW the pushed start -- because this node
  // straddles the middle of the sweep and each end trims to the crossing on its own side. That is
  // what the arc emitter's `startangle >= endangle` check then reads as "nothing left to draw", and
  // it is why the emitter bounds its end trim by the already-trimmed start rather than the original.
  assert.ok(pulled < trimmed, `an empty sweep (${pulled} < ${trimmed})`);
  // NODE POSITION COMES FROM `_sx`/`_sy`, not `x`/`y`. A node whose model position is on the arc but
  // whose screen position is far away must not be trimmed against -- otherwise a link would clip to a
  // stale position mid-animation.
  const stale = { x: 0, y: 100, _sx: 5000, _sy: 5000, _c: 30 };
  assert.strictEqual(trimArcAngleToNode(0, 0, 100, 0, 3, stale, true), 0,
    'the screen position is what counts');

  // `trimArcAngleToNode` folds the bounding radius AND every clip shape into one running answer, so a
  // node with several shapes trims at least as far as any one of them alone.
  const shapes = {
    _sx: 0, _sy: 100, _c: 0,
    _cl: [{ cx: 0, cy: 0, r: 30 }, { x1: -60, y1: -10, x2: 60, y2: 10 }],
  };
  const both = trimArcAngleToNode(0, 0, 100, 0, 3, shapes, true);
  const circleOnly = trimArcAngleToNode(0, 0, 100, 0, 3, { _sx: 0, _sy: 100, _c: 30 }, true);
  assert.ok(both >= circleOnly - 1e-12, `the union trims at least as far (${both} vs ${circleOnly})`);
  // A node with NO geometry at all -- no radius, no shapes -- is a no-op rather than a throw.
  assert.strictEqual(trimArcAngleToNode(0, 0, 100, 0, 3, { _sx: 0, _sy: 0 }, true), 0);
  assert.strictEqual(trimArcAngleToNode(0, 0, 100, 0, 3, { _sx: 0, _sy: 0, _c: 0, _cl: [] }, true), 0);
}
{
  // `arcEndpointsInsideShape` is a REJECTION test: both ends inside ONE shape means the arc is
  // swallowed. One end inside is the ordinary case that clipping handles, so it must come back false.
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 5, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), true,
    'a small arc inside a big circle',
  );
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 50, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), false,
    'a big arc across a small circle',
  );
  // Only one end inside: the arc from angle 0 (at radius 50) to angle PI/2 with the shape covering
  // just the second point.
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 50, 0, Math.PI / 2, 0, 50, { cx: 0, cy: 0, r: 10 }), false,
    'one end in, one out, so not swallowed',
  );
  // THE FOUR-PIXEL TOLERANCE. An endpoint sitting exactly on the outline is the normal RESULT of
  // clipping, so without slack it would test as outside and the arc would be kept when it should be
  // dropped. Radius 12 with a shape of 10 is inside; radius 15 is not.
  assert.strictEqual(arcEndpointsInsideShape(0, 0, 12, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), true);
  assert.strictEqual(arcEndpointsInsideShape(0, 0, 15, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), false);

  // The box branch, grown by the same tolerance, and the node offset added to the node-local box.
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 5, 0, Math.PI, 0, 0, { x1: -6, y1: -6, x2: 6, y2: 6 }), true,
  );
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 5, 0, Math.PI, 1000, 0, { x1: -6, y1: -6, x2: 6, y2: 6 }), false,
    'the node offset moves the box out of reach',
  );
  // A ZERO-RADIUS CIRCLE reads as a box and indexes `x1..y2` that are not there, giving NaN
  // comparisons and so `false`. Harmless -- a zero-radius clip circle contains nothing -- and
  // consistent with how the rest of the clipping code discriminates shapes. Pinned rather than fixed.
  assert.strictEqual(
    arcEndpointsInsideShape(0, 0, 5, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 0 }), false,
    'a zero-radius circle contains nothing',
  );
}
{
  // `arcEndpointsVisible` is the quantifier that matters: NOT "the endpoints are outside the union"
  // but "no ONE shape holds both". An arc with its two ends buried in two DIFFERENT shapes of the
  // same node still counts as visible, on the grounds that the span between them probably is.
  assert.strictEqual(arcEndpointsVisible(0, 0, 50, 0, Math.PI, { x: 0, y: 0, _c: 10 }), true);
  assert.strictEqual(arcEndpointsVisible(0, 0, 5, 0, Math.PI, { x: 0, y: 0, _c: 10 }), false,
    'the bounding radius swallows it');
  // Two shapes, each holding one end of a diameter of length 100, and neither holding both.
  const split = {
    x: 0, y: 0, _c: 0,
    _cl: [{ cx: 50, cy: 0, r: 5 }, { cx: -50, cy: 0, r: 5 }],
  };
  assert.strictEqual(arcEndpointsVisible(0, 0, 50, 0, Math.PI, split), true,
    'two ends in two different shapes still passes');
  // One shape holding both ends fails, even though the node has other shapes that do not.
  const swallowing = {
    x: 0, y: 0, _c: 0,
    _cl: [{ cx: 999, cy: 0, r: 1 }, { cx: 0, cy: 0, r: 60 }],
  };
  assert.strictEqual(arcEndpointsVisible(0, 0, 50, 0, Math.PI, swallowing), false);
  // A node with no geometry cannot swallow anything.
  assert.strictEqual(arcEndpointsVisible(0, 0, 50, 0, Math.PI, { x: 0, y: 0 }), true);
  // NOTE ON A REAL INCONSISTENCY IN src/: this function reads `x`/`y` while `trimArcAngleToNode`
  // reads `_sx`/`_sy`. Both are transcribed as found and the src/ comment says so; the two agree
  // outside a combo, and inside one they differ by the combo's scaling. Pinned here so the split is
  // recorded as tested behaviour rather than assumed to be a typo.
  assert.strictEqual(
    arcEndpointsVisible(0, 0, 5, 0, Math.PI, { x: 0, y: 0, _sx: 5000, _sy: 5000, _c: 10 }), false,
    'visibility uses the model position, so a stale screen position does not save it',
  );
}

// ==================================================================================================
// bezierLinkGeometry.js -- endpoints land on node boundaries
// ==================================================================================================

/** A straight cubic from (0,0) to (100,0), evenly parameterised so t is arc length / 100. */
const straightCubic = () => ({ xs: [0, 100 / 3, 200 / 3, 100], ys: [0, 0, 0, 0] });

{
  // THE CENTRAL PROPERTY OF THE WHOLE MODULE: after clipping, the curve's first control point sits on
  // the source node's boundary and its last on the target's, each at that node's own radius. Asserted
  // as a DISTANCE from the node centre, so it holds whatever the radii are.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 30 });
  const xs = [0, 200 / 3, 400 / 3, 200];
  const ys = [0, 0, 0, 0];
  const slots = [];
  const clipped = clipBezierToNodes(
    xs, ys, source, target, false, false, 0, 0, 0, 0, 0, 200, 3, 0, 0, slots,
  );
  assert.ok(clipped, 'a 200px link between a 20 and a 30 radius node is drawable');
  assert.ok(Math.abs(distance({ x: xs[0], y: ys[0] }, source) - 20) < 1e-6,
    `the start is on the source boundary (${xs[0]})`);
  assert.ok(Math.abs(distance({ x: xs[3], y: ys[3] }, target) - 30) < 1e-6,
    `and the end on the target's (${xs[3]})`);
  // The curve still runs the right way round and stays inside the original span.
  assert.ok(xs[0] < xs[3], 'source first');
  assert.ok(xs[0] >= 0 && xs[3] <= 200, 'trimmed inward, never extended');
  // The midpoint of a symmetric straight link comes back at the middle of the trimmed curve.
  assert.ok(Math.abs(clipped.midpoint - 0.5) < 1e-4, `the midpoint is central (${clipped.midpoint})`);
  // A single cubic has no join, so the join fraction degenerates to 1.
  assert.strictEqual(clipped.joinFraction, 1, 'no join on a four-point curve');
  // ONE ARROW SLOT PER END IS ALWAYS PUSHED, even with no arrowheads -- the slots are positional, and
  // the renderer indexes them by end rather than searching.
  assert.strictEqual(slots.length, 2, 'two slots');
  assert.deepStrictEqual(slots, [undefined, undefined], 'both empty when there are no arrowheads');
}
{
  // ZERO-RADIUS NODES clip nothing, so the curve comes back with its endpoints exactly where they
  // started. The degenerate case has to be a no-op rather than a rejection: a link to a point-sized
  // node is still a link.
  const xs = [0, 200 / 3, 400 / 3, 200];
  const ys = [0, 0, 0, 0];
  const clipped = clipBezierToNodes(
    xs, ys, nodeAt(0, 0, { _c: 0 }), nodeAt(200, 0, { _c: 0 }),
    false, false, 0, 0, 0, 0, 0, 200, 3, 0, 0, [],
  );
  assert.ok(clipped, 'still drawable');
  assert.strictEqual(xs[0], 0, 'nothing trimmed at the start');
  assert.strictEqual(xs[3], 200, 'nor at the end');
}
{
  // COINCIDENT ENDPOINTS are rejected outright. There is no direction to clip along, and the two
  // clipped fractions would sum past the whole curve -- which is the `target.t + source.t >= 1` test.
  const xs = [0, 0, 0, 0];
  const ys = [0, 0, 0, 0];
  assert.strictEqual(
    clipBezierToNodes(
      xs, ys, nodeAt(0, 0, { _c: 20 }), nodeAt(0, 0, { _c: 20 }),
      false, false, 0, 0, 0, 0, 0, 0, 3, 0, 0, [],
    ),
    undefined,
    'nothing to draw between coincident nodes',
  );
  // Nodes that overlap without being coincident are rejected too, for the same reason.
  assert.strictEqual(
    clipBezierToNodes(
      [0, 10, 20, 30], [0, 0, 0, 0], nodeAt(0, 0, { _c: 40 }), nodeAt(30, 0, { _c: 40 }),
      false, false, 0, 0, 0, 0, 0, 30, 3, 0, 0, [],
    ),
    undefined,
    'each node swallows the whole link',
  );
}
{
  // `findBezierEndpoint` IS THE PER-END HALF OF THE SAME PROPERTY, and it reports the parameter `t` as
  // well as the point. On a straight cubic from 0 to 100 through a node of radius 20, the exit is at
  // x = 20 and t = 0.2 -- because an evenly parameterised straight cubic has t proportional to length.
  const { xs, ys } = straightCubic();
  const source = nodeAt(0, 0, { _c: 20 });
  const slots = [];
  const lengths = [0];
  const endpoint = findBezierEndpoint(
    xs, ys, source, 3, FINE_QUADRATURE, 0, 0, 0, 0, 0, slots, lengths,
  );
  assert.ok(endpoint, 'an exit was found');
  assert.ok(Math.abs(endpoint.x - 20) < 1e-4, `on the boundary (${endpoint.x})`);
  assert.strictEqual(endpoint.y, 0, 'and on the curve');
  assert.ok(Math.abs(endpoint.t - 0.2) < 1e-4, `a fifth of the way along (${endpoint.t})`);
  // The cumulative length table is filled in as the sweep goes, is monotone, and starts at 0. The
  // sweep STOPS once the exit is found, so the table is only as long as it needed to be -- which is
  // what `measureBezierMidpoint` then extends.
  assert.strictEqual(lengths[0], 0);
  for (let index = 1; index < lengths.length; index++) {
    assert.ok(lengths[index] > lengths[index - 1], `length ${index} increases`);
  }
  assert.ok(lengths.length < FINE_SAMPLE_COUNT, 'the sweep stopped early, at the exit');
  assert.ok(Math.abs(lengths[lengths.length - 1] - 2 * (lengths.length - 1)) < 1e-6,
    'each sample of a 100px straight curve is 2px, so the table is linear');
  // A slot is pushed even with no arrowhead requested.
  assert.deepStrictEqual(slots, [undefined]);
}
{
  // WITH AN ARROWHEAD the endpoint moves further along the curve -- past the arrowhead's own circle --
  // and a slot is filled with a tip and an angle. The tip is where the head's point goes, so it sits
  // BEHIND the line's new endpoint, at the node.
  const { xs, ys } = straightCubic();
  const source = nodeAt(0, 0, { _c: 20 });
  const slots = [];
  const withArrow = findBezierEndpoint(
    xs, ys, source, 3, FINE_QUADRATURE, 10, 0, 0, 0, 0, slots, [0],
  );
  assert.ok(withArrow, 'still found');
  assert.ok(withArrow.x > 20, `the line now starts past the boundary (${withArrow.x})`);
  assert.ok(slots[0], 'and the slot is filled');
  assert.ok(Math.abs(slots[0].x - 20) < 1e-4, 'the tip is at the node boundary');
  // The head points back down the curve, i.e. in -x, which `atan2` reports as PI.
  assert.ok(Math.abs(Math.abs(slots[0].angle) - Math.PI) < 1e-9, `aimed backwards (${slots[0].angle})`);
  // The line's endpoint is roughly the arrowhead's radius past the tip, which is the whole point of
  // the arrow circle -- the head occupies that span and the line must not.
  assert.ok(withArrow.x - slots[0].x > 1, 'a real gap for the head to occupy');
}
{
  // `clipFractionWithProjectionLimit` IS A `max` OF TWO CONSTRAINTS: the node's own clip fraction, and
  // a floor from the required projection along the link direction. With `minProjection` of 0 the
  // second is switched off entirely, which is the common case.
  const target = nodeAt(0, 0, { _c: 20 });
  const plain = clipFractionWithProjectionLimit(
    20, [], 0, 1, 0, 0, 0, 100, 0, 100, 0, 1, target, 0,
  );
  assert.ok(Math.abs(plain - 0.2) < 1e-9, `a fifth of a 100px segment (${plain})`);
  // Asking for 50px of projection raises the fraction to 0.5, overriding the node geometry.
  const projected = clipFractionWithProjectionLimit(
    20, [], 50, 1, 0, 0, 0, 100, 0, 100, 0, 1, target, 0,
  );
  assert.ok(Math.abs(projected - 0.5) < 1e-9, `the projection floor wins (${projected})`);
  // It is a floor, not a replacement: asking for less than the node already demands changes nothing.
  const ignored = clipFractionWithProjectionLimit(
    20, [], 5, 1, 0, 0, 0, 100, 0, 100, 0, 1, target, 0,
  );
  assert.ok(Math.abs(ignored - 0.2) < 1e-9, 'the larger of the two');
  // A fraction already past the end of the segment short-circuits, so an oversized node returns its
  // own fraction untouched rather than being pulled back by the projection.
  const swallowed = clipFractionWithProjectionLimit(
    500, [], 50, 1, 0, 0, 0, 100, 0, 100, 0, 1, target, 0,
  );
  assert.ok(swallowed > 1, `the node covers the segment (${swallowed})`);
}
{
  // `trimBezierControlPoints` CUTS A CUBIC DOWN TO THE PART BETWEEN THE TWO CLIPPED PARAMETERS. On a
  // straight curve from 0 to 100 trimmed at 0.1 from each end, the surviving control points must span
  // 10..90 -- and the returned midpoint stays central because the trim was symmetric.
  const xs = [0, 100 / 3, 200 / 3, 100];
  const ys = [0, 0, 0, 0];
  const midpoint = trimBezierControlPoints(xs, ys, 0.1, 0.1, 0.5);
  const low = Math.min(...xs);
  const high = Math.max(...xs);
  assert.ok(Math.abs(low - 10) < 1e-4, `starts at 10 (${low})`);
  assert.ok(Math.abs(high - 90) < 1e-4, `ends at 90 (${high})`);
  assert.ok(Math.abs(midpoint - 0.5) < 1e-9, `midpoint still central (${midpoint})`);
  assert.strictEqual(xs.length, 4, 'still a single cubic');
  // The trimmed curve is still evenly parameterised, so its interior control points are at the thirds
  // of the surviving span. That is the check that the two `splitCubic` calls composed correctly rather
  // than each producing a plausible curve of its own.
  const sorted = [...xs].sort((a, b) => a - b);
  assert.ok(Math.abs(sorted[1] - (10 + 80 / 3)) < 1e-4, 'first third');
  assert.ok(Math.abs(sorted[2] - (10 + 160 / 3)) < 1e-4, 'second third');
}
{
  // AN ASYMMETRIC TRIM moves the midpoint off centre, in the direction of the longer surviving piece.
  // Stated as an inequality because the exact remap is a composition of four rescalings.
  const xs = [0, 100 / 3, 200 / 3, 100];
  const ys = [0, 0, 0, 0];
  const midpoint = trimBezierControlPoints(xs, ys, 0.4, 0.05, 0.5);
  assert.ok(Math.abs(Math.min(...xs) - 40) < 1e-4, 'trimmed 40% off the front');
  assert.ok(Math.abs(Math.max(...xs) - 95) < 1e-4, 'and 5% off the back');
  assert.ok(midpoint > 0 && midpoint < 1, `still a usable fraction (${midpoint})`);
  // A ZERO TRIM -- what a pair of zero-radius nodes produces -- keeps every control point but REVERSES
  // the array. That is not a defect: `clipBezierToNodes` reverses the arrays to measure the target end
  // and leaves them target-first, and this function's single `reverse()` is what puts them back. So a
  // no-op trim is a pure reversal, and the direction only comes out right because the caller reversed
  // first. Pinned because it is the one place the two functions' shared mutation contract is visible.
  const reversed = [0, 10, 20, 30];
  const flat = [0, 0, 0, 0];
  const stillHalf = trimBezierControlPoints(reversed, flat, 0, 0, 0.5);
  assert.deepStrictEqual(reversed, [30, 20, 10, 0], 'the same points, reversed');
  assert.ok(Math.abs(stillHalf - 0.5) < 1e-12, 'and a symmetric midpoint survives the reversal');
}
{
  // `measureBezierMidpoint` FINDS THE HALFWAY POINT BY ARC LENGTH, not by parameter. On a straight,
  // evenly parameterised curve the two coincide, which is what makes this the only fixture where the
  // answer is known: 0.5.
  const { xs, ys } = straightCubic();
  // The source sweep measured the first six samples from its own end; the target table starts empty.
  const sourceLengths = [0];
  let accumulated = 0;
  for (let sample = 0; sample < 5; sample++) {
    accumulated += Math.abs(FINE_QUADRATURE.segmentDelta(sample, xs));
    sourceLengths.push(accumulated);
  }
  const measured = measureBezierMidpoint(xs, ys, FINE_QUADRATURE, [0], sourceLengths, 0.1, 0.1);
  assert.ok(Math.abs(measured.midpoint - 0.5) < 1e-9,
    `a symmetric straight curve halves at 0.5 (${measured.midpoint})`);
  // A single cubic has no join to report, so the join fraction is 0 and the caller's `1 - joinFraction`
  // turns that into the 1 that the emitted curve carries.
  assert.strictEqual(measured.joinFraction, 0);
}

// ==================================================================================================
// linkRendering.js -- control points, emitted sequences, label anchors
// ==================================================================================================
{
  // THE LABEL FRACTION TABLE. `t` is the midpoint; the two end labels are NOT at 0 and 1 but pulled
  // 15% in, so they clear the node they belong to and any arrowhead. Frozen, and shared with the arc
  // emitter -- a mutation here would move every label in the chart.
  assert.deepStrictEqual({ ...LABEL_FRACTIONS }, { t: 0.5, t1: 0.15, t2: 0.85 });
  assert.ok(Object.isFrozen(LABEL_FRACTIONS));
  assert.ok(LABEL_FRACTIONS.t1 > 0 && LABEL_FRACTIONS.t2 < 1, 'inset from both ends');
  assert.ok(Math.abs((LABEL_FRACTIONS.t1 + LABEL_FRACTIONS.t2) / 2 - LABEL_FRACTIONS.t) < 1e-12,
    'and symmetric about the midpoint');
}
{
  // WITH NO ORIENTATION AND NO OFFSET the "curve" is a straight cubic: four points, endpoints exact,
  // and the interior points collapsed onto the ends. So a Bezier link with nothing asked of it draws
  // as a line, which is what makes the Bezier emitter safe as a default.
  const { xs, ys } = buildBezierControlPoints(0, 0, 100, 0, undefined, 0);
  assert.strictEqual(xs.length, 4, 'a single cubic');
  assert.strictEqual(xs[0], 0);
  assert.strictEqual(xs[3], 100);
  assert.deepStrictEqual(ys, [0, 0, 0, 0], 'no vertical excursion');
  // Every control point is on the straight line between the ends.
  for (const y of ys) assert.strictEqual(y, 0);
}
{
  // AN ORIENTATION BOWS THE CURVE ALONG ONE AXIS. Horizontal means the tangents leave the two nodes
  // horizontally, so the interior x values move while the interior y values stay pinned to the ends.
  const { xs, ys } = buildBezierControlPoints(0, 0, 100, 50, 'horizontal', 0);
  assert.strictEqual(ys[0], 0);
  assert.strictEqual(ys[1], 0, 'the outgoing tangent is horizontal');
  assert.strictEqual(ys[2], 50, 'and so is the incoming one');
  assert.strictEqual(ys[3], 50);
  assert.ok(xs[1] > xs[2], 'the two handles cross, which is what makes it an S rather than an arc');
  // Vertical is the transpose: y moves, x is pinned.
  const vertical = buildBezierControlPoints(0, 0, 100, 50, 'vertical', 0);
  assert.strictEqual(vertical.xs[1], 0);
  assert.strictEqual(vertical.xs[2], 100);
  assert.ok(vertical.ys[1] !== 0, 'the vertical handle moved');
  // An unrecognised orientation behaves as none, rather than as NaN.
  const neither = buildBezierControlPoints(0, 0, 100, 50, 'diagonal', 0);
  assert.deepStrictEqual(neither.xs, [0, 0, 100, 100]);
}
{
  // AN OFFSET SPLITS THE CUBIC IN TWO AND DISPLACES THE JOIN PERPENDICULAR TO THE LINE. Seven points,
  // sharing index 3, and the displacement is applied to indices 2, 3 and 4 -- the join and the two
  // handles either side of it, so the bow is smooth rather than a corner.
  const { xs, ys } = buildBezierControlPoints(0, 0, 100, 0, undefined, 40);
  assert.strictEqual(xs.length, 7, 'two cubics sharing their join');
  assert.strictEqual(xs[0], 0, 'the ends are untouched');
  assert.strictEqual(xs[6], 100);
  assert.strictEqual(ys[0], 0);
  assert.strictEqual(ys[6], 0);
  // The join is displaced by 0.45 of the offset, perpendicular to the horizontal line -- so entirely
  // in y. This is the sagitta the caller asked for, scaled.
  assert.ok(Math.abs(Math.abs(ys[3]) - 0.45 * 40) < 1e-9, `the join bows by 0.45 * offset (${ys[3]})`);
  assert.strictEqual(ys[1], 0, 'the first handle stays on the line');
  assert.strictEqual(ys[5], 0, 'and so does the last');
  assert.strictEqual(ys[2], ys[3], 'the join and its neighbours move together');
  assert.strictEqual(ys[4], ys[3]);
  // The join stays at the MIDDLE in x, so the bow is centred.
  assert.ok(Math.abs(xs[3] - 50) < 1e-9);
}
{
  // PARALLEL LINKS FAN SYMMETRICALLY ABOUT THE STRAIGHT LINE, and each one's bow grows with its
  // offset. This is the property that keeps several links between the same two nodes distinguishable,
  // and it is the reason the offset is signed.
  const bowFor = offset => buildBezierControlPoints(0, 0, 100, 0, undefined, offset).ys[3];
  const offsets = [10, 20, 30, 40, 50];
  const bows = offsets.map(bowFor);
  for (let index = 1; index < bows.length; index++) {
    assert.ok(Math.abs(bows[index]) > Math.abs(bows[index - 1]),
      `offset ${offsets[index]} bows further than ${offsets[index - 1]}`);
  }
  // Exactly opposite for the mirrored offsets, so a +/- pair straddles the straight line.
  for (const offset of offsets) {
    assert.ok(Math.abs(bowFor(offset) + bowFor(-offset)) < 1e-9,
      `offset ${offset} and ${-offset} are mirror images`);
  }
  // And linear in the offset, which is what makes evenly spaced offsets look evenly spaced.
  assert.ok(Math.abs(bowFor(40) - 2 * bowFor(20)) < 1e-9, 'twice the offset, twice the bow');
  // The displacement is PERPENDICULAR, checked on a diagonal link where that is not the same as "in y".
  const diagonal = buildBezierControlPoints(0, 0, 100, 100, undefined, 40);
  const alongLink = (diagonal.xs[3] - 50) * (1 / Math.SQRT2) + (diagonal.ys[3] - 50) * (1 / Math.SQRT2);
  assert.ok(Math.abs(alongLink) < 1e-9, `no displacement along the link (${alongLink})`);
  const acrossLink = Math.hypot(diagonal.xs[3] - 50, diagonal.ys[3] - 50);
  assert.ok(Math.abs(acrossLink - 0.45 * 40) < 1e-9, `all of it across (${acrossLink})`);
}
{
  // THE STRAIGHT EMITTER'S PRIMITIVE SEQUENCE: exactly one line, and nothing else when there are no
  // arrowheads and no label. A renderer diffs these lists between frames, so the count is contract.
  const { emitter, drawn } = straight(nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }));
  assert.strictEqual(drawn, true, 'a visible link reports true');
  assert.deepStrictEqual(emitter.kinds(), ['line']);
  const [x1, y1, x2, y2, colour, colour2, width, id, lineStyle] = emitter.of('line')[0].args;
  // BOTH ENDS LAND ON THEIR NODE'S BOUNDARY, which for equal radii means a symmetric trim.
  assert.ok(Math.abs(x1 - 20) < 1e-9, `the source end is on the boundary (${x1})`);
  assert.ok(Math.abs(x2 - 180) < 1e-9, `and so is the target end (${x2})`);
  assert.strictEqual(y1, 0);
  assert.strictEqual(y2, 0);
  assert.strictEqual(colour, '#f00');
  assert.strictEqual(colour2, undefined, 'a single-colour link passes undefined through');
  assert.strictEqual(width, 2);
  assert.strictEqual(id, 'L');
  assert.strictEqual(lineStyle, 'solid');
}
{
  // ARROWHEADS ADD TWO TRIANGLES, AFTER the line -- the order matters, because the renderer draws in
  // sequence and a head drawn under its own line would show a seam.
  const { emitter } = straight(
    nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { a1: true, a2: true, colour2: '#00f' },
  );
  assert.deepStrictEqual(emitter.kinds(), ['line', 'triangle', 'triangle']);
  // AND THE LINE IS SHORTER THAN IT WOULD HAVE BEEN, because each end is backed off to tuck under its
  // head. That is the whole reason `backOffForArrowhead` exists.
  const [x1, , x2] = emitter.of('line')[0].args;
  assert.ok(x1 > 20, `the source end moved inward (${x1})`);
  assert.ok(x2 < 180, `and the target end too (${x2})`);
  // Symmetric, since the two ends are identical.
  assert.ok(Math.abs((x1 - 20) - (180 - x2)) < 1e-9, 'equally at both ends');
  // The two heads get the two colours, and their ids are the link's id plus a1/a2. The separator is
  // whatever `constants.js` holds, so the assertion is about the SUFFIX rather than the exact string.
  const heads = emitter.of('triangle');
  assert.ok(heads[0].args[10].endsWith('a1'), `source head id (${heads[0].args[10]})`);
  assert.ok(heads[1].args[10].endsWith('a2'));
  assert.strictEqual(heads[0].args[6], '#f00', 'the source head takes the first colour');
  assert.strictEqual(heads[1].args[6], '#00f', 'and the target head the second');
  // A single-colour link gives both heads that colour, via the `colour2 || colour` fallback.
  const single = straight(
    nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { a1: true, a2: true },
  );
  assert.strictEqual(single.emitter.of('triangle')[1].args[6], '#f00');
}
{
  // COINCIDENT ENDPOINTS TAKE THE HIDDEN PATH, and the hidden path is NOT "emit nothing". It emits the
  // suppression flag, a zero-sized body of the right shape, and three parked anchors -- so the link
  // keeps its identity in the primitive list across the visibility boundary.
  const { emitter, drawn } = straight(nodeAt(0, 0, { _c: 20 }), nodeAt(0, 0, { _c: 20 }));
  assert.strictEqual(drawn, false, 'a rejected link reports false');
  assert.deepStrictEqual(emitter.kinds(), ['hidden', 'line', 'anchor', 'anchor', 'anchor']);
  assert.deepStrictEqual(emitter.of('line')[0].args.slice(0, 4), [0, 0, 0, 0], 'a zero-length body');
  // The three anchors are parked far off any viewport rather than zeroed, because an anchor at the
  // origin would draw its glyph at the origin.
  for (const anchor of emitter.of('anchor')) {
    assert.ok(anchor.args[1] > 1e12, `parked off screen (${anchor.args[1]})`);
    assert.strictEqual(anchor.args[1], anchor.args[2], 'on the diagonal');
  }
  assert.deepStrictEqual(emitter.of('anchor').map(a => a.args[4]), [0, 1, 2], 'slots 0, 1 and 2');
  // Hidden arrowheads are still emitted, so the head keeps its id too.
  const withArrows = straight(nodeAt(0, 0), nodeAt(0, 0), { a1: true, a2: true });
  assert.deepStrictEqual(withArrows.emitter.kinds(),
    ['hidden', 'line', 'triangle', 'triangle', 'anchor', 'anchor', 'anchor']);
}
{
  // OVERLAPPING NODES take the same path: a 40px link between two radius-30 nodes has nothing left
  // after trimming, so it is rejected rather than drawn inside out.
  const { drawn, emitter } = straight(nodeAt(0, 0, { _c: 30 }), nodeAt(40, 0, { _c: 30 }));
  assert.strictEqual(drawn, false);
  assert.strictEqual(emitter.kinds()[0], 'hidden');
  // ZERO-RADIUS NODES, by contrast, are drawable end to end -- the degenerate case that must NOT be
  // rejected.
  const bare = straight(nodeAt(0, 0, { _c: 0 }), nodeAt(200, 0, { _c: 0 }));
  assert.strictEqual(bare.drawn, true);
  assert.deepStrictEqual(bare.emitter.of('line')[0].args.slice(0, 4), [0, 0, 200, 0]);
}
{
  // LABEL ANCHORS FOLLOW THE PRESENCE FLAGS, but slot indices follow PROPERTY ENUMERATION -- so a
  // position that is absent still consumes its slot. That is what keeps a label's anchor index stable
  // when a sibling label appears or disappears, and it is the subtle part worth pinning.
  const label = labelItem();
  const { emitter } = straight(nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { label });
  assert.deepStrictEqual(emitter.kinds(), ['line', 'anchor', 'anchor'],
    'two anchors: `t` is always placed, `t1` is present, `t2` is not');
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[4]), [0, 1],
    'and they take slots 0 and 1');
  // The positions are the label fractions along the TRIMMED line, 20..180.
  assert.deepStrictEqual(label.pos.t, { lx: 100, ly: 0 }, 'the midpoint');
  assert.ok(Math.abs(label.pos.t1.lx - (20 + 0.15 * 160)) < 1e-9, `15% along (${label.pos.t1.lx})`);
  assert.deepStrictEqual(label.pos.t2, {}, 'and the absent position is left untouched');
}
{
  // `placeBezierAnchors` PLACES EVERY PRESENT POSITION ON THE CURVE, at the remapped fraction. On a
  // straight cubic from 0 to 30 the fractions map straight through, so the three anchors land at 15,
  // 4.5 and 25.5 -- the midpoint and the two 15% insets.
  const emitter = recordingEmitter();
  const label = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: true, t2: true } };
  placeBezierAnchors(emitter, 'B', [0, 10, 20, 30], [0, 0, 0, 0], 1, 0.5, label, {});
  assert.strictEqual(emitter.of('anchor').length, 3, 'all three present');
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[1]), [15, 4.5, 25.5]);
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[4]), [0, 1, 2], 'slots in order');
  assert.deepStrictEqual(label.pos.t, { lx: 15, ly: 0 });
  // With no angle option the anchor angle is 0 rather than undefined, so the renderer always has a
  // number to rotate by.
  for (const anchor of emitter.of('anchor')) assert.strictEqual(anchor.args[3], 0);
}
{
  // `glyphsAlongLink` ADDS A UNIT TANGENT to each position, and `R` of 0 marks the row as straight
  // rather than bent -- the arc emitter is the one that sets a real radius there.
  const emitter = recordingEmitter();
  const label = { pos: { t: {} }, present: {} };
  placeBezierAnchors(emitter, 'B', [0, 10, 20, 30], [0, 0, 0, 0], 1, 0.5, label,
    { glyphsAlongLink: true });
  assert.ok(Math.abs(Math.hypot(label.pos.t.tdx, label.pos.t.tdy) - 1) < 1e-9, 'a unit tangent');
  assert.ok(Math.abs(label.pos.t.tdx - 1) < 1e-9, 'pointing along the link');
  assert.strictEqual(label.pos.t.R, 0, 'not bent');
  assert.ok(Math.abs(label.pos.t.tangent) < 1e-9, 'and the tangent angle agrees');
}
{
  // THE BEZIER EMITTER'S SEQUENCE is a single `bezier` primitive carrying the whole curve object.
  const emitter = recordingEmitter();
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  const drawn = emitBezierLink(
    emitter, 'B', source, target, false, false, 0, 0, 0, '#f00', undefined, 2, 1, 'solid',
    false, undefined, undefined, viewOptions(), options(), true, 2, 'horizontal',
  );
  assert.strictEqual(drawn, true);
  assert.deepStrictEqual(emitter.kinds(), ['bezier']);
  const [curve, colour, colour2, width, id] = emitter.of('bezier')[0].args;
  assert.strictEqual(colour, '#f00');
  assert.strictEqual(colour2, undefined);
  assert.strictEqual(width, 2);
  assert.strictEqual(id, 'B');
  // THE SAME BOUNDARY PROPERTY as the straight and arc emitters: the curve starts and ends on the two
  // node outlines.
  assert.ok(Math.abs(distance({ x: curve.xs[0], y: curve.ys[0] }, source) - 20) < 1e-6);
  assert.ok(Math.abs(distance({ x: curve.xs[curve.xs.length - 1], y: curve.ys[curve.ys.length - 1] },
    target) - 20) < 1e-6);
  assert.ok(curve.midpoint > 0 && curve.midpoint < 1, `a usable midpoint (${curve.midpoint})`);
  assert.strictEqual(curve.joinFraction, 1, 'a single cubic');
}
{
  // AN OFFSET BOWS THE EMITTED CURVE, and the emitted control points keep the bow after clipping --
  // so the fan survives the trim. Two links with opposite offsets bow to opposite sides.
  const emit = offset => {
    const emitter = recordingEmitter();
    emitBezierLink(
      emitter, 'B', nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), false, false,
      0, 0, offset, '#f00', undefined, 2, 1, 'solid', false, undefined, undefined,
      viewOptions(), options(), true, 2, undefined,
    );
    return emitter.of('bezier')[0].args[0];
  };
  const positive = emit(40);
  const negative = emit(-40);
  assert.strictEqual(positive.xs.length, 7, 'an offset curve keeps both halves');
  assert.ok(Math.abs(positive.ys[3]) > 1, `it really bows (${positive.ys[3]})`);
  assert.ok(Math.abs(positive.ys[3] + negative.ys[3]) < 1e-6, 'and the mirrored offset bows the other way');
  // Bigger offset, bigger bow -- the fan ordering, at the emitter level rather than in the builder.
  assert.ok(Math.abs(emit(80).ys[3]) > Math.abs(positive.ys[3]));
  // The join fraction is now a real fraction, because there is a join to report.
  assert.ok(positive.joinFraction > 0 && positive.joinFraction <= 1,
    `a usable join fraction (${positive.joinFraction})`);
}
{
  // THE BEZIER EMITTER REJECTS THE SAME DEGENERATE CASES, and emits a hidden BEZIER -- the body shape
  // has to match what the link would have been, because the arrowheads are told which shape they
  // belong to and a renderer positions a head differently on a line, an arc and a bezier.
  const emitter = recordingEmitter();
  const drawn = emitBezierLink(
    emitter, 'B', nodeAt(0, 0, { _c: 20 }), nodeAt(0, 0, { _c: 20 }), false, false,
    0, 0, 0, '#f00', undefined, 2, 1, 'solid', false, undefined, undefined,
    viewOptions(), options(), true, 2, 'horizontal',
  );
  assert.strictEqual(drawn, false);
  assert.deepStrictEqual(emitter.kinds(), ['hidden', 'bezier', 'anchor', 'anchor', 'anchor']);
  const curve = emitter.of('bezier')[0].args[0];
  assert.deepStrictEqual(curve.xs, [0, 0, 0, 0], 'the shared degenerate curve');
  assert.ok(Object.isFrozen(curve), 'which is frozen, so nothing downstream can mutate it');
  // A projection request that consumes the whole link is rejected too, before any geometry is built.
  const overshoot = recordingEmitter();
  assert.strictEqual(
    emitBezierLink(
      overshoot, 'B', nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), false, false,
      0.7, 0.7, 0, '#f00', undefined, 2, 1, 'solid', false, undefined, undefined,
      viewOptions(), options(), true, 2, 'horizontal',
    ),
    false,
    'the two projections sum past 1',
  );
  assert.strictEqual(overshoot.kinds()[0], 'hidden');
}

// ==================================================================================================
// arcLinkRendering.js -- sagitta, self loops, fanning, halos
// ==================================================================================================
{
  // THE ARC EMITTER'S SEQUENCE is a single `arc`, and its radius follows from the chord and the
  // sagitta by the intersecting-chords relation. With a 200px chord and an offset of 30 that is
  // (200^2/4 + 30^2) / 60 -- derived here rather than transcribed, because it is what makes `off` a
  // directly meaningful visual quantity rather than a curvature.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  const { emitter, drawn, shape } = arc(source, target, { offset: 30 });
  assert.strictEqual(drawn, true);
  assert.deepStrictEqual(emitter.kinds(), ['arc']);
  const expectedRadius = (200 * 200 / 4 + 30 * 30) / (2 * 30);
  assert.ok(Math.abs(shape.r - expectedRadius) < 1e-9, `radius from chord and sagitta (${shape.r})`);
  // The centre is on the perpendicular bisector of the chord, at `radius - |sagitta|` from its
  // midpoint -- which is the same fact stated as a position.
  assert.ok(Math.abs(shape.cx - 100) < 1e-9, 'centred on the chord in x');
  assert.ok(Math.abs(Math.abs(shape.cy) - (shape.r - 30)) < 1e-9,
    `and offset from the chord by radius - sagitta (${shape.cy})`);
  // The offset is passed through to the primitive, so the renderer knows which way the link bowed.
  assert.strictEqual(shape.offset, 30);
}
{
  // BOTH ENDS OF THE SWEEP LAND ON THEIR NODE'S OUTLINE. This is the arc counterpart of the straight
  // and Bezier boundary properties, and it is the whole job of `trimArcAngleToNode`. Checked as a
  // distance from each node centre, so it holds for any radius.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 35 });
  const { shape } = arc(source, target, { offset: 30 });
  const start = onArc(shape, shape.start);
  const end = onArc(shape, shape.end);
  assert.ok(Math.abs(distance(start, source) - 20) < 0.5,
    `the sweep starts on the source outline (${distance(start, source)})`);
  assert.ok(Math.abs(distance(end, target) - 35) < 0.5,
    `and ends on the target's (${distance(end, target)})`);
  assert.ok(shape.end > shape.start, 'a non-empty sweep, with the end after the start');
  // The arc bulges to one side of the chord -- its own midpoint is off the straight line by
  // approximately the sagitta, which is what the offset was asking for.
  const middle = onArc(shape, (shape.start + shape.end) / 2);
  assert.ok(Math.abs(middle.y) > 10, `the arc bows clear of the chord (${middle.y})`);
}
{
  // THE SIGN OF THE OFFSET FLIPS THE SWEEP TO THE OTHER SIDE, with the same radius. That is what lets
  // a pair of parallel links straddle the straight line.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  const positive = arc(source, target, { offset: 30 }).shape;
  const negative = arc(source, target, { offset: -30 }).shape;
  assert.ok(Math.abs(positive.r - negative.r) < 1e-9, 'the same radius');
  assert.ok(Math.abs(positive.cy + negative.cy) < 1e-9, 'centres on opposite sides of the chord');
  const positiveMid = onArc(positive, (positive.start + positive.end) / 2);
  const negativeMid = onArc(negative, (negative.start + negative.end) / 2);
  assert.ok(positiveMid.y * negativeMid.y < 0, 'and the two arcs bow opposite ways');
  assert.ok(Math.abs(positiveMid.y + negativeMid.y) < 0.5, 'symmetrically');
}
{
  // AN ARC'S MIDPOINT OFFSET GROWS WITH ITS INDEX IN THE FAN. Several links between the same two nodes
  // are given evenly spaced offsets, and this is the property that keeps them distinguishable: each
  // one bows further out than the last, and its radius correspondingly shrinks.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  const fan = [10, 20, 30, 40, 50].map(offset => arc(source, target, { offset }).shape);
  for (let index = 1; index < fan.length; index++) {
    const previous = onArc(fan[index - 1], (fan[index - 1].start + fan[index - 1].end) / 2);
    const current = onArc(fan[index], (fan[index].start + fan[index].end) / 2);
    assert.ok(Math.abs(current.y) > Math.abs(previous.y),
      `fan member ${index} bows further than ${index - 1} (${current.y} vs ${previous.y})`);
    assert.ok(fan[index].r < fan[index - 1].r,
      `and turns more tightly (${fan[index].r} vs ${fan[index - 1].r})`);
  }
  // The bow at the arc's own midpoint IS the sagitta, to within the trim at the two ends.
  const sagitta = Math.abs(onArc(fan[4], (fan[4].start + fan[4].end) / 2).y);
  assert.ok(Math.abs(sagitta - 50) < 5, `the offset is a sagitta in pixels (${sagitta})`);
}
{
  // A TINY OFFSET ON A LONG LINK GIVES AN ENORMOUS RADIUS, and past 1e5 the arc DEGRADES TO A STRAIGHT
  // LINE: a circle that large is indistinguishable from its own chord, while the trigonometry on it
  // loses most of its precision and the arc visibly wobbles as the chart pans.
  const { emitter, drawn, view } = arc(
    nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { offset: 1e-7 },
  );
  assert.strictEqual(drawn, true, 'still drawn, just not as an arc');
  assert.deepStrictEqual(emitter.kinds(), ['line'], 'a line primitive, from the straight emitter');
  // And the chart is TOLD, via both flags, so the renderer can pick a code path that tolerates the
  // switch happening mid-animation.
  assert.strictEqual(view.useSlowPathRendering, true);
  assert.strictEqual(view.useSlowPathRenderingLastTime, true);
  // An ordinary offset does not set the flags, so they are a real signal rather than always-on.
  const ordinary = arc(nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { offset: 30 });
  assert.strictEqual(ordinary.view.useSlowPathRendering, undefined);
  // A ZERO OFFSET is the extreme of the same case -- infinite radius -- and takes the same path rather
  // than dividing by zero.
  const flat = arc(nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), { offset: 0 });
  assert.deepStrictEqual(flat.emitter.kinds(), ['line']);
}
{
  // A SELF LINK CLOSES. There is one node and therefore no chord, so one is manufactured: two endpoints
  // half a pixel either side of the aim direction. The consequence, and the property worth asserting,
  // is that the sweep's two ends come back to almost the same point -- a loop rather than an arc.
  const self = nodeAt(0, 0, { _c: 20, _sl: { x: 0, y: 0, e: 1, w: false } });
  const { emitter, drawn, shape } = arc(self, self, { offset: 0 });
  assert.strictEqual(drawn, true, 'a self link is drawable with no offset of its own');
  assert.deepStrictEqual(emitter.kinds(), ['arc'], 'and it is an arc, not a line');
  const start = onArc(shape, shape.start);
  const end = onArc(shape, shape.end);
  assert.ok(distance(start, end) < 2, `the loop closes (${distance(start, end)} apart)`);
  // It sweeps nearly a full turn, which is what makes it read as a loop.
  assert.ok(shape.end - shape.start > 0.9 * 2 * Math.PI, `nearly a full turn (${shape.end - shape.start})`);
  // The radius comes from the SELF-LINK OFFSET rather than from the caller: a 1px chord with a sagitta
  // of `selfLinkOff` is a circle of about half that. Derived from the constant, so it tracks it.
  assert.ok(Math.abs(shape.r - (1 / 4 + STYLE.selfLinkOff ** 2) / (2 * STYLE.selfLinkOff)) < 1e-9,
    `the loop's radius follows from selfLinkOff (${shape.r})`);
  // THE CHORD'S MIDPOINT IS RECEDED BY HALF THE LOOP'S SIZE, and the centre is then pushed back across
  // the chord by `radius - sagitta`. Those two displacements very nearly cancel, so the loop's circle
  // comes out centred on the node itself -- the loop encircles the node rather than hanging clear of
  // it, and the visible part is whatever the node's own outline does not cover.
  assert.ok(Math.hypot(shape.cx, shape.cy) < 0.01,
    `the loop is centred on the node (${shape.cx}, ${shape.cy})`);
  // So the far side of the loop is a full radius away from the node, which is what makes it visible at
  // all given a node radius of 20 and a loop radius of 17: the two overlap and the trim decides.
  const far = onArc(shape, (shape.start + shape.end) / 2);
  assert.ok(Math.abs(distance(far, self) - shape.r) < 0.02, `the far side is a radius out (${distance(far, self)})`);
}
{
  // THE SELF-LINK SCALE `_sl.e` GROWS THE LOOP, and the aim flag `_sl.w` turns it. Both are how the
  // layout tells the emitter where a loop may go, so both must actually reach the geometry.
  // Note the single node object: a self link is identified by `sourceNode === targetNode`, by identity
  // and not by position, so two equal nodes at the same point are NOT a self link.
  const loopFor = sl => {
    const one = nodeAt(0, 0, { _c: 20, _sl: sl });
    return arc(one, one, { offset: 0 }).shape;
  };
  const small = loopFor({ x: 0, y: 0, e: 1, w: false });
  const large = loopFor({ x: 0, y: 0, e: 3, w: false });
  assert.ok(large.r > small.r, `a bigger scale is a bigger loop (${large.r} vs ${small.r})`);
  assert.ok(Math.abs(large.r / small.r - 3) < 0.01, 'and roughly proportionally so');
  // The two aims point the loop in different directions -- 180 degrees versus 225 -- which shows as a
  // different centre for the same size.
  const flat = loopFor({ x: 0, y: 0, e: 1, w: true });
  const diagonal = loopFor({ x: 0, y: 0, e: 1, w: false });
  assert.ok(Math.abs(flat.r - diagonal.r) < 1e-9, 'the same size');
  // Both are centred on the node, so the aim is NOT visible in the centre -- only in the sweep.
  assert.ok(Math.hypot(flat.cx - diagonal.cx, flat.cy - diagonal.cy) < 0.01,
    'the two aims share a centre, so the centre cannot distinguish them');
  assert.ok(Math.abs(flat.start - diagonal.start) > 0.5,
    `but the sweep can (${flat.start} vs ${diagonal.start})`);
  // AND THE AIM IS OBSERVABLE IN WHERE THE LOOP HANGS. `_sl.w` aims due left (180 degrees), so the far
  // side of the loop is level with the node; without it the aim is 225 degrees and the loop hangs up
  // and to the left, at 45 degrees. Read off the arc's own mid-sweep point, which is the extreme of the
  // loop -- the centres alone cannot show this, since both sit on the node.
  const farOf = shape => onArc(shape, (shape.start + shape.end) / 2);
  const flatFar = farOf(flat);
  const diagonalFar = farOf(diagonal);
  assert.ok(flatFar.x < -1, `the flat loop hangs left (${flatFar.x})`);
  assert.ok(Math.abs(flatFar.y) < 0.1, `and stays level (${flatFar.y})`);
  assert.ok(diagonalFar.x < -1 && diagonalFar.y < -1,
    `the diagonal loop hangs up and to the left (${diagonalFar.x}, ${diagonalFar.y})`);
  assert.ok(Math.abs(diagonalFar.x - diagonalFar.y) < 0.1, 'at 45 degrees, which is what 225 means');
  // `_sl.x`/`_sl.y` translate the whole loop, which is how several self links on one node are spread.
  const moved = loopFor({ x: 100, y: 0, e: 1, w: false });
  assert.ok(Math.abs(moved.cx - diagonal.cx - 100) < 1e-9, 'translated by the offset');
}
{
  // A SELF LINK SKIPS THE VISIBILITY TEST, because its endpoints are inside its own node by
  // construction and it would otherwise always reject itself. Shown with a node whose radius easily
  // swallows the manufactured chord: a two-node arc of that size would be dropped.
  const fat = nodeAt(0, 0, { _c: 200, _sl: { x: 0, y: 0, e: 1, w: false } });
  assert.strictEqual(arc(fat, fat, { offset: 0 }).drawn, true, 'still drawn');
  // The comparable two-node case, for contrast: both ends buried in the source node's radius.
  const swallowed = arc(
    nodeAt(0, 0, { _c: 500 }), nodeAt(200, 0, { _c: 500 }), { offset: 30 },
  );
  assert.strictEqual(swallowed.drawn, false, 'a two-node arc inside a node is dropped');
  assert.strictEqual(swallowed.emitter.kinds()[0], 'hidden');
  // And the hidden body is an ARC, matching the shape the link would have had.
  assert.deepStrictEqual(swallowed.emitter.kinds(),
    ['hidden', 'arc', 'anchor', 'anchor', 'anchor']);
  assert.deepStrictEqual(swallowed.emitter.of('arc')[0].args.slice(0, 5), [0, 0, 0, 0, 0],
    'collapsed to nothing');
}
{
  // ARROWHEADS ON AN ARC: the sequence is the arc, then the two heads, in source-then-target order.
  const self = nodeAt(0, 0, { _c: 20, _sl: { x: 0, y: 0, e: 1, w: false } });
  const { emitter } = arc(self, self, { offset: 0, a1: true, a2: true, colour2: '#00f' });
  assert.deepStrictEqual(emitter.kinds(), ['arc', 'triangle', 'triangle']);
  const heads = emitter.of('triangle');
  assert.ok(heads[0].args[10].endsWith('a1'));
  assert.ok(heads[1].args[10].endsWith('a2'));
  assert.strictEqual(heads[0].args[6], '#f00');
  assert.strictEqual(heads[1].args[6], '#00f');
  // THE ARROWHEADS EAT INTO THE SWEEP, so the drawn arc stops short of the tips at both ends.
  const bare = arc(self, self, { offset: 0 }).shape;
  const armed = arc(self, self, { offset: 0, a1: true, a2: true }).shape;
  assert.ok(armed.start > bare.start, `the start backed off (${armed.start} vs ${bare.start})`);
  assert.ok(armed.end < bare.end, `and the end (${armed.end} vs ${bare.end})`);
}
{
  // `emitArcArrowhead` AIMS THE HEAD ALONG THE ARC, not along the chord. The construction: a circle of
  // the head's own length around the tip crosses the link's circle where the head's base must sit.
  // The observable consequence is that the head's tip is exactly where it was asked to go, and the
  // base sits back along the curve -- so the tip is the third vertex and it is on the circle.
  const emitter = recordingEmitter();
  emitArcArrowhead(emitter, 0, 0, 100, 100, 0, true, 2, 1, '#f00', 'A', 1, options());
  assert.deepStrictEqual(emitter.kinds(), ['triangle'], 'one triangle');
  const head = emitter.of('triangle')[0].args;
  assert.strictEqual(head[4], 100, 'the tip is the third vertex, at the requested point');
  assert.strictEqual(head[5], 0);
  assert.strictEqual(head[7], -1, 'no stroke');
  assert.strictEqual(head[11], -1, 'not anchored');
  // THE BASE MIDPOINT LIES ON THE LINK'S CIRCLE. That is what "along the arc" means: the head's axis
  // is a chord of the link's own circle, so its far end is back on the curve. The two corners
  // themselves straddle the circle, one inside and one outside, so it is the midpoint that must be
  // checked -- a chord-aimed head would put this midpoint off the circle instead.
  const baseMid = { x: (head[0] + head[2]) / 2, y: (head[1] + head[3]) / 2 };
  assert.ok(Math.abs(Math.hypot(baseMid.x, baseMid.y) - 100) < 0.5,
    `the base midpoint is on the link's circle (${Math.hypot(baseMid.x, baseMid.y)})`);
  assert.ok(baseMid.y > 1, 'and back along the sweep from the tip, not at it');
  // THE SWEEP DIRECTION PICKS WHICH CROSSING, so the two directions produce mirror-image heads about
  // the tip -- one pointing forwards along the arc, one backwards.
  const other = recordingEmitter();
  emitArcArrowhead(other, 0, 0, 100, 100, 0, false, 2, 1, '#f00', 'A', 1, options());
  const reversed = other.of('triangle')[0].args;
  const reversedMid = { x: (reversed[0] + reversed[2]) / 2, y: (reversed[1] + reversed[3]) / 2 };
  assert.ok(Math.abs(reversedMid.y + baseMid.y) < 1e-9,
    `the base swaps to the other side of the tip (${reversedMid.y} vs ${baseMid.y})`);
  assert.ok(Math.abs(reversedMid.x - baseMid.x) < 1e-9, 'at the same distance along');
  assert.ok(Math.abs(reversedMid.y - baseMid.y) > 1, 'and genuinely a different head');
}
{
  // WHEN THE TWO CIRCLES DO NOT MEET -- the head is longer than the whole arc, or the radius is
  // degenerate -- there is no valid direction, and rather than guess one this emits a ZERO-SIZED
  // TRIANGLE MARKED HIDDEN. That keeps the head's primitive and its id at a stable index, which is
  // what lets the renderer diff frames instead of rebuilding.
  const emitter = recordingEmitter();
  emitArcArrowhead(emitter, 0, 0, 1e-6, 500, 500, true, 2, 1, '#f00', 'A', 1, options());
  assert.deepStrictEqual(emitter.kinds(), ['triangle'], 'the primitive is still there');
  const head = emitter.of('triangle')[0].args;
  assert.deepStrictEqual(head.slice(0, 6), [0, 0, 0, 0, 0, 0], 'collapsed to a point');
  assert.strictEqual(head[10], 'A', 'and it keeps its id');
  assert.strictEqual(head[13], true, 'flagged hidden');
  assert.strictEqual(head.length, 14, 'the hidden flag is the fourteenth argument');
}
{
  // THE HALO PASS SWITCHES LAYER, DRAWS, AND SWITCHES BACK. The restore is as much a part of the
  // contract as the draw -- without it every primitive emitted after a halo would land in the halo
  // layer and sit behind the links.
  const emitter = recordingEmitter();
  const link = { off: 0, _ha0: { c: '#0f0', w: 6 }, _ha2: { c: '#00f', w: 10 } };
  emitLinkHalos(
    emitter, 'H', nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), link,
    1, false, viewOptions(), options(), 2, undefined,
  );
  assert.deepStrictEqual(emitter.kinds(), ['setLayer', 'line', 'line', 'setLayer']);
  assert.strictEqual(emitter.of('setLayer')[0].args[0], LAYER.HALOS, 'into the halo layer');
  assert.strictEqual(emitter.of('setLayer')[1].args[0], 'BASE', 'and back to whatever was there');
  // TWO HALOS, DRAWN IN KEY ORDER, so `_ha0` ends up innermost -- which is the order they are found in
  // `INTERNAL_HALO_KEYS` rather than the order they happen to sit on the object.
  const [first, second] = emitter.of('line');
  assert.strictEqual(first.args[4], '#0f0', '_ha0 first');
  assert.strictEqual(first.args[6], 6, 'at its own width');
  assert.strictEqual(second.args[4], '#00f', 'then _ha2');
  assert.strictEqual(second.args[6], 10);
  // EVERY HALO IS DRAWN WITHOUT ARROWHEADS OR LABELS: a second copy of a filled head would show as a
  // coloured fringe, and a second copy of every label would be worse. Visible as the absence of any
  // `triangle` or `anchor` in the sequence above.
  assert.strictEqual(emitter.of('triangle').length, 0);
  assert.strictEqual(emitter.of('anchor').length, 0);
  // Halos are never dashed, whatever the link they surround does.
  assert.strictEqual(first.args[8], 'solid');
  assert.strictEqual(link._noHalos, false, 'and the link records that it has halos');
}
{
  // WITH NO HALOS the pass still switches layer and back -- so the layer discipline holds on the empty
  // path too -- and records `_noHalos`, which lets the caller skip the whole call next frame.
  const emitter = recordingEmitter();
  const link = {};
  emitLinkHalos(
    emitter, 'H', nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), link,
    1, false, viewOptions(), options(), 2, undefined,
  );
  assert.deepStrictEqual(emitter.kinds(), ['setLayer', 'setLayer'], 'nothing drawn');
  assert.strictEqual(link._noHalos, true);
  // Only the five INTERNAL keys are consulted, so a public halo slot does not trigger the pass. That
  // split is what keeps selection and hover halos separate from the caller's own.
  const publicOnly = recordingEmitter();
  const withPublic = { ha0: { c: '#f0f', w: 8 } };
  emitLinkHalos(
    publicOnly, 'H', nodeAt(0, 0, { _c: 20 }), nodeAt(200, 0, { _c: 20 }), withPublic,
    1, false, viewOptions(), options(), 2, undefined,
  );
  assert.strictEqual(withPublic._noHalos, true, 'a public halo is not an internal one');
  assert.strictEqual(publicOnly.of('line').length, 0);
  assert.strictEqual(INTERNAL_HALO_KEYS.length, 5, 'five internal slots');
}
{
  // `curveDirection` DOES DOUBLE DUTY: it selects the emitter AND is passed on as the Bezier emitter's
  // orientation. One value, two jobs, because "is this link curved" and "which way does it curve" are
  // the same question. Checked by the primitive each choice produces.
  const halo = { _ha0: { c: '#0f0', w: 6 } };
  const emitFor = (link, curveDirection) => {
    const emitter = recordingEmitter();
    const source = nodeAt(0, 0, { _c: 20 });
    const target = link.self ? source : nodeAt(200, 0, { _c: 20 });
    emitLinkHalos(
      emitter, 'H', source, target, { ...halo, ...link },
      1, false, viewOptions(), options(), 2, curveDirection,
    );
    return emitter.kinds();
  };
  assert.deepStrictEqual(emitFor({}, 'horizontal'), ['setLayer', 'bezier', 'setLayer'],
    'a curve direction means a bezier');
  assert.deepStrictEqual(emitFor({ off: 40 }, undefined), ['setLayer', 'arc', 'setLayer'],
    'an offset with no curve direction means an arc');
  assert.deepStrictEqual(emitFor({}, undefined), ['setLayer', 'line', 'setLayer'],
    'and neither means a straight line');
  // A self link is an arc whatever its configured shape, which is why the emitter choice tests node
  // identity as well as the offset.
  const self = nodeAt(0, 0, { _c: 20, _sl: { x: 0, y: 0, e: 1, w: false } });
  const emitter = recordingEmitter();
  emitLinkHalos(
    emitter, 'H', self, self, { ...halo }, 1, false, viewOptions(), options(), 2, undefined,
  );
  assert.deepStrictEqual(emitter.kinds(), ['setLayer', 'arc', 'setLayer']);
}
{
  // THE CLIPPING WIDTH IS THE LINK'S, NOT THE HALO'S. Without the split a wide halo would be trimmed as
  // though the link were that wide and would start well outside the node, leaving a visible gap between
  // halo and node. Observable as the halo's endpoints matching a thin link's rather than a fat one's.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  const emitter = recordingEmitter();
  emitLinkHalos(
    emitter, 'H', source, target, { _ha0: { c: '#0f0', w: 40 } },
    1, false, viewOptions(), options({ tight: true }), 2, undefined,
  );
  const halo = emitter.of('line')[0].args;
  const plain = straight(source, target, { width: 2, options: options({ tight: true }) });
  const line = plain.emitter.of('line')[0].args;
  assert.ok(Math.abs(halo[0] - line[0]) < 1e-9,
    `the 40px halo is clipped like the 2px link (${halo[0]} vs ${line[0]})`);
  assert.strictEqual(halo[6], 40, 'but drawn at its own width');
}

// ==================================================================================================
// internalLinkDetours.js
// ==================================================================================================
{
  // The four flow directions a sequential layout supports, frozen.
  assert.deepStrictEqual([...ORIENTATIONS], ['up', 'down', 'left', 'right']);
  assert.strictEqual(ORIENTATIONS.length, 4);
}
{
  // `toNonNegativeNumber` REJECTS BEFORE COERCING, because `+null`, `+false` and `+''` are all 0 and
  // `+true` is 1 -- so silently accepting `false` as 0 would turn a mistyped option into a real
  // setting. Each of the four is checked individually, since each is a separate guard.
  assert.strictEqual(toNonNegativeNumber(null, 99), 99);
  assert.strictEqual(toNonNegativeNumber(false, 99), 99);
  assert.strictEqual(toNonNegativeNumber(true, 99), 99);
  assert.strictEqual(toNonNegativeNumber('', 99), 99);
  // What it accepts: non-negative finite numbers, and numeric strings.
  assert.strictEqual(toNonNegativeNumber(5, 99), 5);
  assert.strictEqual(toNonNegativeNumber(0, 99), 0, 'zero is a real setting');
  assert.strictEqual(toNonNegativeNumber('5', 99), 5);
  assert.strictEqual(toNonNegativeNumber('2.5', 99), 2.5);
  // What it falls back on: negatives, non-finite values, and anything that will not coerce.
  assert.strictEqual(toNonNegativeNumber(-1, 99), 99);
  assert.strictEqual(toNonNegativeNumber(NaN, 99), 99);
  assert.strictEqual(toNonNegativeNumber(Infinity, 99), 99);
  assert.strictEqual(toNonNegativeNumber(undefined, 99), 99);
  assert.strictEqual(toNonNegativeNumber({}, 99), 99);
  assert.strictEqual(toNonNegativeNumber('nonsense', 99), 99);
  // PRESERVED DEVIATION (src/ GAPS section 5): ARRAYS ARE NOT REJECTED, so `[]` becomes 0 and `[5]`
  // becomes 5. Given the trouble the artifact goes to over `null`, `false` and `''` this looks like an
  // omission from the same list -- but it is unambiguous, so it stands, and it is pinned here so a
  // future tidy-up is a deliberate change rather than an accident.
  assert.strictEqual(toNonNegativeNumber([], 99), 0, 'an empty array coerces to 0');
  assert.strictEqual(toNonNegativeNumber([5], 99), 5, 'and a single-element array to its element');
  assert.strictEqual(toNonNegativeNumber([1, 2], 99), 99, 'though a longer one does not coerce');
}

/**
 * Builds the smallest structure `assignInternalLinkOffsets` will accept: one component, one level, a
 * row of vertices, and one same-level link between the first and last of them.
 */
const detourFixture = ({
  vertices, level = 1, levelGaps = [100, 200, 300], orientation = 'down', baseGap = 100, members = 1,
}) => {
  const itemsById = {};
  vertices.forEach(vertex => { itemsById[vertex.id] = vertex; });
  const byComponentAndLevel = { c0: [] };
  byComponentAndLevel.c0[level] = { vertices: vertices.map(vertex => vertex.id) };
  const link = {
    id: 'L', c: 'c0', level, id1: vertices[0].id, id2: vertices[vertices.length - 1].id,
    links: Array.from({ length: members }, (_unused, index) => ({ id: `m${index}`, sign: 1 })),
  };
  const offsets = {};
  assignInternalLinkOffsets(
    [link], byComponentAndLevel, itemsById, orientation, baseGap, offsets, levelGaps,
  );
  return offsets;
};

/** A vertex with the fields the detour code reads. */
const vertex = (id, over = {}) => ({
  id, orderPos: 0, r: 10, x: 0, parentEdges: [], childEdges: [], ...over,
});

/** Three vertices in a row, with a solid 25-radius node in the middle. */
const withSolidMiddle = () => [
  vertex('a', { orderPos: 0, x: 0 }),
  vertex('mid', { orderPos: 1, r: 25 }),
  vertex('b', { orderPos: 2, x: 200 }),
];

{
  // ONE LINK ROUND ONE SOLID NODE. The offset is the widest node in the way plus the fixed clearance,
  // plus the endpoints' horizontal separation divided by the base gap: 25 + 20 + 200/100 = 47. Derived
  // from the fixture rather than transcribed, so the three terms are separable.
  const offsets = detourFixture({ vertices: withSolidMiddle() });
  assert.deepStrictEqual(Object.keys(offsets), ['m0'], 'one member, one entry');
  assert.strictEqual(offsets.m0.off, 25 + 20 + 200 / 100);
  // Each term moves it independently.
  const wider = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('mid', { orderPos: 1, r: 26 }),
      vertex('b', { orderPos: 2, x: 200 })],
  });
  assert.strictEqual(wider.m0.off, 26 + 20 + 2, 'a wider node pushes further out');
  const closer = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('mid', { orderPos: 1, r: 25 }),
      vertex('b', { orderPos: 2, x: 0 })],
  });
  assert.strictEqual(closer.m0.off, 45, 'endpoints at the same x contribute nothing');
  // PRESERVED DEVIATION (src/ GAPS section 5, item 3): the horizontal term DIVIDES by `baseGap`, so a
  // tighter graph produces a LARGER detour for the same separation. That reads like the reciprocal of
  // the intent, but it is unambiguous in the artifact.
  // (A roomier level gap here, so the cap does not mask the term being measured.)
  const roomyGaps = [1000, 1000, 1000];
  const tight = detourFixture({ vertices: withSolidMiddle(), baseGap: 20, levelGaps: roomyGaps });
  const loose = detourFixture({ vertices: withSolidMiddle(), baseGap: 200, levelGaps: roomyGaps });
  assert.strictEqual(tight.m0.off, 45 + 200 / 20, 'a smaller base gap gives a bigger detour');
  assert.strictEqual(loose.m0.off, 45 + 200 / 200, 'and a larger one a smaller detour');
  assert.ok(tight.m0.off > loose.m0.off, 'which is the reciprocal of what the name suggests');
}
{
  // NOTHING IS WRITTEN WHEN EVERY NODE IN THE WAY IS A DUMMY. A dummy occupies no visual space, so
  // there is nothing to detour around. The whole body is guarded rather than an offset of 0 written,
  // because downstream an ABSENT entry and a ZERO offset are different things.
  const offsets = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('_dummy1', { orderPos: 1 }),
      vertex('b', { orderPos: 2, x: 200 })],
  });
  assert.deepStrictEqual(offsets, {}, 'no entry at all, not an entry of 0');
  // One solid node among the dummies is enough to bring the detour back.
  const mixed = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('_dummy1', { orderPos: 1 }),
      vertex('solid', { orderPos: 2, r: 15 }), vertex('b', { orderPos: 3, x: 200 })],
  });
  assert.strictEqual(mixed.m0.off, 15 + 20 + 2, 'and the dummy contributes no width');
  // ADJACENT ENDPOINTS have nothing between them at all, so `allDummies` is never cleared and nothing
  // is written -- the degenerate case where the loop body never runs.
  const adjacent = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('b', { orderPos: 1, x: 200 })],
  });
  assert.deepStrictEqual(adjacent, {}, 'neighbours need no detour');
}
{
  // ORIENTATION FLIPS THE SIDE. `right` and `up` invert it, which is what makes the sign of `off` carry
  // the side and saves the renderer a separate flag. The MAGNITUDE is unchanged, so this really is a
  // reflection rather than a different route.
  const down = detourFixture({ vertices: withSolidMiddle(), orientation: 'down' });
  const right = detourFixture({ vertices: withSolidMiddle(), orientation: 'right' });
  const up = detourFixture({ vertices: withSolidMiddle(), orientation: 'up' });
  const left = detourFixture({ vertices: withSolidMiddle(), orientation: 'left' });
  assert.ok(down.m0.off > 0, 'down bows one way');
  assert.strictEqual(right.m0.off, -down.m0.off, 'right bows the other');
  assert.strictEqual(up.m0.off, -down.m0.off, 'and so does up');
  assert.strictEqual(left.m0.off, down.m0.off, 'left is the same as down');
}
{
  // A BUNDLE FANS OUT at `PREFERRED_FAN_STEP` intervals, stacking outwards from the base offset -- so
  // several same-level links between one pair stay distinguishable, and the fan is monotonic.
  const offsets = detourFixture({ vertices: withSolidMiddle(), members: 3 });
  const stacked = [offsets.m0.off, offsets.m1.off, offsets.m2.off];
  assert.strictEqual(stacked[0], 47, 'the first member sits at the base offset');
  for (let index = 1; index < stacked.length; index++) {
    assert.ok(stacked[index] > stacked[index - 1], `member ${index} is further out`);
  }
  // THE STEP SHRANK TO FIT, then hit its own floor. The cap here is half the level gap, 50, and the
  // preferred step of 40 would put the third member at 127 -- so the step is recomputed as
  // (50 - 47) / 2 = 1.5, and then FLOORED AT 10 because legibility is preferred over staying inside
  // the level gap. This is the case where the fan deliberately overflows its cap.
  assert.deepStrictEqual(stacked, [47, 57, 67], 'a 10px floor, overflowing the 50px cap');
  // A single member is not fanned at all, so the step never applies.
  const single = detourFixture({ vertices: withSolidMiddle(), members: 1 });
  assert.strictEqual(single.m0.off, 47);
  // With room to spare the preferred 40px step is used instead of the floor.
  const roomy = detourFixture({ vertices: withSolidMiddle(), members: 3, levelGaps: [400, 400, 400] });
  assert.deepStrictEqual(
    [roomy.m0.off, roomy.m1.off, roomy.m2.off], [47, 87, 127], 'the full 40px step',
  );
}
{
  // THE CAP IS HALF THE LEVEL GAP ON THE SIDE BEING DETOURED INTO, so a detour never bleeds into a
  // neighbouring level. Here the base offset would be 245 but the gap of 100 caps it at 50.
  const offsets = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('mid', { orderPos: 1, r: 225 }),
      vertex('b', { orderPos: 2, x: 200 })],
  });
  assert.strictEqual(offsets.m0.off, 50, 'capped at half of levelGaps[0]');
  // At LEVEL 0 there is no previous gap, so it falls back to the largest gap in the graph -- which is
  // what keeps a detour on the top level from collapsing to nothing.
  const topLevel = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }), vertex('mid', { orderPos: 1, r: 225 }),
      vertex('b', { orderPos: 2, x: 200 })],
    level: 0,
  });
  assert.strictEqual(topLevel.m0.off, 150, 'half of the largest gap, 300');
  // `extentsBetweenLevels` overrides the plain radius when present, taking the larger of its two sides.
  const extents = detourFixture({
    vertices: [vertex('a', { orderPos: 0 }),
      vertex('mid', { orderPos: 1, r: 5, extentsBetweenLevels: { before: 12, after: 26 } }),
      vertex('b', { orderPos: 2, x: 200 })],
  });
  assert.strictEqual(extents.m0.off, 26 + 20 + 2, 'the larger extent, not the radius');
}
{
  // AN EMPTY LINK SET writes nothing and does not throw -- the degenerate input the layout produces
  // whenever no edge happens to be same-level, which is most graphs.
  const offsets = {};
  assignInternalLinkOffsets([], {}, {}, 'down', 100, offsets, [100]);
  assert.deepStrictEqual(offsets, {});
  // THE COMPONENT KEY FILTERS, so a per-component pass skips links belonging to others. Passed here as
  // a key that matches nothing, so nothing is written despite a perfectly valid link.
  const filtered = {};
  const vertices = withSolidMiddle();
  const itemsById = {};
  vertices.forEach(v => { itemsById[v.id] = v; });
  const link = {
    id: 'L', c: 'c0', level: 1, id1: 'a', id2: 'b', links: [{ id: 'm0', sign: 1 }],
  };
  assignInternalLinkOffsets(
    [link], { c0: [undefined, { vertices: vertices.map(v => v.id) }] }, itemsById,
    'down', 100, filtered, [100, 200], 'other-component',
  );
  assert.deepStrictEqual(filtered, {}, 'a link in another component is skipped');
  // And with the matching key it is processed, so the filter is not simply always-on.
  const matched = {};
  assignInternalLinkOffsets(
    [link], { c0: [undefined, { vertices: vertices.map(v => v.id) }] }, itemsById,
    'down', 100, matched, [100, 200], 'c0',
  );
  assert.strictEqual(matched.m0.off, 47);
}
{
  // `member.sign` MULTIPLIES THE SIDE, so a member can be flipped independently of the bundle. The two
  // signs give equal and opposite offsets.
  const build = sign => {
    const vertices = withSolidMiddle();
    const itemsById = {};
    vertices.forEach(v => { itemsById[v.id] = v; });
    const offsets = {};
    assignInternalLinkOffsets(
      [{ id: 'L', c: 'c0', level: 1, id1: 'a', id2: 'b', links: [{ id: 'm0', sign }] }],
      { c0: [undefined, { vertices: vertices.map(v => v.id) }] }, itemsById,
      'down', 100, offsets, [100, 200],
    );
    return offsets.m0.off;
  };
  assert.strictEqual(build(1), 47);
  assert.strictEqual(build(-1), -47, 'the member sign flips it');
}
{
  // THE SIDE IS CHOSEN BY COUNTING WHAT IS IN THE WAY: the detour goes round whichever side of the
  // in-between nodes carries FEWER links, since that is where it will cross least. More child links
  // than parent links sends it the other way.
  const withCounts = (parentLinks, childLinks) => detourFixture({
    vertices: [
      vertex('a', { orderPos: 0 }),
      vertex('mid', {
        orderPos: 1,
        r: 25,
        parentEdges: [{ numLinks: parentLinks }],
        childEdges: [{ numLinks: childLinks }],
      }),
      vertex('b', { orderPos: 2, x: 200 }),
    ],
  });
  assert.ok(withCounts(1, 5).m0.off > 0, 'more links below, so bow the default way');
  assert.ok(withCounts(5, 1).m0.off < 0, 'more links above, so bow the other way');
  // The two are mirror images, so the count changes the SIDE and not the distance.
  assert.strictEqual(withCounts(5, 1).m0.off, -withCounts(1, 5).m0.off);
  // AND THE CAP FOLLOWS THE SIDE: the chosen side selects which level gap bounds the detour, so the
  // same geometry can be capped differently depending on which way it went. `levelGaps[1]` is 200
  // (cap 100) one way and `levelGaps[0]` is 100 (cap 50) the other.
  const wide = detourFixture({
    vertices: [
      vertex('a', { orderPos: 0 }),
      vertex('mid', { orderPos: 1, r: 225, parentEdges: [{ numLinks: 1 }], childEdges: [{ numLinks: 5 }] }),
      vertex('b', { orderPos: 2, x: 200 }),
    ],
  });
  assert.strictEqual(wide.m0.off, 50, 'the previous level\'s gap');
  const other = detourFixture({
    vertices: [
      vertex('a', { orderPos: 0 }),
      vertex('mid', { orderPos: 1, r: 225, parentEdges: [{ numLinks: 5 }], childEdges: [{ numLinks: 1 }] }),
      vertex('b', { orderPos: 2, x: 200 }),
    ],
  });
  assert.strictEqual(other.m0.off, -100, 'and this level\'s gap the other way');
}
{
  // PRESERVED DEVIATION (src/ GAPS section 5, item 1): ON AN EXACT TIE the side is recomputed from a
  // DIFFERENT METRIC over DIFFERENT NODES -- `parentEdges.length`/`childEdges.length`, an edge count
  // ignoring `numLinks`, taken over the two ENDPOINT nodes rather than the ones in between. So the
  // fallback answers a different question from the primary test.
  //
  // The fixture makes that observable: the node in the way has equal summed `numLinks` (so the primary
  // test ties), while the ENDPOINTS carry lopsided edge COUNTS that the primary metric never looks at.
  const tie = parentEdgeCount => detourFixture({
    vertices: [
      vertex('a', {
        orderPos: 0,
        parentEdges: Array.from({ length: parentEdgeCount }, () => ({ numLinks: 1 })),
        childEdges: [],
      }),
      vertex('mid', {
        orderPos: 1, r: 25,
        parentEdges: [{ numLinks: 3 }],
        childEdges: [{ numLinks: 3 }],
      }),
      vertex('b', { orderPos: 2, x: 200 }),
    ],
  });
  // No endpoint edges either: still a tie, so the default side stands.
  assert.ok(tie(0).m0.off > 0, 'a total tie keeps the default side');
  // An endpoint parent-edge COUNT of 2 against a child count of 0 flips it -- even though not one
  // `numLinks` value changed, and even though the node actually in the way is untouched. That is
  // exactly the deviation: a different metric over a different population.
  assert.ok(tie(2).m0.off < 0, 'the endpoint edge count decides the tie');
}
{
  // `applyOrientationToLevels` walks every level of every component and transforms the vertices in
  // place. Under `down` -- the orientation the layout computes in -- it is the identity, which is the
  // one case checkable without reimplementing the transform.
  const itemsById = {
    a: { id: 'a', x: 10, y: 20, r: 5 },
    b: { id: 'b', x: 30, y: 40, r: 5 },
  };
  const byComponentAndLevel = { c0: [{ vertices: ['a'] }, { vertices: ['b'] }] };
  applyOrientationToLevels(itemsById, byComponentAndLevel, 'down');
  assert.deepStrictEqual(itemsById.a, { id: 'a', x: 10, y: 20, r: 5 }, 'down is the identity');
  assert.deepStrictEqual(itemsById.b, { id: 'b', x: 30, y: 40, r: 5 });
  // `left` transposes, which is enough to show the transform is actually applied to every level rather
  // than only the first. Asserted as "x and y swapped" rather than by recomputing the matrix.
  applyOrientationToLevels(itemsById, byComponentAndLevel, 'left');
  assert.strictEqual(itemsById.a.x, -20, 'the first level was transformed: transposed and reflected');
  assert.strictEqual(itemsById.a.y, 10);
  assert.strictEqual(itemsById.b.x, -40, 'and so was the second');
  assert.strictEqual(itemsById.b.y, 30);
  // An empty structure is a no-op rather than a throw.
  applyOrientationToLevels({}, {}, 'down');
  applyOrientationToLevels({}, { c0: [] }, 'left');
}

// ==================================================================================================
// linkAggregation.js -- groups parallel links, conserves the children
// ==================================================================================================

/**
 * The injected model interface, backed by a plain map. Everything is shown and nothing is backed off
 * unless a test says otherwise, so a fixture only has to describe the links themselves.
 */
const aggregationModel = (links, over = {}) => {
  const byId = {};
  links.forEach(link => { byId[link.id] = link; });
  return {
    byId,
    getLinks: () => byId,
    getLinkByID: id => byId[id],
    isItemShown: () => true,
    getAncestryIds: id => [id],
    isFullyBackedOff: () => false,
    getArrowheadsRelativeToParentAggregateIdOrder: () => ({ a1: false, a2: false }),
    getAggregateLinkArrows: () => ({ a1: false, a2: false }),
    ensureShownItemsCached() {},
    ...over,
  };
};

/** The endpoint-pair key, matching the convention `collectLinkGroups` expects. */
const pairKey = link => (link.id1 > link.id2 ? link.id1 + link.id2 : link.id2 + link.id1);

/** Groups links by endpoint pair, which is the collaborator the manager takes as an argument. */
const groupVisibleLinks = links => {
  const adjacencyGroups = {};
  const incidence = {};
  links.forEach(link => {
    const key = pairKey(link);
    (adjacencyGroups[key] = adjacencyGroups[key] || []).push(link.id);
    incidence[link.id] = { id1: link.id1, id2: link.id2 };
  });
  return { adjacencyGroups, incidence };
};

{
  // PARALLEL LINKS ARE GROUPED BY ENDPOINT PAIR, REGARDLESS OF DIRECTION, and the TOTAL CHILD COUNT IS
  // CONSERVED: every input link ends up as a child of exactly one aggregate. That conservation is the
  // property the whole module exists to maintain, and it is what the three repaired array comparisons
  // were breaking -- the artifact's callbacks discarded valid children.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l3', id1: 'n2', id2: 'n1' },
    { type: 'link', id: 'l4', id1: 'n1', id2: 'n3' },
  ];
  const model = aggregationModel(links);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(result.linksToMerge.length, 2, 'two endpoint pairs, two aggregates');
  const children = result.linksToMerge.flatMap(link => link._aggregateChildren);
  assert.strictEqual(children.length, links.length, 'every link is claimed exactly once');
  assert.deepStrictEqual([...children].sort(), ['l1', 'l2', 'l3', 'l4'], 'and none is lost or doubled');
  // The reversed link `l3` joined the n1-n2 group, so the pairing really is undirected.
  const pair = result.linksToMerge.find(link => link._aggregateChildren.includes('l3'));
  assert.deepStrictEqual(pair._aggregateChildren, ['l1', 'l2', 'l3']);
  // THE AGGREGATE'S ID IS BUILT FROM THE SORTED ENDPOINTS, so the same pair always yields the same id
  // whichever way round the links run.
  assert.strictEqual(pair.id, '_aggregate_n1-n2');
  assert.strictEqual(pair.id1, 'n1');
  assert.strictEqual(pair.id2, 'n2');
  // Every child is attached back to its parent, which is how the renderer knows to hide it.
  for (const link of links) {
    assert.ok(link._parentAggregate, `${link.id} was claimed`);
  }
  assert.strictEqual(links[3]._parentAggregate, '_aggregate_n1-n3', 'by the right parent');
  // The new aggregates are reported as created, once each, and the changed groups name them.
  assert.deepStrictEqual(result.eventProps.map(event => event.change), ['created', 'created']);
  assert.deepStrictEqual(result.linksToDelete, [], 'nothing to delete on a first pass');
  assert.strictEqual(result.changedLinkGroups.length, 2);
}
{
  // A SECOND PASS WITH THE SAME LINKS IS A NO-OP. Nothing to merge, nothing to delete, no group
  // reported as changed -- which is what stops the renderer rebuilding every frame, and is the
  // property the second repaired comparison was breaking (it forced unchanged aggregates to update).
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
  ];
  const model = aggregationModel(links);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const first = manager.processAllLinkAggregations(true, false, true);
  first.linksToMerge.forEach(link => { model.byId[link.id] = link; });
  const second = manager.processAllLinkAggregations(true, false, true);
  assert.deepStrictEqual(second.linksToMerge, [], 'nothing re-merged');
  assert.deepStrictEqual(second.linksToDelete, [], 'nothing deleted');
  assert.deepStrictEqual(second.changedLinkGroups, [], 'and no group reported as changed');
  assert.deepStrictEqual(second.eventProps, [], 'so no events either');
  // ADDING A LINK TO AN EXISTING GROUP reports an update rather than a creation, and the child list
  // grows to include it -- so the count is still conserved.
  const extra = { type: 'link', id: 'l3', id1: 'n1', id2: 'n2' };
  model.byId.l3 = extra;
  const third = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(third.linksToMerge.length, 1, 'the one affected aggregate');
  assert.deepStrictEqual(third.linksToMerge[0]._aggregateChildren, ['l1', 'l2', 'l3']);
  assert.deepStrictEqual(third.eventProps.map(event => event.change), ['updated']);
  assert.strictEqual(extra._parentAggregate, '_aggregate_n1-n2', 'and the newcomer is claimed');
}
{
  // DISABLING AGGREGATION RUNS ONE FINAL DELETION PASS AND RELEASES EVERY CHILD. Both halves matter:
  // the aggregates have to be deleted, and the children have to stop pointing at them or they would
  // stay hidden.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
  ];
  const model = aggregationModel(links);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const created = manager.processAllLinkAggregations(true, false, true);
  created.linksToMerge.forEach(link => { model.byId[link.id] = link; });
  assert.ok(links.every(link => link._parentAggregate), 'claimed while enabled');
  const disabled = manager.processAllLinkAggregations(false, false, true);
  assert.deepStrictEqual(disabled.linksToDelete, ['_aggregate_n1-n2'], 'the aggregate goes');
  assert.deepStrictEqual(disabled.linksToMerge, [], 'and nothing replaces it');
  assert.deepStrictEqual(disabled.eventProps.map(event => event.change), ['deleted']);
  assert.ok(links.every(link => link._parentAggregate === undefined), 'and every child is released');
  // A further disabled pass does nothing at all -- `wasEnabled` is now false, so the whole body is
  // skipped and `undefined` comes back rather than an empty result.
  assert.strictEqual(manager.processAllLinkAggregations(false, false, true), undefined);
}
{
  // A SINGLE LINK STILL GETS AN AGGREGATE. There is no minimum group size, because the aggregate is
  // what the renderer draws and a group of one still needs one. The created link carries the full
  // default shape -- width 1, no halos, an empty edit list -- so it is a complete item rather than a
  // patch to be merged onto something.
  const model = aggregationModel([{ type: 'link', id: 'x', id1: 'a', id2: 'b' }]);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(result.linksToMerge.length, 1);
  const aggregate = result.linksToMerge[0];
  assert.deepStrictEqual(aggregate._aggregateChildren, ['x']);
  assert.strictEqual(aggregate.type, 'link');
  assert.strictEqual(aggregate.w, 1);
  assert.strictEqual(aggregate._isAggregate, true);
  assert.strictEqual(aggregate._noHalos, true);
  assert.deepStrictEqual(aggregate._edit, []);
  assert.strictEqual(aggregate._disableHitTesting, false);
}
{
  // AN EMPTY LINK SET yields an empty result on every axis rather than a throw or a null.
  const manager = createAggregateLinkManager(aggregationModel([]), groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.deepStrictEqual(result, {
    linksToMerge: [], linksToDelete: [], changedLinkGroups: [], eventProps: [],
  });
  // And with aggregation never having been enabled, nothing is computed at all.
  const never = createAggregateLinkManager(aggregationModel([]), groupVisibleLinks);
  assert.strictEqual(never.processAllLinkAggregations(false, false, true), undefined,
    'disabled and never enabled means no work');
}
{
  // `aggregateBy` PARTITIONS A GROUP BY A DATA PROPERTY, giving one aggregate per distinct value, with
  // the value and the property recorded on each. The child count is still conserved across the
  // partition, which is the point.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2', d: { k: 'a' } },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2', d: { k: 'b' } },
    { type: 'link', id: 'l3', id1: 'n1', id2: 'n2', d: { k: 'b' } },
  ];
  const manager = createAggregateLinkManager(aggregationModel(links), groupVisibleLinks);
  const result = manager.processAllLinkAggregations({ aggregateBy: 'k' }, false, true);
  assert.strictEqual(result.linksToMerge.length, 2, 'two distinct values, two aggregates');
  const byValue = {};
  result.linksToMerge.forEach(link => { byValue[link._aggregateByValue] = link._aggregateChildren; });
  assert.deepStrictEqual(byValue, { a: ['l1'], b: ['l2', 'l3'] });
  assert.strictEqual(result.linksToMerge.flatMap(link => link._aggregateChildren).length, 3,
    'still every link, exactly once');
  // The id carries the property and value, so the two aggregates cannot collide.
  assert.deepStrictEqual(
    result.linksToMerge.map(link => link.id).sort(),
    ['_aggregate_n1-n2-k-a', '_aggregate_n1-n2-k-b'],
  );
  result.linksToMerge.forEach(link => assert.strictEqual(link._aggregateByProp, 'k'));
}
{
  // A SELF PAIR IS NOT AGGREGATED UNLESS `allowSelf` SAYS SO. Two calls, same links, opposite answers
  // -- which is the cleanest way to pin a flag whose only job is to gate one condition.
  const build = () => createAggregateLinkManager(
    aggregationModel([{ type: 'link', id: 's', id1: 'a', id2: 'a' }]), groupVisibleLinks,
  );
  assert.strictEqual(build().processAllLinkAggregations(true, false, true).linksToMerge.length, 0,
    'a link from a node to itself is left alone');
  const allowed = build().processAllLinkAggregations(true, true, true);
  assert.deepStrictEqual(allowed.linksToMerge.map(link => link.id), ['_aggregate_a-a']);
}
{
  // `getAggregateArrows` IS AN OR ACROSS THE CHILDREN, mapped onto the aggregate's own endpoint order.
  // One child pointing each way gives an aggregate with both heads, which is the behaviour that makes a
  // bundle of mixed-direction links read as bidirectional.
  const model = aggregationModel([
    { id: 'p', id1: 'n1', id2: 'n2', a1: true },
    { id: 'q', id1: 'n1', id2: 'n2', a2: true },
    { id: 'r', id1: 'n1', id2: 'n2' },
  ]);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', ['p', 'q']), { a1: true, a2: true });
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', ['p']), { a1: true, a2: false });
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', ['q']), { a1: false, a2: true });
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', ['r']), { a1: false, a2: false },
    'a child with no heads contributes none');
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', []), { a1: false, a2: false },
    'and an empty child list gives no heads rather than undefined');
  // A missing child is skipped rather than throwing, which matters because the child list can outlive
  // the child by one frame.
  assert.deepStrictEqual(manager.getAggregateArrows('n1', 'n2', ['p', 'gone']), { a1: true, a2: false });
}
{
  // `getBackgroundStateFromChildren` IS AN AND: the aggregate is a background link only if EVERY child
  // is. One foreground child among them promotes the whole bundle, which is the safe direction -- a
  // link hidden behind the nodes when it should not be is worse than the reverse.
  const model = aggregationModel([
    { id: 'p', id1: 'n1', id2: 'n2', bg: true },
    { id: 'q', id1: 'n1', id2: 'n2', bg: true },
    { id: 'r', id1: 'n1', id2: 'n2' },
  ]);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  assert.strictEqual(manager.getBackgroundStateFromChildren(['p', 'q']), true);
  assert.strictEqual(manager.getBackgroundStateFromChildren(['p', 'r']), false, 'one foreground child');
  assert.strictEqual(manager.getBackgroundStateFromChildren(['r']), false);
  // A MISSING CHILD READS AS NOT-BACKGROUND, because the optional chain gives `undefined` and the test
  // is `=== true`. So a stale id demotes the bundle rather than being ignored -- the same safe
  // direction, and worth pinning because it is not obvious from the expression.
  assert.strictEqual(manager.getBackgroundStateFromChildren(['p', 'gone']), false);
  // An EMPTY list is vacuously true, which is `Array.prototype.every`'s behaviour rather than a
  // decision this module made -- pinned so a future rewrite does not quietly change it.
  assert.strictEqual(manager.getBackgroundStateFromChildren([]), true, 'vacuously true');
}
{
  // A LINK THAT HAS MOVED BETWEEN PAIRS IS RELEASED, not silently kept in its old aggregate. Here `l2`
  // reports a different incidence than the group it was filed under, so it is dropped from the
  // aggregate and its `_parentAggregate` cleared -- which is the first of the three repaired
  // comparisons, the one whose broken form discarded VALID children instead.
  const moved = { type: 'link', id: 'l2', id1: 'n1', id2: 'n9' };
  const links = [{ type: 'link', id: 'l1', id1: 'n1', id2: 'n2' }, moved];
  const model = aggregationModel(links);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  // Both links are handed to the reconciler as ONE group, as though they had been grouped together
  // before `l2` moved. `processAllGroups` is false and the group is supplied explicitly.
  const result = manager.processAllLinkAggregations(true, false, false, [['l1', 'l2']]);
  assert.strictEqual(result.linksToMerge.length, 1, 'one aggregate for the surviving pair');
  assert.deepStrictEqual(result.linksToMerge[0]._aggregateChildren, ['l1'],
    'and it claims only the link that still belongs');
  assert.strictEqual(links[0]._parentAggregate, result.linksToMerge[0].id);
  assert.strictEqual(moved._parentAggregate, undefined, 'the moved link was released');
}
{
  // A FULLY BACKED-OFF LINK IS FILTERED OUT BEFORE GROUPING, so it never becomes a child. Same for a
  // link already claimed by another aggregate, and for one flagged `_du`. All three filters live in
  // `processGroups`, and a group left empty by them is skipped entirely rather than producing an
  // aggregate with no children.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l3', id1: 'n1', id2: 'n2', _du: true },
  ];
  const model = aggregationModel(links, { isFullyBackedOff: link => link?.id === 'l2' });
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(result.linksToMerge.length, 1);
  assert.deepStrictEqual(result.linksToMerge[0]._aggregateChildren, ['l1'],
    'the backed-off and the flagged links are both excluded');
  assert.strictEqual(links[1]._parentAggregate, undefined);
  assert.strictEqual(links[2]._parentAggregate, undefined);
  // A group in which EVERY link is filtered produces nothing at all.
  const allGone = createAggregateLinkManager(
    aggregationModel([{ type: 'link', id: 'only', id1: 'n1', id2: 'n2', _du: true }]),
    groupVisibleLinks,
  );
  assert.deepStrictEqual(allGone.processAllLinkAggregations(true, false, true).linksToMerge, []);
}
{
  // LIMITATION, RECORDED. `aggregateByDirection` is exercised only as far as the injected model allows:
  // the partition reads `getArrowheadsRelativeToParentAggregateIdOrder`, so a harness can drive it, but
  // the id-order semantics that method implements live in the real model and cannot be reconstructed
  // from this module alone. What IS pinned here is that the direction buckets become separate
  // aggregates with the direction in the id -- the part this module owns.
  const links = [
    { type: 'link', id: 'to1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'to2', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'from1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'both1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'none1', id1: 'n1', id2: 'n2' },
  ];
  const arrowsFor = {
    to1: { a1: true, a2: false }, to2: { a1: true, a2: false },
    from1: { a1: false, a2: true }, both1: { a1: true, a2: true },
    none1: { a1: false, a2: false },
  };
  const model = aggregationModel(links, {
    getArrowheadsRelativeToParentAggregateIdOrder: id => arrowsFor[id],
  });
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations({ aggregateByDirection: true }, false, true);
  const byDirection = {};
  result.linksToMerge.forEach(link => {
    byDirection[link._aggregateDirection] = link._aggregateChildren;
  });
  assert.deepStrictEqual(byDirection, {
    to: ['to1', 'to2'], from: ['from1'], both: ['both1'], none: ['none1'],
  }, 'four direction buckets, and every link in exactly one');
  assert.strictEqual(result.linksToMerge.flatMap(link => link._aggregateChildren).length, 5,
    'the count is conserved across the direction split too');
  // Each bucket's id carries its direction, so the four cannot collide.
  for (const link of result.linksToMerge) {
    assert.ok(link.id.endsWith(`-${link._aggregateDirection}`), `${link.id} names its direction`);
  }
  // The `all` bucket is NOT emitted when direction partitioning is on -- it is the alternative to it.
  assert.ok(!result.linksToMerge.some(link => link._aggregateDirection === 'all'));
}

console.log('suite-links: all assertions passed');
