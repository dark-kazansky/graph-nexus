/**
 * The PDF export plugin.
 *
 * Unlike the SVG and image plugins this one has an `initialize` step, because a PDF has a **page** — with
 * margins, a cursor position and possibly existing content — and the available drawing area cannot be known
 * until that has been inspected. The caller may also supply its own PDFKit document, in which case the chart
 * is appended to a document it does not own.
 *
 * Artifact provenance: `qv` -> `createPdfExportPlugin` (16190-16536), including
 * `u` -> `loadPdfFonts`, `h` -> `preparePdfDocument`, `D` -> `drawImage`.
 */

import { isFiniteNumber } from '../chart/coreUtils.js';
import { EXPORT_ERRORS, loadFonts, PDF_STANDARD_FONTS, warnAboutFallbacks, wrapExportErrors } from '../text/exportFonts.js';
import { imageTypeOf, toDataUri } from '../chart/imageRecords.js';
import { beginTransparencyGroup, endTransparencyGroup } from './pdfShapes.js';

/**
 * A heading is set to a thirtieth of the page height.
 *
 * Relative rather than absolute so the heading scales with the paper size — the same chart exported to A4 and
 * to A3 gets proportionate headings.
 */
const HEADING_SIZE_DIVISOR = 30;

/** Below this side length, images rasterise to a fixed budget rather than a fixed multiple. */
const SMALL_IMAGE_THRESHOLD = 64;
const SMALL_IMAGE_BUDGET = 128;
const NORMAL_IMAGE_SCALE = 2;

/**
 * The family name a caller-supplied font takes over.
 *
 * Fonts handed to the PDF exporter replace the **default** face rather than being registered under their own
 * name — a PDF has no font fallback chain to consult, so there is one default and this is it.
 */
const DEFAULT_FAMILY = 'sans-serif';

/**
 * Loads caller-supplied fonts and installs one as the document default.
 *
 * Note this stores raw `ArrayBuffer`s, where the SVG exporter builds data URIs — PDFKit's `registerFont`
 * takes a buffer directly, so encoding would be wasted work.
 *
 * A supplied bold face is registered too and becomes the default's bold variant. If no `sans-serif` font was
 * supplied at all, the default reverts to Helvetica, which is `asciiOnly` — and that is what makes the emoji
 * splitting in `pdfText` necessary.
 *
 * @param {object} doc
 * @param {Object<string, object[]>} fonts
 * @param {object[]} warnings
 * @param {object} state mutated: `embeddedFonts`, `registeredFonts`, `defaultFont`
 * @param {Function} onDone
 */
export function loadPdfFonts(doc, fonts, warnings, state, onDone) {
  const boldKey = `${DEFAULT_FAMILY}-bold`;

  loadFonts(
    fonts,
    warnings,
    (key, buffer) => { state.embeddedFonts[key] = buffer; },
    () => {
      if (state.embeddedFonts[DEFAULT_FAMILY]) {
        doc.registerFont(DEFAULT_FAMILY, state.embeddedFonts[DEFAULT_FAMILY]);
        state.registeredFonts[DEFAULT_FAMILY] = true;

        let bold = DEFAULT_FAMILY;
        if (state.embeddedFonts[boldKey]) {
          doc.registerFont(boldKey, state.embeddedFonts[boldKey]);
          bold = boldKey;
        }

        // asciiOnly false: an embedded font can carry whatever glyphs it likes.
        state.defaultFont = { regular: DEFAULT_FAMILY, bold, asciiOnly: false };
      } else {
        state.defaultFont = PDF_STANDARD_FONTS.helvetica;
      }
      onDone();
    },
  );
}

