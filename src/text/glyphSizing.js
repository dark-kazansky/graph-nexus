/**
 * Sizing and content layout for glyphs — the small badges that sit around a node or link.
 *
 * A glyph can hold a short text label, an image, or a font icon, and its size derives from a scale
 * factor rather than being given directly. Working out that factor is `effectiveScale`, which is
 * where the only real subtlety lives: inside an open combo, glyph size is ramped up according to how
 * large the combo's children are on average.
 *
 * Refactored from the minified bundle:
 *   Ip -> glyphBorderColour   Ep -> glyphRadius   Bp -> effectiveScale
 *   Tp -> glyphContent        Rp -> glyphStyle
 */

import { interpolate } from '../chart/coreUtils.js';
import { NAMED_COLORS } from '../core/color.js';
import { STYLE } from '../core/constants.js';
import { measureText } from '../chart/textMeasurement.js';

const { glyphBaseRadius, glyphBorderWidth, glyphFontSizes, wmargin } = STYLE;

/** Longest text kept for a wide glyph, and for a round one. */
const WIDE_TEXT_LIMIT = 25;
const ROUND_TEXT_LIMIT = 4;

/** Font size used for wide glyph text, before scaling. */
const WIDE_FONT_SIZE = 9;

/**
 * How much wider than the glyph's diameter its text may run before being shrunk.
 * A round glyph tolerates some overflow, since the text sits over a circle.
 */
const ROUND_TEXT_WIDTH_FACTOR = 1.7;

/** Each shrink step multiplies the font size by this until the text fits. */
const SHRINK_STEP = 0.85;

/**
 * Half the diagonal of the unit square, i.e. √2. Dividing the radius by this inscribes a square in
 * the glyph's circle, which is the largest box an image or icon can occupy without poking out.
 */
const SQRT_2 = 1.41421;

/** Steepness of the combo growth ramp: mean radius is divided by this before the logistic. */
const COMBO_GROWTH_SCALE = 1e3;

/** The growth ramp spans 1x to this multiple as combo children get larger. */
const COMBO_GROWTH_RANGE = 4;

export const GLYPH_BORDER_RADIUS_STEPS = 3;
export const GLYPH_MIN_SCALE = 1;

/**
 * A glyph's border colour, or whatever falsy value was set to suppress the border.
 *
 * Tested with `in` rather than a truthiness check so an explicit `b: null` means "no border" and is
 * distinguishable from an absent `b`, which takes the default.
 */
export function glyphBorderColour(glyph) {
  return 'b' in glyph ? glyph.b : NAMED_COLORS.graphviz;
}

/**
 * The scale factor applied to a glyph's size.
 *
 * Outside a combo this is just the item's own `e`, defaulting to 1.
 *
 * Inside an open combo it is ramped: as the combo's children get larger on average, glyphs grow too,
 * so a badge on a big combo does not look lost. The ramp is a **logistic curve** on
 * `meanRadius / 1000`, mapped so that
 *
 *   meanRadius = 0     ->  1x   (logistic is 0.5 at zero, and `4 * (0.5 - 0.5) + 1 = 1`)
 *   meanRadius -> inf  ->  3x   (logistic saturates at 1, giving `4 * 0.5 + 1 = 3`)
 *
 * The knee is early: the multiplier is already ~1.92 (46% of the range) at a mean radius of 1000,
 * and effectively saturated at ~2.97 by 5000. So the ramp does its work across ordinary combo sizes
 * rather than only on extreme ones. A logistic rather than a linear ramp keeps growth bounded —
 * glyphs cannot run away on an enormous combo.
 *
 * `comboScale` then interpolates between "no growth" and the full ramped value, and the result is
 * multiplied by the combo's own `e`.
 *
 * Note that at `comboScale === 0` the interpolation returns exactly 1, so the **item's own `e` is
 * discarded** and only the combo's `e` applies. That asymmetry is preserved from the artifact.
 *
 * @param {object} item the glyph or node being sized
 * @param {object} [context] carries `openCombo` when the item is inside an open combo
 */
export function effectiveScale(item, context) {
  const ownScale = item.e ?? 1;

  if (context && context.openCombo) {
    const { openCombo: { meanRadius, comboScale }, e: contextScale } = context;

    const logistic = 1 / (1 + Math.pow(Math.E, -meanRadius / COMBO_GROWTH_SCALE));
    const growth = COMBO_GROWTH_RANGE * (logistic - 0.5) + 1;

    return contextScale * interpolate(comboScale, 0, 1, 1, ownScale * growth);
  }

  return ownScale;
}

/**
 * A glyph's radius.
 *
 * A bordered glyph gains half a border width, because the border straddles the edge: half of it
 * falls outside the nominal radius, so the outer extent grows by that much.
 *
 * The `scale > 0` guard means a zero or negative scale leaves the base radius untouched rather than
 * collapsing the glyph to nothing.
 */
