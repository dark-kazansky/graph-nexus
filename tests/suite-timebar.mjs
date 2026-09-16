/**
 * Persisted suite for the time bar region:
 *
 *   src/timebarOptions.js     option store, zoom-rate ladder, histogram hit points, layer set
 *   src/timebarDrawing.js     frame painting and histogram / smooth-area aggregation
 *   src/timebarModel.js       ranges, tick generation, item load / merge / remove, aggregates
 *   src/timebarController.js  the public range/zoom/playback facade over the model
 *   src/timebarPointer.js     pointer, key, gesture and wheel handlers
 *   src/timebarComponent.js   the component wiring (import-only; see LIMITATION)
 *   src/canvasSmoothArea.js   the canvas painter for the smooth-area primitive
 *
 * Ground rules this suite holds itself to:
 *
 *  - **No wall clock.** Every timestamp is an explicit `Date.UTC(...)`. The region contains two
 *    deliberately-dropped time bombs; nothing here reintroduces a dependency on "now".
 *  - **Zone independence.** The model is UTC throughout. The only zone-sensitive surface is the
 *    controller's `range()` getter, which hands out `Date`s whose *local* fields spell the UTC
 *    instant. That is asserted relationally (local getters vs `getUTC*` of the source instant),
 *    so the suite passes in any host zone.
 *  - **Drawing is asserted structurally.** The renderer and the 2D context are recording doubles;
 *    assertions are on the call *sequence* and the load-bearing arguments, never on pixels.
 *
 * Behaviours that look wrong until you see the caller, and are pinned here on purpose:
 *
 *  1. `setOptions` is silent. Unknown keys are dropped, invalid values are dropped, and nothing
 *     is reported. Nested defaults *merge* rather than replace.
 *  2. The `rates` ladder is ordered and the model's rate search walks it with `<`, so ascending
 *     `max` is load-bearing, not cosmetic.
 *  3. `buildHistogram` always runs one bar past the range end so each bar can read its
 *     successor's x. `count` is therefore one *less* than `bars.length`.
 *  4. `drawSmoothArea` strokes before it fills. Reversing that changes the rendering.
 *  5. Five tick formatters are erased from the artifact and are injected seams that *throw*.
 *     The default (unsupplied) rows must stay loud.
 *
 * Run: node tests/suite-timebar.mjs
 */
import assert from 'node:assert';

import {
  createTimebarOptions,
  histogramBarHitPoint,
  histogramLineHitPoint,
  createSmoothAreaEmitter,
  createTimebarLayers,
  normaliseTimebarLineId,
  TIMEBAR_BAR_LINE_ID,
  TIMEBAR_LAYER_DEFINITIONS,
  TIMEBAR_LINE_ID_PATTERN,
  TimebarLayer,
} from '../src/timebarOptions.js';
import {
  SELECTION_LINE_ID_SEPARATOR,
  SMOOTH_SAMPLES_PER_BAR,
  accumulateSmoothArea,
  buildGaussianKernel,
  buildHistogram,
  buildSmoothArea,
  collectGroupValues,
  createEmptyTotals,
  createTimeBarDrawing,
  drawHistogramBars,
  drawSelectionArea,
  drawSelectionAreas,
  drawSelectionLine,
  drawSelectionLines,
  drawSmoothAreaHistogram,
  rangeHasMarkedItem,
  recordSelectionValues,
  sampleSmoothTotals,
} from '../src/timebarDrawing.js';
import { createTimebarModel } from '../src/timebarModel.js';
import { createTimebarController } from '../src/timebarController.js';
import * as pointer from '../src/timebarPointer.js';
import { throwDestroyed } from '../src/timebarComponent.js';
import { drawSmoothArea } from '../src/canvasSmoothArea.js';
import { PathCommand } from '../src/constants.js';
import { scaleAlpha } from '../src/color.js';
import { CATEGORY_PALETTE, TIME_UNIT, darkenPalette } from '../src/dateFormat.js';

/* ------------------------------------------------------------------ harness */

/** A recording primitive-layer double. Every renderer method just logs its arguments. */
function createRecordingRenderer() {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  return {
    calls,
    names: () => calls.map(call => call[0]),
    rect: record('rect'),
    line: record('line'),
    text: record('text'),
    circle: record('circle'),
    image: record('image'),
    smoothArea: record('smoothArea'),
    setLayer: record('setLayer'),
  };
}

/**
 * A recording 2D context double. Property *writes* are recorded in sequence alongside the method
 * calls, because `drawSmoothArea`'s ordering of style writes against `stroke`/`fill` is exactly
 * what this suite is checking.
 */
function createRecordingContext() {
  const calls = [];
  const context = {};
  ['beginPath', 'moveTo', 'lineTo', 'closePath', 'stroke', 'fill'].forEach(name => {
    context[name] = (...args) => calls.push([name, ...args]);
  });
  ['strokeStyle', 'fillStyle', 'lineWidth'].forEach(name => {
    Object.defineProperty(context, name, {
      set(value) {
        calls.push([name, value]);
      },
    });
  });
  context.calls = calls;
  context.names = () => calls.map(call => call[0]);
  return context;
}

/** A recording pair of event buses, shaped like the real ones. */
function createRecordingBuses(legacyReturns = false) {
  const modern = [];
  const legacy = [];
  return {
    modern,
    legacy,
    events: {
      fire: (name, payload) => modern.push([name, payload]),
      privateFire: name => modern.push([name]),
    },
    legacyEvents: {
      trigger: (...args) => {
        legacy.push(args);
        return legacyReturns;
      },
    },
  };
}

const IMAGE_STORE = {
  get: () => ({ im: { width: 12, height: 12 } }),
  hasPendingImages: () => false,
  destroy: () => {},
  createImageLookup: () => ({}),
};

/** JAN 2020 fixtures. Every instant is explicit UTC — never derived from the clock. */
const JAN_01 = Date.UTC(2020, 0, 1);
const JAN_05 = Date.UTC(2020, 0, 5);
const JAN_06 = Date.UTC(2020, 0, 6);
const JAN_07 = Date.UTC(2020, 0, 7);
const JAN_09 = Date.UTC(2020, 0, 9);
const JAN_20 = Date.UTC(2020, 0, 20);
const JAN_31 = Date.UTC(2020, 0, 31);
const FEB_01 = Date.UTC(2020, 1, 1);

const ITEMS = [
  { id: 'a', dt: JAN_05 },
  { id: 'b', dt: [JAN_06, JAN_09], v: [2, 3] },
  { id: 'c', dt: { dt1: JAN_07, dt2: JAN_20 } },
];

/**
 * A model wired over a fresh option store, sized and ranged. `inMainBarOrHistogram` is an erased
 * seam in the artifact, so the harness supplies the obvious geometry test.
 */
function createHarness({ load = true, options } = {}) {
  const buses = createRecordingBuses();
  const settings = createTimebarOptions();
  if (options) settings.setOptions(options);
  const model = createTimebarModel(buses.events, buses.legacyEvents, settings, {
    buildHistogram,
    buildSmoothArea,
    inMainBarOrHistogram: (x, y) => x >= 0 && x <= 600 && y >= 0 && y < 34,
    applyOptionUpdates: () => 'applied',
  });
  model.setSize(600, 100);
  model.setInner(JAN_01, JAN_31);
  if (load) model.load({ items: ITEMS });
  return { ...buses, settings, model };
}

/* ============================================================ timebarOptions */

// --- defaults --------------------------------------------------------------------------------
{
  const settings = createTimebarOptions();
  const options = settings.getOptions();
  // The shipped surface. `maxRange` is the string 'auto', not an object — the validator has a
  // dedicated branch for it and callers test it by identity (`!== 'auto'`).
  assert.strictEqual(options.maxRange, 'auto');
  assert.strictEqual(options.minRange, 3e3);
  assert.deepStrictEqual(options.minScale, { units: 'sec', value: 1 });
  assert.strictEqual(options.sliders, 'fixed');
  assert.strictEqual(options.type, 'histogram');
  assert.strictEqual(options.fontSize, 12);
  assert.strictEqual(options.controlBarTheme, 'light');
  assert.strictEqual(options.playSpeed, 60);
  assert.deepStrictEqual(options.heightChange, { animate: true, time: 200 });
  // `getOptions` strips underscore-prefixed keys, so `_area` / `_showShadowCanvas` are private.
  assert.ok(!('_area' in options), '_area is private');
  assert.ok(!('_showShadowCanvas' in options), '_showShadowCanvas is private');
  // ...but they are present on the live bag, which is what the renderer reads.
  assert.deepStrictEqual(settings.options._area, { stdDev: 7 });
}
{
  const settings = createTimebarOptions();
  // The renderer reads these directly off the store; they are not options and cannot be set.
  assert.deepStrictEqual(settings.baseRangeLimits, { max: 315576e7, min: 3e3 });
  assert.deepStrictEqual(settings.bars.major, { height: 19, textbase: 3, tickHeight: 10 });
  assert.deepStrictEqual(settings.bars.minor, { height: 17, textbase: 0, tickHeight: 8 });
  assert.strictEqual(settings.bars.defaultFontSize, 12, 'fontSizeFactor divides by this');
  assert.deepStrictEqual(settings.grip, { lines: 2, space: 4, length: 14, margin: 2 });
  assert.strictEqual(settings.controlbar.height, 30);
  assert.deepStrictEqual(settings.histogram, { dy: 2, topdy: 16, bardx: 1, minwidth: 11 });
  assert.deepStrictEqual(settings.selection, { maxNumber: 3, reducingFactor: 0.75, dotsize: 3.5 });
  // Fixed keeps half the view either side, free only a fifth — the two slider modes.
  assert.strictEqual(settings.fixedSideFactor, 0.5);
  assert.strictEqual(settings.freeSideFactor, 0.2);
}
{
  const settings = createTimebarOptions();
  // `getOptions` deep-clones: mutating the returned bag must not reach the store.
  const snapshot = settings.getOptions();
  snapshot.histogram.colour = '#000000';
  snapshot.sliders = 'free';
  assert.strictEqual(settings.options.histogram.colour, '#d0d0d0');
  assert.strictEqual(settings.options.sliders, 'fixed');
}

// --- setOptions: silent, per-key, merging ----------------------------------------------------
{
  const settings = createTimebarOptions();
  // Unknown keys are dropped without complaint, and without being added to the bag.
  settings.setOptions({ notAnOption: 1, backColour: '#123456' });
  assert.ok(!('notAnOption' in settings.options));
  assert.strictEqual(settings.options.backColour, '#123456');
  // An unparseable colour is discarded and the previous value survives.
  settings.setOptions({ backColour: 'definitely not a colour' });
  assert.strictEqual(settings.options.backColour, '#123456');
  // Non-strings are rejected too, by the same rule.
  settings.setOptions({ sliderColour: 42 });
  assert.strictEqual(settings.options.sliderColour, 'rgba(255, 255, 255, 0.6)');
}
{
  const settings = createTimebarOptions();
  // Nested objects MERGE. Setting one histogram colour must not blank the other three.
  settings.setOptions({ histogram: { colour: '#101010' } });
  assert.deepStrictEqual(settings.options.histogram, {
    colour: '#101010',
    highlightColour: '#a9a9a9',
    markColour: '#ea7378',
    markHiColour: '#e03038',
  });
  // A bad colour inside the nested object rejects the whole merged value, siblings included.
  settings.setOptions({ histogram: { colour: 'nope', markColour: '#ffffff' } });
  assert.strictEqual(settings.options.histogram.colour, '#101010');
  assert.strictEqual(settings.options.histogram.markColour, '#ea7378');
}
{
  const settings = createTimebarOptions();
  // maxRange takes 'auto' or a {value, units} pair whose units are in the accepted list.
  settings.setOptions({ maxRange: { value: 2, units: 'day' } });
  assert.deepStrictEqual(settings.options.maxRange, { value: 2, units: 'day' });
  settings.setOptions({ maxRange: { value: 2, units: 'milli' } });
  assert.deepStrictEqual(settings.options.maxRange, { value: 2, units: 'day' }, 'milli is not accepted');
  settings.setOptions({ maxRange: { value: 0, units: 'day' } });
  assert.deepStrictEqual(settings.options.maxRange, { value: 2, units: 'day' }, '0 is falsy, rejected');
  settings.setOptions({ maxRange: 'anything-else' });
  assert.deepStrictEqual(settings.options.maxRange, { value: 2, units: 'day' });
  settings.setOptions({ maxRange: 'auto' });
  assert.strictEqual(settings.options.maxRange, 'auto');
}
{
  const settings = createTimebarOptions();
  // minScale merges against the current value first, so a units-only update keeps the value.
  settings.setOptions({ minScale: { units: 'hour' } });
  assert.deepStrictEqual(settings.options.minScale, { units: 'hour', value: 1 });
  settings.setOptions({ controlBarTheme: 'dark' });
  assert.strictEqual(settings.options.controlBarTheme, 'dark');
  settings.setOptions({ controlBarTheme: 'neon' });
  assert.strictEqual(settings.options.controlBarTheme, 'dark', 'only light|dark');
}
{
  const settings = createTimebarOptions();
  // The two font keys take their own path: they FALL BACK instead of being rejected.
  settings.setOptions({ fontFamily: 'Comic Sans MS, cursive' });
  assert.strictEqual(settings.options.fontFamily, 'Comic Sans MS');
  settings.setOptions({ fontFamily: 99 });
  assert.strictEqual(settings.options.fontFamily, 'sans-serif', 'non-string resets to the fallback');
  // fontSize is coerced with unary `+`, so a numeric string is accepted.
  settings.setOptions({ fontSize: '20' });
  assert.strictEqual(settings.options.fontSize, 20);
  settings.setOptions({ fontSize: 0 });
  assert.strictEqual(settings.options.fontSize, 20, 'must be > 0');
  settings.setOptions({ fontSize: -4 });
  assert.strictEqual(settings.options.fontSize, 20);
  settings.setOptions({ fontSize: 'large' });
  assert.strictEqual(settings.options.fontSize, 20, 'NaN is not finite');
}
{
  const settings = createTimebarOptions();
  // Non-objects, arrays, Dates and null are all no-ops rather than errors.
  const before = settings.getOptions();
  [null, undefined, 7, 'sliders', [1, 2], new Date(JAN_01)].forEach(value => {
    settings.setOptions(value);
  });
  assert.deepStrictEqual(settings.getOptions(), before);
}
{
  const settings = createTimebarOptions();
  // `groups` writes through to the two COMPUTED palettes, which is what the bar renderer reads.
  assert.deepStrictEqual(settings.computedGroupColours, CATEGORY_PALETTE);
  assert.deepStrictEqual(settings.computedGroupHiColours, darkenPalette(CATEGORY_PALETTE));
  settings.setOptions({ groups: { groupBy: 'kind', categories: ['x', 2], colours: ['#ff0000'] } });
  assert.strictEqual(settings.options.groups.groupBy, 'kind');
  assert.deepStrictEqual(settings.options.groups.categories, ['x', 2], 'strings and numbers');
  assert.deepStrictEqual(settings.computedGroupColours, ['#ff0000']);
  // hiColours are not supplied, so they track a darkened copy of the computed palette.
  assert.deepStrictEqual(settings.computedGroupHiColours, darkenPalette(['#ff0000']));
  // One bad colour rejects the whole palette.
  settings.setOptions({ groups: { colours: ['#00ff00', 'not-a-colour'] } });
  assert.deepStrictEqual(settings.computedGroupColours, ['#ff0000']);
  // null restores the built-in palette.
  settings.setOptions({ groups: { colours: null } });
  assert.deepStrictEqual(settings.computedGroupColours, CATEGORY_PALETTE);
  // A bad categories entry is rejected wholesale.
  settings.setOptions({ groups: { categories: ['ok', { bad: true }] } });
  assert.deepStrictEqual(settings.options.groups.categories, ['x', 2]);
}
{
  const settings = createTimebarOptions();
  // An EXPLICIT hiColours palette overrides the darkened fallback verbatim, and is validated by
  // the same all-or-nothing rule as `colours`: one unparseable entry rejects the whole array and
  // leaves the previous palette standing. Without this the `!some(...)` negation in the hiColours
  // branch is unobserved — the fallback path alone cannot distinguish "all valid" from "none".
  settings.setOptions({ groups: { hiColours: ['#010203', '#040506'] } });
  assert.deepStrictEqual(settings.options.groups.hiColours, ['#010203', '#040506']);
  assert.deepStrictEqual(settings.computedGroupHiColours, ['#010203', '#040506'], 'supplied wins over darkened');
  settings.setOptions({ groups: { hiColours: ['#070809', 'not-a-colour'] } });
  assert.deepStrictEqual(settings.options.groups.hiColours, ['#010203', '#040506'], 'one bad entry rejects all');
  // An empty array is not a palette: it fails the `.length` guard and is neither stored nor a reset.
  settings.setOptions({ groups: { hiColours: [] } });
  assert.deepStrictEqual(settings.options.groups.hiColours, ['#010203', '#040506']);
  // null is the reset, and drops back to the darkened copy of the computed palette.
  settings.setOptions({ groups: { hiColours: null } });
  assert.strictEqual(settings.options.groups.hiColours, null);
  assert.deepStrictEqual(settings.computedGroupHiColours, darkenPalette(CATEGORY_PALETTE));
}

// --- the zoom-rate ladder --------------------------------------------------------------------
{
  const settings = createTimebarOptions();
  const rates = settings.rates;
  assert.strictEqual(rates.length, 32);
  // LOAD-BEARING: the model's `rateIndexForTimeRate` scans for the first row whose `max` exceeds
  // the scale and stops. A non-ascending `max` would make rows unreachable.
  for (let index = 1; index < rates.length; index++) {
    assert.ok(rates[index].max > rates[index - 1].max, `rates[${index}].max ascends`);
  }
  assert.strictEqual(rates[0].max, 6);
  assert.strictEqual(rates[rates.length - 1].max, Infinity, 'the ladder must terminate');
}
{
  const rates = createTimebarOptions().rates;
  // The major tick is never finer than the minor one: same unit with a larger-or-equal step, or a
  // coarser unit. `rateIndexForUnit` relies on the minor units being non-decreasing too.
  rates.forEach((rate, index) => {
    assert.ok(rate.major.units >= rate.minor.units, `row ${index} major unit is not finer`);
    if (rate.major.units === rate.minor.units) {
      assert.ok(rate.major.by >= rate.minor.by, `row ${index} major step is not finer`);
    }
    assert.ok(rate.major.by > 0 && rate.minor.by > 0, `row ${index} steps are positive`);
    if (index > 0) {
      assert.ok(rates[index].minor.units >= rates[index - 1].minor.units,
        `row ${index} minor unit does not go backwards`);
    }
  });
  // The ladder spans the whole unit range it is allowed to: seconds at the bottom, years at the top.
  assert.strictEqual(rates[0].minor.units, TIME_UNIT.sec);
  assert.strictEqual(rates[rates.length - 1].major.units, TIME_UNIT.year);
}
{
  // The five erased tick formatters are seams that THROW; a silent fallback would render wrong
  // labels. Row 0's major formatter is `majorTickFormatter`.
  const unsupplied = createTimebarOptions();
  assert.throws(() => unsupplied.rates[0].major.f(JAN_01), /majorTickFormatter/);
  assert.throws(() => unsupplied.rates[0].minor.f(JAN_01), /minorSecondsTickFormatter/);
  assert.throws(() => unsupplied.rates[6].minor.f(JAN_01), /minorTimeTickFormatter/);
  assert.throws(() => unsupplied.rates[22].major.f(JAN_01), /decadeTickFormatter/);
  assert.throws(() => unsupplied.rates[25].major.f(JAN_01), /halfCenturyTickFormatter/);
  // Injected formatters are used verbatim, and the same function fills every row of its slot.
  const injected = createTimebarOptions({ majorTickFormatter: t => `M${t}` });
  assert.strictEqual(injected.rates[0].major.f(7), 'M7');
  assert.strictEqual(injected.rates[13].major.f(7), 'M7');
}
{
  const settings = createTimebarOptions();
  // `displayTime` dispatches on the shape of the second argument: a pattern goes to the UTC
  // formatter, a function is called directly. This is how `rates` rows can hold either.
  assert.strictEqual(settings.displayTime(JAN_05, 'yyyy-MM-dd'), '2020-01-05');
  assert.strictEqual(settings.displayTime(JAN_05, timestamp => `#${timestamp}`), `#${JAN_05}`);
  // The week/month/quarter rows carry pattern strings; check one of each still formats in UTC.
  assert.strictEqual(settings.displayTime(JAN_05, settings.rates[15].major.f), 'January 2020');
  assert.strictEqual(settings.displayTime(JAN_05, settings.rates[16].major.f), 'Q1  2020');
  // formatYearSpan is inclusive of both ends: a 10-year span reads 2020 - 2029.
  assert.strictEqual(settings.formatYearSpan(JAN_01, 10), '2020 - 2029');
  assert.strictEqual(settings.formatYearSpan(JAN_01, 1), '2020 - 2020', 'a one-year span repeats');
  // The century rows (the two `year by 100` rungs) carry `formatCenturyLabel`, which is a decade
  // label with an `s` appended — "1900s", not "1900". Nothing else in the ladder formats a century,
  // so if this is not read the whole function is unobserved.
  const century = settings.rates[27].major.f;
  assert.strictEqual(century, settings.rates[28].major.f, 'both century rungs share one formatter');
  assert.strictEqual(century(Date.UTC(1900, 0, 1)), '1900s');
  assert.strictEqual(century(Date.UTC(2000, 5, 30)), '2000s', 'the year is truncated, not rounded');
}
{
  const settings = createTimebarOptions();
  // The week-span major label, whose branches depend on the locale order and on whether the week
  // crosses a month or a year boundary. All three branches, mdy then dmy.
  const weekSpan = settings.rates[14].major.f;
  assert.strictEqual(weekSpan(Date.UTC(2020, 0, 6)), 'Jan 6 - 12, 2020', 'same month');
  assert.strictEqual(weekSpan(Date.UTC(2020, 0, 27)), 'Jan 27 - Feb 2, 2020', 'crosses a month');
  assert.strictEqual(weekSpan(Date.UTC(2019, 11, 30)), 'Dec 30, 2019 - Jan 5, 2020', 'crosses a year');
  settings.setOptions({ locale: { order: 'dmy' } });
  assert.strictEqual(weekSpan(Date.UTC(2020, 0, 6)), '6 - 12 Jan 2020', 'day-first same month');
  // The minor week label under a month major is just the day numbers.
  assert.strictEqual(settings.rates[15].minor.f(Date.UTC(2020, 0, 6)), '6 - 12');
}

// --- histogram hit points --------------------------------------------------------------------
{
  const layout = { x1: 0, x2: 100, histogram: { ybase: 50, maxbarh: 40, maxselh: 30 } };
  const histogram = {
    count: 2,
    bars: [
      { x: 0, mark: false, groupValues: [2, 2], value: 4 },
      { x: 40, mark: true, groupValues: [1], value: 1 },
      { x: 80, mark: false, groupValues: [0], value: 0 },
    ],
    maxvalue: 4,
    maxselvalue: 3,
    hasSel: [true],
    selvalues: [[1, 2, 3]],
  };
  // x=20 lands in bar 0 ([0,40)); the reported point is the bar CENTRE-top, not the probe x.
  const hit = histogramBarHitPoint(histogram, layout, TIMEBAR_BAR_LINE_ID, 0, 20, 30);
  assert.strictEqual(hit.x, 20, 'centre of [0,40)');
  assert.strictEqual(hit.y, 10, 'ybase 50 - floor(40 * 4/4)');
  assert.strictEqual(hit.v, 4);
  // yOffset 30 is 20px above the baseline; group 0 covers the bottom half of a 40px bar, so the
  // accumulated height reaches the target inside group 0.
  assert.strictEqual(hit.groupIndex, 0);
  assert.deepStrictEqual(hit.groupValues, [2, 2]);
  // A probe higher up the same bar resolves to the upper band.
  assert.strictEqual(histogramBarHitPoint(histogram, layout, TIMEBAR_BAR_LINE_ID, 0, 20, 10).groupIndex, 1);
  // A marked bar has no group bands at all — the group fields stay undefined.
  const marked = histogramBarHitPoint(histogram, layout, TIMEBAR_BAR_LINE_ID, 0, 60, 45);
  assert.strictEqual(marked.groupIndex, undefined);
  assert.strictEqual(marked.groupValues, undefined);
  // LOAD-BEARING BOUNDARY: the scan advances while the SUCCESSOR's x is strictly less than the
  // probe, so a probe landing exactly on a bar edge stays in the LOWER bar. `<=` would hand back
  // bar 1 — the marked bar — for x=40, and every edge pixel would report the wrong bucket.
  const onEdge = histogramBarHitPoint(histogram, layout, TIMEBAR_BAR_LINE_ID, 0, 40, 45);
  assert.strictEqual(onEdge.v, 4, 'x on a bar edge belongs to the bar that ends there');
  assert.strictEqual(onEdge.x, 20, 'still bar 0 centre');
}
{
  const layout = { x1: 0, x2: 100, histogram: { ybase: 50, maxbarh: 40, maxselh: 30 } };
  // A bar whose height does not divide evenly: 40 * 2/3 is 26.666. The height is FLOORED, so the
  // bar top sits a pixel below where rounding up would put it. Every fixture above divides
  // exactly, which leaves `Math.floor` indistinguishable from `Math.ceil`.
  const fractional = {
    count: 2,
    bars: [
      { x: 0, mark: false, groupValues: [2], value: 2 },
      { x: 40, mark: false, groupValues: [1], value: 1 },
      { x: 80, mark: false, groupValues: [0], value: 0 },
    ],
    maxvalue: 3,
  };
  const hit = histogramBarHitPoint(fractional, layout, TIMEBAR_BAR_LINE_ID, 0, 20, 45);
  assert.strictEqual(hit.y, 50 - Math.floor((40 * 2) / 3));
  assert.strictEqual(hit.y, 24, 'floored to 26px, not 27');
}
{
  const layout = { x1: 0, x2: 100, histogram: { ybase: 50, maxbarh: 40, maxselh: 30 } };
  const histogram = {
    count: 2,
    bars: [{ x: 0, value: 4 }, { x: 40, value: 1 }, { x: 80, value: 0 }],
    maxvalue: 4,
    maxselvalue: 3,
    selvalues: [[1, 2, 3]],
  };
  // A selection line reads `selvalues` / `maxselvalue` / `maxselh`, and sits 5px higher than the
  // value alone would put it so the dot clears the bar top.
  const hit = histogramBarHitPoint(histogram, layout, '_tbLine0', 0, 20, 0);
  assert.strictEqual(hit.v, 1);
  assert.strictEqual(hit.y, 50 - Math.floor((30 * 1) / 3) - 5);
  assert.strictEqual(hit.groupIndex, undefined, 'selection bars have no stacking');
}
{
  const layout = { x1: 0, x2: 100, histogram: { ybase: 50, maxbarh: 40 } };
  const histogram = { count: 2, bars: [{ x: 0, value: 4 }, { x: 40, value: 1 }, { x: 80, value: 0 }], maxvalue: 4 };
  // The line form reports the probe x unchanged (no bar centring) and always group 0.
  const hit = histogramLineHitPoint(histogram, layout, '_tbBar', 20, 0);
  assert.deepStrictEqual(hit, { x: 20, y: 10, v: 4, groupIndex: 0, groupValues: [4] });
  // Note the call shape differs from `histogramBarHitPoint`: x is the FOURTH argument here.
  assert.strictEqual(histogramLineHitPoint(histogram, layout, '_tbBar', 50, 0).v, 1);
  // Same strict-less-than edge rule as the bar form: a probe exactly on bar 1's x still reads
  // bar 0's value. The two scans must agree, or the line and bar hit tests disagree on edges.
  assert.strictEqual(histogramLineHitPoint(histogram, layout, '_tbBar', 40, 0).v, 4, 'edge stays low');
  // And its own height is floored, checked on a value that does not divide: 40 * 1/3 is 13.333.
  const fractional = { count: 1, bars: [{ x: 0, value: 1 }, { x: 40, value: 0 }], maxvalue: 3 };
  assert.strictEqual(histogramLineHitPoint(fractional, layout, '_tbBar', 10, 0).y, 50 - 13);
}

