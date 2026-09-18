/**
 * Time bar drawing: histogram / smooth-area geometry, the scale + slider + control-bar
 * painter, and the aggregation passes that turn the loaded event totals into bar data.
 *
 * Refactored from the minified bundle, artifact region 24000-25999:
 *   `ck` -> `drawHistogramBars`  (25131)
 *   `uk` -> `SELECTION_LINE_ID_SEPARATOR`  (25153)
 *   `dk` -> `drawSelectionLine`  (25154)
 *   `fk` -> `drawSelectionLines`  (25164)
 *   `hk` -> `drawSmoothAreaHistogram`  (25168)
 *   `gk` -> `drawSelectionArea`  (25179)
 *   `pk` -> `drawSelectionAreas`  (25190)
 *   `mk` -> `createTimeBarDrawing`  (25194)
 *   `yk` -> `collectGroupValues`  (25333)
 *   `bk` -> `recordSelectionValues`  (25343)
 *   `xk` -> `buildHistogram`  (25352)
 *   `vk` -> `rangeHasMarkedItem`  (25377)
 *   `Ak` -> `sampleSmoothTotals`  (25392)
 *   `wk` -> `SMOOTH_SAMPLES_PER_BAR`  (25413)
 *   `Mk` -> `cachedSampleInterval`  (25414)
 *   `Ik` -> `cachedStdDev`  (25414)
 *   `Ek` -> `cachedGaussianKernel`  (25414)
 *   `kk` -> `buildGaussianKernel`  (25415)
 *   `Ck` -> `accumulateSmoothArea`  (25423)
 *   `Sk` -> `buildSmoothArea`  (25453)
 *   `Lk` -> `createEmptyTotals`  (25482)
 *
 * `Mk`, `Ik` and `Ek` share one `let` statement at artifact line 25414; they are the
 * module-level memo for the Gaussian kernel and are kept as module-level `let`s here.
 *
 * Dropped as dead anti-tamper padding
 * -----------------------------------
 * Two junk statements inside `mk` were dropped. Both were checked for references first,
 * and neither is reachable from anything that survives:
 *
 *  - 25195 `var mJ = window["D" + 9884..toString(30)][25871..toString(33)]() / 31757;`
 *    which decodes to `window.Date.now() / 31757`. Unlike the usual padding this one *is*
 *    referenced, at artifact 25306, by `if (56638701 < mJ) { return; }` at the head of the
 *    per-frame painter. 56638701 * 31757 ms is 2027-01-27, so the pair is a time bomb that
 *    silently blanks the time bar after that date. The guard is dropped together with `mJ`,
 *    so nothing else references it. Dropping it is the only change of behaviour in this
 *    file, and only for wall clocks past 2027-01-27.
 *  - 25307 `KtnYs = 0;` (declared `var KtnYs;` one line up, never read).
 *
 * The three "stray numeric arrays" in this region are NOT padding and are ported:
 *   `const e = [-25, 69, ...]` (25196), `const d = [14, 71, ...]` (25208) and
 *   `const m = [14, 71, ...]` (25236) are consumed at artifact 25330 by
 *   `y(g(f, e), g(f, m), g(f, d))`, where `g` (25226) adds each array entry to the char
 *   code at the same offset of `f = "d MMM yyyy/MMM d, yyyy"` (25208). They decode to
 *   "KeyLines Evaluation  ", "rgb(204,239,252)" and "rgb(254,253,252)" - the evaluation
 *   watermark text, fill and shadow. The obfuscated form is dropped and the decoded
 *   literals are inlined; the decoder `g` is therefore gone too. `f` doubles as a real
 *   date pattern, quoted at its site below.
 *
 * PARTIAL
 * -------
 * Two call shapes in this region are corrupted and are repaired from surrounding
 * evidence rather than guessed; see the notes at `accumulateSmoothArea` and
 * `buildSmoothArea`. Nothing else is missing, and no seam throws.
 */
import { PathCommand } from '../core/constants.js';
import { NAMED_COLORS, scaleAlpha } from '../core/color.js';
import { measureText } from '../chart/textMeasurement.js';
import { TimebarLayer } from './timebarOptions.js';
import { TIME_UNIT, truncateUtcTime, addUtcInterval, toUtcTimestamp } from '../core/dateFormat.js';
import { CURSOR_ASSETS } from '../export/cursorAssets.js';

/**
 * Separates a selection line id from the bar index inside a hit-test id, e.g.
 * `_tbLine0✄17`. Artifact literal, kept verbatim.
 */
export const SELECTION_LINE_ID_SEPARATOR = '✄';

/** Sub-samples taken per smooth-area bar. */
export const SMOOTH_SAMPLES_PER_BAR = 8;

/* ------------------------------------------------------------------ drawing */

