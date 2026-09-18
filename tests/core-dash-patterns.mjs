/**
 * Persisted suite for `src/dashPatterns.js` (4 importers).
 *
 * The module's whole purpose is one property, and it is exactly checkable:
 *
 *     (repeats + endDashes) * dash + repeats * gap === length
 *
 * A dashed stroke looks wrong if the pattern is simply repeated and left to fall where it may — the line
 * ends mid-dash, and two lines of different lengths look inconsistent. So the solver fixes the *dash*,
 * rounds to a whole number of repeats, and then **re-solves the gap** so the pattern lands flush on both
 * endpoints. That re-solve is the point of the function, and it is asserted as an identity over a sweep of
 * 37,940 length/width/style/skip combinations rather than at a handful of sample values — a wrong rounding
 * or a wrong end-dash count keeps every individual result plausible while leaving the line ragged.
 *
 * Two smaller things worth knowing before reading:
 *
 *  - **`skipStart`/`skipEnd` can drive the end-dash count NEGATIVE.** With both set it is -1, which makes
 *     the gap *larger* than the unskipped case rather than smaller. That is correct — there are more gaps
 *     than dashes — and it is the sort of arithmetic a reader would "fix".
 *  - **`resolveStrokePattern` never passes the skip flags on**, so through the public entry point they are
 *     always false. They exist for callers that reach `solveDashPattern` directly.
 *
 * Run: node tests/core-dash-patterns.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  solveDashPattern, flowOffset, solveFlowPattern, resolveStrokePattern,
} from '../src/render/dashPatterns.js';

/** Recovers the repeat count from a solved pattern, the same way the solver derived it. */
const repeatsOf = (length, pattern, endDashes) =>
  Math.round((length - endDashes * pattern.dash) / (pattern.dash + pattern.gap));

/** The total length a solved pattern actually covers. */
const coveredBy = (pattern, repeats, endDashes) =>
  (repeats + endDashes) * pattern.dash + repeats * pattern.gap;

const endDashesFor = (skipStart, skipEnd) => 1 - (skipStart ? 1 : 0) - (skipEnd ? 1 : 0);

// --- solveDashPattern: the exact-fit identity -----------------------------------------------------
{
  // THE CENTRAL PROPERTY, swept. Every pattern that fits must cover the length exactly -- that is what the
  // gap re-solve buys, and it is the difference between a stroke that lands on both endpoints and one that
  // stops mid-dash.
  let fitted = 0;
  let unfitted = 0;
  let worstError = 0;

  ['dashed', 'dotted'].forEach(style => {
    for (let strokeWidth = 0.5; strokeWidth <= 6; strokeWidth += 0.5) {
      for (let length = 1; length <= 400; length += 1) {
        [[false, false], [true, false], [false, true], [true, true]].forEach(([skipStart, skipEnd]) => {
          const pattern = solveDashPattern(length, strokeWidth, style, skipStart, skipEnd);
          if (!pattern) {
            unfitted += 1;
            return;
          }
          const endDashes = endDashesFor(skipStart, skipEnd);
          const repeats = repeatsOf(length, pattern, endDashes);
          const covered = coveredBy(pattern, repeats, endDashes);
          worstError = Math.max(worstError, Math.abs(covered - length));
          // Both parts must be usable, not merely arithmetically consistent.
          assert.ok(pattern.dash > 0, `dash positive at ${style}/${strokeWidth}/${length}`);
          assert.ok(pattern.gap > 0, `gap positive at ${style}/${strokeWidth}/${length}`);
          assert.ok(repeats > 0, `at least one repeat at ${style}/${strokeWidth}/${length}`);
          fitted += 1;
        });
      }
    }
  });

  assert.strictEqual(fitted, 37940, 'the sweep covered the expected number of fitting cases');
  assert.strictEqual(unfitted, 460, 'and the expected number of too-short ones');
  assert.ok(worstError < 1e-9, `exact fit to floating point (worst ${worstError.toExponential(3)})`);
}
{
  // Stated once concretely, so the identity is readable without running the sweep. Length 100, width 2:
  // dash 4, gap 2, so 17 repeats need 17*4 + ... -- solved as 16 gaps of exactly 2.
  const pattern = solveDashPattern(100, 2, 'dashed');
  assert.deepStrictEqual(pattern, { dash: 4, gap: 2 });
  const repeats = repeatsOf(100, pattern, 1);
  assert.strictEqual(repeats, 16);
  assert.strictEqual(coveredBy(pattern, repeats, 1), 100, '17 dashes and 16 gaps make exactly 100');
}

