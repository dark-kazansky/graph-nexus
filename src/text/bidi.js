/**
 * Bidirectional text resolution and Arabic shaping (UAX #9, approximately).
 *
 * Input is an array of graphemes in logical order; output is the same
 * graphemes in visual order, each tagged with its resolved embedding level,
 * with Arabic letters swapped for their contextual presentation forms.
 *
 * Refactored from the minified bundle:
 *   Co -> resolveBidi              So -> clearBidiCache
 *   Yo -> splitIntoParagraphs      Ro -> applyExplicitLevels
 *   Bo -> resolveWeakTypes         To -> resolveNeutralTypes
 *   Zo -> resolveCombiningMarks    Do -> resolveArabicNumbers
 *   Oo -> resolveArabicLetters     Po -> resolveNumberSeparators
 *   Fo -> resolveNumberTerminators Go -> resolveRemainingSeparators
 *   zo -> resolveEuropeanNumbers   Vo -> resolveNeutralsByContext
 *   Xo -> resolveRemainingNeutrals Wo -> assignImplicitLevels
 *   No -> mirrorBrackets           Ho -> findHighestLevel
 *   Qo -> findLevelRuns            Uo -> reorderLevels
 *   jo -> reverseRunsAtLevel       Ko -> reverseRange
 *   Jo -> shapeArabic              _o -> attachCombiningMarks
 *   qo -> collectTrailingMarks     $o -> applyLigatures
 *   ti -> matchLigature            ei -> findArabicRuns
 *   ni -> applyPresentationForms   oi -> bidiClassOf
 *   si -> hasClass
 */

import { cloneDeep } from '../chart/coreUtils.js';
import {
  BidiClass,
  DIRECTIONAL_CLASSES,
  DirectionOverride,
  EXPLICIT_FORMATTING_CLASSES,
  JoiningType,
  NEUTRAL_CLASSES,
} from './bidiTypes.js';
import {
  ARABIC_DIACRITICS,
  ARABIC_JOINING,
  ARABIC_LIGATURES,
  BIDI_CLASS_RANGES,
  HEBREW_POINTS,
  MAX_EMBEDDING_DEPTH,
  MIRRORED_CHARACTERS,
} from '../data/bidiTables.js';

/* ------------------------------------------------------------ primitives */

/**
 * Bidi class of a grapheme, from the ascending upper-bound range table.
 *
 * **LIMITATION, transcribed as-written:** only `charCodeAt(0)` is consulted, so an astral character is
 * classified by its *high surrogate* — and every high surrogate (U+D800–U+DBFF) falls in an `L` range.
 * A genuinely right-to-left character above the BMP, such as U+10800 CYPRIOT SYLLABLE A, therefore
 * resolves as `L` and is laid out left to right. Pinned by `tests/core-bidi.mjs`.
 *
 * The trailing `return BidiClass.ON` is **dead code**: the table's final bound is 1114109 (U+10FFFD)
 * while `charCodeAt(0)` cannot exceed 0xFFFF, so the loop always returns first — and the final range
 * already yields `ON` anyway. Verified by mutation. Left in place as the artifact has it.
 */
export function bidiClassOf(grapheme) {
  const codePoint = grapheme.charCodeAt(0);
  for (let index = 0; index < BIDI_CLASS_RANGES.length; index += 2) {
    if (codePoint < BIDI_CLASS_RANGES[index]) return BIDI_CLASS_RANGES[index + 1];
  }
  return BidiClass.ON;
}

/** Predicate factory: matches characters whose class is one of `classes`. */
function hasClass(classes) {
  const wanted = Array.isArray(classes) ? classes : [classes];
  return character => wanted.includes(character.type);
}

/* ---------------------------------------------------------------- cache */

let resolvedCache = { forced: new Map(), auto: new Map() };

export function clearBidiCache() {
  resolvedCache = { forced: new Map(), auto: new Map() };
}

/* ------------------------------------------------------------ entry point */

/**
 * @param {string[]} graphemes  logical-order graphemes
 * @param {string} cacheKey     usually the original string
 * @param {boolean} forceRtl    treat the paragraph direction as RTL
 * @returns {{ logicalOrder: string[], characters: object[], result: object[], types: number[] }}
 */
