/**
 * Persisted suite for `createChartLifecycleApi` (`src/chartLifecycleApi.js`), slice three of `VI`.
 *
 * Unlike the other two facade slices this one is order-sensitive and stateful, so the assertions are
 * mostly about **sequences**: which teardown step runs before which, and what has been replaced by the
 * time something else is called. A single ordered log across every collaborator is what makes that
 * visible; per-object logs cannot see it.
 *
 * Run: node chart-lifecycle.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createChartLifecycleApi } from '../src/chart/chartLifecycleApi.js';

function build(o = {}) {
  const order = [];
  const log = name => (...args) => { order.push(name); return args; };

  const views = [];
  const createView = (...args) => {
    const index = views.length;
    const view = {
      id: `view${index}`,
      args,
      cancelScroll: log('view.cancelScroll'),
      // Per-view fingerprints. When every view returned the same `'OLD_SETTINGS'`, reading the NEW view's
      // settings instead of the old one's was invisible -- the fixtures all agreed.
      getMinZoom: () => 0.25 + index,
      getMaxItemZoom: () => 4 + index,
      settings: () => `SETTINGS_OF_view${index}`,
      setMinZoom: (...a) => { order.push('view.setMinZoom'); view.minZoom = a[0]; },
      setMaxItemZoom: (...a) => { order.push('view.setMaxItemZoom'); view.maxItemZoom = a[0]; },
      fromOldSettings: (...a) => { order.push('view.fromOldSettings'); view.restored = a; },
    };
    views.push(view);
    return view;
  };

  const models = [];
  const createModel = () => {
    const model = {
      id: `model${models.length}`,
      destroy: log('model.destroy'),
      merge: (...a) => { order.push('model.merge'); model.merged = a[0]; },
    };
    models.push(model);
    return model;
  };

  const loadCalls = [];
  const deferredLoads = [];
  const controller = {
    // `log` records only the NAME. Anything whose arguments carry meaning has to keep them, or a swapped
    // or substituted argument leaves the log identical.
    setCreateCanvasFn: (...a) => { order.push('controller.setCreateCanvasFn'); [controller.canvasFn] = a; },
    imageGenFn: (...a) => { order.push('controller.imageGenFn'); [controller.imageGen] = a; },
    setStartGameLoopFn: (...a) => { order.push('controller.setStartGameLoopFn'); [controller.gameLoop] = a; },
    makeBackgroundCanvas: (...a) => { order.push('controller.makeBackgroundCanvas'); controller.bgArgs = a; },
    setView: (...a) => { order.push('controller.setView'); controller.view = a[0]; },
    setCanvasContext: (...a) => { order.push('controller.setCanvasContext'); [controller.ctx] = a; },
    setShadowCanvas: (...a) => { order.push('controller.setShadowCanvas'); [controller.shadow] = a; },
    initOverlays: log('controller.initOverlays'),
    isMapMode: () => Boolean(o.mapMode),
    setOverlayContext: log('controller.setOverlayContext'),
    destroy: log('controller.destroy'),
    setServices: (...a) => { order.push('controller.setServices'); [controller.services] = a; },
    load: (...a) => {
      order.push('controller.load');
      loadCalls.push(a);
      // `deferLoad` HOLDS the completion callback, as a real load does. Invoking it synchronously cannot
      // tell "renders when the load finishes" from "renders immediately after asking for the load".
      if (o.deferLoad) deferredLoads.push(a[1]);
      // The model must already be the new one by the time the callback runs.
      else a[1]();
    },
    render: log('controller.render'),
    merge: (...a) => { order.push('controller.merge'); controller.mergeArgs = a; },
    setContainer: (...a) => { order.push('controller.setContainer'); [controller.container] = a; },
    combo: { api: 'COMBO_API' },
  };

  const cleared = [];
  const caches = {};
  for (const name of ['clearAppliedFont', 'clearBidiCache', 'forgetContainerDirection',
    'clearColorCaches', 'clearTextMeasurementCaches', 'clearFontSizeCaches']) {
    caches[name] = (...args) => { order.push(`cache.${name}`); cleared.push([name, ...args]); };
  }

  const disabled = [];
  const state = {
    model: createModel(),
    view: undefined,
    controller,
    overlays: 'OVERLAYS',
    interactions: 'INTERACTIONS',
    events: 'EVENTS',
    legacyEvents: 'LEGACY',
    internalApi: { setContainer: (...a) => { order.push('internalApi.setContainer'); return a; } },
  };
  const services = { model: state.model, other: 'SERVICE' };
  const busCalls = [];
  const imageCalls = [];
  const shadowCanvases = [];
  const mapCalls = [];
  const interactionCalls = [];
  // Distinct objects rather than strings, so the two buses can be told apart by identity when the module
  // forwards them positionally into `createView`.
  const eventBus = { tag: 'modern-bus', fire: (...a) => { order.push('events.fire'); busCalls.push(['fire', ...a]); } };
  const legacyBus = { tag: 'legacy-bus', trigger: (...a) => { order.push('legacy.trigger'); busCalls.push(['trigger', ...a]); } };
  const mapDouble = o.mapComponent ?? {
    api: { isShown: () => Boolean(o.mapShown), leafletMap: () => ({ remove: log('leaflet.remove') }) },
    internalUse: {
      isTransitioning: () => Boolean(o.transitioning),
      setView: (...a) => { order.push('map.setView'); mapCalls.push(['setView', ...a]); },
      setSize: (...a) => { order.push('map.setSize'); mapCalls.push(['setSize', ...a]); },
      preMerge: (payload) => { order.push('map.preMerge'); return { ...payload, projected: true }; },
    },
  };

  const api = createChartLifecycleApi({
    state,
    services,
    imageManager: {
      invokeWhenImagesHaveLoaded: (cb) => { order.push('images.wait'); imageCalls.push('wait'); cb(); },
    },
    events: eventBus,
    legacyEvents: legacyBus,
    canvasApi: {
      id: () => 'CHART_ID',
      privateSetContainer: (...a) => { order.push('canvasApi.privateSetContainer'); return a; },
    },
    mapComponent: mapDouble,
    interactions: {
      setCursorFn: (...a) => { order.push('interactions.setCursorFn'); interactionCalls.push(['setCursorFn', ...a]); },
      destroy: log('interactions.destroy'),
    },
    hitTester: { destroy: log('hitTester.destroy') },
    iconAlignmentStore: { clear: log('iconAlignment.clear') },
    unicode: { destroy: log('unicode.destroy') },
    createView,
    createModel,
    resolveContainer: (c) => `ELEMENT(${c})`,
    unwrapItems: items => ({ unwrapped: items }),
    disableAllMethods: (target) => { order.push('disable'); disabled.push(target); },
    publicApi: o.publicApi ?? { map: () => 'MAP_API_OBJ', combo: () => 'COMBO_API_OBJ' },
    caches,
  });

  return {
    api, state, services, controller, order, views, models, cleared, disabled,
    busCalls, imageCalls, loadCalls, shadowCanvases, mapCalls, interactionCalls,
    eventBus, legacyBus, mapDouble, deferredLoads,
  };
}

const CANVAS = () => ({ context2d: 'SHADOW_CTX' });

/**
 * Index of `name` in the log, asserting it is there first.
 *
 * `indexOf(a) < indexOf(b)` is a trap: it passes when `a` is **absent**, because -1 is less than
 * everything. Two mutants that deleted a teardown step survived on exactly that, so ordering assertions
 * go through this.
 */
