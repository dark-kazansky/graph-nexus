/**
 * A one-shot callback queue.
 *
 * Callers register a function to run "once the pending work finishes"; something else decides when
 * that is and calls `runAll`. Used by the image store so that code can wait for images to load
 * without polling.
 *
 * Artifact provenance: `cv` -> `createDeferredCallbacks` (15560-15586).
 *
 * The one subtlety, and the reason this is not a plain array, is the **drain protocol** in `runAll`:
 * every queued entry is collected, then every entry is removed from the queue, and only then is any
 * callback invoked. See `runAll` for why that ordering matters.
 */

/**
 * Creates an empty queue.
 *
 * @returns {{push: Function, runAll: Function, destroy: Function}}
 */
export function createDeferredCallbacks() {
  /**
   * Monotonic id, never reused.
   *
   * A `Map` keyed by id rather than an array because entries are removed by identity during a drain,
   * and an incrementing key makes that removal independent of position.
   */
  let nextId = 0;
  const queued = new Map();

  /**
   * Registers a callback to run at the next drain.
   *
   * Silently ignores anything that is not a function — including `undefined`, which callers pass
   * routinely when a completion handler is optional.
   *
   * @param {Function} [callback]
   */
  function push(callback) {
    if (callback && typeof callback === 'function') {
      const entry = { id: nextId, fn: callback };
      nextId += 1;
      queued.set(entry.id, entry);
    }
  }

  /**
   * Runs every queued callback, exactly once.
   *
   * The three-phase order — collect, then remove, then invoke — is deliberate and load-bearing. A
   * callback may well call `push` again: an image handler that discovers more images to load is the
   * normal case. Because the queue is emptied *before* anything runs, such a re-registration lands in
   * a fresh generation and waits for the next drain, rather than being invoked during this one or
   * being dropped when this drain finishes clearing up.
   *
   * Collecting into an array first also means the callbacks are not running while the Map is being
   * mutated, which would be unsafe to reason about even where it happens to work.
   */
  function runAll() {
    if (queued.size === 0) return;

    const draining = [];
    queued.forEach(entry => {
      draining.push(entry);
    });

    draining.forEach(entry => {
      queued.delete(entry.id);
    });

    draining.forEach(entry => {
      entry.fn();
    });
  }

  /**
   * Discards every queued callback without running any of them.
   *
   * Used when the chart is destroyed: the work those callbacks were waiting for will never complete,
   * and running them against a torn-down chart would be worse than dropping them.
   */
  function destroy() {
    queued.clear();
  }

  return { destroy, push, runAll };
}
