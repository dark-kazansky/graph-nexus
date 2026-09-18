/**
 * Persisted suite for `src/mapState.js` (1 importer).
 *
 * The chart state saved while map mode is active: which nodes had geographic coordinates and so can be placed on the
 * map, which had none and must therefore be hidden, which combos were open, and where everything sat before the map
 * took over so it can be put back afterwards.
 *
 * The module is **fully reconstructed** — its artifact original at 20184-20233 is one of the honest partials — so
 * nothing here is transcription. That raises the stakes for the suite rather than lowering them: there is no original
 * to defer to, so the assertions below are what defines the behaviour, and each one is labelled with the reasoning
 * that makes it the right reading rather than merely a possible one.
 *
 * What it pins:
 *
 *  - **`hasGeoPosition` sniffs the shape rather than using `instanceof`**, and explicitly rejects `Date` and arrays.
 *    Both exclusions look like defensive noise and are not: `pos` is arbitrary user data, an array has no `lat` so it
 *    would be rejected anyway, but a `Date` would pass a bare `typeof === 'object'` test and then fail confusingly
 *    downstream. Each rejection is asserted.
 *  - **`null` and `undefined` are rejected but `0` is accepted.** Latitude and longitude of zero is the Gulf of
 *    Guinea, a real place, so a truthiness test would silently drop every node on the equator or the prime meridian.
 *    This is the single most consequential detail in the module and it is asserted on both axes.
 *  - **`recordNodeState` clears before it records**, in both stores, so re-recording a node that used to be hidden
 *    and now has coordinates does not leave it in both. The case below drives exactly that transition.
 *  - **A node with no coordinates is hidden only if it was not already hidden by the user.** The `!node.hi` guard
 *    means map mode does not claim responsibility for a node the caller had already hidden — which matters on exit,
 *    since anything in `hiddenOnMap` gets un-hidden.
 *  - **A link is hidden when either endpoint lacks coordinates**, and this is decided twice by two different routes:
 *    `recordLinkState` resolves the endpoints itself, while `recordState`'s own link pass consults `hiddenOnMap`. The
 *    two agree on the common case and *disagree* where an endpoint is a user-hidden node with no coordinates — pinned
 *    below, because it is the kind of divergence a reader would unify.
 *  - **`recordState` walks all nodes but only records top-level ones**, while still collecting open-combo ids from
 *    every node including children. Two different scopes in one pass, and reversing either loses information.
 *  - **`serialize` deep-copies; `getPositions` does not.** So the snapshot is safe to keep and the live accessor is
 *    not. Asserted by identity, which is the only way to tell.
 *
 * Run: node core-map-state.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createMapState } from '../src/core/mapState.js';

/** A node. `pos` present means it has geographic coordinates. */
const node = (id, extra = {}) => ({ id, type: 'node', x: 0, y: 0, ...extra });
/** A link. */
const link = (id, id1, id2, extra = {}) => ({ id, type: 'link', id1, id2, ...extra });
/** A geographic position. */
const geo = (lat, lng) => ({ lat, lng });

/**
 * A chart double.
 *
 * `privateEach` honours the `type` and `items` selectors the module passes, because the two calls use *different*
 * selectors — `all` for nodes and `toplevel` for links — and a double that ignored them would hide a real distinction.
 */
const chartOf = items => {
  const byId = new Map(items.map(item => [item.id, item]));
  const queries = [];
  return {
    queries,
    getItem: id => byId.get(id),
    privateEach(query, visit) {
      queries.push(query);
      for (const item of items) {
        if (query.type && item.type !== query.type) continue;
        if (query.items === 'toplevel' && item.parentId) continue;
        visit(item);
      }
    },
  };
};

// --- the surface ----------------------------------------------------------------------------------
{
  const state = createMapState(chartOf([]));
  assert.deepStrictEqual(Object.keys(state).sort(), [
    'anyOpenCombos', 'clearState', 'deserialize', 'getHiddenOnMapIds', 'getOpenCombos',
    'getPositions', 'isHiddenOnMap', 'recordLinkState', 'recordNodeState', 'recordState',
    'serialize', 'setHiddenOnMap',
  ]);
  // Cleared at construction, so every accessor is safe before anything is recorded -- which matters
  // because the chart may query map state before entering map mode.
  assert.deepStrictEqual(state.getHiddenOnMapIds(), []);
  assert.deepStrictEqual(state.getOpenCombos(), []);
  assert.deepStrictEqual(state.getPositions(), {});
  assert.strictEqual(state.anyOpenCombos(), false);
  assert.strictEqual(state.isHiddenOnMap('anything'), false);
}

