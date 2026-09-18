/**
 * Persisted suite for `src/arrayOps.js` (14 importers) and `src/lazyIterators.js` (18 importers).
 *
 * Both modules exist for the same reason — the layout inner loops — and both pay for speed with
 * conventions that are dangerous if forgotten:
 *
 *  - **`arrayOps` mutates in place and does not truncate.** `removeInPlace` returns a count and leaves
 *    stale elements past the end of the kept run; `applyPermutation` scribbles on its permutation array
 *    as it goes.
 *  - **`lazyIterators` reuses one result object, and sometimes one buffer, per iterator.** A result must
 *    be read before `next()` is called again. `pairs` goes further and reuses the pair array itself, so
 *    draining it without copying gives you the last pair N times.
 *
 * Those are exactly the behaviours a well-meaning refactor "fixes", so they are pinned as behaviour
 * rather than described in a comment. Two functions here are also **reconstructions** whose declarations
 * were lost from the artifact — `ascending` and `linspace`/`from` — and their chosen semantics are pinned
 * so a later correction is a visible test change rather than a silent one.
 *
 * Run: node core-collections.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  ascending, fill, swap, fillSequential, lowerBound, applyPermutation, removeInPlace, findSortedRun,
} from '../src/core/arrayOps.js';
import {
  DONE, empty, single, fromRange, linspace, fromArray, from, map, filter, take, flatMap, pairs,
  withSize, forEach, reduce, drainToArray, last, first, iterators,
} from '../src/core/lazyIterators.js';

const drain = iterator => drainToArray(iterator);

/* =============================================================== arrayOps */

// --- ascending: a "comes before" test, not a comparator -------------------------------------------
{
  // RECONSTRUCTED. It is used as `compare(element, target)` and its result is read as a boolean, so it
  // returns true/false rather than a negative/zero/positive number. A three-way comparator here would
  // break `lowerBound`, because `-1` and `1` are both truthy.
  assert.strictEqual(ascending(1, 2), true);
  assert.strictEqual(ascending(2, 1), false);
  assert.strictEqual(ascending(1, 1), false, 'strict: equal is NOT "comes before"');
  assert.strictEqual(typeof ascending(1, 2), 'boolean');
}

// --- fill / swap / fillSequential ------------------------------------------------------------------
{
  const array = [1, 2, 3];
  assert.strictEqual(fill(array, 'x'), undefined, 'in place, so nothing is returned');
  assert.deepStrictEqual(array, ['x', 'x', 'x']);
  const empty = [];
  fill(empty, 1);
  assert.deepStrictEqual(empty, [], 'and an empty array is untouched, not extended');
}
{
  const array = ['a', 'b', 'c'];
  swap(array, 0, 2);
  assert.deepStrictEqual(array, ['c', 'b', 'a']);
  swap(array, 1, 1);
  assert.deepStrictEqual(array, ['c', 'b', 'a'], 'swapping an index with itself is a no-op');
}
{
  // Returns the array as well as filling it, so it can be used as an expression.
  const array = new Array(4);
  assert.strictEqual(fillSequential(array), array, 'the same array, not a copy');
  assert.deepStrictEqual(array, [0, 1, 2, 3], 'zero-based by default');
  assert.deepStrictEqual(fillSequential(new Array(3), 5), [5, 6, 7], 'and offset by `start`');
  assert.deepStrictEqual(fillSequential(new Array(2), -1), [-1, 0], 'including a negative start');
  assert.deepStrictEqual(fillSequential([]), []);
}

