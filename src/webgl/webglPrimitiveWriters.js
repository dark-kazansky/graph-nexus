/**
 * The text atlas builder, and the vertex writers for text, arrowhead and triangle primitives.
 *
 * Artifact provenance (26737-27207):
 *
 *   `bC` -> `DEFAULT_ATLAS_FONT_SIZE`   (26737)
 *   `xC` -> `glyphResolver`             (26738)
 *   `vC` -> `MAX_ATLAS_TEXTURE_SIZE`    (26739)
 *   `AC` -> `GLYPH_PADDING`             (26739)
 *   `wC` -> `atlasFontSize`             (26740)
 *   `MC` -> `DESCENDER_FACTOR`          (26741)
 *   `IC` -> `CHANNEL_FILL_STYLES`       (26741)
 *   `EC` -> `atlasBaselineOffset`       (26742)
 *   `CC` -> `buildTextAtlas`  (26743-26749)
 *   `SC` -> `createAtlasBankContext`  (26750-26755)
 *   `LC` -> `buildAtlasesForFonts`  (26756-26759)
 *   `BC` -> `chooseAtlasTextureSize`  (26760-26772)
 *   `TC` -> `measureFontGlyphRunWidth`  (26773-26783)
 *   `RC` -> `layoutAndDrawAtlases`  (26784-26819)
 *   `YC` -> `atlasContextForBank`  (26820-26825)
 *   `ZC` -> `drawFontGlyphs`  (26826-26843)
 *   `DC` -> `layoutFontGlyphs`  (26844-26880)
 *   `OC` -> `DEFAULT_GLYPH_SCALE`  (26881)
 *   `PC` -> `writeGlyphQuadTexture`  (26882-26884)
 *   `FC` -> `writeTextQuads`  (26885-26903)
 *   `GC` -> `packTextPrimitive`  (26904-26910)
 *   `zC` -> `ARROWHEAD_LINE_TYPE`  (26911)
 *   `VC` -> `ARROWHEAD_ARC_VERTICES`  (26911)
 *   `XC` -> `writeArrowheadArcShadow`  (26912-26921)
 *   `WC` -> `writeArrowheadArcCore`  (26922-26934)
 *   `NC` -> `writeArrowheadArcPositions`  (26935-26956)
 *   `UC` -> `writeArrowheadArcColours`  (26957-26970)
 *   `jC` -> `packArrowheadArc`  (26971-26979)
 *   `KC` -> `writeArrowheadElement`  (26980-27074)
 *   `HC` -> `packArrowhead`  (27075-27078)
 *   `QC` -> `TRIANGLE_VERTICES`  (27079)
 *   `JC` -> `packTriangle`  (27080-27200)
 *   `_C` -> `packTrianglePrimitive`  (27201-27207)
 *
 * Two unrelated jobs sit in this span and are kept together because the artifact keeps them together:
 * the *build* side rasterises every glyph of every configured font into a small set of canvases, and
 * the *write* side turns primitives into interleaved vertex attributes that reference those canvases.
 *
 * ### The atlas packs four glyph sets into one RGB(A) texture
 * A glyph is drawn in one of four fill styles — pure red, pure green, pure blue, or fully transparent
 * (`CHANNEL_FILL_STYLES`). Compositing is `'lighter'`, so three glyph sets can occupy the *same*
 * texels in different channels without interfering, and the fragment shader picks the channel with
 * `colourComponent`. When all three channels of a bank are full the builder moves to the next bank, of
 * which there are three (0, 1, 2). That is 9 channel-planes before the font size is halved and the
 * whole build restarts.
 *
 * The fourth style, `rgba(0,0,0,0)`, is never selected by `colourComponent` (which only reaches 2); it
 * exists as the array's terminator. `layoutFontGlyphs`' first write is `fillStyle = 'black'`, i.e. a
 * measure-only pass — `layoutFontGlyphs` positions glyphs, `drawFontGlyphs` paints them.
 *
 * ### Layout rows
 * A glyph advances `x` by its measured width plus `GLYPH_PADDING`. On overflow the row advances by
 * `atlasFontSize + atlasBaselineOffset`; on running out of rows the channel advances, then the bank.
 * `atlasBaselineOffset` is `GLYPH_PADDING + DESCENDER_FACTOR * atlasFontSize`, the room a descender
 * needs below the baseline, which is also why `v2` is `(y - atlasFontSize * DESCENDER_FACTOR) / size`.
 *
 * ### Buffer layouts written here
 *
 * **Text** (`writeTextQuads` / `writeGlyphQuadTexture`) writes one quad per glyph through
 * `webglQuadPacking.js`, so the layout is that module's quad layout: 6 vertices, positions
 * `x, y, width, anchorOffset` (4 floats), colours 4 bytes, shadow 3 bytes + corner, texture 14 floats.
 * `writeGlyphQuadTexture`'s contribution is which values go in the texture slots: the glyph's atlas uv
 * in `.xy`, the *glyph box size* in `.zw` (all four set to the same `size`), `bankX = textureBank` and
 * `bankY = colourComponent`, and zero for radius, angles, corner radii and text height.
 *
 * **Arrowhead arcs** (`packArrowheadArc`) write 3 vertices into the arc buffers:
 *
 * | buffer | per vertex | contents |
 * |---|---|---|
 * | `positionData` | 6 floats | `x1, y1, x2, y2, x3, y3` — the whole triangle, repeated |
 * | `colourData` | 8 bytes | `r, g, b, a * alpha` written **twice** (colour and colour2) |
 * | `shadowData` | 4 bytes | `r, g, b, ARROWHEAD_LINE_TYPE + vertexIndex` |
 * | `coreData` | 3 floats | barycentric `(0,1,0)`, `(1,0,0)`, `(0,0,1)` |
 *
 * The line type is `5, 6, 7` rather than one constant: the arc shader reads it to know which of the
 * three corners it is expanding, and the base 5 puts it past the ordinary link line types.
 *
 * **Arrowhead lines and beziers** (`writeArrowheadElement`) write into a single interleaved element
 * buffer viewed as both `Float32Array` (`elementData`) and `Uint8Array` (`elementIntegerData`). The
 * float part is 6 floats — the three corners — and the integer part starts `vertexFloats` floats in,
 * where `vertexFloats` is 6 for lines and 10 for beziers. Per vertex, 16 bytes at that offset:
 * `0-3` the barycentric triple plus a corner number, `4-7` colour with scaled alpha, `8-11` the same
 * colour again (colour2), `12-15` the shadow RGB plus `ARROWHEAD_LINE_TYPE`. The float cursor advances
 * `vertexFloats + 4` per vertex — the 4 being the 16 integer bytes expressed in floats.
 *
 * **Triangles** (`packTriangle`) write 3 vertices into the triangle buffers:
 *
 * | buffer | per vertex | contents |
 * |---|---|---|
 * | `positionData` | 4 floats | `x, y, 0, anchorOffset` |
 * | `colourData` | 4 bytes | `r, g, b, a * alpha` |
 * | `shadowData` | 4 bytes | `r, g, b, 0` |
 * | `textureData` | 14 floats | barycentric triple, `0`, then `textureBank`, then ten zeroes |
 *
 * A triangle carries no texture, so slot 4 of the texture attribute is reused to pass the caller's
 * `textureBank` marker (`-2` from `packTrianglePrimitive`) and everything after it is zero. The
 * barycentric triple in slots 0-2 is what lets the fragment shader antialias the three edges.
 */
