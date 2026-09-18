/**
 * Persisted suite for `src/sequentialAlignment.js` (1 importer).
 *
 * Two helpers from the sequential layout's Brandes-Köpf horizontal alignment: one pools levels across components
 * before alignment, the other applies a class shift to a vertex's x coordinate.
 *
 * Both are shaped by decisions that a reader would plausibly reverse, and neither produces an obviously wrong number
 * when reversed — they produce a layout that is subtly crooked.
 *
 * **`poolLevelsAcrossComponents`.** All components share **common level lines** here, unlike the hierarchy layout
 * which positions each separately and then restores it. So level 0 of every component becomes one level 0. The filter
 * is the interesting part: same-level **detour** dummies are excluded, *and so is any edge touching one*, because
 * those dummies exist to route an edge off its own level and back — a drawing concern. Including them would let a
 * detour drag its endpoints sideways to line up with a node that is not really there. **Chain dummies are kept**,
 * because they are genuine intermediate positions and aligning them is what makes long edges come out straight. Two
 * kinds of dummy, opposite treatment, distinguished only by `duType` — so the suite asserts each separately.
 *
 * **`shiftedX`.** Three things, each pinned on its own:
 *
 *  - **Only a block root carries a shift.** Every other member inherits its root's position, so shifting them
 *    individually would tear the block apart. The early return is the whole safety property.
 *  - **The shift is memoised onto the sink**, so the first root of a class to ask pays for the walk and the rest read
 *    it back. Asserted by *mutating the underlying data between calls* — the only way to prove a value was cached
 *    rather than recomputed.
 *  - **`Infinity` means "no shift", not an enormous one.** It marks an unresolved or unconstrained class, and it is
 *    used as the identity for a `Math.min` fold. A version that added it would send a whole class to infinity, which
 *    is the single most consequential thing here.
 *
 * One ordering property is recorded rather than asserted as desirable: because the fold reads `against.shift` and
 * memoises as it goes, **the answer depends on the order the roots are visited**. A class asked first resolves
 * against unresolved neighbours and gets `Infinity` folded away; asked later it resolves against real values. That is
 * the artifact's transitive-resolution scheme working as designed, but it means these functions are not pure and the
 * suite says so.
 *
 * Run: node core-sequential-alignment.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { poolLevelsAcrossComponents, shiftedX } from '../src/layout-core/sequentialAlignment.js';
import { DUMMY_ID_PREFIX } from '../src/layout-core/layoutGeometry.js';

/** A real node. */
const node = id => ({ id });
/** A chain dummy: a genuine intermediate position on a long edge. Kept by the filter. */
const chainDummy = suffix => ({ id: `${DUMMY_ID_PREFIX}-chain-${suffix}`, duType: 'chain' });
/** An intra dummy: a same-level detour. Excluded by the filter. */
const intraDummy = suffix => ({ id: `${DUMMY_ID_PREFIX}-intra-${suffix}`, duType: 'intra' });

/** An id lookup from a list of items. */
const lookupOf = items => Object.fromEntries(items.map(item => [item.id, item]));

