/**
 * Persisted suite for `createChartItemsApi` (`src/chartItemsApi.js`), slice two of the artifact's `VI`.
 *
 * Kept whole, like the other facade suites: every check kills a specific mutant. The collaborators are
 * recording stubs and most assertions are about *what was called with what*, because that is the
 * contract — this module's job is to turn a public call into a model or controller call, and an argument
 * in the wrong position is the failure mode.
 *
 * Run: node chart-items.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  applyCombosShorthand, clampOpacity, createChartItemsApi,
} from '../src/chartItemsApi.js';

function recorder() {
  const calls = [];
  return {
    calls,
    /** Records, and invokes a trailing function argument so promises settle. */
    method: name => (...args) => {
      calls.push([name, ...args]);
      const last = args[args.length - 1];
      if ('function' === typeof last) last();
    },
    /** Records and returns a fixed value, without invoking anything. */
    value: (name, result) => (...args) => { calls.push([name, ...args]); return result; },
  };
}

function build(o = {}) {
  // One ordered log across every collaborator: several behaviours here are about the ORDER of calls to
  // different objects, which per-object logs cannot see.
  const order = [];
  const c = recorder();
  const m = recorder();
  const trace = (label, target) => new Proxy(target, {
    get(obj, key) {
      const value = obj[key];
      if ('function' !== typeof value) return value;
      return (...args) => { order.push(`${label}.${String(key)}`); return value(...args); };
    },
  });
  const warnings = [];
  const controller = {
    calls: c.calls,
    render: c.method('render'),
    setLastLayout: c.method('setLastLayout'),
    getLastLayout: () => ({ name: 'organic', tightness: 3, orientation: 'down' }),
    setProperties: c.method('setProperties'),
    animateProperties: c.method('animateProperties'),
    animateBackgroundOpacity: c.method('animateBackgroundOpacity'),
    backgroundOpacity: c.method('backgroundOpacity'),
    ping: c.method('ping'),
    setItem: c.method('setItem'),
    removeItem: c.method('removeItem'),
    filter: c.method('filter'),
    foreground: c.method('foreground'),
    hide: c.method('hide'),
    show: (...args) => {
      c.calls.push(['show', ...args]);
      const callback = args.find(a => 'function' === typeof a);
      if (callback) callback();
    },
    labelPosition: c.value('labelPosition', 'POS'),
    combo: {
      internalUse: {
        hide: (...args) => { c.calls.push(['combo.hide', ...args]); return ['EXPANDED']; },
        show: (...args) => {
          c.calls.push(['combo.show', ...args]);
          return o.revealed ?? ['EXPANDED'];
        },
        ensureMinimumOpenComboSize: c.method('combo.ensureMinimumOpenComboSize'),
      },
    },
  };
  const nodesById = o.nodesById ?? {};
  const model = 'model' in o ? o.model : {
    calls: m.calls,
    getByID: m.value('getByID', 'ANY'),
    getNodeByID: (...args) => { m.calls.push(['getNodeByID', ...args]); return nodesById[args[0]]; },
    getLinkByID: m.value('getLinkByID', 'LINK'),
    getItem: (...args) => {
      m.calls.push(['getItem', ...args]);
      return (o.missing ?? []).includes(args[0]) ? undefined : `ITEM:${args[0]}`;
    },
    firstVisibleItemInAncestry: (...args) => {
      m.calls.push(['firstVisibleItemInAncestry', ...args]);
      return o.ancestor;
    },
    setAllDirty: m.method('setAllDirty'),
    setAllLinksDirty: m.method('setAllLinksDirty'),
    setProperties: (...args) => { m.calls.push(['setProperties', ...args]); return ['CHANGED']; },
    refireAllLinkAggregationEvents: m.method('refireAllLinkAggregationEvents'),
    removeItem: m.method('removeItem'),
    validateCombos: m.method('validateCombos'),
    each: (...args) => { m.calls.push(['each', ...args]); return 'EACH_RESULT'; },
  };
  const busCalls = [];
  const imageCalls = [];
  const api = createChartItemsApi({
    model: model && trace('model', model),
    controller: trace('controller', controller),
    view: 'VIEW',
    imageManager: {
      invokeWhenImagesHaveLoaded: (cb) => { imageCalls.push('wait'); cb(); },
    },
    events: {
      fire: (...args) => { order.push('events.fire'); busCalls.push(['fire', ...args]); },
    },
    legacyEvents: {
      trigger: (...args) => { order.push('legacy.trigger'); busCalls.push(['trigger', ...args]); },
    },
    itemNormalizer: o.itemNormalizer ?? {
      typeCheck: () => {},
      filterNodesAndLinks: (...args) => {
        c.calls.push(['filterNodesAndLinks', ...args]);
        return { nodes: o.normalisedNodes ?? {} };
      },
    },
    nodeWidgetBuilder: o.nodeWidgetBuilder ?? { getWidgets: () => undefined },
    getAggregateInfo: o.getAggregateInfo ?? (() => undefined),
    warn: (...parts) => warnings.push(parts.join('')),
  });
  return { api, controller, model, busCalls, imageCalls, warnings, order };
}

