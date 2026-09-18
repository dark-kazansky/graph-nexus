/**
 * Persisted suite for `src/propertyBags.js` (6 importers).
 *
 * Two things dominate this module, and both are the sort of thing a reader would "clean up".
 *
 * **1. `DefaultIdMapping` is lazy, and its laziness leaks into its semantics.** While every pair is the
 * identity it allocates nothing and `fwd`/`bwd` stay `null`; `lookupOrIdentity` then returns its argument
 * unchanged. The moment a pair actually permutes, tables are seeded with the identity covering everything
 * seen so far and filled from there. The consequence is that **a table-backed mapping and an identity
 * mapping answer differently at the edges** -- `get(-1)` is `-1` on an identity mapping and `undefined` on a
 * table-backed one. Every such divergence is pinned below, because they are invisible until the day a graph
 * is loaded with a remap.
 *
 * **2. `defineLazyProperty` treats `undefined` as "no value" twice over**, once when deciding whether the
 * key is already present and once when deciding whether the cache is populated. So a pre-existing
 * `undefined` is overwritten while a pre-existing `null` is not, and a factory returning `undefined` is
 * re-invoked on **every** access and never caches. Both are locked, with call counts, since a
 * `!== undefined` to `in`-check "fix" would change behaviour in three places at once.
 *
 * Every expectation here was read off a probe of the real module first, not derived from what the code looks
 * like it should do. The seeding arithmetic in `fromIdPairs` in particular (`id < maxId`, a `break` that does
 * not advance the iterator, and a second loop with no initialiser that resumes on the same pair) is far
 * easier to get wrong on paper than to observe.
 *
 * Run: node core-property-bags.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  DefaultIdMapping, buildProperty, buildPropertyBag, buildPropertyBagFrom,
  buildLabelMapping, buildFromLabeledIterators, defineLazyProperty, defineLazyProperties,
  propertyBagApi,
} from '../src/core/propertyBags.js';
import { StringLabelMap } from '../src/geometry/vertexArrays.js';

/** An iterator over an array, matching the `{next, size}` shape the module expects. */
const iterate = values => {
  let index = 0;
  return {
    next: () => (index < values.length
      ? { value: values[index++], done: false }
      : { value: undefined, done: true }),
    size: values.length,
  };
};

/** A minimal property-map-shaped source for `buildLabelMapping`. */
const valuesOver = list => ({ start: 0, end: list.length, get: index => list[index] });

// --- DefaultIdMapping: the two allocation-free constructors ----------------------------------------
{
  // `identity` allocates NOTHING -- both tables stay null, which is the whole point for the common case of
  // a graph loaded without remapping.
  const mapping = DefaultIdMapping.identity(5);
  assert.strictEqual(mapping.fwd, null, 'no forward table');
  assert.strictEqual(mapping.bwd, null, 'no backward table');
  assert.strictEqual(mapping.size, 5);
  assert.strictEqual(mapping.start, 0);
  assert.strictEqual(mapping.end, 5);
  assert.strictEqual(mapping.emptyValue, -1);
  // Every id maps to itself, both ways, without bound checking.
  [0, 1, 4, 99, -7].forEach(id => {
    assert.strictEqual(mapping.get(id), id, `get(${id})`);
    assert.strictEqual(mapping.getUniqueInverse(id), id, `inverse(${id})`);
  });
}
{
  // THE MISSPELLED ALIAS. The original spelled it `identiy`, with one call site. Preserved as the SAME
  // function object, so a caller reaching for either gets identical behaviour.
  assert.strictEqual(DefaultIdMapping.identiy, DefaultIdMapping.identity, 'same function, not a copy');
  assert.strictEqual(DefaultIdMapping.identiy(3).size, 3, 'and it works');
}
{
  // `emptyMap` IS ASYMMETRIC, and this is the module's most surprising corner. `fwd` is an empty array, so
  // every forward lookup falls past the end and returns -1. But `bwd` is left NULL, which
  // `lookupOrIdentity` reads as "identity" -- so every BACKWARD lookup returns its argument unchanged.
  //
  // A map named "empty" that is empty forwards and an identity backwards looks like a defect. It is
  // transcribed as found: there is no call site in `src/` that reads the inverse of an `emptyMap`, so
  // nothing distinguishes an intentional shortcut from an oversight, and changing it would be a guess.
  const mapping = DefaultIdMapping.emptyMap(5);
  assert.deepStrictEqual(mapping.fwd, [], 'an empty forward table');
  assert.strictEqual(mapping.bwd, null, 'but a null backward table');
  assert.strictEqual(mapping.get(2), -1, 'forward: absent');
  assert.strictEqual(mapping.get(0), -1);
  assert.strictEqual(mapping.getUniqueInverse(2), 2, 'backward: identity, NOT absent');
  assert.strictEqual(mapping.size, 5, 'though it still claims a size');
  assert.strictEqual(mapping.has(2), true, 'and reports ids in range as present');
}

