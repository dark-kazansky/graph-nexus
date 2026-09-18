/**
 * Persisted suite for `src/graphTraversal.js` (6 importers).
 *
 * The module is small but its conventions are load-bearing, and almost all of them are the kind of thing a
 * tidy-up would "fix" into a subtle breakage. Three in particular:
 *
 *  1. **Every iterator reuses one result object and one output array.** `next()` hands back the same object
 *     every time, with fields overwritten. So `[...iterator]`-style collection silently produces N copies of
 *     the last value. The suite copies eagerly and asserts the aliasing explicitly, so nobody "fixes" the
 *     reuse without seeing what depends on it.
 *  2. **`REMOVED` endpoints are skipped, not compacted, and the reported index is the ORIGINAL edge
 *     position.** That stability is the whole point -- callers hold edge indices across removals.
 *  3. **`predecessors` doubles as the visited set in `bfs`**, with seeds pointing at themselves. `diameter`
 *     walks that chain back and relies on the self-reference as its terminator, so a seed marked `-1`, or
 *     marked with some other sentinel, would make the walk run off the end.
 *
 * `bfs` is tested against a hand-built CSR cursor written out below rather than against `adjacencyGraph.js`,
 * so a failure here localises to this module. The cursor deliberately reproduces the real one's contract,
 * including the detail that `reset()` returns the degree and is what clears a latched `done`.
 *
 * Run: node core-graph-traversal.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  REMOVED, allocateVertexInts, iterateEdges, iterateRemainingEdges, byGroup, bfs, items,
} from '../src/graph-core/graphTraversal.js';

/** Drains an iterator, copying each triple, since the module reuses one array. */
const drainTriples = iterator => {
  const out = [];
  for (;;) {
    const step = iterator.next();
    if (step.done) return out;
    out.push([...step.value]);
  }
};

// --- REMOVED and the Int32 allocator ---------------------------------------------------------------
{
  assert.strictEqual(REMOVED, -1);
  // `items` is an ALIAS, not a copy: the bundle's `ka` namespace exports `Ds` under that name, and the
  // port keeps both. Identity, not just equal behaviour, so a caller comparing them still matches.
  assert.strictEqual(items, allocateVertexInts, 'items is the same function object');
}
{
  const buffer = allocateVertexInts(5);
  assert.ok(buffer instanceof Int32Array, 'Int32Array, not a plain array');
  assert.strictEqual(buffer.length, 5);
  assert.deepStrictEqual([...buffer], [0, 0, 0, 0, 0], 'zero-filled by default');
  // A fill value is applied...
  assert.deepStrictEqual([...allocateVertexInts(4, REMOVED)], [-1, -1, -1, -1]);
  assert.deepStrictEqual([...allocateVertexInts(3, 7)], [7, 7, 7]);
  // ...but 0 and `undefined` both skip the fill, because an Int32Array is already zeroed. This is an
  // optimisation with no observable difference, which is exactly why it is safe -- asserted so that the
  // guard's two conditions cannot be dropped unnoticed.
  assert.deepStrictEqual([...allocateVertexInts(3, 0)], [0, 0, 0]);
  //
  // TWO EQUIVALENT MUTANTS, recorded rather than chased. Both halves of that guard are pure optimisation
  // and cannot be separated by any fixture:
  //   - filling with 0 writes zeros over an already-zeroed Int32Array;
  //   - filling with `undefined` writes `undefined` into an Int32Array, and `arrayOps.fill` is a plain
  //     assignment loop (`arrayOps.js` line 26), so each slot coerces to 0.
  // So dropping either condition changes only the work done, never the result. Nor can the work be
  // measured from outside: `fill` is a module-level import, not an injected collaborator. The guard is
  // worth keeping -- it skips a full pass in the common case -- but it protects performance, not
  // correctness, and that distinction belongs in the record.
  assert.deepStrictEqual([...allocateVertexInts(0)], [], 'an empty buffer is legal');
  // Int32 truncation is inherited from the typed array, not guarded against.
  assert.strictEqual(allocateVertexInts(1, 2.7)[0], 2, 'a float fill truncates');
}

