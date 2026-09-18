/**
 * Persisted suite for `src/quadtree.js` (3 importers, 559 lines).
 *
 * A Morton-order quadtree and the Barnes-Hut approximation on top of it. Points are sorted once by Z-order
 * code, which makes every quadrant of every node a contiguous run — so a node needs only a `[beginIdx, endIdx]`
 * pair and subdividing is three binary searches rather than a partition.
 *
 * This module is unusually well suited to assertion by *invariant* rather than by fixture, and the suite leans
 * on that wherever it can, because the intermediate numbers are meaningless on their own:
 *
 *  1. **`mortonCode` is checked against an independent interleave** over 3,000 random pairs, not against
 *     recorded constants. A transcription error in any of the four shift/mask stages fails immediately.
 *  2. **Mass is conserved**: every internal node's mass equals the sum of its children's, and the root's centre
 *     of mass equals the mass-weighted mean of the input. This is the assertion that pins the RECONSTRUCTED
 *     ancestor walk in `computeExpansions` — see that section.
 *  3. **`theta = 0` must be exact.** With no approximation Barnes-Hut has to agree with brute force to floating
 *     point. That one assertion exercises the tree shape, the leaf spans, the Morton ordering and `nextDFS`
 *     simultaneously, and it is the strongest single statement available about the whole structure.
 *  4. **Total mass seen by the kernel is invariant in theta.** Raising theta changes how many kernel calls
 *     happen but never how much mass is accounted for. A subtree double-counted or skipped breaks this even
 *     when the force happens to look plausible.
 *
 * Two traps are pinned explicitly: `traverse` yields the same `aabb` object every step, and points outside the
 * bounding box are swapped past the end of `zorder` rather than rejected, silently shrinking `N`.
 *
 * Run: node core-quadtree.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  mortonCode, lastIndexAtOrBelow, QuadNode, QuadPath, Quadtree, BarnesHutTree, quadtrees,
} from '../src/geometry/quadtree.js';
import * as boxes from '../src/geometry/box.js';
import { tensorFrom, tensorOfShape } from '../src/geometry/tensor.js';

/** Quadrant order used throughout the module. */
const NW = 0;
const NE = 1;
const SW = 2;
const SE = 3;

