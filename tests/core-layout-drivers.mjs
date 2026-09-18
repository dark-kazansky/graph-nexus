/**
 * Persisted suite for `src/layoutDrivers.js` (3 importers, 124 lines).
 *
 * Two drivers that take any layout to completion — one spread across timer ticks, one blocking — plus the
 * completion-handler wrapper and the adaptive-state seed.
 *
 * `SetTimeoutRunner` and `LayoutName` are the REAL ones, not doubles. What this module contributes is almost
 * entirely *wiring*: which constants go into the runner, in which argument position, and when `initialize` is
 * called. A double would let every one of those be wrong while the tests still passed. `layoutRunner.js` has its
 * own suite, so using it here costs nothing.
 *
 * Timing is made deterministic with a **fake clock** rather than busy-waiting. `SetTimeoutRunner.work` sizes its
 * batches from `Date.now()` deltas, so stubbing `Date.now` and advancing it a fixed amount per `run` makes batch
 * sizes exactly predictable. That turns what would be a flaky multi-second test into an exact, instant one, and
 * it is what lets the two constants be read out at all — see "Reading the constants back out" below.
 *
 * Run: node core-layout-drivers.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  makeLayoutCompletionHandler, runLayoutAsync, runLayoutSync, emptyAdaptiveState,
} from '../src/layout-core/layoutDrivers.js';
import { LayoutName, SetTimeoutRunner } from '../src/layout-core/layoutRunner.js';

/** Captured before any test stubs the global, so yielding to the event loop is always genuine. */
const realSetTimeoutRef = globalThis.setTimeout;

/** Collects `events.fire` / `legacyEvents.trigger` calls, and the order they arrived in. */
const recordingBuses = (order = []) => {
  const fired = [];
  const triggered = [];
  return {
    order,
    events: { fired, fire: (...args) => { order.push('fire'); fired.push(args); } },
    legacyEvents: { triggered, trigger: (...args) => { order.push('trigger'); triggered.push(args); } },
  };
};

/**
 * Drives `makeDriver(layout)` to completion under a fake clock.
 *
 * `run` advances the clock by `costPerRun` and counts iterations; `progress` reports `iterations / total`. Every
 * `setTimeout` delay the runner requests is recorded (so `ASYNC_INTERVAL` is observable) but forwarded with a
 * delay of 0 so the test does not actually wait.
 *
 * @returns {{iterations:number, batches:number[], delays:number[], firstBatch:number, calls:string[]}}
 *   `batches[i]` is the iteration count when batch `i` reported progress, so `batches[0]` is how much work the
 *   first batch did before yielding.
 */
const driveWithFakeClock = async (costPerRun, total, makeDriver, { onBatch } = {}) => {
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  let now = 1000;
  const delays = [];
  const calls = [];
  let iterations = 0;
  Date.now = () => now;
  globalThis.setTimeout = (fn, delay, ...rest) => {
    delays.push(delay);
    return realSetTimeout(fn, 0, ...rest);
  };
  const layout = {
    initialize(properties) { calls.push(`initialize:${JSON.stringify(properties)}`); },
    run() { now += costPerRun; iterations += 1; calls.push('run'); },
    progress: () => (iterations >= total ? 1 : iterations / total),
  };
  try {
    const driver = makeDriver(layout);
    const batches = [];
    let completion;
    await new Promise((resolve) => {
      driver.start(
        (error) => { completion = error; resolve(); },
        (progress) => {
          batches.push(iterations);
          if (onBatch) onBatch({ driver, iterations, batches, resolve });
        },
      );
    });
    return { iterations, batches, delays, firstBatch: batches[0], calls, completion, driver };
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
  }
};

/** A layout whose `run` counts iterations and finishes after `total` of them. */
const countingLayout = (total, { omitInitialize = false, throwOnRun = -1 } = {}) => {
  let iterations = 0;
  const calls = [];
  const layout = {
    run() {
      iterations += 1;
      calls.push('run');
      if (iterations === throwOnRun) throw new Error(`BOOM${iterations}`);
    },
    progress: () => (iterations >= total ? 1 : iterations / total),
  };
  if (!omitInitialize) {
    layout.initialize = (properties) => calls.push(`initialize:${JSON.stringify(properties)}`);
  }
  return { layout, calls, iterations: () => iterations };
};

