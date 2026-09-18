/**
 * Persisted suite for `src/createLinkDragger.js` and `src/viewPanDragger.js` (2 importers each).
 *
 * Two drag gestures, in one suite because they share every fixture — a chart double with a model, a view and
 * both event buses — and because the most interesting thing about them is how *differently* they read the
 * same legacy `dragstart` return value. Testing them side by side is what makes that contrast an assertion
 * rather than a comment.
 *
 * Both were damaged in the same way and are the reason this pair is worth a suite at all.
 *
 * ### The corruption, seven sites across the two modules
 * Every one read `legacyEvents(pointer, [])` or `events(pointer, [])` — calling an event bus as if it were a
 * function, the `X(t, [])` fingerprint. The intended callee is `getView()`. Left as found, a link drag or a
 * pan would throw `"legacyEvents is not a function"` the instant it started. The suite pins this the only way
 * that is meaningful: the event buses in the fixture are **not callable**, so any surviving site would throw,
 * and the view double **counts its calls**, so the corrected sites are shown to go through `getView()`.
 *
 * ### The inverted legacy protocol
 * `viewPanDragger` treats *anything that is not a plain object* as a refusal, and a plain object as **axis
 * constraints**. `createLinkDragger` treats any truthy return as a veto. Same event, same bus, opposite
 * readings — so a change that unified them would break one gesture, and each polarity is asserted against a
 * table of returns including the awkward middle cases: `Date`, arrays, `0`, `''`.
 *
 * ### Two preserved deviations, pinned as-written
 *
 *  1. **`createLinkDragger` fires the legacy `prechange` before consulting the veto**, so a cancelled drag
 *     still announces a change that never happens. The modern `prechange` is correctly inside the guard.
 *     Both are asserted, on the cancelled path, where they disagree.
 *  2. **`viewPanDragger.dragMove` reads `started` from the *initial* props object**, not from the incoming
 *     pointer. That works only because the pointer layer mutates its props in place rather than allocating
 *     per frame. The case below drives it with a *fresh* pointer object to show the deviation is real, and
 *     then with the aliased one to show why it does not bite in production.
 *
 * ### And two details that would be easy to lose
 *
 *  - **No link exists during a link drag.** The caller has already inserted a placeholder link pointing at a
 *    placeholder node, and the dragger just moves that node. The rubber band is an ordinary link rendered
 *    normally. So the assertions are about `moveAllNodesTo` and about what is merged on drop, never about
 *    drawing.
 *  - **`rebaseline` moves the offsets *and* the drag origin together.** A zoom mid-pan invalidates the
 *    accumulated delta, and resetting only one of the two makes the view jump by the whole of it. The case
 *    below zooms mid-drag and checks the view does not jump.
 *
 * Run: node core-drag-gestures.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createLinkDragger } from '../src/input/createLinkDragger.js';
import { viewPanDragger } from '../src/input/viewPanDragger.js';

/**
 * An event bus double that records what was fired.
 *
 * DELIBERATELY NOT CALLABLE. The corruption this pair carried was calling these as functions, so a plain
 * object here means any surviving site throws a `TypeError` rather than quietly doing something odd.
 */
const busOf = ({ triggerResults = {} } = {}) => {
  const fired = [];
  // `fire` and `privateFire` are different channels -- one reaches consumer handlers, the other does
  // not -- so the double records WHICH was used. Left indistinguishable, as it first was, a redraw
  // request could be promoted to a public event without any assertion noticing.
  const channels = [];
  return {
    fired,
    channels,
    names: () => fired.map(([name]) => name),
    channelOf: name => channels.filter(([fired_]) => fired_ === name).map(([, via]) => via),
    trigger(name, ...args) {
      fired.push([name, ...args]);
      channels.push([name, 'trigger']);
      return Object.prototype.hasOwnProperty.call(triggerResults, name)
        ? triggerResults[name]
        : undefined;
    },
    fire(name, ...args) { fired.push([name, ...args]); channels.push([name, 'fire']); },
    privateFire(name, ...args) { fired.push([name, ...args]); channels.push([name, 'privateFire']); },
  };
};

/**
 * A view double. Counts `getView()` calls through the factory below, and applies a scale so that
 * view-to-world is not the identity — otherwise a dragger that forgot to convert would pass.
 */
const viewOf = ({ scale = 2, offsetX = 0, offsetY = 0, zoom = 1 } = {}) => {
  const state = { offsetX, offsetY, zoom };
  const calls = [];
  return {
    state,
    calls,
    viewToWorldX: x => x * scale,
    viewToWorldY: y => y * scale,
    cancelScroll() { calls.push('cancelScroll'); },
    offsetX(value) {
      if (value === undefined) return state.offsetX;
      state.offsetX = value;
      calls.push(['offsetX', value]);
      return value;
    },
    offsetY(value) {
      if (value === undefined) return state.offsetY;
      state.offsetY = value;
      calls.push(['offsetY', value]);
      return value;
    },
    zoom(value) {
      if (value === undefined) return state.zoom;
      state.zoom = value;
      return value;
    },
  };
};

/** A model double over a dict of items. */
const modelOf = items => {
  const byId = new Map(items.map(item => [item.id, item]));
  const log = [];
  return {
    log,
    getByID: id => byId.get(id),
    setDirty: id => log.push(['setDirty', id]),
    moveNode: (id, x, y, done) => {
      const item = byId.get(id);
      if (item) {
        item.x = x;
        item.y = y;
      }
      log.push(['moveNode', id, x, y]);
      if (done) done();
    },
    moveAllNodesTo: (nodes, dx, dy) => {
      log.push(['moveAllNodesTo', dx, dy]);
      nodes.forEach((origin, node) => {
        node.x = origin.x + dx;
        node.y = origin.y + dy;
      });
    },
    removeItem: ids => log.push(['removeItem', [...ids]]),
  };
};

