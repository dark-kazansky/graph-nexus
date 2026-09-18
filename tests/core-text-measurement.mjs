/**
 * Persisted suite for `src/textMeasurement.js` — 25 importers, and no dedicated coverage before this.
 *
 * The queue gave this module to `component-builder.mjs`, which imports exactly three of its members —
 * `getBrowserFontState`, `setMinimumFontChecked`, `setBrowserMinimumFontSize` — because the component
 * builder probes the browser's minimum font size at start-up. Nothing there measures any text.
 * `core-auto-fit-font-size.mjs` uses `measureText` for real, but as a *ruler*: its assertions are about
 * the font-size search, and its harness is built so the ruler is predictable, not so it is checked.
 * So this is a dedicated file.
 *
 * The DOM and the canvas are doubled rather than mocked away, so that the things this module actually
 * decides are observable:
 *
 *  - **the cache key.** `${text}${!!bold}${family}` — text, boldness and family, and NOT the size and
 *    NOT the context. That is deliberate: measurement happens at REFERENCE_FONT_SIZE and is scaled
 *    afterwards. It is also a hazard, and both halves are pinned: size 13 and size 26 share an entry
 *    (so a stale entry cannot be size-specific), while two different contexts also share one (so one
 *    canvas's metrics leak into another's). The key is unseparated, so `('ab', true, 'x')` and
 *    `('a', false, 'bx')` are asserted not to collide — they would under a weaker concatenation.
 *  - **`applyFont`'s redundant-write guard**, which is a four-way comparison including the context.
 *    Recorded as an ordered log of every write, because a bucketed count cannot see a missing one.
 *  - **the fallback when the browser reports nothing.** `probeLineHeight` returns `fontSize` when
 *    `offsetHeight` is 0, via `|| fontSize` — so a zero-height probe does not collapse the label.
 *  - **both wrap loops' boundaries.** `wrapTextGreedy` compares with `<`, not `<=`, so a word that
 *    exactly fills the line does not get a companion; `wrapTextByEstimate` walks left and right from a
 *    proportional guess and its exit condition has two halves.
 *  - **`fitFontSizeToDiagonal`'s halving**, and that it measures with `measureHeightFromDom` on.
 *
 * `clearTextMeasurementCaches` is called between fixtures throughout, because the cache does not key on
 * the context and one fixture's widths would otherwise be another's.
 *
 * Run: node tests/core-text-measurement.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/* ============================================================= the DOM double */
/**
 * A span whose `offsetHeight` the test controls, and which records every style write and every
 * attach/detach in one ordered log — the probe's *sequence* is what matters (attach, set content,
 * read, clear), not just that it happened.
 */
const dom = {
  log: [],
  /** offsetHeight the span reports; a function so a fixture can vary it by content. */
  heightFor: () => 200,
  /** what getComputedStyle reports for `content` on ::before. */
  beforeContent: '"\uf015"',
  /** what getComputedStyle reports for `direction`. */
  direction: 'ltr',
  elementsById: {},
};

const span = {
  style: {},
  className: '',
  parentNode: null,
  _text: '',
  get innerText() { return this._text; },
  set innerText(value) { this._text = value; dom.log.push(['innerText', value]); },
  get offsetHeight() {
    dom.log.push(['offsetHeight', this._text, this.style.fontFamily]);
    return dom.heightFor(this._text, this.style.fontFamily);
  },
};

const body = {
  id: '',
  appendChild: (child) => { dom.log.push(['body.appendChild']); child.parentNode = body; },
  removeChild: (child) => { dom.log.push(['body.removeChild']); child.parentNode = null; },
};

let createdSpans = 0;
globalThis.document = {
  createElement: (tag) => { createdSpans++; dom.log.push(['createElement', tag]); return span; },
  body,
  getElementById: (id) => dom.elementsById[id],
};
globalThis.window = {
  getComputedStyle: (element, pseudo) => {
    dom.log.push(['getComputedStyle', pseudo ?? null, element.className]);
    return {
      getPropertyValue: (property) => {
        dom.log.push(['getPropertyValue', property]);
        return dom.beforeContent;
      },
      direction: dom.direction,
    };
  },
};

const {
  DEFAULT_FONT_SIZE, REFERENCE_FONT_SIZE, FALLBACK_FONT_FAMILY,
  setBrowserMinimumFontSize, setMinimumFontChecked, getBrowserFontState,
  clearAppliedFont, clearTextMeasurementCaches,
  applyFont, primaryFontFamily, resolveIconCodePoint,
  measureText, fitFontSizeToDiagonal,
  wrapTextByEstimate, wrapTextGreedy,
  isContainerRtl, forgetContainerDirection,
} = await import('../src/chart/textMeasurement.js');

/**
 * One unit of width per character at the reference size, and the font string is HONOURED — bold counts
 * half again and a family called `wide` counts double — so the bold and family arguments are
 * observable. A font-blind stub makes them invisible.
 */
const widthFactor = (font) => (font.includes(' bold ') ? 1.5 : 1) * (font.includes('wide') ? 2 : 1);
function makeContext(options = {}) {
  return {
    tag: options.tag ?? 'ctx',
    webgl: options.webgl,
    fontString: '',
    writes: [],
    measured: [],
    baseline: undefined,
    measureText(text) {
      this.measured.push([text, this.fontString]);
      return { width: [...text].length * widthFactor(this.fontString) };
    },
    set font(value) { this.fontString = value; this.writes.push(value); },
    get font() { return this.fontString; },
    set textBaseline(value) { this.baseline = value; },
    get textBaseline() { return this.baseline; },
  };
}
const fresh = () => { clearTextMeasurementCaches(); clearAppliedFont(); dom.log.length = 0; };

/* ============================================ the state as the module is loaded */
{
  // Asserted FIRST, before any setter runs, because these are the values every chart starts from: a
  // minimum of 1 (i.e. no minimum in practice) and "not yet probed". A suite that sets them before
  // looking cannot see them at all.
  assert.deepStrictEqual(getBrowserFontState(),
    { browserMinimumFontSize: 1, minimumFontChecked: false },
    'the initial state is a 1px minimum, unchecked');
}
{
  // And the probe element is a SPAN, created lazily on the first probe. Asserted here, at the one
  // moment the creation is observable, since the span is then reused for the rest of the process.
  dom.log.length = 0;
  measureText(makeContext(), 'x', 26, false, 'Arial');
  assert.deepStrictEqual(dom.log[0], ['createElement', 'span'],
    'a span, not a div -- an inline element so offsetHeight is the line box');
  clearTextMeasurementCaches();
}