function orderOf(order, name) {
  const at = order.indexOf(name);
  assert.notStrictEqual(at, -1, `${name} was never called`);
  return at;
}

/** How many times `name` appears. */
const countOf = (order, name) => order.filter(entry => name === entry).length;

// --- initialise records the factories, then sizes ---------------------------------------------------
{
  const { api, order, controller, interactionCalls } = build();
  api.initialise('CTX', 800, 400, CANVAS, 'CURSOR', 'IMAGEGEN', 'GAMELOOP');
  // The canvas factory has to be stored before anything uses it: setSize calls it immediately.
  assert.ok(orderOf(order, 'controller.setCreateCanvasFn') < orderOf(order, 'controller.setView'),
    'the factories are handed over before the first resize');
  // Each of the four handoffs gets a DISTINCT value, so none can stand in for another. Asserting only
  // that the call happened let `setCursorFn(imageGenFn)` through.
  assert.deepStrictEqual(interactionCalls, [['setCursorFn', 'CURSOR']]);
  assert.strictEqual(controller.canvasFn, CANVAS);
  assert.strictEqual(controller.imageGen, 'IMAGEGEN');
  assert.strictEqual(controller.gameLoop, 'GAMELOOP');
  assert.strictEqual(controller.ctx, 'CTX', 'the context reaches the controller');
  assert.strictEqual(controller.shadow, 'SHADOW_CTX', 'and the shadow canvas its 2d context');
  // The additive accessor `chartApi` reads to give the export slice the same factory. Not an artifact
  // member, but the export slice cannot build a canvas without it.
  assert.strictEqual(api.privateGetCreateCanvasFn(), CANVAS,
    'and the factory is readable afterwards -- the export slice has no other route to it');
}
{
  // Before `initialise` there is no factory, so the accessor is undefined rather than a stale one.
  const { api } = build();
  assert.strictEqual(api.privateGetCreateCanvasFn(), undefined);
}

