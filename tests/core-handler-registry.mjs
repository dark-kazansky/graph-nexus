/**
 * Persisted suite for `src/handlerRegistry.js` (3 importers, 129 lines).
 *
 * A bind/trigger registry with error capture. Small and self-contained, but four of its behaviours are the kind
 * a reasonable refactor would change without noticing:
 *
 *  1. **`suppress` is PER REGISTRY.** The artifact used a module-level flag shared by every registry, so
 *     suppressing one suppressed them all. That is a DELIBERATE DEVIATION, and the suite pins the independence
 *     directly — it is the whole reason the deviation was made.
 *  2. **Mutating the bindings during dispatch is safe**: a handler that unbinds mid-dispatch does not cause the
 *     next handler to be skipped, and one that binds is not run until the next trigger. See the note on
 *     `slice()` below -- the guarantee is real, but it does not come from where the code suggests.
 *  3. **Every handler runs even when an earlier one returns truthy**, and even when an earlier one throws.
 *     `consumed = handler(...) || consumed` puts the call on the left of the `||`, so it is never short-circuited.
 *  4. **`trigger` returns the truthy VALUE, not `true`.** The doc comment says "returns true"; it actually
 *     returns whatever the handler gave, which callers using `=== true` would get wrong.
 *
 * `console.log` is captured rather than stubbed away, because the error path's only outward signal is that line.
 *
 * Run: node core-handler-registry.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  log, forEachEventName, createHandlerRegistry, nullHandlerRegistry,
} from '../src/core/handlerRegistry.js';

/** Runs `work` with `console.log` captured, returning the lines it wrote. */
const capturingLog = (work) => {
  const lines = [];
  const original = console.log;
  console.log = (...parts) => lines.push(parts.join(' '));
  try {
    return { result: work(), lines };
  } finally {
    console.log = original;
  }
};
/** The names `forEachEventName` yields for an input. */
const namesIn = (input) => {
  const seen = [];
  forEachEventName(input, name => seen.push(name));
  return seen;
};

// --- `log` -----------------------------------------------------------------------------------------
{
  // Joins its parts with a single space and writes ONE line -- so a caller can pass fragments without
  // assembling them, and the recorded error message stays on one line.
  const { lines } = capturingLog(() => log('a', 'b', 'c'));
  assert.deepStrictEqual(lines, ['a b c']);
  assert.deepStrictEqual(capturingLog(() => log('only')).lines, ['only']);
  assert.deepStrictEqual(capturingLog(() => log()).lines, [''], 'no parts still writes a line');
  // Non-strings are joined by `Array.prototype.join`, so they are coerced rather than inspected.
  assert.deepStrictEqual(capturingLog(() => log(1, null, undefined, 'x')).lines, ['1   x']);
}

// --- `forEachEventName` ----------------------------------------------------------------------------
{
  // Event names arrive as one string that may be comma and/or whitespace separated.
  assert.deepStrictEqual(namesIn('click'), ['click']);
  assert.deepStrictEqual(namesIn('click,dblclick'), ['click', 'dblclick'], 'comma');
  assert.deepStrictEqual(namesIn('click dblclick'), ['click', 'dblclick'], 'space');
  assert.deepStrictEqual(namesIn('click, dblclick  hover'), ['click', 'dblclick', 'hover'], 'both, mixed');
  assert.deepStrictEqual(namesIn('a\tb\nc'), ['a', 'b', 'c'], 'any whitespace');
  assert.deepStrictEqual(namesIn('  click  '), ['click'], 'trimmed');
}
{
  // `filter(Boolean)` is the single load-bearing step here, and it subsumes its two neighbours:
  //   - `.trim()` is REDUNDANT -- leading/trailing separators produce empty strings, which the filter drops.
  //   - the `+` in `/[\s,]+/` is REDUNDANT -- a run of separators yields empty strings between them, likewise
  //     dropped by the filter.
  // Both are recorded, not removed: each is byte-identical over the sweep, individually and together, whereas
  // dropping the filter is immediately observable. They are kept because they state the intent at each step.
  assert.deepStrictEqual(namesIn('a,,b'), ['a', 'b'], 'repeated separators collapse');
  assert.deepStrictEqual(namesIn('a , , b'), ['a', 'b']);
  assert.deepStrictEqual(namesIn(',,,'), [], 'separators alone yield nothing');
  assert.deepStrictEqual(namesIn(''), [], 'and so does the empty string');
  assert.deepStrictEqual(namesIn('   '), [], 'or whitespace alone');
}
{
  // `forEach` passes the index and array too, so a `visit` declared with extra parameters receives them. Worth
  // pinning because it constrains what may be passed as `visit` -- a function whose second parameter means
  // something else would misbehave.
  const seen = [];
  forEachEventName('a b', (...args) => seen.push(args));
  assert.deepStrictEqual(seen, [['a', 0, ['a', 'b']], ['b', 1, ['a', 'b']]]);
}

