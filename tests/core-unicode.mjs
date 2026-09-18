/**
 * Persisted suite for `src/unicode.js` (7 importers).
 *
 * Grapheme segmentation: the thing that decides whether truncating a label to ten "characters" cuts a
 * flag in half, strips the skin tone off an emoji, or leaves a combining accent dangling on its own. Every
 * defect here is visual and none of them throws.
 *
 * The joining rules are what the suite is mostly about, because each one has a *conditional* that a
 * simpler implementation would omit and that no ordinary string would notice:
 *
 *  - **a regional indicator joins only another regional indicator, and only a lone one** — so a third
 *    flag letter starts a new cluster instead of making a three-letter flag;
 *  - **a ZWJ joins only when emoji sit on BOTH sides** — so a ZWJ between two letters does not weld them;
 *  - **combining marks, variation selectors, skin tones and tag characters attach unconditionally**, which
 *    is what keeps a modifier with the thing it modifies.
 *
 * Fixtures are written with explicit code points rather than pasted emoji, so what is being tested is
 * readable and cannot be mangled by an editor.
 *
 * Run: node core-unicode.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  containsArabic, codePointOf, splitCodePoints, joinGraphemes, createGraphemeCache,
} from '../src/text/unicode.js';

const cp = (...points) => String.fromCodePoint(...points);
const ZWJ = cp(0x200d);
const VARIATION_SELECTOR_16 = cp(0xfe0f);
const SKIN_TONE_LIGHT = cp(0x1f3fb);
const REGIONAL_G = cp(0x1f1ec);
const REGIONAL_B = cp(0x1f1e7);
const REGIONAL_F = cp(0x1f1eb);
const REGIONAL_R = cp(0x1f1f7);
const COMBINING_ACUTE = cp(0x0301);
const WOMAN = cp(0x1f469);
const LAPTOP = cp(0x1f4bb);
const TAG_LATIN_E = cp(0xe0065);

const graphemesOf = text => joinGraphemes(splitCodePoints(text));

// --- containsArabic -------------------------------------------------------------------------------
{
  // Used to decide whether to enable shaping, so a false negative silently renders Arabic unshaped.
  assert.strictEqual(containsArabic('hello'), false);
  assert.strictEqual(containsArabic(''), false);
  assert.strictEqual(containsArabic(cp(0x0645)), true, 'Arabic block');
  assert.strictEqual(containsArabic(cp(0x0750)), true, 'Arabic Supplement');
  assert.strictEqual(containsArabic(cp(0x08a0)), true, 'Arabic Extended-A');
  assert.strictEqual(containsArabic(cp(0xfb50)), true, 'Presentation Forms-A');
  assert.strictEqual(containsArabic(cp(0xfe70)), true, 'Presentation Forms-B');
  // ANY character, not just the first -- a mixed string is still Arabic for shaping purposes.
  assert.strictEqual(containsArabic(`hello ${cp(0x0645)} world`), true);
  assert.strictEqual(containsArabic(`hello${cp(0x0645)}`), true, 'even at the very end');
  // The range boundaries, on both sides of each block, since an off-by-one here is invisible.
  assert.strictEqual(containsArabic(cp(0x05ff)), false, 'just below Arabic');
  assert.strictEqual(containsArabic(cp(0x0600)), true, 'the first Arabic code point');
  assert.strictEqual(containsArabic(cp(0x06ff)), true, 'the last');
  assert.strictEqual(containsArabic(cp(0x0700)), false, 'just above');
  assert.strictEqual(containsArabic(cp(0xfeff)), true, 'the last Presentation Form-B');
  assert.strictEqual(containsArabic(cp(0xff00)), false);
  // Hebrew is not Arabic, which is the neighbour most likely to be swept in by a loose range.
  assert.strictEqual(containsArabic(cp(0x05d0)), false);
}

// --- codePointOf ----------------------------------------------------------------------------------
{
  assert.strictEqual(codePointOf('a'), 0x61);
  assert.strictEqual(codePointOf('abc'), 0x61, 'the FIRST character only');
  // A surrogate pair is decoded, which is the whole reason this exists rather than `charCodeAt(0)`.
  assert.strictEqual(codePointOf(WOMAN), 0x1f469);
  assert.strictEqual(codePointOf(cp(0x10000)), 0x10000, 'the first astral code point');
  assert.strictEqual(codePointOf(cp(0x10ffff)), 0x10ffff, 'and the last');
  // A LONE high surrogate has no following unit, so the arithmetic runs on NaN. Transcribed: the guard is
  // on the high surrogate, not on the pair being complete.
  assert.ok(Number.isNaN(codePointOf('\ud83d')), 'a lone high surrogate gives NaN');
  // A lone LOW surrogate is not treated as a pair start, so it comes back as itself.
  assert.strictEqual(codePointOf('\ude00'), 0xde00);
  // It agrees with the platform for everything well-formed.
  for (const text of ['a', 'Z', WOMAN, LAPTOP, cp(0x0645), REGIONAL_G]) {
    assert.strictEqual(codePointOf(text), text.codePointAt(0), `agrees for ${text.codePointAt(0)}`);
  }
}

// --- splitCodePoints ------------------------------------------------------------------------------
{
  assert.deepStrictEqual(splitCodePoints('abc'), ['a', 'b', 'c']);
  assert.deepStrictEqual(splitCodePoints(''), []);
  // Surrogate pairs stay TOGETHER, which is the one thing a naive character loop gets wrong.
  assert.deepStrictEqual(splitCodePoints(WOMAN), [WOMAN]);
  assert.strictEqual(WOMAN.length, 2, 'confirming it really is two UTF-16 units');
  assert.deepStrictEqual(splitCodePoints(`a${WOMAN}b`), ['a', WOMAN, 'b']);
  assert.deepStrictEqual(splitCodePoints(`${WOMAN}${LAPTOP}`), [WOMAN, LAPTOP],
    'two adjacent pairs are not merged');
}
{
  // A malformed pair is not merged: a high surrogate followed by an ordinary character stays separate,
  // and so does a lone low surrogate. Both halves of the pair test are load-bearing.
  assert.deepStrictEqual(splitCodePoints('\ud83da'), ['\ud83d', 'a'], 'high surrogate, then a letter');
  assert.deepStrictEqual(splitCodePoints('a\ude00'), ['a', '\ude00'], 'a lone low surrogate');
  assert.deepStrictEqual(splitCodePoints('\ud83d'), ['\ud83d'],
    'a high surrogate at the very end has no next unit to pair with');
  // Note: the explicit end-of-string guard on that lookahead is defensive -- `charCodeAt` past the end
  // already returns NaN, and NaN fails every comparison. Recorded as an equivalent mutant.
  // It agrees with the platform's own iterator for well-formed input.
  for (const text of ['abc', `a${WOMAN}b`, `${REGIONAL_G}${REGIONAL_B}`, `x${COMBINING_ACUTE}`]) {
    assert.deepStrictEqual(splitCodePoints(text), [...text], 'agrees with the string iterator');
  }
}

// --- joinGraphemes: combining marks and modifiers --------------------------------------------------
{
  // A COMBINING MARK attaches to what precedes it, so `e` + acute is one grapheme and truncation cannot
  // leave the accent behind.
  assert.deepStrictEqual(graphemesOf(`e${COMBINING_ACUTE}`), [`e${COMBINING_ACUTE}`]);
  assert.strictEqual(graphemesOf(`e${COMBINING_ACUTE}`).length, 1);
  // Several marks all attach to the same base.
  const doubled = `e${COMBINING_ACUTE}${cp(0x0308)}`;
  assert.deepStrictEqual(graphemesOf(doubled), [doubled]);
  // The second combining range, for symbols, behaves the same way.
  assert.deepStrictEqual(graphemesOf(`x${cp(0x20d0)}`), [`x${cp(0x20d0)}`]);
  // A mark with NOTHING before it stands alone rather than being dropped -- the empty-cluster branch.
  assert.deepStrictEqual(graphemesOf(COMBINING_ACUTE), [COMBINING_ACUTE]);
}
{
  // A VARIATION SELECTOR attaches, which is what keeps the emoji presentation of a symbol together.
  const heart = `${cp(0x2764)}${VARIATION_SELECTOR_16}`;
  assert.deepStrictEqual(graphemesOf(heart), [heart]);
  assert.deepStrictEqual(graphemesOf(`${cp(0x2764)}${cp(0xfe0e)}`), [`${cp(0x2764)}${cp(0xfe0e)}`],
    'the text-presentation selector too');
}
{
  // A SKIN TONE MODIFIER attaches, so truncation cannot strip someone's skin tone and leave the emoji.
  const wave = `${cp(0x1f44b)}${SKIN_TONE_LIGHT}`;
  assert.deepStrictEqual(graphemesOf(wave), [wave]);
  assert.strictEqual(graphemesOf(wave).length, 1);
  // Every tone in the range, and the code points either side of it.
  for (let tone = 0x1f3fb; tone <= 0x1f3ff; tone++) {
    assert.strictEqual(graphemesOf(`${cp(0x1f44b)}${cp(tone)}`).length, 1, `tone ${tone.toString(16)}`);
  }
  assert.strictEqual(graphemesOf(`${cp(0x1f44b)}${cp(0x1f3fa)}`).length, 2, 'just below the range');
  assert.strictEqual(graphemesOf(`${cp(0x1f44b)}${cp(0x1f400)}`).length, 2, 'just above');
}
{
  // A TAG CHARACTER attaches -- these are the subdivision flag sequences.
  assert.deepStrictEqual(graphemesOf(`${cp(0x1f3f4)}${TAG_LATIN_E}`),
    [`${cp(0x1f3f4)}${TAG_LATIN_E}`]);
  assert.strictEqual(graphemesOf(`${cp(0x1f3f4)}${cp(0xe0020)}`).length, 1, 'the first tag');
  assert.strictEqual(graphemesOf(`${cp(0x1f3f4)}${cp(0xe007f)}`).length, 1, 'and the last');
}

// --- joinGraphemes: regional indicators, the two-at-a-time rule -----------------------------------
{
  // Two regional indicators make ONE flag.
  assert.deepStrictEqual(graphemesOf(`${REGIONAL_G}${REGIONAL_B}`), [`${REGIONAL_G}${REGIONAL_B}`]);
  assert.strictEqual(graphemesOf(`${REGIONAL_G}${REGIONAL_B}`).length, 1);
}
{
  // A THIRD indicator starts a new cluster rather than extending the flag. That is the
  // `length === 2` condition, and it is the rule a simpler implementation would omit -- producing one
  // three-letter "flag" that renders as nothing.
  const three = graphemesOf(`${REGIONAL_G}${REGIONAL_B}${REGIONAL_F}`);
  assert.strictEqual(three.length, 2, 'a flag and a leftover letter');
  assert.deepStrictEqual(three, [`${REGIONAL_G}${REGIONAL_B}`, REGIONAL_F]);
  // Four make two flags, which is the case that actually occurs in text.
  const four = graphemesOf(`${REGIONAL_G}${REGIONAL_B}${REGIONAL_F}${REGIONAL_R}`);
  assert.deepStrictEqual(four, [`${REGIONAL_G}${REGIONAL_B}`, `${REGIONAL_F}${REGIONAL_R}`]);
  // The RANGE BOUNDARIES: A is the first indicator and Z the last, so a flag made of those two exercises
  // both ends at once. A range shifted by one would break exactly this case and no other.
  const regionalA = cp(0x1f1e6);
  const regionalZ = cp(0x1f1ff);
  assert.deepStrictEqual(graphemesOf(`${regionalA}${regionalZ}`), [`${regionalA}${regionalZ}`],
    'AZ is one flag');
  assert.strictEqual(graphemesOf(`${cp(0x1f1e5)}${regionalA}`).length, 2,
    'and the code point just below the range is not an indicator');
  assert.strictEqual(graphemesOf(`${regionalZ}${cp(0x1f200)}`).length, 2, 'nor the one just above');
}
{
  // A regional indicator only joins ANOTHER REGIONAL INDICATOR -- not a letter, and not an emoji.
  assert.deepStrictEqual(graphemesOf(`a${REGIONAL_G}`), ['a', REGIONAL_G]);
  assert.deepStrictEqual(graphemesOf(`${WOMAN}${REGIONAL_G}`), [WOMAN, REGIONAL_G],
    'an emoji before it is not a flag half');
  // And the preceding cluster must be a LONE indicator: one that has already grown cannot take another.
  const afterAccent = graphemesOf(`e${COMBINING_ACUTE}${REGIONAL_G}`);
  assert.strictEqual(afterAccent.length, 2);
}

// --- joinGraphemes: the ZWJ rule, emoji on both sides ---------------------------------------------
{
  // A ZWJ between two emoji welds all three into one grapheme, and consumes the following emoji in the
  // same step.
  const family = `${WOMAN}${ZWJ}${LAPTOP}`;
  assert.deepStrictEqual(graphemesOf(family), [family]);
  assert.strictEqual(graphemesOf(family).length, 1);
  // A longer chain: each ZWJ pulls in the next emoji.
  const chain = `${WOMAN}${ZWJ}${LAPTOP}${ZWJ}${cp(0x1f680)}`;
  assert.deepStrictEqual(graphemesOf(chain), [chain]);
}
{
  // BOTH SIDES must be emoji. A ZWJ between two letters does not weld them -- it becomes its own
  // grapheme, which is the transcribed consequence of the rule.
  const letters = graphemesOf(`a${ZWJ}b`);
  assert.deepStrictEqual(letters, ['a', ZWJ, 'b'], 'no welding, and the ZWJ stands alone');
  // Emoji on the left only.
  assert.deepStrictEqual(graphemesOf(`${WOMAN}${ZWJ}a`), [WOMAN, ZWJ, 'a']);
  // Emoji on the right only.
  assert.deepStrictEqual(graphemesOf(`a${ZWJ}${WOMAN}`), ['a', ZWJ, WOMAN]);
  // A TRAILING ZWJ has nothing after it, so the `index < length - 1` guard is what stops it reading past
  // the end -- and it ends up as its own grapheme.
  assert.deepStrictEqual(graphemesOf(`${WOMAN}${ZWJ}`), [WOMAN, ZWJ]);
}
{
  // The emoji test is against the CLUSTER's first code point, so a ZWJ after a modified emoji still
  // joins: the skin tone attached first, and the cluster still starts with the emoji.
  const modified = `${cp(0x1f44b)}${SKIN_TONE_LIGHT}${ZWJ}${LAPTOP}`;
  assert.strictEqual(graphemesOf(modified).length, 1);
  assert.deepStrictEqual(graphemesOf(modified), [modified]);
}
{
  // Mixed content splits where it should and nowhere else -- the integration case.
  const text = `Hi ${WOMAN}${ZWJ}${LAPTOP} ${REGIONAL_G}${REGIONAL_B}!`;
  const graphemes = graphemesOf(text);
  assert.deepStrictEqual(graphemes, [
    'H', 'i', ' ', `${WOMAN}${ZWJ}${LAPTOP}`, ' ', `${REGIONAL_G}${REGIONAL_B}`, '!',
  ]);
  assert.strictEqual(graphemes.join(''), text, 'and nothing was lost or duplicated');
}
{
  // Everything is preserved for arbitrary input: joining the graphemes reproduces the string exactly.
  for (const text of [
    '', 'plain', `${WOMAN}`, `${WOMAN}${ZWJ}${LAPTOP}`, `${REGIONAL_G}${REGIONAL_B}${REGIONAL_F}`,
    `e${COMBINING_ACUTE}x`, `${cp(0x1f44b)}${SKIN_TONE_LIGHT}`, `a${ZWJ}b`, `${WOMAN}${ZWJ}`,
    `${cp(0x0645)}${cp(0x0646)}`, '\ud83d', 'a\ude00',
  ]) {
    assert.strictEqual(graphemesOf(text).join(''), text, `round-trips: ${JSON.stringify(text)}`);
  }
}

// --- the cache ------------------------------------------------------------------------------------
{
  const cache = createGraphemeCache();
  const first = cache.unicodeAwareCharacters('abc');
  const second = cache.unicodeAwareCharacters('abc');
  assert.deepStrictEqual(first, ['a', 'b', 'c']);
  // MEMOIZED: the same array object comes back, which is what makes it worth having in a per-frame path.
  assert.strictEqual(first, second, 'the very same array, not an equal one');
  assert.notStrictEqual(cache.unicodeAwareCharacters('abd'), first, 'a different string is not cached');
}
{
  const cache = createGraphemeCache();
  assert.strictEqual(cache.unicodeAwareLength('abc'), 3);
  assert.strictEqual(cache.unicodeAwareLength(''), 0);
  // The point of the whole module: a length in GRAPHEMES, not UTF-16 units.
  const family = `${WOMAN}${ZWJ}${LAPTOP}`;
  assert.strictEqual(cache.unicodeAwareLength(family), 1);
  assert.strictEqual(family.length, 5, 'where the raw string length is five');
  assert.strictEqual(cache.unicodeAwareLength(`${REGIONAL_G}${REGIONAL_B}`), 1);
  assert.strictEqual(cache.unicodeAwareLength(`e${COMBINING_ACUTE}`), 1);
}
{
  const cache = createGraphemeCache();
  // Truncation counts graphemes and never splits a cluster.
  assert.strictEqual(cache.unicodeAwareTruncate('abcdef', 3), 'abc');
  assert.strictEqual(cache.unicodeAwareTruncate('abc', 3), 'abc', 'exactly at the limit');
  assert.strictEqual(cache.unicodeAwareTruncate('abc', 10), 'abc', 'shorter than the limit');
  // THE PROPERTY THAT MATTERS: a flag is kept whole or dropped whole, never halved.
  const flags = `${REGIONAL_G}${REGIONAL_B}${REGIONAL_F}${REGIONAL_R}`;
  assert.strictEqual(cache.unicodeAwareTruncate(flags, 1), `${REGIONAL_G}${REGIONAL_B}`,
    'one grapheme is one whole flag');
  const family = `${WOMAN}${ZWJ}${LAPTOP}`;
  assert.strictEqual(cache.unicodeAwareTruncate(`${family}xyz`, 1), family,
    'and a ZWJ sequence is not cut at the joiner');
  assert.strictEqual(cache.unicodeAwareTruncate(`${cp(0x1f44b)}${SKIN_TONE_LIGHT}z`, 1),
    `${cp(0x1f44b)}${SKIN_TONE_LIGHT}`, 'the skin tone goes with its emoji');
}
{
  const cache = createGraphemeCache();
  // Truncating to 0 is empty, and the ORIGINAL string is returned unchanged when it fits -- not a
  // rebuilt copy, which matters only in that it is the cheap path.
  assert.strictEqual(cache.unicodeAwareTruncate('abc', 0), '');
  const original = 'abc';
  assert.strictEqual(cache.unicodeAwareTruncate(original, 5), original);
  // Note: at exactly the limit, `<=` versus `<` is unobservable -- the slice-and-rejoin branch produces
  // a string with identical content, and the round-trip property asserted earlier is what guarantees it.
  // The `<=` is still the right thing to write, since it avoids the work. Recorded as equivalent.
  assert.strictEqual(cache.unicodeAwareTruncate('abc', 3), 'abc');
}
{
  // `destroy` empties the cache. Observable as identity: the array returned afterwards is a fresh one.
  const cache = createGraphemeCache();
  const before = cache.unicodeAwareCharacters('abc');
  cache.destroy();
  const after = cache.unicodeAwareCharacters('abc');
  assert.deepStrictEqual(after, before, 'the same answer');
  assert.notStrictEqual(after, before, 'from a fresh computation');
  // And it is reusable afterwards rather than dead.
  assert.strictEqual(cache.unicodeAwareLength('abc'), 3);
}
{
  // Two caches are independent, so one component destroying its cache cannot clear another's.
  const first = createGraphemeCache();
  const second = createGraphemeCache();
  const fromFirst = first.unicodeAwareCharacters('abc');
  second.destroy();
  assert.strictEqual(first.unicodeAwareCharacters('abc'), fromFirst, 'still cached');
}
{
  // An empty string is cached too. `[]` is falsy-adjacent in the sense that many caches get this wrong
  // by testing the cached value for truthiness -- here the value is an empty ARRAY, which is truthy, so
  // it caches correctly. Pinned because the `if (!graphemes)` test is exactly the shape that fails when
  // the cached value can be falsy.
  const cache = createGraphemeCache();
  const first = cache.unicodeAwareCharacters('');
  assert.deepStrictEqual(first, []);
  assert.strictEqual(cache.unicodeAwareCharacters(''), first, 'and the empty result is memoized');
}

console.log('MODULE: all assertions passed');