/** A pointer props object. `dragging.started` defaults to true, which is the interesting state. */
const pointerOf = ({ x = 0, y = 0, startX = 0, startY = 0, started = true, id, ...rest } = {}) => ({
  x, y, id, ...rest,
  dragging: { startX, startY, started },
});

/** Assembles the chart double the draggers destructure. */
const chartOf = ({ model, view, legacyResults } = {}) => {
  const events = busOf();
  const legacyEvents = busOf({ triggerResults: legacyResults });
  const resolvedView = view || viewOf();
  let getViewCalls = 0;
  return {
    model: model || modelOf([]),
    events,
    legacyEvents,
    controller: { merged: [], merge(items) { this.merged.push(...items); } },
    getView: () => {
      getViewCalls += 1;
      return resolvedView;
    },
    view: resolvedView,
    getViewCalls: () => getViewCalls,
  };
};

/* ==================================================================== createLinkDragger */

/** The standard link-drag fixture: a real source, a placeholder node, a placeholder link. */
const linkDragFixture = ({ legacyResults, target = { id: 'target', x: 50, y: 50 } } = {}) => {
  const source = { id: 'source', x: 0, y: 0 };
  const placeholderNode = { id: 'placeholder', x: 7, y: 8 };
  const placeholderLink = {
    id: 'placeholder-link', id1: 'source', id2: 'placeholder',
    off: 3, _du: true, _disableHitTesting: true,
    d: { userData: 'shared by reference' },
  };
  const items = [source, placeholderNode, placeholderLink];
  if (target) items.push(target);
  const model = modelOf(items);
  const chart = chartOf({ model, legacyResults });
  return { chart, model, source, placeholderNode, placeholderLink, target };
};

// --- the veto at drag start -----------------------------------------------------------------------
{
  // A truthy legacy `dragstart` return vetoes the gesture outright and NOTHING has to be undone, which
  // is why the veto is checked before any state is set up.
  const { chart, placeholderLink, placeholderNode } = linkDragFixture({
    legacyResults: { dragstart: true },
  });
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 1, startY: 2 }));
  assert.strictEqual(dragger, null);
  // The placeholder was not touched, and no view work was done.
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [7, 8]);
  assert.deepStrictEqual(chart.model.log, []);
  assert.strictEqual(chart.getViewCalls(), 0, 'the view is not consulted for a vetoed gesture');
  // The `dragstart` trigger carries the gesture name, the LINK's id, and the start coordinates.
  assert.deepStrictEqual(chart.legacyEvents.fired, [
    ['dragstart', 'dummy', 'placeholder-link', 1, 2, null],
  ]);
}
{
  // ANY truthy value vetoes -- unlike `viewPanDragger`, where a plain object is a request rather than a
  // refusal. The contrast is the point, so the same table is used for both and the answers differ.
  for (const result of [true, 1, 'yes', {}, [], new Date(), { x: false }]) {
    const { chart, placeholderLink } = linkDragFixture({ legacyResults: { dragstart: result } });
    assert.strictEqual(createLinkDragger(chart, placeholderLink, pointerOf()), null,
      `${JSON.stringify(result)} vetoes a link drag`);
  }
  // And any falsy value proceeds.
  for (const result of [undefined, null, false, 0, '', NaN]) {
    const { chart, placeholderLink } = linkDragFixture({ legacyResults: { dragstart: result } });
    assert.notStrictEqual(createLinkDragger(chart, placeholderLink, pointerOf()), null,
      `${JSON.stringify(result)} permits a link drag`);
  }
}

// --- the dragger's shape --------------------------------------------------------------------------
{
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 10, startY: 20 }));

  assert.strictEqual(dragger.type, 'create-link');
  assert.strictEqual(dragger.rebuild, 2, 'a full rebuild -- a new link changes the graph');
  assert.strictEqual(dragger.scrollable, true, 'dragging to the edge may auto-scroll');
  assert.strictEqual(dragger.getCursor(), 'move');
  // `getDragIds` reports the LINK, not the placeholder node -- that is what drag-over compares against.
  assert.deepStrictEqual(dragger.getDragIds(), ['placeholder-link']);
  // THE CORRUPTION SITE. The drag origin is the start point converted to world coordinates through
  // `getView()`. The view double scales by 2, so an unconverted origin would read (10, 20).
  assert.strictEqual(chart.getViewCalls() >= 2, true, 'getView() was called for both axes');
  // Verified through behaviour below rather than by reading a private -- see the dragMove case.
}
{
  // `getLastProps`/`setLastProps` round-trip, which is how the controller hands the current pointer back.
  const { chart, placeholderLink } = linkDragFixture();
  const start = pointerOf({ x: 1, y: 2 });
  const dragger = createLinkDragger(chart, placeholderLink, start);
  assert.strictEqual(dragger.getLastProps(), start);
  const next = pointerOf({ x: 3, y: 4 });
  dragger.setLastProps(next);
  assert.strictEqual(dragger.getLastProps(), next);
}

