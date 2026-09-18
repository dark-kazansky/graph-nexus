/**
 * Persisted suite for `src/arrowheads.js` (5 importers).
 *
 * Small module, but every number in it is load-bearing geometry, and the assertions are written as
 * *relationships* rather than transcribed coordinates wherever possible — the tip angle, the axis
 * projection, and the symmetry about the link axis are all checkable without knowing what
 * `cos(Math.PI / 7)` is.
 *
 * The one thing worth reading before the tests: `ARROW_AXIS_RATIO` exists so callers can shorten a link so
 * it does not protrude through its own arrowhead. It is `cos(halfAngle)`, the fraction of the *slant*
 * length that the head actually reaches back along the link axis. Two call sites multiply by it —
 * `linkEndpoints.js:198` and `arcLinkRendering.js:126` — so if it were confused with the full length,
 * links would be trimmed ~11% too short at every arrowhead in the chart. The suite pins it as a projection,
 * derived from the emitted triangle, not as a constant.
 *
 * Run: node core-arrowheads.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  ARROW_SIZES, ARROW_HALF_ANGLE, ARROW_AXIS_RATIO, arrowLength, emitArrowhead,
} from '../src/render/arrowheads.js';

/**
 * An emitter that records the arguments of each `triangle` call, named per
 * `makeTriangleBuilder` (`primitiveFactory.js:328`).
 */
const recordingEmitter = () => {
  const calls = [];
  return {
    calls,
    triangle(
      x1, y1, x2, y2, x3, y3,
      borderColour, borderWidth, fillColour, isFilled, id, anchorIndex, arrowhead,
    ) {
      calls.push({
        x1, y1, x2, y2, x3, y3,
        borderColour, borderWidth, fillColour, isFilled, id, anchorIndex, arrowhead,
        argumentCount: arguments.length,
      });
    },
  };
};

/** Emits one arrowhead and returns the recorded call. */
const emitOne = ({
  x = 0, y = 0, linkWidth = 1, scale = 1, angle = 0,
  colour = '#f00', id = 'link1', arrowhead = { kind: 'meta' }, sizeFactor = 1, arrows = 'normal',
} = {}) => {
  const emitter = recordingEmitter();
  emitArrowhead(emitter, x, y, linkWidth, scale, angle, colour, id, arrowhead, sizeFactor, { arrows });
  assert.strictEqual(emitter.calls.length, 1, 'exactly one triangle per arrowhead');
  return emitter.calls[0];
};

// --- the constants --------------------------------------------------------------------------------
{
  // The named sizes exposed by the `arrows` option, and their exact values.
  assert.deepStrictEqual(ARROW_SIZES, { small: 6, normal: 10, large: 20, xlarge: 30 });
  // Strictly increasing, which is what makes the names meaningful.
  const values = Object.values(ARROW_SIZES);
  values.slice(1).forEach((value, index) => {
    assert.ok(value > values[index], `${value} is larger than the size below it`);
  });
}
{
  // Half the tip angle is 180/7 degrees, so the full tip is about 51.4 degrees.
  assert.strictEqual(ARROW_HALF_ANGLE, Math.PI / 7);
  const fullTipDegrees = (2 * ARROW_HALF_ANGLE * 180) / Math.PI;
  assert.ok(Math.abs(fullTipDegrees - 360 / 7) < 1e-12);
  assert.ok(Math.abs(fullTipDegrees - 51.4285714) < 1e-6, `about 51.4 degrees (${fullTipDegrees})`);
  // Acute, which is what makes it read as an arrow rather than a chevron or a spike.
  assert.ok(fullTipDegrees > 0 && fullTipDegrees < 90);
}
{
  // The axis ratio is the cosine of the half angle, hence just under 1: the head reaches back slightly
  // less far along the link than its slant length.
  assert.strictEqual(ARROW_AXIS_RATIO, Math.cos(ARROW_HALF_ANGLE));
  assert.ok(Math.abs(ARROW_AXIS_RATIO - 0.9009688679024191) < 1e-15);
  assert.ok(ARROW_AXIS_RATIO < 1 && ARROW_AXIS_RATIO > 0.85,
    'a projection, so under 1 -- and not so far under that it is the sine by mistake');
  // Explicitly NOT the sine, which is the plausible confusion and would be ~0.434.
  assert.ok(Math.abs(ARROW_AXIS_RATIO - Math.sin(ARROW_HALF_ANGLE)) > 0.4, 'cosine, not sine');
}

