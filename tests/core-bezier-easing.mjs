/**
 * Persisted suite for `src/bezierEasing.js` and `src/onceEvent.js` (2 importers each).
 *
 * `onceEvent.js` is twelve lines and cannot justify a file of its own; it is here because both modules are
 * small helpers behind the same animation plumbing, and because its one interesting property — the
 * deregistration happening *before* the handler runs — is exactly the kind of ordering this project keeps
 * getting bitten by.
 *
 * ### The easing solver
 * A CSS `cubic-bezier` curve is parametric, so easing a fraction means solving `x(t) = fraction` for `t` and
 * then evaluating `y(t)`. There is no closed form. That makes spot-checking output values nearly worthless
 * as a test: any solver that roughly works produces roughly right numbers, and the properties that actually
 * matter are global. So this suite sweeps.
 *
 * What it pins:
 *
 *  - **The endpoints are exact**, not approximately right. `ease(0)` must be 0 and `ease(1)` must be 1, or an
 *    animation visibly jumps on its first and last frame — the two frames a viewer is most likely to notice.
 *  - **Monotonicity across a fine sweep.** A solver that fell back to bisection incorrectly, or that returned
 *    a stale `t` on one branch, would produce a curve that goes backwards somewhere in the middle while every
 *    individual value stayed inside 0..1. Sampling 2,001 points is what catches that; three spot checks
 *    cannot.
 *  - **Agreement with the parametric definition.** For each sampled fraction the solved `t` is recovered and
 *    `x(t)` checked against the input. This is the assertion that would fail if the polynomial coefficients
 *    were expanded wrongly — which is a plausible transcription error and one that leaves the curve smooth,
 *    monotonic and inside its bounds.
 *  - **`linearEase` clamps but `cubicBezierEase` does not.** The two behave differently outside 0..1, and the
 *    clamping lives in the callers. Asserted on both sides because moving the clamp into the shared function
 *    looks like a tidy-up and would change `defaultEase`'s contract not at all while changing
 *    `cubicBezierEase`'s silently.
 *
 * ### Two findings, both recorded rather than fixed
 *
 * **1. `defaultEase` is not monotonic.** It fixes the solver duration at 1, so the epsilon is 0.005, and at
 * that precision the solved curve goes *backwards* by about 1.1e-2 just past fraction 0.25 — in an animation,
 * a visible retreat of about 1% of the travel before it carries on. The fixed duration is the artifact's and
 * the module already records it; what was not known is that it costs monotonicity. The same control points at
 * duration 100 are exactly monotonic, which is what identifies the epsilon as the cause rather than the
 * solver. Bounded by assertion rather than asserted away, so a future fix fails loudly.
 *
 * **2. Outside 0..1 the solver returns unbounded nonsense, not a clamped value.** Newton converges to a
 * parameter outside the curve's domain and `y(t)` is evaluated there: a fraction of −0.5 eases to *+0.37*,
 * 1.5 eases *down* to 0.63, and −2 and 3 land outside the unit interval altogether. The turn just past 1
 * matters most, because a frame timer overshooting its deadline is exactly how a fraction slightly over 1
 * arises, and it makes the animation reverse rather than settle. The callers' clamps are load-bearing.
 *
 * One further limit is pinned rather than glossed: **a duration of 0 makes the epsilon infinite**, so the
 * solver returns after a single pass and the curve degenerates. It does not throw or hang, which is the only
 * thing callers need, but it is not an identity either.
 *
 * Run: node core-bezier-easing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { cubicBezierEase, linearEase, defaultEase } from '../src/core/bezierEasing.js';
import { onceEvent } from '../src/core/onceEvent.js';

/**
 * The parametric curve, written out independently of the module.
 *
 * Deliberately a second implementation rather than a reuse of the module's internals: it is what lets the
 * sweep below check the *solver* against the definition. Sharing the coefficient expansion would make the
 * comparison circular and would pass with the coefficients wrong.
 */
const parametric = (x1, y1, x2, y2) => ({
  x: t => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t,
  y: t => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t,
});

/** Sampled fractions, dense enough that a non-monotonic dip cannot hide between two of them. */
const SWEEP = Array.from({ length: 2001 }, (unused, index) => index / 2000);

