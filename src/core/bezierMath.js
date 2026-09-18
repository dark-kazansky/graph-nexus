/**
 * Cubic Bezier evaluation, splitting and arc length.
 *
 * Arc length has no closed form for a cubic, so it is integrated numerically. The
 * two weight tables below are precomputed quadrature rules: each row holds four
 * weights that, dotted with the four control-point coordinates, give the curve's
 * derivative at one sample point *already multiplied by the sample spacing*. So
 * summing `hypot(dx, dy)` over every row yields the length directly, with no
 * further scaling.
 *
 * Two resolutions are provided: 50 samples for accuracy, 25 for speed.
 *
 * Coordinates are passed as flat arrays of x or y values, with an offset, so a
 * split curve's two halves can share one array: indices 0..3 are the first cubic
 * and 3..6 the second, with index 3 the shared join.
 *
 * Refactored from the minified bundle:
 *   jd -> FINE_SEGMENT_WEIGHTS   Kd -> COARSE_SEGMENT_WEIGHTS
 *   Hd -> fineSegmentDeltaAt          Qd -> coarseSegmentDeltaAt
 *   Jd -> FINE_QUADRATURE           _d -> COARSE_QUADRATURE
 *   qd -> bezierLength              $d -> evaluateAcrossSplit
 *   tf -> remapThroughMidpoint      ef -> splitCubic
 *   of -> evaluateCubic             rf -> evaluateCubicDerivative
 *   Ud -> FINE_SAMPLE_COUNT
 */

/** Samples in the accurate rule. */
export const FINE_SAMPLE_COUNT = 50;

/**
 * Per-segment chord weights, 50 samples.
 *
 * RECONSTRUCTED (GAPS.md §2). Both `Hd` and `Qd` had their bodies replaced by
 * `return -NaN`, leaving only the table lookup. The reconstruction is not a guess --
 * the table turns out to have an exact closed form, and the body is the only thing
 * that can produce it.
 *
 * Row `n` is the difference of the Bernstein basis across one sample step:
 *
 *     row[n] = B(t(n+1)) - B(t(n)),  where t(k) = k / 50
 *     B(t)   = [(1-t)^3, 3t(1-t)^2, 3t^2(1-t), t^3]
 *
 * Every one of the 50 fine and 25 coarse rows matches that to machine precision
 * (~2.6e-16, pinned in `core-bezier-math.mjs`). Two consequences worth naming, because
 * they explain the code that uses this:
 *
 *  - Dotted with control points, a row gives the *chord vector* of segment `n` -- the
 *    straight step from the curve at t(n) to the curve at t(n+1). It is NOT a scaled
 *    derivative, though it is close to one for large N. This is why the consumer field
 *    is called `segmentDelta` and why `bezierLinkGeometry` can treat the result as a
 *    line segment with a real length, direction, and sin/cos.
 *  - Every row therefore sums to zero (the basis sums to 1 at both ends, so the
 *    difference cancels), and a row dotted with a straight unit line `[0, 1/3, 2/3, 1]`
 *    gives exactly 1/N -- 0.02 fine, 0.04 coarse.
 *
 * So `bezierLength` is the length of the inscribed N-segment polyline, which slightly
 * UNDER-estimates the true arc length. That is the source of the ~1.5e-4 gap when the
 * halves of a split curve are measured separately: 100 short chords hug the curve
 * closer than 50 long ones. It is an approximation by design, not a defect.
 */
