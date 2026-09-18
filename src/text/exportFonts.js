/**
 * Fonts for SVG and PDF export.
 *
 * An exported file cannot reference the browser's fonts, so text either uses a font embedded in the
 * file or falls back to one the reader already has. This module fetches fonts the caller supplied,
 * validates them, warns about what could not be embedded, and holds the table of fonts a PDF reader is
 * guaranteed to provide.
 *
 * Artifact provenance (16090-16167):
 *
 *   `Ov` -> `EXPORT_ERRORS`      `Pv` -> `FONT_WARNINGS`     `Xv` -> `pushFontWarning`
 *   `Wv` -> `warnAboutFallbacks` `Nv` -> `checkFontFormat`   `Uv` -> `loadFonts`
 *   `jv` -> `wrapExportErrors`   `Jv` -> `PDF_STANDARD_FONTS`
 *   `_v` -> `GENERIC_FAMILY_ALIASES`
 *   `Fv`/`Gv`/`zv`/`Vv` -> the font data-URI constants below
 */

import { quoteIfNeeded, forEachValue } from '../chart/coreUtils.js';

/** Messages for an export that could not complete. */
export const EXPORT_ERRORS = Object.freeze({
  CANVAS: 'Unable to export, failed to create canvas',
  SVG: 'Unable to export, failed to create export SVG',
  FAILED: 'Unable to export',
  FAILED_WITH_ERROR: error => `Unable to export: ${error.name} - ${error.message}`,
});

/** Messages for fonts that could not be embedded as asked. Each is a warning, never fatal. */
export const FONT_WARNINGS = Object.freeze({
  NOT_EMBEDDED: 'Font specified but not embedded in exported file',
  ERR_LOADING: 'Error loading font',
  FORMAT: 'Fonts to embed should be supplied in .woff or .ttf format',
  BOLD_WEIGHT: 'Bold weight font not supplied: bold formatting will not be applied in export',
  REGULAR_WEIGHT: 'Regular weight font not supplied: bold variant will be used instead',
  MULTIPLE_DEFS: 'Font dictionary should contain a single entry for font',
});

/** Prefix of a font data URI, and the encoding segment that follows its MIME type. */
const FONT_DATA_URI_PREFIX = 'data:application/font-';
export const FONT_DATA_URI_ENCODING = 'charset=utf-8;base64,';

/** Extracts the format from a font data URI, e.g. `data:application/font-woff;…` -> `woff`. */
const FONT_DATA_URI_FORMAT = new RegExp(`^${FONT_DATA_URI_PREFIX}([^;]*);`);

/** The only formats that can be embedded. */
export const EMBEDDABLE_FONT_FORMATS = ['woff', 'ttf'];

/** How often `loadFonts` re-checks for outstanding requests, in milliseconds. */
const LOAD_POLL_INTERVAL = 100;

/**
 * The 14 fonts every PDF reader provides, so they never need embedding.
 *
 * `asciiOnly` is uniformly true and matters: these are single-byte encoded, so text containing anything
 * outside ASCII cannot use them and must fall back to an embedded font or lose characters.
 *
 * Both a family name and its already-styled variants appear as keys (`courier` and `courier-bold`), so a
 * lookup succeeds whether the caller names the family or the specific face.
 */
export const PDF_STANDARD_FONTS = Object.freeze({
  courier: { regular: 'Courier', bold: 'Courier-Bold', asciiOnly: true },
  'courier-oblique': { regular: 'Courier-Oblique', bold: 'Courier-BoldOblique', asciiOnly: true },
  helvetica: { regular: 'Helvetica', bold: 'Helvetica-Bold', asciiOnly: true },
  'helvetica-oblique': { regular: 'Helvetica-Oblique', bold: 'Helvetica-BoldOblique', asciiOnly: true },
  'times-roman': { regular: 'Times-Roman', bold: 'Times-Bold', asciiOnly: true },
  'times-italic': { regular: 'Times-Italic', bold: 'Times-BoldItalic', asciiOnly: true },
  symbol: { regular: 'Symbol', bold: 'Symbol', asciiOnly: true },
  zapfdingbats: { regular: 'ZapfDingbats', bold: 'ZapfDingbats', asciiOnly: true },
  'courier-bold': { regular: 'Courier-Bold', bold: 'Courier-Bold', asciiOnly: true },
  'courier-boldoblique': { regular: 'Courier-BoldOblique', bold: 'Courier-BoldOblique', asciiOnly: true },
  'helvetica-bold': { regular: 'Helvetica-Bold', bold: 'Helvetica-Bold', asciiOnly: true },
  'helvetica-boldoblique': { regular: 'Helvetica-BoldOblique', bold: 'Helvetica-BoldOblique', asciiOnly: true },
  'times-bold': { regular: 'Times-Bold', bold: 'Times-Bold', asciiOnly: true },
  'times-bolditalic': { regular: 'Times-BoldItalic', bold: 'Times-BoldItalic', asciiOnly: true },
});

