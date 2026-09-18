/**
 * Text, images and glyph icons in the exported SVG.
 *
 * These are the primitives SVG cannot express directly the way canvas can, so each involves a decision
 * about what to substitute.
 *
 * Artifact provenance (16608-16790):
 *
 *   `a` -> `cutOutClipPath`     `u` -> `addLinearGradient`   `I` -> `imageBoxAttributes`
 *   `S` -> `positionAttributes` `k` -> `appendImage`         `C` -> `fontIconAsImage`
 *   `L` -> `appendText`         `M` -> `appendTriangle`
 */

import { quoteIfNeeded } from '../chart/coreUtils.js';
import { FALLBACK_FONT_FAMILY } from '../chart/textMeasurement.js';
import { toDataUri } from '../core/imageRecords.js';
import { MISSING_IMAGE_PNG } from './imageStore.js';
import { createSvgElement, SVG_NAMESPACE, WEB_SAFE_FONT_FAMILIES } from '../core/svgElements.js';
import { rotationTransform, fillAttributes, outlineAttributes } from '../core/svgShapes.js';

/** Id of the shared circular clip path, referenced by every cut-out image. */
export const CUT_OUT_CLIP_PATH_ID = 'cut-out-clip-path';

/**
 * Rasterisation budget for a font icon, and the ratio between the glyph box and its font size.
 *
 * A glyph is drawn at 1.5x its nominal size and the canvas is at least 128px square, so a small icon is
 * still rasterised large enough not to look soft when the SVG is scaled up.
 */
const ICON_SIZE_RATIO = 1.5;
const ICON_MIN_CANVAS = 128;

/** Below this size, images are rasterised at a fixed budget rather than a fixed multiple. */
const SMALL_IMAGE_THRESHOLD = 64;
const SMALL_IMAGE_BUDGET = 128;
const NORMAL_IMAGE_SCALE = 2;

/** Control characters, which are invalid in XML content and would make the SVG unparseable. */
const CONTROL_CHARACTERS = /([\u0000-\u001f\u007f-\u009f])/g;

/**
 * The circular clip path used by cut-out (circular) images.
 *
 * Defined once in the document's `<defs>` and referenced by id, rather than per image. `clipPathUnits:
 * 'objectBoundingBox'` is what makes one definition serve every size: the ellipse is expressed in
 * fractions of whatever it clips, so a 0.5-radius circle centred at 0.5,0.5 is always the inscribed
 * circle.
 *
 * @returns {Element}
 */
export function cutOutClipPath() {
  const clipPath = createSvgElement('clipPath', {
    id: CUT_OUT_CLIP_PATH_ID,
    clipPathUnits: 'objectBoundingBox',
  });
  const ellipse = createSvgElement('ellipse', {
    cx: '0.5', cy: '0.5', rx: '0.5', ry: '0.5',
  });
  clipPath.appendChild(ellipse);
  return clipPath;
}

/**
 * Registers a linear gradient in `<defs>` and returns its id.
 *
 * `gradientUnits: 'userSpaceOnUse'` means the direction is given in chart coordinates rather than as
 * fractions of the shape — necessary because a gradient may span several primitives and must stay aligned
 * across them.
 *
 * Stops are **sorted by offset** before emitting. SVG requires ascending offsets and renders
 * unpredictably otherwise, and nothing upstream guarantees the order.
 *
 * @param {Element} defs
 * @param {object} gradient
 * @param {number} sequence unique number for the id
 * @returns {string} the gradient's id
 */
export function addLinearGradient(defs, gradient, sequence) {
  const id = `gradient${sequence}`;

  const element = createSvgElement('linearGradient', {
    id,
    gradientUnits: 'userSpaceOnUse',
    x1: `${gradient.direction.start.x}`,
    y1: `${gradient.direction.start.y}`,
    x2: `${gradient.direction.end.x}`,
    y2: `${gradient.direction.end.y}`,
  });

  gradient.stops
    .sort((a, b) => a.offset - b.offset)
    .forEach(stop => {
      element.appendChild(createSvgElement('stop', {
        offset: `${stop.offset}`,
        'stop-color': stop.colour,
        'stop-opacity': `${stop.opacity}`,
      }));
    });

  defs.appendChild(element);
  return id;
}