const FINE_SEGMENT_WEIGHTS = [
  [-0.058808, 0.057624, 0.001176, 8e-06],
  [-0.056456, 0.052968, 0.003432, 5.6e-05],
  [-0.054152, 0.048456, 0.005544, 0.000152],
  [-0.051896, 0.044088, 0.007512, 0.000296],
  [-0.049688, 0.039864, 0.009336, 0.000488],
  [-0.047528, 0.035784, 0.011016, 0.000728],
  [-0.045416, 0.031848, 0.012552, 0.001016],
  [-0.043352, 0.028056, 0.013944, 0.001352],
  [-0.041336, 0.024408, 0.015192, 0.001736],
  [-0.039368, 0.020904, 0.016296, 0.002168],
  [-0.037448, 0.017544, 0.017256, 0.002648],
  [-0.035576, 0.014328, 0.018072, 0.003176],
  [-0.033752, 0.011256, 0.018744, 0.003752],
  [-0.031976, 0.008328, 0.019272, 0.004376],
  [-0.030248, 0.005544, 0.019656, 0.005048],
  [-0.028568, 0.002904, 0.019896, 0.005768],
  [-0.026936, 0.000408, 0.019992, 0.006536],
  [-0.025352, -0.001944, 0.019944, 0.007352],
  [-0.023816, -0.004152, 0.019752, 0.008216],
  [-0.022328, -0.006216, 0.019416, 0.009128],
  [-0.020888, -0.008136, 0.018936, 0.010088],
  [-0.019496, -0.009912, 0.018312, 0.011096],
  [-0.018152, -0.011544, 0.017544, 0.012152],
  [-0.016856, -0.013032, 0.016632, 0.013256],
  [-0.015608, -0.014376, 0.015576, 0.014408],
  [-0.014408, -0.015576, 0.014376, 0.015608],
  [-0.013256, -0.016632, 0.013032, 0.016856],
  [-0.012152, -0.017544, 0.011544, 0.018152],
  [-0.011096, -0.018312, 0.009912, 0.019496],
  [-0.010088, -0.018936, 0.008136, 0.020888],
  [-0.009128, -0.019416, 0.006216, 0.022328],
  [-0.008216, -0.019752, 0.004152, 0.023816],
  [-0.007352, -0.019944, 0.001944, 0.025352],
  [-0.006536, -0.019992, -0.000408, 0.026936],
  [-0.005768, -0.019896, -0.002904, 0.028568],
  [-0.005048, -0.019656, -0.005544, 0.030248],
  [-0.004376, -0.019272, -0.008328, 0.031976],
  [-0.003752, -0.018744, -0.011256, 0.033752],
  [-0.003176, -0.018072, -0.014328, 0.035576],
  [-0.002648, -0.017256, -0.017544, 0.037448],
  [-0.002168, -0.016296, -0.020904, 0.039368],
  [-0.001736, -0.015192, -0.024408, 0.041336],
  [-0.001352, -0.013944, -0.028056, 0.043352],
  [-0.001016, -0.012552, -0.031848, 0.045416],
  [-0.000728, -0.011016, -0.035784, 0.047528],
  [-0.000488, -0.009336, -0.039864, 0.049688],
  [-0.000296, -0.007512, -0.044088, 0.051896],
  [-0.000152, -0.005544, -0.048456, 0.054152],
  [-5.6e-05, -0.003432, -0.052968, 0.056456],
  [-8e-06, -0.001176, -0.057624, 0.058808],
];