// --- `bind` and `trigger` --------------------------------------------------------------------------
{
  // A handler receives the trigger's arguments, unchanged and without the event name.
  const registry = createHandlerRegistry();
  const calls = [];
  registry.bind('click', (...args) => { calls.push(args); });
  registry.trigger('click', 1, 2, 3);
  assert.deepStrictEqual(calls, [[1, 2, 3]]);
  // No arguments at all is fine.
  registry.trigger('click');
  assert.deepStrictEqual(calls[1], []);
  // Triggering an event with no handlers is a no-op returning false.
  assert.strictEqual(registry.trigger('never-bound'), false);
}
{
  // One `bind` call can register for several events at once, using the same splitting rules.
  const registry = createHandlerRegistry();
  const seen = [];
  registry.bind('a, b  c', name => seen.push(name));
  registry.trigger('a');
  registry.trigger('b');
  registry.trigger('c');
  assert.strictEqual(seen.length, 3, 'all three events reached the handler');
  registry.trigger('d');
  assert.strictEqual(seen.length, 3, 'and only those three');
}
{
  // Handlers accumulate rather than replacing, and run in bind order.
  const registry = createHandlerRegistry();
  const order = [];
  registry.bind('e', () => order.push('first'));
  registry.bind('e', () => order.push('second'));
  registry.bind('e', () => order.push('third'));
  registry.trigger('e');
  assert.deepStrictEqual(order, ['first', 'second', 'third']);
  // The same handler bound twice runs twice -- there is no de-duplication.
  const twice = createHandlerRegistry();
  let count = 0;
  const handler = () => { count += 1; };
  twice.bind('e', handler);
  twice.bind('e', handler);
  twice.trigger('e');
  assert.strictEqual(count, 2);
}

// --- `consumed`, and what `trigger` actually returns ----------------------------------------------
{
  // Every handler runs regardless of what the others return -- the call is the LEFT operand of the `||`, so it
  // is never short-circuited by an already-truthy `consumed`.
  const registry = createHandlerRegistry();
  const ran = [];
  registry.bind('e', () => { ran.push('a'); return false; });
  registry.bind('e', () => { ran.push('b'); return true; });
  registry.bind('e', () => { ran.push('c'); return undefined; });
  const consumed = registry.trigger('e');
  assert.deepStrictEqual(ran, ['a', 'b', 'c'], 'the truthy return did not stop the later handlers');
  assert.ok(consumed, 'and the truthy one still won');
}
{
  // All-falsy returns give `false`, the initial value.
  const registry = createHandlerRegistry();
  registry.bind('e', () => 0);
  registry.bind('e', () => '');
  registry.bind('e', () => null);
  registry.bind('e', () => {});
  assert.strictEqual(registry.trigger('e'), false);
}
{
  // `trigger` returns the truthy VALUE, not a boolean -- the doc comment says "returns true", and it does not.
  // A caller testing `=== true` would be wrong, so the actual behaviour is pinned.
  const registry = createHandlerRegistry();
  registry.bind('e', () => 'consumed-by-me');
  assert.strictEqual(registry.trigger('e'), 'consumed-by-me');
  const numeric = createHandlerRegistry();
  numeric.bind('e', () => 7);
  assert.strictEqual(numeric.trigger('e'), 7);
  // Once truthy it stays truthy, but a later truthy return REPLACES the earlier one: `consumed = x || consumed`
  // keeps `x` whenever `x` is truthy. So a falsy return cannot clear it, yet the last truthy value is the one
  // returned. Callers treating the result as an opaque flag are fine; callers reading the value get the last.
  const mixed = createHandlerRegistry();
  mixed.bind('e', () => 'first');
  mixed.bind('e', () => false);
  mixed.bind('e', () => 'second');
  assert.strictEqual(mixed.trigger('e'), 'second',
    'the last truthy return wins, since each handler re-assigns consumed');
}

