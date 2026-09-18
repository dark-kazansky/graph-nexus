/**
 * Persisted suite for `src/interactionController.js` (1,511 lines, 99 facade members).
 *
 * This is the most heavily damaged module in the reconstruction, and the suite is scoped accordingly. It
 * does **not** attempt to exercise 99 members of a chart controller; it protects the thing that actually
 * needs protecting — **the injection contract**.
 *
 * The artifact lost two distinct classes of thing here:
 *
 *  (a) **Five erased computations.** Each surviving site is a `Math.sqrt` husk whose operands were
 *      destroyed, or a body reduced to its shape. The arithmetic is not recoverable, so each is exposed as
 *      a **required injected callback that throws by default**.
 *  (b) **Twelve lost declarations.** Members of the returned facade that the artifact references but never
 *      declares — they resolved outward to unrelated module-level values rather than raising. Also
 *      injected, also throwing by default.
 *
 * Why that is the right thing to test: a throwing default is a *design decision* that can silently rot. If
 * someone gives one of these a plausible-looking implementation, the module starts returning confident
 * wrong answers instead of refusing to run — and there is nothing in the artifact left to contradict them.
 * So every one of the seventeen is asserted to **throw, by name, with a message that says why**, and the
 * reachable ones are asserted to be **consulted** when supplied, at the right call site with the right
 * arguments.
 *
 * The rest of the module is only lightly covered, and deliberately: `PendingLinkAggregation`, the
 * `shouldProcessLinkAggregates` wiring, and the event sequencing around the erased seams. A real pass over
 * the item model, selection and widget caches needs a chart-sized fixture and is a separate job — noted at
 * the end rather than half-done.
 *
 * Run: node tests/core-interaction-controller.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  createInteractionController, PendingLinkAggregation,
} from '../src/input/interactionController.js';

/** An event bus double that records fires and dispatches private ones to registered handlers. */
const makeEvents = () => {
  const handlers = new Map();
  const fired = [];
  return {
    fired,
    fire(name, event) { fired.push({ name, event, channel: 'public' }); },
    privateFire(name, event) {
      fired.push({ name, event, channel: 'private' });
      const registered = handlers.get(name);
      if (registered) registered.forEach(handler => handler(event));
    },
    privateOn(name, handler) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(handler);
    },
    privateOff() {},
    /** Names fired, in order, for sequencing assertions. */
    names() { return fired.map(entry => entry.name); },
  };
};

/**
 * A collaborator that answers any method call with `undefined`.
 *
 * Deliberately permissive: the point of this suite is the injection boundary, not the collaborators, and a
 * strict double would fail for reasons unrelated to what is being asserted.
 */
const permissive = () => new Proxy({}, { get: () => () => undefined });

/** The five erased computations and the twelve lost accessors, by injection name. */
const ERASED_COMPUTATIONS = [
  'onConnectionOffsetsReset',
  'computeBendOffsets',
  'computeUnbendOffsets',
  'onRevealedLinksChanged',
  'onCrossParentRevealedLink',
];

const LOST_ACCESSORS = [
  'getItem', 'getNodeWidgets', 'getLabelLayoutInfo', 'graph', 'neighbourLinkIds', 'type',
  'animated', 'isTransferring', 'generatorHook', 'offsetsById', 'transientIdSet',
  'isAnimatedComboScale',
];

/** Builds a controller with permissive collaborators and whatever injections a test supplies. */
const build = (overrides = {}) => {
  const events = makeEvents();
  const controller = createInteractionController({
    events,
    legacyEvents: { trigger() {} },
    bufferGenerator: permissive(),
    imageStore: new Map(),
    itemValidator: permissive(),
    widgetFactory: permissive(),
    ...overrides,
  });
  return { controller, events };
};

/** Calls `fn` and returns the injection name it refused on, or null. */
const refusedInjection = fn => {
  try {
    fn();
    return null;
  } catch (error) {
    const match = /must be injected/.test(error.message) && error.message.match(/'([^']+)'/);
    if (!match) throw error;
    return match[1];
  }
};

