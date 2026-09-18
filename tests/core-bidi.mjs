/**
 * Persisted suite for `src/bidi.js` (4 importers, 630 lines).
 *
 * Bidirectional text resolution and Arabic shaping, approximately UAX #9. Input is graphemes in logical order;
 * output is the same graphemes in visual order, each tagged with its resolved embedding level, with Arabic
 * letters swapped for contextual presentation forms.
 *
 * The module exports **three** functions and hides thirty behind them, so almost everything here is asserted
 * through `resolveBidi`. That is the right level anyway: the intermediate types after W1-W7 or N1-N2 are not a
 * contract anybody depends on, whereas the visual order and the embedding levels are exactly what the renderer
 * consumes. Fixtures use real Hebrew and Arabic rather than synthetic class sequences, so a failure describes
 * something a user could see.
 *
 * Three findings drive the suite, all documented in their own sections below:
 *
 *  1. **A DEFECT in paragraph splitting.** A separator with no pending content before it fails to advance the
 *     grapheme cursor, so every later grapheme is read from the wrong index. Verified against the artifact.
 *  2. **The cache is keyed on `cacheKey`, not on the graphemes.** Two different inputs sharing a key get the
 *     first one's result, and the cached object is handed out by reference, so a caller can corrupt it for
 *     everyone.
 *  3. **`bidiClassOf` reads only `charCodeAt(0)`**, so an astral character is classified by its high surrogate
 *     — and every high surrogate lands in an L range. RTL characters above the BMP therefore resolve as L.
 *
 * Every expectation is transcribed from probed behaviour of this port. Where the port agrees with UAX #9 that
 * is noted, and where it deliberately does not (no P2/P3 paragraph-direction detection) that is noted too --
 * the module's own summary says "approximately" and this pins which approximations are in force.
 *
 * Run: node core-bidi.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { resolveBidi, clearBidiCache, bidiClassOf } from '../src/core/bidi.js';
import {
  BidiClass, DirectionOverride, JoiningType,
  EXPLICIT_FORMATTING_CLASSES, DIRECTIONAL_CLASSES, NEUTRAL_CLASSES,
} from '../src/core/bidiTypes.js';
import { BIDI_CLASS_RANGES, MAX_EMBEDDING_DEPTH } from '../src/data/bidiTables.js';

/** Splits a string into graphemes the way callers do. */
const graphemesOf = string => [...string];
/** Resolves with a fresh cache, so no test can be served a previous test's answer. */
const resolve = (string, forceRtl = false) => {
  clearBidiCache();
  return resolveBidi(graphemesOf(string), string, forceRtl);
};
/** Visual-order text. */
const visual = (string, forceRtl = false) => resolve(string, forceRtl).result.map(c => c.text).join('');
/** Resolved embedding levels, in visual order. */
const levels = (string, forceRtl = false) => resolve(string, forceRtl).result.map(c => c.level);
/** Code points of the visual result, for shaping assertions. */
const codePoints = (string, forceRtl = false) =>
  [...visual(string, forceRtl)].map(c => c.charCodeAt(0));

// Characters used throughout, named so the fixtures read.
const ALEF = '\u05d0';        // HEBREW LETTER ALEF, class R
const BET = '\u05d1';         // HEBREW LETTER BET, class R
const GIMEL = '\u05d2';       // HEBREW LETTER GIMEL, class R
const SHEVA = '\u05b0';       // HEBREW POINT SHEVA, class NSM
const ARABIC_ALEF = '\u0627'; // class AL
const ARABIC_BEH = '\u0628';  // class AL
const ARABIC_LAM = '\u0644';  // class AL
const FATHA = '\u064e';       // ARABIC FATHA, class NSM
const RLE = '\u202b';
const LRE = '\u202a';
const PDF = '\u202c';
const LRO = '\u202d';
const RLO = '\u202e';

