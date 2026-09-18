/**
 * Persisted suite for `src/events.js` (4 importers).
 *
 * Small module, and almost every assertion is about a *convention* rather than arithmetic — which is
 * exactly the kind of thing a rewrite would quietly change. The four that matter most:
 *
 *  1. **Handlers are stored in a Map keyed by the handler itself**, so registering the same function
 *     twice is a no-op. An array-backed emitter would call it twice.
 *  2. **`off` treats any falsy event name as "clear everything".** `on('')` registers under the empty
 *     string, but `off('')` wipes every handler for every event rather than that one. Flagged in the
 *     source; pinned here in both directions.
 *  3. **`fire` on the bus has a specific order** — internal, then the public `all` channel, then the
 *     public named channel — and `all` receives a *wrapper* `{ name, event }` rather than the event.
 *  4. **A throwing handler stops the ones after it**, and there is no try/catch anywhere. Firing is not
 *     isolated.
 *
 * Run: node core-events.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { EventEmitter, createEventBus, nullEventBus } from '../src/core/events.js';

/** A handler that records the events it received, with a stable identity. */
const recorder = () => {
  const received = [];
  const handler = event => received.push(event);
  handler.received = received;
  return handler;
};

// --- EventEmitter: registration -------------------------------------------------------------------
{
  const emitter = new EventEmitter();
  assert.ok(emitter.handlersByEvent instanceof Map, 'a Map of event name -> handlers');
  assert.strictEqual(emitter.handlersByEvent.size, 0);
}
{
  // A handler receives the fired event, and only for its own event name.
  const emitter = new EventEmitter();
  const onTick = recorder();
  const onTock = recorder();
  emitter.on('tick', onTick);
  emitter.on('tock', onTock);

  emitter.fire('tick', { n: 1 });
  assert.deepStrictEqual(onTick.received, [{ n: 1 }]);
  assert.deepStrictEqual(onTock.received, [], 'a different event is not delivered');
}
{
  // REGISTERING THE SAME FUNCTION TWICE IS A NO-OP, because the Map is keyed by the handler. An
  // array-backed emitter would call it twice, which is the plausible alternative implementation.
  const emitter = new EventEmitter();
  const handler = recorder();
  emitter.on('tick', handler);
  emitter.on('tick', handler);
  emitter.on('tick', handler);
  emitter.fire('tick', 'once');
  assert.deepStrictEqual(handler.received, ['once'], 'called exactly once');
  assert.strictEqual(emitter.handlersByEvent.get('tick').size, 1, 'and stored once');
}
{
  // TWO DISTINCT FUNCTIONS BOTH REGISTER, even if they are structurally identical -- identity is the key,
  // not behaviour. This is the other half of the deduplication claim.
  const emitter = new EventEmitter();
  let calls = 0;
  emitter.on('tick', () => { calls += 1; });
  emitter.on('tick', () => { calls += 1; });
  emitter.fire('tick');
  assert.strictEqual(calls, 2, 'two separate closures are two handlers');
}
{
  // Handlers fire in REGISTRATION ORDER, which is Map insertion order. Not guaranteed by "a Map" in the
  // abstract, so worth pinning -- a Set or object-keyed store would behave differently for numeric-ish keys.
  const emitter = new EventEmitter();
  const order = [];
  emitter.on('tick', () => order.push('first'));
  emitter.on('tick', () => order.push('second'));
  emitter.on('tick', () => order.push('third'));
  emitter.fire('tick');
  assert.deepStrictEqual(order, ['first', 'second', 'third']);
}
{
  // A NON-FUNCTION IS IGNORED rather than stored or thrown on -- so a mistyped handler fails silently at
  // registration instead of at fire time.
  const emitter = new EventEmitter();
  [null, undefined, 'handler', 42, {}, [], true].forEach(notAFunction => {
    emitter.on('tick', notAFunction);
  });
  assert.strictEqual(emitter.handlersByEvent.size, 0, 'no event bucket was even created');
  assert.doesNotThrow(() => emitter.fire('tick'), 'and firing is still safe');
}
{
  // Firing an event with no handlers is a no-op, and does not create a bucket.
  const emitter = new EventEmitter();
  assert.doesNotThrow(() => emitter.fire('never'));
  assert.strictEqual(emitter.handlersByEvent.size, 0);
  // Nor does firing with no event argument at all -- handlers receive `undefined`.
  const handler = recorder();
  emitter.on('tick', handler);
  emitter.fire('tick');
  assert.deepStrictEqual(handler.received, [undefined]);
  //
  // TWO EQUIVALENT MUTANTS, recorded rather than chased. Both `fire` and `off` guard with
  // `if (!handlers) return;` before touching the bucket, and replacing either with
  // `get(eventName) || new Map()` cannot be separated: iterating an empty Map calls nothing, and
  // deleting from or clearing a throwaway Map has no effect on anything reachable. The guards save an
  // allocation, not a behaviour. The allocation is not observable either -- it is a local that becomes
  // garbage immediately, with no counter and no side effect to measure.
}
{
  // A THIRD EQUIVALENT MUTANT, and this one is only equivalent because of how `on` stores handlers.
  //
  // `fire` iterates with `handlers.forEach(handler => handler(event))`, taking the Map's VALUE. Switching
  // it to use the KEY -- `forEach((handler, key) => key(event))` -- is indistinguishable, because `on`
  // does `handlers.set(handler, handler)`, so key and value are the same function for every entry.
  //
  // Worth recording rather than dismissing: the equivalence is a property of the PAIR, not of `fire`. If
  // `on` ever stored something else as the key -- a token, a wrapper, a symbol -- the two readings would
  // diverge instantly and silently. The duplicate-registration test above is what pins the key choice, so
  // the two assertions together are what make this safe.
  const emitter = new EventEmitter();
  const handler = recorder();
  emitter.on('tick', handler);
  const bucket = emitter.handlersByEvent.get('tick');
  assert.strictEqual([...bucket.keys()][0], [...bucket.values()][0],
    'the handler is stored as both key and value');
  assert.strictEqual([...bucket.keys()][0], handler);
}
{
  // The event is passed by reference, not copied, so handlers see the same object and one can observe
  // another's mutation. Pinned because a defensive copy would be an easy "improvement" that changes this.
  const emitter = new EventEmitter();
  const event = { count: 0 };
  emitter.on('tick', received => { received.count += 1; });
  const second = recorder();
  emitter.on('tick', second);
  emitter.fire('tick', event);
  assert.strictEqual(second.received[0], event, 'the same object');
  assert.strictEqual(event.count, 1, 'and the first handler\'s mutation is visible');
}

