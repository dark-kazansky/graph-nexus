/**
 * The time bar's option store, scale rate table, layer set, and histogram hit-point maths.
 *
 * `createTimebarOptions` is the whole configuration surface of the time bar. It is a plain
 * factory rather than a class: it builds one object that carries the live `options` bag, the
 * validated `setOptions`/`getOptions` pair, a pile of fixed layout constants the renderer
 * reads directly (bar heights, grip geometry, control bar metrics), and the `rates` table
 * that maps a zoom level to major/minor tick units and their label formats.
 *
 * Two things about the option store are worth knowing before editing it:
 *
 *  - **Validation is per-key and silent.** `setOptions` walks the incoming object, ignores
 *    keys the defaults do not already declare, and drops values that fail validation without
 *    reporting anything. That is the artifact's behaviour and it is reproduced exactly.
 *  - **Nested objects merge, they do not replace.** Any default that is a non-Date, non-array
 *    object is filled in from the current value via `applyDefaults`, so `{histogram: {colour}}`
 *    keeps the other histogram colours.
 *
 * `rates` is ordered by ascending `max` (milliseconds-per-pixel-ish scale ceiling) and the
 * renderer picks the first entry whose `max` exceeds the current scale. Each `f` is either a
 * pattern string handed to `formatUtcDate` or a function taking a timestamp.
 *
 * PARTIAL PORT. Five tick label formatters referenced by `rates` are erased from the artifact:
 * `l`, `u`, `c`, `r` and `s` are called at 24516 (`f: l`, `f: u`, `f: c`, `f: r`, `f: s`) but
 * never declared anywhere in the bundle. They are exposed as injected seams that throw when
 * unsupplied — see `createTimebarOptions`'s parameter docs. Nothing about their bodies is
 * inferable, only their slots in the table.
 *
 * Artifact provenance:
 *   `BE` -> `createTimebarOptions`  (24388)
 *   `RE` -> `histogramBarHitPoint`  (24472)
 *   `YE` -> `histogramLineHitPoint`  (24492)
 *   `ZE` -> `createSmoothAreaEmitter`  (24498)
 *   `DE` -> `TIMEBAR_LAYER_DEFINITIONS`  (24516)
 *   `OE` -> `TimebarLayer`  (24516)
 *   `PE` -> `createTimebarLayers`  (24517)
 *   `zE` -> `TIMEBAR_LINE_ID_PATTERN`  (24534)
 *   `VE` -> `normaliseTimebarLineId`  (24535)
 *
 * `DE` and `OE` share one `const` statement at artifact line 24516, which is why they carry
 * the same line number.
 */

import { applyDefaults, cloneDeep, forEachValue, isFiniteNumber } from '../chart/coreUtils.js';
import { NAMED_COLORS, parseColorChannels, toRgbaChannelsCached } from '../core/color.js';
import { FALLBACK_FONT_FAMILY, primaryFontFamily } from '../chart/textMeasurement.js';
import { AreaType } from '../core/constants.js';
import { createPrimitiveLayers } from '../render/primitiveLayers.js';
import {
  CATEGORY_PALETTE,
  DEFAULT_DATE_LOCALE,
  DEFAULT_SLIDER_COLOUR,
  TIME_UNIT,
  addUtcInterval,
  darkenPalette,
  formatUtcDate,
} from '../core/dateFormat.js';

/** Option keys validated as colour strings rather than by their own rule. */
const COLOUR_OPTION_KEYS = ['backColour', 'fontColour', 'sliderColour', 'sliderLineColour'];

/** Units accepted by the `maxRange` and `minScale` options. */
const RANGE_UNIT_NAMES = ['sec', 'min', 'hour', 'day', 'week', 'month', 'year'];

/** Defaults for the two font options, which are validated by their own path. */
const FONT_DEFAULTS = { fontFamily: FALLBACK_FONT_FAMILY, fontSize: 12 };

/**
 * Stand-in for one of the five erased tick formatters. Throws rather than guessing, so a
 * caller that reaches an unsupplied scale row fails loudly instead of rendering wrong labels.
 */