// --- layers and line ids ---------------------------------------------------------------------
{
  // TIMEBAR is the content layer and always redraws — the whole bar repaints when the range moves.
  assert.deepStrictEqual(TIMEBAR_LAYER_DEFINITIONS, {
    TIMEBAR: { alwaysUpdate: true, isContentLayer: true },
  });
  // OVERLAYS is deliberately absent from the definitions and takes the defaults.
  assert.ok(!('OVERLAYS' in TIMEBAR_LAYER_DEFINITIONS));
  assert.deepStrictEqual({ ...TimebarLayer }, { TIMEBAR: 'TIMEBAR', OVERLAYS: 'OVERLAYS' });
  assert.ok(Object.isFrozen(TimebarLayer));
}
{
  const layers = createTimebarLayers();
  // `smoothArea` is captured during construction, so it is already live for the first caller.
  assert.strictEqual(typeof layers.smoothArea, 'function');
  assert.strictEqual(typeof layers.hasPath, 'function');
  // `removeAllItems` is the layer REBUILD, not a targeted clear.
  assert.strictEqual(typeof layers.removeAllItems, 'function');
  assert.doesNotThrow(() => layers.removeAllItems());
}
{
  const layers = createTimebarLayers();
  /** The layer paths in render order, read off the primitive list itself. */
  function layerOrder(set) {
    const paths = [];
    set.forEach(() => {}, data => { paths.push(data.path); }, false, true);
    return paths;
  }
  function primitiveCount(set) {
    let count = 0;
    set.forEach(() => { count++; }, () => {}, false, false);
    return count;
  }
  // LOAD-BEARING ORDER: the layers are appended in creation order and painted in list order, so
  // TIMEBAR must be created first and OVERLAYS second. The watermark is drawn into OVERLAYS and
  // has to land on top of the bar; creating them the other way round buries it.
  assert.deepStrictEqual(layerOrder(layers), ['TIMEBAR', 'OVERLAYS']);
  assert.deepStrictEqual(layerOrder(layers), [...Object.keys(TimebarLayer)], 'enum order is render order');
  // The rebuild calls `setup()` FIRST, which discards the old list and tree. Without it the two
  // createLayer calls would append a second copy of each layer every time the bar is emptied.
  layers.removeAllItems();
  layers.removeAllItems();
  assert.deepStrictEqual(layerOrder(layers), ['TIMEBAR', 'OVERLAYS'], 'rebuild replaces, never appends');
}
{
  const layers = createTimebarLayers();
  function primitiveCount(set) {
    let count = 0;
    set.forEach(() => { count++; }, () => {}, false, false);
    return count;
  }
  layers.useItem('_tbBar', false);
  layers.setLayer(TimebarLayer.TIMEBAR);
  layers.rect(0, 0, 10, 10, undefined, -1, '#ffffff', true, '_tbBar', -1);
  assert.strictEqual(primitiveCount(layers), 1);
  // `setShadowColourMap` REBUILDS afterwards: an installed shadow colour invalidates every
  // recycled primitive, so the whole list has to be thrown away rather than repainted over.
  layers.setShadowColourMap({ _tbBar: '#000000' });
  assert.strictEqual(primitiveCount(layers), 0, 'installing a shadow map empties the list');
}
{
  const emitted = [];
  const allocated = [];
  const emitSmoothArea = createSmoothAreaEmitter(
    primitive => emitted.push(primitive),
    (itemId, type) => {
      const primitive = { itemId, type };
      allocated.push(primitive);
      return primitive;
    },
  );
  const segments = [{ type: PathCommand.MoveTo, value: [0, 0] }];
  emitSmoothArea(segments, '#ff0000', '#0000ff', 2, true, '_tbBar');
  assert.strictEqual(emitted.length, 1);
  const primitive = emitted[0];
  assert.strictEqual(primitive, allocated[0], 'the allocator owns the primitive; it is recycled');
  assert.strictEqual(primitive.itemId, '_tbBar');
  assert.strictEqual(primitive.lineWidth, 2);
  assert.strictEqual(primitive.lineColour, '#ff0000');
  assert.strictEqual(primitive.fillColour, '#0000ff');
  assert.deepStrictEqual(primitive.custom, { closed: true, segments });
  assert.ok(Array.isArray(primitive.webglLineColour), 'channels are cached alongside the colour');
  // Re-emitting with the same colours must not recompute the cached channel arrays: the guard is
  // what keeps a steady chart from re-parsing colours every frame.
  const cachedLine = primitive.webglLineColour;
  emitSmoothArea(segments, '#ff0000', '#0000ff', 3, false, '_tbBar');
  assert.strictEqual(emitted[1].webglLineColour, cachedLine, 'unchanged colour keeps its channels');
  assert.strictEqual(emitted[1].lineWidth, 3, 'lineWidth is unconditional');
}
{
  // Every per-selection line id collapses to one key; everything else is untouched.
  assert.strictEqual(normaliseTimebarLineId('_tbLine0'), '_tbLine');
  assert.strictEqual(normaliseTimebarLineId('_tbLineA'), '_tbLine');
  assert.strictEqual(normaliseTimebarLineId('_tbBar'), '_tbBar');
  assert.strictEqual(normaliseTimebarLineId('_tbleft'), '_tbleft');
  // The pattern is ANCHORED. An id that merely contains `_tbLine` is not a selection line, so it
  // passes through untouched — unanchoring it would collapse unrelated ids onto the shared key.
  assert.strictEqual(normaliseTimebarLineId('x_tbLine0'), 'x_tbLine0');
  assert.ok(!TIMEBAR_LINE_ID_PATTERN.test('x_tbLine0'));
  // `_tbLine` with nothing after it does NOT match: the pattern requires a trailing character.
  assert.strictEqual(normaliseTimebarLineId('_tbLine'), '_tbLine');
  assert.ok(!TIMEBAR_LINE_ID_PATTERN.test('_tbLine'));
  // Falsy ids pass straight through rather than throwing.
  assert.strictEqual(normaliseTimebarLineId(null), null);
  assert.strictEqual(normaliseTimebarLineId(''), '');
  assert.strictEqual(TIMEBAR_BAR_LINE_ID, '_tbBar');
}

/* ============================================================ timebarDrawing */

const DRAW_LAYOUT = { x1: 0, x2: 100, histogram: { ybase: 50, maxbarh: 40, maxselh: 30 } };

function drawFixture() {
  return {
    count: 2,
    bars: [
      { x: 0, mark: false, groupValues: [2, 2], value: 4 },
      { x: 40, mark: true, groupValues: [1], value: 1 },
      { x: 80, mark: false, groupValues: [0], value: 0 },
    ],
    maxvalue: 4,
    maxselvalue: 3,
    hasSel: [true, false, false],
    selvalues: [[1, 2, 3], [], []],
  };
}

// --- module constants ------------------------------------------------------------------------
{
  // The separator is a literal from the artifact and is parsed back out of hit-test ids, so its
  // identity matters, not just its presence.
  assert.strictEqual(SELECTION_LINE_ID_SEPARATOR, '\u2704');
  assert.strictEqual(`_tbLine0${SELECTION_LINE_ID_SEPARATOR}17`.split(SELECTION_LINE_ID_SEPARATOR)[1], '17');
  // The sub-sample rate is shared between the sampler and the kernel builder; they must agree.
  assert.strictEqual(SMOOTH_SAMPLES_PER_BAR, 8);
  assert.deepStrictEqual(createEmptyTotals(), { startTotals: [0], endTotals: [0] });
  // A fresh record each call — the buckets are mutated in place per group.
  assert.notStrictEqual(createEmptyTotals(), createEmptyTotals());
}