// --- `makeLayoutCompletionHandler` ---------------------------------------------------------------
{
  // Wraps the caller's callback so finishing also announces completion on both event buses. The handler takes
  // the layout's two outputs and packages them into one result.
  const buses = recordingBuses();
  const completions = [];
  const context = { tag: 'CTX' };
  const handler = makeLayoutCompletionHandler(
    buses.events, buses.legacyEvents, context, (...args) => completions.push(args),
  );
  const vertices = ['v1', 'v2'];
  const updatedEdges = ['e1'];
  const result = handler(vertices, updatedEdges);

  assert.deepStrictEqual(result, { vertices, updatedEdges }, 'both outputs, under those names');
  assert.strictEqual(result.vertices, vertices, 'passed through by reference, not copied');
  assert.strictEqual(result.updatedEdges, updatedEdges);
  // The result is delivered BOTH ways -- via the callback and as the return value -- and it is the same object,
  // so a caller may use either without them drifting apart.
  assert.deepStrictEqual(completions, [[result, context]], 'callback gets (result, context)');
  assert.strictEqual(completions[0][0], result, 'the very same object it returned');
  assert.strictEqual(completions[0][1], context, 'and the context by reference');
}
{
  // Progress is announced as a literal 1 on both APIs. It is not read from the layout, because this runs only
  // once the layout is finished -- the point is to close out any progress indicator the batches were driving.
  const buses = recordingBuses();
  makeLayoutCompletionHandler(buses.events, buses.legacyEvents, null, () => {})(['v'], []);
  assert.deepStrictEqual(buses.events.fired, [['progress', { task: 'layout', progress: 1 }]],
    'modern bus: one event, task-tagged');
  assert.deepStrictEqual(buses.legacyEvents.triggered, [['progress', 'layout', 1]],
    'legacy bus: positional arguments, same three facts');
}
{
  // Both announcements precede the callback, so a handler that inspects UI state sees the indicator already
  // closed out rather than mid-update.
  const order = [];
  const buses = recordingBuses(order);
  makeLayoutCompletionHandler(buses.events, buses.legacyEvents, null, () => order.push('onComplete'))();
  assert.deepStrictEqual(order, ['fire', 'trigger', 'onComplete']);
}
{
  // Called with nothing, it still produces a well-formed result with both keys present and undefined -- it does
  // not omit them -- and passes an undefined context straight through.
  let seen;
  const buses = recordingBuses();
  const result = makeLayoutCompletionHandler(
    buses.events, buses.legacyEvents, undefined, (...args) => { seen = args; },
  )();
  assert.deepStrictEqual(Object.keys(result).sort(), ['updatedEdges', 'vertices']);
  assert.strictEqual(result.vertices, undefined);
  assert.deepStrictEqual(seen, [result, undefined]);
}
{
  // Each call builds a FRESH result, so two runs cannot alias one another's output.
  const buses = recordingBuses();
  const handler = makeLayoutCompletionHandler(buses.events, buses.legacyEvents, null, () => {});
  assert.notStrictEqual(handler(['a'], []), handler(['a'], []));
  assert.strictEqual(buses.events.fired.length, 2, 'and each announces separately');
}

