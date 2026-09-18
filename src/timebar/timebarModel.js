/**
 * Time bar model / state.
 *
 * PARTIAL PORT — see "Erased and corrupted sites" below.
 *
 * Provenance (artifact `test.js`, region 24000-25999; this function occupies lines
 * 25485-26084, ending immediately before `function Tk()` at 26085 — verified by scanning
 * module-scope declarations in the region):
 *
 *   `Bk` -> `createTimebarModel`  (25485-26084)
 *
 * Inner functions, in artifact order:
 *
 *   `x`  -> `requestRedraw`              `v`  -> `setRanges`
 *   `M`  -> `rateIndexForTimeRate`       `I`  -> `rateIndexForUnit`
 *   `E`  -> `minimumRateIndex`           `k`  -> `chooseTickRates`
 *   `C`  -> `normaliseMinScale`          `S`  -> `normaliseMaxRange`
 *   `R`  -> `minimumRangeFromScale`      `Y`  -> `clearSelectionState`
 *   `Z`  -> `setMarks`                   `D`  -> `applySelection`
 *   `O`  -> `setSelectionColour`         `P`  -> `itemIndexAtTime`
 *   `z`  -> `getClickedBar`              `V`  -> `findRange`
 *   `X`  -> `idsBetween`                 `W`  -> `hasGroups`
 *   `N`  -> `adjustIdCounts`             `U`  -> `updateIdCounts`
 *   `j`  -> `rangeLimits`                `K`  -> `recomputeBarBounds`
 *   `H`  -> `dataRange`                  `Q`  -> `eachTick`
 *   `nt` -> `getHistogram`               `it` -> `getSmoothArea`
 *   `lt` -> `getTimeRate`                `ct` -> `nextPage`
 *   `dt` -> `fireStartIfReached`         `ft` -> `fireEndIfReached`
 *   `ht` -> `setInnerRangeSide`          `gt` -> `getSideLimits`
 *   `mt` -> `limitInnerRange`            `bt` -> `parseItemDate`
 *   `vt` -> `parseItems`                 `At` -> `appendTotals`
 *   `wt` -> `accumulateGroupTotals`      `Mt` -> `accumulateIdCount`
 *   `It` -> `rebuildAggregates`          `kt` -> `compareTimes`
 *   `Ct` -> `compareItems`               `St` -> `load`
 *   `Lt` -> `mergeSortedItems`           `Bt` -> `merge`
 *   `Tt` -> `removeItem`                 `Rt` -> `offsetRanges`
 *   `Yt` -> `mark`                       `Zt` -> `selection`
 *   `Ot` -> `expandRange`                `Pt` -> `outerRangeFor`
 *   `Ft` -> `setInner`                   `zt` -> `notifyRangeChange`
 *   `Vt` -> `setOuter`                   `Wt` -> `refreshControlBarColour`
 *   `Nt` -> `updateOptions`              `Ut` -> `setSize`
 *   `jt` -> `snapRangeToHistogram`       `Kt` -> `fitHistogramBarsExactly`
 *   `Ht` -> `triggerTimeBarChanged`      `Qt` -> `getIdcounts`
 *   `Jt` -> `getRangeForIds`             `_t` -> `getIds`
 *   `qt` -> `forEachGroup`               `$t` -> `forEachSelection`
 *
 * Inner functions named only by the returned facade — their bodies are erased from the
 * artifact (no declaration exists anywhere between 25485 and 26084; the identifiers collide
 * with unrelated module-scope helpers at lines 243-289, which is how they went missing):
 *
 *   `w`  -> `fontSizeFactor`             `F`  -> `timeToX`
 *   `G`  -> `xToTime`                    `rt` -> `getBounds`
 *   `st` -> `getInnerRange`              `at` -> `getOuterRange`
 *   `ut` -> `privateGetItems`            `pt` -> `hasItems`
 *   `yt` -> `inMainBarOrHistogram`       (PARTIAL SEAM — see below)
 *
 * Reconstructed from evidence inside the surviving code:
 *   - `fontSizeFactor`: the expression `settings.options.fontSize / settings.bars.defaultFontSize`
 *     appears verbatim twice (in `M` at 25514 and `K` at 25667).
 *   - `timeToX`: `h.x1 + (i - u.t1) / lt()` appears verbatim in `Q` (25680) and is the argument
 *     `F` passed to the histogram builders.
 *   - `xToTime`: `u.t1 + (t - h.x1) * lt()` appears verbatim in `V` (25622).
 *   - `getBounds` / `getInnerRange` / `getOuterRange` / `privateGetItems` / `hasItems` return
 *     the corresponding closure state (`h`, `c`, `u`, `s`, `s.length > 0`); nothing else in the
 *     closure can satisfy those names and the facade keys.
 *
 * Erased and corrupted sites (each quoted at its site in the code below):
 *   - `yt` / `inMainBarOrHistogram` is fully erased and nothing in the artifact constrains its
 *     geometry test, so it is an injected seam that throws unless supplied.
 *   - `Nt` / `updateOptions` is gutted: three of its four statements are discarded expressions.
 *     Only `K()` survives; the rest is behind the injected `applyOptionUpdates` seam, which
 *     throws unless supplied.
 *   - `wt`, `Ct`, `Lt`, `St`, `Bt`, `Tt`, `Rt`, `zt`, `Kt`, `Z`, `vt` each had a call replaced
 *     by a discarded predicate. In every case the substitution preserved the receiver or an
 *     argument expression, and the intended callee is an otherwise-unreachable local
 *     (`At`, `kt`, `Ct`, `vt`, `bt`, `It`, `jt`, `Ft`), so the repair is stated at each site.
 *   - Minifier name collisions: inside `M`, `k` and `gt` the artifact reads `n.options...` /
 *     `n.histogram.minwidth` while `n` is simultaneously a local counter, which would throw on
 *     the temporal dead zone. Descriptive names resolve the collision; no behaviour is invented.
 *
 * Latent artifact bug, preserved verbatim: `C`/`S` fall back to `hE.sec` (numeric 1) where every
 * caller then does `hE[units]` — i.e. `TIME_UNIT[1]`, which is `undefined`. Repairing it to the
 * string `'sec'` is not supported by anything in the artifact, so it is left as found.
 *
 * Anti-tamper padding: none. The region 25485-26084 was scanned for `new Date /`,
 * `window["D" + ...toString(radix)]` and stray unreferenced numeric arrays; the only numeric
 * array present (`b`, the unit-to-milliseconds ladder) is referenced by `k`, `R` and `j`.
 * Nothing was dropped.
 */