// --- fromIdPairs: the lazy-then-explicit build -----------------------------------------------------
{
  // ALL-IDENTITY PAIRS NEVER ALLOCATE. Phase 1 runs to completion and the tables stay null, so the result
  // is indistinguishable from `identity()` apart from its size.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 0], [1, 1], [2, 2]]));
  assert.strictEqual(mapping.fwd, null, 'still nothing allocated');
  assert.strictEqual(mapping.bwd, null);
  assert.strictEqual(mapping.size, 3, 'size is maxId + 1');
  assert.strictEqual(mapping.get(1), 1);
}
{
  // An empty iterator gives a size-0 identity: `maxId` stays -1, so `size` is 0.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([]));
  assert.strictEqual(mapping.fwd, null);
  assert.strictEqual(mapping.size, 0);
  assert.strictEqual(mapping.has(0), false, 'nothing is in range');
}
{
  // A PERMUTING PAIR PART-WAY THROUGH. This is the case the seeding arithmetic exists for, and the exact
  // table contents are the evidence that it is right.
  //
  // Pairs [[0,0], [1,1], [2,5]]: phase 1 accepts the first two as identity, then sees 2 -> 5 with maxId 2
  // and seeds `for (id = 0; id < maxId; id++)` -- ids 0 and 1 only, deliberately NOT id 2, because the
  // breaking pair itself is handled by phase 2. The `break` does not advance the iterator and phase 2 has
  // no initialiser, so it resumes on that very pair and writes forward[2] = 5.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 0], [1, 1], [2, 5]]));
  assert.deepStrictEqual(mapping.fwd, [0, 1, 5], 'identity seeded for 0 and 1, then the permutation');
  assert.deepStrictEqual(mapping.bwd, [0, 1, -1, -1, -1, 2], 'grown to hold index 5');
  assert.strictEqual(mapping.size, 3, 'size follows maxId, not the backward table');
  assert.strictEqual(mapping.get(0), 0);
  assert.strictEqual(mapping.get(2), 5);
  assert.strictEqual(mapping.getUniqueInverse(5), 2, 'and the inverse round-trips');
  // THE BACKWARD TABLE OUTGROWS `size`. Index 5 is a valid inverse lookup even though `has(5)` is false --
  // the two answer different questions, and `has` is about the id space, not the table.
  assert.strictEqual(mapping.has(5), false, 'out of the id range');
  assert.strictEqual(mapping.has(2), true);
}
{
  // A PERMUTATION ON THE VERY FIRST PAIR, where the seed loop pushes nothing at all (maxId is 0, so
  // `id < 0` never runs). The `while` loops in phase 2 then have to grow both tables from empty.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 7], [1, 1]]));
  assert.deepStrictEqual(mapping.fwd, [7, 1], 'no identity seed was needed');
  assert.deepStrictEqual(mapping.bwd, [-1, 1, -1, -1, -1, -1, -1, 0], 'grown to index 7');
  assert.strictEqual(mapping.size, 2);
  assert.strictEqual(mapping.get(0), 7);
  assert.strictEqual(mapping.getUniqueInverse(7), 0);
  // Note that once phase 2 is running, an identity pair is written explicitly rather than skipped.
  assert.strictEqual(mapping.get(1), 1);
  assert.strictEqual(mapping.getUniqueInverse(1), 1);
}
{
  // A NEGATIVE `from` IS SKIPPED ENTIRELY, in both phases -- it does not map, and it does not raise
  // `maxId`. So the leading [-1, 9] below contributes nothing at all, and the size comes from `from` 1.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[-1, 9], [0, 0], [1, 4]]));
  assert.deepStrictEqual(mapping.fwd, [0, 4]);
  assert.deepStrictEqual(mapping.bwd, [0, -1, -1, -1, 1]);
  assert.strictEqual(mapping.size, 2, 'the -1 pair did not raise maxId, and 9 is not in the table');
  assert.strictEqual(mapping.getUniqueInverse(9), -1, 'the skipped target has no inverse');
}
{
  // The skip is needed in BOTH phases, and the fixture above only proves it for one. Two more, each
  // reaching a different phase:
  //
  // PHASE 1 ONLY: a lone negative-from pair that also permutes. Without the phase-1 skip it would break out
  // of the lazy loop, seed nothing, and return EMPTY tables -- turning a mapping that should be a pure
  // identity into one where every id is absent.
  const lonePair = DefaultIdMapping.fromIdPairs(iterate([[-1, 5]]));
  assert.strictEqual(lonePair.fwd, null, 'still the allocation-free identity');
  assert.strictEqual(lonePair.bwd, null);
  assert.strictEqual(lonePair.size, 0, 'and it never raised maxId');
  assert.strictEqual(lonePair.get(3), 3, 'so it behaves as an identity');
}
{
  // PHASE 2 ONLY: a negative-from pair arriving AFTER the permutation has already forced the tables open.
  // Without the phase-2 skip, `forward[-1] = to` attaches a stray property to the array and the backward
  // table is grown to cover an id that has no forward entry. The exact table contents are the assertion,
  // since `get`/`getUniqueInverse` on valid ids would look fine either way.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 7], [-1, 9]]));
  assert.deepStrictEqual(mapping.fwd, [7], 'exactly one forward entry, and no stray keys');
  assert.deepStrictEqual(mapping.bwd, [-1, -1, -1, -1, -1, -1, -1, 0], 'grown for 7, not for 9');
  assert.strictEqual(mapping.bwd.length, 8, 'the -1 pair did not extend it to 10');
  assert.strictEqual(mapping.size, 1);
}
{
  // A NEGATIVE `to` maps forward to absent, and writes NO inverse -- guarded by `if (to >= 0)`. Without
  // that guard, `backward[-1] = from` would silently attach a property to the array object.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 0], [1, -1]]));
  assert.deepStrictEqual(mapping.fwd, [0, -1], 'id 1 maps to absent');
  assert.deepStrictEqual(mapping.bwd, [0], 'and the backward table was not extended for it');
  assert.strictEqual(mapping.bwd.length, 1, 'no stray slots');
  assert.ok(!Object.prototype.hasOwnProperty.call(mapping.bwd, '-1'), 'and no negative-key property');
  assert.strictEqual(mapping.size, 2);
}
{
  // A GAP IN `from` leaves -1 in between, because the growth loop pads with absent rather than identity.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 5], [3, 6]]));
  assert.deepStrictEqual(mapping.fwd, [5, -1, -1, 6], 'ids 1 and 2 are absent, not identity');
  assert.strictEqual(mapping.size, 4);
  assert.strictEqual(mapping.get(1), -1);
  //
  // TWO EQUIVALENT MUTANTS, recorded rather than chased: the growth loops read
  // `while (forward.length <= from)` and `while (backward.length <= to)`, and weakening either to `<`
  // changes nothing. The reason is the assignment that immediately follows -- `forward[from] = to` extends
  // the array by one on its own when `length === from`, so the loop's final `push` is redundant. With `<=`
  // the array reaches `from + 1` by pushing then gets overwritten; with `<` it reaches `from` by pushing
  // then grows by assignment. Same length, same contents, no holes either way.
  //
  // Checked exhaustively rather than argued: all 42 combinations of `from` in 0..5 and `to` in -1..5
  // produce byte-identical forward and backward tables under both readings. The negative-`to` case, where
  // the assignment is skipped, is covered too -- neither reading pads for it, so there is nothing to
  // diverge. The `<=` form is the clearer statement of intent and is kept.
}

