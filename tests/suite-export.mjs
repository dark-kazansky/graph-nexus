/**
 * Persisted suite for the export stack: SVG emitters, PDF drawers, the raster/SVG/PDF/diagnostic
 * plugins, and the shared export setup (background, format options, viewport, overlays).
 *
 * All thirteen modules import cleanly without a DOM — every `document`/`window` reference is made at
 * call time, not at module scope — so everything is imported **statically** and the browser globals are
 * installed on `globalThis` below. That was verified by importing each module in a bare node process
 * before this suite was written; if that ever stops being true the imports will have to move behind
 * `await import()`.
 *
 * What the assertions are actually pinning:
 *
 *  - **Path data** is compared as a command sequence with its number formatting, because both the SVG
 *    exporter and the PDF exporter feed these strings to a parser that is unforgiving about either.
 *  - **Attribute values are stored raw.** None of `svgElements`/`svgShapes`/`svgTextAndImages` escapes
 *    `& < > "`; escaping is `XMLSerializer`'s job at the end of `finish()`. That split is pinned in both
 *    places — raw in the element, escaped in the serialised markup — because it is the only reason a
 *    colour or font name containing a quote does not corrupt the document.
 *  - **State-setting order** in the PDF drawers, since PDFKit state persists between primitives and the
 *    whole correctness of `paint()` rests on `applyFill`/`applyOutline` having run first.
 *  - **Plugin registration shape** (`pluginType`, `name`, `load`, and `initialize` for PDF only), which
 *    is what `imageExporter` dispatches on.
 *
 * Defects pinned rather than fixed (see comments at each site):
 *
 *  1. `pdfLinearGradient` reads its offset-0 clamp colour **before** the sort and its offset-1 clamp
 *     **after**, so out-of-order stops get the wrong low clamp. Documented in src as a latent bug in the
 *     original; pinned here in both the ordered and out-of-order cases.
 *  2. `pdfLinearGradient` and `addLinearGradient` both **sort the caller's `stops` array in place**.
 *  3. `createSvgExportPlugin.load` builds `root` and then tests `if (!target) throw` — dead code, the
 *     value was just created. Same shape in `createTestExportPlugin`. Pinned as unreachable.
 *  4. `createSvgExportPlugin.finish` emits an `@font-face` for every key in `usedFonts`, but `appendText`
 *     writes into `usedFonts` (as `boldFonts`) for **embedded** families only — so the key always has an
 *     entry in `embeddedFonts`. Assert the coupling, because breaking it throws on `font.format`.
 *  5. `appendText` records `family-bold` in `boldFonts`, which is exactly the key `finish` needs for the
 *     `@font-face` — but the emitted rule then names the family `arial-bold`, which is what the `text`
 *     element asks for too. Self-consistent, unusual, pinned.
 *
 * Run: node tests/suite-export.mjs
 */
import assert from 'node:assert';

/* ============================================================ browser stubs */

/** Attribute/text escaping, matching what a real `XMLSerializer` does. */
const escapeAttribute = value => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escapeText = value => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class StubElement {
  constructor(tagName, namespaceURI) {
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.attributes = {};
    this.childNodes = [];
    this.style = {};
    this.textContent = '';
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }

  /** Real DOM returns null for a missing attribute, and `appendImage` branches on that. */
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }

  appendChild(child) { this.childNodes.push(child); return child; }

  /**
   * HONOURS THE `deep` FLAG, as the real DOM does. It used to copy children unconditionally, which made
   * every "the clone is deep" assertion in the suite vacuous — a `cloneNode(false)` in the exporters would
   * have produced an identical tree here.
   */
  cloneNode(deep) {
    const copy = new StubElement(this.tagName, this.namespaceURI);
    copy.attributes = { ...this.attributes };
    copy.textContent = this.textContent;
    copy.childNodes = deep ? this.childNodes.map(child => child.cloneNode(true)) : [];
    return copy;
  }
}

/** Serialises to markup, so attribute and text escaping can be asserted end to end. */
function serialize(element) {
  const attributes = Object.keys(element.attributes)
    .map(name => ` ${name}="${escapeAttribute(element.attributes[name])}"`).join('');
  const inner = element.childNodes.map(serialize).join('') + escapeText(element.textContent);
  return `<${element.tagName}${attributes}>${inner}</${element.tagName}>`;
}

/** Flattens a tree to `[tagName, ...]` for structural assertions. */
const tagsOf = element => element.childNodes.map(child => child.tagName);
const descendants = element => element.childNodes
  .reduce((all, child) => all.concat([child], descendants(child)), []);

/** Flip to false to exercise the "no 2D context" branches (`fontIconAsImage`, `toDataUri`). */
let canvasContextAvailable = true;
/**
 * Flip to true to make `getImageData` throw, which is the only way to reach `imageStore`'s CORS
 * retry: a tainted canvas is detected by provoking the read, not by waiting for an error.
 */
let canvasReadThrows = false;
/** Every canvas the code under test created, newest last. */
const canvases = [];

const createCanvasStub = () => {
  const calls = [];
  const canvas = {
    tagName: 'canvas',
    width: 0,
    height: 0,
    style: {},
    calls,
    getContext() {
      if (!canvasContextAvailable) return null;
      if (!canvas.context) {
        canvas.context = {
          canvas,
          calls,
          fillRect: (...a) => calls.push(['fillRect', ...a]),
          fillText: (...a) => calls.push(['fillText', ...a]),
          drawImage: (...a) => calls.push(['drawImage', ...a]),
          // Deterministic width so measured/centred positions are computable in the assertions.
          measureText: text => ({ width: text.length * 10 }),
          // The rest exist for `imageStore`'s taint probe, `circularCutoutOf` and
          // `colouriseImage`. None of the earlier sections calls any of them, so they only ever
          // record; `getImageData` is the one with a switchable failure.
          clearRect: (...a) => calls.push(['clearRect', ...a]),
          save: () => calls.push(['save']),
          restore: () => calls.push(['restore']),
          beginPath: () => calls.push(['beginPath']),
          arc: (...a) => calls.push(['arc', ...a]),
          clip: () => calls.push(['clip']),
          putImageData: (...a) => calls.push(['putImageData', ...a.slice(1)]),
          getImageData: (x, y, w, h) => {
            calls.push(['getImageData', x, y, w, h]);
            if (canvasReadThrows) throw new Error('tainted canvas');
            return { data: new Uint8ClampedArray(Math.max(w * h, 1) * 4) };
          },
        };
      }
      return canvas.context;
    },
    toDataURL: () => `data:image/png;base64,CANVAS${canvas.width}x${canvas.height}`,
    toBlob: (callback, mimeType) => { calls.push(['toBlob', mimeType]); callback(canvas.blob ?? { mimeType }); },
  };
  canvases.push(canvas);
  return canvas;
};

/**
 * Every namespaced element the code under test created. The SVG plugin never hands its root back — only
 * a blob URL — so this is how the document is reached without re-parsing the serialised markup.
 */
const allElements = [];

globalThis.document = {
  createElementNS: (namespaceURI, tagName) => {
    const element = new StubElement(tagName, namespaceURI);
    allElements.push(element);
    return element;
  },
  createElement: tagName => (tagName === 'canvas' ? createCanvasStub() : new StubElement(tagName, null)),
  body: { appendChild: () => {} },
};

/** Blobs made by the plugins, in order, so `finish` can be checked without a real URL store. */
const blobs = [];
globalThis.Blob = class {
  constructor(parts, options) { this.parts = parts; this.type = options?.type; blobs.push(this); }
};
globalThis.URL = { createObjectURL: blob => `blob:${blobs.indexOf(blob)}` };
globalThis.XMLSerializer = class {
  serializeToString(element) { return serialize(element); }
};
globalThis.window = {
  devicePixelRatio: 1,
  btoa: text => Buffer.from(text, 'binary').toString('base64'),
  URL: globalThis.URL,
};

/** Controllable timers, for `loadFonts`' outstanding-request polling. */
const timers = [];
globalThis.setTimeout = callback => { timers.push(callback); return timers.length; };
const drainTimers = () => { while (timers.length) timers.shift()(); };

/** Controllable XHR, same shape as the one in `core-export-fonts.mjs`. */
const requests = [];
globalThis.XMLHttpRequest = class {
  constructor() { this.DONE = 4; this.readyState = 4; this.status = 200; requests.push(this); }
  open(method, url) { this.method = method; this.url = url; }
  send() { this.sent = true; }
  /** `imageStore.loadSvg` sets both of these before sending; the font path uses neither. */
  overrideMimeType(mimeType) { this.mimeType = mimeType; }
  finish(response) { this.response = response; this.onload(); }
};

/**
 * `imageStore.loadSvg` parses a data-URI SVG directly and tests the result with `instanceof
 * SVGElement`, so the stub parser has to produce something that satisfies that check for markup that
 * looks like SVG and something that does not for markup that does not.
 */
globalThis.SVGElement = class SVGElement extends StubElement {};
globalThis.DOMParser = class {
  parseFromString(markup, mimeType) {
    const looksLikeSvg = /^\s*<svg\b/.test(markup);
    const documentElement = looksLikeSvg
      ? new globalThis.SVGElement('svg', SVG_NAMESPACE_LITERAL)
      : new StubElement('html', null);
    documentElement.setAttribute('data-parsed', `${mimeType}|${markup}`);
    return { documentElement };
  }
};
/** Spelled out rather than imported: the stubs block runs before the module imports. */
const SVG_NAMESPACE_LITERAL = 'http://www.w3.org/2000/svg';

/** Only `defaultImageFactory` reaches this; every store in the suite injects its own factory. */
globalThis.Image = class {
  constructor() { this.src = ''; this.onload = null; this.onerror = null; this.naturalWidth = 1; }
};

/* ============================================================ modules under test */

import {
  SVG_NAMESPACE, WEB_SAFE_FONT_FAMILIES, SVG_FONT_FORMATS, arrayBufferToBase64, createSvgElement,
} from '../src/export/svgElements.js';
import { arcPath, roundedRectanglePath, pathFromPoints } from '../src/export/svgPaths.js';
import {
  rotationTransform, strokeAttributes, fillAttributes, outlineAttributes,
  appendArc, appendLine, appendBezier, appendPath, appendCircle, appendRectangle,
} from '../src/export/svgShapes.js';
import {
  CUT_OUT_CLIP_PATH_ID, cutOutClipPath, addLinearGradient, positionAttributes, imageBoxAttributes,
  appendTriangle, appendImage, fontIconAsImage, appendText,
} from '../src/export/svgTextAndImages.js';
import {
  appendFontFace, embedFonts, createSvgExportPlugin, createTestExportPlugin,
} from '../src/export/svgExportPlugin.js';
import {
  beginTransparencyGroup, endTransparencyGroup, pdfLinearGradient,
  applyStroke, applyFill, applyOutline, paint, drawArc, drawBezier, drawCircle, drawRectangle,
} from '../src/export/pdfShapes.js';
import {
  drawLine, drawTriangle, drawPath, drawGlyphAsImage, drawFontIcon, drawEmoji, drawText,
} from '../src/export/pdfText.js';
import {
  loadPdfFonts, preparePdfDocument, drawImage, createPdfExportPlugin,
} from '../src/export/pdfExportPlugin.js';
import { createImageExportPlugin } from '../src/export/imageExportPlugin.js';
import { drawExportBackground, applyFormatOptions } from '../src/export/exportSetup.js';
import { createExportView } from '../src/export/exportView.js';
import {
  createAttributionImage, createMapAttributionExportOverlays, createBackgroundExportOverlays,
  createRequiredExportOverlays, renderExportOverlays,
} from '../src/export/exportOverlays.js';
import { loadExportPlugin, renderAndFinishExport, createImageExporter } from '../src/export/imageExporter.js';
import { EXPORT_ERRORS, FONT_WARNINGS, PDF_STANDARD_FONTS } from '../src/text/exportFonts.js';
import { MISSING_IMAGE_PNG, createImageStore, defaultImageFactory } from '../src/export/imageStore.js';

/* ============================================================ shared fixtures */

const RED = 'rgb(255, 0, 0)';
const BLUE = 'rgb(0, 0, 255)';

const solidStroke = (colour = RED, opacity = 1) => ({ type: 'solid', colour, opacity });
const gradient = (stops, from = { x: 0, y: 0 }, to = { x: 0, y: 10 }) => ({
  type: 'gradient', direction: { start: from, end: to }, stops,
});
const root = () => new StubElement('svg', SVG_NAMESPACE);

/** Records every PDFKit call in order and stays chainable, as PDFKit's document is. */
function createPdfDoc(overrides = {}) {
  const calls = [];
  const record = name => (...args) => { calls.push([name, ...args]); return doc; };
  const refs = [];
  const doc = {
    calls,
    refs,
    names: () => calls.map(call => call[0]),
    find: name => calls.filter(call => call[0] === name),
    x: 20,
    y: 30,
    // A NON-identity matrix, so `beginTransparencyGroup` stashing it and `endTransparencyGroup`
    // restoring it are distinguishable from the identity it installs in between. Only pdfShapes
    // touches `_ctm`.
    _ctm: [2, 0, 0, 3, 7, 11],
    // Created up front rather than lazily, so a copy made with `Object.assign` shares this object and
    // the stream handlers registered by `finish` are reachable from the copy.
    handlers: {},
    _fontSize: 11,
    _font: { name: 'Helvetica' },
    page: {
      width: 500,
      height: 700,
      margins: { left: 10, right: 10, top: 10, bottom: 10 },
      fonts: {},
      xobjects: {},
      ext_gstates: {},
      patterns: {},
      write: chunk => { calls.push(['page.write', chunk]); },
    },
    ref(data) {
      const chunks = [];
      const reference = { data, chunks, write: chunk => chunks.push(chunk), end: () => { reference.ended = true; } };
      refs.push(reference);
      return reference;
    },
    linearGradient(...args) {
      const stops = [];
      const grad = { args, stops, stop: (...stop) => { stops.push(stop); return grad; } };
      calls.push(['linearGradient', ...args]);
      doc.gradients = (doc.gradients || []).concat([grad]);
      return grad;
    },
    strokeColor: record('strokeColor'),
    fillColor: record('fillColor'),
    fillOpacity: record('fillOpacity'),
    lineWidth: record('lineWidth'),
    lineCap: record('lineCap'),
    dash: record('dash'),
    undash: record('undash'),
    path: record('path'),
    rect: record('rect'),
    circle: record('circle'),
    ellipse: record('ellipse'),
    clip: record('clip'),
    polygon: record('polygon'),
    translate: record('translate'),
    rotate: record('rotate'),
    save: record('save'),
    restore: record('restore'),
    stroke: record('stroke'),
    fill: record('fill'),
    fillAndStroke: record('fillAndStroke'),
    image: record('image'),
    font: record('font'),
    fontSize: record('fontSize'),
    registerFont: record('registerFont'),
    addContent: record('addContent'),
    text: record('text'),
    moveDown: record('moveDown'),
    end: record('end'),
    on: (event, handler) => { doc.handlers[event] = handler; return doc; },
    widthOfString: text => text.length * 5,
    heightOfString: () => 40,
    currentLineHeight: () => 12,
    ...overrides,
  };
  return doc;
}

/* ============================================================ svgPaths */

{
  // Number formatting is part of the contract: the builders interpolate raw JS numbers, so an exact
  // integer has no decimal point and a computed coordinate keeps full float precision. A consumer
  // parsing the `d` attribute sees whatever `String(number)` produced.
  const quarter = arcPath(10, 20, 5, 0, Math.PI / 2);
  assert.strictEqual(quarter, 'M 15 20 A 5 5 0 0 1 10 25');
  // And nothing rounds: an irrational endpoint is interpolated at full double precision.
  assert.strictEqual(
    arcPath(0, 0, 1, 0, 1),
    `M 1 0 A 1 1 0 0 1 ${Math.cos(1)} ${Math.sin(1)}`,
  );
  assert.ok(arcPath(0, 0, 1, 0, 1).indexOf('0.5403023058681398') !== -1);

  const parts = quarter.split(' ');
  assert.strictEqual(parts[0], 'M', 'starts with a moveto — an arc that begins with A has no current point');
  assert.strictEqual(parts[3], 'A');
  // Both radii equal: these are circular arcs only.
  assert.strictEqual(parts[4], parts[5]);
  assert.strictEqual(parts[6], '0', 'x-axis-rotation is meaningless for a circle');

  // The large-arc flag is the one real decision. A sweep of exactly half a turn is still the short way.
  const flagOf = path => path.split(' ')[7];
  assert.strictEqual(flagOf(arcPath(0, 0, 1, 0, Math.PI)), '0', 'exactly PI takes the <= branch');
  assert.strictEqual(flagOf(arcPath(0, 0, 1, 0, Math.PI + 0.01)), '1');
  assert.strictEqual(flagOf(arcPath(0, 0, 1, 0, 2 * Math.PI)), '1');
  // Reversed angles give a negative sweep, which is also "short" — a caller wanting the long way round
  // backwards cannot express it, since the sweep flag is hard-wired to 1.
  assert.strictEqual(flagOf(arcPath(0, 0, 1, Math.PI, 0)), '0');
  assert.strictEqual(arcPath(0, 0, 1, 0, 1).split(' ')[8], '1', 'sweep flag is fixed at 1');

  // Corner order is [topLeft, topRight, bottomRight, bottomLeft]. Distinct radii make the trace legible:
  // clockwise from just right of the top-left corner and back to it.
  const rounded = roundedRectanglePath(0, 100, 0, 50, [1, 2, 3, 4]);
  assert.strictEqual(
    rounded,
    'M 1 0 H 98 A 2 2 0 0 1 100 2 V 47 A 3 3 0 0 1 97 50 H 4 A 4 4 0 0 1 0 46 V 1 A 1 1 0 0 1 1 0 Z',
  );
  const commands = rounded.match(/[A-Z]/g);
  assert.deepStrictEqual(commands, ['M', 'H', 'A', 'V', 'A', 'H', 'A', 'V', 'A', 'Z']);
  assert.strictEqual(commands[commands.length - 1], 'Z', 'a rectangle must close, or its outline has a seam');
  // The final arc lands exactly on the start point, so the closing Z is a no-op rather than a jump.
  assert.ok(rounded.startsWith('M 1 0 '));
  assert.ok(rounded.endsWith('A 1 1 0 0 1 1 0 Z'));

  // All-zero radii still emit the arcs, as zero-radius arcs — SVG treats those as lines, so the shape is
  // right, but this is why the callers test `some(radius > 0)` before choosing a path over a <rect>.
  assert.strictEqual(
    roundedRectanglePath(0, 10, 0, 10, [0, 0, 0, 0]),
    'M 0 0 H 10 A 0 0 0 0 1 10 0 V 10 A 0 0 0 0 1 10 10 H 0 A 0 0 0 0 1 0 10 V 0 A 0 0 0 0 1 0 0 Z',
  );

  // pathFromPoints: each point carries its own command.
  assert.strictEqual(
    pathFromPoints([
      { type: 'M', x: 0, y: 0 },
      { type: 'L', x: 10, y: 0 },
      { type: 'A', x: 10, y: 10, radius: 4 },
      { type: 'L', x: 0, y: 10 },
    ]),
    'M 0 0 L 10 0 A 4 4 0 0 1 10 10 L 0 10',
  );
  // Closed adds Z and nothing else.
  assert.strictEqual(pathFromPoints([{ type: 'M', x: 1, y: 2 }], true), 'M 1 2 Z');
  assert.strictEqual(pathFromPoints([{ type: 'M', x: 1, y: 2 }], false), 'M 1 2');
  assert.strictEqual(pathFromPoints([]), '', 'no points is an empty d, not a malformed one');
  // A radius-less arc degenerates to radius 0, which SVG draws as a line — a malformed arc silently
  // becomes a straight segment rather than breaking the whole path.
  assert.strictEqual(pathFromPoints([{ type: 'A', x: 5, y: 5 }]), 'A 0 0 0 0 1 5 5');
  // An unknown type is passed through verbatim: nothing validates the command letter.
  assert.strictEqual(pathFromPoints([{ type: 'Q', x: 1, y: 1 }]), 'Q 1 1');
}

/* ============================================================ svgElements */

{
  assert.strictEqual(SVG_NAMESPACE, 'http://www.w3.org/2000/svg');

  // Families with spaces are keyed WITH their quotes, because lookups arrive normalised through
  // `quoteIfNeeded`. Dropping the quotes here would mean the lookup never matched and every
  // Times New Roman run was reported as a fallback.
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES["'times new roman'"], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES["'courier new'"], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES['times new roman'], undefined);
  // CSS generics are in the same table as concrete families: the viewer resolves both.
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES['sans-serif'], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.arial, true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.roboto, undefined);
  assert.ok(Object.isFrozen(WEB_SAFE_FONT_FAMILIES));

  // Only the two extensions whose @font-face format name differs are listed; the rest are used as-is.
  assert.deepStrictEqual({ ...SVG_FONT_FORMATS }, { otf: 'opentype', ttf: 'truetype' });
  assert.strictEqual(SVG_FONT_FORMATS.woff, undefined);

  // Base64 is built one char at a time specifically to avoid spreading a font-sized array into
  // `fromCharCode`. Round-trip a byte range that includes 0 and 255.
  const bytes = new Uint8Array([0, 1, 65, 66, 67, 254, 255]);
  const encoded = arrayBufferToBase64(bytes.buffer);
  assert.strictEqual(encoded, Buffer.from(bytes).toString('base64'));
  assert.deepStrictEqual(Array.from(Buffer.from(encoded, 'base64')), Array.from(bytes));
  assert.strictEqual(arrayBufferToBase64(new Uint8Array([]).buffer), '');

  // createSvgElement: right namespace, and attributes set by name — including hyphenated ones that are
  // not reflected as DOM properties, which is why `setAttribute` is used rather than assignment.
  const element = createSvgElement('text', { 'font-size': '12px', x: 3, 'fill-opacity': 0.5 });
  assert.strictEqual(element.namespaceURI, SVG_NAMESPACE);
  assert.strictEqual(element.tagName, 'text');
  assert.deepStrictEqual(element.attributes, { 'font-size': '12px', x: '3', 'fill-opacity': '0.5' });

  // Values are stored RAW — no escaping happens here. `& < > "` reach the element untouched and are
  // escaped only when serialised, which is the split the exporter relies on.
  const hostile = createSvgElement('text', { 'font-family': 'a&b<c>"d"' });
  assert.strictEqual(hostile.getAttribute('font-family'), 'a&b<c>"d"');
  assert.strictEqual(
    serialize(hostile),
    '<text font-family="a&amp;b&lt;c&gt;&quot;d&quot;"></text>',
  );

  // No attributes at all is legal: `forEachValue` tolerates undefined.
  assert.deepStrictEqual(createSvgElement('g', {}).attributes, {});
  assert.deepStrictEqual(createSvgElement('g', undefined).attributes, {});
}

/* ============================================================ svgShapes: attribute helpers */

{
  // translate BEFORE rotate, so the rotation is about the primitive's own origin. Reversing the two
  // rotates about the document origin and throws the primitive across the canvas.
  assert.strictEqual(
    rotationTransform({ angle: Math.PI / 2, origin: { x: 10, y: 20 } }),
    'translate(10 20) rotate(90)',
  );
  assert.strictEqual(rotationTransform({ angle: 0, origin: { x: 0, y: 0 } }), 'translate(0 0) rotate(0)');
  // Radians in, degrees out — SVG's rotate() takes degrees and the chart works in radians.
  assert.strictEqual(rotationTransform({ angle: Math.PI, origin: { x: 1, y: 2 } }), 'translate(1 2) rotate(180)');
  assert.ok(rotationTransform({ angle: -Math.PI / 4, origin: { x: 0, y: 0 } }).endsWith('rotate(-45)'));

  // Solid stroke: colour plus a separate stroke-opacity, since SVG has no rgba-in-attribute equivalent
  // that older viewers honour.
  assert.deepStrictEqual(strokeAttributes(solidStroke(RED, 0.5), 3, undefined, 0, () => 'x'), {
    stroke: RED, 'stroke-opacity': '0.5', 'stroke-width': '3',
  });

  // Gradient stroke: referenced by id, and NO stroke-opacity — the gradient's stops carry it.
  const registered = [];
  const addGradient = value => { registered.push(value); return `g${registered.length}`; };
  const gradientAttrs = strokeAttributes(gradient([]), 2, undefined, 0, addGradient);
  assert.deepStrictEqual(gradientAttrs, { stroke: 'url(#g1)', 'stroke-width': '2' });
  assert.strictEqual('stroke-opacity' in gradientAttrs, false);
  assert.strictEqual(registered.length, 1, 'the gradient is registered exactly once per use');

  // Dashing: the pattern's own offset and the caller's extra offset are ADDED. That sum is how a dashed
  // link animates — the same pattern re-emitted with a growing offset.
  assert.deepStrictEqual(
    strokeAttributes(solidStroke(), 1, { dash: 4, gap: 2, dashOffset: 3 }, 5, addGradient),
    {
      stroke: RED, 'stroke-opacity': '1', 'stroke-width': '1',
      'stroke-dasharray': '4 2', 'stroke-dashoffset': '8',
    },
  );
  // A missing dashOffset counts as 0 rather than producing 'NaN'.
  assert.strictEqual(
    strokeAttributes(solidStroke(), 1, { dash: 4, gap: 2 }, 5, addGradient)['stroke-dashoffset'],
    '5',
  );
  // Sub-1 dashes get round caps so a dotted line reads as dots; the threshold is exclusive.
  assert.strictEqual(
    strokeAttributes(solidStroke(), 1, { dash: 0.5, gap: 2 }, 0, addGradient)['stroke-linecap'],
    'round',
  );
  assert.strictEqual(
    strokeAttributes(solidStroke(), 1, { dash: 1, gap: 2 }, 0, addGradient)['stroke-linecap'],
    undefined,
  );
  // No dashing means no dash attributes at all — not empty ones, which would still reset a pattern.
  assert.strictEqual('stroke-dasharray' in strokeAttributes(solidStroke(), 1, undefined, 0, addGradient), false);

  // The explicit `none` is load-bearing: SVG's default fill is BLACK, so an unfilled shape emitted
  // without it comes out solid.
  assert.deepStrictEqual(fillAttributes(undefined), { fill: 'none' });
  assert.deepStrictEqual(fillAttributes({ colour: BLUE, opacity: 0.25 }), { fill: BLUE, 'fill-opacity': '0.25' });

  // Outline: simpler than stroke (no gradients, no offsets), and a zero-width stroke is no stroke.
  assert.deepStrictEqual(outlineAttributes({ colour: RED, opacity: 1, width: 2 }), {
    stroke: RED, 'stroke-opacity': '1', 'stroke-width': '2',
  });
  assert.deepStrictEqual(outlineAttributes({ colour: RED, opacity: 1, width: 0 }), { stroke: 'none' });
  assert.deepStrictEqual(outlineAttributes(undefined), { stroke: 'none' });
  assert.strictEqual(
    outlineAttributes({ colour: RED, opacity: 1, width: 2 }, { dash: 3, gap: 1 })['stroke-dasharray'],
    '3 1',
  );
  // No dash offset in the outline form, even when one is supplied on the dashing object.
  assert.strictEqual(
    'stroke-dashoffset' in outlineAttributes({ colour: RED, opacity: 1, width: 2 }, { dash: 3, gap: 1, dashOffset: 9 }),
    false,
  );
}

/* ============================================================ svgShapes: emitters */