export function resolveBidi(graphemes, cacheKey, forceRtl) {
  const cache = forceRtl ? resolvedCache.forced : resolvedCache.auto;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const types = graphemes.map(grapheme => bidiClassOf(grapheme) || BidiClass.L);
  const paragraphs = splitIntoParagraphs(graphemes, types);

  const resolved = { logicalOrder: graphemes, characters: [], result: [], types };

  paragraphs.forEach((paragraph, index) => {
    paragraph.level = forceRtl ? 1 : 0;

    applyExplicitLevels(paragraph);
    if (paragraph.characters.length === 0) return;

    resolveWeakTypes(paragraph, forceRtl);
    resolveNeutralTypes(paragraph);
    assignImplicitLevels(paragraph);
    mirrorBrackets(paragraph);
    findHighestLevel(paragraph);
    findLevelRuns(paragraph);
    reorderLevels(paragraph);
    attachCombiningMarks(paragraph, HEBREW_POINTS, false);
    shapeArabic(paragraph);

    resolved.result = resolved.result.concat(paragraph.reorderedCharacters);
    if (index < paragraphs.length - 1) {
      resolved.result.push({ text: '\n', level: 0, type: BidiClass.B, index: 0 });
    }
    resolved.characters = resolved.characters.concat(paragraph.characters);
  });

  cache.set(cacheKey, resolved);
  return resolved;
}

/**
 * Splits on paragraph separators, dropping the separators themselves.
 *
 * **DEFECT, transcribed as-written** (artifact line 978, `Yo`, has the identical structure): the
 * `consumed++` that steps over a separator lives *inside* the `pending.length > 0` branch. A separator
 * with nothing pending before it therefore never advances the grapheme cursor, even though it has been
 * consumed from the type stream — so every later grapheme is read from an index short by the number of
 * such separators.
 *
 * The visible effects are that separator characters leak into the output as literal text, the real
 * content shifts, and one grapheme is lost from the end per offending separator: `'\nab'` resolves to
 * `'\na'` and `'\n\n\nab'` to `'\n\n'`. Affected inputs are a **leading** separator and any run of
 * **consecutive** separators; a single interior separator is correct, which is why ordinary multi-line
 * text works and this has gone unnoticed.
 *
 * Not fixed: moving the increment out of the branch is a one-character change, but it alters the output
 * of every string in those shapes, and the constraint here is to flag rather than silently change.
 * Pinned by `tests/core-bidi.mjs`.
 *
 * `paragraph.symbols` is **write-only** — assigned here and read nowhere in the module. Kept because the
 * artifact builds it; verified dead by mutation.
 */
function splitIntoParagraphs(graphemes, types) {
  const paragraphs = [];
  let consumed = 0;
  let pending = [];

  const flush = pendingTypes => {
    const startIndex = consumed;
    const characters = pendingTypes.map(type => ({
      text: graphemes[consumed++],
      level: 0,
      embeddingLevel: undefined,
      type,
      index: 0,
    }));
    paragraphs.push({
      symbols: graphemes.slice(startIndex, startIndex + pendingTypes.length),
      level: 0,
      characters,
    });
  };

  types.forEach(type => {
    if (type !== BidiClass.B) {
      pending.push(type);
      return;
    }
    if (pending.length > 0) {
      flush(pending);
      consumed++; // skip the separator itself
      pending = [];
    }
  });

  if (pending.length > 0) flush(pending);
  return paragraphs;
}

/* --------------------------------------------- X1-X9: explicit levels */

/**
 * Walks the embedding/override stack, stamps each character with its
 * embedding level, and removes the formatting codes.
 */
function applyExplicitLevels(paragraph) {
  const stack = [{ level: paragraph.level, override: DirectionOverride.Neutral }];
  let current = stack[0];
  let level = current.level;
  let nextIndex = 0;
  const kept = [];

  const push = (newLevel, override) => {
    if (newLevel < MAX_EMBEDDING_DEPTH) stack.push({ level: newLevel, override });
  };

  const nextOdd = from => from + (from % 2 === 0 ? 1 : 2);
  const nextEven = from => from + (from % 2 === 0 ? 2 : 1);

  paragraph.characters.forEach(character => {
    switch (character.type) {
      case BidiClass.RLE:
        push(nextOdd(level), DirectionOverride.Neutral);
        break;
      case BidiClass.LRE:
        push(nextEven(level), DirectionOverride.Neutral);
        break;
      case BidiClass.RLO:
        push(nextOdd(level), DirectionOverride.Rtl);
        break;
      case BidiClass.LRO:
        push(nextEven(level), DirectionOverride.Ltr);
        break;
      default:
        break;
    }

    if (character.type === BidiClass.PDF) {
      if (stack.length > 1) stack.pop();
      current = stack[stack.length - 1];
    } else {
      current = stack[stack.length - 1];
    }
    level = current.level;

    if (EXPLICIT_FORMATTING_CLASSES.includes(character.type)) return;

    if (current.override !== DirectionOverride.Neutral) {
      character.type = current.override === DirectionOverride.Rtl ? BidiClass.R : BidiClass.L;
    }
    character.embeddingLevel = level;
    character.index = nextIndex++;
    kept.push(character);
  });

  paragraph.characters = kept;
}

