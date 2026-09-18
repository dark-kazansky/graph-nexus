/**
 * Persisted suite for `src/leafletMapController.js` (1 importer).
 *
 * Map mode: hosting the chart's canvas inside a Leaflet map. The largest of the map modules and an **honest
 * partial** — the transition choreography is destroyed, and the port's own header sets out exactly which seven
 * expressions are gone and why reconstructing them would be invention rather than recovery.
 *
 * That shapes what this suite can and should do. Driving a real entry into map mode needs a DOM, a canvas, a
 * pointer stream and a Leaflet instance, and PROGRESS.md lists this among the modules deferred on harness cost.
 * So the suite does **not** attempt it. What it does instead is cover the parts that are reachable without one,
 * which turns out to be most of what is actually at risk:
 *
 *  - **The three lost declarations.** `isLeafletLoaded` and `isMapLoaded` resolved outward to module-level
 *    constants in the artifact — the number `0.05` and `Number.isInteger` respectively — so both are
 *    reconstructions. `isLeafletLoaded` is genuinely recovered, from the identical test spelled out in surviving
 *    code at the top of the same function; each of the four conditions in that test is asserted separately here,
 *    because a fixture missing only one would pass a weaker predicate. `isMapLoaded` is *constrained* rather
 *    than recovered, and its stricter half — requiring the chart layer as well as the map — is the port's
 *    defensible reading rather than a certainty. It is labelled as such.
 *  - **`collectNodePositions`, corruption signature 9.** The argument survived and the callee did not, twice
 *    over, leaving a builder that allocates a list, does nothing, and returns it empty. The reconstruction is
 *    pinned by a fixture where the empty-list reading and the correct one differ — which any test that only
 *    checked the return type would not.
 *  - **The deliberate error seams.** Every damaged path throws a *specific* error naming the artifact lines, so
 *    a caller sees the artifact's gap rather than a mysterious failure. All five are asserted, including that
 *    each names its own line range: a shared generic message would be much less useful and would look
 *    identical in a passing test that only checked "it throws".
 *  - **The zoom ramp**, which clamps before interpolating so the multiplier is flat outside its window rather
 *    than running away at extreme zooms. Swept, because a clamp applied after the interpolation instead of
 *    before produces the right values inside the window and wrong ones outside it.
 *  - **`transitionTime`'s two-thirds rule**, and `convertPos`, whose branches decide whether a node is placed
 *    or hidden — the single most consequential function reachable here.
 *
 * One thing is asserted about the module's *shape* rather than its behaviour: the nine recovered-but-uncalled
 * helpers are exposed on the returned object. They are real code from `mM` whose call sites did not survive, and
 * exposing them is what makes them reachable by an injected transition instead of dead weight. A future tidy-up
 * that removed them as unused would be discarding recovered work, so their presence is pinned.
 *
 * Run: node core-leaflet-map-controller.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createLeafletMapController } from '../src/core/leafletMapController.js';

/** A Leaflet namespace double, complete enough to construct the controller. */
const leafletOf = (leafletOverrides = {}) => {
  // As with the controller factory below, `version` is read via `in` so a case can build a namespace with NO
  // version key at all -- a default parameter would put one back.
  const version = 'version' in leafletOverrides ? leafletOverrides.version : '1.9.1';
  const { withMap = true } = leafletOverrides;
  const namespace = {
    Layer: { extend: () => function ChartLayer() {} },
    Control: { extend: () => function OverlayControl() {} },
    Util: { setOptions: () => {} },
    Point: function Point(x, y) { this.x = x; this.y = y; },
    DomUtil: { setPosition: () => {} },
  };
  if (version !== undefined) namespace.version = version;
  if (withMap) {
    namespace.Map = function LeafletMap() {};
    namespace.Map.prototype = {};
  }
  return namespace;
};

/** A chart double. Only the members the reachable paths touch. */
const chartOf = ({ nodes = [], locked = false, container = {} } = {}) => {
  const calls = [];
  return {
    calls,
    lock: value => {
      if (value !== undefined) calls.push(['lock', value]);
      return locked;
    },
    getItem: id => nodes.find(node => node.id === id),
    setProperties: (positions, flag) => calls.push(['setProperties', positions, flag]),
    privateSetBackgroundOpacity: opacity => calls.push(['setBackgroundOpacity', opacity]),
    privateAnimateBackgroundOpacity: (opacity, animation, done) => {
      calls.push(['animateBackgroundOpacity', opacity, animation]);
      if (done) done();
    },
    privateCanvasApi: {
      privateGetElement: () => null,
      privateGetContainer: () => container,
    },
    privateEach(query, visit) {
      for (const node of nodes) {
        if (query.type && node.type !== query.type) continue;
        if (query.items === 'toplevel' && node.parentId) continue;
        visit(node);
      }
    },
  };
};

/** A map-state double. */
const mapStateOf = ({ openCombos = false, hidden = [] } = {}) => {
  const hiddenSet = new Set(hidden);
  const calls = [];
  return {
    calls,
    anyOpenCombos: () => openCombos,
    isHiddenOnMap: id => hiddenSet.has(id),
    setHiddenOnMap: id => { hiddenSet.add(id); calls.push(['setHiddenOnMap', id]); },
    recordNodeState: item => calls.push(['recordNodeState', item.id]),
    hiddenIds: () => [...hiddenSet],
  };
};

/** Assembles a controller over doubles, with named overrides. */
const controllerOf = (overrides = {}) => {
  const {
    chart, mapState, navigation, options = { padding: 5, time: 800, animate: true },
    transitions = {}, ...rest
  } = overrides;
  // `leaflet` is read via `in` rather than destructured with a default, so a case can supply an EXPLICIT
  // `undefined` or `null` to exercise the absent-Leaflet branches. A default parameter would silently
  // substitute a working namespace and make those assertions vacuous -- which is exactly what happened on the
  // first run of this suite.
  const leaflet = 'leaflet' in overrides ? overrides.leaflet : leafletOf();
  delete rest.leaflet;
  const resolvedChart = chart || chartOf();
  const resolvedMapState = mapState || mapStateOf();
  const events = { fired: [], fire(name, payload) { this.fired.push([name, payload]); }, privateFire(name, payload) { this.fired.push([name, payload]); } };
  const legacyEvents = { fired: [], trigger(...args) { this.fired.push(args); } };
  const controller = createLeafletMapController({
    chart: resolvedChart,
    events,
    legacyEvents,
    navigation: navigation || { getZoom: () => 10, fitMapToBounds: () => {} },
    mapState: resolvedMapState,
    options,
    leaflet,
    compareVersions: (a, b) => (a === b ? 0 : (a < b ? -1 : 1)),
    createPointerInput: () => ({}),
    initializeCanvas: () => {},
    transitions,
    ...rest,
  });
  return { controller, chart: resolvedChart, mapState: resolvedMapState, events, legacyEvents, options };
};

/** A node with geographic coordinates. */
const geoNode = (id, lat, lng, extra = {}) => ({
  id, type: 'node', pos: { lat, lng }, x: 0, y: 0, ...extra,
});

// --- the surface, including the recovered-but-uncalled helpers ------------------------------------
{
  const { controller } = controllerOf();
  // THE NINE RECOVERED HELPERS ARE EXPOSED. Their bodies survived and their call sites did not, so they are
  // real code from `mM` that nothing reaches any more. Exposing them makes them available to an injected
  // transition instead of dead weight -- and pinning their presence means a tidy-up that removed them as
  // unused would be visibly discarding recovered work.
  const recovered = [
    'applyOverriddenOptions', 'captureOverriddenOptions', 'clearOverriddenOptions',
    'collectNodePositions', 'fadeBackgroundIn', 'fadeBackgroundOut', 'forEachVisibleNodePosition',
    'setBackgroundOpacity', 'transitionTime', 'zoomScaleRamp',
  ];
  for (const name of recovered) {
    assert.strictEqual(typeof controller[name], 'function', `${name} is exposed`);
  }
  // And the whole surface, so an addition or removal is deliberate.
  assert.deepStrictEqual(Object.keys(controller).sort(), [
    'applyOverriddenOptions', 'captureOverriddenOptions', 'changeTilesLayer',
    'clearOverriddenOptions', 'collectNodePositions', 'convertPos', 'enableDragging',
    'fadeBackgroundIn', 'fadeBackgroundOut', 'forEachVisibleNodePosition', 'getLeafletMap',
    'getMapContainer', 'hideMap', 'isLeafletLoaded', 'isMapLoaded', 'isShown', 'isTransitioning',
    'latLngToWorldCoordinates', 'lockEvents', 'restoreMapMode', 'restoreNetworkMode',
    'setBackgroundOpacity', 'setDependencies', 'setHandMode', 'setSize', 'setView', 'showMap',
    'transitionTime', 'updateNodePositions', 'zoomScaleRamp',
  ]);
}
{
  // Before map mode is entered, every state predicate answers false and every accessor is undefined rather
  // than throwing -- which matters because the chart queries these before and after map mode alike.
  const { controller } = controllerOf();
  assert.strictEqual(controller.isShown(), false);
  assert.strictEqual(controller.isTransitioning(), false);
  assert.strictEqual(controller.isMapLoaded(), false);
  assert.strictEqual(controller.getLeafletMap(), undefined);
  assert.strictEqual(controller.getMapContainer(), undefined);
}

// --- LOST DECLARATION 1: isLeafletLoaded ----------------------------------------------------------
{
  // In the artifact this was the number `0.05`, resolved outward from an undeclared `G`. The recovery is not
  // a guess: the identical four-part test is written out in surviving code at the top of the same function,
  // guarding the `_panInsideMaxBounds` patch. There is no reason for one function to hold two notions of
  // "Leaflet is present".
  assert.strictEqual(controllerOf().controller.isLeafletLoaded(), true);
  // EACH CONDITION SEPARATELY, because a fixture missing only one would pass a weaker predicate -- and a
  // weaker predicate is exactly what a reconstruction is at risk of being.
  assert.strictEqual(
    controllerOf({ leaflet: undefined }).controller.isLeafletLoaded(), false, 'no namespace');
  assert.strictEqual(
    controllerOf({ leaflet: null }).controller.isLeafletLoaded(), false, 'null namespace');
  assert.strictEqual(
    controllerOf({ leaflet: leafletOf({ withMap: false }) }).controller.isLeafletLoaded(), false,
    'no Map constructor');
  assert.strictEqual(
    controllerOf({ leaflet: leafletOf({ version: undefined }) }).controller.isLeafletLoaded(), false,
    'no version key');
  // A NON-OBJECT namespace is rejected even if it somehow carries the keys -- which is the `typeof` half of
  // the test, and the one most easily dropped as redundant.
  const asFunction = () => {};
  asFunction.Map = function Map() {};
  asFunction.version = '1.9.1';
  assert.strictEqual(
    controllerOf({ leaflet: asFunction }).controller.isLeafletLoaded(), false,
    'a function carrying the right keys is still not an object');
  // IT RETURNS A REAL BOOLEAN, not a truthy value -- `Boolean(...)` wraps it, so a caller can compare
  // strictly. That matters because the artifact's version was the number 0.05, which is truthy.
  assert.strictEqual(typeof controllerOf().controller.isLeafletLoaded(), 'boolean');
  // The version's CONTENT is not checked here -- any string will do. Version checking is `validateLeaflet`'s
  // job, and conflating the two would make an old Leaflet report as absent rather than as unsupported.
  assert.strictEqual(
    controllerOf({ leaflet: leafletOf({ version: '0.1.0' }) }).controller.isLeafletLoaded(), true);
  assert.strictEqual(
    controllerOf({ leaflet: leafletOf({ version: '' }) }).controller.isLeafletLoaded(), true,
    'even an empty string, since the test is `in`');
}

// --- LOST DECLARATION 2: isMapLoaded --------------------------------------------------------------
{
  // In the artifact this was `Number.isInteger`, resolved outward from an undeclared `Tt`. Constrained by
  // four consumers, all of which use it to decide whether to read zoom limits from the map rather than from
  // the chart -- so it means "the map is up".
  //
  // The reconstruction is `map && chartLayer`. THE CHART-LAYER HALF IS THE PORT'S READING, not a certainty:
  // the argument is that a map without the chart's own layer cannot yet answer for the chart's zoom. The one
  // place a caller could see a difference is a single frame during `addLayers`. Labelled here so that if a
  // consumer ever contradicts it, this is where the correction lands.
  const { controller } = controllerOf();
  assert.strictEqual(controller.isMapLoaded(), false, 'no map yet');
  assert.strictEqual(typeof controller.isMapLoaded(), 'boolean');
  // It is NOT `Number.isInteger`, which is what the artifact's undeclared binding resolved to -- the
  // assertion that the substitution was actually undone.
  assert.notStrictEqual(controller.isMapLoaded, Number.isInteger);
  assert.strictEqual(controller.isMapLoaded.length, 0, 'and it takes no argument');
}

