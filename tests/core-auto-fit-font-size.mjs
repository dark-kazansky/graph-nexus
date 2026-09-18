/**
 * Persisted suite for `src/autoFitFontSize.js` (3 importers, 288 lines).
 *
 * Finding the largest font size at which wrapped text fits a box. There is no closed form, because wrapping
 * changes the line count which changes the height — so it is a search, and the search is the module.
 *
 * Measurement is the hard part to test, and the approach here is to make it **exactly predictable** rather than
 * to mock it away. `textMeasurement.js` is used for real, with a canvas context double whose `measureText`
 * returns one unit of width per character at `REFERENCE_FONT_SIZE` (26) and a DOM probe span reporting
 * `offsetHeight` 200 at `PROBE_FONT_SIZE` (200). That gives closed forms the suite can assert against:
 *
 *     width(text, size)  = round(text.length * size / 26)
 *     height(lineCount, size) = lineCount * size * 1.08          (1 + STYLE.textPaddingFactor)
 *
 * So a height-bound fit is `height / (lineCount * 1.08)` and the suite checks the search converges on it —
 * rather than checking recorded constants that would tell a reader nothing.
 *
 * Three things drive the suite:
 *
 *  1. **The RECONSTRUCTION in the fit test.** The artifact's callback ignored its parameter and passed the whole
 *     line array to a single-string measurement, so every line reported the same meaningless width. Repaired to
 *     measure each line. Pinned by observing what `measureText` is actually called with, and by three orderings
 *     of a long line among short ones.
 *  2. **The wrap cache keys on the RATIO `maxWidth / fontSize`, not the two values.** Wrapping depends only on
 *     that ratio, so size 10 in a 100-wide box shares an entry with size 20 in a 200-wide box — asserted by
 *     object identity, which is the only way to see a cache hit.
 *  3. **Every loop must terminate.** A degenerate box, or text that cannot fit at any size, has to come back
 *     finite and fast. Four degenerate boxes are asserted, including a negative height.
 *
 * `clearTextMeasurementCaches` is called between fixtures because that cache keys on text, bold and family but
 * NOT on the context — so without it one fixture's widths would leak into the next.
 *
 * Run: node core-auto-fit-font-size.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

// --- DOM doubles, installed before the modules under test are imported ---------------------------
// `textMeasurement.probeLineHeight` lays a span out in the DOM to get a line height. Reporting 200 at
// PROBE_FONT_SIZE 200 makes the scale exactly 1, so a line's height is simply the font size.
const spanStub = { style: {}, innerText: '', offsetHeight: 200 };
globalThis.document = { createElement: () => spanStub, body: { appendChild() {}, removeChild() {} } };
globalThis.window = {};

const {
  truncateAndSplitLines, wrapLines, wrapLinesCached, findFittingFontSize, fittingFontSizeCached,
  clearFontSizeCaches,
} = await import('../src/text/autoFitFontSize.js');
const { clearTextMeasurementCaches, measureText, REFERENCE_FONT_SIZE } = await import('../src/chart/textMeasurement.js');
const { STYLE } = await import('../src/core/constants.js');

/**
 * One unit of width per character at the reference size, and the font string is HONOURED: bold counts half
 * again, and a family named `wide` counts double. `applyFont` writes `context.font` before every measurement, so
 * reading it here is what makes the bold and family arguments observable at all — with a font-blind stub they
 * are invisible and several mutants survive.
 */
const widthFactor = font => (font.includes(' bold ') ? 1.5 : 1) * (font.includes('wide') ? 2 : 1);
const makeContext = (strings) => ({
  fontString: '',
  measureText(text) {
    if (strings) strings.push(text);
    return { width: text.length * widthFactor(this.fontString) };
  },
  set font(value) { this.fontString = value; },
  get font() { return this.fontString; },
});
const context = makeContext();
/** Records every string handed to `measureText`, for the reconstruction assertions. */
const recordingContext = strings => makeContext(strings);
/** Both module caches AND the measurement cache, which is keyed without the context. */
const freshCaches = () => {
  clearTextMeasurementCaches();
  clearFontSizeCaches();
};
/** A line occupies `size * LINE_HEIGHT` vertically. */
const LINE_HEIGHT = 1 + STYLE.textPaddingFactor;
/** The width the stub reports for `text` at `size`, as the module will see it. */
const widthOf = (text, size) => Math.round((text.length * size) / REFERENCE_FONT_SIZE);
const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);

/** The unicode helpers `truncateAndSplitLines` is given, written to be astral-correct. */
const unicode = {
  unicodeAwareLength: text => [...text].length,
  unicodeAwareTruncate: (text, count) => [...text].slice(0, count).join(''),
};

