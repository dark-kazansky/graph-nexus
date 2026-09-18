/**
 * Generates `../MAPPING.md`: the artifact-to-source index.
 *
 * ### Why this is generated and not written by hand
 * The mapping is ~1,000 rows across 240 files and it changes every time a module is ported. A
 * hand-maintained copy would be wrong within a day, and a mapping you cannot trust is worse than no
 * mapping — it sends you to the wrong file and you conclude the code is not there.
 *
 * So the single source of truth stays where it already is: the **provenance arrows** in each module's
 * header comment (`Xy -> newName`). Those are written as part of porting a module, they are what
 * `audit-coverage.mjs` counts, and this script reads exactly the same claims. If MAPPING.md and the
 * source disagree, the source wins and this script is re-run.
 *
 * ### What counts as a claim
 * The same rule as the coverage audit: an explicit arrow. Additionally recognised:
 *
 *   - `X/Y -> name` — two artifact bindings that became one export (an alias pair, or a
 *     getter/setter split that collapsed);
 *   - `Refactored from the minified bundle, \`X\`'s internals:` — a large artifact function
 *     **decomposed** across several modules, so it has no single arrow.
 *
 * ### The filter, and why unmatched arrows are reported rather than dropped
 * A comment line containing `->` is not necessarily a provenance claim: module headers also draw data
 * shapes (`adjacency  id -> id -> link ids`) and `@param` lines describe maps. So the left-hand side
 * must be an identifier that actually exists at module scope in the artifact.
 *
 * Anything arrow-shaped that fails that test is listed at the end of the output under "unmatched"
 * instead of being silently discarded. A real claim landing in that list means either a typo in a
 * provenance line or a gap in the identifier scan, and both are worth seeing.
 *
 * Usage: npm run mapping
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { listSrcModules } from './srcModules.mjs';
import { join } from 'node:path';

const ARTIFACT = 'test.js';
const SRC_DIR = 'src';
const OUTPUT = '../MAPPING.md';

const lines = readFileSync(ARTIFACT, 'utf8').split('\n');

/* ------------------------------------------------------------------------------------------------
 * 1. The artifact's module-scope surface.
 *
 * Module scope in this bundle is exactly two spaces of indent — the UMD factory body. Same parser as
 * `audit-coverage.mjs`, so the two agree on what a function is and how big it is.
 * ---------------------------------------------------------------------------------------------- */
