/**
 * Persisted suite for `createChartViewportApi` (`src/chartViewportApi.js`), the viewport/layout/options
 * slice of the artifact's `VI`.
 *
 * Kept whole, like `label-layout.mjs` and `node-widgets.mjs`: every check kills a specific mutant.
 *
 * Everything here is a thin delegation or a pure normaliser, so the collaborators are recording stubs
 * and the assertions are about *what was called with what*. That is the actual contract — this module's
 * job is to translate a public call into a controller call, and getting an argument's position or a
 * default's value wrong is exactly the failure mode.
 *
 * Run: node chart-viewport.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createChartViewportApi } from '../src/chartViewportApi.js';

/** A controller that records every call and resolves any trailing callback. */
function recordingController(overrides = {}) {
  const calls = [];
  const record = name => (...args) => {
    calls.push([name, ...args]);
    const last = args[args.length - 1];
    if ('function' === typeof last) last();
  };
  return {
    calls,
    labelPosition: (...args) => { calls.push(['labelPosition', ...args]); return 'POS'; },
    setViewSettings: record('setViewSettings'),
    render: (...args) => { calls.push(['render', ...args]); },
    options: (...args) => {
      calls.push(['options', ...args]);
      const last = args[args.length - 1];
      if ('function' === typeof last) { last(); return undefined; }
      return 'CURRENT_OPTIONS';
    },
    zoomIn: record('zoomIn'),
    zoomOut: record('zoomOut'),
    setZoom: record('setZoom'),
    fitExtents: record('fitExtents'),
    fitToModel: record('fitToModel'),
    fitToSelection: (...args) => {
      calls.push(['fitToSelection', ...args]);
      const callback = args.find(a => 'function' === typeof a);
      if (callback) callback();
    },
    fitModelHeight: record('fitModelHeight'),
    pan: record('pan'),
    cancelAnimation: record('cancelAnimation'),
    layout: record('layout'),
    arrange: record('arrange'),
    ...overrides,
  };
}

const view = {
  settings: () => 'VIEW_SETTINGS',
  worldToViewX: x => x * 2 + 1,
  worldToViewY: y => y * 2 + 2,
  viewToWorldX: x => (x - 1) / 2,
  viewToWorldY: y => (y - 2) / 2,
};

function recordingModel() {
  const calls = [];
  return {
    calls,
    contains: (...args) => { calls.push(['contains', ...args]); return ['CONTAINED']; },
    selection: {
      get: () => { calls.push(['selection.get']); return ['SELECTED']; },
      set: (...args) => { calls.push(['selection.set', ...args]); return ['NEW']; },
    },
  };
}

const build = (o = {}) => {
  const controller = o.controller ?? recordingController();
  const model = 'model' in o ? o.model : recordingModel();
  const api = createChartViewportApi({
    model,
    controller,
    view: o.view ?? view,
    mapComponent: o.mapComponent,
    readViewOptions: o.readViewOptions ?? (() => ({ width: 800, height: 400 })),
  });
  return { api, controller, model };
};

const mapShown = (shown, transitioning = false) => ({
  api: { isShown: () => shown },
  internalUse: { isTransitioning: () => transitioning },
});

// --- coordinate conversion is an inverse pair ------------------------------------------------------
{
  const { api } = build();
  assert.deepStrictEqual(api.viewCoordinates(10, 20), { x: 21, y: 42 },
    'world to view, x through worldToViewX and y through worldToViewY');
  assert.deepStrictEqual(api.worldCoordinates(21, 42), { x: 10, y: 20 },
    'and view to world is the exact inverse');
  // The axes must not be crossed: the stubs differ per axis so a swap is visible.
  assert.notDeepStrictEqual(api.viewCoordinates(10, 20), api.viewCoordinates(20, 10));
}

// --- labelPosition and contains defer to the model's existence -------------------------------------
{
  const { api, controller } = build();
  assert.strictEqual(api.labelPosition('n1', 2), 'POS');
  assert.deepStrictEqual(controller.calls.at(-1), ['labelPosition', 'n1', view, 2],
    'the view is passed explicitly, between the id and the index');
  const { api: bare } = build({ model: undefined });
  assert.strictEqual(bare.labelPosition('n1', 2), null, 'null before the model exists');
}
{
  const { api, model } = build();
  assert.deepStrictEqual(api.contains(['a', 'b']), ['CONTAINED']);
  assert.deepStrictEqual(model.calls.at(-1), ['contains', ['a', 'b']]);
  assert.deepStrictEqual(build({ model: undefined }).api.contains(['a']), [],
    'an empty list before the model exists, not a throw');
}