function missingTickFormatter(slotName) {
  return () => {
    throw new Error(
      `timebar tick formatter "${slotName}" is not available: it is erased from the source `
        + 'artifact and must be supplied to createTimebarOptions',
    );
  };
}

/**
 * @param {object} [tickFormatters] the five erased `rates` label formatters. Each takes a
 *   UTC timestamp and returns a label. Named for the slot they fill, not for output that
 *   cannot be recovered:
 *   - `majorTickFormatter` (`l`): major label for every sec/min/hour/day row
 *   - `minorSecondsTickFormatter` (`u`): minor label wherever the minor unit is seconds
 *   - `minorTimeTickFormatter` (`c`): minor label wherever the minor unit is minutes or hours
 *   - `decadeTickFormatter` (`r`): major label on the year-by-10 rows
 *   - `halfCenturyTickFormatter` (`s`): major label on the year-by-50 rows
 * @returns {object} the time bar's option store and layout constants
 */
export function createTimebarOptions(tickFormatters = {}) {
  const units = TIME_UNIT;
  const {
    majorTickFormatter = missingTickFormatter('majorTickFormatter'),
    minorSecondsTickFormatter = missingTickFormatter('minorSecondsTickFormatter'),
    minorTimeTickFormatter = missingTickFormatter('minorTimeTickFormatter'),
    decadeTickFormatter = missingTickFormatter('decadeTickFormatter'),
    halfCenturyTickFormatter = missingTickFormatter('halfCenturyTickFormatter'),
  } = tickFormatters;

  /**
   * `"1980 - 1989"`: the span start, then the year `yearCount - 1` years later. Declared in
   * the artifact as `i` and, in the surviving text, never referenced — the year-span rows use
   * the erased `r`/`s` instead, which is what this most likely backed.
   */
  function formatYearSpan(timestamp, yearCount) {
    const spanEnd = new Date(addUtcInterval(timestamp, units.year, yearCount - 1));
    return (
      formatUtcDate(timestamp, 'yyyy - ', timebar.options.locale)
      + formatUtcDate(spanEnd, 'yyyy', timebar.options.locale)
    );
  }

  /** `"1900s"` — the century rows. */
  function formatCenturyLabel(timestamp) {
    return `${formatUtcDate(timestamp, 'yyyy', timebar.options.locale)}s`;
  }

  /** `"Jan 1 - Jan 7, 2020"` and its locale/month/year-crossing variants: the week rows. */
  function formatWeekSpan(timestamp) {
    const weekStart = new Date(timestamp);
    const weekEnd = new Date(addUtcInterval(timestamp, units.day, 6));
    let startPattern;
    let endPattern;
    const isDayFirst = timebar.options.locale.order === 'dmy';
    if (weekStart.getUTCFullYear() === weekEnd.getUTCFullYear()) {
      if (weekStart.getUTCMonth() === weekEnd.getUTCMonth()) {
        startPattern = isDayFirst ? 'd - ' : 'MMM d - ';
        endPattern = isDayFirst ? 'd MMM yyyy' : 'd, yyyy';
      } else {
        startPattern = isDayFirst ? 'd MMM - ' : 'MMM d - ';
        endPattern = isDayFirst ? 'd MMM yyyy' : 'MMM d, yyyy';
      }
    } else {
      startPattern = isDayFirst ? 'd MMM yyyy - ' : 'MMM d, yyyy - ';
      endPattern = isDayFirst ? 'd MMM yyyy' : 'MMM d, yyyy';
    }
    return (
      formatUtcDate(weekStart, startPattern, timebar.options.locale)
      + formatUtcDate(weekEnd, endPattern, timebar.options.locale)
    );
  }

  /** `"1 - 7"`: the week minor labels under a month major. */
  function formatWeekDayRange(timestamp) {
    const weekEnd = addUtcInterval(timestamp, units.day, 6);
    return (
      formatUtcDate(timestamp, 'd - ', timebar.options.locale)
      + formatUtcDate(weekEnd, 'd', timebar.options.locale)
    );
  }

  /**
   * Per-key validation. Returns false to make `setOptions` discard the value silently.
   *
   * The artifact's colour tests are written `!!!An(x).length`, a triple negation of the parsed
   * channel count; that is `parseColorChannels(x).length === 0`, i.e. "unparseable colour".
   */
  function isValidOptionValue(key, value) {
    if (key === 'histogram') {
      if (typeof value !== 'object' || !value) return false;
      const histogram = value;
      if (
        histogram.colour
        && (typeof histogram.colour !== 'string' || parseColorChannels(histogram.colour).length === 0)
      ) return false;
      if (
        histogram.highlightColour
        && (typeof histogram.highlightColour !== 'string'
          || parseColorChannels(histogram.highlightColour).length === 0)
      ) return false;
    }
    if (key === 'maxRange' && typeof value === 'string') return value === 'auto';
    if (key === 'maxRange' || key === 'minScale') {
      const range = value;
      return (
        !!range.value
        && typeof range.value === 'number'
        && !!range.units
        && RANGE_UNIT_NAMES.indexOf(range.units) !== -1
      );
    }
    if (COLOUR_OPTION_KEYS.indexOf(key) > -1) {
      return typeof value === 'string' && parseColorChannels(value).length > 0;
    }
    return key !== 'controlBarTheme' || value === 'light' || value === 'dark';
  }

  /**
   * The `groups` option, which is validated field by field and writes through to the two
   * computed palettes. `colours: null` restores the built-in palette; a supplied palette
   * becomes the computed one verbatim. Highlight colours always fall back to a darkened copy
   * of whatever the computed palette currently is.
   */
  function setGroupsOption(value) {
    if (typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value)) {
      const groups = value;
      if (typeof groups.groupBy === 'string' || groups.groupBy === null) {
        timebar.options.groups.groupBy = groups.groupBy;
      }
      if (groups.categories === null) {
        timebar.options.groups.categories = null;
      } else if (Array.isArray(groups.categories)) {
        const allValid = !groups.categories.some(
          category => !(typeof category === 'string' || typeof category === 'number'),
        );
        if (allValid) timebar.options.groups.categories = groups.categories;
      }
      if (Array.isArray(groups.colours) && groups.colours.length) {
        const allValid = !groups.colours.some(
          colour => !(typeof colour === 'string' && parseColorChannels(colour).length > 0),
        );
        if (allValid) {
          timebar.options.groups.colours = groups.colours;
          timebar.computedGroupColours = groups.colours;
        }
      } else if (groups.colours === null) {
        timebar.options.groups.colours = null;
        timebar.computedGroupColours = CATEGORY_PALETTE;
      }
      if (Array.isArray(groups.hiColours) && groups.hiColours.length) {
        const allValid = !groups.hiColours.some(
          colour => !(typeof colour === 'string' && parseColorChannels(colour).length > 0),
        );
        if (allValid) timebar.options.groups.hiColours = groups.hiColours;
      } else if (groups.hiColours === null) {
        timebar.options.groups.hiColours = null;
      }
      timebar.computedGroupHiColours =
        timebar.options.groups.hiColours || darkenPalette(timebar.computedGroupColours);
    }
  }

  /** The two font options, which fall back to the defaults instead of being rejected. */
  function setFontOption(key, value) {
    if (key === 'fontFamily') {
      timebar.options.fontFamily =
        (typeof value === 'string' && primaryFontFamily(value)) || FONT_DEFAULTS.fontFamily;
    }
    if (key === 'fontSize') {
      const fontSize = +value;
      if (isFiniteNumber(fontSize) && fontSize > 0) timebar.options.fontSize = fontSize;
    }
  }

  const timebar = {
    /** A pattern string or a caller-supplied formatting function. */
    displayTime: (timestamp, patternOrFormatter) =>
      typeof patternOrFormatter === 'function'
        ? patternOrFormatter(timestamp)
        : formatUtcDate(timestamp, patternOrFormatter, timebar.options.locale),
    /** Widest and narrowest visible span, in ms: ~100 years down to 3 seconds. */
    baseRangeLimits: { max: 315576e7, min: 3e3 },
    options: {
      _area: { stdDev: 7 },
      area: { colour: DEFAULT_SLIDER_COLOUR },
      scale: { highlightColour: '#F2F2F2', showMajor: true, showMinor: true },
      backColour: '#FFFFFF',
      controlBarTheme: 'light',
      fontColour: NAMED_COLORS.grey,
      fontFamily: FONT_DEFAULTS.fontFamily,
      fontSize: FONT_DEFAULTS.fontSize,
      groups: { groupBy: null, categories: null, colours: null, hiColours: null },
      showControlBar: true,
      showPlay: true,
      showExtend: false,
      showFit: true,
      sliderColour: 'rgba(255, 255, 255, 0.6)',
      sliderLineColour: '#bbb',
      sliders: 'fixed',
      maxRange: 'auto',
      minRange: 3e3,
      minScale: { units: 'sec', value: 1 },
      _showShadowCanvas: false,
      histogram: {
        colour: '#d0d0d0',
        highlightColour: '#a9a9a9',
        markColour: '#ea7378',
        markHiColour: '#e03038',
      },
      heightChange: { animate: true, time: 200 },
      locale: applyDefaults(DEFAULT_DATE_LOCALE, { order: 'mdy', h12: true }),
      playSpeed: 60,
      type: 'histogram',
    },
    getOptions: () => cloneDeep(timebar.options, cloneDeep.filterUnderscores),
    setOptions(incoming) {
      if (
        typeof incoming !== 'object'
        || incoming === null
        || incoming instanceof Date
        || Array.isArray(incoming)
      ) return;
      forEachValue(incoming, (value, key) => {
        if (!Object.prototype.hasOwnProperty.call(timebar.options, key)) return;
        if (key in FONT_DEFAULTS) {
          setFontOption(key, value);
        } else if (key === 'groups') {
          setGroupsOption(value);
        } else {
          let merged = value;
          const current = timebar.options[key];
          const isMergeableObject =
            typeof current === 'object'
            && current !== null
            && !(current instanceof Date)
            && !Array.isArray(current);
          if (isMergeableObject) merged = applyDefaults(value, current);
          if (isValidOptionValue(key, merged)) timebar.options[key] = merged;
        }
      });
    },
    /* -------------------------------------------------- interaction timings, ms */
    hoverTime: 50,
    defaultAnimationTime: 200,
    sliderReleaseTime: 200,
    doubleClickZoomTime: 500,
    doubleClickZoomTimeFree: 250,
    playingExtend: false,
    defaultPlaySpeed: 60,
    /* -------------------------------------------------- fixed layout constants */
    bars: {
      defaultFontSize: FONT_DEFAULTS.fontSize,
      major: { height: 19, textbase: 3, tickHeight: 10 },
      minor: { height: 17, textbase: 0, tickHeight: 8 },
    },
    grip: { lines: 2, space: 4, length: 14, margin: 2 },
    controlbar: { height: 30, space: 4, colour: '#ddd' },
    /** Fraction of the view a slider keeps when dragged, per `sliders` mode. */
    fixedSideFactor: 0.5,
    freeSideFactor: 0.2,
    histogram: { dy: 2, topdy: 16, bardx: 1, minwidth: 11 },
    computedGroupColours: CATEGORY_PALETTE,
    computedGroupHiColours: darkenPalette(CATEGORY_PALETTE),
    selection: { maxNumber: 3, reducingFactor: 0.75, dotsize: 3.5 },
    /**
     * Scale rate table, ascending by `max`. `by` is the tick step in `units`; `f` is either a
     * `formatUtcDate` pattern or a formatter function.
     */
    rates: [
      { max: 6, major: { units: units.sec, by: 2, f: majorTickFormatter }, minor: { units: units.sec, by: 1, f: minorSecondsTickFormatter } },
      { max: 15, major: { units: units.sec, by: 5, f: majorTickFormatter }, minor: { units: units.sec, by: 1, f: minorSecondsTickFormatter } },
      { max: 24, major: { units: units.sec, by: 10, f: majorTickFormatter }, minor: { units: units.sec, by: 2, f: minorSecondsTickFormatter } },
      { max: 60, major: { units: units.sec, by: 15, f: majorTickFormatter }, minor: { units: units.sec, by: 5, f: minorSecondsTickFormatter } },
      { max: 120, major: { units: units.sec, by: 30, f: majorTickFormatter }, minor: { units: units.sec, by: 10, f: minorSecondsTickFormatter } },
      { max: 360, major: { units: units.min, by: 1, f: majorTickFormatter }, minor: { units: units.sec, by: 30, f: minorSecondsTickFormatter } },
      { max: 1e3, major: { units: units.min, by: 5, f: majorTickFormatter }, minor: { units: units.min, by: 1, f: minorTimeTickFormatter } },
      { max: 5e3, major: { units: units.min, by: 15, f: majorTickFormatter }, minor: { units: units.min, by: 5, f: minorTimeTickFormatter } },
      { max: 15e3, major: { units: units.hour, by: 1, f: majorTickFormatter }, minor: { units: units.min, by: 15, f: minorTimeTickFormatter } },
      { max: 6e4, major: { units: units.hour, by: 6, f: majorTickFormatter }, minor: { units: units.hour, by: 1, f: minorTimeTickFormatter } },
      { max: 12e4, major: { units: units.day, by: 1, f: majorTickFormatter }, minor: { units: units.hour, by: 2, f: minorTimeTickFormatter } },
      { max: 18e4, major: { units: units.day, by: 1, f: majorTickFormatter }, minor: { units: units.hour, by: 3, f: minorTimeTickFormatter } },
      { max: 36e4, major: { units: units.day, by: 1, f: majorTickFormatter }, minor: { units: units.hour, by: 6, f: minorTimeTickFormatter } },
      { max: 72e4, major: { units: units.day, by: 1, f: majorTickFormatter }, minor: { units: units.hour, by: 12, f: 'ttt' } },
      { max: 5e6, major: { units: units.week, by: 1, f: formatWeekSpan }, minor: { units: units.day, by: 1, f: 'd' } },
      { max: 15e6, major: { units: units.month, by: 1, f: 'MMMM yyyy' }, minor: { units: units.week, by: 1, f: formatWeekDayRange } },
      { max: 3e7, major: { units: units.month, by: 3, f: 'Q  yyyy' }, minor: { units: units.month, by: 1, f: 'MMMM' } },
      { max: 75e6, major: { units: units.month, by: 3, f: 'Q  yyyy' }, minor: { units: units.month, by: 1, f: 'MMM' } },
      { max: 1e8, major: { units: units.month, by: 3, f: 'Q  yyyy' }, minor: { units: units.month, by: 1, f: 'MMMMM' } },
      { max: 2e8, major: { units: units.month, by: 6, f: 'QQ  yyyy' }, minor: { units: units.month, by: 1, f: 'MMMMM' } },
      { max: 36e7, major: { units: units.year, by: 1, f: 'yyyy' }, minor: { units: units.month, by: 3, f: 'Q' } },
      { max: 6e8, major: { units: units.year, by: 1, f: 'yyyy' }, minor: { units: units.month, by: 6, f: 'QQ' } },
      { max: 15e8, major: { units: units.year, by: 10, f: decadeTickFormatter }, minor: { units: units.year, by: 1, f: "'yy" } },
      { max: 25e8, major: { units: units.year, by: 10, f: decadeTickFormatter }, minor: { units: units.year, by: 2, f: "'yy" } },
      { max: 35e8, major: { units: units.year, by: 10, f: decadeTickFormatter }, minor: { units: units.year, by: 5, f: "'yy" } },
      { max: 115e8, major: { units: units.year, by: 50, f: halfCenturyTickFormatter }, minor: { units: units.year, by: 10, f: "'yy" } },
      { max: 2e10, major: { units: units.year, by: 50, f: halfCenturyTickFormatter }, minor: { units: units.year, by: 25, f: "'yy" } },
      { max: 35e9, major: { units: units.year, by: 100, f: formatCenturyLabel }, minor: { units: units.year, by: 25, f: "'yy" } },
      { max: 8e10, major: { units: units.year, by: 100, f: formatCenturyLabel }, minor: { units: units.year, by: 50, f: "'yy" } },
      { max: 16e10, major: { units: units.year, by: 200, f: 'yyyy' }, minor: { units: units.year, by: 100, f: '' } },
      { max: 4e11, major: { units: units.year, by: 500, f: 'yyyy' }, minor: { units: units.year, by: 100, f: '' } },
      { max: Infinity, major: { units: units.year, by: 500, f: '' }, minor: { units: units.year, by: 100, f: '' } },
    ],
    /** Exposed for callers that need the year-span label the erased rows likely used. */
    formatYearSpan,
  };

  return timebar;
}