/* ------------------------------------------------ W1-W7: weak types */

function resolveWeakTypes(paragraph, forceRtl) {
  resolveCombiningMarks(paragraph);
  resolveArabicNumbers(paragraph);
  resolveArabicLetters(paragraph);
  resolveNumberSeparators(paragraph);
  resolveNumberTerminators(paragraph);
  resolveRemainingSeparators(paragraph);
  resolveEuropeanNumbers(paragraph, forceRtl);
}

/** W1: a non-spacing mark takes the class of the character it follows. */
function resolveCombiningMarks(paragraph) {
  paragraph.characters.filter(hasClass(BidiClass.NSM)).forEach(character => {
    character.isNSM = true;
    if (character.index === 0) return;

    const previousType = paragraph.characters[character.index - 1].type;
    if (previousType === BidiClass.AL || previousType === BidiClass.R) {
      character.type = previousType;
    }
  });
}

/** W2: a European number becomes an Arabic number when the last strong type is AL. */
function resolveArabicNumbers(paragraph) {
  paragraph.characters.filter(hasClass(BidiClass.EN)).forEach(character => {
    for (let index = character.index - 1; index >= 0; index--) {
      const type = paragraph.characters[index].type;
      if (type === BidiClass.AL) {
        character.type = BidiClass.AN;
        return;
      }
      if (type === BidiClass.R || type === BidiClass.L) return;
    }
  });
}

/** W3: AL becomes R once the numbers above have been resolved. */
function resolveArabicLetters(paragraph) {
  paragraph.characters.filter(hasClass(BidiClass.AL)).forEach(character => {
    character.type = BidiClass.R;
    character.isAL = true;
  });
}

/** W4: a lone separator between two like numbers takes their class. */
function resolveNumberSeparators(paragraph) {
  paragraph.characters.filter(hasClass([BidiClass.ES, BidiClass.CS])).forEach(character => {
    const { index } = character;
    if (index === 0 || index === paragraph.characters.length - 1) return;

    const before = paragraph.characters[index - 1].type;
    const after = paragraph.characters[index + 1].type;
    const isNumber = before === BidiClass.EN || before === BidiClass.AN;

    if (before === after && isNumber) character.type = before;
  });
}

/** W5: a run of terminators adjacent to a European number becomes EN. */
function resolveNumberTerminators(paragraph) {
  const { characters } = paragraph;

  characters.filter(hasClass(BidiClass.ET)).forEach(character => {
    const { index } = character;

    // Scan backwards past other terminators.
    let cursor = index;
    if (index > 0) {
      let type = characters[index - 1].type;
      while (cursor-- > 0 && type === BidiClass.ET) type = characters[cursor].type;
      if (type === BidiClass.EN) {
        character.type = BidiClass.EN;
        return;
      }
    }

    // Then forwards.
    if (index < characters.length - 1) {
      let type = characters[index + 1].type;
      cursor = index;
      while (cursor++ < characters.length - 1 && type === BidiClass.ET) type = characters[cursor].type;
      if (type === BidiClass.EN) character.type = BidiClass.EN;
    }
  });
}

/** W6: any separator or terminator left over becomes neutral. */
function resolveRemainingSeparators(paragraph) {
  paragraph.characters
    .filter(hasClass([BidiClass.ET, BidiClass.CS, BidiClass.ES]))
    .forEach(character => {
      character.type = BidiClass.ON;
    });
}

/** W7: a European number becomes L when the last strong type is L. */
function resolveEuropeanNumbers(paragraph, forceRtl) {
  paragraph.characters.filter(hasClass(BidiClass.EN)).forEach(character => {
    for (let index = character.index - 1; index >= 0; index--) {
      const type = paragraph.characters[index].type;
      if (type === BidiClass.R) return;
      if (type === BidiClass.L) {
        character.type = BidiClass.L;
        return;
      }
    }
    // No strong type before it: fall back to the paragraph direction.
    if (!forceRtl) character.type = BidiClass.L;
  });
}

/* ---------------------------------------------- N1-N2: neutral types */

function resolveNeutralTypes(paragraph) {
  resolveNeutralsByContext(paragraph);
  resolveRemainingNeutrals(paragraph);
}

/**
 * N1: a neutral run between two like directions takes that direction;
 * otherwise it falls back to the embedding direction.
 */