// --- poolLevelsAcrossComponents: the pooling ------------------------------------------------------
{
  // LEVEL n OF EVERY COMPONENT BECOMES ONE LEVEL n. That is the difference from the hierarchy layout, and
  // it is what puts all components on common level lines.
  const items = [node('a0'), node('a1'), node('b0'), node('b1')];
  const byComponentAndLevel = {
    A: [{ vertices: ['a0'], edges: [] }, { vertices: ['a1'], edges: [] }],
    B: [{ vertices: ['b0'], edges: [] }, { vertices: ['b1'], edges: [] }],
  };
  const pooled = poolLevelsAcrossComponents(['A', 'B'], byComponentAndLevel, lookupOf(items));

  assert.strictEqual(pooled.length, 2, 'two levels, not four');
  assert.deepStrictEqual(pooled[0].vertices, ['a0', 'b0'], 'level 0 of both components');
  assert.deepStrictEqual(pooled[1].vertices, ['a1', 'b1']);
  // Component order decides the order within a level, which is the caller's to choose.
  const reversed = poolLevelsAcrossComponents(['B', 'A'], byComponentAndLevel, lookupOf(items));
  assert.deepStrictEqual(reversed[0].vertices, ['b0', 'a0']);
}
{
  // EDGES ACCUMULATE ACROSS COMPONENTS TOO, and that needs two components both contributing edges at the
  // SAME level -- otherwise `pooled[level].edges.concat(...)` and a bare `[].concat(...)` give the same
  // answer, because there is never anything already there to preserve. Every other fixture here either has
  // one component or gives edges to only one of two.
  const items = [node('a0'), node('a1'), node('b0'), node('b1')];
  const edgeA = { id: 'ea', id1: 'a0', id2: 'a1' };
  const edgeB = { id: 'eb', id1: 'b0', id2: 'b1' };
  const pooled = poolLevelsAcrossComponents(['A', 'B'], {
    A: [{ vertices: ['a0'], edges: [edgeA] }],
    B: [{ vertices: ['b0'], edges: [edgeB] }],
  }, lookupOf(items));
  assert.strictEqual(pooled.length, 1);
  assert.deepStrictEqual(pooled[0].edges, [edgeA, edgeB],
    'both components\' edges survive at the shared level, in component order');
  assert.deepStrictEqual(pooled[0].vertices, ['a0', 'b0']);
  // Three components, so the accumulation is not merely a two-element special case.
  const third = poolLevelsAcrossComponents(['A', 'B', 'C'], {
    A: [{ vertices: [], edges: [edgeA] }],
    B: [{ vertices: [], edges: [edgeB] }],
    C: [{ vertices: [], edges: [{ id: 'ec', id1: 'a0', id2: 'b0' }] }],
  }, lookupOf(items));
  assert.deepStrictEqual(third[0].edges.map(edge => edge.id), ['ea', 'eb', 'ec']);
}
{
  // COMPONENTS OF DIFFERENT DEPTHS pool to the depth of the deepest, and the shallower one simply
  // contributes nothing to the levels it does not reach -- rather than padding them or truncating the
  // result.
  const items = [node('a0'), node('b0'), node('b1'), node('b2')];
  const pooled = poolLevelsAcrossComponents(['A', 'B'], {
    A: [{ vertices: ['a0'], edges: [] }],
    B: [
      { vertices: ['b0'], edges: [] },
      { vertices: ['b1'], edges: [] },
      { vertices: ['b2'], edges: [] },
    ],
  }, lookupOf(items));

  assert.strictEqual(pooled.length, 3);
  assert.deepStrictEqual(pooled[0].vertices, ['a0', 'b0']);
  assert.deepStrictEqual(pooled[1].vertices, ['b1'], 'A contributes nothing here');
  assert.deepStrictEqual(pooled[2].vertices, ['b2']);
  // No holes: every level is a real object, so a caller can iterate without guarding.
  pooled.forEach((level, at) => {
    assert.ok(level, `level ${at} exists`);
    assert.ok(Array.isArray(level.vertices));
    assert.ok(Array.isArray(level.edges));
  });
}
{
  // The shallower component coming SECOND is the case that exercises the `if (!pooled[level])`
  // initialisation in the other direction -- levels 1 and 2 are created by the first component and level 0
  // is appended to by both.
  const items = [node('a0'), node('a1'), node('b0')];
  const pooled = poolLevelsAcrossComponents(['A', 'B'], {
    A: [{ vertices: ['a0'], edges: [] }, { vertices: ['a1'], edges: [] }],
    B: [{ vertices: ['b0'], edges: [] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].vertices, ['a0', 'b0']);
  assert.deepStrictEqual(pooled[1].vertices, ['a1']);
}
{
  // No components at all yields an empty pool, and a component with no levels contributes nothing.
  assert.deepStrictEqual(poolLevelsAcrossComponents([], {}, {}), []);
  assert.deepStrictEqual(poolLevelsAcrossComponents(['A'], { A: [] }, {}), []);
  // A level with no vertices is preserved as an empty level rather than dropped, so level indices stay
  // meaningful.
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: [], edges: [] }, { vertices: ['x'], edges: [] }],
  }, lookupOf([node('x')]));
  assert.strictEqual(pooled.length, 2);
  assert.deepStrictEqual(pooled[0].vertices, []);
}
{
  // THE INPUTS ARE NOT MUTATED -- `concat` and `filter` both allocate. That matters because the caller
  // still needs the per-component levels afterwards to restore positions.
  const items = [node('a0'), intraDummy('1')];
  const level = { vertices: ['a0', intraDummy('1').id], edges: [] };
  const byComponentAndLevel = { A: [level] };
  const before = [...level.vertices];
  poolLevelsAcrossComponents(['A'], byComponentAndLevel, lookupOf(items));
  assert.deepStrictEqual(level.vertices, before, 'the source level is untouched');
}

