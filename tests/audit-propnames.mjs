/**
 * Sweeps for corruption signature #5: a decoded method name appearing as a static
 * PROPERTY NAME where a computed member expression belongs.
 *
 * Root cause is the same constant-folding pass documented in GAPS.md §2: an array
 * index against one of the three line-6 method-name arrays was resolved and
 * inlined. Where the result landed in a member expression, `obj[e[0]]` collapsed
 * to `obj["arrange"]` and then to `obj.arrange`.
 *
 * Neither audit:missing, audit:corruption nor audit:substitutions detects this,
 * because the literal is syntactically a perfectly ordinary property name.
 *
 * Heuristic: the decoded names, seen as an ASSIGNMENT TARGET on a local object.
 * Real API surface (`.map`, `.filter`, `.close`, `.graph`, `.range`) is reported
 * separately since those are legitimate members in many places.
 */
import { readFileSync } from 'node:fs';

const DECODED = [
  'arrange', 'createLink', 'foreground', 'expand', 'betweenness', 'closeness',
  'getGraphEngine', 'combo',
];
// Names that are also genuine API members, so hits need human judgement.
const AMBIGUOUS = ['filter', 'range', 'close', 'graph', 'map'];

const source = readFileSync(new URL('../test.js', import.meta.url), 'utf8');
const lines = source.split('\n');

const report = (names, label) => {
  const hits = [];
  for (const name of names) {
    // `.name =` or `.name=` : an assignment to a static property
    const re = new RegExp(`\\.${name}\\s*=(?!=)`, 'g');
    lines.forEach((text, i) => {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(text)) !== null) {
        hits.push({ line: i + 1, name, snippet: text.trim().slice(0, 120) });
      }
    });
  }
  hits.sort((a, b) => a.line - b.line);
  console.log(`\n${label}: ${hits.length}`);
  for (const h of hits) console.log(`  line ${h.line}  .${h.name}=   ${h.snippet}`);
  return hits.length;
};

const strong = report(DECODED, 'Property-name substitutions (unambiguous names)');
const weak = report(AMBIGUOUS, 'Property-name hits on names that are also real API (review each)');

console.log(`\nTotal: ${strong} unambiguous, ${weak} needing review.`);
