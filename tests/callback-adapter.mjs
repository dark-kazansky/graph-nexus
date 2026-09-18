/**
 * Persisted suite for `src/callbackAdapter.js` (artifact 11-66), the promise/callback adapter behind
 * `graphvizs.callbacks()`.
 *
 * This suite exists to settle a **duplicate port**. `callbackAdapter.js` and `promiseCallbackApi.js` were
 * two independent reconstructions of the same artifact region, both re-exported from `index.js`. Rather
 * than pick by reading, each was probed for the behaviours where the artifact is specific and easy to
 * paraphrase wrongly. Three of them separated the two, and every one favoured `callbackAdapter.js`:
 *
 *   | behaviour                          | artifact         | kept | deleted        |
 *   |------------------------------------|------------------|------|----------------|
 *   | `error` argument on success        | `undefined`      | ✓    | `null`         |
 *   | a consumer callback that throws    | fires once       | ✓    | fires TWICE    |
 *   | `toString` on the wrapper          | unbound          | ✓    | bound          |
 *
 * The second is a real defect, not a style difference: `.then(cb).catch(cb)` calls the callback again with
 * the consumer's own exception. The artifact's `.finally` cannot. `promiseCallbackApi.js` was deleted; see
 * the DECISION in `GAPS.md`.
 *
 * Run: node callback-adapter.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  withCallbacks, adaptChartResult, lastArgIsCallback,
  CHART_METHODS, NESTED_ASYNC_METHODS, NESTED_FACTORIES,
} from '../src/chart/callbackAdapter.js';

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

/** Swallows unhandled rejections for the duration of `body`, which some cases provoke deliberately. */
async function withSwallowedRejections(body) {
  const swallow = () => {};
  process.on('unhandledRejection', swallow);
  try {
    return await body();
  } finally {
    process.off('unhandledRejection', swallow);
  }
}

// --- the three method lists, verbatim -------------------------------------------------------------
{
  // These lists ARE the adapter's contract: a name missing from one is a method that silently stays
  // promise-based under `graphvizs.callbacks()`, and a name added is a method whose trailing function
  // argument is eaten. They are also the source of every corrupted string literal in the artifact
  // (GAPS.md section 2), which makes their exact contents and order evidence rather than housekeeping.
  // Spot-checking membership cannot see a dropped entry; the full lists can.
  assert.deepStrictEqual(CHART_METHODS, [
    'arrange', 'createLink', 'filter', 'foreground', 'range', 'animateProperties', 'expand', 'export',
    'hide', 'layout', 'load', 'merge', 'options', 'pan', 'ping', 'setItem', 'setProperties', 'show',
    'toDataURL', 'viewOptions', 'zoom',
  ], 'twenty-one chart methods, in the artifact\'s order');
  assert.deepStrictEqual(NESTED_ASYNC_METHODS, [
    'arrange', 'betweenness', 'close', 'closeness', 'combine', 'hide', 'transfer', 'open', 'options',
    'show', 'uncombine',
  ], 'one list for all four nested accessors: combo operations AND graph analyses together');
  assert.deepStrictEqual(NESTED_FACTORIES, ['combo', 'getGraphEngine', 'graph', 'map']);

  // The two lists overlap on exactly four names, which is why one list can serve a nested object without
  // the chart list being a superset of it.
  const shared = CHART_METHODS.filter(name => NESTED_ASYNC_METHODS.includes(name));
  assert.deepStrictEqual(shared, ['arrange', 'hide', 'options', 'show']);
  // No name is in both the factory list and either method list, which is what makes the two passes over
  // the target independent in practice.
  assert.deepStrictEqual(NESTED_FACTORIES.filter(name => CHART_METHODS.includes(name)), []);
  assert.deepStrictEqual(NESTED_FACTORIES.filter(name => NESTED_ASYNC_METHODS.includes(name)), []);
  // Every list is free of duplicates, so no method is wrapped twice.
  for (const [label, list] of [['CHART_METHODS', CHART_METHODS],
    ['NESTED_ASYNC_METHODS', NESTED_ASYNC_METHODS], ['NESTED_FACTORIES', NESTED_FACTORIES]]) {
    assert.strictEqual(new Set(list).size, list.length, `${label} has no duplicate`);
  }
}
{
  // Each list is actually applied end to end, not merely exported. Every name in it, given a promise-
  // returning method on the target, must accept a trailing callback -- which is the claim the lists make
  // and which a membership assertion does not check.
  for (const [list, label] of [[CHART_METHODS, 'chart'], [NESTED_ASYNC_METHODS, 'nested']]) {
    const target = {};
    for (const name of list) target[name] = (...args) => Promise.resolve(`${name}:${args.length}`);
    const adapted = withCallbacks(target, list);
    const seen = [];
    for (const name of list) {
      // `filter` and `foreground` need a leading argument before their trailing function is a callback.
      adapted[name]({}, value => seen.push(value));
    }
    await tick();
    assert.deepStrictEqual(seen.sort(), list.map(name => `${name}:1`).sort(),
      `every ${label} method was adapted`);
  }
}

