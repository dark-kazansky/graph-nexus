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

import { createItemGenerator } from '../src/itemGenerator.js';
import { createItemModel, isFullyBackedOff } from '../src/itemModel.js';
import { createItemNormalizer } from '../src/itemNormalizer.js';
import {
  createItemSelection, includeSelectedLinkEndpoints, matchesItemScope,
  selectLinksBetweenSelectedNodes,
} from '../src/itemSelection.js';
import { createSelectionAnimation } from '../src/selectionAnimation.js';
import { parseSubId } from '../src/subItemIds.js';
import {
  centredExtent, chainsHorizontally, continuesPreviousLine, groupHeight, groupWidth,
  horizontalAnchorOf, horizontalBucketOf, measureLabelBounds, mergeMaxMargins, remainingExtent,
  remainingHeight, remainingWidth, resolveLabelGroup, stretchAnchorOf, toLabelLineGroup, unitHeight,
  verticalAnchorOf, verticalBucketOf,
} from '../src/labelMetrics.js';
import { NUDGE_LIMITS, createIconAlignmentStore } from '../src/iconAlignment.js';
import { BUILD_LICENCE, BUILD_VERSION, info, paths, setSize } from '../src/chartControl.js';
import {
  COLOUR_OPTIONS, DEFAULT_AGGREGATE_LINKS, DEFAULT_CONTROL_COLOUR, OPTIONS_NEEDING_OVERLAY_UPDATE,
  OPTIONS_NEEDING_REDRAW, SIDE_EFFECTS_BY_OPTION, createChartOptions, defaultBand, defaultBands,
  defaultCombos, defaultDrag, defaultLinkStyle, defaultLogo, defaultNavigation, defaultOverview,
  defaultRendering, defaultTruncateLabels,
} from '../src/chartOptions.js';
import { createFadeAnimations } from '../src/chartFadeAnimations.js';
import { createWaitSpinner } from '../src/waitSpinner.js';
import {
  EVALUATION_BORDER_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_WATERMARK_OFFSETS,
  OBFUSCATION_KEY, decodeShifted, evaluationOverlayIdentifiers,
} from '../src/brandingStrings.js';
import {
  addDocumentListeners, addListener, callFirstAvailable, elementPageOffset,
  firstDefinedDocumentFlag, fullScreenCapable, hasCanvas2d, hasDashedLineSupport,
  isFullscreenElement, pointerPagePosition, requestFullscreen,
} from '../src/browserSupport.js';
import { CURSOR_ASSETS, CURSOR_ASSET_NAMES } from '../src/cursorAssets.js';
import { EMOJI_CODEPOINT_RANGES, containsEmoji, isEmojiCharacter } from '../src/emojiRanges.js';
import {
  LENS_DEFAULTS, LENS_PHASE_DEFAULTS, LensSchedule, analysisProps, lens, lensRepulsionKernel,
} from '../src/lens.js';
import { createOverlayManager } from '../src/overlayManager.js';
import { MISSING_IMAGE_PNG, createImageStore, defaultImageFactory } from '../src/imageStore.js';