/* ================================================================= constants */
{
  assert.strictEqual(DEFAULT_FONT_SIZE, 14, 'the size a non-finite request falls back to');
  assert.strictEqual(REFERENCE_FONT_SIZE, 26, 'and the size everything is MEASURED at');
  assert.strictEqual(FALLBACK_FONT_FAMILY, 'sans-serif');
  assert.notStrictEqual(DEFAULT_FONT_SIZE, REFERENCE_FONT_SIZE,
    'the two are different numbers, so the scale is not accidentally 1');
}

/* ========================================================= browser font state */
{
  // A plain mutable record with a copying getter, so a caller cannot write through it.
  setBrowserMinimumFontSize(1);
  setMinimumFontChecked(false);
  assert.deepStrictEqual(getBrowserFontState(),
    { browserMinimumFontSize: 1, minimumFontChecked: false });
  assert.deepStrictEqual(Object.keys(getBrowserFontState()),
    ['browserMinimumFontSize', 'minimumFontChecked']);

  setBrowserMinimumFontSize(6);
  setMinimumFontChecked(true);
  assert.deepStrictEqual(getBrowserFontState(),
    { browserMinimumFontSize: 6, minimumFontChecked: true });

  const snapshot = getBrowserFontState();
  assert.notStrictEqual(snapshot, getBrowserFontState(), 'a fresh object each time');
  snapshot.browserMinimumFontSize = 99;
  assert.strictEqual(getBrowserFontState().browserMinimumFontSize, 6,
    'so writing to the snapshot does not reach the module');

  // The two setters are independent: neither one touches the other's field.
  setBrowserMinimumFontSize(3);
  assert.strictEqual(getBrowserFontState().minimumFontChecked, true);
  setMinimumFontChecked(false);
  assert.strictEqual(getBrowserFontState().browserMinimumFontSize, 3);
  setBrowserMinimumFontSize(1);
  setMinimumFontChecked(true);
}

/* ================================================================== applyFont */
{
  fresh();
  const context = makeContext();
  applyFont(context, 12, false, 'Arial');
  assert.deepStrictEqual(context.writes, ['normal normal 12px Arial, sans-serif'],
    'the shorthand is "normal <weight> <size>px <family>, sans-serif"');
  assert.strictEqual(context.baseline, 'bottom', 'and the baseline is set to bottom, every time');

  applyFont(context, 12, true, 'Arial');
  assert.deepStrictEqual(context.writes.at(-1), 'normal bold 12px Arial, sans-serif',
    'bold replaces the SECOND normal, not the first');
  assert.strictEqual(context.writes.length, 2);

  // The fallback family is appended even when it IS the family, so the string is doubled.
  applyFont(context, 12, false, undefined);
  assert.deepStrictEqual(context.writes.at(-1), 'normal normal 12px sans-serif, sans-serif',
    'DEFECT, transcribed: a missing family gives "sans-serif, sans-serif"');
  applyFont(context, 12, false, '');
  assert.strictEqual(context.writes.length, 3, 'and an empty family is the same state, so no write');

  // The family goes through quoteIfNeeded: a family with a space is quoted.
  applyFont(context, 12, false, 'Times New Roman');
  assert.deepStrictEqual(context.writes.at(-1), "normal normal 12px 'Times New Roman', sans-serif");
}
{
  fresh();
  const context = makeContext();
  // The guard is a four-way comparison. Each of the four fields, changed alone, must force a write.
  applyFont(context, 12, false, 'Arial');
  assert.strictEqual(context.writes.length, 1);
  applyFont(context, 12, false, 'Arial');
  assert.strictEqual(context.writes.length, 1, 'an identical call writes nothing');
  applyFont(context, 13, false, 'Arial');
  assert.strictEqual(context.writes.length, 2, 'a changed SIZE writes');
  applyFont(context, 13, true, 'Arial');
  assert.strictEqual(context.writes.length, 3, 'a changed BOLD writes');
  applyFont(context, 13, true, 'Courier');
  assert.strictEqual(context.writes.length, 4, 'a changed FAMILY writes');

  const other = makeContext({ tag: 'other' });
  applyFont(other, 13, true, 'Courier');
  assert.strictEqual(other.writes.length, 1,
    'and a changed CONTEXT writes, even though everything else agrees');
  applyFont(context, 13, true, 'Courier');
  assert.strictEqual(context.writes.length, 5,
    'the record holds ONE context, so going back to the first writes again');

  // Boldness is normalised with !!, so two different truthy flags are the same state.
  fresh();
  const third = makeContext();
  applyFont(third, 12, 1, 'Arial');
  applyFont(third, 12, 'yes', 'Arial');
  assert.deepStrictEqual(third.writes, ['normal bold 12px Arial, sans-serif'],
    'truthy values collapse to one bold state');
  applyFont(third, 12, 0, 'Arial');
  assert.strictEqual(third.writes.length, 2, 'while a falsy one is a different state');
  applyFont(third, 12, null, 'Arial');
  assert.strictEqual(third.writes.length, 2, 'and all falsy values agree');

  // clearAppliedFont forgets the record, so the next identical call writes again.
  clearAppliedFont();
  applyFont(third, 12, null, 'Arial');
  assert.strictEqual(third.writes.length, 3);
}
{
  assert.strictEqual(primaryFontFamily('Arial, sans-serif'), 'Arial');
  assert.strictEqual(primaryFontFamily('Arial'), 'Arial', 'a single family is itself');
  assert.strictEqual(primaryFontFamily('a,b,c'), 'a', 'the FIRST, not the last');
  assert.strictEqual(primaryFontFamily(''), '', 'the empty string splits to one empty entry');
  assert.strictEqual(primaryFontFamily(undefined), undefined, 'a non-string is undefined, not a throw');
  assert.strictEqual(primaryFontFamily(null), undefined);
  assert.strictEqual(primaryFontFamily(12), undefined);
  assert.strictEqual(primaryFontFamily(['Arial']), undefined, 'including an array');
  // No trimming: the space after a comma survives, which is why callers pass the first entry.
  assert.strictEqual(primaryFontFamily(' Arial , serif'), ' Arial ');
}

