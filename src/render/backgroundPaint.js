/**
 * Painting the chart background, either onto the canvas or as a CSS background on the
 * canvas element.
 *
 * The CSS route exists because a static background does not need to be repainted every
 * frame — handing it to the browser as `style.background` lets the compositor keep it,
 * and leaves the canvas itself transparent. The canvas route is used when the background
 * has to be part of the pixels, as in an export.
 *
 * Refactored from the minified bundle:
 *   wh -> paintBackgroundColour   Mh -> paintBackgroundGradient   Ih -> applyCssGradient
 */

import { applyOpacity } from '../core/color.js';

/** The element a context's background belongs on: the WebGL canvas when there is one. */
function backgroundElementFor(target) {
  return target.webgl ? target.webglCanvas : target.canvas;
}

/**
 * Sets a CSS `linear-gradient` background on an element.
 *
 * Stops are `{r, c}` — a ratio in 0..1 and a colour — and become percentages. The gradient
 * runs top to bottom, matching the canvas path's `createLinearGradient(0, 0, 0, height)`.
 *
 * @param {HTMLElement} element
 * @param {Array<{r: number, c: string}>} stops
 * @param {number} opacity applied to every stop
 */
export function applyCssGradient(element, stops, opacity) {
  let css = 'linear-gradient(';
  for (let at = 0, count = stops.length; at < count; at++) {
    const stop = stops[at];
    css += applyOpacity(stop.c, opacity);
    css += ` ${100 * stop.r}%`;
    if (at + 1 < count) css += ',';
  }
  css += ')';
  element.style.background = css;
}

/**
 * Paints a flat background colour.
 *
 * The CSS route has no flat-fill form, so a solid colour is expressed as a two-stop
 * gradient with the same colour at both ends.
 *
 * PRESERVED DEFECT (GAPS.md §5): on the CSS route the opacity is applied **twice**. This
 * function folds it into the colour up front, then passes both that colour and the raw
 * opacity to `applyCssGradient`, which applies it again. A background at 50% opacity
 * therefore renders at 25%. `paintBackgroundGradient` beside it does this correctly — it
 * passes its stops through untouched and lets `applyCssGradient` apply the opacity once —
 * so the two siblings disagree. Preserved: correcting it would visibly change output.
 *
 * @param {boolean} paintOnCanvas true to fill the context, false for the CSS route
 */
export function paintBackgroundColour(target, colour, opacity, width, height, paintOnCanvas) {
  const faded = applyOpacity(colour, opacity);

  if (paintOnCanvas) {
    target.fillStyle = faded;
    target.fillRect(0, 0, width, height);
    return;
  }

  applyCssGradient(
    backgroundElementFor(target),
    [
      { r: 0, c: faded },
      { r: 1, c: faded },
    ],
    opacity
  );
}

/**
 * Paints a gradient background, top to bottom.
 *
 * A missing or empty stop list paints nothing at all, leaving whatever is already there.
 *
 * @param {Array<{r: number, c: string}>|undefined} stops
 * @param {boolean} paintOnCanvas true to fill the context, false for the CSS route
 */
export function paintBackgroundGradient(target, stops, opacity, width, height, paintOnCanvas) {
  if (!stops) return;

  if (paintOnCanvas) {
    const gradient = target.createLinearGradient(0, 0, 0, height);
    for (let at = 0; at < stops.length; at++) {
      gradient.addColorStop(stops[at].r, applyOpacity(stops[at].c, opacity));
    }
    target.fillStyle = gradient;
    target.fillRect(0, 0, width, height);
    return;
  }

  applyCssGradient(backgroundElementFor(target), stops, opacity);
}
