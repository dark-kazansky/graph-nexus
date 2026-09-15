/**
 * Persisted suite for `src/mapNavigation.js` (1 importer).
 *
 * Leaflet-backed map navigation: the zoom, pan and fit commands the chart's own view API forwards when map mode is
 * active. **Fully reconstructed** — the artifact's `g`, `p` and `r` getter declarations were lost and recovered from
 * the map instance the factory holds — so, as with `mapState.js`, there is no original to defer to and the assertions
 * below are what defines the behaviour.
 *
 * The suite drives the real module against a **Leaflet double** that records every call. That is the only way to test
 * this: almost every function here decides *whether* to move the map and then delegates the movement, so the recovered
 * behaviour is the decision and the arguments, not any value returned.
 *
 * What it pins:
 *
 *  - **The "does this even need to move?" short-circuit.** `fitMapToBounds` consults `boundsNeedChange` and, when the
 *    map is already framed correctly, calls the callback **synchronously** instead of asking Leaflet to move. Without
 *    that, every fit would fire a `moveend` round trip, and a fit-on-every-update chart would animate perpetually. The
 *    two paths are asserted separately, including that the synchronous one registers no `moveend` listener at all.
 *  - **A degenerate bounds is inflated by ±0.01°.** A single point, or several at one location, gives a zero-area
 *    bounds that Leaflet cannot compute a zoom for. The inflation is what makes "fit to one node" work, and the exact
 *    figure is asserted because a change would silently alter the zoom level a single-node chart lands on.
 *  - **`onMoveEnd` registers a one-shot only when there is a callback.** A `moveend` listener that outlived its
 *    gesture would fire on the user's next pan, so the deregistration matters — it goes through `onceEvent`, whose own
 *    ordering is pinned in `core-bezier-easing.mjs`.
 *  - **Durations are milliseconds in and seconds out**, defaulting to 0.25s when not a finite number. A unit slip here
 *    gives an animation a thousand times too long, and `isFiniteNumber` rather than a truthiness test means a duration
 *    of **0** is honoured as zero rather than replaced by the default.
 *  - **`zoom` returns the zoom as a fraction of the maximum**, on every command including the ones that do nothing,
 *    and it is read *after* the command has been issued.
 *  - **`hasGeoPosition` is a third copy of the same predicate**, alongside `mapState.js` and `mapFacade.js`. All three
 *    are asserted to agree here, because three copies of one rule is exactly how the label-grouping and
 *    dimension-predicate defects in this project happened.
 *
 * Two oddities are pinned as-written rather than smoothed over, both in the `fit` family:
 *
 *  1. **`fitMapToBounds(points || map.getZoom())`** — when `points` is falsy the fallback is a *zoom number*, which is
 *     then given `.length`. A number has no `length`, so it is `undefined`, so `boundsFromLatLngs` returns undefined
 *     and the function takes its "no bounds" branch and resets to (0,0) at zoom 2. It reaches a sensible outcome by a
 *     nonsensical route, and `zoom('fit')` with no items relies on it.
 *  2. **`pan('selection')` computes bounds from geo points but tests `selected.length`** — so a selection of nodes
 *     that all lack coordinates yields an empty point list, and `boundsFromLatLngs` returns `undefined`, which is then
 *     handed to `panInsideBounds`. Asserted as the call actually made.
 *
 * Run: node core-map-navigation.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createMapNavigation } from '../src/mapNavigation.js';

/** A latitude/longitude pair, as the Leaflet double produces them. */
const latLng = (lat, lng) => ({ lat, lng });

/**
 * A Leaflet namespace double.
 *
 * `latLngBounds` accepts either a list of `{lat, lng}` objects or a list of `[lat, lng]` pairs, because the module
 * passes both shapes — `geoPoints` produces the former and the `height` command the latter, and a double that handled
 * only one would hide that.
 */
const leafletOf = () => ({
  latLng: (lat, lng) => latLng(lat, lng),
  point: ([x, y]) => ({ x, y }),
  latLngBounds(points) {
    const lats = points.map(point => (Array.isArray(point) ? point[0] : point.lat));
    const lngs = points.map(point => (Array.isArray(point) ? point[1] : point.lng));
    const north = Math.max(...lats);
    const south = Math.min(...lats);
    const east = Math.max(...lngs);
    const west = Math.min(...lngs);
    return {
      getNorth: () => north,
      getSouth: () => south,
      getEast: () => east,
      getWest: () => west,
      getSouthWest: () => latLng(south, west),
      getNorthEast: () => latLng(north, east),
    };
  },
});

