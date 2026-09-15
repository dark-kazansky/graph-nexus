/**
 * Audit for corruption signature 7: a function call replaced by a multiplication by an angle conversion factor.
 *
 * **BOTH DIRECTIONS.** The signature was originally defined as `* (180 / Math.PI)` only — radians to degrees, eight
 * sites. That missed the other half entirely: **`* (Math.PI / 180)`, degrees to radians, has 14 more sites**, and
 * most of them are corrupt. Six were bare statements discarding their result, one multiplies an object literal, and
 * one produces a number that the very next expression treats as a string. None of that was in the damage assessment
 * until this audit was widened.
 *
 * The lesson is about how the signature was written down: it was recorded as a *literal string to grep for* rather
 * than as the *idea* "an expression replaced by an angle conversion". A signature stated as one specific spelling
 * will only ever find that spelling.
 *
 * Some sites in both directions are legitimate conversions on a real angle. The rest are corruption: a call or
 * property access was replaced by an arithmetic expression, so the value becomes `NaN` (string or object operand) or
 * a number with properties read off it (`undefined`).
 *
 * The three tells, in order of confidence:
 *
 *   1. **A property is read off the result.** `(x * (180 / Math.PI)).id1` is always `undefined` — a number has no
 *      `.id1`. Certain corruption.
 *   2. **The operand is a string or function literal.** `"back" * (180 / Math.PI)` is `NaN`. Certain corruption.
 *   3. **The result is discarded.** A bare expression statement computes and throws away a number, so it cannot
 *      have been the author's intent. Certain corruption.
 *
 * A legitimate use assigns the result and takes its operand from something angle-shaped.
 *
 * Usage: `npm run audit:radians`
 */

import { readFileSync } from 'node:fs';

const SOURCE = new URL('../test.js', import.meta.url);
const lines = readFileSync(SOURCE, 'utf8').split('\n');

/** Both conversion factors. `radiansToDegrees` was the original signature; the reverse was missed. */
const FACTORS = [
  { label: 'radians->degrees', pattern: /\*\s*\(180\s*\/\s*Math\.PI\)/ },
  { label: 'degrees->radians', pattern: /\*\s*\(Math\.PI\s*\/\s*180\)/ },
];
const PATTERN = /\*\s*\((?:180\s*\/\s*Math\.PI|Math\.PI\s*\/\s*180)\)/;

