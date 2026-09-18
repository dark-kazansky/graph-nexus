/**
 * Persisted suite for `createChartExpandApi` (`src/chartExpandApi.js`), slice five of `VI`.
 *
 * Three things are being pinned here, and they are of different kinds:
 *
 *  - the **position trick** — positions stripped, averaged in from neighbours one hop at a time, and
 *    only then fallen back on — which is the whole point of expand and the easiest thing to break;
 *  - the two **recovered corruptions**: the signature-16 call into `mergeAndSettle` and the shadowed map
 *    component in `restorePositions`;
 *  - the **option normalisation**, which is most of `expand` by volume and is where a wrong default is
 *    both invisible and consequential.
 *
 * Run: node chart-expand.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createChartExpandApi } from '../src/chart/chartExpandApi.js';

function build(o = {}) {
  const order = [];
  const calls = [];
  const record = (name, result) => (...args) => {
    order.push(name);
    calls.push([name, ...args]);
    return result;
  };

  const modelItems = o.modelItems ?? [];
  const links = o.links ?? [];

  // Every query either `privateEach` or `model.each` was given, so a changed `type` or `items` is
  // visible even where it happens not to change the answer for one particular fixture.
  const queries = [];
  /**
   * Honours the query rather than ignoring it.
   *
   * The previous doubles branched only on `type === 'link'` and ignored `items` entirely, so `toplevel`
   * could be swapped for `all` or `underlying` with no effect anywhere. Items may carry
   * `_toplevel: false` to mark them as living inside a combo.
   */
  const matches = (query, item) => {
    if ('all' !== query.type && query.type !== item.type) return false;
    if ('toplevel' === query.items && false === item._toplevel) return false;
    return true;
  };
  const everything = () => modelItems.concat(links);

  const internalApi = {
    privateEach: (query, visit) => {
      order.push(`privateEach:${query.type}/${query.items}`);
      queries.push(['privateEach', { ...query }]);
      everything().filter(item => matches(query, item)).forEach(visit);
    },
    setProperties: record('setProperties'),
    combo: () => ({
      isOpen: id => Boolean((o.openCombos ?? []).includes(id)),
      arrange: (...args) => {
        order.push('combo.arrange');
        // A SNAPSHOT of the options, not the live object. `resolved.arrange` is mutated in place by
        // `runArrange`, so keeping the reference means the last call rewrites what the first recorded --
        // and the arrange happens twice on the arrange-then-layout path.
        calls.push(['combo.arrange', args[0], { ...args[1] }]);
        return o.arrangeRejects
          ? Promise.reject(new Error('arrange failed'))
          : Promise.resolve('ARRANGED');
      },
    }),
    filter: (...args) => {
      order.push('filter');
      calls.push(['filter', ...args]);
      return o.filterRejects ? Promise.reject(new Error('filter failed')) : Promise.resolve();
    },
    layout: (...args) => {
      order.push('layout');
      calls.push(['layout', ...args]);
      return o.layoutRejects
        ? Promise.reject(new Error('layout failed'))
        : Promise.resolve('LAID_OUT');
    },
    allowDraw: record('allowDraw'),
    getItem: id => (o.itemsById ?? {})[id],
    removeItem: record('removeItem'),
    merge: record('merge'),
  };

  const model = {
    each: (query, flag, visit) => {
      order.push('model.each');
      queries.push(['model.each', { ...query }, flag]);
      everything().filter(item => matches(query, item)).forEach(visit);
    },
    topParentId: id => (o.topParents ?? {})[id] ?? id,
    isItemShown: id => Boolean((o.shownItems ?? []).includes(id)),
  };

  const merged = [];
  const api = createChartExpandApi({
    state: {
      model,
      // DISTINCT per axis. Both were `v => v * 10`, so the two projections were the same function and
      // crossing the axes was invisible.
      view: { worldToViewX: x => x * 10 + 1, worldToViewY: y => y * 100 + 2 },
      controller: {
        arrangeAndLayout: (...args) => {
          order.push('arrangeAndLayout');
          calls.push(['arrangeAndLayout', ...args]);
          const done = args.find(a => 'function' === typeof a);
          if (done) done('ARRANGE_AND_LAYOUT');
        },
      },
      internalApi,
    },
    events: {
      fire: record('events.fire'),
      privateOn: (...args) => { order.push('privateOn'); calls.push(['privateOn', ...args]); },
      privateOff: (...args) => { order.push('privateOff'); calls.push(['privateOff', ...args]); },
    },
    legacyEvents: { trigger: record('legacy.trigger') },
    mapComponent: { api: { isShown: () => Boolean(o.mapShown) } },
    interactions: { createNewLinkEndDragger: record('createNewLinkEndDragger') },
    // The real `filterOptions` runs `applyDefaults`, which deep-clones, so a FUNCTION property does not
    // survive it. That is precisely why `resolveFilter` re-attaches `filterFn` afterwards, and the double
    // has to drop it or the re-attachment cannot be observed.
    filterOptions: (raw) => {
      const { filterFn, ...rest } = raw ?? {};
      void filterFn;
      return { ...rest, type: 'all', items: 'underlying', resolvedByFilterOptions: true };
    },
    layoutOptions: raw => ({ ...raw, resolvedByLayoutOptions: true }),
    mergeItems: (...args) => {
      order.push('mergeItems');
      merged.push(args);
      // A real merge adds the incoming items to the model, which is what makes the top-level count
      // change and so selects the layout branch. `growsOnMerge: false` models the other case: items
      // that land INSIDE an existing combo and leave the top level as it was.
      if (false !== o.growsOnMerge) (args[0] ?? []).forEach(item => modelItems.push(item));
    },
    idWithoutSuffix: id => String(id).split('\u2704')[0],
    // Leaves a fingerprint, so skipping the unwrap is visible. `items => items` could not be told apart
    // from not calling it at all.
    unwrapItems: (items) => {
      order.push('unwrapItems');
      return Array.isArray(items)
        ? items.map(item => ({ ...item, unwrapped: true }))
        : { ...items, unwrapped: true };
    },
  });

  return { api, order, calls, merged, internalApi, queries, modelItems };
}

const findCall = (calls, name) => calls.find(c => name === c[0]);
const countOf = (order, name) => order.filter(e => name === e).length;