// --- `runLayoutSync` ----------------------------------------------------------------------------
{
  // `initialize` happens when the driver is BUILT, not when it is started -- so a caller may build the driver
  // early and start it later without the layout seeing a stale property bag at start time.
  const { layout, calls, iterations } = countingLayout(3);
  const properties = { tag: 'P' };
  const driver = runLayoutSync(layout, properties);
  assert.deepStrictEqual(calls, ['initialize:{"tag":"P"}'], 'initialized, nothing run yet');
  assert.deepStrictEqual(Object.keys(driver).sort(), ['cancel', 'start'], 'the shared shape');

  const seen = [];
  driver.start((...args) => seen.push(['complete', ...args]), (progress) => seen.push(['progress', progress]));
  assert.strictEqual(iterations(), 3, 'ran to completion in one blocking pass');
  // Progress is reported AFTER each iteration, so the final report is 1 and the callback fires with no error.
  assert.deepStrictEqual(seen, [
    ['progress', 1 / 3], ['progress', 2 / 3], ['progress', 1], ['complete'],
  ]);
}
{
  // `initialize` is optional on a layout -- the same guard `SetTimeoutRunner` applies -- so a layout without one
  // must not throw.
  const { layout, calls } = countingLayout(2, { omitInitialize: true });
  assert.doesNotThrow(() => runLayoutSync(layout, { tag: 'P' }));
  assert.deepStrictEqual(calls, [], 'nothing was called');
}
{
  // The progress callback is optional too.
  const { layout, iterations } = countingLayout(3);
  const seen = [];
  runLayoutSync(layout, {}).start((...args) => seen.push(args));
  assert.strictEqual(iterations(), 3);
  assert.deepStrictEqual(seen, [[]], 'completed with no arguments, i.e. no error');
}
{
  // A layout already at progress 1 is not run at all -- the loop tests before it acts.
  let ran = false;
  const layout = { run() { ran = true; }, progress: () => 1 };
  const seen = [];
  runLayoutSync(layout, {}).start((...args) => seen.push(args));
  assert.strictEqual(ran, false, '`run` was never called');
  assert.deepStrictEqual(seen, [[]], 'but completion was still announced');
}
{
  // Progress overshooting 1 stops the loop as well -- the test is `< 1`, not `!== 1`, so a layout reporting 5
  // terminates instead of spinning forever.
  let iterations = 0;
  const layout = { run() { iterations += 1; }, progress: () => (iterations >= 2 ? 5 : 0) };
  let completed = false;
  runLayoutSync(layout, {}).start(() => { completed = true; });
  assert.strictEqual(completed, true);
  assert.strictEqual(iterations, 2);
}
{
  // Errors are delivered TO the completion callback rather than thrown, matching the async driver so a caller
  // written against one signature works against the other.
  const { layout, iterations } = countingLayout(5, { throwOnRun: 3 });
  const seen = [];
  const driver = runLayoutSync(layout, {});
  assert.doesNotThrow(() => driver.start(
    (...args) => seen.push(args), (progress) => seen.push(['progress', progress]),
  ));
  assert.strictEqual(iterations(), 3, 'stopped at the failing iteration');
  assert.deepStrictEqual(seen.slice(0, 2), [['progress', 0.2], ['progress', 0.4]],
    'progress was reported for the iterations that succeeded');
  assert.strictEqual(seen.length, 3, 'and then exactly one completion');
  assert.ok(seen[2][0] instanceof Error, 'the error itself, not a wrapper');
  assert.strictEqual(seen[2][0].message, 'BOOM3');
  assert.strictEqual(seen[2].length, 1, 'and nothing else -- no result alongside the error');
}
{
  // The `return` after the error path is what keeps completion to exactly ONE call. Without it the success
  // callback would fire straight after the failure one.
  const { layout } = countingLayout(5, { throwOnRun: 2 });
  let completions = 0;
  runLayoutSync(layout, {}).start(() => { completions += 1; });
  assert.strictEqual(completions, 1, 'the error completion was the only one');
  // And on the happy path, likewise once.
  const ok = countingLayout(3);
  let okCompletions = 0;
  runLayoutSync(ok.layout, {}).start(() => { okCompletions += 1; });
  assert.strictEqual(okCompletions, 1);
}
{
  // A throwing `progress` callback is NOT insulated -- it is inside the `try`, so it lands on the error path.
  // Pinned because it means a faulty progress handler reports itself as a layout failure.
  const { layout } = countingLayout(4);
  const seen = [];
  runLayoutSync(layout, {}).start((...args) => seen.push(args), () => { throw new Error('FROM-PROGRESS'); });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0][0].message, 'FROM-PROGRESS', 'attributed as a layout error');
}
{
  // `cancel` is a no-op and cannot be otherwise: `start` never yields, so there is no moment at which a caller
  // could call it. It exists only to satisfy the shared shape, so all that can be asserted is that it is safe.
  const { layout, iterations } = countingLayout(3);
  const driver = runLayoutSync(layout, {});
  assert.strictEqual(driver.cancel(), undefined);
  assert.doesNotThrow(() => { driver.cancel(); driver.cancel(); });
  driver.start(() => {});
  assert.strictEqual(iterations(), 3, 'cancelling beforehand changed nothing');
  assert.doesNotThrow(() => driver.cancel());
}
{
  // The property bag is passed to every `run`, not just to `initialize`, since that is how a layout reads and
  // writes its working state.
  const properties = { tag: 'SHARED' };
  const seen = [];
  let iterations = 0;
  const layout = {
    initialize: () => {},
    run(bag) { iterations += 1; seen.push(bag); },
    progress: () => (iterations >= 2 ? 1 : 0),
  };
  runLayoutSync(layout, properties).start(() => {});
  assert.deepStrictEqual(seen, [properties, properties]);
  assert.strictEqual(seen[0], properties, 'by reference, so the layout can mutate it in place');
}

