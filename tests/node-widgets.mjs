/**
 * Persisted suite for `createNodeWidgetBuilder` (`src/nodeWidgetBuilder.js`, artifact `GI` at 23160).
 *
 * Kept whole for the same reason as `label-layout.mjs`: every check here was written to kill a specific
 * mutant, so extracting "the load-bearing ones" into `regression.mjs` would be a verbatim copy.
 *
 * It also pins the corrected `hasUsableDimensions` predicate in `src/nodeShape.js`. That predicate was
 * inverted for every explicitly sized node, and the consequence reached `effectiveScaleFactor`'s
 * default — so several assertions below (a sized node is a *rectangle*; a sized node's
 * `scaleFactorToApply` is 1) look surprising and are exactly the behaviour that was wrong before.
 *
 * The three surviving mutants are proved equivalent in the module's header comment.
 *
 * Run: node node-widgets.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createNodeWidgetBuilder } from '../src/items/nodeWidgetBuilder.js';
import { NAMED_COLORS } from '../src/core/color.js';

globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement() {
    return {
      style: {}, appendChild() {}, removeChild() {},
      set innerHTML(_v) {}, offsetHeight: 10, parentNode: null, parentElement: null,
    };
  },
};

const ctx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const unicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
  unicodeAwareCharacters: t => [...String(t)],
};

const CHART_OPTIONS = {
  combos: { shape: 'circle' },
  fontFamily: 'Arial',
  iconFontFamily: 'Icons',
  truncateLabels: undefined,
  selectionColour: 'selCol',
  selectionFontColour: 'selFont',
  selfLinks: false,
  legacyShapeNodeBehaviour: false,
};

/** A builder with a canvas and the given option overrides applied. */
const builderWith = (overrides = {}) => {
  const builder = createNodeWidgetBuilder(unicode);
  builder.setOptions({ ...CHART_OPTIONS, ...overrides });
  builder.setCanvas(ctx);
  return builder;
};
const B = builderWith();

const BASE_RADIUS = 27;
const DEFAULT_BW = 4;
const GLYPH_STEPS = 3;

// --- no canvas: labels are empty, widgets throw ---------------------------------------------------
{
  const bare = createNodeWidgetBuilder(unicode);
  bare.setOptions(CHART_OPTIONS);
  assert.deepStrictEqual(bare.getLabels({ id: 'n' }, false), [],
    'labels are empty without a canvas, not an error');
  assert.throws(() => bare.getWidgets({ id: 'n' }), /Failed to create measuring canvas/,
    'but getWidgets says so plainly');
}

// --- a dummy node is never drawn ------------------------------------------------------------------
{
  assert.strictEqual(B.getWidgets({ id: 'n', du: true }), undefined,
    'a dummy node stands in for a hidden link end and produces nothing');
}

// --- a plain node with no size at all is a default-diameter circle --------------------------------
{
  const widgets = B.getWidgets({ id: 'n', c: 'red' });
  assert.deepStrictEqual(widgets.nodeSize, { width: 2 * BASE_RADIUS, height: 2 * BASE_RADIUS });
  assert.strictEqual(widgets.body.type, 'circle', 'circle by default');
  assert.strictEqual(widgets.body.fill, 'red');
  assert.strictEqual(widgets.body.r, BASE_RADIUS, 'no border, so no outset');
  assert.strictEqual(widgets.hasLabel, false);
  assert.strictEqual(widgets.selectionWidth, DEFAULT_BW, 'the default border width');
}

// --- explicit dimensions are used as given, and make the node a BOX -------------------------------
{
  // `resolveNodeShape`'s `restricted` argument is "the size is resolvable", which a fixed size
  // satisfies -- so a sized node is a rectangle unless it explicitly asks to be a circle. Easy to get
  // backwards: `hasUsableDimensions` is true for a fixed size, not only for `'auto'`.
  const widgets = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 40 });
  assert.deepStrictEqual(widgets.nodeSize, { width: 100, height: 40 });
  assert.strictEqual(widgets.body.type, 'rectangle', 'a sized node is a box by default');
  assert.strictEqual(widgets.body.x2 - widgets.body.x1, 100);
  assert.strictEqual(widgets.body.y2 - widgets.body.y1, 40);
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', w: 100, h: 40, sq: true }).body.type,
    'rectangle', 'and `sq` does not change that');

  const round = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 40, sh: 'circle' });
  assert.strictEqual(round.body.type, 'circle', "only an explicit `sh: 'circle'` overrides it");
  // A circle's radius is the SMALLER half-extent, so it stays inside its box.
  assert.strictEqual(round.body.r, 20, 'inscribed in the box, not overflowing the narrow axis');
}

// --- a border grows the body by its FULL width on each side ---------------------------------------
{
  const plain = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, sh: 'circle' });
  const bordered = B.getWidgets({
    id: 'n', c: 'red', w: 100, h: 100, sh: 'circle', b: 'black', bw: 10,
  });
  assert.strictEqual(bordered.body.r, plain.body.r + 10, 'the border straddles the edge');
  assert.strictEqual(bordered.body.border.colour, 'black');
  assert.strictEqual(bordered.selectionWidth, 10, 'and sets the selection width');
  // A border with no explicit width takes the default.
  const defaulted = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, b: 'black' });
  assert.strictEqual(defaulted.body.border.width, DEFAULT_BW);
  // The box grows the same way, on all four sides.
  const box = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, b: 'black', bw: 10 });
  assert.strictEqual(box.body.x2 - box.body.x1, 100 + 2 * 10);
}

// --- a body is drawn only when there is something to draw ------------------------------------------
{
  const nothing = B.getWidgets({ id: 'n', w: 100, h: 100 });
  assert.strictEqual(nothing.body, undefined, 'no border, no fill, no content: no body');
  assert.ok(B.getWidgets({ id: 'n', w: 100, h: 100, c: 'red' }).body, 'a fill is enough');
  assert.ok(B.getWidgets({ id: 'n', w: 100, h: 100, b: 'k' }).body, 'so is a border');
  assert.ok(B.getWidgets({ id: 'n', w: 100, h: 100, u: 'pic.png' }).body,
    'and so is content');
}

// --- body content: an image beats an icon, and an icon needs a `t` ---------------------------------
{
  const image = B.getWidgets({ id: 'n', w: 100, h: 60, u: 'pic.png', ci: true });
  assert.deepStrictEqual(
    image.body.content, { url: 'pic.png', cutout: true, halfWidth: 50, halfHeight: 30 },
    'an image takes the node\u2019s half-extents',
  );
  const both = B.getWidgets({ id: 'n', w: 100, h: 60, u: 'pic.png', fi: { t: 'A', c: 'blue' } });
  assert.strictEqual(both.body.content.url, 'pic.png', 'an image wins over an icon');
  const icon = B.getWidgets({ id: 'n', w: 100, h: 60, fi: { t: 'A', c: 'blue' } });
  assert.strictEqual(icon.body.content.isFontIcon, true);
  assert.strictEqual(icon.body.content.text, 'A');
  assert.strictEqual(icon.body.content.colour, 'blue');
  assert.strictEqual(icon.body.content.fontFamily, 'Icons', 'the chart icon family by default');
  assert.strictEqual(
    B.getWidgets({ id: 'n', w: 100, h: 60, fi: { t: 'A', ff: 'Own' } }).body.content.fontFamily,
    'Own', 'overridden per icon',
  );
  // No `t`, so no content -- and with no fill or border either, no body at all.
  assert.strictEqual(B.getWidgets({ id: 'n', w: 100, h: 60, fi: { c: 'blue' } }).body, undefined,
    'an icon without a `t` is not content');
}

// --- an icon is sized to the smaller half-extent whenever the node's size is resolvable ------------
{
  const sized = B.getWidgets({ id: 'n', w: 100, h: 60, fi: { t: 'A' } });
  assert.strictEqual(sized.body.content.size, 30,
    'the SMALLER half-extent, so the icon cannot overflow the narrow axis');
  const auto = B.getWidgets({ id: 'n', w: 'auto', h: 'auto', t: 'a label', fi: { t: 'A' } });
  assert.strictEqual(auto.body.content.size,
    Math.min(auto.nodeSize.width / 2, auto.nodeSize.height / 2), 'and the same when auto-sized');
  // The half-WIDTH branch is reached only by a node with no usable dimensions at all -- which is also
  // the branch that gives it a default-diameter square, so the two half-extents are equal anyway. The
  // distinction is therefore unobservable; the artifact draws it regardless.
  const unsized = B.getWidgets({ id: 'n', fi: { t: 'A' } });
  assert.strictEqual(unsized.body.content.size, BASE_RADIUS);
}

// --- an auto-sized node takes its size from its labels, floored by the minimums -------------------
{
  const short = B.getWidgets({ id: 'n', w: 'auto', h: 'auto', c: 'red', t: 'a' });
  const long = B.getWidgets({
    id: 'n', w: 'auto', h: 'auto', c: 'red', t: 'a much longer label indeed',
  });
  assert.ok(long.nodeSize.width > short.nodeSize.width, 'a longer label makes a wider node');
  assert.strictEqual(short.nodeSize.width, 2 * BASE_RADIUS,
    'but a short one is floored at the default diameter');
  const floored = B.getWidgets({
    id: 'n', w: 'auto', h: 'auto', c: 'red', t: 'a', minWidth: 300, minHeight: 200,
  });
  assert.deepStrictEqual(floored.nodeSize, { width: 300, height: 200 },
    'explicit minimums raise it');
  // Only the auto axis is replaced.
  const half = B.getWidgets({ id: 'n', w: 500, h: 'auto', c: 'red', t: 'a' });
  assert.strictEqual(half.nodeSize.width, 500, 'the explicit axis is kept');
  assert.strictEqual(half.nodeSize.height, 2 * BASE_RADIUS, 'and only the auto one derived');
}

// --- labels are chained, so 'next' and 'inherit' resolve -------------------------------------------
{
  const labels = B.getLabels({ id: 'n', t: [{ t: 'a' }, { t: 'b' }, { t: 'c' }] }, false);
  assert.strictEqual(labels.length, 3);
  assert.strictEqual(labels[0].getPreviousLabel(), undefined, 'the first has no predecessor');
  assert.strictEqual(labels[1].getPreviousLabel(), labels[0], 'each knows the one before it');
  assert.strictEqual(labels[2].getPreviousLabel(), labels[1]);
  assert.strictEqual(B.getLabels({ id: 'n' }, false).length, 0, 'no text, no labels');
  assert.strictEqual(B.getLabels({ id: 'n', t: '' }, false).length, 0, 'nor an empty string');
}