{
  const addGradient = () => 'grad0';

  // One path per arc segment. Segments exist because a link may change colour along its length; each
  // carries its own offset so a dash pattern continues across the join instead of restarting.
  // The centre is off-origin with x !== y, and the radius differs from both, so a transposed centre or
  // a radius read from the wrong variable changes the emitted path. An arc at (0, 0) hides all three.
  const arcParent = root();
  appendArc(arcParent, {
    x: 4, y: 9, r: 10, strokeWidth: 2, dashing: { dash: 4, gap: 2 },
    segments: [
      { startAngle: 0, endAngle: 1, strokeStyle: solidStroke(RED), offset: 0 },
      { startAngle: 1, endAngle: 2, strokeStyle: solidStroke(BLUE), offset: 7 },
    ],
  }, addGradient);
  assert.deepStrictEqual(tagsOf(arcParent), ['path', 'path']);
  assert.strictEqual(arcParent.childNodes[0].getAttribute('fill'), 'none', 'a stroked path must say fill:none');
  assert.strictEqual(arcParent.childNodes[0].getAttribute('stroke'), RED);
  assert.strictEqual(arcParent.childNodes[1].getAttribute('stroke'), BLUE);
  assert.strictEqual(arcParent.childNodes[0].getAttribute('stroke-dashoffset'), '0');
  assert.strictEqual(arcParent.childNodes[1].getAttribute('stroke-dashoffset'), '7');
  assert.strictEqual(arcParent.childNodes[0].getAttribute('d'), arcPath(4, 9, 10, 0, 1));
  assert.strictEqual(arcParent.childNodes[1].getAttribute('d'), arcPath(4, 9, 10, 1, 2));

  // A segment with NO `offset` still passes `undefined` through, so `extraDashOffset`'s default is
  // reachable and must be 0. Nothing else in the suite exercises that default: every other dashed
  // call site supplies an offset explicitly, which would let a non-zero default through unnoticed.
  const noOffsetParent = root();
  appendArc(noOffsetParent, {
    x: 0, y: 0, r: 10, strokeWidth: 2, dashing: { dash: 4, gap: 2 },
    segments: [{ startAngle: 0, endAngle: 1, strokeStyle: solidStroke(RED) }],
  }, addGradient);
  assert.strictEqual(noOffsetParent.childNodes[0].getAttribute('stroke-dashoffset'), '0');

  // A line is a two-command path rather than <line>, so dashing/gradients/offsets go through exactly the
  // same code as every other stroked primitive.
  const lineParent = root();
  appendLine(lineParent, {
    start: { x: 1, y: 2 }, end: { x: 3, y: 4 },
    strokeStyle: solidStroke(), strokeWidth: 1, offset: 2, dashing: { dash: 2, gap: 2 },
  }, addGradient);
  assert.deepStrictEqual(tagsOf(lineParent), ['path']);
  assert.strictEqual(lineParent.childNodes[0].getAttribute('d'), 'M 1 2 L 3 4');
  assert.strictEqual(lineParent.childNodes[0].getAttribute('stroke-dashoffset'), '2');

  // Bezier: four x and four y per segment — start, two controls, end.
  const bezierParent = root();
  appendBezier(bezierParent, {
    strokeWidth: 3,
    segments: [
      { xs: [0, 1, 2, 3], ys: [10, 11, 12, 13], strokeStyle: solidStroke(RED) },
      // No style of its own: falls back to segments[0].strokeStyle. That fallback is a reconstruction —
      // the artifact's expression evaluated to undefined, which would have emitted `stroke: undefined`.
      { xs: [3, 4, 5, 6], ys: [13, 14, 15, 16] },
      // A style of its own, DIFFERENT from the first segment's, so the fallback is a fallback rather
      // than an override: reversing the two operands would repaint this segment red.
      { xs: [6, 7, 8, 9], ys: [16, 17, 18, 19], strokeStyle: solidStroke(BLUE) },
    ],
  }, addGradient);
  assert.strictEqual(bezierParent.childNodes[0].getAttribute('d'), 'M 0 10 C 1 11 2 12 3 13');
  assert.strictEqual(bezierParent.childNodes[1].getAttribute('d'), 'M 3 13 C 4 14 5 15 6 16');
  assert.strictEqual(bezierParent.childNodes[1].getAttribute('stroke'), RED, 'inherits the first segment style');
  assert.strictEqual(bezierParent.childNodes[2].getAttribute('stroke'), BLUE, 'keeps its own style');

  // appendPath spreads `{type:'solid', ...stroke}` — a DEFAULT, not a forcing, because the spread comes
  // second. A gradient-stroked path therefore still takes the gradient branch. Reversing the order would
  // silently disable gradient strokes on paths, so both directions are pinned.
  const solidPathParent = root();
  appendPath(solidPathParent, {
    segments: [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 5, y: 5 }],
    isClosed: true,
    stroke: { colour: RED, opacity: 1, width: 2 },
  }, addGradient);
  assert.strictEqual(solidPathParent.childNodes[0].getAttribute('d'), 'M 0 0 L 5 5 Z');
  assert.strictEqual(solidPathParent.childNodes[0].getAttribute('stroke'), RED);
  // The width comes from the stroke's own `width`, which is deliberately different from its opacity
  // here — the two are adjacent properties on one object and easy to transpose.
  assert.strictEqual(solidPathParent.childNodes[0].getAttribute('stroke-width'), '2');
  assert.strictEqual(solidPathParent.childNodes[0].getAttribute('stroke-opacity'), '1');
  // fill:none on a stroked path, for the same reason as everywhere else: the SVG default is black.
  assert.strictEqual(solidPathParent.childNodes[0].getAttribute('fill'), 'none');

  const gradientPathParent = root();
  appendPath(gradientPathParent, {
    segments: [{ type: 'M', x: 0, y: 0 }],
    isClosed: false,
    stroke: { type: 'gradient', width: 2, direction: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }, stops: [] },
  }, () => 'gradFromPath');
  assert.strictEqual(gradientPathParent.childNodes[0].getAttribute('stroke'), 'url(#gradFromPath)');

  // Circle: cx/cy/r plus fill and outline, all as strings.
  const circleParent = root();
  appendCircle(circleParent, { x: 5, y: 6, r: 7, fill: { colour: BLUE, opacity: 1 }, stroke: undefined });
  assert.deepStrictEqual(circleParent.childNodes[0].attributes, {
    cx: '5', cy: '6', r: '7', fill: BLUE, 'fill-opacity': '1', stroke: 'none',
  });

  // A circle WITH an outline and a dash pattern. Without this case the `outlineAttributes(stroke,
  // dashing)` call is only ever made with two undefined arguments, so transposing them — or dropping
  // the dashing altogether — produces the identical `{ stroke: 'none' }` and looks correct.
  const dashedCircleParent = root();
  appendCircle(dashedCircleParent, {
    x: 12, y: 5, r: 8,
    fill: { colour: BLUE, opacity: 0.4 },
    stroke: { colour: RED, opacity: 0.9, width: 3 },
    dashing: { dash: 6, gap: 2 },
  });
  assert.deepStrictEqual(dashedCircleParent.childNodes[0].attributes, {
    cx: '12', cy: '5', r: '8',
    fill: BLUE, 'fill-opacity': '0.4',
    stroke: RED, 'stroke-opacity': '0.9', 'stroke-width': '3', 'stroke-dasharray': '6 2',
  });

  // Rectangle, square corners: a <rect> with width/height, wrapped in a <g>. The group looks redundant
  // but it means a later transform composes with the shape instead of replacing its attributes.
  const rectParent = root();
  appendRectangle(rectParent, {
    x1: 1, y1: 2, x2: 11, y2: 22, cornerRadii: [0, 0, 0, 0],
    fill: { colour: RED, opacity: 1 }, stroke: { colour: BLUE, opacity: 1, width: 1 },
  }, addGradient);
  assert.deepStrictEqual(tagsOf(rectParent), ['g']);
  const rect = rectParent.childNodes[0].childNodes[0];
  assert.strictEqual(rect.tagName, 'rect');
  assert.strictEqual(rect.getAttribute('width'), '10');
  assert.strictEqual(rect.getAttribute('height'), '20');
  assert.strictEqual(rect.getAttribute('x'), '1');
  assert.strictEqual(rect.getAttribute('d'), null, 'no path data on the <rect> branch');
  // The whole attribute set, not a selection: x and y are distinct here (1 and 2) and the outline is
  // present, so a transposed corner or a dropped outline spread cannot slip past an assertion that
  // only names the attributes it already expects.
  assert.deepStrictEqual(rect.attributes, {
    height: '20', width: '10', x: '1', y: '2',
    fill: RED, 'fill-opacity': '1',
    stroke: BLUE, 'stroke-opacity': '1', 'stroke-width': '1',
  });

  // Any non-zero corner radius switches to a path, because <rect>'s rx/ry round all four corners equally
  // and the chart rounds them independently.
  const roundedParent = root();
  appendRectangle(roundedParent, {
    x1: 0, y1: 0, x2: 10, y2: 10, cornerRadii: [0, 0, 0, 3],
    fill: undefined, stroke: undefined,
    rotation: { angle: Math.PI / 2, origin: { x: 5, y: 5 } },
  }, addGradient);
  const roundedShape = roundedParent.childNodes[0].childNodes[0];
  assert.strictEqual(roundedShape.tagName, 'path');
  assert.strictEqual(roundedShape.getAttribute('d'), roundedRectanglePath(0, 10, 0, 10, [0, 0, 0, 3]));
  // The transform sits on the SHAPE, not the group, despite the group's stated purpose.
  assert.strictEqual(roundedShape.getAttribute('transform'), 'translate(5 5) rotate(90)');
  assert.strictEqual(roundedParent.childNodes[0].getAttribute('transform'), null);
  assert.strictEqual(roundedShape.getAttribute('fill'), 'none');

  // A gradient fill bypasses fillAttributes entirely, so there is no fill-opacity to conflict with it.
  const gradientRectParent = root();
  appendRectangle(gradientRectParent, {
    x1: 0, y1: 0, x2: 4, y2: 4, cornerRadii: undefined,
    fill: { type: 'gradient', stops: [] }, stroke: undefined,
  }, () => 'rectGrad');
  const gradientRect = gradientRectParent.childNodes[0].childNodes[0];
  assert.strictEqual(gradientRect.getAttribute('fill'), 'url(#rectGrad)');
  assert.strictEqual(gradientRect.getAttribute('fill-opacity'), null);
}

/* ============================================================ svgTextAndImages: defs and boxes */

{
  assert.strictEqual(CUT_OUT_CLIP_PATH_ID, 'cut-out-clip-path');

  // One definition serves every image size because the ellipse is expressed in fractions of whatever it
  // clips — that is what `objectBoundingBox` buys, and it is why the id is a shared constant.
  const clip = cutOutClipPath();
  assert.strictEqual(clip.tagName, 'clipPath');
  assert.deepStrictEqual(clip.attributes, { id: CUT_OUT_CLIP_PATH_ID, clipPathUnits: 'objectBoundingBox' });
  assert.deepStrictEqual(tagsOf(clip), ['ellipse']);
  assert.deepStrictEqual(clip.childNodes[0].attributes, { cx: '0.5', cy: '0.5', rx: '0.5', ry: '0.5' });

  const defs = new StubElement('defs', SVG_NAMESPACE);
  const stops = [
    { offset: 0.9, colour: BLUE, opacity: 0.5 },
    { offset: 0.1, colour: RED, opacity: 1 },
  ];
  const id = addLinearGradient(defs, gradient(stops, { x: 1, y: 2 }, { x: 3, y: 4 }), 7);
  assert.strictEqual(id, 'gradient7', 'the sequence number is the whole uniqueness guarantee');
  const linear = defs.childNodes[0];
  assert.strictEqual(linear.tagName, 'linearGradient');
  // userSpaceOnUse: the direction is in chart coordinates, so one gradient stays aligned across several
  // primitives. objectBoundingBox here would re-fit it to each shape.
  assert.deepStrictEqual(linear.attributes, {
    id: 'gradient7', gradientUnits: 'userSpaceOnUse', x1: '1', y1: '2', x2: '3', y2: '4',
  });
  // Stops are emitted in ASCENDING offset order regardless of the order supplied. SVG renders
  // unpredictably otherwise and nothing upstream guarantees the order.
  assert.deepStrictEqual(linear.childNodes.map(stop => stop.getAttribute('offset')), ['0.1', '0.9']);
  // Each child is a `<stop>`. Reading only the attributes above cannot see the element NAME, and an SVG
  // gradient with correctly-attributed children of any other name renders nothing.
  assert.deepStrictEqual(tagsOf(linear), ['stop', 'stop']);
  // The whole serialised stop, which pins the attribute set and its order in the markup — the gradient is
  // emitted into a document, and attribute order is part of what comes out.
  assert.strictEqual(
    serialize(linear.childNodes[0]),
    `<stop offset="0.1" stop-color="${RED}" stop-opacity="1"></stop>`,
  );
  assert.strictEqual(linear.childNodes[0].getAttribute('stop-color'), RED);
  assert.strictEqual(linear.childNodes[0].getAttribute('stop-opacity'), '1');
  // The sort is IN PLACE, so the caller's own array is reordered as a side effect. Pinned, not fixed:
  // callers pass a freshly built stop list, but a shared one would be mutated under them.
  assert.deepStrictEqual(stops.map(stop => stop.offset), [0.1, 0.9]);

  assert.deepStrictEqual(positionAttributes(3, 4), { x: '3', y: '4' });
  assert.deepStrictEqual(positionAttributes(3, 4, { angle: 0, origin: { x: 1, y: 1 } }), {
    x: '3', y: '4', transform: 'translate(1 1) rotate(0)',
  });

  // Width and height are derived from the corners; alpha becomes `opacity`, not `fill-opacity`, because
  // an <image> has no fill.
  // alpha 0.25 rather than 0.5 deliberately: 0.5 is its own complement, so an opacity emitted as `1 - alpha`
  // would be indistinguishable from the right one.
  assert.deepStrictEqual(imageBoxAttributes({ x1: 5, y1: 6, x2: 25, y2: 16, alpha: 0.25 }), {
    x: '5', y: '6', width: '20', height: '10', opacity: '0.25',
  });
  assert.strictEqual(
    imageBoxAttributes({ x1: 0, y1: 0, x2: 1, y2: 1, alpha: 1, rotation: { angle: Math.PI, origin: { x: 2, y: 3 } } }).transform,
    'translate(2 3) rotate(180)',
  );

  // Triangle points use `x, y` pairs separated by spaces — the comma placement is what makes the pairs
  // unambiguous to an SVG parser, which otherwise reads six whitespace-separated numbers the same way.
  const triangleParent = root();
  appendTriangle(triangleParent, {
    x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8,
    fill: { colour: RED, opacity: 1 }, stroke: { colour: BLUE, opacity: 1, width: 1 },
    rotation: { angle: 0, origin: { x: 1, y: 1 } },
  });
  const triangle = triangleParent.childNodes[0];
  assert.strictEqual(triangle.tagName, 'polygon');
  assert.strictEqual(triangle.getAttribute('points'), '0, 0 10, 0 5, 8');
  assert.strictEqual(triangle.getAttribute('fill'), RED);
  assert.strictEqual(triangle.getAttribute('stroke'), BLUE);
  assert.strictEqual(triangle.getAttribute('transform'), 'translate(1 1) rotate(0)');
  // The full attribute set IN ORDER: fill group, then outline group, then the transform, and `points`
  // LAST because it is assigned after both spreads. Attribute order reaches the serialised document, and
  // the per-attribute assertions above cannot see it.
  assert.deepStrictEqual(Object.keys(triangle.attributes), [
    'fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-width', 'transform', 'points',
  ]);

  // An UNROTATED triangle gets no transform at all. The fixture above always supplies a rotation, so the
  // `if (rotation)` guard would be removable without it — and `rotationTransform(undefined)` produces a
  // transform naming `undefined` rather than throwing, so the failure would be silent in a real document.
  const plainParent = root();
  appendTriangle(plainParent, {
    x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8,
    fill: { colour: RED, opacity: 1 }, stroke: { colour: BLUE, opacity: 1, width: 1 },
  });
  assert.strictEqual(plainParent.childNodes[0].getAttribute('transform'), null);
}

/* ============================================================ svgTextAndImages: images */

{
  const box = { x1: 0, y1: 0, x2: 100, y2: 80, alpha: 1 };

  // Path 1: the source is an SVG whose markup is known, so it is cloned and inlined and stays vector.
  const markup = new StubElement('svg', SVG_NAMESPACE);
  markup.setAttribute('width', '200px');
  markup.setAttribute('height', '100px');
  markup.appendChild(new StubElement('circle', SVG_NAMESPACE));

  const inlineParent = root();
  appendImage(inlineParent, { ...box, specifier: 'ci', src: { type: 'url', url: 'a.svg' } }, {
    getSVG: () => markup,
    getDataUri: () => { throw new Error('must not rasterise when markup is available'); },
  });
  const group = inlineParent.childNodes[0];
  assert.strictEqual(group.tagName, 'g');
  // Cut-out images clip the GROUP, so the image keeps its own attributes untouched.
  assert.strictEqual(group.getAttribute('clip-path'), `url(#${CUT_OUT_CLIP_PATH_ID})`);
  const clone = group.childNodes[0];
  assert.strictEqual(clone.tagName, 'svg');
  assert.notStrictEqual(clone, markup, 'the source markup is cloned, never adopted');
  assert.deepStrictEqual(tagsOf(clone), ['circle'], 'the clone is deep');
  // A viewBox is synthesised from width/height, via parseInt so a `px` suffix is tolerated. Without it
  // the clone would not scale to the box it is given.
  assert.strictEqual(clone.getAttribute('viewBox'), '0 0 200 100');
  // The box overwrites the clone's own width/height.
  assert.strictEqual(clone.getAttribute('width'), '100');
  assert.strictEqual(clone.getAttribute('height'), '80');
  assert.strictEqual(markup.getAttribute('viewBox'), null, 'the original is left alone');

  // An existing viewBox is respected, and one that cannot be synthesised is simply absent. The source here
  // ALSO carries width/height, so the `if (!clone.getAttribute('viewBox'))` guard is what preserves it —
  // a source with a viewBox but no dimensions would be preserved by the inner `if (width && height)`
  // instead and would say nothing about the outer guard.
  const withViewBox = new StubElement('svg', SVG_NAMESPACE);
  withViewBox.setAttribute('viewBox', '0 0 9 9');
  withViewBox.setAttribute('width', '300');
  withViewBox.setAttribute('height', '150');
  const keptParent = root();
  appendImage(keptParent, { ...box, src: { type: 'url', url: 'b.svg' } }, { getSVG: () => withViewBox });
  assert.strictEqual(keptParent.childNodes[0].childNodes[0].getAttribute('viewBox'), '0 0 9 9');
  // The group is not a cut-out, so it carries NO clip-path. `getAttribute` returns null for an absent
  // attribute here exactly as the real DOM does, so this distinguishes "never set" from "set to something".
  assert.strictEqual(keptParent.childNodes[0].getAttribute('clip-path'), null);
  // And it is in the SVG namespace — an HTML `g` would serialise into the document and render nothing.
  assert.strictEqual(keptParent.childNodes[0].namespaceURI, SVG_NAMESPACE);

  const noSize = new StubElement('svg', SVG_NAMESPACE);
  const noSizeParent = root();
  appendImage(noSizeParent, { ...box, src: { type: 'url', url: 'c.svg' } }, { getSVG: () => noSize });
  assert.strictEqual(noSizeParent.childNodes[0].childNodes[0].getAttribute('viewBox'), null);

  // BOTH dimensions are needed. A source with only one of them cannot yield a viewBox — half a viewBox
  // would scale the clone wrongly rather than not at all. The fixture above has neither, so it cannot tell
  // the `&&` from an `||` or from a test on width alone.
  const widthOnly = new StubElement('svg', SVG_NAMESPACE);
  widthOnly.setAttribute('width', '200px');
  const widthOnlyParent = root();
  appendImage(widthOnlyParent, { ...box, src: { type: 'url', url: 'c2.svg' } }, { getSVG: () => widthOnly });
  assert.strictEqual(widthOnlyParent.childNodes[0].childNodes[0].getAttribute('viewBox'), null);

  const heightOnly = new StubElement('svg', SVG_NAMESPACE);
  heightOnly.setAttribute('height', '100px');
  const heightOnlyParent = root();
  appendImage(heightOnlyParent, { ...box, src: { type: 'url', url: 'c3.svg' } }, { getSVG: () => heightOnly });
  assert.strictEqual(heightOnlyParent.childNodes[0].childNodes[0].getAttribute('viewBox'), null);

  // Path 2: rasterise. Above the 64px threshold the scale is a flat 2x.
  const rasterCalls = [];
  const bigParent = root();
  appendImage(bigParent, { ...box, src: { type: 'url', url: 'd.png' } }, {
    getSVG: () => null,
    getDataUri: (...args) => { rasterCalls.push(args); return 'data:image/png;base64,BIG'; },
  });
  assert.deepStrictEqual(rasterCalls, [['d.png', 200, 160]]);
  const image = bigParent.childNodes[0].childNodes[0];
  assert.strictEqual(image.tagName, 'image');
  assert.strictEqual(image.getAttribute('href'), 'data:image/png;base64,BIG');
  // The box was already computed to the right shape, so any further fitting would misalign it.
  assert.strictEqual(image.getAttribute('preserveAspectRatio'), 'none');
  assert.strictEqual(image.getAttribute('width'), '100');
  // Attribute set and ORDER: href, then preserveAspectRatio, then the box spread — the box comes LAST so it
  // wins any collision, and that positioning is only observable as order while the key sets stay disjoint.
  assert.deepStrictEqual(Object.keys(image.attributes), [
    'href', 'preserveAspectRatio', 'x', 'y', 'width', 'height', 'opacity',
  ]);

  // Below the threshold the SHORTEST side is rendered to a 128px budget, so a small wide image is scaled
  // by its height. 128/32 = 4, applied to both dimensions.
  const smallCalls = [];
  appendImage(root(), { x1: 0, y1: 0, x2: 64, y2: 32, alpha: 1, src: { type: 'url', url: 'e.png' } }, {
    getSVG: () => null,
    getDataUri: (...args) => { smallCalls.push(args); return 'x'; },
  });
  assert.deepStrictEqual(smallCalls, [['e.png', 256, 128]]);

  // ...and by its WIDTH when the width is the shorter side. The fixture above is wide, so `Math.min` could
  // be replaced by the height extent alone and nothing would notice. 128/32 = 4 again, applied to both.
  const tallCalls = [];
  appendImage(root(), { x1: 0, y1: 0, x2: 32, y2: 64, alpha: 1, src: { type: 'url', url: 'g.png' } }, {
    getSVG: () => null,
    getDataUri: (...args) => { tallCalls.push(args); return 'x'; },
  });
  assert.deepStrictEqual(tallCalls, [['g.png', 128, 256]]);

  // EXACTLY at the threshold, 64 is NOT small — and the two branches happen to agree here anyway, because
  // 128/64 is 2, the same as the normal scale. Pinned deliberately: it is the reason `<` and `<=` are
  // indistinguishable at this boundary, and it stops being true the moment either constant moves.
  const boundaryCalls = [];
  appendImage(root(), { x1: 0, y1: 0, x2: 64, y2: 64, alpha: 1, src: { type: 'url', url: 'h.png' } }, {
    getSVG: () => null,
    getDataUri: (...args) => { boundaryCalls.push(args); return 'x'; },
  });
  assert.deepStrictEqual(boundaryCalls, [['h.png', 128, 128]]);

  // Just ABOVE the threshold the flat 2x applies and no longer coincides with the budget division —
  // 128/65 is not 2 — so this is the fixture that catches the threshold being moved upward.
  const aboveCalls = [];
  appendImage(root(), { x1: 0, y1: 0, x2: 65, y2: 65, alpha: 1, src: { type: 'url', url: 'i.png' } }, {
    getSVG: () => null,
    getDataUri: (...args) => { aboveCalls.push(args); return 'x'; },
  });
  assert.deepStrictEqual(aboveCalls, [['i.png', 130, 130]]);

  // Path 3: rasterising failed — the embedded placeholder leaves a visible mark rather than a hole.
  const missingParent = root();
  appendImage(missingParent, { ...box, src: { type: 'url', url: 'f.png' } }, {
    getSVG: () => null, getDataUri: () => null,
  });
  assert.strictEqual(missingParent.childNodes[0].childNodes[0].getAttribute('href'), MISSING_IMAGE_PNG);

  // An EMPTY data URI counts as failure too: the fallback is `||`, not `??`, so any falsy result gets the
  // placeholder. `href=""` would resolve against the document and fetch the SVG itself.
  const emptyParent = root();
  appendImage(emptyParent, { ...box, src: { type: 'url', url: 'f2.png' } }, {
    getSVG: () => null, getDataUri: () => '',
  });
  assert.strictEqual(emptyParent.childNodes[0].childNodes[0].getAttribute('href'), MISSING_IMAGE_PNG);

  // A non-url source goes through `toDataUri`, which rasterises the element itself. `getSVG` is never
  // consulted, so an element-sourced SVG can never be inlined.
  const elementParent = root();
  const element = { tagName: 'img' };
  appendImage(elementParent, { ...box, src: { type: 'el', el: element } }, {
    getSVG: () => { throw new Error('not consulted for element sources'); },
  });
  const rasterised = canvases[canvases.length - 1];
  assert.strictEqual(rasterised.width, 200);
  assert.strictEqual(rasterised.height, 160);
  assert.deepStrictEqual(rasterised.calls, [['drawImage', element, 0, 0, 200, 160]]);
  assert.strictEqual(
    elementParent.childNodes[0].childNodes[0].getAttribute('href'),
    'data:image/png;base64,CANVAS200x160',
  );

  // With no 2D context `toDataUri` returns null, so the placeholder is used.
  canvasContextAvailable = false;
  const noContextParent = root();
  appendImage(noContextParent, { ...box, src: { type: 'el', el: element } }, { getSVG: () => null });
  assert.strictEqual(noContextParent.childNodes[0].childNodes[0].getAttribute('href'), MISSING_IMAGE_PNG);
  canvasContextAvailable = true;
}

/* ============================================================ svgTextAndImages: icons and text */

{
  const icon = {
    size: 10, colour: { colour: RED, opacity: 0.5 }, fontFamily: 'My Icons',
    text: '\uf000', x: 100, y: 200,
  };

  // Rasterisation budget: drawn at 1.5x the nominal size, on a canvas of at least 128px, so a small icon
  // still survives being scaled up in a viewer.
  const iconImage = fontIconAsImage(icon);
  const iconCanvas = canvases[canvases.length - 1];
  assert.strictEqual(iconCanvas.width, 128, 'max(2 * 15, 128)');
  assert.strictEqual(iconCanvas.height, 128);
  const fillText = iconCanvas.calls.find(call => call[0] === 'fillText');
  assert.deepStrictEqual(fillText, ['fillText', '\uf000', 64, 64], 'centred on the square canvas');
  // The family is quoted (it contains a space) and lowercased before going into the font shorthand.
  assert.strictEqual(iconCanvas.context.font, `${128 / 1.5}px 'my icons', sans-serif`);
  assert.strictEqual(iconCanvas.context.fillStyle, RED);
  assert.strictEqual(iconCanvas.context.textAlign, 'center');
  assert.strictEqual(iconCanvas.context.textBaseline, 'middle');
  // Placed by its top-left corner, so half the drawn size is subtracted to keep it centred on x,y.
  assert.strictEqual(iconImage.tagName, 'image');
  assert.strictEqual(iconImage.getAttribute('x'), `${100 - 7.5}`);
  assert.strictEqual(iconImage.getAttribute('y'), `${200 - 7.5}`);
  assert.strictEqual(iconImage.getAttribute('width'), '15');
  // Height as well as width: the element is placed at the DRAWN size, not the canvas size, and asserting
  // only one of the two leaves the other free to take the 128px canvas edge.
  assert.strictEqual(iconImage.getAttribute('height'), '15');
  assert.strictEqual(iconImage.getAttribute('opacity'), '0.5');
  assert.strictEqual(iconImage.getAttribute('href'), 'data:image/png;base64,CANVAS128x128');
  // href first, then the position spread, then the size and opacity — the order the attributes reach the
  // serialised document in.
  assert.deepStrictEqual(Object.keys(iconImage.attributes), ['href', 'x', 'y', 'width', 'height', 'opacity']);

  // Rotation is FORWARDED to positionAttributes. The fixture above has none, so the argument could be
  // dropped and the element would look identical.
  const rotatedIcon = fontIconAsImage({ ...icon, rotation: { angle: Math.PI / 2, origin: { x: 4, y: 9 } } });
  assert.strictEqual(rotatedIcon.getAttribute('transform'), 'translate(4 9) rotate(90)');

  // A large icon scales the canvas with it rather than staying at the 128px floor.
  fontIconAsImage({ ...icon, size: 200 });
  assert.strictEqual(canvases[canvases.length - 1].width, 600, '2 * 200 * 1.5');

  // Null when there is no 2D context: the caller then falls back to ordinary text.
  canvasContextAvailable = false;
  assert.strictEqual(fontIconAsImage(icon), null);
  canvasContextAvailable = true;

  const textPrimitive = {
    text: 'Hello', x: 10, y: 20, size: 12, colour: { colour: RED, opacity: 0.8 },
    fontFamily: 'Arial', isBold: false, textAlign: 'left',
  };
  const freshState = () => ({ embeddedFonts: {}, fallbackFonts: {}, boldFonts: {} });

  // A web-safe family: used directly, nothing recorded as a fallback.
  let state = freshState();
  let parent = root();
  appendText(parent, textPrimitive, state);
  let text = parent.childNodes[0];
  assert.strictEqual(text.tagName, 'text');
  assert.deepStrictEqual(state.fallbackFonts, {});
  assert.deepStrictEqual(state.boldFonts, {});
  assert.deepStrictEqual(text.attributes, {
    'font-family': 'arial, sans-serif',
    'font-size': '12px',
    fill: RED,
    'fill-opacity': '0.8',
    'dominant-baseline': 'central',
    'text-anchor': 'start',
    x: '10',
    y: '20',
  });
  assert.strictEqual(text.textContent, 'Hello');
  // Attribute ORDER, which the deepStrictEqual above is blind to: the position spread comes LAST in the
  // literal, so x/y follow the presentation attributes into the serialised document.
  assert.deepStrictEqual(Object.keys(text.attributes), [
    'font-family', 'font-size', 'fill', 'fill-opacity', 'dominant-baseline', 'text-anchor', 'x', 'y',
  ]);

  // A ROTATED text run. No other appendText fixture has a rotation, so the argument could be dropped from
  // the positionAttributes call and every element would still come out right. `font-weight` is appended
  // after the spread, so it lands last for a bold rotated run — the one case where both tails are present.
  parent = root();
  appendText(parent, {
    ...textPrimitive, isBold: true, rotation: { angle: Math.PI, origin: { x: 7, y: 8 } },
  }, freshState());
  assert.strictEqual(parent.childNodes[0].getAttribute('transform'), 'translate(7 8) rotate(180)');
  assert.deepStrictEqual(Object.keys(parent.childNodes[0].attributes), [
    'font-family', 'font-size', 'fill', 'fill-opacity', 'dominant-baseline', 'text-anchor',
    'x', 'y', 'transform', 'font-weight',
  ]);

  // `sans-serif` is not appended to itself — it is already the fallback.
  parent = root();
  appendText(parent, { ...textPrimitive, fontFamily: 'sans-serif' }, freshState());
  assert.strictEqual(parent.childNodes[0].getAttribute('font-family'), 'sans-serif');

  // SVG has no `center`; the equivalent anchor is `middle`. Any other alignment is `start`.
  parent = root();
  appendText(parent, { ...textPrimitive, textAlign: 'center' }, freshState());
  assert.strictEqual(parent.childNodes[0].getAttribute('text-anchor'), 'middle');
  parent = root();
  appendText(parent, { ...textPrimitive, textAlign: 'right' }, freshState());
  assert.strictEqual(parent.childNodes[0].getAttribute('text-anchor'), 'start', 'right is not handled');

  // Bold with an embedded bold face: the face is used and `font-weight` is deliberately NOT set, or the
  // viewer would synthesise bold on top of an already-bold face.
  state = freshState();
  state.embeddedFonts['arial-bold'] = { src: 'x', format: 'woff' };
  parent = root();
  appendText(parent, { ...textPrimitive, isBold: true }, state);
  text = parent.childNodes[0];
  assert.strictEqual(text.getAttribute('font-family'), 'arial-bold, sans-serif');
  assert.strictEqual(text.getAttribute('font-weight'), null);
  // The recorded key is `arial-bold`, which is exactly the key `finish` looks up in `embeddedFonts` when
  // emitting @font-face rules. Self-consistent, and the reason the emitted rule names `arial-bold`.
  assert.deepStrictEqual(state.boldFonts, { 'arial-bold': true });

  // Bold wanted, only a regular face embedded: the regular face is used and bold is synthesised.
  state = freshState();
  state.embeddedFonts.arial = { src: 'x', format: 'woff' };
  parent = root();
  appendText(parent, { ...textPrimitive, isBold: true }, state);
  assert.strictEqual(parent.childNodes[0].getAttribute('font-family'), 'arial, sans-serif');
  assert.strictEqual(parent.childNodes[0].getAttribute('font-weight'), 'bold');
  assert.deepStrictEqual(state.boldFonts, { arial: true });

  // NON-bold text with only a `-bold` face embedded does NOT get that face: unlike the PDF exporter, the SVG
  // one leaves it alone and falls through to the web-safe branch. `isBold` is the only thing gating the
  // suffix here, and every other fixture with a bold face also asks for bold.
  state = freshState();
  state.embeddedFonts['arial-bold'] = { src: 'x', format: 'woff' };
  parent = root();
  appendText(parent, textPrimitive, state);
  assert.strictEqual(parent.childNodes[0].getAttribute('font-family'), 'arial, sans-serif');
  assert.deepStrictEqual(state.boldFonts, {}, 'no embedded face was used, so nothing is recorded');
  assert.strictEqual(parent.childNodes[0].getAttribute('font-weight'), null);

  // `boldFonts` doubles as "families actually used", so it is written even for non-bold text — the name
  // is misleading but the behaviour is what `finish` needs.
  state = freshState();
  state.embeddedFonts.arial = { src: 'x', format: 'woff' };
  appendText(root(), textPrimitive, state);
  assert.deepStrictEqual(state.boldFonts, { arial: true });

  // Nothing embedded and not web-safe: recorded as a fallback for the warning report, and still emitted
  // as text so the run is not lost.
  state = freshState();
  parent = root();
  appendText(parent, { ...textPrimitive, fontFamily: 'Comic Sans MS' }, state);
  assert.deepStrictEqual(state.fallbackFonts, { "'comic sans ms'": true });
  assert.strictEqual(parent.childNodes[0].tagName, 'text');
  assert.strictEqual(parent.childNodes[0].getAttribute('font-family'), "'comic sans ms', sans-serif");

  // A font icon in the same position is rasterised instead: an icon font substituted by a text font
  // produces meaningless characters, not merely different-looking ones.
  state = freshState();
  parent = root();
  appendText(parent, { ...textPrimitive, fontFamily: 'FontAwesome', isFontIcon: true, text: '\uf001' }, state);
  // The image is the ONLY child: the rasterised branch returns, so no `<text>` is emitted alongside it.
  // Indexing childNodes[0] alone cannot see a second element appended after it.
  assert.deepStrictEqual(tagsOf(parent), ['image']);
  assert.deepStrictEqual(state.fallbackFonts, { fontawesome: true });

  // ...unless rasterisation fails, in which case it falls through to text.
  canvasContextAvailable = false;
  parent = root();
  appendText(parent, { ...textPrimitive, fontFamily: 'FontAwesome', isFontIcon: true }, freshState());
  assert.strictEqual(parent.childNodes[0].tagName, 'text');
  canvasContextAvailable = true;

  // A web-safe family that IS a font icon is never rasterised — the web-safe branch wins first.
  parent = root();
  appendText(parent, { ...textPrimitive, fontFamily: 'arial', isFontIcon: true }, freshState());
  assert.strictEqual(parent.childNodes[0].tagName, 'text');

  // Control characters are stripped because they are invalid in XML and would make the whole document
  // unparseable. Note `&`, `<` and `>` are NOT touched here — escaping is the serialiser's job.
  parent = root();
  // BOTH ENDS of BOTH ranges, plus an interior character of each: U+0000 and U+001F bound the C0 block,
  // U+007F and U+009F bound the C1 block. Without the endpoints the range limits could move by one in
  // either direction unnoticed — 0x1e for 0x1f, or 0x80 for 0x7f — and each would leave a real control
  // character in the document.
  appendText(parent, { ...textPrimitive, text: 'a\u0000b\u0007c\u001fd\u007fe\u0080f\u009fg <&> h' }, freshState());
  assert.strictEqual(parent.childNodes[0].textContent, 'abcdefg <&> h');
  assert.strictEqual(
    serialize(parent.childNodes[0]).endsWith('>abcdefg &lt;&amp;&gt; h</text>'),
    true,
  );
  // Tab and newline do NOT survive: \u0009 and \u000a are inside the \u0000-\u001f range, so legal XML
  // whitespace is stripped along with the genuinely invalid characters. Wider than it needs to be, but
  // harmless for single-line chart labels.
  parent = root();
  appendText(parent, { ...textPrimitive, text: 'a\tb\nc' }, freshState());
  assert.strictEqual(parent.childNodes[0].textContent, 'abc');
}