// --- arrowLength ----------------------------------------------------------------------------------
{
  // Two components: 1.7 times the link width, plus the size factor times the named size, all scaled.
  // A width of 0 isolates the preset term.
  assert.strictEqual(arrowLength(0, 1, 1, 'normal'), 10);
  assert.strictEqual(arrowLength(0, 1, 1, 'small'), 6);
  assert.strictEqual(arrowLength(0, 1, 1, 'large'), 20);
  assert.strictEqual(arrowLength(0, 1, 1, 'xlarge'), 30);
  // And a size factor of 0 isolates the width term, showing the 1.7 exactly.
  assert.strictEqual(arrowLength(10, 1, 0, 'normal'), 17);
  assert.ok(Math.abs(arrowLength(1, 1, 0, 'normal') - 1.7) < 1e-12);
}
{
  // The two components ADD, and `scale` multiplies the whole thing rather than either part.
  assert.strictEqual(arrowLength(10, 1, 1, 'normal'), 17 + 10);
  assert.strictEqual(arrowLength(10, 2, 1, 'normal'), 2 * 27, 'scale applies to the sum');
  assert.strictEqual(arrowLength(10, 0.5, 1, 'normal'), 13.5);
  assert.strictEqual(arrowLength(0, 3, 2, 'small'), 3 * 2 * 6, 'sizeFactor multiplies only the preset');
}
{
  // THE WIDTH CONTRIBUTION IS SLIGHTLY UNDER TWO, so the head always overhangs the line it terminates
  // without dwarfing a thin link. Stated as the property rather than as the literal 1.7: a head on a
  // zero-preset link is wider than the link but less than twice it.
  const width = 5;
  const lengthFromWidthAlone = arrowLength(width, 1, 0, 'normal');
  assert.ok(lengthFromWidthAlone > width, 'the head overhangs its line');
  assert.ok(lengthFromWidthAlone < 2 * width, 'but not by a factor of two');
}
{
  // `normal` IS THE DEFAULT when no size name is given, so an omitted `arrows` behaves as the middle preset
  // rather than as zero or NaN.
  assert.strictEqual(arrowLength(0, 1, 1), 10);
  assert.strictEqual(arrowLength(0, 1, 1, undefined), 10, 'an explicit undefined defaults too');
  assert.strictEqual(arrowLength(3, 2, 1), arrowLength(3, 2, 1, 'normal'));
}
{
  // DEGENERATE INPUT, PRESERVED. There is no fallback for an unrecognised size name: the lookup gives
  // `undefined` and the result is NaN.
  //
  // Left as found for a reason that is now checkable: the validation lives at the OPTIONS layer, where
  // `chartOptions.js:190` reads
  //     arrows: value => (isFiniteNumber(ARROW_SIZES[value]) ? value : 'normal')
  // so a bad `arrows` setting is coerced to 'normal' before it can ever reach here. Adding a fallback in
  // this module would be redundant defence that also hides a programming error from anyone calling
  // `arrowLength` directly.
  assert.ok(Number.isNaN(arrowLength(1, 1, 1, 'enormous')), 'an unknown name gives NaN');
  assert.ok(Number.isNaN(arrowLength(1, 1, 1, '')), 'and so does an empty name');
  // A zero size factor does NOT rescue it, because `0 * undefined` is NaN rather than 0. This is the part
  // that would surprise someone reading the arithmetic.
  assert.ok(Number.isNaN(arrowLength(10, 1, 0, 'enormous')),
    'a zero sizeFactor does not neutralise the bad lookup');
  // Nor does a zero scale, for the same reason.
  assert.ok(Number.isNaN(arrowLength(10, 0, 1, 'enormous')));
  // Inherited object keys are not sizes either, so the lookup is not accidentally permissive.
  assert.ok(Number.isNaN(arrowLength(1, 1, 1, 'toString')), '`toString` is not a size');
  assert.ok(Number.isNaN(arrowLength(1, 1, 1, 'constructor')));
}
{
  // Zero everywhere is a legitimate zero-length head rather than an error.
  assert.strictEqual(arrowLength(0, 1, 0, 'normal'), 0);
  assert.strictEqual(arrowLength(0, 0, 0, 'normal'), 0);
}

