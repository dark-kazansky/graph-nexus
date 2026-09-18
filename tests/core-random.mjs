/**
 * Persisted suite for `src/random.js` (12 importers).
 *
 * This module is small but it is the one every layout's **reproducibility** rests on: the same graph must
 * arrange identically across runs, which is why a seeded Lehmer generator exists here instead of
 * `Math.random`. A regression would not throw or look wrong — it would quietly make layouts
 * irreproducible, or make them all identical.
 *
 * So the first thing pinned is the exact output sequence for a known seed. That is a **golden test**: it
 * fails if the multiplier, the Schrage decomposition, the modulus or the `- 1` on the return value change
 * at all. The rest covers two degenerate cases worth knowing about and one genuine asymmetry:
 *
 *  - **seed 0 is a fixed point.** The generator returns the same number forever. Same for
 *    `INT32_MAX`. A caller that seeds with a falsy value gets a constant stream, not a random one.
 *  - **`reset` does not round its argument, but the constructor does.** So `createSeededGenerator(1.6)`
 *    and `generator.reset(1.6)` produce different streams.
 *  - **`uniformInt32` can exceed its inclusive top** — but only for a generator that returns exactly
 *    `INT32_MAX`, which neither generator here ever does. Pinned from both directions.
 *
 * Run: node core-random.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  INT32_MAX, SMALL_EPSILON, MACHINE_EPSILON, clamp, logisticBlend,
  createSeededGenerator, unseededGenerator, uniform, uniformInt32, gaussian, distributions,
} from '../src/core/random.js';

/** A generator stub returning fixed values, so a distribution can be tested without randomness. */
const fixedGenerator = (...values) => {
  let at = 0;
  return () => values[at++ % values.length];
};

// --- constants ------------------------------------------------------------------------------------
{
  assert.strictEqual(INT32_MAX, 2147483647, '2^31 - 1, the Lehmer modulus');
  assert.strictEqual(INT32_MAX, 2 ** 31 - 1);
  assert.strictEqual(SMALL_EPSILON, 0.000001);
  assert.strictEqual(MACHINE_EPSILON, 2.2e-16);
  assert.ok(SMALL_EPSILON > MACHINE_EPSILON,
    'two different tolerances for two different jobs -- a geometric one and a floating-point one');
}

// --- clamp ----------------------------------------------------------------------------------------
{
  assert.strictEqual(clamp(5, 0, 10), 5, 'inside the range, unchanged');
  assert.strictEqual(clamp(-1, 0, 10), 0);
  assert.strictEqual(clamp(11, 0, 10), 10);
  assert.strictEqual(clamp(0, 0, 10), 0, 'the bounds are inclusive');
  // Note: spelling the lower test `<=` is an equivalent mutant -- when the value equals the minimum,
  // returning the minimum is returning the value.
  assert.strictEqual(clamp(10, 0, 10), 10);
  assert.strictEqual(clamp(-5, -10, -1), -5, 'negative ranges work');
  // Inverted bounds are not validated: the maximum wins, because the minimum test runs first and its
  // result is then compared against the maximum. Transcribed, since no caller relies on it either way.
  assert.strictEqual(clamp(5, 10, 0), 10);
}

// --- logisticBlend --------------------------------------------------------------------------------
{
  // At the midpoint of the range the blend is exactly halfway, whatever the steepness -- that is the
  // defining property of the S-curve and the one thing here that must hold exactly.
  assert.strictEqual(logisticBlend(0, 100, 0, 10, 5), 50);
  assert.strictEqual(logisticBlend(0, 100, 0, 10, 5, 1), 50, 'steepness does not move the midpoint');
  assert.strictEqual(logisticBlend(0, 100, 0, 10, 5, 100), 50);
  assert.strictEqual(logisticBlend(20, 20, 0, 10, 3), 20, 'a blend between equal ends is constant');
}
{
  // It EASES rather than clamping: the ends are approached, not reached. That is the point of using it
  // instead of a linear ramp, and it means a caller must not expect `from` exactly at `rangeStart`.
  const low = logisticBlend(0, 100, 0, 10, 0);
  const high = logisticBlend(0, 100, 0, 10, 10);
  assert.ok(low > 0 && low < 1, `just above the start (${low})`);
  assert.ok(high > 99 && high < 100, `just below the end (${high})`);
  assert.ok(Math.abs((low + high) - 100) < 1e-9, 'and symmetric about the midpoint');
}
{
  // Higher steepness tightens the transition, so a point off the midpoint moves further toward its end.
  const gentle = logisticBlend(0, 100, 0, 10, 7, 1);
  const default12 = logisticBlend(0, 100, 0, 10, 7);
  const steep = logisticBlend(0, 100, 0, 10, 7, 50);
  assert.ok(gentle < default12 && default12 < steep,
    `steepness orders the results (${gentle} < ${default12} < ${steep})`);
  assert.ok(steep > 99, 'a very steep curve is effectively a step');
  assert.ok(gentle > 50 && gentle < 60, 'a gentle one is barely past the middle');
}
{
  // Monotonic across the range, and it does not stop at the range ends.
  let previous = -Infinity;
  for (let at = -5; at <= 15; at += 1) {
    const value = logisticBlend(0, 100, 0, 10, at);
    assert.ok(value > previous, `monotonic at ${at}`);
    previous = value;
  }
  // Descending blends work: `from` and `to` are just endpoints.
  assert.ok(logisticBlend(100, 0, 0, 10, 2) > logisticBlend(100, 0, 0, 10, 8));
}