// --- hasGeoPosition, exercised through recordNodeState --------------------------------------------
{
  // A node with coordinates has its ORIGINAL SCREEN POSITION saved, so it can be put back on exit. The
  // saved record carries the id as well as the coordinates, which is what lets the restore work from the
  // values alone.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('a', { pos: geo(51.5, -0.1), x: 100, y: 200 }));
  assert.deepStrictEqual(state.getPositions(), { a: { id: 'a', x: 100, y: 200 } });
  assert.strictEqual(state.isHiddenOnMap('a'), false, 'and it is not hidden');
}
{
  // ZERO IS A VALID COORDINATE. Latitude and longitude of zero is the Gulf of Guinea -- a real place -- so a
  // truthiness test would silently drop every node on the equator or the prime meridian. The single most
  // consequential detail here, asserted on both axes independently.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('equator', { pos: geo(0, 12.3) }));
  state.recordNodeState(node('meridian', { pos: geo(45.6, 0) }));
  state.recordNodeState(node('origin', { pos: geo(0, 0) }));
  assert.deepStrictEqual(Object.keys(state.getPositions()).sort(),
    ['equator', 'meridian', 'origin']);
  assert.deepStrictEqual(state.getHiddenOnMapIds(), [], 'none of them was hidden');
}
{
  // `null` and `undefined` ARE rejected, on either axis -- so a partially-populated position is not usable,
  // which is right: half a coordinate cannot be placed.
  const state = createMapState(chartOf([]));
  const rejected = [
    ['no-lat', { lng: 1 }],
    ['no-lng', { lat: 1 }],
    ['null-lat', { lat: null, lng: 1 }],
    ['null-lng', { lat: 1, lng: null }],
    ['undefined-lat', { lat: undefined, lng: 1 }],
    ['undefined-lng', { lat: 1, lng: undefined }],
    ['empty', {}],
  ];
  for (const [id, pos] of rejected) {
    state.recordNodeState(node(id, { pos }));
    assert.strictEqual(id in state.getPositions(), false, `${id} has no usable position`);
    assert.strictEqual(state.isHiddenOnMap(id), true, `${id} is hidden on the map`);
  }
}
{
  // NON-OBJECT and WRONG-OBJECT positions are rejected too. `Date` and arrays are called out explicitly in
  // the predicate, which looks like defensive noise and is not: `pos` is arbitrary user data, and a `Date`
  // would pass a bare `typeof === 'object'` test and then fail confusingly further downstream.
  const state = createMapState(chartOf([]));
  const rejected = [
    ['absent', undefined],
    ['null', null],
    ['string', '51.5,-0.1'],
    ['number', 51.5],
    ['bool', true],
    ['date', new Date()],
    ['array', [51.5, -0.1]],
    ['array-of-pairs', [{ lat: 1, lng: 1 }]],
  ];
  for (const [id, pos] of rejected) {
    state.recordNodeState(node(id, { pos }));
    assert.strictEqual(id in state.getPositions(), false, `pos as ${id} is not geographic`);
    assert.strictEqual(state.isHiddenOnMap(id), true);
  }
  // An ARRAY carrying lat/lng properties is still rejected, which is what the explicit array check buys --
  // without it this would pass, since an array is an object and these properties are readable.
  const trickyArray = [];
  trickyArray.lat = 51.5;
  trickyArray.lng = -0.1;
  state.recordNodeState(node('tricky', { pos: trickyArray }));
  assert.strictEqual('tricky' in state.getPositions(), false,
    'an array is rejected even when it carries the coordinates');

  // A DATE carrying lat/lng is likewise rejected, and this is the only fixture that makes the explicit
  // `instanceof Date` test load-bearing: a plain `new Date()` has no `lat`, so it would be rejected by the
  // coordinate checks anyway and the Date check would be dead. Only a Date with the properties on it
  // separates "rejected because it is a Date" from "rejected because it has no coordinates".
  const trickyDate = new Date();
  trickyDate.lat = 51.5;
  trickyDate.lng = -0.1;
  state.recordNodeState(node('tricky-date', { pos: trickyDate }));
  assert.strictEqual('tricky-date' in state.getPositions(), false,
    'a Date is rejected even when it carries the coordinates');
  assert.strictEqual(state.isHiddenOnMap('tricky-date'), true);

  // And a FUNCTION carrying lat/lng, which is what makes `typeof === 'object'` load-bearing rather than
  // merely `!== 'undefined'`: a function is not null, not a Date, not an array, and its properties are
  // readable, so every other clause in the predicate passes it.
  const trickyFn = () => {};
  trickyFn.lat = 51.5;
  trickyFn.lng = -0.1;
  state.recordNodeState(node('tricky-fn', { pos: trickyFn }));
  assert.strictEqual('tricky-fn' in state.getPositions(), false,
    'the test is for an object specifically, not for anything that is not undefined');
  assert.strictEqual(state.isHiddenOnMap('tricky-fn'), true);
}
{
  // A position with EXTRA properties is accepted -- the test is for the two coordinates, not for an exact
  // shape, so user data riding along on `pos` does not break map mode.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('a', { pos: { lat: 1, lng: 2, accuracy: 10, label: 'here' } }));
  assert.strictEqual('a' in state.getPositions(), true);
}
{
  // MISSING x/y DEFAULT TO ZERO rather than being saved as `undefined`, so the restore always has numbers
  // to write back. `|| 0` also means a node genuinely at x = 0 is indistinguishable from one with no x --
  // which is harmless here, since both restore to 0.
  const state = createMapState(chartOf([]));
  state.recordNodeState({ id: 'a', type: 'node', pos: geo(1, 2) });
  assert.deepStrictEqual(state.getPositions().a, { id: 'a', x: 0, y: 0 });
  state.recordNodeState(node('b', { pos: geo(1, 2), x: undefined, y: 5 }));
  assert.deepStrictEqual(state.getPositions().b, { id: 'b', x: 0, y: 5 });
}

