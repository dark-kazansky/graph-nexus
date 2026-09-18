/**
 * An index of every artifact identifier already recovered in `src/`.
 *
 * WHY THIS EXISTS. Three times this session I recorded something as unknown or unrecoverable after
 * searching a scope I had chosen, and the answer was outside it. The worst case: I declared `ex`'s lost
 * fourth argument unrecoverable, and the two constants that settle it (`wp`, `Mp`) were **already ported,
 * correctly named, and exported** from `comboPacking.js`. The 172 modules in `src/` are themselves an
 * index of what has been recovered, and I was not consulting it.
 *
 * So: before recording any artifact identifier as lost, unknown or unrecoverable, look it up here.
 *
 * HOW IT WORKS. Every ported module carries a provenance block mapping minified names to real ones:
 *
 *     `Ft` -> `comboPadding`        `Gt` -> `glyphAllowance`
 *     Mt -> hasExtension            St -> deepEqual
 *
 * This scans those blocks across `src/`, builds the reverse index, and cross-checks it against what the
 * modules actually export — so a mapping recorded in a comment but never implemented is reported as a
 * gap rather than silently trusted.
 *
 * Usage:
 *   npm run audit:provenance              summary and coverage
 *   npm run audit:provenance -- Mp wp     look up specific artifact identifiers
 *   npm run audit:provenance -- --all     print the whole index
 */

import { readFileSync, readdirSync } from 'node:fs';
import { listSrcModules } from './srcModules.mjs';

const SRC = new URL('../src/', import.meta.url);

/**
 * `X -> name`, with or without backticks. Deliberately loose on the arrow's surroundings because the
 * provenance blocks were written by hand over many sessions and are not perfectly uniform.
 */
const MAPPING = /`?([A-Za-z_$][\w$]*)`?\s*->\s*`?([A-Za-z_$][\w$]*)`?/g;

/**
 * Words that appear in provenance prose but are not minified identifiers.
 *
 * Needed because the blocks contain sentences as well as mappings, and phrases like "keyed by id ->
 * link" match the pattern. Minified names in this bundle are 1-3 characters of arbitrary case; real
 * English words of that length are the collision set.
 */
const NOT_A_MINIFIED_NAME = new Set([
  'the', 'and', 'see', 'for', 'from', 'with', 'this', 'that', 'it', 'is', 'be', 'note', 'eg', 'ie',
  'a', 'an', 'id', 'to', 'of', 'in', 'on', 'or', 'as', 'at', 'by', 'so', 'no', 'if', 'we', 'i',
  'one', 'two', 'its', 'not', 'all', 'any', 'per', 'via', 'use', 'row', 'key', 'set', 'map', 'x',
  'y', 'w', 'h',
]);

// `src/` is in domain folders now. Keep the module LABEL as the bare `name.js` (which every provenance
// block and every downstream message uses), and carry the real path alongside for reading.
const srcModules = listSrcModules({ all: true });
const files = srcModules.map(m => m.file);
const srcPathOf = new Map(srcModules.map(m => [m.file, m.path]));

/** artifact name -> [{ portedName, module }] */
const index = new Map();
/** module -> Set of exported names */
const exportsByModule = new Map();

files.forEach(name => {
  const text = readFileSync(srcPathOf.get(name), 'utf8');

  // Only look inside comments: `a -> b` appears in real code too (arrow functions).
  const comments = text.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g) || [];
  comments.forEach(comment => {
    MAPPING.lastIndex = 0;
    let hit = MAPPING.exec(comment);
    while (hit) {
      const [, artifactName, portedName] = hit;
      // A minified name in this bundle is short; the ported name is descriptive.
      const looksMinified = artifactName.length <= 3
          && !NOT_A_MINIFIED_NAME.has(artifactName.toLowerCase());
      if (looksMinified && portedName.length > 3) {
        if (!index.has(artifactName)) index.set(artifactName, []);
        const existing = index.get(artifactName);
        if (!existing.some(e => e.portedName === portedName && e.module === name)) {
          existing.push({ portedName, module: name });
        }
      }
      hit = MAPPING.exec(comment);
    }
  });

  const declared = new Set();
  // Every declaration, exported or not: a provenance mapping may legitimately name an internal
  // helper, so "not exported" is normal and only "not present at all" indicates a stale comment.
  const declarationPattern = /(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g;
  let e = declarationPattern.exec(text);
  while (e) { declared.add(e[1]); e = declarationPattern.exec(text); }
  // Re-export lists, e.g. `export { a, b } from './x.js'`.
  const listPattern = /export\s*\{([^}]*)\}/g;
  let l = listPattern.exec(text);
  while (l) {
    l[1].split(',').forEach(part => {
      const nameOnly = part.trim().split(/\s+as\s+/).pop().trim();
      if (nameOnly) declared.add(nameOnly);
    });
    l = listPattern.exec(text);
  }
  exportsByModule.set(name, declared);
});