// --- a node with no labels still gets one synthesised, but reports hasLabel false ------------------
{
  const bare = B.getWidgets({ id: 'n', c: 'red' });
  assert.strictEqual(bare.hasLabel, false, 'no real label');
  assert.ok(Array.isArray(bare.labels) && bare.labels.length === 1,
    'yet one placeholder is laid out, so the extents and self-link offset are defined');
  assert.strictEqual(bare.labels[0].content[0].text, '', 'and it is empty');
  const labelled = B.getWidgets({ id: 'n', c: 'red', t: 'hello' });
  assert.strictEqual(labelled.hasLabel, true);
  assert.strictEqual(labelled.labels[0].content[0].text, 'hello');
}

// --- the self-link anchor is synthesised to the LEFT of the first label ---------------------------
{
  const widgets = B.getWidgets({ id: 'n', c: 'red', t: 'hello' });
  const label = widgets.labels[0];
  const halfLabel = (label.x2 - label.x1) / 2;
  assert.strictEqual(widgets._sl.w, true);
  assert.strictEqual(widgets._sl.y, 0);
  assert.strictEqual(widgets._sl.e, 1);
  // A default glyph's radius is the base 9 plus half a 2px border; the gap is the shared constant.
  assert.strictEqual(widgets._sl.x, -halfLabel - (10 + GLYPH_STEPS),
    'half the label, then where a glyph would have sat');
}

// --- glyphs: laid out around a body, or as a row when there is none -------------------------------
{
  const glyph = { c: 'blue', t: 'G', p: 'ne' };
  const withBody = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, g: [glyph] });
  assert.ok(withBody.glyphs && withBody.glyphs.length === 1, 'a glyph is described');
  assert.strictEqual(withBody.glyphs[0].id, 'n\u2704ne', 'a node glyph id comes from its POSITION');
  const bodyless = B.getWidgets({ id: 'n', w: 100, h: 100, g: [glyph] });
  assert.strictEqual(bodyless.body, undefined, 'no body');
  assert.ok(bodyless.glyphs && bodyless.glyphs.length === 1);
  assert.strictEqual(bodyless.glyphs[0].id, 'n\u27040',
    'a bodyless node lays its glyphs out as a ROW, with sequential ids');
}

// --- the donut REPLACES the border --------------------------------------------------------------
{
  const donut = { w: 8, bw: 2, b: 'ringBorder', c: ['red', 'blue'], v: [1, 1] };
  const widgets = B.getWidgets({
    id: 'n', c: 'red', w: 100, h: 100, sh: 'circle', b: 'nodeBorder', bw: 30, donut,
  });
  assert.strictEqual(widgets.body.border.colour, 'ringBorder',
    "the node's own border colour is discarded");
  assert.strictEqual(widgets.body.border.width, 8 + 2 * 2, 'the ring plus both its borders');
  assert.strictEqual(widgets.body.border.style, undefined);
  assert.strictEqual(widgets.selectionWidth, 8, 'and the selection width is the ring width');
  assert.ok(widgets.donut, 'the ring itself is described');
  // An unbordered ring contributes no colour.
  const flat = B.getWidgets({
    id: 'n', c: 'red', w: 100, h: 100, sh: 'circle',
    donut: { w: 8, bw: 0, b: 'x', c: ['red'], v: [1] },
  });
  assert.strictEqual(flat.body.border.colour, undefined);
}

// --- a BOX node has no donut, because the ring is drawn as arcs -----------------------------------
{
  const donut = { w: 8, bw: 0, c: ['red'], v: [1] };
  assert.ok(B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, sh: 'circle', donut }).donut,
    'a circle has one');
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, donut }).donut, undefined,
    'a box does not, because the ring is drawn as arcs');
}

// --- halos ---------------------------------------------------------------------------------------
{
  const haloed = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, ha0: { c: 'glow', r: 40 } });
  assert.ok(haloed.halos && haloed.halos.length > 0, 'a halo is described');
  assert.strictEqual(
    B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, ha0: { c: 'glow', r: 40 }, _noHalos: true })
      .halos,
    undefined, '`_noHalos` suppresses them',
  );
}

// --- resize handles ------------------------------------------------------------------------------
{
  const auto = { id: 'n', c: 'red', w: 'auto', h: 'auto', t: 'a', re: true };
  assert.strictEqual(B.getWidgets(auto).resizeHandles, false,
    'no handles without the legacy flag, whatever `re` says');
  const legacy = builderWith({ legacyShapeNodeBehaviour: true });
  assert.strictEqual(legacy.getWidgets(auto).resizeHandles, true,
    'the legacy flag plus an auto-sized node plus `re`');
  assert.strictEqual(legacy.getWidgets({ ...auto, re: false }).resizeHandles, false,
    '`re` is still required');
  assert.strictEqual(legacy.getWidgets({ ...auto, w: 100, h: 100 }).resizeHandles, true,
    'an explicitly sized node gets them too -- the test is "size resolvable", not "auto-sized"');
  assert.strictEqual(legacy.getWidgets({ id: 'n', c: 'red', t: 'a', re: true }).resizeHandles, false,
    'but a node with no usable dimensions has nothing to resize');
}

// --- an open combo ------------------------------------------------------------------------------
{
  const combo = {
    id: 'c', t: 'combo', _combo: { open: true, comboScale: 1 },
    oc: { w: 200, h: 120, c: 'comboFill', b: 'comboBorder', bw: 3, re: true },
  };
  const widgets = B.getWidgets(combo);
  assert.deepStrictEqual(widgets.nodeSize, { width: 200, height: 200 },
    'a circular combo mirrors its width, so it stays round');
  assert.strictEqual(widgets.body.fill, 'comboFill', 'drawn from the `oc` style, not the item');
  assert.strictEqual(widgets.body.border.colour, 'comboBorder');
  assert.strictEqual(widgets.resizeHandles, true, 'a fully open combo can show handles');
  // An open combo's shape comes from `combos.shape` alone -- `resolveNodeShape` short-circuits on its
  // `forced` argument -- so `sq` and `sh` are ignored here, unlike on a plain node.
  assert.strictEqual(B.getWidgets({ ...combo, sq: true, sh: 'box' }).body.type, 'circle',
    "a combo ignores its own shape properties");
  const rectangular = builderWith({ combos: { shape: 'rectangle' } });
  assert.deepStrictEqual(rectangular.getWidgets(combo).nodeSize, { width: 200, height: 120 },
    'a rectangular combo keeps its own height instead of mirroring the width');
  assert.strictEqual(widgets.donut, undefined, 'an open combo never has a donut');
  assert.strictEqual(widgets.body.content, undefined, 'nor content: it shows its children');
}

// --- a half-open combo interpolates from its CLOSED size ------------------------------------------
{
  const at = comboScale => B.getWidgets({
    id: 'c', t: 'a', _combo: { open: true, comboScale },
    oc: { w: 200, h: 200, c: 'f' },
  }).nodeSize.width;
  const closed = at(0);
  const open = at(1);
  const half = at(0.5);
  assert.strictEqual(open, 200, 'fully open is the oc width');
  assert.ok(closed < open, 'and at zero scale it is the closed auto size');
  assert.ok(Math.abs(half - (closed + 0.5 * (open - closed))) < 1e-9,
    'halfway is exactly halfway, so the box grows smoothly rather than jumping');
  // An explicit 'open' mode pins the scale at 1: the caller wants the finished size.
  const animating = { id: 'c', t: 'a', _combo: { open: true, comboScale: 0.25 }, oc: { w: 200, h: 200, c: 'f' } };
  assert.strictEqual(B.getWidgets(animating, false, 'open').nodeSize.width, 200,
    "'open' asks for the finished size, not the current frame");
  assert.ok(B.getWidgets(animating).nodeSize.width < 200, 'while the default follows the animation');
}

// --- 'closed' draws a combo from its OWN style ----------------------------------------------------
{
  const combo = {
    id: 'c', t: 'a', c: 'nodeFill', w: 60, h: 60,
    _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'comboFill' },
  };
  assert.strictEqual(B.getWidgets(combo).body.fill, 'comboFill', 'open by default');
  assert.strictEqual(B.getWidgets(combo, false, 'closed').body.fill, 'nodeFill',
    "'closed' draws the node's own style, which is how a closing combo animates");
}

// --- the combo mode only applies to actual combos -------------------------------------------------
{
  const plain = { id: 'n', c: 'red', w: 100, h: 100 };
  assert.deepStrictEqual(
    B.getWidgets(plain, false, 'open').nodeSize, B.getWidgets(plain).nodeSize,
    "'open' on a plain node changes nothing, so a caller can pass a mode blindly",
  );
}

// --- getLabelLayoutInfo (RECONSTRUCTED, and its second parameter is unused) -----------------------
{
  const combo = {
    id: 'c', t: 'a very long combo label', _combo: { open: true, comboScale: 1 },
    oc: { w: 10, h: 10, c: 'f', t: 'a very long combo label' },
  };
  const info = B.getLabelLayoutInfo({ ...combo, w: 'auto', h: 'auto' }, 'open');
  assert.ok(Number.isFinite(info.width) && Number.isFinite(info.height), 'a usable size');
  assert.ok(info.width > 2 * BASE_RADIUS, 'driven by the label, not just the minimums');
  const short = B.getLabelLayoutInfo({ ...combo, t: 'a', w: 'auto', h: 'auto' }, 'open');
  assert.strictEqual(short.width, 2 * BASE_RADIUS, 'a short label floors at the minimums');
  assert.ok(info.width > short.width, 'and a long one grows past them');

  // The mode is accepted and ignored. Pinned, because threading it through was tried and produced a
  // function that always returns the minimums -- see the note on the function.
  assert.deepStrictEqual(
    B.getLabelLayoutInfo({ ...combo, w: 'auto', h: 'auto' }, 'closed'), info,
    'the mode makes no difference',
  );
  assert.deepStrictEqual(
    B.getLabelLayoutInfo({ ...combo, w: 'auto', h: 'auto' }), info,
    'nor does omitting it',
  );
}

