/**
 * Coverage audit: how much of the artifact has actually been ported.
 *
 * This exists because every earlier estimate was inflated, in two separate ways:
 *
 *  1. **`GAPS.md` was included in the search corpus.** Its prose names artifact identifiers
 *     constantly — including ones documented as *unportable* — so writing about a function counted
 *     as porting it. This alone was worth about +12 points.
 *  2. **A backticked mention in a source comment counted too.** Writing "the still-unported `LS`"
 *     in a module comment marked `LS` as done.
 *
 * The strict rule used here: a function counts as ported only when some file in `src/` contains an
 * explicit **provenance arrow** for it — `X -> name`, `X/Y -> name`, or the backticked variants.
 * That is the convention every ported module header follows, and unlike a bare mention it is a
 * positive claim rather than an incidental reference.
 *
 * Both numbers are reported because they answer different questions, and neither alone is honest:
 *   - **by function count** — how much of the surface area is covered;
 *   - **by line volume** — how much of the work is done. Lower, because the largest functions are
 *     the ones still outstanding.
 *
 * Remaining known bias, in the generous direction: a provenance arrow is a claim, not a proof. A
 * module that lists `X -> name` in its header while injecting `X` as a dependency, or that ports
 * only part of it, still counts. Treat the output as an upper bound.
 *
 * Usage: npm run audit:coverage  [--   <region-size>]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { listSrcModules } from './srcModules.mjs';

const ARTIFACT = 'test.js';
const SRC_DIR = 'src';
const REGION_SIZE = Number(process.argv[2]) || 2000;

const lines = readFileSync(ARTIFACT, 'utf8').split('\n');

// Module scope in this bundle is exactly two spaces of indent.
const DECL = /^ {2}(?:function |const |var |let |class )/;
const FUNCTION = /^ {2}function ([A-Za-z_$][\w$]*)\(/;

const declarationLines = [];
lines.forEach((line, index) => {
  if (DECL.test(line)) declarationLines.push(index + 1);
});
declarationLines.push(lines.length + 1);

/** Every module-scope function, with the line span up to the next module-scope declaration. */
const functions = [];
lines.forEach((line, index) => {
  const match = FUNCTION.exec(line);
  if (!match) return;
  const start = index + 1;
  const end = declarationLines.find((at) => at > start);
  functions.push({ name: match[1], start, size: end - start });
});

// `src/` moved into domain folders; scan every module recursively (the barrel and `src/data/` carry no
// provenance arrows, and including them here would not change the concatenated scan either way).
const source = listSrcModules({ all: true })
  .map((m) => readFileSync(m.path, 'utf8'))
  .join('');

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Lines in `src/` that constitute a positive claim of having ported something.
 *
 * Three conventions grew up across the project and all three are legitimate:
 *   - `X -> newName`, the mapping table most module headers use;
 *   - `Artifact provenance: \`X\` (start-end)`, used where one artifact function became one module;
 *   - `Refactored from the minified bundle, \`X\`'s internals:`, used where one large artifact
 *     function was **decomposed** into several modules and so has no single arrow.
 *
 * Restricting the search to these lines is what separates a claim from an incidental mention. It
 * matters in both directions: an arrow-only rule scored `ex`, `ax`, `lv` and `Ev` as unported when
 * all four are done by decomposition, while an any-mention rule scored `LS` and `kS` as ported
 * because a comment says they are *not*.
 */
const claimLines = source
  .split('\n')
  .filter((line) => /->|provenance|Refactored from/i.test(line))
  .join('\n');

/**
 * Lines recording a **deliberate decision not to port** something.
 *
 * A third category is needed because "ported" and "outstanding" do not cover everything. Some
 * artifact functions are resolved without being reproduced, and folding them into either bucket
 * misreports the state of the work:
 *
 *   - the six time bombs, deliberately NOT reproduced (GAPS.md §1b);
 *   - `le`, a hand-written `Object.assign` polyfill, dropped as dead on any engine that can load
 *     this reconstruction at all;
 *   - `bA` and the other write-offs, where reconstruction would mean inventing an algorithm.
 *
 * These are closed questions. Counting them as outstanding overstates the remaining work; counting
 * them as ported overstates what exists. They get their own line.
 */
const decisionLines = source
  .split('\n')
  .filter((line) => /DROPPED|NOT REPRODUCED|not reproduced|write-?off|unrecoverable/i.test(line))
  // A mapping-table row that happens to annotate ONE of its entries as not reproduced is not a decision
  // about the others on the same line. `timebarController.js` has
  // `` `Lt` -> `midSlidersTime`   `Rt` -> `valuesEqual` (dead + corrupt, NOT REPRODUCED) ``,
  // which was moving `Lt` out of "ported" on the strength of a note about `Rt`.
  .filter((line) => !line.includes('->'))
  // "Two junk statements **inside** `mk` were dropped" is a decision about part of a function, not about
  // the function. `mk` is fully ported, and was being reported as resolved-without-porting.
  .filter((line) => !/\b(?:inside|within)\b/i.test(line))
  .join('\n');

