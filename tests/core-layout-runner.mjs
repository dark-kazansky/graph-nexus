/**
 * Persisted suite for `src/layoutRunner.js` (3 importers, 261 lines).
 *
 * Three things: `AdaptiveProxy`, which carries a finished layout's state across runs of a *changing* graph;
 * `SetTimeoutRunner`, which time-slices a layout across timer ticks; and `createLayout` with the `layouts`
 * namespace, the module's public face.
 *
 * The layouts themselves are doubled here — deliberately. Every one of them has or will have its own suite, and
 * what this module does is *drive* them: what it passes, in what order, and what it does with `progress()`. A
 * double records the calls, which a real layout would bury. The one place real collaborators are used is
 * `createLayout`, where the point is precisely that each name reaches the right constructor.
 *
 * Four behaviours carry the module:
 *
 *  1. **`AdaptiveProxy` harvests state only from a run that FINISHED**, and only if the layout exposes `state`
 *     as a function. A half-converged state is worse than none. Three independent conditions, asserted apart.
 *  2. **The adaptive maps are keyed on labels, not indices**, because indices shift as the graph changes and
 *     labels do not. A newcomer maps to the mapping's `emptyValue`, which is how a layout tells new nodes apart.
 *  3. **`SetTimeoutRunner`'s budget is a floor, not a ceiling.** At least one batch always runs, so a zero
 *     budget still makes progress rather than spinning.
 *  4. **`initialize` passes the carried state as a second argument; `run` does not.** An easy asymmetry to
 *     flatten, and flattening it would silently discard the adaptive state.
 *
 * A DEFECT is pinned too: `progress()` guards on `layout === null` while `initialize`/`run` guard on
 * `=== undefined`, so **neither sentinel is safe for all three**. See that section.
 *
 * Run: node core-layout-runner.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  LayoutName, AdaptiveProxy, SetTimeoutRunner, createLayout, layouts,
} from '../src/layout-core/layoutRunner.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { buildLabelMapping } from '../src/core/propertyBags.js';

/** A label map: index -> label, plus the inverse lookup `buildLabelMapping` needs. */
const labelMap = labels => {
  const inverse = new Map(labels.map((label, index) => [label, index]));
  return {
    start: 0,
    end: labels.length,
    size: labels.length,
    get: index => labels[index],
    getUniqueInverse: label => inverse.get(label),
  };
};
const labelSet = (vertices, edges = []) => ({
  vertexMap: labelMap(vertices),
  edgeMap: labelMap(edges),
});
/** A layout that reports `progress` and records what it was handed. */
const recordingLayout = (progress, calls = []) => ({
  calls,
  progress: () => progress,
  initialize(...args) { calls.push(['initialize', ...args]); },
  run(...args) { calls.push(['run', ...args]); },
});
/** A layout that completes after `total` runs. */
const steppingLayout = (total) => {
  let ran = 0;
  return {
    initialised: false,
    runCount: () => ran,
    progress: () => Math.min(1, ran / total),
    run() { ran += 1; },
    initialize() { this.initialised = true; },
  };
};

// --- `LayoutName` ----------------------------------------------------------------------------------
{
  // These strings are the public API -- a caller passes them by value -- so the literals are asserted, not just
  // the keys. Two are traps: `forcedirected` is lower-case with no separator while the KEY is camel-case, and
  // `remove-overlaps` is the only hyphenated value.
  assert.deepStrictEqual({ ...LayoutName }, {
    forceDirected: 'forcedirected',
    random: 'random',
    organic: 'organic',
    diskpacking: 'diskpacking',
    removeOverlaps: 'remove-overlaps',
    rectpacking: 'rectpacking',
    pack: 'pack',
    lens: 'lens',
  });
  assert.ok(Object.isFrozen(LayoutName), 'frozen, so a caller cannot add a name that createLayout rejects');
  assert.strictEqual(Object.keys(LayoutName).length, 8);
}