// --- the `!node.hi` guard -------------------------------------------------------------------------
{
  // A node with no coordinates is hidden ONLY IF THE USER HAD NOT ALREADY HIDDEN IT. Map mode does not
  // claim responsibility for a node the caller hid, which matters on exit: everything in `hiddenOnMap`
  // gets un-hidden, so claiming a user-hidden node would reveal it.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('user-hid-it', { hi: true }));
  assert.strictEqual(state.isHiddenOnMap('user-hid-it'), false, 'not claimed');
  state.recordNodeState(node('map-hid-it'));
  assert.strictEqual(state.isHiddenOnMap('map-hid-it'), true, 'claimed');
}
{
  // The guard applies ONLY to the no-coordinates branch. A user-hidden node WITH coordinates still has its
  // position saved, because it will need restoring whether or not it was visible.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('hidden-but-located', { hi: true, pos: geo(1, 2), x: 7, y: 8 }));
  assert.deepStrictEqual(state.getPositions()['hidden-but-located'], { id: 'hidden-but-located', x: 7, y: 8 });
  assert.strictEqual(state.isHiddenOnMap('hidden-but-located'), false);
}

// --- recordNodeState clears before it records -----------------------------------------------------
{
  // BOTH STORES ARE CLEARED FIRST, so re-recording a node cannot leave it in both. The transition that
  // makes this necessary is a node acquiring coordinates: it was hidden, now it is placeable, and a version
  // that only added would leave it hidden *and* positioned.
  const state = createMapState(chartOf([]));

  state.recordNodeState(node('a'));
  assert.strictEqual(state.isHiddenOnMap('a'), true);
  assert.strictEqual('a' in state.getPositions(), false);

  state.recordNodeState(node('a', { pos: geo(1, 2), x: 5, y: 6 }));
  assert.strictEqual(state.isHiddenOnMap('a'), false, 'no longer hidden');
  assert.deepStrictEqual(state.getPositions().a, { id: 'a', x: 5, y: 6 });

  // And the reverse transition, which is the other half of the same guarantee.
  state.recordNodeState(node('a'));
  assert.strictEqual(state.isHiddenOnMap('a'), true);
  assert.strictEqual('a' in state.getPositions(), false, 'the stale position was deleted');
}
{
  // Re-recording with a NEW position replaces the old one rather than keeping the first-seen value, which
  // is what makes re-entering map mode after a move correct.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('a', { pos: geo(1, 2), x: 10, y: 20 }));
  state.recordNodeState(node('a', { pos: geo(1, 2), x: 30, y: 40 }));
  assert.deepStrictEqual(state.getPositions().a, { id: 'a', x: 30, y: 40 });
}

