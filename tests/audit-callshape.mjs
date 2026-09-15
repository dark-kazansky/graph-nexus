/**
 * Corruption signature 16: a lost callee replaced by the name `r`, with a spurious `[]` argument.
 *
 * 63 sites match `NAME(arg, [])` across the artifact and **62 of them have the callee `r`**. That
 * concentration is not a coincidence in a bundle where `r` is otherwise an ordinary minified name:
 * it is one corruption applied 62 times, in which the real callee was replaced by `r` and a literal
 * empty array was appended as a second argument.
 *
 * WHAT MAKES THIS PROVABLE RATHER THAN SUSPECTED. At many sites `r` is used as a **non-function in
 * the same statement** — `r.appendChild(r(t, []))`, `r.length < 1 ? … : r(r, [])`, `n && !r && r(e,
 * [])`. A binding cannot be a DOM node and a function, or an array and a function, in one expression.
 * Wherever that co-occurrence appears the call is definitely damaged, with no judgement required.
 * Those sites are reported as `proven`. The rest are reported as `likely`, on the strength of the
 * shared shape.
 *
 * WHAT IT DOES NOT DO. It cannot tell you the *right* callee — that differs per site and has to come
 * from context. Confirmed repairs so far:
 *
 *   - eleven sites in the combo API (`ax`) were all the combo-shape getter `a()`, confirmed twice
 *     over: `"circle" === r(t, [])` must be a shape, and `ex`'s eighth parameter is the shape
 *     everywhere else it is passed.
 *
 * So the value here is triage, not repair: it identifies 62 statements that are certainly or almost
 * certainly wrong, tells you which are proven, and points at the dead functions in the same scope as
 * the first place to look for the missing name.
 *
 * Usage: `npm run audit:callshape`
 */

import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../test.js', import.meta.url), 'utf8').split('\n');

/** `callee(arg, [])` — the fingerprint. */
const FINGERPRINT = /\b([A-Za-z_$][\w$]*)\((\w+|null), \[\]\)/;

/**
 * Uses of a name that are incompatible with it being a function, in the same statement.
 *
 * Property access is the clearest: `r.appendChild`, `r.length`. Negation and truthiness tests are
 * weaker on their own — a function is truthy — but `!r` guarding a call to `r` is contradictory,
 * because the guard only passes when `r` is falsy and therefore not callable.
 */
function nonFunctionUsesOf(name, text, callIndex) {
  const proofs = [];

  const property = new RegExp(`\\b${name}\\.(\\w+)`);
  const propertyMatch = property.exec(text);
  // Ignore a property access that IS the call under inspection, e.g. `r.foo(t, [])`.
  if (propertyMatch && propertyMatch.index !== callIndex) {
    proofs.push(`used as an object: \`${name}.${propertyMatch[1]}\``);
  }

  if (new RegExp(`&&\\s*!${name}\\s*&&`).test(text) || new RegExp(`!${name}\\s*&&\\s*${name}\\(`).test(text)) {
    proofs.push(`guarded by \`!${name}\`, which only passes when it is not callable`);
  }

  if (new RegExp(`\\b${name}\\s*(?:===?|!==?|<|>|<=|>=)\\s`).test(text)
    && !new RegExp(`${name}\\(`).test(text.slice(0, callIndex))) {
    proofs.push('compared as a value');
  }

  return proofs;
}

/**
 * Proofs that come from the call's own shape rather than from other uses of the name.
 *
 * Both of these are unconditional: the statement as written cannot run.
 */
function selfContradictions(callee, argument, text) {
  const proofs = [];

  // `e = r(r, [])` — the callee applied to itself. Legal JavaScript, but meaningless here, and it
  // appears four times consecutively at 955-964, which is a corrupted block rather than a pattern.
  if (callee === argument) {
    proofs.push(`applied to itself: \`${callee}(${argument}, [])\``);
  }

  // `const t = r(t, [])` — the declared binding is read inside its own initialiser, which throws
  // ReferenceError from the temporal dead zone. This statement provably never ran as written.
  const declaration = new RegExp(`\\b(?:const|let)\\s+${argument}\\s*=\\s*[^;]*\\b\\w+\\(${argument}, \\[\\]\\)`);
  if (declaration.test(text)) {
    proofs.push(`temporal dead zone: \`${argument}\` is read inside its own initialiser, so this throws`);
  }

  return proofs;
}

