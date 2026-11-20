import assert from 'node:assert/strict';
import { createEmitter } from '../src/engine/events.js';
import {
  ALLOWED_VALUES, DATE_TIME_FORMAT_SLOTS, DEFAULT_OPTIONS, INTERVAL_CANDIDATES,
} from '../src/engine/timeline/defaults.js';
import {
  ChronoGraphValidationError, ChronoGraphValidationWarning, averageColors,
  compositeColors, interpolateColor, multiplyColorAlpha, parseColor, validateEventName,
  validateOptions,
} from '../src/engine/timeline/validation.js';
import {
  RESOLUTIONS, WRAP_BASE_RANGES, addInterval, chooseResolution, decodeTime, encodeTime,
  exportTimeRange, formatTime, fromEpochNanoseconds, fromWallMilliseconds,
  normalizeTime, normalizeTimeRange, roundToInterval, selectAggregationInterval, selectInterval,
  splitWrappedRange, toEpochNanoseconds, toWallMilliseconds, wrapTime,
} from '../src/engine/timeline/time.js';
import { TimelineModel } from '../src/engine/timeline/model.js';
import { deriveRows, getRowEntityIds, lensScrollOffset, lensScrollTarget } from '../src/engine/timeline/rows.js';
import { aggregateEvents, AggregationState, FoldState, resolveEventColor } from '../src/engine/timeline/aggregation.js';
import { renderTimeline } from '../src/engine/timeline/render.js';

const checks = [];
function check(ids, name, fn) {
  try {
    fn();
    checks.push({ ids, name });
  } catch (error) {
    error.message = `${ids} ${name}: ${error.message}`;
    throw error;
  }
}
const validationError = fn => assert.throws(fn, error => error instanceof ChronoGraphValidationError && /ChronoGraph/.test(error.name));
const utc = (year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0) => Date.UTC(year, month, day, hour, minute, second, millisecond);

check('CG-030 CG-058 CG-072 CG-104', 'executable defaults and documentation conflicts', () => {
  assert.equal(DEFAULT_OPTIONS.backgroundColor, '#242c32');
  assert.equal(DEFAULT_OPTIONS.fontFamily, 'sans-serif');
  assert.equal(DEFAULT_OPTIONS.highlightColor, '#515f6c');
  assert.equal(DEFAULT_OPTIONS.hover, 150);
  assert.equal(DEFAULT_OPTIONS.showLensHighlight, true);
  assert.equal(DEFAULT_OPTIONS.events.showEventFolds, true);
  assert.equal(DEFAULT_OPTIONS.scales.twelveHourClock, true);
  assert.equal(DEFAULT_OPTIONS.showWarnings, true);
  assert.deepEqual(DEFAULT_OPTIONS.controls, { focus: { show: true }, pin: { show: true } });
  assert.equal(DEFAULT_OPTIONS.entities.standardRowHeight, 24);
  assert.equal(DEFAULT_OPTIONS.events.heatmapThreshold, 100);
  assert.equal(DEFAULT_OPTIONS.scales.dateOrder, 'mdy');
  assert.equal(DEFAULT_OPTIONS.timeSeriesCharts.sizePercent, 25);
  assert.ok(Object.isFrozen(DEFAULT_OPTIONS));
  assert.equal(DATE_TIME_FORMAT_SLOTS.length, 30);
  assert.equal(new Set(DATE_TIME_FORMAT_SLOTS).size, DATE_TIME_FORMAT_SLOTS.length);
  assert.ok(INTERVAL_CANDIDATES[0].nanoseconds < INTERVAL_CANDIDATES.at(-1).nanoseconds);
});

check('CG-100 CG-101 CG-103 CG-061 CG-062', 'strict option, event, heatmap, and CSS color validation', () => {
  validateOptions({ scales: { wrapping: 'week', zoomOutLimit: { unit: 'microsecond', value: 2 } } });
  validateOptions({ events: { heatmapDirection: 'from', heatmapValue: 'score', heatmapColor: ['#000', '#fff'] } });
  validateOptions({ events: { heatmapColor: [{ value: 2, color: 'red' }, { value: 4, color: '#fff' }] } });
  validateOptions({ events: { heatmapColor: [{ eventType: 'urgent', color: 'orange' }] } });
  validateEventName('pointer-move');
  validationError(() => validateEventName('load'));
  validationError(() => validateOptions({ unknown: true }));
  validationError(() => validateOptions({ scales: { dateTimeFormats: { nope: 'yyyy' } } }));
  validationError(() => validateOptions({ entities: { standardRowHeight: Infinity } }));
  validationError(() => validateOptions({ events: { revealHeatmapAlpha: 2 } }));
  validationError(() => validateOptions({ events: { heatmapColor: ['#000', { value: 2, color: '#fff' }] } }));
  validationError(() => validateOptions({ events: { heatmapColor: [{ value: 2, color: '#fff' }, { eventType: 'urgent', color: '#000' }] } }));
  assert.deepEqual(parseColor('#0f8'), { red: 0, green: 255, blue: 136, alpha: 1 });
  assert.deepEqual(parseColor('rebeccapurple'), { red: 102, green: 51, blue: 153, alpha: 1 });
  assert.deepEqual(parseColor('rgba(1, 2, 3, 0.25)'), { red: 1, green: 2, blue: 3, alpha: 0.25 });
  validationError(() => parseColor('#abcd'));
  validationError(() => parseColor('rgb(256,0,0)'));
  validationError(() => parseColor('hsl(0,0%,0%)'));
  assert.equal(multiplyColorAlpha('rgba(10,20,30,0.5)', 0.5), 'rgba(10,20,30,0.25)');
  assert.equal(compositeColors('rgba(255,0,0,0.5)', '#000000'), 'rgb(128,0,0)');
  assert.equal(interpolateColor('#000000', '#ffffff', 0.5), 'rgb(128,128,128)');
  assert.equal(averageColors(['#000000', '#ffffff']), 'rgb(180,180,180)');
});

