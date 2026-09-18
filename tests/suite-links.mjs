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
} from '../src/links/linkGeometry.js';
import {
  arcEndpointsInsideShape, arcEndpointsVisible, circleBoxAngles, circleCircleAngles,
  circleHorizontalSegmentAngles, circleVerticalSegmentAngles, foldTrimAngle, trimArcAngleToNode,
} from '../src/links/arcLinkGeometry.js';
import {
  clipBezierToNodes, clipFractionWithProjectionLimit, findBezierEndpoint,
  measureBezierMidpoint, trimBezierControlPoints,
} from '../src/links/bezierLinkGeometry.js';
import {
  buildBezierControlPoints, emitBezierLink, emitStraightLink, LABEL_FRACTIONS, placeBezierAnchors,
} from '../src/links/linkRendering.js';
import { emitArcArrowhead, emitArcLink, emitLinkHalos } from '../src/links/arcLinkRendering.js';
import { ARROW_AXIS_RATIO, arrowLength } from '../src/render/arrowheads.js';
import { backOffForArrowhead, uprightTextAngle } from '../src/links/linkEndpoints.js';
import {
  applyOrientationToLevels, assignInternalLinkOffsets, ORIENTATIONS, toNonNegativeNumber,
} from '../src/links/internalLinkDetours.js';
import { createAggregateLinkManager } from '../src/links/linkAggregation.js';
import { cubicBezierEase, defaultEase, linearEase } from '../src/core/bezierEasing.js';
import {
  COARSE_QUADRATURE, evaluateAcrossSplit, evaluateCubic, FINE_QUADRATURE, FINE_SAMPLE_COUNT,
  remapThroughMidpoint,
} from '../src/geometry/bezierMath.js';
import { LAYER } from '../src/render/layerStack.js';
import { INTERNAL_HALO_KEYS } from '../src/items/styleProperties.js';
import { LinkShape, STYLE } from '../src/core/constants.js';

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
{
  // THE 1:50 RATIO IS A STRICT `<` ON BOTH HALVES, and every fixture above lands clear of it, so
  // nothing yet distinguishes `<` from `<=`. A pair sitting EXACTLY on the threshold must return 0.
  // Carried in x alone, which also pins the x terms of both squared lengths: the fixtures above have
  // `xs[2] === xs[3]` and `xs[5] === xs[6]`, so an off-by-one on either index is invisible there.
  const first = { xs: [0, 0, 0, 1, 1, 1, 51], ys: [0, 0, 0, 0, 0, 0, 0] };
  assert.strictEqual(collapseDegenerateHalf(first.xs, first.ys), 0,
    'first half 1, second half 50 -- exactly the ratio, and the comparison is strict');
  assert.strictEqual(first.xs.length, 7, 'so nothing was spliced');
  // AND THE FIXTURE IS GENUINELY ON THE BOUNDARY. Without this the assertion above could be passing on
  // a pair nowhere near the edge; a tenth of a pixel more second half tips it over.
  const justOver = { xs: [0, 0, 0, 1, 1, 1, 51.1], ys: [0, 0, 0, 0, 0, 0, 0] };
  assert.strictEqual(collapseDegenerateHalf(justOver.xs, justOver.ys), 1,
    'a hair past the ratio does collapse, so the pair above really is at it');
  // The mirror boundary on the second half, likewise exact and likewise nudged.
  const second = { xs: [0, 0, 0, 50, 50, 50, 51], ys: [0, 0, 0, 0, 0, 0, 0] };
  assert.strictEqual(collapseDegenerateHalf(second.xs, second.ys), 0, 'the same ratio the other way up');
  assert.strictEqual(second.xs.length, 7);
  const secondOver = { xs: [0, 0, 0, 50.1, 50.1, 50.1, 51], ys: [0, 0, 0, 0, 0, 0, 0] };
  assert.strictEqual(collapseDegenerateHalf(secondOver.xs, secondOver.ys), 2);
}
{
  // WHICH THREE POINTS ARE SPLICED OUT, pinned with all seven values DISTINCT. `splice(1, 3)` drops
  // indices 1..3, so the ORIGINAL start survives and the join does not. The fixtures above have
  // `xs[0] === xs[3]`, which makes splicing at 0 instead of 1 leave a byte-identical array -- the
  // collapse point is only observable when the value that must SURVIVE differs from the ones that go.
  const xs = [0.2, 7, 9, 0, 30, 60, 100];
  const ys = [0.2, 5, 6, 0, 11, 12, 13];
  assert.strictEqual(collapseDegenerateHalf(xs, ys), 1);
  assert.deepStrictEqual(xs, [0.2, 30, 60, 100], 'index 0 survives, 1..3 go');
  assert.deepStrictEqual(ys, [0.2, 11, 12, 13], 'and y at the same indices, not merely to the same length');
}
{
  // The second-half case with y distinct too. `2` splices indices 3..5. Asserted on ys BY CONTENT
  // rather than by length, because a dropped `ys.splice` leaves a four-point x array beside a
  // seven-point y array: same return value, same xs, and a curve the renderer cannot read.
  const xs = [0, 10, 20, 100, 100, 100, 100];
  const ys = [0, 1, 2, 3, 3, 3, 3];
  assert.strictEqual(collapseDegenerateHalf(xs, ys), 2);
  assert.deepStrictEqual(xs, [0, 10, 20, 100]);
  assert.deepStrictEqual(ys, [0, 1, 2, 3]);
}
{
  // THE CLIP-BOUNDS FIXTURES ABOVE ARE SYMMETRIC, which hides two confusions: a circle that only ever
  // extends to the RIGHT of the seed box cannot show `cx - r` being read as `cx + r`, and a box whose
  // `x2` and `y2` are interchangeable cannot show the two being swapped. So: a circle down and to the
  // LEFT, and a box far wider than it is tall, with all four results distinct and all four outside the
  // seed on exactly one side each.
  const bounds = clipShapeBounds({
    _c: 5,
    _cl: [{ cx: -20, cy: -30, r: 5 }, { x1: -1, y1: -2, x2: 50, y2: 7 }],
  });
  assert.deepStrictEqual(bounds, { x1: -25, y1: -35, x2: 50, y2: 7 });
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
{
  // EVERY `arcEndpointsInsideShape` FIXTURE ABOVE is an arc centred on the origin, endpoints at angles
  // 0 and PI, a node at the origin and a shape at `cx: 0, cy: 0`. That one fixture makes five separate
  // things unobservable at once: both endpoints sit on the x axis so the y term of each distance is
  // zero; `cos` and `sin` are interchangeable at those angles as far as containment goes; `nodeX` and
  // `nodeY` are both 0 so reading one for the other is free; and `cy: 0` has no sign.
  // So: an arc circle away from the origin, endpoints at angles that are neither axis-aligned nor a
  // half turn apart, a node away from the origin with `x !== y`, and a shape offset in BOTH axes by
  // DIFFERENT amounts. The shape is positioned from endpoints the test computes for itself, so a module
  // that swaps cos for sin, or reads the node's y where it wants its x, puts its endpoints somewhere
  // else and the containment answer flips.
  const cx = 30; const cy = -40; const r = 50;
  const startAngle = 0.6; const endAngle = 2.1;
  const nodeX = 200; const nodeY = 90;
  const start = { x: cx + r * Math.cos(startAngle), y: cy + r * Math.sin(startAngle) };
  const end = { x: cx + r * Math.cos(endAngle), y: cy + r * Math.sin(endAngle) };
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const half = distance(start, end) / 2;
  assert.strictEqual(
    arcEndpointsInsideShape(cx, cy, r, startAngle, endAngle, nodeX, nodeY,
      { cx: mid.x - nodeX, cy: mid.y - nodeY, r: half + 1 }),
    true, 'a shape centred between the two endpoints, and just big enough, holds both',
  );
  // THE Y TERM OF EACH DISTANCE, one end at a time. The two distances are separate expressions and the
  // result is their conjunction, so a fixture that puts BOTH ends out of reach proves nothing: the
  // other, unmutated distance still rejects the pair and the answer is false either way. What is needed
  // is a shape that legitimately contains ONE endpoint while the other is outside IN Y ALONE. Angles
  // `+t` and `-t` share their x exactly, so a shape sitting on one endpoint is zero x-distance from the
  // other and the whole rejection rests on the y term.
  const above = { x: cx + r * Math.cos(1), y: cy + r * Math.sin(1) };
  const below = { x: cx + r * Math.cos(-1), y: cy + r * Math.sin(-1) };
  assert.strictEqual(above.x, below.x, 'the two endpoints share an x, so only y can separate them');
  assert.strictEqual(
    arcEndpointsInsideShape(cx, cy, r, 1, -1, nodeX, nodeY,
      { cx: below.x - nodeX, cy: below.y - nodeY, r: 5 }),
    false, 'the shape holds the END; the START is out in y only, so the start distance needs its y term',
  );
  assert.strictEqual(
    arcEndpointsInsideShape(cx, cy, r, 1, -1, nodeX, nodeY,
      { cx: above.x - nodeX, cy: above.y - nodeY, r: 5 }),
    false, 'and the mirror, for the end distance',
  );
  // Both endpoints out of reach in y, which is the case the pair above subsumes but is worth stating:
  // the same shape as the first assertion, moved 1000px in y.
  assert.strictEqual(
    arcEndpointsInsideShape(cx, cy, r, startAngle, endAngle, nodeX, nodeY,
      { cx: mid.x - nodeX, cy: mid.y + 1000 - nodeY, r: half + 1 }),
    false, 'moved 1000px in y, so neither end is held',
  );
  // THE `<=` IS INCLUSIVE, AND THE BOUNDARY IS EXACTLY `r + 4`. An endpoint sitting precisely on the
  // grown outline counts as inside -- which is the whole point of the tolerance, since an endpoint on
  // the outline is the normal RESULT of clipping. Radius 14 against a shape of 10 is the boundary
  // itself, and 14.001 is the control that shows the fixture really is on it.
  assert.strictEqual(arcEndpointsInsideShape(0, 0, 14, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), true,
    'exactly r + tolerance, and the comparison is inclusive');
  assert.strictEqual(arcEndpointsInsideShape(0, 0, 14.001, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 10 }), false,
    'a thousandth further out and it is not');
  // THE ZERO-RADIUS CIRCLE, with the arc close enough that the CIRCLE branch would have said yes. The
  // case above uses radius 5 against `r: 0`, which the circle branch would also reject on distance, so
  // it cannot tell truthiness from presence. Radius 1 is inside `0 + 4`, so it can.
  assert.strictEqual(arcEndpointsInsideShape(0, 0, 1, 0, Math.PI, 0, 0, { cx: 0, cy: 0, r: 0 }), false,
    'still the box branch, and still NaN, even when the circle branch would have contained it');
}
{
  // THE BOX BRANCH, one binding bound at a time. The fixtures above use a box symmetric about the
  // origin with the node at the origin, so `x1` and `y1` are interchangeable, the node offset can be
  // dropped from any one edge without effect, and `endInside` is always true and so never consulted.
  // Here the node is at (100, -50) -- neither coordinate zero, and the two different -- and each case
  // below fails on exactly ONE of the six comparisons.
  const at = (radius, a0, a1, box) => arcEndpointsInsideShape(0, 0, radius, a0, a1, 100, -50, box);
  const tall = { x1: -150, y1: 45, x2: -100, y2: 65 };
  // Control: a box that does contain both endpoints, so the cases below are failing on their one bound
  // rather than on the fixture being wrong.
  assert.strictEqual(at(10, 0, Math.PI / 2, { x1: -104, y1: 45, x2: -85, y2: 65 }), true,
    'both endpoints inside, node offset and all');
  // THE START'S LEFT BOUND. The start is at x = -10 and the box's left edge at x = -5, so the start is
  // outside; the end at +10 is inside. Dropping `left <= startX` alone would let it through.
  assert.strictEqual(at(10, Math.PI, 0, { x1: -99, y1: 45, x2: -80, y2: 65 }), false,
    'the start is left of the box, and only the left bound says so');
  // THE BOTTOM EDGE'S NODE OFFSET. The box's bottom is at y = 19 once the node's -50 is applied, and the
  // start is at y = 40; without the offset the bottom would be at 69 and the start would be inside.
  assert.strictEqual(at(40, Math.PI / 2, Math.PI, tall), false,
    'the start is below the box, which is only true once the node offset is applied');
  // THE TOP EDGE READS `y1`, NOT `x1`. Same box, whose `x1` is -150 and `y1` is 45: with the node's -50
  // the top edge is at y = -9, and reading `x1` instead would put it at -204. So the start is placed at
  // y = -30 -- above the real top, below the mistaken one -- with everything else inside. The
  // below-the-bottom case above cannot show this, because there the bottom edge rejects first.
  assert.ok(tall.x1 !== tall.y1 && tall.x2 !== tall.y2, 'the box is asymmetric, so the confusion shows');
  assert.strictEqual(at(40, Math.PI + Math.asin(0.75), Math.PI, tall), false,
    'the start is above the box top at y = -30, which only `y1` puts it above');
  // `endInside` IS ACTUALLY CONSULTED, and it tests y as well as x. Here the START is inside and the END
  // fails on y alone -- so a result that ignores `endInside`, or computes it from x only, says true.
  assert.strictEqual(at(40, Math.PI, Math.PI / 2, tall), false,
    'the end is above the box in y only, and that alone must reject the pair');
  // AND `endInside`'s X RANGE IS A CONJUNCTION. The end is at x = -40, left of the box's left edge at 0;
  // `left <= endX || endX <= right` would be satisfied by the upper bound alone.
  assert.strictEqual(at(40, 0, Math.PI, { x1: -96, y1: 45, x2: -60, y2: 65 }), false,
    'the end is left of the box, so both x bounds have to hold');
}
{
  // `arcEndpointsVisible` PLACES ITS BOUNDING CIRCLE AT THE NODE'S CENTRE, `cx: 0, cy: 0`. The fixture
  // above uses `_c: 10` against an arc of radius 5, which stays inside even if the shape is shifted --
  // so the shift is invisible there. `_c: 5` is tight enough to notice: the endpoints are 5 from the
  // node centre and 11.18 from a centre shifted 10 in y, and the tolerance is 4.
  assert.strictEqual(arcEndpointsVisible(0, 0, 5, 0, Math.PI, { x: 0, y: 0, _c: 5 }), false,
    'the bounding circle is centred on the node, so a 5px arc inside a 5px radius is swallowed');
  // AND THE CLIP LIST IS SCANNED FROM INDEX 0. The `swallowing` fixture above has its swallowing shape
  // at index 1, so a loop that skipped the first entry would still find it. Here it is first.
  assert.strictEqual(arcEndpointsVisible(0, 0, 50, 0, Math.PI, {
    x: 0, y: 0, _c: 0, _cl: [{ cx: 0, cy: 0, r: 60 }, { cx: 999, cy: 0, r: 1 }],
  }), false, 'the shape that swallows the arc is the FIRST one, so index 0 must be tested');
}
{
  // THE SEGMENT'S FAR END IS INCLUSIVE. A crossing landing exactly on the segment's endpoint counts,
  // and the fixtures above never put one there. Radius 10 through the centre crosses at x = +/-10, so a
  // segment ending exactly at +10 keeps both crossings and one ending a thousandth short keeps one.
  assert.strictEqual(circleHorizontalSegmentAngles(0, 0, 10, 0, -20, 10).length, 2,
    'the right-hand crossing is exactly at the segment end, and that counts');
  assert.strictEqual(circleHorizontalSegmentAngles(0, 0, 10, 0, -20, 9.999).length, 1,
    'and a thousandth short of it does not, so the fixture is on the boundary');
  // THE VERTICAL FAMILY READS `lineX - centreX`, IN THAT ORDER. Every vertical fixture above uses
  // `lineX === centreX === 0`, where the subtraction has no direction at all. With the line at x = 6 the
  // crossings must be AT x = 6, not at x = -6.
  const offAxis = circleVerticalSegmentAngles(0, 0, 10, 6, -20, 20);
  assert.strictEqual(offAxis.length, 2);
  for (const angle of offAxis) {
    assert.ok(Math.abs(10 * Math.cos(angle) - 6) < 1e-9, `on the line at x = 6 (${10 * Math.cos(angle)})`);
  }
  // A VERTICAL TANGENT still reports its crossing, exactly as the horizontal one does. `Math.abs(dx)`
  // equals the radius here, and the guard is a strict `>`; the horizontal family has this case pinned
  // above and the vertical family did not.
  const tangent = circleVerticalSegmentAngles(0, 0, 10, 10, -20, 20);
  assert.ok(tangent.length >= 1, 'a vertical tangent is not rejected');
  for (const angle of tangent) {
    assert.ok(Math.abs(10 * Math.cos(angle) - 10) < 1e-9, 'at the right-hand extreme of the circle');
  }
}
{
  // `circleBoxAngles` CONCATENATES BOTTOM, TOP, RIGHT, LEFT -- an order that differs from the order the
  // four edges are computed in and is preserved deliberately. The fixture above uses a box whose two
  // vertical edges miss the circle entirely, so four of the eight slots are empty and neither the order
  // nor the identity of the vertical edges is observable. This box crosses on all four edges, twice
  // each, and the node offset is non-zero in both axes.
  const box = { x1: -6, y1: -9, x2: 6, y2: 9 };
  const angles = circleBoxAngles(100, 50, 10, box, 100, 50);
  assert.strictEqual(angles.length, 8, 'two crossings on each of the four edges');
  const points = angles.map(angle => ({ x: 10 * Math.cos(angle), y: 10 * Math.sin(angle) }));
  for (const point of points) {
    assert.ok(Math.abs(Math.hypot(point.x, point.y) - 10) < 1e-9, 'every angle is on the circle');
  }
  // Slots 0-1 are the BOTTOM edge, `y2` -- the box's larger y, at +9. Reading `y1` there would give the
  // top edge's crossings instead, at -9, with the list still eight long.
  assert.ok(points[0].y > 8 && points[1].y > 8, `bottom edge first, at y2 (${points[0].y})`);
  assert.ok(points[2].y < -8 && points[3].y < -8, `then the top edge, at y1 (${points[2].y})`);
  // Slots 4-5 are the RIGHT edge (`x2`, at +6) and 6-7 the LEFT (`x1`, at -6). This is the assertion the
  // documented concat order rests on, and it is also the one that catches the left edge being computed
  // from `x2` -- which would leave the length at eight and every point still on the circle.
  assert.ok(points[4].x > 5.9 && points[5].x > 5.9, `right edge third, at x2 (${points[4].x})`);
  assert.ok(points[6].x < -5.9 && points[7].x < -5.9, `left edge last, at x1 (${points[6].x})`);
}
{
  // INTERNALLY TANGENT CIRCLES ARE NOT REJECTED EITHER. The containment guard is a strict `<`, so a
  // small circle touching the inside of a large one is exactly at the bound and comes through -- with a
  // zero half-chord and the same angle twice, the same way external tangency does. The externally
  // tangent case is pinned above; this is the other end of the same guard, and only it can tell `<`
  // from `<=`.
  const inner = circleCircleAngles(0, 0, 10, 5, 0, 5);
  assert.strictEqual(inner.length, 2, 'internal tangency survives the guard');
  assert.strictEqual(inner[0], inner[1], 'the same angle twice');
  assert.ok(Math.abs(10 * Math.cos(inner[0]) - 10) < 1e-9, 'at the point of tangency');
  // And a hair inside it IS rejected, so the fixture above really is on the bound.
  assert.deepStrictEqual(circleCircleAngles(0, 0, 10, 4.999, 0, 5), [], 'a thousandth inside is contained');
}
{
  // THE HALF-TURN WINDOW APPLIES TO THE PULL-BACK DIRECTION TOO. It is pinned above for `takeMax` only,
  // and the two directions are separate branches with separate comparisons -- so `takeMax` passing says
  // nothing about `takeMin`. A candidate 3.8 below the value being refined is on the returning limb and
  // must be discarded even though it is inside the sweep.
  assert.strictEqual(foldTrimAngle(3.9, [0.1], 0, 4, false), 3.9, '3.8 below, so rejected');
  assert.strictEqual(foldTrimAngle(3.9, [0.9], 0, 4, false), 0.9, '3.0 below, so accepted');
}
{
  // `trimArcAngleToNode`'s CLIP-LIST BRANCH, with fixtures that can discriminate. The one above uses a
  // clip circle at `cx: 0, cy: 0` -- so the two offsets are interchangeable -- a node at `_sx: 0`, and a
  // single-element list whose result is dominated by the bounding-radius fold, so the accumulation and
  // the loop's start index are both invisible.
  const arcPoint = angle => ({ x: 100 * Math.cos(angle), y: 100 * Math.sin(angle) });
  // A CLIP CIRCLE OFFSET IN BOTH AXES BY DIFFERENT AMOUNTS. Node at (0, 100), shape local (60, -20), so
  // the shape sits at (60, 80); swapping the two offsets puts it at (-20, 160), which is out of reach of
  // the arc circle entirely and leaves the bound untrimmed.
  const skew = trimArcAngleToNode(0, 0, 100, 0, 3, {
    _sx: 0, _sy: 100, _c: 0, _cl: [{ cx: 60, cy: -20, r: 30 }],
  }, true);
  assert.ok(skew > 0 && skew < 3, `trimmed inward (${skew})`);
  assert.ok(Math.abs(distance(arcPoint(skew), { x: 60, y: 80 }) - 30) < 1e-6,
    'and the trim lands on the shape at (60, 80), which is `_s` plus `cx`/`cy` in that pairing');
  // A CLIP BOX, likewise. The box is wider than it is tall and the node's `_sx` and `_sy` differ, so
  // passing the node's coordinates to `circleBoxAngles` the other way round moves the box from
  // x in [-40, 40] / y in [75, 125] to x in [60, 140] / y in [-25, 25] -- still two crossings, at
  // completely different angles.
  const boxed = trimArcAngleToNode(0, 0, 100, 0, 3, {
    _sx: 0, _sy: 100, _c: 0, _cl: [{ x1: -40, y1: -25, x2: 40, y2: 25 }],
  }, true);
  const boxedPoint = arcPoint(boxed);
  assert.ok(Math.abs(Math.abs(boxedPoint.x) - 40) < 1e-6,
    `the trim is on the box's own vertical edge at x = -40 (${boxedPoint.x})`);
  assert.ok(boxedPoint.y > 75 && boxedPoint.y < 125, `and within the box's y span (${boxedPoint.y})`);
  // THE FOLDS ACCUMULATE: the clip-list fold starts from the answer the bounding-radius fold produced,
  // not from the original bound. Here `_c` is 60 and the clip shape 30, so the bounding radius trims
  // FURTHER; a clip fold that restarted from `startAngle` would come back with the 30px crossing and
  // undo it. Checked as the distance from the node centre, which names which shape won.
  const accumulated = trimArcAngleToNode(0, 0, 100, 0, 3, {
    _sx: 0, _sy: 100, _c: 60, _cl: [{ cx: 0, cy: 0, r: 30 }],
  }, true);
  assert.ok(Math.abs(distance(arcPoint(accumulated), { x: 0, y: 100 }) - 60) < 1e-6,
    'the deeper trim from `_c` survives the clip-list fold');
  // AND THE CLIP LIST IS SCANNED FROM INDEX 0. The mirror of the case above, with the roles exchanged:
  // the 60px shape is now the FIRST clip entry and `_c` is the shallower 30, so the answer can only be
  // right if entry 0 was folded in.
  const fromZero = trimArcAngleToNode(0, 0, 100, 0, 3, {
    _sx: 0, _sy: 100, _c: 30, _cl: [{ cx: 0, cy: 0, r: 60 }],
  }, true);
  assert.ok(Math.abs(distance(arcPoint(fromZero), { x: 0, y: 100 }) - 60) < 1e-6,
    'the first clip entry is the one that trims, so the loop must start at 0');
  assert.ok(Math.abs(accumulated - fromZero) < 1e-12,
    'and the two arrangements agree, which is what "folded into one running answer" means');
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

// --------------------------------------------------------------------------------------------------
// bezierLinkGeometry.js -- the same functions on fixtures that can DISCRIMINATE
//
// Everything above this line uses a horizontal curve, a node centred on the curve's own start, no
// clip-shape list, no inset and either `minProjection` of 0 or a direction of exactly (1, 0). Every
// one of those makes something invisible:
//   - `localY` is 0, so the dot product `localX*deltaX + localY*deltaY` cannot see the `y` term and
//     the NEGATED sine that `endpointClipFractionShrunk` is handed reads the same either way;
//   - `deltaY` is 0, so `sin` and `cos` are interchangeable;
//   - `node.y` is 0, so `ys[0] - node.y` and `ys[0] + node.y` agree;
//   - `dirX`/`dirY` of (1, 0) makes the two projection dot products insensitive to swapping the
//     components, and `minProjection` of 0 switches the whole floor off;
//   - `shrink` of 0 removes the inset from both the bounding radius and every circle;
//   - an absent `_cl` sends `isOutsideNode` down the radius-only branch every time, so the detailed
//     shape re-test is never executed at all.
// The fixtures below are diagonal, off-axis, inset, and carry real clip shapes.
// --------------------------------------------------------------------------------------------------

/**
 * A 3-4-5 segment aimed at a node whose centre is NOT on it, with a direction for the projection
 * floor that is neither the segment's own direction nor an axis.
 *
 * Segment: from local (-30, -40) by (48, 64), so length 80, sin 0.8, cos 0.6. The far crossing of the
 * circle of radius 25 about the node centre is at f = 0.9375, landing on (15, 20) -- 25 from the
 * centre. Every number here is exact in binary, so the assertions are equalities up to 1e-12.
 */
const skewClip = (boundingRadius, minProjection, shrink) => clipFractionWithProjectionLimit(
  boundingRadius, [], minProjection, 0.28, 0.96,
  -30, -40, 48, 64, 80, 0.8, 0.6, { x: 0, y: 0 }, shrink,
);
const skewPointAt = fraction => ({ x: -30 + fraction * 48, y: -40 + fraction * 64 });

{
  // THE SPECIFICATION OF THE NODE TERM, stated geometrically: the returned fraction names the point
  // at which the segment leaves the circle of radius `boundingRadius - shrink` about the node centre.
  // Asserted as a DISTANCE so it does not restate the quadratic, and on a segment that misses the
  // centre so the dot product has both terms live.
  const plain = skewClip(25, 0, 0);
  assert.ok(Math.abs(plain - 0.9375) < 1e-12, `the far crossing (${plain})`);
  const exit = skewPointAt(plain);
  assert.ok(Math.abs(Math.hypot(exit.x, exit.y) - 25) < 1e-9, `exactly on the outline (${exit.x}, ${exit.y})`);
  // The FAR crossing, not the near one: the near crossing of this same circle is at 0.3125, and taking
  // it would start the link on the wrong side of the node.
  assert.ok(plain > 0.5, 'the far root, so the link escapes rather than entering');
  // THE SINE IS PASSED NEGATED. `endpointClipFractionShrunk` rotates by the *negated* segment angle,
  // so the sign of the `y` half of the dot product is carried by that negation. With the sign wrong
  // the discriminant here goes negative and the whole crossing disappears -- which only shows up
  // because the node centre is off the segment's line.
  assert.ok(Math.abs(skewPointAt(plain).y - 20) < 1e-9, 'and the y component is genuinely non-zero');

  // `shrink` INSETS THE BOUNDING RADIUS, which is how tight mode pulls a link inside the outline. Same
  // segment, same node, 5px of inset: the crossing moves to the circle of radius 20.
  const inset = skewClip(25, 0, 5);
  assert.ok(Math.abs(inset - 0.875) < 1e-12, `the inset crossing (${inset})`);
  const insetExit = skewPointAt(inset);
  assert.ok(Math.abs(Math.hypot(insetExit.x, insetExit.y) - 20) < 1e-9, 'on the inset outline, 20 out');
  assert.ok(inset < plain, 'an inset node is left sooner');

  // THE PROJECTION FLOOR IS A FLOOR ON PROJECTED DISTANCE, not on the fraction. Its whole content is
  // that the returned point projects to exactly `minProjection` along `(dirX, dirY)`. Asserted that
  // way rather than as a number, so it pins which vector each dot product uses and in which order --
  // and the direction here is deliberately not an axis and not the segment's own direction, so
  // swapping `dirX` for `dirY` in either dot product moves the answer.
  const floored = skewClip(25, 25, 0);
  assert.ok(floored > plain, `the floor overrides the node geometry (${floored})`);
  const flooredExit = skewPointAt(floored);
  const projected = flooredExit.x * 0.28 + flooredExit.y * 0.96;
  assert.ok(Math.abs(projected - 25) < 1e-9, `projects to exactly minProjection (${projected})`);
  // Still a floor: a request the node already satisfies changes nothing, and its own answer no longer
  // projects to `minProjection`.
  assert.ok(Math.abs(skewClip(25, 5, 0) - plain) < 1e-12, 'the larger of the two');

  // THE `> 1` GUARD IS STRICT, and the boundary is reachable: a radius of 30 puts the crossing at
  // exactly f = 1. Strict means the projection floor still gets a say, so a floor beyond the segment
  // comes back. `>= 1` would return the bare 1 and silently drop a projection request that the
  // caller made precisely because the node was in the way.
  assert.strictEqual(skewClip(30, 0, 0), 1, 'the crossing is exactly at the segment end');
  const atBoundary = skewClip(30, 40, 0);
  assert.ok(atBoundary > 1.15, `the floor is still applied at fraction exactly 1 (${atBoundary})`);
}
{
  // `findBezierEndpoint` ON A DIAGONAL CURVE THROUGH A NODE NOT AT THE ORIGIN. The 3-4-5 direction
  // makes `sin` and `cos` distinguishable, and the node centre at (10, 40) makes `ys[0] - node.y`
  // distinguishable from `ys[0] + node.y`. The exit is still just "25 out along the curve".
  const node = { x: 10, y: 40, _c: 25 };
  const xs = [10, 30, 50, 70];
  const ys = [40, 40 + 80 / 3, 40 + 160 / 3, 120];
  const lengths = [0];
  const endpoint = findBezierEndpoint(xs, ys, node, 3, FINE_QUADRATURE, 0, 0, 0, 0, 0, [], lengths);
  assert.ok(endpoint, 'an exit was found on the diagonal');
  assert.ok(Math.abs(Math.hypot(endpoint.x - node.x, endpoint.y - node.y) - 25) < 1e-6,
    `on the node outline (${endpoint.x}, ${endpoint.y})`);
  // BOTH COORDINATES ARE PINNED SEPARATELY, because on a 3-4-5 diagonal they are different numbers --
  // which a horizontal curve cannot show. 25 along a (0.6, 0.8) direction is (15, 20) from the centre.
  assert.ok(Math.abs(endpoint.x - 25) < 1e-6, `x (${endpoint.x})`);
  assert.ok(Math.abs(endpoint.y - 60) < 1e-6, `y (${endpoint.y})`);
  assert.ok(Math.abs(endpoint.t - 0.25) < 1e-9, `a quarter of the 100px curve (${endpoint.t})`);
  // The sweep stopped at the exit rather than running the whole curve.
  assert.ok(lengths.length < FINE_SAMPLE_COUNT, 'stopped early');
}
{
  // THE ARROW CIRCLE'S RADIUS IS `max(arrowRadius - nodeRadius, 2/3 * arrowRadius)`, and the
  // observable is exact: the returned endpoint sits on that circle about the tip, so the GAP the
  // arrowhead gets to occupy IS the radius. Three pairs, chosen so the two branches of the `max` each
  // win at least once -- with only one pair the two terms are interchangeable and so is the constant.
  const gapFor = (arrowRadius, nodeRadius) => {
    const xs = [0, 100 / 3, 200 / 3, 100];
    const ys = [0, 0, 0, 0];
    const slots = [];
    const endpoint = findBezierEndpoint(
      xs, ys, { x: 0, y: 0, _c: 20 }, nodeRadius, FINE_QUADRATURE, arrowRadius,
      0, 0, 0, 0, slots, [0],
    );
    assert.ok(slots[0], 'a tip was resolved');
    assert.ok(Math.abs(slots[0].x - 20) < 1e-6, 'and it is on the node outline');
    return Math.hypot(endpoint.x - slots[0].x, endpoint.y - slots[0].y);
  };
  // First branch wins: 10 - 3 = 7 beats 20/3.
  assert.ok(Math.abs(gapFor(10, 3) - 7) < 1e-6, `${gapFor(10, 3)} should be 7`);
  // Second branch wins: 10 - 8 = 2 loses to 20/3, so the floor is what keeps a head from vanishing
  // inside a thick link.
  assert.ok(Math.abs(gapFor(10, 8) - 20 / 3) < 1e-6, `${gapFor(10, 8)} should be 20/3`);
  // And a third pair, so the fraction 2/3 is pinned rather than just "some fraction".
  assert.ok(Math.abs(gapFor(30, 25) - 20) < 1e-6, `${gapFor(30, 25)} should be 20`);
  assert.ok(gapFor(10, 3) > gapFor(10, 8), 'a fatter link leaves the head less room');
}
{
  // ONCE THE ARROW IS RESOLVED THE SWEEP STOPS. `arrowCircle` is cleared, which is the only thing
  // still holding the loop open after the node exit was found -- so the length table is short. Leaving
  // it set would walk all fifty samples, and the table's length is the only place that shows.
  const xs = [0, 100 / 3, 200 / 3, 100];
  const ys = [0, 0, 0, 0];
  const lengths = [0];
  findBezierEndpoint(xs, ys, { x: 0, y: 0, _c: 20 }, 3, FINE_QUADRATURE, 10, 0, 0, 0, 0, [], lengths);
  assert.ok(lengths.length < FINE_SAMPLE_COUNT,
    `the sweep stopped at the arrow, not at the end of the curve (${lengths.length})`);
  assert.strictEqual(lengths.length, 15, 'exactly as far as the arrow circle reached');
}
{
  // A REAL CLIP-SHAPE LIST, which is the branch `isOutsideNode` exists for. The node is two lobes: the
  // bounding circle of 25 and a second circle of 15 at x = 50, so the node's actual reach along the
  // link is 65 -- well past the 25 the bounding radius alone would give.
  //
  // Two separate things are being checked at once, and both need the list:
  //  - the CLIP FRACTION is a max over the shapes, so the exit is at 65 rather than 25;
  //  - the RE-TEST after a candidate exit consults the union BOUNDS rather than the radius, which is
  //    what keeps the sweep going through the gap between the lobes. With the radius-only branch
  //    taken instead, the first candidate at 25 is accepted and the link starts inside the far lobe.
  const xs = [0, 100 / 3, 200 / 3, 100];
  const ys = [0, 0, 0, 0];
  const lengths = [0];
  const node = { x: 0, y: 0, _c: 25, _cl: [{ cx: 0, cy: 0, r: 25 }, { cx: 50, cy: 0, r: 15 }] };
  const endpoint = findBezierEndpoint(xs, ys, node, 3, FINE_QUADRATURE, 0, 0, 0, 0, 0, [], lengths);
  assert.ok(endpoint, 'an exit was found past both lobes');
  assert.ok(Math.abs(endpoint.x - 65) < 1e-6, `on the far lobe's outline (${endpoint.x})`);
  assert.ok(Math.abs(endpoint.t - 0.65) < 1e-6, `and its parameter follows (${endpoint.t})`);
  // The sweep ran a long way -- past the halfway sample -- which is the observable difference between
  // consulting the bounds and consulting the radius.
  assert.ok(lengths.length > 30, `the sweep continued through the gap (${lengths.length})`);
  // A PROJECTION FLOOR APPLIES TO THE RE-TEST TOO, not only to the clip. Asking for 90 of projection
  // pushes the exit past both lobes to exactly 90, and the re-test is handed the same floor -- so a
  // re-test that saw 0 instead would report "outside" one sample too early.
  const projected = findBezierEndpoint(
    [0, 100 / 3, 200 / 3, 100], [0, 0, 0, 0], node, 3, FINE_QUADRATURE, 0, 90, 1, 0, 0, [], [0],
  );
  assert.ok(projected, 'still found');
  assert.ok(Math.abs(projected.x - 90) < 1e-6, `pushed out to the projection floor (${projected.x})`);
  // AN EMPTY LIST IS NOT A LIST. `_cl.length > 0` is what sends an empty array down the radius branch.
  // Checked on a DIAGONAL curve, which is the only way it shows: with an empty list `clipShapeBounds`
  // returns the radius's circumscribing SQUARE, and on a diagonal the circle's exit is strictly inside
  // that square -- so the detailed branch would report "still inside" and keep sweeping past an exit it
  // had already found. On a horizontal curve the exit lands exactly on the square's edge and the two
  // branches agree, which is why this needs the diagonal fixture.
  const bareLengths = [0];
  const bare = findBezierEndpoint(
    [10, 30, 50, 70], [40, 40 + 80 / 3, 40 + 160 / 3, 120], { x: 10, y: 40, _c: 25, _cl: [] },
    3, FINE_QUADRATURE, 0, 0, 0, 0, 0, [], bareLengths,
  );
  assert.ok(Math.abs(Math.hypot(bare.x - 10, bare.y - 40) - 25) < 1e-6, 'the radius alone decides');
  assert.ok(Math.abs(bare.t - 0.25) < 1e-6, `and it stops there (${bare.t})`);
  assert.strictEqual(bareLengths.length, 14, 'the sweep stopped at the circle, not at the square');
}
{
  // A NODE WHOSE CLIP SHAPE REACHES FURTHER THAN IT CLIPS. The lobe is a radius-40 circle offset 30 in
  // y, so along a horizontal link through y = 0 it only reaches sqrt(40^2 - 30^2) = 26.46 -- but its
  // BOUNDING BOX reaches x = 40. That splits the two questions the sweep asks:
  //   - "where does the link leave the shapes?" answers 26.46, and that is the endpoint;
  //   - "is the link outside the node yet?" consults the union BOUNDS, which still say no.
  // So the exit is recorded and the sweep KEEPS RUNNING to the end of the curve. That is not a defect
  // to be tidied: the recorded endpoint is the right one, and it is not overwritten, because the
  // negative fractions the later samples produce are blocked by the `!endpoint` guard.
  //
  // This is the fixture the whole `isOutsideNode` re-test needs. In the two-lobe case above, and in
  // every horizontal-symmetric fixture, the first in-range fraction is already the final answer, so a
  // re-test hard-wired to `false` would give the same endpoint.
  const offsetLobe = (arrowRadius, slots) => {
    const lengths = [0];
    const endpoint = findBezierEndpoint(
      [0, 100 / 3, 200 / 3, 100], [0, 0, 0, 0],
      { x: 0, y: 0, _c: 10, _cl: [{ cx: 0, cy: 30, r: 40 }] },
      3, FINE_QUADRATURE, arrowRadius, 0, 0, 0, 0, slots, lengths,
    );
    return { endpoint, lengths };
  };
  const reach = Math.sqrt(40 * 40 - 30 * 30);
  const plain = offsetLobe(0, []);
  assert.ok(Math.abs(plain.endpoint.x - reach) < 1e-9,
    `the exit is where the link leaves the LOBE (${plain.endpoint.x}, expected ${reach})`);
  assert.strictEqual(plain.lengths.length, FINE_SAMPLE_COUNT + 1,
    'and the sweep ran the whole curve, because the bounds never said "outside"');
  // THE `!endpoint` GUARD IS WHAT PROTECTS THAT ANSWER. Past 26.46 the clip fraction goes negative,
  // and without the guard it would be clamped to 0 -- which is in range, so every remaining sample
  // would overwrite the endpoint with its own start and the link would begin near the bounds edge
  // instead of on the lobe. The guard is only reachable on a fixture where the sweep outlives the exit.
  assert.ok(plain.endpoint.x < 30, 'not dragged forward to the bounding box');
  // THE SAME GUARD PROTECTS THE ARROW CIRCLE, which is a separate slot with a separate flag: with an
  // arrowhead there is no `endpoint` yet at the moment the circle is built, so `!arrowCircle` is the
  // term doing the work. The tip stays on the lobe and the line still starts one arrow radius past it.
  const slots = [];
  const withArrow = offsetLobe(10, slots);
  assert.ok(Math.abs(slots[0].x - reach) < 1e-9, `the tip is on the lobe (${slots[0].x})`);
  assert.ok(Math.abs(withArrow.endpoint.x - (reach + 7)) < 1e-9,
    `and the line starts max(10 - 3, 20/3) = 7 further on (${withArrow.endpoint.x})`);
  assert.strictEqual(withArrow.lengths.length, FINE_SAMPLE_COUNT + 1, 'again the whole curve');
}
{
  // THE RE-TEST'S `> 1` IS STRICT, AND THE BOUNDARY IS REACHABLE. This node's lobe reaches 38.16 along
  // the link while its bounding box reaches exactly 40, and the sample grid is 2px -- so at the sample
  // starting at 38 the bounds ray exits at exactly fraction 1. Strict means "exactly at the edge counts
  // as outside", so the sweep stops there; `>= 1` would call it still inside and run the remaining
  // thirty samples for nothing. Same endpoint either way, so the table length is the only observable --
  // and it is a real one, since `measureBezierMidpoint` sizes its own work from it.
  const lengths = [0];
  const endpoint = findBezierEndpoint(
    [0, 100 / 3, 200 / 3, 100], [0, 0, 0, 0],
    { x: 0, y: 0, _c: 10, _cl: [{ cx: 0, cy: 12, r: 40 }] },
    3, FINE_QUADRATURE, 0, 0, 0, 0, 0, [], lengths,
  );
  assert.ok(Math.abs(endpoint.x - Math.sqrt(40 * 40 - 12 * 12)) < 1e-9,
    `on the lobe (${endpoint.x})`);
  assert.strictEqual(lengths.length, 21, 'the sweep stopped at the sample that reached the bounds edge');
}

// --------------------------------------------------------------------------------------------------
// `measureBezierMidpoint` and `trimBezierControlPoints` on a SEVEN-POINT curve
//
// Both were previously only exercised on a straight, horizontal, evenly parameterised SINGLE cubic
// with a symmetric trim. That fixture cannot see:
//   - the `end === 2` half of every branch, because `xs.length` is always 4;
//   - the `target > 1` / `source > 1` rebasing, because neither parameter ever exceeds 1;
//   - the join fraction, because a single cubic has no join and the answer is the constant 0;
//   - the collapse of a degenerate half, because that only happens on a split curve;
//   - any of the length-table stitching, because on a straight curve every sample is the same length
//     and arc length is proportional to the parameter, so the arithmetic that converts between them
//     is the identity and its terms are interchangeable.
// The fixture below is a bowed, diagonal, offset curve: seven control points, two cubics of different
// lengths, and no symmetry in x, in y, or between the halves.
// --------------------------------------------------------------------------------------------------

/** A point on a curve whose parameter runs 0..1 (four points) or 0..2 (seven). */
const curveAt = (xs, ys, t) => ({
  x: evaluateAcrossSplit(evaluateCubic, xs, t),
  y: evaluateAcrossSplit(evaluateCubic, ys, t),
});

/**
 * Arc length between two parameters, by dense sampling.
 *
 * Deliberately NOT the module's own quadrature: the module measures with 25 or 50 chords and this
 * measures with 8000, so the two agree to about 1e-4 relative without one being a restatement of the
 * other. Every tolerance below is set from that, and every mutant that survived the earlier round
 * moved the answer by whole percent.
 */
const curveArcLength = (xs, ys, from, to, steps = 8000) => {
  let total = 0;
  let previous = curveAt(xs, ys, from);
  for (let step = 1; step <= steps; step++) {
    const point = curveAt(xs, ys, from + ((to - from) * step) / steps);
    total += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
  }
  return total;
};

/** The bowed diagonal: (0,0) to (200,120) with an offset of 60, so seven points and a real join. */
const bowedCurve = () => {
  const built = buildBezierControlPoints(0, 0, 200, 120, undefined, 60);
  return { xs: [...built.xs], ys: [...built.ys] };
};

{
  // `measureBezierMidpoint`'s CONTRACT, stated as the two things it returns and nothing about how:
  //   - `midpoint` is the parameter that HALVES THE ARC LENGTH of the clipped span, and
  //   - `joinFraction` is where the join sits along that span, as a fraction of its length.
  // Both are checked against an independently measured arc length, over a table of clip parameters --
  // so the length-table stitching, the sample/parameter conversions and the interpolation are all
  // pinned by their effect rather than by their terms.
  //
  // The two length tables are produced exactly as `clipBezierToNodes` produces them: a source sweep,
  // then a target sweep over the REVERSED arrays, which leaves `xs`/`ys` target-first. The clip
  // parameters are then supplied independently, which is what makes the table drivable across cases
  // the node radii alone could not reach.
  const measured = (targetT, sourceT) => {
    const { xs, ys } = bowedCurve();
    const sourceLengths = [0];
    const targetLengths = [0];
    findBezierEndpoint(
      xs, ys, { x: 0, y: 0, _c: 20 }, 3, COARSE_QUADRATURE, 0, 0, 0, 0, 0, [], sourceLengths,
    );
    findBezierEndpoint(
      xs.reverse(), ys.reverse(), { x: 200, y: 120, _c: 45 }, 3, COARSE_QUADRATURE,
      0, 0, 0, 0, 0, [], targetLengths,
    );
    const result = measureBezierMidpoint(
      xs, ys, COARSE_QUADRATURE, targetLengths, sourceLengths, targetT, sourceT,
    );
    return { ...result, xs, ys, sourceLengths, targetLengths };
  };

  // THE TWO SWEEPS COVER DIFFERENT AMOUNTS OF THE CURVE, which is the whole reason the stitching
  // exists: the source sweep stopped after nine samples, the target sweep ran the lot. So the target
  // table has to be extended forwards and then completed from the source table, mirrored.
  const reference = measured(0.3, 0.5);
  assert.ok(reference.sourceLengths.length < 15,
    `the source sweep stopped early (${reference.sourceLengths.length})`);
  assert.strictEqual(reference.targetLengths.length, FINE_SAMPLE_COUNT + 1,
    'and the target table comes out complete, one entry per fine sample plus the zero');
  // It is monotone increasing end to end -- which is what the mirrored second half has to preserve,
  // since the bisection search below assumes it.
  for (let index = 1; index < reference.targetLengths.length; index++) {
    assert.ok(reference.targetLengths[index] > reference.targetLengths[index - 1],
      `the stitched table increases at ${index}`);
  }
  // And its last entry is the whole curve's length, so the mirror lands where the forward pass left
  // off rather than at some offset from it.
  const whole = curveArcLength(reference.xs, reference.ys, 0, 2);
  assert.ok(Math.abs(reference.targetLengths[FINE_SAMPLE_COUNT] - whole) / whole < 1e-3,
    `the table spans the curve (${reference.targetLengths[FINE_SAMPLE_COUNT]} vs ${whole})`);

  // THE MIDPOINT HALVES THE ARC LENGTH. Five clip pairs: one either side of the join, one straddling
  // it, one with the target clip PAST the join, one with the source clip past it, and a barely-clipped
  // pair whose answer is known independently (a curve clipped symmetrically halves at its own join,
  // because the two halves of a `splitCubic` at 0.5 are equal in length).
  for (const [targetT, sourceT] of [[0.3, 0.5], [0.6, 0.2], [1.2, 0.3], [0.3, 1.2], [0.05, 0.05]]) {
    const result = measured(targetT, sourceT);
    assert.ok(result.midpoint > targetT && result.midpoint < 2 - sourceT,
      `${targetT}/${sourceT}: inside the clipped span (${result.midpoint})`);
    const before = curveArcLength(result.xs, result.ys, targetT, result.midpoint);
    const after = curveArcLength(result.xs, result.ys, result.midpoint, 2 - sourceT);
    assert.ok(Math.abs(before - after) / (before + after) < 1e-3,
      `${targetT}/${sourceT}: halves by LENGTH (${before} vs ${after})`);
  }
  // The symmetric pair lands on the join, which is parameter 1 -- an answer that does not depend on
  // the length tables at all and so pins them against a known value rather than against themselves.
  assert.ok(Math.abs(measured(0.05, 0.05).midpoint - 1) < 1e-6, 'a symmetric clip halves at the join');
  // A clip only at one end pushes the midpoint the other way, so the midpoint is not simply the join.
  assert.ok(measured(0.6, 0.2).midpoint > 1, 'clipping the target end pushes the midpoint past the join');
  assert.ok(measured(0.2, 0.6).midpoint < 1, 'and clipping the source end pulls it back');

  // THE JOIN FRACTION IS A LENGTH FRACTION MEASURED FROM THE TARGET END, and it is reported only when
  // the clipped span actually STRADDLES the join -- otherwise it is 0, which the caller turns into the
  // 1 that a single-cubic link carries. Both cases, against the measured length.
  for (const [targetT, sourceT] of [[0.3, 0.5], [0.6, 0.2]]) {
    const result = measured(targetT, sourceT);
    const toJoin = curveArcLength(result.xs, result.ys, targetT, 1);
    const span = curveArcLength(result.xs, result.ys, targetT, 2 - sourceT);
    assert.ok(Math.abs(result.joinFraction - toJoin / span) < 1e-4,
      `${targetT}/${sourceT}: the join sits at ${toJoin / span}, reported ${result.joinFraction}`);
    assert.ok(result.joinFraction > 0 && result.joinFraction < 1, 'and it is a real interior fraction');
  }
  assert.strictEqual(measured(1.2, 0.3).joinFraction, 0, 'the target clip is past the join, so none');
  assert.strictEqual(measured(0.3, 1.2).joinFraction, 0, 'nor when the source clip is short of it');

  // THE TWO BOUNDS ON THAT TEST ARE ASYMMETRIC, and both edges are reachable. The target side is
  // INCLUSIVE: a clip landing in the same sample as the join still reports a fraction, which for a
  // clip exactly AT the join is 0 and for one just past it goes NEGATIVE -- transcribed as found,
  // and the caller's `1 - joinFraction` then reports a join just outside the drawn span.
  assert.strictEqual(measured(1.0, 0.3).joinFraction, 0, 'exactly at the join, so zero length to it');
  assert.ok(measured(1.02, 0.3).joinFraction < 0,
    `just past the join it goes negative (${measured(1.02, 0.3).joinFraction})`);
  // The source side is EXCLUSIVE: a source clip landing exactly on the join reports no join at all,
  // rather than a fraction of 1. A link trimmed back to its own join has nothing of its second half
  // left, so there is no join inside it.
  assert.strictEqual(measured(0.3, 1.0).joinFraction, 0, 'a source clip at the join reports none');
}
{
  // `trimBezierControlPoints` CUTS THE CURVE BETWEEN THE TWO CLIP PARAMETERS AND TURNS IT ROUND.
  // Its three observable outputs are checked against the UNTRIMMED curve, which is the only statement
  // of intent that does not restate the four rescalings:
  //   - control point 0 is the SOURCE clip, i.e. the original curve at `end - sourceT`;
  //   - the last control point is the TARGET clip, the original curve at `targetT`;
  //   - the returned midpoint names the SAME POINT on the trimmed curve as the supplied midpoint named
  //     on the original.
  // The third is the one that pins the whole midpoint chain -- the reflection through `end`, the two
  // rescalings by `1 - target` and `1 - source`, and the `> 1` rebasing.
  const trimmed = (targetT, sourceT, midpoint) => {
    const before = bowedCurve();
    const { xs, ys } = bowedCurve();
    const mapped = trimBezierControlPoints(xs, ys, targetT, sourceT, midpoint);
    return { xs, ys, mapped, before };
  };
  const near = (a, b, tolerance, what) => assert.ok(
    Math.hypot(a.x - b.x, a.y - b.y) < tolerance,
    `${what}: (${a.x}, ${a.y}) vs (${b.x}, ${b.y})`,
  );

  for (const [targetT, sourceT, midpoint] of [
    [0.3, 0.4, 1.0],   // both clips inside their own half: seven points survive
    [0.6, 0.2, 1.3],   // asymmetric, still seven points
    [1.3, 0.4, 1.5],   // the target clip is past the join, so the first cubic is dropped
    [0.3, 1.4, 0.5],   // the source clip is past it, so the other cubic goes
    [0.3, 0.4, 0.2],   // a midpoint BELOW the target clip, which rescales to above 1
    [0.3, 0.4, 1.7],   // and one above the source clip, which rescales below 0
    [1.0, 0.4, 1.5],   // the target clip EXACTLY on the join -- the `> 1` rebasing boundary
    [0.4, 1.0, 0.5],   // and the source clip exactly on it
  ]) {
    const result = trimmed(targetT, sourceT, midpoint);
    const end = 4 === result.xs.length ? 1 : 2;
    near(
      { x: result.xs[0], y: result.ys[0] },
      curveAt(result.before.xs, result.before.ys, 2 - sourceT),
      1e-9, `${targetT}/${sourceT}: point 0 is the source clip`,
    );
    near(
      { x: result.xs[result.xs.length - 1], y: result.ys[result.ys.length - 1] },
      curveAt(result.before.xs, result.before.ys, targetT),
      1e-9, `${targetT}/${sourceT}: the last point is the target clip`,
    );
    near(
      curveAt(result.xs, result.ys, result.mapped),
      curveAt(result.before.xs, result.before.ys, midpoint),
      1e-9, `${targetT}/${sourceT}: midpoint ${midpoint} maps to ${result.mapped}`,
    );
    // THE TRIMMED CURVE TRACES THE SAME PATH, not merely the same endpoints. Sampled across the
    // survivor and matched against a dense sampling of the original: a wrong `splitCubic` half or a
    // wrong write-back index reproduces the endpoints and bulges away in between.
    let worst = 0;
    for (let step = 0; step <= 30; step++) {
      const point = curveAt(result.xs, result.ys, (end * step) / 30);
      let best = Infinity;
      for (let probe = 0; probe <= 2000; probe++) {
        const reference = curveAt(result.before.xs, result.before.ys, (2 * probe) / 2000);
        best = Math.min(best, Math.hypot(point.x - reference.x, point.y - reference.y));
      }
      worst = Math.max(worst, best);
    }
    assert.ok(worst < 0.2, `${targetT}/${sourceT}: still on the original curve (${worst})`);
  }
  // Which cases dropped a cubic and which did not, so the `end` bookkeeping is pinned rather than
  // merely consistent with itself.
  assert.strictEqual(trimmed(0.3, 0.4, 1.0).xs.length, 7, 'both halves survive an interior trim');
  assert.strictEqual(trimmed(1.3, 0.4, 1.5).xs.length, 4, 'a target clip past the join drops one');
  assert.strictEqual(trimmed(0.3, 1.4, 0.5).xs.length, 4, 'and so does a source clip past it');
}
{
  // THE DEGENERATE-HALF COLLAPSE, which only exists on a split curve and so was never reached. A clip
  // landing all but exactly on the join leaves one half with nothing in it; `collapseDegenerateHalf`
  // splices it away and reports WHICH half went, and the midpoint has to be remapped differently for
  // the two answers -- shifted down by one when the FIRST half went, clamped to 1 when the second did.
  //
  // The two cases below are the two answers, and the returned values are the clamps firing: exactly 1
  // and exactly 0. Pinned as strict equalities, because a clamp is only observable at its own bound.
  const collapse = (targetT, sourceT, midpoint) => {
    const { xs, ys } = bowedCurve();
    return { mapped: trimBezierControlPoints(xs, ys, targetT, sourceT, midpoint), length: xs.length };
  };
  const secondWent = collapse(0.999, 0.4, 0.5);
  assert.strictEqual(secondWent.length, 4, 'a target clip on the join collapses a half');
  assert.strictEqual(secondWent.mapped, 1,
    'the surviving half is the first, so the midpoint clamps UP to its end');
  const firstWent = collapse(0.4, 0.999, 1.5);
  assert.strictEqual(firstWent.length, 4, 'and so does a source clip on it');
  assert.strictEqual(firstWent.mapped, 0,
    'the surviving half is the second, so the midpoint shifts down by one and clamps at 0');
  // THE SHIFT ITSELF, away from the clamp. A midpoint that maps to 2.33 before the collapse comes back
  // as 1.33: one whole cubic's worth lower, because one whole cubic went. It is still outside [0, 1] --
  // that midpoint was below the target clip and so outside the drawn span to begin with -- and it is
  // pinned as found, because without the shift it would be 2.33 and off the curve by twice as much.
  assert.ok(Math.abs(collapse(0.4, 0.999, 0.2).mapped - 4 / 3) < 1e-12,
    `shifted down by one whole cubic (${collapse(0.4, 0.999, 0.2).mapped})`);
  // A clip merely CLOSE to the join does not collapse anything, so the threshold is a real one rather
  // than "anything near the join".
  assert.strictEqual(collapse(0.98, 0.4, 0.5).length, 7, 'two per cent short of the join is enough');
}
{
  // A ZERO-RADIUS SOURCE PUTS THE CLIP PARAMETER AT EXACTLY 0, which is the boundary of the
  // `sourceIndexFromTarget < FINE_SAMPLE_COUNT` test -- the branch that stops the interpolation
  // reading one past the end of the table. The existing zero-radius case above only checked that the
  // control points were untouched, so the midpoint it produced was never read; here it is, and on a
  // symmetric straight curve the answer is 0.5.
  const xs = [0, 200 / 3, 400 / 3, 200];
  const ys = [0, 0, 0, 0];
  const clipped = clipBezierToNodes(
    xs, ys, nodeAt(0, 0, { _c: 0 }), nodeAt(200, 0, { _c: 0 }),
    false, false, 0, 0, 0, 0, 0, 200, 3, 0, 0, [],
  );
  assert.ok(Math.abs(clipped.midpoint - 0.5) < 1e-9,
    `an unclipped curve halves at 0.5 (${clipped.midpoint})`);
  assert.strictEqual(clipped.joinFraction, 1, 'and reports no join');
}
{
  // THE COMPOSED RESULT, on a diagonal bowed link between nodes of DIFFERENT radii -- the fixture the
  // earlier round showed was missing. The two clips are unequal, the two halves are unequal, and the
  // curve is symmetric about nothing, so `midpoint` and `joinFraction` are both irrational numbers
  // that no interchangeable pair of terms can produce by accident.
  const { xs, ys } = bowedCurve();
  const source = { x: 0, y: 0, _c: 20 };
  const target = { x: 200, y: 120, _c: 45 };
  const slots = [];
  const clipped = clipBezierToNodes(
    xs, ys, source, target, false, false, 0, 0, 0, 0, 0,
    Math.hypot(200, 120), 3, 0, 0, slots,
  );
  assert.ok(clipped, 'drawable');
  assert.strictEqual(xs.length, 7, 'both halves survive');
  // EACH END ON ITS OWN NODE'S OUTLINE, at that node's own radius -- and the radii differ, so the two
  // clip terms are not interchangeable here the way they are between two 20px nodes.
  assert.ok(Math.abs(Math.hypot(xs[0] - source.x, ys[0] - source.y) - 20) < 1e-4,
    `source end at 20 (${Math.hypot(xs[0], ys[0])})`);
  assert.ok(Math.abs(Math.hypot(xs[6] - target.x, ys[6] - target.y) - 45) < 1e-4,
    `target end at 45 (${Math.hypot(xs[6] - 200, ys[6] - 120)})`);
  // THE MIDPOINT HALVES THE TRIMMED CURVE BY LENGTH. Asserted on the OUTPUT alone, so it holds
  // whatever the trim did to the parameterisation -- which is the property the emitted curve carries
  // and the renderer relies on to put a gradient's centre in the visual middle.
  const before = curveArcLength(xs, ys, 0, clipped.midpoint);
  const after = curveArcLength(xs, ys, clipped.midpoint, 2);
  assert.ok(Math.abs(before - after) / (before + after) < 1e-3,
    `equal halves of the trimmed curve (${before} vs ${after})`);
  // AND THE EMITTED JOIN FRACTION LOCATES THE JOIN FROM THE SOURCE END. The caller returns
  // `1 - joinFraction` precisely to turn the target-relative measurement into a source-relative one,
  // and that flip is only visible when the two are different -- i.e. not on a symmetric fixture.
  const toJoin = curveArcLength(xs, ys, 0, 1);
  assert.ok(Math.abs(clipped.joinFraction - toJoin / (before + after)) < 1e-4,
    `the join is ${toJoin / (before + after)} along, reported ${clipped.joinFraction}`);
  assert.ok(clipped.joinFraction > 0.5, 'and it is past halfway, because the source clip is smaller');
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

// --------------------------------------------------------------------------------------------------
// linkRendering.js -- the arithmetic the sequence assertions cannot see
//
// Everything above this line asserts the SHAPE of what `buildBezierControlPoints` produces (which
// handle moved, which stayed) and the SEQUENCE the emitters produce. Neither reads the handle's
// MAGNITUDE, which is a four-term expression with two caps; neither exercises tight mode at all; and
// the label angle is only ever checked as "0 when no angle was asked for".
// --------------------------------------------------------------------------------------------------
{
  // THE HANDLE LENGTH IS `min(0.5 + (45 / |dx|) * min(|dy| / 80, 1), 1) * dx`, and the three fixtures
  // below are chosen so that each of its parts is separately responsible for the answer:
  //
  //  - 100 across by 50 down: neither cap binds. 0.5 + 0.45 * 0.625 = 0.78125, so the handle is 78.125
  //    and the two handles CROSS at 78.125 and 21.875. Every constant is live in this one number.
  //  - 100 across by 200 down: the INNER cap binds, because |dy| / 80 exceeds 1. 0.5 + 0.45 = 0.95.
  //  - 50 across by 200 down: the OUTER cap binds, because 0.5 + 45/50 is 1.4. The handle becomes the
  //    whole span, so both handles land on the far ends and the curve is as blunt as it can get.
  //
  // Asserted as exact equalities. The suite's existing check -- that the handles cross -- holds for all
  // three, and for a dozen wrong formulas besides.
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 100, 50, 'horizontal', 0).xs,
    [0, 78.125, 21.875, 100], 'neither cap binds');
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 100, 200, 'horizontal', 0).xs,
    [0, 95, 5, 100], 'the cross-axis term caps at 1');
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 50, 200, 'horizontal', 0).xs,
    [0, 50, 0, 50], 'and the whole fraction caps at 1');
  // THE VERTICAL CASE IS THE EXACT TRANSPOSE, which is only checkable with |dx| != |dy| -- on a square
  // fixture the two formulas are the same expression. Same three cases, axes swapped.
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 50, 100, 'vertical', 0).ys,
    [0, 78.125, 21.875, 100]);
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 200, 100, 'vertical', 0).ys,
    [0, 95, 5, 100]);
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 200, 50, 'vertical', 0).ys,
    [0, 50, 0, 50]);
  // And the cross axis is pinned at the ends in each, so "transpose" means transpose rather than
  // "something moved on the other axis too".
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 50, 100, 'vertical', 0).xs, [0, 0, 50, 50]);
  assert.deepStrictEqual(buildBezierControlPoints(0, 0, 100, 50, 'horizontal', 0).ys, [0, 0, 50, 50]);
  // A RIGHT-TO-LEFT LINK, so the `Math.abs` around the divisor is live. Without it a negative `dx`
  // makes the whole term negative and the handles land at 78.125 and 21.875 the WRONG WAY ROUND -- a
  // curve that still crosses, still has its endpoints right, and bows the opposite way. Every fixture
  // above runs left to right, where `abs` is the identity.
  assert.deepStrictEqual(buildBezierControlPoints(100, 0, 0, 50, 'horizontal', 0).xs,
    [100, 21.875, 78.125, 0], 'the same handle length, mirrored');
  assert.deepStrictEqual(buildBezierControlPoints(0, 100, 50, 0, 'vertical', 0).ys,
    [100, 21.875, 78.125, 0], 'and the same on the other axis');

  // THE SIGN OF THE BOW. The existing fan assertions all compare MAGNITUDES or check that a +/- pair
  // is symmetric, so they hold with the displacement negated -- every link would bow the wrong way and
  // the fan would still look like a fan. A positive offset on a left-to-right horizontal link bows to
  // NEGATIVE y, i.e. upward in screen coordinates. Pinned as the value, not the direction, so the 0.45
  // and the sign are one assertion.
  assert.strictEqual(buildBezierControlPoints(0, 0, 100, 0, undefined, 40).ys[3], -18,
    'a positive offset bows to negative y');
  assert.strictEqual(buildBezierControlPoints(0, 0, 100, 0, undefined, -40).ys[3], 18);
  // On a top-left to bottom-right diagonal the perpendicular points up and to the right, so x gains and
  // y loses. Again pinned as signed values: the existing diagonal check measures only the magnitude
  // across the link, which is sign-blind.
  const diagonal = buildBezierControlPoints(0, 0, 100, 100, undefined, 40);
  assert.ok(diagonal.xs[3] > 50, `x moved forward (${diagonal.xs[3]})`);
  assert.ok(diagonal.ys[3] < 50, `and y back (${diagonal.ys[3]})`);
}
{
  // TIGHT MODE, which nothing above reaches. It pushes each end OUTWARD past the node boundary by a
  // quarter of the CLIPPING width -- not the drawn width -- so the link's stroke sits flush against an
  // outline the node paints itself, instead of leaving the usual hairline gap.
  //
  // Measured as a difference against the same link with tight off. That is exact: with no arrowheads
  // `trimLinkEnds` does not read `options.tight` at all, so the clipped endpoints are identical and the
  // whole difference is the tight offset. A diagonal link between nodes of different radii, so the two
  // ends are not interchangeable and the offset has a live component on both axes.
  const tightEnds = (over = {}) => {
    const source = nodeAt(0, 0, { _c: 20, ...over.source });
    const target = nodeAt(200, 120, { _c: 45, ...over.target });
    const emitter = recordingEmitter();
    emitStraightLink(
      emitter, 'L', source, target, false, false, 0, 0, 0, '#f00', undefined,
      6, 1, 'solid', false, undefined, undefined, viewOptions(),
      options({ tight: over.tight }), true, over.clippingWidth,
    );
    const [x1, y1, x2, y2] = emitter.of('line')[0].args;
    return { x1, y1, x2, y2 };
  };
  const loose = tightEnds({ tight: false });
  const tight = tightEnds({ tight: true });
  const direction = {
    x: (loose.x2 - loose.x1) / Math.hypot(loose.x2 - loose.x1, loose.y2 - loose.y1),
    y: (loose.y2 - loose.y1) / Math.hypot(loose.x2 - loose.x1, loose.y2 - loose.y1),
  };
  // BOTH ENDS MOVE OUTWARD -- the source backwards, the target forwards -- by 0.25 * 6 = 1.5.
  assert.ok(Math.abs((loose.x1 - tight.x1) - 1.5 * direction.x) < 1e-9,
    `the source end moved back by a quarter of the width (${loose.x1 - tight.x1})`);
  assert.ok(Math.abs((loose.y1 - tight.y1) - 1.5 * direction.y) < 1e-9, 'on both axes');
  assert.ok(Math.abs((tight.x2 - loose.x2) - 1.5 * direction.x) < 1e-9,
    `and the target end forward by the same (${tight.x2 - loose.x2})`);
  assert.ok(Math.abs((tight.y2 - loose.y2) - 1.5 * direction.y) < 1e-9);
  // IT IS THE CLIPPING WIDTH, NOT THE DRAWN WIDTH. A halo is drawn much wider than the link it
  // surrounds but must be inset as though it were the link, so the two are separate parameters. Here
  // the drawn width stays at 6 while the clipping width is 24, and the offset quadruples -- which also
  // pins the factor of 0.25 against, say, 0.5.
  const wide = tightEnds({ tight: true, clippingWidth: 24 });
  const wideLoose = tightEnds({ tight: false, clippingWidth: 24 });
  assert.ok(Math.abs((wideLoose.x1 - wide.x1) - 6 * direction.x) < 1e-9,
    `a quarter of 24 (${wideLoose.x1 - wide.x1})`);
  // A NODE THAT PAINTS NOTHING GETS NO OFFSET, because there is no outline to sit against. Both ends
  // land exactly where the untightened link did.
  const blank = { b: undefined, c: undefined };
  const unpainted = tightEnds({ tight: true, source: blank, target: blank });
  assert.strictEqual(unpainted.x1, loose.x1, 'nothing painted, nothing to clear');
  assert.strictEqual(unpainted.x2, loose.x2);
  // AN OPEN COMBO TAKES A DIFFERENT ALLOWANCE: its own border width rather than a fraction of the
  // link's, since that is the only thing it paints at its boundary. Three cases, because the fallback
  // chain has three outcomes -- an explicit width, an unset one that takes the shared default of 1,
  // and no style object at all, which is 0 rather than the default.
  const combo = extra => tightEnds({
    tight: true,
    source: { b: undefined, c: undefined, _combo: { open: true }, ...extra },
    target: blank,
  });
  const explicit = combo({ oc: { bw: 9 } });
  assert.ok(Math.abs((loose.x1 - explicit.x1) - 9 * direction.x) < 1e-9,
    `the combo's own border width (${loose.x1 - explicit.x1})`);
  const defaulted = combo({ oc: {} });
  assert.ok(Math.abs((loose.x1 - defaulted.x1) - 1 * direction.x) < 1e-9,
    `an unset border width takes the default of 1 (${loose.x1 - defaulted.x1})`);
  const styleless = combo({});
  assert.strictEqual(styleless.x1, loose.x1, 'and no style object at all is 0, not the default');
  // The open-combo allowance is NOT the tight offset: a 9px border is not a quarter of anything here,
  // so the two branches are genuinely different code rather than the same number twice.
  assert.ok(Math.abs(loose.x1 - explicit.x1) > Math.abs(loose.x1 - tight.x1) * 5,
    'and the two branches produce different distances');
}
{
  // AN ABSENT MIDDLE POSITION STILL CONSUMES ITS SLOT in `placeBezierAnchors`. The existing case has
  // both end positions present, so slots 0, 1, 2 come out consecutive whether the counter advances on
  // every key or only on the placed ones. With `t1` absent and `t2` present the two differ: the real
  // answer is slots 0 and 2, and a counter that only advanced on placement would say 0 and 1 -- which
  // would put a label's glyphs in a sibling's row the moment the sibling disappeared.
  const emitter = recordingEmitter();
  const label = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: false, t2: true } };
  placeBezierAnchors(emitter, 'B', [0, 10, 20, 30], [0, 0, 0, 0], 1, 0.5, label, {});
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[4]), [0, 2],
    'the absent position keeps its slot');
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[1]), [15, 25.5],
    'and the two placed positions are `t` and `t2`');
  assert.deepStrictEqual(label.pos.t1, {}, 'the absent one untouched');
}
{
  // `labelAlongLink` ROTATES THE ANCHOR TO THE CURVE'S TANGENT, and then makes it UPRIGHT. Three
  // things are stacked there and each needs its own case:
  //
  //  - the tangent is `atan2(dy, dx)` in that order. On a 2:1 diagonal the two orders give 0.4636 and
  //    1.1071, so the fixture has to be off 45 degrees.
  //  - the angle is rounded to FOURTEEN decimal places before the upright fold. That looks cosmetic;
  //    it is what stops a tangent that is a hair over the quarter-turn tolerance flipping when the
  //    mathematically identical one just under it does not.
  //  - `uprightTextAngle` folds anything pointing leftwards by half a turn, so label text never reads
  //    upside down. A right-to-left link is the only way to see it: its raw tangent is -2.678 and the
  //    upright answer is +0.4636, the same as its left-to-right mirror.
  const angleFor = (endX, endY) => {
    const emitter = recordingEmitter();
    placeBezierAnchors(
      emitter, 'B', [0, endX / 3, (2 * endX) / 3, endX], [0, endY / 3, (2 * endY) / 3, endY],
      1, 0.5, { pos: { t: {} }, present: {} }, { labelAlongLink: true },
    );
    return emitter.of('anchor')[0].args[3];
  };
  assert.strictEqual(angleFor(100, 50), 0.46364760900081,
    'atan2(dy, dx) rounded to fourteen places');
  assert.ok(Math.abs(angleFor(100, 50) - Math.atan2(50, 100)) < 1e-13, 'which is the real tangent');
  assert.ok(Math.abs(angleFor(100, 50) - Math.atan2(100, 50)) > 0.6, 'and not the arguments the other way');
  // The right-to-left mirror folds onto the same angle, which is the whole point of the fold.
  assert.ok(Math.abs(angleFor(-100, -50) - angleFor(100, 50)) < 1e-12,
    `folded upright (${angleFor(-100, -50)})`);
  assert.ok(Math.abs(Math.atan2(-50, -100) + 2.677945044588987) < 1e-12,
    'even though its raw tangent is well outside the quarter turn');
  // A horizontal link has a tangent of exactly 0, and 0 SKIPS the fold entirely -- so it stays 0
  // rather than being pushed to PI. That guard is what keeps the commonest link in a chart level.
  assert.strictEqual(angleFor(100, 0), 0, 'a level link stays level');
  // Straight up is exactly the quarter turn, which the tolerance leaves alone.
  assert.strictEqual(angleFor(0, 100), 1.5707963267949);
}

