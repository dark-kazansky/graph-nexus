/**
 * The promise/callback adapter behind `graphvizs.callbacks()`.
 *
 * Every async method on the public API returns a promise. This wraps an API object so
 * those same methods instead accept a trailing callback, for callers who predate
 * promises. The wrapper is shallow-copied, so the original promise-based object stays
 * usable alongside it.
 *
 * The three method lists here are load-bearing for a second reason: they are the
 * *source* of every corrupted string literal in the artifact. See GAPS.md §2 — a
 * constant-folding pass resolved array indexing against these module-level arrays
 * instead of the shadowing locals, then inlined the result.
 *
 * Refactored from the minified bundle:
 *   e -> CHART_METHODS   n -> NESTED_FACTORIES   o -> NESTED_ASYNC_METHODS
 *   i -> lastArgIsCallback   r -> withCallbacks   s -> adaptChartResult
 */

/** Async methods on a chart. */
export const CHART_METHODS = [
  'arrange',
  'createLink',
  'filter',
  'foreground',
  'range',
  'animateProperties',
  'expand',
  'export',
  'hide',
  'layout',
  'load',
  'merge',
  'options',
  'pan',
  'ping',
  'setItem',
  'setProperties',
  'show',
  'toDataURL',
  'viewOptions',
  'zoom',
];

/**
 * Members that return another adaptable object rather than a value, so the adapter
 * has to follow them.
 */
export const NESTED_FACTORIES = ['combo', 'getGraphEngine', 'graph', 'map'];

/**
 * Async methods on a **nested** API object — whichever one it is.
 *
 * Not "the combo methods" or "the graph methods": it is both at once, and that is the evidence for the
 * name. `combine`, `uncombine`, `open`, `close` and `transfer` are combo operations; `betweenness` and
 * `closeness` are graph analyses. One list is applied to all four nested accessors (artifact 46 passes
 * `o` for every one of them) and is also `withCallbacks`'s default, so a nested object gets the union
 * rather than a list chosen per accessor. A method missing from the object is skipped, which is what makes
 * one list workable.
 */
export const NESTED_ASYNC_METHODS = [
  'arrange',
  'betweenness',
  'close',
  'closeness',
  'combine',
  'hide',
  'transfer',
  'open',
  'options',
  'show',
  'uncombine',
];

/**
 * Methods whose *first* argument is itself a function.
 *
 * `filter` and `foreground` take a predicate, so a lone function argument is that
 * predicate, not a callback. They need more than one argument before the last one can
 * be read as a callback.
 */
const PREDICATE_METHODS = ['filter', 'foreground'];

/** Whether a call's trailing argument should be treated as a callback. */
export function lastArgIsCallback(methodName, args) {
  const needsExtra = PREDICATE_METHODS.includes(methodName);
  const enoughArgs = needsExtra ? args.length > 1 : args.length > 0;
  return enoughArgs && typeof args[args.length - 1] === 'function';
}

/**
 * Adapts a chart, or an array of charts, using the chart method list.
 *
 * `create` may yield either, so both shapes are handled here rather than at each call
 * site.
 */
export function adaptChartResult(result) {
  if (Array.isArray(result)) return result.map(chart => withCallbacks(chart, CHART_METHODS));
  return withCallbacks(result, CHART_METHODS);
}

/**
 * Returns a copy of `target` whose async methods accept a trailing callback.
 *
 * @param {object} target the promise-based API object
 * @param {string[]} [methodNames] which methods to adapt
 */
export function withCallbacks(target, methodNames = NESTED_ASYNC_METHODS) {
  const adapted = { ...target };

  // `create` is special: it resolves to chart objects that themselves need adapting,
  // so it is handled explicitly rather than through the method list.
  if (typeof adapted.create === 'function') {
    adapted.create = function create(definition, callback) {
      if (callback === undefined || typeof callback !== 'function') {
        // No callback supplied, so stay promise-based — but still adapt the result.
        return new Promise(function (resolve, reject) {
          target
            .create(definition)
            .then(result => {
              resolve(adaptChartResult(result));
            })
            .catch(error => reject(error));
        });
      }

      let error;
      let result;
      target
        .create(definition)
        .then(created => {
          result = adaptChartResult(created);
        })
        .catch(caught => {
          error = caught;
        })
        // `finally` so the node-style `(error, result)` callback fires exactly once
        // on either outcome.
        .finally(() => callback(error, result));
      return undefined;
    };
  }

  methodNames.forEach(name => {
    if (!target[name]) return;
    const original = target[name];

    adapted[name] = function adaptedMethod(...args) {
      // Without a trailing callback the caller wants the promise, so pass through.
      if (!lastArgIsCallback(name, args)) return original(...args);

      const callback = args.pop();
      original(...args)
        .then((...values) => {
          callback(...values);
        })
        .catch(error => {
          // A callback-style call has nowhere to report a rejection — the callback
          // only ever receives success values. Rethrowing on a fresh task turns it
          // into an unhandled error rather than silently swallowing it.
          setTimeout(() => {
            throw error;
          });
        });
      return undefined;
    };
  });

  NESTED_FACTORIES.forEach(name => {
    if (!target[name]) return;
    const factory = target[name];
    adapted[name] = function adaptedFactory(...args) {
      return withCallbacks(factory(...args), NESTED_ASYNC_METHODS);
    };
  });

  // Carried over deliberately: `toString` is the escape hatch through which
  // diagnostics reaches a chart's handler registry, so the wrapper must not shadow it.
  adapted.toString = target.toString;

  if (target.destroy) {
    adapted.destroy = function destroy() {
      target.destroy();
      // Refresh the copy from the now-destroyed original, so subsequent calls hit the
      // real post-destroy methods rather than the stale wrappers.
      for (const key in target) adapted[key] = target[key];
    };
  }

  return adapted;
}
