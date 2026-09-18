/**
 * Persisted suite for `src/dragInteraction.js` (4 importers).
 *
 * Two things here need protecting more than the arithmetic does.
 *
 * **A fixed corruption (GAPS.md §2b, artifact line 9180).** `fireDragOver`'s guard read
 * `if ("arrange" === u)` — comparing the hovered id against a literal method name. `"arrange"` decodes to
 * `e[0]`, element 0 of the local `dragIds`, so the intent is *skip the item being dragged*: dragging a node
 * inevitably hovers over that node, and reporting a drag-over onto the very thing being dragged is
 * meaningless. As shipped the check could never be true, so `drag-over` fired for the dragged item **and**
 * returning its id clobbered the edge-trigger state, suppressing the *next* genuine drag-over onto it. Both
 * halves are pinned.
 *
 * **A preserved deviation.** `handleDragMove` takes the event's `type` from the dragger captured on entry
 * while sending `dragMove` and `getCursor` to the re-fetched *current* one. On a mid-drag handoff the event
 * reports the outgoing dragger's type. Left as found — no evidence of intent either way, and changing it
 * would alter the payload user handlers observe.
 *
 * Run: node tests/core-drag-interaction.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  panAtBoundaryEnabled, maybeScrollDuringDrag, handleDragMove, fireDragOver, dragDelta,
  setHitTestingDisabled,
} from '../src/input/dragInteraction.js';

/** A chart double recording everything the module does to it. */
const makeChart = ({
  dragger,
  scrollAnimation = null,
  options = { dragPan: true, drag: { panAtBoundary: true } },
} = {}) => {
  const log = [];
  const scrollCalls = [];
  const chart = {
    events: { fire: (name, event) => log.push({ kind: 'fire', name, event }) },
    model: { getByID: () => ({}) },
    controller: {
      options: () => options,
      pushAnimation: animation => log.push({ kind: 'pushAnimation', animation }),
    },
    getView: () => ({
      maybeScroll: (pointer, activeDragger, onMove) => {
        scrollCalls.push({ pointer, dragger: activeDragger, onMove });
        return scrollAnimation;
      },
    }),
    interactionsController: {
      getActiveDragger: () => (typeof dragger === 'function' ? dragger() : dragger),
      updateCursor: cursor => log.push({ kind: 'updateCursor', cursor }),
    },
  };
  return { chart, log, scrollCalls, kinds: () => log.map(entry => entry.kind) };
};

/** A dragger double. */
const makeDragger = ({ type = 'moveNodes', scrollable = false, dragIds, cursor = 'default' } = {}) => {
  const moves = [];
  const cursorCalls = [];
  return {
    moves,
    cursorCalls,
    type,
    scrollable,
    dragMove(pointer) { moves.push({ x: pointer.x, y: pointer.y }); },
    getCursor(x, y) { cursorCalls.push({ x, y }); return `${cursor}:${x},${y}`; },
    ...(dragIds === undefined ? {} : { getDragIds: () => dragIds }),
  };
};

const makeEvents = () => {
  const fired = [];
  return { fired, fire: (name, event) => fired.push({ name, event }) };
};
const makeLegacy = () => {
  const triggered = [];
  return { triggered, trigger: (...args) => triggered.push(args) };
};
const eventChart = () => ({ model: { getByID: () => ({}) } });

