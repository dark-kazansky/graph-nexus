/**
 * Persisted suite for `src/labelObject.js` (`createLabel`, artifact `II` at 22706).
 *
 * ### Why this is its own file
 * The queue nominated `label-layout.mjs`, which is a suite for `buildLabelWidgets`. It imports
 * `createLabel` and uses it as a **fixture builder** — `labelsFor` constructs a chain of label objects so
 * that `buildLabelWidgets` has something to lay out — and every assertion there is about the widget
 * definitions that come out the far end. Measured against it, 119 of this module's 161 mutants survive:
 * the font resolution, all three memoisation caches, the padding and margin scaling, the text-run
 * offsets, the two `getLastDefined*` walks, `isOutside`'s inheritance arms, and eleven of the nineteen
 * interface methods are never observed at all. A label object is a *stateful measuring instrument*, and
 * the only way to characterise it is to drive it directly.
 *
 * ### The shape, and why the order of calls is the contract
 * A label's size and its position are mutually dependent: it may stretch to fill whatever space it is
 * given, so the caller must hand it an available size before it can report its own. So the protocol is
 * build, `setAvailableSize`, then `getSize`/`toLabelDefinition` — and everything expensive is memoised
 * and thrown away by `setAvailableSize` **only when the size actually changes**. Three separate caches,
 * all cleared together, and the equality test is on width and height rather than object identity because
 * callers rebuild the size object every frame.
 *
 * ### What is worth pinning
 *
 *  - **`isSpecified` treats a `NaN` number as absent** but `0` and `''` as present. That is not
 *    `coreUtils.isDefined` and not a truthiness test, and the `NaN` arm is what makes it right for a
 *    position: a numeric position that failed to parse must be no position rather than a coordinate.
 *  - **`isDisjoint`'s short-circuit order is load-bearing.** `!isSpecified(position)` is the *first*
 *    operand of clause 2, which is what stops `position.vertical` being read when `position` is
 *    `undefined` — and a label with no position at all is the common case.
 *  - **Three resolution walks that differ over one string.** `getLastDefinedVertical` chases both
 *    `'next'` and `'inherit'`; `getLastNonInheritedVertical` chases only `'inherit'` and treats
 *    `'next'` as an answer. `buildLabelWidgets` needs exactly that distinction, and it is the entire
 *    reason both exist.
 *  - **Font resolution mixes `??` and `||` deliberately.** `bold` uses `??`, so an explicit `fb: false`
 *    on the label beats a bold item; colour and family use `||`, so an empty string reads as absent.
 *  - **A font icon is fitted to the glyph's diagonal, not its box**, and takes its family from the
 *    chart's *icon* family — but only after the label's own `ff`.
 *  - **Padding grows by the border width rather than being replaced by it**, and both padding and margin
 *    are scaled while the border width is not.
 *  - **An empty label collapses on a stretching axis only.** Without that a blank label would claim its
 *    full stretched extent and shove its neighbours around. The emptiness test is on the joined wrapped
 *    lines, so pure whitespace counts as empty.
 *
 * ### One transcribed defect, pinned
 * `positionResolvingNext` resolves `'next'` against the previous label; with **no** previous label it
 * resolves to `undefined`, and `isOutside` then calls `.includes` on it. A first label positioned
 * `'next'` therefore throws. Left as found — the alternative readings are not recoverable from the
 * artifact — and asserted as a throw so a future repair is deliberate.
 *
 * Run: node core-label-object.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createLabel } from '../src/text/labelObject.js';
import { COMPASS_DIRECTIONS, STYLE } from '../src/core/constants.js';
import { DEFAULT_FONT_SIZE, FALLBACK_FONT_FAMILY } from '../src/chart/textMeasurement.js';
import { LABEL_BOX_DEFAULTS } from '../src/items/styleProperties.js';

const { defaultBorderWidth, textPaddingFactor } = STYLE;

globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement() {
    return {
      style: {}, appendChild() {}, removeChild() {},
      set innerHTML(_v) {}, offsetHeight: 10, parentNode: null, parentElement: null,
    };
  },
};

/**
 * A measurement context with a per-character width that DEPENDS ON THE FONT SIZE.
 *
 * A double returning a constant width — as the sibling suite's does — cannot see the font size reaching
 * the measurer at all, which is most of what this module computes. Here a character is `size / 2` wide,
 * and bold adds a tenth, so the bold flag is visible too.
 */
const ctx = {
  font: '',
  measureText(text) {
    return { width: String(text).length * (this.lastSize / 2) * (this.lastBold ? 1.1 : 1) };
  },
};
/**
 * `measureText` in `textMeasurement.js` sets `context.font` before measuring, so the size and weight
 * arrive through that string. Parsing it is what lets the double depend on them.
 */
Object.defineProperty(ctx, 'font', {
  set(value) {
    const match = /(\d+(?:\.\d+)?)px/.exec(value);
    this.lastSize = match ? Number(match[1]) : DEFAULT_FONT_SIZE;
    this.lastBold = /bold/.test(value);
    this.lastFont = value;
  },
  get() { return this.lastFont || ''; },
});

const unicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
  unicodeAwareCharacters: t => [...String(t)],
};

const OPTIONS = { fontFamily: 'Arial', iconFontFamily: 'Icons', legacyShapeNodeBehaviour: false };

/** One label, with no previous. */
const labelOf = (style, { item = { id: 'n1' }, asOpenCombo = false, maxLength = false } = {}) =>
  createLabel(item, style, asOpenCombo, maxLength, ctx, OPTIONS, unicode, undefined);

/** A chain of labels, each knowing the one before it. */
const chainOf = (styles, { item = { id: 'n1' }, asOpenCombo = false } = {}) => {
  let previous;
  return styles.map((style) => {
    const label = createLabel(item, style, asOpenCombo, false, ctx, OPTIONS, unicode, previous);
    previous = label;
    return label;
  });
};

const UNBOUNDED = { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY };

/* ==================================================================== the interface */
{
  // NINETEEN METHODS, and the exact set is the contract -- three separate consumers destructure it and
  // one of them (`labelMetrics.js`) is already ported against it. Eight of these were reconstructed from
  // lost declarations, so a snapshot of the surface is the cheapest guard against one being dropped.
  const label = labelOf({ t: 'a' });
  assert.deepStrictEqual(Object.keys(label).sort(), [
    'applyScaleFactor', 'getBorderWidth', 'getDisjoint', 'getLastDefinedHorizontal',
    'getLastDefinedVertical', 'getLastNonInheritedVertical', 'getLayoutSize', 'getMargin',
    'getPosition', 'getPreviousLabel', 'getPushContent', 'getSize', 'getSizeWithMargin',
    'hasStretchHeight', 'hasStretchWidth', 'isAtCompassPoint', 'isOutside', 'setAvailableSize',
    'toLabelDefinition',
  ].sort());
  assert.strictEqual(Object.keys(label).length, 19);
}