// --------------------------------------------------------------------------------------------------
// emitStraightLink on a fixture that is not symmetric about anything
//
// The `straight()` harness above uses a horizontal link between two identical nodes whose MODEL and
// SCREEN coordinates agree, at scale 1 and unzoom 1, with equal minimum trims and `clippingWidth`
// defaulted to `width`. Against it:
//   - `sourceNode.x` and `sourceNode._sx` are interchangeable, so which of the two each expression
//     reads cannot be observed;
//   - `scale` and `viewOptions.unzoom` are both 1, and `arrowLength` multiplies by one and adds the
//     other, so they are interchangeable and so is `ARROW_AXIS_RATIO`;
//   - `clippingWidth` equals `width`, so every one of the four places that choose between them agrees;
//   - `minSourceTrim` equals `minTargetTrim`, so swapping them is invisible;
//   - the two nodes have the same radius, so the two ends are interchangeable;
//   - both arrowheads are always on or both off, so the guards that pick one end cannot be told from
//     the guards that pick both.
// Below: a diagonal link, model coordinates that disagree with screen coordinates, radii of 20 and 45,
// scale 2 against unzoom 3, a clipping width of 40 against a drawn width of 2, and one arrowhead.
// --------------------------------------------------------------------------------------------------

/** Screen at the origin, model somewhere else entirely. Radius 20. */
const skewSource = (over = {}) => ({ x: 7, y: -11, _sx: 0, _sy: 0, _c: 20, b: '#000', c: '#fff', ...over });
/** Screen at (200, 120), model at (140, 220) -- a different direction from the screen one. Radius 45. */
const skewTarget = (over = {}) => ({ x: 140, y: 220, _sx: 200, _sy: 120, _c: 45, b: '#000', c: '#fff', ...over });