check('CG-071 CG-072 CG-104', 'local Date semantics and exact high-resolution round trips', () => {
  const local = new Date(2024, 5, 7, 8, 9, 10, 11);
  const expectedWall = utc(2024, 5, 7, 8, 9, 10, 11);
  assert.equal(toWallMilliseconds(local), expectedWall);
  assert.equal(toWallMilliseconds(expectedWall), expectedWall);
  const output = fromWallMilliseconds(expectedWall);
  assert.deepEqual(
    [output.getFullYear(), output.getMonth(), output.getDate(), output.getHours(), output.getMinutes(), output.getSeconds(), output.getMilliseconds()],
    [2024, 5, 7, 8, 9, 10, 11],
  );
  for (const extra of [0, 1000, 999999]) {
    const encoded = toEpochNanoseconds(local, extra);
    const roundTrip = fromEpochNanoseconds(encoded);
    assert.equal(toWallMilliseconds(roundTrip.time), expectedWall);
    assert.equal(roundTrip.timeNanoseconds, extra);
  }
  const negative = normalizeTime(-1, 999999);
  assert.equal(negative.epochNanoseconds, -1n);
  assert.equal(negative.timeNanoseconds, 999999);
  const nano = chooseResolution([{ time: 0, timeNanoseconds: 1 }, { time: 1, timeNanoseconds: 2 }]);
  assert.equal(nano.resolution, 'nanosecond');
  const micro = chooseResolution([{ time: 0, timeNanoseconds: 1000 }, { time: 1, timeNanoseconds: 2000 }]);
  assert.equal(micro.resolution, 'microsecond');
  const milli = chooseResolution([0, 1]);
  assert.equal(milli.resolution, 'millisecond');
  const source = toEpochNanoseconds(42, 123456);
  assert.equal(decodeTime(encodeTime(source, nano), nano), source);
  assert.equal(RESOLUTIONS.nanosecond, 1);
});

check('CG-071 CG-104 G01', 'midpoint endpoint precision fallback is deterministic and warning-controlled', () => {
  const safeIntegerSpan = BigInt(Number.MAX_SAFE_INTEGER) - BigInt(Number.MIN_SAFE_INTEGER);
  const nanosecondLimit = safeIntegerSpan / 1000000n * 1000000n;
  const microsecondLimit = safeIntegerSpan / 1000n * 1000000n;
  const messages = [];
  const original = console.warn;
  console.warn = warning => messages.push(warning);
  try {
    assert.equal(chooseResolution([-nanosecondLimit + 1n, 0n], false).resolution, 'nanosecond');
    assert.equal(chooseResolution([0n, nanosecondLimit - 1n], false).resolution, 'nanosecond');
    assert.equal(chooseResolution([-nanosecondLimit, 1n], false).resolution, 'microsecond');
    assert.equal(messages.length, 0);
    assert.equal(chooseResolution([1n, nanosecondLimit + 1n], true).resolution, 'microsecond');
    assert.equal(messages.length, 1);
    assert.ok(messages[0] instanceof ChronoGraphValidationWarning);

    assert.equal(chooseResolution([-microsecondLimit + 1000n, 0n], false).resolution, 'microsecond');
    assert.equal(chooseResolution([0n, microsecondLimit - 1000n], false).resolution, 'microsecond');
    assert.equal(chooseResolution([-microsecondLimit + 1000n, 1000n], true).resolution, 'millisecond');
    assert.equal(messages.length, 2);

    const model = new TimelineModel({ showWarnings: false });
    model.set({ entities: { x: {} }, events: {
      first: { entityIds: ['x'], time: 0, timeNanoseconds: 1 },
      last: { entityIds: ['x'], time: 20_000_000_000, timeNanoseconds: 2 },
    } });
    assert.equal(model.normalized.resolution.resolution, 'microsecond');
    assert.equal(model.getEvent('first').timeNanoseconds % 1000, 0);
    assert.equal(model.getEvent('last').timeNanoseconds % 1000, 0);
  } finally { console.warn = original; }
});

check('G17 P01', 'fit padding, one-time minimum, and marker-excluded resolution', () => {
  const rangeWidth = range => toEpochNanoseconds(range.end, range.endNanoseconds)
    - toEpochNanoseconds(range.start, range.startNanoseconds);
  const model = new TimelineModel({ showWarnings: false }, { now: () => 10_000 });
  model.set({ entities: { x: {} }, events: {
    first: { entityIds: ['x'], time: 0 },
    last: { entityIds: ['x'], time: 1000 },
  } });
  model.fit();
  assert.equal(rangeWidth(model.range()), 1106000000n);

  model.set({ entities: { x: {} }, events: {
    only: { entityIds: ['x'], time: 1000, timeNanoseconds: 1 },
  } });
  const beforeEvent = model.getEvent('only');
  const beforeResolution = model.normalized.resolution;
  model.fit();
  assert.equal(rangeWidth(model.range()), 95040000000000n);
  model.markers([{ label: 'far', time: 20_000_000_000, timeNanoseconds: 2 }]);
  assert.equal(model.normalized.resolution.resolution, beforeResolution.resolution);
  assert.equal(model.normalized.resolution.origin, beforeResolution.origin);
  assert.deepEqual(model.getEvent('only'), beforeEvent);
  model.fit();
  assert.ok(rangeWidth(model.range()) > 95040000000000n);
});

