/**
 * Persisted suite for `src/bezierMath.js` (6 importers).
 *
 * This module contains the strongest reconstruction in the whole project, and this suite is mostly about
 * holding on to the evidence for it.
 *
 * Both segment-delta functions had their bodies replaced by `return -NaN` in the artifact, leaving only
 * the weight tables. The recovery is not a guess, because the tables have an **exact closed form**:
 *
 *     row[n] = B(t(n+1)) - B(t(n)),   t(k) = k / N,   B(t) = [(1-t)^3, 3t(1-t)^2, 3t^2(1-t), t^3]
 *
 * Row `n` is the difference of the Bernstein basis across one sample step, so dotted with control points
 * it yields the *chord vector* of segment `n` -- not a scaled derivative, though it is close to one for
 * large N. All 75 rows of both tables match that to ~2.6e-16, and it is asserted here weight by weight
 * against a basis function written out independently.
 *
 * This is the strongest form of check available: it validates the table's VALUES, its ORDERING, and which
 * control point each weight multiplies, all at once, and needs no reference implementation. Two weaker
 * corollaries are asserted too, because they are what the calling code leans on -- every row sums to zero,
 * and every row dotted with a straight unit line gives exactly 1/N (0.02 fine, 0.04 coarse).
 *
 * The rest of the module is exact maths, so it is checked against independent derivations rather than
 * against itself: de Casteljau splits must trace the same curve, the analytic derivative must agree with a
 * finite difference, and the arc length of a straight line must be its length.
 *
 * Run: node core-bezier-math.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  FINE_SAMPLE_COUNT, fineSegmentDeltaAt, coarseSegmentDeltaAt, FINE_QUADRATURE, COARSE_QUADRATURE,
  bezierLength, evaluateCubic, evaluateCubicDerivative, evaluateAcrossSplit,
  remapThroughMidpoint, splitCubic, CUBIC_POINTS, SPLIT_POINTS, SECOND_CUBIC_OFFSET,
} from '../src/geometry/bezierMath.js';

/** The control points of a straight line from 0 to 1, evenly parameterised. */
const UNIT_LINE = [0, 1 / 3, 2 / 3, 1];

// --- the structural constants ---------------------------------------------------------------------
{
  assert.strictEqual(FINE_SAMPLE_COUNT, 50);
  assert.strictEqual(FINE_QUADRATURE.num, 50);
  assert.strictEqual(COARSE_QUADRATURE.num, 25, 'half the samples');
  assert.strictEqual(FINE_QUADRATURE.segmentDelta, fineSegmentDeltaAt);
  assert.strictEqual(COARSE_QUADRATURE.segmentDelta, coarseSegmentDeltaAt);
  assert.strictEqual(CUBIC_POINTS, 4);
  assert.strictEqual(SPLIT_POINTS, 7, 'two cubics sharing their join');
  assert.strictEqual(SECOND_CUBIC_OFFSET, 3);
  assert.strictEqual(SPLIT_POINTS, 2 * CUBIC_POINTS - 1, 'which is what "sharing" means');
}

/**
 * The cubic Bernstein basis at `t`, written out from the definition rather than taken from the module, so
 * that it is an independent reference and not a restatement of the code under test.
 */
const bernsteinBasis = t => {
  const u = 1 - t;
  return [u * u * u, 3 * t * u * u, 3 * t * t * u, t * t * t];
};

/** The closed form of table row `n` of `N`: the basis difference across one sample step. */
const expectedRow = (n, count) => {
  const start = bernsteinBasis(n / count);
  const end = bernsteinBasis((n + 1) / count);
  return end.map((value, index) => value - start[index]);
};

/**
 * Reads row `n` back out of a private table by probing the public function with unit control points. Each
 * probe isolates one weight, so this recovers the row exactly as stored.
 */
const actualRow = (segmentDeltaAt, n) => [0, 1, 2, 3].map(index => {
  const probe = [0, 0, 0, 0];
  probe[index] = 1;
  return segmentDeltaAt(n, probe);
});