// --- `bidiClassOf` ---------------------------------------------------------------------------------
{
  // The table is pairs of (exclusive upper bound, class), scanned ascending -- so the FIRST bound above the
  // code point wins. Both invariants are asserted, since a mis-sorted table would still return plausible
  // answers for most input.
  assert.strictEqual(BIDI_CLASS_RANGES.length % 2, 0, 'pairs, so an even length');
  for (let at = 2; at < BIDI_CLASS_RANGES.length; at += 2) {
    assert.ok(BIDI_CLASS_RANGES[at] > BIDI_CLASS_RANGES[at - 2],
      `bound at ${at} must exceed the previous one, or the scan short-circuits early`);
  }
}
/* ============================================================ src/bidiTypes.js
 *
 * `bidiTypes.js` (78 lines, 2 importers) is nominated to this file by the queue and it belongs here rather
 * than in one of its own: it is pure constants, so the only things worth asserting about it are that its
 * numbers are the artifact's and that its three class sets have the right members — and the second half of
 * that only means anything beside the resolver those sets drive. A file of constants compared against
 * nothing would be the emptiest kind of suite.
 *
 * ### The circularity these assertions exist to break
 * Every class assertion in this file was **the code under test used as its own oracle**, in the exact
 * documented form. `bidiClassOf` returns entries straight out of `BIDI_CLASS_RANGES`, and
 * `src/data/bidiTables.js` is a generated file whose first line is
 * `import { BidiClass, JoiningType } from '../bidiTypes.js'` — so its entries are `BidiClass.BN`,
 * `BidiClass.S` and so on, not literals. `assert.strictEqual(bidiClassOf('a'), BidiClass.L)` therefore
 * compares `BidiClass.L` with `BidiClass.L`. It holds for *every* renumbering of the enum: change `L` to 2
 * and both sides become 2 together.
 *
 * The module's own docstring names the property that leaves untested — "Numeric values match the bundle so
 * the generated lookup tables stay valid". Internal consistency is automatic, because the tables are
 * generated from the same enum; only literals can pin the external agreement with the artifact. So the
 * values are written out below as literals, transcribed from the bundle.
 */
{
  // UAX #9 table 4 order, as the bundle numbers it. Written as one snapshot rather than nineteen
  // assertions, so an added, removed or reordered member fails too.
  assert.deepStrictEqual({ ...BidiClass }, {
    L: 0,
    R: 1,
    EN: 2,
    AN: 3,
    ON: 4,
    B: 5,
    S: 6,
    AL: 7,
    WS: 8,
    CS: 9,
    ES: 10,
    ET: 11,
    NSM: 12,
    LRE: 13,
    RLE: 14,
    PDF: 15,
    LRO: 16,
    RLO: 17,
    BN: 18,
  });
  // FROZEN, and this is not decoration: the values index into a thousand-line generated table, and a
  // consumer that assigned to one would silently invalidate every lookup. ES modules are strict, so a
  // write to a frozen object throws rather than failing quietly.
  assert.throws(() => { BidiClass.L = 99; }, TypeError, 'BidiClass is frozen');
  assert.strictEqual(BidiClass.L, 0, 'and the write did not take');
  assert.strictEqual(Object.isFrozen(BidiClass), true);
}
{
  // The override state pushed by LRO/RLO. `Neutral` must be 0 because `push` seeds the stack with it and
  // the resolver tests `current.override !== DirectionOverride.Neutral` to decide whether an override is
  // in force; Ltr and Rtl must be distinct from it and from each other, since the resolver maps Rtl to R
  // and everything else to L.
  assert.deepStrictEqual({ ...DirectionOverride }, { Neutral: 0, Ltr: 1, Rtl: 2 });
  assert.throws(() => { DirectionOverride.Neutral = 9; }, TypeError);
  assert.strictEqual(Object.isFrozen(DirectionOverride), true);
}
{
  // Arabic joining classes. These match the `t` field of the shaping table, which is the same generated
  // file — so the same circularity applies and the same literals break it. Note there is no 0: the values
  // start at 1, which matters because the table's absent entries read as undefined rather than as a class.
  assert.deepStrictEqual({ ...JoiningType }, {
    RightJoining: 1,
    DualJoining: 2,
    JoinCausing: 3,
    NonJoining: 4,
    Transparent: 5,
  });
  assert.strictEqual(JoiningType.RightJoining !== 0 && JoiningType.DualJoining !== 0, true,
    'no class is 0, so an absent table entry cannot pass for one');
  assert.throws(() => { JoiningType.DualJoining = 9; }, TypeError);
  assert.strictEqual(Object.isFrozen(JoiningType), true);
}
{
  // THE THREE CLASS SETS, as ordered snapshots of literals. Order is not semantically load-bearing --
  // every use is `.includes` -- but a snapshot catches an added or removed member, which is, and the
  // membership of these three sets is the whole of what the resolver's rules X9, N1 and N2 read.
  //
  // The explicit formatting codes are the ones stripped before resolution: the four embedding/override
  // introducers, their pop, and BN.
  assert.deepStrictEqual([...EXPLICIT_FORMATTING_CLASSES], [18, 14, 13, 17, 16, 15]);
  assert.deepStrictEqual([...EXPLICIT_FORMATTING_CLASSES], [
    BidiClass.BN, BidiClass.RLE, BidiClass.LRE, BidiClass.RLO, BidiClass.LRO, BidiClass.PDF,
  ], 'and the same set named, so the literals above are legible');
  // NSM is deliberately NOT among them: a non-spacing mark takes the class of what it follows and so must
  // survive into resolution. Stated as an exclusion because adding it would look like tidying.
  assert.strictEqual(EXPLICIT_FORMATTING_CLASSES.includes(BidiClass.NSM), false);

  // The strong and numeric classes -- what rule N1 counts as having a direction. ON, WS, B and S are
  // excluded by construction: they are precisely the neutrals.
  assert.deepStrictEqual([...DIRECTIONAL_CLASSES], [1, 7, 2, 3, 0]);
  assert.deepStrictEqual([...DIRECTIONAL_CLASSES], [
    BidiClass.R, BidiClass.AL, BidiClass.EN, BidiClass.AN, BidiClass.L,
  ]);
  assert.strictEqual(DIRECTIONAL_CLASSES.includes(BidiClass.ON), false, 'ON carries no direction');

  // The neutrals, per N1/N2.
  assert.deepStrictEqual([...NEUTRAL_CLASSES], [5, 6, 8, 4]);
  assert.deepStrictEqual([...NEUTRAL_CLASSES], [
    BidiClass.B, BidiClass.S, BidiClass.WS, BidiClass.ON,
  ]);
  // THE TWO SETS ARE DISJOINT, which is the invariant that makes the rules well defined -- a class in both
  // would be resolved twice, by rules that disagree.
  for (const neutral of NEUTRAL_CLASSES) {
    assert.strictEqual(DIRECTIONAL_CLASSES.includes(neutral), false,
      `class ${neutral} cannot be both neutral and directional`);
  }
  // All three are frozen, for the same reason as the enums: they are module-level singletons that every
  // resolution reads.
  for (const [name, set] of [
    ['EXPLICIT_FORMATTING_CLASSES', EXPLICIT_FORMATTING_CLASSES],
    ['DIRECTIONAL_CLASSES', DIRECTIONAL_CLASSES],
    ['NEUTRAL_CLASSES', NEUTRAL_CLASSES],
  ]) {
    assert.strictEqual(Object.isFrozen(set), true, `${name} is frozen`);
    assert.throws(() => { set.push(99); }, TypeError, `${name} cannot be appended to`);
  }
}
{
  // AND THE TABLE AGREES WITH THE LITERALS. This is the assertion the circular ones were trying to be:
  // a representative character per class, checked against the NUMBER rather than against the enum member,
  // so the generated table and the enum are compared to a third thing instead of to each other.
  const byNumber = [
    ['a', 0, 'latin is L'],
    ['\u05d0', 1, 'hebrew is R'],
    ['1', 2, 'ascii digit is EN'],
    ['\u0663', 3, 'arabic-indic digit is AN'],
    ['(', 4, 'bracket is ON'],
    ['\n', 5, 'newline is B'],
    ['\t', 6, 'tab is S'],
    ['\u0627', 7, 'arabic letter is AL'],
    [' ', 8, 'space is WS'],
    ['\u060c', 9, 'arabic comma is CS'],
    ['+', 10, 'plus is ES'],
    ['$', 11, 'currency is ET'],
    ['\u0300', 12, 'combining grave is NSM'],
    ['\u202a', 13, 'LRE'],
    ['\u202b', 14, 'RLE'],
    ['\u202c', 15, 'PDF'],
    ['\u202d', 16, 'LRO'],
    ['\u202e', 17, 'RLO'],
    ['\u0000', 18, 'NUL is BN'],
  ];
  for (const [character, expected, why] of byNumber) {
    assert.strictEqual(bidiClassOf(character), expected, `${why} (${expected})`);
  }
  // Every one of the nineteen classes is covered above, so the snapshot and the table are compared
  // member for member rather than at a sample.
  assert.strictEqual(new Set(byNumber.map(([, value]) => value)).size, 19);
}