/* ============================================================= the probe span */
{
  fresh();
  const context = makeContext();
  measureText(context, 'ab', 26, false, 'Arial');
  const spansBefore = createdSpans;
  assert.strictEqual(spansBefore, 1, 'still exactly one span');
  fresh();
  measureText(context, 'cd', 26, false, 'Courier');
  resolveIconCodePoint('.fa-home');
  assert.strictEqual(createdSpans, spansBefore, 'and reused thereafter, by both callers');

  // The probe sequence for a line height: attach, set the family and text, read the height, clear.
  fresh();
  measureText(context, 'ab', 26, false, 'Georgia');
  const probe = dom.log.filter(([event]) => event !== 'createElement');
  assert.deepStrictEqual(probe, [
    ['body.appendChild'],
    ['innerText', '|M'],
    ['offsetHeight', '|M', 'Georgia'],
    ['innerText', ''],
  ], 'the generic line height is probed with "|M", not with the caller\'s text, and cleared after');
  assert.strictEqual(span.style.fontFamily, '', 'and the family is cleared too, so it cannot leak');
}
{
  // The span is positioned off-screen and hidden, with line-height normal and nowrap — every one of
  // these is what makes the measurement meaningful rather than layout-dependent.
  assert.strictEqual(span.style.position, 'absolute');
  assert.strictEqual(span.style.left, '-10000px');
  assert.strictEqual(span.style.top, '-10000px');
  assert.strictEqual(span.style.visibility, 'hidden');
  assert.strictEqual(span.style.lineHeight, 'normal', 'so the browser reports its own line height');
  assert.strictEqual(span.style.fontSize, '200px', 'PROBE_FONT_SIZE, for resolution');
  assert.strictEqual(span.style.whiteSpace, 'nowrap', 'so a long string stays on one line');
  assert.strictEqual(span.style.margin, '0');
  assert.strictEqual(span.style.padding, '0');
  assert.strictEqual(span.style.display, 'block');
  assert.strictEqual(span.style.letterSpacing, '0');
  assert.strictEqual(span.style.fontStyle, 'normal');
  assert.strictEqual(span.style.fontVariant, 'normal');
  assert.strictEqual(span.style.width, 'auto');
  assert.strictEqual(span.style.height, 'auto');
}
{
  // The height is (offsetHeight / 200) * fontSize, so 200 at the probe size means scale 1.
  fresh();
  const context = makeContext();
  dom.heightFor = () => 200;
  assert.strictEqual(measureText(context, 'ab', 26, false, 'f').height, 26);
  fresh();
  dom.heightFor = () => 400;
  assert.strictEqual(measureText(context, 'ab', 26, false, 'f').height, 52,
    'double the probe height is double the line height');
  fresh();
  dom.heightFor = () => 100;
  assert.strictEqual(measureText(context, 'ab', 26, false, 'f').height, 13);
  fresh();
  dom.heightFor = () => 300;
  assert.strictEqual(measureText(context, 'ab', 13, false, 'f').height, 20,
    'and it scales by the requested size too: round(39 * 13/26) is round(19.5), which is 20');
  // A ZERO offsetHeight falls back to the font size rather than collapsing the label to nothing.
  fresh();
  dom.heightFor = () => 0;
  assert.strictEqual(measureText(context, 'ab', 26, false, 'f').height, 26,
    'the `|| fontSize` fallback, and it is the REFERENCE size before scaling');
  fresh();
  assert.strictEqual(measureText(context, 'ab', 13, false, 'f').height, 13,
    'so a zero-height probe still gives a scaled height');
  dom.heightFor = () => 200;
  fresh();
}