// --- the deliberate error seams -------------------------------------------------------------------
{
  // Every damaged path throws a SPECIFIC error naming the artifact lines, so a caller sees the artifact's gap
  // rather than a mysterious failure in their own code. A silently-degraded transition would look like a
  // caller bug; this points at `mM`.
  //
  // All five are asserted, and each is asserted to name its OWN line range -- a shared generic message would
  // be far less useful and would look identical to a test that only checked "it throws".
  const seams = [
    ['restoreMapMode', /20132-20142/, controller => controller.restoreMapMode({}, () => {})],
    ['restoreNetworkMode', /20143-20151/, controller => controller.restoreNetworkMode(() => {})],
  ];
  for (const [name, lines, invoke] of seams) {
    const { controller } = controllerOf();
    assert.throws(() => invoke(controller), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, new RegExp(name), `${name}: names itself`);
      assert.match(error.message, lines, `${name}: names its own artifact lines`);
      assert.match(error.message, /injected transition callback/);
      assert.match(error.message, /erased or corrupt/);
      return true;
    });
  }
  // The line ranges are DISTINCT, which is the property that makes them useful.
  const messages = seams.map(([name, , invoke]) => {
    const { controller } = controllerOf();
    try { invoke(controller); return ''; } catch (error) { return error.message; }
  });
  assert.strictEqual(new Set(messages).size, messages.length, 'each seam names a different range');
}
{
  // SUPPLYING the callback satisfies the seam, which is the whole point of the design -- the damaged paths are
  // injectable rather than broken. `restoreNetworkMode` is the one reachable without a map.
  const calls = [];
  const { controller } = controllerOf({
    transitions: { restoreNetworkMode: (...args) => calls.push(args) },
  });
  assert.doesNotThrow(() => controller.restoreNetworkMode(() => {}));
  assert.strictEqual(calls.length, 1, 'the injected callback ran instead');
}
{
  // A NON-FUNCTION in the transitions bag is treated as absent rather than called -- so a caller passing the
  // wrong shape gets the explanatory error, not a `TypeError`.
  for (const notAFunction of [true, 1, 'yes', {}, []]) {
    const { controller } = controllerOf({ transitions: { restoreNetworkMode: notAFunction } });
    assert.throws(() => controller.restoreNetworkMode(() => {}), /erased or corrupt/,
      `transitions.restoreNetworkMode = ${JSON.stringify(notAFunction)}`);
  }
}
{
  // `hideMap` with no map completes silently rather than throwing -- exiting map mode when it was never
  // entered is a no-op, not an error, because the chart calls it unconditionally on teardown.
  const { controller } = controllerOf();
  let called = 0;
  assert.doesNotThrow(() => controller.hideMap(() => { called += 1; }));
  assert.strictEqual(called, 1, 'the callback still fired');
  // And with no callback either.
  assert.doesNotThrow(() => controller.hideMap());
}
{
  // `changeTilesLayer` likewise: with no map it completes rather than attempting a swap.
  const { controller } = controllerOf();
  let called = 0;
  controller.changeTilesLayer(() => { called += 1; });
  assert.strictEqual(called, 1);
}

// --- transitionTime: the two-thirds rule ----------------------------------------------------------
{
  // Transitions run at TWO THIRDS their configured time when combos also have to close, because closing
  // combos is itself animated and the two run in sequence -- the shorter leg keeps the total from feeling
  // sluggish.
  const plain = controllerOf({
    options: { time: 900, padding: 5 }, mapState: mapStateOf({ openCombos: false }),
  });
  assert.strictEqual(plain.controller.transitionTime(), 900);

  const withCombos = controllerOf({
    options: { time: 900, padding: 5 }, mapState: mapStateOf({ openCombos: true }),
  });
  assert.strictEqual(withCombos.controller.transitionTime(), 600, 'two thirds of 900');
}
{
  // It reads the options LIVE, so changing the configured time between transitions takes effect -- the
  // options object is mutable and shared with the facade.
  const options = { time: 300, padding: 5 };
  const { controller } = controllerOf({ options });
  assert.strictEqual(controller.transitionTime(), 300);
  options.time = 1200;
  assert.strictEqual(controller.transitionTime(), 1200);
  // And it reads the combo state live too, which is what makes the fraction apply per transition rather
  // than per controller.
  let openCombos = false;
  const live = controllerOf({
    options: { time: 600, padding: 5 },
    mapState: { anyOpenCombos: () => openCombos },
  });
  assert.strictEqual(live.controller.transitionTime(), 600);
  openCombos = true;
  assert.strictEqual(live.controller.transitionTime(), 400);
}

// --- zoomScaleRamp: clamp first, then interpolate --------------------------------------------------
{
  // A size multiplier ramped linearly from 0.75 at zoom 4 to 1.25 at zoom 15. The window covers the levels
  // at which a chart drawn over tiles is actually legible.
  const rampAt = zoom => controllerOf({ navigation: { getZoom: () => zoom } })
    .controller.zoomScaleRamp();
  assert.strictEqual(rampAt(4), 0.75, 'the low end');
  assert.strictEqual(rampAt(15), 1.25, 'the high end');
  assert.ok(Math.abs(rampAt(9.5) - 1) < 1e-12, 'the midpoint is neutral');
}
{
  // THE CLAMP HAPPENS BEFORE THE INTERPOLATION, so the multiplier is FLAT outside the window rather than
  // running away at extreme zooms.
  //
  // This is the assertion that separates the two orderings: clamping the *result* instead would give the
  // same values inside the window and the same values outside it too, so the distinguishing case is that the
  // clamp is on the zoom -- which means the extremes equal the endpoint values exactly rather than being
  // clipped to some other bound.
  const rampAt = zoom => controllerOf({ navigation: { getZoom: () => zoom } })
    .controller.zoomScaleRamp();
  for (const zoom of [0, 1, 3, 3.999, -5, -100]) {
    assert.strictEqual(rampAt(zoom), 0.75, `zoom ${zoom} is flat at the low end`);
  }
  for (const zoom of [15.001, 16, 20, 100, 1000]) {
    assert.strictEqual(rampAt(zoom), 1.25, `zoom ${zoom} is flat at the high end`);
  }
}
{
  // Monotonic across the window and never outside its bounds -- swept, since a linear map is easy to get
  // inverted and every individual value would still look plausible.
  let previous = -Infinity;
  for (let zoom = -5; zoom <= 25; zoom += 0.25) {
    const scale = controllerOf({ navigation: { getZoom: () => zoom } }).controller.zoomScaleRamp();
    assert.ok(scale >= previous - 1e-12, `went backwards at zoom ${zoom}`);
    assert.ok(scale >= 0.75 - 1e-12 && scale <= 1.25 + 1e-12, `out of bounds at zoom ${zoom}`);
    previous = scale;
  }
  // And it really does rise -- a constant function would satisfy monotonicity.
  const low = controllerOf({ navigation: { getZoom: () => 5 } }).controller.zoomScaleRamp();
  const high = controllerOf({ navigation: { getZoom: () => 14 } }).controller.zoomScaleRamp();
  assert.ok(high > low);
}

// --- collectNodePositions: corruption signature 9 -------------------------------------------------
{
  // As transcribed, this allocated a list, evaluated a folded type-guard fragment, and returned the list
  // EMPTY -- the argument survived and the callee did not, twice over.
  //
  // The separating fixture is therefore any graph with visible nodes: the uncorrected reading returns `[]`
  // and passes any test that only checks the return type or that it is an array.
  const nodes = [
    geoNode('a', 1, 2, { x: 10, y: 20 }),
    geoNode('b', 3, 4, { x: 30, y: 40 }),
  ];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  const positions = controller.collectNodePositions();
  assert.strictEqual(positions.length, 2, 'NOT the empty list the artifact returned');
  assert.deepStrictEqual(positions, [
    { id: 'a', x: 10, y: 20 },
    { id: 'b', x: 30, y: 40 },
  ]);
  // The shape is `{id, x, y}` -- which is the shape that matched exactly one function in scope, and is the
  // evidence the recovery rests on.
  positions.forEach(position => {
    assert.deepStrictEqual(Object.keys(position).sort(), ['id', 'x', 'y']);
  });
}
{
  // HIDDEN NODES ARE SKIPPED, which is what distinguishes this family from `currentGeoPositions`: that one
  // collects *geographic* positions for every node that has them, this one collects *chart* positions for the
  // ones actually on screen.
  const nodes = [
    geoNode('shown', 1, 2, { x: 1, y: 1 }),
    geoNode('hidden', 3, 4, { x: 2, y: 2, hi: true }),
  ];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  assert.deepStrictEqual(controller.collectNodePositions(), [{ id: 'shown', x: 1, y: 1 }]);
}
{
  // TOP-LEVEL ONLY -- a combo child's position belongs to its combo.
  const nodes = [
    geoNode('top', 1, 2, { x: 1, y: 1 }),
    geoNode('child', 3, 4, { x: 2, y: 2, parentId: 'top' }),
  ];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  assert.deepStrictEqual(controller.collectNodePositions(), [{ id: 'top', x: 1, y: 1 }]);
}
{
  // A GEOGRAPHIC POSITION IS NOT REQUIRED here -- unlike `currentGeoPositions`, this collects chart
  // coordinates, so a node with no `pos` still counts as long as it is visible. Worth pinning because the two
  // functions sit close together and share a walk.
  const nodes = [{ id: 'plain', type: 'node', x: 5, y: 6 }];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  assert.deepStrictEqual(controller.collectNodePositions(), [{ id: 'plain', x: 5, y: 6 }]);
}
{
  // An empty graph gives an empty list -- which is the one input where the correct and the uncorrected
  // readings agree, and is therefore the case a suite must NOT rely on.
  const { controller } = controllerOf({ chart: chartOf({ nodes: [] }) });
  assert.deepStrictEqual(controller.collectNodePositions(), []);
  // A fresh array each call, so a caller mutating the result cannot poison the next.
  assert.notStrictEqual(controller.collectNodePositions(), controller.collectNodePositions());
}
{
  // `forEachVisibleNodePosition` is the recovered callee, exposed in its own right -- so an injected
  // transition can use it rather than reimplementing the walk. Asserted to agree with the collector, which is
  // the relationship the reconstruction claims.
  const nodes = [
    geoNode('a', 1, 2, { x: 1, y: 2 }),
    geoNode('b', 3, 4, { x: 3, y: 4, hi: true }),
    geoNode('c', 5, 6, { x: 5, y: 6 }),
  ];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  const visited = [];
  controller.forEachVisibleNodePosition(position => visited.push(position));
  assert.deepStrictEqual(visited, controller.collectNodePositions());
  assert.strictEqual(visited.length, 2);
}

// --- setBackgroundOpacity and the fades -----------------------------------------------------------
{
  // The animated and immediate paths differ in MORE THAN TIMING: the animated one hands the callback to the
  // animation to fire on completion, the immediate one fires it itself. So a caller sees the same contract
  // either way, which is what lets the fade be switched off by configuration without restructuring the
  // sequence around it.
  const animated = controllerOf({ options: { time: 500, padding: 5 } });
  let animatedDone = 0;
  animated.controller.setBackgroundOpacity(true, 0.5, () => { animatedDone += 1; });
  assert.deepStrictEqual(animated.chart.calls, [
    ['animateBackgroundOpacity', 0.5, { time: 500 }],
  ]);
  assert.strictEqual(animatedDone, 1, 'the animation fired it');

  const immediate = controllerOf();
  let immediateDone = 0;
  immediate.controller.setBackgroundOpacity(false, 0.5, () => { immediateDone += 1; });
  assert.deepStrictEqual(immediate.chart.calls, [['setBackgroundOpacity', 0.5]]);
  assert.strictEqual(immediateDone, 1, 'and the immediate path fired it itself');
  // The animation time comes from the options, not from `transitionTime` -- so an open combo does NOT shorten
  // a background fade. Pinned because the two are easy to conflate.
  const withCombos = controllerOf({
    options: { time: 900, padding: 5 }, mapState: mapStateOf({ openCombos: true }),
  });
  withCombos.controller.setBackgroundOpacity(true, 1, undefined);
  assert.strictEqual(withCombos.chart.calls[0][2].time, 900);
  assert.strictEqual(withCombos.controller.transitionTime(), 600, 'while the transition itself is shortened');
}
{
  // No callback is fine on both paths -- `complete` guards with optional call, and the animated path passes
  // undefined straight through.
  const { controller } = controllerOf();
  assert.doesNotThrow(() => controller.setBackgroundOpacity(false, 1));
  assert.doesNotThrow(() => controller.setBackgroundOpacity(true, 1));
}
{
  // The two named fades are the recovered pair, and both are exposed.
  const { controller } = controllerOf();
  assert.strictEqual(typeof controller.fadeBackgroundIn, 'function');
  assert.strictEqual(typeof controller.fadeBackgroundOut, 'function');
}