// --- THE RECONSTRUCTION: every weight against its closed form --------------------------------------
{
  // The primary check. If any row were reordered, mis-signed, or attached to the wrong control point, the
  // comparison below fails on that row and names it.
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    const actual = actualRow(fineSegmentDeltaAt, sample);
    const expected = expectedRow(sample, FINE_SAMPLE_COUNT);
    for (let weight = 0; weight < 4; weight++) {
      assert.ok(Math.abs(actual[weight] - expected[weight]) < 1e-12,
        `fine row ${sample} weight ${weight}: ${actual[weight]} vs closed form ${expected[weight]}`);
    }
  }
  for (let sample = 0; sample < COARSE_QUADRATURE.num; sample++) {
    const actual = actualRow(coarseSegmentDeltaAt, sample);
    const expected = expectedRow(sample, COARSE_QUADRATURE.num);
    for (let weight = 0; weight < 4; weight++) {
      assert.ok(Math.abs(actual[weight] - expected[weight]) < 1e-12,
        `coarse row ${sample} weight ${weight}: ${actual[weight]} vs closed form ${expected[weight]}`);
    }
  }
  // Stated as behaviour: a row dotted with control points is the chord from the curve at t(n) to the curve
  // at t(n+1). This is the property `bezierLinkGeometry` leans on when it treats a sample as a segment with
  // a direction and a sin/cos, so it is worth asserting directly and not only via the weights.
  const coords = [1, 17, -4, 9];
  for (const sample of [0, 1, 17, 33, 49]) {
    const chord = fineSegmentDeltaAt(sample, coords);
    const fromCurve = evaluateCubic(coords, 0, (sample + 1) / FINE_SAMPLE_COUNT)
      - evaluateCubic(coords, 0, sample / FINE_SAMPLE_COUNT);
    assert.ok(Math.abs(chord - fromCurve) < 1e-12,
      `fine sample ${sample} is the chord of that step (${chord} vs ${fromCurve})`);
  }
  // And the chords are laid out IN ORDER, walking the curve from start to end. Order is invisible to
  // `bezierLength`, which just sums them, but `bezierLinkGeometry` walks samples one at a time and reports
  // `t = sample / num`, so a permuted table would put link endpoints on the wrong part of the curve.
  let walked = evaluateCubic(coords, 0, 0);
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    walked += fineSegmentDeltaAt(sample, coords);
  }
  assert.ok(Math.abs(walked - evaluateCubic(coords, 0, 1)) < 1e-12,
    'the chords in table order walk from the start of the curve to its end');
  // On a monotonic curve the ordering shows up as a monotonic walk, which a shuffled table breaks.
  const rising = [0, 5, 20, 40];
  let previous = evaluateCubic(rising, 0, 0);
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    const next = previous + fineSegmentDeltaAt(sample, rising);
    assert.ok(next > previous, `sample ${sample} steps forward along a rising curve`);
    previous = next;
  }
  // The coarse table walks its own curve too, with 25 longer chords.
  let coarseWalk = evaluateCubic(coords, 0, 0);
  for (let sample = 0; sample < COARSE_QUADRATURE.num; sample++) {
    coarseWalk += coarseSegmentDeltaAt(sample, coords);
  }
  assert.ok(Math.abs(coarseWalk - evaluateCubic(coords, 0, 1)) < 1e-12, 'and so does the coarse table');
}