/** A rank-1 view over a plain array, which is what `build` consumes. */
const view = values => tensorFrom(Float64Array.from(values));
const close = (actual, expected, why, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${why}: ${actual} !== ${expected}`);
/** Drains `traverse`, copying each box, since the iterator reuses one. */
const drainNodes = iterator => {
  const out = [];
  for (let step = iterator.next(); !step.done; step = iterator.next()) {
    const { id, aabb, count } = step.value;
    out.push({ id, count, tl: [aabb.tl.x, aabb.tl.y], br: [aabb.br.x, aabb.br.y] });
  }
  return out;
};

// --- `mortonCode` ----------------------------------------------------------------------------------
{
  // Interleaved with y in the ODD bits and x in the even ones. Asserted against an independently written
  // interleave rather than recorded constants, so a wrong mask or shift in any of the four stages fails.
  const reference = (x, y) => {
    let code = 0;
    for (let bit = 0; bit < 16; bit++) {
      code |= ((x >> bit) & 1) << (2 * bit);
      code |= ((y >> bit) & 1) << (2 * bit + 1);
    }
    return code >>> 0;
  };
  // Deterministic sweep of the interesting bit patterns...
  for (const x of [0, 1, 2, 3, 255, 256, 0xaaaa, 0x5555, 0xffff]) {
    for (const y of [0, 1, 2, 3, 255, 256, 0xaaaa, 0x5555, 0xffff]) {
      assert.strictEqual(mortonCode(x, y), reference(x, y), `mortonCode(${x}, ${y})`);
    }
  }
  // ...then a pseudo-random sweep, seeded so a failure is reproducible.
  let seed = 12345;
  const nextRandom = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let trial = 0; trial < 3000; trial++) {
    const x = Math.floor(nextRandom() * 65536);
    const y = Math.floor(nextRandom() * 65536);
    assert.strictEqual(mortonCode(x, y), reference(x, y), `random pair (${x}, ${y})`);
  }
}
{
  // The two channels are cleanly separated: x occupies the even bits alone and y the odd bits alone.
  assert.strictEqual(mortonCode(0xffff, 0), 0x55555555, 'x fills every even bit');
  assert.strictEqual(mortonCode(0, 0xffff), 0xaaaaaaaa, 'y fills every odd bit');
  assert.strictEqual(mortonCode(0xffff, 0xffff), 0xffffffff, 'together they fill 32 bits');
  assert.strictEqual(mortonCode(0, 0), 0);
  // Unsigned: the top bit set must not come back negative, which `>>> 0` is there to guarantee.
  assert.ok(mortonCode(0, 0xffff) > 0, 'result is unsigned');
  assert.ok(mortonCode(0xffff, 0xffff) > 0);
  // Monotone in each channel while the other is fixed -- the property that makes sorting by code group points.
  for (let x = 0; x < 64; x++) {
    assert.ok(mortonCode(x + 1, 0) > mortonCode(x, 0), `monotone in x at ${x}`);
    assert.ok(mortonCode(0, x + 1) > mortonCode(0, x), `monotone in y at ${x}`);
  }
}

// --- `lastIndexAtOrBelow` --------------------------------------------------------------------------
{
  // Last position whose code is at most `maxCode`, or `begin - 1` when none is. The `begin - 1` convention is
  // what `buildTree` tests against with `lastNW >= from`, so it is load-bearing rather than incidental.
  const codes = new Uint32Array([10, 20, 30, 40, 50]);
  const order = new Int32Array([0, 1, 2, 3, 4]);
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 5), -1, 'none qualify, so begin - 1');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 9), -1, 'just below the first');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 10), 0, 'inclusive at the boundary');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 15), 0, 'between entries');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 20), 1);
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 50), 4, 'all qualify, so end');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 0, 4, 999), 4, 'and beyond');
  // A sub-range respects `begin`, including its own `begin - 1` answer.
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 2, 4, 35), 2);
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 2, 4, 5), 1, 'begin - 1 for this range, not -1');
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 2, 4, 50), 4);
  // Single-element ranges.
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 3, 3, 40), 3);
  assert.strictEqual(lastIndexAtOrBelow(order, codes, 3, 3, 39), 2);
}
{
  // Codes are read THROUGH `order`, not positionally -- the indirection is the whole point, since `order` is
  // the Morton permutation. A reversed permutation over reversed codes must give the same answer as the
  // identity case above.
  const reversedOrder = new Int32Array([4, 3, 2, 1, 0]);
  const codesForReversed = new Uint32Array([50, 40, 30, 20, 10]);
  assert.strictEqual(lastIndexAtOrBelow(reversedOrder, codesForReversed, 0, 4, 35), 2,
    'positions are indices into `order`, and codes are indexed by the value found there');
}

// --- `QuadNode` ------------------------------------------------------------------------------------
{
  const node = new QuadNode(3, NE, 7, 9);
  assert.deepStrictEqual({ ...node }, { parentIdx: 3, quad: NE, beginIdx: 7, endIdx: 9, firstChild: -1 });
  assert.strictEqual(node.firstChild, -1, 'a fresh node is a leaf, and -1 is the marker');
}

// --- `QuadPath` ------------------------------------------------------------------------------------
{
  // Bounds are DERIVED from the quadrant choices along the path rather than stored per node, which is what
  // lets a node be two integers. A deliberately non-square box catches an axis mix-up.
  const rootBox = boxes.create(0, 80, 0, 40);
  const tree = [new QuadNode(-1, -1, 0, 0)];
  const path = new QuadPath(tree, rootBox);
  assert.strictEqual(path.w0, 80);
  assert.strictEqual(path.h0, 40);
  close(path.hypot0, Math.hypot(80, 40), 'the diagonal, which is the Barnes-Hut size measure');
  assert.strictEqual(path.depth, 0);
  assert.strictEqual(path.currentIdx, 0);
  assert.strictEqual(path.hypot, path.hypot0, 'reset restores the root diagonal');
  assert.strictEqual(path.path.length, Quadtree.MAX_DEPTH, 'the path buffer is sized to the depth limit');

  const target = boxes.create(0, 0, 0, 0);
  path.copyTo(target);
  assert.deepStrictEqual(
    { tl: { ...target.tl }, br: { ...target.br } },
    { tl: { x: 0, y: 0 }, br: { x: 80, y: 40 } },
    'at depth 0 the derived box is the root box',
  );
}
{
  // Each level halves the diagonal, and each quadrant takes the expected corner. All four are asserted,
  // because a swapped pair is the classic error and no single quadrant reveals it.
  const rootBox = boxes.create(0, 80, 0, 40);
  const tree = [new QuadNode(-1, -1, 0, 0), null];
  const path = new QuadPath(tree, rootBox);
  const target = boxes.create(0, 0, 0, 0);
  const expected = {
    [NW]: { tl: [0, 0], br: [40, 20] },
    [NE]: { tl: [40, 0], br: [80, 20] },
    [SW]: { tl: [0, 20], br: [40, 40] },
    [SE]: { tl: [40, 20], br: [80, 40] },
  };
  for (const quad of [NW, NE, SW, SE]) {
    tree[1] = new QuadNode(0, quad, 0, 0);
    path.reset();
    path.descend(1);
    assert.strictEqual(path.depth, 1);
    close(path.hypot, Math.hypot(80, 40) / 2, 'one level halves the diagonal');
    path.copyTo(target);
    assert.deepStrictEqual(
      [[target.tl.x, target.tl.y], [target.br.x, target.br.y]],
      [expected[quad].tl, expected[quad].br],
      `quadrant ${quad}`,
    );
  }
}
{
  // `descend` and `pop` are inverses, on both the depth and the diagonal.
  const rootBox = boxes.create(0, 80, 0, 40);
  const tree = [new QuadNode(-1, -1, 0, 0), new QuadNode(0, NW, 0, 0), new QuadNode(1, SE, 0, 0)];
  const path = new QuadPath(tree, rootBox);
  path.descend(1);
  path.descend(2);
  assert.strictEqual(path.depth, 2);
  close(path.hypot, Math.hypot(80, 40) / 4, 'two levels quarter it');
  assert.strictEqual(path.currentIdx, 2);
  assert.strictEqual(path.pop(), 2, 'pop returns the node it left');
  assert.strictEqual(path.depth, 1);
  assert.strictEqual(path.currentIdx, 1, 'and restores the parent as current');
  close(path.hypot, Math.hypot(80, 40) / 2);
  assert.strictEqual(path.pop(), 1);
  assert.strictEqual(path.depth, 0);
  close(path.hypot, Math.hypot(80, 40), 'back to the root diagonal');
}
{
  // `resize` re-derives the geometry and resets, so one path object can be reused for a rebuilt tree.
  const path = new QuadPath([new QuadNode(-1, -1, 0, 0)], boxes.create(0, 10, 0, 10));
  path.descend(0);
  path.resize(boxes.create(0, 200, 0, 100));
  assert.strictEqual(path.w0, 200);
  assert.strictEqual(path.h0, 100);
  assert.strictEqual(path.depth, 0, 'and it reset');
  close(path.hypot, Math.hypot(200, 100));
}

// --- `Quadtree.build` -----------------------------------------------------------------------------
{
  // Four points, one per quadrant, with explicit bounds: the root splits once into exactly four leaves, in
  // NW/NE/SW/SE order, each holding one point.
  const tree = new Quadtree(3, 2);
  tree.build(view([1, 9, 1, 9]), view([1, 1, 9, 9]), boxes.create(0, 10, 0, 10));
  assert.strictEqual(tree.N, 4);
  assert.strictEqual(tree.tree.length, 5, 'a root and four leaves');
  assert.deepStrictEqual(
    tree.tree.map(node => [node.parentIdx, node.quad, node.beginIdx, node.endIdx, node.firstChild]),
    [
      [-1, -1, 0, 3, 1],
      [0, NW, 0, 0, -1],
      [0, NE, 1, 1, -1],
      [0, SW, 2, 2, -1],
      [0, SE, 3, 3, -1],
    ],
    'children are contiguous from firstChild, in quadrant order',
  );
  // The derived boxes tile the root exactly.
  assert.deepStrictEqual(drainNodes(tree.traverse()), [
    { id: 0, count: 4, tl: [0, 0], br: [10, 10] },
    { id: 1, count: 1, tl: [0, 0], br: [5, 5] },
    { id: 2, count: 1, tl: [5, 0], br: [10, 5] },
    { id: 3, count: 1, tl: [0, 5], br: [5, 10] },
    { id: 4, count: 1, tl: [5, 5], br: [10, 10] },
  ]);
}
{
  // Every point lands in the node whose derived box contains it. Asserted over a larger scattered set, since
  // this is the property the whole Morton scheme exists to provide and one fixture cannot show it.
  const count = 60;
  const xs = [];
  const ys = [];
  for (let at = 0; at < count; at++) {
    xs.push((at * 37) % 100);
    ys.push((at * 61) % 100);
  }
  const tree = new Quadtree(5, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 100, 0, 100));
  const order = tree.zorder;
  for (const { id, aabb, count: held } of (() => {
    const rows = [];
    const iterator = tree.traverse();
    for (let step = iterator.next(); !step.done; step = iterator.next()) {
      rows.push({ id: step.value.id, aabb: boxes.copy(step.value.aabb), count: step.value.count });
    }
    return rows;
  })()) {
    const node = tree.tree[id];
    assert.strictEqual(held, node.endIdx - node.beginIdx + 1, 'count matches the span');
    for (let position = node.beginIdx; position <= node.endIdx; position++) {
      const point = order[position];
      assert.ok(
        boxes.contains(aabb, xs[point], ys[point], 1e-9),
        `point ${point} at (${xs[point]}, ${ys[point]}) lies in node ${id}'s derived box`,
      );
    }
  }
  // And the sort really did group by Morton code: codes along `order` are non-decreasing.
  const scale = 65535 / 100;
  let previous = -1;
  for (let position = 0; position < tree.N; position++) {
    const point = order[position];
    const code = mortonCode((xs[point] * scale) >>> 0, (ys[point] * scale) >>> 0);
    assert.ok(code >= previous, `codes non-decreasing at position ${position}`);
    previous = code;
  }
}
{
  // Bounds are computed from the data when omitted -- the tight min/max, not a padded box.
  const tree = new Quadtree(2, 2);
  tree.build(view([2, 8]), view([3, 7]));
  assert.deepStrictEqual(
    { tl: { ...tree.aabb.tl }, br: { ...tree.aabb.br } },
    { tl: { x: 2, y: 3 }, br: { x: 8, y: 7 } },
  );
  // Supplied bounds are COPIED, so a caller mutating its box afterwards cannot corrupt the tree.
  const supplied = boxes.create(0, 10, 0, 10);
  const other = new Quadtree(2, 2);
  other.build(view([1, 9]), view([1, 9]), supplied);
  assert.notStrictEqual(other.aabb, supplied, 'copied, not retained');
  supplied.br.x = 999;
  assert.strictEqual(other.aabb.br.x, 10, 'so the tree is unaffected');
}
{
  // Points outside the box are not an error: they are swapped past the end of `order`, which SHRINKS `N` and
  // leaves them in the tail. So `zorder` still holds every point, but only the first `N` participate.
  const tree = new Quadtree(3, 2);
  tree.build(view([1, 99, 5, -50]), view([1, 1, 5, 5]), boxes.create(0, 10, 0, 10));
  assert.strictEqual(tree.N, 2, 'two of the four are outside');
  assert.strictEqual(tree.zorder.length, 4, 'but none were dropped from the array');
  assert.deepStrictEqual([...tree.zorder].slice(0, 2).sort(), [0, 2], 'the inside points are the active prefix');
  assert.deepStrictEqual([...tree.zorder].slice(2).sort(), [1, 3], 'the outside points are in the tail');
  assert.strictEqual(tree.tree[0].beginIdx, 0);
  assert.strictEqual(tree.tree[0].endIdx, 1, 'the root spans only the active prefix');
}
{
  // `maxDepth` is inferred as `ceil(log(count + 1))`, clamped to [1, MAX_DEPTH], when the constructor is not
  // given one. Natural log, not log2 -- which is why 10,000 points gives 10 rather than 14.
  for (const [count, expected] of [[1, 1], [2, 2], [5, 2], [10, 3], [100, 5], [10000, 10]]) {
    const tree = new Quadtree(undefined, 2);
    const xs = Array.from({ length: count }, (_, at) => at);
    tree.build(view(xs), view(xs.map(() => 0)));
    assert.strictEqual(tree.maxDepth, expected, `${count} points`);
    assert.strictEqual(tree.maxDepth, Math.max(1, Math.min(15, Math.ceil(Math.log(count + 1)))));
  }
  // An explicit depth is respected and never re-inferred.
  const fixed = new Quadtree(7, 2);
  fixed.build(view([1, 2, 3]), view([1, 2, 3]));
  assert.strictEqual(fixed.maxDepth, 7);
  // The LOWER clamp is what an empty build exercises: `ceil(log(1))` is 0, and a depth of 0 would mean a tree
  // that can never subdivide. This is the only input that distinguishes the clamp's lower bound.
  const none = new Quadtree(undefined, 2);
  none.build(view([]), view([]));
  assert.strictEqual(none.maxDepth, 1, 'clamped up to 1, not left at 0');
}
{
  // `splitThreshold` gates subdivision through `endIdx - beginIdx >= splitThreshold - 1`, so a threshold of 1
  // splits until the depth limit and a large one leaves the root a leaf.
  const sizes = [1, 2, 3, 5].map(threshold => {
    const tree = new Quadtree(4, threshold);
    tree.build(view([1, 2, 8, 9]), view([1, 2, 8, 9]), boxes.create(0, 10, 0, 10));
    return tree.tree.length;
  });
  assert.deepStrictEqual(sizes, [13, 9, 3, 1], 'more nodes at a lower threshold; 5 leaves the root alone');
  const unsplit = new Quadtree(4, 5);
  unsplit.build(view([1, 2, 8, 9]), view([1, 2, 8, 9]), boxes.create(0, 10, 0, 10));
  assert.strictEqual(unsplit.tree[0].firstChild, -1, 'the root stayed a leaf');
  // The default threshold is 2.
  assert.strictEqual(new Quadtree(4).splitThreshold, 2);
}
{
  // `maxDepth` really does cap the descent, however clustered the points.
  const tree = new Quadtree(2, 1);
  const xs = Array.from({ length: 30 }, (_, at) => 1 + at * 1e-6);
  tree.build(view(xs), view(xs), boxes.create(0, 10, 0, 10));
  const path = new QuadPath(tree.tree, tree.aabb);
  let deepest = 0;
  let current = 0;
  while (current >= 0) {
    deepest = Math.max(deepest, path.depth);
    current = Quadtree.nextDFS(tree.tree, path, true);
  }
  assert.ok(deepest <= 2, `never deeper than maxDepth (reached ${deepest})`);
}
{
  // Degenerate inputs must not throw. A zero-extent box makes both Morton scales 0, so every point codes to 0.
  const collapsed = new Quadtree(4, 2);
  collapsed.build(view([5, 5]), view([5, 5]));
  assert.strictEqual(collapsed.N, 2, 'both points are inside a zero-extent box');
  assert.ok(collapsed.tree.length >= 1);
  // An empty input still leaves a single root node, spanning nothing.
  const empty = new Quadtree(3, 2);
  empty.build(view([]), view([]));
  assert.strictEqual(empty.N, 0);
  assert.strictEqual(empty.tree.length, 1, 'the root is always pushed');
  assert.strictEqual(empty.tree[0].endIdx, -1, 'with an empty span');
  assert.deepStrictEqual(drainNodes(empty.traverse()).map(node => node.count), [0],
    'and traverse reports a count of 0 rather than failing');
}
{
  // `zorder` is reused between builds of the same size and reallocated when the size changes.
  const tree = new Quadtree(3, 2);
  tree.build(view([1, 2]), view([1, 2]));
  const first = tree.zorder;
  tree.build(view([3, 4]), view([3, 4]));
  assert.strictEqual(tree.zorder, first, 'same length, so the buffer is kept');
  tree.build(view([1, 2, 3]), view([1, 2, 3]));
  assert.notStrictEqual(tree.zorder, first, 'a different length forces a reallocation');
  assert.strictEqual(tree.zorder.length, 3);
}