check('G04 G18', 'Timeline emitter retains duplicate handlers and removes all copies', () => {
  const emitter = createEmitter({ allowDuplicates: true });
  const calls = [];
  const handler = value => calls.push(value);
  emitter.on('draw', handler);
  emitter.on('draw', handler);
  emitter.emit('draw');
  assert.deepEqual(calls, [undefined, undefined]);
  emitter.off('draw', handler);
  emitter.emit('draw');
  assert.deepEqual(calls, [undefined, undefined]);

  const shared = createEmitter();
  shared.on('draw', handler);
  shared.on('draw', handler);
  shared.emit('draw', 1);
  assert.deepEqual(calls, [undefined, undefined, 1]);
});

check('CG-070 CG-073', 'adaptive intervals, rounding, names, and all fractional tokens', () => {
  assert.equal(selectInterval(0n, 1000000000n, 1000, 100).unit, 'millisecond');
  assert.equal(toWallMilliseconds(roundToInterval(utc(2024, 5, 7, 8, 9), { unit: 'hour', value: 1 })), utc(2024, 5, 7, 8));
  assert.equal(toWallMilliseconds(roundToInterval(utc(2024, 5, 7, 8, 9), { unit: 'hour', value: 1 }, 'ceil')), utc(2024, 5, 7, 9));
  assert.equal(toWallMilliseconds(roundToInterval(utc(2024, 2, 1), { unit: 'day', value: 2 })), utc(2024, 1, 29));
  assert.equal(toWallMilliseconds(roundToInterval(utc(2024, 2, 3), { unit: 'week', value: 1 })), utc(2024, 1, 26));
  assert.equal(toWallMilliseconds(roundToInterval(utc(2024, 2, 3), { unit: 'week', value: 1 }, 'ceil')), utc(2024, 2, 4));
  const time = new Date(2024, 1, 29, 13, 5, 6, 7);
  assert.equal(formatTime(time, 890123, 'yyyy yy MMMM MMM dddd ddd MM M dd d HH H hh h mm m ss s tt t'), '2024 24 February Feb Thursday Thu 02 2 29 29 13 13 01 1 05 5 06 6 PM P');
  for (let digits = 1; digits <= 9; digits++) {
    assert.equal(formatTime(time, 890123, 'f'.repeat(digits)), '007890123'.slice(0, digits));
  }
  assert.equal(formatTime(time, 0, 'HH:mm tt', { twelveHourClock: true, dateTimeNames: { ampmNames: ['am!', 'pm!'] } }), '01:05 pm!');
  assert.equal(formatTime(time, 0, 'HH:mm', { twelveHourClock: true, dateTimeNames: { ampmNames: ['am!', 'pm!'] } }), '01:05 pm!');
  assert.equal(formatTime(time, 0, 'MMMMM / MMMM', { dateTimeNames: {
    fullMonthNames: Array(12).fill('standalone'), fullMonthNamesInDate: Array(12).fill('in-date'),
  } }), 'standalone / in-date');
  assert.equal(toWallMilliseconds(addInterval(new Date(2024, 1, 1), { unit: 'month', value: 1 })), utc(2024, 2, 1));
  assert.equal(toWallMilliseconds(addInterval(new Date(2024, 0, 1), { unit: 'year', value: 1 })), utc(2025, 0, 1));
});

check('CG-074 CG-075', 'all wrapping modes and leap/year boundaries', () => {
  const source = new Date(2024, 1, 29, 12, 30);
  assert.equal(toWallMilliseconds(wrapTime(source, 0, 'off').time), toWallMilliseconds(source));
  assert.equal(toWallMilliseconds(wrapTime(source, 0, 'day').time), utc(2000, 0, 1, 12, 30));
  assert.equal(toWallMilliseconds(wrapTime(new Date(2024, 0, 1, 1), 0, 'week').time), utc(2000, 0, 3, 1));
  assert.equal(toWallMilliseconds(wrapTime(new Date(2024, 4, 31, 2), 0, 'month').time), utc(2000, 0, 31, 2));
  assert.equal(toWallMilliseconds(wrapTime(source, 0, 'year').time), utc(2000, 1, 29, 12, 30));
  const daySplit = splitWrappedRange({ start: utc(2024, 0, 1, 23), end: utc(2024, 0, 2, 1) }, 'day');
  assert.equal(daySplit.length, 2);
  assert.equal(daySplit[0].end.epochNanoseconds, toEpochNanoseconds(WRAP_BASE_RANGES.day.end));
  const yearSplit = splitWrappedRange({ start: utc(2023, 11, 31), end: utc(2024, 0, 2) }, 'year');
  assert.equal(yearSplit.length, 2);
  const leapSplit = splitWrappedRange({ start: utc(2024, 1, 28), end: utc(2024, 2, 1) }, 'year');
  assert.equal(leapSplit.length, 1);
  assert.equal(toWallMilliseconds(leapSplit[0].end.time), utc(2000, 2, 1));
  assert.deepEqual(Object.keys(WRAP_BASE_RANGES), ['day', 'week', 'month', 'year']);
});

const fixture = () => ({
  entities: {
    a: { label: 'Alpha', data: { team: 'red' }, type: 'child' },
    b: { color: '#00ff00' },
    c: { type: 'implicit' },
  },
  entityTypes: {
    default: { color: '#111111' },
    base: { baseType: 'default', labelColor: '#eeeeee', groupBy: ['team'] },
    child: { baseType: 'base', lineWidth: 3 },
  },
  events: {
    e1: { entityIds: ['a', 'b'], time: 1000, data: { weight: 4 }, type: 'typed' },
    e2: { entityIds: { from: 'b', to: ['c'] }, time: { start: 3000, end: 2000 }, color: 'from' },
    e3: { entityIds: { from: ['a'], to: [] }, time: 5000, timeNanoseconds: 1234 },
  },
  eventTypes: { typed: { baseType: 'default', color: '#ff0000', showArrows: false } },
  timeSeriesCharts: {
    chart: { label: 'Values', data: [{ time: 4000, value: -1 }, { time: 1500, timeNanoseconds: 2, value: 3 }], type: 'step', lineStyle: 'dashed' },
    chart2: { data: [{ time: 2000, value: 5 }] },
  },
  timeSeriesChartStacks: { stack: { chartIds: ['chart', 'chart2'], label: 'Both' } },
  ordering: 'alphabetical',
});