/** Line id marking the aggregate (non-per-selection) histogram bars. */
export const TIMEBAR_BAR_LINE_ID = '_tbBar';

/**
 * Where a histogram hit at pixel `x` lands: the centre-top of the bar under the cursor.
 *
 * Serves both the aggregate bars and the per-selection overlay bars, chosen by `lineId`. For
 * aggregate bars that are not marks, it also resolves which group band `yOffset` falls in by
 * walking the stacked group values from the baseline upward until the accumulated height
 * passes the offset. Selection bars sit 5px higher than the value would put them.
 *
 * @param {object} histogramData bars, count, per-selection values and their maxima
 * @param {object} layout object carrying `histogram` metrics (`ybase`, `maxbarh`, `maxselh`)
 * @param {string} lineId `_tbBar` for the aggregate bars, a selection line id otherwise
 * @param {number} selectionIndex index into `histogramData.selvalues` for selection lines
 * @param {number} x pixel position being probed
 * @param {number} yOffset distance above the baseline, used for group band resolution
 */
export function histogramBarHitPoint(histogramData, layout, lineId, selectionIndex, x, yOffset) {
  const isAggregateBar = lineId === TIMEBAR_BAR_LINE_ID;
  let barIndex = 0;
  while (histogramData.bars[barIndex + 1].x < x && barIndex < histogramData.count) barIndex++;
  const value = isAggregateBar
    ? histogramData.bars[barIndex].value
    : histogramData.selvalues[selectionIndex][barIndex];
  const maxValue = isAggregateBar ? histogramData.maxvalue : histogramData.maxselvalue;
  const centreX = (histogramData.bars[barIndex].x + histogramData.bars[barIndex + 1].x) / 2;
  const histogramLayout = layout.histogram;
  const baseline = histogramLayout.ybase;
  const maxBarHeight = isAggregateBar ? histogramLayout.maxbarh : histogramLayout.maxselh;
  const barHeight = Math.floor((maxBarHeight * value) / maxValue);

  let groupIndex;
  let groupValues;
  if (isAggregateBar && !histogramData.bars[barIndex].mark) {
    groupValues = histogramData.bars[barIndex].groupValues;
    const targetHeight = baseline - yOffset;
    let accumulatedHeight = 0;
    groupIndex = -1;
    do {
      groupIndex++;
      accumulatedHeight += (groupValues[groupIndex] / value) * barHeight;
    } while (accumulatedHeight < targetHeight);
  }

  let y = baseline - barHeight;
  if (!isAggregateBar) y -= 5;
  return { x: centreX, y, v: value, groupIndex, groupValues };
}