// --- lowerBound -----------------------------------------------------------------------------------
{
  const sorted = [1, 3, 5, 7, 9];
  // LEFTMOST insertion point: for a value already present, the index of that value, not after it.
  assert.strictEqual(lowerBound(sorted, 5), 2);
  assert.strictEqual(lowerBound(sorted, 1), 0, 'before the first');
  assert.strictEqual(lowerBound(sorted, 0), 0, 'below everything');
  assert.strictEqual(lowerBound(sorted, 2), 1, 'between two entries');
  assert.strictEqual(lowerBound(sorted, 10), 5, 'above everything is the length, a valid insert point');
  assert.strictEqual(lowerBound([], 1), 0, 'an empty range is index 0');
}
{
  // Duplicates: the LEFT edge of the run, which is what makes it a stable insertion point.
  assert.strictEqual(lowerBound([1, 5, 5, 5, 9], 5), 1);
}
{
  // The range arguments restrict the search, and the result is still an absolute index.
  const sorted = [1, 3, 5, 7, 9];
  assert.strictEqual(lowerBound(sorted, 5, undefined, 2, 2), 2, 'searching [5, 7] finds 5 at 2');
  assert.strictEqual(lowerBound(sorted, 6, undefined, 2, 2), 3);
  assert.strictEqual(lowerBound(sorted, 100, undefined, 1, 2), 3,
    'clamped to the END of the range, not the array');
  assert.strictEqual(lowerBound(sorted, 0, undefined, 3, 2), 3,
    'and to the start of the range, not zero');
  // An offset with NO length defaults to "the rest of the array from the offset", so the search cannot
  // run past the end. Dropping the `- offset` would read undefined elements.
  assert.strictEqual(lowerBound(sorted, 6, undefined, 2), 3);
  assert.strictEqual(lowerBound(sorted, 100, undefined, 2), 5, 'the end of the array, exactly');
  assert.strictEqual(lowerBound(sorted, 100, undefined, 4), 5);
  // The bound has to hold for a predicate written as a NEGATION too. `!(element >= target)` is a common
  // way to spell "comes before", and it answers *true* for the `undefined` past the end of the array —
  // so a default length that ignored the offset would march the result beyond the array.
  const negated = (element, target) => !(element >= target);
  assert.strictEqual(lowerBound(sorted, 100, negated, 2), 5, 'still the array length, not past it');
  assert.strictEqual(lowerBound(sorted, 100, negated, 2, 3), 5, 'agreeing with the explicit length');
}
{
  // A custom predicate lets it search a DESCENDING array, which is the reason the parameter exists.
  const descending = [9, 7, 5, 3, 1];
  assert.strictEqual(lowerBound(descending, 6, (element, target) => element > target), 2);
  // Or search by a key rather than by the element.
  const records = [{ at: 1 }, { at: 4 }, { at: 9 }];
  assert.strictEqual(lowerBound(records, 5, (element, target) => element.at < target), 2);
  // Note: the choice of pivot inside the remaining range is a performance decision, not a behavioural
  // one -- halving by `>> 2` instead of `>> 1` gives the same answers, more slowly. Recorded as an
  // equivalent mutant rather than chased with a fixture that cannot exist.
}

// --- applyPermutation -----------------------------------------------------------------------------
{
  // GATHER semantics: afterwards `array[i] === original[permutation[i]]`. The other reading -- pushing
  // element i to position permutation[i] -- gives a different result for any non-involution, which is
  // why the fixture below is a 3-cycle rather than a pair swap.
  const array = ['a', 'b', 'c'];
  const permutation = [2, 0, 1];
  applyPermutation(array, permutation);
  assert.deepStrictEqual(array, ['c', 'a', 'b'], 'each slot pulls FROM permutation[i]');
}
{
  const array = ['a', 'b', 'c', 'd'];
  applyPermutation(array, [1, 0, 3, 2]);
  assert.deepStrictEqual(array, ['b', 'a', 'd', 'c'], 'two independent 2-cycles');
  // Note: `swap` is symmetric, so transposing its two index arguments is an equivalent mutant. No
  // fixture can separate them; the gather-vs-scatter distinction above is the one that matters.
}
{
  const array = ['a', 'b', 'c'];
  applyPermutation(array, [0, 1, 2]);
  assert.deepStrictEqual(array, ['a', 'b', 'c'], 'the identity permutation moves nothing');
}
{
  // The permutation is used as scratch space -- visited entries are bitwise-complemented -- but it is
  // RESTORED by the time the call returns. Callers reuse these arrays, so that matters.
  const permutation = [2, 0, 1];
  applyPermutation(['a', 'b', 'c'], permutation);
  assert.deepStrictEqual(permutation, [2, 0, 1], 'left as it was found');
  assert.ok(permutation.every(index => index >= 0),
    'and no complemented markers survive, which would make a second call nonsense');
}
{
  // A single fixed point in an otherwise-cycled array.
  const array = ['a', 'b', 'c', 'd'];
  applyPermutation(array, [0, 2, 3, 1]);
  assert.deepStrictEqual(array, ['a', 'c', 'd', 'b']);
}