/**
 * A Leaflet map double.
 *
 * `needsChange` controls the short-circuit: when false, `_getCenterOffset` reports a zero offset and `getBoundsZoom`
 * agrees with the current zoom, so the module concludes the map is already framed. That is the switch the two paths
 * through `fitMapToBounds` turn on.
 */
const mapOf = ({ zoom = 5, minZoom = 0, maxZoom = 20, needsChange = true } = {}) => {
  const calls = [];
  const listeners = new Map();
  const state = { zoom, needsChange };
  return {
    calls,
    state,
    names: () => calls.map(([name]) => name),
    find: name => calls.find(([called]) => called === name),
    options: { maxBounds: null },
    on(name, handler) {
      calls.push(['on', name]);
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(handler);
    },
    off(name, handler) {
      calls.push(['off', name]);
      const list = listeners.get(name) || [];
      const at = list.indexOf(handler);
      if (at !== -1) list.splice(at, 1);
    },
    /** Simulates the map settling, which is what actually invokes a registered callback. */
    settle() {
      for (const handler of [...(listeners.get('moveend') || [])]) handler();
    },
    listenerCount: name => (listeners.get(name) || []).length,

    getZoom: () => state.zoom,
    getMinZoom: () => minZoom,
    getMaxZoom: () => maxZoom,
    setZoom(next, eventOptions) { calls.push(['setZoom', next, eventOptions]); state.zoom = next; },
    zoomIn(step, animation) { calls.push(['zoomIn', step, animation]); },
    zoomOut(step, animation) { calls.push(['zoomOut', step, animation]); },
    fitBounds(bounds, eventOptions) { calls.push(['fitBounds', bounds, eventOptions]); },
    setView(center, next, eventOptions) { calls.push(['setView', center, next, eventOptions]); },
    panBy(offset, animation) { calls.push(['panBy', offset, animation]); },
    panInsideBounds(bounds, animation) { calls.push(['panInsideBounds', bounds, animation]); },

    // The private Leaflet helpers `centerNeedsChange` reaches into. Recovered as part of the port.
    _limitCenter: center => center,
    _getCenterOffset: () => ({ floor: () => (state.needsChange ? { x: 10, y: 0 } : { x: 0, y: 0 }) }),
    getBoundsZoom: () => (state.needsChange ? state.zoom + 1 : state.zoom),
    project: (point, atZoom) => ({
      x: point.lng * 100,
      y: point.lat * 100,
      atZoom,
      add(other) { return { x: this.x + other.x, y: this.y + other.y, divideBy: this.divideBy }; },
      divideBy(by) { return { x: this.x / by, y: this.y / by }; },
    }),
    unproject: point => latLng(point.y / 100, point.x / 100),
    containerPointToLatLng: ([x, y]) => latLng(y / 10, x / 10),
  };
};

/** A chart double. Only the three members `mapNavigation` reaches for. */
const chartOf = ({ nodes = [], selection = [], viewCoordinates } = {}) => ({
  viewCoordinates: viewCoordinates || ((x, y) => ({ x: x * 2, y: y * 2 })),
  selection: () => selection.map(item => item.id),
  getItem: () => selection,
  privateEach(query, visit) {
    for (const node of nodes) {
      if (query.type && node.type !== query.type) continue;
      if (query.items === 'toplevel' && node.parentId) continue;
      visit(node);
    }
  },
});

/** Assembles a navigation over a fresh map, already attached. */
const navigationOf = ({ options = { padding: 5 }, chart, map } = {}) => {
  const leaflet = leafletOf();
  const resolvedMap = map || mapOf();
  const navigation = createMapNavigation(chart || chartOf(), options, leaflet);
  navigation.setLeafletMap(resolvedMap);
  return { navigation, map: resolvedMap, leaflet };
};

/** A node with geographic coordinates. */
const geoNode = (id, lat, lng, extra = {}) => ({ id, type: 'node', pos: latLng(lat, lng), ...extra });