const lookups = process.argv.slice(2).filter(a => !a.startsWith('--'));
const showAll = process.argv.includes('--all');

if (lookups.length > 0) {
  console.log('Provenance lookup\n');
  lookups.forEach(name => {
    const found = index.get(name);
    if (!found) {
      console.log(`  ${name.padEnd(6)} NOT FOUND in any provenance block.`);
      console.log('         Before calling it unrecoverable: grep the artifact at module scope, and');
      console.log('         grep src/ for the VALUE it might hold, not just its name.');
      return;
    }
    found.forEach(({ portedName, module }) => {
      const isExported = exportsByModule.get(module)?.has(portedName);
      console.log(`  ${name.padEnd(6)} -> ${portedName.padEnd(28)} ${module}`
        + `${isExported ? '' : '   (named in a comment but not declared here — stale mapping)'}`);
    });
  });
  process.exit(0);
}

const total = index.size;
const ambiguous = [...index.entries()].filter(([, uses]) => {
  const distinct = new Set(uses.map(u => u.portedName));
  return distinct.size > 1;
});

const unimplemented = [];
index.forEach((uses, artifactName) => {
  uses.forEach(({ portedName, module }) => {
    if (!exportsByModule.get(module)?.has(portedName)) {
      unimplemented.push({ artifactName, portedName, module });
    }
  });
});

console.log('Provenance index — artifact identifiers already recovered in src/\n');
console.log(`Modules scanned      : ${files.length}`);
console.log(`Identifiers mapped   : ${total}`);
console.log(`Mapped in >1 way     : ${ambiguous.length}  (expected: minified names are reused per scope)`);
console.log(`Stale mappings         : ${unimplemented.length}  (named in a comment, not declared in that module)`);

if (ambiguous.length > 0) {
  console.log('\nReused names — the artifact gives the same short name different meanings in different');
  console.log('scopes, so a lookup must be read together with the line number you are looking at:');
  ambiguous.slice(0, 12).forEach(([artifactName, uses]) => {
    console.log(`  ${artifactName.padEnd(4)} ${uses.map(u => `${u.portedName} (${u.module})`).join(', ')}`);
  });
  if (ambiguous.length > 12) console.log(`  … ${ambiguous.length - 12} more`);
}

if (unimplemented.length > 0) {
  console.log('\nRecorded in a provenance block but not exported by that module. Either the name changed');
  console.log('after the comment was written, or the mapping is aspirational:');
  unimplemented.slice(0, 15).forEach(({ artifactName, portedName, module }) => {
    console.log(`  ${artifactName.padEnd(4)} -> ${portedName.padEnd(28)} ${module}`);
  });
  if (unimplemented.length > 15) console.log(`  … ${unimplemented.length - 15} more`);
}

if (showAll) {
  console.log('\nFull index:');
  [...index.entries()].sort().forEach(([artifactName, uses]) => {
    console.log(`  ${artifactName.padEnd(5)} ${uses.map(u => u.portedName).join(' | ')}`);
  });
}

console.log(`
Look an identifier up BEFORE recording it as lost:  npm run audit:provenance -- Mp wp
A "NOT FOUND" result means only that no provenance block names it — it does not mean the value is
unrecovered. Constants in particular tend to be ported under a descriptive name with no mapping
comment, which is exactly how \`wp\` and \`Mp\` were missed.`);