// --- truncation options -------------------------------------------------------------------------
{
  const truncating = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const node = { id: 'n', c: 'red', t: 'abcdefghij', type: 'node' };
  assert.strictEqual(truncating.getWidgets(node).labels[0].content[0].text, 'abc...',
    'the label is truncated');
  assert.strictEqual(truncating.getWidgets(node, true).labels[0].content[0].text, 'abcdefghij',
    'and showFullLabel suppresses it');
  assert.strictEqual(B.getWidgets(node).labels[0].content[0].text, 'abcdefghij',
    'with no option there is no truncation');
}

// --- getTransientWidgets -------------------------------------------------------------------------
{
  const node = { id: 'n', c: 'red', w: 100, h: 100, fc: 'ownFont', t: 'hi' };
  assert.strictEqual(B.getTransientWidgets(node, false, false), undefined,
    'neither selected nor hovered: nothing');

  const selected = B.getTransientWidgets(node, true, false);
  assert.ok(selected, 'a selected node is redrawn');
  assert.strictEqual(selected.labels[0].content[0].colour, 'selFont',
    'from an overlay of the selection colours');
  assert.ok(selected.selectionBorder, 'and gains a selection border');

  // A caller-supplied selected style is taken to include its own border.
  const custom = builderWith({ selectedNode: { fc: 'customFont', c: 'customFill' } });
  const customSelected = custom.getTransientWidgets(node, true, false);
  assert.strictEqual(customSelected.body.fill, 'customFill');
  assert.strictEqual(customSelected.selectionBorder, undefined,
    'no border added when the caller supplied the whole style');
}

// --- hover only matters when it can reveal a truncated label --------------------------------------
{
  const node = { id: 'n', c: 'red', t: 'abcdefghij', type: 'node' };
  assert.strictEqual(B.getTransientWidgets(node, false, true), undefined,
    'hovering with no truncation reveals nothing, so nothing is produced');
  const truncating = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const hovered = truncating.getTransientWidgets(node, false, true);
  assert.ok(hovered, 'with truncation on, hover produces the full label');
  assert.strictEqual(hovered.labels[0].content[0].text, 'abcdefghij');
  const noHover = builderWith({ truncateLabels: { enabled: true, maxLength: 6, showOnHover: false } });
  assert.strictEqual(noHover.getTransientWidgets(node, false, true), undefined,
    'unless showOnHover is off');
}

// --- the selection outline ------------------------------------------------------------------------
{
  // A rectangle repeats its own box, unfilled, with no outset.
  const box = B.getTransientWidgets({ id: 'n', c: 'red', w: 100, h: 60 }, true, false);
  const [rect] = box.selectionBorder;
  assert.strictEqual(rect.type, 'rectangle');
  assert.strictEqual(rect.x2 - rect.x1, box.body.x2 - box.body.x1, 'the same box');
  assert.strictEqual(rect.fill, undefined, 'unfilled');
  assert.strictEqual(rect.border.colour, 'selCol');

  // A circle grows -- more when it has no border of its own.
  const bordered = B.getTransientWidgets(
    { id: 'n', c: 'red', w: 100, h: 100, sh: 'circle', b: 'k', bw: 8 }, true, false,
  );
  assert.strictEqual(bordered.selectionBorder[0].r, bordered.body.r + (8 * 3) / 4,
    'a bordered circle: three quarters of the width');
  const plain = B.getTransientWidgets(
    { id: 'n', c: 'red', w: 100, h: 100, sh: 'circle' }, true, false,
  );
  assert.strictEqual(plain.selectionBorder[0].r, plain.body.r + (DEFAULT_BW * 5) / 4,
    'an unbordered one: five quarters, so the ring still clears the edge');

  // A donut is already outside the node, so the outset is only half.
  const donutted = B.getTransientWidgets(
    { id: 'n', c: 'red', w: 100, h: 100, sh: 'circle', donut: { w: 8, bw: 0, c: ['red'], v: [1] } },
    true, false,
  );
  assert.strictEqual(donutted.selectionBorder[0].r, donutted.body.r + 8 / 2);
}

// --- a bodyless node highlights its glyphs, unless it has a label ---------------------------------
{
  const glyphs = [{ c: 'blue', t: 'G' }];
  const bodyless = B.getTransientWidgets({ id: 'n', w: 100, h: 100, g: glyphs }, true, false);
  assert.ok(bodyless.selectionBorder && bodyless.selectionBorder.length === 1,
    'the glyphs are outlined');
  assert.strictEqual(bodyless.selectionBorder[0].type, 'circle');
  assert.strictEqual(bodyless.selectionBorder[0].r, 1.25 * bodyless.glyphs[0].r);
  assert.strictEqual(bodyless.selectionBorder[0].fill, 'selCol',
    'as a FILL, not a border -- a glyph highlight is a disc behind it');
  const withLabel = B.getTransientWidgets(
    { id: 'n', w: 100, h: 100, g: glyphs, t: 'hi' }, true, false,
  );
  assert.strictEqual(withLabel.selectionBorder, undefined,
    'a label is the visible thing, so outlining the glyphs would be noise');
}

// --- the style overlay is a RESTYLE, not a merge --------------------------------------------------
{
  // `w` is not stylable, so an overlay cannot change the geometry.
  const custom = builderWith({ selectedNode: { c: 'customFill', w: 500 } });
  const selected = custom.getTransientWidgets({ id: 'n', c: 'red', w: 100, h: 100 }, true, false);
  assert.strictEqual(selected.body.fill, 'customFill', 'a stylable property transfers');
  assert.deepStrictEqual(selected.nodeSize, { width: 100, height: 100 },
    'a non-stylable one does not');
}

// --- an overlay MERGES `oc` rather than replacing it ----------------------------------------------
{
  const combo = {
    id: 'c', t: 'a', _combo: { open: true, comboScale: 1 },
    oc: { w: 200, h: 200, c: 'comboFill', b: 'comboBorder' },
  };
  const custom = builderWith({ selectedNode: { oc: { c: 'overlayFill' } } });
  const selected = custom.getTransientWidgets(combo, true, false);
  assert.strictEqual(selected.body.fill, 'overlayFill', "the overlay's oc wins where it speaks");
  assert.strictEqual(selected.body.border.colour, 'comboBorder',
    "and the item's fills in what the overlay leaves out");
  assert.strictEqual(selected.nodeSize.width, 200, 'including the size');
}

// --- the bubble ----------------------------------------------------------------------------------
{
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red' }).bubble, undefined, 'no bu, no bubble');
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', bu: {} }).bubble, undefined,
    'and an empty one is not a bubble either');
  const widgets = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, bu: { t: 'note' } });
  assert.ok(widgets.bubble, 'a bubble is described');
  assert.strictEqual(widgets.bubble.id, 'n\u2704bu');
  assert.ok(widgets.bubble.textContent[0].content.text === 'note');
}

// --- the bubble clears the body, or the labels, or a font size ------------------------------------
{
  const bu = { t: 'note' };
  const bodied = B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, bu });
  const bodyless = B.getWidgets({ id: 'n', w: 100, h: 100, t: 'label', bu });
  const bare = B.getWidgets({ id: 'n', w: 100, h: 100, bu });
  const top = descriptor => descriptor.bubble.y1;
  assert.ok(top(bodied) < 0, 'the bubble sits above the anchor');
  assert.ok(top(bodied) !== top(bodyless),
    'a bodied node clears its half-height, a bodyless one clears its labels');
  assert.ok(top(bare) !== top(bodyless),
    'and with neither it clears a font size instead');
  // A south-facing bubble measures from the labels' BOTTOM rather than their top.
  const south = B.getWidgets({ id: 'n', w: 100, h: 100, t: 'label', bu: { t: 'note', p: 'se' } });
  const north = B.getWidgets({ id: 'n', w: 100, h: 100, t: 'label', bu: { t: 'note', p: 'ne' } });
  assert.ok(south.bubble.y1 !== north.bubble.y1, 'the two measure from opposite edges');
}

// --- scaleFactorToApply --------------------------------------------------------------------------
{
  // Forced to 1 whenever the node's size is resolvable -- fixed or auto -- because that size is
  // already final and scaling it again would compound. Only a node with NO usable dimensions, which
  // falls back to a default circle, applies its own `e`.
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, e: 3 }).scaleFactorToApply, 1,
    'an explicitly sized node is not scaled again');
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', e: 3 }).scaleFactorToApply, 3,
    'a node with no usable dimensions applies its own scale');
  assert.strictEqual(
    B.getWidgets({ id: 'n', c: 'red', w: 'auto', h: 'auto', t: 'a', e: 3 }).scaleFactorToApply, 1,
    'an auto-sized one is forced to 1 -- its size already came from its content',
  );
  assert.strictEqual(
    B.getWidgets({
      id: 'c', t: 'a', e: 3, _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f' },
    }).scaleFactorToApply,
    1, 'and so is an open combo',
  );
}

// --- setOptions defaults ------------------------------------------------------------------------
{
  const defaulted = createNodeWidgetBuilder(unicode);
  defaulted.setOptions({ combos: { shape: 'rectangle' } });
  defaulted.setCanvas(ctx);
  const widgets = defaulted.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, sh: 'circle' });
  assert.strictEqual(widgets.body.type, 'circle',
    'combos.shape only applies to combos, not to plain nodes');
  const selected = defaulted.getTransientWidgets(
    { id: 'n', c: 'red', w: 100, h: 100, sh: 'circle' }, true, false,
  );
  assert.strictEqual(selected.selectionBorder[0].border.colour, NAMED_COLORS.edit,
    'the selection colour falls back to the brand edit colour');
  assert.strictEqual(selected.labels[0].content[0].colour, NAMED_COLORS.white,
    'and the selection font colour to white');
}

// --- combos.shape decides an open combo's shape ---------------------------------------------------
{
  const combo = {
    id: 'c', t: 'a', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 120, c: 'f' },
  };
  assert.strictEqual(B.getWidgets(combo).body.type, 'circle', "with combos.shape 'circle'");
  const rectangular = builderWith({ combos: { shape: 'rectangle' } });
  assert.strictEqual(rectangular.getWidgets(combo).body.type, 'rectangle', "and with 'rectangle'");
  assert.deepStrictEqual(rectangular.getWidgets(combo).nodeSize, { width: 200, height: 120 },
    'which also stops the height being mirrored');
}

