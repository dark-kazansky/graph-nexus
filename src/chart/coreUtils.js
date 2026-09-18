/**
 * General-purpose helpers.
 *
 * Refactored from the minified bundle, artifact lines 215-643 and 2853-2856. That span matters to
 * more than bookkeeping: the artifact reuses these two-character names in closure after closure, so
 * `MAPPING.md` uses a module's declared range to decide which of several claimants owns a given
 * artifact line. Without it, `st` and `rt` and a dozen others here are indistinguishable from the
 * unrelated locals of the same name inside `viewport`, `timebarController` and `timebarModel`.
 *
 * Original -> new name:
 *   J  -> reparentElement          _  -> forEachValue
 *   et -> interpolate              nt -> alwaysTrue
 *   ot -> cloneDeep                rt -> cloneValue
 *   st -> setsEqual                ct -> requestFrame
 *   ut -> cancelFrame              dt -> delay
 *   ft -> repeat                   pt -> isString
 *   Mt -> hasExtension             St -> deepEqual
 *   Lt -> callAsync                Bt -> callSync
 *   Yt -> toCallback               Zt -> unwrapItems
 *   Nt -> isDefined (RECONSTRUCTED)
 *   Dt -> toArray                  Ot -> filterKnown
 *   Pt -> applyDefaults            Kt -> idWithoutSuffix
 *   Ht -> idSuffix                 te -> toIdLookup
 *   ee -> toIdSet                  ne -> indexById
 *   oe -> toIdentityMap            re -> mergeInto
 *   Ee -> throttle                 ke -> createSeededRandom
 *   Se -> quoteIfNeeded            Le -> topologicalSort
 *   Te -> compareVersions          Re -> sign
 *   Oe -> firstCharacter           $e -> unique
 *   en -> maxOf                    nn -> sumOf
 *   on -> groupConsecutive         rn -> groupBy
 *   an -> withDefaults             ln -> findLastIndex
 *   Hs -> oneOf                    Js -> once
 *
 * DROPPED DELIBERATELY: `se`/`le`. The artifact carries `const se = Object.assign || le` with `le`
 * as a hand-written `Object.assign` polyfill — the null/undefined guard, `Object(target)`, and a
 * `Object.keys().forEach` copy per source. `se` is used at 8246, 8495, 8530, 8674, 9837 and 9898,
 * and every one of those sites is ported as a direct `Object.assign` call.
 *
 * The polyfill is not reproduced. It only ever runs on an engine without `Object.assign` (pre-2015),
 * which cannot load this reconstruction anyway: `src/` uses ES modules, template literals,
 * destructuring, default parameters and `Map`/`Set` throughout, all of which post-date or coincide
 * with `Object.assign`. Keeping it would be dead code that implies a support target the rest of the
 * port contradicts. Recorded here rather than silently omitted, and noted in GAPS.md.
 */

import { FRAME_DURATION_MS, ID_SUFFIX_SEPARATOR } from '../core/constants.js';

/* ------------------------------------------------------------------ types */

export const isString = value => typeof value === 'string';
export const isFiniteNumber = value => Number.isFinite(value);
export const isNumber = value => typeof value === 'number' && !Number.isNaN(value);
export const isInteger = value => Number.isInteger(value);
export const alwaysTrue = () => true;

/**
 * `Hs` — returns `value` if it is one of `allowed`, otherwise `fallback`.
 * Used to validate enum-like options.
 */
export function oneOf(allowed, value, fallback) {
  return allowed.indexOf(value) >= 0 ? value : fallback;
}

/**
 * `Js` — wraps `fn` so it runs at most once; later calls return the first
 * result. Note the result is cached even if `fn` threw nothing but returned
 * undefined, and `this` is taken from the first call.
 */
export function once(fn) {
  let called = false;
  let result;

  return function callOnce(...args) {
    if (!called) {
      called = true;
      result = fn.apply(this, args);
    }
    return result;
  };
}

/**
 * RECONSTRUCTED (`Nt`, declaration lost from the artifact — see GAPS.md).
 *
 * Used exclusively as `ids.map(getByID).filter(isDefined)`, to drop lookups
 * that found nothing. Model items are always objects, so a null/undefined test
 * and a plain truthiness test are equivalent at every call site.
 */