/* ============================================================ svgExportPlugin: fonts */

{
  const defs = new StubElement('defs', SVG_NAMESPACE);

  appendFontFace(defs, 'arial', { src: 'data:application/font-woff;base64,AAA', format: 'ttf' });
  const style = defs.childNodes[0];
  assert.strictEqual(style.tagName, 'style');
  assert.strictEqual(style.getAttribute('type'), 'text/css');
  // The format hint uses SVG's name where it differs from the extension; `truetype` for `ttf`.
  assert.ok(style.textContent.indexOf('format("truetype")') !== -1);
  assert.ok(style.textContent.indexOf('font-family: arial;') !== -1);
  assert.ok(style.textContent.indexOf('src: url("data:application/font-woff;base64,AAA")') !== -1);
  assert.ok(/@font-face\s*\{/.test(style.textContent));

  // An unmapped extension is used as-is — woff and woff2 are their own format names.
  appendFontFace(defs, 'x', { src: 's', format: 'woff2' });
  assert.ok(defs.childNodes[1].textContent.indexOf('format("woff2")') !== -1);

  // One <style> element per font, not one combined block: a malformed rule cannot corrupt the others.
  assert.strictEqual(defs.childNodes.length, 2);
  assert.notStrictEqual(defs.childNodes[0], defs.childNodes[1]);
  // Family and src are interpolated into CSS with no escaping whatsoever. Pinned rather than fixed: the
  // families reaching here come from the chart's own font table, but a `"` in one would break the rule.
  appendFontFace(defs, 'a"; }', { src: 'x', format: 'woff' });
  assert.ok(defs.childNodes[2].textContent.indexOf('font-family: a"; };') !== -1);

  // embedFonts, data-URI intake: recorded as-is, since re-encoding it would be pointless. Completes
  // synchronously because nothing was fetched.
  let embedded = {};
  let warnings = [];
  let done = 0;
  embedFonts(
    { Arial: [{ src: 'data:application/font-woff;charset=utf-8;base64,QUJD' }] },
    warnings, embedded, () => { done += 1; },
  );
  assert.strictEqual(done, 1, 'no outstanding requests, so onDone fires on the first poll');
  assert.deepStrictEqual(embedded, {
    arial: { src: 'data:application/font-woff;charset=utf-8;base64,QUJD', format: 'woff' },
  });
  assert.deepStrictEqual(warnings, [], 'woff is an embeddable format');
  assert.strictEqual(requests.length, 0, 'a data URI shortcuts the fetch entirely');

  // embedFonts, fetched intake: an ArrayBuffer becomes a base64 data URI here.
  embedded = {};
  warnings = [];
  done = 0;
  embedFonts({ Arial: [{ src: 'arial.woff' }] }, warnings, embedded, () => { done += 1; });
  assert.strictEqual(requests.length, 1);
  assert.strictEqual(done, 0, 'still outstanding');
  requests[0].finish(new Uint8Array([65, 66, 67]).buffer);
  drainTimers();
  assert.strictEqual(done, 1);
  assert.deepStrictEqual(embedded, {
    arial: { src: 'data:application/font-woff;charset=utf-8;base64,QUJD', format: 'woff' },
  });
  requests.length = 0;

  // A bold-only font ALSO becomes the regular face, so text in that family renders emboldened rather
  // than falling back to a system font. The two keys share one object, not a copy.
  embedded = {};
  embedFonts({ Arial: [{ src: 'arial-bold.ttf', weight: 'bold' }] }, [], embedded, () => {});
  requests[0].finish(new Uint8Array([65]).buffer);
  drainTimers();
  assert.deepStrictEqual(Object.keys(embedded).sort(), ['arial', 'arial-bold']);
  assert.strictEqual(embedded.arial, embedded['arial-bold']);
  assert.strictEqual(embedded.arial.format, 'ttf');
  requests.length = 0;

  // An existing regular face is never overwritten by the bold stand-in.
  embedded = { arial: { src: 'REGULAR', format: 'woff' } };
  embedFonts({ Arial: [{ src: 'arial-bold.woff', weight: 'bold' }] }, [], embedded, () => {});
  requests[0].finish(new Uint8Array([65]).buffer);
  drainTimers();
  assert.strictEqual(embedded.arial.src, 'REGULAR');
  requests.length = 0;

  // A non-embeddable format still embeds, but warns — the export is never failed over a font.
  warnings = [];
  embedded = {};
  embedFonts({ Arial: [{ src: 'arial.otf' }] }, warnings, embedded, () => {});
  requests[0].finish(new Uint8Array([65]).buffer);
  drainTimers();
  assert.strictEqual(warnings.length, 1);
  assert.strictEqual(warnings[0].msg, FONT_WARNINGS.FORMAT);
  assert.strictEqual(embedded.arial.format, 'otf');
  requests.length = 0;
}

/* ============================================================ svgExportPlugin: the plugin */

const PRIMITIVE_TYPES = {
  arc: 'arc', bezier: 'bezier', circle: 'circle', rect: 'rect', line: 'line',
  triangle: 'triangle', text: 'text', image: 'image', path: 'path', smootharea: 'smootharea',
};

{
  const imageLookup = { getSVG: () => null, getDataUri: () => 'data:image/png;base64,IMG' };
  const plugin = createSvgExportPlugin(imageLookup, PRIMITIVE_TYPES);

  // The registration shape is what `imageExporter` dispatches on. SVG has no `initialize` — only PDF
  // needs one, because only a PDF has a page whose free space must be measured first.
  assert.strictEqual(plugin.pluginType, 'export-image');
  assert.strictEqual(plugin.name, 'svg');
  assert.strictEqual(typeof plugin.load, 'function');
  assert.strictEqual(plugin.initialize, undefined);

  const warnings = [];
  let renderer;
  plugin.load({ width: 400, height: 300, backgroundAlpha: 0.25 }, warnings, ready => { renderer = ready; });
  assert.ok(renderer, 'with no fonts, onReady is synchronous');
  assert.deepStrictEqual(
    Object.keys(renderer).sort(),
    ['commitBackground', 'drawPrimitive', 'drawToBackground', 'drawToForeground', 'finish'],
  );

  const svgRoot = allElements.filter(element => element.tagName === 'svg').pop();
  // Both an explicit size and a viewBox: the size renders it at the requested dimensions, the viewBox
  // lets a consumer override them and still scale.
  assert.deepStrictEqual(svgRoot.attributes, { width: '400', height: '300', viewBox: '0 0 400 300' });
  // <defs> is first, and the shared cut-out clip path is registered in it at load time. That
  // registration is a reconstruction: without it every cut-out image would clip to nothing.
  const svgDefs = svgRoot.childNodes[0];
  assert.strictEqual(svgDefs.tagName, 'defs');
  assert.deepStrictEqual(tagsOf(svgDefs), ['clipPath']);
  assert.strictEqual(svgDefs.childNodes[0].getAttribute('id'), CUT_OUT_CLIP_PATH_ID);

  // Foreground primitives land on the root.
  renderer.drawPrimitive({
    type: 'circle', x: 0, y: 0, r: 1, fill: { colour: RED, opacity: 1 }, stroke: undefined,
  });
  assert.strictEqual(svgRoot.childNodes[1].tagName, 'circle');

  // `smootharea` is a deliberate no-op: a canvas-only fill effect with no SVG equivalent, and omitting it
  // beats approximating it.
  renderer.drawPrimitive({ type: 'smootharea' });
  assert.strictEqual(svgRoot.childNodes.length, 2);

  // An unknown primitive type throws on the call rather than being skipped — the emitter table is
  // treated as total. Pinned as the seam it is.
  assert.throws(() => renderer.drawPrimitive({ type: 'nosuchtype' }), TypeError);

  // Background primitives go to a detached <g> until committed, so nothing is on the root yet.
  renderer.drawToBackground();
  renderer.drawPrimitive({
    type: 'rect', x1: 0, y1: 0, x2: 4, y2: 4, fill: { colour: BLUE, opacity: 1 }, stroke: undefined,
  });
  assert.strictEqual(svgRoot.childNodes.length, 2);

  // Committing attaches the group at the requested opacity — the SVG renderer does the compositing,
  // unlike the canvas exporter which has to flatten it.
  renderer.commitBackground();
  const backdrop = svgRoot.childNodes[2];
  assert.strictEqual(backdrop.tagName, 'g');
  assert.strictEqual(backdrop.getAttribute('opacity'), '0.25');
  assert.deepStrictEqual(tagsOf(backdrop), ['g'], 'the rect is inside its own wrapper group');

  // A fresh backdrop is started for the next round. Note `target` still points at the COMMITTED group,
  // so a primitive drawn after the commit lands in it — visible, because that group is already attached.
  // The raster plugin has the same gap with the opposite outcome, where the primitive is lost; pinned in
  // both places.
  renderer.drawPrimitive({ type: 'circle', x: 1, y: 1, r: 1, fill: undefined, stroke: undefined });
  assert.strictEqual(svgRoot.childNodes.length, 3, 'nothing new on the root');
  assert.deepStrictEqual(tagsOf(backdrop), ['g', 'circle'], 'it went into the committed group');
  renderer.drawToForeground();
  renderer.drawPrimitive({ type: 'circle', x: 2, y: 2, r: 2, fill: undefined, stroke: undefined });
  assert.strictEqual(svgRoot.childNodes.length, 4);

  // Gradient ids are handed out in order and each registers one <linearGradient> in defs.
  renderer.drawPrimitive({
    type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, strokeWidth: 1,
    strokeStyle: gradient([{ offset: 0, colour: RED, opacity: 1 }]),
  });
  renderer.drawPrimitive({
    type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, strokeWidth: 1,
    strokeStyle: gradient([{ offset: 0, colour: BLUE, opacity: 1 }]),
  });
  const gradientIds = svgDefs.childNodes
    .filter(child => child.tagName === 'linearGradient')
    .map(child => child.getAttribute('id'));
  assert.deepStrictEqual(gradientIds, ['gradient0', 'gradient1']);
  assert.strictEqual(svgRoot.childNodes[4].getAttribute('stroke'), 'url(#gradient0)');
  assert.strictEqual(svgRoot.childNodes[5].getAttribute('stroke'), 'url(#gradient1)');

  // Text with markup characters: raw in the element, escaped in the serialised output.
  renderer.drawPrimitive({
    type: 'text', text: 'a<b&c', x: 1, y: 1, size: 10,
    colour: { colour: RED, opacity: 1 }, fontFamily: 'arial', isBold: false, textAlign: 'left',
  });

  let result;
  renderer.finish(value => { result = value; });
  assert.strictEqual(result.warnings, warnings, 'the caller\'s array is handed straight back');
  assert.strictEqual(result.url, `blob:${blobs.length - 1}`);
  const blob = blobs[blobs.length - 1];
  assert.strictEqual(blob.type, 'image/svg+xml');
  const markup = blob.parts[0];
  assert.ok(markup.startsWith('<svg width="400" height="300" viewBox="0 0 400 300">'));
  assert.ok(markup.indexOf('>a&lt;b&amp;c</text>') !== -1, 'escaped exactly once, by the serialiser');
  assert.ok(markup.indexOf('a<b&c') === -1);
  assert.ok(markup.endsWith('</svg>'));
  // No @font-face rules: nothing was embedded, so nothing was recorded as used.
  assert.strictEqual(markup.indexOf('@font-face'), -1);

  // `arial` is web-safe, so nothing was recorded as a fallback and finish added no warnings.
  assert.deepStrictEqual(warnings, []);

  const fallbackWarnings = [];
  let second;
  plugin.load({ width: 10, height: 10, backgroundAlpha: 1 }, fallbackWarnings, ready => { second = ready; });
  second.drawPrimitive({
    type: 'text', text: 'x', x: 0, y: 0, size: 8,
    colour: { colour: RED, opacity: 1 }, fontFamily: 'Comic Sans MS', isBold: false, textAlign: 'left',
  });
  assert.deepStrictEqual(fallbackWarnings, []);
  second.finish(() => {});
  assert.deepStrictEqual(fallbackWarnings, [{
    type: 'font', fontFamily: "'comic sans ms'", msg: FONT_WARNINGS.NOT_EMBEDDED,
  }]);
}

{
  // Fonts are embedded BEFORE onReady, because the text emitter consults `embeddedFonts` to choose a
  // family. A data-URI font keeps this synchronous.
  const plugin = createSvgExportPlugin({ getSVG: () => null }, PRIMITIVE_TYPES);
  const warnings = [];
  let renderer;
  plugin.load({
    width: 10,
    height: 10,
    backgroundAlpha: 1,
    fonts: { Arial: [{ src: 'data:application/font-woff;charset=utf-8;base64,QUJD' }] },
  }, warnings, ready => { renderer = ready; });
  assert.ok(renderer);

  renderer.drawPrimitive({
    type: 'text', text: 'x', x: 0, y: 0, size: 9,
    colour: { colour: RED, opacity: 1 }, fontFamily: 'Arial', isBold: false, textAlign: 'left',
  });
  let result;
  renderer.finish(value => { result = value; });
  const markup = blobs[blobs.length - 1].parts[0];

  // The @font-face is emitted LAST and only for a family actually drawn with — an embedded but unused
  // font is pure bytes. `usedFonts` and `embeddedFonts` must stay keyed the same way, or this throws on
  // `font.format`; that coupling is the real assertion here.
  assert.ok(markup.indexOf('font-family: arial;') !== -1);
  assert.ok(markup.indexOf('format("woff")') !== -1);
  assert.ok(markup.indexOf('<style type="text/css">') !== -1);
  assert.ok(markup.indexOf('font-family="arial, sans-serif"') !== -1);
  assert.deepStrictEqual(warnings, [], 'an embedded family is not a fallback');
  assert.ok(result.url.startsWith('blob:'));

  // State is reset per load: a second export with no fonts emits no rules even though the same plugin
  // instance embedded one a moment ago.
  let again;
  plugin.load({ width: 10, height: 10, backgroundAlpha: 1 }, [], ready => { again = ready; });
  again.finish(() => {});
  assert.strictEqual(blobs[blobs.length - 1].parts[0].indexOf('@font-face'), -1);
}

/* ============================================================ createTestExportPlugin */

{
  const plugin = createTestExportPlugin();
  assert.strictEqual(plugin.pluginType, 'export-image');
  assert.strictEqual(plugin.name, 'test');
  assert.strictEqual(plugin.initialize, undefined);

  const warnings = [{ type: 'size', msg: 'pre-existing' }];
  let renderer;
  plugin.load({
    backgroundAlpha: 0.5,
    fonts: { Arial: [{ src: 'a.woff' }, { src: 'a-bold.woff', weight: 'bold' }] },
  }, warnings, ready => { renderer = ready; });

  renderer.drawPrimitive({ type: 'circle', id: 'fg1' });
  renderer.drawToBackground();
  renderer.drawPrimitive({ type: 'rect', id: 'bg1' });
  renderer.commitBackground();
  renderer.drawToForeground();
  renderer.drawPrimitive({ type: 'circle', id: 'fg2' });

  let result;
  renderer.finish(value => { result = value; });
  const blob = blobs[blobs.length - 1];
  assert.strictEqual(blob.type, 'application/json');
  const stream = JSON.parse(blob.parts[0]);

  // Font definitions are flattened into the stream, keyed by the RAW family name — this plugin records
  // what was asked for, not what was normalised.
  assert.deepStrictEqual(stream.slice(0, 2), [
    { type: 'font', fontFamily: 'Arial', src: 'a.woff' },
    { type: 'font', fontFamily: 'Arial', src: 'a-bold.woff', weight: 'bold' },
  ]);
  // The background is represented by MARKERS with its primitives inline, not by nesting, so the stream
  // stays flat and two exports can be compared element by element.
  assert.deepStrictEqual(stream.slice(2), [
    { type: 'circle', id: 'fg1' },
    { type: 'background-start', backgroundAlpha: 0.5 },
    { type: 'rect', id: 'bg1' },
    { type: 'background-end' },
    { type: 'circle', id: 'fg2' },
  ]);
  assert.strictEqual(result.warnings, warnings);
  assert.ok(result.url.startsWith('blob:'));

  // No fonts: no font records, and the request is otherwise unchanged.
  let bare;
  plugin.load({ backgroundAlpha: 1 }, [], ready => { bare = ready; });
  bare.drawPrimitive({ type: 'line' });
  bare.finish(() => {});
  assert.deepStrictEqual(JSON.parse(blobs[blobs.length - 1].parts[0]), [{ type: 'line' }]);
}

/* ============================================================ pdfShapes: transparency groups */

{
  const doc = createPdfDoc();
  const originalPage = doc.page;
  originalPage.fonts.F1 = 'font-one';

  const group = beginTransparencyGroup(doc, 200, 100);

  assert.strictEqual(group.name, 'G1');
  assert.strictEqual(doc._groupCount, 1);
  // The XObject is a Form with a transparency group and a box the size of the chart — PDF has no
  // "draw to a second canvas", so this is the only way to composite a background at an opacity.
  assert.deepStrictEqual(group.xobj.data, {
    Subtype: 'Form', BBox: [0, 0, 200, 100], Group: { S: 'Transparency', I: true },
  });
  // Identity matrix while the group is open, so its contents are in its own coordinate space.
  assert.deepStrictEqual(doc._ctm, [1, 0, 0, 1, 0, 0]);
  assert.strictEqual(group.savedPage, originalPage);
  assert.deepStrictEqual(group.savedMatrix, [2, 0, 0, 3, 7, 11], 'the caller\'s matrix is stashed');

  // The stand-in page SHARES the real page's resource collections rather than copying them, so anything
  // registered while drawing lands on the group's resource dictionary.
  assert.notStrictEqual(doc.page, originalPage);
  assert.strictEqual(doc.page.fonts, originalPage.fonts);
  assert.strictEqual(doc.page.xobjects, originalPage.xobjects);
  assert.strictEqual(doc.page.ext_gstates, originalPage.ext_gstates);
  assert.strictEqual(doc.page.patterns, originalPage.patterns);
  // Page dimensions are copied across, and 500x700 is deliberately not square so a transposed copy
  // is visible.
  assert.strictEqual(doc.page.width, 500);
  assert.strictEqual(doc.page.height, 700);

  // Output is redirected into the XObject.
  doc.page.write('BT /F1 12 Tf ET');
  assert.deepStrictEqual(group.xobj.chunks, ['BT /F1 12 Tf ET']);
  assert.deepStrictEqual(doc.find('page.write'), [], 'the real page was not written to');

  endTransparencyGroup(doc, group, true, 0.4);

  // Only NON-EMPTY collections are copied across: a PDF reader rejects `Font: {}` outright rather than
  // ignoring it, so writing an empty entry produces an invalid document.
  assert.deepStrictEqual(group.resources.data, { Font: { F1: 'font-one' } });
  assert.strictEqual('XObject' in group.resources.data, false);
  assert.strictEqual('Pattern' in group.resources.data, false);
  assert.strictEqual(group.resources.ended, true);
  assert.strictEqual(group.xobj.ended, true);

  // Restored, then painted at the requested opacity through the resource name.
  assert.strictEqual(doc.page, originalPage);
  assert.deepStrictEqual(doc._ctm, [2, 0, 0, 3, 7, 11], 'restored to the stashed matrix, not identity');
  assert.strictEqual(doc.page.xobjects.G1, group.xobj);
  assert.deepStrictEqual(doc.find('fillOpacity'), [['fillOpacity', 0.4]]);
  assert.deepStrictEqual(doc.find('addContent'), [['addContent', '/G1 Do']]);

  // Discarding a group restores state and paints nothing — used when a background was started and then
  // superseded, where painting it would double-draw.
  const discardDoc = createPdfDoc();
  const discarded = beginTransparencyGroup(discardDoc, 10, 10);
  endTransparencyGroup(discardDoc, discarded, false);
  assert.deepStrictEqual(discardDoc.find('addContent'), []);
  assert.deepStrictEqual(discardDoc.find('fillOpacity'), []);
  assert.deepStrictEqual(discardDoc.page.xobjects, {});
  // All four collections were empty, so NONE of them is written. This is the other side of the
  // non-empty guard: dropping any one guard would put `Font: {}` or `Pattern: {}` into a dictionary a
  // reader then rejects, and the group above only proves it for the three that happened to be empty.
  assert.deepStrictEqual(discarded.resources.data, {});

  // Group names are unique per document, and the counter survives across groups.
  const secondGroup = beginTransparencyGroup(discardDoc, 10, 10);
  assert.strictEqual(secondGroup.name, 'G2');
  // Default opacity is 1 when the caller omits it.
  endTransparencyGroup(discardDoc, secondGroup, true);
  assert.deepStrictEqual(discardDoc.find('fillOpacity'), [['fillOpacity', 1]]);
}

/* ============================================================ pdfShapes: gradients and state */

{
  // Three stop groups: the caller's stops, plus explicit clamps at 0 and 1, because PDFKit needs those to
  // define the clamped extension. A gradient spanning 0.3-0.7 is flat colour outside that band.
  const doc = createPdfDoc();
  // The two opacities differ from each other AND from 1, so each clamp's opacity has to be carried
  // from its own stop — a clamp hard-wired to fully opaque would be invisible at opacity 1.
  const ordered = pdfLinearGradient(doc, gradient(
    [{ offset: 0.3, colour: RED, opacity: 0.25 }, { offset: 0.7, colour: BLUE, opacity: 0.5 }],
    { x: 1, y: 2 }, { x: 3, y: 4 },
  ));
  assert.deepStrictEqual(doc.find('linearGradient'), [['linearGradient', 1, 2, 3, 4]]);
  assert.deepStrictEqual(ordered.stops, [
    [0, '#ff0000', 0.25],
    [0.3, '#ff0000', 0.25],
    [0.7, '#0000ff', 0.5],
    [1, '#0000ff', 0.5],
  ]);

  // ⚠️ PINNED DEFECT (documented in src as the original's own): the offset-0 clamp is read from
  // `stops[0]` BEFORE the sort and the offset-1 clamp AFTER it, so out-of-order stops get the wrong low
  // clamp. Here the band below 0.3 clamps to BLUE when it should clamp to red. Invisible whenever stops
  // already ascend, which is why it survived.
  const outOfOrder = pdfLinearGradient(createPdfDoc(), gradient([
    { offset: 0.7, colour: BLUE, opacity: 1 },
    { offset: 0.3, colour: RED, opacity: 1 },
  ]));
  assert.deepStrictEqual(outOfOrder.stops[0], [0, '#0000ff', 1], 'wrong: should be red');
  assert.deepStrictEqual(outOfOrder.stops[1], [0.3, '#ff0000', 1]);
  assert.deepStrictEqual(outOfOrder.stops[3], [1, '#0000ff', 1], 'the high clamp is correct');

  // The caller's array is sorted in place here too.
  const stops = [{ offset: 0.9, colour: RED, opacity: 1 }, { offset: 0.1, colour: BLUE, opacity: 1 }];
  pdfLinearGradient(createPdfDoc(), gradient(stops));
  assert.deepStrictEqual(stops.map(stop => stop.offset), [0.1, 0.9]);

  // A single stop still produces three: the clamps are unconditional.
  const single = pdfLinearGradient(createPdfDoc(), gradient([{ offset: 0.5, colour: RED, opacity: 1 }]));
  assert.strictEqual(single.stops.length, 3);
}

{
  // applyStroke: lineCap('butt') is set EVERY time rather than relying on the default, because a previous
  // primitive may have left it 'round' — PDFKit state persists across draws.
  let doc = createPdfDoc();
  applyStroke(doc, solidStroke(RED, 0.75), 3);
  assert.deepStrictEqual(doc.calls, [
    ['strokeColor', '#ff0000', 0.75],
    ['lineWidth', 3],
    ['lineCap', 'butt'],
    // undash for the same reason: without it a dashed primitive leaves every later solid line dashed.
    ['undash'],
  ]);

  doc = createPdfDoc();
  applyStroke(doc, solidStroke(), 1, { dash: 4, gap: 2, dashOffset: 3 }, 5);
  assert.deepStrictEqual(doc.find('dash'), [['dash', 4, { space: 2, phase: 8 }]]);
  assert.deepStrictEqual(doc.find('undash'), [], 'dashing and undash are mutually exclusive');
  // Only butt: the dash is not short enough for round caps.
  assert.deepStrictEqual(doc.find('lineCap'), [['lineCap', 'butt']]);

  doc = createPdfDoc();
  applyStroke(doc, solidStroke(), 1, { dash: 0.5, gap: 2 });
  assert.deepStrictEqual(doc.find('lineCap'), [['lineCap', 'butt'], ['lineCap', 'round']]);
  assert.deepStrictEqual(doc.find('dash'), [['dash', 0.5, { space: 2, phase: 0 }]]);

  // The threshold is EXCLUSIVE and its value is 1: a dash of exactly 1 keeps butt caps. Without this
  // case, dashes of 4 and 0.5 sit either side of any threshold between them, so both the comparison's
  // strictness and the constant itself are unpinned.
  doc = createPdfDoc();
  applyStroke(doc, solidStroke(), 1, { dash: 1, gap: 2 });
  assert.deepStrictEqual(doc.find('lineCap'), [['lineCap', 'butt']], 'exactly 1 is not short enough');

  // A gradient stroke goes through the gradient builder rather than a colour string.
  doc = createPdfDoc();
  applyStroke(doc, gradient([{ offset: 0, colour: RED, opacity: 1 }]), 2);
  assert.strictEqual(doc.find('strokeColor')[0][1], doc.gradients[0]);

  // applyFill / applyOutline report whether there is anything to paint, because PDFKit has no no-op fill
  // and `paint` has to decide before the path is painted.
  doc = createPdfDoc();
  assert.strictEqual(applyFill(doc, { colour: BLUE, opacity: 0.5 }), true);
  assert.deepStrictEqual(doc.find('fillColor'), [['fillColor', '#0000ff', 0.5]]);
  doc = createPdfDoc();
  assert.strictEqual(applyFill(doc, undefined), false);
  assert.deepStrictEqual(doc.calls, [], 'no state touched when there is no fill');

  doc = createPdfDoc();
  assert.strictEqual(applyOutline(doc, { colour: RED, opacity: 1, width: 2 }), true);
  assert.deepStrictEqual(doc.calls, [
    ['strokeColor', '#ff0000', 1], ['lineWidth', 2], ['lineCap', 'butt'], ['undash'],
  ]);
  doc = createPdfDoc();
  assert.strictEqual(applyOutline(doc, { colour: RED, opacity: 1, width: 2 }, { dash: 3, gap: 1 }), true);
  assert.deepStrictEqual(doc.find('dash'), [['dash', 3, { space: 1 }]], 'no phase in the outline form');
  // A zero-width stroke reports false and touches nothing, so no hairline is drawn.
  doc = createPdfDoc();
  assert.strictEqual(applyOutline(doc, { colour: RED, opacity: 1, width: 0 }), false);
  assert.strictEqual(applyOutline(doc, undefined), false);
  assert.deepStrictEqual(doc.calls, []);

  // paint: all four combinations are distinct PDF operations, and no-fill-no-stroke must leave the path
  // UNPAINTED — an unpainted path still clears, so calling nothing is correct.
  const painted = (hasFill, hasStroke) => {
    const target = createPdfDoc();
    paint(target, hasFill, hasStroke);
    return target.names();
  };
  assert.deepStrictEqual(painted(true, true), ['fillAndStroke']);
  assert.deepStrictEqual(painted(true, false), ['fill']);
  assert.deepStrictEqual(painted(false, true), ['stroke']);
  assert.deepStrictEqual(painted(false, false), []);
}

/* ============================================================ pdfShapes: drawers */

{
  // One stroked path per arc segment, each with its own stroke state applied first.
  // Centre off-origin with x !== y !== r, and DASHED with per-segment offsets that differ from each
  // other and from zero. At (0, 0) a transposed centre is invisible, and with no dashing the segment
  // offset reaches nothing observable at all.
  let doc = createPdfDoc();
  drawArc(doc, {
    x: 4, y: 9, r: 10, strokeWidth: 2, dashing: { dash: 5, gap: 3 },
    segments: [
      { startAngle: 0, endAngle: 1, strokeStyle: solidStroke(RED), offset: 2 },
      { startAngle: 1, endAngle: 2, strokeStyle: solidStroke(BLUE), offset: 6 },
    ],
  });
  assert.deepStrictEqual(doc.names(), [
    'strokeColor', 'lineWidth', 'lineCap', 'dash', 'path', 'stroke',
    'strokeColor', 'lineWidth', 'lineCap', 'dash', 'path', 'stroke',
  ]);
  // The same path builder as the SVG exporter — that shared string is why `svgPaths` is not SVG-only.
  assert.deepStrictEqual(doc.find('path').map(call => call[1]), [
    arcPath(4, 9, 10, 0, 1), arcPath(4, 9, 10, 1, 2),
  ]);
  assert.strictEqual(doc.find('strokeColor')[1][1], '#0000ff');
  // Each segment's own offset becomes the dash phase, so a dash pattern continues across the join.
  assert.deepStrictEqual(doc.find('dash'), [
    ['dash', 5, { space: 3, phase: 2 }],
    ['dash', 5, { space: 3, phase: 6 }],
  ]);

  // Bezier: the same `segments[0].strokeStyle` fallback as the SVG emitter. Two independently written
  // emitters sharing the damaged expression is what corroborates the reconstruction.
  doc = createPdfDoc();
  drawBezier(doc, {
    strokeWidth: 1,
    // Every x differs from every y, so a transposed coordinate pair changes the path string. The
    // previous fixture used xs === ys, which made the whole command interchangeable.
    segments: [
      { xs: [0, 1, 2, 3], ys: [10, 11, 12, 13], strokeStyle: solidStroke(RED), offset: 0 },
      { xs: [3, 4, 5, 6], ys: [13, 14, 15, 16], offset: 0 },
      // Its own style, DIFFERENT from the first segment's, so the fallback cannot masquerade as an
      // override.
      { xs: [6, 7, 8, 9], ys: [16, 17, 18, 19], strokeStyle: solidStroke(BLUE), offset: 0 },
    ],
  });
  assert.deepStrictEqual(doc.find('path').map(call => call[1]), [
    'M 0 10 C 1 11 2 12 3 13', 'M 3 13 C 4 14 5 15 6 16', 'M 6 16 C 7 17 8 18 9 19',
  ]);
  assert.deepStrictEqual(
    doc.find('strokeColor').map(call => call[1]),
    ['#ff0000', '#ff0000', '#0000ff'],
  );
  // Each segment is STROKED, not filled — a filled bezier would paint a lens-shaped blob.
  assert.deepStrictEqual(doc.names(), [
    'strokeColor', 'lineWidth', 'lineCap', 'undash', 'path', 'stroke',
    'strokeColor', 'lineWidth', 'lineCap', 'undash', 'path', 'stroke',
    'strokeColor', 'lineWidth', 'lineCap', 'undash', 'path', 'stroke',
  ]);

  // drawCircle: both applyFill and applyOutline must run before paint, since each sets state as well as
  // reporting. Evaluating them as arguments is what guarantees that, so the call order is the assertion.
  doc = createPdfDoc();
  drawCircle(doc, {
    x: 1, y: 2, r: 3,
    fill: { colour: RED, opacity: 1 }, stroke: { colour: BLUE, opacity: 1, width: 1 },
    // Dashed, so the third argument to `applyOutline` reaches something observable. Without it,
    // dropping `dashing` from that call produces the identical call sequence.
    dashing: { dash: 7, gap: 4 },
  });
  assert.deepStrictEqual(doc.names(), [
    'circle', 'fillColor', 'strokeColor', 'lineWidth', 'lineCap', 'dash', 'fillAndStroke',
  ]);
  assert.deepStrictEqual(doc.find('circle'), [['circle', 1, 2, 3]]);
  assert.deepStrictEqual(doc.find('dash'), [['dash', 7, { space: 4 }]]);

  doc = createPdfDoc();
  drawCircle(doc, { x: 0, y: 0, r: 1, fill: undefined, stroke: undefined });
  assert.deepStrictEqual(doc.names(), ['circle'], 'nothing to paint, so the path is left unpainted');

  // Square corners use rect(x, y, width, height) — note width/height, not a second corner.
  doc = createPdfDoc();
  drawRectangle(doc, {
    x1: 5, y1: 6, x2: 15, y2: 26, cornerRadii: [0, 0, 0, 0],
    fill: { colour: RED, opacity: 1 }, stroke: undefined,
  });
  assert.deepStrictEqual(doc.find('rect'), [['rect', 5, 6, 10, 20]]);
  assert.deepStrictEqual(doc.names(), ['rect', 'fillColor', 'fill']);

  // A degenerate rectangle is skipped ENTIRELY: PDFKit emits a malformed path for a zero dimension, so
  // the early return is correctness rather than an optimisation.
  doc = createPdfDoc();
  drawRectangle(doc, { x1: 0, y1: 0, x2: 0, y2: 10, fill: { colour: RED, opacity: 1 } });
  drawRectangle(doc, { x1: 0, y1: 0, x2: 10, y2: 0, fill: { colour: RED, opacity: 1 } });
  assert.deepStrictEqual(doc.calls, []);

  // Rotation transforms the DOCUMENT and is applied before the path is built; it is deliberately left in
  // place, which is why the plugin wraps every primitive in save/restore.
  doc = createPdfDoc();
  drawRectangle(doc, {
    x1: 0, y1: 0, x2: 10, y2: 10, cornerRadii: [2, 0, 0, 0],
    // Origin x !== y, so a transposed translate is visible. A rotation about (5, 5) is not.
    rotation: { angle: Math.PI / 2, origin: { x: 5, y: 12 } },
    fill: undefined, stroke: { colour: RED, opacity: 1, width: 1 },
  });
  assert.deepStrictEqual(doc.names().slice(0, 3), ['translate', 'rotate', 'path']);
  assert.deepStrictEqual(doc.find('translate'), [['translate', 5, 12]]);
  assert.deepStrictEqual(doc.find('rotate'), [['rotate', 90]]);
  assert.strictEqual(doc.find('path')[0][1], roundedRectanglePath(0, 10, 0, 10, [2, 0, 0, 0]));
  assert.strictEqual(doc.names().pop(), 'stroke');

  // A gradient fill bypasses applyFill and reports true unconditionally.
  doc = createPdfDoc();
  drawRectangle(doc, {
    x1: 0, y1: 0, x2: 10, y2: 10,
    fill: gradient([{ offset: 0, colour: RED, opacity: 1 }]), stroke: undefined,
  });
  assert.strictEqual(doc.find('fillColor')[0][1], doc.gradients[0]);
  assert.strictEqual(doc.names().pop(), 'fill');
}

/* ============================================================ pdfText: lines, triangles, paths */

{
  let doc = createPdfDoc();
  drawLine(doc, {
    start: { x: 1, y: 2 }, end: { x: 3, y: 4 },
    strokeStyle: solidStroke(), strokeWidth: 2, dashing: undefined, offset: 0,
  });
  assert.deepStrictEqual(doc.names(), ['strokeColor', 'lineWidth', 'lineCap', 'undash', 'path', 'stroke']);
  assert.strictEqual(doc.find('path')[0][1], 'M 1 2 L 3 4');

  // The primitive's `offset` is the FIFTH argument to applyStroke, where it is added to the dash pattern's
  // own `dashOffset` to give the phase. The undashed fixture above cannot see it at all — `undash()` takes
  // no arguments — so a dashed line with a non-zero offset is the only thing pinning that the offset is
  // forwarded, and that it is ADDED rather than substituted. 5 + 2, with both operands distinct and
  // non-zero so neither a dropped term nor a swap can produce 7.
  doc = createPdfDoc();
  drawLine(doc, {
    start: { x: 1, y: 2 }, end: { x: 3, y: 4 },
    strokeStyle: solidStroke(), strokeWidth: 2,
    dashing: { dash: 8, gap: 3, dashOffset: 5 }, offset: 2,
  });
  assert.deepStrictEqual(doc.find('dash'), [['dash', 8, { space: 3, phase: 7 }]]);

  // PDFKit's polygon takes coordinate PAIRS as separate arguments, not a flat list — passing the flat
  // form silently draws nothing.
  doc = createPdfDoc();
  drawTriangle(doc, {
    x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8,
    fill: { colour: RED, opacity: 1 }, stroke: undefined,
    rotation: { angle: Math.PI, origin: { x: 2, y: 3 } },
  });
  assert.deepStrictEqual(doc.find('polygon'), [['polygon', [0, 0], [10, 0], [5, 8]]]);
  assert.deepStrictEqual(doc.names(), ['translate', 'rotate', 'polygon', 'fillColor', 'fill']);
  assert.deepStrictEqual(doc.find('rotate'), [['rotate', 180]]);
  // The translate ARGUMENTS, in order: x then y. The origin fixture is deliberately non-square (2,3), so
  // a swap is visible; a square origin would make the two interchangeable and this assertion vacuous.
  assert.deepStrictEqual(doc.find('translate'), [['translate', 2, 3]]);

  // An UNROTATED triangle emits no transform at all. Load-bearing: every other triangle fixture supplies a
  // rotation, so without this the `if (rotation)` guard could be removed and nothing would notice until a
  // primitive without one threw.
  doc = createPdfDoc();
  drawTriangle(doc, {
    x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8,
    fill: { colour: RED, opacity: 1 }, stroke: undefined,
  });
  assert.deepStrictEqual(doc.names(), ['polygon', 'fillColor', 'fill']);

  // drawPath is stroke-only, and `{type:'solid', ...stroke}` is a DEFAULT — a stroke naming its own type
  // still wins, exactly as in the SVG emitter.
  doc = createPdfDoc();
  drawPath(doc, {
    segments: [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 4, y: 4 }], isClosed: true,
    stroke: { colour: RED, opacity: 1, width: 3 }, dashing: undefined,
  });
  assert.strictEqual(doc.find('path')[0][1], 'M 0 0 L 4 4 Z');
  assert.deepStrictEqual(doc.find('lineWidth'), [['lineWidth', 3]], 'width comes off the stroke itself');
  assert.strictEqual(doc.names().pop(), 'stroke');

  doc = createPdfDoc();
  drawPath(doc, {
    segments: [{ type: 'M', x: 0, y: 0 }], isClosed: false,
    stroke: {
      type: 'gradient',
      width: 1,
      direction: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
      // OUT OF ORDER deliberately, see the clamp note below.
      stops: [{ offset: 1, colour: BLUE, opacity: 0.5 }, { offset: 0, colour: RED, opacity: 1 }],
    },
  });
  assert.strictEqual(doc.find('strokeColor')[0][1], doc.gradients[0]);
  // The whole gradient is handed to pdfLinearGradient, direction and stops included — asserting only the
  // identity of the returned gradient object says nothing about what was put into it, so a stroke stripped
  // of its stops or its direction would look identical.
  assert.deepStrictEqual(doc.find('linearGradient'), [['linearGradient', 0, 0, 1, 1]]);
  // The offset-0 CLAMP is read BEFORE the sort and the offset-1 clamp AFTER it, so an out-of-order stop list
  // gets the wrong low clamp — blue at offset 0 as well as at 1. Documented in src as a preserved artifact
  // defect; pinned here from the drawPath call site so a change to it is caught rather than silently
  // "fixed".
  assert.deepStrictEqual(doc.gradients[0].stops, [
    [0, '#0000ff', 0.5],
    [0, '#ff0000', 1],
    [1, '#0000ff', 0.5],
    [1, '#0000ff', 0.5],
  ]);
  // An OPEN path emits no closing `Z`. Both drawPath fixtures above either close the path or never look at
  // the path data, so this is what pins `isClosed` being forwarded rather than hardcoded.
  assert.strictEqual(doc.find('path')[0][1], 'M 0 0');

  // `dashing` is forwarded as applyStroke's fourth argument. Every other drawPath fixture leaves it
  // undefined, which reaches `undash()` and takes no arguments — so a dropped dashing argument is
  // invisible without a dashed path here.
  doc = createPdfDoc();
  drawPath(doc, {
    segments: [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 4, y: 4 }], isClosed: false,
    stroke: { colour: RED, opacity: 1, width: 3 }, dashing: { dash: 6, gap: 2, dashOffset: 1 },
  });
  assert.deepStrictEqual(doc.find('dash'), [['dash', 6, { space: 2, phase: 1 }]]);
  assert.deepStrictEqual(doc.find('undash'), [], 'a dashed path must not also undash');
}