/** Emits a straight link with every argument settable, and returns the emitter. */
const skewLink = (over = {}) => {
  const emitter = recordingEmitter();
  const settings = {
    source: skewSource(), target: skewTarget(), a1: false, a2: false,
    minSource: 0, minTarget: 0, offset: 0, colour2: undefined, width: 2, scale: 1, unzoom: 1,
    label: undefined, emitArrows: true, clippingWidth: undefined, opts: {}, ...over,
  };
  emitStraightLink(
    emitter, 'L', settings.source, settings.target, settings.a1, settings.a2,
    settings.minSource, settings.minTarget, settings.offset,
    '#f00', settings.colour2, settings.width, settings.scale, 'solid', false, undefined,
    settings.label, { unzoom: settings.unzoom },
    options({ tight: settings.tight, ...settings.opts }),
    settings.emitArrows, settings.clippingWidth,
  );
  return emitter;
};
const lineEnds = emitter => {
  const [x1, y1, x2, y2] = emitter.of('line')[0].args;
  return { x1, y1, x2, y2 };
};
/**
 * The angle an arrowhead was emitted at, recovered from the triangle.
 *
 * `emitArrowhead` does not pass the angle through: it places the two base corners at
 * `angle + PI +/- ARROW_HALF_ANGLE` from the tip. So the direction from the base MIDPOINT to the tip is
 * the angle itself, and that is the only thing downstream can see -- which makes it the right thing to
 * assert, and it is why the angle is only ever observable MODULO A FULL TURN.
 */