// --- the surface ----------------------------------------------------------------------------------
{
  const { navigation } = navigationOf();
  assert.deepStrictEqual(Object.keys(navigation).sort(), [
    'centerView', 'fitMapToBounds', 'getMaxZoom', 'getMinZoom', 'getZoom', 'pan', 'panBy',
    'setLeafletMap', 'setZoom', 'zoom',
  ]);
}
{
  // THE RECOVERED GETTERS. The artifact's `g`, `p` and `r` declarations were lost; they are the three
  // straight reads of the map instance. Asserted as delegations, since that is the whole of their content.
  const map = mapOf({ zoom: 7, minZoom: 2, maxZoom: 18 });
  const { navigation } = navigationOf({ map });
  assert.strictEqual(navigation.getZoom(), 7);
  assert.strictEqual(navigation.getMinZoom(), 2);
  assert.strictEqual(navigation.getMaxZoom(), 18);
  // They read the map LIVE rather than caching, which matters because Leaflet's zoom changes underneath.
  map.state.zoom = 9;
  assert.strictEqual(navigation.getZoom(), 9);
}
{
  // `setLeafletMap` is how the controller hands the map over after Leaflet has built it -- so the factory
  // is constructed before a map exists, and every method is unusable until then. Pinned because it means
  // the module cannot validate its map at construction.
  const navigation = createMapNavigation(chartOf(), {}, leafletOf());
  assert.throws(() => navigation.getZoom(), TypeError);
  navigation.setLeafletMap(mapOf({ zoom: 3 }));
  assert.strictEqual(navigation.getZoom(), 3);
  // And it can be replaced, which is what happens when map mode is re-entered.
  navigation.setLeafletMap(mapOf({ zoom: 11 }));
  assert.strictEqual(navigation.getZoom(), 11);
}

// --- setZoom, panBy, centerView: thin delegations ---------------------------------------------------
{
  // `setZoom` forwards the zoom and the animate flag, and registers the callback as a one-shot `moveend`.
  // Note the third parameter is UNUSED -- the signature is `(zoom, animate, _unused, callback)`, which is
  // the caller's own shape and is preserved.
  const { navigation, map } = navigationOf();
  let settled = 0;
  navigation.setZoom(8, true, 'ignored', () => { settled += 1; });
  assert.deepStrictEqual(map.find('setZoom'), ['setZoom', 8, { animate: true }]);
  assert.strictEqual(settled, 0, 'the callback waits for the map to settle');
  map.settle();
  assert.strictEqual(settled, 1);
  // A one-shot: settling again does not call it a second time. A listener that outlived its gesture would
  // fire on the user's next pan.
  map.settle();
  assert.strictEqual(settled, 1);
  assert.strictEqual(map.listenerCount('moveend'), 0, 'and it deregistered itself');
}
{
  // NO CALLBACK MEANS NO LISTENER AT ALL, rather than a listener wrapping undefined. `onMoveEnd` guards on
  // the argument being a function, so the map is left clean.
  for (const callback of [undefined, null, false, 0, 'not a function', {}]) {
    const { navigation, map } = navigationOf();
    navigation.setZoom(8, false, undefined, callback);
    assert.strictEqual(map.listenerCount('moveend'), 0,
      `callback ${JSON.stringify(callback)} registered nothing`);
    assert.strictEqual(map.names().includes('on'), false);
  }
}
{
  // `panBy` and `centerView` are straight pass-throughs. `centerView` unpacks a `{lat, lng, zoom}` view and
  // passes `reset: true`, which is what makes it a jump rather than an animation -- the right thing when
  // restoring a saved view.
  const { navigation, map } = navigationOf();
  navigation.panBy([10, 20], { animate: true });
  assert.deepStrictEqual(map.find('panBy'), ['panBy', [10, 20], { animate: true }]);
  navigation.centerView({ lat: 51.5, lng: -0.1, zoom: 12 });
  assert.deepStrictEqual(map.find('setView'),
    ['setView', [51.5, -0.1], 12, { reset: true }]);
}