// --- the position trick: stripped, averaged in, then fallen back on -------------------------------
{
  // Two existing positioned nodes, and a new node linked to both. Its position should become their
  // average, NOT the coordinates it arrived with.
  const existing = [
    { id: 'a', type: 'node', x: 0, y: 0 },
    { id: 'b', type: 'node', x: 100, y: 50 },
  ];
  const { api, calls, merged } = build({
    modelItems: existing,
    links: [{ id: 'l1', type: 'link', id1: 'a', id2: 'new' }, { id: 'l2', type: 'link', id1: 'b', id2: 'new' }],
  });
  const incoming = [{ id: 'new', type: 'node', x: 999, y: 999 }];
  api.mergeAndSettle(
    incoming,
    (dict, done) => done(),
    (items, done) => done(),
    () => {},
    { layout: { fix: 'all' }, filter: undefined },
  );

  // Merged position-less, which is what makes the averaging possible at all.
  const mergedItems = merged[0][0];
  assert.strictEqual(mergedItems.length, 1);
  assert.ok(!('x' in mergedItems[0]), 'x is stripped before the merge');
  assert.ok(!('y' in mergedItems[0]), 'and y');

  const [, averaged] = findCall(calls, 'setProperties');
  assert.strictEqual(averaged.length, 1, 'one node was placed');
  assert.strictEqual(averaged[0].id, 'new');
  assert.strictEqual(averaged[0].x, 50, 'the average of its two positioned neighbours');
  assert.strictEqual(averaged[0].y, 25);
  assert.strictEqual(averaged[0]._counter, 2,
    'the running count is left on the object handed to setProperties -- transcribed');
}
{
  // A CHAIN of new nodes fills in one hop at a time: `b` is only reachable once `a` has been placed.
  const { api, calls } = build({
    modelItems: [{ id: 'root', type: 'node', x: 10, y: 20 }],
    links: [
      { id: 'l1', type: 'link', id1: 'root', id2: 'a' },
      { id: 'l2', type: 'link', id1: 'a', id2: 'b' },
    ],
  });
  api.mergeAndSettle(
    [{ id: 'a', type: 'node', x: 0, y: 0 }, { id: 'b', type: 'node', x: 0, y: 0 }],
    (d, done) => done(), (i, done) => done(), () => {},
    { layout: { fix: 'all' } },
  );
  const [, averaged] = findCall(calls, 'setProperties');
  const byId = Object.fromEntries(averaged.map(n => [n.id, n]));
  assert.deepStrictEqual([byId.a.x, byId.a.y], [10, 20], 'the first hop takes the root position');
  assert.deepStrictEqual([byId.b.x, byId.b.y], [10, 20],
    'and the second hop takes the first, so a chain fills outward rather than stopping');
}
{
  // A node the existing chart cannot reach falls back to the coordinates it arrived with.
  const { api, merged } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  const incoming = [{ id: 'lonely', type: 'node', x: 77, y: 88 }];
  api.mergeAndSettle(incoming, (d, done) => done(), (i, done) => done(), () => {},
    { layout: { fix: 'all' } });
  // The fallback is written onto the item AFTER the merge, so read the object the merge received.
  const item = merged[0][0][0];
  assert.strictEqual(item.x, 77, 'unreachable, so its own coordinates are restored');
  assert.strictEqual(item.y, 88);
}

// --- RECOVERED: the map guard reads the map component, not the shadowing snapshot ------------------
{
  // On a map, node positions are geographic and must not be invented.
  const { api, calls, order } = build({
    mapShown: true,
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [{ id: 'l1', type: 'link', id1: 'a', id2: 'new' }],
  });
  api.mergeAndSettle([{ id: 'new', type: 'node', x: 9, y: 9 }],
    (d, done) => done(), (i, done) => done(), () => {}, { layout: { fix: 'all' } });
  assert.strictEqual(findCall(calls, 'setProperties'), undefined,
    'no positions are invented on a map');
  assert.ok(order.includes('mergeItems'), 'but the merge still happens');
}
{
  // The artifact's shadowed `w` is the ADAPTIVE snapshot, which is non-null only under fix:'adaptive'.
  // Reading it as the map component would throw there and silently never fire anywhere else -- so this
  // pair is what distinguishes the two readings.
  for (const fix of ['adaptive', 'all']) {
    const { api, calls } = build({
      mapShown: true,
      modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
      links: [{ id: 'l1', type: 'link', id1: 'a', id2: 'new' }],
    });
    assert.doesNotThrow(() => api.mergeAndSettle(
      [{ id: 'new', type: 'node', x: 9, y: 9 }],
      (d, done) => done(), (i, done) => done(), () => {}, { layout: { fix } },
    ), `fix:${fix} does not throw on a map`);
    assert.strictEqual(findCall(calls, 'setProperties'), undefined,
      `fix:${fix} still skips positioning on a map`);
  }
}

// --- the queries the three walks use, exactly ------------------------------------------------------
{
  // Each walk asks a specific question and the answers are different sets. Asserting the queries
  // directly is the only way to see a changed `type` or `items` on a walk whose answer happens not to
  // matter for one fixture -- and all three of these walks are used for different purposes.
  const { api, queries } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
  });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (d, done) => done(), (i, done) => done(), () => {}, { layout: { fix: 'all' } });
  assert.deepStrictEqual(queries.filter(q => 'model.each' === q[0]), [
    // snapshotModel, twice: once before the merge and once after, both over EVERYTHING including
    // combo contents, with the second argument `true`.
    ['model.each', { type: 'all', items: 'all' }, true],
    ['model.each', { type: 'all', items: 'all' }, true],
  ], 'the snapshot walks every item at every level');
  const internalQueries = queries.filter(q => 'privateEach' === q[0]).map(q => q[1]);
  assert.deepStrictEqual(internalQueries[0], { type: 'all', items: 'toplevel' },
    'countToplevel counts TOP-LEVEL items of every type');
  assert.ok(internalQueries.some(q => 'link' === q.type && 'toplevel' === q.items),
    'and the averaging walk visits TOP-LEVEL LINKS only');
  assert.ok(!internalQueries.some(q => 'link' === q.type && 'toplevel' !== q.items));
}
{
  // `countToplevel` compares before and after, so a model where "toplevel" and "everything" differ is
  // what makes the query live. `inner` sits inside a combo; the incoming node lands beside it, so the
  // TOPLEVEL count changes by one either way -- but only the toplevel query gives the right before-count,
  // and only a type:'all' query counts the link.
  let changed;
  const { api } = build({
    modelItems: [
      { id: 'a', type: 'node', x: 0, y: 0 },
      { id: 'inner', type: 'node', x: 5, y: 5, _toplevel: false },
    ],
    links: [{ id: 'l1', type: 'link', id1: 'a', id2: 'inner' }],
  });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (d, done) => done(), (i, done) => done(), (p, c) => { changed = c; },
    { layout: { fix: 'all' } });
  assert.strictEqual(changed, true, 'a node added at the top level changes the count');
}
{
  // And the snapshot's `items: 'all'` is what puts a combo's contents into the node map that
  // `nodesToLayOut` draws on. Restricted to `toplevel`, `inner` would be missing from the layout set.
  let ids;
  const { api } = build({
    modelItems: [
      { id: 'a', type: 'node', x: 0, y: 0 },
      { id: 'inner', type: 'node', x: 5, y: 5, _toplevel: false },
    ],
    links: [],
  });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'all' } });
  assert.deepStrictEqual(ids.sort(), ['a', 'inner'],
    "a combo's contents are in the layout set, and the node just merged is NOT");
}
{
  // The averaging walk is over TOP-LEVEL links. A link inside a combo must not place anything, because
  // its ends are being laid out by the combo rather than by the chart.
  const { api, calls } = build({
    modelItems: [{ id: 'a', type: 'node', x: 40, y: 60 }],
    links: [{ id: 'inner', type: 'link', id1: 'a', id2: 'new', _toplevel: false }],
  });
  const incoming = [{ id: 'new', type: 'node', x: 7, y: 7 }];
  api.mergeAndSettle(incoming, (d, done) => done(), (i, done) => done(), () => {},
    { layout: { fix: 'all' } });
  assert.strictEqual(findCall(calls, 'setProperties')[1].length, 0,
    'a combo-internal link places nothing');
}

