/**
 * Persisted suite for `src/bubbleRendering.js` (2 importers) and `src/donutRing.js` (1 importer).
 *
 * Artifact provenance: bubbles are 18481-18534 and 22557-22591 — `Ww -> largestOf`,
 * `Nw -> emitBubble`, `Uw -> emitBubbleTail`, `qM -> buildBubbleDescriptor`; the donut is
 * 22591-22617 — `eI -> describeDonut`, `$M -> SEAM_OVERLAP`.
 *
 * Both modules are pure geometry emitters, so the suite records **every emitter call in order with
 * its full argument list** and compares the whole array. Nothing here is asserted as "positive" or
 * "finite": a bubble box has four plausible-looking coordinates whichever way its quadrant logic is
 * wired, and a donut arc's start and end angles are both radians in range for almost any error.
 *
 * The fixtures are chosen so no two quantities coincide: `unzoom` 3 with `scale` 2 (so a screen scale
 * of 6 cannot be mistaken for either), a font size of 10 against a default of 14, `anchorIndex` 7,
 * and a `halfWidth` of 30 against a `halfHeight` of 20 for the donut. Both a `ne` and a `sw` bubble
 * are emitted, because the west and south shifts are the only places the quadrant is read.
 *
 * Four documented artifact defects are pinned rather than fixed:
 *  1. `emitBubble` measures the **array** of lines rather than each line, so a two-line bubble gives
 *     every line the comma-joined width of the block;
 *  2. `buildBubbleDescriptor` does the same AND loses the bold flag, because its callback parameter
 *     shadows the bubble style — so the same bold bubble measures differently through the two paths;
 *  3. both paths `delete bubbleStyle.g.e`, mutating the caller's glyph permanently;
 *  4. `describeDonut` compares an array index against a count of *positive* values when deciding
 *     which segment is last, so with a zero in the list the seam overlap lands on the wrong segment.
 *
 * Run: node core-bubble-rendering.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { largestOf, emitBubbleTail, emitBubble, buildBubbleDescriptor } from '../src/render/bubbleRendering.js';
import { describeDonut } from '../src/render/donutRing.js';
import { LinkShape, ID_SUFFIX_SEPARATOR, PrimitiveType, STYLE } from '../src/core/constants.js';
import { NAMED_COLORS } from '../src/core/color.js';
import { LAYER } from '../src/render/layerStack.js';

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
const FONTS = { text: 'T-Face', icon: 'I-Face' };
const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);

/** Records every emitter call in order, including the layer switches. */
const recorder = (layer = 'ITEMS') => {
  const calls = [];
  const rec = (name) => (...args) => { calls.push([name, args]); };
  return {
    calls,
    layer,
    names: () => calls.map(([name]) => name),
    getLayer() { return this.layer; },
    setLayer(next) { this.layer = next; calls.push(['setLayer', [next]]); },
    rect: rec('rect'),
    text: rec('text'),
    triangle: rec('triangle'),
    circle: rec('circle'),
  };
};

const bubble = (style, { keepLayer = false, anchorIndex = 7, verticalOffset = 5, scale = 2 } = {}) => {
  const emitter = recorder();
  emitBubble(
    emitter, ctx, 'n1', verticalOffset, scale, style, keepLayer,
    { unzoom: 3, easingValue: 1 },
    { truncateLabel: false, fontFamily: 'Chart-Face' },
    { showFullLabel: null }, unicode, 14, anchorIndex, { getImage: () => undefined },
  );
  return emitter;
};

const BUBBLE_ID = `n1${ID_SUFFIX_SEPARATOR}bu`;

// --- largest of a list ----------------------------------------------------------------------------
{
  assert.strictEqual(largestOf([]), 0, 'an empty list is 0, not -Infinity');
  assert.strictEqual(largestOf([3, 9, 4]), 9);
  assert.strictEqual(largestOf([9, 3, 4]), 9, 'and it is not just the first element');
  assert.strictEqual(largestOf([3, 4, 9]), 9, 'nor the last');
  // Seeded from 0, so a list of negatives answers 0.
  assert.strictEqual(largestOf([-3, -9]), 0);
  assert.strictEqual(largestOf([-3, 2]), 2);
}

// --- the tail's two triangles ---------------------------------------------------------------------
{
  const emitter = recorder();
  const points = { x1: 10, y1: 20, x2: 30, y2: 20, x3: 10, y3: 45 };
  emitBubbleTail(emitter, points, { dx: 3, dy: -4 }, '#b', 2, '#f', 'id1', 7);
  // Two triangles, in order: the outlined one first, then the unstroked cover.
  assert.deepStrictEqual(emitter.names(), ['triangle', 'triangle']);
  assert.deepStrictEqual(emitter.calls[0][1], [
    10, 20, 30, 20, 10, 45, '#b', 2, '#f', true, 'id1', 7, LinkShape.None,
  ]);
  // The cover is displaced by the whole offset on every one of its three points, and its border
  // width is -1, this codebase's "no stroke" sentinel.
  assert.deepStrictEqual(emitter.calls[1][1], [
    13, 16, 33, 16, 13, 41, '#b', -1, '#f', true, 'id1', 7, LinkShape.None,
  ]);
  // A zero offset still emits both, so the cover is unconditional.
  const flat = recorder();
  emitBubbleTail(flat, points, { dx: 0, dy: 0 }, '#b', 2, '#f', 'id1', 0);
  assert.strictEqual(flat.calls.length, 2);
  assert.deepStrictEqual(flat.calls[0][1].slice(0, 6), flat.calls[1][1].slice(0, 6));
}

