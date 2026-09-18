/**
 * Deciding which glyphs a string needs, and which of them are emoji.
 *
 * Artifact provenance (26165-26206): `Yk` -> `createGlyphResolver`.
 *
 * The WebGL text path cannot draw a string directly — it draws quads sampled from an atlas. So before
 * anything can be rendered, two questions have to be answered per character: *is it an emoji* (which
 * comes from a separate image atlas rather than the text atlas), and *has it been packed yet* (if not,
 * the atlas needs rebuilding before this frame can draw).
 *
 * This module answers both and accumulates the set of characters the text atlas has to contain.
 *
 * ### RECOVERED: `getNonEmojiGlyphs`, from a set that is otherwise written and never read
 * `{ getNonEmojiGlyphs: i, getGlyphsFromText: a }` — `i` is declared nowhere in `Yk`, and
 * `audit:missing`'s factory rule flags it. It is recovered as `() => Object.keys(nonEmojiGlyphs)`, and
 * the evidence is unusually clean:
 *
 *  - the module seeds a character set with 68 ASCII characters and then, in `noteMissingGlyphs`, adds
 *    every newly-seen non-emoji character to it — but **never reads it**. A write-only set maintained
 *    across every string the chart draws is not plausible as dead code;
 *  - the missing member is named `getNonEmojiGlyphs`, and that set is exactly the non-emoji glyphs;
 *  - all three consumers (artifact 26764, 26827, 26853, in the atlas packer) use the result as an
 *    **array of single characters** — `result.length`, `result[i]`, then `measureText(result[i])` —
 *    which is what `Object.keys` of a character set gives.
 *
 * The seed matters and is worth keeping in view: the atlas always contains basic Latin, digits and
 * common punctuation whether or not the chart uses them, so the first render of ordinary text needs no
 * atlas rebuild. Only unusual characters trigger one.
 *
 * ### RECOVERED: the emoji range test, from the decoder table
 * The artifact's range comparison reads `codePointOf(char) >= "arrange" && codePointOf(char) <=
 * "createLink"` — corruption signature 12. The decoder table gives `"arrange"` = `e[0]` and
 * `"createLink"` = `e[1]`, where `e` is the `[low, high]` pair the surrounding `.some` iterates. Fully
 * determined, and the shape of a range test leaves nothing else it could be.
 *
 * ### The emoji table is the one already ported
 * `Yk` inlines a 79-entry range table. It is **byte-identical** to `EMOJI_CODEPOINT_RANGES` in
 * `emojiRanges.js`, which was ported for the PDF exporter — verified entry by entry. So the artifact
 * carries the same table twice, for two unrelated consumers, and the reconstruction shares one. Worth
 * recording because the two uses are quite different: the exporter asks "can this font encode it", and
 * this asks "does it come from the image atlas".
 */
import { resolveBidi } from '../text/bidi.js';
import { EMOJI_CODEPOINT_RANGES } from '../text/emojiRanges.js';
import { codePointOf, splitCodePoints } from '../text/unicode.js';

/**
 * The 67 characters the text atlas is always built with.
 *
 * Latin in both cases, the ten digits, the two currency symbols the library's own chrome uses, both
 * brackets and a space. Seeding these means ordinary text never forces an atlas rebuild on first
 * render.
 *
 * Kept as one string rather than an array because that is how the artifact holds it, and indexing a
 * string by character is exactly what the seeding loop wants.
 */
const SEED_CHARACTERS =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$£1234567890() ';

/** Suffix distinguishing a bold glyph from its regular counterpart in the atlas's key space. */
const BOLD_SUFFIX = 'B';

/**
 * Whether a character has an emoji presentation form, and so comes from the image atlas.
 *
 * A character is emoji if **any** of its code points falls in a range. That is deliberately per code
 * point rather than per grapheme: a flag or a skin-tone sequence is several code points, and any one of
 * them landing in a range makes the whole cluster an emoji.
 *
 * RECOVERED from the decoder table; see the module comment.
 */
function hasEmojiPresentation(character) {
  return splitCodePoints(character).some(
    () => EMOJI_CODEPOINT_RANGES.some(
      ([low, high]) => codePointOf(character) >= low && codePointOf(character) <= high,
    ),
  );
}

/**
 * Builds the glyph resolver for one chart.
 *
 * @param {object} graphemes supplies `unicodeAwareCharacters`, for cluster-safe splitting
 * @param {object} emojiImages the emoji image store; needs `has` and `getEmojiImage`
 */