// --- the dummy filter: opposite treatment for two kinds -------------------------------------------
{
  // CHAIN DUMMIES ARE KEPT. They represent genuine intermediate positions a long edge must pass through,
  // and aligning them is exactly what makes long edges come out straight.
  const items = [node('real'), chainDummy('1')];
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: ['real', chainDummy('1').id], edges: [] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].vertices, ['real', chainDummy('1').id]);
}
{
  // INTRA DUMMIES ARE EXCLUDED. They exist to route a same-level edge off its level and back, which is a
  // drawing concern -- including them would let a detour drag its endpoints sideways to line up with a
  // node that is not really there.
  const items = [node('real'), intraDummy('1')];
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: ['real', intraDummy('1').id], edges: [] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].vertices, ['real']);
}
{
  // BOTH CONDITIONS ARE REQUIRED: the dummy id prefix AND `duType === 'intra'`. A real node that happens
  // to carry `duType: 'intra'` is kept, and a dummy-prefixed item with another `duType` is kept -- so a
  // filter checking only one would drop the wrong things.
  const impostor = { id: 'user-node', duType: 'intra' };
  const otherDummy = { id: `${DUMMY_ID_PREFIX}-other`, duType: 'something-else' };
  const items = [impostor, otherDummy, intraDummy('1')];
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: [impostor.id, otherDummy.id, intraDummy('1').id], edges: [] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].vertices, [impostor.id, otherDummy.id],
    'only the item satisfying BOTH tests was dropped');
  // The prefix test is ANCHORED at the start, so a dummy prefix in the middle of an id does not match.
  const midPrefix = { id: `node-${DUMMY_ID_PREFIX}-x`, duType: 'intra' };
  const anchored = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: [midPrefix.id], edges: [] }],
  }, lookupOf([midPrefix]));
  assert.deepStrictEqual(anchored[0].vertices, [midPrefix.id], 'not anchored, so kept');
}
{
  // AN EDGE TOUCHING AN INTRA DUMMY IS EXCLUDED TOO -- that is the second half of the rule, and the half
  // easiest to forget. Note the edge itself must ALSO be dummy-prefixed for the exclusion to apply.
  const detour = intraDummy('1');
  const items = [node('a'), node('b'), detour];
  const detourEdge = { id: `${DUMMY_ID_PREFIX}-e1`, id1: 'a', id2: detour.id };
  const realEdge = { id: 'e2', id1: 'a', id2: 'b' };
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: ['a', 'b', detour.id], edges: [detourEdge, realEdge] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].edges, [realEdge], 'the detour edge went with its dummy');
  assert.deepStrictEqual(pooled[0].vertices, ['a', 'b']);
}
{
  // EITHER endpoint touching an intra dummy excludes the edge, so the test is a disjunction. Both
  // orientations are exercised, because a version checking only `id1` would pass one of them.
  const detour = intraDummy('1');
  const items = [node('a'), detour];
  for (const [id1, id2] of [['a', detour.id], [detour.id, 'a']]) {
    const edge = { id: `${DUMMY_ID_PREFIX}-e`, id1, id2 };
    const pooled = poolLevelsAcrossComponents(['A'], {
      A: [{ vertices: ['a'], edges: [edge] }],
    }, lookupOf(items));
    assert.deepStrictEqual(pooled[0].edges, [], `excluded with id1=${id1}`);
  }
}
{
  // A DUMMY-PREFIXED EDGE BETWEEN TWO NON-INTRA ITEMS IS KEPT -- so the edge's own prefix alone is not
  // grounds for exclusion. That is the chain-dummy edge case, and dropping it would break long-edge
  // straightening.
  const chain = chainDummy('1');
  const items = [node('a'), chain];
  const chainEdge = { id: `${DUMMY_ID_PREFIX}-e`, id1: 'a', id2: chain.id };
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: ['a', chain.id], edges: [chainEdge] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].edges, [chainEdge]);
  assert.deepStrictEqual(pooled[0].vertices, ['a', chain.id]);
}
{
  // A NON-PREFIXED edge touching an intra dummy is KEPT, because the edge-id test is conjunctive with the
  // endpoint test. Recorded as observed: it is arguably surprising -- the edge does touch a detour dummy --
  // but every edge the dummy phase creates carries the prefix, so the two agree in practice.
  const detour = intraDummy('1');
  const items = [node('a'), detour];
  const plainEdge = { id: 'user-edge', id1: 'a', id2: detour.id };
  const pooled = poolLevelsAcrossComponents(['A'], {
    A: [{ vertices: ['a'], edges: [plainEdge] }],
  }, lookupOf(items));
  assert.deepStrictEqual(pooled[0].edges, [plainEdge]);
}