// --- clampOpacity ---------------------------------------------------------------------------------
{
  assert.strictEqual(clampOpacity(0.5), 0.5, 'a number in range passes through');
  assert.strictEqual(clampOpacity(-3), 0, 'below range clamps to 0');
  assert.strictEqual(clampOpacity(7), 1, 'above range clamps to 1');
  assert.strictEqual(clampOpacity(0), 0, 'zero is a number, not a flag');
  assert.strictEqual(clampOpacity(true), 1, 'a flag becomes 1');
  assert.strictEqual(clampOpacity(false), 0);
  assert.strictEqual(clampOpacity(''), 0, 'and so does any falsy non-number');
  assert.strictEqual(clampOpacity(null), 0);
  assert.strictEqual(clampOpacity(undefined), 0);
  assert.strictEqual(clampOpacity('yes'), 1, 'a truthy non-number is fully opaque');
  assert.strictEqual(clampOpacity({}), 1);
  // NaN is a number, so it goes through the clamp rather than the flag branch.
  assert.ok(Number.isNaN(clampOpacity(Number.NaN)), 'NaN survives the clamp as NaN');
}

// --- the recovered call sites: background opacity goes through the clamp ---------------------------
{
  const { api, controller } = build();
  api.setBackgroundOpacity(7);
  assert.deepStrictEqual(controller.calls.at(-1), ['backgroundOpacity', 1],
    'the value is clamped, not passed raw and not replaced by a boolean');
  api.setBackgroundOpacity(0.25);
  assert.deepStrictEqual(controller.calls.at(-1), ['backgroundOpacity', 0.25]);
  api.setBackgroundOpacity(true);
  assert.deepStrictEqual(controller.calls.at(-1), ['backgroundOpacity', 1]);
}
{
  const { api, controller } = build();
  api.animateBackgroundOpacity(-2, { time: 120 }, 'DONE');
  assert.deepStrictEqual(controller.calls.at(-1),
    ['animateBackgroundOpacity', 0, 120, 'DONE'],
    'clamped value, then the time, then the callback');
  const { api: defaulted, controller: c2 } = build();
  defaulted.animateBackgroundOpacity(0.5);
  assert.strictEqual(c2.calls.at(-1)[2], 500, 'the default duration is 500, not 1000');
}

// --- applyCombosShorthand -------------------------------------------------------------------------
{
  const underlying = { combos: true };
  applyCombosShorthand(underlying);
  assert.strictEqual(underlying.items, 'underlying', 'combos:true reaches inside');
  const toplevel = { combos: false };
  applyCombosShorthand(toplevel);
  assert.strictEqual(toplevel.items, 'toplevel',
    'combos:false is honoured -- the test is typeof, not truthiness');
  const explicit = { combos: true, items: 'toplevel' };
  applyCombosShorthand(explicit);
  assert.strictEqual(explicit.items, 'toplevel', 'an explicit items always wins');
  const notBoolean = { combos: 'yes' };
  applyCombosShorthand(notBoolean);
  assert.strictEqual(notBoolean.items, undefined, 'a non-boolean combos is not shorthand');
  const none = {};
  applyCombosShorthand(none);
  assert.deepStrictEqual(none, {}, 'and no combos key changes nothing');
  applyCombosShorthand(undefined);
  applyCombosShorthand(null);
}