// --- EventEmitter: off ----------------------------------------------------------------------------
{
  // `off(name, handler)` removes exactly that one, leaving its siblings.
  const emitter = new EventEmitter();
  const kept = recorder();
  const removed = recorder();
  emitter.on('tick', kept);
  emitter.on('tick', removed);
  emitter.off('tick', removed);
  emitter.fire('tick', 'after');
  assert.deepStrictEqual(kept.received, ['after']);
  assert.deepStrictEqual(removed.received, [], 'the removed handler is silent');
}
{
  // `off(name)` clears every handler for that event, and leaves other events alone.
  const emitter = new EventEmitter();
  const onTick = recorder();
  const onTock = recorder();
  emitter.on('tick', onTick);
  emitter.on('tick', recorder());
  emitter.on('tock', onTock);
  emitter.off('tick');
  emitter.fire('tick', 'x');
  emitter.fire('tock', 'y');
  assert.deepStrictEqual(onTick.received, []);
  assert.deepStrictEqual(onTock.received, ['y'], 'the other event survives');
}
{
  // `off()` with no arguments clears EVERY handler on EVERY event.
  const emitter = new EventEmitter();
  const first = recorder();
  const second = recorder();
  emitter.on('a', first);
  emitter.on('b', second);
  emitter.off();
  emitter.fire('a', 1);
  emitter.fire('b', 2);
  assert.deepStrictEqual(first.received, []);
  assert.deepStrictEqual(second.received, []);
}
{
  // CLEARING EMPTIES THE BUCKETS BUT KEEPS THEM. `handlersByEvent` retains a key for every event ever
  // registered, so the map grows monotonically with distinct event names. Pinned as the actual behaviour
  // -- deleting the keys would be tidier and is not what happens.
  const emitter = new EventEmitter();
  emitter.on('a', recorder());
  emitter.off();
  assert.strictEqual(emitter.handlersByEvent.has('a'), true, 'the bucket is still there');
  assert.strictEqual(emitter.handlersByEvent.get('a').size, 0, 'but empty');
  // And re-registering reuses it rather than replacing it.
  const bucket = emitter.handlersByEvent.get('a');
  emitter.on('a', recorder());
  assert.strictEqual(emitter.handlersByEvent.get('a'), bucket, 'the same Map object');
}
{
  // THE FALSY-NAME ASYMMETRY. `on('')` registers under the empty string, but `off('')` takes the
  // "clear everything" branch -- it does not remove that handler, it removes them all.
  //
  // So a caller holding a computed event name that comes back empty unsubscribes the whole emitter rather
  // than nothing. Transcribed: no call site passes a falsy name, so there is no evidence about intent.
  const emitter = new EventEmitter();
  const onEmpty = recorder();
  const onOther = recorder();
  emitter.on('', onEmpty);
  emitter.on('other', onOther);
  emitter.fire('', 'delivered');
  assert.deepStrictEqual(onEmpty.received, ['delivered'], 'the empty name is a real event name');

  emitter.off('');
  emitter.fire('', 'again');
  emitter.fire('other', 'again');
  assert.deepStrictEqual(onEmpty.received, ['delivered'], "off('') removed it");
  assert.deepStrictEqual(onOther.received, [], "...and everything else too");
}
{
  // Every falsy name takes the same branch, and a handler argument does NOT rescue it -- the check happens
  // before `handler` is consulted.
  [0, null, undefined, false, NaN].forEach(falsyName => {
    const emitter = new EventEmitter();
    const survivor = recorder();
    emitter.on('kept', survivor);
    emitter.off(falsyName, survivor);
    emitter.fire('kept', 'x');
    assert.deepStrictEqual(survivor.received, [], `off(${String(falsyName)}, handler) still wiped it`);
  });
}
{
  // `off` on an unknown event, or with a handler that was never registered, is a safe no-op.
  const emitter = new EventEmitter();
  const handler = recorder();
  emitter.on('tick', handler);
  assert.doesNotThrow(() => emitter.off('nosuch'));
  assert.doesNotThrow(() => emitter.off('nosuch', handler));
  assert.doesNotThrow(() => emitter.off('tick', recorder()));
  emitter.fire('tick', 'still here');
  assert.deepStrictEqual(handler.received, ['still here'], 'nothing was disturbed');
}
{
  // Re-registering after removal works, so `off` does not blacklist a handler.
  const emitter = new EventEmitter();
  const handler = recorder();
  emitter.on('tick', handler);
  emitter.off('tick', handler);
  emitter.on('tick', handler);
  emitter.fire('tick', 'back');
  assert.deepStrictEqual(handler.received, ['back']);
}

