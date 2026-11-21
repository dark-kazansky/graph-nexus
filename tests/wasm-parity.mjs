// WebAssembly core vs JavaScript: identical results, and how much faster. Run: node tests/wasm-parity.mjs
import assert from 'node:assert/strict';
import { runLayout } from '../src/engine/layouts.js';
import { createGraphEngine } from '../src/engine/graphEngine.js';
import { setWasmEnabled, wasmActive } from '../src/engine/wasmCore.js';

assert.ok(wasmActive(), 'WebAssembly core loads');

let seed = 7;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

/** Clustered graph with a few long-range links; `coincident` stacks some nodes on one point. */
function graph(n, { coincident = 0 } = {}) {
  seed = 7 + n;
  const nodes = {}; const links = {};
  for (let i = 0; i < n; i++) {
    nodes['n' + i] = i < coincident ? { id: 'n' + i, x: 5, y: 5, z: 5 } : { id: 'n' + i, x: rand() * 800 - 400, y: rand() * 800 - 400, z: rand() * 800 - 400, e: i % 9 === 0 ? 1.6 : 1 };
  }
  for (let i = 1; i < n; i++) {
    links['a' + i] = { id: 'a' + i, id1: 'n' + i, id2: 'n' + Math.floor(rand() * i), d: { w: 1 + Math.floor(rand() * 5) }, a2: rand() < 0.5, a1: rand() < 0.2 };
    if (i % 4 === 0) links['b' + i] = { id: 'b' + i, id1: 'n' + i, id2: 'n' + Math.floor(rand() * n), d: { w: 1 + Math.floor(rand() * 5) }, a2: true };
  }
  // A separate small component, so packing and per-component runs are covered.
  for (let i = 0; i < 6; i++) nodes['s' + i] = { id: 's' + i };
  for (let i = 1; i < 6; i++) links['s' + i] = { id: 's' + i, id1: 's0', id2: 's' + i };
  return { nodes, links };
}
const clone = g => ({ nodes: structuredClone(g.nodes), links: structuredClone(g.links) });

function timed(fn) { const t = performance.now(); const r = fn(); return [r, performance.now() - t]; }

const rows = [];
let failures = 0;
function same(label, a, b) {
  const keys = Object.keys(a);
  const diff = keys.filter(k => !Object.is(a[k], b[k]));
  if (diff.length) { failures++; console.log(`FAIL  ${label}: ${diff.length} differ, e.g. ${diff[0]} ${a[diff[0]]} vs ${b[diff[0]]}`); }
  return diff.length === 0;
}

/* ---- layouts: positions must match exactly ---- */
for (const [n, dims, extra] of [[60, 2, {}], [60, 3, {}], [500, 2, {}], [500, 3, {}], [3000, 2, {}], [3000, 3, {}], [40, 2, { coincident: 12 }], [600, 3, { coincident: 30 }]]) {
  const base = graph(n, extra);
  const run = wasm => {
    setWasmEnabled(wasm);
    const g = clone(base);
    const [, ms] = timed(() => runLayout('organic', g.nodes, g.links, { dimensions: dims, consistent: true }));
    const flat = {};
    Object.entries(g.nodes).forEach(([id, v]) => { flat[id + '.x'] = v.x; flat[id + '.y'] = v.y; if (dims === 3) flat[id + '.z'] = v.z; });
    return [flat, ms];
  };
  const [js, jsMs] = run(false);
  const [wa, waMs] = run(true);
  const ok = same(`layout ${dims}D n=${n}${extra.coincident ? ' coincident' : ''}`, js, wa);
  rows.push([`layout ${dims}D, ${n} nodes${extra.coincident ? ' (coincident)' : ''}`, jsMs, waMs, ok]);
}

/* ---- graph measures: scores must match exactly ---- */
for (const [n, label, opts] of [
  [400, 'closeness', {}], [400, 'closeness weighted', { value: 'w', weights: true }], [400, 'closeness directed', { direction: 'from' }],
  [400, 'betweenness', {}], [400, 'betweenness weighted', { value: 'w', weights: true }], [400, 'betweenness directed', { directed: true }],
  [3000, 'closeness', {}], [3000, 'betweenness', {}], [2000, 'betweenness weighted', { value: 'w', weights: true }],
]) {
  const g = graph(n);
  const items = [...Object.values(g.nodes).map(v => ({ type: 'node', ...v })), ...Object.values(g.links).map(l => ({ type: 'link', ...l }))];
  const method = label.split(' ')[0];
  const run = async wasm => {
    setWasmEnabled(wasm);
    const engine = createGraphEngine();
    engine.load({ items });
    const t = performance.now();
    const out = await engine[method](opts);
    return [out, performance.now() - t];
  };
  const [js, jsMs] = await run(false);
  const [wa, waMs] = await run(true);
  const ok = same(`${label} n=${n}`, js, wa);
  rows.push([`${label}, ${n} nodes`, jsMs, waMs, ok]);
}
setWasmEnabled(true);

console.log('\n' + 'case'.padEnd(36) + 'JS ms'.padStart(9) + 'WASM ms'.padStart(9) + 'speed-up'.padStart(10) + '  identical');
rows.forEach(([name, a, b, ok]) => console.log(name.padEnd(36) + a.toFixed(0).padStart(9) + b.toFixed(0).padStart(9) + `${(a / b).toFixed(1)}x`.padStart(10) + `  ${ok ? 'yes' : 'NO'}`));
assert.equal(failures, 0, `${failures} case(s) differ between WebAssembly and JavaScript`);
console.log('\nwasm-parity: ok');