function resolveNeutralsByContext(paragraph) {
  const { characters } = paragraph;
  const isNumberOrStrong = type => DIRECTIONAL_CLASSES.includes(type);
  const treatAsRtl = [BidiClass.R, BidiClass.AL, BidiClass.EN, BidiClass.AN];

  characters.filter(hasClass(NEUTRAL_CLASSES)).forEach(character => {
    const { index } = character;

    if (paragraph.level < character.embeddingLevel) {
      character.type = character.embeddingLevel % 2 === 0 ? BidiClass.L : BidiClass.R;
      return;
    }

    // The paragraph edges are handled by resolveRemainingNeutrals instead.
    if (index === 0 || index === characters.length - 1) return;

    let before = characters[index - 1].type;
    let cursor = index;
    while (cursor-- > 0 && !isNumberOrStrong(before)) before = characters[cursor].type;

    let after = characters[index + 1].type;
    cursor = index;
    while (cursor++ < characters.length - 1 && !isNumberOrStrong(after)) after = characters[cursor].type;

    if (treatAsRtl.includes(before) && treatAsRtl.includes(after)) {
      character.type = BidiClass.R;
      return;
    }

    const bothLtr = before === BidiClass.L && after === BidiClass.L;
    character.type = bothLtr || character.embeddingLevel % 2 === 0 ? BidiClass.L : BidiClass.R;
  });
}

/** N2: remaining neutrals take the embedding direction. */
function resolveRemainingNeutrals(paragraph) {
  paragraph.characters.filter(hasClass(NEUTRAL_CLASSES)).forEach(character => {
    character.type = character.embeddingLevel % 2 === 0 ? BidiClass.L : BidiClass.R;
  });
}

/* ------------------------------------------------ I1-I2: implicit levels */

function assignImplicitLevels(paragraph) {
  paragraph.characters.forEach(character => {
    let level = character.embeddingLevel;
    const isEven = level % 2 === 0;

    switch (character.type) {
      case BidiClass.L:
        if (!isEven) level++;
        break;
      case BidiClass.R:
      case BidiClass.AL:
        if (isEven) level++;
        break;
      case BidiClass.EN:
      case BidiClass.AN:
        level += isEven ? 2 : 1;
        break;
      default:
        break;
    }

    character.level = level;
  });
}

/** L4: mirror bracket-like characters inside right-to-left runs. */
function mirrorBrackets(paragraph) {
  paragraph.characters
    .filter(character => MIRRORED_CHARACTERS[character.text] && character.level % 2 !== 0)
    .forEach(character => {
      character.text = MIRRORED_CHARACTERS[character.text];
    });
}

/* ---------------------------------------------------- L2: reordering */

function findHighestLevel(paragraph) {
  paragraph.highestLevel = paragraph.characters.reduce(
    (highest, character) => Math.max(highest, character.level),
    0
  );
}

/** Groups adjacent characters that share an embedding level. */
function findLevelRuns(paragraph) {
  const runs = [];
  let previousLevel = 0;
  let position = 0;
  let run = { idx: 0, length: 0, level: paragraph.characters[0].level };

  paragraph.characters.forEach(character => {
    if (character.level !== previousLevel && position !== 0) {
      runs.push(run);
      run = { idx: position, length: 0, level: character.level };
    }
    run.length++;
    position++;
    previousLevel = character.level;
  });

  runs.push(run);
  paragraph.levelRuns = runs;
}

/** Reverses contiguous runs from the highest level down to level 1. */
function reorderLevels(paragraph) {
  paragraph.reorderedCharacters = cloneDeep(paragraph.characters);
  for (let level = paragraph.highestLevel; level > 0; level--) {
    reverseRunsAtLevel(paragraph, level);
  }
}

function reverseRunsAtLevel(paragraph, level) {
  const spans = [];
  let current = null;

  paragraph.levelRuns.forEach(run => {
    if (run.level < level) {
      current = null;
      return;
    }
    if (current) {
      current.endIndex += run.length;
    } else {
      current = { startIndex: run.idx, endIndex: run.idx + run.length };
      spans.push(current);
    }
  });

  spans.forEach(span => reverseRange(paragraph, span));
}

function reverseRange(paragraph, { startIndex, endIndex }) {
  const characters = paragraph.reorderedCharacters;
  const reversed = characters.slice(startIndex, endIndex).reverse();
  paragraph.reorderedCharacters = [
    ...characters.slice(0, startIndex),
    ...reversed,
    ...characters.slice(endIndex),
  ];
}

/* -------------------------------------------------------- Arabic shaping */

