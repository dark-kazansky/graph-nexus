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
} from '../src/timebar/timebarOptions.js';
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
} from '../src/timebar/timebarDrawing.js';
import { createTimebarModel } from '../src/timebar/timebarModel.js';
import { createTimebarController } from '../src/timebar/timebarController.js';
import * as pointer from '../src/timebar/timebarPointer.js';
import { throwDestroyed } from '../src/timebar/timebarComponent.js';
import { drawSmoothArea } from '../src/timebar/canvasSmoothArea.js';
import { PathCommand } from '../src/core/constants.js';
import { scaleAlpha } from '../src/core/color.js';
import { CATEGORY_PALETTE, TIME_UNIT, darkenPalette } from '../src/core/dateFormat.js';
import { CURSOR_ASSETS } from '../src/export/cursorAssets.js';
// `applyFont` is the only observer of the font cache `privateSetSize` clears; see the resize block.
import { applyFont } from '../src/chart/textMeasurement.js';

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
  //
  // THE TWO MESSAGES MUST BE TOLD APART. `/both dt1 and dt2/` is a prefix of BOTH of them —
  // "both dt1 and dt2 dates must be passed." and "both dt1 and dt2 must be dates, timestamps or
  // ranges." — so it cannot see the missing/absent MISSING-ARGUMENT guard at all: with that guard
  // deleted, `undefined` simply fails the type test instead and throws the other message. Every
  // expectation below is anchored on the part of the message that differs.
  const MISSING = /^range error: both dt1 and dt2 dates must be passed\.$/;
  const WRONG_TYPE = /^range error: both dt1 and dt2 must be dates, timestamps or ranges\.$/;
  // `assert.throws` matches a RegExp against `String(error)`, which carries the `Error: ` prefix,
  // so the exact message is compared by hand rather than anchored in the pattern.
  const throwsExactly = (pattern, body, what) => assert.throws(body, error => {
    assert.ok(error instanceof Error, what);
    assert.match(error.message, pattern, `${what}: wrong message: ${error.message}`);
    return true;
  }, what);
  // The missing-argument guard tests dt1 and dt2 INDEPENDENTLY, so each end has to be checked on
  // its own; a guard that only looks at the other end still passes a one-sided case.
  [
    [[JAN_01], 'dt2 omitted'],
    [[JAN_01, null], 'dt2 null'],
    [[JAN_01, undefined], 'dt2 explicitly undefined'],
    [[null, JAN_31], 'dt1 null'],
    [[undefined, JAN_31], 'dt1 explicitly undefined'],
    // Passing an explicit undefined still takes the SETTER path, because the test is on
    // `arguments.length`, not on the value.
    [[undefined, undefined], 'both undefined'],
    [[null, null], 'both null'],
  ].forEach(([args, what]) => {
    throwsExactly(MISSING, () => controller.range(...args), what);
  });
  // The type test is likewise two-sided: a bad dt1 with a good dt2, and a good dt1 with a bad dt2.
  ['2020-01-01', JAN_01 + 0.5, new Date(NaN), true, {}, [JAN_01]].forEach(bad => {
    throwsExactly(WRONG_TYPE, () => controller.range(bad, JAN_31), `bad dt1: ${String(bad)}`);
    throwsExactly(WRONG_TYPE, () => controller.range(JAN_01, bad), `bad dt2: ${String(bad)}`);
  });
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
  // `assert.ok(modern.length > 0)` used to stand here, which is true of the right answer and of
  // almost every wrong one. The bus traffic is asserted exactly instead.
  const playback = modern.filter(entry => entry[0] !== 'redraw');
  assert.deepStrictEqual(playback.map(entry => entry[0]),
    ['play', 'pause', 'play', 'pause', 'play', 'pause', 'play', 'pause'],
    'four starts and four stops, alternating, one pair per entry point');
  assert.deepStrictEqual(playback.map(entry => entry[1]),
    [{ type: 'normal' }, undefined, { type: 'extend' }, undefined,
      { type: 'normal' }, undefined, { type: 'extend' }, undefined],
    'and the start payloads carry the mode under `type`, `pause` carrying nothing');
}
{
  // BOTH PREDICATES MUST BE FALSE WHILE STOPPED — which is the whole reason the pair splits on
  // `playingExtend` rather than one of them simply BEING it. `settings.playingExtend` is on the
  // SHARED settings object, written by the click actions and by the pointer bindings, so it can
  // legitimately be true while the controller is not playing; the `playing &&` conjunct is what
  // stops the extend button rendering as "pause" over a stopped bar.
  const { controller, settings } = createControllerHarness();
  settings.playingExtend = true;
  assert.strictEqual(controller.isPlaying(), false);
  assert.strictEqual(controller.isPlayingExtend(), false,
    'stopped but with extend latched: still not playing-extend');
  assert.strictEqual(controller.isPlayingFixed(), false, 'and not playing-fixed either');
  // The same after a pause that the model, not the user, provoked.
  controller.play({ extend: true });
  assert.strictEqual(controller.isPlayingExtend(), true);
  controller.pause();
  settings.playingExtend = true;
  assert.strictEqual(controller.isPlayingExtend(), false);
}
{
  // THE ORDER OF `play`: BOTH BUSES ARE TOLD BEFORE PLAYBACK STATE CHANGES. Nothing inside
  // `startPlaybackAnimation` touches a recorded double, so the ordering is invisible to a
  // bucketed or call-shape assertion — the only witness is a listener that READS the controller
  // at fire time. A `play` handler that saw `isPlaying()` already true could not distinguish a
  // fresh start from a re-entrant one.
  const harness = createControllerHarness();
  const { controller } = harness;
  const observed = [];
  // `events.fire` is resolved at call time, so patching the double after construction works.
  const realFire = harness.events.fire;
  harness.events.fire = (name, payload) => {
    observed.push([name, controller.isPlaying(), controller.isPlayingExtend()]);
    return realFire.call(harness.events, name, payload);
  };
  const realTrigger = harness.legacyEvents.trigger;
  harness.legacyEvents.trigger = (...args) => {
    observed.push([`legacy:${args[0]}`, controller.isPlaying(), controller.isPlayingExtend()]);
    return realTrigger.apply(harness.legacyEvents, args);
  };
  controller.play({ extend: true });
  assert.deepStrictEqual(observed, [
    ['legacy:play', false, false],
    ['play', false, false],
  ], 'both buses see the controller still STOPPED; the animation is installed afterwards');
  assert.strictEqual(controller.isPlaying(), true, 'and it is playing once `play` returns');
  observed.length = 0;
  controller.pause();
  assert.deepStrictEqual(observed, [
    ['legacy:pause', false, false],
    ['pause', false, false],
  ], 'and `pause` clears the state BEFORE announcing, so a handler never sees a stale true');
}
{
  // THE CLICK ACTIONS SET `settings.playingExtend` *BEFORE* CALLING `play`, and that is only
  // observable to a listener, because `startPlaybackAnimation` unconditionally reassigns the same
  // flag from its own argument a moment later. Reading the flag AFTER `play` returns therefore
  // cannot distinguish the pre-assignment from its absence — both end on the same value — so the
  // two lines in `doClickAction` look like dead stores until a `play` handler consults the shared
  // settings, which is the object the drawing module and the pointer bindings both read.
  const harness = createControllerHarness();
  const { controller, settings } = harness;
  const seen = [];
  const realTrigger = harness.legacyEvents.trigger;
  harness.legacyEvents.trigger = (...args) => {
    if (args[0] === 'play') seen.push(['legacy', settings.playingExtend]);
    return realTrigger.apply(harness.legacyEvents, args);
  };
  const realFire = harness.events.fire;
  harness.events.fire = (name, payload) => {
    if (name === 'play') seen.push(['modern', settings.playingExtend]);
    return realFire.call(harness.events, name, payload);
  };
  controller.doClickAction('_tbplayextend');
  assert.deepStrictEqual(seen, [['legacy', true], ['modern', true]],
    '_tbplayextend has already latched the flag by the time the buses are told');
  controller.pause();
  seen.length = 0;
  controller.doClickAction('_tbplay');
  assert.deepStrictEqual(seen, [['legacy', false], ['modern', false]],
    'and _tbplay has already cleared it');
  // The reverse order proves the pre-assignment is what the listener sees, not a leftover: latch
  // extend, stop, then a plain play — the flag is false at fire time even though the previous
  // playback left it true.
  controller.pause();
  controller.doClickAction('_tbplayextend');
  assert.strictEqual(settings.playingExtend, true);
  controller.pause();
  settings.playingExtend = true;
  seen.length = 0;
  controller.doClickAction('_tbplay');
  assert.deepStrictEqual(seen, [['legacy', false], ['modern', false]],
    '_tbplay clears a stale latch before announcing, not after');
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

/* ------------------------------------ the controller's canvas-bearing harness

 * THE GROUND RULE, RESTATED TO ALLOW A *PINNED* CLOCK.
 *
 * The suite's "no wall clock" rule exists so that nothing here depends on *when* it runs. Taken as
 * "never let `new Date()` execute" it made `privateInit` unreachable, because artifact 24606 seeds
 * the initial inner range with `toUtcTimestamp(new Date())` — and `privateInit` is the only builder
 * of the canvas target, the layer stack and the shadow hit tester, so `draw`, `privateSetSize`,
 * `destroy`, `setContainer`, `hittest` and `options({_showShadowCanvas})` were all unreachable with
 * it, which is also why three `timebarComponent` mutants were left unresolved.
 *
 * Resolved by PINNING the clock rather than by avoiding it. `withPinnedClock` swaps
 * `globalThis.Date` for a subclass whose zero-argument constructor answers one fixed instant;
 * every other constructor form, and every static, is inherited unchanged. The rule's intent is
 * preserved exactly — the suite gives the same answer at any moment, on any host, in any zone —
 * while the module's own `new Date()` becomes an assertable value rather than a wall.
 *
 * This is a FIXTURE technique. No seam was added to the module and `src/` is untouched.
 */
const REAL_DATE = Date;
const PINNED_NOW = Date.UTC(2020, 1, 20, 3, 4, 5, 6);

/**
 * Reads a `Date`'s LOCAL fields as though they were UTC. The suite's own copy, so the expectation
 * for `privateInit`'s seed range is not computed by the very function under test.
 */
const localFieldsAsUtc = date => Date.UTC(
  date.getFullYear(), date.getMonth(), date.getDate(),
  date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds(),
);

function withPinnedClock(body) {
  class PinnedDate extends REAL_DATE {
    constructor(...args) {
      if (args.length === 0) super(PINNED_NOW);
      else super(...args);
    }
  }
  PinnedDate.now = () => PINNED_NOW;
  globalThis.Date = PinnedDate;
  try {
    return body(PINNED_NOW);
  } finally {
    globalThis.Date = REAL_DATE;
  }
}

// The pin covers `new Date()` and leaves everything else alone, including `instanceof`.
withPinnedClock(now => {
  assert.strictEqual(new Date().getTime(), now);
  assert.strictEqual(new Date(7).getTime(), 7, 'an explicit argument still wins');
  assert.strictEqual(Date.UTC(2020, 0, 1), JAN_01, 'the statics are inherited');
  assert.ok(new Date() instanceof Date);
});
assert.strictEqual(new Date(JAN_01).getTime(), JAN_01, 'and the real clock is back afterwards');

/**
 * A DOM-element double sufficient for `reparentElement`. Deliberately not the component harness's
 * one, which lives further down the file and only after the DOM globals are installed.
 */
function makeControllerElement(tag) {
  const element = {
    tag,
    children: [],
    parentNode: null,
    appendChild(child) { element.children.push(child); child.parentNode = element; return child; },
    removeChild(child) {
      element.children = element.children.filter(entry => entry !== child);
      child.parentNode = null;
      return child;
    },
  };
  return element;
}

/**
 * Histogram, smooth-area and layout fixtures for the hit-point lookups `getPointerEventInfo` runs.
 * Every number is distinct: the two bars have different values, the aggregate and selection maxima
 * differ, the two group bands differ, and the smooth area's values differ from the histogram's — so
 * an aggregate/selection or histogram/smooth-area mix-up changes the answer rather than agreeing
 * with it. `count` is 2 with three bars, which is the model's own one-past-the-end shape.
 */
const HIT_HISTOGRAM = {
  count: 2,
  bars: [
    { x: 0, value: 4, groupValues: [1, 3] },
    { x: 20, value: 8, groupValues: [5, 3] },
    { x: 40, value: 0, groupValues: [0, 0] },
  ],
  maxvalue: 8,
  maxselvalue: 6,
  selvalues: [[1, 2], [3, 6]],
};
const HIT_SMOOTH = {
  count: 2,
  bars: [{ x: 0, value: 2 }, { x: 20, value: 9 }, { x: 40, value: 0 }],
  maxvalue: 9,
};
const HIT_BOUNDS = { histogram: { ybase: 100, maxbarh: 50, maxselh: 30 } };

/**
 * A controller over doubles for EVERY collaborator, all recording into ONE ordered `calls` array,
 * so a call's position is observable and not merely its presence. Every fixture value is distinct
 * and non-zero, and the clamp is deliberately not the identity.
 */
function createStubController(overrides = {}) {
  const calls = [];
  const record = (name, result) => (...args) => {
    calls.push([name, ...args]);
    return typeof result === 'function' ? result(...args) : result;
  };
  const state = {
    inner: { t1: 1000, t2: 5000 },
    outer: { t1: 400, t2: 6400 },
    moved: true,
    pending: false,
    sliders: 'fixed',
    type: 'histogram',
    inBar: true,
    legacyReturns: false,
    dataRange: { t1: 1100, t2: 4900 },
    rangeForIds: { t1: 2200, t2: 2600 },
    hitBar: 'histogram',
    // 0 by default so every hover assertion elsewhere sees an unthrottled pass-through. Overridden
    // to a real interval in the one block that checks `settings.hoverTime` is actually the throttle
    // period — with it hardcoded to 0 in the fixture, `throttle(fn, settings.hoverTime)` and
    // `throttle(fn, 0)` are the same function and the setting is untested.
    hoverTime: 0,
    ...overrides,
  };
  const events = {
    fire: (name, payload) => calls.push(['fire', name, payload]),
    privateFire: name => calls.push(['privateFire', name]),
  };
  const legacyEvents = {
    trigger: (...args) => {
      calls.push(['legacy', ...args]);
      return state.legacyReturns;
    },
  };
  const model = {
    setSize: record('setSize'),
    setInner: record('setInner', (t1, t2) => { state.inner = { t1, t2 }; }),
    setOuter: record('setOuter', (t1, t2) => { state.outer = { t1, t2 }; }),
    // `outer` is deliberately a different range from `inner`, so a getter swap is visible.
    getInnerRange: record('getInnerRange', () => ({ ...state.inner })),
    getOuterRange: record('getOuterRange', () => ({ ...state.outer })),
    // NOT the identity, and asymmetric: dropping the clamp, or swapping its ends, has to show.
    limitInnerRange: record('limitInnerRange', (t1, t2) => ({ t1: t1 + 11, t2: t2 - 17 })),
    nextPage: record('nextPage', dir => (dir === 'back' ? { t1: 200, t2: 300 } : { t1: 700, t2: 900 })),
    // LOAD-BEARING DOUBLE: this one really MOVES the range. `createScrollDragger` adds a
    // `+ (startT1 - current.t1)` accumulator term that cancels whatever the last frame applied, and
    // against a double that ignores its argument that term is invisible — which is the exact shape
    // of the omitted-pan-accumulator port error found elsewhere in this project.
    offsetRanges: record('offsetRanges', offset => {
      state.inner = { t1: state.inner.t1 + offset, t2: state.inner.t2 + offset };
      return state.moved;
    }),
    getTimeRate: record('getTimeRate', () => 2),
    triggerTimeBarChanged: record('triggerTimeBarChanged'),
    load: record('load'),
    merge: record('merge'),
    removeItem: record('removeItem'),
    updateOptions: record('updateOptions'),
    inMainBarOrHistogram: record('inMainBarOrHistogram', () => state.inBar),
    // The explicit `bar` argument shifts the answer by 7, so the SECOND, re-resolving call a
    // selection-line hit makes is distinguishable from the first.
    findRange: record('findRange', (x, y, bar) => ({
      t1: x * 100 + (bar ? 7 : 0),
      t2: x * 100 + 60 + (bar ? 7 : 0),
      bar: bar || state.hitBar,
    })),
    // Inverses of each other, but not the identity and not each other: one multiplies, one divides.
    xtot: record('xtot', x => x * 10),
    ttox: record('ttox', t => t / 10),
    getSideLimits: record('getSideLimits',
      side => (side === 't1' ? { min: 100, max: 2000 } : { min: 3000, max: 9000 })),
    setInnerRangeSide: record('setInnerRangeSide'),
    getRangeForIds: record('getRangeForIds', () => state.rangeForIds),
    dataRange: record('dataRange', () => state.dataRange),
    fitHistogramBarsExactly: record('fitHistogramBarsExactly', r => ({ t1: r.t1 - 3, t2: r.t2 + 5 })),
    getSmoothArea: record('getSmoothArea', () => HIT_SMOOTH),
    getBounds: record('getBounds', () => HIT_BOUNDS),
    getHistogram: record('getHistogram', () => HIT_HISTOGRAM),
  };
  const settings = {
    // Distinct, non-equal and non-default, so no two of them can stand in for each other.
    get hoverTime() { return state.hoverTime; },
    defaultPlaySpeed: 41,
    defaultAnimationTime: 700,
    fixedSideFactor: 0.25,
    sliderReleaseTime: 333,
    playingExtend: false,
    options: {
      heightChange: { animate: false, time: 250 },
      playSpeed: 0,
      get sliders() { return state.sliders; },
      get type() { return state.type; },
    },
    setOptions: record('setOptions'),
    getOptions: record('getOptions', () => 'the-options'),
  };
  const imageStore = {
    get: record('imageStore.get'),
    hasPendingImages: record('hasPendingImages', () => state.pending),
    destroy: record('imageStore.destroy'),
    createImageLookup: () => ({}),
  };
  const drawing = { generate: record('generate') };
  const hooks = {
    applyZoomStep: record('applyZoomStep'),
    getWidgets: record('getWidgets', 'widgets'),
    ...(overrides.hooks || {}),
  };
  const controller = createTimebarController(
    events, legacyEvents, model, drawing, settings, imageStore, hooks,
  );
  return { calls, state, controller, model, settings, imageStore, drawing, record };
}

/** A 2D-context double that records every method call, in order, into the shared script. */
function createCanvasTargetDouble(calls, label, pixel = [0, 0, 0, 255]) {
  const canvas = makeControllerElement(`${label}-canvas`);
  canvas.width = 640;
  canvas.height = 128;
  return {
    webgl: false,
    canvas,
    save: (...a) => calls.push([`${label}.save`, ...a]),
    restore: (...a) => calls.push([`${label}.restore`, ...a]),
    setTransform: (...a) => calls.push([`${label}.setTransform`, ...a]),
    clearRect: (...a) => calls.push([`${label}.clearRect`, ...a]),
    getImageData: (...a) => {
      calls.push([`${label}.getImageData`, ...a]);
      return { data: pixel };
    },
  };
}

/**
 * Runs `privateInit` under the pinned clock and hands back everything it built. `createCanvas` is
 * recorded because `buildLayersAndShadow` asks it for a `willReadFrequently` SHADOW canvas at the
 * current pixel size, and each of those three facts is a decision the module makes.
 */
function initController(harness, { width = 640, height = 128, pixel } = {}) {
  const { calls } = harness;
  const target = createCanvasTargetDouble(calls, 'target');
  const shadowContexts = [];
  const createCanvas = (w, h, isShadow, attributes) => {
    calls.push(['createCanvas', w, h, isShadow, attributes]);
    const context = {
      getImageData: (...a) => {
        calls.push(['shadow.getImageData', ...a]);
        return { data: pixel || [0, 0, 0, 255] };
      },
    };
    shadowContexts.push(context);
    return { context2d: context };
  };
  const setCursor = cursor => calls.push(['setCursor', cursor]);
  const onContainerMoved = () => calls.push(['onContainerMoved']);
  withPinnedClock(() => {
    harness.controller.privateInit(target, width, height, createCanvas, setCursor, onContainerMoved);
  });
  return { target, createCanvas, setCursor, onContainerMoved, shadowContexts };
}

/**
 * A stub controller that has already been through `privateInit`, with the init script discarded.
 * Needed wherever `setCursor` matters: before `privateInit` the closure's setter is a no-op default,
 * so a MISSING `setCursor` call is indistinguishable from a made one — exactly the "a double that
 * omits a method cannot witness a call to it" trap.
 */
function createInitedStub(overrides) {
  const harness = createStubController(overrides);
  const built = initController(harness);
  // `privateInit` seeds the inner range, so put the fixture ranges back before anything reads them.
  harness.model.setInner(1000, 5000);
  harness.model.setOuter(400, 6400);
  harness.calls.length = 0;
  return { ...harness, ...built };
}

{
  // `privateInit`, AS ONE ORDERED SCRIPT. The order is load-bearing: the layer stack and the
  // shadow tester exist before anything can draw, the seed range is set only once the model knows
  // its pixel size, and the image preload comes last because it ends in a redraw request that
  // would otherwise paint an unsized bar.
  const harness = createStubController();
  const { target } = initController(harness);
  const seedStart = localFieldsAsUtc(new Date(2011, 4, 6));
  const seedEnd = localFieldsAsUtc(new Date(PINNED_NOW));
  const script = harness.calls;
  assert.deepStrictEqual(script[0], ['setSize', 640, 128], 'the model is sized first');
  assert.deepStrictEqual(script[1],
    ['createCanvas', 640, 128, true, { willReadFrequently: true }],
    'then ONE shadow canvas, at the canvas size, read-optimised');
  assert.deepStrictEqual(script[2], ['setInner', seedStart, seedEnd],
    'the seed range is a fixed 2011-05-06 through NOW, in that order');
  // Sixteen preloads: eight buttons in each of the two themes, light first.
  const preloads = script.slice(3, 19);
  assert.deepStrictEqual(preloads.map(call => call[0]), new Array(16).fill('imageStore.get'));
  assert.deepStrictEqual(preloads.map(call => call.slice(2)), new Array(16).fill([false, true]),
    'every preload is (asset, false, true)');
  const light = harness.controller.imageNames();
  const dark = harness.controller.imageNamesDM();
  assert.deepStrictEqual(preloads.map(call => call[1]), [
    ...Object.values(light).map(name => CURSOR_ASSETS[name]),
    ...Object.values(dark).map(name => CURSOR_ASSETS[name]),
  ], 'and it is the ASSET DATA fetched, keyed through CURSOR_ASSETS, light theme first');
  assert.deepStrictEqual(script[19], ['privateFire', 'redraw'], 'the preload ends in a redraw');
  assert.strictEqual(script.length, 20, 'and nothing else happens at all');
  assert.strictEqual(harness.controller.getCanvas(), target,
    'the canvas target given to privateInit is the one the facade hands out');
  // A real span, in the right order, with the two ends genuinely different magnitudes.
  assert.ok(seedStart < seedEnd);
  assert.deepStrictEqual(harness.state.inner, { t1: seedStart, t2: seedEnd });
}
{
  // THE CURSOR TABLE. Built by `privateInit`, so it is empty until then — which is why
  // `setCursorByType` answers `auto` for everything beforehand.
  const before = createStubController();
  before.controller.setCursorByType('left');
  before.controller.setCursorByType('fit');
  assert.deepStrictEqual(before.calls, [],
    'with no setCursor supplied yet, the default no-op setter is called');
  const harness = createStubController();
  initController(harness);
  harness.calls.length = 0;
  const grab = `url("${CURSOR_ASSETS['openhand.png']}"), pointer`;
  ['left', 'right', 'fit', 'zoomout', 'zoomin', 'prev', 'pause', 'play', 'playextend', 'next',
    'scale', 'bar', null, undefined, ''].forEach(type => harness.controller.setCursorByType(type));
  assert.deepStrictEqual(harness.calls, [
    ['setCursor', grab], ['setCursor', grab],
    ['setCursor', 'pointer'], ['setCursor', 'pointer'], ['setCursor', 'pointer'],
    ['setCursor', 'pointer'], ['setCursor', 'pointer'], ['setCursor', 'pointer'],
    ['setCursor', 'pointer'], ['setCursor', 'pointer'],
    ['setCursor', 'auto'], ['setCursor', 'auto'],
    ['setCursor', 'auto'], ['setCursor', 'auto'], ['setCursor', 'auto'],
  ], 'the two grips get the open hand, the eight buttons `pointer`, everything else `auto`');
  // The table keys are the ids with `_tb` REMOVED, so the raw ids miss it.
  harness.calls.length = 0;
  harness.controller.setCursorByType('_tbfit');
  harness.controller.setCursorByType('_tbleft');
  assert.deepStrictEqual(harness.calls, [['setCursor', 'auto'], ['setCursor', 'auto']]);
}
{
  // `draw`, AS ONE ORDERED SCRIPT. Generate the primitives, THEN clear, THEN paint — clearing
  // after the paint would blank the frame, and `clearCanvas` is called on the canvas TARGET, whose
  // own save / setTransform / clearRect / restore sequence is recorded here in place.
  const harness = createStubController();
  const { target } = initController(harness);
  harness.calls.length = 0;
  harness.controller.draw(true);
  assert.deepStrictEqual(harness.calls.map(call => call[0]), [
    'hasPendingImages', 'generate',
    'target.save', 'target.setTransform', 'target.clearRect', 'target.restore',
  ], 'pending check, generate, then the clear — in that order and nothing else');
  const generate = harness.calls.find(call => call[0] === 'generate');
  assert.strictEqual(generate.length, 8, 'seven arguments');
  assert.strictEqual(generate[1], harness.controller, 'the FACADE first, so drawing can call back');
  assert.strictEqual(generate[2], harness.model);
  assert.strictEqual(generate[3], target, 'the canvas target');
  assert.strictEqual(typeof generate[4].setShadowColourMap, 'function', 'then the layer stack');
  assert.strictEqual(generate[5], harness.settings);
  assert.deepStrictEqual(generate[6], { x: -1, y: -1 }, 'then the LIVE pointer, off-canvas');
  assert.strictEqual(generate[7], undefined, 'then the hovered id, unset');
  assert.deepStrictEqual(harness.calls[3].slice(1), [1, 0, 0, 1, 0, 0], 'the transform is reset');
  assert.deepStrictEqual(harness.calls[4].slice(1), [0, 0, 640, 128],
    'and the clear covers the whole canvas ELEMENT, read off it rather than from the pixel size');
  // `shouldDraw` false is a hard return, before even the pending check.
  harness.calls.length = 0;
  harness.controller.draw(false);
  harness.controller.draw(undefined);
  harness.controller.draw(0);
  assert.deepStrictEqual(harness.calls, [], 'a falsy flag draws nothing and asks for nothing');
}
{
  // A PENDING IMAGE POSTPONES THE FRAME RATHER THAN DRAWING A HOLEY ONE: ask for a redraw and
  // return, so nothing is generated and the canvas keeps the previous frame.
  const harness = createStubController({ pending: true });
  initController(harness);
  harness.calls.length = 0;
  harness.controller.draw(true);
  assert.deepStrictEqual(harness.calls, [['hasPendingImages'], ['privateFire', 'redraw']]);
}
{
  // THE HIT TEST IS A PASS-THROUGH TO THE SHADOW TESTER, AND ITS SEARCH SPIRAL IS OBSERVABLE.
  // The tester is built with `(shadowContext, canvasTarget, null, null)`: the null fourth argument
  // is what leaves the 2D search path in play, and the null third is the draw state handed back to
  // the caller's own `drawShadowCanvas`.
  const harness = createStubController();
  const { target } = initController(harness);
  harness.calls.length = 0;
  const shadowDraws = [];
  const renderSource = { drawShadowCanvas: (...args) => shadowDraws.push(args) };
  assert.strictEqual(harness.controller.hittest(30, 40, renderSource), null,
    'an unallocated colour is a miss');
  assert.deepStrictEqual(shadowDraws.length, 1, 'and the shadow canvas is redrawn exactly once');
  assert.strictEqual(shadowDraws[0].length, 2);
  assert.strictEqual(shadowDraws[0][1], null, 'the draw state is null');
  assert.deepStrictEqual(harness.calls.filter(call => call[0] === 'shadow.getImageData'), [
    ['shadow.getImageData', 30, 40, 1, 1],
    ['shadow.getImageData', 29, 39, 1, 1],
    ['shadow.getImageData', 28, 38, 1, 1],
    ['shadow.getImageData', 27, 37, 1, 1],
    ['shadow.getImageData', 26, 36, 1, 1],
    ['shadow.getImageData', 25, 35, 1, 1],
  ], 'x then y, six one-pixel reads, stepping one pixel at a time');
  // A second test reuses the frame; a `draw` marks it dirty and the next test redraws.
  shadowDraws.length = 0;
  harness.controller.hittest(30, 40, renderSource);
  assert.strictEqual(shadowDraws.length, 0, 'not stale, so no redraw');
  harness.controller.draw(true);
  harness.controller.hittest(30, 40, renderSource);
  assert.strictEqual(shadowDraws.length, 1, 'draw() ends by marking the shadow canvas dirty');
  // `_showShadowCanvas` mirrors it onto the VISIBLE target, which is a second draw per frame with
  // the canvas target standing in for a context.
  shadowDraws.length = 0;
  assert.strictEqual(harness.controller.options({ _showShadowCanvas: true }), 'the-options');
  harness.controller.draw(true);
  harness.controller.hittest(30, 40, renderSource);
  assert.deepStrictEqual(shadowDraws.map(args => args[0] === target), [true, false],
    'the debug copy is drawn FIRST, into the canvas target, then the real shadow read');
  shadowDraws.length = 0;
  harness.controller.options({ _showShadowCanvas: false });
  harness.controller.draw(true);
  harness.controller.hittest(30, 40, renderSource);
  assert.deepStrictEqual(shadowDraws.map(args => args[0] === target), [false],
    'and switching it off again stops the mirror');
}
{
  // `options`, AS ONE ORDERED SCRIPT. Set, tell the model to re-derive, then ask for a redraw, then
  // the callback — and answer with the store's own options, not the argument.
  const harness = createStubController();
  initController(harness);
  harness.calls.length = 0;
  // The callback records into the SHARED script rather than a private array, so its position is
  // observable. Held separately it could only be checked for "did it run", and the ordering claim in
  // the comment above — callback BEFORE the answer is read — would go untested.
  const callbackArgs = [];
  assert.strictEqual(
    harness.controller.options({ playSpeed: 30 }, (...args) => {
      callbackArgs.push(args);
      harness.calls.push(['callback', ...args]);
    }),
    'the-options',
  );
  assert.deepStrictEqual(harness.calls, [
    ['setOptions', { playSpeed: 30 }],
    ['updateOptions'],
    ['privateFire', 'redraw'],
    // THE CALLBACK RUNS BEFORE THE RETURN VALUE IS READ, so a callback that itself changes the
    // options sees its own change reflected in what `options` answers.
    ['callback', undefined],
    ['getOptions'],
  ], 'no debugCanvas call, because `_showShadowCanvas` was not among the keys');
  assert.deepStrictEqual(callbackArgs, [[undefined]],
    'the callback runs synchronously, with `callSync`\'s single undefined argument');
  // The GETTER form touches neither the store nor the model and does not redraw.
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.options(), 'the-options');
  harness.controller.options(null);
  harness.controller.options(0);
  assert.deepStrictEqual(harness.calls, [['getOptions'], ['getOptions'], ['getOptions']]);
  // The `_showShadowCanvas` test is `'in'`, so a FALSE value still takes the branch.
  harness.calls.length = 0;
  harness.controller.options({ _showShadowCanvas: false });
  assert.deepStrictEqual(harness.calls.map(call => call[0]),
    ['setOptions', 'updateOptions', 'privateFire', 'getOptions']);
}
{
  // `privateSetSize`, AS ONE ORDERED SCRIPT. Read the range BEFORE the rebuild, rebuild, then put
  // the same range back through the full setter so the new pixel width re-derives the scale — and
  // QUIETLY, because a resize is not a range change.
  const harness = createStubController();
  initController(harness);
  const seed = { ...harness.state.inner };
  harness.calls.length = 0;
  const resized = createCanvasTargetDouble(harness.calls, 'resized');
  withPinnedClock(() => harness.controller.privateSetSize(resized, 320, 64));
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'],
    ['setSize', 320, 64],
    ['createCanvas', 320, 64, true, { willReadFrequently: true }],
    ['limitInnerRange', seed.t1, seed.t2, true],
    ['setInner', seed.t1 + 11, seed.t2 - 17],
  ], 'no triggerTimeBarChanged: the resize is quiet, and the clamp result is what is applied');
  assert.strictEqual(harness.controller.getCanvas(), resized, 'and the new target is adopted');
  // The round trip through local `Date`s is lossless, so the range that comes back out is the
  // clamped one and not the seed. Zone-independent: both sides go through the same conversion.
  const readBack = harness.controller.range();
  assert.strictEqual(localFieldsAsUtc(readBack.dt1), seed.t1 + 11);
  assert.strictEqual(localFieldsAsUtc(readBack.dt2), seed.t2 - 17);
}
{
  // `setContainer` AND `destroy`. Attaching reparents the canvas ELEMENT — not the target — and
  // always reports the move; detaching passes null and reports it just the same.
  const harness = createStubController();
  const { target } = initController(harness);
  const parent = makeControllerElement('div');
  harness.calls.length = 0;
  harness.controller.setContainer(parent);
  assert.deepStrictEqual(harness.calls, [['onContainerMoved']]);
  assert.deepStrictEqual(parent.children, [target.canvas], 'the canvas element moved in');
  assert.strictEqual(target.canvas.parentNode, parent);
  harness.controller.setContainer(null);
  assert.deepStrictEqual(parent.children, [], 'and back out again');
  assert.deepStrictEqual(harness.calls, [['onContainerMoved'], ['onContainerMoved']]);
  // DESTRUCTION, AS ONE ORDERED SCRIPT: detach the element, then the layers, then the image store.
  harness.controller.setContainer(parent);
  harness.calls.length = 0;
  harness.controller.destroy();
  assert.deepStrictEqual(harness.calls, [['onContainerMoved'], ['imageStore.destroy']]);
  assert.deepStrictEqual(parent.children, [], 'detached on the way out');
  assert.strictEqual(harness.controller.getCanvas(), null, 'and the target reference is dropped');
  // Destroying twice throws on the dropped target rather than silently re-destroying. Pinned,
  // not repaired: the component only ever calls it once, behind its own poison sentinel.
  assert.throws(() => harness.controller.destroy(), TypeError);
}
{
  // `setInnerRange` UNANIMATED, AS ONE ORDERED SCRIPT: set, announce, call back. `quiet` drops the
  // announcement only — never the set and never the callback.
  const harness = createStubController();
  const seen = [];
  harness.controller.range(2000, 8000, { animate: false }, () => seen.push('done'));
  assert.deepStrictEqual(harness.calls, [
    ['limitInnerRange', 2000, 8000, true],
    ['setInner', 2011, 7983],
    ['triggerTimeBarChanged', 'range'],
  ], 'the public setter clamps with the THIRD argument true, then applies the clamped ends');
  assert.deepStrictEqual(seen, ['done']);
  harness.calls.length = 0;
  harness.controller.range(2000, 8000, { animate: false, quiet: true }, () => seen.push('quiet'));
  assert.deepStrictEqual(harness.calls, [
    ['limitInnerRange', 2000, 8000, true],
    ['setInner', 2011, 7983],
  ], 'quiet suppresses the change event and nothing else');
  assert.deepStrictEqual(seen, ['done', 'quiet']);
}
{
  // THE RANGE TWEEN, FRAME BY FRAME, WITH EXACT VALUES. Progress is time-based and the FIRST frame
  // already carries elapsed time — there is no free frame at the start value. Both ends move by
  // their own delta, and the deltas differ, so an operand or end swap changes every number here.
  const harness = createStubController();
  const seen = [];
  harness.controller.animateInnerTo(2000, 8000, undefined, value => seen.push(value));
  assert.deepStrictEqual(harness.calls, [
    ['limitInnerRange', 2000, 8000],
    ['getInnerRange'],
  ], 'the clamp for an internal animation passes only two arguments, and reads the FROM range after');
  harness.calls.length = 0;
  // 350 of the 700ms default: exactly half way from (1000, 5000) to (2011, 7983).
  assert.strictEqual(harness.controller.animate(350), true, 'still animating');
  assert.deepStrictEqual(harness.calls, [
    ['setInner', 1505.5, 6491.5],
    ['privateFire', 'redraw'],
  ], 'the frame writes through the setter and then asks for a repaint');
  assert.deepStrictEqual(seen, [], 'and the callback has NOT run yet');
  harness.calls.length = 0;
  // `animate` answers 'something ran this frame', not 'still running', so the closing frame
  // still reports true and the queue is only observably empty on the frame after it.
  assert.strictEqual(harness.controller.animate(350), true, 'the closing frame still ran');
  assert.deepStrictEqual(harness.calls, [
    ['setInner', 2011, 7983],
    ['triggerTimeBarChanged', 'range'],
    ['privateFire', 'redraw'],
  ], 'the final frame lands exactly on the target, announces, and only then repaints');
  assert.deepStrictEqual(seen, [undefined], 'the callback ran once, on the last frame');
  harness.calls.length = 0;
  // THE FRAME AFTER, WHICH IS WHERE TERMINATION IS ACTUALLY OBSERVABLE. The tween drops out of the
  // queue by answering `remaining > 0` false, and the boundary matters: `>= 0` keeps a settled
  // tween queued forever, re-applying the target and re-announcing on every later frame. Nothing
  // above can see that, because every assertion there is about a frame the tween is still running.
  assert.strictEqual(harness.controller.animate(350), false, 'the tween has left the queue');
  assert.deepStrictEqual(harness.calls, [], 'and a settled tween neither re-applies nor re-announces');
  assert.deepStrictEqual(seen, [undefined], 'nor does the callback run a second time');
  assert.strictEqual(harness.controller.animate(350), false, 'still empty on the frame after that');
  assert.deepStrictEqual(harness.calls, []);
  // Overshooting the duration clamps at the target rather than running past it.
  const over = createStubController();
  over.controller.animateInnerTo(2000, 8000, { time: 100 });
  over.calls.length = 0;
  assert.strictEqual(over.controller.animate(1e6), true);
  assert.deepStrictEqual(over.calls, [
    ['setInner', 2011, 7983],
    ['triggerTimeBarChanged', 'range'],
    ['privateFire', 'redraw'],
  ], 'an explicit `time` wins over the default and the tween cannot overshoot');
  // `quiet` suppresses the announcement on the closing frame but not the callback.
  const quiet = createStubController();
  const quietSeen = [];
  quiet.controller.animateInnerTo(2000, 8000, { time: 100, quiet: true }, () => quietSeen.push(1));
  quiet.calls.length = 0;
  quiet.controller.animate(100);
  assert.deepStrictEqual(quiet.calls, [['setInner', 2011, 7983], ['privateFire', 'redraw']]);
  assert.deepStrictEqual(quietSeen, [1]);
}
{
  // AN ANIMATED PUBLIC `range` CLAMPS TWICE, and the second clamp is the internal one — so the
  // ends that finally land are the clamp OF the clamp. Preserved, not repaired.
  const harness = createStubController();
  harness.controller.range(2000, 8000);
  assert.deepStrictEqual(harness.calls, [
    ['limitInnerRange', 2000, 8000, true],
    ['limitInnerRange', 2011, 7983],
    ['getInnerRange'],
  ], 'animate defaults to true, so the animated path is the default one');
  harness.calls.length = 0;
  harness.controller.animate(700);
  assert.deepStrictEqual(harness.calls, [
    ['setInner', 2022, 7966],
    ['triggerTimeBarChanged', 'range'],
    ['privateFire', 'redraw'],
  ]);
}
{
  // `load`, `merge` AND `removeItem` ALL FUNNEL THROUGH ONE QUIET, UNANIMATED RE-APPLICATION of
  // the current range, which is how a data change gets the bars rebuilt without announcing a range
  // change that did not happen. The item argument is passed straight through, unwrapped.
  const harness = createStubController();
  const seen = [];
  assert.strictEqual(harness.controller.load({ items: [1] }, () => seen.push('load')), undefined);
  harness.controller.merge([2, 3], () => seen.push('merge'));
  assert.strictEqual(harness.controller.removeItem('gone'), undefined);
  assert.deepStrictEqual(harness.calls, [
    ['load', { items: [1] }],
    ['getInnerRange'],
    ['setInner', 1000, 5000],
    ['merge', [2, 3]],
    ['getInnerRange'],
    ['setInner', 1000, 5000],
    ['removeItem', 'gone'],
    ['getInnerRange'],
    ['setInner', 1000, 5000],
  ], 'the model is told first, and no triggerTimeBarChanged anywhere: the re-apply is quiet');
  assert.deepStrictEqual(seen, ['load', 'merge'], 'and each caller\'s callback runs exactly once');
}
{
  // `pan` DEFAULTS TO `forward`, VALIDATES, AND PAGES THROUGH THE MODEL. The direction reaches
  // `nextPage` verbatim, and the page's own ends — not the current range — are what get applied.
  const harness = createStubController();
  const seen = [];
  harness.controller.pan('back', { animate: false }, () => seen.push('back'));
  harness.controller.pan(undefined, { animate: false }, () => seen.push('default'));
  harness.controller.pan('forward', { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['nextPage', 'back'], ['setInner', 200, 300], ['triggerTimeBarChanged', 'range'],
    ['nextPage', 'forward'], ['setInner', 700, 900], ['triggerTimeBarChanged', 'range'],
    ['nextPage', 'forward'], ['setInner', 700, 900], ['triggerTimeBarChanged', 'range'],
  ], 'a missing direction becomes `forward`, not `back`');
  assert.deepStrictEqual(seen, ['back', 'default']);
  // Anything else is a hard error, and it names the value it was given.
  assert.throws(() => harness.controller.pan('sideways'), /Timebar\.pan: Invalid direction option \(sideways\) passed\./);
  assert.throws(() => harness.controller.pan('Forward'), /Invalid direction option \(Forward\)/,
    'the check is case-sensitive');
  // A FALSY direction defaults BEFORE the check, so zero is accepted and pages forward.
  const zero = createStubController();
  zero.controller.pan(0, { animate: false });
  zero.controller.pan('', { animate: false });
  assert.deepStrictEqual(zero.calls.filter(call => call[0] === 'nextPage'),
    [['nextPage', 'forward'], ['nextPage', 'forward']]);
  // Panning animates by default, so it clamps on the way in.
  harness.calls.length = 0;
  harness.controller.pan('back');
  assert.deepStrictEqual(harness.calls, [
    ['nextPage', 'back'], ['limitInnerRange', 200, 300], ['getInnerRange'],
  ]);
}
{
  // `zoom` DISPATCHES ON THE STRING, and each branch reaches a DIFFERENT callee — so a swapped
  // pair is visible in the direction sign the seam receives.
  const harness = createStubController();
  const cb = () => {};
  harness.controller.zoom('in', { time: 5 }, cb);
  harness.controller.zoom('out', { time: 6 }, cb);
  assert.deepStrictEqual(harness.calls, [
    ['applyZoomStep', 1, { time: 5 }, cb],
    ['applyZoomStep', -1, { time: 6 }, cb],
  ], 'in is +1 and out is -1, and both forward their options and callback untouched');
  harness.calls.length = 0;
  harness.controller.zoom('fit', { animate: false });
  assert.deepStrictEqual(harness.calls[0], ['dataRange'], '`fit` goes to the fitter, not the seam');
  assert.throws(() => harness.controller.zoom('IN'), /Timebar\.zoom: Invalid how option \(IN\) passed\./,
    'the dispatch is case-sensitive');
  assert.throws(() => harness.controller.zoom(), /Invalid how option \(undefined\)/,
    'and there is no default direction');
}
{
  // `fit`, AS ONE ORDERED SCRIPT. Take the range, SNAP it to whole histogram bars, and only then
  // hand it to the public setter — which clamps it a second time. With an `id` the range comes from
  // the ids instead, and the caller's own options ride along into the setter.
  const harness = createStubController();
  harness.controller.zoom('fit', { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['dataRange'],
    ['fitHistogramBarsExactly', { t1: 1100, t2: 4900 }],
    ['limitInnerRange', 1097, 4905, true],
    ['setInner', 1108, 4888],
    ['triggerTimeBarChanged', 'range'],
  ], 'snap first, clamp second — the other way round would un-snap the range');
  harness.calls.length = 0;
  harness.controller.zoom('fit', { id: ['x', 'y'], animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['getRangeForIds', ['x', 'y']],
    ['fitHistogramBarsExactly', { t1: 2200, t2: 2600 }],
    ['limitInnerRange', 2197, 2605, true],
    ['setInner', 2208, 2588],
    ['triggerTimeBarChanged', 'range'],
  ], 'the ids go to getRangeForIds whole, not one at a time');
  // THE CALLBACK ON THE *SUCCESSFUL* PATH. Below, the callback is only checked on the nothing-to-fit
  // branch, where `fit` calls it directly — so `fit` could drop the callback entirely from the call
  // to `range` and nothing would notice. On this path it travels fit -> range -> setInnerRange and
  // is invoked by `callSync` there, so it has to be asserted here too, in both id modes.
  const fitCallbacks = [];
  const cbHarness = createStubController();
  cbHarness.controller.zoom('fit', { animate: false }, () => fitCallbacks.push('data'));
  cbHarness.controller.zoom('fit', { id: 'q', animate: false }, () => fitCallbacks.push('ids'));
  assert.deepStrictEqual(fitCallbacks, ['data', 'ids'],
    'the callback reaches the setter through `range` on the fitted path as well');
  // And on the ANIMATED default it arrives on the closing frame, not synchronously.
  const animated = createStubController();
  const late = [];
  animated.controller.zoom('fit', undefined, () => late.push('done'));
  assert.deepStrictEqual(late, [], 'not yet — the fitted range is being tweened');
  animated.controller.animate(700);
  assert.deepStrictEqual(late, ['done'], 'and it fires once the tween settles');
  // NOTHING TO FIT TO: the callback still runs, and nothing is set. Both an absent data range and
  // an absent id range take this path.
  const seen = [];
  const empty = createStubController({ dataRange: null, rangeForIds: undefined });
  empty.controller.zoom('fit', undefined, () => seen.push('empty'));
  empty.controller.zoom('fit', { id: 'nope' }, () => seen.push('no-ids'));
  assert.deepStrictEqual(empty.calls, [['dataRange'], ['getRangeForIds', 'nope']]);
  assert.deepStrictEqual(seen, ['empty', 'no-ids']);
  // A FALSY-BUT-PRESENT `id` falls back to the data range: the test is on truthiness.
  const falsy = createStubController();
  falsy.controller.zoom('fit', { id: '', animate: false });
  assert.strictEqual(falsy.calls[0][0], 'dataRange');
}
{
  // `midSlidersTime` IS THE PLAIN MIDPOINT of the INNER range, and it reads the model each time
  // rather than caching. The fixture's ends are far apart and unequal, so a mean/sum confusion or
  // an outer-range substitution changes the answer.
  const harness = createStubController();
  assert.strictEqual(harness.controller.midSlidersTime(), 3000);
  harness.model.setInner(-4000, 1000);
  assert.strictEqual(harness.controller.midSlidersTime(), -1500, 'and it copes with a negative end');
  assert.deepStrictEqual(harness.calls.filter(call => call[0] === 'getOuterRange'), [],
    'the OUTER range is never consulted');
}
{
  // `zoomOnTimeSlot` HOLDS THE ANCHOR TIME STILL. Anchoring on t1 pins the left edge; on t2 the
  // right; in the middle, both edges move by the same amount. A positive sign zooms IN, which
  // SHRINKS the span by the ratio, and a negative sign uses the RECIPROCAL, not the negation.
  const harness = createStubController();
  // (1000, 5000), span 4000, ratio 0.25 -> scaledSpan 1000, so (scaled - span) is -3000.
  harness.controller.zoomOnTimeSlot(1, 1000, 0.25, { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'], ['setInner', 1000, 2000], ['triggerTimeBarChanged', 'range'],
  ], 'anchored on t1: the left edge does not move and the span becomes a quarter');
  harness.calls.length = 0;
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 5000, 0.25, { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'], ['setInner', 4000, 5000], ['triggerTimeBarChanged', 'range'],
  ], 'anchored on t2: the right edge does not move');
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 3000, 0.25, { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'], ['setInner', 2500, 3500], ['triggerTimeBarChanged', 'range'],
  ], 'anchored on the midpoint: both edges move inward by 1500');
  // Zooming OUT by the same ratio is the reciprocal: span 4000 -> 16000, so 6000 either side of
  // the midpoint anchor.
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(-1, 3000, 0.25, { animate: false });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'], ['setInner', -5000, 11000], ['triggerTimeBarChanged', 'range'],
  ]);
  // A ZERO OR MISSING SIGN COUNTS AS OUT: the test is `> 0`, not truthiness.
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(0, 3000, 0.25, { animate: false });
  assert.deepStrictEqual(harness.calls[1], ['setInner', -5000, 11000]);
  // THE RATIO DEFAULTS TO 0.5, and the DEFAULTS ARE ANIMATED OVER 200ms — not the store's 700.
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 3000, undefined, { animate: false });
  assert.deepStrictEqual(harness.calls[1], ['setInner', 2000, 4000], 'half the span, centred');
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 3000);
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'], ['limitInnerRange', 2000, 4000], ['getInnerRange'],
  ]);
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(199), true, 'still going at 199ms');
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(1), true, 'and finished at exactly 200');
  assert.deepStrictEqual(harness.calls[0], ['setInner', 2011, 3983]);
  // A ZERO RATIO also falls back to 0.5, because the default is `||`. Pinned: a zero ratio would
  // otherwise collapse the range to a point.
  harness.model.setInner(1000, 5000);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 3000, 0, { animate: false });
  assert.deepStrictEqual(harness.calls[1], ['setInner', 2000, 4000]);
  // BOTH ENDS ARE FLOORED — and this needs a fixture whose arithmetic is NOT already integral.
  // Every case above lands on a whole number, so `Math.floor` could be `Math.ceil`, `Math.round`
  // or nothing at all and not one of them would change a single expected value. An odd span with a
  // half ratio puts a genuine .25/.75 fraction on each end, which is the only way the choice of
  // rounding function is observable at all.
  //
  // span 1001, ratio 0.5 -> scaledSpan 500.5, so the span shrinks by 500.5; the anchor sits at
  // exactly half, so each end moves 250.25: t1 = floor(1250.25) = 1250, t2 = floor(1750.75) = 1750.
  // Note the two ends round in OPPOSITE directions relative to nearest, which also rules out
  // `Math.round`.
  harness.model.setInner(1000, 2001);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(1, 1500.5, 0.5, { animate: false });
  assert.deepStrictEqual(harness.calls[1], ['setInner', 1250, 1750],
    'both ends floored, from a fractional intermediate on each side');
  // And flooring a NEGATIVE moves it away from zero, which `Math.trunc` would not.
  harness.model.setInner(-1000, 1);
  harness.calls.length = 0;
  harness.controller.zoomOnTimeSlot(-1, -499.5, 0.5, { animate: false });
  // span 1001, zoom out -> scaledSpan 2002, grows by 1001; anchor exactly half, 500.5 each side.
  assert.deepStrictEqual(harness.calls[1], ['setInner', -1501, 501],
    'floor(-1500.5) = -1501, away from zero');
}
{
  // THE OUTER-RANGE TWEEN IS A SEPARATE PATH: no clamp, and it writes through `setOuter`. Reached
  // by releasing a slider under `sliders: 'fixed'`, which is the default.
  const harness = createStubController();
  harness.model.setOuter(400, 6400);
  harness.calls.length = 0;
  harness.controller.createDragger({ id: '_tbLeft', x: 50, y: 5 });
  harness.controller.getActiveDragger().endDrag(false);
  const outerTween = harness.calls.filter(call => call[0] === 'getOuterRange');
  assert.strictEqual(outerTween.length, 1, 'the outer range is the FROM range');
  harness.calls.length = 0;
  // (1000, 5000) with fixedSideFactor 0.25 gives a 1000ms margin either side.
  assert.strictEqual(harness.controller.animate(333), true, 'over settings.sliderReleaseTime');
  assert.deepStrictEqual(harness.calls, [
    ['setOuter', 0, 6000],
    ['triggerTimeBarChanged', 'range'],
    ['privateFire', 'redraw'],
  ], 'the margin is added OUTSIDE the inner range: t1 - margin, t2 + margin');
}
{
  // `play`, AS ONE ORDERED SCRIPT. Both buses are told BEFORE the animation is installed, and the
  // legacy bus gets a bare mode string where the modern one gets `{type}` — they are not
  // interchangeable. `extend` is the only thing that picks the mode.
  const harness = createStubController();
  harness.controller.play();
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'play', 'normal'],
    ['fire', 'play', { type: 'normal' }],
  ], 'no model traffic at all until a frame runs');
  assert.strictEqual(harness.controller.isPlaying(), true);
  assert.strictEqual(harness.settings.playingExtend, false);
  harness.calls.length = 0;
  // A SECOND `play` WHILE PLAYING re-announces but does NOT stack a second animation — and it
  // still rewrites `playingExtend`, because that assignment sits ABOVE the re-entry guard.
  harness.controller.play({ extend: true });
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'play', 'extend'],
    ['fire', 'play', { type: 'extend' }],
  ]);
  assert.strictEqual(harness.settings.playingExtend, true, 'the flag is set above the guard');
  assert.strictEqual(harness.controller.isPlayingExtend(), true);
  assert.strictEqual(harness.controller.isPlayingFixed(), false);
  harness.calls.length = 0;
  // ONE frame, so exactly one animation is queued: getTimeRate 2 * defaultPlaySpeed 41 * 0.5s = 41.
  assert.strictEqual(harness.controller.animate(500), true);
  assert.deepStrictEqual(harness.calls, [
    ['getTimeRate'],
    ['offsetRanges', 41, true],
    ['triggerTimeBarChanged', 'range'],
    ['privateFire', 'redraw'],
  ], 'one animation only, and the extend flag is forwarded as a real boolean');
  // `options.playSpeed` WINS OVER the store default when it is truthy. 2 * 100 * 0.25s = 50.
  harness.settings.options.playSpeed = 100;
  harness.calls.length = 0;
  harness.controller.animate(250);
  assert.deepStrictEqual(harness.calls[1], ['offsetRanges', 50, true]);
  // The offset is FLOORED, so a sub-millisecond step moves nothing rather than a fraction.
  harness.calls.length = 0;
  harness.controller.animate(1);
  assert.deepStrictEqual(harness.calls[1], ['offsetRanges', 0, true]);
}
{
  // `pause` STOPS THE ANIMATION AND CLEARS EXTEND, and the animation does NOT double-report it:
  // the next frame sees `playing` false, tidies up and returns false WITHOUT firing a second pause.
  const harness = createStubController();
  harness.controller.play({ extend: true });
  harness.calls.length = 0;
  harness.controller.pause();
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'pause'],
    ['fire', 'pause', undefined],
  ], 'the legacy bus gets a bare name and the modern one no payload');
  assert.strictEqual(harness.controller.isPlaying(), false);
  assert.strictEqual(harness.settings.playingExtend, false, 'pause clears extend too');
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(500), true, 'the frame still ran');
  assert.deepStrictEqual(harness.calls, [
    ['getTimeRate'],
    ['offsetRanges', 41, false],
    ['privateFire', 'redraw'],
  ], 'the range still moves on that last frame, but nothing is announced and no pause is re-fired');
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(500), false, 'and the queue is empty now');
  assert.deepStrictEqual(harness.calls, []);
  // Playback can be restarted after a pause, which is what proves `playing` was really cleared.
  harness.controller.play();
  harness.calls.length = 0;
  harness.controller.animate(500);
  assert.deepStrictEqual(harness.calls[1], ['offsetRanges', 41, false]);
}
{
  // A MODEL THAT REFUSES TO MOVE ENDS PLAYBACK AND REPORTS THE PAUSE ITSELF — that is the one case
  // where the animation fires `pause`, because no user action already did.
  const harness = createStubController({ moved: false });
  harness.controller.play({ extend: true });
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(500), true);
  assert.deepStrictEqual(harness.calls, [
    ['getTimeRate'],
    ['offsetRanges', 41, true],
    ['legacy', 'pause'],
    ['fire', 'pause', undefined],
    ['privateFire', 'redraw'],
  ], 'no triggerTimeBarChanged: the range did not move');
  assert.strictEqual(harness.controller.isPlaying(), false);
  assert.strictEqual(harness.settings.playingExtend, false);
  assert.strictEqual(harness.controller.animate(500), false, 'and it dropped out of the queue');
}
{
  // THE CONTROL-BAR CLICK TABLE, EVERY BRANCH, AS ORDERED SCRIPTS. `_tbplay` clears extend and
  // `_tbplayextend` sets it, and each does so BEFORE the play call — so the mode string agrees with
  // the flag.
  const harness = createStubController();
  harness.controller.doClickAction('_tbplay');
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'play', 'normal'], ['fire', 'play', { type: 'normal' }],
  ]);
  assert.strictEqual(harness.settings.playingExtend, false);
  harness.calls.length = 0;
  harness.controller.doClickAction('_tbplayextend');
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'play', 'extend'], ['fire', 'play', { type: 'extend' }],
  ], 'the extend button passes `{extend: true}`, which is what picks the mode');
  assert.strictEqual(harness.settings.playingExtend, true);
  harness.calls.length = 0;
  harness.controller.doClickAction('_tbpause');
  assert.deepStrictEqual(harness.calls, [['legacy', 'pause'], ['fire', 'pause', undefined]]);
  // An unknown id, and an id that is only a PREFIX of a real one, do nothing at all.
  harness.calls.length = 0;
  ['_tbnothing', '_tb', '', null, undefined, 'play', '_tbplay ', '_TBPLAY']
    .forEach(id => harness.controller.doClickAction(id));
  assert.deepStrictEqual(harness.calls, [], 'the dispatch is exact and case-sensitive');
}
{
  // `_tbnext` AND `_tbprev` LATCH A BUSY FLAG FOR THE DURATION OF THE ANIMATION, and each pages in
  // its own direction. A second press while busy is dropped entirely.
  const harness = createStubController();
  harness.controller.doClickAction('_tbnext');
  assert.deepStrictEqual(harness.calls, [
    ['nextPage', 'forward'], ['limitInnerRange', 700, 900], ['getInnerRange'],
  ], 'next pages FORWARD, animated by default');
  harness.calls.length = 0;
  harness.controller.doClickAction('_tbnext');
  harness.controller.doClickAction('_tbprev');
  assert.deepStrictEqual(harness.calls, [], 'busy: both presses are dropped');
  harness.controller.animate(1e6);
  harness.calls.length = 0;
  harness.controller.doClickAction('_tbprev');
  assert.deepStrictEqual(harness.calls, [
    ['nextPage', 'back'], ['limitInnerRange', 200, 300], ['getInnerRange'],
  ], 'the animation callback released the latch, and prev pages BACK');
  // The pan latch and the zoom latch are SEPARATE flags: being busy panning does not block a zoom.
  harness.calls.length = 0;
  harness.controller.doClickAction('_tbzoomin');
  assert.strictEqual(harness.calls.length, 1);
  assert.deepStrictEqual(harness.calls[0].slice(0, 3), ['applyZoomStep', 1, undefined],
    'and the zoom step gets no options, only a release callback');
  assert.strictEqual(typeof harness.calls[0][3], 'function');
}
{
  // THE ZOOM BUTTONS INVERT UNDER `sliders: 'free'`, because there the sliders move rather than the
  // background — so zooming the VIEW in is zooming the RANGE out. Pinned in both modes, since a
  // fixture in one mode alone makes the swap invisible.
  const fixed = createStubController();
  fixed.controller.doClickAction('_tbzoomin');
  fixed.calls[0][3]();
  fixed.controller.doClickAction('_tbzoomout');
  fixed.calls[1][3]();
  assert.deepStrictEqual(fixed.calls.map(call => [call[0], call[1]]),
    [['applyZoomStep', 1], ['applyZoomStep', -1]], 'fixed: zoomin is +1, zoomout is -1');
  const free = createStubController({ sliders: 'free' });
  free.controller.doClickAction('_tbzoomin');
  free.calls[0][3]();
  free.controller.doClickAction('_tbzoomout');
  free.calls[1][3]();
  assert.deepStrictEqual(free.calls.map(call => [call[0], call[1]]),
    [['applyZoomStep', -1], ['applyZoomStep', 1]], 'free: the two are swapped');
  // AND THE ZOOM LATCH HOLDS UNTIL THE CALLBACK RUNS.
  const latched = createStubController();
  latched.controller.doClickAction('_tbzoomin');
  latched.controller.doClickAction('_tbzoomin');
  latched.controller.doClickAction('_tbzoomout');
  assert.strictEqual(latched.calls.length, 1, 'one step only while busy');
  latched.calls[0][3]();
  latched.controller.doClickAction('_tbzoomout');
  assert.strictEqual(latched.calls.length, 2, 'released');
  // THE LATCH IS SET BY *EITHER* BUTTON. Above, only `_tbzoomin` ever establishes it, so
  // `_tbzoomout`'s own `setZoomBusy(true)` could be deleted and the sequence would still hold —
  // the second press there is blocked by the latch the FIRST press set. Starting from `_tbzoomout`
  // is what tests its half.
  const outFirst = createStubController();
  outFirst.controller.doClickAction('_tbzoomout');
  outFirst.controller.doClickAction('_tbzoomout');
  outFirst.controller.doClickAction('_tbzoomin');
  assert.deepStrictEqual(outFirst.calls.map(call => [call[0], call[1]]),
    [['applyZoomStep', -1]], 'zoomout latches too, and the latch blocks BOTH buttons');
  outFirst.calls[0][3]();
  outFirst.controller.doClickAction('_tbzoomin');
  assert.deepStrictEqual(outFirst.calls.map(call => [call[0], call[1]]),
    [['applyZoomStep', -1], ['applyZoomStep', 1]], 'and its callback releases the shared latch');
  // The same for the pan latch, which `_tbprev` must set as well as `_tbnext`.
  const prevFirst = createStubController();
  prevFirst.controller.doClickAction('_tbprev');
  prevFirst.controller.doClickAction('_tbnext');
  assert.deepStrictEqual(prevFirst.calls.filter(call => call[0] === 'nextPage'),
    [['nextPage', 'back']], 'prev latches, so the following next is swallowed');
  // `_tbfit` has NO latch: it is idempotent, so a repeat press is harmless.
  const fit = createStubController();
  fit.controller.doClickAction('_tbfit');
  fit.controller.doClickAction('_tbfit');
  assert.deepStrictEqual(fit.calls.filter(call => call[0] === 'dataRange').length, 2);
}
{
  // THE SLIDER DRAGGER, AS ONE ORDERED SCRIPT. The grab offset is captured at drag start from the
  // side's OWN time, so the grip does not jump to the cursor; every move clamps against that
  // side's limits; and the cursor is re-asserted on each move.
  const harness = createInitedStub({ inBar: false });
  harness.controller.createDragger({ id: '_tbLeft', x: 50, y: 5 });
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'dragstart', 'left', 50, 5],
    // `getPointerEventInfo` calls `overBarArea()` TWICE rather than caching it, so the model's
    // hit-region hook is asked twice per event. The artifact's own shape; pinned, not repaired.
    ['inMainBarOrHistogram', 50, 5],
    ['inMainBarOrHistogram', 50, 5],
    ['fire', 'drag-start', harness.calls[3][2]],
    ['getInnerRange'],
    ['ttox', 1000],
    ['setCursor', 'ew-resize'],
  ], 'both buses are consulted BEFORE the dragger is built, and the cursor set after');
  const dragger = harness.controller.getActiveDragger();
  assert.strictEqual(dragger.type, 'left',
    'the drag TYPE overwrites the dragger\'s own `slider`, so both buses report `left`');
  assert.strictEqual(dragger.getCursor(), 'ew-resize');
  assert.deepStrictEqual(dragger.getLastProps(), { id: '_tbLeft', x: 50, y: 5 });
  // startTime 1000 -> ttox 100, so the grab offset is 50 - 100 = -50: the cursor is 50px LEFT of
  // the grip and stays that way.
  harness.calls.length = 0;
  dragger.dragMove({ x: 120, y: 6 });
  assert.deepStrictEqual(harness.calls, [
    ['getSideLimits', 't1'],
    ['xtot', 170],
    ['setInnerRangeSide', 't1', 1700],
    ['triggerTimeBarChanged', 'range'],
    ['setCursor', 'ew-resize'],
  ], 'the offset is SUBTRACTED from the pointer x before converting');
  assert.deepStrictEqual(dragger.getLastProps(), { x: 120, y: 6 }, 'and the move is recorded');
  // BOTH clamps bind, at both ends, and against THIS side's limits (t1: 100..2000).
  harness.calls.length = 0;
  dragger.dragMove({ x: 5000 });
  dragger.dragMove({ x: -5000 });
  assert.deepStrictEqual(harness.calls.filter(call => call[0] === 'setInnerRangeSide'),
    [['setInnerRangeSide', 't1', 2000], ['setInnerRangeSide', 't1', 100]]);
  // A CANCELLED DROP RESTORES THE SIDE TO ITS DRAG-START TIME.
  harness.calls.length = 0;
  dragger.endDrag(true);
  assert.deepStrictEqual(harness.calls.slice(0, 1), [['setInnerRangeSide', 't1', 1000]]);
  // AND THE RIGHT GRIP IS THE t2 SIDE, with its own limits (3000..9000). Same script, other side.
  const right = createInitedStub({ inBar: false });
  right.controller.createDragger({ id: '_tbRight', x: 50, y: 5 });
  assert.strictEqual(right.controller.getActiveDragger().type, 'right');
  right.calls.length = 0;
  right.controller.getActiveDragger().dragMove({ x: 120 });
  assert.deepStrictEqual(right.calls, [
    ['getSideLimits', 't2'],
    ['xtot', 570],
    ['setInnerRangeSide', 't2', 5700],
    ['triggerTimeBarChanged', 'range'],
    ['setCursor', 'ew-resize'],
  ], 'startTime 5000 -> ttox 500, so the offset is -450');
}
{
  // RELEASING A SLIDER UNDER `sliders: 'fixed'` EASES THE OUTER RANGE BACK OUT around the new inner
  // range; under `free` it does not, because there the outer range never moved.
  const fixed = createInitedStub({ inBar: false });
  fixed.controller.createDragger({ id: '_tbLeft', x: 50, y: 5 });
  fixed.calls.length = 0;
  fixed.controller.getActiveDragger().endDrag(false);
  assert.deepStrictEqual(fixed.calls, [
    ['getInnerRange'],
    ['getOuterRange'],
  ], 'the inner range gives the margin and the outer range is the tween\'s FROM');
  const free = createInitedStub({ inBar: false, sliders: 'free' });
  free.controller.createDragger({ id: '_tbLeft', x: 50, y: 5 });
  free.calls.length = 0;
  free.controller.getActiveDragger().endDrag(false);
  assert.deepStrictEqual(free.calls, [], 'free sliders release with no outer tween at all');
  assert.strictEqual(free.controller.animate(1000), false, 'and nothing was queued');
}
{
  // THE SCROLL DRAGGER RECOMPUTES FROM THE DRAG ORIGIN EVERY FRAME. The `+ (startT1 - current.t1)`
  // term cancels whatever the previous frame applied, so the range ends up offset from the ORIGIN
  // and rounding cannot accumulate. Driven against a model that really moves, which is the only way
  // that term is observable at all.
  const harness = createInitedStub({ inBar: false });
  harness.controller.createDragger({ id: '_tbMain', x: 50, y: 5 });
  const dragger = harness.controller.getActiveDragger();
  assert.strictEqual(dragger.type, 'hand', 'everything but the two grips is the hand');
  assert.strictEqual(dragger.getCursor(), 'move');
  harness.calls.length = 0;
  dragger.dragMove({ x: 20 });
  assert.deepStrictEqual(harness.calls, [
    ['getTimeRate'],
    ['getInnerRange'],
    ['offsetRanges', 60],
    ['triggerTimeBarChanged', 'range'],
  ], 'dragging 30px LEFT moves the range FORWARD by 30 * timeRate');
  assert.strictEqual(harness.state.inner.t1, 1060);
  harness.calls.length = 0;
  dragger.dragMove({ x: 10 });
  assert.deepStrictEqual(harness.calls, [
    ['getTimeRate'],
    ['getInnerRange'],
    ['offsetRanges', 20],
    ['triggerTimeBarChanged', 'range'],
  ], 'the second frame applies only the DIFFERENCE from the origin, not 40 * 2 again');
  assert.strictEqual(harness.state.inner.t1, 1080, 'total = 40px * timeRate 2, from the origin');
  // A CANCELLED DROP UNWINDS THE WHOLE DRAG in one step, back to the origin.
  harness.calls.length = 0;
  dragger.endDrag(true);
  assert.deepStrictEqual(harness.calls, [['getInnerRange'], ['offsetRanges', -80]]);
  assert.strictEqual(harness.state.inner.t1, 1000);
  // AN UNCANCELLED DROP LEAVES IT WHERE IT IS.
  dragger.dragMove({ x: 10 });
  harness.calls.length = 0;
  dragger.endDrag(false);
  assert.deepStrictEqual(harness.calls, []);
  // `sliders: 'free'` INVERTS THE SCROLL, because there the sliders move and the background stays.
  const free = createInitedStub({ inBar: false, sliders: 'free' });
  free.controller.createDragger({ id: '_tbHisto', x: 50, y: 5 });
  free.calls.length = 0;
  free.controller.getActiveDragger().dragMove({ x: 20 });
  assert.deepStrictEqual(free.calls.filter(call => call[0] === 'offsetRanges'),
    [['offsetRanges', -60]]);
}
{
  // WHICH IDS ARE DRAGGABLE, AND WHAT EACH INSTALLS. A selection line id carries its index, so it
  // is normalised back to the shared key before the lookup; everything unlisted installs nothing,
  // which is what makes the pointer handlers' `getActiveDragger()` guard mean something.
  const harness = createInitedStub({ inBar: false });
  const installed = id => {
    harness.controller.createDragger({ id, x: 30, y: 5 });
    const dragger = harness.controller.getActiveDragger();
    const answer = dragger && [dragger.type, dragger.getCursor()];
    harness.controller.stopDrag();
    return answer;
  };
  assert.deepStrictEqual([
    installed('_tbBar'), installed('_tbSlider'), installed('_tbHisto'), installed('_tbLine'),
    installed('_tbLine1'), installed('_tbMain'), installed('_tbMajor'), installed('_tbMinor'),
    installed('_tbLeft'), installed('_tbRight'),
  ], [
    ['hand', 'move'], ['hand', 'move'], ['hand', 'move'], ['hand', 'move'],
    ['hand', 'move'], ['hand', 'move'], ['hand', 'move'], ['hand', 'move'],
    ['left', 'ew-resize'], ['right', 'ew-resize'],
  ], 'nine table keys plus the normalised line id; only the two grips resize');
  assert.deepStrictEqual([
    installed(null), installed(undefined), installed(''), installed('_tbunknown'),
    installed('_tbbar'), installed('_tbLeftish'), installed('_tbline1'), installed('_tbplay'),
  ], [null, null, null, null, null, null, null, null], 'and the table is matched exactly');
}
{
  // A VETO FROM EITHER BUS INSTALLS THE INERT DRAGGER RATHER THAN NOTHING. That is what makes a
  // prevented drag still swallow the following move, drop and click — `handleClick` suppresses a
  // click whenever `getActiveDragger()` is truthy, so `null` here would leak the click through.
  const legacyVeto = createInitedStub({ inBar: false, legacyReturns: true });
  legacyVeto.controller.createDragger({ id: '_tbLeft', x: 50, y: 5 });
  const inert = legacyVeto.controller.getActiveDragger();
  assert.ok(inert, 'a dragger IS installed');
  assert.strictEqual(inert.type, null, 'but it has no type, so neither bus reports a drag kind');
  assert.strictEqual(inert.getCursor(), 'auto');
  assert.deepStrictEqual(legacyVeto.calls.filter(call => call[0] === 'setCursor'), [],
    'and no cursor is set, because the veto branch never asks for one');
  // It records the pointer and does nothing else, so `stopDrag` still has coordinates to report.
  legacyVeto.calls.length = 0;
  inert.dragMove({ x: 999, y: 888 });
  assert.deepStrictEqual(legacyVeto.calls, [], 'no model traffic from an inert move');
  assert.deepStrictEqual(inert.getLastProps(), { x: 999, y: 888 });
  assert.doesNotThrow(() => inert.endDrag(true));
}
{
  // A MODERN-BUS `preventDefault()` ON `drag-start` ALSO YIELDS THE INERT DRAGGER.
  const calls = [];
  const events = {
    fire: (name, payload) => {
      calls.push(['fire', name]);
      if (name === 'drag-start') payload.preventDefault();
    },
    privateFire: name => calls.push(['privateFire', name]),
  };
  const harness = createStubController({ inBar: false });
  const preventing = createTimebarController(
    events,
    { trigger: (...args) => { calls.push(['legacy', ...args]); return false; } },
    harness.model, harness.drawing, harness.settings, harness.imageStore,
    { applyZoomStep: () => {}, getWidgets: () => {} },
  );
  preventing.createDragger({ id: '_tbBar', x: 1, y: 2 });
  assert.strictEqual(preventing.getActiveDragger().type, null,
    'the modern veto is read off the payload AFTER it is fired');
}
{
  // `stopDrag`, AS ONE ORDERED SCRIPT. `dragend` goes to the legacy bus first, then the modern one,
  // and the dragger settles BEFORE `dragcomplete` — which fires whether or not the drop was
  // vetoed. Both legacy calls carry the dragger's type and the LAST recorded pointer position.
  const harness = createInitedStub({ inBar: false });
  harness.controller.createDragger({ id: '_tbMain', x: 50, y: 5 });
  harness.controller.getActiveDragger().dragMove({ x: 20, y: 9 });
  harness.calls.length = 0;
  harness.controller.stopDrag();
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'dragend', 'hand', 20, 9],
    ['inMainBarOrHistogram', 20, 9],
    ['inMainBarOrHistogram', 20, 9],
    ['fire', 'drag-end', harness.calls[3][2]],
    ['legacy', 'dragcomplete', 'hand', 20, 9],
    ['setCursor', 'auto'],
  ], 'unvetoed: nothing is rolled back, and the cursor is released last of all');
  assert.strictEqual(harness.controller.getActiveDragger(), null);
  // The drag-end payload is built POINTER-first, hit-info second.
  const payload = harness.calls[3][2];
  assert.strictEqual(payload.x, 20);
  assert.strictEqual(payload.y, 9);
  // PINNED ODDITY: the hit info is resolved from the dragger's LAST RECORDED PROPS, and a
  // `dragmove` payload carries no `id` — so `type` on a drag-end event is null even though the
  // legacy `dragend` alongside it reports `hand`. The artifact's own behaviour.
  assert.strictEqual(payload.type, null);
  assert.strictEqual(payload.tooltipX, 20, 'and the tooltip anchor falls back to the pointer');
  assert.strictEqual(payload.tooltipY, 9);
  // A LEGACY VETO OF THE DROP ROLLS THE DRAG BACK. Isolated with a bus that vetoes `dragend` only,
  // because a bus that vetoes everything would have made the drag inert at `dragstart`.
  // The buses record into the harness's OWN `calls` array rather than a second one, so the model
  // traffic and the bus traffic interleave in a single ordered script. Two separate arrays, or a
  // `filter` down to one call name, cannot see WHERE the rollback happens — and "between drag-end
  // and dragcomplete" is precisely the claim being made. A bucket has no position.
  const vetoHarness = createStubController({ inBar: false });
  const vetoing = createTimebarController(
    {
      fire: (name, load) => vetoHarness.calls.push(['fire', name, load]),
      privateFire: name => vetoHarness.calls.push(['privateFire', name]),
    },
    {
      trigger: (...args) => {
        vetoHarness.calls.push(['legacy', ...args]);
        return args[0] === 'dragend';
      },
    },
    vetoHarness.model, vetoHarness.drawing, vetoHarness.settings, vetoHarness.imageStore,
    { applyZoomStep: () => {}, getWidgets: () => {} },
  );
  vetoing.createDragger({ id: '_tbMain', x: 50, y: 5 });
  vetoing.getActiveDragger().dragMove({ x: 20, y: 9 });
  vetoHarness.calls.length = 0;
  vetoing.stopDrag();
  assert.deepStrictEqual(vetoHarness.calls, [
    ['legacy', 'dragend', 'hand', 20, 9],
    ['inMainBarOrHistogram', 20, 9],
    ['inMainBarOrHistogram', 20, 9],
    ['fire', 'drag-end', vetoHarness.calls[3][2]],
    // THE ROLLBACK, strictly after the modern event and strictly before `dragcomplete`.
    ['getInnerRange'],
    ['offsetRanges', -60],
    ['legacy', 'dragcomplete', 'hand', 20, 9],
  ], 'the rollback sits between drag-end and dragcomplete, and unwinds the whole drag');
}
{
  // THE SCROLL OFFSET IS FLOORED. With the fixture's whole-number time rate of 2 the product of an
  // integer pixel delta and the rate is always an integer, so `Math.floor` is doing nothing
  // observable anywhere else in the suite. A fractional rate is what makes the rounding visible —
  // and flooring, not truncating, is what the artifact does, so a negative delta is checked too.
  const harness = createInitedStub({ inBar: false });
  harness.model.getTimeRate = () => 2.5;
  harness.controller.createDragger({ id: '_tbMain', x: 50, y: 5 });
  harness.calls.length = 0;
  // 50 - 47 = 3 pixels at 2.5 = 7.5, floored to 7. The accumulator term is 0 on the first move.
  harness.controller.getActiveDragger().dragMove({ x: 47, y: 5 });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'],
    ['offsetRanges', 7],
    ['triggerTimeBarChanged', 'range'],
  ], 'floor(7.5) = 7, not ceil');
  // Dragging the other way: 50 - 53 = -3 at 2.5 = -7.5, and flooring a negative goes AWAY from
  // zero to -8, which `Math.trunc` would make -7. The accumulator now unwinds the previous 7.
  harness.calls.length = 0;
  harness.controller.getActiveDragger().dragMove({ x: 53, y: 5 });
  assert.deepStrictEqual(harness.calls, [
    ['getInnerRange'],
    ['offsetRanges', -15],
    ['triggerTimeBarChanged', 'range'],
  ], 'floor(-7.5) = -8, less the 7 already applied');
  // A MODERN-BUS `preventDefault()` ON `drag-end` ROLLS IT BACK TOO — the two vetoes are ORed.
  const preventCalls = [];
  const preventHarness = createStubController({ inBar: false });
  const preventing = createTimebarController(
    {
      fire: (name, load) => {
        preventCalls.push(['fire', name]);
        if (name === 'drag-end') load.preventDefault();
      },
      privateFire: name => preventCalls.push(['privateFire', name]),
    },
    { trigger: (...args) => { preventCalls.push(['legacy', ...args]); return false; } },
    preventHarness.model, preventHarness.drawing, preventHarness.settings, preventHarness.imageStore,
    { applyZoomStep: () => {}, getWidgets: () => {} },
  );
  preventing.createDragger({ id: '_tbMain', x: 50, y: 5 });
  preventing.getActiveDragger().dragMove({ x: 20, y: 9 });
  preventHarness.calls.length = 0;
  preventing.stopDrag();
  assert.deepStrictEqual(
    preventHarness.calls.filter(call => call[0] === 'offsetRanges'),
    [['offsetRanges', -60]],
  );
  // `stopDrag` WITH NO DRAG IN FLIGHT IS A HARD RETURN: no events, no cursor change.
  const idle = createInitedStub({ inBar: false });
  idle.controller.stopDrag();
  assert.deepStrictEqual(idle.calls, []);
}
{
  // `getPointerEventInfo` OVER AN AGGREGATE HISTOGRAM BAR, AS ONE EXACT PAYLOAD. Nine fields, all
  // of them load-bearing and none of them equal to another, plus the ordered script that produced
  // them — the hit point comes from the HISTOGRAM and the BOUNDS, in that order.
  const harness = createInitedStub();
  const info = harness.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  assert.deepStrictEqual(harness.calls, [
    ['inMainBarOrHistogram', 30, 80],
    ['findRange', 30, 80],
    ['inMainBarOrHistogram', 30, 80],
    ['getHistogram'],
    ['getBounds'],
  ], 'the range is resolved before the hit point, and the bar row is not re-resolved');
  assert.deepStrictEqual(
    { ...info, rangeStart: localFieldsAsUtc(info.rangeStart), rangeEnd: localFieldsAsUtc(info.rangeEnd) },
    {
      type: 'bar',
      index: undefined,
      value: 8,
      tooltipX: 30,
      tooltipY: 50,
      rangeStart: 3000,
      rangeEnd: 3060,
      groupIndex: 0,
      groupValues: [5, 3],
    },
    'the aggregate bar reports no index, and DOES report its group bands',
  );
  assert.ok(info.rangeStart instanceof Date && info.rangeEnd instanceof Date,
    'the two range ends are handed out as local-time Dates, not timestamps');
}
{
  // A SELECTION LINE reports `selection`, ITS OWN INDEX, and the SELECTION values — a different
  // maximum and a different bar height from the aggregate ones, and no group bands at all.
  const harness = createInitedStub();
  const info = harness.controller.getPointerEventInfo({ id: '_tbLine1', x: 30, y: 80 });
  assert.deepStrictEqual({ ...info, rangeStart: localFieldsAsUtc(info.rangeStart) }, {
    type: 'selection',
    index: 1,
    value: 6,
    tooltipX: 30,
    tooltipY: 65,
    rangeStart: 3000,
    rangeEnd: info.rangeEnd,
    groupIndex: undefined,
    groupValues: undefined,
  });
  assert.strictEqual(localFieldsAsUtc(info.rangeEnd), 3060);
  // The index is the FIRST capture group of the line-id pattern, read as a number.
  assert.strictEqual(harness.controller.getPointerEventInfo({ id: '_tbLine0', x: 30, y: 80 }).index, 0,
    'index 0 is a real index, not a miss');
  // `_tbLine` with no index does NOT match the pattern, so it stays a plain named hit.
  assert.strictEqual(harness.controller.getPointerEventInfo({ id: '_tbLine', x: 30, y: 80 }).type, 'line',
    '`_tbLine` alone does not match the pattern, so it falls through to the bare-name branch');
}
{
  // A SELECTION LINE HIT ABOVE THE BARS IS RE-RESOLVED AGAINST THE HISTOGRAM ROW. The first lookup
  // is the row the pointer is really in, and the second forces `'histogram'` — visible because the
  // double answers differently when the row is named.
  const harness = createInitedStub({ hitBar: 'main' });
  const info = harness.controller.getPointerEventInfo({ id: '_tbLine1', x: 30, y: 80 });
  assert.deepStrictEqual(harness.calls, [
    ['inMainBarOrHistogram', 30, 80],
    ['findRange', 30, 80],
    ['inMainBarOrHistogram', 30, 80],
    ['findRange', 30, 80, 'histogram'],
    ['getHistogram'],
    ['getBounds'],
  ]);
  assert.strictEqual(localFieldsAsUtc(info.rangeStart), 3007,
    'the payload carries the RE-RESOLVED range, not the first one');
  assert.strictEqual(localFieldsAsUtc(info.rangeEnd), 3067);
  // Over a NON-histogram row with no line id, the hit is the scale rather than a bar.
  const scale = createInitedStub({ hitBar: 'main' });
  const scaleInfo = scale.controller.getPointerEventInfo({ id: null, x: 30, y: 80 });
  assert.strictEqual(scaleInfo.type, 'scale');
  assert.strictEqual(localFieldsAsUtc(scaleInfo.rangeStart), 3000, 'and NOT re-resolved');
  assert.strictEqual(scaleInfo.value, undefined, 'with no value and no tooltip anchor');
  assert.strictEqual(scaleInfo.tooltipX, 30, 'so the anchor falls back to the pointer');
  assert.strictEqual(scaleInfo.tooltipY, 80);
}
{
  // WITH `type: 'area'` THE RANGE IS THE ONE PIXEL UNDER THE POINTER, because a smooth area has no
  // discrete bar — and the hit point comes from the SMOOTH AREA, not the histogram, with the group
  // fields deliberately blanked.
  const harness = createInitedStub({ type: 'area' });
  const info = harness.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  assert.deepStrictEqual(harness.calls, [
    ['inMainBarOrHistogram', 30, 80],
    ['findRange', 30, 80],
    ['xtot', 30],
    ['xtot', 31],
    ['inMainBarOrHistogram', 30, 80],
    ['getSmoothArea'],
    ['getBounds'],
  ], 'x and x+1, in that order — a one-pixel range');
  assert.deepStrictEqual({
    ...info,
    rangeStart: localFieldsAsUtc(info.rangeStart),
    rangeEnd: localFieldsAsUtc(info.rangeEnd),
  }, {
    type: 'area',
    index: undefined,
    value: 9,
    tooltipX: 30,
    tooltipY: 50,
    rangeStart: 300,
    rangeEnd: 310,
    groupIndex: undefined,
    groupValues: undefined,
  });
  // A selection line in area mode is still a `selection`, and still uses the smooth-area hit point.
  const line = createInitedStub({ type: 'area' });
  const lineInfo = line.controller.getPointerEventInfo({ id: '_tbLine1', x: 30, y: 80 });
  assert.strictEqual(lineInfo.type, 'selection');
  assert.strictEqual(lineInfo.value, 9, 'the smooth area\'s value, not the selection\'s');
  assert.strictEqual(lineInfo.groupIndex, undefined);
  // The one-pixel override applies ONLY over the histogram row.
  const main = createInitedStub({ type: 'area', hitBar: 'main' });
  const mainInfo = main.controller.getPointerEventInfo({ id: null, x: 30, y: 80 });
  assert.strictEqual(localFieldsAsUtc(mainInfo.rangeStart), 3000, 'the row range is left alone');
  assert.deepStrictEqual(main.calls.filter(call => call[0] === 'xtot'), []);
}
{
  // ANYTHING ELSE WITH AN ID REPORTS ITS BARE NAME, `_tb`-STRIPPED AND LOWERCASED — and the strip
  // is anchored at position 0, so an id that merely CONTAINS `_tb` keeps it.
  const harness = createInitedStub({ inBar: false });
  const typeOf = id => harness.controller.getPointerEventInfo({ id, x: 5, y: 5 }).type;
  assert.deepStrictEqual([
    typeOf('_tbplay'), typeOf('_tbZoomIn'), typeOf('_tbLeft'), typeOf('x_tbplay'), typeOf('MiXeD'),
  ], ['play', 'zoomin', 'left', 'x_tbplay', 'mixed']);
  // OUTSIDE the bar with NO id, every field is undefined and nothing is looked up.
  harness.calls.length = 0;
  assert.deepStrictEqual(harness.controller.getPointerEventInfo({ id: null, x: 5, y: 5 }), {
    type: null,
    index: undefined,
    value: undefined,
    tooltipX: 5,
    tooltipY: 5,
    rangeStart: undefined,
    rangeEnd: undefined,
    groupIndex: undefined,
    groupValues: undefined,
  });
  assert.deepStrictEqual(harness.calls,
    [['inMainBarOrHistogram', 5, 5], ['inMainBarOrHistogram', 5, 5]],
    'no range lookup and no hit point at all');
  // A LINE ID FORCES THE BAR-AREA BRANCH even when the model says the pointer is outside it, which
  // is how a selection line drawn above the bars stays hoverable.
  harness.calls.length = 0;
  const forced = harness.controller.getPointerEventInfo({ id: '_tbLine1', x: 30, y: 80 });
  assert.strictEqual(forced.type, 'selection');
  assert.deepStrictEqual(harness.calls.filter(call => call[0] === 'findRange').length, 1,
    'and the model IS asked for a range despite `inMainBarOrHistogram` saying no');
}
{
  // THE HOVER NOTIFICATION IS FILTERED, AND THE FILTER IS THREE-WAY: a different id, a different
  // hovered RANGE, or — for a repeat of the same id — a different group index. The legacy bus takes
  // NINE positional arguments; the modern one takes the payload object whole.
  const harness = createInitedStub();
  const info = harness.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  harness.calls.length = 0;
  harness.controller.triggerHover('_tbBar', info);
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'hover', 'bar', undefined, 8, 30, 50, info.rangeStart, info.rangeEnd, 0, [5, 3]],
    ['fire', 'hover', info],
  ], 'type, index, value, tooltipX, tooltipY, rangeStart, rangeEnd, groupIndex, groupValues');
  // THE SAME ID, THE SAME RANGE AND THE SAME GROUP IS SILENT.
  harness.calls.length = 0;
  harness.controller.triggerHover('_tbBar', info);
  assert.deepStrictEqual(harness.calls, []);
  // A DIFFERENT GROUP INDEX ON THE SAME ID SPEAKS UP.
  harness.controller.triggerHover('_tbBar', { ...info, groupIndex: 1 });
  assert.deepStrictEqual(harness.calls.map(call => call[0]), ['legacy', 'fire']);
  // A DIFFERENT ID SPEAKS UP, even with the group index back where it was.
  harness.calls.length = 0;
  harness.controller.triggerHover('_tbOther', { ...info, groupIndex: 1 });
  assert.deepStrictEqual(harness.calls.map(call => call[0]), ['legacy', 'fire']);
  // A DIFFERENT HOVERED RANGE SPEAKS UP even when id and group are unchanged. The range is closure
  // state, moved by re-running the resolver at another x.
  harness.controller.getPointerEventInfo({ id: '_tbBar', x: 10, y: 80 });
  harness.calls.length = 0;
  harness.controller.triggerHover('_tbOther', { ...info, groupIndex: 1 });
  assert.deepStrictEqual(harness.calls.map(call => call[0]), ['legacy', 'fire']);
  // `null` AND `undefined` GROUP INDICES ARE THE SAME THING, so an area hover followed by another
  // area hover of the same id stays quiet rather than alternating.
  const grouped = createInitedStub();
  const areaInfo = grouped.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  grouped.controller.triggerHover('_tbBar', { ...areaInfo, groupIndex: null });
  grouped.calls.length = 0;
  grouped.controller.triggerHover('_tbBar', { ...areaInfo, groupIndex: undefined });
  assert.deepStrictEqual(grouped.calls, [], 'null and undefined normalise to the same value');
  // A GROUP INDEX OF 0 IS NOT THE SAME AS NONE.
  grouped.controller.triggerHover('_tbBar', { ...areaInfo, groupIndex: 0 });
  assert.deepStrictEqual(grouped.calls.map(call => call[0]), ['legacy', 'fire']);
}
{
  // THE RANGE COMPARISON IS TWO-SIDED — t1 AND t2 INDEPENDENTLY. Every case above moves the hovered
  // range by re-resolving at a different x, and the model's `findRange` derives BOTH ends from x, so
  // the two ends always change together: dropping either half of `t1 !== t1 || t2 !== t2` is
  // invisible. The resolver is replaced here so one end can move while the other stands still.
  const harness = createInitedStub();
  let stubRange = { t1: 100, t2: 200, bar: 'histogram' };
  harness.model.findRange = () => ({ ...stubRange });
  const hover = () => {
    harness.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
    harness.calls.length = 0;
    harness.controller.triggerHover('_tbBar', { groupIndex: 0 });
    return harness.calls.map(call => call[0]);
  };
  assert.deepStrictEqual(hover(), ['legacy', 'fire'], 'the first hover always fires');
  assert.deepStrictEqual(hover(), [], 'an identical range is silent');
  // ONLY t2 MOVES.
  stubRange = { t1: 100, t2: 999, bar: 'histogram' };
  assert.deepStrictEqual(hover(), ['legacy', 'fire'], 't2 alone moving is a range change');
  assert.deepStrictEqual(hover(), [], 'and then settles quiet again');
  // ONLY t1 MOVES.
  stubRange = { t1: 555, t2: 999, bar: 'histogram' };
  assert.deepStrictEqual(hover(), ['legacy', 'fire'], 't1 alone moving is a range change');
  assert.deepStrictEqual(hover(), []);
  // A SWAP OF THE TWO ENDS is also a change, which a one-sided comparison against the WRONG end
  // would miss in the other direction.
  stubRange = { t1: 999, t2: 555, bar: 'histogram' };
  assert.deepStrictEqual(hover(), ['legacy', 'fire']);
}
{
  // THE TOOLTIP ANCHOR COMES FROM THE HIT POINT, NOT THE POINTER. The block above asserts
  // `tooltipX: 30` for a pointer at `x: 30` — and the histogram fixture's bar CENTRE at that x is
  // also 30, so the two agree and `tooltipX = hitPoint.x` could be dropped entirely without
  // failing. At x = 25 the centre is still 30, so the two disagree and the assignment is visible.
  const harness = createInitedStub();
  const info = harness.controller.getPointerEventInfo({ id: '_tbBar', x: 25, y: 80 });
  assert.strictEqual(info.tooltipX, 30, 'the BAR CENTRE, not the pointer x of 25');
  assert.strictEqual(info.tooltipY, 50, 'and the bar top, not the pointer y of 80');
  // The same for a selection line, whose anchor is lifted a further 5px.
  const line = createInitedStub();
  const lineInfo = line.controller.getPointerEventInfo({ id: '_tbLine1', x: 25, y: 80 });
  assert.strictEqual(lineInfo.tooltipX, 30);
  assert.strictEqual(lineInfo.tooltipY, 65);
  // In AREA mode `histogramLineHitPoint` returns the pointer's own `x` back, so only the y anchor
  // is observable there — noted so nobody reads the agreement as an accident of the fixture.
  const area = createInitedStub({ type: 'area' });
  const areaInfo = area.controller.getPointerEventInfo({ id: '_tbBar', x: 25, y: 80 });
  assert.strictEqual(areaInfo.tooltipX, 25, 'the area hit point passes x through unchanged');
  assert.strictEqual(areaInfo.tooltipY, 50, 'but the y anchor is the area height at that x');
}
{
  // A SELECTION LINE HIT *OUTSIDE* THE BAR ROW. `overBarArea` is a disjunction, and every case
  // elsewhere has `inMainBarOrHistogram` true, so the second half — "or the id is a selection
  // line" — never decides anything and could be deleted. A line can be hit ABOVE the bars, where
  // the model says the pointer is outside, and that is the case that needs it.
  const harness = createInitedStub({ inBar: false });
  const info = harness.controller.getPointerEventInfo({ id: '_tbLine1', x: 30, y: 80 });
  assert.deepStrictEqual(harness.calls, [
    ['inMainBarOrHistogram', 30, 80],
    ['findRange', 30, 80],
    ['inMainBarOrHistogram', 30, 80],
    // hoveredRange.bar is 'histogram' here, so no re-resolve, and the hit point is the last word.
    ['getHistogram'],
    ['getBounds'],
  ], 'the line id alone puts the pointer "over the bar area", so the range IS resolved');
  assert.strictEqual(info.type, 'selection');
  assert.strictEqual(localFieldsAsUtc(info.rangeStart), 3000,
    'and the payload carries a real range rather than undefined');
  assert.strictEqual(localFieldsAsUtc(info.rangeEnd), 3060);
  // The aggregate bar id does NOT get this treatment — it is not a selection-line id, so outside
  // the bar row it falls through to the bare-name path with no range at all.
  const bar = createInitedStub({ inBar: false });
  const barInfo = bar.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  assert.strictEqual(barInfo.rangeStart, undefined,
    'pinned: `_tbBar` is matched by the bar-line branch but NOT by overBarArea');
  assert.strictEqual(barInfo.type, 'bar');
}
{
  // `settings.hoverTime` IS THE THROTTLE PERIOD. With the fixture's default of 0 every hover passes
  // straight through, so the interval argument is unobservable — `throttle(fn, settings.hoverTime)`
  // and `throttle(fn, 0)` behave identically. Under the PINNED clock `Date.now()` does not advance,
  // so a non-zero period defers the second call indefinitely and the suppression is deterministic
  // rather than timing-dependent.
  const throttled = createInitedStub({ hoverTime: 40 });
  const info = throttled.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  withPinnedClock(() => {
    throttled.calls.length = 0;
    throttled.controller.triggerHover('_tbBar', info);
    assert.deepStrictEqual(throttled.calls.map(call => call[0]), ['legacy', 'fire'],
      'the first hover is always delivered at once');
    throttled.calls.length = 0;
    // A genuinely DIFFERENT hover, which an unthrottled controller would deliver immediately.
    throttled.controller.triggerHover('_tbSomethingElse', { ...info, groupIndex: 3 });
    assert.deepStrictEqual(throttled.calls, [],
      'the second is held back for the rest of the period, not delivered');
  });
  // For contrast, the same two calls with the period at 0.
  const open = createInitedStub({ hoverTime: 0 });
  const openInfo = open.controller.getPointerEventInfo({ id: '_tbBar', x: 30, y: 80 });
  withPinnedClock(() => {
    open.calls.length = 0;
    open.controller.triggerHover('_tbBar', openInfo);
    open.calls.length = 0;
    open.controller.triggerHover('_tbSomethingElse', { ...openInfo, groupIndex: 3 });
    assert.deepStrictEqual(open.calls.map(call => call[0]), ['legacy', 'fire'],
      'with no period at all the second hover goes straight out');
  });
}
{
  // THE FIRST HOVER ALWAYS FIRES, because there is no last range to compare against yet — and it
  // fires even when nothing was hovered at all.
  const harness = createInitedStub({ inBar: false });
  const info = harness.controller.getPointerEventInfo({ id: null, x: 5, y: 5 });
  harness.calls.length = 0;
  harness.controller.triggerHover(null, info);
  assert.deepStrictEqual(harness.calls, [
    ['legacy', 'hover', null, undefined, undefined, 5, 5, undefined, undefined, undefined, undefined],
    ['fire', 'hover', info],
  ]);
  // And a repeat with no hovered range STILL fires, because `!hoveredRange` forces `rangeChanged`.
  harness.calls.length = 0;
  harness.controller.triggerHover(null, info);
  assert.deepStrictEqual(harness.calls.map(call => call[0]), ['legacy', 'fire'],
    'pinned: with nothing hovered the filter cannot suppress anything');
}
{
  // `highlightAt` REDRAWS ONLY ON A REAL MOVE, and it tracks BOTH axes independently — a fixture
  // where x and y agree would hide an axis mix-up.
  const harness = createInitedStub();
  harness.controller.highlightAt(11, 22);
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']]);
  harness.calls.length = 0;
  harness.controller.highlightAt(11, 22);
  assert.deepStrictEqual(harness.calls, [], 'the same point is not a move');
  harness.controller.highlightAt(11, 23);
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']], 'y alone is enough');
  harness.calls.length = 0;
  harness.controller.highlightAt(12, 23);
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']], 'and so is x alone');
  // A SWAPPED PAIR IS A MOVE, which is what proves the two are compared to their own axis.
  harness.calls.length = 0;
  harness.controller.highlightAt(23, 12);
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']]);
  // THE LIVE POINTER IS WHAT `draw` HANDS TO THE DRAWING MODULE.
  harness.calls.length = 0;
  harness.controller.draw(true);
  assert.deepStrictEqual(harness.calls.find(call => call[0] === 'generate')[6], { x: 23, y: 12 });
  // `clearHighlight` RESTORES THE OFF-CANVAS SENTINEL, which is `-1, -1` and not `0, 0`.
  harness.calls.length = 0;
  harness.controller.clearHighlight();
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']]);
  harness.calls.length = 0;
  harness.controller.draw(true);
  assert.deepStrictEqual(harness.calls.find(call => call[0] === 'generate')[6], { x: -1, y: -1 });
  // And clearing twice is silent, because the sentinel is already in place.
  harness.calls.length = 0;
  harness.controller.clearHighlight();
  assert.deepStrictEqual(harness.calls, []);
}
{
  // `drawButtonHighlight` REDRAWS FOR A CONTROL-BAR BUTTON ONLY, and for the one just LEFT as well
  // as the one just entered — otherwise the outgoing button would keep its highlight.
  const harness = createInitedStub({ inBar: false });
  const hoverThen = id => {
    harness.controller.getPointerEventInfo({ id, x: 5, y: 5 });
    harness.calls.length = 0;
    harness.controller.drawButtonHighlight();
    return harness.calls.length;
  };
  assert.strictEqual(hoverThen(null), 0, 'nothing hovered, nothing to repaint');
  assert.strictEqual(hoverThen('_tbBar'), 0, 'the bar is not a control-bar button');
  assert.strictEqual(hoverThen('_tbplay'), 1);
  assert.strictEqual(hoverThen('_tbfit'), 1);
  assert.strictEqual(hoverThen('_tbnothing'), 0,
    'and an unknown id is not in the set, even with the prefix');
  // THE `lastId` LIMB. Report a hover so `lastHover.lastId` is a button, then move off it: the
  // repaint still happens, and that is the only thing the second limb of the test buys.
  const leaving = createInitedStub({ inBar: false });
  const buttonInfo = leaving.controller.getPointerEventInfo({ id: '_tbzoomin', x: 5, y: 5 });
  leaving.controller.triggerHover('_tbzoomin', buttonInfo);
  leaving.controller.getPointerEventInfo({ id: null, x: 5, y: 5 });
  leaving.calls.length = 0;
  leaving.controller.drawButtonHighlight();
  assert.deepStrictEqual(leaving.calls, [['privateFire', 'redraw']],
    'the button just left is repainted too');
}
{
  // THE TWO ANIMATED HEIGHTS ARE INDEPENDENT ACCESSORS. With `heightChange.animate` off they snap
  // and answer immediately; with it on, and only once a height has been seen, they tween — and the
  // FIRST height is always a snap, because there is nothing to tween from.
  const harness = createStubController();
  assert.strictEqual(harness.controller.animateBarHeight(10), 10);
  assert.strictEqual(harness.controller.animateSelHeight(-4), -4, 'and they do not share a value');
  assert.strictEqual(harness.controller.animateBarHeight(20), 20, 'snapped, animation off');
  assert.strictEqual(harness.controller.animateSelHeight(-4), -4);
  assert.strictEqual(harness.controller.animate(100), false, 'nothing was queued');
  harness.settings.options.heightChange.animate = true;
  // Now it tweens: the accessor answers the CURRENT height, not the target.
  assert.strictEqual(harness.controller.animateBarHeight(40), 20, 'the target is not reached yet');
  harness.calls.length = 0;
  assert.strictEqual(harness.controller.animate(125), true, 'half of heightChange.time (250)');
  assert.deepStrictEqual(harness.calls, [['privateFire', 'redraw']]);
  assert.strictEqual(harness.controller.animateBarHeight(40), 30, 'linear, so half way');
  assert.strictEqual(harness.controller.animateSelHeight(-4), -4,
    'and the OTHER height has not moved: the two tweens are separate');
  harness.controller.animate(125);
  assert.strictEqual(harness.controller.animateBarHeight(40), 40, 'and it lands on the target');
  // A FRESH ACCESSOR STILL SNAPS ITS FIRST HEIGHT even with animation on, because `currentHeight`
  // is null until something sets it.
  const fresh = createStubController();
  fresh.settings.options.heightChange.animate = true;
  assert.strictEqual(fresh.controller.animateSelHeight(77), 77);
  assert.strictEqual(fresh.controller.animate(1), false, 'no tween was queued for the first height');
  // A HEIGHT OF ZERO IS A REAL HEIGHT, not "unset": the guard is `!== null`.
  const zero = createStubController();
  zero.settings.options.heightChange.animate = true;
  assert.strictEqual(zero.controller.animateBarHeight(0), 0);
  assert.strictEqual(zero.controller.animateBarHeight(8), 0, 'so the next call tweens rather than snapping');
  zero.controller.animate(250);
  assert.strictEqual(zero.controller.animateBarHeight(8), 8);
}
{
  // THE FACADE'S KEY SET IS EXACT AND IN THE ARTIFACT'S ORDER (24956). Asserted as a whole list,
  // because a renamed or dropped member is precisely what a by-member probe cannot see.
  const { controller } = createStubController();
  assert.deepStrictEqual(Object.keys(controller), [
    'animate', 'animateInnerTo', 'animateBarHeight', 'animateSelHeight', 'createDragger',
    'destroy', 'doClickAction', 'draw', 'getActiveDragger', 'getCanvas', 'getConfig',
    'getPointerEventInfo', 'hittest', 'imageNames', 'imageNamesDM', 'isPlaying',
    'isPlayingExtend', 'isPlayingFixed', 'load', 'merge', 'midSlidersTime', 'options', 'pan',
    'pause', 'play', 'privateInit', 'privateSetSize', 'range', 'removeItem', 'selectionRegExp',
    'setContainer', 'setCursorByType', 'stopDrag', 'triggerHover', 'zoom', 'zoomOnTimeSlot',
    'drawButtonHighlight', 'highlightAt', 'clearHighlight', 'getWidgets',
  ]);
  assert.strictEqual(Object.keys(controller).length, 40);
  // `getWidgets` FORWARDS ITS ARGUMENTS to the hook rather than calling it bare.
  const forwarding = createStubController({ hooks: { getWidgets: (...args) => args } });
  assert.deepStrictEqual(forwarding.controller.getWidgets('a', 2), ['a', 2]);
}
{
  // THE UTC/LOCAL CONVERSION IS ASSERTED ACROSS A YEAR BOUNDARY, in both directions. A mid-month
  // instant makes `getUTCFullYear` and `getFullYear` agree in every host zone, so it cannot see a
  // UTC/local mix-up on the year, the month or the day at all. This instant is 2019-12-31T20:00Z,
  // which is a DIFFERENT year, month and day from its own local reading east of Greenwich and west
  // of the date line — and the assertion is relational, so it holds in any zone.
  const harness = createStubController();
  const boundary = Date.UTC(2019, 11, 31, 20, 30, 40, 500);
  harness.model.setInner(boundary, boundary + 1000);
  const { dt1, dt2 } = harness.controller.range();
  const source = new Date(boundary);
  assert.deepStrictEqual([
    dt1.getFullYear(), dt1.getMonth(), dt1.getDate(),
    dt1.getHours(), dt1.getMinutes(), dt1.getSeconds(), dt1.getMilliseconds(),
  ], [
    source.getUTCFullYear(), source.getUTCMonth(), source.getUTCDate(),
    source.getUTCHours(), source.getUTCMinutes(), source.getUTCSeconds(), source.getUTCMilliseconds(),
  ], 'the getter reads the instant\'s UTC fields into a local-time Date, field for field');
  assert.strictEqual(dt2.getTime() - dt1.getTime(), 1000, 'and the second end is its own instant');
  // THE SETTER IS THE EXACT INVERSE: a `Date`'s LOCAL fields are read as though they were UTC. Fed
  // a Date built from local components that cross a year boundary, the timestamp that lands is
  // `Date.UTC` of those same components.
  harness.calls.length = 0;
  const localBoundary = new Date(2019, 11, 31, 23, 59, 58, 250);
  harness.controller.range(localBoundary, new Date(2020, 0, 1, 0, 0, 0, 0), { animate: false });
  assert.deepStrictEqual(harness.calls[0], [
    'limitInnerRange',
    Date.UTC(2019, 11, 31, 23, 59, 58, 250),
    Date.UTC(2020, 0, 1, 0, 0, 0, 0),
    true,
  ], 'and its year, month, day, hour, minute, second and millisecond all come from the local fields');
  // A ROUND TRIP THROUGH BOTH is the identity, at the same boundary instant.
  harness.model.setInner(boundary, boundary + 1000);
  harness.calls.length = 0;
  const roundTrip = harness.controller.range();
  harness.controller.range(roundTrip.dt1, roundTrip.dt2, { animate: false });
  assert.deepStrictEqual(harness.calls[1], ['limitInnerRange', boundary, boundary + 1000, true]);
}
{
  // THE LAYER STACK IS REBUILT ON EVERY RESIZE, not reused: the new canvas has its own context and
  // a recycled primitive would carry the old one's state. Observed through the stack `draw` hands
  // to the drawing module, which is the only reference the facade lets go of.
  const harness = createInitedStub();
  const layersFrom = () => {
    harness.calls.length = 0;
    harness.controller.draw(true);
    return harness.calls.find(call => call[0] === 'generate')[4];
  };
  const first = layersFrom();
  assert.strictEqual(layersFrom(), first, 'two draws share one stack');
  withPinnedClock(() => harness.controller.privateSetSize(
    createCanvasTargetDouble(harness.calls, 'resized2'), 320, 64,
  ));
  assert.notStrictEqual(layersFrom(), first, 'but a resize builds a fresh one');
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
  // FAITHFUL to the artifact (not a code defect): the click gate reads oddly next to its own name, but
  // the polarity is the library's. The binder assigns `clickWanted = handleContextMenu(...)`, whose
  // return value is `defaultPrevented`, so a context menu somebody HANDLED lets the following click
  // through and an UNHANDLED one swallows it. The artifact is identical — `lk` at 25089 is
  // `o = UE(t, e)`, `UE` at 24970 ends `return r.defaultPrevented`, and the click gate at 25102 is
  // `o && NE(t, e)`. The misleading thing was the reconstruction's own comment naming it a defect; the
  // code is right. Both directions are pinned so the artifact's behaviour cannot be changed by accident.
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

const { createTimebarComponent } = await import('../src/timebar/timebarComponent.js');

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


/* =========================================== the controller painting a REAL frame

 * OVERTURNS THE `createTimeBarDrawing` LIMITATION recorded further up this file, which read:
 *
 *   "Painting a whole frame needs a text-measuring context, a live model and a control-bar image
 *    set, so LIMITATION: only the factory shape is pinned here; `generate` is exercised through
 *    the per-primitive painters above."
 *
 * All three are now available: `privateInit` is reachable under the pinned clock, the DOM globals
 * this section sits below give `textMeasurement` its measuring canvas, and a recording proxy stands
 * in for the 2D context. So `draw` can be run end to end against the REAL drawing module and the
 * REAL renderer instead of a `generate` stub.
 *
 * This matters beyond coverage. With a stubbed `drawing.generate` the layer stack stays EMPTY, and
 * an empty stack means `drawToCanvas` never consults MOST of its arguments — `isShadow`,
 * `overviewOnly`, the image store and the custom shadow primitives are all dead parameters, and
 * `layers.resetExtras()` has nothing to reset. Every one of those survived the stub-only frame. A
 * frame with real primitives in it is what gives them something to decide.
 */
const paintCalls = [];
/**
 * A 2D-context double that answers ANY method and records ANY property write. A hand-listed double
 * cannot witness a call to a method it does not define, and a real frame reaches far more of the 2D
 * API than the four methods `clearCanvas` needs.
 */
function createPaintTarget(label) {
  const element = makeTimebarElement('canvas');
  element.width = 600;
  element.height = 100;
  const base = { webgl: false, canvas: element };
  return new Proxy(base, {
    get(store, key) {
      if (key in store) return store[key];
      if (typeof key !== 'string') return undefined;
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'getImageData') {
        return (...args) => {
          paintCalls.push([`${label}.getImageData`, ...args]);
          return { data: [0, 0, 0, 255] };
        };
      }
      if (key === 'createLinearGradient' || key === 'createPattern') {
        return (...args) => {
          paintCalls.push([`${label}.${key}`, ...args]);
          return { addColorStop: () => {} };
        };
      }
      return (...args) => paintCalls.push([`${label}.${key}`, ...args]);
    },
    set(store, key, value) {
      paintCalls.push([`${label}.${key}=`, value]);
      store[key] = value;
      return true;
    },
  });
}
/**
 * An image store that actually resolves images. `drawToCanvas` builds ONE image lookup per pass and
 * hands it to every image primitive, which calls `getHTMLElement` on it — so the store argument is
 * only load-bearing once a frame contains an image, and the control bar is made of eight of them.
 */
