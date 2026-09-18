/**
 * Persisted suite for `src/coreUtils.js` — 124 importers of 252 modules, the most-imported module in
 * the tree, and until this file existed it had **no dedicated suite at all**.
 *
 * Nine test files import it. Not one of them owns it. `chart-wiring.mjs` pulls in the real
 * `applyDefaults` because `chartQueryHelpers` is built on top of it; `component-builder.mjs` mentions
 * it only in a comment about load order; `core-collections.mjs`, `label-layout.mjs` and the suites use
 * a helper or two in passing. Every assertion touching this module was written to hold some *other*
 * module in place, so the coverage was incidental in the strict sense: it exercised the code without
 * ever asking what the code does. A dedicated file was created rather than adding to
 * `chart-wiring.mjs`, which is a suite about construction order in `chartWiring.js` and would have
 * become two unrelated suites in one file.
 *
 * The things that decide something, and are therefore what this file is mostly about:
 *
 *  - **id parsing.** `idWithoutSuffix` / `idSuffix` split on the last `\u2704`. Seventeen modules call
 *    the first. The `-1` sentinel, the `+1` offset and the null/undefined-to-null contract are all
 *    load-bearing, and the *empty* suffix (`"a\u2704"`) is the case that separates a `lastIndexOf`
 *    from an `indexOf` in the wrong direction.
 *  - **clone and merge semantics.** `cloneDeep` drops functions, symbols and `undefined` and keeps
 *    `null`; its two named filters do different jobs — `filterUnderscores` *removes* a key while
 *    `dPropFilter` *keeps* it and shares it by reference. `applyDefaults` fills only null and
 *    undefined, so `false` and `0` survive.
 *  - **the artifact's own defects**, pinned rather than repaired: `hasExtension` is effectively always
 *    false for a three-letter extension; `quoteIfNeeded`'s cache is a bare object literal, so
 *    `'constructor'` and `'__proto__'` return values off `Object.prototype`; `maxOf` seeds at 0 and so
 *    cannot report a negative maximum; `deepEqual` is a subset check in one direction only.
 *  - **`createSeededRandom` is not a correct Lehmer generator**, and that is transcribed. See the
 *    block comment on that section — it is the one place in this file where an assertion exists to
 *    hold a *bug* still, because two layout modules depend on the exact stream.
 *
 * `requestFrame` / `cancelFrame` branch on a decision made **once at module load**, so the two
 * branches cannot both be reached by one instance. The suite imports the module twice under different
 * globals (a distinct query string defeats the ESM cache) rather than leaving one branch unmeasured.
 *
 * Run: node tests/core-utils.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

const {
  isString, isFiniteNumber, isNumber, isInteger, alwaysTrue, oneOf, once, isDefined,
  reparentElement, forEachValue, cloneDeep, setsEqual, deepEqual,
  requestFrame, cancelFrame, delay, repeat, throttle,
  callAsync, callSync, toCallback,
  unwrapItems, toArray, filterKnown, applyDefaults, unique, maxOf, sumOf,
  groupConsecutive, groupBy, withDefaults, findLastIndex,
  idWithoutSuffix, idSuffix, toIdLookup, toIdSet, indexById, toIdentityMap, mergeInto,
  interpolate, sign, createSeededRandom,
  hasExtension, quoteIfNeeded, compareVersions, firstCharacter, topologicalSort,
} = await import('../src/chart/coreUtils.js');
const { ID_SUFFIX_SEPARATOR, FRAME_DURATION_MS } = await import('../src/core/constants.js');

const SEP = '\u2704';

/* ================================================================ predicates */
{
  assert.strictEqual(isString('a'), true);
  assert.strictEqual(isString(''), true, 'the empty string is still a string');
  assert.strictEqual(isString(new String('a')), false, 'typeof, not instanceof');
  assert.strictEqual(isString(1), false);
  assert.strictEqual(isString(null), false);

  // isNumber accepts Infinity but not NaN; isFiniteNumber rejects both. Twenty-eight modules use the
  // second and three the first, and they are NOT interchangeable at either end.
  assert.strictEqual(isNumber(NaN), false, 'NaN is excluded by name');
  assert.strictEqual(isNumber(Infinity), true, 'but Infinity is a number');
  assert.strictEqual(isNumber(0), true);
  assert.strictEqual(isNumber('1'), false, 'a numeric string is not');
  assert.strictEqual(isFiniteNumber(Infinity), false);
  assert.strictEqual(isFiniteNumber(NaN), false);
  assert.strictEqual(isFiniteNumber(0), true);
  assert.strictEqual(isFiniteNumber('1'), false, 'Number.isFinite does not coerce');

  assert.strictEqual(isInteger(1), true);
  assert.strictEqual(isInteger(1.5), false);
  assert.strictEqual(isInteger(-0), true);
  assert.strictEqual(isInteger(Infinity), false);

  assert.strictEqual(alwaysTrue(), true);
  assert.strictEqual(alwaysTrue(false), true, 'it ignores its argument, which is why it is the default');
}
{
  // isDefined is a RECONSTRUCTED declaration. Its whole point is that it is narrower than truthiness:
  // it must keep 0, '' and false, or `.map(getByID).filter(isDefined)` would drop real items.
  assert.deepStrictEqual([0, '', false, null, undefined, NaN].filter(isDefined), [0, '', false, NaN]);
}
{
  // `>= 0`, so the value sitting at index 0 must be accepted. An `> 0` mutant loses exactly it.
  assert.strictEqual(oneOf(['a', 'b'], 'a', 'z'), 'a', 'the FIRST allowed value is allowed');
  assert.strictEqual(oneOf(['a', 'b'], 'b', 'z'), 'b');
  assert.strictEqual(oneOf(['a', 'b'], 'c', 'z'), 'z');
  assert.strictEqual(oneOf([], 'a', 'z'), 'z');
  assert.strictEqual(oneOf(['a'], 'A', 'z'), 'z', 'indexOf is case-sensitive');
  // The fallback is returned as-is, not coerced, so a falsy fallback survives.
  assert.strictEqual(oneOf(['a'], 'c', 0), 0);
  assert.strictEqual(oneOf(['a'], 'c', undefined), undefined);
}
{
  // `once` caches the result even when it is undefined, and takes `this` and the args from the FIRST
  // call. Both matter: it is the guard on 104 modules' initialisation.
  const seen = [];
  const wrapped = once(function (...args) { seen.push([this?.tag, ...args]); return undefined; });
  assert.strictEqual(wrapped.call({ tag: 'first' }, 1), undefined);
  assert.strictEqual(wrapped.call({ tag: 'second' }, 2), undefined);
  assert.deepStrictEqual(seen, [['first', 1]], 'called once, with the first call\'s this and args');

  const counted = once(() => seen.length);
  assert.strictEqual(counted(), 1);
  seen.push('x');
  assert.strictEqual(counted(), 1, 'the cached result, not a recomputation');
}