// --- DEFECT: the null/undefined guards disagree ---------------------------------------------------
// `progress()` returns 1 when `this.layout === null`; `initialize` and `run` return early when it is
// `=== undefined`. So there is no single value for "no layout" that all three tolerate:
//
//   layout === null       progress() -> 1        initialize/run -> TypeError
//   layout === undefined  progress() -> TypeError initialize/run -> return quietly
//
// Transcribed as-written. In practice `reset` always installs a real layout before use, and the constructor is
// only called with one, so neither path is reached -- but a caller reading either guard would draw the wrong
// conclusion about the other. Pinned so the inconsistency is visible rather than latent.
{
  const withNull = new AdaptiveProxy(labelSet(['a']), null);
  assert.strictEqual(withNull.progress(), 1, 'null is the sentinel progress() understands');
  assert.throws(() => withNull.initialize({}), TypeError, 'but initialize does not');
  assert.throws(() => withNull.run({}), TypeError, 'nor does run');

  const withUndefined = new AdaptiveProxy(labelSet(['a']), undefined);
  assert.throws(() => withUndefined.progress(), TypeError, 'undefined is the sentinel the other two understand');
  assert.doesNotThrow(() => withUndefined.initialize({}), 'initialize returns early');
  assert.doesNotThrow(() => withUndefined.run({}), 'and so does run');
}
{
  // With a real layout, `progress` delegates.
  for (const value of [0, 0.5, 1]) {
    assert.strictEqual(new AdaptiveProxy(labelSet(['a']), { progress: () => value }).progress(), value);
  }
}

// --- `AdaptiveProxy.addAdaptiveProps` -------------------------------------------------------------
{
  // The bag is returned as given, and stored -- `reset` later hands that stored bag to the outgoing layout's
  // `state()`, so retaining it is load-bearing rather than incidental.
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 0 });
  const bag = { existing: 1 };
  assert.strictEqual(proxy.addAdaptiveProps(bag), bag, 'the same object, not a copy');
  assert.strictEqual(proxy.props, bag, 'and remembered for the next reset');
  assert.deepStrictEqual(bag, { existing: 1 }, 'with nothing added while the maps are null');
}
{
  // Each map is injected independently, under its own `LayoutProperty` key.
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 0 });
  proxy.vMap = { which: 'v' };
  proxy.eMap = { which: 'e' };
  assert.deepStrictEqual(proxy.addAdaptiveProps({}), {
    [LayoutProperty.vAdaptive]: { which: 'v' },
    [LayoutProperty.eAdaptive]: { which: 'e' },
  });
  proxy.eMap = null;
  assert.deepStrictEqual(Object.keys(proxy.addAdaptiveProps({})), [LayoutProperty.vAdaptive],
    'the vertex map alone');
  proxy.vMap = null;
  proxy.eMap = { which: 'e' };
  assert.deepStrictEqual(Object.keys(proxy.addAdaptiveProps({})), [LayoutProperty.eAdaptive],
    'and the edge map alone');
  // The keys are the shared constants, not local strings.
  assert.strictEqual(LayoutProperty.vAdaptive, '@@vAdaptive');
  assert.strictEqual(LayoutProperty.eAdaptive, '@@eAdaptive');
}
{
  // An existing bag entry is overwritten, so a stale adaptive map cannot survive into the next run.
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 0 });
  proxy.vMap = { fresh: true };
  const bag = { [LayoutProperty.vAdaptive]: { stale: true } };
  proxy.addAdaptiveProps(bag);
  assert.deepStrictEqual(bag[LayoutProperty.vAdaptive], { fresh: true });
}