// --- the defaults before setOptions is ever called -------------------------------------------------
{
  // A builder is usable before the chart hands it options, so the private option store is seeded with
  // the same values `setOptions` would produce from an empty chart.
  const fresh = createNodeWidgetBuilder(unicode);
  fresh.setCanvas(ctx);
  assert.strictEqual(
    fresh.getWidgets({ id: 'n', c: 'red', t: 'hi' }).labels[0].content[0].fontFamily, 'sans-serif',
    'and the font family to the fallback',
  );
  // And `setOptions` re-applies that fallback rather than storing an undefined.
  const noFont = createNodeWidgetBuilder(unicode);
  noFont.setOptions({ combos: { shape: 'circle' } });
  noFont.setCanvas(ctx);
  assert.strictEqual(
    noFont.getWidgets({ id: 'n', c: 'red', t: 'hi' }).labels[0].content[0].fontFamily, 'sans-serif',
    'a chart with no fontFamily still gets the fallback, not undefined',
  );
  const combo = {
    id: 'c', t: 'a', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200 },
  };
  assert.strictEqual(fresh.getWidgets(combo).body.type, 'circle',
    "combos.shape defaults to 'circle', which is what forces a combo's shape");
}

// --- one usable dimension is not enough -----------------------------------------------------------
{
  // Both axes have to be usable, or the node has nothing to go on and falls back to a default circle.
  const halfSized = B.getWidgets({ id: 'n', c: 'red', w: 100 });
  assert.deepStrictEqual(halfSized.nodeSize, { width: 2 * BASE_RADIUS, height: 2 * BASE_RADIUS },
    'a width with no height is not a size');
  assert.strictEqual(halfSized.body.type, 'circle');
  assert.deepStrictEqual(
    B.getWidgets({ id: 'n', c: 'red', h: 100 }).nodeSize,
    { width: 2 * BASE_RADIUS, height: 2 * BASE_RADIUS }, 'nor the other way round',
  );
  // The same conjunction gates the icon's sizing rule, where the two readings differ: with only a
  // width usable the node falls back to a square, so `min` and the half-width happen to agree -- but
  // the LEGACY resize-handle test can tell them apart.
  const legacy = builderWith({ legacyShapeNodeBehaviour: true });
  assert.strictEqual(legacy.getWidgets({ id: 'n', c: 'red', w: 100, re: true }).resizeHandles, false,
    'one usable dimension is not a resolvable size');
  assert.strictEqual(
    legacy.getWidgets({ id: 'n', c: 'red', w: 100, h: 100, re: true }).resizeHandles, true,
    'both are',
  );
}

// --- a combo's `oc` style is filled in from the open-combo defaults --------------------------------
{
  const sparse = B.getWidgets({
    id: 'c', t: 'a', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200 },
  });
  assert.strictEqual(sparse.body.fill, 'rgba(240,240,240,0.8)',
    'the default open-combo fill, not undefined');
  assert.strictEqual(sparse.body.border.colour, 'grey', 'and the default border');
}

// --- a combo's labels come from `oc.t`, not `t` ----------------------------------------------------
{
  const combo = {
    id: 'c', t: 'NODE LABEL', _combo: { open: true, comboScale: 1 },
    oc: { w: 200, h: 200, c: 'f', t: 'COMBO LABEL' },
  };
  assert.strictEqual(B.getWidgets(combo).labels[0].content[0].text, 'COMBO LABEL',
    "an open combo shows its `oc.t`");
  assert.strictEqual(B.getWidgets(combo, false, 'closed').labels[0].content[0].text, 'NODE LABEL',
    "and a closed one its own `t` -- the flag selects the TEXT as well as the placement");
  assert.deepStrictEqual(B.getLabels(combo, false, true).map(l => l.getPosition().vertical),
    ['outside-bottom'], "a combo's unpositioned label goes below the body, which is full of children");
  assert.deepStrictEqual(B.getLabels(combo, false, false).map(l => l.getPosition().vertical),
    ['middle'], "a node's is centred on it");
}

// --- 'closed' also changes the SIZE, not just the style -------------------------------------------
{
  const combo = {
    id: 'c', t: 'a', c: 'nodeFill', w: 60, h: 60,
    _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'comboFill' },
  };
  assert.strictEqual(B.getWidgets(combo).nodeSize.width, 200, 'open: the combo size');
  assert.strictEqual(B.getWidgets(combo, false, 'closed').nodeSize.width, 60,
    "'closed': the node's own");
}

// --- a half-open combo shows no resize handles, and interpolates from a FLOORED closed size --------
{
  const half = {
    id: 'c', t: 'a', _combo: { open: true, comboScale: 0.5 },
    oc: { w: 200, h: 200, c: 'f', re: true },
  };
  assert.strictEqual(B.getWidgets(half).resizeHandles, false,
    'handles on a half-open combo would grab a size that is still animating');
  assert.strictEqual(B.getWidgets({ ...half, _combo: { open: true, comboScale: 1 } }).resizeHandles,
    true, 'only a fully open one shows them');

  // The closed end of the interpolation is the node minimums when the combo has no usable dimensions
  // of its own -- and it is scaled by the item's `e`.
  const at = item => B.getWidgets(item).nodeSize.width;
  const plainClosed = 2 * (200 + 2 * BASE_RADIUS) / 2 - 200;
  // The closed end is the FLOORED label size: this combo has a one-character label, so without the
  // floor it would be far narrower than a default node and the animation would start from nothing.
  assert.ok(Math.abs(at(half) - (2 * BASE_RADIUS + 0.5 * (200 - 2 * BASE_RADIUS))) < 1e-9,
    'halfway between the floored closed size and the open width');
  void plainClosed;
  assert.ok(at({ ...half, e: 3 }) > at(half),
    "and the closed end is scaled by the item's own `e`");

  // A combo that is itself auto-sized takes its closed end from its LABELS instead, floored by the
  // minimums -- otherwise a short-labelled combo would animate open from almost nothing.
  const autoCombo = t => ({
    id: 'c', t, w: 'auto', h: 'auto', _combo: { open: true, comboScale: 0.5 },
    oc: { w: 400, h: 400, c: 'f' },
  });
  const shortLabel = at(autoCombo('a'));
  const longLabel = at(autoCombo('a very long label here indeed yes'));
  assert.ok(longLabel > shortLabel, 'a longer label starts the animation from a wider box');
  assert.ok(Math.abs(shortLabel - (2 * BASE_RADIUS + 0.5 * (400 - 2 * BASE_RADIUS))) < 1e-9,
    'and a short one starts from the floor, not from its own tiny width');
}

// --- a combo can have a donut, but only if it is drawn as a circle ---------------------------------
{
  // `donutFor`'s early return for an open combo is *almost* redundant: the shape test that follows
  // resolves a combo to a box anyway, since a resolvable size restricts it. `sh: 'circle'` is the one
  // case where the two disagree, and the early return is what stops a combo drawing a ring.
  const donut = { w: 8, bw: 0, c: ['red'], v: [1] };
  const combo = {
    id: 'c', t: 'a', sh: 'circle', donut,
    _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f' },
  };
  assert.strictEqual(B.getWidgets(combo).donut, undefined, 'an open combo never draws a ring');
  assert.ok(B.getWidgets({ ...combo, _combo: { open: false, comboScale: 1 } }).donut,
    'a closed one with the same shape does');
}

// --- the six methods -----------------------------------------------------------------------------
{
  assert.deepStrictEqual(
    Object.keys(B).sort(),
    ['getLabelLayoutInfo', 'getLabels', 'getTransientWidgets', 'getWidgets', 'setCanvas',
      'setOptions'].sort(),
    'exactly the interface the artifact returns',
  );
}

// ==================================================================================================
// Cases the fixtures above could not reach
// ==================================================================================================

// --- truncation needs `type` on the item ----------------------------------------------------------
{
  // `truncateAndSplitLines` gates on `item.type === 'node' || item.type === 'link'`, so an item with no
  // `type` is never truncated however the option is set. Almost every fixture above omits it, which made
  // `options.truncateLabel` unobservable in four separate places. With it present, the option bites.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'abcdefghij' };
  assert.strictEqual(tr.getWidgets(node).labels[0].content[0].text, 'abc...',
    'six characters, three of them the ellipsis');
  assert.strictEqual(tr.getWidgets(node, true).labels[0].content[0].text, 'abcdefghij',
    'and `showFullLabel` overrides it');
  assert.strictEqual(B.getWidgets(node).labels[0].content[0].text, 'abcdefghij',
    'with no truncation option the text is untouched');
  // The same option is echoed onto the shape, which is what the glyph and label layers read.
  assert.strictEqual(tr.getWidgets(node).labels[0].content[0].text.length, 6);
}
{
  // A SELECTED node is drawn with the truncation still applied: `showFullLabel` is
  // `hovered && ...`, so selection alone does not reveal a truncated label. Dropping the `hovered &&`
  // conjunct, or passing `true` for `showFullLabel` on the selected path, both show the full text here.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'abcdefghij' };
  assert.strictEqual(tr.getTransientWidgets(node, true, false).labels[0].content[0].text, 'abc...',
    'selection is not a reveal');
  // ...while selected AND hovered is.
  assert.strictEqual(tr.getTransientWidgets(node, true, true).labels[0].content[0].text, 'abcdefghij',
    'hovering a selected node does reveal it');
}
{
  // `getLabelLayoutInfo` measures the TRUNCATED text, so a caller laying out around a node sees the size
  // the label will actually occupy rather than the size of its full text.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const item = { id: 'n', type: 'node', t: 'abcdefghijklmnopqrst' };
  const truncated = tr.getLabelLayoutInfo(item);
  const full = B.getLabelLayoutInfo(item);
  assert.ok(truncated.width < full.width,
    'the truncated label is narrower than the full one');
  assert.strictEqual(truncated.width, 2 * BASE_RADIUS, 'and here it is floored to the minimum');
  assert.strictEqual(full.width, 69, 'while the full one is measured from the whole text');
}
{
  // An AUTO-SIZED node likewise sizes from the truncated text.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const item = { id: 'n', type: 'node', c: 'red', w: 'auto', h: 'auto', t: 'abcdefghijklmnopqrst' };
  assert.ok(tr.getWidgets(item).nodeSize.width < B.getWidgets(item).nodeSize.width,
    'truncating shrinks the node');
  assert.strictEqual(B.getWidgets(item).nodeSize.width, 69);
  assert.strictEqual(tr.getWidgets(item).nodeSize.width, 2 * BASE_RADIUS);
}
{
  // And a HALF-OPEN COMBO interpolates from a closed size that is itself computed from the truncated
  // labels -- which is the one place `autoSizeFromLabels` is reached from.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  const combo = {
    id: 'c', type: 'node', t: 'abcdefghijklmnopqrst',
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 400, c: 'f' },
    w: 'auto', h: 'auto',
  };
  assert.notStrictEqual(tr.getWidgets(combo).nodeSize.width, B.getWidgets(combo).nodeSize.width,
    'the closed end of the interpolation is measured with truncation applied');
  assert.strictEqual(B.getWidgets(combo).nodeSize.width, 234.5, '(69 + 400) / 2');
  assert.strictEqual(tr.getWidgets(combo).nodeSize.width, 227, '(54 + 400) / 2');
}
{
  // The BUBBLE's text is truncated by the same option.
  const tr = builderWith({ truncateLabels: { enabled: true, maxLength: 6 } });
  // Note the `type` has to be on the BUBBLE, not on the node: `buildBubbleDescriptor` measures
  // `item.bu` and `truncateAndSplitLines` gates on the type of whatever it is handed. So a bubble on a
  // typed node is NOT truncated unless the bubble itself is typed -- transcribed, and asserted both ways
  // because it looks like the node's own type ought to govern it.
  const plainBubble = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, bu: { t: 'abcdefghij' } };
  assert.strictEqual(tr.getWidgets(plainBubble).bubble.textContent[0].content.text, 'abcdefghij',
    "the node's type does not reach the bubble");
  const typedBubble = {
    id: 'n', type: 'node', c: 'red', w: 100, h: 100, bu: { t: 'abcdefghij', type: 'node' },
  };
  assert.strictEqual(tr.getWidgets(typedBubble).bubble.textContent[0].content.text, 'abc...',
    'while a typed bubble is truncated by the option this module passes down');
  assert.strictEqual(B.getWidgets(typedBubble).bubble.textContent[0].content.text, 'abcdefghij',
    'and with no truncation option it is not');
}