/**
 * CSS generic families mapped onto the PDF standard font that best matches.
 *
 * `system-ui` and the `ui-*` families resolve to the same faces as their concrete counterparts: a PDF has
 * no system to ask, so the closest guaranteed font is the only option.
 *
 * Note `'times new roman'` is keyed **with its quotes**, and `loadFonts` shows exactly why: it normalises
 * every family name through `quoteIfNeeded(name).toLowerCase()`, and `quoteIfNeeded` wraps anything
 * containing whitespace in single quotes. So the family `Times New Roman` becomes the string
 * `'times new roman'` — quotes included — before any lookup happens. The key is not a stylistic choice; it
 * is the normalised form. Pinned in `core-export-fonts.mjs`.
 */
export const GENERIC_FAMILY_ALIASES = Object.freeze({
  monospace: 'courier',
  'sans-serif': 'helvetica',
  serif: 'times-roman',
  'system-ui': 'helvetica',
  "'times new roman'": 'times-roman',
  'ui-monospaced': 'courier',
  'ui-serif': 'times-roman',
});

/**
 * Records a font warning.
 *
 * The font specification is optional, and when present contributes its source and weight so the warning
 * identifies which of several faces failed.
 *
 * @param {object[]} warnings accumulated warnings, appended to
 * @param {string} message one of `FONT_WARNINGS`
 * @param {string} fontFamily
 * @param {{src?: string, weight?: string}} [fontSpec]
 */
export function pushFontWarning(warnings, message, fontFamily, fontSpec) {
  const warning = { type: 'font', fontFamily, msg: message };

  if (fontSpec) {
    warning.src = fontSpec?.src;
    warning.weight = fontSpec?.weight;
  }

  warnings.push(warning);
}

/**
 * Warns about every font that will fall back rather than embed.
 *
 * Three distinct situations, deliberately separate messages: the font was named but is not embedded at
 * all; only a regular weight was supplied, so bold text will not be bold; or only a bold weight was
 * supplied, so regular text will be rendered bold.
 *
 * The last is the interesting one — supplying only a bold face does not lose the text, it makes
 * everything bold, which is why it warrants a warning of its own rather than being folded into
 * `NOT_EMBEDDED`.
 *
 * @param {object[]} warnings appended to
 * @param {Object<string, *>} notEmbedded families that will not be embedded
 * @param {Object<string, *>} [missingBold] families with no bold face
 * @param {Object<string, *>} [missingRegular] families with no regular face
 */
export function warnAboutFallbacks(warnings, notEmbedded, missingBold, missingRegular) {
  Object.keys(notEmbedded).forEach(family => {
    pushFontWarning(warnings, FONT_WARNINGS.NOT_EMBEDDED, family);
  });

  if (missingBold) {
    Object.keys(missingBold).forEach(family => {
      pushFontWarning(warnings, FONT_WARNINGS.BOLD_WEIGHT, family);
    });
  }

  if (missingRegular) {
    Object.keys(missingRegular).forEach(family => {
      pushFontWarning(warnings, FONT_WARNINGS.REGULAR_WEIGHT, family);
    });
  }
}

/**
 * Warns if a font is in a format that cannot be embedded.
 *
 * A warning only — the load still proceeds, because a font in an unexpected format may well work and
 * refusing it outright would be worse than trying.
 *
 * @param {object} fontSpec
 * @param {string} fontFamily
 * @param {string} format the extension or data-URI MIME suffix
 * @param {object[]} warnings appended to
 */
export function checkFontFormat(fontSpec, fontFamily, format, warnings) {
  if (EMBEDDABLE_FONT_FORMATS.indexOf(format) === -1) {
    pushFontWarning(warnings, FONT_WARNINGS.FORMAT, fontFamily, fontSpec);
  }
}