import { forEachValue, toCallback } from '../chart/coreUtils.js';
import { containsArabic } from '../core/unicode.js';
import { LinkShape } from '../core/constants.js';
import { createDebugCanvas } from '../core/imageRecolouring.js';
import {
  DEFAULT_FONT_SIZE,
  REFERENCE_FONT_SIZE,
  FALLBACK_FONT_FAMILY,
} from '../chart/textMeasurement.js';
import {
  OPAQUE_WHITE,
  TRANSPARENT_BLACK,
  shadowColourFor,
  writeQuadColours,
  writeQuadPositions,
  writeQuadShadow,
  writeQuadTexture,
} from '../core/webglQuadPacking.js';
// `mC` (26696) is owned by `webglLineWriters.js` as `packRectangleQuad`. Its parameter order was
// verified against both that declaration and the artifact call at 26907:
//   (primitive, x1, y1, x2, y2, colour, layer, itemPrimitives, alpha, borderWidth, shapeKind,
//    force, rebuildLevel, margins, cornerRadii = [0, 0, 0, 0], textHeight = 0)
import { packRectangleQuad as packRectangle } from './webglLineWriters.js';

/* --------------------------------------------------------------- constants */

/** `bC`. The font size glyphs are rasterised at before any halving. */
const DEFAULT_ATLAS_FONT_SIZE = 128;
/** `vC`. Beyond this the texture stops growing and the font size shrinks instead. */
const MAX_ATLAS_TEXTURE_SIZE = 4096;
/** `AC`. Horizontal gap between glyphs, and the left margin of every row. */
const GLYPH_PADDING = 16;
/** `MC`. Fraction of the font size reserved below the baseline for descenders. */
const DESCENDER_FACTOR = 0.25;
/**
 * `IC`. One fill style per colour channel, so three glyph sets share one bank's texels.
 * The fourth entry is never selected — `colourComponent` only ever reaches 2.
 */
const CHANNEL_FILL_STYLES = [
  'rgba(255,0,0,1)',
  'rgba(0,255,0,1)',
  'rgba(0,0,255,1)',
  'rgba(0,0,0,0)',
];
/**
 * Arabic presentation forms are drawn at 11/14 of the nominal size, the same ratio
 * `textMeasurement.js` applies to their line height. The artifact spells it as the decimal
 * `0.7857142857142857`.
 */
const ARABIC_SIZE_FACTOR = 0.7857142857142857;
/** `OC`. `DEFAULT_FONT_SIZE / DEFAULT_ATLAS_FONT_SIZE`, i.e. 14/128, written out in the artifact. */
const DEFAULT_GLYPH_SCALE = 0.109375;
/** `zC`. Base line type for arrowhead vertices; the three corners use 5, 6 and 7. */
const ARROWHEAD_LINE_TYPE = 5;
/** `VC`. */
const ARROWHEAD_ARC_VERTICES = 3;
/** `QC`. */
const TRIANGLE_VERTICES = 3;
/** Number of texture banks the builder may use, i.e. banks 0, 1 and 2. */
const ATLAS_BANK_LIMIT = 2;
/** Below this rasterised font size the build gives up rather than halving again. */
const MIN_ATLAS_FONT_SIZE = 32;

/* ------------------------------------------------------------------- state */

/** `xC`. The glyph resolver (`createGlyphResolver`) the current build reads its glyph set from. */
let glyphResolver;
/** `wC`. The size glyphs are currently being rasterised at; halved when the atlas overflows. */
let atlasFontSize = DEFAULT_ATLAS_FONT_SIZE;
/** `EC`. Vertical room below a baseline: padding plus the descender allowance. */
let atlasBaselineOffset;

/* ------------------------------------------------------------------- build */

/**
 * `CC`. Entry point: rasterises every glyph of `fontFamiliesByName` into a fresh set of atlases.
 *
 * Resets the font size to the default first, so a rebuild after a previous overflow starts large
 * again rather than inheriting the halved size.
 *
 * @param {object} fontFamiliesByName keys are CSS font-family strings
 * @param {object} resolver a `createGlyphResolver` result
 * @param {boolean} showDebugCanvases attach the atlas canvases to the document
 */
export function buildTextAtlas(fontFamiliesByName, resolver, showDebugCanvases) {
  // The artifact's `const o = t` — a redundant alias, kept only as the argument below.
  const fontFamilies = fontFamiliesByName;
  glyphResolver = resolver;
  atlasFontSize = DEFAULT_ATLAS_FONT_SIZE;
  atlasBaselineOffset = GLYPH_PADDING + DESCENDER_FACTOR * atlasFontSize;
  return buildAtlasesForFonts(fontFamilies, showDebugCanvases);
}

/**
 * `SC`. Creates one bank's canvas and clears it to opaque black.
 *
 * Black, not transparent: the atlas is read additively, so an empty texel must contribute nothing to
 * any channel, and `rgb(0,0,0)` is that.
 */
export function createAtlasBankContext(textureSize, bankIndex, showDebugCanvases) {
  const context = createDebugCanvas(textureSize, bankIndex, showDebugCanvases, 'text');
  context.fillStyle = 'black';
  context.fillRect(0, 0, textureSize, textureSize);
  return context;
}

/**
 * `LC`. Chooses a texture size, runs the layout, and exposes a per-font glyph lookup.
 *
 * `glyphInfo` is passed in empty and filled by `layoutAndDrawAtlases`, which is why the accessor can
 * close over it before it has any content.
 */