// --- `initialize` passes state; `run` does not ---------------------------------------------------
{
  const calls = [];
  const layout = recordingLayout(0, calls);
  const proxy = new AdaptiveProxy(labelSet(['a']), layout);
  proxy.state = { carried: 42 };
  proxy.initialize({ bag: 'i' });
  proxy.run({ bag: 'r' });
  assert.deepStrictEqual(calls, [
    ['initialize', { bag: 'i' }, { carried: 42 }],
    ['run', { bag: 'r' }],
  ], 'initialize takes two arguments, run takes one');
  // Both go through `addAdaptiveProps`, so both see the maps.
  const withMaps = [];
  const second = new AdaptiveProxy(labelSet(['a']), recordingLayout(0, withMaps));
  second.vMap = { v: 1 };
  second.initialize({});
  second.run({});
  assert.ok(LayoutProperty.vAdaptive in withMaps[0][1], 'initialize saw the map');
  assert.ok(LayoutProperty.vAdaptive in withMaps[1][1], 'and so did run');
}
{
  // A null state is passed through as null rather than being suppressed -- the layout decides what to do with it.
  const calls = [];
  const proxy = new AdaptiveProxy(labelSet(['a']), recordingLayout(0, calls));
  proxy.initialize({});
  assert.strictEqual(calls[0][2], null, 'the initial state is null, and is still passed');
}

// --- `reset`: three conditions on harvesting state ------------------------------------------------
{
  // All three must hold: a previous layout exists, its `state` is a function, and it FINISHED. Each is varied
  // alone, so a mutant dropping any one of them is caught.
  const cases = [
    ['finished, state is a function', { progress: () => 1, state: bag => ({ from: 'prev', saw: bag }) }, true],
    ['half converged', { progress: () => 0.5, state: () => ({ from: 'prev' }) }, false],
    ['just short of done', { progress: () => 0.999, state: () => ({ from: 'prev' }) }, false],
    ['finished but no state member', { progress: () => 1 }, false],
    ['finished, state is not a function', { progress: () => 1, state: { from: 'prev' } }, false],
    ['no previous layout', undefined, false],
  ];
  for (const [label, previous, harvested] of cases) {
    const proxy = new AdaptiveProxy(labelSet(['a', 'b'], ['e1']), previous);
    proxy.props = { theBag: true };
    proxy.reset(labelSet(['a', 'b'], ['e1']), { progress: () => 0 });
    if (harvested) {
      assert.deepStrictEqual(proxy.state, { from: 'prev', saw: { theBag: true } }, label);
      assert.notStrictEqual(proxy.prevLabels, null, `${label}: labels kept too`);
    } else {
      assert.strictEqual(proxy.state, null, `${label}: nothing harvested`);
      assert.strictEqual(proxy.prevLabels, null, `${label}: and no labels kept`);
    }
  }
}
{
  // `state()` receives the bag from the PREVIOUS run -- the one `addAdaptiveProps` stored -- not the incoming
  // one, which does not exist yet at reset time.
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 1, state: bag => ({ sawBag: bag }) });
  proxy.props = { which: 'previous-run' };
  proxy.reset(labelSet(['a']), { progress: () => 0 });
  assert.deepStrictEqual(proxy.state, { sawBag: { which: 'previous-run' } });
}
{
  // The new layout and labels are installed regardless of whether anything was harvested.
  const incoming = { progress: () => 0.25 };
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 0 });
  const newLabels = labelSet(['x', 'y']);
  proxy.reset(newLabels, incoming);
  assert.strictEqual(proxy.layout, incoming, 'the layout was swapped in');
  assert.strictEqual(proxy.currLabels, newLabels, 'and the labels');
  assert.strictEqual(proxy.progress(), 0.25, 'so progress now delegates to the new layout');
}