// --- dragMove -------------------------------------------------------------------------------------
{
  // The placeholder node follows the cursor, moved by a WORLD-SPACE delta from the world-space origin.
  // Start (10, 20) is world (20, 40); moving to (30, 20) is world (60, 40), so the delta is (40, 0).
  const { chart, placeholderLink, placeholderNode } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 10, startY: 20 }));

  dragger.dragMove(pointerOf({ x: 30, y: 20 }));
  assert.deepStrictEqual(
    chart.model.log.filter(([kind]) => kind === 'moveAllNodesTo'),
    [['moveAllNodesTo', 40, 0]],
    'the delta is in world units, so the view conversion happened');
  // Applied from the node's ORIGINAL position, so the node is at (7 + 40, 8 + 0).
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [47, 8]);
}
{
  // MOVES DO NOT ACCUMULATE DRIFT. `moveAllNodesTo` works from a map of node to original position, so
  // the same delta applied twice lands in the same place -- and a smaller delta after a larger one moves
  // BACK rather than further. That is the property the baseline map exists for.
  const { chart, placeholderLink, placeholderNode } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 0, startY: 0 }));

  dragger.dragMove(pointerOf({ x: 50, y: 0 }));
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [107, 8]);
  dragger.dragMove(pointerOf({ x: 50, y: 0 }));
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [107, 8], 'idempotent');
  dragger.dragMove(pointerOf({ x: 10, y: 0 }));
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [27, 8], 'and it moves back');
}
{
  // HIT TESTING IS SUSPENDED LAZILY, on the first actual move -- so a press with no movement never
  // disturbs it. BOTH placeholders are excused: they sit directly under the cursor and would otherwise
  // shadow the drop target the user is aiming at.
  const { chart, placeholderLink, placeholderNode } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());

  assert.strictEqual(placeholderNode._disableHitTesting, undefined, 'nothing yet');
  dragger.dragMove(pointerOf({ x: 5, y: 5 }));
  assert.strictEqual(placeholderNode._disableHitTesting, true);
  assert.strictEqual(placeholderLink._disableHitTesting, true);
  // Both are marked dirty so the change reaches the render pass, and a redraw is requested.
  assert.deepStrictEqual(
    chart.model.log.filter(([kind]) => kind === 'setDirty'),
    [['setDirty', 'placeholder'], ['setDirty', 'placeholder-link']]);
  assert.deepStrictEqual(chart.events.fired, [['redraw', 2]]);
  // ON THE PRIVATE CHANNEL. A redraw request is internal plumbing, not something a consumer handler
  // should see; `privateFire` is what keeps it off the public bus. The name and argument alone cannot
  // tell the two channels apart, which is why the double records which was used.
  assert.deepStrictEqual(chart.events.channelOf('redraw'), ['privateFire']);

  // AND ONLY ONCE. A second move does not re-suspend or re-request a redraw, which would be a redraw
  // per frame for the whole gesture.
  dragger.dragMove(pointerOf({ x: 6, y: 6 }));
  assert.deepStrictEqual(chart.events.fired, [['redraw', 2]], 'still one redraw');
  assert.strictEqual(
    chart.model.log.filter(([kind]) => kind === 'setDirty').length, 2);
}
{
  // After `endDrag` the dragger is inert: a late `dragMove` does nothing rather than moving a node that
  // has been removed.
  const { chart, placeholderLink, placeholderNode } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.endDrag(true);
  const before = chart.model.log.length;
  dragger.dragMove(pointerOf({ x: 99, y: 99 }));
  assert.strictEqual(chart.model.log.length, before, 'nothing happened');
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [7, 8]);
}

// --- afterDraw: the drop target is resolved from the rendered frame -------------------------------
{
  // What is under the cursor can only be known once the frame reflects the moved placeholder, so the hit
  // test is handed in after the draw. The result is STASHED ON THE POINTER PROPS, which is how `endDrag`
  // knows the drop target without hit testing again.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ x: 11, y: 22 }));

  const asked = [];
  const overId = dragger.afterDraw((x, y) => {
    asked.push([x, y]);
    return 'target';
  });
  assert.deepStrictEqual(asked, [[11, 22]], 'hit tested at the last pointer position');
  assert.strictEqual(overId, 'target');
  assert.strictEqual(dragger.getLastProps().id, 'target', 'stashed on the props');
  // `drag-over` fired on both buses, once, with the id.
  assert.deepStrictEqual(chart.legacyEvents.names().slice(1), ['dragover']);
  assert.deepStrictEqual(chart.events.names(), ['drag-over']);
}
{
  // DRAG-OVER FIRES ONLY ON CHANGE. The previous id is threaded through the return value, so hovering the
  // same target for fifty frames fires once. A version that fired per frame would flood a handler.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'target');
  dragger.afterDraw(() => 'target');
  dragger.afterDraw(() => 'target');
  assert.strictEqual(chart.events.names().filter(name => name === 'drag-over').length, 1);
  // Moving onto something else fires again.
  dragger.afterDraw(() => 'source');
  assert.strictEqual(chart.events.names().filter(name => name === 'drag-over').length, 2);
  // And leaving onto nothing fires once more -- so a handler can clear its highlight.
  dragger.afterDraw(() => undefined);
  assert.strictEqual(chart.events.names().filter(name => name === 'drag-over').length, 3);
}
{
  // Hovering the DRAGGED LINK ITSELF does not fire drag-over, because `dragIds[0] === overId` short
  // circuits. Worth pinning: the rubber band is under the cursor for the whole gesture.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'placeholder-link');
  assert.deepStrictEqual(chart.events.names(), [], 'no drag-over for the drag\'s own item');
}
{
  // A SUB-ID is stripped for the drag-over id but the raw id is what lands on the props -- the sub-id is
  // reported separately to the legacy handler.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'target✄t');
  const [, overId, , , subId] = chart.legacyEvents.fired.find(([name]) => name === 'dragover');
  assert.strictEqual(overId, 'target', 'the item id, without the suffix');
  assert.strictEqual(subId, 't', 'and the sub-id passed separately');
  assert.strictEqual(dragger.getLastProps().id, 'target✄t', 'the props keep the raw id');

  // AND THE DROP STRIPS IT TOO. `endDrag` re-derives `targetId` from the raw props id, so without the
  // strip the model lookup would miss -- a link dropped on a node's glyph would silently create
  // nothing. Only reachable by ending a drag whose stashed id carries a suffix, which no other case
  // does: the `afterDraw` assertions above stop before the drop.
  dragger.endDrag(false);
  assert.strictEqual(chart.controller.merged.length, 1, 'a link was created despite the suffix');
  assert.strictEqual(chart.controller.merged[0].id2, 'target', 'retargeted at the bare id');
  const suffixComplete = chart.legacyEvents.fired.find(([name]) => name === 'dragcomplete');
  assert.strictEqual(suffixComplete[2], 'target');
}