export const isDefined = value => value !== null && value !== undefined;

/* ------------------------------------------------------------------- DOM */

/** Moves `element` under `newParent` (detaching it first) then notifies. */
export function reparentElement(element, newParent, onMoved) {
  if (!element) return;
  element.parentNode?.removeChild(element);
  newParent?.appendChild(element);
  onMoved();
}

/* -------------------------------------------------------- iteration */

/**
 * Iterates arrays and plain objects with one signature: `(value, keyOrIndex)`.
 * Non-objects are ignored.
 */
export function forEachValue(collection, visit) {
  if (!collection || typeof collection !== 'object') return;

  if (Array.isArray(collection)) {
    collection.forEach(visit);
    return;
  }

  Object.keys(collection).forEach(key => visit(collection[key], key));
}

/* -------------------------------------------------------------- cloning */

function cloneValue(value, shouldIncludeKey, shouldRecurseIntoKey) {
  if (value === null) return null;

  const type = typeof value;

  if (type === 'object') {
    if (Array.isArray(value)) {
      return value.map((entry, index) =>
        shouldRecurseIntoKey(index) ? cloneValue(entry, shouldIncludeKey, shouldRecurseIntoKey) : entry
      );
    }

    if (value instanceof Date) return new Date(value.getTime());

    const clone = {};
    forEachValue(value, (entry, key) => {
      if (!shouldIncludeKey(key)) return;
      clone[key] = shouldRecurseIntoKey(key)
        ? cloneValue(entry, shouldIncludeKey, shouldRecurseIntoKey)
        : entry;
    });
    return clone;
  }

  // Functions, symbols and undefined are dropped.
  return type === 'boolean' || type === 'string' || type === 'number' ? value : undefined;
}

/**
 * Deep clone restricted to JSON-ish values plus Dates.
 *
 * @param {*} value
 * @param {(key: string|number) => boolean} shouldIncludeKey
 * @param {(key: string|number) => boolean} shouldRecurseIntoKey
 */
export function cloneDeep(value, shouldIncludeKey = alwaysTrue, shouldRecurseIntoKey = alwaysTrue) {
  return cloneValue(value, shouldIncludeKey, shouldRecurseIntoKey);
}

/** Skips private members, i.e. keys beginning with `_`. */
cloneDeep.filterUnderscores = key => String(key).charAt(0) !== '_';

/**
 * Does not recurse into `d`, the caller's own data object.
 *
 * Passed as `shouldRecurseIntoKey`, not `shouldIncludeKey`, so `d` is still
 * present on the clone — just shared by reference. User data is arbitrary and can
 * be large or cyclic, so deep-copying it would be both wasteful and unsafe.
 */
cloneDeep.dPropFilter = key => key !== 'd';

/* ----------------------------------------------------------- comparison */

export function setsEqual(left, right) {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

/**
 * Structural equality for JSON-ish values. Two NaNs count as equal; plain
 * objects compare by the right-hand side's keys, so this is a subset check in
 * that direction (matching the original behaviour).
 */
export function deepEqual(left, right) {
  const isPlainObject = value =>
    typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value);

  if (isPlainObject(left) && isPlainObject(right)) {
    return Object.keys(right).every(key => deepEqual(left[key], right[key]));
  }

  if (left === undefined && right === undefined) return true;

  if (typeof left === 'number' && typeof right === 'number') {
    return Number.isNaN(left) && Number.isNaN(right) ? true : left === right;
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((entry, index) => deepEqual(entry, right[index]));
  }

  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();

  return left === right;
}

/* ---------------------------------------------------------------- timing */

const supportsAnimationFrame = typeof requestAnimationFrame !== 'undefined';

export function requestFrame(callback) {
  return supportsAnimationFrame ? requestAnimationFrame(callback) : setTimeout(callback, FRAME_DURATION_MS);
}