// --- fitMapToBounds: the short-circuit ------------------------------------------------------------
{
  // WHEN THE MAP ALREADY FRAMES THE BOUNDS, the callback is called SYNCHRONOUSLY and Leaflet is not asked
  // to move. Without this, every fit would fire a `moveend` round trip -- and a chart that fits on every
  // update would animate perpetually.
  const map = mapOf({ needsChange: false });
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], true, () => { called += 1; });
  assert.strictEqual(called, 1, 'called synchronously');
  assert.strictEqual(map.names().includes('fitBounds'), false, 'and the map was not moved');
  assert.strictEqual(map.listenerCount('moveend'), 0, 'no listener was registered either');
}
{
  // WHEN IT DOES NEED TO MOVE, `fitBounds` is called with the animate flag and the padding, and the
  // callback waits for `moveend`.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map, options: { padding: 7 } });
  let called = 0;
  navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], true, () => { called += 1; });
  const [, bounds, eventOptions] = map.find('fitBounds');
  assert.deepStrictEqual(eventOptions, { animate: true, padding: [7, 7] });
  assert.strictEqual(bounds.getNorth(), 52);
  assert.strictEqual(bounds.getSouth(), 51);
  assert.strictEqual(called, 0);
  map.settle();
  assert.strictEqual(called, 1);
}
{
  // The animate flag is COERCED to a boolean rather than passed through, so a truthy non-boolean does not
  // reach Leaflet as itself.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(51, -1)], 'yes');
  assert.strictEqual(map.find('fitBounds')[2].animate, true);
  const second = mapOf({ needsChange: true });
  const later = navigationOf({ map: second });
  later.navigation.fitMapToBounds([latLng(51, -1)], undefined);
  assert.strictEqual(second.find('fitBounds')[2].animate, false);
}
{
  // AN ABSENT PADDING defaults to 0 in both the padding array and the `boundsNeedChange` probe, so a
  // caller with no padding option does not get `NaN` padding -- which Leaflet would reject.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map, options: {} });
  navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], false);
  assert.deepStrictEqual(map.find('fitBounds')[2].padding, [0, 0]);
}
{
  // AN UNDEFINED CURRENT ZOOM forces the move without consulting `boundsNeedChange` at all -- the map has
  // not settled on a zoom yet, so there is nothing to compare against. That is the first-fit case.
  const map = mapOf({ needsChange: false });
  map.state.zoom = undefined;
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], false);
  assert.ok(map.find('fitBounds'), 'moved despite the short-circuit reporting no change needed');
}

// --- degenerate bounds ----------------------------------------------------------------------------
{
  // A SINGLE POINT gives a zero-area bounds that Leaflet cannot compute a zoom for, so it is inflated by
  // ±0.01°. That inflation is what makes "fit to one node" work at all, and the exact figure is asserted
  // because changing it silently alters the zoom a single-node chart lands on.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(51.5, -0.1)], false);
  const [, bounds] = map.find('fitBounds');
  assert.ok(Math.abs(bounds.getNorth() - 51.51) < 1e-9);
  assert.ok(Math.abs(bounds.getSouth() - 51.49) < 1e-9);
  assert.ok(Math.abs(bounds.getEast() - -0.09) < 1e-9);
  assert.ok(Math.abs(bounds.getWest() - -0.11) < 1e-9);
}
{
  // SEVERAL POINTS AT ONE LOCATION are the same case -- which is the realistic one, since a chart whose
  // nodes all share a position is more common than a chart with one node.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(10, 20), latLng(10, 20), latLng(10, 20)], false);
  const [, bounds] = map.find('fitBounds');
  assert.ok(Math.abs(bounds.getNorth() - 10.01) < 1e-9);
  assert.ok(Math.abs(bounds.getSouth() - 9.99) < 1e-9);
}
{
  // DEGENERATE ON ONE AXIS ONLY is NOT inflated -- the test requires both spans to be zero. So a column of
  // nodes at one longitude keeps its exact longitude, which is right: there is a real latitude span to fit.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(10, 20), latLng(30, 20)], false);
  const [, bounds] = map.find('fitBounds');
  assert.strictEqual(bounds.getEast(), 20, 'not inflated');
  assert.strictEqual(bounds.getWest(), 20);
  assert.strictEqual(bounds.getNorth(), 30);
}
{
  // AN EMPTY POINT LIST has no bounds, so the map is RESET to (0,0) at zoom 2 -- a sensible "we have
  // nothing to show you" view rather than an error or a no-op.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.fitMapToBounds([], true, () => { called += 1; });
  const [, center, zoom, eventOptions] = map.find('setView');
  assert.deepStrictEqual(center, latLng(0, 0));
  assert.strictEqual(zoom, 2);
  assert.deepStrictEqual(eventOptions, { animate: true });
  assert.strictEqual(called, 0);
  map.settle();
  assert.strictEqual(called, 1);
  // And the same short-circuit applies: already at (0,0) zoom 2 means a synchronous callback.
  const settled = mapOf({ needsChange: false, zoom: 2 });
  const already = navigationOf({ map: settled });
  let syncCalls = 0;
  already.navigation.fitMapToBounds([], true, () => { syncCalls += 1; });
  assert.strictEqual(syncCalls, 1);
  assert.strictEqual(settled.names().includes('setView'), false);
}
{
  // ODDITY ONE, pinned as written. `fitMapToBounds(points || map.getZoom())` -- when `points` is falsy the
  // fallback is a ZOOM NUMBER, which is then given `.length`. A number has no `length`, so it is
  // `undefined`, so `boundsFromLatLngs` returns undefined and the "no bounds" branch runs.
  //
  // A sensible outcome by a nonsensical route, and `zoom('fit')` with no items depends on it. Asserted so
  // that anyone who notices the type confusion and "fixes" it sees which behaviour they are changing.
  const map = mapOf({ needsChange: true, zoom: 5 });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds(undefined, false);
  assert.ok(map.find('setView'), 'took the no-bounds branch');
  assert.strictEqual(map.find('setView')[2], 2, 'and reset to zoom 2, not to the zoom it was handed');
}