// --- endpoints, exactly ---------------------------------------------------------------------------
{
  // Both ends must be EXACT. An animation that starts at 0.003 or ends at 0.997 jumps on its first and
  // last frame -- the two frames most likely to be noticed -- so approximate endpoints are not good
  // enough here even though they would be everywhere in between.
  const curves = [
    [0.25, 0.01, 0.25, 1],       // the library default
    [0, 0, 1, 1],                // the identity curve
    [0.42, 0, 0.58, 1],          // CSS ease-in-out
    [0.42, 0, 1, 1],             // CSS ease-in
    [0, 0, 0.58, 1],             // CSS ease-out
    [0.25, 0.1, 0.25, 1],        // CSS ease
  ];
  for (const [x1, y1, x2, y2] of curves) {
    const label = `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
    assert.strictEqual(cubicBezierEase(0, x1, y1, x2, y2, 1), 0, `${label} at 0`);
    assert.strictEqual(cubicBezierEase(1, x1, y1, x2, y2, 1), 1, `${label} at 1`);
  }
  assert.strictEqual(linearEase(0), 0);
  assert.strictEqual(linearEase(1), 1);
  assert.strictEqual(defaultEase(0), 0);
  assert.strictEqual(defaultEase(1), 1);
}

// --- the identity curve, and what the epsilon actually costs ---------------------------------------
{
  // `cubic-bezier(0, 0, 1, 1)` is the identity. Not obviously: its `x(t)` is `3t^2 - 2t^3`, which is
  // smoothstep and nothing like a straight line -- but `y(t)` is the same polynomial, so `y` as a
  // function of `x` is exactly `x`. That makes it the one curve with a known closed form, and the case
  // that would expose a coefficient expansion error most starkly, since every wrong expansion still
  // passes through (0,0) and (1,1).
  //
  // Swept at a long duration, because the tolerance asserted here is tighter than the solver's own
  // epsilon at short ones -- see the next case, which is where that limit is pinned.
  for (const fraction of SWEEP) {
    const eased = cubicBezierEase(fraction, 0, 0, 1, 1, 10000);
    assert.ok(Math.abs(eased - fraction) < 1e-3,
      `identity curve at ${fraction} gave ${eased}`);
  }
}
{
  // WHAT THE EPSILON COSTS, measured rather than described.
  //
  // The solver stops when `|x(t) - target| < 1 / (200 * duration)`. That is an ABSOLUTE tolerance on
  // x, so at duration 1 it is 0.005 -- and near the start of the curve 0.005 of x is a large fraction
  // of the whole remaining distance. The identity curve makes the size of the error legible, because
  // the correct answer is the input:
  const epsilon = 1 / 200;
  const eased = cubicBezierEase(0.0015, 0, 0, 1, 1, 1);
  // The first Newton pass computes `x(0.0015) = 6.74e-6`, whose distance from the target 0.0015 is
  // 0.00149 -- already inside 0.005. So it returns the initial guess unsolved, and the answer is
  // `y(0.0015)` rather than `y(t(0.0015))`: out by three orders of magnitude in relative terms.
  assert.ok(Math.abs(eased - 0.0015) > 1e-3, 'at duration 1 the early curve is barely solved at all');
  assert.ok(Math.abs(eased - 0.0015) < epsilon, 'but the absolute error is inside the epsilon');
  // Raising the duration fixes it, which is what "precision scales with duration" means and why the
  // parameter exists.
  assert.ok(Math.abs(cubicBezierEase(0.0015, 0, 0, 1, 1, 10000) - 0.0015) < 1e-5);

  // THE ABSOLUTE BOUND HOLDS EVERYWHERE, at every duration. This is the real contract, and it is what a
  // caller can rely on: the solved x is within the epsilon of the requested fraction, so the eased
  // value is within the curve's own gradient times that. Asserted on the identity curve, where the
  // gradient in x is 1 and the two coincide.
  for (const duration of [1, 10, 100, 1000]) {
    const bound = 1 / (200 * duration);
    for (const fraction of SWEEP) {
      const value = cubicBezierEase(fraction, 0, 0, 1, 1, duration);
      assert.ok(Math.abs(value - fraction) <= bound + 1e-9,
        `duration ${duration} at ${fraction}: error ${Math.abs(value - fraction)} exceeds ${bound}`);
    }
  }
}

// --- monotonicity, and staying in range -----------------------------------------------------------
{
  // THE SWEEP. Each of these curves is monotonic by construction -- both control points have y in 0..1
  // and x in 0..1 -- so the eased output must never go backwards. A solver that mis-handled its
  // bisection fallback, or returned a stale parameter on one branch, would dip somewhere in the middle
  // while every individual value stayed plausible. Three spot checks would pass that; 2,001 do not.
  const curves = [
    [0.25, 0.01, 0.25, 1],
    [0.42, 0, 0.58, 1],
    [0.42, 0, 1, 1],
    [0, 0, 0.58, 1],
    [0.1, 0.9, 0.9, 0.1],        // an S-curve, still monotonic
    [1, 0, 0, 1],                // control points at the far corners: the flattest legal x(t)
  ];
  for (const [x1, y1, x2, y2] of curves) {
    const label = `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
    let previous = -Infinity;
    for (const fraction of SWEEP) {
      // Duration 100, so the epsilon is fine enough for the curve to be genuinely monotonic. At
      // duration 1 it is not, and that is a defect pinned in its own section below rather than
      // tolerated by loosening this comparison.
      const eased = cubicBezierEase(fraction, x1, y1, x2, y2, 100);
      assert.ok(Number.isFinite(eased), `${label} at ${fraction} is finite`);
      assert.ok(eased >= -1e-6 && eased <= 1 + 1e-6,
        `${label} at ${fraction} stayed in range, got ${eased}`);
      assert.ok(eased >= previous, `${label} went backwards at ${fraction}: ${previous} then ${eased}`);
      previous = eased;
    }
  }
}
{
  // At a fine enough epsilon the curve is EXACTLY monotonic -- no tolerance in the comparison at all --
  // and it stays so as precision rises. Worth sweeping across durations because the epsilon is the one
  // input that changes which solver branch returns, so a bug reachable only at high precision would be
  // invisible at a single duration.
  for (const duration of [100, 1000, 10000]) {
    let previous = -Infinity;
    for (const fraction of SWEEP) {
      const eased = cubicBezierEase(fraction, 0.25, 0.01, 0.25, 1, duration);
      assert.ok(eased >= previous, `duration ${duration} went backwards at ${fraction}`);
      previous = eased;
    }
    assert.strictEqual(cubicBezierEase(0, 0.25, 0.01, 0.25, 1, duration), 0);
    assert.strictEqual(cubicBezierEase(1, 0.25, 0.01, 0.25, 1, duration), 1);
  }
}