// --- autoSizeFromLabels' own guards ---------------------------------------------------------------
{
  // `autoSizeFromLabels` falls back to a default-diameter circle unless BOTH dimensions are usable. A
  // combo with only a width has nothing to auto-size from, so its closed size is the default diameter --
  // and the interpolation starts from there rather than from its labels.
  const oneDim = {
    id: 'c', type: 'node', t: 'abcdefghijklmnopqrst',
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 400, c: 'f' }, w: 60,
  };
  assert.strictEqual(B.getWidgets(oneDim).nodeSize.width, 227,
    'the closed end is 2 * baseRadius = 54, so (54 + 400) / 2');
  // Both usable, and the labels are wider than the default: now the labels decide the closed end.
  const bothDims = { ...oneDim, w: 'auto', h: 'auto' };
  assert.strictEqual(B.getWidgets(bothDims).nodeSize.width, 234.5, '(69 + 400) / 2');
  // The `e` multiplier scales the fallback diameter, which is the other half of that branch.
  const scaled = { ...oneDim, e: 2 };
  assert.strictEqual(B.getWidgets(scaled).nodeSize.width, 254, '(2 * 54 + 400) / 2');
}
{
  // Only ONE dimension `'auto'`: the other keeps its explicit value, so the closed size is not square.
  // With the `||` in `'auto' === height || 'auto' === width` turned into `&&`, the auto axis would be left
  // as the string `'auto'` and the interpolation would produce NaN.
  const combo = {
    id: 'c', type: 'node', t: 'abcdefghijklmnopqrst',
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 200, c: 'f' },
    w: 'auto', h: 80,
  };
  const rect = builderWith({ combos: { shape: 'rectangle' } });
  const size = rect.getWidgets(combo).nodeSize;
  assert.strictEqual(size.width, 234.5, 'the auto width came from the labels: (69 + 400) / 2');
  assert.strictEqual(size.height, 140, 'and the explicit height was used as given: (80 + 200) / 2');
  assert.ok(Number.isFinite(size.width) && Number.isFinite(size.height));
}
{
  // A NON-RECT half-open combo mirrors its width onto its height AFTER interpolating, rather than
  // interpolating the height separately. With `oc.h` different from `oc.w` the two give different answers.
  const combo = {
    id: 'c', type: 'node', t: 'ab',
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 100, c: 'f' }, w: 'auto', h: 'auto',
  };
  const round = B.getWidgets(combo).nodeSize;
  assert.strictEqual(round.height, round.width, 'a circle stays round at every scale');
  const rect = builderWith({ combos: { shape: 'rectangle' } }).getWidgets(combo).nodeSize;
  assert.notStrictEqual(rect.height, rect.width, 'while a rectangle interpolates the two independently');
  assert.strictEqual(rect.width, round.width, 'the width is the same either way');
}

// --- showsResizeHandles -------------------------------------------------------------------------
{
  // FALSE, not undefined or '': the value is `Boolean(...)`-wrapped, and a caller storing it in a
  // serialized state would see the difference.
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red', w: 10, h: 10 }).resizeHandles, false);
  assert.strictEqual(B.getWidgets({ id: 'n', c: 'red' }).resizeHandles, false,
    'and for a node with no resolvable size either');
  assert.strictEqual(builderWith({ legacyShapeNodeBehaviour: true })
    .getWidgets({ id: 'n', c: 'red', w: 10, h: 10, re: true }).resizeHandles, true,
  'true only with the legacy option, a resolvable size AND `re`');
  assert.strictEqual(builderWith({ legacyShapeNodeBehaviour: true })
    .getWidgets({ id: 'n', c: 'red', w: 10, h: 10 }).resizeHandles, false, 'no `re`, no handles');
}
{
  // A fully open combo consults `re` on its `oc` style, FILLED IN from the open-combo defaults where
  // `re` is `false`. So a combo that does not ask for handles does not get them -- which is what
  // separates "reads oc.re through applyDefaults" from "ignores re entirely".
  const withRe = { id: 'c', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f', re: true } };
  const withoutRe = { id: 'c', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f' } };
  const reFalse = { ...withRe, oc: { ...withRe.oc, re: false } };
  assert.strictEqual(B.getWidgets(withRe).resizeHandles, true);
  assert.strictEqual(B.getWidgets(withoutRe).resizeHandles, false,
    'the default is false, so an unstated `re` means no handles');
  assert.strictEqual(B.getWidgets(reFalse).resizeHandles, false);
  // An EMPTY `oc` takes the whole default style, so it too has no handles. (A combo with `oc` entirely
  // absent cannot be drawn at all: `labelSpecs` reads `item.oc.t` and throws first, so the `|| {}` arm of
  // `applyDefaults(item.oc || {}, ...)` is unreachable through `getWidgets`.)
  assert.strictEqual(
    B.getWidgets({ id: 'c', _combo: { open: true, comboScale: 1 }, oc: {} }).resizeHandles, false);
}

// --- styleFor and isOpenComboIn: the comboMode contract -------------------------------------------
{
  // `'open'` forces the open-combo STYLE even on a combo that is currently closed, which is how a combo
  // animates open: the caller asks for the finished appearance before the model has changed.
  const closedCombo = {
    id: 'c', c: 'nodeFill', w: 60, h: 60,
    _combo: { open: false, comboScale: 1 }, oc: { w: 200, h: 200, c: 'comboFill' },
  };
  assert.strictEqual(B.getWidgets(closedCombo).body.fill, 'nodeFill', 'closed by default');
  assert.strictEqual(B.getWidgets(closedCombo, false, 'open').body.fill, 'comboFill',
    "'open' switches the style even though `_combo.open` is false");
  assert.deepStrictEqual(B.getWidgets(closedCombo, false, 'open').nodeSize,
    { width: 200, height: 200 }, 'and the size with it');
}
{
  // ANY mode other than `'open'` is treated as closed -- the test is `'open' === comboMode`, not
  // `'closed' !== comboMode`, so an unrecognised string does not accidentally open the combo.
  const combo = {
    id: 'c', c: 'own', w: 60, h: 60,
    _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'ocFill' },
  };
  for (const mode of ['closed', 'weird', 'OPEN']) {
    const size = B.getWidgets(combo, false, mode).nodeSize;
    assert.deepStrictEqual(size, { width: 60, height: 60 }, `mode ${JSON.stringify(mode)} is closed`);
  }
  // A FALSY mode is no mode at all -- the guard is `item._combo && comboMode`, so an empty string does not
  // override the model the way `'closed'` does. Pinned as written: it is the kind of asymmetry a caller
  // passing a computed mode would trip over.
  for (const falsy of ['', undefined, null, 0, false]) {
    assert.deepStrictEqual(B.getWidgets(combo, false, falsy).nodeSize, { width: 200, height: 200 },
      `mode ${JSON.stringify(falsy)} defers to the model`);
  }
  assert.deepStrictEqual(B.getWidgets(combo, false, 'open').nodeSize, { width: 200, height: 200 });
  assert.deepStrictEqual(B.getWidgets(combo).nodeSize, { width: 200, height: 200 },
    'and no mode at all follows the model');
}

// --- bodyContent on an open combo -----------------------------------------------------------------
{
  // An open combo shows its CHILDREN, so it never draws content -- even when the item carries an image or
  // a font icon. The guard is at the top of `bodyContent`, before either is looked at.
  const withImage = {
    id: 'c', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f' }, u: 'pic.png',
  };
  assert.strictEqual(B.getWidgets(withImage).body.content, undefined, 'no image on an open combo');
  const withIcon = {
    id: 'c', _combo: { open: true, comboScale: 1 }, oc: { w: 200, h: 200, c: 'f' },
    fi: { t: 'A', c: 'red' },
  };
  assert.strictEqual(B.getWidgets(withIcon).body.content, undefined, 'nor a font icon');
  // The same items CLOSED do draw their content, which is the control.
  assert.ok(B.getWidgets({ ...withImage, _combo: { open: false, comboScale: 1 } }).body.content);
}

// --- an icon on a node whose size is NOT resolvable but is not square -----------------------------
{
  // `iconContent`'s size is `hasResolvableSize(item) ? Math.min(width, height) : width`. Reaching the
  // `width` arm with `width !== height` needs a node that fails `hasResolvableSize` -- no usable `w`/`h`
  // and not an open combo -- yet still gets a non-square size, which happens only when `comboMode` opens a
  // CLOSED combo: `isOpenComboIn` then reports open and `nodeSize` takes the `oc` dimensions, while
  // `hasResolvableSize` looks at `isOpenCombo` and sees a closed one.
  const combo = {
    id: 'n', _combo: { open: false, comboScale: 1 }, oc: { w: 200, h: 100 }, fi: { t: 'A', c: 'red' },
  };
  const rect = builderWith({ combos: { shape: 'rectangle' } });
  const content = rect.getWidgets(combo, false, 'open').body.content;
  assert.strictEqual(content.isFontIcon, true);
  assert.strictEqual(content.size, 100,
    'the half-WIDTH, not the smaller half-extent, because hasResolvableSize is false here');
  assert.strictEqual(content.fontFamily, 'Icons', 'the icon font, not the text font');
  // And with usable dimensions the other arm takes the smaller of the two.
  const sized = rect.getWidgets({ id: 'n', w: 200, h: 100, fi: { t: 'A', c: 'red' } });
  assert.strictEqual(sized.body.content.size, 50, 'min(100, 50)');
}

// --- getLabels with no canvas ---------------------------------------------------------------------
{
  // The guard returns an empty list rather than measuring against nothing. Driven with an item that DOES
  // have a label, since an item with none produces an empty list either way -- which is why the existing
  // no-canvas case could not see the guard removed.
  const bare = createNodeWidgetBuilder(unicode);
  assert.deepStrictEqual(bare.getLabels({ id: 'n', type: 'node', t: 'hello' }, false), [],
    'no canvas, no labels -- and no attempt to measure');
  assert.deepStrictEqual(bare.getLabels({ id: 'n', type: 'node', t: 'hello' }, false, true), []);
  // With a canvas the same item produces one.
  assert.strictEqual(B.getLabels({ id: 'n', type: 'node', t: 'hello' }, false).length, 1);
}

// --- the style overlay does not touch the caller's item -------------------------------------------
{
  // `styleOverItem` clones before it writes, so selecting a node does not restyle the model's copy of it.
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, fc: 'own', t: 'hi' };
  const before = JSON.stringify(node);
  const selected = B.getTransientWidgets(node, true, false);
  assert.strictEqual(node.fc, 'own', "the item's own font colour is untouched");
  assert.strictEqual(node._noHalos, undefined, 'and no overlay field is left on it');
  assert.strictEqual(JSON.stringify(node), before, 'nothing at all changed');
  assert.strictEqual(selected.labels[0].content[0].colour, 'selFont',
    'while the overlay did get the selection colour');
}
{
  // The `oc` overlay branch is the one place styleOverItem does more than a top-level assignment:
  //   styled.oc = applyDefaults(overrides.oc, styled.oc || {})
  // The concern behind the `NW21-style-no-clone` mutant (`cloneDeep(item, ...)` -> `{ ...item }`) is
  // that a SHALLOW copy would share the caller's nested `oc` object, so this branch could restyle the
  // model's copy. It does not, and this pins WHY it does not from the caller's side: `applyDefaults`
  // clones its own first argument and reads its second, and the result is REASSIGNED to `styled.oc`
  // rather than merged into the existing object. So the caller's `oc` — including a nested `re` — is
  // observably unchanged after a select. This is the deepest write the overlay makes, and the mutant
  // survives it precisely because the write is a reassignment, not an in-place mutation; the mutant
  // is therefore equivalent (see GAPS.md), and this assertion is what keeps that a fact rather than an
  // assumption about the caller's data.
  const oc = { c: 'comboFill', re: { keep: 'me' } };
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, oc };
  const ocBefore = JSON.stringify(oc);
  B.getTransientWidgets(node, true, false);
  assert.strictEqual(node.oc, oc, "the caller's oc object is still the same reference");
  assert.strictEqual(node.oc.re.keep, 'me', 'and its nested contents are untouched');
  assert.strictEqual(JSON.stringify(oc), ocBefore, 'nothing inside oc changed');
}
{
  // The clone SKIPS the caller's `d` data object, sharing it by reference. That is why a cyclic `d` --
  // which a caller can easily produce, since `d` is arbitrary -- does not blow the stack.
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, d: {} };
  node.d.self = node.d;
  node.d.item = node;
  assert.doesNotThrow(() => B.getTransientWidgets(node, true, false),
    'a cyclic data object is shared, not recursed into');
  // A large plain `d` is likewise not copied, which is the performance half of the same decision.
  const withData = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, d: { list: [1, 2, 3] } };
  assert.doesNotThrow(() => B.getTransientWidgets(withData, true, false));
}

