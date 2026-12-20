// Checks for the 3D force layout: run with `node tests/layout3d.mjs`.
import assert from 'node:assert/strict';
import { runLayout, layoutApex, DEFAULT_NODE_RADIUS } from '../src/engine/layouts.js';

function graph(n, ring = true) {
  const nodes = {}; const links = {};
  for (let i = 0; i < n; i++) nodes['n' + i] = { id: 'n' + i };
  // Two dense clusters joined by one bridge, plus a ring through everything.
  for (let i = 1; i < n; i++) {
    const hub = i < n / 2 ? 0 : Math.floor(n / 2);
    if (i !== hub) links['h' + i] = { id: 'h' + i, id1: 'n' + hub, id2: 'n' + i };
    if (ring) links['r' + i] = { id: 'r' + i, id1: 'n' + (i - 1), id2: 'n' + i };
  }
  return { nodes, links };
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Small graph: exact repulsion path.
const g = graph(40);
runLayout('organic', g.nodes, g.links, { dimensions: 3, consistent: true });
const ns = Object.values(g.nodes);
assert.ok(ns.every(n => [n.x, n.y, n.z].every(Number.isFinite)), 'all coordinates finite');
const zs = ns.map(n => n.z);
assert.ok(Math.max(...zs) - Math.min(...zs) > DEFAULT_NODE_RADIUS * 4, 'drawing has depth');
let minGap = Infinity;
for (let a = 0; a < ns.length; a++) for (let b = a + 1; b < ns.length; b++) minGap = Math.min(minGap, dist(ns[a], ns[b]));
assert.ok(minGap >= DEFAULT_NODE_RADIUS * 2, `no overlapping nodes (closest ${minGap.toFixed(1)})`);
const linked = Object.values(g.links).map(l => dist(g.nodes[l.id1], g.nodes[l.id2]));
const meanLinked = linked.reduce((s, d) => s + d, 0) / linked.length;
let meanAll = 0; let pairs = 0;
for (let a = 0; a < ns.length; a++) for (let b = a + 1; b < ns.length; b++) { meanAll += dist(ns[a], ns[b]); pairs++; }
assert.ok(meanLinked < meanAll / pairs, 'linked nodes sit closer than average');

// Consistent runs repeat exactly.
const g2 = graph(40);
runLayout('organic', g2.nodes, g2.links, { dimensions: 3, consistent: true });
assert.deepEqual(Object.values(g2.nodes).map(n => [n.x, n.y, n.z]), ns.map(n => [n.x, n.y, n.z]), 'consistent');

// Large graph: octree path stays finite and deep.
const big = graph(900, false); // two 450-node stars: octree + grid paths (> BH_THRESHOLD)
runLayout('organic', big.nodes, big.links, { dimensions: 3, consistent: true });
const bz = Object.values(big.nodes).map(n => n.z);
assert.ok(bz.every(Number.isFinite) && Math.max(...bz) - Math.min(...bz) > 100, 'octree layout');
const bn = Object.values(big.nodes);
let bigGap = Infinity;
for (let a = 0; a < bn.length; a++) for (let b = a + 1; b < bn.length; b++) bigGap = Math.min(bigGap, dist(bn[a], bn[b]));
assert.ok(bigGap >= DEFAULT_NODE_RADIUS * 2 - 1, `grid overlap pass separates large graphs (closest ${bigGap.toFixed(1)})`);

// Any 2D run flattens z; 2D nodes never gain a z.
runLayout('radial', g.nodes, g.links, { consistent: true });
assert.ok(Object.values(g.nodes).every(n => n.z === 0), '2D run flattens');
const flat = graph(10);
runLayout('organic', flat.nodes, flat.links, { consistent: true });
assert.ok(Object.values(flat.nodes).every(n => n.z === undefined), '2D nodes stay 2D');

// Many components: the small ones surround the main one in depth, not on a flat ring.
const parts = { nodes: {}, links: {} };
for (let i = 0; i < 30; i++) parts.nodes['m' + i] = { id: 'm' + i };
for (let i = 1; i < 30; i++) parts.links['ml' + i] = { id: 'ml' + i, id1: 'm' + Math.floor((i - 1) / 2), id2: 'm' + i };
for (let i = 0; i < 24; i++) parts.nodes['s' + i] = { id: 's' + i }; // 24 singletons
runLayout('organic', parts.nodes, parts.links, { dimensions: 3, consistent: true });
const sats = Array.from({ length: 24 }, (_, i) => parts.nodes['s' + i]);
const spread = k => { const v = sats.map(n => n[k]); return Math.max(...v) - Math.min(...v); };
assert.ok(spread('z') > 0.5 * Math.max(spread('x'), spread('y')), `satellites spread in depth (x ${spread('x').toFixed(0)}, y ${spread('y').toFixed(0)}, z ${spread('z').toFixed(0)})`);
const core = Array.from({ length: 30 }, (_, i) => parts.nodes['m' + i]);
const coreR = Math.max(...core.map(n => Math.hypot(n.x, n.y, n.z)));
assert.ok(sats.every(n => Math.hypot(n.x, n.y, n.z) > coreR), 'satellites sit outside the main component');

// 3D layered layouts: a cone tree on a vertical pillar through the top node.
const tree = () => ({
  nodes: { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' }, d: { id: 'd' }, e: { id: 'e' } },
  links: {
    ab: { id: 'ab', id1: 'a', id2: 'b' },
    ac: { id: 'ac', id1: 'a', id2: 'c' },
    bd: { id: 'bd', id1: 'b', id2: 'd' },
    be: { id: 'be', id1: 'b', id2: 'e' },
  },
});
const pillar = (t, name, opts) => {
  const g = tree();
  runLayout(name, g.nodes, g.links, { dimensions: 3, ...opts });
  const n = g.nodes;
  const axis = n.a.x;
  assert.equal(n.a.z, 0, `${name}: the top node sits on the pillar (z = 0)`);
  // Every tier is a flat ring: one y and one radius from the pillar.
  [['a'], ['b', 'c'], ['d', 'e']].forEach(tier => {
    const ys = tier.map(id => n[id].y);
    const rs = tier.map(id => Math.hypot(n[id].x - axis, n[id].z));
    assert.ok(Math.max(...ys) - Math.min(...ys) < 1e-6, `${name}: tier ${tier} is level`);
    assert.ok(Math.max(...rs) - Math.min(...rs) < 1e-6, `${name}: tier ${tier} is a ring around the pillar`);
  });
  // The pillar is the orbit pivot's axis: the drawing's bounds centre sits on it.
  const all = Object.values(n);
  const mid = k => (Math.min(...all.map(v => v[k])) + Math.max(...all.map(v => v[k]))) / 2;
  assert.ok(Math.abs(mid('x') - axis) < 1e-6 && Math.abs(mid('z')) < 1e-6, `${name}: the pillar runs through the centre of the drawing`);
  // The cone names its tip, so the view can turn the drawing about that node.
  const tip = layoutApex(g.nodes);
  assert.ok(tip && tip.id === 'a' && Math.abs(tip.x - axis) < 1e-9 && tip.z === 0 && Math.abs(tip.y - n.a.y) < 1e-9, `${name}: the top node is marked as the cone's tip`);
  // A cone: the rings widen in a straight line from the apex on the top node.
  const ring = id => Math.hypot(n[id].x - axis, n[id].z);
  assert.ok(ring('b') > 0 && Math.abs(ring('d') - 2 * ring('b')) < 1e-6, `${name}: the rings widen in a straight line from the apex`);
  return n;
};
const down = pillar('hierarchy', 'hierarchy', { top: 'a' });
assert.ok(down.a.y < down.b.y && down.b.y < down.d.y, 'hierarchy: the top node is at the top of the pillar');
const up = pillar('sequential', 'sequential', { orientation: 'up' });
assert.ok(up.a.y > up.b.y && up.b.y > up.d.y, 'sequential (up): the same cone tree upside down, top node at the bottom');

// Any other layout takes the tip away again.
const plain = tree();
runLayout('hierarchy', plain.nodes, plain.links, { dimensions: 3, top: 'a' });
assert.equal(layoutApex(plain.nodes).id, 'a', 'the cone tree marks its tip');
runLayout('organic', plain.nodes, plain.links, { dimensions: 3, consistent: true });
assert.equal(layoutApex(plain.nodes), null, 'a force layout leaves no tip behind');

console.log('layout3d: ok');
