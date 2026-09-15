/**
 * Audit for corruption signature 8: an expression replaced by an unrelated type-guard fragment.
 *
 * This is the worst signature found so far, and unlike the others it is often **unreconstructible**. Where the
 * earlier signatures lose a single token — a callee, an index, a property name — this one substitutes a whole
 * expression with a boilerplate type check lifted from somewhere else in the bundle. There is no residue of the
 * original at all.
 *
 * Four fragment shapes recur:
 *
 *   A. `"[object Date]" === Object.prototype.toString.call(x)`
 *   B. `x >>> 0 === parseFloat(x)`
 *   C. `!("object" != typeof x || null === x || x instanceof Date || Array.isArray(x))`
 *   D. `Object.prototype.hasOwnProperty.call(x, y)`
 *
 * All four legitimately appear in this codebase — they are how it tests for dates, integers, plain objects and own
 * properties. So presence alone proves nothing. What proves corruption is the fragment's result being **used as
 * something other than a boolean**:
 *
 *   - destructured (`const {size: {width}} = <fragment>`)
 *   - arithmetic on it (`<fragment> / 2`)
 *   - a property read off it (`<fragment>.width`)
 *   - discarded as a bare statement
 *
 * Usage: `npm run audit:fragments`
 */

import { readFileSync } from 'node:fs';

const SOURCE = new URL('../test.js', import.meta.url);
const lines = readFileSync(SOURCE, 'utf8').split('\n');

const FRAGMENTS = [
  { name: 'A: Date tag check', pattern: /"\[object Date\]"\s*===\s*Object\.prototype\.toString\.call/ },
  { name: 'B: integer check', pattern: />>>\s*0\s*===\s*parseFloat/ },
  { name: 'C: plain-object check', pattern: /instanceof Date \|\| Array\.isArray/ },
  { name: 'D: own-property check', pattern: /Object\.prototype\.hasOwnProperty\.call/ },
];

/** Ways a boolean result gets misused, each a proof of corruption. */
const MISUSES = [
  {
    reason: 'destructured, so a boolean is being read as an object',
    // `const {...} = <something containing the fragment>`
    test: text => /(?:const|let|var)\s*\{[^}]*\}\s*=/.test(text),
  },
  {
    reason: 'arithmetic applied to a boolean',
    test: (text, at) => /^\s*\)*\s*[-+*/%]\s*[\w(]/.test(text.slice(at)),
  },
  {
    reason: 'property read off a boolean',
    test: (text, at) => /^\s*\.\s*[A-Za-z_$]/.test(text.slice(at)),
  },
];

/**
 * The fragment is a predicate handed to an array method, which is exactly what these
 * checks are for. Legitimate however the surrounding line reads.
 */