// --- _noHalos is carried across only for the DEFAULT overlay --------------------------------------
{
  // A caller-supplied selected style decides its own halos, so `_noHalos` is only propagated when the
  // overlay is the built-in one. The two cases produce different halo lists, which is the only way to see
  // it -- and `undefined` versus `[]` is the distinction, so a truthiness check would miss it.
  const node = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, _noHalos: true, ha: [{ r: 40, c: 'h' }] };
  assert.strictEqual(B.getTransientWidgets(node, true, false).halos, undefined,
    'the default overlay carries _noHalos across, so no halos are described');
  const custom = builderWith({ selectedNode: { fc: 'customFont' } });
  assert.deepStrictEqual(custom.getTransientWidgets(node, true, false).halos, [],
    'a caller-supplied style does NOT, so the halo pass runs and finds none it wants');
  // A node without `_noHalos` gets its halos either way, which is the control.
  const haloed = { id: 'n', type: 'node', c: 'red', w: 100, h: 100, ha: [{ r: 40, c: 'h' }] };
  assert.deepStrictEqual(B.getTransientWidgets(haloed, true, false).halos, [],
    'nothing is suppressed when the item does not ask for it');
}

// --- the self-link anchor when the glyph layer supplies one ---------------------------------------
{
  // With `selfLinks` on, the glyph layer returns its own anchor and the synthesised one is not used at
  // all. The synthesised anchor has `w: true` and `y: 0`; the supplied one does not, so the two are
  // distinguishable without knowing the exact coordinates.
  const withSelfLinks = builderWith({ selfLinks: true });
  const supplied = withSelfLinks.getWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'lbl' })._sl;
  assert.strictEqual(supplied.w, false, "the glyph layer's own anchor, which does not set `w`");
  assert.notStrictEqual(supplied.y, 0, 'and which offsets vertically as well');
  assert.strictEqual(supplied.x, -47);
  assert.strictEqual(supplied.y, -47);
  // With `selfLinks` off there is no supplied anchor, so the synthesised one is used.
  const synthesised = B.getWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'lbl' })._sl;
  assert.strictEqual(synthesised.w, true);
  assert.strictEqual(synthesised.y, 0, 'the synthesised anchor is purely horizontal');
  assert.strictEqual(synthesised.e, 1);
  assert.ok(synthesised.x < 0, 'and sits to the LEFT of the first label');
  assert.strictEqual(synthesised.x, -20,
    'half the laid-out label width, plus a default glyph radius and the border steps');
}

// --- an open combo's shape fields feed the glyph layer --------------------------------------------
{
  // `shape.openCombo` carries the combo's own half-extents and its MEAN radius -- `(w + h) / 4`, which is
  // the average of the two half-extents rather than of the two extents. The glyph layer places glyphs
  // around it, so the figures are observable through where the glyphs land.
  const combo = {
    id: 'c', _combo: { open: true, comboScale: 1 },
    oc: { w: 400, h: 200, c: 'f', g: [{ p: 'ne', c: 'g' }] },
  };
  const rect = builderWith({ combos: { shape: 'rectangle' } });
  const glyphs = rect.getWidgets(combo).glyphs;
  assert.ok(glyphs && glyphs.length === 1, 'one glyph on the combo');
  const round = B.getWidgets(combo).glyphs;
  assert.ok(round && round.length === 1);
  // The circular combo mirrors its width, so its glyph sits further out than the rectangular one's.
  assert.notStrictEqual(round[0].y, glyphs[0].y,
    'the two shapes place the same glyph differently, so the half-extents are read');
  // Doubling the combo's height moves the glyph, which is what pins `halfHeight` and `meanRadius`.
  const taller = { ...combo, oc: { ...combo.oc, h: 400 } };
  assert.notStrictEqual(rect.getWidgets(taller).glyphs[0].y, glyphs[0].y);
  assert.notStrictEqual(rect.getWidgets(taller).glyphs[0].r, glyphs[0].r,
    'and the mean radius, which sizes it');
}

// --- the font defaults are handed to the glyph layer in the right slots ---------------------------
{
  // `{ text, icon }`, not `{ icon, text }`. A glyph with a font icon renders in the ICON family and a
  // glyph with text in the TEXT family, so swapping the two is visible on a node carrying both.
  const node = {
    id: 'n', type: 'node', c: 'red', w: 100, h: 100,
    g: [{ p: 'ne', t: 'A', c: 'g' }, { p: 'sw', fi: { t: 'B' }, c: 'g' }],
  };
  const distinct = builderWith({ fontFamily: 'TEXTFONT', iconFontFamily: 'ICONFONT' });
  const [textGlyph, iconGlyph] = distinct.getWidgets(node).glyphs;
  assert.strictEqual(textGlyph.content.text, 'A');
  assert.strictEqual(textGlyph.content.isFontIcon, undefined, 'a plain text glyph');
  assert.strictEqual(textGlyph.content.fontFamily, 'TEXTFONT',
    'a text glyph renders in the TEXT family');
  assert.strictEqual(iconGlyph.content.text, 'B');
  assert.strictEqual(iconGlyph.content.isFontIcon, true);
  assert.strictEqual(iconGlyph.content.fontFamily, 'ICONFONT',
    'and a font-icon glyph in the ICON family -- so the two slots are not interchangeable');
  // The node's own body content uses the icon family too, which is the third reader of the pair.
  assert.strictEqual(
    distinct.getWidgets({ id: 'n', w: 200, h: 100, fi: { t: 'A', c: 'red' } }).body.content.fontFamily,
    'ICONFONT');
  assert.strictEqual(
    distinct.getWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'x' })
      .labels[0].content[0].fontFamily,
    'TEXTFONT');
}