// --- the incoming items are CLONED, so the caller's objects survive --------------------------------
{
  // The stripping deletes `x`/`y`, and it must delete them from a copy. Without the clone, a caller
  // reusing its payload would find the coordinates gone.
  const data = { big: { payload: true } };
  const caller = [{ id: 'n', type: 'node', x: 12, y: 34, d: data }];
  const { api, merged } = build({ modelItems: [], links: [] });
  api.mergeAndSettle(caller, (d, done) => done(), (i, done) => done(), () => {},
    { layout: { fix: 'all' } });
  assert.strictEqual(caller[0].x, 12, "the caller's coordinates are untouched");
  assert.strictEqual(caller[0].y, 34);
  assert.notStrictEqual(merged[0][0][0], caller[0], 'because the merge got a copy');
  // And the clone uses `dPropFilter`, so `d` -- the caller's own data, possibly huge or cyclic -- is
  // shared by reference rather than duplicated.
  assert.strictEqual(merged[0][0][0].d, data,
    '`d` is shared by reference: the dPropFilter stops the clone recursing into it');
}

// --- the fallback applies to NODES only -----------------------------------------------------------
{
  // An incoming link has no position to restore, and restoring one would put `x`/`y` on a link.
  const { api, merged } = build({ modelItems: [], links: [] });
  api.mergeAndSettle(
    [{ id: 'l', type: 'link', id1: 'p', id2: 'q', x: 5, y: 6 }],
    (d, done) => done(), (i, done) => done(), () => {}, { layout: { fix: 'all' } },
  );
  const item = merged[0][0][0];
  assert.ok(!('x' in item), 'a link keeps no position, stripped and not restored');
  assert.ok(!('y' in item));
}