/* ================================================================ measureText */
{
  fresh();
  const context = makeContext();
  assert.deepStrictEqual(measureText(context, 'abc', 26, false, 'f'), { width: 3, height: 26 },
    'one unit per character at the reference size');
  fresh();
  assert.deepStrictEqual(measureText(context, 'abc', 52, false, 'f'), { width: 6, height: 52 },
    'and it scales linearly');
  fresh();
  assert.deepStrictEqual(measureText(context, 'abc', 13, false, 'f'), { width: 2, height: 13 },
    'rounded to whole pixels: 3 * 0.5 is 1.5, which rounds to 2');
  fresh();
  // The measurement itself happens at REFERENCE_FONT_SIZE, whatever was asked for. A fresh context,
  // because `measured` accumulates across a block while `fresh()` only clears the module's caches.
  const atReference = makeContext();
  measureText(atReference, 'abc', 13, false, 'Arial');
  assert.deepStrictEqual(atReference.measured, [['abc', 'normal normal 26px Arial, sans-serif']],
    'measured at 26, not at 13');
}
{
  fresh();
  const context = makeContext();
  // A non-finite size falls back to DEFAULT_FONT_SIZE for the SCALE only.
  assert.deepStrictEqual(measureText(context, 'abcdefghijklm', undefined, false, 'f'),
    { width: 7, height: 14 }, '13 chars at 14/26: width 7, height 14');
  fresh();
  assert.deepStrictEqual(measureText(context, 'abcdefghijklm', NaN, false, 'f'),
    { width: 7, height: 14 });
  fresh();
  assert.deepStrictEqual(measureText(context, 'abcdefghijklm', Infinity, false, 'f'),
    { width: 7, height: 14 }, 'Infinity is not finite either');
  fresh();
  assert.deepStrictEqual(measureText(context, 'abcdefghijklm', '26', false, 'f'),
    { width: 7, height: 14 }, 'and a numeric STRING is not finite, so it also falls back');
  fresh();
  assert.deepStrictEqual(measureText(context, 'abcdefghijklm', 0, false, 'f'),
    { width: 0, height: 0 }, 'while 0 IS finite and gives a zero-sized box');
}
{
  fresh();
  const context = makeContext();
  // Bold and family reach the canvas, and change the measurement.
  assert.strictEqual(measureText(context, 'abcd', 26, false, 'Arial').width, 4);
  fresh();
  assert.strictEqual(measureText(context, 'abcd', 26, true, 'Arial').width, 6, 'bold is 1.5x here');
  fresh();
  assert.strictEqual(measureText(context, 'abcd', 26, false, 'wide').width, 8);
  fresh();
  assert.strictEqual(measureText(context, 'abcd', 26, true, 'wide').width, 12, 'and they compose');
  // A missing family measures under the FALLBACK, and keys under it too.
  fresh();
  assert.strictEqual(measureText(context, 'abcd', 26, false, undefined).width, 4);
  assert.deepStrictEqual(context.measured.at(-1)[1], 'normal normal 26px sans-serif, sans-serif');
}
{
  fresh();
  const context = makeContext();
  // THE CACHE KEY. Not the size: 13 and 26 share an entry, so a size cannot invalidate one.
  measureText(context, 'abcd', 26, false, 'Arial');
  assert.strictEqual(context.measured.length, 1);
  measureText(context, 'abcd', 13, false, 'Arial');
  assert.strictEqual(context.measured.length, 1, 'a second SIZE is a cache hit');
  assert.deepStrictEqual(measureText(context, 'abcd', 13, false, 'Arial'), { width: 2, height: 13 },
    'and the hit is still scaled correctly');

  // Not the context either: a different canvas gets the first canvas's metrics.
  const wideContext = makeContext({ tag: 'wide' });
  assert.deepStrictEqual(measureText(wideContext, 'abcd', 26, false, 'Arial'),
    { width: 4, height: 26 });
  assert.deepStrictEqual(wideContext.measured, [],
    'DEFECT, transcribed: the key omits the context, so a second canvas is never measured at all');

  // But bold and family ARE in the key.
  measureText(context, 'abcd', 26, true, 'Arial');
  assert.strictEqual(context.measured.length, 2, 'bold is a different entry');
  measureText(context, 'abcd', 26, false, 'Courier');
  assert.strictEqual(context.measured.length, 3, 'and so is the family');
  measureText(context, 'abcde', 26, false, 'Arial');
  assert.strictEqual(context.measured.length, 4, 'and the text');

  // Boldness is normalised with !! before it goes INTO the key, so two different truthy flags share
  // one entry rather than measuring twice.
  fresh();
  const boldKey = makeContext();
  measureText(boldKey, 'abc', 26, 1, 'Arial');
  measureText(boldKey, 'abc', 26, 'yes', 'Arial');
  measureText(boldKey, 'abc', 26, true, 'Arial');
  assert.strictEqual(boldKey.measured.length, 1, 'three truthy flags, one measurement');
  measureText(boldKey, 'abc', 26, 0, 'Arial');
  measureText(boldKey, 'abc', 26, null, 'Arial');
  assert.strictEqual(boldKey.measured.length, 2, 'and all the falsy ones share the other entry');
}
{
  fresh();
  const context = makeContext();
  // The key is `${text}${!!bold}${family}` with no separator, so these three pairs are the ones that
  // would collide under a weaker concatenation. Each must get its own entry and its own width.
  assert.strictEqual(measureText(context, 'abtrue', false, false, 'x').width, 3,
    'text "abtrue", not bold, family "x" -- 6 chars at 14/26 rounds to 3');
  assert.strictEqual(measureText(context, 'ab', true, true, 'x').width, 2,
    'text "ab", bold, family "x" -- key "abtruex", a DIFFERENT entry: 2 chars bold at 14/26 is 1.6');
  assert.strictEqual(measureText(context, 'abtruex', 26, false, '').width, 7);
  assert.strictEqual(measureText(context, 'abtrue', 26, false, 'x').width, 6,
    'and the first entry is unchanged, so nothing was overwritten');
  assert.strictEqual(context.measured.length, 3,
    'three distinct keys and three measurements: the fourth call is a hit on the first');
}
{
  fresh();
  const context = makeContext();
  // measureHeightFromDom probes the CALLER'S string instead of the family's generic "|M".
  dom.heightFor = (text) => (text === '|M' ? 200 : 100);
  assert.strictEqual(measureText(context, 'abc', 26, false, 'f').height, 26, 'the generic height');
  fresh();
  assert.strictEqual(measureText(context, 'abc', 26, false, 'f', true).height, 13,
    'and the per-string height when asked');
  const probed = dom.log.filter(([event]) => event === 'innerText').map(([, value]) => value);
  assert.deepStrictEqual(probed, ['|M', '', 'abc', ''],
    'the family probe still runs first, then the string probe -- both, in that order');
  dom.heightFor = () => 200;
  fresh();
}
{
  fresh();
  // The line-height probe is per FAMILY and is cached separately from the size cache, so a second text
  // in the same family does not re-probe, while a second family does.
  const context = makeContext();
  measureText(context, 'a', 26, false, 'Georgia');
  const probesFor = () => dom.log.filter(([e, , family]) => e === 'offsetHeight' && family === 'Georgia').length;
  assert.strictEqual(probesFor(), 1);
  measureText(context, 'b', 26, false, 'Georgia');
  assert.strictEqual(probesFor(), 1, 'a second text in the same family reuses the line height');
  measureText(context, 'a', 26, false, 'Courier');
  assert.strictEqual(
    dom.log.filter(([e, , f]) => e === 'offsetHeight' && f === 'Courier').length, 1,
    'while a new family is probed');
  // The family cache keys on the RESOLVED family, so undefined and '' share the fallback's entry.
  measureText(context, 'a', 26, false, undefined);
  const fallbackProbes = () =>
    dom.log.filter(([e, , f]) => e === 'offsetHeight' && f === 'sans-serif').length;
  assert.strictEqual(fallbackProbes(), 1);
  measureText(context, 'b', 26, false, '');
  assert.strictEqual(fallbackProbes(), 1, 'an empty family resolves to the same fallback entry');
  // clearTextMeasurementCaches empties BOTH the size cache and the line-height cache.
  clearTextMeasurementCaches();
  measureText(context, 'a', 26, false, 'Georgia');
  assert.strictEqual(probesFor(), 2, 'so the family is probed again');
}