// --- the first setSize builds a view and does NOT transfer anything ---------------------------------
{
  const {
    api, state, views, order, controller, eventBus, legacyBus, mapDouble, mapCalls,
  } = build();
  api.initialise('CTX', 800, 400, CANVAS);
  assert.strictEqual(views.length, 1, 'one view built');
  assert.strictEqual(state.view, views[0], 'and installed on the shared state');
  assert.strictEqual(controller.view, views[0],
    'and the controller is pointed at THAT view -- asserted by identity, since on the first call the '
    + 'previous view is undefined and passing it instead would look like nothing');
  assert.ok(!order.includes('view.cancelScroll'), 'nothing to cancel on the first call');
  assert.ok(!order.includes('view.fromOldSettings'), 'and nothing to restore');
  // All six constructor arguments. The two buses are distinct objects, so positional swaps are visible.
  assert.deepStrictEqual(views[0].args.slice(0, 2), [800, 400], 'sized as asked');
  assert.strictEqual(views[0].args[2], eventBus);
  assert.strictEqual(views[0].args[3], legacyBus);
  assert.strictEqual(views[0].args[4], 1, 'at scale 1');
  assert.strictEqual(views[0].args[5], mapDouble,
    'and the map component, which the viewport needs to project geographic coordinates');
  // The map is told about the NEW view, by identity.
  assert.deepStrictEqual(mapCalls, [['setView', views[0]]]);
}