// --- endDrag: the commit path ---------------------------------------------------------------------
{
  // A successful drop builds a REAL link, removes both placeholders, and merges it.
  const fixture = linkDragFixture();
  const { chart, placeholderLink, placeholderNode } = fixture;
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 0, startY: 0 }));
  dragger.dragMove(pointerOf({ x: 40, y: 0 }));
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);

  assert.strictEqual(chart.controller.merged.length, 1);
  const [realLink] = chart.controller.merged;
  assert.strictEqual(realLink.id2, 'target', 'retargeted at the drop');
  assert.strictEqual(realLink.id1, 'source', 'and keeps its source');
  assert.notStrictEqual(realLink, placeholderLink, 'a clone, not the placeholder itself');
  // TRANSIENT DRAG STATE MUST NOT SURVIVE. All three are deleted, and all three are asserted -- a
  // version that deleted two of them would leave a link that was permanently un-hit-testable, or
  // permanently offset.
  assert.strictEqual('off' in realLink, false);
  assert.strictEqual('_du' in realLink, false);
  assert.strictEqual('_disableHitTesting' in realLink, false);
  // Both placeholders removed, in one call.
  assert.deepStrictEqual(
    chart.model.log.filter(([kind]) => kind === 'removeItem'),
    [['removeItem', ['placeholder', 'placeholder-link']]]);
  // THE PLACEHOLDER NODE IS PUT BACK FIRST, so it is deleted from where it started. Leaving it
  // displaced would move the real node it stands in for if anything still referred to it.
  assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [7, 8]);
  // `cancelScroll` on the way out, so an auto-scroll in progress stops.
  assert.ok(chart.view.calls.includes('cancelScroll'));
}
{
  // `d` IS CARRIED BY REFERENCE, not deep-copied -- `dPropFilter` is the *recurse* filter. Deliberate:
  // `d` is arbitrary user data and may be large or cyclic, and sharing is safe because the placeholder is
  // deleted immediately. Asserted by identity, which is the only way to tell.
  const fixture = linkDragFixture();
  const { chart, placeholderLink } = fixture;
  const userData = placeholderLink.d;
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);
  assert.strictEqual(chart.controller.merged[0].d, userData, 'the same object');
  // A CYCLIC `d` therefore survives the clone, which a deep copy could not do.
  const cyclic = linkDragFixture();
  cyclic.placeholderLink.d = {};
  cyclic.placeholderLink.d.self = cyclic.placeholderLink.d;
  const cyclicDragger = createLinkDragger(cyclic.chart, cyclic.placeholderLink, pointerOf());
  cyclicDragger.afterDraw(() => 'target');
  assert.doesNotThrow(() => cyclicDragger.endDrag(false));
  assert.strictEqual(cyclic.chart.controller.merged.length, 1);
}
{
  // `dragcomplete` reports the TARGET ID on success and NULL on every refusal, which is how the
  // completion handler knows whether a link was created.
  const succeeded = linkDragFixture();
  const okDragger = createLinkDragger(succeeded.chart, succeeded.placeholderLink, pointerOf());
  okDragger.afterDraw(() => 'target');
  okDragger.endDrag(false);
  const okComplete = succeeded.chart.legacyEvents.fired.find(([name]) => name === 'dragcomplete');
  assert.strictEqual(okComplete[2], 'target');
  // The WHOLE argument list, as a snapshot: gesture name, target, and the drop coordinates in that
  // order. `[2]` alone cannot see the two coordinates transposed, and they are asymmetric here.
  const positioned = linkDragFixture();
  const positionedDragger = createLinkDragger(
    positioned.chart, positioned.placeholderLink, pointerOf({ x: 11, y: 22 }));
  positionedDragger.afterDraw(() => 'target');
  positionedDragger.endDrag(false);
  assert.deepStrictEqual(
    positioned.chart.legacyEvents.fired.find(([name]) => name === 'dragcomplete'),
    ['dragcomplete', 'dummy', 'target', 11, 22]);
  // `dragend` is the veto point, and it is handed the same four things -- so a handler can decide on
  // the basis of where the drop landed. Snapshotted for the same reason: its return value is the only
  // part of it any other assertion touches, which leaves its arguments entirely unchecked.
  assert.deepStrictEqual(
    positioned.chart.legacyEvents.fired.find(([name]) => name === 'dragend'),
    ['dragend', 'dummy', 'target', 11, 22]);
}