// --- emitArrowhead: the triangle's shape ----------------------------------------------------------
{
  // The call shape, against `makeTriangleBuilder`'s parameter list. The tip is the THIRD vertex, and the
  // colour is supplied for both border and fill because the primitive carries both regardless.
  const call = emitOne({ x: 100, y: 200, colour: '#abc', id: 'linkX', arrowhead: { tag: 7 } });
  assert.strictEqual(call.x3, 100, 'the tip is the third vertex');
  assert.strictEqual(call.y3, 200);
  assert.strictEqual(call.borderColour, '#abc');
  assert.strictEqual(call.fillColour, '#abc', 'the same colour for both');
  assert.strictEqual(call.isFilled, true);
  assert.strictEqual(call.id, 'linkX');
  assert.deepStrictEqual(call.arrowhead, { tag: 7 }, 'metadata passed straight through');
}
{
  // THE TWO SENTINELS. `borderWidth: -1` is this codebase's "no stroke" -- an arrowhead is a solid fill,
  // and stroking it as well would thicken it unpredictably at small sizes. `anchorIndex: -1` is "not
  // anchored", because an arrowhead's position is fully determined by its link.
  const call = emitOne();
  assert.strictEqual(call.borderWidth, -1, 'no stroke');
  assert.strictEqual(call.anchorIndex, -1, 'not anchored');
  // Neither is 0, which would mean a real zero-width border and anchor slot 0 respectively.
  assert.notStrictEqual(call.borderWidth, 0);
  assert.notStrictEqual(call.anchorIndex, 0);
  // `hiddenByGenerator` is left to the builder's default rather than passed.
  assert.strictEqual(call.argumentCount, 13, 'thirteen arguments, so the 14th defaults');
}
{
  // BOTH BASE CORNERS SIT AT THE SLANT LENGTH FROM THE TIP. That is what makes `length` a slant length
  // rather than an axial one, and it is the premise `ARROW_AXIS_RATIO` is derived from.
  const linkWidth = 4;
  const scale = 1.5;
  const sizeFactor = 2;
  const length = arrowLength(linkWidth, scale, sizeFactor, 'large');
  const call = emitOne({ x: 10, y: 20, linkWidth, scale, sizeFactor, arrows: 'large', angle: 0.7 });

  const firstDistance = Math.hypot(call.x1 - call.x3, call.y1 - call.y3);
  const secondDistance = Math.hypot(call.x2 - call.x3, call.y2 - call.y3);
  assert.ok(Math.abs(firstDistance - length) < 1e-9, `corner 1 at the slant length (${firstDistance})`);
  assert.ok(Math.abs(secondDistance - length) < 1e-9, `corner 2 at the slant length (${secondDistance})`);
  assert.ok(Math.abs(firstDistance - secondDistance) < 1e-12, 'isosceles');
}
{
  // THE TIP ANGLE. The angle at the tip between the two base corners is twice the half angle -- measured
  // from the emitted triangle, so it is a statement about the shape and not about the constant.
  const call = emitOne({ angle: 0.4, linkWidth: 3, sizeFactor: 1 });
  const toFirst = Math.atan2(call.y1 - call.y3, call.x1 - call.x3);
  const toSecond = Math.atan2(call.y2 - call.y3, call.x2 - call.x3);
  let between = Math.abs(toFirst - toSecond);
  if (between > Math.PI) between = 2 * Math.PI - between;
  assert.ok(Math.abs(between - 2 * ARROW_HALF_ANGLE) < 1e-9,
    `tip angle is 2 x the half angle (${between} vs ${2 * ARROW_HALF_ANGLE})`);
}
{
  // THE AXIS PROJECTION IS `ARROW_AXIS_RATIO * length`, derived from the triangle rather than asserted as
  // arithmetic. This is the number two call sites use to shorten links, so it is the most consequential
  // relationship in the module.
  const length = arrowLength(2, 1, 1, 'normal');
  const angle = 0.9;
  const call = emitOne({ x: 5, y: 6, linkWidth: 2, sizeFactor: 1, angle });

  // Project each base corner back onto the link direction. The head extends backwards, so the projection
  // of (corner - tip) onto the FORWARD direction is negative; its magnitude is the axial reach.
  const axialReach = corner => -(
    (corner.x - call.x3) * Math.cos(angle) + (corner.y - call.y3) * Math.sin(angle)
  );
  const firstReach = axialReach({ x: call.x1, y: call.y1 });
  const secondReach = axialReach({ x: call.x2, y: call.y2 });
  assert.ok(Math.abs(firstReach - ARROW_AXIS_RATIO * length) < 1e-9,
    `axial reach is the ratio times the slant length (${firstReach})`);
  assert.ok(Math.abs(secondReach - firstReach) < 1e-12, 'both corners reach back equally');
  // Strictly less than the slant length, which is the whole reason the ratio exists.
  assert.ok(firstReach < length - 1e-9, `${firstReach} is less than the slant length ${length}`);
}
{
  // THE HEAD POINTS ALONG THE LINK, with the base BEHIND the tip -- the reversal by PI is what does this.
  // Without it the head would stick out past the node it terminates at.
  //
  // At angle 0 the link runs along +x, so the tip is the rightmost point and both corners are to its left.
  const call = emitOne({ x: 0, y: 0, angle: 0, linkWidth: 2, sizeFactor: 1 });
  assert.ok(call.x1 < call.x3, 'corner 1 is behind the tip');
  assert.ok(call.x2 < call.x3, 'corner 2 is behind the tip');
  // And symmetric about the link axis, which at angle 0 means equal and opposite y.
  assert.ok(Math.abs(call.y1 + call.y2) < 1e-12, `symmetric about the axis (${call.y1}, ${call.y2})`);
  assert.ok(Math.abs(call.y1) > 1e-9, 'and genuinely spread, not collapsed onto the axis');
  assert.ok(Math.abs(call.x1 - call.x2) < 1e-12, 'the base is perpendicular to the link');
}
{
  // Symmetry holds at an arbitrary angle too, stated as "the base midpoint lies on the link axis behind
  // the tip". That is angle-independent, so it needs no per-angle expected values.
  [0, 0.3, 1.2, Math.PI / 2, 2.5, Math.PI, -0.8, 5.9].forEach(angle => {
    const call = emitOne({ x: 3, y: -4, angle, linkWidth: 2, sizeFactor: 1 });
    const midX = (call.x1 + call.x2) / 2;
    const midY = (call.y1 + call.y2) / 2;
    // The midpoint should sit exactly along the reversed direction from the tip.
    const expectedX = call.x3 - ARROW_AXIS_RATIO * arrowLength(2, 1, 1, 'normal') * Math.cos(angle);
    const expectedY = call.y3 - ARROW_AXIS_RATIO * arrowLength(2, 1, 1, 'normal') * Math.sin(angle);
    assert.ok(Math.abs(midX - expectedX) < 1e-9, `angle ${angle}: base midpoint x`);
    assert.ok(Math.abs(midY - expectedY) < 1e-9, `angle ${angle}: base midpoint y`);
    // The cross product of the link direction with the base direction is non-zero, i.e. the base really
    // spans across the link rather than along it.
    const baseCross = (call.x2 - call.x1) * Math.sin(angle) - (call.y2 - call.y1) * Math.cos(angle);
    assert.ok(Math.abs(baseCross) > 1e-9, `angle ${angle}: the base crosses the axis`);
  });
}
{
  // THE BASE WIDTH is twice the slant length times the sine of the half angle -- the other half of the
  // triangle's geometry, and the one a wrong half-angle would change without touching the axial reach.
  const length = arrowLength(2, 1, 1, 'normal');
  const call = emitOne({ angle: 1.1, linkWidth: 2, sizeFactor: 1 });
  const baseWidth = Math.hypot(call.x2 - call.x1, call.y2 - call.y1);
  assert.ok(Math.abs(baseWidth - 2 * length * Math.sin(ARROW_HALF_ANGLE)) < 1e-9,
    `base width (${baseWidth})`);
  // Narrower than it is long, which is what an acute tip angle means.
  assert.ok(baseWidth < length, 'a long thin head, not a squat one');
}
{
  // ROTATION IS RIGID: the same arrowhead at two angles has the same side lengths. So `angle` only rotates,
  // and cannot stretch the head.
  const measure = angle => {
    const call = emitOne({ x: 7, y: 8, angle, linkWidth: 3, sizeFactor: 2, arrows: 'large' });
    return [
      Math.hypot(call.x1 - call.x3, call.y1 - call.y3),
      Math.hypot(call.x2 - call.x3, call.y2 - call.y3),
      Math.hypot(call.x2 - call.x1, call.y2 - call.y1),
    ];
  };
  const reference = measure(0);
  [0.5, 1.7, 3.1, -2.2].forEach(angle => {
    measure(angle).forEach((side, index) => {
      assert.ok(Math.abs(side - reference[index]) < 1e-9, `angle ${angle}: side ${index} unchanged`);
    });
  });
}
{
  // TRANSLATION IS RIGID TOO: moving the tip moves the whole triangle by the same offset.
  const base = emitOne({ x: 0, y: 0, angle: 0.6, linkWidth: 2, sizeFactor: 1 });
  const moved = emitOne({ x: 50, y: -30, angle: 0.6, linkWidth: 2, sizeFactor: 1 });
  assert.ok(Math.abs((moved.x1 - base.x1) - 50) < 1e-9, 'corner 1 moved with the tip');
  assert.ok(Math.abs((moved.y1 - base.y1) + 30) < 1e-9);
  assert.ok(Math.abs((moved.x2 - base.x2) - 50) < 1e-9, 'corner 2 too');
  assert.ok(Math.abs((moved.y2 - base.y2) + 30) < 1e-9);
}
{
  // `options.arrows` REACHES `arrowLength`, so the preset actually drives the emitted size. Checked by
  // comparing the emitted slant length against `arrowLength` for each name.
  Object.keys(ARROW_SIZES).forEach(name => {
    const call = emitOne({ arrows: name, linkWidth: 2, scale: 1, sizeFactor: 1, angle: 0 });
    const emitted = Math.hypot(call.x1 - call.x3, call.y1 - call.y3);
    assert.ok(Math.abs(emitted - arrowLength(2, 1, 1, name)) < 1e-9, `${name} drives the emitted size`);
  });
  // And the sizes are ordered in the emitted geometry, not just in the table.
  const emittedFor = name => {
    const call = emitOne({ arrows: name, linkWidth: 2, sizeFactor: 1, angle: 0 });
    return Math.hypot(call.x1 - call.x3, call.y1 - call.y3);
  };
  assert.ok(emittedFor('small') < emittedFor('normal'), 'small is smaller');
  assert.ok(emittedFor('normal') < emittedFor('large'));
  assert.ok(emittedFor('large') < emittedFor('xlarge'));
}
{
  // A BAD `arrows` OPTION propagates NaN into every base coordinate -- the same preserved degeneracy as
  // `arrowLength`, now shown at the point where it would reach the renderer. The TIP stays finite, since it
  // is passed through untouched, which is what makes the failure a malformed triangle rather than a throw.
  const call = emitOne({ x: 11, y: 22, arrows: 'enormous' });
  assert.ok(Number.isNaN(call.x1) && Number.isNaN(call.y1), 'corner 1 is NaN');
  assert.ok(Number.isNaN(call.x2) && Number.isNaN(call.y2), 'corner 2 is NaN');
  assert.strictEqual(call.x3, 11, 'but the tip is untouched');
  assert.strictEqual(call.y3, 22);
}
{
  // A ZERO-LENGTH HEAD collapses all three vertices onto the tip rather than throwing or inverting.
  const call = emitOne({ x: 4, y: 5, linkWidth: 0, sizeFactor: 0, angle: 1 });
  assert.ok(Math.abs(call.x1 - 4) < 1e-12 && Math.abs(call.y1 - 5) < 1e-12);
  assert.ok(Math.abs(call.x2 - 4) < 1e-12 && Math.abs(call.y2 - 5) < 1e-12);
  assert.strictEqual(call.x3, 4);
}
{
  // A NEGATIVE scale flips the head to point backwards rather than producing a degenerate shape. Not a
  // case any caller produces -- pinned only so the behaviour is known rather than assumed to be guarded.
  const call = emitOne({ x: 0, y: 0, angle: 0, linkWidth: 2, sizeFactor: 1, scale: -1 });
  assert.ok(call.x1 > call.x3, 'the base ends up in front of the tip');
  assert.ok(Number.isFinite(call.x1) && Number.isFinite(call.y1), 'still finite');
}

console.log('MODULE: all assertions passed');