// --- a later setSize REPLACES the view and transfers its state -------------------------------------
{
  const { api, state, views, order, controller, mapCalls } = build();
  api.initialise('CTX', 800, 400, CANVAS);
  const first = views[0];
  api.setSize('CTX2', 1000, 500, true);
  assert.strictEqual(controller.view, views[1], 'the controller follows the replacement');
  assert.deepStrictEqual(mapCalls, [['setView', views[0]], ['setView', views[1]]],
    'and so does the map -- the NEW view each time, not the one being discarded');
  assert.strictEqual(views.length, 2, 'a viewport cannot be resized, so a new one is built');
  assert.strictEqual(state.view, views[1]);
  assert.notStrictEqual(state.view, first);

  // Cancel first: a scroll animation left running would drive a view nothing points at.
  const cancelAt = order.lastIndexOf('view.cancelScroll');
  assert.ok(cancelAt > -1, 'the old view is cancelled');
  assert.ok(cancelAt < order.lastIndexOf('view.fromOldSettings'), 'before anything is restored');

  // The old view's numbers, and they differ from the new view's own -- when every view reported the same
  // limits and the same settings, reading them off the WRONG view was invisible.
  assert.strictEqual(views[1].minZoom, 0.25, 'the zoom limits are policy and are copied');
  assert.strictEqual(views[1].maxItemZoom, 4);
  assert.strictEqual(views[1].getMinZoom(), 1.25, 'and the new view reports different ones of its own');
  assert.deepStrictEqual(views[1].restored, ['SETTINGS_OF_view0', false, true],
    'the OLD view supplies the settings; pan and zoom are re-derived and the animation flag forwarded');
}

// --- setSize's fixed arguments ---------------------------------------------------------------------
{
  const canvasArgs = [];
  const factory = (...args) => { canvasArgs.push(args); return { context2d: 'SHADOW_CTX' }; };
  const { api, order, controller } = build();
  api.initialise('CTX', 800, 400, factory);
  assert.deepStrictEqual(canvasArgs[0], [800, 400, false, { willReadFrequently: true }],
    'the shadow canvas is software-backed: it exists to be READ by hit-testing');
  // Width then height, at a non-square size. Only the log entry was asserted before, so the two
  // arguments could be swapped freely.
  assert.deepStrictEqual(controller.bgArgs, [800, 400],
    'the background canvas is remade at the new size, width first');
  assert.ok(order.includes('cache.clearAppliedFont'),
    'font state is per-context and the context just changed');
  assert.ok(order.includes('map.setView'), 'the map is told about the new view');
  // Exactly once, and after the view: rebuilding overlays against the OLD view would attach them to a
  // viewport that is about to be discarded. A count, not a comparison, because an extra earlier call
  // would leave the comparison true.
  assert.strictEqual(countOf(order, 'controller.initOverlays'), 1, 'the overlays are rebuilt once');
  assert.ok(orderOf(order, 'controller.initOverlays') > orderOf(order, 'controller.setView'),
    'and after the new view is installed');
}

// --- setMapSize and the two api getters -------------------------------------------------------------
{
  const { api, order, mapCalls, mapDouble } = build();
  api.setMapSize(300, 200);
  assert.deepStrictEqual(order, ['map.setSize'], 'the map owns its own surface');
  // The two arguments, at a non-square size. The log entry alone could not see them swapped.
  assert.deepStrictEqual(mapCalls, [['setSize', 300, 200]], 'width then height');
  assert.strictEqual(api.comboApi(), 'COMBO_API', 'the combo api lives on the CONTROLLER');
  assert.strictEqual(api.mapApi(), mapDouble.api,
    "the PUBLIC map api, not the internalUse half -- asserted by identity, since both are objects");
  assert.notStrictEqual(api.mapApi(), mapDouble.internalUse);
}

// --- load replaces the model, and updates the shared service bag -----------------------------------
{
  const { api, state, services, models, order, imageCalls, loadCalls, controller } = build();
  const original = state.model;
  const payload = { type: 'LinkChart', items: ['A', 'B'], layout: 'organic' };
  await api.load(payload);
  // The caller's payload reaches the controller UNCHANGED and by identity. Nothing asserted it before, so
  // a substituted payload would have loaded an empty chart silently.
  assert.strictEqual(loadCalls.length, 1);
  assert.strictEqual(loadCalls[0][0], payload);
  assert.strictEqual(controller.services, services, 'and the same bag object, not a copy');
  assert.ok(order.includes('model.destroy'), 'the old model is destroyed, not emptied');
  assert.strictEqual(models.length, 2, 'and a new one built');
  assert.strictEqual(state.model, models[1]);
  assert.notStrictEqual(state.model, original);
  // The controller holds the same bag, so the field has to be updated in place.
  assert.strictEqual(services.model, models[1],
    'services.model is updated in place -- the controller holds this object');
  assert.ok(orderOf(order, 'controller.setServices') < orderOf(order, 'controller.load'),
    'and the controller is told before the load runs');
  assert.strictEqual(countOf(order, 'controller.initOverlays'), 1,
    'the overlays are rebuilt for the new model');
  assert.ok(orderOf(order, 'controller.initOverlays') < orderOf(order, 'images.wait'),
    'before the images are awaited');
  assert.deepStrictEqual(imageCalls, ['wait']);
}

