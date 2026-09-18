/**
 * Persisted suite for `src/emojiRanges.js` (2 importers).
 *
 * The module exists because the 14 standard PDF fonts are single-byte encoded and cannot render emoji at
 * all, so the PDF exporter has to find them and rasterise each one inline. Two compounded corruptions sat on
 * top of the detection expression in the artifact, and **both had to be corrected for it to mean anything**:
 *
 *  1. the range bounds were decoder-table words, so the comparison was number-against-string and therefore
 *     always false — emoji detection never fired, and emoji went straight to a font that cannot encode them;
 *  2. the outer callback tested the codepoint of the *whole string's first character* instead of the
 *     character being visited, so a string would have been judged solely by its first character.
 *
 * Those two failures are the substance of this suite. Each has a case that fails under the uncorrected
 * reading and passes under the corrected one — a string whose emoji is **not** in first position is the one
 * that separates correction 2, and it is asserted directly rather than left implicit in a longer fixture.
 *
 * What else is worth pinning:
 *
 *  - **Splitting by codepoint, not by `String` index.** Every astral emoji is a surrogate pair, and each half
 *    of a pair lands in 55296–57343, which no range here covers. So a version that iterated UTF-16 units
 *    would find *no* astral emoji whatsoever while still passing every BMP case. That is the single most
 *    consequential detail in the module and the cheapest to get wrong.
 *  - **The bounds are inclusive on both sides.** Asserted by walking every range's `low`, `high`, `low - 1`
 *    and `high + 1`, rather than spot-checking, because an off-by-one at one end is invisible in any fixture
 *    that does not sit exactly on a boundary.
 *  - **The table is deliberately wider than "emoji" means** — it includes dingbats, arrows, and the
 *    copyright and registered marks. For the exporter's actual question, *would a single-byte font fail on
 *    this?*, the wide net is correct, so `©` matching is a feature and not a false positive.
 *  - **`65039` and `917536–917631` are combining characters**, not standalone emoji: the variation selector
 *    and the flag tag characters. They matter because they appear *alongside* other codepoints, and a caller
 *    that assumed one match meant one glyph would mis-count a flag.
 *
 * The table is a **snapshot** of the Unicode emoji blocks as of whenever the library was built, not a live
 * standard. Newer emoji outside these ranges are treated as ordinary text. That is a real limitation and it
 * is pinned as one below, not asserted away.
 *
 * Run: node core-emoji-ranges.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { EMOJI_CODEPOINT_RANGES, isEmojiCharacter, containsEmoji } from '../src/text/emojiRanges.js';
import { splitCodePoints, codePointOf } from '../src/text/unicode.js';

/** A codepoint as the one-or-two-unit string the split produces. */
const charOf = codePoint => String.fromCodePoint(codePoint);

