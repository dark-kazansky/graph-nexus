/**
 * Declarations whose initialiser reads the name being declared.
 *
 * `const e = l.get(t) || b(t, !!e, !!n)` — the `e` inside the initialiser resolves to the `e` being
 * declared, which is in its temporal dead zone, so the statement throws `ReferenceError`. There is no
 * judgement to make: **this is always a bug**, and it is detectable without understanding any of the
 * surrounding code.
 *
 * WHY IT HAPPENS HERE. The minifier renamed a local to a name that the initialiser still needed from
 * an enclosing scope. Before renaming, `const cached = store.get(src) || load(src, !!wantHiRes, …)`
 * is fine; after renaming both `cached` and `wantHiRes` to `e`, the reference silently retargets to
 * the new local. This is the "module binding masked by a local" variant catalogued in GAPS section 3,
 * and this audit finds the subset of it that is mechanically provable.
 *
 * The repair is always the same shape — rename the local so the initialiser's reference resolves back
 * outward — but *which* outer binding was meant still has to come from context.
 *
 * Note the two limits. `var` is not reported: it hoists to `undefined` rather than throwing, so a
 * self-reference there is suspicious but not proof. And a function-valued initialiser that mentions
 * the name *inside a nested function body* is legitimate — recursion — so those are excluded.
 *
 * Usage: `npm run audit:selfref`
 */

import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../test.js', import.meta.url), 'utf8').split('\n');

/** Start of a `const`/`let` statement. Declarators are then split by hand — see below. */
const STATEMENT_START = /\b(const|let)\s+(?=[A-Za-z_$])/g;

/**
 * Splits a declarator list into `{ name, initialiser }` pairs.
 *
 * Done by scanning rather than by regex because the boundary is a comma **at nesting depth zero**.
 * A naive `[^;]*` capture swallows the whole list, which makes every ordinary multi-declarator
 * statement look self-referential:
 *
 *     const n = Object.keys(t), o = n.length;
 *
 * Here `n` inside `o`'s initialiser is perfectly legal — `n` is initialised by the time `o` is
 * evaluated. Treating the list as one initialiser reported this as an error, and produced 478 false
 * positives against 4 real ones before the scan was fixed.
 *
 * Strings are tracked so that a comma or bracket inside a literal does not shift the depth.
 */
function splitDeclarators(text) {
  const declarators = [];
  let depth = 0;
  let quote = null;
  let current = '';

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; current += ch; continue; }
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;

    // A depth-0 comma ends this declarator; a depth-0 semicolon ends the statement.
    if (depth === 0 && (ch === ',' || ch === ';')) {
      declarators.push(current);
      current = '';
      if (ch === ';') break;
      continue;
    }
    // Leaving the statement's own scope means the declaration list is over.
    if (depth < 0) { declarators.push(current); break; }
    current += ch;
  }
  if (current.trim()) declarators.push(current);

  return declarators
    .map(part => {
      const match = /^\s*([A-Za-z_$][\w$]*)\s*=\s*([\s\S]*)$/.exec(part);
      return match ? { name: match[1], initialiser: match[2] } : null;
    })
    .filter(Boolean);
}

/**
 * A self-reference that is genuinely a dead-zone read.
 *
 * Excluded:
 *   - recursion, where the name appears inside a nested function or arrow body;
 *   - property access on some other object, e.g. `x.e`;
 *   - the declared name appearing only as part of a longer identifier.
 */
/** Escapes a binding name for use inside a constructed RegExp. Minified code uses `$` freely, and an
 * unescaped `$` means end-of-input, which silently matches everything. */