// --- a bubble in the default quadrant -------------------------------------------------------------
{
  const emitter = bubble({ t: 'AB', fs: 10 });
  // Order: switch into the bubble layer, box, text, tail (two triangles), switch back. The glyph
  // emitter is called but emits nothing without a glyph.
  assert.deepStrictEqual(emitter.names(), [
    'setLayer', 'rect', 'text', 'triangle', 'triangle', 'setLayer',
  ]);
  assert.deepStrictEqual(emitter.calls[0][1], [LAYER.BUBBLES]);
  assert.deepStrictEqual(emitter.calls[5][1], ['ITEMS'], 'the previous layer is restored');

  // The box. screenScale is 2 * 3 = 6; the text measures round(2*6*10/26) = 5, times 6 = 30 on
  // screen; the box is 2*14*6 = 168 of margin plus that, and 13*6 + 5 clear of the anchor.
  assert.deepStrictEqual(emitter.calls[1][1], [
    15, -242, 213, -80,
    NAMED_COLORS.graphviz, 12, NAMED_COLORS.white, true, BUBBLE_ID, 7, [48, 48, 48, 48],
  ]);
  // The corner radii are the same on all four corners and scaled.
  assert.strictEqual(STYLE.bubbleBorderRadius * 6, 48);

  // The text line, with its backing box running to the box's own right and bottom edges.
  assert.deepStrictEqual(emitter.calls[2][1], [
    96, -164, 'AB', NAMED_COLORS.black, 60, false, BUBBLE_ID, 7, 'Chart-Face', false,
    30, false, false, 87, -194, 213, -80,
  ]);

  // The tail: base on the box's bottom edge, inset from the left by the x offset, pointing down.
  assert.deepStrictEqual(emitter.calls[3][1], [
    75, -86, 135, -86, 75, -8,
    NAMED_COLORS.graphviz, 12, NAMED_COLORS.white, true, BUBBLE_ID, 7, LinkShape.None,
  ]);
  // The cover moves right by half a border and UP by the outline offset.
  assert.deepStrictEqual(emitter.calls[4][1], [
    81, -104, 141, -104, 81, -26,
    NAMED_COLORS.graphviz, -1, NAMED_COLORS.white, true, BUBBLE_ID, 7, LinkShape.None,
  ]);

  // Nothing at all without text — not even a box.
  assert.deepStrictEqual(bubble({ fs: 10 }).names(), []);
  assert.deepStrictEqual(bubble({ t: '', fs: 10 }).names(), []);
  // ...and the layer is not switched either, since the return precedes it.
  assert.strictEqual(bubble({ t: '' }).layer, 'ITEMS');

  // `keepLayer` suppresses both switches — the restore still runs, harmlessly.
  const kept = bubble({ t: 'AB', fs: 10 }, { keepLayer: true });
  assert.deepStrictEqual(kept.names(), ['rect', 'text', 'triangle', 'triangle', 'setLayer']);
  assert.deepStrictEqual(kept.calls[4][1], ['ITEMS'], 'restored to the layer it was already on');

  // The style defaults: graphviz border, white fill, black text, and the caller's default font size.
  const defaulted = bubble({ t: 'AB' }).calls[1][1];
  assert.strictEqual(defaulted[4], NAMED_COLORS.graphviz);
  assert.strictEqual(defaulted[6], NAMED_COLORS.white);
  assert.strictEqual(bubble({ t: 'AB' }).calls[2][1][4], 14 * 6, 'the default font size is used');
  // A string font size is coerced with a unary plus, so the line pitch is arithmetic and not string
  // concatenation — which would only show up in the box's height.
  assert.deepStrictEqual(bubble({ t: 'AB', fs: '10' }).calls[1][1], bubble({ t: 'AB', fs: 10 }).calls[1][1]);
  assert.strictEqual(bubble({ t: 'AB', fs: '10' }).calls[2][1][4], 60, 'a string font size is coerced');
  // ...and each is overridable independently.
  const styled = bubble({ t: 'AB', fs: 10, b: '#b0b', c: '#0c0', fc: '#00f', ff: 'Own-Face' });
  assert.strictEqual(styled.calls[1][1][4], '#b0b');
  assert.strictEqual(styled.calls[1][1][6], '#0c0');
  assert.strictEqual(styled.calls[2][1][3], '#00f');
  assert.strictEqual(styled.calls[2][1][8], 'Own-Face');
  // Bold is passed as a boolean, not as the raw value.
  assert.strictEqual(bubble({ t: 'AB', fs: 10, fb: 1 }).calls[2][1][5], true);
  assert.strictEqual(bubble({ t: 'AB', fs: 10 }).calls[2][1][5], false);
}

