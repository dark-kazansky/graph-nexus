/**
 * Drawing glyphs — the small round badges that sit on a node or along a link.
 *
 * Artifact provenance (18427-18439, 18440-18480, 18728-18784):
 *
 *   `Gw` -> `emitFontIcon`      `Vw` -> `emitGlyph`      `sM` -> `emitGlyphRow`
 *   `Pw` -> `iconScratch`      `zw` -> `glyphScratch`   (two buffers, see below)
 *   `Fw` -> `ICON_BOX_FACTOR`   `rM` -> the sub-id separator
 *   `Cp`/`kp` (line 9648) -> `GLYPH_GAP` / `GLYPH_LABEL_GAP`
 *
 * A glyph is a filled circle carrying one of three kinds of content: up to four characters of
 * text, a bitmap, or a font icon. `emitGlyph` is the single entry point for one glyph and dispatches
 * on which of those is present; `emitGlyphRow` lays out a run of them.
 *
 * ### `glyphRadius`'s second argument is never a context here
 * Every call in this module passes something that is *not* a combo context — the glyph array, the
 * arc radius, the measuring canvas. `glyphRadius` reads only `.openCombo` off it, so all of them
 * behave identically to passing nothing, and **link glyphs therefore never get the open-combo size
 * ramp** that node glyphs do. The arguments are transcribed as found rather than dropped, because
 * they are what the artifact passes and because dropping them would quietly assert that the ramp
 * was never intended rather than merely never reached.
 *
 * ### Two scratch buffers, not one
 * `emitFontIcon` and `emitGlyph` each own a module-level `Float32Array`. Both are module state rather
 * than locals so that drawing a few thousand glyphs a frame does not allocate.
 *
 * **The separation is a guard against a future change, not against current behaviour.** An earlier
 * version of this comment said the two "must" be separate because `emitGlyph` calls `emitFontIcon`
 * while its own buffer still holds offsets it is about to read. That interleaving does not happen:
 * `glyphScratch` is written and read only inside the `glyph.u` (image) branches, which never call
 * `emitFontIcon`, and the `glyph.fi` branch calls `emitFontIcon` without touching `glyphScratch`. A
 * mutation run confirmed it — merging the two buffers is byte-identical across the whole suite.
 *
 * What the separation *does* protect is real, and is the reason to keep it: a glyph carrying **both**
 * an image and a font icon, or hoisting `writeHaloBounds` out of its branch, would make the two
 * buffers live at once, and the corruption would be silent and per-frame. So the invariant is worth
 * keeping and worth stating — as a constraint on future edits, which is what it is, rather than as a
 * description of code that currently depends on it.
 */
import { NAMED_COLORS } from '../core/color.js';
import { ID_SUFFIX_SEPARATOR, STYLE } from '../core/constants.js';
import { idWithoutSuffix } from '../chart/coreUtils.js';
import { effectiveScale, glyphBorderColour, glyphRadius } from '../text/glyphSizing.js';
import { emitLinkLabel } from '../links/linkPrimitives.js';
import { createHaloScratch, writeHaloBounds } from '../layout-core/nodeShape.js';
import { measureText } from '../chart/textMeasurement.js';

const { glyphBaseRadius, glyphBorderWidth, glyphFontSizes } = STYLE;

/**
 * Half-extent of a font icon's box, as a fraction of the glyph radius: exactly 5/6.
 *
 * An icon glyph is drawn into a box slightly *smaller* than the circle that contains it, so the
 * icon's own internal padding does not make it look like it is bursting out. Shared with the
 * node-content path in the item generator, which divides by it to recover a font size from a box.
 */
export const ICON_BOX_FACTOR = 0.8333333333333334;

/** Gap between two adjacent glyphs in a row. */
const GLYPH_GAP = 1;

/** Gap between the end of a glyph row and the label it sits beside. */
const GLYPH_LABEL_GAP = 3;

/** Longest text a glyph will show. Beyond four characters there is no room on the disc. */
const GLYPH_TEXT_LIMIT = 4;

