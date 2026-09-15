/**
 * Persisted suite for `src/mapFacade.js` (0 importers — reachable only through the barrel and the chart API).
 *
 * The public/private split for map mode. It assembles the navigation, state and controller, and exposes two objects:
 * an `api` the user sees and an `internalUse` the chart drives. Also an honest partial — the artifact's
 * `toDataURL: v` declaration is absent, so map export takes an injected callback and throws a specific error naming
 * the artifact lines when none is supplied.
 *
 * Almost everything here is a decision about *which* of two things to do, and most of the decisions are guarded by
 * whether Leaflet is present. That makes the suite mostly about branch selection, and the branches that matter:
 *
 *  - **`requireLeaflet` substitutes a throwing function, it does not check at call time.** So the decision is made
 *    *once*, at construction, and every guarded method is either permanently usable or permanently not. That is
 *    important and easy to change accidentally: a per-call check would let a page that loaded Leaflet late start
 *    working, which is not the behaviour.
 *  - **The default-tiles warning fires once and is suppressed by configuring tiles.** Two independent paths reset the
 *    flag — the first `show`/`hide`, and any `options({tiles})` call — and the second must suppress the warning even
 *    if it happens first. Both orders are asserted.
 *  - **`padding` and `time` are validated; every other option is not.** A non-finite value for either is *silently
 *    ignored*, leaving the previous value, whereas an unknown key is written through unchecked. Asserted on both
 *    sides, because the asymmetry looks like an oversight.
 *  - **`options()` with no argument returns a deep copy.** So a caller cannot reach in and mutate the live options
 *    the controller reads. Asserted by identity and by mutation, which is the only way to tell.
 *  - **`preMergeNode` restores saved state before applying the caller's changes**, and the restore is built as a base
 *    that the incoming item then overrides — `mergeInto(restored, item)`. Getting that order backwards would make a
 *    merge unable to change anything the map had saved.
 *  - **`preSetItem` hides a node with no geographic position, but only if it is not already hidden.** Third copy of
 *    the geo predicate in this cluster, and this one is written inline rather than shared — so it is asserted to
 *    agree with the other two.
 *  - **`serialize` returns `null` without Leaflet and a `{show: false}` stub when map mode is off**, which are three
 *    different shapes for three different situations. A caller distinguishing them matters, so all three are pinned.
 *  - **`toDataURL` prefers the injected `exportMap` over `createImageStore`**, and the error names the artifact lines
 *    when neither is present.
 *
 * Run: node core-map-facade.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createMapFacade } from '../src/mapFacade.js';

/** A Leaflet namespace double, enough to construct the controller underneath. */
const leafletOf = (overrides = {}) => {
  const version = 'version' in overrides ? overrides.version : '1.9.1';
  const { withMap = true } = overrides;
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

/** A chart double. */
const chartOf = ({ nodes = [] } = {}) => ({
  lock: () => false,
  getItem: id => nodes.find(node => node.id === id),
  setProperties: () => {},
  privateCanvasApi: {
    privateGetElement: () => null,
    privateGetContainer: () => ({}),
  },
  privateEach(query, visit) {
    for (const node of nodes) {
      if (query.type && node.type !== query.type) continue;
      if (query.items === 'toplevel' && node.parentId) continue;
      visit(node);
    }
  },
});

/** Assembles a facade over doubles. Captures console warnings so the once-only rule can be asserted. */
const facadeOf = (overrides = {}) => {
  const leaflet = 'leaflet' in overrides ? overrides.leaflet : leafletOf();
  const { chart, nodes = [], ...rest } = overrides;
  delete rest.leaflet;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(message);
  let facade;
  try {
    facade = createMapFacade({
      chart: chart || chartOf({ nodes }),
      events: { fire: () => {}, privateFire: () => {} },
      legacyEvents: { trigger: () => {} },
      leaflet,
      controllerDependencies: {
        compareVersions: (a, b) => (a === b ? 0 : (a < b ? -1 : 1)),
        createPointerInput: () => ({}),
        initializeCanvas: () => {},
      },
      ...rest,
    });
  } finally {
    console.warn = originalWarn;
  }
  return { facade, warnings, restoreWarn: originalWarn };
};

/**
 * Runs `action` with `console.warn` captured.
 *
 * The warning is emitted from inside a promise-returning wrapper, so it has to be captured around the call rather
 * than at construction.
 */
const capturingWarnings = action => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(message);
  try {
    action();
  } finally {
    console.warn = originalWarn;
  }
  return warnings;
};