// --- `traverse` -----------------------------------------------------------------------------------
{
  // The yielded `aabb` is ONE object, overwritten each step. So collecting without copying gives N references
  // to the last box -- exactly the trap `core-graph-traversal.mjs` documents for its iterators.
  const tree = new Quadtree(3, 2);
  tree.build(view([1, 9, 1, 9]), view([1, 1, 9, 9]), boxes.create(0, 10, 0, 10));
  const boxesSeen = [];
  const iterator = tree.traverse();
  for (let step = iterator.next(); !step.done; step = iterator.next()) boxesSeen.push(step.value.aabb);
  assert.strictEqual(boxesSeen.length, 5);
  assert.ok(boxesSeen.every(box => box === boxesSeen[0]), 'every step handed back the same object');
  // `size` is advertised up front, before any draining.
  assert.strictEqual(tree.traverse().size, tree.tree.length);
  // An untouched tree yields nothing at all rather than a root.
  assert.deepStrictEqual(drainNodes(new Quadtree(3, 2).traverse()), [], 'no build, no nodes');
}

// --- `nextDFS` ------------------------------------------------------------------------------------
{
  const tree = new Quadtree(3, 2);
  tree.build(view([1, 9, 1, 9]), view([1, 1, 9, 9]), boxes.create(0, 10, 0, 10));
  // Descending visits every node, depth first.
  const walk = descend => {
    const path = new QuadPath(tree.tree, tree.aabb);
    const visited = [];
    let current = 0;
    while (current >= 0) {
      visited.push(current);
      current = Quadtree.nextDFS(tree.tree, path, descend);
    }
    return visited;
  };
  assert.deepStrictEqual(walk(true), [0, 1, 2, 3, 4], 'depth first, children before siblings');
  // `descend: false` prunes the subtree, which is how Barnes-Hut stops at an approximated node.
  assert.deepStrictEqual(walk(false), [0], 'the root alone');
}
{
  // On a deeper tree the walk must return to ancestors correctly, not stop at the first exhausted parent.
  const tree = new Quadtree(4, 1);
  const xs = [];
  const ys = [];
  for (let at = 0; at < 20; at++) {
    xs.push((at * 13) % 40);
    ys.push((at * 29) % 40);
  }
  tree.build(view(xs), view(ys), boxes.create(0, 40, 0, 40));
  const path = new QuadPath(tree.tree, tree.aabb);
  const visited = [];
  let current = 0;
  while (current >= 0) {
    visited.push(current);
    current = Quadtree.nextDFS(tree.tree, path, true);
  }
  assert.strictEqual(visited.length, tree.tree.length, 'every node visited exactly once');
  assert.strictEqual(new Set(visited).size, visited.length, 'and none twice');
  assert.strictEqual(path.depth, 0, 'the path unwound completely');
  // A parent is always visited before its children, since the walk is pre-order.
  const positionOf = new Map(visited.map((node, at) => [node, at]));
  for (let node = 1; node < tree.tree.length; node++) {
    assert.ok(positionOf.get(tree.tree[node].parentIdx) < positionOf.get(node), `parent of ${node} comes first`);
  }
}