{
  const expectations = [
    ['a', BidiClass.L, 'latin lower'],
    ['A', BidiClass.L, 'latin upper'],
    ['1', BidiClass.EN, 'ascii digit is a European number'],
    ['\u0663', BidiClass.AN, 'arabic-indic digit is an Arabic number'],
    [ALEF, BidiClass.R, 'hebrew is plain R'],
    [ARABIC_ALEF, BidiClass.AL, 'arabic is AL, a distinct class from R'],
    [' ', BidiClass.WS, 'space'],
    ['\t', BidiClass.S, 'tab is a SEGMENT separator'],
    ['\n', BidiClass.B, 'newline is a PARAGRAPH separator'],
    ['(', BidiClass.ON, 'brackets are other-neutral'],
    ['!', BidiClass.ON],
    ['+', BidiClass.ES, 'plus separates European numbers'],
    ['$', BidiClass.ET, 'currency terminates them'],
    ['\u060c', BidiClass.CS, 'arabic comma is a common separator'],
    ['\u0300', BidiClass.NSM, 'combining grave is a non-spacing mark'],
    ['\u200e', BidiClass.L, 'LRM'],
    [LRE, BidiClass.LRE],
    [RLE, BidiClass.RLE],
    [PDF, BidiClass.PDF],
    [LRO, BidiClass.LRO],
    [RLO, BidiClass.RLO],
    ['\u0000', BidiClass.BN, 'NUL is boundary-neutral'],
  ];
  for (const [character, expected, why] of expectations) {
    assert.strictEqual(bidiClassOf(character), expected,
      `${JSON.stringify(character)} ${why || ''}`.trim());
  }
}
{
  // Unassigned code points come back as ON -- but via the TABLE, not via the trailing `return BidiClass.ON`.
  assert.strictEqual(bidiClassOf('\uffff'), BidiClass.ON, 'unassigned lands on ON');
  // DEAD CODE, recorded not asserted around: that trailing return is unreachable. The last bound is 1114109
  // (U+10FFFD) while `charCodeAt(0)` can never exceed 0xFFFF, so the loop always returns first. Removing the
  // fallback is an equivalent mutant, and no input distinguishes it. See GAPS.md.
  const lastBound = BIDI_CLASS_RANGES[BIDI_CLASS_RANGES.length - 2];
  assert.ok(lastBound > 0xffff, 'the final bound is above any possible charCodeAt(0), hence unreachable');
  assert.strictEqual(BIDI_CLASS_RANGES[BIDI_CLASS_RANGES.length - 1], BidiClass.ON,
    'and the last range already yields ON, so the fallback would be redundant even if reachable');
}
{
  // LIMITATION, pinned: only `charCodeAt(0)` is consulted. For an astral character that is the HIGH SURROGATE,
  // and every high surrogate (U+D800-U+DBFF) sits in an L range -- so RTL characters above the BMP resolve as
  // L and are laid out left-to-right.
  const cypriotA = '\u{10800}';       // CYPRIOT SYLLABLE A -- a genuinely RTL astral character
  assert.strictEqual(cypriotA.length, 2, 'a surrogate pair');
  assert.strictEqual(bidiClassOf(cypriotA), BidiClass.L, 'LIMITATION: RTL astral char classified as L');
  assert.strictEqual(bidiClassOf('\ud800'), BidiClass.L, 'because the lone high surrogate is L');
  // Same cause, benign direction: a bold-capital-A is also L, which happens to be correct.
  assert.strictEqual(bidiClassOf('\u{1D400}'), BidiClass.L);
  // A multi-code-unit grapheme is classified by its first character, which is what makes the above possible.
  assert.strictEqual(bidiClassOf(`${ALEF}a`), BidiClass.R, 'first character decides');
  assert.strictEqual(bidiClassOf(`a${ALEF}`), BidiClass.L);
}
{
  // `resolveBidi` maps types as `bidiClassOf(g) || BidiClass.L`. Since `BidiClass.L` is 0, that fallback is
  // INERT -- `0 || 0` is 0, and `bidiClassOf` always returns a number. Recorded rather than asserted around,
  // because no input distinguishes it.
  assert.strictEqual(BidiClass.L, 0, 'which is why the `|| BidiClass.L` guard cannot fire');
}

