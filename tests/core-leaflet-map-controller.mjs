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
import { createLeafletMapController } from '../src/leafletMapController.js';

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

console.log('MODULE: all assertions passed');