// --- EventEmitter: firing is not isolated ---------------------------------------------------------
{
  // A THROWING HANDLER PROPAGATES AND STOPS THE ONES AFTER IT. There is no try/catch anywhere in the
  // module, so `fire` is not isolated. Pinned because "one bad listener cannot break the others" is a
  // reasonable assumption about an event emitter and it is false here.
  const emitter = new EventEmitter();
  const order = [];
  emitter.on('tick', () => { order.push('before'); throw new Error('boom'); });
  emitter.on('tick', () => order.push('after'));
  assert.throws(() => emitter.fire('tick'), /boom/);
  assert.deepStrictEqual(order, ['before'], 'the later handler never ran');
  // The emitter is still usable afterwards -- the throw does not corrupt its state.
  emitter.off('tick');
  const recovered = recorder();
  emitter.on('tick', recovered);
  emitter.fire('tick', 'ok');
  assert.deepStrictEqual(recovered.received, ['ok']);
}
{
  // REMOVING A NOT-YET-CALLED HANDLER DURING A FIRE PREVENTS IT RUNNING, because `Map.forEach` visits live
  // entries. So an unsubscribe from inside a handler takes effect immediately, in the same fire.
  const emitter = new EventEmitter();
  const order = [];
  const second = () => order.push('second');
  emitter.on('tick', () => { order.push('first'); emitter.off('tick', second); });
  emitter.on('tick', second);
  emitter.fire('tick');
  assert.deepStrictEqual(order, ['first'], 'the unsubscribed handler was skipped');
}
{
  // ADDING A HANDLER DURING A FIRE DOES CALL IT IN THE SAME FIRE -- also `Map.forEach` semantics, and the
  // opposite of the removal case. Worth pinning as the pair, since together they describe the whole
  // re-entrancy behaviour and neither is obvious.
  const emitter = new EventEmitter();
  const order = [];
  emitter.on('tick', () => {
    order.push('first');
    emitter.on('tick', () => order.push('added'));
  });
  emitter.on('tick', () => order.push('second'));
  emitter.fire('tick');
  assert.deepStrictEqual(order, ['first', 'second', 'added'], 'the newly added handler ran last');
}
{
  // `off()` from inside a handler stops the remaining ones, which follows from the two above but is the
  // case a "remove all my listeners" handler would actually hit.
  const emitter = new EventEmitter();
  const order = [];
  emitter.on('tick', () => { order.push('first'); emitter.off(); });
  emitter.on('tick', () => order.push('second'));
  emitter.fire('tick');
  assert.deepStrictEqual(order, ['first']);
}
{
  // A handler that fires the same event recurses -- there is no re-entrancy guard. Bounded here so the
  // test terminates; the point is that nothing prevents it.
  const emitter = new EventEmitter();
  let depth = 0;
  emitter.on('tick', () => {
    depth += 1;
    if (depth < 3) emitter.fire('tick');
  });
  emitter.fire('tick');
  assert.strictEqual(depth, 3, 'no re-entrancy guard');
}