/**
 * Fetches every supplied font, then calls back once all of them have settled.
 *
 * Fonts are requested as `arraybuffer` because an embedded font is binary; a data URI shortcuts the
 * fetch entirely and is handed straight to `onDataUri` when one is provided.
 *
 * Completion is detected by **polling an outstanding-request counter**, not by chaining promises. That is
 * how the artifact does it and it is preserved: the counter is decremented in both the success and error
 * handlers, so a failed font still counts as settled and one broken URL cannot stall the export.
 *
 * DOCUMENTATION CORRECTION: an earlier pass said duplicate definitions "warn once and are then ignored,
 * keeping the first". Only the first half is right. The duplicate is warned about once, and the `seen`
 * table does keep the first face — but `fetchFont` is called for **every** face regardless, outside the
 * if/else, so a duplicate is still requested over the network and still reported through `onLoaded`. The
 * last one to arrive wins at whatever consumes the key. Verified in `core-export-fonts.mjs`.
 *
 * Transcribed rather than fixed: skipping the duplicate fetch would change what `onLoaded` receives, and
 * there is no evidence in the artifact about which face was meant to win.
 *
 * The duplicate key includes the weight (`family-bold`), so supplying regular and bold faces for one
 * family is not a duplicate.
 *
 * RECONSTRUCTION (signature 16). The artifact's final statement is `r(t, [])`, where `r` is the request
 * counter — a **number**. The poll function `a` is meanwhile declared and never called, so the fade would
 * never start and `onAllSettled` would never fire. Dead-binding proof gives `a()`, i.e. `pollUntilDone()`.
 *
 * @param {Object<string, object[]>} fontDefinitions family name -> face specs
 * @param {object[]} warnings appended to
 * @param {Function} onLoaded receives `(key, arrayBuffer, format)` per font
 * @param {Function} onAllSettled called once nothing is outstanding
 * @param {Function} [onDataUri] receives `(key, spec, format)` for data-URI fonts, skipping the fetch
 */
export function loadFonts(fontDefinitions, warnings, onLoaded, onAllSettled, onDataUri) {
  let outstanding = 0;

  function fetchFont(key, fontSpec, fontFamily) {
    const source = fontSpec.src;
    let format;

    const dataUriMatch = source.match(FONT_DATA_URI_FORMAT);
    if (dataUriMatch) {
      format = dataUriMatch[1];
      checkFontFormat(fontSpec, fontFamily, format, warnings);
      if (onDataUri) {
        onDataUri(key, fontSpec, format);
        return;
      }
    } else {
      // The extension, or the whole string when there is no dot — `|| Infinity` makes a missing dot
      // slice from past the end, yielding an empty format rather than the entire URL.
      format = source.slice((Math.max(0, source.lastIndexOf('.')) || Infinity) + 1);
      checkFontFormat(fontSpec, fontFamily, format, warnings);
    }

    const request = new XMLHttpRequest();
    request.open('GET', source);
    request.responseType = 'arraybuffer';

    request.onload = () => {
      const ok = request.readyState === request.DONE && request.status === 200;
      if (ok) onLoaded(key, request.response, format);
      else pushFontWarning(warnings, FONT_WARNINGS.ERR_LOADING, fontFamily, fontSpec);
      outstanding -= 1;
    };
    request.onerror = () => {
      pushFontWarning(warnings, FONT_WARNINGS.ERR_LOADING, fontFamily, fontSpec);
      outstanding -= 1;
    };

    outstanding += 1;
    request.send();
  }

  const pollUntilDone = () => {
    if (outstanding > 0) setTimeout(pollUntilDone, LOAD_POLL_INTERVAL);
    else onAllSettled();
  };

  /** Key -> the face kept for it, plus whether a duplicate has already been reported. */
  const seen = {};

  forEachValue(fontDefinitions, (faces, familyName) => {
    const family = quoteIfNeeded(familyName).toLowerCase();

    faces.forEach(face => {
      const key = face.weight === 'bold' ? `${family}-bold` : family;

      if (seen[key]) {
        if (!seen[key].duplicateWarning) {
          warnings.push({
            type: 'font',
            fontFamily: family,
            msg: FONT_WARNINGS.MULTIPLE_DEFS,
            weight: face.weight || 'regular',
          });
          seen[key].duplicateWarning = true;
        }
      } else {
        seen[key] = { ...face, duplicateWarning: false };
      }

      fetchFont(key, face, family);
    });
  });

  // RECONSTRUCTION — see above.
  pollUntilDone();
}

/**
 * Wraps an export step so any failure surfaces as an export error.
 *
 * Rethrows rather than swallowing: the caller still fails, but with a message naming export as the
 * context rather than whatever internal operation actually threw. An error with no message becomes the
 * bare `FAILED`, since interpolating an empty message reads worse than omitting it.
 *
 * @param {Function} step
 * @returns {Function} the wrapped step
 */
export function wrapExportErrors(step) {
  return (...args) => {
    let result;
    try {
      result = step(...args);
    } catch (error) {
      throw new Error(error.message
        ? EXPORT_ERRORS.FAILED_WITH_ERROR(error)
        : EXPORT_ERRORS.FAILED);
    }
    return result;
  };
}