/* ============================================================ pdfText: rasterised glyphs */

{
  const primitive = {
    x: 100, y: 200, colour: { colour: RED, opacity: 1 }, fontFamily: 'My Icons', text: '\uf000', size: 10,
  };

  let doc = createPdfDoc();
  drawGlyphAsImage(doc, primitive, 84, 128, 'alphabetic', 0.75, 20);
  let canvas = canvases[canvases.length - 1];
  assert.strictEqual(canvas.width, 128);
  // The canvas is SQUARE — the letterboxing `fit` below only produces an undistorted glyph because it is.
  assert.strictEqual(canvas.height, 128);
  // The glyph is painted in the primitive's colour STRING, not the colour record and not its opacity;
  // canvas `fillStyle` silently ignores a value it cannot parse, so a wrong assignment here loses the
  // colour without any error. Opacity is carried by the image's own placement, not by the fill.
  assert.strictEqual(canvas.context.fillStyle, RED);
  // `center` alignment is what makes the 0.5 * canvasSize x-coordinate the glyph's centre rather than its
  // left edge; the two have to agree or the glyph is drawn half off the canvas.
  assert.strictEqual(canvas.context.textAlign, 'center');
  // Centred horizontally; `baselineFraction` places it vertically.
  assert.deepStrictEqual(canvas.calls.find(call => call[0] === 'fillText'), ['fillText', '\uf000', 64, 96]);
  // The family is quoted in the shorthand, so a name with spaces does not break it.
  assert.strictEqual(canvas.context.font, "84px 'My Icons', sans-serif");
  assert.strictEqual(canvas.context.textBaseline, 'alphabetic');
  // `fit` with both alignments centred letterboxes the square image into the box instead of distorting it.
  assert.deepStrictEqual(doc.find('image'), [[
    'image', 'data:image/png;base64,CANVAS128x128', 90, 190,
    { fit: [20, 20], align: 'center', valign: 'center' },
  ]]);

  // No 2D context: silently draws nothing. The caller cannot recover, and losing one glyph beats failing
  // the whole export.
  canvasContextAvailable = false;
  doc = createPdfDoc();
  drawGlyphAsImage(doc, primitive, 84, 128, 'middle', 0.5, 20);
  assert.deepStrictEqual(doc.calls, []);
  canvasContextAvailable = true;

  // Font icon: 1.5x nominal size, canvas at least 128px, middle baseline.
  doc = createPdfDoc();
  drawFontIcon(doc, primitive);
  canvas = canvases[canvases.length - 1];
  assert.strictEqual(canvas.width, 128, 'max(2 * 15, 128)');
  assert.strictEqual(canvas.context.font, `${128 / 1.5}px 'My Icons', sans-serif`);
  assert.strictEqual(canvas.context.textBaseline, 'middle');
  assert.deepStrictEqual(canvas.calls.find(call => call[0] === 'fillText'), ['fillText', '\uf000', 64, 64]);
  assert.deepStrictEqual(doc.find('image')[0].slice(2), [100 - 7.5, 200 - 7.5, { fit: [15, 15], align: 'center', valign: 'center' }]);

  // ABOVE the 128px floor the icon canvas is TWICE the drawn size — unlike the emoji path, which is 1x.
  // The small fixture above cannot see the factor at all, because max(30, 128) and max(15, 128) are both
  // 128: the floor swallows it. 200 * 1.5 = 300 drawn, so 600 of canvas, and the font size follows the
  // canvas back down through the same ratio.
  doc = createPdfDoc();
  drawFontIcon(doc, { ...primitive, size: 200 });
  canvas = canvases[canvases.length - 1];
  assert.strictEqual(canvas.width, 600, '2 * 200 * 1.5');
  assert.strictEqual(canvas.context.font, "400px 'My Icons', sans-serif");
  assert.deepStrictEqual(doc.find('image')[0].slice(4), [{ fit: [300, 300], align: 'center', valign: 'center' }]);

  // Emoji: 1.25x, and an ALPHABETIC baseline placed at 0.75 of the canvas, because it is being placed
  // into a run of text and has to sit on the same baseline as its neighbours.
  doc = createPdfDoc();
  drawEmoji(doc, { ...primitive, text: '\u{1F600}', size: 40 });
  canvas = canvases[canvases.length - 1];
  assert.strictEqual(canvas.width, 128, 'max(50, 128) — the floor still applies');
  assert.strictEqual(canvas.context.textBaseline, 'alphabetic');
  assert.deepStrictEqual(canvas.calls.find(call => call[0] === 'fillText'), ['fillText', '\u{1F600}', 64, 96]);
  assert.deepStrictEqual(doc.find('image')[0].slice(4), [{ fit: [50, 50], align: 'center', valign: 'center' }]);
  // The emoji is drawn at 84/128 of the CANVAS, not at the canvas size: the fraction is what leaves room
  // for descenders inside the square. Nothing else in this block reads the emoji font shorthand, so
  // without this the fraction could be dropped or inverted unnoticed.
  assert.strictEqual(canvas.context.font, "84px 'My Icons', sans-serif", '84/128 * 128');

  // A large emoji scales the canvas with it (no 2x, unlike the icon path), and the font size tracks it
  // through the same fraction — a non-round value, so it cannot coincide with the canvas size the way the
  // 128px case nearly does.
  drawEmoji(createPdfDoc(), { ...primitive, text: '\u{1F600}', size: 200 });
  assert.strictEqual(canvases[canvases.length - 1].width, 250);
  assert.strictEqual(canvases[canvases.length - 1].context.font, "164.0625px 'My Icons', sans-serif");
}

/* ============================================================ pdfText: drawText */

{
  const freshState = (overrides = {}) => ({
    embeddedFonts: {},
    registeredFonts: {},
    fallbackFonts: {},
    boldMissing: {},
    regularMissing: {},
    defaultFont: PDF_STANDARD_FONTS.helvetica,
    ...overrides,
  });
  const primitive = {
    text: 'abc', x: 100, y: 50, size: 12, colour: { colour: RED, opacity: 1 },
    fontFamily: 'Helvetica', isBold: false, textAlign: 'left',
  };

  // A standard PDF font, looked up by family. `asciiOnly` and no emoji, so the whole string is one text
  // call — the fast path.
  let doc = createPdfDoc();
  let state = freshState();
  drawText(doc, primitive, state);
  assert.deepStrictEqual(doc.find('font'), [['font', 'Helvetica']]);
  assert.deepStrictEqual(doc.find('fontSize'), [['fontSize', 12]]);
  assert.deepStrictEqual(doc.find('fillColor'), [['fillColor', '#ff0000', 1]]);
  assert.deepStrictEqual(doc.find('text'), [['text', 'abc', 100, 50, { lineBreak: false, baseline: 'middle' }]]);
  assert.deepStrictEqual(state.fallbackFonts, {});
  // The ORDER of the state-setting calls, not just their presence: PDFKit state persists between
  // primitives, and the font has to be selected before its size and colour are set or a measured width
  // would be taken against the previous font. The per-call assertions above cannot see order at all.
  assert.deepStrictEqual(doc.names(), ['font', 'fontSize', 'fillColor', 'text']);

  // Bold picks the bold face of the same standard family rather than synthesising weight.
  doc = createPdfDoc();
  state = freshState();
  drawText(doc, { ...primitive, isBold: true }, state);
  assert.deepStrictEqual(doc.find('font'), [['font', 'Helvetica-Bold']]);
  // And NOTHING is recorded as bold-missing: `boldMissing` means "this family is embedded but its bold
  // face is not", so a standard font — which has a real bold face — must not appear in it. The empty-object
  // comparison is against the whole map rather than one key, so it can tell "never recorded" from
  // "recorded false".
  assert.deepStrictEqual(state.boldMissing, {});
  assert.deepStrictEqual(state.regularMissing, {});

  // A generic family resolves through GENERIC_FAMILY_ALIASES.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, fontFamily: 'monospace' }, freshState());
  assert.deepStrictEqual(doc.find('font'), [['font', 'Courier']]);

  // An unknown family falls back to the caller's default and is recorded for the warning report.
  doc = createPdfDoc();
  state = freshState({ defaultFont: PDF_STANDARD_FONTS['times-roman'] });
  drawText(doc, { ...primitive, fontFamily: 'Comic Sans MS' }, state);
  assert.deepStrictEqual(doc.find('font'), [['font', 'Times-Roman']]);
  assert.deepStrictEqual(state.fallbackFonts, { "'comic sans ms'": true });

  // `asciiOnly` is read off the SETTLED font, and the default may be a caller-supplied face rather than a
  // standard one: `loadPdfFonts` builds `{ regular, bold, asciiOnly: false }` when the caller embedded a
  // font for the default family. Every entry in PDF_STANDARD_FONTS is asciiOnly, so that table alone cannot
  // distinguish a forwarded flag from a hardcoded `true` — this is the only fixture where the default says
  // false. With false, plain ASCII goes down the SPLIT path and is drawn one grapheme at a time.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, fontFamily: 'Comic Sans MS' }, freshState({
    defaultFont: { regular: 'CallerFace', bold: 'CallerFace-Bold', asciiOnly: false },
  }));
  assert.deepStrictEqual(doc.find('font'), [['font', 'CallerFace']]);
  assert.deepStrictEqual(doc.find('text').map(call => call[1]), ['a', 'b', 'c']);

  // Centring measures first, then positions — so the string is placed before anything is drawn.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, textAlign: 'center' }, freshState());
  assert.strictEqual(doc.find('text')[0][2], 100 - (3 * 5) / 2, 'widthOfString is 5 per character here');

  // An embedded font is registered ONCE per document — PDFKit throws on a duplicate registration — and
  // the registry survives across primitives.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { helvetica: 'BUFFER' } });
  drawText(doc, primitive, state);
  drawText(doc, primitive, state);
  assert.deepStrictEqual(doc.find('registerFont'), [['registerFont', 'helvetica', 'BUFFER']]);
  assert.deepStrictEqual(doc.find('font'), [['font', 'helvetica'], ['font', 'helvetica']]);
  assert.deepStrictEqual(state.registeredFonts, { helvetica: true });

  // Bold wanted, only a regular face embedded: recorded in boldMissing, and the regular face is used —
  // the text renders un-bolded rather than in a different family.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { helvetica: 'BUFFER' } });
  drawText(doc, { ...primitive, isBold: true }, state);
  assert.deepStrictEqual(state.boldMissing, { helvetica: true });
  assert.deepStrictEqual(doc.find('font'), [['font', 'helvetica']]);

  // Regular wanted but only bold embedded: recorded in regularMissing, and the BOLD face is used anyway,
  // so the family is right and the weight is wrong — better than a system fallback.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { 'helvetica-bold': 'BOLDBUF' } });
  drawText(doc, primitive, state);
  assert.deepStrictEqual(state.regularMissing, { helvetica: true });
  assert.deepStrictEqual(doc.find('font'), [['font', 'helvetica-bold']]);

  // Bold with an embedded bold face: used directly, nothing recorded.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { helvetica: 'R', 'helvetica-bold': 'B' } });
  drawText(doc, { ...primitive, isBold: true }, state);
  assert.deepStrictEqual(doc.find('font'), [['font', 'helvetica-bold']]);
  assert.deepStrictEqual(state.boldMissing, {});
  assert.deepStrictEqual(state.regularMissing, {});

  // REGULAR text with BOTH faces embedded: the regular face wins and nothing is recorded. The
  // `!embeddedFonts[fontKey]` half of the regular-wanted test is the only thing preventing the bold face
  // being substituted here — the fixture above has both faces but asks for bold, so it cannot see it.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { helvetica: 'R', 'helvetica-bold': 'B' } });
  drawText(doc, primitive, state);
  assert.deepStrictEqual(doc.find('font'), [['font', 'helvetica']]);
  assert.deepStrictEqual(state.regularMissing, {});
  assert.deepStrictEqual(doc.find('registerFont'), [['registerFont', 'helvetica', 'R']]);

  // A font icon whose font is not embedded is rasterised and drawText RETURNS EARLY — no font, no size,
  // no text operators at all.
  doc = createPdfDoc();
  state = freshState();
  drawText(doc, { ...primitive, fontFamily: 'FontAwesome', isFontIcon: true, text: '\uf002' }, state);
  assert.deepStrictEqual(doc.names(), ['image']);
  assert.deepStrictEqual(state.fallbackFonts, { fontawesome: true });

  // A font icon in an EMBEDDED family is drawn as text, on the WHOLE-STRING path — `isFontIcon` reaches
  // that path on its own, even though the embedded font is not asciiOnly and would otherwise be split. TWO
  // glyphs, deliberately: a one-character string is drawn identically by both paths (one call at x either
  // way), so it cannot tell the whole-string branch from the per-grapheme one at all.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { fontawesome: 'BUF' } });
  drawText(doc, { ...primitive, fontFamily: 'FontAwesome', isFontIcon: true, text: '\uf002\uf003' }, state);
  assert.deepStrictEqual(doc.find('text'), [['text', '\uf002\uf003', 100, 50, { lineBreak: false, baseline: 'middle' }]]);
  assert.deepStrictEqual(doc.find('image'), []);

  // Rotation transforms the document before anything is measured or drawn, and is left in place for the
  // caller's save/restore to undo.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, rotation: { angle: Math.PI / 2, origin: { x: 1, y: 2 } } }, freshState());
  assert.deepStrictEqual(doc.names().slice(0, 2), ['translate', 'rotate']);
  assert.deepStrictEqual(doc.find('rotate'), [['rotate', 90]]);

  // THE SPLIT PATH. An ascii-only font plus emoji: ASCII is batched into runs and each emoji is
  // rasterised and placed inline. The pending run must be flushed BEFORE each emoji, or the batched text
  // would be drawn at the emoji's advance.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, text: 'ab\u{1F600}cd' }, freshState());
  const drawnRuns = doc.find('text').map(call => [call[1], call[2]]);
  // 'ab' at x, then the emoji occupying one font size, then 'cd' after it.
  assert.deepStrictEqual(drawnRuns, [['ab', 100], ['cd', 100 + 10 + 12]]);
  assert.strictEqual(doc.find('image').length, 1, 'one emoji, one placed image');
  // The emoji is centred on its slot: half a font size before, half after, so its image sits at
  // advance + size/2 - drawnSize/2.
  assert.strictEqual(doc.find('image')[0][2], 100 + 10 + 6 - (12 * 1.25) / 2);
  // The rasterised glyph is the SINGLE grapheme, not the whole string. Nothing else here looks inside the
  // emoji canvas, so passing `text` where `grapheme` belongs would place a picture of the entire label
  // inline and still produce exactly one image at the right coordinates.
  assert.deepStrictEqual(
    canvases[canvases.length - 1].calls.find(call => call[0] === 'fillText'),
    ['fillText', '\u{1F600}', 64, 96],
  );

  // Centred with an emoji: the emoji contributes one font size to the measured total, since a font that
  // lacks it cannot measure it.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, text: 'ab\u{1F600}', textAlign: 'center' }, freshState());
  assert.strictEqual(doc.find('text')[0][2], 100 - (10 + 12) / 2);
  // A string ENDING in an emoji leaves the pending run empty, so the final flush must not happen at all.
  // The `pendingRun.length > 0` guard is the only thing preventing an empty text operator here, and the
  // assertion is on the whole list of drawn strings so it can tell "no flush" from "flushed nothing".
  assert.deepStrictEqual(doc.find('text').map(call => call[1]), ['ab']);

  // TWO emoji in one string. Every other split-path fixture has exactly one, which cannot see the
  // per-flush bookkeeping being RESET: `pendingWidth` carried over from the first flush would only start
  // corrupting advances at the second. Walked by hand at 5 per ASCII character and 12 per emoji square:
  // 'ab' at 100, the run advances 10, half a size before the emoji (116) and half after (122), 'cd' at 122,
  // then the same again to put 'ef' at 144.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, text: 'ab\u{1F600}cd\u{1F600}ef' }, freshState());
  assert.deepStrictEqual(doc.find('text').map(call => [call[1], call[2]]), [['ab', 100], ['cd', 122], ['ef', 144]]);
  // Both emoji images, centred on their slots: advance + size/2 - drawnSize/2, with drawnSize 12 * 1.25.
  assert.deepStrictEqual(doc.find('image').map(call => call[2]), [116 - 7.5, 138 - 7.5]);

  // A BIDIRECTIONAL string. Every other fixture is left-to-right, which makes the bidi pass an identity and
  // hides it completely. With a non-asciiOnly (embedded) font each grapheme is drawn separately, so the
  // REORDERING is directly visible: the Hebrew pair comes out reversed relative to the source string while
  // the Latin runs around it keep their order, which is what an LTR base direction means.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, text: 'ab\u05d0\u05d1cd' }, freshState({ embeddedFonts: { helvetica: 'BUF' } }));
  assert.deepStrictEqual(
    doc.find('text').map(call => call[1]),
    ['a', 'b', '\u05d1', '\u05d0', 'c', 'd'],
  );
  // Advances are assigned in DRAWN order, not source order, so the reversal is a real repositioning.
  assert.deepStrictEqual(doc.find('text').map(call => call[2]), [100, 105, 110, 115, 120, 125]);

  // A trailing run is flushed at the end too, or it would be lost entirely.
  doc = createPdfDoc();
  drawText(doc, { ...primitive, text: '\u{1F600}z' }, freshState());
  assert.deepStrictEqual(doc.find('text').map(call => call[1]), ['', 'z']);

  // With a non-ascii-only (embedded) font, emoji still split out but non-emoji graphemes are drawn one at
  // a time rather than batched — more PDF operators, but the font can render them.
  doc = createPdfDoc();
  state = freshState({ embeddedFonts: { helvetica: 'BUF' } });
  drawText(doc, { ...primitive, text: 'ab\u{1F600}' }, state);
  assert.deepStrictEqual(doc.find('text').map(call => call[1]), ['a', 'b']);
  assert.deepStrictEqual(doc.find('text').map(call => call[2]), [100, 105]);
  assert.strictEqual(doc.find('image').length, 1);
  // Per-grapheme calls carry the SAME options as the batched ones — `baseline: 'middle'` in particular,
  // since a grapheme drawn on a different baseline than its neighbours would sit off the line. Only the
  // whole-string path had its options pinned before.
  assert.deepStrictEqual(
    doc.find('text').map(call => call[4]),
    [{ lineBreak: false, baseline: 'middle' }, { lineBreak: false, baseline: 'middle' }],
  );
}