// --- The `all` channel ---------------------------------------------------------------------------
{
  // Specific handlers run first, then the wildcard `all` handlers -- which additionally receive the event name
  // as their first argument, so one handler can serve every event.
  const registry = createHandlerRegistry();
  const seen = [];
  registry.bind('all', (...args) => seen.push(['all', ...args]));
  registry.bind('click', (...args) => seen.push(['click', ...args]));
  registry.trigger('click', 'X', 'Y');
  assert.deepStrictEqual(seen, [
    ['click', 'X', 'Y'],
    ['all', 'click', 'X', 'Y'],
  ], 'specific first, then all with the name prepended');
}
{
  // `all` fires even for an event nobody bound specifically, which is what makes it a usable audit hook.
  const registry = createHandlerRegistry();
  const seen = [];
  registry.bind('all', (...args) => seen.push(args));
  registry.trigger('anything', 'Z');
  assert.deepStrictEqual(seen, [['anything', 'Z']]);
}
{
  // An `all` handler's truthy return counts toward `consumed` just like a specific one's.
  const registry = createHandlerRegistry();
  registry.bind('all', () => true);
  assert.ok(registry.trigger('click'), 'the wildcard can consume');
}
{
  // Triggering `'all'` itself runs the `all` handlers TWICE -- once as the specific channel and once as the
  // wildcard -- and the two calls get different arguments. A quirk of the two-channel design rather than a
  // guarded case; pinned so it is known.
  const registry = createHandlerRegistry();
  const seen = [];
  registry.bind('all', (...args) => seen.push(args));
  registry.trigger('all', 'P');
  assert.deepStrictEqual(seen, [['P'], ['all', 'P']],
    'once as the specific channel, once as the wildcard');
}

// --- Handler context ------------------------------------------------------------------------------
{
  // A context is applied as `this`. A FALSY context becomes `null` rather than being passed through, so a
  // handler can rely on `this` being either its context or null.
  const registry = createHandlerRegistry();
  const context = { tag: 'CTX' };
  const seen = [];
  registry.bind('e', function withContext() { seen.push(this); }, context);
  registry.bind('e', function withNone() { seen.push(this); });
  registry.bind('e', function withZero() { seen.push(this); }, 0);
  registry.bind('e', function withEmpty() { seen.push(this); }, '');
  registry.trigger('e');
  assert.strictEqual(seen[0], context, 'the given context');
  assert.strictEqual(seen[1], null, 'absent becomes null');
  assert.strictEqual(seen[2], null, 'and so does 0');
  assert.strictEqual(seen[3], null, 'or an empty string');
}