// --- load refuses a foreign payload, and refuses to run mid-transition ------------------------------
{
  const { api, state } = build();
  const before = state.model;
  await assert.rejects(() => api.load({ type: 'TimeBar' }), /Unknown chart type passed to load/);
  await assert.rejects(() => api.load(undefined), /Unknown chart type passed to load/);
  await assert.rejects(() => api.load(null), /Unknown chart type passed to load/);
  assert.strictEqual(state.model, before, 'and nothing was destroyed');
}
{
  // Mid-transition the map is interpolating node positions between chart and geographic space; swapping
  // the model would leave that animation reading freed state.
  const { api, state } = build({ transitioning: true });
  const before = state.model;
  await assert.rejects(() => api.load({ type: 'LinkChart', items: [] }),
    /Cannot load chart during map show or hide operation/);
  assert.strictEqual(state.model, before);
}
{
  // Both refusals are rejections, not synchronous throws -- the checks are inside the executor.
  const { api } = build();
  const promise = api.load({ type: 'wrong' });
  assert.ok(promise instanceof Promise);
  await promise.catch(() => {});
}

// --- clear is a load of nothing, so the two paths cannot drift -------------------------------------
{
  const { api, loadCalls, busCalls, order } = build();
  const result = api.clear();
  assert.strictEqual(result, undefined, 'clear does NOT return a promise, unlike load');
  assert.deepStrictEqual(busCalls, [
    ['trigger', 'prechange', 'delete'],
    ['fire', 'prechange', { type: 'delete' }],
  ], "announced as a delete, which is what it is from a listener's point of view");
  assert.deepStrictEqual(loadCalls[0][0], {
    type: 'LinkChart', items: [], map: { keepSameMode: true },
  }, 'keepSameMode stops clearing a map chart from dropping back to the plain view');
  assert.ok(orderOf(order, 'controller.render') > orderOf(order, 'controller.load'),
    'and it renders once the load completes');
}
{
  // The render is the load's COMPLETION callback, not a statement that follows the load call. With a
  // double that runs its callback synchronously the two are indistinguishable, so here the callback is
  // held -- which is what a real load does while it waits.
  const { api, order, deferredLoads } = build({ deferLoad: true });
  api.clear();
  assert.strictEqual(deferredLoads.length, 1);
  assert.ok(!order.includes('controller.render'),
    'nothing is rendered while the load is still outstanding');
  deferredLoads[0]();
  assert.ok(order.includes('controller.render'), 'the render is what the load calls back into');
}
{
  // Same for `load`: its own completion work belongs in the callback.
  const { api, order, deferredLoads } = build({ deferLoad: true });
  const pending = api.load({ type: 'LinkChart', items: [] });
  assert.strictEqual(deferredLoads.length, 1);
  assert.ok(!order.includes('controller.initOverlays'), 'the overlays wait for the load');
  assert.ok(!order.includes('images.wait'));
  deferredLoads[0]();
  await pending;
  assert.ok(order.includes('controller.initOverlays'));
  assert.ok(order.includes('images.wait'));
}

