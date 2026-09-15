/**
 * Mutation-test driver.
 *
 * Replaces the shell `m() { ... heredoc ... }` pattern, which proved unreliable in long batches:
 * a function body containing a heredoc, repeated a dozen times in one command, intermittently
 * produced no output at all and a timeout, with no indication of how far it had got.
 *
 * Usage:
 *   node mutate.mjs <targetFile> <smokeFile> <mutantsJson>
 *
 * `mutantsJson` is a JSON array of `[label, find, replace]`. `find` must occur exactly once in the
 * target, which is checked before anything is written — a mutant that cannot be applied is a
 * mutant that silently tested nothing.
 *
 * Guarantees, in order of importance:
 *  - the target is backed up in memory before the first mutation and rewritten from that backup
 *    after every run, including on a crash or a signal;
 *  - each run is killed after a timeout, so a mutant that turns a loop infinite is reported as
 *    killed rather than hanging the batch;
 *  - kill detection is an EXACT line match on the success banner. A substring match reports false
 *    survivals, because assertion messages contain the word "passed".
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const [target, smoke, mutantsJson, bannerArg] = process.argv.slice(2);

/**
 * The exact line a passing suite prints. Kill detection matches it whole (see the note above), so it
 * has to be the suite's own banner rather than a substring.
 *
 * The fifteen domain suites added for the last 164 modules print `suite-<name>: all assertions
 * passed` instead of the per-module `MODULE:` banner, because one suite covers eight to nineteen
 * modules and calling itself MODULE would be a lie. Against those, a hardcoded banner made every
 * mutant look like BASELINE FAILS — the driver reported nothing wrong, it simply refused to start,
 * which is the failure mode this file's own docstring warns about for substring matching. Passed as
 * an optional fourth argument so every existing call site keeps working unchanged.
 */
const BANNER = bannerArg || 'MODULE: all assertions passed';
const TIMEOUT_MS = 20000;
const original = readFileSync(target, 'utf8');

function restore() {
  writeFileSync(target, original);
}
process.on('exit', restore);
process.on('SIGINT', () => { restore(); process.exit(130); });

/** @returns {boolean} true when the suite passed */
function suitePasses() {
  const run = spawnSync(process.execPath, [smoke], {
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  return output.split('\n').some((line) => line === BANNER);
}

if (!suitePasses()) {
  console.log('BASELINE FAILS - not mutating');
  process.exit(1);
}
console.log('baseline OK');

let killed = 0;
const survivors = [];
for (const [label, find, replace] of JSON.parse(mutantsJson)) {
  const occurrences = original.split(find).length - 1;
  if (1 !== occurrences) {
    console.log(`SKIP     ${label}  (${occurrences} occurrences, need exactly 1)`);
    continue;
  }
  writeFileSync(target, original.replace(find, replace));
  const survived = suitePasses();
  restore();
  if (survived) {
    survivors.push(label);
    console.log(`SURVIVED ${label}`);
  } else {
    killed++;
    console.log(`killed   ${label}`);
  }
}
console.log(`\n${killed} killed, ${survivors.length} survived`);
if (survivors.length) console.log('survivors:', survivors.join(' | '));