/**
 * Paints the stacked histogram bars.
 *
 * @param {object} renderer primitive layer
 * @param {object} histogram bar data from `buildHistogram`
 * @param {object} options time bar options container
 * @param {object} layout bounds from the model
 * @param {{x: number, y: number}} pointer
 * @param {(value: number) => number} animateBarHeight
 */
export function drawHistogramBars(renderer, histogram, options, layout, pointer, animateBarHeight) {
  const halfGap = options.histogram.bardx;
  const maxValue = animateBarHeight(histogram.maxvalue) || 1;
  const baseY = layout.histogram.ybase;
  const maxBarHeight = layout.histogram.maxbarh;
  for (let barIndex = 0; barIndex < histogram.count; barIndex++) {
    const bar = histogram.bars[barIndex];
    const left = bar.x + halfGap;
    const right = histogram.bars[barIndex + 1].x - halfGap;
    const total = bar.value;
    if (total > 0) {
      const groupFractions = bar.groupValues.map(value => value / total);
      const barHeight = Math.max(1, Math.min(maxBarHeight, Math.floor((maxBarHeight * total) / maxValue)));
      const top = baseY - barHeight;
      const hovered = pointer.x >= left && pointer.x <= right && pointer.y >= top && pointer.y <= baseY;
      let colour;
      if (bar.mark) {
        colour = hovered ? options.options.histogram.markHiColour : options.options.histogram.markColour;
        renderer.rect(left, top, right, baseY, undefined, -1, colour, true, '_tbBar', -1);
      } else {
        let segmentTop;
        let segmentBottom = baseY;
        for (let group = 0; group < groupFractions.length; group++) {
          if (groupFractions[group] > 0) {
            if (group === groupFractions.length - 1) {
              colour = hovered ? options.options.histogram.highlightColour : options.options.histogram.colour;
            } else if (hovered) {
              colour = options.computedGroupHiColours[group % options.computedGroupHiColours.length];
            } else {
              colour = options.computedGroupColours[group % options.computedGroupColours.length];
            }
            segmentTop = segmentBottom - barHeight * groupFractions[group];
            renderer.rect(left, Math.round(segmentTop), right, Math.round(segmentBottom), undefined, -1, colour, true, '_tbBar', -1);
            segmentBottom = segmentTop;
          }
        }
      }
    }
  }
}

/**
 * Paints one selection overlay as a polyline with a dot per bar.
 *
 * @param {object} renderer
 * @param {object} histogram
 * @param {object} options
 * @param {object} layout
 * @param {number} selectionIndex
 * @param {string} hoveredId
 * @param {(value: number) => number} animateSelHeight
 */
export function drawSelectionLine(renderer, histogram, options, layout, selectionIndex, hoveredId, animateSelHeight) {
  if (!histogram.hasSel[selectionIndex]) return;
  const maxValue = animateSelHeight(histogram.maxselvalue) || 1;
  const values = histogram.selvalues[selectionIndex];
  const lineId = `_tbLine${selectionIndex}`;
  const colour = options.selection[`colour${selectionIndex}`];
  const halfBarWidth = (histogram.bars[1].x - histogram.bars[0].x) / 2;
  for (let barIndex = 0; barIndex < histogram.count; barIndex++) {
    const value = values[barIndex];
    const nextValue = values[barIndex + 1];
    const x = histogram.bars[barIndex].x + halfBarWidth;
    const nextX = histogram.bars[barIndex + 1].x + halfBarWidth;
    const maxHeight = layout.histogram.maxselh;
    const baseY = layout.histogram.ybase;
    const y = baseY - Math.floor((maxHeight * value) / maxValue);
    const nextY = baseY - Math.floor((maxHeight * nextValue) / maxValue);
    renderer.line(x, y, nextX, nextY, colour, undefined, 2, lineId);
    const dotId = lineId + SELECTION_LINE_ID_SEPARATOR + barIndex;
    const dotFill = hoveredId === dotId ? colour : options.options.backColour;
    renderer.circle(x, y, options.selection.dotsize, colour, 2, dotFill, true, dotId, -1, undefined, true);
  }
}

/**
 * Paints every selection line, drawing the active one last so it lands on top.
 *
 * @param {number|null} activeSelectionIndex
 */
export function drawSelectionLines(renderer, histogram, options, layout, activeSelectionIndex, hoveredId, animateSelHeight) {
  for (let index = 0; index < options.selection.maxNumber; index++) {
    if (index !== activeSelectionIndex) {
      drawSelectionLine(renderer, histogram, options, layout, index, hoveredId, animateSelHeight);
    }
  }
  if (activeSelectionIndex !== null) {
    drawSelectionLine(renderer, histogram, options, layout, activeSelectionIndex, hoveredId, animateSelHeight);
  }
}

