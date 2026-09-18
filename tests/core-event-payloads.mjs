/**
 * Persisted suite for `src/eventPayloads.js` and `src/vertexArrays.js` (7 importers each).
 *
 * Unrelated modules, paired because each is small and each has exactly one property that a plausible
 * refactor would destroy:
 *
 *  - **`eventPayloads`: `defaultPrevented` is a GETTER over a closure variable**, not a property. A
 *    handler can only set it by calling `preventDefault()` — assigning to it does nothing. That is the
 *    whole security of the mechanism, and rewriting the object literal as `{ defaultPrevented: false }`
 *    would look identical and quietly let any handler forge it.
 *  - **`vertexArrays`: `ConstantPropertyMap.set` is deliberately a no-op**, which is what lets a caller
 *    pass "every vertex has weight 1" without allocating. A `set` that stored would turn a shared
 *    constant into a silent per-caller mutation.
 *
 * `StringLabelMap`'s two builders also carry the invariants that `analysisGraph.js` depends on — unique
 * values and contiguous keys — and both throw rather than producing a half-built map. `core-analysis-graph`
 * leans on the first of those from the far side, so it is pinned here at the source.
 *
 * Run: node core-event-payloads.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createItemEvent, createPointerEvent, createKeyEvent } from '../src/core/eventPayloads.js';
import { ArrayPropertyMap, ConstantPropertyMap, StringLabelMap } from '../src/geometry/vertexArrays.js';
import { fromArray, drainToArray } from '../src/core/lazyIterators.js';

const SEPARATOR = '\u2704';

/** A pointer as the input layer produces one. */
const pointerOf = (extra = {}) => ({
  id: 'node1',
  button: 0,
  pointerType: 'mouse',
  modifierKeys: { shift: false },
  pointerId: 7,
  x: 100,
  y: 200,
  ...extra,
});

/* ============================================================ eventPayloads */

// --- the prevention mechanism ---------------------------------------------------------------------
{
  // A GETTER over a closure variable. Every one of the three factories must behave the same way, so all
  // three are checked in the same loop -- a divergence between them would be a real hole.
  const events = [
    createItemEvent(pointerOf(), { model: null }),
    createPointerEvent(pointerOf()),
    createKeyEvent({ keyCode: 65, modifierKeys: {} }),
  ];
  for (const event of events) {
    assert.strictEqual(event.defaultPrevented, false, 'starts unprevented');
    // The descriptor is what proves it is a getter rather than a value.
    const descriptor = Object.getOwnPropertyDescriptor(event, 'defaultPrevented');
    assert.strictEqual(typeof descriptor.get, 'function', 'defaultPrevented is a getter');
    assert.strictEqual(descriptor.set, undefined, 'with no setter');
    assert.strictEqual('value' in descriptor, false, 'and no value slot to overwrite');

    // A handler CANNOT forge it, and in strict mode -- which every module here is -- the attempt THROWS
    // rather than being silently ignored. So a handler assigning to it finds out immediately.
    assert.throws(() => { event.defaultPrevented = true; }, TypeError,
      'assigning to it throws in strict mode');
    assert.strictEqual(event.defaultPrevented, false, 'and the value did not change');

    // Only `preventDefault()` does.
    event.preventDefault();
    assert.strictEqual(event.defaultPrevented, true);
    // And it is idempotent -- calling it twice is not an error and does not un-set it.
    event.preventDefault();
    assert.strictEqual(event.defaultPrevented, true);
  }
}
{
  // Each event has its OWN closure: preventing one does not prevent another.
  const first = createPointerEvent(pointerOf());
  const second = createPointerEvent(pointerOf());
  first.preventDefault();
  assert.strictEqual(first.defaultPrevented, true);
  assert.strictEqual(second.defaultPrevented, false, 'independent state per event');
}