/**
 * The line-chart counterpart: the point on the aggregate line at pixel `x`.
 *
 * Always reports group 0 with a single group value, since the line rendering has no stacking.
 * The artifact's third and fifth parameters (`n`, `i`) are unread; they are kept so the call
 * shape matches `histogramBarHitPoint`.
 *
 * @param {object} histogramData bars, count and `maxvalue`
 * @param {object} layout object carrying `histogram` metrics (`ybase`, `maxbarh`)
 * @param {*} _lineId unused in the artifact
 * @param {number} x pixel position being probed
 * @param {*} _yOffset unused in the artifact
 */
export function histogramLineHitPoint(histogramData, layout, _lineId, x, _yOffset) {
  let barIndex = 0;
  while (histogramData.bars[barIndex + 1].x < x && barIndex < histogramData.count) barIndex++;
  const value = histogramData.bars[barIndex].value;
  const histogramLayout = layout.histogram;
  return {
    x,
    y: histogramLayout.ybase - Math.floor((histogramLayout.maxbarh * value) / histogramData.maxvalue),
    v: value,
    groupIndex: 0,
    groupValues: [value],
  };
}

/**
 * Builds the extra primitive builder the time bar registers with the layer set: an emitter for
 * the smooth-area primitive that draws the histogram's area/line fill.
 *
 * The colour assignments are guarded so the cached WebGL channel arrays are only recomputed
 * when the colour actually changes — the primitive is recycled across frames, so on a steady
 * chart both branches are skipped entirely.
 *
 * @param {(primitive: object) => void} emit the layer set's primitive emitter
 * @param {(itemId: string, type: string) => object} allocate the layer set's allocator
 * @returns {Function} `emitSmoothArea(segments, lineColour, fillColour, lineWidth, closed, itemId)`
 */