/**
 * Position, and rotation if any.
 *
 * @param {number} x
 * @param {number} y
 * @param {object} [rotation]
 * @returns {Object<string, string>}
 */
export function positionAttributes(x, y, rotation) {
  const attributes = { x: `${x}`, y: `${y}` };
  if (rotation) attributes.transform = rotationTransform(rotation);
  return attributes;
}

/**
 * Position, size and opacity for an image primitive.
 *
 * @param {object} primitive
 * @returns {Object<string, string>}
 */
export function imageBoxAttributes(primitive) {
  const { rotation, x1, y1, x2, y2, alpha } = primitive;

  const attributes = {
    x: `${x1}`,
    y: `${y1}`,
    width: `${x2 - x1}`,
    height: `${y2 - y1}`,
    opacity: `${alpha}`,
  };
  if (rotation) attributes.transform = rotationTransform(rotation);

  return attributes;
}

/**
 * Appends a triangle as a `<polygon>`.
 *
 * @param {Element} parent
 * @param {object} primitive
 */
export function appendTriangle(parent, primitive) {
  const { x1, y1, x2, y2, x3, y3, fill, stroke, rotation } = primitive;

  const attributes = { ...fillAttributes(fill), ...outlineAttributes(stroke) };
  if (rotation) attributes.transform = rotationTransform(rotation);
  attributes.points = `${x1}, ${y1} ${x2}, ${y2} ${x3}, ${y3}`;

  parent.appendChild(createSvgElement('polygon', attributes));
}

/**
 * Appends an image, inlining SVG markup where possible and rasterising otherwise.
 *
 * Three paths, in order of preference:
 *
 * 1. **The source is an SVG whose markup is available.** It is cloned and inlined, so it stays vector and
 *    scales cleanly. A `viewBox` is synthesised from `width`/`height` if the original lacks one — without
 *    it the clone would not scale to the box it is given.
 * 2. **Otherwise rasterise to a data URI.** The scale is chosen so small images are not soft: below 64px
 *    the image is rendered to a 128px budget, and above it at 2x. `preserveAspectRatio: 'none'` because
 *    the box has already been computed to the right shape and any further fitting would misalign it.
 * 3. **Rasterising failed** — substitute the embedded placeholder, so a broken image leaves a visible mark
 *    rather than a hole.
 *
 * Everything goes inside a `<g>` so the cut-out clip can be applied to the group without disturbing the
 * image's own attributes.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {object} imageLookup supplies `getSVG` and `getDataUri`
 */
export function appendImage(parent, primitive, imageLookup) {
  const group = document.createElementNS(SVG_NAMESPACE, 'g');
  parent.appendChild(group);

  const { specifier, src, x1, y1, x2, y2 } = primitive;

  if (specifier === 'ci') group.setAttribute('clip-path', `url(#${CUT_OUT_CLIP_PATH_ID})`);

  const markup = src.type === 'url' ? imageLookup.getSVG(src.url) : null;

  if (markup) {
    const clone = markup.cloneNode(true);

    if (!clone.getAttribute('viewBox')) {
      const width = clone.getAttribute('width');
      const height = clone.getAttribute('height');
      if (width && height) {
        clone.setAttribute('viewBox', `0 0 ${parseInt(width, 10)} ${parseInt(height, 10)}`);
      }
    }

    const box = imageBoxAttributes(primitive);
    Object.keys(box).forEach(name => {
      clone.setAttribute(name, box[name]);
    });
    group.appendChild(clone);
    return;
  }

  const shortestSide = Math.min(x2 - x1, y2 - y1);
  const scale = shortestSide < SMALL_IMAGE_THRESHOLD
    ? SMALL_IMAGE_BUDGET / shortestSide
    : NORMAL_IMAGE_SCALE;
  const rasterWidth = (x2 - x1) * scale;
  const rasterHeight = (y2 - y1) * scale;

  const dataUri = src.type === 'url'
    ? imageLookup.getDataUri(src.url, rasterWidth, rasterHeight)
    : toDataUri(src.el, rasterWidth, rasterHeight);

  group.appendChild(createSvgElement('image', {
    href: dataUri || MISSING_IMAGE_PNG,
    preserveAspectRatio: 'none',
    ...imageBoxAttributes(primitive),
  }));
}