// --- createItemEvent: the id split ----------------------------------------------------------------
{
  // The pointer's id is SPLIT: before the separator identifies the item, after it names which part was
  // hit. The published `id` is the item's, without the suffix.
  const model = {
    getByID: (id) => ({ id, type: 'node', g: [{ t: 'glyph' }] }),
  };
  const event = createItemEvent(pointerOf({ id: `node1${SEPARATOR}g0` }), { model });
  assert.strictEqual(event.id, 'node1', 'the suffix is stripped from the published id');
  assert.strictEqual(typeof event.subItem, 'object');
}
{
  // `subItem` is `{}` rather than undefined when nothing was hit, so a handler can read
  // `event.subItem.type` unguarded. Four different ways of hitting nothing, all giving the same shape.
  const withModel = { model: { getByID: () => undefined } };
  assert.deepStrictEqual(createItemEvent(pointerOf({ id: 'node1' }), withModel).subItem, {},
    'no sub-id in the pointer id');
  assert.deepStrictEqual(createItemEvent(pointerOf({ id: `nope${SEPARATOR}g0` }), withModel).subItem, {},
    'an id that resolves to no item');
  assert.deepStrictEqual(createItemEvent(pointerOf({ id: 'node1' }), { model: null }).subItem, {},
    'no model at all');
  assert.deepStrictEqual(createItemEvent(pointerOf({ id: '' }), withModel).subItem, {},
    'an empty id');
  // In every case the getter still works, which is the point of the empty object.
  assert.strictEqual(createItemEvent(pointerOf({ id: '' }), withModel).subItem.type, undefined);
}
{
  // The model is only consulted when there IS both an item id and a sub-id -- an unnecessary lookup on
  // every background click would be a real cost.
  const asked = [];
  const model = { getByID: (id) => { asked.push(id); return undefined; } };
  createItemEvent(pointerOf({ id: 'node1' }), { model });
  assert.deepStrictEqual(asked, ['node1'],
    'looked up, since the id is non-empty -- the sub-id check comes after');
  asked.length = 0;
  createItemEvent(pointerOf({ id: '' }), { model });
  assert.deepStrictEqual(asked, [], 'but an empty id is not looked up at all');
}
{
  // The pointer's own fields are carried through verbatim.
  const pointer = pointerOf({
    id: 'n1', button: 2, pointerType: 'touch', pointerId: 42, x: 11, y: 22,
    modifierKeys: { shift: true, ctrl: false },
  });
  const event = createItemEvent(pointer, { model: null });
  assert.strictEqual(event.button, 2);
  assert.strictEqual(event.pointerType, 'touch');
  assert.strictEqual(event.pointerId, 42);
  assert.strictEqual(event.x, 11);
  assert.strictEqual(event.y, 22);
  assert.strictEqual(event.modifierKeys, pointer.modifierKeys, 'by reference, not copied');
}
{
  // `extra` is merged LAST, so a caller can add fields and override them.
  const event = createItemEvent(pointerOf(), { model: null }, { type: 'click', x: 999 });
  assert.strictEqual(event.type, 'click', 'added');
  assert.strictEqual(event.x, 999, 'and an override wins over the pointer');
  // But it cannot override the getter with a plain value... it can, in fact: a spread copies the
  // getter's RESULT. Pinned as the observable consequence, because it is the one hole in the mechanism.
  const forged = createItemEvent(pointerOf(), { model: null }, { defaultPrevented: true });
  assert.strictEqual(forged.defaultPrevented, true,
    'a caller-supplied `extra` CAN set it -- the spread flattens the getter');
  const descriptor = Object.getOwnPropertyDescriptor(forged, 'defaultPrevented');
  assert.strictEqual(typeof descriptor.get, 'undefined',
    'and the getter is replaced by a value, so preventDefault stops working');
  forged.preventDefault();
  assert.strictEqual(forged.defaultPrevented, true, 'still the forged value');
  // This matters only for callers INSIDE the library, which is who passes `extra`.
}
{
  // A sub-id the item can resolve produces a real sub-item. `t` is the label sub-id, which resolves for
  // any node -- and it is the fixture that shows the sub-id is the part AFTER the separator: parsing the
  // whole `node1<sep>t` string instead resolves to nothing.
  const item = { id: 'node1', type: 'node', g: [{ t: 'glyph', e: 1 }] };
  const event = createItemEvent(pointerOf({ id: `node1${SEPARATOR}t` }), {
    model: { getByID: () => item },
  });
  assert.deepStrictEqual(event.subItem, { subId: 't', type: 'label' },
    'the suffix alone was parsed');
  assert.strictEqual(event.id, 'node1');
}
{
  // A sub-id that resolves to NOTHING still gives an object -- `parseSubId` returns its `UNKNOWN`
  // sentinel, `{}`, rather than a falsy value. So the `|| {}` fallback in the port is defensive and
  // unreachable, and is recorded as an equivalent mutant rather than chased.
  const item = { id: 'node1', type: 'node' };
  const event = createItemEvent(pointerOf({ id: `node1${SEPARATOR}nonsense` }), {
    model: { getByID: () => item },
  });
  assert.deepStrictEqual(event.subItem, { subId: undefined, type: undefined },
    'the UNKNOWN sentinel: an object with both fields undefined, which is still truthy');
  assert.strictEqual(event.subItem.type, undefined, 'so a handler can read `.type` unguarded');
}