// --- lookupOrIdentity's edges, which differ by table-ness -----------------------------------------
{
  // THE DIVERGENCE. `lookupOrIdentity` tests `table === null` first, so an unallocated mapping is a total
  // identity function, while a table-backed one is a bounded lookup. Their answers differ at both edges,
  // and this is precisely what makes the laziness observable rather than an implementation detail.
  const lazy = DefaultIdMapping.identity(3);
  const backed = DefaultIdMapping.fromIdPairs(iterate([[0, 0], [1, 1], [2, 5]]));

  // Past the end: the identity keeps mapping, the table reports absent.
  assert.strictEqual(lazy.get(99), 99, 'identity: still itself');
  assert.strictEqual(backed.get(99), -1, 'table-backed: absent');

  // NEGATIVE IDS DIVERGE MORE SHARPLY. `-1 < table.length` is true, so the table is indexed at -1 and
  // yields `undefined` -- neither the id nor the -1 sentinel. The identity form returns -1, the id itself.
  assert.strictEqual(lazy.get(-1), -1, 'identity: returns the argument, which happens to be -1');
  assert.strictEqual(backed.get(-1), undefined, 'table-backed: undefined, NOT the -1 sentinel');
  assert.strictEqual(backed.get(-5), undefined);
  // Recorded rather than fixed: no call site in `src/` passes a negative id, so there is no evidence about
  // which of the two answers was intended, and the bound check `id < table.length` is what the artifact
  // has. A reader might reasonably expect `-1` from both.
}
{
  // ONLY `null` MEANS IDENTITY. The test is `table === null`, not a falsy check, and the two are not
  // interchangeable: an `undefined` table falls through to the lookup branch and throws on `.length`.
  //
  // Reachable, because the class itself is exported -- a caller can construct one directly rather than
  // going through `identity` or `fromIdPairs`. So this pins the strictness rather than an unreachable path.
  const undefinedTables = new DefaultIdMapping(undefined, undefined, 2);
  assert.throws(() => undefinedTables.get(0), TypeError, 'undefined is not treated as "no table"');
  assert.throws(() => undefinedTables.getUniqueInverse(0), TypeError);
  // An EMPTY array is a real table, not an absent one -- which is what makes `emptyMap` work at all.
  const emptyTable = new DefaultIdMapping([], null, 2);
  assert.strictEqual(emptyTable.get(0), -1, 'an empty table reports absent');
  assert.strictEqual(emptyTable.getUniqueInverse(0), 0, 'while the null one is an identity');
}
{
  // `getInverse` wraps the unique inverse in a ONE-ELEMENT ITERATOR, matching `StringLabelMap`'s shape so
  // the two are interchangeable at call sites.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 0], [1, 1], [2, 5]]));
  const inverse = mapping.getInverse(5);
  assert.strictEqual(inverse.size, 1);
  const first = inverse.next();
  assert.strictEqual(first.done, false);
  assert.strictEqual(first.value, 2);
  assert.strictEqual(inverse.next().done, true, 'exactly one element');
  // Absent ids still yield a one-element iterator, carrying the sentinel rather than nothing.
  const absent = DefaultIdMapping.emptyMap(3).getInverse(1);
  assert.strictEqual(absent.next().value, 1, 'emptyMap is an identity backwards, as pinned above');
}
{
  // `has` is a half-open range over the id space, independent of either table.
  const mapping = DefaultIdMapping.identity(3);
  assert.strictEqual(mapping.has(0), true, 'inclusive at the start');
  assert.strictEqual(mapping.has(2), true);
  assert.strictEqual(mapping.has(3), false, 'exclusive at the end');
  assert.strictEqual(mapping.has(-1), false);
}
{
  // `set` IS A DELIBERATE NO-OP -- a mapping is fixed once built, and it shares the interface with the
  // mutable property maps. It must not throw, and must not alter anything.
  const mapping = DefaultIdMapping.fromIdPairs(iterate([[0, 5]]));
  const before = [...mapping.fwd];
  assert.strictEqual(mapping.set(0, 99), undefined, 'returns nothing');
  assert.deepStrictEqual(mapping.fwd, before, 'and changes nothing');
  assert.strictEqual(mapping.get(0), 5);
}

