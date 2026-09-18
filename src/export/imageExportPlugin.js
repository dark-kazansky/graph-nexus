/**
 * Exporting the chart as a raster image (PNG or JPEG).
 *
 * Draws the chart's primitives onto offscreen canvases and hands back a blob URL. The interesting part is
 * the **two-canvas arrangement**: content and background are drawn separately so the background can be
 * composited underneath at a chosen opacity, which a single canvas cannot do after the fact.
 *
 * Artifact provenance: `eA` -> `createImageExportPlugin` (16557-16593).
 */

import { EXPORT_ERRORS } from '../text/exportFonts.js';

/**
 * Above this, browsers start failing to allocate or encode the canvas.
 *
 * 100 megapixels — the artifact writes it as `104857600`, which is 100 × 1024 × 1024. A **warning only**:
 * the export is still attempted, because the limit varies by browser and platform and refusing outright
 * would block exports that would have worked.
 */
const MAX_PIXELS_BEFORE_WARNING = 100 * 1024 * 1024;

/**
 * Builds an image-export plugin for a given format.
 *
 * @param {string} format `'png'` or `'jpeg'`; also becomes the MIME subtype
 * @param {object} rendererOptions passed to each primitive drawer
 * @param {object} deps
 * @param {Function} deps.createContext makes an offscreen 2D context (`createOffscreenContext`)
 * @param {Object<string, Function>} deps.primitiveDrawers type -> drawing function
 * @returns {object} a plugin descriptor
 */
export function createImageExportPlugin(format, rendererOptions, { createContext, primitiveDrawers }) {
  let warnings;

  return {
    pluginType: 'export-image',
    name: format,

    load(request, collectedWarnings, onReady) {
      warnings = collectedWarnings;

      if (request.width * request.height > MAX_PIXELS_BEFORE_WARNING) {
        warnings.push({
          type: 'size',
          msg: 'Exported image exceeds 100 megapixels and could fail to export successfully due to browser memory limitations.',
        });
      }

      /**
       * Two contexts of identical size. `content` is the final image; `backdrop` is scratch space that
       * gets composited into it. `target` is whichever is currently being drawn to.
       */
      const content = createContext(request.width, request.height);
      let backdrop = createContext(request.width, request.height);
      let target = content;

      if (!target || !backdrop) throw new Error(EXPORT_ERRORS.CANVAS);

      onReady({
        drawPrimitive(primitive) {
          // Dispatched by type. The artifact writes `(0, tA[t.type])(…)` — the comma expression forces
          // the call to be made without a receiver, so a drawer cannot accidentally see the table as
          // `this`. Preserved by calling through a local.
          const draw = primitiveDrawers[primitive.type];
          draw(target, primitive, rendererOptions);
        },

        drawToBackground() {
          target = backdrop;
        },

        drawToForeground() {
          target = content;
        },

        /**
         * Flattens the backdrop into the content at the requested opacity, then starts a fresh backdrop.
         *
         * `globalAlpha` is set for the composite and restored immediately, because it applies to
         * everything drawn afterwards and leaving it set would fade the whole chart.
         *
         * A **new** backdrop is allocated rather than cleared: the old canvas is now referenced by
         * nothing and clearing a large canvas is not cheaper than replacing it.
         */
        commitBackground() {
          const backdropCanvas = backdrop?.canvas;
          if (!content || !backdropCanvas) throw new Error(EXPORT_ERRORS.FAILED);

          content.globalAlpha = request.backgroundAlpha;
          content.drawImage(backdropCanvas, 0, 0, backdropCanvas.width, backdropCanvas.height);
          content.globalAlpha = 1;

          backdrop = createContext(request.width, request.height);
        },

        /**
         * Encodes the result and reports a blob URL.
         *
         * `toBlob` is asynchronous and passes `null` when encoding fails, which is why the callback
         * checks before using it — an unsupported format or an over-large canvas both arrive that way
         * rather than as an exception.
         */
        finish(onComplete) {
          if (!content) throw new Error(EXPORT_ERRORS.FAILED);

          const canvas = content.canvas;
          if (!canvas) throw new Error(EXPORT_ERRORS.FAILED);

          const mimeType = `image/${format}`;
          canvas.toBlob(blob => {
            if (!blob) throw new Error(EXPORT_ERRORS.FAILED);
            onComplete({ url: window.URL.createObjectURL(blob), warnings });
          }, mimeType);
        },
      });
    },
  };
}