// --- panAtBoundaryEnabled -------------------------------------------------------------------------
{
  // TWO INDEPENDENT SETTINGS HAVE TO AGREE. `dragPan` is the master switch; the per-drag
  // `panAtBoundary` can opt out of just the auto-scroll part while leaving dragging itself enabled.
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true }), true, 'master on, no drag options');
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: false }), false, 'master off');
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true, drag: { panAtBoundary: true } }), true,
    'both agree');
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true, drag: { panAtBoundary: false } }), false,
    'the per-drag opt-out wins');
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: false, drag: { panAtBoundary: true } }), false,
    'and so does the master switch -- neither can override the other');
}
{
  // AN EMPTY `drag` OBJECT OPTS OUT, which is not the same as absent drag options. The test is
  // `options.drag && !options.drag.panAtBoundary`, so `panAtBoundary` must be *explicitly* truthy once a
  // drag object exists at all.
  //
  // Worth pinning precisely because the doc's "absent drag options mean no objection" is about `drag`
  // being missing, not about the flag being missing -- and the two read the same at a glance.
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true, drag: {} }), false,
    'an empty drag object is an opt-out');
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true, drag: { other: 1 } }), false);
  assert.strictEqual(panAtBoundaryEnabled({ dragPan: true }), true,
    'while no drag object at all is not');
}
{
  // Both switches are read for truthiness rather than compared to `false`, so any falsy value disables.
  [0, '', null, undefined, NaN].forEach(falsy => {
    assert.strictEqual(panAtBoundaryEnabled({ dragPan: falsy }), false, `dragPan ${String(falsy)}`);
    assert.strictEqual(panAtBoundaryEnabled({ dragPan: true, drag: { panAtBoundary: falsy } }), false,
      `panAtBoundary ${String(falsy)}`);
  });
  // And any truthy value enables.
  [1, 'yes', {}].forEach(truthy => {
    assert.strictEqual(panAtBoundaryEnabled({ dragPan: truthy, drag: { panAtBoundary: truthy } }), true);
  });
  // An empty options object disables, rather than throwing.
  assert.strictEqual(panAtBoundaryEnabled({}), false);
}

// --- maybeScrollDuringDrag ------------------------------------------------------------------------
{
  // BOTH CONDITIONS ARE REQUIRED: the dragger must declare itself scrollable AND the options must allow
  // boundary panning. Each is checked on its own, since either alone would look like it works.
  const nonScrollable = makeDragger({ scrollable: false });
  const { chart, scrollCalls } = makeChart({ dragger: nonScrollable, scrollAnimation: {} });
  assert.strictEqual(maybeScrollDuringDrag({ x: 1, y: 1 }, nonScrollable, chart, () => {}), false);
  assert.strictEqual(scrollCalls.length, 0, 'the view is not even asked');

  const scrollable = makeDragger({ scrollable: true });
  const disabled = makeChart({
    dragger: scrollable, scrollAnimation: {}, options: { dragPan: false },
  });
  assert.strictEqual(maybeScrollDuringDrag({ x: 1, y: 1 }, scrollable, disabled.chart, () => {}), false);
  assert.strictEqual(disabled.scrollCalls.length, 0, 'nor when the option forbids it');
}
{
  // WHEN THE VIEW DECLINES TO SCROLL the result is false and nothing is pushed, so the caller applies the
  // move itself. That is the distinction the return value carries.
  const dragger = makeDragger({ scrollable: true });
  const { chart, log, scrollCalls } = makeChart({ dragger, scrollAnimation: null });
  assert.strictEqual(maybeScrollDuringDrag({ x: 1, y: 1 }, dragger, chart, () => {}), false);
  assert.strictEqual(scrollCalls.length, 1, 'the view was asked');
  assert.deepStrictEqual(log, [], 'but nothing was pushed');
}
{
  // WHEN IT DOES SCROLL, the animation is pushed onto the controller and true is returned -- meaning the
  // caller must NOT also apply the move.
  const dragger = makeDragger({ scrollable: true });
  const animation = { marker: 'scroll' };
  const { chart, log } = makeChart({ dragger, scrollAnimation: animation });
  assert.strictEqual(maybeScrollDuringDrag({ x: 1, y: 1 }, dragger, chart, () => {}), true);
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].kind, 'pushAnimation');
  assert.strictEqual(log[0].animation, animation, 'the view\'s animation, by reference');
}
{
  // `onMove` IS HANDED TO THE VIEW RATHER THAN CALLED HERE. Once auto-scrolling starts it repeats every
  // frame, and the drag has to keep updating as the world slides beneath a stationary pointer -- so the
  // view owns the invocation.
  const dragger = makeDragger({ scrollable: true });
  const pointer = { x: 5, y: 6 };
  const onMove = () => {};
  const { chart, scrollCalls } = makeChart({ dragger, scrollAnimation: {} });
  maybeScrollDuringDrag(pointer, dragger, chart, onMove);
  assert.strictEqual(scrollCalls[0].onMove, onMove, 'passed through, not invoked');
  assert.strictEqual(scrollCalls[0].pointer, pointer, 'along with the pointer');
  assert.strictEqual(scrollCalls[0].dragger, dragger, 'and the dragger');
}

