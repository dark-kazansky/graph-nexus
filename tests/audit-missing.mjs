/**
 * Damage report for the recovered bundle: identifiers that are referenced but
 * never declared in any enclosing scope.
 *
 * Does real lexical scope resolution. An earlier version collected every
 * binding in the file into one set, which masked any name that was missing
 * from the scope using it but declared in some unrelated scope - it missed
 * `T` inside `or()`, which is declared in 21 other scopes. Anything reported
 * here is code that was lost.
 */
import { readFileSync } from 'node:fs';
import * as acorn from 'acorn';

const source = readFileSync('test.js', 'utf8');
const ast = acorn.parse(source, { ecmaVersion: 2022, locations: true });

const KNOWN_GLOBALS = new Set([
  'globalThis', 'self', 'window', 'document', 'console', 'module', 'exports', 'define',
  'require', 'process', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'Math', 'JSON', 'Object', 'Array',
  'String', 'Number', 'Boolean', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Symbol', 'Proxy', 'Reflect', 'BigInt',
  'Infinity', 'NaN', 'undefined', 'isNaN', 'isFinite', 'parseInt', 'parseFloat',
  'encodeURIComponent', 'decodeURIComponent', 'Function', 'ArrayBuffer', 'DataView',
  'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'Uint8ClampedArray', 'Intl', 'URL', 'Blob', 'Image',
  'navigator', 'location', 'performance', 'XMLHttpRequest', 'fetch', 'atob', 'btoa',
  'HTMLElement', 'HTMLCanvasElement', 'CanvasRenderingContext2D', 'WebGLRenderingContext',
  'Event', 'MouseEvent', 'TouchEvent', 'KeyboardEvent', 'WheelEvent', 'ResizeObserver',
  'MutationObserver', 'IntersectionObserver', 'DOMParser', 'XMLSerializer', 'SVGElement',
  'arguments', 'Worker', 'OffscreenCanvas', 'createImageBitmap', 'structuredClone',
  'queueMicrotask', 'TextEncoder', 'TextDecoder', 'AbortController', 'CustomEvent',
  'getComputedStyle', 'devicePixelRatio', 'screen', 'history', 'localStorage',
  'PointerEvent', 'global',
  // Optional external libraries the bundle integrates with, referenced as
  // globals and guarded at their use sites:
  'PDFDocument', 'SVGtoPDF', // pdfkit / svg-to-pdfkit, for PDF export
  'L', // Leaflet (L.Map, L.Point, L.Layer, L.latLngBounds); the bundle
       // version-checks it against 1.3.4 - 1.9.1 at line 19735
]);

/* --------------------------------------------------------- scope building */

const makeScope = (kind, parent, node) => ({ kind, parent, node, names: new Set() });

/** var and function declarations hoist to the nearest function scope. */
function functionScopeOf(scope) {
  let current = scope;
  while (current.kind !== 'function') current = current.parent;
  return current;
}

function declarePattern(pattern, scope) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      scope.names.add(pattern.name);
      break;
    case 'ObjectPattern':
      pattern.properties.forEach(p =>
        declarePattern(p.type === 'RestElement' ? p.argument : p.value, scope)
      );
      break;
    case 'ArrayPattern':
      pattern.elements.forEach(e => declarePattern(e, scope));
      break;
    case 'AssignmentPattern':
      declarePattern(pattern.left, scope);
      break;
    case 'RestElement':
      declarePattern(pattern.argument, scope);
      break;
    default:
      break;
  }
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression',
]);
const BLOCK_TYPES = new Set([
  'BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement',
  'SwitchStatement', 'CatchClause', 'ClassBody',
]);

/** node -> the scope its children resolve in. */
const scopeOfNode = new Map();

/**
 * `const NAME = <literal>` bindings, per declaring scope. Tracked for every
 * scope, not just the outermost, because the bundle's constants live inside the
 * UMD factory function rather than at Program level.
 * @type {Map<object, Map<string, *>>}
 */
const literalConstantsByScope = new Map();