// --- touch tracking: what marks an existing node, and what does not -------------------------------
{
  // The link's own top parent is checked FIRST: a link whose parent is already in the model is inside
  // existing structure and is not attaching new material to anything.
  let ids;
  const { api } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }, { id: 'b', type: 'node', x: 0, y: 0 }],
    links: [],
    topParents: { insideA: 'a' },
  });
  api.mergeAndSettle([{ id: 'insideA', type: 'link', id1: 'a', id2: 'b' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adjacent' } });
  assert.deepStrictEqual(ids, [],
    "a new link whose own top parent already exists touches nothing");
}
{
  // The ends are resolved through `topParentId` too: a link landing on a node inside a combo marks the
  // COMBO, not the node, because the combo is what the layout can move.
  let ids;
  const { api } = build({
    modelItems: [{ id: 'combo', type: 'node', x: 0, y: 0 }],
    links: [],
    topParents: { child: 'combo' },
  });
  api.mergeAndSettle([{ id: 'l', type: 'link', id1: 'child', id2: 'newnode' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adjacent' } });
  assert.deepStrictEqual(ids, ['combo'],
    "the end is resolved to its top parent, which is what the layout can actually move");
}
{
  // Only LINKS mark anything. An incoming node carrying stray `id1`/`id2` -- which happens when a caller
  // reuses a payload shape -- must not be read as a link.
  let ids;
  const { api } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }, { id: 'b', type: 'node', x: 0, y: 0 }],
    links: [],
  });
  api.mergeAndSettle([{ id: 'n', type: 'node', id1: 'a', id2: 'b' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adjacent' } });
  assert.deepStrictEqual(ids, [], 'a node is not a link, whatever properties it carries');
}

// --- adaptive: the component structure across the merge -------------------------------------------
{
  // The one mode that builds a graph. Two separate components before -- {a,b} and {c,d} -- and an
  // incoming link that JOINS them. `findAdaptiveGroups` reports the members of the component that
  // gained, and every one of them counts as touched, so `nonadjacent`-style filtering leaves them out
  // of the layout set. `e` is in neither component and must survive into it.
  let ids;
  const { api } = build({
    modelItems: [
      { id: 'a', type: 'node', x: 0, y: 0 },
      { id: 'b', type: 'node', x: 1, y: 1 },
      { id: 'c', type: 'node', x: 2, y: 2 },
      { id: 'd', type: 'node', x: 3, y: 3 },
      { id: 'e', type: 'node', x: 4, y: 4 },
    ],
    links: [
      { id: 'ab', type: 'link', id1: 'a', id2: 'b' },
      { id: 'cd', type: 'link', id1: 'c', id2: 'd' },
    ],
    growsOnMerge: true,
  });
  api.mergeAndSettle([{ id: 'bc', type: 'link', id1: 'b', id2: 'c' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adaptive' } });
  // `b` and `c` are touched directly, as the link's two ends. `a` and `d` are touched only because the
  // component they are in gained members -- which is the whole of what adaptive mode adds.
  assert.deepStrictEqual(ids, ['e'],
    'the joined component holds still entirely; only the untouched node is laid out');
}
{
  // Under `adjacent` the same merge gives only the two ENDS, because adjacency does not know about
  // components. That contrast is what makes the graph build observable rather than incidental.
  let ids;
  const { api } = build({
    modelItems: [
      { id: 'a', type: 'node', x: 0, y: 0 }, { id: 'b', type: 'node', x: 1, y: 1 },
      { id: 'c', type: 'node', x: 2, y: 2 }, { id: 'd', type: 'node', x: 3, y: 3 },
      { id: 'e', type: 'node', x: 4, y: 4 },
    ],
    links: [
      { id: 'ab', type: 'link', id1: 'a', id2: 'b' },
      { id: 'cd', type: 'link', id1: 'c', id2: 'd' },
    ],
  });
  api.mergeAndSettle([{ id: 'bc', type: 'link', id1: 'b', id2: 'c' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adjacent' } });
  assert.deepStrictEqual(ids.sort(), ['b', 'c'],
    'adjacency stops at the ends: no component structure is consulted');
}
{
  // A merge that joins nothing leaves the component structure alone, so adaptive and nonadjacent agree.
  let adaptiveIds;
  const shared = () => ({
    modelItems: [
      { id: 'a', type: 'node', x: 0, y: 0 }, { id: 'b', type: 'node', x: 1, y: 1 },
      { id: 'c', type: 'node', x: 2, y: 2 },
    ],
    links: [{ id: 'ab', type: 'link', id1: 'a', id2: 'b' }],
  });
  const { api } = build(shared());
  api.mergeAndSettle([{ id: 'z', type: 'node', x: 9, y: 9 }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { adaptiveIds = i; },
    { layout: { fix: 'adaptive' } });
  assert.deepStrictEqual(adaptiveIds.sort(), ['a', 'b', 'c'],
    'an isolated new node joins no component, so nothing is held still');
}

// --- the pipeline order: strictly nested, and the merge before the settle -------------------------
{
  // The second pass runs INSIDE the first's completion callback, and the dispatch inside the second's.
  // A flattened version -- all three called in sequence -- produces the same log unless a pass holds its
  // callback, which is what a real animated filter does.
  const seen = [];
  let firstDone;
  const { api } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (dict, done) => { seen.push('first'); firstDone = done; },
    (items, done) => { seen.push('second'); done(); },
    () => { seen.push('dispatch'); },
    { layout: { fix: 'all' } });
  assert.deepStrictEqual(seen, ['first'], 'nothing follows until the first pass reports back');
  firstDone();
  assert.deepStrictEqual(seen, ['first', 'second', 'dispatch'], 'and then the rest runs, in order');
}
{
  // The positions are settled INSIDE the first pass's callback, not before it. Held the same way.
  let firstDone;
  const { api, calls } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [{ id: 'l', type: 'link', id1: 'a', id2: 'n' }],
  });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (dict, done) => { firstDone = done; }, (i, done) => done(), () => {},
    { layout: { fix: 'all' } });
  assert.strictEqual(findCall(calls, 'setProperties'), undefined,
    'no positions are settled before the filter has had its say');
  firstDone();
  assert.ok(findCall(calls, 'setProperties'), 'and then they are');
}

// --- duplicates and blanks are dropped, keeping the first occurrence -------------------------------
{
  const { api, merged } = build({ modelItems: [], links: [] });
  api.mergeAndSettle(
    [{ id: 'a', type: 'node', x: 1, y: 1 }, null, undefined, { id: 'a', type: 'node', x: 2, y: 2 }],
    (d, done) => done(), (i, done) => done(), () => {}, { layout: { fix: 'all' } },
  );
  const items = merged[0][0];
  assert.strictEqual(items.length, 1, 'blanks and duplicates removed');
  assert.strictEqual(items[0].x, 1, 'and the FIRST occurrence is the one kept');
}

// --- nodesToLayOut, per fix mode -------------------------------------------------------------------
{
  // A new link touching `a` marks `a` as needing layout. Each run gets a FRESH model, since the merge
  // stub mutates it.
  const freshModel = () => [
    { id: 'a', type: 'node', x: 0, y: 0 },
    { id: 'b', type: 'node', x: 0, y: 0 },
    { id: 'c', type: 'node', x: 0, y: 0 },
  ];
  const incoming = [{ id: 'newlink', type: 'link', id1: 'a', id2: 'newnode' }];
  const run = (fix) => {
    let captured;
    const { api } = build({ modelItems: freshModel(), links: [] });
    api.mergeAndSettle(incoming.map(i => ({ ...i })), (d, done) => done(), (i, done) => done(),
      (parents, changed, ids) => { captured = ids; }, { layout: { fix } });
    return captured;
  };
  assert.deepStrictEqual(run('all').sort(), ['a', 'b', 'c'], "'all' lays out everything");
  assert.deepStrictEqual(run('adjacent'), ['a'], "'adjacent' lays out ONLY what the new items touch");
  assert.deepStrictEqual(run('nonadjacent').sort(), ['b', 'c'],
    "'nonadjacent' is the inverse, so the chart holds still where the new material met it");
  assert.deepStrictEqual(run('adaptive').sort(), ['b', 'c'], "'adaptive' likewise");
  assert.deepStrictEqual(run('none'), [], 'an unrecognised mode lays out nothing');
}
{
  // Touch tracking is skipped entirely under 'all' and 'none', so a link cannot mark anything.
  const { api } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  let ids;
  api.mergeAndSettle([{ id: 'l', type: 'link', id1: 'a', id2: 'z' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; }, { layout: { fix: 'all' } });
  assert.deepStrictEqual(ids, ['a'], "'all' returns every node id regardless of touches");
}
{
  // EITHER end of a new link marks the existing node it reaches, not just the first.
  let ids;
  const { api } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  api.mergeAndSettle([{ id: 'l', type: 'link', id1: 'newnode', id2: 'a' }],
    (d, done) => done(), (i, done) => done(), (p, c, i) => { ids = i; },
    { layout: { fix: 'adjacent' } });
  assert.deepStrictEqual(ids, ['a'], "the link's SECOND end marks its existing node too");
}

// --- parentsOfNewNodes splits by whether the parent is open ----------------------------------------
{
  let parents;
  const { api } = build({ modelItems: [], links: [], openCombos: ['open1'] });
  api.mergeAndSettle([
    { id: 'n1', type: 'node', parentId: 'open1' },
    { id: 'n2', type: 'node', parentId: 'closed1' },
    { id: 'n3', type: 'node', parentId: 'open1' },
    { id: 'n4', type: 'node' },
    { id: 'l1', type: 'link', parentId: 'open1' },
  ], (d, done) => done(), (i, done) => done(), (p) => { parents = p; }, { layout: { fix: 'all' } });
  assert.deepStrictEqual(parents.open, ['open1', 'open1'],
    'one entry per new child, duplicates kept');
  assert.deepStrictEqual(parents.closed, ['closed1']);
  assert.ok(!parents.open.includes(undefined), 'a node with no parent contributes nothing');
  assert.strictEqual(parents.open.length + parents.closed.length, 3,
    'and a LINK with a parent is not a node, so it does not count');
}

// --- updateGlyph defaults to true when there is no filter -----------------------------------------
{
  const { api, merged } = build({ modelItems: [], links: [] });
  api.mergeAndSettle([{ id: 'a', type: 'node' }], (d, done) => done(), (i, done) => done(),
    () => {}, { layout: { fix: 'all' }, filter: undefined });
  assert.deepStrictEqual(merged[0][1], { updateGlyph: true },
    'a merge can change a glyph, so no filter still means refresh');
  const { api: withFilter, merged: m2 } = build({ modelItems: [], links: [] });
  withFilter.mergeAndSettle([{ id: 'a', type: 'node' }], (d, done) => done(), (i, done) => done(),
    () => {}, { layout: { fix: 'all' }, filter: { updateGlyph: false } });
  assert.deepStrictEqual(m2[0][1], { updateGlyph: false }, 'and a filter can turn it off');
}

// --- the callback sequence -------------------------------------------------------------------------
{
  const seen = [];
  const { api, order } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  api.mergeAndSettle([{ id: 'n', type: 'node', x: 1, y: 1 }],
    (dict, done) => { seen.push(['first', Object.keys(dict)]); done(); },
    (items, done) => { seen.push(['second', Object.keys(items)]); done(); },
    (parents, changed, ids) => { seen.push(['dispatch', changed]); },
    { layout: { fix: 'all' } });
  assert.deepStrictEqual(seen.map(s => s[0]), ['first', 'second', 'dispatch'], 'strictly in order');
  assert.deepStrictEqual(seen[0][1], ['n'], 'the first pass sees the INCOMING items');
  assert.deepStrictEqual(seen[1][1], ['a'], 'the second sees what was already in the model');
  assert.ok(order.indexOf('mergeItems') < order.indexOf('setProperties'),
    'and positions are settled after the merge');
}

// --- expand: RECOVERED signature 16, and the two filter passes ------------------------------------
{
  const { api, calls, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
  });
  const filterFn = item => true;
  await api.expand([{ id: 'n', type: 'node' }], { filter: { filterFn }, animate: true, time: 1000 });
  // Both passes ran, which is what the recovery predicts: the artifact's `r(false, [])` would have
  // called the event bus as a function.
  assert.strictEqual(countOf(order, 'filter'), 2, 'two filter passes');
  const filterCalls = calls.filter(c => 'filter' === c[0]);
  assert.strictEqual(filterCalls[0][2].animate, false,
    'the first is UNANIMATED, so the filter is in place before anything moves');
  assert.strictEqual(filterCalls[1][2].animate, true,
    'and the second animates, so the visible transition happens once');
  assert.strictEqual(typeof filterCalls[0][1], 'function', 'each is given a predicate');
}
{
  // The predicate judges INCOMING items by the caller's filterFn and everything else by its hidden flag,
  // so a filter cannot hide the chart the caller already had.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { filter: { filterFn: () => false } });
  const predicate = calls.filter(c => 'filter' === c[0])[0][1];
  assert.strictEqual(predicate({ id: 'n' }), false, 'an incoming item is judged by filterFn');
  assert.strictEqual(predicate({ id: 'a', hi: false }), true, 'an existing visible one survives');
  assert.strictEqual(predicate({ id: 'a', hi: true }), false, 'an existing hidden one stays hidden');
}
{
  // With no filterFn there is no filter at all, and the passes resolve without touching the chart.
  const { api, order } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }]);
  assert.strictEqual(countOf(order, 'filter'), 0, 'no predicate, no filtering');
}
{
  // Nothing incoming means there is nothing for the filter to judge, so the pass is skipped rather than
  // run over an empty dict -- which would otherwise re-apply the caller's predicate to the whole chart.
  const { api, order } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([], { filter: { filterFn: () => false } });
  assert.strictEqual(countOf(order, 'filter'), 1,
    'the first pass has an empty dict and is skipped; only the second, over the model, runs');
}

// --- the filter's time is a fifth of the budget, and comes OUT of it -------------------------------
{
  const { api, calls } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { time: 1000, filter: { filterFn: () => true } });
  const filterOpts = calls.filter(c => 'filter' === c[0])[0][2];
  assert.strictEqual(filterOpts.time, 200, 'a fifth of the total');
  const layoutCall = findCall(calls, 'layout') || findCall(calls, 'combo.arrange');
  const remaining = layoutCall[2].time ?? layoutCall[2].animate;
  void remaining;
  // The arrange gets what is left, so filter-then-layout fits inside the caller's total.
  const arrangeOpts = findCall(calls, 'combo.arrange')[2];
  assert.strictEqual(arrangeOpts.time, 800, 'and the rest of the budget goes to what follows');
}

// --- expand announces on both buses, and suppresses drawing when unanimated ------------------------
{
  const { api, calls, order } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: true });
  assert.deepStrictEqual(findCall(calls, 'legacy.trigger'), ['legacy.trigger', 'prechange', 'expand']);
  assert.deepStrictEqual(findCall(calls, 'events.fire'),
    ['events.fire', 'prechange', { type: 'expand' }]);
  const allowDraw = calls.filter(c => 'allowDraw' === c[0]);
  assert.deepStrictEqual(allowDraw, [['allowDraw', true]],
    'an animated expand only re-enables drawing at the end');
  void order;
}
{
  const { api, calls } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false });
  assert.deepStrictEqual(calls.filter(c => 'allowDraw' === c[0]),
    [['allowDraw', false], ['allowDraw', true]],
    'an unanimated expand suppresses drawing for the whole operation');
}
{
  // The re-enable is in a `finally`, so a failure cannot leave drawing off.
  const { api, calls } = build({ modelItems: [], links: [], filterRejects: true });
  await api.expand([{ id: 'n', type: 'node' }], { filter: { filterFn: () => true } })
    .catch(() => {});
  assert.deepStrictEqual(calls.filter(c => 'allowDraw' === c[0]).at(-1), ['allowDraw', true],
    'drawing is restored even when the expand fails');
}