export function glyphRadius(glyph, context) {
  const scale = effectiveScale(glyph, context);

  let radius = glyphBaseRadius;
  if (glyphBorderColour(glyph)) radius += glyphBorderWidth / 2;
  if (scale > 0) radius *= scale;

  return radius;
}

/**
 * Fill and border for a glyph.
 *
 * The border width scales with the glyph, so a scaled-up glyph keeps its stroke in proportion rather
 * than looking hairline.
 */
export function glyphStyle(glyph, context) {
  const colour = glyphBorderColour(glyph);
  const scale = effectiveScale(glyph, context);

  return {
    fill: glyph.c,
    border: colour ? { colour, width: glyphBorderWidth * scale } : undefined,
  };
}

/**
 * Works out what a glyph actually displays, and how big.
 *
 * Returns `{}` for a glyph with nothing to show — callers treat that as "draw the shape only".
 *
 * Text is handled in two modes:
 *
 *  **Wide.** For a glyph with `w` set, when the caller permits it. Up to 25 characters at a fixed
 *  font size, and the glyph stretches to fit the text. `glyphWidth` is returned so the caller can
 *  lay out a pill shape rather than a circle.
 *
 *  **Round.** Up to 4 characters, with the font size chosen *by text length* from a lookup — one
 *  character gets 12pt, two get 9pt, three or four get 7pt — so a longer label starts smaller
 *  instead of needing to be shrunk as far.
 *
 * @param {object} glyph
 * @param {object} measureContext canvas context used for text measurement
 * @param {boolean} allowWide whether the caller can accommodate a stretched glyph
 * @param {{text: string, icon: string}} fontDefaults fallback font families
 * @param {object} [context] passed through for scaling
 */
export function glyphContent(glyph, measureContext, allowWide, fontDefaults, context) {
  const scale = effectiveScale(glyph, context);
  const scaledRadius = glyphBaseRadius * scale;

  if (glyph.c && glyph.t) {
    // Bold unless explicitly turned off. Tested with `hasOwnProperty` so `fb: false` is honoured
    // while an absent `fb` still means bold.
    const bold = !Object.prototype.hasOwnProperty.call(glyph, 'fb') || glyph.fb;
    const fontFamily = glyph.ff || fontDefaults.text;

    const isWide = Boolean(glyph.w && allowWide);

    let text;
    let fontSize;
    let maxWidth;

    if (isWide) {
      text = `${glyph.t}`.substring(0, WIDE_TEXT_LIMIT);
      fontSize = scale * WIDE_FONT_SIZE;
      const width = measureText(measureContext, text, fontSize, bold, fontFamily).width;
      // The glyph grows to the text, so the budget is never smaller than the text itself. This is
      // what makes the shrink loop below a no-op in wide mode.
      maxWidth = Math.max(width, scaledRadius);
    } else {
      text = `${glyph.t}`.substring(0, ROUND_TEXT_LIMIT);
      // Indexed by length, so 1..4 characters map to entries 0..3.
      fontSize = scale * glyphFontSizes[text.length - 1];
      maxWidth = ROUND_TEXT_WIDTH_FACTOR * scaledRadius;
    }

    let width = measureText(measureContext, text, fontSize, bold, fontFamily).width;

    // Shrink until it fits. Only ever runs in round mode; in wide mode `maxWidth` was set to at
    // least the measured width, so the condition is false on the first test.
    while (width > maxWidth) {
      fontSize *= SHRINK_STEP;
      width = measureText(measureContext, text, fontSize, bold, fontFamily).width;
    }

    return {
      content: {
        text,
        fontFamily,
        size: fontSize,
        colour: glyph.fc,
        bold,
        width,
        wmargin: wmargin * scale,
      },
      // Only meaningful for a stretched glyph; a round one is described by its radius.
      glyphWidth: isWide ? maxWidth + glyphRadius(glyph, context) : undefined,
    };
  }

  /*
   * For an image or icon, the available box is the largest square inscribed in the glyph's circle
   * when the glyph has a fill to sit on. Without a fill there is no circle to stay inside, so the
   * full radius is used.
   */
  const halfExtent = glyph.c ? scaledRadius / SQRT_2 : scaledRadius;

  if (glyph.u) {
    return { content: { url: glyph.u, halfWidth: halfExtent, halfHeight: halfExtent } };
  }

  if (glyph.fi && glyph.fi.t) {
    const { t: text, c: colour, ff: fontFamily } = glyph.fi;
    return {
      content: {
        isFontIcon: true,
        text,
        size: halfExtent,
        colour,
        fontFamily: fontFamily || fontDefaults.icon,
      },
    };
  }

  return {};
}