// --- the south-west quadrant ----------------------------------------------------------------------
{
  const emitter = bubble({ t: 'AB\nCDE', fs: 10, p: 'sw' });
  assert.deepStrictEqual(emitter.names(), [
    'setLayer', 'rect', 'text', 'text', 'triangle', 'triangle', 'setLayer',
  ]);
  // The box is shifted left by its own width and down below the anchor. Both coordinates are
  // negative in x and positive in y, which the `ne` fixture cannot show.
  assert.deepStrictEqual(emitter.calls[1][1].slice(0, 4), [-261, 86, -9, 326]);

  // PINNED DEFECT: both lines are credited with the width of the whole ARRAY, `'AB,CDE'` — six
  // characters — rather than their own. So both text calls report 84, and the box is sized from it.
  assert.strictEqual(emitter.calls[2][1][10], 84);
  assert.strictEqual(emitter.calls[3][1][10], 84);
  assert.strictEqual(emitter.calls[2][1][10], emitter.calls[3][1][10],
    'the two lines measure the same because the array is measured, not the line');
  // The text itself is per line, so the defect is in the width alone.
  assert.strictEqual(emitter.calls[2][1][2], 'AB');
  assert.strictEqual(emitter.calls[3][1][2], 'CDE');
  // The second line sits one line pitch below the first: (10 + 3) * 6.
  assert.strictEqual(emitter.calls[3][1][1] - emitter.calls[2][1][1], 78);

  // The tail leaves the box's RIGHT edge, so its width and the cover's dx both reverse, and it
  // points UP out of the box's top edge.
  assert.deepStrictEqual(emitter.calls[4][1].slice(0, 6), [-69, 80, -129, 80, -69, 2]);
  assert.deepStrictEqual(emitter.calls[5][1].slice(0, 6), [-75, 98, -135, 98, -75, 20]);
  // The tail's base is on the box's TOP edge for a southern bubble, and below its bottom otherwise.
  assert.ok(emitter.calls[4][1][1] < emitter.calls[1][1][1] + 10, 'the base is at the top of the box');

  // West alone: shifted left, but still above the anchor.
  const west = bubble({ t: 'AB', fs: 10, p: 'nw' });
  assert.deepStrictEqual(west.calls[1][1].slice(0, 4), [-207, -242, -9, -80]);
  // South alone: below the anchor, but not shifted left.
  const south = bubble({ t: 'AB', fs: 10, p: 'se' });
  assert.deepStrictEqual(south.calls[1][1].slice(0, 4), [15, 86, 213, 248]);
  // The quadrant is read from the FIRST character for south and the SECOND for west, so a
  // one-character position is northern and eastern.
  assert.deepStrictEqual(bubble({ t: 'AB', fs: 10, p: 'n' }).calls[1][1].slice(0, 4),
    bubble({ t: 'AB', fs: 10 }).calls[1][1].slice(0, 4));
  assert.deepStrictEqual(bubble({ t: 'AB', fs: 10, p: 's' }).calls[1][1].slice(0, 4), [15, 86, 213, 248]);
  // A non-string position is coerced before being read.
  assert.deepStrictEqual(bubble({ t: 'AB', fs: 10, p: 0 }).calls[1][1].slice(0, 4),
    bubble({ t: 'AB', fs: 10 }).calls[1][1].slice(0, 4), 'a falsy position takes the default');
}

// --- the glyph gutter, and the mutation of the caller's glyph --------------------------------------
{
  const glyph = { c: '#fff', t: 'G', e: 4 };
  const emitter = bubble({ t: 'AB', fs: 10, g: glyph });
  // PINNED: the glyph's own scale is DELETED from the caller's object, permanently.
  assert.strictEqual('e' in glyph, false, "the caller's glyph loses its scale");
  // The gutter widens the box by bubbleGlyphDx * screenScale = 17 * 6 = 102.
  const withGlyph = emitter.calls[1][1];
  const withoutGlyph = bubble({ t: 'AB', fs: 10 }).calls[1][1];
  assert.strictEqual(withGlyph[2] - withoutGlyph[2], 102, 'the gutter widens the box on the right');
  assert.strictEqual(withGlyph[0], withoutGlyph[0], 'and not on the left');
  // The text is pushed right by the same gutter. (With a glyph the emitter also receives a circle,
  // so the text call is located by name rather than by index.)
  // The LAST text call: a glyph with its own label emits text of its own, before the bubble's.
  const textCallOf = (e) => e.calls.filter(([name]) => name === 'text').pop()[1];
  assert.strictEqual(textCallOf(emitter)[0] - textCallOf(bubble({ t: 'AB', fs: 10 }))[0], 102);
  // The glyph itself is emitted, as a circle centred vertically on the box.
  const circleCall = emitter.calls.find(([name]) => name === 'circle')[1];
  assert.strictEqual(circleCall[0], 102, 'the glyph sits in the gutter');
  assert.strictEqual(circleCall[1], (emitter.calls[1][1][1] + emitter.calls[1][1][3]) / 2);
  // A west bubble grows leftward by the gutter instead.
  const west = bubble({ t: 'AB', fs: 10, g: { c: '#fff', t: 'G' }, p: 'nw' }).calls[1][1];
  assert.strictEqual(west[0], -309);
  assert.strictEqual(west[2], -9);
  // The quadrant is read one character at a time, not as a suffix: a position with anything trailing
  // is still western. Transcribed as found — the position is stringified rather than validated.
  assert.deepStrictEqual(
    bubble({ t: 'AB', fs: 10, p: 'nwx' }).calls[1][1],
    bubble({ t: 'AB', fs: 10, p: 'nw' }).calls[1][1],
    'only character 1 decides west',
  );
  assert.deepStrictEqual(
    bubble({ t: 'AB', fs: 10, p: 'sxx' }).calls[1][1],
    bubble({ t: 'AB', fs: 10, p: 'se' }).calls[1][1],
    'and only character 0 decides south',
  );
}