/* ============================================================== the WebGL path */
{
  fresh();
  // On the WebGL path the width is a SUM of per-grapheme widths, because the renderer draws glyph by
  // glyph. For an all-Latin string that is the same number, so the observable difference is the CALL
  // pattern: one call per grapheme rather than one for the string.
  const context = makeContext({ webgl: true });
  assert.strictEqual(measureText(context, 'abc', 26, false, 'f').width, 3);
  assert.deepStrictEqual(context.measured.map(([text]) => text), ['a', 'b', 'c'],
    'measured one grapheme at a time, in order');

  fresh();
  const flat = makeContext();
  assert.strictEqual(measureText(flat, 'abc', 26, false, 'f').width, 3);
  assert.deepStrictEqual(flat.measured.map(([text]) => text), ['abc'],
    'while the canvas2d path measures the whole string once');

  // Graphemes, not code units: a surrogate pair is ONE measurement, and a combining mark joins.
  fresh();
  const astral = makeContext({ webgl: true });
  measureText(astral, 'a\u{1F600}b', 26, false, 'f');
  assert.deepStrictEqual(astral.measured.map(([text]) => text), ['a', '\u{1F600}', 'b'],
    'the emoji is one grapheme, not two code units');
  fresh();
  const combining = makeContext({ webgl: true });
  measureText(combining, 'e\u0301x', 26, false, 'f');
  assert.deepStrictEqual(combining.measured.map(([text]) => text), ['e\u0301', 'x'],
    'and a combining acute joins its base');
}
{
  fresh();
  // Arabic on the WebGL path: the height is floored to REFERENCE_FONT_SIZE * 11/14, and the run is
  // measured in visual order with the Arabic segments at that reduced size.
  const context = makeContext({ webgl: true });
  const result = measureText(context, '\u0627\u0644\u0639', 26, false, 'f');
  assert.strictEqual(result.height, Math.floor(26 * (11 / 14)), 'i.e. 20, not 26');
  assert.strictEqual(result.height, 20);
  // Every measurement was taken at the reduced size, because every grapheme is Arabic.
  assert.ok(context.measured.length > 0);
  for (const [, font] of context.measured) {
    assert.ok(font.includes('20px'), `an Arabic grapheme is measured at 20px, got ${font}`);
  }

  // A MIXED string switches size per grapheme, and the Latin part stays at 26.
  fresh();
  const mixed = makeContext({ webgl: true });
  measureText(mixed, 'a\u0627b', 26, false, 'f');
  const sizes = mixed.measured.map(([text, font]) => [text, font.match(/(\d+)px/)[1]]);
  assert.deepStrictEqual(new Set(sizes.map(([, size]) => size)), new Set(['26', '20']),
    'both sizes are used');
  assert.deepStrictEqual(sizes.find(([text]) => text === 'a'), ['a', '26']);
  assert.deepStrictEqual(sizes.find(([text]) => text === 'b'), ['b', '26']);
  // The Arabic grapheme reaches the canvas as its SHAPED presentation form, U+FE8D rather than the
  // U+0627 that went in — the run is measured after bidi resolution, not before.
  assert.deepStrictEqual(sizes.find(([, size]) => size === '20'), ['\ufe8d', '20']);
  assert.strictEqual(sizes.length, 3, 'three graphemes, three measurements');

  // The width is a SUM over the visual run and is seeded at 0, so it is exactly the character count
  // here -- a seed of 1 would make every Arabic label one pixel wider.
  fresh();
  const arabicWidth = makeContext({ webgl: true });
  assert.deepStrictEqual(measureText(arabicWidth, '\u0627\u0644\u0639', 26, false, 'f'),
    { width: 3, height: 20 }, 'three graphemes, three units, no off-by-one from the reduce seed');

  // And the ORDER is the resolved VISUAL order, with the Arabic run reversed relative to input and
  // the Latin runs left where they were. This is the only assertion that can see the base-direction
  // argument, since a sum over the same characters is order-independent.
  fresh();
  const ordered = makeContext({ webgl: true });
  assert.deepStrictEqual(measureText(ordered, 'ab\u0627\u0644cd', 26, false, 'f'),
    { width: 6, height: 20 });
  assert.deepStrictEqual(ordered.measured.map(([text]) => text),
    ['a', 'b', '\ufedd', '\ufe8d', 'c', 'd'],
    'an LTR base direction: the Arabic pair is measured right-to-left, the Latin runs left-to-right');

  // A non-Arabic string on the WebGL path keeps the generic line height, un-floored.
  fresh();
  const latin = makeContext({ webgl: true });
  assert.strictEqual(measureText(latin, 'abc', 26, false, 'f').height, 26);
}

/* =================================================== resolveIconCodePoint */
{
  fresh();
  // A number passes straight through, and only an INTEGER does.
  assert.strictEqual(resolveIconCodePoint(0xf015), 0xf015);
  assert.strictEqual(resolveIconCodePoint(0), 0, 'including zero');
  assert.deepStrictEqual(dom.log, [], 'and nothing touches the DOM');

  // A non-integer number is NOT passed through — it falls into the string branch and throws, because
  // `.replace` is not a number method. Transcribed: the guard is `typeof number && isInteger`.
  assert.throws(() => resolveIconCodePoint(1.5), TypeError,
    'DEFECT, transcribed: a fractional code point reaches the string branch');
}
{
  fresh();
  // The quoted form `"\f015"` puts the glyph at index 1.
  dom.beforeContent = '"\uf015"';
  assert.strictEqual(resolveIconCodePoint('.fa.fa-home'), 0xf015);
  const events = dom.log.filter(([e]) => e !== 'createElement');
  assert.deepStrictEqual(events, [
    ['body.appendChild'],
    ['getComputedStyle', ':before', 'fafa-home'],
    ['getPropertyValue', 'content'],
    ['body.removeChild'],
  ], 'attached to the body, read through ::before, then detached -- and every dot is stripped');
  assert.strictEqual(span.className, '', 'and the class name is cleared afterwards');

  // An UNQUOTED single character falls back to index 0, because index 1 is undefined -> NaN -> falsy.
  fresh();
  dom.beforeContent = '\uf016';
  assert.strictEqual(resolveIconCodePoint('.fa-x'), 0xf016, 'the `|| charCodeAt(0)` fallback');

  // A quoted glyph whose index-1 character is a NUL would also fall back — the fallback is on
  // falsiness, not on NaN, and 0 is falsy.
  fresh();
  dom.beforeContent = 'a\u0000';
  assert.strictEqual(resolveIconCodePoint('.fa-y'), 'a'.charCodeAt(0),
    'DEFECT, transcribed: a zero code point at index 1 falls back to index 0');
  dom.beforeContent = '"\uf015"';
}
{
  fresh();
  // With a container id the probe is attached to THAT element, not the body.
  const container = {
    id: 'chart1',
    appendChild: (child) => { dom.log.push(['chart1.appendChild']); child.parentNode = container; },
    removeChild: (child) => { dom.log.push(['chart1.removeChild']); child.parentNode = null; },
  };
  dom.elementsById.chart1 = container;
  resolveIconCodePoint('.fa-home', 'chart1');
  const attach = dom.log.filter(([e]) => e.endsWith('appendChild'));
  assert.deepStrictEqual(attach, [['chart1.appendChild']], 'the container, not the body');
  assert.deepStrictEqual(dom.log.filter(([e]) => e.endsWith('removeChild')),
    [['chart1.removeChild']], 'and it is detached from the same parent');

  // The class is only written when it CHANGES, so a repeated resolve does not touch it.
  fresh();
  span.className = 'fa-home';
  resolveIconCodePoint('.fa-home');
  assert.strictEqual(span.className, '', 'it is still cleared at the end');
}