// --- A TRANSCRIBED DEFECT: the default curve is not monotonic ---------------------------------------
/*
 * `defaultEase` fixes the solver duration at 1, so its epsilon is 0.005 -- and at that precision the
 * solved curve GOES BACKWARDS. The worst step is about 1.1e-2 of the output range, just after fraction
 * 0.25, which in an animation is a visible stutter: the item retreats about 1% of its travel and then
 * carries on.
 *
 * This is the artifact's, not the port's. The fixed duration is transcribed as found, and the module's own
 * comment records it. It is pinned here rather than fixed for the usual reason: threading the real
 * duration through would change every default-eased animation in the library, and that is a decision for
 * whoever owns the behaviour, not a cleanup.
 *
 * The assertions below bound the defect rather than assert it away, so a future fix shows up as a failure
 * with a clear reason rather than as a silently different curve.
 */
{
  let previous = -Infinity;
  let worstBackwardStep = 0;
  let worstAt = 0;
  for (const fraction of SWEEP) {
    const eased = defaultEase(fraction);
    if (eased < previous && previous - eased > worstBackwardStep) {
      worstBackwardStep = previous - eased;
      worstAt = fraction;
    }
    previous = eased;
  }
  // It really is non-monotonic -- this is the assertion that would fail if someone fixed it.
  assert.ok(worstBackwardStep > 0, 'defaultEase is not monotonic');
  // And the size of it is bounded, so a change that made it *worse* also fails here.
  assert.ok(worstBackwardStep < 0.02,
    `the backward step is about 1.1e-2; got ${worstBackwardStep} at ${worstAt}`);
  assert.ok(worstAt > 0.2 && worstAt < 0.3,
    `and it happens just after a quarter of the way through; got ${worstAt}`);

  // THE CAUSE IS THE EPSILON, NOT THE CURVE. The same control points at a finer precision are exactly
  // monotonic, which is what identifies the fixed duration as the culprit rather than the solver.
  let finePrevious = -Infinity;
  for (const fraction of SWEEP) {
    const eased = cubicBezierEase(fraction, 0.25, 0.01, 0.25, 1, 100);
    assert.ok(eased >= finePrevious, 'the same curve is monotonic at duration 100');
    finePrevious = eased;
  }
}