// --- viewOptions reads synchronously and writes asynchronously -------------------------------------
{
  const { api } = build();
  assert.strictEqual(api.viewOptions(), 'VIEW_SETTINGS', 'no argument: read, synchronously');
  assert.strictEqual(api.viewOptions(null), 'VIEW_SETTINGS', 'null reads too, it does not clear');
  assert.strictEqual(api.viewOptions(0), 'VIEW_SETTINGS', 'the test is falsiness');
}
{
  const { api, controller } = build();
  const promise = api.viewOptions({ zoom: 2 });
  assert.ok(promise instanceof Promise, 'setting returns a promise');
  await promise;
  const [, target, animate, time] = controller.calls.find(c => 'setViewSettings' === c[0]);
  assert.deepStrictEqual(target, { zoom: 2, offsetX: 0, offsetY: 0 },
    'a partial setting is completed with the ORIGIN at zoom 1, so it recentres');
  assert.strictEqual(animate, false, 'no animation by default');
  assert.strictEqual(time, 1000, 'but the default duration is still supplied');
  // The explicit render is what makes the promise mean "the chart is in this state".
  assert.deepStrictEqual(controller.calls.at(-1), ['render', 0],
    'render(0) is called before resolving');
}

// --- the animate argument: true, an object, or absent ---------------------------------------------
{
  const cases = [
    [undefined, false, 1000, 'absent: no animation, default duration'],
    [true, true, 1000, 'true: animate with the default duration'],
    [{ animate: true, time: 250 }, true, 250, 'an object supplies both'],
    [{ time: 250 }, false, 250, 'an object WITHOUT animate does not animate'],
  ];
  for (const [argument, expectedAnimate, expectedTime, why] of cases) {
    const { api, controller } = build();
    await api.zoom('in', argument);
    const [, animate, time] = controller.calls.find(c => 'zoomIn' === c[0]);
    assert.strictEqual(animate, expectedAnimate, why);
    assert.strictEqual(time, expectedTime, why);
  }
}

// --- options reads or sets ------------------------------------------------------------------------
{
  const { api } = build();
  assert.strictEqual(api.options(), 'CURRENT_OPTIONS', 'no argument: read');
  // Falsiness, not `undefined`: `chart.options(null)` reads rather than clearing everything.
  assert.strictEqual(api.options(null), 'CURRENT_OPTIONS', 'null reads');
  assert.strictEqual(api.options(0), 'CURRENT_OPTIONS', 'and so does any falsy value');
  const { api: setter, controller } = build();
  await setter.options({ a: 1 });
  const call = controller.calls.find(c => 'options' === c[0]);
  assert.deepStrictEqual(call[1], { a: 1 });
  assert.strictEqual(typeof call[2], 'function', 'the resolve is passed as the callback');
}

// --- zoom dispatches by action -------------------------------------------------------------------
{
  const expected = {
    in: 'zoomIn', out: 'zoomOut', one: 'setZoom', selection: 'fitToSelection',
    height: 'fitModelHeight',
  };
  for (const [action, method] of Object.entries(expected)) {
    const { api, controller } = build();
    await api.zoom(action);
    assert.ok(controller.calls.some(c => method === c[0]), `${action} -> ${method}`);
  }
  // 'one' zooms to exactly 1, passed first.
  const { api, controller } = build();
  await api.zoom('one');
  assert.strictEqual(controller.calls.find(c => 'setZoom' === c[0])[1], 1);
}

// --- zoom 'fit' splits on whether extents were supplied ------------------------------------------
{
  const { api, controller } = build();
  await api.zoom('fit', { extents: { x1: 0, y1: 0, x2: 1, y2: 1 } });
  const call = controller.calls.find(c => 'fitExtents' === c[0]);
  assert.ok(call, 'with extents: fitExtents');
  assert.deepStrictEqual(call[3], { x1: 0, y1: 0, x2: 1, y2: 1 },
    'and the extents come after animate and time');
  assert.ok(!controller.calls.some(c => 'fitToModel' === c[0]), 'not fitToModel');
}
{
  const { api, controller } = build();
  await api.zoom('fit', { ids: ['a', 'b'] });
  const call = controller.calls.find(c => 'fitToModel' === c[0]);
  assert.ok(call, 'without extents: fitToModel');
  assert.deepStrictEqual(call[3], ['a', 'b'], 'restricted to the given ids');
}
{
  const { api, controller } = build();
  await api.zoom('height', { ids: ['a'] });
  assert.deepStrictEqual(controller.calls.find(c => 'fitModelHeight' === c[0])[3], ['a'],
    'height takes ids too');
}

// --- an unknown zoom action is a no-op, not a hang or a throw -------------------------------------
{
  const { api, controller } = build();
  await api.zoom('nonsense');
  assert.strictEqual(controller.calls.length, 0, 'nothing was called');
  await api.zoom();
  assert.strictEqual(controller.calls.length, 0, 'and an absent action likewise resolves');
}