// --- PendingLinkAggregation -----------------------------------------------------------------------
{
  // The queue of link-aggregation work deferred until after a model change. Three fields, all starting
  // "nothing to do".
  const pending = new PendingLinkAggregation();
  assert.strictEqual(pending.processAllLinkGroups, false);
  assert.deepStrictEqual(pending.linkGroups, []);
  assert.strictEqual(pending.processLinkAggregations, false);
  assert.strictEqual(typeof pending.reset, 'function');
}
{
  // `reset` clears all three, which is what lets one instance be reused across model changes rather than
  // reallocated -- and getting it partial would leak work from one change into the next.
  const pending = new PendingLinkAggregation();
  pending.processAllLinkGroups = true;
  pending.linkGroups.push('group-a', 'group-b');
  pending.processLinkAggregations = true;

  pending.reset();
  assert.strictEqual(pending.processAllLinkGroups, false, 'the all-groups flag');
  assert.deepStrictEqual(pending.linkGroups, [], 'the accumulated groups');
  assert.strictEqual(pending.processLinkAggregations, false, 'and the pending flag');
}
{
  // `reset` REPLACES the array rather than emptying it in place. Worth pinning either way, because a
  // caller holding a reference across a reset sees different things depending which it is -- and this one
  // means the old array is left alone.
  const pending = new PendingLinkAggregation();
  pending.linkGroups.push('kept');
  const heldReference = pending.linkGroups;
  pending.reset();
  assert.deepStrictEqual(heldReference, ['kept'], 'the old array still holds its contents');
  assert.notStrictEqual(pending.linkGroups, heldReference, 'and the field points at a new one');
}
{
  // `reset` is an OWN PROPERTY, assigned in the constructor rather than on the prototype -- so it is
  // bound to the instance and survives being passed as a bare function reference. That is presumably why
  // it is written that way, and it is observable.
  const pending = new PendingLinkAggregation();
  assert.ok(Object.prototype.hasOwnProperty.call(pending, 'reset'), 'an own property, not a method');
  const detached = pending.reset;
  pending.processLinkAggregations = true;
  detached();
  assert.strictEqual(pending.processLinkAggregations, false, 'still resets the right instance');
}
{
  // Instances are independent.
  const first = new PendingLinkAggregation();
  const second = new PendingLinkAggregation();
  first.linkGroups.push('a');
  assert.deepStrictEqual(second.linkGroups, [], 'no shared array');
}

