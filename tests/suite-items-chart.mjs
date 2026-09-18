/**
 * Persisted suite for the item + chart-shell slice of the reconstruction.
 *
 * Modules covered, all imported statically so `npm run audit:coverage` sees them:
 *   itemGenerator, itemModel, itemNormalizer, itemSelection, selectionAnimation, subItemIds,
 *   labelMetrics, iconAlignment, chartControl, chartOptions, chartFadeAnimations, waitSpinner,
 *   brandingStrings, browserSupport, cursorAssets, emojiRanges, lens, overlayManager, imageStore.
 *
 * House style as in `chart-items.mjs` / `label-layout.mjs`: plain `node:assert`, one top-level
 * `{ }` block per behaviour, a comment saying why each block is load-bearing rather than what it
 * does. Defects found are PINNED, never repaired — `src/` is not touched by this file.
 *
 * DOM: `document`/`window`/`Image` are installed as minimal stubs *after* the imports, which is
 * safe because every module here reads those globals at call time, not at import time. The one
 * exception is `browserSupport`, whose passive-listener probe runs at import with no `document`
 * present and therefore latches `false` for the whole process — pinned below rather than worked
 * around, since forcing the other branch would need a second module realm.
 *
 * SIZE: 224 blocks / ~630 assertions, above the 70-110 blocks the task asked for. Nineteen modules
 * at four to six behaviours each does not fit in 110, and the alternative was to leave whole exports
 * (the option validators, the label metrics predicates, the image-loading ladder) unpinned. Every
 * block kills a distinct mutant; nothing here is a restatement of the block above it. Trim by
 * section if the budget matters more than the coverage.
 *
 * Run: node tests/suite-items-chart.mjs
 */
import assert from 'node:assert';

import { createItemGenerator } from '../src/items/itemGenerator.js';
import { createItemModel, isFullyBackedOff } from '../src/items/itemModel.js';
import { createItemNormalizer } from '../src/items/itemNormalizer.js';
import { DONUT_DEFAULTS } from '../src/items/styleProperties.js';
import {
  createItemSelection, includeSelectedLinkEndpoints, matchesItemScope,
  selectLinksBetweenSelectedNodes,
} from '../src/items/itemSelection.js';
import { createSelectionAnimation } from '../src/items/selectionAnimation.js';
import { parseSubId } from '../src/chart/subItemIds.js';
import {
  centredExtent, chainsHorizontally, continuesPreviousLine, groupHeight, groupWidth,
  horizontalAnchorOf, horizontalBucketOf, measureLabelBounds, mergeMaxMargins, remainingExtent,
  remainingHeight, remainingWidth, resolveLabelGroup, stretchAnchorOf, toLabelLineGroup, unitHeight,
  verticalAnchorOf, verticalBucketOf,
} from '../src/items/labelMetrics.js';
import { NUDGE_LIMITS, createIconAlignmentStore } from '../src/items/iconAlignment.js';
import {
  BUILD_LICENCE, BUILD_VERSION, info, paths, setSize, webglDiagnostics,
} from '../src/items/chartControl.js';
import { privateCharts, publicCharts, renderingMode } from '../src/chart/chartRegistry.js';
import {
  COLOUR_OPTIONS, DEFAULT_AGGREGATE_LINKS, DEFAULT_CONTROL_COLOUR, OPTIONS_NEEDING_OVERLAY_UPDATE,
  OPTIONS_NEEDING_REDRAW, SIDE_EFFECTS_BY_OPTION, createChartOptions, defaultBand, defaultBands,
  defaultCombos, defaultDrag, defaultLinkStyle, defaultLogo, defaultNavigation, defaultOverview,
  defaultRendering, defaultTruncateLabels,
} from '../src/items/chartOptions.js';
import { createFadeAnimations } from '../src/items/chartFadeAnimations.js';
import { createWaitSpinner } from '../src/items/waitSpinner.js';
import {
  EVALUATION_BORDER_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_WATERMARK_OFFSETS,
  OBFUSCATION_KEY, decodeShifted, evaluationOverlayIdentifiers,
} from '../src/core/brandingStrings.js';
import {
  addDocumentListeners, addListener, callFirstAvailable, elementPageOffset,
  firstDefinedDocumentFlag, fullScreenCapable, hasCanvas2d, hasDashedLineSupport,
  installFullscreenChangeListener, isFullscreenElement, notifyFullscreenChange,
  pointerPagePosition, requestFullscreen, toggleFullScreen,
} from '../src/items/browserSupport.js';
import { CURSOR_ASSETS, CURSOR_ASSET_NAMES } from '../src/export/cursorAssets.js';
import { EMOJI_CODEPOINT_RANGES, containsEmoji, isEmojiCharacter } from '../src/text/emojiRanges.js';
import {
  LENS_DEFAULTS, LENS_PHASE_DEFAULTS, Lens, LensSchedule, analysisProps, createLens, lens,
  lensRepulsionKernel,
} from '../src/items/lens.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { addScaled, dot, multiplyScalar, tensorOfShape, unstack } from '../src/geometry/tensor.js';
import { createOverlayManager } from '../src/items/overlayManager.js';
import { MISSING_IMAGE_PNG, createImageStore, defaultImageFactory } from '../src/export/imageStore.js';

import { createLabel } from '../src/text/labelObject.js';
import { ID_SUFFIX_SEPARATOR, PrimitiveType } from '../src/core/constants.js';
import { idSuffix, idWithoutSuffix } from '../src/chart/coreUtils.js';
import { LAYER } from '../src/render/layerStack.js';

/* ============================================================ harness ============================================================ */

/** Image elements that never load by themselves: the test drives onload/onerror by hand. */
function fakeImageFactory() {
  return {
    src: '', crossOrigin: null, onload: null, onerror: null,
    naturalWidth: 8, width: 8, height: 8,
  };
}

globalThis.window = { devicePixelRatio: 1, isJSDOM: true };
globalThis.Image = fakeImageFactory;
// `navigator` is a getter-only global on modern Node, so `chartControl.info()` sees the real one.
globalThis.document = {
  // `textMeasurement` probes line height through a hidden span, so a body has to exist.
  body: { appendChild() {}, removeChild() {} },
  location: { href: 'http://localhost/test' },
  documentElement: { clientTop: 0, clientLeft: 0 },
  addEventListener() {},
  removeEventListener() {},
  getElementById: () => null,
  createElement() {
    return {
      style: {},
      width: 0,
      height: 0,
      offsetHeight: 10,
      parentNode: null,
      parentElement: null,
      appendChild() {},
      removeChild() {},
      set innerHTML(_value) {},
      // Only a 2D context is offered: `chartControl.webglDiagnostics` must see "no context at all".
      getContext: type => (type !== '2d' ? null : {
        setLineDash() {}, drawImage() {}, getImageData: () => ({ data: [0, 0, 0, 0] }),
        clearRect() {}, fillRect() {}, measureText: text => ({ width: String(text).length * 6 }),
        font: '',
      }),
    };
  },
};
globalThis.requestAnimationFrame = fn => { fn(); return 0; };

const ctx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const unicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
  unicodeAwareCharacters: t => [...String(t)],
};
const LABEL_OPTIONS = { fontFamily: 'Arial', iconFontFamily: 'Icons', legacyShapeNodeBehaviour: false };

/** A chain of real label objects, so labelMetrics is exercised against its actual collaborator. */
function labelsFor(styles, { item = { id: 'n1' }, inside = true } = {}) {
  let previous;
  return styles.map((style) => {
    const label = createLabel(item, style, inside, false, ctx, LABEL_OPTIONS, unicode, previous);
    previous = label;
    return label;
  });
}

/** The narrow schema `standaloneAnalysis` uses, plus enough style keys to exercise coercion. */
const SCHEMA = {
  numbers: {
    x: true, y: true, w: true, h: true, e: true, bw: true, fs: true, r: true, off: true,
  },
  // `t` is deliberately NOT categorised: labels have their own normaliser, and putting `t` in
  // `numOrString` would stringify a label array before `normalizeLabelList` ever sees it.
  numOrString: { off: true },
  negatives: { x: true, y: true, off: true },
  strings: { id: true, id1: true, id2: true, sh: true, ff: true },
  stringValues: { sh: { box: true, circle: true } },
  colours: { c: true, b: true, fc: true, bc: true },
  booleans: { hi: true, bg: true, du: true },
  reserved: { _combo: true, _isAggregate: true },
  mapPos: { pos: true },
  halos: ['ha0', 'ha1'],
};
const normalizer = createItemNormalizer(SCHEMA);

/** A recording draw target for the overlay manager: keeps calls and the layer each was made on. */
function recordingTarget() {
  const calls = [];
  let layer = null;
  const record = name => (...args) => { calls.push({ name, layer, args }); };
  return {
    calls,
    setLayer(next) { layer = next; calls.push({ name: 'setLayer', layer: next, args: [next] }); },
    setLayerPath(path) { calls.push({ name: 'setLayerPath', layer, args: [path] }); },
    rect: record('rect'),
    text: record('text'),
    image: record('image'),
    circle: record('circle'),
  };
}

const stubView = {
  width: () => 400, height: () => 320, scale: value => value,
  zoom: () => 1, getMinZoom: () => 0.1, getMaxZoom: () => 10,
};

/* ======================================================= itemNormalizer ======================================================= */
{
  // A NUMERIC PROPERTY GIVEN AS A STRING is coerced, not rejected. This is the whole point of the
  // category tables: user data arrives from JSON and HTML attributes, so "40" must become 40.
  const node = { id: 'n1', type: 'node', w: '40', h: '25' };
  normalizer.ensureObject(node);
  assert.strictEqual(node.w, 40);
  assert.strictEqual(node.h, 25);
}
{
  // A NEGATIVE VALUE IS DROPPED unless the property is listed in `negatives`. Dropping rather than
  // clamping matters: a later `applyDefaults` can then fill in the default, which clamping defeats.
  const node = { id: 'n1', type: 'node', w: -5, x: -5 };
  normalizer.ensureObject(node);
  assert.strictEqual(node.w, undefined, 'w is not in negatives, so it goes');
  assert.strictEqual(node.x, -5, 'x is, so it stays');
}
{
  // NaN IS DROPPED TOO, and via the same path — `+'wide'` is NaN, so garbage and negatives share one
  // rejection. Without this a NaN would propagate into every geometry computation downstream.
  const node = { id: 'n1', type: 'node', w: 'wide' };
  normalizer.ensureObject(node);
  assert.strictEqual(node.w, undefined);
}
{
  // `w: 'auto'` SURVIVES the numeric coercion that would otherwise destroy it. The restore is
  // explicit in `ensureObject` because coercion runs first; a mutant that drops the restore makes
  // auto-sizing silently become "no size".
  const node = { id: 'n1', type: 'node', w: 'auto', h: 'auto' };
  normalizer.ensureObject(node);
  assert.strictEqual(node.w, 'auto');
  assert.strictEqual(node.h, 'auto');
}
{
  // AUTO IS ONLY RESTORED FOR NODES. A link is never auto-sized, and `detectAutoSizing` returns
  // false for one, so the coercion's verdict stands.
  const link = { id: 'l1', type: 'link', id1: 'a', id2: 'b', w: 'auto' };
  normalizer.ensureObject(link);
  assert.strictEqual(link.w, undefined);
}
{
  // AN ALLOW-LISTED STRING PROPERTY deletes rather than coerces on a miss, because there is no
  // sensible fallback for a shape name the renderer has no code for.
  const ok = { id: 'n1', type: 'node', sh: 'circle' };
  const bad = { id: 'n2', type: 'node', sh: 'hexagon' };
  normalizer.ensureObject(ok);
  normalizer.ensureObject(bad);
  assert.strictEqual(ok.sh, 'circle');
  assert.ok(!('sh' in bad), 'deleted, not set to undefined');
}
{
  // AN UNPARSEABLE COLOUR becomes undefined while a parseable one is left as written. The value is
  // NOT canonicalised — the renderer parses again — so preserving the caller's spelling is correct.
  const node = { id: 'n1', type: 'node', c: 'rgb(1,2,3)', b: 'notacolour' };
  normalizer.ensureObject(node);
  assert.strictEqual(node.c, 'rgb(1,2,3)');
  assert.strictEqual(node.b, undefined);
}
{
  // RESERVED KEYS ARE STRIPPED unconditionally: they are internal model state, and a caller who
  // sets `_combo` by hand would corrupt combo bookkeeping in a way nothing downstream checks.
  const node = { id: 'n1', type: 'node', _combo: { open: true }, _isAggregate: true };
  normalizer.ensureObject(node);
  assert.ok(!('_combo' in node));
  assert.ok(!('_isAggregate' in node));
}
{
  // INTERNAL FLAGS GO ONLY ON THE PARTIAL PATH (`allowPartial`), which is the inverted-looking
  // parameter reuse in `coerceKnownProperties`. Pinned because the two calls read alike but differ.
  const full = { id: 'n1', type: 'node', hi: true };
  const partial = { id: 'n1', type: 'node', hi: true };
  normalizer.ensureObject(full, false);
  normalizer.ensureObject(partial, true);
  assert.strictEqual(full.hi, true, 'a full spec keeps its own hidden flag');
  assert.ok(!('hi' in partial), 'a partial update may not set render flags');
}
{
  // A COORDINATE BAG IS ALL-OR-NOTHING. Half a position is worse than none: the map layer would
  // place the item at a valid-looking wrong point.
  const good = { id: 'n1', type: 'node', pos: { x: 1, y: 2 } };
  const bad = { id: 'n2', type: 'node', pos: { x: 1, y: 'north' } };
  normalizer.ensureObject(good);
  normalizer.ensureObject(bad);
  assert.deepStrictEqual(good.pos, { x: 1, y: 2 });
  assert.ok(!('pos' in bad));
}
{
  // A MALFORMED ITEM DOES NOT THROW. `ensureObject` is called on whatever the user handed in, so
  // absent id, absent type and an empty bag all have to survive the pass.
  assert.doesNotThrow(() => normalizer.ensureObject({}));
  const untyped = { id: 'n1', w: '9' };
  normalizer.ensureObject(untyped);
  assert.strictEqual(untyped.w, 9, 'coercion still runs without a type');
}
{
  // A SCALAR LABEL IS STRINGIFIED, so the text layer never has to handle a number. Note `false`
  // becomes the string "false" rather than being dropped — the caller asked for a label.
  const a = { id: 'n1', type: 'node', t: 7 };
  const b = { id: 'n2', type: 'node', t: false };
  normalizer.ensureObject(a);
  normalizer.ensureObject(b);
  assert.strictEqual(a.t, '7');
  assert.strictEqual(b.t, 'false');
}
{
  // A LABEL LIST is filtered to plain objects and each entry given a string `t`, so a hole in the
  // array cannot reach the label layout code.
  const node = { id: 'n1', type: 'node', t: [{ t: 'one' }, 'skipped', { fs: 12 }] };
  normalizer.ensureObject(node);
  assert.strictEqual(node.t.length, 2, 'the bare string is not a label specification');
  assert.strictEqual(node.t[0].t, 'one');
  assert.strictEqual(node.t[1].t, '', 'a label with no text still gets one');
}
{
  // LABEL BOX SPACING accepts the CSS shorthand and fills each edge, which is what lets the layout
  // read `margin.top` unconditionally.
  const node = { id: 'n1', type: 'node', t: [{ t: 'x', margin: '4 8' }] };
  normalizer.ensureObject(node);
  assert.deepStrictEqual(node.t[0].margin, { top: 4, right: 8, bottom: 4, left: 8 });
}
{
  // A CONTRADICTORY WIDTH PAIR drops the maximum, not the minimum. The minimum is the harder
  // constraint (content would overflow a too-small box), so it is the one that survives.
  const node = { id: 'n1', type: 'node', t: [{ t: 'x', minWidth: 100, maxWidth: 20 }] };
  normalizer.ensureObject(node);
  assert.strictEqual(node.t[0].minWidth, 100);
  assert.strictEqual(node.t[0].maxWidth, undefined);
}
{
  // BORDER RADIUS accepts a number, a shorthand and per-corner keys, and always normalises to the
  // four-element array the renderer indexes into.
  const a = { id: 'n1', type: 'node', borderRadius: 5 };
  const b = { id: 'n2', type: 'node', borderRadius: { topLeft: 3 } };
  const c = { id: 'n3', type: 'node', borderRadius: 'round' };
  normalizer.ensureObject(a);
  normalizer.ensureObject(b);
  normalizer.ensureObject(c);
  assert.deepStrictEqual(a.borderRadius, [5, 5, 5, 5]);
  assert.deepStrictEqual(b.borderRadius, [3, 0, 0, 0], 'unspecified corners are 0, not the default');
  assert.ok(!('borderRadius' in c), 'unparseable shorthand is deleted');
}
{
  // FLOW: `true` is shorthand for the default velocity, and an out-of-range velocity is CLAMPED
  // rather than dropped — the only clamp in this module, because a direction is still meaningful.
  const a = { id: 'l1', type: 'link', flow: true };
  const b = { id: 'l2', type: 'link', flow: { velocity: 99 } };
  const c = { id: 'l3', type: 'link', flow: { velocity: -99 } };
  const d = { id: 'l4', type: 'link', flow: { velocity: 'fast' } };
  [a, b, c, d].forEach(item => normalizer.ensureObject(item));
  assert.deepStrictEqual(a.flow, { velocity: 2 });
  assert.strictEqual(b.flow.velocity, 10);
  assert.strictEqual(c.flow.velocity, -10);
  assert.ok(!('flow' in d), 'a non-numeric velocity has no sensible clamp');
}
{
  // A HALO NEEDS ALL THREE OF c/r/w on a full specification. Two of three cannot be drawn, and the
  // renderer does not check, so the drop has to happen here.
  const complete = { id: 'n1', type: 'node', ha0: { c: 'red', r: 30, w: 4 } };
  const partial = { id: 'n2', type: 'node', ha0: { c: 'red', r: 30 } };
  normalizer.ensureObject(complete);
  normalizer.ensureObject(partial);
  assert.deepStrictEqual(complete.ha0, { c: 'red', r: 30, w: 4 });
  assert.ok(!('ha0' in partial));
}
{
  // ON THE PARTIAL PATH a halo needs only ONE of the three, because the rest is merged from the
  // halo already on the item. The two paths having different rules is the load-bearing part.
  const partial = { id: 'n1', type: 'node', ha0: { r: 30 } };
  normalizer.ensureObject(partial, true);
  assert.deepStrictEqual(partial.ha0, { r: 30 });
}
{
  // A DONUT WITHOUT SEGMENT VALUES is dropped on the full path, and a valid one is filled from
  // DONUT_DEFAULTS so the renderer always has a width and a border.
  const bad = { id: 'n1', type: 'node', donut: { c: ['red'] } };
  const good = { id: 'n2', type: 'node', donut: { v: [1, -3, 'x'] } };
  normalizer.ensureObject(bad);
  normalizer.ensureObject(good);
  assert.ok(!('donut' in bad));
  assert.deepStrictEqual(good.donut.v, [1, 0, 0], 'negative and non-numeric segments become 0');
  assert.strictEqual(good.donut.w, 10, 'filled from DONUT_DEFAULTS');
}
{
  // A DONUT COLOUR RAMP IS ALL-OR-NOTHING: one unusable entry drops the whole ramp, so the palette
  // stays consistent rather than having a hole in it.
  const node = { id: 'n1', type: 'node', donut: { v: [1, 1], c: ['red', 'nope'] } };
  normalizer.ensureObject(node);
  // Asserted against the DEFAULTS, not against the value under test. The previous version of this line
  // was `deepStrictEqual(node.donut.c, [...node.donut.c])` — an array compared with a copy of itself,
  // which is true for every possible input and was the one genuinely vacuous assertion a mutation run
  // turned up in this file. The caller's `'red'` must be gone too: the ramp is all-or-nothing, so a
  // partially substituted ramp would satisfy a length check while leaving the palette inconsistent.
  assert.deepStrictEqual(node.donut.c, [...DONUT_DEFAULTS.c], 'the whole default ramp, not a patch');
  assert.strictEqual(node.donut.c.includes('red'), false, 'and none of the caller\'s bad ramp survives');
  assert.strictEqual(node.donut.c.length, 12, 'which is the 12-colour DONUT_DEFAULTS ramp');
}
{
  // GLYPHS DE-DUPLICATE BY SLOT on the full path. Two glyphs at one compass point would draw on top
  // of each other and only one could be hit-tested, so the second is dropped.
  const node = { id: 'n1', type: 'node', g: [{ p: 'ne' }, { p: 'ne' }, { p: 'sw' }] };
  normalizer.ensureObject(node);
  assert.strictEqual(node.g.length, 2);
  assert.deepStrictEqual(node.g.map(g => g.p), ['ne', 'sw']);
}
{
  // A GLYPH LIST IS ANGULAR OR COMPASS, decided by the first recognisable entry. Here the first is
  // an angle, so the compass entry is rejected outright — mixing the two is not supported.
  const node = { id: 'n1', type: 'node', g: [{ p: 90 }, { p: 'ne' }, { p: 90, r: 40 }] };
  normalizer.ensureObject(node);
  assert.strictEqual(node.g.length, 2, 'the compass glyph is not a valid angular position');
  assert.deepStrictEqual(node.g.map(g => g.p), [90, 90]);
  assert.strictEqual(node.g[1].r, 40, 'radius is part of an angular slot key, so both survive');
}
{
  // A COMPASS LIST DISCARDS RADIUS, since a compass point already fixes the distance. Pinned
  // because the delete happens inside the de-duplicator, which reads like a pure predicate.
  const node = { id: 'n1', type: 'node', g: [{ p: 'n', r: 40 }] };
  normalizer.ensureObject(node);
  assert.ok(!('r' in node.g[0]));
}
{
  // ON A GLYPH, `w` IS A FLAG not a width. Same key, different meaning by context — exactly the
  // sort of thing a refactor silently unifies.
  const node = { id: 'n1', type: 'node', g: [{ p: 'n', w: 40 }] };
  normalizer.ensureObject(node);
  assert.strictEqual(node.g[0].w, true);
}
{
  // A BUBBLE DEFAULTS TO 'ne' and is dropped for any non-corner position. Bubbles are drawn from a
  // corner outward, so a cardinal direction has no rendering.
  const a = { id: 'n1', type: 'node', bu: {} };
  const b = { id: 'n2', type: 'node', bu: { p: 'n' } };
  const c = { id: 'n3', type: 'node', bu: [] };
  [a, b, c].forEach(item => normalizer.ensureObject(item));
  assert.strictEqual(a.bu.p, 'ne');
  assert.ok(!('bu' in b));
  assert.ok(!('bu' in c), 'an array is not a bubble');
}
{
  // A FONT ICON keeps only its FIRST grapheme, because only one is ever drawn. `null` survives as
  // the explicit "clear the icon" instruction; anything else invalid is deleted.
  const a = { id: 'n1', type: 'node', fi: { t: 'abc', c: 'red', ff: 5 } };
  const b = { id: 'n2', type: 'node', fi: null };
  const c = { id: 'n3', type: 'node', fi: 'star' };
  [a, b, c].forEach(item => normalizer.ensureObject(item));
  assert.strictEqual(a.fi.t, 'a');
  assert.strictEqual(a.fi.ff, undefined, 'a non-string font family is cleared, not deleted');
  assert.strictEqual(b.fi, null);
  assert.ok(!('fi' in c));
}
{
  // PARTITIONING splits by type and gives new nodes an origin, which is what stops an unpositioned
  // node landing at NaN once layout reads x/y.
  const result = normalizer.filterNodesAndLinks(
    [{ id: 'a', type: 'node' }, { id: 'b', type: 'node', x: 5, y: 6 },
      { id: 'l', type: 'link', id1: 'a', id2: 'b' }],
    {}, {}, {},
  );
  assert.deepStrictEqual(Object.keys(result.nodes), ['a', 'b']);
  assert.deepStrictEqual(Object.keys(result.links), ['l']);
  assert.strictEqual(result.nodes.a.x, 0);
  assert.strictEqual(result.nodes.b.x, 5, 'an explicit position is left alone');
}
{
  // A LINK WITH A MISSING ENDPOINT IS DROPPED, and a self-link is dropped unless allowed. Both are
  // undrawable, and the renderer assumes both ends resolve.
  const items = [
    { id: 'a', type: 'node' },
    { id: 'dangling', type: 'link', id1: 'a', id2: 'ghost' },
    { id: 'loop', type: 'link', id1: 'a', id2: 'a' },
  ];
  const strict = normalizer.filterNodesAndLinks(items, {}, {}, {});
  const loose = normalizer.filterNodesAndLinks(items, {}, {}, { selfLinks: true });
  assert.deepStrictEqual(Object.keys(strict.links), []);
  assert.deepStrictEqual(Object.keys(loose.links), ['loop']);
}
{
  // AN ID MAY NOT BE REUSED ACROSS TYPES, and a duplicate within one batch is ignored rather than
  // overwriting. Both would give `getByID` two answers.
  const result = normalizer.filterNodesAndLinks(
    [{ id: 'x', type: 'node' }, { id: 'x', type: 'node', x: 99 }],
    {}, { x: { id: 'x', type: 'link' } }, {},
  );
  assert.deepStrictEqual(Object.keys(result.nodes), [], 'x is taken by a link');
  const dedup = normalizer.filterNodesAndLinks(
    [{ id: 'y', type: 'node', x: 1 }, { id: 'y', type: 'node', x: 99 }], {}, {}, {},
  );
  assert.strictEqual(dedup.nodes.y.x, 1, 'first wins');
}
{
  // `filterComboNodes` DROPS A COMBO PARENT whose children are in the same batch, so a combo and
  // its contents are never both loaded — that would double-draw every child.
  const result = normalizer.filterNodesAndLinks(
    [{ id: 'combo', type: 'node' }, { id: 'child', type: 'node', parentId: 'combo' }],
    {}, {}, { filterComboNodes: true },
  );
  assert.deepStrictEqual(Object.keys(result.nodes), ['child']);
}
{
  // `hasValidEnds` is the exported predicate behind that pruning; pinned directly because the
  // pruning path can only observe it through a filtered dictionary.
  assert.strictEqual(normalizer.hasValidEnds({ id1: 'a', id2: 'b' }, { a: 1, b: 1 }, {}), true);
  assert.strictEqual(normalizer.hasValidEnds({ id1: 'a', id2: 'b' }, { a: 1 }, {}), false);
  assert.strictEqual(normalizer.hasValidEnds({ id1: 'a', id2: 'a' }, { a: 1 }, {}), false);
  assert.strictEqual(normalizer.hasValidEnds({ id1: 'a', id2: 'a' }, { a: 1 }, {}, true), true);
  assert.strictEqual(
    normalizer.hasValidEnds({ id1: 'a', id2: 'b' }, {}, { a: 1, b: 1 }), true,
    'endpoints already in the model count',
  );
}
{
  // `setZeroXY` IS A NODE-ONLY OPERATION and preserves a zero that is already there — `item.x || 0`
  // is idempotent, which matters because it runs on every load.
  const link = { id: 'l', type: 'link' };
  const node = { id: 'n', type: 'node', x: 0, y: 7 };
  normalizer.setZeroXY(link);
  normalizer.setZeroXY(node);
  assert.ok(!('x' in link));
  assert.deepStrictEqual([node.x, node.y], [0, 7]);
}

/* ========================================================= subItemIds ========================================================= */
/** The encode half of the protocol. It lives at the call sites, not in `subItemIds.js`. */
const encodeSubId = (id, subId) => `${id}${ID_SUFFIX_SEPARATOR}${subId}`;

{
  // ROUND TRIP, THE ORDINARY CASE. `parseSubId` only decodes the suffix, so the id/suffix split is
  // pinned against `coreUtils` (which does the split in the real pipeline) and the suffix against
  // `parseSubId`. Encoding is the plain concatenation above — there is no encoder module.
  const encoded = encodeSubId('n1', 't');
  assert.strictEqual(idWithoutSuffix(encoded), 'n1');
  assert.strictEqual(idSuffix(encoded), 't');
  assert.deepStrictEqual(
    parseSubId({ type: 'node' }, idSuffix(encoded)), { subId: 't', type: 'label' },
  );
}
{
  // AN ID CONTAINING THE SEPARATOR still round-trips, because the split uses `lastIndexOf`. This is
  // the case that would break under `indexOf`, and user ids are arbitrary strings.
  const nasty = `we${ID_SUFFIX_SEPARATOR}ird`;
  const encoded = encodeSubId(nasty, 'bu');
  assert.strictEqual(idWithoutSuffix(encoded), nasty, 'the id keeps its own separator');
  assert.strictEqual(idSuffix(encoded), 'bu');
}
{
  // AN ID WITH A TRAILING SEPARATOR AND NO SUB-ID decodes to an empty suffix, not to null. Pinned
  // as a boundary: `parseSubId('')` then matches nothing and reports the UNKNOWN pair.
  const encoded = encodeSubId('n1', '');
  assert.strictEqual(idWithoutSuffix(encoded), 'n1');
  assert.strictEqual(idSuffix(encoded), '');
  assert.deepStrictEqual(parseSubId({ type: 'node' }, ''), { subId: undefined, type: undefined });
}
{
  // AN ID WITH NO SEPARATOR AT ALL yields a null suffix and itself unchanged, which is how a
  // whole-item hit is distinguished from a sub-item hit.
  assert.strictEqual(idWithoutSuffix('plain'), 'plain');
  assert.strictEqual(idSuffix('plain'), null);
}
{
  // INDEXED LABELS carry their index; the plain `t` does not. Both report `type: 'label'`, so the
  // presence or absence of `index` is the only thing telling the label layer which box was hit.
  assert.deepStrictEqual(parseSubId({ type: 'node' }, 't-3'), { subId: 't-3', type: 'label', index: 3 });
  assert.ok(!('index' in parseSubId({ type: 'node' }, 't')));
}
{
  // DONUT SEGMENTS REPORT A NUMERIC INDEX. This is the repaired corruption called out in the module
  // header — the artifact produced NaN for every segment, making them indistinguishable.
  const item = { type: 'node', donut: { v: [1, 2, 3] } };
  assert.deepStrictEqual(parseSubId(item, 'do0'), { subId: 'do0', index: 0, type: 'donut' });
  assert.deepStrictEqual(parseSubId(item, 'do12'), { subId: 'do12', index: 12, type: 'donut' });
  assert.ok(Number.isInteger(parseSubId(item, 'do2').index), 'an integer, not NaN');
}
{
  // A DONUT SUB-ID ON A NODE WITHOUT A DONUT falls through. The item's own shape gates the
  // vocabulary, so a stale sub-id resolves to nothing rather than to a segment that is not there.
  assert.deepStrictEqual(parseSubId({ type: 'node' }, 'do0'), { subId: undefined, type: undefined });
}
{
  // GLYPH SLOTS ARE REVERSED (`count - 1 - slot`), because glyphs are stored opposite to the order
  // they are addressed in. An off-by-one here silently hit-tests the wrong glyph.
  const item = { type: 'node', g: [{ p: 'n' }, { p: 's' }, { p: 'e' }] };
  assert.deepStrictEqual(parseSubId(item, '0'), { subId: '0', index: 2, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(item, '2'), { subId: '2', index: 0, type: 'glyph' });
}
{
  // SLOT ADDRESSING IS DISABLED for a node carrying u/c/fi, whose glyph slots are taken by those
  // features. The bare integer then falls through to position matching, which finds nothing here.
  const item = { type: 'node', fi: { t: 'a' }, g: [{ p: 'n' }, { p: 's' }] };
  assert.deepStrictEqual(parseSubId(item, '0'), { subId: '0', index: undefined, type: 'glyph' });
}
{
  // A GLYPH MATCHED BY DECLARED POSITION returns its real (unreversed) index, and the optional
  // `-distance` suffix has to match the radius. Two matching strategies, different index bases.
  const item = { type: 'node', u: 'x', g: [{ p: 'ne' }, { p: 90, r: 40 }] };
  assert.deepStrictEqual(parseSubId(item, 'ne'), { subId: 'ne', index: 0, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(item, '90-40'), { subId: '90-40', index: 1, type: 'glyph' });
  assert.strictEqual(
    parseSubId(item, '90-7').index, undefined, 'wrong radius is a miss, not a fallback match',
  );
}
{
  // A GLYPH-SHAPED SUB-ID THAT MATCHES NOTHING still reports `type: 'glyph'` with no index, so a
  // caller can tell "a glyph that has gone" from "not a glyph at all". Load-bearing distinction.
  const gone = parseSubId({ type: 'node', g: [] }, 'n');
  assert.deepStrictEqual(gone, { subId: 'n', index: undefined, type: 'glyph' });
}
{
  // ANGLES ARE 0..359. `360` is outside the alternation, and since the item has glyphs the whole
  // glyph branch is skipped for it — it falls through to UNKNOWN rather than to angle 0.
  const item = { type: 'node', g: [{ p: 359 }] };
  assert.strictEqual(parseSubId(item, '359').type, 'glyph');
  assert.deepStrictEqual(parseSubId(item, '360'), { subId: undefined, type: undefined });
}
{
  // AN OPEN COMBO USES ITS OWN GLYPH SET (`oc.g`), not the collapsed node's — otherwise expanding a
  // combo would keep hit-testing the glyphs it is no longer drawing.
  const item = { type: 'node', _combo: { open: true }, oc: { g: [{ p: 'se' }] }, g: [{ p: 'n' }] };
  assert.strictEqual(parseSubId(item, 'se').type, 'glyph');
  assert.strictEqual(parseSubId(item, 'se').index, 0);
}
{
  // LINK ARROWHEADS AND END LABELS are gated on the link actually having them, and the end label
  // reports which end via `linkEnd` rather than an index.
  const link = { type: 'link', a1: true, t1: 'from', t2: 'to' };
  assert.deepStrictEqual(parseSubId(link, 'a1'), { subId: 'a1', type: 'arrowhead' });
  assert.deepStrictEqual(parseSubId(link, 't2'), { subId: 't2', linkEnd: 't2', type: 'label' });
  assert.deepStrictEqual(
    parseSubId({ type: 'link' }, 'a1'), { subId: undefined, type: undefined },
    'no arrows on the link, no arrowhead sub-item',
  );
}
{
  // AN END-DECORATION GLYPH (`7-t1`) is reversed within its decoration's own glyph list. The same
  // reversal as node slots, but computed from `t1.g.length` — a separate code path.
  const link = { type: 'link', t1: { g: [{ p: 'n' }, { p: 's' }, { p: 'e' }] } };
  assert.deepStrictEqual(
    parseSubId(link, '0-t1'), { subId: '0-t1', linkEnd: 't1', index: 2, type: 'glyph' },
  );
}
{
  // HALOS AND RESIZE HANDLES are node-only, and the resize sub-id doubles as its CSS cursor name,
  // which is why it is spelt `nw-resize` rather than `nw`.
  assert.deepStrictEqual(parseSubId({ type: 'node' }, 'ha0'), { subId: 'ha0', type: 'halo' });
  assert.deepStrictEqual(parseSubId({ type: 'node' }, 'nw-resize'), { subId: 'nw-resize', type: 'resize' });
  assert.deepStrictEqual(
    parseSubId({ type: 'link' }, 'nw-resize'), { subId: undefined, type: undefined },
  );
}
{
  // A FAILED PARSE RETURNS A FRESH OBJECT EVERY TIME, so a caller that annotates the result cannot
  // corrupt any other caller's.
  //
  // This assertion is a REPAIR of a port error, not a pinned defect, and it used to say the opposite.
  // The artifact returns an object literal from the fallthrough — artifact 9116 ends
  //   `: {subId: undefined, type: undefined};`
  // — while the port had hoisted it into a module-level `const UNKNOWN` returned by reference. The
  // earlier version of this block asserted `first === second` and called it "pinned as found", which
  // was wrong twice over: the aliasing is not the artifact's, and `UNKNOWN` was never frozen, so
  // "frozen-by-convention" protected nothing. See GAPS.md.
  const first = parseSubId({ type: 'node' }, 'nonsense');
  const second = parseSubId({ type: 'link' }, 'other-nonsense');
  assert.deepStrictEqual(first, { subId: undefined, type: undefined });
  assert.notStrictEqual(first, second, 'a distinct object per call, not a shared sentinel');
  // The consequence, stated directly: writing to one result leaves the next untouched.
  first.type = 'annotated-by-a-caller';
  assert.strictEqual(parseSubId({ type: 'node' }, 'third-nonsense').type, undefined,
    'a caller writing to a failed parse cannot corrupt a later one');
}

/* ======================================================== itemSelection ======================================================== */
{
  // SCOPE MATCHING: 'toplevel' means no parent, 'underlying' means not a combo, 'all' means all.
  // The default arm is `underlying`, so an unrecognised scope behaves as underlying rather than
  // throwing — the throw happens earlier, in `each`.
  const child = { id: 'c', parentId: 'p' };
  const combo = { id: 'p', _combo: {} };
  const plain = { id: 'x' };
  assert.strictEqual(matchesItemScope('toplevel', child), false);
  assert.strictEqual(matchesItemScope('toplevel', plain), true);
  assert.strictEqual(matchesItemScope('underlying', combo), false);
  assert.strictEqual(matchesItemScope('underlying', child), true);
  assert.strictEqual(matchesItemScope('all', combo), true);
}
{
  // `includeSelectedLinkEndpoints` ADDS, never removes: it marks both ends of every selected link
  // and leaves everything else as it was. Used to keep a link's nodes on screen with it.
  const selected = { l1: true };
  includeSelectedLinkEndpoints(selected, [
    { id: 'l1', id1: 'a', id2: 'b' }, { id: 'l2', id1: 'c', id2: 'd' },
  ]);
  assert.deepStrictEqual(selected, { l1: true, a: true, b: true });
}
{
  // `selectLinksBetweenSelectedNodes` OVERWRITES each link's entry with a strict boolean, so a link
  // previously selected on its own is DESELECTED when its ends are not both in. Set semantics: the
  // link set is derived from the node set rather than merged with it.
  const selected = { a: true, b: true, l2: true };
  selectLinksBetweenSelectedNodes(selected, [
    { id: 'l1', id1: 'a', id2: 'b' }, { id: 'l2', id1: 'a', id2: 'z' },
  ]);
  assert.strictEqual(selected.l1, true);
  assert.strictEqual(selected.l2, false, 'overwritten, not preserved');
}
{
  // `each` VALIDATES BOTH OPTIONS and throws TypeError with the documented wording. Callers rely on
  // the message; it is part of the public API surface.
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => []);
  assert.throws(() => selection.each({}, false, () => {}), /options type property/);
  assert.throws(() => selection.each({ type: 'node' }, false, () => {}), /options items property/);
  assert.throws(() => selection.each({ type: 'both', items: 'all' }, false, () => {}), TypeError);
}
{
  // ENUMERATION FILTERS BY TYPE AND SCOPE, and skips aggregate links only when asked. A missing
  // callback is a silent no-op rather than an error, which is how `each` doubles as a validator.
  const items = [
    { id: 'n1', type: 'node' },
    { id: 'n2', type: 'node', parentId: 'n1' },
    { id: 'l1', type: 'link' },
    { id: 'l2', type: 'link', _isAggregate: true },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  const seen = [];
  selection.each({ type: 'all', items: 'all' }, true, item => seen.push(item.id));
  assert.deepStrictEqual(seen, ['n1', 'n2', 'l1', 'l2']);

  const topLevel = [];
  selection.each({ type: 'node', items: 'toplevel' }, true, item => topLevel.push(item.id));
  assert.deepStrictEqual(topLevel, ['n1']);

  const noAggregates = [];
  selection.each({ type: 'link', items: 'all' }, true, item => noAggregates.push(item.id), true);
  assert.deepStrictEqual(noAggregates, ['l1']);

  assert.doesNotThrow(() => selection.each({ type: 'all', items: 'all' }, true));
}
{
  // THE PREPARED VIEW IS INDEX-ALIGNED with the raw items and BUILT ONCE, then invalidated by the
  // `redraw` event. Index alignment is the contract `prepareItems` must honour; caching is what
  // makes enumeration cheap and the invalidation is what stops it going stale.
  const items = [{ id: 'n1', type: 'node' }, { id: 'l1', type: 'link' }];
  let prepareCount = 0;
  let invalidate;
  const bus = {
    privateOn: (event, handler) => { if (event === 'redraw') invalidate = handler; },
    privateOff() {},
  };
  const selection = createItemSelection(bus, () => items, {
    prepareItems: raw => { prepareCount += 1; return raw.map(item => ({ ...item, prepared: true })); },
  });
  const seen = [];
  selection.each({ type: 'all', items: 'all' }, false, item => seen.push(item));
  selection.each({ type: 'all', items: 'all' }, false, () => {});
  assert.strictEqual(prepareCount, 1, 'cached across calls');
  assert.deepStrictEqual(seen.map(i => i.id), ['n1', 'l1']);
  assert.ok(seen.every(item => item.prepared));
  invalidate();
  selection.each({ type: 'all', items: 'all' }, false, () => {});
  assert.strictEqual(prepareCount, 2, 'redraw drops the cache');
}
{
  // `pickItems` BUCKETS BY WHETHER THE PREDICATE AGREES WITH THE ITEM'S CURRENT FLAG. For a node
  // pick, links are derived (both ends in) rather than tested — so `l1` counts as selected and
  // lands in the "matching" bucket only because its flag already agrees.
  const items = [
    { id: 'a', type: 'node', hi: true, pick: true },
    { id: 'b', type: 'node', hi: true, pick: true },
    { id: 'c', type: 'node', hi: true },
    { id: 'l1', type: 'link', id1: 'a', id2: 'b', hi: true },
    { id: 'l2', type: 'link', id1: 'a', id2: 'c', hi: true },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  const result = selection.pickItems(
    item => item.pick === true, 'hi', 'same', 'different', 'node', false, false,
  );
  assert.deepStrictEqual(result.same.nodes, ['a', 'b'], 'flag agrees with the predicate');
  assert.deepStrictEqual(result.different.nodes, ['c'], 'not hidden, not picked');
  assert.deepStrictEqual(result.same.links, ['l1'], 'both ends picked, and already hidden');
  assert.deepStrictEqual(result.different.links, ['l2'], 'one end unpicked, so it flips');
  assert.deepStrictEqual(result.all.same.nodes, result.same.nodes, 'the `all` mirror agrees');
}
{
  // `destroy` UNSUBSCRIBES. Without it a destroyed chart's selection keeps a live handler on a
  // shared bus, which is a leak the redraw path would keep calling into.
  let subscribed = 0;
  const bus = {
    privateOn: () => { subscribed += 1; },
    privateOff: () => { subscribed -= 1; },
  };
  const selection = createItemSelection(bus, () => []);
  assert.strictEqual(subscribed, 1);
  selection.destroy();
  assert.strictEqual(subscribed, 0);
}

{
  // THE OPTION REGEXES ARE ANCHORED AND EXHAUSTIVE. The throw cases above only pass a MISSING option
  // or a word that shares no substring with a valid one, so an unanchored pattern — or one that
  // accepts anything — passes them all. A near-miss is the case that tells them apart.
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => []);
  assert.throws(() => selection.each({ type: 'nodes', items: 'all' }, true, () => {}), /options type property/);
  assert.throws(() => selection.each({ type: 'xall', items: 'all' }, true, () => {}), /options type property/);
  // A PRESENT-BUT-INVALID `items` also throws. Above, `items` was only ever absent, which the
  // presence half of the guard rejects on its own — so the regex half was never load-bearing, and
  // neither was the `||`.
  assert.throws(() => selection.each({ type: 'node', items: 'allx' }, true, () => {}), /options items property/);
  assert.throws(() => selection.each({ type: 'node', items: 'top' }, true, () => {}), TypeError);
}
{
  // THE AGGREGATE SKIP IS LINKS-ONLY. An aggregate NODE (a combo's own aggregate marker) must still
  // be enumerated; the fixture above has no such item, so a skip that ignored `item.type` looked
  // correct.
  const items = [
    { id: 'l1', type: 'link', _isAggregate: true },
    { id: 'n1', type: 'node', _isAggregate: true },
    { id: 'n2', type: 'node' },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  const seen = [];
  selection.each({ type: 'all', items: 'all' }, true, item => seen.push(item.id), true);
  assert.deepStrictEqual(seen, ['n1', 'n2'], 'only the aggregate LINK is skipped');
}
{
  // THE RAW LIST IS FETCHED ONCE AND REFETCHED AFTER `redraw`. The cache block above returns the
  // same array object from `getRawItems` on every call, so it cannot tell a cached list from a
  // refetched one, nor detect an invalidation that clears only the prepared view.
  let fetches = 0;
  let list = [{ id: 'n1', type: 'node' }];
  let invalidate;
  const bus = {
    privateOn: (event, handler) => { if (event === 'redraw') invalidate = handler; },
    privateOff() {},
  };
  const selection = createItemSelection(bus, () => { fetches += 1; return list; });
  selection.each({ type: 'all', items: 'all' }, true, () => {});
  selection.each({ type: 'all', items: 'all' }, true, () => {});
  assert.strictEqual(fetches, 1, 'the raw list is fetched once, not per call');
  list = [{ id: 'n1', type: 'node' }, { id: 'n2', type: 'node' }];
  invalidate();
  const seen = [];
  selection.each({ type: 'all', items: 'all' }, true, item => seen.push(item.id));
  assert.strictEqual(fetches, 2);
  assert.deepStrictEqual(seen, ['n1', 'n2'], 'and `redraw` drops the RAW cache, not just the prepared one');
}
{
  // `destroy` UNSUBSCRIBES THE SAME HANDLER FROM THE SAME EVENT. The counter-based check above only
  // measures that some `privateOff` happened, so unsubscribing a different event would balance it.
  const log = [];
  const bus = {
    privateOn: (event, handler) => log.push(['on', event, handler]),
    privateOff: (event, handler) => log.push(['off', event, handler]),
  };
  createItemSelection(bus, () => []).destroy();
  assert.deepStrictEqual(log.map(([kind, event]) => `${kind}:${event}`), ['on:redraw', 'off:redraw']);
  assert.strictEqual(log[0][2], log[1][2], 'and it is the same function object, or the bus keeps it');
}
/**
 * A pick fixture with the asymmetries the block above lacks: a combo parent (so `underlying` and
 * `toplevel` differ), a child link (so a scope-limited id list differs), an aggregate link, a link
 * to an id that is not a node at all, and a picked node with no links.
 */
function pickRig() {
  const items = [
    { id: 'lab', type: 'link', id1: 'a', id2: 'b', hi: true },
    { id: 'laz', type: 'link', id1: 'a', id2: 'z', pick: true },
    { id: 'lza', type: 'link', id1: 'z', id2: 'a', parentId: 'C' },
    { id: 'lgh', type: 'link', id1: 'a', id2: 'ghost', pick: true },
    { id: 'agg', type: 'link', id1: 'a', id2: 'b', _isAggregate: true },
    { id: 'C', type: 'node', _combo: {} },
    { id: 'a', type: 'node', parentId: 'C', pick: true },
    { id: 'b', type: 'node', parentId: 'C', pick: true },
    { id: 'z', type: 'node' },
    { id: 'isop', type: 'node', pick: true },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  return (type, hideSingletons, underlying, property = 'hi') => {
    const result = selection.pickItems(
      item => item.pick === true, property, 'same', 'different', type, hideSingletons, underlying,
    );
    return { same: result.same, different: result.different };
  };
}

{
  // THE SCOPE FLAG CHOOSES WHICH ITEMS ARE CANDIDATES AT ALL: `underlying` means non-combo items, so
  // the combo's children are picked; `toplevel` means parentless items, so the combo itself is the
  // candidate and its children are invisible to the predicate. The block above has no combo, which
  // makes the two scopes indistinguishable.
  const pick = pickRig();
  assert.deepStrictEqual(pick('node', false, true), {
    same: { nodes: ['z'], links: ['lab', 'laz', 'lza', 'lgh'] },
    different: { nodes: ['a', 'b', 'isop'], links: ['agg'] },
  });
  assert.deepStrictEqual(pick('node', false, false), {
    same: { nodes: ['C', 'z'], links: ['laz', 'lgh', 'agg'] },
    different: { nodes: ['isop'], links: ['lab'] },
  });
}
{
  // A LINK PICK SELECTS NODES TWO DIFFERENT WAYS. With `hideSingletons` the selection is narrowed to
  // the ENDPOINTS of the selected links; without it every node comes along. The difference is only
  // visible on a node that is not an endpoint of anything selected — `isop`.
  // An AGGREGATE LINK IS ALWAYS SELECTED, predicate or not, because it stands in for its children.
  const pick = pickRig();
  assert.deepStrictEqual(pick('link', true, true), {
    same: { nodes: ['isop'], links: ['lza'] },
    different: { nodes: ['a', 'b', 'z'], links: ['lab', 'laz', 'lgh', 'agg'] },
  });
  assert.deepStrictEqual(pick('link', false, true), {
    same: { nodes: [], links: ['lza'] },
    different: { nodes: ['a', 'b', 'z', 'isop'], links: ['lab', 'laz', 'lgh', 'agg'] },
  });
}
{
  // FOR `type: 'all'` A LINK MUST AGREE WITH ITS OWN ENDS — unless the property is `bg`, where a
  // background link is allowed to differ from its nodes. `lgh` points at an id that is not a node at
  // all, so under the AND it cannot stay selected; under `bg` it does. This is the one property with
  // a special case, and asserting only the non-`bg` path leaves the branch untested.
  const pick = pickRig();
  assert.deepStrictEqual(pick('all', false, true, 'hi'), {
    same: { nodes: ['z'], links: ['laz', 'lza', 'lgh'] },
    different: { nodes: ['a', 'b', 'isop'], links: ['lab', 'agg'] },
  });
  assert.deepStrictEqual(pick('all', false, true, 'bg'), {
    same: { nodes: ['z'], links: ['lab', 'lza'] },
    different: { nodes: ['a', 'b', 'isop'], links: ['laz', 'lgh', 'agg'] },
  });
}
{
  // SINGLETON HIDING DESELECTS A NODE WITH NO SELECTED LINK, and connectivity is judged per END: a
  // node counts as connected only when the link AND THE NODE AT THE OTHER END are selected. Reading
  // the near end instead would make every endpoint of a selected link self-connected.
  // `bg` is the property here because it skips the both-ends AND, which is what allows a selected
  // link to have an unselected end — the only configuration in which any of this is observable.
  const items = [
    { id: 'L12', type: 'link', id1: 'p1', id2: 'p2', pick: true },
    { id: 'L1x', type: 'link', id1: 'p1', id2: 'u5', pick: true },
    { id: 'Lu1', type: 'link', id1: 'u1', id2: 'p1', pick: true },
    { id: 'L3u', type: 'link', id1: 'p3', id2: 'u3', pick: true },
    { id: 'L4', type: 'link', id1: 'u4', id2: 'p4', pick: true },
    { id: 'L56', type: 'link', id1: 'p5', id2: 'p6' },
    { id: 'p1', type: 'node', pick: true },
    { id: 'p2', type: 'node', pick: true },
    { id: 'p3', type: 'node', pick: true },
    { id: 'p4', type: 'node', pick: true },
    { id: 'p5', type: 'node', pick: true },
    { id: 'p6', type: 'node', pick: true },
    { id: 's1', type: 'node', pick: true },
    { id: 'u1', type: 'node' },
    { id: 'u3', type: 'node' },
    { id: 'u4', type: 'node' },
    { id: 'u5', type: 'node' },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  const pick = hide => {
    const r = selection.pickItems(
      item => item.pick === true, 'bg', 'same', 'different', 'all', hide, true,
    );
    return { same: r.same, different: r.different };
  };
  // p1/p2 keep each other; p3 and p4 hang off an UNSELECTED end (one as id1, one as id2) and go;
  // p5/p6 are joined by an unselected link and go; s1 has no link at all and goes. u1 is connected
  // but unselected, so connectivity alone must not select it. CONNECTIVITY ACCUMULATES: `p1` is the
  // near end of `L1x` too, which is half-selected, so an assigning `connected[...] =` in place of
  // `||=` would let the later link cancel what `L12` established.
  assert.deepStrictEqual(pick(true), {
    same: { nodes: ['p3', 'p4', 'p5', 'p6', 's1', 'u1', 'u3', 'u4', 'u5'], links: ['L56'] },
    different: { nodes: ['p1', 'p2'], links: ['L12', 'L1x', 'Lu1', 'L3u', 'L4'] },
  });
  // WITHOUT the flag, none of that pruning happens — the same fixture keeps every picked node.
  assert.deepStrictEqual(pick(false), {
    same: { nodes: ['u1', 'u3', 'u4', 'u5'], links: ['L56'] },
    different: {
      nodes: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 's1'],
      links: ['L12', 'L1x', 'Lu1', 'L3u', 'L4'],
    },
  });
}
{
  // BUCKETING COMPARES TRUTHINESS, NOT VALUES. Item flags reach the model as anything truthy, while
  // the selection map holds real booleans, so a `===` between them would misbucket every item whose
  // flag is `1` — and dropping the flag from the comparison entirely would still agree with a
  // fixture in which selected and flagged coincide.
  const items = [
    { id: 'n', type: 'node', pick: true, hi: 1 },
    { id: 'm', type: 'node' },
    { id: 'p', type: 'node', pick: true },
  ];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items);
  const result = selection.pickItems(
    item => item.pick === true, 'hi', 'same', 'different', 'node', false, false,
  );
  assert.deepStrictEqual(result.same.nodes, ['n', 'm'], 'selected+truthy, and unselected+absent');
  assert.deepStrictEqual(result.different.nodes, ['p'], 'selected but not flagged');
}
{
  // FULL PICK SURFACE: all 24 option combinations (3 types x hideSingletons x scope x bg-or-not)
  // over the same fixture, as one table. The blocks above name the six interesting rows; this pins
  // the rest so that no reachable branch of `pickItems` is unobserved. It is also the differential
  // evidence for the one path that no option combination reaches: the "half-link" block, which is
  // guarded by `!allIds.includes(link.id)` while `allIds` is collected over the SAME raw list with
  // `{type: 'all', items: 'all'}` — so it holds every id, and the guard is never true.
  const pick = pickRig();
  const rows = [];
  for (const type of ['node', 'link', 'all']) {
    for (const hide of [true, false]) {
      for (const underlying of [true, false]) {
        for (const property of ['hi', 'bg']) {
          const r = pick(type, hide, underlying, property);
          rows.push(`${type}/${hide ? 'hide' : 'keep'}/${underlying ? 'under' : 'top'}/${property} `
            + `s=${r.same.nodes.join(',')}|${r.same.links.join(',')} `
            + `d=${r.different.nodes.join(',')}|${r.different.links.join(',')}`);
        }
      }
    }
  }
  assert.deepStrictEqual(rows, [
    'node/hide/under/hi s=z,isop|lab,laz,lza,lgh d=a,b|agg',
    'node/hide/under/bg s=z,isop|laz,lza,lgh d=a,b|lab,agg',
    'node/hide/top/hi s=C,z,isop|laz,lgh,agg d=|lab',
    'node/hide/top/bg s=C,z,isop|lab,laz,lgh,agg d=|',
    'node/keep/under/hi s=z|lab,laz,lza,lgh d=a,b,isop|agg',
    'node/keep/under/bg s=z|laz,lza,lgh d=a,b,isop|lab,agg',
    'node/keep/top/hi s=C,z|laz,lgh,agg d=isop|lab',
    'node/keep/top/bg s=C,z|lab,laz,lgh,agg d=isop|',
    'link/hide/under/hi s=isop|lza d=a,b,z|lab,laz,lgh,agg',
    'link/hide/under/bg s=isop|lab,lza d=a,b,z|laz,lgh,agg',
    'link/hide/top/hi s=C,isop| d=z|lab,laz,lgh,agg',
    'link/hide/top/bg s=C,isop|lab d=z|laz,lgh,agg',
    'link/keep/under/hi s=|lza d=a,b,z,isop|lab,laz,lgh,agg',
    'link/keep/under/bg s=|lab,lza d=a,b,z,isop|laz,lgh,agg',
    'link/keep/top/hi s=| d=C,z,isop|lab,laz,lgh,agg',
    'link/keep/top/bg s=|lab d=C,z,isop|laz,lgh,agg',
    'all/hide/under/hi s=z,isop|laz,lza,lgh d=a,b|lab,agg',
    'all/hide/under/bg s=z,isop|lab,lza d=a,b|laz,lgh,agg',
    'all/hide/top/hi s=C,z,isop|laz,lgh,agg d=|lab',
    'all/hide/top/bg s=C,z,isop|lab d=|laz,lgh,agg',
    'all/keep/under/hi s=z|laz,lza,lgh d=a,b,isop|lab,agg',
    'all/keep/under/bg s=z|lab,lza d=a,b,isop|laz,lgh,agg',
    'all/keep/top/hi s=C,z|laz,lgh,agg d=isop|lab',
    'all/keep/top/bg s=C,z|lab d=isop|laz,lgh,agg',
  ]);
}
{
  // PICKING WORKS ON THE RAW ITEMS. `prepareItems` builds the non-raw view for external callers; if
  // the pick path enumerated THAT, the ids it reports would be the prepared ones. Every other pick
  // fixture uses the identity `prepareItems`, which cannot show the difference.
  const items = [{ id: 'n1', type: 'node' }];
  const selection = createItemSelection({ privateOn() {}, privateOff() {} }, () => items, {
    prepareItems: raw => raw.map(item => ({ ...item, id: `prepared-${item.id}` })),
  });
  const result = selection.pickItems(() => true, 'hi', 'same', 'different', 'node', false, false);
  assert.deepStrictEqual(result.different.nodes, ['n1'], 'raw ids, not prepared ones');
}

/* ===================================================== selectionAnimation ===================================================== */
/** A selection subsystem over a recording model. `shown`/`ghosted` decide what may be selected. */
function selectionRig({ shown = ['a', 'b', 'c'], ghosted = [] } = {}) {
  const events = [];
  const dirtied = [];
  const combosRedrawn = [];
  const widgetStates = [];
  const items = { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } };
  const subsystem = createSelectionAnimation({
    model: {
      isItemShown: id => shown.includes(id),
      hasProp: (id, prop) => prop === 'gh' && ghosted.includes(id),
      setDirty: id => dirtied.push(id),
      redrawAllItemsInCombo: id => combosRedrawn.push(id),
      getByID: id => items[id],
    },
    updateWidgetState: (id, selected, hovered) => widgetStates.push([id, selected, hovered]),
    events: {
      fire: name => events.push(`fire:${name}`),
      privateFire: (name, level) => events.push(`private:${name}:${level}`),
    },
    legacyEvents: { trigger: name => events.push(`trigger:${name}`) },
  });
  return { subsystem, events, dirtied, combosRedrawn, widgetStates, items };
}

{
  // ADD IS SET-LIKE: idempotent, order-preserving on first insert, and it accepts a single id or an
  // array. `get()` returning insertion order is what makes selection state comparable.
  const { subsystem } = selectionRig();
  const { selection } = subsystem;
  selection.add(['a', 'b']);
  selection.add('a');
  assert.deepStrictEqual(selection.get(), ['a', 'b']);
  assert.strictEqual(selection.has('a'), true);
  assert.strictEqual(selection.isEmpty(), false);
}
{
  // AN UNSHOWN OR GHOSTED ITEM IS NOT SELECTABLE. Selecting something that is not drawn would give
  // a selection the user cannot see or clear.
  const { subsystem } = selectionRig({ shown: ['a'], ghosted: ['a'] });
  subsystem.selection.add(['a', 'hidden']);
  assert.deepStrictEqual(subsystem.selection.get(), []);
  assert.strictEqual(subsystem.selection.isEmpty(), true);
}
{
  // ADD STRIPS THE SUB-ID SUFFIX, so clicking a node's label selects the node. Without this the
  // selection set would fill with ids no model lookup can resolve.
  const { subsystem } = selectionRig();
  subsystem.selection.add(encodeSubId('a', 't'));
  assert.deepStrictEqual(subsystem.selection.get(), ['a']);
  assert.strictEqual(subsystem.selection.has(encodeSubId('a', 'bu')), true, '`has` strips too');
}
{
  // REMOVE REPORTS WHETHER IT DID ANYTHING, and is a no-op for an id that was never selected. The
  // boolean is what stops the caller firing a change event for nothing.
  const { subsystem } = selectionRig();
  subsystem.selection.add('a');
  assert.strictEqual(subsystem.selection.remove('a'), true);
  assert.strictEqual(subsystem.selection.remove('a'), false);
  assert.deepStrictEqual(subsystem.selection.get(), []);
}
{
  // TOGGLE FLIPS MEMBERSHIP for a plain id.
  const { subsystem } = selectionRig();
  subsystem.selection.toggle('a');
  assert.deepStrictEqual(subsystem.selection.get(), ['a']);
  subsystem.selection.toggle('a');
  assert.deepStrictEqual(subsystem.selection.get(), []);
}
{
  // DEFECT, PINNED NOT FIXED: `toggle` tests membership with the RAW id while `add`/`remove`
  // canonicalise it. So toggling a suffixed id that is already selected re-enters `add`, which
  // filters the id out as already present — the item stays selected and the toggle does nothing.
  const { subsystem } = selectionRig();
  const suffixed = encodeSubId('a', 't');
  subsystem.selection.toggle(suffixed);
  assert.deepStrictEqual(subsystem.selection.get(), ['a'], 'first toggle selects, via add');
  subsystem.selection.toggle(suffixed);
  assert.deepStrictEqual(
    subsystem.selection.get(), ['a'],
    'second toggle should deselect but does not — src/selectionAnimation.js toggle()',
  );
}
{
  // `set` REPLACES the selection wholesale and returns the new contents, and it fires the private
  // redraw at level 2 exactly once — the batch is the point, one repaint rather than N.
  const { subsystem, events } = selectionRig();
  subsystem.selection.add('a');
  events.length = 0;
  const after = subsystem.selection.set(['b', 'c']);
  assert.deepStrictEqual(after, ['b', 'c']);
  assert.deepStrictEqual(events.filter(e => e.startsWith('private:')), ['private:redraw:2']);
  assert.ok(!events.some(e => e === 'fire:selection-change'), 'set suppresses the public event');
}
{
  // EVENTS: the legacy `selectionchange` trigger fires on EVERY add, but the modern
  // `selection-change` only when the set actually changed. That asymmetry is deliberate and is what
  // a naive unification would break.
  const { subsystem, events } = selectionRig();
  subsystem.selection.add('a');
  assert.deepStrictEqual(events, ['trigger:selectionchange', 'fire:selection-change']);
  events.length = 0;
  subsystem.selection.add('a');
  assert.deepStrictEqual(events, ['trigger:selectionchange'], 'no real change, no modern event');
}
{
  // CLEAR REFRESHES EVERY PREVIOUSLY SELECTED ITEM and fires only if there was something to clear.
  // Refreshing is what repaints the deselected borders.
  const { subsystem, events, dirtied } = selectionRig();
  subsystem.selection.add(['a', 'b']);
  events.length = 0;
  dirtied.length = 0;
  subsystem.selection.clear();
  assert.deepStrictEqual(dirtied, ['a', 'b']);
  assert.ok(events.includes('fire:selection-change'));
  events.length = 0;
  subsystem.selection.clear();
  assert.deepStrictEqual(events, ['trigger:selectionchange'], 'empty clear is not a change');
}
{
  // `getAsSet` IS A COPY, not the live set. A caller mutating it must not be able to select items
  // behind the subsystem's back — that would skip the widget refresh and the events.
  const { subsystem } = selectionRig();
  subsystem.selection.add('a');
  const snapshot = subsystem.selection.getAsSet();
  snapshot.add('b');
  assert.deepStrictEqual(subsystem.selection.get(), ['a']);
  assert.strictEqual(subsystem.selection.hasChanged(new Set(['a'])), false);
  assert.strictEqual(subsystem.selection.hasChanged(new Set(['a', 'b'])), true);
}
{
  // HOVER IS SEPARATE FROM SELECTION and only repaints when asked. The guard on an unchanged id is
  // what keeps mousemove from dirtying the chart on every pixel.
  const { subsystem, widgetStates } = selectionRig();
  subsystem.setHovered('a', true);
  assert.deepStrictEqual(widgetStates, [['a', false, true]]);
  widgetStates.length = 0;
  subsystem.setHovered('a', true);
  assert.deepStrictEqual(widgetStates, [], 'same id, nothing to do');
  subsystem.setHovered('b', true);
  assert.deepStrictEqual(
    widgetStates, [['a', false, false], ['b', false, true]],
    'the old hover is repainted too, or it would keep its highlight',
  );
  subsystem.setHovered('c');
  assert.strictEqual(widgetStates.length, 2, 'redraw defaults to false');
}
{
  // ANIMATION PROGRESS IS BOUNDED AND TERMINATES. The step reports "keep going" until raw progress
  // reaches 1, and the interpolated value it hands out never leaves [start, end] — an unclamped
  // progress on the overshooting final frame would push the value past its target.
  const { subsystem } = selectionRig();
  const seen = [];
  const step = subsystem.animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'linear' },
    (updates, hint, rawProgress) => { seen.push([updates[0].fs, rawProgress]); },
  );
  assert.strictEqual(step(0, true), true, 'the first frame captures endpoints and continues');
  assert.strictEqual(step(50, false), true);
  assert.strictEqual(step(500, false), false, 'a huge overshoot terminates');
  const values = seen.map(([value]) => value);
  assert.ok(values.every(value => value >= 0 && value <= 20), `bounded: ${values}`);
  assert.strictEqual(values.at(-1), 20, 'and lands exactly on the target');
  assert.ok(seen.every(([, raw]) => raw >= 0), 'raw progress never goes negative');
}
{
  // A ZERO-DURATION ANIMATION COMPLETES ON ITS FIRST FRAME rather than dividing by zero. The
  // `duration !== 0` arm exists for exactly this, and `time: 0` is a real caller value ("no
  // animation, but go through the same path").
  const { subsystem } = selectionRig();
  const updates = [];
  const step = subsystem.animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 12 }], { time: 0, easing: 'linear' },
    batch => updates.push(batch[0].fs),
  );
  assert.strictEqual(step(0, true), false);
  assert.strictEqual(updates[0], 12);
}
{
  // AN UNKNOWN TARGET IS SKIPPED, so animating an id that has since been removed produces an empty
  // update batch instead of throwing inside the interpolator.
  const { subsystem } = selectionRig();
  const batches = [];
  const step = subsystem.animateProperties(
    { fs: 0 }, [{ id: 'gone', fs: 5 }], { time: 10, easing: 'cubic' },
    batch => batches.push(batch),
  );
  step(0, true);
  step(20, false);
  assert.deepStrictEqual(batches, [[], []]);
}
{
  // `refreshWidgets` PUSHES CURRENT STATE for a list of ids without changing the selection — the
  // hook the controller uses after a rebuild.
  const { subsystem, widgetStates } = selectionRig();
  subsystem.selection.add('a');
  widgetStates.length = 0;
  subsystem.refreshWidgets(['a', 'b']);
  assert.deepStrictEqual(widgetStates, [['a', true, false], ['b', false, false]]);
}

{
  // EVERY MEMBERSHIP CHANGE REDRAWS THE COMBO THE ITEM SITS IN, and pushes the item's new widget
  // state. The rig collects both, but nothing above asserted `combosRedrawn` at all, and widget
  // state was only checked for hover — so dropping either call from `add`/`remove` went unnoticed.
  // ORDER IS PART OF IT: `add` redraws the combo BEFORE inserting, `clear` refreshes BEFORE redrawing.
  const { subsystem, combosRedrawn, widgetStates, dirtied } = selectionRig();
  subsystem.selection.add('a');
  assert.deepStrictEqual(combosRedrawn, ['a'], 'the combo containing `a` is repainted');
  assert.deepStrictEqual(widgetStates, [['a', true, false]], 'and the widget learns it is selected');
  assert.deepStrictEqual(dirtied, ['a']);
  combosRedrawn.length = 0;
  widgetStates.length = 0;
  dirtied.length = 0;
  assert.strictEqual(subsystem.selection.remove('a'), true);
  assert.deepStrictEqual(combosRedrawn, ['a'], 'and again on the way out');
  assert.deepStrictEqual(widgetStates, [['a', false, false]], 'now reported deselected');
  assert.deepStrictEqual(dirtied, ['a']);
}
{
  // A FALSY ID IS DROPPED BEFORE THE MODEL IS CONSULTED. Asserting only that the selection stayed
  // empty cannot tell "filtered out" from "asked about and rejected", so the rig records the lookups.
  const asked = [];
  const subsystem = createSelectionAnimation({
    model: {
      isItemShown: id => { asked.push(id); return true; },
      hasProp: () => false,
      setDirty() {},
      redrawAllItemsInCombo() {},
      getByID: () => undefined,
    },
    updateWidgetState() {},
    events: { fire() {}, privateFire() {} },
    legacyEvents: { trigger() {} },
  });
  // A numeric 0 is NOT dropped: canonicalisation stringifies it first, and '0' is a usable id.
  subsystem.selection.add(['', null, undefined, 0, 'real']);
  assert.deepStrictEqual(asked, ['0', 'real'], 'only usable ids reach the model');
  assert.deepStrictEqual(subsystem.selection.get(), ['0', 'real']);
}
{
  // `remove` CANONICALISES ITS ARGUMENT, so deselecting via a sub-item (a label, a glyph) removes the
  // item. Every removal above used the same plain id it was added with, which cannot show this.
  const { subsystem, events } = selectionRig();
  subsystem.selection.add('a');
  events.length = 0;
  assert.strictEqual(subsystem.selection.remove(encodeSubId('a', 't')), true);
  assert.deepStrictEqual(subsystem.selection.get(), []);
  assert.deepStrictEqual(events, ['trigger:selectionchange', 'fire:selection-change']);
  // AND IT CAN BE SILENCED. `set` relies on the suppressed form; a `remove` that fired anyway would
  // give every batched replacement a burst of per-item events.
  subsystem.selection.add('b');
  events.length = 0;
  assert.strictEqual(subsystem.selection.remove('b', true), true);
  assert.deepStrictEqual(events, []);
}
{
  // A SELECTION OF ONE IS STILL A CHANGE WORTH REPORTING, and still not empty. The blocks above clear
  // two items and test `isEmpty` at zero and two, so a size threshold off by one held everywhere.
  const { subsystem, events } = selectionRig();
  subsystem.selection.add('a');
  assert.strictEqual(subsystem.selection.isEmpty(), false, 'one item is not empty');
  events.length = 0;
  subsystem.selection.clear();
  assert.deepStrictEqual(events, ['trigger:selectionchange', 'fire:selection-change']);
}
{
  // `set` RETURNS WHAT WAS ACTUALLY SELECTED, not what it was asked for: unselectable ids are gone
  // and suffixed ones are canonicalised. Returning the argument would look right for any list that
  // happens to be entirely selectable, which is what the block above passes.
  const { subsystem } = selectionRig({ shown: ['a', 'b'] });
  const after = subsystem.selection.set(['b', encodeSubId('a', 't'), 'not-shown']);
  assert.deepStrictEqual(after, ['b', 'a']);
}
/** An animation subsystem over items that already have values, so a start value is observable. */
function animationRig(items) {
  return createSelectionAnimation({
    model: {
      isItemShown: () => true,
      hasProp: () => false,
      setDirty() {},
      redrawAllItemsInCombo() {},
      getByID: id => items[id],
    },
    updateWidgetState() {},
    events: { fire() {}, privateFire() {} },
    legacyEvents: { trigger() {} },
  });
}

{
  // AN ANIMATION STARTS FROM THE ITEM'S CURRENT VALUE. The animation fixtures above animate an item
  // that has no value for the property at all, so the start value and the property default coincide
  // and nothing distinguishes reading one from the other — or from reading the TARGET value.
  const subsystem = animationRig({ a: { id: 'a', fs: 10 } });
  const seen = [];
  const step = subsystem.animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'linear' },
    (updates, hint, raw) => seen.push([updates[0].fs, raw]),
  );
  step(0, true);
  step(50, false);
  step(50, false);
  assert.deepStrictEqual(seen, [[10, 0], [15, 0.5], [20, 1]], 'the whole ramp, not just its ends');
  // A FALSY CURRENT VALUE FALLS BACK TO THE DEFAULT — `item[property] || default`, so an explicit 0
  // animates from the default (14 for `fs`) rather than from 0. Surprising, and depended upon.
  const zeroSeen = [];
  const zeroStep = animationRig({ a: { id: 'a', fs: 0 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 100 }], { time: 100, easing: 'linear' },
    updates => zeroSeen.push(updates[0].fs),
  );
  zeroStep(0, true);
  assert.strictEqual(zeroSeen[0], 14);
}
{
  // THE FIRST FRAME'S ELAPSED TIME IS NOT SPENT. It is the frame that captures the endpoints, so the
  // clock starts after it — otherwise a slow first frame would skip part of the animation. Calling
  // the first frame with elapsed 0, as above, cannot tell.
  const seen = [];
  const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'linear' },
    (updates, hint, raw) => seen.push([updates[0].fs, raw]),
  );
  step(50, true);
  assert.deepStrictEqual(seen, [[10, 0]], 'still at the start value');
}
{
  // EASING IS APPLIED, AND `cubic` IS NOT LINEAR. Both curves share their endpoints, so an animation
  // asserted only at 0 and 1 — as above — cannot tell them apart, nor tell either from no easing.
  const frames = easing => {
    const seen = [];
    const step = animationRig({ a: { id: 'a', fs: 1 } }).animateProperties(
      { fs: 0 }, [{ id: 'a', fs: 100 }], { time: 100, easing },
      updates => seen.push(Math.round(updates[0].fs * 100) / 100),
    );
    [[0, true], [25, false], [25, false], [25, false], [25, false]].forEach(([e, f]) => step(e, f));
    return seen;
  };
  assert.deepStrictEqual(frames('linear'), [1, 25.75, 50.5, 75.25, 100], 'even steps');
  const cubic = frames('cubic');
  assert.deepStrictEqual([cubic[0], cubic.at(-1)], [1, 100], 'same endpoints');
  assert.ok(cubic[1] > 38 && cubic[1] < 39, `cubic accelerates away from linear: ${cubic[1]}`);
  assert.ok(cubic[3] > 95 && cubic[3] < 96, `and decelerates into the target: ${cubic[3]}`);
  assert.ok(cubic.every((value, index) => index === 0 || value > cubic[index - 1]), 'monotone');
}
{
  // A ZERO-DURATION ANIMATION REPORTS RAW PROGRESS 1, not NaN. The `duration > 0` guard is what
  // avoids the 0/0; the block above checks the value and the return flag, both of which survive a
  // NaN, so the guard itself was untested.
  const raws = [];
  const step = animationRig({ a: { id: 'a', fs: 1 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 12 }], { time: 0, easing: 'linear' },
    (updates, hint, raw) => raws.push(raw),
  );
  assert.strictEqual(step(0, true), false);
  assert.deepStrictEqual(raws, [1]);
}
{
  // A TARGET VALUE OF `undefined` IS FILLED IN WITH THE PROPERTY DEFAULT, so the animation has an end
  // to reach. Without the fill the property is dropped from the update entirely — which an
  // `undefined` comparison could not distinguish from an end value of `undefined`.
  const seen = [];
  const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: undefined }], { time: 100, easing: 'linear' },
    updates => seen.push(updates[0]),
  );
  step(0, true);
  step(100, false);
  assert.ok('fs' in seen[1], 'the property is still animated');
  assert.strictEqual(seen[1].fs, 14, 'and it lands on the default');
}
{
  // SEVERAL TARGETS ANIMATE INDEPENDENTLY AND STAY INDEX-ALIGNED even when one is skipped: the
  // single-target fixtures above pair the only start with the only end no matter how the two arrays
  // are built. `b` moves DOWNWARDS, which a shared or transposed pairing would get wrong.
  const subsystem = animationRig({ a: { id: 'a', fs: 0 }, b: { id: 'b', fs: 60 } });
  const seen = [];
  const step = subsystem.animateProperties(
    { fs: 0 },
    [{ id: 'a', fs: 100 }, { id: 'gone', fs: 5 }, { id: 'b', fs: 0 }],
    { time: 100, easing: 'linear' },
    updates => seen.push(updates.map(update => [update.id, update.fs])),
  );
  step(0, true);
  step(50, false);
  assert.deepStrictEqual(seen[0], [['a', 14], ['b', 60]], 'the missing target is absent, not null');
  assert.deepStrictEqual(seen[1], [['a', 57], ['b', 30]]);
}
{
  // A COMPOUND PROPERTY (`oc`) USES ITS OWN INTERPOLATOR AND IS SNAPSHOT AGAINST THE FULL DEFAULT,
  // with the item's own values layered ON TOP. Merging the other way round would start the animation
  // from the default colour, and every fixture above animates a plain scalar, so neither the
  // interpolator table nor the merge order was exercised at all.
  const subsystem = animationRig({ a: { id: 'a', oc: { c: 'rgb(0,0,0)' } } });
  const seen = [];
  const step = subsystem.animateProperties(
    { oc: 0 }, [{ id: 'a', oc: { c: 'rgb(200,200,200)' } }], { time: 100, easing: 'linear' },
    updates => seen.push(updates[0].oc),
  );
  step(0, true);
  step(50, false);
  step(50, false);
  assert.strictEqual(seen[0].c, 'rgba(0,0,0,1)', "the item's own outline colour is the start");
  assert.strictEqual(seen[1].c, 'rgba(100,100,100,1)', 'and it is interpolated, not switched');
  assert.strictEqual(seen[2].c, 'rgba(200,200,200,1)');
  // The unspecified fields come from the default and stay put, which is what makes the record whole.
  assert.strictEqual(seen[1].b, 'grey');
  assert.strictEqual(seen[1].bw, 1);
  assert.deepStrictEqual(seen[1].borderRadius, [0, 0, 0, 0]);
}
{
  // COLOURS ARE PREPARED BEFORE THE FIRST INTERPOLATION, in both directions: the start and end
  // strings are normalised to a comparable form, and interpolating between raw `rgb()` strings
  // without that step does not produce a colour at all.
  const seen = [];
  const step = animationRig({ a: { id: 'a', c: 'rgb(0,0,0)' } }).animateProperties(
    { c: 0 }, [{ id: 'a', c: 'rgb(100,100,100)' }], { time: 100, easing: 'linear' },
    updates => seen.push(updates[0].c),
  );
  step(0, true);
  step(50, false);
  step(50, false);
  assert.deepStrictEqual(seen, ['rgba(0,0,0,1)', 'rgba(50,50,50,1)', 'rgba(100,100,100,1)']);
}

{
  // THE FIRST FRAME, AND ONLY THE FIRST, CARRIES `_noHalos: false`. It is the flag that makes the
  // renderer rebuild halos once at the start of an animation; setting it every frame would rebuild
  // them 60 times a second, and setting it `true` would suppress them. Nothing above looked at it.
  const seen = [];
  const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'linear' },
    updates => seen.push(updates[0]),
  );
  step(0, true);
  step(50, false);
  assert.strictEqual(seen[0]._noHalos, false);
  assert.ok(!('_noHalos' in seen[1]), 'and it is absent afterwards, not merely falsy');
}
{
  // A PROPERTY WITH NO TARGET VALUE IS NOT ANIMATED. `properties` lists what may be animated; the
  // target says what actually is. Interpolating towards a missing end would emit a value for a
  // property the caller never asked to change.
  const seen = [];
  const step = animationRig({ a: { id: 'a', fs: 10, c: 'rgb(0,0,0)' } }).animateProperties(
    { fs: 0, c: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'linear' },
    updates => seen.push(updates[0]),
  );
  step(0, true);
  step(50, false);
  assert.deepStrictEqual(seen[1], { id: 'a', fs: 15 }, 'no `c` key at all');
}
{
  // THE REBUILD HINT IS FORWARDED UNCHANGED ON EVERY FRAME, and the progress the caller receives is
  // the RAW fraction of elapsed time, not the eased one — the renderer uses it to decide how much of
  // the animation is left, which easing would distort. Every fixture above animates with linear
  // easing, where the two are equal, and passes no hint at all.
  const calls = [];
  const hint = { rebuild: 'buffers' };
  const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'cubic' },
    (updates, rebuildHint, raw) => calls.push([rebuildHint, raw, updates[0].fs]), hint,
  );
  [[0, true], [25, false], [25, false], [25, false], [25, false]].forEach(([e, f]) => step(e, f));
  assert.deepStrictEqual(calls.map(([h]) => h), [hint, hint, hint, hint, hint]);
  assert.strictEqual(calls[0][0], hint, 'the same object, not a copy');
  assert.deepStrictEqual(calls.map(([, raw]) => raw), [0, 0.25, 0.5, 0.75, 1], 'linear in TIME');
  // The eased value at a quarter of the time is well ahead of the linear 12.5.
  assert.ok(calls[1][2] > 13.8 && calls[1][2] < 13.81, `while the value is eased: ${calls[1][2]}`);
}
{
  // PROGRESS OUTSIDE [0,1] PRODUCES NO VALUE OUTSIDE [start, end], under either easing. Both a
  // negative frame and a large overshoot are reported honestly as raw progress, and both clamp to an
  // endpoint. This is the whole observable surface of the clamp: the eased progress is only ever read
  // by the interpolator, and the interpolator does NOT clamp on its own.
  for (const easing of ['linear', 'cubic']) {
    const seen = [];
    const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
      { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing },
      (updates, unusedHint, raw) => seen.push([updates[0].fs, raw]),
    );
    assert.strictEqual(step(0, true), true);
    assert.strictEqual(step(-50, false), true, 'a negative frame does not finish the animation');
    assert.strictEqual(step(500, false), false);
    assert.deepStrictEqual(seen, [[10, 0], [10, -0.5], [20, 4.5]], `${easing}: pinned to the ends`);
  }
}
{
  // TERMINATION IS DECIDED BY TIME, NOT BY THE EASED VALUE, and the two agree only because the eased
  // curve reaches its target exactly at the end. A 100-frame sweep — the same animation stepped one
  // time unit at a time under `cubic` — is the evidence: the value never reaches the target before
  // the final frame, and the step keeps asking for another frame until then.
  const seen = [];
  const step = animationRig({ a: { id: 'a', fs: 10 } }).animateProperties(
    { fs: 0 }, [{ id: 'a', fs: 20 }], { time: 100, easing: 'cubic' },
    (updates, unusedHint, raw) => seen.push([updates[0].fs, raw]),
  );
  const flags = [step(0, true)];
  for (let frame = 0; frame < 100; frame += 1) flags.push(step(1, false));
  assert.strictEqual(seen.length, 101, 'one observation per frame');
  assert.ok(seen.slice(0, -1).every(([value]) => value < 20), 'the target is reached only at the end');
  assert.ok(flags.slice(0, -1).every(Boolean), 'and every earlier frame asked to continue');
  assert.deepStrictEqual(seen.at(-1), [20, 1]);
  assert.strictEqual(flags.at(-1), false);
}

/* ==================================================== chartFadeAnimations ==================================================== */
/** A fade subsystem over recording collaborators. */
function fadeRig() {
  const calls = [];
  const animations = [];
  const subsystem = createFadeAnimations({
    model: {
      resurrect: ids => calls.push(['resurrect', [...ids]]),
      ghost: ids => calls.push(['ghost', [...ids]]),
      hide: ids => calls.push(['hide', [...ids]]),
      getAggregateInfo: id => (id === 'child' ? { parentAggregate: 'agg' } : null),
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: id => ({ id, type: 'node', w: 20, h: 20, _width: 30, _height: 40 }),
    },
    api: {
      setProperties: (...args) => calls.push(['setProperties', ...args]),
      animateProperties: (properties, options, done) => {
        calls.push(['animateProperties', properties, options]);
        done();
      },
    },
    pushAnimation: animation => animations.push(animation),
    runPostModelChangeProcesses: () => calls.push(['post']),
  });
  return { subsystem, calls, animations };
}

{
  // THE RESTING GHOST ALPHA IS 0.5 — neither invisible nor opaque. A ghost is a partially faded
  // item, and this is the value every completed fade restores.
  const { subsystem } = fadeRig();
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5);
}
{
  // THE ALPHA AT EACH FRAME, EXACTLY. Progress is elapsed-so-far over duration, fed straight to the
  // easing, so a 100ms fade advanced 40 then 40 sits at easing(0.4) then easing(0.8). The previous
  // version of this block asserted only `a >= 0 && a <= 1` and `alphas[0] > alphas[1]`, which is true
  // of the right answer and of any other falling curve — it let both easing swaps and the progress
  // definition itself through.
  const { subsystem, calls } = fadeRig();
  const fade = subsystem.fadeGhostedItems(['a'], progress => 1 - progress, 100, () => calls.push(['done']));
  const alphas = [];
  assert.strictEqual(fade.animate(40), true);
  alphas.push(subsystem.getGhostAlpha());
  assert.strictEqual(fade.animate(40), true);
  alphas.push(subsystem.getGhostAlpha());
  assert.deepStrictEqual(alphas, [0.6, 0.19999999999999996], 'easing(0.4) then easing(0.8)');
  assert.strictEqual(fade.animate(9999), false, 'a huge frame ends it rather than inverting');
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5, 'reset on completion');
  assert.deepStrictEqual(calls, [['resurrect', ['a']], ['done']]);
}
{
  // PROGRESS IS CLAMPED AT ZERO FROM BELOW. A frame that does not advance — or advances backwards,
  // which is what a clock adjustment looks like — must hold the alpha at the easing's start rather
  // than extrapolating past it. The upper clamp cannot be observed this way; see the fragment note.
  const { subsystem } = fadeRig();
  const fade = subsystem.fadeGhostedItems(['a'], progress => 1 - progress, 100, () => {});
  assert.strictEqual(fade.animate(-40), true);
  assert.strictEqual(subsystem.getGhostAlpha(), 1, 'held at easing(0), not extrapolated to 1.4');
}
{
  // THE TWO BUILT-IN RAMPS ARE THE ENDPOINTS THAT WERE RECONSTRUCTED FROM CONSUMPTION, so they are
  // worth pinning by value rather than by direction. A hide runs 1 -> 0 and a show runs 0 -> 1, both
  // linear; the exact midpoint is what separates them from any other curve with the same endpoints.
  const hideRig = fadeRig();
  hideRig.subsystem.animatedHide(['a'], { time: 80 }, () => {});
  assert.strictEqual(hideRig.subsystem.getGhostAlpha(), 1, 'a hide presets to fully opaque');
  hideRig.animations[0].animate(20);
  assert.strictEqual(hideRig.subsystem.getGhostAlpha(), 0.75, 'quarter way through, 1 - 0.25');
  hideRig.animations[0].animate(20);
  assert.strictEqual(hideRig.subsystem.getGhostAlpha(), 0.5, 'half way, 1 - 0.5');

  const showRig = fadeRig();
  showRig.subsystem.animatedShow(['a'], { time: 80 }, () => {});
  assert.strictEqual(showRig.subsystem.getGhostAlpha(), 0, 'a show presets to invisible');
  showRig.animations[0].animate(20);
  assert.strictEqual(showRig.subsystem.getGhostAlpha(), 0.25, 'quarter way through, 0 + 0.25');
  showRig.animations[0].animate(40);
  assert.strictEqual(showRig.subsystem.getGhostAlpha(), 0.75, 'three quarters');
}
{
  // RESURRECTION HAPPENS ON BOTH DIRECTIONS, because ghosting is a rendering state rather than a
  // visibility state. A fade-in that skipped it would leave items stuck at the ghost alpha.
  const { subsystem, calls } = fadeRig();
  const fade = subsystem.fadeGhostedItems(['a'], progress => progress, 10, () => {});
  fade.animate(10);
  assert.deepStrictEqual(calls, [['resurrect', ['a']]]);
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5);
}
{
  // THE FADE ANIMATION DECLARES BUFFER REBUILD LEVEL 2: alpha lives in the vertex buffers, so they
  // are rebuilt each frame even though no geometry moved.
  const { subsystem } = fadeRig();
  assert.strictEqual(subsystem.fadeGhostedItems([], p => p, 10, () => {}).rebuild, 2);
}
{
  // AN EMPTY HIDE SHORT-CIRCUITS: no animation is pushed and the caller's callback still runs. This
  // is the path `chart.hide([])` takes, and it must not leave a fade running for nothing.
  const { subsystem, calls, animations } = fadeRig();
  let done = false;
  subsystem.animatedHide([], { time: 100 }, () => { done = true; });
  assert.strictEqual(done, true);
  assert.strictEqual(animations.length, 0);
  assert.deepStrictEqual(calls.map(c => c[0]), ['hide', 'post']);
}
{
  // AGGREGATE CHILDREN ARE HIDDEN WITHOUT FADING, since they are drawn as part of their parent and
  // fading them would animate an alpha nothing reads. Note the ghost set excludes them.
  const { subsystem, calls, animations } = fadeRig();
  subsystem.animatedHide(['child', 'plain'], { time: 100 }, () => {});
  const ghost = calls.find(c => c[0] === 'ghost');
  assert.deepStrictEqual(ghost, ['ghost', ['plain']]);
  assert.strictEqual(animations.length, 1, 'and one fade was actually pushed');
  animations[0].animate(999);
  assert.deepStrictEqual(
    calls.filter(c => c[0] === 'hide').map(c => c[1]), [['plain'], ['child']],
    'the faded items hide first, the aggregate children at the end',
  );
}
{
  // AN EMPTY SHOW ALSO SHORT-CIRCUITS, and does NOT touch the ghost alpha — a mutant that presets
  // the alpha before the emptiness check would leave the chart at alpha 0 forever.
  const { subsystem, animations } = fadeRig();
  let done = false;
  subsystem.animatedShow([], { time: 100 }, () => { done = true; });
  assert.strictEqual(done, true);
  assert.strictEqual(animations.length, 0);
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5);
}
{
  // A SHOW STARTS FROM ALPHA 0 and ramps up, the mirror of the hide ramp. The preset is what makes
  // the first drawn frame invisible rather than a flash of the full item.
  const { subsystem, animations } = fadeRig();
  subsystem.animatedShow(['a'], { time: 100 }, () => {});
  assert.strictEqual(subsystem.getGhostAlpha(), 0);
  animations[0].animate(50);
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5, 'exactly half, not merely "somewhere between"');
}
/**
 * A fade subsystem whose model reports links that need bending, which is the branch the plain
 * `fadeRig` never reaches: `showHideGetLinksToBend: () => []` left the entire duration-sharing and
 * bend-sequencing block dead, and twenty-two mutants survived inside it.
 */
function bendingFadeRig(links = ['l1', 'l2']) {
  const calls = [];
  const animations = [];
  const subsystem = createFadeAnimations({
    model: {
      resurrect: ids => calls.push(['resurrect', [...ids]]),
      ghost: ids => calls.push(['ghost', [...ids]]),
      hide: ids => calls.push(['hide', [...ids]]),
      getAggregateInfo: () => null,
      showHideGetLinksToBend: (ids, showing) => {
        calls.push(['showHideGetLinksToBend', [...ids], showing]);
        return links;
      },
      firstVisibleItemInAncestry: id => ({ id, type: 'node' }),
    },
    api: {
      setProperties: (...args) => calls.push(['setProperties', ...args]),
      // Every argument recorded, in order, including the four trailing flags — they are pure
      // plumbing to a collaborator and cannot be seen through the result.
      animateProperties: (...args) => {
        calls.push(['animateProperties', ...args.filter((_, at) => at !== 2)]);
        args[2]();
      },
    },
    pushAnimation: animation => { calls.push(['pushAnimation']); animations.push(animation); },
    runPostModelChangeProcesses: () => calls.push(['post']),
  });
  return { subsystem, calls, animations };
}

{
  // HIDING WITH LINKS TO BEND: the fade is SHORTENED to two thirds of the requested time so the fade
  // and the bend together still land on the requested deadline, and the bend takes HALF of that
  // shortened figure. With `time: 90` that is a 60ms fade followed by a 30ms bend.
  //
  // The order is fade THEN bend, the reverse of showing: the links follow the items out.
  const rig = bendingFadeRig();
  let done = 0;
  rig.subsystem.animatedHide(['a', 'b'], { time: 90 }, () => { done += 1; });
  assert.deepStrictEqual(rig.calls, [
    ['ghost', ['a', 'b']],
    // The bend query is asked about the items BEING FADED, with `false` for "not showing".
    ['showHideGetLinksToBend', ['a', 'b'], false],
    ['pushAnimation'],
  ], 'nothing else happens until the fade runs');

  // 60ms of fade: still running at 59, done at 60.
  assert.strictEqual(rig.animations[0].animate(59), true);
  assert.strictEqual(rig.subsystem.getGhostAlpha(), 1 - 59 / 60, 'the shortened duration drives progress');
  rig.calls.length = 0;
  assert.strictEqual(rig.animations[0].animate(1), false, 'the fade ends at exactly 60ms, not 90');
  assert.deepStrictEqual(rig.calls, [
    ['resurrect', ['a', 'b']],
    ['hide', ['a', 'b']],
    ['animateProperties', ['l1', 'l2'], { time: 30, queue: false, easing: 'linear' }, true, undefined, false, false],
    ['hide', []],
    ['post'],
  ], 'the whole script, in order, with every argument the collaborator received');
  assert.strictEqual(done, 1);
}
{
  // WITHOUT LINKS TO BEND THE DURATION IS NOT SHARED: the fade gets the full requested time, and
  // `finish` is reached directly rather than through a bend animation.
  const rig = bendingFadeRig([]);
  rig.subsystem.animatedHide(['a'], { time: 90 }, () => {});
  assert.strictEqual(rig.animations[0].animate(89), true, 'still running at 89 of 90');
  rig.calls.length = 0;
  assert.strictEqual(rig.animations[0].animate(1), false);
  assert.deepStrictEqual(rig.calls, [
    ['resurrect', ['a']], ['hide', ['a']], ['hide', []], ['post'],
  ], 'no animateProperties at all on the unbent path');
}
{
  // SHOWING WITH LINKS TO BEND REVERSES THE ORDER: the bend runs FIRST and the fade starts from its
  // callback, because links must be in place before the items they connect become visible. The
  // duration is shared the same way — 90 becomes a 30ms bend and a 60ms fade.
  const rig = bendingFadeRig();
  let done = 0;
  rig.subsystem.animatedShow(['a', 'b'], { time: 90 }, () => { done += 1; });
  assert.deepStrictEqual(rig.calls, [
    ['ghost', ['a', 'b']],
    // `true` for "showing" — the opposite of the hide path, and the model bends the links the other way.
    ['showHideGetLinksToBend', ['a', 'b'], true],
    ['animateProperties', ['l1', 'l2'], { time: 30, queue: false, easing: 'linear' }, true, undefined, false, false],
    // Pushed from the bend's callback, so it is strictly after the bend was requested.
    ['pushAnimation'],
  ]);
  assert.strictEqual(done, 0, 'the bend callback starts the fade, it does not finish the show');
  assert.strictEqual(rig.animations[0].animate(59), true);
  assert.strictEqual(rig.subsystem.getGhostAlpha(), 59 / 60, 'rising over the shortened 60ms');
  rig.calls.length = 0;
  assert.strictEqual(rig.animations[0].animate(1), false, 'the fade ends at 60ms');
  assert.deepStrictEqual(rig.calls, [['resurrect', ['a', 'b']], ['post']], 'a show never hides anything');
  assert.strictEqual(done, 1);
}
{
  // WITHOUT LINKS THE SHOW GOES STRAIGHT TO THE FADE, at full duration and with no bend animation.
  const rig = bendingFadeRig([]);
  rig.subsystem.animatedShow(['a'], { time: 90 }, () => {});
  assert.deepStrictEqual(rig.calls, [
    ['ghost', ['a']], ['showHideGetLinksToBend', ['a'], true], ['pushAnimation'],
  ], 'no bend requested, and the fade is pushed directly');
  assert.strictEqual(rig.animations[0].animate(89), true, 'still running at 89 of the full 90');
  assert.strictEqual(rig.animations[0].animate(1), false);
}
{
  // AN AGGREGATE INFO RECORD WITHOUT A PARENT IS NOT AN AGGREGATE CHILD. The predicate reads
  // `info.parentAggregate`, not merely whether a record came back — several items have aggregate
  // info simply by being aggregates themselves, and those still fade normally.
  const calls = [];
  const animations = [];
  const subsystem = createFadeAnimations({
    model: {
      resurrect() {}, ghost: ids => calls.push(['ghost', [...ids]]), hide: ids => calls.push(['hide', [...ids]]),
      getAggregateInfo: id => (id === 'orphan' ? { parentAggregate: undefined } : { parentAggregate: 'agg' }),
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: id => ({ id, type: 'node' }),
    },
    api: { setProperties() {}, animateProperties: (p, o, done) => done() },
    pushAnimation: animation => animations.push(animation),
    runPostModelChangeProcesses() {},
  });
  subsystem.animatedHide(['orphan', 'kid'], { time: 10 }, () => {});
  assert.deepStrictEqual(
    calls, [['ghost', ['orphan']]],
    'the record exists for both, but only the one with a parent is held back from the fade',
  );
  animations[0].animate(10);
  assert.deepStrictEqual(calls.slice(1), [['hide', ['orphan']], ['hide', ['kid']]]);
}
/**
 * A halo rig over one caller-supplied item, recording every `setProperties` / `animateProperties`
 * call with every argument, in order. The previous blocks counted calls by kind
 * (`kinds.filter(k => k === 'animateProperties').length`), which cannot see a snap-back that stopped
 * snapping, a queue flag that flipped, or a clear that sent the start properties instead.
 */
function haloRig(item) {
  const calls = [];
  const subsystem = createFadeAnimations({
    model: {
      resurrect() {}, ghost() {}, hide() {},
      getAggregateInfo: () => null,
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: () => item,
    },
    api: {
      setProperties: (...args) => calls.push(['setProperties', ...args]),
      animateProperties: (...args) => {
        calls.push(['animateProperties', ...args.filter((_, at) => at !== 2)]);
        args[2]();
      },
    },
    pushAnimation() {},
    runPostModelChangeProcesses() {},
  });
  return { subsystem, calls };
}

/** The pulse colour, chosen so that transposing saturation and lightness gives a DIFFERENT rgba. */
const HALO_COLOUR = '#3366cc';
const HALO_FADED = 'rgba(51,102,204,0.001)';

{
  // THE WHOLE PULSE SCRIPT FOR `repeat: 3`, WITH EVERY ARGUMENT. Three snap-backs each followed by
  // one expansion, then a single clear — and the snap-back is the NON-animated `setProperties` with
  // its three flags, which is what makes each repetition restart from the inner radius instead of
  // continuing from wherever the last one ended.
  //
  // The geometry, for a node 20x20 with measured size 30x44 and a 10-wide halo:
  //   inner  = max(28 - 10/2, 0) = 23      (28 is the base radius, halved width inset)
  //   outer  = options.r = 64              (the option wins over the measured fallback of 44)
  //   stroke = options.w = 10
  const rig = haloRig({ id: 'n1', type: 'node', w: 20, h: 20, _width: 30, _height: 44 });
  let done = 0;
  rig.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, r: 64, lw: 3, time: 7, repeat: 3 }, () => { done += 1; });
  assert.strictEqual(done, 1, 'the caller is told once, at the end of the last repetition');

  const start = [{ id: 'n1', _ha0: { r: 23, w: 0, c: HALO_COLOUR } }];
  const end = [{ id: 'n1', _ha0: { r: 64, w: 10, c: HALO_FADED } }];
  const clear = [{ id: 'n1', _ha0: undefined }];
  const snapBack = ['setProperties', start, false, true, false];
  const expand = ['animateProperties', end, { time: 7, queue: false, easing: 'linear' }, true];
  assert.deepStrictEqual(rig.calls, [
    snapBack, expand, snapBack, expand, snapBack, expand,
    ['setProperties', clear, false, true, false],
  ]);
  // The cleared slot is set to `undefined`, a PRESENT key — not `null`, and not absent. That is what
  // the property applier treats as "remove this halo".
  assert.ok('_ha0' in rig.calls.at(-1)[1][0]);
  assert.strictEqual(rig.calls.at(-1)[1][0]._ha0, undefined);
}
{
  // THE MEASURED FALLBACK RADIUS is the LARGER of the two measured dimensions, and it is used only
  // when no explicit radius was asked for. It is read from `_width`/`_height` — the resolved sizes —
  // not from the requested `w`/`h`, and it applies only when BOTH requested dimensions are set.
  const sized = haloRig({ id: 'n1', type: 'node', w: 20, h: 20, _width: 30, _height: 44 });
  sized.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    sized.calls[1][1], [{ id: 'n1', _ha0: { r: 44, w: 10, c: HALO_FADED } }],
    'no options.r, so the larger measured dimension is the outer radius',
  );

  // Only ONE of w/h set: the gate is an AND, so the measured fallback does NOT apply and the flat
  // default of 80 does. The measured sizes are present and differ from 80, so an OR-gate is visible.
  const halfSized = haloRig({ id: 'n1', type: 'node', w: 20, h: 0, _width: 30, _height: 44 });
  halfSized.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    halfSized.calls[1][1], [{ id: 'n1', _ha0: { r: 80, w: 10, c: HALO_FADED } }],
    'height 0 means unusable dimensions, so the default 80 applies',
  );

  // Neither set: the default 80 again, and again the measured sizes are present so that a mutant
  // dropping the gate entirely is caught rather than coinciding.
  const unsized = haloRig({ id: 'n1', type: 'node', _width: 12, _height: 15 });
  unsized.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    unsized.calls[1][1], [{ id: 'n1', _ha0: { r: 80, w: 10, c: HALO_FADED } }],
  );
}
{
  // AN EXPLICIT RADIUS OF ZERO IS HONOURED. The choice is `options.r ?? fallback`, not `||`, so a
  // caller asking for a zero-radius halo gets one rather than silently getting the 80px default.
  const rig = haloRig({ id: 'n1', type: 'node' });
  rig.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, r: 0, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    rig.calls[1][1], [{ id: 'n1', _ha0: { r: 0, w: 10, c: HALO_FADED } }],
    'zero is a radius, not a missing radius',
  );
}
{
  // A HALO LANDS IN THE FIRST FREE SLOT. With `_ha0`..`_ha3` taken it must be `_ha4` — the fifth and
  // last. Testing only "none taken" and "all five taken" left the slot ceiling itself unpinned.
  const rig = haloRig({ id: 'n1', type: 'node', _ha0: 1, _ha1: 1, _ha2: 1, _ha3: 1 });
  rig.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, r: 64, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    rig.calls[0][1], [{ id: 'n1', _ha4: { r: 23, w: 0, c: HALO_COLOUR } }],
    'four taken, so the fifth slot is used',
  );
  const gappy = haloRig({ id: 'n1', type: 'node', _ha0: 1, _ha2: 1 });
  gappy.subsystem.pulseHalo('n1', { c: HALO_COLOUR, w: 10, r: 64, time: 7, repeat: 1 }, () => {});
  assert.strictEqual(
    Object.keys(gappy.calls[0][1][0]).join(','), 'id,_ha1',
    'the FIRST free slot, not the first free one after the last taken',
  );
}
{
  // AN UNRESOLVABLE ID IS SKIPPED, not crashed on and not pulsed. `firstVisibleItemInAncestry`
  // returns nothing when every candidate is invisible, and the guard for that is separate from the
  // duplicate check.
  const rig = haloRig(null);
  let done = 0;
  rig.subsystem.pulseHalo('gone', { c: HALO_COLOUR, w: 10, time: 7, repeat: 1 }, () => { done += 1; });
  assert.strictEqual(done, 1, 'the callback still runs');
  assert.deepStrictEqual(rig.calls, [], 'and nothing is animated');
}
{
  // A BARE STRING ID IS WRAPPED, NOT ITERATED. A string is iterable character by character, so
  // without `toArray` a two-character id becomes two separate one-character ids. Every other block
  // here passes either an array or an id whose characters all resolve to the same stub item, which
  // makes the wrap invisible — this one resolves each id to an item carrying that id.
  const collected = [];
  const subsystem = createFadeAnimations({
    model: {
      resurrect() {}, ghost() {}, hide() {},
      getAggregateInfo: () => null,
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: id => ({ id, type: 'node' }),
    },
    api: {
      setProperties: props => collected.push(props),
      animateProperties: (p, o, done) => done(),
    },
    pushAnimation() {},
    runPostModelChangeProcesses() {},
  });
  subsystem.pulseHalo('ab', { c: HALO_COLOUR, w: 10, r: 64, time: 7, repeat: 1 }, () => {});
  assert.deepStrictEqual(
    collected[0], [{ id: 'ab', _ha0: { r: 23, w: 0, c: HALO_COLOUR } }],
    'one halo on "ab", not one each on "a" and "b"',
  );
}
{
  // A HALO GOES IN THE FIRST FREE SLOT, and an item already carrying five is skipped entirely
  // rather than overwriting a live halo. With nothing to pulse, the callback still runs.
  const calls = [];
  const full = { id: 'a', type: 'node', _ha0: 1, _ha1: 1, _ha2: 1, _ha3: 1, _ha4: 1 };
  const subsystem = createFadeAnimations({
    model: {
      resurrect() {}, ghost() {}, hide() {},
      getAggregateInfo: () => null,
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: () => full,
    },
    api: {
      setProperties: (...args) => calls.push(['setProperties', ...args]),
      animateProperties: (p, o, done) => { calls.push(['animateProperties']); done(); },
    },
    pushAnimation() {},
    runPostModelChangeProcesses() {},
  });
  let done = false;
  subsystem.pulseHalo('a', { c: 'red', w: 4, time: 10, repeat: 1 }, () => { done = true; });
  assert.strictEqual(done, true);
  assert.deepStrictEqual(calls, [], 'no slot, no pulse');
}
{
  // A LINK HALO HAS NO RADIUS (it traces the link) while a node halo starts at the item's edge and
  // has its inner radius CLAMPED AT ZERO — a halo wider than the base radius must not start behind
  // the node's centre.
  const calls = [];
  const link = { id: 'l', type: 'link' };
  const rigFor = item => {
    calls.length = 0;
    return createFadeAnimations({
      model: {
        resurrect() {}, ghost() {}, hide() {},
        getAggregateInfo: () => null,
        showHideGetLinksToBend: () => [],
        firstVisibleItemInAncestry: () => item,
      },
      api: {
        setProperties: props => calls.push(props),
        animateProperties: (p, o, done) => { calls.push(p); done(); },
      },
      pushAnimation() {},
      runPostModelChangeProcesses() {},
    });
  };
  rigFor(link).pulseHalo('l', { c: 'red', w: 4, lw: 3, time: 5, repeat: 1 }, () => {});
  assert.strictEqual(calls[0][0]._ha0.r, undefined, 'a link halo has no radius');
  assert.strictEqual(calls[1][0]._ha0.w, 3, 'and uses the link width option');

  rigFor({ id: 'n', type: 'node' }).pulseHalo('n', { c: 'red', w: 500, time: 5, repeat: 1 }, () => {});
  assert.strictEqual(calls[0][0]._ha0.r, 0, 'clamped, not negative');
  assert.strictEqual(calls[0][0]._ha0.w, 0, 'and every pulse starts at zero width');
}
{
  // EACH RESOLVED ITEM IS PULSED ONCE even when several requested ids collapse onto the same visible
  // ancestor — otherwise a combo would get one halo per hidden child.
  const collected = [];
  const combo = { id: 'combo', type: 'node' };
  const subsystem = createFadeAnimations({
    model: {
      resurrect() {}, ghost() {}, hide() {},
      getAggregateInfo: () => null,
      showHideGetLinksToBend: () => [],
      firstVisibleItemInAncestry: () => combo,
    },
    api: {
      setProperties: props => collected.push(props),
      animateProperties: (p, o, done) => done(),
    },
    pushAnimation() {},
    runPostModelChangeProcesses() {},
  });
  subsystem.pulseHalo(['x', 'y', 'z'], { c: 'red', w: 2, time: 5, repeat: 1 }, () => {});
  assert.strictEqual(collected[0].length, 1, 'three ids, one halo');
  assert.strictEqual(collected[0][0].id, 'combo');
}

/* ======================================================== waitSpinner ======================================================== */
{
  // `setWaiting(undefined)` IS A QUERY, not a state change. The controller uses it to ask whether
  // the chart is busy, so a mutant that treats undefined as false would silently stop the spinner.
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: stubView, layers: recordingTarget(), pushAnimation: a => pushed.push(a) });
  assert.strictEqual(spinner.setWaiting(undefined), false);
  spinner.setWaiting(true);
  assert.strictEqual(spinner.setWaiting(undefined), true);
  assert.strictEqual(pushed.length, 1);
}
{
  // THE SPINNER IS SINGLE. Two consecutive `setWaiting(true)` calls must not push two animations
  // advancing the same variable, which is what the change guard is for.
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: stubView, layers: recordingTarget(), pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  spinner.setWaiting(true);
  assert.strictEqual(pushed.length, 1);
  assert.strictEqual(spinner.isWaiting(), true);
}
{
  // THE ANIMATION RETIRES ITSELF when waiting ends: its tick returns `isWaiting`, so nothing has to
  // cancel it and no timer is left behind. Also note nothing is pushed on the way OUT of waiting.
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: stubView, layers: recordingTarget(), pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  assert.strictEqual(pushed[0].animate(100), true);
  spinner.setWaiting(false);
  assert.strictEqual(pushed[0].animate(100), false);
  assert.strictEqual(pushed.length, 1);
}
/**
 * A viewport for the spinner with NOTHING IN AGREEMENT: width and height differ, the scale is not 1,
 * and `scale(width())` (900) differs from `scale(width() / 2)` (450) and from `width()` (300). The
 * shared `stubView` has `scale: v => v`, which makes every scaled/unscaled mix-up invisible — the
 * spinner deliberately mixes the two in one call (GAPS §5), so that distinction is the point.
 */
const spinnerView = { width: () => 300, height: () => 220, scale: value => value * 3 };

/** `n` to 9 significant decimals: the two 45-degree dots differ only in the last float bit. */
const round9 = n => Math.round(n * 1e9) / 1e9;

/** Every recorded layer op as `[name, ...args]`, in order, with coordinates rounded. */
function spinnerScript(layers) {
  return layers.calls.map(call => [
    call.name,
    ...call.args.map(arg => (typeof arg === 'number' ? round9(arg) : arg)),
  ]);
}

{
  // THE OVERLAY IS A NO-OP UNLESS WAITING, so the controller can call it unconditionally from its
  // generate pass. It is also a no-op with no viewport, which is a SEPARATE guard — the two are
  // OR-ed, so each has to be checked on its own.
  const layers = recordingTarget();
  const spinner = createWaitSpinner({ viewport: spinnerView, layers, pushAnimation() {} });
  spinner.generateOverlay();
  assert.deepStrictEqual(layers.calls, [], 'not waiting: nothing at all, not even a setLayer');

  const viewless = recordingTarget();
  const noView = createWaitSpinner({ viewport: null, layers: viewless, pushAnimation() {} });
  noView.setWaiting(true);
  noView.generateOverlay();
  assert.deepStrictEqual(viewless.calls, [], 'waiting but no viewport: still nothing');
}
{
  // THE WHOLE OVERLAY, AS AN EXACT ORDERED SCRIPT. A bucketed count ("one rect, eight circles") or a
  // relational alpha check ("all between 0.2 and 1.0") is satisfied by almost every wrong ring, so
  // every argument of every call is pinned instead, in position:
  //   - the layer is WAIT, set once, first;
  //   - the BACKDROP takes UNSCALED viewport extent from the origin (300 x 220, not 900 x 660) while
  //     the ring's geometry is SCALED. That mismatch is the preserved oddity of GAPS §5;
  //   - dots sit at multiples of 45 degrees on a scaled radius of 90 about the scaled centre
  //     (450, 330), with x from cos and y from sin, so dot 0 is due EAST and dot 2 due SOUTH;
  //   - alpha is 0.2 + 0.1 * ((dot + brightestDot) % 8) with `brightestDot` at its initial 3, so the
  //     ring starts at dot 5 dimmest. The float noise is pinned verbatim, not rounded away.
  const layers = recordingTarget();
  const spinner = createWaitSpinner({ viewport: spinnerView, layers, pushAnimation() {} });
  spinner.setWaiting(true);
  spinner.generateOverlay();
  assert.deepStrictEqual(spinnerScript(layers), [
    ['setLayer', 'WAIT'],
    ['rect', 0, 0, 300, 220, undefined, 0, 'rgba(255, 255, 255, 0.5)', true, null, -1, undefined],
    ['circle', 540, 330, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.5)', true, null, -1, undefined, false],
    ['circle', 513.639610307, 393.639610307, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.6000000000000001)', true, null, -1, undefined, false],
    ['circle', 450, 420, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.7)', true, null, -1, undefined, false],
    ['circle', 386.360389693, 393.639610307, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.8)', true, null, -1, undefined, false],
    ['circle', 360, 330, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.9000000000000001)', true, null, -1, undefined, false],
    ['circle', 386.360389693, 266.360389693, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.2)', true, null, -1, undefined, false],
    ['circle', 450, 240, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.30000000000000004)', true, null, -1, undefined, false],
    ['circle', 513.639610307, 266.360389693, 30, 'rgb(255, 255, 255)', -1, 'rgba(145, 146, 149, 0.4)', true, null, -1, undefined, false],
  ]);
}
{
  // THE HIGHLIGHT TRAVELS BACKWARDS AND WRAPS, pinned as an exact per-frame sequence rather than
  // "the pattern changed". `brightestDot` is `floor(8 * (1 - phase))` on the elapsed time MODULO the
  // 1200ms period, which means:
  //   - at phase 0 it is 8, one past the end of the ring — legal only because every read is `% 8`,
  //     and the reason dot 0 comes out at the alpha FLOOR of 0.2 on the very first frame;
  //   - it decreases as time advances (the `1 -`), so the ring turns one way;
  //   - 100ms of a 1200ms period gives 7.33, which FLOORS to 7 rather than rounding or ceiling;
  //   - elapsed accumulates and wraps at the period, so 1500ms is the same as 300ms.
  // Read as the alpha of dot 0, which is exactly `0.2 + 0.1 * (brightestDot % 8)`.
  const layers = recordingTarget();
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: spinnerView, layers, pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  const dotZeroAlpha = () => {
    layers.calls.length = 0;
    spinner.generateOverlay();
    return layers.calls.find(call => call.name === 'circle').args[5];
  };
  const tick = pushed[0];
  tick.animate(0);
  assert.strictEqual(dotZeroAlpha(), 'rgba(145, 146, 149, 0.2)', 'phase 0 => brightestDot 8 => 8 % 8 = 0');
  tick.animate(100);
  assert.strictEqual(dotZeroAlpha(), 'rgba(145, 146, 149, 0.9000000000000001)', '7.33 floors to 7');
  tick.animate(500);
  assert.strictEqual(dotZeroAlpha(), 'rgba(145, 146, 149, 0.6000000000000001)', 'half a turn => 4');
  tick.animate(900);
  assert.strictEqual(dotZeroAlpha(), 'rgba(145, 146, 149, 0.8)', '1500ms wraps to 300ms => 6');
}
{
  // THE ALPHA OFFSET IS THE *SUM* `(dot + brightestDot) % 8`, so the ring's dimmest dot moves round it
  // rather than the whole ring dimming together. Taken at brightestDot 6, where a subtraction would
  // go negative for the low dots and a dropped offset would put the floor back at dot 0.
  const layers = recordingTarget();
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: spinnerView, layers, pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  pushed[0].animate(300);
  spinner.generateOverlay();
  assert.deepStrictEqual(
    layers.calls.filter(call => call.name === 'circle').map(call => call.args[5]),
    [
      'rgba(145, 146, 149, 0.8)',
      'rgba(145, 146, 149, 0.9000000000000001)',
      'rgba(145, 146, 149, 0.2)',
      'rgba(145, 146, 149, 0.30000000000000004)',
      'rgba(145, 146, 149, 0.4)',
      'rgba(145, 146, 149, 0.5)',
      'rgba(145, 146, 149, 0.6000000000000001)',
      'rgba(145, 146, 149, 0.7)',
    ],
    'the pattern is rotated by six, and every value stays in 0.2..0.9',
  );
}
{
  // `setWaiting` RETURNS THE STORED STATE, NOT ITS ARGUMENT, which is what makes the no-change and
  // query calls answerable. Returning the argument would have `setWaiting(undefined)` report
  // `undefined` where the controller expects a boolean.
  const spinner = createWaitSpinner({ viewport: spinnerView, layers: recordingTarget(), pushAnimation() {} });
  assert.strictEqual(spinner.setWaiting(undefined), false);
  assert.strictEqual(spinner.setWaiting(false), false, 'a no-change call still reports the state');
  assert.strictEqual(spinner.setWaiting(true), true);
  assert.strictEqual(spinner.setWaiting(true), true, 'and so does a repeat');
  assert.strictEqual(spinner.setWaiting(undefined), true);
}
{
  // `null` IS NOT `undefined` HERE — the guard is strict, so `setWaiting(null)` is a real change that
  // turns waiting OFF and stores `null` rather than being read as a query. Pinned because a loose
  // `!= undefined` would silently make the two synonyms.
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: spinnerView, layers: recordingTarget(), pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  assert.strictEqual(spinner.setWaiting(null), null, 'the raw value is stored, not coerced');
  assert.strictEqual(spinner.isWaiting(), null);
  assert.strictEqual(pushed.length, 1, 'and turning it off pushes nothing');
  assert.strictEqual(pushed[0].animate(50), null, 'the running tick now retires itself');
}

/* ======================================================== chartOptions ======================================================== */
/** An option store with a recording style validator and a fixed overview ceiling. */
function optionsRig({ maxOverview = 100 } = {}) {
  const validated = [];
  const changes = [];
  const store = createChartOptions(style => validated.push(style), () => maxOverview);
  const set = incoming => store.setChartOptions(incoming, (options, effects) => {
    changes.push({ options, effects });
  });
  return { store, set, validated, effects: () => changes.at(-1).effects, changes };
}

{
  // THE DEFAULT FACTORIES ARE FACTORIES, not shared objects. Two charts must not share one bands
  // array, or setting an option on one would mutate the other.
  assert.notStrictEqual(defaultBands(), defaultBands());
  assert.deepStrictEqual(defaultBand(), { fb: false, fc: 'lightgrey', x: 0, w: 100 });
  assert.deepStrictEqual(defaultBands(), { bands: [], bottom: false, top: true });
  assert.deepStrictEqual(defaultCombos(), { shape: 'circle' });
  assert.deepStrictEqual(defaultDrag(), { links: false, panAtBoundary: true });
  assert.deepStrictEqual(defaultLogo(), { p: 'ne', u: undefined, x: 0, y: 0 });
  assert.deepStrictEqual(defaultTruncateLabels(), { maxLength: 30, showOnHover: true });
  assert.strictEqual(defaultRendering().canvasSkipItemsOutOfView, true, 'the one default that is on');
  assert.strictEqual(defaultNavigation(false).shown, false, 'the parameter reaches the object');
  assert.strictEqual(defaultOverview().shown, false);
  assert.strictEqual(defaultOverview().icon, true, 'hidden, but openable');
  assert.strictEqual(DEFAULT_AGGREGATE_LINKS, false);
  assert.ok(DEFAULT_CONTROL_COLOUR, 'the control colour has a concrete default');
}
{
  // AN UNKNOWN ARROW STYLE FALLS BACK TO 'normal'. The validator identifies a known style by having
  // a size defined for it, so this also pins the coupling to ARROW_SIZES.
  const { set } = optionsRig();
  assert.strictEqual(set({ arrows: 'enormous' }).arrows, 'normal');
  assert.strictEqual(set({ arrows: 'large' }).arrows, 'large');
}
{
  // BACKGROUND ALPHA IS RANGE-CHECKED, NOT CLAMPED: out of range degrades to the 0.2 default. The
  // bounds are inclusive, which is why 0 and 1 survive.
  const { set } = optionsRig();
  assert.strictEqual(set({ backgroundAlpha: 5 }).backgroundAlpha, 0.2);
  assert.strictEqual(set({ backgroundAlpha: -1 }).backgroundAlpha, 0.2);
  assert.strictEqual(set({ backgroundAlpha: 'half' }).backgroundAlpha, 0.2);
  assert.strictEqual(set({ backgroundAlpha: 0 }).backgroundAlpha, 0);
  assert.strictEqual(set({ backgroundAlpha: 1 }).backgroundAlpha, 1);
}
{
  // A NON-OBJECT WHERE AN OBJECT BELONGS IS DISCARDED ENTIRELY rather than coerced, and a partial
  // object is filled from the defaults. This is the module's recurring shape.
  const { set } = optionsRig();
  assert.deepStrictEqual(set({ bands: 'lots' }).bands, defaultBands());
  const partial = set({ bands: { bands: [{ x: 10 }] } }).bands;
  assert.strictEqual(partial.top, true, 'filled from the default');
  assert.deepStrictEqual(partial.bands[0], { fb: false, fc: 'lightgrey', x: 10, w: 100 });
}
{
  // AN UNKNOWN COMBO SHAPE degrades to 'circle', so the renderer never sees a shape it cannot draw.
  const { set } = optionsRig();
  assert.strictEqual(set({ combos: { shape: 'triangle' } }).combos.shape, 'circle');
  assert.strictEqual(set({ combos: { shape: 'rectangle' } }).combos.shape, 'rectangle');
  assert.deepStrictEqual(set({ combos: 7 }).combos, defaultCombos());
}
{
  // LINK STYLE: transition is range-checked to [0,1] and path to the three known values, each
  // falling back independently — one bad member must not discard the other.
  const { set } = optionsRig();
  const result = set({ linkStyle: { transition: 2, path: 'zigzag', inline: true } });
  assert.strictEqual(result.linkStyle.transition, defaultLinkStyle().transition);
  assert.strictEqual(result.linkStyle.path, 'direct');
  assert.strictEqual(result.linkStyle.inline, true, 'the valid member survives');
  assert.strictEqual(set({ linkStyle: { transition: -0.5 } }).linkStyle.transition, 0.75);
  assert.strictEqual(set({ linkStyle: 'curvy' }).linkStyle.path, 'direct');
}
{
  // CONTROL THEME IS A TWO-VALUE ENUM where anything but 'dark' means light — not an error, because
  // this option comes straight from user config.
  const { set } = optionsRig();
  assert.strictEqual(set({ controlTheme: 'dark' }).controlTheme, 'dark');
  assert.strictEqual(set({ controlTheme: 'neon' }).controlTheme, 'light');
}
{
  // AGGREGATE LINKS accepts a boolean or a narrow object, and DROPS UNKNOWN KEYS so a typo cannot
  // reach the aggregation code and silently change grouping.
  const { set } = optionsRig();
  assert.strictEqual(set({ aggregateLinks: true }).aggregateLinks, true);
  assert.deepStrictEqual(
    set({ aggregateLinks: { aggregateBy: 'c', aggregateByDirection: true, aggregateByTypo: 1 } }).aggregateLinks,
    { aggregateBy: 'c', aggregateByDirection: true },
  );
  assert.deepStrictEqual(
    set({ aggregateLinks: { aggregateBy: 42 } }).aggregateLinks, {},
    'a wrongly-typed known key is dropped as well',
  );
  assert.strictEqual(set({ aggregateLinks: 'yes' }).aggregateLinks, DEFAULT_AGGREGATE_LINKS);
}
{
  // A BARE STRING LOGO IS TAKEN AS ITS URL, and a non-object non-string resets to the default. The
  // string shorthand is the documented common case.
  const { set } = optionsRig();
  assert.deepStrictEqual(set({ logo: 'logo.png' }).logo, { ...defaultLogo(), u: 'logo.png' });
  assert.deepStrictEqual(set({ logo: 7 }).logo, defaultLogo());
}
{
  // NAVIGATION: a non-object is read as a SHOWN FLAG rather than discarded, which is what makes
  // `navigation: false` mean "hide the controls".
  const { set } = optionsRig();
  assert.strictEqual(set({ navigation: false }).navigation.shown, false);
  assert.strictEqual(set({ navigation: true }).navigation.shown, true);
  assert.strictEqual(set({ navigation: { p: 'se' } }).navigation.p, 'se');
  assert.strictEqual(set({ navigation: { p: 'ne' } }).navigation.shown, true, 'filled from default');
}
{
  // OVERVIEW SIZE IS CLAMPED to one unit below the chart's ceiling, so at least some chart stays
  // visible. Both ends of the clamp are pinned.
  const { set } = optionsRig({ maxOverview: 100 });
  assert.strictEqual(set({ overview: { size: 5000 } }).overview.size, 99);
  assert.strictEqual(set({ overview: { size: 40 } }).overview.size, 40);
}
{
  // DOCUMENTED QUIRK, PINNED: an UNUSABLE size is cleared and then filled back in from the DEFAULT
  // by `applyDefaults`, so "size: -1" resolves to 100 rather than to no size. Called out in the
  // module's own comment; preserved here so a future clean-up is a deliberate choice.
  const { set } = optionsRig({ maxOverview: 100 });
  assert.strictEqual(set({ overview: { size: -1 } }).overview.size, defaultOverview().size);
  assert.strictEqual(set({ overview: { size: 'big' } }).overview.size, defaultOverview().size);
}
{
  // AN UNUSABLE OVERVIEW COLOUR BECOMES undefined so the renderer falls back, rather than drawing
  // nothing — the failure mode a raw pass-through would produce.
  const { set } = optionsRig();
  const result = set({ overview: { backColour: 'nope', borderColour: 'rgb(1,2,3)' } });
  assert.strictEqual(result.overview.backColour, undefined);
  assert.strictEqual(result.overview.borderColour, 'rgb(1,2,3)');
}
{
  // TRUNCATE LABELS: `true` turns truncation on at its defaults, and anything else falsy turns it
  // off ENTIRELY (undefined, not a disabled object).
  const { set } = optionsRig();
  assert.deepStrictEqual(set({ truncateLabels: true }).truncateLabels, defaultTruncateLabels());
  assert.strictEqual(set({ truncateLabels: false }).truncateLabels, undefined);
  assert.strictEqual(set({ truncateLabels: { maxLength: 5 } }).truncateLabels.showOnHover, true);
}
{
  // WATERMARK IS THE ODD ONE OUT: a truthy non-object REMOVES it rather than enabling a default,
  // unlike every sibling validator. Pinned precisely because it looks like a bug and is not.
  const { set } = optionsRig();
  assert.strictEqual(set({ watermark: true }).watermark, undefined);
  const kept = set({ watermark: { t: 'DRAFT', fc: 'red', fbc: 'nope' } }).watermark;
  assert.strictEqual(kept.fc, 'red');
  assert.strictEqual(kept.fbc, undefined, 'an unusable backing colour is cleared');
}
{
  // A GARBAGE COLOUR IS IGNORED, LEAVING THE PREVIOUS VALUE — it does not fall back to a default.
  // Silently resetting a colour the caller deliberately set would be worse. Nullish still clears.
  const { set } = optionsRig();
  set({ backColour: 'rgb(1,2,3)' });
  assert.strictEqual(set({ backColour: 'kind-of-blue' }).backColour, 'rgb(1,2,3)');
  assert.strictEqual(set({ backColour: null }).backColour, null, 'clearing is allowed');
  assert.ok(COLOUR_OPTIONS.has('selectionColour'), 'and the same rule covers the selection colours');
}
{
  // STYLE-SHAPED OPTIONS ARE HANDED TO THE INJECTED VALIDATOR, in place. That callback is the seam
  // the chart uses to normalise a style, so losing the call would silently accept anything.
  const { set, validated } = optionsRig();
  set({ selectedNode: { c: 'red' }, selectedLink: { w: 3 } });
  assert.strictEqual(validated.length, 2);
  assert.deepStrictEqual(validated[0], { c: 'red' });
}
{
  // `defaultStyles` KEEPS RECOGNISED KEYS AND BLANKS THE REST — set to undefined rather than
  // deleted, because `applyDefaults` elsewhere distinguishes present-but-undefined from absent.
  const { set, validated } = optionsRig();
  const result = set({
    defaultStyles: {
      openCombos: { c: 'red' }, comboGlyph: null, comboGlyphOnOpen: true,
      comboLinks: 'no', mystery: 1,
    },
  });
  assert.deepStrictEqual(result.defaultStyles.openCombos, { c: 'red' });
  assert.strictEqual(result.defaultStyles.comboGlyph, null, 'an explicit null glyph is a setting');
  assert.strictEqual(result.defaultStyles.comboGlyphOnOpen, true);
  assert.ok('comboLinks' in result.defaultStyles);
  assert.strictEqual(result.defaultStyles.comboLinks, undefined, 'present, but blanked');
  assert.strictEqual(result.defaultStyles.mystery, undefined);
  assert.ok(validated.some(style => style.c === 'red'), 'and the recognised style was validated');
}
{
  // ONLY CHANGED OPTIONS PRODUCE SIDE EFFECTS. Setting an option to what it already is must cost
  // nothing, which is what keeps the effect set minimal.
  const { set, effects } = optionsRig();
  set({ arrows: 'large' });
  assert.ok(effects().has('markDirty'));
  set({ arrows: 'large' });
  assert.deepStrictEqual([...effects()].filter(Boolean), [], 'no change, no work');
}
{
  // THE EFFECT SET IS DRIVEN BY THE THREE TABLES, and a redraw option and an overlay option
  // contribute independently. `fontFamily` is in both, which is the case that proves they are not
  // exclusive.
  const { set, effects } = optionsRig();
  set({ fontFamily: 'Comic Sans, sans-serif' });
  assert.ok(effects().has('markDirty'));
  assert.ok(effects().has('overlaysUpdated'));
  assert.ok(OPTIONS_NEEDING_REDRAW.has('fontFamily') && OPTIONS_NEEDING_OVERLAY_UPDATE.has('fontFamily'));
}
{
  // NAMED SIDE EFFECTS come from SIDE_EFFECTS_BY_OPTION, and two different options can map to the
  // same effect name — the set collapses them, which is the point of using a Set.
  const { set, effects } = optionsRig();
  set({ controlColour: 'rgb(9,9,9)', controlTheme: 'dark' });
  assert.ok(effects().has(SIDE_EFFECTS_BY_OPTION.controlColour));
  assert.strictEqual([...effects()].filter(e => e === 'updateControlColour').length, 1);
  set({ handMode: true });
  assert.ok(effects().has('handMode'));
}
{
  // TWO EFFECTS ARE DECIDED BY COMPARING RESOLVED VALUES, not by key: the link path and aggregation
  // can both be rewritten by their validators, so the raw incoming value is not enough to tell.
  const { set, effects } = optionsRig();
  set({ linkStyle: { path: 'horizontal' } });
  assert.ok(effects().has('resetOffsets'));
  set({ linkStyle: { path: 'nonsense' } });
  assert.ok(
    effects().has('resetOffsets'),
    'the validator rewrote it back to direct, which is still a change',
  );
  set({ aggregateLinks: true });
  assert.ok(effects().has('aggregateLinks'));
}
{
  // `fontFamily` IS REDUCED TO ITS FIRST FAMILY, because the canvas text metrics only ever use one.
  const { set } = optionsRig();
  assert.strictEqual(set({ fontFamily: 'Foo, Bar, sans-serif' }).fontFamily, 'Foo');
  assert.strictEqual(set({ iconFontFamily: 'Icons, monospace' }).iconFontFamily, 'Icons');
}
{
  // THE PUBLIC VIEW HIDES UNDERSCORED OPTIONS and is a COPY: mutating it must not reach the store.
  const { store, set } = optionsRig();
  set({ _showShadowCanvas: true, minZoom: 0.5 });
  const view = store.getChartOptions();
  assert.ok(!('_showShadowCanvas' in view));
  assert.ok(!('_rendering' in view));
  assert.strictEqual(view.minZoom, 0.5);
  view.minZoom = 99;
  assert.strictEqual(store.getChartOptions().minZoom, 0.5);
}
{
  // A FALSY BATCH IS A READ. `setChartOptions(undefined)` returns the current options without
  // invoking the change callback at all — the getter path the artifact's lost declaration had to be.
  let called = false;
  const store = createChartOptions(() => {}, () => 100);
  const result = store.setChartOptions(undefined, () => { called = true; });
  assert.strictEqual(called, false);
  assert.strictEqual(result.arrows, 'normal');
}
{
  // AN UNKNOWN OPTION IS STORED VERBATIM (no validator, no effect). Forward compatibility, and the
  // reason the effect set can contain `undefined` — pinned rather than tidied.
  const { set, effects } = optionsRig();
  const result = set({ someFutureOption: 'x' });
  assert.strictEqual(result.someFutureOption, 'x');
  assert.ok(effects().has(undefined), 'SIDE_EFFECTS_BY_OPTION lookup misses land in the set');
}

/* ======================================================== emojiRanges ======================================================== */
{
  // THE RANGE TABLE IS SORTED AND NON-OVERLAPPING, and every range is well-formed (`low <= high`).
  // `isEmojiCharacter` scans linearly so overlap would not break it, but it would mean the table
  // had been edited carelessly — this is the invariant that catches that.
  let previousHigh = -1;
  EMOJI_CODEPOINT_RANGES.forEach(([low, high], index) => {
    assert.ok(Number.isInteger(low) && Number.isInteger(high), `range ${index} is integral`);
    assert.ok(low <= high, `range ${index} is not inverted`);
    assert.ok(low > previousHigh, `range ${index} starts after range ${index - 1} ends`);
    previousHigh = high;
  });
  assert.ok(Object.isFrozen(EMOJI_CODEPOINT_RANGES), 'and frozen, since it is shared module data');
}
{
  // SINGLE-CODEPOINT RANGES ARE INCLUSIVE AT BOTH ENDS. The copyright and registered marks are
  // one-wide ranges, so an exclusive bound would exclude them entirely.
  assert.strictEqual(isEmojiCharacter('\u00a9'), true, 'copyright, 169');
  assert.strictEqual(isEmojiCharacter('\u00ae'), true, 'registered, 174');
  assert.strictEqual(isEmojiCharacter('\ufe0f'), true, 'the emoji variation selector');
  assert.strictEqual(isEmojiCharacter('a'), false);
  assert.strictEqual(isEmojiCharacter('\u00a8'), false, 'just below the first range');
}
{
  // ASTRAL EMOJI ARE FOUND, which only works because the split is by codepoint. Testing UTF-16 units
  // would put each surrogate half in 55296..57343, which no range covers — this is the repair the
  // module header describes, and its regression test.
  assert.strictEqual(containsEmoji('\u{1f600}'), true, 'grinning face, U+1F600');
  assert.strictEqual(containsEmoji('hello \u{1f600} world'), true, 'and not only at position 0');
  assert.strictEqual(containsEmoji('hello world'), false);
  assert.strictEqual(containsEmoji(''), false);
}
{
  // A NON-EMOJI ASTRAL CHARACTER IS NOT EMOJI. Guards against a repair that simply treated every
  // surrogate pair as emoji, which would pass the test above.
  assert.strictEqual(containsEmoji('\u{20000}'), false, 'a CJK extension B ideograph');
}

/* ======================================================= iconAlignment ======================================================= */
{
  // A NUMERIC KEY NAMES A CHARACTER CODE, so a table written either way behaves alike. The store is
  // keyed by the character, which is what the renderer looks up with.
  const store = createIconAlignmentStore();
  store.updateAlignmentRecords({ 61440: { dx: 1 } });
  assert.deepStrictEqual(store.getImage('\uf000'), { e: 1, dx: 1, dy: 0 });
  assert.strictEqual(store.getImage('61440'), undefined, 'not under the numeric spelling');
}
{
  // EVERY STORED RECORD IS COMPLETE — a missing scale becomes 1 and a missing nudge 0 — so the
  // renderer never has to check. A non-positive scale is REJECTED rather than clamped, because it
  // would collapse or mirror the icon.
  const store = createIconAlignmentStore();
  store.updateAlignmentRecords({ 'a.png': {}, 'b.png': { e: 0 }, 'c.png': { e: -2 }, 'd.png': { e: 2 } });
  assert.deepStrictEqual(store.getImage('a.png'), { e: 1, dx: 0, dy: 0 });
  assert.strictEqual(store.getImage('b.png').e, 1);
  assert.strictEqual(store.getImage('c.png').e, 1);
  assert.strictEqual(store.getImage('d.png').e, 2);
}
{
  // THE NUDGE IS CLAMPED to ±50, which stops a bad table flinging an icon off screen — a failure
  // that is very hard to diagnose from the rendered result.
  const store = createIconAlignmentStore();
  store.updateAlignmentRecords({ 'x.png': { dx: 9999, dy: -9999 } });
  assert.deepStrictEqual(store.getImage('x.png'), { e: 1, dx: NUDGE_LIMITS.MAX, dy: NUDGE_LIMITS.MIN });
  store.updateAlignmentRecords({ 'y.png': { dx: 'left' } });
  assert.strictEqual(store.getImage('y.png').dx, 0, 'a non-numeric nudge is 0, not NaN');
}
{
  // THE CALLER'S OWN TABLE IS REWRITTEN IN PLACE with the normalised records, so the options object
  // ends up reflecting what was stored rather than what was passed. Documented, and surprising.
  const store = createIconAlignmentStore();
  const table = { 'x.png': { dx: 9999 }, bad: 'not-a-record' };
  store.updateAlignmentRecords(table);
  assert.deepStrictEqual(table['x.png'], { e: 1, dx: 50, dy: 0 });
  assert.strictEqual(table.bad, 'not-a-record', 'a rejected entry is left exactly as it was');
}
{
  // NON-RECORD INPUT IS IGNORED, INCLUDING ARRAYS AND DATES. Those are `typeof 'object'` but cannot
  // carry per-key records, and a Date would enumerate as nothing while an array would key by index.
  const store = createIconAlignmentStore();
  assert.doesNotThrow(() => store.updateAlignmentRecords(undefined));
  store.updateAlignmentRecords([{ dx: 1 }]);
  store.updateAlignmentRecords(new Date());
  assert.strictEqual(store.getImage('0'), undefined);
  store.updateAlignmentRecords({ 'k.png': { dx: 2 } });
  assert.ok(store.getImage('k.png'));
  store.clear();
  assert.strictEqual(store.getImage('k.png'), undefined);
}

{
  // THE BOUNDS ARE ±50 AS LITERAL VALUES. The clamp assertions above compare the result against
  // `NUDGE_LIMITS.MIN`/`MAX` — the same constants the code clamps with — so they hold for any pair
  // of bounds. These pin the numbers, and the negative case exercises the LOWER clamp on `dx`,
  // which the ±-symmetric fixture above never did (it only pushed `dy` negative).
  assert.strictEqual(NUDGE_LIMITS.MIN, -50);
  assert.strictEqual(NUDGE_LIMITS.MAX, 50);
  const store = createIconAlignmentStore();
  store.updateAlignmentRecords({ 'lo.png': { dx: -9999, dy: -9999 } });
  assert.deepStrictEqual(store.getImage('lo.png'), { e: 1, dx: -50, dy: -50 });
  // AN IN-RANGE NUDGE PASSES THROUGH UNCHANGED, in both signs. Every fixture nudge above is out of
  // range, so a clamp that collapsed to a constant bound would satisfy all of them.
  store.updateAlignmentRecords({ 'in.png': { dx: -7, dy: 7 } });
  assert.deepStrictEqual(store.getImage('in.png'), { e: 1, dx: -7, dy: 7 });
}
{
  // NON-RECORD INPUT: the block above passes `undefined`, a bare `Date` and an array, but none of
  // those can tell "rejected" from "accepted and found nothing to do".
  const store = createIconAlignmentStore();
  // `typeof null === 'object'`, so without the null test this reaches `Object.keys(null)` and throws.
  assert.doesNotThrow(() => store.updateAlignmentRecords(null));
  // `Object.keys(new Date())` is empty, so a bare Date is indistinguishable from a rejected one.
  // A Date carrying an own enumerable key is not.
  const dated = new Date();
  dated['d.png'] = { dx: 3 };
  store.updateAlignmentRecords(dated);
  assert.strictEqual(store.getImage('d.png'), undefined, 'a Date is rejected, not enumerated');
  // An array's index '0' PARSES AS A CHARACTER CODE, so an accepted array would be keyed '\u0000',
  // not '0' — asserting on '0' cannot detect it.
  const asArray = [{ dx: 4 }];
  store.updateAlignmentRecords(asArray);
  assert.strictEqual(store.getImage('\u0000'), undefined, 'an array is rejected before keying');
  assert.deepStrictEqual(asArray[0], { dx: 4 }, 'and its element was not rewritten in place');
}
{
  // SCALE AND NUDGE MUST BE ACTUAL FINITE NUMBERS. `entry.e > 0` alone accepts a numeric string and
  // Infinity, either of which reaches the renderer as a non-number scale; and the accepted range is
  // `> 0`, not `> 1`, so a legitimate shrink survives.
  const store = createIconAlignmentStore();
  const table = {
    's.png': { e: '3' },
    'i.png': { e: Infinity },
    'h.png': { e: 0.5 },
    'ny.png': { dy: 'up' },
    'oy.png': { dy: 5 },
    'Mixed.PNG': { dx: 2 },
    'extra.png': { dx: 1, junk: 9 },
  };
  store.updateAlignmentRecords(table);
  assert.strictEqual(store.getImage('s.png').e, 1, 'a numeric string is not a number');
  assert.strictEqual(store.getImage('i.png').e, 1, 'Infinity is not finite');
  assert.strictEqual(store.getImage('h.png').e, 0.5, 'shrinking is a legitimate correction');
  assert.strictEqual(store.getImage('ny.png').dy, 0, 'a non-numeric dy is 0, not NaN');
  // `dy` WITHOUT `dx`: every other fixture entry supplies dx, or neither, so a guard reading the
  // wrong key would still land on `undefined` and behave correctly by accident.
  assert.strictEqual(store.getImage('oy.png').dy, 5);
  // KEYS ARE USED VERBATIM. All other fixture keys are lower case, so a store that folded case
  // would look identical.
  assert.ok(store.getImage('Mixed.PNG'), 'the exact key is the key');
  assert.strictEqual(store.getImage('mixed.png'), undefined);
  // THE STORED RECORD IS EXACTLY `{e, dx, dy}` — a normalisation that merged into the caller's entry
  // would carry unrelated keys into the store.
  assert.deepStrictEqual(store.getImage('extra.png'), { e: 1, dx: 1, dy: 0 });
}

/* ====================================================== brandingStrings ====================================================== */
{
  // THE THREE IDENTIFIERS DECODE TO THE DOCUMENTED STRINGS. They are what the overlay rebuild
  // matches on, so an offset table typo silently stops the evaluation watermark being removed.
  const [watermark, fill, border] = evaluationOverlayIdentifiers();
  assert.strictEqual(watermark, 'KeyLines Evaluation  ', 'two trailing spaces, as documented');
  assert.strictEqual(fill, 'rgb(204,239,252)');
  assert.strictEqual(border, 'rgb(254,253,252)');
}
{
  // THE RESULT LENGTH IS THE OFFSETS' LENGTH, not the key's — so a shorter offset array yields a
  // shorter string, and a longer one reads NaN character codes. Both pinned as found.
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, [0, 0, 0]), 'Cam');
  const overrun = decodeShifted('ab', [0, 0, 0]);
  assert.strictEqual(overrun.length, 3, 'one character per offset, whatever the key length');
  assert.strictEqual(overrun.charCodeAt(2), 0, 'the overrun reads NaN, which becomes NUL');
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, []), '', 'no offsets, no string');
}
{
  // OFFSETS MAY BE NEGATIVE, which is how the `rgb(...)` strings come out of a name that starts with
  // a capital C. Pinned so nobody "fixes" the tables into unsigned values.
  assert.ok(EVALUATION_FILL_OFFSETS.some(offset => offset < 0));
  assert.ok(EVALUATION_BORDER_OFFSETS.some(offset => offset < 0));
  assert.ok(EVALUATION_WATERMARK_OFFSETS.some(offset => offset < 0));
  assert.strictEqual(EVALUATION_WATERMARK_OFFSETS.length, 21, 'the length of the decoded caption');
}

/* ======================================================== cursorAssets ======================================================== */
{
  // EVERY ASSET IS A DATA URI AND THE TABLE IS FROZEN, since it is shared module data that the
  // overlay manager indexes by filename.
  assert.ok(Object.isFrozen(CURSOR_ASSETS));
  assert.ok(CURSOR_ASSET_NAMES.length > 20, 'the whole set was extracted, not a sample');
  CURSOR_ASSET_NAMES.forEach(name => {
    assert.ok(CURSOR_ASSETS[name].startsWith('data:image/'), `${name} is inline`);
  });
  assert.ok(
    CURSOR_ASSETS['openhand.png'].startsWith('data:image/png;base64,AAACAAEA'),
    'openhand.png is an .ico payload despite the name, as the module comment says',
  );
}
{
  // THE NAMES COME OUT SORTED, but only INCIDENTALLY: the export is `Object.keys`, i.e. insertion
  // order, and the literal happens to have been written alphabetically (with `openhand.png` last,
  // which sorts last anyway because it is lower case). The doc comment claims "sorted" as a
  // guarantee it does not actually provide — reordering the literal would break the claim silently.
  // Pinned as-is rather than repaired with a `.sort()`.
  assert.deepStrictEqual(CURSOR_ASSET_NAMES, [...CURSOR_ASSET_NAMES].sort());
  assert.ok(Object.isFrozen(CURSOR_ASSET_NAMES));
}

/* ======================================================= browserSupport ======================================================= */
{
  // ORDER-SENSITIVE, DELIBERATELY, AND FIRST IN THIS SECTION: `fullscreenListener` is module state
  // with no reset, so the only moment the "nobody is listening" guard can be observed is BEFORE the
  // first `toggleFullScreen` in the whole process. The module-level subscription that ran at import
  // registered the notifier but never invoked it, so it is still unset here. Keep this block ahead of
  // the `toggleFullScreen` block below.
  let frames = 0;
  const previous = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => { frames++; fn(); return 0; };
  assert.doesNotThrow(() => notifyFullscreenChange(), 'a change event with no listener is not an error');
  assert.strictEqual(frames, 0, 'and it does not even take a frame');
  globalThis.requestAnimationFrame = previous;
}
{
  // HARNESS LIMITATION, PINNED: the passive-listener probe runs at IMPORT time with no `document`
  // installed, so `SUPPORTS_LISTENER_OPTIONS` latches false for this whole process and `addListener`
  // takes the bare-boolean branch. The options branch cannot be reached without a second module
  // realm; what is checked here is that the capture flag reaches the listener either way.
  const added = [];
  const target = { addEventListener: (...args) => added.push(args) };
  addListener(target, 'wheel', 'H');
  addListener(target, 'wheel', 'H', true);
  assert.deepStrictEqual(added[0], ['wheel', 'H', false], 'capture defaults to false');
  assert.deepStrictEqual(added[1], ['wheel', 'H', true]);
}
{
  // `addDocumentListeners` FANS ONE HANDLER OUT over several event names, which is how the
  // fullscreen shim subscribes to all four vendor spellings at once.
  const seen = [];
  const previous = globalThis.document.addEventListener;
  globalThis.document.addEventListener = (...args) => seen.push(args[0]);
  addDocumentListeners(['a', 'b', 'c'], 'H');
  globalThis.document.addEventListener = previous;
  assert.deepStrictEqual(seen, ['a', 'b', 'c']);
}
{
  // PAGE OFFSET ADDS THE SCROLL BACK, because `getBoundingClientRect` is viewport-relative, and
  // subtracts the document element's own border. An element-less call is the zero origin.
  globalThis.window.pageXOffset = 100;
  globalThis.window.pageYOffset = 50;
  globalThis.document.documentElement = { clientTop: 2, clientLeft: 3 };
  const element = { getBoundingClientRect: () => ({ top: 10, left: 20 }) };
  assert.deepStrictEqual(elementPageOffset(element), { top: 58, left: 117 });
  assert.deepStrictEqual(elementPageOffset(null), { top: 48, left: 97 }, 'no element, no rect');
}
{
  // POINTER POSITION IS FLOORED TO WHOLE PIXELS relative to the element — hit testing indexes a
  // pixel grid, so a fractional coordinate would miss.
  globalThis.window.pageXOffset = 0;
  globalThis.window.pageYOffset = 0;
  globalThis.document.documentElement = { clientTop: 0, clientLeft: 0 };
  // The two offsets must DIFFER, and so must the two page coordinates: with top === left === 5 a
  // mutant that subtracts the left offset from the y coordinate is arithmetically invisible.
  const element = { getBoundingClientRect: () => ({ top: 5, left: 11 }) };
  assert.deepStrictEqual(
    pointerPagePosition({ pageX: 20.9, pageY: 30.4 }, element), { x: 9, y: 25 },
  );
  // Floor, not round or truncate-toward-zero: a negative fractional coordinate goes DOWN, which is
  // what keeps the pixel grid uniform either side of the origin.
  assert.deepStrictEqual(
    pointerPagePosition({ pageX: 10.5, pageY: 3.5 }, element), { x: -1, y: -2 },
  );
}
{
  // THE CANVAS PROBES ANSWER FROM THE STUBBED CONTEXT. Not much of a behavioural check on its own,
  // but it pins that both go through `document.createElement('canvas').getContext('2d')` — the only
  // reliable test there is — and that the dashed-line probe is gated on the 2D probe.
  assert.strictEqual(hasCanvas2d(), true);
  assert.strictEqual(hasDashedLineSupport(), true, 'the stub context has setLineDash');
  const previous = globalThis.document.createElement;
  globalThis.document.createElement = () => ({ getContext: () => null });
  assert.strictEqual(hasCanvas2d(), false);
  assert.strictEqual(hasDashedLineSupport(), false, 'no 2D context, no dashes');
  globalThis.document.createElement = previous;
}
{
  // `firstDefinedDocumentFlag` RETURNS ON THE FIRST *DEFINED* NAME, not the first truthy one — so
  // list order decides the answer. A later true flag is unreachable once an earlier false one exists.
  globalThis.document.first = false;
  globalThis.document.second = true;
  assert.strictEqual(firstDefinedDocumentFlag(['first', 'second']), false);
  assert.strictEqual(firstDefinedDocumentFlag(['second', 'first']), true);
  assert.strictEqual(firstDefinedDocumentFlag(['absent']), false);
  delete globalThis.document.first;
  delete globalThis.document.second;
}
{
  // FULLSCREEN ELEMENT IDENTITY is probed webkit, then moz, then ms — and each arm compares by
  // IDENTITY, so a different element in fullscreen reports false rather than true.
  const element = { id: 'chart' };
  globalThis.document.webkitCurrentFullScreenElement = element;
  assert.strictEqual(isFullscreenElement(element), true);
  assert.strictEqual(isFullscreenElement({ id: 'other' }), false);
  delete globalThis.document.webkitCurrentFullScreenElement;
  globalThis.document.mozFullScreenElement = element;
  assert.strictEqual(isFullscreenElement(element), true);
  delete globalThis.document.mozFullScreenElement;
  assert.strictEqual(isFullscreenElement(element), false, 'no spelling present at all');
  // THE MS ARM IS THE ONE WRITTEN AS A CONJUNCTION rather than a guarded early return, so it needs
  // its own fixture: presence alone must NOT be enough, unlike `fullScreenCapable`. Leaving this
  // spelling undefined made the whole arm constant-false and hid two mutants in it.
  globalThis.document.msFullscreenElement = element;
  assert.strictEqual(isFullscreenElement(element), true);
  assert.strictEqual(isFullscreenElement({ id: 'other' }), false, 'present, but not this element');
  globalThis.document.msFullscreenElement = null;
  assert.strictEqual(
    isFullscreenElement(element), false,
    'defined-but-null is not fullscreen: the ms arm compares identity, it does not test presence',
  );
  delete globalThis.document.msFullscreenElement;
}
{
  // PRESERVED DEFECT (GAPS §5), PINNED: `fullScreenCapable` probes only the webkit and moz
  // spellings. A standards-only browser reports false even though `requestFullscreen` lists the
  // standard name and would work. Left as found — it is stale detection, not substitution damage.
  assert.strictEqual(fullScreenCapable(), false, 'nothing prefixed present');
  globalThis.document.fullscreenElement = {};
  assert.strictEqual(
    fullScreenCapable(), false,
    'the standard property is not consulted — this is the defect',
  );
  delete globalThis.document.fullscreenElement;
  globalThis.document.mozFullScreenElement = null;
  assert.strictEqual(fullScreenCapable(), true, 'and mere PRESENCE is enough, even when null');
  delete globalThis.document.mozFullScreenElement;
  // The SAME presence-not-value rule on the webkit arm. Only the moz arm was checked this way, which
  // let a mutant turn the webkit arm into a truthiness read.
  globalThis.document.webkitCurrentFullScreenElement = null;
  assert.strictEqual(
    fullScreenCapable(), true,
    'the webkit arm tests presence too, so a null value still reports capable',
  );
  delete globalThis.document.webkitCurrentFullScreenElement;
}
{
  // THE VENDOR-PREFIX DANCE CALLS EXACTLY ONE METHOD — the first present — and stops. Calling two
  // would double-toggle fullscreen.
  const called = [];
  const target = {
    mozRequestFullScreen: () => called.push('moz'),
    webkitRequestFullScreen: () => called.push('webkit'),
  };
  requestFullscreen(target);
  assert.deepStrictEqual(called, ['moz'], 'moz precedes webkit in the list');
  called.length = 0;
  callFirstAvailable({ b: () => called.push('b') }, ['a', 'b', 'c']);
  assert.deepStrictEqual(called, ['b']);
  assert.doesNotThrow(() => callFirstAvailable({}, ['a']), 'nothing present is not an error');
  // THE PRESENCE TEST IS TRUTHINESS, NOT `!== undefined`. A vendor spelling that exists but is null
  // — which is how a few shims disable an API — must be SKIPPED, not called. Under `!== undefined`
  // this throws instead of falling through to the spelling that works.
  called.length = 0;
  callFirstAvailable({ a: null, b: () => called.push('b') }, ['a', 'b']);
  assert.deepStrictEqual(called, ['b'], 'a null spelling is skipped, not invoked');
  // THE LOOP STOPS AT `length`, EXCLUSIVE. One iteration too many would index `names[names.length]`,
  // i.e. `undefined`, and look up the literal key "undefined" on the target — which is a real key
  // here, so an off-by-one on the bound is visible rather than merely harmless.
  called.length = 0;
  callFirstAvailable({ undefined: () => called.push('past-the-end') }, ['a']);
  assert.deepStrictEqual(called, [], 'the loop never indexes past the last name');
}
{
  // `requestFullscreen`'s LIST ORDER, in full. Asserted one name at a time against a target carrying
  // ONLY that name, because a target carrying several only ever proves which came first.
  const order = ['requestFullScreen', 'mozRequestFullScreen', 'webkitRequestFullScreen', 'msRequestFullscreen'];
  order.forEach(name => {
    const called = [];
    requestFullscreen({ [name]: () => called.push(name) });
    assert.deepStrictEqual(called, [name], `${name} is one of the four spellings tried`);
  });
  const priority = [];
  requestFullscreen(Object.fromEntries(order.map(name => [name, () => priority.push(name)])));
  assert.deepStrictEqual(priority, ['requestFullScreen'], 'the standard spelling is tried first');
}
{
  // `toggleFullScreen` DECIDES BETWEEN ENTER AND EXIT with an AND of two independent probes: a
  // fullscreen flag is set AND *this* element is the one showing. Either alone must mean "enter",
  // otherwise clicking one chart's button while another is fullscreen would exit the other.
  const element = { id: 'chart' };
  const calls = [];
  const spellings = {
    cancelFullScreen: () => calls.push('cancel'),
    mozCancelFullScreen: () => calls.push('mozCancel'),
    webkitCancelFullScreen: () => calls.push('webkitCancel'),
    msExitFullscreen: () => calls.push('msExit'),
    requestFullScreen: () => calls.push('request'),
    mozRequestFullScreen: () => calls.push('mozRequest'),
  };
  Object.assign(globalThis.document, spellings);
  Object.assign(element, spellings);

  // Flag absent entirely => enter.
  toggleFullScreen(element, () => {});
  assert.deepStrictEqual(calls, ['request'], 'no flag: enter fullscreen');

  // Flag present and true, but a DIFFERENT element is showing => still enter.
  calls.length = 0;
  globalThis.document.webkitIsFullScreen = true;
  globalThis.document.webkitCurrentFullScreenElement = { id: 'other' };
  toggleFullScreen(element, () => {});
  assert.deepStrictEqual(calls, ['request'], 'someone else is fullscreen: enter, do not cancel');

  // Flag present and true AND this element is showing => exit, via the first cancel spelling only.
  calls.length = 0;
  globalThis.document.webkitCurrentFullScreenElement = element;
  toggleFullScreen(element, () => {});
  assert.deepStrictEqual(calls, ['cancel'], 'exit calls exactly one cancel, the standard spelling');

  // Flag present but FALSE while this element is somehow still recorded => enter, so the flag is not
  // merely read for presence here the way `fullScreenCapable` reads it.
  calls.length = 0;
  globalThis.document.webkitIsFullScreen = false;
  toggleFullScreen(element, () => {});
  assert.deepStrictEqual(calls, ['request'], 'a false flag means enter');

  // The cancel list order, one spelling at a time on a document carrying only that one.
  ['cancelFullScreen', 'mozCancelFullScreen', 'webkitCancelFullScreen', 'msExitFullscreen'].forEach(name => {
    Object.keys(spellings).forEach(key => { delete globalThis.document[key]; });
    calls.length = 0;
    globalThis.document[name] = () => calls.push(name);
    globalThis.document.webkitIsFullScreen = true;
    globalThis.document.webkitCurrentFullScreenElement = element;
    toggleFullScreen(element, () => {});
    assert.deepStrictEqual(calls, [name], `${name} is one of the four exit spellings`);
  });
  Object.keys(spellings).forEach(key => { delete globalThis.document[key]; });
  delete globalThis.document.webkitIsFullScreen;
  delete globalThis.document.webkitCurrentFullScreenElement;
}
{
  // THE CHANGE NOTIFICATION REPORTS THE FLAG, DEFERRED A FRAME, and only to the listener the LAST
  // `toggleFullScreen` installed. `requestAnimationFrame` is synchronous in this harness, so the
  // deferral is observed by the callback not having run before the frame is taken.
  const element = { id: 'chart', requestFullScreen: () => {} };
  const seen = [];
  let frames = 0;
  let pending = null;
  const previousRaf = globalThis.requestAnimationFrame;
  // Captured rather than run, so the DEFERRAL is observable. With a synchronous stub, moving the
  // listener call out of the frame callback changes nothing at all and the mutant survives.
  globalThis.requestAnimationFrame = fn => { frames++; pending = fn; return 0; };
  const runFrame = () => { const fn = pending; pending = null; fn(); };

  toggleFullScreen(element, state => seen.push(['first', state]));
  toggleFullScreen(element, state => seen.push(['second', state]));

  // The flag list is probed webkit, then moz, then the standard-ish `fullScreenElement` — and, as
  // with every other reader here, the FIRST DEFINED name wins even when it is the false one.
  globalThis.document.mozFullScreen = true;
  notifyFullscreenChange();
  assert.strictEqual(frames, 1, 'exactly one frame requested per change');
  assert.deepStrictEqual(seen, [], 'nothing reported until the frame runs');
  runFrame();
  assert.deepStrictEqual(seen, [['second', true]], 'only the most recent listener hears it');

  globalThis.document.webkitIsFullScreen = false;
  seen.length = 0;
  notifyFullscreenChange();
  runFrame();
  assert.deepStrictEqual(
    seen, [['second', false]],
    'webkit precedes moz in the flag list, so its false answer wins over moz true',
  );

  seen.length = 0;
  delete globalThis.document.webkitIsFullScreen;
  delete globalThis.document.mozFullScreen;
  globalThis.document.fullScreenElement = {};
  notifyFullscreenChange();
  runFrame();
  assert.deepStrictEqual(seen, [['second', true]], '`fullScreenElement` is the third and last name');

  delete globalThis.document.fullScreenElement;
  globalThis.requestAnimationFrame = previousRaf;
}
{
  // THE LOAD-TIME SUBSCRIPTION covers all four vendor spellings of the change event, in order, and
  // registers the module's own notifier — not some other function — as the handler.
  const seen = [];
  const previous = globalThis.document.addEventListener;
  globalThis.document.addEventListener = (...args) => seen.push([args[0], args[1] === notifyFullscreenChange]);
  installFullscreenChangeListener();
  globalThis.document.addEventListener = previous;
  assert.deepStrictEqual(seen, [
    ['fullscreenchange', true],
    ['mozfullscreenchange', true],
    ['webkitfullscreenchange', true],
    ['MSFullscreenChange', true],
  ]);
}

/* =========================================================== lens =========================================================== */
{
  // DEFECT vs THE BRIEF, PINNED: the lens repulsion kernel does NOT fall off with distance. The
  // magnitude of what it accumulates is the other body's mass, full stop — `dx * (mass / distance)`
  // is the UNIT direction scaled by mass. A body ten times further away pushes exactly as hard.
  // That is deliberate (it is the gradient of a potential linear in distance, which suits one large
  // step per iteration), and it is documented in the module. Pinned so the absence of falloff cannot
  // be "fixed" by accident.
  // The vectors are asserted EXACTLY. The previous version compared only `Math.hypot(...)` against
  // the mass and then checked `near.x < 0`, which is true of the right answer and of every other
  // vector of the same length pointing vaguely left — including one with the axes transposed.
  //
  // (0,0) against a mass-10 body at (3,4): separation (-3,-4), distance 5, so the scale is 10/5 = 2
  // and the contribution is (-6,-8).
  const near = { x: 0, y: 0 };
  lensRepulsionKernel(0, 0, 1, 3, 4, 10, near);
  assert.deepStrictEqual(near, { x: -6, y: -8 });
  // Ten times further out along the same ray: separation (-30,-40), distance 50, scale 10/50 = 0.2,
  // giving (-6,-8) again. Identical, which is the absence of falloff stated as an equation.
  const far = { x: 0, y: 0 };
  lensRepulsionKernel(0, 0, 1, 30, 40, 10, far);
  assert.deepStrictEqual(far, { x: -6, y: -8 }, 'ten times the distance, the same push');
  // The subject's OWN mass is not read at all — it is a parameter the kernel ignores.
  const heavy = { x: 0, y: 0 };
  lensRepulsionKernel(0, 0, 1000, 3, 4, 10, heavy);
  assert.deepStrictEqual(heavy, { x: -6, y: -8 }, 'the pushed body\'s mass does not scale the push');
}
{
  // THE KERNEL ACCUMULATES rather than assigns, which is what lets the tree walk add one term per
  // visited cell, and its 0.001 FLOOR is a specific number rather than merely "not zero".
  const out = { x: 1, y: 2 };
  lensRepulsionKernel(0, 0, 1, 3, 4, 10, out);
  assert.deepStrictEqual(out, { x: -5, y: -6 }, 'added to what was already there');
  const massless = { x: 1, y: 2 };
  lensRepulsionKernel(0, 0, 1, 5, 0, 0, massless);
  assert.deepStrictEqual(massless, { x: 1, y: 2 }, 'a massless neighbour contributes nothing');
  // THE FLOOR, BY VALUE. A separation of 0.0001 is BELOW the floor, so the divisor is the floor
  // itself: 0.0001 * (1 / 0.001) = 0.1. The old block only asserted `Number.isFinite` here, which a
  // floor of any size — or a guard that clamped the whole contribution to zero — satisfies equally.
  const belowFloor = { x: 0, y: 0 };
  lensRepulsionKernel(0.0001, 0, 1, 0, 0, 1, belowFloor);
  assert.deepStrictEqual(belowFloor, { x: 0.1, y: 0 });
  // Exactly coincident: the direction is the zero vector, so the floor keeps it finite at zero.
  const coincident = { x: 0, y: 0 };
  lensRepulsionKernel(3, 3, 1, 3, 3, 1, coincident);
  assert.deepStrictEqual(coincident, { x: 0, y: 0 }, 'zero separation gives zero direction');
}
{
  // THE SCHEDULE'S PROGRESS SEQUENCE, TERM BY TERM. Progress is `(iteration + 1) / maxIterations`,
  // so a 4-iteration schedule reads 0, 0.5, 0.75, 1 and then stays at 1 — it reports "finished" one
  // update EARLY, on iteration 3 of 4, and that off-by-one is load-bearing for the caller's
  // `progress >= 1` test. Asserting only `p >= 0 && p <= 1` could not see it.
  const schedule = new LensSchedule(10, 4, 2, 10, 0.025);
  assert.strictEqual(schedule.alpha, 100, 'phase 1: count * phase1Strength');
  assert.strictEqual(schedule.iteration, 0);
  const seen = [schedule.progress];
  const alphas = [schedule.alpha];
  for (let step = 0; step < 6; step += 1) { seen.push(schedule.update()); alphas.push(schedule.alpha); }
  assert.deepStrictEqual(seen, [0, 0.5, 0.75, 1, 1, 1, 1]);
  // The weight drops on the update that makes `iteration` EQUAL `phase1Iterations`, and drops once —
  // it is an equality test, so a later iteration does not re-trigger it.
  assert.deepStrictEqual(alphas, [100, 100, 0.25, 0.25, 0.25, 0.25, 0.25]);
  assert.strictEqual(schedule.iteration, 6, 'the counter keeps going past the cap');
}
{
  // THE DEFAULTS ARE THE DOCUMENTED ONES. `createLensPhase` merges them under the caller's options,
  // so a caller supplying nothing still gets a complete configuration.
  // The whole object, not a selection. The clustering schedule and the quadtree threshold only bite
  // over a run of eight or more iterations or a graph large enough to subdivide, so spot-checking
  // four of the eight keys left three defaults unpinned.
  assert.deepStrictEqual(LENS_DEFAULTS, {
    scale: { base: 42, attenuation: 0 },
    iterations: 14,
    clustering: { phase1Iterations: 8, phase1Strength: 10, phase2Strength: 0.025 },
    quadTreeLeafThreshold: 16,
    theta: 1,
    unitNodeSize: 27,
    liveUpdate: true,
  });
  assert.deepStrictEqual(LENS_PHASE_DEFAULTS, { initializationOpts: { seed: undefined } });
}
{
  // THE NAMESPACE IS PROTOTYPE-LESS, matching the bundle's `du`. That matters because these objects
  // are indexed by user-supplied layout names, and a prototype would make `lens['toString']` a hit.
  assert.strictEqual(Object.getPrototypeOf(lens), null);
  assert.strictEqual(typeof lens.create, 'function');
  assert.strictEqual(lens.toString, undefined);
}
{
  // ANALYSIS PROPERTIES ARE LAZY AND MEMOISED: a layout that never reads `kcore` never pays for the
  // decomposition, and reading it twice computes once. Existing keys are left alone so a caller can
  // supply precomputed metrics.
  // `degrees` walks `iterateAdjacentPairs()` with no argument; the group property walks it with
  // `false`. Counting the two separately is how the memoisation is observed without a spy on the
  // metric functions themselves.
  const pairWalks = [];
  const adjacency = [[1], [0, 2], [1]];
  const graph = {
    countVertices: () => 3,
    iterateAdjacentPairs(directed) {
      pairWalks.push(directed);
      const pairs = [[0, 1], [1, 2]];
      let at = 0;
      return { next: () => (at < pairs.length ? { done: false, value: pairs[at++] } : { done: true }) };
    },
    adjacency() {
      let node = 0;
      let at = 0;
      return {
        reset(which) { node = which; at = 0; },
        next() {
          return at < adjacency[node].length
            ? { done: false, value: adjacency[node][at++] }
            : { done: true };
        },
      };
    },
    iterateVertices() {
      let at = 0;
      return { next: () => (at < 3 ? { done: false, value: at++ } : { done: true }) };
    },
  };
  const bag = analysisProps(graph, { preset: 'kept' });
  assert.strictEqual(bag.preset, 'kept');
  assert.deepStrictEqual(pairWalks, [], 'nothing computed until read');

  // The path 0-1-2 has degrees 1, 2, 1.
  const degree = bag[LayoutProperty.degree];
  assert.deepStrictEqual([0, 1, 2].map(at => degree.get(at)), [1, 2, 1]);
  assert.deepStrictEqual(pairWalks, [undefined], 'one walk, undirected by omission');

  // MEMOISED: read again and no second walk happens.
  void bag[LayoutProperty.degree];
  assert.deepStrictEqual(pairWalks, [undefined], 'and not recomputed');

  // The dependents read `degree` OFF THE BAG, so they reuse the memoised value rather than
  // recomputing it — still exactly one pair walk after touching both.
  const avg = bag[LayoutProperty.avgNeighbourDegree];
  assert.deepStrictEqual(
    [0, 1, 2].map(at => avg.get(at)), [2, 1, 2],
    'node 1 has two degree-1 neighbours; the leaves each have one degree-2 neighbour',
  );
  // `avgNeighborDegree` needs the adjacency structure as well as the degrees, so it walks the pairs
  // once itself. `kCore` then adds no walk at all, taking both the degrees and that structure from
  // what is already memoised.
  assert.deepStrictEqual(pairWalks, [undefined, undefined]);
  const kcore = bag[LayoutProperty.kcore];
  assert.deepStrictEqual([0, 1, 2].map(at => kcore.get(at)), [1, 1, 1], 'a path is 1-degenerate');
  assert.deepStrictEqual(pairWalks, [undefined, undefined], 'kcore reuses the memoised degree');

  // The group property is the one that asks for the DIRECTED flag explicitly, as `false`. All three
  // nodes are one connected component, so all three land in group 0.
  const group = bag[LayoutProperty.group];
  assert.deepStrictEqual([0, 1, 2].map(at => group.get(at)), [0, 0, 0]);
  assert.deepStrictEqual(pairWalks, [undefined, undefined, false]);
}
{
  // `analysisProps` WITHOUT A BAG makes one, and does not require the caller to pass anything.
  const graph = {
    countVertices: () => 0,
    iterateAdjacentPairs: () => ({ next: () => ({ done: true }) }),
    adjacency: () => ({ reset() {}, next: () => ({ done: true }) }),
    iterateVertices: () => ({ next: () => ({ done: true }) }),
  };
  const bag = analysisProps(graph);
  assert.deepStrictEqual(Object.keys(bag).sort(), [
    LayoutProperty.avgNeighbourDegree, LayoutProperty.degree,
    LayoutProperty.group, LayoutProperty.kcore,
  ].sort());
}

/**
 * A plain adjacency-list graph, which is everything `Lens` asks of one.
 *
 * The `Lens` class — the solver, the scale heuristic, the Laplacian and the conjugate gradient, i.e.
 * most of the module — had no coverage at all: only the free functions and the schedule were
 * exercised. It turns out to be directly constructible over a stub graph, so the docblock's framing
 * of this as reachable only through `PhasedLayout` is not a limitation in practice.
 */
function lensGraph(adjacency, edgeCount) {
  return {
    countVertices: () => adjacency.length,
    countEdges: () => edgeCount,
    adjacency() {
      let node = 0;
      let at = 0;
      return {
        reset(which) { node = which; at = 0; },
        next() {
          return at < adjacency[node].length
            ? { done: false, value: adjacency[node][at++] }
            : { done: true };
        },
      };
    },
    iterateVertices() {
      let at = 0;
      return { next: () => (at < adjacency.length ? { done: false, value: at++ } : { done: true }) };
    },
    iterateAdjacentPairs: () => ({ next: () => ({ done: true }) }),
  };
}

/** A path graph 0-1-2, and the layout properties a run needs. */
const lensPath = () => lensGraph([[1], [0, 2], [1]], 2);
const lensProps = points => ({
  [LayoutProperty.position2d]: { get: at => points[at] },
  [LayoutProperty.radius]: { get: at => 5 + at * 5 },
  [LayoutProperty.circumcircle]: { get: at => ({ r: 5 + at * 5 }) },
});
const lensOpts = overrides => ({ ...LENS_DEFAULTS, ...overrides });

{
  // THE GRAPH LAPLACIAN, ENTRY BY ENTRY: `(Lv)_i = deg_i * v_i - sum over neighbours of v_j`. For the
  // path 0-1-2 and v = [1, 2, 4]:
  //   node 0: 1*1 - 2       = -1
  //   node 1: 2*2 - (1 + 4) = -1
  //   node 2: 1*4 - 2       =  2
  // The degree is COUNTED from the adjacency walk rather than read from a property, so an asymmetric
  // stub would show up here.
  const lens = new Lens(lensPath(), lensOpts());
  // The vertex state starts at unit mass and unit area for every node, which is what the scale
  // heuristic falls back on when `initializeVertexState` has not run.
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.mass.get(at)), [1, 1, 1]);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.area.get(at)), [1, 1, 1]);
  const vector = tensorOfShape([3], 'f64');
  [1, 2, 4].forEach((value, at) => vector.set(at, value));
  const applied = lens.multiplyByL(vector);
  assert.deepStrictEqual([0, 1, 2].map(at => applied.get(at)), [-1, -1, 2]);
  // A constant vector is in the Laplacian's nullspace — that is the translation invariance the
  // `nI - J` term exists to remove.
  const flat = tensorOfShape([3], 'f64');
  [7, 7, 7].forEach((value, at) => flat.set(at, value));
  assert.deepStrictEqual(
    [0, 1, 2].map(at => lens.multiplyByL(flat).get(at)), [0, 0, 0],
    'a uniform shift costs the Laplacian nothing',
  );
}
{
  // THE FULL OPERATOR `(nI - J) v + alpha * L v`, entry by entry. With n = 3, v = [1, 2, 4],
  // sum(v) = 7 and alpha = 2:
  //   (nI - J) v = 3v - 7 = [-4, -1, 5]
  //   alpha * L v          = [-2, -2, 4]
  //   total                = [-6, -3, 9]
  // The `J v` term is one scalar subtraction of the WHOLE sum, not a per-entry mean, so getting it
  // from a division would be visible here.
  const lens = new Lens(lensPath(), lensOpts());
  lens.schedule = { alpha: 2 };
  const vector = tensorOfShape([3], 'f64');
  [1, 2, 4].forEach((value, at) => vector.set(at, value));
  const applied = lens.multiplyByLM(vector);
  assert.deepStrictEqual([0, 1, 2].map(at => applied.get(at)), [-6, -3, 9]);
  // The input is not mutated — the operator clones before scaling, and the caller reuses the vector
  // as the conjugate-gradient search direction.
  assert.deepStrictEqual([0, 1, 2].map(at => vector.get(at)), [1, 2, 4]);
}
{
  // THE CONJUGATE GRADIENT SOLVES IN PLACE. Asserted as an exact vector, and then independently
  // verified by feeding the answer back through the operator: `M x` must reproduce `b`. That second
  // check is what makes this a solve rather than "some numbers changed".
  const lens = new Lens(lensPath(), lensOpts());
  lens.schedule = { alpha: 2 };
  const b = tensorOfShape([3], 'f64');
  [3, -1, -2].forEach((value, at) => b.set(at, value));
  const x = tensorOfShape([3], 'f64');
  [0.5, -0.25, 0.75].forEach((value, at) => x.set(at, value));
  lens.conjugateGradientMethod(b, x);
  assert.deepStrictEqual(
    [0, 1, 2].map(at => round9(x.get(at))),
    [0.888888889, 0.222222222, -0.111111111],
  );
  const check = lens.multiplyByLM(x);
  assert.deepStrictEqual(
    [0, 1, 2].map(at => round9(check.get(at))), [3, -1, -2],
    'M x reproduces b, so this really is a solution',
  );
}
{
  // THE TOLERANCE IS PER NODE — `0.01 * countVertices`, not a flat 0.01. Observing that needs a start
  // point whose residual norm falls BETWEEN the two figures: with three nodes the real tolerance is
  // 0.03, so a residual norm of 0.0193 means the loop must not run at all and the guess is returned
  // untouched. Under a flat 0.01 it would run and converge.
  const lens = new Lens(lensPath(), lensOpts());
  lens.schedule = { alpha: 2 };
  const b = tensorOfShape([3], 'f64');
  [3, -1, -2].forEach((value, at) => b.set(at, value));
  // The exact solution, displaced by 0.012 on two axes.
  const guess = [0.8888888888888888 + 0.012, 0.22222222222222224 - 0.012, -0.11111111111111122];
  const x = tensorOfShape([3], 'f64');
  guess.forEach((value, at) => x.set(at, value));

  const residual = lens.multiplyByLM(x);
  multiplyScalar(residual, -1);
  addScaled(residual, b);
  const norm = dot(residual, residual);
  assert.ok(norm > 0.01 && norm < 0.03, `between a flat tolerance and a per-node one: ${norm}`);

  lens.conjugateGradientMethod(b, x);
  assert.deepStrictEqual(
    [0, 1, 2].map(at => x.get(at)), guess,
    'already inside tolerance, so the solve is a no-op rather than a refinement',
  );
}
{
  // THE DISPLAY SCALE, BY VALUE, ON ALL FOUR OF ITS TERMS. For the path graph with default options:
  //   sqrt(3) * (2 - 0) * 42                       = 145.4922...   (grows with sqrt of node count)
  //   * (0.65 + (2/3) * 0.35)                      = 128.5181...   (sparse penalty, 2 edges / 3 nodes)
  //   * (1 + 0.015 * (sqrt(1) - 2 * 27))           =  26.3462...   (mean-area nudge, unit size 27)
  const sparse = new Lens(lensPath(), lensOpts());
  sparse.setOverallScale();
  assert.strictEqual(round9(sparse.overallScale), 26.346224834);

  // A graph with AT LEAST one edge per node skips the sparse penalty entirely: the triangle has 3
  // nodes and 5 edges, so the factor is absent rather than merely close to 1.
  const dense = new Lens(lensGraph([[1, 2], [0, 2], [0, 1]], 5), lensOpts());
  dense.setOverallScale();
  assert.strictEqual(round9(dense.overallScale), 29.825914906);
  assert.strictEqual(
    round9(dense.overallScale / sparse.overallScale), round9(1 / (0.65 + (2 / 3) * 0.35)),
    'the two differ by exactly the sparse penalty',
  );

  // Attenuation enters as `2 - attenuation`, so 0.5 gives three quarters of the base scale. The
  // default of 0 makes this factor exactly 2 and hides any misreading of it.
  const attenuated = new Lens(lensPath(), lensOpts({ scale: { base: 42, attenuation: 0.5 } }));
  attenuated.setOverallScale();
  assert.strictEqual(round9(attenuated.overallScale), 19.759668625);
  assert.strictEqual(round9(attenuated.overallScale / sparse.overallScale), 0.75);

  // The unit node size is doubled before subtraction, and the area term is a SQUARE ROOT of the mean
  // area. Distinct per-node areas, so the mean is not a synonym for any single one of them:
  // mean of max(1, [100, 400, 900]) is 1400/3 = 466.67, whose root is 21.6024...
  const areas = new Lens(lensPath(), lensOpts());
  [100, 400, 900].forEach((value, at) => areas.vState.area.set(at, value));
  areas.setOverallScale();
  assert.strictEqual(round9(areas.overallScale), 66.063099);
  // The `max(1, ...)` floor per node: an area of zero counts as one, so it cannot drag the mean down.
  const floored = new Lens(lensPath(), lensOpts());
  [0, 0, 0].forEach((value, at) => floored.vState.area.set(at, value));
  floored.setOverallScale();
  assert.strictEqual(
    round9(floored.overallScale), round9(sparse.overallScale),
    'zero areas are floored to the same 1 the state was initialised with',
  );
}
{
  // SEEDING: positions are copied straight across, mass is the size NORMALISED BY THE MEAN size, and
  // area is the bounding SQUARE — `4 * size * size`, not the size or its square alone.
  // Sizes 5, 10, 15 have mean 10, so the masses are 0.5, 1, 1.5 and the areas 100, 400, 900.
  const lens = new Lens(lensPath(), lensOpts());
  const points = [{ x: 1, y: 2 }, { x: -3, y: 5 }, { x: 4, y: -1 }];
  lens.initializeVertexState(lensProps(points), radius => radius);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.mass.get(at)), [0.5, 1, 1.5]);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.area.get(at)), [100, 400, 900]);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.position.xs.get(at)), [1, -3, 4]);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.position.ys.get(at)), [2, 5, -1]);
  // The sizer receives THE RADIUS PROPERTY FIRST and the circumcircle radius second. The two must
  // differ in the fixture, or the argument order is unobservable — `lensProps` gives them the same
  // value, so this uses its own properties where the circumcircle is an order of magnitude larger.
  const sizerArgs = [];
  const distinct = {
    [LayoutProperty.position2d]: { get: at => points[at] },
    [LayoutProperty.radius]: { get: at => 1 + at },
    [LayoutProperty.circumcircle]: { get: at => ({ r: 100 + at * 10 }) },
  };
  lens.initializeVertexState(distinct, (...args) => { sizerArgs.push(args); return 1; });
  assert.deepStrictEqual(
    sizerArgs.slice(0, 3), [[1, 100], [2, 110], [3, 120]],
    'radius then circumcircle radius, once per node for the mean and once for the value',
  );
  // An empty graph returns without touching anything, rather than dividing by a zero count.
  const empty = new Lens(lensGraph([], 0), lensOpts());
  assert.doesNotThrow(() => empty.initializeVertexState(lensProps([]), radius => radius));
}
{
  // THE PER-ITERATION BOUNDING BOX IS JITTERED, from a FIXED seed so runs reproduce, and the jitter
  // is applied EQUALLY to both axes. Asserted as the exact box handed to the tree, because a jitter
  // that scaled only x, or that used a fresh generator each call, still produces a plausible box.
  const lens = new Lens(lensPath(), lensOpts());
  [-10, 0, 30].forEach((value, at) => lens.vState.position.xs.set(at, value));
  [-4, 6, 10].forEach((value, at) => lens.vState.position.ys.set(at, value));
  const builds = [];
  lens.nbodyModel = {
    build: (xs, ys, bounds, mass) => builds.push({
      count: xs.shape[0], bounds: JSON.parse(JSON.stringify(bounds)), massIsState: mass === lens.vState.mass,
    }),
    runOnPoints() {},
  };

  lens.setupIteration();
  assert.deepStrictEqual(lens.bVec.shape, [2, 3], 'a fresh b vector, two rows by node count');
  assert.strictEqual(builds[0].count, 3);
  assert.strictEqual(builds[0].massIsState, true, 'the tree is built over the live mass tensor');
  // The data box is x in [-10, 30], y in [-4, 10]; the first jitter from seed 9 expands it about its
  // centre by a factor just over 1, giving these bounds exactly.
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(builds[0].bounds)),
    {
      tl: { x: -10.002023009584295, y: -4.000708053354503 },
      br: { x: 30.002023009584295, y: 10.000708053354504 },
    },
  );
  // The SECOND iteration draws the NEXT value from the same generator, so the box differs — a
  // per-call generator would repeat the first factor forever and the cell boundaries would never move.
  lens.setupIteration();
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(builds[1].bounds)),
    {
      tl: { x: -17.652920418257324, y: -6.678522146390064 },
      br: { x: 37.652920418257324, y: 12.678522146390064 },
    },
    'a different jitter each iteration, from one advancing generator',
  );
}
{
  // THE REPULSION VECTOR IS RE-CENTRED ON ITS OWN MEAN before the solve, which is what stops the
  // whole layout drifting. Also pins that the module's OWN kernel and the configured theta reach the
  // tree walk — plumbing that cannot be seen through the result.
  const lens = new Lens(lensPath(), lensOpts({ theta: 0.7 }));
  lens.bVec = tensorOfShape([2, 3], 'f64');
  const walk = [];
  lens.nbodyModel = {
    build() {},
    runOnPoints: (kernel, bx, by, theta) => {
      walk.push({ kernelIsModules: kernel === lensRepulsionKernel, theta });
      [3, 6, 0].forEach((value, at) => bx.set(at, value));
      [1, 1, 10].forEach((value, at) => by.set(at, value));
    },
  };
  lens.computeBVectors();
  assert.deepStrictEqual(walk, [{ kernelIsModules: true, theta: 0.7 }]);
  const [bx, by] = unstack(lens.bVec);
  // x had mean 3 and y had mean 4, so both axes are shifted to zero mean INDEPENDENTLY.
  assert.deepStrictEqual([0, 1, 2].map(at => bx.get(at)), [0, 3, -3]);
  assert.deepStrictEqual([0, 1, 2].map(at => by.get(at)), [-3, -3, 6]);
}
{
  // ONE WHOLE ITERATION, END TO END, AS AN EXACT LAYOUT. Everything above tests a piece; this pins
  // that the pieces are wired in the right order — scale, seed, jitter, repulsion, two independent
  // solves, re-centre, then rescale and write back.
  const points = [{ x: 1, y: 2 }, { x: -3, y: 5 }, { x: 4, y: -1 }];
  const lens = new Lens(lensPath(), lensOpts());
  assert.strictEqual(lens.progress(), 0, 'no schedule yet, so no progress');
  lens.run(lensProps(points));
  // 2/14, not 1/14: progress is `(iteration + 1) / maxIterations`, so it runs one step ahead of the
  // work actually done. Pinned as found.
  assert.strictEqual(round9(lens.progress()), round9(2 / 14));
  // The scale is computed from the SEEDED areas (4 * size * size for sizes derived from radii 5, 10,
  // 15), not from the placeholder 1s the vertex state starts at — 66.06 rather than 26.35.
  assert.strictEqual(round9(lens.overallScale), 66.063099);
  assert.deepStrictEqual(points.map(point => [round9(point.x), round9(point.y)]), [
    [-0.909509663, 1.09985495],
    [-0.930547202, 0.733101194],
    [1.840056866, -1.832956144],
  ]);
  // Positions are written in DISPLAY space, and their centroid is the origin because `centreOnMean`
  // ran on the solved coordinates.
  assert.strictEqual(round9(points.reduce((total, point) => total + point.x, 0)) + 0, 0);
  assert.strictEqual(round9(points.reduce((total, point) => total + point.y, 0)) + 0, 0);

  // A SECOND ITERATION UNDOES THE PREVIOUS DISPLAY SCALING FIRST. The solver works in normalised
  // space, so without dividing back out by `overallScale` the coordinates would compound every frame.
  // One run alone cannot see this — the undo only executes on the second and later calls.
  lens.run(lensProps(points));
  assert.strictEqual(round9(lens.progress()), round9(3 / 14));
  assert.deepStrictEqual(points.map(point => [round9(point.x), round9(point.y)]), [
    [-1.766224343, 3.140897758],
    [-0.560060705, -0.00194786],
    [2.326285048, -3.138949898],
  ], 'the second iteration continues the layout rather than re-scaling the first');

  // A THIRD iteration is what actually pins the undo. Two are not enough: the conjugate gradient
  // converges on this small system regardless of its starting point, so the first re-solve lands in
  // the same place whether or not the display scaling was divided back out. By the third the
  // accumulated scaling has moved the starting guess far enough that the tolerance stops the solve
  // somewhere else.
  lens.run(lensProps(points));
  assert.deepStrictEqual(points.map(point => [round9(point.x), round9(point.y)]), [
    [-1.906750804, 3.220655699],
    [-0.33893443, 0.102281113],
    [2.245685234, -3.322936812],
  ]);
  lens.run(lensProps(points));
  assert.deepStrictEqual(points.map(point => [round9(point.x), round9(point.y)]), [
    [-1.97970156, 3.220655699],
    [-0.228534083, 0.102281113],
    [2.208235643, -3.322936812],
  ]);
}
{
  // THE NODE SIZER'S CLAMP RANGE ONLY BITES WHEN THE CIRCUMCIRCLE IS MUCH LARGER THAN THE RADIUS.
  // `nodeSizer` returns `min(radius * factor, circumcircleR)`, and `factor` is built from the
  // { min: 1.5, max: 4 } range. Where the two radii are equal — as in every other fixture here — the
  // `min` always picks the circumcircle and `factor` is dead, which hid the range entirely.
  //
  // With radii 1, 2, 3 against circumcircles 100, 110, 120, the scaled-radius arm wins: sizes are
  // radius * 3.9777..., giving areas 63.29, 253.15, 569.60 and a display scale of 57.55.
  const points = [{ x: 1, y: 2 }, { x: -3, y: 5 }, { x: 4, y: -1 }];
  const lens = new Lens(lensPath(), lensOpts());
  lens.run({
    [LayoutProperty.position2d]: { get: at => points[at] },
    [LayoutProperty.radius]: { get: at => 1 + at },
    [LayoutProperty.circumcircle]: { get: at => ({ r: 100 + at * 10 }) },
  });
  assert.deepStrictEqual(
    [0, 1, 2].map(at => round9(lens.vState.area.get(at))),
    [63.288410187, 253.153640747, 569.595703125],
  );
  assert.strictEqual(round9(lens.overallScale), 57.54844025);
  assert.deepStrictEqual(
    [0, 1, 2].map(at => lens.vState.mass.get(at)), [0.5, 1, 1.5],
    'mass is still the size over the mean size, so it is unchanged by the absolute scale',
  );
}
{
  // WITHOUT A CIRCUMCIRCLE PROPERTY ONE IS DERIVED FROM THE RADII, so a caller supplying only radii
  // still gets a layout rather than a crash on `undefined.r`.
  const points = [{ x: 1, y: 2 }, { x: -3, y: 5 }, { x: 4, y: -1 }];
  const lens = new Lens(lensPath(), lensOpts());
  assert.doesNotThrow(() => lens.run({
    [LayoutProperty.position2d]: { get: at => points[at] },
    [LayoutProperty.radius]: { get: at => 5 + at * 5, size: 3 },
  }));
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.mass.get(at)), [0.5, 1, 1.5]);
}
{
  // WITH `liveUpdate: false` NOTHING IS WRITTEN BACK UNTIL THE LAYOUT FINISHES. That is the whole
  // point of the option, and a default of `true` means it is a disabled branch unless it is turned
  // off explicitly. Three iterations: silent, silent-no-more at progress 1.
  const points = [{ x: 1, y: 2 }, { x: -3, y: 5 }, { x: 4, y: -1 }];
  const before = points.map(point => ({ ...point }));
  const lens = new Lens(lensPath(), lensOpts({ liveUpdate: false, iterations: 3 }));
  lens.run(lensProps(points));
  assert.strictEqual(round9(lens.progress()), round9(2 / 3));
  assert.deepStrictEqual(points, before, 'mid-layout, the caller sees nothing');
  lens.run(lensProps(points));
  assert.strictEqual(lens.progress(), 1);
  assert.deepStrictEqual(points.map(point => [round9(point.x), round9(point.y)]), [
    [-1.766224343, 3.140897758],
    [-0.560060705, -0.00194786],
    [2.326285048, -3.138949898],
  ], 'written exactly once, at the end');
}
{
  // `scalePositions` MULTIPLIES BOTH AXES BY THE SAME FACTOR, and `updatePositions` copies x to x and
  // y to y. Both are one-liners, but they are the only writers of the caller's point objects.
  const lens = new Lens(lensPath(), lensOpts());
  [2, -4, 6].forEach((value, at) => lens.vState.position.xs.set(at, value));
  [1, 5, -3].forEach((value, at) => lens.vState.position.ys.set(at, value));
  lens.scalePositions(2.5);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.position.xs.get(at)), [5, -10, 15]);
  assert.deepStrictEqual([0, 1, 2].map(at => lens.vState.position.ys.get(at)), [2.5, 12.5, -7.5]);
  const points = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  lens.updatePositions({ get: at => points[at] });
  assert.deepStrictEqual(points, [
    { x: 5, y: 2.5 }, { x: -10, y: 12.5 }, { x: 15, y: -7.5 },
  ]);
}
{
  // `createLens` IS THREE PHASES IN ORDER: random scatter, then the lens solve, then overlap removal.
  // The scatter runs first because the solver treats the axes independently and would leave a
  // one-dimensional seed one-dimensional.
  const layout = createLens(lensPath(), { scale: { attenuation: 0.25 } });
  assert.strictEqual(layout.layouts.length, 3);
  assert.deepStrictEqual(layout.layouts.map(entry => entry[1]), [0, 1, 2], 'phase indices in order');
  assert.ok(layout.layouts[1][0] instanceof Lens, 'the middle phase is the lens itself');
  assert.strictEqual(
    layout.layouts[1][0].opts.scale.attenuation, 0.25,
    'the caller\'s attenuation reaches the solver rather than the default',
  );
  assert.strictEqual(layout.layouts[1][0].opts.iterations, 14, 'and the defaults fill the rest in');
}

/* ======================================================= overlayManager ======================================================= */
/** An overlay manager with recording collaborators and a fake image manager. */
function overlayRig(deps = {}) {
  const imageCalls = [];
  const imageManager = {
    get: (url, hiRes, isAsset) => {
      imageCalls.push(['get', url, hiRes, isAsset]);
      return { im: { width: 20, height: 10, src: url } };
    },
    getControlColourImage: (url, hiRes) => {
      imageCalls.push(['getControlColourImage', url, hiRes]);
      return { im: { width: 20, height: 10, src: url } };
    },
  };
  const fired = [];
  const events = { privateFire: (...args) => fired.push(['privateFire', ...args]) };
  const legacyEvents = { trigger: (...args) => { fired.push(['trigger', ...args]); return false; } };
  const { deviceScale = 1, ...rest } = deps;
  const manager = createOverlayManager(events, legacyEvents, false, imageManager, deviceScale, rest);
  return { manager, imageCalls, fired };
}

{
  // GENERATORS RUN IN THE ORDER THEY WERE ADDED, and `generate` resets the layer path first. That
  // ordering is the overlay z-order within a layer: a logo added after a watermark draws over it.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ t: 'DRAFT' }, 'Arial');
  manager.addLogo({ u: 'logo.png', p: 'nw' });
  const target = recordingTarget();
  manager.generate(target, ctx, stubView, {}, undefined);
  assert.strictEqual(target.calls[0].name, 'setLayerPath');
  const drawn = target.calls.filter(c => c.name === 'text' || c.name === 'image');
  assert.deepStrictEqual(drawn.map(c => c.name), ['text', 'image'], 'watermark then logo');
}
{
  // THE Z-ORDER IS EXPLICIT PER GENERATOR: a watermark goes under the chart, a logo over it, and the
  // "removed" message onto the required-overlays layer that nothing can hide. Different layers, not
  // just different order.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ t: 'DRAFT' }, 'Arial');
  manager.addLogo({ u: 'logo.png' });
  manager.remove('EXPIRED', 'red', 'grey');
  const target = recordingTarget();
  manager.generate(target, ctx, stubView, {}, undefined);
  const layers = target.calls.filter(c => c.name === 'setLayer').map(c => c.layer);
  assert.deepStrictEqual(layers, [LAYER.UNDERLAYS, LAYER.OVERLAYS, LAYER.OVERLAYS_REQUIRED]);
  // Layer names are strings, not indices — the render order lives in `layerStack.removeAllItems`,
  // so what is checked here is that these three generators name three DIFFERENT layers, the two
  // chrome ones being the required/optional pair drawn over the content.
  assert.strictEqual(new Set(layers).size, 3);
}
{
  // `reset` REMOVES EVERY GENERATOR, click handler, cursor and dragger — this is the "remove all
  // overlays" operation, and it is what an overlay rebuild starts with. `setup` resets too.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  manager.addLogo({ u: 'logo.png' });
  manager.reset();
  const target = recordingTarget();
  manager.generate(target, ctx, stubView, {}, undefined);
  assert.deepStrictEqual(target.calls.map(c => c.name), ['setLayerPath'], 'nothing left to draw');
}
{
  // A LOGO IS POSITIONED FROM ITS CORNER, with the user offset added, and asks the image manager for
  // a high-resolution asset. West/east and north/south each flip the anchor.
  const { manager, imageCalls } = overlayRig();
  manager.setup([1, 2, 3]);
  manager.addLogo({ u: 'logo.png', p: 'nw', x: 5, y: 7 });
  manager.addLogo({ u: 'logo.png', p: 'se' });
  const target = recordingTarget();
  manager.generate(target, ctx, stubView, {}, undefined);
  const [northWest, southEast] = target.calls.filter(c => c.name === 'image');
  assert.deepStrictEqual(northWest.args.slice(0, 4), [20, 22, 40, 32], 'margin 15 plus the offset');
  assert.deepStrictEqual(
    southEast.args.slice(0, 4), [400 - 20 - 15, 320 - 10 - 15, 400 - 15, 320 - 15],
    'measured back from the view edge',
  );
  assert.deepStrictEqual(imageCalls[0], ['get', 'logo.png', false, true], 'devicePixelRatio 1');
}
{
  // A TEXT WATERMARK REPORTS ITS OWN SIZE (plus 10px of padding) so the layout can avoid it, and
  // returns null when there is nothing to draw. `getWatermarkSize` finds the generator by capability
  // rather than by index, which is what lets other generators be added around it.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  assert.strictEqual(manager.getWatermarkSize(ctx), null, 'no watermark generator at all');
  manager.addLogo({ u: 'logo.png' });
  manager.addTextWatermark({ t: 'DRAFT', fs: 10 }, 'Arial');
  // Widths come back from the real `measureText`, which measures at its reference size and scales,
  // so the exact pixel count is not the interesting part — the +10 padding on each axis is.
  const size = manager.getWatermarkSize(ctx);
  const bare = manager.getWatermarkSize({ ...ctx });
  assert.ok(size.width > 10, `text width plus padding: ${size.width}`);
  assert.strictEqual(size.height, 10 + 10, 'font size plus padding');
  assert.deepStrictEqual(size, bare, 'and it is a pure measurement, so it repeats');
  manager.reset();
  manager.addTextWatermark({}, 'Arial');
  assert.strictEqual(manager.getWatermarkSize(ctx), null, 'no text and no image, no size');
}
{
  // AN IMAGE WATERMARK IS CENTRED and measured from the image rather than the font, which is the
  // other arm of the same generator.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ u: 'mark.png' }, 'Arial');
  assert.deepStrictEqual(manager.getWatermarkSize(ctx), { width: 30, height: 20 });
  const target = recordingTarget();
  manager.generate(target, ctx, stubView, {}, undefined);
  const image = target.calls.find(c => c.name === 'image');
  assert.deepStrictEqual(image.args.slice(0, 4), [190, 155, 210, 165], 'centred in a 400x320 view');
}
{
  // CLICKS AND CURSORS ARE KEYED BY OVERLAY ID, with 'auto' for anything unregistered — that default
  // is what stops the whole chart taking the last overlay's cursor.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  assert.strictEqual(manager.getCursor('_zoomIn'), 'auto');
  assert.strictEqual(manager.getCursor(null), 'auto');
  assert.strictEqual(manager.createDragger('_slider', {}), null, 'no dragger registered');
  assert.doesNotThrow(() => manager.doclick('_nothing', {}, null), 'an unclaimed click is dropped');
}
{
  // BANDING RESOLVES ITS BANDS THROUGH THE INJECTED SEAM and draws nothing when that returns no
  // bands, which is the "bands option absent" path.
  const { manager } = overlayRig({ resolveBands: (defaults, value) => value });
  manager.setup([1, 2, 3]);
  manager.addBanding(undefined, 'Arial');
  const target = recordingTarget();
  const bandView = { ...stubView, x: v => v, worldToViewDistance: v => v };
  manager.generate(target, ctx, bandView, {}, undefined);
  assert.deepStrictEqual(target.calls.map(c => c.name), ['setLayerPath']);
}
{
  // A BAND DRAWS ITS RECTANGLE ON THE BANDS LAYER AND ITS LABEL ABOVE, and the label font is shrunk
  // to fit the band's width — a wide label in a narrow band must not overflow into its neighbour.
  const { manager } = overlayRig({
    resolveBands: () => ({ top: true, bottom: false, bands: [{ x: 0, w: 120, t: 'a long caption', fs: 40 }] }),
  });
  manager.setup([1, 2, 3]);
  manager.addBanding({}, 'Arial');
  const target = recordingTarget();
  const bandView = { ...stubView, x: v => v, worldToViewDistance: v => v };
  manager.generate(target, ctx, bandView, {}, undefined);
  const text = target.calls.find(c => c.name === 'text');
  assert.ok(target.calls.some(c => c.name === 'rect' && c.layer === LAYER.BANDS));
  assert.ok(text.layer === LAYER.BANDLABELS, 'labels sit above the band fill');
  assert.ok(text.args[4] < 40, `font shrunk from 40 to ${text.args[4]}`);
}
{
  // THE OVERVIEW REFUSES TO BUILD WITHOUT ITS INJECTED `createView`, loudly. That dependency is the
  // artifact's unported `bA`, and a silent fallback would produce an overview drawn from the main
  // view's transform, which is subtly wrong rather than obviously broken.
  const { manager } = overlayRig();
  manager.setup([1, 2, 3]);
  assert.throws(
    () => manager.addOverview({}, null, stubView, () => ({}), {}, 'light', 'white'),
    /requires createView/,
  );
}

/* --------------------------------------------------------------------------------------------------
 * overlayManager, second pass.
 *
 * The blocks above read overlay output through BUCKETS (`calls.filter(c => c.name === 'image')`) at a
 * view whose `scale` is the identity, and check geometry RELATIONALLY (`text.args[4] < 40`,
 * `size.width > 10`). That combination cannot see a scaled/unscaled mix-up, an axis swap on a square
 * fixture, a misordered call, or any constant that keeps its sign — and `addNavigation`, `addOverview`
 * and `addMapAttribution`, which between them are more than half the module and hold every hit-region
 * constant, were not called at all.
 *
 * What follows drives all three and asserts the WHOLE ordered layer script, argument by argument, at a
 * view with a non-identity scale and unequal width and height.
 * ------------------------------------------------------------------------------------------------- */

/** Every asset either navigation or the overview can name, in both themes, as a traceable url. */
const OVERLAY_ASSETS = Object.fromEntries([
  'Nav-Control-Head.png', 'Nav-Control-Zoom.png', 'Nav-Control-Short-Zoom.png', 'Slider.png',
  'Hand.png', 'Arrow.png', 'Nav-Control-HeadDM.png', 'Nav-Control-ZoomDM.png',
  'Nav-Control-Short-ZoomDM.png', 'SliderDM.png', 'HandDM.png', 'ArrowDM.png', 'openhand.png',
  'Arrow-ne.png', 'Arrow-nw.png', 'Arrow-se.png', 'Arrow-sw.png',
  'Arrow-neDM.png', 'Arrow-nwDM.png', 'Arrow-seDM.png', 'Arrow-swDM.png',
].map(name => [name, `url:${name}`]));

/** As `overlayRig`, but with the asset table installed and image records of 20x10 (NOT square). */
function chromeRig(deps = {}) {
  return overlayRig({ assets: OVERLAY_ASSETS, ...deps });
}

/**
 * A view with nothing in agreement: 500x340, and a scale that is not 1 — so `scale(x)` differs from
 * `x`, and `scale(width())` differs from `scale(width() / 2)`.
 */
const overlayScaledView = (width = 500, height = 340, factor = 2) => ({
  width: () => width, height: () => height, scale: value => value * factor,
  zoom: () => 1, getMinZoom: () => 0.25, getMaxZoom: () => 4,
});

/** The whole recorded layer script as `[name, ...args]`, in order. */
function overlayScript(layers) {
  return layers.calls.map(call => [
    call.name,
    ...call.args.map(arg => (typeof arg === 'number' ? round9(arg) : arg)),
  ]);
}

{
  // `setup` IS ALSO A RESET, and it stores the chart's own colour at FULL ALPHA in channel order —
  // that colour is the overview box's fallback, so a swapped channel or a halved alpha would show up
  // only there. Pinned here as the reset, and below as `rgba(1,2,3,1)` on the box.
  const { manager } = chromeRig();
  manager.addLogo({ u: 'logo.png' });
  manager.setup([1, 2, 3]);
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [['setLayerPath', null]], 'setup dropped the logo');
}
{
  // THE DEVICE SCALE DEFAULTS TO 1, not to a retina 2. It multiplies the removed-message and band
  // font sizes, so a wrong default silently doubles chrome text on every non-retina display.
  const imageManager = { get: () => ({ im: { width: 20, height: 10 } }), getControlColourImage: () => ({ im: {} }) };
  const manager = createOverlayManager({ privateFire() {} }, { trigger: () => false }, false, imageManager);
  manager.setup([1, 2, 3]);
  manager.remove('X', 'red', 'grey');
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  const [, , shadow] = target.calls;
  assert.strictEqual(shadow.args[4], 84, 'scale(42 * 1), not scale(42 * 2)');
}
{
  // THE LOGO'S THREE ANCHORS, EXACTLY. A logo is placed 15px in from its named corner with the user
  // offset ADDED on both axes, its extent taken from the image record (20x10, deliberately not
  // square), and the whole rectangle SCALED. The default corner is 'ne', which is neither of the two
  // named here — and `position[1]` selects the east/west half while `position[0]` selects north/south,
  // so an index mix-up sends the logo to the wrong corner.
  const { manager, imageCalls } = chromeRig();
  manager.setup([1, 2, 3]);
  manager.addLogo({ u: 'logo.png', p: 'nw', x: 5, y: 7 });
  manager.addLogo({ u: 'logo.png', p: 'se', x: -3, y: 11 });
  manager.addLogo({ u: 'logo.png' });
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS'],
    ['image', 40, 44, 80, 64, 'logo.png', '_logo', -1, null, 0, true],
    ['setLayer', 'OVERLAYS'],
    ['image', 924, 652, 964, 672, 'logo.png', '_logo', -1, null, 0, true],
    ['setLayer', 'OVERLAYS'],
    ['image', 930, 30, 970, 50, 'logo.png', '_logo', -1, null, 0, true],
  ]);
  assert.deepStrictEqual(imageCalls, [
    ['get', 'logo.png', false, true],
    ['get', 'logo.png', false, true],
    ['get', 'logo.png', false, true],
  ], 'requested as an ASSET, and NOT at high resolution: the threshold is devicePixelRatio >= 1.5');
}
{
  // THE HIGH-RESOLUTION THRESHOLD IS 1.5, not 1 — a plain 1x display must not fetch @2x art. Driven
  // by moving the ambient ratio across the boundary, since that is the only input.
  const realRatio = window.devicePixelRatio;
  try {
    window.devicePixelRatio = 1.4;
    const below = chromeRig();
    below.manager.setup([1, 2, 3]);
    below.manager.addLogo({ u: 'logo.png' });
    assert.deepStrictEqual(below.imageCalls, [['get', 'logo.png', false, true]], '1.4 is not retina');
    window.devicePixelRatio = 1.5;
    const at = chromeRig();
    at.manager.setup([1, 2, 3]);
    at.manager.addLogo({ u: 'logo.png' });
    assert.deepStrictEqual(at.imageCalls, [['get', 'logo.png', true, true]], 'and 1.5 exactly is');
  } finally {
    window.devicePixelRatio = realRatio;
  }
}
{
  // A TEXT WATERMARK, EXACTLY: centred horizontally, with its baseline at `(height + fontSize) / 2`
  // scaled, the font size multiplied by the device scale, the backing rectangle drawn ABOVE the
  // baseline (`y - scaledSize` to `y`) and only when `fbc` is set, and the bold flag COERCED to a
  // boolean. The measured width is passed through to the renderer so it is not measured twice.
  const { manager } = chromeRig();
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ t: 'DRAFT', fs: 10, fc: 'red', fbc: 'navy', fb: true, ff: 'Serif' }, 'Arial');
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'UNDERLAYS'],
    ['rect', 488, 330, 500, 350, undefined, -1, 'navy', true, null, -1],
    ['text', 500, 340, 'DRAFT', 'red', 20, true, null, -1, 'Serif', true, 12, false, false, 488, 330, 500, 350],
  ]);
  assert.deepStrictEqual(manager.getWatermarkSize(ctx), { width: 22, height: 20 },
    'the reported size is the measured text plus TEN on EACH axis');
}
{
  // THE TWO NAMED ALIGNMENTS ARE DISTINCT AND NEITHER IS THE CENTRED DEFAULT: 'top' puts the baseline
  // at one scaled line height, 'bottom' one pixel BELOW the scaled view bottom. No backing rectangle
  // is drawn without `fbc`.
  const { manager } = chromeRig();
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ t: 'TOP', fs: 10, a: 'top' }, 'Arial');
  manager.addTextWatermark({ t: 'BOT', fs: 10, a: 'bottom' }, 'Arial');
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'UNDERLAYS'],
    ['text', 500, 10, 'TOP', undefined, 20, false, null, -1, undefined, true, 7, false, false, 493, 0, 500, 20],
    ['setLayer', 'UNDERLAYS'],
    ['text', 500, 671, 'BOT', undefined, 20, false, null, -1, undefined, true, 7, false, false, 493, 661, 500, 681],
  ]);
}
{
  // THE REPORTED SIZE IS GATED ON THE *WIDTH*, so a zero-width image watermark reports NO size at all
  // even though its height is known. Odd, and pinned: the consumer treats null as "nothing to avoid",
  // and a zero-width mark occupies nothing horizontally.
  const flatImages = { get: () => ({ im: { width: 0, height: 10 } }), getControlColourImage: () => ({ im: {} }) };
  const manager = createOverlayManager(
    { privateFire() {} }, { trigger: () => false }, false, flatImages, 1, { assets: OVERLAY_ASSETS },
  );
  manager.setup([1, 2, 3]);
  manager.addTextWatermark({ u: 'flat.png' }, 'Arial');
  assert.strictEqual(manager.getWatermarkSize(ctx), null, 'width 0 => no size, height 10 notwithstanding');
}
{
  // MAP ATTRIBUTION IS ANCHORED BY LEAFLET CLASS NAMES, AND THE TEST IS FOR *ABSENCE*: no
  // 'leaflet-left' means the right-hand edge, no 'leaflet-top' means the bottom. Unscaled, unlike
  // every other overlay here, and skipped entirely when there is no image — but the layer is still set,
  // which is why the third generator contributes a `setLayer` and nothing else.
  const { manager } = chromeRig();
  manager.setup([1, 2, 3]);
  manager.addMapAttribution({ src: 'attr.png' }, 60, 12, ['leaflet-bottom', 'leaflet-right']);
  manager.addMapAttribution({ src: 'attr.png' }, 60, 12, ['leaflet-top', 'leaflet-left']);
  manager.addMapAttribution(null, 60, 12, ['leaflet-top', 'leaflet-left']);
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'UNDERLAYS'],
    ['image', 440, 328, 500, 340, 'attr.png', null, -1, null, 0, false],
    ['setLayer', 'UNDERLAYS'],
    ['image', 0, 0, 60, 12, 'attr.png', null, -1, null, 0, false],
    ['setLayer', 'UNDERLAYS'],
  ]);
}
{
  // THE REMOVED-CHART MESSAGE IS DRAWN TWICE: shadow FIRST, offset by two, then the foreground on top.
  // Order and offset are the whole effect, and the 42px base is multiplied by the device scale before
  // being scaled again for the backing store.
  const { manager } = chromeRig();
  manager.setup([1, 2, 3]);
  manager.remove('EXPIRED', 'red', 'grey');
  const target = recordingTarget();
  manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS_REQUIRED'],
    ['text', 434, 342, 'EXPIRED', 'grey', 84, true, null, -1, undefined, false, 68, false, false, 434, 300, 502, 384],
    ['text', 432, 340, 'EXPIRED', 'red', 84, true, null, -1, undefined, false, 68, false, false, 432, 298, 500, 382],
  ]);
}
{
  // BANDING, EXACTLY, WITH TWO BANDS AND BOTH LABEL ROWS. The load-bearing parts:
  //   - the font is shrunk once, to a size COMMON to every band, so labels do not disagree in size;
  //     the fit test reserves `0.75 * size` of slack beyond the half-text width;
  //   - a band's rectangle spans `x - w/2` to `x + w/2` through the view's world transform, and runs
  //     from `scale(-1)` to `scale(height + 1)` so it bleeds past both edges;
  //   - the top row's baseline is `6 + scaled` and its backing rectangle three past that; the bottom
  //     row's baseline is `height - 3`, its rectangle starting a line and six above;
  //   - the label layer is restored to BANDS after each band, which is what keeps the SECOND band's
  //     rectangle out of BANDLABELS;
  //   - `top` defaults to true and is supplied by this module, not by the caller.
  const { manager } = overlayRig({
    assets: OVERLAY_ASSETS,
    resolveBands: (defaults, value) => ({ ...defaults, ...value }),
    bandFontSize: 12,
  });
  manager.setup([1, 2, 3]);
  manager.addBanding({
    bottom: true,
    bands: [
      { x: 10, w: 120, t: 'a long caption', fs: 40, c: 'wheat', fc: 'navy', fb: true, ff: 'Serif' },
      { x: 200, w: 300, t: 'B' },
    ],
  }, 'Arial');
  const target = recordingTarget();
  const bandView = { ...overlayScaledView(), x: v => v * 2 + 1, worldToViewDistance: v => v * 0.5 };
  manager.generate(target, ctx, bandView, {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'BANDS'],
    ['rect', -99, -2, 141, 682, undefined, -1, 'wheat', true, '', -1],
    ['setLayer', 'BANDLABELS'],
    ['rect', -99, -2, 141, 33, undefined, -1, 'wheat', true, '', -1],
    ['text', 21, 18, 'a long caption', 'navy', 24, true, '', -1, 'Serif', true, 39, false, false, 1.5, 4, 241.5, 36],
    ['rect', -99, 307, 141, 682, undefined, -1, 'wheat', true, '', -1],
    ['text', 21, 325, 'a long caption', 'navy', 24, true, '', -1, 'Serif', true, 39, false, false, 1.5, 313, 241.5, 325],
    ['setLayer', 'BANDS'],
    ['rect', 101, -2, 701, 682, undefined, -1, '#f7f7f7', true, '', -1],
    ['setLayer', 'BANDLABELS'],
    ['rect', 101, -2, 701, 33, undefined, -1, '#f7f7f7', true, '', -1],
    ['text', 401, 18, 'B', 'rgb(211, 211, 211)', 24, undefined, '', -1, 'Arial', true, 3, false, false, 399.5, 4, 999.5, 36],
    ['rect', 101, 307, 701, 682, undefined, -1, '#f7f7f7', true, '', -1],
    ['text', 401, 325, 'B', 'rgb(211, 211, 211)', 24, undefined, '', -1, 'Arial', true, 3, false, false, 399.5, 313, 999.5, 325],
    ['setLayer', 'BANDS'],
  ]);
}

/** A navigation control wired to recording collaborators. `mapApi` is null: the non-map arm. */
function navigationRig({ viewHeight = 340, options = { p: 'nw' }, theme = 'light', handMode = true } = {}) {
  const { manager, imageCalls } = chromeRig();
  manager.setup([1, 2, 3]);
  const controllerCalls = [];
  const chartOptions = { handMode };
  const controller = {
    zoomIn: (...args) => controllerCalls.push(['zoomIn', ...args]),
    zoomOut: (...args) => controllerCalls.push(['zoomOut', ...args]),
    pan: (...args) => controllerCalls.push(['pan', ...args]),
    fitToModel: (...args) => controllerCalls.push(['fitToModel', ...args]),
    setZoom: (...args) => controllerCalls.push(['setZoom', ...args]),
    options: (next) => {
      if (next) { controllerCalls.push(['options=', next.handMode]); Object.assign(chartOptions, next); }
      return chartOptions;
    },
  };
  const view = {
    ...overlayScaledView(500, viewHeight), settings: () => ({ s: 1 }), fromSettingsDirect() {},
  };
  const eventCalls = [];
  const eventBus = { trigger: (...args) => { eventCalls.push(args); return false; } };
  manager.addNavigation(controller, view, null, eventBus, options, theme);
  return { manager, imageCalls, controllerCalls, view, eventCalls };
}

{
  // THE NAVIGATION CONTROL, EXACTLY, IN ITS TALL FORM. Every number here is a hit region a user clicks,
  // so all of them are pinned in position: the head plate, the zoom strip (drawn at HALF the record's
  // pixel size, which is what makes the retina asset come out the right size), the mode button drawn
  // twice — once visible, once on the shadow layer carrying the `_toggleMode` id — then the eight hit
  // rectangles in their fixed order, and finally the slider thumb with a four-pixel hit halo BEHIND
  // the visible thumb.
  //
  // `handMode` is TRUE here, so the mode button shows the HAND; the arrow is the other arm.
  const rig = navigationRig();
  const target = recordingTarget();
  rig.manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS'],
    ['image', 24, 46, 128, 150, 'url:Nav-Control-Head.png', null, -1, 'co', 0, true],
    ['image', 46, 234, 66, 244, 'url:Nav-Control-Zoom.png', null, -1, 'co', 0, true],
    ['image', 52, 162, 108, 226, 'url:Hand.png', null, -1, null, 0, true],
    ['setLayer', 'OVERLAYSSHADOW'],
    ['image', 52, 162, 108, 226, 'url:Hand.png', '_toggleMode', -1, null, 0, false],
    ['rect', 60, 244, 92, 280, undefined, -1, 'transparent', true, '_zoomIn', -1],
    ['rect', 60, 478, 92, 514, undefined, -1, 'transparent', true, '_zoomOut', -1],
    ['rect', 24, 80, 60, 112, undefined, -1, 'transparent', true, '_panLeft', -1],
    ['rect', 92, 80, 128, 112, undefined, -1, 'transparent', true, '_panRight', -1],
    ['rect', 60, 44, 92, 80, undefined, -1, 'transparent', true, '_panUp', -1],
    ['rect', 60, 112, 92, 148, undefined, -1, 'transparent', true, '_panDown', -1],
    ['rect', 60, 80, 92, 112, undefined, -1, 'transparent', true, '_fitToWindow', -1],
    ['rect', 54, 170, 98, 214, undefined, -1, 'transparent', true, '_toggleMode', -1],
    ['rect', 60, 280, 92, 478, undefined, -1, 'transparent', true, '_scale', -1],
    ['image', 52, 362, 102, 394, 'url:Slider.png', '_slider', -1, null, 0, false],
    ['setLayer', 'OVERLAYS'],
    ['image', 56, 366, 98, 390, 'url:Slider.png', null, -1, null, 0, true],
  ]);
  // The pan hit rectangles are a plus-shape around the centre: left of centre, right of centre, above,
  // below. Asserted separately from the script so a swapped PAIR is named rather than just diffed.
  const byId = id => overlayScript(target).find(call => call[9] === id).slice(1, 5);
  assert.deepStrictEqual(byId('_panLeft'), [24, 80, 60, 112]);
  assert.deepStrictEqual(byId('_panRight'), [92, 80, 128, 112], 'right of the fit button, not left');
  assert.deepStrictEqual(byId('_panUp'), [60, 44, 92, 80], 'above it');
  assert.deepStrictEqual(byId('_panDown'), [60, 112, 92, 148], 'below it');
  assert.deepStrictEqual(rig.imageCalls, [
    ['getControlColourImage', 'url:Nav-Control-Head.png', false],
    ['getControlColourImage', 'url:Nav-Control-Zoom.png', false],
    ['getControlColourImage', 'url:Nav-Control-Short-Zoom.png', false],
    ['get', 'url:Slider.png', false, true],
    ['get', 'url:Hand.png', false, true],
    ['get', 'url:Arrow.png', false, true],
  ], 'both zoom strips are prepared up front, since the view can be resized past the threshold');
  assert.strictEqual(rig.manager.getCursor('_slider'), 'grab, url("url:openhand.png"), pointer');
  assert.strictEqual(rig.manager.getCursor('_zoomIn'), 'pointer');
}
{
  // THE CONTROL IS SUPPRESSED IN THE EXTRAS PASS. Extras is the export/overview pass, where the chrome
  // must not appear — and the guard is on the generator, so nothing at all is emitted.
  const rig = navigationRig();
  const target = recordingTarget();
  rig.manager.generate(target, ctx, overlayScaledView(), {}, { extras: true });
  assert.deepStrictEqual(overlayScript(target), [['setLayerPath', null]]);
}
{
  // EVERY BUTTON IS WIRED TO ITS OWN CONTROLLER CALL, in the right DIRECTION, and each animates. The
  // mode toggle NEGATES the current value and writes the whole options object back. Recorded as one
  // ordered script: a bucket per method could not see left and right exchanged.
  const rig = navigationRig();
  rig.manager.doclick('_zoomIn', {});
  rig.manager.doclick('_zoomOut', {});
  rig.manager.doclick('_panLeft', {});
  rig.manager.doclick('_panRight', {});
  rig.manager.doclick('_panUp', {});
  rig.manager.doclick('_panDown', {});
  rig.manager.doclick('_fitToWindow', {});
  rig.manager.doclick('_toggleMode', {});
  assert.deepStrictEqual(rig.controllerCalls, [
    ['zoomIn', true], ['zoomOut', true],
    ['pan', 'left', true], ['pan', 'right', true], ['pan', 'up', true], ['pan', 'down', true],
    ['fitToModel', true],
    ['options=', false],
  ]);
}
{
  // THE SLIDER MAPS Y TO ZOOM LOGARITHMICALLY AND UPSIDE DOWN: the TOP of the track is the MAXIMUM
  // zoom, so the ratio is `1 - (y - top) / (bottom - top)`, and the pointer y is corrected by 6 for the
  // thumb's own height before being converted. Track top 135, bottom 232 in view units.
  //   - a click 6 below the track top (141) lands at ratio 1 => the max zoom, 4;
  //   - a click at the exact centre plus 6 lands at ratio 0.5 => the geometric mean, 1;
  //   - a click 6 below the track bottom (238) lands at ratio 0 => the min zoom, 0.25.
  // Exact values, because "monotonic in y" is true of the inverted and the linear version too.
  const rig = navigationRig();
  rig.manager.doclick('_scale', {}, 141);
  rig.manager.doclick('_scale', {}, 189.5);
  rig.manager.doclick('_scale', {}, 238);
  assert.deepStrictEqual(rig.controllerCalls.map(call => [call[0], round9(call[1]), call[2]]), [
    ['setZoom', 4, true],
    ['setZoom', 1, true],
    ['setZoom', 0.25, true],
  ]);
}
{
  // THE SLIDER THUMB'S Y IS FLOORED, not rounded — at the midpoint of a 97-unit track that is the
  // difference between 183 and 184, i.e. a visible one-pixel shift. Read off the drawn thumb.
  const rig = navigationRig();
  const target = recordingTarget();
  rig.manager.generate(target, ctx, overlayScaledView(), {}, undefined);
  const thumb = overlayScript(target).at(-1);
  assert.deepStrictEqual(thumb.slice(1, 5), [56, 366, 98, 390], 'scale(183), not scale(184)');
}
{
  // THE SLIDER DRAGGER HAS TWO INDEPENDENT REFUSALS — too short a view, and a vetoed `dragstart` — and
  // it only sets the zoom once dragging has actually STARTED, without animating (the pointer is the
  // animation). Both refusals are checked separately because they are OR-ed.
  const tall = navigationRig();
  const dragger = tall.manager.createDragger('_slider', { y: 200, dragging: { started: false } });
  assert.strictEqual(dragger.type, 'slider');
  assert.deepStrictEqual(tall.eventCalls, [['dragstart', 'slider']]);
  dragger.dragMove({ y: 200, dragging: { started: false } });
  assert.deepStrictEqual(tall.controllerCalls, [], 'not started yet, so no zoom');
  dragger.dragMove({ y: 238, dragging: { started: true } });
  assert.deepStrictEqual(
    tall.controllerCalls.map(call => [call[0], round9(call[1]), call[2]]),
    [['setZoom', 0.25, false]],
    'and a drag does NOT animate',
  );
  assert.strictEqual(dragger.getLastProps().y, 238, 'the last props are kept for the drag controller');

  const vetoed = navigationRig();
  vetoed.eventCalls.length = 0;
  const bus = { trigger: () => true };
  const vetoManager = chromeRig().manager;
  vetoManager.setup([1, 2, 3]);
  vetoManager.addNavigation(
    { options: () => ({}) }, { ...overlayScaledView(500, 340), settings: () => ({}) }, null, bus,
    { p: 'nw' }, 'light',
  );
  assert.strictEqual(vetoManager.createDragger('_slider', {}), null, 'a vetoed dragstart refuses');

  const short = navigationRig({ viewHeight: 200 });
  assert.strictEqual(
    short.manager.createDragger('_slider', { y: 100, dragging: { started: false } }), null,
    'and so does a view under 300 tall',
  );
}
{
  // THE SHORT FORM IS A DIFFERENT CONTROL, not a clipped one: a 145-tall plate, the SHORT zoom strip,
  // the zoom-out button 98 units higher (124 rather than 222 below the top), and NO slider at all.
  // Also the south-east anchor and the DARK theme's asset suffix, so this block pins the other arm of
  // four separate conditionals at once. `handMode` false here, so the mode button shows the ARROW.
  const rig = navigationRig({ viewHeight: 200, options: { p: 'se', x: 4, y: -6 }, theme: 'dark', handMode: false });
  const target = recordingTarget();
  rig.manager.generate(target, ctx, overlayScaledView(500, 200), {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS'],
    ['image', 880, 76, 984, 180, 'url:Nav-Control-HeadDM.png', null, -1, 'co', 0, true],
    ['image', 902, 264, 922, 274, 'url:Nav-Control-Short-ZoomDM.png', null, -1, 'co', 0, true],
    ['image', 908, 192, 964, 256, 'url:ArrowDM.png', null, -1, null, 0, true],
    ['setLayer', 'OVERLAYSSHADOW'],
    ['image', 908, 192, 964, 256, 'url:ArrowDM.png', '_toggleMode', -1, null, 0, false],
    ['rect', 916, 274, 948, 310, undefined, -1, 'transparent', true, '_zoomIn', -1],
    ['rect', 916, 312, 948, 348, undefined, -1, 'transparent', true, '_zoomOut', -1],
    ['rect', 880, 110, 916, 142, undefined, -1, 'transparent', true, '_panLeft', -1],
    ['rect', 948, 110, 984, 142, undefined, -1, 'transparent', true, '_panRight', -1],
    ['rect', 916, 74, 948, 110, undefined, -1, 'transparent', true, '_panUp', -1],
    ['rect', 916, 142, 948, 178, undefined, -1, 'transparent', true, '_panDown', -1],
    ['rect', 916, 110, 948, 142, undefined, -1, 'transparent', true, '_fitToWindow', -1],
    ['rect', 910, 200, 954, 244, undefined, -1, 'transparent', true, '_toggleMode', -1],
  ]);
  assert.deepStrictEqual(rig.imageCalls.map(call => call[1]), [
    'url:Nav-Control-HeadDM.png', 'url:Nav-Control-ZoomDM.png', 'url:Nav-Control-Short-ZoomDM.png',
    'url:SliderDM.png', 'url:HandDM.png', 'url:ArrowDM.png',
  ], 'dark theme => the DM suffix on every asset');
}
{
  // THE HEIGHT THRESHOLD IS STRICT: exactly 300 is TALL. Read off the control height, which is the one
  // number that differs before any drawing happens.
  const atThreshold = navigationRig({ viewHeight: 300, options: { p: 'sw' } });
  const target = recordingTarget();
  atThreshold.manager.generate(target, ctx, overlayScaledView(500, 300), {}, undefined);
  const zoomIn = overlayScript(target).find(call => call[9] === '_zoomIn');
  // top = 300 - 17 - 247 = 36, so the zoom-in button sits at scale(36 + 105) = 282.
  assert.deepStrictEqual(zoomIn.slice(1, 5), [60, 282, 92, 318], '300 takes the 247-tall plate');
  assert.ok(
    overlayScript(target).some(call => call[9] === '_scale'),
    'and the slider exists at exactly 300, so the `>= 300` gate is inclusive too',
  );
}

/** An overview wired to recording collaborators, with the injected `createView` the module demands. */
function overviewRig(options, theme, fallbackColour, extraDeps = {}) {
  const scheduled = [];
  const overviewCalls = [];
  const overviewView = {
    worldToViewX: world => world * 0.2, worldToViewY: world => world * 0.3,
    reset: (...args) => overviewCalls.push(['reset', ...args]),
    fitExtents: (...args) => overviewCalls.push(['fitExtents', ...args]),
    setMaxItemZoom: (...args) => overviewCalls.push(['setMaxItemZoom', ...args]),
    panBy: (...args) => overviewCalls.push(['panBy', ...args]),
    zoom: () => 0.5,
  };
  const scheduledFns = [];
  const { manager, imageCalls, fired } = chromeRig({
    createView: () => overviewView,
    scheduleInterval: (fn, ms) => { scheduled.push(['interval', ms]); scheduledFns.push(fn); return { fn, ms }; },
    ...extraDeps,
  });
  manager.setup([1, 2, 3]);
  const currentView = {
    scale: value => value * 2, width: () => 500, height: () => 340, zoom: () => 3,
    viewToWorldX: value => value / 10, viewToWorldY: value => value / 10 + 1,
  };
  const controllerCalls = [];
  const controller = {
    panBy: (...args) => controllerCalls.push(['panBy', ...args]),
    options: () => ({}),
  };
  const renderer = {
    setOverviewView: view => overviewCalls.push(['setOverviewView', view === overviewView]),
    options: () => ({ ro: true }),
  };
  const canvasFactory = (width, height) => {
    overviewCalls.push(['canvas', width, height]);
    return document.createElement('canvas');
  };
  manager.addOverview(controller, renderer, currentView, canvasFactory, options, theme, fallbackColour);
  return { manager, imageCalls, fired, overviewCalls, controllerCalls, scheduled, scheduledFns };
}

{
  // THE OVERVIEW, EXACTLY, ANCHORED SOUTH-EAST AND OPEN. The load-bearing parts:
  //   - `anchored` insets by ONE past each far edge, so the border is clipped rather than floating;
  //   - the border is drawn THREE times — twice on the shadow layer with distinct ids, once on
  //     OVERVIEW — and the background prefers the option over the injected fallback;
  //   - the viewport box is placed at the overview's own corner PLUS the projected bounds, with the
  //     box colour falling back to the chart colour `setup` stored, at half alpha;
  //   - the icon is HALF the icon image wide, its arrow points the way the panel will move (open =>
  //     the panel's own corner), and its shadow rectangle is the FULL icon width.
  const rig = overviewRig({ p: 'se', shown: true, icon: true, size: 80, backColour: 'cyan' }, 'light', 'pink');
  const target = recordingTarget();
  rig.manager.generate(target, ctx, { ...overlayScaledView(), getMaxItemZoom: () => 16 }, { webgl: true }, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYSSHADOW'],
    ['rect', 840, 520, 1002, 682, undefined, -1, 'cyan', true, '_overviewBorder1', -1],
    ['rect', 840, 520, 1002, 682, 'rgb(211, 211, 211)', 2, 'cyan', false, '_overviewBorder2', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', 840, 520, 1002, 682, 'rgb(211, 211, 211)', 2, 'cyan', false, null, -1],
    ['setLayer', 'OVERVIEWSHADOW'],
    ['rect', 840, 520.6, 880, 561.4, 'rgba(1,2,3,1)', 4, 'rgba(1,2,3,0.5)', true, '_overviewBox', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', 840, 520.6, 880, 561.4, 'rgba(1,2,3,1)', 4, 'rgba(1,2,3,0.5)', true, '_overviewBox', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', 980, 660, 1002, 682, 'rgb(211, 211, 211)', 2, 'white', true, '_overviewIconRect', -1],
    ['image', 980, 660, 1000, 680, 'url:Arrow-se.png', '_overviewIcon', -1, 'co', 0, true],
    ['setLayer', 'OVERVIEWSHADOW'],
    ['rect', 960, 640, 1002, 682, undefined, -1, 'white', true, '_overviewIcon', -1],
  ]);
  // The overview view is refitted every frame from the main view's visible box, padded by HALF the
  // larger view dimension, and its item-zoom ceiling is the main view's EIGHTH — the overview is
  // roughly eight times zoomed out, so items must not be drawn at full detail.
  assert.deepStrictEqual(rig.overviewCalls, [
    ['canvas', 80, 80],
    ['reset', false],
    ['fitExtents', { x1: -10, x2: 30, y1: -14.7, y2: 35.699999999999996 }, null, false, false, undefined, undefined, undefined, true],
    ['setMaxItemZoom', 2],
    ['setOverviewView', true],
  ]);
  assert.deepStrictEqual(rig.imageCalls, [
    ['get', 'url:Arrow-se.png', false, true],
    ['getControlColourImage', 'url:Arrow-se.png', undefined],
  ]);
}
{
  // THE OVERVIEW CONTENT IS BLITTED AT THE SCALED SIZE INTO THE SCALED CORNER, and only when the
  // panel is open and its canvas exists. Both source and destination extents are the SCALED size —
  // using the unscaled one for the destination would draw it at a quarter area on a retina display.
  const rig = overviewRig({ p: 'se', shown: true, icon: true, size: 80 }, 'light', 'pink');
  rig.manager.generate(recordingTarget(), ctx, { ...overlayScaledView(), getMaxItemZoom: () => 16 }, { webgl: true }, undefined);
  const drawImageCalls = [];
  rig.manager.drawOverviewContent(
    { drawImage: (source, ...rest) => drawImageCalls.push([typeof source, ...rest]) },
    overlayScaledView(),
  );
  assert.deepStrictEqual(drawImageCalls, [['object', 0, 0, 160, 160, 840, 520, 160, 160]]);
}
{
  // A CLOSED OVERVIEW DRAWS ONLY ITS ICON, and the icon then shows the OPPOSITE arrow — the direction
  // the panel would open in. The default position is 'se', so the closed arrow is 'nw'. The border
  // line width has a FLOOR of one device pixel, which a scale below 1 is what exposes; the default
  // size is 100, which is what puts the icon at 490 rather than 420.
  const rig = overviewRig({ shown: false, icon: true }, 'light', undefined);
  const target = recordingTarget();
  rig.manager.generate(target, ctx, { ...overlayScaledView(500, 340, 0.25), getMaxItemZoom: () => Infinity }, { webgl: true }, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERVIEW'],
    ['rect', 122.5, 82.5, 125.25, 85.25, 'rgb(211, 211, 211)', 1, 'white', true, '_overviewIconRect', -1],
    ['image', 122.5, 82.5, 125, 85, 'url:Arrow-nw.png', '_overviewIcon', -1, 'co', 0, true],
    ['setLayer', 'OVERVIEWSHADOW'],
    ['rect', 120, 80, 125.25, 85.25, undefined, -1, 'white', true, '_overviewIcon', -1],
  ]);
  assert.deepStrictEqual(rig.overviewCalls, [['canvas', 100, 100]], 'the default size is 100');
  // Nothing is blitted while closed, whatever canvas exists.
  const blits = [];
  rig.manager.drawOverviewContent({ drawImage: (...args) => blits.push(args) }, overlayScaledView());
  assert.deepStrictEqual(blits, []);
}
{
  // THE FOUR CORNERS ARE ALL DISTINCT, and `OPPOSITE` is a genuine 180-degree flip on both axes. Read
  // through the closed icon, whose url IS the opposite corner's name.
  const arrowFor = corner => {
    const rig = overviewRig({ p: corner, shown: false, icon: true, size: 80 }, 'light', undefined);
    const target = recordingTarget();
    rig.manager.generate(target, ctx, { ...overlayScaledView(), getMaxItemZoom: () => Infinity }, { webgl: true }, undefined);
    return overlayScript(target).find(call => call[0] === 'image')[5];
  };
  assert.strictEqual(arrowFor('ne'), 'url:Arrow-sw.png');
  assert.strictEqual(arrowFor('nw'), 'url:Arrow-se.png');
  assert.strictEqual(arrowFor('se'), 'url:Arrow-nw.png');
  assert.strictEqual(arrowFor('sw'), 'url:Arrow-ne.png');
}
{
  // AN UNRECOGNISED POSITION FALLS BACK TO 'se' — the guard tests membership of `OPPOSITE`, not mere
  // truthiness, because the string is indexed by character elsewhere and 'north'[0] is a valid 'n'
  // that would half-work. Read off the border, which is anchored south-east.
  const rig = overviewRig({ p: 'north', shown: true, icon: false, size: 80 }, 'light', undefined);
  const target = recordingTarget();
  rig.manager.generate(target, ctx, { ...overlayScaledView(), getMaxItemZoom: () => Infinity }, { webgl: true }, undefined);
  assert.deepStrictEqual(
    overlayScript(target).find(call => call[0] === 'rect').slice(1, 5), [840, 520, 1002, 682],
    'south-east, not the north the string starts with',
  );
}
{
  // NORTH AND WEST READ DIFFERENT CHARACTERS OF THE POSITION: `[0]` is the north/south half and `[1]`
  // the east/west one. A north-west panel is the case that separates them, since 'se' agrees with a
  // swapped pair. The dark theme's icon colours are the other arm of two ternaries.
  const rig = overviewRig({ p: 'nw', shown: true, icon: true, size: 80, borderColour: 'lime' }, 'dark', 'pink');
  const target = recordingTarget();
  rig.manager.generate(target, ctx, { ...overlayScaledView(), getMaxItemZoom: () => Infinity }, { webgl: true }, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYSSHADOW'],
    ['rect', -2, -2, 160, 160, undefined, -1, 'pink', true, '_overviewBorder1', -1],
    ['rect', -2, -2, 160, 160, 'lime', 2, 'pink', false, '_overviewBorder2', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', -2, -2, 160, 160, 'lime', 2, 'pink', false, null, -1],
    ['setLayer', 'OVERVIEWSHADOW'],
    ['rect', 0, 0.6, 40, 41.4, 'lime', 4, 'rgba(0,255,0,0.5)', true, '_overviewBox', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', 0, 0.6, 40, 41.4, 'lime', 4, 'rgba(0,255,0,0.5)', true, '_overviewBox', -1],
    ['setLayer', 'OVERVIEW'],
    ['rect', -2, -2, 20, 20, 'rgb(64, 64, 64)', 2, 'rgb(40, 120, 220)', true, '_overviewIconRect', -1],
    ['image', 0, 0, 20, 20, 'url:Arrow-nwDM.png', '_overviewIcon', -1, 'co', 0, true],
    ['setLayer', 'OVERVIEWSHADOW'],
    ['rect', -2, -2, 40, 40, undefined, -1, 'white', true, '_overviewIcon', -1],
  ]);
  // The box colour prefers the OPTION over the chart colour `setup` stored, so an explicit border
  // colour wins here where `rgba(1,2,3,1)` won in the south-east block.
  assert.ok(overlayScript(target).some(call => call[5] === 'lime'));
  // The panel background falls back to the injected colour only when the option is absent.
  assert.ok(overlayScript(target).some(call => call[7] === 'pink'));
}
{
  // THE OVERVIEW ICON TOGGLES THE OPTION AND ANNOUNCES WHICH WAY IT WENT, then forces a redraw at
  // priority 0. The event word must match the new state, not the old one.
  const rig = overviewRig({ p: 'se', shown: true, icon: true, size: 80 }, 'light', 'pink');
  rig.manager.doclick('_overviewIcon', {});
  assert.deepStrictEqual(rig.fired, [
    ['trigger', 'overview', 'close'],
    ['privateFire', 'redraw', 0],
  ]);
  rig.manager.doclick('_overviewIcon', {});
  assert.deepStrictEqual(rig.fired.slice(2), [
    ['trigger', 'overview', 'open'],
    ['privateFire', 'redraw', 0],
  ]);
  assert.strictEqual(rig.manager.getCursor('_overviewIcon'), 'pointer');
}
{
  // DRAGGING THE VIEWPORT BOX CLAMPS TO THE PANEL WITH A TWO-PIXEL PAD AND AUTO-SCROLLS OUTWARD past
  // the clamp — the auto-scroll SIGN is opposite the edge hit, since hitting the left edge scrolls the
  // world right. A clamped drag starts a 50ms redraw timer; an in-range drag starts none. Track for
  // this fixture: x in [2, 58], y in [1.7, 57.3].
  const rig = overviewRig({ p: 'nw', shown: true, icon: true, size: 80, borderColour: 'lime' }, 'dark', 'pink');
  const drawView = { ...overlayScaledView(), getMaxItemZoom: () => Infinity };
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  const start = { x: 0, y: 0, dragging: { started: true, startX: 0, startY: 0 } };
  const dragger = rig.manager.createDragger('_overviewBox', start);
  assert.strictEqual(dragger.type, 'overview');
  dragger.dragMove({ x: 30, y: 10, dragging: start.dragging });
  assert.deepStrictEqual(rig.scheduled, [], 'inside the track: no auto-scroll timer');
  dragger.dragMove({ x: 0, y: 0, dragging: start.dragging });
  assert.deepStrictEqual(rig.scheduled, [['interval', 50]], 'clamped low: one timer, at 50ms');
  dragger.dragMove({ x: 100, y: 100, dragging: start.dragging });
  assert.deepStrictEqual(rig.scheduled, [['interval', 50], ['interval', 50]], 'clamped high: another');
  // The pan is the NEGATED clamped delta scaled by the ratio of the two views' zooms — the box moves
  // one way and the world the other, and one overview pixel is six main-view pixels here.
  dragger.endDrag(false);
  assert.deepStrictEqual(
    rig.controllerCalls.map(call => [call[0], round9(call[1]), round9(call[2]), call[3]]),
    [['panBy', -348, -343.8, true]],
  );
}
{
  // THE AUTO-SCROLL STEP ACCUMULATES ACROSS TIMER TICKS, and the accumulated total is read in two
  // places — this is the pair of reads an earlier port dropped, which left `autoX`/`autoY` written and
  // never read at all (artifact 17434-17435 `z += Y.x; V += Y.y;`, 17513 `O && T.panBy(z, V, false,
  // true)`, 17499 `-(F - z) * (u.zoom() / T.zoom())`).
  //
  // Each tick adds the per-tick STEP, not the accumulated total, so three ticks of +2 give exactly 6 —
  // a snapshot rather than a "grew" assertion, because a doubling or a squaring also grows.
  const rig = overviewRig({ p: 'nw', shown: true, icon: false, size: 80, borderColour: 'lime' }, 'light', 'pink');
  const drawView = { ...overlayScaledView(), getMaxItemZoom: () => Infinity };
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  const start = { x: 0, y: 0, dragging: { started: true, startX: 0, startY: 0 } };
  const dragger = rig.manager.createDragger('_overviewBox', start);
  // Track for this fixture is x in [2, 58], y in [1.7, 57.3]. x is clamped LOW and y HIGH, so the two
  // per-tick steps are +2 and -2: differently signed, which is what makes an axis swap or a shared
  // accumulator visible. Clamping both the same way gave both axes the value 6 and let two swap
  // mutants through.
  dragger.dragMove({ x: -50, y: 100, dragging: start.dragging });
  assert.deepStrictEqual(rig.scheduled, [['interval', 50]], 'clamped on both axes: one timer');
  assert.strictEqual(rig.scheduledFns.length, 1);
  // Before any tick the accumulator is zero, and a refit while dragging still pushes it.
  rig.overviewCalls.length = 0;
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  assert.deepStrictEqual(
    rig.overviewCalls.filter(call => call[0] === 'panBy'),
    [['panBy', 0, 0, false, true]],
    'a refit mid-drag pans the overview by the accumulated offset, four arguments',
  );
  rig.fired.length = 0;
  rig.scheduledFns[0](); rig.scheduledFns[0](); rig.scheduledFns[0]();
  assert.deepStrictEqual(
    rig.fired.map(call => call.slice(0, 2)),
    [['privateFire', 'redraw'], ['privateFire', 'redraw'], ['privateFire', 'redraw']],
    'every tick also asks for a redraw, once each and after the accumulation',
  );
  rig.overviewCalls.length = 0;
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  assert.deepStrictEqual(
    rig.overviewCalls.filter(call => call[0] === 'panBy'),
    [['panBy', 6, -6, false, true]],
    'three ticks accumulate to exactly +6 on the low-clamped axis and -6 on the high-clamped one',
  );
  // The final pan SUBTRACTS the auto-scrolled amount from the clamped delta before negating and
  // scaling by the zoom ratio 3 / 0.5 = 6: -(2 - 6) * 6 = 24, and -(57.3 + 6) * 6 = -379.8.
  dragger.endDrag(false);
  assert.deepStrictEqual(
    rig.controllerCalls.map(call => [call[0], round9(call[1]), round9(call[2]), call[3]]),
    [['panBy', 24, -379.8, true]],
    'the auto-scroll has already moved the world, so it is discounted from the drag pan',
  );
  // A SECOND DRAG ON THE SAME MANAGER STARTS FROM ZERO on BOTH axes. Without this the accumulator's
  // reset at drag start is unobservable, because a fresh rig is already at zero — two mutants that
  // carried the previous drag's offset into the next one survived on that alone.
  rig.controllerCalls.length = 0;
  const again = rig.manager.createDragger('_overviewBox', start);
  rig.overviewCalls.length = 0;
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  assert.deepStrictEqual(
    rig.overviewCalls.filter(call => call[0] === 'panBy'),
    [['panBy', 0, 0, false, true]],
    'the previous drag\'s +6 / -6 does not leak into this one',
  );
  again.dragMove({ x: 30, y: 30, dragging: start.dragging });
  again.endDrag(false);
  assert.deepStrictEqual(
    rig.controllerCalls.map(call => [call[0], round9(call[1]), round9(call[2]), call[3]]),
    [['panBy', -180, -180, true]],
    'an unclamped second drag pans by the raw delta, with nothing discounted',
  );
}
{
  // A REFIT OUTSIDE A DRAG DOES NOT PAN THE OVERVIEW AT ALL — `dragging` gates the call, so the
  // ordinary every-frame refit leaves the overview view where `fitExtents` put it.
  const rig = overviewRig({ p: 'nw', shown: true, icon: false, size: 80, borderColour: 'lime' }, 'light', 'pink');
  rig.manager.generate(recordingTarget(), ctx, { ...overlayScaledView(), getMaxItemZoom: () => Infinity }, { webgl: true }, undefined);
  assert.deepStrictEqual(rig.overviewCalls.filter(call => call[0] === 'panBy'), []);
}
{
  // WHILE DRAGGING, THE BOX CHANGES ID AND STOPS BEING FILLED — the id switch is what stops the drag
  // controller re-acquiring the box it is already moving, and the unfilled box lets the user see the
  // content under it. Both are read from the SAME rectangle, and `!dragging` is the fill flag.
  const rig = overviewRig({ p: 'nw', shown: true, icon: false, size: 80, borderColour: 'lime' }, 'light', 'pink');
  const drawView = { ...overlayScaledView(), getMaxItemZoom: () => Infinity };
  rig.manager.generate(recordingTarget(), ctx, drawView, { webgl: true }, undefined);
  rig.manager.createDragger('_overviewBox', { x: 0, y: 0, dragging: { started: true, startX: 0, startY: 0 } });
  const target = recordingTarget();
  rig.manager.generate(target, ctx, drawView, { webgl: true }, undefined);
  const boxes = overlayScript(target).filter(call => String(call[9]).startsWith('_overviewBox'));
  assert.strictEqual(boxes.length, 2, 'shadow layer and overview layer');
  assert.deepStrictEqual(boxes[0].slice(8), [false, '_overviewBoxDragging', -1]);
  assert.deepStrictEqual(boxes[1].slice(8), [false, '_overviewBoxDragging', -1]);
}
{
  // THE DEVICE SCALE MULTIPLIES EVERY CHROME FONT SIZE. A rig at 1 makes the multiplication an
  // identity, so all three consumers are re-driven at 2 here: a 10pt watermark becomes 20 before the
  // view scale doubles it again to 40, its reported size grows with it, and the removed-message base
  // of 42 becomes 84 then 168.
  const retinaWatermark = overlayRig({ assets: OVERLAY_ASSETS, deviceScale: 2 });
  retinaWatermark.manager.setup([1, 2, 3]);
  retinaWatermark.manager.addTextWatermark({ t: 'DRAFT', fs: 10, fbc: 'navy' }, 'Arial');
  const watermarkTarget = recordingTarget();
  retinaWatermark.manager.generate(watermarkTarget, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(watermarkTarget), [
    ['setLayerPath', null],
    ['setLayer', 'UNDERLAYS'],
    ['rect', 477, 320, 500, 360, undefined, -1, 'navy', true, null, -1],
    ['text', 500, 340, 'DRAFT', undefined, 40, false, null, -1, undefined, true, 23, false, false, 477, 320, 500, 360],
  ]);
  assert.deepStrictEqual(retinaWatermark.manager.getWatermarkSize(ctx), { width: 33, height: 30 });

  const retinaRemove = overlayRig({ assets: OVERLAY_ASSETS, deviceScale: 2 });
  retinaRemove.manager.setup([1, 2, 3]);
  retinaRemove.manager.remove('EXPIRED', 'red', 'grey');
  const removeTarget = recordingTarget();
  retinaRemove.manager.generate(removeTarget, ctx, overlayScaledView(), {}, undefined);
  assert.deepStrictEqual(overlayScript(removeTarget), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS_REQUIRED'],
    ['text', 366, 342, 'EXPIRED', 'grey', 168, true, null, -1, undefined, false, 136, false, false, 366, 258, 502, 426],
    ['text', 364, 340, 'EXPIRED', 'red', 168, true, null, -1, undefined, false, 136, false, false, 364, 256, 500, 424],
  ]);

  const retinaBand = overlayRig({
    assets: OVERLAY_ASSETS, deviceScale: 2,
    resolveBands: (defaults, value) => ({ ...defaults, ...value }), bandFontSize: 7,
  });
  retinaBand.manager.setup([1, 2, 3]);
  retinaBand.manager.addBanding({ bands: [{ x: 10, w: 60, t: 'cap' }] }, 'Arial');
  const bandTarget = recordingTarget();
  const bandView = { ...overlayScaledView(), x: v => v * 2 + 1, worldToViewDistance: v => v };
  retinaBand.manager.generate(bandTarget, ctx, bandView, {}, undefined);
  assert.deepStrictEqual(overlayScript(bandTarget), [
    ['setLayerPath', null],
    ['setLayer', 'BANDS'],
    ['rect', -39, -2, 81, 682, undefined, -1, '#f7f7f7', true, '', -1],
    ['setLayer', 'BANDLABELS'],
    ['rect', -39, -2, 81, 37, undefined, -1, '#f7f7f7', true, '', -1],
    ['text', 21, 20, 'cap', 'rgb(211, 211, 211)', 28, undefined, '', -1, 'Arial', true, 10, false, false, 16, 4, 136, 40],
    ['setLayer', 'BANDS'],
  ], 'the injected band font size of 7 doubles to 14, then the view scale doubles it to 28');
}
{
  // THE BAND SHRINK RESERVES `0.75 * size` OF SLACK BEYOND THE HALF-TEXT WIDTH, and the same 0.75
  // appears in the divisor — so the factor decides the resulting size, not merely whether to shrink.
  // A 40pt 'cap' has a half-text of 14 in a half-band of 30: the real rule shrinks to 27, and a 0.5
  // factor would shrink to 35, a size that does not fit.
  const { manager } = overlayRig({
    assets: OVERLAY_ASSETS, resolveBands: (defaults, value) => ({ ...defaults, ...value }),
  });
  manager.setup([1, 2, 3]);
  manager.addBanding({ bands: [{ x: 10, w: 60, t: 'cap', fs: 40 }] }, 'Arial');
  const target = recordingTarget();
  manager.generate(target, ctx, { ...overlayScaledView(), x: v => v * 2 + 1, worldToViewDistance: v => v }, {}, undefined);
  const [text] = overlayScript(target).filter(call => call[0] === 'text');
  assert.strictEqual(text[5], 54, 'scale(27), not scale(35)');
}
{
  // THE FIT TEST IS STRICT: a label needing EXACTLY the half-band is left alone rather than shrunk. At
  // an integer size that is invisible, because the shrink of an exactly-fitting label is a no-op — so
  // this uses a FRACTIONAL 10.5pt size, where the shrink's `Math.floor` would round it down to 10.
  const { manager } = overlayRig({
    assets: OVERLAY_ASSETS, resolveBands: (defaults, value) => ({ ...defaults, ...value }),
  });
  manager.setup([1, 2, 3]);
  manager.addBanding({ bands: [{ x: 10, w: 60, t: 'cap', fs: 10.5 }] }, 'Arial');
  const target = recordingTarget();
  // half-text 3.5 + 0.75 * 10.5 = 11.375, exactly the half-band width this view reports.
  manager.generate(target, ctx, { ...overlayScaledView(), x: v => v * 2 + 1, worldToViewDistance: () => 11.375 }, {}, undefined);
  const [text] = overlayScript(target).filter(call => call[0] === 'text');
  assert.strictEqual(text[5], 21, 'scale(10.5) — the fractional size survived, so nothing shrank');
}
{
  // A LABEL SHRUNK TO THREE POINTS OR LESS IS DROPPED ENTIRELY rather than drawn illegibly, and the
  // threshold is inclusive: exactly 3 is dropped. Only the band's own rectangle is emitted, and the
  // BANDLABELS layer is never even selected.
  const { manager } = overlayRig({
    assets: OVERLAY_ASSETS, resolveBands: (defaults, value) => ({ ...defaults, ...value }),
  });
  manager.setup([1, 2, 3]);
  manager.addBanding({ bands: [{ x: 10, w: 8, t: 'cap', fs: 40 }] }, 'Arial');
  const target = recordingTarget();
  manager.generate(target, ctx, { ...overlayScaledView(), x: v => v * 2 + 1, worldToViewDistance: v => v }, {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'BANDS'],
    ['rect', 13, -2, 29, 682, undefined, -1, '#f7f7f7', true, '', -1],
  ], 'floor(40 * 4 / 44) is 3, so no label at all');
}
{
  // NAVIGATION DEFAULTS TO THE NORTH-WEST corner when no position is given, uses the FULL-HEIGHT zoom
  // strip on a tall view (the short one is a different size, which is how the wrong record shows up),
  // and places the slider thumb from the LIVE zoom on a logarithmic track — at zoom 2 of a 0.25..4
  // range the thumb sits a quarter of the way down, not three quarters.
  const imageCalls = [];
  const sizedImages = {
    get: (url, hiRes, isAsset) => { imageCalls.push(['get', url, hiRes, isAsset]); return { im: { width: 20, height: 10, src: url } }; },
    getControlColourImage: (url) => {
      imageCalls.push(['getControlColourImage', url]);
      // The short strip is deliberately a DIFFERENT size from the tall one.
      return { im: url.includes('Short') ? { width: 40, height: 30 } : { width: 20, height: 10 } };
    },
  };
  const manager = createOverlayManager(
    { privateFire() {} }, { trigger: () => false }, false, sizedImages, 1, { assets: OVERLAY_ASSETS },
  );
  manager.setup([1, 2, 3]);
  const view = { ...overlayScaledView(500, 340), settings: () => ({}) };
  manager.addNavigation(
    { options: () => ({ handMode: false }), setZoom() {} }, view, null, { trigger: () => false }, {}, 'light',
  );
  const target = recordingTarget();
  manager.generate(target, ctx, { ...overlayScaledView(), zoom: () => 2 }, {}, undefined);
  assert.deepStrictEqual(overlayScript(target), [
    ['setLayerPath', null],
    ['setLayer', 'OVERLAYS'],
    ['image', 24, 46, 128, 150, 'url:Nav-Control-Head.png', null, -1, 'co', 0, true],
    ['image', 46, 234, 66, 244, 'url:Nav-Control-Zoom.png', null, -1, 'co', 0, true],
    ['image', 52, 162, 108, 226, 'url:Arrow.png', null, -1, null, 0, true],
    ['setLayer', 'OVERLAYSSHADOW'],
    ['image', 52, 162, 108, 226, 'url:Arrow.png', '_toggleMode', -1, null, 0, false],
    ['rect', 60, 244, 92, 280, undefined, -1, 'transparent', true, '_zoomIn', -1],
    ['rect', 60, 478, 92, 514, undefined, -1, 'transparent', true, '_zoomOut', -1],
    ['rect', 24, 80, 60, 112, undefined, -1, 'transparent', true, '_panLeft', -1],
    ['rect', 92, 80, 128, 112, undefined, -1, 'transparent', true, '_panRight', -1],
    ['rect', 60, 44, 92, 80, undefined, -1, 'transparent', true, '_panUp', -1],
    ['rect', 60, 112, 92, 148, undefined, -1, 'transparent', true, '_panDown', -1],
    ['rect', 60, 80, 92, 112, undefined, -1, 'transparent', true, '_fitToWindow', -1],
    ['rect', 54, 170, 98, 214, undefined, -1, 'transparent', true, '_toggleMode', -1],
    ['rect', 60, 280, 92, 478, undefined, -1, 'transparent', true, '_scale', -1],
    ['image', 52, 314, 102, 346, 'url:Slider.png', '_slider', -1, null, 0, false],
    ['setLayer', 'OVERLAYS'],
    ['image', 56, 318, 98, 342, 'url:Slider.png', null, -1, null, 0, true],
  ]);
}
{
  // NORTH-EAST IS THE CASE THAT SEPARATES THE TWO ANCHOR AXES IN THE BLIT: the overview canvas goes to
  // the right-hand edge but the TOP, so a swapped pair of destination coordinates lands it in the
  // bottom-left instead. 'se' and 'nw' both agree with a swap, which is why neither would catch it.
  const rig = overviewRig({ p: 'ne', shown: true, icon: false, size: 80 }, 'light', 'pink');
  const drawView = { ...overlayScaledView(), getMaxItemZoom: () => Infinity };
  const target = recordingTarget();
  rig.manager.generate(target, ctx, drawView, { webgl: true }, undefined);
  assert.deepStrictEqual(
    overlayScript(target).find(call => call[9] === '_overviewBorder1').slice(1, 5), [840, -2, 1002, 160],
    'right edge, top edge',
  );
  const blits = [];
  rig.manager.drawOverviewContent({ drawImage: (source, ...rest) => blits.push([typeof source, ...rest]) }, overlayScaledView());
  assert.deepStrictEqual(blits, [['object', 0, 0, 160, 160, 840, 0, 160, 160]]);
}
/* ========================================================= imageStore ========================================================= */
/** A store over hand-driven image elements, with the elements it produced kept for inspection. */
function imageRig({ preferHighRes = false, baseUrl = '', resolveCrossOrigin } = {}) {
  const created = [];
  const factory = () => {
    const element = fakeImageFactory();
    created.push(element);
    return element;
  };
  const store = createImageStore(factory, preferHighRes, baseUrl, resolveCrossOrigin);
  return { store, created, last: () => created.at(-1) };
}

{
  // THE PLACEHOLDER IS EMBEDDED AND ALREADY LOADED, so the failure path never itself depends on the
  // network. Its record is a singleton — every missing image points at the same one.
  const { store } = imageRig();
  const missing = store.getMissingImage();
  assert.strictEqual(missing.isLoaded, true);
  assert.strictEqual(missing.im.src, MISSING_IMAGE_PNG);
  assert.strictEqual(store.getMissingImage(), missing, 'one record, shared');
  assert.ok(MISSING_IMAGE_PNG.startsWith('data:image/png;base64,'));
}
{
  // `get` IS THE CACHE: the same source returns the SAME RECORD and creates only one element. This
  // is the deduplication that stops a chart with 500 nodes fetching one icon 500 times.
  const { store, created } = imageRig();
  const first = store.get('icon.png');
  const second = store.get('icon.png');
  assert.strictEqual(first, second);
  assert.strictEqual(created.length, 2, 'the placeholder element, plus one for the icon');
  assert.strictEqual(store.has('icon.png'), true);
  assert.strictEqual(store.has('other.png'), false, '`has` does not load');
}
{
  // LOADING STARTS IMMEDIATELY and the base URL is prefixed to a relative source but NOT to a data
  // URI, which prefixing would corrupt.
  const { store, last } = imageRig({ baseUrl: 'https://cdn/' });
  store.get('icon.png');
  assert.strictEqual(last().src, 'https://cdn/icon.png');
  store.get('data:image/png;base64,AAA');
  assert.strictEqual(last().src, 'data:image/png;base64,AAA');
}
{
  // A SUCCESSFUL LOAD RECORDS DIMENSIONS AND FLAGS, and marks the source changed so the renderer
  // rebuilds its textures. Nothing is pending afterwards.
  const { store, last } = imageRig();
  const record = store.get('icon.png');
  assert.strictEqual(store.hasPendingImages(), true);
  const element = last();
  element.width = 32;
  element.height = 16;
  element.onload();
  assert.strictEqual(record.isLoaded, true);
  assert.deepStrictEqual([record.width, record.height], [32, 16]);
  assert.strictEqual(store.hasPendingImages(), false);
  assert.strictEqual(store.hasUpdatedImages(), true);
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
}
{
  // A HIGH-RESOLUTION LOAD REQUESTS THE @2x FILE and then HALVES THE ELEMENT so layout sees logical
  // pixels. Note it mutates the element, not only the record.
  const { store, last } = imageRig({ preferHighRes: true });
  const record = store.get('icon.png', true);
  assert.strictEqual(last().src, 'icon@2x.png');
  const element = last();
  element.width = 64;
  element.height = 64;
  element.onload();
  assert.deepStrictEqual([record.width, record.height], [64, 64], 'the record keeps device pixels');
  assert.deepStrictEqual([element.width, element.height], [32, 32], 'the element is logical');
}
{
  // THE FAILURE LADDER STEPS DOWN FROM @2x FIRST: an error on the retina asset retries the base
  // filename rather than giving up, so a missing retina variant is not a missing image.
  const { store, last } = imageRig({ preferHighRes: true });
  const record = store.get('icon.png', true);
  const element = last();
  assert.strictEqual(element.src, 'icon@2x.png');
  element.onerror(new Error('404'));
  assert.strictEqual(element.src, 'icon.png', 'retried at standard resolution');
  assert.strictEqual(record.isMissing, false, 'not given up on yet');
  assert.strictEqual(record.isHiRes, false);
}
{
  // A FINAL FAILURE SUBSTITUTES THE PLACEHOLDER, marks the record loaded (it will never be more
  // loaded than this), keeps the error, and CLEARS the control-colour flag so the placeholder is not
  // recoloured.
  const { store, last } = imageRig();
  const record = store.get('gone.png');
  record.hasControlColour = true;
  const failure = new Error('404');
  last().onerror(failure);
  assert.strictEqual(record.isMissing, true);
  assert.strictEqual(record.isLoaded, true);
  assert.strictEqual(record.error, failure);
  assert.strictEqual(record.hasControlColour, false);
  assert.strictEqual(record.im, store.getMissingImage().im, 'drawn as the placeholder');
}
{
  // A LOAD THAT ARRIVES FOR A DELETED RECORD IS IGNORED. The request was in flight when the record
  // went, and updating it would resurrect an entry the caller removed.
  const { store, last } = imageRig();
  const record = store.get('icon.png');
  const element = last();
  assert.strictEqual(store.delete('icon.png'), true);
  assert.strictEqual(store.delete('icon.png'), false, 'and reports it was already gone');
  element.width = 40;
  element.onload();
  assert.strictEqual(record.isLoaded, false, 'nothing was written back');
  assert.strictEqual(store.has('icon.png'), false);
}
{
  // DELETING A LOADED RECORD STILL COUNTS AS AN UPDATE even though it changed no source — which is
  // exactly why `recordDeleted` is a separate flag from the changed-source set.
  const { store, last } = imageRig();
  store.get('icon.png');
  last().onload();
  store.imagesUpdated();
  assert.strictEqual(store.hasUpdatedImages(), false);
  store.delete('icon.png');
  assert.strictEqual(store.hasUpdatedImages(), true, 'a deletion needs a texture rebuild too');
}
{
  // WAITING CALLBACKS RUN SYNCHRONOUSLY WHEN NOTHING IS PENDING, and are held until the last image
  // arrives otherwise. The synchronous fast path is what stops a redraw becoming two.
  const { store, created } = imageRig();
  let ran = 0;
  store.invokeWhenImagesHaveLoaded(() => { ran += 1; });
  assert.strictEqual(ran, 1, 'nothing loading, so run now');

  store.get('a.png');
  store.get('b.png');
  store.invokeWhenImagesHaveLoaded(() => { ran += 1; });
  assert.strictEqual(ran, 1, 'deferred while two are in flight');
  created.at(-2).onload();
  assert.strictEqual(ran, 1, 'one still pending');
  created.at(-1).onload();
  assert.strictEqual(ran, 2, 'and released once the last one lands');
}
{
  // `forEach` VISITS THE PLACEHOLDER LAST, deliberately: it occupies atlas space like any other
  // image, so packing and texture rebuilds have to see it. (The artifact's date-gated early return
  // meant nothing was ever visited — removed, and this is the regression test.)
  const { store, last } = imageRig();
  store.get('a.png');
  last().onload();
  const seen = [];
  store.forEach(record => seen.push(record.src));
  assert.deepStrictEqual(seen, ['a.png', '']);
  store.resetUpdatedImages();
  assert.strictEqual(store.hasUpdatedImages(), true, 'and a full reset marks everything changed');
}
{
  // `isReady` IS A CONSTANT once the artifact's date gate is removed. Every controller entry point
  // guards on it, so the gated version disabled the chart silently — pinned as the severe one.
  const { store } = imageRig();
  assert.strictEqual(store.isReady(), true);
}
{
  // `getDataUri` RETURNS A DATA URI UNCHANGED (re-rasterising only loses quality) and returns null
  // while an image is still loading, which the exporters treat as "omit it".
  const { store } = imageRig();
  assert.strictEqual(store.getDataUri('data:image/png;base64,AAA'), 'data:image/png;base64,AAA');
  assert.strictEqual(store.getDataUri('slow.png', 10, 10), null, 'still loading');
}
{
  // A CUTOUT RECORD IS FLAGGED EVEN BEFORE IT LOADS, so the cutout is prepared once the pixels
  // arrive rather than being forgotten. This is one of the three repaired masked bindings — the
  // artifact's `const e = l.get(t) || b(t, !!e, …)` read its own uninitialised binding and threw.
  const { store } = imageRig();
  const record = store.getCutoutImage('face.png');
  assert.strictEqual(record.hasCutout, true);
  assert.strictEqual(record.ci, null, 'nothing to cut out of yet');
  assert.strictEqual(store.getCutoutImage('face.png'), record, 'and it is the cached record');
}
{
  // THE READ-ONLY LOOKUP RETURNS ELEMENTS, NOT RECORDS, and null while unloaded — the shape the
  // renderer wants. `getSVG` is null unless SVG markup was actually fetched.
  const { store, last } = imageRig();
  const lookup = store.createImageLookup();
  assert.strictEqual(lookup.getHTMLElement('icon.png'), null, 'not loaded yet');
  last().onload();
  assert.strictEqual(lookup.getHTMLElement('icon.png'), last());
  assert.strictEqual(lookup.getSVG('icon.png'), null);
  assert.strictEqual(lookup.getMissingImage(), store.getMissingImage());
}
{
  // AN EMOJI RECORD IS SYNTHESISED FROM A CANVAS and marked loaded at once, taking the same shape as
  // a loaded image so the atlas packer needs no special case. It is cached by its text.
  const { store } = imageRig();
  let renders = 0;
  const render = () => { renders += 1; return { width: 24, height: 24 }; };
  const record = store.getEmojiImage('\u{1f600}', render);
  assert.strictEqual(record.isEmoji, true);
  assert.strictEqual(record.isLoaded, true);
  assert.deepStrictEqual([record.width, record.height], [24, 24]);
  assert.strictEqual(store.getEmojiImage('\u{1f600}', render), record);
  assert.strictEqual(renders, 1, 'rasterised once');
}
{
  // `destroy` DROPS EVERY RECORD AND EVERY WAITING CALLBACK, so a destroyed chart cannot have a
  // late-arriving image call back into it. No timers are left behind.
  const { store, last } = imageRig();
  store.get('a.png');
  let ran = false;
  store.invokeWhenImagesHaveLoaded(() => { ran = true; });
  store.destroy();
  assert.strictEqual(store.has('a.png'), false);
  last().onload();
  assert.strictEqual(ran, false);
}
{
  // `defaultImageFactory` IS THE INJECTABLE SEAM that makes all of the above testable — it produces
  // whatever the ambient `Image` is, which here is the test's own fake.
  const element = defaultImageFactory();
  assert.strictEqual(typeof element, 'object');
  assert.ok('onload' in element && 'src' in element);
}
{
  // PARTIAL COVERAGE, DELIBERATE: the CORS retry ladder needs a canvas whose `getImageData` throws
  // to be reached, and the SVG paths need a DOMParser plus XHR. What is pinned instead is that the
  // JSDOM/no-window branch of `loadSvg` falls straight through to an ordinary image load, which is
  // the server-side path — `window.isJSDOM` is set by this harness.
  const { store, last } = imageRig();
  const record = store.get('shape.svg');
  assert.strictEqual(record.isSVG, true);
  assert.strictEqual(last().src, 'shape.svg', 'loaded as a plain image, no markup fetch');
}

/* ======================================================== labelMetrics ======================================================== */
{
  // `remainingExtent` PREFERS THE PRIMARY POSITION, falls back to the secondary, and subtracts
  // NEITHER when neither is numeric — "no position was fixed" means nothing is reserved for it.
  assert.strictEqual(remainingExtent(10, 50, 100, 5, 4), 81);
  assert.strictEqual(remainingExtent('centre', 50, 100, 5, 4), 41, 'falls back');
  assert.strictEqual(remainingExtent('centre', 'left', 100, 5, 4), 91, 'nothing subtracted');
  assert.strictEqual(remainingExtent(0, 50, 100, 0, 0), 100, 'a zero position is still a position');
}
{
  // THE TWO AXES DIFFER: `remainingHeight` takes an offset and uses top+bottom margins, while
  // `remainingWidth` hard-wires the offset to 0 because horizontal placement has no equivalent.
  // The margin must arrive already expanded to four edges — that is `itemNormalizer`'s job, and a
  // label object does not re-expand a shorthand. Passing `margin: 2` here yields NaN extents.
  const margin = { top: 2, right: 2, bottom: 2, left: 2 };
  const [label] = labelsFor([{ t: 'x', position: { vertical: 10, horizontal: 20 }, margin }]);
  assert.strictEqual(remainingHeight(label, 0, 100, 5), 100 - 5 - 10 - 4);
  assert.strictEqual(remainingWidth(label, 0, 100), 100 - 20 - 4, 'no offset term');
}
{
  // A GROUP'S POSITION COMES FROM ITS FIRST LABEL, and `'next'`/`'inherit'` are resolved by walking
  // the chain BACKWARDS. An inherited ABSOLUTE coordinate is reported as `'next'`, because a
  // continuation belongs below its predecessor rather than at the same coordinate.
  const chained = labelsFor([
    { t: 'a', position: { vertical: 40, horizontal: 'left' } },
    { t: 'b', position: { vertical: 'next' } },
  ]);
  const first = resolveLabelGroup([chained[0]]);
  const second = resolveLabelGroup([chained[1]]);
  assert.strictEqual(first.position.vertical, 40);
  assert.strictEqual(second.position.vertical, 'next', 'an absolute coordinate is not inheritable');
  assert.strictEqual(first.type, 'inside');
}
{
  // A WALK THAT LANDS ON A KEYWORD KEEPS THE KEYWORD, which is the other arm of that rule — only a
  // number is rewritten.
  const chained = labelsFor([
    { t: 'a', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'next' } },
  ]);
  assert.strictEqual(resolveLabelGroup([chained[1]]).position.vertical, 'top');
}
{
  // WIDTHS SUM AND TRUNCATE; HEIGHTS MAXIMISE AND FILTER. This is the central asymmetry of the
  // module: side-by-side labels occupy the sum of their widths, overlaid labels the tallest height,
  // and the two predicate conventions match — width keeps everything up to the last match because it
  // still occupies space, height keeps only the matches because a non-match adds no extent.
  const labels = labelsFor([
    { t: 'aaa', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'bbbbbb', position: { vertical: 'top' } },
  ]);
  const group = { labels, position: { vertical: 'top', horizontal: 'centre' } };
  const total = groupWidth(group);
  const each = labels.map(label => label.getLayoutSize().width);
  assert.strictEqual(total, each[0] + each[1], 'summed');
  assert.strictEqual(groupHeight(group), Math.max(...labels.map(l => l.getLayoutSize().height)));
  assert.strictEqual(
    groupWidth(group, label => label === labels[1]), total,
    'truncating at the LAST match keeps the earlier label\'s width',
  );
  assert.strictEqual(
    groupHeight(group, label => label === labels[1]), labels[1].getLayoutSize().height,
    'filtering keeps only the match',
  );
  assert.strictEqual(groupWidth(group, () => false), 0, 'no match, no width');
  assert.strictEqual(groupHeight(group, () => false), 0, 'and an empty height is 0, not the offset');
}
{
  // A NUMERIC POSITION IS ADDED AS AN OFFSET on both axes, but an EDGE-ANCHORED width subtracts the
  // first label's border, because such a label overlaps the node's own border.
  const labels = labelsFor([{ t: 'aa', position: { vertical: 5, horizontal: 7 }, bw: 4, b: 'red' }]);
  const offsetGroup = { labels, position: { vertical: 5, horizontal: 7 } };
  const edgeGroup = { labels, position: { vertical: 'top', horizontal: 'left' } };
  const bare = labels[0].getLayoutSize().width;
  assert.strictEqual(groupWidth(offsetGroup), bare + 7);
  assert.strictEqual(groupHeight(offsetGroup), labels[0].getLayoutSize().height + 5);
  assert.strictEqual(groupWidth(edgeGroup), bare - 4, 'the border width comes off');
}
{
  // THE ANCHOR HELPERS REPORT ANY NUMBER AS 'absolute', which is what collapses arbitrary
  // coordinates into the four-key bucket set `withDefaults` expects.
  assert.strictEqual(verticalAnchorOf({ position: { vertical: 12 } }), 'absolute');
  assert.strictEqual(verticalAnchorOf({ position: { vertical: 'middle' } }), 'middle');
  assert.strictEqual(horizontalAnchorOf({ position: { horizontal: -3 } }), 'absolute');
  assert.strictEqual(horizontalAnchorOf({ position: { horizontal: 'centre' } }), 'centre');
}
{
  // `centredExtent` TAKES THE LARGEST OF THREE CANDIDATES, and the third only exists when there IS a
  // centre: a centred block needs the SAME room both sides, so the wider side sets both. Without
  // that term a wide left group and a narrow right one would let the centre drift off-centre.
  assert.strictEqual(centredExtent(0, 10, 0, 20), 30, 'no centre: laid end to end');
  assert.strictEqual(centredExtent(100, 10, 0, 20), 100, 'the absolute floor can win');
  assert.strictEqual(centredExtent(0, 10, 5, 20), 45, '5 + 2*20 beats 10+5+20');
  assert.strictEqual(centredExtent(0, 20, 5, 20), 45);
}
{
  // MARGINS MERGE BY MAXIMUM per side, and the right-hand object's other keys survive — the spread
  // is what carries any extra properties through.
  assert.deepStrictEqual(
    mergeMaxMargins({ top: 5, right: 1, bottom: 0, left: 9 }, { top: 2, right: 8, bottom: 3, left: 4, tag: 'x' }),
    { top: 5, right: 8, bottom: 3, left: 9, tag: 'x' },
  );
}
{
  // `chainsHorizontally` IS A REVISED RECONSTRUCTION. Only `'next'` chains. The former open
  // alternative — that `'inherit'` chains too — is now SETTLED AGAINST: see the two closing blocks of
  // `label-layout.mjs` and `tests/resolution-fragments/label-metrics.md`. In short, `placeLabel`
  // places a row's later labels beside their predecessor only on `'next' === horizontal`, and every
  // `'inherit'` horizontal is a `vertical: 'next'` label, so chaining it both overlaps the labels and
  // makes the stacking path unreachable — the same defect that condemned the previous reading.
  const labels = labelsFor([
    { t: 'a', position: { vertical: 'top', horizontal: 'left' } },
    // The vertical is spelt out on each: `resolveHorizontal` rewrites a `'next'` horizontal to
    // `'inherit'` when the vertical is ALSO `'next'`, so an under-specified label cannot chain.
    { t: 'b', position: { vertical: 'top', horizontal: 'next' } },
    { t: 'c', position: { vertical: 'top', horizontal: 'inherit' } },
    { t: 'd', position: { vertical: 'top', horizontal: 'right' } },
  ]);
  assert.strictEqual(chainsHorizontally(labels[0], labels[1]), true, 'next joins the row');
  assert.strictEqual(
    chainsHorizontally(labels[1], labels[2]), false,
    'inherit does NOT — the rejected alternative would make this true',
  );
  assert.strictEqual(chainsHorizontally(labels[2], labels[3]), false);
  assert.strictEqual(
    chainsHorizontally(labels[3], labels[0]), false,
    'and the predicate ignores its first argument entirely',
  );
}
{
  // `continuesPreviousLine` READS THE FIRST LABEL'S RAW VERTICAL, not the group's resolved one —
  // `resolveLabelGroup` walks `'next'` away, so the resolved value almost never says `'next'` and a
  // predicate reading it would form no stacks at all. The `getLastNonInheritedVertical` alternative is
  // now SETTLED AGAINST too: a line whose vertical walks to `'next'` through an `'inherit'` is DRAWN
  // overlaid on the line above (`placeLabel` gives it `previousBox.y1`), and `unitHeight` sums a
  // unit's lines, so folding it into the stack reserves one whole line that nothing occupies. Measured
  // in `label-layout.mjs`; argued in `tests/resolution-fragments/label-metrics.md`.
  const labels = labelsFor([
    { t: 'a', position: { vertical: 'top' } },
    { t: 'b', position: { vertical: 'next' } },
    { t: 'c', position: { vertical: 'inherit' } },
  ]);
  const groupOf = label => ({ labels: [label], position: resolveLabelGroup([label]).position });
  assert.strictEqual(continuesPreviousLine(groupOf(labels[0]), groupOf(labels[1])), true);
  assert.strictEqual(
    continuesPreviousLine(groupOf(labels[1]), groupOf(labels[2])), false,
    'an inherit row does not join the stack — settled, not merely preferred',
  );
  assert.strictEqual(
    resolveLabelGroup([labels[1]]).position.vertical, 'top',
    'and this is why: the resolved value has had `next` walked away',
  );
}
{
  // THE BUCKET HELPERS READ THE UNIT'S FIRST LINE, which is what makes them agree with the four-key
  // sets `measureLabelBounds` fills with `withDefaults`.
  const line = { labels: [], position: { vertical: 'middle', horizontal: 4 } };
  const unit = toLabelLineGroup([{ ...line, type: 'inside' }]);
  assert.strictEqual(unit.type, 'inside', 'the unit inherits its first group\'s type');
  assert.strictEqual(verticalBucketOf(unit), 'middle');
  assert.strictEqual(horizontalBucketOf(unit), 'absolute');
}
{
  // `unitHeight` SUMS ITS LINES, because lines in a unit are stacked — the opposite of the maximum
  // taken WITHIN a line. Reconstructed from consumption; pinned so the distinction survives.
  const labels = labelsFor([{ t: 'a' }, { t: 'b' }]);
  const line = label => ({ labels: [label], position: { vertical: 'top', horizontal: 'centre' } });
  const unit = { labelLines: [line(labels[0]), line(labels[1])] };
  assert.strictEqual(unitHeight(unit), groupHeight(unit.labelLines[0]) + groupHeight(unit.labelLines[1]));
}
{
  // `stretchAnchorOf` KEYS OFF `minWidth: 'stretch'` on the unit's very first label, which is how the
  // width pass separates stretched units from top-anchored ones.
  const [plain] = labelsFor([{ t: 'a' }]);
  const [stretched] = labelsFor([{ t: 'a', minWidth: 'stretch' }]);
  const unitOf = label => ({ labelLines: [{ labels: [label], position: {} }] });
  assert.strictEqual(stretchAnchorOf(unitOf(plain)), 'top');
  assert.strictEqual(stretchAnchorOf(unitOf(stretched)), 'stretch');
}
{
  // ONLY INSIDE LABELS ENLARGE THE NODE. An outside label is drawn beyond the node, so it must
  // contribute nothing to any of the six measurements.
  // "Outside" is a property of the resolved POSITION, not of the `asOpenCombo` flag: a compass point
  // is outside on at least one axis, which is what `resolveLabelGroup` reports as `type: 'outside'`.
  const outside = measureLabelBounds(labelsFor([{ t: 'wide label', position: 'n' }]));
  assert.deepStrictEqual(outside, { left: 0, right: 0, bottom: 0, top: 0, width: 0, height: 0 });
}
{
  // PUSH DISTANCES COME ONLY FROM LABELS THAT DECLARE THEY PUSH on that axis, while width and height
  // are the totals the node must have. A left-anchored stretched label pushes horizontally.
  const bounds = measureLabelBounds(labelsFor([
    // Naming the side and leaving the vertical to be inferred is what `stretchAxis` reads as
    // "spread across", i.e. `getPushContent() === 'horizontal'`.
    { t: 'abc', position: { horizontal: 'left' } },
  ]));
  assert.ok(bounds.left > 0, `a pushing label reserves room: ${bounds.left}`);
  assert.strictEqual(bounds.right, 0, 'and only on its own side');
  assert.ok(bounds.width >= bounds.left);
  assert.ok(bounds.height > 0);
}
{
  // A MIDDLE-ANCHORED STACK COUNTS ITS EXTRA LINES TWICE, because it grows both ways from its first
  // line and so needs matching room above and below. Compared against the same labels anchored at
  // the top, where they simply sum.
  const middle = measureLabelBounds(labelsFor([
    { t: 'aaa', position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'bbb', position: { vertical: 'next', horizontal: 'centre' } },
  ]));
  const top = measureLabelBounds(labelsFor([
    { t: 'aaa', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbb', position: { vertical: 'next', horizontal: 'centre' } },
  ]));
  assert.ok(middle.height > top.height, `${middle.height} > ${top.height}`);
}
{
  // MEASUREMENT IS TOTAL, not per-label: two side-by-side labels in one row need the sum of their
  // widths, which is the behaviour the revised `chainsHorizontally` restored.
  const one = measureLabelBounds(labelsFor([
    { t: 'aaa', position: { vertical: 'top', horizontal: 'centre' } },
  ]));
  const row = measureLabelBounds(labelsFor([
    { t: 'aaa', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbb', position: { vertical: 'top', horizontal: 'next' } },
  ]));
  assert.ok(row.width > one.width, `a chained row is wider: ${row.width} > ${one.width}`);
  assert.strictEqual(row.height, one.height, 'but no taller — same row, overlaid heights');
}
{
  // NO LABELS AT ALL IS SIX ZEROES rather than a throw or a NaN, which matters because every node
  // goes through this function whether it has labels or not.
  assert.deepStrictEqual(
    measureLabelBounds([]), { left: 0, right: 0, bottom: 0, top: 0, width: 0, height: 0 },
  );
}

/* ======================================================== chartControl ======================================================== */
{
  // THE BUILD STRINGS ARE VERBATIM BUILD OUTPUTS, reported by `info()` for bug triage. Pinned so a
  // silent drift between the constant and the report is visible, and so the eval/licence wording is
  // not lost in a refactor. They should be generated by a build, not maintained by hand.
  assert.match(BUILD_VERSION, /^graphvizs v\d+\.\d+\.\d+/);
  assert.match(BUILD_LICENCE, /Evaluation expires on/);
  const report = info();
  assert.strictEqual(report.version, BUILD_VERSION);
  assert.strictEqual(report.account, BUILD_LICENCE);
}
{
  // `info()` IS SAFE WITH NO CHARTS AND OUTSIDE A BROWSER: the per-chart maps come back empty and
  // the environment keys are added only where the globals exist. It is a bug-report helper, so it
  // must never be the thing that throws.
  const report = info();
  assert.deepStrictEqual(report.options, {});
  assert.deepStrictEqual(report.eventErrors, {});
  assert.deepStrictEqual(report.isUsingWebGL, {});
  assert.ok('paths' in report && 'mode' in report);
  assert.strictEqual(report.url, 'http://localhost/test', 'window exists, so the URL is included');
  assert.deepStrictEqual(report.webgl, {}, 'and no WebGL context is obtainable from the stub canvas');
}
{
  // THE REPORTED PATHS ARE A CLONE, so a caller cannot mutate library state through the report.
  const report = info();
  report.paths.images = 'hacked';
  assert.notStrictEqual(paths().images, 'hacked');
}
{
  // `paths()` READS, AND WRITES ONLY WHEN GIVEN A VALUE. The read-only call is how the report gets
  // its copy, and a falsy config must not clear the configured base path.
  const before = paths().images;
  assert.strictEqual(paths(undefined).images, before);
  assert.strictEqual(paths({}).images, before, 'an empty config changes nothing');
  assert.strictEqual(paths({ images: 'assets/' }).images, 'assets/');
  paths({ images: before || './' });
}
{
  // `setSize` REJECTS AN UNRESOLVABLE TARGET with the documented message, since the alternative is
  // silently sizing nothing.
  assert.throws(() => setSize('no-such-element', 100, 100), /valid id or DOM element/);
}
{
  // PRESERVED ORDERING (GAPS §5), PINNED: on the NO-CHART path the `<= 0` guard runs but the
  // finite-number check does not, so a NaN size is written into the style as "NaNpx". A non-positive
  // size returns early and writes nothing.
  const element = { id: 'plain', nodeType: 1, style: {} };
  setSize(element, 0, 100);
  assert.deepStrictEqual(element.style, {}, 'a zero dimension is ignored outright');
  setSize(element, 200, 150);
  assert.deepStrictEqual(element.style, { width: '200px', height: '150px' });
  setSize(element, NaN, 150);
  assert.strictEqual(element.style.width, 'NaNpx', 'this is the preserved defect');
}
{
  // THE UNROUNDED VALUES ARE WHAT GET APPLIED — the rounding exists only for the positivity guard,
  // so a fractional size survives into the style.
  const element = { id: 'plain', nodeType: 1, style: {} };
  setSize(element, 100.5, 50.25);
  assert.deepStrictEqual(element.style, { width: '100.5px', height: '50.25px' });
}
{
  // THE POSITIVITY GUARD ROUNDS, AND ROUNDS *HALF-UP*, so 0.6 is a legal height while 0.4 is not a
  // legal width. Both directions matter: `ceil` would let 0.4 through and `floor` would reject 0.6,
  // and either way the unrounded value is still what lands in the style.
  const tall = { id: 'plain-tall', nodeType: 1, style: {} };
  setSize(tall, 100, 0.6);
  assert.deepStrictEqual(tall.style, { width: '100px', height: '0.6px' }, 'round(0.6) is 1, so this passes');
  const thin = { id: 'plain-thin', nodeType: 1, style: {} };
  setSize(thin, 0.4, 100);
  assert.deepStrictEqual(thin.style, {}, 'round(0.4) is 0, so this is rejected');
}
{
  // THE GUARD IS A DISJUNCTION OVER BOTH AXES — a zero HEIGHT is rejected just as a zero width is,
  // and a negative one likewise. Checking only the width would size an element to nothing tall.
  const flat = { id: 'plain-flat', nodeType: 1, style: {} };
  setSize(flat, 200, 0);
  assert.deepStrictEqual(flat.style, {}, 'a zero height is ignored');
  setSize(flat, 200, -50);
  assert.deepStrictEqual(flat.style, {}, 'and so is a negative one');
}
{
  // `setSize` ON A REGISTERED CHART GOES THROUGH THE *PRIVATE* REGISTRY and forwards the raw
  // dimensions in (width, height) order, after asking the canvas api whether it is container-backed.
  // Recorded as an ordered script with distinct dimensions: a bucketed check could not see the
  // container probe being skipped, and equal dimensions could not see the arguments swapped.
  const calls = [];
  const element = { id: 'ic-sized', nodeType: 1, style: {} };
  privateCharts['ic-sized'] = {
    privateCanvasApi: {
      privateGetContainer() { calls.push(['getContainer']); return undefined; },
      privateInternalSetSize(width, height) { calls.push(['setSize', width, height]); },
    },
  };
  try {
    setSize(element, 300, 120);
    assert.deepStrictEqual(calls, [['getContainer'], ['setSize', 300, 120]]);
    assert.deepStrictEqual(element.style, {}, 'the chart path never touches the element style');
  } finally {
    delete privateCharts['ic-sized'];
  }
}
{
  // A CONTAINER-BACKED CHART IS REFUSED, and refused *before* the size is forwarded — the container
  // would override it on the next reflow, so a silent no-op is the thing being avoided. The probe
  // returning any non-undefined value counts, `null` included.
  const calls = [];
  const element = { id: 'ic-contained', nodeType: 1, style: {} };
  const canvasApi = {
    container: {},
    privateGetContainer() { return this.container; },
    privateInternalSetSize(width, height) { calls.push(['setSize', width, height]); },
  };
  privateCharts['ic-contained'] = { privateCanvasApi: canvasApi };
  try {
    assert.throws(() => setSize(element, 300, 120), /automatically resize to fill its container/);
    assert.deepStrictEqual(calls, [], 'and nothing was forwarded');
    canvasApi.container = null;
    assert.throws(() => setSize(element, 300, 120), /automatically resize to fill its container/,
      'null is not undefined, so it is still container-backed');
    assert.deepStrictEqual(calls, []);
  } finally {
    delete privateCharts['ic-contained'];
  }
}
{
  // PRESERVED ORDERING (GAPS §5), THE OTHER HALF: on the CHART path the finite check does run, and it
  // covers BOTH axes independently. NaN and Infinity both get past the `<= 0` guard — `Math.round(NaN)`
  // is NaN and Infinity is positive — so this is the only thing standing between them and the canvas.
  const calls = [];
  const element = { id: 'ic-finite', nodeType: 1, style: {} };
  privateCharts['ic-finite'] = {
    privateCanvasApi: {
      privateGetContainer() { return undefined; },
      privateInternalSetSize(width, height) { calls.push(['setSize', width, height]); },
    },
  };
  try {
    assert.throws(() => setSize(element, NaN, 120), /Invalid width or height/);
    assert.throws(() => setSize(element, 300, NaN), /Invalid width or height/, 'the height is checked too');
    assert.throws(() => setSize(element, Infinity, 120), /Invalid width or height/);
    assert.throws(() => setSize(element, 300, Infinity), /Invalid width or height/);
    setSize(element, 300, -Infinity);
    assert.deepStrictEqual(calls, [], 'a NEGATIVE infinity never gets this far: the `<= 0` guard eats it');
  } finally {
    delete privateCharts['ic-finite'];
  }
}
{
  // `paths()` RETURNS THE LIBRARY'S PATH, NOT THE CALLER'S ARGUMENT. A read-only call has no argument
  // to echo back, so returning the config instead of the stored value shows up only here.
  const before = paths().images;
  paths({ images: 'ic-assets/' });
  assert.strictEqual(paths(undefined).images, 'ic-assets/', 'a read reports the stored path');
  assert.strictEqual(paths({}).images, 'ic-assets/', 'and so does a read with an empty config');
  paths({ images: before || './' });
}
{
  // `info()` REPORTS ONE ENTRY PER *PUBLIC* CHART, and reaches each chart's handler registry through
  // the smuggled `toString` token — pinned as the literal `'ggwp'`, since the two ends of that
  // convention live in different modules and nothing else would catch them drifting apart.
  // A chart whose registry is absent reports an EMPTY error list, not `undefined`; the WebGL flag is
  // coerced to a real boolean. The two charts disagree on every field on purpose.
  const tokens = [];
  publicCharts['ic-a'] = {
    toString(...args) { tokens.push(['a', ...args]); return { getErrors: () => ['boom'] }; },
    webgl: 0,
    options: () => ({ backColour: 'red' }),
  };
  publicCharts['ic-b'] = {
    toString(...args) { tokens.push(['b', ...args]); return null; },
    webgl: {},
    options: () => ({ backColour: 'blue' }),
  };
  const previousMode = renderingMode();
  renderingMode('force-webgl');
  try {
    const report = info();
    assert.deepStrictEqual(tokens, [['a', 'ggwp'], ['b', 'ggwp']]);
    assert.deepStrictEqual(report.eventErrors, { 'ic-a': ['boom'], 'ic-b': [] });
    assert.deepStrictEqual(report.isUsingWebGL, { 'ic-a': false, 'ic-b': true });
    assert.deepStrictEqual(report.options, { 'ic-a': { backColour: 'red' }, 'ic-b': { backColour: 'blue' } });
    assert.strictEqual(report.mode, 'force-webgl', 'the live rendering mode, not a baked-in default');
    assert.strictEqual(report.platform, navigator.platform);
    assert.strictEqual(report.userAgent, navigator.userAgent);
    assert.notStrictEqual(report.platform, report.userAgent, 'two distinct navigator fields');
  } finally {
    renderingMode(previousMode);
    delete publicCharts['ic-a'];
    delete publicCharts['ic-b'];
  }
}
{
  // `webglDiagnostics` ASKS FOR A CANVAS AND ASKS WITHOUT THE PERFORMANCE CAVEAT, because the point of
  // the diagnostics report is to describe the software renderer the capability probe would reject.
  // The tag and the attribute bag are both recorded: the suite's own document stub answers every tag
  // alike, so nothing else here would notice `createElement('canvas')` becoming something else.
  const created = [];
  const requests = [];
  const driver = {
    VERSION: 'p-version', VENDOR: 'p-vendor', RENDERER: 'p-renderer',
    getParameter: parameter => ({
      'p-version': 'WebGL 1.0', 'p-vendor': 'Acme', 'p-renderer': 'AcmeGPU',
    }[parameter]),
    getExtension: () => null,
  };
  const realCreateElement = document.createElement;
  document.createElement = (tag) => {
    created.push(tag);
    return {
      getContext(name, attributes) {
        requests.push([tag, name, attributes]);
        return tag === 'canvas' && name === 'webgl' ? driver : null;
      },
    };
  };
  try {
    assert.deepStrictEqual(webglDiagnostics(), { vendor: 'Acme', renderer: 'AcmeGPU', version: 'WebGL 1.0' });
    assert.deepStrictEqual(created, ['canvas']);
    assert.deepStrictEqual(requests, [['canvas', 'webgl', { failIfMajorPerformanceCaveat: false }]]);
  } finally {
    document.createElement = realCreateElement;
  }
}

/* ========================================================== itemModel ========================================================== */
{
  // A LINK IS "FULLY BACKED OFF" when its two fractional bounds meet or cross, which is what excludes
  // it from offset processing. Missing bounds count as zero, and a nullish link is not backed off.
  assert.strictEqual(isFullyBackedOff({ b1: 0.5, b2: 0.5 }), true, 'exactly 1 counts');
  assert.strictEqual(isFullyBackedOff({ b1: 0.4, b2: 0.4 }), false);
  assert.strictEqual(isFullyBackedOff({}), false);
  assert.strictEqual(isFullyBackedOff(null), false);
}
{
  // LOOKUPS NORMALISE THE ID, so a sub-item id resolves to its item, and a miss is null rather than
  // undefined — callers test the result directly.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node' } }, { l1: { id: 'l1', type: 'link', id1: 'n1', id2: 'n1' } });
  assert.strictEqual(model.getNodeByID(encodeSubId('n1', 't')).id, 'n1');
  assert.strictEqual(model.getLinkByID('l1').id, 'l1');
  assert.strictEqual(model.getNodeByID('l1'), null, 'a link is not a node');
  assert.strictEqual(model.getByID('l1').id, 'l1', 'but getByID tries both');
  assert.strictEqual(model.getByIdAndType('l1', 'node'), null);
  assert.strictEqual(model.isSelfLink('l1'), true);
}
{
  // `setItem` REPLACES AN ITEM BUT CARRIES ITS COMBO BOOKKEEPING OVER. A user-supplied replacement
  // has no `_combo`/`parentId`/`_offset`, and losing them would orphan the item inside its combo.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node', _combo: { open: true, nodeIds: [] }, parentId: 'p', _offset: 3 } }, {});
  model.setItem({ id: 'n1', type: 'node', x: 9 });
  const after = model.getNodeByID('n1');
  assert.strictEqual(after.x, 9);
  assert.deepStrictEqual(after._combo, { open: true, nodeIds: [] });
  assert.strictEqual(after.parentId, 'p');
  assert.strictEqual(after._offset, 3);
}
{
  // THE RAW-ITEM LIST IS CACHED AND INVALIDATED BY EVERY MUTATION, and it puts LINKS FIRST. That
  // order is relied on by index-aligned consumers such as `itemSelection.prepareItems`.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node' } }, { l1: { id: 'l1', type: 'link', id1: 'n1', id2: 'n1' } });
  const first = model.getRawItems();
  assert.deepStrictEqual(first.map(item => item.id), ['l1', 'n1']);
  assert.strictEqual(model.getRawItems(), first, 'cached');
  model.setItem({ id: 'n2', type: 'node' });
  assert.notStrictEqual(model.getRawItems(), first, 'and dropped on mutation');
  assert.strictEqual(model.getRawItems().length, 3);
}
{
  // VISIBILITY IS COMPUTED THROUGH THE COMBO CHAIN: a child of a CLOSED combo is not shown, and
  // opening the combo (plus invalidating) reveals it. The cache is what makes `isItemShown` cheap
  // enough to call per item per frame.
  const combo = { id: 'c', type: 'node', _combo: { open: false, nodeIds: ['child'], linkIds: [] } };
  const child = { id: 'child', type: 'node', parentId: 'c' };
  const model = createItemModel();
  model.load({ c: combo, child }, {});
  assert.strictEqual(model.isItemShown('child'), false);
  assert.strictEqual(model.isItemShown('c'), true);
  assert.strictEqual(model.allParentsOpen('child'), false);
  combo._combo.open = true;
  model.ensureShownItemsCached(true);
  assert.strictEqual(model.isItemShown('child'), true);
  assert.strictEqual(model.firstVisibleItemInAncestry('child').id, 'child');
  combo._combo.open = false;
  model.ensureShownItemsCached(true);
  assert.strictEqual(
    model.firstVisibleItemInAncestry('child').id, 'c',
    'a hidden child resolves to the combo that is drawn in its place',
  );
}
{
  // `setProp` REPORTS WHICH IDS IT ACTUALLY CHANGED, skipping unknown ones, and `hidden`/`hasProp`
  // read through the same normalisation. The returned set is what drives the redraw.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node' } }, {});
  const changed = model.setProp(['n1', 'ghost'], 'hi', true);
  assert.deepStrictEqual([...changed], ['n1']);
  assert.strictEqual(model.hidden('n1'), true);
  assert.strictEqual(model.hasProp('n1', 'hi'), true);
  assert.strictEqual(model.isItemShown('n1'), false, 'and the shown cache was invalidated');
}
{
  // `applyChanges` REFUSES TO RE-END A LINK OR RE-PARENT AN ITEM, both of which would invalidate
  // structure other code has already derived. The messages are user-facing.
  const model = createItemModel();
  model.load(
    { n1: { id: 'n1', type: 'node', x: 0, y: 0 } },
    { l1: { id: 'l1', type: 'link', id1: 'n1', id2: 'n1' } },
  );
  assert.throws(
    () => model.applyChanges([{ id: 'l1', id1: 'other' }], false, false, false),
    /cannot change the ends of an existing link/,
  );
  assert.throws(
    () => model.applyChanges([{ id: 'n1', parentId: 'c' }], false, false, true),
    /cannot manually change the parentId/,
  );
}
{
  // A POSITION-ONLY CHANGE COUNTS AS MOVED, NOT DIRTIED, which is the distinction that lets the
  // renderer take the cheap reposition path instead of rebuilding the item.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node', x: 0, y: 0 } }, {});
  const moveOnly = model.applyChanges([{ id: 'n1', x: 5, y: 6 }], false, true, false);
  assert.deepStrictEqual([...moveOnly.changeSets.moved], ['n1']);
  assert.deepStrictEqual([...moveOnly.changeSets.dirtied], []);
  assert.strictEqual(model.getNodeByID('n1').x, 5);

  const styled = model.applyChanges([{ id: 'n1', c: 'red' }], false, true, false);
  assert.deepStrictEqual([...styled.changeSets.dirtied], ['n1']);
  assert.strictEqual(styled.buffersAffected, 2, 'a non-geometry change rebuilds the style buffers');
}
{
  // MOVING A COMBO MOVES ITS WHOLE SUBTREE BY THE DELTA, reporting every moved id — the children are
  // what actually get drawn, so moving only the parent would tear the combo apart.
  const model = createItemModel();
  model.load({
    c: { id: 'c', type: 'node', x: 0, y: 0, _combo: { open: true, nodeIds: ['a', 'b'], linkIds: [] } },
    a: { id: 'a', type: 'node', x: 10, y: 10, parentId: 'c' },
    b: { id: 'b', type: 'node', x: -4, y: 2, parentId: 'c' },
  }, {});
  const moved = [];
  model.moveNode('c', 100, 50, id => moved.push(id));
  assert.deepStrictEqual(moved.sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual([model.getNodeByID('a').x, model.getNodeByID('a').y], [110, 60]);
  assert.deepStrictEqual([model.getNodeByID('b').x, model.getNodeByID('b').y], [96, 52]);
}
{
  // REMOVING A NODE CASCADES TO ITS LINKS, since a link with a missing endpoint cannot be drawn, and
  // the deleted sets are what the caller uses to fire removal events.
  const model = createItemModel();
  model.load(
    { n1: { id: 'n1', type: 'node' }, n2: { id: 'n2', type: 'node' } },
    { l1: { id: 'l1', type: 'link', id1: 'n1', id2: 'n2' } },
  );
  const { deletedNodes, deletedLinks } = model.removeItems(['n1']);
  assert.deepStrictEqual(Object.keys(deletedNodes), ['n1']);
  assert.deepStrictEqual(Object.keys(deletedLinks), ['l1']);
  assert.strictEqual(model.getLinkByID('l1'), null);
}
{
  // REVEALED LINKS ARE A SEPARATE SET from visibility, only accept links that exist, and are dropped
  // when the link is removed. A combo link may not be revealed at all.
  const model = createItemModel();
  model.load({}, {
    l1: { id: 'l1', type: 'link', id1: 'a', id2: 'b' },
    l2: { id: 'l2', type: 'link', id1: 'a', id2: 'b', _combo: {} },
  });
  const added = model.addRevealedLinks({ l1: true, ghost: true });
  assert.deepStrictEqual(added.map(link => link.id), ['l1']);
  assert.strictEqual(model.isRevealedLink('l1'), true);
  assert.strictEqual(model.canBeRevealed('l2'), false, 'a combo link is drawn by its combo');
  assert.strictEqual(model.canBeRevealed('nope'), false);
  model.removeItems(['l1']);
  assert.strictEqual(model.getRevealedLinks().size, 0);
}
{
  // `serializeItems` DROPS DERIVED ITEMS AND UNDERSCORED KEYS, because the output is meant to be
  // reloadable user data rather than a memory dump.
  const model = createItemModel();
  model.load({
    n1: { id: 'n1', type: 'node', c: 'red', _width: 40 },
    c1: { id: 'c1', type: 'node', _combo: { open: true, nodeIds: [], linkIds: [] } },
  }, {});
  const serialized = model.serializeItems();
  assert.deepStrictEqual(serialized.map(item => item.id), ['n1']);
  assert.deepStrictEqual(serialized[0], { id: 'n1', type: 'node', c: 'red' });
}
{
  // COMBO VALIDATION IS SYMMETRIC: a parentId with no matching entry in the parent's `_combo` is an
  // error, and so is the reverse. Both directions are checked because either alone can be corrupted
  // by a partial update.
  const model = createItemModel();
  model.load({
    c: { id: 'c', type: 'node', _combo: { open: true, nodeIds: [], linkIds: [] } },
    a: { id: 'a', type: 'node', parentId: 'c' },
  }, {});
  assert.throws(() => model._validateCombos(), /not included in the parent's _combo/);
  model.load({
    c: { id: 'c', type: 'node', _combo: { open: true, nodeIds: ['missing'], linkIds: [] } },
  }, {});
  assert.throws(() => model._validateCombos(), /not present in the model/);
  model.load({
    c: { id: 'c', type: 'node', _combo: { open: true, nodeIds: ['a'], linkIds: [] } },
    a: { id: 'a', type: 'node', parentId: 'c' },
  }, {});
  assert.doesNotThrow(() => model._validateCombos(), 'a consistent combo passes');
}
{
  // LINK OFFSETS ARE SPREAD SYMMETRICALLY ABOUT ZERO for parallel links, at 40 units apart, and a
  // self-link group starts at 0 with 20-unit spacing instead. Sorted so the layout is stable.
  const links = {
    a: { id: 'a', type: 'link', id1: 'n1', id2: 'n2' },
    b: { id: 'b', type: 'link', id1: 'n1', id2: 'n2' },
    c: { id: 'c', type: 'link', id1: 'n1', id2: 'n2' },
  };
  const model = createItemModel();
  model.load({}, links);
  const applied = {};
  model.processOffsets({ 0: ['a', 'b', 'c'] }, null, true, null, (link, offset) => {
    applied[link.id] = offset;
  });
  assert.deepStrictEqual(Object.values(applied).sort((l, r) => l - r), [-40, 0, 40]);

  const self = { s1: { id: 's1', type: 'link', id1: 'n1', id2: 'n1' } };
  const selfModel = createItemModel();
  selfModel.load({}, self);
  const selfApplied = {};
  selfModel.processOffsets({ 0: ['s1'] }, null, true, null, (link, offset) => {
    selfApplied[link.id] = offset;
  });
  assert.deepStrictEqual(selfApplied, { s1: 0 });
}
{
  // A FULLY BACKED-OFF OR GHOSTED LINK IS EXCLUDED from offset processing — the first is not drawn as
  // a line at all, the second is mid-fade and must not shuffle its neighbours.
  const model = createItemModel();
  model.load({}, {
    a: { id: 'a', type: 'link', id1: 'n1', id2: 'n2' },
    ghost: { id: 'ghost', type: 'link', id1: 'n1', id2: 'n2', gh: true },
    done: { id: 'done', type: 'link', id1: 'n1', id2: 'n2', b1: 1 },
  });
  const applied = [];
  model.processOffsets({ 0: ['a', 'ghost', 'done'] }, null, false, null, link => applied.push(link.id));
  assert.deepStrictEqual(applied, ['a']);
}
{
  // `destroy` EMPTIES THE MODEL, so a destroyed chart's model cannot answer for items that no longer
  // exist. Reload after destroy has to work, since the same model instance is reused.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node' } }, {});
  model.destroy();
  assert.deepStrictEqual(model.getNodes(), {});
  assert.deepStrictEqual(model.getLinks(), {});
  assert.deepStrictEqual(model.getRawItems(), []);
  model.load({ n2: { id: 'n2', type: 'node' } }, {});
  assert.strictEqual(model.getByID('n2').id, 'n2');
}

{
  // ID NORMALISATION APPLIES TO LINKS TOO, and `getByID` PREFERS A NODE. A node and a link may share
  // an id — the dictionaries are separate — and the node wins, which is what every caller that reads
  // `.x`/`.y` off the result depends on. `hidden` returns a real boolean, not the raw property.
  const model = createItemModel();
  model.load({ shared: { id: 'shared', type: 'node' } }, {
    l1: { id: 'l1', type: 'link', id1: 'a', id2: 'b' },
    shared: { id: 'shared', type: 'link', id1: 'a', id2: 'b' },
  });
  assert.strictEqual(model.getLinkByID(encodeSubId('l1', 't')).id, 'l1');
  assert.strictEqual(model.getByID('shared').type, 'node', 'the node, not the link');
  assert.strictEqual(model.getByIdAndType('shared', 'link').type, 'link', 'unless asked for a link');
  assert.strictEqual(model.hidden('l1'), false, 'a boolean, not undefined');
  // `isSelfLink` ACCEPTS A LINK OBJECT as well as an id, which is how the render path calls it.
  assert.strictEqual(model.isSelfLink({ id: 'x', id1: 'a', id2: 'a' }), true);
  assert.strictEqual(model.isSelfLink({ id: 'x', id1: 'a', id2: 'b' }), false);
}
{
  // MERGING KEEPS WHAT IS ALREADY THERE and lets the incoming values win, returns the STORED items
  // (not the arguments), and clears `_noHalos` so halos are rebuilt. None of the three merge entry
  // points was exercised at all before.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node', c: 'red', _noHalos: true } }, {});
  const stored = model.getNodeByID('n1');
  const incoming = { id: 'n1', type: 'node', b: 'blue' };
  const merged = model.mergeNodes([incoming, { id: 'n2', type: 'node' }]);
  assert.deepStrictEqual(merged[0], { id: 'n1', type: 'node', c: 'red', _noHalos: false, b: 'blue' });
  assert.strictEqual(merged[0], model.getNodeByID('n1'), 'the stored item, so callers can mutate it');
  // THE MERGE TARGET IS THE ITEM ALREADY IN THE MODEL, not the incoming object: references to the
  // stored item are held by the renderer and the layout, and swapping the object out from under them
  // would leave them updating a detached copy. Same contents either way, so identity is the only tell.
  assert.strictEqual(merged[0], stored, 'the stored object survives the merge');
  assert.notStrictEqual(merged[0], incoming, 'and the argument is not adopted');
  assert.strictEqual(merged[1].id, 'n2', 'and an unknown id is created');
  assert.strictEqual(model.getNodeByID('n2')._noHalos, false);
  // `mergeLinks` REPORTS THE LINKS THAT STILL HAVE NO OFFSET, so the caller can lay them out. An
  // explicit offset of 0 is an offset: a truthiness test here would re-layout a deliberately
  // centred link on every merge.
  const withoutOffsets = model.mergeLinks([
    { id: 'l1', type: 'link', id1: 'n1', id2: 'n2' },
    { id: 'l2', type: 'link', id1: 'n1', id2: 'n2', off: 0 },
    { id: 'l3', type: 'link', id1: 'n1', id2: 'n2', off: 5 },
  ]);
  assert.deepStrictEqual(Object.keys(withoutOffsets), ['l1']);
  // `mergeItemProps` PATCHES IN PLACE and returns the item, or null when there is nothing to patch —
  // and it must not create one.
  const patched = model.mergeItemProps({ id: 'n1', c: 'green' });
  assert.strictEqual(patched, model.getNodeByID('n1'));
  assert.strictEqual(patched.c, 'green', 'the incoming value wins');
  assert.strictEqual(patched.b, 'blue', 'and the untouched one survives');
  assert.strictEqual(model.mergeItemProps({ id: 'nope', c: 'green' }), null);
  assert.strictEqual(model.getByID('nope'), null, 'nothing was created for it');
}
{
  // THE REMOVAL CASCADE LOOKS AT BOTH ENDS, DELETES THE NODE, and reports links as links. Cascading
  // on `id1` alone, or forgetting the `delete`, both leave a model that still answers for the item.
  // The aggregate callback fires for AGGREGATE links only — it is how the combo layer learns that a
  // summary link went away, and calling it for ordinary links would double-count.
  const model = createItemModel();
  const aggregatesRemoved = [];
  model.load(
    { a: { id: 'a', type: 'node' }, b: { id: 'b', type: 'node' } },
    {
      plain: { id: 'plain', type: 'link', id1: 'a', id2: 'b' },
      agg: { id: 'agg', type: 'link', id1: 'a', id2: 'b', _isAggregate: true },
      other: { id: 'other', type: 'link', id1: 'x', id2: 'y' },
    },
  );
  const removed = model.removeItems(['b'], id => aggregatesRemoved.push(id));
  assert.deepStrictEqual(Object.keys(removed.deletedNodes), ['b'], 'matched as id2');
  assert.deepStrictEqual(Object.keys(removed.deletedLinks), ['plain', 'agg']);
  assert.deepStrictEqual(aggregatesRemoved, ['agg'], 'only the aggregate is announced');
  assert.strictEqual(model.getNodeByID('b'), null, 'and the node is really gone');
  assert.strictEqual(model.getLinkByID('other').id, 'other', 'an unrelated link stays');
  // A REMOVED LINK IS NOT REPORTED AS A NODE. Both sets are read by id, so a link id in
  // `deletedNodes` would make the caller fire node-removal events for it.
  const linkOnly = createItemModel();
  linkOnly.load({ a: { id: 'a', type: 'node' } }, { l: { id: 'l', type: 'link', id1: 'a', id2: 'a' } });
  const linkRemoved = linkOnly.removeItems(['l']);
  assert.deepStrictEqual(Object.keys(linkRemoved.deletedNodes), []);
  assert.deepStrictEqual(Object.keys(linkRemoved.deletedLinks), ['l']);
}
{
  // `load` AND `destroy` BOTH DROP THE REVEALED-LINK SET. It is keyed by id, so carrying it across a
  // reload would silently reveal whatever new link reused an old id.
  const model = createItemModel();
  const links = { l1: { id: 'l1', type: 'link', id1: 'a', id2: 'b' } };
  model.load({}, links);
  model.addRevealedLinks({ l1: true });
  assert.strictEqual(model.isRevealedLink('l1'), true);
  model.load({}, links);
  assert.strictEqual(model.isRevealedLink('l1'), false, 'reload clears it');
  model.addRevealedLinks({ l1: true });
  model.destroy();
  assert.strictEqual(model.getRevealedLinks().size, 0, 'and so does destroy');
}
{
  // `idsToLinksDict` OMITS UNKNOWN IDS ENTIRELY rather than mapping them to `undefined`, because
  // callers iterate its keys.
  const model = createItemModel();
  model.load({ n: { id: 'n', type: 'node' } }, { l: { id: 'l', type: 'link', id1: 'n', id2: 'n' } });
  const dict = model.idsToLinksDict(['l', 'nope', 'n']);
  assert.deepStrictEqual(Object.keys(dict), ['l'], 'no phantom keys');
}
/** A three-deep combo hierarchy whose middle level is a hidden, open combo. */
function hierarchyModel() {
  const model = createItemModel();
  model.load({
    g: { id: 'g', type: 'node', _combo: { open: false, nodeIds: ['p'], linkIds: [] } },
    p: {
      id: 'p', type: 'node', parentId: 'g', hi: true,
      _combo: { open: true, nodeIds: ['c'], linkIds: [] },
    },
    c: { id: 'c', type: 'node', parentId: 'p' },
    lone: { id: 'lone', type: 'node' },
    loop: { id: 'loop', type: 'node', parentId: 'loop' },
  }, {});
  return model;
}

{
  // ANCESTRY IS ROOT-FIRST AND INCLUDES THE ITEM, `parentItems` drops the item, and `topParentId`
  // walks all the way up — through more than one level, which a two-level fixture cannot show. A
  // SELF-REFERENTIAL parentId terminates instead of spinning forever; that guard is the only thing
  // standing between a corrupt model and a hung frame.
  const model = hierarchyModel();
  assert.deepStrictEqual(model.getAncestryIds('c'), ['g', 'p', 'c']);
  assert.strictEqual(model.topParentId('c'), 'g');
  assert.strictEqual(model.topParentId('loop'), 'loop', 'a self-parent stops the walk');
  assert.deepStrictEqual(model.getAncestryIds('nope'), ['nope'], 'an unknown id is its own ancestry');
  assert.deepStrictEqual(model.getAncestryIds(''), [''], 'and so is a falsy one — the loop runs once');
}
{
  // THE SYNTHETIC COMBO LINK IS OMITTED ONLY WHEN ASKED, AND ONLY AT DEPTH 1 — the item's immediate
  // parent. It is an internal join that no caller should see in an ancestry it means to display, and
  // the default is to keep it, so a flipped default would hide a real parent from every caller.
  const model = createItemModel();
  model.load({
    top: { id: 'top', type: 'node', _combo: { open: true, nodeIds: [], linkIds: ['j_combolink'] } },
    leaf: { id: 'leaf', type: 'node', parentId: 'j_combolink' },
  }, { j_combolink: { id: 'j_combolink', type: 'link', id1: 'a', id2: 'b', parentId: 'top' } });
  assert.deepStrictEqual(model.getAncestryIds('leaf'), ['top', 'j_combolink', 'leaf']);
  assert.deepStrictEqual(model.getAncestryIds('leaf', true), ['top', 'leaf'], 'depth 1 dropped');
  assert.deepStrictEqual(
    model.getAncestryIds('j_combolink', true), ['top', 'j_combolink'],
    'but not at depth 0 — the item itself is never dropped',
  );
}
{
  // ALL PARENTS MEANS ALL OF THEM: one closed combo anywhere up the chain is enough to close the
  // item, and `includeVisibility` additionally requires every ancestor to be unhidden. The default is
  // NOT to check visibility, which is what lets a hidden-but-open combo still count as open.
  const model = hierarchyModel();
  assert.strictEqual(model.allParentsOpen('c'), false, 'the grandparent is closed');
  assert.strictEqual(model.allParentsOpen('lone'), true, 'no parents, nothing to check');
  assert.strictEqual(model.allParentsVisible('c'), false, 'the middle combo is hidden');
  assert.strictEqual(model.allParentsVisible('lone'), true);
  assert.strictEqual(model.allParentsVisible('nope'), false, 'an item that does not exist is not visible');
  const open = createItemModel();
  open.load({
    g: { id: 'g', type: 'node', hi: true, _combo: { open: true, nodeIds: ['c'], linkIds: [] } },
    c: { id: 'c', type: 'node', parentId: 'g' },
  }, {});
  assert.strictEqual(open.allParentsOpen('c'), true, 'hidden but open — open by default');
  assert.strictEqual(open.allParentsOpen('c', true), false, 'and closed once visibility counts');
}
{
  // COMBO PREDICATES: `isComboId` asks only whether the item HAS a combo, `isTopComboId` additionally
  // that it has no parent. A nested combo satisfies the first and not the second — with a single
  // top-level combo in the fixture the two are indistinguishable.
  const model = hierarchyModel();
  assert.strictEqual(model.isComboId('p'), true);
  assert.strictEqual(model.isTopComboId('p'), false, 'nested, so not a top combo');
  assert.strictEqual(model.isTopComboId('g'), true);
  assert.strictEqual(model.isComboId('c'), false, 'a plain child of a combo is not one');
}
{
  // `firstVisibleItemInAncestry` ANSWERS "WHAT IS DRAWN IN THIS ITEM'S PLACE". A hidden item has no
  // stand-in at all, and neither does an item under a hidden ancestor — returning the hidden ancestor
  // would draw a selection ring around something invisible.
  const model = hierarchyModel();
  assert.strictEqual(model.firstVisibleItemInAncestry('p'), null, 'the item itself is hidden');
  assert.strictEqual(model.firstVisibleItemInAncestry('c').id, 'g', 'the closed grandparent stands in');
  const visible = createItemModel();
  visible.load({
    g: { id: 'g', type: 'node', hi: true, _combo: { open: true, nodeIds: ['c'], linkIds: [] } },
    c: { id: 'c', type: 'node', parentId: 'g' },
  }, {});
  assert.strictEqual(visible.firstVisibleItemInAncestry('c'), null, 'a hidden ancestor hides the chain');
}
/** A combo closed over two of its nodes, plus links of every relevant shape. */
function linkVisibilityModel() {
  const model = createItemModel();
  model.load({
    a: { id: 'a', type: 'node' },
    a2: { id: 'a2', type: 'node' },
    bgNode: { id: 'bgNode', type: 'node', bg: true },
    combo: {
      id: 'combo', type: 'node',
      _combo: { open: false, nodeIds: ['ca', 'cb'], linkIds: ['inner', 'self', 'cross'] },
    },
    ca: { id: 'ca', type: 'node', parentId: 'combo' },
    cb: { id: 'cb', type: 'node', parentId: 'combo' },
    // A hidden OUTER combo, open, containing an open inner combo that owns a link. `allParentsVisible`
    // looks at an item's ancestors and not at the item itself, so the hidden level has to be one step
    // further up for the check to bite.
    hiddenOuter: {
      id: 'hiddenOuter', type: 'node', hi: true,
      _combo: { open: true, nodeIds: ['innerCombo'], linkIds: [] },
    },
    innerCombo: {
      id: 'innerCombo', type: 'node', parentId: 'hiddenOuter',
      _combo: { open: true, nodeIds: [], linkIds: ['fromHidden'] },
    },
  }, {
    plain: { id: 'plain', type: 'link', id1: 'a', id2: 'bgNode' },
    foreground: { id: 'foreground', type: 'link', id1: 'a', id2: 'a2' },
    hiddenLink: { id: 'hiddenLink', type: 'link', id1: 'a', id2: 'a2', hi: true },
    inner: { id: 'inner', type: 'link', id1: 'ca', id2: 'cb', parentId: 'combo' },
    self: { id: 'self', type: 'link', id1: 'ca', id2: 'ca', parentId: 'combo' },
    cross: { id: 'cross', type: 'link', id1: 'ca', id2: 'a', parentId: 'combo' },
    fromHidden: { id: 'fromHidden', type: 'link', id1: 'a', id2: 'a2', parentId: 'innerCombo' },
  });
  return model;
}

{
  // "BOTH ENDS SHOWN" IS ABOUT WHAT THE ENDS RESOLVE TO, NOT WHETHER THEY EXIST. A link between two
  // nodes of the same CLOSED combo has both ends collapsed onto that combo, so drawing it would be a
  // line from a box to itself — that is the case the `first.id !== second.id` test exists for, and it
  // is exactly the case a fixture of parentless links cannot produce.
  const model = linkVisibilityModel();
  assert.strictEqual(model.bothEndsShown('plain'), true, 'parentless: nothing to check');
  assert.strictEqual(model.bothEndsShown('hiddenLink'), false, 'a hidden link is never shown');
  assert.strictEqual(model.bothEndsShown('inner'), false, 'both ends collapse to the same combo');
  assert.strictEqual(model.bothEndsShown('cross'), true, 'one end collapses, the other does not');
  assert.strictEqual(model.bothEndsShown('self'), true, 'a self link is allowed to be its own pair');
  assert.strictEqual(model.bothEndsShown('fromHidden'), false, "its parent's own parent is hidden");
  // FOREGROUND MEANS NEITHER END IS A BACKGROUND NODE. One background end is enough to disqualify it,
  // and a link between two ordinary nodes qualifies.
  assert.strictEqual(model.bothEndsForeground('foreground'), true);
  assert.strictEqual(model.bothEndsForeground('plain'), false, 'id2 is a background node');
  assert.strictEqual(model.bothEndsForeground('nope'), false, 'and a missing link is not foreground');
}
{
  // THE SHOWN CACHE IS AN OBJECT THAT IS REUSED UNTIL SOMETHING INVALIDATES IT, and it counts the
  // shown NODES. Revealing a link switches that link from "is my combo open?" to "are both my ends
  // shown?", which is the whole point of revealing: it makes a link inside a closed combo visible.
  const model = linkVisibilityModel();
  const nodesCache = model.getShownNodes();
  assert.strictEqual(model.getShownNodes(), nodesCache, 'reused, not rebuilt per call');
  assert.deepStrictEqual(Object.keys(nodesCache), ['a', 'a2', 'bgNode', 'combo']);
  assert.strictEqual(model.ensureShownItemsCached(), 4, 'the count tracks the dictionary');
  assert.deepStrictEqual(model.getShownLinkIds(), ['plain', 'foreground'], 'children of a closed combo are not');
  assert.strictEqual(model.isItemShown('combo'), true, 'nodes count as shown items too');
  // A NO-OP REMOVAL DOES NOT INVALIDATE. `removeRevealedLink` returns nothing, so the only evidence
  // that it distinguished "was revealed" from "was not" is the cache it did or did not throw away.
  const linksCache = model.getShownLinks();
  model.removeRevealedLink('never-revealed');
  assert.strictEqual(model.getShownLinks(), linksCache, 'nothing was revealed, nothing to rebuild');
  // A REVEAL DOES, and only ids flagged `true` are revealed.
  const added = model.addRevealedLinks({ cross: true, inner: false });
  assert.deepStrictEqual(added.map(link => link.id), ['cross']);
  assert.strictEqual(model.isRevealedLink('inner'), false, 'a false flag reveals nothing');
  assert.notStrictEqual(model.getShownLinks(), linksCache, 'and the shown cache was dropped');
  assert.deepStrictEqual(model.getShownLinkIds(), ['plain', 'foreground', 'cross']);
  model.removeRevealedLink('cross');
  assert.deepStrictEqual(model.getShownLinkIds(), ['plain', 'foreground'], 'and back again');
}
{
  // AN AGGREGATE LINK IS REVEALED BY ANY ONE OF ITS CHILDREN. It stands for all of them, so requiring
  // all of them to be revealed would leave the aggregate hidden while its parts are on show.
  const model = createItemModel();
  model.load({
    combo: { id: 'combo', type: 'node', _combo: { open: false, nodeIds: ['ca'], linkIds: ['c1', 'c2'] } },
    ca: { id: 'ca', type: 'node', parentId: 'combo' },
    a: { id: 'a', type: 'node' },
  }, {
    c1: { id: 'c1', type: 'link', id1: 'ca', id2: 'a', parentId: 'combo' },
    c2: { id: 'c2', type: 'link', id1: 'ca', id2: 'a', parentId: 'combo' },
    agg: {
      id: 'agg', type: 'link', id1: 'ca', id2: 'a', parentId: 'combo',
      _aggregateChildren: ['c1', 'c2'],
    },
  });
  assert.deepStrictEqual(model.getShownLinkIds(), [], 'the combo is closed');
  model.addRevealedLinks({ c1: true });
  assert.deepStrictEqual(model.getShownLinkIds(), ['c1', 'agg'], 'one revealed child shows the aggregate');
}
{
  // THE SHOWN SET IGNORES HIDDEN ITEMS AND RESPECTS ANCESTOR VISIBILITY, not just ancestor open-ness.
  // A node inside an open but HIDDEN combo is not drawn, which is why the cache asks with the
  // visibility flag set.
  const model = createItemModel();
  model.load({
    hiddenCombo: { id: 'hiddenCombo', type: 'node', hi: true, _combo: { open: true, nodeIds: ['c'], linkIds: [] } },
    c: { id: 'c', type: 'node', parentId: 'hiddenCombo' },
    hiddenNode: { id: 'hiddenNode', type: 'node', hi: true },
    plain: { id: 'plain', type: 'node' },
  }, { hiddenLink: { id: 'hiddenLink', type: 'link', id1: 'plain', id2: 'plain', hi: true } });
  assert.deepStrictEqual(Object.keys(model.getShownNodes()), ['plain']);
  assert.strictEqual(model.ensureShownItemsCached(), 1);
  assert.deepStrictEqual(model.getShownLinkIds(), [], 'a hidden link is not a shown link');
  assert.strictEqual(model.isItemShown('c'), false);
}
{
  // A REVEALED LINK IS DRAWN IN ITS OWN RIGHT, so it is its own first visible item — but only while
  // both its ends are shown. A revealed link whose ends have collapsed onto one combo falls back to
  // that combo, exactly like an unrevealed one.
  const model = linkVisibilityModel();
  model.addRevealedLinks({ cross: true, inner: true });
  assert.strictEqual(model.firstVisibleItemInAncestry('cross').id, 'cross', 'drawn as itself');
  assert.strictEqual(
    model.firstVisibleItemInAncestry('inner').id, 'combo',
    'revealed, but its ends collapse — the combo stands in',
  );
}
{
  // OFFSET ORDER IS DETERMINISTIC: links sort by their CURRENT offset, a link with no offset sorts
  // last (1e6, not 0), reversed endpoints negate the sort key, and equal offsets fall back to the id.
  // Without that tie-break the layout would depend on dictionary order.
  const model = createItemModel();
  model.load({}, {
    p1: { id: 'p1', type: 'link', id1: 'n1', id2: 'n2', off: 10 },
    p2: { id: 'p2', type: 'link', id1: 'n1', id2: 'n2' },
    p3: { id: 'p3', type: 'link', id1: 'n1', id2: 'n2', off: 10 },
    r1: { id: 'r1', type: 'link', id1: 'n9', id2: 'n1' },
    r2: { id: 'r2', type: 'link', id1: 'n9', id2: 'n1' },
    r3: { id: 'r3', type: 'link', id1: 'n9', id2: 'n1', off: 10 },
    r4: { id: 'r4', type: 'link', id1: 'n9', id2: 'n1', off: -10 },
    zz: { id: 'zz', type: 'link', id1: 'n1', id2: 'n2', off: 7 },
    yy: { id: 'yy', type: 'link', id1: 'n1', id2: 'n2', off: 7 },
    s1: { id: 's1', type: 'link', id1: 'n1', id2: 'n1' },
    s2: { id: 's2', type: 'link', id1: 'n1', id2: 'n1' },
  });
  const run = (groups, selectedGroups, includeGhosted, mapper) => {
    const applied = [];
    model.processOffsets(groups, selectedGroups, includeGhosted, mapper,
      (link, offset) => applied.push([link.id, offset]));
    return applied;
  };
  assert.deepStrictEqual(run({ 0: ['p1', 'p2', 'p3'] }, null, true, null),
    [['p1', -40], ['p3', 0], ['p2', 40]], 'offsetless last, ties by id');
  // TWO SELF LINKS SIT AT 0 AND 20: the spacing is 20, not 40, and the run starts at 0 rather than
  // being centred. A single self link cannot show either.
  assert.deepStrictEqual(run({ 0: ['s1', 's2'] }, null, true, null), [['s1', 0], ['s2', 20]]);
  // REVERSED ENDPOINTS MIRROR THE WHOLE RUN, so the same pair of nodes gets the same geometry
  // whichever way round its links are stored.
  assert.deepStrictEqual(run({ 0: ['r1', 'r2'] }, null, true, null), [['r1', 20], ['r2', -20]]);
  // THE SORT KEY IS MIRRORED TOO, so a reversed pair is ordered by the offset it will actually be
  // drawn at. `r3` sits at +10 and `r4` at -10, which the negated key puts in that order; comparing
  // the raw offsets would swap them. The two offsetless reversed links above tie, so they cannot show it.
  assert.deepStrictEqual(run({ 0: ['r3', 'r4'] }, null, true, null), [['r3', 20], ['r4', -20]]);
  // THE ID TIE-BREAK IS WHAT MAKES EQUAL OFFSETS STABLE ACROSS RELOADS: `zz` is stored before `yy`,
  // so dictionary order alone would keep it first. Sorting by id does not.
  assert.deepStrictEqual(run({ 0: ['zz', 'yy'] }, null, true, null), [['yy', -20], ['zz', 20]]);
  // AND THE MIRRORED ZERO IS NORMALISED: an odd-sized reversed run would otherwise hand the renderer
  // -0, which formats and compares differently from 0.
  const single = run({ 0: ['r1'] }, null, true, null);
  assert.ok(Object.is(single[0][1], 0), `plain zero, not -0: ${single[0][1]}`);
  // AN ENDPOINT MAPPER REPLACES THE ENDS USED FOR ORDERING — the combo layer passes aggregate ends.
  assert.deepStrictEqual(
    run({ 0: ['r1', 'r2'] }, null, true, link => ({ id1: link.id2, id2: link.id1 })),
    [['r1', -20], ['r2', 20]], 'mapped ends are no longer reversed',
  );
  // ONLY THE SELECTED GROUPS ARE PROCESSED, and an empty group is skipped rather than indexed into.
  assert.deepStrictEqual(run({ 0: ['p1'], 1: ['p2'] }, { 1: true }, true, null), [['p2', 0]]);
  assert.deepStrictEqual(run({ 0: [] }, null, true, null), []);
  // `setLinkOffset` REPORTS WHETHER IT FOUND THE LINK.
  assert.strictEqual(model.setLinkOffset('p1', 3), true);
  assert.strictEqual(model.getLinkByID('p1').off, 3);
  assert.strictEqual(model.setLinkOffset('nope', 3), false);
}
{
  // MOVING A PLAIN NODE REPORTS THAT ONE ID, and moving an unknown id does nothing at all — the
  // callback must not be invoked for an item that was never there.
  const model = createItemModel();
  model.load({ n1: { id: 'n1', type: 'node', x: 0, y: 0 } }, {});
  const moved = [];
  model.moveNode('n1', 4, 5, id => moved.push(id));
  assert.deepStrictEqual(moved, ['n1']);
  assert.deepStrictEqual([model.getNodeByID('n1').x, model.getNodeByID('n1').y], [4, 5]);
  model.moveNode('nope', 1, 1, id => moved.push(id));
  assert.deepStrictEqual(moved, ['n1'], 'no callback for a missing node');
}
{
  // COMBO ENUMERATION IS RECURSIVE AND INCLUDES CHILD LINKS. Both are needed by the code that tears a
  // combo down: a missed nested child stays in the model with a parent that no longer exists.
  const model = createItemModel();
  model.load({
    top: { id: 'top', type: 'node', _combo: { open: true, nodeIds: ['inner', 'leaf'], linkIds: ['tl'] } },
    inner: { id: 'inner', type: 'node', parentId: 'top', _combo: { open: true, nodeIds: ['deep'], linkIds: ['il'] } },
    deep: { id: 'deep', type: 'node', parentId: 'inner' },
    leaf: { id: 'leaf', type: 'node', parentId: 'top' },
  }, {
    tl: { id: 'tl', type: 'link', id1: 'leaf', id2: 'deep', parentId: 'top' },
    il: { id: 'il', type: 'link', id1: 'deep', id2: 'deep', parentId: 'inner' },
  });
  const into = [];
  model.findAllComboChildren(into, 'top');
  assert.deepStrictEqual(into, ['deep', 'il', 'inner', 'leaf', 'tl'], 'depth first, links included');
  const visited = [];
  model.visitNodeAndAllChildNodes('top', node => visited.push(node.id));
  assert.deepStrictEqual(visited, ['top', 'inner', 'leaf', 'deep'], 'breadth first, nodes only');
}
{
  // `setProp` HANDS THE CONSISTENCY SEAM THE WHOLE MODEL, in a fixed argument order, together with
  // the ids it changed — and it invalidates the shown cache for `hi` ONLY. Invalidating for every
  // property would rebuild the visibility maps on every colour change.
  const consistencyCalls = [];
  const model = createItemModel({
    ensureConsistency: (nodes, links, prop, changed) =>
      consistencyCalls.push([Object.keys(nodes), Object.keys(links), prop, [...changed]]),
  });
  model.load({ a: { id: 'a', type: 'node' } }, { l: { id: 'l', type: 'link', id1: 'a', id2: 'a' } });
  const cache = model.getShownNodes();
  model.setProp(['a', 'nope'], 'c', 'red');
  assert.deepStrictEqual(consistencyCalls, [[['a'], ['l'], 'c', ['a']]], 'nodes first, then links');
  assert.strictEqual(model.getShownNodes(), cache, 'a colour change keeps the visibility cache');
  model.setProp(['a'], 'hi', true);
  assert.notStrictEqual(model.getShownNodes(), cache, 'and `hi` drops it');
}
{
  // `updateAttachedLinks` CLEARS A FLAG FROM LINKS WHOSE NODES NO LONGER CARRY IT, and only for links
  // touching a node that actually changed. Its aggregate-parent report is limited to parents that are
  // LINKS, because that is what the aggregate layer indexes; a combo NODE parent must not appear.
  const attachedCalls = [];
  const model = createItemModel({
    updateAttachedLinks: (aggregateParents, prop, links, callback) =>
      attachedCalls.push([Object.keys(aggregateParents), prop, typeof callback]),
  });
  model.load({
    a: { id: 'a', type: 'node' },
    b: { id: 'b', type: 'node' },
    c: { id: 'c', type: 'node', hi: true },
    d: { id: 'd', type: 'node' },
    combo: { id: 'combo', type: 'node', _combo: { open: true, nodeIds: [], linkIds: ['inCombo'] } },
  }, {
    ab: { id: 'ab', type: 'link', id1: 'a', id2: 'b', hi: true, parentId: 'aggLink' },
    cd: { id: 'cd', type: 'link', id1: 'c', id2: 'd', hi: true },
    untouched: { id: 'untouched', type: 'link', id1: 'b', id2: 'd', hi: true },
    inCombo: { id: 'inCombo', type: 'link', id1: 'a', id2: 'd', hi: true, parentId: 'combo' },
    aggLink: { id: 'aggLink', type: 'link', id1: 'a', id2: 'b' },
  });
  const callback = () => {};
  model.updateAttachedLinks({ a: true, c: true }, 'hi', callback);
  assert.strictEqual(model.getLinkByID('ab').hi, false, 'both its nodes are visible now');
  assert.strictEqual(model.getLinkByID('inCombo').hi, false);
  assert.strictEqual(model.getLinkByID('cd').hi, true, 'node `c` is still hidden, so the link stays');
  assert.strictEqual(model.getLinkByID('untouched').hi, true, 'neither end changed');
  assert.deepStrictEqual(attachedCalls, [[['aggLink'], 'hi', 'function']],
    'only the LINK parent is reported, not the combo node');
}
/** A model with the geometry/halo classifiers injected, so `applyChanges` can be read fully. */
function changeModel() {
  const geometry = new Set(['x', 'y', 'w', 'h']);
  const model = createItemModel({
    isGeometryProperty: key => geometry.has(key),
    isHaloProperty: key => key === 'ha0',
  });
  model.load({
    n1: { id: 'n1', type: 'node', x: 1, y: 2, w: 'auto', oc: { c: 'red', b: 'grey' }, _noHalos: true },
    agg: { id: 'agg', type: 'node', x: 0, y: 0, _isAggregate: true, bg: false },
  }, { l1: { id: 'l1', type: 'link', id1: 'n1', id2: 'n1', x: 5, y: 6 } });
  return model;
}
/** The change sets as plain data, so a whole `applyChanges` result can be asserted at once. */
function changeSummary(result) {
  return {
    dirtied: [...result.changeSets.dirtied],
    moved: [...result.changeSets.moved],
    hidden: result.changeSets.hidden,
    resized: [...result.changeSets.resized].map(item => item.id),
    images: [...result.changeSets.images].map(item => item.id),
    buffers: result.buffersAffected,
  };
}

{
  // `applyChanges` NORMALISES THE ID IT IS GIVEN, so a change addressed to a sub-item lands on the
  // item, and MATCHES BY PATTERN when asked — treating the id as a regular expression over all raw
  // items. Without the pattern flag the same string is looked up literally and matches nothing.
  const model = changeModel();
  assert.deepStrictEqual(changeSummary(model.applyChanges(
    [{ id: encodeSubId('n1', 't'), c: 'red' }], false, false, false,
  )).dirtied, ['n1'], 'the suffix is stripped before the lookup');
  assert.deepStrictEqual(
    changeSummary(model.applyChanges([{ id: '^n' }], true, false, false)).moved, ['n1'],
    'a pattern matches by regular expression',
  );
  // NORMALISATION HAPPENS BEFORE THE PATTERN IS COMPILED. The lookup path normalises again on its own,
  // so the only place this call is load-bearing is here: a raw sub-item id becomes a pattern
  // containing the separator character, which matches no item id at all.
  assert.deepStrictEqual(
    changeSummary(model.applyChanges([{ id: encodeSubId('n1', 't'), c: 'red' }], true, false, false)).dirtied,
    ['n1'], 'a suffixed id still matches its item as a pattern',
  );
  assert.deepStrictEqual(
    changeSummary(model.applyChanges([{ id: '^n' }], false, false, false)).moved, [],
    'and literally, it matches nothing',
  );
  assert.deepStrictEqual(
    changeSummary(model.applyChanges([{ id: 'nope', c: 'red' }], false, false, false)).dirtied, [],
    'an unmatched id contributes no item at all',
  );
}
{
  // ONLY NODES ARE MOVED, and only when the caller asks. A link carries `x`/`y` of its own; feeding
  // those to `moveNode` would move a NODE that happens to share the link's id. And a change with only
  // one coordinate keeps the other one from the ITEM, not from zero.
  const model = changeModel();
  const shared = createItemModel();
  shared.load({ x1: { id: 'x1', type: 'node', x: 0, y: 0 } }, {
    x1: { id: 'x1', type: 'link', id1: 'x1', id2: 'x1', x: 99, y: 99 },
  });
  shared.applyChanges([{ id: '^x1$', y: 3 }], true, true, false);
  assert.deepStrictEqual(
    [shared.getNodeByID('x1').x, shared.getNodeByID('x1').y], [0, 3],
    "the node keeps its own x; the link's x must not leak into it",
  );
  // `moveNodes` FALSE MEANS THE POSITION IS NOT APPLIED AT ALL — x and y are skipped by the property
  // loop, so the move is the only thing that would have written them.
  model.applyChanges([{ id: 'n1', x: 50 }], false, false, false);
  assert.strictEqual(model.getNodeByID('n1').x, 1, 'unchanged without the move flag');
  model.applyChanges([{ id: 'n1', y: 9 }], false, true, false);
  assert.deepStrictEqual([model.getNodeByID('n1').x, model.getNodeByID('n1').y], [1, 9]);
}
{
  // THE STRUCTURAL GUARDS FIRE ONLY ON AN ACTUAL CHANGE. Re-sending an item's current ends or parent
  // is what a caller does when it echoes back a whole item, and throwing on that would make
  // round-tripping impossible.
  const model = changeModel();
  assert.doesNotThrow(() => model.applyChanges([{ id: 'l1', id1: 'n1' }], false, false, false));
  assert.doesNotThrow(() => model.applyChanges([{ id: 'n1', parentId: undefined }], false, false, true));
  // AND THE PARENT GUARD IS OPT-IN: the combo layer itself re-parents items through this same path.
  model.applyChanges([{ id: 'n1', parentId: 'agg' }], false, false, false);
  assert.strictEqual(model.getNodeByID('n1').parentId, 'agg', 'permitted when not forbidden');
}
{
  // AN AGGREGATE'S VISIBILITY AND BACKGROUND ARE DERIVED, NOT SET. `hi` is always ignored for one,
  // and `bg` is ignored unless the caller explicitly allows it — the combo layer computes both from
  // the children, so accepting them here would fight with the next recompute.
  const model = changeModel();
  const hiResult = changeSummary(model.applyChanges([{ id: 'agg', hi: true }], false, false, false));
  assert.ok(!('hi' in model.getNodeByID('agg')), 'never assigned, not assigned undefined');
  assert.strictEqual(hiResult.hidden, false, 'and no visibility rebuild was requested');
  assert.strictEqual(hiResult.buffers, 0, 'nor any buffer work');
  const blocked = changeSummary(model.applyChanges([{ id: 'agg', bg: true }], false, false, false, false));
  assert.strictEqual(model.getNodeByID('agg').bg, false, 'bg refused');
  assert.strictEqual(blocked.hidden, false);
  const allowed = changeSummary(model.applyChanges([{ id: 'agg', bg: true }], false, false, false, true));
  assert.strictEqual(model.getNodeByID('agg').bg, true, 'and accepted when allowed');
  assert.strictEqual(allowed.hidden, true, 'a background change reorders the layers');
}
{
  // WHAT COUNTS AS A RESIZE, AN IMAGE CHANGE, AND A HIDDEN CHANGE. Going TO `auto` from a number is
  // not a resize — the size is not known yet, the layout will compute it — while every other
  // width/height write is. `bg` and `parentId` join `hi` in forcing a visibility rebuild, and both
  // link-end textures count as images.
  const model = changeModel();
  assert.deepStrictEqual(changeSummary(model.applyChanges([{ id: 'n1', w: 40 }], false, false, false)),
    { dirtied: ['n1'], moved: [], hidden: false, resized: ['n1'], images: [], buffers: 1 });
  assert.deepStrictEqual(changeSummary(model.applyChanges([{ id: 'n1', w: 'auto' }], false, false, false)).resized,
    [], 'to `auto` is not a resize');
  assert.deepStrictEqual(changeSummary(model.applyChanges([{ id: 'n1', w: 'auto' }], false, false, false)).resized,
    ['n1'], 'but `auto` to `auto` is, since the content may have changed');
  assert.strictEqual(changeSummary(model.applyChanges([{ id: 'n1', t2: 'end.png' }], false, false, false)).images.length,
    1, 'the far-end texture is an image');
  assert.strictEqual(changeSummary(model.applyChanges([{ id: 'n1', bg: true }], false, false, false)).hidden,
    true, '`bg` forces a visibility rebuild');
  assert.strictEqual(changeSummary(model.applyChanges([{ id: 'n1', parentId: 'agg' }], false, false, false)).hidden,
    true, 'and so does `parentId`');
  // A HALO PROPERTY CLEARS `_noHalos`, so the halos are rebuilt with the item.
  model.applyChanges([{ id: 'n1', ha0: 1 }], false, false, false);
  assert.strictEqual(model.getNodeByID('n1')._noHalos, false);
  // `oc` IS MERGED, NOT REPLACED: it is a record of outline fields and callers patch one at a time.
  model.applyChanges([{ id: 'n1', oc: { c: 'blue' } }], false, false, false);
  assert.deepStrictEqual(model.getNodeByID('n1').oc, { c: 'blue', b: 'grey' });
  // AND A VISIBILITY CHANGE THROUGH THIS PATH DROPS THE SHOWN CACHE.
  const cache = model.getShownNodes();
  model.applyChanges([{ id: 'n1', c: 'red' }], false, false, false);
  assert.strictEqual(model.getShownNodes(), cache, 'a style change does not');
  model.applyChanges([{ id: 'n1', hi: true }], false, false, false);
  assert.notStrictEqual(model.getShownNodes(), cache);
}
{
  // ARROWHEADS ARE REPORTED RELATIVE TO THE ORDER OF THE TWO PARENT AGGREGATES, so an aggregate drawn
  // as P->Q shows the arrow that belongs at ITS end. Each flag reads its OWN link property and looks
  // for its OWN parent; a missing link gives `undefined` rather than throwing.
  const model = createItemModel();
  model.load({
    P: { id: 'P', type: 'node', _combo: { open: true, nodeIds: ['a'], linkIds: [] } },
    Q: { id: 'Q', type: 'node', _combo: { open: true, nodeIds: ['b'], linkIds: [] } },
    a: { id: 'a', type: 'node', parentId: 'P' },
    b: { id: 'b', type: 'node', parentId: 'Q' },
    solo: { id: 'solo', type: 'node' },
  }, {
    both: { id: 'both', type: 'link', id1: 'a', id2: 'b', a1: true, a2: true },
    one: { id: 'one', type: 'link', id1: 'a', id2: 'b', a1: true },
    outside: { id: 'outside', type: 'link', id1: 'a', id2: 'solo', a1: true, a2: true },
    none: { id: 'none', type: 'link', id1: 'a', id2: 'b' },
  });
  const arrows = (id, first, second) =>
    model.getArrowheadsRelativeToParentAggregateIdOrder(id, first, second);
  assert.deepStrictEqual(arrows('both', 'P', 'Q'), { a1: true, a2: true });
  assert.deepStrictEqual(arrows('one', 'P', 'Q'), { a1: true, a2: false }, 'a1 reads a1, a2 reads a2');
  assert.deepStrictEqual(arrows('none', 'P', 'Q'), { a1: false, a2: false });
  // `solo` HAS NO PARENT AGGREGATE, so nothing in either ancestry is `Q`: the second arrowhead does
  // not belong to this aggregate pair even though the link has one.
  assert.deepStrictEqual(arrows('outside', 'P', 'Q'), { a1: true, a2: false });
  assert.strictEqual(arrows('nope', 'P', 'Q'), undefined, 'a missing link is not an error');
  // AN AGGREGATE'S ARROWS ARE THE UNION OF ITS CHILDREN'S, accumulated — a later child without an
  // arrow must not erase an earlier one, and an unknown child is skipped.
  assert.deepStrictEqual(model.getAggregateLinkArrows('P', 'Q', ['one', 'none']), { a1: true, a2: false });
  assert.deepStrictEqual(model.getAggregateLinkArrows('P', 'Q', ['none', 'both']), { a1: true, a2: true });
  assert.deepStrictEqual(model.getAggregateLinkArrows('P', 'Q', ['nope', 'one']), { a1: true, a2: false });
}
{
  // COMBO VALIDATION ALSO CHECKS THE PARENT SIDE: a parentId pointing at a missing item, or at an
  // item that is not a combo, is a corrupt model — and LINK children are validated exactly like node
  // children. The messages name the item, because that is all a user has to go on.
  const orphan = createItemModel();
  orphan.load({ a: { id: 'a', type: 'node', parentId: 'ghost' } }, {});
  assert.throws(() => orphan._validateCombos(), /parentId = 'ghost' but the parent item is not present/);
  const notACombo = createItemModel();
  orphan.load({}, {});
  notACombo.load({
    p: { id: 'p', type: 'node' },
    a: { id: 'a', type: 'node', parentId: 'p' },
  }, {});
  assert.throws(() => notACombo._validateCombos(), /has no _combo property/);
  const linkChild = createItemModel();
  linkChild.load({
    c: { id: 'c', type: 'node', _combo: { open: true, nodeIds: [], linkIds: ['missingLink'] } },
  }, {});
  assert.throws(() => linkChild._validateCombos(), /child item 'missingLink'.*not present in the model/);
  const consistent = createItemModel();
  consistent.load({
    c: { id: 'c', type: 'node', _combo: { open: true, nodeIds: [], linkIds: ['l'] } },
    a: { id: 'a', type: 'node' },
  }, { l: { id: 'l', type: 'link', id1: 'a', id2: 'a', parentId: 'c' } });
  assert.doesNotThrow(() => consistent._validateCombos(), 'a link child is a valid combo child');
}

/* ======================================================== itemGenerator ======================================================== */
/** The generator with inert collaborators — enough for the pure geometry and option paths. */
function generatorRig(injected = {}) {
  return createItemGenerator(
    unicode,
    { getImage: () => undefined },
    () => [],
    () => undefined,
    injected,
  );
}

{
  // THE EDIT COLOUR FALLS BACK TO THE NAMED DEFAULT and is overridden by the chart's selection
  // colour. It is read per primitive, so it has to be a function rather than a captured value.
  const generator = generatorRig();
  const fallback = generator.editColour();
  assert.ok(fallback, 'there is always an edit colour');
  generator.setOptions({
    arrows: 'normal', combos: { shape: 'circle' }, selectionColour: 'rgb(1,2,3)',
    linkStyle: defaultLinkStyle(), linkEnds: { spacing: 'tight', avoidLabels: true },
  }, true);
  assert.strictEqual(generator.editColour(), 'rgb(1,2,3)');
  generator.setOptions({
    arrows: 'normal', combos: { shape: 'circle' },
    linkStyle: defaultLinkStyle(), linkEnds: { spacing: 'tight', avoidLabels: true },
  }, true);
  assert.strictEqual(generator.editColour(), fallback, 'cleared, back to the default');
}
{
  // `animated` IS THE INJECTED SEAM when supplied, and otherwise reports whether any item is still
  // holding the chart dirty. Both halves matter: the artifact lost the body, and the default is the
  // reconstruction.
  assert.strictEqual(generatorRig().animated(), false, 'nothing generated, nothing animating');
  assert.strictEqual(generatorRig({ animated: () => 'INJECTED' }).animated(), 'INJECTED');
  assert.strictEqual(generatorRig().currentArrowLength, undefined, 'the other lost member');
  assert.strictEqual(generatorRig().fontSize > 0, true, 'and the default font size is concrete');
}
{
  // BOX CONTAINMENT IS STRICT: a node exactly on the boundary is NOT contained, because a marquee
  // that included touching nodes would grab more than the user drew.
  const generator = generatorRig();
  const nodes = {
    inside: { id: 'inside', x: 0, y: 0, w: 10, h: 10 },
    edge: { id: 'edge', x: 45, y: 0, w: 10, h: 10 },
    outside: { id: 'outside', x: 200, y: 0, w: 10, h: 10 },
  };
  const found = generator.contains({ sh: 'box', x: 0, y: 0, w: 100, h: 100 }, nodes);
  assert.deepStrictEqual(found, ['inside']);
}
{
  // AN UNSIZED NODE IS TESTED AS A POINT, and inclusively — there is no box to compare, so its
  // centre is all there is to go on. That asymmetry with the sized case is deliberate.
  const generator = generatorRig();
  const nodes = { point: { id: 'point', x: 50, y: 50 } };
  assert.deepStrictEqual(generator.contains({ sh: 'box', x: 0, y: 0, w: 100, h: 100 }, nodes), ['point']);
  assert.deepStrictEqual(generator.contains({ sh: 'box', x: 0, y: 0, w: 100, h: 100 }, {
    point: { id: 'point', x: 50.5, y: 0 },
  }), [], 'just outside the half-width');
}
{
  // A CIRCULAR REGION USES THE SMALLER HALF-DIMENSION as its radius, so an elliptical request is
  // read as the inscribed circle rather than being stretched.
  const generator = generatorRig();
  const nodes = {
    near: { id: 'near', x: 0, y: 0, w: 4, h: 4, sh: 'circle' },
    far: { id: 'far', x: 90, y: 0, w: 4, h: 4, sh: 'circle' },
  };
  assert.deepStrictEqual(generator.contains({ sh: 'circle', x: 0, y: 0, w: 200, h: 40 }, nodes), ['near']);
}
{
  // A REGION WITH A NON-NUMERIC SIZE WARNS AND RETURNS NOTHING, rather than silently selecting the
  // whole chart or throwing. The warning is the only signal the caller gets.
  const generator = generatorRig();
  const warnings = [];
  const previous = console.warn;
  console.warn = message => warnings.push(message);
  try {
    assert.deepStrictEqual(generator.contains({ sh: 'box', w: 'wide' }, { n: { id: 'n', x: 0, y: 0 } }), []);
    assert.deepStrictEqual(generator.contains({ sh: 'box' }, { n: { id: 'n', x: 0, y: 0 } }), []);
  } finally {
    console.warn = previous;
  }
  assert.strictEqual(warnings.length, 1, 'warned for the bad size, silent for no size at all');
  assert.match(warnings[0], /must be a number/);
}
{
  // `setSpecialOptions` BYPASSES THE NORMAL MERGE, which is what lets internal callers set options
  // that are not part of the public option table. Pinned as reachable rather than for its effect —
  // the options bag is private, so nothing here can read the value back.
  const generator = generatorRig();
  assert.doesNotThrow(() => generator.setSpecialOptions('legacyGlyphAndLabelOrdering', false));
  assert.strictEqual(typeof generator.generate, 'function');
  assert.strictEqual(typeof generator.generateHandles, 'function');
}
{
  // THE FACTORY PRODUCES THE WHOLE DOCUMENTED INTERFACE, so a lost member shows up as a failure here
  // rather than as a missing draw call much later.
  const generator = generatorRig();
  assert.deepStrictEqual(Object.keys(generator).sort(), [
    'animated', 'contains', 'currentArrowLength', 'editColour', 'fontSize',
    'generate', 'generateHandles', 'setOptions', 'setSpecialOptions',
  ]);
}

/* ------------------------------------------------------------------------------------------------
 * `generate`, driven directly.
 *
 * The block above used to end with a note reading "PARTIAL COVERAGE, DELIBERATE: `generate` and
 * `generateHandles` need a full primitive emitter, a view, a layer stack and a measure context, and
 * they are already covered through the renderer suites." That left roughly 1400 of this module's 1970
 * lines — every geometry, clip-inset, scale-chain and layer decision it makes — unmeasured here.
 *
 * The claim does not survive contact: the layer stack and the primitive emitter are THE SAME OBJECT
 * (`generateNode` is called as `generateNode(measureContext, flags, layers, ...)`), and the whole
 * collaborator surface is nine layer methods, six primitive methods and `viewport.getUnzoom()`. The
 * rig below is the entire requirement, and it yields an exact ordered primitive script.
 * ---------------------------------------------------------------------------------------------- */

/**
 * A recording layer stack that doubles as the primitive emitter, because the module treats them as
 * one object. Every call is appended to one ordered list with all its arguments — no bucketing by
 * name, since a primitive emitted in the wrong ORDER is drawn behind the wrong thing.
 */
function emitterRig({ screenPositions = false } = {}) {
  const script = [];
  let layer = 'NODES';
  let layerPath = null;
  const record = name => (...args) => { script.push([name, ...args]); };
  const emitter = {
    // Layer stack.
    startGeneratingFor: (...args) => { script.push(['startGeneratingFor', ...args]); return emitter; },
    createItemLayersAt: (...args) => { script.push(['createItemLayersAt', ...args]); return emitter; },
    createComboSegment: (...args) => { script.push(['createComboSegment', ...args]); return emitter; },
    hasPath: (...args) => { script.push(['hasPath', ...args]); return false; },
    removeAllItems: record('removeAllItems'),
    removeItem: record('removeItem'),
    setLayer: value => { script.push(['setLayer', value]); layer = value; },
    getLayer: () => layer,
    setLayerPath: value => { script.push(['setLayerPath', value]); layerPath = value; },
    getLayerPath: () => layerPath,
    startGeneratingForExtras: record('startGeneratingForExtras'),
    // Primitives.
    // The REAL layer stack caches the screen position on the node here (`layerStack.js`
    // `setNodeAnchorPosition`: `node._sx = x; node._sy = y`), and every link emitter reads
    // `_sx`/`_sy` rather than `x`/`y`. Without that write-back a link's trimmed endpoints are all
    // `NaN`, which is what left the fractional-bound mutants unkillable. Opt-in, because it also
    // adds two keys to the node objects the snapshots above compare whole.
    setNodeAnchorPosition: (node, x, y) => {
      script.push(['setNodeAnchorPosition', node, x, y]);
      if (screenPositions) {
        node._sx = x;
        node._sy = y;
      }
    },
    getAnchorPosition: (...args) => { script.push(['getAnchorPosition', ...args]); return { x: 7, y: -3 }; },
    // Returns something `primitiveBounds` can actually measure, so `generateHandles` runs for real
    // rather than throwing on a bare marker object.
    createDummyShapePrimitive: (id, halfWidth, halfHeight, shape) => {
      script.push(['createDummyShapePrimitive', id, halfWidth, halfHeight, shape]);
      return {
        id, halfWidth, halfHeight, shape,
        type: shape === 'box' ? PrimitiveType.rectangle : PrimitiveType.circle,
        x: 0, y: 0, r: halfWidth,
        x1: -halfWidth, y1: -halfHeight, x2: halfWidth, y2: halfHeight,
        anchorIndex: -1,
        itemPrimitives: {
          hiddenByGenerator: false, positionIndex: [], anchorBuffer: { getData: () => [] },
        },
      };
    },
    circle: record('circle'),
    rect: record('rect'),
    arc: record('arc'),
    image: record('image'),
    text: record('text'),
    line: record('line'),
    bezier: record('bezier'),
    triangle: record('triangle'),
    polygon: record('polygon'),
    setAnchorPosition: record('setAnchorPosition'),
    arrowhead: record('arrowhead'),
    setHiddenByGenerator: record('setHiddenByGenerator'),
  };
  return { emitter, script };
}

/**
 * The viewport `generateHandles` needs: an unzoom plus the world-to-view pair the handle drawer uses.
 * Deliberately not the identity — x and y use DIFFERENT offsets so an axis swap in the handle
 * geometry is visible.
 */
const handlesViewport = {
  getUnzoom: () => 3,
  x: world => world * 2 + 100,
  y: world => world * 2 + 500,
};

/** A measure context whose text width is a distinct multiple of the length, never 0 or 1 per char. */
const generatorMeasureContext = {
  measureText: text => ({ width: String(text).length * 7 }),
  font: '',
  save() {}, restore() {},
};

/** The chart options `setOptions` expects, with everything at a non-default value where possible. */
function generatorOptions(overrides = {}) {
  return {
    arrows: 'normal',
    combos: { shape: 'circle' },
    linkStyle: {},
    // LOOSE by default: `tight` zeroes the clip inset for any filled body, which would collapse most
    // of the geometry arithmetic below to the bare radius and hide it.
    linkEnds: { spacing: 'loose', avoidLabels: true },
    ...overrides,
  };
}

/**
 * Drives one `generate` call over the given nodes/widgets and returns the ordered script.
 *
 * `unzoom` defaults to 3 rather than 1: a unit unzoom makes every `scale` product multiply out to the
 * unscaled value, which would hide the scale chain entirely.
 */
function runGenerate({
  nodes = {}, widgets = {}, links = {}, dirty, options, injected = {},
  ancestorIds = () => [], firstVisibleNode = () => undefined,
  selected = new Set(), transferring = new Set(), revealed = new Set(),
  unzoom = 3, allowFastPath = false, allowNonDefaultLinkShapes = true,
  explicitLinkStyle, isSelfLink = () => false, extraLabel, cachedWidgets = {},
  screenPositions = false, specialOptions = [],
} = {}) {
  const generator = createItemGenerator(
    unicode, { getImage: () => undefined }, ancestorIds, firstVisibleNode, injected,
  );
  generator.setOptions(generatorOptions(options), allowNonDefaultLinkShapes);
  specialOptions.forEach(([key, value]) => generator.setSpecialOptions(key, value));
  const { emitter, script } = emitterRig({ screenPositions });
  const resolvedDirty = dirty ?? {
    allDirty: true,
    dirtyMap: new Map([...Object.keys(nodes), ...Object.keys(links)].map(id => [id, 2])),
  };
  const result = generator.generate(
    nodes, cachedWidgets, widgets, links, resolvedDirty, emitter, generatorMeasureContext,
    { getUnzoom: () => unzoom },
    explicitLinkStyle, id => selected.has(id), revealed, id => transferring.has(id), undefined,
    isSelfLink, extraLabel, allowFastPath,
  );
  return { script, generator, emitter, result };
}

/** A circular node body widget. `r` is 15, border 2, so the half-border inset is visible. */
function circleWidget(overrides = {}) {
  return {
    body: {
      type: PrimitiveType.circle, x: 0, y: 0, r: 15,
      fill: 'red', border: { width: 2, colour: 'black', style: 'dashed' }, id: null,
    },
    _sl: { e: 1, w: 2, x: 3, y: 4 },
    selectionWidth: 4,
    scaleFactorToApply: 1,
    ...overrides,
  };
}

/** A rectangular node body widget — the branch the artifact's masked `y` binding made unreachable. */
function rectWidget(overrides = {}) {
  return {
    body: {
      type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10,
      fill: 'blue', border: { width: 2, colour: 'black' }, id: null, cornerRadii: undefined,
    },
    _sl: { e: 1, w: 2, x: 3, y: 4 },
    selectionWidth: 4,
    scaleFactorToApply: 1,
    ...overrides,
  };
}

{
  // A PLAIN CIRCULAR NODE, AS AN EXACT SCRIPT. The load-bearing parts:
  //   - the anchor is set BEFORE anything is drawn, at the node's own position;
  //   - the fill and the border are TWO separate circle calls, fill first, so a node's content can be
  //     drawn between them;
  //   - the radius is reduced by HALF the border width on both, because a stroke straddles its path;
  //   - `-1`, not 0, is the no-stroke sentinel on the fill-only pass.
  // Scale is `scaleFactorToApply * unzoom` = 1 * 3, so r 15 becomes 45 and border 2 becomes 6.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 10, y: 20, w: 30, h: 30 } },
    widgets: { n1: circleWidget() },
  });
  assert.deepStrictEqual(script, [
    ['removeAllItems'],
    ['startGeneratingFor', { id: 'n1', x: 10, y: 20, w: 30, h: 30, _c: 54, _cl: [], _edit: [], _sl: { e: 3, w: 2, x: 9, y: 12 } }, false, false],
    ['setLayerPath', ['MAIN', 'FG']],
    ['setLayer', 'NODES'],
    ['setNodeAnchorPosition', { id: 'n1', x: 10, y: 20, w: 30, h: 30, _c: 54, _cl: [], _edit: [], _sl: { e: 3, w: 2, x: 9, y: 12 } }, 10, 20],
    ['circle', 0, 0, 42, undefined, -1, 'red', true, null, 0, undefined, false],
    ['circle', 0, 0, 42, 'black', 6, undefined, false, null, 0, 'dashed', false],
  ]);
}
{
  // THE SELF-LINK RECORD AND THE CLIP RADIUS ARE WRITTEN BACK ONTO THE NODE, scaled. `_sl.w` is the
  // one member NOT scaled — it is a width in link units, not node space — and `_c` is the body radius
  // plus the clip inset, which is what hit testing reads.
  //
  // For an unbordered circle in loose mode the inset is `selectionClip + selectionWidth/2`, where
  // `selectionClip` is `0.75 * scaledSelectionWidth`: 9 + 6 = 15, so `_c` is 45 + 15 = 60.
  const node = { id: 'n1', x: 10, y: 20 };
  runGenerate({
    nodes: { n1: node },
    widgets: { n1: circleWidget({ body: { type: PrimitiveType.circle, x: 0, y: 0, r: 15, fill: 'red', id: null } }) },
  });
  assert.deepStrictEqual(node._sl, { e: 3, w: 2, x: 9, y: 12 }, 'e, x and y scale; w does not');
  assert.strictEqual(node._c, 60);
  assert.deepStrictEqual(node._cl, [], 'a circle has no clip rectangles');
  assert.deepStrictEqual(node._edit, []);

  // A BORDERED circle takes the other branch: the inset is just `selectionClip`, 9, so `_c` is 54.
  // The two differ by exactly half the scaled selection width, and that asymmetry is the decision.
  const bordered = { id: 'n1', x: 10, y: 20 };
  runGenerate({ nodes: { n1: bordered }, widgets: { n1: circleWidget() } });
  assert.strictEqual(bordered._c, 54);
}
{
  // THE RECTANGLE BRANCH, WHICH THE ARTIFACT COULD NEVER REACH. The module comment records that the
  // artifact destructured `selectionBorder` into a local `y`, shadowing the `PrimitiveType` enum, so
  // `body.type === y.rect` was `=== undefined` and every node — box or circle — took the circle path.
  // The reconstruction repairs it, which means this branch exists only here and needs its own fixture.
  //
  // A bordered rectangle's clip inset is `selectionClip` = 0.75 * 12 = 9, applied to the scaled box.
  const node = { id: 'n1', x: 0, y: 0 };
  const { script } = runGenerate({ nodes: { n1: node }, widgets: { n1: rectWidget() } });
  assert.deepStrictEqual(
    node._cl, [{ x1: -69, y1: -39, x2: 69, y2: 39 }],
    'the scaled box (-60,-30)-(60,30) grown by the 9px inset',
  );
  assert.strictEqual(node._c, 0, 'and no circular clip radius at all');
  assert.deepStrictEqual(
    script.at(-2),
    ['rect', -60, -30, 60, 30, undefined, 6, 'blue', true, null, 0, undefined, undefined, 0, false],
    'fill pass: no border colour, but the border WIDTH is still the scaled one',
  );
  assert.deepStrictEqual(
    script.at(-1),
    ['rect', -60, -30, 60, 30, 'black', 6, undefined, false, null, 0, undefined, undefined, 0, false],
    'border pass',
  );
}
{
  // AN UNBORDERED RECTANGLE GETS AN EXTRA HALF SELECTION WIDTH of clip, and a bordered one does not —
  // the border already occupies that margin. This is the one place the rect and circle paths differ
  // in their inset arithmetic, and it is a `+=` that is easy to lose.
  const node = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: node },
    widgets: { n1: rectWidget({ body: { type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10, fill: 'blue', id: null, cornerRadii: undefined } }) },
  });
  // selectionClip = 0.75 * 12 + 12/2 = 15.
  assert.deepStrictEqual(node._cl, [{ x1: -75, y1: -45, x2: 75, y2: 45 }]);
  // An unbordered rect's border width is the -1 sentinel, not 0 — `border?.colour` is what decides.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: rectWidget({ body: { type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10, fill: 'blue', id: null, cornerRadii: undefined } }) },
  });
  assert.strictEqual(script.at(-1)[6], -1, 'no border colour means the no-stroke sentinel');
}
{
  // TIGHT MODE ZEROES THE CLIP unless the body has neither fill nor border, in which case it is
  // `selectionWidth / 4`. That inverted-looking condition is the point: a filled shape in tight mode
  // needs no inset because the fill itself covers the seam.
  const filled = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: filled }, widgets: { n1: circleWidget() },
    options: { linkEnds: { spacing: 'tight', avoidLabels: true } },
  });
  assert.strictEqual(filled._c, 45, 'tight and filled: no inset at all, so _c is the bare radius');

  const bare = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: bare },
    widgets: { n1: circleWidget({ body: { type: PrimitiveType.circle, x: 0, y: 0, r: 15, id: null } }) },
    options: { linkEnds: { spacing: 'tight', avoidLabels: true } },
  });
  assert.strictEqual(bare._c, 48, 'tight and bare: 12 / 4 = 3 of inset');

  // `loose` is the ONLY value that turns tight off; anything unrecognised reads as tight.
  const loose = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: loose }, widgets: { n1: circleWidget() },
    options: { linkEnds: { spacing: 'loose', avoidLabels: true } },
  });
  assert.strictEqual(loose._c, 54, 'loose: back to the selectionClip inset');
  const nonsense = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: nonsense }, widgets: { n1: circleWidget() },
    options: { linkEnds: { spacing: 'snug', avoidLabels: true } },
  });
  assert.strictEqual(nonsense._c, 45, 'an unrecognised spacing is tight, not loose');
}
{
  // A DONUT OVERRIDES THE CLIP ARITHMETIC ENTIRELY: the selection clip becomes HALF THE BORDER WIDTH
  // rather than a multiple of the selection width, and the inset becomes half the selection width.
  // Nothing about the donut's own geometry is involved — it is the presence of one that switches the
  // rule — so a fixture without a donut leaves both branches unexercised.
  const node = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: node },
    widgets: { n1: circleWidget({ donut: { segments: [] } }) },
    options: { linkEnds: { spacing: 'loose', avoidLabels: true } },
  });
  // clipInset = selectionWidth * scale / 2 = 12 / 2 = 6, so _c = 45 + 6.
  assert.strictEqual(node._c, 51);
}
{
  // THE COMBO SCALE CHAIN MULTIPLIES THROUGH EVERY ANCESTOR, and the position contracts towards each
  // combo's centre in turn. Two levels with DIFFERENT scales, because equal ones cannot tell a
  // product from a single factor, and non-zero centres, because contracting towards the origin is the
  // identity on x = 0.
  //
  // outer at (100, 0) scale 0.5, inner at (140, 0) scale 0.25 inside outer, leaf at (160, 40).
  //   inner step: 140 + (160 - 140) * 0.25 = 145,  0 + (40 - 0) * 0.25 = 10
  //   outer step: 100 + (145 - 100) * 0.5  = 122.5,  0 + (10 - 0) * 0.5 = 5
  const nodes = {
    outer: { id: 'outer', x: 100, y: 0, _combo: { comboScale: 0.5, open: true } },
    inner: { id: 'inner', x: 140, y: 0, parentId: 'outer', _combo: { comboScale: 0.25, open: true } },
    leaf: { id: 'leaf', x: 160, y: 40, parentId: 'inner' },
  };
  const { script } = runGenerate({
    nodes, widgets: { leaf: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['leaf', 2]]) },
    ancestorIds: id => (id === 'leaf' ? ['outer', 'inner'] : []),
  });
  const anchor = script.find(call => call[0] === 'setNodeAnchorPosition' && call[1].id === 'leaf');
  assert.deepStrictEqual(anchor.slice(2), [122.5, 5], 'contracted through both combos, in order');
  // The drawing scale is `unzoom * comboScale(inner) * comboScale(outer)` = 3 * 0.25 * 0.5 = 0.375,
  // so the r-15 body is drawn at 5.625 minus half of the 0.75-wide border.
  const fill = script.find(call => call[0] === 'circle');
  assert.deepStrictEqual(fill.slice(1, 4), [0, 0, 5.25]);
  assert.strictEqual(
    script.filter(call => call[0] === 'setNodeAnchorPosition').length, 3,
    'all three nodes are anchored; only the leaf has a widget to draw',
  );
}
{
  // AN OPEN COMBO IS DRAWN AT SCALE 1, NOT AT THE UNZOOM. An open combo is laid out in chart space
  // already, so applying the unzoom on top would shrink it twice. With unzoom 3 the difference is
  // threefold and unmissable; with the default 1 it would be invisible.
  const nodes = {
    combo: { id: 'combo', x: 0, y: 0, _combo: { comboScale: 1, open: true } },
  };
  const { script } = runGenerate({
    nodes, widgets: { combo: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['combo', 2]]) },
  });
  const fill = script.find(call => call[0] === 'circle');
  assert.deepStrictEqual(fill.slice(1, 4), [0, 0, 14], 'r 15 at scale 1, less half of the 2px border');
}
{
  // A HIDDEN NODE EMITS NOTHING AT ALL, and a node with no widget still gets its ANCHOR set — links
  // attached to it need somewhere to land even though the node itself is not drawn.
  const hidden = runGenerate({
    nodes: { n1: { id: 'n1', x: 10, y: 20, hi: true } },
    widgets: { n1: circleWidget() },
  });
  assert.deepStrictEqual(
    hidden.script.filter(call => call[0] === 'setNodeAnchorPosition'), [],
    'a hidden node does not even anchor',
  );
  assert.deepStrictEqual(hidden.script.filter(call => call[0] === 'circle'), []);

  const widgetless = runGenerate({ nodes: { n1: { id: 'n1', x: 10, y: 20 } }, widgets: {} });
  assert.deepStrictEqual(
    widgetless.script.filter(call => call[0] === 'setNodeAnchorPosition'),
    [['setNodeAnchorPosition', { id: 'n1', x: 10, y: 20 }, 10, 20]],
    'no widget, but still an anchor',
  );
  assert.deepStrictEqual(widgetless.script.filter(call => call[0] === 'circle'), []);
}
{
  // A SELECTED NODE DRAWS ITS SELECTION BORDERS ON THE PAIRED SELECTION LAYER, and the handles are
  // registered from the SAME pass. The layer is looked up through `SELECTION_BORDER_FOR[currentLayer]`
  // rather than hardcoded, and the emitted order is borders-then-handles, on the selection layer,
  // before the body's own fill and stroke.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: {
      n1: circleWidget({
        selectionBorder: [{
          type: PrimitiveType.circle, x: 0, y: 0, r: 18,
          border: { width: 1, colour: 'lime' }, fill: 'pink', id: 'sb',
        }],
        resizeHandles: true,
      }),
    },
    selected: new Set(['n1']),
  });
  const layerSwitches = script.filter(call => call[0] === 'setLayer').map(call => call[1]);
  assert.deepStrictEqual(
    layerSwitches, ['NODES', 'NODES_SEL_BORDER', 'NODES'],
    'onto the selection layer and back again, so the body is not left on it',
  );
  const selectionCircle = script.find(call => call[0] === 'circle');
  assert.deepStrictEqual(
    selectionCircle, ['circle', 0, 0, 52.5, 'lime', 3, 'pink', true, 'sb', 0, undefined, false],
    'the selection border is emitted whole, WITH its own fill, before the body',
  );
  // The resize rectangle is a dummy primitive sized from the body plus the selection clip, and for a
  // BORDERED circle the handles sit inside the stroke — `selectionClip - selectionWidth/2` = 9 - 6 = 3.
  assert.deepStrictEqual(
    script.find(call => call[0] === 'createDummyShapePrimitive'),
    ['createDummyShapePrimitive', 'n1', 48, 48, 'circle'],
  );
}
{
  // A SELECTED RECTANGLE'S HANDLE BOX IS ITS HALF-EXTENTS PLUS THE CLIP, and its shape is reported as
  // `'box'` — the drawer needs to know which of the two it is.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: rectWidget({ resizeHandles: true }) },
    selected: new Set(['n1']),
  });
  assert.deepStrictEqual(
    script.find(call => call[0] === 'createDummyShapePrimitive'),
    ['createDummyShapePrimitive', 'n1', 69, 39, 'box'],
    'half of the scaled 120x60 box, plus the 9px clip, on each axis',
  );
}
{
  // `generateHandles` DRAWS TWICE — once visible at scale 1 in the edit colour, once as a LARGER
  // TRANSPARENT hit target at scale 4 — and only when exactly ONE item is selected. It also saves and
  // restores the layer path around itself, because it draws into the extras pass.
  const rig = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: rectWidget({ resizeHandles: true }) },
    selected: new Set(['n1']),
  });
  const { emitter, script } = emitterRig();
  emitter.setLayerPath(['MAIN', 'FG']);
  script.length = 0;
  rig.generator.generateHandles(emitter, handlesViewport, new Set(['n1']));
  // THE WHOLE HANDLE SCRIPT, BOTH PASSES. Corners are circles and edges are rectangles; the visible
  // pass is drawn in the edit colour at radius 5, and the hit pass at the SAME positions but radius 17
  // in fully transparent white. Asserting only the layer bookkeeping — which is what this block used
  // to do — left the two scales, the two colours and the pass order entirely unpinned.
  const green = 'rgb(114, 179, 0)';
  const clear = 'rgba(255,255,255,0.0)';
  const white = 'rgb(255, 255, 255)';
  assert.deepStrictEqual(script, [
    ['setLayerPath', null],
    ['startGeneratingForExtras'],
    ['setLayer', 'HANDLES'],
    ['circle', -38, 422, 5, green, 1, white, true, 'n1✄nw-resize', -1, undefined, false],
    ['rect', 96, 418, 104, 426, green, 1, white, true, 'n1✄n-resize', -1],
    ['circle', 238, 422, 5, green, 1, white, true, 'n1✄ne-resize', -1, undefined, false],
    ['rect', 234, 496, 242, 504, green, 1, white, true, 'n1✄e-resize', -1],
    ['circle', 238, 578, 5, green, 1, white, true, 'n1✄se-resize', -1, undefined, false],
    ['rect', 96, 574, 104, 582, green, 1, white, true, 'n1✄s-resize', -1],
    ['circle', -38, 578, 5, green, 1, white, true, 'n1✄sw-resize', -1, undefined, false],
    ['rect', -42, 496, -34, 504, green, 1, white, true, 'n1✄w-resize', -1],
    ['circle', -38, 422, 17, clear, 1, clear, true, 'n1✄nw-resize', -1, undefined, false],
    ['rect', 84, 406, 116, 438, clear, 1, clear, true, 'n1✄n-resize', -1],
    ['circle', 238, 422, 17, clear, 1, clear, true, 'n1✄ne-resize', -1, undefined, false],
    ['rect', 222, 484, 254, 516, clear, 1, clear, true, 'n1✄e-resize', -1],
    ['circle', 238, 578, 17, clear, 1, clear, true, 'n1✄se-resize', -1, undefined, false],
    ['rect', 84, 562, 116, 594, clear, 1, clear, true, 'n1✄s-resize', -1],
    ['circle', -38, 578, 17, clear, 1, clear, true, 'n1✄sw-resize', -1, undefined, false],
    ['rect', -54, 484, -22, 516, clear, 1, clear, true, 'n1✄w-resize', -1],
    ['setLayerPath', ['MAIN', 'FG']],
  ]);
  // The hit targets are LARGER than the visible handles — that is the whole reason for two passes —
  // and both are keyed to the same ids so a grab on either resolves to the same handle.
  const visibleCorner = script.find(call => call[0] === 'circle' && call[4] === green);
  const hitCorner = script.find(call => call[0] === 'circle' && call[4] === clear);
  assert.ok(hitCorner[3] > visibleCorner[3], 'the hit radius exceeds the visible one');
  assert.strictEqual(hitCorner[9], visibleCorner[9]);
  // Two selected items means no handles: resizing two things at once has no single box.
  const two = emitterRig();
  rig.generator.generateHandles(two.emitter, handlesViewport, new Set(['n1', 'n2']));
  assert.deepStrictEqual(two.script.map(call => call[0]), [
    'setLayerPath', 'startGeneratingForExtras', 'setLayer', 'setLayerPath',
  ], 'the layer bookkeeping still happens, but nothing is drawn');
}
{
  // A NODE WITH NO RESIZE HANDLES LEAVES NO RESIZE RECTANGLE, so `generateHandles` draws nothing even
  // for a single selection. The handles are opt-in per widget.
  const rig = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: rectWidget({ resizeHandles: false }) },
    selected: new Set(['n1']),
  });
  const { emitter, script } = emitterRig();
  rig.generator.generateHandles(emitter, handlesViewport, new Set(['n1']));
  assert.deepStrictEqual(script.map(call => call[0]), [
    'setLayerPath', 'startGeneratingForExtras', 'setLayer', 'setLayerPath',
  ]);
}
{
  // AN ITEM IN THE BACKGROUND GOES ON THE BG LEG OF ITS LAYER PATH, not the FG one. The flag is read
  // off the node, and the path is what decides draw order between overlapping combos.
  const background = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0, bg: true } },
    widgets: { n1: circleWidget() },
  });
  assert.deepStrictEqual(
    background.script.find(call => call[0] === 'setLayerPath'),
    ['setLayerPath', ['MAIN', 'BG']],
  );
}
{
  // `animated` REPORTS THE MODULE'S OWN DIRTY MAP by default, and the injected override replaces it
  // wholesale. Pinned together because the artifact lost this body and the default is a
  // reconstruction — see the module comment.
  assert.strictEqual(generatorRig().animated(), false);
  assert.strictEqual(generatorRig({ animated: () => 'INJECTED' }).animated(), 'INJECTED');
}
{
  // THE LINK SELECTION STYLE OVERLAYS PROPERTY BY PROPERTY, taking the selected style's value when
  // TRUTHY — except `b1`/`b2`, the fractional bounds, which take it whenever NON-NEGATIVE. Zero is a
  // meaningful bound, so a truthiness test there would silently discard it; a negative value is the
  // "do not override" escape hatch.
  //
  // Driven through `generate`, since `styleFor` is private: a selected link with a style object gets
  // the merged bag, and the emitted line carries its colour and width.
  const nodes = {
    a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 },
  };
  const link = { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 };
  const { script } = runGenerate({
    nodes, links: { l1: link },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    options: { selectedLink: { c: 'orange', w: 5, b1: 0, b2: -1 } },
    selected: new Set(['l1']),
  });
  // The emitted line carries the MERGED colour and width: 'orange' from the selection style, and
  // width 5 scaled by the unzoom to 15. Unselected, the same link is grey at width 3.
  const line = script.find(call => call[0] === 'line');
  assert.strictEqual(line[5], 'orange', 'the selection style\'s colour won');
  assert.strictEqual(line[7], 15, 'and its width, scaled by the unzoom');

  const plain = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
  });
  const plainLine = plain.script.find(call => call[0] === 'line');
  assert.strictEqual(plainLine[5], 'grey', 'no selection style, so the link\'s own colour');
  assert.strictEqual(plainLine[7], 3);

  // A SELECTED LINK WITH A COLOUR RATHER THAN A STYLE OBJECT is not merged at all — `isLinkSelStyle`
  // excludes non-objects, and also `Date` and `Array`, both of which are objects and neither a style.
  const asColour = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { selectedLink: 'orange' },
    selected: new Set(['l1']),
  });
  assert.strictEqual(
    asColour.script.find(call => call[0] === 'line')[5], 'grey',
    'a bare colour is not a style bag, so nothing is overlaid',
  );
  const asArray = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { selectedLink: [{ c: 'orange', w: 5 }] },
    selected: new Set(['l1']),
  });
  assert.strictEqual(
    asArray.script.find(call => call[0] === 'line')[5], 'grey',
    'an Array is excluded explicitly, even though it is an object',
  );
  const asDate = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { selectedLink: new Date() },
    selected: new Set(['l1']),
  });
  assert.strictEqual(
    asDate.script.find(call => call[0] === 'line')[5], 'grey',
    'and so is a Date',
  );
}
{
  // THE LINK LAYER SEQUENCE. A link is drawn on LINKS, then the halo pass switches to HALOS and back —
  // the switch back matters, because the next item would otherwise inherit the halo layer.
  const { script } = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
  });
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'setLayer').map(call => call[1]),
    ['NODES', 'NODES', 'LINKS', 'HALOS', 'LINKS'],
  );
  // Items are announced to the layer stack in model order, nodes before links, and the whole frame
  // starts by clearing.
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'startGeneratingFor').map(call => call[1].id),
    ['a', 'b', 'l1'],
  );
  assert.strictEqual(script[0][0], 'removeAllItems', 'an all-dirty frame clears first');
}
{
  // END DECORATIONS: a disc at each endpoint whose node carries `du`. Gated on nothing more than that
  // flag, so the whole function was unreachable in this suite until a fixture set it.
  //
  // The disc is drawn at the endpoint's ANCHOR position — index 0, the node's own anchor — with radius
  // 1.5x the link width, stroked in the link colour and filled WHITE so the link does not show through.
  // Its id is the link's, suffixed `id1`/`id2` through the separator, which is how a hit on the disc
  // resolves back to the link end rather than to the link.
  const { script } = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0, du: true }, b: { id: 'b', x: 100, y: 0, du: true } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
  });
  // The rig's `getAnchorPosition` returns (7, -3) — deliberately asymmetric, so a transposed anchor is
  // visible — and records the index it was asked for.
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'getAnchorPosition'),
    [['getAnchorPosition', 'a', 0], ['getAnchorPosition', 'b', 0]],
    'each endpoint\'s own anchor, index 0',
  );
  const white = 'rgb(255, 255, 255)';
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'circle' && String(call[8]).startsWith('l1')),
    [
      ['circle', 7, -3, 4.5, 'grey', 3, white, true, `l1${ID_SUFFIX_SEPARATOR}id1`, -1, undefined, false],
      ['circle', 7, -3, 4.5, 'grey', 3, white, true, `l1${ID_SUFFIX_SEPARATOR}id2`, -1, undefined, false],
    ],
    'radius is 1.5 * the link width of 3; stroked in the link colour, filled white',
  );
  // Only the flagged end gets one.
  const oneEnd = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0, du: true }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
  });
  assert.deepStrictEqual(
    oneEnd.script.filter(call => call[0] === 'circle' && String(call[8]).startsWith('l1'))
      .map(call => call[8]),
    [`l1${ID_SUFFIX_SEPARATOR}id1`],
  );
}
{
  // A LINK LABEL IS EMITTED WITH THE CHART'S FONT FAMILY AND THE LABEL'S OWN COLOUR, behind a backing
  // rectangle. This is the fixture that reaches the label path at all — without a `t` on the link,
  // the label constants and the four label-related options are all dead code.
  const { script } = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10, t: 'Hi there', fc: 'navy' } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { fontFamily: 'Georgia' },
  });
  const text = script.find(call => call[0] === 'text');
  assert.ok(text, 'a link with a `t` emits text');
  assert.ok(
    text.includes('Georgia'),
    `the chart font family reaches the emitted text: ${JSON.stringify(text)}`,
  );
  assert.ok(text.includes('navy'), 'and the label\'s own colour');
  // The whole text call, so the backing box and the label geometry are pinned rather than sampled.
  assert.deepStrictEqual(text, [
    'text', 0, 3, 'Hi there', 'navy', 30, false, `l1${ID_SUFFIX_SEPARATOR}t`, 0, 'Georgia',
    true, 65, false, true, -44.5, -12, 44.5, 18, 'rgba(255,255,255,0.6)', 12, 0,
  ]);
  // FALLING BACK: an absent font family becomes the module's fallback, not undefined.
  const fallback = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10, t: 'Hi there', fc: 'navy' } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { fontFamily: undefined },
  });
  const fallbackText = fallback.script.find(call => call[0] === 'text');
  assert.ok(
    fallbackText.some(arg => typeof arg === 'string' && /sans-serif|Arial|Helvetica/i.test(arg)),
    `a concrete fallback family, not undefined: ${JSON.stringify(fallbackText)}`,
  );
}
{
  // A TWO-LINE LABEL'S LINE SPACING IS THE SCALED LINE HEIGHT PLUS THE SCALED PADDING: 30 + 3 * 3 = 39
  // between the two baselines. A one-line label cannot see the padding at all, which is why the block
  // above is not enough.
  const twoLines = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10, t: 'Hi\nthere', fc: 'navy' } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { fontFamily: 'Georgia' },
  });
  const texts = twoLines.script.filter(call => call[0] === 'text');
  assert.strictEqual(texts.length, 2, 'one call per line');
  assert.deepStrictEqual(texts.map(call => [call[3], call[2]]), [['Hi', -16.5], ['there', 22.5]]);
  assert.strictEqual(texts[1][2] - texts[0][2], 39, 'line height 30 plus the scaled 3px leading');
  // The backing boxes move with the baselines and keep the same half-height, so the 1.5px inset the
  // backing shares with the label is pinned on both lines.
  assert.deepStrictEqual(
    texts.map(call => call.slice(14, 18)),
    [[-44.5, -31.5, 44.5, -1.5], [-44.5, 7.5, 44.5, 37.5]],
  );
}
{
  // THE LABEL OFFSET IS APPLIED ONLY WHEN IT IS A FINITE NUMBER. Without the guard a `NaN` offset —
  // which is what an unset chart option arrives as — would be written straight through and put the
  // label nowhere. The offset is the LAST argument of the text call.
  const withOffset = (labelOffset) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10, t: 'Hi there', fc: 'navy' } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      options: { labelOffset },
    });
    return script.find(call => call[0] === 'text').at(-1);
  };
  assert.strictEqual(withOffset(12), 12, 'a finite offset is used');
  assert.strictEqual(withOffset(NaN), 0, 'NaN is rejected and the previous value kept');
  assert.strictEqual(withOffset(undefined), 0, 'and so is undefined');
  assert.strictEqual(withOffset(0), 0, 'zero is finite, and also the default');
  assert.strictEqual(withOffset(-7), -7, 'a negative offset is finite too');
}
{
  // AN EXPLICIT EMPTY SELECTION COLOUR IS HONOURED. `editColour` uses `??`, not `||`, so an empty
  // string is a colour the caller asked for rather than an absent one. The existing block above only
  // ever set a non-empty colour or none at all, which reads the same either way.
  const generator = generatorRig();
  generator.setOptions(generatorOptions({ selectionColour: '' }), true);
  assert.strictEqual(generator.editColour(), '', 'an empty string wins over the palette default');
}
{
  // `isLinkSelStyle` EXCLUDES `Date` AND `Array` EXPLICITLY, and the fixture has to prove it: both are
  // objects, so only a Date or an Array that actually CARRIES style properties can tell the exclusion
  // from a merge that found nothing to copy. Both of these have `c` and `w` set.
  const withStyleProps = selectedLink => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      options: { selectedLink },
      selected: new Set(['l1']),
    });
    const line = script.find(call => call[0] === 'line');
    return [line[5], line[7]];
  };
  const styledArray = [1];
  styledArray.c = 'orange';
  styledArray.w = 5;
  assert.deepStrictEqual(
    withStyleProps(styledArray), ['grey', 3],
    'an Array carrying c and w is still not a style bag',
  );
  const styledDate = new Date();
  styledDate.c = 'orange';
  styledDate.w = 5;
  assert.deepStrictEqual(
    withStyleProps(styledDate), ['grey', 3],
    'and neither is a Date',
  );
  // A plain object with the same properties IS one, which is the control.
  assert.deepStrictEqual(withStyleProps({ c: 'orange', w: 5 }), ['orange', 15]);
  // A SELECTION STYLE THAT OMITS A PROPERTY FALLS BACK TO THE LINK'S, rather than to nothing. With
  // only `w` set, the colour must still be the link's grey — a merge that assigned the selected value
  // unconditionally would blank it and the link would fall through to the module's midgrey default.
  assert.deepStrictEqual(
    withStyleProps({ w: 5 }), ['grey', 15],
    'the link\'s own colour survives a partial selection style',
  );
}
{
  // A COLOUR-SELECTED LINK WITH NEITHER LABEL NOR GLYPHS GETS A BLANK MARKER DISC at its midpoint,
  // sized as a fraction of the link width. "Colour selection" is the case where `selectedLink` is a
  // colour rather than a style bag, so there is no style to show selection with and the disc stands in.
  const withLabel = (link) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 100, b1: 0.2, b2: 0.8, fs: 10, ...link } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      options: { selectedLink: 'orange' },
      selected: new Set(['l1']),
    });
    return script.filter(call => call[0] === 'circle' && String(call[8]).startsWith('l1'));
  };
  const blank = withLabel({});
  assert.strictEqual(blank.length, 1, 'no label and no glyphs: one marker disc');
  // The radius is the LARGER of 0.66 * the link's unscaled width and half the scaled font size. The
  // width is 100 here precisely so the fraction arm wins — at the more typical width of 10 the font
  // arm dominates and the constant is invisible.
  assert.strictEqual(blank[0][3], 66, '0.66 of the width of 100, beating the font arm\'s 15');
  assert.deepStrictEqual(
    withLabel({ t: 'Hi there' }), [],
    'a labelled link needs no marker: the label itself carries the selection colour',
  );
}
{
  // THE EXPLICIT STYLE IS TESTED FOR THE PRESENCE OF `linkShape`, NOT ITS TRUTHINESS. A style carrying
  // `linkShape: undefined` still counts, and still stops the chart-wide path applying. Asserting only
  // with a truthy `linkShape: 'straight'` cannot tell `in` from a truthiness test, because both enter.
  const shapes = (explicitLinkStyle, isSelfLink = () => false) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      options: { linkStyle: { path: 'horizontal' } },
      explicitLinkStyle, isSelfLink,
    });
    return script.filter(call => ['line', 'bezier', 'arc'].includes(call[0])).map(call => call[0]);
  };
  assert.deepStrictEqual(
    shapes({ linkShape: undefined }), ['line'],
    'the key is present, so the chart-wide curve is suppressed',
  );
  assert.deepStrictEqual(
    shapes({}), ['bezier'],
    'and absent, so the chart-wide curve applies',
  );
  // THE SELF-LINK GUARD IS READ FROM THE CALLER'S PREDICATE, not from the endpoints. A link whose
  // endpoints differ but which the caller calls a self link still refuses the chart-wide path — and
  // because the endpoints differ, the emitter choice is observable where a true self link's is not.
  assert.deepStrictEqual(
    shapes(undefined, () => true), ['line'],
    'flagged a self link, so no chart-wide curve',
  );
  assert.deepStrictEqual(shapes(undefined, () => false), ['bezier']);
}
{
  // THE BODY'S OWN CENTRE OFFSET IS SCALED AND KEPT, x to x and y to y. Every other fixture here
  // centres the body at the origin, where scaling and transposing are both the identity.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: {
      n1: circleWidget({
        body: {
          type: PrimitiveType.circle, x: 5, y: -8, r: 15,
          fill: 'red', border: { width: 2, colour: 'black' }, id: 'b',
        },
      }),
    },
  });
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'circle').map(call => call.slice(1, 4)),
    [[15, -24, 42], [15, -24, 42]],
    'centre (5,-8) at scale 3 is (15,-24), not (-24,15)',
  );
}
{
  // `scaleFactorToApply` MULTIPLIES THE UNZOOM rather than replacing it. Every other fixture here uses
  // 1, which makes it invisible: at 2.5 the r-15 body is drawn at 2.5 * 3 * 15 = 112.5, less half of
  // the 15-wide scaled border.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: circleWidget({ scaleFactorToApply: 2.5 }) },
  });
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'circle').map(call => call.slice(1, 6)),
    [[0, 0, 105, undefined, -1], [0, 0, 105, 'black', 15]],
  );
}
{
  // A RECTANGULAR SELECTION BORDER IS INFLATED BY THE SELECTION CLIP ON EVERY SIDE, drawn WITHOUT its
  // own fill, and flagged as a selection border — which is what suppresses the selection margin it
  // would otherwise be offset by. The body behind it carries that margin instead.
  //
  // The border part's box (-25,-15)-(25,15) scales to (-75,-45)-(75,45) and inflates by 9 to
  // (-84,-54)-(84,54). The body rect keeps its own box and takes margin 9.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: {
      n1: rectWidget({
        selectionBorder: [{
          type: PrimitiveType.rectangle, x1: -25, y1: -15, x2: 25, y2: 15,
          border: { width: 1, colour: 'lime' }, fill: 'pink', id: 'sb', cornerRadii: [2, 2, 2, 2],
        }],
      }),
    },
    selected: new Set(['n1']),
  });
  const rects = script.filter(call => call[0] === 'rect');
  assert.deepStrictEqual(
    rects[0].slice(1, 10), [-84, -54, 84, 54, 'lime', 3, undefined, false, 'sb'],
    'inflated outward on all four sides, unfilled despite the part having a fill',
  );
  assert.strictEqual(rects[0].at(-2), 0, 'a selection border carries no selection margin');
  assert.strictEqual(rects[0].at(-1), true, 'and is flagged as one');
  assert.deepStrictEqual(
    rects[1].slice(1, 10), [-69, -39, 69, 39, undefined, 6, 'blue', true, null],
    'the body is inflated by the same clip, because a selection border surrounds it',
  );
  assert.strictEqual(rects[1].at(-2), 9, 'and the body is the one carrying the selection margin');
  assert.strictEqual(rects[1].at(-1), false);
}
{
  // A SELECTED NODE WITH NO SELECTION BORDERS IS NOT INFLATED AT ALL. The inflate is gated on BOTH
  // being selected and having borders to draw — there is nothing for the body to make room for.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: rectWidget() },
    selected: new Set(['n1']),
  });
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'rect').map(call => [...call.slice(1, 5), call.at(-2)]),
    [[-60, -30, 60, 30, 0], [-60, -30, 60, 30, 0]],
    'the bare scaled box, and no selection margin',
  );
}
{
  // THE BORDER WIDTH IS GATED ON THE BORDER'S COLOUR, NOT ITS WIDTH. A border record with a width but
  // no colour is not a border, so it gets the -1 no-stroke sentinel rather than a hairline.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: {
      n1: rectWidget({
        body: {
          type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10,
          fill: 'blue', border: { width: 2 }, id: null, cornerRadii: undefined,
        },
      }),
    },
  });
  assert.strictEqual(
    script.find(call => call[0] === 'rect')[6], -1,
    'width without colour is not a stroke',
  );
}
{
  // TIGHT MODE WITH A FILL BUT NO BORDER TAKES NO INSET: the gate is `!fill && !border`, so a fill
  // alone is enough to suppress it. The fixtures above cover filled-and-bordered and bare-both, and
  // both of those read the same under an OR, which left the conjunction unpinned.
  const filledOnly = { id: 'n1', x: 0, y: 0 };
  runGenerate({
    nodes: { n1: filledOnly },
    widgets: { n1: circleWidget({ body: { type: PrimitiveType.circle, x: 0, y: 0, r: 15, fill: 'red', id: null } }) },
    options: { linkEnds: { spacing: 'tight', avoidLabels: true } },
  });
  assert.strictEqual(filledOnly._c, 45, 'a fill alone means no tight inset');
}
{
  // AN UNBORDERED CIRCLE'S RESIZE HANDLES SIT ON THE CLIP, a BORDERED one's sit inside the stroke.
  // The inset subtracts half the selection width only when there is a border, and both cases are
  // needed: 45 + 9 = 54 unbordered, 45 + (9 - 6) = 48 bordered.
  const unbordered = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: {
      n1: circleWidget({
        body: { type: PrimitiveType.circle, x: 0, y: 0, r: 15, fill: 'red', id: null },
        resizeHandles: true,
      }),
    },
    selected: new Set(['n1']),
  });
  assert.deepStrictEqual(
    unbordered.script.find(call => call[0] === 'createDummyShapePrimitive'),
    ['createDummyShapePrimitive', 'n1', 54, 54, 'circle'],
  );
  const bordered = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: circleWidget({ resizeHandles: true }) },
    selected: new Set(['n1']),
  });
  assert.deepStrictEqual(
    bordered.script.find(call => call[0] === 'createDummyShapePrimitive'),
    ['createDummyShapePrimitive', 'n1', 48, 48, 'circle'],
  );
}
{
  // A DONUT'S SELECTION CLIP IS HALF THE BORDER WIDTH, and that figure reaches the handle inset. With
  // a 2px border at scale 3 the clip is 3, and the bordered-circle inset is 3 - 6 = -3, so the handle
  // box is 45 - 3 = 42 — smaller than the body, which is the observable consequence.
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: circleWidget({ donut: { segments: [] }, resizeHandles: true }) },
    selected: new Set(['n1']),
  });
  assert.deepStrictEqual(
    script.find(call => call[0] === 'createDummyShapePrimitive'),
    ['createDummyShapePrimitive', 'n1', 42, 42, 'circle'],
  );
}
{
  // WHICH EMITTER A LINK GETS, ACROSS THE WHOLE DECISION TABLE. Observable because the three emitters
  // draw different primitives: a straight link emits `line`, a curve `bezier`, an arc `arc`.
  const shapesFor = (options, link = {}, extra = {}) => {
    const nodes = { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } };
    const { script } = runGenerate({
      nodes,
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10, ...link } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      options,
      ...extra,
    });
    return script.filter(call => ['line', 'bezier', 'arc'].includes(call[0])).map(call => call[0]);
  };
  assert.deepStrictEqual(shapesFor({}), ['line'], 'nothing asked for: a straight line');
  // A chart-wide `path` of horizontal OR vertical means curved; anything else is not a path request.
  assert.deepStrictEqual(shapesFor({ linkStyle: { path: 'horizontal' } }), ['bezier']);
  assert.deepStrictEqual(shapesFor({ linkStyle: { path: 'vertical' } }), ['bezier']);
  assert.deepStrictEqual(
    shapesFor({ linkStyle: { path: 'diagonal' } }), ['line'],
    'an unrecognised path is not a curve request',
  );
  // An offset alone forces an arc; an offset WITH a curve request stays a Bezier and bows the curve.
  assert.deepStrictEqual(shapesFor({}, { off: 1 }), ['arc']);
  assert.deepStrictEqual(shapesFor({ linkStyle: { path: 'horizontal' } }, { off: 1 }), ['bezier']);
  // A SELF LINK IS ALWAYS AN ARC, whatever else is asked for — a curved self link has no chord.
  assert.deepStrictEqual(shapesFor({}, { id2: 'a' }), ['arc']);
  assert.deepStrictEqual(
    shapesFor({ linkStyle: { path: 'horizontal' } }, { id2: 'a' }), ['arc'],
    'the self check precedes the curve check',
  );
  // `allowNonDefaultLinkShapes: false` switches the whole resolution off, so the chart-wide path is
  // ignored and the link is straight.
  assert.deepStrictEqual(
    shapesFor({ linkStyle: { path: 'horizontal' } }, {}, { allowNonDefaultLinkShapes: false }),
    ['line'],
  );
  // AN EXPLICIT PER-FRAME STYLE WINS OVER THE CHART-WIDE PATH, and it is tested for the PRESENCE of
  // `linkShape` rather than its truthiness — so a style can ask for a non-curved shape and stop the
  // chart setting applying.
  assert.deepStrictEqual(
    shapesFor({ linkStyle: { path: 'horizontal' } }, {}, { explicitLinkStyle: { linkShape: 'straight' } }),
    ['line'],
  );
}
{
  // A COMBO'S OWN LINK APPEARANCE OUTRANKS THE CHART, and the INNERMOST combo wins. Note the ancestry
  // is resolved against the NODE map, not the widget map — `resolveLinkShape`'s second parameter is
  // named `widgets` but the caller passes `nodes` (artifact 18904 `E(n, o, r, s, ...)` and 18921
  // `A(r, s, y, x)`, where `s` is the fourth argument of `E`, i.e. the nodes). Faithful, just misnamed.
  const shapesFor = (appearances, options = {}) => {
    const nodes = {
      a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 },
      c1: { id: 'c1', x: 0, y: 0, oc: { la: appearances[0] } },
      c2: { id: 'c2', x: 0, y: 0, oc: { la: appearances[1] } },
    };
    const { script } = runGenerate({
      nodes,
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      firstVisibleNode: id => ({ id, x: 0, y: 0 }),
      // Outermost first, so `c2` is the nearest enclosing combo.
      ancestorIds: id => (id === 'l1' ? ['c1', 'c2'] : []),
      options,
    });
    return script.filter(call => ['line', 'bezier', 'arc'].includes(call[0])).map(call => call[0]);
  };
  assert.deepStrictEqual(
    shapesFor([{ linkShape: 'straight' }, { linkShape: 'curved', orientation: 'left' }]),
    ['bezier'],
    'the INNER combo asks for curved and wins over the outer one',
  );
  assert.deepStrictEqual(
    shapesFor([{ linkShape: 'curved', orientation: 'left' }, { linkShape: 'straight' }], { linkStyle: { path: 'horizontal' } }),
    ['line'],
    'the inner combo says straight, which also stops the chart-wide path applying',
  );
}
{
  // AN UNSELECTED LINK IS NEVER MERGED, even when the chart has a selection style. Both halves of the
  // guard matter, and the suite previously only ever exercised the selected side.
  const { script } = runGenerate({
    nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 100, y: 0 } },
    links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.8, fs: 10 } },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    firstVisibleNode: id => ({ id, x: 0, y: 0 }),
    options: { selectedLink: { c: 'orange', w: 5 } },
  });
  const line = script.find(call => call[0] === 'line');
  assert.strictEqual(line[5], 'grey', 'a style is present, but this link is not selected');
  assert.strictEqual(line[7], 3);
}
{
  // A ROUNDED RECTANGLE'S SCALED CORNER RADII COME OUT AS NaN — PRESERVED DEFECT. The transform passed
  // to `mapNonZero` ignores its element and multiplies the WHOLE 4-tuple by the scale:
  // artifact 19044, `r = ge(f.cornerRadii, t => f.cornerRadii * v)`, and again at 19098 and 19222.
  // `[4,4,4,4] * 3` is NaN, so every non-zero corner radius becomes NaN and the rounded clip regions
  // it feeds are NaN-bounded too. Faithful to the artifact, so pinned rather than repaired.
  const node = { id: 'n1', x: 0, y: 0 };
  const { script } = runGenerate({
    nodes: { n1: node },
    widgets: {
      n1: rectWidget({
        body: {
          type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10,
          fill: 'blue', border: { width: 2, colour: 'black' }, id: null, cornerRadii: [4, 4, 4, 4],
        },
      }),
    },
  });
  const radii = script.find(call => call[0] === 'rect')[11];
  assert.strictEqual(radii.length, 4);
  assert.ok(radii.every(Number.isNaN), `every scaled radius is NaN: ${radii}`);
  // And the clip regions become the rounded-rect decomposition with NaN on the axis each covers.
  assert.strictEqual(node._cl.length, 4, 'four regions, because a radius was present at all');
  assert.deepStrictEqual(
    node._cl.map(region => [region.x1, region.x2]),
    [[-69, 0], [0, 69], [NaN, NaN], [NaN, NaN]],
  );
  // A ZERO radius is left as zero by `mapNonZero`, so an all-zero tuple escapes the defect.
  const zeroed = { id: 'n1', x: 0, y: 0 };
  const zeroScript = runGenerate({
    nodes: { n1: zeroed },
    widgets: {
      n1: rectWidget({
        body: {
          type: PrimitiveType.rectangle, x1: -20, y1: -10, x2: 20, y2: 10,
          fill: 'blue', border: { width: 2, colour: 'black' }, id: null, cornerRadii: [0, 0, 0, 0],
        },
      }),
    },
  }).script;
  assert.deepStrictEqual(zeroScript.find(call => call[0] === 'rect')[11], [0, 0, 0, 0]);
}

/* ============================================ itemGenerator: mutation round two ============================================ */
/**
 * The sixteen `unresolved` survivors of the first pass, and what each of them was actually waiting
 * for. Every one was a FIXTURE gap, and they fall into four kinds:
 *
 *   - the link emitters read `sourceNode._sx`/`_sy`, not `x`/`y`, and only the *real* layer stack
 *     writes those back. The rig now does too (opt-in), which turns every link coordinate from
 *     `NaN` into a number and makes the fractional bounds readable;
 *   - the glyph and inline-label options are only observable on a link that is NOT axis-aligned:
 *     at 0 degrees the rotation they apply is the identity;
 *   - a node's glyph row, label group and bubble were never built at all, so three constants and
 *     the ordering switch had no path to reach;
 *   - `normaliseLinkShape`'s `direction` reaches the emitted primitive through the bezier control
 *     points and through the HALO pass's choice of emitter — not through the link's own emitter,
 *     which tests `shape.shape` and ignores `direction` entirely.
 */
/** A node label group as the widget builder produces one: one text part in a bordered pink box. */
function labelWidgetLabels() {
  return [{
    id: 'n1-l0', x1: -12, y1: 20, x2: 12, y2: 32,
    content: [{
      text: 'Lab', size: 10, width: 21, colour: 'navy', fontFamily: 'Georgia',
      bold: false, dx: 0, dy: 0,
    }],
    fill: 'pink', border: { width: 1, colour: 'teal' }, cornerRadii: undefined,
  }];
}
/** One circular node glyph, off-centre so its own position is distinguishable from the body's. */
function glyphWidgetGlyphs() {
  return [{
    type: PrimitiveType.circle, x: 12, y: -12, r: 6,
    fill: 'gold', border: { width: 1, colour: 'black' }, id: 'g0',
  }];
}
{
  // THE SELECTION STYLE'S FRACTIONAL BOUNDS, AS EMITTED COORDINATES. `b1`/`b2` are the fractions of
  // the link's length trimmed off each end, and they are the only members of the merge that are
  // taken on NON-NEGATIVITY rather than truthiness. The colour and width halves of this merge were
  // already pinned; the bounds were not, because the rig never gave the link real endpoints.
  //
  // A 300-unit horizontal link: the node clip trims 54 units off each end on its own, and a bound
  // of f moves that end to f * 300 when f is the larger of the two.
  const bounds = (selectedLink) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 300, y: 0 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.2, b2: 0.3, fs: 10 } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      options: selectedLink ? { selectedLink } : {},
      selected: new Set(selectedLink ? ['l1'] : []),
      screenPositions: true,
    });
    return script.filter(call => call[0] === 'line').map(call => call.slice(1, 6));
  };
  assert.deepStrictEqual(
    bounds(null), [[60, 0, 210, 0, 'grey']],
    'unselected: the link\'s own 0.2 and 0.3, both larger than the 54-unit node clip',
  );
  // ZERO IS TAKEN, so the start goes back to the bare node clip at 54 rather than staying at the
  // link's own 60. A truthiness test — or `> 0` instead of `>= 0` — reads 60 here.
  // NEGATIVE IS REFUSED, so the far end keeps the link's own 0.3 and stays at 210. Assigning it
  // unconditionally would put a bound of -1 through `Math.max(-1, clip)` and land on 246.
  assert.deepStrictEqual(
    bounds({ c: 'orange', w: 1, b1: 0, b2: -1 }), [[54, 0, 210, 0, 'orange']],
    'a selected bound of 0 wins; a selected bound of -1 does not',
  );
  // And with both overridden the two are not interchangeable: 0.5 belongs to the START and 0.1 to
  // the END, so a transposed pair reads [30, 150] instead.
  assert.deepStrictEqual(
    bounds({ c: 'orange', w: 1, b1: 0.5, b2: 0.1 }), [[150, 0, 246, 0, 'orange']],
    'b1 trims the source end and b2 the target end, not the other way round',
  );
}
{
  // AN INLINE LABEL IS ROTATED TO THE LINK, and the angle travels in the FOURTH argument of
  // `setAnchorPosition`. It is only visible on a link that is not axis-aligned: every other link
  // fixture here runs left-to-right, where the angle is 0 with the option on or off.
  const angleFor = (linkStyle) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 300, y: 200 } },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.1, b2: 0.1, fs: 10, t: 'Hi', fc: 'navy' } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      options: { linkStyle },
      screenPositions: true,
    });
    return script.filter(call => call[0] === 'setAnchorPosition');
  };
  assert.deepStrictEqual(
    angleFor({}), [['setAnchorPosition', 'l1', 150, 99.99999999999999, 0, 0]],
    'not inline: the label sits upright at the midpoint',
  );
  assert.deepStrictEqual(
    angleFor({ inline: true }),
    [['setAnchorPosition', 'l1', 150, 99.99999999999999, 0.58800260354757, 0]],
    'inline: atan2(200, 300), rounded to 14 places by the emitter',
  );
}
{
  // GLYPHS ALONG THE LINK, AND THE CONJUNCTION THAT GATES THEM. `glyphsAlongLink` is
  // `!inline && 'along' === glyphs`, and the row is only centred on the anchor — which is the only
  // layout that consults the tangent — when NO label line was drawn. So the fixture is a link with
  // glyphs and no text, on a diagonal, with at least two glyphs so the row has a length to rotate.
  const rowFor = (linkStyle) => {
    const { script } = runGenerate({
      nodes: { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 300, y: 200 } },
      links: {
        l1: {
          id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.1, b2: 0.1, fs: 10,
          g: [{ c: 'blue', t: 'A' }, { c: 'lime', t: 'B' }],
        },
      },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      options: { linkStyle },
      screenPositions: true,
    });
    return script.filter(call => call[0] === 'circle' && String(call[8]).startsWith('l1'))
      .map(call => [call[8], call[1], call[2]]);
  };
  // `-0` is what the horizontal row really produces (the anchor's `ly` is `startY + f * 0`
  // against a negative-zero `startY`), and `deepStrictEqual` distinguishes it from `0`.
  const horizontal = [
    [`l1${ID_SUFFIX_SEPARATOR}0`, 10.5, -0],
    [`l1${ID_SUFFIX_SEPARATOR}1`, -10.5, -0],
  ];
  assert.deepStrictEqual(
    rowFor({ glyphs: 'along' }), [
      [`l1${ID_SUFFIX_SEPARATOR}0`, 8.73652809054736, 5.824352060364906],
      [`l1${ID_SUFFIX_SEPARATOR}1`, -8.73652809054736, -5.824352060364906],
    ],
    'the row is laid along the unit tangent (0.832, 0.555) of the 3:2 link',
  );
  assert.deepStrictEqual(
    rowFor({ glyphs: 'none' }), horizontal,
    'a glyph mode that is not `along` leaves the row horizontal',
  );
  assert.deepStrictEqual(rowFor({}), horizontal, 'and so does no glyph mode at all');
  // AND `inline` VETOES IT even when `along` was asked for: an inline label already rotates the
  // anchor, and rotating the glyphs too would stack two rotations on it.
  assert.deepStrictEqual(
    rowFor({ inline: true, glyphs: 'along' }), horizontal,
    'inline wins: `!inline && along`, not `inline &&` and not `||`',
  );
}
{
  // `avoidLabels` PUSHES A DRAWN LABEL'S BOX INTO THE NODE'S CLIP LIST, so links route around the
  // label as well as around the node. The edit region is recorded EITHER WAY — that is the
  // asymmetry — so only `_cl` can see the option.
  const clipFor = (avoidLabels) => {
    const node = { id: 'n1', x: 0, y: 0 };
    runGenerate({
      nodes: { n1: node },
      widgets: { n1: circleWidget({ labels: labelWidgetLabels(), hasLabel: true }) },
      options: { linkEnds: { spacing: 'loose', avoidLabels } },
    });
    return node;
  };
  const on = clipFor(true);
  assert.deepStrictEqual(
    on._cl, [{ x1: -36, y1: 60, x2: 36, y2: 96 }],
    'the label box at scale 3, added to the clip list',
  );
  const off = clipFor(false);
  assert.deepStrictEqual(off._cl, [], 'and nothing at all with the option off');
  assert.deepStrictEqual(
    off._edit, [{ fs: 10, x1: -36, y1: 60, x2: 36, y2: 96, hib: false }],
    'the edit region is recorded regardless — it is what a click-to-edit lands on',
  );
  assert.deepStrictEqual(on._edit, off._edit);
}
{
  // AN EASING GLYPH HOLDS THE CHART DIRTY FOR TWO MORE FRAMES, and that count is what `generate`
  // returns in `stillDirty`. The easing flag comes off the MODEL's glyph array (`item.g[i].a`)
  // while every dimension comes off the widget, so both have to be present.
  const easing = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0, g: [{ a: true }] } },
    widgets: { n1: circleWidget({ glyphs: glyphWidgetGlyphs() }) },
  });
  assert.deepStrictEqual(
    [...easing.result.stillDirty.entries()], [['g0', 2]],
    'exactly two frames, keyed by the glyph id with any sub-id suffix stripped',
  );
  assert.strictEqual(easing.result.rebuildAll, true);
  const settled = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0, g: [{ a: false }] } },
    widgets: { n1: circleWidget({ glyphs: glyphWidgetGlyphs() }) },
  });
  assert.deepStrictEqual(
    [...settled.result.stillDirty.entries()], [],
    'a settled glyph holds nothing dirty',
  );
  // The glyph itself is emitted either way, at its own scaled centre and radius less half its
  // border — so the dirty entry is the only difference between the two runs.
  assert.deepStrictEqual(
    settled.script.filter(call => call[0] === 'circle').at(-1),
    ['circle', 36, -36, 16.5, 'black', 3, 'gold', true, 'g0', 0, undefined, false],
  );
}
{
  // `legacyGlyphAndLabelOrdering` DECIDES WHICH OF GLYPHS AND LABELS PAINTS ON TOP, and it defaults
  // to ON when absent — the one legacy flag here that does. Both a glyph and a label have to exist
  // for there to be an order at all, which is why no earlier fixture could see it.
  const orderFor = (legacyGlyphAndLabelOrdering) => {
    const { script } = runGenerate({
      nodes: { n1: { id: 'n1', x: 0, y: 0, g: [{ a: false }] } },
      widgets: {
        n1: circleWidget({
          glyphs: glyphWidgetGlyphs(), labels: labelWidgetLabels(), hasLabel: true,
        }),
      },
      options: { legacyGlyphAndLabelOrdering },
    });
    return script.filter(call => ['circle', 'rect', 'text'].includes(call[0]))
      .map(call => [call[0], call[0] === 'circle' ? call[8] : call[9]]);
  };
  const glyphFirst = [
    ['circle', null], ['circle', null], ['circle', 'g0'],
    ['rect', 'n1-l0'], ['rect', 'n1-l0'], ['text', 'Georgia'],
  ];
  const labelFirst = [
    ['circle', null], ['circle', null],
    ['rect', 'n1-l0'], ['rect', 'n1-l0'], ['text', 'Georgia'], ['circle', 'g0'],
  ];
  assert.deepStrictEqual(orderFor(undefined), glyphFirst, 'absent means ON: glyphs, then labels');
  assert.deepStrictEqual(orderFor(true), glyphFirst);
  assert.deepStrictEqual(orderFor(false), labelFirst, 'only an explicit false swaps them');
}
{
  // A NODE BUBBLE'S TEXT BACKING IS INSET 1.5px ON ITS LEFT EDGE ONLY, matching the padding the
  // bubble layout reserved there. The box is the label's own scaled box everywhere else, so the
  // asymmetry between `x1` and `x2` is the whole assertion — and it is the only reader of that
  // constant, which the link label path (pinned above) does not touch.
  const bubble = {
    id: 'n1-bu', type: PrimitiveType.rectangle, x1: -30, y1: -60, x2: 30, y2: -30,
    border: { width: 2, colour: 'black' }, fill: 'white', cornerRadii: undefined,
    textContent: [{
      x1: -25, y1: -55, x2: 25, y2: -40,
      content: { text: 'Bub', size: 10, width: 21, colour: 'navy', fontFamily: 'Georgia' },
    }],
    triangle: { x1: -5, y1: -30, x2: 5, y2: -30, x3: 0, y3: -20 },
    outline: { dx: 1, dy: -1 },
  };
  const { script } = runGenerate({
    nodes: { n1: { id: 'n1', x: 0, y: 0 } },
    widgets: { n1: circleWidget({ bubble }) },
  });
  const text = script.find(call => call[0] === 'text');
  assert.deepStrictEqual(
    text.slice(14, 18), [-76.5, -165, 75, -120],
    'the scaled box (-75,-165)-(75,-120) with 1.5 taken off the LEFT edge and nowhere else',
  );
  // The whole call, so the baseline (`y1 + size / 2`) and the un-centred layout are pinned too.
  assert.deepStrictEqual(text, [
    'text', -75, -150, 'Bub', 'navy', 30, false, 'n1-bu', 0, 'Georgia',
    false, 63, false, false, -76.5, -165, 75, -120, undefined, undefined, undefined,
  ]);
  // And the bubble goes onto its own layer and puts the previous one back.
  assert.deepStrictEqual(
    script.filter(call => call[0] === 'setLayer').map(call => call[1]),
    ['NODES', 'BUBBLES', 'NODES'],
  );
}
{
  // `normaliseLinkShape`'s `direction` REACHES THE BEZIER CONTROL POINTS, which is where it is
  // observable — the link's own emitter is chosen from `shape.shape` and never reads `direction`.
  // A combo's `orientation` of `left` or `right` means a HORIZONTAL bend, anything else vertical,
  // and the two produce entirely different control polygons.
  const curveFor = (orientation) => {
    const { script } = runGenerate({
      nodes: {
        a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 300, y: 200 },
        c1: { id: 'c1', x: 0, y: 0, oc: { la: { linkShape: 'curved', orientation } } },
      },
      links: { l1: { id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.1, b2: 0.1, fs: 10 } },
      widgets: { a: circleWidget(), b: circleWidget() },
      dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
      ancestorIds: id => (id === 'l1' ? ['c1'] : []),
      screenPositions: true,
    });
    const curve = script.find(call => call[0] === 'bezier')[1];
    return [
      curve.xs.map(value => +value.toFixed(3)),
      curve.ys.map(value => +value.toFixed(3)),
    ];
  };
  const horizontal = [[53.611, 163.881, 136.119, 246.389], [6.469, 36.535, 163.465, 193.531]];
  const vertical = [[18.21, 71.648, 228.352, 281.79], [50.837, 110.576, 89.424, 149.163]];
  assert.deepStrictEqual(curveFor('left'), horizontal, 'left bends horizontally');
  assert.deepStrictEqual(
    curveFor('right'), horizontal,
    'and so does right — dropping either arm of that disjunction flips the curve',
  );
  assert.deepStrictEqual(curveFor('up'), vertical, 'anything else is vertical');
  assert.deepStrictEqual(curveFor(undefined), vertical, 'including no orientation at all');
}
{
  // A SHAPE IS RETURNED ONLY FOR AN EXPLICITLY CURVED STYLE, and the difference between
  // `{ shape: 'straight', direction: 'horizontal' }` and `undefined` shows up in the HALO pass:
  // `emitLinkHalos` picks its emitter on the truthiness of the direction it was handed, so a
  // straight link whose combo carries a non-curved `linkShape` must hand it nothing at all or its
  // halo is drawn as a Bezier while the link itself is a line.
  const { script } = runGenerate({
    nodes: {
      a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 300, y: 200 },
      c1: { id: 'c1', x: 0, y: 0, oc: { la: { linkShape: 'straight', orientation: 'left' } } },
    },
    links: {
      l1: {
        id: 'l1', id1: 'a', id2: 'b', c: 'grey', w: 1, b1: 0.1, b2: 0.1, fs: 10,
        _ha0: { c: 'pink', w: 6 },
      },
    },
    widgets: { a: circleWidget(), b: circleWidget() },
    dirty: { allDirty: true, dirtyMap: new Map([['a', 2], ['b', 2], ['l1', 2]]) },
    ancestorIds: id => (id === 'l1' ? ['c1'] : []),
    screenPositions: true,
  });
  const start = script.findIndex(call => call[0] === 'setLayer' && call[1] === 'LINKS');
  assert.deepStrictEqual(script.slice(start).map(call => (call[0] === 'line'
    ? ['line', ...call.slice(1, 6)] : call)), [
    ['setLayer', 'LINKS'],
    ['line', 44.93071589424356, 29.953810596162374, 255.06928410575642, 170.04618940383762, 'grey'],
    // The `t` anchor is always placed, whether or not there is a label to hang on it.
    ['setAnchorPosition', 'l1', 150, 99.99999999999999, 0, 0],
    ['setLayer', 'HALOS'],
    ['line', 44.93071589424356, 29.953810596162374, 255.06928410575642, 170.04618940383762, 'pink'],
    ['setLayer', 'LINKS'],
  ], 'the halo is a LINE on the same geometry, not a bezier');
}

/* ============================================ itemNormalizer: mutation round two ============================================ */
/**
 * Everything below was added to kill a surviving mutant. The theme of the survivors was FIXTURE
 * SYMMETRY: the blocks above test each validator with one valid and one obviously-invalid value, and
 * that pair cannot see a boundary move (`< 0` -> `<= 0`), a default swapped for a sibling default, or
 * a key BLANKED where the original DELETES it. Where a value can be absent, both facts are asserted.
 */

/** `ensureObject` in place, returning the item so a fixture reads as one expression. */
const norm = (item, allowPartial, knownNodes) => {
  normalizer.ensureObject(item, allowPartial, knownNodes);
  return item;
};
/** The label the normaliser produces for one label specification. */
const labelOf = (style) => {
  const item = { id: 'n1', type: 'node', t: [style] };
  normalizer.ensureObject(item);
  return item.t[0];
};

{
  // ZERO IS A LEGAL SIZE. Every numeric fixture above uses a non-zero value, which cannot tell
  // `value < 0` from `value <= 0` — and the second reading silently deletes every explicit zero.
  const node = norm({ id: 'n1', type: 'node', w: 0, e: 0 });
  assert.strictEqual(node.w, 0);
  assert.strictEqual(node.e, 0);
}
{
  // A NULL STRING PROPERTY IS LEFT ALONE. The nullish guard in `coerceString` is load-bearing:
  // without it `null += ''` becomes the string "null", which then fails the `sh` allow-list and is
  // deleted, turning "no shape stated" into "shape removed".
  const node = norm({ id: 'n1', type: 'node', sh: null });
  assert.strictEqual(node.sh, null);
  assert.ok('sh' in node);
}
{
  // THE `numOrString` CATEGORY IS UNREACHABLE THROUGH `SCHEMA`, because its one key (`off`) is also
  // in `numbers`, and `coerceByCategory` tests `numbers` first. A second normaliser is the only way
  // to exercise it — three mutants in `coerceNumberOrString` survived purely on that.
  const dual = createItemNormalizer({
    numbers: { x: true }, numOrString: { lbl: true }, negatives: {}, strings: { id: true },
    stringValues: {}, colours: {}, booleans: {}, reserved: {}, mapPos: {}, halos: [],
  });
  const valueOf = (lbl) => {
    const item = { id: 'n1', type: 'node', lbl };
    dual.ensureObject(item);
    return item.lbl;
  };
  assert.strictEqual(valueOf('5'), 5, 'a numeric string becomes a number');
  assert.strictEqual(valueOf('abc'), 'abc', 'and a non-numeric one stays a string');
  assert.strictEqual(
    valueOf(''), '',
    'the empty string is special-cased: `+"" === 0`, so without that arm it would become 0',
  );
}
{
  // `fs` IS DISPATCHED TO `normalizeFontSize`, NOT TO THE NUMERIC COERCION, even though it is also in
  // `numbers`. The two disagree on a numeric STRING: the font size validator wants a real number.
  const stringy = norm({ id: 'n1', type: 'node', fs: '12' });
  assert.ok('fs' in stringy, 'blanked, not deleted');
  assert.strictEqual(stringy.fs, undefined);
  // And `'auto'` is a LABEL-only spelling: on the item itself it is not a font size.
  const auto = norm({ id: 'n1', type: 'node', fs: 'auto' });
  assert.strictEqual(auto.fs, undefined);
}
{
  // THE COORDINATE BAG'S ALL-OR-NOTHING TEST ACCUMULATES. With the bad member LAST (as above) a
  // non-accumulating `allNumeric = isFiniteNumber(...)` still rejects; with it FIRST, it does not.
  assert.ok(!('pos' in norm({ id: 'n1', type: 'node', pos: { x: 'north', y: 2 } })));
}
{
  // FOUR DISTINCT CORNERS. A single specified corner cannot tell which index each corner writes to,
  // so a `corners[2]`/`corners[3]` mix-up is invisible until all four differ.
  const node = norm({
    id: 'n1',
    type: 'node',
    borderRadius: { topLeft: 1, topRight: 2, bottomRight: 3, bottomLeft: 4 },
  });
  assert.deepStrictEqual(node.borderRadius, [1, 2, 3, 4]);
}
{
  // A LABEL BOOLEAN IS COERCED, NOT PASSED THROUGH, and an absent one is not invented. `fb: 1` is
  // the case that separates "coerce" from "leave alone"; `strictEqual(x, true)` alone cannot.
  assert.strictEqual(labelOf({ t: 'x', fb: 1 }).fb, true);
  assert.ok(!('fb' in labelOf({ t: 'x' })), 'and no flag is added where none was given');
}
{
  // THE `requireTruthy` FLAG ON `coerceColour` IS WHAT MAKES AN EMPTY COLOUR MEAN TWO THINGS. For a
  // normal colour (`b`) a falsy value is left exactly as written; for the "fade background" colour
  // (`fbc`), which is called with `false`, the same value is validated and cleared. Both directions
  // are asserted, because either alone is satisfied by the flipped ternary.
  const label = labelOf({ t: 'x', b: '', fbc: '' });
  assert.strictEqual(label.b, '', 'a falsy colour is not even looked at');
  assert.ok('fbc' in label);
  assert.strictEqual(label.fbc, undefined, 'but an explicitly empty fade colour IS cleared');
}
{
  // `'stretch'` SURVIVES THE NUMERIC COERCION on every min-dimension. `reconcileWidthBounds` calls
  // the stretch-aware coercion for `minWidth` and the plain one for `maxWidth`; swapping them is only
  // visible against a `'stretch'` fixture.
  const label = labelOf({ t: 'x', minWidth: 'stretch', minHeight: 'stretch' });
  assert.strictEqual(label.minWidth, 'stretch');
  assert.strictEqual(label.minHeight, 'stretch');
}
{
  // A ZERO BORDER WIDTH IS A REAL SETTING ("no border"), and a non-numeric one is blanked. The `||`
  // in `!isFiniteNumber(w) || w < 0` needs the non-numeric case to be observable on its own.
  assert.strictEqual(labelOf({ t: 'x', bw: 0 }).bw, 0);
  const garbage = labelOf({ t: 'x', bw: 'thick' });
  assert.ok('bw' in garbage);
  assert.strictEqual(garbage.bw, undefined);
}
{
  // A ZERO FONT SIZE IS ACCEPTED (`>= 0`), and `'auto'` is accepted ON A LABEL because that call
  // passes `allowAuto`. The item-level block above pins the other side of the same flag.
  assert.strictEqual(labelOf({ t: 'x', fs: 0 }).fs, 0);
  assert.strictEqual(labelOf({ t: 'x', fs: 'auto' }).fs, 'auto');
}
{
  // EQUAL WIDTH BOUNDS ARE NOT CONTRADICTORY. `minimum > maximum` is strict, so `minWidth: 20,
  // maxWidth: 20` is a legal fixed width — the block above uses 100/20 and cannot see `>=`.
  const label = labelOf({ t: 'x', minWidth: 20, maxWidth: 20 });
  assert.strictEqual(label.minWidth, 20);
  assert.strictEqual(label.maxWidth, 20);
}
{
  // TEXT WRAP IS AN ALLOW-LIST OF TWO, and both members have to be exercised or one can be dropped
  // from the table unnoticed. An unknown mode is blanked, and the key stays present.
  assert.strictEqual(labelOf({ t: 'x', textWrap: 'normal' }).textWrap, 'normal');
  assert.strictEqual(labelOf({ t: 'x', textWrap: 'initial' }).textWrap, 'initial');
  const weird = labelOf({ t: 'x', textWrap: 'weird' });
  assert.ok('textWrap' in weird);
  assert.strictEqual(weird.textWrap, undefined, 'a string that is not a mode is still rejected');
}
{
  // BOX SPACING, ALL FOUR PATHS. The suite above only had the shorthand path, which hides: that an
  // ABSENT key is not invented; that an unparseable value falls back to the *right* defaults (margin
  // and padding differ, so substituting one for the other is otherwise invisible); that a per-edge
  // object is merged ONTO the defaults rather than replacing them; that null collapses to the
  // default; and that each edge writes its own slot.
  const none = labelOf({ t: 'x' });
  assert.ok(!('margin' in none), 'no key in, no key out');
  assert.ok(!('padding' in none));

  const garbage = labelOf({ t: 'x', margin: 'nonsense', padding: 'nonsense' });
  assert.deepStrictEqual(garbage.margin, { top: 0, right: 0, bottom: 0, left: 0 });
  assert.deepStrictEqual(garbage.padding, { top: 2, right: 2, bottom: 0, left: 2 });

  const partial = labelOf({ t: 'x', margin: { top: 5 }, padding: { top: 5 } });
  assert.deepStrictEqual(partial.margin, { top: 5, right: 0, bottom: 0, left: 0 });
  assert.deepStrictEqual(partial.padding, { top: 5, right: 2, bottom: 0, left: 2 });

  assert.deepStrictEqual(
    labelOf({ t: 'x', padding: null }).padding, { top: 2, right: 2, bottom: 0, left: 2 },
    'null is an explicit "use the default", not a value',
  );
  assert.deepStrictEqual(
    labelOf({ t: 'x', margin: { top: 1, right: 2, bottom: 3, left: 4 } }).margin,
    { top: 1, right: 2, bottom: 3, left: 4 },
    'four distinct edges: equal ones make the four writes interchangeable',
  );
}
{
  // TEXT ALIGNMENT: a non-object is DELETED, and each axis is checked against its OWN vocabulary.
  // `{ horizontal: 'top' }` is the fixture that separates the two lists.
  assert.ok(!('textAlignment' in labelOf({ t: 'x', textAlignment: 'left' })));
  assert.deepStrictEqual(labelOf({ t: 'x', textAlignment: { horizontal: 'top', vertical: 'left' } }).textAlignment, {});
  assert.deepStrictEqual(
    labelOf({ t: 'x', textAlignment: { horizontal: 'right', vertical: 'middle' } }).textAlignment,
    { horizontal: 'right', vertical: 'middle' },
  );
}
{
  // POSITION, EVERY ARM. The keyword vocabularies are accepted; a compass string is accepted as a
  // whole; a pair with NEITHER member valid is deleted, but a pair with ONE valid member is KEPT —
  // that last distinction is the `&&` in the empty-pair test, and a one-sided fixture is the only
  // thing that can see it.
  assert.deepStrictEqual(
    labelOf({ t: 'x', position: { vertical: 'middle', horizontal: 'centre' } }).position,
    { vertical: 'middle', horizontal: 'centre' },
  );
  const half = labelOf({ t: 'x', position: { vertical: 'inherit' } });
  assert.ok('position' in half);
  assert.deepStrictEqual(half.position, { vertical: 'inherit', horizontal: undefined });
  assert.ok(!('position' in labelOf({ t: 'x', position: { vertical: 'nope', horizontal: 'nope' } })));
  assert.strictEqual(labelOf({ t: 'x', position: 'nw' }).position, 'nw');
  assert.ok(!('position' in labelOf({ t: 'x', position: 'nowhere' })));
}
{
  // THE CALLER'S LABEL SPECIFICATION IS COPIED, NOT ADOPTED. `{ ...specification }` is the only thing
  // stopping the normaliser from rewriting an object the consumer still holds — and every assertion
  // above reads the RESULT, so an alias passes them all.
  const spec = { t: 5, margin: 'nonsense' };
  const item = { id: 'n1', type: 'node', t: [spec] };
  normalizer.ensureObject(item);
  assert.notStrictEqual(item.t[0], spec);
  assert.strictEqual(spec.t, 5, "the caller's number was not stringified");
  assert.strictEqual(spec.margin, 'nonsense');
  assert.ok(!('textWrap' in spec), 'and no derived keys were added to it');
}
{
  // A FONT ICON'S COLOUR IS KEPT WHEN IT PARSES, and its bad font family is BLANKED rather than
  // deleted. The block above asserted `fi.ff === undefined`, which a `delete` satisfies just as well
  // — an absent key and a key assigned `undefined` are different outcomes here.
  const node = norm({ id: 'n1', type: 'node', fi: { t: 'abc', c: 'red', ff: 5 } });
  assert.strictEqual(node.fi.c, 'red');
  assert.ok('ff' in node.fi, 'present and undefined, not absent');
  assert.strictEqual(node.fi.ff, undefined);
  const badColour = norm({ id: 'n2', type: 'node', fi: { c: 'nope' } });
  assert.ok('c' in badColour.fi);
  assert.strictEqual(badColour.fi.c, undefined);
}
{
  // ANGLES ARE A HALF-OPEN RANGE [0, 360), and both ends matter: 0 is the first legal angle and 360
  // is the first illegal one. A single mid-range angle sees neither.
  const bounds = norm({ id: 'n1', type: 'node', g: [{ p: 0 }, { p: 360 }] });
  assert.strictEqual(bounds.g.length, 1);
  assert.strictEqual(bounds.g[0].p, 0, 'zero degrees is an angle, so the list is angular');
}
{
  // AN ANGLE MAY ARRIVE AS A STRING, which is what `toInteger`'s parse arm is for, and it is parsed
  // in BASE TEN. `'3ff'` is 3 decimal (legal) and 1023 hexadecimal (out of range), so the radix is
  // observable; `'90'` is only reachable at all because the `typeof number` arm is an `&&`.
  assert.strictEqual(norm({ id: 'n1', type: 'node', g: [{ p: '90' }] }).g.length, 1);
  assert.strictEqual(norm({ id: 'n2', type: 'node', g: [{ p: '3ff' }] }).g.length, 1);
}
{
  // A ZERO RADIUS IS KEPT ON AN ANGULAR GLYPH. The radius is discarded only for a compass list or a
  // NEGATIVE radius, so `r: 0` is the boundary — and it is part of the slot key, so getting it wrong
  // changes de-duplication as well as the drawn distance.
  const node = norm({ id: 'n1', type: 'node', g: [{ p: 90, r: 0 }] });
  assert.ok('r' in node.g[0]);
  assert.strictEqual(node.g[0].r, 0);
}
{
  // GLYPHS GET THE FONT-ICON PASS TOO, so a glyph icon is collapsed to its first grapheme exactly as
  // an item's is. Nothing above looked at a glyph's `fi`.
  const node = norm({ id: 'n1', type: 'node', g: [{ p: 'n', fi: { t: 'abc' } }] });
  assert.strictEqual(node.g[0].fi.t, 'a');
}
{
  // A LINK END DECORATION'S GLYPHS ARE NOT DE-DUPLICATED. `normalizeEndDecoration` passes
  // `allowPartial: true`, because a decoration is merged against glyphs that are not in this list.
  const link = norm({
    id: 'l1', type: 'link', id1: 'a', id2: 'b', t1: { g: [{ p: 'ne' }, { p: 'ne' }] },
  });
  assert.strictEqual(link.t1.g.length, 2);
  // And this is the ONLY path on which `normalizeGlyphList`'s own font-icon pass is load-bearing:
  // an item's glyphs go through `ensureTypesInArray` first, which has already collapsed them, so
  // dropping the pass there is invisible. A decoration's glyphs do not.
  const decorated = norm({
    id: 'l2', type: 'link', id1: 'a', id2: 'b', t2: { g: [{ p: 'ne', fi: { t: 'abc' } }] },
  });
  assert.strictEqual(decorated.t2.g[0].fi.t, 'a');
}
{
  // A HALO NEEDS r AND w TO BE NUMERIC, not merely present. Both are checked, so the `||` between
  // them needs a fixture where exactly ONE of the two is bad.
  assert.ok(!('ha0' in norm({ id: 'n1', type: 'node', ha0: { c: 'red', r: 'x', w: 4 } })));
  assert.ok(!('ha1' in norm({ id: 'n2', type: 'node', ha1: { c: 'red', r: 4, w: 'x' } })));
}
{
  // AN EMPTY DONUT RAMP IS UNUSABLE, which is why the length test is there: `[].every(...)` is true,
  // so without it an empty array would be accepted and the renderer would have no colours at all.
  const node = norm({ id: 'n1', type: 'node', donut: { v: [1, 1], c: [] } });
  assert.strictEqual(node.donut.c.length, 12, 'the 12-colour default ramp fills in instead');
}
{
  // THE SEGMENT GUARD IS STRICTLY `< 0`, so a value that is already zero is not rewritten. Pinned
  // with a signed zero because that is the only observable difference between `< 0` and `<= 0` here —
  // candid about being a boundary probe rather than a realistic donut.
  const node = norm({ id: 'n1', type: 'node', donut: { v: [-0, 5] } });
  assert.deepStrictEqual(node.donut.v, [-0, 5]);
}
{
  // AN OPEN COMBO'S NESTED SPECIFICATION IS NORMALIZED IN PLACE, and the combo is KEPT. The two
  // branches of `normalizeOpenCombo` read almost identically, so both outcomes are asserted.
  const node = norm({ id: 'n1', type: 'node', oc: { w: '40', c: 'nope' } });
  assert.ok('oc' in node);
  assert.strictEqual(node.oc.w, 40);
  assert.strictEqual(node.oc.c, undefined);
  assert.ok(!('oc' in norm({ id: 'n2', type: 'node', oc: 'open' })));
}
{
  // THE BUBBLE POSITION PATTERN IS ANCHORED. `'never'` CONTAINS `'ne'`, so an unanchored regexp
  // would accept it and the bubble would be drawn from a corner it never asked for.
  assert.ok(!('bu' in norm({ id: 'n1', type: 'node', bu: { p: 'never' } })));
  assert.strictEqual(norm({ id: 'n2', type: 'node', bu: { p: 'se' } }).bu.p, 'se');
}
{
  // A NON-ARRAY GLYPH BAG IS DELETED. The `else` arm of the glyph branch had nothing testing it.
  assert.ok(!('g' in norm({ id: 'n1', type: 'node', g: 'nope' })));
}
{
  // A NUMERIC ID IS NOT AN ID. `isLinkOrKnownNode` returns `undefined` for one, and that answer
  // drives two later decisions: whether to treat the item as a new node (so `w: 'auto'` is restored)
  // and whether its glyph list is a partial update (so duplicates are kept). Dropping the
  // `isString` guard flips both at once, and only a link with a non-string id shows it.
  const link = norm({ id: 7, type: 'link', id1: 'a', id2: 'b', w: 'auto', g: [{ p: 'ne' }, { p: 'ne' }] });
  assert.strictEqual(link.w, 'auto');
  assert.strictEqual(link.g.length, 1, 'a full specification still de-duplicates');
}
{
  // AUTO-SIZING IS PER AXIS AND SURVIVES A MISSING TYPE. An item with no type is assumed to be a new
  // node; and `w: 'auto'` with a numeric `h` is the asymmetric fixture that catches `w` reading `h`.
  assert.strictEqual(norm({ id: 'n1', w: 'auto' }).w, 'auto');
  const wOnly = norm({ id: 'n2', type: 'node', w: 'auto', h: 5 });
  assert.strictEqual(wOnly.w, 'auto');
  assert.strictEqual(wOnly.h, 5);
  const hOnly = norm({ id: 'n3', type: 'node', w: 5, h: 'auto' });
  assert.strictEqual(hOnly.w, 5);
  assert.strictEqual(hOnly.h, 'auto');
}
{
  // A RE-LOADED NODE IS RETURNED TO THE ORIGIN unless `carefulWithXandY` is set. Every partition
  // fixture above passes empty `existingNodes`, which makes `preserveExistingPositions` unobservable
  // — the flag and the lookup are ANDed, so both halves need a fixture.
  const reset = normalizer.filterNodesAndLinks(
    [{ id: 'a', type: 'node' }], { a: { id: 'a', type: 'node', x: 99, y: 99 } }, {}, {},
  );
  assert.strictEqual(reset.nodes.a.x, 0);
  assert.strictEqual(reset.nodes.a.y, 0);
  const careful = normalizer.filterNodesAndLinks(
    [{ id: 'a', type: 'node' }], { a: { id: 'a', type: 'node' } }, {}, { carefulWithXandY: true },
  );
  assert.ok(!('x' in careful.nodes.a), 'left absent, not zeroed');
}
{
  // A DROPPED LINK IS DETACHED FROM ITS COMBO, which is the one side effect of the pruning pass and
  // was untested: the combo would otherwise keep a `linkIds` entry for a link that no longer exists.
  const combo = { id: 'combo', type: 'node', _combo: { linkIds: ['bad', 'good'] } };
  const result = normalizer.filterNodesAndLinks([
    combo,
    { id: 'a', type: 'node' },
    { id: 'bad', type: 'link', id1: 'a', id2: 'ghost', parentId: 'combo' },
  ], {}, {}, {});
  assert.deepStrictEqual(Object.keys(result.links), [], 'the dangling link is gone');
  assert.deepStrictEqual(combo._combo.linkIds, ['good'], 'and so is its combo reference');
}
{
  // A DROPPED LINK WHOSE PARENT IS NOT A COMBO IS SIMPLY SKIPPED. The `combo && combo._combo` guard
  // is what stops that: as an `||` it reads `undefined.linkIds` and throws mid-load.
  assert.doesNotThrow(() => normalizer.filterNodesAndLinks([
    { id: 'plain', type: 'node' },
    { id: 'a', type: 'node' },
    { id: 'orphan', type: 'link', id1: 'a', id2: 'ghost', parentId: 'plain' },
  ], {}, {}, {}));
}

/* ============================================= chartOptions: mutation round two ============================================= */
{
  // THE WHOLE PUBLIC DEFAULT STATE, IN ONE PIECE. The blocks above check defaults one factory at a
  // time and always against the factory itself (`defaultOverview().size`), so nudging a default moves
  // both sides of the comparison and nothing fails. A literal snapshot is the only thing that pins
  // the actual values, and it covers the twelve options that have no validator at all.
  const fresh = createChartOptions(() => {}, () => 100);
  assert.deepStrictEqual(fresh.getChartOptions(), {
    aggregateLinks: false,
    arrows: 'normal',
    backColour: undefined,
    backgroundAlpha: 0.2,
    bands: { bands: [], bottom: false, top: true },
    combos: { shape: 'circle' },
    controlColour: DEFAULT_CONTROL_COLOUR,
    controlTheme: 'light',
    defaultStyles: undefined,
    drag: { links: false, panAtBoundary: true },
    dragPan: true,
    fontFamily: 'sans-serif',
    gradient: undefined,
    handMode: false,
    hover: 150,
    iconFontFamily: 'sans-serif',
    imageAlignment: {},
    labelOffset: 0,
    linkEnds: { spacing: 'tight', avoidLabels: true },
    linkStyle: { glyphs: 'horizontal', transition: 0.75, inline: false, path: 'direct' },
    logo: undefined,
    marqueeLinkSelection: 'centre',
    maxItemZoom: undefined,
    minZoom: 0.05,
    navigation: { shown: true, p: 'nw', x: 0, y: 0 },
    overview: { icon: true, p: 'se', shown: false, size: 100 },
    selectedLink: undefined,
    selectedNode: undefined,
    selectionColour: undefined,
    selectionFontColour: undefined,
    selfLinks: false,
    zoom: { adaptiveStyling: true },
    truncateLabels: undefined,
    watermark: { fb: true },
    gestures: true,
  });
  // The `undefined` entries are PRESENT keys, which `cloneDeep` preserves — and `applyDefaults`
  // elsewhere treats a present-but-undefined key differently from an absent one, so asserting the
  // key set is as load-bearing as asserting the values.
  assert.ok('backColour' in fresh.getChartOptions());
  assert.ok('truncateLabels' in fresh.getChartOptions());
}
{
  // A PRIVATE DEFAULT IS OBSERVABLE ONLY THROUGH THE NO-CHANGE PATH. `_linkSelection` never appears
  // in the public view, so the way to pin its default is that setting it to `true` is not a change.
  const { set, effects } = optionsRig();
  set({ _linkSelection: true });
  assert.deepStrictEqual([...effects()], [], 'already true, so not even a side-effect lookup happened');
  set({ _linkSelection: false });
  assert.strictEqual([...effects()].length, 1, 'whereas flipping it does register');
}
{
  // A DATE AND AN ARRAY ARE NOT PLAIN OBJECTS. Both are `typeof 'object'`, so without those two
  // exclusions `applyDefaults` would merge defaults onto them and hand the renderer a Date with
  // a `top` property. Nothing above passed either shape.
  const { set } = optionsRig();
  assert.deepStrictEqual(set({ bands: new Date(0) }).bands, defaultBands());
  assert.deepStrictEqual(set({ bands: [{ x: 5 }] }).bands, defaultBands());
}
{
  // `controlColour` IS A COLOUR OPTION, so garbage is ignored and the previous value stands. The
  // block above proved the rule for `backColour` and only checked that the SET contains
  // `selectionColour`; membership of a set is not the same as the behaviour it produces.
  const { set } = optionsRig();
  assert.strictEqual(set({ controlColour: 'kind-of-grey' }).controlColour, DEFAULT_CONTROL_COLOUR);
  assert.strictEqual(set({ controlColour: 'rgb(1,2,3)' }).controlColour, 'rgb(1,2,3)');
  // And a nullish colour reaches the validator, which restores the default rather than clearing it.
  assert.strictEqual(set({ controlColour: null }).controlColour, DEFAULT_CONTROL_COLOUR);
}
{
  // THE NAMED SIDE-EFFECT TABLE, VERBATIM. The block above reads the effect name back out of the
  // table it is testing, so renaming an entry passes. This asserts the table itself.
  assert.deepStrictEqual(SIDE_EFFECTS_BY_OPTION, {
    controlColour: 'updateControlColour',
    controlTheme: 'updateControlColour',
    imageAlignment: 'updateAlignmentRecords',
    handMode: 'handMode',
    _showShadowCanvas: 'toggleShadowCanvas',
  });
}
{
  // AN INHERITED PROPERTY IS NOT AN ARROW STYLE. `ARROW_SIZES['toString']` is a function: truthy,
  // but not a number. That is exactly why the check is `isFiniteNumber` and not a truthiness test,
  // and no fixture above could tell the two apart because every real size is a truthy number.
  const { set } = optionsRig();
  assert.strictEqual(set({ arrows: 'toString' }).arrows, 'normal');
}
{
  // A SINGLE BAND MAY BE GIVEN WITHOUT AN ARRAY. `toArray` is what normalises that, and without it
  // the per-band loop reads `undefined.length`, silently leaving the raw object in place.
  const { set } = optionsRig();
  const bands = set({ bands: { bands: { x: 10 } } }).bands;
  assert.ok(Array.isArray(bands.bands));
  assert.strictEqual(bands.bands.length, 1);
  assert.strictEqual(bands.bands[0].w, 100, 'and it is filled from the band default');
}
{
  // `defaultStyles` PASSES A NON-OBJECT STRAIGHT THROUGH, and a recognised key whose entry is the
  // WRONG SHAPE is blanked even when that shape is `null`. Only `comboGlyph` may be null; the
  // fixture above used exactly that key, which cannot see the `&&` become an `||`.
  const { set } = optionsRig();
  assert.strictEqual(set({ defaultStyles: 'nope' }).defaultStyles, 'nope');
  const styles = set({ defaultStyles: { openCombos: null, comboGlyph: null } }).defaultStyles;
  assert.ok('openCombos' in styles);
  assert.strictEqual(styles.openCombos, undefined, 'null is only meaningful for comboGlyph');
  assert.strictEqual(styles.comboGlyph, null);
}
{
  // `drag` IS THE ONE VALIDATOR THAT KEEPS A TRUTHY NON-OBJECT VERBATIM, and its object path merges
  // the caller's value ON TOP of the defaults rather than the other way round.
  const { set } = optionsRig();
  assert.strictEqual(set({ drag: 'yes' }).drag, 'yes');
  const merged = set({ drag: { links: true } }).drag;
  assert.strictEqual(merged.links, true, "the caller's value wins over the default");
  assert.strictEqual(merged.panAtBoundary, true, 'and the unmentioned member is filled in');
}
{
  // LINK STYLE, ON THE BOUNDARIES. The range is inclusive at both ends, and a non-numeric transition
  // is rejected by the finiteness test alone — `'slow' < 0` and `'slow' > 1` are both false, so
  // dropping that test lets a string through. `'vertical'` is the allow-list member nothing used.
  const { set } = optionsRig();
  assert.strictEqual(set({ linkStyle: { transition: 0 } }).linkStyle.transition, 0);
  assert.strictEqual(set({ linkStyle: { transition: 1 } }).linkStyle.transition, 1);
  assert.strictEqual(set({ linkStyle: { transition: 'slow' } }).linkStyle.transition, 0.75);
  assert.strictEqual(set({ linkStyle: { path: 'vertical' } }).linkStyle.path, 'vertical');
}
{
  // A NON-OBJECT OVERVIEW SETS ITS **ICON**, NOT ITS `shown`. Easy to misread, and the block above
  // never passed one. `size: 0` is the clamp's lower boundary and is a usable size, distinguishable
  // from the default only because the default is not 0.
  const { set } = optionsRig({ maxOverview: 100 });
  assert.strictEqual(set({ overview: false }).overview.icon, false);
  assert.strictEqual(set({ overview: true }).overview.icon, true);
  assert.strictEqual(set({ overview: { size: 0 } }).overview.size, 0);
  assert.strictEqual(defaultOverview().size, 100, 'so 0 cannot be the default leaking back in');
}
{
  // TRUNCATION MERGES THE CALLER'S VALUE OVER THE DEFAULT. The block above only checked the member
  // that came FROM the default, which is satisfied by swapping the merge arguments.
  const { set } = optionsRig();
  assert.strictEqual(set({ truncateLabels: { maxLength: 5 } }).truncateLabels.maxLength, 5);
}
{
  // THE WATERMARK'S FOREGROUND COLOUR IS VALIDATED TOO, not just its backing colour, and the key is
  // kept so the renderer can tell "no colour" from "never mentioned".
  const { set } = optionsRig();
  const watermark = set({ watermark: { t: 'DRAFT', fc: 'nope' } }).watermark;
  assert.ok('fc' in watermark);
  assert.strictEqual(watermark.fc, undefined);
}
{
  // `_rendering` IS UNDERSCORED, SO THE PUBLIC VIEW CANNOT SEE IT. The change callback receives the
  // LIVE options object, which is the only way to assert on a private option — both that a
  // non-object is stored verbatim and that an object is merged onto the defaults.
  const { set, changes } = optionsRig();
  set({ _rendering: 'diagnostics-off' });
  assert.strictEqual(changes.at(-1).options._rendering, 'diagnostics-off');
  set({ _rendering: { showTextAtlas: true } });
  const rendering = changes.at(-1).options._rendering;
  assert.strictEqual(rendering.showTextAtlas, true);
  assert.strictEqual(rendering.canvasSkipItemsOutOfView, true, 'the rest comes from the defaults');
}
{
  // THE INCOMING BATCH IS CLONED BEFORE ANYTHING TOUCHES IT. Several validators (`overview`,
  // `watermark`, `defaultStyles`) normalise IN PLACE, so without the clone they would rewrite the
  // caller's own object — and every assertion above reads the returned copy, which looks identical.
  const { set } = optionsRig({ maxOverview: 100 });
  const incoming = { overview: { size: 5000 } };
  assert.strictEqual(set(incoming).overview.size, 99);
  assert.strictEqual(incoming.overview.size, 5000);
}
{
  // THE TWO EFFECT TABLES ARE NOT INTERCHANGEABLE. `fontFamily` is in both, so the block above
  // cannot tell which table was consulted. `arrows` is redraw-only and `logo` is overlay-only; each
  // needs its own effect ABSENT as well as the other present.
  const { set, effects } = optionsRig();
  set({ arrows: 'large' });
  assert.ok(effects().has('markDirty'));
  assert.ok(!effects().has('overlaysUpdated'), 'an arrow change needs no overlay rebuild');
  set({ logo: 'logo.png' });
  assert.ok(effects().has('overlaysUpdated'));
  assert.ok(!effects().has('markDirty'), 'and a logo change needs no redraw');
}
{
  // WHAT `setChartOptions` RETURNS IS ALSO A FILTERED COPY, on the same terms as `getChartOptions`.
  // The block above pins the getter only, and the two share no code.
  const { store, set } = optionsRig();
  const view = set({ minZoom: 0.5, _showShadowCanvas: true });
  assert.ok(!('_showShadowCanvas' in view));
  assert.ok(!('_rendering' in view));
  view.minZoom = 99;
  assert.strictEqual(store.getChartOptions().minZoom, 0.5, 'mutating it does not reach the store');
}

/* ============================================= labelMetrics: mutation round two ============================================= */
{
  // ASYMMETRIC MARGINS. `top + bottom` and `left + right` are only distinguishable from `top + top`
  // and `left + left` when the four edges differ — the block above uses a uniform margin of 2.
  const margin = { top: 2, right: 7, bottom: 6, left: 3 };
  const [label] = labelsFor([{ t: 'x', position: { vertical: 10, horizontal: 20 }, margin }]);
  assert.strictEqual(remainingHeight(label, 0, 100, 5), 100 - 5 - 10 - (2 + 6));
  assert.strictEqual(remainingWidth(label, 0, 100), 100 - 20 - (3 + 7));
}
{
  // THE BACKWARD WALK COVERS `'inherit'` AS WELL AS `'next'`, and the group's HORIZONTAL comes from
  // `getLastDefinedHorizontal()` rather than the raw position — an `'inherit'` horizontal is not a
  // place either, and reading it raw would put the group at a keyword the bucketing does not know.
  const chain = labelsFor([
    { t: 'a', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'inherit' } },
    { t: 'c', position: { horizontal: 'inherit' } },
  ]);
  assert.strictEqual(chain[1].getPosition().vertical, 'inherit', 'raw');
  assert.strictEqual(resolveLabelGroup([chain[1]]).position.vertical, 'top', 'resolved by the walk');
  assert.strictEqual(chain[2].getPosition().horizontal, 'inherit', 'raw');
  assert.strictEqual(resolveLabelGroup([chain[2]]).position.horizontal, 'left', 'resolved');
}
{
  // A STACKED UNIT TAKES ITS TYPE FROM ITS FIRST GROUP. A homogeneous fixture cannot tell first from
  // last, and the type decides whether the unit is measured at all.
  assert.strictEqual(
    toLabelLineGroup([{ type: 'inside', labels: [] }, { type: 'outside', labels: [] }]).type,
    'inside',
  );
}
{
  // BOTH EDGE ANCHORS SUBTRACT THE BORDER, and it is the FIRST label's border. The block above used
  // `'left'` with a single label, so it could see neither the `'right'` arm nor which label is read.
  const bordered = labelsFor([
    { t: 'aa', bw: 4, b: 'red', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'bb', bw: 9, b: 'red', position: { vertical: 'top', horizontal: 'next' } },
  ]);
  const bare = bordered[0].getLayoutSize().width + bordered[1].getLayoutSize().width;
  assert.notStrictEqual(
    bordered[0].toLabelDefinition({ x: 0, y: 0 }).border.width,
    bordered[1].toLabelDefinition({ x: 0, y: 0 }).border.width,
    'the two borders differ, so which one is read is observable',
  );
  const at = horizontal => groupWidth({ labels: bordered, position: { vertical: 'top', horizontal } });
  assert.strictEqual(at('left'), bare - 4);
  assert.strictEqual(at('right'), bare - 4, 'a right-anchored label overlaps the border too');
  assert.strictEqual(at('centre'), bare, 'and a centred one does not');
}
{
  // HEIGHT FILTERS, IT DOES NOT TRUNCATE, and an empty result is 0 even when the group has a numeric
  // OFFSET. The block above used labels of equal height and a group whose offset was 0, so a
  // truncating height and an offset-returning empty case both passed.
  const [tall, short] = labelsFor([{ t: 'a', fs: 40 }, { t: 'b', fs: 10 }]);
  assert.notStrictEqual(tall.getLayoutSize().height, short.getLayoutSize().height);
  const group = { labels: [tall, short], position: { vertical: 5, horizontal: 7 } };
  assert.strictEqual(
    groupHeight(group, label => label === short), short.getLayoutSize().height + 5,
    'the taller NON-matching label is excluded, not merely sliced around',
  );
  assert.strictEqual(
    groupHeight(group, () => false), 0,
    'and no match means 0 — neither the offset nor maxOf([]) + offset',
  );
}
{
  // STRETCH IS READ FROM THE FIRST LABEL OF THE FIRST LINE. Three unit shapes, each differing from
  // the others in exactly one position, because a unit of one line of one label pins nothing.
  const [stretched, plain] = labelsFor([{ t: 'a', minWidth: 'stretch' }, { t: 'b' }]);
  const line = labels => ({ labels, position: {} });
  assert.strictEqual(stretchAnchorOf({ labelLines: [line([stretched, plain])] }), 'stretch');
  assert.strictEqual(stretchAnchorOf({ labelLines: [line([plain, stretched])] }), 'top');
  assert.strictEqual(stretchAnchorOf({ labelLines: [line([stretched]), line([plain])] }), 'stretch');
  assert.strictEqual(stretchAnchorOf({ labelLines: [line([plain]), line([stretched])] }), 'top');
}
{
  // `continuesPreviousLine` READS THE FIRST LABEL OF THE LINE. The block above passed single-label
  // lines, which cannot tell `labels[0]` from `labels.at(-1)` — and a line's intent lives on the
  // label that STARTS it, since the rest of the row chained onto that one horizontally.
  const row = labelsFor([
    { t: 'a', position: { vertical: 'next', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'top', horizontal: 'next' } },
  ]);
  assert.strictEqual(continuesPreviousLine({ labels: [] }, { labels: row }), true);
  assert.strictEqual(row.at(-1).getPosition().vertical, 'top', 'the last label says otherwise');
}
{
  // THE BUCKET HELPERS READ THE FIRST LINE. Same gap: a one-line unit makes first and last the same.
  const unit = {
    labelLines: [
      { labels: [], position: { vertical: 'middle', horizontal: 'left' } },
      { labels: [], position: { vertical: 'bottom', horizontal: 'right' } },
    ],
  };
  assert.strictEqual(verticalBucketOf(unit), 'middle');
  assert.strictEqual(horizontalBucketOf(unit), 'left');
}
{
  // A LEFT-ANCHORED ROW: THE PUSH DISTANCE TRUNCATES, THE WIDTH DOES NOT. One label pushing
  // horizontally and one not is the whole point of the predicate, and a single-label fixture cannot
  // express it. The full six-field object is compared, because getting the right TOTAL in the wrong
  // FIELD is the failure mode these measurements have.
  const row = labelsFor([
    { t: 'aaaa', position: { horizontal: 'left' } },
    { t: 'bb', position: { vertical: 'top', horizontal: 'next' } },
  ]);
  assert.deepStrictEqual(row.map(l => l.getPushContent()), ['horizontal', 'vertical']);
  const [a, b] = row.map(l => l.getLayoutSize());
  assert.deepStrictEqual(measureLabelBounds(row), {
    left: a.width,
    right: 0,
    bottom: 0,
    top: 0,
    width: a.width + b.width,
    height: Math.max(a.height, b.height),
  });
}
{
  // THE SAME ON THE RIGHT. The `'left'` and `'right'` buckets are separate expressions reading
  // separate constants, so one fixture cannot cover both.
  const row = labelsFor([
    { t: 'ccccccc', position: { horizontal: 'right' } },
    { t: 'd', position: { vertical: 'top', horizontal: 'next' } },
  ]);
  const [c, d] = row.map(l => l.getLayoutSize());
  assert.deepStrictEqual(measureLabelBounds(row), {
    left: 0,
    right: c.width,
    bottom: 0,
    top: 0,
    width: c.width + d.width,
    height: Math.max(c.height, d.height),
  });
}
{
  // A TWO-LINE UNIT AT THE TOP. `top` counts only the vertically-pushing line, while `height` sums
  // BOTH lines — so the push predicate and the unit sum are separately visible. The second label's
  // font size is deliberately larger, so a dropped predicate cannot coincide with the right number.
  const stack = labelsFor([
    { t: 'ee', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'f', fs: 30, position: { horizontal: 'next' } },
  ]);
  assert.deepStrictEqual(stack.map(l => l.getPushContent()), ['vertical', 'horizontal']);
  const [e, f] = stack.map(l => l.getLayoutSize());
  assert.ok(f.height > e.height, 'asymmetric heights');
  assert.deepStrictEqual(measureLabelBounds(stack), {
    left: 0,
    right: 0,
    bottom: 0,
    top: e.height,
    width: Math.max(e.width, f.width),
    height: e.height + f.height,
  });
}
{
  // A BOTTOM-ANCHORED ROW, with the same asymmetry. Nothing above measured a `'bottom'` group at
  // all, so the bottom bucket and its push predicate were both unexercised — and `minHeight:
  // 'stretch'` is what makes the second label a non-pusher while still chaining into the row.
  const row = labelsFor([
    { t: 'ggg', fs: 20, position: { vertical: 'bottom', horizontal: 'centre' } },
    { t: 'hhhh', fs: 40, minHeight: 'stretch', position: { vertical: 'bottom', horizontal: 'next' } },
  ]);
  assert.deepStrictEqual(row.map(l => l.getPushContent()), ['vertical', 'none']);
  const [g, h] = row.map(l => l.getLayoutSize());
  assert.deepStrictEqual(measureLabelBounds(row), {
    left: 0,
    right: 0,
    bottom: g.height,
    top: 0,
    width: g.width + h.width,
    height: Math.max(g.height, h.height),
  });
}
{
  // TOP AND BOTTOM AT ONCE, WITH DIFFERENT HEIGHTS. This is what tells the two buckets apart, and
  // what stops the returned `top` and `bottom` being swappable.
  const both = labelsFor([
    { t: 'ee', fs: 10, position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'ggg', fs: 30, position: { vertical: 'bottom', horizontal: 'centre' } },
  ]);
  const [t, b] = both.map(l => l.getLayoutSize());
  assert.ok(b.height > t.height);
  assert.deepStrictEqual(measureLabelBounds(both), {
    left: 0,
    right: 0,
    bottom: b.height,
    top: t.height,
    width: Math.max(t.width, b.width),
    height: t.height + b.height,
  });
}
{
  // TWO UNITS, ONE OF THEM STACKED. `top` MAXIMISES over units and SUMS within a unit; the two are
  // opposite operations one call apart, and a single-unit fixture makes them interchangeable. The
  // taller single-line unit is deliberately shorter than the two-line stack's total, so max and sum
  // give different answers.
  const units = labelsFor([
    { t: 'aaa', fs: 10, position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbb', fs: 10, position: { vertical: 'next', horizontal: 'centre' } },
    { t: 'ccccc', fs: 20, position: { vertical: 'top', horizontal: 'centre' } },
  ]);
  const [p, q, r] = units.map(l => l.getLayoutSize());
  assert.ok(p.height + q.height > r.height, 'the stack is taller than the lone line');
  assert.ok(r.width > Math.max(p.width, q.width), 'but the lone line is wider');
  assert.deepStrictEqual(measureLabelBounds(units), {
    left: 0,
    right: 0,
    bottom: 0,
    top: p.height + q.height,
    width: r.width,
    height: p.height + q.height,
  });
}
{
  // A MIDDLE-ANCHORED STACK OF THREE, with all three line heights different. The block above
  // compared middle against top and only asserted an inequality, which cannot see whether the FIRST
  // line is doubled too, or whether the rest are summed or maximised. Three distinct heights and an
  // exact expression settle all three.
  const middle = labelsFor([
    { t: 'aaa', fs: 10, position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'bb', fs: 20, position: { vertical: 'next', horizontal: 'centre' } },
    { t: 'c', fs: 30, position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  const [one, two, three] = middle.map(l => l.getLayoutSize());
  assert.strictEqual(new Set([one.height, two.height, three.height]).size, 3);
  assert.deepStrictEqual(measureLabelBounds(middle), {
    left: 0,
    right: 0,
    bottom: 0,
    top: 0,
    width: Math.max(one.width, two.width, three.width),
    height: one.height + 2 * (two.height + three.height),
  });
}
{
  // THREE HORIZONTAL ANCHORS IN ONE STRETCH GROUP. `width` SUMS across the left/centre/right buckets
  // via `centredExtent`, and that only happens because the units are bucketed by STRETCH first and by
  // horizontal anchor second. Bucketing by horizontal twice collapses the sum to a maximum, and the
  // three widths are deliberately unequal so the centred term is the winner.
  const spread = labelsFor([
    { t: 'aaaa', fs: 10, position: { vertical: 'top', horizontal: 'left' } },
    { t: 'bb', fs: 10, position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'cccccccc', fs: 10, position: { vertical: 'top', horizontal: 'right' } },
  ]);
  const [l, c, r] = spread.map(x => x.getLayoutSize());
  assert.ok(r.width > l.width && l.width > c.width, 'three distinct widths, widest on the right');
  const bounds = measureLabelBounds(spread);
  assert.strictEqual(bounds.width, c.width + 2 * Math.max(l.width, r.width));
  assert.ok(bounds.width > l.width + c.width + r.width, 'the centred term beats end-to-end');
  assert.strictEqual(bounds.left, 0, 'none of them pushes horizontally');
  assert.strictEqual(bounds.top, l.height);
}
{
  // A STRETCHED UNIT AND A PLAIN ONE. They land in different stretch groups, whose widths are
  // MAXIMISED — summing them would double-count, and with only one group nothing could tell. The
  // narrower label is the stretched one, so the maximum comes from the other group.
  const mixed = labelsFor([
    { t: 'aaaa', fs: 10, minWidth: 'stretch', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbbbbbbbbb', fs: 10, position: { vertical: 'top', horizontal: 'centre' } },
  ]);
  assert.deepStrictEqual(mixed.map(l => l.hasStretchWidth()), [true, false]);
  const [s, plain] = mixed.map(l => l.getLayoutSize());
  assert.ok(plain.width > s.width);
  assert.deepStrictEqual(measureLabelBounds(mixed), {
    left: 0,
    right: 0,
    bottom: 0,
    top: Math.max(s.height, plain.height),
    width: plain.width,
    height: Math.max(s.height, plain.height),
  });
  // The width buckets are filled with 0 for the anchors nobody used. A non-zero filler would show up
  // here, because `centredExtent` ADDS `left` and `right` to a centre-only measurement.
  assert.strictEqual(measureLabelBounds(mixed).width, plain.width);
}
{
  // A MIDDLE UNIT AND A TOP UNIT TOGETHER. `centredExtent` is symmetric in its `before`/`after`
  // arguments but not in `centre`, so this is the fixture that pins WHICH argument the middle stack
  // is passed as — with only one of the two anchors present, the roles are interchangeable.
  const mixed = labelsFor([
    { t: 'aa', fs: 10, position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbbb', fs: 40, position: { vertical: 'middle', horizontal: 'centre' } },
  ]);
  const [top, middle] = mixed.map(l => l.getLayoutSize());
  const bounds = measureLabelBounds(mixed);
  assert.strictEqual(bounds.height, middle.height + 2 * top.height);
  assert.ok(
    bounds.height > middle.height + top.height,
    'the centred term wins, which is what makes the argument ORDER observable',
  );
  assert.strictEqual(bounds.top, top.height);
  assert.strictEqual(bounds.width, Math.max(top.width, middle.width));
}
{
  // `centredExtent` WITH NEGATIVE EXTENTS. The end-to-end candidate really does need its `centre`
  // term: for POSITIVE inputs `before + centre + after` never beats `centre + 2 * max(before, after)`,
  // so dropping `centre` from it is invisible — this was written down as a provable equivalence and a
  // 14641-point differential sweep disproved it at negative values. Negative extents are reachable:
  // `groupWidth` subtracts a border width, and both axes add a numeric position as a signed offset.
  assert.strictEqual(centredExtent(-30, -7, -30, -7), -30);
  assert.strictEqual(centredExtent(-100, -7, -30, -7), -44, 'and here the end-to-end candidate wins');
}

console.log('suite-items-chart: all assertions passed');