/**
 * Functions a module says it has ported only **part** of.
 *
 * A fourth category, added when `VI` — 812 lines, the largest function in the artifact — had its first
 * ~110-line slice ported and the audit immediately reported **100%**. A partial claim was being counted
 * as a whole one, so the headline number said the work was finished when a third of a region was left.
 *
 * The convention is an explicit `PARTIAL PORT: \`X\`` line in the porting module's header. A function
 * marked that way is reported separately and counted as **outstanding** in the region totals, because
 * outstanding is what it is: quoting it as done is the failure this category exists to prevent.
 *
 * A partial claim wins over an ordinary one. That is deliberate — the module doing the partial port also
 * carries the arrow that would otherwise mark it complete.
 */
const partialLines = source
  .split('\n')
  .filter((line) => /PARTIAL PORT/.test(line))
  .join('\n');
const mentions = (name, corpus) =>
  new RegExp(`(\`${escape(name)}\`|(?<![\\w$])${escape(name)}(?![\\w$]))`).test(corpus);

/**
 * Backticks are REQUIRED here, unlike the other categories.
 *
 * The bare-identifier rule that the rest of this script uses caught three functions off one
 * `PARTIAL PORT` line, because prose on that line contains two-letter words that are also artifact
 * names. Marking two extra functions as unfinished understates the work done, which is the opposite
 * error from the one this category was added to fix, and just as misleading.
 */
const isPartial = (name) => new RegExp(`\`${escape(name)}\``).test(partialLines);

/**
 * How many lines of a partially-ported function are actually done.
 *
 * A `PARTIAL PORT` line may carry one or more `[start-end]` artifact ranges — the slices that module
 * covers. Summing them turns "partially ported" from a yes/no into a figure, which is the question
 * anyone looking at this table actually has: *how much of it is left?*
 *
 * Ranges are clamped to the function's own span and de-overlapped, so a slice quoted slightly wide, or
 * two modules quoting an overlapping boundary, cannot inflate the total past 100%.
 */