/* ======================================================================= DOM */
{
  const log = [];
  const element = {
    parentNode: { removeChild: (child) => log.push(['removeChild', child === element]) },
  };
  const newParent = { appendChild: (child) => log.push(['appendChild', child === element]) };
  reparentElement(element, newParent, () => log.push(['onMoved']));
  assert.deepStrictEqual(log, [['removeChild', true], ['appendChild', true], ['onMoved']],
    'detached, then attached, then announced -- announcing first would report a move that had not happened');
}
{
  // A falsy element returns before the callback. An orphan element skips only the detach.
  const log = [];
  reparentElement(null, { appendChild: () => log.push('appendChild') }, () => log.push('onMoved'));
  assert.deepStrictEqual(log, [], 'no element means no notification either');

  const orphan = {};
  reparentElement(orphan, { appendChild: () => log.push('appendChild') }, () => log.push('onMoved'));
  assert.deepStrictEqual(log, ['appendChild', 'onMoved']);

  // A missing new parent still detaches and still notifies -- this is how a chart is torn down.
  const log2 = [];
  reparentElement({ parentNode: { removeChild: () => log2.push('removeChild') } }, null,
    () => log2.push('onMoved'));
  assert.deepStrictEqual(log2, ['removeChild', 'onMoved']);
}

/* ================================================================= iteration */
{
  // The array branch is a bare `.forEach(visit)`, so the visitor receives THREE arguments, not the
  // two the object branch gives it. Transcribed, and relied on nowhere -- pinned so it cannot drift.
  const seen = [];
  forEachValue(['a', 'b'], (...args) => seen.push(args));
  assert.deepStrictEqual(seen, [['a', 0, ['a', 'b']], ['b', 1, ['a', 'b']]]);

  const objectSeen = [];
  forEachValue({ x: 1, y: 2 }, (...args) => objectSeen.push(args));
  assert.deepStrictEqual(objectSeen, [[1, 'x'], [2, 'y']],
    'the object branch passes exactly (value, key), in insertion order, and the key is a STRING');
}
{
  // Non-objects are ignored, and that includes strings -- a string is iterable but is not visited.
  const seen = [];
  for (const input of [null, undefined, 'abc', 42, true, () => {}]) {
    forEachValue(input, (...args) => seen.push(args));
  }
  assert.deepStrictEqual(seen, []);

  // Inherited keys are not visited: Object.keys, not for..in.
  const inherited = [];
  forEachValue(Object.create({ base: 1 }), (...args) => inherited.push(args));
  assert.deepStrictEqual(inherited, []);
  const own = [];
  forEachValue(Object.assign(Object.create({ base: 1 }), { own: 2 }), (...a) => own.push(a));
  assert.deepStrictEqual(own, [[2, 'own']]);
}

/* =================================================================== cloning */
{
  const source = {
    number: 1, string: 's', bool: false, nul: null,
    fn() {}, undef: undefined, sym: Symbol.iterator,
    nested: { deep: [1, { deeper: 2 }] },
    when: new Date(1234567890),
  };
  const clone = cloneDeep(source);

  assert.deepStrictEqual(Object.keys(clone),
    ['number', 'string', 'bool', 'nul', 'fn', 'undef', 'sym', 'nested', 'when'],
    'key order is preserved and every key is present');
  // DEFECT, transcribed: a function, a symbol and an undefined clone to `undefined`, but the
  // assignment still happens -- so the KEY survives with an undefined value rather than being
  // dropped. `'fn' in clone` is true, which JSON.stringify hides and `hasOwnProperty` does not.
  assert.deepStrictEqual([clone.fn, clone.undef, clone.sym], [undefined, undefined, undefined]);
  for (const key of ['fn', 'undef', 'sym']) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(clone, key), true,
      `${key} is present as an own property with value undefined`);
  }
  assert.strictEqual(clone.nul, null, 'while null is kept as null');
  assert.strictEqual(clone.bool, false, 'false survives, so this is not a truthiness filter');
  assert.notStrictEqual(clone.nested, source.nested, 'objects are copied');
  assert.notStrictEqual(clone.nested.deep, source.nested.deep, 'arrays too');
  assert.notStrictEqual(clone.nested.deep[1], source.nested.deep[1], 'and recursively');
  assert.deepStrictEqual(clone.nested, { deep: [1, { deeper: 2 }] });
  assert.notStrictEqual(clone.when, source.when, 'a Date is rebuilt');
  assert.strictEqual(clone.when.getTime(), 1234567890, 'from its time value');
  assert.ok(clone.when instanceof Date);
}
{
  // A bare non-object clones to itself; a bare function or symbol clones to undefined.
  assert.strictEqual(cloneDeep(null), null, 'null is null, not undefined -- checked BEFORE typeof');
  assert.strictEqual(cloneDeep(undefined), undefined);
  assert.strictEqual(cloneDeep(0), 0);
  assert.strictEqual(cloneDeep(''), '');
  assert.strictEqual(cloneDeep(false), false);
  assert.strictEqual(cloneDeep(() => {}), undefined);
  assert.strictEqual(cloneDeep(Symbol.iterator), undefined);
  assert.deepStrictEqual(cloneDeep([1, [2]]), [1, [2]]);
  // NaN is a number and so passes the type gate.
  assert.ok(Number.isNaN(cloneDeep(NaN)));
}
{
  // filterUnderscores REMOVES the key. dPropFilter is passed as the recursion filter, so `d` is KEPT
  // and shared by reference -- the two named filters are not interchangeable and the difference is
  // the whole reason there are two.
  const data = { big: [1, 2, 3] };
  const source = { keep: 1, _private: 2, d: data, nested: { _also: 3, fine: 4 } };

  const filtered = cloneDeep(source, cloneDeep.filterUnderscores);
  assert.deepStrictEqual(Object.keys(filtered), ['keep', 'd', 'nested']);
  assert.deepStrictEqual(Object.keys(filtered.nested), ['fine'],
    'and it applies at every depth, because it is passed down');

  const shared = cloneDeep(source, alwaysTrue, cloneDeep.dPropFilter);
  assert.strictEqual(shared.d, data, 'd is present and is the SAME object -- user data is not walked');
  assert.notStrictEqual(shared.nested, source.nested, 'while everything else still is');

  assert.strictEqual(cloneDeep.filterUnderscores('_a'), false);
  assert.strictEqual(cloneDeep.filterUnderscores('a_'), true, 'only the FIRST character counts');
  assert.strictEqual(cloneDeep.filterUnderscores('_'), false);
  assert.strictEqual(cloneDeep.filterUnderscores(''), true, 'charAt(0) of "" is "", not "_"');
  assert.strictEqual(cloneDeep.filterUnderscores('a'), true);
  assert.strictEqual(cloneDeep.dPropFilter('d'), false);
  assert.strictEqual(cloneDeep.dPropFilter('dd'), true, 'an exact match, not a prefix');
}
{
  // The recursion filter is asked about ARRAY INDICES too, as numbers. An index it declines is
  // shared by reference rather than copied.
  const inner = { v: 1 };
  const asked = [];
  const clone = cloneDeep([inner, inner], alwaysTrue, (key) => { asked.push(key); return key !== 1; });
  assert.deepStrictEqual(asked, [0, 'v', 1],
    'array indices arrive as NUMBERS while object keys arrive as strings, and the same filter serves '
    + 'both levels -- index 0 recursed and its own key was then asked about');
  assert.notStrictEqual(clone[0], inner, 'index 0 was cloned');
  assert.strictEqual(clone[1], inner, 'index 1 was shared');
}