// --- createPointerEvent and createKeyEvent --------------------------------------------------------
{
  // No item context at all -- background clicks and drags over empty space. So NO id and NO subItem,
  // which is how a handler tells the two event kinds apart.
  const event = createPointerEvent(pointerOf());
  assert.strictEqual('id' in event, false, 'no id field');
  assert.strictEqual('subItem' in event, false, 'and no subItem');
  assert.strictEqual(event.button, 0);
  assert.strictEqual(event.x, 100);
  assert.strictEqual(event.y, 200);
  assert.strictEqual(event.pointerType, 'mouse');
  assert.strictEqual(event.pointerId, 7);
}
{
  // `extra` is optional here, and merged last when present.
  assert.doesNotThrow(() => createPointerEvent(pointerOf()));
  assert.strictEqual(createPointerEvent(pointerOf(), { type: 'drag' }).type, 'drag');
  assert.strictEqual(createPointerEvent(pointerOf(), { x: -1 }).x, -1);
}
{
  // A key event carries only the key and the modifiers -- no coordinates, because a keypress has none.
  const event = createKeyEvent({ keyCode: 27, modifierKeys: { shift: true } });
  assert.strictEqual(event.keyCode, 27);
  assert.deepStrictEqual(event.modifierKeys, { shift: true });
  assert.strictEqual('x' in event, false);
  assert.strictEqual('button' in event, false);
  assert.deepStrictEqual(Object.keys(event).sort(), ['defaultPrevented', 'keyCode', 'modifierKeys', 'preventDefault']);
}

/* ============================================================ vertexArrays */

// --- ArrayPropertyMap -----------------------------------------------------------------------------
{
  // A thin WRAPPER, not a copy: writes go through to the caller's buffer, which is the point.
  const buffer = [10, 20, 30];
  const map = ArrayPropertyMap.wrapArray(buffer);
  assert.strictEqual(map.buffer, buffer, 'the same array');
  assert.strictEqual(map.get(1), 20);
  map.set(1, 99);
  assert.strictEqual(buffer[1], 99, 'written through');
  // The range is the whole buffer.
  assert.strictEqual(map.start, 0);
  assert.strictEqual(map.end, 3);
  assert.strictEqual(map.size, 3);
}
{
  // `has` is a RANGE test, `[start, end)` -- so the last index is in and the length is out.
  const map = ArrayPropertyMap.wrapArray([1, 2, 3]);
  assert.strictEqual(map.has(0), true);
  assert.strictEqual(map.has(2), true, 'the last index is inside');
  assert.strictEqual(map.has(3), false, 'the length is not');
  assert.strictEqual(map.has(-1), false);
  // It is a range test, not an occupancy test: a hole still answers true.
  const sparse = ArrayPropertyMap.wrapArray(new Array(3));
  assert.strictEqual(sparse.has(1), true, 'a hole is in range');
  assert.strictEqual(sparse.get(1), undefined, 'even though there is nothing there');
}
{
  // A typed array works identically, which is why the wrapper exists.
  const map = ArrayPropertyMap.wrapArray(new Int32Array([5, 6]));
  assert.strictEqual(map.get(0), 5);
  assert.strictEqual(map.size, 2);
  map.set(0, 7);
  assert.strictEqual(map.get(0), 7);
}

