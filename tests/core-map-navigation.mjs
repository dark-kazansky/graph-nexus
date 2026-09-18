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
import { createMapNavigation } from '../src/core/mapNavigation.js';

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
const mapOf = ({
  zoom = 5, minZoom = 0, maxZoom = 20, needsChange = true,
  // Overrides for the two probes `boundsNeedChange` and `centerNeedsChange` consult. The `needsChange`
  // shorthand drives both together, which is enough for the two coarse paths through `fitMapToBounds` and
  // no use at all for the arithmetic *inside* the probes: with `needsChange` true the zoom comparison
  // short-circuits before the centre offset is ever looked at, and with it false the offset is zero. So
  // `boundsZoom` and `centerOffset` are separable, and the cases that reach the offset expression at all
  // set `boundsZoom` equal to the current zoom.
  boundsZoom, centerOffset,
} = {}) => {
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
    // `zoomIn` and `zoomOut` MOVE THE ZOOM, as Leaflet's do. Without that the module's `return
    // map.getZoom() / map.getMaxZoom()` reads the same value before and after the command, so the claim
    // that it is read *after* the command was issued could not be tested at all.
    zoomIn(step, animation) {
      calls.push(['zoomIn', step, animation]);
      state.zoom = Math.min(maxZoom, state.zoom + step);
    },
    zoomOut(step, animation) {
      calls.push(['zoomOut', step, animation]);
      state.zoom = Math.max(minZoom, state.zoom - step);
    },
    fitBounds(bounds, eventOptions) { calls.push(['fitBounds', bounds, eventOptions]); },
    setView(center, next, eventOptions) { calls.push(['setView', center, next, eventOptions]); },
    panBy(offset, animation) { calls.push(['panBy', offset, animation]); },
    panInsideBounds(bounds, animation) { calls.push(['panInsideBounds', bounds, animation]); },

    // The private Leaflet helpers `centerNeedsChange` reaches into. Recovered as part of the port. Both
    // RECORD their arguments: the centre `_limitCenter` receives is the midpoint `boundsNeedChange`
    // computes, and it is the only place that arithmetic is observable.
    _limitCenter(center, atZoom, maxBounds) {
      calls.push(['_limitCenter', center, atZoom, maxBounds]);
      return center;
    },
    _getCenterOffset(center) {
      calls.push(['_getCenterOffset', center]);
      const offset = centerOffset || (state.needsChange ? { x: 10, y: 0 } : { x: 0, y: 0 });
      return { floor: () => offset };
    },
    getBoundsZoom(bounds, inside, padding) {
      calls.push(['getBoundsZoom', bounds, inside, padding]);
      if (boundsZoom !== undefined) return boundsZoom;
      return state.needsChange ? state.zoom + 1 : state.zoom;
    },
    project: (point, atZoom) => (calls.push(['project', point, atZoom]), {
      x: point.lng * 100,
      y: point.lat * 100,
      atZoom,
      add(other) { return { x: this.x + other.x, y: this.y + other.y, divideBy: this.divideBy }; },
      divideBy(by) { return { x: this.x / by, y: this.y / by }; },
    }),
    unproject: point => (calls.push(['unproject', point]), latLng(point.y / 100, point.x / 100)),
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
  // THE PADDING GIVEN TO THE PROBE IS DOUBLE the padding given to `fitBounds`. Two different figures for
  // one option, which reads like a mistake and is not: `fitBounds`'s `padding` is applied on each side, so
  // the probe -- which asks "what zoom would frame this?" -- has to account for both sides at once. The
  // probe argument is asserted directly, because it does not reach any observable outcome through the
  // double and nothing downstream would notice if it were wrong.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map, options: { padding: 7 } });
  navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], false);
  const [, probedBounds, inside, probePadding] = map.find('getBoundsZoom');
  assert.deepStrictEqual(probePadding, { x: 14, y: 14 }, 'twice the 7 given to fitBounds');
  assert.deepStrictEqual(map.find('fitBounds')[2].padding, [7, 7], 'which is itself unscaled');
  // The second argument is `inside: false` -- "the smallest zoom that CONTAINS the bounds", not "the
  // largest that fits inside it". `true` would answer a different question and pick a closer zoom.
  assert.strictEqual(inside, false);
  assert.strictEqual(probedBounds, map.find('fitBounds')[1], 'the same bounds object it then fits');
  // The zoom comparison SHORT-CIRCUITS: once the probe zoom disagrees with the current one there is nothing
  // to learn from the centre, so neither corner is projected. Dropping that guard would reach the same
  // answer -- `centerNeedsChange` re-tests the identical condition on its first line -- but would project
  // two corners and unproject a midpoint to get there, every frame of a fit-on-update chart.
  assert.strictEqual(map.names().includes('project'), false, 'no corner was projected');
  assert.strictEqual(map.names().includes('unproject'), false);
  assert.strictEqual(map.names().includes('_limitCenter'), false);

  // With no padding option the probe gets 0, not NaN -- `2 * undefined` would be NaN and Leaflet rejects it.
  const bare = mapOf({ needsChange: true });
  const bareNav = navigationOf({ map: bare, options: {} });
  bareNav.navigation.fitMapToBounds([latLng(51, -1), latLng(52, 1)], false);
  assert.deepStrictEqual(bare.find('getBoundsZoom')[3], { x: 0, y: 0 });
}
{
  // THE MIDPOINT. When the probe zoom AGREES with the current zoom, `boundsNeedChange` goes on to project
  // both corners, average them and unproject the result, and hands that centre to `centerNeedsChange`. The
  // double's `_limitCenter` records what it received, which is the only place that arithmetic is visible.
  //
  // Bounds SW(10, 20), NE(30, 40). The double projects to {x: lng * 100, y: lat * 100}, so SW is
  // {x: 2000, y: 1000} and NE is {x: 4000, y: 3000}; the sum is {x: 6000, y: 4000}; halved it is
  // {x: 3000, y: 2000}; unprojected that is {lat: 20, lng: 30} -- the true centre. Dividing by 1 instead
  // would give {lat: 40, lng: 60} and omitting the second corner {lat: 5, lng: 10}, both off the bounds
  // entirely.
  const map = mapOf({ zoom: 6, boundsZoom: 6, centerOffset: { x: 0, y: 0 } });
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.fitMapToBounds([latLng(10, 20), latLng(30, 40)], false, () => { called += 1; });
  const [, center, atZoom, maxBounds] = map.find('_limitCenter');
  assert.deepStrictEqual(center, latLng(20, 30), 'the midpoint of the projected corners');
  assert.strictEqual(atZoom, 6, 'probed at the zoom the bounds would need, not at some other zoom');
  assert.strictEqual(maxBounds, null, "and the map's own maxBounds option is passed through");
  assert.strictEqual(called, 1, 'a zero offset at a matching zoom means no move is needed');
  assert.strictEqual(map.names().includes('fitBounds'), false);
}
{
  // THE CENTRE OFFSET IS AN `||`, so a shift on EITHER axis alone means the map must move. Both axes are
  // exercised separately: with `&&` the x-only case would report no change needed, and with an x-only test
  // the y-only case would.
  for (const offset of [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }]) {
    const map = mapOf({ zoom: 6, boundsZoom: 6, centerOffset: offset });
    const { navigation } = navigationOf({ map });
    let called = 0;
    navigation.fitMapToBounds([latLng(10, 20), latLng(30, 40)], false, () => { called += 1; });
    assert.ok(map.find('fitBounds'), `offset ${JSON.stringify(offset)} needs a move`);
    assert.strictEqual(called, 0, 'so the callback waits for moveend');
  }
  // ...and a zero offset on both axes does not.
  const still = mapOf({ zoom: 6, boundsZoom: 6, centerOffset: { x: 0, y: 0 } });
  const stillNav = navigationOf({ map: still });
  stillNav.navigation.fitMapToBounds([latLng(10, 20), latLng(30, 40)], false);
  assert.strictEqual(still.names().includes('fitBounds'), false);
}
{
  // `centerNeedsChange`'s OWN zoom guard, reached from the no-bounds branch where there is no outer guard to
  // stand in for it. The map is at zoom 5 and the reset target is zoom 2, so the zoom alone forces the move
  // even though the centre offset is zero. Without this fixture the guard is only ever reached with the
  // zooms already equal, and dropping it entirely survives.
  const map = mapOf({ zoom: 5, needsChange: false });
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.fitMapToBounds([], false, () => { called += 1; });
  const setView = map.find('setView');
  assert.ok(setView, 'a zoom mismatch alone forces the reset');
  assert.strictEqual(setView[2], 2);
  assert.strictEqual(called, 0, 'and the callback waits, rather than firing synchronously');
  // The guard SHORT-CIRCUITS: it returns before touching Leaflet's private centre helpers at all, so a
  // mismatched zoom costs no projection work.
  assert.strictEqual(map.names().includes('_limitCenter'), false);
  assert.strictEqual(map.names().includes('_getCenterOffset'), false);
}
{
  // ...and with the zooms EQUAL the same branch does reach the helpers, which is what makes the assertion
  // above a claim about the guard rather than about the helpers being unreachable from here.
  const map = mapOf({ zoom: 2, needsChange: false });
  const { navigation } = navigationOf({ map });
  let called = 0;
  navigation.fitMapToBounds([], false, () => { called += 1; });
  assert.deepStrictEqual(map.find('_limitCenter')[1], latLng(0, 0), 'the reset centre was probed');
  assert.strictEqual(map.find('_limitCenter')[2], 2, 'at the reset zoom');
  assert.strictEqual(called, 1, 'already there, so the callback is synchronous');
  assert.strictEqual(map.names().includes('setView'), false);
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
  // ...and the OTHER axis, which is the case the fixture above cannot cover. A ROW of nodes at one latitude
  // has a zero latitude span and a real longitude span, and is likewise not inflated. Both orientations are
  // needed: with only the column case, reducing the test to `north === south` would pass.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  navigation.fitMapToBounds([latLng(10, 20), latLng(10, 40)], false);
  const [, bounds] = map.find('fitBounds');
  assert.strictEqual(bounds.getNorth(), 10, 'not inflated');
  assert.strictEqual(bounds.getSouth(), 10);
  assert.strictEqual(bounds.getWest(), 20);
  assert.strictEqual(bounds.getEast(), 40);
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
{
  // The three rejections that a plain non-object fixture cannot witness, because a string, a number or a
  // bare `Date` is turned away by the coordinate clauses anyway. Only a value that would pass EVERY OTHER
  // clause makes the clause under test load-bearing, so each of these carries `lat` and `lng` on it.
  const trickyDate = new Date();
  trickyDate.lat = 51.5;
  trickyDate.lng = -0.1;
  const trickyArray = [];
  trickyArray.lat = 51.5;
  trickyArray.lng = -0.1;
  const trickyFn = () => {};
  trickyFn.lat = 51.5;
  trickyFn.lng = -0.1;
  const tricky = [
    ['Date with coordinates', trickyDate],
    ['array with coordinates', trickyArray],
    ['function with coordinates', trickyFn],
  ];
  for (const [label, pos] of tricky) {
    const map = mapOf({ needsChange: true });
    const { navigation } = navigationOf({ map });
    let called = 0;
    navigation.zoom('fit', false, undefined, [{ id: 'n', type: 'node', pos }], undefined,
      () => { called += 1; });
    assert.strictEqual(map.names().includes('fitBounds'), false,
      `${label} is still rejected -- the explicit clause is what does it`);
    assert.strictEqual(called, 1, `${label}: and the callback fired synchronously`);
  }
}
{
  // `item?.pos` is OPTIONAL, so a null or undefined entry in the item list is skipped rather than throwing.
  // A caller's selection or item list can contain a hole after a deletion, so this is a real state, and it
  // is the only fixture that distinguishes `item?.pos` from `item.pos`.
  const map = mapOf({ needsChange: true });
  const { navigation } = navigationOf({ map });
  assert.doesNotThrow(() => navigation.zoom(
    'fit', false, undefined, [null, geoNode('a', 10, 20), undefined, geoNode('b', 30, 40)],
    undefined, undefined,
  ));
  const [, bounds] = map.find('fitBounds');
  assert.strictEqual(bounds.getSouth(), 10, 'the real nodes were still fitted');
  assert.strictEqual(bounds.getNorth(), 30);
  // And a list of nothing but holes is simply empty.
  const empty = mapOf({ needsChange: true });
  const emptyNav = navigationOf({ map: empty });
  let called = 0;
  assert.doesNotThrow(() => emptyNav.navigation.zoom(
    'fit', false, undefined, [null, undefined], undefined, () => { called += 1; },
  ));
  assert.strictEqual(empty.names().includes('fitBounds'), false);
  assert.strictEqual(called, 1);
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
  // The double's `zoomIn` moves the zoom by the step, as Leaflet's does, so 10 becomes 11 out of a maximum
  // of 20 -- and 0.55 rather than 0.5 is what shows the read happens after the command, not before.
  const map = mapOf({ zoom: 10, maxZoom: 20, minZoom: 0 });
  const { navigation } = navigationOf({ map });
  assert.strictEqual(navigation.zoom('in', false, undefined, undefined, undefined, undefined), 0.55,
    'the RESULTING position on the zoom scale, not the previous one');
  // And it is returned on EVERY command, including an unrecognised one that does nothing -- which is now
  // the way to read back the current fraction without moving.
  assert.strictEqual(navigation.zoom('nonsense', false, undefined, undefined, undefined, undefined), 0.55);
  assert.strictEqual(map.names().filter(name => name === 'zoomIn').length, 1,
    'the unrecognised command really did nothing');
  assert.strictEqual(navigation.zoom(undefined, false, undefined, undefined, undefined, undefined), 0.55);
  // ...and zooming out moves it back, so the divisor really is the maximum and the numerator really is live.
  assert.strictEqual(navigation.zoom('out', false, undefined, undefined, undefined, undefined), 0.5);
}
{
  // PRESERVED DEFECT: `zoom` DROPS THE CALLBACK on an unrecognised command. The artifact's `zoom` is a
  // `switch` with no `default`, so a command it does not know falls out of the chain entirely -- and unlike
  // `pan`, `onMoveEnd` sits *inside* the `in`/`out` arm rather than above the dispatch, so nothing is
  // registered either. The caller is left holding a callback that will never be invoked, with no listener
  // to explain why. Both halves are asserted, from both sides, so neither a "call it synchronously" fix nor
  // a "register a listener anyway" fix can be applied without this failing first.
  for (const command of ['nonsense', undefined, null, '', 'IN', 'Fit', 'zoomIn']) {
    const map = mapOf();
    const { navigation } = navigationOf({ map });
    let called = 0;
    navigation.zoom(command, false, 100, undefined, undefined, () => { called += 1; });
    assert.strictEqual(called, 0,
      `${JSON.stringify(command)}: the callback is dropped, not called synchronously`);
    assert.strictEqual(map.listenerCount('moveend'), 0,
      `${JSON.stringify(command)}: and no moveend listener is registered either`);
    assert.strictEqual(map.names().includes('on'), false);
    // Settling the map does not rescue it: there is nothing registered to fire.
    map.settle();
    assert.strictEqual(called, 0, 'still never called');
  }
  // The commands are matched by EXACT string equality, which is what makes the casing cases above land in
  // the dropped-callback path rather than in a normalising branch that does not exist.
  const control = mapOf();
  const { navigation } = navigationOf({ map: control });
  let controlCalls = 0;
  navigation.zoom('in', false, 100, undefined, undefined, () => { controlCalls += 1; });
  assert.strictEqual(control.listenerCount('moveend'), 1, 'a recognised command DOES register');
  control.settle();
  assert.strictEqual(controlCalls, 1);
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
  // `height` EXCLUDES HIDDEN NODES too, through the same `collect` guard -- on both routes in. The hidden
  // node is the northernmost in each fixture, so if it were counted it would dominate the bounds; the
  // surviving node is alone, giving the ±0.01 degenerate inflation, which is the signature that says
  // "one candidate".
  const viaItems = mapOf({ needsChange: true });
  const itemsNav = navigationOf({ map: viaItems });
  itemsNav.navigation.zoom('height', false, undefined, [
    geoNode('visible', 40, 1),
    geoNode('hidden', 90, 2, { hi: true }),
  ], undefined, undefined);
  const [, itemBounds] = viaItems.find('fitBounds');
  assert.ok(Math.abs(itemBounds.getNorth() - 40.01) < 1e-9, 'the hidden node at 90 was not counted');
  assert.ok(Math.abs(itemBounds.getSouth() - 39.99) < 1e-9);

  const viaChart = mapOf({ needsChange: true });
  const chartNav = navigationOf({
    map: viaChart,
    chart: chartOf({ nodes: [geoNode('visible', 40, 1), geoNode('hidden', 90, 2, { hi: true })] }),
  });
  chartNav.navigation.zoom('height', false, undefined, undefined, undefined, undefined);
  const [, chartBounds] = viaChart.find('fitBounds');
  assert.ok(Math.abs(chartBounds.getNorth() - 40.01) < 1e-9, 'and on the chart-walk route as well');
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
  // PRESERVED DEFECT, the `pan` half. An empty selection pans nothing, but `onMoveEnd` is called ABOVE the
  // dispatch, so a one-shot `moveend` listener has already been registered for a move that will never
  // happen. The caller waits forever and the map carries a stale listener that will fire on the user's next
  // unrelated pan and resolve the wrong gesture.
  //
  // The contrast with the `zoom` arm above is the reason both are pinned: same symptom for the caller,
  // opposite internal state, so a single "always call the callback" repair would have to address both and
  // would break these two assertions in different ways.
  const map = mapOf();
  const { navigation } = navigationOf({ map, chart: chartOf({ selection: [] }) });
  let called = 0;
  navigation.pan('selection', false, undefined, () => { called += 1; });
  assert.strictEqual(map.names().includes('panInsideBounds'), false, 'nothing panned');
  assert.strictEqual(called, 0, 'and the callback was not called synchronously');
  assert.strictEqual(map.listenerCount('moveend'), 1,
    'yet a one-shot listener is registered, waiting for a move that never comes');
  // The stale listener resolves the NEXT move, whatever caused it -- which is the concrete harm.
  navigation.panBy([1, 1], {});
  map.settle();
  assert.strictEqual(called, 1, 'fired by an unrelated later move');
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