// --- privateGetItem: type selects the lookup -------------------------------------------------------
{
  const { api, model } = build();
  assert.strictEqual(api.privateGetItem('n1'), 'ANY', 'no type means getByID');
  assert.deepStrictEqual(model.calls.at(-1), ['getByID', 'n1']);
  api.privateGetItem('n1', 'node');
  assert.strictEqual(model.calls.at(-1)[0], 'getNodeByID');
  api.privateGetItem('l1', 'link');
  assert.strictEqual(model.calls.at(-1)[0], 'getLinkByID');
  api.privateGetItem('x', 'all');
  assert.strictEqual(model.calls.at(-1)[0], 'getByID');
  // An array in, an array out.
  assert.deepStrictEqual(api.privateGetItem(['a', 'b'], 'link'), ['LINK', 'LINK']);
  assert.strictEqual(build({ model: undefined }).api.privateGetItem('n1'), null,
    'null before the model exists');
}

// --- firstVisibleNodeInAncestry keeps nodes and discards links ------------------------------------
{
  const node = { id: 'n1', type: 'node' };
  assert.strictEqual(build({ ancestor: node }).api.firstVisibleNodeInAncestry('x'), node);
  assert.strictEqual(build({ ancestor: { id: 'l1', type: 'link' } })
    .api.firstVisibleNodeInAncestry('x'), null,
  'a link ancestor is discarded -- the callers need something with a position');
  assert.strictEqual(build({ ancestor: undefined }).api.firstVisibleNodeInAncestry('x'), null);
  assert.strictEqual(build({ model: undefined }).api.firstVisibleNodeInAncestry('x'), null);
}

// --- setAllDirty renders BEFORE marking, setAllLinksDirty merges the layout -----------------------
{
  const { api, order } = build();
  api.setAllDirty();
  // Order matters and reads backwards: the render flushes what is already pending, and the flag then
  // applies to the next frame.
  assert.deepStrictEqual(order, ['controller.render', 'model.setAllDirty'],
    'the render comes BEFORE the dirty flag');
}
{
  const { api, controller, model } = build();
  api.setAllLinksDirty();
  assert.ok(!controller.calls.some(c => 'setLastLayout' === c[0]),
    'an undefined argument skips the layout record entirely');
  assert.ok(model.calls.some(c => 'setAllLinksDirty' === c[0]), 'but still redraws');
}
{
  const { api, controller } = build();
  api.setAllLinksDirty({ linkShape: 'curved' });
  const [, written] = controller.calls.find(c => 'setLastLayout' === c[0]);
  assert.strictEqual(written.name, 'organic', 'the previous layout is preserved');
  assert.strictEqual(written.tightness, 3);
  assert.strictEqual(written.linkShape, 'curved', 'with the new shape over it');
  assert.strictEqual(written.orientation, undefined,
    'and an unspecified orientation overwrites the old one with undefined');
}

// --- setNonImageProperties forwards only what changed to render ------------------------------------
{
  const { api, controller, model } = build();
  api.setNonImageProperties({ id: 'n1', c: 'red' });
  assert.deepStrictEqual(model.calls.at(-1), ['setProperties', { id: 'n1', c: 'red' }, false, true],
    'the middle false is the might-be-images flag, hard-wired on this path');
  assert.deepStrictEqual(controller.calls.at(-1), ['render', ['CHANGED']],
    'and only the changed set is rendered');
  const { api: quiet, model: m2 } = build();
  quiet.setNonImageProperties({ id: 'n1' }, false);
  assert.strictEqual(m2.calls.at(-1)[3], false, 'the redraw flag is forwarded');
}

// --- the thin model delegations -------------------------------------------------------------------
{
  const { api, model, controller } = build();
  api.refireLinkAggregationEvents();
  assert.deepStrictEqual(model.calls.at(-1), ['refireAllLinkAggregationEvents']);
  api.validateCombos();
  assert.deepStrictEqual(model.calls.at(-1), ['validateCombos']);
  api.privateRemoveItem(['a'], false);
  assert.deepStrictEqual(model.calls.at(-1), ['removeItem', ['a'], false],
    'the redraw flag is forwarded');
  assert.ok(controller.calls.some(c => 'render' === c[0]), 'and it renders');
  const { api: defaulted, model: m2 } = build();
  defaulted.privateRemoveItem('a');
  assert.strictEqual(m2.calls.at(-1)[2], true, 'defaulting to true');
}