// --- createSeededGenerator: the golden sequence ---------------------------------------------------
{
  // GOLDEN. These are the first five draws for seed 1. If this fails, the generator has changed and
  // every layout in the library now arranges differently -- which is the whole thing this module exists
  // to prevent. Do not "update the expected values" without deciding that deliberately.
  const generator = createSeededGenerator(1);
  assert.deepStrictEqual(
    [generator(), generator(), generator(), generator(), generator()],
    [48270, 182605793, 1291394885, 1914720636, 2078669040],
  );
  // The first draw is `MULTIPLIER - 1`: state 1 becomes 48271, and the returned value is state - 1.
  assert.strictEqual(createSeededGenerator(1)(), 48271 - 1);
}
{
  // Reproducible: two generators on the same seed agree, and `reset` rewinds.
  const first = createSeededGenerator(42);
  const second = createSeededGenerator(42);
  const draws = [first(), first(), first()];
  assert.deepStrictEqual([second(), second(), second()], draws, 'same seed, same stream');

  first.reset(42);
  assert.deepStrictEqual([first(), first(), first()], draws, 'reset replays it');
}
{
  // Different seeds diverge -- worth asserting, because a broken state update could ignore the seed.
  assert.notDeepStrictEqual(
    [createSeededGenerator(1)(), createSeededGenerator(1)()],
    [createSeededGenerator(2)(), createSeededGenerator(2)()],
  );
}
{
  // `state()` exposes the internal state, which is one MORE than the last value returned.
  const generator = createSeededGenerator(1);
  const drawn = generator();
  assert.strictEqual(generator.state(), drawn + 1);
}
{
  // Every draw is inside [0, INT32_MAX), which is what the distributions divide by.
  const generator = createSeededGenerator(12345);
  let lowest = Infinity;
  let highest = -Infinity;
  for (let count = 0; count < 20000; count++) {
    const value = generator();
    assert.ok(Number.isInteger(value), 'integers only');
    if (value < lowest) lowest = value;
    if (value > highest) highest = value;
  }
  assert.ok(lowest >= 0, `never negative (${lowest})`);
  assert.ok(highest < INT32_MAX, `and strictly below the modulus (${highest})`);
}
{
  // THE DEGENERATE SEEDS. Zero is a fixed point of the recurrence, so the "random" stream is a constant.
  // Pinned because it is a live trap: `createSeededGenerator(options.seed)` with a missing option seeds
  // with 0 and produces a layout where every node draws the same number.
  const zero = createSeededGenerator(0);
  assert.deepStrictEqual([zero(), zero(), zero()], [INT32_MAX - 1, INT32_MAX - 1, INT32_MAX - 1],
    'seed 0 returns the same value forever');
  const atModulus = createSeededGenerator(INT32_MAX);
  assert.deepStrictEqual([atModulus(), atModulus()], [INT32_MAX - 1, INT32_MAX - 1],
    'and so does the modulus itself, which reduces to 0');
  // A negative seed does NOT degenerate; it produces a normal-looking stream.
  const negative = createSeededGenerator(-1);
  assert.notStrictEqual(negative(), negative(), 'a negative seed still varies');
  // The `% INT32_MAX` on the seed turns out to be DEFENSIVE rather than load-bearing: Schrage's
  // decomposition already reduces modulo INT32_MAX, so an out-of-range seed gives the same stream as its
  // reduction either way. Recorded here so the equivalent mutant is not chased.
  assert.strictEqual(createSeededGenerator(INT32_MAX + 5)(), createSeededGenerator(5)());
  assert.strictEqual(createSeededGenerator(2 * INT32_MAX + 3)(), createSeededGenerator(3)());
}
{
  // The constructor ROUNDS its seed; `reset` does not. So these two are different streams, and the
  // asymmetry is real rather than theoretical.
  assert.strictEqual(createSeededGenerator(1.6)(), createSeededGenerator(2)(),
    'the constructor rounds, so 1.6 is seed 2');
  const generator = createSeededGenerator(1);
  generator.reset(1.6);
  assert.strictEqual(generator(), createSeededGenerator(1)(),
    'but reset takes 1.6 as-is, and the Schrage arithmetic truncates it to 1');
  assert.notStrictEqual(createSeededGenerator(1.6)(), generator(),
    'the two entry points therefore disagree -- transcribed, not reconciled');
}