// --- handleDragMove -------------------------------------------------------------------------------
{
  // No active dragger: nothing happens at all.
  const { chart, log } = makeChart({ dragger: null });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  assert.deepStrictEqual(log, []);
}
{
  // A NON-PRIMARY POINTER IS IGNORED, so a second finger during a drag does not fight the first.
  const dragger = makeDragger({ dragIds: ['a'] });
  const { chart, log } = makeChart({ dragger });
  handleDragMove({ x: 1, y: 2, isPrimary: false }, chart);
  assert.deepStrictEqual(log, [], 'no event, no cursor update');
  assert.deepStrictEqual(dragger.moves, [], 'and the dragger was not advanced');
}
{
  // The ordinary path: advance the dragger, fire `drag-move`, update the cursor -- in that order.
  const dragger = makeDragger({ type: 'moveNodes', dragIds: ['n1', 'n2'], cursor: 'grab' });
  const { chart, log } = makeChart({ dragger });
  handleDragMove({ x: 10, y: 20, isPrimary: true, lastDownId: 'n1' }, chart);

  assert.deepStrictEqual(dragger.moves, [{ x: 10, y: 20 }], 'the dragger was advanced once');
  assert.deepStrictEqual(log.map(entry => entry.kind), ['fire', 'updateCursor']);
  assert.strictEqual(log[0].name, 'drag-move');
  assert.deepStrictEqual(log[0].event.dragIds, ['n1', 'n2']);
  assert.strictEqual(log[0].event.type, 'moveNodes');
}
{
  // THE REPORTED ID IS THE ONE CAPTURED AT POINTER-DOWN, not whatever is under the cursor now. Mid-drag
  // the pointer is usually somewhere else entirely, but a `drag-move` handler wants to know what is being
  // dragged -- so the origin id is restored onto the pointer before the event is built.
  //
  // Note this MUTATES the caller's pointer, which is observable and worth pinning.
  const dragger = makeDragger({ dragIds: [] });
  const { chart, log } = makeChart({ dragger });
  const pointer = { x: 1, y: 2, isPrimary: true, id: 'under-cursor-now', lastDownId: 'origin' };
  handleDragMove(pointer, chart);
  assert.strictEqual(pointer.id, 'origin', 'the pointer itself was rewritten');
  assert.strictEqual(log[0].event.id, 'origin', 'and the event carries the origin id');
}
{
  // WITH NO `lastDownId` the id becomes `null` rather than being left alone -- the `??` defaults it, so a
  // drag started without a captured id reports no id instead of a stale one.
  const dragger = makeDragger({ dragIds: [] });
  const { chart, log } = makeChart({ dragger });
  const pointer = { x: 1, y: 2, isPrimary: true, id: 'stale' };
  handleDragMove(pointer, chart);
  assert.strictEqual(pointer.id, null);
  assert.strictEqual(log[0].event.id, null);
  // `??` not `||`, so an empty-string capture is preserved rather than nulled. (Both are falsy; only the
  // nullish check keeps `''`.)
  const empty = { x: 1, y: 2, isPrimary: true, id: 'stale', lastDownId: '' };
  handleDragMove(empty, chart);
  assert.strictEqual(empty.id, '', 'an empty id is a captured id');
}
{
  // THE DRAG IDS ARE SNAPSHOTTED ONCE, not re-read per frame -- the set of items being dragged is fixed
  // when the drag starts, and auto-scrolling can invoke the callback many times.
  //
  // Verified by changing what the dragger would report after entry and observing the event still carries
  // the original set.
  let reported = ['first'];
  const dragger = {
    type: 't',
    scrollable: true,
    dragMove() {},
    getCursor: () => 'c',
    getDragIds: () => reported,
  };
  const animation = {};
  const { chart, log, scrollCalls } = makeChart({ dragger, scrollAnimation: animation });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  // Scrolling took over, so nothing has fired yet.
  assert.deepStrictEqual(log.map(entry => entry.kind), ['pushAnimation']);

  reported = ['changed', 'later'];
  scrollCalls[0].onMove({ x: 9, y: 9 });
  const fired = log.find(entry => entry.kind === 'fire');
  assert.deepStrictEqual(fired.event.dragIds, ['first'], 'the snapshot, not the current value');
}
{
  // The snapshot is also COPIED into each event, so a handler mutating `dragIds` cannot corrupt the drag.
  const dragIds = ['a', 'b'];
  const dragger = makeDragger({ dragIds });
  const { chart, log } = makeChart({ dragger });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  assert.notStrictEqual(log[0].event.dragIds, dragIds, 'a copy, not the array itself');
  log[0].event.dragIds.push('injected');
  assert.deepStrictEqual(dragIds, ['a', 'b'], 'the dragger\'s array is untouched');
}
{
  // A DRAGGER WITHOUT `getDragIds` gets an empty set rather than a crash -- the method is optional.
  const dragger = makeDragger({ dragIds: undefined });
  const { chart, log } = makeChart({ dragger });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  assert.deepStrictEqual(log[0].event.dragIds, []);
}
{
  // WHEN SCROLLING TAKES OVER, `applyMove` is NOT also called directly -- otherwise the move would be
  // applied twice on the first frame. The `||` short circuit is what does this.
  const dragger = makeDragger({ scrollable: true, dragIds: ['a'] });
  const { chart, log, scrollCalls } = makeChart({ dragger, scrollAnimation: {} });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  assert.deepStrictEqual(dragger.moves, [], 'the dragger was not advanced synchronously');
  assert.deepStrictEqual(log.map(entry => entry.kind), ['pushAnimation']);

  // The view then drives it, per frame, with the scrolled pointer.
  scrollCalls[0].onMove({ x: 99, y: 88 });
  assert.deepStrictEqual(dragger.moves, [{ x: 99, y: 88 }], 'driven by the view');
  scrollCalls[0].onMove({ x: 100, y: 90 });
  assert.strictEqual(dragger.moves.length, 2, 'and again on the next frame');
}
{
  // THE CURSOR USES THE ORIGINAL POINTER POSITION, not the possibly-scrolled one -- the cursor is chosen
  // by where the user's finger is, which does not move while auto-scrolling.
  //
  // That is why `x` and `y` are destructured on entry rather than read from the moved pointer.
  const dragger = makeDragger({ scrollable: true, dragIds: [], cursor: 'grab' });
  const { chart, log, scrollCalls } = makeChart({ dragger, scrollAnimation: {} });
  handleDragMove({ x: 10, y: 20, isPrimary: true }, chart);
  scrollCalls[0].onMove({ x: 999, y: 888 });
  assert.deepStrictEqual(dragger.cursorCalls, [{ x: 10, y: 20 }],
    'the entry position, not the scrolled one');
  const cursorUpdate = log.find(entry => entry.kind === 'updateCursor');
  assert.strictEqual(cursorUpdate.cursor, 'grab:10,20');
}
{
  // THE DRAGGER IS RE-FETCHED INSIDE `applyMove`, because a dragger can hand off mid-drag. So `dragMove`
  // and `getCursor` go to whichever is current when the frame runs.
  const first = makeDragger({ type: 'FIRST', dragIds: ['a'], cursor: 'first' });
  const second = makeDragger({ type: 'SECOND', dragIds: ['b'], cursor: 'second' });
  let calls = 0;
  const { chart, log } = makeChart({
    dragger: () => { calls += 1; return calls === 1 ? first : second; },
  });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  assert.deepStrictEqual(first.moves, [], 'the entry dragger was NOT advanced');
  assert.deepStrictEqual(second.moves, [{ x: 1, y: 2 }], 'the current one was');
  assert.strictEqual(log.find(entry => entry.kind === 'updateCursor').cursor, 'second:1,2',
    'and the cursor comes from the current one');
}
{
  // THE PRESERVED DEVIATION. On that same handoff, the event's `type` comes from the dragger captured on
  // ENTRY while everything else goes to the current one -- so `drag-move` reports the OUTGOING dragger's
  // type.
  //
  // Left as found: there is no evidence of intent either way, and changing it would alter the payload user
  // handlers observe. Pinned so a future reader sees it is deliberate rather than a slip.
  const first = makeDragger({ type: 'FIRST', dragIds: ['a'] });
  const second = makeDragger({ type: 'SECOND', dragIds: ['b'] });
  let calls = 0;
  const { chart, log } = makeChart({
    dragger: () => { calls += 1; return calls === 1 ? first : second; },
  });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  const fired = log.find(entry => entry.kind === 'fire');
  assert.strictEqual(fired.event.type, 'FIRST', 'the outgoing dragger\'s type');
  assert.deepStrictEqual(fired.event.dragIds, ['a'], 'and its drag ids, snapshotted on entry');
  assert.deepStrictEqual(second.moves, [{ x: 1, y: 2 }],
    'while the work went to the incoming one -- which is the inconsistency');
}
{
  // IF THE DRAGGER DISAPPEARS BEFORE THE FRAME RUNS, `applyMove` returns without firing -- so an
  // auto-scroll that outlives its drag does not emit events for a gesture that has ended.
  const dragger = makeDragger({ scrollable: true, dragIds: ['a'] });
  let present = true;
  const { chart, log, scrollCalls } = makeChart({
    dragger: () => (present ? dragger : null), scrollAnimation: {},
  });
  handleDragMove({ x: 1, y: 2, isPrimary: true }, chart);
  present = false;
  scrollCalls[0].onMove({ x: 9, y: 9 });
  assert.deepStrictEqual(dragger.moves, [], 'not advanced');
  assert.strictEqual(log.filter(entry => entry.kind === 'fire').length, 0, 'and no event fired');
}

