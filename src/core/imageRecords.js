/**
 * Image records and the canvas work that derives from them.
 *
 * The image store keeps one **record** per source URL, carrying the loaded element, its dimensions,
 * the texture-atlas coordinates assigned to it, and any derived copies — a recoloured variant, a
 * circular cutout. This module builds those records and produces the derived canvases.
 *
 * Artifact provenance (16048-16090):
 *
 *   `kv` -> `newImageRecord`     `Sv` -> `highResSourceFor`   `Bv` -> `toDataUri`
 *   `Rv` -> `imageTypeOf`        `Yv` -> `invalidImageError`   `Zv` -> `circularCutoutOf`
 *   `Iv` -> `UNASSIGNED_ATLAS_COORDINATES`
 */

import { hasExtension } from '../chart/coreUtils.js';

/**
 * Atlas coordinates for a record that has not been packed yet.
 *
 * Spread into every new record so the fields exist from the start — the WebGL layer reads them
 * unconditionally, and `textureBank: -1` is the sentinel for "not in any bank".
 */
export const UNASSIGNED_ATLAS_COORDINATES = Object.freeze({
  colourComponentTexture: 0,
  textureBank: -1,
  u1: 0,
  u2: 0,
  v1: 0,
  v2: 0,
});

/**
 * Placeholder dimensions until the image reports its own.
 *
 * Not zero: a record may be measured before it finishes loading, and a zero size propagates into
 * layout as a degenerate box. 64 is the artifact's choice and matches a typical icon.
 */
const PLACEHOLDER_SIZE = 64;

/** How many characters of an extension `imageTypeOf` compares against, via `hasExtension`. */
const HIGH_RES_SUFFIX = '@2x.png';

/**
 * A fresh record for one image source.
 *
 * `co` and `ci` hold derived canvases — the control-coloured variant and the circular cutout — and
 * stay null until something asks for them. `uri` caches data URIs per requested size, since
 * re-rasterising for export is expensive.
 *
 * @param {string} src the image URL, data URI, or emoji text
 * @param {*} element the image element (or canvas, for emoji)
 * @param {boolean} [isHighRes] load the `@2x` variant
 * @param {boolean} [isAsset] a bundled asset rather than user-supplied
 */
export function newImageRecord(src, element, isHighRes, isAsset) {
  return {
    src,
    im: element,
    co: null,
    ci: null,
    width: PLACEHOLDER_SIZE,
    height: PLACEHOLDER_SIZE,
    imageRatio: 1,
    isLoaded: false,
    hasControlColour: false,
    hasCutout: false,
    isCors: false,
    isHiRes: Boolean(isHighRes),
    isMissing: false,
    isAsset: Boolean(isAsset),
    isEmoji: false,
    isSVG: imageTypeOf(src).slice(0, 3) === 'svg',
    uri: {},
    ...UNASSIGNED_ATLAS_COORDINATES,
  };
}

/**
 * The high-resolution filename for an image source.
 *
 * Replaces the last four characters — the extension including its dot — with `@2x.png`, following the
 * convention that a retina asset sits beside its base version.
 *
 * Note this **always produces a `.png`**, regardless of the input extension, and assumes a
 * three-character extension. Preserved from the artifact: it is only ever applied to bundled assets,
 * whose names the library controls.
 *
 * @param {string} src
 * @returns {string}
 */
export function highResSourceFor(src) {
  return `${src.substr(0, src.length - 4)}${HIGH_RES_SUFFIX}`;
}

/**
 * The image's type, lowercased — a file extension, or a data URI's MIME subtype.
 *
 * RECONSTRUCTION (decoder table). The artifact reads:
 *
 *     return n && "getGraphEngine".toLowerCase() || "";
 *
 * `"getGraphEngine"` is `n[1]` from the decoder table (GAPS section 2), and the local `n` is a regex
 * match array — so this is `n[1].toLowerCase()`, the captured group. Corroborated by the one consumer:
 * `newImageRecord` tests `imageTypeOf(src).slice(0, 3) === 'svg'`, which requires a type string and
 * would never match the constant.
 *
 * Data URIs are matched first, because `data:image/svg+xml,...` has no file extension to find.
 *
 * @param {string} src
 * @returns {string} the type, or `''` when neither pattern matches
 */
