/**
 * Canvas text measurement, font application and line wrapping.
 *
 * Measurement is always performed at a fixed reference size and then scaled to
 * the requested size, so the cache is keyed by text/weight/family rather than
 * by size. Requires a DOM (`document`, `window`) for line-height probing.
 *
 * Refactored from the minified bundle:
 *   ai -> DEFAULT_FONT_SIZE        li -> REFERENCE_FONT_SIZE
 *   ci -> FALLBACK_FONT_FAMILY     ui -> browserFontState
 *   di -> rtlByContainerId         fi -> appliedFont
 *   hi -> textSizeCache            gi -> lineHeightByFamily
 *   pi -> probeSpan
 *   mi -> setBrowserMinimumFontSize
 *   yi -> setMinimumFontChecked    bi -> clearAppliedFont
 *   xi -> applyFont                vi -> primaryFontFamily
 *   Ai -> probeLineHeight          wi -> measureText
 *   Mi -> clearTextMeasurementCaches
 *   Ii -> resolveIconCodePoint     Ei -> wrapTextByEstimate
 *   ki -> wrapTextGreedy           Ci -> isContainerRtl
 *   Si -> forgetContainerDirection Li -> getProbeSpan
 *   Bi -> setProbeContent          Ti -> measureShapedWidth
 *   Ri -> fitFontSizeToDiagonal
 */

import { isFiniteNumber, isInteger, quoteIfNeeded } from './coreUtils.js';
import { containsArabic, joinGraphemes, splitCodePoints } from '../text/unicode.js';
import { resolveBidi } from '../text/bidi.js';

export const DEFAULT_FONT_SIZE = 14;

/**
 * All measurement happens at this size and is scaled afterwards, which keeps
 * the cache size-independent and avoids sub-pixel rounding at small sizes.
 */
export const REFERENCE_FONT_SIZE = 26;

export const FALLBACK_FONT_FAMILY = 'sans-serif';

/** The probe span is sized at 200px so line-height resolves with less error. */
const PROBE_FONT_SIZE = 200;

/**
 * Arabic presentation forms are taller than Latin at the same size, so their
 * line height is scaled by 11/14 to keep glyphs inside the measured box.
 */
const ARABIC_LINE_HEIGHT_FACTOR = 11 / 14;

/* ----------------------------------------------------------------- state */

const browserFontState = { browserMinimumFontSize: 1, minimumFontChecked: false };

/** Cached `direction: rtl` result per container element id. */
const rtlByContainerId = new Map();

/** The font most recently pushed onto a context, to avoid redundant writes. */
let appliedFont = {};

let textSizeCache = {};
let lineHeightByFamily = {};
let probeSpan = null;

export function setBrowserMinimumFontSize(size) {
  browserFontState.browserMinimumFontSize = size;
}

export function setMinimumFontChecked(checked) {
  browserFontState.minimumFontChecked = checked;
}

export function getBrowserFontState() {
  return { ...browserFontState };
}

export function clearAppliedFont() {
  appliedFont = {};
}

export function clearTextMeasurementCaches() {
  textSizeCache = {};
  lineHeightByFamily = {};
}

/* ------------------------------------------------------------ font setup */

/** Sets `context.font`, skipping the write when nothing has changed. */
export function applyFont(context, fontSize, bold, fontFamily) {
  const isBold = !!bold;
  const family = quoteIfNeeded(fontFamily || FALLBACK_FONT_FAMILY);

  const unchanged =
    context === appliedFont.context &&
    fontSize === appliedFont.fontSize &&
    isBold === appliedFont.bold &&
    family === appliedFont.family;
  if (unchanged) return;

  appliedFont = { context, fontSize, bold: isBold, family };

  context.font = `normal ${isBold ? 'bold' : 'normal'} ${fontSize}px ${family}, ${FALLBACK_FONT_FAMILY}`;
  context.textBaseline = 'bottom';
}

/** First family from a CSS font-family list, e.g. `"Arial, sans-serif"`. */
export function primaryFontFamily(fontFamily) {
  return typeof fontFamily === 'string' ? fontFamily.split(',')[0] : undefined;
}

/* ------------------------------------------------------------ DOM probing */

/**
 * Hidden, unstyled span used to read back browser-computed metrics that the
 * canvas API does not expose (line height, icon-font `::before` content).
 */
