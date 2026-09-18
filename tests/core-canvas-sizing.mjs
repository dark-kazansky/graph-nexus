/**
 * Persisted suite for `src/canvasSizing.js` (5 importers).
 *
 * Two halves with nothing in common. The DOM half (`sizeCanvasToContainer`, `resolveContainer`) needs
 * stubbed globals, so it is driven through minimal `window`/`document` doubles installed below. The pure
 * half (`firstNumberIn`, `rampAt`, `detailForScale`) is a piecewise linear zoom-to-detail curve whose
 * useful properties are continuity and monotonicity — both asserted by sweeping, not by spot checks, since
 * a wrong band boundary keeps every individual value plausible while putting a visible seam in the curve.
 *
 * Three behaviours here read as bugs and are pinned as-is:
 *
 *  - **`firstNumberIn` drops a minus sign** (`'-5px'` is 5) and **rounds sub-half values to 0**
 *    (`'0.4rem'` is 0, which callers then read as falsy). Harmless for the computed pixel lengths it is
 *    used on, but not obvious.
 *  - **`rampAt` on a degenerate range returns 0, not 1**, whenever `value <= from`. The module's comment
 *    claimed otherwise; corrected there, verified here.
 *  - **`resolveContainer` sniffs for `parentNode`** rather than using `instanceof Element`, so any object
 *    carrying that key passes. Deliberate — it is the cheapest property every DOM node has — and it makes
 *    the function testable without a real DOM.
 *
 * Run: node core-canvas-sizing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/**
 * Installs `window` and `document` doubles before the module under test is imported.
 *
 * `sizeCanvasToContainer` reads `window.devicePixelRatio` and `window.getComputedStyle` at call time, not
 * at import time, so these can be reconfigured per case. They are set up first regardless, because the
 * module's import graph reaches `textMeasurement.js`.
 */
const windowStub = {
  devicePixelRatio: 1,
  getComputedStyle: () => ({ width: '', height: '' }),
};
const documentStub = { getElementById: () => null };
globalThis.window = windowStub;
globalThis.document = documentStub;

const {
  firstNumberIn, sizeCanvasToContainer, resolveContainer, rampAt, detailForScale,
} = await import('../src/chart/canvasSizing.js');
const { applyFont } = await import('../src/chart/textMeasurement.js');

/**
 * A canvas double. `width`/`height` are plain properties, as on a real canvas where they are the backing
 * store size; `clientWidth`/`clientHeight` are the laid-out box including padding and border.
 */
const createCanvas = ({ width = 200, height = 100, clientWidth, clientHeight } = {}) => ({
  width,
  height,
  clientWidth: clientWidth !== undefined ? clientWidth : width,
  clientHeight: clientHeight !== undefined ? clientHeight : height,
  style: {},
});

/** A 2D context double that records the scales applied to it. */
const createContext = () => {
  const scales = [];
  return { scale: (x, y) => scales.push([x, y]), scales: () => scales };
};

// --- firstNumberIn --------------------------------------------------------------------------------
{
  // The ordinary cases: a computed pixel length, and a fractional one that rounds.
  assert.strictEqual(firstNumberIn('100px'), 100);
  assert.strictEqual(firstNumberIn('1.5em'), 2, 'rounded, and the unit ignored rather than converted');
  assert.strictEqual(firstNumberIn('12.75pt'), 13);
  assert.strictEqual(firstNumberIn(' 42 '), 42, 'surrounding whitespace is not part of the match');
}
{
  // Only the FIRST number is taken, which is what makes this safe on a shorthand value.
  assert.strictEqual(firstNumberIn('3px 4px'), 3);
  // The implementation maps every match through `Number` and then takes index 0. Wasteful but equivalent
  // to mapping only the first, so no assertion can tell -- recorded here rather than in a survivor list.
}
{
  // Falsy inputs short-circuit to null BEFORE the match, so `0` and `''` never reach the regex.
  assert.strictEqual(firstNumberIn(''), null);
  assert.strictEqual(firstNumberIn(null), null);
  assert.strictEqual(firstNumberIn(undefined), null);
  assert.strictEqual(firstNumberIn(0), null, 'the number 0 is falsy, so it never reaches the regex');
  // A string with no digits matches nothing and also gives null.
  assert.strictEqual(firstNumberIn('auto'), null);
  assert.strictEqual(firstNumberIn('px'), null);
  assert.strictEqual(firstNumberIn('inherit'), null);
}
{
  // THE MINUS SIGN IS DROPPED. `[\d.]+` cannot match it, so a negative length reads as positive.
  assert.strictEqual(firstNumberIn('-5px'), 5, 'the sign is lost, not preserved');
  // AND A SUB-HALF VALUE ROUNDS TO 0, which callers then treat as falsy -- so a tiny styled width is
  // indistinguishable from an absent one. Both transcribed: the computed pixel lengths this reads are
  // non-negative and rarely fractional, so neither arises in practice.
  assert.strictEqual(firstNumberIn('0.4rem'), 0);
  assert.strictEqual(firstNumberIn('0px'), 0, 'and a genuine zero also returns 0, not null');
  assert.strictEqual(firstNumberIn('0.6px'), 1, 'while just above half rounds up');
}