// --- the table's shape ----------------------------------------------------------------------------
{
  assert.strictEqual(Object.isFrozen(EMOJI_CODEPOINT_RANGES), true);
  // 79 ranges, hoisted from three identical inline copies inside the PDF text drawer. The exact count is
  // asserted rather than a lower bound, because a dropped line during transcription of a ~90-line literal
  // is the realistic failure mode and it would otherwise show up only as one emoji block going missing.
  assert.strictEqual(EMOJI_CODEPOINT_RANGES.length, 79);
  // The boundary walk further down derives its probe codepoints FROM this table, so it cannot see a bound
  // that is simply the wrong number -- the table would be acting as its own oracle. These are the numbers
  // written down independently, straight off artifact 16472/16477/16480, so a single altered digit anywhere
  // in the literal fails here.
  assert.strictEqual(EMOJI_CODEPOINT_RANGES.reduce((sum, [low, high]) => sum + low + high, 0),
    9608557, 'the sum of all 158 bounds, as transcribed');
  // Plus the individual ranges the rest of this file leans on by name, spelled out as pairs rather than
  // probed through the lookup.
  const rangeStartingAt = low => EMOJI_CODEPOINT_RANGES.find(([rangeLow]) => rangeLow === low);
  assert.deepStrictEqual(rangeStartingAt(169), [169, 169], 'copyright sign');
  assert.deepStrictEqual(rangeStartingAt(174), [174, 174], 'registered sign');
  assert.deepStrictEqual(rangeStartingAt(9748), [9748, 9861], 'the umbrella-to-die block');
  assert.deepStrictEqual(rangeStartingAt(9872), [9872, 9989]);
  assert.deepStrictEqual(rangeStartingAt(65039), [65039, 65039], 'variation selector 16');
  assert.deepStrictEqual(rangeStartingAt(126976), [126976, 127231], 'mahjong through playing cards');
  assert.deepStrictEqual(rangeStartingAt(127561), [127561, 128317]);
  assert.deepStrictEqual(rangeStartingAt(129351), [129351, 131069], 'the top of the non-tag table');
  assert.deepStrictEqual(rangeStartingAt(917536), [917536, 917631], 'the flag tag block');
  // Every entry is a well-formed inclusive pair of integers, low first. A reversed pair would match
  // nothing and would be invisible in any test that did not probe that specific range.
  EMOJI_CODEPOINT_RANGES.forEach(([low, high], index) => {
    assert.strictEqual(typeof low, 'number', `range ${index} low`);
    assert.strictEqual(typeof high, 'number', `range ${index} high`);
    assert.ok(Number.isInteger(low) && Number.isInteger(high), `range ${index} is integral`);
    assert.ok(low <= high, `range ${index} is not reversed: [${low}, ${high}]`);
    assert.ok(low >= 0, `range ${index} is a valid codepoint`);
    assert.ok(high <= 0x10ffff, `range ${index} is within Unicode`);
  });
}
{
  // Sorted by `low`, and non-overlapping. Neither is required for correctness -- the lookup is a linear
  // `some` -- but both being true means the table can be read as a list of blocks, and a duplicate or a
  // swallowed range would show up here rather than as a mysteriously matching codepoint.
  for (let index = 1; index < EMOJI_CODEPOINT_RANGES.length; index++) {
    const [previousLow, previousHigh] = EMOJI_CODEPOINT_RANGES[index - 1];
    const [low] = EMOJI_CODEPOINT_RANGES[index];
    assert.ok(low > previousLow, `range ${index} starts after range ${index - 1}`);
    assert.ok(low > previousHigh,
      `range ${index} does not overlap [${previousLow}, ${previousHigh}]`);
  }
  // And no two ranges are adjacent-but-separate, which would mean the table could have been shorter and
  // usually means a transcription split one block in two.
  for (let index = 1; index < EMOJI_CODEPOINT_RANGES.length; index++) {
    const [, previousHigh] = EMOJI_CODEPOINT_RANGES[index - 1];
    const [low] = EMOJI_CODEPOINT_RANGES[index];
    assert.ok(low > previousHigh + 1,
      `ranges ${index - 1} and ${index} are separated by at least one non-emoji codepoint`);
  }
}

// --- inclusive on both ends -----------------------------------------------------------------------
{
  // EVERY range's four boundary codepoints are checked: `low` and `high` must match, `low - 1` and
  // `high + 1` must not -- except where a neighbouring range legitimately covers them, which the
  // adjacency assertion above has already ruled out.
  //
  // Walking the whole table rather than spot-checking is the point. An off-by-one at one end is
  // invisible in any fixture that does not sit exactly on a boundary, and with 79 ranges the odds of
  // a hand-chosen fixture landing on the broken one are poor.
  const covered = codePoint => EMOJI_CODEPOINT_RANGES.some(([low, high]) =>
    codePoint >= low && codePoint <= high);

  EMOJI_CODEPOINT_RANGES.forEach(([low, high], index) => {
    assert.strictEqual(isEmojiCharacter(charOf(low)), true,
      `range ${index}: the low bound ${low} is inside`);
    assert.strictEqual(isEmojiCharacter(charOf(high)), true,
      `range ${index}: the high bound ${high} is inside`);
    if (low > 0 && !covered(low - 1)) {
      assert.strictEqual(isEmojiCharacter(charOf(low - 1)), false,
        `range ${index}: ${low - 1} is outside`);
    }
    if (!covered(high + 1)) {
      assert.strictEqual(isEmojiCharacter(charOf(high + 1)), false,
        `range ${index}: ${high + 1} is outside`);
    }
  });
}