/* ================================================================ comparison */
{
  assert.strictEqual(setsEqual(new Set(), new Set()), true);
  assert.strictEqual(setsEqual(new Set([1]), new Set()), false);
  assert.strictEqual(setsEqual(new Set(), new Set([1])), false);
  assert.strictEqual(setsEqual(new Set([1, 2]), new Set([2, 1])), true, 'order is irrelevant');
  assert.strictEqual(setsEqual(new Set([1, 2]), new Set([1, 3])), false,
    'same size, different members -- the size check alone is not enough');
  assert.strictEqual(setsEqual(new Set([1]), new Set(['1'])), false, 'Set.has is strict');
}
{
  // DEFECT, transcribed: for two plain objects only the RIGHT operand's keys are compared, so this is
  // a subset test in one direction. `deepEqual(a, b)` and `deepEqual(b, a)` are different questions.
  assert.strictEqual(deepEqual({ a: 1, b: 2 }, { a: 1 }), true, 'extra keys on the LEFT are ignored');
  assert.strictEqual(deepEqual({ a: 1 }, { a: 1, b: 2 }), false, 'extra keys on the RIGHT are not');
  assert.strictEqual(deepEqual({}, {}), true);

  assert.strictEqual(deepEqual(NaN, NaN), true, 'two NaNs are equal here, unlike ===');
  assert.strictEqual(deepEqual(NaN, 1), false);
  assert.strictEqual(deepEqual(0, -0), true, 'but signed zeroes are not distinguished');
  assert.strictEqual(deepEqual(1, '1'), false, 'no coercion');
  assert.strictEqual(deepEqual(undefined, undefined), true);
  assert.strictEqual(deepEqual(undefined, null), false);
  assert.strictEqual(deepEqual(null, null), true);

  assert.strictEqual(deepEqual([1, 2], [1, 2]), true);
  assert.strictEqual(deepEqual([1, 2], [1, 2, 3]), false, 'arrays DO compare by length, both ways');
  assert.strictEqual(deepEqual([1, 2, 3], [1, 2]), false);
  assert.strictEqual(deepEqual([1, [2]], [1, [2]]), true, 'recursively');
  assert.strictEqual(deepEqual([1], { 0: 1 }), false, 'an array is not a plain object');

  assert.strictEqual(deepEqual(new Date(5), new Date(5)), true, 'Dates compare by time');
  assert.strictEqual(deepEqual(new Date(5), new Date(6)), false);
  assert.strictEqual(deepEqual(new Date(5), 5), false, 'and not against their time value');
  assert.strictEqual(deepEqual({ when: new Date(5) }, { when: new Date(5) }), true);
}

