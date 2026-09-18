/**
 * The SVG export plugin.
 *
 * Assembles an `<svg>` document by letting each chart primitive write itself, then serialises it to a blob.
 * Ties together `svgShapes.js`, `svgTextAndImages.js` and `exportFonts.js`.
 *
 * Artifact provenance: `aA` -> `createSvgExportPlugin` (16608-16833), including its font embedding
 * (`l` -> `appendFontFace`, `c` -> `embedFonts`).
 */

import { forEachValue } from '../chart/coreUtils.js';
import { EXPORT_ERRORS, FONT_DATA_URI_ENCODING, loadFonts, warnAboutFallbacks } from '../core/exportFonts.js';
import { arrayBufferToBase64, createSvgElement, SVG_FONT_FORMATS, SVG_NAMESPACE } from '../core/svgElements.js';
import {
  appendArc, appendBezier, appendCircle, appendLine, appendPath, appendRectangle,
} from '../core/svgShapes.js';
import {
  addLinearGradient, appendImage, appendText, appendTriangle, cutOutClipPath,
} from './svgTextAndImages.js';

/** Prefix of a font data URI. Must match `exportFonts`' expectations. */
const FONT_DATA_URI_PREFIX = 'data:application/font-';

/** Suffix marking a bold font key, and its length, used to derive the regular key. */
const BOLD_SUFFIX = '-bold';

/**
 * Emits an `@font-face` rule embedding one font.
 *
 * A `<style>` element per font rather than one combined block — the artifact creates a fresh element each
 * call, so the `+=` on its `textContent` is always an assignment. Preserved: several small style elements
 * are equivalent to one large one, and keeping them separate means a malformed rule cannot corrupt the
 * others.
 *
 * The `format()` hint uses SVG's name for the format where it differs from the file extension (`ttf` ->
 * `truetype`), falling through to the extension otherwise.
 *
 * @param {Element} defs
 * @param {string} fontFamily
 * @param {{src: string, format: string}} font
 */
export function appendFontFace(defs, fontFamily, font) {
  const style = document.createElementNS(SVG_NAMESPACE, 'style');
  const format = SVG_FONT_FORMATS[font.format] || font.format;

  style.setAttribute('type', 'text/css');
  style.textContent += `
    @font-face {
      font-family: ${fontFamily};
      src: url("${font.src}") format("${format}");
    }`;

  defs.appendChild(style);
}

/**
 * Fetches the caller's fonts and records each as an embeddable data URI.
 *
 * Two intake paths. A fetched font arrives as an `ArrayBuffer` and is base64-encoded into a data URI here;
 * a font the caller already supplied as a data URI is recorded as-is, since re-encoding it would be
 * pointless.
 *
 * **A bold-only font also becomes the regular face.** If `family-bold` was supplied and `family` was not,
 * the bold entry is copied to the plain key — so text in that family renders in the bold face rather than
 * falling back to a system font entirely. That is why `warnAboutFallbacks` has a distinct
 * `REGULAR_WEIGHT` message: the text is not lost, it is emboldened.
 *
 * @param {Object<string, object[]>} fontDefinitions
 * @param {object[]} warnings appended to
 * @param {Object<string, object>} embeddedFonts OUTPUT — key -> `{src, format}`
 * @param {Function} onDone
 */
export function embedFonts(fontDefinitions, warnings, embeddedFonts, onDone) {
  loadFonts(
    fontDefinitions,
    warnings,
    (key, buffer, format) => {
      const base64 = arrayBufferToBase64(buffer);
      embeddedFonts[key] = {
        src: `${FONT_DATA_URI_PREFIX}${format};${FONT_DATA_URI_ENCODING}${base64}`,
        format,
      };

      // A bold face standing in for a missing regular one.
      const isBold = key.slice(-BOLD_SUFFIX.length) === BOLD_SUFFIX;
      const regularKey = key.slice(0, -BOLD_SUFFIX.length);
      if (isBold && !embeddedFonts[regularKey]) {
        embeddedFonts[regularKey] = embeddedFonts[key];
      }
    },
    onDone,
    (key, fontSpec, format) => {
      embeddedFonts[key] = { src: fontSpec.src, format };
    },
  );
}

/**
 * Builds the SVG export plugin.
 *
 * @param {object} imageLookup supplies `getSVG` and `getDataUri`
 * @param {object} primitiveTypes the primitive-type constants (`y`, `b`, `wf.path` in the artifact)
 * @returns {object} a plugin descriptor
 */
