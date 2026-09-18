/**
 * Preparing an export: the background, and format-specific option handling.
 *
 * Artifact provenance (17746-17792):
 *
 *   `SA` -> `drawExportBackground`   `YA` -> `applyFormatOptions`
 */

import { toArray } from '../chart/coreUtils.js';
import { toColorAndOpacity } from '../core/color.js';

/** Formats that render text through a font rather than rasterising it, so they can embed fonts. */
const FONT_CAPABLE_FORMATS = /^(pdf|svg|test)$/;

/**
 * Paints the export's background: a vertical gradient if one was configured, otherwise a flat colour.
 *
 * The gradient is used **only when there are at least two stops and no explicit `backColour`**. A single stop
 * is not a gradient, and an explicit background colour is treated as an override — which is why the flat
 * branch is the fallback rather than the gradient being layered under it.
 *
 * The gradient runs top to bottom (`start.y = 0`, `end.y = height`) with x fixed, so it is always vertical
 * regardless of the chart's aspect.
 *
 * `'white'` rather than transparent when nothing is configured: an exported image with no background reads as
 * black in most viewers, which is worse than assuming white.
 *
 * ---------------------------------------------------------------------------------------------
 * THREE RECONSTRUCTIONS IN ONE EXPRESSION
 *
 * The artifact reads:
 *
 *     r = n.gradient.stops.sort((t, e) => n.gradient.r - e.r)
 *                         .map(t => ({offset: n.gradient.r, ...Fn(n.gradient.c)}))
 *
 * Every reference to the element has been replaced by one to the **collection**, three times over — the
 * "callback naming the collection instead of the element" corruption that `audit:substitutions` reports:
 *
 *   - `sort((t, e) => n.gradient.r - e.r)` compares the gradient object's `r` (undefined) against each
 *     element's, so the comparator returns `NaN` and the sort order is unspecified.
 *   - `offset: n.gradient.r` gives every stop the same undefined offset.
 *   - `Fn(n.gradient.c)` gives every stop the same colour, making the gradient flat.
 *
 * Repaired to `a.r - b.r`, `stop.r` and `stop.c`. Each repair is forced by the surrounding code: a comparator
 * must compare two elements, `offset` is consumed as a per-stop position, and a gradient with one colour is
 * not a gradient.
 * ---------------------------------------------------------------------------------------------
 *
 * @param {object} renderer the export renderer, supplying `drawPrimitive`
 * @param {{width: number, height: number}} size
 * @param {object} options chart options: `gradient`, `backColour`
 * @param {object} primitiveTypes supplies `rect`
 */
export function drawExportBackground(renderer, size, options, primitiveTypes) {
  let stops = [];

  if (options.gradient?.stops) {
    stops = options.gradient.stops
      .sort((a, b) => a.r - b.r)
      .map(stop => ({ offset: stop.r, ...toColorAndOpacity(stop.c) }));
  }

  const box = {
    type: primitiveTypes.rect,
    x1: 0,
    y1: 0,
    x2: size.width,
    y2: size.height,
    stroke: undefined,
  };

  if (stops.length > 1 && !options.backColour) {
    renderer.drawPrimitive({
      ...box,
      fill: {
        type: 'gradient',
        direction: { start: { x: 0, y: 0 }, end: { x: 0, y: size.height } },
        stops,
      },
    });
    return;
  }

  renderer.drawPrimitive({
    ...box,
    fill: { type: 'solid', ...toColorAndOpacity(options.backColour ?? 'white') },
  });
}

/**
 * Copies format-specific options onto the export request.
 *
 * Fonts are only meaningful for the formats that render text through a font — PDF, SVG and the diagnostic JSON.
 * A raster export has already rasterised its text, so an embedded font would be dead weight.
 *
 * The font dictionary is **filtered rather than validated**: each family's entries are normalised to an array
 * and only those with a string `src` are kept. A malformed entry is dropped silently, because a font that
 * cannot be fetched should not fail an export that would otherwise succeed — the missing-font warnings cover
 * it instead.
 *
 * `noAdaptive` is set for these formats because adaptive rendering degrades detail at low zoom, which is right
 * for an interactive canvas and wrong for a document meant to be examined.
 *
 * @param {object} request mutated: `fonts`, `noAdaptive`, `heading`
 * @param {object} options the caller's export options
 */
export function applyFormatOptions(request, options) {
  if (FONT_CAPABLE_FORMATS.test(options.type)) {
    const { fonts } = options;

    const isPlainObject = typeof fonts === 'object' && fonts !== null
      && !(fonts instanceof Date) && !Array.isArray(fonts);

    if (fonts && isPlainObject) {
      const filtered = {};
      Object.keys(fonts).forEach(family => {
        const faces = toArray(fonts[family]);
        filtered[family] = [];
        faces.forEach(face => {
          if (typeof face.src === 'string') filtered[family].push(face);
        });
      });
      request.fonts = filtered;
    }

    request.noAdaptive = true;
  }

  if (options.type === 'pdf') request.heading = options.heading;
}
