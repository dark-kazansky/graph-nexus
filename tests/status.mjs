/**
 * Prints a one-screen progress summary, and can write it back into `PROGRESS.md`.
 *
 * Written because the hand-typed "Where things stand" table had drifted badly: it claimed `GAPS.md` was 8,369
 * lines when it was 11,422, and twenty-eight persisted suites when there were fifty-nine. Same failure as the
 * hand-maintained "still unprotected" list that `audit-suites.mjs` replaced, and the hand-maintained remaining-work
 * list in `## Next`. Anything restated by hand alongside the thing it describes will drift, so this is derived.
 *
 * Every figure here comes from the tree itself:
 *   - module and line counts        -> `src/`
 *   - suite coverage                -> which `tests/*.mjs` reference `../src/<module>.js` (same rule as
 *                                      `audit-suites.mjs`, static and dynamic imports both)
 *   - porting percentages           -> parsed from `npm run audit:coverage`, the provenance-claim audit
 *   - mutation totals               -> parsed from the per-module table in `PROGRESS.md`, the one place those
 *                                      counts are recorded as they are earned
 *   - suite count                   -> the `test` chain in `package.json`
 *
 * Usage:
 *   node tests/status.mjs            print the summary
 *   node tests/status.mjs --write    also replace the block between the STATUS markers in PROGRESS.md
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { listSrcModules, referencedModules } from './srcModules.mjs';

const BEGIN = '<!-- BEGIN GENERATED STATUS -->';
const END = '<!-- END GENERATED STATUS -->';

// --- the tree -------------------------------------------------------------------------------------
// `src/` moved from flat to domain folders; `listSrcModules` walks it recursively and excludes the
// barrel and the `src/data/` tables, which is the same set this figure has always counted.
const modules = listSrcModules();
const moduleFiles = modules.map(m => m.file);
const pathOf = new Map(modules.map(m => [m.file, m.path]));
/** Newline count, matching `wc -l`, so figures agree with the ones quoted elsewhere in the docs. */
const linesOf = (path) => {
  const text = readFileSync(path, 'utf8');
  let count = 0;
  for (const character of text) if (character === '\n') count += 1;
  return count;
};
const moduleLines = new Map(modules.map(m => [m.file, linesOf(m.path)]));
const totalModuleLines = [...moduleLines.values()].reduce((sum, n) => sum + n, 0);

// --- suite coverage, by the same rule `audit-suites.mjs` uses -------------------------------------
const suiteFiles = readdirSync('tests').filter(name => name.endsWith('.mjs'));
const covered = new Set();
for (const file of suiteFiles) {
  for (const target of referencedModules(readFileSync(`tests/${file}`, 'utf8'))) {
    if (moduleLines.has(target)) covered.add(target);
  }
}
const coveredLines = [...covered].reduce((sum, file) => sum + moduleLines.get(file), 0);

// --- the barrel -----------------------------------------------------------------------------------
// Importing it rather than counting `export` statements, so this doubles as a smoke check that the whole tree
// still loads. A failure here is worth more than the number.
let exportCount = 0;
let barrelError = null;
try {
  exportCount = Object.keys(await import('../src/index.js')).length;
} catch (error) {
  barrelError = error;
}

// --- the suite chain -----------------------------------------------------------------------------
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
const chainEntries = scripts.test.split('&&').length;

// --- porting, from the provenance audit ----------------------------------------------------------
const coverageReport = execFileSync('node', ['tests/audit-coverage.mjs'], { encoding: 'utf8' });
const portingLine = coverageReport
  .split('\n').find(line => line.trim().startsWith('ported')) || '';
const portingNumbers = [...portingLine.matchAll(/(\d+)\/(\d+)\s*=\s*([\d.]+)%/g)];
// A function resolved by a recorded decision is ACCOUNTED FOR but not ported, and the two have to be
// reported separately or one of them lies. `le` — the dropped `Object.assign` polyfill — is the only one,
// and rolling it into "ported" would claim code that deliberately does not exist.
const decidedLine = coverageReport
  .split('\n').find(line => line.trim().startsWith('resolved by decision')) || '';
const decidedFunctions = Number((decidedLine.match(/(\d+)\/\d+/) || [0, 0])[1]);
const [functionsPorted, portingFunctions] = portingNumbers[0]
  ? [Number(portingNumbers[0][1]), Number(portingNumbers[0][2])] : [0, 0];
