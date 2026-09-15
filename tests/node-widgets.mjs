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
import { createNodeWidgetBuilder } from '../src/nodeWidgetBuilder.js';
import { NAMED_COLORS } from '../src/color.js';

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

console.log('MODULE: all assertions passed');