// --- corollaries the calling code leans on ---------------------------------------------------------
{
  // PROPERTY ONE: every row sums to zero, to machine precision. A row summing to anything else would be
  // computing a weighted value, not a difference -- so this is what says the tables are a derivative
  // rule at all. Read the rows through the public functions, since the tables themselves are private.
  //
  // Dotting a row with a CONSTANT control-point set isolates the row sum: w.[c,c,c,c] = c * sum(w).
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    const rowSum = fineSegmentDeltaAt(sample, [1, 1, 1, 1]);
    assert.ok(Math.abs(rowSum) < 1e-12, `fine row ${sample} sums to zero (${rowSum})`);
  }
  for (let sample = 0; sample < COARSE_QUADRATURE.num; sample++) {
    const rowSum = coarseSegmentDeltaAt(sample, [1, 1, 1, 1]);
    assert.ok(Math.abs(rowSum) < 1e-12, `coarse row ${sample} sums to zero (${rowSum})`);
  }
  // A constant curve therefore has zero length, which is the same fact stated as behaviour -- to within
  // the rounding of fifty near-cancelling sums.
  assert.ok(bezierLength([5, 5, 5, 5], [7, 7, 7, 7], FINE_QUADRATURE) < 1e-12);
}
{
  // PROPERTY TWO: dotted with a straight unit line, every fine row gives exactly 1/50 and every coarse
  // row exactly 1/25. This is the property that pins WHICH control point each weight multiplies -- a
  // permuted row still sums to zero, but it will not give 1/N here.
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    const step = fineSegmentDeltaAt(sample, UNIT_LINE);
    assert.ok(Math.abs(step - 0.02) < 1e-12, `fine row ${sample} gives 1/50 (${step})`);
  }
  for (let sample = 0; sample < COARSE_QUADRATURE.num; sample++) {
    const step = coarseSegmentDeltaAt(sample, UNIT_LINE);
    assert.ok(Math.abs(step - 0.04) < 1e-12, `coarse row ${sample} gives 1/25 (${step})`);
  }
  // Which is to say: the samples of a unit line sum to its true length of 1, under both rules.
  assert.ok(Math.abs(bezierLength(UNIT_LINE, [0, 0, 0, 0], FINE_QUADRATURE) - 1) < 1e-12);
  assert.ok(Math.abs(bezierLength(UNIT_LINE, [0, 0, 0, 0], COARSE_QUADRATURE) - 1) < 1e-12);
}
{
  // The two rules agree with each other on a real curve, to a few decimal places -- which is the whole
  // justification for having a cheaper one.
  const xs = [0, 30, 70, 100];
  const ys = [0, 80, -20, 40];
  const fine = bezierLength(xs, ys, FINE_QUADRATURE);
  const coarse = bezierLength(xs, ys, COARSE_QUADRATURE);
  assert.ok(fine > 100, `a real length (${fine})`);
  assert.ok(Math.abs(fine - coarse) / fine < 0.001,
    `the two rules agree within 0.1% (${fine} vs ${coarse})`);
}
{
  // The fine table is ANTISYMMETRIC: row `n` reversed is the negation of row `N-1-n`. That is what makes
  // the rule give the same answer for a curve and its reverse, and it is an independent check on the
  // table's ordering -- a swapped pair of rows would break it.
  const reverseOf = coords => [coords[3], coords[2], coords[1], coords[0]];
  const probe = [2, 11, -5, 7];
  for (let sample = 0; sample < FINE_SAMPLE_COUNT; sample++) {
    const forward = fineSegmentDeltaAt(sample, probe);
    const mirrored = fineSegmentDeltaAt(FINE_SAMPLE_COUNT - 1 - sample, reverseOf(probe));
    assert.ok(Math.abs(forward + mirrored) < 1e-12,
      `fine row ${sample} mirrors row ${FINE_SAMPLE_COUNT - 1 - sample} (${forward}, ${mirrored})`);
  }
  // And so the measured length of a curve does not depend on which end you start from.
  const xs = [0, 30, 70, 100];
  const ys = [0, 80, -20, 40];
  assert.ok(Math.abs(
    bezierLength(xs, ys, FINE_QUADRATURE) - bezierLength(reverseOf(xs), reverseOf(ys), FINE_QUADRATURE),
  ) < 1e-9, 'length is direction-independent');
}
{
  // The measured length is a true arc length, not a chord: an S-curve is longer than the straight line
  // between its endpoints, and a straight line measures exactly its own length.
  const straight = bezierLength([0, 10, 20, 30], [0, 0, 0, 0], FINE_QUADRATURE);
  assert.ok(Math.abs(straight - 30) < 1e-9, `a straight line measures 30 (${straight})`);
  // A DIAGONAL line, because every fixture above runs along an axis where one delta is zero -- and there
  // Euclidean and Manhattan distance coincide. A 3-4-5 diagonal separates them: the true length is 50,
  // summing |dx| + |dy| instead would give 70.
  const diagonal = bezierLength([0, 10, 20, 30], [0, 40 / 3, 80 / 3, 40], FINE_QUADRATURE);
  assert.ok(Math.abs(diagonal - 50) < 1e-9, `a 30-40 diagonal measures 50, not 70 (${diagonal})`);
  const curved = bezierLength([0, 0, 30, 30], [0, 40, -40, 0], FINE_QUADRATURE);
  assert.ok(curved > 30, `and an S-curve between the same endpoints is longer (${curved})`);
  // Scaling the curve scales the length linearly, which no plausible wrong rule would satisfy.
  const doubled = bezierLength([0, 0, 60, 60], [0, 80, -80, 0], FINE_QUADRATURE);
  assert.ok(Math.abs(doubled - 2 * curved) < 1e-9, 'length scales with the curve');
}