// --- merge ----------------------------------------------------------------------------------------
{
  const { api, controller, order, imageCalls } = build();
  await api.merge([{ id: 'n1' }]);
  assert.deepStrictEqual(controller.mergeArgs, [{ unwrapped: [{ id: 'n1' }] }, { updateGlyph: true }],
    'items are unwrapped, and updateGlyph is hard-wired: a merge can change a glyph');
  assert.ok(order.indexOf('controller.merge') < order.indexOf('controller.render'));
  assert.deepStrictEqual(imageCalls, ['wait']);
}
{
  // Stricter than the rest of the API on purpose: a null merge means the payload build failed.
  const { api } = build();
  assert.throws(() => api.mergeItems(null, {}), /Null or undefined object passed to merge/);
  assert.throws(() => api.mergeItems(undefined, {}), /Null or undefined object passed to merge/);
  await assert.rejects(() => api.merge(null), /Null or undefined object passed to merge/);
  // But an empty array is a legitimate merge of nothing -- and so is any other falsy-but-present value,
  // because the test is specifically for null and undefined rather than for falsiness.
  const { api: ok, controller } = build();
  await ok.merge([]);
  assert.deepStrictEqual(controller.mergeArgs[0], { unwrapped: [] });
  const { api: empty, controller: c2 } = build();
  await empty.merge('');
  assert.deepStrictEqual(c2.mergeArgs[0], { unwrapped: '' },
    "an empty string is passed through, not rejected");
  const { api: zero, controller: c3 } = build();
  await zero.merge(0);
  assert.deepStrictEqual(c3.mergeArgs[0], { unwrapped: 0 });
}

// --- privateMerge goes straight to the model, projecting first on a map -----------------------------
{
  const { api, state, order } = build();
  api.privateMerge({ id: 'n1' });
  assert.deepStrictEqual(state.model.merged, { id: 'n1' }, 'straight into the model');
  assert.ok(!order.includes('map.preMerge'), 'no projection off the map');
  assert.ok(!order.includes('images.wait'), 'and no image wait -- internal callers sequence themselves');
  assert.ok(order.includes('controller.render'));
}
{
  const { api, state, order } = build({ mapShown: true });
  api.privateMerge({ id: 'n1' });
  assert.ok(order.includes('map.preMerge'),
    'on a map the payload is projected first, or every node lands at its raw latitude');
  assert.deepStrictEqual(state.model.merged, { id: 'n1', projected: true });
}

// --- destroy: the ORDER is the behaviour -----------------------------------------------------------
{
  const { api, order, cleared } = build();
  api.setRemoveComponentReference(() => { order.push('removeRef'); });
  api.destroy();
  const at = name => orderOf(order, name);

  assert.strictEqual(order[0], 'internalApi.setContainer',
    'the container is detached first, so nothing can draw into a half-destroyed chart');

  // Input layers before the things they call: a pointer event arriving mid-teardown must not reach a
  // dead controller. `orderOf` asserts each step HAPPENED -- a plain index comparison passes when the
  // left-hand step was deleted, since -1 is less than everything.
  assert.ok(at('hitTester.destroy') < at('interactions.destroy'));
  assert.ok(at('interactions.destroy') < at('controller.destroy'));
  // The model goes with the chart; leaving it alive would strand its buffers.
  assert.ok(at('model.destroy') > at('controller.destroy'),
    'and the model is destroyed after the controller that reads it');

  // The caches outlive any one chart, so a destroyed chart's metrics must not be readable by the next.
  //
  // ALL SIX, in order, as an exact sequence. Two things make this the right shape. First, `clearAppliedFont`
  // is also called by `setSize`, so an `order.includes` check on it is satisfied by the wrong call site --
  // and this is the bag whose being five members short was the project's tenth port error, so an absence
  // here is precisely the failure worth catching. Second, a bucketed "each of these appears" check has no
  // positions, and the artifact's sequence at 23634-23640 is what is being reproduced:
  //
  //   23634 So()  23635 Si(n.id())  23636 T()  23637 Dn()  23638 Mi()  23639 bi()  23640 Ow()
  //
  // `T()` -- `removeComponentReference` -- sits between the second and third, and is interleaved here
  // rather than asserted separately, because a bucket cannot see it move.
  assert.deepStrictEqual(cleared.map(entry => entry[0]), [
    'clearBidiCache', 'forgetContainerDirection', 'clearColorCaches',
    'clearTextMeasurementCaches', 'clearAppliedFont', 'clearFontSizeCaches',
  ], 'all six members of the caches bag, in the artifact\'s order');
  assert.deepStrictEqual(order.filter(entry => entry.startsWith('cache.') || 'removeRef' === entry), [
    'cache.clearBidiCache', 'cache.forgetContainerDirection', 'removeRef',
    'cache.clearColorCaches', 'cache.clearTextMeasurementCaches',
    'cache.clearAppliedFont', 'cache.clearFontSizeCaches',
  ], 'with the registry detach interleaved where 23636 puts it');
  assert.deepStrictEqual(cleared.find(c => 'forgetContainerDirection' === c[0]),
    ['forgetContainerDirection', 'CHART_ID'], 'the direction cache is keyed by chart id');
  // And the whole cache sweep runs AFTER the layers are torn down and BEFORE the model is destroyed.
  assert.ok(at('controller.destroy') < at('cache.clearBidiCache'));
  assert.ok(at('cache.clearFontSizeCaches') < at('model.destroy'));

  // `unicode` is the grapheme service, easy to confuse with the canvas API.
  assert.ok(order.includes('unicode.destroy'));
  assert.ok(order.includes('iconAlignment.clear'));
}