export function createGlyphResolver(graphemes, emojiImages) {
  /**
   * Per-character emoji verdicts, cached for the life of the chart.
   *
   * The test walks a 79-entry range table per code point, and the same characters recur constantly
   * across a chart's labels, so this is the difference between doing that once and doing it per frame.
   */
  const isEmojiCache = new Map();

  /** The accumulated set of non-emoji characters the text atlas must contain. */
  const nonEmojiGlyphs = {};
  for (let index = 0, count = SEED_CHARACTERS.length; index < count; index++) {
    nonEmojiGlyphs[SEED_CHARACTERS[index]] = true;
  }

  /**
   * Records characters that are not yet in an atlas, and flags which atlas needs rebuilding.
   *
   * Both flags can be raised by one string: a label mixing text and emoji needs the text atlas
   * repacked *and* the emoji images fetched. The caller's `rebuildFlags` object is written rather than
   * returned because a single frame calls this for many strings and the flags accumulate across all of
   * them.
   *
   * ### The insert is unconditional, so emoji land in the set too
   * The set that `getNonEmojiGlyphs` reads is written for **every** missing character, emoji included —
   * and that is faithful: the artifact's insert sits immediately beside the branch that already
   * separates the two, and does not use it. The consequence is that the text-atlas packer receives
   * emoji characters and packs a text entry for each, which is then never looked up, because
   * `getGlyphsFromText` routes emoji to the image atlas. Wasted atlas space rather than a wrong
   * result.
   *
   * ### A competing reconstruction, recorded rather than chosen
   * That oddity admits a second reading of the lost `getNonEmojiGlyphs`: not `Object.keys(set)` but
   * `Object.keys(set).filter(notEmoji)`. It would make the member's name exact *and* explain why the
   * insert ignores the neighbouring branch — record everything, filter on read.
   *
   * The minimal reading is implemented, because filtering is behaviour the artifact does not contain
   * and the two differ only in wasted atlas entries, never in what gets drawn. Recorded here so the
   * choice is visible; if an emoji is ever found occupying text-atlas space, this is the note to
   * revisit.
   */
  function noteMissingGlyphs(characters, rebuildFlags) {
    let needsImageAtlas = false;
    let needsTextAtlas = false;
    for (let index = 0, count = characters.length; index < count; index++) {
      const character = characters[index];
      if (isEmojiCache.get(character)) needsImageAtlas = true;
      else needsTextAtlas = true;
      if (!nonEmojiGlyphs[character]) nonEmojiGlyphs[character] = true;
    }
    if (needsImageAtlas) rebuildFlags.imageAtlas = true;
    if (needsTextAtlas) rebuildFlags.textAtlas = true;
  }

  /**
   * Resolves a string into the atlas entries needed to draw it.
   *
   * Returns one entry per **drawable** character, in visual order. Characters with no entry yet are
   * silently omitted from the result and recorded for the next atlas rebuild — so the first frame after
   * new text appears draws it incompletely, and the frame after the rebuild draws it in full. That is
   * the artifact's behaviour and it is why the rebuild flags exist.
   *
   * ### Visual order, not logical
   * The string goes through `resolveBidi` first, so a right-to-left run comes back reordered. That has
   * to happen before glyph lookup rather than after: the atlas is indexed by character, and reordering
   * afterwards would need the entries mapped back to their source positions.
   *
   * ### Bold is a separate atlas entry
   * A bold glyph is keyed as the character plus `'B'`, so regular and bold are packed as distinct
   * entries at distinct positions. Note the suffix applies only to the **lookup** — the character
   * recorded for the next rebuild is the bare one, since the packer adds both weights itself.
   *
   * Note also that the emoji path ignores boldness entirely: an emoji image has no weight.
   *
   * @param {string} text
   * @param {string} [fontFamily] preferred family
   * @param {string} fallbackFamily used when `fontFamily` is absent
   * @param {boolean} isBold
   * @param {object} rebuildFlags written when something is missing; see `noteMissingGlyphs`
   * @param {boolean} forceRtl passed to the bidi resolver
   * @param {{getGlyphInfoForFont: Function}} textAtlas
   * @returns {object[]} atlas entries for the characters that could be resolved
   */
  function getGlyphsFromText(
    text, fontFamily, fallbackFamily, isBold, rebuildFlags, forceRtl, textAtlas,
  ) {
    const visualOrder = resolveBidi(
      graphemes.unicodeAwareCharacters(text), text, forceRtl,
    ).result;
    const glyphInfo = textAtlas.getGlyphInfoForFont(fontFamily || fallbackFamily);
    const missing = {};
    const resolved = [];
    let anyMissing = false;
    let resolvedCount = 0;

    for (let index = 0, count = visualOrder.length; index < count; index++) {
      const character = visualOrder[index].text;
      let key = character;
      if (!isEmojiCache.has(character)) {
        isEmojiCache.set(character, hasEmojiPresentation(character));
      }

      let entry;
      let found;
      if (isEmojiCache.get(character)) {
        found = emojiImages.has(character);
        entry = emojiImages.getEmojiImage(character);
      } else {
        if (isBold) key += BOLD_SUFFIX;
        entry = glyphInfo[key];
        found = !!entry;
      }

      if (found) {
        resolved[resolvedCount++] = entry;
      } else {
        missing[character] = true;
        anyMissing = true;
      }
    }

    if (anyMissing) noteMissingGlyphs(Object.keys(missing), rebuildFlags);
    return resolved;
  }

  /**
   * Every non-emoji character the text atlas needs to contain.
   *
   * RECOVERED lost declaration; see the module comment. The atlas packer calls this with no arguments
   * and walks the result as an array of single characters.
   */
  function getNonEmojiGlyphs() {
    return Object.keys(nonEmojiGlyphs);
  }

  return { getNonEmojiGlyphs, getGlyphsFromText };
}