// --- The returned shape ----------------------------------------------------------------------------
{
  const resolved = resolve(`a${ALEF}`);
  assert.deepStrictEqual(Object.keys(resolved).sort(), ['characters', 'logicalOrder', 'result', 'types']);
  // `logicalOrder` is the caller's array, handed straight back.
  const graphemes = graphemesOf(`a${ALEF}`);
  clearBidiCache();
  const again = resolveBidi(graphemes, 'shape-identity', false);
  assert.strictEqual(again.logicalOrder, graphemes, 'the same array object, not a copy');
  // Each resolved character carries the fields the renderer reads.
  assert.deepStrictEqual(Object.keys(resolved.result[0]).sort(),
    ['embeddingLevel', 'index', 'level', 'text', 'type']);
}
{
  // `types` covers every ORIGINAL grapheme, including separators; `characters` excludes them; `result` puts a
  // fresh separator back between paragraphs. The three lengths differ, and each is load-bearing.
  const resolved = resolve('ab\ncd');
  assert.strictEqual(resolved.types.length, 5, 'one per input grapheme');
  assert.strictEqual(resolved.characters.length, 4, 'the separator is not a character');
  assert.strictEqual(resolved.result.length, 5, 'but is re-inserted for output');
  const separator = resolved.result.find(character => character.text === '\n');
  assert.deepStrictEqual(separator, { text: '\n', level: 0, type: BidiClass.B, index: 0 },
    'the re-inserted separator is a fresh object at level 0, not the original character');
}
{
  // `index` is reassigned per paragraph, so it is a within-paragraph position rather than a global one.
  assert.deepStrictEqual(resolve('ab\ncd').characters.map(character => character.index), [0, 1, 0, 1]);
}
{
  // Degenerate input is handled without throwing, and produces nothing.
  for (const empty of ['', '\n', '\n\n']) {
    const resolved = resolve(empty);
    assert.deepStrictEqual(resolved.result, [], `${JSON.stringify(empty)} yields no output`);
    assert.deepStrictEqual(resolved.characters, [], 'and no characters');
  }
}

