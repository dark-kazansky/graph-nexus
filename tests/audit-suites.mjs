/**
 * Reports which `src/` modules have no persisted suite, ordered by fan-in.
 *
 * Written because the hand-maintained "still unprotected" list in `PROGRESS.md` went stale and produced a
 * false claim that every module at five-plus importers was covered. Thirteen were not, two of them at six.
 * A list that has to be edited by hand alongside the thing it describes will drift; this one is derived, so
 * it cannot.
 *
 * Coverage means "some `*.mjs` suite in `tests/` references `../src/<module>.js`" — matched for
 * both static and dynamic imports, since `core-canvas-sizing.mjs` uses `await import()` to install DOM
 * globals before loading its target, and an import-only regex silently reported it as uncovered.
 *
 * Fan-in counts distinct importing modules within `src/`, excluding self-imports. `index.js` is excluded
 * from the counts because it re-exports nearly everything, which would flatten the ordering it exists to
 * produce.
 *
 * Usage: node audit-suites.mjs [minimumFanIn]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { listSrcModules, referencedModules } from './srcModules.mjs';

const minimumFanIn = Number(process.argv[2] || 0);
const SUITE_DIR = 'tests';                                 // where the `*.mjs` suites live

// `src/` is in domain folders now; `listSrcModules` walks it recursively and excludes the barrel and
// `src/data/`. Intra-`src` imports are folder-relative, so importers are keyed on the basename.
const modules = listSrcModules();
const moduleFiles = modules.map(m => m.file);

/** module -> set of modules importing it */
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

/** Modules referenced by any persisted suite, static or dynamic. */
const covered = new Set();
const suiteFiles = readdirSync(SUITE_DIR).filter(name => name.endsWith('.mjs'));
for (const file of suiteFiles) {
  for (const target of referencedModules(readFileSync(`${SUITE_DIR}/${file}`, 'utf8'))) covered.add(target);
}

// Every module is a row, NOT just the ones some other module imports. Building the rows from
// `importers.entries()` silently omitted every zero-fan-in module, because a module nobody imports never
// becomes a key there — so the report claimed "fan-in >= 0" while structurally unable to show fan-in 0, and
// hid 27 uncovered modules including the three largest in the tree (`itemGenerator.js` at 1,970 lines,
// `webglAtlasLayers.js`, `comboPendingChanges.js`). Third instance of this audit family reporting the work as
// further along than it is; see PROGRESS.md `## Next` item 4.
const rows = moduleFiles
  .filter(module => module !== 'index.js')
  .map(module => ({ module, fanIn: importers.has(module) ? importers.get(module).size : 0 }))
  .filter(row => !covered.has(row.module) && row.fanIn >= minimumFanIn)
  .sort((a, b) => b.fanIn - a.fanIn || a.module.localeCompare(b.module));

// `index.js` is excluded from every figure below, so they reconcile: covered + uncovered === modules.
// Reporting `moduleFiles.length` here counted the barrel and left the arithmetic one short of adding up.
const realModules = moduleFiles.filter(module => module !== 'index.js');
const coveredReal = realModules.filter(module => covered.has(module));
const uncoveredAll = realModules.filter(module => !covered.has(module));
console.log('Suite coverage audit — fan-in within src/, index.js excluded as a barrel');
console.log(`  modules                ${realModules.length}`);
console.log(`  referenced by a suite   ${coveredReal.length}`);
console.log(`  uncovered, all fan-ins  ${uncoveredAll.length}`);
console.log(`  uncovered with fan-in >= ${minimumFanIn}: ${rows.length}`);
console.log('');
if (rows.length === 0) {
  console.log('  nothing outstanding at that threshold');
} else {
  for (const { module, fanIn } of rows) {
    const lines = readFileSync(`src/${module}`, 'utf8').split('\n').length;
    console.log(`  ${String(fanIn).padStart(3)}  ${module.padEnd(28)} ${String(lines).padStart(5)} lines`);
  }
}