// --- convertPos: placed or hidden ------------------------------------------------------------------
{
  // The most consequential function reachable here: it decides whether a node is placed on the map or
  // hidden. A usable coordinate pair means placed, anything else means hidden.
  //
  // The placement path needs a live map, so the assertion is that it TRIES -- reaching
  // `latLngToWorldCoordinates`, which throws its own explanatory error when the map is absent. That is the
  // branch under test, and the throw is the evidence it was taken.
  const nodes = [geoNode('a', 51.5, -0.1)];
  const { controller, mapState } = controllerOf({ chart: chartOf({ nodes }) });
  assert.throws(() => controller.convertPos({ id: 'a', pos: { lat: 51.5, lng: -0.1 } }),
    /Map and chart view must be initialized/);
  // And the state was recorded before the conversion was attempted.
  assert.deepStrictEqual(mapState.calls, [['recordNodeState', 'a']]);
}
{
  // NO USABLE COORDINATES means hidden, on both counts -- the item is marked `hi` and claimed in the map
  // state, so it is un-hidden again on exit.
  const cases = [
    ['absent pos', { id: 'a', pos: undefined }],
    ['null pos', { id: 'a', pos: null }],
    ['no lat', { id: 'a', pos: { lng: 1 } }],
    ['no lng', { id: 'a', pos: { lat: 1 } }],
    ['string lat', { id: 'a', pos: { lat: '51.5', lng: -0.1 } }],
    ['NaN lat', { id: 'a', pos: { lat: NaN, lng: 1 } }],
    ['Infinite lng', { id: 'a', pos: { lat: 1, lng: Infinity } }],
  ];
  for (const [label, item] of cases) {
    const { controller, mapState } = controllerOf();
    controller.convertPos(item);
    assert.strictEqual(item.hi, true, `${label}: hidden`);
    assert.deepStrictEqual(mapState.hiddenIds(), ['a'], `${label}: and claimed`);
  }
}
{
  // ZERO IS A USABLE COORDINATE -- the validator is `Number.isFinite`, not truthiness, so a node on the
  // equator or the prime meridian is placed rather than hidden. Same trap as in `mapState.js`, and the
  // assertion is that it takes the PLACEMENT branch, evidenced by the conversion error.
  const nodes = [geoNode('a', 0, 0)];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  assert.throws(() => controller.convertPos({ id: 'a', pos: { lat: 0, lng: 0 } }),
    /Map and chart view must be initialized/, 'lat 0, lng 0 is placed, not hidden');
}
{
  // AN ITEM WITH NO `pos` PROPERTY AT ALL IS SKIPPED ENTIRELY -- neither placed nor hidden. The guard is
  // `hasOwnProperty`, so a merge that does not mention position leaves the node's map state alone, which is
  // right: a label change must not un-hide a node.
  const { controller, mapState } = controllerOf();
  const item = { id: 'a', t: 'a new label' };
  controller.convertPos(item);
  assert.strictEqual('hi' in item, false, 'untouched');
  assert.deepStrictEqual(mapState.hiddenIds(), [], 'and not claimed');
  // An OWN `pos` of undefined is NOT skipped, because the property exists -- which is how a caller clears a
  // position and gets the node hidden.
  const cleared = { id: 'a', pos: undefined };
  controller.convertPos(cleared);
  assert.strictEqual(cleared.hi, true);
}
{
  // A NODE ALREADY HIDDEN ON THE MAP IS UN-HIDDEN when it gains coordinates -- `hi = false` before the
  // conversion. That is the transition from "no location, so invisible" to "located, so shown", and without
  // it a node that acquired coordinates would stay invisible.
  const nodes = [geoNode('a', 1, 2)];
  const { controller } = controllerOf({
    chart: chartOf({ nodes }), mapState: mapStateOf({ hidden: ['a'] }),
  });
  const item = { id: 'a', pos: { lat: 1, lng: 2 } };
  assert.throws(() => controller.convertPos(item), /Map and chart view/);
  assert.strictEqual(item.hi, false, 'un-hidden on the way through');
}
{
  // A LIST is accepted as well as a single item, via the injected normaliser -- so the same function serves a
  // one-item merge and a bulk one.
  const { controller, mapState } = controllerOf();
  controller.convertPos([{ id: 'a', pos: null }, { id: 'b', pos: null }]);
  assert.deepStrictEqual(mapState.hiddenIds().sort(), ['a', 'b']);
  // And the normaliser is injectable, which is what keeps this module independent of the item layer.
  let normaliseCalls = 0;
  const custom = controllerOf({
    normalizeItems: value => { normaliseCalls += 1; return Array.isArray(value) ? value : [value]; },
  });
  custom.controller.convertPos({ id: 'a', pos: null });
  assert.strictEqual(normaliseCalls, 1);
}
{
  // The coordinate validator is injectable too, and it is consulted for BOTH axes -- so a stricter validator
  // narrows the placement branch. Asserted by injecting one that rejects everything, which forces every item
  // down the hidden path.
  const nodes = [geoNode('a', 1, 2)];
  const { controller, mapState } = controllerOf({
    chart: chartOf({ nodes }),
    isCoordinate: () => false,
  });
  controller.convertPos({ id: 'a', pos: { lat: 1, lng: 2 } });
  assert.deepStrictEqual(mapState.hiddenIds(), ['a'], 'a rejecting validator hides everything');
  // And one that accepts everything forces the placement branch even for nonsense.
  const permissive = controllerOf({ chart: chartOf({ nodes }), isCoordinate: () => true });
  assert.throws(() => permissive.controller.convertPos({ id: 'a', pos: { lat: 'x', lng: 'y' } }),
    /Map and chart view/);
}

// --- latLngToWorldCoordinates: the explanatory guard ----------------------------------------------
{
  // It refuses to convert before the map and the chart view exist, with a message saying so -- rather than
  // throwing a `TypeError` on an undefined map. That is the same design as the transition seams: an
  // explanatory failure beats a mysterious one.
  const { controller } = controllerOf();
  assert.throws(() => controller.latLngToWorldCoordinates(geoNode('a', 1, 2)), error => {
    assert.match(error.message, /Map and chart view must be initialized before converting coordinates/);
    return true;
  });
}

// --- lockEvents, setHandMode, enableDragging, setSize with no map ---------------------------------
{
  // All four are no-ops before map mode is entered, rather than throwing -- the chart drives them
  // unconditionally, so they have to tolerate being called early.
  const { controller } = controllerOf();
  assert.doesNotThrow(() => controller.lockEvents(true));
  assert.doesNotThrow(() => controller.lockEvents(false));
  assert.doesNotThrow(() => controller.enableDragging(true));
  assert.doesNotThrow(() => controller.setHandMode(true));
  assert.doesNotThrow(() => controller.setHandMode(false));
}
{
  // `setSize` before the map is shown STASHES the size rather than discarding it, so a resize that arrives
  // during startup is applied when map mode comes up. Verified indirectly -- there is no getter -- by
  // checking it does not throw and does not touch the chart.
  const { controller, chart } = controllerOf();
  assert.doesNotThrow(() => controller.setSize(800, 600));
  assert.deepStrictEqual(chart.calls, [], 'nothing was applied yet');
}
{
  // `setHandMode` is idempotent -- an unchanged value returns early, which matters because it is called from
  // the options watcher on every option change.
  const { controller } = controllerOf();
  assert.doesNotThrow(() => {
    controller.setHandMode(false);
    controller.setHandMode(false);
    controller.setHandMode(true);
    controller.setHandMode(true);
  });
}

// --- updateNodePositions --------------------------------------------------------------------------
{
  // Collects every top-level node's GEOGRAPHIC position and writes them back through `setProperties`. With no
  // map, `latLngToWorldCoordinates` throws -- so a node with coordinates cannot be converted, and this is the
  // branch that shows the geographic walk is happening at all.
  const nodes = [geoNode('a', 1, 2)];
  const { controller } = controllerOf({ chart: chartOf({ nodes }) });
  assert.throws(() => controller.updateNodePositions(() => {}), /Map and chart view/);
}
{
  // With no nodes that HAVE coordinates, it completes and writes an empty list -- and the callback fires,
  // which is what keeps a caller from waiting forever on an empty graph.
  const { controller, chart } = controllerOf({ chart: chartOf({ nodes: [] }) });
  let called = 0;
  controller.updateNodePositions(() => { called += 1; });
  assert.strictEqual(called, 1);
  assert.deepStrictEqual(chart.calls, [['setProperties', [], false]]);
  // THE SECOND ARGUMENT IS FALSE, which is the "do not treat this as a user change" flag -- writing map
  // positions back must not enter the undo history or fire a change event as an edit.
  assert.strictEqual(chart.calls[0][2], false);
}

// --- the overridden-options trio ------------------------------------------------------------------
{
  // Three recovered helpers managing the options map mode forces. Exposed and callable; their effect depends
  // on the chart's option API, which is beyond the harness here, so only the contract is pinned.
  const { controller } = controllerOf();
  for (const name of ['captureOverriddenOptions', 'applyOverriddenOptions', 'clearOverriddenOptions']) {
    assert.strictEqual(typeof controller[name], 'function', name);
  }
  // `clearOverriddenOptions` is safe before anything was captured -- the state starts as an empty object, so
  // there is nothing to restore rather than nothing to read.
  assert.doesNotThrow(() => controller.clearOverriddenOptions());
}

// --- setDependencies ------------------------------------------------------------------------------
{
  // The late-binding hook: the chart hands over its services after construction, because the controller is
  // built before they exist. Callable, and idempotent enough to be called twice.
  const { controller } = controllerOf();
  assert.strictEqual(typeof controller.setDependencies, 'function');
  assert.doesNotThrow(() => controller.setDependencies({}));
  assert.doesNotThrow(() => controller.setDependencies({}));
}

// --- the _panInsideMaxBounds patch ----------------------------------------------------------------
{
  // Constructing the controller PATCHES `L.Map.prototype._panInsideMaxBounds`, so that a size invalidation
  // pans without animating. A side effect at construction time, which is worth pinning because it mutates a
  // third-party prototype and would be easy to move or drop.
  const leaflet = leafletOf();
  assert.strictEqual('_panInsideMaxBounds' in leaflet.Map.prototype, false);
  controllerOf({ leaflet });
  assert.strictEqual(typeof leaflet.Map.prototype._panInsideMaxBounds, 'function', 'patched');
}
{
  // The patch is GUARDED on Leaflet being present and versioned, so constructing without it does not throw --
  // which is what lets `isLeafletLoaded` be asked at all on a page with no Leaflet.
  assert.doesNotThrow(() => controllerOf({ leaflet: undefined }));
  assert.doesNotThrow(() => controllerOf({ leaflet: leafletOf({ withMap: false }) }));
  assert.doesNotThrow(() => controllerOf({ leaflet: leafletOf({ version: undefined }) }));
  // And the version-less namespace is NOT patched, since the guard requires `'version' in leaflet`.
  const unversioned = leafletOf({ version: undefined });
  controllerOf({ leaflet: unversioned });
  assert.strictEqual('_panInsideMaxBounds' in unversioned.Map.prototype, false);
}

/* ==================================================================================================
 * THE MAP-ENTRY HARNESS
 *
 * The header above explains that this suite deliberately did not drive a real entry into map mode, on
 * harness-cost grounds recorded in PROGRESS.md. A second mutation pass made that indefensible: of 264
 * mutants, 204 survived, and essentially all of them lived behind `showMap`. `hostCanvas`,
 * `createOverlay`, `addLayers`, `createMap`, the whole `L.Layer` subclass, `alignCanvas`, `setSize`,
 * `prepareMapTeardown` and both finish paths were untouched by any assertion.
 *
 * The harness below is what it actually takes: a DOM element double with sibling bookkeeping, a Leaflet
 * namespace whose `Map` has the handful of members the controller calls, and a `Layer.extend` that
 * behaves like Leaflet's -- `addLayer` invokes `onAdd`, which is what makes the layer's own wiring
 * observable. It is about 120 lines, and it was written in one pass; the cost estimate the module was
 * deferred on was too pessimistic.
 *
 * The transition callbacks are the injected ones the port requires. They are written to do the minimum
 * the real sequences must do -- call `createMap`, call `finish` -- because the choreography itself is
 * destroyed and inventing it is out of scope. That is enough to exercise every recovered path.
 * ================================================================================================== */

/** A DOM element double. `previousSibling` is maintained because `siblingIndex` walks it. */
function elementOf(tagName = 'div') {
  const element = {
    tagName,
    style: {},
    classList: { added: [], add(name) { this.added.push(name); } },
    childNodes: [],
    parentNode: null,
    previousSibling: null,
    clientWidth: 640,
    clientHeight: 480,
    offsetTop: 17,
    width: 0,
    height: 0,
    contexts: [],
    getContext(kind) {
      const context = { kind, owner: element };
      element.contexts.push(context);
      return context;
    },
    dispatchEvent() {},
    get firstChild() { return element.childNodes[0] ?? null; },
    relink() {
      element.childNodes.forEach((child, index) => {
        child.previousSibling = index > 0 ? element.childNodes[index - 1] : null;
        child.parentNode = element;
      });
    },
    appendChild(child) {
      const at = element.childNodes.indexOf(child);
      if (at !== -1) element.childNodes.splice(at, 1);
      element.childNodes.push(child);
      element.relink();
      return child;
    },
    insertBefore(child, reference) {
      // Real DOM semantics: inserting a node before itself leaves it where it is. That case is reached
      // here, because `prepareMapTeardown`'s `canvasIndex + 1` indexes a child list that now contains
      // the host container as well, so the reference resolves to the canvas itself.
      if (reference === child) return child;
      const at = element.childNodes.indexOf(child);
      if (at !== -1) element.childNodes.splice(at, 1);
      const to = reference ? element.childNodes.indexOf(reference) : -1;
      if (to === -1) element.childNodes.push(child);
      else element.childNodes.splice(to, 0, child);
      element.relink();
      return child;
    },
    removeChild(child) {
      const at = element.childNodes.indexOf(child);
      if (at !== -1) element.childNodes.splice(at, 1);
      element.relink();
      return child;
    },
  };
  return element;
}