export function createSmoothAreaEmitter(emit, allocate) {
  function emitSmoothArea(segments, lineColour, fillColour, lineWidth, closed, itemId) {
    const primitive = allocate(itemId, AreaType.smoothArea);
    primitive.lineWidth = lineWidth;
    if (lineColour !== primitive.lineColour) {
      primitive.lineColour = lineColour;
      primitive.webglLineColour = toRgbaChannelsCached(lineColour);
    }
    if (fillColour !== primitive.fillColour) {
      primitive.fillColour = fillColour;
      primitive.webglFillColour = toRgbaChannelsCached(fillColour);
    }
    primitive.custom = { closed, segments };
    emit(primitive);
  }
  return emitSmoothArea;
}

/**
 * Layer flags for the time bar. Only `TIMEBAR` is declared: it is the content layer and is
 * redrawn unconditionally, since the whole bar repaints when the range moves. `OVERLAYS` takes
 * the defaults.
 */
export const TIMEBAR_LAYER_DEFINITIONS = {
  TIMEBAR: { alwaysUpdate: true, isContentLayer: true },
};

/** Layer names, in creation (and therefore render) order. */
export const TimebarLayer = Object.freeze({
  TIMEBAR: 'TIMEBAR',
  OVERLAYS: 'OVERLAYS',
});