// --- the coarse rule's split-curve fall-through ---------------------------------------------------
{
  // Samples at or beyond the coarse table length fall through to the SECOND cubic of a split curve, so
  // one 50-sample sweep measures both halves. Unreachable through `COARSE_QUADRATURE` itself, whose
  // `num` is 25 -- kept because it is the only reading consistent with the split layout, and pinned here
  // because nothing else exercises it.
  const split = [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2];
  assert.strictEqual(split.length, SPLIT_POINTS);
  // Sample 0 reads the first cubic: the unit line from 0 to 1, so 1/25.
  assert.ok(Math.abs(coarseSegmentDeltaAt(0, split) - 0.04) < 1e-12);
  // Sample 25 wraps to row 0 of the table applied at the SECOND cubic's offset -- the line from 1 to 2,
  // also 1/25 long per sample.
  assert.ok(Math.abs(coarseSegmentDeltaAt(25, split) - 0.04) < 1e-12, 'the second half, same step');
  assert.ok(Math.abs(coarseSegmentDeltaAt(49, split) - 0.04) < 1e-12, 'and the last wrapped sample');
  // Those three cannot actually tell you the offset is applied, and it took a mutant to notice: the split
  // curve above has a second half that is a pure TRANSLATE of the first, and every row sums to zero, so a
  // translation cancels. Reading the first cubic instead gives the same 0.04. This fixture makes the two
  // halves differently SHAPED -- first half spans 1, second spans 10 -- so the offset is observable.
  const unevenSplit = [0, 1 / 3, 2 / 3, 1, 4, 7, 11];
  assert.ok(Math.abs(coarseSegmentDeltaAt(0, unevenSplit) - 0.04) < 1e-12, 'first half still 1/25');
  // The expectation is DERIVED, not guessed: the wrapped sample must be the second cubic's own chord over
  // its first 1/25 step. (An earlier attempt asserted 0.4, reasoning that the half spans 10 and so each of
  // 25 steps is 0.4 -- but that half is not evenly parameterised, and its first chord is 0.36.)
  const secondCubicFirstChord = evaluateCubic(unevenSplit, SECOND_CUBIC_OFFSET, 1 / 25)
    - evaluateCubic(unevenSplit, SECOND_CUBIC_OFFSET, 0);
  assert.ok(Math.abs(coarseSegmentDeltaAt(25, unevenSplit) - secondCubicFirstChord) < 1e-12,
    `the wrapped sample is the second cubic's chord (${coarseSegmentDeltaAt(25, unevenSplit)} vs ${secondCubicFirstChord})`);
  assert.ok(coarseSegmentDeltaAt(25, unevenSplit) > 5 * coarseSegmentDeltaAt(0, unevenSplit),
    'and it is far longer than the first half\'s step, which is what makes the offset observable');
  // The whole 50-sample sweep now measures both halves of an uneven curve: 1 + 10 = 11.
  const bothHalves = bezierLength(unevenSplit, new Array(SPLIT_POINTS).fill(0),
    { num: 50, segmentDelta: coarseSegmentDeltaAt });
  assert.ok(Math.abs(bothHalves - 11) < 1e-9, `both uneven halves in one sweep (${bothHalves})`);
  //
  // EQUIVALENT MUTANT, recorded rather than chased: rebasing the wrapped index as `sample % length`
  // instead of `sample - length` cannot be separated by any fixture. The branch is only entered when
  // `sample >= 25`, and the largest sample any caller produces is 49 (`FINE_SAMPLE_COUNT - 1`), so the
  // argument is always in 25..49 where the two expressions are equal. They would differ from sample 50,
  // which nothing generates -- `bezierLength` loops to `quadrature.num`, and both rules cap at 50. There
  // is no fixture that distinguishes them, so the mutant is noted here instead of listed as a survivor.
  // A sweep of 50 samples over the split curve therefore measures 2 -- the whole two-segment length.
  const wholeSplit = bezierLength(split, new Array(SPLIT_POINTS).fill(0),
    { num: 50, segmentDelta: coarseSegmentDeltaAt });
  assert.ok(Math.abs(wholeSplit - 2) < 1e-12, `both halves in one sweep (${wholeSplit})`);
  // The fall-through only applies to a SEVEN-point curve. On a plain cubic, sample 25 falls past the end
  // of the table and THROWS rather than silently measuring something else -- which is the safer of the
  // two failure modes, and is why the length check on `coords` is part of the condition.
  assert.throws(() => coarseSegmentDeltaAt(25, UNIT_LINE), TypeError,
    'a four-point curve has no second cubic to fall through to');
}