/** The same construction at 25 samples, so `t(k) = k / 25`. */
const COARSE_SEGMENT_WEIGHTS = [
  [-0.115264, 0.110592, 0.004608, 6.4e-05],
  [-0.106048, 0.092544, 0.013056, 0.000448],
  [-0.097216, 0.075648, 0.020352, 0.001216],
  [-0.088768, 0.059904, 0.026496, 0.002368],
  [-0.080704, 0.045312, 0.031488, 0.003904],
  [-0.073024, 0.031872, 0.035328, 0.005824],
  [-0.065728, 0.019584, 0.038016, 0.008128],
  [-0.058816, 0.008448, 0.039552, 0.010816],
  [-0.052288, -0.001536, 0.039936, 0.013888],
  [-0.046144, -0.010368, 0.039168, 0.017344],
  [-0.040384, -0.018048, 0.037248, 0.021184],
  [-0.035008, -0.024576, 0.034176, 0.025408],
  [-0.030016, -0.029952, 0.029952, 0.030016],
  [-0.025408, -0.034176, 0.024576, 0.035008],
  [-0.021184, -0.037248, 0.018048, 0.040384],
  [-0.017344, -0.039168, 0.010368, 0.046144],
  [-0.013888, -0.039936, 0.001536, 0.052288],
  [-0.010816, -0.039552, -0.008448, 0.058816],
  [-0.008128, -0.038016, -0.019584, 0.065728],
  [-0.005824, -0.035328, -0.031872, 0.073024],
  [-0.003904, -0.031488, -0.045312, 0.080704],
  [-0.002368, -0.026496, -0.059904, 0.088768],
  [-0.001216, -0.020352, -0.075648, 0.097216],
  [-0.000448, -0.013056, -0.092544, 0.106048],
  [-6.4e-05, -0.004608, -0.110592, 0.115264],
];

/** Number of control points in one cubic. */
const CUBIC_POINTS = 4;
/** Control points in a split curve: two cubics sharing their join. */
const SPLIT_POINTS = 7;
/** Where the second cubic of a split curve begins. */
const SECOND_CUBIC_OFFSET = 3;

/**
 * Chord delta of fine segment `sample`, for the cubic at offset 0.
 *
 * NAMING DEVIATION: the artifact's `Hd` carried no name of its own. An earlier pass
 * called this `fineDerivativeAt`; it was renamed once the table's closed form showed the
 * result is a chord difference rather than a derivative. `segmentDelta`, the field name
 * the artifact itself uses to reference this function, agrees.
 */
export function fineSegmentDeltaAt(sample, coords) {
  const w = FINE_SEGMENT_WEIGHTS[sample];
  return w[0] * coords[0] + w[1] * coords[1] + w[2] * coords[2] + w[3] * coords[3];
}

/**
 * Chord delta of coarse segment `sample`.
 *
 * Samples at or beyond the table length fall through to the *second* cubic of a
 * split curve, which lets one 50-sample sweep measure both halves. Unreachable via
 * `COARSE_QUADRATURE`, whose `num` is 25 -- kept because it is the only reading
 * consistent with the split-curve layout.
 */
export function coarseSegmentDeltaAt(sample, coords) {
  if (sample >= COARSE_SEGMENT_WEIGHTS.length && coords.length === SPLIT_POINTS) {
    const w = COARSE_SEGMENT_WEIGHTS[sample - COARSE_SEGMENT_WEIGHTS.length];
    return (
      w[0] * coords[SECOND_CUBIC_OFFSET] +
      w[1] * coords[SECOND_CUBIC_OFFSET + 1] +
      w[2] * coords[SECOND_CUBIC_OFFSET + 2] +
      w[3] * coords[SECOND_CUBIC_OFFSET + 3]
    );
  }
  const w = COARSE_SEGMENT_WEIGHTS[sample];
  return w[0] * coords[0] + w[1] * coords[1] + w[2] * coords[2] + w[3] * coords[3];
}

/** Accurate quadrature rule. */
export const FINE_QUADRATURE = { num: FINE_SAMPLE_COUNT, segmentDelta: fineSegmentDeltaAt };

/** Cheaper quadrature rule, half the samples. */
export const COARSE_QUADRATURE = {
  num: FINE_SAMPLE_COUNT / 2,
  segmentDelta: coarseSegmentDeltaAt,
};

/**
 * Approximate arc length of a cubic Bezier: the length of the inscribed polyline.
 *
 * Sums the length of each of the rule's `num` chords. Because a chord is shorter than
 * the arc it subtends, this always slightly under-estimates -- about 1.5e-4 relative at
 * 50 samples on a strongly curved cubic, less on a flatter one, and exactly right on a
 * straight line.
 *
 * @param {ArrayLike<number>} xs control-point x values
 * @param {ArrayLike<number>} ys control-point y values
 * @param {{num: number, segmentDelta: Function}} quadrature rule to use
 */