// --- createEventBus -------------------------------------------------------------------------------
{
  // The bus exposes exactly six methods -- three public, three private.
  const bus = createEventBus();
  assert.deepStrictEqual(Object.keys(bus).sort(),
    ['fire', 'off', 'on', 'privateFire', 'privateOff', 'privateOn']);
}
{
  // THE TWO CHANNELS ARE SEPARATE. A public handler does not see a private fire, and a private handler
  // does not see a public registration.
  const bus = createEventBus();
  const publicHandler = recorder();
  const privateHandler = recorder();
  bus.on('tick', publicHandler);
  bus.privateOn('tick', privateHandler);

  bus.privateFire('tick', 'private only');
  assert.deepStrictEqual(privateHandler.received, ['private only']);
  assert.deepStrictEqual(publicHandler.received, [], 'the public channel saw nothing');
}
{
  // THE FIRE ORDER: internal, then the public `all` channel, then the public named channel. Pinned
  // because a consumer listening on both `all` and a specific name observes the order, and because the
  // internal channel going first means engine handlers can adjust state before consumers see it.
  const bus = createEventBus();
  const order = [];
  bus.privateOn('tick', () => order.push('internal'));
  bus.on('all', () => order.push('all'));
  bus.on('tick', () => order.push('named'));
  bus.fire('tick', {});
  assert.deepStrictEqual(order, ['internal', 'all', 'named']);
}
{
  // `all` RECEIVES A WRAPPER, not the event: `{ name, event }`. The named channel receives the event
  // itself. Getting this backwards would silently give `all` subscribers the wrong shape.
  const bus = createEventBus();
  const onAll = recorder();
  const onNamed = recorder();
  bus.on('all', onAll);
  bus.on('tick', onNamed);
  const event = { value: 7 };
  bus.fire('tick', event);

  assert.deepStrictEqual(onAll.received, [{ name: 'tick', event }]);
  assert.strictEqual(onAll.received[0].event, event, 'the wrapper carries the original by reference');
  assert.deepStrictEqual(onNamed.received, [event]);
  assert.strictEqual(onNamed.received[0], event, 'the named channel gets the event itself');
}
{
  // A PUBLIC FIRE ALSO REACHES THE INTERNAL CHANNEL, so engine code can listen once and see both its own
  // messages and consumer-visible ones.
  const bus = createEventBus();
  const internalHandler = recorder();
  bus.privateOn('tick', internalHandler);
  bus.fire('tick', 'public');
  assert.deepStrictEqual(internalHandler.received, ['public']);
}
{
  // `privateFire` DOES NOT EMIT `all`, which is the whole difference between the two fire methods --
  // internal traffic stays invisible to consumers.
  const bus = createEventBus();
  const onAll = recorder();
  const onNamed = recorder();
  bus.on('all', onAll);
  bus.on('tick', onNamed);
  bus.privateFire('tick', 'internal');
  assert.deepStrictEqual(onAll.received, [], 'no all event');
  assert.deepStrictEqual(onNamed.received, [], 'and no public delivery');
}
{
  // `off` and `privateOff` are likewise separate: unsubscribing publicly leaves the private handler.
  const bus = createEventBus();
  const publicHandler = recorder();
  const privateHandler = recorder();
  bus.on('tick', publicHandler);
  bus.privateOn('tick', privateHandler);

  bus.off('tick');
  bus.fire('tick', 'after');
  assert.deepStrictEqual(publicHandler.received, [], 'public handler gone');
  assert.deepStrictEqual(privateHandler.received, ['after'], 'private handler untouched');

  bus.privateOff('tick');
  bus.fire('tick', 'later');
  assert.deepStrictEqual(privateHandler.received, ['after'], 'now it is gone too');
}
{
  // `off()` on the bus clears only the public channel, including the `all` subscription.
  const bus = createEventBus();
  const onAll = recorder();
  const privateHandler = recorder();
  bus.on('all', onAll);
  bus.privateOn('tick', privateHandler);
  bus.off();
  bus.fire('tick', 'x');
  assert.deepStrictEqual(onAll.received, [], 'all was cleared');
  assert.deepStrictEqual(privateHandler.received, ['x'], 'the private channel is unaffected');
}
{
  // Each bus is independent -- two buses share no state.
  const first = createEventBus();
  const second = createEventBus();
  const handler = recorder();
  first.on('tick', handler);
  second.fire('tick', 'other bus');
  assert.deepStrictEqual(handler.received, [], 'no crosstalk');
}
{
  // The same handler on both channels is called twice by a public fire -- once per channel -- because the
  // two emitters deduplicate independently.
  const bus = createEventBus();
  const handler = recorder();
  bus.on('tick', handler);
  bus.privateOn('tick', handler);
  bus.fire('tick', 'both');
  assert.deepStrictEqual(handler.received, ['both', 'both'], 'once per channel');
}
{
  // Firing `all` directly is possible and is NOT wrapped -- `all` is an ordinary event name that the bus
  // happens to also emit. Recorded because it is a surprising consequence of the design.
  const bus = createEventBus();
  const onAll = recorder();
  bus.on('all', onAll);
  bus.fire('all', { raw: true });
  // The wrapper for the `all` fire itself, then the direct delivery.
  assert.deepStrictEqual(onAll.received, [
    { name: 'all', event: { raw: true } },
    { raw: true },
  ], 'both the wrapper and the raw event, in that order');
}