// --- CORRECTION 1: the bounds are numbers, so the comparison actually happens ----------------------
{
  // As transcribed, both bounds were decoder-table strings and every comparison was number-against-
  // string -- which in JS is not a type error, it is `false`. So detection silently never fired. These
  // are the assertions that would fail under that reading: they are simply *any* true result at all.
  assert.strictEqual(isEmojiCharacter('\u{1F600}'), true, 'grinning face');
  assert.strictEqual(isEmojiCharacter('\u{1F680}'), true, 'rocket');
  assert.strictEqual(isEmojiCharacter('\u2764'), true, 'heavy black heart');
  assert.strictEqual(containsEmoji('hello \u{1F600}'), true);
  // And the corresponding negatives, so "always true" is not passing either -- the uncorrected version
  // failed in one direction only, and a fix that over-corrected would fail in the other.
  assert.strictEqual(isEmojiCharacter('a'), false);
  assert.strictEqual(isEmojiCharacter('Z'), false);
  assert.strictEqual(isEmojiCharacter('0'), false);
  assert.strictEqual(isEmojiCharacter(' '), false);
  assert.strictEqual(containsEmoji('plain ascii text'), false);
}

// --- CORRECTION 2: the callback tests the character it was given -----------------------------------
{
  // THE SEPARATING CASE. Uncorrected, the outer callback read the codepoint of the whole string's first
  // character on every iteration, so a string was judged solely by its first character. Every fixture
  // whose emoji happens to be leading passes under both readings; only a string with a NON-LEADING emoji
  // tells them apart.
  assert.strictEqual(containsEmoji('a\u{1F600}'), true,
    'an emoji after an ASCII character is still found');
  assert.strictEqual(containsEmoji('hello world \u{1F600}'), true, 'and at the very end');
  assert.strictEqual(containsEmoji('abc\u{1F600}def'), true, 'and in the middle');
  // The mirror image: a leading emoji must not make the rest of an ASCII string match, which is the
  // other half of the same bug and would show up as everything matching.
  assert.strictEqual(containsEmoji('\u{1F600}abc'), true, 'leading is found too, of course');
  assert.strictEqual(containsEmoji('abc'), false, 'but a plain string is not');
  // Position-independence stated as a property rather than a set of examples: the same emoji inserted at
  // every index of an ASCII carrier is found every time.
  const carrier = 'abcdefgh';
  for (let at = 0; at <= carrier.length; at++) {
    const text = carrier.slice(0, at) + '\u{1F680}' + carrier.slice(at);
    assert.strictEqual(containsEmoji(text), true, `emoji at index ${at}`);
  }
}

// --- splitting by codepoint, not by UTF-16 unit ----------------------------------------------------
{
  // THE SURROGATE TRAP, and the most consequential detail in the module.
  //
  // Every astral emoji is a surrogate pair. Each half of a pair is in 55296-57343, and NO range in this
  // table covers that -- asserted directly below, because it is the fact that makes the trap a silent
  // total failure rather than a partial one. A version that iterated UTF-16 units would find no astral
  // emoji at all, while still passing every BMP case in this file.
  for (const half of [0xd800, 0xd83d, 0xdbff, 0xdc00, 0xde00, 0xdfff]) {
    const inRange = EMOJI_CODEPOINT_RANGES.some(([low, high]) => half >= low && half <= high);
    assert.strictEqual(inRange, false, `surrogate unit ${half} is in no emoji range`);
  }
  // So the pair has to be tested as the one character it represents.
  const rocket = '\u{1F680}';
  assert.strictEqual(rocket.length, 2, 'two UTF-16 units');
  assert.deepStrictEqual(splitCodePoints(rocket), [rocket], 'but one codepoint');
  assert.strictEqual(codePointOf(rocket), 0x1f680);
  assert.strictEqual(isEmojiCharacter(rocket), true);
  assert.strictEqual(containsEmoji(rocket), true);
  // Neither half is an emoji on its own, which is what the unit-wise version would have been testing.
  assert.strictEqual(isEmojiCharacter(rocket[0]), false);
  assert.strictEqual(isEmojiCharacter(rocket[1]), false);
}
{
  // A run of several astral emoji, and astral emoji mixed with BMP text, both split correctly -- the
  // index advance after a pair has to be exactly one extra unit, and an off-by-one there would desync
  // the whole rest of the string.
  const text = 'a\u{1F600}b\u{1F680}c';
  assert.deepStrictEqual(splitCodePoints(text), ['a', '\u{1F600}', 'b', '\u{1F680}', 'c']);
  assert.strictEqual(containsEmoji(text), true);
  // A string of nothing but pairs, so every iteration takes the pair branch.
  assert.strictEqual(containsEmoji('\u{1F600}\u{1F601}\u{1F602}'), true);
  // And a long ASCII string with no emoji stays false however long -- the `some` short-circuits on a
  // match, so the false case is the one that walks the whole string.
  assert.strictEqual(containsEmoji('x'.repeat(5000)), false);
}

