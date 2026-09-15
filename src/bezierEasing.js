/**
 * Cubic-bezier easing, as CSS defines it.
 *
 * A CSS `cubic-bezier(x1, y1, x2, y2)` curve is parametric: both x and y are cubic functions of a parameter `t`, and
 * the first and last control points are pinned to (0,0) and (1,1). Easing a fraction therefore means solving
 * `x(t) = fraction` for `t` and evaluating `y(t)` — there is no closed form, so it is solved numerically.
 *
 * Refactored from the minified bundle: `Vx` -> `cubicBezierEase`, `Xx` -> `linearEase`, `Wx` -> `defaultEase`.
 */

/** Newton-Raphson passes before falling back to bisection. */
const NEWTON_ITERATIONS = 8;

/** Below this the derivative is too flat for Newton to make progress. */
const MIN_SLOPE = 0.000001;

/** Solver precision is `1 / (PRECISION_SCALE * duration)`, so longer animations are solved more finely. */
const PRECISION_SCALE = 200;

/**
 * Eases `fraction` through the curve with the given control points.
 *
 * Solves for the curve parameter with **Newton-Raphson first, bisection as a fallback**. Newton converges in a few
 * passes for well-behaved curves but can stall where the curve is nearly flat; bisection always converges, just more
 * slowly. Trying the fast method first and falling back is why this is fast enough to run per frame.
 *
 * Precision scales with `duration`: a long animation needs a finer solution, because the same parameter error spans
 * more frames and would be visible.
 *
 * @param {number} fraction 0..1 progress through the animation
 * @param {number} x1 first control point's x
 * @param {number} y1 first control point's y
 * @param {number} x2 second control point's x
 * @param {number} y2 second control point's y
 * @param {number} duration used only to choose the solver precision
 */
export function cubicBezierEase(fraction, x1, y1, x2, y2, duration) {
  // Polynomial coefficients, from expanding the cubic with endpoints pinned at 0 and 1.
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const xAt = t => ((ax * t + bx) * t + cx) * t;
  const xSlopeAt = t => (3 * ax * t + 2 * bx) * t + cx;
  const yAt = t => ((ay * t + by) * t + cy) * t;

  /** Solves `xAt(t) === target` to within `epsilon`. */
  const solveForX = (target, epsilon) => {
    let t = target;

    for (let pass = 0; pass < NEWTON_ITERATIONS; pass++) {
      const error = xAt(t) - target;
      if (Math.abs(error) < epsilon) return t;

      const slope = xSlopeAt(t);
      // Too flat for Newton to converge; hand over to bisection.
      if (Math.abs(slope) < MIN_SLOPE) break;

      t -= error / slope;
    }

    let low = 0;
    let high = 1;
    t = target;

    // Newton may have wandered outside the curve's domain.
    if (t < low) return low;
    if (t > high) return high;

    while (low < high) {
      const x = xAt(t);
      if (Math.abs(x - target) < epsilon) return t;
      if (target > x) low = t;
      else high = t;
      t = (high - low) / 2 + low;
    }

    return t;
  };

  return yAt(solveForX(fraction, 1 / (PRECISION_SCALE * duration)));
}

/** Linear easing: the fraction itself, clamped to 0..1. */
export function linearEase(fraction) {
  if (fraction < 0) return 0;
  if (fraction > 1) return 1;
  return fraction;
}

/**
 * The default easing curve, `cubic-bezier(0.25, 0.01, 0.25, 1)`.
 *
 * A slow, almost stationary start followed by a long glide to a stop — `y1` of 0.01 is what makes the beginning
 * nearly flat. Note the duration passed to the solver is fixed at 1 here rather than the animation's real duration,
 * so precision does not scale for this curve.
 */
export function defaultEase(fraction) {
  if (fraction < 0) return 0;
  if (fraction > 1) return 1;
  return cubicBezierEase(fraction, 0.25, 0.01, 0.25, 1, 1);
}