// --- ConstantPropertyMap: `set` is deliberately a no-op -------------------------------------------
{
  const map = ConstantPropertyMap.fromSize(5, 1);
  assert.strictEqual(map.get(0), 1);
  assert.strictEqual(map.get(4), 1);
  assert.strictEqual(map.get(999), 1, 'every index, in range or not');
  assert.strictEqual(map.get(), 1, 'and with no index at all');
  assert.strictEqual(map.size, 5);
  assert.strictEqual(map.end, 5);

  // THE PROPERTY THAT MATTERS: `set` does nothing. This is what lets a caller pass "every vertex has
  // weight 1" without allocating, and a `set` that stored would turn a shared constant into a silent
  // per-caller mutation -- with no error at the point of the mistake.
  assert.strictEqual(map.set(0, 99), undefined);
  assert.strictEqual(map.get(0), 1, 'still the constant');
  map.set(3, 'anything');
  assert.strictEqual(map.get(3), 1);
  assert.strictEqual(map.value, 1, 'and the stored constant is untouched');
}
{
  // `has` is the same range test as the array map's, so the two are interchangeable to an algorithm.
  const map = ConstantPropertyMap.fromSize(3, 'x');
  assert.strictEqual(map.has(0), true);
  assert.strictEqual(map.has(2), true);
  assert.strictEqual(map.has(3), false);
  assert.strictEqual(map.has(-1), false);
  // A size of 0 is an empty range, and `get` still answers.
  const empty = ConstantPropertyMap.fromSize(0, 'x');
  assert.strictEqual(empty.has(0), false);
  assert.strictEqual(empty.get(0), 'x');
}