// --- `BarnesHutTree`: mass and centre of mass ----------------------------------------------------
{
  // Four unit masses at the corners: the root's centre of mass is the middle, each leaf holds its own point.
  const tree = new BarnesHutTree('f64', 3, 2);
  tree.build(view([0, 10, 0, 10]), view([0, 0, 10, 10]), boxes.create(0, 10, 0, 10), view([1, 1, 1, 1]));
  const expansions = tree.outboundExpansions;
  assert.deepStrictEqual([...expansions.shape], [tree.tree.length, 3], 'a [nodeCount, 3] tensor of [x, y, mass]');
  close(expansions.get(0, 0), 5, 'root centre of mass x');
  close(expansions.get(0, 1), 5, 'root centre of mass y');
  close(expansions.get(0, 2), 4, 'root mass is the total');
  for (let node = 1; node < tree.tree.length; node++) {
    close(expansions.get(node, 2), 1, `leaf ${node} holds one unit mass`);
  }
}
{
  // Unequal masses: the centre of mass is the mass-WEIGHTED mean, not the midpoint.
  const tree = new BarnesHutTree('f64', 3, 2);
  tree.build(view([0, 10]), view([0, 0]), boxes.create(0, 10, 0, 10), view([1, 3]));
  close(tree.outboundExpansions.get(0, 0), 7.5, 'weighted toward the heavier point');
  close(tree.outboundExpansions.get(0, 1), 0);
  close(tree.outboundExpansions.get(0, 2), 4);
}

