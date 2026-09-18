/**
 * Primitives for building the exported SVG document.
 *
 * Artifact provenance (16594-16607):
 *
 *   `nA` -> `SVG_NAMESPACE`         `oA` -> `WEB_SAFE_FONT_FAMILIES`
 *   `iA` -> `SVG_FONT_FORMATS`      `rA` -> `arrayBufferToBase64`
 *   `sA` -> `createSvgElement`
 */

import { forEachValue } from '../chart/coreUtils.js';

/** SVG elements must be created in this namespace, or the browser treats them as unknown HTML. */
export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * Font families an SVG viewer can be relied on to resolve without embedding.
 *
 * A set rather than a list because membership is the only question asked. Note that several entries are
 * **quoted** — `"'times new roman'"`, `"'courier new'"` — because a family name containing spaces arrives
 * from a parsed CSS font stack with its quotes intact, and stripping them here would mean the lookup
 * never matched.
 *
 * The list mixes concrete families (arial, verdana) with CSS generics (serif, monospace, math, emoji).
 * Both are safe for the same reason: the viewer resolves them itself.
 */
export const WEB_SAFE_FONT_FAMILIES = Object.freeze({
  arial: true,
  "'courier new'": true,
  georgia: true,
  tahoma: true,
  "'times new roman'": true,
  "'trebuchet ms'": true,
  verdana: true,
  cursive: true,
  emoji: true,
  fangsong: true,
  fantasy: true,
  math: true,
  monospace: true,
  'sans-serif': true,
  serif: true,
  courier: true,
  helvetica: true,
  times: true,
});

/**
 * File extension to the `format()` name a CSS `@font-face` rule expects.
 *
 * Only the two that differ are listed; `woff` and `woff2` are their own format names, so an unmapped
 * extension is used as-is by the caller.
 */
export const SVG_FONT_FORMATS = Object.freeze({
  otf: 'opentype',
  ttf: 'truetype',
});

/**
 * Base64-encodes a binary buffer, for inlining a font in a data URI.
 *
 * Built by accumulating characters rather than via `String.fromCharCode(...bytes)`, which would spread a
 * font-sized array across the argument list and overflow the call stack. Preserved from the artifact, and
 * the reason is worth keeping: fonts are routinely hundreds of kilobytes.
 *
 * @param {ArrayBuffer} buffer
 * @returns {string} base64
 */
export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const length = bytes.byteLength;

  let binary = '';
  for (let i = 0; i < length; i += 1) binary += String.fromCharCode(bytes[i]);

  return window.btoa(binary);
}

/**
 * Creates an SVG element with the given attributes.
 *
 * Attributes are set with `setAttribute` rather than assigned as properties, because SVG presentation
 * attributes are not all reflected as DOM properties and several are hyphenated.
 *
 * @param {string} tagName
 * @param {Object<string, string|number>} attributes
 * @returns {Element}
 */
export function createSvgElement(tagName, attributes) {
  const element = document.createElementNS(SVG_NAMESPACE, tagName);

  // Note the callback order: `forEachValue` yields (value, key), so the name is the second argument.
  forEachValue(attributes, (value, name) => {
    element.setAttribute(name, value);
  });

  return element;
}