// --- recordLinkState ------------------------------------------------------------------------------
{
  // A link is hidden when EITHER endpoint lacks coordinates. Both orientations exercised, since a version
  // checking only one endpoint would pass half of them.
  const located = node('located', { pos: geo(1, 2) });
  const unlocated = node('unlocated');
  const chart = chartOf([located, unlocated]);
  const state = createMapState(chart);

  state.recordLinkState(link('both-ok', 'located', 'located'));
  assert.strictEqual(state.isHiddenOnMap('both-ok'), false);

  state.recordLinkState(link('first-bad', 'unlocated', 'located'));
  assert.strictEqual(state.isHiddenOnMap('first-bad'), true);

  state.recordLinkState(link('second-bad', 'located', 'unlocated'));
  assert.strictEqual(state.isHiddenOnMap('second-bad'), true);
}
{
  // A MISSING endpoint hides the link too, and does so without throwing -- a dangling link id is a real
  // state during an edit.
  const chart = chartOf([node('a', { pos: geo(1, 2) })]);
  const state = createMapState(chart);
  assert.doesNotThrow(() => state.recordLinkState(link('dangling', 'a', 'no-such-node')));
  assert.strictEqual(state.isHiddenOnMap('dangling'), true);
  state.recordLinkState(link('both-missing', 'nope', 'nor-this'));
  assert.strictEqual(state.isHiddenOnMap('both-missing'), true);
}
{
  // NON-LINKS ARE IGNORED, and so are ALREADY-HIDDEN links -- the same "do not claim what the user hid"
  // reasoning as for nodes.
  const chart = chartOf([node('a')]);
  const state = createMapState(chart);
  state.recordLinkState(node('not-a-link'));
  assert.strictEqual(state.isHiddenOnMap('not-a-link'), false);
  state.recordLinkState(link('already-hidden', 'a', 'a', { hi: true }));
  assert.strictEqual(state.isHiddenOnMap('already-hidden'), false);
  // A link with no `type` at all is ignored, since the test is `!== 'link'`.
  state.recordLinkState({ id: 'typeless', id1: 'a', id2: 'a' });
  assert.strictEqual(state.isHiddenOnMap('typeless'), false);
}
{
  // Unlike `recordNodeState`, this one only ever ADDS -- it does not clear first. So a link that was hidden
  // and then becomes placeable stays hidden until the next `clearState`.
  //
  // Recorded as observed rather than corrected: the asymmetry is real, and `recordState` always clears
  // before its link pass, so in the module's own flow it cannot bite. A caller invoking
  // `recordLinkState` directly across a change would see it.
  const located = node('located', { pos: geo(1, 2) });
  const changing = node('changing');
  const chart = chartOf([located, changing]);
  const state = createMapState(chart);

  state.recordLinkState(link('e', 'located', 'changing'));
  assert.strictEqual(state.isHiddenOnMap('e'), true);
  changing.pos = geo(3, 4);
  state.recordLinkState(link('e', 'located', 'changing'));
  assert.strictEqual(state.isHiddenOnMap('e'), true, 'still hidden -- no clear step');
}