/* ============================================================ pdfExportPlugin: fonts */

{
  // A caller-supplied font takes over the DEFAULT family rather than being registered under its own
  // name: a PDF has no fallback chain to consult, so there is one default and this is it.
  let doc = createPdfDoc();
  let state = { embeddedFonts: {}, registeredFonts: {}, defaultFont: undefined };
  let done = 0;
  loadPdfFonts(doc, { 'sans-serif': [{ src: 'body.woff' }] }, [], state, () => { done += 1; });
  const buffer = new Uint8Array([1, 2]).buffer;
  requests[0].finish(buffer);
  drainTimers();
  assert.strictEqual(done, 1);
  // Raw ArrayBuffers, not data URIs — PDFKit's registerFont takes a buffer, so encoding would be waste.
  assert.strictEqual(state.embeddedFonts['sans-serif'], buffer);
  assert.deepStrictEqual(doc.find('registerFont'), [['registerFont', 'sans-serif', buffer]]);
  // asciiOnly false: an embedded font can carry whatever glyphs it likes, so no emoji splitting.
  assert.deepStrictEqual(state.defaultFont, { regular: 'sans-serif', bold: 'sans-serif', asciiOnly: false });
  assert.deepStrictEqual(state.registeredFonts, { 'sans-serif': true });
  requests.length = 0;

  // A supplied bold face becomes the default's bold variant.
  doc = createPdfDoc();
  state = { embeddedFonts: {}, registeredFonts: {}, defaultFont: undefined };
  loadPdfFonts(doc, {
    'sans-serif': [{ src: 'r.woff' }, { src: 'b.woff', weight: 'bold' }],
  }, [], state, () => {});
  requests.forEach(request => request.finish(buffer));
  drainTimers();
  assert.deepStrictEqual(state.defaultFont, {
    regular: 'sans-serif', bold: 'sans-serif-bold', asciiOnly: false,
  });
  assert.deepStrictEqual(doc.find('registerFont').map(call => call[1]), ['sans-serif', 'sans-serif-bold']);
  requests.length = 0;

  // No `sans-serif` font supplied at all: the default reverts to Helvetica, which is asciiOnly — and that
  // is exactly what makes the emoji splitting in pdfText necessary.
  doc = createPdfDoc();
  state = { embeddedFonts: {}, registeredFonts: {}, defaultFont: undefined };
  loadPdfFonts(doc, { Arial: [{ src: 'arial.woff' }] }, [], state, () => {});
  requests[0].finish(buffer);
  drainTimers();
  assert.strictEqual(state.defaultFont, PDF_STANDARD_FONTS.helvetica);
  assert.strictEqual(state.defaultFont.asciiOnly, true);
  assert.deepStrictEqual(doc.find('registerFont'), [], 'a non-default family is stored, not registered');
  assert.strictEqual(state.embeddedFonts.arial, buffer);
  requests.length = 0;
}

/* ============================================================ pdfExportPlugin: preparePdfDocument */

/** A PDFKit stand-in: the real check walks the prototype chain for the name, so the name is what matters. */
let lastConstructed;
function PdfDocumentStub(options) {
  Object.assign(this, createPdfDoc(), { options });
  lastConstructed = this;
}
PdfDocumentStub.prototype.toString = () => '[object PDFDocument]';

/** A document that looks supplied: its prototype names PDFDocument. */
function suppliedDocument(overrides = {}) {
  const prototype = { toString: () => 'function PDFDocument() {}' };
  return Object.assign(Object.create(prototype), createPdfDoc(), overrides);
}

{
  // Own document: constructed from the caller's options, and the heading is measured and subtracted
  // because we own the page.
  let state = {};
  let setup = preparePdfDocument({ doc: { size: 'A4' }, heading: 'Title' }, state, PdfDocumentStub);
  assert.strictEqual(state.usingSuppliedDoc, false);
  assert.strictEqual(state.doc, lastConstructed);
  assert.deepStrictEqual(lastConstructed.options, { size: 'A4' });
  // width = page.width - doc.x - margins.right; height = page.height - (doc.y + heading + line) - bottom.
  assert.deepStrictEqual(setup, { availablePage: { width: 470, height: 608 } });
  // The heading is sized relative to the page, so it scales with the paper.
  assert.deepStrictEqual(lastConstructed.find('fontSize'), [['fontSize', 700 / 30]]);

  // No heading: nothing is subtracted beyond the cursor and margin.
  state = {};
  setup = preparePdfDocument({}, state, PdfDocumentStub);
  assert.deepStrictEqual(setup, { availablePage: { width: 470, height: 660 } });
  assert.deepStrictEqual(lastConstructed.find('fontSize'), []);

  // Supplied document: saved so it can be handed back unchanged, with its font and size stashed. Its
  // heading is the caller's business, so it is NOT measured.
  const supplied = suppliedDocument();
  state = {};
  setup = preparePdfDocument({ doc: supplied, heading: 'Title' }, state, PdfDocumentStub);
  assert.strictEqual(state.usingSuppliedDoc, true);
  assert.strictEqual(state.doc, supplied);
  assert.deepStrictEqual(supplied.find('save'), [['save']]);
  assert.deepStrictEqual(state.savedFont, { font: 'Helvetica', fontSize: 11 });
  assert.deepStrictEqual(supplied.find('fontSize'), [], 'no heading measurement for a supplied doc');
  assert.deepStrictEqual(setup, { availablePage: { width: 470, height: 660 } });

  // A save() that throws is reported as an invalid document rather than surfacing PDFKit's own error.
  assert.throws(
    () => preparePdfDocument({ doc: suppliedDocument({ save: () => { throw new Error('nope'); } }) }, {}, PdfDocumentStub),
    /Unable to use the supplied PDF doc/,
  );

  // A constructor that throws is reported as invalid options, for the same reason.
  function ThrowingPdf() { throw new Error('bad options'); }
  ThrowingPdf.prototype.toString = () => 'PDFDocument';
  assert.throws(() => preparePdfDocument({}, {}, ThrowingPdf), /Unable to create PDF doc/);

  // PDFKit missing entirely, and PDFKit present but not PDFKit.
  assert.throws(() => preparePdfDocument({}, {}, undefined), /PDFKit was not found/);
  function NotPdfKit() {}
  assert.throws(() => preparePdfDocument({}, {}, NotPdfKit), /PDFKit was not found/);

  // ⚠️ PINNED: the guard's precedence is fragile. With a SUPPLIED doc and no global PDFDocument the
  // first clause is false, so `!PdfDocumentClass.prototype` dereferences undefined and throws a
  // TypeError instead of the intended message. Unreachable in practice — a caller holding a PDFKit
  // document has PDFKit loaded — and left as-is in src.
  assert.throws(() => preparePdfDocument({ doc: suppliedDocument() }, {}, undefined), TypeError);

  // Margins are validated because PDFKit accepts a document whose margins never resolved to numbers.
  const badMargins = suppliedDocument();
  badMargins.page = { ...badMargins.page, margins: { left: 10, right: undefined, top: 10, bottom: 10 } };
  assert.throws(() => preparePdfDocument({ doc: badMargins }, {}, PdfDocumentStub), /Invalid or missing margin value/);

  // No room left on the page is an error rather than a zero-sized export.
  const full = suppliedDocument({ x: 495, y: 695 });
  assert.throws(() => preparePdfDocument({ doc: full }, {}, PdfDocumentStub), /No space available on page/);
}

/* ============================================================ pdfExportPlugin: drawImage */

{
  const box = { x1: 0, y1: 0, x2: 100, y2: 80 };
  const markup = new StubElement('svg', SVG_NAMESPACE);
  const missing = { src: MISSING_IMAGE_PNG };

  // Path 1: vector embed through SVG-to-PDFKit, which is the whole reason the dependency exists.
  let doc = createPdfDoc();
  const svgCalls = [];
  let state = {
    svgToPdfAvailable: true,
    svgToPdf: (...args) => svgCalls.push(args),
    warnings: [],
  };
  drawImage(doc, { ...box, src: { type: 'url', url: 'a.svg' }, specifier: 'im' }, {
    getSVG: () => markup, getMissingImage: () => missing,
  }, state);
  assert.strictEqual(svgCalls.length, 1);
  assert.notStrictEqual(svgCalls[0][1], markup, 'the markup is cloned, never adopted');
  assert.deepStrictEqual(svgCalls[0].slice(2), [0, 0, { width: 100, height: 80, preserveAspectRatio: 'none' }]);
  assert.deepStrictEqual(doc.find('image'), [], 'no raster embed on the vector path');
  assert.deepStrictEqual(state.warnings, []);

  // The converter throws on constructs it cannot express; that downgrades to a raster embed and records
  // a warning rather than losing the image.
  doc = createPdfDoc();
  state = {
    svgToPdfAvailable: true,
    svgToPdf: () => { throw new Error('unsupported filter'); },
    warnings: [],
  };
  const svgElement = { tagName: 'img', src: 'b.svg' };
  drawImage(doc, { ...box, src: { type: 'url', url: 'b.svg' }, specifier: 'im' }, {
    getSVG: () => markup,
    // Note the fallback does NOT go through `getDataUri`: the message says "embedded as PNG", but an svg
    // type is neither png nor jpeg, so the raster path fetches the DOM element and rasterises that.
    getDataUri: () => { throw new Error('not the path an svg takes'); },
    getHTMLElement: () => svgElement,
    getMissingImage: () => missing,
  }, state);
  assert.deepStrictEqual(state.warnings, [{
    type: 'image', src: 'b.svg', msg: 'Unable to embed image as SVG: embedded as PNG instead.',
  }]);
  assert.deepStrictEqual(doc.find('image'), [[
    'image', 'data:image/png;base64,CANVAS200x160', 0, 0, { width: 100, height: 80 },
  ]]);
  assert.deepStrictEqual(
    canvases[canvases.length - 1].calls,
    [['drawImage', svgElement, 0, 0, 200, 160]],
  );

  // Path 2: png/jpeg come straight from the image store, at 2x above the small-image threshold.
  doc = createPdfDoc();
  const uriCalls = [];
  state = { svgToPdfAvailable: false, warnings: [] };
  drawImage(doc, { ...box, src: { type: 'url', url: 'c.png' }, specifier: 'im' }, {
    getDataUri: (...args) => { uriCalls.push(args); return 'data:image/png;base64,C'; },
    getMissingImage: () => missing,
  }, state);
  assert.deepStrictEqual(uriCalls, [['c.png', 200, 160]]);

  // Below the threshold the shortest side is rendered to a 128px budget.
  uriCalls.length = 0;
  drawImage(createPdfDoc(), { x1: 0, y1: 0, x2: 64, y2: 32, src: { type: 'url', url: 'd.png' }, specifier: 'im' }, {
    getDataUri: (...args) => { uriCalls.push(args); return 'x'; }, getMissingImage: () => missing,
  }, state);
  assert.deepStrictEqual(uriCalls, [['d.png', 256, 128]]);

  // Path 3: anything else is rasterised from the DOM element the store hands back.
  doc = createPdfDoc();
  const element = { tagName: 'img' };
  drawImage(doc, { ...box, src: { type: 'url', url: 'e.gif' }, specifier: 'im' }, {
    getHTMLElement: (url, specifier) => { assert.deepStrictEqual([url, specifier], ['e.gif', 'im']); return element; },
    getMissingImage: () => missing,
  }, state);
  assert.strictEqual(doc.find('image')[0][1], 'data:image/png;base64,CANVAS200x160');

  // Nothing usable: the placeholder is embedded so the gap is visible.
  doc = createPdfDoc();
  drawImage(doc, { ...box, src: { type: 'url', url: 'f.gif' }, specifier: 'im' }, {
    getHTMLElement: () => null, getMissingImage: () => missing,
  }, state);
  assert.strictEqual(doc.find('image')[0][1], MISSING_IMAGE_PNG);

  // An SVG source is only vector-embedded when the converter is loaded; otherwise it rasterises.
  doc = createPdfDoc();
  drawImage(doc, { ...box, src: { type: 'url', url: 'g.svg' }, specifier: 'im' }, {
    getHTMLElement: () => element, getMissingImage: () => missing, getSVG: () => markup,
  }, { svgToPdfAvailable: false, warnings: [] });
  assert.strictEqual(doc.find('image').length, 1);

  // A cut-out image clips to an ellipse INSCRIBED IN ITS BOX, not a circle, so a non-square image is
  // clipped to its own proportions. Rotation is applied first, and left in place for the caller's
  // save/restore.
  doc = createPdfDoc();
  drawImage(doc, {
    ...box, src: { type: 'el', el: element }, specifier: 'ci',
    rotation: { angle: Math.PI / 2, origin: { x: 5, y: 6 } },
  }, { getMissingImage: () => missing }, state);
  assert.deepStrictEqual(doc.names().slice(0, 5), ['translate', 'rotate', 'ellipse', 'clip', 'image']);
  assert.deepStrictEqual(doc.find('ellipse'), [['ellipse', 50, 40, 50, 40]]);
}

/* ============================================================ pdfExportPlugin: the plugin */

{
  const imageLookup = { getMissingImage: () => ({ src: MISSING_IMAGE_PNG }) };
  const drawn = [];
  const primitiveDrawers = {
    circle: (...args) => drawn.push(['circle', ...args.slice(1)]),
    rect: (...args) => drawn.push(['rect', ...args.slice(1)]),
  };

  const plugin = createPdfExportPlugin(imageLookup, PRIMITIVE_TYPES, {
    PdfDocumentClass: PdfDocumentStub, primitiveDrawers,
  });
  assert.strictEqual(plugin.pluginType, 'export-image');
  assert.strictEqual(plugin.name, 'pdf');
  // PDF is the only plugin with an `initialize`: the free page area cannot be known until the document
  // has been inspected, and the export view needs it before anything is drawn.
  assert.strictEqual(typeof plugin.initialize, 'function');

  const setup = plugin.initialize({ doc: { size: 'A4' } });
  assert.deepStrictEqual(setup, { availablePage: { width: 470, height: 660 } });
  const doc = lastConstructed;

  const warnings = [];
  let renderer;
  plugin.load({ width: 200, height: 100, backgroundAlpha: 0.5, heading: 'H' }, warnings, ready => { renderer = ready; });

  // With no converter loaded, a warning is raised once per load so the caller knows SVGs degraded.
  assert.deepStrictEqual(warnings, [{
    type: 'dependency',
    name: 'svg-to-pdfkit',
    msg: 'SVG-to-PDFKit not found: any SVGs in the chart will be rendered as PNGs in the export.',
  }]);

  // Own document: the heading is drawn, then the chart is centred in the content column and clipped to
  // its own box so a stray primitive cannot spill onto the page.
  assert.deepStrictEqual(doc.find('text'), [['text', 'H', { width: 480, align: 'center' }]]);
  assert.deepStrictEqual(doc.find('translate'), [['translate', 20 + (480 - 200) / 2, 30]]);
  assert.deepStrictEqual(doc.find('rect'), [['rect', 0, 0, 200, 100]]);
  assert.deepStrictEqual(doc.find('clip'), [['clip']]);

  // Every primitive is wrapped in save/restore, because the drawers leave transforms and clips behind.
  doc.calls.length = 0;
  renderer.drawPrimitive({ type: 'circle', id: 'c1' });
  assert.deepStrictEqual(doc.names(), ['save', 'restore']);
  assert.deepStrictEqual(drawn, [['circle', { type: 'circle', id: 'c1' }, imageLookup]]);

  // A background opens a transparency group; committing paints it at the requested alpha.
  doc.calls.length = 0;
  renderer.drawToBackground();
  renderer.drawPrimitive({ type: 'rect', id: 'r1' });
  renderer.commitBackground();
  assert.deepStrictEqual(doc.find('addContent'), [['addContent', '/G1 Do']]);
  assert.deepStrictEqual(doc.find('fillOpacity'), [['fillOpacity', 0.5]]);

  // Returning to the foreground resets the alpha the committed group left set.
  doc.calls.length = 0;
  renderer.drawToForeground();
  assert.deepStrictEqual(doc.find('fillOpacity'), [['fillOpacity', 1]]);

  // An already-open group is DISCARDED rather than painted when a second background starts: it was
  // superseded, and painting it would double-draw.
  doc.calls.length = 0;
  renderer.drawToBackground();
  renderer.drawToBackground();
  assert.deepStrictEqual(doc.find('addContent'), []);

  // Own document: streamed out as a blob once PDFKit reports it has ended.
  doc.calls.length = 0;
  let result;
  renderer.finish(value => { result = value; });
  assert.deepStrictEqual(doc.find('addContent'), [], 'the open group is discarded at finish, not painted');
  assert.deepStrictEqual(doc.find('end'), [['end']]);
  assert.strictEqual(result, undefined, 'completion waits for the stream');
  doc.handlers.data('CHUNK-A');
  doc.handlers.data('CHUNK-B');
  doc.handlers.end();
  assert.strictEqual(result.warnings, warnings);
  const pdfBlob = blobs[blobs.length - 1];
  assert.strictEqual(pdfBlob.type, 'application/pdf');
  assert.deepStrictEqual(pdfBlob.parts, ['CHUNK-A', 'CHUNK-B']);
  assert.strictEqual(result.url, `blob:${blobs.length - 1}`);
}

{
  // A supplied document is handed back as it was found, with the cursor advanced past the chart — no
  // blob, because the caller owns the document and will end it itself.
  const supplied = suppliedDocument({ x: 40, y: 60 });
  const plugin = createPdfExportPlugin({}, PRIMITIVE_TYPES, {
    PdfDocumentClass: PdfDocumentStub,
    svgToPdf: () => {},
    primitiveDrawers: {},
  });
  plugin.initialize({ doc: supplied });

  const warnings = [];
  let renderer;
  plugin.load({ width: 200, height: 100, backgroundAlpha: 1 }, warnings, ready => { renderer = ready; });
  // The converter is loaded, so no dependency warning.
  assert.deepStrictEqual(warnings, []);
  // No heading and no centring inset for a supplied document: the chart goes at the caller's cursor.
  assert.deepStrictEqual(supplied.find('translate'), [['translate', 40, 60]]);

  supplied.calls.length = 0;
  let result;
  renderer.finish(value => { result = value; });
  assert.deepStrictEqual(supplied.names(), ['restore', 'font', 'fontSize']);
  assert.deepStrictEqual(supplied.find('font'), [['font', 'Helvetica']]);
  assert.deepStrictEqual(supplied.find('fontSize'), [['fontSize', 11]]);
  assert.strictEqual(supplied.x, 40);
  assert.strictEqual(supplied.y, 160, 'cursor advanced past the chart');
  assert.deepStrictEqual(result, { warnings });
  assert.strictEqual('url' in result, false);
}

{
  // Both entry points are wrapped by `wrapExportErrors`, so an internal failure surfaces named as an
  // export error rather than as whatever PDFKit threw.
  const plugin = createPdfExportPlugin({}, PRIMITIVE_TYPES, {
    PdfDocumentClass: undefined, primitiveDrawers: {},
  });
  assert.throws(() => plugin.initialize({}), error => {
    assert.strictEqual(error.message, EXPORT_ERRORS.FAILED_WITH_ERROR({
      name: 'Error', message: 'PDFKit was not found. To export to PDF make sure pdfkit.standalone.js is included in your webpage',
    }));
    return true;
  });
  // `load` is wrapped too: with no document prepared, reading `doc.x` throws and is renamed.
  assert.throws(() => plugin.load({ width: 1, height: 1 }, [], () => {}), /Unable to export: TypeError - /);
}

/* ============================================================ imageExportPlugin */

{
  /** An offscreen 2D context double, with the canvas the plugin encodes at the end. */
  const contexts = [];
  const createContext = (width, height) => {
    const context = {
      globalAlpha: 1,
      alphaAtDraw: undefined,
      drawn: [],
      canvas: { width, height, toBlob: (callback, mimeType) => callback({ mimeType }) },
      drawImage(...args) {
        // Captured at draw time, because the plugin restores it immediately afterwards.
        context.alphaAtDraw = context.globalAlpha;
        context.drawn.push(args);
      },
    };
    contexts.push(context);
    return context;
  };

  const drawn = [];
  const primitiveDrawers = {
    circle: (target, primitive, options) => drawn.push([target, primitive, options]),
  };
  const rendererOptions = { RENDERER: true };
  const plugin = createImageExportPlugin('png', rendererOptions, { createContext, primitiveDrawers });

  assert.strictEqual(plugin.pluginType, 'export-image');
  assert.strictEqual(plugin.name, 'png', 'the format is also the plugin name and the MIME subtype');
  assert.strictEqual(plugin.initialize, undefined);

  const warnings = [];
  let renderer;
  plugin.load({ width: 40, height: 20, backgroundAlpha: 0.5 }, warnings, ready => { renderer = ready; });
  assert.deepStrictEqual(warnings, []);

  // Two contexts of identical size: `content` is the final image, `backdrop` is scratch space. A single
  // canvas could not composite a background underneath after the fact.
  assert.strictEqual(contexts.length, 2);
  assert.deepStrictEqual(contexts.map(context => [context.canvas.width, context.canvas.height]), [[40, 20], [40, 20]]);
  const [content, firstBackdrop] = contexts;

  // Drawing goes to the content context, and the renderer options are passed through to every drawer.
  renderer.drawPrimitive({ type: 'circle', id: 1 });
  assert.deepStrictEqual(drawn, [[content, { type: 'circle', id: 1 }, rendererOptions]]);

  renderer.drawToBackground();
  renderer.drawPrimitive({ type: 'circle', id: 2 });
  assert.strictEqual(drawn[1][0], firstBackdrop);

  // Compositing sets globalAlpha for the draw and restores it immediately — leaving it set would fade
  // everything drawn afterwards.
  renderer.commitBackground();
  assert.deepStrictEqual(content.drawn, [[firstBackdrop.canvas, 0, 0, 40, 20]]);
  assert.strictEqual(content.alphaAtDraw, 0.5);
  assert.strictEqual(content.globalAlpha, 1);
  // A NEW backdrop is allocated rather than cleared: the old canvas is now unreferenced and clearing a
  // large canvas is no cheaper than replacing it.
  assert.strictEqual(contexts.length, 3);
  // ⚠️ PINNED DEFECT: `commitBackground` replaces `backdrop` but leaves `target` pointing at the OLD
  // one, so a primitive drawn after a commit while still in background mode goes to a canvas that will
  // never be composited — it is silently lost. Harmless only because callers always call
  // `drawToBackground` or `drawToForeground` before drawing again. Not changed: no corruption signature.
  renderer.drawPrimitive({ type: 'circle', id: 3 });
  assert.strictEqual(drawn[2][0], firstBackdrop, 'the stale backdrop, not the fresh one');
  assert.notStrictEqual(drawn[2][0], contexts[2]);
  // Re-entering background mode picks up the fresh canvas, which is why it never bites.
  renderer.drawToBackground();
  renderer.drawPrimitive({ type: 'circle', id: 3.5 });
  assert.strictEqual(drawn[3][0], contexts[2]);

  renderer.drawToForeground();
  renderer.drawPrimitive({ type: 'circle', id: 4 });
  assert.strictEqual(drawn[4][0], content);

  // finish encodes the CONTENT canvas at `image/<format>` and reports a blob URL.
  let result;
  renderer.finish(value => { result = value; });
  assert.deepStrictEqual(result, { url: 'blob:-1', warnings });
  // (`blob:-1` because `toBlob` here hands back a plain object rather than a tracked Blob; what matters
  // is that the URL came from `window.URL.createObjectURL` — the plugin uses the window-qualified form
  // here and the bare one nowhere.)

  // An unknown primitive type throws rather than being skipped, same seam as the SVG plugin.
  assert.throws(() => renderer.drawPrimitive({ type: 'nosuch' }), TypeError);

  // Over 100 megapixels is a WARNING, not a refusal: the real limit varies by browser and refusing
  // outright would block exports that would have worked. Note 100 * 1024 * 1024, not 100e6.
  const sizeWarnings = [];
  plugin.load({ width: 1024 * 1024, height: 101, backgroundAlpha: 1 }, sizeWarnings, () => {});
  assert.deepStrictEqual(sizeWarnings, [{
    type: 'size',
    msg: 'Exported image exceeds 100 megapixels and could fail to export successfully due to browser memory limitations.',
  }]);
  const atLimit = [];
  plugin.load({ width: 1024 * 1024, height: 100, backgroundAlpha: 1 }, atLimit, () => {});
  assert.deepStrictEqual(atLimit, [], 'exactly 100 megapixels is not over');

  // No context available is fatal, and named as a canvas failure specifically.
  const noContext = createImageExportPlugin('png', {}, { createContext: () => null, primitiveDrawers });
  assert.throws(() => noContext.load({ width: 1, height: 1 }, [], () => {}), { message: EXPORT_ERRORS.CANVAS });

  // `toBlob` is asynchronous and passes null when encoding fails — an unsupported format or an
  // over-large canvas both arrive that way rather than as an exception.
  const failing = createImageExportPlugin('jpeg', {}, {
    createContext: () => ({ canvas: { toBlob: callback => callback(null) } }),
    primitiveDrawers,
  });
  let failingRenderer;
  failing.load({ width: 1, height: 1 }, [], ready => { failingRenderer = ready; });
  assert.throws(() => failingRenderer.finish(() => {}), { message: EXPORT_ERRORS.FAILED });

  // The MIME type follows the format name.
  const jpeg = createImageExportPlugin('jpeg', {}, { createContext, primitiveDrawers });
  let jpegRenderer;
  jpeg.load({ width: 2, height: 2 }, [], ready => { jpegRenderer = ready; });
  let jpegResult;
  contexts[contexts.length - 2].canvas.toBlob = (callback, mimeType) => callback({ mimeType });
  jpegRenderer.finish(value => { jpegResult = value; });
  assert.ok(jpegResult.url.startsWith('blob:'));
}

/* ============================================================ exportSetup */