check('CG-010 CG-040 CG-041 CG-042 CG-050 CG-051 CG-052 CG-053 CG-054 CG-055 CG-071 CG-080 CG-081 CG-082', 'normalization, inheritance, endpoints, charts, and stacks', () => {
  const data = fixture();
  data.events.e5 = { entityIds: { from: ['a', 'b'], to: ['a', 'c'] }, time: 5500 };
  const model = new TimelineModel({}, { now: () => 10_000 });
  model.set(data);
  assert.equal(model.normalized.entities.a.style.color, '#111111');
  assert.equal(model.normalized.entities.a.style.labelColor, '#eeeeee');
  assert.equal(model.normalized.entities.a.style.lineWidth, 3);
  assert.equal(model.normalized.entities.c.style.implicit, true);
  assert.deepEqual(model.normalized.events.e1.endpoints, { from: ['a'], to: ['b'], all: ['a', 'b'] });
  assert.deepEqual(model.normalized.events.e5.endpoints, { from: ['a', 'b'], to: ['a', 'c'], all: ['a', 'b', 'c'] });
  assert.equal(model.normalized.events.e1.style.color, '#ff0000');
  assert.equal(model.normalized.events.e2.range.start.epochNanoseconds, toEpochNanoseconds(2000));
  assert.equal(model.normalized.events.e2.range.end.epochNanoseconds, toEpochNanoseconds(3000));
  assert.equal(model.normalized.resolution.resolution, 'nanosecond');
  assert.deepEqual(model.normalized.charts.chart.data.map(point => point.value), [3, -1]);
  assert.deepEqual(model.normalized.charts.chart.data.map(point => point.id), ['chart-0', 'chart-1']);
  assert.deepEqual(model.normalized.charts.chart.data.map(point => point.index), [0, 1]);
  assert.equal(model.normalized.charts.chart.style.type, 'step');
  assert.deepEqual(model.normalized.stacks.stack.chartIds, ['chart', 'chart2']);
  assert.equal(model.normalized.ordering, 'alphabetical');
});

check('CG-010 CG-024 CG-028 CG-029 CG-102', 'defensive getters and range queries', () => {
  const data = fixture();
  const model = new TimelineModel({}, { now: () => 10_000 });
  model.set(data);
  model.range(900, 2500);
  const entity = model.getEntity('a'); entity.label = 'changed';
  const event = model.getEvent('e1'); event.data.weight = 99;
  assert.ok(event.time instanceof Date);
  assert.equal(toWallMilliseconds(event.time), 1000);
  const duration = model.getEvent('e2');
  assert.ok(duration.time.start instanceof Date);
  assert.equal(toWallMilliseconds(duration.time.start), 2000);
  assert.equal(model.getEntity('a').label, 'Alpha');
  assert.equal(model.getEvent('e1').data.weight, 4);
  assert.equal(model.getEntity('missing'), null);
  assert.equal(model.getEvent('missing'), null);
  assert.equal(model.inRange('e1'), true);
  assert.equal(model.inRange('e2'), true);
  assert.equal(model.inRange('missing'), false);
  assert.equal(model.inRange(7000), false);
  assert.equal(model.inRange({ start: 2400, end: 2600 }), true);
  assert.deepEqual(Object.keys(model.getInRangeItems().events).sort(), ['e1', 'e2']);
  assert.deepEqual(Object.keys(model.getInRangeItems().entities).sort(), ['a', 'b', 'c']);
  const range = model.range(); range.start.setFullYear(1900);
  assert.equal(toWallMilliseconds(model.range().start), 900);
});

check('CG-015 CG-016 CG-017 CG-018 CG-021 CG-023', 'focus, highlight, pin, lens, reveal, and ordering state', () => {
  const model = new TimelineModel(); model.set(fixture());
  assert.deepEqual(model.focus(['e1', 'missing']), ['e1', 'a', 'b']);
  assert.deepEqual(model.highlight(['a', 'missing']), ['a']);
  model.pin(['a', 'missing']); assert.deepEqual(model.getPinnedEntityIds(), ['a']);
  model.pin('a', false); assert.deepEqual(model.getPinnedEntityIds(), []);
  assert.equal(model.lens('b'), 'b'); assert.equal(model.lens('missing'), null);
  assert.deepEqual(model.reveal(['e2', 'missing']), ['e2']);
  model.setOrdering('firstevent'); assert.equal(model.normalized.ordering, 'firstevent');
  validationError(() => model.setOrdering('random'));
  model.range(900, 2500);
  assert.deepEqual(Object.keys(model.getInRangeItems({ focus: true }).events), ['e1']);
  assert.deepEqual(Object.keys(model.getInRangeItems({ focus: false }).events).sort(), ['e1', 'e2']);
});