const isPredicateArgument = (text, at) => {
  const before = text.slice(0, at);
  return /=>\s*!?\(?$/.test(before.replace(/\s+$/, ''))
    && /\.(filter|some|every|find|findIndex|findLast)\s*\(/.test(before);
};

/**
 * Recovers the operand a fragment was wrapped around.
 *
 * This is what makes signature 8 tractable. Fragments A and B name their operand **twice** —
 * `x >>> 0 === parseFloat(x)` and `"[object Date]" === Object.prototype.toString.call(x) && !ht(x.getTime())` —
 * so the operand survives the substitution even though the surrounding expression does not. Replacing the whole
 * fragment with its operand is very often the original code.
 */
function recoverOperand(text, fragmentName, matchIndex) {
  if (fragmentName.startsWith('B')) {
    // `<operand> >>> 0 === parseFloat(<operand>)`; the operand precedes the shift.
    const upToShift = text.slice(0, matchIndex);
    let at = upToShift.length - 1;
    while (at >= 0 && /\s/.test(upToShift[at])) at--;

    // Walk back over a balanced tail, then the identifier chain leading into it.
    if (upToShift[at] === ')' || upToShift[at] === ']') {
      const close = upToShift[at];
      const open = close === ')' ? '(' : '[';
      let depth = 0;
      while (at >= 0) {
        if (upToShift[at] === close) depth++;
        else if (upToShift[at] === open) { depth--; if (depth === 0) break; }
        at--;
      }
    }
    let start = at;
    while (start > 0 && /[\w$.]/.test(upToShift[start - 1])) start--;
    return upToShift.slice(start).trim().replace(/^\(/, '');
  }

  if (fragmentName.startsWith('A')) {
    // `Object.prototype.toString.call(<operand>)`
    const call = /Object\.prototype\.toString\.call\(/.exec(text.slice(matchIndex));
    if (!call) return null;
    const from = matchIndex + call.index + call[0].length;
    let depth = 1;
    let at = from;
    while (at < text.length && depth > 0) {
      if (text[at] === '(') depth++;
      else if (text[at] === ')') depth--;
      if (depth === 0) break;
      at++;
    }
    return text.slice(from, at).trim();
  }

  return null;
}

const findings = [];

lines.forEach((text, index) => {
  FRAGMENTS.forEach(({ name, pattern }) => {
    const match = pattern.exec(text);
    if (!match) return;

    const lineNumber = index + 1;
    const trimmed = text.trim();

    // Where the fragment's enclosing expression plausibly ends: scan forward past its parens.
    let at = match.index;
    let depth = 0;
    let seenOpen = false;
    while (at < text.length) {
      if (text[at] === '(') { depth++; seenOpen = true; }
      else if (text[at] === ')') {
        depth--;
        if (seenOpen && depth <= 0) { at++; break; }
      }
      at++;
    }

    // A predicate passed to filter/some/every is the fragment's proper home.
    if (isPredicateArgument(text, match.index)) {
      findings.push({ lineNumber, fragment: name, reasons: [], text: trimmed, review: false });
      return;
    }

    const reasons = MISUSES
      .filter(({ test }) => test(text, at))
      .map(({ reason }) => reason);

    // A `&&` chain ending in an assignment or a call is the codebase's normal guard
    // idiom, not corruption -- the fragment really is being used as a boolean there.
    const isGuardIdiom = /&&/.test(trimmed) && /\([^)]*=[^=][^)]*\)\s*;?\s*$/.test(trimmed);

    // The fragment sits inside a call's argument list. The call still happens, so
    // nothing is discarded, but a type-check boolean is rarely a sensible argument.
    const asArgument = /[A-Za-z_$][\w$.]*\(\s*[^()]*$/.test(text.slice(0, match.index));

    // A bare statement: the whole line is the expression and it goes nowhere.
    const before = trimmed.slice(0, Math.max(0, match.index - text.indexOf(trimmed)));
    const assignsOrTests = /[=?:]|\b(if|while|return)\b/.test(before);

    /*
     * The decisive test for a discarded result. A statement that performs an assignment
     * somewhere is doing work, however convoluted — a guard chain or a ternary whose
     * branches assign. A statement with no assignment anywhere computes a boolean and
     * throws it away, which no author writes on purpose.
     *
     * Assignment operators only: `==`, `===`, `!=`, `>=` and friends are comparisons.
     */
    const performsAssignment = /[^=!<>+\-*/%&|^]=[^=]/.test(trimmed);

    if (!assignsOrTests && !isGuardIdiom && !asArgument && !performsAssignment
      && /;\s*$/.test(trimmed) && reasons.length === 0) {
      reasons.push('result discarded as a bare statement');
    }

    findings.push({
      lineNumber, fragment: name, reasons, text: trimmed,
      review: reasons.length === 0 && asArgument && !isGuardIdiom,
      operand: recoverOperand(text, name, match.index),
    });
  });
});

const corrupt = findings.filter(f => f.reasons.length > 0);
const review = findings.filter(f => f.reasons.length === 0 && f.review);
const legitimate = findings.filter(f => f.reasons.length === 0 && !f.review);

console.log('Signature 8 — expression replaced by a type-guard fragment\n');
console.log(`${findings.length} fragment occurrences: ${corrupt.length} misused (corrupt), `
  + `${review.length} to review, ${legitimate.length} used as booleans (legitimate)\n`);

const byLine = new Map();
corrupt.forEach((finding) => {
  if (!byLine.has(finding.lineNumber)) byLine.set(finding.lineNumber, []);
  byLine.get(finding.lineNumber).push(finding);
});

console.log('CORRUPT — the surrounding expression is lost, but the operand is usually recoverable:');
[...byLine.keys()].sort((a, b) => a - b).forEach((lineNumber) => {
  const group = byLine.get(lineNumber);
  console.log(`  line ${lineNumber}`);
  group.forEach(({ fragment, reasons, operand }) => {
    console.log(`    ${fragment}`);
    reasons.forEach(reason => console.log(`      -> ${reason}`));
    if (operand) console.log(`      recovered operand: ${operand}`);
  });
  console.log(`    source : ${group[0].text.slice(0, 160)}`
    + `${group[0].text.length > 160 ? '…' : ''}`);
});

console.log('\nNEEDS REVIEW — fragment passed as a call argument:');
review.forEach(({ lineNumber, fragment, text, operand }) => {
  console.log(`  line ${lineNumber}  ${fragment}`);
  if (operand) console.log(`    recovered operand: ${operand}`);
  console.log(`    source : ${text.slice(0, 160)}${text.length > 160 ? '…' : ''}`);
});

const legitimateByFragment = {};
legitimate.forEach(({ fragment }) => {
  legitimateByFragment[fragment] = (legitimateByFragment[fragment] || 0) + 1;
});

console.log('\nLEGITIMATE, by fragment shape:');
Object.entries(legitimateByFragment).forEach(([fragment, count]) => {
  console.log(`  ${count.toString().padStart(3)}  ${fragment}`);
});

const affectedLines = byLine.size;
console.log(`\nTotal: ${corrupt.length} misuses across ${affectedLines} lines, `
  + `plus ${review.length} to review.`);
const recoverable = [...corrupt, ...review].filter(f => f.operand).length;
console.log(`${recoverable} of those have a recoverable operand, because fragments A and B `
  + 'name their operand twice.');