// --- buildProperty: the map receives the SLOT INDEX -----------------------------------------------
{
  // A bare function spec is a mapping over slot indices, producing a real buffer.
  const property = buildProperty(3, index => index * 10);
  assert.strictEqual(property.constructor.name, 'ArrayPropertyMap');
  assert.deepStrictEqual([0, 1, 2].map(index => property.get(index)), [0, 10, 20],
    'called with the slot index, not a value');
  assert.strictEqual(property.size, 3);
}
{
  // NO `map` MEANS CONSTANT, and allocates no buffer at all. This is the branch that keeps unmapped
  // properties free.
  const property = buildProperty(3, { defaultValue: 'x' });
  assert.strictEqual(property.constructor.name, 'ConstantPropertyMap');
  assert.strictEqual(property.get(0), 'x');
  assert.strictEqual(property.get(99), 'x', 'a constant map ignores its index entirely');
  assert.strictEqual(property.size, 3);
  // An entirely empty spec is a constant `undefined`, not an error.
  const bare = buildProperty(2, {});
  assert.strictEqual(bare.constructor.name, 'ConstantPropertyMap');
  assert.strictEqual(bare.get(0), undefined);
}
{
  // `map` IS TESTED FOR PRESENCE, NOT CALLABILITY -- `spec.map !== undefined`, not a truthiness check. The
  // two differ, and the difference is a fail-fast property worth keeping:
  //
  //   - an explicit `null` map means "constant", the same as omitting it;
  //   - any other non-function value is a malformed spec, and it THROWS on first use rather than being
  //     silently downgraded to a constant, which is how a typo'd spec gets noticed.
  //
  // A truthiness check would swallow all four of the falsy cases below and quietly produce a constant map,
  // so a caller who passed the wrong thing would get plausible-looking output instead of an error.
  assert.strictEqual(buildProperty(2, { map: null, defaultValue: 'd' }).constructor.name,
    'ConstantPropertyMap', 'explicit null means constant');
  assert.strictEqual(buildProperty(2, { map: undefined, defaultValue: 'd' }).constructor.name,
    'ConstantPropertyMap', 'as does explicit undefined');
  [0, '', false].forEach(notAFunction => {
    assert.throws(() => buildProperty(2, { map: notAFunction, defaultValue: 'd' }), TypeError,
      `map: ${JSON.stringify(notAFunction)} is a malformed spec and fails loudly`);
  });
}
{
  // When BOTH are given, `map` wins and `defaultValue` is ignored -- `buildProperty` has no per-slot notion
  // of "missing", since it visits every slot. (`buildPropertyBagFrom` does, and uses it; see below.)
  const property = buildProperty(2, { map: index => index + 1, defaultValue: 'ignored' });
  assert.strictEqual(property.constructor.name, 'ArrayPropertyMap');
  assert.deepStrictEqual([0, 1].map(index => property.get(index)), [1, 2]);
}
{
  // Zero slots is legal on both branches.
  assert.strictEqual(buildProperty(0, index => index).size, 0);
  assert.strictEqual(buildProperty(0, { defaultValue: 1 }).size, 0);
}
{
  // A FUNCTION SPEC GETS `defaultValue: null`, while an object spec without one gets `undefined`. The
  // asymmetry is invisible in `buildProperty` -- where the default is unused whenever `map` is present --
  // but it is visible in `buildPropertyBagFrom`, which pre-fills its buffers with it. Pinned there.
  const bag = buildPropertyBagFrom(iterate([]), { fromFunction: value => value }, 2);
  assert.deepStrictEqual([0, 1].map(index => bag.fromFunction.get(index)), [null, null],
    'a function spec pre-fills with null');
  const objectSpec = buildPropertyBagFrom(iterate([]), { fromObject: { map: value => value } }, 2);
  assert.deepStrictEqual([0, 1].map(index => objectSpec.fromObject.get(index)), [undefined, undefined],
    'an object spec without defaultValue pre-fills with undefined');
}