// --- endDrag: every way a drop can be refused ------------------------------------------------------
{
  // Four independent refusals: cancelled, vetoed by the legacy `dragend`, dropped on nothing, and
  // dropped on the source. Each must leave the graph untouched and report null.
  const refusals = [
    {
      label: 'cancelled',
      cancelled: true,
      overId: 'target',
    },
    {
      label: 'vetoed by dragend',
      legacyResults: { dragend: true },
      overId: 'target',
    },
    {
      label: 'dropped on nothing',
      overId: undefined,
    },
    {
      label: 'dropped on an id that does not exist',
      overId: 'no-such-item',
    },
    {
      label: 'dropped on its own source -- self-links are refused',
      overId: 'source',
    },
  ];
  for (const { label, cancelled = false, legacyResults, overId } of refusals) {
    const fixture = linkDragFixture({ legacyResults });
    const { chart, placeholderLink, placeholderNode } = fixture;
    const dragger = createLinkDragger(chart, placeholderLink, pointerOf({ startX: 0, startY: 0 }));
    dragger.dragMove(pointerOf({ x: 40, y: 0 }));
    dragger.afterDraw(() => overId);
    dragger.endDrag(cancelled);

    assert.strictEqual(chart.controller.merged.length, 0, `${label}: no link created`);
    assert.strictEqual(
      chart.model.log.some(([kind]) => kind === 'removeItem'), false,
      `${label}: nothing removed -- the caller cleans up its own placeholders`);
    // The placeholder node is still put back, unconditionally.
    assert.deepStrictEqual([placeholderNode.x, placeholderNode.y], [7, 8], `${label}: restored`);
    const complete = chart.legacyEvents.fired.find(([name]) => name === 'dragcomplete');
    assert.ok(complete, `${label}: dragcomplete fired`);
    assert.strictEqual(complete[2], null, `${label}: reported as no link`);
    // And the modern `prechange` did NOT fire, since nothing changed.
    assert.strictEqual(chart.events.names().includes('prechange'), false, `${label}: no prechange`);
  }
}
{
  // THE PRESERVED DEVIATION. The LEGACY `prechange` fires before the veto is consulted, so a cancelled
  // drag still announces a change that never happens. The MODERN one is correctly inside the guard.
  // Both asserted on the cancelled path, where they disagree -- which is the only place the deviation is
  // visible.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'target');
  dragger.endDrag(true);

  assert.deepStrictEqual(
    chart.legacyEvents.fired.filter(([name]) => name === 'prechange'),
    [['prechange', 'move']],
    'the legacy prechange fires even though nothing changed');
  assert.strictEqual(chart.events.names().includes('prechange'), false,
    'while the modern one correctly does not');
  // `dragcomplete` also fires unconditionally, which is the pairing legacy handlers may rely on and the
  // reason this is left as found rather than corrected.
  assert.ok(chart.legacyEvents.names().includes('dragcomplete'));
}
{
  // `endDrag` is idempotent: a second call does nothing. The controller can call it on cancellation and
  // again on teardown, and a link must not be merged twice.
  const { chart, placeholderLink } = linkDragFixture();
  const dragger = createLinkDragger(chart, placeholderLink, pointerOf());
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);
  const firedCount = chart.legacyEvents.fired.length;
  dragger.endDrag(false);
  assert.strictEqual(chart.controller.merged.length, 1, 'one link, not two');
  assert.strictEqual(chart.legacyEvents.fired.length, firedCount, 'and no further events');
}

/* ====================================================================== viewPanDragger */