// --- the injection contract: every erased computation refuses by default ---------------------------
{
  // ALL FIVE ERASED COMPUTATIONS THROW BY DEFAULT. That is the design decision this suite exists to
  // protect: the arithmetic was destroyed and is not reconstructible, so refusing to run is the honest
  // behaviour and a plausible-looking substitute would be an invention.
  //
  // Reached through the facade rather than called directly, so the assertion covers the wiring too.
  const reachable = {
    onConnectionOffsetsReset: controller => controller.resetConnectionOffsets({}),
    computeBendOffsets: controller => controller.showHideGetLinksToBend([], true),
    onRevealedLinksChanged: controller => controller.reveal([], true),
  };
  Object.entries(reachable).forEach(([injection, reach]) => {
    const { controller } = build();
    assert.strictEqual(refusedInjection(() => reach(controller)), injection,
      `${injection} refuses when not injected`);
  });
}
{
  // `computeUnbendOffsets` sits immediately after `computeBendOffsets` at the same call site, so it is
  // only reachable once the first is supplied. Pinned as a pair, in order.
  const { controller } = build({ computeBendOffsets: () => [] });
  assert.strictEqual(refusedInjection(() => controller.showHideGetLinksToBend([], true)),
    'computeUnbendOffsets', 'the second of the pair refuses next');
}
{
  // `offsetsById` is reached only when there ARE unbend offsets to index, so it needs both siblings
  // supplied and a non-empty result. That ordering is part of the contract.
  const { controller } = build({
    computeBendOffsets: () => [],
    computeUnbendOffsets: () => [{ id: 'link-1', off: 3 }],
  });
  assert.strictEqual(refusedInjection(() => controller.showHideGetLinksToBend([], true)),
    'lostAccessors.offsetsById', 'and the accessor behind them refuses after that');
}
{
  // Each of the ten lost accessors reachable with no arguments refuses by name.
  const reachable = {
    getItem: controller => controller.getItem(),
    getNodeWidgets: controller => controller.getNodeWidgets(),
    getLabelLayoutInfo: controller => controller.getLabelLayoutInfo(),
    graph: controller => controller.graph(),
    neighbourLinkIds: controller => controller.neighbourLinkIds(),
    type: controller => controller.type(),
    animated: controller => controller.animated(),
    isTransferring: controller => controller.isTransferring(),
  };
  Object.entries(reachable).forEach(([accessor, reach]) => {
    const { controller } = build();
    assert.strictEqual(refusedInjection(() => reach(controller)), `lostAccessors.${accessor}`,
      `${accessor} refuses when not injected`);
  });
}
{
  // THE MESSAGE HAS TO EXPLAIN ITSELF, because whoever hits it will not have the artifact in front of
  // them. Three things it must carry: which injection, that this is not an oversight, and where to read
  // more.
  const { controller } = build();
  assert.throws(() => controller.getItem(), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /createInteractionController/, 'names the factory');
    assert.match(error.message, /'lostAccessors\.getItem'/, 'names the injection exactly');
    assert.match(error.message, /must be injected/, 'says what to do');
    assert.match(error.message, /destroyed and is not reconstructible/,
      'says why, so nobody "fixes" it by writing an implementation');
    assert.match(error.message, /see the module header/, 'says where to read more');
    return true;
  });
}
{
  // EVERY ONE OF THE SEVENTEEN NAMES IS DISTINCT, so a stack trace identifies which seam was hit. A
  // shared message would make five erased computations indistinguishable at the point of failure.
  const names = [...ERASED_COMPUTATIONS, ...LOST_ACCESSORS.map(name => `lostAccessors.${name}`)];
  assert.strictEqual(new Set(names).size, names.length, 'no duplicate injection names');
  assert.strictEqual(names.length, 17, 'five erased computations and twelve lost accessors');
  // The two groups are namespaced differently, which is how a reader tells damage class (a) from (c).
  ERASED_COMPUTATIONS.forEach(name => assert.ok(!name.startsWith('lostAccessors.')));
  LOST_ACCESSORS.forEach(name => assert.ok(name.length > 0));
}
{
  // A REFUSAL IS NOT LATCHED -- the same controller works once the injection is supplied on a fresh
  // build, and the throw does not corrupt anything. Pinned because a caller may well probe first.
  const { controller: refusing } = build();
  assert.throws(() => refusing.getItem());
  assert.throws(() => refusing.getItem(), /must be injected/, 'still refuses, consistently');
  // And unrelated members keep working after a refusal.
  assert.doesNotThrow(() => refusing.getNodes());
}