/**
 * How much wider than the glyph's diameter its text may run before `emitLinkLabel` shrinks it.
 * Text sits over a circle, so some overflow past the diameter still reads as inside the badge.
 */
const GLYPH_TEXT_WIDTH_FACTOR = 1.7;

/** Half the diagonal of the unit square: dividing by it inscribes a square in the glyph's circle. */
const SQRT_2 = 1.41421;

/** Radius multiplier for the white disc drawn behind a glyph in selection style. */
const BACKING_DISC_FACTOR = 1.25;

/** How many frames a glyph with an animation keeps the chart dirty for. */
const ANIMATION_DIRTY_FRAMES = 2;

/** Scratch for `emitFontIcon`'s image offsets. See the module comment on why there are two. */
const iconScratch = createHaloScratch();

/** Scratch for `emitGlyph`'s image offsets. */
const glyphScratch = createHaloScratch();

/**
 * Emits a font icon centred at (`x`, `y`), sized to fit a box of `radius`.
 *
 * Also used for node content, so it is not glyph-specific despite living here.
 *
 * ### Why the size is measured twice
 * A font icon's advance width bears no fixed relation to its point size — the glyph may be much
 * larger or smaller than the em box. So the first measurement is a *probe*: measure at a size equal
 * to the box's full diameter, see how far the drawn extent overshoots, and take half that overshoot
 * back off the size. The second measurement then reports the real extent at the corrected size,
 * which is what gets handed to the text primitive as its width.
 *
 * Halving the correction rather than applying it in full is deliberate underdamping: it converges
 * from above without overshooting into a too-small icon, which would look wrong next to a
 * neighbouring icon whose extent happened to be well behaved. It is one step of a fixed-point
 * iteration and is not run to convergence.
 *
 * The "extent" being compared is the **diagonal** `hypot(width, height)`, not the width. That is
 * consistently the wrong quantity to compare against a linear box dimension — it overstates a
 * square icon's size by √2 — but it is applied identically in the probe and the final measurement,
 * so it behaves as a fixed shrink rather than a distortion. Transcribed as found; changing it would
 * resize every font icon in the library.
 *
 * ### The transparent rectangle
 * Emitted first, exactly the size of the box, filled with `transparent`. It is not decoration: it
 * gives the icon a hit region of predictable size. Hit testing works on primitives, and a text
 * primitive's box is derived from measured glyph extents, so without this an icon's clickable area
 * would vary with whichever character it happens to show.
 *
 * ### An image record consulted for a *font* icon
 * `imageStore.getImage(iconText)` is keyed by the icon's character, and its `e`/`dx`/`dy` are used
 * to scale and nudge the icon. That is the mechanism by which a specific icon can be corrected for
 * a badly centred font, and it is why `writeHaloBounds` — nominally a halo function — is reused: an
 * image record carries the same `dx`/`dy`/`e` triple a halo does. With no record, that function
 * writes zero offsets and the scale falls back to 1.
 *
 * ### Measured in one family, drawn in another
 * Both measurements use `fontFamily || options.fontFamily`, but the primitive is given the bare
 * `fontFamily`. When the caller passes no family the icon is measured in the chart's *text* font
 * and drawn in the renderer's fallback. Left as-is: every surviving caller supplies
 * `glyph.ff || options.iconFontFamily`, so the two disagree only when neither is configured.
 *
 * @param {object} emitter primitive emitter
 * @param {object} options chart options; reads `fontFamily`
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {string} id owning item
 * @param {number} anchorIndex
 * @param {number} x centre
 * @param {number} y centre
 * @param {number} radius half the box the icon must fit
 * @param {string} iconText the icon's character
 * @param {string} colour
 * @param {string} [fontFamily] the icon font
 * @param {{getImage: Function}} imageStore
 */