// --- truncation reaches the line splitter ---------------------------------------------------------
{
  /** As `bubble`, but with the truncation options that the main fixture switches off. */
  const truncating = (style, truncateLabel, showFullLabel) => {
    const emitter = recorder();
    emitBubble(
      emitter, ctx, 'n1', 5, 2, style, false,
      { unzoom: 3, easingValue: 1 },
      { truncateLabel, fontFamily: 'Chart-Face' },
      { showFullLabel }, unicode, 14, 7, { getImage: () => undefined },
    );
    return emitter;
  };
  const textOf = (e) => e.calls.find(([name]) => name === 'text')[1][2];
  // `truncateAndSplitLines` only truncates an item whose `type` is `node` or `link`, and the bubble
  // style is what it receives as that item — so the limit has to reach it to have any effect.
  // 20 characters at a limit of 8 becomes 5 kept plus an ellipsis.
  assert.strictEqual(textOf(truncating({ t: 'A'.repeat(20), fs: 10, type: 'node', id: 'n1' }, 8, null)),
    'AAAAA...', 'the truncation limit reaches the splitter');
  // ...and it is the OPTION's limit, not a hardcoded absence of one.
  assert.strictEqual(textOf(truncating({ t: 'A'.repeat(20), fs: 10, type: 'node', id: 'n1' }, false, null)),
    'A'.repeat(20), 'no limit, no truncation');
  // `showFullLabel` exempts the named id, and it is passed through as the exempt id rather than as a
  // flag: naming a DIFFERENT item does not exempt this one.
  assert.strictEqual(textOf(truncating({ t: 'A'.repeat(20), fs: 10, type: 'node', id: 'n1' }, 8, 'n1')),
    'A'.repeat(20), 'the exempt id suppresses truncation');
  assert.strictEqual(textOf(truncating({ t: 'A'.repeat(20), fs: 10, type: 'node', id: 'n1' }, 8, 'other')),
    'AAAAA...', 'a different exempt id does not');
  // A non-truncatable type is never truncated, which is what makes the style double as the item.
  assert.strictEqual(textOf(truncating({ t: 'A'.repeat(20), fs: 10, id: 'n1' }, 8, null)),
    'A'.repeat(20), 'only nodes and links are truncatable');
}

// --- the descriptor path's font family fallback ----------------------------------------------------
{
  // CORRUPTION PINNED. The measurement's family argument is `fontFamily || unicode`, so when neither
  // the bubble nor `fontFamilies.text` supplies a family, the *unicode helper object* is handed to
  // `measureText` as a font name. That is invisible in the measured width — the width depends on the
  // text, not the family — so it is observed here through the font string the context is given.
  const fontProbe = () => {
    const fonts = [];
    return {
      fonts,
      font: '',
      measureText(text) { fonts.push(this.font); return { width: String(text).length * 6 }; },
    };
  };
  const named = fontProbe();
  buildBubbleDescriptor({ t: 'AB' }, 'n1', 100, 50, named, unicode, false, FONTS);
  assert.ok(named.fonts.some(f => f.includes('T-Face')), 'a resolved family reaches measureText');
  assert.ok(!named.fonts.some(f => f.includes('[object Object]')), 'and the fallback is not used');
  assert.ok(named.fonts.every(f => f.includes('px')), 'the probe sees a real font string');

  // With no family at all the `|| unicode` operand is taken, and `applyFont` then calls `.includes`
  // on it — so the corruption does not merely mis-name the font, it throws. Dropping the operand
  // would make this case measure against the fallback family instead and return normally.
  assert.throws(
    () => buildBubbleDescriptor({ t: 'AB' }, 'n1', 100, 50, fontProbe(), unicode, false, { text: '', icon: 'I' }),
    TypeError,
    'the unicode helper reaches applyFont as a font name',
  );
  // The `emitBubble` twin has no such operand, so the same input is measured against the fallback.
  const survives = recorder();
  emitBubble(
    survives, fontProbe(), 'n1', 5, 2, { t: 'AB', fs: 10 }, false,
    { unzoom: 3, easingValue: 1 }, { truncateLabel: false, fontFamily: '' },
    { showFullLabel: null }, unicode, 14, 7, { getImage: () => undefined },
  );
  assert.strictEqual(survives.names().filter(n => n === 'text').length, 1,
    'the emitter path has no unicode operand and does not throw');
}