/**
 * Validates the PDF document and works out how much room is left on the page.
 *
 * Two modes, distinguished by whether the caller supplied a document:
 *
 * - **Supplied document.** Detected by walking the prototype chain for `PDFDocument`, since PDFKit provides no
 *   type predicate. The document's state is saved so it can be restored afterwards, and its current font and
 *   size are stashed for the same reason — the caller is entitled to get its document back unchanged apart
 *   from the appended chart.
 * - **Own document.** Constructed from the caller's options.
 *
 * Both `save()` and `new PDFDocument()` are wrapped, because both fail with unhelpful internal errors when
 * handed something that is not a valid document or valid options.
 *
 * The **available area** is the page width less the cursor's x and the right margin, by the height less the
 * cursor's y and the bottom margin. A heading is measured and subtracted first, but only for a document we
 * created — appending into a caller's document leaves headings to them.
 *
 * ⚠️ The PDFKit-presence guard is transcribed as written and its precedence is fragile:
 * `!f && typeof PDFDocument === 'undefined' || !PDFDocument.prototype || …` groups as
 * `(!f && undefined) || !PDFDocument.prototype || …`, so with a supplied document *and* no global
 * `PDFDocument` the second clause throws a `TypeError` instead of the intended error message. Unreachable in
 * practice — a caller with a PDFKit document has PDFKit loaded — and left as-is rather than restructured. See
 * GAPS section 5.
 *
 * @param {object} request `{doc, heading}`
 * @param {object} state mutated: `doc`, `usingSuppliedDoc`, `savedFont`
 * @param {Function} PdfDocumentClass the `PDFDocument` constructor
 * @returns {{availablePage: {width: number, height: number}}}
 */
export function preparePdfDocument(request, state, PdfDocumentClass) {
  const { doc: suppliedDoc, heading } = request;

  // Set explicitly rather than only on the true branch: the artifact initialises its `f` flag to
  // `false` in the enclosing scope, and leaving it `undefined` would make the later checks
  // depend on the caller having pre-initialised the state object.
  state.usingSuppliedDoc = Boolean(suppliedDoc)
    && Object.getPrototypeOf(suppliedDoc).toString().indexOf('PDFDocument') !== -1;

  const pdfKitMissing = (!state.usingSuppliedDoc && typeof PdfDocumentClass === 'undefined')
    || !PdfDocumentClass.prototype
    || PdfDocumentClass.prototype.toString().indexOf('PDFDocument') === -1;
  if (pdfKitMissing) {
    throw new Error('PDFKit was not found. To export to PDF make sure pdfkit.standalone.js is included in your webpage');
  }

  if (state.usingSuppliedDoc) {
    state.doc = suppliedDoc;
    try {
      state.doc.save();
    } catch (error) {
      throw new Error('Unable to use the supplied PDF doc. Ensure a valid PDFKit doc has been provided.');
    }
    state.savedFont = { font: state.doc._font.name, fontSize: state.doc._fontSize };
  } else {
    try {
      state.doc = new PdfDocumentClass(suppliedDoc);
    } catch (error) {
      throw new Error('Unable to create PDF doc. Ensure valid PDFKit options have been provided.');
    }
    if (!state.doc) throw new Error('No PDF doc created.');
  }

  const { margins } = state.doc.page;
  const marginsValid = isFiniteNumber(margins.left) && isFiniteNumber(margins.right)
    && isFiniteNumber(margins.top) && isFiniteNumber(margins.bottom);
  if (!marginsValid) {
    throw new Error('Invalid or missing margin value. Ensure a valid "margin" value or "margins" object has been specified for the PDF document.');
  }

  let topOfImage = state.doc.y;
  const availableWidth = state.doc.page.width - state.doc.x - margins.right;

  if (heading && !state.usingSuppliedDoc) {
    state.doc.fontSize(state.doc.page.height / HEADING_SIZE_DIVISOR);
    topOfImage += state.doc.heightOfString(heading, { width: availableWidth })
      + state.doc.currentLineHeight(true);
  }

  const availableHeight = state.doc.page.height - topOfImage - margins.bottom;
  if (availableWidth <= 0 || availableHeight <= 0) {
    throw new Error('No space available on page for exported image.');
  }

  return { availablePage: { width: availableWidth, height: availableHeight } };
}

