/**
 * Driving a layout to completion, either across timer ticks or in one blocking pass.
 *
 * A layout object exposes `initialize`, `run` and `progress`. Neither driver knows anything about a
 * particular layout, so both work for any of them. The choice between them is the caller's: a chart
 * on screen wants the timed driver so the UI keeps painting, while a batch or off-screen render wants
 * the synchronous one so the result is ready when the call returns.
 *
 * Both present the same `{ start, cancel }` shape, so callers can swap them by reference.
 *
 * Refactored from the minified bundle:
 *   Pp -> makeLayoutCompletionHandler   Np -> runLayoutAsync   Up -> runLayoutSync
 *   jp -> emptyAdaptiveState
 */

import { LayoutName, SetTimeoutRunner } from './layoutRunner.js';

/** Interval between batches for the timed driver: next tick, no artificial delay. */
const ASYNC_INTERVAL = 0;

/** Milliseconds a single batch may occupy before yielding, so a frame is not missed. */
const ASYNC_BATCH_BUDGET = 100;

/**
 * Wraps the caller's completion callback so finishing a layout also announces it.
 *
 * Progress is reported as a literal 1 on both event APIs rather than being read from the layout: this
 * runs only once the layout is finished, so the value is known. It exists to close out any progress
 * indicator that intermediate batches have been driving.
 *
 * @param {object} events modern event bus
 * @param {object} legacyEvents legacy event bus
 * @param {object} context passed through to `onComplete` as its second argument
 * @param {function} onComplete receives `(result, context)`
 * @returns {function(vertices, updatedEdges): object} the result is also returned, for callers that
 *   want it synchronously as well as via the callback
 */
export function makeLayoutCompletionHandler(events, legacyEvents, context, onComplete) {
  return (vertices, updatedEdges) => {
    const result = { vertices, updatedEdges };

    events.fire('progress', { task: 'layout', progress: 1 });
    legacyEvents.trigger('progress', 'layout', 1);

    onComplete(result, context);

    return result;
  };
}

/**
 * Runs a layout in batches spread across timer ticks, so the page stays responsive.
 *
 * The batch size adapts: `SetTimeoutRunner` measures how long an iteration takes and fits as many as
 * it can into the budget, so a cheap layout runs many per tick and an expensive one runs few.
 *
 * **This is not unconditionally asynchronous.** The first batch runs synchronously inside `start`, and
 * the driver only yields once a batch has used up its 100ms budget without finishing. A cheap layout
 * therefore completes — callback and all — before `start` returns, and `cancel` never gets a chance
 * to bite. Verified by test: a trivial 4-iteration layout finishes inline, while one burning 40ms per
 * iteration yields across several ticks.
 *
 * That is the right trade (no needless frame delay for work that fits in one), but a caller assuming
 * "async means later" would be wrong.
 *
 * @param {object} layout
 * @param {object} properties the property bag the layout reads and writes
 * @param {number} [initialBatchSize] iterations to attempt before any timing data exists
 */
export function runLayoutAsync(layout, properties, initialBatchSize) {
  const runner = new SetTimeoutRunner(
    layout, ASYNC_INTERVAL, ASYNC_BATCH_BUDGET, initialBatchSize,
  );
  runner.initialize(properties);

  // Bound, because the caller stores these as bare functions.
  return { start: runner.start.bind(runner), cancel: runner.cancel.bind(runner) };
}

/**
 * Runs a layout to completion in a single blocking loop.
 *
 * `initialize` is optional on a layout, so it is called only when present — the same guard
 * `SetTimeoutRunner` applies.
 *
 * Errors are delivered *to the completion callback* rather than thrown, matching the async driver:
 * a caller written against one signature works against the other. Note the callback then receives an
 * error and is not called again, so it fires exactly once either way.
 *
 * `cancel` is a no-op and cannot be otherwise — `start` never yields, so there is no moment at which
 * a caller could call it. Present only to satisfy the shared shape.
 */
export function runLayoutSync(layout, properties) {
  if (layout.initialize) layout.initialize(properties);

  return {
    start: (onComplete, onProgress) => {
      try {
        while (layout.progress() < 1) {
          layout.run(properties);
          if (onProgress) onProgress(layout.progress());
        }
      } catch (error) {
        onComplete(error);
        return;
      }
      onComplete();
    },
    cancel: () => {},
  };
}

/**
 * Fresh adaptive-state slots.
 *
 * Only `organic` and `pack` carry state between runs, so only those two get a slot. `null` means
 * "supported but not yet created" — the caller replaces it with an `AdaptiveProxy` on first use and
 * calls `reset` on it thereafter. A layout absent from this object is not adaptive at all, which is
 * how the caller distinguishes the two cases.
 */
export function emptyAdaptiveState() {
  return { [LayoutName.organic]: null, [LayoutName.pack]: null };
}