// --- evaluateCubic --------------------------------------------------------------------------------
{
  const coords = [0, 10, 20, 30];
  // The endpoints are exact, which Bernstein form guarantees and a wrong weighting would not.
  assert.strictEqual(evaluateCubic(coords, 0, 0), 0);
  assert.strictEqual(evaluateCubic(coords, 0, 1), 30);
  // A straight, evenly spaced cubic is linear in t.
  for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    assert.ok(Math.abs(evaluateCubic(coords, 0, t) - 30 * t) < 1e-12, `linear at t=${t}`);
  }
}
{
  // The four Bernstein basis functions, isolated by putting a 1 in one control point. At t = 0.5 they
  // are 1/8, 3/8, 3/8, 1/8 -- which pins each coefficient AND its control point.
  const basisAt = (which, t) => {
    const coords = [0, 0, 0, 0];
    coords[which] = 1;
    return evaluateCubic(coords, 0, t);
  };
  assert.ok(Math.abs(basisAt(0, 0.5) - 0.125) < 1e-12, 'P0 weight is (1-t)^3');
  assert.ok(Math.abs(basisAt(1, 0.5) - 0.375) < 1e-12, 'P1 weight is 3(1-t)^2 t');
  assert.ok(Math.abs(basisAt(2, 0.5) - 0.375) < 1e-12, 'P2 weight is 3(1-t) t^2');
  assert.ok(Math.abs(basisAt(3, 0.5) - 0.125) < 1e-12, 'P3 weight is t^3');
  // They sum to 1 at every t, which is the partition-of-unity property: a curve with all control points
  // equal is constant.
  for (const t of [0, 0.2, 0.5, 0.8, 1]) {
    const total = [0, 1, 2, 3].reduce((sum, which) => sum + basisAt(which, t), 0);
    assert.ok(Math.abs(total - 1) < 1e-12, `the basis sums to 1 at t=${t}`);
    assert.ok(Math.abs(evaluateCubic([7, 7, 7, 7], 0, t) - 7) < 1e-12, 'so a flat curve is flat');
  }
  // At t = 0.25 the weights are distinct, which distinguishes P1 from P2 -- t = 0.5 cannot.
  assert.ok(basisAt(1, 0.25) > basisAt(2, 0.25), 'P1 dominates in the first quarter');
}
{
  // The OFFSET selects which four values are used, which is what lets one flat array hold a split curve.
  const split = [0, 0, 0, 0, 10, 20, 30];
  assert.strictEqual(evaluateCubic(split, 0, 1), 0, 'the first cubic ends at 0');
  assert.strictEqual(evaluateCubic(split, SECOND_CUBIC_OFFSET, 0), 0, 'and the second starts there');
  assert.strictEqual(evaluateCubic(split, SECOND_CUBIC_OFFSET, 1), 30);
}

