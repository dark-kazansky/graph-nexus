/**
 * Finds functions that are declared inside a scope and never referenced within it.
 *
 * WHY THIS FINDS LOST CODE. A nested function that nothing calls is one of two things: dead code
 * the original author left behind, or a **lost call site** — a call that corruption replaced with
 * something else. In this artifact the second is common, and such a function is unusually strong
 * evidence for reconstruction, because its body says what it produces and therefore what shape of
 * statement must have consumed it.
 *
 * This paid for itself immediately. `lv` declares `Vt` (builds the wait-spinner animation) and `Wt`
 * (draws the wait overlay), and calls neither. `lv` also holds exactly two damaged statements that
 * could have held those calls, and matching them by *what each function produces* recovered
 * `pushAnimation(Vt())` with corroboration from two directions. See GAPS.md.
 *
 * HOW SCOPES ARE DETERMINED. The artifact is beautified with a consistent two-space indent, which
 * is more reliable here than brace counting — braces appear inside template literals, regexes and
 * strings, and a miscount silently corrupts every scope after it. So a function declared at indent
 * `n` is taken to belong to the block delimited by the nearest enclosing lines at indent `n - 2`.
 *
 * Consequences worth knowing when reading the output:
 *
 *   - A function called only from a *deeper* nested scope still counts as referenced, because the
 *     inner scope's lines fall inside the enclosing block's range. Correct for our purposes.
 *   - A function referenced only from a *sibling* scope would be reported as dead. In JavaScript
 *     that cannot happen for a function declaration, since siblings cannot see each other's
 *     locals — so this is not a false-positive source.
 *   - Functions used as values (passed as callbacks, assigned, exported in an object literal) are
 *     referenced by name and so are correctly seen as live.
 *
 * Usage: `npm run audit:deadfns`
 */

import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../test.js', import.meta.url), 'utf8').split('\n');

const indentOf = text => {
  const match = /^ */.exec(text);
  return match[0].length;
};

/** `function name(` at any depth. */
const DECLARATION = /^(\s*)function (\w+)\s*\(/;

/**
 * The lines of the block enclosing a declaration at `lineIndex`.
 *
 * Walks outward to the nearest lines indented one level less: upward to the one that opens the
 * block, downward to the one that closes it.
 */
function enclosingBlock(lineIndex, indent) {
  const parentIndent = indent - 2;
  if (parentIndent < 0) return null; // top level: nothing encloses it

  let start = 0;
  for (let i = lineIndex - 1; i >= 0; i -= 1) {
    const text = lines[i];
    if (text.trim() === '') continue;
    if (indentOf(text) <= parentIndent) { start = i; break; }
  }

  let end = lines.length - 1;
  for (let i = lineIndex + 1; i < lines.length; i += 1) {
    const text = lines[i];
    if (text.trim() === '') continue;
    if (indentOf(text) <= parentIndent) { end = i; break; }
  }

  return { start, end };
}

const findings = [];

lines.forEach((text, index) => {
  const match = DECLARATION.exec(text);
  if (!match) return;

  const indent = match[1].length;
  const name = match[2];
  if (indent === 0) return; // module-level: referenced across the whole file, not our concern

  const block = enclosingBlock(index, indent);
  if (!block) return;

  const reference = new RegExp(`(^|[^A-Za-z0-9_$.])${name}([^A-Za-z0-9_$]|$)`);

  let references = 0;
  const referencedAt = [];
  for (let i = block.start; i <= block.end; i += 1) {
    if (i === index) continue; // the declaration itself is not a reference
    if (reference.test(lines[i])) {
      references += 1;
      referencedAt.push(i + 1);
    }
  }

  if (references === 0) {
    findings.push({
      name,
      lineNumber: index + 1,
      indent,
      blockStart: block.start + 1,
      blockEnd: block.end + 1,
      body: lines[index].trim(),
    });
  } else if (references === 1) {
    // Recorded separately: a single reference is fine, but it is also the shape you would see if
    // corruption had eaten one of two call sites, so it is worth a glance in damaged regions.
    findings.push({
      name,
      lineNumber: index + 1,
      indent,
      blockStart: block.start + 1,
      blockEnd: block.end + 1,
      body: lines[index].trim(),
      singleReferenceAt: referencedAt[0],
    });
  }
});

const dead = findings.filter(f => !f.singleReferenceAt);
const single = findings.filter(f => f.singleReferenceAt);

/** Regions whose corruption density makes a dead function more likely to be a lost call site. */
const REGIONS = [
  { from: 12425, to: 13325, name: 'combo manager' },
  { from: 13326, to: 14117, name: 'combo API' },
  { from: 14930, to: 15559, name: 'chart controller (lv)' },
];
const regionOf = lineNumber => {
  const hit = REGIONS.find(r => lineNumber >= r.from && lineNumber <= r.to);
  return hit ? hit.name : '';
};

console.log('Dead nested functions — each is either dead code or a LOST CALL SITE\n');

console.log(`Never referenced in their own scope: ${dead.length}`);
dead.forEach(f => {
  const region = regionOf(f.lineNumber);
  console.log(`  line ${String(f.lineNumber).padEnd(6)} ${f.name.padEnd(6)}`
    + ` scope ${String(f.blockStart).padStart(5)}-${String(f.blockEnd).padEnd(6)}`
    + (region ? `  [${region}]` : ''));
  console.log(`    ${f.body.slice(0, 120)}`);
});

console.log(`\nReferenced exactly once (glance only, not suspicious by itself): ${single.length}`);
single.slice(0, 20).forEach(f => {
  const region = regionOf(f.lineNumber);
  console.log(`  line ${String(f.lineNumber).padEnd(6)} ${f.name.padEnd(6)}`
    + ` used at ${String(f.singleReferenceAt).padEnd(6)}${region ? `  [${region}]` : ''}`);
});
if (single.length > 20) console.log(`  … ${single.length - 20} more`);

console.log(`
Reading a finding: look for a damaged statement in the same scope whose shape needs a value of
the type this function returns. A function that builds an animation pairs with a site that lost a
call to \`pushAnimation\`; one that emits layer primitives pairs with a site in a generate pass.
Pairing by *what the function produces* is what makes these recoverable.`);