// --- iterateEdges ---------------------------------------------------------------------------------
{
  // Walks a flat [id1, id2, ...] buffer, reporting [from, to, edgeIndex].
  const endpoints = [10, 11, 20, 21, 30, 31];
  const iterator = iterateEdges(endpoints, 0, 3, [0, 0, 0]);
  assert.strictEqual(iterator.size, 3, 'size is known up front, without a pre-pass');
  assert.deepStrictEqual(drainTriples(iterator), [[10, 11, 0], [20, 21, 1], [30, 31, 2]]);
}
{
  // THE REUSED OUTPUT. `value` is the very array passed in, and every step overwrites it, so collecting
  // without copying yields N references to one array holding the last triple. Pinned because it is the
  // module's most surprising contract and the doc comment warns about it.
  const out = [0, 0, 0];
  const endpoints = [10, 11, 20, 21];
  const iterator = iterateEdges(endpoints, 0, 2, out);
  const first = iterator.next();
  assert.strictEqual(first.value, out, 'value IS the caller\'s array');
  assert.deepStrictEqual([...out], [10, 11, 0]);
  const second = iterator.next();
  assert.strictEqual(second, first, 'and the result object is reused too');
  assert.deepStrictEqual([...out], [20, 21, 1], 'the first triple is gone');
}
{
  // Exhaustion latches. Once done, it stays done, and the output array keeps the last triple rather than
  // being cleared -- so a caller that reads `value` after `done` sees stale data, not zeros.
  const out = [0, 0, 0];
  const iterator = iterateEdges([10, 11], 0, 1, out);
  iterator.next();
  const end = iterator.next();
  assert.strictEqual(end.done, true);
  assert.deepStrictEqual([...out], [10, 11, 0], 'the last triple is still there');
  assert.strictEqual(iterator.next().done, true, 'and it stays done');
}
{
  // An empty range is done immediately, and reports size 0.
  const iterator = iterateEdges([10, 11], 0, 0, [0, 0, 0]);
  assert.strictEqual(iterator.size, 0);
  assert.strictEqual(iterator.next().done, true);
}
{
  // UNEXERCISED PATH, pinned to record what it actually does. `fromEdge` shifts the reported INDEX but
  // not the read position: the buffer cursor always starts at 0. So a non-zero `fromEdge` reads the
  // buffer from the beginning while labelling the edges from `fromEdge` upward.
  //
  // Every call site in `src/` passes 0 (`adjacencyGraph.js` lines 216 and 218 are the only ones), so this
  // combination never arises and there is no way to tell an intentional design from an oversight. It is
  // transcribed as found and locked here rather than "corrected" to seek into the buffer.
  const endpoints = [10, 11, 20, 21, 30, 31];
  const iterator = iterateEdges(endpoints, 2, 4, [0, 0, 0]);
  assert.strictEqual(iterator.size, 2, 'size is the range width');
  assert.deepStrictEqual(drainTriples(iterator), [[10, 11, 2], [20, 21, 3]],
    'reads from the buffer start, numbers from fromEdge');
}