// --- destroy disables the NESTED api objects before the outer one ----------------------------------
{
  const { api, disabled } = build();
  api.destroy();
  assert.deepStrictEqual(disabled.slice(0, 2), ['MAP_API_OBJ', 'COMBO_API_OBJ'],
    'the nested objects first, since a consumer may have kept chart.combo() rather than chart');
  assert.strictEqual(disabled.length, 3, 'then the chart itself');
}

// --- destroy nulls the references, which the other slices test for ---------------------------------
{
  const { api, state } = build();
  api.destroy();
  for (const key of ['controller', 'view', 'overlays', 'model', 'interactions',
    'legacyEvents', 'events', 'internalApi']) {
    assert.strictEqual(state[key], null, `${key} is nulled`);
  }
}

// --- destroy removes the Leaflet map only in map mode ----------------------------------------------
{
  const { api, order } = build({ mapMode: true });
  api.destroy();
  assert.ok(order.includes('leaflet.remove'),
    'Leaflet owns DOM this code did not create, so it is asked rather than discarded');
  assert.ok(order.includes('controller.setOverlayContext'), 'and the overlay context is dropped');
}
{
  const { api, order } = build({ mapMode: false });
  api.destroy();
  assert.ok(!order.includes('leaflet.remove'), 'off the map there is nothing to remove');
  assert.ok(!order.includes('controller.setOverlayContext'));
}

// --- setRemoveComponentReference: a setter, because the registry entry comes later -----------------
{
  const { api } = build();
  // A chart that was never registered must still be destroyable, so the default is a no-op.
  assert.doesNotThrow(() => api.destroy());
}
{
  const { api } = build();
  let detached = 0;
  api.setRemoveComponentReference(() => { detached += 1; });
  api.destroy();
  assert.strictEqual(detached, 1, 'the callback runs exactly once');
}

// --- setContainer resolves the argument and tells BOTH consumers ------------------------------------
{
  const { api, controller, order } = build();
  api.setContainer('#chart');
  assert.strictEqual(controller.container, 'ELEMENT(#chart)',
    'the argument is resolved to an element first');
  assert.ok(order.includes('canvasApi.privateSetContainer'),
    'the canvas API owns the DOM node');
  assert.ok(order.includes('controller.setContainer'),
    'and the controller the drawing surface inside it -- both, or they disagree about where the chart is');
}

console.log('MODULE: all assertions passed');
