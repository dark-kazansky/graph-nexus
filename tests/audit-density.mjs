/**
 * Corruption density per region, across EVERY signature catalogued in GAPS.
 *
 * WHY THIS EXISTS. The density table in GAPS section 5b was built from ad-hoc scans, each written
 * to look for the shapes I happened to have seen at the time. It was wrong for the combo API region
 * by a factor of about 20 — and wrong in *both* directions on successive attempts: recorded 16.4 per
 * thousand, one scan measured 1.3, a fuller scan found 25.3. Twice in one session I nearly wrote off
 * or wrote up a region on the strength of a scan that was blind to whole families of damage.
 *
 * The failure mode is always the same, and it is worth naming because it is not obvious: a scanner
 * calibrated on the corruption you have already found will keep reporting clean on the corruption
 * you have not. Its silence looks like evidence. So this audit is deliberately built the other way
 * round — every signature in the catalogue gets a detector, whether or not it seemed relevant to the
 * region I was working on, and the per-signature counts are printed so a zero is visible as a zero
 * rather than hidden inside a total.
 *
 * WHAT IT IS NOT. Detectors vary in precision. Some are near-exact (`45 * X.indexOf(`), others
 * over-report because the corruption reuses ordinary syntax (decoder words in argument position are
 * often legitimate). Counts are therefore an upper bound on damage and a lower bound on nothing:
 * treat them as "sites worth reading", not "sites that are broken". The `legit` column shows how
 * many matches were filtered out as plausible false positives.
 *
 * Crucially, **density does not predict recoverability.** The combo API has ~25 sites per thousand
 * lines, but eleven of them are one uniform fix applied eleven times. The combo *manager* has fewer
 * literal substitutions and is far harder, because its damage destroyed call sites rather than
 * operands. Read this table alongside `npm run audit:deadfns`, and read both before deciding a
 * region is not worth porting — that decision, made on density alone, is one I got wrong.
 *
 * Usage: `npm run audit:density` or `node audit-density.mjs --sites`
 */

import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../test.js', import.meta.url), 'utf8').split('\n');

/** Words that index the three module-level arrays; see the decoder table in GAPS section 2. */
const DECODER_WORDS = [
  'arrange', 'createLink', 'filter', 'foreground', 'range', 'animateProperties', 'expand',
  'export', 'hide', 'layout', 'load', 'merge', 'options', 'pan', 'ping', 'setItem',
  'setProperties', 'show', 'toDataURL', 'viewOptions', 'zoom', 'betweenness', 'close',
  'closeness', 'combine', 'transfer', 'open', 'uncombine', 'combo', 'getGraphEngine', 'graph', 'map',
];
const DECODER_ALTERNATION = DECODER_WORDS.join('|');

/**
 * Contexts in which a decoder word is genuinely a string: event names, type tags, comparisons,
 * property keys. Without this filter the decoder detector is useless, since these words are also
 * the library's real vocabulary.
 */
const DECODER_IS_LEGITIMATE = new RegExp(
  [
    '\\.(fire|trigger|privateFire|privateOn|on|off|emit|has|get|set)\\(',
    '(type|name|position|parent|easing|adapt|shape):',
    'case ',
    '===? ?"', '"[a-zA-Z]+" ?===?',
    'includes\\(', 'indexOf\\(', 'match\\(',
    '\\btask\\b', 'addEventListener', 'getContext\\(',
    'throw new', 'console\\.',
    '\\[["\']', // property access by string
  ].join('|'),
);

/**
 * One detector per catalogued signature.
 *
 * `legit` is an optional second test: when it matches, the line is counted as a filtered false
 * positive rather than as damage.
 */
const SIGNATURES = [
  {
    id: 1, name: 'literal as number',
    re: new RegExp(`(?:[-+*/]\\s*"(?:${DECODER_ALTERNATION})"|"(?:${DECODER_ALTERNATION})"\\s*[-*/])`),
  },
  {
    id: 2, name: 'undefined as number',
    // Note the `-` in the trailing class: an out-of-range index folds to `undefined`, and
    // `undefined - x` is as much a symptom as `undefined * x`. Omitting it here reported zero
    // while `audit:substitutions` reported two, which is how the gap was found.
    re: /[-+*/]\s*\bundefined\b|\bundefined\b\s*[-*/]/,
  },
  {
    id: 3, name: 'folded to NaN',
    re: /(?<![\w.])-?\bNaN\b/, legit: /isNaN|Number\.NaN/,
  },
  {
    id: 5, name: 'literal as property name',
    re: new RegExp(`\\.(?:${DECODER_ALTERNATION})\\s*=[^=]`), legit: DECODER_IS_LEGITIMATE,
  },
  {
    // BOTH directions. This originally matched only `180 / Math.PI` (radians to degrees), which
    // missed 14 further sites spelled `Math.PI / 180`. Eleven of those are corrupt. See
    // `npm run audit:radians`, which discriminates; this detector only counts sites worth reading.
    id: 7, name: 'call -> angle conversion (either direction)',
    re: /\*\s*\((?:180\s*\/\s*Math\.PI|Math\.PI\s*\/\s*180)\)/,
  },
  {
    id: 8, name: 'type-guard fragment',
    re: /"number" ==? typeof \w[\w.]* &&|"object" != typeof \w[\w.]* \|\||"\[object Date\]" ===/,
  },
  {
    // NOT every match is corruption: `45 * mt.indexOf(compassPoint)` is also the correct
    // compass-to-degrees conversion, and one site (23011) is exactly that. `npm run audit:indexof`
    // discriminates; this detector counts sites worth reading, not sites that are broken.
    id: 9, name: 'lost callee: 45 * X.indexOf (see audit:indexof — one is legitimate)',
    re: /\d+ \* \w+\.indexOf\(/,
  },
  {
    id: 10, name: 'expression -> lastIndexOf(sep)',
    re: /lastIndexOf\("✄"\)/,
    // Genuine sub-id splitting assigns the result and uses it as an index.
    legit: /(?:const|let|var)\s+\w+\s*=\s*[^;]*lastIndexOf\("✄"\)/,
  },
  {
    id: 11, name: 'X(t, []) fingerprint',
    re: /\b[A-Za-z_$][\w$]*\(\w+, \[\]\)/,
  },
  {
    id: 12, name: 'decoder word as argument',
    re: new RegExp(`[(,]\\s*"(?:${DECODER_ALTERNATION})"\\s*[,)]`), legit: DECODER_IS_LEGITIMATE,
  },
  {
    id: 13, name: 'bare sentinel statement',
    re: /^\s*\(?"✄"\)?;\s*$/,
  },
  {
    id: 14, name: 'discarded comparison statement',
    re: /^\s*[\w.]+\.indexOf\([\w.]+\) > -1;\s*$|^\s*"number" ==? typeof [\w.]+ && isFinite\([\w.]+\);\s*$/,
  },
  {
    id: 15, name: 'callback ignores its parameter',
    re: /\.(?:map|some|every|filter|forEach|find)\(\s*(\w+)\s*=>\s*(?![^)]*\b\1\b)[^)]*\)/,
    legit: /=>\s*\{|=>\s*(?:true|false|null|undefined|-?\d)\s*[,)]/,
  },
];