// --- resolveContainer -----------------------------------------------------------------------------
{
  // Nothing supplied is not an error -- it returns null, so a caller can treat "no container" as a state
  // rather than a failure. Every falsy value takes this route.
  assert.strictEqual(resolveContainer(), null);
  assert.strictEqual(resolveContainer(undefined), null);
  assert.strictEqual(resolveContainer(null), null);
  assert.strictEqual(resolveContainer(''), null, 'an empty id string is "nothing", not a failed lookup');
  assert.strictEqual(resolveContainer(0), null);
}
{
  // A string is an element id, looked up through `document`.
  const element = { parentNode: null, tag: 'found' };
  documentStub.getElementById = id => (id === 'chart' ? element : null);
  assert.strictEqual(resolveContainer('chart'), element);
  // An id matching nothing THROWS, and names the id -- unlike the no-argument case, this is a caller error.
  assert.throws(() => resolveContainer('missing'), /container element not found with id: missing/);
  documentStub.getElementById = () => null;
}
{
  // An element is returned as-is. The test is `parentNode !== undefined`, the cheapest property every DOM
  // node has and no plain object does, so it doubles as the element check.
  const detached = { parentNode: null };
  assert.strictEqual(resolveContainer(detached), detached, 'a null parentNode still counts -- detached');
  const attached = { parentNode: { nodeType: 1 } };
  assert.strictEqual(resolveContainer(attached), attached);
}
{
  // Non-elements throw. Each of these fails a different clause of the guard.
  assert.throws(() => resolveContainer({}), /must be valid DOM element or element id/,
    'a plain object has no parentNode');
  assert.throws(() => resolveContainer({ nodeType: 1 }), /must be valid DOM element/,
    'nodeType alone is not enough -- parentNode is the property checked');
  assert.throws(() => resolveContainer(42), /must be valid DOM element/, 'a non-zero number is not an id');
  assert.throws(() => resolveContainer(true), /must be valid DOM element/);
  assert.throws(() => resolveContainer(() => {}), /must be valid DOM element/,
    'a function is not an object by typeof');
  assert.throws(() => resolveContainer([]), /must be valid DOM element/, 'nor is an array an element');
  // THE DUCK TEST IS GENUINELY LOOSE: anything carrying `parentNode` passes, including a bare object.
  // Pinned rather than tightened -- the looseness is what lets this be tested without a DOM, and there is
  // no evidence the artifact intended an `instanceof` check.
  const notReallyAnElement = { parentNode: 'anything at all' };
  assert.strictEqual(resolveContainer(notReallyAnElement), notReallyAnElement);
  //
  // EQUIVALENT MUTANT, recorded rather than chased: dropping the `typeof container !== 'object'` clause
  // and testing only `container.parentNode === undefined` cannot be separated. Falsy values already
  // returned at the top, and strings were handled by the id branch, so everything reaching this line is a
  // non-null non-string. Reading `.parentNode` off a number, boolean, symbol or function all give
  // `undefined` via boxing, so the same error is thrown either way. The `typeof` clause avoids a property
  // read on a primitive rather than changing any outcome -- it would take a Proxy with a throwing get trap
  // to tell them apart, which no caller can produce.
}

