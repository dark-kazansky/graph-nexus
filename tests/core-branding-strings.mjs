/**
 * Persisted suite for `src/brandingStrings.js` (0 importers — reachable only through the barrel).
 *
 * Three strings the chart needs are not stored literally. Each is produced by shifting the character codes of the
 * vendor's own name by a fixed offset array, so the strings never appear in the bundle as plain text. They are passed
 * to an overlay's `remove` call while the overlays are rebuilt.
 *
 * ### Why this module gets a suite at all
 * It is licence-and-branding machinery, and it sits beside the coordinated expiry checks recorded in `GAPS.md` §1b
 * which were deliberately **not** reproduced. The port's own note leaves the decision about whether to keep this
 * behaviour to the codebase's owner. A suite is the right thing regardless of that decision, and arguably *because*
 * of it: the value of this module to the owner is that it is legible, and what a test can guarantee is that the
 * decoded strings are exactly what the comment says they are. If someone edits an offset array — or removes the
 * module — that becomes a visible, explained failure rather than a silent change to what the overlay rebuild removes.
 *
 * So the suite asserts the **plaintext**, not the mechanism. Checking that `decodeShifted` adds numbers to character
 * codes would prove nothing; checking that it yields `'rgb(204,239,252)'` proves the table is intact.
 *
 * ### What is worth pinning beyond the three strings
 *
 *  - **The result's length is the offsets array's, not the key's.** A shorter offset array yields a shorter string,
 *    and a *longer* one reads past the key and produces `NaN` character codes — which `String.fromCharCode` turns
 *    into U+0000 rather than throwing. Both are asserted, because the second is a silent failure and the module
 *    documents it as unchecked.
 *  - **The watermark has two trailing spaces.** Easy to lose to a trim, invisible in any diff, and it is part of the
 *    string the overlay is matched by — so a trimmed version would fail to remove the overlay it is meant to remove.
 *  - **The two colour offset arrays differ in exactly three positions.** They decode to `rgb(204,239,252)` and
 *    `rgb(254,253,252)`, which share nine of their sixteen characters, so a transcription slip that copied one row
 *    from the other would be nearly invisible. Asserted as the diff rather than only as the two results.
 *
 * Run: node core-branding-strings.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  OBFUSCATION_KEY, decodeShifted, evaluationOverlayIdentifiers,
  EVALUATION_WATERMARK_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_BORDER_OFFSETS,
} from '../src/core/brandingStrings.js';

/** The three plaintexts, stated here so the assertions read as claims about output rather than about tables. */
const WATERMARK = 'KeyLines Evaluation  ';
const FILL = 'rgb(204,239,252)';
const BORDER = 'rgb(254,253,252)';

// --- the key --------------------------------------------------------------------------------------
{
  // The obfuscation key is the vendor name, which also identifies the artifact: `graphvizs v7.5.0` is a
  // rename of KeyLines, by Cambridge Intelligence. So the key is itself a recovered fact and not an
  // arbitrary constant -- changing it invalidates all three offset arrays at once.
  assert.strictEqual(OBFUSCATION_KEY, 'Cambridge Intelligence');
  assert.strictEqual(OBFUSCATION_KEY.length, 22);
}