/**
 * Regions of the artifact. Boundaries follow the module structure, not arbitrary slices, so a
 * density figure corresponds to something portable.
 */
const REGIONS = [
  { from: 1, to: 12424, name: 'core (ported)' },
  { from: 12425, to: 13288, name: 'combo manager `ex`' },
  { from: 13289, to: 13325, name: 'combo helpers' },
  { from: 13326, to: 14117, name: 'combo API `ax`' },
  { from: 14118, to: 14929, name: 'input/anim/layout (ported)' },
  { from: 14930, to: 15559, name: 'chart controller `lv`' },
  { from: 15560, to: 16200, name: 'labels, glyphs' },
  { from: 16201, to: 18500, name: 'SVG/PDF export' },
  { from: 18501, to: 21688, name: 'WebGL renderer' },
  { from: 21689, to: 24500, name: 'chart API' },
  { from: 24501, to: 28537, name: 'interaction' },
  { from: 28538, to: 28823, name: 'registry/control (ported)' },
];

const showSites = process.argv.includes('--sites');

const regionTotals = REGIONS.map(region => ({
  ...region,
  lines: region.to - region.from + 1,
  counts: new Map(),
  filtered: 0,
  sites: [],
}));

lines.forEach((text, index) => {
  const lineNumber = index + 1;
  if (lineNumber <= 6) return; // the decoder array declarations themselves

  const region = regionTotals.find(r => lineNumber >= r.from && lineNumber <= r.to);
  if (!region) return;

  SIGNATURES.forEach(signature => {
    if (!signature.re.test(text)) return;
    if (signature.legit && signature.legit.test(text)) {
      region.filtered += 1;
      return;
    }
    region.counts.set(signature.id, (region.counts.get(signature.id) || 0) + 1);
    region.sites.push({ lineNumber, signature, text: text.trim() });
  });
});

const totalOf = region => [...region.counts.values()].reduce((a, b) => a + b, 0);

console.log('Corruption density by region — all catalogued signatures\n');
console.log('For regions marked (ported), the count is damage that has ALREADY been read and dealt');
console.log('with during porting — not outstanding work. Only unported regions forecast effort.\n');
console.log('region                        lines   sites   per 1k   filtered');
console.log('-'.repeat(66));

regionTotals.forEach(region => {
  const sites = totalOf(region);
  const perThousand = (sites / region.lines) * 1000;
  console.log(
    `${region.name.padEnd(28)} ${String(region.lines).padStart(6)}`
    + ` ${String(sites).padStart(7)} ${perThousand.toFixed(1).padStart(8)}`
    + ` ${String(region.filtered).padStart(10)}`,
  );
});

const grandTotal = regionTotals.reduce((n, r) => n + totalOf(r), 0);
const grandLines = regionTotals.reduce((n, r) => n + r.lines, 0);
console.log('-'.repeat(66));
console.log(
  `${'ALL'.padEnd(28)} ${String(grandLines).padStart(6)} ${String(grandTotal).padStart(7)}`
  + ` ${((grandTotal / grandLines) * 1000).toFixed(1).padStart(8)}`,
);

console.log('\nBy signature:');
SIGNATURES.forEach(signature => {
  const count = regionTotals.reduce((n, r) => n + (r.counts.get(signature.id) || 0), 0);
  const marker = count === 0 ? '   (none found)' : '';
  console.log(`  sig ${String(signature.id).padStart(2)}  ${signature.name.padEnd(32)}`
    + ` ${String(count).padStart(4)}${marker}`);
});

if (showSites) {
  console.log('\nSites:');
  regionTotals.forEach(region => {
    if (region.sites.length === 0) return;
    console.log(`\n=== ${region.name} (${region.from}-${region.to}) ===`);
    region.sites.forEach(({ lineNumber, signature, text }) => {
      console.log(`  ${String(lineNumber).padStart(6)} [sig ${String(signature.id).padStart(2)}] ${text.slice(0, 105)}`);
    });
  });
}

console.log(`
Counts are "sites worth reading", not "sites that are broken" — detector precision varies and the
filtered column shows what was discarded as plausibly legitimate. Density does NOT predict
recoverability: read this with \`npm run audit:deadfns\`, since damage that destroyed call sites is
far harder to repair than damage that destroyed operands, and only the latter shows up strongly here.`);