// --- buildPropertyBag -----------------------------------------------------------------------------
{
  // A named bag, each property built independently over the same slot count.
  const bag = buildPropertyBag(2, { indexed: index => index, fixed: { defaultValue: 9 } });
  assert.deepStrictEqual(Object.keys(bag), ['indexed', 'fixed'], 'keys preserved, in order');
  assert.strictEqual(bag.indexed.get(1), 1);
  assert.strictEqual(bag.fixed.get(1), 9);
  assert.strictEqual(bag.indexed.constructor.name, 'ArrayPropertyMap');
  assert.strictEqual(bag.fixed.constructor.name, 'ConstantPropertyMap');
  // An empty spec set gives an empty bag rather than throwing.
  assert.deepStrictEqual(buildPropertyBag(3, {}), {});
}

// --- buildPropertyBagFrom: the map receives the VALUE ---------------------------------------------
{
  // THE CONTRAST WITH `buildProperty`. Here the map is applied to the iterator's VALUE, and slots not
  // mentioned by the iterator keep the pre-filled default. Both halves matter: slot 1 below is never
  // visited and keeps '-', while slots 0 and 2 are mapped.
  const bag = buildPropertyBagFrom(
    iterate([[0, 'p'], [2, 'q']]),
    { upper: { map: text => text.toUpperCase(), defaultValue: '-' }, fixed: { defaultValue: 7 } },
    3,
  );
  assert.deepStrictEqual([0, 1, 2].map(index => bag.upper.get(index)), ['P', '-', 'Q'],
    'mapped from the value; unvisited slots keep the default');
  assert.strictEqual(bag.fixed.get(0), 7);
  assert.strictEqual(bag.fixed.constructor.name, 'ConstantPropertyMap',
    'constant properties never allocate a buffer, even here');
  assert.strictEqual(bag.upper.constructor.name, 'ArrayPropertyMap');
}
{
  // OUT-OF-RANGE INDICES ARE SKIPPED, at both ends, so a malformed pair cannot grow the buffer or write
  // before it.
  const bag = buildPropertyBagFrom(
    iterate([[0, 'a'], [9, 'z'], [-1, 'n']]),
    { value: { map: text => text, defaultValue: '-' } },
    2,
  );
  assert.deepStrictEqual([0, 1].map(index => bag.value.get(index)), ['a', '-']);
  assert.strictEqual(bag.value.size, 2, 'the reported size is unchanged');
  // THE BUFFER ITSELF has to be inspected, not just `get` and `size`. `ArrayPropertyMap` captures its
  // `size` at construction and `get` is an unchecked index, so an out-of-range write past the end is
  // invisible through the public surface -- the array grows, `size` keeps its old value, and every
  // in-range read still looks right. `deepStrictEqual` on the buffer catches both a longer array and a
  // stray negative-index property, which is what the two bound checks are each preventing.
  assert.deepStrictEqual(bag.value.buffer, ['a', '-'],
    'no write past the end, and no stray negative key');
}
{
  // The upper bound is `index >= slots`, so an index EXACTLY equal to the slot count is rejected. That
  // boundary needs its own fixture: an index of 9 against 2 slots is refused by `>` and `>=` alike.
  const bag = buildPropertyBagFrom(
    iterate([[2, 'boundary'], [1, 'ok']]),
    { value: { map: text => text, defaultValue: '-' } },
    2,
  );
  assert.deepStrictEqual(bag.value.buffer, ['-', 'ok'], 'index 2 is out of range for 2 slots');
  assert.strictEqual(bag.value.buffer.length, 2);
}
{
  // A FRACTIONAL INDEX IS TRUNCATED by `index | 0`, so 1.7 writes slot 1. Recorded because `| 0` is easy
  // to read as a no-op type assertion when it is doing real work.
  const bag = buildPropertyBagFrom(
    iterate([[1.7, 'f']]),
    { value: { map: text => text, defaultValue: '-' } },
    3,
  );
  assert.deepStrictEqual([0, 1, 2].map(index => bag.value.get(index)), ['-', 'f', '-'],
    '1.7 truncates toward zero, to slot 1');
  // Note the range check runs on the UNtruncated index, so 2.5 passes `< 3` and then writes slot 2.
  const edge = buildPropertyBagFrom(
    iterate([[2.5, 'g']]),
    { value: { map: text => text, defaultValue: '-' } },
    3,
  );
  assert.deepStrictEqual([0, 1, 2].map(index => edge.value.get(index)), ['-', '-', 'g']);
}
{
  // `count` DEFAULTS TO `pairs.size`, which is how callers avoid counting twice.
  const bag = buildPropertyBagFrom(iterate([[0, 'a']]), { value: { map: t => t, defaultValue: '-' } });
  assert.strictEqual(bag.value.size, 1, 'taken from the iterator');
  assert.strictEqual(bag.value.get(0), 'a');
  // An explicit count OVERRIDES it, including making it larger than the iterator.
  const wider = buildPropertyBagFrom(iterate([[0, 'a']]), { v: { map: t => t, defaultValue: '-' } }, 3);
  assert.deepStrictEqual([0, 1, 2].map(index => wider.v.get(index)), ['a', '-', '-']);
  // A COUNT OF ZERO IS AN EXPLICIT COUNT. The test is `count !== undefined`, not truthiness, so passing 0
  // really means zero slots and does not silently fall back to the iterator's size.
  const none = buildPropertyBagFrom(iterate([[0, 'a']]), { v: { map: t => t, defaultValue: '-' } }, 0);
  assert.strictEqual(none.v.size, 0, 'zero means zero');
  assert.deepStrictEqual(none.v.buffer, [], 'and the pair was rejected as out of range');
}
{
  // The iterator is walked ONCE for all mapped properties together, which is the stated reason constants
  // are separated out first. Verified by counting: three properties, two pairs, and the iterator must be
  // pulled three times (two values plus the terminating call) rather than nine.
  let pulls = 0;
  const counted = (() => {
    const pairs = [[0, 'a'], [1, 'b']];
    let index = 0;
    return {
      next: () => {
        pulls++;
        return index < pairs.length
          ? { value: pairs[index++], done: false }
          : { value: undefined, done: true };
      },
      size: 2,
    };
  })();
  const bag = buildPropertyBagFrom(counted, {
    one: { map: t => t + '1', defaultValue: '' },
    two: { map: t => t + '2', defaultValue: '' },
    fixed: { defaultValue: 'k' },
  }, 2);
  assert.strictEqual(pulls, 3, 'one pass: two values and the done call');
  assert.deepStrictEqual([0, 1].map(index => bag.one.get(index)), ['a1', 'b1']);
  assert.deepStrictEqual([0, 1].map(index => bag.two.get(index)), ['a2', 'b2'],
    'both mapped properties filled from the same pass');
  assert.strictEqual(bag.fixed.get(0), 'k');
}
{
  // Each mapped property gets its OWN buffer -- a shared one would make the last map win everywhere.
  const bag = buildPropertyBagFrom(
    iterate([[0, 2]]),
    { doubled: { map: n => n * 2, defaultValue: 0 }, tripled: { map: n => n * 3, defaultValue: 0 } },
    1,
  );
  assert.strictEqual(bag.doubled.get(0), 4);
  assert.strictEqual(bag.tripled.get(0), 6, 'not overwritten by the other map');
  assert.notStrictEqual(bag.doubled.buffer, bag.tripled.buffer, 'separate buffers');
}
{
  // A LATER PAIR FOR THE SAME SLOT WINS, since the write is unconditional.
  const bag = buildPropertyBagFrom(
    iterate([[0, 'first'], [0, 'second']]),
    { value: { map: t => t, defaultValue: '-' } },
    1,
  );
  assert.strictEqual(bag.value.get(0), 'second', 'last write wins');
}
{
  // An empty spec set still drains the iterator and returns an empty bag.
  let pulls = 0;
  const counted = { next: () => { pulls++; return { value: undefined, done: true }; }, size: 0 };
  assert.deepStrictEqual(buildPropertyBagFrom(counted, {}, 0), {});
  assert.strictEqual(pulls, 1, 'the loop still runs its terminating call');
}

