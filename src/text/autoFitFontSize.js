/**
 * Choosing the largest font size at which a block of text fits a box.
 *
 * Used by auto-sized labels: the caller gives text and a box, and this searches for the biggest size whose
 * wrapped result still fits both dimensions. There is no closed form, because wrapping changes the line count
 * which changes the height — so it is a search, and the search is what this module is.
 *
 * Artifact provenance (18357-18426):
 *
 *   `kw` -> `truncateAndSplitLines`   `Lw` -> `wrapLines`        `Tw` -> `wrapLinesCached`
 *   `Yw` -> `findFittingFontSize`     `Dw` -> `fittingFontSizeCached`
 *   `Ow` -> `clearFontSizeCaches`
 *
 * The three module-level bindings between them are ported too, as private state rather than exports:
 *
 *   `Bw` -> `wrapCache`   `Zw` -> `fitCache`   `Rw` -> `SIZE_PRECISION`
 *
 * Both caches are plain objects reassigned wholesale by `clearFontSizeCaches`, not `Map`s cleared in
 * place. That matters for one reason: the cache keys are user text joined with a separator, so a
 * `Map` would keep every string alive until cleared while a discarded object can be collected as a
 * whole. Kept as the artifact has it.
 */

import { measureText, wrapTextGreedy } from '../chart/textMeasurement.js';
import { STYLE } from '../core/constants.js';

/**
 * Extra vertical space per line, as a fraction of the font size.
 *
 * Artifact `U` from line 213, already named in `constants.js`. So a line occupies `size * 1.08`, and the height
 * test multiplies that by the line count.
 */
const LINE_SPACING_FACTOR = STYLE.textPaddingFactor;

/**
 * The search stops refining once the interval is narrower than this, in points.
 *
 * It is also the floor for the halving phase: a size below 0.05pt is not worth pursuing, and continuing would
 * loop until the iteration cap for no benefit.
 *
 * Both comparisons against it are `>` rather than `>=`, and both are **inert either way** — a step or size
 * landing exactly on 0.05 does not arise from repeated halving of the sizes callers pass. Verified by mutation
 * over a 4,000-case sweep; noted so neither is mistaken for a live boundary.
 */
const SIZE_PRECISION = 0.05;

/** Separator for cache keys. The library's sub-id separator, reused here as a field delimiter. */
const KEY_SEPARATOR = '✄';

/** How many characters a truncated label loses to the ellipsis. */
const ELLIPSIS_LENGTH = 3;

/**
 * Truncates text to a maximum length and splits it into lines.
 *
 * Truncation applies only to nodes and links, only when a maximum is configured, and only when the text
 * actually exceeds it. The `exemptId` escape lets one item — in practice the one being edited or hovered — show
 * its full text while every other item is truncated.
 *
 * Length is measured with `unicodeAwareLength` rather than `String.length`, so an astral character counts once
 * rather than twice and a truncation boundary never lands between surrogates.
 *
 * Empty or absent text returns `['']` rather than `[]`, so callers always have a line to measure — an empty
 * array would make the height test trivially pass at any size.
 *
 * @param {{type: string, id: string}} item
 * @param {string} text
 * @param {number} [maxLength]
 * @param {string} [exemptId] an item allowed to exceed the maximum
 * @param {object} unicode supplies `unicodeAwareLength` and `unicodeAwareTruncate`
 * @returns {string[]}
 */
export function truncateAndSplitLines(item, text, maxLength, exemptId, unicode) {
  if (!text) return [''];

  let content = text;

  const isTruncatable = item.type === 'node' || item.type === 'link';
  const isExempt = Boolean(exemptId) && exemptId === item.id;

  if (maxLength && isTruncatable && !isExempt
    && unicode.unicodeAwareLength(content) > maxLength) {
    content = `${unicode.unicodeAwareTruncate(content, maxLength - ELLIPSIS_LENGTH)}...`;
  }

  // Every newline convention, so text pasted from any platform splits correctly.
  return content.split(/\r\n|\r|\n/);
}