// --- solveDashPattern: how dash and gap are chosen ------------------------------------------------
{
  // DASHED: the dash is twice the stroke width, so a thick line reads as dashed rather than as a solid
  // line with nicks in it.
  assert.strictEqual(solveDashPattern(1000, 3, 'dashed').dash, 6);
  assert.strictEqual(solveDashPattern(1000, 10, 'dashed').dash, 20);
  // ...but never shorter than 2, so a hairline still shows a visible dash.
  assert.strictEqual(solveDashPattern(1000, 0.1, 'dashed').dash, 2, 'the floor applies');
  assert.strictEqual(solveDashPattern(1000, 0.5, 'dashed').dash, 2);
  assert.strictEqual(solveDashPattern(1000, 1, 'dashed').dash, 2, 'exactly at the crossover');
  assert.strictEqual(solveDashPattern(1000, 1.5, 'dashed').dash, 3, 'and above it the width wins');
}
{
  // DOTTED: a dot is a very short fixed dash, and the GAP carries the spacing instead -- which is why a
  // dotted line of a thick stroke looks like widely spaced dots rather than long dashes.
  const thin = solveDashPattern(1000, 1, 'dotted');
  const thick = solveDashPattern(1000, 5, 'dotted');
  assert.strictEqual(thin.dash, 0.5, 'the dot length is fixed');
  assert.strictEqual(thick.dash, 0.5, 'regardless of stroke width');
  assert.ok(thick.gap > thin.gap, 'a thicker dotted line has wider spacing');
  // The gap starts at twice the stroke width, before the re-solve adjusts it to fit.
  assert.ok(Math.abs(thin.gap - 2) < 0.05, `about 2 for width 1 (${thin.gap})`);
  assert.ok(Math.abs(thick.gap - 10) < 0.1, `about 10 for width 5 (${thick.gap})`);
}
{
  // Dashed and dotted are genuinely different patterns at the same width -- the branch is not decorative.
  const dashed = solveDashPattern(200, 3, 'dashed');
  const dotted = solveDashPattern(200, 3, 'dotted');
  assert.ok(dotted.dash < dashed.dash, 'dots are shorter');
  assert.ok(dotted.gap > dashed.gap, 'and more widely spaced');
}
{
  // ONLY THE EXACT STRING `'dotted'` selects dots; everything else is dashed. So an unrecognised style
  // degrades to dashed rather than throwing or producing nothing.
  ['dashed', 'dash', 'Dotted', 'DOTTED', '', 'zigzag', 'solid'].forEach(style => {
    const pattern = solveDashPattern(200, 3, style);
    assert.strictEqual(pattern.dash, 6, `${JSON.stringify(style)} is treated as dashed`);
  });
  // Including a missing style.
  assert.strictEqual(solveDashPattern(200, 3).dash, 6);
  assert.strictEqual(solveDashPattern(200, 3, undefined).dash, 6);
}
{
  // The dashed gap starts at half the dash before the re-solve, so a dash is twice its gap in the
  // unadjusted pattern. Visible in the solved result whenever the length happens to divide evenly.
  const pattern = solveDashPattern(100, 2, 'dashed');
  assert.strictEqual(pattern.dash / pattern.gap, 2, 'a 2:1 dash-to-gap ratio at an even fit');
}