// --- recordState: two scopes in one pass ----------------------------------------------------------
{
  // Nodes are walked with `items: 'all'` and links with `items: 'toplevel'`. Two DIFFERENT selectors,
  // asserted directly, because the difference is load-bearing and invisible in the result on a flat graph.
  const chart = chartOf([node('a', { pos: geo(1, 2) }), link('e', 'a', 'a')]);
  const state = createMapState(chart);
  state.recordState();
  assert.deepStrictEqual(chart.queries, [
    { type: 'node', items: 'all' },
    { type: 'link', items: 'toplevel' },
  ]);
}
{
  // ALL nodes are visited so open-combo ids are collected from every level, but only TOP-LEVEL nodes have
  // their state recorded -- a child's position belongs to its combo, not to the map.
  //
  // The fixture has a child that is both a combo and unlocated, so a version that recorded children would
  // hide it and a version that skipped children when collecting combos would miss it. One fixture, two
  // failures caught.
  const chart = chartOf([
    node('top', { pos: geo(1, 2), x: 10, y: 20 }),
    node('open-child', { parentId: 'top', _combo: { open: true } }),
    node('closed-child', { parentId: 'top', _combo: { open: false } }),
    node('open-top', { _combo: { open: true }, pos: geo(3, 4) }),
  ]);
  const state = createMapState(chart);
  state.recordState();

  assert.deepStrictEqual(state.getOpenCombos(), ['open-child', 'open-top'],
    'open combos collected from every level');
  assert.strictEqual(state.anyOpenCombos(), true);
  assert.deepStrictEqual(Object.keys(state.getPositions()).sort(), ['open-top', 'top'],
    'but only top-level nodes were recorded');
  assert.strictEqual(state.isHiddenOnMap('open-child'), false,
    'the unlocated child was NOT claimed, because it is not top level');
}
{
  // `_combo` is read with optional chaining, so a node without one is not an error -- which is the ordinary
  // case for every plain node.
  const chart = chartOf([node('plain'), node('no-combo', { _combo: undefined })]);
  const state = createMapState(chart);
  assert.doesNotThrow(() => state.recordState());
  assert.deepStrictEqual(state.getOpenCombos(), []);
  assert.strictEqual(state.anyOpenCombos(), false);
}
{
  // `recordState` CLEARS FIRST, so a second call does not accumulate. Asserted by recording a graph, then
  // recording an emptier one through the same state object.
  const first = chartOf([node('a'), node('b', { _combo: { open: true } })]);
  const state = createMapState(first);
  state.recordState();
  assert.strictEqual(state.getHiddenOnMapIds().length, 2);
  assert.strictEqual(state.getOpenCombos().length, 1);

  const state2 = createMapState(chartOf([node('c', { pos: geo(1, 2) })]));
  state2.recordState();
  assert.deepStrictEqual(state2.getHiddenOnMapIds(), []);
  assert.deepStrictEqual(state2.getOpenCombos(), []);
  // Same object, second pass over a different chart: the module reads the chart it was built with, so this
  // is tested by re-recording after mutating the fixture.
  first.privateEach({ type: 'node', items: 'all' }, item => { item.pos = geo(1, 2); });
  state.recordState();
  assert.deepStrictEqual(state.getHiddenOnMapIds(), [], 'the stale hidden ids were cleared');
  assert.deepStrictEqual(Object.keys(state.getPositions()).sort(), ['a', 'b']);
  // The open-combo list is the store that PROVES the clear, because it is the only one `recordNodeState`
  // does not also reset per node: hidden ids and positions are deleted and re-added for every node
  // visited, so they look clean either way, while combo ids are only ever pushed. Without the leading
  // `clearState` this reads ['b', 'b'].
  assert.deepStrictEqual(state.getOpenCombos(), ['b'], 'combo ids do not accumulate across calls');
  // And a node that leaves the chart between calls must not leave a stale position behind -- which only
  // the leading clear can guarantee, since nothing visits the departed node to delete its entry.
  const shrinking = [node('stays', { pos: geo(1, 2) }), node('goes', { pos: geo(3, 4) })];
  const shrinkChart = chartOf(shrinking);
  const shrinkState = createMapState(shrinkChart);
  shrinkState.recordState();
  assert.deepStrictEqual(Object.keys(shrinkState.getPositions()).sort(), ['goes', 'stays']);
  shrinking.pop();
  shrinkState.recordState();
  assert.deepStrictEqual(Object.keys(shrinkState.getPositions()), ['stays'],
    'the departed node left no position behind');
}
{
  // THE LINK PASS IN `recordState` CONSULTS `hiddenOnMap` rather than resolving endpoints itself. So it
  // depends on the node pass having run first, which it has -- and it means a link whose endpoint is hidden
  // *for any reason* is hidden too.
  const chart = chartOf([
    node('located', { pos: geo(1, 2) }),
    node('unlocated'),
    link('e', 'located', 'unlocated'),
  ]);
  const state = createMapState(chart);
  state.recordState();
  assert.strictEqual(state.isHiddenOnMap('unlocated'), true);
  assert.strictEqual(state.isHiddenOnMap('e'), true, 'the link followed its endpoint');
}
{
  // THE TWO ROUTES DISAGREE, and this is the case that separates them.
  //
  // A link whose endpoint is a node with no coordinates that the USER had already hidden:
  //   - `recordLinkState` resolves the endpoint and finds no coordinates, so it hides the link;
  //   - `recordState`'s pass consults `hiddenOnMap`, which does not contain the node -- because the
  //     `!node.hi` guard declined to claim it -- so it does NOT hide the link.
  //
  // Pinned because it is exactly the sort of divergence a reader would unify, and the two answers have
  // different consequences on exit: a link claimed by the map gets un-hidden, one not claimed does not.
  const chart = chartOf([
    node('located', { pos: geo(1, 2) }),
    node('user-hidden'),
    link('e', 'located', 'user-hidden'),
  ]);
  chart.getItem('user-hidden').hi = true;

  const viaRecordState = createMapState(chart);
  viaRecordState.recordState();
  assert.strictEqual(viaRecordState.isHiddenOnMap('user-hidden'), false, 'the node is unclaimed');
  assert.strictEqual(viaRecordState.isHiddenOnMap('e'), false,
    'so recordState leaves the link alone');

  const viaRecordLink = createMapState(chart);
  viaRecordLink.recordLinkState(chart.getItem('e'));
  assert.strictEqual(viaRecordLink.isHiddenOnMap('e'), true,
    'while recordLinkState hides it, having resolved the endpoint itself');
}
{
  // A link is only claimed if IT is not already hidden, in the `recordState` pass too.
  const chart = chartOf([
    node('unlocated'),
    link('e', 'unlocated', 'unlocated', { hi: true }),
  ]);
  const state = createMapState(chart);
  state.recordState();
  assert.strictEqual(state.isHiddenOnMap('e'), false);
}