// --- the layout options: defaults chosen to keep the existing chart still --------------------------
{
  const { api, calls } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
    // Force the layout branch: a changed top-level count.
    openCombos: [],
  });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false });
  const layoutCall = findCall(calls, 'layout');
  assert.ok(layoutCall, 'a layout ran');
  const opts = layoutCall[2];
  assert.strictEqual(opts.expanding, true, 'the layout knows it is an expand');
  assert.strictEqual(opts.consistent, true);
  assert.strictEqual(opts.pinToFirstFixed, true);
  assert.strictEqual(opts.fit, false, 'and the view does not jump');
  assert.strictEqual(opts.easing, 'cubic');
  assert.strictEqual(opts.resolvedByLayoutOptions, true, 'it goes through layoutOptions');
  // organic + adaptive is handled by the layout itself, so the FIXER is told not to do it again.
  assert.strictEqual(opts.name, 'organic', 'the default layout');
  assert.strictEqual(opts.mode, 'adaptive');
  assert.strictEqual(opts.fix, 'none');
  assert.strictEqual(opts.absoluteFixed, false, 'adaptive means relative, not absolute');
  // The arrange that precedes a separate layout is UNANIMATED: nothing visible is involved, so paying
  // for a transition would only delay the layout.
  assert.strictEqual(findCall(calls, 'combo.arrange')[2].animate, false,
    'the pre-layout arrange does not animate');
}
{
  // A non-adaptive fix means the caller named exactly what holds still, so it holds still absolutely.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { fix: 'adjacent' } });
  const opts = findCall(calls, 'layout')[2];
  assert.strictEqual(opts.fix, 'adjacent');
  assert.strictEqual(opts.absoluteFixed, true);
  assert.strictEqual(opts.mode, undefined, 'and the adaptive mode is not applied');
}
{
  // An unrecognised fix falls back to 'adaptive' rather than to nothing.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { fix: 'nonsense' } });
  const opts = findCall(calls, 'layout')[2];
  assert.strictEqual(opts.mode, 'adaptive', 'the fallback took effect');
  assert.strictEqual(opts.fix, 'none');
}
{
  // A sequential layout packs 'aligned', because it already has an order to preserve.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }],
    { animate: false, layout: { name: 'sequential' } });
  assert.strictEqual(findCall(calls, 'layout')[2].packing, 'aligned');
  const { api: organic, calls: c2 } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
  });
  await organic.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { name: 'organic' } });
  assert.strictEqual(findCall(c2, 'layout')[2].packing, 'adaptive');
}
{
  // Tidying is what makes packing meaningful, so packing without it is turned off.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { tidy: false } });
  assert.strictEqual(findCall(calls, 'layout')[2].packing, 'none');
  // Unless the caller asked for a packing explicitly.
  const { api: explicit, calls: c2 } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
  });
  await explicit.expand([{ id: 'n', type: 'node' }],
    { animate: false, layout: { tidy: false, packing: 'sequential' } });
  assert.strictEqual(findCall(c2, 'layout')[2].packing, 'sequential');
}

// --- the arrange options take the LAYOUT's easing --------------------------------------------------
{
  const { api, calls } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }],
    { animate: true, time: 500, layout: { easing: 'bounce' } });
  const opts = findCall(calls, 'combo.arrange')[2];
  assert.strictEqual(opts.easing, 'bounce',
    'the two run back to back, so the arrange must match the layout');
  assert.strictEqual(opts.time, 500);
  assert.strictEqual(opts.resize, true);
  assert.strictEqual(opts.updateGlyph, true);
}
{
  const { api, calls } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }],
    { animate: true, filter: { filterFn: () => true, updateGlyph: false } });
  assert.strictEqual(findCall(calls, 'combo.arrange')[2].updateGlyph, false,
    "the filter's updateGlyph reaches the arrange");
}

// --- the dispatch: arrange alone, arrange-then-layout, or both together ---------------------------
{
  // The top-level count did not change, so an arrange alone suffices.
  const modelItems = [{ id: 'a', type: 'node', x: 0, y: 0 }];
  const { api, calls, order } = build({ modelItems, links: [], growsOnMerge: false });
  // A node whose parent is an existing combo does not change the toplevel count, since it lands inside
  // that combo rather than beside it.
  await api.expand([{ id: 'n', type: 'node', parentId: 'c1' }], { animate: false });
  assert.ok(findCall(calls, 'combo.arrange'), 'an arrange ran');
  assert.strictEqual(countOf(order, 'layout'), 0, 'and no layout was needed');
}