const headAngle = (triangle) => {
  const args = triangle.args;
  return Math.atan2(args[5] - (args[1] + args[3]) / 2, args[4] - (args[0] + args[2]) / 2);
};

{
  // MODEL COORDINATES AND SCREEN COORDINATES ARE DIFFERENT THINGS, and this function reads both.
  // The line is clipped and drawn in SCREEN space -- so both ends land at their own node's radius from
  // the node's SCREEN position, and the radii differ.
  const plain = lineEnds(skewLink());
  const source = skewSource();
  const target = skewTarget();
  assert.ok(Math.abs(Math.hypot(plain.x1 - source._sx, plain.y1 - source._sy) - 20) < 1e-6,
    `the source end is 20 from the source's SCREEN position (${plain.x1}, ${plain.y1})`);
  assert.ok(Math.abs(Math.hypot(plain.x2 - target._sx, plain.y2 - target._sy) - 45) < 1e-6,
    'and the target end 45 from the target\'s');
  // Not from the model positions, which are 24 and 118 away -- so the two are genuinely distinguished.
  assert.ok(Math.hypot(plain.x1 - source.x, plain.y1 - source.y) > 21, 'not the model position');

  // THE LABEL ANGLE IS COMPUTED FROM THE MODEL COORDINATES, unlike everything else here. Recorded as
  // behaviour rather than endorsed: a label rotated to the model direction on a link drawn along the
  // screen direction is visibly askew whenever the two differ. The two angles here are 1.048 and 0.540,
  // so the fixture distinguishes them; the symmetric fixture above cannot.
  const label = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: false, t2: true } };
  const along = skewLink({ label, opts: { labelAlongLink: true } });
  const modelAngle = uprightTextAngle(+Math.atan2(target.y - source.y, target.x - source.x).toFixed(14));
  const screenAngle = uprightTextAngle(+Math.atan2(target._sy - source._sy, target._sx - source._sx).toFixed(14));
  assert.ok(Math.abs(modelAngle - screenAngle) > 0.5, 'the two directions really differ');
  for (const anchor of along.of('anchor')) {
    assert.strictEqual(anchor.args[3], modelAngle, 'every anchor takes the MODEL direction');
  }
  // AND AN ABSENT MIDDLE POSITION STILL CONSUMES ITS SLOT, here too -- `t1` is absent and `t2` present,
  // so the slots are 0 and 2. Same property as `placeBezierAnchors`, separate code.
  assert.deepStrictEqual(along.of('anchor').map(call => call.args[4]), [0, 2]);
  // The label positions are the fractions along the DRAWN line, which is in screen space -- so the two
  // coordinate systems are used for different things within one call.
  assert.ok(Math.abs(label.pos.t.lx - (plain.x1 + 0.5 * (plain.x2 - plain.x1))) < 1e-9, 'midpoint in x');
  assert.ok(Math.abs(label.pos.t.ly - (plain.y1 + 0.5 * (plain.y2 - plain.y1))) < 1e-9, 'and in y');
  assert.ok(Math.abs(label.pos.t2.lx - (plain.x1 + 0.85 * (plain.x2 - plain.x1))) < 1e-9, '85% along');

  // THE GLYPH TANGENT GOES THE OTHER WAY: it is taken from the SCREEN delta, unrotated and
  // unnormalised-then-normalised. So within one function the label angle uses the model and the glyph
  // tangent uses the screen. Both are pinned, because either could plausibly be the other.
  const glyphLabel = { pos: { t: {} }, present: {} };
  skewLink({ label: glyphLabel, opts: { glyphsAlongLink: true } });
  const screenLength = Math.hypot(target._sx - source._sx, target._sy - source._sy);
  assert.ok(Math.abs(glyphLabel.pos.t.tdx - (target._sx - source._sx) / screenLength) < 1e-12,
    `the tangent is the SCREEN unit vector (${glyphLabel.pos.t.tdx})`);
  assert.ok(Math.abs(glyphLabel.pos.t.tdy - (target._sy - source._sy) / screenLength) < 1e-12);
  assert.strictEqual(glyphLabel.pos.t.tangent, Math.atan2(target._sy - source._sy, target._sx - source._sx),
    'and the tangent angle agrees with it, not with the model direction');
  assert.strictEqual(glyphLabel.pos.t.R, 0, 'straight, not bent');
  // ON A LEVEL LINK the y delta is zero, and the degenerate-fallback guard is an `&&` -- so a level link
  // keeps its real tangent of (1, 0) rather than being diverted onto the diagonal fallback. An `||`
  // there would tilt the glyphs on every horizontal link in the chart.
  const levelLabel = { pos: { t: {} }, present: {} };
  skewLink({
    source: nodeAt(0, 0, { _c: 20 }), target: nodeAt(200, 0, { _c: 20 }),
    label: levelLabel, opts: { glyphsAlongLink: true },
  });
  assert.strictEqual(levelLabel.pos.t.tdx, 1, 'a level link runs along +x');
  assert.strictEqual(levelLabel.pos.t.tdy, 0, 'with no y component at all');
  assert.strictEqual(levelLabel.pos.t.tangent, 0);
  // THE UPRIGHT FOLD ON THE LABEL ANGLE needs a MODEL direction pointing leftwards, which the fixture
  // above does not have -- its model angle of 1.048 is inside the quarter-turn tolerance, so the fold
  // is the identity there and dropping it entirely would go unnoticed. Here the target's model position
  // is to the LEFT of the source's, so the raw tangent is about -2.09 and the fold brings it to +1.05.
  const leftward = { pos: { t: {} }, present: {} };
  skewLink({
    target: skewTarget({ x: -120, y: -230 }), label: leftward, opts: { labelAlongLink: true },
  });
  const raw = Math.atan2(-230 - source.y, -120 - source.x);
  assert.ok(raw < -2, `the raw model tangent points down and left (${raw})`);
  assert.ok(Math.abs(skewLink({
    target: skewTarget({ x: -120, y: -230 }), label: { pos: { t: {} }, present: {} },
    opts: { labelAlongLink: true },
  }).of('anchor')[0].args[3] - (raw + Math.PI)) < 1e-12, 'and the emitted angle is folded upright');
  // THE GLYPH LENGTH FLOOR of 0.0001, which sits in the gap between it and the 0.00001 below which
  // `trimLinkEnds` calls the endpoints coincident. A link 0.00005 across is therefore drawn AND floored:
  // the tangent comes out at 0.5 rather than 1, because the delta is divided by the floor and not by
  // its own length. Reachable, so recorded rather than assumed dead.
  const subPixel = { pos: { t: {} }, present: {} };
  skewLink({
    source: node({ x: 0, y: 0, _sx: 0, _sy: 0, _c: 0 }),
    target: node({ x: 0.00005, y: 0, _sx: 0.00005, _sy: 0, _c: 0 }),
    label: subPixel, opts: { glyphsAlongLink: true },
  });
  assert.strictEqual(subPixel.pos.t.tdx, 0.5, 'divided by the floor, not by the real length');
  assert.strictEqual(subPixel.pos.t.tdy, 0, 'and the tangent is no longer a unit vector');
}
{
  // THE TWO MINIMUM TRIMS ARE PER-END, so swapping them moves both ends. Asserted with one of them at
  // 0.3 and the other at 0, which is the only arrangement that can tell them apart.
  const source = skewSource();
  const target = skewTarget();
  const atSource = lineEnds(skewLink({ minSource: 0.3 }));
  const atTarget = lineEnds(skewLink({ minTarget: 0.3 }));
  // 30% of the SCREEN span from the source's screen position, since the trim is a fraction of the link.
  assert.ok(Math.abs(atSource.x1 - 0.3 * (target._sx - source._sx)) < 1e-9,
    `the source end is 30% along (${atSource.x1})`);
  assert.ok(Math.abs(atSource.y1 - 0.3 * (target._sy - source._sy)) < 1e-9);
  // The forced trim overrode the node's own 20px clip, which would have been about 11.6%.
  assert.ok(atSource.x1 > 40, 'well past where the node alone would have put it');
  // And the other end is untouched by it, so the two are not one shared value.
  assert.strictEqual(atSource.x2, lineEnds(skewLink()).x2);
  assert.ok(Math.abs(atTarget.x2 - (target._sx - 0.3 * (target._sx - source._sx))) < 1e-9,
    `the target end is 30% back (${atTarget.x2})`);
  assert.strictEqual(atTarget.x1, lineEnds(skewLink()).x1);
}
{
  // `clippingWidth` VERSUS `width`, which is the split a halo pass depends on: a halo is drawn much
  // wider than the link it surrounds but must be CLIPPED as though it were the link, or it starts
  // inside the node.
  //
  // The clip only reads the thickness when the node has BOX clip shapes -- for a bare bounding radius
  // the trim is `radius / length` and the band width never enters. So this needs a node with a `_cl`
  // box, which is also why no fixture above could see it: they all clip against a radius alone.
  const boxed = () => skewSource({ _cl: [{ x1: -30, y1: -8, x2: 30, y2: 8 }] });
  const thin = lineEnds(skewLink({ source: boxed(), width: 2, clippingWidth: 2 }));
  const thick = lineEnds(skewLink({ source: boxed(), width: 2, clippingWidth: 40 }));
  assert.ok(thick.x1 > thin.x1 + 5,
    `a wider clipping band leaves the box later (${thin.x1} -> ${thick.x1})`);
  // The DRAWN width is unaffected, which is the whole point of the split.
  assert.strictEqual(skewLink({ source: boxed(), width: 2, clippingWidth: 40 }).of('line')[0].args[6], 2,
    'still drawn at 2');
  // And passing no clipping width defaults it to the drawn width, so the ordinary caller is unaffected.
  assert.strictEqual(lineEnds(skewLink({ source: boxed(), width: 2 })).x1, thin.x1);
  assert.ok(Math.abs(lineEnds(skewLink({ source: boxed(), width: 40 })).x1 - thick.x1) < 1e-9,
    'and a link drawn at 40 clips as though it were 40');
}
{
  // ONE ARROWHEAD, NOT TWO. Every arrowhead case above has both ends armed, which cannot tell
  // `hasSourceArrow || hasTargetArrow` from `&&`, nor which end each block belongs to.
  const sourceOnly = skewLink({ a1: true, width: 4, scale: 2, unzoom: 3, colour2: '#00f' });
  assert.deepStrictEqual(sourceOnly.kinds(), ['line', 'triangle'], 'one head');
  const targetOnly = skewLink({ a2: true, width: 4, scale: 2, unzoom: 3, colour2: '#00f' });
  assert.deepStrictEqual(targetOnly.kinds(), ['line', 'triangle']);
  const bare = lineEnds(skewLink({ width: 4, scale: 2, unzoom: 3 }));

  // THE TIP GOES WHERE THE UNARMED END WOULD HAVE BEEN -- on the node boundary -- and the LINE is
  // pulled back from it. So the head occupies the span the line gave up, and the other end is left
  // exactly where it was.
  const sourceHead = sourceOnly.of('triangle')[0];
  assert.ok(Math.abs(sourceHead.args[4] - bare.x1) < 1e-9, `the tip is the unbacked end (${sourceHead.args[4]})`);
  assert.ok(Math.abs(sourceHead.args[5] - bare.y1) < 1e-9);
  assert.strictEqual(lineEnds(sourceOnly).x2, bare.x2, 'and the far end did not move');
  const targetHead = targetOnly.of('triangle')[0];
  assert.ok(Math.abs(targetHead.args[4] - bare.x2) < 1e-9, 'the same at the target end');
  assert.strictEqual(lineEnds(targetOnly).x1, bare.x1);

  // THE BACK-OFF IS `ARROW_AXIS_RATIO * arrowLength(width, scale, unzoom, arrows)`, fed to
  // `backOffForArrowhead` with the DRAWN width. Checked against those two functions directly rather
  // than against a transcribed number: both have their own coverage, so using them as the reference
  // pins which arguments this function supplies and in which order -- and `scale` of 2 against `unzoom`
  // of 3 is what makes the two argument slots distinguishable, since `arrowLength` multiplies by one
  // and adds the other.
  const axis = ARROW_AXIS_RATIO * arrowLength(4, 2, 3, 'normal');
  const expected = backOffForArrowhead(bare.x1, bare.y1, bare.x2, bare.y2, axis, 4);
  assert.ok(Math.abs(lineEnds(sourceOnly).x1 - expected.x) < 1e-9,
    `backed off to ${expected.x}, got ${lineEnds(sourceOnly).x1}`);
  assert.ok(Math.abs(lineEnds(sourceOnly).y1 - expected.y) < 1e-9);
  // The ratio is genuinely applied: dropping it would move the end by another 15%.
  assert.ok(axis < arrowLength(4, 2, 3, 'normal') * 0.95, 'the axis is shorter than the arrowhead');
  // THE ARROWHEAD IS SIZED BY THE DRAWN WIDTH, NOT THE CLIPPING WIDTH -- both the axis length and the
  // overlap that `backOffForArrowhead` adds back. A halo clipped as though it were a 40px link must
  // still tuck under the 4px link's arrowhead, or it would end well short of it. Only visible with the
  // two widths different AND an arrowhead present, which no other case has together.
  const haloed = skewLink({ a1: true, width: 4, scale: 2, unzoom: 3, clippingWidth: 12 });
  const haloedBare = lineEnds(skewLink({ width: 4, scale: 2, unzoom: 3, clippingWidth: 12 }));
  const haloedExpected = backOffForArrowhead(
    haloedBare.x1, haloedBare.y1, haloedBare.x2, haloedBare.y2, axis, 4,
  );
  assert.ok(Math.abs(lineEnds(haloed).x1 - haloedExpected.x) < 1e-9,
    `still backed off by the 4px head (${lineEnds(haloed).x1} vs ${haloedExpected.x})`);
  // Sized by 12 instead, the axis would be a third longer and the overlap twice as big.
  assert.ok(ARROW_AXIS_RATIO * arrowLength(12, 2, 3, 'normal') > 1.3 * axis,
    'so the two are far apart');

  // THE HEADS POINT IN OPPOSITE DIRECTIONS. The target head takes the link direction; the source head
  // takes it plus half a turn, so it points back out of the source node. Only observable modulo a full
  // turn, because `emitArrowhead` uses the angle solely through `cos` and `sin`.
  const direction = Math.atan2(bare.y2 - bare.y1, bare.x2 - bare.x1);
  assert.ok(Math.abs(headAngle(targetHead) - direction) < 1e-9,
    `the target head follows the link (${headAngle(targetHead)} vs ${direction})`);
  assert.ok(Math.abs(Math.abs(headAngle(sourceHead) - direction) - Math.PI) < 1e-9,
    `and the source head opposes it (${headAngle(sourceHead)})`);
  // Not the transposed tangent either, which on this diagonal is a different angle.
  assert.ok(Math.abs(headAngle(targetHead) - Math.atan2(bare.x2 - bare.x1, bare.y2 - bare.y1)) > 0.4,
    'and it is atan2(dy, dx), not the other way round');

  // `emitArrows` OF FALSE SUPPRESSES THE TRIANGLES BUT NOT THE BACK-OFF. That is the halo pass: the
  // halo has to stop where the link stops, but must not draw a second arrowhead over the real one.
  const suppressed = skewLink({ a1: true, a2: true, emitArrows: false, width: 4, scale: 2, unzoom: 3 });
  assert.deepStrictEqual(suppressed.kinds(), ['line'], 'no heads');
  assert.ok(lineEnds(suppressed).x1 > bare.x1 + 1, 'but the line is still backed off at the source');
  assert.ok(lineEnds(suppressed).x2 < bare.x2 - 1, 'and at the target');
  // Suppressing them one at a time, so the two `emitArrows &&` guards are separately live.
  assert.deepStrictEqual(skewLink({ a1: true, emitArrows: false }).kinds(), ['line']);
  assert.deepStrictEqual(skewLink({ a2: true, emitArrows: false }).kinds(), ['line']);
}
{
  // TIGHT MODE, ONE END AT A TIME. The block above measures it with both nodes painting, which cannot
  // tell `sourcePaints || targetPaints` from `&&`, nor which node each flag was read from.
  const blank = { b: undefined, c: undefined };
  const ends = over => lineEnds(skewLink({ width: 6, tight: true, ...over }));
  const loose = lineEnds(skewLink({ width: 6 }));
  const both = ends({});
  // Only the source paints: only the source end moves.
  const sourceOnly = ends({ target: skewTarget(blank) });
  assert.strictEqual(sourceOnly.x1, both.x1, 'the source end is inset as before');
  assert.strictEqual(sourceOnly.x2, loose.x2, 'and the target end is not, since it paints nothing');
  // The mirror, which is what shows the two flags are read from their own nodes.
  const targetOnly = ends({ source: skewSource(blank) });
  assert.strictEqual(targetOnly.x1, loose.x1);
  assert.strictEqual(targetOnly.x2, both.x2);
  // AN ARROWHEAD TAKES PRECEDENCE over the inset at its own end -- the head already occupies that
  // space. So with a source arrow the source end is backed off, not inset, and the target end is still
  // inset. Checked as "moved the other way", since the two adjustments have opposite signs.
  const armed = ends({ a1: true });
  assert.ok(armed.x1 > loose.x1 + 5, `the source end moved inward for the head (${armed.x1})`);
  assert.strictEqual(armed.x2, both.x2, 'while the target end is still inset outward');
  // AN OPEN COMBO AT THE TARGET, which is the mirror of the source case pinned above -- the two are
  // separate blocks and either could have been written against the wrong node.
  const combo = ends({
    source: skewSource(blank),
    target: skewTarget({ ...blank, _combo: { open: true }, oc: { bw: 9 } }),
  });
  const direction = {
    x: (loose.x2 - loose.x1) / Math.hypot(loose.x2 - loose.x1, loose.y2 - loose.y1),
    y: (loose.y2 - loose.y1) / Math.hypot(loose.x2 - loose.x1, loose.y2 - loose.y1),
  };
  assert.ok(Math.abs((combo.x2 - loose.x2) - 9 * direction.x) < 1e-9,
    `outward by the combo's border width (${combo.x2 - loose.x2})`);
  assert.ok(Math.abs((combo.y2 - loose.y2) - 9 * direction.y) < 1e-9);
  const comboDefault = ends({
    source: skewSource(blank),
    target: skewTarget({ ...blank, _combo: { open: true }, oc: {} }),
  });
  assert.ok(Math.abs((comboDefault.x2 - loose.x2) - 1 * direction.x) < 1e-9,
    'and an unset width takes the default of 1 here too');

  // THE LENGTH FLOOR of 0.001 under the direction vector. Reachable only on a link a fraction of a
  // pixel long, which two zero-radius nodes half a pixel apart provide: the squared length is 0.25, so
  // a floor of 1 would bind and halve the unit direction, insetting by 0.75 instead of 1.5.
  const shortSource = node({ x: 0, y: 0, _sx: 0, _sy: 0, _c: 0 });
  const shortTarget = node({ x: 0.5, y: 0, _sx: 0.5, _sy: 0, _c: 0 });
  const short = lineEnds(skewLink({
    source: shortSource, target: shortTarget, width: 6, tight: true,
  }));
  assert.strictEqual(short.x1, -1.5, 'a unit direction survives a half-pixel link');
  assert.strictEqual(short.x2, 2, 'at both ends');
}

// --------------------------------------------------------------------------------------------------
// emitBezierLink -- everything past the primitive sequence
//
// The three cases above assert the sequence (`['bezier']`, `['hidden', 'bezier', 'anchor' x3]`), the
// colour pass-through, and that the endpoints land on two EQUAL radii. They pass no arrowheads, no
// label, no projection fractions, no scale other than 1, no separate clipping width and no tight
// option -- which leaves the projection arithmetic, the join-drop decision, both arrowhead slots, the
// label parameters and the whole tight path unobserved.
// --------------------------------------------------------------------------------------------------

/** Source at the origin with radius 20; target at (200, 120) with radius 45. Screen equals model. */
const bezierSource = (over = {}) => nodeAt(0, 0, { _c: 20, b: '#000', c: '#fff', ...over });
const bezierTarget = (over = {}) => nodeAt(200, 120, { _c: 45, b: '#000', c: '#fff', ...over });
/** The unit vector from source centre to target centre, which is the projection direction. */
const bezierDirection = () => {
  const length = Math.hypot(200, 120);
  return { x: 200 / length, y: 120 / length };
};

/** Emits a bezier link with every argument settable, and returns the emitter plus the curve. */
const bezierLink = (over = {}) => {
  const emitter = recordingEmitter();
  const settings = {
    source: bezierSource(), target: bezierTarget(), a1: false, a2: false,
    sourceProjection: 0, targetProjection: 0, offset: 0, colour2: undefined,
    width: 4, scale: 1, unzoom: 1, label: undefined, emitArrows: true,
    tight: false, orientation: undefined, ...over,
  };
  const drawn = emitBezierLink(
    emitter, 'B', settings.source, settings.target, settings.a1, settings.a2,
    settings.sourceProjection, settings.targetProjection, settings.offset,
    '#f00', settings.colour2, settings.width, settings.scale, 'solid', false, undefined,
    settings.label, { unzoom: settings.unzoom }, options({ tight: settings.tight }),
    settings.emitArrows, settings.clippingWidth ?? settings.width, settings.orientation,
  );
  return { emitter, drawn, curve: emitter.of('bezier')[0] && emitter.of('bezier')[0].args[0] };
};
/** The last control point of an emitted curve. */
const curveEnd = curve => ({ x: curve.xs[curve.xs.length - 1], y: curve.ys[curve.ys.length - 1] });
/**
 * The largest distance from any point of `curve` to the nearest point of the reference curve over
 * `[from, to]`. Used to identify WHICH half of a split curve survived a join drop -- the endpoints
 * alone cannot say, because both halves start or end at the join.
 */
const pathDeviation = (curve, reference, from, to) => {
  const end = 4 === curve.xs.length ? 1 : 2;
  let worst = 0;
  for (let step = 0; step <= 30; step++) {
    const point = curveAt(curve.xs, curve.ys, (end * step) / 30);
    let best = Infinity;
    for (let probe = 0; probe <= 3000; probe++) {
      const other = curveAt(reference.xs, reference.ys, from + ((to - from) * probe) / 3000);
      best = Math.min(best, Math.hypot(point.x - other.x, point.y - other.y));
    }
    worst = Math.max(worst, best);
  }
  return worst;
};

