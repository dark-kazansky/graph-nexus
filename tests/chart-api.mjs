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
} from '../src/chartApi.js';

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
    const viewport = recorder(`viewport${which}`, log, {
      __made: `viewport${which}`,
      worldToViewX: (x) => x + 1000 * which,
      worldToViewY: (y) => y + 2000 * which,
      cancelScrollAnimation: () => {},
      getZoomLimits: () => ({ min: 0.1, max: 10 }),
      fromOldSettings: () => {},
    });
    viewports.push(viewport);
    log.push(['createViewport', ...args]);
    return viewport;
  };

  const models = [];
  const createModel = (...args) => {
    const which = models.length + 1;
    const model = recorder(`model${which}`, log, {
      __made: `model${which}`,
      contains: (ids) => ids.map((id) => `${id}@model${which}`),
      allParentsOpen: () => `open@model${which}`,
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
    createDrawScheduler: () => ({
      allowDraw: () => 'REAL_ALLOW_DRAW',
      redraw: () => 'REAL_REDRAW',
      update: () => 'REAL_UPDATE',
    }),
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
      return true;
    }, `\`${name}\` must throw rather than silently do nothing`);
  }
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