check('CG-020 CG-030 CG-073 CG-075 CG-077', 'atomic options, row minimum, and markers', () => {
  const model = new TimelineModel(); model.set(fixture());
  const options = model.options({ entities: { standardRowHeight: 2 }, scales: { wrapping: 'week' } });
  assert.equal(options.entities.standardRowHeight, 14);
  assert.equal(options.scales.wrapping, 'week');
  assert.equal(toWallMilliseconds(model.range().start), WRAP_BASE_RANGES.week.start);
  options.scales.wrapping = 'day';
  assert.equal(model.options().scales.wrapping, 'week');
  const before = model.options();
  validationError(() => model.options({ events: { heatmapThreshold: NaN } }));
  assert.deepEqual(model.options(), before);
  const markers = model.markers([
    { label: 'point', time: 1000, color: '#fff' },
    { label: 'range', time: { start: 3000, end: 2000 }, showLine: false },
  ]);
  markers[0].label = 'changed';
  assert.equal(model.markers()[0].label, 'point');
  const oldMarkers = model.markers();
  validationError(() => model.markers([{ label: 'bad', time: NaN }]));
  assert.deepEqual(model.markers(), oldMarkers);
});

check('CG-010 CG-040 CG-042 CG-050 CG-053 CG-080 CG-082 CG-100 CG-101 CG-102', 'malformed data is rejected without partial mutation', () => {
  const model = new TimelineModel(); const valid = fixture(); model.set(valid);
  const beforeEntity = model.getEntity('a');
  const invalidCases = [
    null,
    { entities: {} },
    { entities: [], events: {} },
    { entities: { x: { nope: true } }, events: {} },
    { entities: { x: {} }, events: { x: { entityIds: ['x'], time: 0 } } },
    { entities: { x: {} }, events: { e: { entityIds: [], time: 0 } } },
    { entities: { x: {} }, events: { e: { entityIds: ['missing'], time: 0 } } },
    { entities: { x: {} }, events: { e: { entityIds: ['x'], time: new Date(NaN) } } },
    { entities: { x: { type: 'a' } }, entityTypes: { a: { baseType: 'missing' } }, events: {} },
    { entities: { x: {} }, entityTypes: { a: { baseType: 'b' }, b: { baseType: 'a' } }, events: {} },
    { entities: {}, events: {}, timeSeriesCharts: { x: { data: [{ time: 0, value: Infinity }] } } },
    { entities: {}, events: {}, timeSeriesCharts: {}, timeSeriesChartStacks: { x: { chartIds: ['missing'] } } },
  ];
  invalidCases.forEach(candidate => {
    validationError(() => model.set(candidate));
    assert.deepEqual(model.getEntity('a'), beforeEntity);
    assert.equal(model.getEvent('e1').data.weight, 4);
  });
});

check('CG-010 CG-042 CG-053', 'unchanged source branches retain normalized identity', () => {
  const model = new TimelineModel(); const data = fixture(); model.set(data);
  const entities = model.normalized.entities;
  const events = model.normalized.events;
  const charts = model.normalized.charts;
  model.set({ ...data, ordering: 'keyorder' });
  assert.equal(model.normalized.entities, entities);
  assert.equal(model.normalized.events, events);
  assert.equal(model.normalized.charts, charts);
});

check('CG-043 CG-104', 'grouping warnings obey showWarnings', () => {
  const data = { entities: { x: { type: 'grouped', data: { group: { nested: true } } } }, entityTypes: { grouped: { groupBy: ['group'] } }, events: {} };
  const messages = []; const original = console.warn; console.warn = warning => messages.push(warning);
  try {
    new TimelineModel({ showWarnings: false }).set(data); assert.equal(messages.length, 0);
    new TimelineModel({ showWarnings: true }).set(data);
    assert.equal(messages.length, 1);
    assert.ok(messages[0] instanceof ChronoGraphValidationWarning);
  } finally { console.warn = original; }
});

check('CG-043 CG-044 CG-045 CG-046 CG-047 CG-048', 'grouped, ordered, compressed, pinned, focused, and lens row snapshots', () => {
  const model = new TimelineModel(); model.set(fixture()); model.range(0, 6000);
  let rows = deriveRows(model, { y1: 10, y2: 300 });
  assert.ok(rows.rows.some(row => row.type === 'group'));
  assert.deepEqual(rows.rows.filter(row => row.type === 'entity').map(row => row.id), ['a', 'b', 'c']);
  assert.deepEqual(getRowEntityIds(rows, 'a'), ['a']);
  model.setOrdering('keyorder');
  rows = deriveRows(model, { y1: 0, y2: 20 });
  assert.equal(rows.compressed, true);
  assert.deepEqual(new Set(rows.rows.flatMap(row => row.entityIds)), new Set(['a', 'b', 'c']));
  const run = rows.rows.find(row => row.type === 'run');
  assert.ok(rows.rows.some(row => row.type === 'group'));
  if (run) assert.ok(getRowEntityIds(rows, run.id).length > 1);
  model.pin('a'); rows = deriveRows(model, { y1: 0, y2: 20 });
  assert.equal(rows.rows[0].id, 'a');
  model.lens('b'); rows = deriveRows(model, { y1: 0, y2: 48 });
  assert.equal(rows.lens.entityId, 'b');
  assert.ok(rows.rows.some(row => row.type === 'group'));
  assert.ok(rows.rows.slice(rows.lens.start, rows.lens.end).every(row => row.type === 'entity'));
  assert.ok(rows.rows.slice(rows.lens.start, rows.lens.end).some(row => row.id === 'b'));
  assert.ok([-1, 0, 1].includes(lensScrollOffset(rows, 1)));
  assert.equal(lensScrollTarget(rows, 1), 'c');
  model.focus('e1'); rows = deriveRows(model, { y1: 0, y2: 200 });
  assert.deepEqual(new Set(rows.rows.filter(row => row.type === 'entity').map(row => row.id)), new Set(['a', 'b']));
});

