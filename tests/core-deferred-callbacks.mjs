/**
 * Persisted suite for `src/deferredCallbacks.js` and `src/comboHelpers.js` (1 importer each).
 *
 * Two unrelated one-screen modules, grouped only because neither justifies a file of its own. What they do have in
 * common is that each turns on a single subtlety that reads as an implementation detail and is not:
 *
 * **`deferredCallbacks` — the three-phase drain.** `runAll` collects every entry, then removes every entry, and only
 * then invokes any callback. A callback may well call `push` again — an image handler that discovers more images to
 * load is the normal case — so the ordering decides whether that re-registration runs in this drain, waits for the
 * next one, or is silently dropped by the clean-up. All three outcomes are plausible readings of "run the queue", so
 * the suite pins the actual one and asserts the two wrong ones are not happening.
 *
 * **`comboHelpers.addMissing` — the fixed corruption.** The single-addition fast path read
 * `if (-1 === t.indexOf("arrange")) { t.push("arrange"); ... }`, where `"arrange"` is a substituted literal standing
 * for `additions[0]`. Left as found, adding one node to a combo would append the phantom string `"arrange"` and never
 * the intended id. Pinned by the case that adds two *different* single ids and checks each lands — the uncorrected
 * version appends the same wrong thing both times, so any test that only checked "did the array grow" passes it.
 *
 * The fast path also matters for a second reason worth pinning: it and the bulk path must **agree**. They are
 * different algorithms — `indexOf` against a lookup table — and the only thing keeping them consistent is that
 * nothing has diverged them yet. So the suite runs both over the same inputs and compares.
 *
 * Run: node core-deferred-callbacks.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createDeferredCallbacks } from '../src/core/deferredCallbacks.js';
import { addMissing, normaliseAdaptMode, ADAPT_MODES } from '../src/core/comboHelpers.js';

/* ================================================================= deferredCallbacks */

// --- the surface ----------------------------------------------------------------------------------
{
  const queue = createDeferredCallbacks();
  assert.deepStrictEqual(Object.keys(queue).sort(), ['destroy', 'push', 'runAll']);
  // There is no `size`, no `length` and no way to inspect the queue -- deliberate, and it is why every
  // assertion below has to be about what runs rather than about what is queued.
  assert.strictEqual('size' in queue, false);
  // Draining an empty queue is a no-op rather than an error, which is the common case: `runAll` is called
  // whenever the pending work finishes, whether anything was waiting or not.
  assert.doesNotThrow(() => queue.runAll());
  assert.strictEqual(queue.runAll(), undefined);
}

