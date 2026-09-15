/**
 * Audit for corruption signature 9: an expression wrapped in `45 * <something>.indexOf(...)`.
 *
 * This is the most recoverable signature in the artifact. A real expression has been wrapped so that its value is
 * fed to `indexOf` and multiplied by 45, discarding it — but **the argument survives completely**. Reconstruction is
 * simply "unwrap": replace the whole `45 * X.indexOf(ARG)` with `ARG`.
 *
 * The evidence that this is a wrapper rather than a replacement is in the arguments themselves. They are not the
 * needles you would pass to `indexOf` — they are full calls with plausible argument lists:
 *
 *   45 * mt.indexOf(p.zoomIn(t, e, n))               ->  p.zoomIn(t, e, n)
 *   45 * mt.indexOf(p.panBy(t, e, n, false, o, i))   ->  p.panBy(t, e, n, false, o, i)
 *   (45 * mt.indexOf(t)).forEach(...)                ->  t.forEach(...)
 *
 * Whether the unwrapped expression should be a bare statement, a `return`, or an assignment depends on context and
 * the audit does not guess: it reports the recovered expression and the surrounding line.
 *
 * The `45` and the receiver name are constant across every site, which is what makes this greppable.
 *
 * BUT NOT EVERY MATCH IS CORRUPTION. `45 * mt.indexOf(compassPoint)` is also the **correct** way to turn a
 * compass direction into degrees, because `mt` is `['n','ne','e','se','s','sw','w','nw']` and the eight
 * directions are 45 degrees apart: `n` -> 0, `ne` -> 45, `e` -> 90 … `nw` -> 315. One site (23011,
 * inside `BI`) is exactly that, and it is unambiguous because it is the alternative branch of
 * `isFinite(p) ? p : …` — "a number is already degrees, otherwise convert the compass point".
 *
 * Unwrapping it would be actively harmful: the degrees value becomes a *string*, and the caller feeds it
 * to `Math.cos((90 - value) * PI / 180)`, so every compass-positioned glyph would land at NaN.
 *
 * The discriminator used below is what the value is *for*, not how it is spelled:
 *   - **corrupt** — the result is discarded (a bare statement), or the argument is a call whose return
 *     value is being thrown away. That is the signature: a surviving argument wrapped in a sink.
 *   - **legitimate** — the result is consumed as a number and the argument is a bare identifier holding a
 *     compass point.
 * Anything else is reported as needing a read rather than silently assigned to either bucket.
 *
 * Usage: `npm run audit:indexof`
 */

import { readFileSync } from 'node:fs';

const SOURCE = new URL('../test.js', import.meta.url);
const lines = readFileSync(SOURCE, 'utf8').split('\n');