// --- DEFECT: a separator with nothing pending desynchronises the grapheme cursor ------------------
// `splitIntoParagraphs` walks the type array accumulating `pending`, and on a `B` it flushes and then does
// `consumed++` to step over the separator. But that increment lives INSIDE the `pending.length > 0` branch, so
// a separator with nothing pending before it never advances the cursor -- while the separator itself has still
// been consumed from the type stream.
//
// Every later grapheme is then read from an index short by the number of such separators. The visible effects
// are that separator characters leak into the output as literal text, the real content shifts, and trailing
// graphemes are dropped off the end.
//
// Verified against the artifact at line 978 (`Yo`), where `n++` sits inside the same `else if (i.length > 0)`
// branch -- so this is transcribed, not a porting slip. Affected inputs are a LEADING separator and any run of
// CONSECUTIVE separators; a single interior separator is fine, which is why ordinary multi-line text works.
{
  // The healthy cases first, so the defect is bounded rather than sounding total.
  assert.strictEqual(visual('ab'), 'ab', 'no separators');
  assert.strictEqual(visual('ab\ncd'), 'ab\ncd', 'a single interior separator is correct');
  assert.strictEqual(visual('x\ny\nz'), 'x\ny\nz', 'several single interior separators are correct');
  assert.strictEqual(visual('ab\n'), 'ab', 'a trailing separator is correct -- it is simply dropped');
}
{
  // A LEADING separator: the content shifts by one and the last grapheme is lost.
  assert.strictEqual(visual('\nab'), '\na', 'DEFECT: should be "ab"');
  assert.strictEqual(visual('\nabc'), '\nab', 'DEFECT: should be "abc"');
  assert.strictEqual(visual('\n\nabc'), '\n\na', 'DEFECT: two leading separators shift by two');
  assert.strictEqual(visual('\n\n\nab'), '\n\n', 'DEFECT: the real content is gone entirely');
}
{
  // CONSECUTIVE separators mid-string: the second has nothing pending, so the same shift happens.
  assert.strictEqual(visual('a\n\nb'), 'a\n\n', 'DEFECT: should be "a\\nb"');
  assert.strictEqual(visual('ab\n\ncd'), 'ab\n\nc', 'DEFECT: should be "ab\\ncd"');
  assert.strictEqual(visual('\nab\ncd'), '\na\n\nc', 'DEFECT: leading and interior combined');
}
{
  // The shift is exactly one grapheme per offending separator, which pins the mechanism rather than the
  // symptom. `characters` shows it without the re-inserted separators confusing the picture.
  assert.strictEqual(resolve('\nabc').characters.map(c => c.text).join(''), '\nab',
    'the first character is the separator itself, read from index 0');
  assert.strictEqual(resolve('abc').characters.map(c => c.text).join(''), 'abc', 'contrast: no separator');
  // A separator run of length n drops n graphemes from the end.
  for (const [input, expected] of [['\nabcd', '\nabc'], ['\n\nabcd', '\n\nab'], ['\n\n\nabcd', '\n\n\na']]) {
    assert.strictEqual(resolve(input).characters.map(c => c.text).join(''), expected,
      `${JSON.stringify(input)} loses one grapheme per leading separator`);
  }
}

// --- The cache -------------------------------------------------------------------------------------
{
  // Keyed on `cacheKey` ALONE. Callers pass the original string, so this is normally sound -- but the
  // graphemes are not consulted, so a caller that reuses a key with different content silently gets the first
  // result. Pinned because it is the kind of thing a caller would never suspect.
  clearBidiCache();
  const first = resolveBidi(graphemesOf('abc'), 'SHARED-KEY', false);
  const second = resolveBidi(graphemesOf(`${ALEF}${BET}${GIMEL}`), 'SHARED-KEY', false);
  assert.strictEqual(second, first, 'the same object comes back');
  assert.strictEqual(second.result.map(c => c.text).join(''), 'abc',
    'so the Hebrew input resolves as the earlier latin one');
}
{
  // The forced and auto caches are SEPARATE maps, so one key can hold both directions at once. Without that,
  // a paragraph rendered both ways would collide.
  clearBidiCache();
  const auto = resolveBidi(graphemesOf(`ab${ALEF}`), 'BOTH', false);
  const forced = resolveBidi(graphemesOf(`ab${ALEF}`), 'BOTH', true);
  assert.notStrictEqual(auto, forced, 'two distinct entries');
  assert.deepStrictEqual(auto.result.map(c => c.level), [0, 0, 1], 'auto: latin at base level');
  assert.deepStrictEqual(forced.result.map(c => c.level), [1, 2, 2], 'forced: latin embedded above an RTL base');
  // And each is cached independently.
  assert.strictEqual(resolveBidi(graphemesOf(`ab${ALEF}`), 'BOTH', false), auto);
  assert.strictEqual(resolveBidi(graphemesOf(`ab${ALEF}`), 'BOTH', true), forced);
}
{
  // The cached value is handed out BY REFERENCE, with no copy on the way out, so a caller that mutates the
  // result corrupts it for every later caller. `clearBidiCache` is the only remedy.
  clearBidiCache();
  const original = resolveBidi(graphemesOf('xy'), 'MUTABLE', false);
  original.result[0].text = 'CLOBBERED';
  assert.strictEqual(resolveBidi(graphemesOf('xy'), 'MUTABLE', false).result[0].text, 'CLOBBERED',
    'the next caller sees the damage');
  clearBidiCache();
  assert.strictEqual(resolveBidi(graphemesOf('xy'), 'MUTABLE', false).result[0].text, 'x',
    'and only clearing the cache recovers');
}
{
  // `clearBidiCache` replaces both maps, so it clears forced and auto together.
  clearBidiCache();
  const before = resolveBidi(graphemesOf('z'), 'CLEARED', true);
  clearBidiCache();
  assert.notStrictEqual(resolveBidi(graphemesOf('z'), 'CLEARED', true), before, 'the forced map was cleared too');
}