// --- agreement with the parametric definition -----------------------------------------------------
{
  // THE COEFFICIENT CHECK, and the reason for the second implementation at the top of this file.
  //
  // For each sampled fraction, the eased value is inverted back through an independently written `y(t)`
  // to recover the parameter the solver must have found, and that parameter is fed to an independently
  // written `x(t)`. The result has to be the fraction we asked for. This is what fails if the
  // polynomial expansion in the module is wrong -- a plausible transcription slip that leaves the curve
  // smooth, monotonic, in range and passing through both endpoints.
  //
  // Inverting `y` needs it to be monotonic, so the curve here is chosen for that.
  const [x1, y1, x2, y2] = [0.42, 0, 0.58, 1];
  const curve = parametric(x1, y1, x2, y2);

  /** Bisects `curve.y(t) = target` for `t`. Independent of the module's own solver. */
  const solveY = target => {
    let low = 0;
    let high = 1;
    for (let pass = 0; pass < 60; pass++) {
      const mid = (low + high) / 2;
      if (curve.y(mid) < target) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };

  // A high duration, so the module's own epsilon is tighter than the tolerance asserted here.
  for (const fraction of SWEEP) {
    const eased = cubicBezierEase(fraction, x1, y1, x2, y2, 10000);
    const t = solveY(eased);
    assert.ok(Math.abs(curve.x(t) - fraction) < 5e-3,
      `at ${fraction}: recovered t ${t} has x(t) = ${curve.x(t)}`);
  }
}
{
  // The y control points do not affect WHICH parameter is solved for -- only the value read off it. So
  // two curves sharing x1/x2 and differing in y must solve to the same `t`, and their outputs must
  // differ exactly as their `y(t)` do. This separates the solver from the evaluation, which no single
  // curve can.
  const shallow = parametric(0.42, 0, 0.58, 0.3);
  for (const fraction of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const flat = cubicBezierEase(fraction, 0.42, 0, 0.58, 0.3, 10000);
    // Recover t from the x half, which is shared, then evaluate the shallow curve's y at it.
    let low = 0;
    let high = 1;
    for (let pass = 0; pass < 60; pass++) {
      const mid = (low + high) / 2;
      if (shallow.x(mid) < fraction) low = mid;
      else high = mid;
    }
    const t = (low + high) / 2;
    assert.ok(Math.abs(flat - shallow.y(t)) < 5e-3,
      `at ${fraction}: ${flat} vs y(t) ${shallow.y(t)}`);
  }
}

// --- the epsilon is exactly 1/(200 * duration), measured at its boundary ---------------------------
{
  // The epsilon has an upper bound asserted above -- the solved x is never further from the target than
  // `1 / (200 * duration)`. That bound is satisfied by any FINER solver too, so on its own it pins only
  // the direction. This case pins the constant from below, by finding a target the tolerance of 0.005
  // accepts and a tolerance of 0.0025 would not.
  //
  // On the identity curve at target 0.005 the first Newton pass computes `x(0.005) = 7.475e-5`, whose
  // distance from the target is 0.004925 -- inside 0.005 by a whisker. So the solver returns its initial
  // guess and the answer is `y(0.005)`, three orders of magnitude below the input. Halve the epsilon and
  // that same pass fails, Newton iterates, and the answer becomes ~0.005. The two are not close.
  const barelyAccepted = cubicBezierEase(0.005, 0, 0, 1, 1, 1);
  assert.ok(Math.abs(barelyAccepted - 7.475e-5) < 1e-9,
    `the initial guess is returned unsolved at duration 1; got ${barelyAccepted}`);
  assert.ok(barelyAccepted < 1e-3, 'nowhere near the requested 0.005');
  // Duration 2 halves the epsilon to 0.0025 and the same target IS solved -- which is what makes the
  // assertion above a statement about the constant rather than about this particular target.
  assert.ok(Math.abs(cubicBezierEase(0.005, 0, 0, 1, 1, 2) - 0.005) < 3e-4,
    'at half the epsilon the same target is solved properly');
}

// --- the flat-slope fallback, and the bisection it hands over to -----------------------------------
{
  // `cubic-bezier(0, y1, 0, y2)` has `x(t) = t^3` exactly -- `cx` and `bx` both vanish, leaving `ax = 1`.
  // Its slope `3t^2` is below the module's 1e-6 threshold for any `t` under 5.8e-4, and its initial
  // Newton guess is the target itself, so a small target starts Newton at a point where it cannot make
  // progress: the flat guard breaks out and BISECTION ACTUALLY RUNS. That is the branch no other curve
  // in this file reaches.
  //
  // `cubic-bezier(0, y, 1, y)` was chosen earlier for having `x'(0) = 0`, but at fraction 0 the error is
  // zero too, so Newton returns on its first pass BEFORE ever consulting the slope -- the guard is
  // stepped over rather than reached. That is why everything below the Newton loop was untested.
  //
  // The oracle is a closed form, written out here and owned by the test: with `x(t) = t^3` the parameter
  // is `cbrt(fraction)`, and `cubic-bezier(0, 0, 0, 1)` has `y(t) = 3t^2 - 2t^3`. Nothing about it comes
  // from the module.
  const cubed = fraction => {
    const t = Math.cbrt(fraction);
    return 3 * t * t - 2 * t * t * t;
  };
  for (const fraction of [0.001, 0.005, 0.01, 0.05, 0.2]) {
    const eased = cubicBezierEase(fraction, 0, 0, 0, 1, 10000);
    assert.ok(Math.abs(eased - cubed(fraction)) < 1e-5,
      `t^3 curve at ${fraction}: got ${eased}, closed form ${cubed(fraction)}`);
  }
  // And the answer is a long way from the unsolved one, so this genuinely distinguishes "bisection
  // converged" from "the initial guess came back" -- at 0.01 the solved value is 0.119 and the initial
  // guess would yield 3e-4.
  assert.ok(Math.abs(cubicBezierEase(0.01, 0, 0, 0, 1, 10000) - 0.119) < 1e-3);
  assert.ok(Math.abs(cubed(0.01) - 3e-4) > 0.1, 'the two candidate answers are far apart');
}
{
  // THE DOMAIN GUARDS, which sit between the Newton loop and the bisection loop and are reachable only
  // when Newton BROKE OUT with a parameter outside the curve's domain. Both need a flat slope at a
  // target outside 0..1, which is a narrow window: the flat curves above have `3t^2` under 1e-6 only
  // just outside zero, so the target has to be small AND negative.
  //
  // Below zero: `x(t) = t^3` at target -5e-4 has slope 7.5e-7, Newton breaks, and `t < 0` clamps to the
  // LOW end -- so the curve starts at its beginning rather than at its end.
  assert.strictEqual(cubicBezierEase(-5e-4, 0, 0, 0, 1, 10000), 0,
    'a flat-slope target below the domain clamps to 0, not to 1');
  // Above one: the mirror curve `cubic-bezier(1, y1, 1, y2)` is `x(t) = 1 - (1 - t)^3`, whose slope
  // `3(t - 1)^2` is flat just ABOVE t = 1. Target 1.0005 breaks out there and clamps to the HIGH end.
  assert.strictEqual(cubicBezierEase(1.0005, 1, 0, 1, 1, 10000), 1,
    'and a flat-slope target above the domain clamps to 1, not to 0');
  // Without the guards the bisection loop runs with `t` outside its own bracket, which terminates
  // immediately on a reversed bracket and returns that out-of-domain `t` -- so the guards are what keep
  // the result inside the unit interval, not a happy accident of the loop.
  assert.strictEqual(cubicBezierEase(-5e-4, 0, 0, 0, 1, 10000) >= 0, true);
}
{
  // THE BISECTION FALLBACK. Newton needs a slope; where `x(t)` is nearly flat it stalls, and the module
  // hands over to bisection below a slope of 1e-6. `cubic-bezier(0, y, 1, y)` has `x'(0) = 0` exactly,
  // so the very first Newton pass at fraction 0 hits that guard -- which is the branch this curve
  // exists to reach.
  for (const fraction of SWEEP) {
    const eased = cubicBezierEase(fraction, 0, 0.5, 1, 0.5, 100);
    assert.ok(Number.isFinite(eased), `flat-slope curve at ${fraction}`);
    assert.ok(eased >= -1e-6 && eased <= 1 + 1e-6, `in range at ${fraction}`);
  }
  // And it terminates rather than spinning: reaching this line at all is the assertion.
  assert.strictEqual(cubicBezierEase(0, 0, 0.5, 1, 0.5, 100), 0);
  assert.strictEqual(cubicBezierEase(1, 0, 0.5, 1, 0.5, 100), 1);
}
{
  // Control points OUTSIDE 0..1 are legal in the maths even though CSS forbids them for x. The curve is
  // no longer monotonic, so nothing is asserted about ordering -- only that the solver terminates and
  // returns a number. A non-terminating bisection here would hang `npm test`, which is the failure this
  // case is really guarding against.
  for (const [x1, y1, x2, y2] of [[-0.5, 1.5, 1.5, -0.5], [2, 0, -1, 1], [0.5, -2, 0.5, 3]]) {
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      const eased = cubicBezierEase(fraction, x1, y1, x2, y2, 10);
      assert.strictEqual(typeof eased, 'number');
      assert.ok(!Number.isNaN(eased), `cubic-bezier(${x1},${y1},${x2},${y2}) at ${fraction}`);
    }
  }
}
{
  // A DURATION OF 0 makes the epsilon infinite, so the very first Newton pass reports success and the
  // solver returns the fraction unchanged as its parameter. The curve therefore degenerates to `y(x)`
  // rather than `y(t(x))`. Pinned as a real limit: it does not throw and it does not hang, which is all
  // any caller needs, but it is not the identity either and the difference is measurable.
  const degenerate = cubicBezierEase(0.5, 0.42, 0, 0.58, 1, 0);
  assert.ok(Number.isFinite(degenerate));
  const proper = cubicBezierEase(0.5, 0.42, 0, 0.58, 1, 1000);
  // On a symmetric curve at the midpoint the two coincide, so an asymmetric curve is needed to show
  // that duration 0 is genuinely a different answer.
  const degenerateAsymmetric = cubicBezierEase(0.25, 0.9, 0.1, 0.9, 0.2, 0);
  const properAsymmetric = cubicBezierEase(0.25, 0.9, 0.1, 0.9, 0.2, 1000);
  assert.notStrictEqual(degenerateAsymmetric, properAsymmetric);
  assert.ok(Math.abs(proper - 0.5) < 1e-2, 'and the properly solved symmetric case is still sane');
  // The endpoints survive even at zero duration, because y(0) and y(1) are pinned.
  assert.strictEqual(cubicBezierEase(0, 0.42, 0, 0.58, 1, 0), 0);
  assert.strictEqual(cubicBezierEase(1, 0.42, 0, 0.58, 1, 0), 1);
}