// --- nullEventBus ---------------------------------------------------------------------------------
{
  // A drop-in replacement with the same six methods, all no-ops returning undefined.
  assert.deepStrictEqual(Object.keys(nullEventBus).sort(),
    ['fire', 'off', 'on', 'privateFire', 'privateOff', 'privateOn'],
    'the same surface as createEventBus');
  // Every method of a real bus is present on the null bus, which is what "drop-in" requires.
  Object.keys(createEventBus()).forEach(method => {
    assert.strictEqual(typeof nullEventBus[method], 'function', `${method} exists`);
  });
}
{
  // It discards everything: registering then firing calls nothing, and nothing throws.
  const handler = recorder();
  assert.strictEqual(nullEventBus.on('tick', handler), undefined);
  assert.strictEqual(nullEventBus.privateOn('tick', handler), undefined);
  assert.strictEqual(nullEventBus.fire('tick', { n: 1 }), undefined);
  assert.strictEqual(nullEventBus.privateFire('tick', { n: 2 }), undefined);
  assert.strictEqual(nullEventBus.off('tick', handler), undefined);
  assert.strictEqual(nullEventBus.privateOff(), undefined);
  assert.deepStrictEqual(handler.received, [], 'never called');
}
{
  // It is a SHARED SINGLETON, not a factory, so it holds no per-instance state -- which is safe precisely
  // because it stores nothing. Pinned so nobody adds state to it.
  assert.strictEqual(typeof nullEventBus, 'object');
  assert.ok(!('handlersByEvent' in nullEventBus), 'no storage');
  // Calling it many times cannot accumulate anything observable.
  for (let at = 0; at < 100; at += 1) nullEventBus.on('tick', () => {});
  assert.deepStrictEqual(Object.keys(nullEventBus).sort(),
    ['fire', 'off', 'on', 'privateFire', 'privateOff', 'privateOn'], 'still just the methods');
}

console.log('MODULE: all assertions passed');
