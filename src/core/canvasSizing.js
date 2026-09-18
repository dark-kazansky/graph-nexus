/**
 * Container resolution and canvas sizing for high-DPI displays, plus the
 * zoom-to-detail curve used to pick rendering quality.
 *
 * Refactored from the minified bundle:
 *   nd -> firstNumberIn   od -> sizeCanvasToContainer   ad -> resolveContainer
 *   id -> rampAt          sd -> detailForScale
 */

import { clearAppliedFont } from '../chart/textMeasurement.js';

/** Any run of digits and dots, i.e. a CSS length with its unit ignored. */
const NUMBER_PATTERN = /[\d.]+/g;

/**
 * The first number in a CSS length, rounded, or null.
 *
 * The unit is discarded rather than converted, so this is only meaningful for
 * computed styles, which the browser has already resolved to pixels.
 *
 * Two consequences of matching `[\d.]+` and rounding, both pinned by tests: a leading
 * minus sign is **dropped**, so `'-5px'` reads as 5; and a sub-half value rounds to 0,
 * so `'0.4rem'` reads as 0, which every caller then treats as falsy. Neither matters for
 * the computed pixel lengths this is used on, where values are non-negative and rarely
 * fractional.
 */
export function firstNumberIn(cssLength) {
  if (!cssLength) return null;
  const matches = cssLength.match(NUMBER_PATTERN);
  if (!(matches && matches.length)) return null;
  return Math.round(matches.map(Number)[0]);
}

/**
 * Sizes a canvas so one CSS pixel maps to one device pixel.
 *
 * The backing store is `devicePixelRatio` times the CSS size, and the context is
 * scaled to match, so drawing code can keep working in CSS pixels and still get a
 * sharp result on a retina display.
 *
 * When `fillContainer` is set the canvas is stretched to its parent and the CSS
 * size is read back from the computed style. The difference between `clientWidth`
 * and the canvas's own `width` attribute is the element's padding and border,
 * which is subtracted so the drawing area — not the box — ends up the right size.
 *
 * The font cache is cleared at the end: scaling the context invalidates the
 * measurements taken under the previous scale.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {boolean} skipScale leave the context untransformed, for callers that
 *   apply their own transform
 * @param {boolean} fillContainer size from the parent rather than the attributes
 */
export function sizeCanvasToContainer(canvas, context, skipScale, fillContainer) {
  const pixelRatio = window.devicePixelRatio;
  let cssWidth = canvas.width;
  let cssHeight = canvas.height;

  if (fillContainer) {
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    // Inline canvases sit on the text baseline, which leaves a few stray pixels
    // below them and makes the container taller than the canvas.
    canvas.style.display = 'block';

    const computed = window.getComputedStyle(canvas);
    const horizontalChrome = Math.round(canvas.clientWidth - cssWidth);
    const verticalChrome = Math.round(canvas.clientHeight - cssHeight);
    const styledWidth = firstNumberIn(computed.width);
    const styledHeight = firstNumberIn(computed.height);

    if (styledWidth) cssWidth = styledWidth - horizontalChrome;
    if (styledHeight) cssHeight = styledHeight - verticalChrome;
  }

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.round(cssWidth * pixelRatio);
  canvas.height = Math.round(cssHeight * pixelRatio);

  if (!skipScale) context.scale(pixelRatio, pixelRatio);

  clearAppliedFont();
}

/**
 * Resolves a container argument to an element.
 *
 * @param {string|HTMLElement} [container] an element id or the element itself
 * @returns {HTMLElement|null} null when nothing was supplied
 * @throws {Error} if an id matches nothing, or the value is not an element
 */
export function resolveContainer(container) {
  if (!container) return null;

  if (typeof container === 'string') {
    const found = document.getElementById(container);
    if (!found) throw new Error(`container element not found with id: ${container}`);
    return found;
  }

  // `parentNode` is the cheapest property that every DOM node has and no plain
  // object does, so it doubles as the element test.
  if (typeof container !== 'object' || !container || container.parentNode === undefined) {
    throw new Error('container must be valid DOM element or element id');
  }

  return container;
}

/**
 * Where `value` sits between `from` and `to`, clamped to 0..1.
 *
 * The span is floored at a small epsilon so a degenerate or inverted range cannot
 * divide by zero.
 *
 * DOCUMENTATION CORRECTION: an earlier pass claimed a degenerate range "returns 1".
 * It does not, unconditionally -- `above` is `max(value - from, 0)`, so when
 * `from === to` the result is **0** for `value <= from` and 1 only for `value > from`.
 * An inverted range (`to < from`) behaves the same way, since the epsilon floor makes
 * the span positive and the numerator does all the work. Verified in
 * `core-canvas-sizing.mjs`.
 */
export function rampAt(from, to, value) {
  const above = Math.max(value - from, 0);
  const span = Math.max(0.0001, to - from);
  return Math.min(1, above / span);
}

/** Zoom breakpoints, and the detail level each one reaches. */
const DETAIL_STOPS = [
  { from: 0.01, to: 0.08, low: 0.2, high: 0.4 },
  { from: 0.08, to: 0.15, low: 0.4, high: 0.75 },
  { from: 0.15, to: 0.2, low: 0.75, high: 1 },
];

/**
 * Rendering detail for a given zoom scale, from 0.2 to 1.
 *
 * A piecewise linear ramp over three bands, so detail rises smoothly as the user
 * zooms in and there is no visible jump at a breakpoint. Above 0.2 it saturates at
 * full detail; far enough out it bottoms out at 0.2, since more detail than that
 * would not be distinguishable at that size.
 *
 * The bands are not evenly spaced but the top two share an identical slope:
 * 0.35 over 0.07 and 0.25 over 0.05 both come to 5 detail units per unit of scale.
 * Only the bottom band, below a scale of 0.08, is shallower at about 2.9 — at that
 * distance extra detail buys nothing visible, so the curve flattens off.
 */
export function detailForScale(scale) {
  // Walk from the top so the highest matching band wins, matching the original
  // chain of `scale > breakpoint` tests.
  for (let at = DETAIL_STOPS.length - 1; at >= 0; at--) {
    const stop = DETAIL_STOPS[at];
    // The lowest band is the fallback, so it takes anything left over.
    if (scale > stop.from || at === 0) {
      const t = rampAt(stop.from, stop.to, scale);
      return stop.low * (1 - t) + stop.high * t;
    }
  }
  // UNREACHABLE. The loop's last iteration has `at === 0`, which the condition accepts
  // unconditionally, so it always returns from inside. Kept because removing it would leave
  // a function with no terminal return, and because it states the intended floor. Note it is
  // also the same value the fallback band produces for any scale at or below 0.01, which is
  // why deleting the `|| at === 0` clause is an equivalent mutation rather than a bug.
  return DETAIL_STOPS[0].low;
}