export function emitFontIcon(
  emitter, options, measureContext, id, anchorIndex, x, y, radius,
  iconText, colour, fontFamily, imageStore,
) {
  emitter.rect(
    x - radius, y - radius, x + radius, y + radius,
    undefined, -1, NAMED_COLORS.transparent, true, id, anchorIndex, [0, 0, 0, 0],
  );

  const boxSize = 2 * radius;
  const family = fontFamily || options.fontFamily;
  let measured = measureText(measureContext, iconText, boxSize, false, family, true);
  let extent = Math.sqrt(measured.width * measured.width + measured.height * measured.height);
  // One underdamped correction step, not a convergence loop.
  const fontSize = boxSize - (extent - boxSize) / 2;
  measured = measureText(measureContext, iconText, fontSize, false, family, true);
  extent = Math.sqrt(measured.width * measured.width + measured.height * measured.height);

  const imageRecord = imageStore.getImage(iconText);
  writeHaloBounds(iconScratch, imageRecord, radius, radius);
  const imageScale = imageRecord ? imageRecord.e : 1;
  const scaledFontSize = fontSize * imageScale;
  const halfBox = ICON_BOX_FACTOR * radius * imageScale;
  const offsetX = iconScratch[4];
  const offsetY = iconScratch[5];

  emitter.text(
    x + offsetX, y + offsetY, iconText, colour, scaledFontSize, false, id, anchorIndex,
    fontFamily, true, extent, true, false,
    x - halfBox + offsetX, y - halfBox + offsetY, x + halfBox + offsetX, y + halfBox + offsetY,
  );
}

/**
 * Emits one glyph and returns its outer radius.
 *
 * The return value is the glyph's *extent* including half its border — the border straddles the
 * nominal radius, so half of it falls outside — and callers use it to reserve space. A glyph that is
 * absent returns 0 rather than throwing, which is what lets a caller emit an optional glyph
 * unconditionally.
 *
 * ### The dispatch, and the case that is missing
 * Four paths, keyed on fill colour (`c`) and content:
 *
 *   | `c` | content        | drawn                                     |
 *   |-----|----------------|-------------------------------------------|
 *   | yes | text (`t`)     | disc, then text over it                   |
 *   | yes | image or icon  | disc, then content inscribed in the disc  |
 *   | no  | image or icon  | content only, sized to the glyph radius   |
 *   | no  | none           | **nothing** — no disc is drawn            |
 *
 * The last row is the notable one: a glyph with neither a fill colour nor content still returns a
 * non-zero radius, so the caller reserves space for something that was never drawn. A run of such
 * glyphs shows as gaps in the row. That is the artifact's behaviour and it is plausibly intended —
 * a glyph with no fill and no content has nothing to show — but the reserved space makes it
 * observable rather than inert.
 *
 * Note also that a filled glyph carrying text ignores any image or icon on the same glyph: `t` wins
 * over `u` and `fi` outright.
 *
 * ### Content is inscribed, not fitted
 * Inside a filled disc, content gets `radius / √2` — the half-side of the largest square that fits
 * the circle. Without a fill it gets the full `radius`, because there is no disc for it to stay
 * inside. So the same image is drawn noticeably larger on an unfilled glyph.
 *
 * ### Text is passed as a string where a string[] is expected
 * `emitLinkLabel`'s third parameter is a list of lines everywhere else. Here it receives the
 * truncated glyph text directly. It works — `length` and `measureText` behave the same on a string —
 * and it is what makes the four-character cap meaningful, since a glyph never wraps.
 *
 * ### Easing applies to the radius, not the alpha
 * An animated glyph (`a`) multiplies its radius by `viewOptions.easingValue`, so it grows into place
 * rather than fading in, and marks the chart dirty for two more frames. The font size is scaled by
 * the same factor, so the text grows with the disc instead of overflowing it.
 *
 * @param {object} emitter primitive emitter
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {string} id owning item, including any glyph sub-id
 * @param {number} x centre
 * @param {number} y centre
 * @param {number} scale
 * @param {object} [glyph] the glyph; absent means draw nothing
 * @param {object} viewOptions reads `easingValue`, `unzoom` and `stillDirty`
 * @param {object} options chart options; reads `fontFamily` and `iconFontFamily`
 * @param {number} anchorIndex
 * @param {{getImage: Function}} imageStore
 * @returns {number} outer radius, or 0
 */