// --- the descriptor twin --------------------------------------------------------------------------
{
  const built = buildBubbleDescriptor({ t: 'AB', fs: 10 }, 'n1', 100, 50, ctx, unicode, false, FONTS);
  // Nothing is multiplied by a screen scale on this path: the constants appear bare.
  assert.deepStrictEqual(
    { x1: built.x1, y1: built.y1, x2: built.x2, y2: built.y2 },
    { x1: 100.5, y1: 10.5, x2: 133.5, y2: 37.5 },
  );
  assert.strictEqual(built.type, PrimitiveType.rectangle);
  assert.strictEqual(built.id, 'n1');
  assert.deepStrictEqual(built.border, { colour: NAMED_COLORS.graphviz, width: 2 });
  assert.strictEqual(built.fill, NAMED_COLORS.white);
  assert.deepStrictEqual(built.cornerRadii, [8, 8, 8, 8]);
  assert.strictEqual(built.glyphContent, undefined, 'no glyph, no glyph descriptor');
  // The box itself carries no content: the text lives in its own descriptors.
  assert.strictEqual(built.content, undefined);
  // One rectangle per line, each running to the box's right and bottom edges rather than to the
  // line's own extent.
  assert.strictEqual(built.textContent.length, 1);
  assert.deepStrictEqual(built.textContent[0], {
    id: 'n1',
    type: PrimitiveType.rectangle,
    x1: 114, y1: 18.5, x2: 133.5, y2: 37.5,
    border: undefined,
    fill: undefined,
    cornerRadii: undefined,
    content: { text: 'AB', fontFamily: 'T-Face', size: 10, colour: undefined, bold: false, width: 5 },
  });
  // The tail, and the cover displacement in the form `emitBubbleTail` consumes.
  assert.deepStrictEqual(built.triangle, {
    x1: 110.5, y1: 36.5, x2: 120.5, y2: 36.5, x3: 110.5, y3: 49.5,
  });
  assert.deepStrictEqual(built.outline, { dx: 1, dy: -3 });

  // The font size defaults to the module-level default rather than to the chart's.
  assert.strictEqual(
    buildBubbleDescriptor({ t: 'AB' }, 'n1', 100, 50, ctx, unicode, false, FONTS).textContent[0].content.size,
    14,
  );
  // The family falls back to the chart's text family, and the colours to the same defaults as the
  // emitting path.
  const styled = buildBubbleDescriptor(
    { t: 'AB', fs: 10, b: '#b0b', c: '#0c0', fc: '#00f', ff: 'Own-Face' },
    'n1', 100, 50, ctx, unicode, false, FONTS,
  );
  assert.deepStrictEqual(styled.border, { colour: '#b0b', width: 2 });
  assert.strictEqual(styled.fill, '#0c0');
  assert.strictEqual(styled.textContent[0].content.colour, '#00f');
  assert.strictEqual(styled.textContent[0].content.fontFamily, 'Own-Face');

  // PINNED CORRUPTION: the bold flag is lost from the MEASUREMENT because the callback's parameter
  // shadows the style — while the content object still records bold correctly. So the two bubble
  // paths disagree: a bold bubble measures wider through `emitBubble`.
  const boldFace = {
    font: '',
    measureText(text) {
      return { width: String(text).length * (this.font.includes(' bold ') ? 30 : 6) };
    },
  };
  const boldBuilt = buildBubbleDescriptor(
    { t: 'AB', fs: 10, fb: true, ff: 'Weighed-A' }, 'n1', 100, 50, boldFace, unicode, false, FONTS,
  );
  const plainBuilt = buildBubbleDescriptor(
    { t: 'AB', fs: 10, ff: 'Weighed-B' }, 'n1', 100, 50, boldFace, unicode, false, FONTS,
  );
  assert.strictEqual(boldBuilt.textContent[0].content.bold, true, 'it renders bold...');
  assert.strictEqual(
    boldBuilt.textContent[0].content.width,
    plainBuilt.textContent[0].content.width,
    '...but measures as though it were not',
  );
  // The emitting path measures the same bubble bold, and so comes out wider.
  const emittedBold = recorder();
  emitBubble(
    emittedBold, boldFace, 'n1', 5, 1, { t: 'AB', fs: 10, fb: true, ff: 'Weighed-C' }, true,
    { unzoom: 1, easingValue: 1 }, { truncateLabel: false, fontFamily: 'Chart-Face' },
    { showFullLabel: null }, unicode, 14, 0, { getImage: () => undefined },
  );
  assert.ok(
    emittedBold.calls[1][1][10] > boldBuilt.textContent[0].content.width,
    'the two paths disagree on the width of a bold bubble',
  );

  // Same array-measurement defect as the emitting path: two lines, one width.
  const multi = buildBubbleDescriptor(
    { t: 'AB\nCDE', fs: 10, p: 'sw', g: { c: '#fff', t: 'G', e: 4 } },
    'n1', 100, 50, ctx, unicode, false, FONTS,
  );
  assert.strictEqual(multi.textContent[0].content.width, 14);
  assert.strictEqual(multi.textContent[1].content.width, 14);
  // The lines themselves are per line, and each rectangle starts after the margin AND the gutter.
  assert.strictEqual(multi.textContent[0].content.text, 'AB');
  assert.strictEqual(multi.textContent[1].content.text, 'CDE');
  assert.strictEqual(multi.textContent[0].x1, -128);
  assert.strictEqual(multi.textContent[1].x1, -128);
  assert.strictEqual(multi.textContent[0].x1 - multi.x1, 30.5, 'margin 14 plus gutter 17, less the half pixel');
  // The west/south quadrant: the box's right edge at the anchor, growing downward.
  assert.deepStrictEqual(
    { x1: multi.x1, y1: multi.y1, x2: multi.x2, y2: multi.y2 },
    { x1: -158.5, y1: -36.5, x2: -99.5, y2: 3.5 },
  );
  // The tail reverses with the quadrant, on both axes.
  assert.deepStrictEqual(multi.triangle, {
    x1: -109.5, y1: -35.5, x2: -119.5, y2: -35.5, x3: -109.5, y3: -48.5,
  });
  assert.deepStrictEqual(multi.outline, { dx: -1, dy: 3 });
  // The glyph descriptor: a circle in the gutter, vertically centred on the box, carrying the
  // glyph's own style and content — and its scale deleted, so its radius is the unscaled 10.
  assert.deepStrictEqual(multi.glyphContent, {
    id: 'n1',
    type: PrimitiveType.circle,
    x: -143.5,
    y: -16.5,
    r: 10,
    border: { colour: NAMED_COLORS.graphviz, width: 2 },
    fill: '#fff',
    content: { text: 'G', fontFamily: 'T-Face', size: 12, colour: undefined, bold: true, width: 3, wmargin: 4 },
  });
  near(multi.glyphContent.y, (multi.y1 + multi.y2) / 2, 'the glyph is centred on the box');
  // The second line sits one pitch below the first: fontSize + lineGap, unscaled.
  assert.strictEqual(multi.textContent[1].y1 - multi.textContent[0].y1, 13);
  assert.strictEqual(STYLE.lineGap, 3);

  // The glyph is built in ROUND mode: wide mode is refused, so a long glyph label is truncated to
  // four characters rather than stretching the badge.
  const wideGlyph = buildBubbleDescriptor(
    { t: 'AB', fs: 10, g: { c: '#fff', t: 'GLYPHTEXT', w: true } },
    'n1', 100, 50, ctx, unicode, false, FONTS,
  );
  assert.strictEqual(wideGlyph.glyphContent.content.text, 'GLYP', 'the glyph is not allowed to stretch');
  assert.strictEqual(wideGlyph.glyphContent.content.size, 7);

  // Truncation is threaded through, and the exempt id is always null on this path.
  const truncated = buildBubbleDescriptor(
    { t: 'ABCDEFGHIJ', fs: 10, type: 'node', id: 'n1' }, 'n1', 100, 50, ctx, unicode, 6, FONTS,
  );
  assert.strictEqual(truncated.textContent[0].content.text, 'ABC...');
}