check('G11', 'shorten-event-lines greedy ordering for groups larger than 8 entities', () => {
  const model = new TimelineModel();
  const entities = {}; const events = {};
  for (let index = 0; index < 9; index++) entities[`g${index}`] = {};
  for (let index = 0; index < 8; index++) events[`c${index}`] = { entityIds: [`g${index}`, `g${index + 1}`], time: index };
  model.set({ entities, events, ordering: 'shorteneventlines' });
  model.fit();
  const ids = deriveRows(model, { y1: 0, y2: 500 }).rows.filter(row => row.type === 'entity').map(row => row.id);
  assert.deepEqual([...ids].sort(), Object.keys(entities).sort());
});

check('G11', 'shorten-event-lines topology and group-boundary compression', () => {
  const model = new TimelineModel();
  model.set({
    entities: { a: {}, b: {}, c: {}, d: {} },
    events: {
      x: { entityIds: ['a', 'd'], time: 0 },
      y: { entityIds: ['a', 'b'], time: 1 },
      z: { entityIds: ['c', 'd'], time: 2 },
    },
    ordering: 'shorteneventlines',
  });
  model.range(-1, 3);
  let rows = deriveRows(model, { y1: 0, y2: 300 });
  assert.deepEqual(rows.rows.filter(row => row.type === 'entity').map(row => row.id), ['b', 'a', 'd', 'c']);

  const nestedEntities = {}; const nestedEvents = {}; let eventIndex = 0;
  for (let index = 0; index < 10; index++) nestedEntities[`e${index}`] = { type: 'nested', data: { region: index < 5 ? 'west' : 'east', team: index % 2 ? 'odd' : 'even' } };
  const connect = (left, right, count = 1) => { for (let index = 0; index < count; index++) nestedEvents[`n${eventIndex++}`] = { entityIds: [left, right], time: eventIndex }; };
  connect('e0', 'e4', 3); connect('e1', 'e3', 2); connect('e4', 'e5', 4); connect('e5', 'e9', 3); connect('e6', 'e8', 2); connect('e2', 'e7');
  model.set({ entities: nestedEntities, events: nestedEvents, entityTypes: { nested: { groupBy: ['region', 'team'] } }, ordering: 'shorteneventlines' });
  model.fit(); rows = deriveRows(model, { y1: 0, y2: 500 });
  assert.deepEqual(rows.rows.filter(row => row.type === 'entity').map(row => row.id), ['e6', 'e8', 'e2', 'e0', 'e4', 'e5', 'e9', 'e7', 'e1', 'e3']);

  const entities = {}; const events = {};
  for (let index = 0; index < 24; index++) {
    const id = `e${index}`;
    entities[id] = { type: index < 12 ? 'one' : 'two' };
    events[`x${index}`] = { entityIds: [id], time: index };
  }
  model.set({ entities, events, entityTypes: { one: { typeLabel: 'One' }, two: { typeLabel: 'Two' } }, ordering: 'keyorder' });
  model.range(-1, 30);
  rows = deriveRows(model, { y1: 0, y2: 48 });
  assert.deepEqual(rows.rows.filter(row => row.type === 'group').map(row => row.label), ['One', 'Two']);
  rows.rows.filter(row => row.type === 'run').forEach(row => {
    assert.equal(new Set(row.entityIds.map(id => model.normalized.entities[id].typeName)).size, 1);
  });
});

check('CG-055 CG-056 CG-057 CG-058 CG-060 CG-061 CG-062 CG-063', 'event detail, summaries, folds, heatmap values, colors, direction, and reveal state', () => {
  const model = new TimelineModel({ events: { heatmapThreshold: 100, showEventFolds: false } });
  const data = fixture();
  data.events.e4 = { entityIds: ['a', 'b'], time: 1000, data: { weight: 6 }, type: 'typed' };
  model.set(data); model.range(0, 6000);
  const rows = deriveRows(model, { y1: 0, y2: 240 });
  const xForTime = time => Number(time.epochNanoseconds / 1000000n) / 10;
  const foldState = new FoldState();
  let result = aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, now: 0 });
  assert.ok(result.summaries.some(summary => summary.eventIds.includes('e1') && summary.eventIds.includes('e4')));
  assert.equal(resolveEventColor(model, model.normalized.events.e1, 'a'), '#ff0000');
  model.options({ events: { showEventFolds: true } });
  result = aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, now: 0 });
  assert.equal(result.folds.length, 1);
  foldState.toggle(result.folds[0].time, 0);
  result = aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, now: 150 });
  assert.equal(result.folds.filter(fold => fold.open && fold.progress === 1).length, 1);
  assert.ok(result.individual.some(event => event.id === 'e1'));
  model.options({ events: { heatmapThreshold: 2, heatmapValue: 'weight', heatmapDirection: 'from', heatmapColor: [{ value: 4, color: '#000000' }, { value: 10, color: '#ffffff' }] } });
  const aggregationState = new AggregationState();
  result = aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, aggregationState, now: 0 });
  assert.equal(result.heatmapAlpha, 1);
  assert.ok(result.heatmap.some(cell => cell.value >= 10 && cell.eventIds.includes('e1')));
  assert.ok(result.heatmap.every(cell => parseColor(cell.color)));
  model.reveal('e1'); foldState.toggle(toEpochNanoseconds(1000), 0);
  aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, aggregationState, now: 0 });
  result = aggregateEvents(model, rows, { xForTime, timelineBounds: { x1: 0, x2: 600 }, foldState, aggregationState, now: 150 });
  assert.ok(result.individual.some(event => event.id === 'e1'));
  assert.ok(result.heatmap.some(cell => cell.eventIds.includes('e1') && cell.alpha < 1));
  assert.equal(result.folds.length, 0); assert.equal(foldState.openTime, null);
});