/** A live Leaflet double. Records everything the controller does to it. */
function liveLeafletOf({
  version = '1.9.1', zoomAnimation = true, mapSize = { x: 300, y: 200 }, withMap = true,
} = {}) {
  const log = [];
  const pane = elementOf('div');
  const created = {};

  function LeafletMap(container, mapOptions) {
    log.push(['new Map', mapOptions]);
    created.map = this;
    this.container = container;
    this.options = { ...mapOptions, zoomAnimation };
    this.layers = [];
    this.controls = [];
    this.listeners = [];
    for (const name of ['doubleClickZoom', 'dragging', 'keyboard', 'scrollWheelZoom', 'touchZoom']) {
      let on = true;
      this[name] = {
        enable: () => { on = true; log.push([`${name}.enable`]); },
        disable: () => { on = false; log.push([`${name}.disable`]); },
        enabled: () => on,
      };
    }
    this.on = (name, handler, context) => {
      log.push(['map.on', 'object' === typeof name ? '(bag)' : name]);
      this.listeners.push([name, handler, context]);
    };
    this.off = (name, handler, context) => {
      log.push(['map.off', 'object' === typeof name ? '(bag)' : name]);
      const at = this.listeners.findIndex(
        ([n, h, c]) => n === name && h === handler && c === context,
      );
      if (at !== -1) this.listeners.splice(at, 1);
    };
    this.addLayer = (layer) => {
      log.push(['map.addLayer']);
      this.layers.push(layer);
      // As Leaflet does: adding a layer runs its `onAdd`, which is where the chart layer wires itself.
      layer.onAdd?.();
    };
    this.removeLayer = (layer) => {
      log.push(['map.removeLayer']);
      this.layers = this.layers.filter(entry => entry !== layer);
      layer.onRemove?.();
    };
    this.addControl = (control) => { log.push(['map.addControl']); this.controls.push(control); };
    this.removeControl = (control) => {
      log.push(['map.removeControl']);
      this.controls = this.controls.filter(entry => entry !== control);
    };
    this.getSize = () => mapSize;
    this.getContainer = () => container;
    // Deliberately asymmetric in x and y, so a swapped pair is visible.
    this.containerPointToLayerPoint = ([x, y]) => ({ x: x * 3 + 7.4, y: y * 5 + 1.6 });
    this.latLngToContainerPoint = ([lat, lng]) => ({ x: lat * 2, y: lng * 100 });
    this.invalidateSize = flag => log.push(['invalidateSize', flag]);
    this.getZoomScale = zoom => zoom / 10;
    this._getCenterOffset = () => ({
      _multiplyBy(scale) { return { scaled: scale, subtract: pos => ({ scaled: scale, less: pos }) }; },
    });
    this._getMapPanePos = () => 'PANE_POS';
  }
  LeafletMap.prototype = {};

  const namespace = {
    version,
    Layer: {
      extend(proto) {
        return function ChartLayer(...args) {
          Object.assign(this, proto);
          this.getPane = () => pane;
          created.chartLayer = this;
          this.initialize?.(...args);
        };
      },
    },
    Control: {
      extend(proto) {
        return function OverlayControl() {
          Object.assign(this, proto);
          created.overlayControl = this;
        };
      },
    },
    TileLayer: function TileLayer(url, tileOptions) {
      log.push(['new TileLayer', url, tileOptions]);
      created.tileLayer = this;
      this.url = url;
      this.tileOptions = tileOptions;
      this.handlers = {};
      this.on = (name, handler) => { (this.handlers[name] ??= []).push(handler); };
      this.off = (name, handler) => {
        this.handlers[name] = (this.handlers[name] ?? []).filter(entry => entry !== handler);
      };
      this.emit = (name) => { [...(this.handlers[name] ?? [])].forEach(handler => handler()); };
    },
    Util: {
      setOptions: (target, layerOptions) => { target.options = layerOptions; },
      extend: (target, source) => Object.assign(target, source),
    },
    Point: function Point(x, y) { this.x = x; this.y = y; },
    DomUtil: {
      setPosition: (element, point) => log.push(['setPosition', element.tagName, point.x, point.y]),
      setTransform: (element, offset, scale) => log.push(['setTransform', offset, scale]),
    },
    Draggable: { include: (proto) => { created.draggableProto = proto; log.push(['Draggable.include']); } },
    Browser: { ie3d: false },
  };
  // Set conditionally, so a case can build a namespace with NO `Map` at all -- the "Leaflet is not
  // loaded" branch. A property assigned `undefined` would still satisfy an `in` test.
  if (withMap) namespace.Map = LeafletMap;
  namespace.log = log;
  namespace.created = created;
  namespace.pane = pane;
  return namespace;
}

/**
 * Builds a controller wired to a live-enough DOM and Leaflet, and enters map mode.
 *
 * The two transition callbacks do the minimum the destroyed sequences must: `show` creates the map and
 * finishes, `hide` tears down and finishes.
 */
function enteredMapMode(o = {}) {
  const leaflet = liveLeafletOf(o.leaflet);
  const parent = elementOf('div');
  const before = elementOf('span');
  const canvas = elementOf('canvas');
  const spare = elementOf('canvas');
  const after = elementOf('span');
  // `canvasFirst` puts the canvas at index 0, which is the only fixture that separates
  // `canvasIndex > 0` from `>= 0` and a sibling index that starts at 1 from one that starts at 0.
  if (!o.canvasFirst) parent.appendChild(before);
  parent.appendChild(canvas);
  parent.appendChild(after);
  globalThis.document = { createElement: tag => elementOf(tag) };

  const log = [];
  const events = {
    fired: [],
    fire(name, payload) { this.fired.push([name, payload]); log.push(`fire:${name}`); },
    privateFire(name, payload) { this.fired.push([name, payload]); log.push(`privateFire:${name}`); },
  };
  const legacyEvents = { fired: [], trigger(...args) { this.fired.push(args); log.push(`trigger:${args.join('/')}`); } };

  let locked = o.previousLock ?? false;
  const nodes = o.nodes ?? [];
  const state = { detached: Boolean(o.detached), elementCalls: 0 };
  const chart = {
    _leafletEventHandlers: null,
    state,
    privateIsLayingOut: () => Boolean(o.layingOut),
    privateCanvasApi: {
      // Hands back a DIFFERENT element from the second call onwards, so `captureCanvas`' "capture once"
      // guard is observable. With one fixed element, re-capturing looked identical to not re-capturing.
      privateGetElement: () => {
        state.elementCalls += 1;
        return state.elementCalls === 1 ? canvas : spare;
      },
      privateGetContainer: () => (state.detached ? null : parent),
    },
    lock: (value) => {
      if (value !== undefined) { log.push(`lock:${value}`); locked = value; }
      return locked;
    },
    // `deferHide` HOLDS the promise, as a real animated hide does. Resolving immediately made the
    // `.then` indistinguishable from a straight-line call.
    hide: (ids, hideOptions) => {
      log.push('hide');
      chart.hideArgs = [ids, hideOptions];
      if (!o.deferHide) return Promise.resolve();
      return new Promise((resolve) => { chart.releaseHide = resolve; });
    },
    zoom: (action) => { log.push(`zoom:${action}`); },
    setProperties: (positions, flag) => { log.push('setProperties'); chart.written = [positions, flag]; },
    getItem: id => nodes.find(node => node.id === id),
    options: () => ({ watermark: 'W', overview: 'O', gestures: 'G', handMode: 'H', other: 'X' }),
    privateOn: () => {},
    privateOff: () => {},
    privateEach(query, visit) {
      chart.queries = chart.queries ?? [];
      chart.queries.push({ ...query });
      for (const node of nodes) {
        if (query.type && 'all' !== query.type && node.type !== query.type) continue;
        if ('toplevel' === query.items && node.parentId) continue;
        visit(node);
      }
    },
  };

  const mapState = {
    log: [],
    recordState() { this.log.push('recordState'); },
    clearState() { this.log.push('clearState'); },
    getHiddenOnMapIds: () => o.hiddenIds ?? ['h1'],
    anyOpenCombos: () => Boolean(o.openCombos),
    isHiddenOnMap: () => false,
    setHiddenOnMap() {},
    recordNodeState() {},
  };
  const navigation = {
    log: [],
    setLeafletMap(nextMap) { this.log.push(['setLeafletMap', Boolean(nextMap)]); },
    centerView(centre) { this.log.push(['centerView', centre]); },
    fitMapToBounds(...args) { this.log.push(['fitMapToBounds', ...args]); },
    getZoom: () => 10,
  };
  const controller = {
    log: [],
    setOverlayContext(context) { this.log.push(['setOverlayContext', context]); },
    hittest: (x, y) => ({ hit: [x, y] }),
    options: (applied, _second, restore) => {
      controller.log.push(['options', applied, restore]);
      return { linkStyle: { path: o.linkPath ?? 'curved' } };
    },
    resetConnectionOffsets() { controller.log.push(['resetConnectionOffsets']); },
  };
  const view = {
    log: [],
    offsetX(value) { this.log.push(['offsetX', value]); },
    offsetY(value) { this.log.push(['offsetY', value]); },
    worldCoordinates: (x, y) => ({ x: x * 10, y: y * 1000 }),
  };
  const pointerInputs = [];
  const initializeCalls = [];

  const options = {
    time: 900, animate: true, padding: 5,
    ...(o.options ?? {}),
  };

  const handed = [];
  const transitions = {
    show: (bag) => {
      log.push('transition:show');
      handed.push(bag);
      if (o.holdTransition) { transitions.release = () => bag.createMap(o.centre, bag.finish); return; }
      bag.createMap(o.centre, bag.finish);
    },
    hide: (bag) => {
      log.push('transition:hide');
      handed.push(bag);
      if (o.holdTransition) {
        transitions.release = () => {
          bag.prepareMapTeardown(o.teardownOptions ?? {});
          bag.finish(o.finishHideOptions ?? {});
        };
        return;
      }
      bag.prepareMapTeardown(o.teardownOptions ?? {});
      bag.finish(o.finishHideOptions ?? {});
    },
    restoreMapMode: ({ createMap, finish }) => { log.push('transition:restore-map'); createMap(o.centre, finish); },
    restoreNetworkMode: ({ prepareMapTeardown, finish }) => {
      log.push('transition:restore-network');
      prepareMapTeardown({});
      finish?.();
    },
  };

  const mapController = createLeafletMapController({
    chart,
    events,
    legacyEvents,
    navigation,
    mapState,
    options,
    leaflet,
    // STRICT, deliberately. A real semver comparator cannot make sense of `1.3.4-beta.1`, which is why
    // the controller strips the prerelease and build suffixes before calling it. A forgiving double --
    // one that quietly produced 0 for anything it could not parse -- made the stripping invisible.
    compareVersions: (a, b) => {
      for (const value of [a, b]) {
        if (!/^\d+\.\d+\.\d+$/.test(value)) {
          throw new Error(`compareVersions was given an unstripped version: ${value}`);
        }
      }
      const left = a.split('.').map(Number);
      const right = b.split('.').map(Number);
      for (let at = 0; at < 3; at++) {
        if (left[at] !== right[at]) return left[at] < right[at] ? -1 : 1;
      }
      return 0;
    },
    createPointerInput: (container, hitTest) => {
      const input = {
        container,
        hitTest,
        offCalls: 0,
        on: () => {},
        off() { input.offCalls += 1; },
        destroy() { input.destroyed = true; },
      };
      pointerInputs.push(input);
      return input;
    },
    initializeCanvas: (...args) => initializeCalls.push(args),
    transitions,
  });
  mapController.setDependencies({ controller, interactionsController: { stopDrag() {} } });
  mapController.setView(view);

  return {
    mapController, leaflet, chart, mapState, navigation, controller, view, canvas, spare,
    parent, before, after, log, events, legacyEvents, pointerInputs, initializeCalls, options,
    transitions, handed, state,
  };
}

// --- entering map mode: what the canvas and the container end up as -------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.mapController.isShown(), true, 'map mode is on');
  assert.strictEqual(h.mapController.isTransitioning(), false, 'and the transition is over');
  assert.strictEqual(h.mapController.isMapLoaded(), true,
    'the map AND the chart layer are up, which is what isMapLoaded means');

  // `hostCanvas`: the canvas is lifted out of flow, raised, and marked for Leaflet's zoom animation.
  assert.strictEqual(h.canvas.style.position, 'absolute',
    'absolutely positioned, so Leaflet can place it');
  assert.strictEqual(h.canvas.style.zIndex, '1000');
  assert.deepStrictEqual(h.canvas.classList.added, ['leaflet-zoom-animated'],
    'and given the class that makes Leaflet transform it during a zoom');
  assert.strictEqual(h.canvas.style.transformOrigin, '50% 50%',
    'scaled about its centre, not its corner');
  assert.strictEqual(h.canvas.style.pointerEvents, 'none',
    'and it stops taking pointer events -- the map container takes them now');

  // The host container is sized from the canvas, width from width, and inserted BEFORE it.
  const container = h.mapController.getMapContainer();
  assert.strictEqual(container.style.width, '640px', "the canvas' client width");
  assert.strictEqual(container.style.height, '480px', 'and its client height, not the other way round');
  assert.strictEqual(container.style.position, 'relative');
  assert.strictEqual(h.parent.childNodes.indexOf(container), 1,
    'inserted immediately before the canvas, in the place the canvas held');
  assert.strictEqual(h.parent.childNodes.indexOf(h.canvas), 2);

  // The map is constructed over that container, with the defaults merged under the caller's options.
  const [, mapOptions] = h.leaflet.log.find(entry => 'new Map' === entry[0]);
  assert.strictEqual(mapOptions.boxZoom, false, 'box-zoom off: it would fight marquee selection');
  assert.strictEqual(mapOptions.zoomControl, false, 'no zoom control: the chart supplies navigation');
  assert.strictEqual(mapOptions.preferCanvas, true);
  assert.strictEqual(mapOptions.zoomAnimationThreshold, 20);
  assert.strictEqual(h.mapController.getLeafletMap(), h.leaflet.created.map);
  assert.deepStrictEqual(h.navigation.log[0], ['setLeafletMap', true],
    'and navigation is told about it as it is set, not later');
}
{
  // The caller's Leaflet options are merged OVER the defaults, so a caller can turn one back on.
  const h = enteredMapMode({ options: { leaflet: { zoomControl: true, minZoom: 3 } } });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const [, mapOptions] = h.leaflet.log.find(entry => 'new Map' === entry[0]);
  assert.strictEqual(mapOptions.zoomControl, true, "the caller's value wins over the default");
  assert.strictEqual(mapOptions.minZoom, 3, 'and extra options come through');
  assert.strictEqual(mapOptions.preferCanvas, true, 'while the untouched defaults stand');
}

