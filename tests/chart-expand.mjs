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
import { createChartExpandApi } from '../src/chartExpandApi.js';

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

  const internalApi = {
    privateEach: (query, visit) => {
      order.push(`privateEach:${query.type}/${query.items}`);
      if ('link' === query.type) links.forEach(visit);
      else modelItems.forEach(visit);
    },
    setProperties: record('setProperties'),
    combo: () => ({
      isOpen: id => Boolean((o.openCombos ?? []).includes(id)),
      arrange: (...args) => {
        order.push('combo.arrange');
        calls.push(['combo.arrange', ...args]);
        return Promise.resolve('ARRANGED');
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
      return Promise.resolve('LAID_OUT');
    },
    allowDraw: record('allowDraw'),
    getItem: id => (o.itemsById ?? {})[id],
    removeItem: record('removeItem'),
    merge: record('merge'),
  };

  const model = {
    each: (query, flag, visit) => {
      order.push('model.each');
      modelItems.forEach(visit);
    },
    topParentId: id => (o.topParents ?? {})[id] ?? id,
    isItemShown: id => Boolean((o.shownItems ?? []).includes(id)),
  };

  const merged = [];
  const api = createChartExpandApi({
    state: {
      model,
      view: { worldToViewX: x => x * 10, worldToViewY: y => y * 10 },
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
    filterOptions: raw => ({ ...raw, type: 'all', items: 'underlying', resolvedByFilterOptions: true }),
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
    unwrapItems: items => items,
  });

  return { api, order, calls, merged, internalApi };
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
  assert.deepStrictEqual(dragState, {
    x: 30, y: 40, dragging: { startX: 30, startY: 40, started: true },
  }, 'the drag starts at the source, in VIEW coordinates');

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