function getProbeSpan() {
  if (probeSpan) return probeSpan;

  const span = document.createElement('span');
  Object.assign(span.style, {
    position: 'absolute',
    left: '-10000px',
    top: '-10000px',
    visibility: 'hidden',
    lineHeight: 'normal',
    fontSize: `${PROBE_FONT_SIZE}px`,
    fontVariant: 'normal',
    fontStyle: 'normal',
    letterSpacing: '0',
    width: 'auto',
    height: 'auto',
    display: 'block',
    margin: '0',
    padding: '0',
    whiteSpace: 'nowrap',
  });

  probeSpan = span;
  return span;
}

function setProbeContent(span, text, fontFamily) {
  span.style.fontFamily = fontFamily;
  span.innerText = text;
}

/**
 * Measures rendered height by laying the text out in the DOM at
 * PROBE_FONT_SIZE and scaling down. Falls back to `fontSize` if the browser
 * reports zero.
 */
function probeLineHeight(text, fontSize, fontFamily) {
  const span = getProbeSpan();
  document.body.appendChild(span);

  setProbeContent(span, text, fontFamily);
  const height = span.offsetHeight;
  setProbeContent(span, '', '');

  return (height / PROBE_FONT_SIZE) * fontSize || fontSize;
}

/**
 * Resolves an icon-font glyph to a code point by reading the `::before`
 * content a CSS class produces. Numbers pass straight through.
 *
 * @param {string|number} iconClass a CSS class name, or an explicit code point
 * @param {string} [containerId] element to attach the probe to; defaults to body
 */
export function resolveIconCodePoint(iconClass, containerId) {
  if (typeof iconClass === 'number' && isInteger(iconClass)) return iconClass;

  const span = getProbeSpan();
  const parent = containerId ? document.getElementById(containerId) : document.body;
  parent.appendChild(span);

  const className = iconClass.replace(/\./g, '');
  if (span.className !== className) span.className = className;

  const content = window.getComputedStyle(span, ':before').getPropertyValue('content');

  span.parentNode?.removeChild(span);
  span.className = '';

  // Quoted content such as `"\f015"` puts the glyph at index 1.
  return content.charCodeAt(1) || content.charCodeAt(0);
}

/* -------------------------------------------------------------- measuring */

/**
 * Width and height of `text`, in pixels, rounded to whole pixels.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {string} text
 * @param {number} fontSize
 * @param {boolean} bold
 * @param {string} fontFamily
 * @param {boolean} [measureHeightFromDom] probe the real height of this exact
 *   string rather than reusing the family's generic line height
 * @returns {{ width: number, height: number }}
 */
export function measureText(context, text, fontSize, bold, fontFamily, measureHeightFromDom) {
  const family = fontFamily || FALLBACK_FONT_FAMILY;
  const cacheKey = `${text}${!!bold}${family}`;
  const scale = (isFiniteNumber(fontSize) ? fontSize : DEFAULT_FONT_SIZE) / REFERENCE_FONT_SIZE;

  if (!lineHeightByFamily[family]) {
    // "|M" spans the full ascender-to-descender range for most fonts.
    lineHeightByFamily[family] = probeLineHeight('|M', REFERENCE_FONT_SIZE, family);
  }

  let size = textSizeCache[cacheKey];

  if (size === undefined) {
    let height = lineHeightByFamily[family];
    let width;

    applyFont(context, REFERENCE_FONT_SIZE, bold, fontFamily);

    if (measureHeightFromDom) height = probeLineHeight(text, REFERENCE_FONT_SIZE, family);

    if (context.webgl) {
      if (containsArabic(text)) {
        height = Math.floor(REFERENCE_FONT_SIZE * ARABIC_LINE_HEIGHT_FACTOR);
      }
      width = measureShapedWidth(context, text, height, REFERENCE_FONT_SIZE, bold, family);
    } else {
      width = context.measureText(text).width;
    }

    size = { width, height };
    textSizeCache[cacheKey] = size;
  }

  return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
}

/**
 * Sums per-grapheme widths. Needed for the WebGL renderer, which draws glyph
 * by glyph and so cannot rely on a single `measureText` call. Bidi-shaped runs
 * are measured in visual order, with Arabic segments measured at their own
 * (reduced) size.
 */