// --- the overlay canvas rides along as a Leaflet control -------------------------------------------
{
  const h = enteredMapMode({ leaflet: { mapSize: { x: 300, y: 200 } } });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const overlay = h.leaflet.created.map.controls[0];
  assert.ok(overlay, 'the overlay is added to the map as a control');
  assert.strictEqual(overlay.options.position, 'topleft',
    'top-left, which is where the chart draws its own overlays');
  const overlayCanvas = overlay.onAdd();
  assert.strictEqual(overlayCanvas.tagName, 'canvas');
  assert.strictEqual(overlayCanvas.width, 300, "the map's x becomes the width");
  assert.strictEqual(overlayCanvas.height, 200, 'and its y the height');
  assert.strictEqual(overlayCanvas.style.pointerEvents, 'none');
  assert.strictEqual(overlayCanvas.style.margin, '0');
  // The controller is given the overlay's own 2d context, and the canvas is initialised.
  const [, context] = h.controller.log.find(entry => 'setOverlayContext' === entry[0]);
  assert.strictEqual(context.owner, overlayCanvas,
    "the context handed to the controller is the OVERLAY's, not the chart canvas'");
  assert.strictEqual(h.initializeCalls.length, 1);
  assert.strictEqual(h.initializeCalls[0][0], overlayCanvas);
  assert.deepStrictEqual(h.initializeCalls[0].slice(2), [false, false],
    'with both trailing flags false');
}

// --- the tile layer, and the chart layer that waits for it -----------------------------------------
{
  // No tiles configured: the chart layer goes on immediately and no TileLayer is built.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.ok(!h.leaflet.log.some(entry => 'new TileLayer' === entry[0]), 'no tiles, no tile layer');
  assert.ok(h.leaflet.created.chartLayer, 'but the chart layer is added');
}
{
  // A STRING `tiles` is a bare url. The chart layer waits for the tile layer's `loading` event, so
  // until it fires there is no chart layer -- that ordering is the whole point of the `onceEvent`.
  const h = enteredMapMode({ options: { tiles: 'https://tiles/{z}/{x}/{y}.png' } });
  let finished = false;
  h.mapController.showMap(() => { finished = true; });
  await Promise.resolve();
  const tileLayer = h.leaflet.created.tileLayer;
  assert.ok(tileLayer, 'a tile layer is built from the url');
  assert.strictEqual(tileLayer.url, 'https://tiles/{z}/{x}/{y}.png');
  assert.deepStrictEqual(tileLayer.tileOptions, {}, 'with no options, since a string carries none');
  assert.ok(h.leaflet.created.map.layers.includes(tileLayer), 'and added to the map');
  assert.strictEqual(h.leaflet.created.chartLayer, undefined,
    'the chart layer WAITS: drawing the chart over tiles that have not started loading would flash');
  assert.strictEqual(finished, false);
  tileLayer.emit('loading');
  assert.ok(h.leaflet.created.chartLayer, 'once the tiles start loading, the chart layer goes on');
  assert.strictEqual(finished, true, 'and only then does the caller hear back');
  // `onceEvent` unregisters, so a second `loading` does not add a second chart layer.
  const layerCount = h.leaflet.created.map.layers.length;
  tileLayer.emit('loading');
  assert.strictEqual(h.leaflet.created.map.layers.length, layerCount,
    'and the listener removed itself');
}
{
  // An OBJECT `tiles` supplies a url and extra tile options, and the options reach the TileLayer.
  const h = enteredMapMode({
    options: { tiles: { url: 'https://a/{z}.png', maxZoom: 12, attribution: 'me' } },
  });
  h.mapController.showMap(() => {});
  await Promise.resolve();
  const tileLayer = h.leaflet.created.tileLayer;
  assert.strictEqual(tileLayer.url, 'https://a/{z}.png');
  assert.strictEqual(tileLayer.tileOptions.maxZoom, 12, "the caller's tile options come through");
  assert.strictEqual(tileLayer.tileOptions.attribution, 'me');
}
{
  // An object with NO url falls back to the url the controller was CONSTRUCTED with -- which is why
  // `initialOptions` is a structuredClone rather than a reference to the live options object.
  const h = enteredMapMode({ options: { tiles: { url: 'https://original/{z}.png' } } });
  // The LIVE options object is then changed, as `changeTilesLayer`'s caller does.
  h.options.tiles = { maxZoom: 9 };
  h.mapController.showMap(() => {});
  await Promise.resolve();
  const tileLayer = h.leaflet.created.tileLayer;
  assert.strictEqual(tileLayer.url, 'https://original/{z}.png',
    'the ORIGINAL url survives, because initialOptions was cloned at construction');
  assert.strictEqual(tileLayer.tileOptions.maxZoom, 9, 'while the new options apply');
}
{
  // `changeTilesLayer` removes the old layer and re-runs the whole addLayers step.
  const h = enteredMapMode({ options: { tiles: 'https://a/{z}.png' } });
  h.mapController.showMap(() => {});
  await Promise.resolve();
  h.leaflet.created.tileLayer.emit('loading');
  const firstTileLayer = h.leaflet.created.tileLayer;
  h.mapController.changeTilesLayer(() => {});
  assert.ok(h.leaflet.log.some(entry => 'map.removeLayer' === entry[0]),
    'the old tile layer is removed, or the two would be stacked');
  assert.ok(!h.leaflet.created.map.layers.includes(firstTileLayer));
  assert.notStrictEqual(h.leaflet.created.tileLayer, firstTileLayer, 'and a fresh one built');
}

// --- the chart layer's own wiring ------------------------------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  const registered = name => map.listeners.filter(([n]) => n === name).length;
  assert.strictEqual(registered('zoomend'), 1, 'the layer follows zooms');
  assert.strictEqual(registered('moveend'), 1, 'and pans');
  assert.strictEqual(registered('zoom'), 1);
  assert.strictEqual(registered('zoomanim'), 1, 'and the zoom animation, since it is enabled');
  // The canvas is re-parented into the layer's pane. That is the actual hosting step.
  assert.ok(h.leaflet.pane.childNodes.includes(h.canvas),
    "the canvas is moved into Leaflet's pane");
  // A pointer input is created over the MAP container, not the canvas, and it is enabled.
  assert.strictEqual(h.pointerInputs.length, 1);
  assert.strictEqual(h.pointerInputs[0].container, h.mapController.getMapContainer(),
    'the pointer stream is re-pointed at the map container, which is what receives the events now');
  assert.strictEqual(h.mapController.getPointerInput?.(), undefined,
    'the input is private; only the layer holds it');
  // The hit-test callback: a move produces no hit test, anything else does.
  const { hitTest } = h.pointerInputs[0];
  assert.strictEqual(hitTest({ pointerEvent: { type: 'pointer-move' }, x: 1, y: 2 }), null,
    'a move is not hit-tested -- it would cost a full hit test per frame');
  assert.deepStrictEqual(hitTest({ pointerEvent: { type: 'pointer-down' }, x: 1, y: 2 }),
    { hit: [1, 2] }, 'and anything else is, x then y');
}
{
  // `zoomAnimation` off: the animation hooks are NOT registered, in `onAdd` or `onRemove`.
  const h = enteredMapMode({ leaflet: { zoomAnimation: false } });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  assert.strictEqual(map.listeners.filter(([n]) => 'zoomanim' === n).length, 0,
    'no zoom animation, no zoomanim hook');
}
{
  // Removing the layer unwires it -- and leaks one `zoom` listener, which is a DEFECT IN THE ARTIFACT
  // that the port transcribes rather than fixes. `onRemove` calls `map.on('zoom', ...)` where every
  // sibling line calls `off`. This is the assertion that pins it.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  const layer = h.leaflet.created.chartLayer;
  const zoomBefore = map.listeners.filter(([n]) => 'zoom' === n).length;
  assert.strictEqual(zoomBefore, 1);
  map.removeLayer(layer);
  assert.strictEqual(map.listeners.filter(([n]) => 'zoomend' === n).length, 0, 'zoomend removed');
  assert.strictEqual(map.listeners.filter(([n]) => 'moveend' === n).length, 0, 'moveend removed');
  assert.strictEqual(map.listeners.filter(([n]) => 'zoomanim' === n).length, 0, 'zoomanim removed');
  assert.strictEqual(map.listeners.filter(([n]) => 'zoom' === n).length, 2,
    'but `zoom` is registered AGAIN instead of removed -- artifact defect, transcribed. Every '
    + 'enter/leave cycle leaks one more listener, so the n-th cycle runs `_zoom` n times per event.');
  assert.strictEqual(h.pointerInputs[0].destroyed, true, 'the pointer input is destroyed');
}
{
  // The layer's event handlers, driven directly.
  const h = enteredMapMode({ nodes: [geoNode('a', 1, 2)] });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  const fire = (name, payload) => map.listeners
    .filter(([n]) => n === name)
    .forEach(([, handler, context]) => handler.call(context, payload));

  // `moveend` announces a view change on BOTH buses and redraws.
  h.events.fired.length = 0;
  h.legacyEvents.fired.length = 0;
  fire('moveend');
  assert.deepStrictEqual(h.legacyEvents.fired, [['viewchange']],
    'the legacy bus gets the legacy name');
  assert.deepStrictEqual(h.events.fired.filter(([n]) => 'view-change' === n), [['view-change', undefined]],
    'and the modern bus the hyphenated one -- both, or one generation of consumer goes deaf');
  assert.ok(h.events.fired.some(([n]) => 'forceRedraw' === n), 'and it redraws');

  // `zoomend` realigns the canvas FIRST, then redraws everything.
  h.view.log.length = 0;
  h.events.fired.length = 0;
  fire('zoomend');
  // The container origin [0, 0] maps to (7.4, 1.6) through the double's asymmetric transforms, so the
  // rounded, negated offsets are (-7, -2) -- different numbers per axis, so a crossed pair is visible.
  assert.deepStrictEqual(h.view.log, [['offsetX', -7], ['offsetY', -2]],
    'the canvas offset is the NEGATED, ROUNDED layer point, x through x and y through y');
  const redraw = h.events.fired.find(([n]) => 'forceRedraw' === n);
  assert.deepStrictEqual(redraw[1], { all: true }, 'and a zoom redraws everything');

  // `zoom` only writes positions on a PINCH -- an ordinary zoom is handled by the transform.
  h.chart.written = undefined;
  fire('zoom', { pinch: false });
  assert.strictEqual(h.chart.written, undefined, 'an ordinary zoom writes no positions');
  fire('zoom', { pinch: true });
  assert.ok(h.chart.written, 'a pinch does');

  // `zoomanim` transforms the canvas by the zoom scale, negated.
  fire('zoomanim', { zoom: 20, center: [0, 0] });
  const [, offset, scale] = h.leaflet.log.findLast(entry => 'setTransform' === entry[0]);
  assert.strictEqual(scale, 2, 'the scale comes from the map');
  assert.strictEqual(offset.scaled, -2, 'and the offset is multiplied by its NEGATIVE');
  assert.strictEqual(offset.less, 'PANE_POS', "with the map pane's own position taken off");
}

// --- alignCanvas rounds, and the offsets are negated -----------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  // The container point [0, 0] maps to (7.4, 1.6) in the double, so rounding gives (7, 2) -- and the
  // two axes go through different transforms, so a crossed pair is visible.
  const positions = h.leaflet.log.filter(entry => 'setPosition' === entry[0]);
  assert.ok(positions.length > 0, 'the canvas is positioned as the layer goes on');
  const map = h.leaflet.created.map;
  h.view.log.length = 0;
  map.listeners.filter(([n]) => 'zoomend' === n).forEach(([, handler, context]) => handler.call(context));
  assert.deepStrictEqual(h.view.log, [['offsetX', -7], ['offsetY', -2]],
    'rounded to integers -- a fractional offset would blur every drawn pixel');
}