// --- unseededGenerator ----------------------------------------------------------------------------
{
  // Same call interface, so it is substitutable -- but `reset` and `state` throw rather than silently
  // doing nothing, because an unseeded stream genuinely has neither and a caller asking for one is
  // making a mistake it should hear about.
  assert.strictEqual(typeof unseededGenerator, 'function');
  assert.throws(() => unseededGenerator.reset(1), /Invalid operation/);
  assert.throws(() => unseededGenerator.state(), /Invalid operation/);

  for (let count = 0; count < 1000; count++) {
    const value = unseededGenerator();
    assert.ok(Number.isInteger(value) && value >= 0 && value < INT32_MAX,
      `in range and integral (${value})`);
  }
  // And it is genuinely not reproducible, which is the one thing it must not accidentally become.
  const runs = new Set();
  for (let count = 0; count < 20; count++) runs.add(unseededGenerator());
  assert.ok(runs.size > 15, 'successive draws differ');
}

// --- uniform --------------------------------------------------------------------------------------
{
  // Half-open [low, high): the low end is produced by a generator draw of 0, and the high end would need
  // a draw of exactly INT32_MAX, which no conforming generator produces.
  assert.strictEqual(uniform(0, 1, fixedGenerator(0))(), 0);
  assert.strictEqual(uniform(0, 1, fixedGenerator(INT32_MAX))(), 1,
    'a draw of exactly the modulus would reach the top -- unreachable in practice, pinned as arithmetic');
  // The midpoint scales, to within floating point: the divisor is INT32_MAX while the half-way draw is
  // (INT32_MAX + 1) / 2, so the result is a hair over.
  assert.ok(Math.abs(uniform(10, 20, fixedGenerator((INT32_MAX + 1) / 2))() - 15) < 1e-8);
  assert.strictEqual(uniform(-10, 10, fixedGenerator(0))(), -10, 'negative ranges work');
  assert.strictEqual(uniform(5, 5, fixedGenerator(12345))(), 5, 'a zero-width range is constant');
}
{
  // The defaults are [0, 1) on the unseeded generator, which is the `Math.random` shape callers expect.
  const sample = uniform();
  for (let count = 0; count < 500; count++) {
    const value = sample();
    assert.ok(value >= 0 && value < 1, `default range (${value})`);
  }
  assert.strictEqual(uniform(undefined, undefined, fixedGenerator(0))(), 0);
  assert.strictEqual(uniform(0, 1).rng, unseededGenerator, 'and the default generator is the unseeded one');
}
{
  // The generator is exposed as `rng`, which is how a caller reseeds a distribution it was handed.
  const generator = createSeededGenerator(1);
  const sample = uniform(0, 1, generator);
  assert.strictEqual(sample.rng, generator);
  const first = sample();
  sample.rng.reset(1);
  assert.strictEqual(sample(), first, 'reseeding through `rng` replays the distribution');
}

// --- uniformInt32 ---------------------------------------------------------------------------------
{
  // INCLUSIVE of both ends, which is why the span is `high - low + 1`.
  assert.strictEqual(uniformInt32(1, 6, fixedGenerator(0))(), 1);
  assert.strictEqual(uniformInt32(3, 3, fixedGenerator(12345))(), 3, 'a single-value range');
  assert.strictEqual(uniformInt32(1, 6, fixedGenerator((INT32_MAX + 1) / 2))(), 4, 'the middle');
  assert.strictEqual(uniformInt32(-2, 2, fixedGenerator(0))(), -2);
}
{
  // The top of the range IS reachable, unlike `uniform`'s, because the floor of a value just under
  // `high + 1` is `high`.
  const almostAll = uniformInt32(1, 6, fixedGenerator(INT32_MAX - 1))();
  assert.strictEqual(almostAll, 6, 'the largest draw a generator can produce lands on the top value');
  // TRANSCRIBED: a draw of exactly INT32_MAX would overshoot to 7. No generator here produces it -- both
  // are capped at INT32_MAX - 1 -- so the range holds. Pinned from both sides so the dependency on that
  // cap is a recorded fact rather than an accident.
  assert.strictEqual(uniformInt32(1, 6, fixedGenerator(INT32_MAX))(), 7);
}
{
  // Over many draws from a real generator, every value in the range appears and nothing outside it does.
  const sample = uniformInt32(1, 6, createSeededGenerator(99));
  const seen = new Set();
  for (let count = 0; count < 5000; count++) {
    const value = sample();
    assert.ok(Number.isInteger(value) && value >= 1 && value <= 6, `in range (${value})`);
    seen.add(value);
  }
  assert.strictEqual(seen.size, 6, 'all six faces turn up');
}