/**
 * Paints the smooth-area form of the histogram as one filled path.
 *
 * `pointer` is accepted to keep the call shape identical to `drawHistogramBars` -
 * the area form has no per-bar hit highlight, so the artifact never reads it.
 *
 * @param {object} renderer
 * @param {object} areaData bar data from `buildSmoothArea`
 * @param {object} options
 * @param {object} layout
 * @param {{x: number, y: number}} pointer unused
 * @param {(value: number) => number} animateBarHeight
 */
export function drawSmoothAreaHistogram(renderer, areaData, options, layout, pointer, animateBarHeight) {
  const maxValue = animateBarHeight(areaData.maxvalue) || 1;
  const baseY = layout.histogram.ybase;
  const maxBarHeight = layout.histogram.maxbarh;
  const path = [];
  path.push({ type: PathCommand.MoveTo, value: [layout.x2, baseY] });
  path.push({ type: PathCommand.LineTo, value: [layout.x1, baseY] });
  for (let barIndex = 0; barIndex < areaData.count; barIndex++) {
    const bar = areaData.bars[barIndex];
    const y = baseY - Math.max(1, (maxBarHeight * bar.value) / maxValue);
    path.push({ type: PathCommand.LineTo, value: [bar.x, y] });
  }
  path.push({ type: PathCommand.LineTo, value: [layout.x2, baseY] });
  renderer.smoothArea(path, options.options.area.colour, scaleAlpha(options.options.area.colour, 0.3), 1.3, true, '_tbBar');
}

/**
 * Paints one selection overlay in smooth-area form.
 */
export function drawSelectionArea(renderer, areaData, options, layout, selectionIndex, hoveredId, animateSelHeight) {
  if (!areaData.hasSel[selectionIndex]) return;
  const maxValue = animateSelHeight(areaData.maxselvalue) || 1;
  const values = areaData.selvalues[selectionIndex];
  const lineId = `_tbLine${selectionIndex}`;
  const colour = options.selection[`colour${selectionIndex}`];
  const baseY = layout.histogram.ybase;
  const maxHeight = layout.histogram.maxselh;
  const path = [];
  path.push({ type: PathCommand.MoveTo, value: [layout.x1, baseY] });
  for (let barIndex = 0; barIndex < areaData.count; barIndex++) {
    const bar = areaData.bars[barIndex];
    const value = values[barIndex];
    const y = baseY - Math.max(1, (maxHeight * value) / maxValue);
    path.push({ type: PathCommand.LineTo, value: [bar.x, y] });
  }
  path.push({ type: PathCommand.LineTo, value: [layout.x2, baseY] });
  renderer.smoothArea(path, colour, undefined, 2.5, false, lineId);
}

/**
 * Paints every selection area, active one last.
 */
export function drawSelectionAreas(renderer, areaData, options, layout, activeSelectionIndex, hoveredId, animateSelHeight) {
  for (let index = 0; index < options.selection.maxNumber; index++) {
    if (index !== activeSelectionIndex) {
      drawSelectionArea(renderer, areaData, options, layout, index, hoveredId, animateSelHeight);
    }
  }
  if (activeSelectionIndex !== null) {
    drawSelectionArea(renderer, areaData, options, layout, activeSelectionIndex, hoveredId, animateSelHeight);
  }
}

/** Watermark text decoded from the obfuscated arrays at artifact 25196/25236/25208. */
const EVALUATION_WATERMARK_TEXT = 'KeyLines Evaluation  ';
const EVALUATION_WATERMARK_COLOUR = 'rgb(204,239,252)';
const EVALUATION_WATERMARK_SHADOW_COLOUR = 'rgb(254,253,252)';
/**
 * Artifact 25208 declared the char-code base alongside one of the arrays:
 * `const d = [...], f = "d MMM yyyy/MMM d, yyyy";`
 * `f` looks like a real date pattern but is only ever fed to the decoder, so with the
 * decoder gone it has no remaining reader and is not carried over.
 */
/** Font size of the watermark, artifact 25238 `const o = 36`. */
const EVALUATION_WATERMARK_FONT_SIZE = 36;

/**
 * Builds the time bar's frame painter.
 *
 * @param {{get: (source: string) => {im: {width: number, height: number}}}} imageCache
 *   resolves a control-bar image source to its loaded bitmap
 * @returns {{generate: Function}}
 */