// --- disableAllMethods replaces every method, without emptying the object -------------------------
{
  const { api } = build();
  const stale = { arrange: () => 'ok', load: () => 'ok' };
  api.disableAllMethods(stale);
  assert.deepStrictEqual(Object.keys(stale).sort(), ['arrange', 'load'],
    'the keys are still there, so a stale caller gets a named error not a type error');
  assert.throws(() => stale.arrange(), /Chart has been destroyed/);
  assert.throws(() => stale.load(), /Chart has been destroyed/);
}

// --- getNodeSizes measures nodes that are not in the chart -----------------------------------------
{
  // A real widget set always carries `scaleFactorToApply`; `nodeBox` scales its union by it.
  const widgetsById = {
    n1: {
      body: { type: 'rectangle', x1: -10, y1: -5, x2: 10, y2: 5 },
      scaleFactorToApply: 1,
    },
  };
  const { api, controller } = build({
    normalisedNodes: { n1: { id: 'n1' }, n2: { id: 'n2' } },
    nodeWidgetBuilder: { getWidgets: node => widgetsById[node.id] },
  });
  const boxes = api.getNodeSizes([{ id: 'n1' }, { id: 'n2' }]);
  assert.strictEqual(boxes.length, 2, 'one box per normalised node');
  assert.deepStrictEqual(boxes[1], { x1: 0, y1: 0, x2: 0, y2: 0 },
    'an unmeasurable node yields a degenerate box, so the result lines up with the input');
  assert.ok(boxes[0].x2 > boxes[0].x1, 'and a measurable one a real box');
  const [, specs, , , options] = controller.calls.find(c => 'filterNodesAndLinks' === c[0]);
  assert.ok(Array.isArray(specs), 'the specifications are passed as an array');
  assert.deepStrictEqual(options, { selfLinks: false },
    'self-links cannot exist for a node that is not in a chart yet');
}
{
  // The input is CLONED before validation, so a normaliser that rewrites what it is given cannot reach
  // back into the caller's object. The stub rewrites, which is what makes the clone observable.
  const caller = { id: 'n1', c: 'red' };
  const { api } = build({
    normalisedNodes: {},
    itemNormalizer: {
      typeCheck: (specs) => { specs.forEach((spec) => { spec.c = 'NORMALISED'; }); },
      filterNodesAndLinks: () => ({ nodes: {} }),
    },
  });
  api.getNodeSizes(caller);
  assert.strictEqual(caller.c, 'red', "the caller's object is untouched by validation");
}

// --- setProperties waits for images WHETHER OR NOT anything was set -------------------------------
{
  const { api, controller, imageCalls } = build();
  await api.setProperties({ id: 'n1', u: 'pic.png' }, true);
  assert.deepStrictEqual(controller.calls[0],
    ['setProperties', { id: 'n1', u: 'pic.png' }, true, false, true, false],
    'redraw, then false, true, and the unnamed flag');
  assert.deepStrictEqual(imageCalls, ['wait']);
}
{
  const { api, controller, imageCalls } = build();
  await api.setProperties(null);
  assert.strictEqual(controller.calls.length, 0, 'nothing was set');
  assert.deepStrictEqual(imageCalls, ['wait'],
    'but it still waits, so it is usable as a settle barrier');
}
{
  const { api, controller } = build();
  await api.setProperties({ id: 'n' });
  assert.strictEqual(controller.calls[0][2], false, 'redraw defaults to false');
}