// --- `runLayoutAsync`: wiring -------------------------------------------------------------------
{
  // Same shape as the sync driver, so callers can swap them by reference. Both are BOUND, because the caller
  // stores them as bare functions -- an unbound `runner.start` would lose `this` and throw.
  const layout = { initialize() {}, run() {}, progress: () => 1 };
  const driver = runLayoutAsync(layout, {}, 1);
  assert.deepStrictEqual(Object.keys(driver).sort(), ['cancel', 'start']);
  assert.strictEqual(typeof driver.start, 'function');
  assert.strictEqual(typeof driver.cancel, 'function');
  // Detaching them from the object must still work -- the point of binding.
  const { start, cancel } = driver;
  assert.doesNotThrow(() => { cancel(); start(() => {}); }, 'usable detached from the driver object');
}
{
  // `initialize` runs eagerly inside `runLayoutAsync`, before `start` -- same contract as the sync driver.
  const calls = [];
  const layout = { initialize: (p) => calls.push(`initialize:${JSON.stringify(p)}`), run() {}, progress: () => 1 };
  runLayoutAsync(layout, { tag: 'Q' }, 1);
  assert.deepStrictEqual(calls, ['initialize:{"tag":"Q"}'], 'initialized without being started');
  // And is optional here too.
  assert.doesNotThrow(() => runLayoutAsync({ run() {}, progress: () => 1 }, {}, 1));
}

// --- `runLayoutAsync`: reading the constants back out -------------------------------------------
{
  // `ASYNC_INTERVAL` is observable because every yield goes through `setTimeout`, whose delay the fake clock
  // harness records. A zero interval means "next tick, no artificial delay".
  const run = await driveWithFakeClock(60, 20, (layout) => runLayoutAsync(layout, {}, 1));
  assert.ok(run.delays.length > 0, 'it did yield, so there are delays to inspect');
  assert.deepStrictEqual([...new Set(run.delays)], [0], 'every yield asked for a zero delay');
}
{
  // `ASYNC_BATCH_BUDGET` is read out of the expression it divides. `work` sizes each batch as
  // `ceil(budget / timePerIteration)`, so with a known cost per iteration the amount of work done before the
  // first yield IS the budget, scaled. At 60 per iteration: one iteration to measure, then `ceil(100/60)` = 2
  // more, then the 180 elapsed exceeds the 100 budget and it yields -- 3 iterations.
  //
  // Rather than hard-coding 3, the run is compared against reference runners built by hand. They execute on the
  // same fake clock, so the comparison pins the constant without depending on the arithmetic being restated
  // here -- and the inequalities are what make a changed budget fatal.
  const reference = async (budget) => driveWithFakeClock(60, 50, (layout) => {
    const runner = new SetTimeoutRunner(layout, 0, budget, 1);
    runner.initialize({});
    return { start: runner.start.bind(runner), cancel: runner.cancel.bind(runner) };
  });
  const actual = await driveWithFakeClock(60, 50, (layout) => runLayoutAsync(layout, {}, 1));
  const at100 = await reference(100);
  const at0 = await reference(0);
  const at1000 = await reference(1000);

  assert.deepStrictEqual(actual.batches, at100.batches, 'behaves exactly like budget 100');
  assert.notDeepStrictEqual(actual.batches, at0.batches, 'and not like no budget at all');
  assert.notDeepStrictEqual(actual.batches, at1000.batches, 'nor like a ten-times larger one');
  // The absolute readout, so a reader can see what the numbers actually are.
  assert.strictEqual(actual.firstBatch, 3, 'one iteration to measure, then ceil(100/60) = 2 more');
  assert.strictEqual(at0.firstBatch, 1, 'a zero budget still makes progress -- one iteration per tick');
  assert.strictEqual(at1000.firstBatch, 18, 'and a large budget does far more before yielding');
}
{
  // `initialBatchSize` is the third thing forwarded, and it is what sizes the batch BEFORE any timing data
  // exists -- so with the fake clock it is exactly the first batch's size, provided the budget is spent by it.
  for (const [initialBatchSize, expected] of [[2, 2], [5, 5], [9, 9]]) {
    const run = await driveWithFakeClock(60, 80, (layout) => runLayoutAsync(layout, {}, initialBatchSize));
    assert.strictEqual(run.firstBatch, expected, `initialBatchSize ${initialBatchSize} sized the first batch`);
  }
  // Omitted, it falls through to `SetTimeoutRunner`'s own default of 1 -- this module does not supply one.
  const omitted = await driveWithFakeClock(60, 80, (layout) => runLayoutAsync(layout, {}));
  const explicitOne = await driveWithFakeClock(60, 80, (layout) => runLayoutAsync(layout, {}, 1));
  assert.strictEqual(omitted.firstBatch, explicitOne.firstBatch, 'undefined behaves as 1');
  assert.strictEqual(new SetTimeoutRunner({}).initialBatchSize, 1, 'which is the runner default');
}