// --- The measurement harness itself ---------------------------------------------------------------
{
  // Asserted first, because every later expectation is derived from it. If the harness drifts, the failures
  // below would be mysterious rather than pointing here.
  freshCaches();
  assert.strictEqual(STYLE.textPaddingFactor, 0.08, 'so a line occupies size * 1.08');
  assert.strictEqual(REFERENCE_FONT_SIZE, 26);
  assert.deepStrictEqual(measureText(context, 'abc', 26, false, 'f'), { width: 3, height: 26 },
    'one unit per character at the reference size');
  freshCaches();
  assert.deepStrictEqual(measureText(context, 'abc', 52, false, 'f'), { width: 6, height: 52 },
    'and it scales linearly with size');
  freshCaches();
  assert.strictEqual(measureText(context, 'abcdefghij', 26, false, 'f').width, 10);
}

// --- `truncateAndSplitLines` ----------------------------------------------------------------------
{
  // Empty or absent text yields `['']`, never `[]` -- an empty array would make the height test trivially pass
  // at any size, so the caller always needs a line to measure.
  const node = { type: 'node', id: 'a' };
  assert.deepStrictEqual(truncateAndSplitLines(node, '', 10, undefined, unicode), ['']);
  assert.deepStrictEqual(truncateAndSplitLines(node, undefined, 10, undefined, unicode), ['']);
  assert.deepStrictEqual(truncateAndSplitLines(node, null, 10, undefined, unicode), ['']);
}
{
  // Truncation applies only to nodes and links, only with a maximum configured, and only when exceeded.
  const long = 'abcdefghijklmno';
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 10, undefined, unicode),
    ['abcdefg...'], 'ten characters total: seven plus the ellipsis');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'link', id: 'a' }, long, 10, undefined, unicode),
    ['abcdefg...'], 'links too');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'combo', id: 'a' }, long, 10, undefined, unicode),
    [long], 'but nothing else is truncatable');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, 'hello', 10, undefined, unicode),
    ['hello'], 'and text within the limit is untouched');
  // The ellipsis costs exactly three characters of the budget.
  assert.strictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 10, undefined, unicode)[0].length, 10);
  assert.strictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 8, undefined, unicode)[0], 'abcde...');
  // The test is strictly GREATER than, so text of exactly the maximum length is left alone. A `>=` would
  // truncate text that already fits, which is the boundary this pins.
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, 'abcde', 5, undefined, unicode),
    ['abcde'], 'exactly at the limit is not over it');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 15, undefined, unicode),
    [long], 'fifteen characters, limit fifteen');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 14, undefined, unicode),
    ['abcdefghijk...'], 'one over the limit does truncate');
}
{
  // A falsy maximum disables truncation entirely -- 0 as much as undefined, since the guard is `maxLength &&`.
  const long = 'abcdefghijklmno';
  for (const maximum of [undefined, 0, null, NaN]) {
    assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, maximum, undefined, unicode),
      [long], `maxLength ${String(maximum)} does not truncate`);
  }
}
{
  // `exemptId` lets one item -- in practice the one hovered or being edited -- show its full text while every
  // other item is truncated. The match is on identity, so a non-matching id still truncates.
  const long = 'abcdefghijklmno';
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 10, 'a', unicode), [long],
    'the exempt item is spared');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, long, 10, 'b', unicode),
    ['abcdefg...'], 'a different id is not');
  // An empty exemptId must not match an empty id, which is what the `Boolean(exemptId)` guard is for.
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: '' }, long, 10, '', unicode),
    ['abcdefg...'], 'a falsy exemptId exempts nobody');
}
{
  // Length is measured with `unicodeAwareLength`, so an astral character counts once and a truncation boundary
  // never lands between surrogates.
  const bold = '\u{1D400}\u{1D401}\u{1D402}\u{1D403}\u{1D404}\u{1D405}';   // six astral characters
  assert.strictEqual(bold.length, 12, 'twelve code units...');
  assert.strictEqual([...bold].length, 6, '...but six characters');
  const result = truncateAndSplitLines({ type: 'node', id: 'a' }, bold, 5, undefined, unicode);
  assert.deepStrictEqual(result, ['\u{1D400}\u{1D401}...'], 'two characters kept, not two code units');
  assert.strictEqual([...result[0]].length, 5, 'and the astral-aware length respects the maximum');
  // The DECISION to truncate must also use the astral-aware length. Three astral characters are six code units,
  // so a limit of 3, 4 or 5 leaves them alone by character count while `String.length` would truncate all three.
  // Without these cases a `content.length` mutant survives, since the earlier fixture truncates either way.
  const three = '\u{1D400}\u{1D401}\u{1D402}';
  assert.strictEqual(three.length, 6, 'six code units');
  assert.strictEqual([...three].length, 3, 'three characters');
  for (const maximum of [3, 4, 5, 6]) {
    assert.deepStrictEqual(
      truncateAndSplitLines({ type: 'node', id: 'a' }, three, maximum, undefined, unicode), [three],
      `limit ${maximum}: three characters fit, whatever the code-unit count`,
    );
  }
  // QUIRK: a `maxLength` below the ellipsis budget makes `maxLength - ELLIPSIS_LENGTH` NEGATIVE, and the
  // truncator's `slice(0, negative)` counts back from the end -- so it drops that many characters instead of
  // keeping none. A limit of 2 therefore yields three characters of output, longer than the limit asked for.
  // Transcribed; no caller passes a maximum below 4.
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, three, 2, undefined, unicode),
    ['\u{1D400}\u{1D401}...'], 'limit 2 keeps all but the last character, then adds the ellipsis');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, three, 1, undefined, unicode),
    ['\u{1D400}...'], 'limit 1 drops two');
  assert.deepStrictEqual(truncateAndSplitLines({ type: 'node', id: 'a' }, three, 3, undefined, unicode),
    [three], 'while limit 3 does not truncate at all, so the quirk only shows below the budget');
}
{
  // Every newline convention splits, so text pasted from any platform works.
  const node = { type: 'node', id: 'a' };
  assert.deepStrictEqual(truncateAndSplitLines(node, 'a\nb\nc', undefined, undefined, unicode), ['a', 'b', 'c']);
  assert.deepStrictEqual(truncateAndSplitLines(node, 'a\r\nb', undefined, undefined, unicode), ['a', 'b'],
    'CRLF is one break, not two');
  assert.deepStrictEqual(truncateAndSplitLines(node, 'a\rb', undefined, undefined, unicode), ['a', 'b']);
  assert.deepStrictEqual(truncateAndSplitLines(node, 'a\r\nb\rc\nd', undefined, undefined, unicode),
    ['a', 'b', 'c', 'd'], 'mixed conventions in one string');
  // QUIRK: truncation runs BEFORE splitting, so a cut that lands just after a newline strands the ellipsis on a
  // line of its own. 'aaaa\nbbbb\ncccc' at maxLength 8 keeps 5 characters -- 'aaaa\n' -- then appends '...',
  // and the split then yields a second line holding nothing but the ellipsis.
  assert.deepStrictEqual(truncateAndSplitLines(node, 'aaaa\nbbbb\ncccc', 8, undefined, unicode), ['aaaa', '...'],
    'the ellipsis ends up alone on the second line');
  // Cutting mid-word keeps them together, so the stranding depends on where the newline falls.
  assert.deepStrictEqual(truncateAndSplitLines(node, 'aaaa\nbbbb\ncccc', 9, undefined, unicode), ['aaaa', 'b...'],
    'one character further and the ellipsis has company');
  // The newline itself counts toward the length budget, which is why 8 lands where it does.
  assert.strictEqual(unicode.unicodeAwareLength('aaaa\n'), 5);
}

