/**
 * Persisted suite for `src/apiHandle.js` (2 importers).
 *
 * Artifact provenance (28401-28408): `TS` -> `installInternalApiHandle`. The consumer side is
 * `chartControl.js:138`.
 *
 * ### Why this file exists
 * The queue nominates `tests/component-builder.mjs`, the alphabetically-first importer. It imports exactly
 * one symbol — `readInternalApi` — and uses it as a *collaborator*: one line checks that the component
 * builder wired the right internal API onto the handle it returns. Nothing in it says anything about the
 * token, the `arguments` read, the camouflaged `toString`, or the property descriptor, which are the whole
 * of this module's behaviour. `tests/regression.mjs` holds four checks that each killed a mutant, and is not
 * a home for characterisation. So a dedicated file, following its neighbours' conventions.
 *
 * What it pins:
 *
 *  - **The token is the exact string `'ggwp'`**, and nothing else unlocks the API — including values that
 *    are loosely equal to it or that stringify to it, since the comparison is `===`.
 *  - **The argument is read from `arguments`, not from a named parameter**, so `toString.length` stays 0.
 *    That is what a real `toString` reports, and a named parameter would make the override detectable by
 *    anything checking arity.
 *  - **The override's own `toString` is stubbed** to `'function toString() { [native code] }'`, so printing
 *    the function shows native code rather than this implementation. Asserted as the exact string, because
 *    "contains [native code]" is also true of a partial job.
 *  - **The property descriptor is `{value, enumerable: false}`**, so `writable` and `configurable` both
 *    default to `false`. That is a lock: nothing can swap the accessor out, redefine it or delete it once
 *    the component is built. Asserted through the descriptor *and* through an attempted reassignment, which
 *    throws in strict mode.
 *  - **The QUIRK, preserved**: the non-token branch calls `Object.prototype.toString()` **unbound**, so the
 *    result is always `'[object Object]'` regardless of what the accessor was installed on. The two cases
 *    that separate it from a correctly bound call are pinned: an object with a `Symbol.toStringTag`, and an
 *    array.
 *  - **`readInternalApi` type-checks the result** rather than returning it blindly, because a plain
 *    `toString` ignores its argument and hands back a string that would otherwise be mistaken for an API.
 *
 * Run: node core-api-handle.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { INTERNAL_API_TOKEN, installInternalApiHandle, readInternalApi } from '../src/chart/apiHandle.js';

// --- the token ------------------------------------------------------------------------------------
{
  // The literal, spelled out. Both halves of the protocol import this one definition -- before the module
  // existed, `chartControl.js` carried its own copy and the two could drift with nothing to catch it.
  assert.strictEqual(INTERNAL_API_TOKEN, 'ggwp');
  assert.strictEqual(typeof INTERNAL_API_TOKEN, 'string');
}

// --- the accessor ---------------------------------------------------------------------------------
{
  const internalApi = { __made: 'internal', privateEach: () => 'EACH' };
  const publicApi = { merge: () => 'MERGE' };
  const returned = installInternalApiHandle(publicApi, internalApi);

  assert.strictEqual(returned, publicApi, 'the public object is mutated and returned, not replaced');
  assert.strictEqual(publicApi.toString(INTERNAL_API_TOKEN), internalApi,
    'the token unlocks the internal API, by identity');
  assert.strictEqual(publicApi.toString('ggwp'), internalApi, 'and the literal works as well');
  assert.strictEqual(readInternalApi(publicApi), internalApi);
  // The rest of the public object is untouched.
  assert.strictEqual(publicApi.merge(), 'MERGE');
}
{
  // NOTHING ELSE UNLOCKS IT. The comparison is `===`, so a value that is loosely equal to the token, or
  // that stringifies to it, gets the string back like any other caller. `['ggwp'] == 'ggwp'` is true, which
  // is the case that makes the strictness load-bearing.
  const internalApi = { __made: 'internal' };
  const publicApi = installInternalApiHandle({}, internalApi);
  const rejected = [
    undefined, null, '', 'GGWP', 'Ggwp', ' ggwp', 'ggwp ', 'gg wp', 'ggwpp',
    ['ggwp'], { toString: () => 'ggwp' }, new String('ggwp'), 0, false,
  ];
  for (const argument of rejected) {
    assert.strictEqual(publicApi.toString(argument), '[object Object]',
      `${String(argument)} does not unlock the api`);
  }
  // No argument at all is the ordinary case, which is what makes the override safe to install.
  assert.strictEqual(publicApi.toString(), '[object Object]');
  assert.strictEqual(String(publicApi), '[object Object]', 'and implicit conversion is ordinary too');
  assert.strictEqual(`${publicApi}`, '[object Object]');
  // Only the FIRST argument is read, so a token in second place is not a token.
  assert.strictEqual(publicApi.toString('other', INTERNAL_API_TOKEN), '[object Object]');
  assert.strictEqual(publicApi.toString(INTERNAL_API_TOKEN, 'extra'), internalApi,
    'while extra arguments after the token are ignored');
}

// --- the camouflage -------------------------------------------------------------------------------
{
  const publicApi = installInternalApiHandle({}, {});
  // ZERO ARITY. `arguments[0]` rather than a named parameter, which is what keeps this equal to what a real
  // `toString` reports. `assert.ok(length >= 0)` would be true of any arity, so the exact value matters.
  assert.strictEqual(publicApi.toString.length, 0, 'a named parameter would be detectable');
  // NATIVE-LOOKING SOURCE, as the exact string. A partial job -- returning the class name, or the real
  // source with a note -- would still contain "[native code]" under a looser assertion.
  assert.strictEqual(String(publicApi.toString), 'function toString() { [native code] }');
  assert.strictEqual(publicApi.toString.toString(), 'function toString() { [native code] }');
  assert.strictEqual(publicApi.toString.toString(), Object.prototype.toString.toString(),
    'the same string a genuine native toString prints');
  // The stub is on the function, so it survives being read off and printed elsewhere.
  const detached = publicApi.toString;
  assert.strictEqual(`${detached}`, 'function toString() { [native code] }');
}
{
  // NOT ENUMERABLE, so the accessor does not show up in a console inspection, in `Object.keys`, in a spread
  // or in JSON -- which is the entire point of hiding the internal API here rather than on a property.
  const publicApi = installInternalApiHandle({ merge: () => 'MERGE' }, { __made: 'internal' });
  assert.deepStrictEqual(Object.keys(publicApi), ['merge']);
  assert.strictEqual(Object.keys(publicApi).includes('toString'), false);
  assert.deepStrictEqual(Object.keys({ ...publicApi }), ['merge'],
    'and a spread of the handle does not carry it either');
  assert.strictEqual(JSON.stringify(publicApi), '{}');
  for (const name in publicApi) assert.notStrictEqual(name, 'toString');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(publicApi, 'toString'), true,
    'but it IS an own property, shadowing the prototype');
}
{
  // THE LOCK. `Object.defineProperty` is called with only `value` and `enumerable`, so `writable` and
  // `configurable` default to false. Asserted through the descriptor and through the three things it
  // forbids -- all of which throw in a module's strict mode rather than failing silently.
  const internalApi = { __made: 'internal' };
  const publicApi = installInternalApiHandle({}, internalApi);
  const descriptor = Object.getOwnPropertyDescriptor(publicApi, 'toString');
  assert.deepStrictEqual(
    { writable: descriptor.writable, enumerable: descriptor.enumerable, configurable: descriptor.configurable },
    { writable: false, enumerable: false, configurable: false },
    'all three flags, not just the one that was named');
  assert.strictEqual(typeof descriptor.value, 'function');
  assert.strictEqual(descriptor.get, undefined, 'a value, not an accessor pair');

  assert.throws(() => { publicApi.toString = () => 'replaced'; }, TypeError,
    'cannot be reassigned');
  assert.throws(() => Object.defineProperty(publicApi, 'toString', { value: () => 'redefined' }),
    TypeError, 'cannot be redefined');
  assert.throws(() => { delete publicApi.toString; }, TypeError, 'cannot be deleted');
  assert.strictEqual(readInternalApi(publicApi), internalApi, 'and it still works afterwards');

  // Installing TWICE therefore throws rather than replacing the accessor, which is what makes the lock a
  // lock: a second component cannot take over the handle.
  assert.throws(() => installInternalApiHandle(publicApi, { __made: 'other' }), TypeError);
  assert.strictEqual(readInternalApi(publicApi), internalApi, 'the first internal API is still the one');
}
{
  // Each install closes over ITS OWN internal API, so two handles do not share one.
  const first = installInternalApiHandle({}, { __made: 'first' });
  const second = installInternalApiHandle({}, { __made: 'second' });
  assert.strictEqual(readInternalApi(first).__made, 'first');
  assert.strictEqual(readInternalApi(second).__made, 'second');
  assert.notStrictEqual(first.toString, second.toString, 'a fresh accessor per install');
}

// --- the preserved quirk --------------------------------------------------------------------------
{
  // QUIRK, PRESERVED. The non-token branch calls `Object.prototype.toString()` UNBOUND, so `this` is
  // `Object.prototype` and the answer is always `'[object Object]'` -- whatever it was installed on. A
  // correctly bound `Object.prototype.toString.call(publicApi)` agrees for a plain object, which is why the
  // two are indistinguishable in the ordinary case and why this needs the two cases where they diverge.
  const tagged = { [Symbol.toStringTag]: 'ChartApi' };
  installInternalApiHandle(tagged, { __made: 'internal' });
  assert.strictEqual(tagged.toString(), '[object Object]',
    'the tag is IGNORED, because `this` is Object.prototype rather than the object');
  // What a bound call would have said, for contrast. The divergence is the whole content of the quirk.
  assert.strictEqual(Object.prototype.toString.call(tagged), '[object ChartApi]');
  assert.notStrictEqual(tagged.toString(), Object.prototype.toString.call(tagged));

  // An array is the second divergence: bound it reports '[object Array]'.
  const arrayHandle = installInternalApiHandle([1, 2, 3], { __made: 'internal' });
  assert.strictEqual(arrayHandle.toString(), '[object Object]');
  assert.strictEqual(Object.prototype.toString.call(arrayHandle), '[object Array]');
  // ...and the token still works on it, so the quirk is confined to the other branch.
  assert.strictEqual(readInternalApi(arrayHandle).__made, 'internal');
}
{
  // The unbound call means the result does not depend on the receiver AT ALL: detaching the accessor and
  // calling it with no `this` still returns the same string rather than throwing.
  const publicApi = installInternalApiHandle({}, { __made: 'internal' });
  const detached = publicApi.toString;
  assert.strictEqual(detached(), '[object Object]', 'no `this` needed');
  assert.strictEqual(detached.call(null), '[object Object]');
  assert.strictEqual(detached.call([1, 2]), '[object Object]');
  // And the token branch does not depend on the receiver either, since it closes over the API.
  assert.strictEqual(detached.call(null, INTERNAL_API_TOKEN).__made, 'internal');
}

// --- readInternalApi ------------------------------------------------------------------------------
{
  // A PLAIN OBJECT gives `undefined`, not the string its own `toString` returns. The type check is what
  // buys that: a bare call would hand back `'[object Object]'` as though it were an API, and a caller
  // testing truthiness would believe it.
  assert.strictEqual(readInternalApi({}), undefined);
  assert.strictEqual(readInternalApi({ merge: () => 'MERGE' }), undefined);
  assert.strictEqual(readInternalApi([1, 2, 3]), undefined, 'an array stringifies too');
  assert.strictEqual(readInternalApi(new Date()), undefined);
  // An object whose `toString` returns a non-string is NOT filtered, because the check is on the result's
  // type rather than on the accessor having been installed. Recorded as observed: this is a lenient read,
  // and a caller passing an object with a hand-rolled `toString` gets whatever it returns.
  const impostor = { toString: () => ({ __made: 'not really an api' }) };
  assert.deepStrictEqual(readInternalApi(impostor), { __made: 'not really an api' });
  // The check is `typeof result === 'string'` specifically, not `typeof result === 'object'`. Anything that
  // is neither -- a function, a number, a boolean -- comes back as itself rather than being filtered out.
  // That is the difference between "reject strings" and "accept only objects", and the two readings agree
  // on every plain object, which is why these three cases are needed to separate them.
  const asFunction = () => 'an api that is callable';
  assert.strictEqual(readInternalApi({ toString: () => asFunction }), asFunction,
    'a function result is returned, not rejected');
  assert.strictEqual(readInternalApi({ toString: () => 42 }), 42);
  assert.strictEqual(readInternalApi({ toString: () => true }), true);
  // ...and `null` is returned as itself too, since `typeof null` is `'object'` and not `'string'`.
  assert.strictEqual(readInternalApi({ toString: () => null }), null);
}
{
  // The token is what `readInternalApi` passes, and it passes exactly one argument -- so an accessor that
  // read `arguments[1]` would not be reached by it.
  const seen = [];
  const probe = { toString(...args) { seen.push(args); return 'a string'; } };
  assert.strictEqual(readInternalApi(probe), undefined);
  assert.deepStrictEqual(seen, [[INTERNAL_API_TOKEN]]);
}
{
  // A round trip through both halves, which is how `chartControl.js:138` uses it.
  const internalApi = { privateEach: () => 'EACH', chartType: 'controller' };
  const publicApi = installInternalApiHandle({ merge: () => 'MERGE' }, internalApi);
  const recovered = readInternalApi(publicApi);
  assert.strictEqual(recovered, internalApi);
  assert.strictEqual(recovered.privateEach(), 'EACH');
  assert.strictEqual(recovered.chartType, 'controller');
}

console.log('MODULE: all assertions passed');
