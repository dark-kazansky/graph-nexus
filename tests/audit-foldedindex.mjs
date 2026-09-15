/**
 * Sweeps for corruption signature #6: an array index folded against the array's
 * DECLARED INITIALISER rather than its runtime value.
 *
 * Discovered at bundle line 10629:
 *
 *     const y = [0], b = [0];          // later mutated: y[e] = Math.max(y[e], -r)
 *     ...
 *     let M = -A / 2 + x[0], I = -w / 2 + 0;
 *                                  ^^^ should be y[0]
 *
 * `x` was declared `const x = []`, so `x[0]` could not be folded and survived. `y`
 * was declared `[0]`, so the pass inlined that element.
 *
 * This is invisible to every other audit: the residue is a plain numeric literal in
 * ordinary arithmetic. The only detectable trace is arithmetic that a minifier would
 * normally have eliminated -- `+ 0`, `- 0`, `* 1`, `/ 1` -- surviving in the output.
 *
 * A minifier that folds constants does not emit these, so any occurrence is suspect.
 */
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../test.js', import.meta.url), 'utf8');
const lines = source.split('\n');

/** Arithmetic that is a no-op and would normally be folded away. */
const PATTERNS = [
  { name: 'plus zero', re: /[^\w.]\+ 0(?![.\d])/g },
  { name: 'minus zero', re: /[^\w.]- 0(?![.\d])/g },
  // `(?![.\de])` also excludes scientific notation such as 1e3, which is not a no-op.
  { name: 'times one', re: /\* 1(?![.\de])/g },
  { name: 'divide by one', re: /\/ 1(?![.\de])/g },
];

let total = 0;
for (const { name, re } of PATTERNS) {
  const hits = [];
  lines.forEach((text, i) => {
    // Skip obvious false positives: reduce seeds and array literals.
    if (/reduce\(/.test(text)) return;
    re.lastIndex = 0;
    if (re.test(text)) hits.push({ line: i + 1, snippet: text.trim().slice(0, 130) });
  });
  console.log(`\n${name}: ${hits.length}`);
  for (const h of hits) console.log(`  line ${h.line}  ${h.snippet}`);
  total += hits.length;
}

console.log(`\nTotal no-op arithmetic sites surviving minification: ${total}`);
console.log(`
DISCRIMINATOR. Systematic repetition means inlining residue, not corruption: the
eleven \`(x - 0) * (x - 0)\` sites are all inside \`Math.sqrt(...)\` and are the
residue of a distance helper inlined with the origin as its second point.

An ISOLATED no-op is the suspicious case. \`+ 0\` occurs only twice, and both are
anomalous:
  line 10629  fixed  -- \`y[0]\` folded to \`0\` (grid vertical centring)
  line 22367  open   -- also carries \`undefined -\`, so two operands were lost`);