// --- pan special-cases 'selection', but only off the map ------------------------------------------
{
  const { api, controller } = build();
  await api.pan('selection', true);
  const call = controller.calls.find(c => 'fitToSelection' === c[0]);
  assert.ok(call, "off the map, 'selection' becomes fitToSelection");
  assert.strictEqual(call[1], true, 'animate');
  assert.strictEqual(call[2], 1000, 'time');
  assert.strictEqual(call[4], true, 'with the fourth argument true -- pan without zooming');
  assert.ok(!controller.calls.some(c => 'pan' === c[0]), 'and not through pan');
}
{
  const { api, controller } = build({ mapComponent: mapShown(true) });
  await api.pan('selection');
  assert.ok(controller.calls.some(c => 'pan' === c[0]),
    'on the map the map owns the camera, so it goes through pan');
  assert.ok(!controller.calls.some(c => 'fitToSelection' === c[0]));
}
{
  const { api, controller } = build();
  await api.pan('left', { animate: true, time: 50 });
  assert.deepStrictEqual(controller.calls.find(c => 'pan' === c[0]).slice(0, 4),
    ['pan', 'left', true, 50], 'every other action goes straight through');
}

// --- cancelAnimation is a plain synchronous delegation ---------------------------------------------
{
  const { api, controller } = build();
  assert.strictEqual(api.cancelAnimation(), undefined);
  assert.deepStrictEqual(controller.calls, [['cancelAnimation']]);
}

// --- the view aspect ratio, and its zero-height guard ---------------------------------------------
{
  assert.strictEqual(build({ readViewOptions: () => ({ width: 800, height: 400 }) })
    .api.viewAspectRatio(), 2);
  assert.strictEqual(build({ readViewOptions: () => ({ width: 800, height: 0 }) })
    .api.viewAspectRatio(), 1, 'a zero-height view falls back to 1 rather than dividing by zero');
  assert.strictEqual(build({ readViewOptions: () => ({ width: 800, height: -5 }) })
    .api.viewAspectRatio(), 1, 'and so does a negative one');
}

// --- tightness: coerced, defaulting to 5, and zero is honoured ------------------------------------
{
  const { api } = build();
  assert.strictEqual(api.resolveTightness({}), 5, 'absent');
  assert.strictEqual(api.resolveTightness({ tightness: null }), 5, 'null');
  assert.strictEqual(api.resolveTightness({ tightness: undefined }), 5, 'undefined');
  assert.strictEqual(api.resolveTightness({ tightness: 0 }), 0,
    'zero is a real request, not a missing value');
  assert.strictEqual(api.resolveTightness({ tightness: '3' }), 3, 'a string is coerced');
  assert.strictEqual(api.resolveTightness({ tightness: 7 }), 7);
}

// --- orderBy: three shapes, three meanings --------------------------------------------------------
{
  const { api } = build();
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: 'weight' }), { property: 'weight' },
    'a string is a property name, with NO sortBy defaulted');
  assert.deepStrictEqual(
    api.resolveOrderBy({ orderBy: { property: 'weight', sortBy: 'ascending' } }),
    { property: 'weight', sortBy: 'ascending' }, 'an object supplies both',
  );
  assert.deepStrictEqual(
    api.resolveOrderBy({ orderBy: { property: 'weight' } }),
    { property: 'weight', sortBy: 'descending' }, "sortBy defaults to 'descending'",
  );
  assert.deepStrictEqual(
    api.resolveOrderBy({ orderBy: { property: 7, sortBy: 9 } }),
    { property: undefined, sortBy: 'descending' }, 'non-string members are discarded');
  // Everything else means no ordering. Date and Array are excluded explicitly, because `typeof` would
  // accept both and they are plausible mistakes.
  assert.deepStrictEqual(api.resolveOrderBy({}), {}, 'absent');
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: null }), {}, 'null');
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: 7 }), {}, 'a number');
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: new Date() }), {}, 'a Date');
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: ['weight'] }), {}, 'an array');
}

// --- layout options ------------------------------------------------------------------------------
{
  const { api } = build();
  const resolved = api.layoutOptions();
  assert.strictEqual(resolved.fit, true, 'a layout refits the view');
  assert.strictEqual(resolved.tidy, true, 'and tidies the result');
  assert.strictEqual(resolved.animate, true);
  assert.strictEqual(resolved.expanding, false);
  assert.strictEqual(resolved.pinToFirstFixed, true);
  assert.strictEqual(resolved.straighten, true);
  assert.strictEqual(resolved.absoluteFixed, false);
  assert.strictEqual(resolved.ratio, 2, 'the ratio comes from the view');
  assert.strictEqual(resolved.tightness, 5);
  assert.deepStrictEqual(resolved.orderBy, {});
  // Caller values win.
  const custom = api.layoutOptions({ fit: false, tightness: 9, orderBy: 'weight' });
  assert.strictEqual(custom.fit, false);
  assert.strictEqual(custom.tightness, 9);
  assert.deepStrictEqual(custom.orderBy, { property: 'weight' });
}