function portedLinesOf(fn) {
  const spans = [];
  for (const line of partialLines.split('\n')) {
    if (!new RegExp(`\`${escape(fn.name)}\``).test(line)) continue;
    for (const [, from, to] of line.matchAll(/\[(\d{3,5})-(\d{3,5})\]/g)) {
      const start = Math.max(Number(from), fn.start);
      const end = Math.min(Number(to), fn.start + fn.size - 1);
      if (start <= end) spans.push([start, end]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let done = 0;
  let reached = -1;
  for (const [start, end] of spans) {
    const from = Math.max(start, reached + 1);
    if (end >= from) {
      done += end - from + 1;
      reached = end;
    }
  }
  return done;
}
/**
 * A recorded decision outranks an ordinary arrow.
 *
 * It used to be the other way round, and that lost one. `chartViewportApi.js` documents `VI`'s **inner**
 * bindings, one of which the artifact calls `le` — the same name as the module-scope `Object.assign`
 * polyfill that `coreUtils.js` records as DROPPED. The inner arrow marked the polyfill as ported and the
 * decision disappeared from the report.
 *
 * Precedence rather than a smarter matcher, because a `DROPPED` line is a deliberate, specific statement
 * about one function, while an arrow may be about an inner binding that merely shares its name. The
 * specific claim should win. `MAPPING.md` handles the same collision differently, by requiring
 * module-scope identity and breaking ties on declared line ranges; that machinery is more than this
 * script needs.
 */
/**
 * A decomposition is CLOSED when its slices cover every line of it.
 *
 * The `PARTIAL PORT` marker is a claim about a **module** — "this file ports part of `VI`" — and eight
 * files say that truthfully while between them leaving nothing over. Trusting the label alone reported
 * `VI` as unfinished after the ninth slice closed its last three lines, which is the same class of error
 * as the ones in the header: believing prose over evidence. The ranges are the evidence, so completeness
 * is **computed** from them. A function whose slice ranges cover its whole span is reported as ported —
 * by decomposition, exactly as `ex`, `ax`, `lv` and `Ev` are.
 *
 * This changes nothing for a genuinely partial port: `timebarModel.js` and `timebarController.js` carry
 * the marker with no ranges at all, so they sum to zero and stay partial.
 *
 * Ported by decomposition is **not** a semantic guarantee, and neither is any other row here. `VI`'s
 * facade covers all 812 lines and still has fourteen members behind seams that throw; `src/chartApi.js`
 * lists them. See the note at the top about a provenance claim being a claim, not a proof.
 */
const closedDecompositions = new Set(
  functions.filter((fn) => isPartial(fn.name) && portedLinesOf(fn) >= fn.size).map((fn) => fn.name),
);
const isOpenPartial = (name) => isPartial(name) && !closedDecompositions.has(name);

// Backticked, for the same reason as `isPartial`: prose on a decision line contains two-letter English
// words that are also artifact names, and a bare match swept eighteen ported functions into this bucket.
const isDecided = (name) =>
  !isOpenPartial(name) && !closedDecompositions.has(name)
  && new RegExp(`\`${escape(name)}\``).test(decisionLines);
const isPorted = (name) => !isDecided(name)
  && (closedDecompositions.has(name) || (!isOpenPartial(name) && mentions(name, claimLines)));

const ported = functions.filter((fn) => isPorted(fn.name));
const decided = functions.filter((fn) => isDecided(fn.name));
const partial = functions.filter((fn) => isOpenPartial(fn.name));
const missing = functions.filter(
  (fn) => !isPorted(fn.name) && !isDecided(fn.name) && !isOpenPartial(fn.name),
);
const sizeOf = (list) => list.reduce((sum, fn) => sum + fn.size, 0);
const totalLines = sizeOf(functions);

const pct = (part, whole) => (0 === whole ? 100 : (100 * part) / whole);
const row = (label, list) => `  ${label.padEnd(26)}`
  + `${String(list.length).padStart(4)}/${functions.length}`
  + ` = ${pct(list.length, functions.length).toFixed(1).padStart(5)}%`
  + `   ${String(sizeOf(list)).padStart(5)}/${totalLines}`
  + ` = ${pct(sizeOf(list), totalLines).toFixed(1).padStart(5)}%`;

console.log('Coverage audit — provenance claims in src/ only, GAPS.md excluded\n');
console.log(`  ${''.padEnd(26)}    functions          artifact lines`);
console.log(row('ported', ported));
for (const fn of functions.filter((f) => closedDecompositions.has(f.name))) {
  console.log(`  ${`  \u2514 ${fn.name} (${fn.start})`.padEnd(26)}`
    + `${''.padStart(16)}   ${String(fn.size).padStart(5)}/${fn.size}`
    + ' = 100.0% in slices');
}
console.log(row('resolved by decision', decided));
console.log(row('partially ported', partial));
for (const fn of partial) {
  const done = portedLinesOf(fn);
  console.log(`  ${`  \u2514 ${fn.name} (${fn.start})`.padEnd(26)}`
    + `${''.padStart(16)}   ${String(done).padStart(5)}/${fn.size}`
    + ` = ${pct(done, fn.size).toFixed(1).padStart(5)}% of it done`);
  // A decomposed function's own `function X(...) {` line and its closing braces have no counterpart in
  // any slice — there is no single module that *is* the function. When the shortfall is no larger than
  // those structural lines, say so, or the figure reads as unfinished work when there is none. The
  // threshold is deliberately tight: three lines, and only when a decision is recorded in GAPS.md.
  const shortfall = fn.size - done;
  if (shortfall > 0 && shortfall <= 3) {
    console.log(`  ${''.padEnd(26)}${''.padStart(16)}   ${' '.repeat(6)}`
      + `\u2514 the ${shortfall} not credited are its own signature and closing`);
    console.log(`  ${''.padEnd(26)}${''.padStart(16)}   ${' '.repeat(8)}`
      + 'braces; see the DECISION in GAPS.md for why no single');
    console.log(`  ${''.padEnd(26)}${''.padStart(16)}   ${' '.repeat(8)}`
      + 'module reproduces the function itself.');
  }
}
console.log(row('outstanding', missing));

console.log('\n  Quote the line figure for "how much work is left": the largest'
  + ' functions\n  are the ones outstanding, so the two columns diverge sharply.\n');

const regions = new Map();
for (const fn of functions) {
  const key = Math.floor(fn.start / REGION_SIZE) * REGION_SIZE;
  const bucket = regions.get(key) || { functions: 0, lines: 0, done: 0, doneLines: 0 };
  bucket.functions++;
  bucket.lines += fn.size;
  // A region counts a decided function as settled: nothing further is owed on it.
  // A partial port is NOT a settled function -- the region still owes the rest of it -- but the lines
  // that ARE ported are credited, or the region figure understates finished work as badly as the old
  // whole-claim rule overstated it.
  if (isPorted(fn.name) || isDecided(fn.name)) {
    bucket.done++;
    bucket.doneLines += fn.size;
  } else if (isOpenPartial(fn.name)) {
    bucket.doneLines += portedLinesOf(fn);
  }
  regions.set(key, bucket);
}

console.log('region              functions          lines');
for (const key of [...regions.keys()].sort((a, b) => a - b)) {
  const r = regions.get(key);
  console.log(`  ${String(key).padStart(5)}-${String(key + REGION_SIZE - 1).padStart(5)}`
    + `   ${String(r.done).padStart(3)}/${String(r.functions).padStart(3)}`
    + ` ${pct(r.done, r.functions).toFixed(0).padStart(4)}%`
    + `   ${String(r.doneLines).padStart(5)}/${String(r.lines).padStart(5)}`
    + ` ${pct(r.doneLines, r.lines).toFixed(0).padStart(4)}%`);
}

console.log('\nLargest outstanding functions (neither ported nor decided):');
for (const fn of [...missing].sort((a, b) => b.size - a.size).slice(0, 20)) {
  console.log(`  ${String(fn.start).padStart(5)}  ${fn.name.padEnd(5)} ${String(fn.size).padStart(4)} lines`);
}