export function buildAtlasesForFonts(fontFamiliesByName, showDebugCanvases) {
  const fontNames = Object.keys(fontFamiliesByName);
  const textureSize = chooseAtlasTextureSize(fontNames);
  const glyphInfo = {};
  return Object.assign(
    layoutAndDrawAtlases(glyphInfo, fontNames, textureSize, showDebugCanvases),
    { getGlyphInfoForFont: fontName => glyphInfo[fontName] },
  );
}

/**
 * `BC`. Picks the smallest power-of-two texture that plausibly holds every glyph.
 *
 * The total advance of every glyph of every font, in both weights, is divided by 3 because three
 * colour channels share the same texels, and the row height used is `atlasFontSize +
 * atlasBaselineOffset`. Doubling continues while more than 3 rows' worth of area would be needed —
 * a deliberate over-estimate, since a real packing wastes the tail of every row.
 */
export function chooseAtlasTextureSize(fontNames) {
  let totalAdvance = 0;
  const measuringContext = document.createElement('canvas').getContext('2d');
  for (let index = 0, count = fontNames.length; index < count; index++) {
    const glyphs = glyphResolver.getNonEmojiGlyphs();
    const fontName = fontNames[index];
    totalAdvance += measureFontGlyphRunWidth(measuringContext, glyphs, fontName, false);
    totalAdvance += measureFontGlyphRunWidth(measuringContext, glyphs, fontName, true);
  }
  const requiredArea = (atlasFontSize + atlasBaselineOffset) * totalAdvance / 3;
  let textureSize = 256;
  for (; requiredArea / (textureSize * textureSize) > 3;) textureSize *= 2;
  return textureSize;
}

/**
 * `TC`. Total advance of every glyph in one font and weight, padding included.
 */
export function measureFontGlyphRunWidth(context, glyphs, fontName, isBold) {
  let glyphSize;
  let totalAdvance = 0;
  const weightPrefix = isBold ? 'bold ' : '';
  for (let index = 0, count = glyphs.length; index < count; index++) {
    const glyph = glyphs[index];
    glyphSize = containsArabic(glyph)
      ? Math.floor(atlasFontSize * ARABIC_SIZE_FACTOR)
      : atlasFontSize;
    context.font = `${weightPrefix + glyphSize}px ${fontName}, ${FALLBACK_FONT_FAMILY}`;
    totalAdvance += context.measureText(glyph).width + GLYPH_PADDING;
  }
  return totalAdvance;
}

/**
 * `RC`. Lays out every glyph, then paints them, then pads the bank list out to three banks.
 *
 * ### The retry loop
 * `layoutFontGlyphs` throws when it runs out of banks. The handler doubles the texture size, and once
 * that hits `MAX_ATLAS_TEXTURE_SIZE` halves the font size instead, until the font size would drop
 * below 32 — at which point it logs and gives up, leaving the caller with a partial atlas.
 *
 * REPAIRED. The artifact's retry line is
 *
 *     r(t, []);
 *
 * where `r` is the *number* `textureSize` (`let i, r = n`), so calling it throws `TypeError`. The
 * surrounding code is unambiguous about intent: the size has just been grown, the thrown message is
 * `"...restarting build with larger Texture"`, and `layout` is idempotent (it resets `scratch` and
 * `cursor` on entry). So the line is the retry, and it is expressed here as re-entering the same
 * `toCallback` wrapper. The two arguments `(t, [])` have no counterpart in any signature in the span
 * and are dropped.
 *
 * @param {object} glyphInfo filled in place: `glyphInfo[fontName][glyph + weightSuffix]`
 */
export function layoutAndDrawAtlases(glyphInfo, fontNames, initialTextureSize, showDebugCanvases) {
  let cursor;
  let textureSize = initialTextureSize;
  let atlases = [];

  const layout = () => {
    atlases = [];
    cursor = { x: GLYPH_PADDING, y: atlasBaselineOffset, colourComponent: 0, textureBank: 0 };
    for (let index = 0, count = fontNames.length; index < count; index++) {
      glyphInfo[fontNames[index]] = glyphInfo[fontNames[index]] || {};
      layoutFontGlyphs(
        atlases, textureSize, glyphInfo, cursor, fontNames[index], false, showDebugCanvases,
      );
      layoutFontGlyphs(
        atlases, textureSize, glyphInfo, cursor, fontNames[index], true, showDebugCanvases,
      );
    }
  };

  const attemptLayout = () => {
    toCallback(layout, error => {
      if (error) {
        textureSize *= 2;
        if (textureSize > MAX_ATLAS_TEXTURE_SIZE) {
          atlasFontSize /= 2;
          atlasBaselineOffset = GLYPH_PADDING + DESCENDER_FACTOR * atlasFontSize;
        }
        if (atlasFontSize < MIN_ATLAS_FONT_SIZE) {
          console.log(
            'Number of unique text characters exceeded, try reducing the number of fonts or use canvas mode',
          );
          return;
        }
        attemptLayout();
      }
    });
  };
  attemptLayout();

  forEachValue(glyphInfo, (glyphsForFont, fontName) => {
    drawFontGlyphs(atlases, glyphInfo, fontName, false);
    drawFontGlyphs(atlases, glyphInfo, fontName, true);
  });

  // The shader samples three banks unconditionally, so any unused bank still needs a 1x1 canvas
  // bound to it. These records carry no `ctx`, which is safe because nothing draws into them.
  for (; cursor.textureBank < ATLAS_BANK_LIMIT;) {
    cursor.textureBank++;
    const context = createDebugCanvas(1, cursor.textureBank, false, 'text');
    atlases[cursor.textureBank] = {
      alphaChannel: false,
      img: context.canvas,
      texture: undefined,
      rebuild: false,
      size: 0,
    };
  }

  return { fontSize: atlasFontSize, atlases, glyphInfo };
}

/**
 * `YC`. Prepares a bank's context for additive glyph painting.
 *
 * `'lighter'` is what makes channel packing work: red, green and blue glyph sets are summed rather
 * than overwriting one another.
 */
export function atlasContextForBank(atlases, bankIndex, font) {
  const context = atlases[bankIndex].ctx;
  context.font = font;
  context.globalCompositeOperation = 'lighter';
  return context;
}

