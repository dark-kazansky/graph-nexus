/**
 * Recursive merge of plain-object option trees.
 *
 * Semantics, which differ from `Object.assign` in ways callers depend on:
 *   - only plain objects recurse; arrays, Dates, Maps, RegExps and Errors are
 *     taken whole, by reference
 *   - **but a class instance is NOT excluded.** `Object.prototype.toString` reports
 *     `[object Object]` for any ordinary class instance, so one is recursed into,
 *     shallow-copied key by key, and comes out as a plain object with its
 *     prototype and methods gone. Found while writing `core-deep-merge.mjs`; an
 *     earlier version of this comment claimed the opposite. No caller passes one,
 *     and the behaviour is pinned by test rather than changed
 *   - a key already set on the target is kept, so the target wins
 *   - `undefined` on the target counts as unset and is overwritten
 *   - sources are copied, not shared, so later mutation cannot leak in
 *
 * Refactored from the minified bundle:
 *   Xs -> cloneIfPlainObject   Ws -> mergeCache
 *   Ns -> mergeInto            Us -> mergePlainObjects
 *   js -> mergeAll
 */

/**
 * Excludes arrays, Dates, Maps, Sets, RegExps, Errors, functions and null — anything whose
 * `Object.prototype.toString` tag is not `[object Object]`.
 *
 * NOT excluded: ordinary class instances, which carry that same tag. See the module comment.
 */
const isPlainObject = value =>
  !!value &&
  typeof value === 'object' &&
  Object.prototype.toString.call(value) === '[object Object]';

/**
 * Memoises each source object to its merged result for the duration of one
 * `mergeAll` call, so a source referenced twice is merged once and a cyclic
 * source does not recurse forever.
 */
const mergeCache = new Map();

function cloneIfPlainObject(value) {
  return isPlainObject(value) ? mergePlainObjects({}, value) : value;
}

function mergeInto(target, source) {
  if (mergeCache.has(source)) return mergeCache.get(source);
  mergeCache.set(source, target);

  Object.keys(source).forEach(key => {
    const incoming = source[key];
    const alreadySet =
      Object.prototype.hasOwnProperty.call(target, key) && target[key] !== undefined;

    if (!alreadySet) {
      target[key] = cloneIfPlainObject(incoming);
      return;
    }

    // Both sides are plain objects, so merge one level deeper. Anything else
    // leaves the target's value untouched.
    if (isPlainObject(incoming) && isPlainObject(target[key])) {
      target[key] = mergeInto(cloneIfPlainObject(target[key]), incoming);
    }
  });

  return target;
}

function mergePlainObjects(target, source) {
  if (isPlainObject(target) && isPlainObject(source)) return mergeInto(target, source);
  return target;
}

/**
 * Merges every source into `target`, left to right, and returns it.
 * `target` is mutated.
 */
export function mergeAll(target, ...sources) {
  sources.forEach(source => mergePlainObjects(target, source));
  // The cache is per-call; clearing here keeps separate calls independent.
  mergeCache.clear();
  return target;
}

export { cloneIfPlainObject, isPlainObject };