// --- buildLabelMapping ----------------------------------------------------------------------------
{
  // Each slot's value is looked up in the label map to give the target id. Unknown values become -1.
  //
  // Labels aa/bb/cc occupy slots 0/1/2. The values below are ['cc', 'aa', 'zz'], so slot 0 -> 2,
  // slot 1 -> 0, and slot 2 -> absent.
  const labels = StringLabelMap.fromValues(iterate(['aa', 'bb', 'cc']));
  const mapping = buildLabelMapping(valuesOver(['cc', 'aa', 'zz']), labels);
  assert.deepStrictEqual(mapping.fwd, [2, 0, -1], 'the unknown label maps to absent');
  assert.deepStrictEqual(mapping.bwd, [1, -1, 0], 'and the inverse skips it');
  assert.strictEqual(mapping.size, 3);
  assert.strictEqual(mapping.get(0), 2);
  assert.strictEqual(mapping.getUniqueInverse(2), 0);
}
{
  // An all-identity set of labels takes the lazy path all the way through, allocating nothing -- the same
  // optimisation as `fromIdPairs`, reached through this front door.
  const labels = StringLabelMap.fromValues(iterate(['aa', 'bb', 'cc']));
  const mapping = buildLabelMapping(valuesOver(['aa', 'bb', 'cc']), labels);
  assert.strictEqual(mapping.fwd, null, 'values already in slot order: nothing allocated');
  assert.strictEqual(mapping.size, 3);
  assert.strictEqual(mapping.get(1), 1);
}
{
  // THE REUSED PAIR ARRAY. `buildLabelMapping` allocates one `[from, to]` and overwrites it per step,
  // which is only safe because `fromIdPairs` reads each pair before pulling the next. Pinned by observing
  // that the mapping is nonetheless correct across several differing pairs -- if the reuse were unsafe,
  // every entry would carry the last pair's values.
  const labels = StringLabelMap.fromValues(iterate(['x', 'y', 'z']));
  const mapping = buildLabelMapping(valuesOver(['z', 'y', 'x']), labels);
  assert.deepStrictEqual(mapping.fwd, [2, 1, 0], 'three distinct pairs survived the reuse');
  assert.deepStrictEqual(mapping.bwd, [2, 1, 0]);
}
{
  // An empty value range gives a size-0 identity.
  const labels = StringLabelMap.fromValues(iterate(['a']));
  const mapping = buildLabelMapping(valuesOver([]), labels);
  assert.strictEqual(mapping.size, 0);
  assert.strictEqual(mapping.fwd, null);
}