/**
 * `ZC`. Paints one font and weight's glyphs at the positions `layoutFontGlyphs` recorded.
 *
 * The baseline is `y + 0.75 * atlasFontSize`, i.e. three quarters down the row, leaving the
 * remaining quarter (`DESCENDER_FACTOR`) for descenders. Arabic glyphs are lifted 8px because they
 * are drawn at the reduced size and would otherwise sit low in the box.
 */
export function drawFontGlyphs(atlases, glyphInfo, fontName, isBold) {
  const glyphsForFont = glyphInfo[fontName];
  const weightSuffix = isBold ? 'B' : '';
  const weightPrefix = isBold ? 'bold ' : '';
  const glyphs = glyphResolver.getNonEmojiGlyphs();
  for (let index = 0; index < glyphs.length; ++index) {
    const glyph = glyphs[index];
    let baselineLift = 0;
    const placement = glyphsForFont[glyph + weightSuffix];
    if (placement) {
      let glyphSize;
      if (containsArabic(glyph)) {
        baselineLift = 8;
        glyphSize = Math.floor(atlasFontSize * ARABIC_SIZE_FACTOR);
      } else glyphSize = atlasFontSize;
      const context = atlasContextForBank(
        atlases,
        placement.textureBank,
        `${weightPrefix + glyphSize}px ${fontName}, ${FALLBACK_FONT_FAMILY}`,
      );
      context.fillStyle = CHANNEL_FILL_STYLES[placement.colourComponent];
      context.fillText(glyph, placement.x, placement.y + 0.75 * atlasFontSize - baselineLift);
    }
  }
}

/**
 * `DC`. Measures and positions one font and weight's glyphs, advancing `cursor` as it goes.
 *
 * Creates the bank's canvas on first use. Nothing is painted here — `fillStyle` is set to black
 * before measuring so that any incidental draw is invisible; `drawFontGlyphs` does the painting in a
 * second pass, after the final texture size is known.
 *
 * Throws when the last bank's last channel overflows, which the retry loop in
 * `layoutAndDrawAtlases` catches.
 *
 * @param {Array} atlases bank records, appended to as banks are needed
 * @param {number} textureSize width and height of every bank
 * @param {object} glyphInfo `glyphInfo[fontName][glyph + weightSuffix]` is written here
 * @param {object} cursor `{ x, y, colourComponent, textureBank }`, mutated
 */
export function layoutFontGlyphs(
  atlases, textureSize, glyphInfo, cursor, fontName, isBold, showDebugCanvases,
) {
  let context;
  let bank = atlases[cursor.textureBank];
  if (bank) context = bank.ctx;
  else {
    context = createAtlasBankContext(textureSize, cursor.textureBank, showDebugCanvases);
    bank = {
      alphaChannel: false,
      img: context.canvas,
      ctx: context,
      texture: undefined,
      rebuild: false,
      size: 0,
    };
    atlases[cursor.textureBank] = bank;
  }
  const weightSuffix = isBold ? 'B' : '';
  const weightPrefix = isBold ? 'bold ' : '';
  context.fillStyle = 'black';
  const glyphs = glyphResolver.getNonEmojiGlyphs();
  for (let index = 0; index < glyphs.length; ++index) {
    const glyph = glyphs[index];
    let glyphSize;
    glyphSize = containsArabic(glyph)
      ? Math.floor(atlasFontSize * ARABIC_SIZE_FACTOR)
      : atlasFontSize;
    context.font = `${weightPrefix + glyphSize}px ${fontName}, ${FALLBACK_FONT_FAMILY}`;
    const metrics = context.measureText(glyph);
    if (cursor.x + metrics.width + GLYPH_PADDING > textureSize) {
      let nextRowY = cursor.y + atlasFontSize + atlasBaselineOffset;
      if (nextRowY + atlasFontSize > textureSize) {
        nextRowY = atlasBaselineOffset;
        if (cursor.colourComponent < 2) cursor.colourComponent++;
        else {
          if (!(cursor.textureBank < ATLAS_BANK_LIMIT)) {
            throw new Error(
              'Warning: Number of unique text characters exceeded, restarting build with larger Texture',
            );
          }
          cursor.colourComponent = 0;
          cursor.textureBank++;
          context = createAtlasBankContext(textureSize, cursor.textureBank, showDebugCanvases);
          // The nominal size, not `glyphSize`: this font assignment is immediately overwritten at
          // the top of the next iteration, so only the canvas creation matters here.
          context.font = `${weightPrefix + atlasFontSize}px ${fontName}, ${FALLBACK_FONT_FAMILY}`;
          atlases.push({
            alphaChannel: false,
            img: context.canvas,
            ctx: context,
            texture: undefined,
            rebuild: false,
            size: 0,
          });
        }
        context.fillStyle = CHANNEL_FILL_STYLES[cursor.colourComponent];
      }
      cursor.x = GLYPH_PADDING;
      cursor.y = nextRowY;
    }
    glyphInfo[fontName][glyph + weightSuffix] = {
      text: glyph,
      x: cursor.x,
      y: cursor.y,
      u1: cursor.x / textureSize,
      v1: (cursor.y + atlasFontSize) / textureSize,
      u2: (cursor.x + metrics.width) / textureSize,
      v2: (cursor.y - atlasFontSize * DESCENDER_FACTOR) / textureSize,
      colourComponent: cursor.colourComponent,
      textureBank: cursor.textureBank,
      width: metrics.width,
    };
    cursor.x += metrics.width + GLYPH_PADDING;
  }
}

/* ------------------------------------------------------------------ text */

/**
 * `PC`. Writes one glyph quad's texture attributes.
 *
 * All four of `z1, w1, z2, w2` are the same `glyphBoxSize`, so the shader's `texCoord.xy /
 * texCoord.zw` resolves to a position inside the glyph box independent of where the glyph sits in the
 * atlas. `bankX` carries the texture bank and `bankY` the colour channel; radius, angles, corner
 * radii and text height are all unused by text and written as zero.
 */
export function writeGlyphQuadTexture(
  buffers, u1, v1, u2, v2, glyphBoxSize, colourComponent, textureBank,
) {
  writeQuadTexture(
    buffers, u1, v1, u2, v2,
    glyphBoxSize, glyphBoxSize, glyphBoxSize, glyphBoxSize,
    textureBank, colourComponent, 0, 0, 0, [0, 0, 0, 0], 0,
  );
}