// --- iterateRemainingEdges ------------------------------------------------------------------------
{
  // Skips any edge with a REMOVED endpoint. Edge 1 is dead here.
  const endpoints = [10, 11, REMOVED, 21, 30, 31];
  const iterator = iterateRemainingEdges(endpoints, 0, 3, 1, [0, 0, 0]);
  assert.strictEqual(iterator.size, 2, 'size is the range less the removed count');
  // THE INDICES ARE ORIGINAL POSITIONS -- note the jump from 0 to 2, with no edge 1. This is the property
  // that lets callers keep edge indices across removals, and a compacting counter would report [0, 1].
  assert.deepStrictEqual(drainTriples(iterator), [[10, 11, 0], [30, 31, 2]]);
}
{
  // Either endpoint being REMOVED kills the edge, so both halves of the test are needed.
  const firstDead = iterateRemainingEdges([REMOVED, 11, 30, 31], 0, 2, 1, [0, 0, 0]);
  assert.deepStrictEqual(drainTriples(firstDead), [[30, 31, 1]], 'a dead `from`');
  const secondDead = iterateRemainingEdges([10, REMOVED, 30, 31], 0, 2, 1, [0, 0, 0]);
  assert.deepStrictEqual(drainTriples(secondDead), [[30, 31, 1]], 'a dead `to`');
  const bothDead = iterateRemainingEdges([REMOVED, REMOVED, 30, 31], 0, 2, 1, [0, 0, 0]);
  assert.deepStrictEqual(drainTriples(bothDead), [[30, 31, 1]], 'and both at once');
  // Only -1 is the sentinel. 0 is a legitimate vertex id and must survive, which a truthiness test on the
  // endpoint would silently drop.
  const zeroIsAVertex = iterateRemainingEdges([0, 11, 30, 31], 0, 2, 0, [0, 0, 0]);
  assert.deepStrictEqual(drainTriples(zeroIsAVertex), [[0, 11, 0], [30, 31, 1]],
    'vertex 0 is not "removed"');
}
{
  // Consecutive dead edges, and dead edges at both ends of the range, so the skip loop is exercised
  // rather than just entered once.
  const endpoints = [REMOVED, 1, REMOVED, 2, 30, 31, REMOVED, 3, 50, 51, REMOVED, 4];
  const iterator = iterateRemainingEdges(endpoints, 0, 6, 4, [0, 0, 0]);
  assert.strictEqual(iterator.size, 2);
  assert.deepStrictEqual(drainTriples(iterator), [[30, 31, 2], [50, 51, 4]]);
}
{
  // Every edge removed: done immediately, size 0, and it does not hang in the skip loop.
  const allDead = iterateRemainingEdges([REMOVED, 1, REMOVED, 2], 0, 2, 2, [0, 0, 0]);
  assert.strictEqual(allDead.size, 0);
  assert.strictEqual(allDead.next().done, true);
  assert.strictEqual(allDead.next().done, true, 'and stays done');
}
{
  // `removedCount` is TAKEN ON TRUST -- it only feeds `size`, and is never reconciled with what the walk
  // finds. That is the point (it avoids a pre-pass), but it means a wrong count yields a wrong `size`
  // alongside correct iteration. Pinned so the trust is visible rather than assumed.
  const endpoints = [10, 11, REMOVED, 21];
  const iterator = iterateRemainingEdges(endpoints, 0, 2, 0, [0, 0, 0]);
  assert.strictEqual(iterator.size, 2, 'size believes the caller');
  assert.deepStrictEqual(drainTriples(iterator), [[10, 11, 0]], 'iteration does not');
}

// --- byGroup --------------------------------------------------------------------------------------
/**
 * A resettable inner iterator over a lookup of group -> values, matching the contract `byGroup` needs:
 * `reset(group)` selects a group, and each result carries the group that produced it.
 */
const createMemberCursor = membersByGroup => {
  const result = { value: null, done: true, group: null };
  let queue = [];
  return {
    reset(group) {
      queue = [...(membersByGroup[group] ?? [])];
      result.group = group;
      result.done = false;
    },
    next() {
      if (queue.length === 0) result.done = true;
      else result.value = queue.shift();
      return result;
    },
  };
};

/** An outer iterator over a plain array. */
const createListCursor = list => {
  let index = 0;
  const result = { value: null, done: false };
  return {
    next() {
      if (index >= list.length) result.done = true;
      else result.value = list[index++];
      return result;
    },
  };
};

const drainPairs = iterator => {
  const out = [];
  for (;;) {
    const step = iterator.next();
    if (step.done) return out;
    out.push([...step.value]);
  }
};

