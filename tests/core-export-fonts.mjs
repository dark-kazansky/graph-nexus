/**
 * Persisted suite for `src/exportFonts.js` (5 importers).
 *
 * `loadFonts` needs `XMLHttpRequest` and `setTimeout`, so both are stubbed on `globalThis` before the
 * module is imported. The XHR stub is controllable — a test decides whether a request succeeds, fails, or
 * stays outstanding — because the module's completion detection is the interesting part.
 *
 * Three things are worth reading first, because they are all cases where the code and the obvious reading
 * differ:
 *
 *  1. **Completion is detected by polling a counter, not by chaining promises.** That is how the artifact
 *     does it and it is preserved. The counter is decremented in *both* the success and error handlers, so
 *     a failed font still counts as settled and one broken URL cannot stall an export. Also part of a
 *     reconstruction: the artifact's final statement was `r(t, [])` where `r` is the counter — a number —
 *     while the poll function was declared and never called, so `onAllSettled` could never fire.
 *  2. **A duplicate font definition is still fetched.** It warns once, and the `seen` table keeps the first
 *     face, but `fetchFont` runs for every face regardless. The module's comment used to claim duplicates
 *     were "ignored"; corrected there, pinned here.
 *  3. **`GENERIC_FAMILY_ALIASES` keys `'times new roman'` with quotes** because that is the *normalised*
 *     form — `loadFonts` pushes every family through `quoteIfNeeded(name).toLowerCase()`, and
 *     `quoteIfNeeded` quotes anything containing whitespace. The odd-looking key is explained by a code
 *     path in a different function, so the two are pinned together.
 *
 * Run: node core-export-fonts.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/** Requests created by the stub, newest last. Each can be completed or failed on demand. */
const requests = [];
/** Timer callbacks scheduled by the stub, so polling can be driven by hand. */
const timers = [];

