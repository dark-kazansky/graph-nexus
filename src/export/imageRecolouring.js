/**
 * Recolouring bundled images to match the chart's control colour.
 *
 * The navigation and overview controls ship as images drawn in the library's own brand blue. When a
 * chart is configured with a different control colour — or switched to dark mode — those images have
 * to follow, and there is no vector source to re-render from. So the pixels are recoloured directly:
 * every pixel whose **hue** matches the brand colour is rewritten to the target hue, keeping its own
 * lightness so that anti-aliased edges and shading survive.
 *
 * Working in HSL is what makes that possible. A naive RGB substitution would flatten every shade of
 * the brand colour to one value and destroy the anti-aliasing; replacing hue and saturation while
 * preserving lightness keeps the image's shape intact and only shifts its colour.
 *
 * Artifact provenance: `uv` -> `createImageRecolourer`, `dv` -> `createDebugCanvas`.
 *
 * ---------------------------------------------------------------------------------------------
 * TWO DECODER RECONSTRUCTIONS, WHICH CORROBORATE EACH OTHER
 *
 * Both calls to `hslToRgb` in this function were damaged identically:
 *
 *     return Tn("arrange", "createLink", t[2]);          // in setColour
 *     const s = Tn("arrange", "createLink", i);          // in colouriseImage
 *
 * `"arrange"` and `"createLink"` are `e[0]` and `e[1]` from the decoder table (GAPS section 2), and
 * in both cases a local named `e` holds a three-element HSL array. So both are `hslToRgb(e[0], e[1],
 * lightness)` — the **target** colour's hue and saturation, applied at some other lightness.
 *
 * That the same repair falls out of both sites independently is the corroboration. It also makes
 * each function meaningful in a way the alternative does not: had the array been `t` (the reference
 * colour) rather than `e` (the target), `setColour` would return the reference colour it was just
 * given, and `colouriseImage` would repaint brand-coloured pixels brand-coloured. Only the `e`
 * reading does any work.
 * ---------------------------------------------------------------------------------------------
 */

import { NAMED_COLORS, parseColorChannels, rgbToHsl, hslToRgb } from '../core/color.js';

/**
 * How close a pixel's hue must be to the reference hue to be recoloured.
 *
 * Hue is normalised to 0..1 here, so this is a tolerance of about 7 degrees. Tight enough that other
 * coloured content in an image is left alone, loose enough to catch the compression artefacts around
 * an edge drawn in the brand colour.
 */
const HUE_MATCH_TOLERANCE = 0.02;

/** Bytes per pixel in a canvas `ImageData` buffer: R, G, B, A. */
const BYTES_PER_PIXEL = 4;

/**
 * Creates a canvas for inspecting WebGL texture banks during development.
 *
 * Attaches to (or detaches from) the document body by a deterministic id, so repeated calls replace
 * the previous canvas rather than accumulating them. Not part of normal rendering — `show` is driven
 * by a debug option.
 *
 * @param {number} size canvas width and height, in pixels
 * @param {number} bankIndex which texture bank this canvas shows
 * @param {boolean} show attach it, or remove any existing one
 * @param {string} kind label distinguishing texture families, e.g. `'Image'`
 * @returns {CanvasRenderingContext2D} a 2D context, whether or not the canvas was attached
 */
export function createDebugCanvas(size, bankIndex, show, kind) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  canvas.id = `webglDebug${kind}Canvas${bankIndex}`;
  canvas.width = size;
  canvas.height = size;

  const existing = document.getElementById(canvas.id);
  const body = document.getElementsByTagName('body')[0];

  if (show) {
    if (existing) existing.parentNode.replaceChild(canvas, existing);
    else body.appendChild(canvas);
  } else if (existing) {
    body.removeChild(existing);
  }

  // The context is returned regardless: callers draw into it to build the texture even when the
  // canvas is not on screen.
  return context;
}

/**
 * Builds a recolourer for the bundled control images.
 *
 * Stateful because the reference and target colours are set once — when the chart's control colour is
 * configured — and then applied to many images.
 *
 * @returns {{setColour: Function, colouriseImage: Function}}
 */