/* ==================================================================== text and fonts */
{
  // THE FONT SIZE FALLS BACK label -> item -> library default, and the chain is asserted at each step
  // through a MEASURED WIDTH rather than by reading a private. Four characters at size/2 each.
  const widthOf = (style, item) => {
    const label = labelOf(style, { item });
    label.setAvailableSize(UNBOUNDED);
    return label.getSize().width;
  };
  const padding = LABEL_BOX_DEFAULTS.padding;
  const horizontalPad = padding.left + padding.right;
  assert.strictEqual(widthOf({ t: 'abcd', fs: 20 }, { id: 'n' }), 4 * 10 + horizontalPad,
    'the label\'s own size wins');
  assert.strictEqual(widthOf({ t: 'abcd' }, { id: 'n', fs: 30 }), 4 * 15 + horizontalPad,
    'then the item\'s');
  assert.strictEqual(widthOf({ t: 'abcd' }, { id: 'n' }), 4 * (DEFAULT_FONT_SIZE / 2) + horizontalPad,
    'then the library default');
  // A label size of 0 is a REAL size, not an absent one -- so the item's size must not shadow it.
  assert.strictEqual(widthOf({ t: 'abcd', fs: 0 }, { id: 'n', fs: 30 }), horizontalPad,
    'an explicit 0 beats the item');
}
{
  // BOLD USES `??`, colour and family use `||`. So an explicit `fb: false` on the label beats a bold
  // item, while an empty-string colour or family falls through to the item's. Three different operators'
  // worth of behaviour that a fixture supplying only truthy values cannot see.
  const boldWidth = (style, item) => {
    const label = labelOf(style, { item });
    label.setAvailableSize(UNBOUNDED);
    return label.getSize().width;
  };
  const plain = boldWidth({ t: 'abcd', fs: 20 }, { id: 'n' });
  const bold = boldWidth({ t: 'abcd', fs: 20, fb: true }, { id: 'n' });
  assert.ok(bold > plain, 'the bold flag reaches the measurer');
  // `fb: false` on the label OVERRIDES a bold item, which `||` would not do.
  assert.strictEqual(boldWidth({ t: 'abcd', fs: 20, fb: false }, { id: 'n', fb: true }), plain,
    'an explicit false beats a bold item');
  assert.strictEqual(boldWidth({ t: 'abcd', fs: 20 }, { id: 'n', fb: true }), bold,
    'while an absent flag inherits it');
}
{
  // THE FAMILY chain: label, then item, then chart options, then the hardcoded fallback -- and the
  // colour chain is label then item. Read off the definition's content runs, which is where they land.
  const runsOf = (style, item, options = OPTIONS) => {
    const label = createLabel(item, style, false, false, ctx, options, unicode, undefined);
    label.setAvailableSize(UNBOUNDED);
    return label.toLabelDefinition({ x: 0, y: 0 }).content;
  };
  assert.strictEqual(runsOf({ t: 'a', ff: 'Label' }, { id: 'n', ff: 'Item' })[0].fontFamily, 'Label');
  assert.strictEqual(runsOf({ t: 'a' }, { id: 'n', ff: 'Item' })[0].fontFamily, 'Item');
  assert.strictEqual(runsOf({ t: 'a' }, { id: 'n' })[0].fontFamily, 'Arial', 'the chart option');
  assert.strictEqual(runsOf({ t: 'a' }, { id: 'n' }, { fontFamily: undefined })[0].fontFamily,
    FALLBACK_FONT_FAMILY, 'and finally the hardcoded fallback');
  // An EMPTY STRING family falls through, because the operator is `||` and not `??`. That is the one
  // input separating the two, and it is why the module says "transcribed as found".
  assert.strictEqual(runsOf({ t: 'a', ff: '' }, { id: 'n', ff: 'Item' })[0].fontFamily, 'Item');
  assert.strictEqual(runsOf({ t: 'a', fc: '' }, { id: 'n', fc: 'red' })[0].colour, 'red');
  assert.strictEqual(runsOf({ t: 'a', fc: 'blue' }, { id: 'n', fc: 'red' })[0].colour, 'blue');
  // Bold is coerced to a real boolean on the way out, not passed through as whatever was supplied.
  assert.strictEqual(runsOf({ t: 'a', fb: 1 }, { id: 'n' })[0].bold, true);
  assert.strictEqual(runsOf({ t: 'a' }, { id: 'n' })[0].bold, false, 'not undefined');
}
{
  // A FONT ICON draws its first grapheme only, takes its colour and family from `fi`, and falls back to
  // the chart's ICON family rather than its text family -- but only after the label's own `ff`.
  const iconRuns = (style, options = OPTIONS) => {
    const label = createLabel({ id: 'n' }, style, false, false, ctx, options, unicode, undefined);
    label.setAvailableSize(UNBOUNDED);
    return label.toLabelDefinition({ x: 0, y: 0 }).content;
  };
  const runs = iconRuns({ fi: { t: 'AB' }, t: 'ignored', fs: 20 });
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].text, 'A', 'the FIRST character of the icon text, not all of it');
  assert.strictEqual(runs[0].isFontIcon, true);
  assert.strictEqual(runs[0].fontFamily, 'Icons', 'the chart\'s icon family');
  assert.strictEqual(iconRuns({ fi: { t: 'A', ff: 'IconFace' } })[0].fontFamily, 'IconFace');
  assert.strictEqual(iconRuns({ fi: { t: 'A' }, ff: 'LabelFace' })[0].fontFamily, 'LabelFace',
    'the label\'s own family still beats the icon default');
  assert.strictEqual(iconRuns({ fi: { t: 'A', c: 'gold' }, fc: 'blue' })[0].colour, 'gold');
  assert.strictEqual(iconRuns({ fi: { t: 'A' }, fc: 'blue' })[0].colour, 'blue',
    'and an icon with no colour of its own keeps the label\'s');
  // `isFontIcon` tests `fi.t`, not `fi` -- so an `fi` with no text is NOT an icon and the label's own
  // text is drawn instead.
  const notAnIcon = iconRuns({ fi: { c: 'gold' }, t: 'text' });
  assert.strictEqual(notAnIcon[0].text, 'text');
  assert.strictEqual(notAnIcon[0].isFontIcon, false);
  assert.strictEqual(iconRuns({ t: 'text' })[0].isFontIcon, false);
}