function createPaintImageStore() {
  return {
    get: () => ({ im: { width: 32, height: 32 }, loaded: true }),
    hasPendingImages: () => false,
    destroy: () => paintCalls.push(['imageStore.destroy']),
    createImageLookup: () => {
      paintCalls.push(['createImageLookup']);
      return {
        getHTMLElement: (...args) => {
          paintCalls.push(['getHTMLElement', ...args]);
          return { width: 32, height: 32 };
        },
      };
    },
  };
}
function buildPaintingController({ type } = {}) {
  const buses = createRecordingBuses();
  const settings = createTimebarOptions();
  if (type) settings.setOptions({ type });
  const store = createPaintImageStore();
  const model = createTimebarModel(buses.events, buses.legacyEvents, settings);
  // The REAL drawing module, wrapped only to capture the layer stack it is handed. The stack is
  // otherwise unreachable from outside the closure, and it is the only way to reach the SHADOW pass —
  // `draw` never performs one, so `setShadowColourMap` and `setShadowCustomCanvasPrimitives` have no
  // observable effect on a visible frame at all.
  const realDrawing = createTimeBarDrawing(store);
  let capturedLayers = null;
  const drawing = {
    generate: (...args) => {
      [, , , capturedLayers] = args;
      return realDrawing.generate(...args);
    },
  };
  const controller = createTimebarController(
    buses.events, buses.legacyEvents, model, drawing, settings, store,
    { applyZoomStep: () => {}, getWidgets: () => {} },
  );
  const target = createPaintTarget('main');
  withPinnedClock(() => {
    controller.privateInit(target, 600, 100, (width, height, isShadow, attributes) => {
      paintCalls.push(['createCanvas', width, height, isShadow, attributes]);
      return { context2d: createPaintTarget('shadow') };
    }, cursor => paintCalls.push(['setCursor', cursor]), () => paintCalls.push(['onContainerMoved']));
  });
  // The `{items}` WRAPPER IS LOAD-BEARING: a bare array leaves `model.hasItems()` false, and the
  // drawing module skips the whole histogram/area section when it is — which silently removes the
  // only primitive that reaches the custom handler table.
  controller.load({ items: [
    { id: 'a', type: 'node', dt: [Date.UTC(2020, 0, 2)] },
    { id: 'b', type: 'node', dt: [Date.UTC(2020, 0, 9)] },
  ] });
  assert.ok(model.hasItems(), 'the painting fixture really has items in it');
  controller.range(Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 31), { animate: false });
  return { controller, model, settings, target, layers: () => capturedLayers };
}
{
  const painting = buildPaintingController();
  paintCalls.length = 0;
  painting.controller.draw(true);
  const names = paintCalls.map(call => call[0]);
  // THE FRAME IS REAL: hundreds of operations, not the six a stubbed `generate` produced.
  assert.ok(paintCalls.length > 100,
    `a real frame paints the whole bar, got ${paintCalls.length} operations`);
  // THE THREE PHASES, IN ORDER. `generate` runs first and touches the context only to MEASURE text
  // (a font write, no drawing); then the clear; then the paint. The clear sitting between them is
  // the load-bearing fact — after the paint it would blank the frame.
  const clearAt = names.indexOf('main.clearRect');
  assert.ok(clearAt > 0, 'the canvas is cleared');
  assert.deepStrictEqual(names.slice(clearAt - 2, clearAt + 2),
    ['main.save', 'main.setTransform', 'main.clearRect', 'main.restore'],
    'the clear is wrapped in its own save/restore with the transform reset');
  assert.deepStrictEqual(new Set(names.slice(0, clearAt - 2)),
    new Set(['main.font=', 'main.textBaseline=']),
    'nothing but text MEASUREMENT happens before the clear — no primitive is painted');
  // THE IMAGE LOOKUP IS BUILT ONCE PER PASS, immediately after the clear, and BEFORE any image.
  assert.strictEqual(names.filter(name => name === 'createImageLookup').length, 1,
    'one lookup per frame, not one per image');
  assert.strictEqual(names.indexOf('createImageLookup'), clearAt + 2,
    'built at the head of the paint, straight after the clear');
  // AND THE CONTROL BAR RESOLVES ITS BUTTON IMAGES THROUGH IT. This is what makes the `imageStore`
  // argument to `drawToCanvas` load-bearing at all: drop it and the lookup is `undefined`, which
  // every image primitive then dereferences.
  const resolved = paintCalls.filter(call => call[0] === 'getHTMLElement');
  assert.ok(resolved.length > 0, 'the frame resolves at least one image through the lookup');
  assert.ok(names.indexOf('getHTMLElement') > names.indexOf('createImageLookup'),
    'and every resolution happens after the lookup exists');
  assert.ok(resolved.every(call => typeof call[1] === 'string' && call[1].length > 0),
    'each resolution is asked for a real url');
  // THE FRAME IS NOT DRAWN AS A SHADOW, AND NOT AS AN OVERVIEW. Both flags are hard `false`, and
  // both change what a real primitive stack paints — a shadow pass paints hit-test colours instead
  // of the real ones, and an overview pass drops most of the stack.
  const fillStyles = paintCalls.filter(call => call[0] === 'main.fillStyle=').map(call => call[1]);
  assert.ok(fillStyles.length > 0, 'the frame sets fill styles');
  assert.ok(fillStyles.some(style => /^rgb/.test(String(style))),
    'and they are real colours, which a shadow pass would replace with hit-test keys');
  assert.ok(names.includes('main.fillText'), 'the scale labels are painted, not skipped');
  // NOTHING IS PAINTED INTO THE SHADOW CANVAS BY `draw`. The shadow is repainted lazily, by the hit
  // tester, and a frame that painted into it would be doing the work twice.
  assert.deepStrictEqual(names.filter(name => name.startsWith('shadow.')), [],
    'the visible frame leaves the shadow canvas alone');
  // A SECOND FRAME IS OPERATION-FOR-OPERATION IDENTICAL, so nothing accumulates in the layer stack
  // between passes — which is exactly what `layers.resetExtras()` is for.
  paintCalls.length = 0;
  painting.controller.draw(true);
  const secondNames = paintCalls.map(call => call[0]);
  // Compared from the CLEAR onwards: the measurement font writes ahead of it are absent the second
  // time round, because `applyFont` caches the font it last applied and nothing cleared it.
  const secondClearAt = secondNames.indexOf('main.clearRect');
  assert.deepStrictEqual(secondNames.slice(secondClearAt), names.slice(clearAt),
    'frame two matches frame one from the clear on; the extras are reset on each pass');
  assert.deepStrictEqual(secondNames.slice(0, secondClearAt - 2), [],
    'and the second frame does not even re-measure, so the cache survived the frame');
}
{
  // IN AREA MODE THE FRAME CONTAINS A `smootharea` PRIMITIVE, which is the ONLY primitive type the
  // renderer dispatches through the CUSTOM handler table rather than its own. That table is
  // `shadowCustomPrimitives`, and both its key spelling and its presence as an argument to
  // `drawToCanvas` are unobservable in histogram mode, where no such primitive is ever emitted.
  const area = buildPaintingController({ type: 'area' });
  paintCalls.length = 0;
  area.controller.draw(true);
  const areaNames = paintCalls.map(call => call[0]);
  assert.ok(paintCalls.length > 100, 'the area frame paints too');
  // `drawSmoothArea` strokes before it fills (pinned rule 4 in this file's header), and it is the
  // custom handler that produces that pair — so the pair appearing at all witnesses that the custom
  // table was passed AND keyed as `smootharea`.
  const strokeAt = areaNames.indexOf('main.stroke');
  const fillAt = areaNames.indexOf('main.fill');
  assert.ok(strokeAt >= 0, 'the area silhouette is stroked');
  assert.ok(fillAt >= 0, 'and filled');
  assert.ok(strokeAt < fillAt, 'stroke before fill, as the smooth-area painter does it');
  // The histogram frame, by contrast, never reaches the custom handler at all.
  const histogram = buildPaintingController();
  paintCalls.length = 0;
  histogram.controller.draw(true);
  assert.ok(!paintCalls.map(call => call[0]).includes('main.fill'),
    'so a histogram frame does NOT go through the custom handler');
}
{
  // THE SHADOW PASS, which `buildLayersAndShadow` configures and `draw` never runs. Two calls there
  // — `setShadowColourMap` and `setShadowCustomCanvasPrimitives` — have NO effect on a visible frame,
  // so nothing above can see them. They are reached here by driving the layer stack's own
  // `drawShadowCanvas`, which is what the host's hit-test callback does in production.
  const painting = buildPaintingController({ type: 'area' });
  painting.controller.draw(true);
  const layers = painting.layers();
  assert.ok(layers && typeof layers.drawShadowCanvas === 'function',
    'the layer stack was captured from the drawing call');
  paintCalls.length = 0;
  const shadow = createPaintTarget('shadowpass');
  layers.drawShadowCanvas(shadow, undefined);
  const shadowNames = paintCalls.map(call => call[0]);
  assert.ok(shadowNames.length > 20, 'the shadow pass paints the whole stack');
  // THE COLOUR MAP IS INSTALLED. Without it every primitive is allocated the single NO_SHADOW
  // colour, `rgb(0,0,0)`, so the pass paints one flat colour and hit testing can never tell two
  // items apart. With it, each item id gets its own reserved colour.
  const shadowFills = paintCalls
    .filter(call => call[0] === 'shadowpass.fillStyle=')
    .map(call => String(call[1]));
  assert.ok(shadowFills.length > 1, 'the shadow pass sets fill colours');
  const distinctFills = new Set(shadowFills);
  assert.ok(distinctFills.size > 1,
    `the shadow pass paints DISTINCT per-item colours, got ${[...distinctFills].join(' ')}`);
  assert.ok(!shadowFills.every(colour => colour === 'rgb(0,0,0)'),
    'and they are not all the NO_SHADOW placeholder, which is what an uninstalled map yields');
  // THE CUSTOM PRIMITIVE TABLE IS INSTALLED TOO, and the shadow pass is the one place it is read
  // from the layer stack rather than passed in by `draw`. A `smootharea` primitive has no built-in
  // 2D handler, so without the table it is silently skipped and the area's silhouette is missing
  // from the shadow canvas — which is precisely the bug the table exists to prevent.
  const shadowStrokeAt = shadowNames.indexOf('shadowpass.stroke');
  const shadowFillAt = shadowNames.indexOf('shadowpass.fill');
  assert.ok(shadowStrokeAt >= 0 && shadowFillAt >= 0,
    'the smooth area is stroked and filled into the SHADOW canvas as well');
  assert.ok(shadowStrokeAt < shadowFillAt, 'stroke before fill there too');
  // The shadow pass clears first, exactly as the visible one does.
  assert.strictEqual(shadowNames.indexOf('shadowpass.clearRect'), 2,
    'and it clears before painting');
}