// --- removeInPlace --------------------------------------------------------------------------------
{
  // A KEEP predicate, not a remove one -- inverting it is the obvious mistake and the fixture is
  // asymmetric so it cannot pass either way.
  const array = [1, 2, 3, 4, 5];
  const removed = removeInPlace(array, value => value % 2 === 1);
  assert.strictEqual(removed, 2, 'two even numbers went');
  assert.deepStrictEqual(array.slice(0, array.length - removed), [1, 3, 5],
    'and the odd ones are compacted to the front, in order');
  // NOT truncated: the tail is stale and the caller is expected to shorten the array itself.
  assert.strictEqual(array.length, 5, 'the length is unchanged');
  assert.deepStrictEqual(array, [1, 3, 5, 4, 5], 'the tail still holds leftovers');
}
{
  const keepAll = [1, 2, 3];
  assert.strictEqual(removeInPlace(keepAll, () => true), 0);
  assert.deepStrictEqual(keepAll, [1, 2, 3], 'keeping everything rewrites each slot with itself');

  const removeAll = [1, 2, 3];
  assert.strictEqual(removeInPlace(removeAll, () => false), 3);
  assert.strictEqual(removeAll.length - 3, 0, 'nothing is kept, so the kept run is empty');
}
{
  // The predicate gets the index as well as the element.
  const array = ['a', 'b', 'c'];
  const seen = [];
  removeInPlace(array, (element, index) => { seen.push([element, index]); return index > 0; });
  assert.deepStrictEqual(seen, [['a', 0], ['b', 1], ['c', 2]],
    'called once per element, with the ORIGINAL index');
  assert.deepStrictEqual(array.slice(0, 2), ['b', 'c']);
}
{
  assert.strictEqual(removeInPlace([], () => true), 0);
}

// --- findSortedRun --------------------------------------------------------------------------------
{
  // Half-open [start, end).
  assert.deepStrictEqual(findSortedRun([1, 2, 3], (a, b) => a < b), [0, 3]);
  assert.deepStrictEqual(findSortedRun([3, 1, 2, 4], (a, b) => a < b), [1, 4],
    'the run need not start at the beginning');
  assert.strictEqual(findSortedRun([3, 2, 1], (a, b) => a < b), null,
    'no run of two or more is null, not an empty range');
  assert.strictEqual(findSortedRun([1], (a, b) => a < b), null, 'a single element is not a run');
  assert.strictEqual(findSortedRun([], (a, b) => a < b), null);
}
{
  // `from` skips a prefix, and the result is still absolute.
  assert.deepStrictEqual(findSortedRun([1, 2, 3], (a, b) => a < b, 1), [1, 3]);
  assert.strictEqual(findSortedRun([1, 2, 3], (a, b) => a < b, 2), null, 'nothing left to pair with');
}
{
  // TRANSCRIBED QUIRK, and the reason this function is named `findSortedRun` rather than
  // `findAscendingRun`: every element is compared against the FIRST one, not against its predecessor.
  // So [1, 3, 2] counts as a run of three even though 3 > 2. Pinned, because "fixing" it to compare
  // consecutive pairs would change what every caller receives.
  assert.deepStrictEqual(findSortedRun([1, 3, 2], (a, b) => a < b), [0, 3]);
  assert.deepStrictEqual(findSortedRun([2, 1, 3], (a, b) => a < b), [1, 3],
    'and a run starting at 1, since 2 is not less than 1');
  // A predicate that accepts anything -- a legitimate "group everything" caller -- must still stop at
  // the end of the array rather than walking one past it and returning an out-of-bounds range.
  assert.deepStrictEqual(findSortedRun([1, 2, 3], () => true), [0, 3]);
}

/* ========================================================== lazyIterators */