/**
 * Draws an image, preferring a real vector embed for SVGs.
 *
 * Three paths in order of preference:
 *
 * 1. **SVG through SVG-to-PDFKit**, which embeds it as vector content. Wrapped in a `try` because the
 *    converter throws on constructs it cannot express; the failure downgrades to a raster embed and records a
 *    warning rather than losing the image.
 * 2. **A data URI from the image store**, for png and jpeg, which the store can produce directly.
 * 3. **Rasterise from the DOM element** for anything else.
 *
 * Cut-out (`'ci'`) images are clipped to an **ellipse inscribed in their box** rather than a circle, so a
 * non-square image is clipped to its own proportions.
 *
 * @param {object} doc
 * @param {object} primitive
 * @param {object} imageLookup
 * @param {object} state supplies `svgToPdfAvailable` and `warnings`
 */
export function drawImage(doc, primitive, imageLookup, state) {
  const { src, x1, y1, x2, y2, specifier, rotation } = primitive;
  const width = x2 - x1;
  const height = y2 - y1;

  if (rotation) {
    doc.translate(rotation.origin.x, rotation.origin.y)
      .rotate(rotation.angle * (180 / Math.PI));
  }

  if (specifier === 'ci') {
    doc.ellipse((x1 + x2) / 2, (y1 + y2) / 2, width / 2, height / 2).clip();
  }

  const drawRaster = imageType => {
    const shortestSide = Math.min(width, height);
    const scale = shortestSide < SMALL_IMAGE_THRESHOLD
      ? SMALL_IMAGE_BUDGET / shortestSide
      : NORMAL_IMAGE_SCALE;
    const rasterWidth = width * scale;
    const rasterHeight = height * scale;

    let dataUri;
    if (src.type === 'url') {
      if (imageType === 'png' || imageType === 'jpeg') {
        dataUri = imageLookup.getDataUri(src.url, rasterWidth, rasterHeight);
      } else {
        const element = imageLookup.getHTMLElement(src.url, specifier);
        if (element) dataUri = toDataUri(element, rasterWidth, rasterHeight);
      }
    } else {
      dataUri = toDataUri(src.el, rasterWidth, rasterHeight);
    }

    doc.image(dataUri || imageLookup.getMissingImage().src, x1, y1, { width, height });
  };

  const imageType = src.type === 'url' ? imageTypeOf(src.url) : '';

  if (state.svgToPdfAvailable && src.type === 'url' && imageType.slice(0, 3) === 'svg') {
    const markup = imageLookup.getSVG(src.url);
    if (markup) {
      const clone = markup.cloneNode(true);
      try {
        state.svgToPdf(doc, clone, x1, y1, { width, height, preserveAspectRatio: 'none' });
      } catch (error) {
        state.warnings.push({
          type: 'image',
          src: src.url,
          msg: 'Unable to embed image as SVG: embedded as PNG instead.',
        });
        drawRaster(imageType);
      }
      return;
    }
  }

  drawRaster(imageType);
}

/**
 * Builds the PDF export plugin.
 *
 * Both entry points are wrapped by `wrapExportErrors`, so any internal failure surfaces named as an export
 * error rather than as whatever PDFKit threw.
 *
 * @param {object} imageLookup
 * @param {object} primitiveTypes
 * @param {object} deps
 * @param {Function} deps.PdfDocumentClass the `PDFDocument` constructor
 * @param {Function} [deps.svgToPdf] the SVG-to-PDFKit converter, if loaded
 * @param {Object<string, Function>} deps.primitiveDrawers type -> drawer
 * @returns {object} a plugin descriptor
 */