const [artifactPorted, artifactTotal] = portingNumbers[1]
  ? [Number(portingNumbers[1][1]), Number(portingNumbers[1][2])] : [0, 0];

// --- mutation totals, from the per-module table in PROGRESS.md ------------------------------------
// Rows read `| \`module.js\` | 3 | \`suite.mjs\` | 68, 1 equivalent |`. The mutant count is the first number
// in the last cell; survivors are recorded as "N equivalent", "N dead code" or "0 survived".
const progressText = readFileSync('PROGRESS.md', 'utf8');
let mutantsRun = 0;
let mutantsExplained = 0;
/** Survivors neither killed nor argued equivalent — see the note where this is parsed. */
let mutantsUnresolved = 0;
let mutationRows = 0;
for (const line of progressText.split('\n')) {
  const cells = line.split('|').map(cell => cell.trim());
  if (cells.length < 6) continue;
  const target = cells[1];
  const verdict = cells[4];
  if (!/^`[A-Za-z0-9_]+\.js`$/.test(target)) continue;
  const count = verdict.match(/^(\d+),/);
  if (!count) continue;
  mutationRows += 1;
  mutantsRun += Number(count[1]);
  const explained = verdict.match(/(\d+)\s+(?:equivalent|dead code|unobservable|unseparated)/);
  if (explained) mutantsExplained += Number(explained[1]);
  // A survivor that is NOT explained. Until this was added, `killPct` was computed as
  // `(run - explained) / run`, which silently counted every unexplained survivor as a kill — so a row
  // reading "58, 5 equivalent + 7 unresolved" reported 91% killed when the true figure was 79%. That is
  // the same failure the coverage audit made twice and this file warns about below: a metric that can
  // recognise evidence of success and not evidence of failure. `unresolved` is the word to use in a
  // verdict cell for a survivor that is neither killed nor argued away.
  const unresolved = verdict.match(/(\d+)\s+unresolved/);
  if (unresolved) mutantsUnresolved += Number(unresolved[1]);
}

// --- assemble ------------------------------------------------------------------------------------
const pct = (part, whole) => (whole === 0 ? 0 : (part / whole) * 100);
/**
 * One decimal place, and **never a rounded-up 100%**.
 *
 * `toFixed(1)` turned 99.958% into "100.0%", so the artifact-lines row claimed completeness next to
 * `26,044 / 26,055` — numbers that visibly do not add up. In a file whose whole point is that a metric
 * must not read as further along than the work is, a bar rounding to 100% is the worst available lie: it
 * is the one figure a reader takes at face value. Anything short of the whole caps at 99.9%.
 */
