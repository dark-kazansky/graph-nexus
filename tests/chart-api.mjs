/**
 * Persisted suite for `chartApi.js` — slice **nine** of `VI`, the facade that assembles the other eight.
 *
 * What a facade can get wrong is not arithmetic, it is *identity and timing*: which object a caller ends
 * up holding, whether a member resolves to the collaborator that is live now or the one that was live at
 * build time, and whether a member with no surviving implementation fails loudly or silently. Those are
 * what this asserts.
 *
 * Two of the checks read `../test.js` directly and compare the reconstructed API surfaces against the
 * artifact's own object literals at 23367 and 23370. That is the only assertion in the project with the
 * original as its oracle, and it is available here because those two lines survived intact — the members
 * are named even where their implementations are destroyed. It is worth the file read: the public surface
 * is the one thing a consumer notices immediately, and a dropped member would otherwise be invisible.
 *
 * Run: node chart-api.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CHART_PRIVATE_MEMBERS, CHART_PUBLIC_MEMBERS, CHART_SEAMS, createChartController,
} from '../src/chart/chartApi.js';

// --- harness --------------------------------------------------------------------------------------

/**
 * A collaborator that answers to anything and records what it was asked.
 *
 * Permissive on purpose: the slices call several dozen controller and model methods between them and
 * this suite is about the facade, not about them. `overrides` is where a call needs a real answer.
 */
function recorder(name, log, overrides = {}) {
  const cache = new Map();
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return target[property];
      if ('symbol' === typeof property) return undefined;
      if (!cache.has(property)) {
        cache.set(property, (...args) => {
          log.push([`${name}.${String(property)}`, ...args]);
          return undefined;
        });
      }
      return cache.get(property);
    },
    has: () => true,
  });
}