// --- shiftedX: only a block root is shifted -------------------------------------------------------
{
  // A NON-ROOT RETURNS ITS COORDINATE UNCHANGED. Every other member of a block inherits its root's
  // position, so shifting them individually would tear the block apart -- the early return is the whole
  // safety property here.
  const member = { id: 'member', root: 'the-root' };
  const items = lookupOf([member, { id: 'the-root', sink: 'sink', shift: 999 }]);
  assert.strictEqual(shiftedX(member, 42, items), 42, 'unchanged, despite the root having a shift');
}
{
  // A ROOT IS ITS OWN ROOT, which is how the test is expressed. So the fixture's `root === id` is what
  // opts a vertex into shifting.
  const root = { id: 'r', root: 'r' };
  const sink = { id: 's', shift: 10, shiftData: [] };
  const items = lookupOf([root, sink]);
  items.r.sink = 's';
  assert.strictEqual(shiftedX(root, 100, items), 110);
}

// --- shiftedX: the memoised shift -----------------------------------------------------------------
{
  // A shift already on the sink is read back without touching `shiftData`. Proved by giving the sink a
  // memoised value AND a `shiftData` that would compute something different -- so a version that
  // recomputed would give the other answer.
  const root = { id: 'r', root: 'r', sink: 's' };
  const other = { id: 'o', shift: 0 };
  const sink = { id: 's', shift: 5, shiftData: [{ dist: 1000, vert: 'o' }] };
  const items = lookupOf([root, other, sink]);
  assert.strictEqual(shiftedX(root, 0, items), 5, 'the memoised 5, not the computed 1000');
}
{
  // THE FIRST ROOT OF A CLASS PAYS; THE REST READ IT BACK. Proved by mutating `shiftData` between the two
  // calls -- the only way to distinguish caching from recomputation. A recomputing version would return
  // the second value.
  const firstRoot = { id: 'r1', root: 'r1', sink: 's' };
  const secondRoot = { id: 'r2', root: 'r2', sink: 's' };
  const against = { id: 'o', shift: 0 };
  const sink = { id: 's', shiftData: [{ dist: 7, vert: 'o' }] };
  const items = lookupOf([firstRoot, secondRoot, against, sink]);

  assert.strictEqual(shiftedX(firstRoot, 0, items), 7, 'computed');
  assert.strictEqual(sink.shift, 7, 'and memoised onto the sink');
  sink.shiftData = [{ dist: 999, vert: 'o' }];
  assert.strictEqual(shiftedX(secondRoot, 0, items), 7, 'read back, not recomputed');
}
{
  // A memoised shift of ZERO is honoured rather than treated as absent -- the test is `!== undefined`, so
  // a truthiness check here would recompute the whole class every time for any class that resolved to no
  // shift, which is the common case.
  const root = { id: 'r', root: 'r', sink: 's' };
  const sink = { id: 's', shift: 0, shiftData: [{ dist: 500, vert: 'o' }] };
  const items = lookupOf([root, sink, { id: 'o', shift: 0 }]);
  assert.strictEqual(shiftedX(root, 42, items), 42, 'shift 0 leaves x alone');
  assert.strictEqual(sink.shiftData[0].dist, 500, 'and nothing was recomputed');
}