// --- `reset`: the label mapping ------------------------------------------------------------------
{
  // The maps translate NEW indices to OLD ones through the shared labels, which is the whole point: indices
  // shift as the graph changes, labels do not.
  const finished = () => ({ progress: () => 1, state: () => ({ s: 1 }) });
  const proxy = new AdaptiveProxy(labelSet(['a', 'b', 'c'], ['e1']), finished());
  proxy.props = {};
  // The new order reverses the first two, so new 0 was old 1 and new 1 was old 0.
  proxy.reset(labelSet(['b', 'a', 'c'], ['e1']), finished());
  assert.notStrictEqual(proxy.vMap, null, 'a map was built on the first reset, since prevLabels is set first');
  assert.deepStrictEqual([0, 1, 2].map(index => proxy.vMap.get(index)), [1, 0, 2],
    'new index -> old index, via the labels');
  assert.notStrictEqual(proxy.eMap, null, 'and one for the edges');
}
{
  // The mapping direction is NEW -> OLD, and a symmetric relabelling cannot show that: swapping two labels is
  // its own inverse, so the arguments could be either way round. A 3-cycle is not, so it pins the direction.
  const finished = () => ({ progress: () => 1, state: () => ({ s: 1 }) });
  const proxy = new AdaptiveProxy(labelSet(['a', 'b', 'c'], ['e1']), finished());
  proxy.props = {};
  proxy.reset(labelSet(['b', 'c', 'a'], ['e1']), finished());
  assert.deepStrictEqual([0, 1, 2].map(index => proxy.vMap.get(index)), [1, 2, 0],
    'new 0 is "b" which was old 1, and so on -- the inverse would be [2, 0, 1]');
  // Confirmed against the helper directly, so the expectation is not circular.
  assert.deepStrictEqual(
    [0, 1, 2].map(index => buildLabelMapping(labelMap(['a', 'b', 'c']), labelMap(['b', 'c', 'a'])).get(index)),
    [2, 0, 1], 'the reversed arguments really do give a different mapping',
  );
}
{
  // The edge map is built from the EDGE labels, not the vertex ones. Sized differently so a copy-paste of the
  // vertex line is visible: three vertices, two edges.
  const finished = () => ({ progress: () => 1, state: () => ({ s: 1 }) });
  // The edge relabelling is a 3-CYCLE for the same reason as the vertex case above: a swap is its own inverse
  // and would not pin the argument order. Four vertices against three edges also makes a copy-pasted vertex
  // line visible through the size.
  const proxy = new AdaptiveProxy(labelSet(['a', 'b', 'c', 'd'], ['e1', 'e2', 'e3']), finished());
  proxy.props = {};
  proxy.reset(labelSet(['a', 'b', 'c', 'd'], ['e2', 'e3', 'e1']), finished());
  assert.strictEqual(proxy.vMap.size, 4, 'the vertex map spans the vertices');
  assert.strictEqual(proxy.eMap.size, 3, 'and the edge map the edges');
  assert.deepStrictEqual([0, 1, 2].map(index => proxy.eMap.get(index)), [1, 2, 0],
    'new edge 0 is "e2" which was old 1 -- the reversed order would give [2, 0, 1]');
  assert.deepStrictEqual([0, 1, 2, 3].map(index => proxy.vMap.get(index)), [0, 1, 2, 3],
    'while the vertices were not relabelled at all');
}
{
  // A label absent from the previous set is a NEWCOMER, and maps to the mapping's `emptyValue`. That is how a
  // layout tells which nodes are new -- `diskPacking.js` reads exactly this.
  const mapping = buildLabelMapping(labelMap(['a', 'b', 'NEW']), labelMap(['a', 'b']));
  assert.deepStrictEqual([0, 1, 2].map(index => mapping.get(index)), [0, 1, mapping.emptyValue]);
  assert.strictEqual(mapping.emptyValue, -1, 'and the sentinel is -1');
}
{
  // No previous labels means no maps, so a first run gets an unadorned bag.
  const proxy = new AdaptiveProxy(labelSet(['a']), { progress: () => 0 });
  proxy.reset(labelSet(['a']), { progress: () => 0 });
  assert.strictEqual(proxy.vMap, null, 'nothing was harvested, so there is nothing to map from');
  assert.strictEqual(proxy.eMap, null);
  assert.deepStrictEqual(proxy.addAdaptiveProps({}), {}, 'and the bag stays clean');
}
{
  // Across two completed runs the maps track each swap rather than sticking at the first.
  const finished = () => ({ progress: () => 1, state: () => ({ s: 1 }) });
  const proxy = new AdaptiveProxy(labelSet(['a', 'b']), finished());
  proxy.props = {};
  proxy.reset(labelSet(['b', 'a']), finished());
  assert.deepStrictEqual([0, 1].map(index => proxy.vMap.get(index)), [1, 0], 'after the first swap');
  proxy.reset(labelSet(['a', 'b']), finished());
  assert.deepStrictEqual([0, 1].map(index => proxy.vMap.get(index)), [1, 0],
    'and after swapping back, measured against the new previous set');
}