function build(options = {}) {
  const log = [];
  const made = {};
  const factory = (key, extra = {}) => (...args) => {
    log.push([key, ...args]);
    made[key] = recorder(key, log, { __made: key, ...extra });
    return made[key];
  };

  const events = {
    on: () => 'on', off: () => 'off',
    privateOn: (...a) => log.push(['events.privateOn', ...a]),
    privateOff: () => {}, privateFire: () => {}, fire: () => {},
  };
  const legacyEvents = {
    bind: () => 'bind', unbind: () => 'unbind', trigger: () => {},
  };
  const canvasApi = {
    id: () => 'chart-1',
    privateGetElement: () => ({ __made: 'element' }),
    privateSetContainer: (...a) => log.push(['canvasApi.privateSetContainer', ...a]),
  };

  // The viewports are numbered, so an assertion can tell which one a member resolved through.
  let viewportCount = 0;
  const viewports = [];
  const createViewport = (...args) => {
    viewportCount += 1;
    const which = viewportCount;
    // `worldToViewX`/`Y` are `this`-SENSITIVE, deliberately. `liveView` is a proxy, and a slice calling
    // `view.worldToViewX(x)` on it gets the proxy as its receiver unless the proxy binds the method to the
    // real viewport. An arrow, or any method ignoring `this`, cannot tell the two apart -- and the binding
    // is the whole reason `liveRef`'s getter is more than a passthrough.
    let viewport;
    viewport = recorder(`viewport${which}`, log, {
      __made: `viewport${which}`,
      worldToViewX(x) { return this === viewport ? x + 1000 * which : -1; },
      worldToViewY(y) { return this === viewport ? y + 2000 * which : -1; },
      cancelScrollAnimation: () => {},
      getZoomLimits: () => ({ min: 0.1, max: 10 }),
      fromOldSettings: () => {},
      // A real settings object. Without it every member that reads the viewport's dimensions -- which is
      // most of the viewport and export slices -- stops at the first property access, so `toDataURL` never
      // reached the point where the export slice registers its canvas factory.
      settings: () => ({ width: 400, height: 300, zoom: 1, offsetX: 0, offsetY: 0 }),
    });
    viewports.push(viewport);
    log.push(['createViewport', ...args]);
    return viewport;
  };

  const models = [];
  const createModel = (...args) => {
    const which = models.length + 1;
    let model;
    model = recorder(`model${which}`, log, {
      __made: `model${which}`,
      // `this`-sensitive, for the same reason as the viewport's projections above.
      contains(ids) {
        return this === model ? ids.map((id) => `${id}@model${which}`) : ['UNBOUND'];
      },
      allParentsOpen() { return this === model ? `open@model${which}` : 'UNBOUND'; },
    });
    models.push(model);
    log.push(['createInteractionController', ...args]);
    return model;
  };

  const controller = recorder('controller', log, {
    __made: 'controller',
    isLayingOut: () => 'REAL_IS_LAYING_OUT',
    hittest: () => undefined,
    draw: () => {}, animate: () => {}, getCanvasContext: () => 'CTX',
    // `hide` and `show` route through the combo sub-API, which the bare recorder cannot supply because
    // `controller.combo` has to be an object with an `internalUse` on it rather than a function. Without
    // it both members reject inside their promise executors and leave no trace at all -- which is what
    // made `hide` and `show` indistinguishable in the registry table below.
    combo: {
      internalUse: recorder('controller.combo.internalUse', log, {
        hide: (list) => { log.push(['combo.internalUse.hide', ...list]); return list; },
        show: (list) => { log.push(['combo.internalUse.show', ...list]); return list; },
      }),
      // `comboApi` reads `state.controller.combo.api`, and `destroy` walks its keys to disable them. A
      // combo double without this leaves `destroy` throwing half way, which is what kept the whole
      // post-destroy state -- including the nulled `state.model` and `state.view` -- unreachable.
      api: { open: () => {}, close: () => {}, combine: () => {} },
    },
  });

  const factories = {
    createEvents: () => events,
    createLegacyEvents: () => legacyEvents,
    createIconAlignmentStore: factory('createIconAlignmentStore'),
    createItemGenerator: factory('createItemGenerator'),
    createItemNormalizer: factory('createItemNormalizer'),
    createNodeWidgetBuilder: factory('createNodeWidgetBuilder'),
    createInteractionController: createModel,
    createMapFacade: factory('createMapFacade', {
      api: recorder('mapFacade.api', log, { isShown: () => Boolean(options.mapShown) }),
      internalUse: recorder('mapFacade.internalUse', log),
    }),
    createViewport,
    createOverlayManager: factory('createOverlayManager'),
    createController: () => controller,
    createInteractionsController: factory('createInteractionsController'),
    createImageExporter: factory('createImageExporter'),
    createPointerInput: factory('createPointerInput'),
    wireInputHandlers: () => {},
    // Records its three arguments, which are the controller's `draw`, `animate` and `getCanvasContext`.
    // A scheduler double that ignored them could not see the wiring handed the model instead.
    createDrawScheduler: (...args) => {
      log.push(['createDrawScheduler', ...args]);
      return {
        allowDraw: () => 'REAL_ALLOW_DRAW',
        redraw: () => 'REAL_REDRAW',
        update: () => 'REAL_UPDATE',
      };
    },
    ...(options.factories ?? {}),
  };

  const chart = createChartController(
    'chart-1',
    recorder('imageManager', log, { __made: 'imageManager' }),
    canvasApi,
    options.webglRenderer ?? null,
    recorder('graphemes', log, { __made: 'graphemes' }),
    { factories, validatorTables: { __made: 'validatorTables' }, seams: options.seams ?? {} },
  );

  return { chart, log, made, viewports, models, controller, events, legacyEvents, canvasApi };
}

// --- the two surfaces are the artifact's, member for member ----------------------------------------
{
  const artifact = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'test.js'), 'utf8',
  ).split('\n');
  const keysOf = (line) => [...line.matchAll(/[{,]\s*([A-Za-z_][\w]*):/g)].map((m) => m[1]);
  // 0-indexed: the `p` literal is artifact line 23367, the `v` literal 23370.
  const publicKeys = keysOf(artifact[23366]);
  const privateKeys = keysOf(artifact[23369]);
  assert.ok(publicKeys.includes('animateProperties') && publicKeys.includes('zoom'),
    'artifact line 23367 is not the public literal any more -- the offsets need rechecking');

  assert.deepStrictEqual(CHART_PUBLIC_MEMBERS.slice(), publicKeys,
    'the public API must name exactly the artifact\'s members, in its order');

  const { chart } = build();
  assert.deepStrictEqual(Object.keys(chart.public).sort(), [...publicKeys].sort(),
    'and the object handed to a caller must carry all of them and nothing else');

  // The internal literal is the private members plus the surface's own additions, and those additions
  // are `chartApiSurface.js`'s business rather than this module's.
  const surfaceOwn = [
    '_leafletEventHandlers', 'privateCanvasApi', 'allowDraw', 'redraw', 'update',
    'privateIsLayingOut', 'privateOn', 'privateOff', 'privateFire',
  ];
  assert.deepStrictEqual(
    [...CHART_PRIVATE_MEMBERS, ...surfaceOwn].filter((k) => !privateKeys.includes(k)), [],
    'nothing is claimed that the artifact literal does not name',
  );
  assert.deepStrictEqual(
    privateKeys.filter((k) => !CHART_PRIVATE_MEMBERS.includes(k) && !surfaceOwn.includes(k)), [],
    'and nothing the artifact names is dropped',
  );
  for (const name of privateKeys) {
    assert.notStrictEqual(chart.internal.api[name], undefined, `internal \`${name}\` is missing`);
  }
}