// --- the protocol ---------------------------------------------------------------------------------
{
  assert.ok(Object.isFrozen(DONE), 'the shared terminal result must not be mutable');
  assert.deepStrictEqual({ ...DONE }, { value: null, done: true });
}
{
  assert.deepStrictEqual(drain(empty()), []);
  assert.strictEqual(empty().size, 0);
  assert.strictEqual(empty().next(), DONE, 'the shared DONE, not a fresh object');
}
{
  const iterator = single(7);
  assert.strictEqual(iterator.size, 1);
  assert.deepStrictEqual(iterator.next(), { value: 7, done: false });
  assert.strictEqual(iterator.next(), DONE, 'exhausted after one');
  assert.strictEqual(iterator.next(), DONE, 'and it stays exhausted');
}

// --- fromRange ------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(fromRange(0, 3)), [0, 1, 2], 'end-EXCLUSIVE');
  assert.strictEqual(fromRange(0, 3).size, 3);
  assert.deepStrictEqual(drain(fromRange(0, 5, 2)), [0, 2, 4], 'a step skips');
  assert.deepStrictEqual(drain(fromRange(3, 0, -1)), [3, 2, 1], 'a negative step counts down');
  assert.strictEqual(fromRange(3, 0, -1).size, 3, 'and the size is still positive');
  assert.deepStrictEqual(drain(fromRange(0, 0)), [], 'an empty range yields nothing');
  assert.deepStrictEqual(drain(fromRange(0, -3)), [],
    'a descending range with a positive step yields nothing rather than looping');
}

// --- linspace: RECONSTRUCTED --------------------------------------------------------------------
{
  // Inclusive of both ends, `count` values. The declaration was lost; these are the semantics chosen,
  // pinned so a later correction is visible.
  assert.deepStrictEqual(drain(linspace(0, 1, 5)), [0, 0.25, 0.5, 0.75, 1]);
  assert.strictEqual(linspace(0, 1, 5).size, 5);
  assert.deepStrictEqual(drain(linspace(5, 10, 1)), [5], 'one value is the start');
  assert.deepStrictEqual(drain(linspace(0, 1, 0)), [], 'and a count of zero is empty');
  assert.strictEqual(linspace(0, 1, 0).size, 0);
  assert.deepStrictEqual(drain(linspace(0, 1, -3)), []);
  // Note: narrowing the guard to `count < 0` is an equivalent mutant -- a count of 0 falls through to a
  // loop that reports done on its first step and a size of 0, so it is empty either way.
  // The last value is EXACTLY `stop`, because it is special-cased rather than computed from the step.
  // The fixture has to be one where the arithmetic genuinely misses: 0.1 to 1 in four steps accumulates
  // to 0.9999999999999999, so a caller using the last value as a boundary would fall just short of it.
  const four = drain(linspace(0.1, 1, 4));
  assert.strictEqual(four[3], 1, 'exactly 1, not 0.9999999999999999');
  assert.strictEqual(0.1 + ((1 - 0.1) / 3) * 3, 0.9999999999999999,
    'confirming the fixture is one where the computed value would be wrong');
  // Intermediate values are still computed from the index rather than accumulated, so error does not
  // compound along the sequence.
  assert.deepStrictEqual(drain(linspace(0, 1, 5)), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepStrictEqual(drain(linspace(10, 0, 3)), [10, 5, 0], 'descending works too');
}

// --- fromArray and from -------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(fromArray([1, 2, 3])), [1, 2, 3]);
  assert.strictEqual(fromArray([1, 2, 3]).size, 3);
  assert.deepStrictEqual(drain(fromArray([1, 2, 3], (value, index) => `${value}:${index}`)),
    ['1:0', '2:1', '3:2'], 'the transform gets the index');
  assert.deepStrictEqual(drain(fromArray([])), []);
}
{
  // RECONSTRUCTED adapter. Each branch is separately pinned, since the original is unknown.
  assert.deepStrictEqual(drain(from(null)), [], 'null and undefined are empty, not a single null');
  assert.deepStrictEqual(drain(from(undefined)), []);
  assert.deepStrictEqual(drain(from([1, 2])), [1, 2], 'an array');
  assert.deepStrictEqual(drain(from(new Set([1, 2]))), [1, 2], 'any JS iterable');
  assert.deepStrictEqual(drain(from('ab')), ['a', 'b'], 'including a string');
  assert.deepStrictEqual(drain(from(42)), [42], 'and anything else is a single value');

  // One of ours passes straight through, UNWRAPPED, when there is no transform -- so `from` is free to
  // call on something that may already be an iterator.
  const existing = fromArray([1]);
  assert.strictEqual(from(existing), existing);
  // With a transform it is wrapped instead.
  assert.notStrictEqual(from(fromArray([1]), value => value), existing);
  assert.deepStrictEqual(drain(from(fromArray([1, 2]), value => value * 10)), [10, 20]);
  assert.deepStrictEqual(drain(from(42, (value, index) => [value, index])), [[42, 0]]);
}