// --- the three decoded strings --------------------------------------------------------------------
{
  // THE PLAINTEXT IS THE ASSERTION. Checking the arithmetic would prove nothing about whether the tables
  // are intact; checking the output proves exactly that.
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS), WATERMARK);
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_FILL_OFFSETS), FILL);
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_BORDER_OFFSETS), BORDER);
}
{
  // THE TWO TRAILING SPACES. Easy to lose to a trim, invisible in a diff, and part of the string the
  // overlay is matched by -- so a trimmed version would fail to remove the overlay it exists to remove.
  assert.strictEqual(WATERMARK.endsWith('  '), true);
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS).length, 21);
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS).slice(-2), '  ');
  assert.notStrictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS),
    WATERMARK.trim());
  // And the visible part, separately, so a failure says which half moved.
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS).trim(),
    'KeyLines Evaluation');
}
{
  // The two colours are well-formed `rgb(...)` triples -- asserted through a parse rather than as strings,
  // so a failure reports which channel is wrong.
  for (const [name, decoded] of [['fill', FILL], ['border', BORDER]]) {
    const match = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(decoded);
    assert.ok(match, `${name} is a well-formed rgb() triple`);
    const channels = match.slice(1).map(Number);
    channels.forEach(channel => {
      assert.ok(channel >= 0 && channel <= 255, `${name} channel ${channel} is in range`);
    });
  }
  assert.deepStrictEqual(FILL.match(/\d+/g).map(Number), [204, 239, 252]);
  assert.deepStrictEqual(BORDER.match(/\d+/g).map(Number), [254, 253, 252]);
}
{
  // THE TWO COLOUR TABLES DIFFER IN EXACTLY THREE POSITIONS. The decoded strings share nine of sixteen
  // characters, so a transcription slip copying one row from the other would be nearly invisible in the
  // output. Asserted as the diff, which is where such a slip would actually show.
  assert.strictEqual(EVALUATION_FILL_OFFSETS.length, EVALUATION_BORDER_OFFSETS.length);
  const differingPositions = EVALUATION_FILL_OFFSETS
    .map((offset, at) => (offset === EVALUATION_BORDER_OFFSETS[at] ? -1 : at))
    .filter(at => at !== -1);
  assert.deepStrictEqual(differingPositions, [5, 9, 10],
    'the second and third digits of the first channel, and the first of the second');
  // Which corresponds to `204,239` versus `254,253` -- the two strings agree everywhere else.
  assert.strictEqual(FILL.slice(0, 5), BORDER.slice(0, 5), 'rgb(2');
  assert.strictEqual(FILL.slice(11), BORDER.slice(11), ',252)');
  assert.notStrictEqual(FILL, BORDER);
}
{
  // `evaluationOverlayIdentifiers` is the assembled triple, in the order the overlay rebuild passes them.
  assert.deepStrictEqual(evaluationOverlayIdentifiers(), [WATERMARK, FILL, BORDER]);
  // A fresh array each call -- so a caller mutating the result cannot corrupt the next one. There is no
  // caching here, which for three sixteen-character loops is the right trade.
  const first = evaluationOverlayIdentifiers();
  const second = evaluationOverlayIdentifiers();
  assert.notStrictEqual(first, second);
  assert.deepStrictEqual(first, second);
  first[0] = 'tampered';
  assert.strictEqual(evaluationOverlayIdentifiers()[0], WATERMARK);
}