/* ==================================================================== size and the caches */
{
  // THE THREE CACHES ARE CLEARED BY `setAvailableSize`, and only when the size ACTUALLY CHANGES. The
  // equality test is on width and height rather than identity, because callers rebuild the size object
  // every frame -- identity would invalidate on every call and defeat the caches entirely.
  //
  // A call-count probe on the measurement context does NOT work here: `measureText` memoises on text and
  // font at module scope, so the second measurement of the same string never reaches the context whether
  // the label's own caches were cleared or not. The observable is the RESULT, and a stretching label is
  // what makes the result depend on the available size at all.
  // Short text and no padding, so the stretched width is the available width exactly rather than the
  // larger of the two -- which keeps the assertions literal.
  const style = {
    t: 'cs', fs: 20, minWidth: 'stretch', padding: { left: 0, right: 0, top: 0, bottom: 0 },
  };
  const label = labelOf(style);
  label.setAvailableSize({ width: 100, height: 100 });
  assert.strictEqual(label.getSize().width, 100);
  // CLEARED on a real change: the new width comes through rather than the cached 100.
  label.setAvailableSize({ width: 240, height: 100 });
  assert.strictEqual(label.getSize().width, 240, 'the cache was invalidated');
  // Changing only the HEIGHT invalidates too, which is why the test is an `||` over both axes. Observed
  // through the height, which a stretching-height label reports from its available size.
  // The available WIDTH and HEIGHT differ throughout, and the padding is asymmetric -- so the height
  // path cannot be reading the width, nor the vertical padding the horizontal.
  const tall = labelOf({
    t: 'ch', fs: 20, minHeight: 'stretch', padding: { left: 30, right: 30, top: 1, bottom: 2 },
  });
  tall.setAvailableSize({ width: 77, height: 100 });
  assert.strictEqual(tall.getSize().height, 100, 'the available HEIGHT, not the width');
  tall.setAvailableSize({ width: 77, height: 260 });
  assert.strictEqual(tall.getSize().height, 260, 'a changed height invalidates on its own');
  // AND THE VERTICAL PADDING IS WHAT COMES OFF THE HEIGHT. Observed through an `'auto'` font size, which
  // is fitted against the available TEXT height -- the available height minus the top and bottom padding.
  // A tall vertical padding therefore yields a smaller fitted font, while a tall HORIZONTAL padding of
  // the same size does not. Equal padding on all four sides cannot tell the two apart.
  const fittedWith = padding => {
    const label = labelOf({ t: 'abcdefgh', fs: 'auto', padding }, { item: { id: 'n', fs: 40 } });
    label.setAvailableSize({ width: 400, height: 60 });
    return label.toLabelDefinition({ x: 0, y: 0 }).content[0].size;
  };
  const tallVerticalPadding = fittedWith({ left: 0, right: 0, top: 20, bottom: 20 });
  const tallHorizontalPadding = fittedWith({ left: 20, right: 20, top: 0, bottom: 0 });
  assert.ok(tallVerticalPadding < tallHorizontalPadding,
    `vertical padding shrinks the fitted font (${tallVerticalPadding}) more than horizontal `
    + `padding does (${tallHorizontalPadding})`);
}
{
  // NOT CLEARED for an equal-but-distinct size object. That cannot be seen through the size alone -- it
  // would be the same either way -- so the probe is a MUTATED STYLE. Styles are plain objects the caller
  // owns, so mutating one between calls is a fair thing to do; and a cache that is intact must return
  // the value computed before the mutation.
  // THE AVAILABLE WIDTH MUST EXCEED THE CONTENT WIDTH for the probe to say anything. `'identityprobe'`
  // is 13 characters at 10 each, so at an available width of 100 a stretching label reports 130 either
  // way -- the stale value and the recomputed one agree, and a cache that invalidated on every call
  // looks identical. At 300 they separate: 130 stale against 300 stretched.
  const style = { t: 'identityprobe', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } };
  const label = labelOf(style);
  label.setAvailableSize({ width: 300, height: 100 });
  const before = label.getSize().width;
  assert.strictEqual(before, 130, 'the natural content width, wider than nothing and narrower than 300');

  style.minWidth = 'stretch';
  label.setAvailableSize({ width: 300, height: 100 });
  assert.strictEqual(label.getSize().width, before,
    'an equal-but-distinct size object left the cache alone, so the stale 130 stands rather than 300');

  // And a genuine change picks the mutation up, which is what proves the cache was the reason above
  // rather than the style mutation simply having no effect.
  label.setAvailableSize({ width: 301, height: 100 });
  assert.strictEqual(label.getSize().width, 301, 'now it stretches');
}
{
  // `getSize` MEMOISES ON THE CLOSURE, and with no `setAvailableSize` in between a second call must
  // return the first answer even though the inputs have changed underneath it. Same probe: mutate the
  // style, which the caller owns, and ask again without touching the available size.
  const style = { t: 'sizememo', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } };
  const label = labelOf(style);
  label.setAvailableSize({ width: 500, height: 500 });
  const first = label.getSize();
  style.fs = 60;
  assert.strictEqual(label.getSize().width, first.width, 'the cached width, not a recomputed one');
  assert.strictEqual(label.getSize(), first, 'and the very same object, not an equal copy');
  // Invalidating picks the mutation up, so the cache above is the reason and not an inert style field.
  label.setAvailableSize({ width: 501, height: 500 });
  assert.ok(label.getSize().width > first.width, 'a bigger font once the cache is dropped');
}
{
  // THE PER-LINE WIDTHS ARE MEMOISED SEPARATELY, and that cache IGNORES ITS ARGUMENT -- once populated it
  // returns the same widths whatever lines are passed. Safe only because every caller passes
  // `wrappedLines()` and `setAvailableSize` clears it alongside the wrap inputs. Transcribed as found,
  // and observable because the text runs read the widths back out.
  const style = {
    t: 'wm\nwmwm', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 },
    margin: { left: 0, right: 0, top: 0, bottom: 0 },
  };
  const label = labelOf(style);
  label.setAvailableSize({ width: 400, height: 400 });
  const widths = label.toLabelDefinition({ x: 0, y: 0 }).content.map(run => run.width);
  assert.deepStrictEqual(widths, [20, 40], 'two characters then four, at 10 each');
  // Mutate the font size and ask again with the cache intact: the widths do NOT change, though the
  // reported font size does -- which localises the memo to the widths rather than to the whole run.
  style.fs = 40;
  const again = label.toLabelDefinition({ x: 0, y: 0 }).content;
  assert.deepStrictEqual(again.map(run => run.width), [20, 40], 'the cached widths');
  // Invalidate, and they move.
  label.setAvailableSize({ width: 401, height: 400 });
  assert.deepStrictEqual(
    label.toLabelDefinition({ x: 0, y: 0 }).content.map(run => run.width), [40, 80]);
}
{
  // THE SIZE IS CONTENT PLUS PADDING, and the padding comes from the box defaults when the style gives
  // none. Asserted as exact arithmetic against the independently known character width.
  const padding = LABEL_BOX_DEFAULTS.padding;
  const label = labelOf({ t: 'abcd', fs: 20 });
  label.setAvailableSize(UNBOUNDED);
  const size = label.getSize();
  assert.strictEqual(size.width, 4 * 10 + padding.left + padding.right);
  // One line, each line carrying its share of the text padding.
  assert.ok(Math.abs(size.height - (20 * (1 + textPaddingFactor) + padding.top + padding.bottom))
    < 1e-9, `got ${size.height}`);
  // AN EXPLICIT PADDING replaces the default, and is applied on both axes independently -- so an
  // asymmetric padding cannot be transposed.
  const padded = labelOf({
    t: 'abcd', fs: 20, padding: { left: 1, right: 2, top: 3, bottom: 4 },
  });
  padded.setAvailableSize(UNBOUNDED);
  assert.strictEqual(padded.getSize().width, 4 * 10 + 3, '1 + 2 horizontally');
  assert.ok(Math.abs(padded.getSize().height - (20 * (1 + textPaddingFactor) + 7)) < 1e-9,
    '3 + 4 vertically');
}
{
  // A VISIBLE BORDER GROWS THE PADDING by its own width, on all four sides, rather than replacing it --
  // so text does not sit under the stroke. And `getBorderWidth` reports 0 when the border is not
  // actually visible, which is a different question from what `bw` says.
  const bare = labelOf({ t: 'ab', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } });
  bare.setAvailableSize(UNBOUNDED);
  const bordered = labelOf({
    t: 'ab', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 }, bw: 5, b: 'black',
  });
  bordered.setAvailableSize(UNBOUNDED);
  assert.strictEqual(bordered.getSize().width - bare.getSize().width, 10,
    'the border width on each side');
  assert.strictEqual(bordered.getBorderWidth(), 5);
  // No border colour, so nothing visible, so no allowance and a reported width of 0 -- even though `bw`
  // is set. That is the distinction `hasVisibleBorder` draws.
  const invisible = labelOf({
    t: 'ab', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 }, bw: 5,
  });
  invisible.setAvailableSize(UNBOUNDED);
  assert.strictEqual(invisible.getBorderWidth(), 0, 'not 5');
  assert.strictEqual(invisible.getSize().width, bare.getSize().width, 'and no padding allowance');
  // The DEFAULT border width applies when the style gives none, so a visible border with no `bw` still
  // reserves space.
  assert.strictEqual(
    labelOf({ t: 'ab', b: 'black' }).getBorderWidth(), defaultBorderWidth);
}
{
  // THE ITEM'S SCALE MULTIPLIES THE BASE, it does not compound -- `applyScaleFactor` sets
  // `baseScale * factor` rather than `scale * factor`, so calling it twice with the same factor is
  // idempotent. That matters because `buildLabelWidgets` calls it once per label per frame.
  const label = labelOf({ t: 'abcd', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } });
  label.setAvailableSize(UNBOUNDED);
  const natural = label.getSize().width;
  assert.strictEqual(label.applyScaleFactor(2), 2, 'the new scale is returned');
  label.setAvailableSize({ width: 1, height: 1 });
  label.setAvailableSize(UNBOUNDED);
  assert.strictEqual(label.getSize().width, natural * 2);
  // Applied AGAIN with the same factor: still 2, not 4.
  assert.strictEqual(label.applyScaleFactor(2), 2, 'idempotent, not compounding');
  label.setAvailableSize({ width: 2, height: 2 });
  label.setAvailableSize(UNBOUNDED);
  assert.strictEqual(label.getSize().width, natural * 2);
  // And the base scale for a plain node is 1, so a factor of 1 restores the natural size.
  assert.strictEqual(label.applyScaleFactor(1), 1);
}
{
  // THE PADDING IS SCALED TOO, not just the content. A zero-padding fixture -- which most of this file
  // uses, for legibility -- cannot see that at all.
  const padded = labelOf({ t: 'ab', fs: 20, padding: { left: 3, right: 4, top: 5, bottom: 6 } });
  padded.setAvailableSize(UNBOUNDED);
  const atOne = padded.getSize();
  padded.applyScaleFactor(2);
  padded.setAvailableSize({ width: 1, height: 1 });
  padded.setAvailableSize(UNBOUNDED);
  const atTwo = padded.getSize();
  // Content 2 * 10 = 20 at scale 1 with 7 of horizontal padding gives 27; at scale 2 the content is 40
  // and the padding 14, giving 54. A scaled content with unscaled padding would give 47.
  assert.strictEqual(atOne.width, 27);
  assert.strictEqual(atTwo.width, 54, 'both the content and the padding doubled, not just the content');
}
{
  // THE SCALE APPLIES TO THE BOUNDED MINIMUM as well as to the content -- `boundedWidth * scale` inside
  // the maximum. Only visible with a NUMERIC minimum large enough to win over the content, so every
  // fixture whose content dominates cannot see it.
  const label = labelOf({
    t: 'a', fs: 20, minWidth: 100, padding: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  label.setAvailableSize(UNBOUNDED);
  assert.strictEqual(label.getSize().width, 100);
  label.applyScaleFactor(2);
  label.setAvailableSize({ width: 1, height: 1 });
  label.setAvailableSize(UNBOUNDED);
  assert.strictEqual(label.getSize().width, 200, 'the minimum is scaled with everything else');
}
{
  // AN OPEN COMBO'S LABELS SCALE WITH IT: the base scale is the item's own `e`, and only when the label
  // is built `asOpenCombo`. Both halves are needed -- an ordinary node with an `e` must not scale.
  const style = { t: 'abcd', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } };
  const combo = labelOf(style, { item: { id: 'n', e: 3 }, asOpenCombo: true });
  combo.setAvailableSize(UNBOUNDED);
  const plain = labelOf(style, { item: { id: 'n', e: 3 }, asOpenCombo: false });
  plain.setAvailableSize(UNBOUNDED);
  assert.strictEqual(combo.getSize().width, plain.getSize().width * 3);
  // An open combo with NO `e` falls back to 1 rather than to 0 -- which would collapse the label.
  const noScale = labelOf(style, { item: { id: 'n' }, asOpenCombo: true });
  noScale.setAvailableSize(UNBOUNDED);
  assert.strictEqual(noScale.getSize().width, plain.getSize().width);
}
{
  // THE MARGIN IS OUTSIDE THE BOX, and is scaled like the padding. `getSizeWithMargin` is the box plus
  // the margin, and `getLayoutSize` is the same computation plus the empty-label collapse.
  const label = labelOf({
    t: 'ab', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 },
    margin: { left: 1, right: 2, top: 3, bottom: 4 },
  });
  label.setAvailableSize(UNBOUNDED);
  assert.deepStrictEqual(label.getMargin(), { left: 1, right: 2, top: 3, bottom: 4 });
  assert.strictEqual(label.getSizeWithMargin().width, label.getSize().width + 3);
  assert.strictEqual(label.getLayoutSize().width, label.getSize().width + 3,
    'the same, for a non-empty label');
  // Scaled: at scale 2 the margin doubles.
  label.applyScaleFactor(2);
  assert.deepStrictEqual(label.getMargin(), { left: 2, right: 4, top: 6, bottom: 8 });
  // The DEFAULT margin applies when the style gives none.
  assert.deepStrictEqual(labelOf({ t: 'a' }).getMargin(),
    { ...LABEL_BOX_DEFAULTS.margin });
}
{
  // AN EMPTY LABEL COLLAPSES ON A STRETCHING AXIS ONLY. Without it a blank label would claim its whole
  // stretched extent and shove its neighbours around; with it, a non-stretching blank label still
  // reports its padding, which is what keeps a deliberate spacer working.
  const stretchBoth = labelOf({ t: '', minWidth: 'stretch', minHeight: 'stretch' });
  stretchBoth.setAvailableSize({ width: 200, height: 100 });
  assert.deepStrictEqual(stretchBoth.getLayoutSize(), { width: 0, height: 0 });
  // Only the WIDTH stretches: the height keeps its real value.
  const stretchWidth = labelOf({ t: '', minWidth: 'stretch' });
  stretchWidth.setAvailableSize({ width: 200, height: 100 });
  const collapsed = stretchWidth.getLayoutSize();
  assert.strictEqual(collapsed.width, 0);
  assert.ok(collapsed.height > 0, 'the non-stretching axis is untouched');
  // A NON-stretching empty label does not collapse at all.
  const fixed = labelOf({ t: '' });
  fixed.setAvailableSize({ width: 200, height: 100 });
  assert.ok(fixed.getLayoutSize().width > 0);
  // PURE WHITESPACE counts as empty, because the test is on the trimmed join of the wrapped lines.
  const blank = labelOf({ t: '   ', minWidth: 'stretch' });
  blank.setAvailableSize({ width: 200, height: 100 });
  assert.strictEqual(blank.getLayoutSize().width, 0, 'whitespace is empty');
  // While a label with real text is not.
  const real = labelOf({ t: ' a ', minWidth: 'stretch' });
  real.setAvailableSize({ width: 200, height: 100 });
  assert.ok(real.getLayoutSize().width > 0);
}
{
  // STRETCHING: a `'stretch'` minimum makes the label take the space it was GIVEN rather than the space
  // its text needs, and the stretched value is the bounded size rather than the padded content.
  const stretched = labelOf({ t: 'ab', fs: 20, minWidth: 'stretch' });
  stretched.setAvailableSize({ width: 300, height: 100 });
  assert.strictEqual(stretched.getSize().width, 300, 'the whole available width');
  // Unbounded, there is nothing to fill, so the content size stands -- which is what the two
  // `Number.isFinite` guards in `boundedSize` are for.
  const unbounded = labelOf({ t: 'ab', fs: 20, minWidth: 'stretch' });
  unbounded.setAvailableSize(UNBOUNDED);
  assert.ok(unbounded.getSize().width < 300, 'nothing to stretch into');
  assert.ok(unbounded.getSize().width > 0);
  // A NUMERIC minimum raises a small label to it but does not shrink a large one.
  const minimum = labelOf({ t: 'a', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 }, minWidth: 90 });
  minimum.setAvailableSize(UNBOUNDED);
  assert.strictEqual(minimum.getSize().width, 90);
  const wide = labelOf({
    t: 'abcdefghijklmnopqrst', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 }, minWidth: 90,
  });
  wide.setAvailableSize(UNBOUNDED);
  assert.strictEqual(wide.getSize().width, 20 * 10, 'the content wins when it is larger');
  assert.strictEqual(labelOf({ t: 'a' }).hasStretchWidth(), false);
  assert.strictEqual(labelOf({ t: 'a', minWidth: 'stretch' }).hasStretchWidth(), true);
  assert.strictEqual(labelOf({ t: 'a', minHeight: 'stretch' }).hasStretchHeight(), true);
  // The two are independent: a stretching WIDTH does not report a stretching height.
  assert.strictEqual(labelOf({ t: 'a', minWidth: 'stretch' }).hasStretchHeight(), false);
  assert.strictEqual(labelOf({ t: 'a', minHeight: 'stretch' }).hasStretchWidth(), false);
}
{
  // `maxWidth` BOUNDS THE TEXT and therefore forces a wrap, and the bound is applied after the padding
  // is taken off -- so a label with a max width narrower than its padding gets no text width at all
  // rather than a negative one.
  const wrapped = labelOf({
    t: 'aaaa bbbb', fs: 20, maxWidth: 60, textWrap: 'normal',
    padding: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  wrapped.setAvailableSize({ width: 1000, height: 1000 });
  const lines = wrapped.toLabelDefinition({ x: 0, y: 0 }).content;
  assert.ok(lines.length > 1, `the text wrapped into ${lines.length} lines`);
  // The block height is the line count times the padded line height, so more lines is taller.
  const single = labelOf({
    t: 'aaaa bbbb', fs: 20, textWrap: 'normal', padding: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  single.setAvailableSize(UNBOUNDED);
  assert.ok(wrapped.getSize().height > single.getSize().height);
  assert.ok(Math.abs(wrapped.getSize().height - lines.length * 20 * (1 + textPaddingFactor)) < 1e-9,
    'exactly the line count times the padded line height');
  // A padding wider than the max width clamps at 0 rather than going negative.
  const crushed = labelOf({
    t: 'aaaa', fs: 20, maxWidth: 4, padding: { left: 10, right: 10, top: 0, bottom: 0 },
  });
  crushed.setAvailableSize({ width: 1000, height: 1000 });
  assert.doesNotThrow(() => crushed.getSize());
  assert.ok(crushed.getSize().width >= 0);
}
{
  // AN `'auto'` FONT SIZE needs a box to fit into. With NEITHER axis bounded there is nothing to fit
  // against, so it falls back to the item's size rather than measuring at all -- that early return is
  // what stops an unconstrained auto label being fitted against infinity.
  const unbounded = labelOf({ t: 'abcd', fs: 'auto' }, { item: { id: 'n', fs: 24 } });
  unbounded.setAvailableSize(UNBOUNDED);
  const fixed = labelOf({ t: 'abcd', fs: 24 });
  fixed.setAvailableSize(UNBOUNDED);
  assert.strictEqual(unbounded.getSize().width, fixed.getSize().width,
    'unbounded auto is exactly the item size');
  // BOUNDED, it fits: a small box yields a smaller label than the item size would.
  const bounded = labelOf({ t: 'abcdefghij', fs: 'auto' }, { item: { id: 'n', fs: 24 } });
  bounded.setAvailableSize({ width: 40, height: 40 });
  assert.ok(bounded.getSize().width <= 40 + 1e-9, `fitted into the box, got ${bounded.getSize().width}`);
  // ONE bounded axis is enough to reach the fitting path, which is why the guard is `&&` and not `||`.
  const halfBounded = labelOf({ t: 'abcdefghij', fs: 'auto' }, { item: { id: 'n', fs: 24 } });
  halfBounded.setAvailableSize({ width: 40, height: Number.POSITIVE_INFINITY });
  assert.ok(halfBounded.getSize().width < fixed.getSize().width * 3,
    'the fitting path was taken with only the width bounded');
  assert.ok(Number.isFinite(halfBounded.getSize().width));
}

/* ==================================================================== text runs */
{
  // THE TEXT RUNS carry one entry per wrapped line, each with its own offset, and every line is LIFTED
  // by half the text padding -- the other half of the padding that `textBlockHeight` adds to each line,
  // so a line sits in the middle of its own slot rather than at the bottom.
  // The two lines have DIFFERENT widths, which is what lets the label's own width be identified as the
  // MAXIMUM of them rather than the minimum, the sum, or the first. Equal-length lines -- the obvious
  // fixture -- make all four the same number.
  const label = labelOf({
    t: 'aaaa\nbb', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 },
    margin: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  label.setAvailableSize(UNBOUNDED);
  const runs = label.toLabelDefinition({ x: 0, y: 0 }).content;
  assert.strictEqual(runs.length, 2, 'one run per line');
  assert.deepStrictEqual(runs.map(run => run.text), ['aaaa', 'bb']);
  assert.deepStrictEqual(runs.map(run => run.size), [20, 20]);
  assert.deepStrictEqual(runs.map(run => run.width), [40, 20], 'each line measured on its own');
  // THE LABEL IS AS WIDE AS ITS WIDEST LINE -- 40, not 20 and not 60.
  assert.strictEqual(label.getSize().width, 40, 'the widest line, not the narrowest or the total');
  assert.deepStrictEqual(runs.map(run => run.wmargin), [0, 0]);
  // The lift is the same for both lines and is exactly half the padding times the font size, so the
  // GAP between the two lines is the padded line height while both are lifted equally.
  const lineHeight = 20 * (1 + textPaddingFactor);
  const lift = (textPaddingFactor * 20) / 2;
  assert.ok(lift > 0, 'the lift is a real quantity, not zero');
  assert.ok(Math.abs((runs[1].dy - runs[0].dy) - lineHeight) < 1e-9,
    'the lines are a padded line height apart');
  // THE ABSOLUTE OFFSETS, as literals. A two-line block is centred on the label, so the lines sit half a
  // line height either side of the middle, and BOTH are then lifted by half the text padding. Asserting
  // only the gap between them cannot see the lift at all, because it shifts both equally -- which is
  // exactly the mistake this replaces.
  assert.ok(Math.abs(runs[0].dy - (-lineHeight / 2 - lift)) < 1e-9,
    `first line dy: expected ${-lineHeight / 2 - lift}, got ${runs[0].dy}`);
  assert.ok(Math.abs(runs[1].dy - (lineHeight / 2 - lift)) < 1e-9,
    `second line dy: expected ${lineHeight / 2 - lift}, got ${runs[1].dy}`);
  // THE `marginDx`/`marginDy` TERMS COME FROM THE **PADDING**, not from the margin -- `marginOffset` is
  // called as `marginOffset(style.textAlignment, padding())`. The names disagree with the argument, which
  // is worth pinning because a reader correcting the call to pass `getMargin()` would break the
  // asymmetric-padding case and nothing else would notice.
  //
  // So an asymmetric PADDING offsets the runs and an asymmetric MARGIN does not.
  const runsWith = ({ padding, margin }) => {
    const label = labelOf({ t: 'aaaa\nbb', fs: 20, padding, margin });
    label.setAvailableSize(UNBOUNDED);
    return label.toLabelDefinition({ x: 0, y: 0 }).content[0];
  };
  const zero = { left: 0, right: 0, top: 0, bottom: 0 };
  const baseline = runsWith({ padding: zero, margin: zero });
  const paddedLeft = runsWith({ padding: { left: 10, right: 0, top: 0, bottom: 0 }, margin: zero });
  const marginLeft = runsWith({ padding: zero, margin: { left: 10, right: 0, top: 0, bottom: 0 } });
  assert.notStrictEqual(paddedLeft.dx, baseline.dx, 'an asymmetric padding moves the runs');
  assert.strictEqual(marginLeft.dx, baseline.dx, 'while an asymmetric margin does not');
  // Vertically too, and on its own axis: a top-heavy padding moves `dy` and not `dx`.
  const paddedTop = runsWith({ padding: { left: 0, right: 0, top: 10, bottom: 0 }, margin: zero });
  assert.notStrictEqual(paddedTop.dy, baseline.dy);
  assert.strictEqual(paddedTop.dx, baseline.dx, 'the two axes are independent');
  // The font size reaches the runs, so a scaled label reports scaled runs.
  label.applyScaleFactor(2);
  label.setAvailableSize({ width: 1, height: 1 });
  label.setAvailableSize(UNBOUNDED);
  assert.deepStrictEqual(
    label.toLabelDefinition({ x: 0, y: 0 }).content.map(run => run.size), [40, 40]);
}
{
  // THE DEFINITION merges the caller's placement UNDER the label's own size: `extra` comes first in the
  // spread, so a width or height in it is overridden. The caller supplies position, the label supplies
  // extent -- and a caller that passed a size would otherwise silently win.
  const label = labelOf({ t: 'ab', fs: 20, fbc: 'red', borderRadius: 4 });
  label.setAvailableSize(UNBOUNDED);
  const definition = label.toLabelDefinition({ x: 7, y: 8, width: 999, height: 999 });
  assert.strictEqual(definition.x, 7);
  assert.strictEqual(definition.y, 8);
  assert.strictEqual(definition.width, label.getSize().width, 'not 999');
  assert.strictEqual(definition.height, label.getSize().height);
  assert.strictEqual(definition.fill, 'red');
  assert.strictEqual(definition.cornerRadii, 4);
  assert.strictEqual(definition.disjoint, label.getDisjoint());
  // The border descriptor is `undefined` when there is no visible border -- `makeBorderDescriptor`
  // returns nothing rather than a zero-width descriptor, so the renderer has a single test to make.
  assert.strictEqual(definition.border, undefined, 'no visible border, so no descriptor');
  const withBorder = labelOf({ t: 'ab', fs: 20, b: 'black', bw: 3 });
  withBorder.setAvailableSize(UNBOUNDED);
  assert.deepStrictEqual(withBorder.toLabelDefinition({}).border,
    { colour: 'black', style: STYLE.defaultBorderStyle, width: 3 });
  // The fill falls back to the ITEM's `fbc` when the style gives none.
  const inherited = labelOf({ t: 'ab' }, { item: { id: 'n', fbc: 'blue' } });
  inherited.setAvailableSize(UNBOUNDED);
  assert.strictEqual(inherited.toLabelDefinition({}).fill, 'blue');
}

/* ==================================================================== position and disjointness */
{
  // `isSpecified` IS NOT A TRUTHINESS TEST. `0` and `''` are present; `NaN`, `null` and `undefined` are
  // absent. The `NaN` arm is what makes it right for a position -- a numeric position that failed to
  // parse must be no position rather than a coordinate -- and it is observable through `getDisjoint`,
  // since clause 1 detaches a label positioned by number.
  //
  // A finite coordinate detaches; a NaN one does not, because it is not a position at all.
  assert.strictEqual(labelOf({ t: 'a', position: { vertical: 0, horizontal: 0 } }).getDisjoint(), true,
    'a coordinate of 0 is a real coordinate');
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: Number.NaN, horizontal: Number.NaN } }).getDisjoint(),
    false, 'a NaN coordinate is not');
  // ONE finite axis is enough, which is why clause 1's inner test is an `||`.
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 10, horizontal: 'centre' } }).getDisjoint(), true);
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 10 } }).getDisjoint(), true);
  // A fully named position is NOT disjoint.
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 'centre' } }).getDisjoint(), false);
}
{
  // A COMPASS POSITION IS A POSITION BUT NOT A COORDINATE, so it must not detach -- that is the
  // `!isCompassPoint` guard on clause 2, and it IS load-bearing there. A compass point is a bare
  // string, so `position.vertical` is `undefined`, which would otherwise make clause 2's
  // "unspecified axis" test true and let a compass label inherit its predecessor's detachment.
  const point = COMPASS_DIRECTIONS[0];
  const [detached, compass] = chainOf([
    { t: 'first', position: { vertical: 10, horizontal: 10 } },
    { t: 'second', position: point },
  ]);
  assert.strictEqual(detached.getDisjoint(), true, 'the first is detached by its coordinates');
  assert.strictEqual(compass.getDisjoint(), false,
    'and the compass label does NOT inherit that, despite having no named axes');
  assert.strictEqual(compass.isAtCompassPoint(), true);
  assert.strictEqual(detached.isAtCompassPoint(), false);
  // Every compass direction behaves the same way, so the guard is about the vocabulary and not one value.
  for (const direction of COMPASS_DIRECTIONS) {
    const [, following] = chainOf([
      { t: 'first', position: { vertical: 10, horizontal: 10 } },
      { t: 'second', position: direction },
    ]);
    assert.strictEqual(following.getDisjoint(), false, `${direction} does not inherit detachment`);
  }
}
{
  // CLAUSE 2: a label that does not pin itself down INHERITS the detachment of the one before it, which
  // is what makes a stack of labels behave as a unit. Three ways to fail to pin yourself down, and each
  // is exercised against a detached predecessor and an attached one.
  const inheritsFrom = (firstPosition, secondPosition) => {
    const [, second] = chainOf([
      { t: 'first', position: firstPosition },
      { t: 'second', position: secondPosition },
    ]);
    return second.getDisjoint();
  };
  const DETACHED = { vertical: 10, horizontal: 10 };
  const NAMED = { vertical: 'middle', horizontal: 'centre' };
  // No position at all -- the common case, since `buildLabelWidgets` synthesises `{t: ''}`.
  assert.strictEqual(inheritsFrom(DETACHED, undefined), true);
  assert.strictEqual(inheritsFrom(NAMED, undefined), false, 'nothing to inherit');
  // An inherited vertical.
  assert.strictEqual(inheritsFrom(DETACHED, { vertical: 'inherit', horizontal: 'centre' }), true);
  // One axis left unspecified.
  assert.strictEqual(inheritsFrom(DETACHED, { vertical: 'middle' }), true, 'no horizontal');
  assert.strictEqual(inheritsFrom(DETACHED, { horizontal: 'centre' }), true, 'no vertical');
  // A label that DOES pin itself down on both axes inherits nothing.
  assert.strictEqual(inheritsFrom(DETACHED, NAMED), false);
  // AND THE PREVIOUS LABEL IS ACTUALLY CONSULTED: the same unpositioned label is attached when its
  // predecessor is. Without this the clause could be a bare `continuesPrevious`.
  assert.strictEqual(inheritsFrom(NAMED, { vertical: 'inherit', horizontal: 'centre' }), false);
  // With NO previous label at all, an unpositioned label is attached.
  assert.strictEqual(labelOf({ t: 'a' }).getDisjoint(), false);
}
{
  // THE SHORT-CIRCUIT ORDER IN CLAUSE 2. `!isSpecified(position)` is the FIRST operand, which is what
  // stops `position.vertical` being read when `position` is `undefined`. Reversing the two throws a
  // TypeError on almost every node, since a label with no position is the ordinary case.
  //
  // Asserted as "does not throw" on the input that would throw, which is the only way an ordering
  // inside a boolean expression is observable.
  assert.doesNotThrow(() => chainOf([
    { t: 'first', position: { vertical: 10, horizontal: 10 } },
    { t: 'second' },
  ]), 'a label with no position at all does not throw');
  assert.doesNotThrow(() => labelOf({ t: 'a' }));
  assert.doesNotThrow(() => labelOf({}));
}
{
  // `getPreviousLabel` EXPOSES THE CHAIN, which is what the three walks below traverse. Reconstructed
  // from a lost declaration, and the walks are its only consumers -- so its correctness is exactly that
  // the chain is navigable.
  const chain = chainOf([{ t: 'a' }, { t: 'b' }, { t: 'c' }]);
  assert.strictEqual(chain[0].getPreviousLabel(), undefined);
  assert.strictEqual(chain[1].getPreviousLabel(), chain[0]);
  assert.strictEqual(chain[2].getPreviousLabel(), chain[1]);
}