// --- setOptions' font fallbacks -------------------------------------------------------------------
{
  // Both families fall back to the same shipped default when the chart does not name one, and they fall
  // back INDEPENDENTLY -- the icon family does not borrow the text family.
  const neither = createNodeWidgetBuilder(unicode);
  neither.setOptions({ ...CHART_OPTIONS, fontFamily: undefined, iconFontFamily: undefined });
  neither.setCanvas(ctx);
  assert.strictEqual(
    neither.getWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'x' })
      .labels[0].content[0].fontFamily,
    'sans-serif', 'the shipped fallback, not undefined');

  const textOnly = createNodeWidgetBuilder(unicode);
  textOnly.setOptions({ ...CHART_OPTIONS, fontFamily: 'Georgia', iconFontFamily: undefined });
  textOnly.setCanvas(ctx);
  assert.strictEqual(
    textOnly.getWidgets({ id: 'n', w: 200, h: 100, fi: { t: 'A', c: 'red' } }).body.content.fontFamily,
    'sans-serif', 'the icon family does NOT borrow the text family');
  assert.strictEqual(
    textOnly.getWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, t: 'x' })
      .labels[0].content[0].fontFamily,
    'Georgia', 'while the text family is the one that was given');
}

// --- the bubble's placement, as exact coordinates -------------------------------------------------
{
  // The existing bubble cases assert that the three clearances DIFFER from one another, which is true of
  // any three distinct wrong answers. These pin the actual numbers, which is what makes the sign of each
  // offset, the fixed horizontal 2, the `+ 4` gap and the font-size fallback load-bearing.
  const box = item => {
    const { bubble } = B.getWidgets(item);
    return { x1: bubble.x1, y1: bubble.y1 };
  };
  const bu = { t: 'note' };

  // 1. A BODIED node clears its half-height, and only that: doubling the height doubles the clearance.
  assert.deepStrictEqual(box({ id: 'n', type: 'node', c: 'red', w: 100, h: 100, bu }),
    { x1: 2.5, y1: -93.5 });
  assert.deepStrictEqual(box({ id: 'n', type: 'node', c: 'red', w: 100, h: 200, bu }),
    { x1: 2.5, y1: -143.5 }, 'fifty more of clearance for fifty more of half-height');
  // The horizontal offset is a fixed 2 regardless -- a bubble is always above or below, never beside.
  assert.strictEqual(box({ id: 'n', type: 'node', c: 'red', w: 400, h: 100, bu }).x1, 2.5,
    'a much wider node does not move the bubble sideways');

  // 2. A BODYLESS node with labels clears the labels plus a gap of 4.
  assert.deepStrictEqual(box({ id: 'n', type: 'node', w: 100, h: 100, t: 'label', bu }),
    { x1: 2.5, y1: -54.5 });

  // 3. With neither, it clears ONE FONT SIZE -- the item's own if it has one.
  assert.deepStrictEqual(box({ id: 'n', type: 'node', w: 100, h: 100, bu }),
    { x1: 2.5, y1: -57.5 }, 'the default font size');
  assert.deepStrictEqual(box({ id: 'n', type: 'node', w: 100, h: 100, fs: 30, bu }),
    { x1: 2.5, y1: -73.5 }, "and the item's own font size when it has one, not the default");
}
{
  // `'s'`-PREFIXED positions hang BELOW, and the test is on the first character -- so `'se'` and `'sw'`
  // hang below as well as `'s'`, while `'ne'` does not. Three positions, three exact answers.
  const y1 = position => B.getWidgets({
    id: 'n', type: 'node', w: 100, h: 100, t: 'label', bu: { t: 'note', p: position },
  }).bubble.y1;
  assert.ok(Math.abs(y1('s') - 27.62) < 1e-9, 'due south hangs below');
  assert.ok(Math.abs(y1('se') - 27.62) < 1e-9, 'and so does south-east, by the first character');
  assert.ok(Math.abs(y1('sw') - 27.62) < 1e-9);
  assert.strictEqual(y1('ne'), -54.5, 'while north-east sits above');
  assert.strictEqual(y1('n'), -54.5);
  assert.strictEqual(y1(undefined), -54.5, 'and no position at all is above');
  // Above and below are on opposite sides of the anchor, which is the whole point of the distinction.
  assert.ok(y1('se') > 0 && y1('ne') < 0);
}
{
  // The bubble's fonts come from the same `{text, icon}` pair as everything else, in the same slots.
  const distinct = builderWith({ fontFamily: 'TXT', iconFontFamily: 'ICO' });
  const textBubble = distinct.getWidgets({
    id: 'n', type: 'node', c: 'red', w: 100, h: 100, bu: { t: 'note' },
  }).bubble;
  assert.strictEqual(textBubble.textContent[0].content.fontFamily, 'TXT',
    'the bubble text renders in the TEXT family');
}

{
  // `e: 0` on a node with no usable dimensions: the FALLBACK DIAMETER uses `item.e || 1`, so a zero scale
  // gives the default circle rather than a zero-sized one, and `scaleFactorToApply` likewise reports 1.
  // (The `shape.e` field beside it is `item.e ?? 1` and has no reader -- see the survivor note.)
  const zeroed = B.getWidgets({ id: 'n', type: 'node', c: 'red', e: 0 });
  assert.deepStrictEqual(zeroed.nodeSize, { width: 2 * BASE_RADIUS, height: 2 * BASE_RADIUS },
    'the default circle, whatever `e` says -- the size is fixed and `e` is applied downstream');
  assert.strictEqual(zeroed.scaleFactorToApply, 1, 'and a zero scale factor reads as unset here');
  const doubled = B.getWidgets({ id: 'n', type: 'node', c: 'red', e: 2 });
  assert.deepStrictEqual(doubled.nodeSize, { width: 2 * BASE_RADIUS, height: 2 * BASE_RADIUS },
    'the size does not change');
  assert.strictEqual(doubled.scaleFactorToApply, 2, 'while a real scale factor is reported');
}

// --- the donut's shape probe is asked about the node's ACTUAL restriction --------------------------
{
  // `donutFor` passes `hasResolvableSize(item)` to `resolveNodeShape` as its `restricted` argument, and
  // that argument changes the answer: a node whose size is NOT resolvable is drawn as a circle and so keeps
  // its donut, while the same node with a resolvable auto size and `sq` set becomes a box and loses it.
  const donut = { w: 5, bw: 1, b: 'x', c: ['a', 'b'], v: [1, 1] };
  assert.notStrictEqual(B.getWidgets({ id: 'n', c: 'red', h: 60, donut }).donut, undefined,
    'one usable dimension is not a resolvable size, so this is a circle and keeps its ring');
  assert.strictEqual(
    B.getWidgets({ id: 'n', c: 'red', w: 'auto', h: 'auto', sq: true, donut }).donut, undefined,
    'while a resolvable size with `sq` makes it a box, whose ring is drawn as arcs instead');
}

// --- the selection outline keeps the body's corner radii ------------------------------------------
{
  // A rectangular selection border repeats the body's own corners, so it hugs a rounded node instead of
  // squaring it off.
  const rounded = B.getTransientWidgets(
    { id: 'n', type: 'node', c: 'red', w: 100, h: 60, borderRadius: [5, 6, 7, 8] }, true, false,
  );
  assert.deepStrictEqual(rounded.selectionBorder[0].cornerRadii, [5, 6, 7, 8]);
  const square = B.getTransientWidgets({ id: 'n', type: 'node', c: 'red', w: 100, h: 60 }, true, false);
  assert.strictEqual(square.selectionBorder[0].cornerRadii, undefined,
    'and a square node gets none, rather than a default set');
}

// --- a builder that has never been given options is still usable ----------------------------------
{
  // Every case above calls `setOptions` first, so the constructor's SEEDED defaults were dead. They are
  // not decoration: `chartApi` builds the widget builder before the chart's options exist, and a caller
  // measuring a node before `load` gets these.
  const bare = createNodeWidgetBuilder(unicode);
  bare.setCanvas(ctx);
  // `truncateLabel` seeds to FALSE, so a hovered node has no truncated label to reveal and gets no
  // transient widgets at all. Seeded `true` would produce a whole widget set for every hover.
  assert.strictEqual(bare.getTransientWidgets({ id: 'n', t: 'a long label' }, false, true), undefined,
    'nothing is truncated by default, so hovering reveals nothing');
  // The two selection colours seed to distinct values and are NOT interchangeable: the font colour goes
  // into the label and the selection colour into the fill and the outline.
  const selected = bare.getTransientWidgets({ id: 'n', t: 'a', c: 'plain', w: 40, h: 40 }, true, false);
  assert.strictEqual(selected.labels[0].content[0].colour, NAMED_COLORS.white,
    'the seeded FONT colour goes into the label text');
  assert.strictEqual(selected.selectionBorder[0].border.colour, NAMED_COLORS.edit,
    'and the seeded selection colour into the outline -- the two are not interchangeable');
  assert.notStrictEqual(NAMED_COLORS.edit, NAMED_COLORS.white,
    'the two seeds differ, which is what makes the assertions above separating');
}
{
  // `truncateLabels: null` -- a caller clearing the option rather than omitting it. The read is
  // `chartOptions.truncateLabels?.showOnHover`, which yields `undefined` for null; the `&&` paraphrase
  // yields `null`, and `undefined === showOnHover` is then false, so hover-reveal would be switched OFF
  // by an option that says nothing about it.
  const nulled = builderWith({ truncateLabels: null, truncateLabel: undefined });
  assert.strictEqual(nulled.getTransientWidgets({ id: 'n', t: 'a' }, false, true), undefined,
    'with nothing truncated there is still nothing to reveal');
  // The witness has to have truncation ON, so the hover flag is actually consulted.
  const truncating = builderWith({ truncateLabels: { maxLength: 3 } });
  assert.ok(truncating.getTransientWidgets({ id: 'n', t: 'abcdefgh' }, false, true),
    'a truncated label IS revealed on hover');
  // And an explicit `showOnHover: false` turns it off -- which is the branch that has to stay reachable.
  const noHover = builderWith({ truncateLabels: { maxLength: 3, showOnHover: false } });
  assert.strictEqual(noHover.getTransientWidgets({ id: 'n', t: 'abcdefgh' }, false, true), undefined,
    'unless the caller says not to');
}