{
  const primitiveTypes = { rect: 'rect' };
  const drawn = [];
  const renderer = { drawPrimitive: primitive => drawn.push(primitive) };

  // A gradient needs at least TWO stops and no explicit backColour. `r` is the offset and `c` the colour
  // in the chart's own option shape — all three references were corrupted in the artifact to read the
  // gradient object instead of the stop, so the per-stop values are the repaired reading.
  drawExportBackground(renderer, { width: 100, height: 50 }, {
    gradient: { stops: [{ r: 1, c: 'rgb(0,0,255)' }, { r: 0, c: 'rgb(255,0,0)' }] },
  }, primitiveTypes);
  assert.deepStrictEqual(drawn, [{
    type: 'rect',
    x1: 0,
    y1: 0,
    x2: 100,
    y2: 50,
    stroke: undefined,
    fill: {
      type: 'gradient',
      // Always vertical: x is fixed and y runs 0 to height, regardless of the chart's aspect.
      direction: { start: { x: 0, y: 0 }, end: { x: 0, y: 50 } },
      stops: [
        { offset: 0, colour: 'rgb(255,0,0)', opacity: 1 },
        { offset: 1, colour: 'rgb(0,0,255)', opacity: 1 },
      ],
    },
  }]);

  // A single stop is not a gradient: it falls through to the flat branch, which uses `backColour` or white
  // — NOT the stop's colour.
  drawn.length = 0;
  drawExportBackground(renderer, { width: 10, height: 10 }, {
    gradient: { stops: [{ r: 0, c: 'rgb(255,0,0)' }] },
  }, primitiveTypes);
  assert.deepStrictEqual(drawn[0].fill, { type: 'solid', colour: 'rgb(255,255,255)', opacity: 1 });

  // An explicit backColour is an OVERRIDE, not a layer under the gradient.
  drawn.length = 0;
  drawExportBackground(renderer, { width: 10, height: 10 }, {
    backColour: 'rgba(0,0,255,0.5)',
    gradient: { stops: [{ r: 0, c: 'rgb(255,0,0)' }, { r: 1, c: 'rgb(0,255,0)' }] },
  }, primitiveTypes);
  assert.deepStrictEqual(drawn[0].fill, { type: 'solid', colour: 'rgb(0,0,255)', opacity: 0.5 });

  // Nothing configured is WHITE, not transparent: an exported image with no background reads as black in
  // most viewers, which is worse than assuming white.
  drawn.length = 0;
  drawExportBackground(renderer, { width: 10, height: 10 }, {}, primitiveTypes);
  assert.deepStrictEqual(drawn[0].fill, { type: 'solid', colour: 'rgb(255,255,255)', opacity: 1 });
  assert.strictEqual(drawn[0].stroke, undefined, 'the background is never outlined');

  // `type` is written BEFORE the colour spread, so it leads the fill object. Load-bearing as ORDER, not
  // just content: the diagnostic JSON export serialises these primitives verbatim, so a fill whose keys
  // come out in another order is a different document. `deepStrictEqual` above cannot see this.
  assert.deepStrictEqual(Object.keys(drawn[0].fill), ['type', 'colour', 'opacity']);

  // The default is applied with `??`, not `||`, so a backColour of `''` is PASSED THROUGH to the colour
  // parser rather than being replaced by white. Load-bearing: it is the only fixture that distinguishes
  // nullish-coalescing from a truthiness test, and the two disagree for every falsy non-nullish colour.
  drawn.length = 0;
  drawExportBackground(renderer, { width: 10, height: 10 }, { backColour: '' }, primitiveTypes);
  assert.deepStrictEqual(drawn[0].fill, {
    type: 'solid', colour: 'rgb(undefined,undefined,undefined)', opacity: 1,
  });

  // The stops array is sorted in place here too.
  const stops = [{ r: 1, c: 'rgb(0,0,255)' }, { r: 0, c: 'rgb(255,0,0)' }];
  drawExportBackground(renderer, { width: 1, height: 1 }, { gradient: { stops } }, primitiveTypes);
  assert.deepStrictEqual(stops.map(stop => stop.r), [0, 1]);
}

{
  // Fonts are only meaningful where text is rendered through a font. A raster export has already
  // rasterised its text, so an embedded font would be dead weight.
  const fonts = { Arial: [{ src: 'a.woff' }, { src: 42 }, {}], Roboto: { src: 'r.woff' } };

  let request = {};
  applyFormatOptions(request, { type: 'svg', fonts });
  // Filtered rather than validated: a face with a non-string src is dropped silently, because a font that
  // cannot be fetched should not fail an export that would otherwise succeed.
  assert.deepStrictEqual(request, {
    fonts: { Arial: [{ src: 'a.woff' }], Roboto: [{ src: 'r.woff' }] },
    // noAdaptive because adaptive rendering degrades detail at low zoom — right for an interactive
    // canvas, wrong for a document meant to be examined.
    noAdaptive: true,
  });
  // A single face is normalised to an array; a family whose every face was dropped keeps an empty entry
  // rather than disappearing.
  request = {};
  applyFormatOptions(request, { type: 'test', fonts: { Bad: [{ src: null }] } });
  assert.deepStrictEqual(request.fonts, { Bad: [] });

  // PDF alone carries the heading through.
  request = {};
  applyFormatOptions(request, { type: 'pdf', heading: 'Title', fonts });
  assert.strictEqual(request.heading, 'Title');
  assert.strictEqual(request.noAdaptive, true);
  request = {};
  applyFormatOptions(request, { type: 'svg', heading: 'Title' });
  assert.strictEqual('heading' in request, false);
  assert.strictEqual('fonts' in request, false, 'no fonts supplied, so the key is left alone');

  // Raster formats get none of it.
  request = {};
  applyFormatOptions(request, { type: 'png', fonts, heading: 'Title' });
  assert.deepStrictEqual(request, {});
  // The format test is anchored, so a name merely containing one of them does not qualify. BOTH anchors
  // are load-bearing and each needs its own fixture: `pdfx` only exercises the end anchor, so a type
  // SUFFIXED with a capable format is checked too — `image/svg` and `xpdf` are the shapes a mime type or
  // a namespaced format name would take.
  request = {};
  applyFormatOptions(request, { type: 'pdfx', fonts });
  assert.deepStrictEqual(request, {});
  request = {};
  applyFormatOptions(request, { type: 'xpdf', fonts, heading: 'Title' });
  assert.deepStrictEqual(request, {});
  request = {};
  applyFormatOptions(request, { type: 'image/svg', fonts });
  assert.deepStrictEqual(request, {});

  // A non-plain-object font dictionary is ignored rather than iterated: an array or a Date would produce
  // nonsense keys.
  request = {};
  applyFormatOptions(request, { type: 'svg', fonts: [{ src: 'a.woff' }] });
  assert.deepStrictEqual(request, { noAdaptive: true });
  request = {};
  applyFormatOptions(request, { type: 'svg', fonts: new Date() });
  assert.deepStrictEqual(request, { noAdaptive: true });

  // A PRIMITIVE font dictionary is ignored too. Load-bearing on the `typeof fonts === 'object'` half of
  // the plain-object test specifically: a string is truthy, is not null, is not a Date and is not an
  // array, so every other clause passes it. Dropping the typeof clause would index the string by
  // character and build `{ 0: [], 1: [], ... }`.
  request = {};
  applyFormatOptions(request, { type: 'svg', fonts: 'a.woff' });
  assert.deepStrictEqual(request, { noAdaptive: true });
  // Same for a function, which the typeof clause is also the only thing rejecting.
  request = {};
  applyFormatOptions(request, { type: 'svg', fonts: () => {} });
  assert.deepStrictEqual(request, { noAdaptive: true });

  // `null` is the one value where the leading truthiness guard is doing the work on its own: `typeof
  // null === 'object'` and it is neither Date nor Array, so `isPlainObject` is TRUE for it. Without the
  // `fonts &&` guard this throws on `Object.keys(null)`. The assertion has to be the whole request, not
  // `'fonts' in request`, so it can tell "skipped" from "iterated and produced nothing".
  request = {};
  applyFormatOptions(request, { type: 'svg', fonts: null });
  assert.deepStrictEqual(request, { noAdaptive: true });
}

/* ============================================================ exportView */

/** A viewport double. `width()`/`height()` are getter-setters, as the real viewport's are. */
function createViewDouble(width, height, { minZoom = 0.1 } = {}) {
  const view = {
    args: [width, height],
    pans: [],
    getMinZoom: () => minZoom,
    setMinZoom: (...args) => { view.minZoomSet = args; },
    setMaxZoom: value => { view.maxZoomSet = value; },
    fromSettingsDirect: (...args) => { view.settingsApplied = args; },
    setZoom: (...args) => { view.zoomSet = args; },
    worldToViewX: x => x,
    worldToViewY: y => y,
    // Identity, so an overlay generator run against the export view can place itself.
    scale: value => value,
    panBy: (...args) => view.pans.push(args),
    width: value => (value === undefined ? width : (width = value)),
    height: value => (value === undefined ? height : (height = value)),
  };
  return view;
}

function exportViewFixture({
  viewWidth = 800, viewHeight = 600, zoom = 1, extents = null, mapMode = false, minZoom = 0.1,
} = {}) {
  const created = [];
  const currentView = {
    width: () => viewWidth,
    height: () => viewHeight,
    settings: () => ({ zoom }),
    worldExtentsToView: value => value,
    worldCoordinates: (x, y) => ({ x, y }),
  };
  const component = {
    getView: () => currentView,
    controller: { getFullChartExtents: () => extents, isMapMode: () => mapMode },
  };
  const createView = (width, height) => {
    const view = createViewDouble(width, height, { minZoom });
    created.push(view);
    return view;
  };
  return { component, createView, created };
}