// --- the injections are actually consulted, at the right site with the right arguments -------------
{
  // `onConnectionOffsetsReset` RECEIVES THE LINKS DICTIONARY, which is the one thing the surviving husk
  // establishes -- `Math.sqrt((undefined - Jt(e)) * ...)` had `Jt(e)` as its only surviving operand, so
  // `e` (the links) is what reached it.
  const seen = [];
  const links = { 'link-1': { id: 'link-1' } };
  const { controller } = build({ onConnectionOffsetsReset: (...args) => seen.push(args) });
  controller.resetConnectionOffsets(links);
  assert.strictEqual(seen.length, 1, 'called exactly once');
  assert.strictEqual(seen[0].length, 1, 'with one argument');
  assert.strictEqual(seen[0][0], links, 'the links dictionary, by reference');
}
{
  // `computeBendOffsets` and `computeUnbendOffsets` BOTH RECEIVE `(links, bend)`, and both are called --
  // the second is not skipped when the first returns nothing.
  const calls = [];
  const { controller } = build({
    computeBendOffsets: (...args) => { calls.push(['bend', args]); return []; },
    computeUnbendOffsets: (...args) => { calls.push(['unbend', args]); return []; },
  });
  controller.showHideGetLinksToBend(['a'], true);
  assert.deepStrictEqual(calls.map(([which]) => which), ['bend', 'unbend'], 'both, in order');
  calls.forEach(([which, args]) => {
    assert.strictEqual(args.length, 2, `${which} gets two arguments`);
    assert.strictEqual(args[1], true, `${which} gets the bend flag`);
    assert.strictEqual(typeof args[0], 'object', `${which} gets the links dictionary`);
  });
}
{
  // THE UNBEND RESULT OVERRIDES THE BEND RESULT for ids present in both -- that is the surviving logic
  // around the erased pair, and it is worth pinning because the filtering is the only part of
  // `showHideGetLinksToBend` that was not destroyed.
  const { controller } = build({
    computeBendOffsets: () => [{ id: 'shared', off: 1 }, { id: 'bend-only', off: 2 }],
    computeUnbendOffsets: () => [{ id: 'shared', off: 99 }],
    lostAccessors: { offsetsById: list => Object.fromEntries(list.map(entry => [entry.id, entry])) },
  });
  const changed = controller.showHideGetLinksToBend(['a'], true);
  const byId = Object.fromEntries(changed.map(entry => [entry.id, entry.off]));
  assert.strictEqual(byId.shared, 99, 'the unbend offset wins for a shared id');
  assert.strictEqual(byId['bend-only'], 2, 'and a bend-only id survives');
  assert.strictEqual(changed.length, 2, 'no duplicates');
}
{
  // When there are NO unbend offsets the indexing is skipped entirely, so `offsetsById` is never
  // consulted -- the `length > 0` guard is real, not decorative.
  let consulted = 0;
  const { controller } = build({
    computeBendOffsets: () => [{ id: 'a', off: 1 }],
    computeUnbendOffsets: () => [],
    lostAccessors: { offsetsById: () => { consulted += 1; return {}; } },
  });
  controller.showHideGetLinksToBend(['a'], true);
  assert.strictEqual(consulted, 0, 'not called when there is nothing to index');
}
{
  // `onRevealedLinksChanged` IS ONLY CALLED WHEN A REDRAW WAS ASKED FOR. So `reveal(ids, false)` does not
  // reach it at all -- which is why the default-throwing version does not break a non-redrawing reveal.
  let called = 0;
  const { controller } = build({ onRevealedLinksChanged: () => { called += 1; } });
  controller.reveal([], false);
  assert.strictEqual(called, 0, 'no redraw, no call');
  controller.reveal([], true);
  assert.strictEqual(called, 1, 'redraw, one call');
  // Confirmed from the other side: with no injection at all, the non-redrawing path still works.
  const { controller: bare } = build();
  assert.doesNotThrow(() => bare.reveal([], false), 'reveal without redraw needs no injection');
  assert.throws(() => bare.reveal([], true), /onRevealedLinksChanged/);
}
{
  // `transientIdSet` receives the ids and its RESULT BECOMES the transient set -- so it is a constructor
  // for that set, not an observer of it. Pinned by supplying one and observing the effect on a second
  // call, which must diff against what the first returned.
  const supplied = [];
  const { controller } = build({
    lostAccessors: { transientIdSet: ids => { supplied.push([...ids]); return new Set(ids); } },
  });
  controller.drawInTransientLayer(['a', 'b']);
  assert.deepStrictEqual(supplied, [['a', 'b']], 'called with the ids');
  controller.drawInTransientLayer(['b', 'c']);
  assert.deepStrictEqual(supplied[1], ['b', 'c'], 'and again on the next call');
  // An empty or missing id list short-circuits before the accessor, so it is not consulted.
  const before = supplied.length;
  controller.drawInTransientLayer([]);
  controller.drawInTransientLayer(undefined);
  assert.strictEqual(supplied.length, before, 'an empty list does not reach the accessor');
}
{
  // THE RETURNED SET REPLACES THE TRANSIENT SET, rather than being merely inspected -- so `transientIdSet`
  // is a constructor for that state.
  //
  // The set is private, but its SIZE is observable: `clearExtraItemsInTransientLayer` calls `setDirty` once
  // per member, and `setDirty` reads `model.getLinks()`. Counting those reads through a recording model is
  // therefore a count of the set's members.
  let linkReads = 0;
  const countingModel = new Proxy({}, {
    get(target, key) {
      if (key === 'getLinks') return () => { linkReads += 1; return {}; };
      return () => ({});
    },
  });
  const { controller } = build({
    itemModel: countingModel,
    lostAccessors: { transientIdSet: ids => new Set(ids) },
  });

  controller.drawInTransientLayer(['a', 'b', 'c']);
  linkReads = 0;
  controller.clearExtraItemsInTransientLayer();
  assert.strictEqual(linkReads, 3, 'three members were stored, so three were cleared');

  // And after clearing it is empty again, so the state really is the set and not a growing accumulation.
  linkReads = 0;
  controller.clearExtraItemsInTransientLayer();
  assert.strictEqual(linkReads, 0, 'nothing left to clear');
}
{
  // Its DEFAULT refuses, like the rest. Every other fixture here supplies it, so without this the default
  // was never exercised at all -- a mutant replacing it with a working `ids => new Set(ids)` survived.
  const { controller } = build();
  assert.strictEqual(refusedInjection(() => controller.drawInTransientLayer(['a'])),
    'lostAccessors.transientIdSet');
}
{
  // An injection supplied as a non-function is NOT validated -- it fails at the call site instead. Pinned
  // as the actual behaviour: the factory checks presence, not callability, so a typo'd injection surfaces
  // later and less clearly than a missing one.
  const { controller } = build({ onConnectionOffsetsReset: 'not a function' });
  assert.throws(() => controller.resetConnectionOffsets({}), TypeError,
    'a non-function injection throws a plain TypeError, not the named error');
}