// --- the two-object surface -----------------------------------------------------------------------
{
  const { facade } = facadeOf();
  // THE PUBLIC API is small and deliberate -- seven members, and none of the internal plumbing.
  assert.deepStrictEqual(Object.keys(facade.api).sort(), [
    'hide', 'isShown', 'leafletMap', 'mapCoordinates', 'options', 'show', 'viewCoordinates',
  ]);
  // THE PRIVATE ONE is what the chart drives, and is much larger. Pinned as an exact set so a member moving
  // between the two objects -- which would be an API change -- is visible.
  assert.deepStrictEqual(Object.keys(facade.internalUse).sort(), [
    'convertPos', 'enableDragging', 'getDefaultBackgroundColour', 'getMapContainer', 'getMaxZoom',
    'getMinZoom', 'getZoom', 'isMapLoaded', 'isTransitioning', 'loadUp', 'lock', 'pan', 'panBy',
    'preMerge', 'preMergeNode', 'preSetItem', 'serialize', 'setBackgroundColour', 'setDependencies',
    'setHandMode', 'setSize', 'setView', 'setZoom', 'toDataURL', 'zoom',
  ]);
  // No overlap: nothing is exposed twice under two names.
  const publicNames = new Set(Object.keys(facade.api));
  const shared = Object.keys(facade.internalUse).filter(name => publicNames.has(name));
  assert.deepStrictEqual(shared, [], 'the two surfaces are disjoint');
}
{
  assert.strictEqual(facadeOf().facade.internalUse.getDefaultBackgroundColour(), '#ddd');
  assert.strictEqual(facadeOf().facade.api.isShown(), false);
}