// --- `wrapLines` ----------------------------------------------------------------------------------
{
  // Only `'normal'` wraps. The other modes clip or scroll, and in both cases the caller wants the original line
  // structure -- so the input is returned untouched, by identity.
  freshCaches();
  const lines = ['aaa bbb ccc ddd'];
  assert.deepStrictEqual(wrapLines(lines, context, 26, false, 'f', 'normal', 8), ['aaa bbb', 'ccc ddd'],
    'wrapped at the available width');
  for (const mode of ['none', 'clip', 'scroll', undefined, null, '']) {
    assert.strictEqual(wrapLines(lines, context, 26, false, 'f', mode, 8), lines,
      `mode ${String(mode)} returns the very same array`);
  }
}
{
  // Wrapping FLATTENS: each input line may become several, and the results are concatenated in order.
  freshCaches();
  const wrapped = wrapLines(['aaa bbb', 'ccc ddd'], context, 26, false, 'f', 'normal', 4);
  assert.deepStrictEqual(wrapped, ['aaa', 'bbb', 'ccc', 'ddd'], 'four lines out of two');
  freshCaches();
  assert.deepStrictEqual(wrapLines([], context, 26, false, 'f', 'normal', 8), [], 'no lines, no output');
}

// --- `wrapLinesCached`: keyed on the ratio --------------------------------------------------------
{
  // Wrapping depends only on `maxWidth / fontSize`, so one entry serves every (size, width) pair with the same
  // ratio. Object IDENTITY is the assertion, because equal contents would not prove a cache hit.
  freshCaches();
  const atTen = wrapLinesCached(['aaa bbb ccc'], context, 10, false, 'f', 'normal', 100);
  const atTwenty = wrapLinesCached(['aaa bbb ccc'], context, 20, false, 'f', 'normal', 200);
  assert.strictEqual(atTwenty, atTen, 'same ratio, same cached array');
  const atFifty = wrapLinesCached(['aaa bbb ccc'], context, 10, false, 'f', 'normal', 50);
  assert.notStrictEqual(atFifty, atTen, 'a different ratio is a different entry');
  // A ratio that actually forces a wrap, to show the sharing is not an artefact of nothing happening.
  freshCaches();
  const narrowSmall = wrapLinesCached(['aaa bbb ccc'], context, 26, false, 'f', 'normal', 4);
  const narrowLarge = wrapLinesCached(['aaa bbb ccc'], context, 52, false, 'f', 'normal', 8);
  assert.deepStrictEqual(narrowSmall, ['aaa', 'bbb', 'ccc'], 'genuinely wrapped');
  assert.strictEqual(narrowLarge, narrowSmall, 'and the doubled pair shares the entry');
}
{
  // The ratio must be `maxWidth / fontSize`, not its reciprocal. Inverting it partitions the same pairs, so the
  // sharing above cannot tell them apart -- but the `1e5` rounding can: two very LARGE ratios stay distinct
  // when rounded up, while their tiny reciprocals both round to 0 and collide. Distinct wrap situations must
  // never share an entry, so this is asserted on identity.
  freshCaches();
  const wideOne = wrapLinesCached(['aaa bbb'], context, 1, false, 'f', 'normal', 1e6);
  const wideTwo = wrapLinesCached(['aaa bbb'], context, 1, false, 'f', 'normal', 2e6);
  assert.notStrictEqual(wideTwo, wideOne, 'ratios 1e6 and 2e6 are different entries, not one collided entry');
  assert.deepStrictEqual(wideOne, wideTwo, 'even though both are too wide to wrap');
}
{
  // The key also carries the text, family, bold flag and wrap mode -- each on its own.
  freshCaches();
  const base = wrapLinesCached(['aaa bbb'], context, 10, false, 'f1', 'normal', 5);
  assert.notStrictEqual(wrapLinesCached(['aaa bbb'], context, 10, true, 'f1', 'normal', 5), base, 'bold differs');
  assert.notStrictEqual(wrapLinesCached(['aaa bbb'], context, 10, false, 'f2', 'normal', 5), base, 'family differs');
  assert.notStrictEqual(wrapLinesCached(['aaa ccc'], context, 10, false, 'f1', 'normal', 5), base, 'text differs');
  assert.notStrictEqual(wrapLinesCached(['aaa bbb'], context, 10, false, 'f1', 'none', 5), base, 'mode differs');
  // Lines are joined with a newline for the key, so a two-line input is distinguishable from one joined line.
  freshCaches();
  const twoLines = wrapLinesCached(['aaa', 'bbb'], context, 10, false, 'f', 'normal', 50);
  const oneLine = wrapLinesCached(['aaa bbb'], context, 10, false, 'f', 'normal', 50);
  assert.notStrictEqual(twoLines, oneLine);
}
{
  // A missing wrap mode keys as the literal `'initial'` via `?? 'initial'`, so `undefined` and `null` share an
  // entry -- and so does an explicit `'initial'`. Harmless, since none of the three is `'normal'` and therefore
  // none wraps, but pinned so the collision is known rather than discovered.
  freshCaches();
  const undefinedMode = wrapLinesCached(['aaa'], context, 10, false, 'f', undefined, 50);
  assert.strictEqual(wrapLinesCached(['aaa'], context, 10, false, 'f', null, 50), undefinedMode,
    'null coalesces to the same key');
  assert.strictEqual(wrapLinesCached(['aaa'], context, 10, false, 'f', 'initial', 50), undefinedMode,
    'and an explicit "initial" collides with them');
}
{
  // `clearFontSizeCaches` drops the wrap cache, so the next call recomputes rather than returning the old array.
  freshCaches();
  const before = wrapLinesCached(['aaa bbb'], context, 26, false, 'f', 'normal', 4);
  assert.strictEqual(wrapLinesCached(['aaa bbb'], context, 26, false, 'f', 'normal', 4), before, 'cached');
  clearFontSizeCaches();
  const after = wrapLinesCached(['aaa bbb'], context, 26, false, 'f', 'normal', 4);
  assert.notStrictEqual(after, before, 'a new array after clearing');
  assert.deepStrictEqual(after, before, 'with the same contents');
}