/* ==================================================================== timing */
{
  // The setTimeout branch. Node defines no requestAnimationFrame, so the module loaded above took it.
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const log = [];
  globalThis.setTimeout = (fn, ms) => { log.push(['setTimeout', ms]); return 'HANDLE'; };
  globalThis.clearTimeout = (handle) => log.push(['clearTimeout', handle]);
  try {
    assert.strictEqual(requestFrame(() => {}), 'HANDLE');
    cancelFrame('H2');
    assert.deepStrictEqual(log, [['setTimeout', FRAME_DURATION_MS], ['clearTimeout', 'H2']]);
    assert.strictEqual(FRAME_DURATION_MS, 1000 / 60, 'the fallback frame duration is ~60fps');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
}
{
  // The requestAnimationFrame branch. `supportsAnimationFrame` is decided ONCE at module load, so a
  // second instance under a different global is the only way to reach it.
  const log = [];
  globalThis.requestAnimationFrame = (fn) => { log.push(['raf', typeof fn]); return 'RAF_HANDLE'; };
  globalThis.cancelAnimationFrame = (handle) => log.push(['caf', handle]);
  try {
    const raf = await import('../src/chart/coreUtils.js?withRaf');
    assert.strictEqual(raf.requestFrame(() => {}), 'RAF_HANDLE',
      'the handle comes from requestAnimationFrame, not setTimeout');
    raf.cancelFrame('RAF_HANDLE');
    assert.deepStrictEqual(log, [['raf', 'function'], ['caf', 'RAF_HANDLE']]);
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
}
{
  // `delay` defaults its interval to 0 and returns null for a non-function; `repeat` has NO default
  // and returns undefined. The asymmetry is real and both sentinels are checked by callers.
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const log = [];
  globalThis.setTimeout = (fn, ms) => { log.push(['setTimeout', ms]); return 'T'; };
  globalThis.setInterval = (fn, ms) => { log.push(['setInterval', ms]); return 'I'; };
  try {
    assert.strictEqual(delay(() => {}), 'T');
    assert.strictEqual(delay(() => {}, undefined), 'T', 'an explicit undefined also defaults');
    assert.strictEqual(delay(() => {}, 7), 'T');
    assert.strictEqual(delay(null), null, 'a non-function is null, not undefined');
    assert.strictEqual(delay(undefined, 7), null);
    assert.strictEqual(repeat(() => {}, 9), 'I');
    assert.strictEqual(repeat(null, 9), undefined, 'while repeat returns undefined');
    assert.strictEqual(repeat(() => {}), 'I');
    assert.deepStrictEqual(log, [
      ['setTimeout', 0], ['setTimeout', 0], ['setTimeout', 7],
      ['setInterval', 9], ['setInterval', undefined],
    ], 'delay defaults to 0; repeat forwards undefined unchanged');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
  }
}
{
  // Leading-edge throttle. The first call fires SYNCHRONOUSLY; calls inside the window are coalesced
  // into one trailing call carrying the LATEST arguments; and the trailing timer is armed for the
  // remainder of the window, not the whole of it.
  const realSetTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  const log = [];
  let clock = 1000;
  let armed = null;
  Date.now = () => clock;
  globalThis.setTimeout = (fn, ms) => { log.push(['armed', ms]); armed = fn; return 'T'; };
  try {
    const throttled = throttle((...args) => log.push(['fired', ...args]), 100);

    throttled('a');
    assert.deepStrictEqual(log, [['fired', 'a']], 'the first call fires immediately, before any timer');

    clock = 1030;
    throttled('b');
    clock = 1040;
    throttled('c');
    assert.deepStrictEqual(log, [['fired', 'a'], ['armed', 70]],
      'ONE timer for the two suppressed calls, armed for the 70ms left of the window');

    clock = 1100;
    armed();
    assert.deepStrictEqual(log, [['fired', 'a'], ['armed', 70], ['fired', 'c']],
      'and it fires with the LATEST arguments, not the ones that armed it');

    // The window is measured from the trailing fire, so an immediately following call is suppressed
    // again -- `>= intervalMs` on the elapsed time, so exactly one interval later it fires.
    clock = 1150;
    throttled('d');
    assert.deepStrictEqual(log.at(-1), ['armed', 50]);
    clock = 1200;
    armed();
    assert.deepStrictEqual(log.at(-1), ['fired', 'd']);
    clock = 1300;
    throttled('e');
    assert.deepStrictEqual(log.at(-1), ['fired', 'e'],
      'exactly intervalMs later fires directly -- the comparison is >=, not >');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
}

{
  // The `!lastInvokedAt` half of the leading-edge test is not redundant with the elapsed-time half.
  // Before the first invocation `lastInvokedAt` is 0, so `now - lastInvokedAt` is the absolute clock —
  // which only looks large because the epoch is large. With a clock BELOW the interval, dropping the
  // `!lastInvokedAt` guard suppresses the very first call, and the throttle never fires at all.
  const realSetTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  const log = [];
  Date.now = () => 40;
  globalThis.setTimeout = (fn, ms) => { log.push(['armed', ms]); return 'T'; };
  try {
    throttle((...args) => log.push(['fired', ...args]), 100)('a');
    assert.deepStrictEqual(log, [['fired', 'a']],
      'the FIRST call always fires, whatever the clock reads');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
}

/* ================================================================= callbacks */
{
  const log = [];
  callSync((v) => log.push(['sync', v]), 'V');
  callSync(null, 'V');
  callSync(undefined);
  callSync('not a function', 'V');
  assert.deepStrictEqual(log, [['sync', 'V']], 'exactly one argument, and non-functions are ignored');
}
{
  // callAsync goes through `delay`, so it is a macrotask and the value is captured at call time.
  const log = [];
  let value = 'before';
  callAsync((v) => log.push(['async', v, value]), value);
  callAsync(null, 'V');
  assert.deepStrictEqual(log, [], 'nothing has run yet -- this is the point of it');
  value = 'after';
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepStrictEqual(log, [['async', 'before', 'after']],
    'the argument was bound at call time; the closure sees the later world');
}
{
  const log = [];
  toCallback(() => 'RESULT', (...args) => log.push(args));
  const boom = new Error('boom');
  toCallback(() => { throw boom; }, (...args) => log.push(args));
  assert.deepStrictEqual(log, [[null, 'RESULT'], [boom]],
    'success is (null, result); failure is (error) with NO second argument');
  assert.strictEqual(log[1].length, 1, 'and the arity difference is observable');
}
{
  // DEFECT, transcribed: the try wraps the CALLBACK as well as `produce`, so a callback that throws on
  // the success path is re-entered on the error path with its own error -- and because the second call
  // does not throw, toCallback returns normally and the caller is told the operation FAILED.
  const seen = [];
  const thrown = new Error('from the callback');
  toCallback(() => 'R', (error, result) => {
    seen.push([error, result]);
    if (seen.length === 1) throw thrown;
  });
  assert.deepStrictEqual(seen, [[null, 'R'], [thrown, undefined]],
    'two calls: the success, then the same callback again carrying its own error');
  assert.strictEqual(seen[1][0], thrown);
}

/* =============================================================== collections */
{
  assert.deepStrictEqual(unwrapItems({ items: [1, 2] }), [1, 2]);
  assert.deepStrictEqual(unwrapItems({ items: [] }), [], 'an empty array is truthy, so it unwraps');
  assert.deepStrictEqual(unwrapItems({ items: null }), { items: null },
    'but a falsy items returns the WRAPPER, because the guard is truthiness -- transcribed');
  assert.deepStrictEqual(unwrapItems({ items: 0 }), { items: 0 });
  assert.strictEqual(unwrapItems({ items: 'x' }), 'x', 'and it is not required to be an array');
  assert.deepStrictEqual(unwrapItems({ a: 1 }), { a: 1 });
  assert.deepStrictEqual(unwrapItems([{ items: [9] }]), [{ items: [9] }],
    'an array is never unwrapped, even when its first element looks like a wrapper');
  // An array that carries its OWN `items` property is the case the Array.isArray guard exists for:
  // without it the guard's other two conjuncts are satisfied and the property would be returned.
  const arrayWithItems = [1, 2];
  arrayWithItems.items = ['WRONG'];
  assert.strictEqual(unwrapItems(arrayWithItems), arrayWithItems,
    'the array itself, not its items property');
  assert.strictEqual(unwrapItems(null), null, 'null passes through rather than throwing');
  assert.strictEqual(unwrapItems('items'), 'items');
  assert.strictEqual(unwrapItems(7), 7);
}
{
  const array = [1];
  assert.strictEqual(toArray(array), array, 'an array is returned AS IS, not copied');
  assert.deepStrictEqual(toArray('a'), ['a']);
  assert.deepStrictEqual(toArray(null), [null], 'null is wrapped, not dropped');
  assert.deepStrictEqual(toArray(undefined), [undefined]);
  assert.deepStrictEqual(toArray(0), [0]);
}
{
  assert.deepStrictEqual(filterKnown(['a', 'b', 'c'], { a: 1, c: 1 }), ['a', 'c'],
    'order follows the ids, not the lookup');
  assert.deepStrictEqual(filterKnown('a', { a: 1 }), ['a'], 'a bare id is accepted');
  assert.deepStrictEqual(filterKnown('a', { a: 0 }), [],
    'the lookup is tested for TRUTH, so a 0 value drops the id');
  assert.deepStrictEqual(filterKnown(['a', 'a'], { a: 1 }), ['a', 'a'], 'duplicates are kept');
  assert.deepStrictEqual(filterKnown([], {}), []);
}
{
  // Only null and undefined are filled. false, 0 and '' are usable values and survive.
  assert.deepStrictEqual(applyDefaults({ a: false, b: 0, c: '', d: null, e: undefined }, {
    a: 'D', b: 'D', c: 'D', d: 'D', e: 'D', f: 'D',
  }), { a: false, b: 0, c: '', d: 'D', e: 'D', f: 'D' });

  // A string short-circuits and is returned unchanged -- not cloned into an object of characters.
  assert.strictEqual(applyDefaults('text', { a: 1 }), 'text');
  assert.strictEqual(applyDefaults('', { a: 1 }), '', 'including the empty string');

  // Undefined/null input becomes a fresh object of the defaults.
  assert.deepStrictEqual(applyDefaults(undefined, { a: 1 }), { a: 1 });
  assert.deepStrictEqual(applyDefaults(null, { a: 1 }), { a: 1 });

  // It CLONES: the caller's object is not written to, and nested values are not shared.
  const nested = { deep: 1 };
  const input = { nested };
  const result = applyDefaults(input, { added: 2 });
  assert.deepStrictEqual(input, { nested }, 'the input is untouched');
  assert.strictEqual('added' in input, false);
  assert.notStrictEqual(result.nested, nested, 'and the nested value is a copy');
  // The default VALUE, though, is installed by reference.
  const defaultObject = { shared: true };
  assert.strictEqual(applyDefaults({}, { k: defaultObject }).k, defaultObject);
}
{
  assert.deepStrictEqual(unique([3, 1, 3, 1, 2]), [3, 1, 2], 'first occurrence wins, order preserved');
  assert.deepStrictEqual(unique([]), []);
  assert.deepStrictEqual(unique([NaN, NaN]), [NaN], 'Set collapses NaN');
  assert.deepStrictEqual(unique([0, -0]), [0], 'and signed zeroes');
  assert.deepStrictEqual(unique([1, '1']), [1, '1'], 'but not across types');
  const object = {};
  assert.strictEqual(unique([object, object]).length, 1);
}
{
  // maxOf seeds its reduce at 0, so it is really `max(0, ...)`. An all-negative input reports 0.
  assert.strictEqual(maxOf([3, 7, 5]), 7);
  assert.strictEqual(maxOf([-5, -3]), 0, 'DEFECT, transcribed: the 0 seed is a floor, not an identity');
  assert.strictEqual(maxOf([]), 0);
  assert.strictEqual(maxOf([{ n: 4 }, { n: 9 }], (e) => e.n), 9, 'with an accessor');
  assert.strictEqual(maxOf([1, 2, 3]), 3, 'the default accessor is identity, not a length or an index');

  assert.strictEqual(sumOf([1, 2, 3]), 6);
  assert.strictEqual(sumOf([]), 0);
  assert.strictEqual(sumOf([-5, -3]), -8, 'sumOf, unlike maxOf, has no floor');
  assert.strictEqual(sumOf([{ n: 4 }, { n: 9 }], (e) => e.n), 13);
  assert.strictEqual(sumOf(['a', 'b']), '0ab', 'DEFECT, transcribed: the 0 seed concatenates strings');
}
{
  // Runs are ADJACENT only, so a value that matches an earlier run starts a new one.
  const adjacent = (a, b) => Math.abs(a - b) === 1;
  assert.deepStrictEqual(groupConsecutive([1, 2, 5, 6, 1], adjacent), [[1, 2], [5, 6], [1]]);
  assert.deepStrictEqual(groupConsecutive([], adjacent), []);
  assert.deepStrictEqual(groupConsecutive([9], adjacent), [[9]]);
  // The predicate is asked about the LAST member of the current run, not the run's first.
  const asked = [];
  groupConsecutive([1, 2, 3], (a, b) => { asked.push([a, b]); return true; });
  assert.deepStrictEqual(asked, [[1, 2], [2, 3]]);
  assert.deepStrictEqual(groupConsecutive([1, 2, 3], () => false), [[1], [2], [3]]);
  assert.deepStrictEqual(groupConsecutive([1, 2, 3], () => true), [[1, 2, 3]]);
}
{
  assert.deepStrictEqual(groupBy([1, 2, 3, 4], (n) => (n % 2 ? 'odd' : 'even')),
    { odd: [1, 3], even: [2, 4] }, 'within a group, input order is kept');
  assert.deepStrictEqual(groupBy([], () => 'k'), {});
  assert.deepStrictEqual(Object.keys(groupBy(['b', 'a'], (s) => s)), ['b', 'a'],
    'and the groups appear in first-seen order');
  assert.deepStrictEqual(groupBy([1], () => undefined), { undefined: [1] },
    'the key is stringified by property assignment');
}
{
  // Overrides win over the default, and a key present only in the overrides is still added.
  assert.deepStrictEqual(withDefaults(['a', 'b'], { b: 2, c: 3 }, 0), { a: 0, b: 2, c: 3 });
  assert.deepStrictEqual(Object.keys(withDefaults(['a', 'b'], { c: 3 }, 0)), ['a', 'b', 'c'],
    'the keys come first, in order, then the extra overrides');
  assert.deepStrictEqual(withDefaults(['a'], { a: undefined }, 0), { a: undefined },
    'an explicit undefined override REPLACES the default -- spread does not skip it');
  assert.deepStrictEqual(withDefaults([], { a: 1 }, 0), { a: 1 });
  assert.deepStrictEqual(withDefaults(['a'], undefined, 5), { a: 5 });
  const shared = {};
  const built = withDefaults(['a', 'b'], {}, shared);
  assert.strictEqual(built.a, built.b, 'the default value is installed by reference at every key');
}
{
  // Walks from the END, so with two matches it reports the later index.
  assert.strictEqual(findLastIndex([1, 2, 1], (n) => n === 1), 2);
  assert.strictEqual(findLastIndex([1, 2, 3], (n) => n === 1), 0, 'index 0 is reachable');
  assert.strictEqual(findLastIndex([1, 2, 3], (n) => n === 3), 2, 'and so is the last index');
  assert.strictEqual(findLastIndex([1, 2, 3], () => false), -1);
  assert.strictEqual(findLastIndex([], () => true), -1);
  const asked = [];
  findLastIndex([1, 2, 3], (n) => { asked.push(n); return false; });
  assert.deepStrictEqual(asked, [3, 2, 1], 'and it really does walk backwards');
}

/* ======================================================================= ids */
{
  assert.strictEqual(ID_SUFFIX_SEPARATOR, SEP, 'U+2704, the separator every id split depends on');

  assert.strictEqual(idWithoutSuffix(`node1${SEP}glyph`), 'node1');
  assert.strictEqual(idSuffix(`node1${SEP}glyph`), 'glyph');

  assert.strictEqual(idWithoutSuffix('node1'), 'node1', 'no separator returns the whole id');
  assert.strictEqual(idSuffix('node1'), null, 'and a null suffix, not an empty string');

  // The EMPTY suffix. This is what separates lastIndexOf from a mis-signed offset.
  assert.strictEqual(idWithoutSuffix(`node1${SEP}`), 'node1');
  assert.strictEqual(idSuffix(`node1${SEP}`), '', 'the +1 offset makes it "", which is not null');

  // A separator at position 0.
  assert.strictEqual(idWithoutSuffix(`${SEP}glyph`), '');
  assert.strictEqual(idSuffix(`${SEP}glyph`), 'glyph');

  // Two separators: the LAST one wins, both ways.
  assert.strictEqual(idWithoutSuffix(`a${SEP}b${SEP}c`), `a${SEP}b`);
  assert.strictEqual(idSuffix(`a${SEP}b${SEP}c`), 'c');

  // Null and undefined are the null contract; every other falsy value is stringified.
  assert.strictEqual(idWithoutSuffix(null), null);
  assert.strictEqual(idWithoutSuffix(undefined), null);
  assert.strictEqual(idSuffix(null), null);
  assert.strictEqual(idSuffix(undefined), null);
  assert.strictEqual(idWithoutSuffix(0), '0', 'a numeric id becomes a STRING');
  assert.strictEqual(idWithoutSuffix(''), '');
  assert.strictEqual(idWithoutSuffix(false), 'false');
  assert.strictEqual(idSuffix(0), null);
}
{
  assert.deepStrictEqual(toIdLookup([`a${SEP}g`, 'b']), { a: true, b: true },
    'the suffix is stripped before the key is written');
  assert.deepStrictEqual(toIdLookup(`a${SEP}g`), { a: true }, 'a bare id is accepted');
  assert.deepStrictEqual(toIdLookup([]), {});
  assert.deepStrictEqual(toIdLookup([`a${SEP}g`, `a${SEP}h`]), { a: true },
    'two sub-ids of one item collapse to one key');
  assert.deepStrictEqual(toIdLookup([null]), { null: true },
    'and a null id becomes the STRING "null", because idWithoutSuffix returned null');

  const set = toIdSet([`a${SEP}g`, 'b', `a${SEP}h`]);
  assert.ok(set instanceof Set);
  assert.deepStrictEqual([...set], ['a', 'b'], 'same stripping, insertion order preserved');
  assert.deepStrictEqual([...toIdSet('b')], ['b']);
  assert.deepStrictEqual([...toIdSet([null])], [null], 'the Set keeps the null itself, unstringified');
}
{
  const a = { id: 'a', n: 1 };
  const b = { id: 'b' };
  const shadow = { id: 'a', n: 2 };
  const index = indexById([a, b, shadow]);
  assert.strictEqual(index.a, shadow, 'the LAST item with an id wins');
  assert.strictEqual(index.b, b);
  assert.deepStrictEqual(Object.keys(index), ['a', 'b']);
  assert.deepStrictEqual(indexById([]), {});
  // The FULL id is the key -- indexById does NOT strip the suffix, unlike toIdLookup.
  assert.deepStrictEqual(Object.keys(indexById([{ id: `a${SEP}g` }])), [`a${SEP}g`]);

  assert.deepStrictEqual(toIdentityMap(['a', 'b']), { a: 'a', b: 'b' });
  assert.deepStrictEqual(toIdentityMap([]), {});
  // The value is the original, so a number stays a number under a stringified key.
  assert.deepStrictEqual(Object.keys(toIdentityMap([1])), ['1']);
  assert.strictEqual(toIdentityMap([1])[1], 1);
}
{
  const target = { a: 1, b: 2 };
  const returned = mergeInto(target, { b: 9, c: 3 });
  assert.strictEqual(returned, target, 'the SAME target, mutated in place');
  assert.deepStrictEqual(target, { a: 1, b: 9, c: 3 });

  // No target: the source comes back untouched, which is the seam chartWiring relies on.
  const source = { x: 1 };
  assert.strictEqual(mergeInto(null, source), source);
  assert.strictEqual(mergeInto(undefined, source), source);
  assert.strictEqual(mergeInto(0, source), source, 'the guard is falsiness, not null-ness');

  // It is a SHALLOW copy, and undefined values are copied over rather than skipped.
  const nested = { deep: 1 };
  const shallow = mergeInto({}, { nested, gone: undefined });
  assert.strictEqual(shallow.nested, nested);
  assert.strictEqual('gone' in shallow, true);
  assert.strictEqual(shallow.gone, undefined);
  // An array source merges by index, because forEachValue's array branch is used.
  assert.deepStrictEqual(mergeInto({}, ['x', 'y']), { 0: 'x', 1: 'y' });
}

/* =================================================================== numbers */
{
  assert.strictEqual(interpolate(5, 0, 10, 0, 100), 50);
  assert.strictEqual(interpolate(0, 0, 10, 20, 40), 20, 'the low end maps to the low end');
  assert.strictEqual(interpolate(10, 0, 10, 20, 40), 40, 'and the high end to the high end');
  assert.strictEqual(interpolate(15, 0, 10, 0, 100), 150, 'unclamped by default');
  assert.strictEqual(interpolate(-5, 0, 10, 0, 100), -50);
  // A zero-width SOURCE range collapses to toLow -- not toHigh, and not NaN.
  assert.strictEqual(interpolate(5, 3, 3, 20, 40), 20);
  assert.strictEqual(interpolate(5, 3, 3, 40, 20), 40);
  // A descending source range still works, and a descending TARGET range inverts.
  assert.strictEqual(interpolate(5, 10, 0, 0, 100), 50);
  assert.strictEqual(interpolate(2, 0, 10, 100, 0), 80);
}
{
  // Clamping uses min/max of the TARGET pair, so it works with an inverted target range too.
  assert.strictEqual(interpolate(15, 0, 10, 0, 100, true), 100);
  assert.strictEqual(interpolate(-5, 0, 10, 0, 100, true), 0);
  assert.strictEqual(interpolate(5, 0, 10, 0, 100, true), 50, 'and leaves the interior alone');
  assert.strictEqual(interpolate(20, 0, 10, 100, 0, true), 0, 'inverted target: the floor is toHigh');
  assert.strictEqual(interpolate(-5, 0, 10, 100, 0, true), 100, 'and the ceiling is toLow');
  assert.strictEqual(interpolate(15, 0, 10, 0, 100, false), 150, 'an explicit false does not clamp');
}
{
  assert.strictEqual(sign(0), 0, 'zero is zero, not 1');
  assert.strictEqual(sign(-0), 0, 'and so is negative zero');
  assert.strictEqual(sign(5), 1);
  assert.strictEqual(sign(-5), -1);
  assert.strictEqual(sign(0.0001), 1, 'it is a sign, not a rounding');
  assert.strictEqual(sign(-Infinity), -1);
  assert.strictEqual(sign(NaN), 1, 'DEFECT, transcribed: NaN is neither 0 nor < 0, so it reports 1');
}

/* ------------------------------------------------- createSeededRandom
 * ⚠️ THE RECONSTRUCTION DISAGREES WITH THE ARTIFACT HERE, AND IT IS NOT REPAIRED. See the report.
 *
 * artifact:460  `const n = 48271, o = 2147483647, i = o / n, r = o % n, s = 1 / o;`
 * artifact:465  `const t = n * (e % i) - r * (e / i);`
 *
 * The artifact truncates NEITHER term, and `i` is `o / n` = 44488.19..., a fraction — so the whole
 * recurrence runs in floating point. `coreUtils.js` writes the second term as
 * `remainder * Math.floor(seed / quotient)`, supplying a truncation line 465 does not have. The
 * correctly written sibling is `random.js:createSeededGenerator` (artifact:1878-1883), which hardcodes
 * the integer quotient 44488 and puts `| 0` on BOTH terms — so the author knew the truncation was
 * needed where they wanted it, and its absence here is a defect of the original library rather than
 * damage to the bundle.
 *
 * The divergence is observable: from seed 1 the two readings agree on the first two draws and split on
 * the third, 0.5184543606 as ported against 0.4290579137 as written. Both callers —
 * `clusters.js:131` and `layoutDispatcher.js:172` — seed with CONSISTENT_SEED (900736044081) and use
 * the stream to choose communities and nodes, so this changes real layout output.
 *
 * The repair was made, and then reverted, because `tests/suite-graph-analysis.mjs:1022` snapshots the
 * seeded community trajectory produced by the FLOORED reading and that file is outside this wave's
 * edit scope. What follows therefore pins the reconstruction as it currently stands, so that the
 * repair — when someone who may touch that suite makes it — surfaces as two deliberate failures here
 * rather than a silent drift.
 */
{
  const generator = createSeededRandom();
  const unseeded = [generator.next(), generator.next()];
  assert.notStrictEqual(unseeded[0], unseeded[1], 'with no seed it is Math.random, so not reproducible');
  assert.ok(unseeded.every((v) => v >= 0 && v < 1));

  // Seed 0 is FALSY, so it never reaches the Lehmer branch -- a caller passing a missing option gets
  // Math.random, not a constant stream. Same for null.
  generator.setSeed(0);
  const zeroSeeded = [generator.next(), generator.next()];
  assert.notStrictEqual(zeroSeeded[0], zeroSeeded[1], 'seed 0 falls through to Math.random');
  // And the draws are Math.random draws, so strictly below 1. Reaching the Lehmer branch with seed 0
  // gives `48271 * 0 - remainder * 0` = 0, which wraps to MODULUS and returns exactly 1.
  assert.ok(zeroSeeded.every((v) => v >= 0 && v < 1), 'strictly below 1, so not the wrapped 0 state');
  generator.setSeed(null);
  const nullSeeded = [generator.next(), generator.next()];
  assert.notStrictEqual(nullSeeded[0], nullSeeded[1]);
  assert.ok(nullSeeded.every((v) => v >= 0 && v < 1));

  // THE EXACT STREAM FOR SEED 1, which is now the ARTIFACT's stream. This block originally pinned
  // `[0.000022477936010098986, 0.08503086636077191, 0.5184543605536186, 0.2708275634675997]`, the
  // trajectory of a port that had added `Math.floor` to the second term of artifact:465. That floor is
  // what Schrage's algorithm requires, and the artifact does not have it; its sibling generator at 1880
  // truncates BOTH terms (`e * (i % n | 0) - o * (i / n | 0)`), which is how we know the omission is
  // the library's own defect rather than damage in the bundle. The port has been reversed to match, on
  // the same grounds as the `textureAtlas` reversal: a reconstruction that silently improves on the
  // artifact disagrees with the library while looking more correct, which is the worst case.
  //
  // The two readings differ from the FIRST draw and completely by the third, so this is a real
  // behavioural pin, not a formatting one.
  generator.setSeed(1);
  assert.deepStrictEqual(
    [generator.next(), generator.next(), generator.next(), generator.next()],
    [0.00002247790043241037, 0.08502901440499216, 0.42905791372160623, 0.021772156471324727],
    'the exact stream for seed 1 -- fails if the multiplier, modulus, quotient, remainder or scale moves',
  );
  // Named so that re-introducing the floor is findable from the failure and not only from the comment.
  assert.notStrictEqual(0.42905791372160623, 0.5184543605536186,
    'flooring seed/quotient, as Schrage requires and artifact:465 does not, gives 0.5184543605536186');
  // The seed stops being an integer after one draw. That is the whole consequence of the missing
  // truncation, and it is the cheapest assertion that distinguishes the two readings structurally
  // rather than by a magic number.
  generator.setSeed(1);
  generator.next();
  const afterOne = generator.next();
  assert.ok(!Number.isInteger(afterOne / (1 / 2147483647)),
    'Lehmer-with-float-drift: the internal seed is fractional, so scale*seed is not a whole multiple');

  // THE WRAP TEST'S BOUNDARY IS EQUIVALENT, and this is the argument so nobody re-derives it.
  // `seed = next > 0 ? next : next + MODULUS` differs from `>= 0` only when `next` is exactly 0, where
  // `>` stores MODULUS and `>=` stores 0 — and a stored 0 makes every later draw fall through to
  // `Math.random()`, so it would be loudly observable IF it were reachable. It is not.
  //
  // `seed` is confined to (0, MODULUS] by the wrap, and on the band `floor(seed / quotient) === k` the
  // expression is linear: `next = seed * (MULTIPLIER - remainder/quotient) - MULTIPLIER*quotient*k`.
  // The slope is 48270.9235974955, never zero, so each band has at most ONE root, at
  // `seed = MULTIPLIER*quotient*k / slope`. Enumerating all 48,272 bands that fit in the range and
  // evaluating the real double arithmetic at each root gives exactly one exact zero: k = 0, seed = 0 —
  // which `if (!seed)` intercepts before the arithmetic runs. So no reachable seed produces `next === 0`
  // and the two spellings cannot be distinguished. Mutant `SEED-wrap-gte`, equivalent by enumeration.

  // setSeed resets: the same seed replays the same stream on the same instance.
  generator.setSeed(1);
  assert.strictEqual(generator.next(), 0.00002247790043241037);

  // The constructor seed is honoured without any setSeed call. CONSISTENT_SEED -- the value both
  // callers actually use -- is far out of range, and the generator does not reduce it, so the first
  // two draws land OUTSIDE [0, 1) and one of them is negative. Every caller multiplies the draw by an
  // array length and floors it, so those two draws index out of bounds.
  assert.deepStrictEqual(
    (() => { const g = createSeededRandom(900736044081); return [g.next(), g.next(), g.next()]; })(),
    [-30.885264081650377, 1.7772261824770934, 0.3492698203835057],
    'DEFECT, transcribed: with CONSISTENT_SEED the first two draws are not in [0, 1)',
  );

  // THE STATE IS NEVER AN INTEGER, from the very first step. That is the direct consequence of
  // artifact:465 truncating neither term, and it is what separates this generator from Schrage's
  // algorithm rather than merely from a tidier spelling of it. A Lehmer generator is defined over the
  // integers mod 2^31-1; this one drifts in floating point and its period is not the 2^31-2 the
  // constants were chosen to give.
  //
  // Both numbers below moved when the port's added `Math.floor` was reversed out. Before the reversal
  // the first state was exactly 48271 and only the second was fractional, which is why the original
  // comment here described the drift as starting at step two.
  const single = createSeededRandom(1);
  const MODULUS = 2147483647;
  assert.strictEqual(single.next() * MODULUS, 48270.9235974955,
    'the FIRST state already drifts: Schrage, and the floored port, would both give exactly 48271');
  assert.strictEqual(single.next() * MODULUS, 182598417.95524812,
    'and so does the second -- Schrage would give the integer 182605793, as random.js does');
}

/* =================================================================== strings */
{
  // hasExtension slices the last FIVE characters against a FOUR-character `.svg`, so for the only
  // extension ever passed it can only match when the whole filename is exactly '.svg'.
  assert.strictEqual(hasExtension('svg', 'icon.svg'), false,
    'DEFECT, transcribed: a real svg filename does NOT have the svg extension');
  assert.strictEqual(hasExtension('svg', '.svg'), true, 'only the degenerate 4-character name matches');
  assert.strictEqual(hasExtension('svg', 'a.svg'), false);
  // The hardcoded 5 IS right for a four-letter extension, which is the clue to where it came from.
  assert.strictEqual(hasExtension('woff', 'icon.woff'), true);
  assert.strictEqual(hasExtension('woff', 'a.woff'), true, 'at any length, because 5 is its right offset');
  assert.strictEqual(hasExtension('woff', 'woff'), false);
  // The Math.max(…, 0) guard keeps a short name from slicing negatively.
  assert.strictEqual(hasExtension('svg', 'ab'), false);
  assert.strictEqual(hasExtension('svg', ''), false, 'a falsy filename becomes empty, not a throw');
  assert.strictEqual(hasExtension('svg', undefined), false);
  assert.strictEqual(hasExtension('svg', null), false);
}
{
  assert.strictEqual(quoteIfNeeded('Arial'), 'Arial', 'no whitespace, no quotes');
  assert.strictEqual(quoteIfNeeded('Times New Roman'), "'Times New Roman'");
  assert.strictEqual(quoteIfNeeded("Al's"), "Al\\'s", 'an apostrophe is escaped but does not add quotes');
  assert.strictEqual(quoteIfNeeded("Al's Font"), "'Al\\'s Font'", 'escape first, then wrap');
  assert.strictEqual(quoteIfNeeded("a'b'c"), "a\\'b\\'c", 'every apostrophe, not just the first');
  assert.strictEqual(quoteIfNeeded('a\tb'), "'a\tb'", 'a tab counts as whitespace');
  assert.strictEqual(quoteIfNeeded('a b'), "'a b'");
  // Repeated calls are served from the cache and must agree.
  assert.strictEqual(quoteIfNeeded('Times New Roman'), "'Times New Roman'");
  assert.strictEqual(quoteIfNeeded("Al's Font"), "'Al\\'s Font'",
    'the cache stores the FINISHED value, so a hit is not re-escaped into "\\\\\'"');
}
{
  // DEFECT, transcribed: the cache is a bare `{}` and is probed with `!quoteCache[value]`, so a name
  // that collides with Object.prototype short-circuits and the PROTOTYPE MEMBER is returned.
  assert.strictEqual(quoteIfNeeded('constructor'), Object,
    'quoteIfNeeded("constructor") returns the Object constructor, not a string');
  assert.strictEqual(typeof quoteIfNeeded('__proto__'), 'object',
    'and "__proto__" returns Object.prototype');
  assert.strictEqual(typeof quoteIfNeeded('toString'), 'function');
  assert.strictEqual(typeof quoteIfNeeded('hasOwnProperty'), 'function');
}
{
  // Numeric, not lexical: 10 is greater than 9. Snapshotted rather than asserted by sign, because a
  // sign test cannot see the radix -- parseInt(…, 16) also makes '10' the larger, just by 7 not 1.
  assert.strictEqual(compareVersions('1.10.0', '1.9.0'), 1);
  assert.strictEqual(compareVersions('1.9.0', '1.10.0'), -1);
  assert.strictEqual(compareVersions('0.11.0', '0.9.0'), 2, 'the exact difference, base 10');
  assert.strictEqual(compareVersions('1.2.3', '1.2.3'), 0);
  assert.strictEqual(compareVersions('2.0.0', '1.0.0'), 1, 'the difference itself is returned');
  assert.strictEqual(compareVersions('1.0.0', '3.0.0'), -2);
  // Shorter sorts first only when the shared prefix is equal.
  assert.strictEqual(compareVersions('1.2', '1.2.0'), -1);
  assert.strictEqual(compareVersions('1.2.0', '1.2'), 1);
  assert.strictEqual(compareVersions('1.3', '1.2.0'), 1, 'but a later prefix still wins over length');
  assert.strictEqual(compareVersions('1', '1'), 0);
  // The comparison stops at the first difference, so trailing junk is not reached.
  assert.strictEqual(compareVersions('2.x', '1.y'), 1);
  assert.ok(Number.isNaN(compareVersions('x', 'y')), 'and an unparseable first part gives NaN');
}
{
  const graphemes = {
    asked: [],
    unicodeAwareCharacters(value) { this.asked.push(value); return [...value]; },
  };
  assert.strictEqual(firstCharacter('abc', graphemes), 'a');
  assert.deepStrictEqual(graphemes.asked, ['abc'], 'the WHOLE string is handed to the splitter');
  assert.strictEqual(firstCharacter('', graphemes), undefined, 'an empty string has no first character');
  // A number is a code point and does NOT go through the splitter.
  assert.strictEqual(firstCharacter(65, graphemes), 'A');
  assert.strictEqual(firstCharacter(0x2704, graphemes), SEP);
  assert.deepStrictEqual(graphemes.asked, ['abc', ''], 'the splitter was not asked about the number');
}

/* ===================================================================== graph */
{
  // `dependenciesOf` returns ids that must come AFTER the item, so an in-degree is counted on the
  // DEPENDENCY, and `a -> b` means a is emitted first.
  const items = [{ id: 'c', after: [] }, { id: 'a', after: ['b'] }, { id: 'b', after: ['c'] }];
  const sorted = topologicalSort(items, (i) => i.after, (i) => i.id);
  assert.deepStrictEqual(sorted.map((i) => i.id), ['a', 'b', 'c']);
}
{
  // A dependency on an id that is not in the set is ignored rather than throwing.
  const items = [{ id: 'a', after: ['missing'] }];
  assert.deepStrictEqual(topologicalSort(items, (i) => i.after, (i) => i.id).map((i) => i.id), ['a']);
  // A SELF dependency is ignored, and is the difference between a working sort and a false cycle.
  const selfish = [{ id: 'a', after: ['a'] }];
  assert.deepStrictEqual(topologicalSort(selfish, (i) => i.after, (i) => i.id).map((i) => i.id), ['a']);
  // A missing dependency list is tolerated.
  assert.deepStrictEqual(
    topologicalSort([{ id: 'a' }], (i) => i.after, (i) => i.id).map((i) => i.id), ['a']);
}
{
  assert.throws(() => topologicalSort(
    [{ id: 'a', after: ['b'] }, { id: 'b', after: ['a'] }], (i) => i.after, (i) => i.id,
  ), /Cycle detected/);
  // A cycle among only SOME items still throws, because the count is against the whole node map.
  assert.throws(() => topologicalSort(
    [{ id: 'x', after: [] }, { id: 'a', after: ['b'] }, { id: 'b', after: ['a'] }],
    (i) => i.after, (i) => i.id,
  ), /Cycle detected/);
}
{
  // Items without an id are DROPPED from the result, not carried through.
  const items = [{ id: 'a', after: [] }, { after: [] }, { id: '', after: [] }];
  assert.deepStrictEqual(topologicalSort(items, (i) => i.after, (i) => i.id).map((i) => i.id), ['a'],
    'an empty-string id is falsy and so is dropped too');
  // The default idOf is the item itself, so strings sort directly.
  const edges = { b: ['a'], a: [] };
  assert.deepStrictEqual(topologicalSort(['a', 'b'], (s) => edges[s]), ['b', 'a']);
  assert.deepStrictEqual(topologicalSort([], () => []), []);
}
{
  // Ready items are taken FIFO, so among independent items the input order survives -- this is what
  // makes the sort stable, and a LIFO `pop()` would reverse it.
  const items = [{ id: 'p' }, { id: 'q' }, { id: 'r' }];
  assert.deepStrictEqual(topologicalSort(items, () => [], (i) => i.id).map((i) => i.id),
    ['p', 'q', 'r']);
  // Two dependents of one dependency: the dependency is released only once its count reaches zero.
  const shared = [
    { id: 'dep', after: [] }, { id: 'x', after: ['dep'] }, { id: 'y', after: ['dep'] },
  ];
  assert.deepStrictEqual(topologicalSort(shared, (i) => i.after, (i) => i.id).map((i) => i.id),
    ['x', 'y', 'dep'], 'dep comes last, after BOTH dependents');
}

console.log('core-utils: all assertions passed');