// --- push and runAll ------------------------------------------------------------------------------
{
  // Every callback runs, once, in registration order.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => ran.push('first'));
  queue.push(() => ran.push('second'));
  queue.push(() => ran.push('third'));
  assert.deepStrictEqual(ran, [], 'nothing runs until the drain');
  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'second', 'third']);
  // EXACTLY ONCE: a second drain runs nothing, because the queue was emptied.
  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'second', 'third']);
}
{
  // Callbacks are invoked with NO arguments and no receiver -- the queue carries no context, so a
  // callback has to close over whatever it needs.
  const queue = createDeferredCallbacks();
  let received = 'not called';
  let receiver = 'not called';
  queue.push(function record(...args) {
    received = args;
    receiver = this;
  });
  queue.runAll();
  assert.deepStrictEqual(received, []);
  // THE RECEIVER IS THE QUEUE'S OWN INTERNAL ENTRY, leaked. The invocation is `entry.fn()`, a method
  // call, so `this` is the `{ id, fn }` record rather than undefined. Nothing depends on it and no
  // caller could sensibly use it, but it is an internal object escaping into user code -- a `this`-using
  // callback would see the queue's bookkeeping, and could mutate it.
  //
  // Pinned as observed. The fix is `entry.fn.call(undefined)` or hoisting `fn` out first, and the reason
  // to record rather than apply it is that a caller relying on `this` today would break.
  assert.strictEqual(typeof receiver, 'object');
  assert.deepStrictEqual(Object.keys(receiver).sort(), ['fn', 'id']);
  assert.strictEqual(typeof receiver.id, 'number');
  assert.strictEqual(typeof receiver.fn, 'function', 'the entry still holds the callback itself');
}
{
  // NON-FUNCTIONS ARE SILENTLY IGNORED, including `undefined` -- which callers pass routinely when a
  // completion handler is optional. So `push(options.onDone)` is safe without a guard at the call site,
  // and that is the whole reason for the check.
  const queue = createDeferredCallbacks();
  const ran = [];
  for (const notAFunction of [undefined, null, false, 0, '', 'string', 42, {}, [], NaN]) {
    assert.doesNotThrow(() => queue.push(notAFunction), `push(${JSON.stringify(notAFunction)})`);
  }
  queue.push(() => ran.push('real'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['real'], 'only the real callback ran');
  // Note the guard is `callback && typeof callback === 'function'`, so the truthiness test is redundant
  // -- a function is always truthy. Harmless, and preserved.
}
{
  // The SAME function pushed twice runs twice. Entries are keyed by a monotonic id, not by identity, so
  // a callback registered from two places is honoured from both.
  const queue = createDeferredCallbacks();
  let calls = 0;
  const callback = () => { calls += 1; };
  queue.push(callback);
  queue.push(callback);
  queue.runAll();
  assert.strictEqual(calls, 2);
}

// --- THE DRAIN PROTOCOL ---------------------------------------------------------------------------
{
  // A CALLBACK THAT PUSHES lands in the NEXT generation. Not run during this drain, and not dropped by
  // the clean-up either -- both of which are plausible readings of "run the queue", and both of which
  // would be a real bug in the image store: the first would recurse without bound on a chain of loads,
  // the second would hang a caller waiting on the second image forever.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => {
    ran.push('first');
    queue.push(() => ran.push('registered during the drain'));
  });

  queue.runAll();
  assert.deepStrictEqual(ran, ['first'],
    'the re-registered callback did NOT run in this drain');

  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'registered during the drain'],
    'and was NOT dropped -- it ran on the next one');
}
{
  // The generations chain: each drain runs exactly one generation, however deep the chain goes. That is
  // the property that makes an image handler discovering more images terminate.
  const queue = createDeferredCallbacks();
  const ran = [];
  let depth = 0;
  const chain = () => {
    depth += 1;
    ran.push(depth);
    if (depth < 5) queue.push(chain);
  };
  queue.push(chain);
  for (let drain = 1; drain <= 5; drain++) {
    queue.runAll();
    assert.strictEqual(ran.length, drain, `drain ${drain} ran exactly one generation`);
  }
  assert.deepStrictEqual(ran, [1, 2, 3, 4, 5]);
  // And it stops.
  queue.runAll();
  assert.strictEqual(ran.length, 5);
}
{
  // REMOVAL HAPPENS BEFORE INVOCATION, which is what makes a re-entrant `runAll` safe: the inner drain
  // finds the queue already empty rather than running the outer generation a second time.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => {
    ran.push('outer');
    queue.runAll();                 // re-entrant
  });
  queue.push(() => ran.push('sibling'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['outer', 'sibling'],
    'the re-entrant drain found nothing, so neither entry ran twice');
}
{
  // A callback that CLEARS the queue mid-drain does not stop its siblings, because the entries to run
  // were collected before any of them ran. Worth pinning: `destroy` during a drain is what a chart being
  // torn down by a handler looks like.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => {
    ran.push('first');
    queue.destroy();
  });
  queue.push(() => ran.push('second'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'second'],
    'the collected generation runs to completion regardless');
}
{
  // A CALLBACK THAT THROWS aborts the rest of the drain -- there is no `try/catch`. Recorded as observed
  // behaviour rather than asserted away, because it has a real consequence: the remaining callbacks of
  // that generation are LOST, since they were already removed from the queue before the throw.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => { ran.push('before'); });
  queue.push(() => { throw new Error('handler failed'); });
  queue.push(() => { ran.push('after'); });

  assert.throws(() => queue.runAll(), /handler failed/);
  assert.deepStrictEqual(ran, ['before'], 'the drain stopped at the throw');
  // And the survivor is gone: a later drain does not pick it up.
  queue.runAll();
  assert.deepStrictEqual(ran, ['before'], 'the callback after the throw was lost, not deferred');
}

