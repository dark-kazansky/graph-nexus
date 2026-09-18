/**
 * Ranks the modules owned by the FIRST-WAVE test files, so the remaining mutation work can be
 * ordered by fan-in rather than by whichever module a reader happened to open.
 *
 * This is the companion to `rank-unmeasured.mjs`, which does the same job for the fifteen
 * `suite-*.mjs` files. That queue is now empty; this one is what is left of the project.
 *
 * ### Why a second script rather than a flag on the first
 * `rank-unmeasured.mjs` treats first-wave coverage as an EXCLUSION — its whole point is that a
 * second-wave suite importing `coreUtils.js` does not own it, because `core-utils.mjs` does. Here the
 * same set is the SUBJECT. Inverting a script's central exclusion by flag makes both readings harder
 * to check, and the two queues have to be independently auditable: they partition the tree between
 * them, and the sum of their `owned` counts plus the measured set has to account for every module.
 * `npm run rank-firstwave -- --audit` asserts exactly that.
 *
 * ### Ownership
 * A first-wave file owns a module if its text references `../src/<module>.js` and no earlier file
 * (alphabetically) already claimed it. A module is listed once even where several files touch it,
 * because a mutation run has to name one test file. Where a module is genuinely shared, the owner is
 * the file that will be edited; the others are reported as `also` so a wave knows what else it can
 * break.
 *
 * **The owner column is a starting point for a judgement, not an assignment.** Alphabetical order has
 * no relationship to where a module's characterisation belongs, and across the first three waves every
 * module whose owner was picked that way needed a different home — the nominated file turned out to
 * import one symbol as a collaborator rather than to characterise the module. `coreUtils.js` at fan-in
 * 124 was assigned to `chart-wiring.mjs`, which uses a single function from it; `styleProperties.js` to
 * `core-label-alignment.mjs`, on one incidental constant import; `itemStyleRendering.js` and
 * `styleAnimation.js` to `cross-check.mjs`, which is the two-independent-ports comparison harness and
 * must not become a characterisation suite. All of those got dedicated files instead. The modules that
 * legitimately kept their owner were the ones whose owner was already characterising them. So: read the
 * nominated file before adding to it, and prefer a new `core-*.mjs` over scattering one module's
 * characterisation across several files.
 *
 * ### Two populations, and the distinction matters
 * Some first-wave modules were mutation-tested under the EARLIER protocol, which deleted the mutant
 * set afterwards and left its evidence as prose in `GAPS.md`. Nothing in the tree distinguishes those
 * from modules that were never tested at all — the prose is not machine-readable and the mutant sets
 * are gone. So this script reports `evidence: prose` where `GAPS.md` mentions the module alongside
 * the word "mutant", and `evidence: none` otherwise, and **treats both as unmeasured**, because a
 * claim that cannot be re-run is not evidence under the current protocol. The flag is a hint about
 * where a wave will find prior reasoning to check, not a reason to skip anything.
 *
 * Usage:
 *   node tests/rank-firstwave.mjs [howMany]
 *   node tests/rank-firstwave.mjs --by-file   group the remainder by the test file that owns it,
 *                                             which is how a batch has to be organised: two runs
 *                                             must never edit the same test file at once.
 *   node tests/rank-firstwave.mjs --audit     check this queue and the second-wave queue partition
 *                                             `src/` with nothing lost and nothing double-counted.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { listSrcModules } from './srcModules.mjs';

const byFile = process.argv.includes('--by-file');
const audit = process.argv.includes('--audit');
const limit = Number(process.argv.find(argument => /^\d+$/.test(argument)) || 0);

// Folder-agnostic since the flat-to-folder move: matches `../src/X.js` and `../src/core/X.js` alike,
// capturing the module basename (the last segment before `.js`).
const SRC_REFERENCE = /['"`]\.\.\/src\/(?:[A-Za-z0-9_/-]+\/)?([A-Za-z0-9_]+)\.js/g;

const modules = listSrcModules();
const moduleFiles = modules.map(m => m.file);
const pathOf = new Map(modules.map(m => [m.file, m.path]));

/** module -> set of importing modules, self-imports and the barrel excluded. */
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