export function emitGlyph(
  emitter, measureContext, id, x, y, scale, glyph, viewOptions, options, anchorIndex, imageStore,
) {
  let glyphScale = scale;
  let outerRadius = 0;
  if (!glyph) return outerRadius;

  glyphScale *= effectiveScale(glyph);
  const easing = glyph.a ? viewOptions.easingValue : 1;
  const radius = glyphBaseRadius * glyphScale * easing;
  const borderColour = glyphBorderColour(glyph);
  // -1 is this codebase's "no stroke" sentinel.
  const borderWidth = borderColour ? glyphBorderWidth * glyphScale : -1;
  const hasContent = !!(glyph.u || (glyph.fi && glyph.fi.t));
  outerRadius = radius + (borderColour ? borderWidth / 2 : 0);

  if (glyph.c) {
    if (glyph.t) {
      // Bold unless explicitly switched off: `hasOwnProperty` rather than a truthiness test, so
      // `fb: false` reads as "not bold" and an absent `fb` still defaults to bold.
      const isBold = !Object.prototype.hasOwnProperty.call(glyph, 'fb') || glyph.fb;
      const fontColour = glyph.fc || NAMED_COLORS.white;
      const fontFamily = glyph.ff || options.fontFamily;
      const text = `${glyph.t}`.substring(0, GLYPH_TEXT_LIMIT);
      const fontSize = glyphScale * glyphFontSizes[text.length - 1] * easing;
      const measuredWidth = measureText(
        measureContext, text, fontSize, isBold, fontFamily,
      ).width;
      const maxWidth = GLYPH_TEXT_WIDTH_FACTOR * radius;
      emitter.circle(
        x, y, radius, borderColour, borderWidth, glyph.c, true, id, anchorIndex, undefined, false,
      );
      emitLinkLabel(
        measureContext, emitter, text, x, y, id, false, fontColour, NAMED_COLORS.white,
        isBold || false, null, true, false, maxWidth, measuredWidth, false, fontSize,
        fontFamily, null, viewOptions.unzoom, options, anchorIndex,
      );
    } else {
      emitter.circle(
        x, y, radius, borderColour, borderWidth, glyph.c, true, id, anchorIndex, undefined, false,
      );
      if (hasContent) {
        const inscribed = radius / SQRT_2;
        if (glyph.u) {
          const imageRecord = imageStore.getImage(glyph.u);
          writeHaloBounds(glyphScratch, imageRecord, inscribed, inscribed);
          emitter.image(
            x + glyphScratch[0], y + glyphScratch[1], x + glyphScratch[2], y + glyphScratch[3],
            glyph.u, id, anchorIndex, null, 0, false,
          );
        } else {
          emitFontIcon(
            emitter, options, measureContext, id, anchorIndex, x, y, inscribed,
            glyph.fi.t, glyph.fi.c || NAMED_COLORS.black,
            glyph.fi.ff || options.iconFontFamily, imageStore,
          );
        }
      }
    }
  } else if (hasContent) {
    if (glyph.u) {
      const imageRecord = imageStore.getImage(glyph.u);
      // Not `writeHaloBounds`: an unfilled image glyph is squared off the *radius* rather than
      // fitted to a box, so the offsets are recomputed here against `radius`.
      let imageScale = 1;
      let offsetX = 0;
      let offsetY = 0;
      if (imageRecord) {
        imageScale = imageRecord.e;
        offsetX = (imageRecord.dx / 100) * radius;
        offsetY = (imageRecord.dy / 100) * radius;
      }
      emitter.image(
        x - radius * imageScale + offsetX, y - radius * imageScale + offsetY,
        x + radius * imageScale + offsetX, y + radius * imageScale + offsetY,
        glyph.u, id, anchorIndex, null, 0, false,
      );
    } else {
      emitFontIcon(
        emitter, options, measureContext, id, anchorIndex, x, y, radius,
        glyph.fi.t, glyph.fi.c || NAMED_COLORS.black,
        glyph.fi.ff || options.iconFontFamily, imageStore,
      );
    }
  }

  // `idWithoutSuffix`, because the dirty map is keyed by item, not by glyph sub-id.
  if (glyph.a) viewOptions.stillDirty.set(idWithoutSuffix(id), ANIMATION_DIRTY_FRAMES);
  return outerRadius;
}