// --- layoutOptions MUTATES the caller's object (transcribed, not fixed) ---------------------------
{
  const { api } = build();
  const caller = { tightness: '4', orderBy: 'weight' };
  api.layoutOptions(caller);
  assert.strictEqual(caller.tightness, 4, 'the coerced tightness is written back');
  assert.deepStrictEqual(caller.orderBy, { property: 'weight' },
    'and so is the normalised orderBy -- observable to a caller reusing the object');
}

// --- arrange options differ from layout options, deliberately ------------------------------------
{
  const { api } = build();
  const resolved = api.arrangeOptions();
  assert.strictEqual(resolved.fit, false, 'an arrange does NOT refit');
  assert.strictEqual(resolved.tidy, false, 'nor tidy -- it places items where asked');
  assert.strictEqual(resolved.animate, true);
  assert.strictEqual(resolved.ratio, 2);
  assert.strictEqual(resolved.tightness, 5);
  assert.ok(!('orderBy' in resolved), 'and has no orderBy, which means nothing for a grid');
  assert.ok(!('straighten' in resolved));
  assert.ok(!('pinToFirstFixed' in resolved));
}

// --- layout defaults to 'organic' and passes the resolved options ---------------------------------
{
  const { api, controller } = build();
  await api.layout();
  const call = controller.calls.find(c => 'layout' === c[0]);
  assert.strictEqual(call[1], 'organic', "the default layout name");
  assert.strictEqual(call[2].fit, true, 'the resolved options are passed, not the raw ones');
  assert.strictEqual(typeof call[3], 'function', 'and the resolve as the callback');
  const { api: named, controller: c2 } = build();
  await named.layout('structural');
  assert.strictEqual(c2.calls.find(c => 'layout' === c[0])[1], 'structural');
}

// --- layout is refused on a map, or mid-transition ------------------------------------------------
{
  const { api, controller } = build({ mapComponent: mapShown(true) });
  await api.layout();
  assert.strictEqual(controller.calls.length, 0,
    'node positions are geographic on a map, so a layout would move them off their coordinates');
}
{
  const { api, controller } = build({ mapComponent: mapShown(false, true) });
  await api.layout();
  assert.strictEqual(controller.calls.length, 0,
    'and mid-transition it would fight the animation');
}
{
  const { api, controller } = build({ mapComponent: mapShown(false, false) });
  await api.layout();
  assert.ok(controller.calls.some(c => 'layout' === c[0]),
    'but a map that is present and idle does not block it');
}

// --- arrange is NOT refused on a map --------------------------------------------------------------
{
  const { api, controller } = build({ mapComponent: mapShown(true) });
  await api.arrange('circle', 'ARRANGEMENT');
  const call = controller.calls.find(c => 'arrange' === c[0]);
  assert.ok(call, 'an arrange is an explicit placement request, meaningful even over a map');
  assert.strictEqual(call[1], 'circle');
  assert.strictEqual(call[2], 'ARRANGEMENT', 'the arrangement is the second argument');
  assert.strictEqual(call[3].fit, false, 'then the resolved options');
  const { api: defaulted, controller: c2 } = build();
  await defaulted.arrange();
  assert.strictEqual(c2.calls.find(c => 'arrange' === c[0])[1], 'grid', 'defaulting to grid');
}

// --- selection reads, sets, and clears ------------------------------------------------------------
{
  const { api, model, controller } = build();
  assert.deepStrictEqual(api.selection(), ['SELECTED'], 'no argument reads');
  assert.deepStrictEqual(api.selection(null), ['SELECTED'], 'null reads');
  assert.strictEqual(controller.calls.length, 0, 'and reading does not render');

  assert.deepStrictEqual(api.selection('n1'), ['NEW'], 'a bare id sets');
  assert.deepStrictEqual(model.calls.at(-1), ['selection.set', ['n1']],
    'coerced to an array on the way through');
  assert.ok(controller.calls.some(c => 'render' === c[0]), 'and setting renders');
}
{
  // An empty array is TRUTHY, which is the only way to express "clear" through this signature.
  const { api, model } = build();
  api.selection([]);
  assert.deepStrictEqual(model.calls.at(-1), ['selection.set', []], 'an empty array clears');
}
{
  const { api } = build({ model: undefined });
  assert.deepStrictEqual(api.selection(), [], 'an empty list before the model exists');
  assert.deepStrictEqual(api.selection('n1'), [], 'and setting is a no-op that still returns a list');
}

console.log('MODULE: all assertions passed');