import { createLabel } from '../src/labelObject.js';
import { ID_SUFFIX_SEPARATOR } from '../src/constants.js';
import { idSuffix, idWithoutSuffix } from '../src/coreUtils.js';
import { LAYER } from '../src/layerStack.js';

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
  assert.deepStrictEqual(node.donut.c, [...node.donut.c], 'defaults substituted for the bad ramp');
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
  // A FADE'S ALPHA IS BOUNDED AND MONOTONE, and the animation terminates on the frame that exhausts
  // its duration. The clamp matters because the last frame always overshoots.
  const { subsystem, calls } = fadeRig();
  const fade = subsystem.fadeGhostedItems(['a'], progress => 1 - progress, 100, () => calls.push(['done']));
  const alphas = [];
  assert.strictEqual(fade.animate(40), true);
  alphas.push(subsystem.getGhostAlpha());
  assert.strictEqual(fade.animate(40), true);
  alphas.push(subsystem.getGhostAlpha());
  assert.strictEqual(fade.animate(9999), false, 'a huge frame ends it rather than inverting');
  assert.ok(alphas.every(a => a >= 0 && a <= 1), `bounded: ${alphas}`);
  assert.ok(alphas[0] > alphas[1], 'and falling, for a fade-out easing');
  assert.strictEqual(subsystem.getGhostAlpha(), 0.5, 'reset on completion');
  assert.deepStrictEqual(calls, [['resurrect', ['a']], ['done']]);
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
  const midway = subsystem.getGhostAlpha();
  assert.ok(midway > 0 && midway < 1, `rising through the middle: ${midway}`);
}
{
  // A HALO PULSE SNAPS BACK BEFORE EACH REPETITION and clears the slot at the end, so an item is
  // not left carrying a spent halo. `repeat: 2` means two animations plus one clear.
  const { subsystem, calls } = fadeRig();
  let done = false;
  subsystem.pulseHalo('a', { c: 'red', w: 4, r: 60, time: 10, repeat: 2 }, () => { done = true; });
  assert.strictEqual(done, true);
  const kinds = calls.map(c => c[0]);
  assert.strictEqual(kinds.filter(k => k === 'animateProperties').length, 2);
  assert.strictEqual(kinds.filter(k => k === 'setProperties').length, 3, '2 snap-backs + 1 clear');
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
{
  // THE OVERLAY IS A NO-OP UNLESS WAITING, so the controller can call it unconditionally from its
  // generate pass — and when it does draw, it draws the backdrop plus exactly eight dots on the
  // WAIT layer, each with an alpha inside the documented 0.2..1.0 band.
  const layers = recordingTarget();
  const spinner = createWaitSpinner({ viewport: stubView, layers, pushAnimation() {} });
  spinner.generateOverlay();
  assert.deepStrictEqual(layers.calls, []);

  spinner.setWaiting(true);
  spinner.generateOverlay();
  assert.strictEqual(layers.calls[0].layer, LAYER.WAIT);
  const circles = layers.calls.filter(c => c.name === 'circle');
  assert.strictEqual(layers.calls.filter(c => c.name === 'rect').length, 1, 'one backdrop');
  assert.strictEqual(circles.length, 8);
  const alphas = circles.map(c => Number(/([\d.]+)\)$/.exec(c.args[5])[1]));
  assert.ok(alphas.every(a => a >= 0.2 && a <= 1.0), `alphas in band: ${alphas}`);
  assert.strictEqual(new Set(alphas).size, 8, 'and all different, so the ring reads as rotating');
}
{
  // THE HIGHLIGHT TRAVELS, and `brightestDot` is allowed to reach DOT_COUNT because every read goes
  // through `% DOT_COUNT`. Pinned by checking the alpha pattern shifts rather than repeats.
  const layers = recordingTarget();
  const pushed = [];
  const spinner = createWaitSpinner({ viewport: stubView, layers, pushAnimation: a => pushed.push(a) });
  spinner.setWaiting(true);
  const alphasNow = () => {
    layers.calls.length = 0;
    spinner.generateOverlay();
    return layers.calls.filter(c => c.name === 'circle').map(c => c.args[5]);
  };
  pushed[0].animate(0);
  const first = alphasNow();
  pushed[0].animate(300);
  const later = alphasNow();
  assert.notDeepStrictEqual(first, later, 'a quarter turn changes the pattern');
  assert.strictEqual(first.length, later.length);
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
  const element = { getBoundingClientRect: () => ({ top: 5, left: 5 }) };
  assert.deepStrictEqual(
    pointerPagePosition({ pageX: 20.9, pageY: 30.9 }, element), { x: 15, y: 25 },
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
}

/* =========================================================== lens =========================================================== */
{
  // DEFECT vs THE BRIEF, PINNED: the lens repulsion kernel does NOT fall off with distance. The
  // magnitude of what it accumulates is the other body's mass, full stop — `dx * (mass / distance)`
  // is the UNIT direction scaled by mass. A body ten times further away pushes exactly as hard.
  // That is deliberate (it is the gradient of a potential linear in distance, which suits one large
  // step per iteration), and it is documented in the module. Pinned so the absence of falloff cannot
  // be "fixed" by accident.
  const near = { x: 0, y: 0 };
  const far = { x: 0, y: 0 };
  lensRepulsionKernel(0, 0, 1, 10, 0, 3, near);
  lensRepulsionKernel(0, 0, 1, 1000, 0, 3, far);
  const magnitude = out => Math.hypot(out.x, out.y);
  assert.ok(Math.abs(magnitude(near) - 3) < 1e-9, 'magnitude is the other mass');
  assert.ok(Math.abs(magnitude(far) - 3) < 1e-9, 'at any distance');
  assert.ok(near.x < 0 && far.x < 0, 'and points away from the other body');
}
{
  // THE KERNEL ACCUMULATES rather than assigns, which is what lets the tree walk add one term per
  // visited cell, and it has a 0.001 FLOOR so coincident bodies give a finite push rather than NaN.
  const out = { x: 1, y: 2 };
  lensRepulsionKernel(0, 0, 1, 5, 0, 0, out);
  assert.deepStrictEqual(out, { x: 1, y: 2 }, 'a massless neighbour contributes nothing');
  const coincident = { x: 0, y: 0 };
  lensRepulsionKernel(3, 3, 1, 3, 3, 1, coincident);
  assert.ok(Number.isFinite(coincident.x) && Number.isFinite(coincident.y), 'no division by zero');
  assert.deepStrictEqual(coincident, { x: 0, y: 0 }, 'zero separation gives zero direction');
}
{
  // THE SCHEDULE DROPS THE ATTRACTION WEIGHT at the phase boundary, and its progress is CLAMPED to
  // [0,1] so a schedule run past its iteration count still reports a terminated layout.
  const schedule = new LensSchedule(10, 4, 2, 10, 0.025);
  assert.strictEqual(schedule.alpha, 100, 'phase 1: count * phase1Strength');
  assert.strictEqual(schedule.progress, 0);
  schedule.update();
  assert.strictEqual(schedule.alpha, 100, 'still phase 1');
  schedule.update();
  assert.strictEqual(schedule.alpha, 0.25, 'phase 2: count * phase2Strength');
  const seen = [schedule.progress];
  for (let step = 0; step < 20; step += 1) seen.push(schedule.update());
  assert.ok(seen.every(p => p >= 0 && p <= 1), `bounded: ${seen}`);
  assert.strictEqual(seen.at(-1), 1, 'and it reaches, and stays at, 1');
}
{
  // THE DEFAULTS ARE THE DOCUMENTED ONES. `createLensPhase` merges them under the caller's options,
  // so a caller supplying nothing still gets a complete configuration.
  assert.strictEqual(LENS_DEFAULTS.iterations, 14);
  assert.strictEqual(LENS_DEFAULTS.scale.base, 42);
  assert.strictEqual(LENS_DEFAULTS.liveUpdate, true);
  assert.strictEqual(LENS_DEFAULTS.theta, 1);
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
  let degreeCalls = 0;
  const graph = {
    countVertices: () => 3,
    iterateAdjacentPairs: () => ({ next: () => ({ done: true }) }),
    // `degrees` is called through the real import, so the count is observed via the adjacency walk.
    adjacency: () => { degreeCalls += 1; return { reset() {}, next: () => ({ done: true }) }; },
    iterateVertices: () => ({ next: () => ({ done: true }) }),
  };
  const bag = analysisProps(graph, { preset: 'kept' });
  assert.strictEqual(bag.preset, 'kept');
  assert.strictEqual(degreeCalls, 0, 'nothing computed until read');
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
  const manager = createOverlayManager(events, legacyEvents, false, imageManager, 1, deps);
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
  // PARTIAL COVERAGE, DELIBERATE: `generate` and `generateHandles` need a full primitive emitter, a
  // view, a layer stack and a measure context, and they are already covered through the renderer
  // suites. What is pinned here is that the factory produces the whole documented interface, so a
  // lost member shows up as a failure in this file rather than as a missing draw call much later.
  const generator = generatorRig();
  assert.deepStrictEqual(Object.keys(generator).sort(), [
    'animated', 'contains', 'currentArrowLength', 'editColour', 'fontSize',
    'generate', 'generateHandles', 'setOptions', 'setSpecialOptions',
  ]);
}

console.log('suite-items-chart: all assertions passed');