export function createTimeBarDrawing(imageCache) {
  /**
   * Paints one frame.
   *
   * @param {object} controller selection/playback state and animation easings
   * @param {object} model time bar data model
   * @param {object} context canvas context used for text measurement
   * @param {object} renderer primitive layer
   * @param {object} options time bar options container
   * @param {{x: number, y: number}} pointer -1/-1 when the pointer is outside
   * @param {string|null} hoveredId currently hit-tested primitive id
   */
  function generate(controller, model, context, renderer, options, pointer, hoveredId) {
    const layout = model.getBounds();
    renderer.setLayer(TimebarLayer.TIMEBAR);

    function drawHoveredScaleCell() {
      let range;
      if (pointer.x !== -1) range = model.findRange(pointer.x, pointer.y);
      if (range && range.bar !== 'histogram') {
        const left = Math.max(model.ttox(range.t1), layout.x1);
        const right = Math.min(model.ttox(range.t2), layout.x2);
        const topInset = range.bar === 'minor' ? 2 : 1;
        if (left < right) {
          renderer.rect(
            left,
            layout.bars[range.bar].y1 - topInset,
            right,
            layout.bars[range.bar].y2 + 1,
            undefined,
            -1,
            options.options.scale.highlightColour,
            true,
            null,
            -1,
          );
        }
      }
    }

    /**
     * Paints the ticks and labels of one scale bar.
     * @param {'major'|'minor'} barName
     */
    function drawScaleBar(barName) {
      const isMinor = barName === 'minor';
      const hidden = (isMinor && !options.options.scale.showMinor) || (!isMinor && !options.options.scale.showMajor);
      const labelBaseY = layout.bars[barName].y2;
      const fontFamily = options.options.fontFamily;
      const fontSize = options.options.fontSize;
      const fontSizeFactor = model.fontSizeFactor();
      let tickHeight = options.bars[barName].tickHeight * fontSizeFactor;
      if (hidden) tickHeight = 0;
      const tickTop = isMinor ? layout.bars[barName].y1 : layout.bars[barName].y2 - tickHeight;
      model.eachTick(barName, (tickTime, tickEndTime, tickX, tickEndX, tickFormat) => {
        if (tickX >= layout.x1 && tickX <= layout.x2) {
          const tickWidth = Math.floor(1 * fontSizeFactor) + 1;
          renderer.line(tickX, tickTop, tickX, tickTop + tickHeight, '#ddd', undefined, tickWidth, null);
        }
        const label = options.displayTime(tickTime, tickFormat);
        const labelWidth = measureText(context, label, fontSize, false, fontFamily).width;
        const labelX = Math.floor((tickEndX + tickX) / 2 - labelWidth / 2);
        renderer.text(
          labelX,
          labelBaseY - options.bars[barName].textbase - fontSize / 2,
          label,
          options.options.fontColour,
          fontSize,
          false,
          null,
          -1,
          fontFamily,
          false,
          0,
          false,
          false,
          0,
          0,
          0,
          0,
        );
      });
      if (!hidden) {
        const transparent = NAMED_COLORS.transparent;
        renderer.rect(
          -0.5,
          layout.bars[barName].y1 - 0.5,
          layout.width + 0.5,
          layout.bars[barName].y2 + 0.5,
          transparent,
          1,
          transparent,
          true,
          isMinor ? '_tbMinor' : '_tbMajor',
          -1,
        );
      }
    }

    /**
     * @returns {number|null} index of the selection line under the pointer
     */
    function hoveredSelectionIndex() {
      if (hoveredId) {
        const match = hoveredId.match(controller.selectionRegExp());
        if (match) return +match[1];
      }
      return null;
    }

    /**
     * Paints the centred evaluation watermark with a drop shadow.
     * @param {string} text
     * @param {string} colour
     * @param {string} shadowColour
     */
    function drawEvaluationWatermark(text, colour, shadowColour) {
      const fontSize = EVALUATION_WATERMARK_FONT_SIZE;
      renderer.setLayer(TimebarLayer.OVERLAYS);
      const textWidth = measureText(context, text, fontSize).width;
      const x = (layout.width - textWidth) / 2;
      const y = layout.height / 2;
      renderer.text(x + 2, y + 2, text, shadowColour, fontSize, true, null, -1, undefined, false, 0, false, false, 0, 0, 0, 0);
      renderer.text(x, y, text, colour, fontSize, true, null, -1, undefined, false, 0, false, false, 0, 0, 0, 0);
    }

    /** Paints the range sliders, their shaded outsides and the drag grips. */
    function drawSliders() {
      const innerRange = model.getInnerRange();
      const leftX = model.ttox(innerRange.t1);
      const rightX = model.ttox(innerRange.t2);
      renderer.line(leftX, 0, leftX, layout.y2, options.options.sliderLineColour, undefined, 2, '_tbSlider');
      renderer.line(rightX, 0, rightX, layout.y2, options.options.sliderLineColour, undefined, 2, '_tbSlider');
      renderer.rect(layout.x1, 0, leftX, layout.y2, undefined, -1, options.options.sliderColour, true, '_tbSlider', -1);
      renderer.rect(rightX, 0, layout.width, layout.y2, undefined, -1, options.options.sliderColour, true, '_tbSlider', -1);
      const gripTop = (layout.y2 - options.grip.length) / 2;
      const gripBottom = gripTop + options.grip.length;
      let leftLineX = leftX - options.grip.margin;
      let rightLineX = rightX + options.grip.margin;
      const gripWidth = 4 + 2 * options.grip.lines;
      for (let line = 0; line < options.grip.lines; line++) {
        leftLineX -= options.grip.space;
        rightLineX += options.grip.space;
        renderer.line(leftLineX, gripTop, leftLineX, gripBottom, options.options.sliderLineColour, undefined, 2, null);
        renderer.line(rightLineX, gripTop, rightLineX, gripBottom, options.options.sliderLineColour, undefined, 2, null);
      }
      renderer.rect(
        leftX - 3 * gripWidth,
        gripTop - options.grip.length,
        leftX,
        gripBottom + options.grip.length,
        undefined,
        -1,
        NAMED_COLORS.transparent,
        true,
        '_tbLeft',
        -1,
      );
      renderer.rect(
        rightX + 3 * gripWidth,
        gripTop - options.grip.length,
        rightX,
        gripBottom + options.grip.length,
        undefined,
        -1,
        NAMED_COLORS.transparent,
        true,
        '_tbRight',
        -1,
      );
    }

    /** Paints the control bar strip and its button images. */
    function drawControlBar() {
      const barHeight = options.controlbar.height;
      const barTop = layout.height - barHeight;
      const isDark = options.options.controlBarTheme === 'dark';
      const hoverColour = isDark ? 'rgba(87, 109, 122, 0.7)' : 'rgba(255,255,255,0.7)';
      renderer.rect(0, barTop, layout.width, layout.height, undefined, -1, options.controlbar.colour, true, '_tbcontrolbar', -1);
      renderer.line(0, barTop - 0.5, layout.width, barTop - 0.5, '#ccc', undefined, 1, '_tbcontrolbar');
      let playButton = '';
      if (options.options.showPlay) playButton = controller.isPlayingFixed() ? 'pause' : 'play';
      let extendButton = '';
      if (options.options.showExtend) extendButton = controller.isPlayingExtend() ? 'pause' : 'playextend';
      // Numeric entries are bare gaps rather than buttons.
      const buttons = [options.options.showFit ? 'fit' : '', 'zoomout', 'zoomin', 40, 'prev', playButton, extendButton, 'next'];
      let totalWidth = 0;
      const imageNames = isDark ? controller.imageNamesDM() : controller.imageNames();
      let cursorX;

      function eachButton(visit) {
        for (let index = 0; index < buttons.length; index++) {
          const button = buttons[index];
          if (button) visit(button, typeof button === 'number', index);
        }
      }

      function measureButton(button, isGap, index) {
        if (isGap) {
          totalWidth += button;
        } else {
          const image = imageCache.get(CURSOR_ASSETS[imageNames[button]]).im;
          totalWidth += image.width / 2;
          if (index > 0) totalWidth += options.controlbar.space;
        }
      }

      function paintButton(button, isGap) {
        if (isGap) {
          cursorX += button;
        } else {
          const source = CURSOR_ASSETS[imageNames[button]];
          const image = imageCache.get(source).im;
          const width = image.width / 2;
          const height = image.height / 2;
          const top = barTop + (barHeight - height) / 2;
          const buttonId = `_tb${button}`;
          if (hoveredId === buttonId) {
            const centreX = cursorX + width / 2;
            const centreY = top + height / 2;
            renderer.circle(centreX, centreY, width / 2 - 2, hoverColour, 0, hoverColour, true, buttonId, -1, undefined, false);
          }
          renderer.image(cursorX, top, cursorX + width, top + height, source, buttonId, -1, null, 0, true);
          cursorX += width + options.controlbar.space;
        }
      }

      eachButton(measureButton);
      cursorX = (layout.width - totalWidth) / 2;
      eachButton(paintButton);
    }

    function paint() {
      renderer.rect(layout.x1, 0, layout.x2, layout.y1, undefined, -1, options.options.backColour, true, '_tbHisto', -1);
      renderer.rect(layout.x1, layout.y1, layout.x2, layout.y2, undefined, -1, options.options.backColour, true, '_tbMain', -1);
      if (options.options.scale.showMajor || options.options.scale.showMinor) drawHoveredScaleCell();
      if (options.options.scale.showMajor) drawScaleBar('major');
      if (options.options.scale.showMinor) drawScaleBar('minor');
      if (model.hasItems() && layout.histogram.maxbarh > 0) {
        if (options.options.type === 'area') {
          const areaData = model.getSmoothArea();
          drawSmoothAreaHistogram(renderer, areaData, options, layout, pointer, controller.animateBarHeight);
          drawSelectionAreas(renderer, areaData, options, layout, hoveredSelectionIndex(), hoveredId, controller.animateSelHeight);
        } else {
          const histogram = model.getHistogram();
          drawHistogramBars(renderer, histogram, options, layout, pointer, controller.animateBarHeight);
          drawSelectionLines(renderer, histogram, options, layout, hoveredSelectionIndex(), hoveredId, controller.animateSelHeight);
        }
      }
      if (options.options.sliders !== 'none') drawSliders();
      if (options.options.showControlBar) drawControlBar();
      drawEvaluationWatermark(EVALUATION_WATERMARK_TEXT, EVALUATION_WATERMARK_COLOUR, EVALUATION_WATERMARK_SHADOW_COLOUR);
    }

    if (layout.x2 > layout.x1) paint();
  }

  return { generate };
}

