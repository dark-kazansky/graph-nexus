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
 * Usage: node tests/rank-unmeasured.mjs [howMany]
 */
import { readdirSync, readFileSync } from 'node:fs';

const limit = Number(process.argv[2] || 0);

const moduleFiles = readdirSync('src').filter(name => name.endsWith('.js') && name !== 'index.js');

/** module -> set of importing modules */
const importers = new Map();
for (const file of moduleFiles) {
  const text = readFileSync(`src/${file}`, 'utf8');
  for (const match of text.matchAll(/from '\.\/([A-Za-z0-9_]+)\.js'/g)) {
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
 * of support modules — `coreUtils.js`, `color.js`, `box.js` — that have had their own suite and their
 * own mutation run for a long time. Counting a mere import as ownership put `coreUtils.js` at the top
 * of the queue on fan-in 124, which would have meant re-testing the single best-tested module in the
 * tree first. Ownership has to mean "this is the only suite that covers it".
 */
const firstWave = new Set();
for (const test of readdirSync('tests')) {
  if (!test.endsWith('.mjs') || test.startsWith('suite-') || test.startsWith('audit-')) continue;
  const text = readFileSync(`tests/${test}`, 'utf8');
  for (const match of text.matchAll(/['"`]\.\.\/src\/([A-Za-z0-9_]+)\.js/g)) {
    firstWave.add(`${match[1]}.js`);
  }
}

/** module -> the second-wave suite that covers it, for modules no first-wave suite covers */
const owner = new Map();
for (const suite of readdirSync('tests').filter(name => name.startsWith('suite-'))) {
  const text = readFileSync(`tests/${suite}`, 'utf8');
  for (const match of text.matchAll(/['"`]\.\.\/src\/([A-Za-z0-9_]+)\.js/g)) {
    const module = `${match[1]}.js`;
    if (firstWave.has(module) || owner.has(module)) continue;
    owner.set(module, suite);
  }
}

const rows = [...owner.keys()]
  .map(module => ({
    module,
    fanIn: importers.has(module) ? importers.get(module).size : 0,
    lines: readFileSync(`src/${module}`, 'utf8').split('\n').length,
    suite: owner.get(module),
  }))
  .sort((a, b) => b.fanIn - a.fanIn || b.lines - a.lines);

console.log(`Modules owned by the second-wave suites: ${rows.length}`);
console.log('fan-in  module                       lines  suite');
for (const row of limit ? rows.slice(0, limit) : rows) {
  console.log(
    `${String(row.fanIn).padStart(5)}   ${row.module.padEnd(28)}${String(row.lines).padStart(5)}  ${row.suite}`,
  );
}