// --- The RECONSTRUCTED ancestor walk in `computeExpansions` --------------------------------------
// The artifact's ancestor loop was `for (; f >= 0;)` with no local `f`, so it resolved to a module-level
// `let f = false`. Since `false >= 0` is true and `tree[false]` is `tree[0]`, it credited every leaf's mass to
// the ROOT once and stopped -- leaving every intermediate node's centre of mass empty. The port initialises
// the cursor to the leaf, which is a deliberate deviation, so it needs the strongest available pin.
//
// Mass conservation is that pin: with the defect, intermediate nodes hold zero mass and the invariant fails
// everywhere; with the fix it holds exactly. Asserted over a tree deep enough to have real intermediate
// levels, not just a root and leaves.
{
  const count = 40;
  const xs = [];
  const ys = [];
  const masses = [];
  for (let at = 0; at < count; at++) {
    xs.push((at * 37) % 100);
    ys.push((at * 61) % 100);
    masses.push(1 + (at % 3));
  }
  const tree = new BarnesHutTree('f64', 4, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 100, 0, 100), view(masses));
  const expansions = tree.outboundExpansions;

  // There really are intermediate nodes, or the test proves nothing.
  const intermediates = tree.tree.filter(node => node.firstChild >= 0 && node.parentIdx >= 0);
  assert.ok(intermediates.length > 5, `the fixture has intermediate nodes (${intermediates.length})`);
  for (const node of intermediates) {
    assert.ok(expansions.get(tree.tree.indexOf(node), 2) > 0, 'and every one of them carries mass');
  }

  // Every internal node's mass is the sum of its children's.
  for (let index = 0; index < tree.tree.length; index++) {
    const node = tree.tree[index];
    if (node.firstChild < 0) continue;
    let childMass = 0;
    for (let child = node.firstChild; child < tree.tree.length && tree.tree[child].parentIdx === index; child++) {
      childMass += expansions.get(child, 2);
    }
    close(childMass, expansions.get(index, 2), `node ${index} mass equals the sum of its children`);
  }

  // The leaves partition the points, so their masses sum to the total exactly once.
  const totalMass = masses.reduce((sum, mass) => sum + mass, 0);
  let leafMass = 0;
  for (let index = 0; index < tree.tree.length; index++) {
    if (tree.tree[index].firstChild < 0) leafMass += expansions.get(index, 2);
  }
  close(leafMass, totalMass, 'leaf masses sum to the total, so nothing is double counted');
  close(expansions.get(0, 2), totalMass, 'and the root agrees');

  // The root centre of mass is the mass-weighted mean of every input point.
  let weightedX = 0;
  let weightedY = 0;
  for (let at = 0; at < count; at++) {
    weightedX += xs[at] * masses[at];
    weightedY += ys[at] * masses[at];
  }
  close(expansions.get(0, 0), weightedX / totalMass, 'root centre of mass x', 1e-9);
  close(expansions.get(0, 1), weightedY / totalMass, 'root centre of mass y', 1e-9);

  // Each internal node's centre of mass is the weighted mean of its children's.
  for (let index = 0; index < tree.tree.length; index++) {
    const node = tree.tree[index];
    if (node.firstChild < 0) continue;
    let sumX = 0;
    let sumY = 0;
    let sumMass = 0;
    for (let child = node.firstChild; child < tree.tree.length && tree.tree[child].parentIdx === index; child++) {
      const mass = expansions.get(child, 2);
      sumX += expansions.get(child, 0) * mass;
      sumY += expansions.get(child, 1) * mass;
      sumMass += mass;
    }
    close(expansions.get(index, 0), sumX / sumMass, `node ${index} centre of mass x`, 1e-8);
    close(expansions.get(index, 1), sumY / sumMass, `node ${index} centre of mass y`, 1e-8);
  }
}