// --- shiftedX: Infinity means "no shift" ----------------------------------------------------------
{
  // `Infinity` MARKS AN UNRESOLVED OR UNCONSTRAINED SHIFT AND IS TREATED AS "NO SHIFT", not as an
  // enormous one. This is the single most consequential thing in the function: adding it would send a
  // whole class of nodes to infinity, and the coordinate would come back as `Infinity` rather than as a
  // number.
  const root = { id: 'r', root: 'r', sink: 's' };
  const sink = { id: 's', shift: Infinity, shiftData: [] };
  const items = lookupOf([root, sink]);
  const result = shiftedX(root, 42, items);
  assert.strictEqual(result, 42, 'x unchanged');
  assert.ok(Number.isFinite(result), 'and finite');
}
{
  // AN EMPTY `shiftData` FOLDS TO `Infinity`, because that is the identity for the `Math.min`. So an
  // unconstrained class is unshifted -- which is the right answer arrived at through the sentinel.
  const root = { id: 'r', root: 'r', sink: 's' };
  const sink = { id: 's', shiftData: [] };
  const items = lookupOf([root, sink]);
  assert.strictEqual(shiftedX(root, 42, items), 42);
  assert.strictEqual(sink.shift, Infinity, 'and Infinity is memoised, so the next root short-circuits');
}

// --- shiftedX: the minimum, and transitive resolution ---------------------------------------------
{
  // THE SHIFT IS THE MINIMUM over the class's recorded separations, so the class moves only as far as its
  // tightest constraint allows. Deliberately unordered input, and a negative among them, so a fold that
  // took the first or the last would give a different answer.
  const root = { id: 'r', root: 'r', sink: 's' };
  const items = lookupOf([
    root,
    { id: 'a', shift: 0 }, { id: 'b', shift: 0 }, { id: 'c', shift: 0 },
    { id: 's', shiftData: [{ dist: 30, vert: 'a' }, { dist: -5, vert: 'b' }, { dist: 12, vert: 'c' }] },
  ]);
  assert.strictEqual(shiftedX(root, 100, items), 95, 'the minimum, -5');
}
{
  // EACH SEPARATION IS COMBINED WITH THE SHIFT OF THE CLASS IT IS MEASURED AGAINST, so a chain of
  // dependent classes resolves transitively. This is the fixture where ignoring the other class's shift
  // gives a different, plausible answer.
  const root = { id: 'r', root: 'r', sink: 's' };
  const items = lookupOf([
    root,
    { id: 'a', shift: 10 },
    { id: 's', shiftData: [{ dist: 5, vert: 'a' }] },
  ]);
  assert.strictEqual(shiftedX(root, 0, items), 15, '5 + the other class\'s 10');
  // Whereas ignoring it would give 5, which is why the addition is asserted with a non-zero neighbour.
}
{
  // AN UNRESOLVED NEIGHBOUR CONTRIBUTES NOTHING rather than infinity: the `against.shift < Infinity` guard
  // means its separation is used raw. So one unresolved class does not poison the whole fold.
  const root = { id: 'r', root: 'r', sink: 's' };
  const items = lookupOf([
    root,
    { id: 'resolved', shift: 100 },
    { id: 'unresolved', shift: Infinity },
    { id: 's', shiftData: [{ dist: 50, vert: 'resolved' }, { dist: 20, vert: 'unresolved' }] },
  ]);
  // 50 + 100 = 150 against 20 + nothing = 20, so the minimum is 20.
  assert.strictEqual(shiftedX(root, 0, items), 20);
  assert.ok(Number.isFinite(shiftedX(root, 0, items)));
}
{
  // A neighbour with NO shift at all -- `undefined` -- also contributes nothing, since `undefined <
  // Infinity` is false. Worth pinning separately from the `Infinity` case, because they arrive by
  // different routes: one is a resolved-to-unconstrained class and the other has simply not been asked yet.
  const root = { id: 'r', root: 'r', sink: 's' };
  const items = lookupOf([
    root,
    { id: 'unasked' },
    { id: 's', shiftData: [{ dist: 33, vert: 'unasked' }] },
  ]);
  assert.strictEqual(shiftedX(root, 0, items), 33);
}