// --- fireDragOver: the fixed corruption -----------------------------------------------------------
{
  // THE FIX. Hovering the item being dragged fires NOTHING and returns the PREVIOUS id unchanged.
  //
  // Both halves matter. As shipped the guard could never be true, so `drag-over` fired for the dragged
  // item -- and returning its id also clobbered the edge-trigger state, suppressing the *next* genuine
  // drag-over onto that item. Returning `previousOverId` is what preserves the state.
  const events = makeEvents();
  const legacy = makeLegacy();
  const returned = fireDragOver('move', ['n1'], { id: 'n1', x: 1, y: 2 }, 'previous',
    events, legacy, eventChart());
  assert.strictEqual(returned, 'previous', 'the edge-trigger state is preserved, not overwritten');
  assert.deepStrictEqual(events.fired, [], 'no modern event');
  assert.deepStrictEqual(legacy.triggered, [], 'and no legacy event');
}
{
  // Hovering anything else fires both events and returns the new id.
  const events = makeEvents();
  const legacy = makeLegacy();
  const returned = fireDragOver('move', ['n1'], { id: 'n2', x: 10, y: 20 }, undefined,
    events, legacy, eventChart());
  assert.strictEqual(returned, 'n2');
  assert.deepStrictEqual(events.fired.map(entry => entry.name), ['drag-over']);
  assert.strictEqual(events.fired[0].event.id, 'n2');
  assert.strictEqual(events.fired[0].event.type, 'move');
  assert.deepStrictEqual(events.fired[0].event.dragIds, ['n1']);
  // The legacy bus gets a positional signature rather than the event object.
  assert.deepStrictEqual(legacy.triggered, [['dragover', 'n2', 10, 20, null]]);
}
{
  // EDGE-TRIGGERED: the caller threads the previous result back in, so the event fires once per item
  // entered rather than once per frame.
  const events = makeEvents();
  const legacy = makeLegacy();
  const chart = eventChart();
  let previous;
  previous = fireDragOver('move', ['n1'], { id: 'n2', x: 1, y: 1 }, previous, events, legacy, chart);
  previous = fireDragOver('move', ['n1'], { id: 'n2', x: 2, y: 2 }, previous, events, legacy, chart);
  previous = fireDragOver('move', ['n1'], { id: 'n2', x: 3, y: 3 }, previous, events, legacy, chart);
  assert.strictEqual(events.fired.length, 1, 'three frames over the same item, one event');
  assert.strictEqual(previous, 'n2');

  // Moving to a different item fires again.
  previous = fireDragOver('move', ['n1'], { id: 'n3', x: 4, y: 4 }, previous, events, legacy, chart);
  assert.strictEqual(events.fired.length, 2);
  assert.strictEqual(events.fired[1].event.id, 'n3');
  // And back again fires a third time -- it is edge-triggered, not once-per-item-ever.
  previous = fireDragOver('move', ['n1'], { id: 'n2', x: 5, y: 5 }, previous, events, legacy, chart);
  assert.strictEqual(events.fired.length, 3);
}
{
  // THE PRESERVED SUB-DEVIATION: only `dragIds[0]` is tested, not the whole set. So with a multi-item
  // drag, the SECONDARY items still report drag-over onto themselves.
  //
  // Preserved because that is what the decoded index says -- `"arrange"` decodes to `e[0]`, a single
  // element, not a membership test. A reader would reasonably expect `dragIds.includes(overId)`.
  const events = makeEvents();
  const legacy = makeLegacy();
  const returned = fireDragOver('move', ['n1', 'n2', 'n3'], { id: 'n2', x: 1, y: 2 }, undefined,
    events, legacy, eventChart());
  assert.strictEqual(returned, 'n2', 'the secondary dragged item is reported');
  assert.strictEqual(events.fired.length, 1, 'and it fires');
  // While the primary is still skipped.
  const primaryEvents = makeEvents();
  const skipped = fireDragOver('move', ['n1', 'n2', 'n3'], { id: 'n1', x: 1, y: 2 }, 'kept',
    primaryEvents, makeLegacy(), eventChart());
  assert.strictEqual(skipped, 'kept');
  assert.deepStrictEqual(primaryEvents.fired, []);
}
{
  // THE HOVERED ID IS STRIPPED OF ITS SUB-ID SUFFIX before comparison, so hovering a glyph on the dragged
  // node counts as hovering the node -- and is therefore skipped.
  const events = makeEvents();
  const returned = fireDragOver('move', ['n1'], { id: 'n1\u2704glyph', x: 1, y: 2 }, 'kept',
    events, makeLegacy(), eventChart());
  assert.strictEqual(returned, 'kept', 'a sub-item of the dragged node is still the dragged node');
  assert.deepStrictEqual(events.fired, []);
  // And for a non-dragged item, the stripped id is what is reported and compared.
  const other = makeEvents();
  const legacy = makeLegacy();
  const reported = fireDragOver('move', ['n1'], { id: 'n2\u2704glyph', x: 1, y: 2 }, undefined,
    other, legacy, eventChart());
  assert.strictEqual(reported, 'n2', 'the bare id, not the suffixed one');
  // ...so the next frame over a different sub-item of the same node does NOT re-fire.
  const again = fireDragOver('move', ['n1'], { id: 'n2\u2704other', x: 1, y: 2 }, reported,
    other, legacy, eventChart());
  assert.strictEqual(other.fired.length, 1, 'still one event for the node');
  assert.strictEqual(again, 'n2');
}
{
  // The legacy event carries the SUB-ID, which is the one place the suffix survives -- so a legacy
  // handler can still tell which glyph was entered even though the edge-trigger works per item.
  const legacy = makeLegacy();
  fireDragOver('move', ['n1'], { id: 'n2', x: 7, y: 8 }, undefined, makeEvents(), legacy,
    { model: { getByID: () => ({}) } });
  assert.deepStrictEqual(legacy.triggered[0], ['dragover', 'n2', 7, 8, null],
    'null when there is no sub-id');
}
{
  // Hovering nothing at all: `idWithoutSuffix(null)` is null, which is a real "over id" and fires once.
  const events = makeEvents();
  const returned = fireDragOver('move', ['n1'], { id: null, x: 1, y: 2 }, 'previous',
    events, makeLegacy(), eventChart());
  assert.strictEqual(returned, null, 'leaving every item is an edge too');
  assert.strictEqual(events.fired.length, 1);
  // And staying over nothing does not re-fire.
  const stay = fireDragOver('move', ['n1'], { id: undefined, x: 1, y: 2 }, null,
    events, makeLegacy(), eventChart());
  assert.strictEqual(stay, null);
  assert.strictEqual(events.fired.length, 1, 'no second event');
}
{
  // The dragIds are COPIED into the event, as in `handleDragMove`.
  const dragIds = ['n1'];
  const events = makeEvents();
  fireDragOver('move', dragIds, { id: 'n2', x: 1, y: 2 }, undefined, events, makeLegacy(),
    eventChart());
  assert.notStrictEqual(events.fired[0].event.dragIds, dragIds);
  assert.deepStrictEqual(events.fired[0].event.dragIds, ['n1']);
}
{
  // An empty drag set never skips anything, since `dragIds[0]` is undefined and the hovered id is a
  // string. Pinned because `undefined === undefined` would skip if the pointer had no id -- and it does.
  const events = makeEvents();
  fireDragOver('move', [], { id: 'n2', x: 1, y: 2 }, undefined, events, makeLegacy(), eventChart());
  assert.strictEqual(events.fired.length, 1, 'nothing to skip');
  // The corner: an empty drag set AND no hovered id. `dragIds[0]` is `undefined`, `overId` is `null`,
  // and `undefined === null` is false under `===`, so it still fires.
  const corner = makeEvents();
  const returned = fireDragOver('move', [], { id: null, x: 1, y: 2 }, 'previous', corner,
    makeLegacy(), eventChart());
  assert.strictEqual(returned, null);
  assert.strictEqual(corner.fired.length, 1, 'strict equality keeps undefined and null distinct');
}