import {
  cloneDeep,
  forEachValue,
  mergeInto,
  throttle,
  toArray,
  toIdLookup,
  toIdSet,
} from '../chart/coreUtils.js';
import { TIME_UNIT, addUtcInterval, toUtcTimestamp, truncateUtcTime } from '../core/dateFormat.js';
import { parseColorChannels } from '../core/color.js';
// `Lk` (25482) is owned by src/timebarDrawing.js. Its exported name there was not known when
// this file was written, so the import is written against the descriptive name implied by the
// body (`{startTotals: [0], endTotals: [0]}`). If the drawing module exports it under another
// name, only this specifier needs changing.
import { createEmptyTotals } from './timebarDrawing.js';

/** Milliseconds per unit, indexed by `TIME_UNIT`. Artifact `b` (25497). */
const UNIT_MILLISECONDS = [1, 1e3, 6e4, 36e5, 864e5, 6048e5, 2592e6, 31536e6];

/** Default selection colours, keyed `colour0`..`colour2`. Inlined in artifact `O` (25607). */
const DEFAULT_SELECTION_COLOURS = {
  colour0: 'rgb(114, 179, 0)',
  colour1: 'rgb(255, 153, 0)',
  colour2: 'rgb(178, 38, 9)',
};

const isFiniteNumber = Number.isFinite;

function unsupplied(name) {
  return () => {
    throw new Error(
      `timebarModel: \`${name}\` is erased from the artifact and was not injected. ` +
        'Supply it through the fourth argument of createTimebarModel.',
    );
  };
}

/**
 * Builds the time bar's model: the inner (selected) and outer (visible) time ranges, the zoom
 * rate ladder, tick generation, bar layout bounds, x <-> time mapping and range/id lookups.
 *
 * The whole thing stays in one closure because every function reads the same mutable state.
 *
 * @param {object} events            component event hub — `privateFire`, `fire`
 * @param {object} legacyEvents      legacy emitter — `trigger`
 * @param {object} settings          time bar settings (`createTimebarOptions` in
 *                                   src/timebarOptions.js, artifact `BE`)
 * @param {object} [hooks]           seams for callees that are unported or erased
 * @param {Function} [hooks.buildHistogram]        artifact `xk` (25352), unported. Default no-op.
 * @param {Function} [hooks.buildSmoothArea]       artifact `Sk` (25453), unported. Default no-op.
 * @param {Function} [hooks.inMainBarOrHistogram]  artifact `yt`, erased. Default throws.
 * @param {Function} [hooks.applyOptionUpdates]    the erased tail of `Nt`. Default throws.
 * @returns {object} the model facade
 */