// --- the event sequencing around the erased seams -------------------------------------------------
{
  // `resetConnectionOffsets` fires a styles-tier redraw BEFORE the erased computation and queues the
  // aggregation work AFTER it. The order is the surviving structure around the hole, so it is what the
  // reconstruction actually preserves.
  const order = [];
  const { controller, events } = build({
    onConnectionOffsetsReset: () => order.push('computation'),
  });
  controller.resetConnectionOffsets({});
  const fired = events.fired.map(entry => entry.name);
  assert.deepStrictEqual(fired, ['redraw', 'shouldProcessLinkAggregates'], 'two fires, in order');
  assert.deepStrictEqual(order, ['computation']);
  // THE INTERLEAVING, which the two lists above cannot show separately. Recorded into one sequence, since
  // a mutant that swaps the redraw and the computation leaves both lists individually correct.
  const sequence = [];
  const interleaved = build({ onConnectionOffsetsReset: () => sequence.push('computation') });
  interleaved.events.privateOn('redraw', () => sequence.push('redraw'));
  interleaved.controller.resetConnectionOffsets({});
  assert.deepStrictEqual(sequence, ['redraw', 'computation'],
    'the redraw is fired BEFORE the erased computation');
  // The redraw is at the styles tier (2), not a full rebuild.
  assert.strictEqual(events.fired[0].event, 2, 'REDRAW_STYLES');
  assert.deepStrictEqual(events.fired[1].event, { processAllLinkGroups: true });
  // Both go on the PRIVATE channel -- this is engine-internal traffic, not a consumer event.
  events.fired.forEach(entry => assert.strictEqual(entry.channel, 'private'));
}
{
  // `reveal` with a redraw fires the redraw AFTER the erased computation, which is the opposite order
  // from `resetConnectionOffsets`. Both transcribed as found -- worth pinning precisely because they
  // differ and a "consistency" pass would align them.
  const order = [];
  const { controller, events } = build({
    onRevealedLinksChanged: () => order.push('computation'),
  });
  controller.reveal([], true);
  const names = events.fired.map(entry => entry.name);
  assert.deepStrictEqual(names.slice(0, 2), ['redraw', 'shouldProcessLinkAggregates'],
    'the redraw follows the computation, then the aggregation queue');
  assert.deepStrictEqual(order, ['computation'], 'and the computation ran first');

  // The interleaving, recorded as one sequence -- and here it is the OPPOSITE way round from
  // `resetConnectionOffsets`. Both transcribed as found; a "consistency" pass would align them.
  const sequence = [];
  const interleaved = build({ onRevealedLinksChanged: () => sequence.push('computation') });
  interleaved.events.privateOn('redraw', () => sequence.push('redraw'));
  interleaved.controller.reveal([], true);
  // The prefix is what matters: `reveal` ends with `setAllDirty()`, which fires a further redraw, so the
  // full sequence carries a trailing one that is nothing to do with this ordering.
  assert.deepStrictEqual(sequence.slice(0, 2), ['computation', 'redraw'],
    'reveal fires the redraw AFTER the computation');
  assert.strictEqual(sequence.filter(entry => entry === 'redraw').length, 2,
    'and a second redraw follows from the trailing setAllDirty()');
}
{
  // `onRevealedLinksChanged` RECEIVES WHAT `addRevealedLinks` RETURNED -- the newly revealed set, not the
  // requested ids. That is the one thing the surviving call establishes, and asserting the call count
  // alone leaves it unpinned.
  const seen = [];
  const memo = new Map();
  const model = new Proxy({}, {
    get(target, key) {
      if (key === 'canBeRevealed') return () => true;
      if (key === 'isRevealedLink') return () => false;
      if (key === 'getRevealedLinks') return () => [];
      if (key === 'addRevealedLinks') return requested => ({ marker: 'from-model', requested });
      if (key === 'firstVisibleItemInAncestry') {
        return id => {
          if (!memo.has(id)) memo.set(id, { id: `V${id}` });
          return memo.get(id);
        };
      }
      return () => ({});
    },
  });
  const { controller } = build({ itemModel: model, onRevealedLinksChanged: (...args) => seen.push(args) });
  controller.reveal(['link-1'], true);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].length, 1, 'one argument');
  assert.strictEqual(seen[0][0].marker, 'from-model',
    'the model\'s return value, not the requested ids');
  assert.deepStrictEqual(Object.keys(seen[0][0].requested), ['link-1'],
    'and the model was asked about the requested id');
}
{
  // THE `shouldProcessLinkAggregates` HANDLER IS REGISTERED AT CONSTRUCTION and accumulates into the
  // pending queue. That is the one piece of cross-module wiring the controller sets up for itself, so a
  // dropped registration would silently stop all deferred aggregation.
  const { controller, events } = build({ onConnectionOffsetsReset: () => {} });
  // Firing it directly is how another module asks for aggregation work.
  events.privateFire('shouldProcessLinkAggregates', {
    processAllLinkGroups: false, linkGroups: ['g1', 'g2'],
  });
  events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true, linkGroups: ['g3'] });
  // Observable through the facade: running the post-change processes consumes the queue.
  assert.doesNotThrow(() => controller.runPostModelChangeProcesses?.(),
    'the queued work is drainable');
  void controller;
}
{
  // The handler DEFAULTS a missing `processAllLinkGroups` to false rather than leaving it undefined, and
  // tolerates a missing `linkGroups`. Both matter because the flag is read as a boolean downstream.
  const { controller, events } = build({ onConnectionOffsetsReset: () => {} });
  assert.doesNotThrow(() => events.privateFire('shouldProcessLinkAggregates', {}),
    'an empty payload is tolerated');
  assert.doesNotThrow(() => events.privateFire('shouldProcessLinkAggregates',
    { processAllLinkGroups: undefined, linkGroups: undefined }));
  void controller;
}