function recordLiteralConstant(scope, name, value) {
  if (!literalConstantsByScope.has(scope)) literalConstantsByScope.set(scope, new Map());
  literalConstantsByScope.get(scope).set(name, value);
}

/** Names bound by a function declaration, per declaring scope. */
const functionNamesByScope = new Map();

function recordFunctionName(scope, name) {
  if (!functionNamesByScope.has(scope)) functionNamesByScope.set(scope, new Set());
  functionNamesByScope.get(scope).add(name);
}

/** Names bound by a class declaration, per declaring scope. */
const classNamesByScope = new Map();

function recordClassName(scope, name) {
  if (!classNamesByScope.has(scope)) classNamesByScope.set(scope, new Set());
  classNamesByScope.get(scope).add(name);
}

const indexedCallables = [];

function build(node, scope) {
  if (!node || typeof node.type !== 'string') return;

  let childScope = scope;

  if (FUNCTION_TYPES.has(node.type)) {
    // A function declaration's own name belongs to the enclosing scope.
    if (node.type === 'FunctionDeclaration' && node.id) {
      functionScopeOf(scope).names.add(node.id.name);
      recordFunctionName(functionScopeOf(scope), node.id.name);
    }
    childScope = makeScope('function', scope, node);
    // A named function expression can refer to itself.
    if (node.type === 'FunctionExpression' && node.id) childScope.names.add(node.id.name);
    node.params.forEach(p => declarePattern(p, childScope));
  } else if (node.type === 'ClassDeclaration') {
    if (node.id) {
      scope.names.add(node.id.name);
      recordClassName(scope, node.id.name);
    }
    childScope = makeScope('block', scope, node);
  } else if (node.type === 'ClassExpression') {
    childScope = makeScope('block', scope, node);
    if (node.id) childScope.names.add(node.id.name);
  } else if (BLOCK_TYPES.has(node.type)) {
    childScope = makeScope('block', scope, node);
    if (node.type === 'CatchClause') declarePattern(node.param, childScope);
  } else if (node.type === 'VariableDeclaration') {
    const target = node.kind === 'var' ? functionScopeOf(scope) : scope;
    node.declarations.forEach(d => {
      declarePattern(d.id, target);
      // Remember constants bound to plain literals; a lost local can silently
      // resolve to one of these instead of raising a ReferenceError.
      if (d.id.type === 'Identifier' && d.init && d.init.type === 'Literal' &&
          d.init.value !== null) {
        recordLiteralConstant(target, d.id.name, d.init.value);
      }
    });
  }

  scopeOfNode.set(node, childScope);

  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const child = node[key];
    if (Array.isArray(child)) child.forEach(c => build(c, childScope));
    else if (child && typeof child.type === 'string') build(child, childScope);
  }
}

const rootScope = makeScope('function', null, ast);
build(ast, rootScope);

/* ------------------------------------------------------------- resolution */

function scopeHolding(name, scope) {
  for (let current = scope; current; current = current.parent) {
    if (current.names.has(name)) return current;
  }
  return null;
}

const resolves = (name, scope) => scopeHolding(name, scope) !== null;

/** The literal value `name` resolves to, or undefined if it is not a constant. */
function literalConstantValue(name, scope) {
  const declaring = scopeHolding(name, scope);
  if (!declaring) return undefined;
  return literalConstantsByScope.get(declaring)?.get(name);
}

const resolvesToLiteralConstant = (name, scope) =>
  literalConstantValue(name, scope) !== undefined;

/**
 * The bundle's module body is the UMD factory's function scope, not the AST root, so
 * "module scope" has to be found rather than assumed. It is the scope declaring by far the
 * most names — every top-level helper in the bundle.
 */
const moduleScope = [...new Set(scopeOfNode.values())].reduce(
  (widest, candidate) => (candidate.names.size > widest.names.size ? candidate : widest),
  rootScope
);

const shadowedFunctionUses = [];