const DECL = /^ {2}(?:function |const |var |let |class )/;
const FUNCTION = /^ {2}function ([A-Za-z_$][\w$]*)\(/;

const declarationLines = [];
lines.forEach((line, index) => {
  if (DECL.test(line)) declarationLines.push(index + 1);
});
declarationLines.push(lines.length + 1);

/** Every module-scope function, with its span up to the next module-scope declaration. */
const functions = [];
/** Every module-scope binding that is not a function: constants, enums, frozen tables. */
const bindings = new Map();

lines.forEach((line, index) => {
  const at = index + 1;

  const fn = FUNCTION.exec(line);
  if (fn) {
    const end = declarationLines.find((start) => start > at);
    functions.push({ name: fn[1], line: at, size: end - at });
    return;
  }

  if (!DECL.test(line)) return;

  // `const v = "solid", A = 4, w = 27, ...` and `var m, y, b, x;` both occur, so take every
  // `name =` and every bare name in a comma list. Over-inclusive on purpose: this set is only used
  // to decide whether an arrow's left side is a real artifact identifier.
  for (const [, name] of line.matchAll(/(?:^ {2}(?:const|var|let) |,\s*)([A-Za-z_$][\w$]*)\s*(?==|,|;)/g)) {
    if (!bindings.has(name)) bindings.set(name, at);
  }
  const cls = /^ {2}class ([A-Za-z_$][\w$]*)/.exec(line);
  if (cls && !bindings.has(cls[1])) bindings.set(cls[1], at);
});

const functionByName = new Map(functions.map((fn) => [fn.name, fn]));
const isArtifactIdentifier = (name) => functionByName.has(name) || bindings.has(name);

/* ------------------------------------------------------------------------------------------------
 * 2. The claims in src/.
 * ---------------------------------------------------------------------------------------------- */
const ARROW = /`?([A-Za-z_$][\w$]*(?:\/[A-Za-z_$][\w$]*)*)`?\s*->\s*`?([A-Za-z_$][\w$.]*)`?/g;

/**
 * Phrasings that claim an artifact function without renaming it one-for-one.
 *
 * Four grew up independently and all four are in use:
 *
 *   Refactored from the minified bundle's `or()` closure (lines 1503-1867).
 *   Refactored from the minified bundle's `Pu` closure (lines 5806-5948).
 *   Artifact provenance: `Ev` (15780-16047).
 *   This is a subsystem of the chart controller (`lv`, artifact lines 14930-15559) ...
 *
 * On a line matching one of these, **every backticked known identifier** is taken as claimed. The
 * backticks matter: the un-backticked rule that `audit-coverage.mjs` uses scores the two-letter
 * artifact name `or` as ported by any sentence containing the English word "or", which is how `or`
 * came to look covered before it was. See the note in §4.
 */
const STATEMENT = /Refactored from|Artifact provenance|artifact lines|subsystem of/;

/** A deliberate decision not to port, rather than an omission. */
const DECISION = /DROPPED|NOT REPRODUCED|not reproduced|write-?off|unrecoverable/;

/**
 * A function only **part** of which is ported.
 *
 * Added when `VI` — 812 lines — had its first slice ported and both this script and
 * `audit-coverage.mjs` immediately reported everything claimed. A partial claim was counting as a whole
 * one. A function marked this way is listed as outstanding here, with the fraction shown, because
 * outstanding is what the rest of it is.
 */
const PARTIAL = /PARTIAL PORT/;

/** Trailing `()` is optional: both `` `Pu` `` and `` `or()` `` occur in these statements. */
const BACKTICKED = /`([A-Za-z_$][\w$]*)(?:\(\))?`/g;

/**
 * Line ranges a module states it covers, e.g. `Artifact provenance (18481-18534, 22557-22591)` or
 * `` `or()` closure (lines 1503-1867) ``.
 *
 * Used only to break ties. 87 of the 242 modules state one, so this cannot be the primary rule, but
 * where it exists it settles an ambiguous short name immediately.
 */
const RANGE = /(\d{3,5})\s*[-–]\s*(\d{3,5})/g;
/** file -> [[start, end], ...] */
const declaredRanges = new Map();

/** artifact name -> Set of files, every module whose arrows mention the name */
const arrowClaimants = new Map();
/** `name\0file` -> the export that file proposes for it */
const exportByClaimant = new Map();
/** artifact name -> { file, exported } — a one-for-one rename */
const claims = new Map();
/** artifact name -> Set of files — decomposed across one or more modules */
const decomposed = new Map();
/** artifact name -> Set of files — resolved by a recorded decision */
const decisions = new Map();
/** artifact name -> Set of files — only partly ported */
const partials = new Map();
/** artifact name -> [[start, end], ...] — the slice ranges those modules state they cover */
const partialSpans = new Map();
const unmatched = [];

const addTo = (map, name, file) => {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(file);
};

const srcModules = listSrcModules({ all: true });
const srcPathOf = new Map(srcModules.map((m) => [m.file, m.path]));
const files = srcModules.map((m) => m.file).sort();

for (const file of files) {
  const text = readFileSync(srcPathOf.get(file), 'utf8');
  const rows = text.split('\n');

  rows.forEach((raw, index) => {
    // Only comment lines carry provenance, and `@param`/`@returns` lines describe maps, not origins.
    if (!/^\s*(?:\*|\/\/)/.test(raw)) return;
    if (/@param|@returns|@type/.test(raw)) return;

    if (STATEMENT.test(raw)) {
      for (const [, name] of raw.matchAll(BACKTICKED)) {
        if (isArtifactIdentifier(name)) addTo(decomposed, name, file);
      }
    }
    if (DECISION.test(raw)) {
      for (const [, name] of raw.matchAll(BACKTICKED)) {
        if (isArtifactIdentifier(name)) addTo(decisions, name, file);
      }
    }
    if (PARTIAL.test(raw)) {
      // The `[start-end]` ranges on the line are the slices this module covers. Collected so completeness
      // can be COMPUTED rather than taken from the label: eight modules each truthfully say they port
      // part of `VI`, and between them they leave nothing over. See `sliceLinesOf`.
      const spans = [...raw.matchAll(/\[(\d{3,5})-(\d{3,5})\]/g)]
        .map(([, from, to]) => [Number(from), Number(to)]);
      for (const [, name] of raw.matchAll(BACKTICKED)) {
        if (!isArtifactIdentifier(name)) continue;
        addTo(partials, name, file);
        if (spans.length > 0) {
          partialSpans.set(name, [...(partialSpans.get(name) ?? []), ...spans]);
        }
      }
    }

    // An arrow may wrap: "`nL` -> createComponent, `rL` ->" / "  createComponentFactory". Matching
    // the line joined to its successor picks the second one up; matching the line alone would drop it.
    //
    // The join is allowed ONLY when this line ends with the arrow, which is the sole shape a wrapped
    // table row takes. Joining unconditionally also merges prose of the form
    //
    //     24700 `i >>> 0 === parseFloat(i);` in `pan`
    //       -> `goToNextPage(direction, mergedOptions, callback)`
    //
    // into a spurious `pan -> goToNextPage` claim, where the left side is the *new* name and the real
    // claim (`At -> goToNextPage`) lives in the header table. That misreads a correct file as a typo.
    const next = rows[index + 1] ?? '';
    const joined = /->\s*$/.test(raw) && /^\s*\*/.test(next)
      ? `${raw} ${next.replace(/^\s*\*\s*/, '')}`
      : raw;

    for (const [, left, rawRight] of joined.matchAll(ARROW)) {
      // The RHS pattern allows `.` for dotted exports, which also swallows a sentence-ending period.
      const right = rawRight.replace(/\.+$/, '');
      // `NS/US -> renderingMode`: both artifact bindings map to the one export.
      const names = left.split('/');
      if (!names.every(isArtifactIdentifier)) {
        if (raw.includes(left)) {
          unmatched.push({ file, left, right, text: raw.trim().replace(/^\*\s*/, '') });
        }
        continue;
      }
      // A convention worth honouring: a dependency table cites the module that actually owns the
      // function --
      //
      //     `ad` -> `resolveContainer`       (src/canvasSizing.js, artifact 6770)
      //     yl -> radialExtents      enclosingCircle.js
      //
      // Without this, `timebarComponent.js` and `layoutMath.js` look like rival claimants to five
      // functions they merely import, and the owning module has to win an arbitrary tie-break.
      const cited = /(?:^|[\s(/])([A-Za-z][\w.-]*\.js)/.exec(joined);
      const owner = cited && cited[1].split('/').pop() !== file
        ? cited[1].split('/').pop()
        : file;
      // Only redirect to a module that exists; a stale filename in a comment must not invent one.
      const home = files.includes(owner) ? owner : file;

      for (const name of names) {
        addTo(arrowClaimants, name, home);
        if (!claims.has(name)) claims.set(name, { file: home, exported: right });
        // Keep the export name each claimant proposes, so an ambiguous row can show all of them.
        const key = `${name}\u0000${home}`;
        if (!exportByClaimant.has(key)) exportByClaimant.set(key, right);
      }
    }
  });

  const ranges = [];
  for (const raw of rows) {
    if (!/^\s*(?:\*|\/\/)/.test(raw)) continue;
    if (!/provenance|lines|artifact|Artifact/.test(raw)) continue;
    // A comment may cite a range in order to warn about it rather than to claim it. `timebarModel.js`
    // says its locals "collide with unrelated module-scope helpers at lines 243-289" — the opposite of
    // a claim, and reading it as one made `coreUtils.js` lose the tie-break for its own functions.
    if (/unrelated|collide|collision|missing|elsewhere|not (?:in|at|from)|rather than/i.test(raw)) {
      continue;
    }
    for (const [, from, to] of raw.matchAll(RANGE)) {
      const start = Number(from);
      const end = Number(to);
      // A plausible artifact span: forward, inside the file, and not the whole bundle.
      if (start < end && end <= lines.length && end - start < 5000) ranges.push([start, end]);
    }
  }
  if (ranges.length > 0) declaredRanges.set(file, ranges);
}

/* ------------------------------------------------------------------------------------------------
 * 3. Render.
 * ---------------------------------------------------------------------------------------------- */
const listOf = (set) => [...set].sort();

const coversLine = (file, line) =>
  (declaredRanges.get(file) ?? []).some(([start, end]) => line >= start && line <= end);

/**
 * How many of a function's own lines its slices cover, clamped to its span and de-overlapped.
 *
 * Same rule as `audit-coverage.mjs`, and it exists for the same reason: `PARTIAL PORT` is a claim about a
 * *module*, not a verdict on the function. When the slices between them cover every line, the function is
 * ported by decomposition and saying otherwise is the label overriding the evidence.
 */
function sliceLinesOf(name, fn) {
  const spans = (partialSpans.get(name) ?? [])
    .map(([from, to]) => [Math.max(from, fn.line), Math.min(to, fn.line + fn.size - 1)])
    .filter(([from, to]) => from <= to)
    .sort((a, b) => a[0] - b[0]);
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
 * Resolves an artifact function to the module that ported it.
 *
 * ### The ambiguity this has to handle
 * Every name in this bundle is one or two characters, and the artifact **reuses them closure after
 * closure** — `st` is a different function inside `coreUtils`, `viewport`, `timebarModel`,
 * `timebarController`, `comboLinkRouting` and `chartFadeAnimations`. Module headers map their *inner*
 * bindings with the same arrow syntax as their module-scope ones, so a bare name match will happily
 * attribute the module-scope `st` to whichever file happens to be first alphabetically.
 *
 * 959 of the 1,000 claimed names are claimed by exactly one module and need no adjudication. For the
 * 41 that are not, the claiming module's **declared line range** decides: if exactly one claimant
 * says it covers this line, it wins. Otherwise the row is marked ambiguous and lists every candidate,
 * because a confident wrong answer is worse than an explicit "one of these".
 */
const resolutionFor = (name, line, fn) => {
  // A partial claim outranks every other kind: the module doing the partial port also carries the arrows
  // that would otherwise mark the whole function done. UNLESS the slices close it — see `sliceLinesOf`,
  // where the ranges rather than the label decide.
  if (partials.has(name) && !(fn && sliceLinesOf(name, fn) >= fn.size)) {
    const homes = listOf(partials.get(name));
    return { file: homes[0], homes, exported: '(partial)', kind: 'partial' };
  }
  if (claims.has(name)) {
    const claimants = listOf(arrowClaimants.get(name) ?? new Set());
    if (claimants.length > 1 && undefined !== line) {
      const byRange = claimants.filter((file) => coversLine(file, line));
      if (1 === byRange.length) {
        const file = byRange[0];
        return {
          file,
          exported: exportByClaimant.get(`${name}\u0000${file}`),
          kind: 'renamed',
          note: 'range',
        };
      }
      return { file: claimants[0], homes: claimants, exported: '(ambiguous)', kind: 'ambiguous' };
    }
    return { ...claims.get(name), kind: 'renamed' };
  }
  if (decomposed.has(name)) {
    const homes = listOf(decomposed.get(name));
    return { file: homes[0], homes, exported: '(decomposed)', kind: 'decomposed' };
  }
  if (decisions.has(name)) {
    const homes = listOf(decisions.get(name));
    return { file: homes[0], homes, exported: '(decision)', kind: 'decision' };
  }
  return undefined;
};

// Resolve once per function: `resolutionFor` needs the line to break ties, and re-deriving it at
// every use site invites the two callers to disagree.
for (const fn of functions) fn.resolved = resolutionFor(fn.name, fn.line, fn);

const outstanding = functions.filter((fn) => !fn.resolved);
const covered = functions.filter((fn) => fn.resolved);
const decidedFunctions = covered.filter((fn) => 'decision' === fn.resolved.kind);
const partialFunctions = covered.filter((fn) => 'partial' === fn.resolved.kind);
const ambiguous = covered.filter((fn) => 'ambiguous' === fn.resolved.kind);
const rangeResolved = covered.filter((fn) => 'range' === fn.resolved.note);

const byFile = new Map();
for (const fn of covered) {
  const found = fn.resolved;
  // A decomposed function is listed under every module that claims a piece of it, because that is
  // the honest answer to "where did this go" — one file is not the whole story.
  for (const home of found.homes ?? [found.file]) {
    if (!byFile.has(home)) byFile.set(home, []);
    byFile.get(home).push({ ...fn, exported: found.exported, kind: found.kind });
  }
}
// Bindings that are not functions but do carry a provenance arrow — the constant tables, enums and
// frozen style objects. Listed separately because they have no line span to report.
const coveredBindings = [...bindings.entries()]
  .filter(([name]) => claims.has(name))
  .map(([name, line]) => ({ name, line, ...claims.get(name) }))
  .sort((a, b) => a.line - b.line);
for (const entry of coveredBindings) {
  if (!byFile.has(entry.file)) byFile.set(entry.file, []);
}

const pad = (value, width) => String(value).padEnd(width);
const out = [];

out.push('# MAPPING — `Test/test.js` to `Test/src/`');
out.push('');
out.push('**Generated. Do not edit by hand.** Run `npm run mapping` from `Test/`.');
out.push('');
out.push('The source of truth is the **provenance arrows** in each module\'s header comment in');
out.push('`Test/src/*.js`. This file is a rendering of them, cross-referenced against a parse of');
out.push('`Test/test.js`, so it cannot drift from the code the way a hand-written index would.');
out.push('');
out.push('`test.js` is a beautified UMD bundle: everything lives at two spaces of indent inside one');
out.push('factory function, and every name is a one-to-three character mangling. This index is the way');
out.push('back from a line number in that file to the module that reconstructs it.');
out.push('');
out.push('## How to read it');
out.push('');
out.push('- **§1 Artifact to source** is the lookup you usually want: sorted by artifact line, so you');
out.push('  can find a line number you are staring at.');
out.push('- **§2 Source to artifact** is the reverse: what each module is responsible for.');
out.push('- **§3 Constants and tables** covers module-scope bindings that are not functions.');
out.push('- **§4 Outstanding** is what has no claim yet.');
out.push('- **§5 Ambiguous** is the handful of rows this index cannot settle, and why.');
out.push('');
out.push('### Caveats, in the generous direction');
out.push('');
out.push('An arrow is a **claim, not a proof**. A module that lists `X -> name` in its header while');
out.push('still injecting `X` as a dependency, or that ports only part of it, counts here.');
out.push('`(decomposed)` in the export column means the artifact function was broken up rather than');
out.push('renamed, so there is no single counterpart, and every module claiming a piece is listed.');
out.push('');
out.push('The bundle **reuses its short names**: `st` is a different function inside `coreUtils`,');
out.push('`viewport`, `timebarModel`, `timebarController`, `comboLinkRouting` and `chartFadeAnimations`,');
out.push('and module headers map their *inner* bindings with the same arrow syntax as their module-scope');
out.push('ones. So a name match alone can attribute a module-scope function to the wrong module. Rows');
out.push('settled that way are flagged: **¹** means the tie was broken by the claiming module\'s declared');
out.push('line range, and **?** means it could not be settled at all — see §5.');
out.push('');
out.push('`GAPS.md` is the companion document: it records the corruptions, the reconstructions argued');
out.push('from consumer evidence, the defects transcribed rather than fixed, and the decisions not to');
out.push('port. Read it before trusting any single row here.');
out.push('');

const total = functions.length;
out.push('## Summary');
out.push('');
out.push(`- Artifact: **${lines.length.toLocaleString()} lines**, **${total} module-scope functions**,`);
out.push(`  **${bindings.size} module-scope bindings**.`);
out.push(`- Source: **${files.length} modules** in \`Test/src/\`.`);
out.push(`- Functions resolved: **${covered.length}/${total}**`);
out.push(`  (${((100 * covered.length) / total).toFixed(1)}%), of which ${decidedFunctions.length}`);
out.push('  by a recorded decision not to port rather than by porting.');
out.push(`- Outstanding: **${outstanding.length}**`);
out.push(`  (plus ${partialFunctions.length} only **partly** ported, listed in §4).`);
out.push(`- Rows settled by a declared line range (**¹**): ${rangeResolved.length}.`);
out.push(`  Rows that could not be settled (**?**): ${ambiguous.length} — see §5.`);
out.push('');
out.push('Line volume, not function count, is the honest measure of remaining work — the largest');
out.push('functions are the ones left. `npm run audit:coverage` reports both.');
out.push('');
out.push('Three kinds of resolution appear in the tables:');
out.push('');
out.push('| shown as | meaning |');
out.push('| :--- | :--- |');
out.push('| `` `name` `` | one-for-one: the artifact function became this export |');
out.push('| *(decomposed)* | broken up, so there is no single counterpart; every module that claims a piece is listed |');
out.push('| *(decision)* | deliberately not reproduced, and why is recorded in `GAPS.md` |');
out.push('| **partly ported** | a slice exists; the rest is still owed. Counted as outstanding |');
out.push('');

out.push('## 1. Artifact to source');
out.push('');
out.push('`lines` is the span from the function\'s declaration to the next module-scope declaration,');
out.push('which is how `audit-coverage.mjs` measures volume too.');
out.push('');
out.push('| artifact line | id | lines | source module | export |');
out.push('| ---: | :--- | ---: | :--- | :--- |');
for (const fn of functions) {
  const found = fn.resolved;
  if (!found) {
    out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} | **—** | **outstanding** |`);
    continue;
  }
  const where = found.homes
    ? found.homes.map((home) => `\`${home}\``).join(', ')
    : `\`${found.file}\``;
  const what = 'renamed' === found.kind
    ? `\`${found.exported}\`${'range' === found.note ? ' ¹' : ''}`
    : ('decision' === found.kind
      ? '*(decision — see GAPS.md)*'
      : ('partial' === found.kind
        ? '**partly ported** *(see §4)*'
        : ('ambiguous' === found.kind ? '**?** *(see §5)*' : '*(decomposed)*')));
  out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} | ${where} | ${what} |`);
}
out.push('');

out.push('## 2. Source to artifact');
out.push('');
out.push('Each module with the artifact functions it accounts for, in artifact order. A module holding');
out.push('a non-contiguous set of line numbers is usually one that gathered a *concern* scattered');
out.push('through the bundle rather than a contiguous block of it.');
out.push('');
for (const file of [...byFile.keys()].sort()) {
  const entries = byFile.get(file).sort((a, b) => a.line - b.line);
  const constants = coveredBindings.filter((entry) => entry.file === file);
  out.push(`### \`src/${file}\``);
  out.push('');
  if (entries.length > 0) {
    const first = entries[0].line;
    const last = entries[entries.length - 1].line;
    const volume = entries.reduce((sum, entry) => sum + entry.size, 0);
    out.push(`${entries.length} function(s), ${volume} artifact lines, spanning ${first}–${last}.`);
    out.push('');
    out.push('| line | id | export |');
    out.push('| ---: | :--- | :--- |');
    for (const entry of entries) {
      const what = 'renamed' === entry.kind
        ? `\`${entry.exported}\``
        : ('decision' === entry.kind
          ? '*(decision)*'
          : ('partial' === entry.kind ? '**partly ported**' : '*(decomposed)*'));
      out.push(`| ${entry.line} | \`${entry.name}\` | ${what} |`);
    }
    out.push('');
  }
  if (constants.length > 0) {
    out.push(`Bindings: ${constants.map((c) => `\`${c.name}\` -> \`${c.exported}\` (${c.line})`).join(', ')}.`);
    out.push('');
  }
}

out.push('## 3. Constants and tables');
out.push('');
out.push('Module-scope bindings that are not functions: the style constants, the enums, the frozen');
out.push('re-export tables. Worth its own section because artifact line 214 is a **decoder table** — a');
out.push('`Object.freeze` that names eighteen single-letter style constants — and a bare letter in this');
out.push('bundle is far more often an entry in it than a lost declaration. Check there first.');
out.push('');
out.push('| artifact line | id | source module | export |');
out.push('| ---: | :--- | :--- | :--- |');
for (const entry of coveredBindings) {
  out.push(`| ${entry.line} | \`${entry.name}\` | \`${entry.file}\` | \`${entry.exported}\` |`);
}
out.push('');

