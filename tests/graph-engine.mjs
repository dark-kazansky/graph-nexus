// Textbook-value checks for the original Graph Nexus engine (src/engine/graphEngine.js).
import assert from 'node:assert/strict';
import { createGraphEngine } from '../src/engine/graphEngine.js';

const node = id => ({ type: 'node', id });
const link = (id, id1, id2, extra = {}) => ({ type: 'link', id, id1, id2, ...extra });
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

// Star: c with leaves a..d.
const star = createGraphEngine();
star.load({ items: [node('c'), ...'abcd'.split('').filter(x => x !== 'c').concat('e').map(node), ...['a', 'b', 'd', 'e'].map((x, i) => link(`s${i}`, 'c', x))] });
assert.equal(star.degrees().c, 4);
const bt = await star.betweenness({ normalization: 'unnormalized' });
close(bt.c, 6, 'star centre betweenness = C(4,2)');
close(bt.a, 0, 'leaf betweenness');
close((await star.betweenness()).c, 1, 'component-normalised centre');
// Closeness = (sum of 1/distance to reached nodes) x (nodes reached).
const cl = await star.closeness();
close(cl.c, 4 * 4, 'centre closeness: 4 x (1/1) x 4 reached');
close(cl.a, (1 + 3 / 2) * 4, 'leaf closeness: (1 + 3 x 1/2) x 4 reached');
close((await star.closeness({ normalization: 'unnormalized' })).a, 1 + 3 / 2, 'unnormalized = summed reciprocals');
// Eigenvector of the star K1,4 is centre 2 : leaf 1, scaled so the component sums to its size (5).
const eig = star.eigenCentrality();
close(eig.c, 2 * 5 / 6, 'eigen centre');
close(eig.a, 5 / 6, 'eigen leaf');
// Parallel links (A->B and B->A) are one route for betweenness, but both add eigen weight.
const par = createGraphEngine();
par.load({ items: ['a', 'b', 'c'].map(node).concat([link('1', 'a', 'b'), link('2', 'b', 'a'), link('3', 'b', 'c')]) });
close((await par.betweenness({ normalization: 'unnormalized' })).b, 1, 'parallel links do not double path counts');
const iso = createGraphEngine();
iso.load({ items: [node('lone')] });
close(iso.eigenCentrality().lone, 1, 'isolated node scores 1');
const pr = star.pageRank();
close(Object.values(pr).reduce((s, v) => s + v, 0), 1, 'pageRank sums to 1');
assert.ok(pr.c > pr.a);

// Path a -> b -> c with arrows, plus a hidden node.
const path = createGraphEngine();
path.load({ items: [node('a'), node('b'), node('c'), { ...node('h'), hi: true }, link('l1', 'a', 'b', { a2: true, d: { len: 2 } }), link('l2', 'b', 'c', { a2: true, d: { len: 3 } }), link('lh', 'c', 'h')] });
const sp = path.shortestPaths('a', 'c');
assert.deepEqual(sp.onePath, ['a', 'l1', 'b', 'l2', 'c']);
assert.deepEqual(sp.one, ['a', 'b', 'c']);
assert.equal(sp.distance, 2);
assert.equal(path.shortestPaths('a', 'c', { value: 'len' }).distance, 5);
close(path.shortestPaths('a', 'c', { value: 'len', weights: true }).distance, 1 / 2 + 1 / 3, 'reciprocal weights');
assert.deepEqual(path.distances('a'), { a: 0, b: 1, c: 2 });
assert.deepEqual(path.distances('c', { direction: 'from' }), { c: 0 });
assert.deepEqual(path.distances('c', { direction: 'to' }), { c: 0, b: 1, a: 2 });
assert.deepEqual(path.degrees({ direction: 'from' }), { a: 1, b: 1, c: 0 });
assert.deepEqual(path.degrees({ direction: 'to' }), { a: 0, b: 1, c: 1 });
assert.equal(path.degrees({ all: true }).h, 1, 'all: true includes hidden');
assert.deepEqual(path.neighbours('a', { hops: 2 }).nodes.sort(), ['b', 'c']);
assert.deepEqual(path.neighbours('b', { direction: 'from' }), { nodes: ['c'], links: ['l2'] });
assert.equal(path.shortestPaths('a', 'zz').distance, Infinity);

// Two triangles joined by a bridge, plus a pendant.
const tri = createGraphEngine();
const ids = ['a', 'b', 'c', 'x', 'y', 'z', 'p'];
tri.load({ items: [...ids.map(node), link('1', 'a', 'b'), link('2', 'b', 'c'), link('3', 'c', 'a'), link('4', 'x', 'y'), link('5', 'y', 'z'), link('6', 'z', 'x'), link('7', 'c', 'x'), link('8', 'p', 'a')] });
const kc = tri.kCores();
assert.equal(kc.maximumK, 2);
assert.equal(kc.values.p, 1);
assert.equal(kc.values.a, 2);
const clusters = tri.clusters();
assert.equal(clusters.length, 2, `two clusters, got ${JSON.stringify(clusters)}`);
assert.ok(clusters.some(c => ['a', 'b', 'c'].every(id => c.includes(id))));
assert.deepEqual(tri.clusters(), clusters, 'consistent by default');
assert.equal(tri.components().length, 1);
assert.equal(tri.components()[0].links.length, 8);
const allPaths = tri.shortestPaths('b', 'y');
assert.equal(allPaths.distance, 3);
assert.ok(allPaths.items.includes('7'));

// Self links dropped unless selfLinks; clear empties.
const loops = createGraphEngine();
loops.load({ items: [node('a'), link('s', 'a', 'a')] });
assert.equal(loops.degrees().a, 0);
const withLoops = createGraphEngine({ selfLinks: true });
withLoops.load({ items: [node('a'), link('s', 'a', 'a')] });
assert.equal(withLoops.degrees().a, 2);
withLoops.clear();
assert.deepEqual(withLoops.degrees(), {});

console.log('graph-engine: all assertions passed');