// --- buildFromLabeledIterators --------------------------------------------------------------------
{
  // Vertex labels become a `StringLabelMap`; edge triples have their endpoint labels translated to
  // indices through it, and the third element is passed through untouched.
  const seen = [];
  const builder = {
    buildKeyed(triples, vertexCount) {
      seen.push({ vertexCount });
      const keyed = [];
      for (let step = triples.next(); !step.done; step = triples.next()) {
        // Copy: `mapIterator` may hand back a reused array, and this double must not depend on it.
        keyed.push([...step.value]);
      }
      seen.push({ keyed });
      // Return `[key, value]` pairs shaped for `StringLabelMap.fromKeyValuePairs`.
      return iterate(keyed.map(([, , label], index) => [index, label]));
    },
  };
  const result = buildFromLabeledIterators(
    iterate(['alice', 'bob', 'carol']),
    iterate([['alice', 'bob', 'e1'], ['bob', 'carol', 'e2']]),
    builder,
  );
  assert.strictEqual(seen[0].vertexCount, 3, 'the vertex count comes from the label iterator size');
  assert.deepStrictEqual(seen[1].keyed, [[0, 1, 'e1'], [1, 2, 'e2']],
    'endpoint labels translated to indices, edge label untouched');
  assert.strictEqual(result.vertexMap.getUniqueInverse('bob'), 1, 'the vertex map round-trips');
  assert.strictEqual(result.vertexMap.get(2), 'carol');
  assert.strictEqual(result.edgeMap.getUniqueInverse('e2'), 1, 'and so does the edge map');
}
{
  // An UNKNOWN endpoint label translates to whatever the vertex map reports for a miss, which is passed
  // straight through rather than filtered. Pinned so the absence of a guard is on the record.
  let captured;
  const builder = {
    buildKeyed(triples) {
      const keyed = [];
      for (let step = triples.next(); !step.done; step = triples.next()) keyed.push([...step.value]);
      captured = keyed;
      return iterate([]);
    },
  };
  buildFromLabeledIterators(
    iterate(['alice']),
    iterate([['alice', 'nobody', 'e1']]),
    builder,
  );
  assert.strictEqual(captured[0][0], 0, 'the known endpoint');
  assert.notStrictEqual(captured[0][0], captured[0][1], 'and the unknown one is not silently 0');
  assert.strictEqual(captured[0][2], 'e1', 'the edge label still passes through');
}