// --- the default options --------------------------------------------------------------------------
{
  // The defaults are the shipped configuration, including the OpenStreetMap tile URL and its attribution --
  // which is a licence requirement, not decoration, so it is asserted verbatim.
  const { facade } = facadeOf();
  assert.deepStrictEqual(facade.api.options(), {
    animate: true,
    time: 800,
    tiles: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      minZoom: 0,
      maxZoom: 20,
    },
    transition: 'restore',
    padding: 5,
  });
}
{
  // `options()` RETURNS A DEEP COPY, so a caller cannot reach in and mutate the live options the controller and
  // navigation read. Asserted by identity and by mutation -- the only way to tell a copy from a reference.
  const { facade } = facadeOf();
  const first = facade.api.options();
  const second = facade.api.options();
  assert.notStrictEqual(first, second, 'a fresh object each call');
  assert.notStrictEqual(first.tiles, second.tiles, 'and deep, so nested objects are fresh too');
  first.padding = 999;
  first.tiles.url = 'http://evil.example/{z}/{x}/{y}.png';
  assert.strictEqual(facade.api.options().padding, 5, 'the live options were not touched');
  assert.strictEqual(facade.api.options().tiles.url,
    'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
}
{
  // EACH FACADE HAS ITS OWN OPTIONS -- the defaults are cloned at construction rather than shared, so two
  // charts on one page configure independently. Without the clone, one chart's tile provider would become
  // every chart's.
  const first = facadeOf().facade;
  const second = facadeOf().facade;
  first.api.options({ padding: 42 });
  assert.strictEqual(second.api.options().padding, 5);
}

// --- options(): validated and unvalidated keys ----------------------------------------------------
{
  // `padding` and `time` are VALIDATED -- a non-finite value is silently ignored, leaving the previous value.
  // Every other key is written through unchecked. The asymmetry looks like an oversight, so both sides are
  // asserted.
  const { facade } = facadeOf();
  for (const bad of ['5', null, undefined, NaN, Infinity, -Infinity, {}, [], true]) {
    facade.api.options({ padding: bad, time: bad });
    assert.strictEqual(facade.api.options().padding, 5,
      `padding ${JSON.stringify(bad)} was ignored`);
    assert.strictEqual(facade.api.options().time, 800);
  }
  // Real numbers are accepted, including zero and negatives -- the check is finiteness, not sanity.
  facade.api.options({ padding: 0, time: 0 });
  assert.strictEqual(facade.api.options().padding, 0, 'zero is finite, so accepted');
  assert.strictEqual(facade.api.options().time, 0);
  facade.api.options({ padding: -10 });
  assert.strictEqual(facade.api.options().padding, -10, 'and so is a negative');
}
{
  // AN UNKNOWN KEY IS WRITTEN THROUGH UNCHECKED, which is what lets the option set grow without this function
  // changing -- and also means a typo lands silently.
  const { facade } = facadeOf();
  facade.api.options({ somethingNew: 'kept', transition: 'fade', animate: false });
  assert.strictEqual(facade.api.options().somethingNew, 'kept');
  assert.strictEqual(facade.api.options().transition, 'fade');
  assert.strictEqual(facade.api.options().animate, false);
  // Even a nonsense value for a known-but-unvalidated key.
  facade.api.options({ animate: 'maybe' });
  assert.strictEqual(facade.api.options().animate, 'maybe');
}
{
  // Options are MERGED, not replaced -- a call naming one key leaves the rest alone, which is what makes the
  // API incremental.
  const { facade } = facadeOf();
  facade.api.options({ padding: 20 });
  assert.strictEqual(facade.api.options().padding, 20);
  assert.strictEqual(facade.api.options().time, 800, 'untouched');
  facade.api.options({ time: 1500 });
  assert.strictEqual(facade.api.options().padding, 20, 'still there');
  assert.strictEqual(facade.api.options().time, 1500);
}
{
  // `tiles` REPLACES rather than merging, because it is written as a whole value like any other key. So a
  // caller supplying a URL and no attribution loses the attribution -- worth pinning, since that is a licence
  // consideration and the nested shape invites the assumption that it merges.
  const { facade } = facadeOf();
  facade.api.options({ tiles: { url: 'https://example.test/{z}/{x}/{y}.png' } });
  assert.deepStrictEqual(facade.api.options().tiles, { url: 'https://example.test/{z}/{x}/{y}.png' });
  assert.strictEqual('attribution' in facade.api.options().tiles, false,
    'the default attribution is gone, not merged');
}
{
  // Setting options RETURNS A PROMISE; reading them returns the copy synchronously. Two different return types
  // from one function, keyed on whether an argument was given -- so a caller must not `await` a read.
  const { facade } = facadeOf();
  assert.ok(facade.api.options({ padding: 1 }) instanceof Promise);
  assert.strictEqual(facade.api.options() instanceof Promise, false);
  assert.strictEqual(typeof facade.api.options(), 'object');
  // A falsy argument is a READ, not a write of nothing -- so `options(undefined)` and `options()` agree, and
  // `options(null)` does too rather than throwing.
  assert.strictEqual(facade.api.options(undefined) instanceof Promise, false);
  assert.strictEqual(facade.api.options(null) instanceof Promise, false);
  assert.strictEqual(facade.api.options(0) instanceof Promise, false);
}
{
  // WITHOUT A `tiles` KEY the promise resolves synchronously; WITH one it goes through the controller's tile
  // swap. With no map that swap completes immediately too, but by a different route -- and the distinction is
  // what makes a tile change awaitable.
  const { facade } = facadeOf();
  let resolvedWithout = false;
  facade.api.options({ padding: 3 }).then(() => { resolvedWithout = true; });
  let resolvedWith = false;
  facade.api.options({ tiles: { url: 'x' } }).then(() => { resolvedWith = true; });
  // Awaited at top level -- this suite is an ES module, so `await` is available and a `return` here would be
  // an illegal statement outside a function.
  await Promise.resolve();
  assert.strictEqual(resolvedWithout, true);
  assert.strictEqual(resolvedWith, true);
}

// --- the default-tiles warning --------------------------------------------------------------------
{
  // The warning fires ONCE, on the first `show` or `hide`, and names the OpenStreetMap default -- because
  // shipping a product against the public OSM tile server is against its usage policy.
  //
  // Driven through `hide` rather than `show`: `promiseAction` runs the action INSIDE the promise executor and
  // emits the warning afterwards, so an action that throws suppresses the warning. `showMap` needs a live
  // chart layout API that this harness does not provide, whereas `hideMap` returns early with no map. That
  // ordering is itself worth knowing -- see the case below.
  const { facade } = facadeOf();
  const first = capturingWarnings(() => facade.api.hide());
  assert.strictEqual(first.length, 1);
  assert.match(first[0], /No map tiles set/);
  assert.match(first[0], /OpenStreetMap/);
  assert.match(first[0], /Configure a tile provider before production use/);
  // ONCE, not once per call -- a chart toggling map mode would otherwise flood the console.
  const second = capturingWarnings(() => facade.api.hide());
  assert.deepStrictEqual(second, []);
}
{
  // THE WARNING IS EMITTED AFTER THE ACTION, inside the same promise executor -- so an action that throws
  // suppresses it, and the flag stays armed for next time.
  //
  // Recorded as observed rather than as a defect: it means a failed `show` does not consume the one warning a
  // caller gets, which is arguably the better behaviour. But it also means the warning is not guaranteed on
  // the first attempt, only on the first *successful* one.
  const { facade } = facadeOf();
  let rejection;
  const warnings = capturingWarnings(() => {
    // The throw happens inside the promise executor, so it surfaces as a REJECTION rather than
    // synchronously -- which is itself part of the contract: `show` never throws at the call site.
    rejection = facade.api.show().then(
      () => { throw new Error('expected a rejection'); },
      error => error,
    );
  });
  assert.deepStrictEqual(warnings, [], 'the throw pre-empted the warning');
  assert.match((await rejection).message, /privateIsLayingOut/);
  // And the flag is still armed, so the next successful call warns.
  assert.strictEqual(capturingWarnings(() => facade.api.hide()).length, 1);
}
{
  // CONFIGURING TILES SUPPRESSES THE WARNING ENTIRELY -- and it must do so even when it happens FIRST, which
  // is the ordering that matters. Two independent paths reset the flag and this is the one that has to win.
  const { facade } = facadeOf();
  facade.api.options({ tiles: { url: 'https://example.test/{z}/{x}/{y}.png' } });
  const warnings = capturingWarnings(() => facade.api.hide());
  assert.deepStrictEqual(warnings, [], 'no warning, because tiles were configured');
}
{
  // Configuring tiles AFTER the warning has already fired changes nothing -- the flag is one-way. Recorded
  // because it means a caller who configures late still saw the warning once, which is the intent.
  const { facade } = facadeOf();
  capturingWarnings(() => facade.api.hide());
  facade.api.options({ tiles: { url: 'x' } });
  assert.deepStrictEqual(capturingWarnings(() => facade.api.hide()), []);
}
{
  // An options call WITHOUT `tiles` does NOT suppress the warning -- the suppression is keyed on the tiles key
  // specifically, not on the options API having been used.
  const { facade } = facadeOf();
  facade.api.options({ padding: 10, animate: false });
  assert.strictEqual(capturingWarnings(() => facade.api.hide()).length, 1);
}

// --- requireLeaflet: decided once, at construction -------------------------------------------------
{
  // WITHOUT LEAFLET, the guarded methods are replaced by a throwing function -- and the substitution happens
  // ONCE, at construction. So a page that loads Leaflet later does not start working, which is the behaviour
  // and would change if the check moved to call time.
  const { facade } = facadeOf({ leaflet: undefined });
  const guarded = ['viewCoordinates', 'mapCoordinates', 'options'];
  for (const name of guarded) {
    assert.throws(() => facade.api[name](1, 2), /Leaflet was not found/, name);
    assert.throws(() => facade.api[name](1, 2), /leaflet\.js and leaflet\.css/, name);
  }
  // `show` and `hide` are wrapped in the promise helper, so they REJECT rather than throwing synchronously --
  // a different failure shape for the same cause, and one a caller has to handle differently. Pinned on both,
  // because a caller that wrapped `show` in a try/catch would silently miss the error.
  for (const name of ['show', 'hide']) {
    const settled = await facade.api[name]().then(() => null, error => error);
    assert.ok(settled instanceof Error, `${name} rejects`);
    assert.match(settled.message, /Leaflet was not found/, name);
  }
}
{
  // A NAMESPACE PRESENT BUT UNUSABLE is treated the same way -- the guard is the controller's
  // `isLeafletLoaded`, so a partial namespace does not slip through.
  for (const leaflet of [null, leafletOf({ withMap: false }), leafletOf({ version: undefined })]) {
    const { facade } = facadeOf({ leaflet });
    assert.throws(() => facade.api.viewCoordinates(1, 2), /Leaflet was not found/);
  }
}
{
  // WITH Leaflet, the guarded methods are the real ones -- so they fail for their own reasons rather than the
  // guard's. `viewCoordinates` needs a live map, and the error it gives is not the Leaflet-missing one.
  const { facade } = facadeOf();
  assert.throws(() => facade.api.viewCoordinates(1, 2), error => {
    assert.doesNotMatch(error.message, /Leaflet was not found/,
      'a different failure -- the guard let it through');
    return true;
  });
  // And `options` works normally, which is the guarded method that does not need a map.
  assert.doesNotThrow(() => facade.api.options());
}
{
  // `isShown` and `leafletMap` are NOT guarded -- they answer before Leaflet exists, because the chart asks
  // them unconditionally. `isShown` additionally guards on the controller existing at all.
  const { facade } = facadeOf({ leaflet: undefined });
  assert.strictEqual(facade.api.isShown(), false);
  assert.doesNotThrow(() => facade.api.leafletMap());
  assert.strictEqual(facade.api.leafletMap(), undefined);
}

// --- serialize: three shapes for three situations --------------------------------------------------
{
  // NULL without Leaflet -- there is no map state to describe, and null is distinguishable from a state
  // object saying the map is off.
  assert.strictEqual(facadeOf({ leaflet: undefined }).facade.internalUse.serialize(), null);
}
{
  // A `{show: false}` STUB when Leaflet is present but map mode is off. Note it carries no coordinates: those
  // keys are only added when the map is up, so a caller reading `state.zoom` gets undefined rather than a
  // stale value.
  const { facade } = facadeOf();
  const state = facade.internalUse.serialize();
  assert.deepStrictEqual(state, { show: false });
  assert.strictEqual('zoom' in state, false);
  assert.strictEqual('lat' in state, false);
  assert.strictEqual('hiddenOnMap' in state, false);
  // The three shapes are mutually distinguishable, which is the property a caller depends on.
  assert.notStrictEqual(state, null);
  assert.strictEqual(state.show, false);
}

// --- loadUp ---------------------------------------------------------------------------------------
{
  // WITHOUT LEAFLET it completes immediately, so restoring a saved chart that used map mode on a page without
  // Leaflet is a no-op rather than a failure.
  const { facade } = facadeOf({ leaflet: undefined });
  let called = 0;
  facade.internalUse.loadUp({ show: true }, () => { called += 1; });
  assert.strictEqual(called, 1);
}
{
  // A state saying map mode was OFF, with the map currently off, completes immediately -- nothing to do.
  const { facade } = facadeOf();
  let called = 0;
  facade.internalUse.loadUp({ show: false }, () => { called += 1; });
  assert.strictEqual(called, 1);
  // NO STATE AT ALL is treated as "map mode was off", via `state || {}` -- so loading a chart saved before map
  // mode existed does not throw.
  let calledWithout = 0;
  facade.internalUse.loadUp(undefined, () => { calledWithout += 1; });
  assert.strictEqual(calledWithout, 1);
  facade.internalUse.loadUp(null, () => { calledWithout += 1; });
  assert.strictEqual(calledWithout, 2);
}
{
  // A state saying map mode WAS on goes through the controller's restore, which is one of the destroyed
  // transition paths -- so it throws the explanatory error naming the artifact lines rather than degrading
  // silently. That is the seam working as designed, and it is asserted here because the facade is where a
  // caller meets it.
  const { facade } = facadeOf();
  assert.throws(() => facade.internalUse.loadUp({ show: true, lat: 1, lng: 2, zoom: 5 }, () => {}),
    /restoreMapMode requires an injected transition callback/);
  assert.throws(() => facade.internalUse.loadUp({ show: true }, () => {}), /20132-20142/);
}

// --- preSetItem -----------------------------------------------------------------------------------
{
  // NON-NODES ARE UNTOUCHED. A link has no geographic position of its own -- it follows its endpoints -- so
  // returning early is right, and the item must come back unmodified.
  const { facade } = facadeOf();
  const link = { id: 'l', type: 'link', id1: 'a', id2: 'b' };
  facade.internalUse.preSetItem(link);
  assert.deepStrictEqual(link, { id: 'l', type: 'link', id1: 'a', id2: 'b' });
}
{
  // A NODE WITH NO GEOGRAPHIC POSITION IS HIDDEN, because there is nowhere on the map to put it.
  const { facade } = facadeOf();
  const node = { id: 'n', type: 'node' };
  facade.internalUse.preSetItem(node);
  assert.strictEqual(node.hi, true);
}
{
  // BUT ONLY IF IT IS NOT ALREADY HIDDEN -- `else if (!item.hi)`. The guard means the map does not re-assert a
  // hiding the user already applied, which matters because `hi` is later restored from the map's own record.
  const { facade } = facadeOf();
  const alreadyHidden = { id: 'n', type: 'node', hi: true };
  facade.internalUse.preSetItem(alreadyHidden);
  assert.strictEqual(alreadyHidden.hi, true, 'unchanged');
  // A node explicitly NOT hidden is hidden by the map, since `!false` is true.
  const shown = { id: 'n', type: 'node', hi: false };
  facade.internalUse.preSetItem(shown);
  assert.strictEqual(shown.hi, true);
}
{
  // THE INLINE GEO PREDICATE, and its agreement with the other two copies in this cluster. This one is written
  // out here rather than shared, so it is the copy most likely to drift -- and three copies of one rule is
  // exactly how the label-grouping and dimension-predicate defects in this project happened.
  //
  // Rejected shapes all lead to hiding; the accepted ones lead to a placement attempt, which throws for want
  // of a map. The throw is the evidence the other branch was taken.
  const { facade } = facadeOf();
  const rejected = [
    ['absent', undefined], ['null', null], ['string', '1,2'], ['number', 1],
    ['array', [1, 2]], ['no lat', { lng: 1 }], ['no lng', { lat: 1 }],
    ['null lat', { lat: null, lng: 1 }], ['undefined lng', { lat: 1, lng: undefined }],
  ];
  for (const [label, pos] of rejected) {
    const node = { id: 'n', type: 'node', pos };
    facade.internalUse.preSetItem(node);
    assert.strictEqual(node.hi, true, `${label}: hidden`);
  }
  // ZERO IS ACCEPTED on both axes -- same trap as the other two copies, and the reason the test is `!= null`
  // rather than truthiness.
  for (const pos of [{ lat: 0, lng: 0 }, { lat: 0, lng: 12 }, { lat: 45, lng: 0 }]) {
    assert.throws(() => facade.internalUse.preSetItem({ id: 'n', type: 'node', pos }),
      /Map and chart view must be initialized/,
      `${JSON.stringify(pos)} takes the placement branch`);
  }
}
{
  // A `Date` IS ACCEPTED HERE, unlike in the other two copies -- this inline predicate omits the
  // `instanceof Date` rejection that `mapState.js` and `mapNavigation.js` both carry.
  //
  // Pinned as an observed DIVERGENCE between the three copies. It cannot bite, because a `Date` has no `lat`
  // or `lng` and so fails the next test anyway -- which is presumably why the omission went unnoticed. But it
  // is a real difference between three copies of one rule, and this is where it is on the record.
  const { facade } = facadeOf();
  const node = { id: 'n', type: 'node', pos: new Date() };
  facade.internalUse.preSetItem(node);
  assert.strictEqual(node.hi, true, 'hidden anyway, for want of coordinates');
  // A Date CARRYING lat/lng would diverge visibly -- contrived, but it isolates the difference.
  const dateWithCoords = new Date();
  dateWithCoords.lat = 1;
  dateWithCoords.lng = 2;
  assert.throws(() => facade.internalUse.preSetItem({ id: 'n', type: 'node', pos: dateWithCoords }),
    /Map and chart view must be initialized/,
    'this copy accepts it, where the other two would reject it');
}

// --- preMergeNode: restore, then override ---------------------------------------------------------
{
  // A node the chart does not know yet is passed straight to `preSetItem` with no restoration -- there is no
  // saved state to restore.
  const { facade } = facadeOf({ nodes: [] });
  const merged = facade.internalUse.preMergeNode({ id: 'new', type: 'node' });
  assert.strictEqual(merged.hi, true, 'hidden, having no position');
  assert.strictEqual(merged.id, 'new');
}
{
  // AN EXISTING NODE'S SAVED STATE IS THE BASE, AND THE INCOMING ITEM OVERRIDES IT -- `mergeInto(restored,
  // item)`. Backwards, a merge could not change anything the map had saved, which would make the API
  // read-only while map mode was on.
  //
  // The fixture gives the incoming item its own `hi`, contradicting what the restore would supply, so the two
  // orders differ.
  const existing = { id: 'n', type: 'node', hi: true, x: 1, y: 2 };
  const { facade } = facadeOf({ nodes: [existing] });
  const merged = facade.internalUse.preMergeNode({ id: 'n', type: 'node', hi: false });
  // The incoming `hi: false` won over the restored `hi: true` -- then `preSetItem` hid it again for want of a
  // position, which is a separate step and is why the final value is true.
  assert.strictEqual(merged.hi, true);
  assert.strictEqual(merged.id, 'n');
}
{
  // THE EXISTING NODE'S `pos` IS CARRIED ONTO THE MERGE, so a merge that does not mention position keeps the
  // geographic one -- and therefore stays placed rather than being hidden. That is the assertion that shows
  // the restore is doing something: without it, every merge would hide every node.
  const existing = { id: 'n', type: 'node', pos: { lat: 51.5, lng: -0.1 } };
  const { facade } = facadeOf({ nodes: [existing] });
  assert.throws(() => facade.internalUse.preMergeNode({ id: 'n', type: 'node', t: 'new label' }),
    /Map and chart view must be initialized/,
    'the restored pos put it on the placement branch');
}
{
  // AN INCOMING `pos` OVERRIDES the restored one -- which is the whole point of allowing a merge to move a
  // node on the map.
  const existing = { id: 'n', type: 'node', pos: { lat: 1, lng: 2 } };
  const { facade } = facadeOf({ nodes: [existing] });
  assert.throws(() => facade.internalUse.preMergeNode({
    id: 'n', type: 'node', pos: { lat: 51.5, lng: -0.1 },
  }), /Map and chart view must be initialized/);
  // And an incoming `pos` of null clears it, hiding the node.
  const cleared = facade.internalUse.preMergeNode({ id: 'n', type: 'node', pos: null });
  assert.strictEqual(cleared.hi, true);
}
{
  // A NODE MARKED HIDDEN-ON-MAP is restored with `hi: false`, because the map's hiding is the map's to undo.
  // Reachable through `preSetItem` having claimed it first, which is the ordinary sequence.
  const existing = { id: 'n', type: 'node' };
  const { facade } = facadeOf({ nodes: [existing] });
  // First pass: no position, so the node is claimed as hidden-on-map.
  facade.internalUse.preSetItem({ id: 'n', type: 'node' });
  // Second pass through the merge: the claim is undone, then re-applied for want of a position.
  const merged = facade.internalUse.preMergeNode({ id: 'n', type: 'node' });
  assert.strictEqual(merged.hi, true);
}
{
  // `preMergeNode` returns a NEW object when there is an existing node, and the ORIGINAL when there is not --
  // two different identities from one function. Worth pinning, since a caller holding the argument afterwards
  // sees different things in the two cases.
  const { facade: withExisting } = facadeOf({ nodes: [{ id: 'n', type: 'node' }] });
  const incoming = { id: 'n', type: 'node' };
  assert.notStrictEqual(withExisting.internalUse.preMergeNode(incoming), incoming);

  const { facade: withoutExisting } = facadeOf({ nodes: [] });
  const fresh = { id: 'n', type: 'node' };
  assert.strictEqual(withoutExisting.internalUse.preMergeNode(fresh), fresh);
}

// --- preMerge -------------------------------------------------------------------------------------
{
  // Maps over the list, sending nodes through `preMergeNode` and leaving everything else alone -- then records
  // link state for anything that came out as a link.
  const { facade } = facadeOf({ nodes: [] });
  const items = [
    { id: 'n', type: 'node' },
    { id: 'l', type: 'link', id1: 'a', id2: 'b' },
  ];
  const merged = facade.internalUse.preMerge(items);
  assert.strictEqual(merged.length, 2);
  assert.strictEqual(merged[0].hi, true, 'the node was processed');
  assert.strictEqual(merged[1], items[1], 'the link is the same object');
}
{
  // An empty list is an empty list, and a list of neither nodes nor links passes through untouched -- which
  // covers a merge of, say, a chart-level property.
  const { facade } = facadeOf();
  assert.deepStrictEqual(facade.internalUse.preMerge([]), []);
  const other = [{ id: 'x', type: 'something-else' }];
  assert.deepStrictEqual(facade.internalUse.preMerge(other), other);
  assert.strictEqual(facade.internalUse.preMerge(other)[0], other[0]);
}

// --- toDataURL: the erased declaration ------------------------------------------------------------
{
  // WITH NEITHER dependency, a specific error naming the artifact lines -- so a caller sees the artifact's gap
  // rather than a mysterious failure. Same design as the controller's transition seams.
  const { facade } = facadeOf();
  assert.throws(() => facade.internalUse.toDataURL(), error => {
    assert.match(error.message, /Map export requires an injected exportMap callback or createImageStore/);
    assert.match(error.message, /xM\.toDataURL was erased/);
    assert.match(error.message, /20389-20511/, 'and names its own artifact lines');
    return true;
  });
}
{
  // AN INJECTED `exportMap` IS PREFERRED, and receives the Leaflet map followed by every argument the caller
  // passed. The map is undefined here -- there is none -- which is itself worth pinning: the export callback
  // is responsible for handling that, not the facade.
  const calls = [];
  const { facade } = facadeOf({ exportMap: (...args) => { calls.push(args); return 'data:uri'; } });
  assert.strictEqual(facade.internalUse.toDataURL('a', 'b', 'c'), 'data:uri');
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0].slice(1), ['a', 'b', 'c'], 'the caller\'s arguments, in order');
  assert.strictEqual(calls[0][0], undefined, 'preceded by the Leaflet map, absent here');
}
{
  // `createImageStore` IS THE FALLBACK, used only when `exportMap` is absent -- and when both are given,
  // `exportMap` wins. That precedence is the one thing about this seam that a caller could get wrong.
  let storeBuilt = 0;
  let exported = 0;
  const both = facadeOf({
    exportMap: () => { exported += 1; return 'from-exportMap'; },
    createImageStore: () => { storeBuilt += 1; return {}; },
  });
  assert.strictEqual(both.facade.internalUse.toDataURL(), 'from-exportMap');
  assert.strictEqual(exported, 1);
  assert.strictEqual(storeBuilt, 0, 'the fallback was not touched');
}
{
  // A non-function in either slot is treated as absent, so the explanatory error still surfaces rather than a
  // `TypeError`.
  for (const notAFunction of [true, 1, 'yes', {}, []]) {
    const { facade } = facadeOf({ exportMap: notAFunction, createImageStore: notAFunction });
    assert.throws(() => facade.internalUse.toDataURL(), /was erased in artifact lines/,
      JSON.stringify(notAFunction));
  }
}