/* ================================ the COMPONENT reaching a real render

 * This closes the three `timebarComponent` mutants that were recorded `unresolved` because they
 * "need a live canvas target, which requires `controller.privateInit`, which calls `new Date()`".
 * The pinned clock removes that wall, so the component's own draw path can be driven end to end:
 *
 *   `drawing-imagestore-drop`    createTimeBarDrawing(imageStore) -> createTimeBarDrawing(undefined)
 *   `drawscheduler-arg-swap`     createDrawScheduler(controller.draw, controller.animate, ...) with
 *                                the first two arguments swapped
 *   `redraw-event-name`          events.privateOn('redraw', ...) -> 'draw'
 *
 * All three are invisible while `controller.getCanvas()` is null, because `drawScheduler.update`
 * returns at `if (!target) return;` before it renders anything. With a target in place a redraw
 * request must produce a PAINTED FRAME, and each of the three breaks that in its own way: the first
 * throws inside `generate` when the drawing has no image cache, the second calls `controller.animate`
 * where `controller.draw` belongs so nothing paints, and the third never sets `needsRedraw` so
 * `update` takes the idle path and calls `draw(false)`.
 */
{
  const renderCalls = [];
  const componentImageStore = {
    get: () => ({ im: { width: 32, height: 32 }, loaded: true }),
    hasPendingImages: () => false,
    destroy: () => renderCalls.push(['imageStore.destroy']),
    createImageLookup: () => {
      renderCalls.push(['createImageLookup']);
      return {
        getHTMLElement: (...args) => {
          renderCalls.push(['getHTMLElement', ...args]);
          return { width: 32, height: 32 };
        },
      };
    },
  };
  const element = makeTimebarElement('canvas');
  element.width = 600;
  element.height = 100;
  const canvasApi = {
    privateGetElement: () => element,
    privateSetContainer: () => {},
  };
  let context;
  const component = createTimebarComponent('tb-render', componentImageStore, canvasApi, {
    inMainBarOrHistogram: () => false,
    createSelection: given => { context = given; return () => {}; },
  });
  const api = component.internal.api;
  // A recording 2D target, built the same way as the controller's painting fixture above.
  const target = new Proxy({ webgl: false, canvas: element }, {
    get(store, key) {
      if (key in store) return store[key];
      if (typeof key !== 'string') return undefined;
      if (key === 'measureText') return text => ({ width: String(text).length * 6 });
      if (key === 'getImageData') return () => ({ data: [0, 0, 0, 255] });
      if (key === 'createLinearGradient' || key === 'createPattern') {
        return () => ({ addColorStop: () => {} });
      }
      return (...args) => renderCalls.push([`render.${key}`, ...args]);
    },
    set(store, key, value) {
      renderCalls.push([`render.${key}=`, value]);
      store[key] = value;
      return true;
    },
  });
  withPinnedClock(() => {
    api.privateInit(target, 600, 100, () => ({
      context2d: new Proxy({}, { get: () => () => {}, set: () => true }),
    }), () => {}, () => {});
  });
  assert.strictEqual(context.getController().getCanvas(), target,
    'the component\'s controller now holds a live canvas target');
  // Real items, so the frame contains a histogram and the control bar has something to sit under.
  await component.public.load({ items: [
    { id: 'a', type: 'node', dt: [Date.UTC(2020, 0, 2)] },
    { id: 'b', type: 'node', dt: [Date.UTC(2020, 0, 9)] },
  ] });
  await component.public.range(Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 31), { animate: false });
  // `load` and `range` each end in a redraw request, so flush those first.
  renderCalls.length = 0;
  api.update(1000);
  assert.ok(renderCalls.length > 100, 'the pending redraw from the data load is served');
  // AN IDLE TICK PAINTS NOTHING. `update` still calls the renderer, but with `isRedraw` false, and
  // `controller.draw(false)` is a hard return. The explicit timestamps keep this off the wall clock.
  renderCalls.length = 0;
  api.update(2000);
  assert.deepStrictEqual(renderCalls, [], 'an unrequested frame paints nothing at all');
  // A REDRAW REQUEST DELIVERED OVER THE PRIVATE BUS, under the event name the component subscribes
  // with. This is the whole wiring under test: fire -> scheduler.redraw -> needsRedraw -> update
  // renders -> controller.draw(true) -> drawing.generate -> a painted frame.
  api.privateFire('redraw');
  api.update(3000);
  assert.ok(renderCalls.length > 100,
    `the requested frame paints the whole bar, got ${renderCalls.length} operations`);
  const names = renderCalls.map(call => call[0]);
  assert.ok(names.includes('render.clearRect'), 'the canvas is cleared');
  assert.ok(names.includes('render.fillText'), 'the scale labels are painted');
  assert.ok(names.includes('render.drawImage'), 'and the control-bar buttons are drawn');
  // THE IMAGE CACHE IS REACHED. The drawing module measures every control-bar button through
  // `imageStore.get(...).im`, so a drawing built with no image store cannot get this far.
  assert.ok(names.includes('createImageLookup'),
    'the frame builds an image lookup, so the drawing really has an image store');
  assert.ok(renderCalls.filter(call => call[0] === 'getHTMLElement').length > 0,
    'and resolves button images through it');
  // AND THE REQUEST IS ONE-SHOT: the next tick is idle again.
  renderCalls.length = 0;
  api.update(4000);
  assert.deepStrictEqual(renderCalls, [], 'the redraw flag is cleared by the frame that served it');
}
{
  // `clearAppliedFont` ON RESIZE IS OBSERVABLE THROUGH `applyFont`, which SKIPS writing
  // `context.font` when the requested font matches the one it last applied. Dropping the reset
  // leaves a resized context with a stale cache — and the only way to see that is to drive
  // `applyFont` around the resize rather than to look at the controller.
  const fontWrites = [];
  const fontContext = {
    set font(value) { fontWrites.push(value); },
    set textBaseline(value) { void value; },
  };
  const painting = buildPaintingController();
  applyFont(fontContext, 17, false, 'Arial');
  assert.strictEqual(fontWrites.length, 1, 'the first application writes the font');
  applyFont(fontContext, 17, false, 'Arial');
  assert.strictEqual(fontWrites.length, 1, 'an identical re-application is skipped from the cache');
  // THE RESIZE drops the cached font, because the new context has none.
  painting.controller.privateSetSize(painting.target, 320, 64);
  applyFont(fontContext, 17, false, 'Arial');
  assert.strictEqual(fontWrites.length, 2,
    'after the resize the same font is written again, because the cache was cleared');
  paintCalls.length = 0;
  painting.controller.draw(true);
  assert.ok(paintCalls.length > 50, 'and the bar still paints at the new size');
}
{
  // TEARDOWN LEAVES NO USABLE CONTROLLER. `destroy` nulls BOTH the layer stack and the canvas
  // target, and the ORDER matters: the element is detached first, while the stack is still alive.
  // The two are told apart by WHICH null is dereferenced on a second call.
  const painting = buildPaintingController();
  painting.controller.destroy();
  assert.strictEqual(painting.controller.getCanvas(), null, 'the canvas target is released');
  // A second teardown trips over the DETACH, because `setContainer` is first and reads
  // `canvasTarget.canvas`. Were the order reversed it would trip over `layers.destroy` instead.
  assert.throws(() => painting.controller.destroy(), error => {
    assert.match(error.message, /canvas/,
      `the second destroy must fail on the canvas target, not the layers: ${error.message}`);
    return true;
  });
  // And a frame after teardown trips over the NULLED LAYER STACK rather than a destroyed one: the
  // difference between `layers = null` and merely calling `layers.destroy()`.
  assert.throws(() => painting.controller.draw(true), error => {
    assert.match(error.message, /null|undefined/, error.message);
    assert.ok(/resetExtras|hasPendingImages/.test(error.message)
      || /reading 'resetExtras'/.test(error.message),
      `the stack itself must be gone, not just emptied: ${error.message}`);
    return true;
  });
}

console.log('suite-timebar: all assertions passed');