// --- dragDelta ------------------------------------------------------------------------------------
{
  // NO MOVEMENT UNTIL THE GESTURE IS RECOGNISED AS A DRAG, so the slop before the drag threshold does not
  // leak in as an initial jump.
  const view = { viewToWorldX: x => x * 2, viewToWorldY: y => y * 2 };
  assert.deepStrictEqual(dragDelta(view, { x: 100, y: 50, dragging: { started: false } }, { x: 0, y: 0 }),
    { dx: 0, dy: 0 }, 'not started: exactly zero, not the accumulated slop');
  // And once started the real delta appears.
  assert.deepStrictEqual(dragDelta(view, { x: 100, y: 50, dragging: { started: true } }, { x: 0, y: 0 }),
    { dx: 200, dy: 100 });
}
{
  // BOTH ENDS ARE CONVERTED BEFORE SUBTRACTING, which is the point -- screen distance is not enough. At
  // half zoom a 100px drag moves an item 200 world units.
  //
  // The origin is ALREADY in world coordinates, so only the pointer is converted; the fixture makes that
  // visible by giving the origin a value the conversion would change if it were applied.
  const view = { viewToWorldX: x => x * 2, viewToWorldY: y => y * 2 };
  assert.deepStrictEqual(dragDelta(view, { x: 100, y: 50, dragging: { started: true } }, { x: 10, y: 5 }),
    { dx: 190, dy: 95 }, '200 - 10, not 200 - 20');
}
{
  // The two axes use their own converters, so a fixture where they differ catches a copy-paste.
  const view = { viewToWorldX: x => x * 2, viewToWorldY: y => y + 1000 };
  assert.deepStrictEqual(dragDelta(view, { x: 10, y: 10, dragging: { started: true } }, { x: 0, y: 0 }),
    { dx: 20, dy: 1010 });
}
{
  // A MISSING VIEW MEANS COORDINATES ARE ALREADY WORLD-SPACE, so the conversion is skipped rather than
  // defaulted to something.
  [null, undefined].forEach(view => {
    assert.deepStrictEqual(dragDelta(view, { x: 100, y: 50, dragging: { started: true } }, { x: 1, y: 2 }),
      { dx: 99, dy: 48 }, `view ${String(view)}`);
  });
}
{
  // Negative deltas work, and a pointer back at its origin is zero movement.
  const view = { viewToWorldX: x => x, viewToWorldY: y => y };
  assert.deepStrictEqual(dragDelta(view, { x: 0, y: 0, dragging: { started: true } }, { x: 50, y: 50 }),
    { dx: -50, dy: -50 });
  assert.deepStrictEqual(dragDelta(view, { x: 50, y: 50, dragging: { started: true } }, { x: 50, y: 50 }),
    { dx: 0, dy: 0 });
}