// --- `runOnPoint` / `runOnPoints` -----------------------------------------------------------------
{
  // theta = 0 is EXACT: `hypot / distance < 0` is never true, so the walk always descends to leaves and every
  // point is visited individually. It must therefore match brute force to floating point. This single
  // assertion covers the tree shape, the leaf spans, the Morton ordering and `nextDFS` at once.
  const count = 25;
  const xs = [];
  const ys = [];
  const masses = [];
  for (let at = 0; at < count; at++) {
    xs.push((at * 7) % 13);
    ys.push((at * 11) % 13);
    masses.push(1 + (at % 4));
  }
  const tree = new BarnesHutTree('f64', 6, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 13, 0, 13), view(masses));
  const kernel = (x, y, mass, otherX, otherY, otherMass, out) => {
    const dx = otherX - x;
    const dy = otherY - y;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared > 0) {
      out.x += (otherMass * dx) / distanceSquared;
      out.y += (otherMass * dy) / distanceSquared;
    }
  };
  const approximate = { x: 0, y: 0 };
  tree.runOnPoint(kernel, 100, 100, 1, approximate, 0);
  const bruteForce = { x: 0, y: 0 };
  for (let at = 0; at < count; at++) kernel(100, 100, 1, xs[at], ys[at], masses[at], bruteForce);
  close(approximate.x, bruteForce.x, 'theta 0 matches brute force in x', 1e-12);
  close(approximate.y, bruteForce.y, 'theta 0 matches brute force in y', 1e-12);
}
{
  // Total mass reaching the kernel is INVARIANT in theta: raising it changes how many calls happen, never how
  // much mass is accounted for. A subtree skipped or double counted breaks this even when the resulting force
  // still looks plausible.
  const count = 30;
  const xs = [];
  const ys = [];
  for (let at = 0; at < count; at++) {
    xs.push(at % 6);
    ys.push(Math.floor(at / 6));
  }
  const tree = new BarnesHutTree('f64', 5, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 6, 0, 6), view(xs.map(() => 1)));
  const callCounts = [];
  for (const theta of [0, 0.3, 0.5, 1, 10]) {
    const seen = { calls: 0, mass: 0 };
    tree.runOnPoint(
      (x, y, mass, otherX, otherY, otherMass, out) => { out.calls += 1; out.mass += otherMass; },
      20, 20, 1, seen, theta,
    );
    close(seen.mass, count, `total mass seen at theta ${theta}`);
    callCounts.push(seen.calls);
  }
  assert.deepStrictEqual(callCounts, [30, 4, 1, 1, 1], 'a larger theta approximates more aggressively');
  // Monotone: never more calls at a larger theta.
  for (let at = 1; at < callCounts.length; at++) {
    assert.ok(callCounts[at] <= callCounts[at - 1], 'call count is non-increasing in theta');
  }
  // The default theta is 0.5.
  const defaulted = { calls: 0, mass: 0 };
  tree.runOnPoint((x, y, m, ox, oy, om, out) => { out.calls += 1; out.mass += om; }, 20, 20, 1, defaulted);
  close(defaulted.mass, count, 'the default theta still accounts for all the mass');
  assert.strictEqual(defaulted.calls, callCounts[2], 'and behaves as theta 0.5');
}
{
  // `runOnPoints` never lets a point interact with itself, which is what `selfIndex` is for.
  const tree = new BarnesHutTree('f64', 5, 1);
  tree.build(view([0, 1, 2]), view([0, 0, 0]), boxes.create(0, 2, 0, 2), view([1, 1, 1]));
  const pairs = [];
  const xOut = tensorOfShape([3], 'f64');
  const yOut = tensorOfShape([3], 'f64');
  tree.runOnPoints((x, y, mass, otherX, otherY) => { pairs.push([x, otherX]); }, xOut, yOut, 0);
  assert.strictEqual(pairs.length, 6, 'three points, two others each');
  assert.ok(pairs.every(([self, other]) => self !== other), 'no self-interaction');
}
{
  // Self-exclusion at theta = 0 only exercises the LEAF check (`from !== selfIndex`). The `containsSelf` guard
  // on the approximation branch needs theta large enough for a node to be approximable, and a point sitting
  // INSIDE that node -- otherwise the guard is never consulted. Two tight clusters far apart give exactly that.
  //
  // Mass conservation is the discriminator: six points each seeing the other five is 30 units of mass, whatever
  // theta does to the call count. Approximating a node that contains the point itself would fold that point's
  // own mass back in and push the total above 30.
  const xs = [0, 1, 2, 100, 101, 102];
  const ys = [0, 1, 2, 100, 101, 102];
  const tree = new BarnesHutTree('f64', 5, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 102, 0, 102), view(xs.map(() => 1)));
  const callCounts = [];
  for (const theta of [0, 0.5, 1, 5]) {
    let massSeen = 0;
    let calls = 0;
    const xOut = tensorOfShape([6], 'f64');
    const yOut = tensorOfShape([6], 'f64');
    tree.runOnPoints(
      (x, y, mass, otherX, otherY, otherMass) => { massSeen += otherMass; calls += 1; },
      xOut, yOut, theta,
    );
    close(massSeen, 30, `theta ${theta}: every point sees exactly the other five`);
    callCounts.push(calls);
  }
  assert.strictEqual(callCounts[0], 30, 'theta 0 is exhaustive');
  assert.ok(callCounts[1] < callCounts[0], 'and a larger theta really did approximate');
  assert.deepStrictEqual(callCounts.slice(1), [18, 18, 18], 'each point: 2 in its own cluster + 1 approximation');
}
{
  // Results are accumulated into the out views at the point's ORIGINAL index, undoing the Morton permutation.
  const tree = new BarnesHutTree('f64', 5, 1);
  tree.build(view([0, 10]), view([0, 0]), boxes.create(0, 10, 0, 10), view([1, 1]));
  const xOut = tensorOfShape([2], 'f64');
  const yOut = tensorOfShape([2], 'f64');
  tree.runOnPoints(
    (x, y, mass, otherX, otherY, otherMass, out) => { out.x += otherX - x; out.y += otherY - y; },
    xOut, yOut, 0,
  );
  close(xOut.get(0), 10, 'point 0 was pulled +10 toward point 1');
  close(xOut.get(1), -10, 'and point 1 the other way');
  close(yOut.get(0), 0);
  close(yOut.get(1), 0);
  // Accumulated, not assigned -- a second pass doubles the result.
  tree.runOnPoints(
    (x, y, mass, otherX, otherY, otherMass, out) => { out.x += otherX - x; out.y += otherY - y; },
    xOut, yOut, 0,
  );
  close(xOut.get(0), 20, 'a second run adds to what was there');
}
{
  // The write-back must go through `index[position]`, undoing the Morton permutation. The fixture above has an
  // identity permutation, which hides a positional write entirely -- so this one is chosen for a `zorder` that
  // is NOT the identity, and the force is made to depend on which point it is.
  const xs = [9, 1, 5, 2, 8];
  const ys = [1, 9, 5, 3, 7];
  const tree = new BarnesHutTree('f64', 4, 1);
  tree.build(view(xs), view(ys), boxes.create(0, 10, 0, 10), view([1, 1, 1, 1, 1]));
  assert.ok(
    [...tree.zorder].some((point, position) => point !== position),
    `precondition: the Morton order is a real permutation (${[...tree.zorder]})`,
  );
  const xOut = tensorOfShape([5], 'f64');
  const yOut = tensorOfShape([5], 'f64');
  tree.runOnPoints(
    (x, y, mass, otherX, otherY, otherMass, out) => { out.x += otherX - x; out.y += otherY - y; },
    xOut, yOut, 0,
  );
  // Each point's total pull is (sum of all others) - (count - 1) * itself, computed independently here.
  const sumX = xs.reduce((sum, value) => sum + value, 0);
  const sumY = ys.reduce((sum, value) => sum + value, 0);
  for (let point = 0; point < 5; point++) {
    close(xOut.get(point), sumX - 5 * xs[point], `point ${point} received its OWN x force`, 1e-9);
    close(yOut.get(point), sumY - 5 * ys[point], `point ${point} received its OWN y force`, 1e-9);
  }
  // Positional write-back would scatter these onto the wrong points, so at least two must differ.
  assert.ok(new Set([...Array(5)].map((_, at) => xOut.get(at))).size > 1, 'the forces are distinguishable');
}
{
  // Both entry points guard on there being an expansion tensor, so calling before `build` is a no-op rather
  // than a crash on null.
  const untouched = new BarnesHutTree('f64', 3, 2);
  assert.strictEqual(untouched.outboundExpansions, null);
  const seen = { calls: 0 };
  untouched.runOnPoint((x, y, m, ox, oy, om, out) => { out.calls += 1; }, 0, 0, 1, seen, 0.5);
  assert.strictEqual(seen.calls, 0, 'runOnPoint does nothing');
  const xOut = tensorOfShape([1], 'f64');
  const yOut = tensorOfShape([1], 'f64');
  untouched.runOnPoints((x, y, m, ox, oy, om, out) => { out.x += 1; }, xOut, yOut, 0.5);
  assert.strictEqual(xOut.get(0), 0, 'and neither does runOnPoints');
}