/**
 * Rasterises a font icon to an `<image>`.
 *
 * Icon fonts cannot be relied on in an exported SVG — the viewer almost certainly does not have them — so
 * a glyph is drawn to a canvas and embedded as a picture. That loses scalability but keeps the icon
 * visible, which is the better trade for a decorative glyph.
 *
 * Returns null when no 2D context is available; the caller then falls back to ordinary text.
 *
 * @param {object} primitive
 * @returns {Element|null}
 */
export function fontIconAsImage(primitive) {
  const { size, colour, fontFamily, text, x, y, rotation } = primitive;

  const family = quoteIfNeeded(fontFamily).toLowerCase();
  const drawnSize = size * ICON_SIZE_RATIO;
  const canvasSize = Math.max(2 * drawnSize, ICON_MIN_CANVAS);
  const fontSize = canvasSize / ICON_SIZE_RATIO;
  const centre = canvasSize / 2;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const context = canvas.getContext('2d');
  if (!context) return null;

  context.fillStyle = colour.colour;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `${fontSize}px ${family}, ${FALLBACK_FONT_FAMILY}`;
  context.fillText(text, centre, centre);

  // Positioned by its top-left corner, so half the drawn size is subtracted to keep it centred.
  const position = positionAttributes(x - drawnSize / 2, y - drawnSize / 2, rotation);

  return createSvgElement('image', {
    href: canvas.toDataURL(),
    ...position,
    width: `${drawnSize}`,
    height: `${drawnSize}`,
    opacity: `${colour.opacity}`,
  });
}

/**
 * Appends a text run, choosing between an embedded font, a web-safe font, and rasterisation.
 *
 * The font decision has three outcomes and they are not symmetric:
 *
 * - **A bold face was embedded** for this family: use it directly, and do *not* also set
 *   `font-weight: bold`, or the viewer would synthesise bold on top of an already-bold face.
 * - **The regular face was embedded**: use it, and set `font-weight` if bold was wanted.
 * - **Nothing was embedded and the family is not web-safe**: record it as a fallback for the warning
 *   report. If it is a font icon, rasterise it instead, since an icon font substituted by a text font
 *   produces meaningless characters rather than merely different-looking ones.
 *
 * `usedFonts`, `fallbackFonts` and `boldFonts` are accumulators the caller reads afterwards to build the
 * warning list.
 *
 * Control characters are stripped from the content because they are invalid in XML and would make the
 * whole document unparseable.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {object} state
 * @param {Object<string, object>} state.embeddedFonts family key -> embedded font
 * @param {Object<string, boolean>} state.fallbackFonts OUTPUT — families that will fall back
 * @param {Object<string, boolean>} state.boldFonts OUTPUT — families used for bold text
 */
export function appendText(parent, primitive, { embeddedFonts, fallbackFonts, boldFonts }) {
  const { text, x, y, rotation, size, colour, fontFamily, isBold, textAlign } = primitive;

  let needsSyntheticBold = true;
  let family = quoteIfNeeded(fontFamily).toLowerCase();

  if (isBold && embeddedFonts[`${family}-bold`]) {
    family = `${family}-bold`;
    boldFonts[family] = true;
    // A real bold face is in use, so asking for bold as well would double-embolden it.
    needsSyntheticBold = false;
  } else if (embeddedFonts[family]) {
    boldFonts[family] = true;
  } else if (!WEB_SAFE_FONT_FAMILIES[family]) {
    fallbackFonts[family] = true;

    if (primitive.isFontIcon) {
      const rasterised = fontIconAsImage(primitive);
      if (rasterised) {
        parent.appendChild(rasterised);
        return;
      }
    }
  }

  const attributes = {
    // `sans-serif` is already the fallback, so appending it to itself would be redundant.
    'font-family': `${family}${family === 'sans-serif' ? '' : ', sans-serif'}`,
    'font-size': `${size}px`,
    fill: colour.colour,
    'fill-opacity': `${colour.opacity}`,
    'dominant-baseline': 'central',
    // SVG has no `center`; the equivalent anchor is `middle`.
    'text-anchor': textAlign === 'center' ? 'middle' : 'start',
    ...positionAttributes(x, y, rotation),
  };

  if (isBold && needsSyntheticBold) attributes['font-weight'] = 'bold';

  const element = createSvgElement('text', attributes);
  element.textContent = text.replace(CONTROL_CHARACTERS, '');
  parent.appendChild(element);
}
