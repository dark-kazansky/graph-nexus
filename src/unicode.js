/**
 * Grapheme-aware string handling.
 *
 * "Characters" here means user-perceived characters (graphemes): a surrogate
 * pair, plus any combining marks, variation selectors, skin-tone modifiers,
 * regional-indicator pairs and ZWJ-joined emoji sequences that follow it.
 *
 * Refactored from the minified bundle:
 *   Gn -> containsArabic       Vn -> codePointOf
 *   Nn -> splitCodePoints      Un -> joinGraphemes
 *   Kn -> createGraphemeCache
 */

/* --------------------------------------------------------------- ranges */

/** Arabic, Arabic Supplement/Extended-A, and the presentation-form blocks. */
const ARABIC_RANGES = [
  [0x0600, 0x06ff], // Arabic
  [0x0750, 0x077f], // Arabic Supplement
  [0x08a0, 0x08ff], // Arabic Extended-A
  [0xfb50, 0xfdff], // Arabic Presentation Forms-A
  [0xfe70, 0xfeff], // Arabic Presentation Forms-B
];

const COMBINING_MARK_RANGES = [
  [0x0300, 0x036f], // Combining Diacritical Marks
  [0x20d0, 0x20ff], // Combining Diacritical Marks for Symbols
];

const VARIATION_SELECTOR_RANGES = [[0xfe0e, 0xfe0f]];
const SKIN_TONE_MODIFIER_RANGE = [0x1f3fb, 0x1f3ff];
const REGIONAL_INDICATOR_RANGE = [0x1f1e6, 0x1f1ff];
const TAG_CHARACTER_RANGE = [0xe0020, 0xe007f];
const ZERO_WIDTH_JOINER = 0x200d;

/**
 * Code points that participate in ZWJ emoji sequences. Condensed from the
 * bundle's inline table.
 */
const EMOJI_RANGES = [
  [0x00a9, 0x00a9],
  [0x00ae, 0x00ae],
  [0x203c, 0x203c],
  [0x2049, 0x2049],
  [0x2122, 0x2122],
  [0x2139, 0x2139],
  [0x2194, 0x21aa],
  [0x231a, 0x231b],
  [0x2328, 0x2328],
  [0x23cf, 0x23fa],
  [0x24c2, 0x24c2],
  [0x25aa, 0x25fe],
  [0x2600, 0x27bf],
  [0x2934, 0x2935],
  [0x2b05, 0x2b55],
  [0x3030, 0x303d],
  [0x3297, 0x3299],
  [0xfe0f, 0xfe0f],
  [0x1f000, 0x1faff],
  [0xe0060, 0xe007f],
];

function inRanges(codePoint, ranges) {
  return ranges.some(([low, high]) => codePoint >= low && codePoint <= high);
}

function inRange(codePoint, [low, high]) {
  return codePoint >= low && codePoint <= high;
}

/* ------------------------------------------------------------ predicates */

/** True if any character falls in an Arabic block (used to enable shaping). */
export function containsArabic(text) {
  for (let index = 0; index < text.length; index++) {
    if (inRanges(text.charCodeAt(index), ARABIC_RANGES)) return true;
  }
  return false;
}

/** Code point of the first character, decoding a surrogate pair if present. */
export function codePointOf(text) {
  const first = text.charCodeAt(0);
  const isHighSurrogate = first >= 0xd800 && first <= 0xdbff;
  if (!isHighSurrogate) return first;
  return 0x10000 + (first - 0xd800) * 0x400 + (text.charCodeAt(1) - 0xdc00);
}

/* ------------------------------------------------------------ splitting */

/** Splits into code points, keeping surrogate pairs together. */
export function splitCodePoints(text) {
  const codePoints = [];

  for (let index = 0; index < text.length; index++) {
    const current = text.charCodeAt(index);
    const next = index + 1 < text.length ? text.charCodeAt(index + 1) : NaN;
    const isPair = current >= 0xd800 && current <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;

    if (isPair) {
      codePoints.push(text.slice(index, index + 2));
      index++;
    } else {
      codePoints.push(text.charAt(index));
    }
  }

  return codePoints;
}

/**
 * Merges code points into graphemes by appending each combining or joining
 * code point onto the cluster it modifies.
 */
export function joinGraphemes(codePoints) {
  const graphemes = [];

  const appendToLast = piece => {
    graphemes[graphemes.length - 1] += piece;
  };
  const lastCodePoint = () => codePointOf(graphemes[graphemes.length - 1]);

  for (let index = 0; index < codePoints.length; index++) {
    const codePoint = codePoints[index];
    const value = codePointOf(codePoint);

    if (graphemes.length === 0) {
      graphemes.push(codePoint);
      continue;
    }

    const isCombiningMark = inRanges(value, COMBINING_MARK_RANGES);
    const isVariationSelector = inRanges(value, VARIATION_SELECTOR_RANGES);
    const isSkinToneModifier = inRange(value, SKIN_TONE_MODIFIER_RANGE);
    const isTagCharacter = inRange(value, TAG_CHARACTER_RANGE);

    // A regional indicator only joins another regional indicator, forming a
    // two-letter flag; a third one starts a new cluster.
    const completesFlag =
      inRange(value, REGIONAL_INDICATOR_RANGE) &&
      graphemes[graphemes.length - 1].length === 2 &&
      inRange(lastCodePoint(), REGIONAL_INDICATOR_RANGE);

    // A ZWJ joins only when emoji sit on both sides of it.
    const joinsEmoji =
      value === ZERO_WIDTH_JOINER &&
      inRanges(lastCodePoint(), EMOJI_RANGES) &&
      index < codePoints.length - 1 &&
      inRanges(codePointOf(codePoints[index + 1]), EMOJI_RANGES);

    if (joinsEmoji) {
      appendToLast(codePoint);
      appendToLast(codePoints[++index]);
    } else if (
      isCombiningMark ||
      isVariationSelector ||
      isSkinToneModifier ||
      isTagCharacter ||
      completesFlag
    ) {
      appendToLast(codePoint);
    } else {
      graphemes.push(codePoint);
    }
  }

  return graphemes;
}

/* ----------------------------------------------------------------- cache */

/**
 * Grapheme splitting is hot (called per label, per frame) and pure, so results
 * are memoized per string for the lifetime of the cache.
 */
export function createGraphemeCache() {
  let cache = new Map();

  function unicodeAwareCharacters(text) {
    let graphemes = cache.get(text);
    if (!graphemes) {
      graphemes = joinGraphemes(splitCodePoints(text));
      cache.set(text, graphemes);
    }
    return graphemes;
  }

  function unicodeAwareLength(text) {
    return unicodeAwareCharacters(text).length;
  }

  /** Truncates to `maxLength` graphemes without splitting a cluster. */
  function unicodeAwareTruncate(text, maxLength) {
    const graphemes = unicodeAwareCharacters(text);
    return graphemes.length <= maxLength ? text : graphemes.slice(0, maxLength).join('');
  }

  function destroy() {
    cache = new Map();
  }

  return { unicodeAwareCharacters, unicodeAwareLength, unicodeAwareTruncate, destroy };
}