// --- the donut ------------------------------------------------------------------------------------
{
  const shape = { halfWidth: 30, halfHeight: 20, bw: 1 };
  // No donut, or no usable thickness: `undefined`, not an empty list.
  assert.strictEqual(describeDonut({ id: 'n1' }, shape), undefined);
  assert.strictEqual(describeDonut({ id: 'n1', donut: { w: 0, v: [1, 1], c: ['r'] } }, shape), undefined);
  assert.strictEqual(describeDonut({ id: 'n1', donut: { w: -3, v: [1, 1], c: ['r'] } }, shape), undefined);
  assert.strictEqual(describeDonut({ id: 'n1', donut: { v: [1, 1], c: ['r'] } }, shape), undefined);

  // Three segments with a gap. The radius hugs the SHORTER half-extent, plus the node's border
  // width, minus the gap: 20 + 1 - 2 = 19.
  const ring = describeDonut(
    { id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g', 'b'], v: [1, 1, 2] } }, shape,
  );
  assert.strictEqual(ring.length, 3);
  assert.deepStrictEqual(ring.map(arc => arc.r), [19, 19, 19]);
  assert.deepStrictEqual(ring.map(arc => arc.fill), ['r', 'g', 'b']);
  assert.deepStrictEqual(ring.map(arc => arc.width), [4, 4, 4]);
  assert.deepStrictEqual(ring.map(arc => arc.id), [
    `n1${ID_SUFFIX_SEPARATOR}do0`, `n1${ID_SUFFIX_SEPARATOR}do1`, `n1${ID_SUFFIX_SEPARATOR}do2`,
  ]);
  assert.deepStrictEqual(ring.map(arc => arc.type), [PrimitiveType.arc, PrimitiveType.arc, PrimitiveType.arc]);
  assert.deepStrictEqual(ring.map(arc => [arc.x, arc.y]), [[0, 0], [0, 0], [0, 0]]);

  // The angles, exactly. The gap is a WIDTH, converted to an angle against the ring's mid-line
  // radius (20 + 1/2), and the first segment starts half a gap before top dead centre.
  const gapAngle = 2 / 20.5;
  near(ring[0].startAngle, -Math.PI / 2 + gapAngle / 2, 'the first segment starts half a gap late');
  const available = 2 * Math.PI - 3 * gapAngle;
  near(ring[0].endAngle, ring[0].startAngle + available / 4, 'a quarter of the values');
  near(ring[1].startAngle, ring[0].endAngle + gapAngle, 'one gap between neighbours');
  near(ring[1].endAngle, ring[1].startAngle + available / 4);
  near(ring[2].startAngle, ring[1].endAngle + gapAngle);
  near(ring[2].endAngle, ring[2].startAngle + available / 2, 'half the values, so twice the arc');
  // The whole ring plus its gaps is one turn.
  near((ring[2].endAngle + gapAngle / 2) - (ring[0].startAngle - gapAngle / 2), 2 * Math.PI, 'a full turn');
  // Segments run CLOCKWISE from the top, i.e. increasing angle from -PI/2.
  assert.ok(ring[0].startAngle < ring[0].endAngle && ring[0].endAngle < ring[2].startAngle);

  // The proportions come from the values, not from the count.
  const uneven = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g'], v: [1, 9] } }, shape);
  assert.ok(
    (uneven[1].endAngle - uneven[1].startAngle) > 8 * (uneven[0].endAngle - uneven[0].startAngle),
    'a value nine times larger gets nine times the arc',
  );

  // Colours cycle when there are fewer than values.
  const cycled = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g'], v: [1, 1, 1] } }, shape);
  assert.deepStrictEqual(cycled.map(arc => arc.fill), ['r', 'g', 'r']);

  // ONE positive value is a full CIRCLE, not an arc, and it takes that value's colour and index —
  // even when the value is not first.
  // A NEGATIVE value is not counted as positive — the count uses `> 0`, not truthiness — but it is
  // not skipped either, because the skip tests `0 === value`. So it takes an arc while contributing
  // no gap to the budget, and since it also reduces the total the arcs run right around the circle.
  // Transcribed as found, and pinned exactly: counting it would change every angle in the ring.
  const negative = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g', 'b'], v: [1, -1, 1] } }, shape);
  assert.strictEqual(negative.length, 3, 'a negative value still gets an arc');
  const negGap = 2 / 20.5;
  const negAvailable = 2 * Math.PI - 2 * negGap;
  near(negative[0].startAngle, -Math.PI / 2 + negGap / 2, 'two gaps budgeted, not three');
  near(negative[0].endAngle, negative[0].startAngle + negAvailable, 'the total of 1 makes each unit a full ring');
  near(negative[1].endAngle, negative[1].startAngle - negAvailable, 'and a negative value runs backwards');
  // A NaN value is likewise not skipped, since the skip is an exact `0 ===` test, and the NaN then
  // spreads through every following start angle.
  const withNaN = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g', 'b'], v: [1, NaN, 1] } }, shape);
  assert.strictEqual(withNaN.length, 3, 'a NaN value is not skipped');
  assert.ok(Number.isNaN(withNaN[1].startAngle) && Number.isNaN(withNaN[2].startAngle));
  near(withNaN[0].startAngle, -Math.PI / 2 + negGap / 2, 'the first segment is still placed');

  // NO positive value at all: an empty list, not a full circle. The single-segment shortcut is an
  // exact `1 ===` test, so a count of zero falls through to the loop, where every zero is skipped.
  assert.deepStrictEqual(
    describeDonut({ id: 'n1', donut: { w: 4, c: ['r', 'g'], v: [0, 0] } }, { halfWidth: 30, halfHeight: 20 }),
    [],
  );

  const single = describeDonut({ id: 'n1', donut: { w: 4, c: ['r', 'g'], v: [0, 5] } }, { halfWidth: 30, halfHeight: 20 });
  assert.deepStrictEqual(single, [{
    id: `n1${ID_SUFFIX_SEPARATOR}do1`,
    type: PrimitiveType.circle,
    x: 0, y: 0, r: 20,
    border: { width: 4, colour: 'g' },
    fill: undefined,
    content: undefined,
  }]);
  // With no gap and no node border the radius is the plain half-extent.
  assert.strictEqual(single[0].r, 20);
  // The single-segment colour is looked up at the RAW index, without the cycling the arc path uses.
  // With one colour and the positive value third, the lookup falls off the end and the circle has no
  // colour at all — where a cycled lookup would give it the first one.
  const offEnd = describeDonut(
    { id: 'n1', donut: { w: 4, c: ['r', 'g'], v: [0, 0, 5] } }, { halfWidth: 30, halfHeight: 20 },
  );
  assert.strictEqual(offEnd[0].id, `n1${ID_SUFFIX_SEPARATOR}do2`);
  assert.deepStrictEqual(offEnd[0].border, { width: 4, colour: undefined },
    'the single-segment colour is not cycled');
  // A gap still reduces the single-segment radius.
  assert.strictEqual(
    describeDonut({ id: 'n1', donut: { w: 4, bw: 3, c: ['r'], v: [5] } }, { halfWidth: 30, halfHeight: 20 })[0].r,
    17,
  );

  // Gaps that consume the whole circle emit NOTHING — an empty array, not inverted arcs.
  const eaten = describeDonut(
    { id: 'n1', donut: { w: 4, bw: 70, c: ['r', 'g'], v: [1, 1] } }, { halfWidth: 30, halfHeight: 20 },
  );
  assert.deepStrictEqual(eaten, []);
  // Just inside that boundary a ring is still produced.
  const tight = describeDonut(
    { id: 'n1', donut: { w: 4, bw: 60, c: ['r', 'g'], v: [1, 1] } }, { halfWidth: 30, halfHeight: 20 },
  );
  assert.strictEqual(tight.length, 2);
  assert.ok(tight[0].endAngle > tight[0].startAngle, 'the arcs are not inverted');

  // The seam overlap, applied ONLY when no gap was asked for. With every value positive it lands
  // where it should: the first segment starts early, the middle one ends late, the last does not.
  const seamed = describeDonut({ id: 'n1', donut: { w: 4, bw: 0, c: ['r', 'g', 'b'], v: [1, 1, 1] } }, shape);
  const third = (2 * Math.PI) / 3;
  near(seamed[0].startAngle, -Math.PI / 2 - Math.PI / 256, 'the first segment starts a seam early');
  near(seamed[0].endAngle, -Math.PI / 2 + third, 'and ends on its boundary');
  near(seamed[1].endAngle, -Math.PI / 2 + 2 * third + Math.PI / 256, 'the middle one ends a seam late');
  near(seamed[2].endAngle, -Math.PI / 2 + 3 * third, 'the last one does not overlap');
  // ...and it is not applied at all when a gap was asked for.
  const gapped = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g', 'b'], v: [1, 1, 1] } }, shape);
  near(gapped[0].startAngle, -Math.PI / 2 + (2 / 20.5) / 2, 'no overlap when there is a gap');

  // PINNED DEFECT: the "is this the last segment" test compares an array INDEX against the count of
  // POSITIVE values. With a zero in the list the two disagree, so the overlap lands on the wrong
  // segment — here the genuinely last one gains it and overlaps the first.
  const zeroed = describeDonut({ id: 'n1', donut: { w: 4, bw: 0, c: ['r', 'g'], v: [1, 0, 3] } }, shape);
  assert.strictEqual(zeroed.length, 2, 'a zero value emits no arc and consumes no gap');
  assert.deepStrictEqual(zeroed.map(arc => arc.id), [
    `n1${ID_SUFFIX_SEPARATOR}do0`, `n1${ID_SUFFIX_SEPARATOR}do2`,
  ]);
  // Colours are indexed by the ARRAY index, so the second arc takes index 2 % 2 = 0, i.e. 'r'.
  assert.deepStrictEqual(zeroed.map(arc => arc.fill), ['r', 'r']);
  near(zeroed[0].startAngle, -Math.PI / 2 - Math.PI / 256, 'the first still starts early');
  near(zeroed[0].endAngle, -Math.PI / 2 + (2 * Math.PI) / 4, 'and ends on its boundary');
  near(zeroed[1].startAngle, zeroed[0].endAngle, 'the zero value did not advance the cursor');
  near(
    zeroed[1].endAngle,
    -Math.PI / 2 + 2 * Math.PI + Math.PI / 256,
    'the LAST segment gains the overlap and runs past the first — the defect, pinned',
  );
  assert.ok(zeroed[1].endAngle - zeroed[1].startAngle > (3 * Math.PI) / 2);

  // A zero value WITH a gap: the gap budget counts only the POSITIVE values, and the zero value
  // advances the cursor by nothing at all — not even by a gap.
  const zeroGapped = describeDonut({ id: 'n1', donut: { w: 4, bw: 2, c: ['r', 'g'], v: [1, 0, 3] } }, shape);
  assert.strictEqual(zeroGapped.length, 2);
  const gap2 = 2 / 20.5;
  const avail2 = 2 * Math.PI - 2 * gap2;
  near(zeroGapped[0].startAngle, -Math.PI / 2 + gap2 / 2, 'first segment start');
  near(zeroGapped[0].endAngle, -Math.PI / 2 + gap2 / 2 + avail2 / 4, 'a quarter of the total');
  near(zeroGapped[1].startAngle, zeroGapped[0].endAngle + gap2, 'exactly one gap, not two');
  near(zeroGapped[1].endAngle, zeroGapped[1].startAngle + (3 * avail2) / 4);
  // The gaps and the arcs together still make one turn, which is what fixes the gap count at two.
  near(
    (zeroGapped[1].endAngle + gap2 / 2) - (zeroGapped[0].startAngle - gap2 / 2),
    2 * Math.PI,
    'two gaps for two segments',
  );

  // Exactly zero angle left is NOT enough: the guard is strict. A gap width of 20*PI over a
  // reference radius of 20 gives a gap angle of exactly PI, so two segments consume the whole turn.
  assert.deepStrictEqual(
    describeDonut({ id: 'n1', donut: { w: 4, bw: 20 * Math.PI, c: ['r', 'g'], v: [1, 1] } },
      { halfWidth: 20, halfHeight: 20 }),
    [],
    'an available angle of exactly 0 emits nothing',
  );

  // The radius uses the shorter half-extent whichever way round it is given.
  assert.strictEqual(
    describeDonut({ id: 'n1', donut: { w: 4, c: ['r'], v: [5] } }, { halfWidth: 20, halfHeight: 30 })[0].r,
    20,
  );
}

console.log('core-bubble-rendering: all assertions passed');
