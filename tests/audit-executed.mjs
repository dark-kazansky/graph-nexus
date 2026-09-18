/**
 * Reports how much of each `src/` module the suites actually EXECUTE.
 *
 * Why this exists, and why it is a different question from `audit-suites.mjs`. That audit asks whether
 * any suite *references* `../src/<module>.js`, which is the cheapest available proxy for coverage and
 * was the right one while suites were one-per-module. It is not a proxy for anything once suites are
 * grouped: a suite that imports one exported constant from a module to use as a fixture value counts
 * that whole module as covered.
 *
 * That is not hypothetical. `imageStore.js` — 632 lines, two importers — was reported covered by
 * `suite-export.mjs` on the strength of a single `MISSING_IMAGE_PNG` import. A mutation run on it found
 * that **all 167 mutants would have survived**, because not one line of the module was ever run. The
 * coverage figure said 100%; the executed figure was near zero. This audit is the difference.
 *
 * Method: V8's own coverage, so there is nothing to keep in step with the code.
 *
 *   rm -rf /tmp/cov && NODE_V8_COVERAGE=/tmp/cov npm test
 *   node tests/audit-executed.mjs /tmp/cov [threshold]
 *
 * Each entry in the profile carries byte ranges with an execution count. The usual reconstruction
 * applies: sort a script's ranges widest first and paint them onto a byte map, so a nested zero-count
 * range correctly carves an unexecuted hole out of an executed parent.
 *
 * The figure is a fraction of BYTES, not of statements, and it counts comments — which in this project
 * means the floor is high, since the modules are heavily commented and a module's header is inside no
 * function and so never "executed". Treat the number as a comparison between modules rather than as an
 * absolute, and treat anything under the threshold as "look at this module", not as a verdict.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { listSrcModules } from './srcModules.mjs';

const covDir = process.argv[2] || '/tmp/cov';
/** Below this executed-byte fraction a module is worth looking at. */
const THRESHOLD = Number(process.argv[3] || 25);

const srcModules = listSrcModules();
const moduleFiles = srcModules.map(m => m.file);
const sizes = new Map(srcModules.map(m => [m.file, statSync(m.path).size]));

/** module -> Uint8Array of per-byte executed flags, accumulated across every process in the run. */
const painted = new Map(moduleFiles.map(name => [name, new Uint8Array(sizes.get(name))]));

let profiles = 0;
for (const entry of readdirSync(covDir)) {
  if (!entry.endsWith('.json')) continue;
  let profile;
  try {
    profile = JSON.parse(readFileSync(`${covDir}/${entry}`, 'utf8'));
  } catch {
    continue; // a truncated profile from a killed process is not worth failing over
  }
  profiles += 1;
  for (const script of profile.result || []) {
    const match = /\/src\/(?:[A-Za-z0-9_/-]+\/)?([A-Za-z0-9_]+\.js)$/.exec(script.url || '');
    if (!match) continue;
    const total = painted.get(match[1]);
    if (!total) continue;

    /*
     * Painted PER PROFILE and then OR-ed into the accumulator.
     *
     * Doing it in one pass straight into the accumulator is wrong, and wrong in the direction that
     * makes the audit lie reassuringly the other way: a module can be *imported* by a later suite in
     * the chain without being exercised by it, and that profile's zero-count ranges then overwrite the
     * coverage an earlier suite had genuinely produced. The first version of this file did that and
     * reported `bezierLinkGeometry.js` at 6.3% — a module whose 128 mutants had just been run with 115
     * killed, which is impossible if six per cent of it executes. Coverage is a union across the whole
     * run, so the union has to be taken explicitly.
     */
    const local = new Uint8Array(total.length);
    // Widest first, so a zero-count child carves its hole after its parent has been filled in.
    const ranges = (script.functions || []).flatMap(fn => fn.ranges || [])
      .sort((a, b) => (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset));
    for (const range of ranges) {
      const end = Math.min(range.endOffset, local.length);
      const flag = range.count > 0 ? 1 : 0;
      for (let at = range.startOffset; at < end; at += 1) local[at] = flag;
    }
    for (let at = 0; at < total.length; at += 1) if (local[at]) total[at] = 1;
  }
}

const rows = moduleFiles.map(name => {
  const map = painted.get(name);
  let executed = 0;
  for (let at = 0; at < map.length; at += 1) executed += map[at];
  return {
    name,
    percent: map.length === 0 ? 100 : (executed / map.length) * 100,
    lines: readFileSync(srcModules.find(m => m.file === name).path, 'utf8').split('\n').length,
  };
}).sort((a, b) => a.percent - b.percent);

const flagged = rows.filter(row => row.percent < THRESHOLD);

console.log(`Executed-bytes audit — ${profiles} coverage profiles from ${covDir}`);
console.log(`  modules                     ${rows.length}`);
console.log(`  never executed at all       ${rows.filter(row => row.percent === 0).length}`);
console.log(`  under ${String(THRESHOLD).padStart(2)}% executed            ${flagged.length}`);
console.log('');
if (flagged.length === 0) {
  console.log(`  nothing under ${THRESHOLD}%`);
} else {
  console.log('  executed  module                       lines');
  for (const row of flagged) {
    console.log(`  ${row.percent.toFixed(1).padStart(7)}%  ${row.name.padEnd(28)}${String(row.lines).padStart(5)}`);
  }
  console.log('');
  console.log('A module at or near 0% is REFERENCED by a suite but not exercised by it — the state');
  console.log('`imageStore.js` was in when a mutation run found all 167 of its mutants would survive.');
}