// --- the dispatch, all three paths, with the arguments each one passes ----------------------------
{
  // PATH THREE: the top-level count changed AND a visible open combo is involved, so the arrange and the
  // layout run as one controller pass and animate as a single movement. Nothing reached this branch
  // before, so it and everything it passes were untested.
  const { api, calls, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    openCombos: ['open1'],
    shownItems: ['open1'],
  });
  await api.expand(
    [{ id: 'n1', type: 'node', parentId: 'open1' }, { id: 'n2', type: 'node', parentId: 'closed1' }],
    // `fix: 'all'` so the fixed set is non-empty and can be followed through to the controller. The
    // default organic+adaptive combination ends at `fix: 'none'`, whose set is empty either way.
    { animate: true, layout: { fix: 'all' } },
  );
  assert.strictEqual(countOf(order, 'arrangeAndLayout'), 1, 'one combined pass');
  assert.strictEqual(countOf(order, 'combo.arrange'), 0, 'and no separate arrange');
  assert.strictEqual(countOf(order, 'layout'), 0, 'nor a separate layout');
  const [, comboIds, resolvedBag] = findCall(calls, 'arrangeAndLayout');
  // OPEN parents first, then closed -- the order the two lists are concatenated in.
  assert.deepStrictEqual(comboIds, ['open1', 'closed1'],
    'every parent, open ones first');
  assert.deepStrictEqual(resolvedBag.layout.fixed, ['a'],
    'and the fixed set reaches the layout through the resolved bag');
  // The combined pass is the ONE route that does not go through `runArrange`, so the arrange settings
  // it uses are whatever `resolveArrange` left on them -- the only place the top-level `animate`
  // pushdown into the arrange bag is actually read.
  assert.strictEqual(resolvedBag.arrange.animate, true,
    'the arrange half of the combined pass animates, from the top-level flag');
  assert.strictEqual(resolvedBag.arrange.easing, 'cubic');
  assert.strictEqual(resolvedBag.layout.animate, true);
}
{
  // The visibility test is what selects that path. The SAME fixture with the combo off-screen takes the
  // arrange-then-layout path instead, which is the whole point: an off-screen rearrangement must not
  // cost an animation.
  const { api, calls, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    openCombos: ['open1'],
    shownItems: [],
  });
  await api.expand([{ id: 'n1', type: 'node', parentId: 'open1' }],
    { animate: true, layout: { fix: 'all' } });
  assert.strictEqual(countOf(order, 'arrangeAndLayout'), 0);
  assert.ok(order.indexOf('combo.arrange') < order.indexOf('layout'),
    'the arrange runs first and the layout follows it');
  const arrangeCall = findCall(calls, 'combo.arrange');
  assert.deepStrictEqual(arrangeCall[1], ['open1'], 'over the parents');
  assert.strictEqual(arrangeCall[2].animate, false,
    'unanimated: nothing visible is involved, so paying for a transition would only delay the layout');
  assert.deepStrictEqual(findCall(calls, 'layout')[2].fixed, ['a'],
    'and the layout is given the fixed set');
}
{
  // A CLOSED combo being on screen does not select the combined path -- only open ones are inspected,
  // because a closed combo is a single box being positioned rather than contents being laid out.
  const { api, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    openCombos: [],
    shownItems: ['closed1'],
  });
  await api.expand([{ id: 'n1', type: 'node', parentId: 'closed1' }], { animate: true });
  assert.strictEqual(countOf(order, 'arrangeAndLayout'), 0,
    'a visible CLOSED combo is not a visible open one');
  assert.ok(order.includes('layout'));
}
{
  // And an unanimated expand skips the visibility test altogether, so even a visible open combo takes
  // the separate path.
  const { api, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    openCombos: ['open1'],
    shownItems: ['open1'],
  });
  await api.expand([{ id: 'n1', type: 'node', parentId: 'open1' }], { animate: false });
  assert.strictEqual(countOf(order, 'arrangeAndLayout'), 0,
    'nothing is animating, so there is no single movement to make');
  assert.ok(order.includes('layout'));
}
{
  // PATH ONE, with the flag live: the count did not change, so an arrange alone -- animated because a
  // visible open combo IS involved. The existing unanimated case could not tell the passed flag from a
  // hard-coded `false`.
  const { api, calls, order } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    growsOnMerge: false,
    openCombos: ['open1'],
    shownItems: ['open1'],
  });
  await api.expand([{ id: 'n1', type: 'node', parentId: 'open1' }], { animate: true });
  assert.strictEqual(countOf(order, 'layout'), 0, 'no layout: nothing changed at the top level');
  assert.strictEqual(countOf(order, 'arrangeAndLayout'), 0);
  const arrangeCall = findCall(calls, 'combo.arrange');
  assert.deepStrictEqual(arrangeCall[1], ['open1']);
  assert.strictEqual(arrangeCall[2].animate, true,
    'animated, because the combo whose contents moved is on screen');
}
{
  // And the same arrange-alone path with the combo OFF screen, which must not animate. Two cases with
  // opposite answers are what make the flag live rather than constant.
  const { api, calls } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }],
    links: [],
    growsOnMerge: false,
    openCombos: ['open1'],
    shownItems: [],
  });
  await api.expand([{ id: 'n1', type: 'node', parentId: 'open1' }], { animate: true });
  assert.strictEqual(findCall(calls, 'combo.arrange')[2].animate, false,
    'an off-screen rearrangement costs no animation');
}
{
  // The arrange-alone path resolves the OUTER promise: it is the last thing that happens.
  const { api } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [], growsOnMerge: false,
  });
  const settled = await api.expand([{ id: 'n', type: 'node', parentId: 'c1' }], { animate: false })
    .then(() => 'RESOLVED', () => 'REJECTED');
  assert.strictEqual(settled, 'RESOLVED', 'an arrange-only expand still resolves');
}

// --- every collaborator's rejection reaches the caller ---------------------------------------------
{
  // Three `.then(_, reject)` wirings, one per collaborator. Only the filter's was exercised, so the
  // arrange's and the layout's could be dropped and the expand would hang instead of failing.
  const arrange = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [], arrangeRejects: true,
  });
  await assert.rejects(() => arrange.api.expand([{ id: 'n', type: 'node' }], { animate: false }),
    /arrange failed/, 'a failed arrange rejects the expand');
  const layout = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [], layoutRejects: true,
  });
  await assert.rejects(() => layout.api.expand([{ id: 'n', type: 'node' }], { animate: false }),
    /layout failed/, 'and so does a failed layout');
  const filter = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [], filterRejects: true,
  });
  await assert.rejects(
    () => filter.api.expand([{ id: 'n', type: 'node' }], { filter: { filterFn: () => true } }),
    /filter failed/,
  );
}

// --- the items reach the merge unwrapped, and as an array ------------------------------------------
{
  const { api, merged, order } = build({ modelItems: [], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false });
  assert.ok(order.includes('unwrapItems'), 'the payload is normalised on the way in');
  assert.strictEqual(merged[0][0][0].unwrapped, true,
    'and it is the UNWRAPPED items that get merged');
}
{
  // A single item, not an array. `toArray` is what makes the rest of the pipeline -- which indexes and
  // iterates -- work at all.
  const { api, merged } = build({ modelItems: [], links: [] });
  await api.expand({ id: 'solo', type: 'node' }, { animate: false });
  assert.ok(Array.isArray(merged[0][0]), 'a bare object is coerced to an array');
  assert.strictEqual(merged[0][0].length, 1);
  assert.strictEqual(merged[0][0][0].id, 'solo');
}