// --- StringLabelMap -------------------------------------------------------------------------------
{
  // Slots are assigned in FIRST-SEEN order, and duplicates are skipped rather than rejected.
  const map = StringLabelMap.fromValues(fromArray(['a', 'b', 'a', 'c', 'b']));
  assert.strictEqual(map.size, 3, 'three distinct values');
  assert.strictEqual(map.get(0), 'a');
  assert.strictEqual(map.get(1), 'b');
  assert.strictEqual(map.get(2), 'c');
  // Bidirectional, which is what every consumer uses it for.
  assert.strictEqual(map.getUniqueInverse('a'), 0);
  assert.strictEqual(map.getUniqueInverse('c'), 2);
  assert.strictEqual(map.getUniqueInverse('missing'), undefined,
    'an unknown value is undefined, not -1');
  // The inverse as a one-element iterator, for uniform consumption.
  assert.deepStrictEqual(drainToArray(map.getInverse('b')), [1]);
  assert.deepStrictEqual(drainToArray(map.getInverse('missing')), [undefined],
    'and it still yields one element, holding undefined');
}
{
  assert.strictEqual(StringLabelMap.fromValues(fromArray([])).size, 0);
}
{
  // `set` maintains BOTH directions, or the inverse would go stale and every lookup after a rename
  // would be wrong.
  const map = StringLabelMap.fromValues(fromArray(['a', 'b']));
  map.set(0, 'renamed');
  assert.strictEqual(map.get(0), 'renamed');
  assert.strictEqual(map.getUniqueInverse('renamed'), 0, 'the inverse was updated');
  // Note the old value is NOT removed from the inverse -- transcribed, and worth knowing before relying
  // on `getUniqueInverse` after a rename.
  assert.strictEqual(map.getUniqueInverse('a'), 0, 'the old key still points at the slot');
}
{
  // The explicit-pairs builder places values at given indices.
  const map = StringLabelMap.fromKeyValuePairs(fromArray([[1, 'b'], [0, 'a'], [2, 'c']]));
  assert.strictEqual(map.get(0), 'a', 'order of the pairs does not matter');
  assert.strictEqual(map.get(1), 'b');
  assert.strictEqual(map.get(2), 'c');
  assert.strictEqual(map.size, 3);
  assert.strictEqual(map.getUniqueInverse('b'), 1);
}
{
  // A DUPLICATE VALUE throws. `analysisGraph.js` depends on this from the far side: two edges with no id
  // both stringify to `[object Object]` and are refused here rather than silently collapsing.
  assert.throws(
    () => StringLabelMap.fromKeyValuePairs(fromArray([[0, 'a'], [1, 'a']])),
    /Value must be unique: a/,
  );
  // The message names the offending value, which is what made that diagnosis possible.
  assert.throws(
    () => StringLabelMap.fromKeyValuePairs(fromArray([[0, 'x'], [1, 'x']])),
    /Value must be unique: x/,
  );
}
{
  // A GAP throws. Detected by counting the placeholder slots pushed while growing the buffer and
  // requiring every one to be filled -- so index 5 with nothing at 1..4 is refused.
  assert.throws(
    () => StringLabelMap.fromKeyValuePairs(fromArray([[0, 'a'], [5, 'f']])),
    /Keys must be contiguous/,
  );
  // Filling the gap in any order is accepted, which is what the counting buys over a simple max check.
  const outOfOrder = StringLabelMap.fromKeyValuePairs(fromArray([[2, 'c'], [0, 'a'], [1, 'b']]));
  assert.strictEqual(outOfOrder.get(2), 'c');
  // And the INVERSE records the given index, not the position the value happened to be inserted at.
  // Out-of-order pairs are the only thing that separates the two: in order, they coincide.
  assert.strictEqual(outOfOrder.getUniqueInverse('c'), 2, 'not 0, which is where it was inserted');
  assert.strictEqual(outOfOrder.getUniqueInverse('a'), 0);
  assert.strictEqual(outOfOrder.getUniqueInverse('b'), 1);
}
{
  // A NEGATIVE index is skipped rather than throwing -- that is how the sweep's super-triangle corners,
  // which are -1, -2, -3, pass through a labelling step without becoming vertices.
  const map = StringLabelMap.fromKeyValuePairs(fromArray([[-1, 'super'], [0, 'a'], [1, 'b']]));
  assert.strictEqual(map.size, 2, 'the negative index contributed no slot');
  assert.strictEqual(map.get(0), 'a');
  assert.strictEqual(map.getUniqueInverse('super'), undefined,
    'a skipped index leaves no entry in either direction');
  // The skip happens BEFORE the value is recorded, so a negative index contributes nothing at all -- not
  // even to the uniqueness bookkeeping. Two negatives with the same value are therefore accepted, which
  // is what makes the super-triangle corners safe to pass through repeatedly.
  const duplicateNegatives = StringLabelMap.fromKeyValuePairs(
    fromArray([[-1, 'dup'], [-2, 'dup']]),
  );
  assert.strictEqual(duplicateNegatives.size, 0, 'both skipped, and no uniqueness error');
  // A negative sharing a value with a REAL index is accepted too, for the same reason -- the negative is
  // seen first here and leaves no trace.
  assert.doesNotThrow(() => StringLabelMap.fromKeyValuePairs(fromArray([[-1, 'a'], [0, 'a']])));
}
{
  // `has` again, so all three maps agree on the range protocol.
  const map = StringLabelMap.fromValues(fromArray(['a', 'b']));
  assert.strictEqual(map.has(0), true);
  assert.strictEqual(map.has(1), true);
  assert.strictEqual(map.has(2), false);
  assert.strictEqual(map.has(-1), false);
}
{
  // All three implement the same shape, which is the module's entire reason for existing: an algorithm
  // takes any of them without branching.
  const maps = [
    ArrayPropertyMap.wrapArray([1, 2]),
    ConstantPropertyMap.fromSize(2, 1),
    StringLabelMap.fromValues(fromArray(['a', 'b'])),
  ];
  for (const map of maps) {
    for (const member of ['get', 'set', 'has']) {
      assert.strictEqual(typeof map[member], 'function', `${map.constructor.name}.${member}`);
    }
    assert.strictEqual(map.start, 0, `${map.constructor.name}.start`);
    assert.strictEqual(map.end, 2, `${map.constructor.name}.end`);
    assert.strictEqual(map.size, 2);
  }
}

console.log('MODULE: all assertions passed');