{
  // THE TWO ENDS LAND ON THEIR OWN NODE'S OUTLINE, at radii that DIFFER -- 20 and 45. The existing case
  // uses two 20px nodes, where the source and target clip terms are interchangeable.
  //
  // The bezier clip measures against each node's MODEL position (`node.x`, `node.y`), while the curve
  // itself is built from the SCREEN positions. Here the two agree, which is the only configuration in
  // which the result is meaningful -- recorded because it is a real constraint on the caller, not an
  // accident of the fixture.
  const { curve, drawn } = bezierLink();
  assert.strictEqual(drawn, true);
  assert.strictEqual(curve.xs.length, 4, 'no offset, so a single cubic');
  assert.ok(Math.abs(Math.hypot(curve.xs[0], curve.ys[0]) - 20) < 1e-4,
    `the source end is 20 out (${curve.xs[0]}, ${curve.ys[0]})`);
  const end = curveEnd(curve);
  assert.ok(Math.abs(Math.hypot(end.x - 200, end.y - 120) - 45) < 1e-4,
    `and the target end 45 out (${end.x}, ${end.y})`);
  // The midpoint halves the trimmed curve by LENGTH -- pinned here as well as in the geometry module,
  // because this is the value the renderer actually receives.
  const before = curveArcLength(curve.xs, curve.ys, 0, curve.midpoint);
  const after = curveArcLength(curve.xs, curve.ys, curve.midpoint, 1);
  assert.ok(Math.abs(before - after) / (before + after) < 1e-3, `equal halves (${before}, ${after})`);
  // THE DRAWN WIDTH IS `width`, EVEN WHEN THE CLIPPING WIDTH DIFFERS. Same halo split as the straight
  // emitter, and the same reason for pinning it.
  const haloed = bezierLink({ width: 4, clippingWidth: 12 });
  assert.strictEqual(haloed.emitter.of('bezier')[0].args[3], 4, 'drawn at 4, clipped as 12');
}
{
  // WHICH COORDINATE SPACE EACH TERM READS. Four separate reads are involved and the fixture above,
  // where model and screen agree, makes all four interchangeable:
  //   - the curve's ENDS come from `_sx`/`_sy`, the screen positions;
  //   - `centreDistance` comes from `x`/`y`, the model positions;
  //   - the projection DIRECTION also comes from the model positions;
  //   - and the clip itself measures against the model positions inside `findBezierEndpoint`.
  // Here the screen positions are a NON-UNIFORM transform of the model ones -- so the model direction
  // and the screen direction differ, which a plain zoom could not show, since a uniform scaling leaves
  // the unit vector alone.
  const source = { x: 10, y: 6, _sx: 20, _sy: 12, _c: 20, b: '#000', c: '#fff' };
  const target = { x: 100, y: 70, _sx: 200, _sy: 60, _c: 30, b: '#000', c: '#fff' };
  const skewed = bezierLink({ source, target });
  assert.strictEqual(skewed.drawn, true, 'still drawable');
  // THE CURVE IS BUILT FROM THE SCREEN POSITIONS. Before clipping it runs (20,12) to (200,60); the trim
  // only shortens it, so it stays inside that box and its far end is on the line toward (200,60) rather
  // than toward the model (100,60).
  const end = curveEnd(skewed.curve);
  // The curve's slope is the SCREEN slope of 48/180 = 0.267, not the model slope of 0.6 -- so which of
  // the two pairs the ends were built from is visible in the shape itself.
  assert.ok(Math.abs((end.y - skewed.curve.ys[0]) / (end.x - skewed.curve.xs[0]) - 48 / 180) < 1e-6,
    'the curve runs along the SCREEN chord');
  // Pinned as values too, because every one of the four reads moves these numbers. THE TARGET END IS
  // EXACTLY ITS SCREEN POSITION -- the target's clip circle sits at its MODEL position, which is nowhere
  // near this curve, so nothing is trimmed there at all. That makes `_sy` versus `y` visible directly:
  // 60 rather than 70.
  assert.ok(Math.abs(skewed.curve.xs[0] - 28.2425976) < 1e-4, `start x (${skewed.curve.xs[0]})`);
  assert.ok(Math.abs(skewed.curve.ys[0] - 14.1980260) < 1e-4, `start y (${skewed.curve.ys[0]})`);
  assert.strictEqual(end.x, 200, 'the target end is its screen x');
  assert.strictEqual(end.y, 60, 'and its screen y, not its model y of 70');
  // WITH A PROJECTION REQUEST the model-space terms come alive: `centreDistance` is the MODEL distance
  // of 110.4, not the screen distance of 186.3, so the same fraction asks for a much shorter push.
  const projected = bezierLink({ source, target, sourceProjection: 0.3, targetProjection: 0.3 });
  assert.strictEqual(projected.drawn, true);
  const modelDistance = Math.hypot(100 - 10, 70 - 6);
  const screenDistance = Math.hypot(200 - 20, 60 - 12);
  assert.ok(screenDistance > modelDistance * 1.6, 'the two distances are far apart');
  const modelDirection = { x: (100 - 10) / modelDistance, y: (70 - 6) / modelDistance };
  const projectedStart = {
    x: projected.curve.xs[0] - source.x, y: projected.curve.ys[0] - source.y,
  };
  assert.ok(Math.abs(
    projectedStart.x * modelDirection.x + projectedStart.y * modelDirection.y
    - Math.max(0.3 * modelDistance - 0.5 * 5, 0),
  ) < 1e-6, 'the floor is measured along the MODEL direction, from the MODEL centre');
  // And the SCREEN distance would have asked for a much longer push, so the check discriminates which
  // distance was used even though it cannot separate the two directions here.
  assert.ok(Math.abs(
    projectedStart.x * modelDirection.x + projectedStart.y * modelDirection.y
    - Math.max(0.3 * screenDistance - 0.5 * 5, 0),
  ) > 20, 'the screen distance would have pushed 20px further');
}
{
  // THE OFFSET IS SCALED BEFORE USE, and `offset * scale` is the ONLY way the two enter -- so three
  // pairs that multiply to the same product must produce byte-identical curves. That is a stronger
  // statement than "a bigger offset bows further" and it pins the multiplication against both dropping
  // `scale` and dividing by it.
  const reference = bezierLink({ offset: 30, scale: 2 }).curve;
  for (const [offset, scale] of [[60, 1], [15, 4], [120, 0.5]]) {
    const other = bezierLink({ offset, scale }).curve;
    assert.deepStrictEqual(other.xs, reference.xs, `offset ${offset} at scale ${scale} matches 30 x 2`);
    assert.deepStrictEqual(other.ys, reference.ys);
  }
  // And halving the product really does change the curve, so the check above is not vacuous.
  assert.notDeepStrictEqual(bezierLink({ offset: 30, scale: 1 }).curve.xs, reference.xs);
  // AN ABSENT OFFSET IS ZERO, not `NaN`. `emitArcLink` degrades to this function with a literal 0, but
  // the ordinary bezier call site passes whatever the link carries -- which may be nothing.
  for (const absent of [undefined, null, 0, '']) {
    const curve = bezierLink({ offset: absent }).curve;
    assert.strictEqual(curve.xs.length, 4, `offset ${absent} draws a plain cubic`);
    assert.ok(Number.isFinite(curve.midpoint), 'and a usable midpoint');
    assert.deepStrictEqual(curve.xs, bezierLink({ offset: 0 }).curve.xs);
  }
  // The scaled offset makes seven points, and the bow really is perpendicular to the link.
  const bowed = bezierLink({ offset: 30, scale: 2 }).curve;
  assert.strictEqual(bowed.xs.length, 7, 'an offset curve keeps both halves');
  assert.ok(bowed.joinFraction > 0 && bowed.joinFraction < 1, 'and reports a real join');

  // THE ORIENTATION IS PASSED THROUGH, and it changes the curve's DEPARTURE DIRECTION -- which is what
  // it is for: a layered layout wants links to leave a node along the layer axis regardless of where the
  // other end is. With `horizontal` the tangent at the source end is level; with no orientation it
  // follows the straight line to the target, whose slope here is 0.6.
  const tangentSlope = (curve) => {
    const a = curveAt(curve.xs, curve.ys, 0);
    const b = curveAt(curve.xs, curve.ys, 0.02);
    return (b.y - a.y) / (b.x - a.x);
  };
  assert.ok(Math.abs(tangentSlope(bezierLink({ orientation: 'horizontal' }).curve)) < 0.2,
    `horizontal leaves level (${tangentSlope(bezierLink({ orientation: 'horizontal' }).curve)})`);
  assert.ok(Math.abs(tangentSlope(bezierLink().curve) - 0.6) < 0.05,
    `and no orientation follows the chord (${tangentSlope(bezierLink().curve)})`);
  assert.notDeepStrictEqual(
    bezierLink({ orientation: 'horizontal' }).curve.xs, bezierLink().curve.xs,
    'so the two are different curves',
  );
  assert.ok(Math.abs(tangentSlope(bezierLink({ orientation: 'vertical' }).curve)) > 2,
    'and vertical leaves much more steeply');
}
{
  // THE PROJECTION FLOOR, which is the whole reason `sourceProjectionFraction` exists: the link must
  // leave its node having travelled at least that far ALONG THE CENTRE-TO-CENTRE DIRECTION, so that a
  // bundle of curves fanning out of one node separates before it starts to bend.
  //
  // The observable is exact and does not restate the code: the emitted endpoint projects onto the
  // direction at exactly `max(fraction * centreDistance - 0.5 * (clippingWidth + 1), 0)`. That one
  // equation carries the fraction, the centre distance, the half, the `+ 1` on the node radius, and the
  // floor -- so each is separately falsifiable.
  const direction = bezierDirection();
  const centreDistance = Math.hypot(200, 120);
  const projectionOf = (over) => {
    const { curve } = bezierLink({ offset: 30, ...over });
    const end = curveEnd(curve);
    return {
      source: curve.xs[0] * direction.x + curve.ys[0] * direction.y,
      target: (200 - end.x) * direction.x + (120 - end.y) * direction.y,
      curve,
    };
  };
  const expected = (fraction, clippingWidth) => Math.max(
    fraction * centreDistance - 0.5 * (clippingWidth + 1), 0,
  );
  // Equal fractions at the default width: both ends land on their floor.
  const even = projectionOf({ sourceProjection: 0.3, targetProjection: 0.3, width: 4 });
  assert.ok(Math.abs(even.source - expected(0.3, 4)) < 1e-6,
    `the source end projects to ${expected(0.3, 4)}, got ${even.source}`);
  assert.ok(Math.abs(even.target - expected(0.3, 4)) < 1e-6, 'and so does the target end');
  // A DIFFERENT CLIPPING WIDTH moves both floors, which is how `nodeRadius = clippingWidth + 1` shows.
  const wide = projectionOf({ sourceProjection: 0.35, targetProjection: 0.35, width: 4, clippingWidth: 12 });
  assert.ok(Math.abs(wide.source - expected(0.35, 12)) < 1e-6,
    `a 12px clipping width gives a floor of ${expected(0.35, 12)}, got ${wide.source}`);
  assert.ok(Math.abs(wide.target - expected(0.35, 12)) < 1e-6);
  assert.ok(Math.abs(wide.source - expected(0.35, 4)) > 3, 'and the two widths really differ');
  // THE TWO FRACTIONS ARE PER-END. With the source asked for 0.3 and the target for almost nothing, the
  // source lands on its floor and the target falls back to its own 45px radius -- which is larger than
  // the floor it was given, so the floor loses. Both halves of that are pinned.
  const lopsided = projectionOf({ sourceProjection: 0.3, targetProjection: 0.02, width: 4 });
  assert.ok(Math.abs(lopsided.source - expected(0.3, 4)) < 1e-6, 'the source still on its floor');
  assert.ok(Math.abs(lopsided.target - 44.29886256921894) < 1e-6,
    `the target on its own outline instead (${lopsided.target})`);
  assert.ok(lopsided.target > expected(0.02, 4) + 40, 'the floor it was given being far smaller');
  // THE FLOOR AT ZERO. A fraction of 0 makes the projection request 0, which switches the whole floor
  // off -- and so does any fraction small enough that the half-radius allowance eats it. Without the
  // `Math.max`, a NEGATIVE request would be a live one, and `0 === minProjection` would no longer
  // short-circuit; the end would be dragged BACKWARDS rather than left on its outline.
  const none = projectionOf({ sourceProjection: 0, targetProjection: 0.3, width: 4 });
  assert.ok(Math.abs(none.source - 19.610755923) < 1e-6,
    `the source falls back to its own 20px outline (${none.source})`);
  assert.ok(Math.abs(none.target - expected(0.3, 4)) < 1e-6, 'while the target keeps its floor');
  // ONE NON-ZERO FRACTION IS ENOUGH to switch the direction vector on -- the guard is an `||`. With an
  // `&&` the direction would be (0, 0) here and the source's floor would divide by zero.
  const onlySource = projectionOf({ sourceProjection: 0.2, targetProjection: 0, width: 4 });
  assert.ok(Math.abs(onlySource.source - expected(0.2, 4)) < 1e-6,
    `a source-only request still works (${onlySource.source})`);
  assert.ok(Number.isFinite(onlySource.curve.midpoint), 'and the curve is finite');

  // THE TWO FRACTIONS TOGETHER MAY NOT EXCEED THE WHOLE LINK, and the rejection is a HIDDEN link rather
  // than nothing -- so the link keeps its identity and its three anchors across the visibility
  // boundary. A pair that just clears the guard is still rejected downstream, because two floors
  // summing to the whole centre distance leave nothing between them; so the guard is an early exit for
  // a case the geometry would reject anyway, and it is the SEQUENCE that is worth pinning here.
  const overshoot = bezierLink({ sourceProjection: 0.7, targetProjection: 0.7, offset: 30 });
  assert.strictEqual(overshoot.drawn, false, 'a sum of 1.4 is rejected');
  assert.deepStrictEqual(overshoot.emitter.kinds(), ['hidden', 'bezier', 'anchor', 'anchor', 'anchor']);
  // Requests that clear it comfortably are drawn, so the guard is not simply always-on.
  assert.strictEqual(
    bezierLink({ sourceProjection: 0.3, targetProjection: 0.3, offset: 30 }).drawn, true,
  );
}
{
  // THE JOIN-DROP DECISION. When the join of a two-cubic curve is unusable against one of its endpoint
  // nodes, that half is spliced away and a single cubic is drawn instead -- and WHICH half goes depends
  // on which end complained. The two cases below are the two answers, and they are told apart by which
  // half of the original curve the survivor traces, not by its endpoints: both halves meet at the join,
  // so the endpoints alone are ambiguous.
  const original = buildBezierControlPoints(0, 0, 200, 120, undefined, 30);
  const fromSource = bezierLink({ sourceProjection: 0.6, targetProjection: 0.3, offset: 30 });
  // `drawn` FIRST. Splicing the wrong half leaves a curve the clip then rejects outright, and the
  // rejection path emits a DEGENERATE curve of four zeroes -- which has the right length and sits at the
  // origin, so it satisfies a length check and a path check against a curve that starts at the origin.
  // Without this the wrong-half mutant walks straight through both.
  assert.strictEqual(fromSource.drawn, true, 'still drawable after the drop');
  const sourceComplains = fromSource.curve;
  assert.strictEqual(sourceComplains.xs.length, 4, 'a half went');
  assert.ok(pathDeviation(sourceComplains, original, 1, 2) < 0.5,
    'the SECOND half survived, so the source end dropped the first');
  assert.ok(pathDeviation(sourceComplains, original, 0, 1) > 10,
    'and it is definitely not the first');
  const fromTarget = bezierLink({ sourceProjection: 0.3, targetProjection: 0.6, offset: 30 });
  assert.strictEqual(fromTarget.drawn, true);
  const targetComplains = fromTarget.curve;
  assert.strictEqual(targetComplains.xs.length, 4);
  assert.ok(pathDeviation(targetComplains, original, 0, 1) < 0.5,
    'the FIRST half survived, so the target end dropped the second');
  assert.ok(pathDeviation(targetComplains, original, 1, 2) > 10);
  // THE TWO TESTS READ THEIR OWN END'S PROJECTION. Here the source is asked for 0.6 and the target for
  // 0.1 -- so only the source's join is unusable. Reading the target's 0.1 instead would find nothing
  // wrong and keep both halves.
  const sourceOnly = bezierLink({ sourceProjection: 0.6, targetProjection: 0.1, offset: 30 });
  assert.strictEqual(sourceOnly.drawn, true);
  assert.strictEqual(sourceOnly.curve.xs.length, 4, 'the source alone is enough to drop a half');
  assert.ok(pathDeviation(sourceOnly.curve, original, 1, 2) < 0.5, 'and it is the first half that went');
  const targetOnlyDrop = bezierLink({ sourceProjection: 0.1, targetProjection: 0.6, offset: 30 });
  assert.strictEqual(targetOnlyDrop.drawn, true);
  assert.strictEqual(targetOnlyDrop.curve.xs.length, 4, 'and the target alone likewise');
  assert.ok(pathDeviation(targetOnlyDrop.curve, original, 0, 1) < 0.5, 'dropping the second half');
  // Moderate requests at both ends keep BOTH halves, so the drop is a real decision rather than
  // something that fires whenever a projection is asked for at all.
  assert.strictEqual(
    bezierLink({ sourceProjection: 0.3, targetProjection: 0.3, offset: 30 }).curve.xs.length, 7,
    'both halves survive a symmetric request',
  );
  // ONLY ONE HALF IS EVER DROPPED. The two tests are chained with `else if`, so a curve whose join
  // offends both ends keeps the second half rather than being spliced twice into nothing. Checked with
  // requests that each individually drop a half.
  const bothComplain = bezierLink({ sourceProjection: 0.5, targetProjection: 0.4, offset: 30 });
  assert.strictEqual(bothComplain.drawn, true, 'still drawable');
  assert.ok(bothComplain.curve.xs.length >= 4, 'and it still has a cubic left');
  // THE DROP ONLY APPLIES TO A SPLIT CURVE. The length test is `7 === xs.length`; on a four-point array
  // `xs[3]` is the curve's own END rather than a join, and splicing three points off a cubic leaves one.
  // The three requests below all make that end unusable, so a test that fired on four points would
  // destroy the curve -- and all three still come back as intact, drawable cubics.
  for (const [sourceProjection, targetProjection] of [[0.3, 0.3], [0.6, 0.3], [0.7, 0.2]]) {
    const plainWithProjection = bezierLink({ sourceProjection, targetProjection });
    assert.strictEqual(plainWithProjection.drawn, true, `${sourceProjection}/${targetProjection} drawn`);
    assert.strictEqual(plainWithProjection.curve.xs.length, 4, 'a plain cubic is left alone');
    assert.ok(Number.isFinite(plainWithProjection.curve.midpoint), 'with a usable midpoint');
    // And it really is the clipped link rather than the degenerate placeholder.
    assert.ok(plainWithProjection.curve.xs[0] > 1, `and a real start (${plainWithProjection.curve.xs[0]})`);
  }
}
{
  // BOTH ARROWHEAD SLOTS, filled from the two ends. The slots are POSITIONAL -- slot 0 is the source and
  // slot 1 the target -- and the existing case emits no arrowheads at all, so nothing pins that.
  const both = bezierLink({ a1: true, a2: true, width: 4, scale: 2, unzoom: 3, colour2: '#00f' });
  assert.deepStrictEqual(both.emitter.kinds(), ['bezier', 'triangle', 'triangle']);
  const heads = both.emitter.of('triangle');
  // THE TIPS ARE AT THE TWO ENDS, each on its own node's outline -- 20 and 45, so they are not
  // interchangeable. Both coordinates are pinned SEPARATELY: a distance from a node at the origin is
  // symmetric in x and y, so it cannot see the two swapped.
  assert.ok(Math.abs(Math.hypot(heads[0].args[4], heads[0].args[5]) - 20) < 1e-4,
    `the source tip is on the source outline (${heads[0].args[4]}, ${heads[0].args[5]})`);
  assert.ok(Math.abs(heads[0].args[4] - 17.149858514250884) < 1e-6, `tip x (${heads[0].args[4]})`);
  assert.ok(Math.abs(heads[0].args[5] - 10.289915108550531) < 1e-6, `tip y (${heads[0].args[5]})`);
  assert.ok(heads[0].args[4] > heads[0].args[5] + 5, 'and x and y are genuinely different numbers');
  assert.ok(Math.abs(Math.hypot(heads[1].args[4] - 200, heads[1].args[5] - 120) - 45) < 1e-4,
    'and the target tip on the target\'s');
  assert.ok(Math.abs(heads[1].args[4] - 161.4128183429355) < 1e-6, 'target tip x');
  assert.ok(Math.abs(heads[1].args[5] - 96.8476910057613) < 1e-6, 'target tip y');

  // THE ARROWHEAD'S OWN CIRCLE IS SIZED FROM `ARROW_AXIS_RATIO * arrowLength(width, scale, unzoom)`,
  // and the observable is exact: the curve's endpoint sits on that circle about the tip, so the GAP is
  // `max(axis - nodeRadius, 2/3 * axis)` -- the same rule the geometry module applies. Checked against
  // the real `arrowLength`, with `scale` of 2 against `unzoom` of 3 so its second and third arguments
  // are distinguishable, and a node radius of `width + 1 = 5`.
  const axis = ARROW_AXIS_RATIO * arrowLength(4, 2, 3, 'normal');
  const expectedGap = Math.max(axis - 5, (2 * axis) / 3);
  const sourceGap = Math.hypot(both.curve.xs[0] - heads[0].args[4], both.curve.ys[0] - heads[0].args[5]);
  assert.ok(Math.abs(sourceGap - expectedGap) < 1e-6,
    `the source head gets ${expectedGap} of curve, got ${sourceGap}`);
  const targetTail = curveEnd(both.curve);
  const targetGap = Math.hypot(targetTail.x - heads[1].args[4], targetTail.y - heads[1].args[5]);
  assert.ok(Math.abs(targetGap - expectedGap) < 1e-6, 'and so does the target head');
  // Dropping the ratio would ask for 15% more, and reading `unzoom` as the scale would ask for a
  // different amount again -- both far outside the tolerance above.
  assert.ok(Math.abs(arrowLength(4, 2, 3, 'normal') - axis) > 5, 'the ratio is a real reduction');
  assert.ok(Math.abs(arrowLength(4, 3, 2, 'normal') - arrowLength(4, 2, 3, 'normal')) > 5,
    'and the two argument slots are not interchangeable');
  // Their ids, colours and shape. `LinkShape.Bezier`, not `Line`: a renderer positions a head
  // differently depending on the body it terminates.
  assert.ok(heads[0].args[10].endsWith('a1'));
  assert.ok(heads[1].args[10].endsWith('a2'));
  assert.strictEqual(heads[0].args[6], '#f00');
  assert.strictEqual(heads[1].args[6], '#00f', 'the target head takes the second colour');
  assert.strictEqual(heads[0].args[12], heads[1].args[12], 'both are the same shape');
  assert.notStrictEqual(heads[0].args[12], LinkShape.Line, 'and it is not the straight-link shape');
  assert.strictEqual(heads[0].args[12], LinkShape.Bezier);
  // A single-colour link gives both heads that colour, via the `colour2 || colour` fallback.
  const single = bezierLink({ a1: true, a2: true, width: 4, scale: 2, unzoom: 3 });
  assert.strictEqual(single.emitter.of('triangle')[1].args[6], '#f00');
  // THE ANGLES POINT OUT OF THEIR OWN NODES, so they are roughly opposite. Recovered from the triangle
  // the same way as for the straight emitter, and each is checked against the curve's own tangent at
  // that end rather than against a transcribed number.
  const angleAt = triangle => Math.atan2(
    triangle.args[5] - (triangle.args[1] + triangle.args[3]) / 2,
    triangle.args[4] - (triangle.args[0] + triangle.args[2]) / 2,
  );
  const link = Math.atan2(120, 200);
  assert.ok(Math.abs(Math.abs(angleAt(heads[0]) - link) - Math.PI) < 0.2,
    `the source head points back out of the source (${angleAt(heads[0])})`);
  assert.ok(Math.abs(angleAt(heads[1]) - link) < 0.2,
    `and the target head along the link (${angleAt(heads[1])})`);
  // ONE ARROWHEAD FILLS ONE SLOT, and it is the slot for its own end. With only a target arrow the
  // single triangle carries the `a2` suffix, so the guards read their own slot.
  const targetOnly = bezierLink({ a2: true, width: 4, scale: 2, unzoom: 3 });
  assert.deepStrictEqual(targetOnly.emitter.kinds(), ['bezier', 'triangle']);
  assert.ok(targetOnly.emitter.of('triangle')[0].args[10].endsWith('a2'), 'the target slot');
  const sourceOnly = bezierLink({ a1: true, width: 4, scale: 2, unzoom: 3 });
  assert.ok(sourceOnly.emitter.of('triangle')[0].args[10].endsWith('a1'), 'and the source slot');
  // THE ARROWHEAD RESERVES CURVE, and `emitArrows` of false gives that space back -- the halo pass wants
  // the body clipped to the same span, but the halo is drawn under the real link's head rather than
  // under one of its own. So the space is reserved only when a head is actually going to be drawn.
  const suppressed = bezierLink({ a1: true, a2: true, width: 4, scale: 2, unzoom: 3, emitArrows: false });
  assert.deepStrictEqual(suppressed.emitter.kinds(), ['bezier'], 'no heads');
  assert.ok(Math.abs(suppressed.curve.xs[0] - bezierLink({ width: 4 }).curve.xs[0]) < 1e-9,
    'and the curve reaches the outline as though there were none');
  assert.ok(both.curve.xs[0] > suppressed.curve.xs[0] + 20,
    `while the armed curve starts well short of it (${both.curve.xs[0]})`);
  // THE PRE-CLIP TRIM IS TOLD THERE ARE NO ARROWHEADS, always. `trimLinkEnds` reserves room for the
  // heads it is told about, scaled up again when both ends are armed -- and on a short link that
  // reservation is what decides visibility. Told the truth, the 25px link below would be suppressed;
  // told `false, false`, it is drawn and the arrowhead geometry gets its own say afterwards. So the two
  // decisions are deliberately not stacked, and this is the length at which that shows.
  const short = bezierLink({
    source: nodeAt(0, 0, { _c: 2, b: '#000', c: '#fff' }),
    target: nodeAt(25, 0, { _c: 2, b: '#000', c: '#fff' }),
    a1: true, a2: true, width: 2,
  });
  assert.strictEqual(short.drawn, true, 'a 25px link with two heads is drawn');
  assert.deepStrictEqual(short.emitter.kinds(), ['bezier', 'triangle', 'triangle']);
  // Shorter still and the arrowhead geometry rejects it -- so the link is genuinely near the limit and
  // the case above is not simply a comfortable one.
  assert.strictEqual(bezierLink({
    source: nodeAt(0, 0, { _c: 2, b: '#000', c: '#fff' }),
    target: nodeAt(20, 0, { _c: 2, b: '#000', c: '#fff' }),
    a1: true, a2: true, width: 2,
  }).drawn, false, 'at 20px there is no room for the heads');
}
{
  // FIVE DECISIONS THAT ONLY SHOW ON A LINK NEAR ITS VISIBILITY LIMIT. Each one is a boundary that a
  // comfortable fixture cannot reach, and each was found by a mutant that survived everything above.
  // They are grouped because they share the same shape of fixture: a 25px link between tiny nodes, where
  // every allowance is a large fraction of the whole.
  const tiny = (x, y, over = {}) => nodeAt(x, y, { _c: 1, b: '#000', c: '#fff', ...over });

  // 1. THE PRE-CLIP TRIM USES THE CLIPPING WIDTH. It only matters for a node with BOX clip shapes,
  //    because a bare radius trims by `radius / length` with no band involved. Here both nodes carry
  //    boxes longer than the link, and a 40px clipping band leaves nothing: the link is suppressed. Read
  //    as the drawn width instead, the same link is comfortably visible.
  const boxedSource = tiny(0, 0, { _cl: [{ x1: -30, y1: -8, x2: 30, y2: 8 }] });
  const boxedTarget = tiny(25, 30, { _cl: [{ x1: -60, y1: -3, x2: 60, y2: 3 }] });
  assert.strictEqual(
    bezierLink({ source: boxedSource, target: boxedTarget, width: 2, clippingWidth: 40, a1: true, a2: true }).drawn,
    false, 'a 40px clipping band across two long boxes leaves nothing',
  );
  assert.strictEqual(
    bezierLink({ source: boxedSource, target: boxedTarget, width: 2, clippingWidth: 2, a1: true, a2: true }).drawn,
    true, 'while a 2px one is fine -- so the clipping width, not the drawn width, decides',
  );

  // 2. THE PRE-CLIP TRIM IS TOLD THERE ARE NO ARROWHEADS. Told the truth it would reserve
  //    `1.5 x ARROW_AXIS_RATIO x arrowLength` for the pair and suppress this link; the arrowhead
  //    geometry downstream makes its own, less pessimistic, decision and keeps it.
  assert.strictEqual(
    bezierLink({ source: tiny(0, 0), target: tiny(25, 0), width: 2, clippingWidth: 12, a1: true, a2: true }).drawn,
    true, 'a 25px link clipped as 12px still fits two heads',
  );

  // 3. THE PROJECTION SUM GUARD IS STRICT. Two fractions of 0.5 sum to exactly 1 and ARE allowed --
  //    which is precisely the case a symmetric fan of two produces, so `>= 1` would suppress the
  //    commonest fanned pair in a chart. (On roomier fixtures the geometry rejects such a pair anyway,
  //    which is why this needs a link whose own clipping is negligible.)
  assert.strictEqual(
    bezierLink({
      source: tiny(0, 0), target: tiny(25, 0), width: 2, clippingWidth: 40,
      a1: true, a2: true, sourceProjection: 0.5, targetProjection: 0.5,
    }).drawn,
    true, 'exactly 1 between them is allowed',
  );
  // 4. AND IT IS THEIR SUM. A source fraction of 1 against a target fraction of 0.2 sums to 1.2 and is
  //    rejected -- while their DIFFERENCE is 0.8, which would have passed.
  assert.strictEqual(
    bezierLink({
      source: tiny(0, 0), target: tiny(25, 0), width: 2, clippingWidth: 12, offset: 200,
      sourceProjection: 1, targetProjection: 0.2,
    }).drawn,
    false, 'a sum of 1.2 is rejected though the difference is 0.8',
  );

  // 5. THE SOURCE PROJECTION IS FLOORED AT ZERO. With no projection requested the subtraction of half
  //    the node radius would make the request NEGATIVE -- and a negative request is not zero: it stops
  //    `clipFractionWithProjectionLimit` short-circuiting, and with the direction vector also zero the
  //    projection term becomes a division by zero. The floor is what keeps that off. Only visible on a
  //    link short enough that half a node radius is a meaningful fraction of it, and bowed enough that
  //    the curve leaves the node twice.
  const floored = bezierLink({ source: tiny(0, 0), target: tiny(25, -80), width: 1, offset: 30 });
  assert.strictEqual(floored.drawn, true);
  assert.strictEqual(floored.curve.xs.length, 7);
  assert.ok(Math.abs(floored.curve.xs[0] - -0.24776088716042127) < 1e-9,
    `the floored request leaves the start here (${floored.curve.xs[0]})`);
  assert.ok(Math.abs(floored.curve.ys[0] - -0.9688212130179031) < 1e-9, 'and here in y');
  assert.ok(Math.abs(floored.curve.joinFraction - 0.5) < 1e-9,
    `with a symmetric join (${floored.curve.joinFraction})`);

  // 6. THE HALF-DROP TEST IS FOR SEVEN-POINT CURVES ONLY, and on a four-point one it is a no-op rather
  //    than a disaster -- so the only trace it leaves when mis-targeted is a shifted MIDPOINT, from a
  //    half that should have been dropped before the clip and instead collapsed after it. About a
  //    thousandth of the curve, which is why nothing looser than an exact pin catches it.
  const dropped = bezierLink({
    source: tiny(0, 0), target: tiny(25, 0), width: 1, offset: 80, targetProjection: 0.8,
  });
  assert.strictEqual(dropped.drawn, true);
  assert.strictEqual(dropped.curve.xs.length, 4, 'one half left');
  assert.ok(Math.abs(dropped.curve.midpoint - 0.5779912465739656) < 1e-9,
    `dropped before the clip, not collapsed after it (${dropped.curve.midpoint})`);
}
{
  // TIGHT MODE ON THE BEZIER PATH goes through `tightModeInset`, which returns the node radius --
  // `clippingWidth + 1` -- rather than the quarter-width the straight emitter uses. So the two emitters
  // inset by different amounts, and each is pinned against its own formula.
  const loose = bezierLink({ width: 4 }).curve;
  const tight = bezierLink({ width: 4, tight: true }).curve;
  assert.ok(tight.xs[0] < loose.xs[0] - 4, `the source end reaches inside the node (${tight.xs[0]})`);
  assert.ok(curveEnd(tight).x > curveEnd(loose).x + 4, 'and so does the target end');
  // A wider clipping width insets further, which is how the `clippingWidth + 1` shows here.
  const wide = bezierLink({ width: 4, clippingWidth: 12, tight: true }).curve;
  assert.ok(wide.xs[0] < tight.xs[0] - 5, `a 12px clip insets further (${wide.xs[0]})`);
  // AN ARROWHEAD AT ONE END SUPPRESSES THE INSET AT THAT END ONLY. The head already occupies the space.
  const armed = bezierLink({ width: 4, tight: true, a1: true }).curve;
  const armedLoose = bezierLink({ width: 4, a1: true }).curve;
  assert.ok(armed.xs[0] > loose.xs[0], 'the source end is pulled back for the head, not pushed in');
  // EXACTLY where it would be without tight mode at all, which is the statement that the inset was
  // suppressed rather than merely outweighed. `tightModeInset` is handed `hasSourceArrow` for the source
  // end; handed `hasTargetArrow` instead it would inset an armed end and leave an unarmed one alone.
  assert.ok(Math.abs(armed.xs[0] - armedLoose.xs[0]) < 1e-9,
    `no inset at the armed end (${armed.xs[0]} vs ${armedLoose.xs[0]})`);
  assert.ok(Math.abs(armed.ys[0] - armedLoose.ys[0]) < 1e-9);
  assert.ok(Math.abs(curveEnd(armed).x - curveEnd(tight).x) < 1e-9,
    'while the target end is inset exactly as before');
  // A node that paints nothing gets no inset even under tight, so the two nodes are read separately.
  const blank = { b: undefined, c: undefined };
  const half = bezierLink({
    width: 4, tight: true, source: bezierSource(blank),
  }).curve;
  assert.ok(Math.abs(half.xs[0] - loose.xs[0]) < 1e-9, 'the unpainted source is not inset');
  assert.ok(Math.abs(curveEnd(half).x - curveEnd(tight).x) < 1e-9, 'and the painted target still is');
}
{
  // THE LABEL ANCHORS ON A SPLIT CURVE. `placeBezierAnchors` is handed an end parameter of 1 for a plain
  // cubic and 2 for a split one, plus the curve's own midpoint -- and the three label fractions are
  // remapped THROUGH that midpoint, so the middle label sits at the visual centre rather than at half
  // the parameter. On a plain cubic the two end parameters are close enough to be interchangeable; on a
  // split curve they are not.
  const label = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: true, t2: true } };
  const { curve, emitter } = bezierLink({ offset: 30, label });
  assert.strictEqual(curve.xs.length, 7, 'a split curve');
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[4]), [0, 1, 2]);
  // Each anchor is the curve evaluated at the remapped fraction, using the real `remapThroughMidpoint`
  // as the reference -- so this pins the end parameter, the midpoint and the fraction table together
  // without restating the remap.
  for (const [key, slot] of [['t', 0], ['t1', 1], ['t2', 2]]) {
    const parameter = remapThroughMidpoint(2, curve.midpoint, LABEL_FRACTIONS[key]);
    const point = curveAt(curve.xs, curve.ys, parameter);
    assert.ok(Math.abs(emitter.of('anchor')[slot].args[1] - point.x) < 1e-9,
      `${key} sits at parameter ${parameter} (${emitter.of('anchor')[slot].args[1]} vs ${point.x})`);
    assert.ok(Math.abs(emitter.of('anchor')[slot].args[2] - point.y) < 1e-9, `${key} in y`);
  }
  // THE MIDDLE LABEL IS AT THE VISUAL MIDDLE, which on this asymmetric curve is NOT parameter 1.
  assert.ok(Math.abs(curve.midpoint - 1) > 1e-3, `the midpoint is off the join (${curve.midpoint})`);
  const midpoint = curveAt(curve.xs, curve.ys, curve.midpoint);
  assert.ok(Math.abs(label.pos.t.lx - midpoint.x) < 1e-9, 'and `t` is on it');
  // A PLAIN CUBIC TAKES AN END PARAMETER OF 1, so the same fractions land at different places -- and an
  // end parameter of 2 on a four-point array would evaluate past the end of it.
  const plainLabel = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: true, t2: true } };
  const plain = bezierLink({ label: plainLabel });
  for (const [key, slot] of [['t', 0], ['t1', 1], ['t2', 2]]) {
    const parameter = remapThroughMidpoint(1, plain.curve.midpoint, LABEL_FRACTIONS[key]);
    const point = curveAt(plain.curve.xs, plain.curve.ys, parameter);
    assert.ok(Math.abs(plain.emitter.of('anchor')[slot].args[1] - point.x) < 1e-9, `plain ${key} in x`);
    assert.ok(Math.abs(plain.emitter.of('anchor')[slot].args[2] - point.y) < 1e-9, `plain ${key} in y`);
  }
  assert.ok(Number.isFinite(plainLabel.pos.t2.lx), 'and nothing evaluated off the end of the array');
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
// arcLinkRendering.js -- the same emitter on fixtures that can DISCRIMINATE
//
// Everything above uses a HORIZONTAL link between EQUAL radii at scale 1 and unzoom 1, with no
// arrowhead on one end only, no tight mode, no open combo, no fractional bounds and no label. That
// fixture cannot see: `scale` (it is 1), `unzoom` (it is 1, and interchangeable with scale in
// `arrowLength`), the difference between the source and target node radii, `x` versus `y` anywhere,
// or any of the four inset passes. What follows is the same emitter driven from a DIAGONAL link
// between nodes of DIFFERENT radii at a NON-UNIT scale with a NON-UNIT unzoom.
// ==================================================================================================