/**
 * Wraps each line to a maximum width, flattening the result.
 *
 * Returns the input untouched for any wrap mode other than `'normal'` — the other modes either clip or scroll,
 * and in both cases the caller wants the original line structure.
 *
 * @param {string[]} lines
 * @param {object} context a 2D context, for measurement
 * @param {number} fontSize
 * @param {boolean} bold
 * @param {string} fontFamily
 * @param {string} wrapMode
 * @param {number} maxWidth
 * @returns {string[]}
 */
export function wrapLines(lines, context, fontSize, bold, fontFamily, wrapMode, maxWidth) {
  if (wrapMode !== 'normal') return lines;

  const wrapped = [];
  lines.forEach(line => {
    wrapTextGreedy(line, context, fontSize, fontFamily, bold, maxWidth).forEach(part => {
      wrapped.push(part);
    });
  });
  return wrapped;
}

/** Wrap results, keyed on everything that affects them. Cleared by `clearFontSizeCaches`. */
let wrapCache = {};

/**
 * Memoised `wrapLines`.
 *
 * The cache matters because the size search calls this on every iteration — up to a hundred times for one
 * label — and wrapping measures every word.
 *
 * The key includes `round(maxWidth / fontSize * 1e5)` rather than the two values separately. That is
 * deliberate: wrapping depends only on the **ratio** of available width to font size, so a label at size 10 in
 * a 100-wide box wraps identically to one at size 20 in a 200-wide box, and one cache entry serves both. The
 * `1e5` rounding keeps floating-point noise from splitting entries that should share.
 *
 * @returns {string[]}
 */
export function wrapLinesCached(lines, context, fontSize, bold, fontFamily, wrapMode, maxWidth) {
  const key = [
    Math.round((maxWidth / fontSize) * 1e5),
    lines.join('\n'),
    fontFamily,
    bold,
    wrapMode ?? 'initial',
  ].join(KEY_SEPARATOR);

  // `!= null` rather than a truthiness test. Inert here, since a wrap result is always an array and every
  // array is truthy — but it is the correct test, and `fitCache` below stores numbers where 0 is a real value.
  if (wrapCache[key] != null) return wrapCache[key];

  const wrapped = wrapLines(lines, context, fontSize, bold, fontFamily, wrapMode, maxWidth);
  wrapCache[key] = wrapped;
  return wrapped;
}

/**
 * The largest font size at which the text fits the box.
 *
 * Three phases:
 *
 * 1. **Bracket.** Starting from the caller's size, either double until it stops fitting or halve until it
 *    starts, giving a known-good lower bound and known-bad upper bound. Which direction is taken depends on
 *    whether the initial size already fits, so a good initial guess costs almost nothing.
 * 2. **Clamp** the current size into the bracket, since the loop that found it overshot by one step.
 * 3. **Bisect** until the interval is narrower than `SIZE_PRECISION`.
 *
 * The final `if (!fits()) size -= step` corrects the last bisection step: the loop may exit having just moved
 * up into a size that does not fit, and the caller needs a size that does.
 *
 * `iterationCap` guards every loop. Without it a degenerate box — zero height, or text that cannot fit at any
 * size — would spin: the halving phase has a size floor but the doubling phase relies on the cap and on the
 * `Number.isFinite` test, which catches a size that has grown to `Infinity`.
 *
 * A non-finite result falls back to the last known-good size rather than propagating `Infinity` into layout.
 * That fallback, and the `Number.isFinite(size)` guard on the doubling loop, are both **defensive rather than
 * live**: with `knownBad` initialised to `height` the size is clamped below the box height on every path, so
 * neither can fire for any finite box. Removing either is an equivalent mutant across a 4,000-case sweep. Kept
 * as the artifact has them — a caller passing a non-finite box would reach them.
 *
 * ---------------------------------------------------------------------------------------------
 * TWO RECONSTRUCTIONS in the fit test
 *
 *     const l = Math.max(...s.map(t => wi(o, s, c, i, r || r).width));
 *
 * - The callback **ignores its parameter** and passes `s`, the whole line array, to a function that measures a
 *   single string. Every line therefore reports the same meaningless width. Repaired to measure each line —
 *   the "callback naming the collection instead of the element" corruption.
 * - `r || r` is a tautology: whatever the original second operand was, it is lost. Ported as plain `r`, which
 *   is behaviourally identical to the artifact **and** correct, because `measureText` already defaults a
 *   missing family to the fallback internally. So nothing turns on the lost operand.
 * ---------------------------------------------------------------------------------------------
 *
 * @param {string[]} lines
 * @param {{width: number, height: number}} box
 * @param {object} context
 * @param {{bold: boolean, family: string}} font
 * @param {number} initialSize
 * @param {string} wrapMode
 * @param {number} [iterationCap]
 * @returns {number} the fitting font size
 */