// --- `unbind`, in its three forms ----------------------------------------------------------------
{
  // A fixture with one handler on two events and a second handler on one of them, so each form can be told
  // apart by exactly what survives.
  const build = () => {
    const registry = createHandlerRegistry();
    const seen = [];
    const first = () => seen.push('first');
    const second = () => seen.push('second');
    registry.bind('a b', first);
    registry.bind('a', second);
    return { registry, seen, first, second };
  };
  const surviving = (setUp) => {
    const state = build();
    setUp(state);
    state.registry.trigger('a');
    state.registry.trigger('b');
    return state.seen;
  };

  // No arguments: drop everything, on every event.
  assert.deepStrictEqual(surviving(({ registry }) => registry.unbind()), []);
  // An event name: drop every handler for that event, leaving other events alone.
  assert.deepStrictEqual(surviving(({ registry }) => registry.unbind('a')), ['first'],
    'only the "b" binding survives');
  // A name and a handler: drop just that pairing.
  assert.deepStrictEqual(surviving(({ registry, first }) => registry.unbind('a', first)),
    ['second', 'first'], '"a" keeps `second`, and "b" keeps `first`');
  // Several names at once, with a handler.
  assert.deepStrictEqual(surviving(({ registry, first }) => registry.unbind('a b', first)), ['second']);
  // Unknown targets are no-ops rather than errors.
  assert.deepStrictEqual(surviving(({ registry, first }) => registry.unbind('nope', first)),
    ['first', 'second', 'first'], 'an unknown event changes nothing');
  assert.deepStrictEqual(surviving(({ registry }) => registry.unbind('a', () => {})),
    ['first', 'second', 'first'], 'nor does an unbound handler');
}
{
  // ANY falsy `eventNames` drops everything, not just `undefined` -- the guard is `!eventNames`. So an accidental
  // empty string wipes the registry rather than being a no-op, which is worth knowing.
  for (const value of [undefined, null, '', 0, false, NaN]) {
    const registry = createHandlerRegistry();
    const seen = [];
    registry.bind('a', () => seen.push('x'));
    registry.unbind(value);
    registry.trigger('a');
    assert.deepStrictEqual(seen, [], `unbind(${String(value)}) dropped everything`);
  }
}
{
  // REDUNDANT CODE, recorded not removed: the `return` after `handlersByEvent[eventName] = []` in the
  // no-handler branch is unnecessary. Falling through would read the just-emptied bucket, pass the `!existing`
  // guard (an empty array is truthy) and assign `[].filter(...)`, which is `[]` again. Removing it is
  // byte-identical over the sweep. It stays because falling through is only accidentally harmless.
  //
  // Re-binding after an unbind works, so the bucket is not left in a broken state.
  const registry = createHandlerRegistry();
  const seen = [];
  registry.bind('e', () => seen.push('before'));
  registry.unbind('e');
  registry.bind('e', () => seen.push('after'));
  registry.trigger('e');
  assert.deepStrictEqual(seen, ['after']);
}

// --- The dispatch snapshot -------------------------------------------------------------------------
{
  // A handler that unbinds during dispatch does not shorten the list being walked -- the next handler still runs.
  //
  // REDUNDANT CODE, recorded not removed: the `handlers.slice()` looks like what provides this, and it does not.
  // Every `unbind` path REASSIGNS `handlersByEvent[eventName]` (to `{}`, to `[]`, or to a `filter` result) rather
  // than mutating the array in place, so the array `forEach` is walking is never touched. The only in-place
  // mutator in the module is `bind`'s `push`, and `forEach` captures `length` once up front, so appends are
  // invisible with or without the copy. Removing `.slice()` is byte-identical across a 7,013-observation sweep.
  // It is kept because it is cheap and it makes the intent explicit, and because a future `unbind` written to
  // splice in place would need it. The behaviour below is what callers depend on, so it stays asserted.
  const registry = createHandlerRegistry();
  const ran = [];
  registry.bind('e', () => { ran.push('first'); registry.unbind('e'); });
  registry.bind('e', () => ran.push('second'));
  registry.trigger('e');
  assert.deepStrictEqual(ran, ['first', 'second'], 'the snapshot protected the second handler');
  // The unbind did take effect for the NEXT trigger.
  registry.trigger('e');
  assert.deepStrictEqual(ran, ['first', 'second'], 'and nothing ran the second time');
}
{
  // A handler binding during dispatch is NOT run in the same dispatch, for the same reason.
  const registry = createHandlerRegistry();
  const ran = [];
  registry.bind('e', () => { ran.push('first'); registry.bind('e', () => ran.push('late')); });
  registry.trigger('e');
  assert.deepStrictEqual(ran, ['first'], 'the newly bound handler waits');
  registry.trigger('e');
  assert.deepStrictEqual(ran, ['first', 'first', 'late'], 'and runs on the next trigger');
}