// --- linearEase clamps; cubicBezierEase does not --------------------------------------------------
{
  // `linearEase` is the fraction itself, clamped.
  assert.strictEqual(linearEase(0.5), 0.5);
  assert.strictEqual(linearEase(0.123456789), 0.123456789, 'no rounding');
  assert.strictEqual(linearEase(-0.5), 0, 'clamped below');
  assert.strictEqual(linearEase(1.5), 1, 'clamped above');
  assert.strictEqual(linearEase(-1e-12), 0);
  assert.strictEqual(linearEase(1 + 1e-12), 1);
  // The bounds themselves are NOT clamped away -- the tests are strict inequalities, so 0 and 1 pass
  // through the identity branch. Indistinguishable in the result, but it is the shape of the code.
  assert.strictEqual(linearEase(0), 0);
  assert.strictEqual(linearEase(1), 1);
}
{
  // `cubicBezierEase` DOES NOT CLAMP. Its callers do. Moving the clamp into the shared function reads
  // like a tidy-up, would leave `defaultEase` behaving identically, and would silently change what
  // `cubicBezierEase` means for anything that relies on overshoot.
  // Outside 0..1 it returns NONSENSE, not a clamped value, and the nonsense is not even bounded: Newton
  // happily converges to a parameter outside the curve's domain and `y(t)` is then evaluated there. The
  // domain guard after the Newton loop only catches the cases Newton failed to solve.
  //
  // So the callers' clamps are load-bearing, and these are the values that make that concrete:
  assert.ok(Math.abs(cubicBezierEase(-0.5, 0.42, 0, 0.58, 1, 1) - 0.373) < 0.01,
    'a fraction of -0.5 eases to about +0.37, which is neither clamped nor negative');
  assert.ok(Math.abs(cubicBezierEase(1.5, 0.42, 0, 0.58, 1, 1) - 0.627) < 0.01,
    'and 1.5 eases DOWN to about 0.63 -- past the end the curve turns back');
  // Further out it leaves the unit interval entirely, in both directions.
  assert.ok(cubicBezierEase(-2, 0.42, 0, 0.58, 1, 1) > 3, 'no upper bound');
  assert.ok(cubicBezierEase(3, 0.42, 0, 0.58, 1, 1) < -2, 'and no lower bound');
  // The non-monotonic turn just past the ends is the important part: an unclamped fraction slightly over
  // 1 -- which is exactly what a frame timer overshooting its deadline produces -- makes an animation
  // reverse rather than sit at its destination.
  assert.ok(cubicBezierEase(1.1, 0.42, 0, 0.58, 1, 1) < 1);
  assert.ok(cubicBezierEase(1.5, 0.42, 0, 0.58, 1, 1) < cubicBezierEase(1.1, 0.42, 0, 0.58, 1, 1));
  // `defaultEase`, by contrast, clamps its INPUT before solving -- an explicit guard, not a consequence
  // of the solver's domain.
  //
  // AND THE VALUES MATTER. At -99 and 99 the raw solver happens to return 0 and 1 anyway, so those two
  // cannot see the guard at all; they are the arguments a reader reaches for precisely because they look
  // extreme. Just outside the interval is where the guard earns its keep: unclamped, the default curve
  // eases -0.5 to +0.61 and 1.5 DOWN to 0.89.
  assert.strictEqual(defaultEase(-99), 0);
  assert.strictEqual(defaultEase(99), 1);
  assert.strictEqual(defaultEase(-0.5), 0);
  assert.strictEqual(defaultEase(1.5), 1);
  assert.ok(Math.abs(cubicBezierEase(-0.5, 0.25, 0.01, 0.25, 1, 1) - 0.613) < 0.01,
    'which is what the guard is protecting callers from');
  assert.ok(Math.abs(cubicBezierEase(1.5, 0.25, 0.01, 0.25, 1, 1) - 0.886) < 0.01);
}

