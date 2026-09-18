/**
 * Detecting emoji by codepoint range.
 *
 * The PDF exporter needs this because the 14 standard PDF fonts are single-byte encoded (`asciiOnly`), so
 * they cannot render emoji at all. Text containing emoji has to be split: the ASCII runs go through the font,
 * and each emoji is rasterised to an image and placed inline.
 *
 * Artifact provenance: the range table is inlined **three times** inside `Z` (the PDF text drawer) at 16472,
 * 16477 and 16480. Hoisted here because it is the same data each time and roughly 90 ranges long.
 *
 * ---------------------------------------------------------------------------------------------
 * TWO COMPOUNDED RECONSTRUCTIONS
 *
 * Each of the three sites reads:
 *
 *     Nn(l).some(t => TABLE.some(e => Vn(l) >= "arrange" && Vn(l) <= "createLink"))
 *
 * and two separate corruptions are layered on it:
 *
 * 1. **`"arrange"` and `"createLink"` are `e[0]` and `e[1]`** from the decoder table (GAPS section 2), and the
 *    inner callback's `e` is the `[low, high]` range pair. So the comparison is against the range bounds. As
 *    written it compares a number to a string, which is always false — so emoji detection never fired and the
 *    PDF exporter would have passed emoji straight to a font that cannot encode them.
 *
 * 2. **The outer callback ignores its own parameter**: it tests `Vn(l)` — the codepoint of the *whole
 *    string's* first character — rather than `Vn(t)`, the character being visited. This is the
 *    "callback naming the collection instead of the element" corruption that `audit:substitutions` reports.
 *    Uncorrected, a string would be judged solely by its first character.
 *
 * Both are needed for the expression to mean anything, and together they say exactly what the surrounding
 * code requires: *does any character of this string fall inside an emoji range?*
 * ---------------------------------------------------------------------------------------------
 */

import { splitCodePoints, codePointOf } from './unicode.js';

/**
 * Inclusive `[low, high]` codepoint ranges treated as emoji.
 *
 * Transcribed verbatim from the artifact. This is a **snapshot of the Unicode emoji blocks as of whenever the
 * library was built**, not a live standard — newer emoji outside these ranges will be treated as ordinary text
 * and handed to a font that cannot encode them.
 *
 * Note the table is broader than "emoji" strictly means: it includes dingbats, arrows, and the copyright and
 * registered marks (169, 174). Those all have emoji presentation forms, so for the exporter's purpose —
 * "would a single-byte font fail on this?" — the wide net is right.
 *
 * `65039` is the variation selector that requests emoji presentation, and `917536-917631` are the tag
 * characters used by flag sequences; both matter because they appear *alongside* other codepoints rather than
 * standing alone.
 */
export const EMOJI_CODEPOINT_RANGES = Object.freeze([
  [169, 169], [174, 174], [8252, 8252], [8265, 8265], [8419, 8419], [8482, 8482], [8505, 8505],
  [8596, 8601], [8617, 8618], [8986, 8987], [9000, 9000], [9096, 9096], [9167, 9167],
  [9193, 9203], [9208, 9210], [9410, 9410], [9642, 9643], [9654, 9654], [9664, 9664],
  [9723, 9726], [9728, 9733], [9735, 9746], [9748, 9861], [9872, 9989], [9992, 10002],
  [10004, 10004], [10006, 10006], [10013, 10013], [10017, 10017], [10024, 10024],
  [10035, 10036], [10052, 10052], [10055, 10055], [10060, 10060], [10062, 10062],
  [10067, 10069], [10071, 10071], [10083, 10087], [10133, 10135], [10145, 10145],
  [10160, 10160], [10175, 10175], [10548, 10549], [11013, 11015], [11035, 11036],
  [11088, 11088], [11093, 11093], [12336, 12336], [12349, 12349], [12951, 12951],
  [12953, 12953], [65039, 65039], [126976, 127231], [127245, 127247], [127279, 127279],
  [127340, 127345], [127358, 127359], [127374, 127374], [127377, 127386], [127405, 127487],
  [127489, 127503], [127514, 127514], [127535, 127535], [127538, 127546], [127548, 127551],
  [127561, 128317], [128326, 128591], [128640, 128767], [128884, 128895], [128981, 129023],
  [129036, 129039], [129096, 129103], [129114, 129119], [129160, 129167], [129198, 129279],
  [129292, 129338], [129340, 129349], [129351, 131069], [917536, 917631],
]);

/**
 * Whether a single character's codepoint falls in an emoji range.
 *
 * @param {string} character one codepoint, as produced by `splitCodePoints`
 * @returns {boolean}
 */
export function isEmojiCharacter(character) {
  const codePoint = codePointOf(character);
  return EMOJI_CODEPOINT_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}

/**
 * Whether a string contains any emoji.
 *
 * Split by codepoint rather than by `String` index, so a surrogate pair is tested as the one character it
 * represents. Testing UTF-16 units individually would find no match for any astral emoji, since each half of
 * a surrogate pair is in the 55296-57343 range and none of the emoji ranges covers that.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function containsEmoji(text) {
  return splitCodePoints(text).some(isEmojiCharacter);
}