/**
 * Lays out and emits a run of glyphs, walking from the last to the first.
 *
 * Three layouts, chosen by the caller and by `options.glyphsAlongLink`:
 *
 * - **along an arc** (`centreOnAnchor`, an anchor with a radius, glyphs-along-link): the row is bent
 *   to follow the link's curvature and centred on the anchor;
 * - **along a tangent** (`centreOnAnchor`, glyphs-along-link, no radius): a straight row rotated to
 *   the link's direction, centred on the anchor;
 * - **horizontal** (everything else): a straight horizontal row, centred on the anchor when
 *   `centreOnAnchor` is set, and otherwise ending just before it — which is the case where the
 *   glyphs sit to the left of a label.
 *
 * ### Why the walk runs backwards
 * `emitGlyphRow` positions from the row's right-hand end and steps left. That is the direction the
 * *anchor* is defined from in the non-centred case — the row abuts the label, so its right edge is
 * the known quantity and its left edge depends on how many glyphs there are. Running forwards would
 * mean measuring the whole row first just to find the start. The centred cases pre-shift the start
 * by half the row and then use the same backwards walk, so there is only one traversal to reason
 * about.
 *
 * ### The half-angle step, which looks like a double-decrement bug and is not
 * On the arc path, `advanceX` and `advanceY` each decrement the shared angle cursor by
 * `asin(chord / 2R)` — so it moves *twice* per gap. That is correct: `asin(chord / 2R)` is the
 * **half**-angle subtended by a chord of that length, and the full angle is twice it. The ordering
 * matters and is deliberate: `advanceX` decrements *before* reading the angle and `advanceY` reads
 * *before* decrementing, so both components are evaluated at the same intermediate angle and the
 * pair lands exactly one full chord-angle further round. Swapping either would shear the row.
 *
 * The initial sweep loop sums the same half-angles, so `halfSweep` is genuinely half the row's total
 * angular span; `2 * R * sin(halfSweep / 2)` is then the chord across that half span, which is the
 * displacement needed to move from the row's centre to its end.
 *
 * Scale is applied to the chord but *not* inside `asin`, so the angles come from unscaled glyph
 * radii while the resulting offsets are scaled. Transcribed as found: at the scale of one glyph
 * against a link's arc radius the difference is sub-pixel, and correcting it would move every
 * along-arc glyph.
 *
 * ### The backing discs are drawn in a separate pass
 * When `drawBackingDiscs` is set, a full traversal emits white discs before a second traversal emits
 * the glyphs, rather than doing both per glyph. It has to be that way: adjacent glyphs in a row
 * overlap, so interleaving would let one glyph's backing paint over its neighbour.
 *
 * @param {object} emitter primitive emitter
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {object[]} [glyphs]
 * @param {number} x anchor
 * @param {number} y anchor
 * @param {number} scale
 * @param {boolean} centreOnAnchor centre the row on the anchor rather than ending before it
 * @param {boolean} drawBackingDiscs emit white discs behind the row first
 * @param {string} baseId owning item
 * @param {string} [subIdSuffix] label key, for glyphs belonging to a secondary label
 * @param {object} anchorPosition reads `R`, `signf`, `tangent`, `tdx`, `tdy`
 * @param {Function} editColour supplies the backing discs' fill
 * @param {object} viewOptions
 * @param {object} options reads `glyphsAlongLink`
 * @param {number} anchorIndex
 * @param {{getImage: Function}} imageStore
 */