out.push('## 4. Outstanding');
out.push('');
if (partialFunctions.length > 0) {
  const volume = partialFunctions.reduce((sum, fn) => sum + fn.size, 0);
  out.push(`### Partly ported — ${partialFunctions.length} function(s), ${volume} artifact lines`);
  out.push('');
  out.push('A slice exists and the rest is still owed. These are counted as outstanding, not done:');
  out.push('');
  out.push('| artifact line | id | lines | slice ported in |');
  out.push('| ---: | :--- | ---: | :--- |');
  for (const fn of partialFunctions) {
    out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} | `
      + `${fn.resolved.homes.map(home => `\`${home}\``).join(', ')} |`);
  }
  out.push('');
}
if (0 === outstanding.length) {
  out.push('Nothing wholly unstarted.');
} else {
  const volume = outstanding.reduce((sum, fn) => sum + fn.size, 0);
  out.push(`${outstanding.length} function(s), ${volume} artifact lines.`);
  out.push('');
  out.push('| artifact line | id | lines |');
  out.push('| ---: | :--- | ---: |');
  for (const fn of [...outstanding].sort((a, b) => b.size - a.size)) {
    out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} |`);
  }
}
out.push('');
out.push('### Why this count can differ from `audit:coverage`');
out.push('');
out.push('The two scripts read the same claims but filter them differently, and the difference is');
out.push('instructive. `audit-coverage.mjs` accepts a **bare** identifier anywhere on a line that looks');
out.push('like a provenance line. That makes the two-letter artifact name `or` count as ported the');
out.push('moment any such line contains the English word "or" — which several do. This script requires');
out.push('backticks on the statement forms, so `or` only counts because `itemNormalizer.js` genuinely');
out.push('says `` `or()` closure (lines 1503-1867) ``.');
out.push('');
out.push('Short artifact names colliding with English words is a standing hazard in a bundle where');
out.push('every identifier is one to three characters. Prefer this file\'s figure, and treat both as');
out.push('upper bounds.');
out.push('');