export function bezierLength(xs, ys, quadrature) {
  let total = 0;
  for (let sample = 0; sample < quadrature.num; sample++) {
    const dx = quadrature.segmentDelta(sample, xs);
    const dy = quadrature.segmentDelta(sample, ys);
    total += Math.sqrt(dx * dx + dy * dy);
  }
  return total;
}

/**
 * Cubic Bezier value, in Bernstein form.
 *
 * @param {ArrayLike<number>} coords
 * @param {number} offset index of the first control point
 * @param {number} t 0..1
 */
export function evaluateCubic(coords, offset, t) {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return (
    uu * u * coords[offset] +
    3 * uu * t * coords[offset + 1] +
    3 * u * tt * coords[offset + 2] +
    tt * t * coords[offset + 3]
  );
}

/**
 * First derivative of a cubic Bezier.
 *
 * Expanded from `3[(1-t)^2(P1-P0) + 2(1-t)t(P2-P1) + t^2(P3-P2)]`, collecting
 * terms per control point so each is touched once.
 */
export function evaluateCubicDerivative(coords, offset, t) {
  const u = 1 - t;
  const tt = t * t;
  return (
    -3 * u * u * coords[offset] +
    3 * u * (1 - 3 * t) * coords[offset + 1] +
    3 * (2 * t - 3 * tt) * coords[offset + 2] +
    3 * tt * coords[offset + 3]
  );
}

/**
 * Evaluates across a split curve, where the parameter runs 0..2.
 *
 * A value above 1 selects the second cubic and is rebased into its own 0..1 range,
 * so callers can treat a two-segment link as one continuous parameter.
 *
 * @param {Function} evaluate `evaluateCubic` or `evaluateCubicDerivative`
 */
export function evaluateAcrossSplit(evaluate, coords, t) {
  return t > 1
    ? evaluate(coords, SECOND_CUBIC_OFFSET, t - 1)
    : evaluate(coords, 0, t);
}

/**
 * Remaps a 0..1 fraction onto a parameter range that bends at a midpoint.
 *
 * The midpoint is pinned to a fraction of 0.5, with each half mapped linearly. A
 * link whose two halves are unequal in parameter space therefore still has its
 * join at the halfway point of any sweep across it, which is what keeps a
 * two-colour gradient meeting at the visual middle.
 *
 * @param {number} end parameter at fraction 1
 * @param {number} midpoint parameter at fraction 0.5
 * @param {number} fraction 0..1
 */
export function remapThroughMidpoint(end, midpoint, fraction) {
  if (fraction === 0.5) return midpoint;
  if (fraction < 0.5) return 2 * midpoint * fraction;
  return midpoint + 2 * (end - midpoint) * (fraction - 0.5);
}

/**
 * Splits a cubic at `t` into two cubics, by de Casteljau.
 *
 * Returns seven values: the first cubic is indices 0..3, the second 3..6, sharing
 * index 3 as the point on the original curve. Both halves are exact -- together
 * they trace the same curve as the original.
 *
 * @returns {number[]} length 7
 */
export function splitCubic(coords, t) {
  const p01 = coords[0] + t * (coords[1] - coords[0]);
  const p12 = coords[1] + t * (coords[2] - coords[1]);
  const p23 = coords[2] + t * (coords[3] - coords[2]);
  const p012 = p01 + t * (p12 - p01);
  const p123 = p12 + t * (p23 - p12);
  // The join could be found as `p012 + t * (p123 - p012)`; evaluating directly is
  // equivalent and does not compound the rounding of the levels above.
  const join = evaluateCubic(coords, 0, t);
  return [coords[0], p01, p012, join, p123, p23, coords[3]];
}

export { CUBIC_POINTS, SPLIT_POINTS, SECOND_CUBIC_OFFSET };