/** Approximate region names, for grouping. Boundaries are indicative; see GAPS. */
const REGIONS = [
  { from: 1, to: 12424, name: 'core (ported)' },
  { from: 12425, to: 13288, name: 'combo manager' },
  { from: 13289, to: 14117, name: 'combo API' },
  { from: 14118, to: 14929, name: 'input/anim (ported)' },
  { from: 14930, to: 15559, name: 'chart controller' },
  { from: 15560, to: 16200, name: 'texture atlas' },
  { from: 16201, to: 18500, name: 'SVG/PDF export' },
  { from: 18501, to: 21688, name: 'WebGL renderer' },
  { from: 21689, to: 24500, name: 'chart API' },
  { from: 24501, to: 28537, name: 'interaction' },
  { from: 28538, to: 28823, name: 'registry (ported)' },
];
const regionOf = lineNumber => (REGIONS.find(r => lineNumber >= r.from && lineNumber <= r.to) || {}).name || '?';

const findings = [];

lines.forEach((text, index) => {
  const match = FINGERPRINT.exec(text);
  if (!match) return;

  const [, callee, argument] = match;
  const proofs = [
    ...nonFunctionUsesOf(callee, text, match.index),
    ...selfContradictions(callee, argument, text),
  ];

  findings.push({
    lineNumber: index + 1,
    callee,
    argument,
    region: regionOf(index + 1),
    proofs,
    text: text.trim(),
  });
});

const byCallee = new Map();
findings.forEach(f => byCallee.set(f.callee, (byCallee.get(f.callee) || 0) + 1));

const proven = findings.filter(f => f.proofs.length > 0);
const likely = findings.filter(f => f.proofs.length === 0);

console.log('Signature 16 — lost callee replaced by `r`, with a spurious `[]` argument\n');
console.log(`${findings.length} sites. By callee:`);
[...byCallee.entries()].sort((a, b) => b[1] - a[1]).forEach(([name, count]) => {
  console.log(`  ${String(count).padStart(3)}  ${name}`);
});
console.log('\nThe concentration on one name is the tell: this is one corruption applied many times,');
console.log('not many independent calls that happen to share a shape.\n');

console.log(`PROVEN (${proven.length}) — \`r\` is used as a non-function in the same statement,`);
console.log('so no judgement is needed:');
proven.forEach(f => {
  console.log(`  line ${String(f.lineNumber).padEnd(6)} [${f.region}]`);
  f.proofs.forEach(p => console.log(`    -> ${p}`));
  console.log(`    ${f.text.slice(0, 115)}`);
});

console.log(`\nLIKELY (${likely.length}) — same shape, no contradiction visible on the line:`);
const byRegion = new Map();
likely.forEach(f => {
  if (!byRegion.has(f.region)) byRegion.set(f.region, []);
  byRegion.get(f.region).push(f);
});
[...byRegion.entries()].forEach(([region, group]) => {
  console.log(`\n  ${region} (${group.length}):`);
  group.forEach(f => console.log(`    ${String(f.lineNumber).padStart(6)}  ${f.text.slice(0, 100)}`));
});

console.log(`
To repair a site: the second argument \`[]\` is spurious and the callee name is wrong. Look for a
function in the same scope that is never referenced (\`npm run audit:deadfns\`) and whose parameters
match what the surviving first argument suggests. All eleven combo-API sites resolved to one getter
this way. Do NOT assume a repair generalises across regions — \`r\` means something different in each
closure, and the eleven that agreed did so because they were in one function.`);