/** The first-wave test files: every `tests/*.mjs` that is neither a suite nor an audit nor a tool. */
/**
 * The tools, which are NOT test files even though they sit in `tests/` and mention `../src/`.
 *
 * `status.mjs` and `rank-unmeasured.mjs` both reference `../src/` inside strings and comments, so an
 * unfiltered scan would let them "own" modules and hide those modules from this queue. The two
 * candidates that look like tools and are not are `regression.mjs` and `cross-check.mjs`: both are in
 * the `npm test` chain, and `regression.mjs` alone owns twelve modules — excluding it reported those
 * twelve as referenced by no test at all, which `audit-suites.mjs` (correctly) denies. The `--audit`
 * mode exists because that mistake is invisible without it.
 */
const TOOLS = new Set([
  'build-mapping.mjs', 'mutate.mjs', 'status.mjs', 'rank-unmeasured.mjs', 'rank-firstwave.mjs',
]);
const firstWaveFiles = readdirSync('tests')
  .filter(name => name.endsWith('.mjs')
    && !name.startsWith('suite-') && !name.startsWith('audit-') && !TOOLS.has(name))
  .sort();

/** module -> { owner, also[] } over the first-wave files. */
const owner = new Map();
const also = new Map();
for (const file of firstWaveFiles) {
  const text = readFileSync(`tests/${file}`, 'utf8');
  for (const match of text.matchAll(SRC_REFERENCE)) {
    const module = `${match[1]}.js`;
    if (!owner.has(module)) {
      owner.set(module, file);
      continue;
    }
    if (owner.get(module) === file) continue;
    if (!also.has(module)) also.set(module, new Set());
    also.get(module).add(file);
  }
}

/** Modules with a mutation row in PROGRESS.md — parsed exactly as `status.mjs` parses them. */
const measured = new Set();
for (const line of readFileSync('PROGRESS.md', 'utf8').split('\n')) {
  const cells = line.split('|').map(cell => cell.trim());
  if (cells.length < 6) continue;
  const target = /^`([A-Za-z0-9_]+\.js)`$/.exec(cells[1]);
  if (target && /^\d+,/.test(cells[4])) measured.add(target[1]);
}

/**
 * Modules `GAPS.md` discusses alongside the word "mutant".
 *
 * A weak signal on purpose: it says prior reasoning exists to read, not that it can be trusted. The
 * earlier protocol deleted the mutant sets, so none of it is re-runnable.
 */
const gaps = readFileSync('GAPS.md', 'utf8');
const gapsLines = gaps.split('\n');
const prose = new Set();
for (const module of moduleFiles) {
  const bare = module.replace(/\.js$/, '');
  const mention = new RegExp(`\\b${bare}\\b`);
  for (let i = 0; i < gapsLines.length; i += 1) {
    if (!mention.test(gapsLines[i])) continue;
    const window = gapsLines.slice(Math.max(0, i - 3), i + 4).join(' ');
    if (/mutant/i.test(window)) { prose.add(module); break; }
  }
}

const rows = [...owner.keys()]
  // A test may reference a `src/data/` table or the barrel; those have no module path and are not
  // rankable. Restrict to real modules.
  .filter(module => pathOf.has(module))
  .filter(module => !measured.has(module))
  .map(module => ({
    module,
    fanIn: importers.has(module) ? importers.get(module).size : 0,
    lines: readFileSync(pathOf.get(module), 'utf8').split('\n').length,
    file: owner.get(module),
    also: also.has(module) ? [...also.get(module)].sort() : [],
    evidence: prose.has(module) ? 'prose' : 'none',
  }))
  .sort((a, b) => b.fanIn - a.fanIn || b.lines - a.lines);