function shapeArabic(paragraph) {
  attachCombiningMarks(paragraph, ARABIC_DIACRITICS, true);
  applyLigatures(paragraph);
  findArabicRuns(paragraph);
  applyPresentationForms(paragraph);
}

function reindex(characters) {
  characters.forEach((character, index) => {
    character.index = index;
  });
}

/**
 * Folds trailing marks into the cluster they belong to. Because reordering has
 * already happened, the array is walked in reverse.
 *
 * @param {boolean} dropMarks when true the marks are removed rather than merged
 *   (used for Arabic diacritics, which the shaper re-attaches via presentation
 *   forms rather than rendering separately)
 */
function attachCombiningMarks(paragraph, markCodePoints, dropMarks) {
  const reversed = paragraph.reorderedCharacters.reverse();
  const merged = [];

  for (let index = 0; index < reversed.length; index++) {
    const character = reversed[index];
    const marks = collectTrailingMarks(index, reversed, markCodePoints);
    index += marks.length;
    if (!dropMarks) character.text += marks.join('');
    merged.push(character);
  }

  paragraph.reorderedCharacters = merged.reverse();
  reindex(paragraph.reorderedCharacters);
}

function collectTrailingMarks(startIndex, characters, markCodePoints) {
  const marks = [];
  for (let index = startIndex + 1; index < characters.length; index++) {
    if (!markCodePoints.has(characters[index].text.charCodeAt(0))) break;
    marks.push(characters[index].text);
  }
  return marks;
}

/** Collapses letter sequences such as lam + alef into a single glyph. */
function applyLigatures(paragraph) {
  const reversed = paragraph.reorderedCharacters.reverse();
  const collapsed = [];

  for (let index = 0; index < reversed.length; index++) {
    const character = reversed[index];
    const branch = ARABIC_LIGATURES[character.text[0]];

    if (branch) {
      const match = matchLigature(index, branch, reversed);
      if (match) {
        index += match.length;
        character.text = match.text;
      }
    }
    collapsed.push(character);
  }

  paragraph.reorderedCharacters = collapsed.reverse();
  reindex(paragraph.reorderedCharacters);
}

/** Walks the ligature trie; returns the glyph and how many characters it ate. */
function matchLigature(startIndex, trie, characters) {
  let consumed = 0;
  let branch = trie;

  for (let index = startIndex + 1; index < characters.length; index++) {
    const next = branch[characters[index].text[0]];
    if (!next) return false;
    consumed++;
    if (typeof next === 'string') return { text: next, length: consumed };
    branch = next;
  }

  return false;
}

/**
 * Marks the spans of joined Arabic letters.
 *
 * NOTE: preserved from the original, join-causing characters (tatweel, ZWJ)
 * terminate a run rather than extending it. That is not what UAX #9 prescribes,
 * but changing it would alter rendering, so it is left as-is.
 */
function findArabicRuns(paragraph) {
  const characters = paragraph.reorderedCharacters;
  const runs = [];
  let run;

  const closeRun = () => {
    runs.push(run);
    run = undefined;
  };

  const joiningOf = index => ARABIC_JOINING[characters[index].text.charCodeAt(0)];

  for (let index = 0; index < characters.length; index++) {
    const joining = joiningOf(index);
    const joins =
      joining &&
      [JoiningType.RightJoining, JoiningType.DualJoining].includes(joining.joiningType);

    if (joins) {
      if (run) run.endIndex = index + 1;
      else run = { startIndex: index, endIndex: index + 1 };

      const next = index + 1 < characters.length ? joiningOf(index + 1) : undefined;
      // A right-joining letter cannot connect onward, so the run ends here.
      if (!next || next.joiningType === JoiningType.RightJoining) closeRun();
    } else if (run) {
      closeRun();
    }
  }

  if (run) closeRun();
  paragraph.arabicTextRuns = runs;
}

/** Swaps each letter in a run for its isolated/initial/medial/final form. */
function applyPresentationForms(paragraph) {
  paragraph.arabicTextRuns.forEach(({ startIndex, endIndex }) => {
    const isSingleton = endIndex - startIndex === 1;

    for (let index = startIndex; index < endIndex; index++) {
      const character = paragraph.reorderedCharacters[index];
      const joining = ARABIC_JOINING[character.text.charCodeAt(0)];
      if (!joining) continue;

      let form;
      if (isSingleton) form = joining.isolated;
      else if (index === startIndex) form = joining.initial;
      else if (index === endIndex - 1) form = joining.final;
      else form = joining.median;

      if (form) character.text = String.fromCharCode(form) + character.text.substring(1);
    }
  });
}
