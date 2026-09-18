/**
 * Persisted suite for `chartWiring.js` (slice eight of `VI`) and the three helpers in
 * `chartQueryHelpers.js` (slice seven).
 *
 * The wiring's behaviour IS its order and its arguments: who is built before whom, who is handed to whom,
 * and which references are late-bound. So this suite uses ONE ordered log across every collaborator and
 * checks positions, not just presence. Stubs return distinct objects so a mutant cannot substitute one
 * for another and go unnoticed.
 *
 * Run: node chart-wiring.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { wireChartServices, wireDrawScheduling } from '../src/chart/chartWiring.js';
import { createChartQueryHelpers } from '../src/chart/chartQueryHelpers.js';
import { applyDefaults } from '../src/chart/coreUtils.js';

// --- harness --------------------------------------------------------------------------------------
function buildWiring(o = {}) {
  const order = [];
  const calls = {};
  const note = (name, args) => { order.push(name); (calls[name] ??= []).push(args); };

  const made = {};
  const factory = (name, extra = {}) => (...args) => {
    note(name, args);
    // A distinct object per factory, so a swapped argument is visible.
    made[name] = { __made: name, ...extra };
    return made[name];
  };

  const internalApi = {
    privateGetAncestryIds: () => 'ANCESTRY',
    privateFirstVisibleNodeInAncestry: () => 'FIRST_VISIBLE',
    allowDraw: () => 'PLACEHOLDER',
  };
  const events = { privateOn: (...a) => note('events.privateOn', a) };
  const legacyEvents = { __made: 'legacyEvents' };
  const imageManager = { __made: 'imageManager' };
  const canvasApi = { privateGetElement: () => { note('privateGetElement', []); return { __made: 'element' }; } };
  const graphemes = { __made: 'graphemes' };
  const validatorTables = { __made: 'validatorTables' };
  const webglRenderer = { __made: 'webglRenderer' };

  const factories = {
    createIconAlignmentStore: factory('createIconAlignmentStore'),
    createItemGenerator: factory('createItemGenerator'),
    createItemNormalizer: factory('createItemNormalizer'),
    createNodeWidgetBuilder: factory('createNodeWidgetBuilder'),
    createInteractionController: factory('createInteractionController'),
    createMapFacade: factory('createMapFacade', {
      internalUse: { setDependencies: (...a) => note('mapFacade.setDependencies', a) },
    }),
    createViewport: factory('createViewport'),
    createOverlayManager: factory('createOverlayManager'),
    createController: factory('createController', {
      setServices: (...a) => note('controller.setServices', a),
      hittest: (...a) => { note('controller.hittest', a); return 'HIT'; },
    }),
    createInteractionsController: factory('createInteractionsController', {
      setServices: (...a) => note('interactions.setServices', a),
    }),
    createImageExporter: factory('createImageExporter'),
    createPointerInput: factory('createPointerInput'),
    wireInputHandlers: (...a) => note('wireInputHandlers', a),
    ...(o.factories ?? {}),
  };

  const wired = wireChartServices({
    internalApi, events, legacyEvents, imageManager, canvasApi, webglRenderer, graphemes,
    validatorTables, factories,
  });
  return {
    wired, order, calls, made, internalApi, events, legacyEvents, imageManager, graphemes,
    validatorTables, webglRenderer,
  };
}

const orderOf = (order, name) => {
  const at = order.indexOf(name);
  assert.notStrictEqual(at, -1, `${name} never happened`);
  return at;
};
const argsOf = (calls, name) => {
  assert.ok(calls[name], `${name} was never called`);
  assert.strictEqual(calls[name].length, 1, `${name} was called ${calls[name].length} times, want 1`);
  return calls[name][0];
};

// --- construction order ---------------------------------------------------------------------------
{
  const { order } = buildWiring();
  const sequence = [
    'createIconAlignmentStore',
    'createItemGenerator',
    'createInteractionController',
    'createMapFacade',
    'createViewport',
    'createOverlayManager',
    'createController',
    'createInteractionsController',
  ];
  const positions = sequence.map(name => orderOf(order, name));
  assert.deepStrictEqual(positions, [...positions].sort((a, b) => a - b),
    `construction order is wrong: ${order.join(' -> ')}`);
  // The generator needs the alignment store, and the model needs the generator.
  assert.ok(orderOf(order, 'createIconAlignmentStore') < orderOf(order, 'createItemGenerator'));
  assert.ok(orderOf(order, 'createItemNormalizer') < orderOf(order, 'createInteractionController'));
  assert.ok(orderOf(order, 'createNodeWidgetBuilder') < orderOf(order, 'createInteractionController'));
  // The viewport needs the map facade.
  assert.ok(orderOf(order, 'createMapFacade') < orderOf(order, 'createViewport'));
}
{
  // setServices is a SECOND pass: everything is built before anyone is told about the bag.
  const { order } = buildWiring();
  const lastConstruction = Math.max(
    orderOf(order, 'createController'), orderOf(order, 'createInteractionsController'),
  );
  for (const name of ['controller.setServices', 'interactions.setServices', 'mapFacade.setDependencies']) {
    assert.ok(orderOf(order, name) > lastConstruction, `${name} must come after construction`);
  }
  // And the exporter and the input layer come after the bag is complete.
  assert.ok(orderOf(order, 'createImageExporter') > orderOf(order, 'controller.setServices'));
  assert.ok(orderOf(order, 'wireInputHandlers') > orderOf(order, 'createPointerInput'));
  assert.ok(orderOf(order, 'privateGetElement') < orderOf(order, 'createPointerInput'),
    'the element is needed to build the pointer layer');
}

// --- who is handed to whom ------------------------------------------------------------------------
{
  const {
    calls, made, internalApi, events, legacyEvents, imageManager, graphemes, validatorTables,
    webglRenderer,
  } = buildWiring();

  assert.deepStrictEqual(argsOf(calls, 'createItemGenerator'), [
    graphemes, made.createIconAlignmentStore,
    internalApi.privateGetAncestryIds, internalApi.privateFirstVisibleNodeInAncestry,
  ], 'the generator gets the ancestry walkers from the internal API, not the model');

  assert.deepStrictEqual(argsOf(calls, 'createInteractionController'), [
    events, legacyEvents, made.createItemGenerator, imageManager,
    made.createItemNormalizer, made.createNodeWidgetBuilder,
  ]);

  assert.deepStrictEqual(argsOf(calls, 'createMapFacade'), [internalApi, events, legacyEvents],
    'the facade takes the INTERNAL api, which is the circular dependency');

  assert.deepStrictEqual(argsOf(calls, 'createViewport'),
    [100, 100, events, legacyEvents, 1, made.createMapFacade],
    'the viewport starts at 100x100 and zoom 1, replaced by the first real setSize');

  assert.deepStrictEqual(argsOf(calls, 'createOverlayManager'),
    [events, legacyEvents, made.createMapFacade, imageManager]);

  assert.deepStrictEqual(argsOf(calls, 'createController')[0], internalApi);
  assert.deepStrictEqual(argsOf(calls, 'createController').slice(3, 7),
    [made.createOverlayManager, made.createMapFacade, imageManager, webglRenderer],
    'the webgl renderer is passed straight through, and is null on the canvas2d path');
  assert.deepStrictEqual(argsOf(calls, 'createController').slice(7),
    [made.createInteractionController, made.createViewport, made.createIconAlignmentStore]);

  assert.deepStrictEqual(argsOf(calls, 'createInteractionsController'), [events, legacyEvents],
    'the interactions controller is built bare and told about the bag afterwards');

  assert.deepStrictEqual(argsOf(calls, 'createItemNormalizer'), [validatorTables],
    'the normaliser is built from the validator tables and nothing else');
  assert.deepStrictEqual(argsOf(calls, 'createNodeWidgetBuilder'), [graphemes],
    'and the widget builder from the grapheme helper, since it measures text');
}
{
  // Everyone gets the SAME bag object, not a copy: a later mutation has to reach all of them.
  const { calls } = buildWiring();
  const [fromController] = argsOf(calls, 'controller.setServices');
  const [fromInteractions] = argsOf(calls, 'interactions.setServices');
  const [fromMap] = argsOf(calls, 'mapFacade.setDependencies');
  const [fromExporter] = argsOf(calls, 'createImageExporter');
  const [, fromInput] = argsOf(calls, 'wireInputHandlers');
  assert.strictEqual(fromController, fromInteractions);
  assert.strictEqual(fromController, fromMap);
  assert.strictEqual(fromController, fromExporter);
  assert.strictEqual(fromController, fromInput);
}
{
  const { calls, made, wired, events, legacyEvents, imageManager } = buildWiring();
  const [bag] = argsOf(calls, 'controller.setServices');
  assert.strictEqual(bag.model, made.createInteractionController);
  assert.strictEqual(bag.controller, made.createController);
  assert.strictEqual(bag.interactionsController, made.createInteractionsController);
  assert.strictEqual(bag.overlays, made.createOverlayManager);
  assert.strictEqual(bag.events, events);
  assert.strictEqual(bag.legacyEvents, legacyEvents);
  assert.strictEqual(bag.imageManager, imageManager);
  assert.strictEqual(bag.view, undefined, 'the view is reached through a thunk, never held directly');
  assert.strictEqual(typeof bag.getView, 'function');
  assert.strictEqual(bag.getView(), made.createViewport);
  // The service bag is EXACTLY these nine members. An extra one would be a second route to a
  // collaborator that the thunk exists to avoid.
  assert.deepStrictEqual(Object.keys(bag).sort(), [
    'controller', 'events', 'getView', 'imageManager', 'interactionsController', 'legacyEvents',
    'model', 'overlays',
  ]);
  void wired;
}
{
  // The returned collaborator bag: what the facade keeps in its shared `state`. Every entry is checked
  // by identity against the object its factory produced, because they are all distinct objects and a
  // transposed pair here would hand the facade the wrong collaborator under the right name.
  const { wired, made, calls } = buildWiring();
  assert.deepStrictEqual(Object.keys(wired).sort(), [
    'controller', 'element', 'iconAlignment', 'imageExporter', 'interactions', 'itemGenerator',
    'mapFacade', 'model', 'normalizer', 'overlays', 'pointerInput', 'services', 'viewport',
    'widgetBuilder',
  ], 'fourteen collaborators, named as the facade expects them');
  assert.strictEqual(wired.element.__made, 'element', 'the element came from privateGetElement');
  assert.strictEqual(wired.iconAlignment, made.createIconAlignmentStore);
  assert.strictEqual(wired.itemGenerator, made.createItemGenerator);
  assert.strictEqual(wired.normalizer, made.createItemNormalizer);
  assert.strictEqual(wired.widgetBuilder, made.createNodeWidgetBuilder);
  assert.strictEqual(wired.model, made.createInteractionController);
  assert.strictEqual(wired.mapFacade, made.createMapFacade);
  assert.strictEqual(wired.viewport, made.createViewport);
  assert.strictEqual(wired.overlays, made.createOverlayManager);
  assert.strictEqual(wired.controller, made.createController);
  assert.strictEqual(wired.interactions, made.createInteractionsController);
  assert.strictEqual(wired.imageExporter, made.createImageExporter);
  assert.strictEqual(wired.pointerInput, made.createPointerInput);
  // The `services` returned is the very bag the three second-pass calls received, not a copy.
  assert.strictEqual(wired.services, argsOf(calls, 'controller.setServices')[0]);
  assert.strictEqual(wired.services.getView(), made.createViewport);
}
{
  // The exporter is built AFTER the bag has been distributed, and is given the bag itself -- not the
  // controller, and not a fresh object. Position and identity, since the two are separate claims.
  const { calls, order, made } = buildWiring();
  assert.deepStrictEqual(argsOf(calls, 'createImageExporter'),
    [argsOf(calls, 'controller.setServices')[0]], 'exactly one argument: the bag');
  assert.ok(orderOf(order, 'mapFacade.setDependencies') < orderOf(order, 'createImageExporter'),
    'the facade knows its dependencies before the exporter that may drive it exists');
  assert.ok(orderOf(order, 'interactions.setServices') < orderOf(order, 'createImageExporter'));
  void made;
}
{
  // The whole ordered log, as one literal. A bucketed check of "these all happened" has no position, so
  // it cannot see two adjacent calls transposed; this can.
  const { order } = buildWiring();
  assert.deepStrictEqual(order, [
    'privateGetElement',
    'createIconAlignmentStore',
    'createItemGenerator',
    'createItemNormalizer',
    'createNodeWidgetBuilder',
    'createInteractionController',
    'createMapFacade',
    'createViewport',
    'createOverlayManager',
    'createController',
    'createInteractionsController',
    'controller.setServices',
    'interactions.setServices',
    'mapFacade.setDependencies',
    'createImageExporter',
    'createPointerInput',
    'wireInputHandlers',
  ], 'the construction order IS the behaviour of this module');
}
{
  // The canvas2d path: `webglRenderer` is null when WebGL is unavailable, and it is passed through
  // rather than defaulted or omitted, so the controller sees the absence and can choose canvas2d.
  const order = [];
  const calls = {};
  const note = (name, args) => { order.push(name); (calls[name] ??= []).push(args); };
  const internalApi = {
    privateGetAncestryIds: () => 'ANCESTRY',
    privateFirstVisibleNodeInAncestry: () => 'FIRST_VISIBLE',
  };
  const factories = {
    createIconAlignmentStore: () => ({ __made: 'ia' }),
    createItemGenerator: () => ({ __made: 'ig' }),
    createItemNormalizer: () => ({ __made: 'inz' }),
    createNodeWidgetBuilder: () => ({ __made: 'nwb' }),
    createInteractionController: () => ({ __made: 'model' }),
    createMapFacade: () => ({ internalUse: { setDependencies: () => {} } }),
    createViewport: () => ({ __made: 'vp' }),
    createOverlayManager: () => ({ __made: 'ov' }),
    createController: (...a) => { note('createController', a); return { setServices: () => {}, hittest: () => 'H' }; },
    createInteractionsController: () => ({ setServices: () => {} }),
    createImageExporter: () => ({ __made: 'ie' }),
    createPointerInput: () => ({ __made: 'pi' }),
    wireInputHandlers: () => {},
  };
  wireChartServices({
    internalApi,
    events: { privateOn: () => {} },
    legacyEvents: {},
    imageManager: {},
    canvasApi: { privateGetElement: () => ({}) },
    webglRenderer: null,
    graphemes: {},
    validatorTables: {},
    factories,
  });
  assert.strictEqual(calls.createController[0][6], null,
    'null, at position 6, not undefined and not dropped from the list');
  assert.strictEqual(calls.createController[0].length, 10, 'and the arity is unchanged');
}

// --- hover is not hit-tested ----------------------------------------------------------------------
{
  const { calls, order } = buildWiring();
  const [element, hitTest] = argsOf(calls, 'createPointerInput');
  assert.strictEqual(element.__made, 'element');
  assert.strictEqual(
    hitTest({ x: 1, y: 2, pointerEvent: { type: 'pointermove' } }), null,
    'a hover is not hit-tested, because a hit-test is a render',
  );
  assert.strictEqual(order.includes('controller.hittest'), false, 'and nothing was asked');

  assert.strictEqual(hitTest({ x: 3, y: 4, pointerEvent: { type: 'pointerdown' } }), 'HIT');
  assert.deepStrictEqual(argsOf(calls, 'controller.hittest'), [3, 4],
    'anything else is hit-tested at its own coordinates');
}
{
  // The pointer layer is handed to the input wiring, with the bag.
  const { calls, made } = buildWiring();
  assert.strictEqual(argsOf(calls, 'wireInputHandlers')[0], made.createPointerInput);
}

// --- wireDrawScheduling: the placeholders are overwritten in place --------------------------------
{
  const order = [];
  const internalApi = { allowDraw: () => 'PLACEHOLDER', redraw: () => 'PLACEHOLDER' };
  const scheduler = { allowDraw: () => 'REAL', redraw: () => 'REAL_REDRAW', update: () => 'REAL_UPDATE' };
  const controller = { draw: () => 'DRAW', animate: () => 'ANIMATE', getCanvasContext: () => 'CTX' };
  const events = { privateOn: (...a) => { order.push('privateOn'); events.subscribed = a; } };
  let schedulerArgs;

  const returned = wireDrawScheduling({
    internalApi,
    controller,
    events,
    createDrawScheduler: (...a) => { order.push('createDrawScheduler'); schedulerArgs = a; return scheduler; },
    mergeInto: (target, source) => {
      order.push('mergeInto');
      Object.keys(source).forEach((key) => { target[key] = source[key]; });
      return target;
    },
  });

  assert.strictEqual(returned, scheduler);
  assert.deepStrictEqual(schedulerArgs, [controller.draw, controller.animate, controller.getCanvasContext],
    'the scheduler drives the controller directly');
  assert.strictEqual(internalApi.allowDraw(), 'REAL',
    'the placeholder is replaced in place, so references already handed out start working');
  assert.strictEqual(internalApi.update(), 'REAL_UPDATE', 'and members it did not have are added');
  assert.deepStrictEqual(events.subscribed, ['redraw', scheduler.redraw],
    "the scheduler's own redraw is what the bus calls");
  assert.deepStrictEqual(order, ['createDrawScheduler', 'mergeInto', 'privateOn'],
    'built, merged, then subscribed -- subscribing first could fire into a half-built api');
}

// --- chartQueryHelpers ----------------------------------------------------------------------------
function buildHelpers(o = {}) {
  const log = [];
  const state = {
    model: {
      getAggregateInfo: (...a) => { log.push(['getAggregateInfo', ...a]); return `AGG:${a[0]}`; },
      getByID: (id) => { log.push(['getByID', id]); return (o.itemsById ?? {})[id]; },
    },
    controller: { hittest: (...a) => { log.push(['hittest', ...a]); return o.hit; } },
    internalApi: { update: () => log.push(['update']) },
    imageExporter: {
      exportImage: (opts, done) => { log.push(['exportImage', opts]); done('EXPORTED'); },
    },
  };
  const helpers = createChartQueryHelpers({
    state,
    // The REAL applyDefaults, because its exact semantics are the point here: an `undefined` is
    // replaced by the default, and it deep-clones -- which is why the pdf doc has to be lifted over it.
    applyDefaults,
    idWithoutSuffix: id => String(id).split('\u2704')[0],
    idSuffix: id => String(id).split('\u2704')[1],
    parseSubId: (item, suffix) => ({ item, suffix, parsed: true }),
  });
  return { helpers, log, state };
}

{
  const { helpers, log } = buildHelpers();
  assert.strictEqual(helpers.getAggregateInfo('a'), 'AGG:a', 'a single id passes straight through');
  assert.deepStrictEqual(helpers.getAggregateInfo(['a', 'b']), ['AGG:a', 'AGG:b'], 'an array maps');
  // DEFECT, transcribed: the array branch is a bare `.map(fn)`, so the index and the array arrive as
  // extra arguments. Pinned so a "tidy-up" cannot silently change it.
  const mapped = log.filter(l => 'getAggregateInfo' === l[0]);
  assert.deepStrictEqual(mapped[1], ['getAggregateInfo', 'a', 0, ['a', 'b']],
    'the bare .map passes the index and the array -- transcribed, not fixed');
  assert.deepStrictEqual(mapped[0], ['getAggregateInfo', 'a'],
    'while the single-id branch passes one argument');
}
{
  const { helpers, log } = buildHelpers({ hit: undefined });
  assert.strictEqual(helpers.getItemInfoAt(5, 6), undefined,
    'nothing there is undefined, which is how a caller tells it from a body hit');
  assert.deepStrictEqual(log, [['hittest', 5, 6]], 'and nothing is looked up');
}
{
  const { helpers } = buildHelpers({ hit: 'node1', itemsById: { node1: { id: 'node1' } } });
  const info = helpers.getItemInfoAt(1, 2);
  assert.strictEqual(info.id, 'node1');
  assert.deepStrictEqual(info.subItem, {}, 'a body hit is an EMPTY subItem, not undefined');
}
{
  const item = { id: 'node1\u2704glyph2' };
  const { helpers, log } = buildHelpers({
    hit: 'node1\u2704glyph2', itemsById: { 'node1\u2704glyph2': item },
  });
  const info = helpers.getItemInfoAt(1, 2);
  assert.strictEqual(info.id, 'node1', 'the suffix is split off for the caller');
  assert.deepStrictEqual(info.subItem, { item, suffix: 'glyph2', parsed: true });
  assert.deepStrictEqual(log.find(l => 'getByID' === l[0]), ['getByID', 'node1\u2704glyph2'],
    'but the SUFFIXED id is what looks the item up, since the parser needs the owner');
}
{
  // exportImage: type lowercased, defaults applied, chart updated first.
  const { helpers, log } = buildHelpers();
  const result = await helpers.exportImage({ type: 'PNG' });
  assert.strictEqual(result, 'EXPORTED');
  const [, opts] = log.find(l => 'exportImage' === l[0]);
  assert.strictEqual(opts.type, 'png');
  assert.strictEqual(opts.extents, 'view', 'the default');
  const updateAt = log.findIndex(l => 'update' === l[0]);
  const captureAt = log.findIndex(l => 'exportImage' === l[0]);
  assert.notStrictEqual(updateAt, -1, 'the model IS flushed');
  assert.ok(updateAt < captureAt,
    'and before the capture, or the export shows the previous frame');
}
{
  // A missing type stays undefined rather than throwing, and the default fills it in.
  const { helpers, log } = buildHelpers();
  await helpers.exportImage({});
  assert.strictEqual(log.find(l => 'exportImage' === l[0])[1].type, 'png');
}
{
  // A pdf doc is lifted over applyDefaults and put back.
  const doc = { __made: 'pdfDoc' };
  const { helpers, log } = buildHelpers();
  const options = { type: 'PDF', doc };
  await helpers.exportImage(options);
  assert.strictEqual(log.find(l => 'exportImage' === l[0])[1].doc, doc,
    'the same document object, not a walked copy');
  assert.strictEqual('doc' in options, false,
    'DEFECT, transcribed: the caller\'s options object is mutated');
  assert.strictEqual(options.type, 'pdf', 'and its type is lowercased in place');
}
{
  // A doc passed with a non-pdf type is dropped rather than confusing the exporter. Note what the
  // module actually computes: `'pdf' === raw.type && raw.doc` is `false`, and `if (pdfDoc)` then skips
  // the put-back -- so the option is absent, not present-and-false.
  const { helpers, log } = buildHelpers();
  await helpers.exportImage({ type: 'png', doc: { __made: 'pdfDoc' } });
  const [, opts] = log.find(l => 'exportImage' === l[0]);
  assert.strictEqual(opts.doc, undefined);
  assert.strictEqual('doc' in opts, false, 'absent, not present and false');
}
{
  // `type: null` is checked for EXPLICITLY alongside undefined, because `null.toLowerCase()` throws.
  // A truthiness guard would behave the same here and differently for the empty string below, so the
  // two cases together are what pin the exact test.
  const { helpers, log } = buildHelpers();
  await helpers.exportImage({ type: null });
  assert.strictEqual(log.find(l => 'exportImage' === l[0])[1].type, 'png',
    'null becomes undefined and the default fills it in');
}
{
  // `type: ''` is NOT null or undefined, so it is lowercased -- to '' -- and survives applyDefaults.
  // This is the case a `raw.type ? ... : undefined` guard gets wrong: it would report 'png'.
  const { helpers, log } = buildHelpers();
  await helpers.exportImage({ type: '' });
  assert.strictEqual(log.find(l => 'exportImage' === l[0])[1].type, '',
    'an empty type is a value, not a missing one');
}
{
  // The defaults are the SECOND argument: the caller's own values win over them.
  const { helpers, log } = buildHelpers();
  await helpers.exportImage({ type: 'JPG', extents: 'world' });
  const [, opts] = log.find(l => 'exportImage' === l[0]);
  assert.strictEqual(opts.type, 'jpg', 'not overwritten by the png default');
  assert.strictEqual(opts.extents, 'world', 'nor the view default');
}
{
  // An empty array maps to an empty array rather than falling into the single-id branch.
  const { helpers, log } = buildHelpers();
  assert.deepStrictEqual(helpers.getAggregateInfo([]), []);
  assert.strictEqual(log.length, 0, 'and the model is not consulted at all');
}
{
  // A FALSY doc. `if (raw.doc)` is a truthiness test, so `doc: null` skips the lift-and-delete entirely
  // and the null is left on the options for applyDefaults to walk -- it survives onto the resolved
  // options as null. This is the only case that separates the guard from `if (true)`, since with a
  // truthy doc both behave alike and with no doc key at all the delete is a no-op.
  const { helpers, log } = buildHelpers();
  const options = { type: 'pdf', doc: null };
  await helpers.exportImage(options);
  const [, opts] = log.find(l => 'exportImage' === l[0]);
  assert.strictEqual('doc' in opts, true, 'the key was never lifted out, so applyDefaults carried it');
  assert.strictEqual(opts.doc, null);
  assert.strictEqual('doc' in options, true, 'and it was not deleted from the caller either');
}
{
  // Every collaborator is read from `state` at CALL time, not at build time. The docstring is explicit
  // about why: in the artifact these three are function declarations closing over bindings that are
  // assigned later, so a build-time capture would see undefined. Here the whole `state` bag is swapped
  // out after the helpers exist, which no build-time read could follow.
  const first = buildHelpers({ hit: 'x', itemsById: { x: { id: 'x' } } });
  const second = buildHelpers({ hit: 'y', itemsById: { y: { id: 'y' } } });
  // Repoint the first helpers' state at the second harness's collaborators, one member at a time.
  first.state.model = second.state.model;
  first.state.controller = second.state.controller;
  first.state.internalApi = second.state.internalApi;
  first.state.imageExporter = second.state.imageExporter;

  assert.strictEqual(first.helpers.getAggregateInfo('q'), 'AGG:q');
  assert.deepStrictEqual(second.log.at(-1), ['getAggregateInfo', 'q'],
    'the replaced model is the one consulted');
  assert.strictEqual(first.log.length, 0, 'and the original model was never called');

  assert.strictEqual(first.helpers.getItemInfoAt(1, 2).id, 'y',
    'the replaced controller decides the hit');
  await first.helpers.exportImage({ type: 'png' });
  assert.ok(second.log.some(l => 'update' === l[0]), 'the replaced internal api is flushed');
  assert.ok(second.log.some(l => 'exportImage' === l[0]), 'and the replaced exporter captures');
  assert.strictEqual(first.log.length, 0, 'nothing at all reached the build-time collaborators');
}
{
  // The promise resolves with whatever the exporter hands to the callback, and only when it does.
  const { helpers } = buildHelpers();
  const pending = helpers.exportImage({ type: 'png' });
  assert.ok(pending instanceof Promise, 'a promise, not a callback signature');
  assert.strictEqual(await pending, 'EXPORTED');
}

console.log('MODULE: all assertions passed');