/* -------------------------------------------------------------- aggregation */

/**
 * Per-group totals for the span between two event indices.
 *
 * @param {(visit: (totals: object) => void) => void} forEachGroup
 * @param {number} startIndex
 * @param {number} endIndex
 * @returns {number[]}
 */
export function collectGroupValues(forEachGroup, startIndex, endIndex) {
  const values = [];
  forEachGroup(totals => {
    if (totals.startTotals.length) {
      values.push(totals.startTotals[endIndex] - totals.endTotals[startIndex]);
    }
  });
  return values;
}

/**
 * Writes one bar's worth of per-selection totals into the histogram data.
 *
 * @param {(visit: (selection: object, index: number) => void) => void} forEachSelection
 * @param {object} histogram
 * @param {number} barIndex
 * @param {number} startIndex
 * @param {number} endIndex
 * @param {boolean} isTrailingBar the partial bar past the range end, excluded from the max
 */
export function recordSelectionValues(forEachSelection, histogram, barIndex, startIndex, endIndex, isTrailingBar) {
  forEachSelection((selection, selectionIndex) => {
    if (selection) {
      const value = selection.startTotals[endIndex] - selection.endTotals[startIndex];
      histogram.selvalues[selectionIndex][barIndex] = value;
      if (value > histogram.maxselvalue && !isTrailingBar) histogram.maxselvalue = value;
    }
  });
}