// --- decodeShifted, as a mechanism ----------------------------------------------------------------
{
  // A zero offset is the identity, which is the simplest statement of what the shift does.
  assert.strictEqual(decodeShifted('abc', [0, 0, 0]), 'abc');
  assert.strictEqual(decodeShifted('abc', [1, 1, 1]), 'bcd');
  // NEGATIVE OFFSETS are ordinary -- all three real tables use them heavily, since the key's letters are
  // mostly above the digits and punctuation being produced.
  assert.strictEqual(decodeShifted('abc', [-1, -1, -1]), '`ab');
  const negativeCount = EVALUATION_FILL_OFFSETS.filter(offset => offset < 0).length;
  assert.ok(negativeCount > 8, 'most of the fill offsets are negative');
}
{
  // THE RESULT'S LENGTH IS THE OFFSETS ARRAY'S, NOT THE KEY'S. So a shorter offsets array yields a shorter
  // string, and the key is simply read as far as it is needed.
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, []), '');
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, [0]), 'C');
  assert.strictEqual(decodeShifted(OBFUSCATION_KEY, [0, 0, 0]), 'Cam');
  assert.strictEqual(decodeShifted('anything', [0, 0]).length, 2);
  // Every real table is no longer than the key, which is what keeps them in range.
  for (const [name, offsets] of [
    ['watermark', EVALUATION_WATERMARK_OFFSETS],
    ['fill', EVALUATION_FILL_OFFSETS],
    ['border', EVALUATION_BORDER_OFFSETS],
  ]) {
    assert.ok(offsets.length <= OBFUSCATION_KEY.length,
      `${name} (${offsets.length}) fits within the key (${OBFUSCATION_KEY.length})`);
  }
}
{
  // AN OFFSETS ARRAY LONGER THAN THE KEY reads past the end, so `charCodeAt` gives `NaN`, the addition gives
  // `NaN`, and `String.fromCharCode(NaN)` gives U+0000 rather than throwing.
  //
  // A silent failure, and the module documents the bounds as unchecked -- so it is pinned as the observed
  // behaviour rather than left to be discovered. A table extended by one would gain a null character that
  // no diff of the decoded string would show.
  const overrun = decodeShifted('ab', [0, 0, 0, 0]);
  assert.strictEqual(overrun.length, 4);
  assert.strictEqual(overrun, 'ab\u0000\u0000');
  assert.strictEqual(overrun.charCodeAt(2), 0);
  // None of the real tables overruns, which is the check that matters.
  for (const offsets of [EVALUATION_WATERMARK_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_BORDER_OFFSETS]) {
    assert.strictEqual(decodeShifted(OBFUSCATION_KEY, offsets).includes('\u0000'), false);
  }
}
{
  // The three tables are FROZEN as arrays -- or rather, they are not: they are plain exported arrays, so a
  // caller could mutate them and change what the overlay rebuild removes. Recorded as observed, since the
  // sibling data modules in this project (`cursorAssets`, `emojiRanges`) do freeze theirs and the
  // inconsistency is worth knowing.
  assert.strictEqual(Object.isFrozen(EVALUATION_WATERMARK_OFFSETS), false);
  assert.strictEqual(Object.isFrozen(EVALUATION_FILL_OFFSETS), false);
  assert.strictEqual(Object.isFrozen(EVALUATION_BORDER_OFFSETS), false);
  // Every entry is an integer, which is what makes the shift well-defined -- a fractional offset would
  // produce a truncated character code and a plausible-looking wrong letter.
  for (const offsets of [EVALUATION_WATERMARK_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_BORDER_OFFSETS]) {
    offsets.forEach((offset, at) => {
      assert.strictEqual(Number.isInteger(offset), true, `offset ${at} is an integer`);
    });
  }
}
{
  // The offsets are RECOVERABLE from the key and the plaintext, which is the strongest available check that
  // the tables are internally consistent: recomputing each from its target string reproduces it exactly.
  //
  // This is the assertion that would catch a single edited number, wherever it was.
  const offsetsFor = plaintext => Array.from(plaintext).map(
    (character, at) => character.charCodeAt(0) - OBFUSCATION_KEY.charCodeAt(at));
  assert.deepStrictEqual(offsetsFor(WATERMARK), EVALUATION_WATERMARK_OFFSETS);
  assert.deepStrictEqual(offsetsFor(FILL), EVALUATION_FILL_OFFSETS);
  assert.deepStrictEqual(offsetsFor(BORDER), EVALUATION_BORDER_OFFSETS);
}
{
  // The obfuscation actually obfuscates: none of the three plaintexts is a substring of the key, and none
  // of the offset arrays is all zeroes -- so the indirection is doing something and the strings genuinely
  // do not appear literally.
  for (const plaintext of [WATERMARK, FILL, BORDER]) {
    assert.strictEqual(OBFUSCATION_KEY.includes(plaintext), false);
  }
  for (const offsets of [EVALUATION_WATERMARK_OFFSETS, EVALUATION_FILL_OFFSETS, EVALUATION_BORDER_OFFSETS]) {
    assert.strictEqual(offsets.every(offset => offset === 0), false);
  }
}

console.log('MODULE: all assertions passed');