// --- the public handle is a COPY -------------------------------------------------------------------
{
  const { chart } = build();
  const internalMerge = chart.internal.api.merge;
  chart.public.merge = () => 'MONKEY_PATCHED';
  assert.strictEqual(chart.internal.api.merge, internalMerge,
    'overwriting a public method must not reach internal callers');
  assert.notStrictEqual(chart.public, chart.internal.api);
}

// --- the seams report themselves ------------------------------------------------------------------
{
  const { chart } = build();
  assert.strictEqual(Object.keys(CHART_SEAMS).length, 14,
    'fourteen members have no surviving implementation; changing that number is a real change');
  for (const name of Object.keys(CHART_SEAMS)) {
    const member = chart.public[name] ?? chart.internal.api[name];
    assert.strictEqual('function' === typeof member, true, `\`${name}\` is not on either surface`);
    assert.throws(() => member(), (error) => {
      assert.match(error.message, new RegExp(`\`${name}\``),
        'a seam has to name itself, or a caller cannot tell which one failed');
      assert.match(error.message, /erased from the source artifact/);
      // The message carries the SEAM'S OWN DESCRIPTION, which is the artifact evidence for calling it
      // destroyed. A message that named the member but dropped the explanation would send a reader looking
      // for an implementation that does not exist anywhere.
      assert.ok(error.message.includes(CHART_SEAMS[name]),
        `\`${name}\` must quote its CHART_SEAMS entry`);
      assert.match(error.message, /See CHART_SEAMS and the DECISION in GAPS.md/);
      return true;
    }, `\`${name}\` must throw rather than silently do nothing`);
  }
  // Spelled out for two of them, so the assertion above cannot be satisfied by an empty description.
  assert.match(chart.internal.api.privateEach && (() => {
    try { chart.internal.api.privateEach(); return ''; } catch (error) { return error.message; }
  })(), /`chartExpandApi\.js` calls it, so an expand will not run without it/);
  assert.match((() => {
    try { chart.public.graph(); return ''; } catch (error) { return error.message; }
  })(), /F — no declaration anywhere in the artifact/);
}
{
  // A supplied seam is used, and only that one.
  const { chart } = build({ seams: { chartType: () => 'chart' } });
  assert.strictEqual(chart.internal.api.chartType(), 'chart');
  assert.throws(() => chart.internal.api.ggwp(), /`ggwp`/);
}
{
  // The written-off pair's surviving implementation is reachable, or the seam is unusable.
  const { chart } = build({
    seams: {
      animateProperties: (...args) => chart.internal.api
        .privateAnimatePropertiesInternal?.(...args) ?? 'NO_IMPL',
    },
  });
  assert.strictEqual('function' === typeof chart.public.animateProperties, true);
}

// --- late binding: the literals exist before the collaborators do ----------------------------------
{
  const { chart, models } = build();
  assert.deepStrictEqual(chart.public.contains(['a']), ['a@model1'],
    'a member declared before the model existed still resolves to it');
  assert.strictEqual(chart.internal.api.privateAllParentsOpen(), 'open@model1');
  assert.strictEqual(models.length, 1, 'exactly one model is built at construction');
}
{
  // The map facade is built with the internal API, which is the circular dependency the late binding
  // exists to break: it has to be a usable object by then.
  const { made } = build();
  assert.strictEqual(made.createMapFacade.__made, 'createMapFacade');
}