// --- defineLazyProperty ---------------------------------------------------------------------------
{
  // Computed on first access, cached after. The call count is the assertion -- a value check alone cannot
  // tell a cached getter from one that recomputes.
  let calls = 0;
  const target = {};
  defineLazyProperty(target, 'value', () => { calls++; return 42; });
  assert.strictEqual(calls, 0, 'nothing runs at definition time');
  assert.strictEqual(target.value, 42);
  assert.strictEqual(calls, 1);
  assert.strictEqual(target.value, 42);
  assert.strictEqual(calls, 1, 'cached: the factory ran once');
}
{
  // The factory receives the TARGET, so a lazy property can be derived from its siblings.
  const target = { base: 10 };
  defineLazyProperty(target, 'doubled', owner => owner.base * 2);
  assert.strictEqual(target.doubled, 20);
}
{
  // A FACTORY RETURNING `undefined` IS NEVER CACHED, because the cache-populated test is
  // `cached === undefined`. So it runs again on every access.
  //
  // Transcribed, not fixed. A sentinel or an `Object.hasOwn` check would fix it, but nothing in `src/`
  // has a factory that returns `undefined`, so the defect is unreachable in practice, and "fixing" it
  // would change the observable behaviour of a public API on no evidence.
  let calls = 0;
  const target = {};
  defineLazyProperty(target, 'nothing', () => { calls++; return undefined; });
  assert.strictEqual(target.nothing, undefined);
  assert.strictEqual(calls, 1);
  assert.strictEqual(target.nothing, undefined);
  assert.strictEqual(calls, 2, 'recomputed: undefined reads as "not yet cached"');
}
{
  // `null`, by contrast, CACHES correctly -- it is only `undefined` that is conflated with absence.
  let calls = 0;
  const target = {};
  defineLazyProperty(target, 'empty', () => { calls++; return null; });
  assert.strictEqual(target.empty, null);
  assert.strictEqual(target.empty, null);
  assert.strictEqual(calls, 1, 'null is a real cached value');
  // And so do the other falsy values, which is the useful half of the same behaviour.
  [0, '', false, NaN].forEach((value, index) => {
    let count = 0;
    const owner = {};
    defineLazyProperty(owner, `key${index}`, () => { count++; return value; });
    void owner[`key${index}`];
    void owner[`key${index}`];
    assert.strictEqual(count, 1, `${String(value)} caches`);
  });
}
{
  // AN EXISTING KEY IS LEFT ALONE -- but "existing" means `!== undefined`, so a key explicitly set to
  // `undefined` IS replaced while one set to `null` is not. Both directions pinned, since the guard is
  // the sort of thing that gets rewritten as an `in` check.
  const withNull = { key: null };
  defineLazyProperty(withNull, 'key', () => 'replaced');
  assert.strictEqual(withNull.key, null, 'null counts as present');

  const withUndefined = { key: undefined };
  defineLazyProperty(withUndefined, 'key', () => 'replaced');
  assert.strictEqual(withUndefined.key, 'replaced', 'undefined does not');

  const withValue = { key: 1 };
  defineLazyProperty(withValue, 'key', () => 'replaced');
  assert.strictEqual(withValue.key, 1);
  // Defining twice is therefore a no-op the second time, and does not throw despite the
  // non-configurable descriptor -- the guard catches it before `defineProperty` is reached.
  const target = {};
  defineLazyProperty(target, 'once', () => 'first');
  assert.strictEqual(target.once, 'first');
  defineLazyProperty(target, 'once', () => 'second');
  assert.strictEqual(target.once, 'first', 'the second definition was skipped');
}
{
  // The descriptor: ENUMERABLE, so the property shows up in `Object.keys` and spreads; GETTER-ONLY, with
  // no setter; and NOT CONFIGURABLE, since the option is omitted and defaults to false.
  const target = {};
  defineLazyProperty(target, 'value', () => 7);
  const descriptor = Object.getOwnPropertyDescriptor(target, 'value');
  assert.strictEqual(descriptor.enumerable, true);
  assert.strictEqual(descriptor.configurable, false, 'omitted, so false');
  assert.strictEqual(typeof descriptor.get, 'function');
  assert.strictEqual(descriptor.set, undefined, 'no setter');
  assert.deepStrictEqual(Object.keys(target), ['value'], 'enumerable, so it is a key');
  // Getter-only in a module means strict mode, so assigning THROWS rather than silently failing.
  assert.throws(() => { target.value = 1; }, TypeError, 'assignment throws in strict mode');
  // Non-configurable means it cannot be redefined either.
  assert.throws(() => Object.defineProperty(target, 'value', { value: 1 }), TypeError);
  // Spreading INVOKES the getter, collapsing the laziness into a plain value.
  let calls = 0;
  const lazy = {};
  defineLazyProperty(lazy, 'computed', () => { calls++; return 5; });
  const spread = { ...lazy };
  assert.strictEqual(calls, 1, 'the spread forced it');
  assert.strictEqual(spread.computed, 5);
  assert.strictEqual(Object.getOwnPropertyDescriptor(spread, 'computed').get, undefined,
    'and the copy is a plain data property');
}
{
  // A THROWING FACTORY is not memoised -- the throw propagates and the next access retries.
  let calls = 0;
  const target = {};
  defineLazyProperty(target, 'boom', () => { calls++; throw new Error('nope'); });
  assert.throws(() => target.boom, /nope/);
  assert.strictEqual(calls, 1);
  assert.throws(() => target.boom, /nope/);
  assert.strictEqual(calls, 2, 'the failure was not cached');
}

// --- defineLazyProperties -------------------------------------------------------------------------
{
  // Applies `defineLazyProperty` per key, with the same guards.
  let calls = 0;
  const target = { existing: 1 };
  defineLazyProperties(target, {
    a: () => { calls++; return 'A'; },
    b: () => 'B',
    existing: () => 'replaced',
  });
  assert.strictEqual(calls, 0, 'still lazy');
  assert.strictEqual(target.a, 'A');
  assert.strictEqual(target.b, 'B');
  assert.strictEqual(target.existing, 1, 'the existing key is respected');
  assert.deepStrictEqual(Object.keys(target).sort(), ['a', 'b', 'existing']);
  // An empty factory set is a no-op.
  const untouched = { x: 1 };
  defineLazyProperties(untouched, {});
  assert.deepStrictEqual(untouched, { x: 1 });
}

// --- the namespace fragment -----------------------------------------------------------------------
{
  // Mirrors the bundle's `ka` object. Identity matters: these must be the same functions, not wrappers.
  assert.strictEqual(propertyBagApi.DefaultIdMapping, DefaultIdMapping);
  assert.strictEqual(propertyBagApi.buildProperty, buildProperty);
  assert.strictEqual(propertyBagApi.buildPropertyBag, buildPropertyBag);
  assert.strictEqual(propertyBagApi.buildPropertyBagFrom, buildPropertyBagFrom);
  assert.strictEqual(propertyBagApi.buildLabelMapping, buildLabelMapping);
  assert.strictEqual(propertyBagApi.buildFromLabeledIterators, buildFromLabeledIterators);
  assert.strictEqual(propertyBagApi.defineLazyProperty, defineLazyProperty);
  assert.strictEqual(propertyBagApi.defineLazyProperties, defineLazyProperties);
  // The internal helpers are deliberately absent, matching the original namespace.
  assert.deepStrictEqual(Object.keys(propertyBagApi).sort(), [
    'DefaultIdMapping', 'buildFromLabeledIterators', 'buildLabelMapping', 'buildProperty',
    'buildPropertyBag', 'buildPropertyBagFrom', 'defineLazyProperties', 'defineLazyProperty',
  ], 'exactly the original namespace keys');
}

console.log('MODULE: all assertions passed');