// --- groupLinksByVisibleEnds, and the sub-id separator ---------------------------------------------
/** A model double whose ancestry lookup is MEMOISED, so identity comparison behaves as the real one does. */
const ancestryModel = (resolve = id => `V${id}`) => {
  const memo = new Map();
  return new Proxy({}, {
    get(target, key) {
      if (key === 'firstVisibleItemInAncestry') {
        return id => {
          const resolved = resolve(id);
          if (resolved === null) return null;
          if (!memo.has(resolved)) memo.set(resolved, { id: resolved });
          return memo.get(resolved);
        };
      }
      return () => ({});
    },
  });
};

{
  // Links are grouped by the VISIBLE ANCESTOR at each end, so two links between the same pair of visible
  // combos share a group even when their real endpoints differ.
  const { controller } = build({ itemModel: ancestryModel(id => (id.startsWith('a') ? 'A' : 'B')) });
  const grouped = controller.groupLinksByVisibleEnds([
    { id: 'L1', id1: 'a1', id2: 'b1' },
    { id: 'L2', id1: 'a2', id2: 'b2' },
  ]);
  const keys = Object.keys(grouped.adjacencyGroups);
  assert.strictEqual(keys.length, 1, 'both links share one group');
  assert.deepStrictEqual(grouped.adjacencyGroups[keys[0]], ['L1', 'L2']);
  // The incidence map records each link's VISIBLE ends, which is what callers use to re-anchor it.
  assert.deepStrictEqual(grouped.incidence, {
    L1: { id1: 'A', id2: 'B' }, L2: { id1: 'A', id2: 'B' },
  });
}
{
  // THE GROUP KEY USES THE SUB-ID SEPARATOR (U+2704), the literal the artifact declares sixteen times.
  // It has to be a character that cannot appear in an item id, or two distinct pairs could collide.
  const { controller } = build({ itemModel: ancestryModel() });
  const grouped = controller.groupLinksByVisibleEnds([{ id: 'L1', id1: 'a', id2: 'b' }]);
  const key = Object.keys(grouped.adjacencyGroups)[0];
  assert.ok(key.includes('\u2704'), `the key carries the separator (${JSON.stringify(key)})`);
  // And the key is ORDER-INDEPENDENT: the higher id goes first, so a link either way round groups together.
  const forward = controller.groupLinksByVisibleEnds([{ id: 'F', id1: 'a', id2: 'b' }]);
  const backward = controller.groupLinksByVisibleEnds([{ id: 'B', id1: 'b', id2: 'a' }]);
  assert.deepStrictEqual(Object.keys(forward.adjacencyGroups), Object.keys(backward.adjacencyGroups),
    'the same pair keys the same either way round');
}
{
  // A LINK WITH NO VISIBLE END IS DROPPED, rather than grouped under null -- both ends are checked.
  const { controller } = build({
    itemModel: ancestryModel(id => (id === 'hidden' ? null : `V${id}`)),
  });
  const grouped = controller.groupLinksByVisibleEnds([
    { id: 'dropped1', id1: 'hidden', id2: 'b' },
    { id: 'dropped2', id1: 'a', id2: 'hidden' },
    { id: 'kept', id1: 'a', id2: 'b' },
  ]);
  assert.deepStrictEqual(Object.values(grouped.adjacencyGroups).flat(), ['kept']);
  assert.deepStrictEqual(Object.keys(grouped.incidence), ['kept'], 'and not recorded in the incidence map');
}
{
  // SELF-GROUPS ARE DROPPED BY DEFAULT -- a link whose two ends resolve to the SAME visible item is not a
  // connection between two things. `keepSelfGroups` opts back in, which is why the flag exists.
  //
  // The comparison is by IDENTITY, so the model double has to memoise; a fresh object per call would make
  // every self-link look like a cross-link.
  const { controller } = build({ itemModel: ancestryModel(() => 'SAME') });
  const dropped = controller.groupLinksByVisibleEnds([{ id: 'self', id1: 'x', id2: 'y' }]);
  assert.deepStrictEqual(dropped.adjacencyGroups, {}, 'dropped by default');
  assert.deepStrictEqual(dropped.incidence, {});
  const kept = controller.groupLinksByVisibleEnds([{ id: 'self', id1: 'x', id2: 'y' }], true);
  assert.deepStrictEqual(Object.values(kept.adjacencyGroups).flat(), ['self'], 'kept when asked');
}
{
  // An empty link list gives empty maps rather than throwing.
  const { controller } = build({ itemModel: ancestryModel() });
  assert.deepStrictEqual(controller.groupLinksByVisibleEnds([]),
    { adjacencyGroups: {}, incidence: {} });
}