// --- The RECONSTRUCTION: each line is measured, not the array ------------------------------------
// The artifact read `Math.max(...s.map(t => wi(o, s, c, i, r || r).width))`: the callback ignores its parameter
// `t` and passes `s`, the whole line array, to a function that measures a single string. Every line therefore
// reported the same meaningless width -- the "callback naming the collection instead of the element" corruption.
// Repaired to measure each line.
//
// Also recorded there: `r || r` is a tautology whose original second operand is lost. Ported as plain `r`, which
// is identical to the artifact AND correct, because `measureText` defaults a missing family internally. So
// nothing turns on the lost operand, and there is nothing to assert about it.
{
  // What the module actually asks to be measured is the direct evidence.
  freshCaches();
  const measured = [];
  findFittingFontSize(['a', 'bbbbbbbbbb'], { width: 20, height: 1e6 }, recordingContext(measured),
    { bold: false, family: 'f' }, 10, 'none', 3);
  const distinct = [...new Set(measured)];
  assert.ok(distinct.includes('a'), 'the short line was measured on its own');
  assert.ok(distinct.includes('bbbbbbbbbb'), 'and so was the long one');
  assert.ok(!distinct.some(text => text.includes(',')), 'the array was never stringified and measured');
  assert.deepStrictEqual(distinct.sort(), ['a', 'bbbbbbbbbb'], 'exactly the two lines, nothing else');
}
{
  // The WIDEST line governs, wherever it sits. Under the defect every line reported one width, so the position
  // of the long line could not matter; here all three orderings must agree, and agree with the long line alone.
  const results = [
    ['a', 'bbbbbbbbbb'],
    ['bbbbbbbbbb', 'a'],
    ['a', 'bbbbbbbbbb', 'c'],
  ].map(lines => {
    freshCaches();
    return findFittingFontSize(lines, { width: 20, height: 1e6 }, context, { bold: false, family: 'f' }, 10, 'none');
  });
  close(results[0], results[1], 'order of the long line does not matter', 1e-9);
  close(results[0], results[2], 'nor does a third short line', 1e-9);
  // And the fitted size really is the one the long line dictates: its measured width must reach the limit.
  assert.strictEqual(widthOf('bbbbbbbbbb', results[0]), 20, 'the widest line exactly fills the box');
  assert.ok(widthOf('a', results[0]) < 20, 'while the short line is well inside it');
  // A set of only short lines fits a much larger size, so the long line was genuinely the constraint.
  freshCaches();
  const allShort = findFittingFontSize(['a', 'b', 'c'], { width: 20, height: 1e6 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.ok(allShort > results[0] * 5, 'short lines fit far larger text');
}

// --- `findFittingFontSize`: the height-bound search ----------------------------------------------
{
  // With width unconstrained the answer is `height / (lineCount * 1.08)`, approached from below to within
  // SIZE_PRECISION. Asserted against that closed form, not against a recorded number.
  for (const height of [108, 54, 216, 10.8, 1000]) {
    freshCaches();
    const size = findFittingFontSize(['abcdefghij'], { width: 1e6, height }, context,
      { bold: false, family: 'f' }, 10, 'none');
    const exact = height / LINE_HEIGHT;
    assert.ok(size <= exact + 1e-9, `height ${height}: never exceeds the exact fit`);
    assert.ok(exact - size <= 0.05, `height ${height}: within SIZE_PRECISION of it (got ${size})`);
    assert.ok(size * LINE_HEIGHT <= height + 1e-9, 'and the result genuinely fits');
  }
}
{
  // More lines divide the available height, exactly.
  for (const lineCount of [1, 2, 4, 8]) {
    freshCaches();
    const lines = Array.from({ length: lineCount }, () => 'abc');
    const size = findFittingFontSize(lines, { width: 1e6, height: 108 }, context,
      { bold: false, family: 'f' }, 10, 'none');
    const exact = 108 / (lineCount * LINE_HEIGHT);
    assert.ok(exact - size <= 0.05, `${lineCount} lines: close to ${exact} (got ${size})`);
    assert.ok(lineCount * size * LINE_HEIGHT <= 108 + 1e-9, 'and it fits');
  }
}
{
  // The initial size affects only how fast the search converges, never what it converges to -- which is the
  // reason `fittingFontSizeCached` leaves it out of the key. Both bracketing directions are covered: an initial
  // size below the answer doubles up, one above halves down.
  const sizes = [0.1, 1, 10, 100, 1000, 1e6].map(initial => {
    freshCaches();
    return findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
      { bold: false, family: 'f' }, initial, 'none');
  });
  const exact = 108 / LINE_HEIGHT;
  for (const size of sizes) {
    assert.ok(Math.abs(size - exact) <= 0.05, `every start converges to ${exact} (got ${size})`);
  }
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 0.05, 'and they agree with each other');
}
{
  // The width constraint uses the same closed form. Rounding makes it a step function, so the assertion is that
  // the fitted size exactly fills the box rather than that it equals some computed real.
  for (const width of [10, 20, 100]) {
    freshCaches();
    const size = findFittingFontSize(['abcdefghij'], { width, height: 1e6 }, context,
      { bold: false, family: 'f' }, 10, 'none');
    assert.strictEqual(widthOf('abcdefghij', size), width, `width ${width} is exactly filled`);
    assert.ok(widthOf('abcdefghij', size + 0.5) > width, 'and a larger size would overflow');
  }
}
{
  // With both dimensions binding, the smaller wins -- the fit test is a conjunction.
  freshCaches();
  const widthOnly = findFittingFontSize(['abcdefghij'], { width: 20, height: 1e6 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  freshCaches();
  const heightOnly = findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  freshCaches();
  const both = findFittingFontSize(['abcdefghij'], { width: 20, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.ok(widthOnly < heightOnly, 'precondition: width is the tighter of the two here');
  assert.ok(Math.abs(both - Math.min(widthOnly, heightOnly)) <= 0.05, 'and the combined answer is the smaller');
}

// --- `findFittingFontSize`: termination ----------------------------------------------------------
{
  // Every degenerate box must come back finite, and quickly. The halving phase has a size floor; the doubling
  // phase relies on the iteration cap and the `Number.isFinite` test.
  for (const [label, box] of [
    ['zero height', { width: 1e6, height: 0 }],
    ['zero width', { width: 0, height: 1e6 }],
    ['both zero', { width: 0, height: 0 }],
    ['negative height', { width: 1e6, height: -5 }],
    ['negative width', { width: -5, height: 1e6 }],
  ]) {
    freshCaches();
    const started = Date.now();
    const size = findFittingFontSize(['abcdefghij'], box, context, { bold: false, family: 'f' }, 10, 'none');
    assert.ok(Number.isFinite(size), `${label}: finite, not Infinity or NaN`);
    assert.ok(size >= 0, `${label}: not negative (got ${size})`);
    assert.ok(Date.now() - started < 2000, `${label}: terminated promptly`);
  }
  // Zero height cannot fit anything, so the answer is the initial `knownGood` of 0.
  freshCaches();
  assert.strictEqual(
    findFittingFontSize(['abcdefghij'], { width: 1e6, height: 0 }, context, { bold: false, family: 'f' }, 10, 'none'),
    0, 'nothing fits, so the known-good floor is returned',
  );
}
{
  // Text with no width is bounded only by height, so a huge box gives a huge but FINITE size -- the doubling
  // phase running to the cap rather than to Infinity.
  freshCaches();
  const size = findFittingFontSize([''], { width: 1e6, height: 1e6 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.ok(Number.isFinite(size), 'finite');
  assert.ok(size * LINE_HEIGHT <= 1e6 + 1e-6, 'and still fits the height');
  assert.ok(size > 1000, 'genuinely large, so the doubling phase did run');
}
{
  // `iterationCap` bounds the whole search, so a lower cap gives a rougher answer -- monotonically better as
  // the cap rises. The `do...while` bodies run once regardless, which is why even a cap of 0 makes progress.
  const byCap = [0, 1, 2, 5, 10, 50].map(cap => {
    freshCaches();
    return findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
      { bold: false, family: 'f' }, 10, 'none', cap);
  });
  const exact = 108 / LINE_HEIGHT;
  for (const size of byCap) {
    assert.ok(size <= exact + 1e-9, 'no cap ever returns an over-large size');
    assert.ok(size * LINE_HEIGHT <= 108 + 1e-9, 'every answer fits');
  }
  assert.ok(byCap[byCap.length - 1] > byCap[0], 'a higher cap converges closer');
  assert.ok(exact - byCap[byCap.length - 1] <= 0.05, 'and the default cap gets within precision');
  // The default cap is 50.
  freshCaches();
  const defaulted = findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  close(defaulted, byCap[byCap.length - 1], 'the default cap is 50', 1e-12);
}
{
  // The final `if (!fits()) size -= step` correction matters: the bisection may exit having just stepped UP into
  // a size that does not fit. Asserted as a property over many box heights -- the returned size must always fit.
  for (let height = 5; height <= 200; height += 7) {
    freshCaches();
    const size = findFittingFontSize(['abcdefg'], { width: 1e6, height }, context,
      { bold: false, family: 'f' }, 10, 'none');
    assert.ok(size * LINE_HEIGHT <= height + 1e-9,
      `height ${height}: the returned size ${size} fits, so the correction was applied`);
  }
}
{
  // The height test is `<=`, so a size that fills the box EXACTLY is accepted. Height 10.8 admits exactly 10,
  // and starting there the search must return 10 unchanged rather than backing off below it. A `<` would.
  freshCaches();
  assert.strictEqual(
    findFittingFontSize([''], { width: 0, height: 10.8 }, context, { bold: false, family: 'f' }, 10, 'none'), 10,
    'an exact fit is a fit',
  );
  close(10 * LINE_HEIGHT, 10.8, 'and it really is exact', 1e-12);
}
{
  // Four values transcribed from this port, each pinning one line of the search that no property-style assertion
  // reaches. All four use a zero-width empty line, so only the height constraint is live and the arithmetic is
  // the search's alone.
  //
  //  - `knownBad` starts at `height`, NOT Infinity. In the doubling branch it is never reassigned, so `height`
  //    survives as an upper clamp -- which makes the answer very slightly LESS precise than Infinity would.
  //    Dropping the clamp entirely has the identical effect, so both are pinned by this one value.
  //  - The clamp bounds are `max(knownGood, min(knownBad, size))`; swapping them changes the bracket.
  //  - The bisection step is halved.
  const exactly = (lines, box, initial, expected, why) => {
    freshCaches();
    assert.strictEqual(
      findFittingFontSize(lines, box, context, { bold: false, family: 'f' }, initial, 'none'), expected, why,
    );
  };
  exactly([''], { width: 0, height: 10.8 }, 1, 9.96875,
    'knownBad starts at `height` and the clamp applies: Infinity or no clamp would return exactly 10');
  exactly([''], { width: 0, height: 54 }, 1, 49.9609375, 'the same, one octave up');
  exactly(['a'], { width: 0, height: 54 }, 1, 12.96875, 'clamp bound order');
  exactly([''], { width: 0, height: 1e6 }, 1, 925925.9006690979, 'the bisection step is halved each pass');
  // And every one of those still fits, so precision is being traded, not correctness.
  for (const [lines, box, initial] of [
    [[''], { width: 0, height: 10.8 }, 1], [[''], { width: 0, height: 54 }, 1],
    [['a'], { width: 0, height: 54 }, 1], [[''], { width: 0, height: 1e6 }, 1],
  ]) {
    freshCaches();
    const size = findFittingFontSize(lines, box, context, { bold: false, family: 'f' }, initial, 'none');
    assert.ok(lines.length * size * LINE_HEIGHT <= box.height + 1e-6, 'fits');
  }
}

// --- `fittingFontSizeCached` ---------------------------------------------------------------------
{
  // Keyed on ABSOLUTE width and height, not a ratio -- unlike the wrap cache -- because the answer is an
  // absolute size: a box twice as large fits a different size, not the same one.
  freshCaches();
  const small = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  const large = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 216 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.ok(Math.abs(large - 2 * small) <= 0.1, 'double the height, double the size');
  // Two boxes with the same width/height RATIO but different absolute sizes must not share an entry -- the whole
  // reason this cache keys differently from the wrap cache. Under a ratio key the second would return the first's
  // answer, which is half the correct one.
  freshCaches();
  const halfScale = fittingFontSizeCached(['abcdefghij'], { width: 20, height: 54 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  const fullScale = fittingFontSizeCached(['abcdefghij'], { width: 40, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.ok(Math.abs(fullScale - 2 * halfScale) <= 0.1,
    `same ratio, double the box, double the size (${halfScale} -> ${fullScale})`);
  assert.notStrictEqual(fullScale, halfScale, 'so they are certainly not one shared entry');
}
{
  // `initialSize` is deliberately NOT part of the key, so two callers starting from different guesses share an
  // entry. Asserted by strict equality on the returned number: an uncached recomputation from 999 would
  // converge to a very slightly different value, as the uncached comparison below shows.
  freshCaches();
  const fromTen = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  const fromHuge = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 999, 'none');
  assert.strictEqual(fromHuge, fromTen, 'the second call was served from the cache');
  // Without the cache the two starts give slightly different answers, which is what makes the above meaningful.
  freshCaches();
  const uncachedTen = findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  freshCaches();
  const uncachedHuge = findFittingFontSize(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 999, 'none');
  assert.notStrictEqual(uncachedHuge, uncachedTen, 'they are not identical when actually recomputed');
  assert.ok(Math.abs(uncachedHuge - uncachedTen) <= 0.05, 'though both are within precision');
}
{
  // Every key component must make a distinct entry. The box is width-bound so that text length, family and bold
  // all genuinely change the answer -- with an unconstrained width they would coincide and the assertion would
  // be vacuous.
  const box = { width: 20, height: 1e6 };
  const font = { bold: false, family: 'f' };
  freshCaches();
  const base = fittingFontSizeCached(['abcdefghij'], box, context, font, 10, 'none');
  const variants = [
    ['text length', ['abcdefghi'], box, font, 'none'],
    ['width', { ...box, width: 40 }, font, 'none'],
    ['bold', ['abcdefghij'], box, { bold: true, family: 'f' }, 'none'],
    ['family', ['abcdefghij'], box, { bold: false, family: 'wide' }, 'none'],
  ];
  assert.notStrictEqual(fittingFontSizeCached(['abcdefghi'], box, context, font, 10, 'none'), base, 'text length');
  assert.notStrictEqual(fittingFontSizeCached(['abcdefghij'], { width: 40, height: 1e6 }, context, font, 10, 'none'),
    base, 'width');
  assert.notStrictEqual(
    fittingFontSizeCached(['abcdefghij'], box, context, { bold: true, family: 'f' }, 10, 'none'), base,
    'bold text is wider, so it fits a smaller size',
  );
  assert.notStrictEqual(
    fittingFontSizeCached(['abcdefghij'], box, context, { bold: false, family: 'wide' }, 10, 'none'), base,
    'and a wider family likewise',
  );
  assert.ok(variants.length === 4);
  // Height is part of the key too, shown on a height-bound box.
  freshCaches();
  const tall = fittingFontSizeCached(['abc'], { width: 1e6, height: 108 }, context, font, 10, 'none');
  const short = fittingFontSizeCached(['abc'], { width: 1e6, height: 54 }, context, font, 10, 'none');
  assert.ok(short < tall, 'height is part of the key');
  // Line structure changes the answer, since two lines halve the available height.
  freshCaches();
  const oneLine = fittingFontSizeCached(['aa bb'], { width: 1e6, height: 108 }, context, font, 10, 'none');
  const twoLines = fittingFontSizeCached(['aa', 'bb'], { width: 1e6, height: 108 }, context, font, 10, 'none');
  assert.ok(twoLines < oneLine, 'two lines fit a smaller size than one');
}
{
  // `wrapMode` is part of the key, and where the box is tall and narrow it changes the answer substantially:
  // wrapping trades width for height, so a long line fits at more than twice the size.
  freshCaches();
  const font = { bold: false, family: 'f' };
  const lines = ['aaaa bbbb cccc dddd'];
  const box = { width: 20, height: 300 };
  const unwrapped = fittingFontSizeCached(lines, box, context, font, 10, 'none');
  const wrapped = fittingFontSizeCached(lines, box, context, font, 10, 'normal');
  assert.ok(wrapped > unwrapped * 2, `wrapping fits far larger text (${unwrapped} -> ${wrapped})`);
  // And the wrapped result really does fit, on both axes.
  freshCaches();
  const parts = wrapLines(lines, context, wrapped, false, 'f', 'normal', box.width);
  assert.ok(parts.length > 1, 'it genuinely wrapped');
  assert.ok(parts.length * wrapped * LINE_HEIGHT <= box.height + 1e-6, 'within the height');
  for (const part of parts) assert.ok(widthOf(part, wrapped) <= box.width, `"${part}" within the width`);
}
{
  // Bold and family reach the measurement, and the stub's factors make the effect exact: bold is 1.5x wide and
  // the `wide` family 2x, so the fitted size is the plain answer divided by that factor. This is what makes the
  // two font arguments observable at all -- a font-blind stub cannot see them.
  const box = { width: 20, height: 1e6 };
  freshCaches();
  const plain = findFittingFontSize(['abcdefghij'], box, context, { bold: false, family: 'f' }, 10, 'none');
  freshCaches();
  const bold = findFittingFontSize(['abcdefghij'], box, context, { bold: true, family: 'f' }, 10, 'none');
  freshCaches();
  const wide = findFittingFontSize(['abcdefghij'], box, context, { bold: false, family: 'wide' }, 10, 'none');
  assert.ok(Math.abs(bold - plain / 1.5) <= 0.05, `bold fits 1.5x smaller (${plain} -> ${bold})`);
  assert.ok(Math.abs(wide - plain / 2) <= 0.05, `the wide family 2x smaller (${plain} -> ${wide})`);
}
{
  // `clearFontSizeCaches` empties BOTH caches, and the recomputed answer matches -- so the cache was holding a
  // correct value rather than papering over a difference.
  freshCaches();
  const before = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  clearFontSizeCaches();
  const after = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 108 }, context,
    { bold: false, family: 'f' }, 10, 'none');
  assert.strictEqual(after, before, 'recomputed to the same value');
  // The wrap cache is cleared too, which the identity check demonstrates.
  const wrappedBefore = wrapLinesCached(['aa bb'], context, 26, false, 'f', 'normal', 4);
  clearFontSizeCaches();
  assert.notStrictEqual(wrapLinesCached(['aa bb'], context, 26, false, 'f', 'normal', 4), wrappedBefore,
    'both caches, not just the fit cache');
}
{
  // The FIT cache is cleared as well, and identity cannot show that because the value is a number. This asserts
  // it the way the doc comment justifies the function existing: the caches key on text and font but NOT on the
  // context, so a change in measurement -- a font-face load, a device-pixel-ratio change -- alters the answer
  // without altering any key. After clearing, the new measurement must win.
  //
  // A mutant that clears only the wrap cache passes every identity check above and fails here.
  const shifting = {
    scale: 1,
    fontString: '',
    measureText(text) { return { width: text.length * this.scale }; },
    set font(value) { this.fontString = value; },
    get font() { return this.fontString; },
  };
  const box = { width: 20, height: 1e6 };
  const font = { bold: false, family: 'f' };
  freshCaches();
  const narrow = fittingFontSizeCached(['abcdefghij'], box, shifting, font, 10, 'none');
  // Now every character measures twice as wide, so half the font size fits.
  shifting.scale = 2;
  freshCaches();
  const afterChange = fittingFontSizeCached(['abcdefghij'], box, shifting, font, 10, 'none');
  assert.ok(Math.abs(afterChange - narrow / 2) <= 0.05,
    `the re-measured answer won (${narrow} -> ${afterChange}), so the fit cache was really dropped`);
  // Without clearing, the stale value would have been served -- shown by asking again with the same key.
  shifting.scale = 4;
  const stale = fittingFontSizeCached(['abcdefghij'], box, shifting, font, 10, 'none');
  assert.strictEqual(stale, afterChange, 'and with no clear it is the cached value, not the new measurement');
}
{
  // A cached zero must still be served from the cache. The lookup is `!= null`, so 0 is a hit -- a truthiness
  // test would recompute every time for a box nothing fits.
  freshCaches();
  const measured = [];
  const spy = recordingContext(measured);
  const first = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 0 }, spy,
    { bold: false, family: 'f' }, 10, 'none');
  assert.strictEqual(first, 0, 'nothing fits');
  const callsAfterFirst = measured.length;
  const second = fittingFontSizeCached(['abcdefghij'], { width: 1e6, height: 0 }, spy,
    { bold: false, family: 'f' }, 10, 'none');
  assert.strictEqual(second, 0);
  assert.strictEqual(measured.length, callsAfterFirst, 'the zero was cached, so nothing was measured again');
}

console.log('MODULE: all assertions passed');