// --- setHitTestingDisabled ------------------------------------------------------------------------
{
  // Sets the flag and marks the item dirty, so the change reaches the render pass. Both halves matter:
  // without the dirty mark the flag would not take effect until something else redrew the item.
  const item = {};
  const dirtied = [];
  const model = {
    getByID: id => (id === 'a' ? item : undefined),
    setDirty: id => dirtied.push(id),
  };
  setHitTestingDisabled(model, 'a', true);
  assert.strictEqual(item._disableHitTesting, true);
  assert.deepStrictEqual(dirtied, ['a']);
}
{
  // And restores it -- the same function both ways, so `false` really clears rather than deleting.
  const item = { _disableHitTesting: true };
  const dirtied = [];
  const model = { getByID: () => item, setDirty: id => dirtied.push(id) };
  setHitTestingDisabled(model, 'a', false);
  assert.strictEqual(item._disableHitTesting, false, 'set to false, not deleted');
  assert.ok('_disableHitTesting' in item);
  assert.deepStrictEqual(dirtied, ['a'], 'and still dirtied, so the restore is rendered');
}
{
  // A MISSING ITEM IS A NO-OP -- no throw, and nothing dirtied. So a drag that outlives its item does not
  // fail on teardown.
  const dirtied = [];
  const model = { getByID: () => undefined, setDirty: id => dirtied.push(id) };
  assert.doesNotThrow(() => setHitTestingDisabled(model, 'gone', true));
  assert.deepStrictEqual(dirtied, [], 'nothing was dirtied');
  // A falsy-but-present item also takes the no-op path, since the guard is a truthiness test.
  const falsyModel = { getByID: () => null, setDirty: id => dirtied.push(id) };
  assert.doesNotThrow(() => setHitTestingDisabled(falsyModel, 'x', true));
  assert.deepStrictEqual(dirtied, []);
}
{
  // The value is stored as given rather than coerced, so a caller passing a non-boolean gets it back.
  // Pinned as the actual behaviour -- the flag is read for truthiness downstream.
  const item = {};
  const model = { getByID: () => item, setDirty: () => {} };
  setHitTestingDisabled(model, 'a', 'yes');
  assert.strictEqual(item._disableHitTesting, 'yes', 'not coerced to a boolean');
  setHitTestingDisabled(model, 'a', undefined);
  assert.strictEqual(item._disableHitTesting, undefined);
}

console.log('MODULE: all assertions passed');