// --- Reordering: the core of UAX #9 ----------------------------------------------------------------
{
  // Uniform runs. Latin stays put at level 0; Hebrew reverses at level 1.
  assert.strictEqual(visual('abc'), 'abc');
  assert.deepStrictEqual(levels('abc'), [0, 0, 0]);
  assert.strictEqual(visual(`${ALEF}${BET}${GIMEL}`), `${GIMEL}${BET}${ALEF}`, 'reversed');
  assert.deepStrictEqual(levels(`${ALEF}${BET}${GIMEL}`), [1, 1, 1]);
}
{
  // A mixed paragraph at an LTR base: the RTL run reverses in place, the latin around it does not.
  assert.strictEqual(visual(`ab${ALEF}${BET}cd`), `ab${BET}${ALEF}cd`);
  assert.deepStrictEqual(levels(`ab${ALEF}${BET}cd`), [0, 0, 1, 1, 0, 0],
    'odd levels for the RTL run, even for the rest');
}
{
  // `forceRtl` sets the paragraph level to 1, which flips the whole layout: the latin runs become level-2
  // embeddings and the paragraph reads right to left.
  assert.strictEqual(visual(`ab${ALEF}${BET}cd`, true), `cd${BET}${ALEF}ab`);
  assert.deepStrictEqual(levels(`ab${ALEF}${BET}cd`, true), [2, 2, 1, 1, 2, 2]);
  // NOTE, deliberate approximation: paragraph direction comes ONLY from `forceRtl`. There is no P2/P3 rule
  // deriving it from the first strong character, so a purely Hebrew paragraph still has base level 0.
  assert.deepStrictEqual(levels(`${ALEF}${BET}`), [1, 1], 'the run is RTL...');
  assert.deepStrictEqual(levels(`${ALEF}${BET}!`), [1, 1, 0],
    '...but the trailing neutral takes base level 0, which P2/P3 would have made 1');
}
{
  // Numbers. European digits beside an RTL run take an even level above it, so they read left to right inside
  // right-to-left text -- which is what makes "123" legible in a Hebrew sentence.
  assert.strictEqual(visual(`${ALEF}${BET} 123`), `123 ${BET}${ALEF}`);
  assert.deepStrictEqual(levels(`${ALEF}${BET} 123`), [2, 2, 2, 1, 1, 1],
    'the digits sit at level 2, the Hebrew at 1');
  // Arabic-indic digits after Arabic letters are AN, and stay at the odd level with the letters.
  assert.deepStrictEqual(levels(`${ARABIC_ALEF}${ARABIC_BEH} \u0663\u0664`), [2, 2, 1, 1, 1],
    'AN does not get its own even level the way EN does');
}
{
  // Neutrals between two runs of the same direction take that direction (N1); between runs of different
  // directions they take the paragraph direction (N2).
  assert.strictEqual(visual(`${ALEF} ${BET}`), `${BET} ${ALEF}`);
  assert.deepStrictEqual(levels(`${ALEF} ${BET}`), [1, 1, 1], 'N1: surrounded by R, so R');
  assert.deepStrictEqual(levels(`a ${ALEF}`), [0, 0, 1], 'N2: between L and R, so paragraph level');
}
{
  // A tab is a segment separator, not a paragraph one -- it must NOT split, and it participates in reordering.
  assert.strictEqual(visual('a\tb'), 'a\tb');
  assert.strictEqual(visual(`${ALEF}\t${BET}`), `${BET}\t${ALEF}`, 'reordered with the run around it');
  assert.strictEqual(resolve('a\tb').characters.length, 3, 'and it stays a character, unlike a newline');
}
{
  // European number separators and terminators bind to their number rather than acting as plain neutrals.
  for (const [input, expected] of [['1+2', [0, 0, 0]], ['1,2', [0, 0, 0]], ['$1', [0, 0]], ['1$', [0, 0]]]) {
    assert.deepStrictEqual(levels(input), expected, `${input} stays at base level in latin context`);
  }
  assert.deepStrictEqual(levels(`${ALEF}1+2`), [2, 2, 2, 1],
    'beside Hebrew the whole numeric expression lifts to level 2 together');
}
{
  // W7 with no strong type at all before the number: `resolveEuropeanNumbers` falls back to the PARAGRAPH
  // direction, and that is the one place `forceRtl` reaches the weak-type pass. In an auto paragraph the digit
  // becomes L; in a forced one it stays EN and is embedded above the RTL base.
  const auto = resolve('1');
  assert.strictEqual(auto.characters[0].type, BidiClass.L, 'auto: a leading digit resolves to L');
  assert.deepStrictEqual(auto.result.map(c => c.level), [0]);
  const forced = resolve('1', true);
  assert.strictEqual(forced.characters[0].type, BidiClass.EN, 'forced: it stays a European number');
  assert.deepStrictEqual(forced.result.map(c => c.level), [2], 'and sits at level 2 above the RTL base');
  // With a strong type before it, the paragraph direction is irrelevant -- the preceding character decides.
  assert.deepStrictEqual(resolve('a1').characters.map(c => c.type), [BidiClass.L, BidiClass.L],
    'preceded by L, so L');
  assert.deepStrictEqual(resolve('a1', true).characters.map(c => c.type), [BidiClass.L, BidiClass.L],
    'and forceRtl does not override that');
  assert.deepStrictEqual(resolve(`${ALEF}1`).characters.map(c => c.type), [BidiClass.R, BidiClass.EN],
    'preceded by R, so it stays EN in either mode');
  assert.deepStrictEqual(resolve(`${ALEF}1`, true).characters.map(c => c.type), [BidiClass.R, BidiClass.EN]);
}

