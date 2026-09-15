/**
 * Hit testing by colour: identifying what is under a point by reading a hidden "shadow" canvas.
 *
 * Every item is drawn to an off-screen canvas in a **unique flat colour**, so finding what is at a point is a single
 * pixel read followed by a colour-to-id lookup. That is far cheaper than testing the point against every item's
 * geometry, and it is exact for arbitrary shapes.
 *
 * Colours are allocated lazily and cached both ways — id to colour for drawing, colour to id for reading. One extra
 * colour is reserved at construction as the **background**, so an empty pixel is distinguishable from an unallocated
 * one.
 *
 * Refactored from the minified bundle: `zx` -> `createShadowHitTester`.
 */

import { randomColor, rgb, toRgbaChannelsCached } from './color.js';

/** How far the search spirals out from the requested point before giving up. */
const MAX_SEARCH_STEPS = 5;

/** Reported for "nothing there", so callers need not special-case a miss. */
const NOTHING = { webgl: [0, 0, 0, 0], rgb: undefined };

/**
 * A two-way cache of item id to shadow colour.
 *
 * Colours are handed out on first request and never reused, which is what makes the reverse lookup unambiguous.
 * `randomColor` is given the existing colour-to-id map so it can avoid collisions.
 */
export function createShadowColourMap() {
  /** id -> {rgb, webgl} */
  const byId = {};
  /** rgb -> id */
  const byColour = {};

  return {
    /** The colour for an id, allocating one on first use. `NOTHING` for a falsy id. */
    getColour(id) {
      if (!id) return NOTHING;

      let entry = byId[id];
      if (entry) return entry;

      const colour = randomColor(byColour);
      entry = { rgb: colour, webgl: toRgbaChannelsCached(colour, true) };
      byId[id] = entry;
      byColour[colour] = id;

      return entry;
    },

    /** The id a colour was allocated to, or null. */
    getId: colour => byColour[colour] || null,
  };
}

/**
 * Creates the hit tester.
 *
 * LOST DECLARATION (GAPS §1). The artifact's returned object includes `getShadowColourMap: h`, and **`h` is declared
 * nowhere** in the function or the module. Reconstructed as an accessor returning the colour map, which is the only
 * value in scope matching the name and the only thing a caller could want from it — the renderer needs the map to
 * know what colour to draw each item in. Unlike the `X(t, [])` sites there is no dead binding to prove this from:
 * the map is genuinely used internally, so the reconstruction rests on the name alone. Flagged accordingly.
 *
 * @param {CanvasRenderingContext2D} context the shadow canvas to read pixels from
 * @param {{webgl: boolean}} renderMode
 * @param {*} drawState passed through to the renderer when redrawing the shadow canvas
 * @param {{drawShadowCanvas: Function}} [webglRenderer] present only in WebGL mode
 */
export function createShadowHitTester(context, renderMode, drawState, webglRenderer) {
  /** Reserved so an empty pixel reads as "background", not as an unallocated colour. */
  const backgroundColour = randomColor();

  /** Whether the shadow canvas needs redrawing before the next read. */
  let stale = true;

  /** An optional visible copy of the shadow canvas, for debugging. */
  let debugTarget = null;

  const colourMap = createShadowColourMap();

  /**
   * The id at a point, or null.
   *
   * **The canvas is redrawn lazily**, on the first read after being marked stale, so a burst of hit tests in one
   * frame costs one redraw. In WebGL mode the renderer reads the pixel itself and no 2D redraw happens at all.
   *
   * When the exact pixel holds no known colour, the search **steps diagonally outwards** and retries, up to
   * `MAX_SEARCH_STEPS`. That is what makes thin items — a one-pixel link — clickable without pixel-perfect aim.
   * The search is skipped entirely in WebGL mode.
   *
   * PRESERVED DEVIATION (GAPS §5). The direction of the diagonal step is chosen by
   * `x + step > MAX_SEARCH_STEPS && y + step > MAX_SEARCH_STEPS`, comparing **pixel coordinates** against a step
   * count. Those are unrelated quantities, so in practice the condition is true only within five pixels of the
   * canvas origin and the search always steps *outwards* everywhere else. It reads like a confusion between two
   * limits, but there is no residue to reconstruct from, so it stands.
   *
   * @param {number} x
   * @param {number} y
   * @param {{drawShadowCanvas: Function}} renderer
   * @param {number} [step] internal, the current search distance
   * @returns {string|null}
   */
  function test(x, y, renderer, step) {
    let pixel;

    if (renderMode.webgl) {
      pixel = webglRenderer.drawShadowCanvas(Math.floor(x), Math.floor(y));
    } else {
      if (stale) {
        // The debug copy is drawn first so it shows the same frame as the real read.
        if (debugTarget) renderer.drawShadowCanvas(renderMode, drawState);
        renderer.drawShadowCanvas(context, drawState);
        stale = false;
      }
      pixel = context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    }

    const colour = rgb(pixel[0], pixel[1], pixel[2]);

    // The reserved background colour means genuinely nothing there.
    if (colour === backgroundColour) return null;

    const id = colourMap.getId(colour);
    if (id) return id;

    // WebGL reads are authoritative, so there is nothing to search for.
    if (webglRenderer) return null;

    const nextStep = step || 1;
    if (nextStep > MAX_SEARCH_STEPS) return null;

    // See the deviation note: this compares coordinates against a step count.
    return x + nextStep > MAX_SEARCH_STEPS && y + nextStep > MAX_SEARCH_STEPS
      ? test(x - nextStep, y - nextStep, renderer, nextStep + 1)
      : test(x + nextStep, y + nextStep, renderer, nextStep + 1);
  }

  return {
    /** Marks the shadow canvas as needing a redraw before the next read. */
    dirty() { stale = true; },

    /** Sets a visible canvas to mirror the shadow canvas into. */
    debugCanvas(target) { debugTarget = target; },

    /** See the lost-declaration note above. */
    getShadowColourMap: () => colourMap,

    test,
  };
}

export { NOTHING as NOTHING_HIT, MAX_SEARCH_STEPS };