/* ====================================================== fitFontSizeToDiagonal */
{
  fresh();
  const context = makeContext();
  dom.heightFor = () => 200;
  // width = round(len * size/26), height = size. diagonal = sqrt(w^2 + h^2).
  // For 'abcd' at 26: w = 4, h = 26, diagonal = sqrt(16 + 676) = 26.3059...
  const result = fitFontSizeToDiagonal(context, 'abcd', 26, 'f');
  const diagonal = Math.sqrt(4 * 4 + 26 * 26);
  assert.strictEqual(result, 26 - (diagonal - 26) / 2);
  assert.strictEqual(result, 25.847053562034095);
  assert.ok(result < 26, 'the size shrinks, because the diagonal exceeds the radius');

  // The excess is HALVED, not subtracted whole — the difference is the whole point of the /2.
  assert.notStrictEqual(result, 26 - (diagonal - 26));
  assert.strictEqual(26 - result, (diagonal - 26) / 2);

  // It measures with measureHeightFromDom ON and bold OFF, so it probes the caller's own string.
  fresh();
  dom.heightFor = (text) => (text === '|M' ? 200 : 100);
  fitFontSizeToDiagonal(context, 'abcd', 26, 'f');
  const probed = dom.log.filter(([e]) => e === 'innerText').map(([, v]) => v);
  assert.deepStrictEqual(probed, ['|M', '', 'abcd', ''], 'the string itself is probed');
  assert.ok(context.measured.every(([, font]) => !font.includes(' bold ')), 'and never in bold');
  dom.heightFor = () => 200;

  // A text whose box is already inside the circle would GROW the size; nothing clamps it.
  fresh();
  const grown = fitFontSizeToDiagonal(context, '', 26, 'f');
  assert.strictEqual(grown, 26, 'an empty string measures 0 by 26, so the diagonal is exactly 26');
}

/* ============================================================ wrapTextGreedy */
{
  fresh();
  const context = makeContext();
  // Width is len * size/26 rounded. At size 26 that is one unit per character.
  const wrap = (text, maxWidth, bold = false) =>
    wrapTextGreedy(text, context, 26, 'f', bold, maxWidth);

  assert.deepStrictEqual(wrap('abc', 100), ['abc'], 'text that fits comes back whole, in one array');
  fresh();
  assert.deepStrictEqual(wrap('abc', 3), ['abc'],
    'the early exit is <=, so a string that EXACTLY fills the width is not wrapped');
  fresh();
  assert.deepStrictEqual(wrap('aa bb', 5), ['aa bb'], 'including with a space in it');
  fresh();
  assert.deepStrictEqual(wrap('aa bb', 4), ['aa', 'bb'], 'one narrower and it splits');
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc', 5), ['aa', 'bb cc'],
    'the inner loop is <, not <=, so "aa bb" at exactly 5 is REFUSED and the first line is just "aa"');
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc', 6), ['aa bb', 'cc'],
    'one wider and "aa bb" is accepted -- so 5 against 6 is exactly the boundary');
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc', 8), ['aa bb cc'], 'while at 8 nothing wraps at all');
  fresh();
  assert.deepStrictEqual(wrap('a b c d', 3), ['a', 'b', 'c d'],
    'the same refusal at every line: "a b" is exactly 3 and is declined');
}
{
  fresh();
  const context = makeContext();
  const wrap = (text, maxWidth) => wrapTextGreedy(text, context, 26, 'f', false, maxWidth);
  // A single word longer than the line is NOT broken.
  assert.deepStrictEqual(wrap('abcdefgh', 3), ['abcdefgh']);
  fresh();
  assert.deepStrictEqual(wrap('abcdefgh ij', 3), ['abcdefgh', 'ij'],
    'the long word gets its own over-wide line');
  fresh();
  // Runs of spaces collapse, because the split is on /  +/.
  assert.deepStrictEqual(wrap('aa    bb', 4), ['aa', 'bb']);
  fresh();
  // The inner loop's `words.length !== 0` guard is not redundant. When the collapsed text fits but the
  // original does not, the accumulation consumes every word while still under the width -- and without
  // the guard the next `shift()` is an undefined that gets measured. Recorded as the ordered list of
  // measurements, because the resulting LINES are the same either way; only the calls differ.
  const collapsing = makeContext();
  assert.deepStrictEqual(wrapTextGreedy('aa   bb', collapsing, 26, 'f', false, 6), ['aa bb']);
  assert.deepStrictEqual(collapsing.measured.map(([text]) => text),
    ['aa   bb', 'aa', 'aa bb', ''],
    'four measurements, and none of them is a string with "undefined" in it');
  fresh();
  assert.deepStrictEqual(wrap('aa  bb  cc', 5), ['aa', 'bb cc'],
    'and the rejoin uses a single space, so the widths match the collapsed form');
  fresh();
  // Leading and trailing whitespace: the first line is trimEnd-ed only, later ones are trimmed.
  assert.deepStrictEqual(wrap(' aa bb', 4), [' aa', 'bb'],
    'DEFECT, transcribed: the first line is trimEnd-ed only, so a LEADING space survives into it');
  fresh();
  assert.deepStrictEqual(wrap('aa bb ', 4), ['aa', 'bb'], 'a trailing space is trimmed away');
  fresh();
  // TABS are the case that separates the three trims from each other, because `split(/ +/)` splits on
  // spaces only and so a tab stays INSIDE a word.
  assert.deepStrictEqual(wrap('\taa bb', 4), ['\taa', 'bb'],
    'the FIRST line is trimEnd-ed only, so a leading tab survives into it');
  fresh();
  assert.deepStrictEqual(wrap('aa \tbb \tcc', 4), ['aa', 'bb', 'cc'],
    'while LATER lines are fully trimmed, so their leading tabs do not');
  fresh();
  assert.deepStrictEqual(wrap('aa b\t c', 6), ['aa b', 'c'],
    'and the finished line is trimEnd-ed again, which is what removes a trailing tab');
  fresh();
  assert.deepStrictEqual(wrap('', 4), [''], 'the empty string fits, so it is returned as one line');
  fresh();
  assert.deepStrictEqual(wrap('', 0), [''],
    'and at width 0 too -- the early exit is <=, so a zero-width empty string still yields one line '
    + 'rather than no lines at all');
  fresh();
  assert.deepStrictEqual(wrap('', -1), ['']);
  fresh();
  assert.deepStrictEqual(wrap('a', 0), ['a'],
    'a zero width cannot fit anything, and the loop still terminates with the one word');
  fresh();
  assert.deepStrictEqual(wrap('aa bb', -1), ['aa', 'bb'],
    'and a negative width terminates too, one word per line');
}
{
  fresh();
  const context = makeContext();
  // Bold is forwarded to the measurement, so the same text at the same width wraps differently.
  assert.deepStrictEqual(wrapTextGreedy('aa bb', context, 26, 'f', false, 5), ['aa bb']);
  fresh();
  assert.deepStrictEqual(wrapTextGreedy('aa bb', context, 26, 'f', true, 5), ['aa', 'bb'],
    'bold is 1.5x wide here, so the same text no longer fits at all');
  fresh();
  // The family is forwarded too.
  assert.deepStrictEqual(wrapTextGreedy('aa bb', context, 26, 'wide', false, 5), ['aa', 'bb']);
  fresh();
  // And the SIZE, through the scale.
  assert.deepStrictEqual(wrapTextGreedy('aa bb', context, 13, 'f', false, 3), ['aa bb'],
    'at half the size the same text is half the width');
}