// --- evaluateCubicDerivative ----------------------------------------------------------------------
{
  // The derivative at the endpoints is 3x the first and last control-point difference, which is the
  // standard identity and does not depend on the expanded form the port uses.
  const coords = [0, 10, 20, 30];
  assert.ok(Math.abs(evaluateCubicDerivative(coords, 0, 0) - 3 * (10 - 0)) < 1e-12);
  assert.ok(Math.abs(evaluateCubicDerivative(coords, 0, 1) - 3 * (30 - 20)) < 1e-12);
}
{
  // AGREES WITH A FINITE DIFFERENCE, on an asymmetric curve, at several parameters. This is the check
  // that the expansion -- "collecting terms per control point" -- was done correctly, independently of
  // how it is written.
  const coords = [1, 17, -4, 9];
  const step = 1e-6;
  for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const numeric = (evaluateCubic(coords, 0, t + step) - evaluateCubic(coords, 0, t - step))
      / (2 * step);
    const analytic = evaluateCubicDerivative(coords, 0, t);
    assert.ok(Math.abs(numeric - analytic) < 1e-4,
      `derivative matches a finite difference at t=${t} (${analytic} vs ${numeric})`);
  }
}
{
  // A constant curve has zero derivative everywhere; a straight one has a constant derivative.
  for (const t of [0, 0.3, 0.7, 1]) {
    assert.ok(Math.abs(evaluateCubicDerivative([5, 5, 5, 5], 0, t)) < 1e-12, `flat at t=${t}`);
    assert.ok(Math.abs(evaluateCubicDerivative([0, 10, 20, 30], 0, t) - 30) < 1e-12,
      `constant slope at t=${t}`);
  }
  // And the offset works here too.
  const split = [0, 0, 0, 0, 10, 20, 30];
  assert.ok(Math.abs(evaluateCubicDerivative(split, SECOND_CUBIC_OFFSET, 0.5) - 30) < 1e-12);
}