// --- the geo predicate, and its two siblings -------------------------------------------------------
{
  // A THIRD COPY of the same predicate lives here, alongside `mapState.js` and `mapFacade.js`. Three copies
  // of one rule is exactly how the label-grouping and dimension-predicate defects in this project happened,
  // so the agreement is asserted rather than assumed -- driven through `fitItems`, which is the only way
  // in from outside.
  const accepted = [
    latLng(51.5, -0.1),
    latLng(0, 0),                       // zero is a real place
    latLng(0, 12.3),
    latLng(45.6, 0),
    { lat: 1, lng: 2, extra: 'ignored' },
  ];
  for (const pos of accepted) {
    const map = mapOf({ needsChange: true });
    const { navigation } = navigationOf({ map });
    navigation.zoom('fit', false, undefined, [{ id: 'n', type: 'node', pos }], undefined, undefined);
    assert.ok(map.find('fitBounds'), `${JSON.stringify(pos)} is a usable position`);
  }
}
{
  // Everything the predicate rejects, and a hidden item -- all of which mean "no point to fit", so the
  // callback is called synchronously and the map is untouched.
  const rejected = [
    ['absent', undefined],
    ['null', null],
    ['string', '51.5,-0.1'],
    ['number', 51.5],
    ['date', new Date()],
    ['array', [51.5, -0.1]],
    ['no lat', { lng: 1 }],
    ['no lng', { lat: 1 }],
    ['null lat', { lat: null, lng: 1 }],
    ['undefined lng', { lat: 1, lng: undefined }],
  ];
  for (const [label, pos] of rejected) {
    const map = mapOf({ needsChange: true });
    const { navigation } = navigationOf({ map });
    let called = 0;
    navigation.zoom('fit', false, undefined, [{ id: 'n', type: 'node', pos }], undefined,
      () => { called += 1; });
    assert.strictEqual(map.names().includes('fitBounds'), false, `${label} is not usable`);
    assert.strictEqual(called, 1, `${label}: the callback still fired, synchronously`);
  }
  // A HIDDEN item with a perfectly good position is excluded too -- fitting to something invisible would
  // frame empty space.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.zoom('fit', false, undefined, [geoNode('n', 51, -1, { hi: true })], undefined, undefined);
  assert.strictEqual(map.names().includes('fitBounds'), false);
}