/* ========================================================= wrapTextByEstimate */
{
  fresh();
  const context = makeContext();
  // Appends IN PLACE to the accumulator it is given, and returns nothing.
  const lines = ['EXISTING'];
  const returned = wrapTextByEstimate('aa bb cc', lines, 5, 8, context, 26, 'f');
  assert.strictEqual(returned, undefined, 'it returns nothing; the accumulator is the output');
  assert.deepStrictEqual(lines, ['EXISTING', 'aa bb', 'cc'],
    'appended after what was already there, not replacing it');
}
{
  fresh();
  const context = makeContext();
  const wrap = (text, maxWidth, textWidth) => {
    const lines = [];
    wrapTextByEstimate(text, lines, maxWidth, textWidth ?? [...text].length, context, 26, 'f');
    return lines;
  };
  // Text already within the width never enters the loop.
  assert.deepStrictEqual(wrap('aa bb', 100), ['aa bb']);
  fresh();
  assert.deepStrictEqual(wrap('aa bb', 5), ['aa bb'],
    'and at EXACTLY the width, because the loop test is > rather than >=');
  fresh();
  assert.deepStrictEqual(wrap('aa bb', 4), ['aa', 'bb']);
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc', 5), ['aa bb', 'cc'],
    'the widest fitting break, not the first one');
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc dd', 5), ['aa bb', 'cc dd']);
  fresh();
  assert.deepStrictEqual(wrap('aa bb cc dd', 2), ['aa', 'bb', 'cc', 'dd']);
  fresh();
  assert.deepStrictEqual(wrap('a bb ccc dddd', 6), ['a bb', 'ccc', 'dddd'],
    'uneven words: the walk finds a different break on each pass');
}
{
  fresh();
  const context = makeContext();
  // The estimate is `ceil(length * maxWidth / remainingWidth)`, and it is only a STARTING point: an
  // over-large or under-large textWidth still converges on the same break, because the loop walks.
  const wrapWith = (textWidth) => {
    const lines = [];
    wrapTextByEstimate('aa bb cc dd', lines, 5, textWidth, context, 26, 'f');
    return lines;
  };
  const truth = wrapWith(11);
  assert.deepStrictEqual(truth, ['aa bb', 'cc dd'], 'with the TRUE width, 11');
  fresh();
  assert.deepStrictEqual(wrapWith(6), truth,
    'an under-stated width still converges, because the walk moves RIGHT while there is room');
  fresh();
  // But an over-stated width does NOT converge. The estimate is a proportional guess and the walk
  // only ever moves one space at a time from it, so a guess far to the left of the true break settles
  // on a narrower line and the whole wrap comes out differently. Recorded, because it means the
  // caller's `textWidth` argument is load-bearing rather than a hint.
  assert.deepStrictEqual(wrapWith(200), ['aa', 'bb cc', 'dd'],
    'an over-stated width gives a DIFFERENT wrap, not the same one more slowly');
}
{
  fresh();
  const context = makeContext();
  // The measurements it takes are the evidence that it WALKS rather than accepting the first guess:
  // more than one candidate is measured per line.
  const lines = [];
  wrapTextByEstimate('aa bb cc dd', lines, 5, 11, context, 26, 'f');
  // Snapshotted in order, not counted: the sequence IS the walk. It measures the estimated break,
  // then the next break to its right to see whether there is room to spare, then the remainder — and
  // the second line needs no further probing because it already fits.
  assert.deepStrictEqual(context.measured.map(([text]) => text), ['aa bb', 'aa bb cc', 'cc dd']);
}
{
  // THE STARTING ESTIMATE IS `Math.ceil`, NOT `Math.floor`, and here is the input that shows it. Every
  // other fixture in this block measures one width unit per character, so the estimate reduces to a
  // multiple of maxWidth that lands on the same space whether it is rounded up or down, and the walk
  // reaches the same break from either seed. A per-character width breaks that symmetry.
  //
  // With widths a=1, b=2, c=3 and space=1, `'a b c'` is 8 wide. At maxWidth 4 the first estimate is
  // `ceil(5 * 4 / 8) = 3` but `floor(...) = 2`. The spaces sit at indices 1 and 3, so
  // `lastIndexOf(' ', 3)` seeds the break at index 3 (`'a b'`) while `lastIndexOf(' ', 2)` seeds it at
  // index 1 (`'a'`) — and from `'a'` the left/right walk cannot climb back to `'a b'`, because moving
  // right to `'a b'` measures 4, which is not `< maxWidth`. So `ceil` wraps to `['a b', 'c']` and
  // `floor` to `['a', 'b', 'c']`. This kills the `estimate-floor` mutant, previously the one
  // `unresolved` survivor in this module: the whole 2x-uniform family recovered from both seeds, and
  // the region where they diverge needed a non-uniform width to reach without hitting the hang below.
  fresh();
  const perChar = { ' ': 1, a: 1, b: 2, c: 3 };
  const ruler = {
    fontString: '',
    measureText(value) {
      let width = 0;
      for (const ch of value) width += perChar[ch];
      return { width };
    },
    set font(value) { this.fontString = value; },
    get font() { return this.fontString; },
  };
  const lines = [];
  wrapTextByEstimate('a b c', lines, 4, 8, ruler, 26, 'f');
  assert.deepStrictEqual(lines, ['a b', 'c'],
    'ceil seeds the break at the right-hand space; floor would seed it one space left and wrap to '
    + "['a', 'b', 'c']");
}
{
  fresh();
  const context = makeContext();
  // ⚠️ DEFECT, transcribed, and it is a HANG. A single word wider than maxWidth has no space to break
  // at, so `lastIndexOf(' ', estimate)` is -1, `substring(0, -1)` is '', and `remaining` never
  // shrinks — the loop pushes an empty string forever. Left to run it takes about 21 seconds and dies
  // with `RangeError: Invalid array length` at the array limit; that was measured and then replaced
  // with the bounded probe below, because a 21-second suite is a 21-second suite per mutant.
  //
  // The accumulator is only ever `push`ed, so a counting accumulator that throws after six pushes
  // observes the same fact in microseconds: six pushes, all of them the empty string.
  const bounded = {
    pushed: [],
    push(value) {
      this.pushed.push(value);
      if (this.pushed.length > 6) throw new Error('SPIN');
    },
  };
  assert.throws(() => wrapTextByEstimate('abcdefgh', bounded, 3, 8, context, 26, 'f'), /SPIN/,
    'an unbreakable word makes wrapTextByEstimate loop without ever consuming its input');
  assert.deepStrictEqual(bounded.pushed, ['', '', '', '', '', '', ''],
    'and every line it emits is empty, so `remaining` is not shrinking');
  fresh();
  assert.deepStrictEqual(wrapTextGreedy('abcdefgh', context, 26, 'f', false, 3), ['abcdefgh'],
    'while the greedy wrapper handles the same input by over-running the line');
}