// --- animatePropertiesInternal --------------------------------------------------------------------
{
  const { api, controller } = build();
  api.animatePropertiesInternal('n1', { time: 250, easing: 'ease' }, 'A', 'B', 'C', 'DONE');
  const call = controller.calls.find(c => 'animateProperties' === c[0]);
  assert.deepStrictEqual(call[1], ['n1'], 'items are coerced to an array');
  assert.deepStrictEqual(call[2], { time: 250, easing: 'ease', queue: true },
    'options are completed with queue:true');
  assert.strictEqual(call[3], 'A');
  assert.strictEqual(call[4], 'B');
  assert.strictEqual(call[5], 'C');
  assert.strictEqual(call[6], undefined, 'two real positional gaps');
  assert.strictEqual(call[7], undefined);
  assert.strictEqual(call[8], 'DONE', 'so the completion callback lands eighth');
}
{
  // A duration that cannot be animated becomes an instant change, not an endless one.
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const { api, controller } = build();
    api.animatePropertiesInternal('n1', { time: bad });
    assert.strictEqual(controller.calls.find(c => 'animateProperties' === c[0])[2].time, 0,
      `time ${bad} becomes 0`);
  }
  const { api, controller } = build();
  api.animatePropertiesInternal('n1');
  assert.strictEqual(controller.calls.find(c => 'animateProperties' === c[0])[2].time, 1000,
    'and an absent one takes the default');
  const { api: zero, controller: c2 } = build();
  zero.animatePropertiesInternal('n1', { time: 0 });
  assert.strictEqual(c2.calls.find(c => 'animateProperties' === c[0])[2].time, 0,
    'zero is already fine and is left alone');
}

// --- ping -----------------------------------------------------------------------------------------
{
  const { api, controller } = build();
  await api.ping('n1');
  const [, ids, options] = controller.calls.find(c => 'ping' === c[0]);
  assert.strictEqual(ids, 'n1');
  assert.deepStrictEqual(options,
    { c: '#909090', w: 20, r: 80, time: 800, repeat: 1, lw: 40 });
  const { api: custom, controller: c2 } = build();
  await custom.ping('n1', { c: 'red', time: 50 });
  const resolved = c2.calls.find(c => 'ping' === c[0])[2];
  assert.strictEqual(resolved.c, 'red', 'caller values win');
  assert.strictEqual(resolved.time, 50);
  assert.strictEqual(resolved.r, 80, 'and the rest still default');
}

// --- getItem --------------------------------------------------------------------------------------
{
  const { api } = build();
  assert.strictEqual(api.getItem('n1'), 'ITEM:n1');
  assert.deepStrictEqual(api.getItem(['a', 'b']), ['ITEM:a', 'ITEM:b'], 'an array in, an array out');
  assert.strictEqual(build({ model: undefined }).api.getItem('n1'), null,
    'null before the model exists');
  // ASYMMETRY IN THE ORIGINAL, transcribed: the array branch does not check for a model first.
  assert.throws(() => build({ model: undefined }).api.getItem(['a']), TypeError,
    'while an array lookup before load throws');
}

// --- setItem announces on BOTH buses, before touching the model ------------------------------------
{
  const { api, controller, busCalls, imageCalls, order } = build();
  await api.setItem([{ id: 'n1' }]);
  assert.ok(
    order.indexOf('legacy.trigger') < order.indexOf('controller.setItem')
      && order.indexOf('events.fire') < order.indexOf('controller.setItem'),
    'both notices are fired BEFORE the model changes, so a listener can still read the old state',
  );
  assert.deepStrictEqual(busCalls, [
    ['trigger', 'prechange', 'properties'],
    ['fire', 'prechange', { type: 'properties' }],
  ], 'the legacy positional form and the modern object form, both');
  assert.deepStrictEqual(controller.calls[0], ['setItem', [{ id: 'n1' }]]);
  assert.ok(controller.calls.some(c => 'render' === c[0]));
  assert.deepStrictEqual(imageCalls, ['wait'], 'and it waits for images');
}
{
  const { api, controller, busCalls } = build();
  const result = await api.setItem(null);
  assert.strictEqual(result, undefined);
  assert.strictEqual(controller.calls.length, 0, 'a falsy argument does nothing');
  assert.deepStrictEqual(busCalls, [], 'and announces nothing -- no change, no notice');
}

