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
import { createChartViewportApi } from '../src/chart/chartViewportApi.js';

/** A controller that records every call and resolves any trailing callback. */
function recordingController(overrides = {}) {
  const calls = [];
  const deferredSettings = [];
  const record = name => (...args) => {
    calls.push([name, ...args]);
    const last = args[args.length - 1];
    if ('function' === typeof last) last();
  };
  return {
    calls,
    labelPosition: (...args) => { calls.push(['labelPosition', ...args]); return 'POS'; },
    // `deferred` HOLDS the completion callback instead of running it, which is what a real animated move
    // does. With a stub that calls back synchronously, "renders and resolves when the move finishes" and
    // "renders and resolves immediately after asking for the move" produce the identical call log.
    deferredSettings,
    setViewSettings: (...args) => {
      calls.push(['setViewSettings', ...args]);
      const last = args[args.length - 1];
      if ('function' !== typeof last) return;
      if (overrides.deferSettings) deferredSettings.push(last);
      else last();
    },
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
    // A distinct return value, so `return controller.cancelAnimation()` is not the same as calling it and
    // returning nothing. The public method is documented as synchronous and value-less.
    cancelAnimation: (...args) => { calls.push(['cancelAnimation', ...args]); return 'CANCELLED'; },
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
  // The DEFAULT zoom needs a setting that does not supply one. Passing `{zoom: 2}` and checking that 2
  // came through leaves the `zoom: 1` default a disabled branch: any value in the literal would pass.
  const { api: partial, controller: c3 } = build();
  await partial.viewOptions({ offsetX: 30 });
  assert.deepStrictEqual(c3.calls.find(c => 'setViewSettings' === c[0])[1],
    { offsetX: 30, offsetY: 0, zoom: 1 }, 'an unstated zoom defaults to exactly 1');
  assert.strictEqual(animate, false, 'no animation by default');
  assert.strictEqual(time, 1000, 'but the default duration is still supplied');
  // The explicit render is what makes the promise mean "the chart is in this state".
  assert.deepStrictEqual(controller.calls.at(-1), ['render', 0],
    'render(0) is called before resolving');
}
{
  // The render and the resolution are the MOVE'S completion callback, not statements after the request.
  // The stub holds the callback here, as a real animated move would while it runs.
  const controller = recordingController({ deferSettings: true });
  const { api } = build({ controller });
  let settled = false;
  const promise = api.viewOptions({ zoom: 3 }).then(() => { settled = true; });
  await Promise.resolve();
  assert.strictEqual(controller.deferredSettings.length, 1, 'the move was asked for');
  assert.ok(!controller.calls.some(c => 'render' === c[0]),
    'and nothing is drawn while it is still running');
  assert.strictEqual(settled, false, 'nor has the caller been told it finished');
  controller.deferredSettings[0]();
  await promise;
  assert.deepStrictEqual(controller.calls.at(-1), ['render', 0]);
  assert.strictEqual(settled, true,
    "the promise means 'the chart IS in this state', which is why the explicit render is not redundant");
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
    // EXACTLY one controller call, and it is that method. A `some` check is a bucket: it cannot see a
    // missing `break` sending the action through a second case as well.
    assert.strictEqual(controller.calls.length, 1, `${action} makes exactly one controller call`);
    assert.strictEqual(controller.calls[0][0], method, `${action} -> ${method}`);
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
  // The stub returns a sentinel, so "value-less" is a real assertion rather than a coincidence of the
  // double also returning undefined.
  assert.strictEqual(controller.cancelAnimation(), 'CANCELLED');
  controller.calls.length = 0;
  assert.strictEqual(api.cancelAnimation(), undefined,
    'the public method returns nothing -- it does not forward the controller\'s value');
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
{
  // PINNED, NOT ASSERTED AWAY. Two pieces of this slice are unreachable as transcribed, and both are
  // preserved rather than tidied. Recorded here so a later reader does not mistake either for a live
  // branch, and so removing one is a deliberate act rather than a cleanup.
  //
  //  1. `resolveOrderBy`'s leading `undefined !== orderBy` conjunct is redundant: for `undefined`,
  //     `'object' !== typeof orderBy` is already true, so the negated disjunction is false regardless.
  //     Both readings give `{}`.
  const { api } = build();
  assert.deepStrictEqual(api.resolveOrderBy({ orderBy: undefined }), {},
    'undefined yields no ordering, by the typeof test alone');
  //  2. `layoutOptions`' `orderBy: {}` default can never fire, for the same reason the module's own note
  //     gives for `tightness: 5`: the explicit write happens first and `resolveOrderBy` never returns
  //     null or undefined, which is the only condition under which `applyDefaults` fills a key.
  assert.deepStrictEqual(api.resolveOrderBy({}), {}, 'and the explicit write always supplies an object');
  assert.deepStrictEqual(api.layoutOptions({}).orderBy, {},
    'so the default is dead code -- kept as the artifact has it');
  assert.strictEqual(api.layoutOptions({ tightness: 2 }).tightness, 2,
    'exactly as the duplicated tightness default is');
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
{
  // `arrangeOptions` runs the SAME tightness normaliser as `layoutOptions`, and it must -- the two would
  // otherwise disagree about what `tightness: '4'` means. The `tightness: 5` default masks the call
  // entirely when nothing is supplied, so this needs a value that has to be coerced.
  const { api } = build();
  const caller = { tightness: '4' };
  const resolved = api.arrangeOptions(caller);
  assert.strictEqual(resolved.tightness, 4, 'a string tightness is coerced, not passed through');
  assert.strictEqual(caller.tightness, 4, 'and written back onto the caller\'s object, as in layout');
  assert.strictEqual(api.arrangeOptions({ tightness: 0 }).tightness, 0,
    'and zero is honoured rather than defaulted to 5');
  assert.strictEqual(api.arrangeOptions({ tightness: null }).tightness, 5);
  // Which is exactly what layoutOptions does with the same input -- the shared helper is the point.
  assert.strictEqual(api.layoutOptions({ tightness: '4' }).tightness,
    api.arrangeOptions({ tightness: '4' }).tightness);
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