/**
 * `FC`. Writes one text primitive's glyphs as a run of quads, left to right.
 *
 * ### The scale
 * `glyphScale` starts at `DEFAULT_GLYPH_SCALE` (14/128) and is recomputed whenever the primitive's
 * font size differs from the default. The artifact spells the recomputation as
 *
 *     s = li / o * (e.fontSize / li)
 *
 * i.e. `REFERENCE_FONT_SIZE / atlasFontSize * (fontSize / REFERENCE_FONT_SIZE)`, which reduces to
 * `fontSize / atlasFontSize`. It is transcribed in the artifact's form rather than reduced, because
 * the two divisions are not associative in floating point and the atlas uvs were computed the same
 * way. A primitive with **no** `webglFontColour` gets scale 0, collapsing every glyph quad to a point
 * — the buffer slots are still consumed, keeping later vertices aligned.
 *
 * ### The descender allowance
 * `y2` is lifted by `glyphHeight * DESCENDER_FACTOR` only for banks 0-2. Bank 3 is the placeholder
 * bank whose glyphs have no descender room reserved, so lifting it would crop them.
 *
 * @param {object} buffers a layer's `triangleBuffers`
 * @param {object} primitive the text primitive
 * @param {Array} glyphs atlas placements, in draw order
 * @param {number} atlasFontSizeForBuild the `fontSize` the atlas reports
 * @param {object} shapeList the layer's `itemPrimitives`
 * @param {number} alpha
 * @param {boolean} force
 * @param {number} rebuildLevel
 * @param {boolean} useAbsolutePosition
 */
export function writeTextQuads(
  buffers, primitive, glyphs, atlasFontSizeForBuild, shapeList, alpha,
  force, rebuildLevel, useAbsolutePosition,
) {
  if (rebuildLevel === 2 || force || useAbsolutePosition) {
    let glyphScale = DEFAULT_GLYPH_SCALE;
    let penOffset = 0;
    const fontColour = primitive.webglFontColour;
    if (fontColour) {
      if (primitive.fontSize !== DEFAULT_FONT_SIZE) {
        glyphScale = REFERENCE_FONT_SIZE / atlasFontSizeForBuild
          * (primitive.fontSize / REFERENCE_FONT_SIZE);
      }
    } else glyphScale = 0;

    const leftMargin = primitive.wmargin;
    const verticalPad = primitive.fontSize * (primitive.paddingFactor / 2);
    const left = primitive.x1;
    const baseline = primitive.y1 + primitive.yOffset + verticalPad;

    for (let index = 0, count = glyphs.length; index < count; index++) {
      const glyph = glyphs[index];
      const glyphHeight = atlasFontSizeForBuild * glyphScale;
      writeQuadShadow(buffers, TRANSPARENT_BLACK);
      writeQuadColours(buffers, fontColour, alpha);
      const glyphWidth = glyph.width * glyphScale;
      let descenderLift = 0;
      if (glyph.textureBank < 3) descenderLift = glyphHeight * DESCENDER_FACTOR;
      writeQuadPositions(
        buffers,
        left + penOffset + leftMargin, baseline + glyphHeight,
        left + (penOffset + glyphWidth) + leftMargin, baseline - descenderLift,
        0, primitive.anchorIndex, shapeList, useAbsolutePosition,
      );
      writeGlyphQuadTexture(
        buffers, glyph.u1, glyph.v1, glyph.u2, glyph.v2,
        glyphHeight, glyph.colourComponent, glyph.textureBank,
      );
      penOffset += glyphWidth;
    }
  }
}

/**
 * `GC`. Packs a text primitive: its optional backing rectangle, then its glyphs.
 *
 * When not writing, both parts must still be skipped so the buffer cursors stay aligned — one
 * `skip()` for the backing quad, `skipMany(glyphs.length)` for the run.
 *
 * The backing rectangle's height is extended by `fontSize * paddingFactor` and it is packed with
 * texture bank marker `-4`, the label-backing marker, so the shader rounds its corners the way label
 * backings are rounded.
 */
export function packTextPrimitive(
  shouldWrite, layer, primitive, alpha, force, rebuildLevel, glyphs, atlasFontSizeForBuild,
) {
  if (primitive.back) {
    if (shouldWrite) {
      const verticalPad = primitive.fontSize * primitive.paddingFactor;
      packRectangle(
        primitive, primitive.x1, primitive.y1, primitive.x2, primitive.y2 + verticalPad,
        primitive.webglBackColour, layer, primitive.itemPrimitives, alpha, 0, -4,
        force, rebuildLevel, undefined, undefined, primitive.fontSize,
      );
    } else layer.triangleBuffers.skip();
  }
  if (shouldWrite) {
    writeTextQuads(
      layer.triangleBuffers, primitive, glyphs, atlasFontSizeForBuild, primitive.itemPrimitives,
      alpha, force, rebuildLevel, layer.useAbsolutePosition,
    );
  } else layer.triangleBuffers.skipMany(glyphs.length);
}

/* -------------------------------------------------------- arrowhead arcs */

/**
 * `XC`. Three shadow vertices: RGB plus this corner's line type (5, 6, 7).
 */
export function writeArrowheadArcShadow(data, buffers, red, green, blue) {
  let at = buffers.shadowIndex;
  for (let vertex = 0; vertex < ARROWHEAD_ARC_VERTICES; vertex++) {
    data[at++] = red;
    data[at++] = green;
    data[at++] = blue;
    data[at++] = ARROWHEAD_LINE_TYPE + vertex;
  }
  buffers.shadowIndex = at;
}

/**
 * `WC`. The barycentric triple per vertex: `(0,1,0)`, `(1,0,0)`, `(0,0,1)`.
 *
 * Unrolled in the artifact rather than looped, and unrolled here too — the nine values are a fixed
 * identity-like pattern, not a computation.
 */
export function writeArrowheadArcCore(data, buffers) {
  let at = buffers.coreIndex;
  data[at++] = 0;
  data[at++] = 1;
  data[at++] = 0;
  data[at++] = 1;
  data[at++] = 0;
  data[at++] = 0;
  data[at++] = 0;
  data[at++] = 0;
  data[at++] = 1;
  buffers.coreIndex = at;
}

/**
 * `NC`. The whole triangle's six coordinates, repeated for each of the three vertices.
 *
 * Every vertex needs all three corners because the arc shader expands the arrowhead's curve from
 * them, so there is nothing to vary per vertex — the barycentric triple in `coreData` is what
 * distinguishes them.
 */