// --- Error capture --------------------------------------------------------------------------------
{
  // A throwing handler does not stop the dispatch: later handlers still run and `consumed` still reflects them.
  const registry = createHandlerRegistry();
  const ran = [];
  registry.bind('boom', () => { throw new Error('BANG'); });
  registry.bind('boom', () => { ran.push('after'); return true; });
  const { result, lines } = capturingLog(() => registry.trigger('boom'));
  assert.deepStrictEqual(ran, ['after'], 'the later handler ran');
  assert.ok(result, 'and its truthy return survived');
  assert.strictEqual(lines.length, 1, 'one line logged, for the one throw');
}
{
  // The recorded message names the event and includes the error's own `toString`, so an error thrown on one
  // channel is attributable. The timestamp is not asserted, only that a date leads.
  const registry = createHandlerRegistry();
  registry.bind('mine', () => { throw new TypeError('detail here'); });
  const { lines } = capturingLog(() => registry.trigger('mine'));
  assert.strictEqual(lines.length, 1);
  assert.ok(lines[0].includes("Function bound to 'mine' threw error:"), 'names the event');
  assert.ok(lines[0].includes('TypeError: detail here'), 'and carries the error text');
  assert.ok(/^\w{3} \w{3} \d{2} \d{4}/.test(lines[0]), 'led by a date');
  // The same message is what `getErrors` returns.
  assert.deepStrictEqual(registry.getErrors(), [lines[0]], 'logged and recorded are identical');
}
{
  // An error in an `all` handler is recorded against the TRIGGERED event, not against `'all'` -- `recordError`
  // closes over `eventName`, not over the channel key. Pinned because either would look plausible.
  const registry = createHandlerRegistry();
  registry.bind('all', () => { throw new Error('from-all'); });
  capturingLog(() => registry.trigger('specific-event'));
  assert.ok(registry.getErrors()[0].includes("bound to 'specific-event'"),
    'attributed to the event, not to the wildcard');
}
{
  // At most ten errors are kept, oldest dropped first -- so the array cannot grow without bound while still
  // showing the most recent failures.
  const registry = createHandlerRegistry();
  let attempt = 0;
  registry.bind('e', () => { attempt += 1; throw new Error(`E${attempt}`); });
  // All fifteen are LOGGED; only the last ten are retained. Comparing the two makes the window exact rather
  // than spot-checking endpoints.
  const { lines } = capturingLog(() => { for (let at = 0; at < 15; at += 1) registry.trigger('e'); });
  assert.strictEqual(lines.length, 15, 'every failure was logged');
  const errors = registry.getErrors();
  assert.strictEqual(errors.length, 10, 'capped at ten');
  assert.deepStrictEqual(errors, lines.slice(5), 'exactly the last ten, in order');
  assert.ok(errors[9].endsWith('Error: E15'), 'the newest is kept');
  assert.ok(errors[0].endsWith('Error: E6'), 'and the oldest five were shifted off');
}
{
  // `getErrors` returns a COPY, so a caller cannot corrupt the registry's record by mutating it.
  const registry = createHandlerRegistry();
  registry.bind('e', () => { throw new Error('X'); });
  capturingLog(() => registry.trigger('e'));
  const first = registry.getErrors();
  first.push('injected');
  first[0] = 'clobbered';
  assert.strictEqual(registry.getErrors().length, 1, 'the push did not reach the registry');
  assert.ok(registry.getErrors()[0].includes('Error: X'), 'nor did the overwrite');
  assert.notStrictEqual(registry.getErrors(), registry.getErrors(), 'a new array each call');
  // With no errors it is an empty array, not null.
  assert.deepStrictEqual(createHandlerRegistry().getErrors(), []);
}