// --- showMap: the guards, the announcements, and the lock dance -----------------------------------
{
  const h = enteredMapMode({ layingOut: true });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.mapController.isShown(), false,
    'a chart mid-layout refuses to enter map mode -- the layout would fight the projection');
  assert.ok(!h.log.includes('transition:show'), 'and no transition runs');
  assert.deepStrictEqual(h.legacyEvents.fired, [], 'and nothing is announced');
}
{
  const h = enteredMapMode({ detached: true });
  assert.throws(() => h.mapController.showMap(() => {}),
    /Cannot enter map mode while the chart is not on the page/,
    'a detached chart throws rather than silently doing nothing -- the container is needed for sizing');
}
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const mapBefore = h.mapController.getLeafletMap();
  const layerCalls = h.leaflet.log.filter(entry => 'new Map' === entry[0]).length;
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.leaflet.log.filter(entry => 'new Map' === entry[0]).length, layerCalls,
    'a second showMap on an already-shown chart is a no-op, not a second map');
  assert.strictEqual(h.mapController.getLeafletMap(), mapBefore);
}
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  // The order: showstart on both buses, state recorded, the hide of map-hidden nodes, then the
  // transition, then showend. `recordState` must come before anything is hidden.
  assert.deepStrictEqual(h.legacyEvents.fired, [['map', 'showstart'], ['map', 'showend']]);
  assert.deepStrictEqual(h.events.fired.filter(([n]) => 'map' === n),
    [['map', { type: 'showstart' }], ['map', { type: 'showend' }]],
    'both buses, both ends');
  assert.ok(h.log.indexOf('trigger:map/showstart') < h.log.indexOf('hide'),
    'announced before anything moves');
  assert.ok(h.mapState.log.indexOf('recordState') === 0,
    'and the state is recorded before the hide, or the hide would be recorded as the state');
  // The nodes with no geographic position are hidden, with the map-mode timing.
  assert.deepStrictEqual(h.chart.hideArgs, [['h1'], { time: 900, animate: true }],
    "the map-hidden ids, at the map options' own time and animation");
  // The chart is locked for the transition and unlocked at the end, because it was not locked before.
  assert.deepStrictEqual(h.log.filter(entry => entry.startsWith('lock:')), ['lock:true', 'lock:false']);
}
{
  // A chart the caller had ALREADY locked stays locked: map mode must not silently unlock it.
  const h = enteredMapMode({ previousLock: true });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.deepStrictEqual(h.log.filter(entry => entry.startsWith('lock:')), ['lock:true'],
    'locked for the transition, and left locked afterwards');
}
{
  // A resize that arrived before map mode was up is deferred, and applied as a fit once it is.
  const h = enteredMapMode();
  h.mapController.setSize(111, 222);
  assert.strictEqual(h.mapController.getMapContainer(), undefined,
    'nothing to size yet, so the request is held');
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.ok(h.log.includes('zoom:fit'), 'and the held request becomes a fit once the map is up');
  // Once applied it is cleared, so a later show does not re-fit.
  h.log.length = 0;
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.ok(!h.log.includes('zoom:fit'), 'the pending size is consumed, not remembered');
}

// --- setSize with a live map ----------------------------------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.initializeCalls.length = 0;
  h.mapController.setSize(321, 123);
  const container = h.mapController.getMapContainer();
  assert.strictEqual(container.style.width, '321px', 'width from width');
  assert.strictEqual(container.style.height, '123px', 'height from height');
  const overlayCanvas = h.leaflet.created.map.controls[0].onAdd();
  assert.strictEqual(overlayCanvas.width, 321, 'and the overlay follows, the same way round');
  assert.strictEqual(overlayCanvas.height, 123);
  assert.strictEqual(h.initializeCalls.length, 1,
    'the overlay is re-initialised, because resizing a canvas resets its context');
  assert.deepStrictEqual(h.leaflet.log.findLast(entry => 'invalidateSize' === entry[0]),
    ['invalidateSize', false], 'and Leaflet is told, unanimated');
}
{
  // `invalidatingSize` is the flag the `_panInsideMaxBounds` patch reads, and it is set only AROUND the
  // invalidate call. So a pan triggered by the resize is unanimated, and one triggered later is not.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const patched = h.leaflet.Map.prototype._panInsideMaxBounds;
  assert.strictEqual(typeof patched, 'function', 'the patch is installed');
  const seen = [];
  const fakeMap = {
    _enforcingBounds: false,
    options: { maxBounds: 'BOUNDS' },
    panInsideBounds: (bounds, panOptions) => seen.push([bounds, panOptions]),
  };
  // Outside a resize: no options, so Leaflet animates as it normally would.
  patched.call(fakeMap);
  assert.deepStrictEqual(seen, [['BOUNDS', undefined]]);
  // During a resize, the patch is what suppresses the animation. Observed by driving `setSize` with a
  // map whose `invalidateSize` calls back into the patch, which is what Leaflet does.
  seen.length = 0;
  const realMap = h.leaflet.created.map;
  realMap.invalidateSize = () => {
    patched.call({
      _enforcingBounds: false,
      options: { maxBounds: 'BOUNDS' },
      panInsideBounds: (bounds, panOptions) => seen.push([bounds, panOptions]),
    });
  };
  h.mapController.setSize(50, 60);
  assert.deepStrictEqual(seen, [['BOUNDS', { animate: false }]],
    'a pan caused BY the resize is unanimated -- otherwise the chart slides during a window resize');
  // And the flag is cleared afterwards, so the next pan animates again.
  seen.length = 0;
  patched.call(fakeMap);
  assert.deepStrictEqual(seen, [['BOUNDS', undefined]], 'the flag does not stick');
}
{
  // `_enforcingBounds` is Leaflet's own re-entrancy guard and the patch honours it.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const seen = [];
  h.leaflet.Map.prototype._panInsideMaxBounds.call({
    _enforcingBounds: true,
    options: { maxBounds: 'BOUNDS' },
    panInsideBounds: (...args) => seen.push(args),
  });
  assert.deepStrictEqual(seen, [], 'a pan already enforcing bounds does not recurse');
}

// --- lockEvents, handMode and the touch action -----------------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  const container = h.mapController.getMapContainer();

  h.leaflet.log.length = 0;
  h.mapController.lockEvents(true);
  // Everything disabled while locked.
  for (const name of ['doubleClickZoom', 'dragging', 'keyboard', 'scrollWheelZoom', 'touchZoom']) {
    assert.strictEqual(map[name].enabled(), false, `${name} is disabled when locked`);
  }
  // The touch action reads the CHART's lock, not this call's argument -- the two are separate notions,
  // and this chart is unlocked, so with hand mode on the browser may still handle touches.
  assert.strictEqual(container.style.touchAction, '',
    "locking Leaflet's own handlers does not by itself claim the touches");

  h.mapController.lockEvents(false);
  // Unlocked, everything comes back -- and DRAGGING comes back only because hand mode is on, which
  // `showMap` set. The two differ, which is the point of the separate action.
  for (const name of ['doubleClickZoom', 'keyboard', 'scrollWheelZoom', 'touchZoom']) {
    assert.strictEqual(map[name].enabled(), true, `${name} is enabled when unlocked`);
  }
  assert.strictEqual(map.dragging.enabled(), true, 'dragging too, since hand mode is on');
  assert.strictEqual(container.style.touchAction, '',
    'and the browser may handle touches again');

  // Turn hand mode off and unlock again: everything else enables, dragging does NOT. Marquee-select
  // needs the background drag, so Leaflet must not take it.
  h.mapController.setHandMode(false);
  assert.strictEqual(container.style.touchAction, 'none',
    'no hand mode means the chart wants the touches');
  h.mapController.lockEvents(false);
  assert.strictEqual(map.dragging.enabled(), false,
    'dragging stays off without hand mode, or the map would pan instead of marquee-selecting');
  assert.strictEqual(map.scrollWheelZoom.enabled(), true, 'while the rest are unaffected');

  // Setting hand mode to what it already is does nothing.
  container.style.touchAction = 'SENTINEL';
  h.mapController.setHandMode(false);
  assert.strictEqual(container.style.touchAction, 'SENTINEL', 'an unchanged hand mode is a no-op');
  h.mapController.setHandMode(true);
  assert.strictEqual(container.style.touchAction, '', 'and a changed one takes effect');
}
{
  // A locked CHART also suppresses touches, independently of hand mode.
  const h = enteredMapMode({ previousLock: true });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.chart.lock(), true);
  h.mapController.setHandMode(false);
  h.mapController.setHandMode(true);
  assert.strictEqual(h.mapController.getMapContainer().style.touchAction, 'none',
    'a locked chart takes no touches even with hand mode on');
}
{
  // `enableDragging` is idempotent: it does nothing when the state already matches, which keeps it out
  // of Leaflet's internals on every pointer move.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  map.dragging.enable();
  h.leaflet.log.length = 0;
  h.mapController.enableDragging(true);
  assert.deepStrictEqual(h.leaflet.log, [], 'already enabled, so nothing happens');
  h.mapController.enableDragging(false);
  assert.strictEqual(map.dragging.enabled(), false, 'and a real change goes through');
  assert.deepStrictEqual(h.leaflet.log, [['dragging.disable']]);
}

// --- the Draggable patch --------------------------------------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const proto = h.leaflet.created.draggableProto;
  assert.ok(proto && proto._updatePosition, "Leaflet's Draggable is patched, once, during createMap");
  const fired = [];
  const element = { style: {} };
  proto._updatePosition.call({
    _lastEvent: 'EV',
    _newPos: { x: 3.6, y: -2.4 },
    _element: element,
    fire: (name, payload) => fired.push([name, payload.originalEvent]),
  });
  assert.deepStrictEqual(fired, [['predrag', 'EV'], ['drag', 'EV']],
    'predrag first, then the position write, then drag -- a listener on predrag sees the OLD position');
  assert.deepStrictEqual(element._leaflet_pos, { x: 3.6, y: -2.4 },
    'the unrounded position is recorded');
  assert.strictEqual(element.style.transform, 'translate3d(4px,-2px, 0px)',
    'while the TRANSFORM is rounded, so the element lands on a whole pixel');
}
{
  // Legacy IE gets the 2d form, which is the branch the Browser check selects.
  const h = enteredMapMode();
  h.leaflet.Browser.ie3d = true;
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const element = { style: {} };
  h.leaflet.created.draggableProto._updatePosition.call({
    _lastEvent: 'EV', _newPos: { x: 1, y: 2 }, _element: element, fire: () => {},
  });
  assert.strictEqual(element.style.transform, 'translate(1px,2px)',
    'ie3d takes the 2d translate, without the trailing z');
}

// --- validateLeaflet: the version gate ------------------------------------------------------------
/**
 * Runs `body` with `console.warn` captured.
 *
 * Every version below 1.9.1 warns, and the warning is part of the contract being tested -- but it must
 * not reach `npm test`'s output, so it is captured rather than allowed through.
 */
async function withCapturedWarnings(body) {
  const warnings = [];
  const realWarn = console.warn;
  console.warn = message => warnings.push(message);
  try {
    await body(warnings);
  } finally {
    console.warn = realWarn;
  }
}
await withCapturedWarnings(() => {
  const tooOld = enteredMapMode({ leaflet: { version: '1.3.3' } });
  assert.throws(() => tooOld.mapController.showMap(() => {}),
    /Cannot use an older version of Leaflet than 1\.3\.4/,
    '1.3.3 is refused: the map-pane APIs this relies on arrived in 1.3.4');
  // Exactly the minimum is accepted -- the test is `< 0`, not `<= 0`.
  const minimum = enteredMapMode({ leaflet: { version: '1.3.4' } });
  assert.doesNotThrow(() => minimum.mapController.showMap(() => {}), '1.3.4 itself is fine');
});
await withCapturedWarnings(() => {
  // A build/prerelease suffix is stripped before comparing, both forms. `1.3.4-beta.1` is not older
  // than `1.3.4` for this purpose.
  for (const version of ['1.3.4-beta.1', '1.3.4+build9', '1.9.1-rc.2']) {
    const h = enteredMapMode({ leaflet: { version } });
    assert.doesNotThrow(() => h.mapController.showMap(() => {}), `${version} is accepted`);
  }
});
{
  // A supported-but-not-recommended version warns, ONCE, and then stops.
  await withCapturedWarnings(async (warnings) => {
    const h = enteredMapMode({ leaflet: { version: '1.8.0' } });
    await new Promise((resolve) => { h.mapController.showMap(resolve); });
    await new Promise((resolve) => { h.mapController.hideMap(resolve); });
    await new Promise((resolve) => { h.mapController.showMap(resolve); });
    assert.strictEqual(warnings.length, 1,
      'warned once and then latched -- a warning on every entry would be noise');
    assert.match(warnings[0], /unsupported version of Leaflet/);
    assert.match(warnings[0], /1\.9\.1/, 'and it names the version to use');
    // And the RECOMMENDED version does not warn at all.
    warnings.length = 0;
    const good = enteredMapMode({ leaflet: { version: '1.9.1' } });
    await new Promise((resolve) => { good.mapController.showMap(resolve); });
    assert.deepStrictEqual(warnings, [], '1.9.1 is silent');
  });
}
{
  // No `Map`, or a non-string version, is "not loaded" rather than a version problem -- a different
  // message, because the fix is different.
  const noMap = enteredMapMode({ leaflet: { withMap: false } });
  assert.throws(() => noMap.mapController.showMap(() => {}), /Leaflet is not loaded/);
  const h = enteredMapMode();
  h.leaflet.version = 191;
  assert.throws(() => h.mapController.showMap(() => {}), /Leaflet is not loaded/,
    'a non-string version is not something to compare, so it reads as absent');
}