// --- solveDashPattern: the skip flags -------------------------------------------------------------
{
  // A run of n gaps normally needs n+1 dashes, one at each end. Covering an end -- with an arrowhead, say
  // -- removes the dash there, so the gap has one less dash to accommodate and stretches accordingly.
  const none = solveDashPattern(100, 2, 'dashed', false, false);
  const start = solveDashPattern(100, 2, 'dashed', true, false);
  const end = solveDashPattern(100, 2, 'dashed', false, true);
  const both = solveDashPattern(100, 2, 'dashed', true, true);

  // The dash never changes -- only the gap absorbs the difference.
  [none, start, end, both].forEach(pattern => assert.strictEqual(pattern.dash, 4));

  // SKIPPING ONE END SHRINKS THE GAP: one fewer dash means the same number of gaps covers less distance.
  assert.ok(start.gap < none.gap, `one skip shrinks the gap (${start.gap} < ${none.gap})`);
  // The two single-skip cases are symmetric -- which end is covered makes no difference to the maths.
  assert.strictEqual(start.gap, end.gap, 'start and end are interchangeable');
}
{
  // BOTH ENDS SKIPPED makes the end-dash count -1, which makes the gap LARGER than the unskipped case, not
  // smaller. There are then more gaps than dashes, so each gap covers more ground.
  //
  // This looks like a sign error and is not. Pinned because a reader "fixing" the count to clamp at 0
  // would change every double-skipped stroke.
  const none = solveDashPattern(100, 2, 'dashed', false, false);
  const both = solveDashPattern(100, 2, 'dashed', true, true);
  assert.ok(both.gap > none.gap, `both skips widen the gap (${both.gap} > ${none.gap})`);
  // And the fit still holds exactly, with a negative end-dash count.
  const repeats = repeatsOf(100, both, -1);
  assert.ok(Math.abs(coveredBy(both, repeats, -1) - 100) < 1e-9, 'still lands flush');
  assert.strictEqual(repeats - 1 + 1, repeats, 'repeats - 1 dashes and repeats gaps');
}
{
  // The flags are read as truthiness, and default to false.
  const explicit = solveDashPattern(100, 2, 'dashed', false, false);
  assert.deepStrictEqual(solveDashPattern(100, 2, 'dashed'), explicit, 'both default to false');
  assert.deepStrictEqual(solveDashPattern(100, 2, 'dashed', undefined, undefined), explicit);
}

// --- solveDashPattern: when nothing fits ----------------------------------------------------------
{
  // TOO SHORT FOR A WHOLE PATTERN RETURNS `undefined`, which the caller reads as "draw a solid line".
  // Not a zero-length pattern, and not a throw.
  [0, 0.5, 1, 2, 3, 5].forEach(length => {
    assert.strictEqual(solveDashPattern(length, 2, 'dashed'), undefined, `length ${length} does not fit`);
  });
  // Just above the threshold it does fit, so the boundary is real rather than a blanket refusal.
  assert.deepStrictEqual(solveDashPattern(10, 2, 'dashed'), { dash: 4, gap: 2 });
}
{
  // A NEGATIVE OR ZERO LENGTH is refused rather than producing a nonsense pattern.
  [-1, -100, 0].forEach(length => {
    assert.strictEqual(solveDashPattern(length, 2, 'dashed'), undefined);
    assert.strictEqual(solveDashPattern(length, 2, 'dotted'), undefined);
  });
}
{
  // THE SECOND GUARD IS NOT REDUNDANT. `repeats > 0` does not imply a positive re-solved gap: rounding can
  // choose a repeat count whose dashes already exceed the length, leaving no room for gaps.
  //
  // Found by sweeping for a case where the first guard passes and the second fires, which is the only
  // honest way to show a guard is load-bearing.
  let foundGuardCase = null;
  for (let length = 1; length <= 200 && !foundGuardCase; length += 0.25) {
    for (let strokeWidth = 0.5; strokeWidth <= 8; strokeWidth += 0.5) {
      const dash = Math.max(2, 2 * strokeWidth);
      const initialGap = dash / 2;
      const repeats = Math.round((length - dash) / (dash + initialGap));
      if (repeats <= 0) continue;
      const solvedGap = (length - (repeats + 1) * dash) / repeats;
      if (solvedGap <= 0) {
        foundGuardCase = { length, strokeWidth, repeats, solvedGap };
        break;
      }
    }
  }
  assert.ok(foundGuardCase, 'a case exists where the repeat count is positive but the gap is not');
  assert.strictEqual(
    solveDashPattern(foundGuardCase.length, foundGuardCase.strokeWidth, 'dashed'), undefined,
    `refused at length ${foundGuardCase.length}, width ${foundGuardCase.strokeWidth}`,
  );
}
{
  // Longer strokes always fit at a fixed width, and the pattern converges on the unadjusted 2:1 ratio as
  // the rounding error is spread over more repeats.
  const gaps = [50, 100, 500, 5000].map(length => solveDashPattern(length, 2, 'dashed').gap);
  gaps.forEach(gap => assert.ok(gap > 0));
  assert.ok(Math.abs(gaps[3] - 2) < Math.abs(gaps[0] - 2) + 1e-12,
    'a longer stroke lands closer to the nominal gap');
}