// --- removeItem refuses aggregate links, with a warning, and proceeds with the rest ---------------
{
  const { api, controller, warnings, busCalls } = build({
    getAggregateInfo: id => ('agg' === id ? { isAggregate: true } : undefined),
  });
  api.removeItem(['n1', 'agg', 'n2']);
  assert.deepStrictEqual(controller.calls.find(c => 'removeItem' === c[0]),
    ['removeItem', ['n1', 'n2']], 'the aggregate is dropped and the rest proceed');
  assert.strictEqual(warnings.length, 1, 'one warning');
  assert.ok(warnings[0].includes('agg'), 'naming the id');
  assert.ok(warnings[0].includes('aggregateLinks'), 'and the option that prevents it');
  assert.deepStrictEqual(busCalls, [
    ['trigger', 'prechange', 'delete'],
    ['fire', 'prechange', { type: 'delete' }],
  ]);
}
{
  // An id the model does not hold is dropped SILENTLY: already gone is not the same as impossible.
  const { api, controller, warnings } = build({ missing: ['ghost'] });
  api.removeItem(['n1', 'ghost']);
  assert.deepStrictEqual(controller.calls.find(c => 'removeItem' === c[0]),
    ['removeItem', ['n1']]);
  assert.deepStrictEqual(warnings, [], 'no warning for something already absent');
}
{
  // An aggregate id the model does not hold warns about neither -- the warning needs both conditions.
  const { api, warnings } = build({
    missing: ['agg'], getAggregateInfo: () => ({ isAggregate: true }),
  });
  api.removeItem('agg');
  assert.deepStrictEqual(warnings, [], 'no item, no warning');
}
{
  const { api, controller } = build();
  api.removeItem('n1');
  assert.deepStrictEqual(controller.calls.find(c => 'removeItem' === c[0]),
    ['removeItem', ['n1']], 'a bare id is coerced to an array');
}

// --- each -----------------------------------------------------------------------------------------
{
  const { api, model } = build();
  const visit = () => {};
  assert.strictEqual(api.each({ type: 'node' }, visit), 'EACH_RESULT', 'the result passes through');
  assert.deepStrictEqual(model.calls.at(-1),
    ['each', { type: 'node', items: 'underlying' }, false, visit],
    'options, then a hard-wired false, then the visitor');
  const { api: defaulted, model: m2 } = build();
  defaulted.each(undefined, visit);
  assert.deepStrictEqual(m2.calls.at(-1)[1], { type: 'all', items: 'underlying' });
}

// --- filterOptions: hideSingletons keys off the CALLER's type, not the default --------------------
{
  const { api } = build();
  assert.strictEqual(api.filterOptions({ type: 'link' }).hideSingletons, true,
    "filtering links strands nodes, so hiding them is the default");
  assert.strictEqual(api.filterOptions({ type: 'node' }).hideSingletons, false,
    'filtering nodes does not');
  assert.strictEqual(api.filterOptions({}).hideSingletons, false,
    'and the type:all DEFAULT cannot trigger it -- the test reads the raw options');
  assert.strictEqual(api.filterOptions().hideSingletons, false, 'absent options likewise');
  assert.strictEqual(api.filterOptions(null).hideSingletons, false, 'and null');
  assert.strictEqual(api.filterOptions({ type: 'link', hideSingletons: false }).hideSingletons,
    false, 'an explicit value always wins');
  const resolved = api.filterOptions({});
  assert.strictEqual(resolved.type, 'all');
  assert.strictEqual(resolved.items, 'underlying');
  assert.strictEqual(resolved.animate, true);
  assert.strictEqual(resolved.time, 1000);
  assert.strictEqual(resolved.updateGlyph, true);
  // The combos shorthand is applied on the way through. `false`, not `true`, because `underlying` is
  // also the default and would pass either way.
  assert.strictEqual(api.filterOptions({ combos: false }).items, 'toplevel');
}

// --- filter and foreground ------------------------------------------------------------------------
{
  const { api, controller } = build();
  const predicate = () => true;
  await api.filter(predicate, { type: 'link' });
  const [, fn, options] = controller.calls.find(c => 'filter' === c[0]);
  assert.strictEqual(fn, predicate, 'the predicate is passed first');
  assert.strictEqual(options.hideSingletons, true, 'with the resolved options');
}
{
  const { api, controller } = build();
  const predicate = () => true;
  // `combos: false` rather than true, because `underlying` is also the DEFAULT -- only the toplevel
  // answer proves the shorthand ran.
  await api.foreground(predicate, { combos: false });
  const [, fn, options] = controller.calls.find(c => 'foreground' === c[0]);
  assert.strictEqual(fn, predicate);
  assert.strictEqual(options.type, 'node',
    "foreground defaults to node, unlike filter and each -- a link without its ends would float");
  assert.strictEqual(options.items, 'toplevel', 'the combos shorthand applied');
  assert.strictEqual(options.foregroundOpenCombos, true);
  assert.strictEqual(options.hideSingletons, undefined, 'and no filter-only options leak in');
}