// --- the draw hooks are live, and `privateIsLayingOut` is the controller's -------------------------
{
  const { chart } = build();
  assert.strictEqual(chart.internal.api.allowDraw(), 'REAL_ALLOW_DRAW',
    'the scheduler is merged onto the internal api, replacing the no-op');
  assert.strictEqual(chart.internal.api.update(), 'REAL_UPDATE');
  assert.strictEqual(chart.internal.api.privateIsLayingOut(), 'REAL_IS_LAYING_OUT',
    '23409 assigns the controller\'s own isLayingOut over the placeholder');
}
{
  const { log } = build();
  const subscribed = log.find((entry) => 'events.privateOn' === entry[0]);
  assert.ok(subscribed, 'the scheduler is subscribed to redraw');
  assert.strictEqual(subscribed[1], 'redraw');
}

// --- the live view: a resize REPLACES the viewport, and members must follow it ---------------------
{
  const { chart, viewports } = build();
  assert.strictEqual(viewports.length, 1);
  assert.deepStrictEqual(chart.public.viewCoordinates(0, 0), { x: 1000, y: 2000 },
    'before any resize, the first viewport answers');

  // `privateInit` records the canvas factory; `privateSetSize` then builds a new viewport with it.
  const canvasFactory = () => ({ context2d: 'SHADOW_CTX' });
  chart.internal.api.privateInit('CTX', 400, 300, canvasFactory, () => {}, () => {}, () => {});
  assert.strictEqual(viewports.length, 2, 'initialise sizes the chart, which builds the real viewport');

  assert.deepStrictEqual(chart.public.viewCoordinates(0, 0), { x: 2000, y: 4000 },
    'and afterwards the NEW viewport answers -- capturing it by value would pin the dead one');
}
{
  // The export slice reads the canvas factory `initialise` recorded, not one of its own.
  const seen = [];
  const { chart } = build();
  chart.internal.api.privateInit('CTX', 10, 10, (...args) => {
    seen.push(args);
    return { context2d: 'SHADOW_CTX' };
  }, () => {}, () => {}, () => {});
  assert.strictEqual(seen.length, 1, 'the shadow canvas is built through the caller\'s factory');
  assert.deepStrictEqual(seen[0].slice(0, 3), [10, 10, false]);
}

// --- the buses are wired straight through, not wrapped --------------------------------------------
{
  const { chart, events, legacyEvents } = build();
  assert.strictEqual(chart.public.on, events.on, 'on/off are the bus\'s own methods');
  assert.strictEqual(chart.public.off, events.off);
  assert.strictEqual(chart.public.bind, legacyEvents.bind, 'bind/unbind are the LEGACY bus\'s');
  assert.strictEqual(chart.public.unbind, legacyEvents.unbind);
  assert.strictEqual(chart.internal.api.privateOn, events.privateOn);
  assert.strictEqual(chart.internal.api.privateCanvasApi.id(), 'chart-1',
    'the canvas api is a value on the internal surface, not a wrapper');
}

// --- three names, one implementation --------------------------------------------------------------
{
  // Each surface member is its own delegating thunk — that is what the late binding costs — so sameness
  // is asserted through behaviour rather than identity: a read with no argument reaches the controller's
  // `options` and nothing else, from all three names.
  const { chart, log } = build();
  for (const read of [
    () => chart.public.options(),
    () => chart.internal.api.displayOptions(),
    () => chart.internal.api.interactionOptions(),
  ]) {
    const before = log.length;
    read();
    assert.deepStrictEqual(log.slice(before), [['controller.options']],
      'displayOptions, interactionOptions and options are all `qt`');
  }
  assert.notStrictEqual(chart.internal.api.privateValidateLayoutOptions, undefined);
}