// --- `SetTimeoutRunner.initialize` ---------------------------------------------------------------
{
  // The bag is retained for every later `run`, and a layout without `initialize` is tolerated.
  const layout = steppingLayout(3);
  const runner = new SetTimeoutRunner(layout, 0, 0, 1);
  runner.initialize({ bag: true });
  assert.strictEqual(runner.input.bag, true, 'stored');
  assert.strictEqual(layout.initialised, true, 'and forwarded');
  const bare = new SetTimeoutRunner({ progress: () => 1 }, 0, 0, 1);
  assert.doesNotThrow(() => bare.initialize({ ok: true }), 'a layout with no initialize is fine');
  assert.strictEqual(bare.input.ok, true);
}
{
  // Constructor defaults.
  const runner = new SetTimeoutRunner({ progress: () => 1 });
  assert.strictEqual(runner.interval, 0);
  assert.strictEqual(runner.batchBudget, 0);
  assert.strictEqual(runner.initialBatchSize, 1);
  assert.strictEqual(runner.timePerIteration, -1, 'negative until a batch has been measured');
  assert.strictEqual(runner.timeid, -1, 'and no timer pending');
}

// --- `SetTimeoutRunner.work`: the budget is a floor ----------------------------------------------
{
  // A zero budget still runs one batch. The loop is `do ... while`, so the deadline is checked only after work
  // has happened -- otherwise a zero budget would spin without progressing.
  const layout = steppingLayout(10);
  const runner = new SetTimeoutRunner(layout, 0, 0, 1);
  runner.initialize({});
  runner.work(0);
  assert.strictEqual(layout.runCount(), 1, 'exactly one iteration, not zero');
}
{
  // Before any timing data the batch size is `initialBatchSize` verbatim.
  for (const size of [1, 3, 7]) {
    const layout = steppingLayout(100);
    const runner = new SetTimeoutRunner(layout, 0, 0, size);
    runner.initialize({});
    runner.work(0);
    assert.strictEqual(layout.runCount(), size, `initialBatchSize ${size}`);
  }
}
{
  // `timePerIteration` is measured as `max(elapsed, 0.01) / batchSize`. The floor is on the ELAPSED time, not on
  // the per-iteration result, so a four-iteration sub-millisecond batch records 0.0025 rather than 0.01.
  // Without the floor a zero-elapsed batch would imply an unbounded batch size next time.
  const runner = new SetTimeoutRunner(steppingLayout(1000), 0, 0, 4);
  runner.initialize({});
  runner.work(0);
  assert.strictEqual(runner.timePerIteration, 0.01 / 4, 'the floor divided by the batch size');
  assert.ok(runner.timePerIteration > 0, 'and strictly positive, which is what the next batch tests for');
}
{
  // Once measured, the batch size is `ceil(budget / timePerIteration)`, floored at 1.
  //
  // The batch size is not directly observable -- but it is the DIVISOR in the timing update, so it can be read
  // back out. Arrange for the layout to complete part-way through the first batch: the inner loop stops early,
  // the outer loop exits on `progress() === 1`, and exactly one batch has run. `timePerIteration` is then
  // `0.01 / batchSize` (the elapsed floor over the batch size), so the batch size is `0.01 / timePerIteration`.
  //
  // A ratio with a fractional part is used so `ceil` and `floor` disagree, and two budgets so the batch really
  // does track the budget rather than being a constant.
  const impliedBatchSize = (plantedCost, budget) => {
    const layout = steppingLayout(3);
    const runner = new SetTimeoutRunner(layout, 0, 0, 1);
    runner.initialize({});
    runner.timePerIteration = plantedCost;
    runner.work(budget);
    assert.strictEqual(layout.runCount(), 3, 'the layout completed inside the first batch');
    return 0.01 / runner.timePerIteration;
  };
  assert.strictEqual(impliedBatchSize(0.01, 1), 100, 'ceil(1 / 0.01)');
  assert.strictEqual(impliedBatchSize(0.03, 1), 34, 'ceil(1 / 0.03) is 34, NOT floor 33');
  assert.strictEqual(impliedBatchSize(0.03, 2), 67, 'and it scales with the budget: ceil(2 / 0.03)');
  assert.strictEqual(Math.floor(1 / 0.03), 33, 'so the ceil/floor distinction is real here');
  assert.strictEqual(Math.ceil(1 * 0.03), 1, 'and a multiply instead of a divide would give 1');
}
{
  // The branch test is `timePerIteration > 0`, not `>= 0`. A measured cost of exactly 0 must fall back to
  // `initialBatchSize` -- under `>= 0` it would compute `ceil(budget / 0)`, an infinite batch.
  const layout = steppingLayout(2);
  const runner = new SetTimeoutRunner(layout, 0, 0, 3);
  runner.initialize({});
  runner.timePerIteration = 0;
  runner.work(1);
  assert.strictEqual(0.01 / runner.timePerIteration, 3, 'the initial batch size was used, not Infinity');
}
{
  // `deadline = budget + clock`, so a positive budget keeps batching until the wall clock passes it. With
  // `deadline = budget` alone the deadline would be in 1970 and exactly one batch would ever run.
  const many = steppingLayout(1e9);
  const runner = new SetTimeoutRunner(many, 0, 0, 1);
  runner.initialize({});
  runner.work(8);
  assert.ok(many.runCount() > 1, `several batches ran within the budget (${many.runCount()})`);
  // And a zero budget is the boundary: `clock < deadline` is false immediately after the first batch.
  const once = steppingLayout(1e9);
  const single = new SetTimeoutRunner(once, 0, 0, 1);
  single.initialize({});
  single.work(0);
  assert.strictEqual(once.runCount(), 1, 'exactly one batch, so the budget really is the deadline offset');
}
{
  // An expensive iteration still yields a batch of at least 1, via the `Math.max(1, ...)`.
  const layout = steppingLayout(50);
  const runner = new SetTimeoutRunner(layout, 0, 0, 1);
  runner.initialize({});
  runner.timePerIteration = 1e9;
  runner.work(0);
  assert.ok(layout.runCount() >= 1, 'never a zero-size batch');
}
{
  // A layout already complete does no work at all -- both loops guard on `progress() < 1`.
  let ran = 0;
  const runner = new SetTimeoutRunner({ progress: () => 1, run() { ran += 1; } }, 0, 0, 5);
  runner.initialize({});
  runner.work(0);
  assert.strictEqual(ran, 0, 'the inner loop never entered');
}
{
  // The inner loop stops the moment the layout completes, even mid-batch -- so a batch size larger than the
  // work remaining does not overrun.
  const layout = steppingLayout(3);
  const runner = new SetTimeoutRunner(layout, 0, 0, 100);
  runner.initialize({});
  runner.work(0);
  assert.strictEqual(layout.runCount(), 3, 'stopped at completion, not at the batch size');
}
{
  // `onBatch` is optional, receives the progress, and is called with `this` bound to the runner -- it is invoked
  // through `.call(this, ...)`, so an arrow-function rewrite would change what a handler sees.
  const layout = steppingLayout(4);
  const runner = new SetTimeoutRunner(layout, 0, 0, 2);
  runner.initialize({});
  const seen = [];
  runner.onBatch = function record(progress) { seen.push([progress, this === runner]); };
  runner.work(0);
  assert.deepStrictEqual(seen, [[0.5, true]], 'progress after the batch, bound to the runner');
  // Absent `onBatch` is fine -- the call is optional-chained.
  const quiet = new SetTimeoutRunner(steppingLayout(2), 0, 0, 1);
  quiet.initialize({});
  assert.doesNotThrow(() => quiet.work(0));
}