/* ==================================================================== the three resolution walks */
{
  // THE TWO VERTICAL WALKS DIFFER OVER EXACTLY ONE STRING, and that difference is the whole reason both
  // exist. `getLastDefinedVertical` chases both `'next'` and `'inherit'` to a concrete edge;
  // `getLastNonInheritedVertical` chases only `'inherit'` and treats `'next'` as an answer in its own
  // right, because "below the one before" IS a placement.
  //
  // A chain of three: a concrete 'bottom', then a 'next', then an 'inherit'.
  const chain = chainOf([
    { t: 'a', position: { vertical: 'bottom', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'next' } },
    { t: 'c', position: { vertical: 'inherit', horizontal: 'inherit' } },
  ]);
  // The middle label: 'next' is chased by one walk and kept by the other.
  assert.strictEqual(chain[1].getLastDefinedVertical(), 'bottom', 'chased through the next');
  assert.strictEqual(chain[1].getLastNonInheritedVertical(), 'next', 'kept as an answer');
  // The last label: 'inherit' is chased by BOTH -- and lands on different values, because one walk
  // stops at the 'next' it finds and the other keeps going.
  assert.strictEqual(chain[2].getLastDefinedVertical(), 'bottom');
  assert.strictEqual(chain[2].getLastNonInheritedVertical(), 'next',
    'the inherit is chased, then the next it finds is the answer');
  // The first label answers for itself, with no walk at all.
  assert.strictEqual(chain[0].getLastDefinedVertical(), 'bottom');
  assert.strictEqual(chain[0].getLastNonInheritedVertical(), 'bottom');
}
{
  // THE HORIZONTAL WALK reads the HORIZONTAL axis, and chases both strings. Its axis is asserted
  // separately because the two walks are near-identical code and reading the wrong axis is the obvious
  // copy-paste error -- so the fixture gives the two axes different vocabularies.
  const chain = chainOf([
    { t: 'a', position: { vertical: 'bottom', horizontal: 'right' } },
    { t: 'b', position: { vertical: 'top', horizontal: 'next' } },
    { t: 'c', position: { vertical: 'middle', horizontal: 'inherit' } },
  ]);
  assert.strictEqual(chain[1].getLastDefinedHorizontal(), 'right', 'chased through next');
  assert.strictEqual(chain[2].getLastDefinedHorizontal(), 'right', 'and through inherit');
  assert.strictEqual(chain[0].getLastDefinedHorizontal(), 'right');
  // The verticals of those same labels are their own, which is what shows the walk did not cross axes.
  assert.strictEqual(chain[1].getLastDefinedVertical(), 'top');
  assert.strictEqual(chain[2].getLastDefinedVertical(), 'middle');
}
{
  // THE WALK ADVANCES. A cursor that never moved would loop forever on a chain of two `'next'`s, or
  // return the wrong link's value -- so a chain deeper than one step is what proves the walk is a walk.
  const chain = chainOf([
    { t: 'a', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'next' } },
    { t: 'c', position: { vertical: 'next', horizontal: 'next' } },
    { t: 'd', position: { vertical: 'next', horizontal: 'next' } },
  ]);
  assert.strictEqual(chain[3].getLastDefinedHorizontal(), 'left', 'three links back');
  assert.strictEqual(chain[3].getLastDefinedVertical(), 'top');
  // And the walk STOPS at the head of the chain rather than running off it: a first label whose own
  // value is unresolvable has nowhere to go and returns it as-is.
  const orphan = labelOf({ t: 'a', position: { vertical: 'next', horizontal: 'next' } });
  assert.strictEqual(orphan.getLastDefinedVertical(), 'next');
  // A NOTE ON THE HORIZONTAL VOCABULARY, pinned because it is surprising and load-bearing here:
  // `resolveAlignment` rewrites a `'next'` HORIZONTAL to `'inherit'` unconditionally -- with or without a
  // previous label -- while leaving a `'next'` vertical alone. So `'next'` never reaches this module on
  // the horizontal axis, and the horizontal walk's `'next'` arm is reachable only through a position
  // that arrives already resolved. Asserted so the asymmetry is on the record rather than assumed away.
  assert.strictEqual(orphan.getPosition().horizontal, 'inherit', 'rewritten by resolveAlignment');
  assert.strictEqual(orphan.getPosition().vertical, 'next', 'while the vertical is left alone');
  assert.strictEqual(orphan.getLastDefinedHorizontal(), 'inherit');
}