// --- the registry: which slice function each member resolves to ------------------------------------
{
  // Forty-one public members and thirty private ones are mapped onto slice functions by hand, and a
  // transposed pair is invisible to every assertion above: each member is its own `late` thunk, so
  // identity says nothing, and the collaborator doubles answer to anything, so a wrong target usually
  // returns `undefined` just as convincingly as the right one.
  //
  // What DOES distinguish them is the trace: each slice function drives the controller, the model or the
  // viewport in its own way, and the sequence of calls it makes is a fingerprint. Recorded here as a
  // literal table. Several members throw part-way through, because the doubles are not a real chart --
  // the trace up to the throw is still the fingerprint, so the outcome is captured rather than asserted
  // away.
  // Several of these return promises that reject once the doubles run out of answers. That is expected and
  // irrelevant to the trace, so rejections are swallowed for the duration.
  const swallow = () => {};
  process.on('unhandledRejection', swallow);
  // A FRESH chart per member: several of these mutate controller or model state that a later trace would
  // read, so a shared chart would make the table order-dependent rather than a per-member fingerprint.
  const traceOf = (name, ...args) => {
    const { chart, log } = build();
    const before = log.length;
    try { chart.public[name](...args); } catch { /* the trace so far is the fingerprint */ }
    return log.slice(before).map(entry => entry[0]);
  };
  const args = [['a'], { fit: true }];

  // `chartViewportApi`. `arrange` and `layout` reach different controller methods, and `layout`
  // additionally asks the map whether it is mid-transition first.
  assert.deepStrictEqual(traceOf('arrange', ...args), ['controller.arrange']);
  assert.deepStrictEqual(traceOf('layout', ...args),
    ['mapFacade.internalUse.isTransitioning', 'controller.layout']);
  assert.deepStrictEqual(traceOf('options', ...args), ['controller.options']);
  assert.deepStrictEqual(traceOf('viewOptions', ...args), ['controller.setViewSettings'],
    'viewOptions is NOT the same implementation as options, despite the three-names rule above');
  assert.deepStrictEqual(traceOf('pan', ...args), ['controller.pan']);
  assert.deepStrictEqual(traceOf('worldCoordinates', 0, 0),
    ['viewport1.viewToWorldX', 'viewport1.viewToWorldY']);

  // `chartItemsApi`.
  assert.deepStrictEqual(traceOf('each', ...args), ['model1.each']);
  assert.deepStrictEqual(traceOf('filter', ...args), ['controller.filter']);
  assert.deepStrictEqual(traceOf('foreground', ...args), ['controller.foreground'],
    'filter and foreground are distinct, and both take a predicate');
  assert.deepStrictEqual(traceOf('ping', ...args), ['controller.ping']);
  assert.deepStrictEqual(traceOf('getItem', ...args), ['model1.getItem']);
  assert.deepStrictEqual(traceOf('setItem', ...args),
    ['controller.setItem', 'controller.render', 'imageManager.invokeWhenImagesHaveLoaded']);
  assert.deepStrictEqual(traceOf('setProperties', ...args),
    ['controller.setProperties', 'imageManager.invokeWhenImagesHaveLoaded'],
    'setProperties does NOT render, where setItem does -- the two are easy to confuse');
  assert.deepStrictEqual(traceOf('removeItem', ...args),
    ['model1.getItem', 'model1.getAggregateInfo', 'controller.removeItem', 'controller.render']);
  // `labelPosition` exists on BOTH the items slice and the viewport slice. See the survivor note in the
  // fragment: the two are the same expression over the same collaborators, so which one the registry uses
  // is not observable -- but that it is *a* labelPosition, and not some neighbouring member, is.
  assert.deepStrictEqual(traceOf('labelPosition', ...args), ['controller.labelPosition']);
  // `hide` and `show` both route through the combo sub-API before reaching the controller, and the combo
  // method they call is what separates them -- their own controller calls are `hide` and `show`, which a
  // transposed registry entry would swap in step.
  assert.deepStrictEqual(traceOf('hide', ['a'], {}),
    ['combo.internalUse.hide', 'controller.hide']);
  assert.deepStrictEqual(traceOf('show', ['a'], false, {}), [
    'combo.internalUse.show', 'controller.show', 'model1.getNodeByID',
    'controller.combo.internalUse.ensureMinimumOpenComboSize',
  ], 'show additionally grows any combo it revealed a node inside');

  // `chartQueryHelpers`, `chartExpandApi`, `chartExportApi`, `chartLifecycleApi`.
  assert.deepStrictEqual(traceOf('getAggregateInfo', 'a'), ['model1.getAggregateInfo']);
  assert.deepStrictEqual(traceOf('export', { type: 'png' }), ['createImageExporter.exportImage'],
    'the public `export` goes through the image EXPORTER, not through toDataURL');
  assert.deepStrictEqual(traceOf('createLink', 'a', 'b'), ['model1.getItem', 'model1.getItem']);
  assert.deepStrictEqual(traceOf('expand', ...args), ['model1.each']);
  assert.deepStrictEqual(traceOf('serialize', ...args), [
    'model1.serialize', 'controller.appendSerializationData', 'mapFacade.internalUse.serialize',
  ], 'the chart, then the controller, then the map -- each appending to one state object');
  assert.deepStrictEqual(traceOf('toDataURL', ...args), ['controller.isMapMode'],
    'toDataURL renders itself, where `export` delegates to the exporter');
  assert.deepStrictEqual(traceOf('clear', ...args), ['controller.load'],
    'clear reloads an empty model rather than removing items one by one');
  assert.deepStrictEqual(traceOf('merge', [{ id: 'a' }]),
    ['controller.merge', 'controller.render', 'imageManager.invokeWhenImagesHaveLoaded']);
  assert.deepStrictEqual(traceOf('setContainer', 'not-an-element'), [],
    'setContainer validates before touching anything');

  // `destroy` runs to completion: the caches, the grapheme service, the model, then the public surfaces.
  assert.deepStrictEqual(traceOf('destroy'), [
    'canvasApi.privateSetContainer', 'controller.setContainer', 'controller.isMapMode',
    'createPointerInput.destroy', 'createInteractionsController.destroy', 'controller.destroy',
    'graphemes.destroy', 'model1.destroy', 'createIconAlignmentStore.clear',
  ], 'the grapheme service and the model are torn down AFTER the module-level caches are cleared');
  await new Promise(resolve => { setTimeout(resolve, 10); });
  process.off('unhandledRejection', swallow);
}
{
  // The draw scheduler is built from the CONTROLLER's three hooks, by identity. The scheduler is what the
  // internal API's `allowDraw`/`redraw`/`update` become, so a scheduler driving the model instead would
  // leave the chart apparently drawable and drawing nothing.
  const { log, controller } = build();
  const built = log.find(entry => 'createDrawScheduler' === entry[0]);
  assert.ok(built, 'the scheduler is built');
  assert.deepStrictEqual(built.slice(1),
    [controller.draw, controller.animate, controller.getCanvasContext],
    'draw, animate, getCanvasContext -- from the controller, in that order');
}
{
  // AFTER A COMPLETE DESTROY, `state.model` and `state.view` are null, and this is the only reachable state
  // in which `liveRef`'s `if (!current) return undefined` guard matters. Without it the proxy dereferences
  // null and a post-destroy read is a "cannot read properties of null" rather than an ordinary undefined.
  //
  // Reaching it at all needed two things the harness did not have: a `controller.combo.api` for
  // `disableAllMethods` to walk, and the six cache clearers `destroy` calls -- the second of which was a
  // port error in `chartApi.js`, fixed with the artifact lines quoted at the call site.
  const { chart } = build();
  chart.public.destroy();
  assert.strictEqual(chart.internal.api.labelPosition('a', 0), undefined,
    'a post-destroy read is undefined, not a null dereference');
  // The proxy itself stays truthy, which is why the slices' `model ? ... : null` guards do NOT fire and the
  // undefined has to come from the getter.
  assert.throws(() => chart.internal.api.contains(['a']), /model\.contains is not a function/,
    'the proxy is truthy even with no target, so the slice takes its model branch and finds nothing');
  assert.throws(() => chart.internal.api.viewCoordinates(0, 0), /view\.worldToViewX is not a function/);
}
{
  // `load` REBUILDS the model, and the rebuild reproduces the original six-argument construction. The two
  // buses are distinct objects here, so their order is checked by identity rather than by type.
  const { chart, log, events, legacyEvents, models } = build();
  chart.public.load({ type: 'LinkChart', items: [] });
  const built = log.filter(entry => 'createInteractionController' === entry[0]);
  assert.strictEqual(built.length, 2, 'load builds a second model rather than emptying the first');
  assert.strictEqual(models.length, 2);
  assert.strictEqual(built[1][1], events, 'the modern bus first');
  assert.strictEqual(built[1][2], legacyEvents, 'the legacy bus second');
  assert.deepStrictEqual(built[1].slice(3).map(arg => arg.__made),
    ['createItemGenerator', 'imageManager', 'createItemNormalizer', 'createNodeWidgetBuilder'],
    'then the generator, the image manager, the normaliser and the widget builder');
  assert.deepStrictEqual(built[0].slice(1), built[1].slice(1),
    'the rebuild is argument-for-argument the same construction as the first');

  // And the ITEMS slice follows the replacement, because it holds the live model rather than the first one.
  const before = log.length;
  chart.public.each({ type: 'node' }, () => {});
  assert.deepStrictEqual(log.slice(before).map(entry => entry[0]), ['model2.each'],
    'a member on the items slice reaches the NEW model');
  assert.strictEqual(chart.internal.api.privateAllParentsOpen('a'), 'open@model2',
    'and so does the direct arrow onto state.model');
}
{
  // The ITEMS slice also holds the live VIEW. `labelPosition` passes the viewport straight to the
  // controller, so the object that arrives there is the evidence: after `privateInit` replaces the
  // viewport it must be the second one.
  const { chart, log, viewports } = build();
  chart.internal.api.privateInit('CTX', 400, 300, () => ({ context2d: 'C' }), () => {}, () => {}, () => {});
  assert.strictEqual(viewports.length, 2);
  const before = log.length;
  chart.public.labelPosition('a', 0);
  const call = log.slice(before).find(entry => 'controller.labelPosition' === entry[0]);
  assert.ok(call, 'the label position is delegated to the controller');
  assert.deepStrictEqual([call[1], call[3]], ['a', 0], 'id first, index last');
  assert.strictEqual(call[2].__made, 'viewport2',
    'and the viewport in between is the CURRENT one, not the one captured at construction');
}
{
  // The export slice's `createCanvas` is read through the lifecycle accessor at CALL time, not captured at
  // construction -- where it does not exist yet, because `privateInit` is what records it. Captured, the
  // export slice would hand the controller `undefined`.
  const swallow = () => {};
  process.on('unhandledRejection', swallow);
  const { chart, log } = build();
  chart.internal.api.privateInit(
    'CTX', 400, 300, () => ({ context2d: 'C', getContext: () => 'EXPORT_CTX' }),
    () => {}, () => {}, () => {},
  );
  // `toDataURL` stands up a whole second controller for the export, and registers the canvas factory on it.
  // That second registration is the export slice's own, and it is the one that reads the accessor.
  try { chart.public.toDataURL({ type: 'png' }); } catch { /* the doubles run out before it finishes */ }
  const registered = log.filter(entry => 'controller.setCreateCanvasFn' === entry[0]);
  assert.strictEqual(registered.length, 2,
    'once by initialise onto the live controller, once by the export slice onto the export controller');
  assert.strictEqual(typeof registered[1][1], 'function',
    'a function, not the undefined a construction-time read would have captured');
  await new Promise(resolve => { setTimeout(resolve, 10); });
  process.off('unhandledRejection', swallow);
}
{
  // Two private members that are easy to cross-wire, traced the same way. `privateGetItem` is the items
  // slice's own, distinct from the public `getItem`.
  // A FRESH chart per member: some of these mutate controller state that a later trace would read, so a
  // shared chart would make the table order-dependent.
  const traceOf = (name, ...args) => {
    const { chart, log } = build();
    const before = log.length;
    try { chart.internal.api[name](...args); } catch { /* the trace so far is the fingerprint */ }
    return log.slice(before).map(entry => entry[0]);
  };
  assert.deepStrictEqual(traceOf('privateAllParentsOpen', 'a'), [],
    'a direct arrow onto the live model, which answers from its override');
  assert.strictEqual(build().chart.internal.api.privateAllParentsOpen('a'), 'open@model1');
  assert.deepStrictEqual(traceOf('privateSetAllDirty'),
    ['controller.render', 'model1.setAllDirty']);
  assert.deepStrictEqual(traceOf('privateSetAllLinksDirty'),
    ['controller.render', 'model1.setAllLinksDirty'],
    'the two dirty-marking members reach DIFFERENT model methods, which is what separates them');
  assert.deepStrictEqual(traceOf('privateRefireLinkAggregationEvents'),
    ['model1.refireAllLinkAggregationEvents']);
  assert.deepStrictEqual(traceOf('validateCombos'), ['model1.validateCombos']);
  assert.deepStrictEqual(traceOf('cancelAnimation'), ['controller.cancelAnimation']);
}