out.push('## 5. Ambiguous rows');
out.push('');
out.push('Artifact functions whose short name is claimed by more than one module, where no claimant\'s');
out.push('declared line range contains the function. Almost always the module-scope function collides');
out.push('with an *inner* binding of the same name in an unrelated closure, so most of the candidates');
out.push('below are wrong — this index simply cannot tell which.');
out.push('');
out.push('To settle one: open the artifact at the line given, read what the function does, and check it');
out.push('against each candidate. Then add a line range to the owning module\'s header — that is what');
out.push('makes the tie-break work, and it is the only fix that survives a regeneration.');
out.push('');
const exportsProposedFor = (fn) => fn.resolved.homes
  .map((home) => exportByClaimant.get(`${fn.name}\u0000${home}`));
// Every claimant proposing the SAME export name is a different situation from a genuine collision:
// either several modules re-export one helper and all say so, or two modules independently ported the
// same artifact function. The second is worth acting on, so the two are listed apart.
const agreeing = ambiguous.filter((fn) => new Set(exportsProposedFor(fn)).size === 1);
const disagreeing = ambiguous.filter((fn) => new Set(exportsProposedFor(fn)).size > 1);

const candidateList = (fn) => fn.resolved.homes
  .map((home) => `\`${home}\` (\`${exportByClaimant.get(`${fn.name}\u0000${home}`)}\`)`)
  .join(', ');