// --- hide -----------------------------------------------------------------------------------------
{
  const { api, controller } = build();
  await api.hide('n1', true);
  // Combos are consulted first: hiding a combo's id alone would leave its contents parentless.
  const comboCall = controller.calls.find(c => 'combo.hide' === c[0]);
  assert.deepStrictEqual(comboCall[1], ['n1'], 'the id list, coerced');
  assert.strictEqual(comboCall[2].animate, true, 'and the resolved options');
  const hideCall = controller.calls.find(c => 'hide' === c[0]);
  assert.deepStrictEqual(hideCall[1], ['EXPANDED'],
    "the EXPANDED list is what gets hidden, not the caller's");
  assert.strictEqual(hideCall[2].updateGlyph, true);
}
{
  const { api, controller } = build();
  await api.hide('n1', { animate: true, updateGlyph: false });
  assert.strictEqual(controller.calls.find(c => 'hide' === c[0])[2].updateGlyph, false,
    "the caller's updateGlyph survives the second defaults pass");
}
{
  for (const empty of [null, undefined, '']) {
    const { api, controller } = build();
    await api.hide(empty);
    assert.strictEqual(controller.calls.length, 0, `hide(${JSON.stringify(empty)}) does nothing`);
  }
  // But an empty ARRAY is not empty by this test, and goes through.
  const { api, controller } = build();
  await api.hide([]);
  assert.ok(controller.calls.some(c => 'combo.hide' === c[0]), 'an empty array is still processed');
}

// --- show, and the combo it grows afterwards -------------------------------------------------------
{
  const { api, controller } = build({
    revealed: ['a', 'b', 'c'],
    nodesById: {
      a: { id: 'a', _combo: {} },
      b: { id: 'b', parentId: 'p1' },
      c: { id: 'c', _combo: {}, parentId: 'p2' },
    },
  });
  await api.show('n1', true, { animate: true });
  const showCall = controller.calls.find(c => 'show' === c[0]);
  assert.deepStrictEqual(showCall[1], ['a', 'b', 'c'], 'the expanded list is shown');
  assert.strictEqual(showCall[2], true, 'the link-ends flag, coerced to a boolean');
  assert.strictEqual(showCall[3].updateGlyph, true);

  const grow = controller.calls.find(c => 'combo.ensureMinimumOpenComboSize' === c[0]);
  assert.deepStrictEqual(grow[1].sort(), ['a', 'c', 'p1', 'p2'],
    'a revealed node contributes its OWN id when it is a combo, and its parent id -- both when both');
}
{
  const { api, controller } = build({ revealed: ['x'], nodesById: {} });
  await api.show('n1');
  assert.deepStrictEqual(
    controller.calls.find(c => 'combo.ensureMinimumOpenComboSize' === c[0])[1], [],
    'a revealed id the model does not know contributes nothing');
  assert.strictEqual(controller.calls.find(c => 'show' === c[0])[2], false,
    'and the link-ends flag defaults to false');
}
{
  for (const empty of [null, undefined, '']) {
    const { api, controller } = build();
    const result = await api.show(empty);
    assert.strictEqual(result, undefined);
    assert.strictEqual(controller.calls.length, 0, `show(${JSON.stringify(empty)}) does nothing`);
  }
}

// --- labelPosition --------------------------------------------------------------------------------
{
  const { api, controller } = build();
  assert.strictEqual(api.labelPosition('n1', 2), 'POS');
  assert.deepStrictEqual(controller.calls.at(-1), ['labelPosition', 'n1', 'VIEW', 2],
    'the view is passed explicitly, between the id and the index');
  assert.strictEqual(build({ model: undefined }).api.labelPosition('n1', 0), null);
}

console.log('MODULE: all assertions passed');