export function writeArrowheadArcPositions(data, buffers, x1, y1, x2, y2, x3, y3) {
  let at = buffers.positionIndex;
  data[at++] = x1;
  data[at++] = y1;
  data[at++] = x2;
  data[at++] = y2;
  data[at++] = x3;
  data[at++] = y3;
  data[at++] = x1;
  data[at++] = y1;
  data[at++] = x2;
  data[at++] = y2;
  data[at++] = x3;
  data[at++] = y3;
  data[at++] = x1;
  data[at++] = y1;
  data[at++] = x2;
  data[at++] = y2;
  data[at++] = x3;
  data[at++] = y3;
  buffers.positionIndex = at;
}

/**
 * `UC`. Three vertices, each carrying the colour twice — `a_colour` and `a_colour2`.
 *
 * The arc shader reads two colours so a link can fade between them along its length; an arrowhead has
 * only one, so both slots get the same value.
 */
export function writeArrowheadArcColours(data, buffers, red, green, blue, alphaChannel, alpha) {
  let at = buffers.colourIndex;
  for (let vertex = 0; vertex < ARROWHEAD_ARC_VERTICES; vertex++) {
    data[at++] = red;
    data[at++] = green;
    data[at++] = blue;
    data[at++] = alphaChannel * alpha;
    data[at++] = red;
    data[at++] = green;
    data[at++] = blue;
    data[at++] = alphaChannel * alpha;
  }
  buffers.colourIndex = at;
}

/**
 * `jC`. Packs an arc arrowhead into a layer's arc buffers.
 *
 * Two independent conditions, the same split as elsewhere: shadow, colour and core are written on a
 * full rebuild or a forced write, and positions on anything other than `rebuildLevel === 0`. That is
 * what makes a move cheap — only the positions are re-uploaded.
 */
export function packArrowheadArc(
  buffers, x1, y1, x2, y2, x3, y3, colour, shadowColour, alpha, force, rebuildLevel,
) {
  const shadowRgb = shadowColour || [0, 0, 0];
  if (force || rebuildLevel === 2) {
    writeArrowheadArcShadow(buffers.shadowData, buffers, shadowRgb[0], shadowRgb[1], shadowRgb[2]);
    writeArrowheadArcColours(
      buffers.colourData, buffers, colour[0], colour[1], colour[2], colour[3], alpha,
    );
    writeArrowheadArcCore(buffers.coreData, buffers);
  }
  if (force || rebuildLevel !== 0) {
    writeArrowheadArcPositions(buffers.positionData, buffers, x1, y1, x2, y2, x3, y3);
  }
}

/* ------------------------------------- arrowhead lines and beziers */

/**
 * `KC`. Packs a line or bezier arrowhead into a layer's interleaved element buffer.
 *
 * ### Why one buffer with two views
 * `elementData` is a `Float32Array` and `elementIntegerData` a `Uint8Array` over the *same* bytes.
 * Each vertex occupies `vertexFloats + 4` floats: the first 6 floats are the triangle's corners, the
 * bytes from float offset `vertexFloats` onwards are 16 integer bytes. `vertexFloats` is 6 for line
 * arrowheads and 10 for bezier arrowheads — a bezier's shader reads four extra floats between the
 * corners and the integer block, and those four are written by the bezier's own geometry pass, not
 * here. That is why the float cursor advances by `vertexFloats + 4` rather than by the 6 floats
 * actually written.
 *
 * The integer byte offset is `(floatCursor + vertexFloats) * Float32Array.BYTES_PER_ELEMENT`. This is
 * transcribed exactly: it is the artifact's arithmetic, and the `* 4` is what converts a float index
 * into the byte index the `Uint8Array` view wants.
 *
 * ### The three vertices
 * Only the first four integer bytes differ between them:
 *
 * | vertex | bytes 0-3 |
 * |---|---|
 * | 0 | `0, 1, 0, 0` |
 * | 1 | `1, 0, 0, 1` |
 * | 2 | `0, 0, 1, 2` |
 *
 * The first three are the barycentric triple; the fourth is the corner number. Bytes 4-7 and 8-11 are
 * the colour with scaled alpha, written twice (colour and colour2); bytes 12-15 are the shadow RGB
 * plus `ARROWHEAD_LINE_TYPE`.
 *
 * ### The index and mapping cursors advance unconditionally
 * `elementIndexIndex` and `elementMappingIndex` advance by 3 whether or not anything was written, so
 * a skipped arrowhead still occupies its three index slots. The indices themselves — `mapping`,
 * `mapping + 1`, `mapping + 2` — are only written on a rebuild.
 *
 * @param {object} buffers a layer's `lineBuffers` or `bezierBuffers`
 * @param {number} vertexFloats 6 for a line arrowhead, 10 for a bezier arrowhead
 */