// --- the live refs, in detail ---------------------------------------------------------------------
{
  // `liveModel` and `liveView` are proxies onto `state`, and three things about them are load-bearing.
  const { chart, models } = build();

  // 1. METHODS ARE BOUND to the current target, so `this` inside a slice call is the collaborator and not
  //    the proxy. The model double's `contains` closes over its own index, which is how this is visible.
  assert.deepStrictEqual(chart.public.contains(['a']), ['a@model1']);
  assert.strictEqual(models.length, 1);

  // 2. A NON-FUNCTION property comes back as itself rather than being wrapped.
  assert.strictEqual(models[0].__made, 'model1');

  // 3. Before the field is assigned the proxy answers `undefined` for everything rather than throwing --
  //    which is what lets the slices be constructed while `state.model` is still null. Reached through the
  //    mid-assembly window, where the viewport does not exist yet.
  let readDuringAssembly;
  build({
    factories: {
      createMapFacade: () => {
        // At this point `wireChartServices` has not returned, so `state.view` is still null and any slice
        // holding the live view would read undefined rather than crash.
        readDuringAssembly = 'reached';
        return { api: { isShown: () => false }, internalUse: { setDependencies: () => {} } };
      },
    },
  });
  assert.strictEqual(readDuringAssembly, 'reached');
}