export function findFittingFontSize(
  lines, { width, height }, context, { bold, family }, initialSize, wrapMode, iterationCap = 50,
) {
  let size = initialSize;
  /** Largest size known to fit. */
  let knownGood = 0;
  /** Smallest size known not to fit. */
  let knownBad = height;
  let iterations = 0;

  const fits = () => {
    const wrapped = wrapLinesCached(lines, context, size, bold, family, wrapMode, width);

    // RECONSTRUCTION: measure each line, not the array.
    const widest = Math.max(...wrapped.map(line => measureText(context, line, size, bold, family).width));

    const totalHeight = wrapped.length * (size * (1 + LINE_SPACING_FACTOR));
    return totalHeight <= height && widest <= width;
  };

  if (fits()) {
    do {
      knownGood = size;
      size *= 2;
      iterations += 1;
    } while (iterations < iterationCap && fits() && Number.isFinite(size));
  } else {
    do {
      knownBad = size;
      size /= 2;
      iterations += 1;
    } while (iterations < iterationCap && !fits() && size > SIZE_PRECISION);
  }

  // The bracketing loop overshoots by one step; pull the size back inside the bracket.
  size = Math.max(knownGood, Math.min(knownBad, size));

  if (iterations < iterationCap) {
    let step;
    do {
      if (fits()) {
        step = (knownBad - size) / 2;
        knownGood = size;
        size += step;
      } else {
        step = (size - knownGood) / 2;
        knownBad = size;
        size -= step;
      }
      iterations += 1;
    } while (iterations < iterationCap && step > SIZE_PRECISION);

    // The loop may have just stepped up into a size that does not fit.
    if (!fits()) size -= step;
  }

  return Number.isFinite(size) ? size : knownGood;
}

/** Fitted sizes, keyed on the inputs that determine them. */
let fitCache = {};

/**
 * Memoised `findFittingFontSize`.
 *
 * Unlike the wrap cache this keys on **absolute** width and height rather than a ratio, because the answer is
 * an absolute size — a box twice as large fits a different size, not the same one.
 *
 * Note the initial size is deliberately **not** part of the key: it only affects how quickly the search
 * converges, not what it converges to, so two callers starting from different guesses should share an entry.
 *
 * @returns {number}
 */
export function fittingFontSizeCached(lines, box, context, font, initialSize, wrapMode, iterationCap = 50) {
  const key = [
    Math.round(1e5 * box.width),
    Math.round(1e5 * box.height),
    lines.join('\n'),
    font.family,
    font.bold,
    wrapMode,
  ].join(KEY_SEPARATOR);

  // `!= null` matters more here than in the wrap cache: a box nothing fits caches a size of **0**, and a
  // truthiness test would recompute it on every call. Pinned by test.
  if (fitCache[key] != null) return fitCache[key];

  const fitted = findFittingFontSize(lines, box, context, font, initialSize, wrapMode, iterationCap);
  fitCache[key] = fitted;
  return fitted;
}

/**
 * Empties both caches.
 *
 * Necessary because they are keyed on text and font but not on the **context** — a font-face load or a change
 * of device pixel ratio alters measurements without changing any key, so the caches have to be dropped
 * wholesale when that happens.
 */
export function clearFontSizeCaches() {
  fitCache = {};
  wrapCache = {};
}