// --- setHiddenOnMap and getHiddenOnMapIds ---------------------------------------------------------
{
  // `setHiddenOnMap` is the caller's own way in, and the getter returns a COPY of the set as an array -- so
  // a caller iterating it while the chart changes is safe, and mutating the result does not corrupt the
  // state.
  const state = createMapState(chartOf([]));
  state.setHiddenOnMap('x');
  state.setHiddenOnMap('y');
  state.setHiddenOnMap('x');
  assert.deepStrictEqual(state.getHiddenOnMapIds().sort(), ['x', 'y'], 'a set, so no duplicate');
  const ids = state.getHiddenOnMapIds();
  ids.push('injected');
  assert.deepStrictEqual(state.getHiddenOnMapIds().sort(), ['x', 'y'], 'the copy is detached');
  assert.notStrictEqual(state.getHiddenOnMapIds(), state.getHiddenOnMapIds(), 'a fresh array each call');
}
{
  // `clearState` empties all three stores.
  const state = createMapState(chartOf([]));
  state.setHiddenOnMap('x');
  state.recordNodeState(node('a', { pos: geo(1, 2) }));
  state.deserialize({ hiddenOnMap: [], openCombos: ['c'], positions: {} });
  state.clearState();
  assert.deepStrictEqual(state.getHiddenOnMapIds(), []);
  assert.deepStrictEqual(state.getOpenCombos(), []);
  assert.deepStrictEqual(state.getPositions(), {});
  assert.strictEqual(state.anyOpenCombos(), false);
}