// --- defaultEase ----------------------------------------------------------------------------------
{
  // The library default is `cubic-bezier(0.25, 0.01, 0.25, 1)`: a nearly stationary start -- `y1` of
  // 0.01 is what makes it flat -- followed by a long glide to a stop.
  //
  // THE DURATION IS FIXED AT 1, not threaded from the animation. So this curve's solver precision does
  // not scale with length, capping the parameter error at 1/200. Asserted as an identity against
  // `cubicBezierEase` with duration 1 rather than described, so a change that threaded the real
  // duration through would fail here rather than pass quietly.
  for (const fraction of SWEEP) {
    if (fraction === 0 || fraction === 1) continue;
    assert.strictEqual(defaultEase(fraction), cubicBezierEase(fraction, 0.25, 0.01, 0.25, 1, 1),
      `defaultEase(${fraction}) is the default curve at duration 1`);
  }
}
{
  // The shape: a slow start means the eased value TRAILS the fraction early on, and the long glide means
  // it leads later. Both halves asserted, because a curve that only trailed would be ease-in and one
  // that only led would be ease-out, and this is neither.
  assert.ok(defaultEase(0.01) < 0.01, 'the first 1% of the animation covers less than 1% of the way');
  assert.ok(defaultEase(0.1) < 0.1, 'still behind a tenth of the way in');
  // The crossover is EARLY -- by a quarter of the way through the curve is already ahead, at about 0.38.
  // That is `x1` and `x2` both being 0.25: the curve leaves its flat start abruptly rather than easing
  // out of it. Asserted with a value rather than an inequality because it is the one place the shape is
  // counter-intuitive, and "slow start" invites the assumption that it trails for longer than it does.
  assert.ok(defaultEase(0.25) > 0.37 && defaultEase(0.25) < 0.39,
    `a quarter of the way in it is already at ~0.38; got ${defaultEase(0.25)}`);
  assert.ok(defaultEase(0.9) > 0.9, 'and gliding in well ahead by the end');
  // Inside the unit square throughout. NOT monotonic -- see the defect section above.
  for (const fraction of SWEEP) {
    const eased = defaultEase(fraction);
    assert.ok(eased >= 0 && eased <= 1, `${fraction} -> ${eased} is inside the unit square`);
  }
}