if (audit) {
  // The two queues must partition `src/`. Anything in neither is a module no test file references at
  // all, which `audit-suites.mjs` would already be shouting about; anything in both means one of the
  // two ownership rules is wrong. Both are reported rather than thrown, so this stays a diagnostic.
  const secondWaveOwned = new Set();
  for (const suite of readdirSync('tests').filter(name => name.startsWith('suite-'))) {
    const text = readFileSync(`tests/${suite}`, 'utf8');
    for (const match of text.matchAll(SRC_REFERENCE)) {
      const module = `${match[1]}.js`;
      if (owner.has(module) || secondWaveOwned.has(module)) continue;
      secondWaveOwned.add(module);
    }
  }
  // Both ownership scans can pick up `src/data/` tables and the barrel; the partition is over real
  // modules only, so restrict both sets before counting.
  const firstOwned = [...owner.keys()].filter(m => pathOf.has(m));
  const suiteOwned = [...secondWaveOwned].filter(m => pathOf.has(m));
  const firstSet = new Set(firstOwned);
  const suiteSet = new Set(suiteOwned);
  const orphans = moduleFiles.filter(m => !firstSet.has(m) && !suiteSet.has(m));
  const both = moduleFiles.filter(m => firstSet.has(m) && suiteSet.has(m));
  console.log(`modules in src/            ${moduleFiles.length}`);
  console.log(`  owned by a first-wave file ${firstOwned.length}`);
  console.log(`  owned by a suite           ${suiteOwned.length}`);
  console.log(`  referenced by no test      ${orphans.length}${orphans.length ? `  ${orphans.join(' ')}` : ''}`);
  console.log(`  claimed by both            ${both.length}${both.length ? `  ${both.join(' ')}` : ''}`);
  console.log(`measured (PROGRESS.md rows)  ${measured.size}`);
  console.log(`first-wave still unmeasured  ${rows.length}`);
  const accounted = firstOwned.length + suiteOwned.length + orphans.length - both.length;
  console.log(accounted === moduleFiles.length
    ? 'partition OK — every module is accounted for exactly once'
    : `PARTITION BROKEN — ${accounted} accounted for, ${moduleFiles.length} exist`);
  process.exit(0);
}

const withProse = rows.filter(row => row.evidence === 'prose').length;
console.log(`First-wave modules: ${owner.size} owned, ${owner.size - rows.length} measured, `
  + `${rows.length} left (${withProse} with prose in GAPS.md, ${rows.length - withProse} with none)`);

if (!byFile) {
  console.log('fan-in  module                       lines  evidence  test file');
  for (const row of limit ? rows.slice(0, limit) : rows) {
    console.log(
      `${String(row.fanIn).padStart(5)}   ${row.module.padEnd(28)}`
      + `${String(row.lines).padStart(5)}  ${row.evidence.padEnd(8)}  ${row.file}`
      + (row.also.length ? `  (also ${row.also.join(', ')})` : ''),
    );
  }
} else {
  // Grouped, because a batch is organised per test file: two mutation runs must never edit one file.
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.file)) groups.set(row.file, []);
    groups.get(row.file).push(row);
  }
  for (const [file, group] of [...groups].sort(
    (a, b) => b[1].length - a[1].length
      || Math.max(...b[1].map(r => r.fanIn)) - Math.max(...a[1].map(r => r.fanIn)),
  )) {
    const lines = group.reduce((sum, row) => sum + row.lines, 0);
    console.log(`\n${file}  (${group.length} left, ${lines} lines)`);
    for (const row of group) {
      console.log(
        `  ${String(row.lines).padStart(5)} lines  fan-in ${String(row.fanIn).padEnd(4)}`
        + `${row.evidence.padEnd(6)}  ${row.module}`
        + (row.also.length ? `  (also ${row.also.join(', ')})` : ''),
      );
    }
  }
}