// --- gaussian -------------------------------------------------------------------------------------
{
  // Marsaglia polar: two independent samples per iteration, and the spare is cached. So consecutive
  // draws come in pairs from one pass of the loop, and reseeding replays them in the same order.
  const sample = gaussian(0, 1, createSeededGenerator(7));
  const draws = [sample(), sample(), sample(), sample()];
  sample.rng.reset(7);
  assert.deepStrictEqual([sample(), sample(), sample(), sample()], draws, 'reproducible in pairs');
  assert.strictEqual(new Set(draws).size, 4, 'and the cached spare is not simply repeated');
}
{
  // Mean and standard deviation shift and scale the standard normal, and the SAME underlying draw is
  // used -- so a scaled sample is exactly the unscaled one transformed.
  const standard = gaussian(0, 1, createSeededGenerator(7));
  const shifted = gaussian(100, 10, createSeededGenerator(7));
  const first = standard();
  assert.ok(Math.abs(shifted() - (100 + 10 * first)) < 1e-12,
    'mean + sd * z, not a separate draw');
}
{
  // The distribution itself: a large sample should sit near the requested mean and spread. Loose bounds,
  // because this is a sanity check on the transform, not a statistical test.
  const sample = gaussian(50, 5, createSeededGenerator(2024));
  const values = [];
  for (let count = 0; count < 20000; count++) values.push(sample());
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length;
  assert.ok(Math.abs(mean - 50) < 0.5, `mean near 50 (${mean})`);
  assert.ok(Math.abs(Math.sqrt(variance) - 5) < 0.5, `sd near 5 (${Math.sqrt(variance)})`);
  assert.ok(values.some(value => value > 50) && values.some(value => value < 50),
    'and it varies in both directions');
}
{
  // TWO SAMPLES PER PASS is the whole point of the polar method, and it is observable as a call count:
  // two draws cost two generator calls, not four, because the second reads the cached spare. A third
  // costs two more.
  let calls = 0;
  const generator = () => { calls += 1; return INT32_MAX / 4; };
  const sample = gaussian(0, 1, generator);
  sample();
  sample();
  assert.strictEqual(calls, 2, 'the spare is used rather than a fresh pass being run');
  sample();
  assert.strictEqual(calls, 4, 'and the next call starts a new pass');
}
{
  // The rejection loop must reject, or the method does not terminate correctly. A draw of exactly
  // INT32_MAX / 2 maps to the origin, where `Math.log(0)` is -Infinity and the sample would be NaN --
  // so the `radiusSquared === 0` half of the condition is what stops that. Alternated with a usable
  // draw so the loop makes progress rather than spinning.
  const origin = INT32_MAX / 2;
  assert.strictEqual(origin * (2 / INT32_MAX) - 1, 0, 'confirming the fixture really hits the origin');
  const sample = gaussian(0, 1, fixedGenerator(origin, origin, INT32_MAX / 4, INT32_MAX / 4));
  const value = sample();
  assert.ok(Number.isFinite(value), `the zero-radius pass was rejected and retried (${value})`);
  assert.ok(!Number.isNaN(value));
}
{
  // A pass landing OUTSIDE the unit circle is rejected too: 0.9 in both axes gives a radius squared of
  // 1.62, which would put the sample far outside the distribution.
  const outside = INT32_MAX * 0.95;
  const sample = gaussian(0, 1, fixedGenerator(outside, outside, INT32_MAX / 4, INT32_MAX / 4));
  const value = sample();
  assert.ok(Math.abs(value) < 3, `an out-of-circle pass was rejected (${value})`);
}
{
  // The defaults are the standard normal on the unseeded generator.
  const standard = gaussian(undefined, undefined, fixedGenerator(INT32_MAX / 4));
  const explicit = gaussian(0, 1, fixedGenerator(INT32_MAX / 4));
  assert.strictEqual(standard(), explicit(), 'mean 0, standard deviation 1');
  assert.strictEqual(gaussian().rng, unseededGenerator);
}

// --- the namespace --------------------------------------------------------------------------------
{
  assert.deepStrictEqual(Object.keys(distributions), ['uniform', 'uniformi32', 'gaussian']);
  assert.strictEqual(distributions.uniform, uniform);
  assert.strictEqual(distributions.uniformi32, uniformInt32,
    'the namespace keeps the artifact\'s `uniformi32` spelling');
  assert.strictEqual(distributions.gaussian, gaussian);
}

console.log('MODULE: all assertions passed');