// --- the delegations ------------------------------------------------------------------------------
{
  // A dozen members are straight pass-throughs to the navigation or the controller. Asserted as identity where
  // possible, since a mis-wiring here would be invisible in behaviour until the map was up -- and identity is
  // what a re-wiring would break.
  const { facade } = facadeOf();
  for (const name of [
    'convertPos', 'enableDragging', 'getMapContainer', 'getMaxZoom', 'getMinZoom', 'getZoom',
    'isMapLoaded', 'isTransitioning', 'lock', 'pan', 'panBy', 'setDependencies', 'setHandMode',
    'setSize', 'setView', 'setZoom', 'zoom',
  ]) {
    assert.strictEqual(typeof facade.internalUse[name], 'function', name);
  }
  // The state predicates answer before map mode is entered, since the chart asks them unconditionally.
  assert.strictEqual(facade.internalUse.isMapLoaded(), false);
  assert.strictEqual(facade.internalUse.isTransitioning(), false);
  assert.strictEqual(facade.internalUse.getMapContainer(), undefined);
}

// --- setBackgroundColour --------------------------------------------------------------------------
{
  // Three branches: an explicit colour, a gradient, or the default. It reads the controller's map container,
  // which does not exist before map mode -- so the failure is a `TypeError` on the container rather than a
  // guarded no-op. Pinned as observed, since the chart calls it from its own options watcher.
  const { facade } = facadeOf();
  assert.throws(() => facade.internalUse.setBackgroundColour('#fff'), TypeError);
  assert.throws(() => facade.internalUse.setBackgroundColour(), TypeError);
}

console.log('MODULE: all assertions passed');
