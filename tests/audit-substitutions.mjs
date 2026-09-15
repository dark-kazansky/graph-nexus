/**
 * Decodes the artifact's identifier-to-string corruption back into array indices.
 *
 * ROOT CAUSE. The bundle defines three module-level arrays at line 6, named `e`, `n`
 * and `o` after minification. A constant-folding pass then resolved array indexing
 * against *those* arrays even where a local variable of the same name shadowed them,
 * and inlined the element as a string literal.
 *
 * So `e[4]` inside a function whose local `e` held a regex match became the literal
 * `"range"`, because `CHART_METHODS[4] === 'range'`. The damage is mechanical and,
 * crucially, reversible: the string names the index that was being read.
 *
 * Two independent confirmations that this is the mechanism:
 *
 *   getAlpha         `parseFloat("range")`  ->  `e[4]`, and the rgba pattern's group 4
 *                    is exactly the alpha channel.
 *   buildBezierGrads `uf(t[3], "foreground", t[6], "expand", …)`  ->  `e[3]`, `e[6]`,
 *                    matching the surviving x partners `t[3]` and `t[6]` index for
 *                    index. Derived independently before this decoder existed.
 *
 * A folded expression also explains the stray `NaN` and `-NaN` literals: `n[0]*e[0]`
 * becomes `n[0]*"arrange"`, which is NaN for any `n[0]`, so an entire sum collapses.
 *
 * Usage: node audit-substitutions.mjs [--all]
 */

import { readFileSync } from 'node:fs';

const CHART_METHODS = [
  'arrange', 'createLink', 'filter', 'foreground', 'range', 'animateProperties',
  'expand', 'export', 'hide', 'layout', 'load', 'merge', 'options', 'pan', 'ping',
  'setItem', 'setProperties', 'show', 'toDataURL', 'viewOptions', 'zoom',
];
const NESTED_FACTORIES = ['combo', 'getGraphEngine', 'graph', 'map'];
const GRAPH_METHODS = [
  'arrange', 'betweenness', 'close', 'closeness', 'combine', 'hide', 'transfer',
  'open', 'options', 'show', 'uncombine',
];

/** string -> every (arrayName, index) it could have come from. */
const decoder = new Map();
const register = (list, name) => {
  list.forEach((value, index) => {
    if (!decoder.has(value)) decoder.set(value, []);
    decoder.get(value).push({ array: name, index });
  });
};
register(CHART_METHODS, 'e');
register(NESTED_FACTORIES, 'n');
register(GRAPH_METHODS, 'o');

const source = readFileSync(new URL('../test.js', import.meta.url), 'utf8').split('\n');

/**
 * Positions where a string literal cannot legitimately appear, i.e. where the original
 * was almost certainly an array read. Deliberately conservative: these are the shapes
 * where a string is being used as a *number*.
 */