// --- sizeCanvasToContainer ------------------------------------------------------------------------
{
  // At a pixel ratio of 1 the backing store matches the CSS size, and the CSS size is written back as an
  // explicit pixel string.
  windowStub.devicePixelRatio = 1;
  const canvas = createCanvas({ width: 200, height: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, false);
  assert.strictEqual(canvas.style.width, '200px');
  assert.strictEqual(canvas.style.height, '100px');
  assert.strictEqual(canvas.width, 200, 'backing store equals CSS size at ratio 1');
  assert.strictEqual(canvas.height, 100);
  assert.deepStrictEqual(context.scales(), [[1, 1]], 'the context is still scaled, by 1');
}
{
  // THE HIGH-DPI CASE, which is the whole point: the backing store is `devicePixelRatio` times the CSS
  // size, the CSS size is unchanged, and the context is scaled to match -- so drawing code keeps working
  // in CSS pixels and gets a sharp result.
  windowStub.devicePixelRatio = 2;
  const canvas = createCanvas({ width: 200, height: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, false);
  assert.strictEqual(canvas.style.width, '200px', 'CSS size unchanged');
  assert.strictEqual(canvas.style.height, '100px');
  assert.strictEqual(canvas.width, 400, 'backing store doubled');
  assert.strictEqual(canvas.height, 200);
  assert.deepStrictEqual(context.scales(), [[2, 2]]);
}
{
  // A FRACTIONAL RATIO is rounded, not truncated, and the CSS size keeps its unrounded value.
  windowStub.devicePixelRatio = 1.5;
  const canvas = createCanvas({ width: 101, height: 51 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, false);
  assert.strictEqual(canvas.width, Math.round(101 * 1.5), 'rounded: 152, not 151');
  assert.strictEqual(canvas.width, 152);
  assert.strictEqual(canvas.height, Math.round(51 * 1.5));
  assert.strictEqual(canvas.height, 77);
  assert.strictEqual(canvas.style.width, '101px');
}
{
  // `skipScale` leaves the context untransformed, for callers applying their own transform. Everything
  // else still happens -- it is only the `scale` call that is suppressed.
  windowStub.devicePixelRatio = 2;
  const canvas = createCanvas({ width: 200, height: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, true, false);
  assert.deepStrictEqual(context.scales(), [], 'no scale applied');
  assert.strictEqual(canvas.width, 400, 'but the backing store is still sized');
  assert.strictEqual(canvas.style.width, '200px');
}
{
  // FILL CONTAINER. The canvas is stretched to its parent, `display: block` is set, and the CSS size is
  // read back from the computed style. `display: block` matters because an inline canvas sits on the text
  // baseline, leaving stray pixels that make the container taller than the canvas.
  windowStub.devicePixelRatio = 1;
  windowStub.getComputedStyle = () => ({ width: '640px', height: '480px' });
  const canvas = createCanvas({ width: 200, height: 100, clientWidth: 200, clientHeight: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, true);
  assert.strictEqual(canvas.style.display, 'block', 'set to avoid the baseline gap');
  assert.strictEqual(canvas.style.width, '640px', 'CSS size taken from the computed style');
  assert.strictEqual(canvas.style.height, '480px');
  assert.strictEqual(canvas.width, 640);
  assert.strictEqual(canvas.height, 480);
}
{
  // THE CHROME SUBTRACTION. `clientWidth` minus the canvas's own `width` is the element's padding and
  // border, and it is subtracted from the styled size so the DRAWING AREA ends up right rather than the
  // box. Here the box is 20 wider and 10 taller than the backing store, so 640 - 20 = 620.
  windowStub.devicePixelRatio = 1;
  windowStub.getComputedStyle = () => ({ width: '640px', height: '480px' });
  const canvas = createCanvas({ width: 200, height: 100, clientWidth: 220, clientHeight: 110 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, true);
  assert.strictEqual(canvas.style.width, '620px', '640 less 20 of horizontal chrome');
  assert.strictEqual(canvas.style.height, '470px', '480 less 10 of vertical chrome');
  assert.strictEqual(canvas.width, 620);
  assert.strictEqual(canvas.height, 470);
  // The two axes are computed independently, which a fixture with equal padding could not show.
  assert.notStrictEqual(canvas.style.width, canvas.style.height);
}
{
  // Chrome subtraction combines with the pixel ratio: the CSS size is reduced, then multiplied.
  windowStub.devicePixelRatio = 2;
  windowStub.getComputedStyle = () => ({ width: '300px', height: '200px' });
  const canvas = createCanvas({ width: 100, height: 100, clientWidth: 110, clientHeight: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, true);
  assert.strictEqual(canvas.style.width, '290px', '300 less 10 chrome');
  assert.strictEqual(canvas.width, 580, 'then doubled');
  assert.strictEqual(canvas.style.height, '200px', 'no vertical chrome');
  assert.strictEqual(canvas.height, 400);
}
{
  // AN UNRESOLVABLE COMPUTED SIZE FALLS BACK to the canvas's own attributes, because the assignment is
  // guarded by `if (styledWidth)`. Each axis falls back independently.
  windowStub.devicePixelRatio = 1;
  windowStub.getComputedStyle = () => ({ width: 'auto', height: '480px' });
  const canvas = createCanvas({ width: 200, height: 100, clientWidth: 200, clientHeight: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, true);
  assert.strictEqual(canvas.style.width, '200px', 'width fell back to the attribute');
  assert.strictEqual(canvas.style.height, '480px', 'height still came from the style');
}
{
  // A COMPUTED SIZE OF ZERO ALSO FALLS BACK, because `firstNumberIn` returns 0 and the guard is a
  // truthiness test. So a hidden container (0x0) leaves the canvas at its attribute size rather than
  // collapsing it to nothing -- arguably the useful behaviour, and certainly the actual one.
  windowStub.devicePixelRatio = 1;
  windowStub.getComputedStyle = () => ({ width: '0px', height: '0px' });
  const canvas = createCanvas({ width: 200, height: 100, clientWidth: 200, clientHeight: 100 });
  const context = createContext();
  sizeCanvasToContainer(canvas, context, false, true);
  assert.strictEqual(canvas.style.width, '200px', 'a zero computed width is treated as absent');
  assert.strictEqual(canvas.style.height, '100px');
  assert.strictEqual(canvas.width, 200, 'so the canvas is not collapsed');
  windowStub.getComputedStyle = () => ({ width: '', height: '' });
}
{
  // THE FONT CACHE IS CLEARED at the end, because scaling the context invalidates every measurement taken
  // under the previous scale.
  //
  // `appliedFont` is module-private, so it is observed through the behaviour it drives: `applyFont` skips
  // writing `context.font` when nothing has changed since last time. So a repeated identical call is
  // normally a no-op, and becomes a real write again only if the cache was cleared in between. That
  // difference is the assertion.
  //
  // (An earlier version of this block guarded on a `getAppliedFont` export that does not exist, so it
  // silently never ran and a "font cache not cleared" mutant survived. A test that cannot fail is worse
  // than no test, because it reads as coverage.)
  windowStub.devicePixelRatio = 1;
  const fontContext = { font: null, textBaseline: null };

  applyFont(fontContext, 14, false, 'Arial');
  assert.ok(fontContext.font, 'the first call writes the font');

  // Prove the skip is real before relying on it.
  fontContext.font = null;
  applyFont(fontContext, 14, false, 'Arial');
  assert.strictEqual(fontContext.font, null, 'an identical repeat is skipped, as the cache intends');

  // Now size a canvas, which must clear the cache...
  sizeCanvasToContainer(createCanvas(), createContext(), false, false);

  // ...so the very same call writes again.
  applyFont(fontContext, 14, false, 'Arial');
  assert.ok(fontContext.font, 'after sizing, the cache was cleared so the font is re-applied');
  assert.match(fontContext.font, /14px/, 'and it is the font we asked for');
}

// --- rampAt ---------------------------------------------------------------------------------------
{
  // A plain 0..1 position within the range, clamped at both ends.
  assert.strictEqual(rampAt(0, 10, 5), 0.5);
  assert.strictEqual(rampAt(0, 10, 0), 0, 'at the start');
  assert.strictEqual(rampAt(0, 10, 10), 1, 'at the end');
  assert.strictEqual(rampAt(0, 10, -1), 0, 'clamped below');
  assert.strictEqual(rampAt(0, 10, 20), 1, 'clamped above');
  assert.strictEqual(rampAt(10, 20, 12.5), 0.25, 'a range not starting at zero');
}
{
  // A DEGENERATE RANGE RETURNS 0, NOT 1, whenever `value <= from`. The epsilon floors the SPAN, but the
  // numerator is `max(value - from, 0)`, so an equal-or-below value gives 0/epsilon = 0.
  //
  // This is the behaviour the module's comment used to describe wrongly. It only reaches 1 for a value
  // strictly above `from`, where the tiny span makes the ratio saturate immediately.
  assert.strictEqual(rampAt(5, 5, 5), 0, 'value equal to a degenerate range: 0');
  assert.strictEqual(rampAt(5, 5, 4), 0, 'value below: also 0');
  assert.strictEqual(rampAt(5, 5, 6), 1, 'value above: saturates to 1');
  // The epsilon does not make it a STEP -- it makes a very steep but finite ramp over a window 0.0001
  // wide. So a value just barely above `from` lands part-way up, not at 1. Worth stating precisely,
  // because "degenerate range saturates" is the natural summary and it is wrong in this window.
  // (Float subtraction of nearby values loses precision, so these compare approximately.)
  assert.ok(Math.abs(rampAt(5, 5, 5.00002) - 0.2) < 1e-6, '20% of the way across the epsilon window');
  assert.ok(Math.abs(rampAt(5, 5, 5.00005) - 0.5) < 1e-6, 'halfway');
  assert.ok(Math.abs(rampAt(5, 5, 5.0001) - 1) < 1e-9, 'and a full epsilon above is where it saturates');
  assert.strictEqual(rampAt(5, 5, 5.001), 1, 'comfortably above, it is exactly 1');
  // An INVERTED range behaves the same way, for the same reason -- the epsilon makes the span positive.
  assert.strictEqual(rampAt(10, 0, 5), 0, 'below the start of an inverted range');
  assert.strictEqual(rampAt(10, 0, 15), 1, 'above it');
  // No division by zero anywhere: every result is a finite number in 0..1.
  [[5, 5, 5], [10, 0, 5], [0, 0, 0]].forEach(([from, to, value]) => {
    const result = rampAt(from, to, value);
    assert.ok(Number.isFinite(result) && result >= 0 && result <= 1, `finite for ${from},${to},${value}`);
  });
}

// --- detailForScale: a piecewise linear curve ------------------------------------------------------
{
  // The three band ends, and the plateau above the top one.
  assert.ok(Math.abs(detailForScale(0.01) - 0.2) < 1e-9, 'the floor');
  assert.ok(Math.abs(detailForScale(0.08) - 0.4) < 1e-9, 'first breakpoint');
  assert.ok(Math.abs(detailForScale(0.15) - 0.75) < 1e-9, 'second breakpoint');
  assert.ok(Math.abs(detailForScale(0.2) - 1) < 1e-9, 'full detail');
  // Above 0.2 it SATURATES rather than continuing to climb.
  [0.2, 0.3, 1, 5, 1000].forEach(scale => {
    assert.ok(Math.abs(detailForScale(scale) - 1) < 1e-9, `saturated at scale ${scale}`);
  });
  // And far enough out it bottoms out at 0.2, including at and below zero -- the lowest band is the
  // fallback via `at === 0`, so nothing falls through to a missing return.
  [0.01, 0.005, 0, -1, -1000].forEach(scale => {
    assert.ok(Math.abs(detailForScale(scale) - 0.2) < 1e-9, `floored at scale ${scale}`);
  });
}
{
  // A midpoint in each band, so all three ramps are exercised rather than only their ends.
  assert.ok(Math.abs(detailForScale(0.045) - 0.3) < 1e-9, 'mid bottom band');
  assert.ok(Math.abs(detailForScale(0.115) - 0.575) < 1e-9, 'mid middle band');
  assert.ok(Math.abs(detailForScale(0.175) - 0.875) < 1e-9, 'mid top band');
}
{
  // CONTINUOUS AT THE BREAKPOINTS, which is the property that keeps detail from visibly jumping as the
  // user zooms. Each breakpoint belongs to the band BELOW it (the test is `scale > stop.from`), so the
  // value approached from beneath must equal the value at the boundary itself.
  [0.08, 0.15, 0.2].forEach(breakpoint => {
    const below = detailForScale(breakpoint - 1e-9);
    const at = detailForScale(breakpoint);
    const above = detailForScale(breakpoint + 1e-9);
    assert.ok(Math.abs(at - below) < 1e-6, `continuous from below at ${breakpoint} (${below} vs ${at})`);
    assert.ok(Math.abs(above - at) < 1e-6, `and from above at ${breakpoint} (${at} vs ${above})`);
  });
  //
  // EQUIVALENT MUTANT, and continuity is exactly why: changing `scale > stop.from` to `scale >= stop.from`
  // cannot be separated. At a boundary the two readings pick DIFFERENT bands -- `>=` takes the upper band
  // at `t = 0`, `>` takes the lower band at `t = 1` -- and because the curve is continuous, both bands
  // agree there by construction. Checked across 6001 scales from -0.2 to 0.4: zero differences, maximum
  // delta 0. So the boundary convention is unobservable, and the assertions above are what make it so.
}
{
  // A SECOND EQUIVALENT MUTANT, from the same structure: deleting the `|| at === 0` fallback clause.
  //
  // Without it, a scale at or below 0.01 matches no band, falls out of the loop, and hits the trailing
  // `return DETAIL_STOPS[0].low` -- which is 0.2, precisely what the fallback band computes for such a
  // scale (`t` is 0, so the ramp yields `low`). Also checked across 6001 scales: zero differences.
  //
  // The corollary is worth writing down, since it is a fact about the module rather than about the test:
  // in the UNMUTATED code that trailing return is **unreachable**, because `at === 0` on the final
  // iteration accepts everything. Flagged in the source rather than removed -- it states the intended
  // floor, and dropping it would leave the function without a terminal return.
  assert.ok(Math.abs(detailForScale(-1e9) - 0.2) < 1e-12, 'the floor holds however far out you go');
  assert.ok(Math.abs(detailForScale(0.01) - 0.2) < 1e-12, 'and at the fallback band boundary itself');
}
{
  // MONOTONIC NON-DECREASING ACROSS THE WHOLE RANGE, swept finely. A band with a swapped `low`/`high`, or
  // bands in the wrong order, would keep every endpoint correct and still fail here.
  let previous = -Infinity;
  for (let scale = -0.05; scale <= 0.3; scale += 0.0005) {
    const detail = detailForScale(scale);
    assert.ok(detail >= previous - 1e-12, `non-decreasing at scale ${scale.toFixed(4)}`);
    assert.ok(detail >= 0.2 - 1e-12 && detail <= 1 + 1e-12, `within 0.2..1 at scale ${scale.toFixed(4)}`);
    previous = detail;
  }
  assert.ok(Math.abs(previous - 1) < 1e-9, 'and it ends at full detail');
}
{
  // THE TOP TWO BANDS SHARE A SLOPE of 5 detail units per unit of scale -- 0.35 over 0.07 and 0.25 over
  // 0.05 -- while the bottom band is shallower at about 2.86, because at that distance extra detail buys
  // nothing visible. Measured from the curve rather than read off the table, so it is a statement about
  // behaviour.
  const slopeOver = (from, to) => (detailForScale(to) - detailForScale(from)) / (to - from);
  assert.ok(Math.abs(slopeOver(0.155, 0.195) - 5) < 1e-6, 'top band slope 5');
  assert.ok(Math.abs(slopeOver(0.085, 0.145) - 5) < 1e-6, 'middle band slope 5, identical');
  const bottom = slopeOver(0.015, 0.075);
  assert.ok(Math.abs(bottom - 0.2 / 0.07) < 1e-6, `bottom band shallower (${bottom})`);
  assert.ok(bottom < 3, 'and it is genuinely shallower, not equal');
}
{
  // THE HIGHEST MATCHING BAND WINS, which is what the reversed walk is for. A forward walk would let the
  // bottom band claim every scale above 0.01 and flatten the whole curve to its first ramp.
  //
  // The separating fixture is any scale above 0.15: the bottom band would report 0.4 (saturated), while
  // the correct answer climbs past 0.75.
  // A forward walk would report 0.4 at scale 0.18 -- the bottom band, saturated. The correct answer is 0.9,
  // so the gap between them is wide and unambiguous.
  assert.ok(Math.abs(detailForScale(0.18) - 0.9) < 1e-9, `scale 0.18 gives 0.9, not the bottom band's 0.4`);
  assert.ok(detailForScale(0.18) > 0.4 + 1e-6, 'well past the bottom band ceiling');
  assert.ok(detailForScale(0.1) > 0.4 + 1e-6, 'and so is a middle scale');
}

console.log('MODULE: all assertions passed');