// --- map ------------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(map(fromArray([1, 2, 3]), value => value * 2)), [2, 4, 6]);
  assert.deepStrictEqual(drain(map(fromArray(['a', 'b']), (value, index) => `${value}${index}`)),
    ['a0', 'b1'], 'the index counts mapped elements');
  // The size hint is forwarded when the source has one, and is 0 -- not absent -- when it does not.
  assert.strictEqual(map(fromArray([1, 2, 3]), value => value).size, 3);
  assert.strictEqual(map(filter(fromArray([1]), () => true), value => value).size, 0,
    'a filter has no size, so the map reports 0 rather than undefined');
}

// --- filter ---------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(filter(fromArray([1, 2, 3, 4]), value => value % 2 === 0)), [2, 4]);
  assert.deepStrictEqual(drain(filter(fromArray([1, 2]), () => false)), [],
    'rejecting everything terminates rather than looping forever');
  assert.strictEqual('size' in filter(fromArray([1]), () => true), false,
    'no size hint at all: the count cannot be known without running the predicate');
}

// --- take -----------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(take(fromArray([1, 2, 3]), 2)), [1, 2]);
  assert.deepStrictEqual(drain(take(fromArray([1, 2, 3]), 0)), [], 'zero is the empty iterator');
  assert.deepStrictEqual(drain(take(fromArray([1]), 5)), [1],
    'asking for more than there is stops at the end');
  assert.deepStrictEqual(drain(take(fromArray([1, 2, 3]), 3)), [1, 2, 3], 'exactly the count');
  // Note: spelling the counter as `--remaining >= 0` instead of `remaining-- > 0` is an equivalent
  // mutant -- both yield exactly `count` elements.
  assert.strictEqual(take(fromArray([1]), 0).size, 0);
}

// --- flatMap --------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(drain(flatMap(fromArray([1, 2]), value => fromArray([value, value * 10]))),
    [1, 10, 2, 20]);
  // An inner iterator that yields nothing must not terminate the outer one -- that is what the `while`
  // is for, and it is the easiest thing here to get wrong.
  assert.deepStrictEqual(
    drain(flatMap(fromArray([1, 2, 3]), value => (value === 2 ? empty() : single(value)))),
    [1, 3],
  );
  assert.deepStrictEqual(drain(flatMap(fromArray([1, 2]), () => empty())), [],
    'and all-empty inners terminate');
  assert.deepStrictEqual(drain(flatMap(fromArray(['a', 'b']), (value, index) => single(`${value}${index}`))),
    ['a0', 'b1'], 'the index counts OUTER elements');
  assert.deepStrictEqual(drain(flatMap(empty(), () => single(1))), []);
}