out.push('### 5a. Candidates disagree on the export name');
out.push('');
out.push('Usually a module-scope function whose name collides with unrelated inner bindings: one');
out.push('candidate is right and the rest are coincidence.');
out.push('');
out.push('**But not always, and this table is how one real defect was found — and then fixed.**');
out.push('`callbackAdapter.js` and `promiseCallbackApi.js` used to appear together against `i`, `r` and');
out.push('`s`, under different export names — `lastArgIsCallback`/`expectsCallback`,');
out.push('`withCallbacks`/`wrapApi`, `adaptChartResult`/`wrapCreated`. They were not colliding inner');
out.push('bindings. They were **two independent ports of the same artifact block** (lines 6-92), both');
out.push('re-exported from `index.js`. `promiseCallbackApi.js` has since been deleted: it fired a');
out.push('callback twice when the consumer\'s callback threw. See the DECISION in `GAPS.md`. Because');
out.push('their names differed, §5b could not see it; a row here where two candidates each look like a');
out.push('*plausible* reading of the same function is worth opening both.');
out.push('');
if (0 === disagreeing.length) {
  out.push('None.');
} else {
  out.push('| artifact line | id | lines | candidates |');
  out.push('| ---: | :--- | ---: | :--- |');
  for (const fn of disagreeing) {
    out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} | ${candidateList(fn)} |`);
  }
}
out.push('');
out.push('### 5b. Candidates agree on the export name');
out.push('');
out.push('**Check these.** Several modules claim one artifact function and all propose the same export');
out.push('name. Two readings, and they call for opposite responses:');
out.push('');
out.push('- *benign* — one module owns the function and the others re-export it, saying so in their');
out.push('  headers. Nothing to do.');
out.push('- *a duplicate port* — two modules independently reconstructed the same artifact function, which');
out.push('  means two sources of truth that can drift apart. This project has already had one such');
out.push('  collision (`GAPS.md`: `styleInterpolation.js` / `styleAnimation.js`), resolved by using one');
out.push('  port\'s test suite as a differential oracle against the other and then deleting the loser.');
out.push('');
if (0 === agreeing.length) {
  out.push('None.');
} else {
  out.push('| artifact line | id | lines | export | claimed by |');
  out.push('| ---: | :--- | ---: | :--- | :--- |');
  for (const fn of agreeing) {
    const shared = exportsProposedFor(fn)[0];
    const where = fn.resolved.homes.map((home) => `\`${home}\``).join(', ');
    out.push(`| ${fn.line} | \`${fn.name}\` | ${fn.size} | \`${shared}\` | ${where} |`);
  }
}
out.push('');

