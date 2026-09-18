/**
 * Text, lines, triangles and paths in a PDF export.
 *
 * Text is by far the hardest primitive to export to PDF, because the 14 fonts a reader is guaranteed to have
 * are single-byte encoded and cannot represent emoji at all. So a string may have to be **taken apart**: ASCII
 * runs go through the font, and each emoji is rasterised to an image and placed inline at the right advance.
 *
 * Artifact provenance (16404-16536):
 *
 *   `S` -> `drawLine`            `L` -> `drawTriangle`        `B` -> `drawPath`
 *   `T` -> `drawGlyphAsImage`    `R` -> `drawFontIcon`        `Y` -> `drawEmoji`
 *   `Z` -> `drawText`
 */

import { applyDefaults, quoteIfNeeded } from '../chart/coreUtils.js';
import { FALLBACK_FONT_FAMILY } from '../chart/textMeasurement.js';
import { toHex } from '../core/color.js';
import { splitCodePoints, joinGraphemes } from '../core/unicode.js';
import { resolveBidi } from '../core/bidi.js';
import { pathFromPoints } from '../core/svgPaths.js';
import { PDF_STANDARD_FONTS, GENERIC_FAMILY_ALIASES } from '../core/exportFonts.js';
import { containsEmoji } from '../core/emojiRanges.js';
import { applyStroke, applyFill, applyOutline, paint } from './pdfShapes.js';

const DEGREES_PER_RADIAN = 180 / Math.PI;

/** Rasterisation settings for font icons, from `R`. */
const ICON_SIZE_RATIO = 1.5;
const ICON_MIN_CANVAS = 128;

/**
 * Rasterisation settings for emoji, from `Y`.
 *
 * An emoji is drawn at 1.25x the font size — slightly larger than the text around it, which is how emoji
 * normally appear. `84 / 128` is the font size as a fraction of the canvas, and `0.75` places the baseline;
 * both are tuned so a glyph with descenders fits without clipping.
 */
const EMOJI_SIZE_RATIO = 1.25;
const EMOJI_MIN_CANVAS = 128;
const EMOJI_FONT_FRACTION = 84 / 128;
const EMOJI_BASELINE_FRACTION = 0.75;

/**
 * Draws a straight line.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawLine(doc, primitive) {
  const { start, end, strokeStyle, strokeWidth, dashing, offset } = primitive;
  applyStroke(doc, strokeStyle, strokeWidth, dashing, offset);
  doc.path(['M', start.x, start.y, 'L', end.x, end.y].join(' ')).stroke();
}

/**
 * Draws a triangle.
 *
 * PDFKit's `polygon` takes coordinate pairs as separate arguments rather than a flat list.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawTriangle(doc, primitive) {
  const { x1, y1, x2, y2, x3, y3, fill, stroke, rotation } = primitive;

  if (rotation) {
    doc.translate(rotation.origin.x, rotation.origin.y).rotate(rotation.angle * DEGREES_PER_RADIAN);
  }

  doc.polygon([x1, y1], [x2, y2], [x3, y3]);
  paint(doc, applyFill(doc, fill), applyOutline(doc, stroke));
}

/**
 * Draws an arbitrary point path, stroked only.
 *
 * As in the SVG exporter, `{ type: 'solid', ...stroke }` is a **default** rather than a forcing — the spread
 * comes second, so a stroke naming its own type still wins.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawPath(doc, primitive) {
  const { dashing, stroke, segments, isClosed } = primitive;
  applyStroke(doc, { type: 'solid', ...stroke }, stroke.width, dashing);
  doc.path(pathFromPoints(segments, isClosed)).stroke();
}

/**
 * Rasterises one glyph to a canvas and places it in the document as an image.
 *
 * Shared by the font-icon and emoji paths, which differ only in their size, baseline and canvas ratios.
 *
 * The canvas is square and the glyph is centred horizontally; `baselineFraction` positions it vertically.
 * `fit` with `align`/`valign` centred lets PDFKit letterbox the square image into the target box rather than
 * distorting it.
 *
 * Silently does nothing if no 2D context is available — the caller cannot recover, and dropping one glyph is
 * better than failing the export.
 *
 * @param {object} doc
 * @param {object} primitive supplies `x`, `y`, `colour`, `fontFamily`, `text`
 * @param {number} fontSize size to draw the glyph at, in canvas pixels
 * @param {number} canvasSize square canvas edge
 * @param {string} textBaseline canvas `textBaseline`
 * @param {number} baselineFraction where down the canvas to place the baseline
 * @param {number} placedSize the size of the image in the document
 */