/* ============================================================ container direction */
{
  fresh();
  dom.direction = 'rtl';
  const container = { id: 'c1' };
  forgetContainerDirection('c1');
  assert.strictEqual(isContainerRtl(container), true);
  assert.strictEqual(dom.log.filter(([e]) => e === 'getComputedStyle').length, 1);

  // Cached per id, so a second ask does not consult the DOM — even if the DOM has changed.
  dom.direction = 'ltr';
  assert.strictEqual(isContainerRtl(container), true, 'the cached answer');
  assert.strictEqual(dom.log.filter(([e]) => e === 'getComputedStyle').length, 1,
    'and the DOM was not consulted again');

  // Cached by ID, not by element: a DIFFERENT element with the same id gets the same answer.
  assert.strictEqual(isContainerRtl({ id: 'c1' }), true,
    'DEFECT, transcribed: the cache keys on the id, so a rebuilt container inherits the old answer');

  forgetContainerDirection('c1');
  assert.strictEqual(isContainerRtl(container), false, 'until the id is forgotten');
  assert.strictEqual(dom.log.filter(([e]) => e === 'getComputedStyle').length, 2);

  // An idless container falls back to the literal id 'canvas', so every idless container shares one
  // entry — asserted through the cache, which is the only place it shows.
  forgetContainerDirection('canvas');
  dom.direction = 'rtl';
  assert.strictEqual(isContainerRtl({ id: '' }), true);
  dom.direction = 'ltr';
  assert.strictEqual(isContainerRtl({}), true,
    'a second idless container gets the first one\'s cached answer');
  forgetContainerDirection('canvas');
  assert.strictEqual(isContainerRtl({}), false);

  // The comparison is exact: anything that is not the string 'rtl' is false.
  forgetContainerDirection('c2');
  dom.direction = 'RTL';
  assert.strictEqual(isContainerRtl({ id: 'c2' }), false, 'uppercase does not count');
  forgetContainerDirection('c3');
  dom.direction = 'auto';
  assert.strictEqual(isContainerRtl({ id: 'c3' }), false);
  forgetContainerDirection('c4');
  dom.direction = undefined;
  assert.strictEqual(isContainerRtl({ id: 'c4' }), false);
  dom.direction = 'ltr';

  // Forgetting an id that was never cached is a no-op, not a throw.
  forgetContainerDirection('never-seen');

  // And forgetting one id leaves the others cached: it is a delete, not a clear. Two ids are cached
  // with OPPOSITE answers so the survivor's value is checked as well as its presence.
  forgetContainerDirection('keep');
  forgetContainerDirection('drop');
  dom.direction = 'rtl';
  assert.strictEqual(isContainerRtl({ id: 'keep' }), true);
  dom.direction = 'ltr';
  assert.strictEqual(isContainerRtl({ id: 'drop' }), false);
  const before = dom.log.filter(([e]) => e === 'getComputedStyle').length;
  forgetContainerDirection('drop');
  assert.strictEqual(isContainerRtl({ id: 'keep' }), true,
    'the other id is still cached with its own answer');
  assert.strictEqual(dom.log.filter(([e]) => e === 'getComputedStyle').length, before,
    'and it was answered from the cache, so nothing was cleared');
}

console.log('core-text-measurement: all assertions passed');