function measureShapedWidth(context, text, arabicFontSize, fontSize, bold, fontFamily) {
  const graphemes = joinGraphemes(splitCodePoints(text));

  if (!containsArabic(text)) {
    return graphemes.reduce((total, grapheme) => total + context.measureText(grapheme).width, 0);
  }

  const visualOrder = resolveBidi(graphemes, text, false).result;

  return visualOrder.reduce((total, character) => {
    applyFont(context, containsArabic(character.text) ? arabicFontSize : fontSize, bold, fontFamily);
    return total + context.measureText(character.text).width;
  }, 0);
}

/**
 * Font size at which the text's bounding-box diagonal fits a circle of radius
 * `fontSize`. Used to shrink labels inside round nodes.
 */
export function fitFontSizeToDiagonal(context, text, fontSize, fontFamily) {
  const { width, height } = measureText(context, text, fontSize, false, fontFamily, true);
  const diagonal = Math.sqrt(width * width + height * height);
  return fontSize - (diagonal - fontSize) / 2;
}

/* --------------------------------------------------------------- wrapping */

/**
 * Wraps by estimating the break position from the current width, then walking
 * the surrounding spaces until the widest fitting break is found. Appends to
 * `lines` in place.
 *
 * @param {string} text
 * @param {string[]} lines           output accumulator
 * @param {number} maxWidth
 * @param {number} textWidth         measured width of `text`
 */
export function wrapTextByEstimate(text, lines, maxWidth, textWidth, context, fontSize, fontFamily) {
  const widthOf = value => measureText(context, value, fontSize, false, fontFamily).width;

  let remaining = text;
  let remainingWidth = textWidth;

  while (remainingWidth > maxWidth) {
    // Proportional guess at how many characters fit on this line.
    const estimate = Math.ceil((remaining.length * maxWidth) / remainingWidth);

    let breakAt = remaining.lastIndexOf(' ', estimate);
    let nextBreakAt = remaining.indexOf(' ', breakAt + 1);
    let candidateWidth = widthOf(remaining.substring(0, breakAt));
    let nextWidth = widthOf(remaining.substring(0, nextBreakAt));

    // Walk left while too wide, right while there is room to spare.
    while (candidateWidth > maxWidth || (nextWidth < maxWidth && nextWidth > 0)) {
      if (candidateWidth > maxWidth) {
        nextBreakAt = breakAt;
        breakAt = remaining.lastIndexOf(' ', nextBreakAt - 1);
      } else {
        breakAt = nextBreakAt;
        nextBreakAt = remaining.indexOf(' ', breakAt + 1);
      }
      candidateWidth = widthOf(remaining.substring(0, breakAt));
      nextWidth = widthOf(remaining.substring(0, nextBreakAt));
    }

    lines.push(remaining.substring(0, breakAt));
    remaining = remaining.substring(breakAt + 1);
    remainingWidth = widthOf(remaining);
  }

  lines.push(remaining);
}

/**
 * Greedy word wrap: adds whole words to a line until the next one would not
 * fit. Long single words are not broken.
 *
 * @returns {string[]} the wrapped lines
 */
export function wrapTextGreedy(text, context, fontSize, fontFamily, bold, maxWidth) {
  const widthOf = value => measureText(context, value, fontSize, bold, fontFamily).width;

  if (widthOf(text) <= maxWidth) return [text];

  const lines = [];
  const words = text.split(/ +/);
  let remaining = text;

  while (widthOf(remaining) > maxWidth && words.length !== 0) {
    const firstWord = words.shift();
    let line = lines.length === 0 ? firstWord.trimEnd() : firstWord.trim();
    let lineWidth = widthOf(firstWord);

    while (lineWidth < maxWidth && words.length !== 0) {
      const nextWord = words.shift();
      const extended = `${line} ${nextWord}`;
      lineWidth = widthOf(extended);

      if (lineWidth < maxWidth) line = extended;
      else words.unshift(nextWord);
    }

    lines.push(line.trimEnd());
    remaining = words.join(' ').trim();
  }

  if (remaining !== '') lines.push(remaining);
  return lines;
}

/* ------------------------------------------------------- container direction */

/** True when the container computes to `direction: rtl`. Cached per element id. */
export function isContainerRtl(container) {
  const id = container.id || 'canvas';

  if (!rtlByContainerId.has(id)) {
    rtlByContainerId.set(id, window.getComputedStyle(container).direction === 'rtl');
  }
  return rtlByContainerId.get(id);
}

export function forgetContainerDirection(containerId) {
  rtlByContainerId.delete(containerId);
}