// --- `runLayoutAsync`: not unconditionally asynchronous -----------------------------------------
{
  // The first batch runs synchronously inside `start`, and the driver yields only once a batch has spent its
  // budget without finishing. So a CHEAP layout completes -- callback and all -- before `start` returns.
  //
  // This is the right trade (no needless frame delay for work that fits in one batch) but a caller assuming
  // "async means later" would be wrong, which is why it is pinned rather than left to the doc comment.
  let iterations = 0;
  const layout = { initialize() {}, run() { iterations += 1; }, progress: () => (iterations >= 200 ? 1 : 0) };
  const driver = runLayoutAsync(layout, {}, 1);
  let completedDuringStart = false;
  let startReturned = false;
  driver.start(() => { completedDuringStart = !startReturned; });
  startReturned = true;
  assert.strictEqual(completedDuringStart, true, 'the callback fired before `start` returned');
  assert.strictEqual(iterations, 200, 'all 200 iterations, inline');
}
{
  // The same layout under a ZERO budget does not complete inline -- confirming the behaviour above comes from
  // the budget rather than from the layout being trivial.
  let iterations = 0;
  const layout = { initialize() {}, run() { iterations += 1; }, progress: () => (iterations >= 200 ? 1 : 0) };
  const runner = new SetTimeoutRunner(layout, 0, 0, 1);
  runner.initialize({});
  let completedDuringStart = false;
  let startReturned = false;
  runner.start(() => { completedDuringStart = !startReturned; });
  startReturned = true;
  assert.strictEqual(completedDuringStart, false, 'it yielded instead');
  assert.strictEqual(iterations, 1, 'having done a single iteration');
  runner.cancel();
}
{
  // A layout too expensive to finish in one budget DOES spread across ticks, and reports progress per batch.
  const run = await driveWithFakeClock(60, 20, (layout) => runLayoutAsync(layout, {}, 1));
  assert.ok(run.batches.length > 1, `spread across ${run.batches.length} batches`);
  assert.strictEqual(run.iterations, 20, 'and still ran every iteration exactly once');
  assert.strictEqual(run.batches[run.batches.length - 1], 20, 'the last batch reported completion');
  assert.strictEqual(run.completion, undefined, 'completed without an error');
  // Progress is monotonic across batches, which is what a progress bar depends on.
  for (let at = 1; at < run.batches.length; at += 1) {
    assert.ok(run.batches[at] > run.batches[at - 1], 'each batch made progress');
  }
}
{
  // A throwing layout reaches the completion callback rather than escaping as an unhandled error, matching the
  // sync driver.
  const realNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    let iterations = 0;
    const layout = {
      initialize() {},
      run() { now += 10; iterations += 1; if (iterations === 2) throw new Error('ASYNC-BOOM'); },
      progress: () => (iterations >= 9 ? 1 : iterations / 9),
    };
    const driver = runLayoutAsync(layout, {}, 1);
    const seen = [];
    assert.doesNotThrow(() => driver.start((...args) => seen.push(args)));
    assert.strictEqual(seen.length, 1, 'completed once');
    assert.ok(seen[0][0] instanceof Error);
    assert.strictEqual(seen[0][0].message, 'ASYNC-BOOM');
    driver.cancel();
  } finally { Date.now = realNow; }
}

