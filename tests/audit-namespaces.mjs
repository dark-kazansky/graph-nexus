/**
 * Fourth damage report: namespace exports bound to the wrong thing.
 *
 * The bundle builds namespaces with the pattern
 *
 *   !function (t) { function n(...) {...} t.copyTo = n; ... }(Hr || (Hr = {}));
 *
 * where each export should reference a function declared inside the same IIFE.
 * Where that local declaration was lost, the identifier still resolves - to an
 * unrelated module-level binding that happens to share the mangled name. So
 * `Hr.copy = e` silently assigns the module's array of API method names, and
 * `Hr.equals = l` assigns the EventEmitter class.
 *
 * This is invisible to the other audits: nothing is unresolved, nothing is
 * called, and the values are not literals. It is found by checking that the
 * right-hand side of each namespace assignment is declared *inside* the IIFE.
 */
import { readFileSync } from 'node:fs';
import * as acorn from 'acorn';

const source = readFileSync('test.js', 'utf8');
const ast = acorn.parse(source, { ecmaVersion: 2022, locations: true });

/* ------------------------------------------------- collect declared names */

/** Every name declared directly inside a function body (any depth below it). */
function namesDeclaredWithin(functionNode) {
  const names = new Set();

  const visit = node => {
    if (!node || typeof node.type !== 'string') return;

    // Do not descend into nested functions; their locals are not ours.
    if (node !== functionNode &&
        ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) {
      if (node.type === 'FunctionDeclaration' && node.id) names.add(node.id.name);
      return;
    }

    if (node.type === 'ClassDeclaration' && node.id) names.add(node.id.name);
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') names.add(node.id.name);

    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child.type === 'string') visit(child);
    }
  };

  visit(functionNode);
  functionNode.params.forEach(p => {
    if (p.type === 'Identifier') names.add(p.name);
  });
  return names;
}

/* ------------------------------------------------------ find the pattern */

const findings = [];

function walk(node) {
  if (!node || typeof node.type !== 'string') return;

  // An IIFE taking a single parameter: the namespace builder.
  const isNamespaceBuilder =
    node.type === 'CallExpression' &&
    ['FunctionExpression', 'ArrowFunctionExpression'].includes(node.callee.type) &&
    node.callee.params.length === 1 &&
    node.callee.params[0].type === 'Identifier';

  if (isNamespaceBuilder) {
    const builder = node.callee;
    const namespaceParam = builder.params[0].name;
    const declared = namesDeclaredWithin(builder);

    // Recover the namespace's real name from `(Hr || (Hr = {}))`.
    let namespaceName = '?';
    const argument = node.arguments[0];
    if (argument) {
      if (argument.type === 'Identifier') namespaceName = argument.name;
      else if (argument.type === 'LogicalExpression' && argument.left.type === 'Identifier') {
        namespaceName = argument.left.name;
      }
    }

    const checkAssignments = inner => {
      if (!inner || typeof inner.type !== 'string') return;

      const isNamespaceExport =
        inner.type === 'AssignmentExpression' &&
        inner.left.type === 'MemberExpression' &&
        inner.left.object.type === 'Identifier' &&
        inner.left.object.name === namespaceParam &&
        !inner.left.computed &&
        inner.right.type === 'Identifier';

      if (isNamespaceExport && !declared.has(inner.right.name)) {
        findings.push({
          line: inner.loc.start.line,
          namespace: namespaceName,
          exported: inner.left.property.name,
          bound: inner.right.name,
        });
      }

      for (const key of Object.keys(inner)) {
        if (key === 'loc' || key === 'start' || key === 'end') continue;
        const child = inner[key];
        if (Array.isArray(child)) child.forEach(checkAssignments);
        else if (child && typeof child.type === 'string') checkAssignments(child);
      }
    };

    checkAssignments(builder.body);
  }

  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const child = node[key];
    if (Array.isArray(child)) child.forEach(walk);
    else if (child && typeof child.type === 'string') walk(child);
  }
}

walk(ast);

const byNamespace = findings.reduce((acc, f) => {
  (acc[f.namespace] ||= []).push(f);
  return acc;
}, {});

console.log(`namespace exports bound to a non-local identifier: ${findings.length}`);
console.log(`affected namespaces: ${Object.keys(byNamespace).length}\n`);

Object.entries(byNamespace).forEach(([namespace, entries]) => {
  console.log(`${namespace} (${entries.length} lost)`);
  entries.forEach(f => {
    console.log(`  line ${String(f.line).padEnd(7)}${namespace}.${f.exported} = ${f.bound}`);
  });
  console.log();
});