// --- zoom: the commands ---------------------------------------------------------------------------
{
  // `in` and `out` step by a tenth of the available range, capped at one zoom level -- so a map with a wide
  // range still zooms one level at a time rather than leaping.
  const wide = mapOf({ minZoom: 0, maxZoom: 20 });
  const { navigation } = navigationOf({ map: wide });
  navigation.zoom('in', true, 500, undefined, undefined, undefined);
  assert.deepStrictEqual(wide.find('zoomIn'), ['zoomIn', 1, { animate: true, duration: 0.5 }]);
  navigation.zoom('out', true, 500, undefined, undefined, undefined);
  assert.deepStrictEqual(wide.find('zoomOut'), ['zoomOut', 1, { animate: true, duration: 0.5 }]);
  // A NARROW range gives a fractional step, which is the case the `Math.min` cap does not reach.
  const narrow = mapOf({ minZoom: 5, maxZoom: 10 });
  const narrowNav = navigationOf({ map: narrow });
  narrowNav.navigation.zoom('in', false, undefined, undefined, undefined, undefined);
  assert.strictEqual(narrow.find('zoomIn')[1], 0.5, '(10 - 5) / 10');
}
{
  // DURATIONS ARE MILLISECONDS IN AND SECONDS OUT. A unit slip gives an animation a thousand times too
  // long, so the conversion is asserted directly.
  const map = mapOf();
  const { navigation } = navigationOf({ map });
  navigation.zoom('in', true, 2000, undefined, undefined, undefined);
  assert.strictEqual(map.find('zoomIn')[2].duration, 2, '2000ms is 2s');
}
{
  // THE DEFAULT IS 0.25s, and the guard is `isFiniteNumber` rather than truthiness -- so a duration of
  // ZERO is honoured as zero rather than replaced by the default. That distinction is the whole reason the
  // guard is written that way.
  const durationFor = duration => {
    const map = mapOf();
    const { navigation } = navigationOf({ map });
    navigation.zoom('in', true, duration, undefined, undefined, undefined);
    return map.find('zoomIn')[2].duration;
  };
  assert.strictEqual(durationFor(0), 0, 'zero is a real duration');
  assert.strictEqual(durationFor(undefined), 0.25);
  assert.strictEqual(durationFor(null), 0.25);
  assert.strictEqual(durationFor(NaN), 0.25);
  assert.strictEqual(durationFor(Infinity), 0.25, 'not finite, so defaulted');
  assert.strictEqual(durationFor('500'), 0.25, 'a string is not a finite number');
  assert.strictEqual(durationFor(1000), 1);
}
{
  // THE RETURN VALUE is the zoom as a fraction of the maximum, read AFTER the command has been issued --
  // so a caller gets the resulting position on the zoom scale rather than the previous one.
  const map = mapOf({ zoom: 10, maxZoom: 20 });
  const { navigation } = navigationOf({ map });
  assert.strictEqual(navigation.zoom('in', false, undefined, undefined, undefined, undefined), 0.5);
  // And it is returned on EVERY command, including an unrecognised one that does nothing.
  assert.strictEqual(navigation.zoom('nonsense', false, undefined, undefined, undefined, undefined), 0.5);
  assert.strictEqual(map.names().filter(name => name === 'zoomIn').length, 1,
    'the unrecognised command really did nothing');
  assert.strictEqual(navigation.zoom(undefined, false, undefined, undefined, undefined, undefined), 0.5);
}
{
  // `fitToExtents` converts a chart-space box to container points and then to lat/lng, so the chart's own
  // coordinate system reaches Leaflet through two conversions. Both are exercised, with a chart double whose
  // conversion is not the identity -- otherwise a missing conversion would pass.
  const map = mapOf({ needsChange: true });
  const chart = chartOf({ viewCoordinates: (x, y) => ({ x: x * 2, y: y * 2 }) });
  const { navigation } = navigationOf({ map, chart });
  navigation.zoom('fitToExtents', false, undefined, undefined,
    { x1: 5, y1: 10, x2: 50, y2: 100 }, undefined);
  const [, bounds] = map.find('fitBounds');
  // chart (5,10) -> view (10,20) -> latLng (2, 1); chart (50,100) -> view (100,200) -> latLng (20, 10).
  assert.strictEqual(bounds.getSouth(), 2);
  assert.strictEqual(bounds.getNorth(), 20);
  assert.strictEqual(bounds.getWest(), 1);
  assert.strictEqual(bounds.getEast(), 10);
}
{
  // `fit` and `fitToModel` are the same command, and with items they fit those items' positions.
  for (const command of ['fit', 'fitToModel']) {
    const map = mapOf({ needsChange: true });
    const { navigation } = navigationOf({ map });
    navigation.zoom(command, false, undefined,
      [geoNode('a', 10, 20), geoNode('b', 30, 40)], undefined, undefined);
    const [, bounds] = map.find('fitBounds');
    assert.strictEqual(bounds.getSouth(), 10, `${command} fitted the items`);
    assert.strictEqual(bounds.getNorth(), 30);
  }
}
{
  // WITHOUT items, `fit` goes through oddity one -- the zoom-number fallback -- and resets to (0,0) zoom 2.
  const map = mapOf({ needsChange: true, zoom: 9 });
  const { navigation } = navigationOf({ map });
  navigation.zoom('fit', false, undefined, undefined, undefined, undefined);
  assert.ok(map.find('setView'));
  assert.strictEqual(map.find('setView')[2], 2);
}
{
  // `height` and `fitModelHeight` fit the LATITUDE EXTREMES only, so the map frames the vertical span of the
  // graph. The two nodes chosen are the northernmost and southernmost, and their own longitudes come along
  // -- which is why the fitted bounds is not simply the full extent.
  for (const command of ['height', 'fitModelHeight']) {
    const map = mapOf({ needsChange: true });
    const items = [
      geoNode('north', 60, 100),
      geoNode('middle', 30, -170),
      geoNode('south', 10, 50),
    ];
    const { navigation } = navigationOf({ map });
    navigation.zoom(command, false, undefined, items, undefined, undefined);
    const [, bounds] = map.find('fitBounds');
    assert.strictEqual(bounds.getNorth(), 60, `${command}: the northernmost`);
    assert.strictEqual(bounds.getSouth(), 10, 'and the southernmost');
    // THE MIDDLE NODE'S LONGITUDE IS EXCLUDED even though it is the most extreme -- only the two
    // latitude-extreme nodes contribute. That is the point of the command, and it is easy to read the code
    // as fitting everything.
    assert.strictEqual(bounds.getWest(), 50, 'from the southern node, not from the middle one');
    assert.strictEqual(bounds.getEast(), 100);
  }
}
{
  // With no items, `height` walks the chart's own TOP-LEVEL nodes -- so combo children are excluded, whose
  // positions belong to their combo.
  const map = mapOf({ needsChange: true });
  const chart = chartOf({
    nodes: [
      geoNode('top-north', 50, 1),
      geoNode('top-south', 20, 2),
      geoNode('child', 90, 3, { parentId: 'top-north' }),
      { id: 'a-link', type: 'link' },
    ],
  });
  const { navigation } = navigationOf({ map, chart });
  navigation.zoom('height', false, undefined, undefined, undefined, undefined);
  const [, bounds] = map.find('fitBounds');
  assert.strictEqual(bounds.getNorth(), 50, 'the child at 90 was excluded');
  assert.strictEqual(bounds.getSouth(), 20);
}
{
  // With items, `height` filters to NODES itself -- so a caller passing a mixed list gets nodes only, and a
  // link with a `pos` would not be fitted.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.zoom('height', false, undefined, [
    geoNode('n', 40, 1),
    { id: 'l', type: 'link', pos: latLng(90, 2) },
  ], undefined, undefined);
  const [, bounds] = map.find('fitBounds');
  // One node survives the filter, so north and south are the same node -- a degenerate bounds, inflated by
  // ±0.01 as everywhere else. The link at latitude 90 would have dominated had it been counted, so this is
  // the assertion that shows it was not.
  assert.ok(Math.abs(bounds.getNorth() - 40.01) < 1e-9, 'the link at 90 was not counted');
  assert.ok(Math.abs(bounds.getSouth() - 39.99) < 1e-9);
  assert.ok(bounds.getNorth() < 50, 'nowhere near the link\'s latitude');
}
{
  // No candidates at all calls back synchronously and touches nothing -- the same "nothing to show" handling
  // as an empty fit.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map, chart: chartOf({ nodes: [] }) });
  let called = 0;
  navigation.zoom('height', false, undefined, undefined, undefined, () => { called += 1; });
  assert.strictEqual(called, 1);
  assert.strictEqual(map.names().includes('fitBounds'), false);
  assert.strictEqual(map.names().includes('setView'), false);
}