globalThis.XMLHttpRequest = class {
  constructor() {
    this.DONE = 4;
    this.readyState = 4;
    this.status = 200;
    this.response = null;
    this.onload = null;
    this.onerror = null;
    requests.push(this);
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  send() {
    this.sent = true;
  }

  /** Completes the request as the caller chooses. */
  finish({ status = 200, readyState = 4, response = 'bytes' } = {}) {
    this.status = status;
    this.readyState = readyState;
    this.response = response;
    this.onload();
  }

  fail() {
    this.onerror();
  }
};

globalThis.setTimeout = (callback, delay) => {
  timers.push({ callback, delay });
  return timers.length;
};

const {
  EXPORT_ERRORS, FONT_WARNINGS, FONT_DATA_URI_ENCODING, EMBEDDABLE_FONT_FORMATS,
  PDF_STANDARD_FONTS, GENERIC_FAMILY_ALIASES,
  pushFontWarning, warnAboutFallbacks, checkFontFormat, loadFonts, wrapExportErrors,
} = await import('../src/text/exportFonts.js');
const { quoteIfNeeded } = await import('../src/chart/coreUtils.js');

/**
 * Runs `loadFonts` against the stubs and returns everything observable.
 *
 * @param {object} definitions family -> face specs
 * @param {{withDataUri?: boolean}} [options]
 */
const runLoad = (definitions, options = {}) => {
  requests.length = 0;
  timers.length = 0;
  const warnings = [];
  const loaded = [];
  const dataUris = [];
  let settledCount = 0;

  loadFonts(
    definitions,
    warnings,
    (key, buffer, format) => loaded.push({ key, buffer, format }),
    () => { settledCount += 1; },
    options.withDataUri ? (key, spec, format) => dataUris.push({ key, spec, format }) : undefined,
  );

  return {
    warnings,
    loaded,
    dataUris,
    requests: [...requests],
    urls: requests.map(request => request.url),
    timers,
    settled: () => settledCount,
    /** Runs every scheduled poll once, as a real timer eventually would. */
    drainTimers() {
      let guard = 0;
      while (timers.length > 0 && guard < 50) {
        const { callback } = timers.shift();
        callback();
        guard += 1;
      }
    },
  };
};

const formatWarnings = warnings => warnings.filter(w => w.msg === FONT_WARNINGS.FORMAT);

// --- the constant tables --------------------------------------------------------------------------
{
  // All four tables are frozen, so a consumer cannot corrupt them for everyone else.
  [EXPORT_ERRORS, FONT_WARNINGS, PDF_STANDARD_FONTS, GENERIC_FAMILY_ALIASES].forEach((table, index) => {
    assert.ok(Object.isFrozen(table), `table ${index} is frozen`);
  });
  // Frozen in a module means strict mode, so writing throws rather than failing silently.
  assert.throws(() => { EXPORT_ERRORS.CANVAS = 'x'; }, TypeError);
  assert.throws(() => { PDF_STANDARD_FONTS.courier = null; }, TypeError);
}
{
  // `FAILED_WITH_ERROR` is a FUNCTION, not a string, and names the error's type as well as its message --
  // an error whose message alone is unhelpful is still identifiable by its name.
  assert.strictEqual(typeof EXPORT_ERRORS.FAILED_WITH_ERROR, 'function');
  const message = EXPORT_ERRORS.FAILED_WITH_ERROR(new TypeError('bad thing'));
  assert.strictEqual(message, 'Unable to export: TypeError - bad thing');
  assert.strictEqual(typeof EXPORT_ERRORS.FAILED, 'string', 'while the others are plain strings');
}
{
  // The embeddable formats, and the data-URI encoding segment.
  assert.deepStrictEqual(EMBEDDABLE_FONT_FORMATS, ['woff', 'ttf']);
  assert.strictEqual(FONT_DATA_URI_ENCODING, 'charset=utf-8;base64,');
}
{
  // THE 14 PDF STANDARD FONTS. Fourteen exactly -- the set every reader guarantees, so none of them ever
  // needs embedding.
  assert.strictEqual(Object.keys(PDF_STANDARD_FONTS).length, 14);
  // `asciiOnly` is uniformly true, and it matters: these are single-byte encoded, so text containing
  // anything outside ASCII cannot use them and must embed a font or lose characters.
  Object.entries(PDF_STANDARD_FONTS).forEach(([name, face]) => {
    assert.strictEqual(face.asciiOnly, true, `${name} is ascii only`);
    assert.strictEqual(typeof face.regular, 'string', `${name} has a regular face`);
    assert.strictEqual(typeof face.bold, 'string', `${name} has a bold face`);
  });
}
{
  // BOTH A FAMILY AND ITS STYLED VARIANTS ARE KEYS, so a lookup succeeds whether the caller names the
  // family or the specific face. `courier` and `courier-bold` are both present, and they differ.
  assert.deepStrictEqual(PDF_STANDARD_FONTS.courier,
    { regular: 'Courier', bold: 'Courier-Bold', asciiOnly: true });
  assert.deepStrictEqual(PDF_STANDARD_FONTS['courier-bold'],
    { regular: 'Courier-Bold', bold: 'Courier-Bold', asciiOnly: true });
  // AN ALREADY-BOLD KEY MAPS ITS REGULAR SLOT TO THE BOLD FACE. That is the point: asking for the regular
  // weight of `courier-bold` must still give you bold, not plain Courier.
  ['courier-bold', 'courier-boldoblique', 'helvetica-bold', 'helvetica-boldoblique',
    'times-bold', 'times-bolditalic'].forEach(name => {
    assert.strictEqual(PDF_STANDARD_FONTS[name].regular, PDF_STANDARD_FONTS[name].bold,
      `${name} is bold in both slots`);
  });
  // While a plain family's two slots differ, which is what makes the above meaningful.
  ['courier', 'helvetica', 'times-roman', 'courier-oblique', 'helvetica-oblique', 'times-italic']
    .forEach(name => {
      assert.notStrictEqual(PDF_STANDARD_FONTS[name].regular, PDF_STANDARD_FONTS[name].bold,
        `${name} has distinct weights`);
    });
  // The two symbol fonts have no bold at all, so both slots are the same face -- a different reason for
  // the same shape.
  assert.strictEqual(PDF_STANDARD_FONTS.symbol.regular, PDF_STANDARD_FONTS.symbol.bold);
  assert.strictEqual(PDF_STANDARD_FONTS.zapfdingbats.regular, 'ZapfDingbats');
}
{
  // EVERY ALIAS RESOLVES TO A REAL STANDARD FONT. An alias pointing at a missing key would fail silently
  // at export time, so this is the check that keeps the two tables consistent.
  Object.entries(GENERIC_FAMILY_ALIASES).forEach(([alias, target]) => {
    assert.ok(PDF_STANDARD_FONTS[target], `${alias} -> ${target} exists in the standard fonts`);
  });
  assert.strictEqual(GENERIC_FAMILY_ALIASES.monospace, 'courier');
  assert.strictEqual(GENERIC_FAMILY_ALIASES['sans-serif'], 'helvetica');
  assert.strictEqual(GENERIC_FAMILY_ALIASES.serif, 'times-roman');
  // The `ui-*` and `system-ui` families resolve to the same faces as their concrete counterparts, because
  // a PDF has no system to ask.
  assert.strictEqual(GENERIC_FAMILY_ALIASES['system-ui'], GENERIC_FAMILY_ALIASES['sans-serif']);
  assert.strictEqual(GENERIC_FAMILY_ALIASES['ui-monospaced'], GENERIC_FAMILY_ALIASES.monospace);
  assert.strictEqual(GENERIC_FAMILY_ALIASES['ui-serif'], GENERIC_FAMILY_ALIASES.serif);
}
{
  // THE QUOTED KEY IS THE NORMALISED FORM, not a stylistic choice. `loadFonts` normalises every family
  // through `quoteIfNeeded(name).toLowerCase()`, and `quoteIfNeeded` wraps anything containing whitespace
  // in single quotes -- so `Times New Roman` really does arrive as `'times new roman'`, quotes included.
  //
  // Pinned across the two modules, because the key is unexplainable from this file alone.
  assert.strictEqual(quoteIfNeeded('Times New Roman').toLowerCase(), "'times new roman'");
  assert.ok(GENERIC_FAMILY_ALIASES["'times new roman'"], 'and that is exactly the alias key');
  assert.strictEqual(GENERIC_FAMILY_ALIASES["'times new roman'"], 'times-roman');
  // An unquoted key would never be hit, which is why the quoted one is correct.
  assert.strictEqual(GENERIC_FAMILY_ALIASES['times new roman'], undefined);
  // Single-word families are NOT quoted, which is why the other keys are bare.
  assert.strictEqual(quoteIfNeeded('monospace').toLowerCase(), 'monospace');
}

// --- pushFontWarning ------------------------------------------------------------------------------
{
  // The base shape: a `font`-typed warning naming the family and the message.
  const warnings = [];
  pushFontWarning(warnings, FONT_WARNINGS.NOT_EMBEDDED, 'arial');
  assert.strictEqual(warnings.length, 1);
  assert.deepStrictEqual(warnings[0], {
    type: 'font', fontFamily: 'arial', msg: FONT_WARNINGS.NOT_EMBEDDED,
  });
  // WITHOUT a spec, `src` and `weight` are ABSENT rather than present-and-undefined. That distinction is
  // observable through `deepStrictEqual` and through `in`, and it keeps a warning about a whole family
  // from looking like a warning about an unnamed face.
  assert.ok(!('src' in warnings[0]), 'no src key at all');
  assert.ok(!('weight' in warnings[0]), 'no weight key at all');
}
{
  // WITH a spec, its source and weight are carried so the warning identifies which of several faces failed.
  const warnings = [];
  pushFontWarning(warnings, FONT_WARNINGS.FORMAT, 'arial', { src: 'a.otf', weight: 'bold' });
  assert.deepStrictEqual(warnings[0], {
    type: 'font', fontFamily: 'arial', msg: FONT_WARNINGS.FORMAT, src: 'a.otf', weight: 'bold',
  });
}
{
  // An EMPTY spec object is still truthy, so the keys are added with `undefined` values. Pinned as the
  // actual behaviour -- the guard tests the spec, not its contents.
  const warnings = [];
  pushFontWarning(warnings, FONT_WARNINGS.FORMAT, 'arial', {});
  assert.ok('src' in warnings[0], 'the key is present');
  assert.strictEqual(warnings[0].src, undefined, 'with an undefined value');
  assert.ok('weight' in warnings[0]);
  // A spec with only one of the two carries just that one as a value.
  const partial = [];
  pushFontWarning(partial, FONT_WARNINGS.FORMAT, 'arial', { src: 'a.woff' });
  assert.strictEqual(partial[0].src, 'a.woff');
  assert.strictEqual(partial[0].weight, undefined);
}
{
  // Warnings ACCUMULATE onto the caller's array rather than replacing it, and in order.
  const warnings = [{ type: 'other', msg: 'pre-existing' }];
  pushFontWarning(warnings, FONT_WARNINGS.ERR_LOADING, 'a');
  pushFontWarning(warnings, FONT_WARNINGS.BOLD_WEIGHT, 'b');
  assert.strictEqual(warnings.length, 3);
  assert.strictEqual(warnings[0].msg, 'pre-existing', 'the caller\'s entry is untouched');
  assert.deepStrictEqual(warnings.slice(1).map(w => w.fontFamily), ['a', 'b']);
}

// --- warnAboutFallbacks ---------------------------------------------------------------------------
{
  // THREE DISTINCT SITUATIONS, DELIBERATELY SEPARATE MESSAGES. The third is the interesting one: supplying
  // only a bold face does not lose the text, it makes everything bold -- so it earns its own message
  // rather than being folded into NOT_EMBEDDED.
  const warnings = [];
  warnAboutFallbacks(warnings, { alpha: 1 }, { beta: 1 }, { gamma: 1 });
  assert.strictEqual(warnings.length, 3);
  assert.deepStrictEqual(warnings.map(w => [w.fontFamily, w.msg]), [
    ['alpha', FONT_WARNINGS.NOT_EMBEDDED],
    ['beta', FONT_WARNINGS.BOLD_WEIGHT],
    ['gamma', FONT_WARNINGS.REGULAR_WEIGHT],
  ]);
  // The three messages are genuinely different strings, which is the premise of the above.
  assert.strictEqual(new Set([
    FONT_WARNINGS.NOT_EMBEDDED, FONT_WARNINGS.BOLD_WEIGHT, FONT_WARNINGS.REGULAR_WEIGHT,
  ]).size, 3);
  // And which message goes with which situation is not interchangeable: a family missing its BOLD face
  // gets the message about bold formatting being lost, not the one about a bold variant being substituted.
  assert.match(FONT_WARNINGS.BOLD_WEIGHT, /bold formatting will not be applied/);
  assert.match(FONT_WARNINGS.REGULAR_WEIGHT, /bold variant will be used instead/);
}
{
  // The two weight arguments are OPTIONAL, and omitting them is not the same as passing an empty object
  // only in that no iteration happens -- both produce no warnings.
  const omitted = [];
  warnAboutFallbacks(omitted, { alpha: 1 });
  assert.deepStrictEqual(omitted.map(w => w.msg), [FONT_WARNINGS.NOT_EMBEDDED]);
  const empty = [];
  warnAboutFallbacks(empty, { alpha: 1 }, {}, {});
  assert.deepStrictEqual(empty.map(w => w.msg), [FONT_WARNINGS.NOT_EMBEDDED]);
  // Each argument is independent: only the middle one supplied.
  const middleOnly = [];
  warnAboutFallbacks(middleOnly, {}, { beta: 1 });
  assert.deepStrictEqual(middleOnly.map(w => [w.fontFamily, w.msg]), [['beta', FONT_WARNINGS.BOLD_WEIGHT]]);
  // Nothing at all: no warnings, no throw.
  const none = [];
  warnAboutFallbacks(none, {});
  assert.deepStrictEqual(none, []);
}
{
  // Every family in each map gets its own warning, and the KEYS are the families -- the values are ignored.
  const warnings = [];
  warnAboutFallbacks(warnings, { a: 'ignored', b: null, c: 0 });
  assert.deepStrictEqual(warnings.map(w => w.fontFamily), ['a', 'b', 'c'],
    'a falsy value still warns -- the key is what counts');
}
{
  // These warnings carry NO spec, so no `src`/`weight` keys -- they are about a family, not a face.
  const warnings = [];
  warnAboutFallbacks(warnings, { alpha: 1 }, { beta: 1 }, { gamma: 1 });
  warnings.forEach(warning => {
    assert.ok(!('src' in warning), `${warning.fontFamily} has no src`);
    assert.strictEqual(warning.type, 'font');
  });
}

// --- checkFontFormat ------------------------------------------------------------------------------
{
  // The two embeddable formats pass silently.
  EMBEDDABLE_FONT_FORMATS.forEach(format => {
    const warnings = [];
    checkFontFormat({ src: `f.${format}` }, 'arial', format, warnings);
    assert.deepStrictEqual(warnings, [], `${format} is accepted`);
  });
}
{
  // Anything else warns, and the warning carries the spec so the offending face is identifiable.
  const warnings = [];
  const spec = { src: 'f.otf', weight: 'bold' };
  checkFontFormat(spec, 'arial', 'otf', warnings);
  assert.strictEqual(warnings.length, 1);
  assert.deepStrictEqual(warnings[0], {
    type: 'font', fontFamily: 'arial', msg: FONT_WARNINGS.FORMAT, src: 'f.otf', weight: 'bold',
  });
}
{
  // IT IS A WARNING ONLY -- nothing is thrown and nothing is returned, because a font in an unexpected
  // format may well work and refusing it outright would be worse than trying.
  const warnings = [];
  assert.strictEqual(checkFontFormat({ src: 'x' }, 'arial', 'eot', warnings), undefined);
  assert.strictEqual(warnings.length, 1);
}
{
  // CASE SENSITIVE, and empty counts as unrecognised. Both transcribed rather than fixed: no caller
  // normalises case, so an uppercase extension warns even though the font is perfectly embeddable.
  ['WOFF', 'Woff', 'TTF', '', 'woff2', 'otf', 'eot', 'svg'].forEach(format => {
    const warnings = [];
    checkFontFormat({ src: 'f' }, 'arial', format, warnings);
    assert.strictEqual(warnings.length, 1, `${JSON.stringify(format)} warns`);
  });
  // `undefined` warns too rather than throwing.
  const warnings = [];
  checkFontFormat({ src: 'f' }, 'arial', undefined, warnings);
  assert.strictEqual(warnings.length, 1);
}

// --- loadFonts: format detection ------------------------------------------------------------------
{
  // The extension after the LAST dot, so a dotted path does not confuse it.
  const cases = [
    ['f.woff', false], ['f.ttf', false], ['a/b.c/d.woff', false], ['http://x/y.z/font.ttf', false],
    ['f.otf', true], ['f.woff2', true], ['f.WOFF', true],
  ];
  cases.forEach(([src, shouldWarn]) => {
    const run = runLoad({ Arial: [{ src }] });
    assert.strictEqual(formatWarnings(run.warnings).length, shouldWarn ? 1 : 0,
      `${src} ${shouldWarn ? 'warns' : 'is accepted'}`);
  });
}
{
  // NO DOT AT ALL yields an EMPTY format rather than the whole URL, which is what the `|| Infinity` is for:
  // `lastIndexOf` gives -1, `Math.max(0, -1)` gives 0, `0 || Infinity` is Infinity, and slicing from past
  // the end gives ''. Without it the entire URL would be compared against the format list.
  const run = runLoad({ Arial: [{ src: 'noextension' }] });
  assert.strictEqual(formatWarnings(run.warnings).length, 1, 'warns, because "" is not embeddable');
  // The request still goes out -- an unknown format is a warning, not a refusal.
  assert.deepStrictEqual(run.urls, ['noextension']);
}
{
  // A LEADING DOT takes the same path, and this is the subtle consequence of `|| Infinity`: a dot at index
  // 0 is falsy, so it is treated as "no dot" and the format comes out empty rather than `woff`.
  //
  // Transcribed. A bare `.woff` is not a real font URL, so nothing depends on it -- but the mechanism is
  // worth locking, because "use the last dot" would give a different answer here and look more correct.
  const run = runLoad({ Arial: [{ src: '.woff' }] });
  assert.strictEqual(formatWarnings(run.warnings).length, 1,
    'a leading dot yields an empty format, not "woff"');
}
{
  // The format reaches `onLoaded`, so it is not merely used for the warning.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  run.requests[0].finish({ response: 'BYTES' });
  assert.deepStrictEqual(run.loaded, [{ key: 'arial', buffer: 'BYTES', format: 'woff' }]);
}

// --- loadFonts: data URIs -------------------------------------------------------------------------
{
  // A DATA URI SHORTCUTS THE FETCH ENTIRELY when `onDataUri` is supplied, with the format taken from the
  // MIME suffix rather than an extension.
  const uri = `data:application/font-woff;${FONT_DATA_URI_ENCODING}AAAA`;
  const run = runLoad({ Arial: [{ src: uri }] }, { withDataUri: true });
  assert.deepStrictEqual(run.urls, [], 'no request was made');
  assert.strictEqual(run.dataUris.length, 1);
  assert.strictEqual(run.dataUris[0].key, 'arial');
  assert.strictEqual(run.dataUris[0].format, 'woff', 'format from the MIME type');
  assert.deepStrictEqual(run.loaded, [], 'and it does not go through onLoaded');
  // Nothing is outstanding, so completion is immediate.
  run.drainTimers();
  assert.strictEqual(run.settled(), 1);
}
{
  // The MIME suffix is format-checked like any other, so a non-embeddable data URI still warns.
  const uri = `data:application/font-otf;${FONT_DATA_URI_ENCODING}AAAA`;
  const run = runLoad({ Arial: [{ src: uri }] }, { withDataUri: true });
  assert.strictEqual(formatWarnings(run.warnings).length, 1);
  assert.strictEqual(run.dataUris[0].format, 'otf', 'and is still handed over');
}
{
  // WITHOUT `onDataUri` A DATA URI FALLS THROUGH TO THE FETCH. The early return is inside the
  // `if (onDataUri)` guard, so the XHR path is taken with the whole URI as the URL.
  //
  // That is a real difference in behaviour depending on an optional argument, which is worth pinning: the
  // format still comes from the MIME type, not from an extension, because the regex matched first.
  const uri = `data:application/font-woff;${FONT_DATA_URI_ENCODING}AAAA`;
  const run = runLoad({ Arial: [{ src: uri }] });
  assert.deepStrictEqual(run.urls, [uri], 'the data URI is fetched');
  assert.strictEqual(formatWarnings(run.warnings).length, 0, 'and its MIME format was recognised');
  run.requests[0].finish({ response: 'B' });
  assert.strictEqual(run.loaded[0].format, 'woff', 'the MIME format reaches onLoaded');
}
{
  // A URI that only LOOKS like a font data URI is not one -- the regex requires the
  // `data:application/font-` prefix and a semicolon, so a plain data URI takes the extension path.
  const run = runLoad({ Arial: [{ src: 'data:text/plain;base64,AAA' }] }, { withDataUri: true });
  assert.deepStrictEqual(run.dataUris, [], 'not treated as a font data URI');
  assert.strictEqual(run.urls.length, 1, 'fetched instead');
}

// --- loadFonts: keys and duplicates ---------------------------------------------------------------
{
  // The key is the normalised family, and `-bold` is appended for a bold face -- so regular and bold for
  // one family are two keys, not a duplicate.
  const run = runLoad({ Arial: [{ src: 'r.woff' }, { src: 'b.woff', weight: 'bold' }] });
  assert.deepStrictEqual(run.warnings, [], 'no duplicate warning');
  run.requests.forEach((request, index) => request.finish({ response: index }));
  assert.deepStrictEqual(run.loaded.map(entry => entry.key), ['arial', 'arial-bold']);
}
{
  // Only the exact string `'bold'` makes a bold key; any other weight falls into the regular key.
  const run = runLoad({ Arial: [{ src: 'a.woff', weight: '700' }] });
  run.requests[0].finish();
  assert.strictEqual(run.loaded[0].key, 'arial', 'a numeric weight is not the bold key');
  const bolder = runLoad({ Arial: [{ src: 'a.woff', weight: 'Bold' }] });
  bolder.requests[0].finish();
  assert.strictEqual(bolder.loaded[0].key, 'arial', 'and the check is case sensitive');
}
{
  // A DUPLICATE WARNS ONCE, however many extra definitions there are.
  const run = runLoad({ Arial: [{ src: 'a.woff' }, { src: 'b.woff' }, { src: 'c.woff' }] });
  const duplicates = run.warnings.filter(w => w.msg === FONT_WARNINGS.MULTIPLE_DEFS);
  assert.strictEqual(duplicates.length, 1, 'one warning for two extra definitions');
  assert.deepStrictEqual(duplicates[0], {
    type: 'font', fontFamily: 'arial', msg: FONT_WARNINGS.MULTIPLE_DEFS, weight: 'regular',
  });
}
{
  // BUT THE DUPLICATE IS STILL FETCHED. The module's comment used to say duplicates were "ignored";
  // `fetchFont` is called outside the if/else, so every face is requested and every successful one is
  // reported through `onLoaded` under the same key. The last to arrive wins at the consumer.
  //
  // Transcribed rather than fixed: skipping the extra fetch would change what `onLoaded` receives, and the
  // artifact gives no evidence about which face was meant to win.
  const run = runLoad({ Arial: [{ src: 'a.woff' }, { src: 'b.woff' }] });
  assert.deepStrictEqual(run.urls, ['a.woff', 'b.woff'], 'both requests went out');
  run.requests[0].finish({ response: 'FIRST' });
  run.requests[1].finish({ response: 'SECOND' });
  assert.deepStrictEqual(run.loaded.map(entry => [entry.key, entry.buffer]),
    [['arial', 'FIRST'], ['arial', 'SECOND']], 'both reported, under one key');
}
{
  // The duplicate warning names the WEIGHT of the duplicate, defaulting to 'regular', so a repeated bold
  // definition is distinguishable from a repeated regular one.
  const run = runLoad({
    Arial: [{ src: 'a.woff', weight: 'bold' }, { src: 'b.woff', weight: 'bold' }],
  });
  const duplicates = run.warnings.filter(w => w.msg === FONT_WARNINGS.MULTIPLE_DEFS);
  assert.strictEqual(duplicates.length, 1);
  assert.strictEqual(duplicates[0].weight, 'bold');
}
{
  // TWO FAMILIES THAT NORMALISE TO THE SAME KEY are duplicates of each other, which is what the
  // lower-casing implies and is easy to miss.
  const run = runLoad({ Arial: [{ src: 'a.woff' }], arial: [{ src: 'b.woff' }] });
  assert.strictEqual(run.warnings.filter(w => w.msg === FONT_WARNINGS.MULTIPLE_DEFS).length, 1,
    'Arial and arial collide');
}
{
  // A MULTI-WORD FAMILY IS QUOTED AND LOWERCASED into the key, matching the alias table's form.
  const run = runLoad({ 'Times New Roman': [{ src: 'a.woff' }] });
  run.requests[0].finish();
  assert.strictEqual(run.loaded[0].key, "'times new roman'");
  assert.ok(GENERIC_FAMILY_ALIASES[run.loaded[0].key], 'and the key is an alias-table key');
  // Warnings use the same normalised name.
  const warned = runLoad({ 'Times New Roman': [{ src: 'a.otf' }] });
  assert.strictEqual(formatWarnings(warned.warnings)[0].fontFamily, "'times new roman'");
}

// --- loadFonts: requests and completion -----------------------------------------------------------
{
  // Every request is a GET for an arraybuffer, because an embedded font is binary.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  assert.strictEqual(run.requests[0].method, 'GET');
  assert.strictEqual(run.requests[0].responseType, 'arraybuffer');
  assert.strictEqual(run.requests[0].sent, true);
}
{
  // COMPLETION IS POLLED, not promised. With a request outstanding, `onAllSettled` has not fired and a
  // poll is scheduled; once the request settles, the next poll fires it.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  assert.strictEqual(run.settled(), 0, 'not settled while outstanding');
  assert.strictEqual(run.timers.length, 1, 'a poll was scheduled');
  assert.strictEqual(run.timers[0].delay, 100, 'at the poll interval');

  run.requests[0].finish();
  run.drainTimers();
  assert.strictEqual(run.settled(), 1, 'settles on the next poll');
}
{
  // The poll RESCHEDULES itself while anything is outstanding, rather than giving up after one try.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  const { callback } = run.timers[0];
  callback();
  assert.strictEqual(run.settled(), 0, 'still nothing');
  assert.ok(run.timers.length >= 2, 'and it scheduled itself again');
}
{
  // NOTHING TO LOAD settles immediately, with no polling delay.
  const run = runLoad({});
  assert.strictEqual(run.settled(), 1, 'settled synchronously');
  assert.strictEqual(run.timers.length, 0, 'no poll needed');
  assert.deepStrictEqual(run.warnings, []);
}
{
  // A FAILED REQUEST STILL COUNTS AS SETTLED. The counter is decremented in both handlers, so one broken
  // URL cannot stall an export -- which is the whole reason the counter exists rather than a promise chain.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  run.requests[0].fail();
  run.drainTimers();
  assert.strictEqual(run.settled(), 1, 'a network error still settles');
  assert.deepStrictEqual(run.warnings.map(w => w.msg), [FONT_WARNINGS.ERR_LOADING]);
  assert.strictEqual(run.warnings[0].src, 'a.woff', 'and names the face that failed');
  assert.deepStrictEqual(run.loaded, [], 'nothing was loaded');
}
{
  // A NON-200 RESPONSE is an error too, not a silent success -- the `onload` handler checks the status
  // rather than assuming a fired load means a good response.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  run.requests[0].finish({ status: 404 });
  run.drainTimers();
  assert.deepStrictEqual(run.warnings.map(w => w.msg), [FONT_WARNINGS.ERR_LOADING]);
  assert.deepStrictEqual(run.loaded, []);
  assert.strictEqual(run.settled(), 1, 'and it still settles');
}
{
  // AN INCOMPLETE READY STATE is also rejected, so both halves of the `ok` test matter.
  const run = runLoad({ Arial: [{ src: 'a.woff' }] });
  run.requests[0].finish({ readyState: 3 });
  run.drainTimers();
  assert.deepStrictEqual(run.warnings.map(w => w.msg), [FONT_WARNINGS.ERR_LOADING]);
  assert.deepStrictEqual(run.loaded, []);
}
{
  // A MIX of success and failure across families: every one settles, the good one loads, the bad one warns.
  const run = runLoad({
    Good: [{ src: 'g.woff' }],
    Bad: [{ src: 'b.woff' }],
    Missing: [{ src: 'm.woff' }],
  });
  assert.strictEqual(run.requests.length, 3);
  run.requests[0].finish({ response: 'G' });
  run.requests[1].fail();
  run.requests[2].finish({ status: 500 });
  run.drainTimers();
  assert.strictEqual(run.settled(), 1, 'settled once, after all three');
  assert.deepStrictEqual(run.loaded.map(entry => entry.key), ['good']);
  assert.strictEqual(run.warnings.filter(w => w.msg === FONT_WARNINGS.ERR_LOADING).length, 2);
}
{
  // Several faces across several families are all requested, and completion waits for the last of them.
  const run = runLoad({
    Alpha: [{ src: 'a1.woff' }, { src: 'a2.woff', weight: 'bold' }],
    Beta: [{ src: 'b1.ttf' }],
  });
  assert.deepStrictEqual(run.urls, ['a1.woff', 'a2.woff', 'b1.ttf']);
  run.requests[0].finish();
  run.requests[1].finish();
  run.drainTimers();
  assert.strictEqual(run.settled(), 0, 'one still outstanding');
  run.requests[2].finish();
  run.drainTimers();
  assert.strictEqual(run.settled(), 1);
}
{
  // A data-URI font alongside a fetched one: only the fetched one is outstanding, so completion waits for
  // it and not for the data URI.
  const uri = `data:application/font-woff;${FONT_DATA_URI_ENCODING}AAAA`;
  const run = runLoad({ Inline: [{ src: uri }], Remote: [{ src: 'r.woff' }] }, { withDataUri: true });
  assert.deepStrictEqual(run.urls, ['r.woff'], 'only the remote font was requested');
  assert.strictEqual(run.dataUris.length, 1);
  run.drainTimers();
  assert.strictEqual(run.settled(), 0, 'the remote font is still outstanding');
  run.requests[0].finish();
  run.drainTimers();
  assert.strictEqual(run.settled(), 1);
}
{
  // A non-object definitions argument is tolerated by `forEachValue` and settles immediately rather than
  // throwing, so a caller passing nothing does not break an export.
  [null, undefined, 42, 'text'].forEach(definitions => {
    const run = runLoad(definitions);
    assert.strictEqual(run.settled(), 1, `${String(definitions)} settles immediately`);
    assert.deepStrictEqual(run.urls, []);
  });
}

// --- wrapExportErrors -----------------------------------------------------------------------------
{
  // A successful step is passed through: its arguments arrive and its return value comes back.
  const seen = [];
  const wrapped = wrapExportErrors((...args) => { seen.push(args); return 'result'; });
  assert.strictEqual(wrapped(1, 'two', { three: 3 }), 'result');
  assert.deepStrictEqual(seen, [[1, 'two', { three: 3 }]], 'all arguments forwarded');
  // Including no arguments and an undefined return.
  const quiet = wrapExportErrors(() => undefined);
  assert.strictEqual(quiet(), undefined);
}
{
  // A THROWING STEP RETHROWS, naming export as the context rather than whatever internal operation
  // actually failed. It does not swallow -- the caller still fails.
  const wrapped = wrapExportErrors(() => { throw new TypeError('inner detail'); });
  assert.throws(() => wrapped(), error => {
    assert.ok(error instanceof Error);
    assert.strictEqual(error.message, 'Unable to export: TypeError - inner detail');
    return true;
  });
}
{
  // AN ERROR WITH NO MESSAGE becomes the bare `FAILED`, because interpolating an empty message reads worse
  // than omitting it -- "Unable to export: Error - " is strictly less useful than "Unable to export".
  const wrapped = wrapExportErrors(() => { throw new Error(''); });
  assert.throws(() => wrapped(), error => {
    assert.strictEqual(error.message, EXPORT_ERRORS.FAILED);
    return true;
  });
  assert.strictEqual(EXPORT_ERRORS.FAILED, 'Unable to export');
}
{
  // The wrapper is REUSABLE: the same wrapped function can be called repeatedly, and a failure does not
  // poison later calls.
  let shouldThrow = true;
  const wrapped = wrapExportErrors(() => {
    if (shouldThrow) throw new Error('once');
    return 'fine';
  });
  assert.throws(() => wrapped(), /Unable to export: Error - once/);
  shouldThrow = false;
  assert.strictEqual(wrapped(), 'fine', 'still usable after a failure');
}
{
  // It returns a FUNCTION rather than invoking the step, so wrapping is not running.
  let ran = false;
  const wrapped = wrapExportErrors(() => { ran = true; });
  assert.strictEqual(typeof wrapped, 'function');
  assert.strictEqual(ran, false, 'not called at wrap time');
  wrapped();
  assert.strictEqual(ran, true);
}

console.log('MODULE: all assertions passed');