// --- lastArgIsCallback: the predicate methods need one more argument ------------------------------
{
  const fn = () => {};
  assert.strictEqual(lastArgIsCallback('layout', [fn]), true, 'a lone function is a callback');
  assert.strictEqual(lastArgIsCallback('layout', []), false, 'nothing to read');
  assert.strictEqual(lastArgIsCallback('layout', [{}]), false, 'not a function');
  assert.strictEqual(lastArgIsCallback('layout', [{}, fn]), true);

  // `filter` and `foreground` take a predicate, so ONE function is the predicate, not a callback.
  for (const name of ['filter', 'foreground']) {
    assert.strictEqual(lastArgIsCallback(name, [fn]), false,
      `${name}'s lone function is its predicate`);
    assert.strictEqual(lastArgIsCallback(name, [fn, fn]), true,
      `${name} needs two before the last one is a callback`);
  }
  // The check is on the LAST argument only.
  assert.strictEqual(lastArgIsCallback('layout', [fn, {}]), false);
}

// --- pass-through when no callback is supplied ----------------------------------------------------
{
  const promise = Promise.resolve('LAID_OUT');
  const target = { layout: (...args) => { target.seen = args; return promise; } };
  const adapted = withCallbacks(target, ['layout']);
  assert.strictEqual(adapted.layout({ fit: true }), promise,
    'the caller wanted the promise, so it is returned untouched');
  assert.deepStrictEqual(target.seen, [{ fit: true }], 'and the arguments are unchanged');
}
{
  // A method the target does not have is not invented.
  const adapted = withCallbacks({}, ['layout']);
  assert.strictEqual(adapted.layout, undefined);
}
{
  // Members that are not in the list are copied across as they are.
  const marker = () => 'RAW';
  const adapted = withCallbacks({ somethingElse: marker }, ['layout']);
  assert.strictEqual(adapted.somethingElse, marker, 'a shallow copy, so the rest still works');
}
{
  // The original is left usable: the wrapper is a copy, not a mutation.
  const original = () => Promise.resolve('P');
  const target = { layout: original };
  withCallbacks(target, ['layout']);
  assert.strictEqual(target.layout, original, 'the promise-based object survives alongside the wrapper');
}

// --- the callback receives the RESOLVED VALUE, not (error, value) ---------------------------------
{
  let forwarded;
  const target = { layout: (...args) => { forwarded = args; return Promise.resolve('LAID_OUT'); } };
  const adapted = withCallbacks(target, ['layout']);
  let seen;
  const returned = adapted.layout({ fit: true }, (...args) => { seen = args; });
  assert.deepStrictEqual(forwarded, [{ fit: true }],
    'the callback is REMOVED from the arguments, or the method would see an extra one');
  assert.strictEqual(returned, undefined, 'a callback-style call returns nothing');
  await tick();
  assert.deepStrictEqual(seen, ['LAID_OUT'],
    'the value is the FIRST argument -- these are not node-style callbacks');
}
{
  // A rejection is re-thrown on a fresh task rather than reported to the callback, which has no error
  // parameter to receive it. Silently swallowing it would be the alternative, and worse.
  await withSwallowedRejections(async () => {
    const target = { layout: () => Promise.reject(new Error('layout failed')) };
    const adapted = withCallbacks(target, ['layout']);
    let called = false;
    adapted.layout({}, () => { called = true; });

    let thrown;
    const onUncaught = (error) => { thrown = error; };
    process.once('uncaughtException', onUncaught);
    await tick(20);
    process.off('uncaughtException', onUncaught);

    assert.strictEqual(called, false, 'the callback is NOT called on failure');
    assert.ok(thrown && /layout failed/.test(thrown.message),
      'the rejection surfaces as an uncaught error instead of vanishing');
  });
}