/**
 * Factory methods whose implementation resolves to module scope.
 *
 * A factory that builds an object and returns it normally defines every method it exposes
 * *inside itself*. When `return { getFirst: r }` resolves `r` to a module-level binding, the
 * local of that name is usually gone and the export is silently bound to something
 * unrelated — this is how `getFirst`/`getLast` came to return the public-API adapter, and
 * how `getImage` came to return the event-name tokeniser.
 *
 * The existing rules cannot see these: the identifier *does* resolve, just to the wrong
 * thing, and it is not in a call position.
 */
const factoryMethodsFromModuleScope = [];

/** Innermost named function enclosing a scope, for reporting context. */
function enclosingFunctionName(scope) {
  for (let current = scope; current; current = current.parent) {
    const node = current.node;
    if (node && node.type === 'FunctionDeclaration' && node.id) return node.id.name;
  }
  return '(top level)';
}

const unresolved = new Map();

function check(node, scope, parent) {
  if (!node || typeof node.type !== 'string') return;
  const childScope = scopeOfNode.get(node) || scope;
  // An object literal built inside a factory, exposing an identifier that lives at module
  // scope. Both `return {...}` and `const api = {...}; return api;` count - the second shape
  // is how six masked bindings in `Vh` initially escaped this rule.
  const exposedObject =
    node.type === 'ReturnStatement' && node.argument && node.argument.type === 'ObjectExpression'
      ? node.argument
      : node.type === 'VariableDeclarator' && node.init && node.init.type === 'ObjectExpression'
        ? node.init
        : node.type === 'AssignmentExpression' && node.right &&
          node.right.type === 'ObjectExpression'
          ? node.right
          : null;
  if (exposedObject && scope !== moduleScope && scope !== rootScope) {
    for (const prop of exposedObject.properties) {
      if (prop.type !== 'Property' || prop.shorthand || prop.computed) continue;
      if (!prop.value || prop.value.type !== 'Identifier') continue;
      const declaring = scopeHolding(prop.value.name, scope);
      if (declaring !== moduleScope && declaring !== rootScope) continue;
      const key = prop.key.name || prop.key.value;
      // A namespace object assembled at module level legitimately references module-level
      // functions. Only object literals built inside a *named* function are factories.
      const enclosing = enclosingFunctionName(scope);
      if (enclosing === '(top level)') continue;
      factoryMethodsFromModuleScope.push({
        line: prop.loc.start.line,
        enclosing,
        detail: `${key}: ${prop.value.name} resolves to module scope`,
      });
    }
  }

  // A constant invoked as a function.
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
      resolvesToLiteralConstant(node.callee.name, scope)) {
    shadowedFunctionUses.push({
      line: node.loc.start.line,
      detail: `${node.callee.name}(...) but ${node.callee.name} = ` +
              `${JSON.stringify(literalConstantValue(node.callee.name, scope))}`,
      scope: enclosingFunctionName(scope),
    });
  }

  // A conditional choosing between a function and a constant, which means one
  // branch lost its local declaration and fell through to a module constant.
  if (node.type === 'ConditionalExpression' &&
      node.consequent.type === 'Identifier' && node.alternate.type === 'Identifier') {
    const [a, b] = [node.consequent.name, node.alternate.name];
    const aConst = resolvesToLiteralConstant(a, scope);
    const bConst = resolvesToLiteralConstant(b, scope);
    // Only a genuine mismatch: one branch is a literal, the other a function.
    // A conditional between two plain values is a normal default, not damage.
    const isFunctionName = name => {
      const declaring = scopeHolding(name, scope);
      return declaring ? !!functionNamesByScope.get(declaring)?.has(name) : false;
    };
    const mismatched =
      (aConst && isFunctionName(b)) || (bConst && isFunctionName(a));

    if (mismatched) {
      const constantName = aConst ? a : b;
      shadowedFunctionUses.push({
        line: node.loc.start.line,
        detail: `? ${a} : ${b} - ${constantName} = ` +
                `${JSON.stringify(literalConstantValue(constantName, scope))}, not a function`,
        scope: enclosingFunctionName(scope),
      });
    }
  }

  // Computed indexing of an identifier that resolves to a class or function
  // declaration, e.g. `l[i]++` where `l` is the EventEmitter class. A lost
  // local array name resolved outward to a declaration; almost never intended.
  if (node.type === 'MemberExpression' && node.computed && node.object.type === 'Identifier') {
    const name = node.object.name;
    const declaring = scopeHolding(name, scope);
    if (declaring) {
      const isClass = !!classNamesByScope.get(declaring)?.has(name);
      const isFunction = !!functionNamesByScope.get(declaring)?.has(name);
      if (isClass || isFunction) {
        indexedCallables.push({
          line: node.loc.start.line,
          detail: `${name}[...] but ${name} is a ${isClass ? 'class' : 'function'} declaration`,
          scope: enclosingFunctionName(scope),
        });
      }
    }
  }

  // NOTE: a third rule was tried here - flagging assignments to a
  // literal-initialised binding declared above the enclosing function, which is
  // the shape of a lost loop variable resolving outward to module state (see
  // `computeExpansions` at line 2693, where `f = tree[f].parentIdx` writes the
  // module-level `let f = false`). It reported 256 sites, of which roughly 250
  // were legitimate module-level mutable state being toggled by a function.
  // Not diagnostic enough to ship; that class is documented in GAPS.md instead.

  if (node.type === 'Identifier') {
    const isPropertyKey =
      parent && ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) &&
      parent.key === node && !parent.computed;
    const isMemberProperty =
      parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed;
    const isLabel =
      parent && ['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.type);

    if (!isPropertyKey && !isMemberProperty && !isLabel && !KNOWN_GLOBALS.has(node.name)) {
      if (!resolves(node.name, scope)) {
        const key = `${node.name}\u0000${enclosingFunctionName(scope)}`;
        const existing = unresolved.get(key);
        if (existing) existing.count++;
        else unresolved.set(key, {
          name: node.name,
          scope: enclosingFunctionName(scope),
          line: node.loc.start.line,
          count: 1,
        });
      }
    }
  }

  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const child = node[key];
    if (Array.isArray(child)) child.forEach(c => check(c, childScope, node));
    else if (child && typeof child.type === 'string') check(child, childScope, node);
  }
}