/* ==================================================================== isOutside */
{
  // THREE WAYS TO BE OUTSIDE, and the last two are about inheritance. First the direct ones, on each
  // axis independently.
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } }).isOutside(), true);
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } }).isOutside(), true);
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 'centre' } }).isOutside(), false);
  // A NUMERIC axis passes through without `.includes` being called on it -- the `'number' != typeof`
  // guards. Both axes, since either could be the number.
  assert.doesNotThrow(() =>
    labelOf({ t: 'a', position: { vertical: 10, horizontal: 'centre' } }).isOutside());
  assert.doesNotThrow(() =>
    labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 10 } }).isOutside());
  assert.strictEqual(
    labelOf({ t: 'a', position: { vertical: 10, horizontal: 20 } }).isOutside(), false);
}
{
  // INHERITANCE ARM 1: a `'next'` label is outside if the label it FOLLOWS is outside.
  //
  // The predecessor is outside on the HORIZONTAL axis only, which matters: with an `outside-top`
  // predecessor the follower's own `'next'` vertical resolves to `'outside-top'` and the DIRECT arm
  // fires, so the inheritance arm is never the reason and can be deleted without any assertion noticing.
  // Outside-left leaves the follower's resolved axes both inside, so only arm 3 can explain the answer.
  const [outsideFirst, following] = chainOf([
    { t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(outsideFirst.isOutside(), true);
  assert.strictEqual(following.isOutside(), true, 'inherited through next');
  // The precondition, stated: the follower's own resolved position is entirely inside.
  assert.strictEqual(following.getPosition().horizontal, 'centre');
  assert.strictEqual(following.getPosition().vertical, 'next');
  // And NOT when the predecessor is inside.
  const [, insideFollowing] = chainOf([
    { t: 'a', position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(insideFollowing.isOutside(), false);
}
{
  // INHERITANCE ARM 2: a `'next'` label is also outside when the label it follows is `'bottom'`-aligned,
  // because stacking below a bottom-aligned label puts you past the item's edge. The predecessor is
  // NOT itself outside, which is what makes this a separate arm rather than a consequence of arm 1.
  const [bottomFirst, stacked] = chainOf([
    { t: 'a', position: { vertical: 'bottom', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(bottomFirst.isOutside(), false, 'the predecessor is inside');
  assert.strictEqual(stacked.isOutside(), true, 'yet stacking below it is outside');
  // A 'top'-aligned predecessor does NOT have that effect, so the arm is about 'bottom' specifically.
  const [, aboveTop] = chainOf([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(aboveTop.isOutside(), false);
  // Both inheritance arms require the label's OWN vertical to be `'next'`: a label that names its own
  // position does not inherit, however its predecessor sits.
  const [, named] = chainOf([
    { t: 'a', position: { vertical: 'bottom', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'middle', horizontal: 'centre' } },
  ]);
  assert.strictEqual(named.isOutside(), false);
}
{
  // THE TRANSCRIBED DEFECT. `positionResolvingNext` resolves `'next'` against the previous label, and
  // with NO previous label it resolves to `undefined` -- on which `isOutside` immediately calls
  // `.includes`. A first label positioned `'next'` therefore throws.
  //
  // Pinned as a throw rather than repaired: the alternative readings (treat as 'middle'? as 'top'? skip
  // the test?) are not recoverable from the artifact. A future repair fails here and has to be
  // deliberate.
  const orphan = labelOf({ t: 'a', position: { vertical: 'next', horizontal: 'centre' } });
  assert.throws(() => orphan.isOutside(), TypeError,
    'a first label positioned next throws, as the artifact does');
  // The horizontal axis has the same defect, on the same mechanism.
  const orphanHorizontal = labelOf({ t: 'a', position: { vertical: 'middle', horizontal: 'next' } });
  assert.throws(() => orphanHorizontal.isOutside(), TypeError);
  // WITH a previous label it resolves fine, which is what identifies the missing predecessor as the
  // cause rather than the `'next'` vocabulary itself.
  const [, resolved] = chainOf([
    { t: 'a', position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.doesNotThrow(() => resolved.isOutside());
}

/* ==================================================================== getPosition and getPushContent */
{
  // `getPosition` RETURNS THE RESOLVED ALIGNMENT -- not the raw style position, and not the
  // `'next'`-resolved one. It carries the two `*WasUndefined` flags, which `buildLabelWidgets` needs to
  // know whether the caller left an axis unpositioned, and those have to survive from `resolveAlignment`
  // all the way out.
  const unpositioned = labelOf({ t: 'a' }).getPosition();
  assert.deepStrictEqual(Object.keys(unpositioned).sort(),
    ['horizontal', 'horizontalWasUndefined', 'vertical', 'verticalWasUndefined'].sort());
  assert.strictEqual(unpositioned.verticalWasUndefined, true);
  assert.strictEqual(unpositioned.horizontalWasUndefined, true);
  // A named axis clears its own flag and only its own.
  const halfNamed = labelOf({ t: 'a', position: { vertical: 'top' } }).getPosition();
  assert.strictEqual(halfNamed.verticalWasUndefined, false);
  assert.strictEqual(halfNamed.horizontalWasUndefined, true);
  assert.strictEqual(halfNamed.vertical, 'top', 'and the value came through');
  // `getPosition` returns the SAME object every time, which is what lets consumers compare identities.
  const label = labelOf({ t: 'a' });
  assert.strictEqual(label.getPosition(), label.getPosition());
  // And it is NOT the next-resolved position: a `'next'` label reports `'next'`, unresolved.
  const [, following] = chainOf([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(following.getPosition().vertical, 'next');
}
{
  // `getPushContent` REPORTS WHICH AXIS THE LABEL PUSHES THE ITEM'S CONTENT ALONG, and it is one of
  // exactly three strings. `measureLabelBounds` tests it against `'horizontal'` and `'vertical'`.
  const pushOf = (style, asOpenCombo = false) =>
    labelOf(style, { item: { id: 'n' }, asOpenCombo }).getPushContent();
  for (const style of [
    { t: 'a' },
    { t: 'a', minWidth: 'stretch' },
    { t: 'a', minHeight: 'stretch' },
    { t: 'a', position: { vertical: 'middle', horizontal: 'centre' }, minWidth: 'stretch' },
    { t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } },
  ]) {
    assert.ok(['none', 'vertical', 'horizontal'].includes(pushOf(style)),
      `${JSON.stringify(style)} pushes one of the three, got ${pushOf(style)}`);
  }
  // AN ORDINARY LABEL PUSHES VERTICALLY -- `'none'` is reserved for the two suppression cases, which is
  // the opposite of the natural reading and so is asserted directly.
  assert.strictEqual(pushOf({ t: 'a' }), 'vertical');
  // A `'stretch'` MINIMUM HEIGHT switches the axis to horizontal, because `stretchAxis` reads the height
  // minimum as its fit mode. That is the one option that flips it, so it pins the argument's identity:
  // passing `minWidth` there instead would leave this at 'vertical'.
  assert.strictEqual(pushOf({ t: 'a', minHeight: 'stretch' }), 'horizontal');
  assert.strictEqual(pushOf({ t: 'a', minWidth: 'stretch' }), 'vertical',
    'while the WIDTH minimum does not, which is how the two are told apart');
  // An OUTSIDE label pushes nothing, whatever it stretches -- a label clear of the node has no content
  // to push, and that arm sits above the fit-mode test so it wins.
  assert.strictEqual(
    pushOf({ t: 'a', minHeight: 'stretch', position: { vertical: 'outside-top', horizontal: 'centre' } }),
    'none');
  assert.strictEqual(
    pushOf({ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } }), 'none',
    'either axis being outside is enough');
  // AND THE RESOLVED VERTICAL/HORIZONTAL PAIR IS PASSED IN THE RIGHT ORDER. `stretchAxis` returns
  // 'horizontal' only for `middle` + `left`/`right`; swapping its third and fourth arguments would make
  // that combination unreachable and leave this at 'vertical'.
  assert.strictEqual(
    pushOf({ t: 'a', position: { vertical: 'middle', horizontal: 'left' } }), 'horizontal');
  assert.strictEqual(
    pushOf({ t: 'a', position: { vertical: 'middle', horizontal: 'centre' } }), 'vertical',
    'centre is not left or right, so it stays vertical');
}
{
  // `stretchFillsBox` IS GATED ON `asOpenCombo` ENTIRELY, and it only ever reaches the outside world
  // through `getPushContent`. So the two builds of the same style -- as a combo and as a plain node --
  // are what make the gate observable at all.
  const style = {
    t: 'a', minWidth: 'stretch', minHeight: 'stretch',
    position: { vertical: 'middle', horizontal: 'centre' },
  };
  const asCombo = labelOf(style, { item: { id: 'n' }, asOpenCombo: true }).getPushContent();
  const asNode = labelOf(style, { item: { id: 'n' }, asOpenCombo: false }).getPushContent();
  assert.notStrictEqual(asCombo, asNode,
    `the open-combo gate changes the answer: combo ${asCombo}, node ${asNode}`);
}

/* ============================================ isSpecified's three arms, one input each */
{
  // `isSpecified` REACHES THE OUTSIDE WORLD ONLY THROUGH `getDisjoint`, and clause 1 already rejects a
  // `NaN` axis via `Number.isFinite`. So each of the three arms needs CLAUSE 2 -- `!isSpecified(
  // position.vertical)` -- with a detached predecessor to inherit from: correct code treats the axis as
  // unspecified and inherits the detachment, and a mutant that treats it as specified does not.
  //
  // The predecessor is detached by coordinates in every case; only the follower's axis changes.
  const inherits = vertical => chainOf([
    { t: 'first', position: { vertical: 10, horizontal: 10 } },
    { t: 'second', position: { vertical, horizontal: 'centre' } },
  ])[1].getDisjoint();
  // THE `NaN` ARM. A numeric axis that failed to parse is no axis at all, so the label continues the
  // block before it. Dropping the arm makes `NaN` a specified position and the label attaches.
  assert.strictEqual(inherits(Number.NaN), true, 'a NaN axis is unspecified, so the detachment carries');
  // THE `null` ARM, which `undefined === value` alone does not cover.
  assert.strictEqual(inherits(null), true, 'and so is a null axis');
  // AND IT IS NOT A TRUTHINESS TEST. An empty-string axis is PRESENT, so this label pins itself down on
  // both axes and inherits nothing -- the one input that separates the seven-term test from `!!value`.
  assert.strictEqual(inherits(''), false, "an empty string is a specified axis, so nothing is inherited");
  // The same for a `0` axis, which clause 1 detaches outright rather than inheriting.
  assert.strictEqual(inherits(0), true, 'while 0 is a real coordinate and detaches on clause 1');
}

/* ============================================ stretchFillsBox, term by term */
{
  // `stretchFillsBox`'s RESULT IS VISIBLE ONLY AS `stretchAxis`'s `suppressed` ARGUMENT, which
  // short-circuits to `'none'`. So the observable is `getPushContent() !== 'none'`, and every fixture
  // here has to be an open combo (the gate) with neither axis outside (or `stretchAxis` returns `'none'`
  // for its own reasons and the suppression is invisible).
  //
  // Four terms over `{minWidth, minHeight} x {vertical, horizontal}`, and each needs a combination that
  // flips its own term while leaving the other three false. A single "does the gate work" contrast --
  // which is all this file had -- pins none of them.
  const push = (style) => labelOf(style, { item: { id: 'n' }, asOpenCombo: true }).getPushContent();

  // MIDDLE **AND** CENTRE, not or. Dead centre on one axis only is not a filled box.
  assert.strictEqual(push({ t: 'a', position: { vertical: 'middle', horizontal: 'left' } }),
    'horizontal', 'middle without centre does not fill the box');
  assert.strictEqual(push({ t: 'a', position: { vertical: 'top', horizontal: 'centre' } }),
    'vertical', 'nor centre without middle');
  assert.strictEqual(push({ t: 'a', position: { vertical: 'middle', horizontal: 'centre' } }),
    'none', 'both together do');

  // BOTH MINIMUMS STRETCHING is a conjunction, and the single-axis terms do not cover it: a
  // width-stretching label that IS middle-aligned fires no term at all, so an `||` here is visible.
  assert.strictEqual(
    push({ t: 'a', minWidth: 'stretch', position: { vertical: 'middle', horizontal: 'left' } }),
    'horizontal', 'one stretching axis on a middle-aligned label fills nothing');
  // THE WIDTH TERM'S POLARITY: a stretching width fills the box when the vertical is NOT middle. The
  // fixture above is the negation of this one, and the two together pin the `!==`.
  assert.strictEqual(
    push({ t: 'a', minWidth: 'stretch', position: { vertical: 'top', horizontal: 'left' } }),
    'none', 'a stretching width off the middle does fill it');
  // AND `stretchWidth` READS `minWidth`. The fixture just above is the one that shows it: swap the
  // property and the term goes false, because this label's `minHeight` is absent.
  // THE HEIGHT TERM'S POLARITY, and the argument order. A stretching height fills the box when the
  // horizontal is NOT centre -- so a centred one does not, which also fails if the resolved vertical and
  // horizontal arrive the other way round.
  assert.strictEqual(
    push({ t: 'a', minHeight: 'stretch', position: { vertical: 'top', horizontal: 'centre' } }),
    'horizontal', 'a stretching height at centre fills nothing, on either axis order');
  assert.strictEqual(
    push({ t: 'a', minHeight: 'stretch', position: { vertical: 'top', horizontal: 'left' } }),
    'none', 'while off-centre it does');
}

/* ============================================ the initial available size, and the scale base */
{
  // THE AVAILABLE SIZE STARTS UNBOUNDED, so a label asked before `setAvailableSize` reports its natural
  // size rather than a crushed one. Observed through an `'auto'` font, which is the one path that
  // distinguishes "unbounded" from "bounded at 0": unbounded returns the item's size untouched, while any
  // finite bound sends it through the fitter.
  const early = labelOf({ t: 'abcd', fs: 'auto', padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item: { id: 'n', fs: 24 } });
  assert.strictEqual(early.toLabelDefinition({}).content[0].size, 24,
    'the item size, because neither axis is bounded yet');
  assert.strictEqual(early.getSize().width, 4 * 12, 'and the natural width, not zero');
}
{
  // `applyScaleFactor` MULTIPLIES THE **BASE** SCALE, and the base is only distinguishable from 1 on an
  // open combo with an `e`. Every plain-node fixture has a base of 1, where `baseScale * factor` and
  // `factor` are the same number.
  const combo = labelOf({ t: 'abcd', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item: { id: 'n', e: 3 }, asOpenCombo: true });
  combo.setAvailableSize(UNBOUNDED);
  assert.strictEqual(combo.getSize().width, 120, '4 characters at 10, times the combo scale of 3');
  assert.strictEqual(combo.applyScaleFactor(2), 6, 'the base times the factor, not the factor');
  combo.setAvailableSize({ width: 1, height: 1 });
  combo.setAvailableSize(UNBOUNDED);
  assert.strictEqual(combo.getSize().width, 240, 'so the label is six times its natural width');
}
{
  // THE OPEN-COMBO FLAG IS PASSED TO `resolveAlignment` TOO, where it defaults an unpositioned label to
  // OUTSIDE the body -- an open combo's box is full of its children, so there is no room inside it. That
  // is note 5's fourth effect, and no fixture built as a plain node can see it.
  const combo = labelOf({ t: 'a' }, { asOpenCombo: true });
  assert.strictEqual(combo.getPosition().vertical, 'outside-bottom',
    'an unpositioned combo label is placed below the body');
  assert.strictEqual(combo.isOutside(), true);
  assert.strictEqual(labelOf({ t: 'a' }).getPosition().vertical, 'middle',
    'while a plain node centres it');
}

/* ============================================ the available-text arithmetic */
{
  // THE MINIMUM DEFAULTS TO 0, NOT 1, and the difference is only visible when the available width is
  // itself below 1 -- everywhere else `Math.min(maxWidth, availableSize.width)` dominates the maximum.
  // Read through an `'auto'` font size, which is fitted against exactly this number.
  const fittedAt = width => {
    const label = labelOf({ t: 'aaaa', fs: 'auto', padding: { left: 0, right: 0, top: 0, bottom: 0 } },
      { item: { id: 'n', fs: 40 } });
    label.setAvailableSize({ width, height: 30 });
    return label.toLabelDefinition({}).content[0].size;
  };
  assert.ok(Math.abs(fittedAt(0.5) - 0.234375) < 1e-9, `half a pixel of width: got ${fittedAt(0.5)}`);
  assert.ok(Math.abs(fittedAt(1) - 0.7421875) < 1e-9, `one pixel: got ${fittedAt(1)}`);
  assert.ok(fittedAt(0.5) < fittedAt(1), 'and the two are told apart');
}
{
  // THE CLAMP AT 0 IS READ, not merely survived. A `maxWidth` narrower than the padding gives a
  // NEGATIVE text width before the clamp, and the existing crush fixture only asserted that nothing
  // threw. An `'auto'` font fitted against that width is where the clamped value actually lands.
  const crushed = labelOf({
    t: 'aaaa', fs: 'auto', maxWidth: 4, padding: { left: 10, right: 10, top: 0, bottom: 0 },
  }, { item: { id: 'n', fs: 40 } });
  crushed.setAvailableSize({ width: 1000, height: 1000 });
  const size = crushed.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(size - 0.234375) < 1e-9,
    `a text width of 0 rather than -16 fits at ${size}`);
}
{
  // `boundedSize` PADS THE CONTENT BEFORE COMPARING IT WITH THE AVAILABLE SIZE, which only matters when
  // the padded content is WIDER than the space available -- otherwise the maximum picks the available
  // size and the padding is invisible.
  const label = labelOf({
    t: 'abcd', fs: 20, minWidth: 'stretch', padding: { left: 20, right: 20, top: 0, bottom: 0 },
  });
  label.setAvailableSize({ width: 30, height: 100 });
  assert.strictEqual(label.getSize().width, 80,
    'the padded content, 40 of text and 40 of padding, beats the 30 available');
}
{
  // THE HEIGHT GUARD ASKS ABOUT THE **HEIGHT**. One axis bounded and the other not is the only input
  // that separates the two guards, and it is what an all-finite or all-infinite fixture cannot do: with
  // an unbounded height there is nothing to stretch into, so the content height stands.
  const label = labelOf({
    t: 'ab', fs: 20, minHeight: 'stretch', padding: { left: 0, right: 0, top: 0, bottom: 0 },
  });
  label.setAvailableSize({ width: 100, height: Number.POSITIVE_INFINITY });
  assert.ok(Math.abs(label.getSize().height - 21.6) < 1e-9,
    `one padded line, not an infinite stretch: got ${label.getSize().height}`);
  assert.ok(Number.isFinite(label.getSize().height));
}

/* ============================================ the auto-font cache and the truncation limit */
{
  // `setAvailableSize` CLEARS THE AUTO FONT SIZE along with the other two caches. Observable because a
  // re-fitted label reports a different size for the same text in a bigger box; a cache left standing
  // reports the size fitted to the OLD box.
  const label = labelOf({ t: 'abcd', fs: 'auto', padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item: { id: 'n', fs: 40 } });
  label.setAvailableSize({ width: 40, height: 40 });
  const small = label.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(small - 20.234375) < 1e-9, `fitted to the small box: ${small}`);
  label.setAvailableSize({ width: 400, height: 400 });
  const big = label.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(big - 200.234375) < 1e-9, `re-fitted to the big one: ${big}`);
}
{
  // AND THE AUTO FONT SIZE **IS** CACHED between calls at the same available size. Same probe as the
  // other three caches: mutate the style, which the caller owns, and ask again without invalidating.
  // The fitted size must not move, though the text it is fitted to has grown.
  const style = { t: 'aaaa', fs: 'auto', padding: { left: 0, right: 0, top: 0, bottom: 0 } };
  const label = labelOf(style, { item: { id: 'n', fs: 40 } });
  label.setAvailableSize({ width: 60, height: 60 });
  const first = label.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(first - 30.234375) < 1e-9, `fitted: ${first}`);
  style.t = 'aaaaaaaaaaaaaaaaaaaa';
  assert.strictEqual(label.toLabelDefinition({}).content[0].size, first,
    'the cached fit, not one recomputed for the longer text');
  label.setAvailableSize({ width: 61, height: 60 });
  const refitted = label.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(refitted - 6.1328125) < 1e-9,
    `and once invalidated the longer text fits much smaller: ${refitted}`);
}
{
  // ONE BOUNDED AXIS IS ENOUGH to reach the fitting path -- the early return needs BOTH unbounded --
  // and the fitted size is asserted as a value rather than as an inequality against the item's, because
  // a mutant that takes the early return returns the item's size and any loose bound admits it.
  const label = labelOf({ t: 'aaaaaaaaaa', fs: 'auto', padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item: { id: 'n', fs: 24 } });
  label.setAvailableSize({ width: 40, height: Number.POSITIVE_INFINITY });
  const fitted = label.toLabelDefinition({}).content[0].size;
  assert.ok(Math.abs(fitted - 8.0625) < 1e-9, `fitted to the bounded width: ${fitted}`);
  assert.notStrictEqual(fitted, 24, 'not the item size the unbounded early return would have given');
}
{
  // THE TRUNCATION LIMIT REACHES THE WRAP INPUT. Every other fixture in this file passes `false`, which
  // is a disabled branch: `truncateAndSplitLines` returns the text untouched. It also needs an item that
  // is truncatable at all -- the helper checks `item.type`, so an item without one is never truncated
  // however low the limit.
  const item = { id: 'n', type: 'node' };
  const truncated = labelOf({ t: 'abcdefgh', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item, maxLength: 6 });
  truncated.setAvailableSize(UNBOUNDED);
  assert.deepStrictEqual(truncated.toLabelDefinition({}).content.map(run => run.text), ['abc...'],
    'six characters, three of which are the ellipsis');
  assert.strictEqual(truncated.getSize().width, 60, 'and the label is measured on the truncated text');
  const whole = labelOf({ t: 'abcdefgh', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } },
    { item, maxLength: false });
  whole.setAvailableSize(UNBOUNDED);
  assert.strictEqual(whole.getSize().width, 80, 'against 80 with no limit');
}
{
  // A FONT ICON IS RE-FITTED TO THE GLYPH'S **DIAGONAL** before the scale is applied, because an icon is
  // one glyph inside a circular badge and box-fitting would let it overflow the corners. So an icon's
  // drawn size is NOT the resolved font size, which is the only thing an assertion on `isFontIcon` or on
  // the family can see.
  const iconAt = fs => {
    const label = labelOf({ fi: { t: 'A' }, fs, padding: { left: 0, right: 0, top: 0, bottom: 0 } });
    label.setAvailableSize(UNBOUNDED);
    return label.toLabelDefinition({}).content[0].size;
  };
  assert.ok(Math.abs(iconAt(20) - 24.975062189439555) < 1e-9,
    `the diagonal fit grows the glyph past its nominal size: ${iconAt(20)}`);
  assert.notStrictEqual(iconAt(20), 20, 'so it is not the resolved size passed through');
  // Proportional in the size, which is what identifies the fit as the reason rather than a constant.
  assert.ok(Math.abs(iconAt(100) - iconAt(20) * 5) < 1e-9);
  // A plain text label of the same size is NOT re-fitted, which is the contrast that localises this to
  // the icon path.
  const text = labelOf({ t: 'A', fs: 20, padding: { left: 0, right: 0, top: 0, bottom: 0 } });
  text.setAvailableSize(UNBOUNDED);
  assert.strictEqual(text.toLabelDefinition({}).content[0].size, 20);
}

/* ============================================ positionResolvingNext walks one step only */
{
  // `positionResolvingNext` RESOLVES A SINGLE REFERENCE, not a chain: it reads the previous label's
  // `getPosition()`, not its `getLastDefined*` walk. The two differ only where the previous label's own
  // vertical is itself unresolved, so a chain of three is the smallest fixture -- and the middle label
  // has to be `'inherit'` rather than `'next'`, because an `'inherit'` label whose predecessor is
  // outside is NOT itself outside (its own `'next'` arm never fires) while its walk does reach the
  // outside value.
  const chain = chainOf([
    { t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'centre' } },
    { t: 'c', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(chain[0].isOutside(), true, 'the head is outside');
  assert.strictEqual(chain[1].isOutside(), false,
    "an 'inherit' label does not inherit outside-ness -- only a 'next' label does");
  assert.strictEqual(chain[1].getLastDefinedVertical(), 'outside-top',
    'though its WALK reaches the outside value, which is what the two readings disagree about');
  assert.strictEqual(chain[2].isOutside(), false,
    "so the 'next' label resolves to its predecessor's own 'inherit', not to the walked 'outside-top'");
}
{
  // BOTH INHERITANCE ARMS REQUIRE THE LABEL'S OWN VERTICAL TO BE `'next'`. Dropping that test from arm 3
  // leaves "my predecessor is outside", which is true of a label that named its own position -- and the
  // existing `named` fixture cannot see it, because its predecessor is `'bottom'` and not outside.
  const [, named] = chainOf([
    { t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } },
    { t: 'b', position: { vertical: 'middle', horizontal: 'centre' } },
  ]);
  assert.strictEqual(named.isOutside(), false,
    'a label that names both its own axes is inside, however its outside predecessor sits');
}

console.log('MODULE: all assertions passed');