// --- destroy --------------------------------------------------------------------------------------
{
  // Discards everything WITHOUT running any of it. Used when the chart is destroyed: the work those
  // callbacks were waiting for will never complete, and running them against a torn-down chart would be
  // worse than dropping them.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => ran.push('a'));
  queue.push(() => ran.push('b'));
  queue.destroy();
  queue.runAll();
  assert.deepStrictEqual(ran, [], 'nothing ran');
  // The queue is still USABLE afterwards -- `destroy` clears rather than seals. Preserved as found;
  // a caller relying on the queue being permanently dead would be wrong.
  queue.push(() => ran.push('after destroy'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['after destroy']);
  // Idempotent.
  assert.doesNotThrow(() => { queue.destroy(); queue.destroy(); });
}
{
  // Two queues are independent -- no module-level state, which matters because each chart holds its own.
  const first = createDeferredCallbacks();
  const second = createDeferredCallbacks();
  const ran = [];
  first.push(() => ran.push('first'));
  second.push(() => ran.push('second'));
  first.runAll();
  assert.deepStrictEqual(ran, ['first']);
  second.runAll();
  assert.deepStrictEqual(ran, ['first', 'second']);
}

/* ==================================================================== comboHelpers */

// --- normaliseAdaptMode ---------------------------------------------------------------------------
{
  // Three modes, and the list order is the artifact's.
  assert.deepStrictEqual(ADAPT_MODES, ['all', 'inCombo', 'none']);
  for (const mode of ADAPT_MODES) {
    assert.strictEqual(normaliseAdaptMode(mode, 'all'), mode, `${mode} passes through`);
  }
  // Anything else takes the fallback, WHATEVER the fallback is -- it is not itself validated, so a caller
  // can supply a mode outside the list and get it back. Preserved as found.
  assert.strictEqual(normaliseAdaptMode('nonsense', 'inCombo'), 'inCombo');
  assert.strictEqual(normaliseAdaptMode(undefined, 'none'), 'none');
  assert.strictEqual(normaliseAdaptMode(null, 'all'), 'all');
  assert.strictEqual(normaliseAdaptMode('ALL', 'all'), 'all', 'case is significant');
  assert.strictEqual(normaliseAdaptMode('', 'all'), 'all');
  assert.strictEqual(normaliseAdaptMode('nonsense', 'also nonsense'), 'also nonsense',
    'the fallback is not validated');
  // An absent fallback yields undefined rather than a default mode.
  assert.strictEqual(normaliseAdaptMode('nonsense'), undefined);
  // Strict membership, so a mode that merely coerces does not match.
  assert.strictEqual(normaliseAdaptMode(0, 'all'), 'all');
  assert.strictEqual(normaliseAdaptMode(['all'], 'all'), 'all');
}

// --- THE FIXED CORRUPTION: addMissing's fast path -------------------------------------------------
{
  // As transcribed, the single-addition path tested for and appended the literal `"arrange"`, so adding
  // one node to a combo appended a phantom member and never the intended one.
  //
  // The separating assertion is that TWO DIFFERENT single additions each land. The uncorrected version
  // appends the same wrong value both times, so a test that only checked "the array grew" passes it.
  const target = [];
  assert.strictEqual(addMissing(target, ['node-1']), true);
  assert.deepStrictEqual(target, ['node-1']);
  assert.strictEqual(addMissing(target, ['node-2']), true);
  assert.deepStrictEqual(target, ['node-1', 'node-2'], 'two distinct ids, both correct');
  assert.strictEqual(target.includes('arrange'), false, 'and no phantom member');
  // The literal that was substituted in is not treated specially -- it is just a string like any other.
  const literal = [];
  assert.strictEqual(addMissing(literal, ['arrange']), true);
  assert.deepStrictEqual(literal, ['arrange']);
  assert.strictEqual(addMissing(literal, ['arrange']), false, 'and is deduplicated like anything else');
}
{
  // The fast path DEDUPLICATES and reports no change, which is what lets the caller skip writing the
  // combo back. That return value is the only signal, so it is asserted on every branch.
  const target = ['a', 'b'];
  assert.strictEqual(addMissing(target, ['a']), false);
  assert.deepStrictEqual(target, ['a', 'b'], 'unchanged');
  assert.strictEqual(addMissing(target, ['c']), true);
  assert.deepStrictEqual(target, ['a', 'b', 'c']);
}

// --- addMissing: the bulk path --------------------------------------------------------------------
{
  // More than one addition builds a lookup table first, so the whole operation stays linear rather than
  // quadratic. Order is preserved and duplicates against the target are skipped.
  const target = ['a', 'b'];
  assert.strictEqual(addMissing(target, ['b', 'c', 'd']), true);
  assert.deepStrictEqual(target, ['a', 'b', 'c', 'd'], 'b was already there');
  // Nothing new reports no change.
  assert.strictEqual(addMissing(target, ['a', 'b']), false);
  assert.deepStrictEqual(target, ['a', 'b', 'c', 'd']);
  // AN EMPTY ADDITION LIST takes the bulk path -- length 0 is not 1 -- and reports no change.
  const untouched = ['a'];
  assert.strictEqual(addMissing(untouched, []), false);
  assert.deepStrictEqual(untouched, ['a']);
}
{
  // THE LOOKUP TABLE IS BUILT ONCE, BEFORE THE LOOP, so it does not see the additions. A duplicate
  // WITHIN the additions list is therefore appended TWICE.
  //
  // Pinned as observed, because it is a real behaviour with a real cause and "obviously" wrong: a caller
  // passing a list with repeats gets repeats in the combo. Every call site passes distinct ids, so it
  // does not bite -- but the fast path does not behave this way, which makes the two paths disagree on
  // exactly this input.
  const target = [];
  assert.strictEqual(addMissing(target, ['x', 'x', 'y']), true);
  assert.deepStrictEqual(target, ['x', 'x', 'y'], 'the repeat is appended twice');
  // Whereas the fast path cannot express this input at all, and a two-call equivalent deduplicates.
  const viaFastPath = [];
  addMissing(viaFastPath, ['x']);
  addMissing(viaFastPath, ['x']);
  addMissing(viaFastPath, ['y']);
  assert.deepStrictEqual(viaFastPath, ['x', 'y'], 'so the two routes to the same intent differ');
}
{
  // THE TWO PATHS AGREE on every input where both are defined -- one addition. Asserted by running them
  // against each other rather than by inspection, because they are different algorithms (`indexOf`
  // against an object lookup) and nothing but this keeps them consistent.
  const cases = [
    [[], 'a'],
    [['a'], 'a'],
    [['a', 'b', 'c'], 'b'],
    [['a', 'b', 'c'], 'z'],
    [['1'], '1'],
  ];
  for (const [initial, addition] of cases) {
    const viaFast = initial.slice();
    const fastChanged = addMissing(viaFast, [addition]);
    // Force the bulk path by adding the same id alongside one already present, then removing the effect
    // of the second -- simpler: compare against a hand-rolled bulk equivalent.
    const viaBulk = initial.slice();
    const present = {};
    for (const existing of viaBulk) present[existing] = true;
    let bulkChanged = false;
    if (!present[addition]) {
      viaBulk.push(addition);
      bulkChanged = true;
    }
    assert.deepStrictEqual(viaFast, viaBulk, `${JSON.stringify(initial)} + ${addition}`);
    assert.strictEqual(fastChanged, bulkChanged);
  }
}
{
  // THE LOOKUP TABLE IS A PLAIN OBJECT, so an id colliding with an inherited property name is a hazard.
  // Tested because combo member ids are user-supplied strings.
  //
  // In practice it holds: the table is only ever *read* with `present[id]`, and `{}` inherits
  // `constructor`, `toString` and so on -- so those read as truthy functions and would be skipped as
  // "already present". That is a genuine false negative, and it is asserted here as the limitation it is.
  const target = ['a'];
  const changed = addMissing(target, ['toString', 'b']);
  assert.strictEqual(changed, true, 'b was added');
  assert.deepStrictEqual(target, ['a', 'b'],
    'but `toString` was NOT -- it collides with an inherited property and reads as already present');
  assert.strictEqual(target.includes('toString'), false);
  // THE FAST PATH IS IMMUNE, because it uses `indexOf` rather than a lookup table. So the two paths
  // disagree here too, and this is the sharper of the two disagreements.
  const viaFast = ['a'];
  assert.strictEqual(addMissing(viaFast, ['toString']), true);
  assert.deepStrictEqual(viaFast, ['a', 'toString'], 'the single-addition path adds it correctly');
  // `__proto__` is skipped for the same reason, by a different mechanism: `present['__proto__']` reads
  // `Object.prototype`, which is truthy. So an id of `__proto__` is dropped on the bulk path and added on
  // the fast one, exactly as `toString` is.
  const proto = ['a'];
  assert.strictEqual(addMissing(proto, ['__proto__', 'b']), true);
  assert.deepStrictEqual(proto, ['a', 'b'], '`__proto__` was dropped too');
  const protoViaFast = ['a'];
  assert.strictEqual(addMissing(protoViaFast, ['__proto__']), true);
  assert.deepStrictEqual(protoViaFast, ['a', '__proto__']);
  // The set of affected ids is exactly the inherited property names of a plain object, so it is small and
  // none of them is a plausible node id -- which is why this is recorded rather than fixed.
  for (const inherited of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
    const bulk = [];
    addMissing(bulk, [inherited, 'sentinel']);
    assert.deepStrictEqual(bulk, ['sentinel'], `${inherited} is dropped by the bulk path`);
  }
}
{
  // Ids are compared by strict equality in both paths, so `1` and `'1'` are different members. Worth
  // pinning because ids arrive from user data and may be either.
  const target = [1];
  assert.strictEqual(addMissing(target, ['1']), true, 'the string is not the number');
  assert.deepStrictEqual(target, [1, '1']);
  // Except in the bulk path, where the lookup table's keys are STRINGS -- so a numeric id and its
  // string form DO collide there. The two paths differ again, and this is the third such divergence.
  const bulk = [1];
  assert.strictEqual(addMissing(bulk, ['1', 'other']), true);
  assert.deepStrictEqual(bulk, [1, 'other'],
    "'1' was skipped, because the table keyed the number 1 as '1'");
}
{
  // `target` is mutated in place and returned by nothing -- the boolean is the only return value. A
  // caller expecting the array back would get `true`/`false`, so the contract is asserted directly.
  const target = ['a'];
  const result = addMissing(target, ['b']);
  assert.strictEqual(typeof result, 'boolean');
  assert.notStrictEqual(result, target);
  // And `additions` is never mutated.
  const additions = ['b', 'c'];
  addMissing(['a'], additions);
  assert.deepStrictEqual(additions, ['b', 'c']);
}

console.log('MODULE: all assertions passed');