export function writeArrowheadElement(
  buffers, vertexFloats, x1, y1, x2, y2, x3, y3,
  colour, shadowColour, alpha, force, rebuildLevel,
) {
  let shadowRgb;
  const floatData = buffers.elementData;
  const integerData = buffers.elementIntegerData;

  if (force || rebuildLevel === 2) {
    const indexData = buffers.elementIndex;
    const indexAt = buffers.elementIndexIndex;
    const mapping = buffers.elementMappingIndex;
    indexData[indexAt] = mapping;
    indexData[indexAt + 1] = mapping + 1;
    indexData[indexAt + 2] = mapping + 2;
    shadowRgb = shadowColour || [0, 0, 0, 0];
  }
  buffers.elementIndexIndex += 3;
  buffers.elementMappingIndex += 3;

  let floatAt;
  let byteAt;

  floatAt = buffers.elementDataIndex;
  floatData[floatAt] = x1;
  floatData[floatAt + 1] = y1;
  floatData[floatAt + 2] = x2;
  floatData[floatAt + 3] = y2;
  floatData[floatAt + 4] = x3;
  floatData[floatAt + 5] = y3;
  if (force || rebuildLevel === 2) {
    byteAt = (floatAt + vertexFloats) * Float32Array.BYTES_PER_ELEMENT;
    integerData[byteAt] = 0;
    integerData[byteAt + 1] = 1;
    integerData[byteAt + 2] = 0;
    integerData[byteAt + 3] = 0;
    integerData[byteAt + 4] = colour[0];
    integerData[byteAt + 5] = colour[1];
    integerData[byteAt + 6] = colour[2];
    integerData[byteAt + 7] = colour[3] * alpha;
    integerData[byteAt + 8] = colour[0];
    integerData[byteAt + 9] = colour[1];
    integerData[byteAt + 10] = colour[2];
    integerData[byteAt + 11] = colour[3] * alpha;
    integerData[byteAt + 12] = shadowRgb[0];
    integerData[byteAt + 13] = shadowRgb[1];
    integerData[byteAt + 14] = shadowRgb[2];
    integerData[byteAt + 15] = ARROWHEAD_LINE_TYPE;
  }
  buffers.elementDataIndex += vertexFloats + 4;

  floatAt = buffers.elementDataIndex;
  floatData[floatAt] = x1;
  floatData[floatAt + 1] = y1;
  floatData[floatAt + 2] = x2;
  floatData[floatAt + 3] = y2;
  floatData[floatAt + 4] = x3;
  floatData[floatAt + 5] = y3;
  if (force || rebuildLevel === 2) {
    byteAt = (floatAt + vertexFloats) * Float32Array.BYTES_PER_ELEMENT;
    integerData[byteAt] = 1;
    integerData[byteAt + 1] = 0;
    integerData[byteAt + 2] = 0;
    integerData[byteAt + 3] = 1;
    integerData[byteAt + 4] = colour[0];
    integerData[byteAt + 5] = colour[1];
    integerData[byteAt + 6] = colour[2];
    integerData[byteAt + 7] = colour[3] * alpha;
    integerData[byteAt + 8] = colour[0];
    integerData[byteAt + 9] = colour[1];
    integerData[byteAt + 10] = colour[2];
    integerData[byteAt + 11] = colour[3] * alpha;
    integerData[byteAt + 12] = shadowRgb[0];
    integerData[byteAt + 13] = shadowRgb[1];
    integerData[byteAt + 14] = shadowRgb[2];
    integerData[byteAt + 15] = ARROWHEAD_LINE_TYPE;
  }
  buffers.elementDataIndex += vertexFloats + 4;

  floatAt = buffers.elementDataIndex;
  floatData[floatAt] = x1;
  floatData[floatAt + 1] = y1;
  floatData[floatAt + 2] = x2;
  floatData[floatAt + 3] = y2;
  floatData[floatAt + 4] = x3;
  floatData[floatAt + 5] = y3;
  if (force || rebuildLevel === 2) {
    byteAt = (floatAt + vertexFloats) * Float32Array.BYTES_PER_ELEMENT;
    integerData[byteAt] = 0;
    integerData[byteAt + 1] = 0;
    integerData[byteAt + 2] = 1;
    integerData[byteAt + 3] = 2;
    integerData[byteAt + 4] = colour[0];
    integerData[byteAt + 5] = colour[1];
    integerData[byteAt + 6] = colour[2];
    integerData[byteAt + 7] = colour[3] * alpha;
    integerData[byteAt + 8] = colour[0];
    integerData[byteAt + 9] = colour[1];
    integerData[byteAt + 10] = colour[2];
    integerData[byteAt + 11] = colour[3] * alpha;
    integerData[byteAt + 12] = shadowRgb[0];
    integerData[byteAt + 13] = shadowRgb[1];
    integerData[byteAt + 14] = shadowRgb[2];
    integerData[byteAt + 15] = ARROWHEAD_LINE_TYPE;
  }
  buffers.elementDataIndex += vertexFloats + 4;
}

/**
 * `HC`. Dispatches an arrowhead to the buffer family its link shape uses.
 *
 * `shouldWrite` is accepted and never read — the artifact's `HC` ignores its first parameter too, and
 * the three writers it delegates to decide for themselves from `force` and `rebuildLevel`. Kept in the
 * signature because `packTrianglePrimitive` passes it positionally.
 *
 * `LinkShape.None` falls through and nothing is written, which is correct: a primitive with no
 * arrowhead never reaches here from `packTrianglePrimitive`.
 */
export function packArrowhead(shouldWrite, layer, primitive, alpha, force, rebuildLevel) {
  const { x1, y1, x2, y2, x3, y3 } = primitive;
  const shadowColour = shadowColourFor(primitive);
  if (primitive.arrowhead === LinkShape.Line) {
    writeArrowheadElement(
      layer.lineBuffers, 6, x1, y1, x2, y2, x3, y3,
      primitive.webglFillColour, shadowColour, alpha, force, rebuildLevel,
    );
  } else if (primitive.arrowhead === LinkShape.Arc) {
    packArrowheadArc(
      layer.arcBuffers, x1, y1, x2, y2, x3, y3,
      primitive.webglFillColour, shadowColour, alpha, force, rebuildLevel,
    );
  } else if (primitive.arrowhead === LinkShape.Bezier) {
    writeArrowheadElement(
      layer.bezierBuffers, 10, x1, y1, x2, y2, x3, y3,
      primitive.webglFillColour, shadowColour, alpha, force, rebuildLevel,
    );
  }
}

/* ---------------------------------------------------------- triangles */

/**
 * `JC`. Packs a free triangle into a layer's triangle buffers.
 *
 * ### Degenerate when unfilled
 * `if (!colour)` zeroes all six coordinates rather than skipping the write. Same reasoning as
 * `packQuad`: the slots must be consumed or every later vertex shifts.
 *
 * ### CPU-side rotation for absolute layers
 * The anchor offset starts as the shape list's `positionIndex[anchorIndex]`, meaning "the vertex
 * shader resolves my position from the anchor texture". When the layer positions absolutely *and* the
 * primitive is anchored, the three corners are rotated by `-rotation` and translated by the anchor's
 * position here, and the offset becomes `-1`, the "already positioned" sentinel the shader tests with
 * `anchor > -1`.
 *
 * The rotation is `sin(-rotation)` / `cos(-rotation)` and applied as
 * `x' = x * cos + y * sin`, `y' = y * cos - x * sin`, per corner, through a two-temporary swap so no
 * corner is read after being overwritten. Transcribed exactly.
 *
 * ### No `-1` guard on the anchor offset
 * `writeQuadPositions` tests `anchorSlot > -1` before reading the shape list; this reads
 * `shapeList.positionIndex[primitive.anchorIndex]` unconditionally, so an un-anchored primitive
 * (`anchorIndex === -1`) writes `undefined`, i.e. `NaN` once stored. That is the artifact's behaviour
 * and is left as-is: every caller reaching here is a triangle primitive, which the geometry pass
 * always gives an anchor index. Verified by the smoke check, not repaired.
 *
 * ### Three write conditions, not two
 * Shadow and colour on a rebuild or force; positions additionally when the layer is absolute (its
 * vertices moved); texture only on a rebuild or force.
 *
 * ### Shadow default
 * `primitive.webglShadowColour || OPAQUE_WHITE` — white, not transparent black. A triangle with no
 * hit-test colour still writes an opaque entry, and its fourth byte is 0 rather than a corner number,
 * because a triangle's three vertices are distinguished by the barycentric triple in `textureData`.
 *
 * @param {number} textureBankMarker written into texture slot 4; `-2` for a plain triangle
 * @param {object} layer the render layer, read for `triangleBuffers` and `useAbsolutePosition`
 * @param {object} shapeList the layer's `itemPrimitives`, read for `positionIndex` and `anchorBuffer`
 */