// --- create: the one method with a node-style (error, result) callback -----------------------------
{
  // No callback: still a promise, but the resolved charts are adapted on the way through.
  const chart = { layout: () => Promise.resolve('L') };
  const target = { create: definition => Promise.resolve({ ...chart, definition }) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  const created = await adapted.create({ id: 'c1' });
  assert.deepStrictEqual(created.definition, { id: 'c1' });
  assert.notStrictEqual(created.layout, chart.layout,
    'the created chart comes back adapted, or the callback style would stop at one level');
}
{
  // A rejection reaches the promise as a rejection.
  const target = { create: () => Promise.reject(new Error('nope')) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  await assert.rejects(() => adapted.create({}), /nope/);
}
{
  // With a callback: (error, result), and on SUCCESS the error is `undefined`, not `null`. The artifact
  // never assigns it, and `.finally` hands over whatever the two locals hold.
  const target = { create: () => Promise.resolve({ layout: () => Promise.resolve('L') }) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  let args;
  const returned = adapted.create({}, (...received) => { args = received; });
  assert.strictEqual(returned, undefined);
  await tick();
  assert.strictEqual(args.length, 2);
  assert.strictEqual(args[0], undefined, 'undefined, NOT null -- the artifact leaves it unassigned');
  assert.strictEqual(typeof args[1], 'object', 'and the adapted result is second');
  // Adapted, not raw: a callback-style call on it has to work.
  let nested;
  args[1].layout({}, v => { nested = v; });
  await tick();
  assert.strictEqual(nested, 'L', 'the chart handed to the callback is adapted');
}
{
  // On failure: the error is first and the result is undefined.
  const target = { create: () => Promise.reject(new Error('boom')) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  let args;
  adapted.create({}, (...received) => { args = received; });
  await tick();
  assert.strictEqual(args[0].message, 'boom');
  assert.strictEqual(args[1], undefined);
}
{
  // THE DEFECT THAT SETTLED THE DUPLICATE. A consumer callback that throws must be called exactly once.
  // `.then(cb).catch(cb)` would call it a second time with the consumer's own exception, which looks to
  // the consumer like the operation failed when it succeeded.
  await withSwallowedRejections(async () => {
    const target = { create: () => Promise.resolve({}) };
    const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
    let calls = 0;
    adapted.create({}, () => { calls += 1; throw new Error('consumer threw'); });
    await tick(20);
    assert.strictEqual(calls, 1, 'exactly once, because the handover is in a `finally`');
  });
}
{
  // A non-function trailing argument is not a callback, so the promise path is taken.
  const target = { create: () => Promise.resolve({}) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  assert.ok(adapted.create({}, 'not a function') instanceof Promise);
  assert.ok(adapted.create({}, undefined) instanceof Promise);
}
{
  // `create` is only wrapped when it is a function.
  const adapted = withCallbacks({ create: 'not a function' }, NESTED_ASYNC_METHODS);
  assert.strictEqual(adapted.create, 'not a function');
}
{
  // THE METHOD PASS READS `target[name]`, NOT `adapted[name]`, so it cannot pick up a wrapper an earlier
  // step installed. `create` is the only name the earlier step touches, and none of the three shipped lists
  // contains it -- but `withCallbacks` is exported and takes the list as a parameter, so a caller can put it
  // there, and that is the one input on which the two readings differ.
  //
  // Reading from the original, `create` ends up wrapped as an ordinary async method: one resolved value to
  // the callback, and the chart is NOT adapted. Reading from the copy would wrap the create wrapper, and the
  // callback would receive an adapted chart instead.
  const rawChart = { layout: () => Promise.resolve('L') };
  const target = { create: () => Promise.resolve(rawChart) };
  const adapted = withCallbacks(target, ['create']);
  let received;
  adapted.create({ id: 'c' }, (...args) => { received = args; });
  await tick();
  assert.strictEqual(received.length, 1,
    'one argument, so this is the plain method wrapper and not the (error, result) one');
  assert.strictEqual(received[0], rawChart,
    'the RAW chart: the method pass wrapped target.create, which does not adapt its result');
  assert.strictEqual(received[0].layout, rawChart.layout, 'unadapted, by identity');
}

// --- adaptChartResult handles one chart or many ----------------------------------------------------
{
  const one = adaptChartResult({ layout: () => Promise.resolve('L') });
  assert.strictEqual(typeof one.layout, 'function');
  assert.strictEqual(Array.isArray(one), false);

  const many = adaptChartResult([
    { layout: () => Promise.resolve('L1') }, { layout: () => Promise.resolve('L2') },
  ]);
  assert.strictEqual(many.length, 2, 'an array of charts comes back as an array');
  // Each member is adapted with the CHART list, so a callback-style call works on each. Checking that
  // `layout` is a function is not enough: a shallow copy has one either way.
  const seen = [];
  many.forEach(chart => chart.layout({}, v => seen.push(v)));
  await tick();
  assert.deepStrictEqual(seen.sort(), ['L1', 'L2'], 'every member of the array is adapted, not just the first');
}
{
  // Charts get the CHART list, which `graph` methods are not in and vice versa.
  assert.ok(CHART_METHODS.includes('toDataURL'));
  assert.ok(!NESTED_ASYNC_METHODS.includes('toDataURL'));
  assert.ok(NESTED_ASYNC_METHODS.includes('betweenness'));
  assert.ok(!CHART_METHODS.includes('betweenness'));
  const chart = adaptChartResult({
    toDataURL: () => Promise.resolve('data:'), betweenness: () => Promise.resolve('B'),
  });
  let seen;
  chart.toDataURL({}, v => { seen = v; });
  await tick();
  assert.strictEqual(seen, 'data:', 'a chart method is adapted');
  assert.ok(chart.betweenness({}, () => {}) instanceof Promise,
    'a graph method on a chart is not, since it is not in the chart list');
}

// --- nested accessors are followed, with the GRAPH list -------------------------------------------
{
  const combo = { close: () => Promise.resolve('CLOSED'), notListed: () => Promise.resolve('N') };
  const target = { combo: (...args) => ({ ...combo, args }) };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  const wrappedCombo = adapted.combo('x');
  assert.deepStrictEqual(wrappedCombo.args, ['x'], 'the accessor arguments are forwarded');
  let seen;
  wrappedCombo.close({}, v => { seen = v; });
  await tick();
  assert.strictEqual(seen, 'CLOSED', 'and the nested object is adapted too');
  assert.ok(wrappedCombo.notListed({}, () => {}) instanceof Promise,
    'with the GRAPH list, so an unlisted method stays promise-based');
}
{
  // All four accessors, and only when present.
  assert.deepStrictEqual(NESTED_FACTORIES, ['combo', 'getGraphEngine', 'graph', 'map']);
  const target = {};
  NESTED_FACTORIES.forEach((name) => { target[name] = () => ({ close: () => Promise.resolve('C') }); });
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  for (const name of NESTED_FACTORIES) {
    assert.strictEqual(typeof adapted[name]().close, 'function', `${name} is followed`);
  }
  assert.strictEqual(withCallbacks({}, NESTED_ASYNC_METHODS).map, undefined, 'and not invented');
}
{
  // A nested accessor that is ALSO an async method name: `options` and `hide` are in NESTED_ASYNC_METHODS but
  // not in NESTED_FACTORIES, so no collision. The accessor pass runs second, so if a name were in both
  // the accessor wrapper would win. Pinned because the order is not obvious from the source.
  const target = {
    graph: () => ({ close: () => Promise.resolve('C') }),
    options: () => Promise.resolve('O'),
  };
  const adapted = withCallbacks(target, ['graph', 'options']);
  assert.strictEqual(typeof adapted.graph().close, 'function',
    'the accessor pass wins over the method pass for a name in both lists');
}

// --- toString is carried over UNBOUND -------------------------------------------------------------
{
  // It is the escape hatch diagnostics uses to reach a chart's handler registry, so the wrapper must not
  // shadow it. Carried by reference, not bound: called as a method it works, detached it does not. The
  // deleted duplicate bound it, which would have hidden a caller relying on the receiver.
  const target = { tag: 'T', toString() { return `handler:${this.tag}`; } };
  const adapted = withCallbacks(target, NESTED_ASYNC_METHODS);
  assert.strictEqual(adapted.toString, target.toString, 'the same function object');
  assert.strictEqual(adapted.toString(), 'handler:T', 'and `this` is the wrapper, which has the copy');
  const detached = adapted.toString;
  assert.throws(detached, TypeError, 'unbound, so a detached call has no receiver');

  // The assignment is load-bearing beyond the copy: a toString on the PROTOTYPE is not own-enumerable,
  // so the spread would not bring it across and the wrapper would fall back to Object.prototype's.
  class Handler {
    constructor() { this.tag = 'H'; }
    toString() { return `handler:${this.tag}`; }
  }
  const instance = new Handler();
  const wrappedInstance = withCallbacks(instance, NESTED_ASYNC_METHODS);
  assert.strictEqual(wrappedInstance.toString, Handler.prototype.toString);
  assert.strictEqual(wrappedInstance.toString(), 'handler:H',
    'an inherited toString survives the wrapping, which the spread alone would not manage');
}

// --- destroy refreshes the copy from the destroyed original ----------------------------------------
{
  let destroyed = false;
  const target = {
    layout: () => Promise.resolve('L'),
    destroy() { destroyed = true; target.layout = () => { throw new Error('chart destroyed'); }; },
  };
  const adapted = withCallbacks(target, ['layout']);
  const wrapperBefore = adapted.layout;
  adapted.destroy();
  assert.strictEqual(destroyed, true);
  assert.notStrictEqual(adapted.layout, wrapperBefore,
    'the wrappers are replaced, or a post-destroy call would hit a stale one');
  assert.throws(() => adapted.layout(), /chart destroyed/,
    'so the caller sees the real post-destroy behaviour');
}
{
  // The refresh is a `for...in`, so INHERITED enumerable members are copied too, not just own ones.
  const base = { inherited: 'FROM_PROTOTYPE' };
  const target = Object.create(base);
  target.destroy = () => {};
  target.layout = () => Promise.resolve('L');
  const adapted = withCallbacks(target, ['layout']);
  assert.strictEqual(adapted.inherited, undefined, 'the spread copies own members only');
  adapted.destroy();
  assert.strictEqual(adapted.inherited, 'FROM_PROTOTYPE',
    'but the post-destroy refresh is a for...in, which walks the prototype chain');
}
{
  // No destroy on the target means none on the wrapper.
  assert.strictEqual(withCallbacks({ layout: () => Promise.resolve() }, ['layout']).destroy, undefined);
}

// --- the default method list is the GRAPH one -----------------------------------------------------
{
  const target = { betweenness: () => Promise.resolve('B'), toDataURL: () => Promise.resolve('d') };
  const adapted = withCallbacks(target);
  let seen;
  adapted.betweenness({}, v => { seen = v; });
  await tick();
  assert.strictEqual(seen, 'B', 'a graph method is adapted by default');
  assert.ok(adapted.toDataURL({}, () => {}) instanceof Promise,
    'and a chart method is not, so the default is the GRAPH list');
}

console.log('MODULE: all assertions passed');
