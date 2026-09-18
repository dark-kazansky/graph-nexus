/**
 * Ranks the modules owned by the fifteen second-wave suites, so mutation work can be ordered by
 * fan-in rather than by whichever module a reader happened to open.
 *
 * Fan-in is the same rule `audit-suites.mjs` uses — distinct importing modules within `src/`,
 * self-imports and the `index.js` barrel excluded — because a weak suite over a widely-imported
 * module has the wider blast radius, and that is the whole reason to order the queue at all.
 *
 * "Owned by" means the first `suite-*.mjs` whose text references `../src/<module>.js`. A module is
 * listed once even where two suites touch it, since the mutation run has to name one suite.
 *
 * Modules that already have a row in `PROGRESS.md`'s mutation table are dropped: the queue is what is
 * LEFT, not what exists. That parse is deliberately the same one `status.mjs` uses, so the queue and
 * the generated `Mutation testing` row cannot disagree about what has been measured.
 *
 * Usage:
 *   node tests/rank-unmeasured.mjs [howMany]
 *   node tests/rank-unmeasured.mjs --by-suite     group the remainder by the suite that owns it,
 *                                                which is how a batch has to be organised: two runs
 *                                                must never edit the same suite file at once.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { listSrcModules, referencedModules } from './srcModules.mjs';

const bySuite = process.argv.includes('--by-suite');
const limit = Number(process.argv.find(argument => /^\d+$/.test(argument)) || 0);

const modules = listSrcModules();
const moduleFiles = modules.map(m => m.file);

/**
 * module -> set of importing modules. Since the flat-to-folder move, an intra-`src` import is
 * `./X.js` (same folder) or `../folder/X.js` (another). Both end in `/X.js` or `./X.js`, so the
 * basename is the last path segment before `.js` — captured folder-agnostically here.
 */
const importers = new Map();
for (const { file, path } of modules) {
  const text = readFileSync(path, 'utf8');
  for (const match of text.matchAll(/from ['"](?:\.\.?\/[A-Za-z0-9_/-]*\/)?([A-Za-z0-9_]+)\.js['"]/g)) {
    const target = `${match[1]}.js`;
    if (target === file) continue;
    if (!importers.has(target)) importers.set(target, new Set());
    importers.get(target).add(file);
  }
}

/**
 * Modules already covered by a FIRST-WAVE suite, and therefore already mutation-tested.
 *
 * This exclusion is the point of the script rather than a detail. A second-wave suite imports plenty
 * of support modules — `coreUtils.js`, `color.js`, `box.js` — that have had a suite of their own since
 * the first wave. Counting a mere import as ownership put `coreUtils.js` at the top of the queue on
 * fan-in 124, ahead of every module the second wave actually introduced. Ownership has to mean "this
 * is the only suite that covers it".
 *
 * **The original wording of this comment also claimed those three had "their own mutation run for a
 * long time", and called `coreUtils.js` the best-tested module in the tree. Both were false.** Of the
 * three, only `box.js` has a mutation row; `coreUtils.js` and `color.js` have none, and `coreUtils.js`
 * has no dedicated test file at all — nine files import it and not one owns it. Excluding it here was
 * still right, because it is not second-wave work, but it is not *done* work either. It is the top of
 * the first-wave queue: see `rank-firstwave.mjs`, which is where that queue is now derived.
 */
const firstWave = new Set();
for (const test of readdirSync('tests')) {
  if (!test.endsWith('.mjs') || test.startsWith('suite-') || test.startsWith('audit-')) continue;
  for (const ref of referencedModules(readFileSync(`tests/${test}`, 'utf8'))) firstWave.add(ref);
}

/** Modules with a mutation row in PROGRESS.md — parsed exactly as `status.mjs` parses them. */
const measured = new Set();
for (const line of readFileSync('PROGRESS.md', 'utf8').split('\n')) {
  const cells = line.split('|').map(cell => cell.trim());
  if (cells.length < 6) continue;
  const target = /^`([A-Za-z0-9_]+\.js)`$/.exec(cells[1]);
  if (target && /^\d+,/.test(cells[4])) measured.add(target[1]);
}

/** module -> the second-wave suite that covers it, for modules no first-wave suite covers */
const owner = new Map();
for (const suite of readdirSync('tests').filter(name => name.startsWith('suite-'))) {
  const text = readFileSync(`tests/${suite}`, 'utf8');
  for (const match of text.matchAll(/['"`]\.\.\/src\/(?:[A-Za-z0-9_/-]+\/)?([A-Za-z0-9_]+)\.js/g)) {
    const module = `${match[1]}.js`;
    if (firstWave.has(module) || owner.has(module)) continue;
    owner.set(module, suite);
  }
}

const pathOf = new Map(modules.map(m => [m.file, m.path]));
const rows = [...owner.keys()]
  // A suite may reference a `src/data/` table (e.g. `shaderSources.js`) or the barrel; those are not
  // rankable modules and have no path in `listSrcModules`. Drop them rather than crash.
  .filter(module => pathOf.has(module))
  .filter(module => !measured.has(module))
  .map(module => ({
    module,
    fanIn: importers.has(module) ? importers.get(module).size : 0,
    lines: readFileSync(pathOf.get(module), 'utf8').split('\n').length,
    suite: owner.get(module),
  }))
  .sort((a, b) => b.fanIn - a.fanIn || b.lines - a.lines);

const owned = [...owner.keys()].length;
console.log(`Second-wave modules: ${owned} owned, ${measured.size} measured, ${rows.length} left`);

if (!bySuite) {
  console.log('fan-in  module                       lines  suite');
  for (const row of limit ? rows.slice(0, limit) : rows) {
    console.log(
      `${String(row.fanIn).padStart(5)}   ${row.module.padEnd(28)}${String(row.lines).padStart(5)}  ${row.suite}`,
    );
  }
} else {
  // Grouped, because a batch is organised per suite: two mutation runs must never edit one suite file.
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.suite)) groups.set(row.suite, []);
    groups.get(row.suite).push(row);
  }
  for (const [suite, group] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`\n${suite}  (${group.length} left)`);
    for (const row of group) {
      console.log(`  ${String(row.lines).padStart(5)} lines  fan-in ${row.fanIn}  ${row.module}`);
    }
  }
}