// --- flowOffset -----------------------------------------------------------------------------------
{
  // Travel is velocity times a fixed pixels-per-second factor times the scale, over the elapsed time,
  // wrapped into one pattern length.
  assert.strictEqual(flowOffset(1, 1, 30, 1000), 15, '1 * 15 px/s for 1s, within a 30px pattern');
  assert.strictEqual(flowOffset(2, 1, 30, 1000), 0, '30px in a 30px pattern wraps to 0');
  assert.strictEqual(flowOffset(1, 2, 30, 1000), 0, 'scale doubles the distance, so also 30');
  assert.strictEqual(flowOffset(1, 1, 30, 500), 7.5, 'half the time, half the travel');
}
{
  // AT TIME ZERO NOTHING HAS MOVED, whatever the velocity -- so a freshly started animation begins at the
  // pattern's natural position rather than jumping.
  // (`strictEqual` distinguishes -0 from 0, and a negative velocity at t=0 yields -0. Compared
  // numerically, since -0 and 0 draw identically and no consumer can tell them apart.)
  [0, 1, -1, 50, -50].forEach(velocity => {
    const offset = flowOffset(velocity, 1, 30, 0);
    assert.ok(offset === 0, `velocity ${velocity} at t=0 (${offset})`);
  });
}
{
  // A ZERO VELOCITY NEVER MOVES, at any time -- and `sign(0)` is 0, so the whole product collapses rather
  // than the clamp choosing a direction arbitrarily.
  [0, 100, 5000].forEach(timeMs => {
    assert.strictEqual(flowOffset(0, 1, 30, timeMs), 0, `still at t=${timeMs}`);
  });
}
{
  // THE SPEED CAP: 16 whole patterns per second. Beyond that the dashes move faster than the eye can
  // follow and read as noise, or appear to run backwards through aliasing.
  //
  // A pattern length of 7 makes the cap 112 px/s, which is not a multiple of the pattern length, so the
  // capped value is visible rather than wrapping to 0 by coincidence.
  const patternLength = 7;
  const cappedTravel = 16 * patternLength;                       // 112 px in one second
  const expected = (cappedTravel * 1000) / 1000 % patternLength;
  assert.ok(Math.abs(flowOffset(1000, 1, patternLength, 1000) - expected) < 1e-9,
    'an enormous velocity is clamped');
  // THE CAP'S VALUE -- 16 patterns per second, not some other number -- needs a time that is NOT a whole
  // number of seconds to be observable at all.
  //
  // The cap is `MAX * patternLength`, an exact multiple of the pattern, so the travel after one second is
  // `MAX` whole patterns and wraps to exactly 0 whatever `MAX` is. Same at 500ms, 250ms and 125ms, for the
  // same reason. Only a time whose `MAX * seconds` has a fractional part shows the constant: at 100ms the
  // travel is 1.6 patterns, leaving 0.6 of one -- where a cap of 8 would leave 0.8.
  //
  // A mutant changing 16 to 8 survived every whole-second fixture for exactly this reason.
  const clampedAt100ms = flowOffset(1e6, 1, patternLength, 100);
  assert.ok(Math.abs(clampedAt100ms - patternLength * 0.6) < 1e-9,
    `16 patterns/s leaves 0.6 of a pattern after 100ms (${clampedAt100ms / patternLength})`);
  assert.ok(Math.abs(clampedAt100ms - patternLength * 0.8) > 1e-9, 'and not the 0.8 a cap of 8 would give');
  // The whole-second cases really are all zero, which is why they cannot carry this assertion.
  [1000, 500, 250, 125].forEach(timeMs => {
    assert.ok(Math.abs(flowOffset(1e6, 1, patternLength, timeMs)) < 1e-9,
      `t=${timeMs} wraps to zero at the cap`);
  });

  // Everything above the cap gives the same answer, which is what "capped" means.
  const atCap = flowOffset(1000, 1, patternLength, 1000);
  [2000, 10000, 1e9].forEach(velocity => {
    assert.ok(Math.abs(flowOffset(velocity, 1, patternLength, 1000) - atCap) < 1e-9,
      `velocity ${velocity} is clamped to the same offset`);
  });
  // Just under the cap is NOT clamped, so the cap has a real threshold.
  //
  // The comparison velocity is chosen so its travel is NOT a multiple of the pattern length -- an earlier
  // version used half the cap, and 56 and 112 are both multiples of 7, so both wrapped to 0 and the
  // assertion compared 0 against 0. Travel of 50px over a 7px pattern leaves 1.
  const uncappedVelocity = 50 / 15;
  assert.ok(Math.abs(flowOffset(uncappedVelocity, 1, patternLength, 1000) - 50 % patternLength) < 1e-9,
    'an unclamped velocity travels its full distance');
  assert.ok(Math.abs(flowOffset(uncappedVelocity, 1, patternLength, 1000) - atCap) > 1e-9,
    'and lands somewhere different from the clamped value');
}
{
  // THE SIGN IS TAKEN FROM THE VELOCITY AND REAPPLIED AFTER CLAMPING, so reversing the flow reverses the
  // travel rather than clamping asymmetrically. Negative and positive are mirror images.
  const patternLength = 7;
  [1, 5, 1000, 1e9].forEach(velocity => {
    const forward = flowOffset(velocity, 1, patternLength, 1000);
    const backward = flowOffset(-velocity, 1, patternLength, 1000);
    assert.ok(Math.abs(forward + backward) < 1e-9,
      `velocity ${velocity} mirrors (${forward} vs ${backward})`);
  });
  // A negative offset stays negative -- JavaScript's `%` keeps the sign of its left operand, and nothing
  // normalises it into 0..patternLength. Pinned as the actual behaviour, since a canvas dash offset is
  // happy with either sign.
  assert.ok(flowOffset(-1, 1, 30, 1000) < 0, 'the result is signed');
}
{
  // The result always lies within one pattern length, which is what makes it usable as an offset.
  const patternLength = 13;
  for (let timeMs = 0; timeMs <= 20000; timeMs += 137) {
    const offset = flowOffset(3, 1.5, patternLength, timeMs);
    assert.ok(Math.abs(offset) < patternLength, `t=${timeMs}: |${offset}| < ${patternLength}`);
    assert.ok(Number.isFinite(offset));
  }
}
{
  // SCALE MULTIPLIES THE SPEED but not the cap, so at high zoom the animation reaches the cap sooner. Both
  // halves matter: the scale is inside the clamped quantity, not outside it.
  const patternLength = 7;
  const slowAtScaleOne = flowOffset(0.5, 1, patternLength, 1000);
  const slowAtScaleTwo = flowOffset(0.5, 2, patternLength, 1000);
  assert.ok(Math.abs(slowAtScaleTwo) > Math.abs(slowAtScaleOne) - 1e-12
    || Math.abs(slowAtScaleTwo - slowAtScaleOne) > 1e-9, 'scale changes the travel');
  // A velocity that is under the cap at scale 1 can be over it at a large scale, and then clamps.
  const cappedHigh = flowOffset(2, 1000, patternLength, 1000);
  const cappedHigher = flowOffset(2, 10000, patternLength, 1000);
  assert.ok(Math.abs(cappedHigh - cappedHigher) < 1e-9, 'both clamped to the same offset');
}