export function emitGlyphRow(
  emitter, measureContext, glyphs, x, y, scale, centreOnAnchor, drawBackingDiscs,
  baseId, subIdSuffix, anchorPosition, editColour, viewOptions, options, anchorIndex, imageStore,
) {
  const row = glyphs || [];
  let angleCursor;
  let startX = x;
  let startY = y;
  let startAngle = 0;

  // See the module comment: the second argument is never a combo context at any site here.
  const gapBetween = (left, right) => glyphRadius(left, glyphs) + GLYPH_GAP
    + glyphRadius(right, glyphs);

  let advanceX = (left, right) => gapBetween(left, right) * scale;
  let advanceY = () => 0;

  if (centreOnAnchor) {
    if (anchorPosition.R && options.glyphsAlongLink) {
      const sign = anchorPosition.signf;
      const radius = anchorPosition.R;
      const spanOf = (left, right) => glyphRadius(left, radius) + GLYPH_GAP
        + glyphRadius(right, radius);
      let halfSweep = 0;
      startAngle = anchorPosition.tangent;
      for (let index = 0; index < row.length - 1; index++) {
        halfSweep += sign * Math.asin(spanOf(row[index], row[index + 1]) / (2 * radius));
      }
      const endAngle = startAngle + halfSweep / 2;
      const chord = 2 * sign * radius * Math.sin(halfSweep / 2) * scale;
      startX += sign * chord * -Math.sin(endAngle);
      startY += sign * chord * Math.cos(endAngle);
      startAngle += halfSweep;
      advanceX = (left, right) => {
        angleCursor -= sign * Math.asin(spanOf(left, right) / (2 * radius));
        return spanOf(left, right) * scale * -sign * Math.sin(angleCursor);
      };
      advanceY = (left, right) => {
        const component = sign * Math.cos(angleCursor);
        angleCursor -= sign * Math.asin(spanOf(left, right) / (2 * radius));
        return spanOf(left, right) * scale * component;
      };
    } else {
      let rowLength = 0;
      for (let index = 0; index < row.length - 1; index++) {
        rowLength += gapBetween(row[index], row[index + 1]) * scale;
      }
      if (options.glyphsAlongLink) {
        advanceX = (left, right) => gapBetween(left, right) * scale * anchorPosition.tdx;
        advanceY = (left, right) => gapBetween(left, right) * scale * anchorPosition.tdy;
        startX += (rowLength * anchorPosition.tdx) / 2;
        startY += (rowLength * anchorPosition.tdy) / 2;
      } else {
        startX += rowLength / 2;
      }
    }
  } else if (row.length > 0) {
    startX -= (glyphRadius(row[row.length - 1], measureContext) + GLYPH_LABEL_GAP) * scale;
  } else {
    // An empty row still shifts, by the radius of a *default* glyph. The shift is also unscaled
    // here, unlike every other branch — transcribed as found.
    startX -= glyphRadius({}, measureContext) + GLYPH_LABEL_GAP;
  }

  /** Walks the row from last to first, calling `visit(glyph, x, y)`. */
  function traverse(visit) {
    angleCursor = startAngle;
    for (let index = row.length - 1, cursorX = startX, cursorY = startY; index >= 0; index--) {
      visit(row[index], cursorX, cursorY);
      if (index > 0) {
        cursorX -= advanceX(row[index - 1], row[index]);
        cursorY -= advanceY(row[index - 1], row[index]);
      }
    }
  }

  if (centreOnAnchor && drawBackingDiscs) {
    traverse((glyph, discX, discY) => {
      emitter.circle(
        discX, discY, glyphRadius(glyph) * scale * BACKING_DISC_FACTOR,
        NAMED_COLORS.white, -1, editColour(), true, baseId, anchorIndex, undefined, false,
      );
    });
  }

  let slot = 0;
  traverse((glyph, glyphX, glyphY) => {
    let id = baseId + ID_SUFFIX_SEPARATOR + slot;
    if (subIdSuffix) id += `-${subIdSuffix}`;
    emitGlyph(
      emitter, measureContext, id, glyphX, glyphY, scale, glyph,
      viewOptions, options, anchorIndex, imageStore,
    );
    slot++;
  });
}