// --- the inverted legacy protocol -----------------------------------------------------------------
{
  // ANYTHING THAT IS NOT A PLAIN OBJECT REFUSES -- the opposite polarity to `createLinkDragger`, on the
  // same event and the same bus. `onRefused` is called so the caller can undo whatever it did in
  // anticipation of a pan.
  for (const result of [true, 1, 'yes', new Date(), [], [1, 2]]) {
    const chart = chartOf({ legacyResults: { dragstart: result } });
    let refused = 0;
    const dragger = viewPanDragger(chart, pointerOf(), () => { refused += 1; });
    assert.strictEqual(dragger, null, `${JSON.stringify(result)} refuses a pan`);
    assert.strictEqual(refused, 1, 'and onRefused was called exactly once');
  }
  // FALSY returns do not enter the branch at all, so they permit the pan and do NOT call `onRefused`.
  for (const result of [undefined, null, false, 0, '', NaN]) {
    const chart = chartOf({ legacyResults: { dragstart: result } });
    let refused = 0;
    const dragger = viewPanDragger(chart, pointerOf(), () => { refused += 1; });
    assert.notStrictEqual(dragger, null, `${JSON.stringify(result)} permits a pan`);
    assert.strictEqual(refused, 0);
  }
  // THE CONTRAST, stated once: a plain object vetoes a link drag and configures a pan.
  const linkFixture = linkDragFixture({ legacyResults: { dragstart: { x: false } } });
  assert.strictEqual(
    createLinkDragger(linkFixture.chart, linkFixture.placeholderLink, pointerOf()), null);
  const panChart = chartOf({ legacyResults: { dragstart: { x: false } } });
  assert.notStrictEqual(viewPanDragger(panChart, pointerOf(), () => {}), null);
}
{
  // A plain object is read as AXIS CONSTRAINTS, in the legacy API's own short vocabulary -- `x` and `y`,
  // not the long names the dragger exposes. Nullish-coalesced, so an explicit `false` narrows and an
  // absent key leaves the default.
  const both = viewPanDragger(chartOf({ legacyResults: { dragstart: {} } }), pointerOf(), () => {});
  assert.deepStrictEqual(both.direction, { horizontalMovement: true, verticalMovement: true },
    'an empty request narrows nothing');

  const horizontalOnly = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { y: false } } }), pointerOf(), () => {});
  assert.deepStrictEqual(horizontalOnly.direction,
    { horizontalMovement: true, verticalMovement: false });

  const verticalOnly = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { x: false } } }), pointerOf(), () => {});
  assert.deepStrictEqual(verticalOnly.direction,
    { horizontalMovement: false, verticalMovement: true });

  // NULLISH-coalesced, not truthiness-tested: `0` and `''` are falsy but not nullish, so they narrow;
  // `null` and `undefined` leave the default true. That distinction is the whole reason `??` is there.
  const zeroNarrows = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { x: 0 } } }), pointerOf(), () => {});
  assert.strictEqual(zeroNarrows.direction.horizontalMovement, 0, 'a falsy value is taken as given');
  const nullKeeps = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { x: null } } }), pointerOf(), () => {});
  assert.strictEqual(nullKeeps.direction.horizontalMovement, true, 'null leaves the default');
  // BOTH AXES, separately. The two lines are independent, and asserting the `??` on `x` alone leaves
  // the `y` line free to be a `||` -- a copy-paste pair where only one was written correctly is exactly
  // the failure this catches.
  const zeroNarrowsY = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { y: 0 } } }), pointerOf(), () => {});
  assert.strictEqual(zeroNarrowsY.direction.verticalMovement, 0, 'a falsy y is taken as given');
  assert.strictEqual(zeroNarrowsY.direction.horizontalMovement, true, 'and x is untouched');
  const nullKeepsY = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { y: null } } }), pointerOf(), () => {});
  assert.strictEqual(nullKeepsY.direction.verticalMovement, true);
  // AND THE TWO ARE NOT CROSSED. `{ x: false }` must narrow the HORIZONTAL axis. With both keys given
  // distinct falsy values the crossing is visible; with only one key present it is not, because the
  // absent one falls back to the default the crossed read would have produced anyway.
  const distinct = viewPanDragger(
    chartOf({ legacyResults: { dragstart: { x: 0, y: false } } }), pointerOf(), () => {});
  assert.strictEqual(distinct.direction.horizontalMovement, 0, 'x came from x');
  assert.strictEqual(distinct.direction.verticalMovement, false, 'and y from y');
}
{
  // THE `dragstart` TRIGGER'S ARGUMENTS, as a snapshot. The gesture name is `'hand'` -- not `'pan'`,
  // which is the dragger's `type` and a plausible substitution -- there is no item id, and the START
  // coordinates follow in x, y order. Asymmetric numbers, so a transposition cannot pass.
  const chart = chartOf();
  viewPanDragger(chart, pointerOf({ startX: 3, startY: 9 }), () => {});
  assert.deepStrictEqual(chart.legacyEvents.fired, [['dragstart', 'hand', null, 3, 9, null]]);
}

// --- the dragger's shape --------------------------------------------------------------------------
{
  const chart = chartOf();
  const dragger = viewPanDragger(chart, pointerOf(), () => {});
  assert.strictEqual(dragger.type, 'pan');
  assert.strictEqual(dragger.rebuild, 0, 'panning changes no item geometry');
  assert.strictEqual(dragger.getCursor(), 'move');
  // THE CORRUPTION SITE: the view is obtained through `getView()` at construction, and the event bus is
  // not callable -- so a surviving `events(pointer, [])` would have thrown by now.
  assert.ok(chart.getViewCalls() >= 1);
  assert.strictEqual(typeof chart.events, 'object');
  assert.notStrictEqual(typeof chart.events, 'function');
}

// --- dragMove: panning ----------------------------------------------------------------------------
{
  // The pan is the pointer's displacement from the start, added to the offsets AS OF DRAG START. Note
  // this is a VIEW-space displacement, unlike the link dragger's world-space delta -- an offset is
  // already in view units.
  const view = viewOf({ offsetX: 100, offsetY: 200 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 10, startY: 20 }), () => {});

  dragger.dragMove(pointerOf({ x: 40, y: 20 }));
  assert.strictEqual(view.state.offsetX, 130, '100 + (40 - 10)');
  assert.strictEqual(view.state.offsetY, 200, '200 + (20 - 20)');
  // Announced on BOTH event APIs, so old and new handlers both see it.
  assert.deepStrictEqual(chart.events.names(), ['view-change']);
  assert.ok(chart.legacyEvents.names().includes('viewchange'));
}
{
  // ABSOLUTE, NOT INCREMENTAL: the pan is recomputed from the total displacement each frame, so it does
  // not accumulate. Moving out and back returns the view to where it started.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 50, y: 50 }));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [50, 50]);
  dragger.dragMove(pointerOf({ x: 50, y: 50 }));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [50, 50], 'idempotent');
  dragger.dragMove(pointerOf({ x: 0, y: 0 }));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [0, 0], 'and reversible');
}
{
  // AXIS LOCKS zero the locked component rather than skipping the write, so the other axis still tracks.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view, legacyResults: { dragstart: { y: false } } });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 30, y: 40 }));
  assert.strictEqual(view.state.offsetX, 30);
  assert.strictEqual(view.state.offsetY, 0, 'the locked axis is pinned, not merely unwritten');
}