const show = (value) => `${(value < 100 ? Math.min(value, 99.9) : 100).toFixed(1)}%`;
const bar = (value, width = 24) => {
  const filled = Math.round((value / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
};
const commas = value => value.toLocaleString('en-US');

// Lines, by the same rule as functions: ported PLUS resolved by decision is what "accounted for" means.
// Counting only ported lines against the full total, under a label saying "accounted for", excluded the 11
// decided lines from the numerator while keeping them in the denominator -- so the row could never reach
// 100% and the shortfall looked like unfinished work.
const decidedLines = Number((decidedLine.match(/(\d+)\/\d+\s*=\s*[\d.]+%\s*$/) || [0, 0])[1]);
const artifactAccounted = artifactPorted + decidedLines;
const reconstructionPct = pct(artifactAccounted, artifactTotal);
const functionsAccounted = functionsPorted + decidedFunctions;
const functionPct = pct(functionsAccounted, portingFunctions);
const moduleCoveragePct = pct(covered.size, moduleFiles.length);
const lineCoveragePct = pct(coveredLines, totalModuleLines);
const killPct = pct(mutantsRun - mutantsExplained - mutantsUnresolved, mutantsRun);

const rows = [
  ['Reconstruction — artifact lines accounted for', reconstructionPct,
    `${commas(artifactAccounted)} / ${commas(artifactTotal)} lines`
      + ` (${commas(artifactPorted)} ported, ${commas(decidedLines)} dropped by decision)`],
  ['Reconstruction — functions accounted for', functionPct,
    `${commas(functionsAccounted)} / ${commas(portingFunctions)} functions`
      + ` (${commas(functionsPorted)} ported, ${decidedFunctions} dropped by decision)`],
  ['Behavioural coverage — modules with a standing suite', moduleCoveragePct,
    `${covered.size} / ${moduleFiles.length} modules`],
  ['Behavioural coverage — source lines under a suite', lineCoveragePct,
    `${commas(coveredLines)} / ${commas(totalModuleLines)} lines`],
];

const block = [
  BEGIN,
  '',
  `_Generated by \`npm run status\`. Do not edit by hand — every figure is derived from the tree._`,
  '',
  '| | progress | | |',
  '|---|---|---|---|',
  ...rows.map(([label, value, detail]) => `| ${label} | \`${bar(value)}\` | **${show(value)}** | ${detail} |`),
  '',
  '**Phase 1, reconstruction: closed by line.** Every line of every function in the artifact is now'
    + ' accounted',
  'for: ported, or resolved by a recorded decision. `VI` — the 812-line chart controller and the last one'
    + ' open',
  '— is ported by decomposition across nine slices, closed by `src/chartApi.js`. **100% by line is not'
    + ' 100%',
  'semantically:** fourteen chart API members have no surviving implementation and sit behind seams that'
    + ' throw,',
  'and the same caveat applies to the honest partials listed in `GAPS.md`. See `### How complete is it?`.',
  '',
  `**Phase 2, behavioural verification: in progress.** ${covered.size} of ${moduleFiles.length} modules have a`,
  `suite that runs on every \`npm test\`. The line figure is the honest one, since modules range from 50 to`,
  `nearly 2,000 lines. ${moduleFiles.length - covered.size} modules remain; run \`npm run audit:suites\` for the`,
  'list in fan-in order.',
  '',
  '| | |',
  '|---|---|',
  // The sentence about the remaining modules used to claim they had ALL been mutation-tested under the
  // earlier protocol. That was true when the covered set and the mutation-tested set were the same modules;
  // it stopped being true as soon as suites were added for modules that were never mutation-tested at all,
  // and it then overstated verification in exactly the way `## The coverage metric was wrong` warns about.
  // Neither this script nor any audit can tell the two groups apart, so the honest figure is the count and
  // the honest claim is that the evidence varies.
  `| Mutation testing | **${commas(mutantsRun)}** mutants across the ${mutationRows} modules whose runs are `
    + `tabulated below, **${show(killPct)}** killed; ${mutantsExplained} were proved equivalent or `
    + `dead code${mutantsUnresolved
      ? `, and **${mutantsUnresolved} survived unexplained** — neither killed nor argued away, listed as `
        + '`unresolved` in the rows below'
      : ''}. The other ${covered.size - mutationRows} covered modules have **not** been mutation-tested `
    + 'under the current protocol: some were tested under the earlier one, which deleted the suite afterwards '
    + 'and left its evidence as prose in `GAPS.md`, and the rest carry a suite but no mutation evidence. '
    + 'Nothing here can tell those two groups apart — treat the distinction as unknown per module |',
  `| Suites in the \`npm test\` chain | **${chainEntries}** |`,
  `| Modules in \`src/\` | ${commas(moduleFiles.length)} (plus the \`index.js\` barrel) |`,
  `| Exports from \`src/index.js\` | ${barrelError ? `**BARREL FAILED TO LOAD: ${barrelError.message}**` : commas(exportCount)} |`,
  `| Reconstructed source lines | ${commas(totalModuleLines)} |`,
  `| Artifact lines | ${commas(linesOf('test.js'))} |`,
  `| \`GAPS.md\` | ${commas(linesOf('GAPS.md'))} lines |`,
  `| Audit scripts | ${readdirSync('tests').filter(f => f.startsWith('audit-')).length}, `
    + 'plus the `mutate.mjs` driver, the `build-mapping.mjs` generator, the `rank-unmeasured.mjs` and '
    + '`rank-firstwave.mjs` queues, the `gaps-index.mjs` index and this script |',
  '',
  END,
].join('\n');

console.log(block.replace(new RegExp(`${BEGIN}\\n|\\n${END}`, 'g'), ''));

if (process.argv.includes('--write')) {
  const start = progressText.indexOf(BEGIN);
  const finish = progressText.indexOf(END);
  if (start === -1 || finish === -1) {
    console.error(`\nCannot write: PROGRESS.md has no ${BEGIN} / ${END} markers. Add them and re-run.`);
    process.exit(1);
  }
  writeFileSync('PROGRESS.md', progressText.slice(0, start) + block + progressText.slice(finish + END.length));
  console.log('\nPROGRESS.md status block updated.');
}