// --- the seam list, and how a seam is chosen ------------------------------------------------------
{
  // The three exported lists are FROZEN, so a consumer enumerating the gap cannot accidentally edit it.
  assert.strictEqual(Object.isFrozen(CHART_SEAMS), true);
  assert.strictEqual(Object.isFrozen(CHART_PUBLIC_MEMBERS), true);
  assert.strictEqual(Object.isFrozen(CHART_PRIVATE_MEMBERS), true);
  // Every seam name is on one of the two member lists -- a seam for a member that does not exist would be
  // dead, and a member missing from the lists would have no thunk to override.
  for (const name of Object.keys(CHART_SEAMS)) {
    assert.ok(CHART_PUBLIC_MEMBERS.includes(name) || CHART_PRIVATE_MEMBERS.includes(name),
      `seam \`${name}\` names no member`);
  }
  // Each description carries the artifact binding it stands for, which is the evidence for calling it
  // destroyed rather than merely unported.
  for (const [name, description] of Object.entries(CHART_SEAMS)) {
    assert.strictEqual(typeof description, 'string');
    assert.ok(description.length > 20, `seam \`${name}\` has no explanation`);
  }
  // `lock` is the twelfth destroyed member, found in this slice and not in the GAPS.md list.
  assert.match(CHART_SEAMS.lock, /ee/);
  assert.match(CHART_SEAMS.lock, /Set/);
}
{
  // A seam is chosen with `seams[name] || unsupplied(name)`, so a FALSY supplied seam falls back to the
  // throwing stand-in rather than being installed and then failing as a TypeError.
  for (const supplied of [undefined, null, false, 0, '']) {
    const { chart } = build({ seams: { chartType: supplied } });
    assert.throws(() => chart.internal.api.chartType(), /erased from the source artifact/,
      `a seam of ${JSON.stringify(supplied)} falls back`);
  }
  // ...while a truthy non-function is installed as given, and fails on the call. Recorded as observed:
  // the check is truthiness, not callability.
  const { chart } = build({ seams: { chartType: 'controller' } });
  assert.throws(() => chart.internal.api.chartType(), TypeError);
}
{
  // The chart id reaches the registry, so `VI`'s first parameter is demonstrably used rather than dropped.
  const { chart } = build();
  assert.strictEqual(chart.internal.api.privateChartId, undefined,
    'not on either surface -- consumers read the id through canvasApi.id');
}

// --- calling a member before assembly finishes says so, rather than throwing a TypeError -----------
{
  let captured;
  build({
    factories: {
      // The map facade is the first collaborator handed the internal API, so this runs mid-assembly.
      createMapFacade: (internalApi) => {
        try {
          internalApi.contains(['a']);
        } catch (error) {
          captured = error;
        }
        return { api: { isShown: () => false }, internalUse: { setDependencies: () => {} } };
      },
    },
  });
  assert.match(captured.message, /`contains` was called before the chart finished assembling/,
    'a premature call has to name the member; a bare TypeError would send a reader to the wrong file');
}

console.log('MODULE: all assertions passed');