// --- `buildSubset` --------------------------------------------------------------------------------
{
  // Only the listed points participate, so an excluded heavy point cannot influence the masses.
  const xs = view([0, 10, 0, 10, 5]);
  const ys = view([0, 0, 10, 10, 5]);
  const masses = view([1, 1, 1, 1, 100]);
  const tree = new BarnesHutTree('f64', 4, 1);
  const subset = Int32Array.from([0, 1, 2, 3]);
  tree.buildSubset(subset, xs, ys, boxes.create(0, 10, 0, 10), masses);
  close(tree.outboundExpansions.get(0, 2), 4, 'the excluded mass of 100 is absent');
  close(tree.outboundExpansions.get(0, 0), 5, 'centre of mass of the four corners');
  close(tree.outboundExpansions.get(0, 1), 5);
  assert.strictEqual(tree.N, 4);
}
{
  // The gathered arrays are permuted alongside `subset`, so all four stay aligned -- which is what the
  // `applyPermutation` calls after `super.build` are for. Asserted by reading the gathered values back through
  // the permuted subset.
  const sourceX = [0, 10, 0, 10, 5, 3];
  const sourceY = [0, 0, 10, 10, 5, 7];
  const sourceMass = [1, 2, 4, 8, 16, 32];
  const tree = new BarnesHutTree('f64', 4, 1);
  const subset = Int32Array.from([5, 1, 3, 0]);
  tree.buildSubset(subset, view(sourceX), view(sourceY), boxes.create(0, 10, 0, 10), view(sourceMass));
  for (let position = 0; position < tree.N; position++) {
    const point = subset[position];
    close(tree.zxs[position], sourceX[point], `zxs aligned at ${position}`);
    close(tree.zys[position], sourceY[point], `zys aligned at ${position}`);
    close(tree.zms[position], sourceMass[point], `zms aligned at ${position}`);
  }
  // And the totals reflect exactly the subset.
  const subsetMass = [...subset].reduce((sum, point) => sum + sourceMass[point], 0);
  close(tree.outboundExpansions.get(0, 2), subsetMass, 'root mass is the subset total');
}
{
  // The gather buffers GROW when a later build needs more room, and are reused when it needs less. A reuse test
  // that only ever shrinks would pass with no growth check at all, so both directions are asserted, each
  // followed by a mass check that would catch reading past the live prefix.
  const tree = new BarnesHutTree('f64', 4, 1);
  tree.build(view([0, 10]), view([0, 0]), boxes.create(0, 10, 0, 10), view([1, 1]));
  assert.strictEqual(tree.zxs.length, 2);
  close(tree.outboundExpansions.get(0, 2), 2, 'two unit masses');

  tree.build(view([0, 5, 10, 3, 7]), view([0, 5, 10, 7, 3]), boxes.create(0, 10, 0, 10), view([1, 2, 3, 4, 5]));
  assert.strictEqual(tree.zxs.length, 5, 'grown to fit the larger build');
  close(tree.outboundExpansions.get(0, 2), 15, 'and every point was gathered');

  tree.build(view([0, 10]), view([0, 0]), boxes.create(0, 10, 0, 10), view([2, 2]));
  assert.strictEqual(tree.zxs.length, 5, 'kept, not shrunk -- the buffer is a high-water mark');
  close(tree.outboundExpansions.get(0, 2), 4, 'but only the live prefix is read, so stale tail values are ignored');
}