/**
 * The time bar's primitive layer set: the standard builder plus the smooth-area emitter, with
 * its two layers created up front.
 *
 * `removeAllItems` is the layer rebuild, not a targeted clear — tearing the layers down and
 * recreating them is how the artifact empties the bar, and `setShadowColourMap` does the same
 * afterwards because installed shadow colours invalidate every recycled primitive.
 */
export function createTimebarLayers() {
  let smoothArea;

  function registerExtraBuilders(emit, allocate) {
    smoothArea = createSmoothAreaEmitter(emit, allocate);
  }

  const layers = createPrimitiveLayers(TIMEBAR_LAYER_DEFINITIONS, undefined, registerExtraBuilders);

  function rebuildLayers() {
    layers.setup();
    layers.createLayer(TimebarLayer.TIMEBAR, null);
    layers.createLayer(TimebarLayer.OVERLAYS, null);
  }

  rebuildLayers();

  return {
    ...layers,
    hasPath: layers.hasLayerPathAt,
    removeAllItems: rebuildLayers,
    setShadowColourMap(colourMap) {
      layers.setShadowColourMap(colourMap);
      rebuildLayers();
    },
    /**
     * Captured after construction: `registerExtraBuilders` runs inside
     * `createPrimitiveLayers`, so this is already assigned by the time a caller reads it.
     */
    smoothArea,
  };
}

/** Matches the per-selection line ids `_tbLineA`, `_tbLine0`, and so on. */
export const TIMEBAR_LINE_ID_PATTERN = /^_tbLine(.)/;

/**
 * Collapses any per-selection line id down to the shared `_tbLine` key, leaving every other
 * id untouched. Used where all the selection lines share one style or handler entry.
 */
export function normaliseTimebarLineId(id) {
  return id && TIMEBAR_LINE_ID_PATTERN.test(id) ? '_tbLine' : id;
}