// --- the order dependence, recorded as such -------------------------------------------------------
{
  // BECAUSE THE FOLD READS `against.shift` AND MEMOISES AS IT GOES, THE ANSWER DEPENDS ON VISIT ORDER.
  //
  // Two classes, each measured against the other. Whichever is asked first resolves against an unresolved
  // neighbour and folds its separation raw; the second then resolves against the first's real value. So
  // these functions are not pure, and the layout's output depends on the iteration order of its vertex
  // walk.
  //
  // That is the transitive-resolution scheme working as designed -- but it is worth an assertion, because
  // a refactor that pre-resolved all shifts, or that memoised differently, would change results without
  // changing anything that looks like a formula.
  const build = () => {
    const rootA = { id: 'ra', root: 'ra', sink: 'sa' };
    const rootB = { id: 'rb', root: 'rb', sink: 'sb' };
    return lookupOf([
      rootA, rootB,
      { id: 'sa', shiftData: [{ dist: 10, vert: 'sb' }] },
      { id: 'sb', shiftData: [{ dist: 20, vert: 'sa' }] },
    ]);
  };

  const aFirst = build();
  const aFirstA = shiftedX(aFirst.ra, 0, aFirst);
  const aFirstB = shiftedX(aFirst.rb, 0, aFirst);

  const bFirst = build();
  const bFirstB = shiftedX(bFirst.rb, 0, bFirst);
  const bFirstA = shiftedX(bFirst.ra, 0, bFirst);

  // A asked first: A folds 10 raw (B unresolved), then B folds 20 + 10.
  assert.strictEqual(aFirstA, 10);
  assert.strictEqual(aFirstB, 30);
  // B asked first: B folds 20 raw, then A folds 10 + 20.
  assert.strictEqual(bFirstB, 20);
  assert.strictEqual(bFirstA, 30);
  // THE TWO ORDERS DISAGREE, which is the point.
  assert.notStrictEqual(aFirstA, bFirstA);
  assert.notStrictEqual(aFirstB, bFirstB);
}
{
  // A SELF-REFERENTIAL class terminates rather than recursing: the fold reads its own sink's `shift`,
  // which is still `undefined` at that moment, so the separation is used raw. Worth pinning because the
  // data structure permits the cycle and nothing guards against it.
  const root = { id: 'r', root: 'r', sink: 's' };
  const items = lookupOf([root, { id: 's', shiftData: [{ dist: 8, vert: 's' }] }]);
  assert.strictEqual(shiftedX(root, 0, items), 8);
  // And on a second call the memoised value short-circuits before the cycle is reached at all.
  assert.strictEqual(shiftedX(root, 0, items), 8);
}
{
  // THE SINK IS REACHED THROUGH THE ROOT, in two hops: `itemsById[itemsById[vertex.root].sink]`. So a root
  // records its sink and the sink carries the class data -- and a vertex whose root is itself still goes
  // through that indirection rather than reading its own fields. Asserted by giving the root and the sink
  // DIFFERENT shift data, so reading the wrong one gives a different answer.
  const root = { id: 'r', root: 'r', sink: 's', shift: 999, shiftData: [{ dist: 999, vert: 'r' }] };
  const items = lookupOf([root, { id: 's', shiftData: [{ dist: 4, vert: 'x' }] }, { id: 'x' }]);
  assert.strictEqual(shiftedX(root, 0, items), 4, 'the sink\'s data, not the root\'s own');
  assert.strictEqual(root.shift, 999, 'and the root\'s own shift is untouched');
  assert.strictEqual(items.s.shift, 4, 'the memo went onto the sink');
}

console.log('MODULE: all assertions passed');