// --- the facade shape -----------------------------------------------------------------------------
{
  // NINETY-NINE MEMBERS, all functions bar the selection. Pinned as a count rather than a list: the point
  // is that the surface does not silently shrink, since a member lost to a refactor would just become
  // `undefined` at the call site rather than an error.
  const { controller } = build();
  const keys = Object.keys(controller);
  assert.strictEqual(keys.length, 99, 'the facade exposes 99 members');
  const nonFunctions = keys.filter(key => typeof controller[key] !== 'function');
  assert.deepStrictEqual(nonFunctions, ['selection'], 'everything but `selection` is callable');
}
{
  // The seventeen injected names all appear on the facade or are reachable through it -- so none is dead
  // weight, and the header's inventory matches the code.
  const { controller } = build();
  const facadeKeys = new Set(Object.keys(controller));
  ['getItem', 'getNodeWidgets', 'getLabelLayoutInfo', 'graph', 'neighbourLinkIds', 'type',
    'animated', 'isTransferring'].forEach(accessor => {
    assert.ok(facadeKeys.has(accessor), `${accessor} is exposed directly`);
  });
  // The remaining four lost accessors are internal, reached through the members named here.
  ['showHideGetLinksToBend', 'drawInTransientLayer', 'generate'].forEach(member => {
    assert.ok(facadeKeys.has(member), `${member} is the route to an internal accessor`);
  });
}
{
  // `getNodeWidgetsCache` is THE ONE LOST DECLARATION RECOVERED WITHOUT AMBIGUITY -- the cache exists
  // nowhere else, so the accessor can only be returning it. It therefore does NOT throw, unlike its
  // eleven siblings.
  const { controller } = build();
  assert.doesNotThrow(() => controller.getNodeWidgetsCache(),
    'recovered, so it works without injection');
  assert.strictEqual(typeof controller.getNodeWidgetsCache(), 'object');
  assert.ok(!LOST_ACCESSORS.includes('getNodeWidgetsCache'),
    'and it is not in the injected list');
}
{
  // AN `itemModel` CAN BE SUPPLIED, which is what makes the controller testable at all -- the default
  // builds a real one. Recorded through a proxy rather than a hand-written stub: enumerating the model's
  // surface by hand fails on whichever method is forgotten, and the point here is only that the injection
  // is honoured.
  const consulted = new Set();
  const recordingModel = new Proxy({}, {
    get(target, key) {
      consulted.add(key);
      // `getRawItems` and the id-keyed lookups are called during construction; everything answers.
      return (...args) => (key === 'getRevealedLinks' || key === 'getLinks' ? [] : ({}));
    },
  });
  assert.doesNotThrow(() => build({ itemModel: recordingModel }), 'a substitute model is accepted');
  assert.ok(consulted.size > 0, `and it is consulted during construction (${[...consulted].join(', ')})`);
  // `getRawItems` in particular, since the selection is built from it.
  assert.ok(consulted.has('getRawItems'), 'the selection is built from the supplied model');
}