// --- `suppress` is per registry (DELIBERATE DEVIATION) -------------------------------------------
{
  // The artifact used a module-level flag shared by every registry, so suppressing one suppressed them all.
  // This is the deviation, and its whole point is the independence asserted here.
  const first = createHandlerRegistry();
  const second = createHandlerRegistry();
  const ran = [];
  first.bind('e', () => ran.push('first'));
  second.bind('e', () => ran.push('second'));

  first.suppress(true);
  assert.strictEqual(first.trigger('e'), false, 'the suppressed registry reports nothing consumed');
  second.trigger('e');
  assert.deepStrictEqual(ran, ['second'], 'and only the other registry ran');

  // Suppression is reversible.
  first.suppress(false);
  first.trigger('e');
  assert.deepStrictEqual(ran, ['second', 'first']);
}
{
  // A suppressed registry returns `false` before consulting any handler, so `consumed` cannot leak through --
  // even from a handler that would have returned truthy.
  const registry = createHandlerRegistry();
  let ran = false;
  registry.bind('e', () => { ran = true; return true; });
  registry.suppress(true);
  assert.strictEqual(registry.trigger('e'), false);
  assert.strictEqual(ran, false, 'the handler was never called');
  // `all` handlers are suppressed too, since the guard precedes both channels.
  registry.bind('all', () => { ran = true; });
  assert.strictEqual(registry.trigger('anything'), false);
  assert.strictEqual(ran, false);
}
{
  // The flag is stored as given, so any truthy value suppresses and any falsy value releases. Only truthiness is
  // ever read, so wrapping the assignment in `Boolean(...)` would be equivalent -- the raw value is not observable
  // and no caller should depend on it.
  const registry = createHandlerRegistry();
  let count = 0;
  registry.bind('e', () => { count += 1; });
  for (const [value, expectRun] of [[1, false], ['yes', false], [0, true], [undefined, true], [null, true]]) {
    registry.suppress(value);
    const before = count;
    registry.trigger('e');
    assert.strictEqual(count > before, expectRun, `suppress(${String(value)})`);
  }
}
{
  // Binding and unbinding still work while suppressed -- only dispatch is gated -- so a caller can reconfigure
  // a suppressed registry and have it take effect on release.
  const registry = createHandlerRegistry();
  const ran = [];
  registry.suppress(true);
  registry.bind('e', () => ran.push('bound-while-suppressed'));
  registry.trigger('e');
  assert.deepStrictEqual(ran, []);
  registry.suppress(false);
  registry.trigger('e');
  assert.deepStrictEqual(ran, ['bound-while-suppressed']);
}

// --- Registry independence ------------------------------------------------------------------------
{
  // Handlers and recorded errors are per registry too, not just the suppression flag -- so the deviation did
  // not leave any other shared state behind.
  const first = createHandlerRegistry();
  const second = createHandlerRegistry();
  const ran = [];
  first.bind('e', () => ran.push('first'));
  second.trigger('e');
  assert.deepStrictEqual(ran, [], 'the second registry has no handlers of its own');

  first.bind('boom', () => { throw new Error('only-first'); });
  capturingLog(() => first.trigger('boom'));
  assert.strictEqual(first.getErrors().length, 1);
  assert.deepStrictEqual(second.getErrors(), [], 'errors do not leak between registries');
}

// --- `nullHandlerRegistry` ------------------------------------------------------------------------
{
  // The same shape as a real registry, so it can be substituted for a disabled instance without any call site
  // guarding. Asserted by comparing the key sets, which is what makes it a safe stand-in.
  assert.deepStrictEqual(
    Object.keys(nullHandlerRegistry).sort(),
    Object.keys(createHandlerRegistry()).sort(),
    'identical surface',
  );
  assert.deepStrictEqual(Object.keys(nullHandlerRegistry).sort(),
    ['bind', 'getErrors', 'suppress', 'trigger', 'unbind']);
  // Every method is safe to call and reports "nothing happened".
  assert.strictEqual(nullHandlerRegistry.bind('e', () => {}), undefined);
  assert.strictEqual(nullHandlerRegistry.unbind('e'), undefined);
  assert.strictEqual(nullHandlerRegistry.suppress(true), undefined);
  assert.strictEqual(nullHandlerRegistry.trigger('e', 1, 2), false, 'never consumes');
  assert.deepStrictEqual(nullHandlerRegistry.getErrors(), []);
  // Binding then triggering still does nothing, which is the point.
  let ran = false;
  nullHandlerRegistry.bind('e', () => { ran = true; });
  nullHandlerRegistry.trigger('e');
  assert.strictEqual(ran, false);
  // `getErrors` returns a fresh array, so a caller mutating it cannot poison the shared singleton.
  const errors = nullHandlerRegistry.getErrors();
  errors.push('injected');
  assert.deepStrictEqual(nullHandlerRegistry.getErrors(), [], 'still empty');
}

console.log('MODULE: all assertions passed');