{
  // NOTE: `byGroup` has NO caller inside `src/` -- it is reachable only as public API, re-exported through
  // `index.js`. So this suite is the only thing exercising it at all, which raises rather than lowers the
  // value of covering its edges.
  const members = createMemberCursor({ a: [1, 2], b: [3] });
  const pairs = drainPairs(byGroup(createListCursor(['a', 'b']), members));
  assert.deepStrictEqual(pairs, [['a', 1], ['a', 2], ['b', 3]]);
}
{
  // EMPTY GROUPS ARE SKIPPED, including several in a row and one at each end. The `while (member.done)`
  // loop is what does this; a plain `if` would emit a null pair for every empty group.
  const members = createMemberCursor({ a: [], b: [], c: [1], d: [], e: [2], f: [] });
  const pairs = drainPairs(byGroup(createListCursor(['a', 'b', 'c', 'd', 'e', 'f']), members));
  assert.deepStrictEqual(pairs, [['c', 1], ['e', 2]], 'four empty groups vanish');
}
{
  // The group comes from the MEMBER's own `group` field, not from the outer iterator's current value.
  // Those coincide in normal use, so a fixture where they differ is the only way to tell which is read.
  const drifting = {
    reset() { this.result.group = 'from-the-member'; this.result.done = false; this.left = 1; },
    next() {
      if (this.left-- <= 0) this.result.done = true;
      else this.result.value = 'v';
      return this.result;
    },
    result: { value: null, done: true, group: null },
    left: 0,
  };
  const pairs = drainPairs(byGroup(createListCursor(['from-the-outer']), drifting));
  assert.deepStrictEqual(pairs, [['from-the-member', 'v']], 'the member names its own group');
}
{
  // No groups at all, and groups that are all empty: both terminate rather than hanging.
  assert.deepStrictEqual(drainPairs(byGroup(createListCursor([]), createMemberCursor({}))), []);
  const allEmpty = byGroup(createListCursor(['a', 'b']), createMemberCursor({ a: [], b: [] }));
  assert.deepStrictEqual(drainPairs(allEmpty), []);
  // Done latches here too.
  const exhausted = byGroup(createListCursor(['a']), createMemberCursor({ a: [1] }));
  exhausted.next();
  assert.strictEqual(exhausted.next().done, true);
  assert.strictEqual(exhausted.next().done, true);
}
{
  // The pair array is REBUILT each step (`result.value = [group, value]`), unlike the edge iterators
  // which reuse one array. So pairs can be collected without copying -- an inconsistency between the two
  // halves of this module that is worth recording, since it would be easy to "unify" the wrong way.
  const iterator = byGroup(createListCursor(['a']), createMemberCursor({ a: [1, 2] }));
  const first = iterator.next().value;
  const second = iterator.next().value;
  assert.notStrictEqual(first, second, 'a fresh array per pair');
  assert.deepStrictEqual(first, ['a', 1], 'so the first pair survives');
  // Identity is the assertion that matters here: a mutant that keeps one array and writes into it passes
  // any value-based check on the latest pair, and is caught only by comparing the two references.
  assert.deepStrictEqual(second, ['a', 2]);
}

// --- bfs ------------------------------------------------------------------------------------------
/**
 * A CSR-backed graph matching what `bfs` needs, written out here so a failure localises to this module
 * rather than to `adjacencyGraph.js`. Reproduces the real cursor's contract exactly: one reused result
 * object, `group` carrying the vertex being expanded, `reset()` returning the degree, and `reset()` being
 * the only thing that clears a latched `done`.
 *
 * @param {number[][]} neighbours adjacency lists, indexed by vertex
 */
const createGraph = neighbours => {
  const offsets = [0];
  const values = [];
  neighbours.forEach(list => {
    values.push(...list);
    offsets.push(values.length);
  });
  return {
    countVertices: () => neighbours.length,
    adjacency() {
      const result = { done: false, group: 0, value: 0 };
      // PRE-POSITIONED AT VERTEX 0'S SPAN, exactly as `createAdjacencyCursor` does
      // (`adjacencyGraph.js` lines 40-41), with `group` starting at 0. An earlier version of this double
      // started empty (`cursor = end = 0`), which made the cursor return `done` on its first `next()` and
      // silently masked a real difference -- see the fixture lesson at the eager-frontier assertion.
      let cursor = offsets[0];
      let end = offsets.length > 1 ? offsets[1] : cursor;
      return {
        reset(vertex) {
          cursor = offsets[vertex];
          end = offsets[vertex + 1];
          result.group = vertex;
          result.done = end - cursor === 0;
          return end - cursor;
        },
        next() {
          if (cursor >= end) result.done = true;
          else result.value = values[cursor++];
          return result;
        },
      };
    },
  };
};

/** Drains a bfs, copying `value`/`group` out of the reused result object. */
const drainSearch = search => {
  const out = [];
  for (;;) {
    const step = search.next();
    if (step.done) return out;
    out.push([step.value, step.group]);
  }
};

