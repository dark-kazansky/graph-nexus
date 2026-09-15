/**
 * Audit for corruption signature 10: an expression replaced by `X.lastIndexOf("✄")`.
 *
 * `✄` is the sub-id separator, and `lastIndexOf` on it is how the codebase splits `"node1✄glyph"` into its parts.
 * That is legitimate — but the same call also appears where an unrelated expression belonged, leaving a **character
 * index** where a count, a string, a boolean or a recursive call should be.
 *
 * The tell is how the result is used. A genuine call assigns it and then treats it as an index — compared against
 * `-1`, or fed to `slice`/`substring`. A corrupt one:
 *
 *   - **sums it** (`total + x.lastIndexOf("✄")`) — indices are not addends
 *   - **discards it** as a bare statement
 *   - **uses it as a condition** (`x.lastIndexOf("✄") && ...`) — index 0 is falsy and -1 is truthy, so a condition
 *     built on it is inverted as often as not
 *   - **calls it on a non-string** (`false.lastIndexOf(...)`)
 *   - **assigns it to a text property** (`{t: x.lastIndexOf("✄")}`)
 *
 * Unlike signatures 8 and 9 this one preserves only the **receiver**, not a whole argument, so reconstruction needs
 * the surrounding intent rather than just unwrapping.
 *
 * Usage: `npm run audit:subid`
 */

import { readFileSync } from 'node:fs';

const SOURCE = new URL('../test.js', import.meta.url);
const lines = readFileSync(SOURCE, 'utf8').split('\n');

const CALL = /([A-Za-z_$][\w$.]*|false|true|\d+)\s*\.lastIndexOf\("✄"\)/;

/** Receivers that cannot be strings, so the call is meaningless. */
const NON_STRING_RECEIVER = /^(false|true|\d+)$/;

const findings = [];

lines.forEach((text, index) => {
  const match = CALL.exec(text);
  if (!match) return;

  const receiver = match[1];
  const after = text.slice(match.index + match[0].length);
  const before = text.slice(0, match.index);
  const trimmed = text.trim();

  const reasons = [];

  if (NON_STRING_RECEIVER.test(receiver)) {
    reasons.push(`receiver \`${receiver}\` is not a string`);
  }
  if (/\+\s*$/.test(before)) reasons.push('summed, but an index is not an addend');
  if (/^\s*&&/.test(after)) reasons.push('used as a condition, where index 0 is falsy and -1 truthy');
  if (/:\s*$/.test(before)) reasons.push('assigned to a property expecting a value, not an index');

  // A bare statement: the whole line is the call and nothing consumes it.
  const isBareStatement = /^[^=]*\.lastIndexOf\("✄"\)\s*;\s*$/.test(trimmed)
    && !/\b(const|let|var|return)\b/.test(trimmed);
  if (isBareStatement && reasons.length === 0) reasons.push('result discarded');

  findings.push({ lineNumber: index + 1, receiver, reasons, text: trimmed });
});

const corrupt = findings.filter(f => f.reasons.length > 0);
const legitimate = findings.filter(f => f.reasons.length === 0);

console.log('Signature 10 — expression replaced by `X.lastIndexOf("✄")`\n');
console.log(`${findings.length} occurrences: ${corrupt.length} corrupt, `
  + `${legitimate.length} legitimate sub-id splitting\n`);

console.log('CORRUPT — only the receiver survives, so intent must come from context:');
corrupt.forEach(({ lineNumber, receiver, reasons, text }) => {
  console.log(`  line ${lineNumber}  receiver: ${receiver}`);
  reasons.forEach(r => console.log(`    -> ${r}`));
  console.log(`    source : ${text.slice(0, 150)}${text.length > 150 ? '…' : ''}`);
});

console.log('\nLEGITIMATE:');
legitimate.forEach(({ lineNumber, text }) => {
  console.log(`  line ${lineNumber}  ${text.slice(0, 120)}`);
});

console.log(`\nTotal: ${corrupt.length} corrupt, ${legitimate.length} legitimate.`);