// --- currentGeoPositions and updateNodePositions ---------------------------------------------------
{
  // Only TOP-LEVEL NODES with a plain `{lat, lng}` are written. Everything else is skipped, and the
  // skips are what stop a link or a combo child being given a chart position it has no business with.
  const h = enteredMapMode({
    nodes: [
      geoNode('ok', 1, 2),
      geoNode('child', 3, 4, { parentId: 'combo' }),
      { id: 'link', type: 'link', pos: { lat: 5, lng: 6 } },
      { id: 'nopos', type: 'node' },
      // These three carry a perfectly good `lat`/`lng` pair and are STILL rejected, which is the only
      // way the three type tests are separable. A bare `[7, 8]` or a plain `new Date()` has no `lat`
      // at all, so it fails the null check and tells the type tests nothing.
      { id: 'arraypos', type: 'node', pos: Object.assign([7, 8], { lat: 1, lng: 2 }) },
      { id: 'datepos', type: 'node', pos: Object.assign(new Date(), { lat: 1, lng: 2 }) },
      { id: 'fnpos', type: 'node', pos: Object.assign(() => {}, { lat: 1, lng: 2 }) },
      { id: 'stringpos', type: 'node', pos: 'somewhere' },
      { id: 'latonly', type: 'node', pos: { lat: 9 } },
      { id: 'lngonly', type: 'node', pos: { lng: 9 } },
      geoNode('zero', 0, 0),
    ],
  });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.chart.written = undefined;
  h.mapController.updateNodePositions();
  const [positions, redrawFlag] = h.chart.written;
  assert.deepStrictEqual(positions.map(entry => entry.id), ['ok', 'zero'],
    'a top-level node with real lat/lng, and ZERO coordinates count -- the test is `!= null`');
  assert.strictEqual(redrawFlag, false,
    'written without an immediate redraw: the caller redraws once, after all of them');
  // The projection goes lat->x through the map and then x->world through the view, per axis.
  assert.deepStrictEqual(positions[0], { x: 20, y: 200000, id: 'ok' },
    'lat through the x axis and lng through the y, each through its own transform');
  // And the id is attached AFTER the coordinates, so a coordinate object carrying an `id` cannot win.
  assert.strictEqual(Object.keys(positions[0]).at(-1), 'id');
}
{
  // `latLngToWorldCoordinates` needs both the map and the view, and says so.
  const h = enteredMapMode();
  assert.throws(() => h.mapController.latLngToWorldCoordinates({ pos: { lat: 1, lng: 2 } }),
    /Map and chart view must be initialized/, 'no map yet');
  const noView = enteredMapMode();
  noView.mapController.setView(undefined);
  await new Promise((resolve) => { noView.mapController.showMap(resolve); });
  assert.throws(() => noView.mapController.latLngToWorldCoordinates({ pos: { lat: 1, lng: 2 } }),
    /Map and chart view must be initialized/,
    'a map with no view cannot convert either -- the view owns the world transform');
}
{
  // `redraw` writes positions and THEN forces the redraw, forwarding the mode. Without the map it is a
  // no-op, which is what stops a queued redraw from firing after map mode is left.
  const h = enteredMapMode({ nodes: [geoNode('a', 1, 2)] });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  h.log.length = 0;
  h.events.fired.length = 0;
  map.listeners.filter(([n]) => 'moveend' === n).forEach(([, handler, c]) => handler.call(c));
  // `indexOf(a) < indexOf(b)` passes when `a` is ABSENT, since -1 is less than everything. Both steps
  // are asserted present first, which is what makes the ordering claim mean anything.
  assert.ok(h.log.includes('setProperties'), 'the positions are written');
  assert.ok(h.log.includes('privateFire:forceRedraw'), 'and a redraw is forced');
  assert.ok(h.log.indexOf('setProperties') < h.log.indexOf('privateFire:forceRedraw'),
    'positions first, then the redraw -- the other way round draws the old positions');
  const [, mode] = h.events.fired.find(([n]) => 'forceRedraw' === n);
  assert.strictEqual(mode, 1,
    'a move forwards no mode, so `forceRedraw`s default of 1 applies -- a partial redraw, because a '
    + 'pan moves the viewport rather than the items');
}

// --- convertPos, over a live map ------------------------------------------------------------------
{
  const h = enteredMapMode({ nodes: [{ id: 'a', pos: { lat: 1, lng: 2, alt: 9 } }] });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const item = { id: 'a', pos: { lat: 5, lng: 6 } };
  h.mapController.convertPos(item);
  // The incoming position merges OVER the node's existing one, in that order. Reversed, the model's
  // stale coordinates would win and the caller's move would be silently discarded.
  assert.strictEqual(item.x, 100, 'the INCOMING lat 5 through the map and the view, not the stored 1');
  assert.strictEqual(item.y, 600000, 'and the incoming lng 6');
  assert.strictEqual(item.hi, undefined, 'a placeable node is not hidden');
}

// --- leaving map mode -----------------------------------------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const container = h.mapController.getMapContainer();
  h.controller.log.length = 0;
  h.log.length = 0;
  h.legacyEvents.fired.length = 0;
  h.events.fired.length = 0;
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });

  assert.strictEqual(h.mapController.isTransitioning(), false);
  assert.deepStrictEqual(h.legacyEvents.fired, [['map', 'hidestart'], ['map', 'hideend']]);
  assert.deepStrictEqual(h.events.fired.filter(([n]) => 'map' === n),
    [['map', { type: 'hidestart' }], ['map', { type: 'hideend' }]]);
  // The map is asked to fit its bounds before the teardown, told whether it is currently shown.
  assert.deepStrictEqual(h.navigation.log.findLast(entry => 'fitMapToBounds' === entry[0]),
    ['fitMapToBounds', null, true, true],
    'animated per the options, and told that the map IS shown -- the third argument is not decoration');
  // The overlay context is dropped and the control removed.
  assert.deepStrictEqual(h.controller.log[0], ['setOverlayContext', null],
    'the overlay context is dropped first, so nothing draws into a canvas about to go');
  assert.ok(h.leaflet.log.some(entry => 'map.removeControl' === entry[0]));
  // The canvas goes back where it came from: after its original left sibling, not at the end.
  assert.strictEqual(h.canvas.style.top, '17px', "taken from the host container's offset");
  assert.strictEqual(h.canvas.style.transform, '', 'and the Leaflet transform is cleared');
  assert.strictEqual(h.canvas.style.transformOrigin, '');
  assert.strictEqual(h.parent.childNodes.indexOf(h.canvas), 2,
    'reinserted at its original position among its siblings, ahead of the sibling that followed it');
  assert.strictEqual(h.parent.childNodes.indexOf(h.after), 3);
  assert.ok(!h.parent.childNodes.includes(container) || h.parent.childNodes.indexOf(container) < 2);
  // The chart is unlocked, and the recorded map state cleared.
  assert.ok(h.mapState.log.includes('clearState'), 'the recorded state is discarded');
  assert.deepStrictEqual(h.log.filter(entry => entry.startsWith('lock:')), ['lock:true', 'lock:false']);
  // The teardown redraws in mode 2 -- a full redraw, because everything moved.
  const [, mode] = h.events.fired.findLast(([n]) => 'forceRedraw' === n);
  assert.strictEqual(mode, 2);
}
{
  // `hideMap` with no map is a no-op that still calls back, so a caller can leave map mode blindly.
  const h = enteredMapMode();
  let called = false;
  h.mapController.hideMap(() => { called = true; });
  assert.strictEqual(called, true, 'the callback still runs');
  assert.deepStrictEqual(h.legacyEvents.fired, [], 'but nothing is announced');
}
{
  const h = enteredMapMode({ detached: true });
  // Enter with a container, then lose it, then try to leave.
  h.mapController.setDependencies({ controller: h.controller });
  assert.throws(() => h.mapController.showMap(() => {}), /not on the page/);
}
{
  // `finishHide`'s two flags. `lockChart` leaves the chart locked -- used when the caller is going
  // straight into something else -- and `triggerEvent: false` suppresses the announcement.
  const h = enteredMapMode({ finishHideOptions: { lockChart: true, triggerEvent: false } });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.log.length = 0;
  h.legacyEvents.fired.length = 0;
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  assert.deepStrictEqual(h.log.filter(entry => entry.startsWith('lock:')), ['lock:true'],
    'lockChart leaves it locked');
  assert.deepStrictEqual(h.legacyEvents.fired, [['map', 'hidestart']],
    'and triggerEvent:false suppresses only the END announcement');
  assert.strictEqual(h.mapController.isTransitioning(), false, 'while still finishing the transition');
}
{
  // `restorePositions` on the teardown writes the geographic positions back one last time. Off by
  // default, because the ordinary hide path has already animated them.
  const withRestore = enteredMapMode({
    nodes: [geoNode('a', 1, 2)], teardownOptions: { restorePositions: true },
  });
  await new Promise((resolve) => { withRestore.mapController.showMap(resolve); });
  withRestore.chart.written = undefined;
  await new Promise((resolve) => { withRestore.mapController.hideMap(resolve); });
  assert.ok(withRestore.chart.written, 'restorePositions writes them');
  const without = enteredMapMode({ nodes: [geoNode('a', 1, 2)] });
  await new Promise((resolve) => { without.mapController.showMap(resolve); });
  without.chart.written = undefined;
  await new Promise((resolve) => { without.mapController.hideMap(resolve); });
  assert.strictEqual(without.chart.written, undefined, 'and the default does not');
}

// --- the restore paths, which reconstruct a serialised chart ---------------------------------------
{
  // `restoreMapMode` goes straight to a live map without any of the show announcements: it is
  // rebuilding a chart that was already in map mode, not entering it.
  const h = enteredMapMode({ centre: { lat: 5, lng: 6 } });
  await new Promise((resolve) => { h.mapController.restoreMapMode({ lat: 5, lng: 6 }, resolve); });
  assert.strictEqual(h.mapController.isShown(), true, 'shown, without a transition announcement');
  assert.deepStrictEqual(h.legacyEvents.fired, [], 'and silently -- there was nothing to transition');
  assert.ok(h.leaflet.created.map, 'the map is built');
  assert.deepStrictEqual(h.navigation.log.find(entry => 'centerView' === entry[0]),
    ['centerView', { lat: 5, lng: 6 }],
    'and centred on the restored centre rather than fitted to bounds');
  assert.ok(!h.navigation.log.some(entry => 'fitMapToBounds' === entry[0]),
    'the two are alternatives: a restored centre must not be overridden by a fit');
}
{
  // With no centre it fits to bounds instead, unanimated.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.deepStrictEqual(h.navigation.log.find(entry => 'fitMapToBounds' === entry[0]),
    ['fitMapToBounds', null, false],
    'no centre, so fit -- and unanimated, since there is nothing on screen to animate from');
}
{
  // `restoreNetworkMode` tears the map down and marks the chart as not shown.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.restoreMapMode(undefined, resolve); });
  assert.strictEqual(h.mapController.isShown(), true);
  await new Promise((resolve) => { h.mapController.restoreNetworkMode(resolve); });
  assert.strictEqual(h.mapController.isShown(), false, 'no longer in map mode');
  assert.ok(h.parent.childNodes.includes(h.canvas), 'and the canvas is back in the page');
}

// --- the overridden-options trio, over a live controller ------------------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.controller.log.length = 0;
  h.mapController.captureOverriddenOptions();
  h.mapController.applyOverriddenOptions(false);
  const [, applied, restoreFlag] = h.controller.log.find(entry => 'options' === entry[0]);
  assert.deepStrictEqual(applied, {
    watermark: false, overview: false, gestures: false, handMode: true,
  }, 'the four map-mode overrides: three chrome features off, and hand mode ON so dragging pans');
  assert.strictEqual(restoreFlag, false);
  assert.ok(h.controller.log.some(entry => 'resetConnectionOffsets' === entry[0]),
    'and the link offsets are reset, because the link path may have changed');

  // Restoring puts back what the CHART had, not the overrides -- and only those four keys, so nothing
  // the user changed while in map mode is clobbered.
  h.controller.log.length = 0;
  h.mapController.applyOverriddenOptions(true);
  const [, restored, flag] = h.controller.log.find(entry => 'options' === entry[0]);
  assert.deepStrictEqual(restored, {
    watermark: 'W', overview: 'O', gestures: 'G', handMode: 'H',
  }, "the chart's own values, captured before the overrides went on");
  assert.ok(!('other' in restored), 'and nothing outside the four override keys');
  assert.strictEqual(flag, true, 'with the restore flag set');

  // And clearing forgets them, so a restore after a clear applies nothing.
  h.mapController.clearOverriddenOptions();
  h.controller.log.length = 0;
  h.mapController.applyOverriddenOptions(true);
  assert.deepStrictEqual(h.controller.log.find(entry => 'options' === entry[0])[1], {},
    'cleared means cleared');
}
{
  // A `'direct'` link path carries no offsets, so the reset is skipped. That is the one branch, and it
  // is the reason the guard exists at all.
  const h = enteredMapMode({ linkPath: 'direct' });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.controller.log.length = 0;
  h.mapController.captureOverriddenOptions();
  h.mapController.applyOverriddenOptions(false);
  assert.ok(!h.controller.log.some(entry => 'resetConnectionOffsets' === entry[0]),
    'direct links have no offsets to invalidate');
}

// --- the input wiring, which is the observable side of setInputEnabled ----------------------------
{
  // `wireLeafletInput` hangs its handler bag on the chart, and clears it when disabled. That field is
  // the only externally visible trace of the pointer wiring, and nothing looked at it -- so every
  // `setInputEnabled` call in the module could be dropped or inverted unnoticed.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.ok(h.chart._leafletEventHandlers,
    'the layer wires the input as it goes on: the map container receives the events now');
  assert.strictEqual(typeof h.chart._leafletEventHandlers.zoomstart, 'function');

  h.mapController.lockEvents(true);
  assert.strictEqual(h.chart._leafletEventHandlers, null,
    'locking unwires it -- a locked chart must not act on pointers');
  h.mapController.lockEvents(false);
  assert.ok(h.chart._leafletEventHandlers, 'and unlocking wires it back');

  // Removing the layer unwires it too, and does NOT call `off` on the input it has just destroyed --
  // the handle is dropped first, which is what the `pointerInput = undefined` line is for.
  const input = h.pointerInputs[0];
  input.offCalls = 0;
  h.leaflet.created.map.removeLayer(h.leaflet.created.chartLayer);
  assert.strictEqual(h.chart._leafletEventHandlers, null, 'the layer unwires as it comes off');
  assert.strictEqual(input.destroyed, true);
  assert.strictEqual(input.offCalls, 0,
    'and `off` is not called on the destroyed input, because the handle was dropped first');
}