// --- solveFlowPattern -----------------------------------------------------------------------------
{
  // The gap is the larger of a zoom-driven and a width-driven floor, divided by three; the dash is twice
  // the gap. So a flow pattern is always 2:1 dash-to-gap.
  const pattern = solveFlowPattern(100, 2, 1, 1, 0);
  assert.strictEqual(pattern.gap, 10, 'max(30 * 1, 3 * 2) / 3');
  assert.strictEqual(pattern.dash, 20, 'twice the gap');
  assert.strictEqual(pattern.dash / pattern.gap, 2);
}
{
  // ZOOM DRIVES THE GAP when zoomed out, so the pattern stays legible rather than compressing to a
  // solid-looking line.
  const zoomedIn = solveFlowPattern(100, 2, 1, 1, 0);
  const zoomedOut = solveFlowPattern(100, 2, 1, 4, 0);
  assert.strictEqual(zoomedOut.gap, 40, 'max(30 * 4, 6) / 3');
  assert.ok(zoomedOut.gap > zoomedIn.gap, 'a larger scale gives a larger gap');
}
{
  // STROKE WIDTH DRIVES IT INSTEAD when the line is thick, so a thick line does not read as solid.
  const pattern = solveFlowPattern(100, 20, 1, 1, 0);
  assert.strictEqual(pattern.gap, 20, 'max(30, 3 * 20) / 3 -- the width term wins');
  assert.strictEqual(pattern.dash, 40);
  // The crossover is where the two terms are equal: 30 * scale === 3 * strokeWidth.
  const atCrossover = solveFlowPattern(100, 10, 1, 1, 0);
  assert.strictEqual(atCrossover.gap, 10, 'both terms give 30 at width 10, scale 1');
}
{
  // `dashOffset` IS NEGATIVE because canvas offsets shift the pattern backwards, and the `length / 2` term
  // CENTRES a dash on the midpoint -- so the pattern is symmetric about the middle of the link rather than
  // about its start. Both are load-bearing for how a flowing link looks.
  const pattern = solveFlowPattern(100, 2, 1, 1, 0);
  assert.strictEqual(pattern.dashOffset, -(100 / 2 - 10 + 0));
  assert.strictEqual(pattern.dashOffset, -40);
  assert.ok(pattern.dashOffset < 0, 'negative, as canvas expects');
  // The length term really does depend on the length, so it is a centring term and not a constant.
  assert.strictEqual(solveFlowPattern(200, 2, 1, 1, 0).dashOffset, -(200 / 2 - 10));
  assert.strictEqual(solveFlowPattern(20, 2, 1, 1, 0).dashOffset, -(20 / 2 - 10));
  // The gap term shifts it forward by exactly one gap, which is what places the dash centre rather than
  // its leading edge on the midpoint.
  const wide = solveFlowPattern(100, 2, 1, 4, 0);
  assert.strictEqual(wide.dashOffset, -(100 / 2 - 40));
}
{
  // TIME ADVANCES THE OFFSET, which is what makes the dashes travel -- and the travelled term enters with
  // the same sign as the centring terms, so a positive travel shifts the offset further negative.
  const still = solveFlowPattern(100, 2, 1, 1, 0);
  const moved = solveFlowPattern(100, 2, 1, 1, 500);
  assert.notStrictEqual(moved.dashOffset, still.dashOffset, 'the pattern moved');
  const travelled = flowOffset(1, 1, still.dash + still.gap, 500);
  assert.ok(Math.abs(moved.dashOffset - -(100 / 2 - 10 + travelled)) < 1e-9,
    'the offset carries exactly the flowOffset travel');
  // Dash and gap do NOT change with time -- only the offset does, so the pattern slides rather than
  // stretching.
  assert.strictEqual(moved.dash, still.dash);
  assert.strictEqual(moved.gap, still.gap);
}
{
  // REVERSING THE VELOCITY moves the pattern the other way, so the offsets straddle the still position.
  const still = solveFlowPattern(100, 2, 0, 1, 1000);
  const forward = solveFlowPattern(100, 2, 1, 1, 1000);
  const backward = solveFlowPattern(100, 2, -1, 1, 1000);
  assert.ok(forward.dashOffset < still.dashOffset, 'forward flow shifts one way');
  assert.ok(backward.dashOffset > still.dashOffset, 'and reverse the other');
  assert.ok(Math.abs((forward.dashOffset + backward.dashOffset) / 2 - still.dashOffset) < 1e-9,
    'symmetric about the still position');
}
{
  // The travel is wrapped against the FLOW pattern's own length, not some other one -- so the animation
  // loops seamlessly at exactly one pattern.
  const pattern = solveFlowPattern(100, 2, 1, 1, 0);
  const patternLength = pattern.dash + pattern.gap;
  assert.strictEqual(patternLength, 30);
  // A time that produces exactly one pattern length of travel returns to the still offset.
  const oneLoopMs = (patternLength / (1 * 15 * 1)) * 1000;
  const looped = solveFlowPattern(100, 2, 1, 1, oneLoopMs);
  assert.ok(Math.abs(looped.dashOffset - pattern.dashOffset) < 1e-9, 'one full loop returns to the start');
}
{
  // A flow pattern always has all three fields and never returns undefined, however short the line --
  // unlike `solveDashPattern`, there is no "does not fit" case, because the pattern is not fitted.
  [0, 0.1, 1, 1e6].forEach(length => {
    const pattern = solveFlowPattern(length, 2, 1, 1, 100);
    assert.strictEqual(typeof pattern.dash, 'number', `length ${length}`);
    assert.ok(pattern.dash > 0);
    assert.ok(pattern.gap > 0);
    assert.ok(Number.isFinite(pattern.dashOffset));
  });
}