// --- evaluateAcrossSplit --------------------------------------------------------------------------
{
  // The parameter runs 0..2 across a split curve: above 1 selects the second cubic and is rebased into
  // its own 0..1 range, so a caller can treat a two-segment link as one continuous parameter.
  const split = [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2];
  assert.strictEqual(evaluateAcrossSplit(evaluateCubic, split, 0), 0);
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubic, split, 0.5) - 0.5) < 1e-12);
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubic, split, 1) - 1) < 1e-12, 'the join');
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubic, split, 1.5) - 1.5) < 1e-12);
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubic, split, 2) - 2) < 1e-12, 'the far end');
  // At exactly 1 it takes the FIRST cubic's end, not the second's start. They coincide on a
  // well-formed split curve, which is why the boundary is safe either way -- but the branch is `> 1`.
  // A deliberately discontinuous split curve: the first cubic ends at 1, the second starts at 100.
  const discontinuous = [0, 0, 0, 1, 100, 100, 200];
  assert.strictEqual(evaluateAcrossSplit(evaluateCubic, discontinuous, 1), 1,
    'the first cubic wins at exactly 1');
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubic, discontinuous, 1.0001) - 1) < 0.05,
    'and just past it the second cubic starts, from its own first control point');
  assert.ok(evaluateAcrossSplit(evaluateCubic, discontinuous, 1.5) > 50,
    'so the jump shows further along');
  // The `> 1` boundary cannot be observed through `evaluateCubic` at all: index 3 is SHARED, so the first
  // cubic's end and the second's start are the same number by construction. It IS observable through the
  // DERIVATIVE, which is only continuous across the join if the control points are collinear there. This
  // curve has a corner at the join -- slope 3*(4-2)=6 arriving, 3*(20-4)=48 leaving -- so `>= 1` would
  // report 48 where `> 1` reports 6.
  const corner = [0, 1, 2, 4, 20, 30, 40];
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubicDerivative, corner, 1) - 6) < 1e-12,
    'at exactly 1 the derivative is the first cubic\'s outgoing slope');
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubicDerivative, corner, 1.000001) - 48) < 1e-3,
    'and just past it, the second cubic\'s incoming slope');
}
{
  // It works with the derivative too, which is the reason it takes the evaluator as an argument.
  const split = [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2];
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubicDerivative, split, 0.5) - 1) < 1e-12);
  assert.ok(Math.abs(evaluateAcrossSplit(evaluateCubicDerivative, split, 1.5) - 1) < 1e-12);
}

// --- remapThroughMidpoint -------------------------------------------------------------------------
{
  // The midpoint is PINNED to a fraction of 0.5, with each half mapped linearly. So a link whose two
  // halves are unequal in parameter space still has its join at the halfway point of any sweep -- which
  // is what keeps a two-colour gradient meeting at the visual middle.
  assert.strictEqual(remapThroughMidpoint(2, 1, 0.5), 1, 'the midpoint, exactly');
  assert.strictEqual(remapThroughMidpoint(2, 1, 0), 0);
  assert.strictEqual(remapThroughMidpoint(2, 1, 1), 2);
  // An UNEVEN split: the midpoint parameter is 0.2 of the way along, but still lands at fraction 0.5.
  assert.strictEqual(remapThroughMidpoint(1, 0.2, 0.5), 0.2);
  assert.ok(Math.abs(remapThroughMidpoint(1, 0.2, 0.25) - 0.1) < 1e-12, 'linear in the first half');
  assert.ok(Math.abs(remapThroughMidpoint(1, 0.2, 0.75) - 0.6) < 1e-12, 'and in the second');
  // Continuous and monotonic across the join, which a mismatched pair of half-mappings would break.
  let previous = -Infinity;
  for (let fraction = 0; fraction <= 1.0001; fraction += 0.05) {
    const value = remapThroughMidpoint(1, 0.2, Math.min(fraction, 1));
    assert.ok(value >= previous - 1e-12, `monotonic at ${fraction}`);
    previous = value;
  }
  assert.ok(Math.abs(remapThroughMidpoint(1, 0.2, 0.5 - 1e-9) - 0.2) < 1e-6, 'continuous from below');
  assert.ok(Math.abs(remapThroughMidpoint(1, 0.2, 0.5 + 1e-9) - 0.2) < 1e-6, 'and from above');
  // The exact-0.5 short circuit agrees with both linear branches, so it is an optimisation and not a
  // special case with its own answer.
  assert.strictEqual(remapThroughMidpoint(2, 1, 0.5), 2 * 1 * 0.5);
}