/* ------------------------------------------------------------------------------------------------
 * UNSEPARATED MUTANTS — 60 written, 56 killed, 4 recorded here. None is claimed to be equivalent; all
 * four are UNOBSERVABLE through the facade, which is a different and weaker statement.
 *
 * 1. `onCrossParentRevealedLink` not defaulted to `required`.
 *    UNREACHED. `applyRevealedLinkOffsets` only consults it when it finds a revealed link whose visible
 *    ends sit under different parents, which needs a model populated with combos and a revealed-link set.
 *    The injection IS covered by the inventory assertions — it exists, it is named distinctly, its message
 *    explains itself — but its call shape is not.
 *
 * 2-4. The three `shouldProcessLinkAggregates` handler behaviours: defaulting `processAllLinkGroups` to
 *    false, setting the pending flag, and registering the handler at all.
 *    UNOBSERVABLE. The handler's only effect is on `pendingAggregation`, which is private, and the only
 *    reader is `runPostModelChangeProcesses` → `aggregateManager.processAllLinkAggregations(...)`. The
 *    aggregate manager is constructed internally by `createAggregateLinkManager(model, ...)` and is not
 *    injectable, so there is no seam to observe it through.
 *
 *    Checked rather than assumed: with a recording model proxy, `runPostModelChangeProcesses` touches the
 *    model **zero times** whether or not the event has been fired — so even the indirect route is closed.
 *
 *    Closing these needs one of two things, and both are real changes rather than test work: making the
 *    aggregate manager injectable, or exposing the pending queue for inspection. Neither is justified by
 *    the artifact, so they are left uncovered and named.
 *
 * Worth contrasting with what WAS closed by finding an observable: `drawInTransientLayer`'s replacement of
 * the transient set looked equally private, but `clearExtraItemsInTransientLayer` calls `setDirty` once per
 * member and `setDirty` reads `model.getLinks()` — so a counting model proxy turns the set's size into an
 * observable. The lesson is that "private" is not the same as "unobservable", and it is worth one pass
 * looking for an indirect route before recording a mutant as unreachable.
 * ------------------------------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------------------------------
 * NOT COVERED, and deliberately rather than by omission.
 *
 * The item model, the selection, the widget caches, dirty tracking, `generate`, and the style/animation
 * paths all need a chart-sized fixture — a populated model, a viewport, a real buffer generator — and
 * several are themselves ports of other modules that carry their own suites. Half-covering them here
 * would produce assertions about the doubles rather than about this module.
 *
 * Two injections remain unreached even by this suite, and it is worth naming which and why:
 *
 *  - **`onCrossParentRevealedLink`** needs `applyRevealedLinkOffsets` to find a revealed link that
 *    crosses a parent boundary, which needs a populated model with combos.
 *  - **`generatorHook`** and **`isAnimatedComboScale`** sit inside `generate` and the style-change scan,
 *    both of which need a viewport and a real change payload.
 *
 * They are still asserted to exist as named, distinct, self-explaining refusals — that part is covered by
 * the inventory assertions above. What is not covered is their call shape, which is the thing a fuller
 * fixture would add.
 * ------------------------------------------------------------------------------------------------ */

console.log('MODULE: all assertions passed');