// --- Mirroring -------------------------------------------------------------------------------------
{
  // Brackets are mirrored only where the resolved level is RTL, so latin text is untouched.
  assert.strictEqual(visual('a(b)'), 'a(b)', 'no mirroring at an even level');
  // In an RTL run the opening bracket becomes a closing one. The trailing bracket here resolves to level 0
  // (no P2/P3, see above) and so is left alone -- which is why both come out as ')'.
  assert.strictEqual(visual(`${ALEF}(${BET})`), `${BET})${ALEF})`);
  assert.deepStrictEqual(levels(`${ALEF}(${BET})`), [1, 1, 1, 0], 'the last bracket stayed at base level');
}

// --- Explicit formatting codes (X1-X9) ------------------------------------------------------------
{
  // The codes are REMOVED from the output -- they are instructions, not text.
  const resolved = resolve(`a${RLE}b${PDF}c`);
  assert.strictEqual(resolved.result.length, 3, 'five graphemes in, three out');
  assert.strictEqual(resolved.result.map(c => c.text).join('').replace(/[^abc]/g, ''), 'abc');
  assert.strictEqual(resolved.types.length, 5, 'though `types` still describes all five inputs');
}
{
  // RLE raises the embedding level for the enclosed text; PDF pops it.
  assert.deepStrictEqual(levels(`a${RLE}bc${PDF}d`), [0, 2, 2, 0],
    'the embedded latin sits at level 2 between two level-0 characters');
  // LRE inside Hebrew does the mirror image.
  assert.deepStrictEqual(levels(`${ALEF}${LRE}b${PDF}${BET}`), [1, 2, 1]);
}
{
  // An override forces the class of everything inside it regardless of the characters' own classes. RLO makes
  // a latin digit sequence lay out right to left.
  assert.strictEqual(visual(`${RLO}a1b${PDF}`), 'b1a', 'RLO reverses latin text');
  assert.deepStrictEqual(levels(`${RLO}a1b${PDF}`), [1, 1, 1]);
  assert.deepStrictEqual(levels(`a${LRO}bc${PDF}`), [0, 2, 2], 'LRO raises but keeps left-to-right');
}
{
  // Unterminated and stray codes are tolerated rather than throwing: an unclosed RLE simply runs to the end of
  // the paragraph, and a PDF with nothing to pop is ignored.
  assert.deepStrictEqual(levels(`a${RLE}bc`), [0, 2, 2], 'unterminated RLE');
  assert.strictEqual(visual(`ab${PDF}`), 'ab', 'stray PDF');
  assert.deepStrictEqual(levels(`ab${PDF}`), [0, 0]);
  assert.strictEqual(visual(`${LRO}ab`), 'ab', 'override with no pop');
}
{
  // The embedding depth is capped, so a pathological nesting cannot run the level counter away. 70 nested RLEs
  // saturate rather than producing level 141.
  assert.strictEqual(MAX_EMBEDDING_DEPTH, 63);
  const deep = `${RLE.repeat(70)}x${PDF.repeat(70)}`;
  assert.strictEqual(visual(deep), 'x', 'the codes are all consumed');
  assert.deepStrictEqual(levels(deep), [62], 'and the level saturated below the cap');
  assert.ok(levels(deep)[0] < MAX_EMBEDDING_DEPTH, 'never at or above MAX_EMBEDDING_DEPTH');
}
{
  // A paragraph made ENTIRELY of formatting codes is empty once X9 removes them, and the guard bails out
  // before it can contribute -- which also means it contributes no paragraph SEPARATOR. So an empty leading
  // paragraph does not produce a leading newline.
  assert.deepStrictEqual(resolve(`${RLE}${PDF}`).result, [], 'nothing but codes yields nothing');
  assert.deepStrictEqual(resolve(RLE).result, [], 'even unterminated');
  assert.strictEqual(visual(`${RLE}${PDF}\nab`), 'ab',
    'the empty first paragraph adds no separator, so no leading newline');
  // A TRAILING empty paragraph is different: the separator is pushed while handling the paragraph BEFORE it,
  // and only then does the empty one bail -- so a dangling newline is left behind.
  assert.strictEqual(visual(`ab\n${RLE}${PDF}`), 'ab\n', 'dangling separator from the empty trailing paragraph');
  assert.strictEqual(resolve(`ab\n${RLE}${PDF}`).result.length, 3);
  assert.strictEqual(resolve(`ab\n${RLE}${PDF}`).characters.length, 2, 'though it contributes no characters');
}