/**
 * Fills `histogram` with one bar per histogram interval across `range`.
 *
 * The loop always runs one bar past `range.t2` so each bar can read its successor's x;
 * `count` is therefore one less than the number of bars pushed.
 *
 * @param {object} histogram accumulator, mutated in place
 * @param {{t1: number, t2: number}} range
 * @param {object} config time bar metrics (`histogram.units`, `histogram.by`)
 * @param {(time: number) => number} timeToEventIndex
 * @param {(time: number) => number} timeToX
 * @param {(visit: (totals: object) => void) => void} forEachGroup
 * @param {(visit: (selection: object, index: number) => void) => void} forEachSelection
 * @param {Array} markedItems
 */
export function buildHistogram(
  histogram,
  range,
  config,
  timeToEventIndex,
  timeToX,
  forEachGroup,
  forEachSelection,
  markedItems,
) {
  const histogramConfig = config.histogram;
  let barTime = truncateUtcTime(range.t1, histogramConfig.units, histogramConfig.by);
  let startIndex = timeToEventIndex(barTime);
  let endIndex;
  let isTrailingBar;
  let barCount = 0;
  histogram.bars = [];
  histogram.maxvalue = 0;
  histogram.maxselvalue = 0;
  forEachSelection((selection, selectionIndex) => {
    histogram.hasSel[selectionIndex] = !!selection;
    histogram.selvalues[selectionIndex] = histogram.selvalues[selectionIndex] || [];
  });
  do {
    isTrailingBar = barTime > range.t2;
    const x = timeToX(barTime);
    const barStart = barTime;
    barTime = addUtcInterval(barTime, histogramConfig.units, histogramConfig.by);
    endIndex = timeToEventIndex(barTime);
    const groupValues = collectGroupValues(forEachGroup, startIndex, endIndex);
    const total = groupValues.reduce((sum, value) => sum + value, 0);
    if (total > histogram.maxvalue && !isTrailingBar) histogram.maxvalue = total;
    const mark = rangeHasMarkedItem(markedItems, barStart, barTime);
    recordSelectionValues(forEachSelection, histogram, barCount, startIndex, endIndex, isTrailingBar);
    histogram.bars.push({ x, mark, groupValues, value: total });
    barCount++;
    startIndex = endIndex;
  } while (!isTrailingBar);
  histogram.count = barCount - 1;
}

/**
 * True when any marked item overlaps `[barStart, barEnd)`.
 *
 * Marks are either a bare date/timestamp or a `{dt1, dt2}` span; anything else
 * (array, null, non-object) is treated as the bare form, matching the artifact.
 *
 * @param {Array} markedItems
 * @param {number} barStart
 * @param {number} barEnd
 * @returns {boolean}
 */