// --- `SetTimeoutRunner.start`: completion and errors ---------------------------------------------
{
  // Runs to completion across ticks, calls `onComplete` once with `undefined`, and clears the pending timer id.
  const layout = steppingLayout(3);
  const runner = new SetTimeoutRunner(layout, 0, 0, 1);
  runner.initialize({});
  const completions = await new Promise(resolve => {
    const calls = [];
    runner.start(error => {
      calls.push(error);
      setTimeout(() => resolve(calls), 5);
    });
  });
  assert.deepStrictEqual(completions, [undefined], 'once, with no error');
  assert.strictEqual(runner.timeid, -1, 'and the timer id reset on completion');
  assert.strictEqual(layout.runCount(), 3);
}
{
  // A throwing layout routes the error to `onComplete` rather than escaping.
  const error = await new Promise(resolve => {
    const runner = new SetTimeoutRunner({ progress: () => 0, run() { throw new Error('boom'); } }, 0, 0, 1);
    runner.initialize({});
    runner.start(resolve);
  });
  assert.ok(error instanceof Error);
  assert.strictEqual(error.message, 'boom');
}
{
  // `once` guarantees a single completion even if a later batch also finishes -- so a stray `nextStep` after
  // completion cannot call the caller back twice.
  const calls = await new Promise(resolve => {
    let polls = 0;
    const layout = { progress: () => (polls++ > 2 ? 1 : 0), run() {} };
    const runner = new SetTimeoutRunner(layout, 0, 0, 1);
    runner.initialize({});
    const seen = [];
    runner.start(() => seen.push(1));
    setTimeout(() => {
      runner.nextStep();
      runner.nextStep();
      setTimeout(() => resolve(seen), 5);
    }, 5);
  });
  assert.strictEqual(calls.length, 1, 'exactly one completion, however many times nextStep runs');
}
{
  // `cancel` tolerates being called with no timer pending -- `timeid` starts at -1 and is reset to -1 on
  // completion, and the guard is what stops `clearTimeout(-1)`.
  const runner = new SetTimeoutRunner({ progress: () => 1 }, 0, 0, 1);
  assert.strictEqual(runner.timeid, -1);
  assert.doesNotThrow(() => runner.cancel());
}
{
  // Cancelling mid-run stops it: the layout makes no further progress after the pending tick is cleared.
  const layout = steppingLayout(1000);
  const runner = new SetTimeoutRunner(layout, 1, 0, 1);
  runner.initialize({});
  let completed = false;
  runner.start(() => { completed = true; });
  const afterFirstTick = layout.runCount();
  runner.cancel();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(layout.runCount(), afterFirstTick, 'no further iterations ran');
  assert.strictEqual(completed, false, 'and it never completed');
  assert.ok(afterFirstTick > 0, 'though it had started');
}