check(ast, rootScope, null);

const findings = [...unresolved.values()].sort((a, b) => b.count - a.count || a.line - b.line);

console.log(`bundle: ${source.split('\n').length} lines`);
console.log(`\nreferenced but not declared in any enclosing scope: ${findings.length}`);
console.log(`total such references: ${findings.reduce((n, f) => n + f.count, 0)}\n`);
console.log('name        refs  line     enclosing function');
findings.forEach(f => {
  console.log(`${f.name.padEnd(12)}${String(f.count).padStart(4)}  ${String(f.line).padEnd(9)}${f.scope}`);
});

console.log(
  `\nlost locals masked by a module constant: ${shadowedFunctionUses.length}` +
  '\n(no ReferenceError - these fail at runtime as "not a function", or worse,' +
  '\n silently use a number where a function was intended)\n'
);
console.log('line     enclosing  detail');
shadowedFunctionUses
  .sort((a, b) => a.line - b.line)
  .forEach(f => console.log(`${String(f.line).padEnd(9)}${f.scope.padEnd(11)}${f.detail}`));

console.log(
  `\nlost array locals resolving to a class or function: ${indexedCallables.length}` +
  '\n(indexing a declaration yields undefined, so arithmetic on it yields NaN)\n'
);
console.log('line     enclosing  detail');
indexedCallables
  .sort((a, b) => a.line - b.line)
  .forEach(f => console.log(`${String(f.line).padEnd(9)}${f.scope.padEnd(11)}${f.detail}`));

console.log(`\nfactory methods bound to a module-scope identifier: ${factoryMethodsFromModuleScope.length}`);
console.log('line     enclosing  detail');
factoryMethodsFromModuleScope.forEach(f => {
  console.log(
    `${String(f.line).padEnd(8)} ${String(f.enclosing).padEnd(10)} ${f.detail}`
  );
});
console.log(`
Not every hit is damage: a factory may legitimately re-export a module-level helper. Treat
each as "check whether a local of this name was lost" - if the factory defines no local by
that name and the module-level one is unrelated to the method's name, it is damage.`);