const escapeForRegExp = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readsOwnName(rawName, initialiser) {
  const name = escapeForRegExp(rawName);
  const withoutNestedBodies = initialiser
    // Regex literals, before string stripping: `.replace(/"/g, "")` contains a lone quote that would
    // otherwise open a bogus string and corrupt everything after it.
    .replace(/\/(?:[^/\\\n]|\\.)+\/[gimsuy]*/g, 'REGEX')
    // Nested function bodies: a name used inside one is not evaluated now. Anything from the first
    // `=>` or `function` onward is a lazy scope — the artifact is beautified onto multiple lines, so
    // matching a balanced body on one line is not possible and truncating is both simpler and safer.
    .replace(/=>[\s\S]*$/, '=>')
    .replace(/function[\s\S]*$/, 'function')
    // String literals. `const x = cond ? "y" : "x"` is not a self-reference, but the quote characters
    // around `"x"` are non-word, so an unguarded word-boundary match treats it as one.
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '""')
    // Object-literal keys. In `const y = {x: a, y: b}.x` the `y:` is a property name, not a read of
    // the binding being declared.
    .replace(/\b[A-Za-z_$][\w$]*\s*:/g, 'KEY:');

  const reference = new RegExp(`(^|[^A-Za-z0-9_$.])${name}([^A-Za-z0-9_$]|$)`);
  if (!reference.test(withoutNestedBodies)) return false;

  // An arrow whose entire body is the name is still recursion-ish and not evaluated eagerly.
  if (new RegExp(`=>\\s*${name}\\b`).test(withoutNestedBodies)) return false;

  // SHADOWING BY A CALLBACK PARAMETER. `const t = list.map(t => t.id)` is legal: the inner `t` is the
  // arrow's own parameter, not the binding being declared. This is the largest false-positive source
  // after the declarator-list bug, because the minifier reuses short names aggressively and a
  // multi-line arrow body defeats the body-stripping above.
  const asSoleParameter = new RegExp(`(^|[^A-Za-z0-9_$.])${name}\\s*=>`);
  // Note the optional `?` on the leading-character group: as the FIRST parameter the name is preceded
  // only by `(`, which the pattern has already consumed, so requiring another character there misses
  // `const o = (o, i) => …` — a real case at 19461.
  // The trailing `=>` is essential: without it this matches the name as any ordinary CALL argument,
  // which excludes the genuine findings (`b(t, !!e, !!n)` would look like a parameter list).
  const asListedParameter = new RegExp(
    `\\(\\s*(?:[^)]*?[^A-Za-z0-9_$.])?${name}\\s*(?:,[^)]*)?\\)\\s*=>`,
  );
  const asFunctionParameter = new RegExp(`function[^(]*\\([^)]*\\b${name}\\b`);
  // Shorthand method in an object literal: `const s = { generate(o, s, …) { … } }`.
  const asMethodParameter = new RegExp(`\\{[^{}]*\\b\\w+\\s*\\([^)]*\\b${name}\\b[^)]*\\)\\s*\\{`);
  if (asSoleParameter.test(initialiser)
    || asListedParameter.test(initialiser)
    || asFunctionParameter.test(initialiser)
    || asMethodParameter.test(initialiser)) {
    return false;
  }

  return true;
}

const REGIONS = [
  { from: 1, to: 12424, name: 'core (ported)' },
  { from: 12425, to: 13288, name: 'combo manager' },
  { from: 13289, to: 14117, name: 'combo API' },
  { from: 14118, to: 14929, name: 'input/anim (ported)' },
  { from: 14930, to: 15559, name: 'chart controller' },
  { from: 15560, to: 16200, name: 'texture atlas / images' },
  { from: 16201, to: 18500, name: 'SVG/PDF export' },
  { from: 18501, to: 21688, name: 'WebGL renderer' },
  { from: 21689, to: 24500, name: 'chart API' },
  { from: 24501, to: 28537, name: 'interaction' },
  { from: 28538, to: 28823, name: 'registry (ported)' },
];
const regionOf = n => (REGIONS.find(r => n >= r.from && n <= r.to) || {}).name || '?';

const findings = [];

lines.forEach((text, index) => {
  STATEMENT_START.lastIndex = 0;
  let statement = STATEMENT_START.exec(text);

  while (statement) {
    const keyword = statement[1];
    const declarators = splitDeclarators(text.slice(STATEMENT_START.lastIndex));

    // Only a declarator that reads ITS OWN name is a dead-zone read. Names declared earlier in the
    // same list are already initialised and are therefore legitimate.
    declarators.forEach(({ name, initialiser }) => {
      if (readsOwnName(name, initialiser)) {
        findings.push({
          lineNumber: index + 1,
          keyword,
          name,
          region: regionOf(index + 1),
          text: text.trim(),
        });
      }
    });

    statement = STATEMENT_START.exec(text);
  }
});

console.log('Declarations that read their own name in their own initialiser\n');
console.log('Every one of these throws ReferenceError. No judgement required.\n');
console.log(`${findings.length} sites:\n`);

const byRegion = new Map();
findings.forEach(f => {
  if (!byRegion.has(f.region)) byRegion.set(f.region, []);
  byRegion.get(f.region).push(f);
});

[...byRegion.entries()].forEach(([region, group]) => {
  console.log(`  ${region} (${group.length}):`);
  group.forEach(f => {
    console.log(`    ${String(f.lineNumber).padStart(6)}  ${f.keyword} ${f.name}`);
    console.log(`            ${f.text.slice(0, 108)}`);
  });
  console.log('');
});

console.log(`To repair: rename the local so its initialiser's reference resolves outward again. Which
outer binding was meant comes from context — usually a parameter of the enclosing function with the
same original name. \`var\` declarations are NOT reported here: they hoist to \`undefined\` rather than
throwing, so a self-reference there is suspicious but not proof.`);