export function drawGlyphAsImage(
  doc, primitive, fontSize, canvasSize, textBaseline, baselineFraction, placedSize,
) {
  const { x, y, colour, fontFamily, text } = primitive;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const context = canvas.getContext('2d');
  if (!context) return;

  context.fillStyle = colour.colour;
  context.textAlign = 'center';
  context.textBaseline = textBaseline;
  // Quoted family name: an icon font name with spaces would otherwise break the shorthand.
  context.font = `${fontSize}px '${fontFamily}', ${FALLBACK_FONT_FAMILY}`;
  context.fillText(text, 0.5 * canvasSize, canvasSize * baselineFraction);

  doc.image(canvas.toDataURL(), x - placedSize / 2, y - placedSize / 2, {
    fit: [placedSize, placedSize],
    align: 'center',
    valign: 'center',
  });
}

/**
 * Rasterises a font icon, for when its font could not be embedded.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawFontIcon(doc, primitive) {
  const drawnSize = primitive.size * ICON_SIZE_RATIO;
  const canvasSize = Math.max(2 * drawnSize, ICON_MIN_CANVAS);
  drawGlyphAsImage(doc, primitive, canvasSize / ICON_SIZE_RATIO, canvasSize, 'middle', 0.5, drawnSize);
}

/**
 * Rasterises a single emoji for inline placement.
 *
 * Uses an `alphabetic` baseline rather than `middle`, because an emoji is being placed into a run of text and
 * has to sit on the same baseline as its neighbours.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawEmoji(doc, primitive) {
  const drawnSize = primitive.size * EMOJI_SIZE_RATIO;
  const canvasSize = Math.max(drawnSize, EMOJI_MIN_CANVAS);
  drawGlyphAsImage(
    doc, primitive,
    EMOJI_FONT_FRACTION * canvasSize, canvasSize,
    'alphabetic', EMOJI_BASELINE_FRACTION, drawnSize,
  );
}

/**
 * Chooses the font for a text primitive and reports what was settled on.
 *
 * The bold logic has two asymmetric cases, both preserved:
 *
 * - **Bold wanted.** Use the embedded bold face if there is one. Otherwise, if a regular face is embedded,
 *   record the family in `boldMissing` — the text will render un-bolded.
 * - **Regular wanted but only bold embedded.** Record it in `regularMissing` and use the bold face anyway, so
 *   the text renders in the right family emboldened rather than falling back to a system font entirely.
 *
 * When no face is embedded, a standard PDF font is looked up by family and then by generic alias. Failing
 * both, the caller's default is used and the family recorded as a fallback.
 *
 * @returns {{fontKey: string, asciiOnly: boolean, rasterisedIcon: boolean}}
 */
function selectFont(doc, primitive, state) {
  const { embeddedFonts, registeredFonts, fallbackFonts, boldMissing, regularMissing, defaultFont } = state;
  const { isBold, isFontIcon } = primitive;

  let fontKey = quoteIfNeeded(primitive.fontFamily).toLowerCase();

  if (isBold) {
    if (embeddedFonts[`${fontKey}-bold`]) fontKey += '-bold';
    else if (embeddedFonts[fontKey]) boldMissing[fontKey] = true;
  } else if (!embeddedFonts[fontKey] && embeddedFonts[`${fontKey}-bold`]) {
    regularMissing[fontKey] = true;
    fontKey += '-bold';
  }

  if (embeddedFonts[fontKey]) {
    // Registered once per document; PDFKit throws on a duplicate registration.
    if (!registeredFonts[fontKey]) {
      doc.registerFont(fontKey, embeddedFonts[fontKey]);
      registeredFonts[fontKey] = true;
    }
    doc.font(fontKey);
    return { fontKey, asciiOnly: false, rasterisedIcon: false };
  }

  if (isFontIcon) {
    fallbackFonts[fontKey] = true;
    drawFontIcon(doc, primitive);
    return { fontKey, asciiOnly: false, rasterisedIcon: true };
  }

  let standard = PDF_STANDARD_FONTS[fontKey] || PDF_STANDARD_FONTS[GENERIC_FAMILY_ALIASES[fontKey]];
  if (!standard) {
    fallbackFonts[fontKey] = true;
    standard = defaultFont;
  }

  doc.font(isBold ? standard.bold : standard.regular);
  return { fontKey, asciiOnly: standard.asciiOnly, rasterisedIcon: false };
}