const SUSPICIOUS = [
  { name: 'arithmetic operand', re: /(?:[-+*/]\s*"([A-Za-z]+)"|"([A-Za-z]+)"\s*[-*/])/ },
  { name: 'Math.floor argument', re: /Math\.(?:floor|round|abs|sqrt|sin|cos|atan2)\([^)]*"([A-Za-z]+)"/ },
  { name: 'parseFloat/parseInt argument', re: /parse(?:Float|Int)\(\s*"([A-Za-z]+)"/ },
  { name: 'comparison operand', re: /"([A-Za-z]+)"\s*(?:<=?|>=?)\s/ },
];

/** Call sites that legitimately take these strings as real arguments. */
const LEGITIMATE = [
  /asyncEachNode\(/, /\.fire\(/, /\.trigger\(/, /privateEach\(/, /includes\(/,
  /\btask\b/, /addEventListener/, /getContext\(/,
];

const showAll = process.argv.includes('--all');
const findings = [];

source.forEach((line, at) => {
  const lineNumber = at + 1;
  if (lineNumber <= 6) return; // the array declarations themselves
  if (LEGITIMATE.some(re => re.test(line))) return;

  SUSPICIOUS.forEach(({ name, re }) => {
    const match = line.match(re);
    if (!match) return;
    const literal = match[1] || match[2];
    if (!literal || !decoder.has(literal)) return;
    findings.push({ lineNumber, context: name, literal, origins: decoder.get(literal) });
  });
});

/**
 * A third family: a callback's parameter replaced by a binding from the enclosing
 * scope, so the callback ignores its own argument. Detected by looking for a callback
 * whose body never mentions its parameter but does mention the collection it iterates.
 *
 * Confirmed instances: the WebGL blocklist (`some(t => o.indexOf(n) > -1)`, twice) and
 * line 22366 (`e.map(t => e.id)`).
 */
const shadowedCallbacks = [];
source.forEach((line, at) => {
  if (at + 1 <= 6) return;
  const re = /(\w+)\.(?:map|some|every|filter|forEach|find)\(\s*(\w+)\s*=>\s*([^)]*)\)/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    const [, collection, param, body] = m;
    const usesParam = new RegExp(`\\b${param}\\b`).test(body);
    const usesCollection = new RegExp(`\\b${collection}\\b`).test(body);
    if (usesParam) continue;
    // Two confidence levels. Naming the collection instead of the element is the
    // classic shape; ignoring the parameter entirely is broader but still worth a look,
    // since a callback that never reads its argument rarely means anything.
    const confidence = usesCollection ? 'high' : 'review';
    shadowedCallbacks.push({
      lineNumber: at + 1,
      confidence,
      text: `${collection}.…(${param} => ${body.trim().slice(0, 60)})`,
    });
  }
});

/**
 * An index at or beyond an array's length folds to `undefined` rather than a string,
 * so `undefined` used as a number is the same damage with a different signature.
 */
const undefinedSites = [];
source.forEach((line, at) => {
  if (at + 1 <= 6) return;
  if (/(?:[-+*/]\s*\bundefined\b|\bundefined\b\s*[-*/])/.test(line)) {
    undefinedSites.push({ lineNumber: at + 1, text: line.trim().slice(0, 110) });
  }
});

/** Folded-away expressions, which read as bare NaN in the output. */
const nanSites = [];
source.forEach((line, at) => {
  if (at + 1 <= 6) return;
  if (/-?\bNaN\b/.test(line) && !/isNaN|Number\.NaN/.test(line)) {
    nanSites.push({ lineNumber: at + 1, text: line.trim().slice(0, 110) });
  }
});

console.log('Identifier-to-string substitution decoder\n');
console.log(`Decodable literals: ${decoder.size} distinct strings across three arrays.`);
console.log('Ambiguous (present in more than one array):');
[...decoder.entries()]
  .filter(([, origins]) => origins.length > 1)
  .forEach(([literal, origins]) => {
    console.log(`  "${literal}" -> ${origins.map(o => `${o.array}[${o.index}]`).join(' or ')}`);
  });

console.log(`\nSuspicious literal-as-number sites: ${findings.length}`);
(showAll ? findings : findings.slice(0, 25)).forEach(f => {
  const decoded = f.origins.map(o => `${o.array}[${o.index}]`).join(' or ');
  console.log(`  line ${String(f.lineNumber).padEnd(6)} ${f.context.padEnd(28)} "${f.literal}" -> ${decoded}`);
});
if (!showAll && findings.length > 25) console.log(`  … ${findings.length - 25} more (--all)`);

console.log(`\nFolded-to-NaN sites: ${nanSites.length}`);
(showAll ? nanSites : nanSites.slice(0, 15)).forEach(s => {
  console.log(`  line ${String(s.lineNumber).padEnd(6)} ${s.text}`);
});
if (!showAll && nanSites.length > 15) console.log(`  … ${nanSites.length - 15} more (--all)`);

console.log(`\nOut-of-range index sites (folded to \`undefined\`): ${undefinedSites.length}`);
(showAll ? undefinedSites : undefinedSites.slice(0, 10)).forEach(s => {
  console.log(`  line ${String(s.lineNumber).padEnd(6)} ${s.text}`);
});
if (!showAll && undefinedSites.length > 10) {
  console.log(`  … ${undefinedSites.length - 10} more (--all)`);
}

const high = shadowedCallbacks.filter(c => c.confidence === 'high');
const review = shadowedCallbacks.filter(c => c.confidence === 'review');
console.log(`\nCallbacks ignoring their own parameter: ${shadowedCallbacks.length} (${high.length} naming the collection instead)`);
(showAll ? shadowedCallbacks : shadowedCallbacks.slice(0, 14)).forEach(c => {
  console.log(`  line ${String(c.lineNumber).padEnd(6)} [${c.confidence.padEnd(6)}] ${c.text}`);
});
if (!showAll && shadowedCallbacks.length > 14) {
  console.log(`  … ${shadowedCallbacks.length - 14} more (--all)`);
}

/**
 * Expiry checks: a date divided by a magic constant, later compared to a threshold, guarding
 * an early return from essential work. See GAPS.md section 1b.
 */
/**
 * The checks come in (at least) two families that share a design but share no syntax, which is
 * why an earlier version of this audit reported three when there are six. Detect them by
 * *structure* — a date divided by a magic constant, later compared against a magic threshold —
 * rather than by the spelling of either half.
 *
 *   family A   `var LL = new Date / 12636`      guarded by `var ae = 142345300 - LL;
 *                                               if (ae !== Math.abs(ae)) return;`
 *   family B   `var eT = window["D" + 9884..toString(30)][25871..toString(33)]() / 17510`
 *                                               guarded by `if (102722742 < eT) return;`
 *
 * Family B hides `window["Date"]["now"]()` behind radix conversions, so undo those first: a
 * numeric literal rendered in base 30 or 33 spells the method name. Decoding before matching
 * means any further spelling of the same idea is caught too.
 */
const decodeRadix = line => line
  .replace(/(\d+)\.\.toString\((\d+)\)/g, (_, value, radix) => `"${Number(value).toString(Number(radix))}"`)
  .replace(/"([A-Za-z]*)"\s*\+\s*"([A-Za-z]*)"/g, '"$1$2"');

/** Does this expression read the clock, however it is spelled? */
const READS_CLOCK = /new Date|getTime\(\)|Date"?\]?\s*\.?\[?"?now/;

const bombVars = new Map();
source.forEach((line, at) => {
  const decoded = decodeRadix(line);
  // `var NAME = <expression> / <magic divisor>` — the divisor scales milliseconds down so the
  // threshold reads as an ordinary-looking number rather than an obvious epoch timestamp.
  const set = decoded.match(/\bvar\s+(\w+)\s*=\s*(.+?)\s*\/\s*(\d{4,7})\s*;/);
  if (!set) return;
  const [, name, expression, divisor] = set;
  if (!READS_CLOCK.test(expression)) return;
  bombVars.set(name, { line: at + 1, divisor: Number(divisor), expression: expression.trim() });
});

const bombs = [];
source.forEach((line, at) => {
  for (const [name, info] of bombVars) {
    // Every way of asking "has the threshold passed?": subtract-and-check-sign, or a direct
    // comparison with the constant on either side.
    const patterns = [
      { re: new RegExp(`(\\d{6,})\\s*-\\s*\\b${name}\\b`), idiom: 'sign of difference' },
      { re: new RegExp(`\\b${name}\\b\\s*(?:>|>=)\\s*(\\d{6,})`), idiom: 'direct comparison' },
      { re: new RegExp(`(\\d{6,})\\s*(?:<|<=)\\s*\\b${name}\\b`), idiom: 'direct comparison, reversed' },
    ];
    for (const { re, idiom } of patterns) {
      const match = re.exec(line);
      if (!match) continue;
      const threshold = Number(match[1]);
      bombs.push({
        name, idiom, setAt: info.line, guardAt: at + 1,
        trips: new Date(threshold * info.divisor),
      });
      break;
    }
  }
});
bombs.sort((a, b) => a.trips - b.trips);

console.log(`\nExpiry checks (time bombs): ${bombs.length} across ${bombVars.size} obfuscated date vars`);
bombs.forEach(b => {
  const days = Math.round((b.trips.getTime() - Date.now()) / 86400000);
  const when = Date.now() > b.trips.getTime() ? '<< ALREADY TRIPPED' : `in ${days} days`;
  console.log(`  ${b.name.padEnd(4)} set ${String(b.setAt).padEnd(6)} guard ${String(b.guardAt).padEnd(6)}`
    + ` trips ${b.trips.toISOString()}  ${when.padEnd(18)} (${b.idiom})`);
});
if (bombs.length > 1) {
  // The tell that these are one intended instant encoded many ways: independent constants
  // would not land within a minute of each other.
  const times = bombs.map(b => b.trips.getTime());
  const spreadSeconds = (Math.max(...times) - Math.min(...times)) / 1000;
  console.log(`  All ${bombs.length} land within ${spreadSeconds.toFixed(1)}s of one another`
    + ' — one intended instant, encoded with a different divisor each time.');
  console.log('  These are deliberately NOT reproduced in src/. See GAPS.md section 1b.');
}

console.log(`
How to use a finding: the decoded index is the array element the original code read.
The array itself is whichever local named e / n / o was in scope at that line — usually
a parsed colour, a regex match, or a coordinate list. Confirm against the surviving
sibling arguments before changing anything.`);