// --- `createLayout` -------------------------------------------------------------------------------
{
  // Every name reaches a distinct constructor. Real layouts here, because that mapping is the whole point --
  // a double would only re-test the switch against itself.
  const graph = {
    countVertices: () => 0,
    countEdges: () => 0,
    iterateVertices: () => ({ next: () => ({ done: true }) }),
    iterateEdges: () => ({ next: () => ({ done: true }) }),
    adjacency: () => ({ reset: () => 0, next: () => ({ done: true }) }),
  };
  const expected = {
    forcedirected: 'ForceDirected',
    random: 'RandomScatter',
    organic: 'OrganicLayout',
    diskpacking: 'GroupPacking',
    'remove-overlaps': 'OverlapRemoval',
    rectpacking: 'RectPacking',
    pack: 'PhasedLayout',
    lens: 'PhasedLayout',
  };
  for (const name of Object.values(LayoutName)) {
    const layout = createLayout(name, graph, {});
    assert.strictEqual(layout.constructor.name, expected[name], `${name} builds the right kind`);
    assert.strictEqual(typeof layout.run, 'function', `${name} is runnable`);
    assert.strictEqual(typeof layout.progress, 'function', `${name} reports progress`);
  }
  // `pack` and `lens` both produce a `PhasedLayout`, so identity of kind is not enough to tell them apart --
  // asserted here so the shared constructor is understood rather than looking like a dispatch bug.
  assert.strictEqual(expected.pack, expected.lens, 'two names, one wrapper class');
}
{
  // An unrecognised name throws, including near-misses on case and separator -- the switch is exact.
  for (const name of ['nope', '', 'forceDirected', 'ForceDirected', 'removeOverlaps', 'remove_overlaps',
    undefined, null, 0]) {
    assert.throws(() => createLayout(name, {}, {}), /unknown layout/, `${String(name)} is rejected`);
  }
}
{
  // The graph reaches the graph-aware layouts and is ignored by the packing ones, which work purely from the
  // property bag -- so passing no graph at all is legitimate for those.
  const graph = { marker: 'the-graph' };
  const forceDirected = createLayout(LayoutName.forceDirected, graph, {});
  assert.strictEqual(forceDirected.graph, graph, 'force-directed retains it');
  for (const name of [LayoutName.diskpacking, LayoutName.removeOverlaps, LayoutName.rectpacking,
    LayoutName.pack, LayoutName.random]) {
    assert.doesNotThrow(() => createLayout(name, undefined, {}), `${name} needs no graph`);
  }
}