// --- `runLayoutAsync`: cancellation, including a defect -----------------------------------------
{
  // Cancelling between batches stops the run: no further iterations, and completion never fires.
  //
  // REAL timers are used here, with only `Date.now` faked. An earlier version queued the continuations in an
  // array and never drained it, which made a `cancel` that does nothing at all indistinguishable from a working
  // one -- the mutation run caught it. The queued continuation has to actually be given the chance to run for
  // the assertion to mean anything, so the test awaits a real tick.
  const realNow = Date.now;
  let now = 1000;
  let iterations = 0;
  Date.now = () => now;
  try {
    const layout = {
      initialize() {},
      run() { now += 60; iterations += 1; },
      progress: () => (iterations >= 40 ? 1 : iterations / 40),
    };
    const driver = runLayoutAsync(layout, {}, 1);
    let completed = false;
    driver.start(() => { completed = true; });
    const afterFirstBatch = iterations;
    assert.strictEqual(afterFirstBatch, 3, 'the first batch ran inline, then yielded');
    assert.ok(afterFirstBatch < 40, 'with work still outstanding');

    driver.cancel();
    // Yield to the event loop several times over, so a surviving continuation would certainly have fired.
    for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => realSetTimeoutRef(resolve, 0));

    assert.strictEqual(iterations, afterFirstBatch, 'no further iterations after the cancel');
    assert.strictEqual(completed, false, 'and completion never fired');
  } finally { Date.now = realNow; }
}
{
  // Cancelling BEFORE `start` is harmless rather than pre-emptive -- the run proceeds normally. `cancel` clears
  // a pending timer; it does not set a "cancelled" flag, so there is nothing for `start` to observe.
  let iterations = 0;
  const layout = { initialize() {}, run() { iterations += 1; }, progress: () => (iterations >= 10 ? 1 : 0) };
  const driver = runLayoutAsync(layout, {}, 1);
  driver.cancel();
  let completed = false;
  driver.start(() => { completed = true; });
  assert.strictEqual(completed, true, 'it ran anyway');
  assert.strictEqual(iterations, 10);
  // And cancelling after completion, repeatedly, is safe.
  assert.doesNotThrow(() => { driver.cancel(); driver.cancel(); });
}
{
  // DEFECT, transcribed not fixed: **`cancel()` called from inside the progress callback does nothing.**
  //
  // `onBatch` fires at the END of `work()`, and `nextStep()` arms the next timer only AFTER `work()` returns.
  // So when the callback runs, `timeid` is either the `-1` sentinel (first batch) or the id of the timer that
  // has already fired. `cancel` clears that stale value and `nextStep` immediately arms a fresh timer, so the
  // request is silently lost and the layout runs to completion.
  //
  // A caller wanting to abandon a layout on a progress threshold -- the obvious use for the callback -- is
  // ignored. The only working cancellation is from outside the callback, asserted above. The artifact has the
  // identical statement order (`work`, then the `progress() === 1` test, then `setTimeout`), and the guard is
  // `this.timeid >= 0 && clearTimeout(this.timeid)`, so this is transcribed rather than repaired.
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  let now = 1000;
  let iterations = 0;
  Date.now = () => now;
  const queue = [];
  globalThis.setTimeout = (fn) => { queue.push(fn); return queue.length; };
  try {
    const layout = {
      initialize() {},
      run() { now += 60; iterations += 1; },
      progress: () => (iterations >= 12 ? 1 : iterations / 12),
    };
    const driver = runLayoutAsync(layout, {}, 1);
    let completed = false;
    let cancelledAt = null;
    const timeidAtCallback = [];
    driver.start(() => { completed = true; }, () => {
      if (cancelledAt === null) {
        cancelledAt = iterations;
        driver.cancel();
        timeidAtCallback.push('cancel-requested');
      }
    });
    assert.strictEqual(cancelledAt, 3, 'cancellation was requested after the first batch');
    // Drain the queue, standing in for the timers the runner keeps arming.
    for (let guard = 0; guard < 50 && queue.length > 0 && !completed; guard += 1) queue.shift()();

    assert.deepStrictEqual(timeidAtCallback, ['cancel-requested'], 'and it was requested exactly once');
    assert.strictEqual(completed, true, 'DEFECT: it completed regardless of the cancel');
    assert.strictEqual(iterations, 12, 'DEFECT: every iteration ran');
    assert.ok(iterations > cancelledAt, 'DEFECT: work continued past the cancellation point');
  } finally { Date.now = realNow; globalThis.setTimeout = realSetTimeout; }
}
{
  // Calling `start` twice completes twice: the second call re-enters `nextStep`, finds the layout already at
  // progress 1, and announces completion again without running anything. `once` guards each callback
  // individually, not the runner, so it does not merge the two. Pinned as a caller constraint -- start once.
  let iterations = 0;
  const layout = { initialize() {}, run() { iterations += 1; }, progress: () => (iterations >= 4 ? 1 : 0) };
  const driver = runLayoutAsync(layout, {}, 50);
  let completions = 0;
  driver.start(() => { completions += 1; });
  assert.strictEqual(completions, 1);
  driver.start(() => { completions += 1; });
  assert.strictEqual(completions, 2, 'a second start announces a second completion');
  assert.strictEqual(iterations, 4, 'though no extra work was done');
}