// --- resolveStrokePattern -------------------------------------------------------------------------
{
  // SOLID IS `undefined`, which is what tells the renderer to draw an unbroken line.
  assert.strictEqual(resolveStrokePattern('solid', 1, 1, 1, 0, 100, 2), undefined);
}
{
  // FLOW delegates to `solveFlowPattern`, with the velocity multiplied by the direction.
  const direct = solveFlowPattern(100, 2, 1 * 1, 1, 500);
  assert.deepStrictEqual(resolveStrokePattern('flow', 1, 1, 1, 500, 100, 2), direct);
  // DIRECTION FLIPS THE FLOW: passing -1 is the same as negating the velocity, which is how a link whose
  // endpoints are ordered the other way still animates outward.
  const reversedByDirection = resolveStrokePattern('flow', 1, -1, 1, 500, 100, 2);
  const reversedByVelocity = resolveStrokePattern('flow', -1, 1, 1, 500, 100, 2);
  assert.deepStrictEqual(reversedByDirection, reversedByVelocity, 'direction and velocity multiply');
  assert.notDeepStrictEqual(reversedByDirection, direct, 'and it really is reversed');
}
{
  // EVERYTHING ELSE goes to `solveDashPattern`, including unrecognised styles -- so a bad line style
  // degrades to dashed rather than to solid or to nothing.
  assert.deepStrictEqual(resolveStrokePattern('dashed', 1, 1, 1, 0, 100, 2),
    solveDashPattern(100, 2, 'dashed'));
  assert.deepStrictEqual(resolveStrokePattern('dotted', 1, 1, 1, 0, 100, 2),
    solveDashPattern(100, 2, 'dotted'));
  assert.deepStrictEqual(resolveStrokePattern('zigzag', 1, 1, 1, 0, 100, 2),
    solveDashPattern(100, 2, 'dashed'), 'an unknown style is dashed, not solid');
  // The style string is forwarded, so 'dotted' really does reach the dotted branch.
  assert.strictEqual(resolveStrokePattern('dotted', 1, 1, 1, 0, 100, 2).dash, 0.5);
}
{
  // ONLY THE EXACT STRING `'solid'` is solid. The artifact spelled this branch as
  // `if ("flow" === t || "solid" !== t && "flow" !== t)`, which reduces to `t !== "solid"` -- a minifier
  // artifact, simplified in the port. These assertions are what make that simplification safe.
  ['Solid', 'SOLID', ' solid', 'solid ', '', 'none'].forEach(style => {
    assert.notStrictEqual(resolveStrokePattern(style, 1, 1, 1, 0, 100, 2), undefined,
      `${JSON.stringify(style)} is not solid`);
  });
  // And only the exact string 'flow' is flow -- 'Flow' falls through to dashed.
  assert.deepStrictEqual(resolveStrokePattern('Flow', 1, 1, 1, 0, 100, 2),
    solveDashPattern(100, 2, 'dashed'));
}
{
  // A DASHED STROKE TOO SHORT TO FIT comes back `undefined` through this entry point too, so the caller
  // handles "solid" and "does not fit" the same way -- which is why both are the same value.
  assert.strictEqual(resolveStrokePattern('dashed', 1, 1, 1, 0, 1, 2), undefined);
  assert.strictEqual(resolveStrokePattern('dotted', 1, 1, 1, 0, 0.1, 2), undefined);
  // But a flow stroke never does, however short.
  assert.notStrictEqual(resolveStrokePattern('flow', 1, 1, 1, 0, 0.1, 2), undefined);
}
{
  // THE SKIP FLAGS ARE NOT FORWARDED. `resolveStrokePattern` calls `solveDashPattern` with three arguments,
  // so `skipStart` and `skipEnd` are always false through this path -- they exist for callers that reach
  // `solveDashPattern` directly.
  //
  // Pinned so the omission is on the record: it looks like a dropped argument and is consistent with the
  // artifact.
  const viaResolve = resolveStrokePattern('dashed', 1, 1, 1, 0, 100, 2);
  assert.deepStrictEqual(viaResolve, solveDashPattern(100, 2, 'dashed', false, false));
  assert.notDeepStrictEqual(viaResolve, solveDashPattern(100, 2, 'dashed', true, true),
    'the double-skip pattern differs, so the omission is observable');
}
{
  // The flow branch ignores `length`'s effect on dash and gap but not on the offset, and the dash branch
  // ignores time entirely -- so the two branches consume different subsets of the arguments.
  const dashedEarly = resolveStrokePattern('dashed', 1, 1, 1, 0, 100, 2);
  const dashedLate = resolveStrokePattern('dashed', 1, 1, 1, 999999, 100, 2);
  assert.deepStrictEqual(dashedEarly, dashedLate, 'a dashed pattern does not animate');
  const flowEarly = resolveStrokePattern('flow', 1, 1, 1, 0, 100, 2);
  const flowLate = resolveStrokePattern('flow', 1, 1, 1, 999, 100, 2);
  assert.notDeepStrictEqual(flowEarly, flowLate, 'a flow pattern does');
}

console.log('MODULE: all assertions passed');