{
  // The plain case: the export view is the current view, unscaled.
  let fixture = exportViewFixture();
  let result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 1);
  assert.deepStrictEqual(result.sizeWarnings, []);
  assert.deepStrictEqual(result.exportView.args, [800, 600]);
  assert.strictEqual(result.exportView.width(), 800);
  assert.strictEqual(result.exportView.maxZoomSet, Infinity, 'the export view is never zoom-clamped upward');
  assert.deepStrictEqual(result.exportView.zoomSet, [1, false]);
  // The view is centred on the same world point as the live view, by panning the difference.
  // (Negated zero, since the deltas are computed as `-(viewX - width/2)`.)
  assert.deepStrictEqual(result.exportView.pans, [[-0, -0, false, true]]);
  assert.strictEqual(result.exportView.minZoomSet, undefined, 'zoom is above the minimum, so it is left alone');

  // `extents: 'chart'` fits the chart's own bounds plus an eighth of the shorter side as padding.
  fixture = exportViewFixture({ extents: { x1: 0, y1: 0, x2: 400, y2: 200 } });
  result = createExportView(fixture.component, { extents: 'chart' }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [425, 225]);

  // An empty chart has no extents: warn and fall back to the view rather than exporting nothing.
  fixture = exportViewFixture({ extents: null });
  result = createExportView(fixture.component, { extents: 'chart' }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.sizeWarnings, [{
    type: 'size', msg: 'Cannot use chart extents of empty chart: exporting view instead',
  }]);
  assert.deepStrictEqual(result.exportView.args, [800, 600]);

  // In map mode chart extents are ignored entirely — the tiles define the frame.
  fixture = exportViewFixture({ mapMode: true, extents: { x1: 0, y1: 0, x2: 10, y2: 10 } });
  result = createExportView(fixture.component, { extents: 'chart' }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [800, 600]);
  assert.strictEqual(result.scale, 1);

  // fitTo with both dimensions: the view is first grown to the target ASPECT (so nothing is cropped),
  // then scaled to fit. 800x600 into 400x400 becomes 800x800 at scale 0.5.
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { width: 400, height: 400 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [800, 800]);
  assert.strictEqual(result.scale, 0.5);
  assert.strictEqual(result.exportView.width(), 400, 'the view is sized to width * scale');
  assert.strictEqual(result.exportView.height(), 400);

  // One dimension only: scale from that dimension and leave the aspect alone.
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { width: 400 } }, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 0.5);
  assert.deepStrictEqual(result.exportView.args, [800, 600]);
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { height: 300 } }, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 0.5);

  // A non-finite dimension is treated as absent rather than producing NaN.
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { width: NaN, height: 300 } }, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 0.5);

  // `fitTo: 'page'` uses the page area the plugin's `initialize` reported — the only reason PDF has an
  // initialize step at all.
  fixture = exportViewFixture();
  result = createExportView(
    fixture.component, { fitTo: 'page' }, { availablePage: { width: 400, height: 300 } },
    { createView: fixture.createView },
  );
  assert.strictEqual(result.scale, 0.5);
  // 'page' with no page information falls back to no fitting at all.
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: 'page' }, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 1);

  // A sub-pixel dimension is scaled UP to at least 1px, with a warning: a zero-sized image is useless.
  fixture = exportViewFixture({ viewWidth: 0.5, viewHeight: 0.5 });
  result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 2);
  assert.deepStrictEqual(result.sizeWarnings, [{
    type: 'size', msg: 'One or both dimensions are less than 1px: image will be scaled up.',
  }]);

  // The page is a hard cap: it overrides a larger requested scale and says so.
  fixture = exportViewFixture();
  result = createExportView(
    fixture.component, {}, { availablePage: { width: 80, height: 60 } }, { createView: fixture.createView },
  );
  assert.strictEqual(result.scale, 0.1);
  assert.deepStrictEqual(result.sizeWarnings, [{
    type: 'size',
    msg: 'Exported image is larger than available page space: image will be scaled to fit the page.',
  }]);

  // A zoom below the view's floor lowers the floor rather than being clamped, and a very low zoom also
  // warns — with a message that names the fitTo option, since nothing constrained us to a page.
  fixture = exportViewFixture({ zoom: 0.0001 });
  result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.minZoomSet, [0.0001, true]);
  assert.strictEqual(result.sizeWarnings.length, 1);
  assert.strictEqual(
    result.sizeWarnings[0].msg,
    'Export dimensions (800px X 600px) below recommended values for current chart size and zoom level. Try supplying larger height and/or width dimensions in the fitTo export option.',
  );

  // Constrained by the page instead: same warning, different remedy — and the reported dimensions are the
  // scaled ones, rounded to three decimals.
  fixture = exportViewFixture({ zoom: 0.0001 });
  result = createExportView(
    fixture.component, {}, { availablePage: { width: 80, height: 60 } }, { createView: fixture.createView },
  );
  assert.strictEqual(result.sizeWarnings.length, 2);
  assert.ok(result.sizeWarnings[1].msg.startsWith('Export dimensions (80px X 60px)'));
  assert.ok(result.sizeWarnings[1].msg.endsWith('Try increasing available page space or page size.'));

  // The export zoom is the live zoom times the scale, and the floor test is STRICT — landing exactly on
  // the floor leaves it alone.
  fixture = exportViewFixture({ zoom: 1, minZoom: 0.5 });
  result = createExportView(fixture.component, { fitTo: { width: 400 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.zoomSet, [0.5, false]);
  assert.strictEqual(result.exportView.minZoomSet, undefined);
  // A hair below it does lower the floor, without warning — 0.4 is well above the 0.001 warning level.
  fixture = exportViewFixture({ zoom: 1, minZoom: 0.5 });
  result = createExportView(fixture.component, { fitTo: { width: 320 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.minZoomSet, [0.4, true]);
  assert.deepStrictEqual(result.sizeWarnings, []);
}

/* ============================================================ exportOverlays */

const ATTRIBUTION_STYLE = {
  backgroundColor: 'rgba(255, 255, 255, 0.7)',
  color: 'rgb(51, 51, 51)',
  fontFamily: '"Helvetica Neue", Arial, sans-serif',
  fontSize: '11px',
  paddingLeft: '3px',
  paddingRight: '4px',
  lineHeight: '13px',
  width: '120px',
  height: '13px',
};

{
  const gets = [];
  const imageManager = {
    get: (...args) => { gets.push(args); return { src: args[0] }; },
    waitForImages: callback => callback(),
  };

  const image = createAttributionImage(200, 13, 'Leaflet', imageManager, ATTRIBUTION_STYLE);
  const canvas = canvases[canvases.length - 1];
  assert.strictEqual(canvas.width, 200);
  assert.strictEqual(canvas.height, 13);
  // Background first, then the text over it — the attribution has to stay legible over whatever tile is
  // underneath, which is what the translucent white box is for.
  assert.deepStrictEqual(canvas.calls[0], ['fillRect', 0, 0, 200, 13]);
  // The family is the FIRST entry of the computed stack with its quotes stripped, because a canvas font
  // shorthand is re-quoted below and double-quoting it would break the parse.
  assert.strictEqual(canvas.context.font, "11px 'Helvetica Neue', sans-serif");
  assert.strictEqual(canvas.context.textAlign, 'left');
  assert.strictEqual(canvas.context.textBaseline, 'middle');
  // Left padding positions the text; the baseline sits at half a line height.
  assert.deepStrictEqual(canvas.calls[1], ['fillText', 'Leaflet', 3, 6.5]);
  // Registered with the image manager, not returned as a canvas: overlays draw from image records.
  assert.deepStrictEqual(gets, [[canvas.toDataURL(), false, true]]);
  assert.deepStrictEqual(image, { src: canvas.toDataURL() });

  // Too wide for the box: the text is wrapped instead of overflowing, one fillText per line.
  gets.length = 0;
  // (The box must still be wide enough for the longest word: `wrapTextByEstimate` in
  // `textMeasurement.js` loops forever when no break point fits, so a very narrow attribution box would
  // hang the export. Not this module's defect, and not provoked here.)
  createAttributionImage(60, 26, 'Leaflet contributors', imageManager, ATTRIBUTION_STYLE);
  const wrapped = canvases[canvases.length - 1];
  const lines = wrapped.calls.filter(call => call[0] === 'fillText');
  assert.ok(lines.length > 1, 'wrapped into several lines');
  // Successive baselines step by one line height.
  assert.deepStrictEqual(lines.map(call => call[3]), lines.map((_, index) => 13 * (0.5 + index)));

  // No 2D context: undefined rather than a broken record. The caller passes it on and the overlay simply
  // draws nothing.
  canvasContextAvailable = false;
  assert.strictEqual(createAttributionImage(10, 10, 'x', imageManager, ATTRIBUTION_STYLE), undefined);
  canvasContextAvailable = true;
}

{
  const imageManager = { get: src => ({ src, im: { width: 10, height: 10 } }) };
  /** A layer-stack double, so the generator's placement can be read directly. */
  const createTarget = () => {
    const calls = [];
    return {
      calls,
      setLayerPath: (...args) => calls.push(['setLayerPath', ...args]),
      setLayer: (...args) => calls.push(['setLayer', ...args]),
      image: (...args) => calls.push(['image', ...args]),
      rect: (...args) => calls.push(['rect', ...args]),
      text: (...args) => calls.push(['text', ...args]),
    };
  };
  const view = { width: () => 400, height: () => 300, scale: value => value };

  const { widgets, overlays } = createMapAttributionExportOverlays(
    'Leaflet', ATTRIBUTION_STYLE, ['leaflet-bottom', 'leaflet-right'], imageManager, 2,
  );
  assert.strictEqual(typeof widgets.startGeneratingForExtras, 'function', 'a real layer stack');
  let target = createTarget();
  overlays.generate(target, null, view, null, true);
  // The size is read off the computed style and multiplied by the export scale, so the attribution stays
  // the same physical size relative to the chart.
  assert.deepStrictEqual(target.calls, [
    ['setLayerPath', null],
    ['setLayer', 'UNDERLAYS'],
    // Note the raster is made at the CSS size (120x13) while the box it is drawn into is scaled — so a
    // scaled-up export stretches the attribution rather than re-rendering it sharp. Pinned as-is.
    ['image', 400 - 240, 300 - 26, 400, 300, 'data:image/png;base64,CANVAS120x13', null, -1, null, 0, false],
  ]);

  // Classes decide the corner: `leaflet-left`/`leaflet-top` pin to the origin instead.
  const pinned = createMapAttributionExportOverlays(
    'Leaflet', ATTRIBUTION_STYLE, ['leaflet-left', 'leaflet-top'], imageManager, 1,
  );
  target = createTarget();
  pinned.overlays.generate(target, null, view, null, true);
  assert.deepStrictEqual(target.calls[2].slice(1, 5), [0, 0, 120, 13]);
}

{
  const imageManager = { get: src => ({ src, im: { width: 4, height: 4 } }) };
  const context = document.createElement('canvas').getContext('2d');

  // Nothing configured: the layer stack still exists but no generator was added, so generating is a
  // no-op. That is the common case — most exports have neither bands nor a watermark.
  let bundle = createBackgroundExportOverlays(imageManager, {}, 1);
  assert.strictEqual(bundle.overlays.getWatermarkSize(context), null);

  // A watermark is measured at the EXPORT scale, so it stays proportionate in a scaled-up export.
  bundle = createBackgroundExportOverlays(imageManager, { watermark: { t: 'AB', fs: 10 } }, 2);
  const size = bundle.overlays.getWatermarkSize(context);
  assert.strictEqual(size.height, 30, 'font size 10 * scale 2, plus the 10px pad');
  assert.ok(size.width > 10);
  // Half the scale, half the measured height.
  assert.strictEqual(createBackgroundExportOverlays(imageManager, { watermark: { t: 'AB', fs: 10 } }, 1)
    .overlays.getWatermarkSize(context).height, 20);

  // Bands need `bands.bands` to be present; the outer key alone adds nothing.
  const target = {
    calls: [],
    setLayerPath() {}, setLayer() {}, rect() {}, text() {},
  };
  bundle = createBackgroundExportOverlays(imageManager, { bands: {} }, 1);
  bundle.overlays.generate(target, context, { width: () => 10, height: () => 10 }, null, true);

  // createRequiredExportOverlays hands the chart's own overlay initialiser a DEEP COPY of the bands, so
  // the export cannot mutate live chart options.
  const bands = { bands: [{ x: 0, w: 10, t: 'B' }] };
  const initCalls = [];
  const required = createRequiredExportOverlays(
    imageManager, { bands }, 2, (...args) => initCalls.push(args),
  );
  assert.strictEqual(initCalls.length, 1);
  assert.strictEqual(initCalls[0][0], required.overlays);
  assert.deepStrictEqual(initCalls[0][1], { bands });
  assert.notStrictEqual(initCalls[0][1].bands, bands);
  assert.notStrictEqual(initCalls[0][1].bands.bands[0], bands.bands[0], 'deep, not shallow');
  assert.strictEqual(initCalls[0][2], false);

  // No bands: the initialiser still runs, with an empty options object.
  initCalls.length = 0;
  createRequiredExportOverlays(imageManager, {}, 1, (...args) => initCalls.push(args));
  assert.deepStrictEqual(initCalls[0][1], {});
}

{
  // renderExportOverlays: generates into the widget stack with a throwaway context, then renders that
  // stack through the injected render function. The scratch context exists because generation measures
  // text and the export renderer has nothing to measure with.
  const renderCalls = [];
  const widgets = { generated: 0, startGeneratingForExtras() { widgets.generated += 1; } };
  const generateCalls = [];
  const overlays = { generate: (...args) => generateCalls.push(args) };
  const renderer = { RENDERER: true };
  const exportView = { EXPORT_VIEW: true };
  const options = { backgroundAlpha: 0.75 };

  renderExportOverlays(renderer, widgets, overlays, options, exportView, (...args) => renderCalls.push(args));

  assert.strictEqual(widgets.generated, 1);
  assert.strictEqual(generateCalls[0][0], widgets);
  assert.ok(generateCalls[0][1], 'a real 2D context was created for measuring');
  assert.strictEqual(generateCalls[0][2], exportView);
  assert.deepStrictEqual(generateCalls[0].slice(3), [null, true]);
  // The `extras` flag is what tells the generators they are drawing for an export.
  assert.deepStrictEqual(renderCalls, [[
    widgets, exportView, options, false, false, 0.75, 1, true, undefined, renderer,
  ]]);
}

/* ============================================================ imageExporter */

{
  // loadExportPlugin is a guard, not a dispatcher: anything that is not a named export-image plugin with
  // a load function is silently skipped, so a half-registered plugin cannot throw mid-export.
  const request = { width: 10, height: 10 };
  let seen;
  loadExportPlugin({
    pluginType: 'export-image', name: 'png', load: (...args) => { seen = args; },
  }, request, ['W'], 'READY');
  // The request is COPIED, so a plugin mutating it cannot affect the exporter's own copy.
  assert.deepStrictEqual(seen[0], request);
  assert.notStrictEqual(seen[0], request);
  assert.deepStrictEqual(seen.slice(1), [['W'], 'READY']);

  const skipped = [];
  loadExportPlugin({ pluginType: 'other', name: 'png', load: () => skipped.push('a') }, request, [], () => {});
  loadExportPlugin({ pluginType: 'export-image', load: () => skipped.push('b') }, request, [], () => {});
  loadExportPlugin({ pluginType: 'export-image', name: 'png', load: 'nope' }, request, [], () => {});
  assert.deepStrictEqual(skipped, []);
}

{
  // renderAndFinishExport: chart layers first, then the required overlays over them, then finish. The
  // order is the whole contract — overlays drawn before the chart would be buried.
  const order = [];
  const renderLayers = (...args) => { order.push(['layers', args]); };
  const widgets = { WIDGETS: true };
  const required = {
    widgets: { startGeneratingForExtras() { order.push(['startExtras']); } },
    overlays: { generate: () => order.push(['generateExtras']) },
  };
  const renderer = { finish: onComplete => { order.push(['finish']); onComplete('DONE'); } };
  const exportView = { EXPORT_VIEW: true };
  const options = { backgroundAlpha: 0.5 };

  let completed;
  renderAndFinishExport(
    widgets, required, exportView, options, renderer, 3, true,
    value => { completed = value; }, renderLayers,
  );

  assert.deepStrictEqual(order.map(entry => entry[0]), [
    'layers', 'startExtras', 'generateExtras', 'layers', 'finish',
  ]);
  // The chart pass carries the scale and the noAdaptive flag; the overlay pass carries neither, because
  // overlays were already generated at the export scale.
  assert.deepStrictEqual(order[0][1], [
    widgets, exportView, options, false, false, 0.5, 1, true, undefined, renderer, 3, true,
  ]);
  assert.deepStrictEqual(order[3][1].slice(9), [renderer]);
  assert.strictEqual(completed, 'DONE');

  // Both passes are wrapped, so a failure inside rendering surfaces as an export error rather than as
  // whatever the renderer threw.
  assert.throws(
    () => renderAndFinishExport(widgets, required, exportView, options, renderer, 1, false, () => {}, () => {
      throw new Error('layer blew up');
    }),
    { message: 'Unable to export: Error - layer blew up' },
  );
}

{
  // The whole non-map orchestration, end to end, with the plugin and the view injected.
  const order = [];
  const drawnPrimitives = [];
  const loadedRequests = [];
  let pluginRenderer;

  const makePlugin = name => ({
    pluginType: 'export-image',
    name,
    load(request, warnings, onReady) {
      loadedRequests.push({ request, warnings });
      order.push(`load:${name}`);
      pluginRenderer = {
        drawPrimitive: primitive => drawnPrimitives.push(primitive),
        drawToBackground: () => order.push('toBackground'),
        drawToForeground: () => order.push('toForeground'),
        commitBackground: () => order.push('commitBackground'),
        finish: onComplete => { order.push('finish'); onComplete({ url: 'blob:done', warnings }); },
      };
      onReady(pluginRenderer);
    },
  });

  const initOverlayCalls = [];
  const chartOptions = { backgroundAlpha: 0.5, backColour: 'rgb(1,2,3)' };
  const fixture = exportViewFixture();
  const imageLookup = { LOOKUP: true };
  const component = {
    ...fixture.component,
    imageManager: {
      createImageLookup: () => imageLookup,
      get: src => ({ src, im: { width: 1, height: 1 } }),
      waitForImages: callback => callback(),
    },
    controller: {
      ...fixture.component.controller,
      getWidgets: () => 'WIDGETS',
      getInternalChartOptions: () => chartOptions,
      getChartCanvas: () => 'CANVAS',
      getMapApi: () => undefined,
      initOverlays: (...args) => initOverlayCalls.push(args),
    },
  };

  const renderCalls = [];
  const exporter = createImageExporter(component, {
    createView: fixture.createView,
    createMapImageStore: () => 'STORE',
    primitiveTypes: PRIMITIVE_TYPES,
    createRasterPlugin: (format, lookup) => {
      assert.strictEqual(lookup, imageLookup, 'every plugin shares one image lookup');
      return makePlugin(format);
    },
    createTestPlugin: () => makePlugin('test'),
    createSvgPlugin: () => makePlugin('svg'),
    createPdfPlugin: () => makePlugin('pdf'),
    renderLayers: (...args) => { renderCalls.push(args); order.push('renderLayers'); },
  });

  let completed;
  exporter.exportImage({ type: 'png' }, value => { completed = value; });

  // The request is assembled from the EXPORT view's size, not the live view's, and carries the chart's
  // background alpha.
  assert.deepStrictEqual(loadedRequests[0].request, { width: 800, height: 600, backgroundAlpha: 0.5 });
  assert.strictEqual('noAdaptive' in loadedRequests[0].request, false, 'raster formats get no font handling');

  // The background is the first primitive drawn, before any overlay or chart content.
  assert.deepStrictEqual(drawnPrimitives, [{
    type: 'rect', x1: 0, y1: 0, x2: 800, y2: 600, stroke: undefined,
    fill: { type: 'solid', colour: 'rgb(1,2,3)', opacity: 1 },
  }]);

  // Three render passes in order: background overlays, the chart, then the required overlays.
  assert.deepStrictEqual(order, ['load:png', 'renderLayers', 'renderLayers', 'renderLayers', 'finish']);
  assert.strictEqual(renderCalls.length, 3);
  assert.strictEqual(renderCalls[1][0], 'WIDGETS', 'the middle pass is the chart itself');
  assert.strictEqual(renderCalls[1][10], 1, 'and it carries the export scale');
  assert.strictEqual(initOverlayCalls.length, 1, 'the chart\'s own overlays are initialised once');
  assert.deepStrictEqual(completed, { url: 'blob:done', warnings: [] });

  // Size warnings from the view calculation are the array the plugin is handed, so a plugin warning and a
  // sizing warning end up in one list.
  assert.strictEqual(loadedRequests[0].warnings.length, 0);

  // An unsupported format fails loudly, naming the format.
  assert.throws(() => exporter.exportImage({ type: 'gif' }, () => {}), /Export format 'gif' not supported/);

  // The SVG plugin gets `noAdaptive`, because `applyFormatOptions` runs against the caller's options.
  exporter.exportImage({ type: 'svg' }, () => {});
  assert.strictEqual(loadedRequests[1].request.noAdaptive, true);

  // PARTIAL COVERAGE: the map branch of `exportImage` is not exercised. It needs a Leaflet map with an
  // attribution control and the tile-capture pipeline from `mapTileCapture.js`, which is a different
  // module's worth of stubs; `captureMapLayers` is covered by its own suite. The map-specific overlay
  // path is covered directly above via `createMapAttributionExportOverlays`.
  const noMap = {
    ...component,
    controller: { ...component.controller, isMapMode: () => true, getMapApi: () => undefined },
  };
  const mapExporter = createImageExporter(noMap, {
    createView: fixture.createView,
    createMapImageStore: () => 'STORE',
    primitiveTypes: PRIMITIVE_TYPES,
    createRasterPlugin: format => makePlugin(format),
    createTestPlugin: () => makePlugin('test'),
    createSvgPlugin: () => makePlugin('svg'),
    createPdfPlugin: () => makePlugin('pdf'),
    renderLayers: () => {},
  });
  // No leaflet map available is an error rather than an empty export.
  assert.throws(() => mapExporter.exportImage({ type: 'png' }, () => {}), /Unable to Export/);
}

/* ============================================================ imageStore */

/**
 * `imageStore` reaches the export stack through `createImageLookup` — `getDataUri`, `getSVG` and
 * `getHTMLElement` are exactly what `svgTextAndImages` and `pdfExportPlugin` are handed — so the
 * store is exercised here rather than only through the `MISSING_IMAGE_PNG` constant.
 *
 * Placed LAST on purpose: `canvases`, `allElements` and `blobs` are shared append-only logs and the
 * earlier sections index into them from the end, so anything the store creates must come after.
 *
 * Every quantity in these fixtures is distinct from every other — widths differ from heights, no box
 * sits at the origin, the two colours differ, and cache-key sizes are transposes of one another —
 * because the interchangeable-fixture failure mode is what hides swapped arguments.
 */

/** A hand-driven image element. `srcHistory` is what makes the retry ladder observable. */
function fakeImage() {
  const element = {
    srcHistory: [],
    width: 0,
    height: 0,
    naturalWidth: 7,
    onload: null,
    onerror: null,
    _src: '',
    get src() { return this._src; },
    set src(value) { this._src = value; this.srcHistory.push(value); },
  };
  return element;
}

/** A store over hand-driven elements, keeping every element it produced. */
function storeRig({ preferHighRes = false, baseUrl = '', resolveCrossOrigin } = {}) {
  const created = [];
  const factory = () => { const element = fakeImage(); created.push(element); return element; };
  const store = createImageStore(factory, preferHighRes, baseUrl, resolveCrossOrigin);
  return { store, created, last: () => created[created.length - 1] };
}

{
  // The placeholder is embedded and marked loaded up front, so the failure path never itself depends
  // on the network. One shared record, and its element is the first thing the factory produced.
  const { store, created } = storeRig();
  const missing = store.getMissingImage();
  assert.strictEqual(created.length, 1, 'exactly one element before any image is requested');
  assert.strictEqual(missing.im, created[0]);
  assert.strictEqual(missing.im.src, MISSING_IMAGE_PNG);
  assert.strictEqual(missing.src, '', 'keyed by the empty source, which is why forEach appends it');
  assert.strictEqual(missing.isLoaded, true);
  assert.strictEqual(store.getMissingImage(), missing);
  assert.strictEqual(store.isReady(), true, 'a constant: the artifact date-gate is removed');

  // `defaultImageFactory` is the seam that makes the injection above possible.
  const plain = defaultImageFactory();
  assert.strictEqual(plain instanceof globalThis.Image, true);
}

{
  // urlFor: a relative source gets the base prefix, a data URI does NOT — prefixing one corrupts it.
  // The test is `indexOf('data:') === -1`, so a data URI anywhere in the string suppresses the base.
  const { store, last } = storeRig({ baseUrl: 'https://cdn/assets/' });
  store.get('node.png');
  assert.deepStrictEqual(last().srcHistory, ['https://cdn/assets/node.png']);
  store.get('data:image/png;base64,QUJD');
  assert.deepStrictEqual(last().srcHistory, ['data:image/png;base64,QUJD']);

  // `get` IS the cache: a second request for the same source returns the SAME record and creates no
  // second element. That deduplication is what stops a chart with 500 nodes fetching one icon 500
  // times, and nothing else in the suite would notice its absence — every other assertion holds just
  // as well for a freshly loaded duplicate.
  const before = store.get('node.png');
  const elements = last();
  assert.strictEqual(store.get('node.png'), before);
  assert.strictEqual(last(), elements, 'no second element');
  assert.strictEqual(store.has('node.png'), true);
  assert.strictEqual(store.has('absent.png'), false, '`has` does not load');
}

{
  // High resolution needs BOTH the caller's request and a display that warrants it. With
  // devicePixelRatio at 1 and preferHighRes false, a caller asking for @2x does not get it.
  const plain = storeRig();
  plain.store.get('node.png', true);
  assert.deepStrictEqual(plain.last().srcHistory, ['node.png']);

  // preferHighRes alone satisfies the density half. `highResSourceFor` drops the last four
  // characters, so the extension is replaced rather than appended.
  const preferred = storeRig({ preferHighRes: true });
  const record = preferred.store.get('node.png', true);
  assert.strictEqual(record.isHiRes, true);
  assert.deepStrictEqual(preferred.last().srcHistory, ['node@2x.png']);

  // ...but the caller's own flag is still required: preferHighRes does not force @2x on everything.
  preferred.store.get('other.png', false);
  assert.deepStrictEqual(preferred.last().srcHistory, ['other.png']);

  // The density threshold is 1.5 and the comparison is `>=`, so 1.5 qualifies and 1.4 does not.
  // Both sides of the boundary are pinned because an off-by-one here is invisible at ratio 1 or 2.
  window.devicePixelRatio = 1.5;
  const atThreshold = storeRig();
  assert.strictEqual(atThreshold.store.get('a.png', true).isHiRes, true);
  window.devicePixelRatio = 1.4;
  const belowThreshold = storeRig();
  assert.strictEqual(belowThreshold.store.get('a.png', true).isHiRes, false);
  window.devicePixelRatio = 1;
}

{
  // A successful load records the ELEMENT's dimensions on the record. 41x17: width and height are
  // different primes, so transposing them is visible.
  const { store, last } = storeRig();
  const record = store.get('node.png');
  assert.strictEqual(record.isLoaded, false);
  assert.strictEqual(store.hasPendingImages(), true);
  const element = last();
  element.width = 41;
  element.height = 17;
  element.onload();
  assert.strictEqual(record.isLoaded, true);
  assert.strictEqual(record.width, 41);
  assert.strictEqual(record.height, 17);
  assert.deepStrictEqual([element.width, element.height], [41, 17], 'a standard image is untouched');
  assert.strictEqual(store.hasPendingImages(), false, 'and the pending cache clears itself');
  assert.strictEqual(store.hasUpdatedImages(), true);
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);

  // The taint probe ran, and it probes a 1x1 region — a larger read would be slower and a zero-sized
  // one would not provoke the error it exists to provoke.
  const probe = canvases[canvases.length - 1];
  assert.deepStrictEqual(probe.calls, [
    ['drawImage', element, 0, 0, 1, 1],
    ['getImageData', 0, 0, 1, 1],
  ]);
}

{
  // A high-resolution image reports @2x pixels, so the ELEMENT is halved to give layout the logical
  // size while the RECORD keeps the device size. 48x22 halves to 24x11, all four values distinct.
  const { store, last } = storeRig({ preferHighRes: true });
  const record = store.get('node.png', true);
  const element = last();
  element.width = 48;
  element.height = 22;
  element.onload();
  assert.deepStrictEqual([record.width, record.height], [48, 22], 'the record keeps device pixels');
  assert.deepStrictEqual([element.width, element.height], [24, 11], 'the element is logical');
}

{
  // The error ladder steps down from @2x before giving up: a missing retina variant is not a missing
  // image. The same element is reused, so the retry shows up as a second entry in its src history.
  const { store, last } = storeRig({ preferHighRes: true });
  const record = store.get('node.png', true);
  const element = last();
  element.onerror(new Error('404'));
  assert.deepStrictEqual(element.srcHistory, ['node@2x.png', 'node.png']);
  assert.strictEqual(record.isHiRes, false);
  assert.strictEqual(record.isMissing, false, 'not given up on yet');

  // The second failure is terminal: the placeholder is substituted, the record marked loaded (it will
  // never be more loaded than this), the error kept, and hasControlColour CLEARED so the placeholder
  // is never recoloured.
  record.hasControlColour = true;
  const failure = new Error('gone');
  element.onerror(failure);
  assert.strictEqual(record.isMissing, true);
  assert.strictEqual(record.isLoaded, true);
  assert.strictEqual(record.error, failure);
  assert.strictEqual(record.hasControlColour, false);
  assert.strictEqual(record.im, store.getMissingImage().im);
  assert.strictEqual(record.ci, store.getMissingImage().im);
  assert.strictEqual(record.co, store.getMissingImage().im);
  assert.deepStrictEqual(element.srcHistory, ['node@2x.png', 'node.png'], 'no third attempt');
  // Substituting the placeholder CHANGES the pixels for that source, so it needs a texture rebuild
  // just as a successful load does. Every other flag markMissing sets is asserted above; this one is
  // the only side effect visible outside the record.
  assert.strictEqual(store.hasUpdatedImages(), true);
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false, 'and it is a one-shot notification');
}

{
  // The taint probe's 2D context is CACHED across images — one context for the whole store, because
  // creating a canvas per image would be the expensive part of loading. Counting canvases is the only
  // way to see it: the probe's result is identical either way.
  const { store, last } = storeRig();
  store.get('one.png');
  const beforeFirstProbe = canvases.length;
  last().onload();
  assert.strictEqual(canvases.length, beforeFirstProbe + 1, 'created on first need');
  store.get('two.png');
  last().onload();
  assert.strictEqual(canvases.length, beforeFirstProbe + 1, 'and reused for the next image');

  // ...but a failure DISCARDS it, because a tainted context stays tainted and would then report every
  // subsequent image as unusable. Without this case the `taintProbeContext = null` line is invisible.
  canvasReadThrows = true;
  store.get('three.png');
  last().onload();
  canvasReadThrows = false;
  const beforeRebuild = canvases.length;
  store.get('four.png');
  last().onload();
  assert.strictEqual(canvases.length, beforeRebuild + 1, 'a fresh context after a failed probe');
}

{
  // A load that arrives for a deleted record is ignored — the request was in flight when the record
  // went, and writing to it would resurrect an entry the caller removed.
  const { store, last } = storeRig();
  const record = store.get('node.png');
  const element = last();
  assert.strictEqual(store.delete('node.png'), true);
  assert.strictEqual(store.delete('node.png'), false, 'and reports it was already gone');
  element.width = 33;
  element.onload();
  assert.strictEqual(record.isLoaded, false, 'nothing written back');
  assert.strictEqual(record.width, 64, 'still the placeholder size');

  // Deleting an UNLOADED record does not set the deletion flag — it changed no texture.
  assert.strictEqual(store.hasUpdatedImages(), false);

  // Deleting a LOADED one does, even though it changed no source. That is exactly why the flag is
  // separate from the changed-source set.
  store.get('other.png');
  last().onload();
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
  store.delete('other.png');
  assert.strictEqual(store.hasUpdatedImages(), true);
  // And `imagesUpdated` clears the deletion flag as well as the changed-source set. Clearing only the
  // set would leave every later frame believing the textures were still stale.
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
}

{
  // The CORS retry: an image can load and still be unusable, so the taint probe provokes the read.
  // A FRESH element is required, because crossOrigin has to be set before the request begins.
  canvasReadThrows = true;
  const { store, created, last } = storeRig({ baseUrl: 'https://cdn/' });
  const record = store.get('node.png');
  const first = last();
  assert.strictEqual(created.length, 2);
  first.onload();
  assert.strictEqual(created.length, 3, 'a new element, not the tainted one');
  assert.strictEqual(record.isCors, true);
  assert.notStrictEqual(record.im, first);
  assert.strictEqual(record.im.crossOrigin, 'anonymous', 'the default policy');
  assert.deepStrictEqual(record.im.srcHistory, ['https://cdn/node.png'], 'and it is re-requested');
  assert.strictEqual(record.isMissing, false);

  // Only ONE retry: a second taint means the server genuinely will not permit it, so the placeholder
  // is substituted rather than a third element created.
  const second = record.im;
  second.onload();
  assert.strictEqual(created.length, 3, 'no further element');
  assert.strictEqual(record.isMissing, true);
  assert.strictEqual(record.im, store.getMissingImage().im);
  canvasReadThrows = false;
}

{
  // The resolver is consulted with the RESOLVED url and only a string reply is honoured — anything
  // else leaves the 'anonymous' default in place rather than setting crossOrigin to a non-string.
  canvasReadThrows = true;
  const seen = [];
  const stringRig = storeRig({
    baseUrl: 'https://cdn/', resolveCrossOrigin: url => { seen.push(url); return 'use-credentials'; },
  });
  const stringRecord = stringRig.store.get('node.png');
  stringRig.last().onload();
  assert.deepStrictEqual(seen, ['https://cdn/node.png']);
  assert.strictEqual(stringRecord.im.crossOrigin, 'use-credentials');

  const nonStringRig = storeRig({ resolveCrossOrigin: () => 42 });
  const nonStringRecord = nonStringRig.store.get('node.png');
  nonStringRig.last().onload();
  assert.strictEqual(nonStringRecord.im.crossOrigin, 'anonymous');

  // A data URI never reaches the resolver: there is no origin to negotiate. The guard compares the
  // first eleven characters against 'data:image/'.
  const skipped = [];
  const dataRig = storeRig({ resolveCrossOrigin: url => { skipped.push(url); return 'anonymous'; } });
  dataRig.store.get('data:image/png;base64,QUJD');
  dataRig.last().onload();
  assert.deepStrictEqual(skipped, [], 'the resolver was not consulted for a data URI');

  // A throwing resolver is rethrown ASYNCHRONOUSLY, so it surfaces as an unhandled error instead of
  // derailing the ladder. The retry still completes.
  const throwingRig = storeRig({ resolveCrossOrigin: () => { throw new Error('policy boom'); } });
  const throwingRecord = throwingRig.store.get('node.png');
  throwingRig.last().onload();
  assert.strictEqual(throwingRecord.isCors, true, 'the ladder carried on');
  assert.strictEqual(throwingRecord.im.crossOrigin, 'anonymous');
  assert.strictEqual(timers.length, 1, 'the rethrow was deferred, not swallowed');
  assert.throws(() => timers.shift()(), /policy boom/);
  canvasReadThrows = false;
}

{
  // An image that did not decode is rejected before the probe is even attempted: naturalWidth 0 after
  // load is the browser's only signal, and probing a non-decoded image says nothing.
  const { store, last } = storeRig();
  const record = store.get('broken.png');
  const element = last();
  element.naturalWidth = 0;
  element.onload();
  assert.strictEqual(record.isCors, true, 'a decode failure enters the CORS rung too');
  record.im.naturalWidth = 0;
  record.im.onload();
  assert.strictEqual(record.isMissing, true);
  assert.strictEqual(record.error.message, 'Invalid Image');
}

{
  // getDataUri: a source that is already a data URI is returned unchanged; re-rasterising it would
  // only lose quality. The prefix test is the first eleven characters.
  const { store, last } = storeRig();
  assert.strictEqual(store.getDataUri('data:image/gif;base64,R0lG'), 'data:image/gif;base64,R0lG');
  assert.strictEqual(store.has('data:image/gif;base64,R0lG'), false, 'and no record is created');

  // Null while still loading, which the exporters treat as "omit it".
  assert.strictEqual(store.getDataUri('node.png', 30, 12), null);

  const element = last();
  element.width = 25;
  element.height = 9;
  element.onload();
  const record = store.get('node.png');

  // The cache key is `WIDTHxHEIGHT`, and the two requests below are TRANSPOSES of one another. A key
  // built from one dimension, or from the pair in the other order, would collide and return the first
  // answer for the second request.
  assert.strictEqual(store.getDataUri('node.png', 30, 12), 'data:image/png;base64,CANVAS30x12');
  assert.strictEqual(store.getDataUri('node.png', 12, 30), 'data:image/png;base64,CANVAS12x30');
  // Same width, different height — the pair that COLLIDES if the key is built from one dimension.
  assert.strictEqual(store.getDataUri('node.png', 30, 40), 'data:image/png;base64,CANVAS30x40');
  // And a pair whose digits concatenate identically (1|23 and 12|3), which is what the `x` separator
  // is there to keep apart.
  assert.strictEqual(store.getDataUri('node.png', 1, 23), 'data:image/png;base64,CANVAS1x23');
  assert.strictEqual(store.getDataUri('node.png', 12, 3), 'data:image/png;base64,CANVAS12x3');
  // Omitted dimensions fall back to the ELEMENT's size, not the record's — and the element's are
  // 25x9, distinct from every size requested above.
  assert.strictEqual(store.getDataUri('node.png'), 'data:image/png;base64,CANVAS25x9');

  // Cached: a repeat request rasterises nothing new. The canvas log is the evidence.
  const before = canvases.length;
  assert.strictEqual(store.getDataUri('node.png', 30, 12), 'data:image/png;base64,CANVAS30x12');
  assert.strictEqual(canvases.length, before, 'served from the per-size cache');

  // A failed rasterisation is NOT cached, so a later attempt can succeed.
  canvasContextAvailable = false;
  assert.strictEqual(store.getDataUri('node.png', 8, 6), null);
  // A second failure at a size that is never retried, so the absence of the entry is what is checked
  // rather than its later replacement.
  assert.strictEqual(store.getDataUri('node.png', 9, 4), null);
  canvasContextAvailable = true;
  assert.strictEqual(store.getDataUri('node.png', 8, 6), 'data:image/png;base64,CANVAS8x6');

  // An UNKNOWN source is loaded on the spot, and the two size arguments double as the load flags:
  // `Boolean(width)` becomes the high-resolution request and `Boolean(height)` the asset flag. With a
  // width and no height, that asymmetry is what distinguishes them.
  // The cache map itself, which `get` hands out on the record. Its KEY NAMES are part of what the
  // store exposes, and it holds no null values — a null result must leave no entry at all. A
  // differential sweep of 20,000 requests over a colliding size alphabet was what showed these two
  // properties to be observable: a transposed key and a cached failure both survive every assertion
  // that looks only at returned values.
  assert.deepStrictEqual(
    Object.keys(record.uri).sort(),
    ['12x3', '12x30', '1x23', '25x9', '30x12', '30x40', '8x6'],
  );
  assert.strictEqual(Object.values(record.uri).some(value => !value), false, 'no null entries');
  assert.strictEqual('9x4' in record.uri, false, 'the failure at 9x4 left no entry behind');

  const hiRes = storeRig({ preferHighRes: true });
  assert.strictEqual(hiRes.store.getDataUri('fresh.png', 16), null, 'created unloaded');
  assert.strictEqual(hiRes.store.get('fresh.png').isHiRes, true, 'the width became wantHighRes');
  assert.strictEqual(hiRes.store.get('fresh.png').isAsset, false, 'the absent height became isAsset');
  assert.deepStrictEqual(hiRes.last().srcHistory, ['fresh@2x.png']);
}

{
  // createImageLookup is the narrow read-only view the exporters get. It returns ELEMENTS, and null
  // while unloaded — a record would be useless to a caller that wants something to draw.
  const { store, last } = storeRig();
  // The recolourer holds its reference and target colours as state, so a control colour must be set
  // before any 'co' variant is asked for; `colouriseImage` reads them per pixel.
  store.resetControlColour('rgb(0, 128, 0)');
  const lookup = store.createImageLookup();
  assert.deepStrictEqual(
    Object.keys(lookup).sort(),
    ['getDataUri', 'getHTMLElement', 'getMissingImage', 'getSVG'],
  );
  assert.strictEqual(lookup.getHTMLElement('node.png'), null, 'not loaded yet');
  const element = last();
  element.width = 21;
  element.height = 13;
  element.onload();
  assert.strictEqual(lookup.getHTMLElement('node.png'), element, 'the default variant is `im`');

  // 'co' recolours and 'ci' cuts out, and each is a DIFFERENT canvas from the element and from each
  // other — returning `im` for either would look right in any single-variant fixture.
  const recoloured = lookup.getHTMLElement('node.png', 'co');
  const cutout = lookup.getHTMLElement('node.png', 'ci');
  assert.notStrictEqual(recoloured, element);
  assert.notStrictEqual(cutout, element);
  assert.notStrictEqual(recoloured, cutout);
  // The recoloured copy is drawn at the RECORD's size and the cutout at the element's shorter side,
  // so the two are distinguishable by shape alone.
  assert.deepStrictEqual([recoloured.width, recoloured.height], [21, 13]);
  assert.deepStrictEqual([cutout.width, cutout.height], [13, 13], 'square, at min(21, 13)');

  assert.strictEqual(lookup.getSVG('node.png'), null, 'no markup was fetched for a png');
  assert.strictEqual(lookup.getMissingImage(), store.getMissingImage());
  assert.strictEqual(lookup.getDataUri('node.png', 30, 12), 'data:image/png;base64,CANVAS30x12');
}

{
  // getCutoutImage / getControlColourImage flag the record even before it loads, so the derived copy
  // is prepared when the pixels arrive rather than being forgotten.
  const { store, last } = storeRig();
  store.resetControlColour('rgb(0, 128, 0)');
  const cutoutRecord = store.getCutoutImage('face.png');
  assert.strictEqual(cutoutRecord.hasCutout, true);
  assert.strictEqual(cutoutRecord.ci, null, 'nothing to cut out of yet');
  assert.strictEqual(store.getCutoutImage('face.png'), cutoutRecord, 'and it is cached');
  const faceElement = last();
  faceElement.width = 30;
  faceElement.height = 18;
  faceElement.onload();
  assert.notStrictEqual(cutoutRecord.ci, null, 'the flag was honoured on load');
  assert.deepStrictEqual([cutoutRecord.ci.width, cutoutRecord.ci.height], [18, 18]);
  // Asking again does NOT re-cut: the whole point of clipping at load time is that it happens once.
  const firstCutout = cutoutRecord.ci;
  assert.strictEqual(store.getCutoutImage('face.png').ci, firstCutout, 'the existing cutout is kept');

  const colourRecord = store.getControlColourImage('badge.png');
  assert.strictEqual(colourRecord.hasControlColour, true);
  assert.strictEqual(colourRecord.co, null);
  const badgeElement = last();
  badgeElement.width = 26;
  badgeElement.height = 14;
  badgeElement.onload();
  assert.deepStrictEqual([colourRecord.co.width, colourRecord.co.height], [26, 14]);

  // Asking for a variant of an ALREADY loaded record produces it immediately and marks the source
  // changed, since the renderer must pick the new canvas up.
  store.imagesUpdated();
  const plain = store.get('plain.png');
  last().width = 20;
  last().height = 12;
  last().onload();
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
  store.getControlColourImage('plain.png');
  assert.notStrictEqual(plain.co, null);
  assert.strictEqual(store.hasUpdatedImages(), true, 'a new derived canvas is a texture change');

  // resetControlColour returns the RESOLVED colour as channels and re-colourises every flagged,
  // loaded record — a chart that changes its control colour must not keep the old canvases.
  const previousCo = plain.co;
  // The resolved colour is the target's hue and saturation at the REFERENCE's lightness, as channels
  // rather than a CSS string. Light and dark mode resolve the same request differently, because the
  // reference colour differs — so the exact channels pin which mode was used.
  const resolved = store.resetControlColour('rgb(0, 128, 0)');
  assert.deepStrictEqual(resolved, [0, 239, 0], 'light mode');
  assert.deepStrictEqual(store.resetControlColour('rgb(0, 128, 0)', true), [189, 255, 189], 'dark mode');
  assert.notStrictEqual(plain.co, previousCo, 'recolourised, not left alone');
  assert.strictEqual(cutoutRecord.co, null, 'a record with no control colour is skipped');
}

{
  // forEach visits the records in insertion order and the PLACEHOLDER LAST. The placeholder is
  // included deliberately: it occupies atlas space like any other image.
  const { store, last } = storeRig();
  store.get('first.png');
  store.get('second.png');
  store.get('third.png');
  const seen = [];
  store.forEach(record => seen.push(record.src));
  assert.deepStrictEqual(seen, ['first.png', 'second.png', 'third.png', '']);

  // Three sources, distinct, so an off-by-one in the walk shows up as a missing or duplicated entry.
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
  store.resetUpdatedImages();
  assert.strictEqual(store.hasUpdatedImages(), true, 'a full reset marks everything changed');
  last().onload();
}

{
  // hasPendingImages counts loaded records against the map size, and clears its own "possibly" flag
  // once everything has arrived. Two images in flight: the first arrival must NOT release the wait.
  const { store, created } = storeRig();
  let ran = 0;
  store.invokeWhenImagesHaveLoaded(() => { ran += 1; });
  assert.strictEqual(ran, 1, 'nothing loading, so the fast path runs it synchronously');

  store.get('a.png');
  store.get('b.png');
  store.invokeWhenImagesHaveLoaded(() => { ran += 1; });
  assert.strictEqual(ran, 1, 'deferred while two are in flight');
  created[created.length - 2].onload();
  assert.strictEqual(store.hasPendingImages(), true, 'one still pending');
  assert.strictEqual(ran, 1);
  created[created.length - 1].onload();
  assert.strictEqual(ran, 2, 'released once the last one lands');
  assert.strictEqual(store.hasPendingImages(), false);

  // waitForImages is the external wait and POLLS, so a caller that arrives mid-load is not tied to
  // the callback queue. Nothing pending means it runs synchronously and schedules no timer.
  assert.strictEqual(timers.length, 0);
  let waited = 0;
  store.waitForImages(() => { waited += 1; });
  assert.strictEqual(waited, 1);
  assert.strictEqual(timers.length, 0, 'no timer left behind');

  store.get('c.png');
  store.waitForImages(() => { waited += 1; });
  assert.strictEqual(waited, 1, 'polling, not waiting on the queue');
  assert.strictEqual(timers.length, 1);
  timers.shift()();
  assert.strictEqual(waited, 1, 'still pending, so it re-polls');
  assert.strictEqual(timers.length, 1, 'exactly one poll in flight at a time');
  created[created.length - 1].onload();
  timers.shift()();
  assert.strictEqual(waited, 2, 'the first poll after the image lands runs the callback');
  assert.strictEqual(timers.length, 0, 'and stops polling');
}

{
  // An emoji record is synthesised from a canvas and marked loaded at once, so the atlas packer needs
  // no special case. Cached by its text, and the glyph is rasterised exactly once.
  const { store } = storeRig();
  let renders = 0;
  const render = text => { renders += 1; return { width: 36 + text.length, height: 22 }; };
  const record = store.getEmojiImage('\u{1f600}', render);
  assert.strictEqual(record.isEmoji, true);
  assert.strictEqual(record.isLoaded, true);
  assert.strictEqual(record.src, '\u{1f600}');
  assert.deepStrictEqual([record.width, record.height], [38, 22]);
  assert.strictEqual(record.im.width, 38, 'the canvas stands in for the element');
  assert.strictEqual(store.getEmojiImage('\u{1f600}', render), record);
  assert.strictEqual(renders, 1);
  assert.strictEqual(store.hasUpdatedImages(), true, 'and it is a texture change');
}

{
  // loadSvg, data-URI path. An SVG is fetched as a DOCUMENT rather than an image so its markup can be
  // inlined and recoloured; the parsed element is kept on the record as `rawSvg` and re-served to the
  // element as a blob URL.
  const requestsBefore = requests.length;
  const { store, last } = storeRig();
  const source = 'data:image/svg+xml,<svg id="inline"></svg>';
  const record = store.get(source);
  // A successful parse RETURNS. Without that return the same record would also be fetched over XHR,
  // which is a wasted request against a url that is not one.
  assert.strictEqual(requests.length, requestsBefore, 'no XHR once the markup is in hand');
  assert.strictEqual(record.isSVG, true);
  assert.strictEqual(record.rawSvg instanceof globalThis.SVGElement, true);
  // The markup is isolated by splitting on the URI's OWN declared subtype, so the split point tracks
  // the source rather than being a fixed prefix length.
  assert.strictEqual(
    record.rawSvg.getAttribute('data-parsed'),
    'image/svg+xml|<svg id="inline"></svg>',
  );
  const blob = blobs[blobs.length - 1];
  assert.deepStrictEqual(blob.type, 'image/svg+xml');
  assert.strictEqual(last().src, `blob:${blobs.indexOf(blob)}`);
  assert.strictEqual(store.createImageLookup().getSVG(source), record.rawSvg);

  // If the blob cannot be rendered, the ORIGINAL url is loaded directly — treating the SVG as an
  // ordinary image beats failing.
  last().onerror();
  assert.strictEqual(last().srcHistory[last().srcHistory.length - 1], source);
}

{
  // A data URI that does not parse as SVG falls THROUGH to the XHR path rather than returning. That
  // fall-through is the difference between a recoverable and an unrecoverable malformed source.
  const before = requests.length;
  const { store } = storeRig();
  store.get('data:image/svg+xml,<notsvg></notsvg>');
  assert.strictEqual(requests.length, before + 1, 'the XHR path was reached');
  requests.length = before;
}

{
  // loadSvg, remote path: a GET for the base-prefixed url, asking for a document.
  const before = requests.length;
  const { store, last } = storeRig({ baseUrl: 'https://cdn/' });
  const record = store.get('shape.svg');
  const request = requests[before];
  assert.strictEqual(request.method, 'GET');
  assert.strictEqual(request.url, 'https://cdn/shape.svg');
  assert.strictEqual(request.responseType, 'document');
  assert.strictEqual(request.mimeType, 'image/svg+xml');
  assert.strictEqual(request.sent, true);
  assert.deepStrictEqual(last().srcHistory, [], 'no image request was made in parallel');

  // The document's FIRST CHILD is taken, not the document itself — the response is a document node
  // and inlining that would nest a second root.
  const documentRoot = new StubElement('#document', null);
  const svg = new StubElement('svg', SVG_NAMESPACE_LITERAL);
  documentRoot.children = [svg];
  request.finish(documentRoot);
  assert.strictEqual(record.rawSvg, svg);
  assert.strictEqual(last().srcHistory.length, 1, 're-served as a blob url');
  assert.ok(last().src.startsWith('blob:'));
  requests.length = before;
}

{
  // A non-200, or a missing response, is not usable markup — the source is loaded as an ordinary
  // image instead. All three conditions are ANDed, so each one alone must be enough to fall back.
  // A 404 that nonetheless carries a parseable body — an error page, typically. Only the status test
  // rejects it, so the response must be present or the response test would take the credit.
  const notFound = storeRig();
  const notFoundRecord = notFound.store.get('a.svg');
  const notFoundRequest = requests[requests.length - 1];
  notFoundRequest.status = 404;
  notFoundRequest.finish({ children: [new StubElement('svg', SVG_NAMESPACE_LITERAL)] });
  assert.strictEqual(notFoundRecord.rawSvg, undefined, 'an error page is not markup');
  assert.deepStrictEqual(notFound.last().srcHistory, ['a.svg']);

  const empty = storeRig();
  const emptyRecord = empty.store.get('b.svg');
  const emptyRequest = requests[requests.length - 1];
  emptyRequest.finish(null);
  assert.strictEqual(emptyRecord.rawSvg, undefined);
  assert.deepStrictEqual(empty.last().srcHistory, ['b.svg']);

  const stale = storeRig();
  stale.store.get('c.svg');
  const staleRequest = requests[requests.length - 1];
  staleRequest.readyState = 3;
  staleRequest.finish({ children: [new StubElement('svg', SVG_NAMESPACE_LITERAL)] });
  assert.deepStrictEqual(stale.last().srcHistory, ['c.svg'], 'an incomplete request is not usable');

  // A transport error does the same.
  const failed = storeRig();
  failed.store.get('d.svg');
  requests[requests.length - 1].onerror();
  assert.deepStrictEqual(failed.last().srcHistory, ['d.svg']);
  requests.length = 0;
}

{
  // The no-DOM shortcut: with no `window`, or under JSDOM, an SVG is loaded as an ordinary image
  // because there is nothing to parse markup with. The rest of the suite runs with a window and
  // without `isJSDOM` precisely so the parsing paths above are reachable, which leaves this branch
  // untested unless the flag is set deliberately — and the two halves of the condition are ORed, so
  // either one alone must take the shortcut.
  const requestsBefore = requests.length;
  window.isJSDOM = true;
  const { store, last } = storeRig();
  const record = store.get('shape.svg');
  assert.strictEqual(record.isSVG, true);
  assert.strictEqual(requests.length, requestsBefore, 'no markup fetch under JSDOM');
  assert.deepStrictEqual(last().srcHistory, ['shape.svg'], 'loaded as a plain image');
  assert.strictEqual(record.rawSvg, undefined);
  delete window.isJSDOM;
}

{
  // destroy drops every record and every waiting callback, so a destroyed chart cannot be called back
  // into by a late arrival.
  const { store, last } = storeRig();
  store.get('a.png');
  let ran = false;
  store.invokeWhenImagesHaveLoaded(() => { ran = true; });
  store.destroy();
  assert.strictEqual(store.has('a.png'), false);
  last().onload();
  assert.strictEqual(ran, false);
  assert.strictEqual(timers.length, 0, 'and nothing is left scheduled');
}


/* ====================================================== mutation hardening: exportView */

{
  // The extents branch: the centre it computes is only observable through the final pan, so pin the pan
  // with an ASYMMETRIC, off-origin, differently-signed extents box. The old suite asserted the pan only
  // for the fall-back branch, where both deltas are -0 and every axis mix-up is invisible.
  let fixture = exportViewFixture();
  let result = createExportView(
    fixture.component, { extents: 'chart' }, undefined, { createView: fixture.createView },
  );
  fixture = exportViewFixture({ extents: { x1: 100, y1: -50, x2: 500, y2: 150 } });
  result = createExportView(fixture.component, { extents: 'chart' }, undefined, { createView: fixture.createView });
  // padding = min(400, 200) / 8 = 25.
  assert.deepStrictEqual(result.exportView.args, [425, 225]);
  // centre = (300, 50); pan = -(centre - half of the export view) on each axis, independently signed.
  assert.deepStrictEqual(result.exportView.pans, [[-87.5, 62.5, false, true]]);
  // The live settings are applied WITHOUT the animate flag, before the zoom and size are overwritten.
  assert.deepStrictEqual(result.exportView.settingsApplied, [{ zoom: 1 }, false]);

  // fitTo with a NON-SQUARE target, both orientations. The old fixture only ever fitted 800x600 into a
  // square 400x400, where targetRatio is 1 and `height = width / ratio` and `height = width * ratio`
  // give the same answer.
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { width: 400, height: 200 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [1200, 600], 'wider target: the WIDTH grows');
  assert.strictEqual(result.scale, 400 / 1200);
  fixture = exportViewFixture();
  result = createExportView(fixture.component, { fitTo: { width: 200, height: 400 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [800, 1600], 'taller target: the HEIGHT grows');
  assert.strictEqual(result.scale, 0.25);

  // The aspect comparison is `>`, so an EXACTLY matching aspect takes the else branch. The two branches
  // are not float-identical: pick numbers where they differ in the last bit and pin which one ran.
  fixture = exportViewFixture({ viewWidth: 900, viewHeight: 700 });
  result = createExportView(fixture.component, { fitTo: { width: 9, height: 7 } }, undefined, { createView: fixture.createView });
  assert.deepStrictEqual(result.exportView.args, [900.0000000000001, 700]);
  // And the fitted scale is the MINIMUM of the two, which after the growth differ in the last bit too.
  assert.strictEqual(result.scale, 0.009999999999999998);

  // The 1px floor is the MAXIMUM of the two reciprocals, so one sub-pixel axis is enough. The old
  // fixture made both axes 0.5, where max and min agree.
  fixture = exportViewFixture({ viewWidth: 0.5, viewHeight: 4 });
  result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 2);
  assert.deepStrictEqual(result.sizeWarnings, [{
    type: 'size', msg: 'One or both dimensions are less than 1px: image will be scaled up.',
  }]);
  // Landing exactly ON the floor is not below it: a 1x1 view is scale 1 with no warning.
  fixture = exportViewFixture({ viewWidth: 1, viewHeight: 1 });
  result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.strictEqual(result.scale, 1);
  assert.deepStrictEqual(result.sizeWarnings, []);

  // The page cap is the MINIMUM of the two page ratios; the old fixture used 80x60 against 800x600,
  // where both ratios are 0.1.
  fixture = exportViewFixture();
  result = createExportView(
    fixture.component, {}, { availablePage: { width: 80, height: 300 } }, { createView: fixture.createView },
  );
  assert.strictEqual(result.scale, 0.1);
  // And the cap only applies when it is STRICTLY tighter: a page exactly the size of the image neither
  // rescales nor warns.
  fixture = exportViewFixture();
  result = createExportView(
    fixture.component, {}, { availablePage: { width: 800, height: 600 } }, { createView: fixture.createView },
  );
  assert.strictEqual(result.scale, 1);
  assert.deepStrictEqual(result.sizeWarnings, []);

  // The reported dimensions in the low-zoom warning are rounded to THREE decimals, on both axes
  // independently.
  fixture = exportViewFixture({ viewWidth: 800.98765, viewHeight: 600.43219, zoom: 0.0001 });
  result = createExportView(fixture.component, {}, undefined, { createView: fixture.createView });
  assert.ok(
    result.sizeWarnings[0].msg.startsWith('Export dimensions (800.988px X 600.432px)'),
    result.sizeWarnings[0].msg,
  );
}

/* ====================================================== mutation hardening: exportOverlays */

{
  const gets = [];
  const imageManager = {
    get: (...args) => { gets.push(args); return { src: args[0] }; },
    waitForImages: callback => callback(),
  };

  // The wrap decision adds BOTH paddings to the measured width. 'ab cd' measures 21 at this font size;
  // 21 + 3 + 4 = 28 overflows a 20.5px box, while subtracting the right padding (20) would not.
  createAttributionImage(20.5, 26, 'ab cd', imageManager, ATTRIBUTION_STYLE);
  const tight = canvases[canvases.length - 1];
  assert.deepStrictEqual(
    tight.calls.filter(call => call[0] === 'fillText'),
    [['fillText', 'ab', 3, 6.5], ['fillText', 'cd', 3, 19.5]],
    'wrapped, because 28 > 20.5',
  );
  // Half a pixel wider than the padded text and it fits on a single line, so the comparison is
  // genuinely at the boundary.
  createAttributionImage(28.5, 26, 'ab cd', imageManager, ATTRIBUTION_STYLE);
  const loose = canvases[canvases.length - 1];
  assert.deepStrictEqual(
    loose.calls,
    [['fillRect', 0, 0, 28.5, 26], ['fillText', 'ab cd', 3, 6.5]],
    'the whole ordered call script, not a bucket of fillTexts',
  );
}

{
  const imageManager = { get: src => ({ src, im: { width: 4, height: 4 } }) };
  const context = document.createElement('canvas').getContext('2d');

  // `bands?.bands` is optional-chained for a reason: a bands object with no bands array adds NO
  // generator. The old suite generated into a target and asserted nothing at all.
  const target = { calls: [], setLayerPath: (...a) => target.calls.push(['setLayerPath', ...a]), setLayer: (...a) => target.calls.push(['setLayer', ...a]), rect: (...a) => target.calls.push(['rect', ...a]), text: (...a) => target.calls.push(['text', ...a]) };
  // `resolveBands` is injected, and the real one fills in defaults — so a banding generator added from
  // an empty bands object would emit real bands. That is how the guard is observed: with a resolver that
  // always produces a band, adding the generator is visible and not adding it is visible.
  const bandView = {
    width: () => 10, height: () => 20, scale: value => value, x: value => value,
    worldToViewDistance: value => value,
  };
  const bundle = createBackgroundExportOverlays(imageManager, { bands: {} }, 1, {
    overlayDependencies: { resolveBands: () => ({ top: true, bands: [{ x: 4, w: 6, c: '#eee' }] }) },
  });
  bundle.overlays.generate(target, context, bandView, null, true);
  assert.deepStrictEqual(target.calls, [['setLayerPath', null]], 'no banding generator was added');

  // With the bands array actually present, the same resolver DOES produce output — so the assertion
  // above is not vacuous.
  const live = createBackgroundExportOverlays(imageManager, { bands: { bands: [] } }, 1, {
    overlayDependencies: { resolveBands: () => ({ top: true, bands: [{ x: 4, w: 6, c: '#eee' }] }) },
  });
  const liveTarget = { calls: [], setLayerPath: (...a) => liveTarget.calls.push(['setLayerPath', ...a]), setLayer: (...a) => liveTarget.calls.push(['setLayer', ...a]), rect: (...a) => liveTarget.calls.push(['rect', ...a]), text: (...a) => liveTarget.calls.push(['text', ...a]) };
  live.overlays.generate(liveTarget, context, bandView, null, true);
  assert.deepStrictEqual(liveTarget.calls.map(call => call[0]), ['setLayerPath', 'setLayer', 'rect']);

  // Same guard in the required overlays: an empty bands object is not copied through.
  const initCalls = [];
  createRequiredExportOverlays(imageManager, { bands: {} }, 1, (...args) => initCalls.push(args));
  assert.deepStrictEqual(initCalls[0][1], {});
}

/* ====================================================== mutation hardening: imageExportPlugin */

{
  // One of the two contexts missing is fatal, whichever one it is — the guard is an OR.
  let created = 0;
  const secondFails = () => {
    created += 1;
    return created === 2 ? null : { globalAlpha: 1, canvas: { width: 1, height: 1 }, drawImage() {} };
  };
  assert.throws(
    () => createImageExportPlugin('png', {}, { createContext: secondFails, primitiveDrawers: {} })
      .load({ width: 1, height: 1 }, [], () => {}),
    { message: EXPORT_ERRORS.CANVAS },
    'a missing BACKDROP is fatal too, not just a missing content context',
  );

  // A context whose canvas never materialised is caught by `commitBackground`'s own guard rather than
  // reaching `drawImage`.
  const canvasless = createImageExportPlugin('png', {}, {
    createContext: () => ({
      globalAlpha: 1,
      canvas: null,
      drawImage() { throw new Error('drawImage must not be reached'); },
    }),
    primitiveDrawers: {},
  });
  let canvaslessRenderer;
  canvasless.load({ width: 1, height: 1, backgroundAlpha: 1 }, [], ready => { canvaslessRenderer = ready; });
  assert.throws(() => canvaslessRenderer.commitBackground(), { message: EXPORT_ERRORS.FAILED });

  // The MIME type follows the format, and the URL comes from the WINDOW-qualified URL object. Both were
  // previously invisible: the suite asserted only that the url started with 'blob:', and window.URL and
  // the bare URL are the same object in the stubs.
  const realWindowUrl = globalThis.window.URL;
  const seenMimeTypes = [];
  globalThis.window.URL = { createObjectURL: blob => `winblob:${blob.mimeType}` };
  const jpegPlugin = createImageExportPlugin('jpeg', {}, {
    createContext: () => ({
      globalAlpha: 1,
      canvas: {
        toBlob: (callback, mimeType) => { seenMimeTypes.push(mimeType); callback({ mimeType }); },
      },
      drawImage() {},
    }),
    primitiveDrawers: {},
  });
  let jpegRenderer;
  const jpegWarnings = [{ type: 'size', msg: 'carried through' }];
  jpegPlugin.load({ width: 2, height: 3 }, jpegWarnings, ready => { jpegRenderer = ready; });
  let jpegResult;
  jpegRenderer.finish(value => { jpegResult = value; });
  assert.deepStrictEqual(seenMimeTypes, ['image/jpeg']);
  assert.deepStrictEqual(jpegResult, { url: 'winblob:image/jpeg', warnings: jpegWarnings });
  globalThis.window.URL = realWindowUrl;
}

/* ====================================================== mutation hardening: svgExportPlugin */

{
  // A bold-only family whose name is NOT five characters long. With 'Arial' the suffix arithmetic
  // happens to work out under an off-by-sign mutation, because `'arial-bold'.slice(5)` is also '-bold'
  // and `.slice(0, 5)` is also 'arial'. 'Roboto' breaks the coincidence.
  const embedded = {};
  embedFonts({ Roboto: [{ src: 'roboto-bold.ttf', weight: 'bold' }] }, [], embedded, () => {});
  requests[0].finish(new Uint8Array([65]).buffer);
  drainTimers();
  assert.deepStrictEqual(Object.keys(embedded).sort(), ['roboto', 'roboto-bold']);
  assert.strictEqual(embedded.roboto, embedded['roboto-bold']);
  requests.length = 0;
}

{
  // Per-load state really is reset, observed through behaviour rather than through absence: a family
  // embedded by the FIRST load must be reported as a fallback by the second, and the gradient counter
  // must restart. Asserting only "no @font-face in the second document" could not see either, because
  // `usedFonts` is reset regardless.
  const plugin = createSvgExportPlugin({ getSVG: () => null }, PRIMITIVE_TYPES);
  const firstWarnings = [];
  let first;
  plugin.load({
    width: 10, height: 20, backgroundAlpha: 1,
    fonts: { Roboto: [{ src: 'data:application/font-woff;charset=utf-8;base64,QUJD' }] },
  }, firstWarnings, ready => { first = ready; });
  const textPrimitive = {
    type: 'text', text: 'x', x: 0, y: 0, size: 9,
    colour: { colour: RED, opacity: 1 }, fontFamily: 'Roboto', isBold: false, textAlign: 'left',
  };
  first.drawPrimitive({ ...textPrimitive });
  first.drawPrimitive({
    type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, strokeWidth: 1,
    strokeStyle: gradient([{ offset: 0, colour: RED, opacity: 1 }]),
  });
  first.finish(() => {});
  assert.deepStrictEqual(firstWarnings, [], 'embedded, so not a fallback');
  assert.ok(blobs[blobs.length - 1].parts[0].indexOf('font-family: roboto;') !== -1);

  const secondWarnings = [];
  let second;
  plugin.load({ width: 10, height: 20, backgroundAlpha: 1 }, secondWarnings, ready => { second = ready; });
  const secondRoot = allElements.filter(element => element.tagName === 'svg').pop();
  second.drawPrimitive({ ...textPrimitive });
  second.drawPrimitive({
    type: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, strokeWidth: 1,
    strokeStyle: gradient([{ offset: 0, colour: BLUE, opacity: 1 }]),
  });
  second.finish(() => {});
  assert.deepStrictEqual(secondWarnings, [{
    type: 'font', fontFamily: 'roboto', msg: FONT_WARNINGS.NOT_EMBEDDED,
  }], 'embeddedFonts was cleared, so roboto now falls back');
  const secondLine = secondRoot.childNodes.filter(child => child.tagName === 'path').pop();
  assert.strictEqual(secondLine.getAttribute('stroke'), 'url(#gradient0)', 'the counter restarted');
  assert.strictEqual(blobs[blobs.length - 1].parts[0].indexOf('@font-face'), -1);
}

{
  // An embedded font that is never DRAWN with emits no rule: the loop runs over `usedFonts`, not over
  // everything that was embedded.
  const plugin = createSvgExportPlugin({ getSVG: () => null }, PRIMITIVE_TYPES);
  let renderer;
  plugin.load({
    width: 4, height: 5, backgroundAlpha: 1,
    fonts: { Roboto: [{ src: 'data:application/font-woff;charset=utf-8;base64,QUJD' }] },
  }, [], ready => { renderer = ready; });
  renderer.finish(() => {});
  assert.strictEqual(blobs[blobs.length - 1].parts[0].indexOf('@font-face'), -1, 'embedded but unused');
}

{
  // Each commit attaches a DISTINCT group: the backdrop is replaced, not re-attached. Two commits with
  // the same group would append the same element twice, which a count-only assertion cannot see.
  const plugin = createSvgExportPlugin({ getSVG: () => null }, PRIMITIVE_TYPES);
  let renderer;
  plugin.load({ width: 7, height: 3, backgroundAlpha: 0.5 }, [], ready => { renderer = ready; });
  const svgRoot = allElements.filter(element => element.tagName === 'svg').pop();
  renderer.drawToBackground();
  renderer.commitBackground();
  renderer.drawToBackground();
  renderer.commitBackground();
  const groups = svgRoot.childNodes.filter(child => child.tagName === 'g');
  assert.strictEqual(groups.length, 2);
  assert.notStrictEqual(groups[0], groups[1], 'a fresh <g>, not the committed one again');
}

{
  // The diagnostic stream's font records are `{type, fontFamily, ...face}` IN THAT ORDER, which is what
  // a consumer diffing two JSON streams compares. A spread that ran first would still deep-equal.
  const plugin = createTestExportPlugin();
  let renderer;
  plugin.load({ backgroundAlpha: 1, fonts: { Arial: [{ src: 'a.woff' }] } }, [], ready => { renderer = ready; });
  renderer.finish(() => {});
  const stream = JSON.parse(blobs[blobs.length - 1].parts[0]);
  assert.deepStrictEqual(Object.keys(stream[0]), ['type', 'fontFamily', 'src']);
}

/* ====================================================== mutation hardening: pdfExportPlugin */

{
  // ASYMMETRIC margins and a cursor away from the origin, so the available page cannot be computed by
  // reading the wrong margin or the wrong axis. The old fixture used 10 on all four sides.
  const lopsided = suppliedDocument({ x: 20, y: 30 });
  lopsided.page = { ...lopsided.page, margins: { left: 7, right: 13, top: 5, bottom: 17 } };
  const state = {};
  assert.deepStrictEqual(
    preparePdfDocument({ doc: lopsided }, state, PdfDocumentStub),
    { availablePage: { width: 500 - 20 - 13, height: 700 - 30 - 17 } },
  );

  // Exactly zero space left is an error, not a zero-sized export: the test is `<= 0`.
  assert.throws(
    () => preparePdfDocument({ doc: suppliedDocument({ x: 490, y: 30 }) }, {}, PdfDocumentStub),
    /No space available on page/,
  );
  assert.throws(
    () => preparePdfDocument({ doc: suppliedDocument({ x: 20, y: 690 }) }, {}, PdfDocumentStub),
    /No space available on page/,
  );
}

{
  const box = { x1: 5, y1: 9, x2: 105, y2: 89 };
  const missing = { src: MISSING_IMAGE_PNG };

  // Rotation is converted radians -> DEGREES. The old suite asserted only that `rotate` was called.
  let doc = createPdfDoc();
  drawImage(doc, {
    ...box, src: { type: 'el', el: { tagName: 'img' } }, specifier: 'ci',
    rotation: { angle: Math.PI / 2, origin: { x: 5, y: 6 } },
  }, { getMissingImage: () => missing }, { svgToPdfAvailable: false, warnings: [] });
  assert.deepStrictEqual(doc.find('rotate'), [['rotate', 90]]);
  assert.deepStrictEqual(doc.find('translate'), [['translate', 5, 6]]);
  // The clip ellipse is centred on the box, whose centre is NOT the origin here.
  assert.deepStrictEqual(doc.find('ellipse'), [['ellipse', 55, 49, 50, 40]]);
  // And the image is placed at (x1, y1), in that order.
  assert.deepStrictEqual(doc.find('image'), [[
    'image', 'data:image/png;base64,CANVAS200x160', 5, 9, { width: 100, height: 80 },
  ]]);

  // `.jpeg` also comes straight from the store — the second arm of the png/jpeg test. (Note `.jpg`
  // does NOT: `imageTypeOf` returns the extension verbatim, so a .jpg goes down the DOM path.)
  const uriCalls = [];
  drawImage(createPdfDoc(), { ...box, src: { type: 'url', url: 'h.jpeg' }, specifier: 'im' }, {
    getDataUri: (...args) => { uriCalls.push(args); return 'data:image/jpeg;base64,H'; },
    getMissingImage: () => missing,
  }, { svgToPdfAvailable: false, warnings: [] });
  assert.deepStrictEqual(uriCalls, [['h.jpeg', 200, 160]]);

  // Exactly at the small-image threshold the shortest side takes the NORMAL multiple, and the two
  // formulas agree there by construction (128 / 64 === 2).
  uriCalls.length = 0;
  drawImage(createPdfDoc(), { x1: 0, y1: 0, x2: 128, y2: 64, src: { type: 'url', url: 'i.png' }, specifier: 'im' }, {
    getDataUri: (...args) => { uriCalls.push(args); return 'x'; }, getMissingImage: () => missing,
  }, { svgToPdfAvailable: false, warnings: [] });
  assert.deepStrictEqual(uriCalls, [['i.png', 256, 128]]);

  // The vector path tests the WHOLE extension, not its first two letters: `.svs` is not an SVG.
  const svgCalls = [];
  const markup = new StubElement('svg', SVG_NAMESPACE);
  markup.appendChild(new StubElement('rect', SVG_NAMESPACE));
  doc = createPdfDoc();
  drawImage(doc, { ...box, src: { type: 'url', url: 'j.svs' }, specifier: 'im' }, {
    getSVG: () => markup,
    getHTMLElement: () => ({ tagName: 'img' }),
    getMissingImage: () => missing,
  }, { svgToPdfAvailable: true, svgToPdf: (...args) => svgCalls.push(args), warnings: [] });
  assert.deepStrictEqual(svgCalls, [], 'svs is not svg');
  assert.strictEqual(doc.find('image').length, 1);

  // With the converter absent, an SVG rasterises with NO warning — the missing-dependency warning is
  // raised once at load time, not per image.
  doc = createPdfDoc();
  const quietWarnings = [];
  drawImage(doc, { ...box, src: { type: 'url', url: 'k.svg' }, specifier: 'im' }, {
    getSVG: () => markup,
    getHTMLElement: () => ({ tagName: 'img' }),
    getMissingImage: () => missing,
  }, { svgToPdfAvailable: false, warnings: quietWarnings });
  assert.deepStrictEqual(quietWarnings, []);
  assert.strictEqual(doc.find('image').length, 1);

  // The clone handed to the converter is DEEP: a shallow one would drop the whole picture.
  svgCalls.length = 0;
  drawImage(createPdfDoc(), { ...box, src: { type: 'url', url: 'l.svg' }, specifier: 'im' }, {
    getSVG: () => markup, getMissingImage: () => missing,
  }, { svgToPdfAvailable: true, svgToPdf: (...args) => svgCalls.push(args), warnings: [] });
  assert.strictEqual(svgCalls[0][1].childNodes.length, 1, 'the clone kept its children');
  assert.notStrictEqual(svgCalls[0][1].childNodes[0], markup.childNodes[0]);
}

{
  // The load-time script for a document we own, as an ORDERED log: heading, a moveDown, then the
  // translate/clip pair. The old suite read `doc.find(name)` per call kind, which cannot see a missing
  // `moveDown` or a reordering.
  const plugin = createPdfExportPlugin({}, PRIMITIVE_TYPES, {
    PdfDocumentClass: PdfDocumentStub,
    svgToPdf: () => {},
    primitiveDrawers: { circle: doc => doc.addContent('DRAW') },
  });
  plugin.initialize({ doc: { size: 'A4' } });
  const doc = lastConstructed;
  doc.calls.length = 0;

  let renderer;
  plugin.load({ width: 200, height: 100, backgroundAlpha: 0.5, heading: 'H' }, [], ready => { renderer = ready; });
  assert.deepStrictEqual(doc.names(), ['fontSize', 'text', 'moveDown', 'translate', 'rect', 'clip']);

  // Each primitive: save, DRAW, restore — in that order. A save/restore pair around nothing, with the
  // drawer outside it, produces the same three call kinds.
  doc.calls.length = 0;
  renderer.drawPrimitive({ type: 'circle' });
  assert.deepStrictEqual(doc.calls, [['save'], ['addContent', 'DRAW'], ['restore']]);

  // The transparency group's BBox is the chart's box, width THEN height.
  doc.refs.length = 0;
  renderer.drawToBackground();
  const bboxes = doc.refs.filter(reference => reference.data.BBox).map(reference => reference.data.BBox);
  assert.deepStrictEqual(bboxes, [[0, 0, 200, 100]]);
}

{
  // Fonts defer onReady: the renderer must not be handed out until the faces are registered, or the
  // text drawers would consult an empty table.
  const plugin = createPdfExportPlugin({}, PRIMITIVE_TYPES, {
    PdfDocumentClass: PdfDocumentStub, svgToPdf: () => {}, primitiveDrawers: {},
  });
  plugin.initialize({ doc: { size: 'A4' } });
  const doc = lastConstructed;
  let renderer;
  plugin.load({
    width: 10, height: 10, backgroundAlpha: 1, fonts: { 'sans-serif': [{ src: 'body.woff' }] },
  }, [], ready => { renderer = ready; });
  assert.strictEqual(renderer, undefined, 'onReady waits for the fonts');
  requests[0].finish(new Uint8Array([1, 2]).buffer);
  drainTimers();
  assert.ok(renderer);
  assert.deepStrictEqual(doc.find('registerFont').map(call => call[1]), ['sans-serif']);
  requests.length = 0;
}

/* ====================================================== mutation hardening: imageExporter */

{
  // The overlay scale is `max(exportScale, min(widthRatio, heightRatio))`, and none of its three
  // decisions was observable before: the old fixture exported a view the same size as the live one, so
  // every ratio and the scale were all 1. Chart extents WIDER than the view make them all differ:
  // 1675/800 = 2.09375, 675/600 = 1.125, scale = 1.
  //
  // It is read back through the overlay manager the exporter builds: `deviceScale` multiplies a
  // watermark's font size, so `getWatermarkSize` reports the scale the manager was constructed with.
  const probeContext = document.createElement('canvas').getContext('2d');
  let observedScale;
  const order = [];
  const drawnPrimitives = [];
  const loadedRequests = [];

  const makePlugin = (name, setup) => ({
    pluginType: 'export-image',
    name,
    ...(setup ? { initialize: options => { order.push(`initialize:${name}`); return setup; } } : {}),
    load(request, warnings, onReady) {
      loadedRequests.push({ request, warnings });
      order.push(`load:${name}`);
      onReady({
        drawPrimitive: primitive => drawnPrimitives.push(primitive),
        drawToBackground: () => order.push('toBackground'),
        drawToForeground: () => order.push('toForeground'),
        commitBackground: () => order.push('commitBackground'),
        finish: onComplete => { order.push('finish'); onComplete({ url: 'blob:done', warnings }); },
      });
    },
  });

  const chartOptions = { backgroundAlpha: 0.5, backColour: 'rgb(1,2,3)' };
  const fixture = exportViewFixture({ extents: { x1: 0, y1: 0, x2: 1600, y2: 600 } });
  const component = {
    ...fixture.component,
    imageManager: {
      createImageLookup: () => ({ LOOKUP: true }),
      get: src => ({ src, im: { width: 1, height: 1 } }),
      waitForImages: callback => callback(),
    },
    controller: {
      ...fixture.component.controller,
      getWidgets: () => 'WIDGETS',
      getInternalChartOptions: () => chartOptions,
      getChartCanvas: () => 'CANVAS',
      getMapApi: () => undefined,
      initOverlays: overlays => {
        overlays.addTextWatermark({ t: 'AB', fs: 10 });
        observedScale = (overlays.getWatermarkSize(probeContext).height - 10) / 10;
      },
    },
  };
  const exporter = createImageExporter(component, {
    createView: fixture.createView,
    createMapImageStore: () => 'STORE',
    primitiveTypes: PRIMITIVE_TYPES,
    createRasterPlugin: format => makePlugin(format),
    createTestPlugin: () => makePlugin('test'),
    createSvgPlugin: () => makePlugin('svg'),
    createPdfPlugin: () => makePlugin('pdf', { availablePage: { width: 400, height: 300 } }),
    renderLayers: () => {},
  });

  exporter.exportImage({ type: 'png', extents: 'chart' }, () => {});
  assert.deepStrictEqual(loadedRequests[0].request, { width: 1675, height: 675, backgroundAlpha: 0.5 });
  assert.strictEqual(observedScale, 1.125, 'max(1, min(2.09375, 1.125))');

  // The plugin's `initialize` result really is threaded into the view calculation: with `fitTo: 'page'`
  // the reported page area decides the export size.
  exporter.exportImage({ type: 'pdf', fitTo: 'page' }, () => {});
  assert.deepStrictEqual(order.slice(-3), ['initialize:pdf', 'load:pdf', 'finish']);
  // 800x600 grown to the page's 4:3 aspect is unchanged; scale = 400/800.
  assert.deepStrictEqual(
    [loadedRequests[1].request.width, loadedRequests[1].request.height],
    [400, 300],
  );

  // The warnings array handed to the plugin is the SAME array the view calculation filled, so a sizing
  // warning and a plugin warning end up in one report. Asserting `length === 0` could not see it being
  // replaced by a fresh array.
  const mapless = {
    ...component,
    controller: { ...component.controller, getFullChartExtents: () => null },
  };
  const warned = createImageExporter(mapless, {
    createView: exportViewFixture().createView,
    createMapImageStore: () => 'STORE',
    primitiveTypes: PRIMITIVE_TYPES,
    createRasterPlugin: format => makePlugin(format),
    createTestPlugin: () => makePlugin('test'),
    createSvgPlugin: () => makePlugin('svg'),
    createPdfPlugin: () => makePlugin('pdf'),
    renderLayers: () => {},
  });
  let completed;
  warned.exportImage({ type: 'png', extents: 'chart' }, value => { completed = value; });
  assert.deepStrictEqual(completed.warnings, [{
    type: 'size', msg: 'Cannot use chart extents of empty chart: exporting view instead',
  }]);
  assert.strictEqual(loadedRequests[loadedRequests.length - 1].warnings, completed.warnings);
}

console.log('suite-export: all assertions passed');