export function createTimebarModel(events, legacyEvents, settings, hooks = {}) {
  const buildHistogram = hooks.buildHistogram || (() => {});
  const buildSmoothArea = hooks.buildSmoothArea || (() => {});
  const inMainBarOrHistogram = hooks.inMainBarOrHistogram || unsupplied('inMainBarOrHistogram');
  const applyOptionUpdates = hooks.applyOptionUpdates || unsupplied('applyOptionUpdates');

  let viewportWidth = 0;
  let viewportHeight = 0;
  const rates = settings.rates;
  /** All loaded item events, sorted by `compareItems`. Artifact `s`. */
  let allItems = [];
  /** Running group totals: one entry per category plus the catch-all. Artifact `a`. */
  const groupTotals = { named: new Map(), other: createEmptyTotals() };
  /** Marked time periods. Artifact `l`. */
  let marks = [];
  /** The selected range. Artifact `c`. */
  const innerRange = { t1: 0, t2: 0 };
  /** The visible range, which extends past the selected range by the slider factors. Artifact `u`. */
  const outerRange = { t1: 0, t2: 0 };
  /** id -> number of open intervals covering the inner range. Artifact `d`. */
  let idCounts = {};
  /** The range `idCounts` was last brought up to date for. Artifact `f`. */
  const countedRange = { t1: 0, t2: 0 };
  /** Bar layout bounds. Artifact `h`. */
  let barBounds;
  /** The rate row currently in force: `{histogram, major, minor, timeRate}`. Artifact `g`. */
  let tickRates;
  /** Per selection index: id lookup and running totals. Artifact `p`, `m`. */
  const selectionLookups = [];
  const selectionTotals = [];
  /** The raw selection descriptor last passed in. Artifact `y`. */
  let currentSelection = null;

  /** `x` -> `requestRedraw` */
  function requestRedraw() {
    events.privateFire('redraw');
  }

  /** `v` -> `setRanges` */
  function setRanges(innerT1, innerT2, outerT1, outerT2) {
    innerRange.t1 = innerT1;
    innerRange.t2 = innerT2;
    outerRange.t1 = outerT1;
    outerRange.t2 = outerT2;
    if (barBounds) {
      tickRates = chooseTickRates(outerRange);
      requestRedraw();
    }
    histogramDirty = true;
    smoothAreaDirty = true;
  }

  /**
   * `w` -> `fontSizeFactor` (erased; reconstructed from the expression inlined in `M` and `K`)
   */
  function fontSizeFactor() {
    return settings.options.fontSize / settings.bars.defaultFontSize;
  }

  /**
   * `M` -> `rateIndexForTimeRate`
   *
   * Artifact reads `const e = n.options.fontSize / n.bars.defaultFontSize; let n = 0;` — the
   * minifier gave the counter the same name as the settings object.
   */
  function rateIndexForTimeRate(timeRate) {
    const scale = fontSizeFactor();
    let index = 0;
    for (; rates[index].max < timeRate * scale && index < rates.length; ) index++;
    return index;
  }

  /** `I` -> `rateIndexForUnit` */
  function rateIndexForUnit(unitName, step) {
    const unit = TIME_UNIT[unitName];
    for (let index = 0; index < rates.length; index++) {
      const minor = rates[index].minor;
      if (minor.units > unit || (minor.units === unit && minor.by >= step)) {
        return index > 0 ? index - 1 : index;
      }
    }
    return rates.length - 2;
  }

  /** `E` -> `minimumRateIndex` */
  function minimumRateIndex() {
    let index = 0;
    if (settings.options.minScale) {
      const minScale = normaliseMinScale(settings.options.minScale);
      index = rateIndexForUnit(minScale.units, minScale.value);
    }
    return index;
  }

  /**
   * `k` -> `chooseTickRates`
   *
   * Artifact reads `>= n.histogram.minwidth` inside a loop whose counter is also called `n`;
   * the receiver is the settings object. `major`/`minor` are captured before the loop runs,
   * so they keep the coarser row while `histogram` follows the loop — preserved as found.
   */
  function chooseTickRates(range) {
    const timeRate = (range.t2 - range.t1) / (barBounds.x2 - barBounds.x1);
    let index = rateIndexForTimeRate(timeRate);
    const floorIndex = minimumRateIndex();
    index = index <= floorIndex ? floorIndex + 1 : index;
    const major = rates[index].major;
    const minor = rates[index].minor;
    for (
      ;
      index > 0 &&
      (UNIT_MILLISECONDS[rates[index - 1].minor.units] * rates[index - 1].minor.by) / timeRate >=
        settings.histogram.minwidth &&
      index - 1 > floorIndex;

    ) {
      index--;
    }
    return { histogram: rates[index].minor, major, minor, timeRate };
  }

  /**
   * `C` -> `normaliseMinScale`
   *
   * The `TIME_UNIT.sec` fallback is a numeric unit index where callers then index `TIME_UNIT`
   * by it. Preserved verbatim; see the latent-bug note in the file header.
   */
  function normaliseMinScale(scale) {
    return {
      units: Object.prototype.hasOwnProperty.call(TIME_UNIT, scale.units) ? scale.units : TIME_UNIT.sec,
      value: isFiniteNumber(scale.value) ? Math.round(Math.abs(scale.value)) : 1,
    };
  }

  /** `S` -> `normaliseMaxRange` */
  function normaliseMaxRange(scale) {
    return {
      units: Object.prototype.hasOwnProperty.call(TIME_UNIT, scale.units) ? scale.units : TIME_UNIT.sec,
      value: isFiniteNumber(scale.value)
        ? Math.round(Math.abs(scale.value))
        : settings.baseRangeLimits.max,
    };
  }

  /** `R` -> `minimumRangeFromScale` */
  function minimumRangeFromScale() {
    const floorIndex = minimumRateIndex();
    let pixels;
    let rateMax = rates[floorIndex].max;
    if (settings.options.sliders === 'fixed') {
      pixels = viewportWidth / (1 + settings.freeSideFactor);
    } else if (settings.options.sliders === 'free') {
      rateMax = 1;
      const minor = rates[floorIndex + 1].minor;
      pixels = UNIT_MILLISECONDS[minor.units] * minor.by;
    } else {
      pixels = viewportWidth;
    }
    return Math.round(rateMax * pixels);
  }

  /** `Y` -> `clearSelectionState` */
  function clearSelectionState() {
    currentSelection = null;
    for (let index = 0; index < selectionLookups.length; index++) {
      selectionTotals[index] = null;
      selectionLookups[index] = null;
    }
    selectionTotals.length = 0;
    selectionLookups.length = 0;
  }

  /**
   * `Z` -> `setMarks`
   *
   * Artifact reads `mt.includes(e.dt1)` / `mt.includes(e.dt2)`. `mt` in this scope is
   * `limitInnerRange`, which has no `includes`; the value being produced is a timestamp taken
   * from a `dt1`/`dt2` property and compared for ordering, so the callee is `toUtcTimestamp`
   * (`kE`, used unmangled by `bt` and `_t` for exactly this). The `load:`-prefixed validator
   * `parseItemDate` is not used here because these errors are `mark:`-prefixed.
   */
  function setMarks(rawMarks) {
    marks = [];
    let mark;
    for (let index = 0; index < rawMarks.length; index++) {
      const candidate = rawMarks[index];
      if (
        !(
          typeof candidate !== 'object' ||
          candidate === null ||
          candidate instanceof Date ||
          Array.isArray(candidate)
        )
      ) {
        const hasStart = 'dt1' in candidate;
        const hasEnd = 'dt2' in candidate;
        if (!hasStart && !hasEnd) {
          throw new Error('mark: TimePeriod object must have a dt1 or dt2 property.');
        }
        mark = candidate;
        const start = hasStart ? toUtcTimestamp(mark.dt1) : -Infinity;
        if ((hasEnd ? toUtcTimestamp(mark.dt2) : Infinity) < start) {
          throw new Error('mark: TimePeriod dt2 time must be after dt1 time.');
        }
      } else {
        mark = candidate;
      }
      marks.push(cloneDeep(mark));
    }
  }

  /** `D` -> `applySelection` */
  function applySelection(selections) {
    currentSelection = selections;
    let selectionIndex;
    let itemIndex;
    for (selectionIndex = 0; selectionIndex < selections.length; selectionIndex++) {
      const slot = selections[selectionIndex].index || 0;
      if (slot < settings.selection.maxNumber && selections[selectionIndex].id) {
        const ids = toArray(selections[selectionIndex].id);
        if (ids.length) {
          selectionLookups[slot] = toIdLookup(ids);
          selectionTotals[slot] = { startTotals: [], endTotals: [] };
          let startTotal = 0;
          let endTotal = 0;
          for (itemIndex = 0; itemIndex < allItems.length; itemIndex++) {
            const item = allItems[itemIndex];
            selectionTotals[slot].startTotals[itemIndex] = startTotal;
            selectionTotals[slot].endTotals[itemIndex] = endTotal;
            if (item.id in selectionLookups[slot]) {
              if (item.t <= item.other) startTotal += item.v;
              if (item.t >= item.other) endTotal += item.v;
            }
          }
          selectionTotals[slot].startTotals[itemIndex] = startTotal;
          selectionTotals[slot].endTotals[itemIndex] = endTotal;
          setSelectionColour(slot, selections[selectionIndex].c);
        } else if (!ids.length && selectionTotals[slot]) {
          selectionTotals[slot] = null;
          selectionLookups[slot] = null;
        }
      }
    }
  }

  /** `O` -> `setSelectionColour` */
  function setSelectionColour(slot, requestedColour) {
    let colour = DEFAULT_SELECTION_COLOURS[`colour${slot}`];
    if (requestedColour && parseColorChannels(requestedColour).length) colour = requestedColour;
    settings.selection[`colour${slot}`] = colour;
  }

  /** `P` -> `itemIndexAtTime` (lower-bound binary search over `allItems`) */
  function itemIndexAtTime(time) {
    let low = 0;
    let high = allItems.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      let itemTime = allItems[mid].t;
      if (itemTime === time && !(allItems[mid].t <= allItems[mid].other)) itemTime--;
      if (itemTime < time) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** `z` -> `getClickedBar` */
  function getClickedBar(y) {
    if (y >= barBounds.bars.major.y1) return 'major';
    if (y >= barBounds.bars.minor.y1) return 'minor';
    return 'histogram';
  }

  /** `V` -> `findRange` — the tick interval under `x` on the bar at `y` */
  function findRange(x, y, barName) {
    const bar = barName || getClickedBar(y);
    const time = xToTime(x);
    let found;
    eachTick(bar, (tickStart, tickEnd) => {
      if (tickEnd > time) {
        found = { t1: tickStart, t2: tickEnd, bar };
        return true;
      }
      return false;
    });
    return found;
  }

  /** `X` -> `idsBetween` */
  function idsBetween(fromTime, toTime) {
    const fromIndex = itemIndexAtTime(fromTime);
    const toIndex = itemIndexAtTime(toTime);
    const ids = {};
    let index;
    let item;
    const openCounts = {};
    for (index = 0; index < fromIndex; index++) {
      item = allItems[index];
      if (item.t !== item.other) {
        openCounts[item.id] = (openCounts[item.id] || 0) + (item.t < item.other ? 1 : -1);
      }
    }
    forEachValue(openCounts, (count, id) => {
      if (count > 0) ids[id] = true;
    });
    for (index = fromIndex; index < toIndex; index++) ids[allItems[index].id] = true;
    return Object.keys(ids);
  }

  /** `W` -> `hasGroups` */
  function hasGroups() {
    const groups = settings.options.groups;
    return !(!groups.groupBy || !groups.categories);
  }

  /** `N` -> `adjustIdCounts` */
  function adjustIdCounts(fromTime, toTime, countStarts, delta) {
    const fromIndex = itemIndexAtTime(fromTime);
    const toIndex = itemIndexAtTime(toTime);
    for (let index = fromIndex; index < toIndex; index++) {
      const item = allItems[index];
      if (countStarts ? item.t <= item.other : item.t >= item.other) {
        const id = item.id;
        idCounts[id] = (idCounts[id] || 0) + delta;
      }
    }
  }

  /** `U` -> `updateIdCounts` — walks `idCounts` from `countedRange` to `innerRange` */
  function updateIdCounts() {
    const t1 = innerRange.t1;
    const t2 = innerRange.t2;
    const countedT1 = countedRange.t1;
    const countedT2 = countedRange.t2;
    if (t1 < countedT1) adjustIdCounts(t1, countedT1, false, 1);
    else if (t1 > countedT1) adjustIdCounts(countedT1, t1, false, -1);
    if (t2 > countedT2) adjustIdCounts(countedT2, t2, true, 1);
    else if (t2 < countedT2) adjustIdCounts(t2, countedT2, true, -1);
    countedRange.t1 = t1;
    countedRange.t2 = t2;
  }

  /** `j` -> `rangeLimits` */
  function rangeLimits() {
    const range = dataRange();
    let max = range ? 2 * (range.t2 - range.t1) : settings.baseRangeLimits.max;
    let min = settings.baseRangeLimits.min;
    if (settings.options.minScale) min = minimumRangeFromScale();
    else if (settings.options.minRange) min = Math.max(min, settings.options.minRange);
    if (settings.options.maxRange !== 'auto') {
      const maxRange = normaliseMaxRange(settings.options.maxRange);
      const unit = TIME_UNIT[maxRange.units];
      max = maxRange.value * UNIT_MILLISECONDS[unit];
    } else {
      max = Math.max(max, Math.floor(4 * min));
    }
    min = Math.min(min, Math.floor(max / 4));
    return { max, min };
  }

  /** `K` -> `recomputeBarBounds` */
  function recomputeBarBounds() {
    const x1 = 0;
    const x2 = viewportWidth;
    const controlBarHeight = settings.options.showControlBar ? settings.controlbar.height : 0;
    const scale = fontSizeFactor();
    const minorHeight = settings.options.scale.showMinor ? settings.bars.minor.height * scale : 0;
    const majorHeight = settings.options.scale.showMajor ? settings.bars.major.height * scale : 0;
    const bottom = viewportHeight - controlBarHeight;
    const majorTop = bottom - majorHeight;
    const minorTop = majorTop - minorHeight;
    const histogramBase = minorTop - settings.histogram.dy;
    const maxBarHeight = histogramBase - settings.histogram.topdy;
    const maxSelectionHeight = maxBarHeight * settings.selection.reducingFactor;
    barBounds = {
      bars: { major: { y1: majorTop, y2: bottom }, minor: { y1: minorTop, y2: majorTop } },
      histogram: { ybase: histogramBase, maxbarh: maxBarHeight, maxselh: maxSelectionHeight },
      x1,
      y1: minorTop,
      x2,
      y2: bottom,
      width: viewportWidth,
      height: viewportHeight,
    };
  }

  /** `H` -> `dataRange` — the span of loaded items, ignoring open-ended ones */
  function dataRange() {
    if (allItems.length > 0) {
      let first = 0;
      for (; allItems[first].t === -Infinity; ) first++;
      const t1 = allItems[first].t;
      let last = allItems.length - 1;
      for (; allItems[last].t === Infinity; ) last--;
      return { t1, t2: allItems[last].t + 1 };
    }
    return undefined;
  }

  /** `Q` -> `eachTick` — walks tick intervals of `barName` across the outer range */
  function eachTick(barName, visit) {
    const rate = tickRates[barName];
    let tickEnd;
    let tickStart = truncateUtcTime(outerRange.t1, rate.units, rate.by);
    let stop = false;
    do {
      tickEnd = addUtcInterval(tickStart, rate.units, rate.by);
      stop = visit(tickStart, tickEnd, timeToX(tickStart), timeToX(tickEnd), rate.f);
      tickStart = tickEnd;
    } while (!stop && tickStart <= outerRange.t2);
  }

  /** `J` -> the histogram cache */
  const histogramData = {
    count: 0,
    bars: [],
    hasSel: [],
    selvalues: [],
    maxvalue: 0,
    maxselvalue: 0,
  };
  let histogramDirty = true;
  /** `$` -> the smooth-area cache */
  const smoothAreaData = {
    bars: [],
    count: 0,
    hasSel: [],
    maxselvalue: 0,
    maxvalue: 0,
    selvalues: [],
  };
  /** `tt` -> the range the last `change` event reported */
  let lastNotifiedRange;
  let smoothAreaDirty = true;

  /** `nt` -> `getHistogram` */
  function getHistogram() {
    if (histogramDirty) {
      buildHistogram(
        histogramData,
        outerRange,
        tickRates,
        itemIndexAtTime,
        timeToX,
        forEachGroup,
        forEachSelection,
        marks,
      );
      histogramDirty = false;
    }
    return histogramData;
  }

  /** `it` -> `getSmoothArea` */
  function getSmoothArea() {
    if (smoothAreaDirty) {
      buildSmoothArea(
        smoothAreaData,
        settings,
        outerRange,
        tickRates,
        itemIndexAtTime,
        timeToX,
        forEachGroup,
        forEachSelection,
      );
      smoothAreaDirty = false;
    }
    return smoothAreaData;
  }

  /** `lt` -> `getTimeRate` — milliseconds per pixel */
  function getTimeRate() {
    return tickRates.timeRate;
  }

  /** `F` -> `timeToX` (erased; expression quoted from `Q` and `V`) */
  function timeToX(time) {
    return barBounds.x1 + (time - outerRange.t1) / getTimeRate();
  }

  /** `G` -> `xToTime` (erased; expression quoted from `V`) */
  function xToTime(x) {
    return outerRange.t1 + (x - barBounds.x1) * getTimeRate();
  }

  /** `ct` -> `nextPage` — shifts the inner range by its own width, month-aware */
  function nextPage(direction) {
    let t1 = innerRange.t1;
    let t2 = innerRange.t2;
    const sign = direction === 'back' ? -1 : 1;
    const monthUnit = TIME_UNIT.month;
    if (t1 === truncateUtcTime(t1, monthUnit, 1) && t2 === truncateUtcTime(t2, monthUnit, 1)) {
      const startDate = new Date(t1);
      const endDate = new Date(t2);
      const months =
        12 * (endDate.getUTCFullYear() - startDate.getUTCFullYear()) +
        (endDate.getUTCMonth() - startDate.getUTCMonth());
      t1 = addUtcInterval(t1, monthUnit, sign * months);
      t2 = addUtcInterval(t2, monthUnit, sign * months);
    } else {
      const shift = sign * (t2 - t1);
      t1 += shift;
      t2 += shift;
    }
    return { t1, t2 };
  }

  /** `dt` -> `fireStartIfReached` */
  function fireStartIfReached(newT1) {
    const range = dataRange();
    if (range && innerRange.t1 >= range.t1 && newT1 <= range.t1 && !settings.playingExtend) {
      legacyEvents.trigger('start', 'data');
      events.fire('start', { type: 'data' });
    }
  }

  /** `ft` -> `fireEndIfReached` */
  function fireEndIfReached(newT2) {
    const range = dataRange();
    if (range && innerRange.t2 <= range.t2 && newT2 >= range.t2) {
      legacyEvents.trigger('end', 'data');
      events.fire('end', { type: 'data' });
    }
  }

  /** `ht` -> `setInnerRangeSide` */
  function setInnerRangeSide(side, time) {
    if (side === 't1') fireStartIfReached(time);
    else fireEndIfReached(time);
    innerRange[side] = time;
  }

  /**
   * `gt` -> `getSideLimits` — how far one edge of the inner range may be dragged
   *
   * Artifact reads `if (n.options.sliders === "fixed")` while `n` is also the local upper
   * bound; the receiver is the settings object.
   */
  function getSideLimits(side) {
    let min;
    let max;
    if (side === 't1') {
      min = outerRange.t1;
      max = innerRange.t2;
    } else {
      min = innerRange.t1;
      max = outerRange.t2;
    }
    if (settings.options.sliders === 'fixed') {
      const span = max - min;
      const inset = Math.floor(0.1 * span);
      min += inset;
      max -= inset;
    }
    const limits = rangeLimits();
    if (side === 't1') {
      min = Math.max(min, innerRange.t2 - limits.max);
      max = Math.min(max, innerRange.t2 - limits.min);
    } else {
      min = Math.max(min, innerRange.t1 + limits.min);
      max = Math.min(max, innerRange.t1 + limits.max);
    }
    const range = dataRange();
    if (range) {
      if (side === 't1') max = Math.min(max, range.t2);
      else min = Math.max(min, range.t1);
    }
    return { min, max };
  }

  /** `mt` -> `limitInnerRange` — clamps a candidate range to the size limits and the data */
  function limitInnerRange(candidateT1, candidateT2, centreOnCandidate) {
    let t1 = candidateT1;
    let t2 = candidateT2;
    const range = dataRange();
    let shift;
    const centre = centreOnCandidate
      ? (t1 + t2) / 2
      : (innerRange.t1 + innerRange.t2) / 2;
    const limits = rangeLimits();
    const span = t2 - t1;
    if (span > limits.max) {
      t1 = Math.ceil(centre - limits.max / 2);
      t2 = Math.floor(centre + limits.max / 2);
    } else if (span < limits.min) {
      t1 = Math.floor(centre - limits.min / 2);
      t2 = Math.ceil(centre + limits.min / 2);
    }
    if (range) {
      if (t2 < range.t1) {
        shift = range.t1 - t2;
        t1 += shift;
        t2 += shift;
      } else if (t1 > range.t2) {
        shift = t1 - range.t2;
        t1 -= shift;
        t2 -= shift;
      }
    }
    return { t1, t2 };
  }

  /** `bt` -> `parseItemDate` */
  function parseItemDate(value) {
    const timestamp = toUtcTimestamp(value);
    if (!isFiniteNumber(timestamp)) {
      throw new Error(`load: invalid date in dt property. Value was: ${value}`);
    }
    return timestamp;
  }

  /**
   * `vt` -> `parseItems` — flattens `{id, dt, v, d}` records into sorted item events
   *
   * Artifact reads `mt.includes(s)`, `mt.includes(i.dt1)` and `mt.includes(i.dt2)`. `mt` here
   * is `limitInnerRange`. The repaired callee is `parseItemDate` (`bt`): it is otherwise
   * unreachable, it converts exactly this property, and its error message is `load:`-prefixed
   * like the rest of this function.
   */
  function parseItems(data) {
    const items = [];
    const records = toArray(data);
    for (let index = 0; index < records.length; index++) {
      const candidate = records[index];
      if (typeof candidate === 'object' && candidate) {
        const record = candidate;
        if (record.id && record.dt) {
          const id = `${record.id}`;
          const dates = toArray(record.dt);
          const values = record.v === undefined ? undefined : toArray(record.v);
          const extraData = !(
            typeof record.d !== 'object' ||
            record.d === null ||
            record.d instanceof Date ||
            Array.isArray(record.d)
          )
            ? { d: record.d }
            : {};
          for (let dateIndex = 0; dateIndex < dates.length; dateIndex++) {
            const date = dates[dateIndex];
            const value = (values && values[dateIndex]) || 1;
            if (!isFiniteNumber(value)) {
              throw new Error(
                `load: invalid value in v property - must be numeric. Value was: ${value}`,
              );
            }
            if (typeof date !== 'object' || date instanceof Date) {
              const time = parseItemDate(date);
              items.push(mergeInto({ id, t: time, v: value, other: time }, extraData));
            } else {
              const hasStart = date !== null && 'dt1' in date;
              const hasEnd = date !== null && 'dt2' in date;
              if (!date || (!hasStart && !hasEnd)) {
                throw new Error(
                  `load: TimePeriod object must have a dt1 or dt2 property. Id was: ${id}`,
                );
              }
              const period = date;
              const start = hasStart ? parseItemDate(period.dt1) : -Infinity;
              const end = hasEnd ? parseItemDate(period.dt2) : Infinity;
              if (end < start) {
                throw new Error(`load: TimePeriod dt2 time must be after dt1 time. Id was: ${id}`);
              }
              items.push(mergeInto({ id, t: start, v: value, other: end }, extraData));
              if (end !== start) {
                items.push(mergeInto({ id, t: end, v: value, other: start }, extraData));
              }
            }
          }
        }
      }
    }
    return items.sort(compareItems);
  }

  /** `At` -> `appendTotals` — extends the running prefix sums by one item */
  function appendTotals(totals, itemIndex, countStart, countEnd, value) {
    totals.startTotals[itemIndex + 1] = totals.startTotals[itemIndex] + (countStart ? value : 0);
    totals.endTotals[itemIndex + 1] = totals.endTotals[itemIndex] + (countEnd ? value : 0);
  }

  /**
   * `wt` -> `accumulateGroupTotals`
   *
   * PARTIAL. Both `appendTotals` calls were replaced by discarded predicates:
   *   `a.named.get(c) >>> 0 === parseFloat(a.named.get(c));`
   *   `a.other >>> 0 === parseFloat(a.other);`
   * The substitution kept the receivers, and `appendTotals` is otherwise unreachable, so the
   * receiver and callee are evidence-backed. The argument order below follows `appendTotals`'
   * own signature together with the locals the artifact still computes (`isStart`, `isEnd`,
   * `matchesCategory`, `matchedAnyCategory`); nothing else in the artifact pins it down.
   */
  function accumulateGroupTotals(item, itemIndex) {
    const categories = settings.options.groups.categories;
    let matchedAnyCategory = false;
    const isStart = item.t <= item.other;
    const isEnd = item.t >= item.other;
    if (hasGroups()) {
      for (let categoryIndex = 0; categoryIndex < categories.length; categoryIndex++) {
        const category = categories[categoryIndex];
        const groupBy = settings.options.groups.groupBy;
        const matchesCategory = !(!item.d || item.d[groupBy] !== category);
        matchedAnyCategory = matchedAnyCategory || matchesCategory;
        appendTotals(
          groupTotals.named.get(category),
          itemIndex,
          isStart && matchesCategory,
          isEnd && matchesCategory,
          item.v,
        );
      }
    }
    appendTotals(
      groupTotals.other,
      itemIndex,
      isStart && !matchedAnyCategory,
      isEnd && !matchedAnyCategory,
      item.v,
    );
  }

  /** `Mt` -> `accumulateIdCount` */
  function accumulateIdCount(item) {
    const isStart = item.t <= item.other;
    const isEnd = item.t >= item.other;
    let delta = 0;
    if (isStart && item.t < innerRange.t2) delta = 1;
    if (isEnd && item.t < innerRange.t1) delta -= 1;
    if (delta !== 0) idCounts[item.id] = (idCounts[item.id] || 0) + delta;
  }

  /**
   * `It` -> `rebuildAggregates`
   *
   * The per-item statement `"function" == typeof e;` is a discarded predicate standing in for
   * the call to `accumulateGroupTotals`, which is otherwise unreachable and is the only
   * function that fills the `groupTotals` buckets this function has just reset.
   */
  function rebuildAggregates() {
    if (currentSelection) applySelection(currentSelection);
    idCounts = {};
    groupTotals.named = new Map();
    groupTotals.other = createEmptyTotals();
    if (hasGroups()) {
      settings.options.groups.categories.forEach((category) => {
        groupTotals.named.set(category, createEmptyTotals());
      });
    }
    for (let index = 0; index < allItems.length; index++) {
      const item = allItems[index];
      accumulateIdCount(item);
      accumulateGroupTotals(item, index);
    }
    countedRange.t1 = innerRange.t1;
    countedRange.t2 = innerRange.t2;
    const limited = limitInnerRange(countedRange.t1, countedRange.t2, true);
    requestRedraw();
    return limited;
  }

  /** `kt` -> `compareTimes` — ordering that puts open-ended items at the extremes */
  function compareTimes(a, b) {
    if (a === b) return 0;
    if (a === Infinity || b === -Infinity) return 1;
    if (a === -Infinity || b === Infinity) return -1;
    return a - b;
  }

  /**
   * `Ct` -> `compareItems`
   *
   * The first statement was replaced by a discarded `Object.prototype.toString` predicate that
   * still referenced `t.t`, `e.t` and `t.other`. `compareTimes` is otherwise unreachable and
   * the following line tests the result against `0`, so the repair is `compareTimes(a.t, b.t)`.
   */
  function compareItems(a, b) {
    let order = compareTimes(a.t, b.t);
    if (order === 0) order = a.id === b.id ? a.v - b.v : a.id > b.id ? 1 : -1;
    return order;
  }

  /**
   * `St` -> `load`
   *
   * `s = "number" == typeof e && isFinite(e)` and `return Array.isArray(t)` are discarded
   * predicates. The receiver `e` is `data.items`, and `parseItems` / `rebuildAggregates` are
   * otherwise unreachable, so the repairs are `parseItems(items)` and `return rebuildAggregates()`.
   */
  function load(data) {
    const items = (data || {}).items;
    allItems = parseItems(items);
    clearSelectionState();
    marks = [];
    return rebuildAggregates();
  }

  /**
   * `Lt` -> `mergeSortedItems`
   *
   * The comparison was replaced by a deep-equality predicate; its result is tested with
   * `0 === r` and `r < 0`, and `compareItems` is the closure's item comparator, so the repair
   * is `compareItems(a[i], b[j])`.
   */
  function mergeSortedItems(existing, incoming) {
    const merged = [];
    let existingIndex = 0;
    let incomingIndex = 0;
    while (existingIndex < existing.length && incomingIndex < incoming.length) {
      const order = compareItems(existing[existingIndex], incoming[incomingIndex]);
      if (order === 0) {
        merged.push(existing[existingIndex]);
        existingIndex++;
        incomingIndex++;
      } else if (order < 0) {
        merged.push(existing[existingIndex]);
        existingIndex++;
      } else {
        merged.push(incoming[incomingIndex]);
        incomingIndex++;
      }
    }
    for (; existingIndex < existing.length; ) {
      merged.push(existing[existingIndex]);
      existingIndex++;
    }
    for (; incomingIndex < incoming.length; ) {
      merged.push(incoming[incomingIndex]);
      incomingIndex++;
    }
    return merged;
  }

  /**
   * `Bt` -> `merge`
   *
   * Three substitutions: `const e = "number" == typeof t && isFinite(t)` -> `parseItems(data)`;
   * `"arrange".t > s[s.length - 1].t` -> `incoming[0].t > allItems[allItems.length - 1].t`
   * (the string literal replaced the array index, and the mirrored branch on the next line
   * reads `e[e.length - 1].t < s[0].t`); trailing `Array.isArray(t)` -> `rebuildAggregates()`.
   */
  function merge(data) {
    const incoming = parseItems(data);
    if (incoming.length > 0) {
      allItems =
        allItems.length === 0
          ? incoming
          : incoming[0].t > allItems[allItems.length - 1].t
            ? allItems.concat(incoming)
            : incoming[incoming.length - 1].t < allItems[0].t
              ? incoming.concat(allItems)
              : mergeSortedItems(allItems, incoming);
      rebuildAggregates();
    }
  }

  /** `Tt` -> `removeItem` (trailing `Array.isArray(t)` repaired to `rebuildAggregates()`) */
  function removeItem(ids) {
    const idSet = toIdSet(ids);
    allItems = allItems.filter((item) => !idSet.has(item.id));
    rebuildAggregates();
  }

  /**
   * `Rt` -> `offsetRanges`
   *
   * PARTIAL. The mutating statement survives only as the discarded predicate
   * `undefined !== n + (e ? 0 : t);` — which preserves the first argument expression
   * `previousT1 + (keepStart ? 0 : offset)` verbatim. `setInner` is the only function that can
   * make the trailing `n !== c.t1 || o !== c.t2` test meaningful. The second argument
   * (`previousT2 + offset`) is inferred from the name and the symmetry of the first; the
   * artifact does not preserve it.
   */
  function offsetRanges(offset, keepStart) {
    const previousT1 = innerRange.t1;
    const previousT2 = innerRange.t2;
    setInner(previousT1 + (keepStart ? 0 : offset), previousT2 + offset);
    return previousT1 !== innerRange.t1 || previousT2 !== innerRange.t2;
  }

  /** `Yt` -> `mark` */
  function mark(rawMarks) {
    const normalised = rawMarks === null || rawMarks === undefined ? rawMarks : toArray(rawMarks);
    if (normalised) {
      if (normalised.length) setMarks(normalised);
      else marks = [];
      histogramDirty = true;
      requestRedraw();
    }
    return marks;
  }

  /** `Zt` -> `selection` */
  function selection(rawSelection) {
    const normalised =
      rawSelection === null || rawSelection === undefined ? rawSelection : toArray(rawSelection);
    if (normalised) {
      if (normalised.length) applySelection(normalised);
      else clearSelectionState();
    }
    smoothAreaDirty = true;
    histogramDirty = true;
    requestRedraw();
    const selectedIds = [];
    for (let index = 0; index < selectionLookups.length; index++) {
      const lookup = selectionLookups[index];
      selectedIds[index] = lookup ? Object.keys(lookup) : null;
    }
    return selectedIds;
  }

  /** `Ot` -> `expandRange` */
  function expandRange(range, factor) {
    const padding = (range.t2 - range.t1) * factor;
    return { t1: range.t1 - padding, t2: range.t2 + padding };
  }

  /** `Pt` -> `outerRangeFor` — the visible range implied by an inner range */
  function outerRangeFor(range, snapToHistogram) {
    let result;
    if (settings.options.sliders === 'none') {
      result = range;
    } else if (settings.options.sliders === 'free') {
      let dataSpan = dataRange();
      if (dataSpan) {
        const limits = rangeLimits();
        if (dataSpan.t2 - dataSpan.t1 < limits.min) {
          dataSpan.t1 = Math.floor(dataSpan.t1 - limits.min / 2);
          dataSpan.t2 = Math.ceil(dataSpan.t2 + limits.min / 2);
        }
        if (snapToHistogram) dataSpan = fitHistogramBarsExactly(dataSpan);
        result = expandRange(dataSpan, settings.freeSideFactor);
      } else {
        result = outerRange;
      }
    } else {
      result = expandRange(range, settings.fixedSideFactor);
    }
    return result;
  }

  /** `Ft` -> `setInner` */
  function setInner(candidateT1, candidateT2, centreOnCandidate) {
    const limited = limitInnerRange(candidateT1, candidateT2, centreOnCandidate);
    if (dataRange() && innerRange.t1 && innerRange.t2) {
      const limitedForward = limitInnerRange(candidateT1 + 1, candidateT2 + 1);
      const limitedBackward = limitInnerRange(candidateT1 - 1, candidateT2 - 1);
      fireStartIfReached(candidateT1);
      if (
        limited.t1 < innerRange.t1 &&
        limitedBackward.t1 === limited.t1 &&
        !settings.playingExtend
      ) {
        legacyEvents.trigger('start', 'range');
        events.fire('start', { type: 'range' });
      }
      fireEndIfReached(candidateT2);
      if (limited.t2 > innerRange.t2 && limitedForward.t2 === limited.t2 && !settings.playingExtend) {
        legacyEvents.trigger('end', 'range');
        events.fire('end', { type: 'range' });
      }
    }
    const outer = outerRangeFor(limited, true);
    setRanges(limited.t1, limited.t2, outer.t1, outer.t2);
  }

  /**
   * `zt` -> `notifyRangeChange`
   *
   * Unreferenced in the artifact — its call sites were erased along with the leading statement
   * of its own body, which survives only as the discarded predicate `undefined !== c.t1;`.
   * Kept for fidelity; not exposed on the facade, matching the artifact.
   */
  function notifyRangeChange() {
    triggerTimeBarChanged('range');
  }

  /** `Vt` -> `setOuter` */
  function setOuter(outerT1, outerT2) {
    setRanges(innerRange.t1, innerRange.t2, outerT1, outerT2);
  }

  /**
   * `Wt` -> `refreshControlBarColour`
   *
   * Unreferenced in the artifact; the only plausible caller, `updateOptions`, has had its body
   * gutted, so it is left to the `applyOptionUpdates` seam to call this if that is where it
   * belonged. Kept for fidelity.
   */
  function refreshControlBarColour() {
    settings.controlbar.colour =
      settings.options.controlBarTheme === 'dark' ? '#2d383f' : '#ddd';
  }

  /**
   * `Nt` -> `updateOptions`
   *
   * PARTIAL. Three of the four statements are discarded predicates and are quoted here rather
   * than guessed:
   *   `null === t;`
   *   `!("number" != typeof t || !ht(t)) || (null === t || undefined === t);`
   *   `Array.isArray(t);`
   * Only `K()` (`recomputeBarBounds`) survives. Everything else is delegated to the injected
   * `applyOptionUpdates` seam, which throws when unsupplied. `refreshControlBarColour` and
   * `rebuildAggregates` are both passed to the seam because they are the closure's only
   * otherwise-unreachable option-dependent recomputations.
   */
  function updateOptions(options, extra) {
    recomputeBarBounds();
    return applyOptionUpdates(options, extra, {
      refreshControlBarColour,
      rebuildAggregates,
      recomputeBarBounds,
    });
  }

  /** `Ut` -> `setSize` */
  function setSize(width, height) {
    viewportWidth = width;
    viewportHeight = height;
    recomputeBarBounds();
  }

  /** `jt` -> `snapRangeToHistogram` — grows a range out to whole histogram buckets */
  function snapRangeToHistogram(range) {
    const bucket = chooseTickRates(outerRangeFor(range, false)).histogram;
    const t1 = truncateUtcTime(range.t1, bucket.units, bucket.by);
    let t2 = truncateUtcTime(range.t2, bucket.units, bucket.by);
    if (t2 !== range.t2) t2 = addUtcInterval(t2, bucket.units, bucket.by);
    return { t1, t2 };
  }

  /**
   * `Kt` -> `fitHistogramBarsExactly` — iterates `snapRangeToHistogram` to a fixed point
   *
   * The artifact reads `const t = n.lastIndexOf("✄");` where the loop then compares `t.t1`
   * and `t.t2` against `n.t1`/`n.t2`. The substituted expression must return a range;
   * `snapRangeToHistogram` is the only such function and is otherwise unreachable.
   */
  function fitHistogramBarsExactly(range) {
    let changed;
    let current = range;
    do {
      const snapped = snapRangeToHistogram(current);
      changed = snapped.t1 !== current.t1 || snapped.t2 !== current.t2;
      current = snapped;
    } while (changed);
    return current;
  }

  /** `Ht` -> `triggerTimeBarChanged` — throttled `change` notification */
  const triggerTimeBarChanged = throttle((changeType) => {
    const range = innerRange;
    if (!lastNotifiedRange || lastNotifiedRange.t1 !== range.t1 || lastNotifiedRange.t2 !== range.t2) {
      legacyEvents.trigger('change');
      events.fire('change', { type: changeType });
      lastNotifiedRange = { t1: range.t1, t2: range.t2 };
    }
  }, 250);

  /** `Qt` -> `getIdcounts` */
  function getIdcounts() {
    if (countedRange.t1 !== innerRange.t1 || countedRange.t2 !== innerRange.t2) updateIdCounts();
    return idCounts;
  }

  /** `Jt` -> `getRangeForIds` */
  function getRangeForIds(ids) {
    const requested = toArray(ids);
    let index;
    let item;
    let t1 = Infinity;
    let t2 = -Infinity;
    const wanted = {};
    for (index = 0; index < requested.length; index++) wanted[requested[index]] = true;
    for (index = 0; index < allItems.length; index++) {
      item = allItems[index];
      if (wanted[item.id]) {
        if (item.t < t1) t1 = item.t;
        if (item.t > t2) t2 = item.t;
      }
    }
    if (t1 !== Infinity) return { t1, t2 };
    return undefined;
  }

  /** `_t` -> `getIds` */
  function getIds(dt1, dt2) {
    if (dt1 === null || dt1 === undefined || dt2 === null || dt2 === undefined) {
      throw new Error('getIds error: both dt1 and dt2 dates must be passed.');
    }
    return idsBetween(toUtcTimestamp(dt1), toUtcTimestamp(dt2));
  }

  /** `qt` -> `forEachGroup` */
  function forEachGroup(visit) {
    if (hasGroups()) groupTotals.named.forEach(visit);
    visit(groupTotals.other);
  }

  /** `$t` -> `forEachSelection` */
  function forEachSelection(visit) {
    for (let index = 0; index < settings.selection.maxNumber; index++) {
      visit(selectionTotals[index], index);
    }
  }

  /** `rt` -> `getBounds` (erased) */
  function getBounds() {
    return barBounds;
  }

  /** `st` -> `getInnerRange` (erased) */
  function getInnerRange() {
    return innerRange;
  }

  /** `at` -> `getOuterRange` (erased) */
  function getOuterRange() {
    return outerRange;
  }

  /** `ut` -> `privateGetItems` (erased) */
  function privateGetItems() {
    return allItems;
  }

  /** `pt` -> `hasItems` (erased) */
  function hasItems() {
    return allItems.length > 0;
  }

  return {
    dataRange,
    eachTick,
    findRange,
    fitHistogramBarsExactly,
    fontSizeFactor,
    forEachSelection,
    forEachGroup,
    getBounds,
    getClickedBar,
    getHistogram,
    getIdcounts,
    getIds,
    getInnerRange,
    getOuterRange,
    getRangeForIds,
    getSideLimits,
    getSmoothArea,
    getTimeRate,
    hasItems,
    inMainBarOrHistogram,
    limitInnerRange,
    load,
    mark,
    merge,
    nextPage,
    offsetRanges,
    privateGetItems,
    removeItem,
    selection,
    setInner,
    setInnerRangeSide,
    setOuter,
    setSize,
    triggerTimeBarChanged,
    ttox: timeToX,
    updateOptions,
    xtot: xToTime,
    // `zt` -> `notifyRangeChange` and `Wt` -> `refreshControlBarColour` are intentionally absent,
    // matching the artifact's facade.
  };
}