// --- the table is deliberately wide ---------------------------------------------------------------
{
  // NOT FALSE POSITIVES. The table covers dingbats, arrows and the legal marks because they all have
  // emoji presentation forms, and the exporter's real question is "would a single-byte font fail on
  // this?" -- for which the wide net is the right answer. Asserted explicitly so that a future tightening
  // toward a stricter definition of "emoji" has to argue with a test rather than look like a cleanup.
  assert.strictEqual(isEmojiCharacter('\u00a9'), true, 'copyright sign, codepoint 169');
  assert.strictEqual(isEmojiCharacter('\u00ae'), true, 'registered sign, 174');
  assert.strictEqual(isEmojiCharacter('\u203c'), true, 'double exclamation, 8252');
  assert.strictEqual(isEmojiCharacter('\u2194'), true, 'left-right arrow, 8596');
  assert.strictEqual(isEmojiCharacter('\u2122'), true, 'trade mark sign, 8482');
  assert.strictEqual(isEmojiCharacter('\u2b50'), true, 'white medium star, 11088');
  // The consequence is worth stating: an ordinary product name containing a legal mark takes the
  // rasterising path in the PDF exporter.
  assert.strictEqual(containsEmoji('Acme\u00ae Widgets'), true);
}
{
  // The neighbours of those single-codepoint ranges are NOT covered, so the wide net is still a net and
  // not a blanket. 168 and 170 sit either side of the copyright sign.
  assert.strictEqual(isEmojiCharacter('\u00a8'), false, '168, just below copyright');
  assert.strictEqual(isEmojiCharacter('\u00aa'), false, '170, just above');
  assert.strictEqual(isEmojiCharacter('\u00ad'), false, '173, just below registered');
  assert.strictEqual(isEmojiCharacter('\u00af'), false, '175, just above');
  // Latin, digits, common punctuation and CJK are all outside -- the last of those matters because CJK
  // is astral-adjacent and high-numbered, so a range with a runaway upper bound would swallow it.
  for (const character of ['A', 'z', '5', '.', ',', '-', '\u00e9', '\u4e2d', '\u6587', '\uff21']) {
    assert.strictEqual(isEmojiCharacter(character), false, `${character} is ordinary text`);
  }
}

// --- combining characters: a match is not a glyph --------------------------------------------------
{
  // `65039` is the VARIATION SELECTOR that requests emoji presentation, and `917536-917631` are the tag
  // characters flag sequences are built from. Both are in the table because they appear ALONGSIDE other
  // codepoints rather than standing alone -- so one match does not mean one glyph, and a caller that
  // counted matches would mis-count a flag.
  assert.strictEqual(isEmojiCharacter('\ufe0f'), true, 'variation selector 16');
  assert.strictEqual(isEmojiCharacter(charOf(917536)), true, 'a tag character');
  assert.strictEqual(isEmojiCharacter(charOf(917631)), true, 'the last tag character');
  // A text-presentation base plus the selector is two matches for what renders as one emoji.
  const withSelector = '\u2764\ufe0f';
  assert.strictEqual(splitCodePoints(withSelector).length, 2);
  assert.strictEqual(splitCodePoints(withSelector).every(isEmojiCharacter), true,
    'both halves match independently');
  assert.strictEqual(containsEmoji(withSelector), true);
  // A regional-indicator flag is likewise two codepoints, both matching.
  const flag = '\u{1F1EC}\u{1F1E7}';
  assert.strictEqual(splitCodePoints(flag).length, 2);
  assert.strictEqual(splitCodePoints(flag).every(isEmojiCharacter), true);
  // And a ZWJ sequence -- family, profession -- is several codepoints of which the JOINER ITSELF IS NOT
  // one of them. So `containsEmoji` is still true via the other parts, but the sequence is not uniformly
  // matched, which is the detail that makes "split into emoji and non-emoji runs" harder than it looks.
  assert.strictEqual(isEmojiCharacter('\u200d'), false, 'the zero-width joiner is NOT in the table');
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  assert.strictEqual(containsEmoji(family), true);
  assert.strictEqual(splitCodePoints(family).every(isEmojiCharacter), false,
    'but not every codepoint of it matches');
}