export function packTriangle(
  primitive, inputX1, inputY1, inputX2, inputY2, inputX3, inputY3,
  colour, textureBankMarker, layer, shapeList, alpha, force, rebuildLevel,
) {
  let x1 = inputX1;
  let y1 = inputY1;
  let x2 = inputX2;
  let y2 = inputY2;
  let x3 = inputX3;
  let y3 = inputY3;
  if (!colour) {
    x1 = 0;
    x2 = 0;
    x3 = 0;
    y1 = 0;
    y2 = 0;
    y3 = 0;
  }

  let anchorOffset = shapeList.positionIndex[primitive.anchorIndex];
  const shadowRgb = primitive.webglShadowColour || OPAQUE_WHITE;
  let at;
  let vertex;

  if (rebuildLevel === 2 || force) {
    const rgba = colour || OPAQUE_WHITE;
    for (vertex = 0; vertex < TRIANGLE_VERTICES; vertex++) {
      const shadowData = layer.triangleBuffers.shadowData;
      let shadowAt = layer.triangleBuffers.shadowIndex;
      shadowData[shadowAt++] = shadowRgb[0];
      shadowData[shadowAt++] = shadowRgb[1];
      shadowData[shadowAt++] = shadowRgb[2];
      shadowData[shadowAt++] = 0;
      layer.triangleBuffers.shadowIndex = shadowAt;
      const colourData = layer.triangleBuffers.colourData;
      let colourAt = layer.triangleBuffers.colourIndex;
      colourData[colourAt++] = rgba[0];
      colourData[colourAt++] = rgba[1];
      colourData[colourAt++] = rgba[2];
      colourData[colourAt++] = rgba[3] * alpha;
      layer.triangleBuffers.colourIndex = colourAt;
    }
  }

  if (layer.useAbsolutePosition && primitive.anchorIndex > -1) {
    const anchorData = shapeList.anchorBuffer.getData();
    const anchorX = anchorData[anchorOffset];
    const anchorY = anchorData[anchorOffset + 1];
    const anchorRotation = anchorData[anchorOffset + 2];
    if (anchorRotation) {
      const sin = Math.sin(-anchorRotation);
      const cos = Math.cos(-anchorRotation);
      let rotatedX = x1 * cos + y1 * sin;
      let rotatedY = y1 * cos - x1 * sin;
      x1 = rotatedX;
      y1 = rotatedY;
      rotatedX = x2 * cos + y2 * sin;
      rotatedY = y2 * cos - x2 * sin;
      x2 = rotatedX;
      y2 = rotatedY;
      rotatedX = x3 * cos + y3 * sin;
      rotatedY = y3 * cos - x3 * sin;
      x3 = rotatedX;
      y3 = rotatedY;
    }
    x1 += anchorX;
    y1 += anchorY;
    x2 += anchorX;
    y2 += anchorY;
    x3 += anchorX;
    y3 += anchorY;
    anchorOffset = -1;
  }

  if (rebuildLevel === 2 || force || layer.useAbsolutePosition) {
    at = layer.triangleBuffers.positionIndex;
    const positionData = layer.triangleBuffers.positionData;
    positionData[at++] = x1;
    positionData[at++] = y1;
    positionData[at++] = 0;
    positionData[at++] = anchorOffset;
    positionData[at++] = x2;
    positionData[at++] = y2;
    positionData[at++] = 0;
    positionData[at++] = anchorOffset;
    positionData[at++] = x3;
    positionData[at++] = y3;
    positionData[at++] = 0;
    positionData[at++] = anchorOffset;
    layer.triangleBuffers.positionIndex = at;
  }

  if (rebuildLevel === 2 || force) {
    at = layer.triangleBuffers.textureIndex;
    const textureData = layer.triangleBuffers.textureData;
    // Vertex 0: barycentric (0, 1, 0).
    textureData[at++] = 0;
    textureData[at++] = 1;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = textureBankMarker;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    // Vertex 1: barycentric (1, 0, 0).
    textureData[at++] = 1;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = textureBankMarker;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    // Vertex 2: barycentric (0, 0, 1).
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 1;
    textureData[at++] = 0;
    textureData[at++] = textureBankMarker;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    textureData[at++] = 0;
    layer.triangleBuffers.textureIndex = at;
  }
}

/**
 * `_C`. Packs a triangle primitive: an arrowhead, or up to two plain triangles.
 *
 * Fill and border are two *separate* triangles at the same coordinates, differing only in colour.
 * The shader distinguishes them by the barycentric triple and the border width the geometry pass
 * supplied, which is why no width is passed here.
 *
 * `-2` is the texture bank marker for a plain triangle in both calls.
 */
export function packTrianglePrimitive(shouldWrite, layer, primitive, alpha, force, rebuildLevel) {
  if (primitive.arrowhead) {
    packArrowhead(shouldWrite, layer, primitive, alpha, force, rebuildLevel);
  } else {
    if (primitive.isFilled) {
      packTriangle(
        primitive, primitive.x1, primitive.y1, primitive.x2, primitive.y2,
        primitive.x3, primitive.y3, primitive.webglFillColour, -2, layer,
        primitive.itemPrimitives, alpha, force, rebuildLevel,
      );
    }
    if (primitive.borderWidth > 0) {
      packTriangle(
        primitive, primitive.x1, primitive.y1, primitive.x2, primitive.y2,
        primitive.x3, primitive.y3, primitive.webglBorderColour, -2, layer,
        primitive.itemPrimitives, alpha, force, rebuildLevel,
      );
    }
  }
}