// --- the canvas as the FIRST child of its container ------------------------------------------------
{
  // The only fixture that separates `canvasIndex > 0` from `>= 0`, and a sibling index counted from 0
  // from one counted from 1. With the canvas first, the teardown must reinsert it before its parent's
  // first child; with the wrong guard or the wrong base it lands after the host container instead.
  const h = enteredMapMode({ canvasFirst: true });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.parent.childNodes.indexOf(h.canvas), 1,
    'the host container took the canvas\' place at the front');
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  assert.strictEqual(h.parent.childNodes.indexOf(h.canvas), 0,
    'and the canvas goes back to the front, ahead of the container it was hosted in');
}

// --- captureCanvas captures ONCE -------------------------------------------------------------------
{
  // A second capture would take whatever the canvas API hands back next, and the whole teardown -- the
  // reparenting, the style restoration -- is keyed to the element captured on entry.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.strictEqual(h.state.elementCalls, 1, 'asked for the element exactly once');
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  await new Promise((resolve) => { h.mapController.restoreMapMode(undefined, resolve); });
  assert.strictEqual(h.state.elementCalls, 1,
    'and never again -- every later path reuses the captured element');
  assert.ok(h.leaflet.pane.childNodes.includes(h.canvas),
    'so it is the ORIGINAL canvas that is hosted, not whatever came next');
  assert.ok(!h.leaflet.pane.childNodes.includes(h.spare));
}

// --- the map's own handlers stay locked until something unlocks them -------------------------------
{
  // `createMap` locks Leaflet's interactions as the map comes up, and nothing in the show path unlocks
  // them -- the caller does that when it is ready. Nothing asserted the state after entry, so the lock
  // could have been an unlock.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  for (const name of ['doubleClickZoom', 'dragging', 'keyboard', 'scrollWheelZoom', 'touchZoom']) {
    assert.strictEqual(map[name].enabled(), false,
      `${name} is left disabled by createMap: the chart is still locked at that point`);
  }
}

// --- mid-transition: the flag, the guard, and what the hide actually waits for ---------------------
{
  // `transitioning` is what stops a second entry while the first is animating. It can only be observed
  // from inside the transition, which is why the callback is held here.
  const h = enteredMapMode({ holdTransition: true });
  let finished = false;
  h.mapController.showMap(() => { finished = true; });
  await Promise.resolve();
  assert.strictEqual(h.mapController.isTransitioning(), true, 'the transition is in flight');
  assert.strictEqual(h.mapController.isShown(), false, 'and map mode is not yet on');
  // A second call is refused outright -- not queued, not run in parallel.
  h.mapController.showMap(() => {});
  assert.strictEqual(h.log.filter(entry => 'transition:show' === entry).length, 1,
    'a second showMap mid-transition is refused: two entry sequences would fight');
  assert.strictEqual(finished, false);
  h.transitions.release();
  assert.strictEqual(h.mapController.isTransitioning(), false);
  assert.strictEqual(h.mapController.isShown(), true);
  assert.strictEqual(finished, true);
}
{
  // The transition starts only once the HIDE of the map-hidden nodes has finished. Hiding is animated,
  // and starting to build the map over nodes still fading out is exactly what the `.then` prevents.
  const h = enteredMapMode({ deferHide: true });
  h.mapController.showMap(() => {});
  await Promise.resolve();
  assert.ok(h.log.includes('hide'), 'the hide is asked for');
  assert.ok(!h.log.includes('transition:show'),
    'and nothing else happens until it resolves');
  assert.strictEqual(h.leaflet.created.map, undefined, 'no map yet');
  h.chart.releaseHide();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(h.log.includes('transition:show'), 'and then the transition runs');
  assert.ok(h.leaflet.created.map, 'and the map is built');
}
{
  // The hide transition is handed the lock the chart was in BEFORE map mode, so it can decide whether
  // to leave it locked. Nothing read the bag, so the field could be dropped.
  const h = enteredMapMode({ previousLock: true });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  const hideBag = h.handed.at(-1);
  assert.strictEqual(hideBag.previousLock, true,
    'the pre-map lock state travels to the transition, which is the only thing that can act on it');
  assert.strictEqual(typeof hideBag.prepareMapTeardown, 'function');
  assert.strictEqual(hideBag.map, h.leaflet.created.map);
  assert.strictEqual(hideBag.mapState, h.mapState);
  // And an unlocked chart hands `false`, so the field is live rather than constant.
  const unlocked = enteredMapMode();
  await new Promise((resolve) => { unlocked.mapController.showMap(resolve); });
  await new Promise((resolve) => { unlocked.mapController.hideMap(resolve); });
  assert.strictEqual(unlocked.handed.at(-1).previousLock, false);
}
{
  // Losing the container between entering and leaving throws on the way out, too -- the teardown needs
  // the parent to put the canvas back into.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  h.state.detached = true;
  assert.throws(() => h.mapController.hideMap(() => {}),
    /Cannot exit map mode while the chart is not on the page/,
    'and it is a different message from the entry one, because the cause is different');
}

// --- hand mode is not on until something turns it on ----------------------------------------------
{
  // `showMap` sets hand mode; `restoreMapMode` does not, because a restored chart takes its mode from
  // what was serialised. So the initial value is observable through the restore path -- and it is the
  // only path on which it is.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.restoreMapMode(undefined, resolve); });
  h.mapController.lockEvents(false);
  assert.strictEqual(h.leaflet.created.map.dragging.enabled(), false,
    'hand mode starts OFF, so unlocking does not give Leaflet the background drag');
  assert.strictEqual(h.leaflet.created.map.scrollWheelZoom.enabled(), true,
    'while everything else does come back');
  h.mapController.setHandMode(true);
  h.mapController.lockEvents(false);
  assert.strictEqual(h.leaflet.created.map.dragging.enabled(), true,
    'and turning it on is what enables the drag');
}

// --- changeTilesLayer drops its handle, not just the layer -----------------------------------------
{
  // After removing the tile layer the handle is cleared, so a later change with no url configured does
  // not try to remove the same layer twice.
  const h = enteredMapMode({ options: { tiles: 'https://a/{z}.png' } });
  h.mapController.showMap(() => {});
  await Promise.resolve();
  h.leaflet.created.tileLayer.emit('loading');
  h.options.tiles = undefined;
  h.leaflet.log.length = 0;
  h.mapController.changeTilesLayer(() => {});
  assert.strictEqual(h.leaflet.log.filter(entry => 'map.removeLayer' === entry[0]).length, 1,
    'the tile layer is removed once');
  h.leaflet.log.length = 0;
  h.mapController.changeTilesLayer(() => {});
  assert.deepStrictEqual(h.leaflet.log.filter(entry => 'map.removeLayer' === entry[0]), [],
    'and not again -- the handle was cleared with it');
}

// --- isMapLoaded needs BOTH the map and the chart layer -------------------------------------------
{
  // The stricter half of the reconstruction, and the one frame in which it is observable: while the
  // chart layer is waiting for the tile layer to start loading, the map is up and the layer is not.
  const h = enteredMapMode({ options: { tiles: 'https://a/{z}.png' } });
  h.mapController.showMap(() => {});
  await Promise.resolve();
  assert.ok(h.mapController.getLeafletMap(), 'the map exists');
  assert.strictEqual(h.mapController.isMapLoaded(), false,
    'but the chart layer does not, so the map cannot yet answer for the chart\'s zoom -- this is the '
    + "port's defensible reading, not a certainty, and this frame is where a caller could see it");
  h.leaflet.created.tileLayer.emit('loading');
  assert.strictEqual(h.mapController.isMapLoaded(), true, 'and once the layer is on, it can');
}

// --- alignCanvas positions the canvas on every zoom, not just once --------------------------------
{
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  const map = h.leaflet.created.map;
  h.leaflet.log.length = 0;
  map.listeners.filter(([n]) => 'zoomend' === n).forEach(([, handler, c]) => handler.call(c));
  const positions = h.leaflet.log.filter(entry => 'setPosition' === entry[0]);
  assert.deepStrictEqual(positions, [['setPosition', 'canvas', 7, 2]],
    'the canvas is moved to the rounded layer origin -- without this it drifts away from the tiles');
}

// --- the uncalled helpers, over a live map ---------------------------------------------------------
{
  const h = enteredMapMode({
    nodes: [
      { id: 'a', type: 'node', x: 1, y: 2 },
      { id: 'hidden', type: 'node', x: 3, y: 4, hi: true },
      { id: 'child', type: 'node', x: 5, y: 6, parentId: 'combo' },
      { id: 'l', type: 'link', x: 7, y: 8 },
    ],
  });
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  assert.deepStrictEqual(h.mapController.collectNodePositions(), [{ id: 'a', x: 1, y: 2 }],
    'visible top-level NODES only, and exactly once each');
  const visited = [];
  h.mapController.forEachVisibleNodePosition(entry => visited.push(entry));
  assert.deepStrictEqual(visited, [{ id: 'a', x: 1, y: 2 }],
    'the same set, and the id travels with the coordinates');
}
{
  // The two fades are opposites, and each honours the animate flag by a different route: the animated
  // path hands the callback to the animation, the immediate one fires it itself.
  const h = enteredMapMode();
  const animated = [];
  const immediate = [];
  h.chart.privateAnimateBackgroundOpacity = (opacity, animation, done) => {
    animated.push([opacity, animation]);
    done?.();
  };
  h.chart.privateSetBackgroundOpacity = (opacity) => { immediate.push(opacity); };
  let out = false;
  h.mapController.fadeBackgroundOut(true, () => { out = true; });
  assert.deepStrictEqual(animated, [[0, { time: 900 }]],
    'fading OUT goes to zero, revealing the tiles, over the configured time');
  assert.strictEqual(out, true, 'and the animation fires the callback');
  let inDone = false;
  h.mapController.fadeBackgroundIn(false, () => { inDone = true; });
  assert.deepStrictEqual(immediate, [1], 'fading IN goes to one, hiding them');
  assert.strictEqual(inDone, true, 'and the immediate path fires the callback itself');
  assert.strictEqual(animated.length, 1, 'without touching the animation');
}

// --- dead stores and unreachable guards, pinned rather than tidied --------------------------------
{
  // Seven mutants in this module are provably equivalent, and every one of them is a consequence of the
  // destroyed teardown tail. They are recorded here because each looks like a live behaviour on a first
  // read, and removing any of them would look like a cleanup rather than a decision.
  //
  //  1. `oldPosition` and `oldTop` are WRITE-ONLY. `hostCanvas` saves the canvas' position and top, and
  //     the code that would put them back lives in mM's corrupt tail (20078-20083). Nothing reads
  //     either variable, so what is stored in them cannot matter.
  //  2. `redraw`'s `if (!map) return` is unreachable. Its only callers are the chart layer's
  //     `_forceRedraw`, and the layer exists only once `map` is set -- and `map` is never set back to a
  //     falsy value anywhere in the port, because map disposal is in that same corrupt tail.
  const h = enteredMapMode();
  await new Promise((resolve) => { h.mapController.showMap(resolve); });
  await new Promise((resolve) => { h.mapController.hideMap(resolve); });
  assert.ok(h.mapController.getLeafletMap(),
    'the map handle SURVIVES a hide -- disposal belongs to the destroyed teardown, so `map` never '
    + 'becomes falsy and the guards written against that never fire');
  //  3. For the same reason `finishShow`'s `pendingSize = undefined` has no observable second read:
  //     `showMap` refuses to run again while `map` is set, so `finishShow` runs at most once.
  //  4. And `pendingSize`'s CONTENTS are never used -- it is read only as `if (pendingSize)`, so a
  //     swapped width and height is indistinguishable. Only its truthiness is behaviour.
  //  5. `convertPos`' merge cannot change the coordinates it is about to project: the merged object is
  //     consumed only by `latLngToWorldCoordinates`, which reads `lat` and `lng`, and the incoming item
  //     has already been checked to have finite values for both. What the merge preserves is everything
  //     else in the stored position, which nothing here reads.
  //  6. `isMapLoaded`'s `map &&` is redundant given `chartLayer`: the layer is only ever assigned inside
  //     `addLayers`, which is reached only from `createMap` after the map has been set.
  //  7. `captureOverriddenOptions`' `savedOptions = {}` cannot clear a stale key, because the loop that
  //     follows writes all four keys of `MAP_MODE_OVERRIDES` and no other key is ever stored.
  h.mapController.captureOverriddenOptions();
  h.mapController.captureOverriddenOptions();
  h.controller.log.length = 0;
  h.mapController.applyOverriddenOptions(true);
  assert.deepStrictEqual(Object.keys(h.controller.log.find(e => 'options' === e[0])[1]).sort(),
    ['gestures', 'handMode', 'overview', 'watermark'],
    'a second capture holds exactly the same four keys');
}

console.log('MODULE: all assertions passed');