/** Reads back from the operator to capture the operand expression. */
function operandBefore(text, operatorIndex) {
  let at = operatorIndex - 1;
  while (at >= 0 && /\s/.test(text[at])) at--;

  // A parenthesised or bracketed operand: walk back to its opener.
  if (text[at] === ')' || text[at] === ']') {
    const close = text[at];
    const open = close === ')' ? '(' : '[';
    let depth = 0;
    while (at >= 0) {
      if (text[at] === close) depth++;
      else if (text[at] === open) {
        depth--;
        if (depth === 0) break;
      }
      at--;
    }
  }

  // Then take the identifier chain leading into it.
  let start = at;
  while (start > 0 && /[\w$.'"[\]()]/.test(text[start - 1])) start--;

  return text.slice(start, operatorIndex).trim();
}

const findings = [];

lines.forEach((text, index) => {
  const match = PATTERN.exec(text);
  if (!match) return;

  const lineNumber = index + 1;
  const operand = operandBefore(text, match.index);

  // Everything after the closing paren of the conversion.
  const afterIndex = match.index + match[0].length;
  const after = text.slice(afterIndex);

  const reasons = [];

  // Tell 1: a property read on a number.
  if (/^\s*\)*\s*\./.test(after)) reasons.push('property read off the result');

  // Tell 2: a non-numeric operand.
  if (/^["']/.test(operand)) reasons.push('string operand, so the result is NaN');
  if (/^\(\s*\(\s*\)\s*=>/.test(operand) || /^\(\s*function\b/.test(operand)) {
    reasons.push('function operand, so the result is NaN');
  }

  // Tell 2b: an object or array literal operand. `{extend: true} * (Math.PI / 180)` is NaN.
  // The operand capture ends at the literal's closing brace, so the tell is a trailing `}` or
  // `]` with no matching opener inside what was captured.
  if (/[}\]]$/.test(operand) && !/^[[{]/.test(operand)) {
    reasons.push('object or array literal operand, so the result is NaN');
  }
  // Tell 3: the value goes nowhere.
  //
  // The original test required the conversion to be the whole statement. That missed three
  // shapes that also discard it, all present in the artifact:
  //   `cond && expr;`            a guarded expression statement
  //   `cond ? expr : other;`     a ternary used as a statement
  //   `(expr);`                  parenthesised
  // Detected by asking whether the statement has any *sink* — an assignment, a property key, or
  // an enclosing call — rather than by matching its shape.
  const trimmed = text.trim();
  const beforeOperator = trimmed.slice(0, trimmed.search(PATTERN));
  // An assignment is a LONE `=`. Comparison operators must not count as sinks: without this,
  // `"hi" === t && t * (Math.PI / 180);` reads as assigned because of the `=` inside `===`.
  const hasAssignment = /(^|[^=!<>])=(?!=)[^=][^;]*$/.test(beforeOperator);
  const hasPropertyKey = /[A-Za-z_$][\w$]*\s*:\s*[^;]*$/.test(beforeOperator);
  const hasSink = hasAssignment
    || hasPropertyKey
    || /[A-Za-z_$][\w$.]*\(\s*[^()]*$/.test(beforeOperator)
    || /\breturn\b[^;]*$/.test(beforeOperator);
  const isStatement = /;\s*$/.test(trimmed) && !hasSink;
  if (isStatement && reasons.length === 0) reasons.push('result discarded');
  // Tell 3b: the result becomes a property whose name is not angle-shaped. A conversion to
  // radians that lands in `{ zoom: … }` is not converting an angle. Semantic rather than
  // structural, so it is reported for review rather than asserted as corruption.
  const ANGLE_NAMES = /^(angle|rotation|rotate|theta|bearing|heading|direction|tilt|startAngle|endAngle|radians|degrees)$/i;
  // The key must be the NEAREST sink: an `=` between it and the operator means the key belongs
  // to something else. Without this, `const {angle: e, origin: n} = t, o = e * (Math.PI / 180)`
  // reads as "assigned to origin" when it is a legitimate conversion of a destructured angle.
  const keyMatch = /([A-Za-z_$][\w$]*)\s*:\s*[^;:=]*$/.exec(beforeOperator);
  if (keyMatch && reasons.length === 0 && !ANGLE_NAMES.test(keyMatch[1])) {
    reasons.push(`assigned to \`${keyMatch[1]}\`, which is not an angle`);
  }
  // Tell 5: the operand is used as an OBJECT elsewhere on the line, so multiplying it is NaN.
  // `const o = t * (Math.PI / 180)` alongside `t.viewOptions(…)` means `t` is the chart, not an
  // angle. This is the strongest semantic tell available from a single line.
  // Searched over a small WINDOW, not just this line: at 19850 the giveaway `t.viewOptions(…)`
  // sits on the following line. A single-line audit reported that site as a legitimate angle
  // conversion when the operand is the chart object and the result is a zoom level.
  if (/^[A-Za-z_$][\w$]*$/.test(operand) && reasons.length === 0) {
    const window = lines.slice(Math.max(0, index - 4), index + 5).join('\n');
    const usedAsObject = new RegExp(`\\b${operand}\\.[A-Za-z_$][\\w$]*\\s*\\(`);
    if (usedAsObject.test(window)) {
      reasons.push(`operand \`${operand}\` has methods called on it nearby, so it is an object and the result is NaN`);
    }
  }
  // Tell 4: the result is assigned and then used AS A STRING. A number is not a string, so
  // `String.prototype` calls or equality against a string literal prove the value was never
  // meant to be numeric.
  const named = /(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=[^=]*$/.exec(
    text.slice(0, match.index),
  );
  if (named && reasons.length === 0) {
    const name = named[1];
    const asString = new RegExp(
      `\\b${name}\\.(includes|startsWith|endsWith|toLowerCase|toUpperCase|split|trim|charAt)\\b`
      + `|["'][^"']*["']\\s*===?\\s*${name}\\b|\\b${name}\\s*===?\\s*["']`,
    );
    if (asString.test(after)) {
      reasons.push('result used as a string, so it was never a number');
    }
  }

  // Tell 1b: the result is assigned, and the variable then has a property read off it
  // LATER. Numbers carry no properties beyond a handful of methods, so any other access
  // means the value was never meant to be a number.
  const assigned = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^=]/.exec(
    text.slice(0, match.index),
  );
  if (assigned && reasons.length === 0) {
    const name = assigned[1];
    const NUMBER_MEMBERS = /^(toFixed|toString|toPrecision|valueOf|toExponential|toLocaleString)\b/;
    const reads = new RegExp(`\\b${name}\\.([A-Za-z_$][\\w$]*)`);
    for (let ahead = index + 1; ahead < Math.min(index + 25, lines.length); ahead++) {
      // Stop at what looks like the end of the enclosing function.
      if (/^\s{0,4}\}/.test(lines[ahead])) break;
      const read = reads.exec(lines[ahead]);
      if (read && !NUMBER_MEMBERS.test(read[1])) {
        reasons.push(`\`${name}.${read[1]}\` read at line ${ahead + 1}, `
          + 'so the value is not a number');
        break;
      }
    }
  }

  // Not a corrupt tell, but not clearly an angle either: a genuine conversion is
  // assigned or returned, not handed straight to a function.
  const passedAsArgument = /[(,]\s*$/.test(text.slice(0, match.index).replace(operand, ''))
    || /^\w+\(/.test(operand);

  findings.push({ lineNumber, operand, reasons, text: trimmed, passedAsArgument });
});

const corrupt = findings.filter(f => f.reasons.length > 0);
const review = findings.filter(f => f.reasons.length === 0 && f.passedAsArgument);
const legitimate = findings.filter(f => f.reasons.length === 0 && !f.passedAsArgument);

console.log(`Signature 7 — call replaced by "* (180 / Math.PI)"\n`);
console.log(`${findings.length} occurrences: ${corrupt.length} corrupt, `
  + `${review.length} needing review, ${legitimate.length} apparently legitimate\n`);

console.log('CORRUPT:');
corrupt.forEach(({ lineNumber, operand, reasons, text }) => {
  console.log(`  line ${lineNumber}`);
  console.log(`    operand : ${operand || '(none captured)'}`);
  console.log(`    reason  : ${reasons.join('; ')}`);
  console.log(`    source  : ${text.slice(0, 150)}${text.length > 150 ? '…' : ''}`);
});

console.log('\nNEEDS REVIEW (result passed straight to a call, not assigned):');
review.forEach(({ lineNumber, operand, text }) => {
  console.log(`  line ${lineNumber}  operand: ${operand || '(none)'}`);
  console.log(`    source  : ${text.slice(0, 150)}${text.length > 150 ? '…' : ''}`);
});

console.log('\nAPPARENTLY LEGITIMATE (angle conversion):');
legitimate.forEach(({ lineNumber, operand, text }) => {
  console.log(`  line ${lineNumber}  operand: ${operand || '(none)'}`);
  console.log(`    source  : ${text.slice(0, 150)}${text.length > 150 ? '…' : ''}`);
});

console.log(`\nTotal: ${corrupt.length} corrupt, ${review.length} to review, `
  + `${legitimate.length} legitimate.`);