// --- rebaseline: a zoom mid-pan -------------------------------------------------------------------
{
  // A ZOOM MID-PAN invalidates the accumulated delta, because a zoom changes how many world units a
  // pixel of displacement is worth. Rather than rescaling, the baseline is reset: current offsets AND
  // the current pointer position become the new origin.
  //
  // BOTH HALVES HAVE TO MOVE TOGETHER. This is the case that catches doing only one -- the view must not
  // jump by the whole accumulated delta at the moment of the zoom.
  const view = viewOf({ offsetX: 0, offsetY: 0, zoom: 1 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});

  dragger.dragMove(pointerOf({ x: 100, y: 0 }));
  assert.strictEqual(view.state.offsetX, 100, 'panned 100');

  // The user zooms. The next frame re-baselines against the CURRENT offset and the LAST pointer, so a
  // frame with no further pointer movement must leave the offset exactly where it was.
  view.state.zoom = 2;
  dragger.dragMove(pointerOf({ x: 100, y: 0 }));
  assert.strictEqual(view.state.offsetX, 100, 'NO JUMP at the moment of the zoom');

  // And the pan continues smoothly from there: another 50 pixels adds 50 to the rebaselined offset.
  dragger.dragMove(pointerOf({ x: 150, y: 0 }));
  assert.strictEqual(view.state.offsetX, 150);
}
{
  // Rebaselining only happens when the zoom ACTUALLY changed -- otherwise every frame would reset the
  // origin and the pan would never move at all. That is what the `zoom === baseZoom` early return
  // protects, and this is the case that would fail without it.
  const view = viewOf({ offsetX: 0, offsetY: 0, zoom: 1 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 10, y: 0 }));
  dragger.dragMove(pointerOf({ x: 20, y: 0 }));
  dragger.dragMove(pointerOf({ x: 30, y: 0 }));
  assert.strictEqual(view.state.offsetX, 30, 'the pan accumulates across frames at a fixed zoom');
}
{
  // Several zooms in one gesture each rebaseline, so the pan stays continuous throughout.
  const view = viewOf({ offsetX: 0, offsetY: 0, zoom: 1 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  let pointerX = 0;
  for (const zoom of [2, 4, 0.5]) {
    pointerX += 10;
    dragger.dragMove(pointerOf({ x: pointerX, y: 0 }));
    const before = view.state.offsetX;
    view.state.zoom = zoom;
    dragger.dragMove(pointerOf({ x: pointerX, y: 0 }));
    assert.strictEqual(view.state.offsetX, before, `no jump at zoom ${zoom}`);
  }
  // Total travel is 30 pixels, and the offset reflects exactly that despite three rebaselines.
  assert.strictEqual(view.state.offsetX, 30);
}
{
  // REBASELINING HAPPENS ONCE PER ZOOM, NOT ONCE PER FRAME -- and `baseZoom = zoom` is what makes the
  // difference. Leaving `baseZoom` stale re-baselines on every subsequent frame, which produces exactly
  // the same offsets while the drag continues: resetting the origin to the last pointer each frame and
  // adding the one-frame delta accumulates to the same total as measuring from a fixed origin. So no
  // amount of `dragMove` can see it.
  //
  // What can see it is CANCELLING. The rewind is `applyOffsets(view, 0, 0)`, i.e. back to `baseOffset`,
  // so the meaning of "rewind" is "undo everything since the last baseline". Rebaselining every frame
  // shrinks that to the last frame alone. This case pans, zooms, pans twice more and cancels: the whole
  // post-zoom pan must come back, not just the final frame's 50 pixels.
  const view = viewOf({ offsetX: 0, offsetY: 0, zoom: 1 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});

  dragger.dragMove(pointerOf({ x: 100, y: 0 }));
  view.state.zoom = 2;
  dragger.dragMove(pointerOf({ x: 100, y: 0 }));   // the rebaselining frame: offset stays at 100
  assert.strictEqual(view.state.offsetX, 100);
  dragger.dragMove(pointerOf({ x: 150, y: 0 }));
  dragger.dragMove(pointerOf({ x: 200, y: 0 }));
  assert.strictEqual(view.state.offsetX, 200, 'the pan continued past the zoom');

  dragger.endDrag(true);
  assert.strictEqual(view.state.offsetX, 100,
    'rewound to the ZOOM\'s baseline -- the whole post-zoom pan, not merely the last frame');
  // Note what this does NOT claim: the pre-zoom offset of 0 is gone for good, because the zoom's
  // rebaseline deliberately discards it. A cancel after a zoom returns to where the zoom left the view.
}

// --- THE PRESERVED DEVIATION: `started` is read from the initial props ----------------------------
{
  // `dragMove` consults `pointerProps.dragging.started` -- the object captured at construction -- rather
  // than the incoming pointer. Every other dragger reads the current pointer.
  //
  // This works only because the pointer layer MUTATES ITS PROPS IN PLACE rather than allocating a new
  // object per frame. Both halves are shown: a fresh pointer object exposes the deviation, and the
  // aliased one shows why it does not bite in production.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view });
  // Constructed while NOT yet started, which is what a press before the drag threshold looks like.
  const props = pointerOf({ startX: 0, startY: 0, started: false });
  const dragger = viewPanDragger(chart, props, () => {});

  // A FRESH pointer object claiming the drag has started is IGNORED, because the captured props still
  // say otherwise. This is the deviation.
  dragger.dragMove(pointerOf({ x: 50, y: 0, started: true }));
  assert.strictEqual(view.state.offsetX, 0, 'the pan did not engage, despite the pointer saying started');
  assert.deepStrictEqual(chart.events.names(), [], 'and no view-change was announced');
  // The pointer is still RECORDED though, so `rebaseline` has a position to fall back on and `endDrag`
  // can report where the gesture finished.
  assert.strictEqual(dragger.getLastProps().x, 50);

  // Now the ALIASED case: mutating the captured object in place, as the real pointer layer does.
  props.dragging.started = true;
  dragger.dragMove(pointerOf({ x: 50, y: 0 }));
  assert.strictEqual(view.state.offsetX, 50, 'and now it engages');
}

// --- endDrag --------------------------------------------------------------------------------------
{
  // A committed pan leaves the offsets where the drag put them and fires `dragcomplete`.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 60, y: 0 }));
  dragger.endDrag(false);
  assert.strictEqual(view.state.offsetX, 60, 'the pan stands');
  const complete = chart.legacyEvents.fired.find(([name]) => name === 'dragcomplete');
  assert.deepStrictEqual(complete, ['dragcomplete', 'hand', null, 60, 0]);
}
{
  // CANCELLING REWINDS to the baseline offsets -- expressed as applying a zero pan, which is why
  // `applyOffsets` takes a delta rather than absolute values.
  const view = viewOf({ offsetX: 100, offsetY: 200 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 60, y: 70 }));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [160, 270]);
  dragger.endDrag(true);
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [100, 200], 'rewound');
  // A legacy `dragend` veto rewinds the same way.
  const vetoedView = viewOf({ offsetX: 100, offsetY: 200 });
  const vetoedChart = chartOf({ view: vetoedView, legacyResults: { dragend: true } });
  const vetoed = viewPanDragger(vetoedChart, pointerOf({ startX: 0, startY: 0 }), () => {});
  vetoed.dragMove(pointerOf({ x: 60, y: 70 }));
  vetoed.endDrag(false);
  assert.deepStrictEqual([vetoedView.state.offsetX, vetoedView.state.offsetY], [100, 200]);

  // THE REWIND GUARD SUMS BOTH AXES. A pan that moved on ONE axis only still has to be rewound, so
  // `Math.abs(panX) + Math.abs(panY)` cannot be reduced to either term. Both single-axis pans are
  // exercised, since the case above moves on both and could not see either term dropped.
  for (const [dx, dy] of [[0, 70], [60, 0]]) {
    const oneAxis = viewOf({ offsetX: 100, offsetY: 200 });
    const oneAxisChart = chartOf({ view: oneAxis });
    const oneAxisDragger = viewPanDragger(
      oneAxisChart, pointerOf({ startX: 0, startY: 0 }), () => {});
    oneAxisDragger.dragMove(pointerOf({ x: dx, y: dy }));
    assert.deepStrictEqual([oneAxis.state.offsetX, oneAxis.state.offsetY], [100 + dx, 200 + dy]);
    oneAxisDragger.endDrag(true);
    assert.deepStrictEqual([oneAxis.state.offsetX, oneAxis.state.offsetY], [100, 200],
      `a pan on one axis only (${dx}, ${dy}) is still rewound`);
  }
}
{
  // THE REWIND IS GUARDED on the view having actually moved, so cancelling a pan that never panned does
  // NOT fire a spurious `view-change`. That guard is the difference between a cancelled click being
  // silent and it announcing a view change to every handler.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.endDrag(true);
  assert.strictEqual(chart.events.names().includes('view-change'), false, 'no spurious view-change');
  assert.strictEqual(chart.legacyEvents.names().includes('viewchange'), false);
  // A pan that moved and came back to zero displacement is likewise not rewound -- the guard is on the
  // accumulated pan, not on whether any frame happened.
  const returned = viewOf({ offsetX: 0, offsetY: 0 });
  const returnedChart = chartOf({ view: returned });
  const returnedDragger = viewPanDragger(
    returnedChart, pointerOf({ startX: 0, startY: 0 }), () => {});
  returnedDragger.dragMove(pointerOf({ x: 50, y: 0 }));
  returnedDragger.dragMove(pointerOf({ x: 0, y: 0 }));
  const beforeEnd = returnedChart.events.names().filter(name => name === 'view-change').length;
  returnedDragger.endDrag(true);
  assert.strictEqual(
    returnedChart.events.names().filter(name => name === 'view-change').length, beforeEnd,
    'zero net pan means no rewind');
}
{
  // A PRESS THAT NEVER BECAME A DRAG is a background click, which the legacy API reports as a selection
  // change. Only on the COMMITTED branch -- a cancelled click is not a click.
  const clicked = chartOf();
  const clickDragger = viewPanDragger(
    clicked, pointerOf({ startX: 5, startY: 5, started: false }), () => {});
  clickDragger.endDrag(false);
  assert.ok(clicked.legacyEvents.names().includes('selectionchange'));

  const cancelledClick = chartOf();
  const cancelledDragger = viewPanDragger(
    cancelledClick, pointerOf({ startX: 5, startY: 5, started: false }), () => {});
  cancelledDragger.endDrag(true);
  assert.strictEqual(cancelledClick.legacyEvents.names().includes('selectionchange'), false,
    'a cancelled click is not a click');

  // And a real drag does NOT report a selection change, however short.
  const dragged = chartOf();
  const draggedDragger = viewPanDragger(
    dragged, pointerOf({ startX: 0, startY: 0, started: true }), () => {});
  draggedDragger.dragMove(pointerOf({ x: 1, y: 0, started: true }));
  draggedDragger.endDrag(false);
  assert.strictEqual(dragged.legacyEvents.names().includes('selectionchange'), false);
}
{
  // Idempotent, and inert afterwards -- as with the link dragger.
  const view = viewOf({ offsetX: 0, offsetY: 0 });
  const chart = chartOf({ view });
  const dragger = viewPanDragger(chart, pointerOf({ startX: 0, startY: 0 }), () => {});
  dragger.dragMove(pointerOf({ x: 30, y: 0 }));
  dragger.endDrag(false);
  const firedCount = chart.legacyEvents.fired.length;
  dragger.endDrag(false);
  assert.strictEqual(chart.legacyEvents.fired.length, firedCount, 'a second endDrag does nothing');
  dragger.dragMove(pointerOf({ x: 99, y: 0 }));
  assert.strictEqual(view.state.offsetX, 30, 'and a late dragMove does not pan');
}

console.log('MODULE: all assertions passed');