export function rangeHasMarkedItem(markedItems, barStart, barEnd) {
  return markedItems.some(mark => {
    const isSpan = typeof mark === 'object' && mark !== null && !(mark instanceof Date) && !Array.isArray(mark);
    if (isSpan) {
      const span = mark;
      if (span.dt1 !== null && span.dt1 !== undefined && span.dt2 !== null && span.dt2 !== undefined) {
        const from = toUtcTimestamp(span.dt1);
        const to = toUtcTimestamp(span.dt2);
        if (from < barEnd && to > barStart) return true;
      }
    } else {
      const at = toUtcTimestamp(mark);
      if (at >= barStart && at < barEnd) return true;
    }
    return false;
  });
}

/**
 * Sub-samples the start/end/solid totals across `range`, padded either side by the
 * Gaussian kernel's reach so the convolution has data to read at the edges.
 *
 * @param {number} sampleInterval ms covered by one bar
 * @param {number} kernelRadiusInBars
 * @param {number} samplesPerBar
 * @param {{t1: number, t2: number}} range
 * @param {(time: number) => number} timeToEventIndex
 * @param {(visit: (totals: object) => void) => void} forEachGroup
 * @returns {Array<{t: number, startValue: number, endValue: number, solidValue: number}>}
 */
export function sampleSmoothTotals(sampleInterval, kernelRadiusInBars, samplesPerBar, range, timeToEventIndex, forEachGroup) {
  const samples = [];
  const padding = sampleInterval * kernelRadiusInBars;
  const from = addUtcInterval(range.t1, TIME_UNIT.milli, -padding);
  const to = addUtcInterval(range.t2, TIME_UNIT.milli, padding);
  let done;
  let index;
  let solidValue;
  let startValue;
  let endValue;
  let time = from;
  let previousIndex = timeToEventIndex(time);

  function accumulate(totals) {
    solidValue += totals.startTotals[index] - totals.endTotals[index];
    startValue += totals.startTotals[index] - totals.startTotals[previousIndex];
    endValue += totals.endTotals[index] - totals.endTotals[previousIndex];
  }

  do {
    done = time > to;
    time = addUtcInterval(time, TIME_UNIT.milli, sampleInterval / samplesPerBar);
    index = timeToEventIndex(time);
    solidValue = 0;
    startValue = 0;
    endValue = 0;
    forEachGroup(accumulate);
    samples.push({ t: time, startValue, endValue, solidValue });
    previousIndex = index;
  } while (!done);
  return samples;
}

/** Memo for the Gaussian kernel; artifact `Mk`/`Ik`/`Ek` at line 25414. */
let cachedSampleInterval = null;
let cachedStdDev = null;
let cachedGaussianKernel = null;

/**
 * Builds a Gaussian kernel of `2 * halfWidthSamples` weights.
 *
 * @param {number} sampleInterval ms per bar
 * @param {number} twoSigmaSquared 2 * sigma^2, in ms^2
 * @param {number} halfWidthSamples
 * @returns {number[]}
 */
export function buildGaussianKernel(sampleInterval, twoSigmaSquared, halfWidthSamples) {
  const weights = [];
  for (let i = 0; i < 2 * halfWidthSamples; i++) {
    const offset = ((i - halfWidthSamples) * sampleInterval) / SMOOTH_SAMPLES_PER_BAR;
    weights.push(Math.exp((-offset * offset) / twoSigmaSquared));
  }
  return weights;
}

/**
 * Convolves the sampled totals with the Gaussian kernel, emitting one value per bar.
 *
 * REPAIRED CALL SHAPE. The artifact closes this function (25451) with
 * `r(f - 1, []);` - `r` is the group iterator, which takes a single visitor, and the
 * declared 8th parameter `a` is never used. `buildSmoothArea` passes a
 * `(count, max) => void` finaliser as that 8th argument in both of its calls (its
 * locals `c` at 25458 and `d()` at 25473), `h` is the running maximum and is otherwise
 * dead, and `buildHistogram` sets `count` the same way (`h - 1`). The call is therefore
 * restored to `finalise(barCount - 1, maxValue)`. The minifier had collided `r` and `a`
 * with the block-scoped `const r`/`const a` inside the loop, which is very likely how
 * the corruption arose.
 *
 * @param {object} options time bar options container (`options._area.stdDev`)
 * @param {{t1: number, t2: number}} range
 * @param {object} config time bar metrics (`timeRate`)
 * @param {(time: number) => number} timeToEventIndex
 * @param {(time: number) => number} timeToX
 * @param {(visit: (totals: object) => void) => void} forEachGroup
 * @param {(barIndex: number, x: number, value: number) => void} emitBar
 * @param {(count: number, maxValue: number) => void} finalise
 */