// --- splitCubic: de Casteljau, checked by exactness ------------------------------------------------
{
  const coords = [0, 30, 70, 100];
  const split = splitCubic(coords, 0.5);
  assert.strictEqual(split.length, SPLIT_POINTS);
  // The ends are the original's ends, and index 3 is the shared join.
  assert.strictEqual(split[0], coords[0]);
  assert.strictEqual(split[6], coords[3]);
  assert.ok(Math.abs(split[3] - evaluateCubic(coords, 0, 0.5)) < 1e-12,
    'the join is the point on the original curve');
}
{
  // THE PROPERTY THAT MATTERS: both halves are EXACT. Together they trace the same curve as the
  // original, so evaluating the split at any parameter agrees with the original at the corresponding
  // one. A de Casteljau step with a transposed term would still produce a plausible-looking curve.
  const coords = [1, 17, -4, 9];
  for (const at of [0.25, 0.5, 0.75]) {
    const split = splitCubic(coords, at);
    for (let step = 0; step <= 10; step++) {
      const t = step / 10;
      // First half: the split's parameter u maps to the original's t = at * u.
      const fromFirst = evaluateCubic(split, 0, t);
      const onOriginal = evaluateCubic(coords, 0, at * t);
      assert.ok(Math.abs(fromFirst - onOriginal) < 1e-9,
        `first half exact at split=${at}, t=${t} (${fromFirst} vs ${onOriginal})`);
      // Second half: u maps to t = at + (1 - at) * u.
      const fromSecond = evaluateCubic(split, SECOND_CUBIC_OFFSET, t);
      const onOriginalLater = evaluateCubic(coords, 0, at + (1 - at) * t);
      assert.ok(Math.abs(fromSecond - onOriginalLater) < 1e-9,
        `second half exact at split=${at}, t=${t}`);
    }
  }
}
{
  // The two halves' arc lengths sum to the whole -- the same exactness stated as a measurement.
  //
  // The tolerance here is 1e-3, not the 1e-9 used for the evaluation checks above, and the reason is
  // quadrature rather than any inexactness in the split. `bezierLength` takes a FIXED 50 samples of
  // whatever curve it is given, so measuring the halves separately spends 100 samples where the whole
  // spent 50, on a curve whose parameterisation is no longer uniform. The two sums are approximating the
  // same integral by different rules, and they agree to about 1.5e-4 relative. Demanding 1e-6 here would
  // be asserting that a 50-point rule is exact, which it is not.
  const xs = [0, 30, 70, 100];
  const ys = [0, 80, -20, 40];
  const whole = bezierLength(xs, ys, FINE_QUADRATURE);
  const splitX = splitCubic(xs, 0.5);
  const splitY = splitCubic(ys, 0.5);
  const firstHalf = bezierLength(splitX.slice(0, 4), splitY.slice(0, 4), FINE_QUADRATURE);
  const secondHalf = bezierLength(splitX.slice(3), splitY.slice(3), FINE_QUADRATURE);
  assert.ok(Math.abs((firstHalf + secondHalf) - whole) / whole < 1e-3,
    `the halves sum to the whole (${firstHalf} + ${secondHalf} vs ${whole})`);
  // Both halves are a real fraction of the curve, so this is not passing by one of them being ~0.
  assert.ok(firstHalf > 0.3 * whole && secondHalf > 0.3 * whole, 'each half is a substantial piece');
}
{
  // Degenerate splits: at 0 and 1 the curve is unchanged, with one half collapsed to a point.
  const coords = [0, 30, 70, 100];
  const atZero = splitCubic(coords, 0);
  assert.deepStrictEqual(atZero.slice(0, 4), [0, 0, 0, 0], 'the first half is a point');
  assert.deepStrictEqual(atZero.slice(3), coords, 'and the second is the original');
  const atOne = splitCubic(coords, 1);
  assert.deepStrictEqual(atOne.slice(0, 4), coords);
  assert.deepStrictEqual(atOne.slice(3), [100, 100, 100, 100]);
}
{
  // A straight line splits into two straight lines, evenly parameterised -- a check that needs no
  // reference implementation to read.
  const split = splitCubic([0, 1 / 3, 2 / 3, 1], 0.5);
  assert.deepStrictEqual(split.map(value => Number(value.toFixed(10))), [
    0, 1 / 6, 1 / 3, 0.5, 2 / 3, 5 / 6, 1,
  ].map(value => Number(value.toFixed(10))));
}

console.log('MODULE: all assertions passed');