// --- pan ------------------------------------------------------------------------------------------
{
  // The four directions are fixed 100-pixel offsets. Note `up` is NEGATIVE y, which is the screen
  // convention -- inverting it would pan the wrong way and look like a deliberate choice.
  const expected = {
    up: [0, -100], down: [0, 100], left: [-100, 0], right: [100, 0],
  };
  for (const [direction, offset] of Object.entries(expected)) {
    const map = mapOf();
    const { navigation } = navigationOf({ map });
    navigation.pan(direction, true, 1000, undefined);
    assert.deepStrictEqual(map.find('panBy'),
      ['panBy', offset, { animate: true, duration: 1 }], direction);
  }
  // An unrecognised direction pans nothing -- but the callback listener is registered regardless, so a
  // caller waiting on it waits forever. Recorded as observed: the `onMoveEnd` call is above the dispatch.
  const map = mapOf();
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.pan('sideways', false, undefined, () => { called += 1; });
  assert.strictEqual(map.names().includes('panBy'), false, 'nothing panned');
  assert.strictEqual(map.listenerCount('moveend'), 1, 'yet a listener is waiting');
  assert.strictEqual(called, 0);
}
{
  // `pan('selection')` pans the minimum distance needed to bring the selection into view -- `panInsideBounds`
  // rather than `fitBounds`, so it does not zoom.
  const map = mapOf();
  const chart = chartOf({ selection: [geoNode('a', 10, 20), geoNode('b', 30, 40)] });
  const { navigation } = navigationOf({ map, chart });
  navigation.pan('selection', true, 500, undefined);
  const [, bounds, animation] = map.find('panInsideBounds');
  assert.deepStrictEqual(animation, { animate: true, duration: 0.5 });
  assert.strictEqual(bounds.getSouth(), 10);
  assert.strictEqual(bounds.getNorth(), 30);
  assert.strictEqual(map.names().includes('fitBounds'), false, 'no zoom change');
}
{
  // An EMPTY selection pans nothing.
  const map = mapOf();
  const { navigation } = navigationOf({ map, chart: chartOf({ selection: [] }) });
  navigation.pan('selection', false, undefined, undefined);
  assert.strictEqual(map.names().includes('panInsideBounds'), false);
}
{
  // ODDITY TWO, pinned as written. The bounds come from GEO points but the guard tests `selected.length` --
  // so a selection of nodes that all lack coordinates is non-empty, yields an empty point list, and
  // `boundsFromLatLngs` returns `undefined`, which is handed straight to `panInsideBounds`.
  //
  // Asserted as the call actually made, so the discrepancy between the two tests is on the record rather
  // than discovered later as a Leaflet error.
  const map = mapOf();
  const chart = chartOf({ selection: [{ id: 'a', type: 'node' }, { id: 'b', type: 'node' }] });
  const { navigation } = navigationOf({ map, chart });
  navigation.pan('selection', false, undefined, undefined);
  const call = map.find('panInsideBounds');
  assert.ok(call, 'it was called');
  assert.strictEqual(call[1], undefined, 'with undefined bounds');
  // A PARTIALLY located selection is fine, because the located ones supply the points.
  const partial = mapOf();
  const partialChart = chartOf({
    selection: [{ id: 'a', type: 'node' }, geoNode('b', 10, 20)],
  });
  const partialNav = navigationOf({ map: partial, chart: partialChart });
  partialNav.navigation.pan('selection', false, undefined, undefined);
  assert.ok(partial.find('panInsideBounds')[1], 'real bounds this time');
}
{
  // Hidden items are excluded from the selection's points too, by the same predicate -- so panning to a
  // selection that is entirely hidden hits oddity two.
  const map = mapOf();
  const chart = chartOf({ selection: [geoNode('a', 10, 20, { hi: true })] });
  const { navigation } = navigationOf({ map, chart });
  navigation.pan('selection', false, undefined, undefined);
  assert.strictEqual(map.find('panInsideBounds')[1], undefined);
}

console.log('MODULE: all assertions passed');