// --- the top-level defaults, and the order the three resolvers run in ------------------------------
{
  // No options at all. Every assertion here is about a default that the other cases supply themselves,
  // so none of them could see it.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }]);
  assert.deepStrictEqual(calls.filter(c => 'allowDraw' === c[0]), [['allowDraw', true]],
    'animate defaults to TRUE, so drawing is not suppressed');
  const arrangeOpts = findCall(calls, 'combo.arrange')[2];
  assert.strictEqual(arrangeOpts.time, 1000, 'and time to 1000');
  // `resolveArrange` reads the easing out of the ALREADY-RESOLVED layout, so the two resolvers have to
  // run in that order. Resolved the other way round the layout bag is still raw and has no easing.
  assert.strictEqual(arrangeOpts.easing, 'cubic',
    "the arrange takes the layout's resolved easing, so the layout must be resolved first");
  const layoutOpts = findCall(calls, 'layout')[2];
  assert.strictEqual(layoutOpts.animate, true, 'the top-level animate is pushed into the layout');
  assert.strictEqual(layoutOpts.time, 1000, 'and so is the time');
}
{
  // The top-level animation settings are pushed DOWN into the layout, rather than the layout keeping its
  // own. Distinct values, so neither can stand in for a default.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, time: 250 });
  const layoutOpts = findCall(calls, 'layout')[2];
  assert.strictEqual(layoutOpts.animate, false);
  assert.strictEqual(layoutOpts.time, 250);
  assert.strictEqual(findCall(calls, 'combo.arrange')[2].time, 250,
    'and into the arrange');
}
{
  // The FIRST defaults pass inside `resolveLayout` fills the layout from four top-level options. Nothing
  // supplied any of them, so the whole pass could be deleted. `fit: true` is the sharpest of the four:
  // it has to beat the `fit: false` default that follows it.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], {
    animate: false, fit: true, straighten: false, tidy: false, tightness: 9,
  });
  const opts = findCall(calls, 'layout')[2];
  assert.strictEqual(opts.fit, true, "the caller's top-level fit beats the expand default of false");
  assert.strictEqual(opts.straighten, false);
  assert.strictEqual(opts.tidy, false);
  assert.strictEqual(opts.tightness, 9);
}
{
  // A sequential layout with the default adaptive fix takes the same correction as organic: the layout
  // implements adaptivity itself, so the FIXER is told not to do it again.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { name: 'sequential' } });
  const opts = findCall(calls, 'layout')[2];
  assert.strictEqual(opts.mode, 'adaptive');
  assert.strictEqual(opts.fix, 'none');
  // And a layout that is NEITHER keeps its adaptive fix, with no mode set.
  const { api: structural, calls: c2 } = build({
    modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
  });
  await structural.expand([{ id: 'n', type: 'node' }],
    { animate: false, layout: { name: 'structural' } });
  const other = findCall(c2, 'layout')[2];
  assert.strictEqual(other.fix, 'adaptive', 'structural relies on the fixer, so the fix stands');
  assert.strictEqual(other.mode, undefined);
  assert.strictEqual(other.absoluteFixed, false);
}
{
  // `'none'` is a RECOGNISED fix mode, so it survives normalisation rather than falling back to adaptive.
  // Nothing distinguished a recognised mode from an unrecognised one except `'adjacent'`.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { fix: 'none' } });
  const opts = findCall(calls, 'layout')[2];
  assert.strictEqual(opts.fix, 'none', "'none' is in the table and is kept");
  assert.strictEqual(opts.mode, undefined, 'so the adaptive correction does not apply');
  assert.strictEqual(opts.absoluteFixed, true, 'and a non-adaptive fix is absolute');
  // Every mode in the table survives; only something outside it becomes adaptive.
  for (const mode of ['nonadjacent', 'all']) {
    const { api: each, calls: c } = build({
      modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [],
    });
    await each.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { fix: mode } });
    assert.strictEqual(findCall(c, 'layout')[2].fix, mode, `${mode} is recognised`);
  }
}
{
  // The packing rule tests `false === tidy`, not falsiness. A tidy of `0` is a strange thing to pass and
  // is transcribed as not triggering the rule -- pinned, because `!tidy` is the obvious paraphrase.
  const { api, calls } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
  await api.expand([{ id: 'n', type: 'node' }], { animate: false, layout: { tidy: 0 } });
  assert.strictEqual(findCall(calls, 'layout')[2].packing, 'adaptive',
    'a falsy-but-not-false tidy leaves the packing alone');
}

// --- the filter options, in detail ----------------------------------------------------------------
{
  // No `filterFn`, or one that is not callable, means no filter at all. `{}` and a string are both
  // things a caller passes when it half-configured a filter, and neither may run one.
  for (const filter of [{}, { filterFn: 'not a function' }, { updateGlyph: true }]) {
    const { api, order } = build({ modelItems: [{ id: 'a', type: 'node', x: 0, y: 0 }], links: [] });
    await api.expand([{ id: 'n', type: 'node' }], { animate: false, filter });
    assert.strictEqual(countOf(order, 'filter'), 0,
      `filter ${JSON.stringify(filter)} is not a filter`);
  }
}
{
  const { api, calls } = build({ modelItems: [], links: [] });
  const filterFn = () => true;
  // 1001 is deliberately not divisible by 5: an unfloored fifth is 200.2, which is not a duration.
  await api.expand([{ id: 'n', type: 'node' }], { time: 1001, filter: { filterFn } });
  const filterOpts = calls.filter(c => 'filter' === c[0])[0][2];
  assert.strictEqual(filterOpts.time, 200, 'floored, so the duration is a whole number of ms');
  assert.strictEqual(filterOpts.resolvedByFilterOptions, true,
    'the filter options go through filterOptions, so it inherits the chart-wide filter defaults');
  // `filterOptions` deep-clones, so a function property does not survive it -- and the options handed to
  // the controller are themselves a `cloneDeep`, so the predicate is not on them either.
  assert.strictEqual(filterOpts.filterFn, undefined,
    'the options reaching the controller carry no function; the predicate travels separately');
  // Which is exactly why `resolveFilter` re-attaches `filterFn` onto its own result: the predicate
  // closure reads `resolved.filter.filterFn`, so without the re-attachment there is nothing to call.
  const predicate = calls.filter(c => 'filter' === c[0])[0][1];
  assert.strictEqual(predicate({ id: 'n' }), true,
    "the predicate can still reach the caller's filterFn");
  assert.strictEqual(findCall(calls, 'combo.arrange')[2].time, 801,
    "and what is left of the budget goes to what follows");
}