// --- pairs ----------------------------------------------------------------------------------------
{
  // Copy on read, because the buffer is reused.
  assert.deepStrictEqual(drainToArray(pairs(fromArray([1, 2, 3, 4])), pair => [...pair]),
    [[1, 2], [3, 4]]);
  assert.deepStrictEqual(drainToArray(pairs(fromArray([1, 2, 3])), pair => [...pair]), [[1, 2]],
    'a trailing odd element is dropped');
  assert.strictEqual(pairs(fromArray([1, 2, 3, 4, 5])).size, 2, 'the size hint floors');
  assert.deepStrictEqual(drainToArray(pairs(empty()), pair => [...pair]), []);
}
{
  // THE HAZARD, pinned deliberately: draining without copying yields the same array twice, holding the
  // LAST pair. Anyone who changes `pairs` to allocate per step will see this test fail, which is the
  // conversation worth having rather than a silent performance regression.
  const drained = drain(pairs(fromArray([1, 2, 3, 4])));
  assert.strictEqual(drained[0], drained[1], 'the very same array object');
  assert.deepStrictEqual(drained[0], [3, 4], 'holding the last pair read');
}
{
  // A caller can supply the buffer, which is how a hot loop avoids even that one allocation.
  const buffer = [null, null];
  const iterator = pairs(fromArray([1, 2]), buffer);
  iterator.next();
  assert.deepStrictEqual(buffer, [1, 2], 'written through to the caller\'s array');
}

// --- withSize -------------------------------------------------------------------------------------
{
  const sized = withSize(fromArray([1, 2]), 99);
  assert.strictEqual(sized.size, 99, 'the hint is overridden');
  assert.deepStrictEqual(drain(sized), [1, 2], 'and the sequence is untouched');
}

// --- consumers ------------------------------------------------------------------------------------
{
  const seen = [];
  forEach(fromArray(['a', 'b']), (value, index) => seen.push(`${value}${index}`));
  assert.deepStrictEqual(seen, ['a0', 'b1']);
  const none = [];
  forEach(empty(), value => none.push(value));
  assert.deepStrictEqual(none, []);
}
{
  assert.strictEqual(reduce(fromArray([1, 2, 3]), (total, value) => total + value, 0), 6);
  assert.strictEqual(reduce(fromArray([1, 2, 3]), (total, value, index) => total + value * 10 ** index, 0),
    321, 'the index is passed');
  assert.strictEqual(reduce(empty(), (total, value) => total + value, 'initial'), 'initial',
    'an empty source returns the initial value');
}
{
  assert.deepStrictEqual(drainToArray(fromArray([1, 2])), [1, 2]);
  assert.deepStrictEqual(drainToArray(fromArray([1, 2]), value => value * 2), [2, 4],
    'a function second argument is a transform');
  assert.deepStrictEqual(drainToArray(fromArray(['a', 'b']), (value, index) => `${value}${index}`),
    ['a0', 'b1'], 'and it receives the index as well');
  const target = [0];
  assert.strictEqual(drainToArray(fromArray([1]), target), target,
    'a non-function second argument is the target, and it is appended to');
  assert.deepStrictEqual(target, [0, 1]);
  const mappedTarget = [0];
  drainToArray(fromArray([1]), value => value * 2, mappedTarget);
  assert.deepStrictEqual(mappedTarget, [0, 2], 'and a third argument is the target for the mapped form');
}
{
  assert.strictEqual(last(fromArray([1, 2, 3]), 'fallback'), 3);
  assert.strictEqual(last(empty(), 'fallback'), 'fallback');
  assert.strictEqual(first(fromArray([1, 2]), 'fallback'), 1);
  assert.strictEqual(first(empty(), 'fallback'), 'fallback');
  // `first` consumes exactly one step, so the source can be used afterwards.
  const iterator = fromArray([1, 2, 3]);
  assert.strictEqual(first(iterator, null), 1);
  assert.deepStrictEqual(drain(iterator), [2, 3], 'the rest is still there');
}

// --- the namespace --------------------------------------------------------------------------------
{
  assert.strictEqual(Object.getPrototypeOf(iterators), null,
    'a null prototype, so a key like `constructor` cannot collide');
  assert.strictEqual(iterators.toArray, drainToArray,
    'the namespace keeps the artifact\'s `toArray` key, which the module renames to avoid coreUtils');
  for (const name of ['empty', 'single', 'map', 'forEach', 'take', 'flatMap', 'reduce', 'filter',
    'fromRange', 'linspace', 'from', 'fromArray', 'pairs', 'last', 'first', 'withSize']) {
    assert.strictEqual(typeof iterators[name], 'function', `iterators.${name}`);
  }
  assert.strictEqual(Object.keys(iterators).length, 17);
}

console.log('MODULE: all assertions passed');