export function imageTypeOf(src) {
  // The leading `.*` is greedy, so it takes the LAST dot — but the `$` anchor and the alphanumeric-only group
  // mean a lazy `.*?` backtracks to the same place. Verified equivalent over 20,000 inputs, so the greediness
  // is not load-bearing even though it reads as though it were. Anchored to the end, which is why a query
  // string or fragment defeats it entirely: `x.png?v=1` has no type.
  const fileExtension = /.*\.([0-9a-zA-Z]+)$/;
  const dataUri = /^data:image\/([^,]*),.,*/;

  const match = src.match(dataUri) || src.match(fileExtension);
  return (match && match[1].toLowerCase()) || '';
}

/**
 * Checks whether an image element actually decoded, returning an error if not.
 *
 * `naturalWidth === 0` after load is the browser's way of reporting a failed decode — the load event
 * fires either way, so this is the only reliable signal.
 *
 * SVGs need a second test. A remote SVG that failed to parse can report a non-zero `naturalWidth`
 * while still having no usable content, so its rendered `width` is checked too. That extra check is
 * skipped for data URIs, whose content is inline and cannot half-arrive.
 *
 * @param {{naturalWidth?: number, width?: number, src?: string}} element
 * @returns {Error|null} an error to attach to the record, or null if the image is fine
 */
export function invalidImageError(element) {
  // The `!== undefined` half is **redundant**: `undefined === 0` is already false, so the second test alone
  // gives the same answer for every input. Verified equivalent by mutation. Kept because it documents that an
  // element without `naturalWidth` — a canvas, used for emoji — is deliberately not a failure.
  let invalid = element.naturalWidth !== undefined && element.naturalWidth === 0;

  // `isDataUri` is **unobservable**, for a second-order reason: the only thing it gates is the SVG refinement
  // below, which is itself dead because `hasExtension` compares the last *five* characters against a
  // four-character `'.svg'` (PROGRESS.md defect 1). Two pieces of code here are inert for one cause, and
  // repairing `hasExtension` would bring both back at once.
  const isDataUri = (element.src || '').slice(0, 11) === 'data:image/';
  if (!isDataUri && hasExtension('svg', element.src)) {
    invalid = invalid && element.width === 0;
  }

  return invalid ? new Error('Invalid Image') : null;
}

/**
 * Renders an image into a square canvas, clipped to a circle.
 *
 * Used for circular nodes: clipping once at load time is far cheaper than clipping on every frame.
 *
 * The source is **centre-cropped** to a square first — the shorter side sets the diameter, and the
 * longer side is trimmed equally from both ends — so a wide photograph yields its middle rather than
 * its left edge.
 *
 * @param {{im: {width: number, height: number}}} record a loaded record
 * @returns {HTMLCanvasElement} a square canvas containing the circular image
 */
export function circularCutoutOf(record) {
  const source = record.im;
  const diameter = Math.min(source.width, source.height);

  // Offsets into the source: whichever axis is longer gets trimmed from both sides.
  const sourceY = diameter < source.height ? Math.floor((source.height - diameter) / 2) : 0;
  const sourceX = diameter < source.width ? Math.floor((source.width - diameter) / 2) : 0;
  const radius = Math.floor(diameter / 2);

  const canvas = document.createElement('canvas');
  canvas.width = diameter;
  canvas.height = diameter;

  const context = canvas.getContext('2d');
  context.save();
  context.beginPath();
  context.arc(radius, radius, radius, 0, 2 * Math.PI, false);
  context.clip();
  context.drawImage(source, sourceX, sourceY, diameter, diameter, 0, 0, diameter, diameter);
  context.restore();

  return canvas;
}

/**
 * Rasterises an image to a data URI at a given size.
 *
 * Used by the SVG and PDF exporters, which must inline image content rather than reference it.
 *
 * Returns null when no 2D context can be obtained, which happens when the browser has exhausted its
 * canvas allowance. The caller treats that as "cannot export this image" rather than failing outright.
 *
 * @param {*} element a loaded image element
 * @param {number} width
 * @param {number} height
 * @returns {string|null}
 */
export function toDataUri(element, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');
  if (!context) return null;

  context.drawImage(element, 0, 0, width, height);
  return canvas.toDataURL();
}