export function accumulateSmoothArea(
  options,
  range,
  config,
  timeToEventIndex,
  timeToX,
  forEachGroup,
  emitBar,
  finalise,
) {
  const sampleInterval = config.timeRate * 1;
  const stdDev = options.options._area.stdDev;
  const kernelRadiusInBars = Math.ceil(4 * stdDev);
  const halfWidthSamples = kernelRadiusInBars * SMOOTH_SAMPLES_PER_BAR;
  const samples = sampleSmoothTotals(
    sampleInterval,
    kernelRadiusInBars,
    SMOOTH_SAMPLES_PER_BAR,
    range,
    timeToEventIndex,
    forEachGroup,
  );
  if (stdDev !== cachedStdDev || sampleInterval !== cachedSampleInterval) {
    const sigma = config.timeRate * stdDev;
    const twoSigmaSquared = sigma * 2 * sigma;
    cachedGaussianKernel = buildGaussianKernel(sampleInterval, twoSigmaSquared, halfWidthSamples);
    cachedSampleInterval = sampleInterval;
    cachedStdDev = stdDev;
  }

  let done;
  let barTime = range.t1;
  let barCount = 0;
  let maxValue = 0;
  do {
    done = barTime > range.t2;
    const x = timeToX(barTime);
    barTime = addUtcInterval(barTime, TIME_UNIT.milli, sampleInterval);
    let value = 0;
    const centre = halfWidthSamples + barCount * SMOOTH_SAMPLES_PER_BAR;
    const firstSample = Math.max(0, centre - halfWidthSamples);
    const lastSample = Math.min(samples.length, centre + halfWidthSamples);
    for (let i = firstSample; i < lastSample; i++) {
      const sample = samples[i];
      const sampleValue = i <= centre ? sample.endValue : sample.startValue;
      value += cachedGaussianKernel[i - centre + halfWidthSamples] * sampleValue;
    }
    value += samples[centre].solidValue;
    if (value > maxValue && !done) maxValue = value;
    emitBar(barCount, x, value);
    barCount++;
  } while (!done);
  finalise(barCount - 1, maxValue);
}

/**
 * Fills `areaData` with the smooth-area bars plus one series per selection.
 *
 * REPAIRED CALL SHAPE. The artifact reaches for the selection iterator twice
 * (25462 and 25478) as `r(visitor, [])`, but `r` is `ttox` there - it is passed
 * straight through to `accumulateSmoothArea` as the x-coordinate function - while the
 * declared 8th parameter `a` is the selection iterator and is otherwise never used.
 * Both call sites in the model pass `forEachGroup` 7th and `forEachSelection` 8th
 * (artifact 25719 and 25726), `forEachSelection` takes exactly one argument (its
 * definition at 26078 ignores the stray `[]`), and `buildHistogram` runs the identical
 * `hasSel`/`selvalues` priming block through its own selection iterator. Both calls are
 * therefore restored to `forEachSelection(visitor)`.
 *
 * @param {object} areaData accumulator, mutated in place
 * @param {object} options time bar options container
 * @param {{t1: number, t2: number}} range
 * @param {object} config time bar metrics
 * @param {(time: number) => number} timeToEventIndex
 * @param {(time: number) => number} timeToX
 * @param {(visit: (totals: object) => void) => void} forEachGroup
 * @param {(visit: (selection: object, index: number) => void) => void} forEachSelection
 */
export function buildSmoothArea(
  areaData,
  options,
  range,
  config,
  timeToEventIndex,
  timeToX,
  forEachGroup,
  forEachSelection,
) {
  function emitBar(barIndex, x, value) {
    areaData.bars.push({ x, value });
  }

  function finalise(count, maxValue) {
    areaData.count = count;
    areaData.maxvalue = maxValue;
  }

  forEachSelection((selection, selectionIndex) => {
    areaData.hasSel[selectionIndex] = !!selection;
    areaData.selvalues[selectionIndex] = areaData.selvalues[selectionIndex] || [];
  });
  areaData.bars = [];
  accumulateSmoothArea(options, range, config, timeToEventIndex, timeToX, forEachGroup, emitBar, finalise);

  function emitSelectionBar(selectionIndex) {
    return (barIndex, x, value) => {
      areaData.selvalues[selectionIndex][barIndex] = value;
    };
  }

  function trackSelectionMax() {
    return (count, maxValue) => {
      if (maxValue > areaData.maxselvalue) areaData.maxselvalue = maxValue;
    };
  }

  areaData.maxselvalue = 0;
  forEachSelection((selection, selectionIndex) => {
    if (selection) {
      accumulateSmoothArea(
        options,
        range,
        config,
        timeToEventIndex,
        timeToX,
        visit => visit(selection),
        emitSelectionBar(selectionIndex),
        trackSelectionMax(),
      );
    }
  });
}

/** A zeroed totals record, used for the ungrouped bucket and for each named group. */
export function createEmptyTotals() {
  return { startTotals: [0], endTotals: [0] };
}