// --- the snapshot limitation, pinned as a limitation ------------------------------------------------
{
  // The table stops at 131069 apart from the tag block, so emoji added to Unicode after the library was
  // built fall outside it and are handed to a font that cannot encode them. Pinned with a codepoint
  // beyond the table's reach: this is a real gap, not a passing test dressed up as one, and if the table
  // is ever refreshed this assertion is where that shows.
  const highest = Math.max(...EMOJI_CODEPOINT_RANGES.map(([, high]) => high));
  assert.strictEqual(highest, 917631, 'the tag block is the top of the table');
  const bmpTop = Math.max(...EMOJI_CODEPOINT_RANGES
    .filter(([low]) => low < 917536)
    .map(([, high]) => high));
  assert.strictEqual(bmpTop, 131069, 'and below the tags it stops at 131069');
  // 131070 and 131071 are inside the same Unicode plane and are NOT covered -- the range stops one short
  // of the plane boundary, which is transcribed as found rather than rounded up.
  assert.strictEqual(isEmojiCharacter(charOf(131070)), false);
  assert.strictEqual(isEmojiCharacter(charOf(131071)), false);
}

// --- edges of the string interface ----------------------------------------------------------------
{
  // The empty string contains no emoji, and `some` over an empty split is false rather than a throw.
  assert.strictEqual(containsEmoji(''), false);
  assert.deepStrictEqual(splitCodePoints(''), []);
  // Whitespace, newlines and control characters are all ordinary.
  assert.strictEqual(containsEmoji('\n\t\r '), false);
  assert.strictEqual(containsEmoji('\u0000\u001f'), false);
  // A LONE SURROGATE -- malformed UTF-16, which arrives from truncated user data -- is handled rather
  // than crashing, and is not an emoji. `splitCodePoints` yields it as a single unit because there is no
  // low surrogate to pair with.
  assert.strictEqual(containsEmoji('\ud83d'), false, 'an unpaired high surrogate');
  assert.strictEqual(containsEmoji('\ude00'), false, 'an unpaired low surrogate');
  assert.strictEqual(containsEmoji('a\ud83d'), false);
  // A high surrogate followed by an ordinary character is not mistaken for a pair.
  assert.strictEqual(containsEmoji('\ud83da'), false);
  // And a real pair still works when it follows a lone surrogate, so one malformed unit does not desync
  // the rest of the walk.
  assert.strictEqual(containsEmoji('\ud83d\u{1F600}'), true);
}
{
  // `isEmojiCharacter` reads only the FIRST codepoint of what it is given, since it is documented as
  // taking one character. Handing it a longer string is therefore a caller error that fails quietly --
  // pinned so the contract is explicit rather than assumed.
  assert.strictEqual(isEmojiCharacter('\u{1F600}abc'), true, 'the leading emoji is what is read');
  assert.strictEqual(isEmojiCharacter('abc\u{1F600}'), false,
    'and a trailing one is invisible to it -- use containsEmoji for strings');
  // Which is exactly the difference between the two exports, and the reason both exist.
  assert.notStrictEqual(isEmojiCharacter('abc\u{1F600}'), containsEmoji('abc\u{1F600}'));
}

console.log('MODULE: all assertions passed');