export function createSvgExportPlugin(imageLookup, primitiveTypes) {
  /** Fonts successfully embedded, keyed by family (and `family-bold`). */
  let embeddedFonts = {};
  /** Families that will fall back, for the warning report. */
  let fallbackFonts = {};
  /** Families actually used, so only those get `@font-face` rules emitted. */
  let usedFonts = {};
  let warnings = [];
  /** The document's `<defs>`, where gradients, clip paths and font faces live. */
  let defs;
  /** Counter making each gradient id unique. */
  let gradientSequence = 0;

  const addGradient = gradient => {
    const id = addLinearGradient(defs, gradient, gradientSequence);
    gradientSequence += 1;
    return id;
  };

  const textState = () => ({
    embeddedFonts,
    fallbackFonts,
    boldFonts: usedFonts,
  });

  /**
   * Primitive type -> emitter.
   *
   * `smootharea` is deliberately a no-op: it is a canvas-only fill effect with no SVG equivalent, and
   * omitting it is better than approximating it.
   */
  const emitters = {
    [primitiveTypes.arc]: (parent, primitive) => appendArc(parent, primitive, addGradient),
    [primitiveTypes.bezier]: (parent, primitive) => appendBezier(parent, primitive, addGradient),
    [primitiveTypes.circle]: (parent, primitive) => appendCircle(parent, primitive),
    [primitiveTypes.rect]: (parent, primitive) => appendRectangle(parent, primitive, addGradient),
    [primitiveTypes.line]: (parent, primitive) => appendLine(parent, primitive, addGradient),
    [primitiveTypes.triangle]: (parent, primitive) => appendTriangle(parent, primitive),
    [primitiveTypes.text]: (parent, primitive) => appendText(parent, primitive, textState()),
    [primitiveTypes.image]: (parent, primitive) => appendImage(parent, primitive, imageLookup),
    [primitiveTypes.path]: (parent, primitive) => appendPath(parent, primitive, addGradient),
    [primitiveTypes.smootharea]: () => {},
  };

  return {
    pluginType: 'export-image',
    name: 'svg',

    load(request, collectedWarnings, onReady) {
      const { width, height, fonts } = request;

      const root = createSvgElement('svg', {
        width: `${width}`,
        height: `${height}`,
        // Both explicit size and viewBox: the size makes it render at the requested dimensions, the
        // viewBox makes it scale if a consumer overrides them.
        viewBox: `0 0 ${width} ${height}`,
      });

      let backdrop = document.createElementNS(SVG_NAMESPACE, 'g');
      let target = root;
      if (!target) throw new Error(EXPORT_ERRORS.SVG);

      embeddedFonts = {};
      fallbackFonts = {};
      usedFonts = {};
      warnings = collectedWarnings;
      gradientSequence = 0;

      defs = document.createElementNS(SVG_NAMESPACE, 'defs');
      root.appendChild(defs);

      // RECONSTRUCTION (signature 16). The artifact reads `r.appendChild(r(t, []))`, calling the `<defs>`
      // element. `cutOutClipPath` is meanwhile declared and never called, while `appendImage` references
      // its id — so the clip path must be registered here or every cut-out image would clip to nothing.
      defs.appendChild(cutOutClipPath());

      const renderer = {
        drawPrimitive(primitive) {
          const emit = emitters[primitive.type];
          emit(target, primitive);
        },

        drawToBackground() {
          target = backdrop;
        },

        drawToForeground() {
          target = root;
        },

        /**
         * Attaches the backdrop group at the requested opacity, then starts a fresh one.
         *
         * Unlike the canvas exporter this composites nothing — opacity is a group attribute, so the
         * backdrop simply becomes a translucent `<g>` in the document and the SVG renderer does the work.
         */
        commitBackground() {
          if (!backdrop || !root) throw new Error(EXPORT_ERRORS.FAILED);
          backdrop.setAttribute('opacity', `${request.backgroundAlpha}`);
          root.appendChild(backdrop);
          backdrop = document.createElementNS(SVG_NAMESPACE, 'g');
        },

        /**
         * Emits `@font-face` rules, serialises, and reports a blob URL.
         *
         * Font faces are written **last**, and only for families actually used — a font that was embedded
         * but never drawn with adds nothing but bytes.
         */
        finish(onComplete) {
          if (!root) throw new Error(EXPORT_ERRORS.FAILED);

          Object.keys(usedFonts).forEach(family => {
            appendFontFace(defs, family, embeddedFonts[family]);
          });

          const markup = new XMLSerializer().serializeToString(root);
          const blob = new Blob([markup], { type: 'image/svg+xml' });

          warnAboutFallbacks(warnings, fallbackFonts);

          if (!blob) throw new Error(EXPORT_ERRORS.FAILED);
          onComplete({ url: URL.createObjectURL(blob), warnings });
        },
      };

      // Fonts must be embedded before anything is drawn, since the text emitter consults
      // `embeddedFonts` to choose a family.
      if (fonts) embedFonts(fonts, warnings, embeddedFonts, () => { onReady(renderer); });
      else onReady(renderer);
    },
  };
}

/**
 * A diagnostic export plugin that emits the primitive stream as JSON.
 *
 * Not a real output format — it exists so the primitive stream itself can be inspected and compared, which
 * is the only way to test the renderer's output without rasterising and diffing images.
 *
 * The background is represented by **markers rather than nesting**: a `background-start`, the backdrop's
 * primitives inline, then a `background-end`. That keeps the stream flat and comparable.
 *
 * Artifact provenance: `lA` -> `createTestExportPlugin` (16836-16858).
 *
 * @returns {object} a plugin descriptor
 */
export function createTestExportPlugin() {
  return {
    pluginType: 'export-image',
    name: 'test',

    load(request, collectedWarnings, onReady) {
      const backgroundAlpha = request.backgroundAlpha;
      const stream = [];
      const backdrop = [];

      // Font definitions are flattened into the stream so the fixture records what was asked for.
      if (request.fonts) {
        forEachValue(request.fonts, (faces, fontFamily) => {
          faces.forEach(face => {
            stream.push({ type: 'font', fontFamily, ...face });
          });
        });
      }

      let target = stream;
      if (!target || !backdrop) throw new Error(EXPORT_ERRORS.FAILED);

      onReady({
        drawPrimitive(primitive) {
          target.push(primitive);
        },
        drawToBackground() {
          target = backdrop;
        },
        drawToForeground() {
          target = stream;
        },
        commitBackground() {
          stream.push(
            { type: 'background-start', backgroundAlpha },
            ...backdrop,
            { type: 'background-end' },
          );
        },
        finish(onComplete) {
          const blob = new Blob([JSON.stringify(stream)], { type: 'application/json' });
          onComplete({ url: URL.createObjectURL(blob), warnings: collectedWarnings });
        },
      });
    },
  };
}
