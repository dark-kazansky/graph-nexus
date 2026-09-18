/**
 * Persisted suite for `src/deepMerge.js` (8 importers).
 *
 * Small, and every one of its semantics is the *opposite* of what a reader assumes from the name:
 *
 *  - **the target wins.** A key already set is kept, so this is a defaults-filler, not an override merge.
 *    That is why `layoutCommon.js` can write `mergeAll({}, opts, DEFAULTS)` with the defaults last.
 *  - **`undefined` counts as unset**, so an explicit `undefined` from a caller does not block a default.
 *  - **only plain objects recurse.** Arrays, Dates, Maps and class instances are taken whole, by
 *    reference.
 *  - **sources are cloned**, so a later mutation of the source cannot leak into the merged result.
 *  - **a per-call cache** makes a source referenced twice merge once, and makes a cyclic source
 *    terminate rather than recurse forever.
 *
 * Getting any of these backwards is silent: options still arrive, they are just the wrong ones. Cyclic
 * input is the exception — that one hangs.
 *
 * Run: node core-deep-merge.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { mergeAll, cloneIfPlainObject, isPlainObject } from '../src/core/deepMerge.js';

// --- isPlainObject: the predicate the whole module turns on ----------------------------------------
{
  assert.strictEqual(isPlainObject({}), true);
  assert.strictEqual(isPlainObject({ a: 1 }), true);
  assert.strictEqual(isPlainObject(Object.create(null)), true,
    'a null-prototype object still stringifies as [object Object]');

  // Everything that is NOT a plain object, and would be recursed into by a naive typeof check.
  for (const value of [
    null, undefined, 0, 1, '', 'x', true, false, Symbol('s'),
    [], [1, 2], new Date(), new Map(), new Set(), /re/, () => {}, new Error('x'),
  ]) {
    assert.strictEqual(isPlainObject(value), false, `isPlainObject(${String(value)})`);
  }
  // BUT a class instance IS plain by this test, because `Object.prototype.toString` reports
  // `[object Object]` for one. The module comment used to claim otherwise. Pinned, not fixed: no caller
  // passes a class instance, and changing the predicate would change what every caller receives.
  class Widget {
    constructor() { this.a = 1; }

    method() { return 'kept?'; }
  }
  assert.strictEqual(isPlainObject(new Widget()), true,
    'a class instance carries the [object Object] tag');

  // Two of the predicate's three clauses are REDUNDANT, and both are recorded as equivalent mutants
  // rather than chased: `null` has the tag `[object Null]` and a function has `[object Function]`, so
  // the tag check alone already rejects them. The `!!value` and `typeof` clauses are cheap early exits.
  assert.strictEqual(Object.prototype.toString.call(null), '[object Null]');
  assert.strictEqual(Object.prototype.toString.call(() => {}), '[object Function]');
}

// --- the target wins ------------------------------------------------------------------------------
{
  // A DEFAULTS FILLER, not an override merge. This is the single most consequential property here:
  // `mergeAll({}, callerOptions, DEFAULTS)` is correct only because of it.
  assert.deepStrictEqual(mergeAll({}, { a: 1, b: 2 }, { b: 99, c: 3 }), { a: 1, b: 2, c: 3 });
  assert.deepStrictEqual(mergeAll({ a: 'target' }, { a: 'source' }), { a: 'target' });
  // Left to right, so an earlier source wins over a later one.
  assert.deepStrictEqual(mergeAll({}, { a: 'first' }, { a: 'second' }, { a: 'third' }),
    { a: 'first' });
}
{
  // Falsy values COUNT as set -- only `undefined` does not. Anything else here would let a default
  // silently override a caller's explicit `0` or `false`, which is the classic options-merging bug.
  assert.deepStrictEqual(mergeAll({}, { a: 0, b: false, c: '', d: null, e: NaN }, {
    a: 1, b: true, c: 'x', d: 'y', e: 2,
  }), { a: 0, b: false, c: '', d: null, e: NaN });
}
{
  // `undefined` on the target is unset, so a later source fills it.
  assert.deepStrictEqual(mergeAll({ a: undefined }, { a: 'filled' }), { a: 'filled' });
  assert.deepStrictEqual(mergeAll({}, { a: undefined }, { a: 'filled' }), { a: 'filled' },
    'and an explicit undefined from a caller does not block a default');
  // The key still exists after being copied as undefined, which is what makes the check a value test
  // rather than a `in` test.
  const withUndefined = mergeAll({}, { a: undefined });
  assert.ok('a' in withUndefined);
  assert.strictEqual(withUndefined.a, undefined);
}
{
  // `hasOwnProperty` rather than a bare lookup, so an inherited member does not count as set.
  const inherits = Object.create({ a: 'from prototype' });
  const merged = mergeAll(inherits, { a: 'from source' });
  assert.strictEqual(merged.a, 'from source', 'the prototype does not shield the key');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(merged, 'a'), true);
}
{
  // The target is MUTATED and returned, not copied -- callers rely on both.
  const target = { a: 1 };
  assert.strictEqual(mergeAll(target, { b: 2 }), target);
  assert.deepStrictEqual(target, { a: 1, b: 2 });
  // No sources at all is a no-op.
  assert.deepStrictEqual(mergeAll({ a: 1 }), { a: 1 });
}
{
  // A non-plain target or source is ignored rather than throwing, so a caller passing a stray value
  // gets its target back untouched.
  const target = { a: 1 };
  assert.strictEqual(mergeAll(target, null), target);
  assert.strictEqual(mergeAll(target, undefined), target);
  assert.strictEqual(mergeAll(target, 'string'), target);
  assert.strictEqual(mergeAll(target, [1, 2]), target, 'an array source contributes nothing');
  assert.deepStrictEqual(target, { a: 1 });
  assert.strictEqual(mergeAll('not an object', { a: 1 }), 'not an object');
}

// --- recursion: plain objects only ----------------------------------------------------------------
{
  // Nested plain objects merge key by key, with the target still winning at every depth.
  assert.deepStrictEqual(
    mergeAll({ nested: { a: 1 } }, { nested: { a: 99, b: 2 } }),
    { nested: { a: 1, b: 2 } },
  );
  assert.deepStrictEqual(
    mergeAll({}, { deep: { deeper: { a: 1 } } }, { deep: { deeper: { a: 99, b: 2 }, other: 3 } }),
    { deep: { deeper: { a: 1, b: 2 }, other: 3 } },
    'to arbitrary depth',
  );
}
{
  // ARRAYS ARE TAKEN WHOLE. Merging them element-wise is the obvious alternative reading and would
  // produce nonsense for an options array: `[1]` merged into `[1, 2, 3]` would keep three elements.
  const merged = mergeAll({}, { list: [1] }, { list: [1, 2, 3] });
  assert.deepStrictEqual(merged.list, [1], 'the first wins entirely');
  const overArray = mergeAll({ list: [1, 2, 3] }, { list: { 0: 'x' } });
  assert.deepStrictEqual(overArray.list, [1, 2, 3], 'and a plain object cannot merge into an array');
}
{
  // Dates, Maps, Sets, RegExps and Errors likewise -- by reference, not cloned and not merged.
  const date = new Date(0);
  const map = new Map([['k', 'v']]);
  const set = new Set([1]);
  const pattern = /re/;
  const failure = new Error('x');
  const merged = mergeAll({}, {
    date, map, set, pattern, failure,
  });
  assert.strictEqual(merged.date, date, 'the same Date object');
  assert.strictEqual(merged.map, map);
  assert.strictEqual(merged.set, set);
  assert.strictEqual(merged.pattern, pattern);
  assert.strictEqual(merged.failure, failure, 'an Error has its own tag, so it survives whole');
}
{
  // A CLASS INSTANCE does not survive whole, which is the consequence of the predicate above: it is
  // recursed into, copied key by key, and arrives as a plain object with no prototype and no methods.
  // Transcribed as observable behaviour, since it is what the code does and no caller depends on it.
  class Widget {
    constructor() { this.a = 1; }

    method() { return 'kept'; }
  }
  const widget = new Widget();
  const merged = mergeAll({}, { widget });
  assert.notStrictEqual(merged.widget, widget, 'copied, not shared');
  assert.deepStrictEqual(Object.keys(merged.widget), ['a'], 'own data survives');
  assert.strictEqual(merged.widget instanceof Widget, false, 'the prototype does not');
  assert.strictEqual(typeof merged.widget.method, 'undefined', 'so neither do its methods');
}
{
  // A type MISMATCH leaves the target's value alone rather than replacing or merging it.
  assert.deepStrictEqual(mergeAll({ a: { nested: 1 } }, { a: 'scalar' }), { a: { nested: 1 } });
  assert.deepStrictEqual(mergeAll({ a: 'scalar' }, { a: { nested: 1 } }), { a: 'scalar' });
  assert.deepStrictEqual(mergeAll({ a: [1] }, { a: { nested: 1 } }), { a: [1] });
}

// --- sources are cloned, not shared ---------------------------------------------------------------
{
  // The whole point: a merged result must not alias its source, or mutating a defaults object later
  // would reach into every options bag ever built from it.
  const source = { nested: { a: 1 } };
  const merged = mergeAll({}, source);
  assert.notStrictEqual(merged.nested, source.nested, 'a fresh object');
  assert.deepStrictEqual(merged.nested, { a: 1 }, 'with the same content');
  source.nested.a = 'mutated later';
  assert.strictEqual(merged.nested.a, 1, 'and the mutation does not leak in');
}
{
  // Cloning is deep, so a nested-nested object is fresh too.
  const source = { deep: { deeper: { a: 1 } } };
  const merged = mergeAll({}, source);
  assert.notStrictEqual(merged.deep.deeper, source.deep.deeper);
  source.deep.deeper.a = 2;
  assert.strictEqual(merged.deep.deeper.a, 1);
}
{
  // The target's OWN nested object is also replaced rather than mutated when a merge goes one level
  // deeper -- so a caller who kept a reference to what they passed in does not see it change.
  const targetNested = { a: 1 };
  const target = { nested: targetNested };
  const merged = mergeAll(target, { nested: { b: 2 } });
  assert.deepStrictEqual(merged.nested, { a: 1, b: 2 });
  assert.deepStrictEqual(targetNested, { a: 1 }, 'the caller\'s object is untouched');
  assert.notStrictEqual(merged.nested, targetNested);
}
{
  // `cloneIfPlainObject` on its own: a plain object is copied, anything else passes through.
  const plain = { a: { b: 1 } };
  const clone = cloneIfPlainObject(plain);
  assert.notStrictEqual(clone, plain);
  assert.deepStrictEqual(clone, plain);
  assert.notStrictEqual(clone.a, plain.a, 'deeply');
  const array = [1, 2];
  assert.strictEqual(cloneIfPlainObject(array), array, 'an array is not cloned');
  assert.strictEqual(cloneIfPlainObject(null), null);
  assert.strictEqual(cloneIfPlainObject(5), 5);
}

// --- the per-call cache ---------------------------------------------------------------------------
{
  // A source referenced twice is merged ONCE and both places get the same object. That is the cache
  // doing its job, and it is observable as identity.
  const shared = { a: 1 };
  const merged = mergeAll({}, { first: shared, second: shared });
  assert.deepStrictEqual(merged, { first: { a: 1 }, second: { a: 1 } });
  assert.strictEqual(merged.first, merged.second, 'one merge, shared by both keys');
  assert.notStrictEqual(merged.first, shared, 'and still not the source itself');
}
{
  // A CYCLIC source terminates instead of recursing forever. This is the one failure here that is not
  // silent, and the reason the cache exists at all.
  const cyclic = { name: 'root' };
  cyclic.self = cyclic;
  const merged = mergeAll({}, cyclic);
  assert.strictEqual(merged.name, 'root');
  assert.strictEqual(merged.self, merged, 'the cycle is rebuilt against the merged object');
}
{
  // Mutual recursion between two sources terminates too.
  const left = { name: 'left' };
  const right = { name: 'right', left };
  left.right = right;
  const merged = mergeAll({}, left);
  assert.strictEqual(merged.name, 'left');
  assert.strictEqual(merged.right.name, 'right');
  assert.strictEqual(merged.right.left, merged);
}
{
  // The cache is PER CALL, so a source reused across two separate calls is merged afresh each time.
  // Otherwise the second call would receive the first call's merged object, complete with whatever the
  // first call's other sources had added to it.
  const shared = { a: 1 };
  const first = mergeAll({}, { nested: shared });
  const second = mergeAll({}, { nested: shared });
  assert.notStrictEqual(first.nested, second.nested, 'a fresh clone per call');
  first.nested.leaked = true;
  assert.strictEqual(second.nested.leaked, undefined, 'so nothing carries over');
}
{
  // And the cache is cleared even when a call merges nothing, so a later call is not poisoned.
  const shared = { a: 1 };
  mergeAll({}, null);
  const merged = mergeAll({}, { nested: shared });
  assert.deepStrictEqual(merged.nested, { a: 1 });
  assert.notStrictEqual(merged.nested, shared);
  // Note: clearing at the START of the call instead would give the same isolation, and is an equivalent
  // mutant. Clearing at the end is still the better place -- it stops the map holding every source and
  // every merged result alive until whenever the next call happens.
}

// --- key handling ---------------------------------------------------------------------------------
{
  // Only OWN enumerable keys are read from the source, which is what `Object.keys` gives.
  const source = Object.create({ inherited: 'no' });
  source.own = 'yes';
  Object.defineProperty(source, 'hidden', { value: 'no', enumerable: false });
  assert.deepStrictEqual(mergeAll({}, source), { own: 'yes' });
}
{
  // A key named like an Object.prototype member is merged as data, not treated specially.
  const merged = mergeAll({}, { constructor: 'mine', toString: 'also mine' });
  assert.strictEqual(merged.constructor, 'mine');
  assert.strictEqual(merged.toString, 'also mine');
}

console.log('MODULE: all assertions passed');