// --- drawHistogramBars -----------------------------------------------------------------------
{
  const settings = createTimebarOptions();
  const renderer = createRecordingRenderer();
  drawHistogramBars(renderer, drawFixture(), settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  // Three rects: two stacked segments for bar 0, one solid rect for the marked bar 1. Bar 2 has
  // value 0 and is skipped entirely — that is the `total > 0` guard, not a rounding accident.
  assert.deepStrictEqual(renderer.names(), ['rect', 'rect', 'rect']);
  const [first, second, third] = renderer.calls;
  // `bardx` is 1, so each bar is inset a pixel either side of its own x and its successor's.
  assert.deepStrictEqual(first.slice(1, 5), [1, 30, 39, 50], 'group 0 fills the bottom half');
  assert.deepStrictEqual(second.slice(1, 5), [1, 10, 39, 30], 'group 1 stacks on top of it');
  // The LAST group in the stack takes the plain histogram colour; earlier groups take the palette.
  assert.strictEqual(first[7], settings.computedGroupColours[0]);
  assert.strictEqual(second[7], settings.options.histogram.colour);
  // The marked bar is one rect in the mark colour, spanning the full bar height.
  assert.deepStrictEqual(third.slice(1, 5), [41, 40, 79, 50]);
  assert.strictEqual(third[7], settings.options.histogram.markColour);
  // Every rect is filled and tagged with the aggregate line id, which is what the hit test reads.
  renderer.calls.forEach(call => {
    assert.strictEqual(call[8], true, 'filled');
    assert.strictEqual(call[9], TIMEBAR_BAR_LINE_ID);
  });
}
{
  const settings = createTimebarOptions();
  const renderer = createRecordingRenderer();
  // A pointer inside bar 0's box swaps in the highlight palette for that bar only.
  drawHistogramBars(renderer, drawFixture(), settings, DRAW_LAYOUT, { x: 20, y: 40 }, value => value);
  assert.strictEqual(renderer.calls[0][7], settings.computedGroupHiColours[0]);
  assert.strictEqual(renderer.calls[1][7], settings.options.histogram.highlightColour);
  assert.strictEqual(renderer.calls[2][7], settings.options.histogram.markColour, 'other bars unhighlighted');
  // Hovering the marked bar picks its own highlight colour.
  const marked = createRecordingRenderer();
  drawHistogramBars(marked, drawFixture(), settings, DRAW_LAYOUT, { x: 50, y: 45 }, value => value);
  assert.strictEqual(marked.calls[2][7], settings.options.histogram.markHiColour);
}
{
  const settings = createTimebarOptions();
  // The height easing is applied to the MAX, not to each bar: doubling the eased max halves every
  // bar. A zero eased max falls back to 1 rather than dividing by zero.
  const eased = createRecordingRenderer();
  drawHistogramBars(eased, drawFixture(), settings, DRAW_LAYOUT, { x: -1, y: -1 }, () => 8);
  assert.deepStrictEqual(eased.calls[0].slice(1, 5), [1, 40, 39, 50], 'half the height of max 4');
  const zeroed = createRecordingRenderer();
  const flat = { ...drawFixture(), maxvalue: 0 };
  assert.doesNotThrow(() => drawHistogramBars(zeroed, flat, settings, DRAW_LAYOUT, { x: -1, y: -1 }, () => 0));
  assert.strictEqual(zeroed.calls.length, 3, 'a zero max still paints, clamped to maxbarh');
  // The `|| 1` fallback is load-bearing, and only on FRACTIONAL totals. With an integer total the
  // divide-by-zero would produce Infinity, which the `Math.min(maxbarh, ...)` clamp absorbs — so
  // the two forms agree. A total below 1 (item weights need not be whole) does not: dividing by
  // the fallback 1 gives a SHORT bar, dividing by zero gives a full-height one.
  const fractional = createRecordingRenderer();
  const weighted = {
    count: 1,
    bars: [{ x: 0, mark: true, groupValues: [0.5], value: 0.5 }, { x: 40, mark: false, groupValues: [0], value: 0 }],
    maxvalue: 0,
  };
  drawHistogramBars(fractional, weighted, settings, DRAW_LAYOUT, { x: -1, y: -1 }, () => 0);
  assert.strictEqual(fractional.calls.length, 1);
  assert.strictEqual(fractional.calls[0][2], 50 - Math.floor((40 * 0.5) / 1), 'eased max 0 falls back to 1');
  assert.strictEqual(fractional.calls[0][2], 30);
}
{
  const settings = createTimebarOptions();
  // The `total > 0` guard is what skips an EMPTY bucket outright. A zero-value bar is invisible
  // even when it is marked — the mark colour does not paint a bucket that has nothing in it.
  const empty = {
    count: 2,
    bars: [
      { x: 0, mark: true, groupValues: [0], value: 0 },
      { x: 40, mark: false, groupValues: [0], value: 0 },
      { x: 80, mark: false, groupValues: [0], value: 0 },
    ],
    maxvalue: 4,
  };
  const renderer = createRecordingRenderer();
  drawHistogramBars(renderer, empty, settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  assert.deepStrictEqual(renderer.calls, [], 'an empty marked bucket paints nothing');
  // Within a non-empty bar, a group holding zero is likewise skipped rather than emitted as a
  // zero-height rect: the segment count is the number of NON-EMPTY groups.
  const sparse = {
    count: 1,
    bars: [{ x: 0, mark: false, groupValues: [2, 0, 2], value: 4 }, { x: 40, mark: false, groupValues: [0], value: 0 }],
    maxvalue: 4,
  };
  const sparseRenderer = createRecordingRenderer();
  drawHistogramBars(sparseRenderer, sparse, settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  assert.strictEqual(sparseRenderer.calls.length, 2, 'the empty middle group is not painted');
  // The palette index is the GROUP position, not the painted position, so the skipped group still
  // consumes its colour and the third group is still the "last" one taking the histogram colour.
  assert.strictEqual(sparseRenderer.calls[0][7], settings.computedGroupColours[0]);
  assert.strictEqual(sparseRenderer.calls[1][7], settings.options.histogram.colour);
}
{
  // The group palette WRAPS with `%`. With a one-colour palette a three-group bar reuses colour 0
  // for both non-final groups instead of running off the end of the array.
  const settings = createTimebarOptions();
  settings.setOptions({ groups: { colours: ['#ff0000'] } });
  const bar = {
    count: 1,
    bars: [{ x: 0, mark: false, groupValues: [1, 1, 1], value: 3 }, { x: 40, mark: false, groupValues: [0], value: 0 }],
    maxvalue: 3,
  };
  const renderer = createRecordingRenderer();
  drawHistogramBars(renderer, bar, settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  assert.strictEqual(renderer.calls.length, 3);
  assert.strictEqual(renderer.calls[0][7], '#ff0000');
  assert.strictEqual(renderer.calls[1][7], '#ff0000', 'group 1 wraps back onto colour 0');
  const hovered = createRecordingRenderer();
  drawHistogramBars(hovered, bar, settings, DRAW_LAYOUT, { x: 20, y: 40 }, value => value);
  assert.strictEqual(hovered.calls[1][7], settings.computedGroupHiColours[0], 'and so does the highlight');
}
{
  const settings = createTimebarOptions();
  // A bar height that does not divide evenly is FLOORED: 40 * 2/3 is 26.666, so the bar is 26px.
  const fixture = {
    count: 1,
    bars: [{ x: 0, mark: true, groupValues: [2], value: 2 }, { x: 40, mark: false, groupValues: [0], value: 0 }],
    maxvalue: 3,
  };
  const renderer = createRecordingRenderer();
  drawHistogramBars(renderer, fixture, settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  assert.strictEqual(renderer.calls[0][2], 50 - 26, 'floored, so 26px and not 27');
}
{
  const settings = createTimebarOptions();
  // The hover box is CLOSED on all four sides. Both extremes are checked, because `>` for `>=`
  // on either axis would drop the outermost pixel of every bar out of the hit region.
  const atLeftEdge = createRecordingRenderer();
  drawHistogramBars(atLeftEdge, drawFixture(), settings, DRAW_LAYOUT, { x: 1, y: 40 }, value => value);
  assert.strictEqual(atLeftEdge.calls[0][7], settings.computedGroupHiColours[0], 'left edge hovers');
  const atBaseline = createRecordingRenderer();
  drawHistogramBars(atBaseline, drawFixture(), settings, DRAW_LAYOUT, { x: 20, y: 50 }, value => value);
  assert.strictEqual(atBaseline.calls[0][7], settings.computedGroupHiColours[0], 'the baseline itself hovers');
  const atTop = createRecordingRenderer();
  drawHistogramBars(atTop, drawFixture(), settings, DRAW_LAYOUT, { x: 39, y: 10 }, value => value);
  assert.strictEqual(atTop.calls[0][7], settings.computedGroupHiColours[0], 'top and right edges hover');
  // And a pixel outside any of them does not.
  const justOutside = createRecordingRenderer();
  drawHistogramBars(justOutside, drawFixture(), settings, DRAW_LAYOUT, { x: 20, y: 51 }, value => value);
  assert.strictEqual(justOutside.calls[0][7], settings.computedGroupColours[0]);
}

// --- drawSmoothAreaHistogram -----------------------------------------------------------------
{
  const settings = createTimebarOptions();
  const renderer = createRecordingRenderer();
  const areaData = { count: 3, bars: [{ x: 10, value: 2 }, { x: 20, value: 4 }, { x: 30, value: 1 }], maxvalue: 4 };
  drawSmoothAreaHistogram(renderer, areaData, settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value);
  assert.deepStrictEqual(renderer.names(), ['smoothArea'], 'one primitive for the whole area');
  const [, path, lineColour, fillColour, lineWidth, closed, itemId] = renderer.calls[0];
  assert.strictEqual(closed, true, 'the area primitive is closed');
  assert.strictEqual(itemId, TIMEBAR_BAR_LINE_ID);
  assert.strictEqual(lineWidth, 1.3);
  assert.strictEqual(lineColour, settings.options.area.colour);
  assert.notStrictEqual(fillColour, lineColour, 'the fill is the line colour at reduced alpha');
  // The path starts at the right-hand baseline, runs left along it, then walks the bars.
  assert.strictEqual(path[0].type, PathCommand.MoveTo);
  assert.deepStrictEqual(path[0].value, [DRAW_LAYOUT.x2, 50]);
  assert.deepStrictEqual(path[1].value, [DRAW_LAYOUT.x1, 50], 'the baseline is the first edge');
  path.slice(1).forEach(segment => assert.strictEqual(segment.type, PathCommand.LineTo));
  // The path returns to its own start point, so the outline closes on itself.
  assert.deepStrictEqual(path[path.length - 1].value, path[0].value);
  // The bar run between the baseline and the closing point is strictly increasing in x.
  const barRun = path.slice(2, -1);
  assert.strictEqual(barRun.length, areaData.count);
  barRun.forEach((segment, index) => {
    if (index > 0) {
      assert.ok(segment.value[0] > barRun[index - 1].value[0], `bar ${index} x increases`);
    }
    assert.ok(segment.value[1] <= 50, 'never below the baseline');
    assert.ok(segment.value[1] >= 50 - DRAW_LAYOUT.histogram.maxbarh, 'never above the bar box');
  });
  // The tallest bar reaches the top of the box; the shortest is held one pixel clear of the base.
  assert.strictEqual(barRun[1].value[1], 10);
  assert.strictEqual(path[path.length - 2].value[1], 50 - Math.max(1, (40 * 1) / 4));
  // The fill is the line colour at EXACTLY 0.3 alpha, not merely "some other colour".
  assert.strictEqual(fillColour, scaleAlpha(settings.options.area.colour, 0.3));
}
{
  const settings = createTimebarOptions();
  // Same fractional argument as the bar painter: the `|| 1` fallback only shows on a total below
  // 1, where dividing by zero would otherwise give a full-height area instead of a short one.
  const renderer = createRecordingRenderer();
  const areaData = { count: 1, bars: [{ x: 10, value: 0.5 }, { x: 20, value: 0 }], maxvalue: 0 };
  drawSmoothAreaHistogram(renderer, areaData, settings, DRAW_LAYOUT, { x: -1, y: -1 }, () => 0);
  const [, path] = renderer.calls[0];
  assert.strictEqual(path[2].value[1], 50 - (40 * 0.5) / 1, 'eased max 0 falls back to 1');
  assert.strictEqual(path[2].value[1], 30);
}

// --- selection overlays ----------------------------------------------------------------------
{
  const settings = createTimebarOptions();
  settings.selection.colour0 = 'rgb(114, 179, 0)';
  const renderer = createRecordingRenderer();
  drawSelectionLine(renderer, drawFixture(), settings, DRAW_LAYOUT, 0, `_tbLine0${SELECTION_LINE_ID_SEPARATOR}1`, v => v);
  // One line plus one dot per bar, interleaved, so the dots land over their own segment.
  assert.deepStrictEqual(renderer.names(), ['line', 'circle', 'line', 'circle']);
  // Points sit at the bar CENTRE: bar 0's x is 0 and half a bar is 20.
  assert.deepStrictEqual(renderer.calls[0].slice(1, 5), [20, 40, 60, 30]);
  assert.strictEqual(renderer.calls[0][5], settings.selection.colour0);
  assert.strictEqual(renderer.calls[0][8], '_tbLine0', 'segments carry the bare line id');
  // Dot ids carry the bar index after the separator, which is how the hover is resolved back.
  assert.strictEqual(renderer.calls[1][8], `_tbLine0${SELECTION_LINE_ID_SEPARATOR}0`);
  assert.strictEqual(renderer.calls[3][8], `_tbLine0${SELECTION_LINE_ID_SEPARATOR}1`);
  // The HOVERED dot is filled with the line colour; the others with the background, i.e. hollow.
  assert.strictEqual(renderer.calls[1][6], settings.options.backColour);
  assert.strictEqual(renderer.calls[3][6], settings.selection.colour0);
  assert.strictEqual(renderer.calls[1][3], settings.selection.dotsize);
  // The overlay is stroked 2px wide, matching the dot's own border width, so the dots read as
  // beads on the line rather than as separate markers.
  assert.strictEqual(renderer.calls[0][7], 2, 'segment width');
  assert.strictEqual(renderer.calls[1][5], 2, 'dot border width');
}
{
  const settings = createTimebarOptions();
  settings.selection.colour0 = '#00ff00';
  const renderer = createRecordingRenderer();
  // Both endpoint heights are FLOORED. 30 * 2/3 is 20 exactly, which hides the rounding; 30 * 1/3
  // is 10.0 and 30 * 2/7 is not integral, so a 7-max fixture separates floor from ceil on the
  // segment's far end as well as its near one.
  const histogram = {
    count: 2,
    bars: [{ x: 0 }, { x: 40 }, { x: 80 }],
    maxselvalue: 7,
    hasSel: [true],
    selvalues: [[1, 2, 4]],
  };
  drawSelectionLine(renderer, histogram, settings, DRAW_LAYOUT, 0, null, v => v);
  assert.strictEqual(renderer.calls[0][2], 50 - Math.floor((30 * 1) / 7), 'y floored to 4px');
  assert.strictEqual(renderer.calls[0][4], 50 - Math.floor((30 * 2) / 7), 'nextY floored to 8px');
  assert.strictEqual(renderer.calls[0][2], 46);
  assert.strictEqual(renderer.calls[0][4], 42);
  // And the `|| 1` fallback on a zero eased max, again on a sub-unit value.
  const weighted = { count: 1, bars: [{ x: 0 }, { x: 40 }], maxselvalue: 0, hasSel: [true], selvalues: [[0.5, 0]] };
  const zeroed = createRecordingRenderer();
  drawSelectionLine(zeroed, weighted, settings, DRAW_LAYOUT, 0, null, () => 0);
  assert.strictEqual(zeroed.calls[0][2], 50 - Math.floor((30 * 0.5) / 1));
  assert.strictEqual(zeroed.calls[0][2], 35);
}
{
  const settings = createTimebarOptions();
  const renderer = createRecordingRenderer();
  // `hasSel[1]` is false, so index 1 paints nothing at all.
  drawSelectionLine(renderer, drawFixture(), settings, DRAW_LAYOUT, 1, null, v => v);
  assert.deepStrictEqual(renderer.calls, []);
}
{
  const settings = createTimebarOptions();
  const painted = [];
  const histogram = drawFixture();
  histogram.hasSel = [true, true, true];
  histogram.selvalues = [[1, 2], [1, 2], [1, 2]];
  const renderer = createRecordingRenderer();
  // Record which selection index each line call belongs to, via its line id.
  drawSelectionLines(renderer, histogram, settings, DRAW_LAYOUT, 1, null, v => v);
  renderer.calls.filter(call => call[0] === 'line').forEach(call => painted.push(call[8]));
  // Every slot up to `selection.maxNumber` is drawn, and the ACTIVE one is drawn LAST so it lands
  // on top. Slot 1 therefore appears only at the end, not in its natural position.
  assert.deepStrictEqual(painted, ['_tbLine0', '_tbLine0', '_tbLine2', '_tbLine2', '_tbLine1', '_tbLine1']);
  // A null active index means no repeat pass.
  const noActive = createRecordingRenderer();
  drawSelectionLines(noActive, histogram, settings, DRAW_LAYOUT, null, null, v => v);
  const ids = noActive.calls.filter(call => call[0] === 'line').map(call => call[8]);
  assert.deepStrictEqual(ids, ['_tbLine0', '_tbLine0', '_tbLine1', '_tbLine1', '_tbLine2', '_tbLine2']);
}
{
  const settings = createTimebarOptions();
  settings.selection.colour0 = '#00ff00';
  const renderer = createRecordingRenderer();
  const areaData = {
    count: 2,
    bars: [{ x: 10, value: 1 }, { x: 20, value: 3 }],
    hasSel: [true, false, false],
    selvalues: [[1, 3], [], []],
    maxselvalue: 3,
  };
  drawSelectionArea(renderer, areaData, settings, DRAW_LAYOUT, 0, null, v => v);
  const [, path, colour, fill, lineWidth, closed, itemId] = renderer.calls[0];
  // The selection area is NOT closed and has no fill — it is a stroked outline over the histogram.
  assert.strictEqual(closed, false);
  assert.strictEqual(fill, undefined);
  assert.strictEqual(lineWidth, 2.5);
  assert.strictEqual(colour, '#00ff00');
  assert.strictEqual(itemId, '_tbLine0');
  // It starts at the LEFT baseline (unlike the aggregate area, which starts at the right) and
  // finishes back on the baseline at the right.
  assert.deepStrictEqual(path[0].value, [DRAW_LAYOUT.x1, 50]);
  assert.deepStrictEqual(path[path.length - 1].value, [DRAW_LAYOUT.x2, 50]);
  const xs = path.map(segment => segment.value[0]);
  xs.forEach((x, index) => {
    if (index > 0) assert.ok(x > xs[index - 1], `path x is monotone at ${index}`);
  });
  // The bar heights rise ABOVE the baseline and are clamped to a minimum of one pixel, exactly as
  // the aggregate area is. Without this the y arm of the subtraction is unobserved: a flipped sign
  // would draw the whole overlay below the bar box and every assertion above would still hold.
  assert.deepStrictEqual(path[1].value, [10, 50 - Math.max(1, (30 * 1) / 3)]);
  assert.deepStrictEqual(path[2].value, [20, 50 - Math.max(1, (30 * 3) / 3)]);
  assert.strictEqual(path[1].value[1], 40);
  assert.strictEqual(path[2].value[1], 20);
  path.slice(1, -1).forEach(segment => {
    assert.ok(segment.value[1] < 50, 'the overlay is above the baseline');
    assert.ok(segment.value[1] >= 50 - DRAW_LAYOUT.histogram.maxselh, 'and inside the overlay box');
  });
  // Areas honour the same active-last ordering as the lines.
  const all = createRecordingRenderer();
  const multi = { ...areaData, hasSel: [true, true, true], selvalues: [[1, 3], [1, 3], [1, 3]] };
  drawSelectionAreas(all, multi, settings, DRAW_LAYOUT, 0, null, v => v);
  assert.deepStrictEqual(all.calls.map(call => call[6]), ['_tbLine1', '_tbLine2', '_tbLine0']);
}

// --- aggregation -----------------------------------------------------------------------------
{
  // `collectGroupValues` reads startTotals at the END index against endTotals at the START index:
  // an item counts as present in a bar if it starts before the bar ends and ends after it begins.
  const values = collectGroupValues(visit => {
    visit({ startTotals: [0, 3, 7], endTotals: [0, 1, 2] });
    visit({ startTotals: [0, 5, 5], endTotals: [0, 0, 4] });
    // A group with no items contributes NOTHING — it is skipped, not pushed as 0. The bar
    // renderer indexes the palette by position, so a skipped group shifts the colours.
    visit({ startTotals: [], endTotals: [] });
  }, 0, 2);
  assert.deepStrictEqual(values, [7, 5]);
  assert.deepStrictEqual(collectGroupValues(visit => visit({ startTotals: [0, 3], endTotals: [0, 1] }), 1, 0), [-1],
    'a reversed span can go negative; nothing clamps it');
}
{
  const histogram = { selvalues: [[], []], maxselvalue: 0 };
  const forEachSelection = visit => {
    visit({ startTotals: [0, 4], endTotals: [0, 1] }, 0);
    visit(null, 1);
  };
  recordSelectionValues(forEachSelection, histogram, 0, 0, 1, false);
  assert.deepStrictEqual(histogram.selvalues[0], [4]);
  assert.deepStrictEqual(histogram.selvalues[1], [], 'a null selection writes nothing');
  assert.strictEqual(histogram.maxselvalue, 4);
  // LOAD-BEARING: the trailing bar (the partial one past the range end) is written but is excluded
  // from the max, so the y-scale is not driven by a half-empty bucket.
  recordSelectionValues(visit => visit({ startTotals: [0, 99], endTotals: [0, 0] }, 0), histogram, 1, 0, 1, true);
  assert.strictEqual(histogram.selvalues[0][1], 99);
  assert.strictEqual(histogram.maxselvalue, 4, 'trailing bar does not raise the max');
}
{
  // Marks are either a bare instant, matched half-open `[start, end)`, or a `{dt1, dt2}` span,
  // matched by strict overlap. Anything else is treated as the bare form.
  assert.strictEqual(rangeHasMarkedItem([JAN_05], JAN_05, JAN_06), true, 'start is inclusive');
  assert.strictEqual(rangeHasMarkedItem([JAN_06], JAN_05, JAN_06), false, 'end is exclusive');
  assert.strictEqual(rangeHasMarkedItem([new Date(JAN_05)], JAN_05, JAN_06), true, 'Dates count as bare');
  assert.strictEqual(rangeHasMarkedItem([{ dt1: JAN_01, dt2: JAN_06 }], JAN_05, JAN_07), true, 'overlap');
  assert.strictEqual(rangeHasMarkedItem([{ dt1: JAN_01, dt2: JAN_05 }], JAN_05, JAN_07), false, 'touching is not overlap');
  // A half-open span is ignored: both ends must be present.
  assert.strictEqual(rangeHasMarkedItem([{ dt1: JAN_01 }], JAN_05, JAN_07), false);
  // The span test is STRICT at both ends. A span that begins exactly where the bar ends does not
  // overlap it — the bar is half-open, and a `<=` here would mark one bucket too many.
  assert.strictEqual(rangeHasMarkedItem([{ dt1: JAN_06, dt2: JAN_07 }], JAN_05, JAN_06), false, 'span starts at the bar end');
  assert.strictEqual(rangeHasMarkedItem([{ dt1: JAN_06, dt2: JAN_07 }], JAN_06, JAN_07), true, 'and does overlap the next bar');
  assert.strictEqual(rangeHasMarkedItem([], JAN_05, JAN_07), false);
  // `some` short-circuits, so one hit among many is enough.
  assert.strictEqual(rangeHasMarkedItem([JAN_01, JAN_05, JAN_20], JAN_05, JAN_06), true);
}
{
  const settings = createTimebarOptions();
  const histogram = { bars: [], hasSel: [], selvalues: [], count: 0, maxvalue: 0, maxselvalue: 0 };
  const config = { histogram: { units: TIME_UNIT.day, by: 1 } };
  // A three-item day histogram over Jan 5 - Jan 7, with x = time in whole days for readability.
  const events = [JAN_05, JAN_06, JAN_06, JAN_07];
  const timeToEventIndex = time => events.filter(at => at < time).length;
  // Instantaneous events are counted in both prefix sums, so a bar's value is the plain difference.
  const totals = { startTotals: [0, 1, 2, 3, 4], endTotals: [0, 1, 2, 3, 4] };
  buildHistogram(
    histogram,
    { t1: JAN_05, t2: JAN_07 },
    config,
    timeToEventIndex,
    time => (time - JAN_05) / 864e5,
    visit => visit(totals),
    visit => {
      visit({ startTotals: [0, 1, 1, 1, 1], endTotals: [0, 0, 0, 0, 0] }, 0);
      visit(null, 1);
    },
    [JAN_06],
  );
  // The loop runs one bar PAST t2 so each bar can read its successor's x, so count is bars-1.
  assert.strictEqual(histogram.bars.length, 4);
  assert.strictEqual(histogram.count, 3);
  assert.deepStrictEqual(histogram.bars.map(bar => bar.x), [0, 1, 2, 3]);
  assert.deepStrictEqual(histogram.bars.map(bar => bar.value), [1, 2, 1, 0]);
  // Only the Jan 6 bucket overlaps the mark.
  assert.deepStrictEqual(histogram.bars.map(bar => bar.mark), [false, true, false, false]);
  assert.strictEqual(histogram.maxvalue, 2);
  // `hasSel` is written per visited slot, so its length follows the iterator, not `maxNumber`.
  assert.deepStrictEqual(histogram.hasSel, [true, false]);
  assert.strictEqual(histogram.selvalues[0].length, 4);
  // The first bar is snapped DOWN to the histogram bucket boundary, so t1 need not be aligned.
  const unaligned = { bars: [], hasSel: [], selvalues: [], count: 0, maxvalue: 0, maxselvalue: 0 };
  buildHistogram(unaligned, { t1: JAN_05 + 1234, t2: JAN_06 }, config, timeToEventIndex,
    time => time, visit => visit(totals), () => {}, []);
  assert.strictEqual(unaligned.bars[0].x, JAN_05, 'truncated to the day boundary');
  assert.strictEqual(settings.options.type, 'histogram', 'the histogram form is the default');
  // The truncation snaps to a multiple of `by`, not just to the unit. With `by: 6` hours, an
  // 08:00 start snaps back to 06:00, and the bars step six hours at a time. A `by: 1` truncation
  // would leave it at 08:00 and every bucket boundary would be offset by two hours.
  const sixHourly = { bars: [], hasSel: [], selvalues: [], count: 0, maxvalue: 0, maxselvalue: 0 };
  buildHistogram(sixHourly, { t1: Date.UTC(2020, 0, 5, 8), t2: Date.UTC(2020, 0, 5, 12) },
    { histogram: { units: TIME_UNIT.hour, by: 6 } }, timeToEventIndex, time => time,
    visit => visit(totals), () => {}, []);
  assert.strictEqual(sixHourly.bars[0].x, Date.UTC(2020, 0, 5, 6), 'snapped to the 6-hour boundary');
  assert.strictEqual(sixHourly.bars[1].x, Date.UTC(2020, 0, 5, 12), 'and stepped by six hours');
}
{
  // The selvalues arrays are RECYCLED across rebuilds — `|| []` keeps the existing array so the
  // per-selection buffers are not reallocated on every range change. Bars, by contrast, are
  // replaced outright each time.
  const histogram = { bars: [], hasSel: [], selvalues: [], count: 0, maxvalue: 0, maxselvalue: 0 };
  const config = { histogram: { units: TIME_UNIT.day, by: 1 } };
  const totals = { startTotals: [0, 1], endTotals: [0, 1] };
  const forEachSelection = visit => visit({ startTotals: [0, 1], endTotals: [0, 0] }, 0);
  const build = () => buildHistogram(histogram, { t1: JAN_05, t2: JAN_06 }, config, () => 0, time => time,
    visit => visit(totals), forEachSelection, []);
  build();
  const buffer = histogram.selvalues[0];
  const bars = histogram.bars;
  build();
  assert.strictEqual(histogram.selvalues[0], buffer, 'the selection buffer is reused, not reallocated');
  assert.notStrictEqual(histogram.bars, bars, 'the bar array is replaced');
}
{
  // The sampler pads either side of the range by the kernel's reach so the convolution has data
  // at the edges, and steps by sampleInterval / samplesPerBar.
  const events = [JAN_05, JAN_06];
  const timeToEventIndex = time => events.filter(at => at < time).length;
  const totals = { startTotals: [0, 1, 2], endTotals: [0, 0, 1] };
  const samples = sampleSmoothTotals(864e5, 1, 4, { t1: JAN_05, t2: JAN_06 }, timeToEventIndex, visit => visit(totals));
  const step = 864e5 / 4;
  // from = t1 - 864e5, to = t2 + 864e5: a 3-day span at quarter-day steps, plus the overshoot bar.
  assert.strictEqual(samples.length, 3 * 4 + 2);
  assert.strictEqual(samples[0].t, JAN_05 - 864e5 + step, 'the first sample is one step past `from`');
  samples.forEach((sample, index) => {
    if (index > 0) assert.strictEqual(sample.t - samples[index - 1].t, step, 'uniform sampling');
    assert.ok(sample.solidValue >= 0);
  });
  // The last sample is the first one past `to`, so the loop always overshoots by one.
  assert.ok(samples[samples.length - 1].t > JAN_06 + 864e5);
}
{
  // The three recorded numbers are DIFFERENT reductions of the same prefix sums, and the suite has
  // to separate them or the whole `accumulate` body is unobserved:
  //   solidValue  startTotals[i] - endTotals[i]              items straddling this instant
  //   startValue  startTotals[i] - startTotals[previous]     items that STARTED in this step
  //   endValue    endTotals[i]   - endTotals[previous]       items that ENDED in this step
  // One item spanning Jan 5 -> Jan 7, sampled a day at a time: event index 0 before the start,
  // 1 inside, 2 after. So `startTotals` steps at Jan 5 and `endTotals` only at Jan 7.
  const totals = { startTotals: [0, 1, 1], endTotals: [0, 0, 1] };
  const timeToEventIndex = time => (time <= JAN_05 ? 0 : time <= JAN_07 ? 1 : 2);
  const samples = sampleSmoothTotals(864e5, 1, 1, { t1: JAN_05, t2: JAN_07 }, timeToEventIndex, visit => visit(totals));
  // from = Jan 4, to = Jan 8, stepping one day: Jan 5 through Jan 9, plus the overshoot at Jan 10.
  assert.deepStrictEqual(samples.map(sample => sample.t),
    [JAN_05, JAN_06, JAN_07, Date.UTC(2020, 0, 8), Date.UTC(2020, 0, 9), Date.UTC(2020, 0, 10)]);
  // Index is still 0 at Jan 5 and at the previous sample, so nothing has started yet.
  assert.deepStrictEqual(samples.map(sample => sample.startValue), [0, 1, 0, 0, 0, 0], 'the start edge lands once');
  assert.deepStrictEqual(samples.map(sample => sample.endValue), [0, 0, 0, 1, 0, 0], 'the end edge lands once, later');
  // Solid is the straddle count, high only while the span is open.
  assert.deepStrictEqual(samples.map(sample => sample.solidValue), [0, 1, 1, 0, 0, 0]);
  // `previousIndex` advances every step, so the deltas partition the span rather than repeating it.
  assert.strictEqual(samples.reduce((sum, sample) => sum + sample.startValue, 0), 1);
  assert.strictEqual(samples.reduce((sum, sample) => sum + sample.endValue, 0), 1);
}
{
  const kernel = buildGaussianKernel(8, 2 * 4 * 4, 3);
  // 2 * halfWidth weights, peaking at the halfWidth index (offset 0 => exp(0) => 1).
  assert.strictEqual(kernel.length, 6);
  assert.strictEqual(kernel[3], 1, 'the peak is exactly 1, unnormalised');
  for (let index = 1; index <= 3; index++) {
    assert.ok(kernel[index] > kernel[index - 1], `rises to the peak at ${index}`);
  }
  assert.ok(kernel[4] < kernel[3], 'and falls after it');
  // The kernel is NOT symmetric about its own array: index 3 is the peak, so there are 3 weights
  // below it and only 2 above. That asymmetry is the artifact's, and the consumer indexes by
  // `i - centre + halfWidthSamples`, which is why it does not matter.
  assert.strictEqual(kernel[2], kernel[4], 'equidistant offsets weigh the same');
  kernel.forEach(weight => assert.ok(weight > 0 && weight <= 1));
}
{
  const settings = createTimebarOptions();
  const events = [JAN_05, JAN_06, JAN_07];
  const timeToEventIndex = time => events.filter(at => at < time).length;
  const totals = { startTotals: [0, 1, 2, 3], endTotals: [0, 1, 2, 3] };
  const emitted = [];
  let finalised;
  accumulateSmoothArea(
    settings,
    { t1: JAN_05, t2: JAN_07 },
    { timeRate: 864e5 },
    timeToEventIndex,
    time => (time - JAN_05) / 864e5,
    visit => visit(totals),
    (barIndex, x, value) => emitted.push({ barIndex, x, value }),
    (count, maxValue) => {
      finalised = { count, maxValue };
    },
  );
  // Same one-past-the-end convention as the histogram: `count` is one less than the bars emitted.
  // The loop stops only once a bar starts past t2, so a two-interval range emits four bars.
  assert.strictEqual(emitted.length, 4);
  assert.strictEqual(finalised.count, emitted.length - 1);
  assert.deepStrictEqual(emitted.map(bar => bar.barIndex), [0, 1, 2, 3]);
  assert.deepStrictEqual(emitted.map(bar => bar.x), [0, 1, 2, 3], 'x is monotone in bar index');
  emitted.forEach(bar => assert.ok(Number.isFinite(bar.value), 'the convolution stays finite'));
  // The final bar is the overshoot and is excluded from the max, exactly like the trailing
  // histogram bar, so the y-scale is never set by the partial bucket.
  assert.strictEqual(
    finalised.maxValue,
    Math.max(...emitted.slice(0, 3).map(bar => bar.value)),
  );
}
{
  const settings = createTimebarOptions();
  // ANALYTIC CASE. One item open across the whole padded window: every sample sees the same event
  // index, so every start/end delta is zero and the only contribution is `solidValue`, which is
  // `startTotals - endTotals` = 1. The convolution therefore has to report exactly 1 per bar.
  // This is the one fixture that isolates the solid term from the kernel entirely.
  const totals = { startTotals: [0, 1], endTotals: [0, 0] };
  const emitted = [];
  accumulateSmoothArea(
    settings,
    { t1: JAN_05, t2: JAN_07 },
    { timeRate: 864e5 },
    () => 1,
    time => time,
    visit => visit(totals),
    (barIndex, x, value) => emitted.push(value),
    () => {},
  );
  assert.ok(emitted.length > 1);
  emitted.forEach((value, index) => {
    assert.strictEqual(value, 1, `bar ${index} carries the straddling item and nothing else`);
  });
}
{
  const settings = createTimebarOptions();
  // REFERENCE CONVOLUTION. The suite's other smooth-area assertions pin the shape of the output
  // (bar count, monotone x, finiteness) but not the arithmetic, which leaves the kernel's identity,
  // the sample window, and which side of the centre reads `endValue` all unobserved. This
  // transcribes the convolution over the module's OWN already-pinned primitives — `buildGaussianKernel`
  // and `sampleSmoothTotals`, both asserted directly above — and compares value for value.
  //
  // What it proves: every named constant and index feeds where the docstring says it does
  // (sigma = timeRate * stdDev, the 2 in 2*sigma^2, ceil(4 * stdDev) bars of reach, 8 samples per
  // bar, the centre at halfWidth + bar * 8, `i <= centre` reading the END edge, and the kernel
  // indexed by `i - centre + halfWidth`). What it does not prove: that the algorithm is the right
  // one — only the artifact can say that.
  function referenceBars(stdDev, timeRate, range, timeToEventIndex, forEachGroup) {
    const sampleInterval = timeRate;
    const radiusInBars = Math.ceil(4 * stdDev);
    const halfWidth = radiusInBars * SMOOTH_SAMPLES_PER_BAR;
    const samples = sampleSmoothTotals(
      sampleInterval, radiusInBars, SMOOTH_SAMPLES_PER_BAR, range, timeToEventIndex, forEachGroup,
    );
    const sigma = timeRate * stdDev;
    const kernel = buildGaussianKernel(sampleInterval, sigma * 2 * sigma, halfWidth);
    const values = [];
    let barTime = range.t1;
    let done;
    do {
      done = barTime > range.t2;
      barTime += sampleInterval;
      const centre = halfWidth + values.length * SMOOTH_SAMPLES_PER_BAR;
      let value = 0;
      for (let i = Math.max(0, centre - halfWidth); i < Math.min(samples.length, centre + halfWidth); i++) {
        value += kernel[i - centre + halfWidth] * (i <= centre ? samples[i].endValue : samples[i].startValue);
      }
      values.push(value + samples[centre].solidValue);
    } while (!done);
    return values;
  }

  // A fixture with BOTH edges inside the window and at different instants, so `startValue` and
  // `endValue` are distinguishable and the profile is asymmetric about the span.
  const totals = { startTotals: [0, 1, 1], endTotals: [0, 0, 1] };
  const timeToEventIndex = time => (time <= JAN_06 ? 0 : time <= JAN_07 ? 1 : 2);
  const range = { t1: JAN_05, t2: JAN_09 };

  function run(stdDev) {
    settings.options._area.stdDev = stdDev;
    const emitted = [];
    accumulateSmoothArea(
      settings, range, { timeRate: 864e5 }, timeToEventIndex, time => time,
      visit => visit(totals),
      (barIndex, x, value) => emitted.push(value),
      () => {},
    );
    return emitted;
  }

  // Two std devs, one of them FRACTIONAL: 4 * 1.1 is 4.4, so the reach rounds UP to five bars.
  // With a whole std dev `Math.ceil` and `Math.floor` agree and the rounding is invisible.
  // The small std devs matter for the rounding: 4 * 0.3 is 1.2, so the reach is TWO bars and not
  // one, and at that width the ring of samples the extra bar adds still holds live edges. At the
  // larger std devs the outermost ring is empty in this fixture and the rounding is invisible.
  [0.3, 1, 1.1, 2].forEach(stdDev => {
    const actual = run(stdDev);
    const expected = referenceBars(stdDev, 864e5, range, timeToEventIndex, visit => visit(totals));
    assert.strictEqual(actual.length, expected.length, `bar count at stdDev ${stdDev}`);
    actual.forEach((value, index) => {
      assert.ok(Math.abs(value - expected[index]) < 1e-9, `bar ${index} at stdDev ${stdDev}`);
    });
    // The profile is not flat, so the assertions above are actually discriminating.
    assert.ok(Math.max(...actual) - Math.min(...actual) > 1e-3, `stdDev ${stdDev} produces a profile`);
  });
  // The std dev genuinely changes the output rather than only the window size: the kernel is
  // UNNORMALISED (peak weight 1), so a wider one gathers more total weight and the peak RISES.
  // UNNORMALISED (peak weight 1) and additive on top of the solid term, so the bars in the tail
  // past the span rise as the reach widens while the plateau over the span stays pinned at 1.
  const narrow = run(1);
  const wide = run(2);
  assert.strictEqual(narrow[1], 1, 'the plateau is the solid term alone');
  assert.strictEqual(wide[1], 1);
  assert.ok(wide[4] > narrow[4] * 2, 'a wider kernel reaches further into the tail');
  settings.options._area.stdDev = 7;
}
{
  const settings = createTimebarOptions();
  settings.options._area.stdDev = 1;
  // A RISING ramp, so the overshoot bar past t2 is the tallest of all. That is what makes the
  // `!done` term in the max guard observable: without it the y-scale would be set by the partial
  // bar and the whole chart would be squashed against the top of the box.
  const totals = { startTotals: [0, 0, 1, 3, 7], endTotals: [0, 0, 1, 3, 7] };
  const edges = [JAN_07, Date.UTC(2020, 0, 8), Date.UTC(2020, 0, 9)];
  const timeToEventIndex = time => 1 + edges.filter(at => at < time).length;
  const emitted = [];
  let finalised;
  accumulateSmoothArea(
    settings,
    { t1: JAN_05, t2: JAN_07 },
    { timeRate: 864e5 },
    timeToEventIndex,
    time => time,
    visit => visit(totals),
    (barIndex, x, value) => emitted.push(value),
    (count, maxValue) => { finalised = { count, maxValue }; },
  );
  const values = emitted.map(value => value);
  assert.strictEqual(values.length, 4);
  assert.ok(values[3] > values[2], 'the trailing bar is the tallest');
  assert.strictEqual(finalised.maxValue, Math.max(...values.slice(0, 3)), 'and is still excluded from the max');
  assert.ok(finalised.maxValue < values[3]);
  settings.options._area.stdDev = 7;
}
{
  const settings = createTimebarOptions();
  const events = [JAN_05, JAN_06, JAN_07];
  const timeToEventIndex = time => events.filter(at => at < time).length;
  const groupTotals = { startTotals: [0, 1, 2, 3], endTotals: [0, 1, 2, 3] };
  const selectionTotals = { startTotals: [0, 1, 1, 1], endTotals: [0, 1, 1, 1] };
  const areaData = { bars: [], count: 0, hasSel: [], selvalues: [], maxvalue: 0, maxselvalue: 0 };
  buildSmoothArea(
    areaData,
    settings,
    { t1: JAN_05, t2: JAN_07 },
    { timeRate: 864e5 },
    timeToEventIndex,
    time => (time - JAN_05) / 864e5,
    visit => visit(groupTotals),
    visit => {
      visit(selectionTotals, 0);
      visit(null, 1);
      visit(null, 2);
    },
  );
  assert.deepStrictEqual(areaData.hasSel, [true, false, false]);
  assert.strictEqual(areaData.count, areaData.bars.length - 1);
  assert.deepStrictEqual(areaData.bars.map(bar => bar.x), [0, 1, 2, 3]);
  // Each live selection gets its own convolution pass over its own totals only.
  assert.strictEqual(areaData.selvalues[0].length, areaData.bars.length);
  assert.deepStrictEqual(areaData.selvalues[1], [], 'a null selection is primed but not filled');
  assert.ok(areaData.maxselvalue > 0 && areaData.maxselvalue <= areaData.maxvalue,
    'a subset of the items cannot exceed the aggregate');
  // The selection pass is fed the SELECTION's own totals, not the group iterator: its series must
  // be strictly below the aggregate everywhere, since it holds one of three items.
  assert.ok(areaData.maxselvalue < areaData.maxvalue, 'strictly a subset');
  areaData.selvalues[0].forEach((value, index) => {
    assert.ok(value <= areaData.bars[index].value, `selection bar ${index} does not exceed the aggregate`);
  });
  assert.notDeepStrictEqual(areaData.selvalues[0], areaData.bars.map(bar => bar.value),
    'the selection series is its own convolution, not a copy of the aggregate');
  // `maxselvalue` is RESET at the top of the selection pass, so a stale maximum from a previous
  // frame cannot survive into this one and hold the overlay scale down.
  areaData.maxselvalue = 1e9;
  const previousBars = areaData.bars;
  const previousBuffer = areaData.selvalues[0];
  buildSmoothArea(
    areaData, settings, { t1: JAN_05, t2: JAN_07 }, { timeRate: 864e5 }, timeToEventIndex,
    time => (time - JAN_05) / 864e5,
    visit => visit(groupTotals),
    visit => { visit(selectionTotals, 0); visit(null, 1); visit(null, 2); },
  );
  assert.ok(areaData.maxselvalue < 1e9, 'the stale maximum is discarded');
  // Bars are replaced outright each build; the per-selection buffers are recycled in place.
  assert.notStrictEqual(areaData.bars, previousBars, 'bars are rebuilt, never appended to');
  assert.strictEqual(areaData.bars.length, previousBars.length, 'so a rebuild does not grow them');
  assert.strictEqual(areaData.selvalues[0], previousBuffer, 'the selection buffer is reused');
}
{
  // `createTimeBarDrawing` is a factory over the image cache and only exposes `generate`. Painting
  // a whole frame needs a text-measuring context, a live model and a control-bar image set, so
  // LIMITATION: only the factory shape is pinned here; `generate` is exercised through the
  // per-primitive painters above.
  const drawing = createTimeBarDrawing(IMAGE_STORE);
  assert.deepStrictEqual(Object.keys(drawing), ['generate']);
  assert.strictEqual(drawing.generate.length, 7, '(controller, model, context, renderer, options, pointer, hoveredId)');
}

/* ============================================================== timebarModel */

// --- bounds and sizing -----------------------------------------------------------------------
{
  const { model, settings } = createHarness({ load: false });
  const bounds = model.getBounds();
  // The layout stacks bottom-up: control bar, major scale, minor scale, then the histogram box.
  assert.strictEqual(bounds.height, 100);
  assert.strictEqual(bounds.width, 600);
  assert.strictEqual(bounds.bars.major.y2, 100 - settings.controlbar.height);
  assert.strictEqual(bounds.bars.major.y1, bounds.bars.major.y2 - settings.bars.major.height);
  assert.strictEqual(bounds.bars.minor.y2, bounds.bars.major.y1, 'the bars abut exactly');
  assert.strictEqual(bounds.bars.minor.y1, bounds.bars.minor.y2 - settings.bars.minor.height);
  assert.strictEqual(bounds.histogram.ybase, bounds.bars.minor.y1 - settings.histogram.dy);
  assert.strictEqual(bounds.histogram.maxbarh, bounds.histogram.ybase - settings.histogram.topdy);
  // Selection overlays are deliberately shorter than the bars so they read as an overlay.
  assert.strictEqual(bounds.histogram.maxselh, bounds.histogram.maxbarh * settings.selection.reducingFactor);
  assert.strictEqual(bounds.x1, 0);
  assert.strictEqual(bounds.x2, 600);
}
{
  const { model, settings } = createHarness({ load: false });
  // fontSizeFactor is the whole mechanism by which the bars scale with the font.
  assert.strictEqual(model.fontSizeFactor(), 1);
  settings.setOptions({ fontSize: 24 });
  model.setSize(600, 100);
  assert.strictEqual(model.fontSizeFactor(), 2);
  assert.strictEqual(model.getBounds().bars.major.y1, 100 - 30 - 19 * 2, 'bar heights double');
  // The MINOR bar scales by the same factor. Only the major one was checked, which left the minor
  // height's `* scale` unobserved even though both are written the same way.
  assert.strictEqual(model.getBounds().bars.minor.y1, 100 - 30 - 19 * 2 - 17 * 2,
    'the minor bar scales too');
  // Hiding a scale bar collapses it to zero height rather than leaving a gap.
  settings.setOptions({ scale: { showMinor: false } });
  model.setSize(600, 100);
  const bounds = model.getBounds();
  assert.strictEqual(bounds.bars.minor.y1, bounds.bars.minor.y2);
  // Hiding the control bar returns its 30px to the histogram.
  settings.setOptions({ showControlBar: false });
  model.setSize(600, 100);
  assert.strictEqual(model.getBounds().bars.major.y2, 100);
}
{
  const { model } = createHarness({ load: false });
  // getClickedBar is a pure y test against the bar bands, with histogram as the fall-through.
  assert.strictEqual(model.getClickedBar(0), 'histogram');
  assert.strictEqual(model.getClickedBar(33), 'histogram');
  assert.strictEqual(model.getClickedBar(34), 'minor');
  assert.strictEqual(model.getClickedBar(50), 'minor');
  assert.strictEqual(model.getClickedBar(51), 'major');
  assert.strictEqual(model.getClickedBar(9999), 'major', 'unbounded above');
}

// --- range arithmetic, all UTC ---------------------------------------------------------------
{
  const { model, settings } = createHarness({ load: false });
  // The inner range is exactly what was asked for; the outer range pads it by fixedSideFactor
  // either side. 30 days padded by half is 15 days each way.
  assert.deepStrictEqual(model.getInnerRange(), { t1: JAN_01, t2: JAN_31 });
  const span = JAN_31 - JAN_01;
  assert.deepStrictEqual(model.getOuterRange(), {
    t1: JAN_01 - span * settings.fixedSideFactor,
    t2: JAN_31 + span * settings.fixedSideFactor,
  });
  // timeRate is milliseconds per pixel over the OUTER range: 60 days across 600px.
  assert.strictEqual(model.getTimeRate(), (span * 2) / 600);
  // ttox / xtot are exact inverses, and x1 maps to the outer start (not the inner one).
  assert.strictEqual(model.ttox(model.getOuterRange().t1), 0);
  assert.strictEqual(model.ttox(model.getOuterRange().t2), 600);
  assert.strictEqual(model.xtot(0), model.getOuterRange().t1);
  [0, 137, 300, 599].forEach(x => {
    assert.strictEqual(model.ttox(model.xtot(x)), x, `round trip at x=${x}`);
  });
  // The inner range sits centred in the view, at a quarter and three quarters.
  assert.strictEqual(model.ttox(JAN_01), 150);
  assert.strictEqual(model.ttox(JAN_31), 450);
}
{
  const { model, settings } = createHarness({ load: false, options: { sliders: 'none' } });
  model.setInner(JAN_01, JAN_31);
  // With no sliders the outer range IS the inner range: no padding, so no drag headroom.
  assert.deepStrictEqual(model.getOuterRange(), { t1: JAN_01, t2: JAN_31 });
  assert.strictEqual(settings.options.sliders, 'none');
  assert.strictEqual(model.ttox(JAN_01), 0);
}
{
  const { model } = createHarness({ load: false });
  // setOuter moves only the visible range, leaving the selection alone — that is how a slider
  // drag repaints without changing what is selected.
  model.setOuter(JAN_01, FEB_01);
  assert.deepStrictEqual(model.getInnerRange(), { t1: JAN_01, t2: JAN_31 });
  assert.deepStrictEqual(model.getOuterRange(), { t1: JAN_01, t2: FEB_01 });
}
{
  const { model } = createHarness({ load: false });
  // nextPage is month-aware: when BOTH ends already sit on a month boundary it steps by whole
  // months, so a January page becomes February and not "January plus 31 days".
  model.setInner(JAN_01, FEB_01);
  assert.deepStrictEqual(model.nextPage('forward'), { t1: FEB_01, t2: Date.UTC(2020, 2, 1) });
  assert.deepStrictEqual(model.nextPage('back'), { t1: Date.UTC(2019, 11, 1), t2: JAN_01 });
  // A three-month page steps three months, across the year boundary and into a leap February.
  model.setInner(Date.UTC(2019, 11, 1), Date.UTC(2020, 2, 1));
  assert.deepStrictEqual(model.nextPage('forward'), { t1: Date.UTC(2020, 2, 1), t2: Date.UTC(2020, 5, 1) });
  // Off a month boundary it falls back to a plain span shift.
  model.setInner(JAN_05, JAN_07);
  assert.deepStrictEqual(model.nextPage('forward'), { t1: JAN_07, t2: JAN_09 });
  assert.deepStrictEqual(model.nextPage('back'), { t1: Date.UTC(2020, 0, 3), t2: JAN_05 });
  // Anything other than 'back' is forward; the direction is a sign, not an enum.
  assert.deepStrictEqual(model.nextPage(undefined), model.nextPage('forward'));
  // BOTH ends must sit on a month boundary for the month-aware path. With only t1 aligned it is a
  // plain span shift: Jan 1 - Jan 20 becomes Jan 20 - Feb 8. Taking the month path here would
  // compute a zero-month step (both ends fall in January) and page nowhere at all.
  model.setInner(JAN_01, JAN_20);
  assert.deepStrictEqual(model.nextPage('forward'), { t1: JAN_20, t2: Date.UTC(2020, 1, 8) });
}
{
  const { model, settings } = createHarness({ load: false });
  // limitInnerRange clamps a candidate to the size limits. maxRange caps the span, and the
  // candidate is re-centred on its own midpoint when asked to.
  settings.setOptions({ maxRange: { value: 10, units: 'day' } });
  const wide = model.limitInnerRange(JAN_01, FEB_01, true);
  const tenDays = 10 * 864e5;
  assert.strictEqual(wide.t2 - wide.t1, tenDays, 'clamped to 10 days');
  assert.strictEqual((wide.t1 + wide.t2) / 2, (JAN_01 + FEB_01) / 2, 'centred on the candidate');
  // Without `centreOnCandidate` the clamp centres on the CURRENT range instead, which is what
  // keeps a zoom anchored where the user is looking.
  const anchored = model.limitInnerRange(JAN_01, FEB_01, false);
  assert.strictEqual(anchored.t2 - anchored.t1, tenDays);
  assert.strictEqual((anchored.t1 + anchored.t2) / 2, (JAN_01 + JAN_31) / 2);
  // A span below the minimum is grown, not rejected.
  settings.setOptions({ maxRange: 'auto', minScale: { units: 'day', value: 1 } });
  const narrow = model.limitInnerRange(JAN_05, JAN_05 + 10, true);
  assert.ok(narrow.t2 - narrow.t1 > 10, 'grown to the minimum');
  assert.strictEqual((narrow.t1 + narrow.t2) / 2, JAN_05 + 5, 'still centred');
}
{
  const { model } = createHarness();
  // The data spans Jan 5 to Jan 20 (the open interval's end), plus the exclusive +1 on t2.
  assert.deepStrictEqual(model.dataRange(), { t1: JAN_05, t2: JAN_20 + 1 });
  // A range entirely past the data is SHIFTED back onto it rather than clamped, which preserves
  // the span the caller asked for.
  const past = model.limitInnerRange(Date.UTC(2021, 0, 1), Date.UTC(2021, 0, 11), true);
  assert.strictEqual(past.t2 - past.t1, 10 * 864e5, 'span preserved');
  assert.strictEqual(past.t1, JAN_20 + 1, 'shifted back to the data end');
  const before = model.limitInnerRange(Date.UTC(2019, 0, 1), Date.UTC(2019, 0, 11), true);
  assert.strictEqual(before.t2, JAN_05, 'shifted forward to the data start');
}
{
  const { model, settings } = createHarness();
  // getSideLimits reports how far one slider edge may travel. In 'fixed' mode each side keeps a
  // 10% inset, so the sliders can never be dragged onto each other.
  const t1Limits = model.getSideLimits('t1');
  const t2Limits = model.getSideLimits('t2');
  assert.ok(t1Limits.min < t1Limits.max, 't1 has room to move');
  assert.ok(t2Limits.min < t2Limits.max, 't2 has room to move');
  // t1 may not pass the data end and t2 may not precede the data start.
  assert.ok(t1Limits.max <= model.dataRange().t2);
  assert.ok(t2Limits.min >= model.dataRange().t1);
  // The maximum span limit binds both sides symmetrically.
  assert.ok(t1Limits.min >= model.getInnerRange().t2 - 315576e7);
  assert.strictEqual(settings.options.sliders, 'fixed');
}

// --- the tick-rate ladder and the range limits ------------------------------------------------

/**
 * The width of the FIRST tick interval on a bar, in milliseconds. This is the only channel through
 * which the rate row the model picked is observable: `getTimeRate()` reports pixels-to-time and is
 * the same for every row.
 */
function firstTickWidth(model, barName) {
  let width;
  model.eachTick(barName, (t1, t2) => {
    width = t2 - t1;
    return true;
  });
  return width;
}

/** The narrowest span the size limits allow, read back through the clamp. */
function clampedMinSpan(model) {
  const limited = model.limitInnerRange(JAN_05, JAN_05 + 1, true);
  return limited.t2 - limited.t1;
}

/** The widest span the size limits allow. The candidate is two centuries, so the max always binds. */
function clampedMaxSpan(model) {
  const limited = model.limitInnerRange(Date.UTC(1900, 0, 1), Date.UTC(2100, 0, 1), true);
  return limited.t2 - limited.t1;
}

const SECOND = 1e3;
const MINUTE = 6e4;
const HOUR = 36e5;
const DAY = 864e5;
const WEEK = 6048e5;
const JANUARY = 31 * DAY;

{
  const { model } = createHarness({ load: false });
  // 30 days of selection padded to 60 days of view across 600px is 2.4 hours per pixel. At that
  // scale the ladder puts WEEKS on the minor bar and MONTHS on the major one. Without this the
  // whole rate search is unobserved: every row produces the same `timeRate`, and the suite's other
  // tick assertions only check that the intervals tile the range.
  assert.strictEqual(model.getTimeRate(), 2.4 * HOUR);
  assert.strictEqual(firstTickWidth(model, 'minor'), WEEK, 'weekly minor ticks at 2.4h/px');
  assert.strictEqual(firstTickWidth(model, 'major'), JANUARY, 'monthly major ticks (December: 31 days)');
  assert.strictEqual(firstTickWidth(model, 'histogram'), WEEK);
}
{
  const { model, settings } = createHarness({ load: false });
  // The rate search compares each row's `max` against `timeRate * fontSizeFactor()`: a bigger font
  // needs more pixels per label, so the SAME time range coarsens by a row. Doubling the font takes
  // the minor bar from weeks to months. Dropping the factor leaves it at weeks; dividing by it
  // refines to days, so this one fixture separates all three.
  settings.setOptions({ fontSize: 24 });
  model.setSize(600, 100);
  model.setInner(JAN_01, JAN_31);
  assert.strictEqual(model.fontSizeFactor(), 2);
  assert.strictEqual(firstTickWidth(model, 'minor'), JANUARY, 'a double-size font coarsens a row');
}
{
  const { model } = createHarness({ load: false });
  // LOAD-BEARING BOUNDARY: the search advances while `rates[i].max < timeRate * scale`, so a
  // timeRate landing EXACTLY on a row's `max` stops at that row. Row 3 has max 60 and 5-second
  // minor ticks; row 4 has 10-second ones. 18 seconds of selection padded to 36 seconds of view
  // across 600px is exactly 60 ms/px, so `<=` would hand back row 4 and every tick label on the
  // boundary would be one rung too coarse.
  model.setInner(JAN_05, JAN_05 + 18 * SECOND);
  assert.strictEqual(model.getTimeRate(), 60, 'exactly on row 3\'s max');
  assert.strictEqual(model.getInnerRange().t2 - model.getInnerRange().t1, 18 * SECOND,
    'the span survived the clamp, so the rate really is the boundary one');
  assert.strictEqual(firstTickWidth(model, 'minor'), 5 * SECOND);
  assert.strictEqual(firstTickWidth(model, 'major'), 15 * SECOND);
  assert.strictEqual(firstTickWidth(model, 'histogram'), SECOND);
}
{
  const { model } = createHarness({ load: false });
  // The histogram bucket is chosen SEPARATELY from the tick rows: after picking a row for the
  // labels, the search keeps walking back while the finer row's bucket would still be at least
  // `histogram.minwidth` (11) pixels wide. At 100px the labels sit on months while the buckets
  // stay weekly. `major`/`minor` are captured BEFORE that walk, which is why they do not follow.
  model.setSize(100, 100);
  model.setInner(JAN_01, JAN_31);
  assert.strictEqual(firstTickWidth(model, 'minor'), JANUARY, 'monthly labels at 100px');
  assert.strictEqual(firstTickWidth(model, 'histogram'), WEEK, 'weekly buckets under them');
}
{
  const { model } = createHarness();
  // Free sliders derive the view from the DATA rather than from the selection, which lands on a
  // different rung: daily labels over half-day buckets. A fixture where the histogram bucket
  // differs from the minor row is the only thing that distinguishes the coarsened row from the
  // captured one.
  model.setInner(JAN_01, JAN_31);
  const free = createHarness({ options: { sliders: 'free' } });
  free.model.setInner(JAN_01, JAN_31);
  assert.strictEqual(firstTickWidth(free.model, 'minor'), DAY);
  assert.strictEqual(firstTickWidth(free.model, 'histogram'), DAY / 2, 'buckets are finer than labels');
}
{
  // `minScale` sets a FLOOR on the rate ladder, and the floor is lifted by one rung: the chosen row
  // is always strictly finer than the floor. Snapping reports it, because the snap is done in whole
  // histogram buckets. A one-day floor snaps to day boundaries, a one-week floor to week
  // boundaries (Monday Dec 30 through Monday Jan 6).
  const day = createHarness({ options: { minScale: { units: 'day', value: 1 } } });
  assert.deepStrictEqual(day.model.fitHistogramBarsExactly({ t1: JAN_05 + 1234, t2: JAN_05 + 99999 }),
    { t1: JAN_05, t2: JAN_06 }, 'whole days');
  const week = createHarness({ options: { minScale: { units: 'week', value: 1 } } });
  assert.deepStrictEqual(week.model.fitHistogramBarsExactly({ t1: JAN_05 + 1234, t2: JAN_05 + 99999 }),
    { t1: Date.UTC(2019, 11, 30), t2: JAN_06 }, 'whole weeks');
  // The lift is applied when the chosen row is at OR BELOW the floor, not only below it. With free
  // sliders the view is derived from the data, and the row the scale search lands on for this
  // fixture IS the floor row — the one case where `<=` and `<` part company. Under `<` the bucket
  // stays a day and the snap loses its week alignment.
  const freeWeek = createHarness({ options: { sliders: 'free', minScale: { units: 'week', value: 1 } } });
  assert.deepStrictEqual(freeWeek.model.fitHistogramBarsExactly({ t1: JAN_05 + 1234, t2: JAN_05 + 99999 }),
    { t1: Date.UTC(2019, 11, 30), t2: JAN_06 }, 'whole weeks with free sliders too');
}
{
  const { model, settings } = createHarness();
  // THE SIZE LIMITS, read back through the clamp. `min` defaults to `baseRangeLimits.min` (3000ms)
  // and `max` to twice the data span; the extra 1 / 2 ms is the floor/ceil the clamp applies when
  // it re-centres. The loaded data spans Jan 5 to Jan 20 inclusive of the exclusive end.
  const dataSpan = model.dataRange().t2 - model.dataRange().t1;
  assert.strictEqual(dataSpan, 15 * DAY + 1);
  assert.strictEqual(clampedMinSpan(model), 3 * SECOND + 1);
  assert.strictEqual(clampedMaxSpan(model), 2 * (15 * DAY) + 2, 'auto max is twice the data span');
  // A `minScale` replaces the default minimum with a rate-derived one. In FIXED mode that is the
  // floor row's ms-per-pixel times the view width less the free-slider inset (600 / 1.2 = 500px),
  // so a one-day floor forbids zooming in past 100 hours.
  settings.setOptions({ minScale: { units: 'day', value: 1 } });
  assert.strictEqual(clampedMinSpan(model), 100 * HOUR + 1);
  // Three days floors it far higher, and the value is taken as an ABSOLUTE: -3 reads as 3.
  settings.setOptions({ minScale: { units: 'day', value: 3 } });
  const threeDays = clampedMinSpan(model);
  assert.strictEqual(threeDays, 2500000001);
  settings.options.minScale = { units: 'day', value: -3 };
  assert.strictEqual(clampedMinSpan(model), threeDays, 'the sign is discarded');
  // A non-finite value falls back to 1 of the given unit — the same answer as an explicit 1.
  settings.options.minScale = { units: 'day', value: NaN };
  assert.strictEqual(clampedMinSpan(model), 100 * HOUR + 1, 'NaN reads as one day');
  // A step coarser than every rung on the ladder falls off the end of the rate search, which
  // returns the second-from-last row rather than the last. The last row's `max` is Infinity, so
  // returning it instead makes the minimum unbounded.
  settings.options.minScale = { units: 'year', value: 1000 };
  assert.strictEqual(clampedMinSpan(model), 200000000000001);
  assert.ok(Number.isFinite(clampedMinSpan(model)), 'the fallback row must have a finite max');
}
{
  const { model, settings } = createHarness();
  // FREE sliders take a completely different minimum: the floor row's own tick interval, one rung
  // finer, in milliseconds — no pixels involved at all. So the floor unit reads straight out.
  const cases = [
    [{ units: 'day', value: 1 }, DAY],
    [{ units: 'hour', value: 2 }, 2 * HOUR],
    [{ units: 'week', value: 1 }, WEEK],
  ];
  settings.setOptions({ sliders: 'free' });
  cases.forEach(([minScale, expected]) => {
    settings.setOptions({ minScale });
    assert.strictEqual(clampedMinSpan(model), expected + 1, `free minimum for ${minScale.units}`);
  });
  // The default one-second floor gives a one-second minimum, NOT the 3000ms base limit: the free
  // branch replaces the rate multiplier with 1, so the minimum is the interval alone.
  settings.setOptions({ minScale: { units: 'sec', value: 1 } });
  assert.strictEqual(clampedMinSpan(model), SECOND + 1);
}
{
  const { model, settings } = createHarness();
  // With no `minScale` at all, `minRange` raises the base minimum — it is a MAXIMUM against the
  // base limit, so a `minRange` below 3000ms would be ignored rather than lowering the floor.
  // `setOptions` will not store a null `minScale`, so the live bag is written directly.
  settings.options.minScale = null;
  settings.options.minRange = 10 * DAY;
  assert.strictEqual(clampedMinSpan(model), 10 * DAY + 1);
  // ...and the auto maximum is then lifted to four times the minimum, because two data spans
  // (30 days) is less than 4 x 10 days.
  assert.strictEqual(clampedMaxSpan(model), 40 * DAY);
}
{
  // A single item has a one-millisecond data span, so twice it is nothing: the auto maximum falls
  // back to FOUR times the minimum. That factor is invisible whenever the data is wide.
  const buses = createRecordingBuses();
  const settings = createTimebarOptions();
  settings.setOptions({ minScale: { units: 'day', value: 1 } });
  const model = createTimebarModel(buses.events, buses.legacyEvents, settings, {
    buildHistogram,
    buildSmoothArea,
    inMainBarOrHistogram: () => true,
  });
  model.setSize(600, 100);
  model.setInner(JAN_01, JAN_31);
  model.load({ items: [{ id: 'solo', dt: JAN_05 }] });
  assert.strictEqual(clampedMinSpan(model), 100 * HOUR + 1);
  assert.strictEqual(clampedMaxSpan(model), 400 * HOUR, 'four times the minimum');
}
{
  const { model, settings } = createHarness();
  // An explicit `maxRange` overrides the auto maximum, and the minimum is then clamped to a
  // QUARTER of it — a one-hour maximum drags a one-day minimum down to fifteen minutes.
  settings.setOptions({ minScale: { units: 'day', value: 1 }, maxRange: { units: 'hour', value: 1 } });
  assert.strictEqual(clampedMaxSpan(model), HOUR);
  assert.strictEqual(clampedMinSpan(model), 15 * MINUTE + 1, 'a quarter of the maximum');
  // The maxRange value is an ABSOLUTE too, and its units multiply it.
  settings.options.minScale = null;
  settings.options.maxRange = { units: 'day', value: -4 };
  assert.strictEqual(clampedMaxSpan(model), 4 * DAY, 'the sign is discarded');
  // A non-finite value falls back to `baseRangeLimits.max`, which in milliseconds is the whole
  // supported span. Falling back to the MIN limit instead would cap every chart at 3 seconds.
  settings.options.maxRange = { units: 'milli', value: NaN };
  assert.strictEqual(clampedMaxSpan(model), settings.baseRangeLimits.max);
  assert.strictEqual(settings.baseRangeLimits.max, 315576e7);
}
{
  const { model } = createHarness({ load: false });
  // The item search is a lower bound over the WHOLE array, so a time past the last event must
  // resolve to `length`, not `length - 1`. Only an item that is itself the last event in the
  // sorted list can show this: `z` sits after every other event.
  model.load({ items: [...ITEMS, { id: 'z', dt: JAN_31 }] });
  assert.deepStrictEqual(model.getIds(JAN_31, FEB_01), ['z'], 'the final event is reachable');
  assert.deepStrictEqual(model.getIds(JAN_01, FEB_01).sort(), ['a', 'b', 'c', 'z']);
  // The incremental id counts walk the same search, so they lose the same event.
  model.setInner(JAN_01, FEB_01);
  assert.deepStrictEqual(model.getIdcounts(), { a: 1, b: 2, c: 1, z: 1 });
}
{
  const { model } = createHarness({ load: false });
  // Open-ended intervals put -Infinity and Infinity into the sorted event list, at the two ends.
  // `dataRange` has to skip past both, or the reported span is not a number at all.
  model.load({
    items: [
      { id: 'a', dt: JAN_05 },
      { id: 'fromOnly', dt: { dt1: JAN_06 } },
      { id: 'toOnly', dt: { dt2: JAN_09 } },
    ],
  });
  assert.deepStrictEqual(model.privateGetItems().map(item => item.t),
    [-Infinity, JAN_05, JAN_06, JAN_09, Infinity], 'the infinities are really there');
  assert.deepStrictEqual(model.dataRange(), { t1: JAN_05, t2: JAN_09 + 1 },
    'the span ignores the open ends');
}

// --- loading, merging, removing --------------------------------------------------------------
{
  const { model } = createHarness({ load: false });
  const limited = model.load({ items: ITEMS });
  // `load` returns the clamped inner range, which the controller then applies.
  assert.deepStrictEqual(limited, { t1: JAN_01, t2: JAN_31 });
  const items = model.privateGetItems();
  // Three records flatten into five events: two instants, two instants from the array form, and
  // ONE open interval which becomes a pair of events pointing at each other via `other`.
  assert.strictEqual(items.length, 5);
  assert.deepStrictEqual(items.map(item => item.id), ['a', 'b', 'c', 'b', 'c']);
  assert.deepStrictEqual(items.map(item => item.t), [JAN_05, JAN_06, JAN_07, JAN_09, JAN_20]);
  // Sorted by time. An instant has `t === other`; an interval start has `other > t`.
  items.forEach((item, index) => {
    if (index > 0) assert.ok(item.t >= items[index - 1].t, 'sorted ascending');
  });
  assert.strictEqual(items[0].other, items[0].t, 'an instant points at itself');
  assert.strictEqual(items[2].other, JAN_20, 'the interval start points at its end');
  assert.strictEqual(items[4].other, JAN_07, 'and the end points back at the start');
  // The per-date `v` array is applied positionally.
  assert.strictEqual(items[1].v, 2);
  assert.strictEqual(items[3].v, 3);
  assert.strictEqual(items[0].v, 1, 'a missing value defaults to 1');
  assert.ok(model.hasItems());
}
{
  const { model } = createHarness({ load: false });
  // Malformed input is rejected loudly, unlike the option store. All three messages are
  // `load:`-prefixed, which is how the caller distinguishes them from `mark:` failures.
  assert.throws(() => model.load({ items: [{ id: 'x', dt: 'not a date' }] }), /load: invalid date/);
  assert.throws(() => model.load({ items: [{ id: 'x', dt: JAN_05, v: ['two'] }] }), /must be numeric/);
  assert.throws(() => model.load({ items: [{ id: 'x', dt: {} }] }), /must have a dt1 or dt2/);
  assert.throws(() => model.load({ items: [{ id: 'x', dt: { dt1: JAN_20, dt2: JAN_05 } }] }), /must be after/);
  // Records without an id or without a dt are skipped silently rather than throwing.
  model.load({ items: [{ dt: JAN_05 }, { id: 'no-dt' }, 'garbage', null] });
  assert.strictEqual(model.privateGetItems().length, 0);
  assert.ok(!model.hasItems());
  assert.strictEqual(model.dataRange(), undefined, 'no data, no range');
}
{
  const { model } = createHarness();
  // A merge whose items all post-date the loaded set is a concat, not a re-sort — but the result
  // must be indistinguishable either way, so assert the ordering, not the branch.
  model.merge([{ id: 'd', dt: Date.UTC(2020, 0, 25) }]);
  assert.strictEqual(model.privateGetItems().length, 6);
  assert.strictEqual(model.dataRange().t2, Date.UTC(2020, 0, 25) + 1);
  // A merge that interleaves takes the sorted-merge path.
  model.merge([{ id: 'e', dt: JAN_06 }]);
  const times = model.privateGetItems().map(item => item.t);
  times.forEach((time, index) => {
    if (index > 0) assert.ok(time >= times[index - 1], 'still sorted after an interleaved merge');
  });
  // A merge that entirely precedes the data prepends.
  model.merge([{ id: 'f', dt: JAN_01 }]);
  assert.strictEqual(model.privateGetItems()[0].id, 'f');
  // An empty merge is a no-op, aggregates untouched.
  const before = model.privateGetItems().length;
  model.merge([]);
  assert.strictEqual(model.privateGetItems().length, before);
}
{
  const { model } = createHarness();
  // removeItem drops EVERY event carrying the id, so an open interval goes in one call.
  model.removeItem('c');
  assert.deepStrictEqual(model.privateGetItems().map(item => item.id), ['a', 'b', 'b']);
  assert.strictEqual(model.dataRange().t2, JAN_09 + 1, 'the data range shrinks with it');
  model.removeItem(['a', 'b']);
  assert.strictEqual(model.privateGetItems().length, 0);
  // Removing an unknown id is a no-op.
  assert.doesNotThrow(() => model.removeItem('nope'));
}
{
  const { model } = createHarness({ load: false });
  // Events at the SAME time are ordered by id, and by value within one id. Every other fixture has
  // distinct times, so the whole tie-break is unobserved there.
  model.load({
    items: [{ id: 'a', dt: [JAN_05, JAN_05], v: [5, 2] }, { id: 'B', dt: JAN_05 }, { id: 'a2', dt: JAN_05 }],
  });
  assert.deepStrictEqual(model.privateGetItems().map(item => [item.id, item.v]),
    [['B', 1], ['a', 2], ['a', 5], ['a2', 1]], 'id ascending, then value ascending');
}
{
  const { model } = createHarness({ load: false });
  // An interleaving merge of an IDENTICAL event collapses: the comparator returns 0 and both cursors
  // advance, so the duplicate is not doubled. Advancing only one cursor would emit it twice.
  model.load({ items: [{ id: 'a', dt: JAN_05 }] });
  model.merge([{ id: 'a', dt: JAN_05 }]);
  assert.strictEqual(model.privateGetItems().length, 1, 'an identical event is absorbed');
  // A same-id, same-time event with a DIFFERENT value is not identical, and is kept.
  model.merge([{ id: 'a', dt: JAN_05, v: 2 }]);
  assert.strictEqual(model.privateGetItems().length, 2);
}
{
  const { model } = createHarness();
  // `load` resets the derived state as well as the items: a selection and the marks are dropped,
  // and the id counts are rebuilt from scratch rather than added to.
  model.selection([{ index: 0, id: 'a' }]);
  model.mark([{ dt1: JAN_05, dt2: JAN_07 }]);
  model.load({ items: [{ id: 'x', dt: JAN_05 }] });
  assert.deepStrictEqual(model.selection(null), [], 'the selection is cleared');
  assert.deepStrictEqual(model.mark(null), [], 'the marks are cleared');
  assert.deepStrictEqual(model.getIdcounts(), { x: 1 }, 'counts rebuilt, not accumulated');
}

// --- id counts and lookups -------------------------------------------------------------------
{
  const { model } = createHarness();
  // The counts cover the INNER range. `b` contributes twice (two separate instants), `c` once.
  assert.deepStrictEqual(model.getIdcounts(), { a: 1, b: 2, c: 1 });
  // Narrowing the inner range walks the counts incrementally rather than rebuilding them; the
  // result must still match a from-scratch count.
  model.setInner(JAN_06, JAN_07);
  assert.deepStrictEqual(model.getIdcounts(), { a: 0, b: 1, c: 0 });
  model.setInner(JAN_01, JAN_31);
  assert.deepStrictEqual(model.getIdcounts(), { a: 1, b: 2, c: 1 }, 'and back again, exactly');
}
{
  const { model } = createHarness();
  // getIds walks the half-open span and includes intervals still open at its start.
  assert.deepStrictEqual(model.getIds(JAN_05, JAN_06).sort(), ['a']);
  assert.deepStrictEqual(model.getIds(JAN_01, JAN_31).sort(), ['a', 'b', 'c']);
  // Jan 10 - Jan 15 contains no events at all, but `c`'s interval is open across it.
  assert.deepStrictEqual(model.getIds(Date.UTC(2020, 0, 10), Date.UTC(2020, 0, 15)), ['c']);
  // Dates and timestamps are both accepted; both ends are required. A `Date`'s LOCAL calendar
  // fields are read as UTC, so `new Date(2020, 0, 5)` is JAN_05 in every host zone — passing
  // `new Date(JAN_05)` instead would shift the span by the host offset.
  assert.deepStrictEqual(model.getIds(new Date(2020, 0, 5), new Date(2020, 0, 6)), ['a']);
  assert.throws(() => model.getIds(JAN_05), /both dt1 and dt2/);
  assert.throws(() => model.getIds(null, JAN_06), /both dt1 and dt2/);
}
{
  const { model } = createHarness({ load: false });
  // The scan that finds intervals still open at the span start begins at item ZERO. Here the
  // FIRST event in the sorted list is the interval's own start, so skipping index 0 loses it
  // entirely. In the shared fixture the first event is an instant, which hides this.
  model.load({ items: [{ id: 'c', dt: { dt1: JAN_05, dt2: JAN_20 } }, { id: 'a', dt: JAN_09 }] });
  assert.deepStrictEqual(model.privateGetItems().map(item => item.id), ['c', 'a', 'c']);
  assert.deepStrictEqual(model.getIds(JAN_07, Date.UTC(2020, 0, 8)), ['c'],
    'an interval opened by the very first event is still open');
}
{
  const { model } = createHarness();
  // Narrowing the range from the LEFT past an interval's start. The incremental walk counts ENDS
  // when it moves t1 and STARTS when it moves t2; with the two swapped, `c`'s start would be
  // decremented here and the count would go to zero.
  model.setInner(JAN_09, JAN_20);
  assert.deepStrictEqual(model.getIdcounts(), { a: 0, b: 1, c: 1 },
    'c is still open across Jan 9 - Jan 20');
}
{
  const { model } = createHarness();
  // ...and narrowing from the RIGHT past the same interval's END. `b`'s last instant leaves the
  // range, `c` stays because its start is still inside.
  model.setInner(JAN_01, JAN_09);
  assert.deepStrictEqual(model.getIdcounts(), { a: 1, b: 1, c: 1 });
}
{
  const { model } = createHarness();
  // getRangeForIds spans the event times of the requested ids only.
  assert.deepStrictEqual(model.getRangeForIds('a'), { t1: JAN_05, t2: JAN_05 });
  assert.deepStrictEqual(model.getRangeForIds('b'), { t1: JAN_06, t2: JAN_09 });
  assert.deepStrictEqual(model.getRangeForIds(['a', 'c']), { t1: JAN_05, t2: JAN_20 });
  assert.strictEqual(model.getRangeForIds('unknown'), undefined);
  assert.strictEqual(model.getRangeForIds([]), undefined);
}

// --- ticks, snapping, aggregates -------------------------------------------------------------
{
  const { model } = createHarness();
  const majorTicks = [];
  model.eachTick('major', (t1, t2, x1, x2) => {
    majorTicks.push({ t1, t2, x1, x2 });
    return false;
  });
  assert.ok(majorTicks.length > 1, 'the outer range spans several major ticks');
  // Ticks tile the outer range with no gaps and no overlaps, and start on a truncated boundary.
  majorTicks.forEach((tick, index) => {
    assert.ok(tick.t2 > tick.t1, 'each tick has positive width');
    assert.strictEqual(tick.x1, model.ttox(tick.t1), 'x is derived from the same mapping');
    if (index > 0) assert.strictEqual(tick.t1, majorTicks[index - 1].t2, 'contiguous');
  });
  // The first tick starts on a TRUNCATED unit boundary, not at the range start: the view begins on
  // 17 December and the first monthly tick begins on 1 December. "covers the range start" alone is
  // satisfied by not truncating at all.
  assert.strictEqual(majorTicks[0].t1, Date.UTC(2019, 11, 1), 'truncated to the month');
  assert.ok(majorTicks[0].t1 <= model.getOuterRange().t1, 'the first tick covers the range start');
  assert.ok(majorTicks[majorTicks.length - 1].t2 > model.getOuterRange().t2, 'and the last covers the end');
  // The visitor can stop the walk by returning true — `findRange` relies on this.
  let visited = 0;
  model.eachTick('minor', () => {
    visited++;
    return true;
  });
  assert.strictEqual(visited, 1);
}
{
  // LOAD-BEARING BOUNDARY: the walk continues while the next tick STARTS AT OR BEFORE the range
  // end, so a tick beginning exactly on the end is still emitted. With no sliders the view is the
  // selection, and a Monday-to-Monday span puts a weekly tick boundary precisely on it.
  const { model } = createHarness({ load: false, options: { sliders: 'none' } });
  model.setInner(Date.UTC(2019, 11, 30), Date.UTC(2020, 0, 27));
  const starts = [];
  model.eachTick('minor', t1 => {
    starts.push(t1);
    return false;
  });
  assert.strictEqual(model.getOuterRange().t2, Date.UTC(2020, 0, 27), 'the view ends on a Monday');
  assert.strictEqual(starts[starts.length - 1], Date.UTC(2020, 0, 27),
    'a tick starting exactly on the range end is still visited');
}
{
  const { model } = createHarness();
  // findRange resolves a pixel to the tick interval containing it, on the bar implied by y.
  const found = model.findRange(300, 5);
  assert.strictEqual(found.bar, 'histogram', 'y=5 is above both scale bars');
  assert.ok(found.t1 <= model.xtot(300) && found.t2 > model.xtot(300), 'the interval contains the probe');
  // The bar can be forced, which is how the hovered-cell highlight picks the major row.
  assert.strictEqual(model.findRange(300, 5, 'major').bar, 'major');
  const major = model.findRange(300, 60);
  assert.strictEqual(major.bar, 'major');
  assert.ok(major.t2 - major.t1 >= found.t2 - found.t1, 'the major interval is never finer');
}
{
  const { model } = createHarness();
  // Snapping grows a range out to whole histogram buckets and is idempotent — that fixed point is
  // what stops the range creeping outward on every redraw.
  const snapped = model.fitHistogramBarsExactly({ t1: JAN_05 + 1234, t2: JAN_07 - 4321 });
  assert.ok(snapped.t1 <= JAN_05 + 1234 && snapped.t2 >= JAN_07 - 4321, 'only ever grows');
  assert.deepStrictEqual(model.fitHistogramBarsExactly(snapped), snapped, 'idempotent');
}
{
  const { model, settings } = createHarness();
  // forEachGroup visits the catch-all bucket even with no grouping configured: that single bucket
  // is what an ungrouped histogram is built from.
  const ungrouped = [];
  model.forEachGroup(totals => ungrouped.push(totals));
  assert.strictEqual(ungrouped.length, 1);
  assert.strictEqual(ungrouped[0].startTotals.length, 6, 'prefix sums are one longer than the items');
  assert.strictEqual(ungrouped[0].startTotals[0], 0, 'prefix sums start at zero');
  // With groups configured, each category gets its own bucket and the catch-all comes LAST — the
  // bar renderer relies on that order when it colours the top segment.
  settings.setOptions({ groups: { groupBy: 'kind', categories: ['x', 'y'] } });
  model.load({
    items: [
      { id: 'p', dt: JAN_05, d: { kind: 'x' } },
      { id: 'q', dt: JAN_06, d: { kind: 'y' } },
      { id: 'r', dt: JAN_07, d: { kind: 'z' } },
    ],
  });
  const grouped = [];
  model.forEachGroup(totals => grouped.push(totals));
  assert.strictEqual(grouped.length, 3, 'two categories plus the catch-all');
  // Each item lands in exactly one bucket: totals across the buckets sum to the item count.
  const finalTotals = grouped.map(totals => totals.startTotals[totals.startTotals.length - 1]);
  assert.deepStrictEqual(finalTotals, [1, 1, 1]);
  assert.strictEqual(finalTotals.reduce((sum, value) => sum + value), 3);
  // DISTINCT totals per bucket, so the visit ORDER is observable. With one item in each bucket the
  // three buckets are interchangeable and "the catch-all comes last" asserts nothing.
  model.load({
    items: [
      { id: 'p', dt: JAN_05, d: { kind: 'x' } },
      { id: 'p2', dt: JAN_06, d: { kind: 'x' } },
      { id: 'q', dt: JAN_07, d: { kind: 'y' } },
      { id: 'r', dt: JAN_09, d: { kind: 'z' } },
      { id: 'r2', dt: JAN_20, d: { kind: 'z' } },
      { id: 'r3', dt: Date.UTC(2020, 0, 21), d: { kind: 'z' } },
    ],
  });
  const uneven = [];
  model.forEachGroup(totals => uneven.push(totals.startTotals[totals.startTotals.length - 1]));
  assert.deepStrictEqual(uneven, [2, 1, 3], 'x, y, then the catch-all with the three z items');
}
{
  const { model, settings } = createHarness({ load: false });
  // Group buckets carry TWO prefix-sum arrays, and they only differ once an INTERVAL is involved:
  // its start counts in `startTotals` and its end in `endTotals`, at different item indices. Every
  // other grouped fixture here is made of instants, for which the two arrays are identical and the
  // end accumulator is indistinguishable from the start one.
  settings.setOptions({ groups: { groupBy: 'kind', categories: ['x', 'y'] } });
  model.load({
    items: [
      { id: 'p', dt: { dt1: JAN_05, dt2: JAN_20 }, d: { kind: 'x' } },
      { id: 'q', dt: JAN_06, d: { kind: 'y' } },
      // No `d` at all: the category test has to tolerate that rather than index into it.
      { id: 'r', dt: JAN_07 },
    ],
  });
  const buckets = [];
  model.forEachGroup(totals => buckets.push([totals.startTotals, totals.endTotals]));
  assert.strictEqual(buckets.length, 3);
  // Items sorted: p-start (Jan 5), q (Jan 6), r (Jan 7), p-end (Jan 20).
  assert.deepStrictEqual(buckets[0], [[0, 1, 1, 1, 1], [0, 0, 0, 0, 1]], 'x: start at index 0, end at 3');
  assert.deepStrictEqual(buckets[1], [[0, 0, 1, 1, 1], [0, 0, 1, 1, 1]], 'y is an instant: identical');
  assert.deepStrictEqual(buckets[2], [[0, 0, 0, 1, 1], [0, 0, 0, 1, 1]], 'the undatad item falls through');
}
{
  const { model } = createHarness({ load: false });
  // Items lying BEFORE the inner range start contribute +1 as a start and -1 as an end, which for
  // an instant cancels out to nothing. The load below happens with the range already advanced past
  // three events, which is the only way to reach that subtraction.
  model.setInner(JAN_09, JAN_31);
  model.load({ items: ITEMS });
  assert.deepStrictEqual(model.getIdcounts(), { c: 1, b: 1 },
    'a and b\'s first instant cancel; c is open across the range');
}
{
  const { model, settings } = createHarness({ load: false });
  // Grouping needs BOTH a `groupBy` key and a category list. With only one of them set there is no
  // grouping at all and every item falls into the catch-all — the `||` in the guard is what makes
  // that so. Treating a half-configured `groups` as grouped walks a null category list.
  settings.setOptions({ groups: { groupBy: 'kind' } });
  assert.strictEqual(settings.options.groups.categories, null, 'only half configured');
  assert.doesNotThrow(() => model.load({ items: [{ id: 'p', dt: JAN_05, d: { kind: 'x' } }] }));
  const buckets = [];
  model.forEachGroup(totals => buckets.push(totals));
  assert.strictEqual(buckets.length, 1, 'the catch-all only');
  assert.strictEqual(buckets[0].startTotals[buckets[0].startTotals.length - 1], 1);
}
{
  const { model, settings } = createHarness();
  // forEachSelection always visits exactly `maxNumber` slots, hole or not, so the drawing code can
  // index `selvalues` by slot without a bounds check.
  const visits = [];
  model.forEachSelection((selection, index) => visits.push([selection, index]));
  assert.strictEqual(visits.length, settings.selection.maxNumber);
  assert.deepStrictEqual(visits.map(visit => visit[1]), [0, 1, 2]);
  visits.forEach(visit => assert.strictEqual(visit[0], undefined, 'empty before any selection'));
  // A selection fills its slot, gets a colour, and reports its ids back.
  const applied = model.selection([{ index: 1, id: ['a', 'b'] }]);
  assert.deepStrictEqual(applied[1].sort(), ['a', 'b']);
  assert.strictEqual(typeof settings.selection.colour1, 'string', 'the slot gets a default colour');
  const filled = [];
  model.forEachSelection(selection => filled.push(!!selection));
  assert.deepStrictEqual(filled, [false, true, false]);
  // A supplied colour is honoured; an unparseable one falls back to the default.
  model.selection([{ index: 0, id: 'a', c: 'rgb(1, 2, 3)' }]);
  assert.strictEqual(settings.selection.colour0, 'rgb(1, 2, 3)');
  model.selection([{ index: 2, id: 'a', c: 'not-a-colour' }]);
  assert.strictEqual(settings.selection.colour2, 'rgb(178, 38, 9)');
  // An empty array clears every slot.
  assert.deepStrictEqual(model.selection([]), [], 'cleared');
}
{
  const { model } = createHarness();
  // A selection carries PREFIX SUMS the histogram reads by item index: one entry per item plus a
  // final total. `a` is an instant, so it counts at BOTH ends (`t <= other` and `t >= other` are
  // both true of it); `c` is an interval, so its start counts once and its end counts once. Both
  // totals therefore come to 2. Strict comparisons at either end would drop the instant.
  model.selection([{ index: 0, id: ['a', 'c'] }]);
  const totals = [];
  model.forEachSelection(selection => totals.push(selection));
  assert.strictEqual(totals[0].startTotals.length, 6, 'one per item plus the final total');
  assert.strictEqual(totals[0].startTotals[5], 2, 'the instant and the interval START');
  assert.strictEqual(totals[0].endTotals[5], 2, 'the instant and the interval END');
  assert.strictEqual(totals[0].startTotals[0], 0, 'prefix sums start at zero');
  // The slot index is bounded STRICTLY by `maxNumber`, so slot 3 does not exist. It is dropped
  // silently rather than growing the slot array.
  assert.deepStrictEqual(model.selection([{ index: 3, id: 'a' }]), [['a', 'c']],
    'slot 3 is out of range and changes nothing');
  // A descriptor with a slot but NO id is skipped entirely — it is not a clear. Only an explicitly
  // EMPTY id list clears a slot, which is what the `&&` in the guard buys.
  assert.deepStrictEqual(model.selection([{ index: 0 }]), [['a', 'c']], 'no id, no change');
  assert.deepStrictEqual(model.selection([{ index: 0, id: [] }]), [null], 'an empty id list clears');
}
{
  const { model } = createHarness();
  // Marks are cloned in, so the caller cannot mutate the model's copy afterwards.
  const source = [{ dt1: JAN_05, dt2: JAN_07 }];
  const stored = model.mark(source);
  assert.deepStrictEqual(stored, source);
  assert.notStrictEqual(stored[0], source[0], 'deep-cloned');
  source[0].dt2 = JAN_20;
  assert.strictEqual(model.mark(null)[0].dt2, JAN_07, 'null is a getter, not a clear');
  // An empty array IS the clear.
  assert.deepStrictEqual(model.mark([]), []);
  // Half-open marks are accepted; a reversed one is rejected with a `mark:`-prefixed error.
  assert.deepStrictEqual(model.mark([{ dt1: JAN_05 }]), [{ dt1: JAN_05 }]);
  // A mark open at the START is accepted too. The missing dt1 stands in as -Infinity, so the
  // ordering check still passes; standing in as +Infinity would reject every such mark.
  assert.deepStrictEqual(model.mark([{ dt2: JAN_07 }]), [{ dt2: JAN_07 }]);
  assert.throws(() => model.mark([{ dt1: JAN_20, dt2: JAN_05 }]), /mark: TimePeriod dt2 time/);
  assert.throws(() => model.mark([{}]), /must have a dt1 or dt2/);
  // A bare instant is stored as-is, not wrapped.
  assert.deepStrictEqual(model.mark([JAN_05]), [JAN_05]);
}
{
  const { model, modern } = createHarness();
  // The histogram and smooth-area caches are lazy and are invalidated by a range change.
  const first = model.getHistogram();
  assert.strictEqual(model.getHistogram(), first, 'the same object is handed back');
  assert.ok(first.count > 0);
  assert.strictEqual(first.bars.length, first.count + 1, 'one bar past the end, as built');
  assert.ok(first.maxvalue > 0, 'the loaded items produce a non-zero max');
  const area = model.getSmoothArea();
  assert.strictEqual(area.bars.length, area.count + 1);
  // Every range change asks for a redraw; that is the only channel the model has to the scheduler.
  const redrawsBefore = modern.filter(entry => entry[0] === 'redraw').length;
  // The cache object is reused across rebuilds, so a snapshot has to be taken by value.
  const snapshot = first.bars.map(bar => bar.x);
  model.setInner(JAN_05, JAN_07);
  assert.ok(modern.filter(entry => entry[0] === 'redraw').length > redrawsBefore);
  assert.notDeepStrictEqual(model.getHistogram().bars.map(bar => bar.x), snapshot,
    'rebuilt after the range moved');
}
{
  const { model, modern, legacy } = createHarness();
  // `change` is throttled and de-duplicated on the range, so a repeat with an unmoved range is
  // silent. Both buses see it, the legacy one with no arguments beyond the name.
  // The notification is THROTTLED at 250ms as well as de-duplicated, and the throttle defers the
  // second call rather than dropping it. A back-to-back pair therefore proves nothing about the
  // de-duplication: the throttle alone accounts for the single event. Every repeat below waits the
  // throttle out first, so what is being observed really is the range comparison.
  const changeCount = () => modern.filter(entry => entry[0] === 'change').length;
  const settle = () => new Promise(resolve => { setTimeout(resolve, 300); });
  model.setInner(JAN_06, JAN_09);
  model.triggerTimeBarChanged('range');
  const changes = modern.filter(entry => entry[0] === 'change');
  assert.strictEqual(changes.length, 1);
  assert.deepStrictEqual(changes[0][1], { type: 'range' });
  assert.deepStrictEqual(legacy.filter(args => args[0] === 'change'), [['change']]);
  await settle();
  model.triggerTimeBarChanged('range');
  await settle();
  assert.strictEqual(changeCount(), 1, 'same range, no repeat — and the throttle is not the reason');
  // ONE end moving is enough: the comparison is an OR over the two ends. `setInnerRangeSide` writes
  // t2 straight through, leaving t1 exactly where the last notification recorded it.
  const before = { ...model.getInnerRange() };
  model.setInnerRangeSide('t2', JAN_20);
  assert.strictEqual(model.getInnerRange().t1, before.t1, 'only t2 moved');
  model.triggerTimeBarChanged('zoom');
  await settle();
  assert.strictEqual(changeCount(), 2, 'a single moved end is still a change');
  // ...and the type the caller passed is the type the listener sees.
  assert.deepStrictEqual(modern.filter(entry => entry[0] === 'change')[1][1], { type: 'zoom' });
}
{
  const { model } = createHarness();
  // offsetRanges shifts the selection and reports whether anything actually moved. `keepStart`
  // holds t1 still, which is how the extend-while-playing mode grows the range.
  const before = { ...model.getInnerRange() };
  assert.strictEqual(model.offsetRanges(864e5, false), true);
  assert.strictEqual(model.getInnerRange().t1, before.t1 + 864e5);
  assert.strictEqual(model.getInnerRange().t2 - model.getInnerRange().t1, before.t2 - before.t1,
    'a plain offset preserves the span');
  const shifted = { ...model.getInnerRange() };
  model.offsetRanges(864e5, true);
  // DEFECT (pinned, not fixed): `keepStart` does not truly pin t1. The grown span exceeds the
  // auto max (twice the data span), so `limitInnerRange` re-centres it and nudges t1 by the
  // floor/ceil rounding — one millisecond here. Only the intent is asserted.
  assert.ok(Math.abs(model.getInnerRange().t1 - shifted.t1) <= 1, 'keepStart holds t1 to within the rounding');
  assert.ok(model.getInnerRange().t2 > shifted.t2, 'and grows the span');
  // A zero offset changes nothing and says so.
  assert.strictEqual(model.offsetRanges(0, false), false);
}
{
  // With a generous maximum the clamp does not intervene, so `keepStart` pins t1 EXACTLY and only
  // t2 moves. That is the case that shows the "did anything move" report is an OR over the two
  // ends: an AND would call a one-ended growth no movement at all.
  const { model } = createHarness({ options: { maxRange: { units: 'day', value: 100 } } });
  const before = { ...model.getInnerRange() };
  assert.strictEqual(model.offsetRanges(DAY, true), true);
  assert.strictEqual(model.getInnerRange().t1, before.t1, 't1 exactly pinned');
  assert.strictEqual(model.getInnerRange().t2, before.t2 + DAY, 'only t2 moved');
}
{
  const { model } = createHarness({ options: { maxRange: { units: 'day', value: 10 } } });
  // `setInner` applies the clamp before it stores anything: the stored range is the LIMITED one,
  // not the candidate. Every other setInner fixture passes a range the clamp leaves alone.
  model.setInner(JAN_01, FEB_01);
  const inner = model.getInnerRange();
  assert.strictEqual(inner.t2 - inner.t1, 10 * DAY, 'stored clamped, not as asked');
  assert.notStrictEqual(inner.t1, JAN_01);
}
{
  const { model, modern } = createHarness();
  // Dragging the range off the END of the data reports BOTH an `end` of data and, because the clamp
  // has nowhere further to go, an `end` of range. Pushing it off the START reports `start`/range.
  // Nothing here fired a range-typed boundary event before, so the two comparisons that separate
  // "moved outward" from "moved inward" were unobserved.
  modern.length = 0;
  model.setInner(Date.UTC(2018, 0, 1), Date.UTC(2018, 0, 11));
  assert.deepStrictEqual(modern.filter(entry => entry[0] !== 'redraw'), [['start', { type: 'range' }]]);
  modern.length = 0;
  model.setInner(Date.UTC(2022, 0, 1), Date.UTC(2022, 0, 11));
  assert.deepStrictEqual(modern.filter(entry => entry[0] !== 'redraw'),
    [['end', { type: 'data' }], ['end', { type: 'range' }]]);
}
{
  // With NO items loaded the boundary block is skipped entirely — there is no data to have reached
  // the end of. The guard is an AND over the data range and both range ends; as an OR, a data-less
  // bar would announce that it had hit both ends of nothing.
  const buses = createRecordingBuses();
  const bare = createTimebarModel(buses.events, buses.legacyEvents, createTimebarOptions(), {
    buildHistogram,
    buildSmoothArea,
    inMainBarOrHistogram: () => true,
  });
  bare.setSize(600, 100);
  bare.setInner(JAN_01, JAN_31);
  buses.modern.length = 0;
  bare.setInner(Date.UTC(1900, 0, 1), Date.UTC(2100, 0, 1));
  assert.deepStrictEqual(buses.modern.filter(entry => entry[0] !== 'redraw'), [],
    'no data, no boundary events');
}
{
  // The visible range under FREE sliders is derived from the data, and derived twice over: a data
  // span narrower than the minimum is widened first, then grown out to whole histogram buckets,
  // then padded by a fifth either side. A single item is the case that exercises the widening.
  const solo = createHarness({ load: false, options: { sliders: 'free' } });
  solo.model.load({ items: [{ id: 'solo', dt: JAN_05 }] });
  solo.model.setInner(JAN_01, JAN_31);
  assert.deepStrictEqual(solo.model.dataRange(), { t1: JAN_05, t2: JAN_05 + 1 }, 'a 1ms data span');
  assert.deepStrictEqual(solo.model.getOuterRange(), { t1: JAN_05 - 1400, t2: JAN_05 + 1400 },
    'widened to the minimum, snapped to buckets, then padded');
  // A data span wider than the minimum is snapped and padded but not widened.
  const wide = createHarness({ options: { sliders: 'free' } });
  wide.model.setInner(JAN_01, JAN_31);
  assert.deepStrictEqual(wide.model.getOuterRange(),
    { t1: 1577914560000, t2: 1579789440000 }, 'Jan 1 - Jan 24 padded by a fifth of the snapped span');
}
{
  // The two lazy caches must actually LATCH. Identity alone cannot show that: the cache object is
  // reused across rebuilds, so `getHistogram() === getHistogram()` holds whether or not the dirty
  // flag was cleared. Counting builder calls is the only way to see it.
  const buses = createRecordingBuses();
  let histogramBuilds = 0;
  let areaBuilds = 0;
  const model = createTimebarModel(buses.events, buses.legacyEvents, createTimebarOptions(), {
    buildHistogram: (...args) => {
      histogramBuilds++;
      return buildHistogram(...args);
    },
    buildSmoothArea: (...args) => {
      areaBuilds++;
      return buildSmoothArea(...args);
    },
    inMainBarOrHistogram: () => true,
  });
  model.setSize(600, 100);
  model.setInner(JAN_01, JAN_31);
  model.load({ items: ITEMS });
  model.getHistogram();
  model.getSmoothArea();
  assert.strictEqual(histogramBuilds, 1);
  assert.strictEqual(areaBuilds, 1);
  model.getHistogram();
  model.getHistogram();
  model.getSmoothArea();
  assert.strictEqual(histogramBuilds, 1, 'the histogram is built once until the range moves');
  assert.strictEqual(areaBuilds, 1, 'and so is the smooth area');
  // A range change invalidates both.
  model.setInner(JAN_05, JAN_07);
  model.getHistogram();
  model.getSmoothArea();
  assert.strictEqual(histogramBuilds, 2);
  assert.strictEqual(areaBuilds, 2);
}
{
  const { model } = createHarness();
  // setInnerRangeSide moves one edge without going through the clamp, and fires the boundary
  // events. Dragging t2 out to the data end reports `end`.
  const buses = createRecordingBuses();
  const settings = createTimebarOptions();
  const solo = createTimebarModel(buses.events, buses.legacyEvents, settings, {
    buildHistogram,
    buildSmoothArea,
    inMainBarOrHistogram: () => true,
  });
  solo.setSize(600, 100);
  solo.setInner(JAN_05, JAN_07);
  solo.load({ items: ITEMS });
  solo.setInnerRangeSide('t2', JAN_31);
  assert.strictEqual(solo.getInnerRange().t2, JAN_31, 'written straight through');
  assert.deepStrictEqual(buses.modern.filter(entry => entry[0] === 'end'), [['end', { type: 'data' }]]);
  assert.ok(buses.legacy.some(args => args[0] === 'end' && args[1] === 'data'));
  assert.strictEqual(model.getInnerRange().t2, JAN_31, 'the shared harness is untouched');
  // ...and an edge that stops SHORT of the data end reports nothing. Without a negative case the
  // whole guard could be `range && ...` and still look right.
  buses.modern.length = 0;
  solo.setInnerRangeSide('t2', JAN_09);
  assert.deepStrictEqual(buses.modern.filter(entry => entry[0] === 'end'), [],
    'an edge inside the data is not the end of it');
}
{
  // The MIRROR case: dragging t1 out to the data start reports `start`. The suite only ever
  // exercised `end`, which left every comparison in `fireStartIfReached` unobserved.
  const buses = createRecordingBuses();
  const solo = createTimebarModel(buses.events, buses.legacyEvents, createTimebarOptions(), {
    buildHistogram,
    buildSmoothArea,
    inMainBarOrHistogram: () => true,
  });
  solo.setSize(600, 100);
  solo.setInner(JAN_09, JAN_20);
  solo.load({ items: ITEMS });
  // The selection starts INSIDE the data (Jan 9 > Jan 5), which is what the `>=` on the current
  // edge requires; dragging t1 out to Jan 1 crosses the data start.
  assert.strictEqual(solo.dataRange().t1, JAN_05);
  assert.ok(solo.getInnerRange().t1 > JAN_05, 'the current edge is inside the data');
  buses.modern.length = 0;
  buses.legacy.length = 0;
  solo.setInnerRangeSide('t1', JAN_01);
  assert.deepStrictEqual(buses.modern.filter(entry => entry[0] === 'start'), [['start', { type: 'data' }]]);
  assert.ok(buses.legacy.some(args => args[0] === 'start' && args[1] === 'data'));
  assert.strictEqual(solo.getInnerRange().t1, JAN_01, 'written straight through');
  // An edge that stops short of the data start is silent.
  buses.modern.length = 0;
  solo.setInnerRangeSide('t1', JAN_07);
  assert.deepStrictEqual(buses.modern.filter(entry => entry[0] === 'start'), [],
    'an edge inside the data is not the start of it');
}
{
  // The two erased seams must stay loud rather than silently doing nothing.
  const buses = createRecordingBuses();
  const bare = createTimebarModel(buses.events, buses.legacyEvents, createTimebarOptions(), {});
  assert.throws(() => bare.inMainBarOrHistogram(1, 1), /inMainBarOrHistogram.*erased/s);
  bare.setSize(600, 100);
  assert.throws(() => bare.updateOptions({}, {}), /applyOptionUpdates.*erased/s);
  // The injected versions are used, and `updateOptions` returns the seam's result.
  const { model } = createHarness({ load: false });
  assert.strictEqual(model.inMainBarOrHistogram(10, 10), true);
  assert.strictEqual(model.inMainBarOrHistogram(10, 60), false, 'the scale bars are not the histogram');
  assert.strictEqual(model.updateOptions({}, {}), 'applied');
}
{
  const { model, settings } = createHarness({ load: false });
  // `updateOptions` recomputes the layout ITSELF, before delegating the rest to the seam. That is
  // what makes a font change take effect without a resize; elsewhere the suite always calls
  // `setSize` afterwards, which would hide a missing recompute.
  const before = model.getBounds().bars.major.y1;
  settings.setOptions({ fontSize: 24 });
  assert.strictEqual(model.getBounds().bars.major.y1, before, 'not yet applied');
  model.updateOptions({}, {});
  assert.strictEqual(model.getBounds().bars.major.y1, 100 - 30 - 19 * 2, 'recomputed in place');
}

/* ========================================================= timebarController */

/**
 * A controller over the harness model. No canvas is attached, so this exercises the range /
 * zoom / playback arithmetic and the facade shape — LIMITATION: `draw`, `privateInit`,
 * `setContainer` and `hittest` all need a real canvas and a shadow-canvas render source, and are
 * not reachable from here.
 */
function createControllerHarness(harnessOptions) {
  const harness = createHarness(harnessOptions);
  const controller = createTimebarController(
    harness.events,
    harness.legacyEvents,
    harness.model,
    createTimeBarDrawing(IMAGE_STORE),
    harness.settings,
    IMAGE_STORE,
    { applyZoomStep: (...args) => args, getWidgets: () => 'widgets' },
  );
  return { ...harness, controller };
}

{
  const { controller, settings } = createControllerHarness();
  // The facade hands out the LIVE settings object, which is how the pointer handlers reach the
  // slider mode without a second reference.
  assert.strictEqual(controller.getConfig(), settings);
  assert.strictEqual(controller.isPlaying(), false);
  assert.strictEqual(controller.isPlayingExtend(), false);
  assert.strictEqual(controller.isPlayingFixed(), false, 'not playing at all yet');
  assert.strictEqual(controller.getActiveDragger(), null);
  assert.strictEqual(controller.selectionRegExp(), TIMEBAR_LINE_ID_PATTERN);
  // The two image tables are theme pairs over the same eight buttons.
  const light = controller.imageNames();
  const dark = controller.imageNamesDM();
  assert.deepStrictEqual(Object.keys(light), Object.keys(dark));
  assert.strictEqual(Object.keys(light).length, 8);
  assert.strictEqual(light.play, 'TBPlay.png');
  assert.strictEqual(dark.play, 'TBPlayDM.png');
  Object.keys(light).forEach(name => {
    assert.strictEqual(dark[name], light[name].replace('.png', 'DM.png'), `${name} pairs up`);
  });
  // The injected seams are used verbatim.
  assert.strictEqual(controller.getWidgets(), 'widgets');
}
{
  // The unsupplied seams must throw rather than no-op: the artifact preserves only the direction
  // sign of zoomIn/zoomOut, so a silent default would zoom by an invented amount.
  const harness = createHarness();
  const bare = createTimebarController(
    harness.events, harness.legacyEvents, harness.model,
    createTimeBarDrawing(IMAGE_STORE), harness.settings, IMAGE_STORE,
  );
  assert.throws(() => bare.getWidgets(), /getWidgets.*erased/s);
  assert.throws(() => bare.doClickAction('_tbzoomin'), /applyZoomStep.*erased/s);
}
{
  const { controller, model } = createControllerHarness();
  // ZONE-INDEPENDENT: the getter hands out `Date`s whose LOCAL fields spell the UTC instant the
  // model holds. Asserted relationally, never against a fixed instant.
  const { dt1, dt2 } = controller.range();
  const inner = model.getInnerRange();
  [[dt1, inner.t1], [dt2, inner.t2]].forEach(([date, timestamp]) => {
    const source = new Date(timestamp);
    assert.strictEqual(date.getFullYear(), source.getUTCFullYear());
    assert.strictEqual(date.getMonth(), source.getUTCMonth());
    assert.strictEqual(date.getDate(), source.getUTCDate());
    assert.strictEqual(date.getHours(), source.getUTCHours());
    assert.strictEqual(date.getMinutes(), source.getUTCMinutes());
    assert.strictEqual(date.getMilliseconds(), source.getUTCMilliseconds());
  });
  // The getter is selected by `arguments.length === 0`, so the round trip through the setter form
  // reproduces the same instants regardless of the host zone.
  controller.range(dt1, dt2, { animate: false });
  assert.deepStrictEqual(model.getInnerRange(), inner);
}
{
  const { controller } = createControllerHarness();
  // Both ends are required, and both must be a valid Date or an INTEGER timestamp.
  assert.throws(() => controller.range(JAN_01), /both dt1 and dt2/);
  assert.throws(() => controller.range(JAN_01, null), /both dt1 and dt2/);
  assert.throws(() => controller.range('2020-01-01', JAN_31), /must be dates, timestamps/);
  assert.throws(() => controller.range(JAN_01 + 0.5, JAN_31), /must be dates, timestamps/);
  assert.throws(() => controller.range(new Date(NaN), JAN_31), /must be dates, timestamps/);
  // Passing an explicit undefined still takes the SETTER path, because the test is on
  // `arguments.length`, not on the value.
  assert.throws(() => controller.range(undefined, undefined), /both dt1 and dt2/);
}
{
  const { controller, model } = createControllerHarness();
  // The setter clamps through the model, so a span past the limits comes back reduced rather than
  // being applied as given.
  controller.range(JAN_05, JAN_07, { animate: false });
  const applied = model.getInnerRange();
  assert.ok(applied.t1 <= JAN_05 && applied.t2 >= JAN_07, 'the requested span is covered');
  // The setter returns undefined; only the zero-argument form answers with a range.
  assert.strictEqual(controller.range(JAN_05, JAN_07, { animate: false }), undefined);
  assert.ok(controller.range().dt1 instanceof Date);
  // midSlidersTime is the plain midpoint and is the anchor a keyboard or button zoom uses.
  assert.strictEqual(controller.midSlidersTime(), (applied.t1 + applied.t2) / 2);
}
{
  const { controller, model } = createControllerHarness();
  model.setInner(JAN_01, JAN_31);
  const before = { ...model.getInnerRange() };
  const span = before.t2 - before.t1;
  // A positive direction sign zooms IN, which shrinks the span by the ratio. Anchored on the
  // midpoint, both edges move inward by the same amount.
  controller.zoomOnTimeSlot(1, controller.midSlidersTime(), 0.5, { animate: false });
  const zoomedIn = model.getInnerRange();
  assert.ok(zoomedIn.t2 - zoomedIn.t1 < span, 'zoomed in');
  assert.ok(Math.abs((zoomedIn.t1 + zoomedIn.t2) / 2 - (before.t1 + before.t2) / 2) <= 1,
    'the anchor stays put, to the rounding');
  // A negative sign zooms out by the reciprocal, so it undoes the step.
  controller.zoomOnTimeSlot(-1, controller.midSlidersTime(), 0.5, { animate: false });
  const zoomedOut = model.getInnerRange();
  assert.ok(Math.abs(zoomedOut.t2 - zoomedOut.t1 - span) <= 2, 'back to the original span');
  // Anchoring on t1 pins the left edge instead of the centre.
  model.setInner(JAN_01, JAN_31);
  controller.zoomOnTimeSlot(1, model.getInnerRange().t1, 0.5, { animate: false });
  assert.strictEqual(model.getInnerRange().t1, before.t1, 'the anchored edge does not move');
  assert.ok(model.getInnerRange().t2 < before.t2);
}
{
  const { controller, model, settings, modern } = createControllerHarness();
  // Playback state is the controller's, and `playingExtend` lives on the shared settings so the
  // model can consult it when deciding whether to fire boundary events.
  controller.play();
  assert.strictEqual(controller.isPlaying(), true);
  assert.strictEqual(controller.isPlayingFixed(), true);
  assert.strictEqual(controller.isPlayingExtend(), false);
  controller.pause();
  assert.strictEqual(controller.isPlaying(), false);
  controller.play({ extend: true });
  assert.strictEqual(settings.playingExtend, true);
  assert.strictEqual(controller.isPlayingExtend(), true);
  assert.strictEqual(controller.isPlayingFixed(), false);
  controller.pause();
  // The click actions route to the same playback entry points.
  controller.doClickAction('_tbplay');
  assert.strictEqual(controller.isPlaying(), true);
  assert.strictEqual(settings.playingExtend, false, '_tbplay clears extend');
  controller.doClickAction('_tbpause');
  assert.strictEqual(controller.isPlaying(), false);
  controller.doClickAction('_tbplayextend');
  assert.strictEqual(settings.playingExtend, true, '_tbplayextend sets it');
  controller.pause();
  // An unknown id is silently ignored rather than throwing — the id set is a membership test.
  assert.doesNotThrow(() => controller.doClickAction('_tbnothing'));
  assert.ok(modern.length > 0, 'the buses saw the playback traffic');
  assert.ok(model.getInnerRange().t1 <= model.getInnerRange().t2);
}
{
  const { controller, model } = createControllerHarness();
  // `_tbfit` fits the range to the data and snaps it to whole histogram bars.
  model.setInner(JAN_01, JAN_31);
  controller.doClickAction('_tbfit');
  const fitted = model.getInnerRange();
  const data = model.dataRange();
  assert.ok(fitted.t1 <= data.t1 && fitted.t2 >= data.t2, 'the data is inside the fitted range');
  // With no data at all the fit is a no-op rather than an error.
  const empty = createControllerHarness({ load: false });
  assert.doesNotThrow(() => empty.controller.doClickAction('_tbfit'));
}
{
  const { controller, model } = createControllerHarness();
  // A drag only starts for a draggable id. Anything else leaves the dragger unset, which is what
  // makes the pointer handlers' `getActiveDragger()` guard meaningful.
  controller.createDragger({ id: null, x: 10, y: 10 });
  assert.strictEqual(controller.getActiveDragger(), null);
  controller.createDragger({ id: '_tbunknown', x: 10, y: 10 });
  assert.strictEqual(controller.getActiveDragger(), null, 'no factory, no dragger');
  // The histogram body IS draggable: it pans the range, so its drag type is the hand.
  controller.createDragger({ id: '_tbBar', x: 10, y: 10 });
  const dragger = controller.getActiveDragger();
  assert.strictEqual(dragger.type, 'hand');
  assert.strictEqual(typeof dragger.dragMove, 'function');
  assert.strictEqual(typeof dragger.endDrag, 'function');
  controller.stopDrag();
  assert.strictEqual(controller.getActiveDragger(), null, 'stopDrag clears it');
  // `stopDrag` with no drag in flight is a no-op rather than an error.
  assert.doesNotThrow(() => controller.stopDrag());
  assert.ok(model.hasItems());
}

/* =========================================================== timebarPointer */

/**
 * A double for the whole `TimeBarInputContext`. Every controller and model member the handlers
 * touch is recorded, so a handler can be asserted by the calls it makes.
 */
function createPointerContext(overrides = {}) {
  const calls = [];
  const record = (name, result) => (...args) => {
    calls.push([name, ...args]);
    return typeof result === 'function' ? result(...args) : result;
  };
  const state = {
    activeDragger: null,
    prevented: false,
    legacyConsumed: false,
    sliders: 'fixed',
    playing: false,
    inBar: true,
    ...overrides,
  };
  const context = {
    calls,
    state,
    events: {
      fire: (name, payload) => {
        calls.push(['fire', name, payload]);
        if (state.prevented) payload.preventDefault();
      },
      privateFire: name => calls.push(['privateFire', name]),
    },
    legacyEvents: {
      trigger: (...args) => {
        calls.push(['legacy', ...args]);
        return state.legacyConsumed;
      },
    },
    model: {
      inMainBarOrHistogram: record('inMainBarOrHistogram', () => state.inBar),
      findRange: record('findRange', (x) => ({ t1: x * 10, t2: x * 10 + 100 })),
      // LOAD-BEARING DOUBLE: the clamp must return a range DIFFERENT from its input. An identity
      // double makes `range = limitInnerRange(...)` indistinguishable from dropping the
      // assignment, so every "the clamp is applied before the animation" assertion goes vacuous.
      limitInnerRange: record('limitInnerRange', (t1, t2) => ({ t1: t1 + 7, t2: t2 - 3 })),
      xtot: record('xtot', x => x * 10),
      ttox: record('ttox', t => t / 10),
      getInnerRange: record('getInnerRange', () => ({ t1: 1000, t2: 5000 })),
      setInner: record('setInner'),
      triggerTimeBarChanged: record('triggerTimeBarChanged'),
    },
    controller: {
      // LOAD-BEARING DOUBLE: all NINE fields the legacy bus is fed positionally carry distinct
      // values. With only `type`/`index`/`value` populated the other six were `undefined`, which
      // made every positional pair in the `contextmenu` / `click` argument lists interchangeable.
      getPointerEventInfo: record('getPointerEventInfo', () => ({
        type: 'histogram',
        index: 3,
        value: 7,
        tooltipX: 11,
        tooltipY: 22,
        rangeStart: 33,
        rangeEnd: 44,
        groupIndex: 55,
        groupValues: [66],
      })),
      getActiveDragger: () => state.activeDragger,
      createDragger: record('createDragger'),
      stopDrag: record('stopDrag'),
      doClickAction: record('doClickAction'),
      getConfig: () => ({
        options: {
          sliders: state.sliders,
          // Both play-button options are overridable. Pinned at `showExtend: false` they made
          // `showExtend && !showPlay` collapse to a constant `false`, so neither the `&&` nor the
          // negation on `showPlay` was observable.
          showExtend: state.showExtend === undefined ? false : state.showExtend,
          showPlay: state.showPlay === undefined ? true : state.showPlay,
        },
        playingExtend: state.playingExtend === undefined ? false : state.playingExtend,
        doubleClickZoomTime: 500,
        doubleClickZoomTimeFree: 250,
      }),
      animateInnerTo: record('animateInnerTo'),
      drawButtonHighlight: record('drawButtonHighlight'),
      highlightAt: record('highlightAt'),
      clearHighlight: record('clearHighlight'),
      setCursorByType: record('setCursorByType'),
      triggerHover: record('triggerHover'),
      isPlaying: () => state.playing,
      play: record('play'),
      pause: record('pause'),
      midSlidersTime: record('midSlidersTime', () => 3000),
      zoomOnTimeSlot: record('zoomOnTimeSlot'),
    },
    names: () => calls.map(call => call[0] === 'fire' || call[0] === 'legacy' ? `${call[0]}:${call[1]}` : call[0]),
  };
  return context;
}

const POINTER_EVENT = {
  id: '_tbplay',
  x: 40,
  y: 10,
  button: 0,
  isPrimary: true,
  pointerType: 'mouse',
  pointerId: 1,
  modifierKeys: {},
  dragging: { started: false },
};

{
  const context = createPointerContext();
  pointer.handleClick(POINTER_EVENT, context);
  // A click fires on the modern bus first, THEN runs the chart's own response, so a listener can
  // veto the button press.
  assert.deepStrictEqual(context.names(), ['getPointerEventInfo', 'fire:click', 'doClickAction']);
  assert.strictEqual(context.calls[2][1], '_tbplay', 'the id drives the action');
  // The payload is built POINTER-first, hit-info second: `createPointerEvent(pointer, extra)`
  // reads `button`/`x`/`y`/`pointerType`/`pointerId` off the first argument and spreads the second
  // over the top. Passing them the other way round still produces a working `defaultPrevented`
  // and still reaches `doClickAction` (that guard reads the raw event), so the argument order is
  // only observable on the payload itself.
  const clickPayload = context.calls[1][2];
  assert.strictEqual(clickPayload.x, 40, 'x comes from the pointer, not the hit info');
  assert.strictEqual(clickPayload.y, 10);
  assert.strictEqual(clickPayload.button, 0);
  assert.strictEqual(clickPayload.pointerType, 'mouse');
  assert.strictEqual(clickPayload.pointerId, 1);
  assert.strictEqual(clickPayload.type, 'histogram', 'and the hit info is spread over it');
  assert.strictEqual(clickPayload.index, 3);
}
{
  const prevented = createPointerContext({ prevented: true });
  pointer.handleClick(POINTER_EVENT, prevented);
  assert.ok(!prevented.names().includes('doClickAction'), 'preventDefault suppresses the action');
  // A click that merely ENDS a drag is swallowed whole — the drag already was the interaction.
  const dragging = createPointerContext({ activeDragger: {} });
  pointer.handleClick({ ...POINTER_EVENT, dragging: { started: true } }, dragging);
  assert.deepStrictEqual(dragging.calls, []);
  // A dragger that never started does not swallow it.
  const unstarted = createPointerContext({ activeDragger: {} });
  pointer.handleClick(POINTER_EVENT, unstarted);
  assert.ok(unstarted.names().includes('fire:click'));
  // A non-primary pointer, or one with no id, fires but does nothing.
  const secondary = createPointerContext();
  pointer.handleClick({ ...POINTER_EVENT, isPrimary: false }, secondary);
  assert.ok(!secondary.names().includes('doClickAction'));
  const idless = createPointerContext();
  pointer.handleClick({ ...POINTER_EVENT, id: null }, idless);
  assert.ok(!idless.names().includes('doClickAction'));
}
{
  const context = createPointerContext();
  const suppressed = pointer.handleContextMenu(POINTER_EVENT, context);
  // The LEGACY bus is triggered before the modern one here, with the payload spread out
  // positionally in a fixed order.
  assert.deepStrictEqual(context.names(), ['getPointerEventInfo', 'legacy:contextmenu', 'fire:context-menu']);
  assert.strictEqual(context.calls[1].length, 11, 'name plus nine positional fields');
  // The WHOLE list, in order. Checking only the first three left the remaining six pairs
  // interchangeable — the legacy bus has no field names, so a transposed tooltipX/tooltipY or
  // rangeStart/rangeEnd is silently wrong at the far end and observable nowhere else.
  assert.deepStrictEqual(context.calls[1].slice(1), [
    'contextmenu', 'histogram', 3, 7, 11, 22, 33, 44, 55, [66],
  ]);
  // The return value is the veto flag `bindTimeBarInput` uses to swallow the following click.
  assert.strictEqual(suppressed, false);
  const vetoed = createPointerContext({ prevented: true });
  assert.strictEqual(pointer.handleContextMenu(POINTER_EVENT, vetoed), true);
}
{
  const context = createPointerContext();
  pointer.handleDoubleClick({ ...POINTER_EVENT, x: 40, y: 10 }, context);
  // The range under the pointer is found, clamped, then animated to — the clamp is why a
  // double-click near the data edge does not scroll off it.
  assert.deepStrictEqual(context.names(), [
    'getPointerEventInfo', 'fire:double-click', 'legacy:dblclick',
    'inMainBarOrHistogram', 'findRange', 'limitInnerRange', 'animateInnerTo',
  ]);
  // The legacy veto is offered the hit type and the pointer position, x BEFORE y.
  assert.deepStrictEqual(context.calls[2].slice(1), ['dblclick', 'histogram', 40, 10]);
  // ...and so is the geometry test, in the same order. The context double answers from `state`
  // rather than from the coordinates, so the order is only pinned by reading the recorded call.
  assert.deepStrictEqual(context.calls[3].slice(1), [40, 10]);
  assert.deepStrictEqual(context.calls[4].slice(1), [40, 10], 'findRange takes (x, y) too');
  assert.deepStrictEqual(context.calls[5].slice(1), [400, 500, true], 'centred on the candidate');
  // The CLAMPED range is what gets animated, not the raw one findRange returned. The clamp double
  // shifts both ends, so dropping the assignment shows up here.
  assert.deepStrictEqual(context.calls[6].slice(1), [407, 497, { time: 500 }]);
  // Free sliders use the shorter duration.
  const free = createPointerContext({ sliders: 'free' });
  pointer.handleDoubleClick(POINTER_EVENT, free);
  assert.deepStrictEqual(free.calls[free.calls.length - 1][3], { time: 250 });
  // Either veto, or a pointer outside the bar, stops the zoom.
  const prevented = createPointerContext({ prevented: true });
  pointer.handleDoubleClick(POINTER_EVENT, prevented);
  assert.ok(!prevented.names().includes('animateInnerTo'));
  const consumed = createPointerContext({ legacyConsumed: true });
  pointer.handleDoubleClick(POINTER_EVENT, consumed);
  assert.ok(!consumed.names().includes('animateInnerTo'));
  const outside = createPointerContext({ inBar: false });
  pointer.handleDoubleClick(POINTER_EVENT, outside);
  assert.ok(!outside.names().includes('findRange'));
  // A double-click that ends a drag is swallowed whole, exactly like a single click — BOTH
  // conjuncts are required. A dragger that never started must NOT swallow it, which is what makes
  // the `&&` load-bearing rather than an `||`.
  const dragEnded = createPointerContext({ activeDragger: {} });
  pointer.handleDoubleClick({ ...POINTER_EVENT, dragging: { started: true } }, dragEnded);
  assert.deepStrictEqual(dragEnded.calls, [], 'a started drag swallows the double-click');
  const dragIdle = createPointerContext({ activeDragger: {} });
  pointer.handleDoubleClick(POINTER_EVENT, dragIdle);
  assert.ok(dragIdle.names().includes('animateInnerTo'), 'an unstarted dragger does not');
}
{
  // The three drag handlers are thin: start delegates, move forwards to the dragger and asks for a
  // repaint, end stops. A move with no dragger does neither.
  const start = createPointerContext();
  pointer.handleDragStart(POINTER_EVENT, start);
  assert.deepStrictEqual(start.names(), ['createDragger']);
  const moves = [];
  const move = createPointerContext({ activeDragger: { dragMove: event => moves.push(event) } });
  pointer.handleDragMove(POINTER_EVENT, move);
  assert.strictEqual(moves.length, 1);
  // A drag move asks for a repaint on the PRIVATE bus only — it is not a public event.
  assert.deepStrictEqual(move.names(), ['privateFire']);
  assert.strictEqual(move.calls[0][1], 'redraw');
  const idle = createPointerContext();
  pointer.handleDragMove(POINTER_EVENT, idle);
  assert.deepStrictEqual(idle.calls, [], 'no dragger, no redraw');
  const end = createPointerContext();
  pointer.handleDragEnd(POINTER_EVENT, end);
  assert.deepStrictEqual(end.names(), ['stopDrag']);
}
{
  // The gesture extent is ordered low-to-high whichever pointer came first.
  assert.deepStrictEqual(pointer.pointerPairXExtent([{ x: 3 }, { x: 9 }]), { xmin: 3, xmax: 9 });
  assert.deepStrictEqual(pointer.pointerPairXExtent([{ x: 9 }, { x: 3 }]), { xmin: 3, xmax: 9 });
  assert.deepStrictEqual(pointer.pointerPairXExtent([{ x: 5 }, { x: 5 }]), { xmin: 5, xmax: 5 });
}
{
  const context = createPointerContext();
  const zoom = pointer.createGestureZoom({ pointers: [{ x: 100 }, { x: 200 }] }, context);
  context.calls.length = 0;
  // Pinching OUT (a wider span) scales the captured time range down: the same times now cover
  // more pixels, so the visible range narrows.
  zoom.change({ pointers: [{ x: 50 }, { x: 250 }] });
  const setInner = context.calls.find(call => call[0] === 'setInner');
  assert.ok(setInner, 'a pinch reports a new range');
  assert.strictEqual(setInner[3], true, 'centred on the candidate');
  assert.ok(setInner[2] - setInner[1] > 0, 'the range stays ordered');
  // THE EXACT ARITHMETIC, worked out by hand from the doubles rather than read off the code.
  // Capture: pointers at x 100 and 200, xtot = x * 10, so startTimeMin 1000, startTimeMax 2000 and
  // startTimeSpan 1000. Inner range 1000..5000 maps through ttox = t / 10 to innerX1 100,
  // innerX2 500. Moving the pointers to 50 and 250 widens the span to 200, so
  //   scale = 1000 / 200 = 5
  //   t1 = floor(1000 - 5 * (50  - 100)) = 1250
  //   t2 = floor(2000 + 5 * (500 - 250)) = 3250
  // Only an exact check separates the correct expression from a reciprocal scale or a flipped
  // sign; "stays ordered" is satisfied by several wrong answers.
  assert.deepStrictEqual(setInner.slice(1), [1250, 3250, true]);
  // A pinch also reports the change, so the chart follows the gesture live.
  assert.ok(context.names().includes('triggerTimeBarChanged'));
  assert.strictEqual(context.calls.find(call => call[0] === 'triggerTimeBarChanged')[1], 'range');
  // A degenerate gesture (both pointers together) is ignored rather than dividing by zero.
  context.calls.length = 0;
  zoom.change({ pointers: [{ x: 77 }, { x: 77 }] });
  assert.ok(!context.names().includes('setInner'));
  // A span that does NOT divide the captured time span exactly, so both ends land off-integer and
  // the FLOOR is observable. Every other pinch fixture divides evenly, which leaves `Math.floor`
  // indistinguishable from `Math.ceil` at both ends.
  //   extent 50..349, span 299, scale = 1000 / 299 = 3.344481...
  //   t1 = floor(1000 + 50000 / 299)  = floor(1167.2240...) = 1167   (ceil would give 1168)
  //   t2 = floor(2000 + 151000 / 299) = floor(2505.0167...) = 2505   (ceil would give 2506)
  context.calls.length = 0;
  zoom.change({ pointers: [{ x: 50 }, { x: 349 }] });
  assert.deepStrictEqual(context.calls.find(call => call[0] === 'setInner').slice(1),
    [1167, 2505, true], 'both ends floored, not rounded');
}
{
  const context = createPointerContext({ sliders: 'free' });
  const zoom = pointer.createGestureZoom({ pointers: [{ x: 100 }, { x: 200 }] }, context);
  context.calls.length = 0;
  // With free sliders each edge follows its OWN pointer in pixel space, and no change event is
  // reported — the slider drag is not a range change until it ends.
  zoom.change({ pointers: [{ x: 90 }, { x: 220 }] });
  const setInner = context.calls.find(call => call[0] === 'setInner');
  assert.ok(setInner);
  assert.ok(!context.names().includes('triggerTimeBarChanged'));
  // Inner range was 1000..5000, i.e. x 100..500; the pointers moved -10 and +20.
  assert.strictEqual(setInner[1], (100 - 10) * 10);
  assert.strictEqual(setInner[2], (500 + 20) * 10);
  // The free path centres on the candidate too, same as the pinch path.
  assert.strictEqual(setInner[3], true, 'centred on the candidate');
}
{
  const context = createPointerContext();
  // The gesture is module-level state: start stops any drag, change routes to the live gesture,
  // and end clears it so a later change is a no-op.
  pointer.handleGestureStart({ pointers: [{ x: 10 }, { x: 20 }] }, context);
  assert.ok(context.names().includes('stopDrag'), 'a gesture cancels a drag');
  context.calls.length = 0;
  pointer.handleGestureChange({ pointers: [{ x: 5 }, { x: 30 }] });
  assert.ok(context.names().includes('setInner'), 'the captured context is still in force');
  pointer.handleGestureEnd();
  context.calls.length = 0;
  assert.doesNotThrow(() => pointer.handleGestureChange({ pointers: [{ x: 1 }, { x: 2 }] }));
  assert.deepStrictEqual(context.calls, [], 'after gestureend, changes are dropped');
}
{
  const keyEvent = { keyCode: 32, modifierKeys: { consistentCtrl: false, shift: false } };
  const context = createPointerContext();
  pointer.handleKeyDown(keyEvent, context);
  // Space toggles playback, and only once the chart reports a playback state at all.
  assert.deepStrictEqual(context.names(), ['fire:key-down', 'play']);
  assert.deepStrictEqual(context.calls[1][1], { extend: false }, 'showExtend false, showPlay true');
  // `extend` is `showExtend && !showPlay`: the extend mode is only entered when the chart offers
  // an extend button and NO play button. All three remaining corners, so that neither the
  // conjunction nor the negation can be dropped without a divergence.
  const extendOnly = createPointerContext({ showExtend: true, showPlay: false });
  pointer.handleKeyDown(keyEvent, extendOnly);
  assert.deepStrictEqual(extendOnly.calls[1][1], { extend: true }, 'extend button, no play button');
  const bothButtons = createPointerContext({ showExtend: true, showPlay: true });
  pointer.handleKeyDown(keyEvent, bothButtons);
  assert.deepStrictEqual(bothButtons.calls[1][1], { extend: false }, 'a play button wins');
  const neitherButton = createPointerContext({ showExtend: false, showPlay: false });
  pointer.handleKeyDown(keyEvent, neitherButton);
  assert.deepStrictEqual(neitherButton.calls[1][1], { extend: false }, 'no extend button, no extend');
  const playing = createPointerContext({ playing: true });
  pointer.handleKeyDown(keyEvent, playing);
  assert.deepStrictEqual(playing.names(), ['fire:key-down', 'pause']);
  // Any modifier, or any other key, leaves playback alone.
  [
    { keyCode: 32, modifierKeys: { consistentCtrl: true, shift: false } },
    { keyCode: 32, modifierKeys: { consistentCtrl: false, shift: true } },
    { keyCode: 13, modifierKeys: { consistentCtrl: false, shift: false } },
  ].forEach(event => {
    const guarded = createPointerContext();
    pointer.handleKeyDown(event, guarded);
    assert.deepStrictEqual(guarded.names(), ['fire:key-down']);
  });
  // A preventDefault on key-down suppresses the toggle too.
  const prevented = createPointerContext({ prevented: true });
  pointer.handleKeyDown(keyEvent, prevented);
  assert.deepStrictEqual(prevented.names(), ['fire:key-down']);
  // `playingExtend: null` means the chart has no playback state yet, so nothing happens.
  const unready = createPointerContext({ playingExtend: null });
  pointer.handleKeyDown(keyEvent, unready);
  assert.deepStrictEqual(unready.names(), ['fire:key-down']);
  // key-up only fires; it has no chart response at all.
  const up = createPointerContext();
  pointer.handleKeyUp(keyEvent, up);
  assert.deepStrictEqual(up.names(), ['fire:key-up']);
  assert.strictEqual(up.calls[0][2].keyCode, 32, 'the payload carries the key');
}
{
  const context = createPointerContext();
  pointer.handlePointerDown(POINTER_EVENT, context);
  // The legacy bus has no pointer-down: a MOUSE reports `click` there, ahead of any real click.
  assert.deepStrictEqual(context.names(), ['getPointerEventInfo', 'fire:pointer-down', 'legacy:click']);
  // Same nine positional fields, same order, as `contextmenu`. The two lists are written out
  // separately in the source, so they can drift apart independently.
  assert.deepStrictEqual(context.calls[2].slice(1), [
    'click', 'histogram', 3, 7, 11, 22, 33, 44, 55, [66],
  ]);
  const touch = createPointerContext();
  pointer.handlePointerDown({ ...POINTER_EVENT, pointerType: 'touch' }, touch);
  assert.deepStrictEqual(touch.names()[2], 'legacy:touchdown');
  // The RIGHT button is not forwarded to the legacy bus at all — that is what stops a
  // right-click reading as a legacy click.
  const right = createPointerContext();
  pointer.handlePointerDown({ ...POINTER_EVENT, button: 2 }, right);
  assert.deepStrictEqual(right.names(), ['getPointerEventInfo', 'fire:pointer-down']);
}
{
  const context = createPointerContext();
  pointer.handlePointerMove(POINTER_EVENT, context);
  // Inside the bar: highlight, cursor, button highlight, hover — in that order.
  assert.deepStrictEqual(context.names(), [
    'getPointerEventInfo', 'fire:pointer-move', 'inMainBarOrHistogram', 'highlightAt',
    'setCursorByType', 'drawButtonHighlight', 'triggerHover',
  ]);
  assert.strictEqual(context.calls[4][1], 'histogram', 'the cursor follows the hit type');
  // (x, y) order, both for the geometry test and for the highlight it gates. The context double
  // answers the geometry test from `state`, so the order is only visible in the recorded call.
  assert.deepStrictEqual(context.calls[2].slice(1), [40, 10], 'inMainBarOrHistogram takes (x, y)');
  assert.deepStrictEqual(context.calls[3].slice(1), [40, 10], 'and highlightAt takes (x, y)');
  // Hover is handed the id FIRST and then the BUILT payload — not the raw pointer event, which
  // carries no hit type and no preventDefault.
  const hover = context.calls[6];
  assert.strictEqual(hover[1], '_tbplay');
  assert.strictEqual(hover[2].type, 'histogram', 'the payload, not the raw event');
  assert.strictEqual(hover[2].index, 3);
  assert.strictEqual(typeof hover[2].preventDefault, 'function');
  // Outside the bar the highlight is CLEARED. This is the branch the artifact had corrupted into
  // a discarded `getPointerEventInfo` call.
  const outside = createPointerContext({ inBar: false });
  pointer.handlePointerMove(POINTER_EVENT, outside);
  assert.ok(outside.names().includes('clearHighlight'));
  assert.ok(!outside.names().includes('highlightAt'));
  // While a dragger owns the cursor, the move handler leaves it alone.
  const dragging = createPointerContext({ activeDragger: {} });
  pointer.handlePointerMove(POINTER_EVENT, dragging);
  assert.ok(!dragging.names().includes('setCursorByType'));
  assert.ok(dragging.names().includes('triggerHover'), 'hover still fires');
  // A non-primary pointer fires the event and stops there.
  const secondary = createPointerContext();
  pointer.handlePointerMove({ ...POINTER_EVENT, isPrimary: false }, secondary);
  assert.deepStrictEqual(secondary.names(), ['getPointerEventInfo', 'fire:pointer-move']);
  // pointer-up is fire-only.
  const up = createPointerContext();
  pointer.handlePointerUp(POINTER_EVENT, up);
  assert.deepStrictEqual(up.names(), ['getPointerEventInfo', 'fire:pointer-up']);
}
{
  const context = createPointerContext();
  let nativePrevented = false;
  const wheelInput = {
    x: 40,
    y: 10,
    deltaX: 0,
    deltaY: -3,
    deltaMode: 0,
    modifierKeys: {},
    wheelEvent: { preventDefault: () => { nativePrevented = true; } },
  };
  pointer.handleWheel(wheelInput, context);
  // The legacy bus sees the INVERTED vertical delta, and only when there is one.
  const legacy = context.calls.find(call => call[0] === 'legacy');
  assert.deepStrictEqual(legacy.slice(1), ['mousewheel', 3, 40, 10]);
  assert.strictEqual(nativePrevented, true, 'the native scroll is cancelled');
  // Fixed sliders zoom about the pointer's own time; the zoom ratio is fixed at 0.65.
  assert.ok(context.names().includes('xtot'));
  const zoom = context.calls.find(call => call[0] === 'zoomOnTimeSlot');
  assert.deepStrictEqual(zoom.slice(1), [3, 400, 0.65, { animate: true }]);
  // The wheel's own geometry test takes (x, y) as well.
  assert.deepStrictEqual(
    context.calls.find(call => call[0] === 'inMainBarOrHistogram').slice(1), [40, 10]);
  // Free sliders zoom about the mid-slider time instead, so the sliders stay put.
  const free = createPointerContext({ sliders: 'free' });
  pointer.handleWheel({ ...wheelInput, wheelEvent: { preventDefault: () => {} } }, free);
  assert.ok(free.names().includes('midSlidersTime'));
  assert.strictEqual(free.calls.find(call => call[0] === 'zoomOnTimeSlot')[2], 3000);
  // A purely horizontal wheel touches the legacy bus not at all, and does not zoom.
  const horizontal = createPointerContext();
  pointer.handleWheel({ ...wheelInput, deltaY: 0, deltaX: 5, wheelEvent: { preventDefault: () => {} } }, horizontal);
  assert.ok(!horizontal.names().some(name => name.startsWith('legacy')));
  assert.ok(!horizontal.names().includes('zoomOnTimeSlot'));
  // Either veto stops the zoom, and leaves the native scroll alone.
  let stillNative = false;
  const prevented = createPointerContext({ prevented: true });
  pointer.handleWheel({ ...wheelInput, wheelEvent: { preventDefault: () => { stillNative = true; } } }, prevented);
  assert.ok(!prevented.names().includes('zoomOnTimeSlot'));
  assert.strictEqual(stillNative, false, 'a vetoed wheel keeps the page scroll');
  const consumed = createPointerContext({ legacyConsumed: true });
  pointer.handleWheel({ ...wheelInput, wheelEvent: { preventDefault: () => {} } }, consumed);
  assert.ok(!consumed.names().includes('zoomOnTimeSlot'));
  // Outside the bar the wheel is accepted and swallowed, but does not zoom.
  const outside = createPointerContext({ inBar: false });
  pointer.handleWheel({ ...wheelInput, wheelEvent: { preventDefault: () => {} } }, outside);
  assert.ok(!outside.names().includes('zoomOnTimeSlot'));
}
{
  const context = createPointerContext();
  const bound = {};
  pointer.bindTimeBarInput({ on: (name, handler) => { bound[name] = handler; } }, context);
  // Every input the time bar responds to is wired, including the two gesture handlers that arrive
  // without a context.
  assert.deepStrictEqual(Object.keys(bound).sort(), [
    'click', 'contextmenu', 'doubleclick', 'dragend', 'dragmove', 'dragstart', 'gesturechange',
    'gestureend', 'gesturestart', 'keydown', 'keyup', 'pointercancel', 'pointerdown',
    'pointermove', 'pointerup', 'wheel',
  ]);
  // A cancelled pointer just stops the drag.
  bound.pointercancel();
  assert.deepStrictEqual(context.names(), ['stopDrag']);
  // The gate starts ARMED: a click on a freshly bound bar, with no preceding pointerdown and no
  // context menu, goes through. Every other case below arms it via one of those two paths, which
  // leaves the initial value unobserved.
  const fresh = createPointerContext();
  const freshBound = {};
  pointer.bindTimeBarInput({ on: (name, handler) => { freshBound[name] = handler; } }, fresh);
  freshBound.click(POINTER_EVENT);
  assert.ok(fresh.names().includes('fire:click'), 'armed before any pointerdown');
  // DEFECT (pinned, not fixed): the click gate is INVERTED relative to its own name. The binder
  // assigns `clickWanted = handleContextMenu(...)`, and that return value is `defaultPrevented`.
  // So a context menu somebody HANDLED lets the following click through, while an UNHANDLED one
  // swallows it — the opposite of the documented intent. Both directions are pinned as found.
  const handled = createPointerContext({ prevented: true });
  const wiredHandled = {};
  pointer.bindTimeBarInput({ on: (name, handler) => { wiredHandled[name] = handler; } }, handled);
  wiredHandled.contextmenu(POINTER_EVENT);
  handled.calls.length = 0;
  wiredHandled.click(POINTER_EVENT);
  assert.ok(handled.names().includes('fire:click'), 'a handled context menu does NOT gate the click');

  const unhandled = createPointerContext();
  const wired = {};
  pointer.bindTimeBarInput({ on: (name, handler) => { wired[name] = handler; } }, unhandled);
  wired.contextmenu(POINTER_EVENT);
  unhandled.calls.length = 0;
  wired.click(POINTER_EVENT);
  assert.deepStrictEqual(unhandled.calls, [], 'an unhandled context menu swallows the next click');
  // A pointerdown re-arms the flag unconditionally, which is the recovery path.
  wired.pointerdown(POINTER_EVENT);
  unhandled.calls.length = 0;
  wired.click(POINTER_EVENT);
  assert.ok(unhandled.names().includes('fire:click'), 'pointerdown re-arms it');
  // Drag and gesture handlers are limited to the primary pointer. The context needs a LIVE
  // dragger: with none, `handleDragMove` is a no-op anyway, so dropping its primary guard would
  // look identical.
  const secondary = createPointerContext({ activeDragger: { dragMove: () => {} } });
  const secondaryBound = {};
  pointer.bindTimeBarInput({ on: (name, handler) => { secondaryBound[name] = handler; } }, secondary);
  ['dragstart', 'dragmove', 'dragend'].forEach(name => {
    secondary.calls.length = 0;
    secondaryBound[name]({ ...POINTER_EVENT, isPrimary: false });
    assert.deepStrictEqual(secondary.calls, [], `${name} ignores secondary pointers`);
  });
  pointer.handleGestureEnd();
}

/* ========================================================= canvasSmoothArea */

{
  const context = createRecordingContext();
  drawSmoothArea(context, {
    segments: [
      { type: PathCommand.MoveTo, value: [0, 50] },
      { type: PathCommand.LineTo, value: [10, 20] },
      { type: PathCommand.LineTo, value: [20, 30] },
      // An unrecognised segment is SKIPPED, not thrown on: the segment list comes from user data.
      { type: 'wat', value: [99, 99] },
    ],
    closed: true,
    stroke: { width: 2, colour: 'rgb(255, 0, 0)', opacity: 0.5 },
    fill: { colour: 'rgb(0, 0, 255)', opacity: 0.25 },
  });
  // LOAD-BEARING ORDER: stroke THEN fill. A canvas stroke straddles the path, so filling
  // afterwards covers its inner half; reversing these two changes the rendering.
  assert.deepStrictEqual(context.names(), [
    'beginPath', 'moveTo', 'lineTo', 'lineTo', 'closePath',
    'strokeStyle', 'lineWidth', 'fillStyle', 'stroke', 'fill',
  ]);
  assert.deepStrictEqual(context.calls[1].slice(1), [0, 50]);
  assert.deepStrictEqual(context.calls[3].slice(1), [20, 30]);
  // Colour and opacity are combined into one rgba by `fade`.
  assert.strictEqual(context.calls[5][1], 'rgba(255,0,0,0.5)');
  assert.strictEqual(context.calls[6][1], 2);
  assert.strictEqual(context.calls[7][1], 'rgba(0,0,255,0.25)');
}
{
  // An unclosed, unfilled primitive: no closePath, no fillStyle, no fill.
  const context = createRecordingContext();
  drawSmoothArea(context, {
    segments: [{ type: PathCommand.MoveTo, value: [1, 2] }, { type: PathCommand.LineTo, value: [3, 4] }],
    closed: false,
    stroke: { width: 1, colour: 'rgb(0, 0, 0)', opacity: 1 },
  });
  assert.deepStrictEqual(context.names(), ['beginPath', 'moveTo', 'lineTo', 'strokeStyle', 'lineWidth', 'stroke']);
  // An empty segment list still begins and strokes a path, which is a harmless no-op paint.
  const empty = createRecordingContext();
  drawSmoothArea(empty, { segments: [], closed: false, stroke: { width: 1, colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.deepStrictEqual(empty.names(), ['beginPath', 'strokeStyle', 'lineWidth', 'stroke']);
}
{
  // The aggregate area primitive the time bar emits round-trips through the canvas painter: the
  // path built by `drawSmoothAreaHistogram` is exactly what `drawSmoothArea` can trace.
  const settings = createTimebarOptions();
  const renderer = createRecordingRenderer();
  drawSmoothAreaHistogram(
    renderer,
    { count: 2, bars: [{ x: 10, value: 2 }, { x: 20, value: 4 }], maxvalue: 4 },
    settings, DRAW_LAYOUT, { x: -1, y: -1 }, value => value,
  );
  const [, segments, , , , closed] = renderer.calls[0];
  const context = createRecordingContext();
  drawSmoothArea(context, {
    segments,
    closed,
    stroke: { width: 1.3, colour: 'rgb(32, 32, 200)', opacity: 0.67 },
    fill: { colour: 'rgb(32, 32, 200)', opacity: 0.2 },
  });
  // One moveTo for the start, a lineTo for every other segment, and the close.
  assert.strictEqual(context.names().filter(name => name === 'moveTo').length, 1);
  assert.strictEqual(context.names().filter(name => name === 'lineTo').length, segments.length - 1);
  assert.ok(context.names().includes('closePath'));
}

/* ========================================================= timebarComponent */

{
  // LIMITATION: `createTimebarComponent` needs a DOM element, a canvas API and a `PointerInput`,
  // none of which exist under plain node, and every other member of the module is private to the
  // factory. Only the destroyed-poison sentinel is reachable, so that is what is pinned. The
  // module is still imported so the coverage audit sees the path.
  assert.strictEqual(typeof throwDestroyed, 'function');
  assert.throws(() => throwDestroyed(), /Time bar has been destroyed/);
  // It ignores its arguments: `destroy` installs the SAME function over every public member,
  // whatever that member's own signature was.
  assert.throws(() => throwDestroyed('load', { items: [] }), /Time bar has been destroyed/);
  assert.strictEqual(throwDestroyed.length, 0);
}

/* --------------------------------------------------- the component wiring harness

 * `createTimebarComponent` is the composition root: it needs a DOM element, a canvas API and a
 * document to attach pointer listeners to. Those are stubbed here rather than in the module list at
 * the top of the file, because everything above this point is deliberately DOM-free and the stubs
 * must not be visible to it. The collaborators (settings, model, drawing, controller) are the REAL
 * ones -- this factory imports them directly, so there is nothing to inject -- and the live
 * controller is reached through the `hooks.create*` context seam, which hands out `getController()`.
 * Its methods are then replaced by recorders, so every delegation is asserted as one ordered script
 * with all of its arguments, rather than as a bag of per-method checks.
 */
let elementSerial = 0;

function makeTimebarElement(tag) {
  elementSerial += 1;
  const element = {
    tag,
    serial: elementSerial,
    style: {},
    listeners: [],
    children: [],
    parentNode: null,
    clientWidth: 300,
    clientHeight: 100,
    addEventListener(type, handler, options) { element.listeners.push([type, handler, options]); },
    removeEventListener(type, handler) {
      element.listeners = element.listeners.filter(entry => entry[1] !== handler);
    },
    setAttribute() {},
    getAttribute() {},
    appendChild(child) { element.children.push(child); child.parentNode = element; return child; },
    removeChild(child) {
      element.children = element.children.filter(entry => entry !== child);
      child.parentNode = null;
      return child;
    },
    // A non-zero origin, so a client coordinate cannot be mistaken for an element-relative one.
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 300, height: 100 }),
    focus() {},
  };
  return element;
}

const timebarDocumentListeners = [];
globalThis.document = {
  location: { protocol: 'http:' },
  body: makeTimebarElement('body'),
  createElement: makeTimebarElement,
  getElementById: id => (id === 'known' ? knownContainer : null),
  addEventListener: (type, handler, options) =>
    timebarDocumentListeners.push([type, handler, options]),
  removeEventListener: (type, handler) => {
    const at = timebarDocumentListeners.findIndex(entry => entry[1] === handler);
    if (at >= 0) timebarDocumentListeners.splice(at, 1);
  },
};
const knownContainer = makeTimebarElement('div');
globalThis.window = { document: globalThis.document, devicePixelRatio: 1, getComputedStyle: () => ({}) };
globalThis.devicePixelRatio = 1;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.Image = class TimebarImageStub {
  addEventListener() {}

  removeEventListener() {}
};

const { createTimebarComponent } = await import('../src/timebarComponent.js');

/** The methods the component delegates to the controller, all replaced by recorders. */
const DELEGATED = ['load', 'options', 'pan', 'range', 'merge', 'removeItem', 'zoom',
  'setContainer', 'destroy', 'hittest'];

/**
 * Builds a component with a recording controller and a recording canvas API.
 *
 * Every call the component makes on either lands in one shared `calls` array, in order, with its
 * real arguments; a callback argument is recorded as the string `<resolve>` and then invoked with
 * `<name>-resolved`, so the promise-wrapping is observable through the resolved value.
 */
function buildTimebar(hooks = {}) {
  const calls = [];
  const element = makeTimebarElement('canvas');
  const canvasApi = {
    privateGetElement: () => element,
    privateSetContainer(container) { calls.push(['canvasApi.privateSetContainer', container]); },
  };
  const imageStore = {
    get: () => undefined,
    hasPendingImages: () => false,
    destroy() { calls.push(['imageStore.destroy']); },
    createImageLookup: () => ({}),
  };
  let context;
  // The context is captured through whichever seam the test itself is not using, by wrapping the
  // caller's own factories rather than replacing them -- a test that supplies all six still works.
  const capturing = { ...hooks };
  ['createClear', 'createGetIds', 'createMark', 'createPause', 'createPlay', 'createSelection']
    .forEach(hookName => {
      const supplied = hooks[hookName];
      capturing[hookName] = given => {
        context = given;
        return typeof supplied === 'function' ? supplied(given) : () => `${hookName}-stub`;
      };
    });
  const component = createTimebarComponent('tb1', imageStore, canvasApi, {
    // The controller reaches the model's erased hit-region hook on a real pointer press.
    inMainBarOrHistogram: () => false,
    ...capturing,
  });
  const controller = context.getController();
  DELEGATED.forEach(name => {
    controller[name] = (...args) => {
      calls.push([`controller.${name}`, ...args.map(arg => (typeof arg === 'function' ? '<resolve>' : arg))]);
      const callback = args.find(arg => typeof arg === 'function');
      if (callback) callback(`${name}-resolved`);
      return `${name}-returned`;
    };
  });
  return { component, calls, element, context, controller, canvasApi };
}

/** A DOM pointer event good enough for `PointerInput`. */
const pointerEventAt = (type, clientX, clientY, over = {}) => ({
  type, clientX, clientY, pointerId: 1, pointerType: 'mouse', isPrimary: true, timeStamp: 1,
  buttons: 1, button: type === 'pointermove' ? -1 : 0,
  altKey: false, metaKey: false, shiftKey: false, ctrlKey: false,
  preventDefault() {}, ...over,
});

{
  // THE PUBLIC SURFACE IS EXACT, AND IN THE ARTIFACT'S KEY ORDER. Asserted as a whole list rather
  // than by probing individual members, because a renamed or dropped key is exactly what a
  // by-member check cannot see.
  const { component } = buildTimebar();
  assert.deepStrictEqual(Object.keys(component.public), [
    'bind', 'clear', 'destroy', 'getIds', 'inRange', 'load', 'mark', 'merge', 'on', 'off',
    'options', 'pan', 'pause', 'play', 'range', 'removeItem', 'selection', 'setContainer',
    'unbind', 'zoom',
  ]);
  // The INTERNAL surface, likewise whole: its own twelve members, then the draw scheduler, then
  // the legacy registry, then every public member spread over the top.
  assert.deepStrictEqual(Object.keys(component.internal.api), [
    '_getItems', 'privateCanvasApi', 'privateInit', 'privateSetRemoveComponentReference',
    'privateSetSize', 'privateOn', 'privateOff', 'privateFire', 'privateUseAutoSizing',
    'privateXToT', 'privateTToX', '__getW',
    'update', 'redraw', 'allowDraw',
    'bind', 'unbind', 'trigger', 'getErrors', 'suppress',
    'clear', 'destroy', 'getIds', 'inRange', 'load', 'mark', 'merge', 'on', 'off', 'options',
    'pan', 'pause', 'play', 'range', 'removeItem', 'selection', 'setContainer', 'zoom',
  ]);
  assert.strictEqual(component.internal.api.privateCanvasApi.privateGetElement().tag, 'canvas');
  assert.strictEqual(component.internal.api.privateUseAutoSizing(), true,
    'the time bar always auto-sizes');
  // The returned public object is a COPY of the internal one's source, not the same object -- which
  // is what lets `destroy` poison the copy while the internal spread keeps working.
  assert.notStrictEqual(component.public.load, undefined);
  assert.strictEqual(component.internal.api.load, component.public.load,
    'the same function, before destruction');
}
{
  // THE SIX ERASED MEMBERS THROW, AND EACH NAMES ITS OWN ARTIFACT BINDING. The message is the whole
  // point of the seam: an erased member has to report which minified name it came from and which
  // hook supplies it, or the gap is invisible at the call site.
  // Built raw: no `create*` hook at all, which is the state the artifact itself leaves them in.
  const bare = makeTimebarElement('canvas');
  const component = createTimebarComponent('bare', {
    get: () => undefined, hasPendingImages: () => false, destroy() {}, createImageLookup: () => ({}),
  }, { privateGetElement: () => bare, privateSetContainer() {} });
  const expected = {
    clear: ['h', 'createClear'], getIds: ['p', 'createGetIds'], mark: ['E', 'createMark'],
    pause: ['x', 'createPause'], play: ['v', 'createPlay'], selection: ['I', 'createSelection'],
  };
  Object.entries(expected).forEach(([member, [binding, hook]]) => {
    assert.throws(() => component.public[member](), error => {
      assert.match(error.message, new RegExp(`\`${member}\` is erased from the source artifact`));
      assert.match(error.message, new RegExp(`reads \\\`${member}: ${binding}\\\``));
      assert.match(error.message, new RegExp(`declaration for \\\`${binding}\\\` survives`));
      assert.match(error.message, new RegExp(`hooks\\.${hook}\\(context\\)`));
      return true;
    }, `${member} reports its own erasure`);
  });
}
{
  // A SUPPLIED FACTORY IS CALLED ONCE WITH THE COMPONENT CONTEXT, and every seam gets the SAME
  // context object. `getController` is a live getter, not a captured reference, which is why
  // `destroy` can null the controller without stranding the seams.
  const contexts = [];
  const factory = name => context => { contexts.push([name, context]); return () => `${name}-ran`; };
  const { component, controller } = buildTimebar({
    createClear: factory('clear'), createGetIds: factory('getIds'), createMark: factory('mark'),
    createPause: factory('pause'), createPlay: factory('play'), createSelection: factory('selection'),
  });
  assert.deepStrictEqual(contexts.map(entry => entry[0]),
    ['clear', 'getIds', 'mark', 'pause', 'play', 'selection'],
    'one call each, in the facade literal\'s key order');
  const context = contexts[0][1];
  assert.ok(contexts.every(entry => entry[1] === context), 'and all six share one context');
  assert.deepStrictEqual(Object.keys(context),
    ['model', 'getController', 'events', 'legacyEvents', 'settings']);
  assert.strictEqual(typeof context.model.getIdcounts, 'function', 'the real model');
  assert.strictEqual(typeof context.settings.getOptions, 'function', 'the real settings');
  assert.strictEqual(typeof context.events.privateFire, 'function', 'the modern bus');
  assert.strictEqual(typeof context.legacyEvents.bind, 'function', 'the legacy registry');
  assert.strictEqual(context.getController(), controller, 'and a live controller');
  assert.strictEqual(component.public.clear(), 'clear-ran', 'the factory\'s method is installed');
  assert.strictEqual(component.public.selection(), 'selection-ran');
}
{
  // EVERY DELEGATION, AS ONE ORDERED SCRIPT WITH EVERY ARGUMENT. The resolve callback is always
  // LAST, after the caller's own arguments and in the caller's order -- `pan(amount, options)`,
  // `range(start, end, options)` -- and the promise resolves with whatever the controller passed
  // back, so a swapped pair or a dropped argument shows up here and nowhere else.
  const { component, calls } = buildTimebar();
  const api = component.public;
  assert.strictEqual(await api.load({ items: [{ id: 'i1' }] }), 'load-resolved');
  assert.strictEqual(api.options(), 'options-returned', 'the getter is synchronous');
  assert.strictEqual(await api.options({ locale: 'fr' }), 'options-resolved');
  assert.strictEqual(api.range(), 'range-returned', 'and so is the range getter');
  assert.strictEqual(await api.range(11, 22, { animate: false }), 'range-resolved');
  assert.strictEqual(await api.pan(-7, { animate: true }), 'pan-resolved');
  assert.strictEqual(await api.merge({ items: [{ id: 'm1' }, { id: 'm2' }] }), 'merge-resolved');
  assert.strictEqual(api.removeItem('gone'), undefined, 'removeItem is synchronous and returns nothing');
  assert.deepStrictEqual(calls, [
    ['controller.load', { items: [{ id: 'i1' }] }, '<resolve>'],
    ['controller.options'],
    ['controller.options', { locale: 'fr' }, '<resolve>'],
    ['controller.range'],
    ['controller.range', 11, 22, { animate: false }, '<resolve>'],
    ['controller.pan', -7, { animate: true }, '<resolve>'],
    ['controller.merge', [{ id: 'm1' }, { id: 'm2' }], '<resolve>'],
    ['controller.removeItem', 'gone'],
  ]);
}
{
  // `range` USES `arguments.length`, NOT THE VALUE OF ITS FIRST ARGUMENT. An explicit `undefined`
  // is still a set, which is the artifact's own test and is the difference between "show me the
  // range" and "clear the range".
  const { component, calls } = buildTimebar();
  await component.public.range(undefined);
  assert.deepStrictEqual(calls, [['controller.range', undefined, undefined, undefined, '<resolve>']],
    'one explicit undefined takes the setter path');
}
{
  // `merge` NORMALISES ITS ARGUMENT: a `{items}` wrapper is unwrapped, a bare item is wrapped in an
  // array, and an array is passed through. All three arrive at the controller as an array.
  const { component, calls } = buildTimebar();
  const one = { id: 'single' };
  await component.public.merge(one);
  await component.public.merge([{ id: 'a' }, { id: 'b' }]);
  await component.public.merge({ items: [{ id: 'w' }] });
  assert.deepStrictEqual(calls, [
    ['controller.merge', [one], '<resolve>'],
    ['controller.merge', [{ id: 'a' }, { id: 'b' }], '<resolve>'],
    ['controller.merge', [{ id: 'w' }], '<resolve>'],
  ]);
}
{
  // `load` DEMANDS A `{items}` OBJECT and rejects everything else -- and it rejects rather than
  // throwing synchronously, because the throw happens inside the promise executor.
  const { component, calls } = buildTimebar();
  for (const bad of [{}, { items: null }, { items: 0 }, 'x', 7, null, undefined, [1]]) {
    await assert.rejects(() => component.public.load(bad), /Unknown data format passed/,
      `${JSON.stringify(bad) ?? 'undefined'} is not loadable data`);
  }
  assert.deepStrictEqual(calls, [], 'the controller was never asked');
  // A non-empty `items` of any shape IS accepted -- the guard is presence and truthiness, nothing more.
  await component.public.load({ items: 'not-an-array' });
  assert.deepStrictEqual(calls, [['controller.load', { items: 'not-an-array' }, '<resolve>']]);
}
{
  // ZOOM DEFAULTS TO `in`, ANIMATED, OVER 200ms, and the caller's options are merged OVER those
  // defaults key by key rather than replacing them.
  const { component, calls } = buildTimebar();
  assert.strictEqual(await component.public.zoom(), 'zoom-resolved');
  await component.public.zoom('out');
  await component.public.zoom('out', { time: 50 });
  await component.public.zoom('in', { animate: false });
  await component.public.zoom(undefined, { time: 0 });
  assert.deepStrictEqual(calls, [
    ['controller.zoom', 'in', { animate: true, time: 200 }, '<resolve>'],
    ['controller.zoom', 'out', { animate: true, time: 200 }, '<resolve>'],
    ['controller.zoom', 'out', { time: 50, animate: true }, '<resolve>'],
    ['controller.zoom', 'in', { animate: false, time: 200 }, '<resolve>'],
    ['controller.zoom', 'in', { time: 0, animate: true }, '<resolve>'],
  ], 'a falsy direction becomes `in`; a supplied time or animate flag wins over the default');
}
{
  // `inRange` STRINGIFIES ITS ARGUMENT AND LOOKS THE RESULT UP IN THE MODEL'S ID COUNTS. A plain
  // object is read for its `id`; a `Date` or an array is NOT -- both are stringified whole, which is
  // the artifact's guard and would otherwise read `undefined` off them.
  const { component, context } = buildTimebar();
  const date = new Date(Date.UTC(2020, 0, 2));
  const array = [1, 2];
  // NO `undefined` KEY in this map, deliberately: an argument that is wrongly read for a `.id` it
  // does not have would look up `"undefined"`, and a map containing that key would hide the mistake.
  context.model.getIdcounts = () => ({
    7: 3, present: 1, zero: 0, [String(date)]: 5, [String(array)]: 5,
  });
  assert.strictEqual(component.public.inRange('present'), true);
  assert.strictEqual(component.public.inRange(7), true, 'a number is stringified');
  assert.strictEqual(component.public.inRange({ id: 7 }), true, 'an object is read for its id');
  assert.strictEqual(component.public.inRange(date), true, 'a Date is stringified, not read for .id');
  assert.strictEqual(component.public.inRange(array), true, 'and so is an array');
  assert.strictEqual(component.public.inRange('missing'), false);
  assert.strictEqual(component.public.inRange('zero'), false, 'a zero count is not in range');
  assert.strictEqual(component.public.inRange(null), false);
  assert.strictEqual(component.public.inRange(undefined), false);
  assert.strictEqual(component.public.inRange({ id: 'missing' }), false);
  // An object with NO id reads `undefined` off it and stringifies that, so it can match a chart that
  // really does count an item called "undefined". Pinned in a fixture of its own, because the key
  // has to be absent above.
  const { component: other, context: otherContext } = buildTimebar();
  otherContext.model.getIdcounts = () => ({ undefined: 9 });
  assert.strictEqual(other.public.inRange({}), true);
  assert.strictEqual(other.public.inRange(null), false,
    'but null and undefined are refused before the lookup, so they never reach that key');
  assert.strictEqual(other.public.inRange(undefined), false);
}
{
  // `setContainer` RESOLVES FIRST, THEN TELLS THE CANVAS API, THEN THE CONTROLLER -- both get the
  // SAME resolved element, and the canvas API goes first because the controller reads the element's
  // parent once it is attached.
  const { component, calls } = buildTimebar();
  const container = makeTimebarElement('div');
  component.public.setContainer(container);
  component.public.setContainer('known');
  component.public.setContainer(null);
  assert.deepStrictEqual(calls, [
    ['canvasApi.privateSetContainer', container], ['controller.setContainer', container],
    ['canvasApi.privateSetContainer', knownContainer], ['controller.setContainer', knownContainer],
    ['canvasApi.privateSetContainer', null], ['controller.setContainer', null],
  ], 'a string id is resolved to its element; null detaches');
  assert.throws(() => component.public.setContainer('nope'),
    /container element not found with id: nope/);
  assert.throws(() => component.public.setContainer({ not: 'an element' }),
    /container must be valid DOM element or element id/);
}
{
  // THE HIT TEST RUNS ON EVERY POINTER EVENT, INCLUDING MOVES. The guard reads
  // `pointerEvent.type === 'pointer-move'`, which is the CHART's own event name; `PointerInput`
  // hands over raw DOM types (`pointermove`), so the guard never fires. That is the artifact's own
  // wiring, reproduced rather than repaired -- pinned here so nobody "fixes" it into a real skip.
  // The coordinates are element-relative and in `(x, y)` order: the stub's rect is offset by
  // (10, 20), so a client point of (40, 55) must arrive as (30, 35).
  const { component, calls, element } = buildTimebar();
  const handlerFor = type => element.listeners.find(entry => entry[0] === type)[1];
  handlerFor('pointerdown')(pointerEventAt('pointerdown', 40, 55));
  handlerFor('pointermove')(pointerEventAt('pointermove', 41, 57));
  assert.deepStrictEqual(calls.filter(call => call[0] === 'controller.hittest'), [
    ['controller.hittest', 30, 35],
    ['controller.hittest', 31, 37],
  ], 'both events hit-tested, x then y, relative to the element');
  assert.ok(component.public.inRange !== undefined);
}
{
  // DESTRUCTION, AS ONE ORDERED SCRIPT. Detach first (so nothing repaints into a live canvas), then
  // the pointer listeners, then the controller, then the component registry -- and only then is the
  // returned object poisoned. Every member becomes the SAME `throwDestroyed`, including the ones
  // that were erased seams.
  const { component, calls, element } = buildTimebar();
  const unregisters = [];
  component.internal.api.privateSetRemoveComponentReference(() => {
    calls.push(['removeComponentReference']);
    unregisters.push(true);
  });
  const documentListenerCount = timebarDocumentListeners.length;
  assert.ok(element.listeners.length > 0 && documentListenerCount > 0, 'listeners were attached');
  calls.length = 0;
  component.public.destroy();
  assert.deepStrictEqual(calls, [
    ['canvasApi.privateSetContainer', null],
    ['controller.setContainer', null],
    ['controller.destroy'],
    ['removeComponentReference'],
  ]);
  assert.strictEqual(unregisters.length, 1);
  assert.strictEqual(element.listeners.length, 0, 'the element listeners are gone');
  assert.strictEqual(timebarDocumentListeners.length, documentListenerCount - 2,
    'and this component\'s two document ones too');
  const members = Object.keys(component.public);
  assert.strictEqual(members.length, 20);
  members.forEach(member => {
    assert.strictEqual(component.public[member], throwDestroyed, `${member} is poisoned`);
  });
  assert.throws(() => component.public.load({ items: [] }), /Time bar has been destroyed/);
  assert.throws(() => component.public.clear(), /Time bar has been destroyed/);
  // The internal surface is a SEPARATE copy and is deliberately not poisoned: the component builder
  // still holds it while it tears itself down.
  assert.strictEqual(typeof component.internal.api.load, 'function');
  assert.notStrictEqual(component.internal.api.load, throwDestroyed);
  // A component with no registry callback destroys just as happily -- the callback is optional.
  const second = buildTimebar();
  second.component.public.destroy();
  assert.deepStrictEqual(second.calls.slice(-2),
    [['controller.setContainer', null], ['controller.destroy']]);
}

{
  // THE PROMISE RESOLVES ON THE CONTROLLER'S CALLBACK, AND `load` STOPS THERE. The controller calls
  // back asynchronously in reality, so the executor must RETURN after handing over; falling through
  // to the "unknown data format" throw would reject a load that is merely still in flight. A
  // recorder that calls back synchronously cannot see that, so this one defers.
  const { component, calls } = buildTimebar();
  const context = component.internal.api;
  assert.strictEqual(typeof context.load, 'function');
  let deferred;
  const controller = buildTimebar();
  controller.controller.load = (data, resolve) => {
    calls.push(['controller.load', data]);
    deferred = resolve;
  };
  const pending = controller.component.public.load({ items: [{ id: 'slow' }] });
  assert.deepStrictEqual(calls, [['controller.load', { items: [{ id: 'slow' }] }]]);
  assert.strictEqual(typeof deferred, 'function', 'the resolve callback was handed over');
  deferred('later');
  assert.strictEqual(await pending, 'later', 'and the promise settles on it, not before');
}
{
  // THE REAL MODEL IS WIRED TO BOTH BUSES, THE RIGHT WAY ROUND. The legacy registry takes
  // positional arguments and the modern bus takes a payload object; they are not interchangeable, so
  // a swapped pair would call `trigger` on the bus that has no `trigger`. Driven through the model
  // the factory actually built, reached by the context seam.
  const { component, context } = buildTimebar();
  const modern = [];
  const legacy = [];
  context.events.on('change', payload => modern.push(['change', payload]));
  context.legacyEvents.bind('change', (...args) => legacy.push(['change', ...args]));
  context.model.setSize(400, 80);
  context.model.setOuter(Date.UTC(2019, 11, 25), Date.UTC(2020, 0, 10));
  context.model.setInner(Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 6));
  context.model.triggerTimeBarChanged('api');
  assert.deepStrictEqual(modern, [['change', { type: 'api' }]], 'the modern bus gets a payload');
  assert.deepStrictEqual(legacy, [['change']], 'the legacy one gets a bare name');
  // THE HISTOGRAM AND SMOOTH-AREA BUILDERS ARE WIRED THE RIGHT WAY ROUND TOO. Both are hooks on the
  // model and both fill a cache in place, so only their output tells them apart: the smooth area
  // samples each histogram bar many times over, which is why its bar count is the larger one.
  const histogram = context.model.getHistogram();
  const smooth = context.model.getSmoothArea();
  assert.deepStrictEqual([histogram.count, histogram.bars.length], [21, 22],
    'one bar past the range end, so count is one less than bars');
  assert.deepStrictEqual([smooth.count, smooth.bars.length], [401, 402],
    'and the smooth area is sampled 20 times per bar');
  // `_getItems` IS THE MODEL'S ITEM LIST, not its id counts: an array of parsed items.
  const loaded = context.model.load({ items: [
    { id: 'a', type: 'node', dt: [Date.UTC(2020, 0, 1)] },
    { id: 'b', type: 'node', dt: [Date.UTC(2020, 0, 5)] },
  ] });
  assert.deepStrictEqual(loaded, { t1: Date.UTC(2020, 0, 1), t2: Date.UTC(2020, 0, 6) },
    'load reports the inner range it settled on');
  assert.deepStrictEqual(component.internal.api._getItems().map(item => [item.id, item.t]), [
    ['a', Date.UTC(2020, 0, 1)], ['b', Date.UTC(2020, 0, 5)],
  ]);
  // `privateXToT` AND `privateTToX` ARE NOT INTERCHANGEABLE: one takes a pixel and returns a time,
  // the other the reverse, and a fixture where either could pass for the other proves nothing.
  assert.strictEqual(component.internal.api.privateXToT(5), 1577631600000,
    'a pixel maps into the outer range');
  assert.strictEqual(component.internal.api.privateTToX(Date.UTC(2020, 0, 3)), 180,
    'and a time maps back to a pixel');
}

console.log('suite-timebar: all assertions passed');