export function cancelFrame(handle) {
  if (supportsAnimationFrame) cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

export function delay(callback, milliseconds = 0) {
  return typeof callback === 'function' ? setTimeout(callback, milliseconds) : null;
}

export function repeat(callback, milliseconds) {
  return typeof callback === 'function' ? setInterval(callback, milliseconds) : undefined;
}

/** Leading-edge throttle: fires immediately, then at most once per interval. */
export function throttle(callback, intervalMs) {
  let pendingTimer = null;
  let lastInvokedAt = 0;
  let latestArgs;

  return (...args) => {
    latestArgs = args;
    const now = Date.now();

    const invoke = () => {
      lastInvokedAt = Date.now();
      callback(...latestArgs);
    };

    if (pendingTimer) return;

    if (!lastInvokedAt || now - lastInvokedAt >= intervalMs) {
      invoke();
      return;
    }

    pendingTimer = delay(() => {
      pendingTimer = null;
      invoke();
    }, intervalMs - (now - lastInvokedAt));
  };
}

/* ------------------------------------------------------------- callbacks */

/** Invokes `callback(value)` on a future tick. */
export function callAsync(callback, value) {
  if (typeof callback !== 'function') return;
  delay(() => callback(value));
}

/** Invokes `callback(value)` immediately if it is callable. */
export function callSync(callback, value) {
  if (typeof callback === 'function') callback(value);
}

/** Runs `produce()` and reports through a node-style `(error, result)` callback. */
export function toCallback(produce, callback) {
  try {
    callback(null, produce());
  } catch (error) {
    callback(error);
  }
}

/* ------------------------------------------------------------ collections */

/** Accepts `{ items }` wrappers as well as bare values. */
export function unwrapItems(value) {
  if (typeof value === 'object' && value && !Array.isArray(value) && value.items) return value.items;
  return value;
}

export function toArray(value) {
  return Array.isArray(value) ? value : [value];
}

/** Keeps only the ids that exist in `lookup`. */
export function filterKnown(ids, lookup) {
  return toArray(ids).filter(id => lookup[id]);
}

/**
 * Clones `value` and fills in any missing (or null/undefined) keys from
 * `defaults`. Strings pass through untouched.
 */
export function applyDefaults(value, defaults) {
  if (typeof value === 'string') return value;

  const result = cloneDeep(value) || {};
  forEachValue(defaults, (defaultValue, key) => {
    const hasUsableValue =
      Object.prototype.hasOwnProperty.call(result, key) && result[key] !== null && result[key] !== undefined;
    if (!hasUsableValue) result[key] = defaultValue;
  });
  return result;
}

export function unique(values) {
  return [...new Set(values)];
}

const identity = value => value;

export function maxOf(values, valueOf = identity) {
  return values.reduce((max, entry) => Math.max(max, valueOf(entry)), 0);
}

export function sumOf(values, valueOf = identity) {
  return values.reduce((total, entry) => total + valueOf(entry), 0);
}

/** Splits into runs of adjacent items for which `belongsToSameRun` holds. */
export function groupConsecutive(values, belongsToSameRun) {
  return values.reduce((runs, value) => {
    const currentRun = runs.at(-1);
    if (currentRun && belongsToSameRun(currentRun.at(-1), value)) {
      currentRun.push(value);
      return runs;
    }
    return [...runs, [value]];
  }, []);
}

export function groupBy(values, keyOf) {
  const groups = {};
  for (const value of values) {
    const key = keyOf(value);
    if (key in groups) groups[key].push(value);
    else groups[key] = [value];
  }
  return groups;
}

/** Builds `{ [key]: defaultValue }` for every key, then applies `overrides`. */
export function withDefaults(keys, overrides, defaultValue) {
  const base = {};
  keys.forEach(key => {
    base[key] = defaultValue;
  });
  return { ...base, ...overrides };
}

export function findLastIndex(values, predicate) {
  for (let index = values.length - 1; index >= 0; index--) {
    if (predicate(values[index])) return index;
  }
  return -1;
}

/* ----------------------------------------------------------------- ids */

/** Strips the sub-id suffix, e.g. `"node1\u2704glyph"` -> `"node1"`. */
export function idWithoutSuffix(id) {
  if (id === null || id === undefined) return null;
  const text = `${id}`;
  const separatorAt = text.lastIndexOf(ID_SUFFIX_SEPARATOR);
  return separatorAt === -1 ? text : text.substring(0, separatorAt);
}

/** Returns the sub-id suffix, or null when there isn't one. */
export function idSuffix(id) {
  if (id === null || id === undefined) return null;
  const text = `${id}`;
  const separatorAt = text.lastIndexOf(ID_SUFFIX_SEPARATOR);
  return separatorAt === -1 ? null : text.substring(separatorAt + 1);
}

/** `{ [baseId]: true }` for fast membership tests. */
export function toIdLookup(ids) {
  return toArray(ids).reduce((lookup, id) => {
    lookup[idWithoutSuffix(id)] = true;
    return lookup;
  }, {});
}

export function toIdSet(ids) {
  return toArray(ids).reduce((set, id) => set.add(idWithoutSuffix(id)), new Set());
}

export function indexById(items) {
  const index = {};
  items.forEach(item => {
    index[item.id] = item;
  });
  return index;
}

export function toIdentityMap(values) {
  const map = {};
  values.forEach(value => {
    map[value] = value;
  });
  return map;
}

/** Copies `source` onto `target` in place; returns `source` if there's no target. */
export function mergeInto(target, source) {
  if (!target) return source;
  forEachValue(source, (value, key) => {
    target[key] = value;
  });
  return target;
}

/* ---------------------------------------------------------------- numbers */

/**
 * Maps `value` from [fromLow, fromHigh] onto [toLow, toHigh].
 * A zero-width source range collapses to `toLow`.
 */
export function interpolate(value, fromLow, fromHigh, toLow, toHigh, clampToRange = false) {
  const sourceSpan = fromHigh - fromLow;
  const mapped =
    sourceSpan === 0 ? toLow : toLow + ((toHigh - toLow) * (value - fromLow)) / sourceSpan;

  if (!clampToRange) return mapped;
  return Math.min(Math.max(mapped, Math.min(toLow, toHigh)), Math.max(toLow, toHigh));
}

export function sign(value) {
  if (value === 0) return 0;
  return value < 0 ? -1 : 1;
}

/**
 * Lehmer generator (MINSTD, multiplier 48271). Falls back to Math.random when
 * no seed is set, so output is reproducible only once `setSeed` is called.
 */
export function createSeededRandom(initialSeed = null) {
  const MULTIPLIER = 48271;
  const MODULUS = 2147483647;
  const quotient = MODULUS / MULTIPLIER;
  const remainder = MODULUS % MULTIPLIER;
  const scale = 1 / MODULUS;

  let seed = initialSeed;

  return {
    setSeed(nextSeed) {
      seed = nextSeed;
    },
    next() {
      if (!seed) return Math.random();
      // artifact:465 `const t = n * (e % i) - r * (e / i);` — NO truncation on either term, so `seed`
      // stops being an integer after the first draw and this is Lehmer-with-float-drift rather than
      // Schrage's algorithm.
      //
      // PORT ERROR, REVERSED. This read `remainder * Math.floor(seed / quotient)`, which is what
      // Schrage's method requires and what the artifact's own SIBLING generator at 1880 does — `Ar`
      // spells it `e * (i % n | 0) - o * (i / n | 0)`, truncating BOTH terms. That sibling is the
      // corroboration: the author demonstrably knew to truncate and did not do it here, so the
      // un-truncated form is the library's own defect and not damage in the bundle.
      //
      // The floor was not a harmless tidy-up. From seed 1 the two readings agree on the first draw and
      // split on the SECOND (0.0850290144 as written, 0.0850308664 floored), diverging completely by
      // the third (0.4290579137 vs 0.5184543606). Both callers seed with `CONSISTENT_SEED`, so the
      // difference reaches layout output — `clusters()`'s trial trajectory among them, whose member
      // ordering is snapshotted in `suite-graph-analysis.mjs`.
      const next = MULTIPLIER * (seed % quotient) - remainder * (seed / quotient);
      seed = next > 0 ? next : next + MODULUS;
      return seed * scale;
    },
  };
}

/* ---------------------------------------------------------------- strings */

/** True when `filename` ends with `.{extension}` (extensions up to 4 chars). */
/**
 * ⚠️ FAITHFUL TO THE ARTIFACT, BUT EFFECTIVELY ALWAYS FALSE. See GAPS section 5.
 *
 * The slice takes the last **5** characters and compares them against `.${extension}`, which for the
 * only extension ever passed — `'svg'` — is 4 characters. A 5-character string can never equal a
 * 4-character one, so the comparison succeeds only when the whole filename is shorter than 5 and
 * happens to be exactly `'.svg'`:
 *
 *     hasExtension('svg', 'icon.svg')  ->  false   ('n.svg' !== '.svg')
 *     hasExtension('svg', '.svg')      ->  true
 *
 * The offset should be `extension.length + 1` (i.e. 4 for `svg`) rather than a hardcoded 5. Note that
 * 5 *would* be right for a four-letter extension such as `woff`, which suggests the constant was
 * written for one call site and later reused for another.
 *
 * NOT CHANGED. There is no corruption signature here — `5` is an ordinary numeric literal, not a
 * folded one — so this is most likely a defect in the original library rather than damage to the
 * artifact, and the goal is to recover the original. Its one caller is the SVG branch of
 * `invalidImageError`, whose extra `width === 0` check is therefore dead: SVG validity rests on
 * `naturalWidth` alone. Flagged for your decision rather than silently repaired, since fixing it would
 * start rejecting SVGs that the library currently accepts.
 */
export function hasExtension(extension, filename) {
  const name = filename || '';
  return name.slice(Math.max(name.length - 5, 0)) === `.${extension}`;
}

const quoteCache = {};

/** Escapes apostrophes and wraps in quotes when the value contains whitespace. */
export function quoteIfNeeded(value) {
  if (!quoteCache[value]) {
    let quoted = value.includes("'") ? value.replace(/'/g, "\\'") : value;
    if (/\s/.test(quoted)) quoted = `'${quoted}'`;
    quoteCache[value] = quoted;
  }
  return quoteCache[value];
}

/** Compares dotted version strings; shorter versions sort first when equal. */
export function compareVersions(left, right) {
  const leftParts = left.split('.');
  const rightParts = right.split('.');

  for (let index = 0; index < Math.min(leftParts.length, rightParts.length); index++) {
    const difference = parseInt(leftParts[index], 10) - parseInt(rightParts[index], 10);
    if (difference !== 0) return difference;
  }

  return leftParts.length - rightParts.length;
}

/** First user-perceived character, honouring surrogate pairs and combining marks. */
export function firstCharacter(value, graphemes) {
  if (isString(value)) return graphemes.unicodeAwareCharacters(value)[0];
  return String.fromCharCode(value);
}

/* ------------------------------------------------------------------ graph */

/**
 * Kahn's algorithm. `dependenciesOf` returns the ids that must come *after*
 * the item; `idOf` extracts an item's id. Items without an id are dropped.
 *
 * @throws {Error} when the graph contains a cycle.
 */
export function topologicalSort(items, dependenciesOf, idOf = item => item) {
  const nodesById = new Map();

  items.forEach(item => {
    const id = idOf(item);
    if (id) nodesById.set(id, { item, inDegree: 0 });
  });

  items.forEach(item => {
    const id = idOf(item);
    dependenciesOf(item)?.forEach(dependencyId => {
      if (dependencyId !== id && nodesById.has(dependencyId)) {
        nodesById.get(dependencyId).inDegree++;
      }
    });
  });

  const ready = items.filter(item => {
    const id = idOf(item);
    return id && nodesById.get(id).inDegree === 0;
  });

  const sorted = [];
  while (ready.length > 0) {
    const item = ready.shift();
    sorted.push(item);

    dependenciesOf(item)?.forEach(dependencyId => {
      const node = nodesById.get(dependencyId);
      if (node && --node.inDegree === 0) ready.push(node.item);
    });
  }

  if (sorted.length < nodesById.size) throw new Error('Cycle detected');
  return sorted;
}