// --- onceEvent ------------------------------------------------------------------------------------
/**
 * A minimal emitter that records the order of registration and removal.
 *
 * Deliberately not the project's `events.js`: the property under test is what `onceEvent` does to its
 * emitter, so the emitter has to be observable rather than correct.
 */
const emitterOf = () => {
  const listeners = new Map();
  const log = [];
  return {
    log,
    listeners,
    on(name, handler) {
      log.push(['on', name]);
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(handler);
    },
    off(name, handler) {
      log.push(['off', name]);
      const list = listeners.get(name) || [];
      const at = list.indexOf(handler);
      if (at !== -1) list.splice(at, 1);
    },
    emit(name, ...args) {
      for (const handler of [...(listeners.get(name) || [])]) handler(...args);
    },
  };
};

{
  // Registers on construction, fires once, and is gone afterwards.
  const emitter = emitterOf();
  const seen = [];
  onceEvent(emitter, 'ready', (...args) => seen.push(args));
  assert.strictEqual(emitter.listeners.get('ready').length, 1, 'registered immediately');
  assert.strictEqual(seen.length, 0, 'but not called yet');

  emitter.emit('ready', 1, 2);
  assert.deepStrictEqual(seen, [[1, 2]], 'called with every argument, spread through');
  assert.strictEqual(emitter.listeners.get('ready').length, 0, 'and deregistered');

  emitter.emit('ready', 3);
  assert.deepStrictEqual(seen, [[1, 2]], 'a second emit does nothing');
  emitter.emit('ready');
  emitter.emit('ready');
  assert.strictEqual(seen.length, 1);
}
{
  // THE ORDERING. `off` is called BEFORE the handler, not after. That is what makes it safe for a
  // handler to re-emit its own event, or to register a fresh `once` -- neither of which would terminate
  // if the removal happened afterwards. The `off`-then-`handler` order is the whole substance of these
  // twelve lines.
  const emitter = emitterOf();
  const order = [];
  onceEvent(emitter, 'tick', () => {
    order.push('handler');
    // Re-emitting from inside the handler. With `off` before, this is a no-op; with `off` after, it
    // recurses until the stack runs out.
    emitter.emit('tick');
  });
  emitter.emit('tick');
  assert.deepStrictEqual(order, ['handler'], 're-emitting from the handler does not recurse');
  assert.deepStrictEqual(emitter.log, [['on', 'tick'], ['off', 'tick']],
    'off is logged before the handler ran its own emit');
}
{
  // A handler that THROWS has still been deregistered, because the removal happened first. So a failing
  // one-shot does not stay armed -- which is the other consequence of the ordering, and the one a
  // `try/finally` would be needed for if the calls were the other way round.
  const emitter = emitterOf();
  onceEvent(emitter, 'boom', () => { throw new Error('handler failed'); });
  assert.throws(() => emitter.emit('boom'), /handler failed/);
  assert.strictEqual(emitter.listeners.get('boom').length, 0, 'gone despite the throw');
  assert.doesNotThrow(() => emitter.emit('boom'), 'and it does not fire again');
}
{
  // It removes ITS OWN wrapper, not every listener on the event. A sibling listener registered
  // separately survives, and so does a second `once` on the same event.
  const emitter = emitterOf();
  const persistent = [];
  emitter.on('data', value => persistent.push(value));
  const onceSeen = [];
  onceEvent(emitter, 'data', value => onceSeen.push(value));
  assert.strictEqual(emitter.listeners.get('data').length, 2);

  emitter.emit('data', 'first');
  assert.deepStrictEqual(onceSeen, ['first']);
  assert.deepStrictEqual(persistent, ['first']);
  assert.strictEqual(emitter.listeners.get('data').length, 1, 'only the wrapper was removed');

  emitter.emit('data', 'second');
  assert.deepStrictEqual(onceSeen, ['first'], 'the once-handler stayed spent');
  assert.deepStrictEqual(persistent, ['first', 'second'], 'and the other one kept going');
}
{
  // Two independent one-shots on the same event both fire, once each -- so the wrapper identity is per
  // call rather than shared. A module-level wrapper would make the second registration remove the first.
  const emitter = emitterOf();
  const calls = [];
  onceEvent(emitter, 'go', () => calls.push('a'));
  onceEvent(emitter, 'go', () => calls.push('b'));
  emitter.emit('go');
  assert.deepStrictEqual(calls, ['a', 'b']);
  emitter.emit('go');
  assert.deepStrictEqual(calls, ['a', 'b']);
}
{
  // Different events do not interfere, and the event name is passed through to both `on` and `off`
  // unchanged -- a wrapper that closed over the wrong name would register on one and deregister the
  // other, leaving the listener armed forever.
  const emitter = emitterOf();
  const calls = [];
  onceEvent(emitter, 'alpha', () => calls.push('alpha'));
  onceEvent(emitter, 'beta', () => calls.push('beta'));
  emitter.emit('beta');
  assert.deepStrictEqual(calls, ['beta']);
  assert.strictEqual(emitter.listeners.get('alpha').length, 1, 'alpha is untouched');
  assert.deepStrictEqual(emitter.log.filter(([kind]) => kind === 'off'), [['off', 'beta']]);
  emitter.emit('alpha');
  assert.deepStrictEqual(calls, ['beta', 'alpha']);
}
{
  // It returns nothing. There is no handle to cancel a pending one-shot with, which is a real limitation
  // of the API rather than an oversight in the port -- the artifact returns nothing either. Pinned so
  // that a caller reading a return value gets a failing test rather than `undefined` at runtime.
  const emitter = emitterOf();
  assert.strictEqual(onceEvent(emitter, 'x', () => {}), undefined);
}

console.log('MODULE: all assertions passed');