// --- `emptyAdaptiveState` -----------------------------------------------------------------------
{
  // Only `organic` and `pack` carry state between runs, so only those two get a slot. `null` means "supported
  // but not yet created"; absence means "not adaptive at all". That distinction is the whole point, so the key
  // set is asserted exactly rather than by presence.
  const state = emptyAdaptiveState();
  assert.deepStrictEqual(Object.keys(state).sort(), ['organic', 'pack']);
  assert.strictEqual(state[LayoutName.organic], null, 'supported, not yet created');
  assert.strictEqual(state[LayoutName.pack], null);
  // Keyed by the `LayoutName` values rather than by literal strings, so a change to a layout's wire name follows
  // here automatically.
  //
  // EQUIVALENT MUTANT, and unavoidably so: `LayoutName.organic` is `'organic'` and `LayoutName.pack` is
  // `'pack'`, so replacing the computed keys with literals is behaviourally identical *today*. No test can
  // distinguish them without changing `LayoutName`. The computed form is a coupling guarantee for a future
  // rename, not a behaviour -- which is exactly why the assertions below are written through `LayoutName` too:
  // if the values ever diverge from the property names, this suite moves with them.
  assert.ok(Object.prototype.hasOwnProperty.call(state, LayoutName.organic));
  assert.ok(Object.prototype.hasOwnProperty.call(state, LayoutName.pack));
  // Every other layout is absent, which is how a caller tells the two cases apart.
  for (const name of Object.values(LayoutName)) {
    if (name === LayoutName.organic || name === LayoutName.pack) continue;
    assert.ok(!Object.prototype.hasOwnProperty.call(state, name), `${name} is not adaptive`);
  }
}
{
  // A FRESH object each call, with no shared identity -- two charts must not share adaptive slots.
  const first = emptyAdaptiveState();
  const second = emptyAdaptiveState();
  assert.notStrictEqual(first, second);
  first[LayoutName.organic] = { proxy: true };
  assert.strictEqual(second[LayoutName.organic], null, 'the other is untouched');
  assert.strictEqual(emptyAdaptiveState()[LayoutName.organic], null, 'and so is a later one');
}

console.log('MODULE: all assertions passed');