export function createImageRecolourer() {
  /** HSL of the colour being replaced: the brand blue, or the dark-mode equivalent. */
  let referenceHsl;
  /** HSL of the colour to replace it with. */
  let targetHsl;
  /** Whether dark mode is in effect; see `colouriseImage` for why it changes the lightness rule. */
  let isDarkMode = false;

  /**
   * Sets the colour bundled images should be recoloured to.
   *
   * In dark mode the reference is the dark-mode default rather than the brand blue, because the
   * dark-mode assets are drawn in that colour. Passing no target means "use the reference", i.e.
   * leave the images as they were drawn.
   *
   * @param {string} [colour] the desired control colour
   * @param {boolean} [darkMode]
   * @returns {number[]} the resolved colour as `[r, g, b]` channels, not a CSS string
   */
  function setColour(colour, darkMode = false) {
    const reference = darkMode ? NAMED_COLORS.darkmodedefault : NAMED_COLORS.ci;

    const referenceChannels = parseColorChannels(reference);
    referenceHsl = rgbToHsl(referenceChannels[0], referenceChannels[1], referenceChannels[2]);
    isDarkMode = darkMode;

    const targetChannels = parseColorChannels(colour || reference);
    targetHsl = rgbToHsl(targetChannels[0], targetChannels[1], targetChannels[2]);

    // RECONSTRUCTION — see the header. The target's hue and saturation at the reference's lightness,
    // which is the same rule `colouriseImage` applies per pixel.
    return hslToRgb(targetHsl[0], targetHsl[1], referenceHsl[2]);
  }

  /**
   * Returns a canvas holding a recoloured copy of an image.
   *
   * Draws the image, walks the pixel buffer, and rewrites every pixel whose hue is within tolerance
   * of the reference hue. A copy is made rather than mutating the source because the same image is
   * recoloured again whenever the control colour changes.
   *
   * The lightness rule differs by mode, and the asymmetry is deliberate. In light mode each pixel
   * keeps **its own** lightness, so shading and anti-aliasing are preserved. In dark mode every
   * matched pixel takes the **reference** lightness instead, flattening them to a single tone —
   * dark-mode assets are drawn flat, and preserving per-pixel lightness there would carry over
   * light-mode shading that no longer suits the background.
   *
   * The image is drawn scaled to the descriptor's dimensions, so a descriptor may resize as well as
   * recolour.
   *
   * @param {{im: CanvasImageSource, width: number, height: number}} descriptor
   * @returns {HTMLCanvasElement} a canvas containing the recoloured image
   */
  function colouriseImage(descriptor) {
    const canvas = document.createElement('canvas');
    canvas.width = descriptor.width;
    canvas.height = descriptor.height;

    const context = canvas.getContext('2d');
    context.clearRect(0, 0, descriptor.width, descriptor.height);
    context.drawImage(descriptor.im, 0, 0, descriptor.width, descriptor.height);

    const imageData = context.getImageData(0, 0, descriptor.width, descriptor.height);
    const pixels = imageData.data;

    for (let offset = 0; offset < pixels.length; offset += BYTES_PER_PIXEL) {
      const pixelHsl = rgbToHsl(pixels[offset], pixels[offset + 1], pixels[offset + 2]);

      if (Math.abs(pixelHsl[0] - referenceHsl[0]) >= HUE_MATCH_TOLERANCE) continue;

      const lightness = isDarkMode ? referenceHsl[2] : pixelHsl[2];

      // RECONSTRUCTION — see the header. Same rule as `setColour`.
      const recoloured = hslToRgb(targetHsl[0], targetHsl[1], lightness);

      // Alpha at `offset + 3` is deliberately untouched: transparency must survive recolouring.
      imageData.data[offset] = recoloured[0];
      imageData.data[offset + 1] = recoloured[1];
      imageData.data[offset + 2] = recoloured[2];
    }

    context.putImageData(imageData, 0, 0);
    return canvas;
  }

  return { colouriseImage, setColour };
}
