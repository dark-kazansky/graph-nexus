/**
 * Deterministic pseudo-random number generation and distributions.
 *
 * Layouts need reproducible randomness so the same graph arranges identically
 * across runs, hence a seedable generator rather than Math.random.
 *
 * Refactored from the minified bundle:
 *   xr -> INT32_MAX          Ar -> createSeededGenerator
 *   wr -> unseededGenerator  Ir -> distributions (uniform/uniformi32/gaussian)
 *   pr -> clamp              br -> logisticBlend
 *   rr, sr -> SMALL_EPSILON, MACHINE_EPSILON
 */

/** 2^31 - 1, the modulus of the Lehmer generator. */
export const INT32_MAX = 2147483647;

export const SMALL_EPSILON = 0.000001;

/** Double-precision machine epsilon. */
export const MACHINE_EPSILON = 2.2e-16;

/* --------------------------------------------------------------- numerics */

export function clamp(value, minimum, maximum) {
  if (value < minimum) return minimum;
  return value > maximum ? maximum : value;
}

/**
 * Logistic (S-curve) blend from `from` to `to` as `at` moves across
 * [rangeStart, rangeEnd]. Used to ease layout parameters rather than stepping
 * them abruptly.
 *
 * @param {number} steepness higher values tighten the transition
 */
export function logisticBlend(from, to, rangeStart, rangeEnd, at, steepness = 12) {
  const span = rangeEnd - rangeStart;
  const midpoint = rangeStart + 0.5 * span;
  const exponent = -(steepness / span) * (at - midpoint);
  return from + (to - from) / (1 + Math.E ** exponent);
}

/* ------------------------------------------------------------- generators */

/**
 * Lehmer generator using Schrage's method, which keeps every intermediate
 * product inside 32 bits so results are identical across platforms.
 *
 * @param {number} seed
 * @returns {{ (): number, reset: (seed: number) => void, state: () => number }}
 *   a function yielding integers in [0, INT32_MAX)
 */
export function createSeededGenerator(seed) {
  const MULTIPLIER = 48271;
  const QUOTIENT = 44488; // INT32_MAX / MULTIPLIER
  const REMAINDER = 3399; // INT32_MAX % MULTIPLIER

  let state = Math.round(seed) % INT32_MAX;

  const next = () => {
    const candidate =
      MULTIPLIER * (state % QUOTIENT | 0) - REMAINDER * ((state / QUOTIENT) | 0);
    state = candidate > 0 ? candidate : candidate + INT32_MAX;
    return state - 1;
  };

  next.reset = newSeed => {
    state = newSeed;
  };
  next.state = () => state;

  return next;
}

/**
 * Non-reproducible generator with the same interface. `reset` and `state`
 * throw, since an unseeded stream has neither.
 */
export const unseededGenerator = (() => {
  const unsupported = () => {
    throw new Error('Invalid operation');
  };

  const next = () => (Math.random() * INT32_MAX) | 0;
  next.reset = unsupported;
  next.state = unsupported;
  return next;
})();

/* ---------------------------------------------------------- distributions */

/** Continuous uniform over [low, high). */
export function uniform(low = 0, high = 1, generator = unseededGenerator) {
  const span = high - low;
  const sample = () => low + span * (generator() / INT32_MAX);
  sample.rng = generator;
  return sample;
}

/** Discrete uniform over the inclusive integer range [low, high]. */
export function uniformInt32(low, high, generator = unseededGenerator) {
  const span = high - low + 1;
  const sample = () => Math.floor(low + span * (generator() / INT32_MAX));
  sample.rng = generator;
  return sample;
}

/**
 * Normal distribution via the Marsaglia polar method, which produces two
 * independent samples per iteration; the spare is cached for the next call.
 */
export function gaussian(mean = 0, standardDeviation = 1, generator = unseededGenerator) {
  const SCALE = 2 / INT32_MAX;
  let spare = -1;
  let hasSpare = false;

  const sample = () => {
    if (hasSpare) {
      hasSpare = false;
      return mean + standardDeviation * spare;
    }

    let x;
    let y;
    let radiusSquared;
    do {
      x = generator() * SCALE - 1;
      y = generator() * SCALE - 1;
      radiusSquared = x * x + y * y;
    } while (radiusSquared >= 1 || radiusSquared === 0);

    const factor = Math.sqrt((-2 * Math.log(radiusSquared)) / radiusSquared);
    spare = y * factor;
    hasSpare = true;
    return mean + standardDeviation * x * factor;
  };

  sample.rng = generator;
  return sample;
}

export const distributions = { uniform, uniformi32: uniformInt32, gaussian };