if (unmatched.length > 0) {
  out.push('## Appendix: arrows whose left side is not a module-scope identifier');
  out.push('');
  out.push('Reported rather than discarded, because the reason an arrow lands here matters and there are');
  out.push('three quite different ones:');
  out.push('');
  out.push('1. **Inner bindings of a closure** — the bulk of this list. `timebarController.js` maps');
  out.push('   `zt -> createDragger`, and `zt` is a local inside the controller factory, not a');
  out.push('   module-scope name. These are real provenance claims at a scope this index does not cover:');
  out.push('   §1 is keyed on artifact *line numbers*, and an inner binding has no line of its own in the');
  out.push('   module-scope parse. Look them up in the owning module\'s header instead. Note the artifact');
  out.push('   reuses the same short names in closure after closure, so `zt` means something different in');
  out.push('   almost every one — which is exactly why these cannot be flattened into one index.');
  out.push('2. **Data-shape sketches** — `id -> link ids`, `vertices  id -> {x, y}`. Not claims at all.');
  out.push('3. **Typos** — none at the time of writing, and worth watching for, because an arrow whose');
  out.push('   left side should be a module-scope name but is not means that function silently counts as');
  out.push('   unported. Remember that only the **left** side of an arrow is a provenance claim: putting');
  out.push('   a new name there breaks the convention every audit in this project depends on.');
  out.push('');
  const seen = new Set();
  for (const entry of unmatched) {
    const key = `${entry.file}${entry.left}${entry.right}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`- \`${entry.file}\`: \`${entry.left} -> ${entry.right}\``);
  }
  out.push('');
}

writeFileSync(OUTPUT, `${out.join('\n')}`);

console.log(`MAPPING.md written: ${covered.length}/${total} functions claimed, `
  + `${outstanding.length} outstanding, ${partialFunctions.length} partial, `
  + `${ambiguous.length} ambiguous, `
  + `${rangeResolved.length} settled by range, ${coveredBindings.length} bindings, `
  + `${new Set(unmatched.map((u) => u.left)).size} unmatched arrow(s).`);
void pad;