// --- a border with no width takes the default ------------------------------------------------------
{
  // `b` without `bw`. Every sized-border case above supplies a `bw`, so `border.width || defaultBorderWidth`
  // was a disabled branch -- and the width feeds the body's outer extent, so an undefined one makes the
  // whole descriptor NaN.
  const widgets = B.getWidgets({ id: 'n', t: 'a', b: 'red', w: 40, h: 40 });
  assert.strictEqual(widgets.body.border.width, DEFAULT_BW,
    'an unspecified border width defaults rather than staying undefined');
  assert.strictEqual(widgets.selectionWidth, DEFAULT_BW, 'and the selection follows it');
  assert.strictEqual(widgets.body.x1, -(20 + DEFAULT_BW),
    'the body grows by the full border width on each side, so the number has to be real');
}

// --- the selection outline's width is the node's, not the default ----------------------------------
{
  // `selectionWidth` tracks the border, and the outline is drawn at that width. With a 4-wide border the
  // default and the real value coincide, so this needs a border that is not 4.
  const thick = B.getTransientWidgets({ id: 'n', t: 'a', b: 'red', bw: 9, w: 40, h: 40 }, true, false);
  assert.strictEqual(thick.selectionWidth, 9);
  assert.strictEqual(thick.selectionBorder[0].border.width, 9,
    'the highlight is as thick as what it is outlining, not a fixed 4');
  assert.notStrictEqual(9, DEFAULT_BW);
}

// --- an open combo's corner radii come from its OPEN style -----------------------------------------
{
  // A combo carries a closed `borderRadius` and an open one, and while open it is the open one that is
  // drawn. Both have to be present and different for the read to be observable.
  const rectCombos = builderWith({ combos: { shape: 'rectangle' } });
  const combo = {
    id: 'c', t: 'a', borderRadius: [3, 3, 3, 3], sh: 'box', c: 'own',
    _combo: { open: true, comboScale: 1 },
    oc: { w: 200, h: 120, c: 'f', borderRadius: [9, 9, 9, 9] },
  };
  assert.deepStrictEqual(rectCombos.getWidgets(combo).body.cornerRadii, [9, 9, 9, 9],
    "the OPEN style's radii, not the node's own");
  assert.deepStrictEqual(rectCombos.getWidgets(combo, false, 'closed').body.cornerRadii,
    [3, 3, 3, 3], "and a combo drawn closed uses its own");
}

// --- an open combo's glyphs are placed against its OPEN extents ------------------------------------
{
  // `shape.openCombo` carries three derived numbers -- `halfWidth`, `halfHeight` and `meanRadius` -- and
  // the glyph placement reads a different one depending on the shape. A rectangular combo uses the
  // half-extents; a circular one uses the mean radius. Nothing asserted any of them, so all three could
  // be off by a factor of two.
  const combo = {
    id: 'c', t: 'a', _combo: { open: true, comboScale: 1 },
    oc: { w: 400, h: 200, c: 'f', g: [{ p: 'ne', c: 'g' }] },
  };
  const rectCombos = builderWith({ combos: { shape: 'rectangle' } });
  const rectGlyph = rectCombos.getWidgets(combo).glyphs[0];
  // The north-east glyph sits just outside the half-extents -- not outside the full width and height.
  assert.ok(rectGlyph.x > 200 && rectGlyph.x < 215,
    `a rectangular combo's glyph is placed against the HALF width (got ${rectGlyph.x})`);
  assert.ok(-rectGlyph.y > 100 && -rectGlyph.y < 110,
    `and against the half height (got ${rectGlyph.y})`);
  // `meanRadius` is the (width + height) / 4 the glyph SIZER grows glyphs by -- a quarter of the sum, not
  // a half of it. It reaches `effectiveScale` as the input to a logistic, so a doubled value inflates
  // every glyph in every open combo. Nothing measured a glyph's radius inside a combo before.
  assert.strictEqual(rectGlyph.r, 11.497193813749984,
    'the glyph is grown by the mean of the two half-extents, 150');
  assert.ok(rectGlyph.r > 10,
    'which is more than the ordinary radius, so the growth is live rather than inert');
  const circleGlyph = B.getWidgets(combo).glyphs[0];
  assert.strictEqual(circleGlyph.r, rectGlyph.r,
    'and the mean radius does not depend on the shape');
  // A circle's is placed on a circle of the MEAN radius, (400 + 200) / 4 = 150, at 45 degrees: so both
  // coordinates are near 150 * cos(45) plus the glyph's own overhang, and equal to each other.
  assert.ok(Math.abs(circleGlyph.x + circleGlyph.y) < 1e-9,
    'a circular combo places on the diagonal');
  assert.ok(circleGlyph.x > 140 && circleGlyph.x < 150,
    `and against the mean radius of 150 (got ${circleGlyph.x})`);
  assert.ok(circleGlyph.x < rectGlyph.x,
    'the two derivations differ, which is what makes each assertion separating');
}

// --- a half-open combo interpolates from its CLOSED auto size --------------------------------------
{
  // While a combo animates open, its size is interpolated from the closed auto size toward the open one.
  // `autoSizeFromLabels`' auto branch is reached ONLY from here, so a combo that is auto on one axis is
  // the only witness for it -- and a half-auto one separates the two axes.
  const rectCombos = builderWith({ combos: { shape: 'rectangle' } });
  const base = {
    id: 'c', t: 'a very long combo label indeed here', _combo: { open: true, comboScale: 0.5 },
    oc: { w: 400, h: 200, c: 'f' },
  };
  // Explicit width, auto height: the closed width is 60 as given, and the closed height comes from the
  // labels, floored to the 54 minimum. Halfway to 400 x 200 is 230 x 127.
  const halfAutoHeight = rectCombos.getWidgets({ ...base, w: 60, h: 'auto' }).nodeSize;
  assert.deepStrictEqual(halfAutoHeight, { width: 230, height: 127 },
    'the explicit axis keeps its own closed value and the auto one comes from the labels');
  // Auto width, explicit height: now it is the WIDTH that comes from the labels, and it is much wider
  // than 54 -- so the two axes cannot be reading the same number.
  const halfAutoWidth = rectCombos.getWidgets({ ...base, w: 'auto', h: 30 }).nodeSize;
  assert.ok(halfAutoWidth.width > 200,
    `the label-derived width is large (got ${halfAutoWidth.width})`);
  assert.strictEqual(halfAutoWidth.height, 115, 'while the explicit height interpolates from 30');
  assert.notStrictEqual(halfAutoWidth.width, halfAutoHeight.width);
}
{
  // A half-open CIRCULAR combo stays round throughout the animation: the interpolated height is the
  // interpolated WIDTH, not an interpolation of the heights. With a non-square `oc` and a non-square
  // closed size the two answers differ, which they did not in any square fixture.
  const half = {
    id: 'c', t: 'a very long combo label indeed here', w: 60, h: 'auto',
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 200, c: 'f' },
  };
  const size = B.getWidgets(half).nodeSize;
  assert.strictEqual(size.width, 230);
  assert.strictEqual(size.height, size.width,
    'the height mirrors the width, so a circle animating open never goes oval');
  assert.notStrictEqual(size.height, 127,
    'and specifically it is NOT the interpolation a rectangle would get');
}
{
  // `shape.e` has exactly one consumer in the whole pipeline -- the radial slack a half-open combo's
  // glyphs are pushed out by -- so `e: 0` is the only input that separates `item.e ?? 1` from
  // `item.e || 1`. Measured rather than reasoned: with `e: 0` the glyph's own scale collapses.
  const rectCombos = builderWith({ combos: { shape: 'rectangle' } });
  const half = e => rectCombos.getWidgets({
    id: 'c', t: 'a', w: 'auto', h: 'auto', e,
    _combo: { open: true, comboScale: 0.5 }, oc: { w: 400, h: 200, c: 'f', g: [{ p: 'ne', c: 'g' }] },
  }).glyphs[0];
  const zero = half(0);
  const one = half(1);
  assert.notStrictEqual(zero.x, one.x,
    'a scale of ZERO is a real scale and is not defaulted to 1');
  assert.strictEqual(zero.border.width, 0, 'it collapses the glyph border');
  assert.ok(one.border.width > 0);
}

// --- redundancies, pinned rather than tidied -------------------------------------------------------
{
  // The module header already records three provably-equivalent survivors. A second, larger mutant set
  // found several more, and they are recorded here because each looks like a bug on a first read:
  //
  //  1. `options.combos.shape` only ever matters when it is exactly `'rectangle'` -- `resolveNodeShape`
  //     tests for that one string -- so `'circle'` and `'box'` are interchangeable.
  assert.strictEqual(
    builderWith({ combos: { shape: 'box' } }).getWidgets(
      { id: 'c', t: 'a', _combo: { open: true, comboScale: 1 }, oc: { w: 80, h: 40, c: 'f' } },
    ).body.type,
    builderWith({ combos: { shape: 'circle' } }).getWidgets(
      { id: 'c', t: 'a', _combo: { open: true, comboScale: 1 }, oc: { w: 80, h: 40, c: 'f' } },
    ).body.type,
    "any combos shape other than 'rectangle' resolves to a circle",
  );
  //  2. `shape.openCombo.halfWidth` and `.halfHeight` have NO consumer -- the glyph and label builders
  //     read the top-level `shape.halfWidth`, and only `meanRadius` and `comboScale` are taken off the
  //     `openCombo` sub-object. They are carried because the artifact carries them.
  //  3. `border.width || defaultBorderWidth` cannot fire: `makeBorderDescriptor` already defaults `bw`
  //     to `STYLE.defaultBorderWidth`, and returns a descriptor only when `hasVisibleBorder` -- which
  //     requires `width > 0`. So the width is always a positive number by then.
  assert.strictEqual(B.getWidgets({ id: 'n', t: 'a', b: 'red', bw: 0, w: 40, h: 40 }).body,
    undefined, 'a zero-width border is no border at all -- and with no fill, no body either');
  //  4. `nodeSize`'s closing `width ?? 0` cannot fire either, for the reason the header gives for
  //     `|| 0`: that return is reached only when `hasUsableDimensions` held for both dimensions, so each
  //     is `'auto'` -- already replaced above -- or a non-NaN number.
  //  5. `getTransientWidgets`' opening `if (!selected && !hovered) return undefined` is redundant: with
  //     both false the `if (selected)` block is skipped and `showFullLabel` is falsy, so the closing
  //     expression returns `undefined` anyway. Kept because it says what it means.
  assert.strictEqual(B.getTransientWidgets({ id: 'n', t: 'a' }, false, false), undefined);
}

console.log('MODULE: all assertions passed');