{
  // A path 0-1-2-3. Reached in order, each reported with the vertex it was reached from.
  const graph = createGraph([[1], [0, 2], [1, 3], [2]]);
  const predecessors = allocateVertexInts(4);
  assert.deepStrictEqual(drainSearch(bfs(0, graph, predecessors)), [[1, 0], [2, 1], [3, 2]]);
  // SEEDS POINT AT THEMSELVES. This is what `diameter` uses as its terminator when walking the chain
  // back, so it is not an incidental initialisation.
  assert.strictEqual(predecessors[0], 0, 'the seed is its own predecessor');
  assert.deepStrictEqual([...predecessors], [0, 0, 1, 2]);
}
{
  // Breadth-first, not depth-first: a star's arms all come back at depth 1 before anything deeper. On a
  // graph shaped so the two orders differ, DFS would report 1, 4, 5 before 2 and 3.
  const graph = createGraph([[1, 2, 3], [0, 4, 5], [0], [0], [1], [1]]);
  const reached = drainSearch(bfs(0, graph, allocateVertexInts(6))).map(([vertex]) => vertex);
  assert.deepStrictEqual(reached, [1, 2, 3, 4, 5], 'depth 1 fully before depth 2');
}
{
  // Each vertex is reported ONCE, even in a cycle with many paths to it. `predecessors` is the visited
  // set, and the "already visited, keep scanning" branch is what prevents duplicates.
  const triangle = createGraph([[1, 2], [0, 2], [0, 1]]);
  assert.deepStrictEqual(drainSearch(bfs(0, triangle, allocateVertexInts(3))), [[1, 0], [2, 0]],
    'vertex 2 is reached from 0, and not re-reported from 1');
  // A dense graph, where every vertex is adjacent to every other.
  const complete = createGraph([[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]]);
  const reached = drainSearch(bfs(0, complete, allocateVertexInts(4)));
  assert.deepStrictEqual(reached, [[1, 0], [2, 0], [3, 0]], 'all from the seed, once each');
}
{
  // THE SEED IS NEVER REPORTED, even when a cycle leads back to it. It is pre-marked, so the visited
  // check rejects it.
  const graph = createGraph([[1], [0, 2], [1, 0]]);
  const reached = drainSearch(bfs(0, graph, allocateVertexInts(3))).map(([vertex]) => vertex);
  assert.ok(!reached.includes(0), `the seed does not come back (${reached})`);
  assert.deepStrictEqual(reached, [1, 2]);
}
{
  // Unreachable vertices stay at -1, which is how callers tell "not visited" from "visited at 0".
  const graph = createGraph([[1], [0], [3], [2]]);
  const predecessors = allocateVertexInts(4);
  assert.deepStrictEqual(drainSearch(bfs(0, graph, predecessors)), [[1, 0]]);
  assert.deepStrictEqual([...predecessors], [0, 0, -1, -1], 'the other component is untouched');
}
{
  // MULTIPLE SEEDS: all pre-marked as their own predecessor before the walk, so neither is reported and
  // the frontier starts from both at once.
  const graph = createGraph([[2], [3], [0, 3], [1, 2]]);
  const predecessors = allocateVertexInts(4);
  const reached = drainSearch(bfs([0, 1], graph, predecessors));
  assert.deepStrictEqual(reached, [[2, 0], [3, 1]], 'one step from each seed');
  assert.strictEqual(predecessors[0], 0);
  assert.strictEqual(predecessors[1], 1, 'both seeds point at themselves');
}
{
  // `predecessors` IS CLEARED on entry, so a buffer can be reused across searches without the previous
  // run's marks leaking in. `graphMetrics.diameter` does exactly this -- two searches, one buffer.
  const graph = createGraph([[1], [0], [3], [2]]);
  const predecessors = allocateVertexInts(4);
  drainSearch(bfs(0, graph, predecessors));
  assert.deepStrictEqual([...predecessors], [0, 0, -1, -1]);
  // Reusing the same buffer from a seed in the OTHER component must not see vertex 0 as visited.
  drainSearch(bfs(2, graph, predecessors));
  assert.deepStrictEqual([...predecessors], [-1, -1, 2, 2], 'the first run is fully erased');
}
{
  // A pre-dirtied buffer is cleared too, so callers need not zero it themselves.
  const graph = createGraph([[1], [0]]);
  const dirty = allocateVertexInts(2, 99);
  drainSearch(bfs(0, graph, dirty));
  assert.deepStrictEqual([...dirty], [0, 0], 'the 99s are gone');
}
{
  // ISOLATED SEEDS. `advanceToNextFrontier` shifts vertices off the queue until one has a degree above
  // zero, so a degree-0 seed yields nothing at all.
  const graph = createGraph([[], [2], [1]]);
  const predecessors = allocateVertexInts(3);
  assert.deepStrictEqual(drainSearch(bfs(0, graph, predecessors)), [], 'an isolated seed finds nothing');
  assert.strictEqual(predecessors[0], 0, 'but is still marked as visited');
  // And it SKIPS PAST degree-0 seeds to reach a later one, rather than stopping at the first.
  const skipped = drainSearch(bfs([0, 1], graph, allocateVertexInts(3)));
  assert.deepStrictEqual(skipped, [[2, 1]], 'seed 0 is empty, so the walk starts at seed 1');
  //
  // EQUIVALENT MUTANT, recorded rather than chased: making `advanceToNextFrontier` return `true`
  // unconditionally instead of only when `reset(vertex) > 0` cannot be separated.
  //
  // The degree test looks like it decides which vertices are expanded, but it only decides WHEN. If a
  // degree-0 vertex is accepted, `reset` has already latched `done` on the cursor, so the very next
  // `adjacency.next()` reports done and `bfs`'s loop calls `advanceToNextFrontier` again -- shifting the
  // same next vertex the eager loop would have reached directly. The yields, their order, and the final
  // `predecessors` are identical, and the walk still terminates because the queue shrinks on every pass.
  //
  // Nor can it be caught by measuring work, which is the usual fallback when results agree: both readings
  // call `reset` once per dequeued vertex, in the same order, for the same total. The only difference is
  // whether a given `reset` happens during construction or during the first `next()`. No fixture can see
  // that, so this is a genuine equivalence rather than a gap -- the check is a short circuit, not a filter.
}
{
  // THE EAGER FIRST FRONTIER. `bfs` calls `advanceToNextFrontier` once at construction, before returning
  // the iterator, and that call is load-bearing rather than a head start.
  //
  // The adjacency cursor comes back pre-positioned on VERTEX 0's span with `group` 0, so without the eager
  // reset the first `next()` would walk vertex 0's neighbours and attribute them to vertex 0 -- whatever
  // the seed was. Seeding at vertex 2 in a graph where vertex 0 has neighbours makes that visible: the
  // correct first result is 3 reached from 2, and skipping the eager reset would instead report 1 from 0.
  const graph = createGraph([[1], [0], [3], [2]]);
  const predecessors = allocateVertexInts(4);
  const reached = drainSearch(bfs(2, graph, predecessors));
  assert.deepStrictEqual(reached, [[3, 2]], 'the search starts at the seed, not at vertex 0');
  assert.deepStrictEqual([...predecessors], [-1, -1, 2, 2], 'and vertex 0 is never touched');
  //
  // FIXTURE LESSON: a mutant that deletes the eager call survived until this fixture existed, because the
  // hand-built graph double above initialised its cursor to an empty span instead of to vertex 0's. A
  // double has to reproduce the real object's INITIAL STATE, not just its method signatures -- an
  // "obviously equivalent" starting value was the whole difference.
}
{
  // Repeated calls after exhaustion keep returning done, and do not restart or throw.
  const graph = createGraph([[1], [0]]);
  const search = bfs(0, graph, allocateVertexInts(2));
  assert.strictEqual(search.next().value, 1);
  assert.strictEqual(search.next().done, true);
  assert.strictEqual(search.next().done, true, 'and again');
}
{
  // The DEFAULT `predecessors` is allocated from `countVertices()`, so the argument is genuinely optional
  // -- and the search still works, just without the caller seeing the marks.
  const graph = createGraph([[1, 2], [0], [0]]);
  assert.deepStrictEqual(drainSearch(bfs(0, graph)), [[1, 0], [2, 0]]);
}
{
  // THE RESULT OBJECT IS THE ADJACENCY CURSOR'S OWN, reused across steps -- `bfs` passes it straight
  // through rather than wrapping. Same hazard as the edge iterators, in a different shape.
  const graph = createGraph([[1, 2], [0], [0]]);
  const search = bfs(0, graph, allocateVertexInts(3));
  const first = search.next();
  const second = search.next();
  assert.strictEqual(first, second, 'one object for every step');
  assert.strictEqual(second.value, 2, 'holding the latest vertex');
}
{
  // A seed array is READ, not consumed by reference in a way that surprises... except that it IS: the
  // queue is the caller's own array when an array is passed, and `bfs` shifts from it and pushes onto it.
  // `linkRelaxation.js` line 187 passes `anchors.slice()` for exactly this reason. Pinned because the
  // defensive copy at that call site is otherwise unexplained.
  const graph = createGraph([[1], [0, 2], [1]]);
  const seeds = [0];
  drainSearch(bfs(seeds, graph, allocateVertexInts(3)));
  assert.notDeepStrictEqual(seeds, [0], `the caller's array was used as the queue (now ${seeds})`);
  assert.deepStrictEqual(seeds, [], 'drained by the walk');
}

console.log('MODULE: all assertions passed');
