/**
 * Second damage report: identifiers replaced by string literals.
 *
 * Some step in the recovery swapped variable references for string literals
 * drawn from the bundle's own API-name vocabulary ("arrange", "createLink",
 * "filter", "range", "combo", "graph", "map", ...). Unlike the missing
 * declarations, this does not throw on load - the code runs and silently
 * produces wrong values, e.g.
 *
 *   Ln("arrange", "createLink", "filter")   // was Ln(r, g, b)
 *   parseFloat("range")                     // was parseFloat(match[4])
 *   "arrange".getPosition()                 // was someNode.getPosition()
 *
 * Detected by finding string literals in positions where a string cannot be
 * meaningful: called as a function, having a non-String method invoked on it,
 * or used as an operand of arithmetic.
 */
import { readFileSync } from 'node:fs';
import * as acorn from 'acorn';

const source = readFileSync('test.js', 'utf8');
const ast = acorn.parse(source, { ecmaVersion: 2022, locations: true });

const STRING_MEMBERS = new Set([
  'length', 'charAt', 'charCodeAt', 'codePointAt', 'indexOf', 'lastIndexOf', 'slice',
  'substring', 'substr', 'toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd',
  'split', 'replace', 'replaceAll', 'match', 'matchAll', 'padStart', 'padEnd', 'repeat',
  'includes', 'startsWith', 'endsWith', 'concat', 'toString', 'valueOf', 'normalize',
  'localeCompare', 'search', 'at', 'constructor',
]);

/**
 * The bundle's own API-name arrays, which are the pool the substitutions were
 * drawn from. Declared at the top of the file as `e`, `n` and `o`.
 */
const API_VOCABULARY = new Set([
  'arrange', 'createLink', 'filter', 'foreground', 'range', 'animateProperties',
  'expand', 'export', 'hide', 'layout', 'load', 'merge', 'options', 'pan', 'ping',
  'setItem', 'setProperties', 'show', 'toDataURL', 'viewOptions', 'zoom',
  'combo', 'getGraphEngine', 'graph', 'map',
  'betweenness', 'close', 'closeness', 'combine', 'transfer', 'open', 'uncombine',
]);

/**
 * Calls whose string argument is a genuine label rather than a substituted
 * identifier. `asyncEachNode(opts, task, perNode, done)` reports `task` in a
 * progress event, so "betweenness" and "closeness" there are correct.
 */
const CALLS_TAKING_REAL_LABELS = new Set(['asyncEachNode', '.asyncEachNode']);

const findings = [];
const isStringLiteral = n => n && n.type === 'Literal' && typeof n.value === 'string';

/** Callee name for reporting, prefixed with a dot for method calls. */
function calleeNameOf(node) {
  if (node.callee.type === 'Identifier') return node.callee.name;
  if (node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier') {
    return `.${node.callee.property.name}`;
  }
  return '?';
}

function walk(node, parent) {
  if (!node || typeof node.type !== 'string') return;

  // A string literal called as a function.
  if (node.type === 'CallExpression' && isStringLiteral(node.callee)) {
    findings.push({ kind: 'string called as function', line: node.loc.start.line, detail: `"${node.callee.value}"(...)` });
  }

  // A non-String method invoked on a string literal.
  if (
    node.type === 'MemberExpression' && isStringLiteral(node.object) &&
    !node.computed && node.property.type === 'Identifier' &&
    !STRING_MEMBERS.has(node.property.name)
  ) {
    findings.push({
      kind: 'non-string method on string',
      line: node.loc.start.line,
      detail: `"${node.object.value}".${node.property.name}`,
    });
  }

  // A string literal interpolated into a template, e.g. `rgb(${"combo"},...)`.
  if (node.type === 'TemplateLiteral') {
    node.expressions.filter(isStringLiteral).forEach(expression => {
      findings.push({
        kind: 'string literal interpolated',
        line: expression.loc.start.line,
        detail: `\${"${expression.value}"}`,
      });
    });
  }

  // A word from the API vocabulary passed as a call argument, e.g.
  // `xs.get("arrange")` where `xs.get(edge[0])` was meant.
  //
  // FALSE POSITIVES ARE POSSIBLE HERE. Some of these words are also legitimate
  // operation names elsewhere in the bundle - `asyncEachNode(opts, "betweenness",
  // ...)` passes a progress-event task label, not a substituted identifier.
  // Calls known to take a genuine label are excluded below; eyeball any new
  // callee before treating a hit as damage.
  if (node.type === 'CallExpression') {
    node.arguments.forEach(argument => {
      if (isStringLiteral(argument) && API_VOCABULARY.has(argument.value) &&
          !CALLS_TAKING_REAL_LABELS.has(calleeNameOf(node))) {
        const callee = calleeNameOf(node);
        findings.push({
          kind: 'vocabulary word as argument',
          line: argument.loc.start.line,
          detail: `${callee}("${argument.value}")`,
        });
      }
    });
  }

  // A numeric builtin handed a word from the API vocabulary, e.g.
  // parseFloat("range").
  if (node.type === 'CallExpression') {
    const calleeName =
      node.callee.type === 'Identifier' ? node.callee.name :
      node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier'
        ? node.callee.property.name : null;

    if (['parseFloat', 'parseInt', 'floor', 'ceil', 'round', 'abs', 'sqrt', 'min', 'max'].includes(calleeName)) {
      node.arguments.filter(isStringLiteral).forEach(argument => {
        findings.push({
          kind: 'vocabulary word as number',
          line: argument.loc.start.line,
          detail: `${calleeName}("${argument.value}")`,
        });
      });
    }
  }

  // Arithmetic on a string literal (- * / %), which is never intentional here.
  if (node.type === 'BinaryExpression' && ['-', '*', '/', '%'].includes(node.operator)) {
    for (const side of [node.left, node.right]) {
      if (isStringLiteral(side)) {
        findings.push({
          kind: 'arithmetic on string',
          line: node.loc.start.line,
          detail: `"${side.value}" ${node.operator} ...`,
        });
      }
    }
  }

  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const child = node[key];
    if (Array.isArray(child)) child.forEach(c => walk(c, node));
    else if (child && typeof child.type === 'string') walk(child, node);
  }
}

walk(ast, null);

const byKind = findings.reduce((acc, f) => {
  acc[f.kind] = (acc[f.kind] || 0) + 1;
  return acc;
}, {});

console.log(`corruption sites found: ${findings.length}\n`);
Object.entries(byKind).forEach(([kind, count]) => console.log(`  ${String(count).padStart(4)}  ${kind}`));

const vocabulary = findings.reduce((acc, f) => {
  const match = f.detail.match(/"([^"]*)"/);
  if (match) acc[match[1]] = (acc[match[1]] || 0) + 1;
  return acc;
}, {});

console.log('\nsubstituted strings, by frequency:');
Object.entries(vocabulary)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 25)
  .forEach(([word, count]) => console.log(`  ${String(count).padStart(4)}  "${word}"`));

console.log('\nfirst 40 sites:');
console.log('line     kind                        detail');
findings.slice(0, 40).forEach(f => {
  console.log(`${String(f.line).padEnd(9)}${f.kind.padEnd(28)}${f.detail}`);
});
if (findings.length > 40) console.log(`... and ${findings.length - 40} more`);