export function createPdfExportPlugin(
  imageLookup, primitiveTypes, { PdfDocumentClass, svgToPdf, primitiveDrawers },
) {
  const state = {
    doc: undefined,
    usingSuppliedDoc: false,
    savedFont: undefined,
    embeddedFonts: {},
    registeredFonts: {},
    fallbackFonts: {},
    boldMissing: {},
    regularMissing: {},
    defaultFont: PDF_STANDARD_FONTS.helvetica,
    svgToPdfAvailable: typeof svgToPdf === 'function',
    svgToPdf,
    warnings: [],
  };

  function load(request, warnings, onReady) {
    state.embeddedFonts = {};
    state.registeredFonts = {};
    state.fallbackFonts = {};
    state.boldMissing = {};
    state.regularMissing = {};
    state.warnings = warnings;

    if (!state.svgToPdfAvailable) {
      warnings.push({
        type: 'dependency',
        name: 'svg-to-pdfkit',
        msg: 'SVG-to-PDFKit not found: any SVGs in the chart will be rendered as PNGs in the export.',
      });
    }

    const { width, height, heading, fonts } = request;
    const doc = state.doc;

    let cursorX;
    let cursorY;
    let horizontalInset = 0;

    if (state.usingSuppliedDoc) {
      // Remembered so the caller's cursor can be advanced past the chart on finish.
      cursorX = doc.x;
      cursorY = doc.y;
    } else {
      const { margins, width: pageWidth } = doc.page;
      const contentWidth = pageWidth - margins.left - margins.right;
      // Centre the chart in the content column.
      horizontalInset = (contentWidth - width) / 2;
      if (heading) {
        doc.fontSize(doc.page.height / HEADING_SIZE_DIVISOR)
          .text(heading, { width: contentWidth, align: 'center' })
          .moveDown();
      }
    }

    doc.translate(doc.x + horizontalInset, doc.y);
    // Clip to the chart's box, so a primitive extending beyond it cannot spill onto the page.
    doc.rect(0, 0, width, height).clip();

    /** The current background transparency group, if one is open. */
    let backgroundGroup;

    const renderer = {
      drawPrimitive(primitive) {
        const draw = primitiveDrawers[primitive.type];
        // Every primitive is wrapped, because the drawers leave transforms and clips in place.
        doc.save();
        draw(doc, primitive, imageLookup);
        doc.restore();
      },

      drawToBackground() {
        // An already-open group is discarded rather than painted: it was superseded.
        if (backgroundGroup) endTransparencyGroup(doc, backgroundGroup, false);
        backgroundGroup = beginTransparencyGroup(doc, width, height);
      },

      commitBackground() {
        if (backgroundGroup) {
          endTransparencyGroup(doc, backgroundGroup, true, request.backgroundAlpha);
          backgroundGroup = undefined;
        }
      },

      drawToForeground() {
        if (backgroundGroup) {
          endTransparencyGroup(doc, backgroundGroup, false);
          backgroundGroup = undefined;
        }
        // Reset, because committing a background leaves the group's alpha set.
        doc.fillOpacity(1);
      },

      finish(onComplete) {
        if (backgroundGroup) {
          endTransparencyGroup(doc, backgroundGroup, false);
          backgroundGroup = undefined;
        }

        warnAboutFallbacks(warnings, state.fallbackFonts, state.boldMissing, state.regularMissing);

        if (state.usingSuppliedDoc) {
          // Hand the document back as it was found, with the cursor advanced past the chart.
          doc.restore();
          doc.font(state.savedFont.font);
          doc.fontSize(state.savedFont.fontSize);
          doc.x = cursorX;
          doc.y = cursorY + height;
          onComplete({ warnings });
          return;
        }

        // Our own document: stream it out as a blob.
        const chunks = [];
        doc.on('data', chunks.push.bind(chunks));
        doc.on('end', () => {
          onComplete({
            warnings,
            url: URL.createObjectURL(new Blob(chunks, { type: 'application/pdf' })),
          });
        });
        doc.end();
      },
    };

    if (fonts) {
      loadPdfFonts(doc, fonts, warnings, state, () => { onReady(renderer); });
    } else {
      state.defaultFont = PDF_STANDARD_FONTS.helvetica;
      onReady(renderer);
    }
  }

  return {
    pluginType: 'export-image',
    name: 'pdf',
    load: wrapExportErrors(load),
    initialize: wrapExportErrors(request => preparePdfDocument(request, state, PdfDocumentClass)),
  };
}