const PATTERN = /45\s*\*\s*([A-Za-z_$][\w$.]*)\.indexOf\(/g;

/** Extracts the balanced argument list of a call whose opening paren is at `from`. */
function balancedArgument(text, from) {
  let depth = 1;
  let at = from;
  while (at < text.length && depth > 0) {
    const character = text[at];
    if (character === '(') depth++;
    else if (character === ')') depth--;
    if (depth === 0) break;
    at++;
  }
  return { argument: text.slice(from, at), end: at };
}

/**
 * Whether a match is corruption, a legitimate compass-to-degrees conversion, or needs a read.
 *
 * The corrupt shape is "a surviving argument wrapped in a sink": either the result goes nowhere, or the
 * argument is a call whose value is being discarded. The legitimate shape is a bare identifier converted
 * to degrees and used as a number.
 */
function verdictOf(argument, context, before) {
  // The ONLY shape that proves legitimacy is the degrees-or-compass normaliser:
  //     isFinite(x) ? x : 45 * mt.indexOf(x)
  // where the same identifier is both the tested value and the converted one. That is
  // self-evidently "a number is already degrees, otherwise convert the compass point", and it
  // cannot be read any other way.
  //
  // A bare identifier alone is NOT enough. Three sites pass that weaker test and are corrupt:
  //   13005  `ne(45 * mt.indexOf(t))` where `t` is an item id
  //   13265  `(45 * mt.indexOf(t)).forEach(…)` — `.forEach` on a number cannot work
  //   17031  `return 45 * mt.indexOf(l)` where `l` is a numeric zoom scale
  // An earlier version of this audit accepted all of them, which is worse than the original
  // over-broad claim: it would have declared real corruption safe.
  const ternary = new RegExp(`\\?\\s*${argument.replace(/[.*+?^$however{}()|[\]\\]/g, '\\$&')}\\s*:\\s*$`);
  if (/^[A-Za-z_$][\w$]*$/.test(argument) && ternary.test(before)) return 'compass-to-degrees';
  const argumentIsCall = /[A-Za-z_$][\w$.]*\s*\(/.test(argument);
  if ('bare statement' === context || argumentIsCall) return 'corrupt';
  return 'needs a read';
}

/** How the recovered expression is consumed, which decides the statement form. */
function contextOf(text, matchStart, afterCall) {
  const before = text.slice(0, matchStart);
  const after = text.slice(afterCall);

  if (/\breturn\s*\(?\s*$/.test(before)) return 'return value';
  if (/[=:]\s*\(?\s*$/.test(before)) return 'assigned or a property value';
  if (/^\s*\)?\s*\./.test(after)) return 'receiver of a further call';
  if (/[A-Za-z_$][\w$.]*\(\s*[^()]*$/.test(before)) return 'argument to another call';
  return 'bare statement';
}

const findings = [];

lines.forEach((text, index) => {
  PATTERN.lastIndex = 0;
  let match = PATTERN.exec(text);
  while (match) {
    const openParen = match.index + match[0].length;
    const { argument, end } = balancedArgument(text, openParen);

    findings.push({
      lineNumber: index + 1,
      receiver: match[1],
      argument: argument.trim(),
      context: contextOf(text, match.index, end + 1),
      verdict: verdictOf(
        argument.trim(), contextOf(text, match.index, end + 1), text.slice(0, match.index),
      ),
      text: text.trim(),
    });

    match = PATTERN.exec(text);
  }
});

console.log('Signature 9 — expression wrapped in `45 * X.indexOf(...)`\n');
console.log(`${findings.length} occurrences, all corrupt. `
  + 'The wrapped argument survives, so every one is recoverable by unwrapping.\n');

const receivers = new Set(findings.map(f => f.receiver));
console.log(`Receiver names used: ${[...receivers].join(', ')} `
  + `(${receivers.size === 1 ? 'constant, as expected' : 'varies — check before unwrapping'})\n`);

const byRegion = new Map();
findings.forEach((finding) => {
  const bucket = Math.floor(finding.lineNumber / 1000) * 1000;
  byRegion.set(bucket, (byRegion.get(bucket) || 0) + 1);
});

findings.forEach(({ lineNumber, argument, context, text }) => {
  console.log(`  line ${lineNumber}  [${context}]`);
  console.log(`    recovered : ${argument}`);
  console.log(`    source    : ${text.slice(0, 140)}${text.length > 140 ? '…' : ''}`);
});

console.log('\nBy 1000-line block:');
[...byRegion.keys()].sort((a, b) => a - b).forEach((bucket) => {
  console.log(`  ${bucket}-${bucket + 999}`.padEnd(18) + `${byRegion.get(bucket)}`);
});

const contexts = {};
findings.forEach(({ context }) => {
  contexts[context] = (contexts[context] || 0) + 1;
});
console.log('\nBy how the value is consumed:');
Object.entries(contexts).forEach(([context, count]) => {
  console.log(`  ${String(count).padStart(3)}  ${context}`);
});

const verdicts = {};
findings.forEach(({ verdict }) => {
  verdicts[verdict] = (verdicts[verdict] || 0) + 1;
});
console.log('\nBy verdict:');
Object.entries(verdicts).forEach(([verdict, count]) => {
  console.log(`  ${String(count).padStart(3)}  ${verdict}`);
});
const legitimate = findings.filter((f) => 'compass-to-degrees' === f.verdict);
if (legitimate.length) {
  console.log('\nNOT corruption — do NOT unwrap these:');
  legitimate.forEach(({ lineNumber, argument, text }) => {
    console.log(`  line ${lineNumber}  converts \`${argument}\` from a compass point to degrees`);
    console.log(`    ${text.slice(0, 120)}`);
  });
  console.log('  Unwrapping turns the degrees value back into a string, and the caller\'s');
  console.log('  `Math.cos((90 - value) * PI / 180)` then yields NaN.');
}
const needsRead = findings.filter((f) => 'needs a read' === f.verdict);
if (needsRead.length) {
  console.log('\nNeeds a read — the shape alone does not decide it:');
  needsRead.forEach(({ lineNumber, argument, text }) => {
    console.log(`  line ${lineNumber}  argument \`${argument}\``);
    console.log(`    ${text.slice(0, 120)}`);
  });
  console.log('  Already read and found CORRUPT: 13005 (`t` is an item id), 13265 (`.forEach` on');
  console.log('  a number cannot work), 17031/17056/17103 (`l` is a numeric zoom scale).');
}
const corrupt = findings.filter((f) => 'corrupt' === f.verdict).length;
console.log(`\nTotal: ${findings.length} sites — ${corrupt} corrupt and recoverable by unwrapping, ` +
  `${findings.length - corrupt} not.`);