// --- serialize and deserialize --------------------------------------------------------------------
{
  // `serialize` DEEP-COPIES, so the snapshot is safe to keep across further edits. Asserted by mutating the
  // live state afterwards and checking the snapshot did not follow.
  const chart = chartOf([
    node('a', { pos: geo(1, 2), x: 10, y: 20 }),
    node('b', { _combo: { open: true } }),
  ]);
  const state = createMapState(chart);
  state.recordState();
  const snapshot = state.serialize();

  assert.deepStrictEqual(snapshot, {
    hiddenOnMap: ['b'],
    openCombos: ['b'],
    positions: { a: { id: 'a', x: 10, y: 20 } },
  });

  // Mutating the live state does not touch the snapshot.
  state.getPositions().a.x = 999;
  state.setHiddenOnMap('c');
  state.getOpenCombos().push('d');
  assert.strictEqual(snapshot.positions.a.x, 10, 'the positions were deep-copied');
  assert.deepStrictEqual(snapshot.hiddenOnMap, ['b'], 'and the hidden ids were a fresh array');
  assert.deepStrictEqual(snapshot.openCombos, ['b']);
}
{
  // `getPositions` DOES NOT copy -- it hands out the live object, which callers write through. The contrast
  // with `serialize` is the point, and identity is the only way to see it.
  const state = createMapState(chartOf([]));
  state.recordNodeState(node('a', { pos: geo(1, 2), x: 1, y: 2 }));
  const live = state.getPositions();
  assert.strictEqual(state.getPositions(), live, 'the same object each call');
  live.a.x = 42;
  assert.strictEqual(state.getPositions().a.x, 42, 'written through');
  assert.notStrictEqual(state.serialize().positions, live, 'while serialize copies');
  // `getOpenCombos` is likewise live.
  state.deserialize({ hiddenOnMap: [], openCombos: ['c'], positions: {} });
  const combos = state.getOpenCombos();
  assert.strictEqual(state.getOpenCombos(), combos);
}
{
  // A serialize/deserialize round trip through a fresh state object reproduces every accessor -- which is
  // the whole purpose, since map state is persisted across a chart reload.
  const chart = chartOf([
    node('located', { pos: geo(1, 2), x: 5, y: 6 }),
    node('unlocated'),
    node('combo', { _combo: { open: true }, pos: geo(3, 4) }),
    link('e', 'located', 'unlocated'),
  ]);
  const original = createMapState(chart);
  original.recordState();
  const snapshot = original.serialize();

  const restored = createMapState(chartOf([]));
  restored.deserialize(snapshot);
  assert.deepStrictEqual(restored.getHiddenOnMapIds().sort(), original.getHiddenOnMapIds().sort());
  assert.deepStrictEqual(restored.getOpenCombos(), original.getOpenCombos());
  assert.deepStrictEqual(restored.getPositions(), original.getPositions());
  assert.strictEqual(restored.anyOpenCombos(), original.anyOpenCombos());
  // And the restored state is INDEPENDENT of the snapshot, so keeping the snapshot around is safe. All
  // three stores, not just the positions: `deserialize` clones the combo list as well, and a snapshot
  // reloaded twice must not carry the first load's edits into the second.
  restored.getPositions().located.x = 999;
  assert.strictEqual(snapshot.positions.located.x, 5);
  const combosBefore = [...snapshot.openCombos];
  restored.getOpenCombos().push('injected');
  assert.deepStrictEqual(snapshot.openCombos, combosBefore,
    'the combo list was cloned on the way in, not aliased');
  const reloaded = createMapState(chartOf([]));
  reloaded.deserialize(snapshot);
  assert.deepStrictEqual(reloaded.getOpenCombos(), combosBefore,
    'so a second load of the same snapshot is unaffected by the first');
  assert.notStrictEqual(reloaded.getOpenCombos(), snapshot.openCombos);
}
{
  // MISSING FIELDS DEFAULT rather than throwing, so a snapshot from an older version, or a partial one,
  // still loads. Note `hiddenOnMap` has NO default -- `new Set(undefined)` happens to be an empty set, so
  // it works by luck of the `Set` constructor rather than by an explicit fallback.
  const state = createMapState(chartOf([]));
  assert.doesNotThrow(() => state.deserialize({}));
  assert.deepStrictEqual(state.getHiddenOnMapIds(), []);
  assert.deepStrictEqual(state.getOpenCombos(), [], 'defaulted via `|| []`');
  assert.deepStrictEqual(state.getPositions(), {}, 'defaulted via `|| {}`');
  assert.strictEqual(state.anyOpenCombos(), false);
  // An explicitly null field takes the same defaults.
  assert.doesNotThrow(() => state.deserialize({ hiddenOnMap: [], openCombos: null, positions: null }));
  assert.deepStrictEqual(state.getOpenCombos(), []);
  assert.deepStrictEqual(state.getPositions(), {});
}
{
  // `deserialize` REPLACES rather than merges, so loading a snapshot over an existing state does not leave
  // remnants of the old one.
  const state = createMapState(chartOf([]));
  state.setHiddenOnMap('stale');
  state.recordNodeState(node('stale-pos', { pos: geo(1, 2) }));
  state.deserialize({ hiddenOnMap: ['fresh'], openCombos: [], positions: { fresh: { id: 'fresh', x: 0, y: 0 } } });
  assert.deepStrictEqual(state.getHiddenOnMapIds(), ['fresh']);
  assert.deepStrictEqual(Object.keys(state.getPositions()), ['fresh']);
}
{
  // `anyOpenCombos` is defensive about the array existing at all, which is why it tests both. After a
  // `deserialize` that supplied nothing it is an empty array, so the length test is what answers.
  const state = createMapState(chartOf([]));
  state.deserialize({ hiddenOnMap: [] });
  assert.strictEqual(state.anyOpenCombos(), false);
  state.getOpenCombos().push('c');
  assert.strictEqual(state.anyOpenCombos(), true, 'reads the live array, not a snapshot');
}

console.log('MODULE: all assertions passed');