check('G10 W01', 'scale-aligned density, reveal, fold, ping, icon, and label phases', () => {
  assert.deepEqual(selectAggregationInterval(0n, 10000000000n, 508), { unit: 'millisecond', value: 200, nanoseconds: 200000000 });
  assert.deepEqual(selectAggregationInterval(0n, 1000000000000n, 508), { unit: 'second', value: 30, nanoseconds: 30000000000 });

  const model = new TimelineModel({ events: { heatmapThreshold: 81, showEventFolds: false }, scales: { showAtTop: false, showAtBottom: false } });
  const events = {};
  for (let index = 0; index < 80; index++) events[`e${index}`] = { entityIds: ['a'], time: index * 100 };
  model.set({ entities: { a: {} }, events }); model.range(-1000, 9000);
  const rows = deriveRows(model, { y1: 0, y2: 24 });
  const range = { start: normalizeTime(-1000), end: normalizeTime(9000) };
  const xForTime = time => 92 + Number(time.epochNanoseconds - range.start.epochNanoseconds) / Number(range.end.epochNanoseconds - range.start.epochNanoseconds) * 508;
  const aggregationState = new AggregationState();
  const args = { xForTime, timelineBounds: { x1: 92, x2: 600 }, range, aggregationState, now: 0 };
  let result = aggregateEvents(model, rows, args);
  assert.equal(result.heatmapAlpha, 0); assert.equal(result.detailAlpha, 1); assert.equal(result.active, false);
  model.options({ events: { heatmapThreshold: 80 } });
  result = aggregateEvents(model, rows, args);
  assert.equal(result.active, true); assert.equal(result.heatmapAlpha, 0);
  result = aggregateEvents(model, rows, { ...args, now: 150 });
  assert.equal(result.heatmapAlpha, 0.5); assert.equal(result.detailAlpha, 0.5);
  result = aggregateEvents(model, rows, { ...args, now: 300 });
  assert.equal(result.heatmapAlpha, 1); assert.equal(result.detailAlpha, 0); assert.equal(result.active, false);
  assert.equal(result.heatmap.length, 40);
  assert.ok(result.heatmap.every(cell => cell.interval.unit === 'millisecond' && cell.interval.value === 200));
  assert.ok(result.heatmap.every(cell => cell.range.end.epochNanoseconds - cell.range.start.epochNanoseconds === 200000000n));

  model.reveal('e0');
  aggregateEvents(model, rows, { ...args, now: 300 });
  result = aggregateEvents(model, rows, { ...args, now: 375 });
  assert.equal(result.revealAlphas.get('e0'), 0.5);
  assert.equal(result.heatmap.find(cell => cell.eventIds.includes('e0')).alpha, 0.75);
  assert.ok(result.individual.some(event => event.id === 'e0'));
  result = aggregateEvents(model, rows, { ...args, now: 450 });
  assert.equal(result.revealAlphas.get('e0'), 1);
  assert.equal(result.heatmap.find(cell => cell.eventIds.includes('e0')).alpha, 0.5);
  model.reveal([]); aggregateEvents(model, rows, { ...args, now: 450 });
  result = aggregateEvents(model, rows, { ...args, now: 600 });
  assert.equal(result.revealAlphas.has('e0'), false); assert.equal(result.active, false);

  const fold = new FoldState();
  fold.toggle(1000n, 0); assert.equal(fold.progress(1000n, 75), 0.5); assert.equal(fold.isActive(75), true);
  assert.equal(fold.progress(1000n, 150), 1); assert.equal(fold.isActive(150), false);
  fold.toggle(1000n, 150); assert.equal(fold.progress(1000n, 225), 0.5);
  assert.equal(fold.progress(1000n, 300), 0); assert.equal(fold.isActive(300), false);

  const text = [];
  const ctx = {
    globalAlpha: 1, save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, stroke() {}, fill() {},
    clearRect() {}, strokeRect() {}, setLineDash() {}, arc() {}, fillRect() {}, fillText(value) { text.push(value); },
    measureText(value) { return { width: String(value).length * 7 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  const painted = new TimelineModel({ entities: { truncateLabelsAt: 5 }, scales: { showAtTop: false, showAtBottom: false } });
  painted.set({ entities: { a: { label: 'ABCDEFGHIJK', glyph: { fontIcon: {} } } }, events: { e: { entityIds: ['a'], time: 0 } } });
  painted.range(-1, 1);
  let frame = renderTimeline(ctx, { width: 220, height: 120 }, painted, {
    aggregationState: new AggregationState(), foldState: new FoldState(),
    pings: [{ ids: ['e'], options: { color: '#909090', mode: 'individual', repeat: 1, spread: 42, strokeWidth: 12, time: 800 }, start: 0 }], now: 400,
  });
  assert.ok(text.includes('ABCDE…')); assert.ok(text.includes(''));
  assert.equal(frame.pingPoints.length, 1);
  assert.ok(Math.abs(frame.pingPoints[0].alpha - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(frame.pingPoints[0].spread - (0.1 + 41.9 * Math.SQRT1_2)) < 1e-9);
  assert.ok(Math.abs(frame.pingPoints[0].strokeWidth - (0.1 + 11.9 * Math.SQRT1_2)) < 1e-9);

  painted.set({ entities: { a: {}, b: {} }, events: {
    range: { entityIds: ['a'], time: { start: -500, end: 500 } },
    later: { entityIds: ['b'], time: { start: 250, end: 750 } },
  } });
  painted.range(-1000, 1000);
  frame = renderTimeline(ctx, { width: 220, height: 120 }, painted, {
    aggregationState: new AggregationState(), foldState: new FoldState(),
    pings: [{ ids: ['range'], options: { color: '#909090', mode: 'individual', repeat: 1, spread: 42, strokeWidth: 12, time: 800 }, start: 0 }], now: 400,
  });
  assert.ok(frame.pingPoints[0].x1 < frame.pingPoints[0].x2);
  frame = renderTimeline(ctx, { width: 220, height: 120 }, painted, {
    aggregationState: new AggregationState(), foldState: new FoldState(),
    pings: [{ ids: ['range', 'later'], options: { color: '#909090', mode: 'grouped', repeat: 1, spread: 42, strokeWidth: 12, time: 800 }, start: 0 }], now: 400,
  });
  assert.equal(frame.pingPoints.length, 1);
  assert.ok(frame.pingPoints[0].x1 < frame.pingPoints[0].x2 && frame.pingPoints[0].y1 < frame.pingPoints[0].y2);
});

check('G03 G05 G06 G07 G08 G09 G19', 'deterministic painted geometry, targets, markers, scales, and charts', () => {
  const commands = { arcs: [], fills: [], gradients: [], text: [] };
  const ctx = {
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, stroke() {}, fill() {},
    clearRect() {}, strokeRect() {}, setLineDash() {},
    arc(...args) { commands.arcs.push(args); },
    fillRect(...args) { commands.fills.push(args); },
    fillText(...args) { commands.text.push(args); },
    measureText(text) { return { width: String(text).length * 7 }; },
    createLinearGradient(...args) { commands.gradients.push(args); return { addColorStop() {} }; },
  };
  const directed = new TimelineModel({ scales: { showAtTop: false, showAtBottom: false }, timeSeriesCharts: { sizePercent: 40 } });
  directed.set({
    entities: { a: { color: '#ff0000' }, b: { color: '#00ff00' }, c: { color: '#0000ff' } },
    events: { e: { entityIds: { from: ['a', 'b'], to: ['a', 'c'] }, time: { start: -500, end: 500 }, color: 'from' } },
    timeSeriesCharts: {
      low: { data: [{ time: -1000, value: 0 }, { time: 1000, value: 10 }] },
      high: { data: [{ time: -1000, value: 100 }, { time: 1000, value: 110 }] },
    },
    timeSeriesChartStacks: { stack: { chartIds: ['low', 'high'] } },
  });
  directed.range(-2000, 2000);
  let frame = renderTimeline(ctx, { width: 500, height: 300 }, directed, { foldState: new FoldState() });
  assert.equal(frame.hitRegions.some(hit => hit.targetType === 'glyph'), false);
  assert.equal(frame.hitRegions.some(hit => hit.targetType === 'marker'), false);
  assert.ok(commands.gradients.some(args => args.every(Number.isFinite) && args.some(value => Math.abs(value) > 1)));
  const chart = frame.hitRegions.find(hit => hit.nearestPoints);
  assert.deepEqual(chart.nearestPoints.map(item => item.subItem.subId).sort(), ['high-0', 'high-1', 'low-0', 'low-1']);
  const points = Object.fromEntries(chart.nearestPoints.map(item => [item.subItem.subId, item.subItem]));
  assert.ok(points['low-1'].y > points['high-0'].y);

  directed.set({ entities: { a: { glyph: true } }, events: { e: { entityIds: ['a'], time: 0 } } });
  directed.range(-1, 1);
  frame = renderTimeline(ctx, { width: 500, height: 300 }, directed, { foldState: new FoldState() });
  assert.equal(frame.hitRegions.some(hit => hit.targetType === 'glyph'), true);

  const wrapped = new TimelineModel({ scales: { wrapping: 'day', showAtTop: false, showAtBottom: false } });
  wrapped.set({ entities: { a: {} }, events: { e: { entityIds: ['a'], time: utc(2024, 0, 1, 12) } } });
  wrapped.markers([{ label: 'overnight', time: { start: utc(2024, 0, 1, 23), end: utc(2024, 0, 2, 1) } }]);
  wrapped.fit();
  commands.fills.length = 0; commands.arcs.length = 0; commands.text.length = 0;
  frame = renderTimeline(ctx, { width: 500, height: 300 }, wrapped, { foldState: new FoldState() });
  assert.equal(frame.geometry.timeline.y1, 28); assert.equal(frame.geometry.timeline.y2, 272);
  const markerLabels = commands.text.filter(([text]) => text === 'overnight');
  assert.ok(markerLabels.every(([, , y]) => y >= 0 && y <= 300));
  const bands = commands.fills.filter(([, y, width, height]) => y === frame.geometry.timeline.y1 && height === frame.geometry.timeline.y2 - frame.geometry.timeline.y1 && width > 0 && width < 500);
  assert.ok(bands.length >= 2);
  assert.ok(commands.arcs.some(([, y]) => y === frame.geometry.timeline.y1 - 9));
  assert.ok(commands.arcs.some(([, y]) => y === frame.geometry.timeline.y2 + 9));
  assert.equal(frame.hitRegions.some(hit => hit.targetType === 'marker'), false);

  const calendar = new TimelineModel({ scales: { showAtTop: true, showAtBottom: false } });
  calendar.set({ entities: { a: {} }, events: {
    first: { entityIds: ['a'], time: utc(2024, 0, 1) }, last: { entityIds: ['a'], time: utc(2024, 4, 1) },
  } });
  calendar.range(utc(2024, 0, 1), utc(2024, 4, 1));
  frame = renderTimeline(ctx, { width: 500, height: 300 }, calendar, { foldState: new FoldState() });
  const monthDurations = frame.hitRegions.filter(hit => hit.targetType === 'scale' && ['fullMonth', 'shortMonth', 'fullMonthYear'].includes(hit.subItem.formatSlot))
    .map(hit => (hit.range.end.epochNanoseconds - hit.range.start.epochNanoseconds) / 86400000000000n);
  assert.ok(monthDurations.includes(29n));
  assert.ok(monthDurations.includes(31n));
});

console.log(`Timeline unit checks passed: ${checks.length}`);
checks.forEach(({ ids, name }) => console.log(`  PASS ${ids}: ${name}`));