// --- createLink -----------------------------------------------------------------------------------
{
  const source = { id: 'a', type: 'node', x: 3, y: 4 };
  const { api, calls, order } = build({ itemsById: { a: source } });
  const promise = api.createLink('a', 'newlink', { style: { c: 'red' } });

  // The listener is registered BEFORE the merge, so a synchronous drag-end cannot be missed.
  assert.ok(order.indexOf('privateOn') < order.indexOf('merge'));

  const [, mergedItems] = findCall(calls, 'merge');
  const [placeholder, link] = mergedItems;
  assert.strictEqual(placeholder.type, 'node');
  assert.strictEqual(placeholder.du, true, 'the placeholder is a dummy node');
  assert.strictEqual(placeholder.x, 3, "at the source node's position");
  assert.strictEqual(placeholder.y, 4);
  assert.ok(placeholder.id.startsWith('dummyEnd'));
  assert.strictEqual(link.type, 'link');
  assert.strictEqual(link.id, 'newlink');
  assert.strictEqual(link.id1, 'a');
  assert.strictEqual(link.id2, placeholder.id, 'the link runs to the placeholder');
  assert.strictEqual(link._du, true);
  assert.strictEqual(link.c, 'red', "the caller's style is merged in");

  const [, draggerId, dragState] = findCall(calls, 'createNewLinkEndDragger');
  assert.strictEqual(draggerId, 'newlink');
  // The projections differ per axis (`x * 10 + 1`, `y * 100 + 2`), so x-through-y is visible here.
  assert.deepStrictEqual(dragState, {
    x: 31, y: 402, dragging: { startX: 31, startY: 402, started: true },
  }, 'the drag starts at the source, in VIEW coordinates, each axis through its own projection');

  // A drag that ended on empty space returns the reserved id, which counts as nothing.
  const [, , handler] = findCall(calls, 'privateOn');
  handler({ type: 'create-link', id: 'newlink' });
  assert.strictEqual(await promise, null);
  assert.ok(findCall(calls, 'removeItem'), 'and the placeholder is removed');
  assert.ok(findCall(calls, 'privateOff'),
    'and the listener unregisters, or the next creation would resolve this promise too');
}
{
  const source = { id: 'a', type: 'node', x: 0, y: 0 };
  const { api, calls } = build({ itemsById: { a: source } });
  const promise = api.createLink('a', 'newlink');
  const [, , handler] = findCall(calls, 'privateOn');
  handler({ type: 'something-else', id: 'x' });
  handler({ type: 'create-link', id: 'realLink' });
  assert.strictEqual(await promise, 'realLink',
    'a different id means a real link was created, and that id is returned');
}
{
  // A duplicate link id is a programming error and throws; the other refusals are ordinary outcomes of
  // a gesture starting in the wrong place, and resolve with null.
  const { api } = build({ itemsById: { a: { id: 'a', type: 'node' }, taken: { id: 'taken' } } });
  await assert.rejects(() => api.createLink('a', 'taken'), /LinkId \(taken\) already exists/);
  assert.strictEqual(await api.createLink('missing', 'l'), null, 'no source node');
  assert.strictEqual(await api.createLink('', 'l'), null, 'no source id');
  const { api: linkSource } = build({ itemsById: { l1: { id: 'l1', type: 'link' } } });
  assert.strictEqual(await linkSource.createLink('l1', 'l'), null, 'the source is not a node');
  const { api: noId } = build({ itemsById: { a: { id: 'a', type: 'node' } } });
  assert.strictEqual(await noId.createLink('a', ''), null, 'no link id');
}
{
  // The `!sourceNodeId` half of the guard is separately load-bearing. A node registered under a FALSY id
  // is findable, so `!source` would not fire -- the id itself has to be checked, or the link would be
  // created with a falsy `id1`.
  const { api, calls } = build({ itemsById: { 0: { id: 0, type: 'node', x: 1, y: 1 } } });
  assert.strictEqual(await api.createLink(0, 'l'), null,
    'a falsy source id is refused even though the item exists');
  assert.strictEqual(findCall(calls, 'merge'), undefined, 'and nothing was merged');
}
{
  // The reserved id is stripped of its sub-item suffix before use, and the STRIPPED id is what the link
  // gets, what the dragger is told, and what the drag-end comparison uses. All three read the same
  // variable, and with an unsuffixed id every one of them looks identical to the raw argument.
  const source = { id: 'a', type: 'node', x: 2, y: 3 };
  const { api, calls } = build({ itemsById: { a: source } });
  const promise = api.createLink('a', 'newlink\u2704sub');
  const link = findCall(calls, 'merge')[1][1];
  assert.strictEqual(link.id, 'newlink', 'the link takes the base id');
  assert.strictEqual(findCall(calls, 'createNewLinkEndDragger')[1], 'newlink',
    'and so does the dragger -- it is dragging that link, not a sub-item of it');
  const [, , handler] = findCall(calls, 'privateOn');
  handler({ type: 'create-link', id: 'newlink' });
  assert.strictEqual(await promise, null,
    'and the drag-end comparison is against the base id too, so the placeholder counts as nothing');
}
{
  // The style must itself be an object. `{style: 'red'}` is a plausible caller mistake and must be
  // ignored rather than spread over the link.
  const { api, calls } = build({ itemsById: { a: { id: 'a', type: 'node', x: 0, y: 0 } } });
  api.createLink('a', 'l', { style: 'red' });
  const link = findCall(calls, 'merge')[1][1];
  assert.deepStrictEqual(Object.keys(link).sort(),
    ['_du', 'id', 'id1', 'id2', 'type'], 'a non-object style contributes nothing');
}
{
  // The link's own fields WIN over the style: `mergeInto(style, {...})` merges the link definition INTO
  // the style, so a style carrying an `id` cannot hijack the link. Reversing the two arguments would
  // look like the same call and produce a link with the wrong identity.
  const { api, calls } = build({ itemsById: { a: { id: 'a', type: 'node', x: 0, y: 0 } } });
  api.createLink('a', 'l', {
    style: { id: 'HIJACK', id1: 'ELSEWHERE', type: 'node', _du: false, c: 'red' },
  });
  const link = findCall(calls, 'merge')[1][1];
  assert.strictEqual(link.id, 'l', "the link's own id stands");
  assert.strictEqual(link.id1, 'a');
  assert.strictEqual(link.type, 'link');
  assert.strictEqual(link._du, true);
  assert.strictEqual(link.c, 'red', 'while the style still contributes what it may');
}
{
  // The style is only read when it is an object, and private members are stripped from it.
  const { api, calls } = build({ itemsById: { a: { id: 'a', type: 'node', x: 0, y: 0 } } });
  api.createLink('a', 'l', { style: { c: 'red', _private: 1 } });
  const link = findCall(calls, 'merge')[1][1];
  assert.strictEqual(link.c, 'red');
  assert.strictEqual(link._private, undefined, 'underscored members are filtered out');
  const { api: noStyle, calls: c2 } = build({
    itemsById: { a: { id: 'a', type: 'node', x: 0, y: 0 } },
  });
  noStyle.createLink('a', 'l', 'not an object');
  assert.strictEqual(findCall(c2, 'merge')[1][1].id, 'l', 'a non-object options is ignored safely');
  // BOTH halves of the guard are load-bearing: a callable carrying a `style` is still not an options
  // object, and its style is not read.
  const { api: fnOptions, calls: c3 } = build({
    itemsById: { a: { id: 'a', type: 'node', x: 0, y: 0 } },
  });
  const callable = () => {};
  callable.style = { c: 'red' };
  fnOptions.createLink('a', 'l', callable);
  assert.strictEqual(findCall(c3, 'merge')[1][1].c, undefined,
    'options must itself be an object before its style counts');
}

console.log('MODULE: all assertions passed');