/**
 * The arc emitter with the two trailing arguments the helper above does not reach: `emitArrows` and
 * `clippingWidth`. Both are what the halo pass varies, and neither is observable through the shorter
 * form -- the halo tests below assert them indirectly, and these assert them head on.
 */
const arcWide = (source, target, over = {}) => {
  const emitter = recordingEmitter();
  const view = over.viewOptions || viewOptions();
  const settings = {
    id: 'A', a1: false, a2: false, minSource: 0, minTarget: 0, offset: 30,
    colour: '#f00', colour2: undefined, width: 2, scale: 1, lineStyle: 'solid',
    selected: false, label: undefined, options: options(), emitArrows: true, ...over,
  };
  const clippingWidth = over.clippingWidth === undefined ? settings.width : over.clippingWidth;
  const drawn = emitArcLink(
    emitter, settings.id, source, target, settings.a1, settings.a2,
    settings.minSource, settings.minTarget, settings.offset,
    settings.colour, settings.colour2, settings.width, settings.scale, settings.lineStyle,
    settings.selected, undefined, settings.label, view, settings.options,
    settings.emitArrows, clippingWidth,
  );
  const arcCall = emitter.of('arc')[0];
  const shape = arcCall && {
    cx: arcCall.args[0], cy: arcCall.args[1], r: arcCall.args[2],
    start: arcCall.args[3], end: arcCall.args[4], offset: arcCall.args[11],
  };
  return { emitter, drawn, shape, view };
};

/** The general arc fixture: diagonal, unequal radii. */
const diagSource = (over = {}) => nodeAt(0, 0, { _c: 18, ...over });
const diagTarget = (over = {}) => nodeAt(160, 120, { _c: 40, ...over });
/** The same, with radii small enough that trimming is negligible and the fractional bounds bind. */
const thinSource = () => nodeAt(0, 0, { _c: 1 });
const thinTarget = () => nodeAt(160, 120, { _c: 1 });