/**
 * Draws a text primitive, splitting out emoji where the chosen font cannot render them.
 *
 * Two paths:
 *
 * **Whole-string.** Taken when the primitive is a font icon, or when the font is single-byte and the string has
 * no emoji. One `text` call, horizontally centred by measuring first if asked.
 *
 * **Split.** Everything else. The string is resolved through the bidi algorithm and broken into graphemes, then
 * walked, accumulating an advance:
 *
 * - An **emoji** is rasterised and placed. It is given a square advance of one font size, with half applied
 *   before and half after — so the image is centred on its slot rather than starting at it.
 * - **Non-emoji** text is either batched into a pending run (when the font is single-byte) or drawn
 *   immediately. Batching means fewer PDF text operators for the common all-ASCII case.
 *
 * The total width is measured in a first pass so a centred string can be positioned before anything is drawn;
 * emoji contribute one font size each, since they are not in the font and cannot be measured by it.
 *
 * Note the pending run must be **flushed before each emoji** and again at the end, or batched text would be
 * drawn at the wrong advance or lost entirely.
 *
 * @param {object} doc
 * @param {object} primitive
 * @param {object} state font bookkeeping, see `selectFont`
 */
export function drawText(doc, primitive, state) {
  const { text, x, y, rotation, size, colour, textAlign, isFontIcon } = primitive;

  if (rotation) {
    doc.translate(rotation.origin.x, rotation.origin.y).rotate(rotation.angle * DEGREES_PER_RADIAN);
  }

  const { asciiOnly, rasterisedIcon } = selectFont(doc, primitive, state);
  if (rasterisedIcon) return;

  doc.fontSize(size).fillColor(`#${toHex(colour.colour)}`, colour.opacity);

  const isCentred = textAlign === 'center';

  if (isFontIcon || (asciiOnly && !containsEmoji(text))) {
    const startX = isCentred ? x - doc.widthOfString(text) / 2 : x;
    doc.text(text, startX, y, { lineBreak: false, baseline: 'middle' });
    return;
  }

  const graphemes = resolveBidi(joinGraphemes(splitCodePoints(text)), text, false)
    .result.map(run => run.text);

  // An emoji cannot be measured by a font that lacks it, so it counts as one square.
  const totalWidth = graphemes.reduce(
    (width, grapheme) => (containsEmoji(grapheme) ? width + size : width + doc.widthOfString(grapheme)),
    0,
  );

  let advance = isCentred ? x - totalWidth / 2 : x;
  let pendingRun = '';
  let pendingWidth = 0;

  graphemes.forEach(grapheme => {
    if (containsEmoji(grapheme)) {
      if (asciiOnly) {
        // Flush first, or the batched run would be drawn at the emoji's advance.
        doc.text(pendingRun, advance, y, { lineBreak: false, baseline: 'middle' });
        pendingRun = '';
        advance += pendingWidth;
        pendingWidth = 0;
      }

      advance += size / 2;
      drawEmoji(doc, applyDefaults({ text: grapheme, x: advance }, primitive));
      advance += size / 2;
      return;
    }

    if (asciiOnly) {
      pendingRun += grapheme;
      pendingWidth += doc.widthOfString(grapheme);
    } else {
      doc.text(grapheme, advance, y, { lineBreak: false, baseline: 'middle' });
      advance += doc.widthOfString(grapheme);
    }
  });

  if (asciiOnly && pendingRun.length > 0) {
    doc.text(pendingRun, advance, y, { lineBreak: false, baseline: 'middle' });
  }
}