// --- The `layouts` namespace ----------------------------------------------------------------------
{
  // `__proto__: null`, so a lookup cannot fall through to Object.prototype -- which is what makes it safe to
  // index with a caller-supplied name.
  assert.strictEqual(Object.getPrototypeOf(layouts), null);
  assert.strictEqual(layouts.constructor, undefined);
  assert.strictEqual(layouts.toString, undefined);
  assert.strictEqual(Object.keys(layouts).length, 19);
}
{
  // `Names` and `KnownProperties` are GETTERS returning the shared frozen objects, not copies. A caller
  // comparing `layouts.Names.organic` to `LayoutName.organic` must match by identity.
  assert.strictEqual(layouts.Names, LayoutName);
  assert.strictEqual(layouts.KnownProperties, LayoutProperty);
  assert.ok(Object.getOwnPropertyDescriptor(layouts, 'Names').get, 'a getter, not a value');
  assert.ok(Object.getOwnPropertyDescriptor(layouts, 'KnownProperties').get);
  // Everything else is a plain value.
  assert.ok(Object.getOwnPropertyDescriptor(layouts, 'createLayout').value);
  assert.strictEqual(layouts.createLayout, createLayout);
  assert.strictEqual(layouts.AdaptiveProxy, AdaptiveProxy);
  assert.strictEqual(layouts.SetTimeoutRunner, SetTimeoutRunner);
}
{
  // `commonTightness` (`Fl`) is deliberately ABSENT: its declaration was lost and it has no call site anywhere
  // in the artifact, so there was nothing to reconstruct from. Asserted so its absence reads as a decision
  // rather than an oversight -- see GAPS.md section 1.
  assert.ok(!('commonTightness' in layouts), 'omitted on purpose, not forgotten');
}
{
  // The full membership, so a lost export shows up here rather than at a call site.
  assert.deepStrictEqual(Object.keys(layouts).sort(), [
    'AdaptiveProxy', 'KnownProperties', 'Names', 'PhasedLayout', 'SetTimeoutRunner', 'analysisProps',
    'boundingBoxFromRadiusProp', 'circumcircleFromRadiusProp', 'createLayout', 'diskpacking', 'forceDirected',
    'lens', 'linkRelaxation', 'nodeSizer', 'noopLayout', 'organic', 'pack', 'pin', 'rectpacking',
  ]);
}

console.log('MODULE: all assertions passed');