{
  // THE SAGITTA IS SCALED. `off` is in unscaled pixels and `scale` is the chart's zoom, so a link's bow
  // grows with the zoom the same way its length does. Every fixture above uses scale 1, where the
  // multiplication is invisible. Here the chord is 200 and the offset 30 at scale 2, so the sagitta is
  // 60 and the radius follows from the intersecting-chords relation on THAT.
  const { drawn, shape } = arcWide(diagSource(), diagTarget(), { offset: 30, scale: 2 });
  assert.strictEqual(drawn, true);
  const expected = (200 * 200 / 4 + 60 * 60) / (2 * 60);
  assert.ok(Math.abs(shape.r - expected) < 1e-9, `radius from the SCALED sagitta (${shape.r})`);
  // THE ENDPOINTS COME FROM `_sx`/`_sy`, THE SCREEN POSITION, NOT `x`/`y`. Mixing the two would clip a
  // link to a stale position mid-animation. Shown by a target whose model y is nowhere near its screen
  // y: the emitted arc must be byte-identical to the one from a target where the two agree.
  const stale = diagTarget();
  stale.y = -9999;
  const staleShape = arcWide(diagSource(), stale, { offset: 30, scale: 2 }).shape;
  assert.deepStrictEqual(staleShape, shape, 'the model position does not reach the geometry');
}
{
  // TWO DISTINCT NODES AT ONE POINT are not a self link -- the test is identity -- so the chord is zero,
  // floored by `MIN_CHORD_SQUARED`, and the two endpoint angles come out EXACTLY EQUAL. That makes this
  // the only fixture that can see two things: the full-turn lift is applied on `>` and not `>=`, so an
  // already-ordered pair is left alone rather than lifted into a whole extra circle; and the emptiness
  // test is `>=` and not `>`, so a zero-length sweep is rejected rather than drawn.
  const { drawn, emitter } = arcWide(nodeAt(50, 50, { _c: 5 }), nodeAt(50, 50, { _c: 5 }), { offset: 30 });
  assert.strictEqual(drawn, false, 'a zero-length sweep is nothing to draw');
  assert.deepStrictEqual(emitter.kinds(), ['hidden', 'arc', 'anchor', 'anchor', 'anchor'],
    'and the hidden placeholder goes out instead');
  // THE FIRST EMPTINESS TEST HAS TO BE THE ONE THAT CATCHES IT, and on this fixture alone the second
  // cannot stand in. The module note says the apparent `0/0` in `anglePerPixel` is unreachable "because
  // the sweep is guaranteed non-zero by the check above it" -- so a zero-length sweep that reaches the
  // open-combo inset divides zero by zero, and the NaN then defeats the second test's own comparison and
  // an arc goes out with a NaN bound. Same zero chord, plus tight mode and an open-combo source.
  const combo = arcWide(
    nodeAt(50, 50, { _c: 5, _combo: { open: true }, oc: { bw: 7 } }), nodeAt(50, 50, { _c: 5 }),
    { offset: 30, options: options({ tight: true }) },
  );
  assert.strictEqual(combo.drawn, false, 'rejected before the inset arithmetic can produce a NaN');
  assert.deepStrictEqual(combo.emitter.kinds(), ['hidden', 'arc', 'anchor', 'anchor', 'anchor']);
}
{
  // THE SLOW-PATH THRESHOLD IS 1e5, and the fixture above uses an offset of 1e-7 whose radius is around
  // 1e14 -- nine orders past the threshold, so it would still degrade at almost any threshold. These two
  // straddle it: with a 200px chord an offset of 0.05 gives a radius a hair OVER 1e5 and 0.050001 a hair
  // under.
  const source = nodeAt(0, 0, { _c: 20 });
  const target = nodeAt(200, 0, { _c: 20 });
  assert.deepStrictEqual(arcWide(source, target, { offset: 0.05 }).emitter.kinds(), ['line'],
    'radius just over 1e5, so a line');
  assert.deepStrictEqual(arcWide(source, target, { offset: 0.050001 }).emitter.kinds(), ['arc'],
    'and just under it, so an arc -- which is what puts the fixture on the threshold');
  // THE STRAIGHT FALLBACK PASSES A ZERO OFFSET, NOT THE LINK'S. A radius over 1e5 is also reached from
  // the other direction, by an offset so LARGE the circle is enormous, and there the difference shows:
  // handing the offset on would bow the fallback line by 300000px. The 1e-7 fixture cannot see this,
  // because an offset of 1e-7 bows nothing either way.
  const wide = arcWide(source, target, { offset: 3e5 });
  assert.deepStrictEqual(wide.emitter.kinds(), ['line']);
  const flat = straight(source, target, { offset: 0 });
  assert.deepStrictEqual(wide.emitter.of('line')[0].args.slice(0, 4),
    flat.emitter.of('line')[0].args.slice(0, 4),
    'the fallback line is the unbowed one, so the offset did not travel with it');
}
{
  // THE FRACTIONAL BOUNDS. `b1`/`b2` are the caller's request to draw only part of the arc, applied as
  // fractions of the UNTRIMMED sweep, and the two are NOT symmetric: the source fraction moves the
  // start forward and the target fraction pulls the end back. Asserted with the two DIFFERENT, since
  // equal fractions cannot tell one from the other, and against a bare run of the same link so the
  // fractions are measured against the sweep they are fractions of. Node radii of 1 keep the trims
  // small enough that the fractional bounds are what bind.
  const bare = arcWide(thinSource(), thinTarget(), { offset: 30 }).shape;
  const part = arcWide(thinSource(), thinTarget(), { offset: 30, minSource: 0.2, minTarget: 0.4 }).shape;
  const sweep = bare.end - bare.start;
  assert.ok(Math.abs((part.start - bare.start) / sweep - 0.2) < 0.01,
    `the start moved 20% in (${(part.start - bare.start) / sweep})`);
  assert.ok(Math.abs((bare.end - part.end) / sweep - 0.4) < 0.01,
    `and the end pulled back 40% (${(bare.end - part.end) / sweep})`);
}
{
  // THE VISIBILITY TEST IS A CONJUNCTION: the arc must escape BOTH nodes. The fixture above buries the
  // arc in two nodes at once, where `&&` and `||` agree. Here ONE node swallows both endpoints and the
  // other does not, which is the only configuration that can tell them apart.
  assert.strictEqual(arcWide(nodeAt(0, 0, { _c: 500 }), diagTarget(), { offset: 30 }).drawn, false,
    'the source swallows the whole arc, and the target being clear does not save it');
  assert.strictEqual(arcWide(diagSource(), nodeAt(160, 120, { _c: 500 }), { offset: 30 }).drawn, false,
    'and the mirror');
}
{
  // THE TARGET TRIM IS BOUNDED BELOW BY THE ALREADY-TRIMMED START, not by the original sweep start. So a
  // node that covers the arc's BEGINNING cannot also be picked up as a candidate for its END. Built
  // explicitly: the source's radius of 40 pushes the start forward to about -1.290, and the target
  // carries an extra clip circle sitting at about -1.405 -- inside the original sweep, behind the trimmed
  // start. Taking that as the end's candidate would pull the end back past the start and collapse the
  // link.
  const plain = arcWide(nodeAt(0, 0, { _c: 40 }), thinTarget(), { offset: 30 });
  assert.strictEqual(plain.drawn, true);
  const behind = onArc(plain.shape, -1.4047042128516969);
  const target = nodeAt(160, 120, {
    _c: 1, _cl: [{ cx: behind.x - 160, cy: behind.y - 120, r: 3 }],
  });
  const trapped = arcWide(nodeAt(0, 0, { _c: 40 }), target, { offset: 30 });
  assert.ok(-1.4047042128516969 < plain.shape.start,
    'the extra shape really is behind the trimmed start, which is what makes the fixture load-bearing');
  assert.strictEqual(trapped.drawn, true, 'the link survives the shape behind its own start');
  assert.ok(Math.abs(trapped.shape.end - plain.shape.end) < 1e-12,
    `and its end is untouched (${trapped.shape.end} vs ${plain.shape.end})`);
}
{
  // THE ARROWHEAD ALLOWANCE, in full. It is `0.9 * ARROW_AXIS_RATIO * arrowLength(width, scale, unzoom,
  // arrows) / radius`, and every part of that is checked at once by comparing the drawn start against a
  // bare run. `scale` is 2 and `unzoom` is 3 so the two are NOT interchangeable in `arrowLength`, which
  // is where the existing self-link fixture (scale 1, unzoom 1) cannot help.
  const view = { unzoom: 3 };
  const bare = arcWide(diagSource(), diagTarget(), { offset: 30, scale: 2, viewOptions: { unzoom: 3 } });
  const armed = arcWide(diagSource(), diagTarget(), {
    offset: 30, scale: 2, a1: true, viewOptions: view,
  });
  const expected = (0.9 * ARROW_AXIS_RATIO * arrowLength(2, 2, 3, options().arrows)) / bare.shape.r;
  assert.ok(Math.abs((armed.shape.start - bare.shape.start) - expected) < 1e-12,
    `the source end backed off by the arrowhead's angular allowance (${armed.shape.start - bare.shape.start} vs ${expected})`);
  // ONE ARROWHEAD IS ENOUGH TO COMPUTE IT. The guard is `hasSourceArrow || hasTargetArrow`, and the
  // fixture above has both -- where `&&` agrees. A source arrow alone must still produce an allowance,
  // and the target end must be untouched by it.
  assert.ok(Math.abs(armed.shape.end - bare.shape.end) < 1e-12,
    'and the far end, which has no arrowhead, did not move');
}
{
  // TIGHT MODE RE-MEASURES THE ALLOWANCE AGAINST THE CLIPPING WIDTH rather than the drawn width, and it
  // does so only when tight is on AND at least one end has no arrowhead AND at least one node draws a
  // border or a fill. Three conjuncts, so three fixtures, each holding the other two fixed. `clippingWidth`
  // is 30 against a drawn width of 2 so the re-measure is impossible to miss.
  const tightOptions = options({ tight: true });
  const thin = arcWide(diagSource(), diagTarget(), { a1: true, options: tightOptions, clippingWidth: 2 });
  const fat = arcWide(diagSource(), diagTarget(), { a1: true, options: tightOptions, clippingWidth: 30 });
  assert.ok(Math.abs(fat.shape.start - thin.shape.start) > 0.1,
    `the clipping width, not the drawn width, sets the allowance (${fat.shape.start} vs ${thin.shape.start})`);
  // NOT TIGHT: the clipping width must not reach the allowance at all.
  const looseThin = arcWide(diagSource(), diagTarget(), { a1: true, clippingWidth: 2 });
  const looseFat = arcWide(diagSource(), diagTarget(), { a1: true, clippingWidth: 30 });
  assert.deepStrictEqual(looseFat.shape, looseThin.shape, 'without tight mode the clipping width is inert');
  // BOTH ENDS ARROWHEADED: the inner test is `!hasSourceArrow || !hasTargetArrow`, so two arrowheads
  // means no re-measure even in tight mode.
  const bothThin = arcWide(diagSource(), diagTarget(), {
    a1: true, a2: true, options: tightOptions, clippingWidth: 2,
  });
  const bothFat = arcWide(diagSource(), diagTarget(), {
    a1: true, a2: true, options: tightOptions, clippingWidth: 30,
  });
  assert.deepStrictEqual(bothFat.shape, bothThin.shape,
    'with an arrowhead at each end the clipping width is inert again');
  // ONE NODE DRAWING A BORDER OR FILL IS ENOUGH -- the test is `||` over the two nodes. The target here
  // has neither, so only the source qualifies, and the re-measure must still happen.
  const oneSided = arcWide(diagSource(), diagTarget({ b: undefined, c: undefined }), {
    a1: true, options: tightOptions, clippingWidth: 30,
  });
  assert.ok(Math.abs(oneSided.shape.start - fat.shape.start) < 1e-12,
    'the source alone qualifies, so the allowance is the re-measured one');
}
{
  // THE TIGHT NON-ARROWHEADED INSET, `-0.25` of the arrowhead allowance. Negative, so it moves the sweep
  // OUTWARD: with nothing occupying the space at the node's edge, tight routing wants the arc to reach a
  // little further in. It only exists when there IS an allowance to take a quarter of, which means
  // exactly one arrowhead, so the two ends need separate fixtures.
  const tightOptions = options({ tight: true });
  const allowance = (arm) => (0.9 * ARROW_AXIS_RATIO * arrowLength(2, 1, 1, options().arrows)) / arm.shape.r;
  const sourceArmed = arcWide(diagSource(), diagTarget(), { a1: true });
  const sourceArmedTight = arcWide(diagSource(), diagTarget(), { a1: true, options: tightOptions });
  assert.ok(Math.abs((sourceArmedTight.shape.end - sourceArmed.shape.end)
    - 0.25 * allowance(sourceArmed)) < 1e-12,
    `the un-arrowheaded TARGET end moved outward by a quarter allowance (${sourceArmedTight.shape.end - sourceArmed.shape.end})`);
  const targetArmed = arcWide(diagSource(), diagTarget(), { a2: true });
  const targetArmedTight = arcWide(diagSource(), diagTarget(), { a2: true, options: tightOptions });
  assert.ok(Math.abs((targetArmedTight.shape.start - targetArmed.shape.start)
    + 0.25 * allowance(targetArmed)) < 1e-12,
    `and the un-arrowheaded SOURCE end likewise (${targetArmedTight.shape.start - targetArmed.shape.start})`);
  // Outward, not inward: the drawn sweep in tight mode is LONGER at the end without a head.
  assert.ok(sourceArmedTight.shape.end > sourceArmed.shape.end, 'a wider sweep, not a narrower one');
  assert.ok(targetArmedTight.shape.start < targetArmed.shape.start);
}
{
  // AN OPEN COMBO AT AN UN-ARROWHEADED END backs the sweep off by its BORDER WIDTH -- a distance, turned
  // into an angle by `anglePerPixel`, which is `1 / radius` written the long way. An open combo draws no
  // border or fill as far as `nodeDrawsBorderOrFill` is concerned, so this is the other arm of the same
  // else-if chain and nothing above reaches it at all.
  const tightOptions = options({ tight: true });
  const plainSource = arcWide(diagSource(), diagTarget(), { a2: true });
  const comboSource = arcWide(
    diagSource({ _combo: { open: true }, oc: { bw: 7 } }), diagTarget(),
    { a2: true, options: tightOptions },
  );
  assert.ok(Math.abs((comboSource.shape.start - plainSource.shape.start) + 7 / plainSource.shape.r) < 1e-12,
    `seven pixels of border, as an angle at the arc's radius (${comboSource.shape.start - plainSource.shape.start})`);
  // A COMBO WITH NO EXPLICIT BORDER WIDTH falls back to the shared default of 1, NOT to zero. The module
  // note records that the artifact's expression collapsed to 0 through a masked binding and that the
  // constant is used here instead; a fallback of 0 would leave the sweep exactly where it was.
  const defaultCombo = arcWide(
    diagSource({ _combo: { open: true }, oc: {} }), diagTarget(),
    { a2: true, options: tightOptions },
  );
  assert.ok(Math.abs((defaultCombo.shape.start - plainSource.shape.start) + 1 / plainSource.shape.r) < 1e-12,
    `one pixel, from the default open-combo style (${defaultCombo.shape.start - plainSource.shape.start})`);
  // AND THE TARGET END GOES THE OTHER WAY, which is what makes the combo inset a widening at both ends
  // rather than a rotation of the whole sweep.
  const plainTarget = arcWide(diagSource(), diagTarget(), { a1: true });
  const comboTarget = arcWide(
    diagSource(), diagTarget({ _combo: { open: true }, oc: { bw: 7 } }),
    { a1: true, options: tightOptions },
  );
  assert.ok(Math.abs((comboTarget.shape.end - plainTarget.shape.end) - 7 / plainTarget.shape.r) < 1e-12,
    `the target end widens by the same angle (${comboTarget.shape.end - plainTarget.shape.end})`);
}
{
  // THE SECOND EMPTINESS TEST, after the insets. Two arrowheads on a very short arc eat more of the sweep
  // than there is, and the result must be the hidden placeholder rather than an arc drawn backwards. The
  // first test cannot cover this: the sweep was non-empty when it ran.
  // The sweep has to be NON-EMPTY when the first test runs and empty by the time the second does, or the
  // first stands in for it and the second's removal is invisible: a 12px chord with a 6px offset gives a
  // radius of 6 and a sweep of about a half turn, while a 40px-wide link's arrowhead allowance at that
  // radius is over ten radians.
  const short = arcWide(nodeAt(0, 0, { _c: 1 }), nodeAt(12, 0, { _c: 1 }), {
    a1: true, a2: true, offset: 6, width: 40,
  });
  assert.strictEqual(short.drawn, false, 'the arrowheads consumed the whole sweep');
  assert.deepStrictEqual(short.emitter.kinds(),
    ['hidden', 'arc', 'triangle', 'triangle', 'anchor', 'anchor', 'anchor'],
    'so the hidden placeholder goes out, and no real arc');
}
{
  // WHERE THE TWO ARROWHEADS SIT, and which way each points. On a diagonal link with unequal radii each
  // tip must land on ITS OWN node's outline -- 18 from the source and 40 from the target -- which is the
  // assertion the horizontal equal-radius fixture cannot make, since there the two are interchangeable.
  const source = diagSource();
  const target = diagTarget();
  const { emitter, shape } = arcWide(source, target, { offset: 30, a1: true, a2: true });
  assert.deepStrictEqual(emitter.kinds(), ['arc', 'triangle', 'triangle']);
  const heads = emitter.of('triangle');
  const tipOf = head => ({ x: head.args[4], y: head.args[5] });
  const baseOf = head => ({
    x: (head.args[0] + head.args[2]) / 2, y: (head.args[1] + head.args[3]) / 2,
  });
  const centre = { x: shape.cx, y: shape.cy };
  const angleOf = point => Math.atan2(point.y - shape.cy, point.x - shape.cx);
  assert.ok(Math.abs(distance(tipOf(heads[0]), source) - 18) < 1e-6,
    `the source head's tip is on the source outline (${distance(tipOf(heads[0]), source)})`);
  assert.ok(Math.abs(distance(tipOf(heads[1]), target) - 40) < 1e-6,
    `and the target head's on the target's (${distance(tipOf(heads[1]), target)})`);
  // Both tips are on the arc's own circle, which is what `centre + radius * (cos, sin)` means and what a
  // swapped cos/sin would break while leaving the tip roughly in the right area.
  assert.ok(Math.abs(distance(tipOf(heads[0]), centre) - shape.r) < 1e-9, 'the source tip is on the arc');
  assert.ok(Math.abs(distance(tipOf(heads[1]), centre) - shape.r) < 1e-9, 'and the target tip too');
  // EACH HEAD'S BASE POINTS INTO THE SWEEP. The tips sit outside the drawn bounds -- the bounds were
  // backed off after the tips were fixed -- and the base of each head must lie on the side of its tip
  // that the arc actually occupies. That is the whole content of the `isClockwise` / `!isClockwise` pair
  // handed to `emitArcArrowhead`, and it is invisible on a self loop, where the sweep is nearly a full
  // turn and both sides are inside it.
  assert.ok(angleOf(baseOf(heads[0])) > angleOf(tipOf(heads[0])),
    'the source head points forward along the sweep');
  assert.ok(angleOf(baseOf(heads[1])) < angleOf(tipOf(heads[1])),
    'and the target head backward, i.e. both into the arc');
  // WITH NO `colour2` THE TARGET HEAD FALLS BACK TO `colour`. The fixture above supplies one, so the
  // fallback is never taken there and an undefined colour would go out unnoticed.
  assert.strictEqual(heads[0].args[6], '#f00');
  assert.strictEqual(heads[1].args[6], '#f00', 'the target head falls back to the link colour');
}
{
  // `emitArrows` SUPPRESSES THE HEADS WITHOUT CHANGING THE SWEEP. That split is what the halo pass needs:
  // a halo must trace the link's body along the same trimmed bounds while drawing no arrowhead. So the
  // sweep is compared against a run that DOES draw them, and only the primitives differ.
  const withHeads = arcWide(diagSource(), diagTarget(), { a1: true, a2: true });
  const withoutHeads = arcWide(diagSource(), diagTarget(), { a1: true, a2: true, emitArrows: false });
  assert.deepStrictEqual(withHeads.emitter.kinds(), ['arc', 'triangle', 'triangle']);
  assert.deepStrictEqual(withoutHeads.emitter.kinds(), ['arc'], 'no heads');
  assert.deepStrictEqual(withoutHeads.shape, withHeads.shape, 'but the same trimmed sweep');
  // AND THE TWO FLAGS ARE READ SEPARATELY. A target arrowhead alone emits exactly one head, which is what
  // distinguishes `emitArrows && hasTargetArrow` from `emitArrows && hasSourceArrow`.
  const targetOnly = arcWide(diagSource(), diagTarget(), { a2: true });
  assert.deepStrictEqual(targetOnly.emitter.kinds(), ['arc', 'triangle']);
  assert.ok(targetOnly.emitter.of('triangle')[0].args[10].endsWith('a2'), 'and it is the target head');
  const sourceOnly = arcWide(diagSource(), diagTarget(), { a1: true });
  assert.ok(sourceOnly.emitter.of('triangle')[0].args[10].endsWith('a1'));
}
{
  // `emitArcArrowhead`'s AXIS, checked against the construction it is documented as. The head's base
  // midpoint sits along `baseAngle` from the tip -- `emitArrowhead` reverses the angle it is handed, and
  // the module hands it `baseAngle - PI` -- so the recovered axis IS one of the two crossings that
  // `circleCircleAngles` reports for a circle of the head's own ratioed length around the tip. Computing
  // the expectation from the imported helper pins the LENGTH (so `ARROW_AXIS_RATIO` cannot be dropped),
  // the ARGUMENT ORDER of `arrowLength` (so `scale` and `unzoom` cannot swap), and the half turn's sign.
  // Scale 2 and unzoom 3, because at 1 and 1 the last two are interchangeable.
  const emitter = recordingEmitter();
  emitArcArrowhead(emitter, 0, 0, 100, 100, 0, true, 2, 2, '#f00', 'A', 3, options());
  const head = emitter.of('triangle')[0].args;
  const baseMid = { x: (head[0] + head[2]) / 2, y: (head[1] + head[3]) / 2 };
  const axis = Math.atan2(baseMid.y - 0, baseMid.x - 100);
  const headLength = ARROW_AXIS_RATIO * arrowLength(2, 2, 3, options().arrows);
  const crossings = circleCircleAngles(100, 0, headLength, 0, 0, 100);
  assert.strictEqual(crossings.length, 2);
  assert.ok(Math.abs(axis - crossings[0]) < 1e-12,
    `the head's axis is the clockwise crossing (${axis} vs ${crossings[0]})`);
  // And the anticlockwise flag takes the OTHER crossing, so the two are not the same head.
  const other = recordingEmitter();
  emitArcArrowhead(other, 0, 0, 100, 100, 0, false, 2, 2, '#f00', 'A', 3, options());
  const otherHead = other.of('triangle')[0].args;
  const otherMid = { x: (otherHead[0] + otherHead[2]) / 2, y: (otherHead[1] + otherHead[3]) / 2 };
  assert.ok(Math.abs(Math.atan2(otherMid.y, otherMid.x - 100) - crossings[1]) < 1e-12,
    'and the anticlockwise flag the other one');
  // THE HEAD'S OWN LENGTH is `arrowLength(width, scale, unzoom, arrows)` and the base midpoint sits
  // `ARROW_AXIS_RATIO` of it back from the tip -- which pins the same argument order a second time, on
  // the length rather than on the angle.
  assert.ok(Math.abs(distance(baseMid, { x: 100, y: 0 }) - headLength) < 1e-9,
    `the base is a ratioed length back from the tip (${distance(baseMid, { x: 100, y: 0 })})`);
}
{
  // THE LABEL AND ANCHOR PASS, which nothing above reaches at all -- every arc fixture so far passes
  // `labelItem: undefined`. `LABEL_FRACTIONS` places each anchor along the DRAWN sweep, `glyphsAlongLink`
  // adds the tangent and the radius the glyph row is bent around, and `labelAlongLink` adds the upright
  // text angle. All of it is computed here from the emitted arc, so nothing is transcribed.
  const label = labelItem();
  const { emitter, shape } = arcWide(diagSource(), diagTarget(), {
    offset: 30, label, options: options({ glyphsAlongLink: true, labelAlongLink: true }),
  });
  assert.deepStrictEqual(emitter.kinds(), ['arc', 'anchor', 'anchor'],
    'the main position and the one present end position, and not the absent one');
  const anchors = emitter.of('anchor');
  // A POSITIVE OFFSET IS DIRECTION +1, so fractions run from `startangle` to `endangle`.
  for (const [index, key] of [[0, 't'], [1, 't1']]) {
    const angle = shape.start + (shape.end - shape.start) * LABEL_FRACTIONS[key];
    const position = label.pos[key];
    assert.ok(Math.abs(position.lx - (shape.cx + shape.r * Math.cos(angle))) < 1e-9, `${key} lx`);
    assert.ok(Math.abs(position.ly - (shape.cy + shape.r * Math.sin(angle))) < 1e-9, `${key} ly`);
    // The tangent, which is the radius turned a quarter and signed by the sweep direction.
    assert.ok(Math.abs(position.tdx - -Math.sin(angle)) < 1e-9, `${key} tdx`);
    assert.ok(Math.abs(position.tdy - Math.cos(angle)) < 1e-9, `${key} tdy`);
    assert.ok(Math.abs(position.tangent - angle) < 1e-9, `${key} tangent is the raw angle`);
    assert.strictEqual(position.R, shape.r, `${key} carries the arc's radius, not its diameter`);
    assert.strictEqual(position.signf, 1, `${key} sign follows the sweep`);
    // AND THE ANCHOR ITSELF: position, then the upright angle with `direction` applied a SECOND time.
    assert.strictEqual(anchors[index].args[1], position.lx, `${key} anchor x is lx, not ly`);
    assert.strictEqual(anchors[index].args[2], position.ly);
    const expected = uprightTextAngle(+((angle - Math.PI / 2) * 1).toFixed(14)) * 1;
    assert.ok(Math.abs(anchors[index].args[3] - expected) < 1e-12, `${key} anchor angle`);
    assert.strictEqual(anchors[index].args[4], index, `${key} anchor index`);
  }
  assert.deepStrictEqual(label.pos.t2, {}, 'the absent end position is left untouched');
}
{
  // THE SAME PASS WITH THE SWEEP RUNNING THE OTHER WAY. A negative offset makes `direction` -1, and then
  // fractions are read from the FAR end -- a label at 0.15 is 15% along the direction the link is DRAWN
  // rather than 15% round the circle. `direction` also flips both tangent components, the `signf` the
  // renderer bends the glyph row by, and it is applied TWICE to the text angle, once inside
  // `uprightTextAngle`'s argument and once outside. A positive-offset fixture cannot see any of that,
  // because there `direction` is 1 and every use of it is the identity.
  const label = labelItem();
  const { shape, emitter } = arcWide(diagSource(), diagTarget(), {
    offset: -30, label, options: options({ glyphsAlongLink: true, labelAlongLink: true }),
  });
  const angle = shape.end + (shape.start - shape.end) * LABEL_FRACTIONS.t;
  const position = label.pos.t;
  assert.ok(Math.abs(position.lx - (shape.cx + shape.r * Math.cos(angle))) < 1e-9,
    'the main label is measured from `endangle`, which is where the link starts being drawn');
  assert.ok(Math.abs(position.ly - (shape.cy + shape.r * Math.sin(angle))) < 1e-9);
  assert.ok(Math.abs(position.tdx - Math.sin(angle)) < 1e-9, 'the tangent flips with the direction');
  assert.ok(Math.abs(position.tdy + Math.cos(angle)) < 1e-9);
  assert.strictEqual(position.signf, -1, 'and so does the sign the renderer bends by');
  const expected = uprightTextAngle(+((angle - Math.PI / 2) * -1).toFixed(14)) * -1;
  assert.ok(Math.abs(emitter.of('anchor')[0].args[3] - expected) < 1e-12,
    'the direction is applied inside the upright angle and again outside it');
}
{
  // THE ANCHOR INDEX COUNTS EVERY POSITION, NOT JUST THE EMITTED ONES. The renderer indexes anchors by
  // slot, so a label whose middle slot is absent must leave a HOLE: here `t1` is absent and `t2` present,
  // so the two anchors go out at indices 0 and 2. A fixture whose absent slot comes last -- which is the
  // one above -- gets 0 and 1 either way and cannot see the difference.
  const label = { pos: { t: {}, t1: {}, t2: {} }, present: { t1: false, t2: true } };
  const { emitter } = arcWide(diagSource(), diagTarget(), { offset: 30, label });
  assert.deepStrictEqual(emitter.of('anchor').map(call => call.args[4]), [0, 2],
    'index 1 is skipped along with its position');
  // AND `t` IS ALWAYS PRESENT, whatever `present` says: the test is `'t' === key || present[key]`, so the
  // main label needs no flag while the two ends do.
  assert.strictEqual(emitter.of('anchor').length, 2);
  assert.ok(label.pos.t.lx !== undefined, 'the main position was written without being listed as present');
  assert.deepStrictEqual(label.pos.t1, {}, 'and the absent one was not');
}
{
  // A LABEL ON A SELF LOOP, which is the only fixture where the QUARTER TURN's SIGN is observable. On a
  // two-node arc the label's angle is small, and `uprightTextAngle` then adds a half turn to
  // `angle - QUARTER_TURN` and does not to `angle + QUARTER_TURN` -- so the two land on the SAME number
  // and the sign cannot be seen. A self loop sweeps nearly a full turn, so its mid-sweep label sits past
  // a half turn, both candidates fall outside the upright window, and the two answers differ by PI.
  const one = nodeAt(0, 0, { _c: 20, _sl: { x: 0, y: 0, e: 1, w: false } });
  const label = labelItem();
  const { emitter, shape } = arcWide(one, one, {
    offset: 0, label, options: options({ labelAlongLink: true }),
  });
  const anchors = emitter.of('anchor');
  assert.strictEqual(anchors.length, 2);
  for (const [index, key] of [[0, 't'], [1, 't1']]) {
    const angle = shape.start + (shape.end - shape.start) * LABEL_FRACTIONS[key];
    assert.ok(Math.abs(anchors[index].args[3]
      - uprightTextAngle(+((angle - Math.PI / 2) * 1).toFixed(14)) * 1) < 1e-12,
      `${key}: the quarter turn is SUBTRACTED before the upright correction`);
  }
  const middle = shape.start + (shape.end - shape.start) * LABEL_FRACTIONS.t;
  assert.ok(middle > Math.PI,
    `the mid-sweep label really is past a half turn (${middle}), which is what makes the sign visible`);
}
{
  // A SELF LINK'S OWN `off` IS ADDED TO THE SELF-LINK SAGITTA, not substituted for it. Every self-link
  // fixture above passes `offset: 0`, where `+=` and `=` agree exactly.
  const self = (over, settings) => {
    const one = nodeAt(0, 0, { _c: 20, _sl: { x: 0, y: 0, e: 1, w: false, ...over } });
    return arcWide(one, one, { offset: 0, ...settings }).shape;
  };
  const bare = self({}, {});
  const withOffset = self({}, { offset: 25 });
  const sagitta = 25 + STYLE.selfLinkOff;
  // The manufactured chord is one pixel long, half either side of the aim, so its square is 1.
  const expected = (1 / 4 + sagitta * sagitta) / (2 * sagitta);
  assert.ok(Math.abs(withOffset.r - expected) < 1e-9,
    `the loop's radius follows from off PLUS selfLinkOff (${withOffset.r} vs ${expected})`);
  assert.ok(withOffset.r > bare.r, 'so its own offset grows the loop');
  // `_sl.x`/`_sl.y` ARE SCALED, AND THEY ARE DIFFERENT AXES. The fixture above translates by (100, 0) at
  // scale 1, which can neither see the multiplication nor tell x from y.
  const atScale3 = self({}, { scale: 3 });
  const movedX = self({ x: 10 }, { scale: 3 });
  const movedY = self({ y: 10 }, { scale: 3 });
  assert.ok(Math.abs(movedX.cx - atScale3.cx - 30) < 1e-6,
    `an x offset of 10 at scale 3 moves the loop 30 in x (${movedX.cx - atScale3.cx})`);
  assert.ok(Math.abs(movedX.cy - atScale3.cy) < 1e-6, 'and not at all in y');
  assert.ok(Math.abs(movedY.cy - atScale3.cy - 30) < 1e-6,
    `while a y offset moves it in y (${movedY.cy - atScale3.cy})`);
  assert.ok(Math.abs(movedY.cx - atScale3.cx) < 1e-6, 'and not in x');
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
// --------------------------------------------------------------------------------------------------
// internalLinkDetours.js -- the cases the fixtures above cannot reach
//
// `detourFixture` always passes an explicit orientation, always puts `id1` at a LOWER `orderPos` than
// `id2`, always gives its bundle members a `sign` of 1 and no existing `off`, and always sizes the
// level gaps so the fan step lands on one of its two extremes -- the full 40 or the 10px floor. So the
// default parameter, the reversed-endpoint case, the pre-sort and the fan-step division are all
// invisible.
// --------------------------------------------------------------------------------------------------

/** A detour call with full control over the link record, rather than `detourFixture`'s fixed shape. */
const detour = ({
  vertices, link, levelGaps = [100, 200, 300], orientation, baseGap = 100, level = 1,
}) => {
  const itemsById = {};
  vertices.forEach(vertex => { itemsById[vertex.id] = vertex; });
  const byComponentAndLevel = { c0: [] };
  byComponentAndLevel.c0[level] = { vertices: vertices.map(vertex => vertex.id) };
  const offsets = {};
  const record = {
    id: 'L', c: 'c0', level, id1: vertices[0].id, id2: vertices[vertices.length - 1].id, ...link,
  };
  if (orientation === undefined) {
    // Omitted entirely, so the default parameter is what supplies it.
    assignInternalLinkOffsets(
      [record], byComponentAndLevel, itemsById, undefined, baseGap, offsets, levelGaps,
    );
  } else {
    assignInternalLinkOffsets(
      [record], byComponentAndLevel, itemsById, orientation, baseGap, offsets, levelGaps,
    );
  }
  return offsets;
};

{
  // THE ORIENTATION DEFAULTS TO `down`. Every fixture above passes one explicitly, so the default was
  // never exercised -- and it decides the SIDE, which is the sign of every offset the function writes.
  // A default of `up` would mirror every same-level detour in a graph whose caller left it out.
  const defaulted = detour({
    vertices: withSolidMiddle(), link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(defaulted.m0.off, 47, 'the default is `down`, so the offset is positive');
  const explicit = detour({
    vertices: withSolidMiddle(), orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(defaulted.m0.off, explicit.m0.off, 'and it agrees with passing `down`');
}
{
  // A LINK WHOSE `id1` SITS AFTER ITS `id2`. Two things happen and both need this fixture:
  //  - `from`/`to` are SORTED, so the walk over the nodes in between still runs. Taking the positions
  //    in the order given would make `from > to`, the loop would never execute, `allDummies` would stay
  //    true and NO OFFSET WOULD BE WRITTEN AT ALL for a perfectly ordinary link.
  //  - the SIDE comes from which way round they are, so this link bows the opposite way. That is what
  //    keeps two links between the same pair, recorded in opposite directions, from overlapping.
  const reversed = detour({
    vertices: withSolidMiddle(), orientation: 'down',
    link: { id1: 'b', id2: 'a', links: [{ id: 'm0', sign: 1 }] },
  });
  assert.ok('m0' in reversed, 'an offset is written -- the span is measured either way round');
  assert.strictEqual(reversed.m0.off, -47, 'and it bows the other way');
  // Same magnitude, so this is a reflection rather than a different route.
  const forward = detour({
    vertices: withSolidMiddle(), orientation: 'down',
    link: { id1: 'a', id2: 'b', links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(reversed.m0.off, -forward.m0.off);
}
{
  // THE WIDEST NODE IN THE WAY WINS, not the last one. Two solid nodes between the endpoints with the
  // wider one FIRST: every fixture above has at most one solid node, where "widest" and "last" agree.
  const offsets = detour({
    vertices: [
      vertex('a', { orderPos: 0 }),
      vertex('wide', { orderPos: 1, r: 25 }),
      vertex('narrow', { orderPos: 2, r: 10 }),
      vertex('b', { orderPos: 3, x: 200 }),
    ],
    orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(offsets.m0.off, 25 + 20 + 2, 'the 25 wins, not the 10 that came after it');
  // And the other way round, so it is not simply "the first one".
  const otherWay = detour({
    vertices: [
      vertex('a', { orderPos: 0 }),
      vertex('narrow', { orderPos: 1, r: 10 }),
      vertex('wide', { orderPos: 2, r: 25 }),
      vertex('b', { orderPos: 3, x: 200 }),
    ],
    orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(otherWay.m0.off, 47, 'order does not matter, only width');
}
{
  // THE TIE-BREAK SUMS BOTH ENDPOINTS. The fixture above loads edges onto the FIRST endpoint only, so
  // "the sum of the two" and "the first one" agree. Here the lopsided counts sit on the SECOND endpoint,
  // which is the half that fixture cannot see.
  const tieOn = (which) => detour({
    vertices: [
      vertex('a', {
        orderPos: 0,
        parentEdges: 'from' === which ? [{ numLinks: 1 }, { numLinks: 1 }] : [],
        childEdges: [],
      }),
      vertex('mid', { orderPos: 1, r: 25, parentEdges: [{ numLinks: 3 }], childEdges: [{ numLinks: 3 }] }),
      vertex('b', {
        orderPos: 2, x: 200,
        parentEdges: 'to' === which ? [{ numLinks: 1 }, { numLinks: 1 }] : [],
        childEdges: [],
      }),
    ],
    orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.ok(tieOn('none').m0.off > 0, 'no endpoint edges at all keeps the default side');
  assert.ok(tieOn('from').m0.off < 0, 'edges on the first endpoint flip it');
  assert.ok(tieOn('to').m0.off < 0, 'and so do edges on the SECOND endpoint alone');
  // The child count is summed over both endpoints too, and it is the one that decides against the
  // parent count -- so loading child edges onto the second endpoint keeps the default side.
  const childOnTo = detour({
    vertices: [
      vertex('a', { orderPos: 0, parentEdges: [{ numLinks: 1 }], childEdges: [] }),
      vertex('mid', { orderPos: 1, r: 25, parentEdges: [{ numLinks: 3 }], childEdges: [{ numLinks: 3 }] }),
      vertex('b', {
        orderPos: 2, x: 200, parentEdges: [], childEdges: [{ numLinks: 1 }, { numLinks: 1 }],
      }),
    ],
    orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.ok(childOnTo.m0.off > 0,
    'two child edges on the second endpoint outweigh one parent edge on the first');
  // AND THE CHILD COUNT IS SUMMED OVER BOTH ENDPOINTS TOO. Here the child edges are on the FIRST
  // endpoint and the parent edges on the SECOND, so the two counts tie at 2 each and the default side
  // stands. Counting only the second endpoint's children would make it 0 against 2 and flip it -- the
  // mirror of the case above, and the only arrangement that separates the two halves of the sum.
  const split = detour({
    vertices: [
      vertex('a', { orderPos: 0, parentEdges: [], childEdges: [{ numLinks: 1 }, { numLinks: 1 }] }),
      vertex('mid', { orderPos: 1, r: 25, parentEdges: [{ numLinks: 3 }], childEdges: [{ numLinks: 3 }] }),
      vertex('b', { orderPos: 2, x: 200, parentEdges: [{ numLinks: 1 }, { numLinks: 1 }], childEdges: [] }),
    ],
    orientation: 'down', link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.ok(split.m0.off > 0,
    'two child edges on the first endpoint tie with two parent edges on the second');
}
{
  // A LEVEL GAP OF ZERO IS A REAL GAP. The fallback to the largest gap uses `??`, which fires only for
  // an ABSENT entry -- so a level whose gap is genuinely 0 caps the detour at 0 rather than falling back
  // to the whole graph's largest. With `||` there instead, a collapsed level would produce the widest
  // possible detour, which is the opposite of what a zero gap asks for.
  const collapsed = detour({
    vertices: withSolidMiddle(), orientation: 'down', levelGaps: [0, 200, 300],
    link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(collapsed.m0.off, 0, 'a zero gap caps the detour at nothing');
  // The absent case still falls back, so the `??` is doing its job at the other end. Level 0 has no
  // previous gap, so `levelGaps[-1]` is undefined and the largest gap of 300 is used.
  const topLevel = detour({
    vertices: withSolidMiddle(), orientation: 'down', level: 0, levelGaps: [0, 200, 300],
    link: { links: [{ id: 'm0', sign: 1 }] },
  });
  assert.strictEqual(topLevel.m0.off, 47, 'and an absent gap falls back to half of 300');
}
{
  // THE FAN STEP SHRINKS TO FIT, and the arithmetic of the shrink is only visible when the result lands
  // BETWEEN the preferred 40 and the 10px floor. Every fan fixture above lands on one extreme or the
  // other, where `(cap - offset) / fanned` is indistinguishable from half a dozen other expressions.
  //
  // Here: three members, a base offset of 47, and a level gap of 200 so the cap is 100. The preferred
  // step would put the third member at 127, past the cap -- so the step becomes (100 - 47) / 2 = 26.5,
  // and the last member lands exactly ON the cap. That single number carries `fanned = length - 1`, the
  // division by `fanned` rather than by the member count, the subtraction in that order, and the fact
  // that the base offset is part of the overflow test.
  const fanned = detour({
    vertices: withSolidMiddle(), orientation: 'down', levelGaps: [200, 200, 300],
    link: { links: [{ id: 'm0', sign: 1 }, { id: 'm1', sign: 1 }, { id: 'm2', sign: 1 }] },
  });
  assert.deepStrictEqual(
    [fanned.m0.off, fanned.m1.off, fanned.m2.off], [47, 73.5, 100],
    'the step is exactly (cap - offset) / (members - 1)',
  );
  assert.strictEqual(fanned.m2.off, 100, 'and the outermost member lands on the cap, not past it');
  // FOUR members over the same cap gives (100 - 47) / 3, so the divisor really is one less than the
  // count -- two data points, because a single one cannot separate `n - 1` from `n` scaled.
  const four = detour({
    vertices: withSolidMiddle(), orientation: 'down', levelGaps: [200, 200, 300],
    link: {
      links: [{ id: 'm0', sign: 1 }, { id: 'm1', sign: 1 }, { id: 'm2', sign: 1 }, { id: 'm3', sign: 1 }],
    },
  });
  const step = 53 / 3;
  assert.ok(Math.abs(four.m1.off - (47 + step)) < 1e-12, `a step of ${step} (${four.m1.off})`);
  assert.ok(Math.abs(four.m3.off - 100) < 1e-12, 'and again exactly on the cap');
  // TWO members over a cap the preferred step already fits: no shrink, so the step stays 40.
  const roomy = detour({
    vertices: withSolidMiddle(), orientation: 'down', levelGaps: [200, 200, 300],
    link: { links: [{ id: 'm0', sign: 1 }, { id: 'm1', sign: 1 }] },
  });
  assert.deepStrictEqual([roomy.m0.off, roomy.m1.off], [47, 87], 'the preferred 40 survives');
}
{
  // THE BUNDLE IS PRE-SORTED BY WHERE ITS MEMBERS ALREADY SIT, so the fan comes out monotonic across
  // repeated passes rather than reshuffling. The key is `off * sign` -- the SIGNED position, not the
  // magnitude -- and a member with no offset yet sorts to the end.
  //
  // Every fixture above gives its members a `sign` of 1 and no `off`, so every key is `Infinity` and the
  // sort is a no-op. Here the three keys are -50, 10 and 100, deliberately not in array order, and one
  // member has no offset at all.
  const offsets = detour({
    vertices: withSolidMiddle(), orientation: 'down', levelGaps: [400, 400, 400],
    link: {
      // Array order chosen so the comparator's two operands are NOT symmetric under dropping one
      // side's `sign`: with `low` first, reading `a.off` alone reorders the first two.
      links: [
        { id: 'low', sign: 1, off: 10 },
        { id: 'high', sign: 1, off: 100 },
        { id: 'negative', sign: -1, off: 50 },
        { id: 'fresh', sign: 1 },
      ],
    },
  });
  // Fan index 0 goes to the member whose signed position is lowest, which is the one with `sign` of -1
  // -- so the sort really multiplies rather than reading `off` alone.
  assert.strictEqual(offsets.negative.off, -47, 'the negative member is placed first, at the base offset');
  assert.strictEqual(offsets.low.off, 87, 'then the one at 10');
  assert.strictEqual(offsets.high.off, 127, 'then the one at 100');
  assert.strictEqual(offsets.fresh.off, 167, 'and the member with no offset yet goes last');
  // Stated as an ordering too, so the intent survives a change of fixture: the fan indices follow the
  // signed positions.
  assert.ok(Math.abs(offsets.negative.off) < Math.abs(offsets.low.off));
  assert.ok(Math.abs(offsets.low.off) < Math.abs(offsets.high.off));
  assert.ok(Math.abs(offsets.high.off) < Math.abs(offsets.fresh.off));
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

{
  // AN AGGREGATE THE GROUPER DID NOT PLACE IS FILED UNDER THE ENDPOINT-PAIR KEY, and only when that
  // key is still free. `collectLinkGroups` builds the key with the SAME `id1 > id2 ? id1+id2 : id2+id1`
  // convention the grouper uses, so an aggregate that is missing from the incidence map lands in the
  // group its own children are already in rather than in a second group of its own. Here `l1` is
  // grouped normally and the aggregate carries a stale child, so a second group would reconcile the
  // aggregate separately and emit a second merge.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: '_aggregate_n1-n2', id1: 'n1', id2: 'n2', _isAggregate: true,
      _aggregateChildren: ['l1', 'stale'] },
  ];
  // The aggregate is hidden, so the grouper never sees it and `incidence['_aggregate_n1-n2']` is unset
  // -- which is the only way into the orphan-filing branch.
  const model = aggregationModel(links, { isItemShown: id => id !== '_aggregate_n1-n2' });
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.deepStrictEqual(result.linksToMerge.map(link => link.id), ['_aggregate_n1-n2'],
    'one group, so one merge -- the orphan did not get a group of its own');
  assert.deepStrictEqual(result.linksToDelete, [], 'and the existing group was not overwritten');
  assert.deepStrictEqual(result.eventProps.map(event => event.change), ['created']);
}
{
  // THE ENDPOINTS COME FROM THE INCIDENCE MAP, NOT FROM THE LINK. The grouper reports the VISIBLE
  // endpoint pair, which differs from `link.id1`/`link.id2` whenever the real ends are inside combos.
  // Every other fixture here has the two agreeing, which hides the difference; this one keeps them
  // apart deliberately, so the aggregate must be named after the visible pair.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n3', id2: 'n4' },
  ];
  const groupByVisiblePair = ids => ({
    adjacencyGroups: { g: ids.map(link => link.id) },
    incidence: Object.fromEntries(ids.map(link => [link.id, { id1: 'g1', id2: 'g2' }])),
  });
  const manager = createAggregateLinkManager(aggregationModel(links), groupByVisiblePair);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(result.linksToMerge.length, 1);
  const aggregate = result.linksToMerge[0];
  assert.strictEqual(aggregate.id, '_aggregate_g1-g2', 'named after the visible pair');
  assert.strictEqual(aggregate.id1, 'g1');
  assert.strictEqual(aggregate.id2, 'g2');
  assert.deepStrictEqual(aggregate._aggregateChildren, ['l1', 'l2'],
    'and both children are kept, because their visible pair is the group pair');
}
{
  // A CHILD LISTED BY AN EXISTING AGGREGATE IS ONLY ADOPTED IF IT STILL POINTS BACK. The child list can
  // name a link that has already been released (`_parentAggregate` cleared) or one that no longer
  // exists at all; neither may be pulled back into the aggregate.
  const claimed = { type: 'link', id: 'l1', id1: 'n1', id2: 'n2',
    _parentAggregate: '_aggregate_n1-n2' };
  const released = { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' };
  const links = [
    claimed, released,
    { type: 'link', id: '_aggregate_n1-n2', id1: 'n1', id2: 'n2', _isAggregate: true,
      _aggregateChildren: ['l1', 'gone', 'l2'] },
  ];
  const model = aggregationModel(links);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  // The group is supplied as the aggregate alone, which is what `processGroups` would hand over once
  // `l1` has been filtered out for having a parent.
  const result = manager.processAllLinkAggregations(true, false, false, [['_aggregate_n1-n2']]);
  assert.strictEqual(result.linksToMerge.length, 1);
  assert.deepStrictEqual(result.linksToMerge[0]._aggregateChildren, ['l1'],
    'only the child that still points back; the stale id and the released link are both left out');
  assert.strictEqual(released._parentAggregate, undefined, 'the released link stays released');
  assert.deepStrictEqual(result.eventProps.map(event => event.change), ['updated']);
}
{
  // BACKGROUND IS AN `=== true` TEST, NOT A TRUTHINESS TEST. A child with `bg: false` is a foreground
  // child exactly like one with no `bg` at all, so the distinction cannot be made by presence.
  const model = aggregationModel([
    { id: 'p', id1: 'n1', id2: 'n2', bg: true },
    { id: 'f', id1: 'n1', id2: 'n2', bg: false },
  ]);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  assert.strictEqual(manager.getBackgroundStateFromChildren(['p', 'f']), false,
    'an explicit bg:false child is foreground');
  assert.strictEqual(manager.getBackgroundStateFromChildren(['f']), false);
}
{
  // AN ALL-BACKGROUND BUNDLE PUTS `bg: true` ON THE AGGREGATE, and a bundle with any foreground child
  // OMITS THE PROPERTY ENTIRELY rather than setting it to false -- the aggregate is merged onto the
  // chart, so a `bg: false` would overwrite whatever the chart already had.
  const shaded = createAggregateLinkManager(aggregationModel([
    { type: 'link', id: 'b1', id1: 'n1', id2: 'n2', bg: true },
    { type: 'link', id: 'b2', id1: 'n1', id2: 'n2', bg: true },
  ]), groupVisibleLinks).processAllLinkAggregations(true, false, true);
  assert.strictEqual(shaded.linksToMerge[0].bg, true, 'every child is background');
  const mixed = createAggregateLinkManager(aggregationModel([
    { type: 'link', id: 'b1', id1: 'n1', id2: 'n2', bg: true },
    { type: 'link', id: 'f1', id1: 'n1', id2: 'n2' },
  ]), groupVisibleLinks).processAllLinkAggregations(true, false, true);
  assert.ok(!('bg' in mixed.linksToMerge[0]), 'no bg key at all, rather than bg:false');
}
{
  // BOTH ENDPOINTS HAVE TO BE SHOWN. With one end hidden the aggregate is not wanted, so an existing
  // one is DELETED and its children RELEASED while aggregation is still enabled -- the release cannot
  // ride on the disable pass here, so this is the only place the deleted-branch release is visible.
  const child = { type: 'link', id: 'l1', id1: 'n1', id2: 'n2',
    _parentAggregate: '_aggregate_n1-n2' };
  const links = [
    child,
    { type: 'link', id: '_aggregate_n1-n2', id1: 'n1', id2: 'n2', _isAggregate: true,
      _aggregateChildren: ['l1'] },
  ];
  const model = aggregationModel(links, { isItemShown: id => id !== 'n2' });
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.deepStrictEqual(result.linksToDelete, ['_aggregate_n1-n2'],
    'one end hidden means no aggregate, so the existing one goes');
  assert.deepStrictEqual(result.linksToMerge, [], 'and nothing replaces it');
  assert.strictEqual(child._parentAggregate, undefined,
    'the child is released by the deletion itself');
  assert.deepStrictEqual(result.eventProps.map(event => event.change), ['deleted']);
}
{
  // THE REPORTED CHANGE IS THE ONE DECIDED BEFORE THE RE-CREATE CHECK. When an aggregate link with the
  // wanted id already sits in the chart but was NOT part of this group, the module still reports
  // `created` to its listeners even though it internally re-labels the entry `updated`. That
  // re-labelling is a dead store in the artifact and is preserved as such -- pinned here so the event
  // stream does not quietly change.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
    { type: 'link', id: '_aggregate_n1-n2', id1: 'n1', id2: 'n2', _isAggregate: true,
      _aggregateChildren: [] },
  ];
  const manager = createAggregateLinkManager(aggregationModel(links), groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, false, [['l1', 'l2']]);
  assert.deepStrictEqual(result.eventProps.map(event => event.change), ['created'],
    'reported as created, not as updated');
  assert.deepStrictEqual(result.linksToMerge.map(link => link._aggregateChildren), [['l1', 'l2']]);
}
{
  // THE AGGREGATE INHERITS THE PARENT OF ITS FIRST CHILD THAT HAS ONE, not the last. Two children in
  // different combos is the only fixture that can tell those apart.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2', parentId: 'comboA' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2', parentId: 'comboB' },
  ];
  const manager = createAggregateLinkManager(aggregationModel(links), groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.strictEqual(result.linksToMerge[0].parentId, 'comboA', 'first child with a parent wins');
}
{
  // THE NEW GROUP IS THE AGGREGATE ALONE. Every claimed child is removed from the group ids, so the
  // reported group is exactly the aggregate that replaced them -- asserted as a whole array, because a
  // length check cannot see the aggregate id going missing from it.
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2' },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2' },
  ];
  const manager = createAggregateLinkManager(aggregationModel(links), groupVisibleLinks);
  const result = manager.processAllLinkAggregations(true, false, true);
  assert.deepStrictEqual(result.changedLinkGroups, [['_aggregate_n1-n2']],
    'the two children are gone from the group and the aggregate is in it');
}
{
  // A CHILD WHOSE AGGREGATED VALUE DISAPPEARS IS RELEASED. `l2` loses `d.k`, so it belongs to no value
  // bucket at all -- no other aggregate claims it -- and the update of the `a` aggregate has to clear
  // its `_parentAggregate` or it would stay hidden forever.
  const stays = { type: 'link', id: 'l1', id1: 'n1', id2: 'n2', d: { k: 'a' } };
  const loses = { type: 'link', id: 'l2', id1: 'n1', id2: 'n2', d: { k: 'a' } };
  const model = aggregationModel([stays, loses]);
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  const first = manager.processAllLinkAggregations({ aggregateBy: 'k' }, false, true);
  first.linksToMerge.forEach(link => { model.byId[link.id] = link; });
  assert.deepStrictEqual(first.linksToMerge[0]._aggregateChildren, ['l1', 'l2']);
  assert.strictEqual(loses._parentAggregate, '_aggregate_n1-n2-k-a');
  delete loses.d.k;
  const second = manager.processAllLinkAggregations({ aggregateBy: 'k' }, false, true);
  assert.deepStrictEqual(second.linksToMerge.map(link => link._aggregateChildren), [['l1']],
    'the aggregate keeps only the link that still has a value');
  assert.strictEqual(loses._parentAggregate, undefined, 'and the other one is released');
  assert.strictEqual(stays._parentAggregate, '_aggregate_n1-n2-k-a');
  assert.deepStrictEqual(second.eventProps.map(event => event.change), ['updated']);
}
{
  // A GROUP IN WHICH EVERY LINK IS BACKED OFF IS DROPPED BY `processGroups` BEFORE THE RECONCILER RUNS.
  // The reconciler would also reject the link, but one step later and with a spurious empty group in
  // `changedLinkGroups` to show for it, so the early filter is what keeps the result clean.
  const manager = createAggregateLinkManager(
    aggregationModel([{ type: 'link', id: 'b', id1: 'n1', id2: 'n2' }], { isFullyBackedOff: () => true }),
    groupVisibleLinks,
  );
  assert.deepStrictEqual(manager.processAllLinkAggregations(true, false, true), {
    linksToMerge: [], linksToDelete: [], changedLinkGroups: [], eventProps: [],
  }, 'no empty group is reported');
}
{
  // THE MODEL CALL SCRIPT, IN ORDER AND IN FULL. Two things this pins that no per-result assertion can:
  // the shown-items cache is refreshed with `force` TRUE before anything is read, and the distinct
  // aggregation VALUES ARE DEDUPLICATED -- `l2` and `l3` share value `b`, so the endpoint pair is
  // tested twice, not three times. Recording every call with its arguments is the only way to see a
  // repeated or missing pass.
  const calls = [];
  const links = [
    { type: 'link', id: 'l1', id1: 'n1', id2: 'n2', d: { k: 'a' } },
    { type: 'link', id: 'l2', id1: 'n1', id2: 'n2', d: { k: 'b' } },
    { type: 'link', id: 'l3', id1: 'n1', id2: 'n2', d: { k: 'b' } },
  ];
  const model = aggregationModel(links, {
    ensureShownItemsCached(force) { calls.push(['ensureShownItemsCached', force]); },
    isItemShown(id) { calls.push(['isItemShown', id]); return true; },
  });
  const manager = createAggregateLinkManager(model, groupVisibleLinks);
  manager.processAllLinkAggregations({ aggregateBy: 'k' }, false, true);
  assert.deepStrictEqual(calls, [
    ['ensureShownItemsCached', true],
    ['isItemShown', 'l1'], ['isItemShown', 'l2'], ['isItemShown', 'l3'],
    ['isItemShown', 'l1'], ['isItemShown', 'l2'], ['isItemShown', 'l3'],
    ['isItemShown', 'n1'], ['isItemShown', 'n2'],
    ['isItemShown', 'n1'], ['isItemShown', 'n2'],
  ], 'cache forced once, then one visibility pass per link and one endpoint pair per distinct value');
}

console.log('suite-links: all assertions passed');