// --- `BarnesHutTree.traverse` and the namespace --------------------------------------------------
{
  // Adds the centre of mass to each node the base traversal yields.
  const tree = new BarnesHutTree('f64', 3, 2);
  tree.build(view([0, 10]), view([0, 0]), boxes.create(0, 10, 0, 10), view([1, 3]));
  const rows = [];
  const iterator = tree.traverse();
  for (let step = iterator.next(); !step.done; step = iterator.next()) {
    const { id, count, x, y, mass } = step.value;
    rows.push({ id, count, x, y, mass });
  }
  assert.deepStrictEqual(rows, [
    { id: 0, count: 2, x: 7.5, y: 0, mass: 4 },
    { id: 1, count: 1, x: 0, y: 0, mass: 1 },
    { id: 2, count: 1, x: 10, y: 0, mass: 3 },
  ], 'the root carries the weighted centre, the leaves their own points');
}
{
  // `__proto__: null` so a lookup cannot fall through to Object.prototype -- `quadtrees.constructor` must be
  // undefined rather than a function, which is what makes the namespace safe to index with arbitrary keys.
  assert.strictEqual(Object.getPrototypeOf(quadtrees), null);
  assert.deepStrictEqual(Object.keys(quadtrees), ['BarnesHut']);
  assert.strictEqual(quadtrees.BarnesHut, BarnesHutTree, 'the class itself, not a wrapper');
  assert.strictEqual(quadtrees.constructor, undefined, 'no inherited members');
  assert.strictEqual(quadtrees.toString, undefined);
}
{
  // `BarnesHutTree` really is a `Quadtree`, and its dtype defaults to f32.
  assert.ok(new BarnesHutTree() instanceof Quadtree);
  assert.strictEqual(new BarnesHutTree().dtype, 'f32');
  assert.strictEqual(new BarnesHutTree('f64').dtype, 'f64');
  assert.strictEqual(new BarnesHutTree('f64', 5, 3).maxDepth, 5, 'depth and threshold pass through to super');
  assert.strictEqual(new BarnesHutTree('f64', 5, 3).splitThreshold, 3);
}

console.log('MODULE: all assertions passed');