// --- Arabic shaping --------------------------------------------------------------------------------
{
  // A lone Arabic letter takes its isolated presentation form -- the code point changes, which is the whole
  // point of the shaping pass.
  assert.deepStrictEqual(codePoints(ARABIC_ALEF), [0xfe8d], 'alef isolated');
  assert.deepStrictEqual(codePoints(ARABIC_BEH), [0xfe8f], 'beh isolated');
}
{
  // Two joining letters take final and initial forms. Output is in VISUAL order, so the second letter of the
  // logical string appears first.
  assert.deepStrictEqual(codePoints(`${ARABIC_BEH}${ARABIC_BEH}`), [0xfe90, 0xfe91],
    'final form then initial form, reading right to left');
  // Three take final, medial, initial.
  assert.deepStrictEqual(codePoints(`${ARABIC_BEH}${ARABIC_BEH}${ARABIC_BEH}`), [0xfe90, 0xfe92, 0xfe91]);
}
{
  // Alef is right-joining: it connects to a preceding letter but not to a following one, so a following beh
  // cannot take a medial or initial form from it.
  assert.deepStrictEqual(codePoints(`${ARABIC_ALEF}${ARABIC_BEH}`), [0xfe8f, 0xfe8d],
    'beh stays isolated because alef does not join forwards');
  assert.deepStrictEqual(codePoints(`${ARABIC_BEH}${ARABIC_ALEF}`), [0xfe8e, 0xfe91],
    'but alef takes its final form after beh, which joins forwards');
}
{
  // The lam-alef LIGATURE collapses two graphemes into one, so the output is shorter than the input. That is
  // the only place this module changes the character count during shaping.
  const ligature = resolve(`${ARABIC_LAM}${ARABIC_ALEF}`);
  assert.strictEqual(ligature.result.length, 1, 'two letters, one glyph');
  assert.deepStrictEqual(codePoints(`${ARABIC_LAM}${ARABIC_ALEF}`), [0xfefb], 'isolated lam-alef');
  // In a real word the ligature appears in its final form and the rest shapes around it.
  const word = `${'\u0633'}${ARABIC_LAM}${ARABIC_ALEF}${'\u0645'}`;   // س ل ا م
  assert.strictEqual(resolve(word).result.length, 3, 'four letters, three glyphs');
  assert.deepStrictEqual(codePoints(word), [0xfee1, 0xfefc, 0xfeb3]);
}

// --- Combining marks -------------------------------------------------------------------------------
{
  // Hebrew points are ATTACHED to their base letter, collapsing two graphemes into one output character, so
  // the renderer positions the point with the letter rather than advancing past it.
  const pointed = resolve(`${ALEF}${SHEVA}`);
  assert.strictEqual(pointed.result.length, 1, 'letter and point become one');
  assert.strictEqual(pointed.result[0].text, `${ALEF}${SHEVA}`, 'and the text carries both');
  assert.deepStrictEqual(pointed.result.map(c => c.level), [1], 'at the letter\'s level');
}
{
  // Arabic diacritics are likewise attached, handled inside the shaping pass -- and the base letter is still
  // shaped, so the attachment and the presentation form both apply.
  const vowelled = resolve(`${ARABIC_BEH}${FATHA}`);
  assert.strictEqual(vowelled.result.length, 1, 'letter and fatha become one');
  assert.strictEqual(vowelled.result[0].text.charCodeAt(0), 0xfe8f, 'the base is still shaped to isolated beh');
}
{
  // LATIN combining marks are NOT attached -- `attachCombiningMarks` is called with `HEBREW_POINTS` only, and
  // Arabic diacritics are handled by the shaper. So a latin base plus a grave stays two output characters.
  // Pinned because it is an asymmetry a reader would not predict from the function's name.
  const accented = resolve('a\u0300');
  assert.strictEqual(accented.result.length, 2, 'not attached, unlike the Hebrew and Arabic cases');
  assert.deepStrictEqual(accented.result.map(c => c.text), ['a', '\u0300']);
  // A leading mark with no base likewise passes through as its own character rather than being dropped.
  assert.strictEqual(resolve('\u0300a').result.length, 2);
}

console.log('MODULE: all assertions passed');
