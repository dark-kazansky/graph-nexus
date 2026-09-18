/**
 * Persisted suite for the chart's input layer:
 *
 *   src/pointerInput.js           DOM pointer/wheel/key events -> chart vocabulary
 *   src/inputWiring.js            attaches every handler to the event source, gated on the lock
 *   src/pointerHandlers.js        pointer/gesture events -> chart behaviour
 *   src/keyboardHandlers.js       key codes -> chart commands
 *   src/leafletInput.js           the same wiring, adapted for a Leaflet-hosted chart
 *   src/interactionsController.js active/fake dragger, cursor and hover state
 *   src/onceEvent.js              self-detaching listener
 *   src/deferredCallbacks.js      one-shot callback queue
 *
 * What this suite is really guarding, beyond "the functions run":
 *
 *  1. **Listener bookkeeping.** `PointerInput` keys its handler maps by event *type*, so a second
 *     instance on the same element is invisible to the first, and `destroy()` must take every
 *     listener off both the element and the document. A leak here is silent in a browser.
 *  2. **The lock gate is per-handler, with two deliberate holes.** `pointercancel` and `gesturestart`
 *     bypass it. Both are load-bearing (a locked chart must not be stuck mid-drag; a gesture must
 *     know the zoom it started from), and both are the kind of thing a tidy-up would "fix".
 *  3. **Two flags threaded between handlers** inside `wireInputHandlers`: `pressWasValid` (a consumed
 *     context menu invalidates the synthetic click after it) and `gestureStartZoom`.
 *  4. **`defaultPrevented` is a getter over a closure** on every payload, so assigning to it does
 *     nothing. Pinned in both directions.
 *  5. **Ordering guarantees**: `deferredCallbacks` drains before it invokes, so a callback that
 *     re-registers waits for the next drain; `onceEvent` detaches *before* it calls.
 *
 * Degenerate cases covered: teardown before any event, teardown twice, duplicate registration,
 * events with no target (`id === null`), `stopDrag` with nothing to stop, `runAll` on an empty queue,
 * unhandled key codes.
 *
 * Run: node tests/suite-input.mjs
 */
import assert from 'node:assert';

/* ------------------------------------------------------------------ DOM stubs */

/**
 * A recording event target. Installed as `document` and used as the chart element, so every
 * `addEventListener`/`removeEventListener` pair is observable — which is the only way to assert
 * "no leaks" without a real DOM.
 */
class FakeTarget {
  constructor(name) {
    this.name = name;
    this.listeners = [];
    this.dispatched = [];
    this.style = {};
  }

  addEventListener(type, handler, options) {
    this.listeners.push({ type, handler, options });
  }

  removeEventListener(type, handler) {
    const index = this.listeners.findIndex(l => l.type === type && l.handler === handler);
    if (index > -1) this.listeners.splice(index, 1);
  }

  /** Non-zero origin, so `elementRelativePoint` has something to subtract. */
  getBoundingClientRect() {
    return { left: 10, top: 20 };
  }

  dispatchEvent(event) {
    this.dispatched.push(event);
    return true;
  }

  types() {
    return this.listeners.map(l => l.type);
  }

  /** Delivers an event to every listener registered for its type, the way a browser would. */
  emit(event) {
    this.listeners.filter(l => l.type === event.type).forEach(l => l.handler(event));
  }
}

globalThis.document = new FakeTarget('document');
// The delay is recorded as well as forwarded, so the long-press duration can be asserted without the
// suite sitting for a second. Without this the constant is unobservable: every test that opens a
// long-press timer immediately clears it.
globalThis.window = {
  lastTimeoutMs: undefined,
  setTimeout: (fn, ms) => {
    globalThis.window.lastTimeoutMs = ms;
    return setTimeout(fn, ms);
  },
};
// `wireLeafletInput` re-dispatches a global pointerup as a real PointerEvent.
globalThis.PointerEvent = class PointerEventStub {
  constructor(type, init) {
    // `type` is assigned last: a real `PointerEvent` ignores a `type` key inside the init dictionary,
    // and the init here is a whole previous event, which carries one.
    Object.assign(this, init);
    this.type = type;
  }
};

// Imported after the globals exist. `pointerInput` only touches them at construction time, but the
// order is kept honest so a future module-level `document` read does not break the suite silently.
const { EventEmitter } = await import('../src/core/events.js');
const {
  PointerInput, platformCtrlKey, preventDefault, createGestureState, buttonIndexFor,
  elementRelativePoint, createPointerState, updatePointerState,
} = await import('../src/input/pointerInput.js');
const {
  cursorForItem, handlePointerMoveRaw, handleHoverMove, handlePointerUpEvent,
  createWheelEvent, handleWheel, wireInputHandlers, GRAB_CURSOR,
} = await import('../src/input/inputWiring.js');
const {
  defaultDragOptions, inertDragger, updateSelectionFromClick, handlePointerDown, handleClick,
  handleContextMenu, handleDoubleClick, handlePointerUp, draggerForRequestedType, handleDragStart,
  applyGesture, stopDragAndReadZoom, createKeyEvent,
} = await import('../src/input/pointerHandlers.js');
const {
  handleKeyDown, handleKeyUp, removableSelection, KEY, NUDGE_DISTANCE,
} = await import('../src/input/keyboardHandlers.js');
const {
  preventNonMapDragStart, preventChartDoubleClick, wireLeafletInput,
} = await import('../src/input/leafletInput.js');
const { createInteractionsController } = await import('../src/input/interactionsController.js');
const { onceEvent } = await import('../src/core/onceEvent.js');
const { createDeferredCallbacks } = await import('../src/core/deferredCallbacks.js');

/* ------------------------------------------------------------------ harness */

/** A DOM-ish pointer event. `clientX/Y` are offset by the element origin above. */
const domPointer = (over = {}) => ({
  type: 'pointerdown',
  pointerId: 1,
  pointerType: 'mouse',
  isPrimary: true,
  buttons: 1,
  button: 0,
  clientX: 10,
  clientY: 20,
  timeStamp: 1000,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ctrlKey: false,
  prevented: false,
  preventDefault() { this.prevented = true; },
  stopImmediatePropagation() { this.stopped = true; },
  ...over,
});

/** The chart-level pointer shape the handlers in `pointerHandlers`/`inputWiring` consume. */
const chartPointer = (over = {}) => ({
  id: null,
  button: 0,
  pointerType: 'mouse',
  pointerId: 1,
  isPrimary: true,
  down: true,
  x: 4,
  y: 7,
  validDownEvent: true,
  dragging: { started: false, startX: 4, startY: 7 },
  pointers: [],
  modifierKeys: {
    alt: false, meta: false, shift: false, ctrl: false, consistentCtrl: false,
  },
  ...over,
});

const makeSelection = (ids = []) => {
  const set = new Set(ids);
  const log = [];
  return {
    set,
    log,
    has: id => set.has(id),
    isEmpty: () => set.size === 0,
    clear: (implicit) => { log.push(['clear', implicit]); set.clear(); },
    add: (id) => { log.push(['add', id]); set.add(id); },
    toggle: (id) => { log.push(['toggle', id]); if (set.has(id)) set.delete(id); else set.add(id); },
    get: () => [...set],
  };
};

/**
 * A chart mock recording everything the handlers do to it.
 *
 * `interactionsController` is a stub here rather than the real one, so the handler under test is the
 * only thing being asserted; the real controller gets its own blocks below.
 */
const makeChart = (over = {}) => {
  const fired = [];
  const legacy = [];
  const calls = [];
  const items = over.items || {};

  const chart = {
    fired,
    legacy,
    calls,
    items,
    /** name -> value returned by `legacyEvents.trigger`, i.e. a refusal when truthy. */
    refusals: over.refusals || {},
    options: over.options || {},
    locked: false,
    mapMode: false,
    activeDragger: null,
    fakeDragger: null,
    events: { fire: (name, event) => fired.push([name, event]), on() {}, off() {} },
    legacyEvents: {
      trigger: (name, ...args) => {
        legacy.push([name, ...args]);
        return chart.refusals[name];
      },
      suppress: flag => legacy.push(['suppress', flag]),
    },
    controller: {
      lock: () => chart.locked,
      options: () => chart.options,
      inMapMode: () => chart.mapMode,
      isMapMode: () => chart.mapMode,
      render: (...args) => calls.push(['render', ...args]),
      pushAnimation: animation => calls.push(['pushAnimation', animation]),
      zoomIn: flag => calls.push(['zoomIn', flag]),
      removeItem: ids => calls.push(['removeItem', ids]),
      hittest: (x, y) => calls.push(['hittest', x, y]) && null,
      getInternalChartOptions: () => ({ hover: 0, truncateLabels: undefined }),
      combo: { internalUse: { dblclick: id => calls.push(['combo.dblclick', id]) } },
    },
    model: {
      selection: over.selection || makeSelection(),
      getByID: id => items[id] || null,
      getItem: id => items[id] || null,
      getLinkByID: id => items[id] || null,
      isTransferring: () => !!over.transferring,
      clearExtraItemsInTransientLayer: () => calls.push(['clearTransient']),
      selectAll: () => calls.push(['selectAll']),
      moveSelection: (dx, dy) => calls.push(['moveSelection', dx, dy]),
      setHoverState: (id, truncated) => calls.push(['setHoverState', id, truncated]),
      getSelectionPlusDummyNodes: () => over.removable || [],
      // Needed by `createLinkDragger`, which destructures them from the model at construction time,
      // so they cannot be patched in after the fact.
      moveNode: (id, x, y, done) => { calls.push(['moveNode', id, x, y]); if (done) done(); },
      moveAllNodesTo: () => calls.push(['moveAllNodesTo']),
      removeItem: ids => calls.push(['model.removeItem', ids]),
      // Combo plumbing, reached when a node drag is built. A flat chart is its own ancestry and has
      // no combo children.
      getAncestryIds: id => [id],
      findAllComboChildren: () => {},
      setDirty: id => calls.push(['setDirty', id]),
    },
    overlays: {
      getCursor: id => `cursor:${id}`,
      doclick: (id, x, y) => calls.push(['doclick', id, x, y]),
      chooseDefaultDragger: () => over.defaultDraggerKind ?? null,
      createDragger: (id, pointer) => {
        calls.push(['overlays.createDragger', id]);
        return over.overlayDragger === undefined ? null : over.overlayDragger;
      },
    },
    interactionsController: {
      getActiveDragger: () => chart.activeDragger,
      getFakeDragger: () => chart.fakeDragger,
      setActiveDragger: (dragger) => {
        calls.push(['setActiveDragger', dragger && (dragger.type ?? 'inert')]);
        chart.activeDragger = dragger;
      },
      setFakeDragger: (dragger) => {
        calls.push(['setFakeDragger', dragger && (dragger.type ?? 'inert')]);
        chart.fakeDragger = dragger;
      },
      stopDrag: (...args) => calls.push(['stopDrag', ...args]),
      setPointerMoved: pointer => calls.push(['setPointerMoved', pointer]),
      updateCursor: cursor => calls.push(['updateCursor', cursor]),
      deferHover: payload => calls.push(['deferHover', payload]),
    },
    getView: () => chart.view,
    view: {
      wheelToPosition: (...args) => { calls.push(['wheelToPosition', ...args]); return 'ANIM'; },
      zoomToPosition: (...args) => calls.push(['zoomToPosition', ...args]),
      panBy: (...args) => calls.push(['panBy', ...args]),
      zoom: () => 3,
      cancelScroll: () => calls.push(['cancelScroll']),
      maybeScroll: () => null,
      offsetX: () => 0,
      offsetY: () => 0,
      viewToWorldX: x => x,
      viewToWorldY: y => y,
    },
  };
  return chart;
};

/** Names of the events a chart mock fired, in order. */
const firedNames = chart => chart.fired.map(([name]) => name);
/** Names of the calls recorded on a chart mock, in order. */
const callNames = chart => chart.calls.map(([name]) => name);
/** A minimal dragger, enough for the handlers that only poke at its interface. */
const stubDragger = (type = 'stub') => {
  const log = [];
  return {
    type,
    log,
    scrollable: false,
    getCursor: (x, y) => `cursor@${x},${y}`,
    getDragIds: () => ['n1'],
    dragMove: props => log.push(['dragMove', props]),
    setLastProps: props => log.push(['setLastProps', props]),
    getLastProps: () => chartPointer({ id: 'n1' }),
    endDrag: (...args) => log.push(['endDrag', ...args]),
  };
};

// --- onceEvent -------------------------------------------------------------------------------------
{
  // Fires exactly once and detaches. The detach happens BEFORE the handler runs, which is what makes
  // a handler that re-fires the same event safe; asserted separately below.
  const emitter = new EventEmitter();
  const seen = [];
  onceEvent(emitter, 'ready', payload => seen.push(payload));

  assert.strictEqual(emitter.handlersByEvent.get('ready').size, 1, 'registered on the emitter');
  emitter.fire('ready', 1);
  emitter.fire('ready', 2);
  emitter.fire('ready', 3);
  assert.deepStrictEqual(seen, [1], 'only the first fire is delivered');
  assert.strictEqual(emitter.handlersByEvent.get('ready').size, 0, 'and it detached itself');
}
{
  // DETACH-BEFORE-CALL, pinned directly: the handler re-fires its own event and is not re-entered.
  // With the two lines swapped this would recurse until the stack ran out.
  const emitter = new EventEmitter();
  let calls = 0;
  onceEvent(emitter, 'tick', () => {
    calls += 1;
    if (calls < 5) emitter.fire('tick', null);
  });
  emitter.fire('tick', null);
  assert.strictEqual(calls, 1, 'no re-entry from inside the handler');
}
{
  // Degenerate: teardown-equivalent (never firing) leaves nothing running, and two independent
  // once-listeners on the same event do not interfere — each detaches only itself.
  const emitter = new EventEmitter();
  const seen = [];
  onceEvent(emitter, 'e', () => seen.push('a'));
  onceEvent(emitter, 'e', () => seen.push('b'));
  assert.strictEqual(emitter.handlersByEvent.get('e').size, 2, 'distinct wrappers, both stored');
  emitter.fire('e', null);
  assert.deepStrictEqual(seen, ['a', 'b']);
  emitter.fire('e', null);
  assert.deepStrictEqual(seen, ['a', 'b'], 'both detached');
}
{
  // A non-function handler: `EventEmitter.on` drops it, but `onceEvent` wraps it first, so the
  // WRAPPER is registered and firing throws when it tries to call the non-function. Pinned as the
  // observed behaviour — `onceEvent` does no validation of its own.
  const emitter = new EventEmitter();
  onceEvent(emitter, 'e', undefined);
  assert.strictEqual(emitter.handlersByEvent.get('e').size, 1, 'the wrapper is a function, so it registers');
  assert.throws(() => emitter.fire('e', null), TypeError, 'and firing surfaces the bad handler');
}

// --- deferredCallbacks -----------------------------------------------------------------------------
{
  const queue = createDeferredCallbacks();
  assert.deepStrictEqual(Object.keys(queue).sort(), ['destroy', 'push', 'runAll']);
  // Degenerate: draining an empty queue is a no-op rather than an error.
  assert.strictEqual(queue.runAll(), undefined);
}
{
  // ORDER IS REGISTRATION ORDER, and each callback runs at most once across repeated drains.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => ran.push('first'));
  queue.push(() => ran.push('second'));
  queue.push(() => ran.push('third'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'second', 'third']);
  queue.runAll();
  assert.deepStrictEqual(ran, ['first', 'second', 'third'], 'a second drain re-runs nothing');
}
{
  // Non-functions are silently ignored — callers pass an optional completion handler routinely.
  const queue = createDeferredCallbacks();
  const ran = [];
  [undefined, null, 0, '', 'nope', 42, {}, []].forEach(value => queue.push(value));
  queue.push(() => ran.push('real'));
  queue.runAll();
  assert.deepStrictEqual(ran, ['real'], 'only the function ran, and nothing threw');
}
{
  // THE DRAIN PROTOCOL: collect, remove, then invoke. A callback that pushes during the drain lands
  // in the next generation — it neither runs in this drain nor gets dropped by it.
  const queue = createDeferredCallbacks();
  const ran = [];
  queue.push(() => {
    ran.push('outer');
    queue.push(() => ran.push('inner'));
  });
  queue.runAll();
  assert.deepStrictEqual(ran, ['outer'], 'the re-registration was deferred');
  queue.runAll();
  assert.deepStrictEqual(ran, ['outer', 'inner'], 'and runs on the next drain');
  queue.runAll();
  assert.deepStrictEqual(ran, ['outer', 'inner'], 'exactly once');
}
{
  // Duplicate registration of the SAME function is kept twice, because entries are keyed by a
  // monotonic id rather than by the function. Contrast `EventEmitter.on`, which de-duplicates.
  const queue = createDeferredCallbacks();
  let calls = 0;
  const callback = () => { calls += 1; };
  queue.push(callback);
  queue.push(callback);
  queue.runAll();
  assert.strictEqual(calls, 2, 'both entries ran');
}
{
  // `destroy` discards without running, and is safe before anything was queued or after a drain.
  const queue = createDeferredCallbacks();
  let calls = 0;
  queue.destroy();
  queue.push(() => { calls += 1; });
  queue.destroy();
  queue.runAll();
  assert.strictEqual(calls, 0, 'a destroyed queue runs nothing');
  queue.push(() => { calls += 1; });
  queue.runAll();
  assert.strictEqual(calls, 1, 'and is reusable afterwards');
}

// --- pointerInput: pure helpers --------------------------------------------------------------------
{
  // `consistentCtrl` means "the platform's own modifier": Command on macOS, Control elsewhere. The
  // branch is chosen from the live `navigator.platform`, which cannot be reassigned here (it is a
  // read-only global accessor in Node), so the suite asserts whichever branch this host takes and
  // states the other. Node on macOS does report `MacIntel`, so both are reachable across CI hosts.
  const onMac = typeof navigator !== 'undefined' && navigator.platform === 'MacIntel';
  if (onMac) {
    assert.strictEqual(platformCtrlKey(true, false), false, 'on a Mac only meta counts');
    assert.strictEqual(platformCtrlKey(false, true), true);
  } else {
    assert.strictEqual(platformCtrlKey(true, false), true, 'off a Mac only ctrl counts');
    assert.strictEqual(platformCtrlKey(false, true), false);
  }
  // Either way it is a pure selection between the two arguments, never a combination.
  assert.strictEqual(platformCtrlKey(false, false), false);
  assert.strictEqual(platformCtrlKey(true, true), true);
}
{
  const event = domPointer();
  preventDefault(event);
  assert.strictEqual(event.prevented, true, 'the bare helper just forwards preventDefault');
}
{
  const state = createGestureState();
  assert.deepStrictEqual(state, {
    centreX: 0, centreY: 0, translateX: 0, translateY: 0, pinchLength: 0, scale: 1, dx: 0, dy: 0,
  });
  const second = createGestureState();
  second.dx = 9;
  assert.strictEqual(createGestureState().dx, 0, 'a fresh object each call, not a shared literal');
}
{
  // The bitmask -> index mapping, including the two that do not follow bit order (4 -> 1, 2 -> 2)
  // and the combinations that resolve to "no single button".
  assert.strictEqual(buttonIndexFor({ buttons: 1, button: 0 }), 0);
  assert.strictEqual(buttonIndexFor({ buttons: 4, button: 1 }), 1, 'middle');
  assert.strictEqual(buttonIndexFor({ buttons: 2, button: 2 }), 2, 'right');
  assert.strictEqual(buttonIndexFor({ buttons: 8, button: 3 }), 3);
  assert.strictEqual(buttonIndexFor({ buttons: 16, button: 4 }), 4);
  assert.strictEqual(buttonIndexFor({ buttons: 32, button: 5 }), 5);
  assert.strictEqual(buttonIndexFor({ buttons: 3, button: 0 }), -1, 'left+right is not one button');
  assert.strictEqual(buttonIndexFor({ buttons: 0, button: -1 }), -1, 'nothing down');
  // ON POINTERUP the mask has already cleared while `button` still names what was released, so an
  // empty mask plus a named button reads as the primary button. Without this a release would report
  // -1 and the click logic would never see a button.
  assert.strictEqual(buttonIndexFor({ buttons: 0, button: 2 }), 0, 'cleared mask + named button');
}
{
  // Rounded, and relative to the element's top-left corner (10, 20 from the stub's rect).
  const element = new FakeTarget('el');
  assert.deepStrictEqual(
    elementRelativePoint(element, { clientX: 15.4, clientY: 41.6 }), { x: 5, y: 22 },
  );
  assert.deepStrictEqual(
    elementRelativePoint(element, { clientX: 0, clientY: 0 }), { x: -10, y: -20 },
    'coordinates outside the element go negative rather than clamping',
  );
}
{
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer(), element, false);
  assert.strictEqual(state.x, 0);
  assert.strictEqual(state.y, 0);
  assert.strictEqual(state.button, 0);
  assert.strictEqual(state.down, true, 'button > -1 means down');
  assert.strictEqual(state.id, null, 'hit testing happens later, in onPointerEvent');
  assert.deepStrictEqual(state.dragging, { started: false, startX: 0, startY: 0 });
  assert.strictEqual(state.validDownEvent, true, 'a pointerdown is a valid press');
  assert.deepStrictEqual(state.modifierKeys, {
    alt: false, meta: false, shift: false, ctrl: false, consistentCtrl: false,
  });
  assert.deepStrictEqual(state.pointers, []);

  // ONLY a pointerdown opens a valid interaction. A pointer that entered the element mid-drag from
  // elsewhere must never become draggable, which is what this flag prevents.
  const entered = createPointerState(domPointer({ type: 'pointerenter' }), element, true);
  assert.strictEqual(entered.validDownEvent, false);
  assert.strictEqual(entered.isGlobalEvent, true);
}
{
  // THE DRAG ORIGIN IS (x, y), IN THAT ORDER. Asserted from an ASYMMETRIC press, because the ordinary
  // fixture presses at the element's own origin — where x and y are both 0 and the two axes are
  // interchangeable, so swapping them in `dragging` would be invisible.
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer({ clientX: 13, clientY: 27 }), element, false);
  assert.deepStrictEqual({ x: state.x, y: state.y }, { x: 3, y: 7 });
  assert.deepStrictEqual(state.dragging, { started: false, startX: 3, startY: 7 },
    'the origin is the press point, x to startX and y to startY');
}
{
  // A PRESS THAT REPORTS NO BUTTON does not stay a valid press. `createPointerState` trusts the event
  // type, so a `pointerdown` with an empty mask and `button: -1` starts out valid but NOT down; the
  // `&& pointer.down` in `updatePointerState` is what then retracts it on the next event. Without that
  // conjunct such a pointer would be draggable forever despite nothing being held.
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer({ buttons: 0, button: -1 }), element, false);
  assert.strictEqual(state.validDownEvent, true, 'the type says press');
  assert.strictEqual(state.down, false, 'but nothing is held');

  updatePointerState(state, domPointer({ type: 'pointermove', buttons: 0, button: -1 }), element, false);
  assert.strictEqual(state.down, false);
  assert.strictEqual(state.validDownEvent, false, 'retracted, because the press is not held');
}
{
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer(), element, false);

  // A plain move reports button -1, which must NOT overwrite the held button.
  updatePointerState(state, domPointer({ type: 'pointermove', button: -1, clientX: 30, timeStamp: 1100 }), element, false);
  assert.strictEqual(state.button, 0, 'the held button survives a move');
  assert.strictEqual(state.down, true);
  assert.strictEqual(state.x, 20);
  assert.strictEqual(state.timestamp, 1100);
  assert.strictEqual(state.validDownEvent, true);
  assert.deepStrictEqual(state.dragging, { started: false, startX: 0, startY: 0 },
    'the drag origin is never re-anchored by a move');

  // A release clears `down` but deliberately leaves `validDownEvent` alone: the click logic still
  // needs to know the release followed a real press.
  updatePointerState(state, domPointer({ type: 'pointerup', buttons: 0, button: 0 }), element, false);
  assert.strictEqual(state.down, false);
  assert.strictEqual(state.validDownEvent, true, 'not cleared on release');
  assert.strictEqual(state.button, 0, 'and the pointerup branch does not touch the button either');
}
{
  // SUSPICIOUS, pinned as found: on a move the `buttons` MASK is never consulted. `button` is -1 on
  // a real DOM move, so the `button >= 0` guard skips the update and the previously held button (and
  // therefore `down`) survives — even though the mask says nothing is pressed any more. A pointer
  // that was pressed and released off-element keeps reporting `down: true` on subsequent moves.
  // `inputWiring.handlePointerMoveRaw` reads exactly this flag to decide whether to tear down a
  // drag, so its `if (!pointer.down)` branch is only reachable for pointers whose state began life
  // un-pressed. Left alone: reading the mask instead would change drag teardown behaviour.
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer(), element, false);
  updatePointerState(state, domPointer({ type: 'pointermove', buttons: 0, button: -1 }), element, false);
  assert.strictEqual(state.down, true, 'the released mask is ignored on a move');
  assert.strictEqual(state.validDownEvent, true);

  // The one thing that does clear it is a pointerup.
  updatePointerState(state, domPointer({ type: 'pointerup', buttons: 0, button: 0 }), element, false);
  assert.strictEqual(state.down, false);
}
{
  // A pointer whose state began un-pressed (an enter or a hover move) stays un-pressed through
  // further moves, and never gains `validDownEvent`.
  const element = new FakeTarget('el');
  const state = createPointerState(
    domPointer({ type: 'pointermove', buttons: 0, button: -1 }), element, false,
  );
  assert.strictEqual(state.down, false);
  updatePointerState(state, domPointer({ type: 'pointermove', buttons: 0, button: -1 }), element, false);
  assert.strictEqual(state.down, false, 'still nothing held');
  assert.strictEqual(state.validDownEvent, false, 'and no press to validate');
}
{
  // SHARP EDGE, pinned rather than fixed: `buttonIndexFor`'s "cleared mask + named button means
  // primary" rule is applied to every non-pointerup event, not just releases. So a *move* claiming
  // `buttons: 0, button: 0` — which no browser sends, but which is the shape a synthesised or
  // replayed event easily takes — is read as the primary button being held, and the pointer stays
  // `down`. Worth knowing before anyone hand-builds events for a test or a re-dispatch.
  const element = new FakeTarget('el');
  const state = createPointerState(domPointer({ buttons: 0, button: -1, type: 'pointermove' }), element, false);
  assert.strictEqual(state.down, false, 'starts up');
  updatePointerState(state, domPointer({ type: 'pointermove', buttons: 0, button: 0 }), element, false);
  assert.strictEqual(state.button, 0);
  assert.strictEqual(state.down, true, 'a bare `button: 0` move reads as pressed');
  assert.strictEqual(state.validDownEvent, false, 'but it still never becomes a valid press');
}

// --- pointerInput: listener bookkeeping ------------------------------------------------------------
/** The types `setup()` attaches to the element, in registration order. */
const ELEMENT_TYPES = [
  'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'pointerout', 'pointerleave',
  'pointerenter', 'contextmenu', 'dblclick', 'keydown', 'keyup', 'MSHoldVisual', 'wheel',
];

/** A PointerInput on a fresh element, with a recording event sink. */
const makeInput = (hitTest = () => null) => {
  const element = new FakeTarget('element');
  const input = new PointerInput(element, hitTest);
  const seen = [];
  ['pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'click', 'doubleclick', 'contextmenu',
    'dragstart', 'dragmove', 'dragend', 'gesturestart', 'gesturechange', 'gestureend', 'wheel',
    'keydown', 'keyup'].forEach(type => {
    input.on(type, payload => seen.push([type, payload]));
  });
  return { element, input, seen, names: () => seen.map(([type]) => type) };
};

{
  const documentBefore = globalThis.document.listeners.length;
  const { element, input } = makeInput();

  assert.deepStrictEqual(element.types(), ELEMENT_TYPES, 'every element listener, in order');
  assert.strictEqual(input.elementEventHandlers.size, ELEMENT_TYPES.length);

  // Browser panning/zooming and tap highlights are turned off, or they would fight the chart's own
  // gesture handling.
  assert.strictEqual(element.style.touchAction, 'none');
  assert.strictEqual(element.style.webkitTapHighlightColor, 'rgba(0,0,0,0)');

  // The wheel is the ONLY listener with options, and it must be non-passive so zooming can cancel
  // the page scroll. Everything else is registered with no options at all.
  const wheel = element.listeners.find(l => l.type === 'wheel');
  assert.deepStrictEqual(wheel.options, { passive: false });
  element.listeners.filter(l => l.type !== 'wheel')
    .forEach(l => assert.strictEqual(l.options, undefined, `${l.type} takes no options`));

  // The global pair is on the document, so a drag survives the pointer leaving the canvas.
  const globals = globalThis.document.listeners.slice(documentBefore);
  assert.deepStrictEqual(globals.map(l => l.type), ['pointerup', 'pointermove']);
  assert.deepStrictEqual([...input.globalEventHandlers.keys()], ['pointerup', 'pointermove']);

  // No leaks: destroy takes every listener off both targets.
  input.destroy();
  assert.deepStrictEqual(element.listeners, [], 'element clean');
  assert.strictEqual(globalThis.document.listeners.length, documentBefore, 'document clean');

  // Degenerate: destroying twice, with no event ever delivered, is harmless.
  input.destroy();
  assert.deepStrictEqual(element.listeners, []);
}
{
  // DUPLICATE REGISTRATION on one element. The two instances keep separate handler maps, so both
  // attach a full set, and destroying one leaves the other's intact — nothing is shared or
  // clobbered. Note the maps are keyed by TYPE, so within one instance a repeated `setup()` would
  // lose the earlier handler reference and leak it; that is why `setup` is only called once.
  const element = new FakeTarget('element');
  const documentBefore = globalThis.document.listeners.length;
  const first = new PointerInput(element, () => null);
  const second = new PointerInput(element, () => null);
  assert.strictEqual(element.listeners.length, ELEMENT_TYPES.length * 2);

  first.destroy();
  assert.strictEqual(element.listeners.length, ELEMENT_TYPES.length, 'only the first set went');
  assert.deepStrictEqual(element.types(), ELEMENT_TYPES);
  second.destroy();
  assert.deepStrictEqual(element.listeners, []);
  assert.strictEqual(globalThis.document.listeners.length, documentBefore);
}
{
  // `on`/`off` are pass-throughs to the internal emitter, so `off` with no arguments detaches
  // everything — which is exactly what `wireLeafletInput` relies on when it tears down.
  const { input } = makeInput();
  const seen = [];
  const handler = event => seen.push(event);
  input.on('click', handler);
  input.events.fire('click', 1);
  input.off('click', handler);
  input.events.fire('click', 2);
  assert.deepStrictEqual(seen, [1], 'a single handler can be removed by identity');
  input.off();
  input.events.fire('pointerdown', 3);
  assert.strictEqual(input.events.handlersByEvent.get('pointerdown').size, 0, 'off() clears all');
  input.destroy();
}
{
  // Initial state, declared rather than left implicit by the artifact.
  const { input } = makeInput();
  assert.strictEqual(input.lastClickId, undefined);
  assert.strictEqual(input.gestureStarted, false);
  assert.strictEqual(input.doubleClickState, undefined);
  assert.strictEqual(input.contextMenuTimer, undefined);
  assert.strictEqual(input.normaliseWheelDelta, 0);
  assert.strictEqual(input.activePointers.size, 0);
  input.destroy();
}

// --- pointerInput: click / double-click / drag sequences --------------------------------------------
{
  // A CLICK: press and release on the same item. `click` is only reported because press and release
  // agree on the id, which is the whole reason hit testing lives in this layer.
  const { element, input, names, seen } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown' }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1050 }));

  assert.deepStrictEqual(names(), ['pointerdown', 'pointerup', 'click']);
  const [, downPayload] = seen[0];
  assert.strictEqual(downPayload.id, 'nodeA');
  assert.strictEqual(downPayload.lastDownId, 'nodeA', 'remembered for click and dragstart');
  assert.deepStrictEqual(downPayload.pointers, [{ id: 1, x: 0, y: 0, pointerType: 'mouse' }]);
  assert.strictEqual(downPayload.gesture, undefined, 'one pointer is never a gesture');
  assert.strictEqual(input.activePointers.size, 0, 'the release removed it');
  assert.strictEqual(input.lastClickId, 'nodeA');
  input.destroy();
}
{
  // `pointerdown` is the one event left UN-prevented, so the browser can still move focus to the
  // canvas and deliver keyboard events to it. Everything else is prevented.
  const { element, input } = makeInput(() => null);
  const down = domPointer({ type: 'pointerdown' });
  const move = domPointer({ type: 'pointermove', button: -1 });
  element.emit(down);
  element.emit(move);
  assert.strictEqual(down.prevented, false, 'focus must still work');
  assert.strictEqual(move.prevented, true);
  input.destroy();
}
{
  // RELEASE ON A DIFFERENT ITEM IS NOT A CLICK, and it also discards the double-click window so a
  // drag cannot become the first half of one.
  let hit = 'nodeA';
  const { element, input, names } = makeInput(() => hit);
  element.emit(domPointer({ type: 'pointerdown' }));
  hit = 'nodeB';
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1050 }));
  assert.deepStrictEqual(names(), ['pointerdown', 'pointerup'], 'no click');
  assert.strictEqual(input.doubleClickState, undefined);
  assert.strictEqual(input.lastClickId, undefined);
  input.destroy();
}
{
  // A DOUBLE CLICK: two press/release pairs on the same item, inside the 500ms window.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1200 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1210 }));
  assert.deepStrictEqual(names(), [
    'pointerdown', 'pointerup', 'click', 'pointerdown', 'pointerup', 'click', 'doubleclick',
  ]);
  assert.strictEqual(input.doubleClickState, undefined, 'the window closes after firing');
  // `doPointerUp` clears `lastClickId` inside the double-click branch and then unconditionally
  // reassigns it on the way out, so it ends up set again. Only `doubleClickState` really resets,
  // which is what prevents a third click completing a second double-click on its own.
  assert.strictEqual(input.lastClickId, 'nodeA');
  input.destroy();
}
{
  // Too slow: the second press is outside the window, so it opens a NEW window instead of completing
  // the old one. Two clicks, no double-click.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 2000 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 2010 }));
  assert.deepStrictEqual(names().filter(n => n === 'doubleclick'), []);
  input.destroy();
}
{
  // Different button: left-then-right is never a double-click, even inside the window.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1100, buttons: 2, button: 2 }));
  element.emit(domPointer({ type: 'pointerup', timeStamp: 1110, buttons: 0, button: 2 }));
  assert.deepStrictEqual(names().filter(n => n === 'doubleclick'), []);
  input.destroy();
}
{
  // CONTEXT MENU for a mouse: the right button raises it on press. (On macOS ctrl+primary does too;
  // `fireContextMenuForMouse` reads the live `navigator.platform`, so that branch is asserted only on
  // a Mac host — see the `platformCtrlKey` block above for why it cannot be forced.)
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', buttons: 2, button: 2 }));
  assert.deepStrictEqual(names(), ['pointerdown', 'contextmenu']);
  input.destroy();

  const onMac = typeof navigator !== 'undefined' && navigator.platform === 'MacIntel';
  const second = makeInput(() => 'nodeA');
  second.element.emit(domPointer({ type: 'pointerdown', ctrlKey: true }));
  assert.deepStrictEqual(
    second.names(),
    onMac ? ['pointerdown', 'contextmenu'] : ['pointerdown'],
    'ctrl+click is a context menu on a Mac only',
  );
  second.input.destroy();
}
{
  // A LONG TOUCH stands in for a right-click. The timer is asserted through its existence and then
  // cancelled, rather than waited on, so the suite does not sit for a second.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch' }));
  assert.deepStrictEqual(names(), ['pointerdown'], 'not immediately');
  assert.ok(input.contextMenuTimer, 'a long-press timer is pending');
  // THE HOLD DURATION IS PART OF THE CONTRACT and is otherwise invisible, because every test clears
  // the timer rather than waiting for it — so the constant is asserted through the recorded delay.
  // A shorter hold would turn ordinary taps into context menus.
  assert.strictEqual(globalThis.window.lastTimeoutMs, 1000, 'a full second of holding');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // A SECOND TOUCH CANCELS THE FIRST FINGER'S PENDING LONG-PRESS TIMER before opening its own. Only
  // one handle is stored, so without the `clearTimeout` at the top of `fireContextMenuOnLongTouch` the
  // first timer would be unreachable AND still armed: a second finger landing during a hold would
  // raise a context menu in the middle of a pinch, and the suite would be left with a live timer.
  const { element, input } = makeInput(() => 'nodeA');
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10 }));
  const first = input.contextMenuTimer;
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 40 }));
  const second = input.contextMenuTimer;
  assert.notStrictEqual(second, first, 'the second finger opened its own timer');
  assert.strictEqual(first._destroyed, true, 'and cancelled the first one on the way');
  clearTimeout(second);
  input.destroy();
}
{
  // THE MOUSE DRAG THRESHOLD, AT THE BOUNDARY. The comparison is strictly greater than 5, so exactly
  // 5px is still a click and 6px is a drag. The drag block above moves 3px then 20px, which pins the
  // threshold's existence but not its value: any threshold between 3 and 20 passes it.
  const atThreshold = makeInput(() => 'nodeA');
  atThreshold.element.emit(domPointer({ type: 'pointerdown' }));
  atThreshold.element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 15 }));
  assert.deepStrictEqual(atThreshold.names(), ['pointerdown', 'pointermove'],
    'exactly 5px is not yet a drag');
  atThreshold.input.destroy();

  const pastThreshold = makeInput(() => 'nodeA');
  pastThreshold.element.emit(domPointer({ type: 'pointerdown' }));
  pastThreshold.element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 16 }));
  assert.ok(pastThreshold.names().includes('dragstart'), '6px is');
  pastThreshold.input.destroy();
}
{
  // THE TOUCH THRESHOLD IS HIGHER, at 9px, because a fingertip never holds perfectly still — and it
  // is a separate constant, so a mouse-only boundary test would not pin it. Same strict comparison.
  const atThreshold = makeInput(() => 'nodeA');
  atThreshold.element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch' }));
  atThreshold.element.emit(domPointer({
    type: 'pointermove', pointerType: 'touch', button: -1, clientX: 19,
  }));
  assert.deepStrictEqual(atThreshold.names(), ['pointerdown', 'pointermove'], '9px is not a drag');
  clearTimeout(atThreshold.input.contextMenuTimer);
  atThreshold.input.destroy();

  const pastThreshold = makeInput(() => 'nodeA');
  pastThreshold.element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch' }));
  pastThreshold.element.emit(domPointer({
    type: 'pointermove', pointerType: 'touch', button: -1, clientX: 20,
  }));
  assert.ok(pastThreshold.names().includes('dragstart'), '10px is');
  clearTimeout(pastThreshold.input.contextMenuTimer);
  pastThreshold.input.destroy();
}
{
  // A DRAG IS RADIAL, not per-axis: 4px on each axis is 5.66px of travel and therefore a drag, even
  // though neither axis alone crosses the threshold. This is also what pins the two axes apart —
  // with equal x and y in every fixture, swapping them in the distance calculation is invisible.
  const diagonal = makeInput(() => 'nodeA');
  diagonal.element.emit(domPointer({ type: 'pointerdown' }));
  diagonal.element.emit(domPointer({
    type: 'pointermove', button: -1, clientX: 14, clientY: 24,
  }));
  assert.ok(diagonal.names().includes('dragstart'), 'sqrt(16+16) = 5.66 > 5');
  diagonal.input.destroy();

  // And Y ALONE crosses it, which a fixture that only ever moves in X would never show.
  const vertical = makeInput(() => 'nodeA');
  vertical.element.emit(domPointer({ type: 'pointerdown' }));
  vertical.element.emit(domPointer({ type: 'pointermove', button: -1, clientY: 26 }));
  assert.ok(vertical.names().includes('dragstart'), '6px down is a drag too');
  const dragstart = vertical.seen.find(([type]) => type === 'dragstart')[1];
  assert.deepStrictEqual({ x: dragstart.x, y: dragstart.y }, { x: 0, y: 6 },
    'the payload carries both axes, unswapped');
  vertical.input.destroy();
}
{
  // THE DOUBLE-CLICK WINDOW, AT THE BOUNDARY. Two comparisons share the 500ms constant: the press
  // side rejects a press MORE than 500ms after the first, and the release side requires the gap to be
  // strictly LESS than 500ms. So a 450ms gap is a double-click and an exactly-500ms gap is not.
  // The blocks above use 200ms and 1000ms, which pin neither edge.
  const inside = makeInput(() => 'nodeA');
  inside.element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  inside.element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  inside.element.emit(domPointer({ type: 'pointerdown', timeStamp: 1450 }));
  inside.element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1460 }));
  assert.ok(inside.names().includes('doubleclick'), '450ms apart is one double-click');
  inside.input.destroy();

  const onTheEdge = makeInput(() => 'nodeA');
  onTheEdge.element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  onTheEdge.element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  onTheEdge.element.emit(domPointer({ type: 'pointerdown', timeStamp: 1500 }));
  onTheEdge.element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1510 }));
  assert.deepStrictEqual(onTheEdge.names().filter(n => n === 'doubleclick'), [],
    'exactly 500ms apart is not — the release-side comparison is strict');
  // AND THE PRESS SIDE IS NOT STRICT: at exactly 500ms the press EXTENDS the existing window rather
  // than opening a new one, so the release still takes the "same item, too slow" path and closes the
  // window down. Were the press-side comparison inclusive instead, a new window would be open here.
  assert.strictEqual(onTheEdge.input.doubleClickState, undefined,
    'the release consumed the window it extended');
  onTheEdge.input.destroy();
}
{
  // THE WINDOW IS MEASURED FROM THE FIRST PRESS, not from the previous one, so a slow stream of presses
  // never accumulates into a double-click. Three presses with no releases: 1000, 1400, 1900. The third
  // is 900ms after the first (stale, new window) but only 500ms after the second, so measuring from
  // the wrong end would keep the original window alive.
  const { element, input } = makeInput(() => 'nodeA');
  [1000, 1400, 1900].forEach(timeStamp => element.emit(domPointer({ type: 'pointerdown', timeStamp })));
  assert.deepStrictEqual(input.doubleClickState,
    { firstEventTime: 1900, lastEventTime: 1900, button: 0 },
    'the third press opened a fresh window');
  input.destroy();
}
{
  // THE WINDOW SLIDES FORWARD when a release does not complete a double-click, so the NEXT release is
  // measured against the most recent press rather than a stale one. Click A, then click B twice: the
  // B pair is a double-click even though the window was opened by A.
  let hit = 'nodeA';
  const { element, input, names } = makeInput(() => hit);
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1010 }));
  hit = 'nodeB';
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1200 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1210 }));
  assert.deepStrictEqual(names().filter(n => n === 'doubleclick'), [], 'A then B is not a double-click');
  // 400ms after the SLID window start (1200), but 600ms after the original one.
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1600 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1610 }));
  assert.deepStrictEqual(names().filter(n => n === 'doubleclick'), ['doubleclick'],
    'the two B clicks pair up against the slid window');
  input.destroy();
}
{
  // THE WINDOW ONLY SLIDES ONCE A CLICK HAS ALREADY BEEN REPORTED — that is what `lastClickId !==
  // undefined` guards. Without the guard the slide would also happen after the FIRST release of a
  // window, moving its start forward to the most recent press and quietly lengthening the window.
  //
  // Seen here with four events, all with deliberately distinct timestamps:
  //   press 1000            opens the window (lastClickId reset to undefined)
  //   press 1100            extends it: lastEventTime 1100, start still 1000
  //   release 1110          a click; the slide must NOT happen, so the start stays 1000
  //   press 1500            1500-1000 is exactly 500, not MORE than 500, so it extends again
  //   release 1510          measured 1500-1000 = 500, which is not < 500: no double-click
  // Had the release at 1110 slid the start to 1100, the last pair would measure 400 and a
  // double-click would be reported for two presses 500ms apart.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1000 }));
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1100 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1110 }));
  assert.deepStrictEqual(input.doubleClickState,
    { firstEventTime: 1000, lastEventTime: 1100, button: 0 }, 'the start was left where it was');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 1500 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1510 }));
  assert.deepStrictEqual(names().filter(n => n === 'doubleclick'), [],
    'still measured from the original press');
  input.destroy();
}
{
  // PRESERVED FRAGILITY (GAPS.md §5), pinned so it cannot be "tidied" into a behaviour change:
  // `firstEventTime` is truthiness-tested rather than compared against undefined, so a press at
  // timeStamp exactly 0 can never open a double-click window. Unreachable in a browser, where
  // `timeStamp` is milliseconds since navigation start — but the only thing recording that is this
  // assertion.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 0 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 0 }));
  element.emit(domPointer({ type: 'pointerdown', timeStamp: 10 }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 10 }));
  assert.deepStrictEqual(names(), [
    'pointerdown', 'pointerup', 'click', 'pointerdown', 'pointerup', 'click',
  ], 'two clicks and no double-click, because the window opened at timeStamp 0');
  input.destroy();
}
{
  // A RELEASE CANCELS THE PENDING LONG-PRESS TIMER, or a quick tap would raise a context menu a second
  // after the finger left. Asserted through the timer's own state, since `clearTimeout` leaves the
  // handle in place — see the drag-threshold block for the same technique.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch' }));
  const timer = input.contextMenuTimer;
  assert.ok(timer, 'a long-press timer is pending');
  element.emit(domPointer({
    type: 'pointerup', pointerType: 'touch', buttons: 0, button: 0, timeStamp: 1050,
  }));
  assert.strictEqual(timer._destroyed, true, 'the release cancelled it');
  assert.deepStrictEqual(names(), ['pointerdown', 'pointerup', 'click'], 'a tap, not a context menu');
  input.destroy();
}
{
  // A DRAG: press, then two moves past the 5px mouse threshold, then release.
  //  - the first move that crosses the threshold fires `dragstart`, carrying `lastDownId` as its id
  //    (the drag belongs to what was pressed, not to what the pointer has since moved over);
  //  - later moves fire `dragmove`;
  //  - the release fires `pointerup`, then `dragend`.
  let hit = 'nodeA';
  const { element, input, seen, names } = makeInput(() => hit);
  element.emit(domPointer({ type: 'pointerdown' }));
  hit = 'nodeB';
  // 3px: inside the threshold, so still not a drag.
  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 13 }));
  assert.deepStrictEqual(names(), ['pointerdown', 'pointermove'], 'a shaky press is not a drag');

  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 30 }));
  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 40 }));
  hit = 'nodeA';
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, clientX: 40, timeStamp: 1300 }));

  assert.deepStrictEqual(names(), [
    'pointerdown', 'pointermove',
    'dragstart', 'pointermove',
    'dragmove', 'pointermove',
    'pointerup', 'click', 'dragend',
  ], 'dragstart/dragmove precede the raw move they were derived from');

  const dragstart = seen.find(([type]) => type === 'dragstart')[1];
  assert.strictEqual(dragstart.id, 'nodeA', 'the drag belongs to the pressed item, not the hovered one');
  assert.strictEqual(dragstart.x, 20);
  // A click IS still reported here, because the release landed back on the pressed item and no
  // gesture ran. Suppressing that is `pointerHandlers.handleClick`'s job, not this layer's.
  assert.ok(names().includes('click'));
  input.destroy();
}
{
  // Crossing the drag threshold cancels a pending long-press context menu: the user is plainly
  // dragging rather than holding still. Touch needs 9px, so 10 is used.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch' }));
  const timer = input.contextMenuTimer;
  assert.ok(timer);
  element.emit(domPointer({ type: 'pointermove', pointerType: 'touch', button: -1, clientX: 25 }));
  assert.ok(names().includes('dragstart'));
  // THE CANCELLATION IS ASSERTED, not just assumed. `clearTimeout` leaves the handle in place, so the
  // only observable difference between cancelling and not is the timer's own state — without this,
  // deleting the `clearTimeout` in `startDraggingIfNeeded` is invisible here, and a drag would raise a
  // spurious context menu a second later. Node's `_destroyed` is the cheapest honest probe; the
  // alternative is waiting out the full second.
  assert.strictEqual(timer._destroyed, true, 'crossing the threshold cancelled the long-press timer');
  // Re-clearing is harmless and keeps the process from being held open if that ever regresses.
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // Degenerate: `pointercancel` removes the pointer, and fires `dragend` only if a drag had started.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown' }));
  element.emit(domPointer({ type: 'pointercancel', buttons: 0, button: -1 }));
  assert.strictEqual(input.activePointers.size, 0, 'cancel evicts the pointer');
  assert.deepStrictEqual(names(), ['pointerdown', 'pointercancel'], 'no drag, so no dragend');
  input.destroy();
}
{
  // A POINTER THAT ENTERED WITHOUT BEING PRESSED IS NEVER DRAGGABLE. `pointerenter` registers the
  // pointer, so subsequent moves update the SAME state rather than a fresh one — and its travel would
  // otherwise cross the threshold. `startDraggingIfNeeded`'s `validDownEvent` guard is the only thing
  // stopping a pointer that wandered in mid-drag from elsewhere becoming a drag here.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerenter', buttons: 0, button: -1 }));
  // THE ENTER REALLY DOES REGISTER, which is the half of the sentence above that the event names
  // cannot show: with `pointerenter` dropped from `addPointerIfNeeded` the pointer would be untracked,
  // every following move would build a FRESH state anchored at the current position, and the outcome
  // here (no dragstart) would be identical for the wrong reason. It also matters to `getTouches`,
  // which is what a gesture is assembled from.
  assert.strictEqual(input.activePointers.size, 1, 'an enter joins the active set');
  assert.deepStrictEqual(input.getTouches(), [{ id: 1, x: 0, y: 0, pointerType: 'mouse' }]);
  element.emit(domPointer({ type: 'pointermove', buttons: 0, button: -1, clientX: 60 }));
  element.emit(domPointer({ type: 'pointermove', buttons: 0, button: -1, clientX: 90 }));
  // The SAME state was updated in place, so it carries the latest position rather than being rebuilt.
  assert.strictEqual(input.activePointers.get(1).x, 80, 'one state, advanced by each move');
  // (`pointerenter` itself is not among the types `makeInput` subscribes to, so only the moves show.)
  assert.deepStrictEqual(names(), ['pointermove', 'pointermove'],
    'no dragstart and no dragmove from an unpressed pointer');
  input.destroy();
}
{
  // `dragstart` NORMALISES A MISSING ID TO NULL, via `pointer.lastDownId || null`. A hit test that
  // answers `undefined` rather than `null` for empty space is the only way to see the fallback — every
  // other fixture presses on a real id or on an explicit `null`. It is load-bearing downstream:
  // `pointerHandlers.handleDoubleClick` tests `id === null` strictly to decide between zooming and
  // handing the id to the combo controller, and `updateSelectionFromClick` does the same to decide
  // between clearing the selection and extending it — an `undefined` id would take neither branch.
  const { element, input, seen } = makeInput(() => undefined);
  element.emit(domPointer({ type: 'pointerdown' }));
  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 30 }));
  const dragstart = seen.find(([type]) => type === 'dragstart')[1];
  assert.strictEqual(dragstart.id, null, 'null, not undefined');
  input.destroy();
}
{
  // A GESTURE ONLY ENDS WHEN THE POINTERS DROP BELOW TWO. Three fingers down, one dragging; lifting it
  // leaves two, so the pinch continues — `handleDragEnd` must NOT add a `gestureend` of its own on top
  // of the re-anchoring pair `handleGestures` already fired. The two-finger blocks cannot show this,
  // because there the count always falls to one.
  const { element, input, names } = makeInput(() => 'nodeA');
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 30 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 3, isPrimary: false, clientX: 50 }));
  // Pointer 3 travels past the 9px touch threshold, so it is genuinely dragging when it lifts.
  element.emit(touch({ type: 'pointermove', pointerId: 3, isPrimary: false, button: -1, clientX: 70 }));
  const beforeLift = names().length;
  element.emit(touch({
    type: 'pointerup', pointerId: 3, isPrimary: false, buttons: 0, button: 0, clientX: 70,
  }));

  assert.deepStrictEqual(names().slice(beforeLift), ['gestureend', 'gesturestart', 'pointerup', 'dragend'],
    'the gesture re-anchors and the drag ends; no trailing gestureend');
  assert.strictEqual(input.activePointers.size, 2, 'two fingers still pinching');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // AN EVENT WITH NO TARGET: hit testing returns null throughout. Press and release still agree
  // (null === null), so a background click is reported — this is how clicking empty space clears the
  // selection downstream.
  const { element, input, names, seen } = makeInput(() => null);
  element.emit(domPointer({ type: 'pointerdown' }));
  element.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, timeStamp: 1050 }));
  assert.deepStrictEqual(names(), ['pointerdown', 'pointerup', 'click']);
  assert.strictEqual(seen[2][1].id, null);
  input.destroy();
}
{
  // GLOBAL pointer events keep a drag alive after the pointer leaves the canvas. Two kinds are
  // dropped: the same event object seen twice (the element handler saw it first as it bubbled), and
  // anything for a pointer that is not tracked at all.
  const { element, input, names, seen } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown' }));

  const bubbled = domPointer({ type: 'pointermove', button: -1, clientX: 30 });
  element.emit(bubbled);
  const beforeGlobal = names().length;
  globalThis.document.emit(bubbled);
  assert.strictEqual(names().length, beforeGlobal, 'the duplicate bubbled event is ignored');

  globalThis.document.emit(domPointer({ type: 'pointermove', button: -1, clientX: 60 }));
  assert.ok(names().includes('dragmove'), 'a genuine global move advances the drag');
  // THE PAYLOAD SAYS WHICH TARGET DELIVERED IT, and that is load-bearing downstream: `leafletInput`
  // re-dispatches only global releases onto the map container, so a global event mislabelled as local
  // would silently stop the map hearing that the gesture ended.
  const globalMove = seen.filter(([type]) => type === 'pointermove').pop()[1];
  assert.strictEqual(globalMove.isGlobalEvent, true, 'delivered on the document');
  const localMove = seen.filter(([type]) => type === 'pointermove')[0][1];
  assert.strictEqual(localMove.isGlobalEvent, false, 'and the element ones stay local');

  globalThis.document.emit(domPointer({ type: 'pointermove', button: -1, pointerId: 99 }));
  globalThis.document.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, pointerId: 99 }));
  assert.strictEqual(
    names().filter(n => n === 'pointerup').length, 0, 'an untracked pointer id is ignored entirely',
  );

  const dragmovesBeforeRelease = names().filter(n => n === 'dragmove').length;
  globalThis.document.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, clientX: 60 }));
  assert.deepStrictEqual(names().slice(-2), ['pointerup', 'dragend'], 'the release ends the drag');
  // THE RELEASE IS NOT ALSO A MOVE. A removed pointer skips drag promotion entirely, so no extra
  // `dragmove` is squeezed in ahead of the `dragend` — a listener that treats every dragmove as a
  // position update would otherwise get one after the drag had conceptually finished.
  assert.strictEqual(names().filter(n => n === 'dragmove').length, dragmovesBeforeRelease,
    'no dragmove from the release itself');
  assert.strictEqual(input.activePointers.size, 0);
  input.destroy();
}
{
  // A GLOBAL MOVE FOR A TRACKED BUT UNPRESSED POINTER IS JUST HOVER HAPPENING ELSEWHERE, and is
  // dropped. `pointerenter` is what makes this reachable: it registers the pointer without pressing
  // it, so the global handler finds it in the set and only the `!pointer.down` half of the guard
  // rejects it. Every other global fixture presses first, which leaves that half unexercised — and
  // processing the move would update the pointer's position from an event outside the canvas and
  // report a `pointermove` the chart never asked for.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerenter', buttons: 0, button: -1 }));
  assert.strictEqual(input.activePointers.size, 1, 'tracked, but not pressed');
  globalThis.document.emit(domPointer({ type: 'pointermove', buttons: 0, button: -1, clientX: 90 }));
  globalThis.document.emit(domPointer({ type: 'pointerup', buttons: 0, button: -1, clientX: 90 }));
  assert.deepStrictEqual(names(), [], 'neither the move nor the release was processed');
  assert.strictEqual(input.activePointers.get(1).x, 0, 'and the position was not updated');
  input.destroy();
}
{
  // A GLOBAL RELEASE WITH NO DRAG BEHIND IT fires no `dragend`. The press never moved, so there was
  // nothing to end — and a spurious `dragend` would tear down state the chart still considers live.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown' }));
  globalThis.document.emit(domPointer({ type: 'pointerup', buttons: 0, button: 0, clientX: 12 }));
  assert.deepStrictEqual(names(), ['pointerdown', 'pointerup'], 'no dragend, no dragstart');
  input.destroy();
}
{
  // GESTURES THROUGH THE GLOBAL HANDLER. A pinch that wanders off the canvas keeps reporting, and the
  // global path has its own copy of the gesture arbitration: an unchanged pointer count is a
  // `gesturechange`, not a fresh `gesturestart`. Without this the element-side assertions above are the
  // only thing covering that logic, and the two copies are separate code.
  const { element, input, names } = makeInput(() => 'nodeA');
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 30 }));
  const beforeGlobal = names().length;

  globalThis.document.emit(touch({
    type: 'pointermove', pointerId: 2, isPrimary: false, button: -1, clientX: 50,
  }));
  // The 20px travel also promotes that finger to a drag, which is why `dragstart` leads.
  assert.deepStrictEqual(names().slice(beforeGlobal), ['dragstart', 'pointermove', 'gesturechange'],
    'the count did not change, so the gesture continues rather than restarting');

  clearTimeout(input.contextMenuTimer);
  input.destroy();
}

// --- pointerInput: wheel and keys ------------------------------------------------------------------
/** Fires one wheel event and returns the payload the chart would see, or undefined. */
const wheelPayload = (over) => {
  const { element, input, seen } = makeInput(() => null);
  element.emit(domPointer({
    type: 'wheel', deltaX: 0, deltaY: 0, deltaMode: 0, offsetX: 7, offsetY: 9, ...over,
  }));
  input.destroy();
  const entry = seen.find(([type]) => type === 'wheel');
  return entry && entry[1];
};

{
  // A NOTCHED wheel reports 120 (or 100 depending on the browser); both collapse to one 60-unit
  // notch, so a detent always means the same thing whatever reported it.
  const notch = wheelPayload({ deltaY: 120 });
  assert.strictEqual(notch.deltaY, 60);
  assert.strictEqual(notch.isNormalised, true);
  assert.strictEqual(wheelPayload({ deltaY: 100 }).deltaY, 60);
  assert.strictEqual(wheelPayload({ deltaY: -120 }).deltaY, -60, 'sign is preserved');

  // A non-pixel delta mode is a notched wheel too, whatever the magnitude.
  const lines = wheelPayload({ deltaY: 3, deltaMode: 1 });
  assert.strictEqual(lines.deltaY, 60);
  assert.strictEqual(lines.isNormalised, true);
}
{
  // A TRACKPAD reports near-continuous pixels: passed through, but clamped so one hard flick cannot
  // zoom an unbounded amount.
  const small = wheelPayload({ deltaY: 12 });
  assert.strictEqual(small.deltaY, 12);
  assert.strictEqual(small.isNormalised, false);
  assert.strictEqual(wheelPayload({ deltaY: 400 }).deltaY, 100, 'clamped to 100');
  assert.strictEqual(wheelPayload({ deltaY: -400 }).deltaY, -100);
}
{
  // `deltaX` is forwarded untouched — horizontal scroll pans rather than zooms — and the coordinates
  // come from `offsetX/offsetY`, not from the element rect.
  const payload = wheelPayload({ deltaX: 37, deltaY: 120 });
  assert.strictEqual(payload.deltaX, 37);
  assert.strictEqual(payload.x, 7);
  assert.strictEqual(payload.y, 9);
  assert.ok(payload.wheelEvent, 'the raw event is carried, so a handler can preventDefault it');
  assert.deepStrictEqual(Object.keys(payload.modifierKeys).sort(),
    ['alt', 'consistentCtrl', 'ctrl', 'meta', 'shift']);
}
{
  // A wheel event with no movement on either axis carries no information and is dropped.
  assert.strictEqual(wheelPayload({ deltaX: 0, deltaY: 0 }), undefined);
  // Movement on X alone still reports, with a zero Y delta.
  const sideways = wheelPayload({ deltaX: 5, deltaY: 0 });
  assert.strictEqual(sideways.deltaY, 0);
  assert.strictEqual(sideways.deltaX, 5);
}
{
  // Key events are re-fired under their own DOM type, with the raw event kept for `preventDefault`.
  const { element, input, seen } = makeInput(() => null);
  element.emit(domPointer({ type: 'keydown', keyCode: 46, shiftKey: true }));
  element.emit(domPointer({ type: 'keyup', keyCode: 46 }));
  assert.deepStrictEqual(seen.map(([type]) => type), ['keydown', 'keyup']);
  const payload = seen[0][1];
  assert.strictEqual(payload.keyCode, 46);
  assert.strictEqual(payload.modifierKeys.shift, true);
  assert.ok(payload.keyboardEvent, 'kept so the chart can suppress the browser default');

  // `consistentCtrl` IS DERIVED FROM THE RIGHT TWO FLAGS, IN THE RIGHT ORDER. Every other fixture
  // leaves both ctrl and meta false, which makes the two arguments interchangeable. Whichever host
  // this runs on, exactly one of the two events below must report the platform modifier.
  const onMac = typeof navigator !== 'undefined' && navigator.platform === 'MacIntel';
  element.emit(domPointer({ type: 'keydown', keyCode: 65, ctrlKey: true }));
  element.emit(domPointer({ type: 'keydown', keyCode: 65, metaKey: true }));
  const [withCtrl, withMeta] = seen.slice(-2).map(([, event]) => event.modifierKeys);
  assert.deepStrictEqual([withCtrl.ctrl, withCtrl.meta], [true, false], 'the literal flags pass through');
  assert.strictEqual(withCtrl.consistentCtrl, !onMac, 'ctrl counts off a Mac');
  assert.strictEqual(withMeta.consistentCtrl, onMac, 'and Command counts on one');
  input.destroy();
}

// --- pointerInput: gestures ------------------------------------------------------------------------
{
  // TWO TOUCHES make a gesture. The second press re-anchors the baseline from the current positions,
  // so that first frame reports no movement at all — this is what stops the view jumping when a
  // finger lands or lifts.
  const { element, input, seen, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 20 }));
  element.emit(domPointer({
    type: 'pointerdown', pointerType: 'touch', pointerId: 2, isPrimary: false, clientX: 30, clientY: 20,
  }));

  assert.strictEqual(input.activePointers.size, 2);
  assert.ok(names().includes('gesturestart'));
  const start = seen.find(([type]) => type === 'gesturestart')[1];
  assert.deepStrictEqual(
    { dx: start.gesture.dx, dy: start.gesture.dy, scale: start.gesture.scale },
    { dx: 0, dy: 0, scale: 1 },
    'the opening frame is a no-op by construction',
  );
  assert.strictEqual(start.gesture.centreX, 10, 'midpoint of (0,0) and (20,0)');
  assert.strictEqual(start.gesture.pinchLength, 20);
  assert.strictEqual(input.gestureStarted, true);

  // Moving one finger away doubles the separation: a scale of 2 about the new centre.
  element.emit(domPointer({
    type: 'pointermove', pointerType: 'touch', pointerId: 2, isPrimary: false, button: -1,
    clientX: 50, clientY: 20,
  }));
  const change = seen.find(([type]) => type === 'gesturechange')[1];
  assert.strictEqual(change.gesture.scale, 2);
  assert.strictEqual(change.gesture.centreX, 20);
  assert.strictEqual(change.gesture.dx, 10, 'the centre moved 10px right');

  // Lifting one finger drops below two pointers, which ends the gesture. `gestureStarted` stays true
  // until nothing at all is down — it is what suppresses the click after a pinch.
  element.emit(domPointer({
    type: 'pointerup', pointerType: 'touch', pointerId: 2, isPrimary: false, buttons: 0, button: 0,
    clientX: 50, clientY: 20,
  }));
  assert.strictEqual(input.activePointers.size, 1);
  assert.strictEqual(input.gestureStarted, true, 'one finger is still down');

  element.emit(domPointer({
    type: 'pointerup', pointerType: 'touch', pointerId: 1, buttons: 0, button: 0,
  }));
  assert.strictEqual(input.gestureStarted, false, 'reset once every pointer is up');
  // A pinch suppresses the click entirely: `gestureStarted` was set when the release arrived.
  assert.deepStrictEqual(names().filter(n => n === 'click'), [], 'a pinch is never a click');

  input.activePointers.forEach(() => {});
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // A mouse never joins the touch set, and a new mouse/pen pointer evicts every other: `getTouches`
  // reflects that eviction, so a gesture cannot be assembled from mixed input.
  const { element, input } = makeInput(() => null);
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch', pointerId: 1 }));
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'mouse', pointerId: 2 }));
  assert.deepStrictEqual(
    input.getTouches().map(t => t.pointerType), ['mouse'], 'the touch was evicted',
  );
  // The flat form carries the ELEMENT-RELATIVE position, x to x and y to y. Asserted from an
  // asymmetric point, because every other fixture presses where x and y are equal.
  element.emit(domPointer({ type: 'pointerdown', pointerId: 2, clientX: 13, clientY: 27 }));
  assert.deepStrictEqual(input.getTouches(), [{ id: 2, x: 3, y: 7, pointerType: 'mouse' }]);
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // Fewer than two pointers is never a gesture, and `extractGestureState` leaves the state untouched
  // rather than producing a degenerate midpoint.
  const { element, input } = makeInput(() => null);
  const state = createGestureState();
  input.extractGestureState(state);
  assert.deepStrictEqual(state, createGestureState(), 'nothing to measure, nothing written');
  assert.strictEqual(input.calculateGesture(input.activePointers, 0), undefined);
  element.emit(domPointer({ type: 'pointerdown' }));
  assert.strictEqual(input.calculateGesture(input.activePointers, 1), undefined, 'one pointer');

  // ONE pointer is the case that matters for `extractGestureState`'s own guard: it destructures two
  // pointers, so with a single one it would read `undefined.x` — hence NaN centres and a NaN pinch
  // length — rather than throwing, which would then propagate silently into every scale. Zero pointers
  // above cannot show this; the guard has to reject one as well.
  const single = createGestureState();
  input.extractGestureState(single);
  assert.deepStrictEqual(single, createGestureState(), 'one pointer is still nothing to measure');
  input.destroy();
}
{
  // GESTURE GEOMETRY WITH THE AXES DISTINGUISHED. Every other gesture fixture puts both fingers on the
  // same `clientY`, which makes the y terms zero and lets the two axes — and the halving of the
  // midpoint — be swapped or dropped without any visible effect. Here the fingers differ on both axes:
  //   finger 1 at (0, 6), finger 2 at (20, 0)
  // so centreY is 3 (not 6), and the separation uses second-minus-first PER AXIS.
  const { element, input, names } = makeInput(() => null);
  element.emit(domPointer({
    type: 'pointerdown', pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 26,
  }));
  element.emit(domPointer({
    type: 'pointerdown', pointerType: 'touch', pointerId: 2, isPrimary: false,
    clientX: 30, clientY: 20,
  }));

  // THE FIRST GESTURE OPENS WITHOUT A `gestureend` BEFORE IT. Going from one pointer to two must not
  // "end" a gesture that never ran, which is why the end is gated on MORE than one previous pointer.
  // Note the ordering: the gesture pair is raised before the raw press that caused it.
  assert.deepStrictEqual(names(), ['pointerdown', 'gesturestart', 'pointerdown'],
    'no gestureend when the first gesture begins');

  const state = createGestureState();
  input.extractGestureState(state);
  assert.strictEqual(state.centreX, 10, 'midpoint of x, halved');
  assert.strictEqual(state.centreY, 3, 'midpoint of y, halved — not the sum');
  assert.strictEqual(state.pinchLength, Math.sqrt(20 * 20 + 6 * 6), 'dx from x, dy from y');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // THE PAN IS INCREMENTAL, and that is what `translateX/Y` are for: each frame reports the movement
  // since the LAST frame, not since the gesture began. Three frames are needed to see it — with one,
  // the accumulator is still zero, so subtracting it or overwriting it instead of adding are all
  // indistinguishable.
  const { element, input, seen } = makeInput(() => null);
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 30 }));

  // Finger 2 slides right: centre 10 -> 20 -> 40 -> 50, i.e. steps of 10, 20 and 10.
  [50, 90, 110].forEach((clientX) => {
    element.emit(touch({ type: 'pointermove', pointerId: 2, isPrimary: false, button: -1, clientX }));
  });

  const dxs = seen.filter(([type]) => type === 'gesturechange').map(([, payload]) => payload.gesture.dx);
  assert.deepStrictEqual(dxs, [10, 20, 10], 'per-frame movement, not cumulative');
  const last = seen.filter(([type]) => type === 'gesturechange').pop()[1];
  assert.strictEqual(last.gesture.translateX, 40, 'the accumulator holds the total');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // THE SAME INCREMENTAL RULE ON THE Y AXIS, which is a separate statement and a separate accumulator.
  // Every gesture fixture above pans horizontally only, so `translateY` stays 0 throughout — and a zero
  // accumulator is indistinguishable whether it is added, subtracted or ignored. Here the fingers
  // differ on x (0 and 20) while only y moves, so the two axes cannot stand in for each other either.
  // Centre y goes 0 -> 10 -> 30 -> 40, i.e. steps of 10, 20 and 10 again: deliberately unequal, so a
  // cumulative reading (10, 30, 40) is a different sequence rather than a coincidentally equal one.
  const { element, input, seen } = makeInput(() => null);
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10, clientY: 20 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 30, clientY: 20 }));

  [40, 80, 100].forEach((clientY) => {
    element.emit(touch({
      type: 'pointermove', pointerId: 2, isPrimary: false, button: -1, clientX: 30, clientY,
    }));
  });

  const changes = seen.filter(([type]) => type === 'gesturechange').map(([, p]) => p.gesture);
  assert.deepStrictEqual(changes.map(g => g.dy), [10, 20, 10], 'per-frame vertical movement');
  assert.deepStrictEqual(changes.map(g => g.dx), [0, 0, 0], 'and nothing leaks onto x');
  assert.strictEqual(changes[changes.length - 1].translateY, 40,
    'the y accumulator holds the total, added rather than replaced or subtracted');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // THE REPORTED TRANSLATION IS ROUNDED TO WHOLE PIXELS, so sub-pixel jitter does not drift the view.
  // Only an ODD separation between the fingers can show it: every other fixture has both fingers on
  // even coordinates, which makes each midpoint an integer and rounding a no-op. Here the fingers are
  // 5px apart on x and 9px apart on y, so the baseline centre is (2.5, 4.5) and every frame's raw
  // delta lands on a half pixel.
  //   frame 1: centre (4, 7)    raw dx 1.5 -> 2, raw dy 2.5 -> 3
  //   frame 2: centre (10, 15)  raw dx 5.5 -> 6, raw dy 7.5 -> 8
  // Four different numbers, so no pair of them can be swapped without showing.
  const { element, input, seen } = makeInput(() => null);
  const touch = over => domPointer({ pointerType: 'touch', ...over });
  element.emit(touch({ type: 'pointerdown', pointerId: 1, clientX: 10, clientY: 20 }));
  element.emit(touch({ type: 'pointerdown', pointerId: 2, isPrimary: false, clientX: 15, clientY: 29 }));
  [[18, 34], [30, 50]].forEach(([clientX, clientY]) => {
    element.emit(touch({ type: 'pointermove', pointerId: 2, isPrimary: false, button: -1, clientX, clientY }));
  });

  const changes = seen.filter(([type]) => type === 'gesturechange').map(([, p]) => p.gesture);
  assert.deepStrictEqual(changes.map(g => [g.dx, g.dy]), [[2, 3], [6, 8]],
    'whole pixels, rounded from halves');
  assert.deepStrictEqual([changes[1].translateX, changes[1].translateY], [8, 11],
    'and the accumulators only ever hold whole pixels too');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}
{
  // HIT TESTING HAPPENS AFTER REGISTRATION, so a hit test that consults the active pointer set (a
  // pinch-aware one, say) sees the pointer it is being asked about. Swapping the two lines is
  // otherwise invisible, because the set holds the same object either way.
  const element = new FakeTarget('element');
  let input;
  input = new PointerInput(element, pointer => (
    input.activePointers.has(pointer.pointerId) ? 'registered' : 'unregistered'
  ));
  const seen = [];
  input.on('pointerdown', payload => seen.push(payload.id));
  element.emit(domPointer({ type: 'pointerdown' }));
  assert.deepStrictEqual(seen, ['registered']);
  input.destroy();
}
{
  // A BARE MOVE DOES NOT REGISTER A POINTER. Only a press or an enter joins the active set — a move for
  // an untracked pointer is just hover, and registering it would let hover assemble a gesture and
  // would leave the set never emptying (nothing removes it but an up or a cancel).
  const { element, input } = makeInput(() => null);
  element.emit(domPointer({ type: 'pointermove', buttons: 0, button: -1 }));
  element.emit(domPointer({ type: 'pointerout', buttons: 0, button: -1 }));
  assert.strictEqual(input.activePointers.size, 0, 'hover tracks nothing');
  input.destroy();
}
{
  // A FRESH PRESS DISCARDS STALE STATE FOR THE SAME POINTER ID. Here the pointer has already been
  // dragged, so its old state carries `dragging.started: true`; if the second press reused it, the
  // next 2px twitch would report a `dragmove` instead of being ignored as a shaky click.
  const { element, input, names } = makeInput(() => 'nodeA');
  element.emit(domPointer({ type: 'pointerdown' }));
  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 30 }));
  assert.ok(names().includes('dragstart'), 'the first press became a drag');

  element.emit(domPointer({ type: 'pointerdown', clientX: 30 }));
  const afterSecondPress = names().length;
  element.emit(domPointer({ type: 'pointermove', button: -1, clientX: 32 }));
  assert.deepStrictEqual(names().slice(afterSecondPress), ['pointermove'],
    'a 2px move after the new press is not a drag of any kind');
  input.destroy();
}
{
  // `pinchLength` is floored at 1 so `scale` can divide by it: two fingers at the same point would
  // otherwise be a division by zero.
  const { element, input } = makeInput(() => null);
  element.emit(domPointer({ type: 'pointerdown', pointerType: 'touch', pointerId: 1, clientX: 10 }));
  element.emit(domPointer({
    type: 'pointerdown', pointerType: 'touch', pointerId: 2, isPrimary: false, clientX: 10,
  }));
  const state = createGestureState();
  input.extractGestureState(state);
  assert.strictEqual(state.pinchLength, 1, 'floored, not zero');
  clearTimeout(input.contextMenuTimer);
  input.destroy();
}

// --- inputWiring: cursors --------------------------------------------------------------------------
{
  // A resize handle names its own cursor through its sub-id, and that beats everything.
  assert.strictEqual(cursorForItem('node1', { subId: 'nw-resize', type: 'resize' }), 'nw-resize');
  // Anything else with an id gets the grab cursor; empty space gets the browser default.
  assert.strictEqual(cursorForItem('node1', {}), GRAB_CURSOR);
  assert.strictEqual(cursorForItem('node1', { subId: 'gl1', type: 'glyph' }), GRAB_CURSOR,
    'a non-resize sub-item does not name a cursor');
  assert.strictEqual(cursorForItem(null, {}), 'auto');
  // The grab cursor falls back to `pointer` where the embedded image cannot load.
  assert.ok(GRAB_CURSOR.startsWith('url("'));
  assert.ok(GRAB_CURSOR.endsWith('"), pointer'));
  // Degenerate: `resizeSubIdOf` reads `subItem.subId` unguarded, so an absent sub-item throws. Every
  // caller passes the payload's `subItem`, which is `{}` rather than undefined for exactly this
  // reason. Pinned so the invariant is not quietly dropped.
  assert.throws(() => cursorForItem('node1', undefined), TypeError);
}

// --- inputWiring: raw move and pointer-up ----------------------------------------------------------
{
  // A move with no button down ends any drag: the press must have been released outside the chart, so
  // no `pointerup` ever arrived. The movement is recorded either way.
  const chart = makeChart();
  const pointer = chartPointer({ down: false });
  handlePointerMoveRaw(pointer, chart);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false], ['setPointerMoved', pointer]]);
  assert.strictEqual(chart.calls[0][1], false, 'not cancelled — the drag simply ended');
}
{
  const chart = makeChart();
  const pointer = chartPointer({ down: true });
  handlePointerMoveRaw(pointer, chart);
  assert.deepStrictEqual(callNames(chart), ['setPointerMoved'], 'a pressed move ends nothing');
}
{
  const chart = makeChart();
  handlePointerUpEvent(chartPointer({ id: 'node1', x: 3, y: 4 }), chart);
  assert.deepStrictEqual(firedNames(chart), ['pointer-up']);
  assert.strictEqual(chart.fired[0][1].id, 'node1');
  assert.strictEqual(chart.fired[0][1].x, 3);

  // AN EVENT WITH NO TARGET still reports, with a null id and an empty `subItem` so handlers can read
  // `event.subItem.type` unguarded.
  const empty = makeChart();
  handlePointerUpEvent(chartPointer({ id: null }), empty);
  assert.strictEqual(empty.fired[0][1].id, null);
  assert.deepStrictEqual(empty.fired[0][1].subItem, {});
}

// --- inputWiring: hover --------------------------------------------------------------------------
{
  // A node gets the grab cursor, and hover is deferred with the payload.
  const chart = makeChart({ items: { node1: { id: 'node1', type: 'node' } } });
  handleHoverMove(chartPointer({ id: 'node1' }), chart);
  assert.deepStrictEqual(firedNames(chart), ['pointer-move']);
  assert.deepStrictEqual(callNames(chart), ['updateCursor', 'deferHover']);
  assert.strictEqual(chart.calls[0][1], GRAB_CURSOR);
  assert.strictEqual(chart.calls[1][1], chart.fired[0][1], 'the same payload is deferred');
}
{
  // A PATH-ROUTED link gets `pointer` rather than the grab cursor, because it cannot be reshaped by
  // dragging. Routing comes from the chart options, not from the item.
  const item = { id: 'l1', type: 'link', id1: 'a', id2: 'b' };
  const routed = makeChart({ items: { l1: item }, options: { linkStyle: { path: 'horizontal' } } });
  handleHoverMove(chartPointer({ id: 'l1' }), routed);
  assert.strictEqual(routed.calls[0][1], 'pointer');

  // With link dragging switched off, same answer by the other route.
  const undraggable = makeChart({ items: { l1: item }, options: { drag: { links: false } } });
  handleHoverMove(chartPointer({ id: 'l1' }), undraggable);
  assert.strictEqual(undraggable.calls[0][1], 'pointer');

  // A freely draggable link is grabbable like anything else.
  const free = makeChart({ items: { l1: item }, options: {} });
  handleHoverMove(chartPointer({ id: 'l1' }), free);
  assert.strictEqual(free.calls[0][1], GRAB_CURSOR);
}
{
  // AN ID WITH NO ITEM is a widget, so the overlays choose the cursor.
  const chart = makeChart();
  handleHoverMove(chartPointer({ id: '_slider' }), chart);
  assert.strictEqual(chart.calls[0][1], 'cursor:_slider');
}
{
  // NO TARGET: cursor stays null and `updateCursor` normalises it to the browser default downstream.
  const chart = makeChart();
  handleHoverMove(chartPointer({ id: null }), chart);
  assert.strictEqual(chart.calls[0][1], null);
}
{
  // MID-DRAG OF THE PRESSED NODE: the event is re-pointed at what was grabbed and the cursor and
  // hover are left alone. Without this, dragging a node across the chart would flicker the cursor and
  // fire hover events for everything it passed over. Note the payload keeps the SUFFIXED id.
  const chart = makeChart({ items: { node1: { id: 'node1', type: 'node' } } });
  chart.activeDragger = { ...stubDragger('node'), getDragIds: () => ['node1'] };
  handleHoverMove(chartPointer({ id: 'node9', lastDownId: 'node1\u2704glyph' }), chart);

  assert.deepStrictEqual(firedNames(chart), ['pointer-move']);
  assert.strictEqual(chart.fired[0][1].id, 'node1', 'the suffix is stripped by the payload builder');
  assert.deepStrictEqual(chart.calls, [], 'no cursor change and no hover mid-drag');
}
{
  // A drag of something else does NOT re-point: the id under the pointer wins, and the cursor is
  // still left to the dragger because a drag is in progress.
  const chart = makeChart({ items: { node9: { id: 'node9', type: 'node' } } });
  chart.activeDragger = { ...stubDragger('node'), getDragIds: () => ['other'] };
  handleHoverMove(chartPointer({ id: 'node9', lastDownId: 'node1' }), chart);
  assert.strictEqual(chart.fired[0][1].id, 'node9');
  assert.deepStrictEqual(chart.calls, [], 'mid-drag the cursor belongs to the dragger');
}
{
  // A HOVER WITH NO RECORDED PRESS ID IS NEVER RE-POINTED, even if the dragger reports a null drag id.
  // `idWithoutSuffix(undefined)` is `null`, so without the `pointer.lastDownId` conjunct a dragger
  // carrying a null id in its list would match and the event would be re-pointed at nothing — losing
  // the id the pointer is actually over, and skipping the cursor and hover work as a bonus.
  const chart = makeChart({ items: { node9: { id: 'node9', type: 'node' } } });
  chart.activeDragger = { ...stubDragger('node'), getDragIds: () => [null] };
  handleHoverMove(chartPointer({ id: 'node9' }), chart);
  assert.strictEqual(chart.fired[0][1].id, 'node9', 'the id under the pointer stands');
}
{
  // A RESIZE HANDLE'S OWN CURSOR REACHES THE HOVER PATH, which needs the payload's id and sub-item in
  // the right order: `cursorForItem(id, subItem)`. Swapped, `resizeSubIdOf` would be handed the id
  // string, find no `subId` on it, and fall through to the grab cursor — indistinguishable on every
  // other hover fixture, because those have no resize sub-item and the swapped arguments are both
  // truthy there.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleHoverMove(chartPointer({ id: 'n1\u2704se-resize' }), chart);
  assert.deepStrictEqual(chart.calls[0], ['updateCursor', 'se-resize']);
}
{
  // A non-node dragger never re-points, even when it is dragging the pressed id — only node drags
  // leave the item they grabbed.
  const chart = makeChart({ items: { node1: { id: 'node1', type: 'node' } } });
  chart.activeDragger = { ...stubDragger('marquee'), getDragIds: () => ['node1'] };
  handleHoverMove(chartPointer({ id: 'node9', lastDownId: 'node1' }), chart);
  assert.strictEqual(chart.fired[0][1].id, 'node9');
}

// --- inputWiring: wheel --------------------------------------------------------------------------
{
  // `defaultPrevented` is a GETTER over a closed-over flag, so assigning to it does nothing; only
  // `preventDefault()` sets it. Same convention as every other payload in the codebase.
  // The input carries a `wheelEvent`, so "deliberately not exposed" below is a real assertion rather
  // than a property that was never there to copy in the first place. `handleWheel` keeps the raw event
  // to itself and decides about `preventDefault`/`stopImmediatePropagation` on the listener's behalf;
  // handing it out would let a listener cancel the page scroll behind the map-mode policy's back.
  const event = createWheelEvent({
    x: 1, y: 2, deltaX: 3, deltaY: 4, deltaMode: 0, modifierKeys: { shift: true },
    wheelEvent: { RAW: true },
  });
  assert.deepStrictEqual(
    { x: event.x, y: event.y, deltaX: event.deltaX, deltaY: event.deltaY }, { x: 1, y: 2, deltaX: 3, deltaY: 4 },
  );
  assert.strictEqual(event.defaultPrevented, false);
  // Getter-only, so under a module's strict mode an assignment THROWS rather than silently failing.
  assert.throws(() => { event.defaultPrevented = true; }, TypeError, 'a handler cannot fake it');
  assert.strictEqual(event.defaultPrevented, false);
  event.preventDefault();
  assert.strictEqual(event.defaultPrevented, true);
  assert.strictEqual(event.wheelEvent, undefined, 'the raw event is deliberately not exposed');
}

/** A wheel as the pointer layer reports it, with a recording raw event. */
const chartWheel = (over = {}) => {
  const raw = domPointer({ type: 'wheel' });
  return {
    x: 5, y: 6, deltaX: 0, deltaY: 120, deltaMode: 0, isNormalised: false,
    modifierKeys: { shift: false }, wheelEvent: raw, ...over,
  };
};

{
  // THE ORDINARY PATH: the chart consumes the wheel, prevents the page scroll, and zooms. Both the
  // legacy bus and the view receive the INVERTED delta — a positive deltaY is a scroll down, which
  // zooms out.
  const chart = makeChart();
  const wheel = chartWheel();
  handleWheel(wheel, chart);

  assert.deepStrictEqual(chart.legacy, [['mousewheel', -120, 5, 6]]);
  assert.deepStrictEqual(firedNames(chart), ['wheel']);
  assert.strictEqual(wheel.wheelEvent.prevented, true, 'the page must not scroll');
  assert.deepStrictEqual(chart.calls, [
    ['wheelToPosition', -120, 5, 6, false],
    ['render', 0],
  ], 'a discrete notch applies immediately, with no animation');
}
{
  // THE LEGACY BUS IS CONSULTED BEFORE THE MODERN EVENT IS FIRED, as it is for the double click. It
  // matters to listeners: a legacy handler decides while `defaultPrevented` is still unset, and a
  // modern listener that inspects the chart's state runs after the refusal has been collected. Seen by
  // recording what had been fired at the moment the legacy trigger ran — the only way to observe order
  // across the two buses.
  const chart = makeChart();
  const firedWhenLegacyRan = [];
  const record = chart.legacyEvents.trigger;
  chart.legacyEvents.trigger = (name, ...args) => {
    firedWhenLegacyRan.push([name, firedNames(chart).slice()]);
    return record(name, ...args);
  };
  handleWheel(chartWheel(), chart);
  assert.deepStrictEqual(firedWhenLegacyRan, [['mousewheel', []]],
    'nothing had reached the modern bus yet');
  assert.deepStrictEqual(firedNames(chart), ['wheel']);
}
{
  // A NORMALISED wheel (a trackpad) pushes the resulting zoom as an animation, so the motion is
  // smooth rather than stepped.
  const chart = makeChart();
  handleWheel(chartWheel({ deltaY: 40, isNormalised: true }), chart);
  assert.deepStrictEqual(chart.calls, [
    ['wheelToPosition', -40, 5, 6, true],
    ['pushAnimation', 'ANIM'],
    ['render', 0],
  ]);
}
{
  // A zero delta still renders — a horizontal-only wheel reaches listeners and the view is refreshed
  // — but no zoom is computed.
  const chart = makeChart();
  handleWheel(chartWheel({ deltaY: 0, deltaX: 30 }), chart);
  assert.deepStrictEqual(callNames(chart), ['render']);
}
{
  // A LISTENER PREVENTING the wheel stops the zoom dead, and outside map mode the raw event is left
  // alone — so the page scrolls, which is what a listener asking for the wheel back means.
  const chart = makeChart();
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'wheel') event.preventDefault();
  };
  const wheel = chartWheel();
  handleWheel(wheel, chart);
  assert.deepStrictEqual(chart.calls, [], 'no zoom, no render');
  assert.strictEqual(wheel.wheelEvent.prevented, false);
  assert.strictEqual(wheel.wheelEvent.stopped, undefined);
}
{
  // THE LEGACY BUS CAN VETO TOO, by returning truthy, and it is consulted BEFORE the modern event is
  // fired — so listeners still hear about a wheel that a legacy handler already refused.
  const chart = makeChart({ refusals: { mousewheel: true } });
  handleWheel(chartWheel(), chart);
  assert.deepStrictEqual(firedNames(chart), ['wheel'], 'still reported');
  assert.deepStrictEqual(chart.calls, [], 'but not acted on');
}
{
  // MAP MODE REVERSES THE POLICY. Prevented means "keep the map from seeing it either", hence
  // `stopImmediatePropagation`.
  const chart = makeChart({ refusals: { mousewheel: true } });
  chart.mapMode = true;
  const wheel = chartWheel();
  handleWheel(wheel, chart);
  assert.strictEqual(wheel.wheelEvent.stopped, true);
  assert.strictEqual(wheel.wheelEvent.prevented, false);
  assert.deepStrictEqual(chart.calls, []);
}
{
  // Not prevented and in map mode: the chart does nothing at all and leaves the wheel to the map. In
  // particular it does NOT call preventDefault, or the map's own zoom would break.
  const chart = makeChart();
  chart.mapMode = true;
  const wheel = chartWheel();
  handleWheel(wheel, chart);
  assert.deepStrictEqual(firedNames(chart), ['wheel']);
  assert.deepStrictEqual(chart.calls, [], 'no zoom and no render');
  assert.strictEqual(wheel.wheelEvent.prevented, false);
  assert.strictEqual(wheel.wheelEvent.stopped, undefined);
}

// --- pointerHandlers: drag options and the inert dragger -------------------------------------------
{
  assert.deepStrictEqual(defaultDragOptions(), {
    dragCombos: true, alsoDrag: [], horizontalMovement: true, verticalMovement: true,
  });
  const first = defaultDragOptions();
  first.alsoDrag.push('x');
  assert.deepStrictEqual(defaultDragOptions().alsoDrag, [], 'a fresh object, not a shared literal');
}
{
  // The inert dragger CAPTURES a press that has no behaviour. Without it the press would fall through
  // to whatever is underneath, and releasing it would not cancel scrolling.
  const chart = makeChart();
  const pointer = chartPointer();
  const dragger = inertDragger(pointer, chart);

  assert.strictEqual(dragger.type, null, 'null marks it inert');
  assert.deepStrictEqual(dragger.getDragIds(), [], 'nothing is considered to be moving');
  assert.strictEqual(dragger.getCursor(), 'pointer');
  assert.strictEqual(dragger.scrollable, false);
  assert.deepStrictEqual(dragger.direction, { horizontalMovement: true, verticalMovement: true });
  assert.strictEqual(dragger.getLastProps(), pointer, 'seeded with the press');

  const moved = chartPointer({ x: 99 });
  dragger.dragMove(moved);
  assert.strictEqual(dragger.getLastProps(), moved, 'dragMove records, and nothing else');
  dragger.setLastProps(pointer);
  assert.strictEqual(dragger.getLastProps(), pointer);

  dragger.endDrag();
  assert.deepStrictEqual(chart.calls, [['cancelScroll']], 'ending it cancels any scroll');
  assert.deepStrictEqual(chart.fired, [], 'and fires nothing');
}

// --- pointerHandlers: selection from a click -------------------------------------------------------
/** Runs `updateSelectionFromClick` and returns the selection log plus the resulting ids. */
const clickSelection = (id, ids, modifierKeys = {}) => {
  const selection = makeSelection(ids);
  const keys = { shift: false, consistentCtrl: false, ...modifierKeys };
  updateSelectionFromClick(id, { selection }, { modifierKeys: keys });
  return { log: selection.log, ids: [...selection.set] };
};

{
  // An unselected item with no modifier: clear, then select. The `true` marks the clear as IMPLICIT
  // rather than a user request, which downstream listeners distinguish.
  const plain = clickSelection('n1', ['n2']);
  assert.deepStrictEqual(plain.log, [['clear', true], ['add', 'n1']]);
  assert.deepStrictEqual(plain.ids, ['n1']);
}
{
  // Clicking an ALREADY SELECTED item leaves the selection alone, so a click-drag on a multi-selection
  // does not collapse it to one item.
  const kept = clickSelection('n1', ['n1', 'n2']);
  assert.deepStrictEqual(kept.log, [['add', 'n1']], 'no clear');
  assert.deepStrictEqual(kept.ids.sort(), ['n1', 'n2']);
}
{
  // Shift extends; ctrl toggles. Both only count as additive when something is already selected.
  const extended = clickSelection('n3', ['n1'], { shift: true });
  assert.deepStrictEqual(extended.log, [['add', 'n3']]);
  assert.deepStrictEqual(extended.ids, ['n1', 'n3']);

  const toggledOff = clickSelection('n1', ['n1', 'n2'], { consistentCtrl: true });
  assert.deepStrictEqual(toggledOff.log, [['toggle', 'n1']]);
  assert.deepStrictEqual(toggledOff.ids, ['n2'], 'ctrl removes an already-selected item');

  // With an EMPTY selection the modifier is not additive, so the plain path runs — including the
  // implicit clear of a selection that is already empty.
  const fromEmpty = clickSelection('n1', [], { shift: true });
  assert.deepStrictEqual(fromEmpty.log, [['clear', true], ['add', 'n1']]);
}
{
  // Clicking empty space clears, but only when something was selected — and this clear is NOT marked
  // implicit, unlike the one above.
  const cleared = clickSelection(null, ['n1']);
  assert.deepStrictEqual(cleared.log, [['clear', undefined]]);
  assert.deepStrictEqual(cleared.ids, []);

  const alreadyEmpty = clickSelection(null, []);
  assert.deepStrictEqual(alreadyEmpty.log, [], 'nothing to clear, nothing done');

  // Empty space WITH a modifier and a non-empty selection is additive, so the selection survives —
  // this is what lets a ctrl-marquee start from empty space without losing what is selected.
  const additiveBackground = clickSelection(null, ['n1'], { consistentCtrl: true });
  assert.deepStrictEqual(additiveBackground.log, [], 'left completely alone');
  assert.deepStrictEqual(additiveBackground.ids, ['n1']);
}
{
  // Degenerate, and the reason `alreadySelected` is `id && selection.has(id)` rather than the bare
  // lookup: NO ID IS NEVER "ALREADY SELECTED". A hit test that answers `undefined` for empty space
  // reaches here with a falsy-but-not-null id, which skips the `id === null` background branch, so the
  // fresh-selection clear is the only thing that runs. Without the `id &&` guard a selection that
  // somehow held that same falsy value would report itself as already selected and the clear would be
  // skipped, leaving the selection untouched on a click that hit nothing.
  const selection = makeSelection([undefined]);
  updateSelectionFromClick(undefined, { selection },
    { modifierKeys: { shift: false, consistentCtrl: false } });
  assert.deepStrictEqual(selection.log, [['clear', true]], 'cleared, and nothing added');
}

// --- pointerHandlers: pointer down ----------------------------------------------------------------
{
  // A mouse press: the modern event first, then the legacy `mousedown`, a dragger, and the legacy
  // `click` (legacy consumers expect the click on PRESS, not on release).
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  handlePointerDown(chartPointer({ id: '_widget', x: 3, y: 4 }), chart);

  assert.deepStrictEqual(firedNames(chart), ['pointer-down']);
  assert.deepStrictEqual(chart.legacy, [
    ['mousedown', '_widget', 3, 4, 0, null],
    ['click', '_widget', 3, 4, 0, null],
    ['suppress', false],
  ]);
  assert.deepStrictEqual(callNames(chart), [
    'clearTransient', 'overlays.createDragger', 'setFakeDragger',
  ], 'the overlays supply the dragger when the model has no item there');
  assert.strictEqual(chart.fakeDragger.type, 'widget');
}
{
  // Touch input reports `touchdown` instead of `mousedown`, and gets no legacy click on press.
  //
  // A press on empty space resolves to a marquee, so the real `marqueeDragger` is built here and
  // announces itself on the legacy bus as the `area` gesture with the DRAG-ORIGIN coordinates (4, 7)
  // rather than the press coordinates reported to `touchdown` (1, 2). Both are asserted because the
  // two coordinate sources are easy to conflate.
  const chart = makeChart();
  handlePointerDown(chartPointer({ id: null, pointerType: 'touch', x: 1, y: 2 }), chart);
  assert.deepStrictEqual(chart.legacy, [
    ['touchdown', null, 1, 2, null],
    ['dragstart', 'area', null, 4, 7, null],
    ['suppress', false],
  ]);
  assert.ok(chart.fakeDragger, 'a marquee dragger was created and held as the fake one');
}
{
  // `touchdown` CARRIES THE SUB-ID, exactly as `mousedown` does. Both touch fixtures above press on
  // empty space, where the sub-id is null and therefore indistinguishable from dropping it — so a
  // suffixed press is needed. Legacy consumers use it to tell a press on a node's glyph from a press
  // on the node body, and touch is the only input that ever reaches this branch.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  // `t` is the label sub-id, which `parseSubId` resolves for any node without further model setup.
  handlePointerDown(chartPointer({ id: 'n1\u2704t', pointerType: 'touch', x: 1, y: 2 }), chart);
  assert.deepStrictEqual(chart.legacy[0], ['touchdown', 'n1', 1, 2, 't']);
  // And still no press-time legacy click for touch — that arrives from `handleClick` instead.
  assert.deepStrictEqual(chart.legacy.filter(([name]) => name === 'click'), []);
}
{
  // A PRESS ON A REAL NODE builds the node dragger, and THE OVERLAYS ARE NOT CONSULTED — the fallback
  // is only for an id the model does not own. Every other press fixture here resolves to no item, so
  // without this the `!dragger` half of that guard does nothing.
  const chart = makeChart({
    items: { n1: { id: 'n1', type: 'node' } },
    overlayDragger: stubDragger('widget'),
  });
  handlePointerDown(chartPointer({ id: 'n1' }), chart);
  assert.ok(!callNames(chart).includes('overlays.createDragger'), 'the model had an item');
  assert.strictEqual(chart.fakeDragger.type, 'node');
}
{
  // AND WITH NO ID THERE IS NOTHING FOR THE OVERLAYS TO OWN. Here the marquee a background press would
  // normally get is vetoed on the legacy bus, so `createDragger` returns null — and the overlays are
  // still not asked, because the `id &&` half of the guard rejects a null id. Otherwise every
  // background press would ask the overlays for a dragger for `null`.
  const chart = makeChart({ refusals: { dragstart: true }, overlayDragger: stubDragger('widget') });
  handlePointerDown(chartPointer({ id: null }), chart);
  assert.ok(!callNames(chart).includes('overlays.createDragger'), 'no id, no overlay dragger');
  assert.strictEqual(chart.fakeDragger, null, 'the press captures nothing');
}
{
  // HAND MODE OUTSIDE MAP MODE pans the VIEW, not the map: `createDragger` is given the chart's real
  // `inMapMode()`, and the two produce different draggers (`pan` against `map`) from the same press.
  // Every other fixture leaves hand mode off, which makes the map-mode argument unobservable.
  const chart = makeChart({ options: { handMode: true } });
  handlePointerDown(chartPointer({ id: null }), chart);
  assert.strictEqual(chart.fakeDragger.type, 'pan', 'the view pan dragger');

  // In map mode the same press pans the MAP instead.
  const mapped = makeChart({ options: { handMode: true } });
  mapped.mapMode = true;
  handlePointerDown(chartPointer({ id: null }), mapped);
  assert.strictEqual(mapped.fakeDragger.type, 'map');
}
{
  // THE DRAGGER IS BUILT FROM THE RAW POINTER ID, SUFFIX AND ALL — not from the payload's stripped id.
  // The map pan dragger reports the sub-id it was pressed on to the legacy bus, so handing it the
  // stripped id would silently drop that. This is the only place the two ids are distinguishable, and
  // it needs a suffixed press to see it.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } }, options: { handMode: true } });
  chart.mapMode = true;
  handlePointerDown(chartPointer({ id: 'n1\u2704glyph' }), chart);
  assert.deepStrictEqual(chart.legacy[1], ['dragstart', 'hand', 'n1', 4, 7, 'glyph'],
    'the map dragger announces the sub-id it grabbed');
  assert.strictEqual(chart.fakeDragger.type, 'map');
}
{
  // THE SECONDARY BUTTON creates no dragger at all, and no legacy click — a right-press must not
  // begin an interaction.
  const chart = makeChart();
  handlePointerDown(chartPointer({ id: '_widget', button: 2 }), chart);
  assert.deepStrictEqual(callNames(chart), [], 'no dragger machinery touched');
  assert.deepStrictEqual(chart.legacy.map(([name]) => name), ['mousedown', 'suppress']);
}
{
  // A LOCKED chart is notified but creates nothing.
  const chart = makeChart();
  chart.locked = true;
  handlePointerDown(chartPointer({ id: '_widget' }), chart);
  assert.deepStrictEqual(firedNames(chart), ['pointer-down']);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false], ['setFakeDragger', null]]);
}
{
  // THE LOCK IS CHECKED TWICE. A listener on the down event may lock the chart, and without the second
  // check the dragger created a moment earlier would survive the lock.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    chart.locked = true;
  };
  handlePointerDown(chartPointer({ id: '_widget' }), chart);
  assert.deepStrictEqual(callNames(chart), ['stopDrag', 'setFakeDragger'],
    'the dragger is never even built, because the lock is read before creating it');
  assert.strictEqual(chart.fakeDragger, null);
}

// --- pointerHandlers: click -----------------------------------------------------------------------
{
  // A click on a real item: reported, selection updated, overlays told, fake dragger cleared.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  const stubDraggerForClick = stubDragger('node');
  chart.fakeDragger = stubDraggerForClick;
  handleClick(chartPointer({ id: 'n1', x: 2, y: 3 }), chart);

  assert.deepStrictEqual(firedNames(chart), ['click']);
  assert.deepStrictEqual(chart.model.selection.log, [['clear', true], ['add', 'n1']]);
  assert.deepStrictEqual(callNames(chart), ['doclick', 'stopDrag', 'setFakeDragger']);
  // THE FAKE DRAGGER IS ENDED, NOT CANCELLED, and it is named explicitly so the controller knows which
  // of the two it is tearing down. `stopDrag(true, …)` would tell the dragger to roll back.
  assert.deepStrictEqual(chart.calls[1], ['stopDrag', false, stubDraggerForClick],
    'ended cleanly, and the fake dragger is passed by identity');
  assert.strictEqual(chart.fakeDragger, null, 'always cleared, drag or no drag');
  assert.deepStrictEqual(chart.legacy, [], 'a mouse click was already reported on press');
}
{
  // A CLICK AT THE END OF A REAL DRAG IS NOT A CLICK: the handler returns before doing anything.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  chart.activeDragger = stubDragger('node');
  handleClick(chartPointer({ id: 'n1', dragging: { started: true, startX: 0, startY: 0 } }), chart);
  assert.deepStrictEqual(chart.fired, []);
  assert.deepStrictEqual(chart.calls, []);
  assert.deepStrictEqual(chart.model.selection.log, []);
}
{
  // AN ACTIVE DRAGGER THAT NEVER MOVED DOES NOT SUPPRESS THE CLICK. The early exit needs BOTH a
  // dragger and movement — a press captured by an inert or committed dragger that stayed still is
  // still a click, which is the ordinary case for clicking a node. The mid-drag block above has both
  // conditions true at once, so it cannot tell the conjunction from either half alone.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  const fake = stubDragger('resize');
  chart.activeDragger = stubDragger('node');
  chart.fakeDragger = fake;
  handleClick(chartPointer({ id: 'n1', dragging: { started: false, startX: 4, startY: 7 } }), chart);

  assert.deepStrictEqual(firedNames(chart), ['click'], 'reported');
  assert.deepStrictEqual(chart.model.selection.log, [['clear', true], ['add', 'n1']], 'and acted on');
  // THE FAKE DRAGGER IS NOT STOPPED while a real dragger is active: one press must not end two drags.
  // It is still dropped, because the press is over.
  assert.deepStrictEqual(callNames(chart), ['doclick', 'setFakeDragger']);
  assert.deepStrictEqual(fake.log, [], 'untouched');
}
{
  // `overlays.doclick` IS PRIMARY-ONLY. A right-button click on a widget reports and clears, but must
  // not deliver a widget click — a right-click on a slider is a context menu, not a drag of the thumb.
  // The other right-button fixture uses a null id, so the id half of the guard carries it there.
  const chart = makeChart();
  handleClick(chartPointer({ id: '_widget', button: 2, x: 1, y: 2 }), chart);
  assert.deepStrictEqual(callNames(chart), ['setFakeDragger'], 'no doclick for the right button');
}
{
  // A PREVENTED click updates nothing, but still clears the fake dragger — the press is over either
  // way, and a lingering fake dragger would capture the next gesture.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  chart.fakeDragger = stubDragger('node');
  chart.events.fire = (name, event) => { chart.fired.push([name, event]); event.preventDefault(); };
  handleClick(chartPointer({ id: 'n1' }), chart);
  assert.deepStrictEqual(chart.model.selection.log, []);
  assert.deepStrictEqual(callNames(chart), ['stopDrag', 'setFakeDragger']);
}
{
  // A NON-PRIMARY pointer (the second finger of a two-finger tap) does not touch the selection.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleClick(chartPointer({ id: 'n1', isPrimary: false }), chart);
  assert.deepStrictEqual(chart.model.selection.log, []);
}
{
  // AN ID THAT RESOLVES TO NO ITEM leaves the selection completely alone; only `overlays.doclick` is
  // told. The guard is `if (item || !payload.id)`, so a widget id (truthy, but no item) satisfies
  // neither arm.
  //
  // DOC MISMATCH IN src/, pinned to the code rather than to the prose: `handleClick`'s comment claims
  // "an id that resolves to no item still updates the selection, which is how clicking a widget that
  // is not a model item clears the selection rather than being ignored". The code does the opposite,
  // and the behaviour asserted here is the code's. Only a NULL id clears — see the next block.
  const chart = makeChart({ selection: makeSelection(['n1']) });
  handleClick(chartPointer({ id: '_widget', x: 1, y: 2 }), chart);
  assert.deepStrictEqual(chart.model.selection.log, [], 'untouched');
  assert.deepStrictEqual(chart.calls[0], ['doclick', '_widget', 1, 2]);
}
{
  // Clicking empty space clears the selection.
  const chart = makeChart({ selection: makeSelection(['n1']) });
  handleClick(chartPointer({ id: null }), chart);
  assert.deepStrictEqual(chart.model.selection.log, [['clear', undefined]]);
  assert.deepStrictEqual(callNames(chart), ['setFakeDragger'], 'no overlay click without an id');
}
{
  // `overlays.doclick` IS GIVEN THE RAW POINTER ID, SUFFIX AND ALL, while the selection is updated
  // from the payload's stripped id. The overlays own widgets addressed by sub-id, so handing them the
  // stripped id would deliver every click to the widget's body. Only a suffixed click distinguishes
  // the two ids, and every other click fixture presses on a plain one.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleClick(chartPointer({ id: 'n1\u2704t', x: 1, y: 2 }), chart);
  assert.deepStrictEqual(chart.calls[0], ['doclick', 'n1\u2704t', 1, 2], 'the raw id');
  assert.deepStrictEqual(chart.model.selection.log, [['clear', true], ['add', 'n1']],
    'while the selection gets the stripped one');
}
{
  // Non-mouse input gets its legacy click HERE, since there was no press-time click.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleClick(chartPointer({ id: 'n1', pointerType: 'touch', x: 5, y: 6 }), chart);
  assert.deepStrictEqual(chart.legacy, [['click', 'n1', 5, 6, 0, null]]);
}
{
  // The fake dragger is only STOPPED for a genuine primary press. A right-button click clears the
  // reference without stopping it, and an invalid press (no pointerdown behind it) does the same.
  const rightClick = makeChart();
  rightClick.fakeDragger = stubDragger('node');
  handleClick(chartPointer({ id: null, button: 2 }), rightClick);
  assert.deepStrictEqual(callNames(rightClick), ['setFakeDragger'], 'not stopped');

  const invalid = makeChart();
  invalid.fakeDragger = stubDragger('node');
  handleClick(chartPointer({ id: null, validDownEvent: false }), invalid);
  assert.deepStrictEqual(callNames(invalid), ['setFakeDragger']);
}

// --- pointerHandlers: context menu ----------------------------------------------------------------
{
  // Returns whether a listener prevented the default — which is what `wireInputHandlers` threads into
  // `pressWasValid` to suppress the synthetic click that follows a right-click.
  const chart = makeChart();
  chart.fakeDragger = stubDragger('node');
  const prevented = handleContextMenu(chartPointer({ id: 'n1', x: 1, y: 2 }), chart);

  assert.strictEqual(prevented, false);
  assert.deepStrictEqual(firedNames(chart), ['context-menu']);
  assert.deepStrictEqual(chart.legacy, [['contextmenu', 'n1', 1, 2, null]]);
  // CORRUPTION FIXED (GAPS §2): the artifact called `stopDrag(null, [])` here. The fake dragger is
  // stopped and then cleared, exactly as the sibling handlers do.
  assert.deepStrictEqual(callNames(chart), ['stopDrag', 'setFakeDragger']);
  assert.deepStrictEqual(chart.calls[0], ['stopDrag', false, chart.calls[0][2]]);
  assert.strictEqual(chart.fakeDragger, null);
}
{
  const chart = makeChart();
  chart.events.fire = (name, event) => { chart.fired.push([name, event]); event.preventDefault(); };
  assert.strictEqual(handleContextMenu(chartPointer(), chart), true, 'a listener can veto the click');
}
{
  // Degenerate: no fake dragger to clean up. Everything else still happens.
  const chart = makeChart();
  handleContextMenu(chartPointer({ id: null }), chart);
  assert.deepStrictEqual(callNames(chart), ['setFakeDragger']);
}
{
  // AN INVALID PRESS LEAVES THE FAKE DRAGGER ALONE HERE TOO. A context menu raised without a genuine
  // `pointerdown` behind it (a long-touch replay, or a synthesised menu key) drops the reference but
  // does not stop the dragger — the same rule `handleClick` follows, and the two are easy to let drift
  // apart because only `handleClick` had it pinned.
  const invalid = makeChart();
  const fake = stubDragger('node');
  invalid.fakeDragger = fake;
  handleContextMenu(chartPointer({ id: null, validDownEvent: false }), invalid);
  assert.deepStrictEqual(callNames(invalid), ['setFakeDragger'], 'not stopped');
  assert.deepStrictEqual(fake.log, []);
  assert.strictEqual(invalid.fakeDragger, null, 'but still dropped');
}

// --- pointerHandlers: double click ----------------------------------------------------------------
{
  // Empty space zooms in. The `true` argument marks it as an animated, user-initiated zoom.
  const chart = makeChart();
  handleDoubleClick(chartPointer({ id: null, x: 1, y: 2 }), chart);
  assert.deepStrictEqual(chart.legacy, [['dblclick', null, 1, 2, null]]);
  assert.deepStrictEqual(firedNames(chart), ['double-click']);
  assert.deepStrictEqual(chart.calls, [['zoomIn', true]]);
}
{
  // An item is handed to the combo controller instead.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleDoubleClick(chartPointer({ id: 'n1' }), chart);
  assert.deepStrictEqual(chart.calls, [['combo.dblclick', 'n1']]);
}
{
  // An id with no item does neither: no zoom (there was an id) and no combo (there is no item).
  const chart = makeChart();
  handleDoubleClick(chartPointer({ id: '_widget' }), chart);
  assert.deepStrictEqual(chart.calls, []);
}
{
  // BOTH BUSES CAN VETO, and the legacy one is consulted FIRST — its refusal is combined with
  // `defaultPrevented`, so either suppresses the default.
  const legacyRefused = makeChart({ refusals: { dblclick: true } });
  handleDoubleClick(chartPointer({ id: null }), legacyRefused);
  assert.deepStrictEqual(firedNames(legacyRefused), ['double-click'], 'still reported');
  assert.deepStrictEqual(legacyRefused.calls, [], 'but no zoom');

  const modernPrevented = makeChart();
  modernPrevented.events.fire = (name, event) => {
    modernPrevented.fired.push([name, event]);
    event.preventDefault();
  };
  handleDoubleClick(chartPointer({ id: null }), modernPrevented);
  assert.deepStrictEqual(modernPrevented.calls, []);
}
{
  // A non-primary button neither notifies the legacy bus nor acts, but the modern event still fires.
  const chart = makeChart();
  handleDoubleClick(chartPointer({ id: null, button: 2 }), chart);
  assert.deepStrictEqual(chart.legacy, [], 'no legacy dblclick for the right button');
  assert.deepStrictEqual(firedNames(chart), ['double-click']);
  assert.deepStrictEqual(chart.calls, []);

  // AND "PRIMARY" MEANS BUTTON 0, NOT "ANYTHING BUT THE RIGHT BUTTON". The middle button is the case
  // that tells those apart — with a `!== SECONDARY_BUTTON` test a middle-button double-click would zoom
  // and would reach the legacy bus. The right-button fixture above cannot show the difference, because
  // it fails both readings.
  const middle = makeChart();
  handleDoubleClick(chartPointer({ id: null, button: 1 }), middle);
  assert.deepStrictEqual(middle.legacy, [], 'the middle button is not primary either');
  assert.deepStrictEqual(firedNames(middle), ['double-click']);
  assert.deepStrictEqual(middle.calls, [], 'and it does not zoom');
}
{
  // Mid-drag, a double click is discarded entirely.
  const chart = makeChart();
  chart.activeDragger = stubDragger('node');
  handleDoubleClick(chartPointer({ id: null, dragging: { started: true } }), chart);
  assert.deepStrictEqual(chart.fired, []);
  assert.deepStrictEqual(chart.legacy, []);
}
{
  // BUT A STATIONARY DRAGGER DOES NOT SUPPRESS IT: the exit needs a dragger AND movement. Double
  // clicking a node whose press was captured by a dragger that never moved is the ordinary case, and
  // the mid-drag fixture above has both conditions true so it cannot distinguish them.
  const chart = makeChart();
  chart.activeDragger = stubDragger('node');
  handleDoubleClick(chartPointer({ id: null, dragging: { started: false } }), chart);
  assert.deepStrictEqual(firedNames(chart), ['double-click']);
  assert.deepStrictEqual(chart.calls, [['zoomIn', true]], 'and it zooms as usual');
}
{
  // THE LEGACY BUS IS CONSULTED BEFORE THE MODERN EVENT IS FIRED. The order matters to listeners: a
  // legacy handler runs while `defaultPrevented` is still unset and can veto before anyone else sees
  // the event. Asserted by recording what had been fired at the moment the legacy trigger ran, which is
  // the only way to see ordering ACROSS the two buses.
  const chart = makeChart();
  const firedWhenLegacyRan = [];
  const record = chart.legacyEvents.trigger;
  chart.legacyEvents.trigger = (name, ...args) => {
    firedWhenLegacyRan.push([name, firedNames(chart).slice()]);
    return record(name, ...args);
  };
  handleDoubleClick(chartPointer({ id: null }), chart);
  assert.deepStrictEqual(firedWhenLegacyRan, [['dblclick', []]],
    'nothing had been fired on the modern bus yet');
  assert.deepStrictEqual(firedNames(chart), ['double-click']);
}

// --- pointerHandlers: pointer up, gestures --------------------------------------------------------
{
  // The final position is recorded on the active dragger BEFORE it is stopped, so `drag-end` reports
  // where the pointer actually ended rather than the last move.
  const chart = makeChart();
  const dragger = stubDragger('node');
  chart.activeDragger = dragger;
  const pointer = chartPointer({ x: 42 });
  handlePointerUp(pointer, chart);
  assert.deepStrictEqual(dragger.log, [['setLastProps', pointer]]);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false]], 'ended, not cancelled');

  // THE ORDER IS LOAD-BEARING, and invisible unless both are recorded on the same log: `stopDrag` fires
  // `drag-end` from the dragger's last props, so recording the release afterwards would report the
  // previous move's position to every listener.
  const ordered = makeChart();
  const second = stubDragger('node');
  ordered.activeDragger = second;
  ordered.interactionsController.stopDrag = (...args) => second.log.push(['stopDrag', ...args]);
  const release = chartPointer({ x: 99 });
  handlePointerUp(release, ordered);
  assert.deepStrictEqual(second.log, [['setLastProps', release], ['stopDrag', false]],
    'recorded, then stopped');
}
{
  // Degenerate: a release with no drag in progress still asks the controller to stop, which is a
  // no-op there. Nothing is fired.
  const chart = makeChart();
  handlePointerUp(chartPointer(), chart);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false]]);
  assert.deepStrictEqual(chart.fired, []);
}
{
  // A gesture with no gesture data does nothing at all — this is the single-pointer case.
  const chart = makeChart();
  applyGesture(chartPointer(), chart, 1);
  assert.deepStrictEqual(chart.calls, []);
}
{
  // EXACTLY TWO POINTERS zoom. The scale is relative to the gesture's start, hence the multiply by
  // the zoom captured at `gesturestart`, and it is applied about the gesture centre so the content
  // under the fingers stays put. The pan is applied regardless.
  const chart = makeChart();
  const pointer = chartPointer({
    gesture: { scale: 1.5, dx: 4, dy: -3, centreX: 10, centreY: 20 },
    pointers: [{ id: 1 }, { id: 2 }],
  });
  applyGesture(pointer, chart, 2);
  assert.deepStrictEqual(chart.calls, [
    ['zoomToPosition', 3, 10, 20],
    ['panBy', 4, -3, false],
    ['render', 0],
  ]);
}
{
  // THREE fingers pan but do not zoom: a three-finger gesture reports a scale, but treating it as a
  // pinch would fight the pan.
  const chart = makeChart();
  applyGesture(chartPointer({
    gesture: { scale: 1.5, dx: 4, dy: -3, centreX: 10, centreY: 20 },
    pointers: [{ id: 1 }, { id: 2 }, { id: 3 }],
  }), chart, 2);
  assert.deepStrictEqual(callNames(chart), ['panBy', 'render']);
}
{
  // A finishing gesture ends any drag and reports the zoom it is leaving, which the next
  // `gesturechange` multiplies against.
  const chart = makeChart();
  assert.strictEqual(stopDragAndReadZoom(chartPointer(), chart), 3);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false]]);
}
{
  // Re-exported from `eventPayloads` so keyboard handling can share the payload builder. Same
  // getter-only `defaultPrevented` convention.
  const event = createKeyEvent({ keyCode: 65, modifierKeys: { shift: true } });
  assert.strictEqual(event.keyCode, 65);
  assert.strictEqual(event.defaultPrevented, false);
  event.preventDefault();
  assert.strictEqual(event.defaultPrevented, true);
}

// --- pointerHandlers: drag start ------------------------------------------------------------------
{
  // The ordinary path for a widget: the dragger kind is asked of the overlays, a PROVISIONAL dragger
  // is built purely to enumerate the drag ids (with legacy events suppressed, or that enumeration
  // would fire spurious legacy triggers), `drag-start` is fired, then the real dragger is committed
  // and `handleDragMove` runs once so the drag applies immediately.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  const pointer = chartPointer({ id: '_widget' });
  handleDragStart(pointer, chart);

  const payload = chart.fired[0][1];
  assert.deepStrictEqual(firedNames(chart), ['drag-start', 'drag-move']);
  assert.strictEqual(payload.type, null, 'the overlays claimed no kind for this id');
  assert.deepStrictEqual(payload.dragIds, [], 'no provisional dragger, so no ids');
  assert.strictEqual(typeof payload.setDragOptions, 'function', 'listeners can redirect the drag');
  assert.deepStrictEqual(chart.legacy, [
    ['suppress', true], ['suppress', false], ['suppress', true], ['suppress', false],
  ], 'both dragger constructions are suppressed, and suppression is always lifted');
  assert.strictEqual(chart.activeDragger.type, 'widget');
  assert.deepStrictEqual(chart.calls.filter(([name]) => name === 'updateCursor').length, 2,
    'once on commit, once from the drag move');
}
{
  // WITH NOTHING TO DRAG the press is still captured by an inert dragger, so it does not fall through
  // to whatever is underneath.
  const chart = makeChart();
  handleDragStart(chartPointer({ id: '_widget' }), chart);
  assert.strictEqual(chart.activeDragger.type, null, 'the inert dragger');
  assert.deepStrictEqual(chart.activeDragger.getDragIds(), []);
}
{
  // THREE EARLY EXITS. An item mid-transfer between charts, more than one pointer down, and a
  // create-link drag already active — each returns before anything is fired.
  const transferring = makeChart({ transferring: true });
  handleDragStart(chartPointer({ id: 'n1' }), transferring);
  assert.deepStrictEqual(transferring.fired, []);

  const multiTouch = makeChart();
  handleDragStart(chartPointer({ id: 'n1', pointers: [{ id: 1 }, { id: 2 }] }), multiTouch);
  assert.deepStrictEqual(multiTouch.fired, []);

  const creatingLink = makeChart();
  creatingLink.activeDragger = stubDragger('create-link');
  handleDragStart(chartPointer({ id: '_widget' }), creatingLink);
  assert.deepStrictEqual(creatingLink.fired, [], 'checked before listeners run');
}
{
  // A LISTENER THAT STARTS A CREATE-LINK DRAG: the same condition is re-checked after `drag-start`,
  // and the movement is still forwarded so the new drag is not left one frame behind. This is the
  // reason the two identical-looking checks are both there.
  const chart = makeChart();
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'drag-start') chart.activeDragger = stubDragger('create-link');
  };
  handleDragStart(chartPointer({ id: '_widget' }), chart);
  assert.deepStrictEqual(firedNames(chart), ['drag-start', 'drag-move']);
  assert.deepStrictEqual(callNames(chart).filter(n => n === 'setActiveDragger'), [],
    'the listener\'s dragger is left in place, not replaced');
}
{
  // A LISTENER PREVENTING the default suppresses the dragger the chart would have built; the press is
  // still captured by the inert dragger.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  chart.fakeDragger = stubDragger('node');
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'drag-start') event.preventDefault();
  };
  handleDragStart(chartPointer({ id: null }), chart);
  assert.strictEqual(chart.activeDragger.type, null, 'inert, because nothing else was allowed');
}
{
  // `setDragOptions` only recognises three types; anything else is merged as options but requests no
  // dragger, leaving the normal decision to stand.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'drag-start') event.setDragOptions({ type: 'nonsense', horizontalMovement: false });
  };
  handleDragStart(chartPointer({ id: '_widget' }), chart);
  assert.strictEqual(chart.activeDragger.type, 'widget', 'the overlays\' dragger still won');
}

{
  // ONE POINTER DOWN IS NOT "MORE THAN ONE". The multi-pointer exit is `> 1`, and every other fixture
  // here reports an EMPTY pointer list, which passes both `> 1` and `>= 1` — so the boundary is
  // unpinned by them. A single-pointer drag is the ordinary mouse case.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  handleDragStart(chartPointer({ id: '_widget', pointers: [{ id: 1 }] }), chart);
  assert.deepStrictEqual(firedNames(chart), ['drag-start', 'drag-move'], 'one pointer still drags');
}
{
  // THE TRANSFER CHECK IS MADE AGAINST THE STRIPPED ITEM ID. A drag started on a node's label carries a
  // suffixed id, which names no item — so asking `isTransferring` about the raw id would always answer
  // no and a mid-transfer item could be dragged in two charts at once. The mock's `isTransferring`
  // ignores its argument, so the argument has to be recorded explicitly to see this.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' }, _widget: null } });
  const asked = [];
  chart.model.isTransferring = (id) => { asked.push(id); return false; };
  handleDragStart(chartPointer({ id: 'n1\u2704t', isPrimary: false }), chart);
  assert.deepStrictEqual(asked, ['n1'], 'the item id, not the sub-id-qualified one');
}
{
  // A LISTENER REDIRECTING THE DRAG. `setDragOptions` recognises exactly three types, and each builds a
  // different dragger — the block above only checks that an UNRECOGNISED type is ignored, which any
  // subset of the three would also satisfy. `isPrimary: false` is used throughout this group so the
  // forwarded `handleDragMove` returns immediately and the dragger under test is observed as committed
  // rather than as moved.
  const request = (type, over = {}) => {
    const chart = makeChart({
      items: { n1: { id: 'n1', type: 'node', x: 1, y: 2 }, n2: { id: 'n2', type: 'node', x: 3, y: 4 } },
      ...over,
    });
    chart.events.fire = (name, event) => {
      chart.fired.push([name, event]);
      if (name === 'drag-start') event.setDragOptions({ type, ...(over.dragOptions || {}) });
    };
    handleDragStart(chartPointer({ id: over.id ?? null, isPrimary: false }), chart);
    return chart;
  };

  assert.strictEqual(request('marquee').activeDragger.type, 'marquee');
  assert.strictEqual(request('pan').activeDragger.type, 'pan');
  assert.strictEqual(request('node', { id: 'n1' }).activeDragger.type, 'node');
}
{
  // AN UNRECOGNISED TYPE IS NOT RECORDED AS A REQUEST AT ALL, which is stronger than "it builds no
  // dragger". The widget fixture above cannot tell those apart: there the overlays supply a dragger
  // either way. Here the press is on empty space with a fake dragger behind it, so the two readings
  // diverge — the chart's own decision still stands and builds a marquee, whereas treating `nonsense`
  // as a request would send it to `draggerForRequestedType`, get null, and capture the press inertly.
  const chart = makeChart();
  chart.fakeDragger = stubDragger('node');
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'drag-start') event.setDragOptions({ type: 'nonsense' });
  };
  handleDragStart(chartPointer({ id: null, isPrimary: false }), chart);
  assert.strictEqual(chart.activeDragger.type, 'marquee', 'the normal decision was left to stand');
}
{
  // AND THE LISTENER'S OPTIONS REACH THE DRAGGER, merged OVER the defaults rather than under them.
  // `nodeMoveDragger` exposes the merged object as its `direction`, so both halves are visible: the
  // one field the listener set survives, and the three it did not are filled from
  // `defaultDragOptions()`. With the `applyDefaults` arguments the other way round the defaults would
  // win and `horizontalMovement` would come back true — a listener asking for a vertical-only drag
  // would silently get a free one.
  const chart = makeChart({
    items: { n1: { id: 'n1', type: 'node', x: 1, y: 2 }, n2: { id: 'n2', type: 'node', x: 3, y: 4 } },
  });
  chart.events.fire = (name, event) => {
    chart.fired.push([name, event]);
    if (name === 'drag-start') {
      event.setDragOptions({ type: 'node', horizontalMovement: false, alsoDrag: ['n2'] });
    }
  };
  handleDragStart(chartPointer({ id: 'n1', isPrimary: false }), chart);

  assert.deepStrictEqual(chart.activeDragger.direction, {
    type: 'node', horizontalMovement: false, alsoDrag: ['n2'], dragCombos: true, verticalMovement: true,
  }, 'the listener overrides, the defaults fill the rest');
  assert.deepStrictEqual(chart.activeDragger.getDragIds().sort(), ['n1', 'n2'],
    'and `alsoDrag` really widened the gesture');
}
{
  // THE LEGACY DRAG REQUEST PATH, which nothing above reaches: with no type requested and the default
  // not prevented, the fake dragger created on press is asked for an older-style request, and its
  // fields are translated one for one into drag options —
  //   `add` -> alsoDrag,  `combos` -> dragCombos,  `x` -> horizontalMovement,  `y` -> verticalMovement
  // with `true` for anything the request omits. Four DIFFERENT values are used so no two can be
  // swapped without showing: x is false, y is left out (so it defaults true), combos is left out, and
  // `add` names a second node.
  const chart = makeChart({
    items: { n1: { id: 'n1', type: 'node', x: 1, y: 2 }, n2: { id: 'n2', type: 'node', x: 3, y: 4 } },
  });
  chart.fakeDragger = {
    ...stubDragger('node'),
    getLegacyDragStartRequest: () => ({ x: false, add: ['n2'] }),
  };
  handleDragStart(chartPointer({ id: 'n1', isPrimary: false }), chart);

  assert.deepStrictEqual(chart.activeDragger.direction, {
    alsoDrag: ['n2'], dragCombos: true, horizontalMovement: false, verticalMovement: true,
  }, 'x maps to horizontal, the omitted fields default to true');
  assert.deepStrictEqual(chart.activeDragger.getDragIds().sort(), ['n1', 'n2']);
}
{
  // `payload.type` IS RESOLVED FROM THE ITEM UNDER THE STRIPPED ID, and it is what listeners read to
  // know what kind of drag they are being offered. Every fixture above presses on a widget, where the
  // answer is null however it is computed. A press on a node's label carries a suffixed id: looking the
  // item up by the raw id would find nothing and report the overlays' answer instead of `node`.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  handleDragStart(chartPointer({ id: 'n1\u2704t', isPrimary: false }), chart);
  assert.strictEqual(chart.fired[0][1].type, 'node');

  // AND MAP MODE IS PASSED THROUGH, not assumed off: in map mode with hand mode on, the same press is a
  // map pan instead. This is the only argument of `chooseDraggerKind` a fixture can get wrong silently.
  const mapped = makeChart({
    items: { n1: { id: 'n1', type: 'node' } }, options: { handMode: true },
  });
  mapped.mapMode = true;
  handleDragStart(chartPointer({ id: 'n1', isPrimary: false }), mapped);
  assert.strictEqual(mapped.fired[0][1].type, 'map');
}
{
  // THE COMMIT CURSOR IS ASKED FOR AT THE PRESS POINT, x THEN y. The widget block above only counts the
  // `updateCursor` calls, which cannot see the arguments — and (4, 7) is asymmetric, so a swap shows.
  const chart = makeChart({ overlayDragger: stubDragger('widget') });
  handleDragStart(chartPointer({ id: '_widget', isPrimary: false }), chart);
  const cursors = chart.calls.filter(([name]) => name === 'updateCursor');
  assert.deepStrictEqual(cursors, [['updateCursor', 'cursor@4,7']], 'x first, then y');
}
{
  // SUPPRESSION IS LIFTED BEFORE THE FIRST MOVE IS FORWARDED, so legacy listeners hear that move. The
  // ordering is invisible unless something inside the move touches the legacy bus, which no fixture
  // dragger does — so this one announces itself from `dragMove`. Forwarding the move first would
  // silently swallow the opening frame of every drag on the legacy API.
  const chart = makeChart();
  const probe = { ...stubDragger('widget'), dragMove: () => chart.legacyEvents.trigger('probe') };
  chart.overlays.createDragger = () => probe;
  handleDragStart(chartPointer({ id: '_widget' }), chart);
  const tail = chart.legacy.slice(-2);
  assert.deepStrictEqual(tail, [['suppress', false], ['probe']],
    'suppression off, then the move');
}

// --- pointerHandlers: draggerForRequestedType -----------------------------------------------------
{
  // Only three types can be requested; anything else is null.
  const chart = makeChart();
  assert.strictEqual(draggerForRequestedType('resize', {}, chart, chartPointer()), null);
  assert.strictEqual(draggerForRequestedType(undefined, {}, chart, chartPointer()), null);
}
{
  // A requested marquee builds the real marquee dragger, which announces itself to the legacy bus as
  // the `area` gesture and returns null if a legacy handler vetoes it.
  const vetoed = makeChart({ refusals: { dragstart: true } });
  assert.strictEqual(draggerForRequestedType('marquee', {}, vetoed, chartPointer()), null);
  assert.deepStrictEqual(vetoed.legacy, [['dragstart', 'area', null, 4, 7, null]]);

  const allowed = makeChart();
  const dragger = draggerForRequestedType('marquee', {}, allowed, chartPointer());
  assert.strictEqual(dragger.type, 'marquee');
}
{
  // A requested pan builds the view pan dragger. Its legacy refusal rule is INVERTED relative to the
  // others: anything that is not a plain object refuses, and the refusal callback fires.
  const vetoed = makeChart({ refusals: { dragstart: true } });
  assert.strictEqual(draggerForRequestedType('pan', {}, vetoed, chartPointer()), null);
  // The legacy gesture name for a view pan is `hand`, not `pan` — the older API's vocabulary.
  assert.deepStrictEqual(vetoed.legacy, [['dragstart', 'hand', null, 4, 7, null]]);
  assert.deepStrictEqual(vetoed.model.selection.log, [['clear', undefined]],
    'the refusal callback is `selection.clear`, undoing what was done in anticipation of a pan');
}
{
  // `dragOptions.type === 'node'` takes priority over the `type` argument entirely, which is what lets
  // a listener redirect a drag onto a DIFFERENT node than the one under the pointer. Here the legacy
  // bus refuses with exactly `true`, which is the node dragger's veto.
  const chart = makeChart({ refusals: { dragstart: true } });
  assert.strictEqual(
    draggerForRequestedType('marquee', { type: 'node' }, chart, chartPointer({ id: 'n1' })), null,
  );
  assert.deepStrictEqual(chart.legacy, [['dragstart', 'move', null, 4, 7, null]],
    'the node dragger ran, not the marquee one');
}

// --- inputWiring: wireInputHandlers ----------------------------------------------------------------
/** An event source recording one handler per type, and able to replay them. */
const makeSource = () => {
  const handlers = new Map();
  const order = [];
  return {
    handlers,
    order,
    on(type, handler) {
      order.push(type);
      handlers.set(type, handler);
    },
    send(type, payload) {
      handlers.get(type)(payload);
    },
  };
};

const WIRED_TYPES = [
  'pointerdown', 'contextmenu', 'pointerup', 'pointermove', 'pointercancel', 'click', 'doubleclick',
  'dragstart', 'dragmove', 'dragend', 'wheel', 'keydown', 'keyup', 'gesturestart', 'gesturechange',
  'gestureend',
];

{
  const source = makeSource();
  wireInputHandlers(source, makeChart());
  assert.deepStrictEqual(source.order, WIRED_TYPES, 'the whole input surface, in order');
  assert.strictEqual(source.handlers.size, WIRED_TYPES.length, 'one handler each, no duplicates');
  // `gestureend` is deliberately an empty handler: kept as found, it makes the set of handled
  // gestures explicit and removing it would change nothing but the reader's expectations.
  assert.strictEqual(source.send('gestureend', chartPointer()), undefined);
}
{
  // EVERY TYPE IS WIRED TO ITS OWN HANDLER. The order assertion above only pins the NAMES the source
  // was asked for; it says nothing about which function each one ended up calling, and the handlers
  // have interchangeable signatures — `pointerdown` could be wired to the pointer-up reporter, or
  // `doubleclick` to `handleClick`, without the registration order changing at all. Each case below is
  // chosen so the wrong handler leaves a different trace.
  const wired = (type, payload, over = {}) => {
    const chart = makeChart(over);
    const source = makeSource();
    wireInputHandlers(source, chart);
    if (over.activeDragger) chart.activeDragger = over.activeDragger;
    source.send(type, payload);
    return chart;
  };

  assert.deepStrictEqual(firedNames(wired('pointerdown', chartPointer({ id: null }))), ['pointer-down']);
  assert.deepStrictEqual(firedNames(wired('pointerup', chartPointer({ id: null }))), ['pointer-up']);
  // The raw move handler records the movement and fires NOTHING; `handleHoverMove` would fire
  // `pointer-move` and touch the cursor.
  const moved = wired('pointermove', chartPointer({ id: null, down: true }));
  assert.deepStrictEqual(firedNames(moved), []);
  assert.deepStrictEqual(callNames(moved), ['setPointerMoved']);
  assert.deepStrictEqual(firedNames(wired('doubleclick', chartPointer({ id: null }))), ['double-click']);
  assert.deepStrictEqual(firedNames(wired('dragstart', chartPointer({ id: null }))), ['drag-start', 'drag-move']);
  // `dragmove` forwards to the drag machinery, which needs an active dragger to have anything to move.
  assert.deepStrictEqual(
    firedNames(wired('dragmove', chartPointer({ id: null }), { activeDragger: stubDragger('node') })),
    ['drag-move'],
  );
  // `dragend` is the pointer-up handler: it records the final position on the dragger and stops it,
  // without firing anything. `handleDragMove` in its place would report another move instead.
  const ended = wired('dragend', chartPointer({ id: null, x: 42 }), { activeDragger: stubDragger('node') });
  assert.deepStrictEqual(firedNames(ended), []);
  assert.deepStrictEqual(callNames(ended), ['stopDrag']);
  // `gestureend` really is inert: nothing fired, nothing done, nothing on the legacy bus.
  const inert = wired('gestureend', chartPointer({ id: null }));
  assert.deepStrictEqual([inert.fired, inert.calls, inert.legacy], [[], [], []]);
}
{
  // `pressWasValid` STARTS TRUE, so a click that arrives with no press behind it — a synthetic click, or
  // one delivered after a re-wire — is acted on rather than silently swallowed. And the click handler
  // does NOT consume the flag: two clicks in a row both go through. Both are invisible in the
  // context-menu block below, which always sets the flag explicitly before reading it.
  const chart = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  const source = makeSource();
  wireInputHandlers(source, chart);
  source.send('click', chartPointer({ id: 'n1' }));
  source.send('click', chartPointer({ id: 'n1' }));
  assert.deepStrictEqual(firedNames(chart), ['click', 'click'], 'valid from the start, and stays valid');
}
{
  // THE LOCK GATE: a locked chart receives every event and acts on none of them. That is simpler and
  // safer than detaching and reattaching listeners.
  const chart = makeChart();
  const source = makeSource();
  wireInputHandlers(source, chart);
  chart.locked = true;

  source.send('pointerdown', chartPointer({ id: 'n1' }));
  source.send('pointerup', chartPointer({ id: 'n1' }));
  source.send('pointermove', chartPointer({ id: 'n1' }));
  source.send('click', chartPointer({ id: 'n1' }));
  source.send('doubleclick', chartPointer({ id: null }));
  source.send('dragstart', chartPointer({ id: 'n1' }));
  source.send('dragmove', chartPointer({ id: 'n1' }));
  source.send('dragend', chartPointer({ id: 'n1' }));
  source.send('wheel', chartWheel());
  source.send('keydown', { keyCode: 46, modifierKeys: {}, keyboardEvent: domPointer() });
  source.send('keyup', { keyCode: 46, modifierKeys: {}, keyboardEvent: domPointer() });
  source.send('gesturechange', chartPointer({ gesture: { scale: 2 }, pointers: [1, 2] }));

  assert.deepStrictEqual(chart.fired, [], 'nothing reported');
  assert.deepStrictEqual(chart.calls, [], 'nothing done');
  assert.deepStrictEqual(chart.legacy, [], 'not even the legacy bus');
}
{
  // TWO DELIBERATE HOLES IN THE GATE.
  //
  // `pointercancel` must always tear down its drag, or a chart locked mid-drag would be stuck with one
  // running. `gesturestart` must always capture the starting zoom, or a later unlock mid-gesture would
  // scale against nothing.
  const chart = makeChart();
  const source = makeSource();
  wireInputHandlers(source, chart);
  chart.locked = true;

  source.send('pointercancel', chartPointer());
  assert.deepStrictEqual(chart.calls, [['stopDrag', false]], 'cancel still cleans up');

  source.send('gesturestart', chartPointer());
  assert.deepStrictEqual(chart.calls, [['stopDrag', false], ['stopDrag', false]],
    'gesturestart runs too, ending any drag and reading the zoom');
}
{
  // `gestureStartZoom` IS THREADED from `gesturestart` into every following `gesturechange`, because
  // each change reports scale relative to the gesture's START rather than to the previous frame. The
  // view here reports zoom 3, and a change with scale 2 must therefore zoom to 6.
  const chart = makeChart();
  const source = makeSource();
  wireInputHandlers(source, chart);

  source.send('gesturestart', chartPointer());
  source.send('gesturechange', chartPointer({
    gesture: { scale: 2, dx: 0, dy: 0, centreX: 1, centreY: 2 },
    pointers: [{ id: 1 }, { id: 2 }],
  }));
  assert.deepStrictEqual(chart.calls.filter(([name]) => name === 'zoomToPosition'),
    [['zoomToPosition', 6, 1, 2]], '3 (start) x 2 (relative scale)');
}
{
  // A `gesturechange` with no preceding `gesturestart` multiplies by `undefined`, giving NaN. Pinned
  // as an observed consequence of threading the zoom through a closure variable: the pointer layer
  // always sends a start first, so this shape does not arise in practice.
  const chart = makeChart();
  const source = makeSource();
  wireInputHandlers(source, chart);
  source.send('gesturechange', chartPointer({
    gesture: { scale: 2, dx: 0, dy: 0, centreX: 1, centreY: 2 },
    pointers: [{ id: 1 }, { id: 2 }],
  }));
  assert.ok(Number.isNaN(chart.calls[0][1]), 'scale x undefined');
}
{
  // `pressWasValid` IS THREADED from `contextmenu` into `click`, and its polarity is the ARTIFACT's.
  // This pins FAITHFUL CODE, not a code defect — the defect was in the reconstruction's doc comment,
  // which has since been corrected (see `wireInputHandlers`).
  //
  // The assignment is `pressWasValid = handleContextMenu(pointer, chart)`, and `handleContextMenu`
  // returns `payload.defaultPrevented`. So a context menu a listener CONSUMED sets the flag TRUE (the
  // synthetic click goes through) and an unconsumed one sets it FALSE (the click is swallowed). That
  // matches the artifact exactly: `Ox` at 14526 is `r = bx(t, e)`, `bx` at 14320 ends
  // `return l.defaultPrevented`, and the click gate at 14538 is `r && yx(t, e)`. An earlier version of
  // this very comment called that "inverted relative to the documented intent" and "pinned, not fixed",
  // as though the code were wrong — the mistake was reading the stale doc comment as the specification.
  // Nothing here should be "fixed": both branches are asserted below so the artifact's behaviour is
  // unambiguous, and a change to either would be a change to the library's behaviour.
  const consumed = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  consumed.events.fire = (name, event) => {
    consumed.fired.push([name, event]);
    if (name === 'context-menu') event.preventDefault();
  };
  const consumedSource = makeSource();
  wireInputHandlers(consumedSource, consumed);
  consumedSource.send('contextmenu', chartPointer({ id: 'n1' }));
  consumedSource.send('click', chartPointer({ id: 'n1' }));
  assert.deepStrictEqual(firedNames(consumed), ['context-menu', 'click'],
    'a CONSUMED context menu lets the following click through');

  const ignored = makeChart({ items: { n1: { id: 'n1', type: 'node' } } });
  const ignoredSource = makeSource();
  wireInputHandlers(ignoredSource, ignored);
  ignoredSource.send('contextmenu', chartPointer({ id: 'n1' }));
  ignoredSource.send('click', chartPointer({ id: 'n1' }));
  assert.deepStrictEqual(firedNames(ignored), ['context-menu'],
    'an IGNORED context menu swallows it');
  assert.deepStrictEqual(ignored.model.selection.log, [], 'and changes no selection');

  // Either way, the next genuine press resets the flag to true, so a click is never permanently lost.
  ignoredSource.send('pointerdown', chartPointer({ id: 'n1' }));
  ignoredSource.send('click', chartPointer({ id: 'n1' }));
  assert.ok(firedNames(ignored).includes('click'), 'a fresh press revalidates the click');
}
{
  // Degenerate: TEARDOWN BEFORE ANY EVENT. There is nothing to tear down — `wireInputHandlers` returns
  // no handle and removes nothing, so lifetime is entirely the source's business (`PointerInput.off`
  // and `destroy`, asserted above). Wiring twice onto one source therefore REPLACES each handler,
  // because the source keys them by type; wiring twice onto a real `PointerInput` would instead stack
  // them. Pinned so the difference is not mistaken for a leak in either direction.
  const chart = makeChart();
  const source = makeSource();
  wireInputHandlers(source, chart);
  wireInputHandlers(source, chart);
  assert.strictEqual(source.handlers.size, WIRED_TYPES.length, 'one per type still');
  assert.strictEqual(source.order.length, WIRED_TYPES.length * 2, 'but registered twice');
  source.send('pointerup', chartPointer({ id: null }));
  assert.deepStrictEqual(firedNames(chart), ['pointer-up'], 'only the surviving handler ran');
}

// --- keyboardHandlers ------------------------------------------------------------------------------
{
  // The key codes and the nudge distance are part of the contract, so they are pinned literally.
  assert.deepStrictEqual(KEY, {
    A: 65, ESCAPE: 27, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, DELETE: 46, F2: 113,
  });
  assert.strictEqual(NUDGE_DISTANCE, 20);
}

/** A key press as the pointer layer reports it. */
const keyPress = (keyCode, modifierKeys = {}) => ({
  keyCode,
  modifierKeys: { alt: false, meta: false, shift: false, ctrl: false, consistentCtrl: false, ...modifierKeys },
  keyboardEvent: domPointer({ type: 'keydown' }),
});

{
  // SELECT-ALL is the only action that does anything with an empty selection, and it needs the
  // platform modifier rather than a literal ctrl.
  const chart = makeChart();
  handleKeyDown(keyPress(KEY.A, { consistentCtrl: true }), chart);
  assert.deepStrictEqual(callNames(chart), ['selectAll', 'render']);
  assert.deepStrictEqual(chart.legacy, [['keydown', 65, false, false]],
    'the legacy bus reports the modifiers positionally');

  // Without the modifier, `A` is just a letter and reaches nothing.
  const plain = makeChart();
  handleKeyDown(keyPress(KEY.A), plain);
  assert.deepStrictEqual(plain.calls, []);
}
{
  // THE LEGACY MODIFIERS ARE POSITIONAL — `(keyCode, ctrl, shift)` — so the two must be driven
  // separately. Every fixture above has both false, which makes a swap of the two arguments
  // invisible; these two presses differ on exactly one axis each.
  const ctrlOnly = makeChart();
  handleKeyDown(keyPress(90, { ctrl: true }), ctrlOnly);
  assert.deepStrictEqual(ctrlOnly.legacy, [['keydown', 90, true, false]], 'ctrl third, shift fourth');
  const shiftOnly = makeChart();
  handleKeyDown(keyPress(90, { shift: true }), shiftOnly);
  assert.deepStrictEqual(shiftOnly.legacy, [['keydown', 90, false, true]]);
  // `consistentCtrl` is not what the legacy bus reports: a mac cmd-press is `consistentCtrl` without
  // `ctrl`, and the legacy listener still hears `ctrl === false`.
  const metaOnly = makeChart();
  handleKeyDown(keyPress(90, { meta: true, consistentCtrl: true }), metaOnly);
  assert.deepStrictEqual(metaOnly.legacy, [['keydown', 90, false, false]]);
}
{
  // ESCAPE cancels any drag — CANCELLED rather than completed, so a half-finished drag leaves nothing
  // behind. It works with an empty selection too.
  const chart = makeChart();
  handleKeyDown(keyPress(KEY.ESCAPE), chart);
  assert.deepStrictEqual(chart.calls, [['stopDrag', true]]);
  assert.deepStrictEqual(firedNames(chart), ['key-down'], 'no render — stopDrag renders itself');
}
{
  // ARROWS NUDGE THE SELECTION, in screen coordinates, so UP IS NEGATIVE Y. `prechange` is announced
  // on both buses before the model changes, which is what lets an undo layer snapshot.
  const nudges = [
    [KEY.LEFT, -20, 0], [KEY.RIGHT, 20, 0], [KEY.UP, 0, -20], [KEY.DOWN, 0, 20],
  ];
  nudges.forEach(([code, dx, dy]) => {
    const chart = makeChart({ selection: makeSelection(['n1']) });
    handleKeyDown(keyPress(code), chart);
    assert.deepStrictEqual(chart.calls, [['moveSelection', dx, dy], ['render']], `key ${code}`);
    assert.deepStrictEqual(firedNames(chart), ['key-down', 'prechange']);
    assert.deepStrictEqual(chart.fired[1][1], { type: 'move' });
    assert.deepStrictEqual(chart.legacy, [['keydown', code, false, false], ['prechange', 'move']]);
  });
}
{
  // EVERYTHING BELOW SELECT-ALL AND ESCAPE REQUIRES A NON-EMPTY SELECTION.
  [KEY.LEFT, KEY.RIGHT, KEY.UP, KEY.DOWN, KEY.DELETE, KEY.F2].forEach((code) => {
    const chart = makeChart();
    handleKeyDown(keyPress(code), chart);
    assert.deepStrictEqual(chart.calls, [], `key ${code} does nothing with nothing selected`);
    assert.deepStrictEqual(firedNames(chart), ['key-down']);
  });
}
{
  // DELETE removes the selection, announcing `prechange` first. Rendered afterwards either way.
  // The removable set deliberately contains an id naming nothing (`ghost`) and an aggregate link, so
  // that the ids handed to `removeItem` are `removableSelection`'s output and not the raw
  // `getSelectionPlusDummyNodes()` list — with a clean fixture those two are the same array and the
  // filtering step is unobservable from here.
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...parts) => warnings.push(parts.join(' '));
  const chart = makeChart({
    selection: makeSelection(['n1']),
    removable: ['n1', 'ghost', 'agg1', 'dummy1'],
    items: { n1: { id: 'n1' }, dummy1: { id: 'dummy1' }, agg1: { id: 'agg1', _isAggregate: true } },
  });
  try {
    handleKeyDown(keyPress(KEY.DELETE), chart);
  } finally {
    console.warn = originalWarn;
  }
  assert.deepStrictEqual(chart.calls, [['removeItem', ['n1', 'dummy1']], ['render']],
    'the ghost and the aggregate are filtered out on the way to removeItem');
  assert.strictEqual(warnings.length, 1, 'and the aggregate was reported');
  assert.deepStrictEqual(chart.fired[1][1], { type: 'delete' });
  assert.deepStrictEqual(chart.legacy, [
    ['keydown', 46, false, false], ['delete'], ['prechange', 'delete'],
  ]);
}
{
  // A LEGACY LISTENER MAY CLAIM THE DELETE for itself. Nothing is removed and no `prechange` is
  // announced, but the chart still renders — a claimed delete may have changed things itself.
  const chart = makeChart({ selection: makeSelection(['n1']), refusals: { delete: true } });
  handleKeyDown(keyPress(KEY.DELETE), chart);
  assert.deepStrictEqual(chart.calls, [['render']]);
  assert.deepStrictEqual(firedNames(chart), ['key-down']);
}
{
  // F2 is PURELY A REQUEST — the chart does not edit anything itself, so there is no render and no
  // model change, only a legacy `edit` carrying the selection.
  const chart = makeChart({ selection: makeSelection(['n1', 'n2']) });
  handleKeyDown(keyPress(KEY.F2), chart);
  assert.deepStrictEqual(chart.calls, []);
  assert.deepStrictEqual(chart.legacy[1], ['edit', ['n1', 'n2']]);
}
{
  // AN UNHANDLED KEY is reported and then ignored, with a non-empty selection and without.
  [90, 13, 9, 0].forEach((code) => {
    const chart = makeChart({ selection: makeSelection(['n1']) });
    handleKeyDown(keyPress(code), chart);
    assert.deepStrictEqual(chart.calls, [], `key ${code} is not a command`);
    assert.deepStrictEqual(firedNames(chart), ['key-down']);
    assert.strictEqual(chart.legacy.length, 1, 'only the legacy keydown notification');
  });
}
{
  // EITHER BUS CAN VETO, and a veto also calls `preventDefault` on the underlying DOM event so the
  // BROWSER does nothing either — otherwise Delete would still navigate back, or ctrl+A would select
  // the page text.
  const prevented = makeChart({ selection: makeSelection(['n1']) });
  prevented.events.fire = (name, event) => {
    prevented.fired.push([name, event]);
    event.preventDefault();
  };
  const press = keyPress(KEY.DELETE);
  handleKeyDown(press, prevented);
  assert.strictEqual(press.keyboardEvent.prevented, true);
  assert.deepStrictEqual(prevented.calls, [], 'no delete');

  const refused = makeChart({ selection: makeSelection(['n1']), refusals: { keydown: true } });
  const refusedPress = keyPress(KEY.DELETE);
  handleKeyDown(refusedPress, refused);
  assert.strictEqual(refusedPress.keyboardEvent.prevented, true);
  assert.deepStrictEqual(refused.calls, []);
}
{
  // `key-up` reports and nothing more.
  const chart = makeChart();
  handleKeyUp(keyPress(KEY.DELETE), chart);
  assert.deepStrictEqual(firedNames(chart), ['key-up']);
  assert.strictEqual(chart.fired[0][1].keyCode, KEY.DELETE);
  assert.deepStrictEqual(chart.calls, []);
  assert.deepStrictEqual(chart.legacy, [], 'the legacy bus hears nothing about a release');
}
{
  // `removableSelection`: dummy nodes come along with the selection, ids naming nothing are dropped,
  // and AGGREGATE LINKS ARE FILTERED OUT WITH A WARNING rather than silently skipped — removing an
  // aggregate directly would leave the chart inconsistent, so the user is told how to get what they
  // asked for.
  const chart = makeChart({
    removable: ['n1', 'dummy1', 'ghost', 'agg1'],
    items: {
      n1: { id: 'n1' },
      dummy1: { id: 'dummy1' },
      agg1: { id: 'agg1', _isAggregate: true },
    },
  });

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...parts) => warnings.push(parts.join(' '));
  let removable;
  try {
    removable = removableSelection(chart.model);
  } finally {
    console.warn = originalWarn;
  }

  assert.deepStrictEqual(removable, ['n1', 'dummy1'], 'the ghost and the aggregate are gone');
  assert.strictEqual(warnings.length, 1, 'exactly one warning, for the aggregate');
  assert.ok(warnings[0].includes('agg1'));
  assert.ok(warnings[0].includes("can't be removed directly"));
}
{
  // A single id rather than an array is accepted, via `toArray`.
  const chart = makeChart({ removable: 'n1', items: { n1: { id: 'n1' } } });
  assert.deepStrictEqual(removableSelection(chart.model), ['n1']);
  // Degenerate: nothing removable.
  assert.deepStrictEqual(removableSelection(makeChart({ removable: [] }).model), []);
}

// --- interactionsController ------------------------------------------------------------------------
/**
 * The real controller, wired to a chart mock as its services.
 *
 * `chart.interactionsController` is replaced by the real one, because `handlePointerMove` calls back
 * into `inputWiring.handleHoverMove`, which reads the controller off the services it was given.
 */
const makeController = (chartOver = {}) => {
  const busEvents = [];
  const legacy = [];
  /**
   * ONE ordered log across all three sinks: the modern bus, the legacy bus and the model. The
   * per-sink arrays below cannot see the order the three are touched in, which is exactly what a
   * reordering of `setHoverState` and the two `hover` notifications changes.
   */
  const script = [];
  const events = {
    fire: (name, event) => { script.push(['fire', name]); busEvents.push([name, event]); },
  };
  const legacyEvents = {
    trigger: (name, ...args) => {
      script.push(['legacy', name, ...args]);
      legacy.push([name, ...args]);
      return chart.refusals[name];
    },
  };
  const controller = createInteractionsController(events, legacyEvents);
  const chart = makeChart(chartOver);
  const { setHoverState } = chart.model;
  chart.model.setHoverState = (id, truncated) => {
    script.push(['model.setHoverState', id, truncated]);
    setHoverState(id, truncated);
  };
  chart.interactionsController = controller;
  controller.setServices(chart);
  return { controller, chart, busEvents, legacy, script };
};
/** Lets a `delay(..., 0)` callback run. */
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

{
  const { controller } = makeController();
  assert.deepStrictEqual(Object.keys(controller).sort(), [
    'createNewLinkEndDragger', 'deferHover', 'destroy', 'generateDragger', 'getActiveDragger',
    'getFakeDragger', 'handlePointerMove', 'setActiveDragger', 'setCursorFn', 'setFakeDragger',
    'setPointerMoved', 'setServices', 'stopDrag', 'updateCursor',
  ]);
  assert.strictEqual(controller.getActiveDragger(), null);
  assert.strictEqual(controller.getFakeDragger(), null);
}
{
  // Degenerate: TEARDOWN BEFORE ANY EVENT. `stopDrag` with nothing to stop is a no-op — it does not
  // fire `drag-end`, does not reset the cursor, and does not render.
  const { controller, chart, busEvents } = makeController();
  controller.stopDrag(false);
  controller.stopDrag(true);
  assert.deepStrictEqual(busEvents, []);
  assert.deepStrictEqual(chart.calls, []);
  // And `destroy` with no hover pending is safe, twice over.
  controller.destroy();
  controller.destroy();
}
{
  // The ACTIVE dragger is a real drag; `stopDrag` fires `drag-end` for it, with a COPY of the drag ids
  // and the dragger's type, then tears it down and resets the cursor.
  const { controller, chart, busEvents } = makeController();
  const cursors = [];
  controller.setCursorFn(cursor => cursors.push(cursor));
  const dragger = stubDragger('node');
  controller.setActiveDragger(dragger);
  assert.strictEqual(controller.getActiveDragger(), dragger);

  controller.stopDrag(false);
  assert.deepStrictEqual(busEvents.map(([name]) => name), ['drag-end']);
  const event = busEvents[0][1];
  assert.deepStrictEqual(event.dragIds, ['n1']);
  assert.notStrictEqual(event.dragIds, dragger.getDragIds(), 'a copy, so a handler cannot mutate it');
  assert.strictEqual(event.type, 'node');
  assert.strictEqual(event.defaultPrevented, false);
  // `endDrag(cancelled, hadFakeDragger)`.
  assert.deepStrictEqual(dragger.log, [['endDrag', false, false]]);
  assert.strictEqual(controller.getActiveDragger(), null);
  assert.deepStrictEqual(cursors, ['auto']);
  assert.deepStrictEqual(callNames(chart), ['render']);
}
{
  // A CANCELLED stop pre-prevents the `drag-end` event, so a handler can see it was cancelled, and the
  // cancellation reaches `endDrag`.
  const { controller, busEvents } = makeController();
  const dragger = stubDragger('node');
  controller.setActiveDragger(dragger);
  controller.stopDrag(true);
  assert.strictEqual(busEvents[0][1].defaultPrevented, true);
  assert.deepStrictEqual(dragger.log, [['endDrag', true, false]]);
}
{
  // A `drag-end` HANDLER CAN CANCEL the drag by preventing the default, which is how a listener rejects
  // a move after the fact.
  const { controller } = makeController();
  const busEvents = [];
  const events = { fire: (name, event) => { busEvents.push(name); event.preventDefault(); } };
  const cancelling = createInteractionsController(events, { trigger: () => {} });
  const chart = makeChart();
  chart.interactionsController = cancelling;
  cancelling.setServices(chart);
  const dragger = stubDragger('node');
  cancelling.setActiveDragger(dragger);
  cancelling.stopDrag(false);
  assert.deepStrictEqual(dragger.log, [['endDrag', true, false]], 'not cancelled going in, but coming out');
}
{
  // A FAKE dragger is provisional: torn down by `stopDrag` but NEVER given a `drag-end`, because no
  // drag ever really started. The second `endDrag` argument tells it that it was the fake one.
  const { controller, busEvents } = makeController();
  const fake = stubDragger('resize');
  controller.setFakeDragger(fake);
  controller.stopDrag(false);
  assert.deepStrictEqual(busEvents, [], 'no drag-end for a fake dragger');
  assert.deepStrictEqual(fake.log, [['endDrag', false, true]]);
  assert.strictEqual(controller.getFakeDragger(), null);
}
{
  // With BOTH set, the active one wins for `drag-end` and for teardown, and the fake one is dropped
  // without its own `endDrag` — one press cannot end two drags.
  const { controller, busEvents } = makeController();
  const active = stubDragger('node');
  const fake = stubDragger('resize');
  controller.setFakeDragger(fake);
  controller.setActiveDragger(active);
  controller.stopDrag(false);
  assert.deepStrictEqual(busEvents.map(([name]) => name), ['drag-end']);
  assert.strictEqual(busEvents[0][1].type, 'node');
  assert.deepStrictEqual(active.log, [['endDrag', false, true]], 'told a fake dragger was present');
  assert.deepStrictEqual(fake.log, [], 'the fake one is simply discarded');
  assert.strictEqual(controller.getFakeDragger(), null);
}
{
  // THE `stopping` GUARD MAKES `stopDrag` IDEMPOTENT, and that is load-bearing: `endDrag` can
  // synchronously trigger a render that lands back here. Simulated by re-entering from `endDrag`.
  const { controller, busEvents } = makeController();
  let reentered = 0;
  controller.setActiveDragger({
    ...stubDragger('node'),
    endDrag: () => { reentered += 1; controller.stopDrag(false); },
  });
  controller.stopDrag(false);
  assert.strictEqual(reentered, 1, 'the re-entrant call did nothing');
  assert.strictEqual(busEvents.length, 1, 'exactly one drag-end');

  // And a plain second call from outside is a no-op too.
  controller.stopDrag(false);
  assert.strictEqual(busEvents.length, 1);
}
{
  // RE-ENTRY FROM THE `drag-end` HANDLER ITSELF is the case the latch actually has to survive.
  // Re-entering from `endDrag` proves nothing: by then `activeDragger` is already null and the
  // `!dragger` guard would turn the nested call away on its own. A listener that stops the drag from
  // inside `drag-end` re-enters while the active dragger is still set, and without the latch that
  // recurses until the stack runs out.
  const busEvents = [];
  let depth = 0;
  let maxDepth = 0;
  const events = {
    fire: (name, event) => {
      busEvents.push([name, event]);
      depth += 1;
      maxDepth = Math.max(maxDepth, depth);
      reentrant.stopDrag(false);
      depth -= 1;
    },
  };
  const reentrant = createInteractionsController(events, { trigger: () => {} });
  const chart = makeChart();
  chart.interactionsController = reentrant;
  reentrant.setServices(chart);
  const dragger = stubDragger('node');
  reentrant.setActiveDragger(dragger);
  reentrant.stopDrag(false);
  assert.strictEqual(busEvents.length, 1, 'exactly one drag-end even though the handler re-entered');
  assert.strictEqual(maxDepth, 1);
  assert.deepStrictEqual(dragger.log, [['endDrag', false, false]], 'and one teardown');
}
{
  // THE DRAG IDS ARE COPIED, and the previous fixture could not see it: `stubDragger` builds a fresh
  // `['n1']` on every `getDragIds()` call, so `notStrictEqual` against a second call passed even
  // without the spread. This dragger returns ONE STABLE array, so identity is meaningful, and the
  // event's copy is mutated to prove the dragger's own list is untouched.
  const { controller, busEvents } = makeController();
  const ids = ['n1', 'n2'];
  controller.setActiveDragger({ ...stubDragger('node'), getDragIds: () => ids });
  controller.stopDrag(false);
  const event = busEvents[0][1];
  assert.deepStrictEqual(event.dragIds, ['n1', 'n2']);
  assert.notStrictEqual(event.dragIds, ids, 'a copy of the dragger\'s own array');
  event.dragIds.push('n3');
  assert.deepStrictEqual(ids, ['n1', 'n2'], 'so a handler cannot mutate the dragger through it');
}
{
  // A DRAGGER WITH NO `getDragIds` reports an EMPTY list rather than nothing: the marquee and pan
  // draggers have no ids, and `drag-end` still has to carry an array a listener can iterate.
  const { controller, busEvents } = makeController();
  const idless = stubDragger('marquee');
  delete idless.getDragIds;
  controller.setActiveDragger(idless);
  controller.stopDrag(false);
  assert.deepStrictEqual(busEvents[0][1].dragIds, []);
  assert.strictEqual(busEvents[0][1].type, 'marquee');
}
{
  // SETTING A DRAGGER ON A LOCKED CHART immediately stops it: a listener may have locked the chart
  // between the press and the commit, and a dragger created a moment earlier must not survive.
  const { controller, chart, busEvents } = makeController();
  chart.locked = true;
  const dragger = stubDragger('node');
  controller.setActiveDragger(dragger);
  assert.strictEqual(controller.getActiveDragger(), null, 'stopped on the way in');
  assert.deepStrictEqual(busEvents.map(([name]) => name), ['drag-end']);
  assert.deepStrictEqual(dragger.log[dragger.log.length - 1], ['endDrag', false, false]);
}
{
  // `setFakeDragger` and `setActiveDragger` both clear the `stopping` latch, so a fresh dragger after a
  // stop can itself be stopped. Without the reset the second drag would be unstoppable.
  const { controller, busEvents } = makeController();
  controller.setActiveDragger(stubDragger('node'));
  controller.stopDrag(false);
  controller.setActiveDragger(stubDragger('node'));
  controller.stopDrag(false);
  assert.strictEqual(busEvents.length, 2, 'both drags ended');

  controller.setFakeDragger(stubDragger('resize'));
  const fakeDragger = controller.getFakeDragger();
  controller.stopDrag(false);
  assert.deepStrictEqual(fakeDragger.log, [['endDrag', false, true]]);
}
{
  // `updateCursor` normalises a falsy cursor to the browser default, and `setCursorFn` is what wires it
  // to the DOM. Before `setCursorFn` is called the sink is a no-op, so an early cursor update is safe.
  const { controller } = makeController();
  controller.updateCursor('pointer');
  const cursors = [];
  controller.setCursorFn(cursor => cursors.push(cursor));
  controller.updateCursor('pointer');
  controller.updateCursor(null);
  controller.updateCursor(undefined);
  controller.updateCursor('');
  assert.deepStrictEqual(cursors, ['pointer', 'auto', 'auto', 'auto']);
}
{
  // `handlePointerMove` hit-tests the remembered pointer, hands it to the hover logic, and then CLEARS
  // it — so a second call with no new movement does nothing.
  const { controller, chart } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
  chart.controller.hittest = (x, y) => { chart.calls.push(['hittest', x, y]); return 'n1'; };
  const cursors = [];
  controller.setCursorFn(cursor => cursors.push(cursor));

  controller.setPointerMoved(chartPointer({ x: 11, y: 12 }));
  controller.handlePointerMove(false);
  assert.deepStrictEqual(chart.calls[0], ['hittest', 11, 12]);
  assert.deepStrictEqual(firedNames(chart), ['pointer-move'], 'hover move ran on the services chart');
  assert.strictEqual(chart.fired[0][1].id, 'n1', 'the hit-test result is written onto the pointer');
  assert.deepStrictEqual(cursors, [GRAB_CURSOR]);

  const before = chart.calls.length;
  controller.handlePointerMove(false);
  assert.strictEqual(chart.calls.length, before, 'the pointer was consumed');
  controller.destroy();
}
{
  // With `afterDraw`, the ACTIVE DRAGGER gets first refusal on the hit test: a dragger that knows what
  // it is over (a link being created, say) reports it, and only `undefined` falls back to hit testing.
  const { controller, chart } = makeController({ items: { n2: { id: 'n2', type: 'node' } } });
  chart.controller.hittest = () => 'n1';
  controller.setActiveDragger({ ...stubDragger('create-link'), afterDraw: () => 'n2' });
  controller.setPointerMoved(chartPointer({ x: 1, y: 2 }));
  controller.handlePointerMove(true);
  assert.strictEqual(chart.fired[0][1].id, 'n2', 'the dragger overrode the hit test');

  // `afterDraw` is only consulted when the caller asks for it.
  controller.setPointerMoved(chartPointer({ x: 1, y: 2 }));
  controller.handlePointerMove(false);
  assert.strictEqual(chart.fired[1][1].id, 'n1');
  controller.destroy();
}
{
  // Degenerate: no pointer remembered, so nothing happens.
  const { controller, chart } = makeController();
  controller.handlePointerMove(true);
  assert.deepStrictEqual(chart.calls, []);
  assert.deepStrictEqual(chart.fired, []);
}
{
  // HOVER IS DEFERRED, and reports on both buses plus the model. The chart's hover option is 0ms here,
  // so one turn of the event loop is enough.
  const { controller, chart, busEvents, legacy } = makeController({
    items: { n1: { id: 'n1', type: 'node' } },
  });
  controller.deferHover({ x: 1, y: 2, id: 'n1', subItem: { subId: 'gl1' } });
  assert.deepStrictEqual(busEvents, [], 'nothing yet');
  await tick();
  assert.deepStrictEqual(busEvents.map(([name]) => name), ['hover']);
  assert.deepStrictEqual(legacy, [['hover', 'n1', 1, 2, 'gl1']]);
  assert.deepStrictEqual(chart.calls, [['setHoverState', 'n1', undefined]],
    'truncated-label display is off, so the second argument is undefined rather than false');

  // THE SAME ITEM AND SUB-ITEM AGAIN IS SUPPRESSED, so moving the pointer within one glyph does not
  // re-fire hover every frame.
  controller.deferHover({ x: 5, y: 6, id: 'n1', subItem: { subId: 'gl1' } });
  await tick();
  assert.strictEqual(busEvents.length, 1, 'de-duplicated by id + sub-id');

  // A different sub-item of the same node IS a new hover.
  controller.deferHover({ x: 5, y: 6, id: 'n1', subItem: { subId: 'gl2' } });
  await tick();
  assert.strictEqual(busEvents.length, 2);
  controller.destroy();
}
{
  // ONLY THE LATEST hover survives: a new one cancels the pending timer, so a fast sweep across the
  // chart reports one hover rather than every item it crossed.
  const { controller, busEvents } = makeController({
    items: { n1: { id: 'n1', type: 'node' }, n2: { id: 'n2', type: 'node' } },
  });
  controller.deferHover({ x: 1, y: 1, id: 'n1', subItem: {} });
  controller.deferHover({ x: 2, y: 2, id: 'n2', subItem: {} });
  await tick();
  assert.strictEqual(busEvents.length, 1);
  assert.strictEqual(busEvents[0][1].id, 'n2', 'the last one won');
  controller.destroy();
}
{
  // Hover over EMPTY SPACE is reported (id null passes the guard explicitly), but an id that resolves
  // to no item is not — a widget is not something the model can hold a hover state for.
  const { controller, busEvents } = makeController();
  controller.deferHover({ x: 1, y: 1, id: null, subItem: {} });
  await tick();
  assert.strictEqual(busEvents.length, 1, 'empty space hovers');

  controller.deferHover({ x: 1, y: 1, id: '_widget', subItem: {} });
  await tick();
  assert.strictEqual(busEvents.length, 1, 'a widget does not');
  controller.destroy();
}
{
  // MID-DRAG THERE IS NO HOVER: the callback checks at fire time, not at defer time, so a drag that
  // starts between the two still suppresses it.
  const { controller, busEvents } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
  controller.deferHover({ x: 1, y: 1, id: 'n1', subItem: {} });
  controller.setActiveDragger(stubDragger('node'));
  await tick();
  assert.deepStrictEqual(busEvents, [], 'suppressed at fire time');
  controller.destroy();
}
{
  // `destroy` CANCELS A PENDING HOVER, which is the whole point of holding the timer handle: firing a
  // hover against a torn-down chart would be worse than dropping it.
  const { controller, busEvents } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
  controller.deferHover({ x: 1, y: 1, id: 'n1', subItem: {} });
  controller.destroy();
  await tick();
  assert.deepStrictEqual(busEvents, []);
}
{
  // `generateDragger` puts the active dragger's chrome on the DRAGGERS layer and RESTORES the previous
  // layer path afterwards, so the caller's generation state is untouched.
  const { controller } = makeController();
  const log = [];
  const generator = {
    getLayerPath: () => 'previous/path',
    setLayerPath: path => log.push(['setLayerPath', path]),
    setLayer: layer => log.push(['setLayer', layer]),
  };

  // Nothing active: nothing generated.
  controller.generateDragger(generator, false);
  assert.deepStrictEqual(log, []);

  controller.setActiveDragger({ ...stubDragger('node'), generate: () => log.push(['generate']) });
  controller.generateDragger(generator, false);
  assert.deepStrictEqual(log, [
    ['setLayerPath', null], ['setLayer', 'DRAGGERS'], ['generate'], ['setLayerPath', 'previous/path'],
  ]);

  // `skip` short-circuits before anything is touched.
  log.length = 0;
  controller.generateDragger(generator, true);
  assert.deepStrictEqual(log, []);

  // A dragger with no `generate` is skipped too, rather than throwing.
  controller.setActiveDragger(stubDragger('marquee'));
  controller.generateDragger(generator, false);
  assert.deepStrictEqual(log, []);
}
{
  // `createNewLinkEndDragger` WITHOUT SERVICES returns immediately. That early exit is all this suite
  // pins of it: the success path builds a real `createLinkDragger` over a placeholder link, which
  // needs the model, the view, the generator and the layer stack all present and consistent, and a
  // harness for it would assert the link dragger rather than this function. Imported and exercised to
  // the limit of what is meaningful here.
  const bare = createInteractionsController({ fire: () => {} }, { trigger: () => {} });
  assert.strictEqual(bare.createNewLinkEndDragger('l1', chartPointer()), undefined);
  assert.strictEqual(bare.getActiveDragger(), null, 'and nothing was set');
}
{
  // `createNewLinkEndDragger` ON THE SUCCESS PATH, driven far enough to pin the routing: the
  // placeholder link is looked up by the id with its suffix stripped, a real `createLinkDragger`
  // becomes the ACTIVE dragger, and the cursor is set from it.
  const { controller, chart } = makeController({
    items: {
      l1: { id: 'l1', id1: 'n1', id2: 'p1', type: 'link' },
      p1: { id: 'p1', x: 5, y: 9, type: 'node' },
    },
  });
  const cursors = [];
  controller.setCursorFn(cursor => cursors.push(cursor));
  controller.createNewLinkEndDragger('l1', chartPointer({ dragging: { started: false, startX: 3, startY: 11 } }));
  const dragger = controller.getActiveDragger();
  assert.ok(dragger, 'a dragger was created');
  assert.strictEqual(dragger.type, 'create-link');
  assert.deepStrictEqual(cursors, ['move'], 'and the cursor came from the dragger');
  // Torn down through the real dragger; what it does to the model on the way out is
  // `createLinkDragger`'s business and is asserted in its own suite.
  controller.stopDrag(true);
  assert.strictEqual(controller.getActiveDragger(), null);
}
{
  // A LEGACY `dragstart` VETO makes `createLinkDragger` return null, so there is no active dragger and
  // NOTHING is asked for a cursor. This is the case that separates `activeDragger && linkId` from
  // `activeDragger || linkId`: the link id is truthy either way, and only the `&&` survives a null
  // dragger.
  const { controller, chart } = makeController({
    items: {
      l1: { id: 'l1', id1: 'n1', id2: 'p1', type: 'link' },
      p1: { id: 'p1', x: 5, y: 9, type: 'node' },
    },
  });
  chart.refusals.dragstart = true;
  const cursors = [];
  controller.setCursorFn(cursor => cursors.push(cursor));
  controller.createNewLinkEndDragger('l1', chartPointer({ dragging: { started: false, startX: 3, startY: 11 } }));
  assert.strictEqual(controller.getActiveDragger(), null, 'vetoed');
  assert.deepStrictEqual(cursors, [], 'and no cursor was read off a null dragger');
}
{
  // TRUNCATED-LABEL DISPLAY ON HOVER. `setHoverState`'s second argument is the answer to "should the
  // full label be shown while hovered", which needs BOTH `showOnHover` and a real `maxLength` — a
  // `maxLength` of `MAX_SAFE_INTEGER` means nothing is truncated, so there is nothing to reveal.
  // Every other hover fixture leaves `truncateLabels` undefined, which makes the whole expression
  // unreachable.
  const cases = [
    [{ showOnHover: true, maxLength: 30 }, true, 'truncating and showing on hover'],
    [{ showOnHover: true, maxLength: Number.MAX_SAFE_INTEGER }, false, 'nothing is truncated'],
    [{ showOnHover: false, maxLength: 30 }, false, 'not shown on hover'],
    [{ showOnHover: true }, true, 'no maxLength defaults to 0, which is below the ceiling'],
  ];
  for (const [truncateLabels, expected, why] of cases) {
    const { controller, chart } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
    chart.controller.getInternalChartOptions = () => ({ hover: 0, truncateLabels });
    controller.deferHover({ x: 1, y: 2, id: 'n1', subItem: {} });
    await tick();
    assert.deepStrictEqual(chart.calls, [['setHoverState', 'n1', expected]], why);
    controller.destroy();
  }
}
{
  // THE ORDER OF THE THREE HOVER SIDE EFFECTS is part of the contract: the model's hover state is set
  // BEFORE either bus is told, so a listener that renders during `hover` sees the new state. The
  // per-sink arrays used elsewhere in this section record the model, the legacy bus and the modern bus
  // separately and cannot see the interleaving at all.
  const { controller, script } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
  controller.deferHover({ x: 3, y: -7, id: 'n1', subItem: { subId: 'gl1' } });
  await tick();
  assert.deepStrictEqual(script, [
    ['model.setHoverState', 'n1', undefined],
    ['legacy', 'hover', 'n1', 3, -7, 'gl1'],
    ['fire', 'hover'],
  ]);
  controller.destroy();
}
{
  // THE HOVER DELAY IS THE CHART'S `hover` OPTION, not a constant and not zero. Every other hover
  // fixture uses 0ms, which makes the option unobservable — reading a different key, or none, still
  // fires on the next turn of the loop. Here the option is 40ms, so an early tick must find nothing.
  const { controller, chart, busEvents } = makeController({ items: { n1: { id: 'n1', type: 'node' } } });
  chart.controller.getInternalChartOptions = () => ({ hover: 40, truncateLabels: undefined });
  controller.deferHover({ x: 1, y: 2, id: 'n1', subItem: {} });
  await tick();
  assert.deepStrictEqual(busEvents, [], 'still waiting out the 40ms hover delay');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepStrictEqual(busEvents.map(([name]) => name), ['hover'], 'and then it fires');
  controller.destroy();
}
{
  // `setServices` is a plain setter, and it is what everything else guards on — before it, the
  // controller is inert rather than broken.
  const bare = createInteractionsController({ fire: () => {} }, { trigger: () => {} });
  bare.setPointerMoved(chartPointer());
  bare.handlePointerMove(false);
  bare.deferHover({ x: 1, y: 1, id: null, subItem: {} });
  await tick();
  bare.setFakeDragger(stubDragger('resize'));
  bare.stopDrag(false);
  assert.strictEqual(bare.getFakeDragger(), null, 'teardown still works with no services');
  bare.destroy();
}

// --- leafletInput ----------------------------------------------------------------------------------
{
  // Only the map's own gestures and the chart interactions that deliberately coexist with map panning
  // are let through; everything else has its `drag-start` cancelled, so a node drag does not also pan
  // the map.
  ['pan', 'slider', 'marquee', 'link', 'map'].forEach((type) => {
    let prevented = false;
    preventNonMapDragStart({ type, preventDefault: () => { prevented = true; } });
    assert.strictEqual(prevented, false, `${type} is allowed`);
  });
  ['node', 'resize', 'create-link', null, undefined].forEach((type) => {
    let prevented = false;
    preventNonMapDragStart({ type, preventDefault: () => { prevented = true; } });
    assert.strictEqual(prevented, true, `${type} is cancelled`);
  });
}
{
  // A double click in map mode always belongs to the map, so the chart's own response is cancelled
  // unconditionally.
  let prevented = false;
  preventChartDoubleClick({ preventDefault: () => { prevented = true; } });
  assert.strictEqual(prevented, true);
}

/** A Leaflet map stub: records handler registration and double-click-zoom arbitration. */
const makeMap = () => {
  const container = new FakeTarget('map-container');
  const log = [];
  let zoomEnabled = true;
  return {
    container,
    log,
    handlers: null,
    getContainer: () => container,
    doubleClickZoom: {
      enabled: () => zoomEnabled,
      enable: () => { log.push('enable'); zoomEnabled = true; },
      disable: () => { log.push('disable'); zoomEnabled = false; },
    },
    on(handlers) { this.handlers = handlers; log.push('on'); },
    off(handlers) { log.push(handlers === this.handlers ? 'off' : 'off:mismatch'); },
  };
};

/** A chart API stub with the private event channel `wireLeafletInput` uses. */
const makeChartApi = () => {
  const log = [];
  return {
    log,
    privateOn: (name, handler) => log.push(['privateOn', name, handler]),
    privateOff: (name, handler) => log.push(['privateOff', name, handler]),
  };
};

{
  // WIRING UP. The two private handlers are attached, the whole input surface is wired through the
  // adapter, and the map handler set is recorded on the chart API so teardown can find it.
  const chartApi = makeChartApi();
  const chart = makeChart();
  const map = makeMap();
  const source = makeSource();
  let moves = 0;

  wireLeafletInput(chartApi, chart, map, true, () => { moves += 1; }, () => source);

  assert.deepStrictEqual(chartApi.log.map(([call, name]) => [call, name]), [
    ['privateOn', 'double-click'], ['privateOn', 'drag-start'],
  ]);
  assert.strictEqual(chartApi.log[0][2], preventChartDoubleClick,
    'the module-level function, so `privateOff` can match it by identity on teardown');
  assert.strictEqual(chartApi.log[1][2], preventNonMapDragStart);
  assert.deepStrictEqual(source.order, WIRED_TYPES, 'the same surface as an ordinary chart');
  assert.deepStrictEqual(Object.keys(map.handlers).sort(), ['contextmenu', 'move', 'zoomend', 'zoomstart']);
  assert.strictEqual(chartApi._leafletEventHandlers, map.handlers);

  // A map move outside a zoom sequence is forwarded; one during a zoom is not, because item positions
  // are meaningless while Leaflet is mid-transform.
  map.handlers.move();
  assert.strictEqual(moves, 1);
  map.handlers.zoomstart();
  map.handlers.move();
  assert.strictEqual(moves, 1, 'suppressed while zooming');
  map.handlers.zoomend();
  map.handlers.move();
  assert.strictEqual(moves, 2);

  // IDEMPOTENT: wiring again while already wired returns immediately, so nothing is doubled.
  const registrationsBefore = source.order.length;
  wireLeafletInput(chartApi, chart, map, true, () => {}, () => source);
  assert.strictEqual(source.order.length, registrationsBefore, 'no second wiring');
  assert.strictEqual(chartApi.log.length, 2, 'and no second privateOn pair');
}
{
  // THE ZOOM GATE. Between `zoomstart` and `zoomend` nothing reaches the chart — except
  // `pointercancel`, which must always tear its drag down or the chart is left stuck mid-drag.
  const chart = makeChart();
  const map = makeMap();
  const source = makeSource();
  wireLeafletInput(makeChartApi(), chart, map, true, () => {}, () => source);

  map.handlers.zoomstart();
  source.send('pointerup', chartPointer({ id: null }));
  assert.deepStrictEqual(chart.fired, [], 'pointerup is gated');
  assert.deepStrictEqual(chart.calls, []);

  // PORT REPAIR, adjudicated from artifact 14462 rather than from the registration site alone.
  // 19654-19656 registers map-mode `pointermove` as a bare `function y(t) { Tx(t, e); }` where every
  // sibling in `gM` opens with `l && !s()`, and an earlier reading recorded that as an unrepairable
  // deviation. It is not: `Tx` is `t.down || stopDrag(false); setPointerMoved(t);` — a DRAG-TEARDOWN
  // handler, the same job as `pointercancel`, which this module already exempts by name. So the
  // artifact is exempting both handlers that can end a stuck drag, and gating one of them produced
  // exactly the failure the other's exemption exists to prevent. `pointermove` is exempt from the
  // zoom gate now, and this is the assertion that would fail if it were re-gated.
  const released = chartPointer({ id: null, down: false });
  source.send('pointermove', released);
  assert.deepStrictEqual(chart.calls, [['stopDrag', false], ['setPointerMoved', released]],
    'a move with no button down tears the drag down even mid-zoom, then reports the move');

  // A move WITH a button down does not stop the drag — the `t.down ||` half of `Tx`. Without this,
  // the assertion above passes for a mutant that calls `stopDrag` unconditionally.
  chart.calls.length = 0;
  const held = chartPointer({ id: null, down: true });
  source.send('pointermove', held);
  assert.deepStrictEqual(chart.calls, [['setPointerMoved', held]],
    'a held pointer is still dragging, so only the move is reported');

  chart.calls.length = 0;
  source.send('pointercancel', chartPointer({ id: null }));
  assert.deepStrictEqual(chart.calls, [['stopDrag', false]], 'the other exemption');

  map.handlers.zoomend();
  source.send('pointerup', chartPointer({ id: null }));
  assert.deepStrictEqual(firedNames(chart), ['pointer-up'], 'flowing again');
}
{
  // ARROW KEYS ARE WITHHELD from the chart, because Leaflet pans with them. Every other key gets
  // through, on both keydown and keyup.
  const chart = makeChart({ selection: makeSelection(['n1']) });
  const map = makeMap();
  const source = makeSource();
  wireLeafletInput(makeChartApi(), chart, map, true, () => {}, () => source);

  [37, 38, 39, 40].forEach((keyCode) => {
    source.send('keydown', keyPress(keyCode));
    source.send('keyup', keyPress(keyCode));
  });
  assert.deepStrictEqual(chart.fired, [], 'no arrow reaches the chart, so nothing nudges');
  assert.deepStrictEqual(chart.calls, []);

  // 36 and 41 bracket the withheld range, so they pin the inclusive bounds.
  source.send('keydown', keyPress(36));
  source.send('keydown', keyPress(41));
  source.send('keydown', keyPress(KEY.DELETE));
  assert.deepStrictEqual(firedNames(chart), ['key-down', 'key-down', 'key-down', 'prechange'],
    'and Delete is acted on as usual — map mode withholds only the arrows');
}
{
  // A GLOBAL pointer release is REPLAYED onto the map's container, so Leaflet also learns the gesture
  // ended; a release on the canvas itself is not, because Leaflet saw that one already.
  const chart = makeChart();
  const map = makeMap();
  const source = makeSource();
  wireLeafletInput(makeChartApi(), chart, map, true, () => {}, () => source);

  source.send('pointerup', chartPointer({ id: null, isGlobalEvent: false, pointerEvent: domPointer() }));
  assert.deepStrictEqual(map.container.dispatched, []);

  source.send('pointerup', chartPointer({ id: null, isGlobalEvent: true, pointerEvent: domPointer() }));
  assert.strictEqual(map.container.dispatched.length, 1);
  assert.strictEqual(map.container.dispatched[0].type, 'pointerup');
  assert.deepStrictEqual(firedNames(chart), ['pointer-up', 'pointer-up'],
    'the chart still sees both releases');
}
{
  // DOUBLE-CLICK ZOOM ARBITRATION, applied after the chart's own `pointerdown` handler. A double click
  // on a chart OVERLAY (an id starting with `_`) must not also zoom the map, so Leaflet's zoom is
  // disabled; the next press on anything else re-enables it. `__dragger` is excluded, because a
  // dragger is chrome rather than an overlay.
  const chart = makeChart();
  const map = makeMap();
  const source = makeSource();
  wireLeafletInput(makeChartApi(), chart, map, true, () => {}, () => source);

  source.send('pointerdown', chartPointer({ id: '_slider' }));
  assert.deepStrictEqual(map.log.slice(1), ['disable']);
  assert.strictEqual(map.doubleClickZoom.enabled(), false);

  // WHILE DISABLED the guard still passes, because the module-level `wasDisabled` flag is set — that
  // is the only thing keeping the re-enable reachable.
  source.send('pointerdown', chartPointer({ id: 'n1' }));
  assert.deepStrictEqual(map.log.slice(1), ['disable', 'enable']);
  assert.strictEqual(map.doubleClickZoom.enabled(), true);

  source.send('pointerdown', chartPointer({ id: '__dragger' }));
  assert.deepStrictEqual(map.log.slice(1), ['disable', 'enable', 'enable'],
    'a dragger is chrome, so the map keeps its zoom');

  source.send('pointerdown', chartPointer({ id: null }));
  assert.deepStrictEqual(map.log.slice(1), ['disable', 'enable', 'enable', 'enable'],
    'empty space re-enables too (a redundant `enable` is the documented worst case)');

  // Only `pointerdown` arbitrates; other events leave the map's zoom alone.
  const before = map.log.length;
  source.send('pointerup', chartPointer({ id: '_slider' }));
  source.send('click', chartPointer({ id: '_slider' }));
  assert.strictEqual(map.log.length, before);
}
{
  // THE ARBITRATION FLAG IS MODULE-LEVEL, NOT PER-MAP, so two charts on two maps share it. Transcribed
  // as found and pinned here: after map A disables its zoom, map B — whose own zoom is still enabled —
  // is re-enabled on the next non-overlay press purely because the shared flag was set by A. Harmless
  // in practice (the worst case is a redundant `enable`), but it is real shared state.
  const mapA = makeMap();
  const sourceA = makeSource();
  wireLeafletInput(makeChartApi(), makeChart(), mapA, true, () => {}, () => sourceA);
  const mapB = makeMap();
  const sourceB = makeSource();
  wireLeafletInput(makeChartApi(), makeChart(), mapB, true, () => {}, () => sourceB);

  sourceA.send('pointerdown', chartPointer({ id: '_slider' }));
  assert.strictEqual(mapA.doubleClickZoom.enabled(), false);
  assert.strictEqual(mapB.doubleClickZoom.enabled(), true, 'B is untouched so far');

  sourceB.send('pointerdown', chartPointer({ id: 'n1' }));
  assert.deepStrictEqual(mapB.log.slice(1), ['enable'], 'B was re-enabled on A\'s behalf');

  // Left in the enabled state, so the blocks above and below do not depend on order.
  sourceA.send('pointerdown', chartPointer({ id: null }));
}
{
  // WHAT THE ARBITRATION GUARD IS FOR. `enabled() || wasDisabled` is false in exactly one situation:
  // the map's double-click zoom is off and the chart is not the one that turned it off — an
  // application that passed `doubleClickZoom: false` to Leaflet. In that state the chart arbitrates
  // nothing, and in particular never calls `enable()`, so it cannot switch on a gesture the
  // application deliberately switched off. Reached here with the module flag clear, which is the
  // state the block above leaves it in.
  const map = makeMap();
  const source = makeSource();
  wireLeafletInput(makeChartApi(), makeChart(), map, true, () => {}, () => source);
  map.doubleClickZoom.disable(); // the application's own call, not the chart's
  const afterAppDisable = map.log.length;
  source.send('pointerdown', chartPointer({ id: null }));
  source.send('pointerdown', chartPointer({ id: '_slider' }));
  assert.strictEqual(map.log.length, afterAppDisable, 'the guard held: no arbitration either way');
  assert.strictEqual(map.doubleClickZoom.enabled(), false, 'the application\'s setting survived');
  // And the flag is CLEARED again on a re-enable, which is what keeps the guard meaningful the second
  // time round. Chart disables, chart re-enables, then the application disables: the chart must be
  // back to hands-off, not still holding a stale "I disabled this" flag.
  map.doubleClickZoom.enable();
  source.send('pointerdown', chartPointer({ id: '_slider' }));
  assert.strictEqual(map.doubleClickZoom.enabled(), false, 'the chart disabled it');
  source.send('pointerdown', chartPointer({ id: 'n1' }));
  assert.strictEqual(map.doubleClickZoom.enabled(), true, 'and re-enabled it, clearing the flag');
  map.doubleClickZoom.disable();
  const mark = map.log.length;
  source.send('pointerdown', chartPointer({ id: 'n1' }));
  assert.strictEqual(map.log.length, mark,
    'the flag was cleared, so the guard holds and the application keeps its setting');
}
{
  // TEARDOWN. The map handler set is removed BY IDENTITY, the reference is dropped, both private
  // handlers are detached, and the pointer source is told to drop every chart listener — `off()` with
  // no arguments, which the emitter reads as "clear everything".
  const chartApi = makeChartApi();
  const map = makeMap();
  const source = makeSource();
  let offCalls = 0;
  source.off = (...args) => { offCalls += 1; assert.deepStrictEqual(args, []); };

  wireLeafletInput(chartApi, makeChart(), map, true, () => {}, () => source);
  wireLeafletInput(chartApi, makeChart(), map, false, () => {}, () => source);

  assert.ok(map.log.includes('off'), 'removed by identity, not a fresh object');
  assert.strictEqual(chartApi._leafletEventHandlers, null);
  assert.deepStrictEqual(chartApi.log.slice(2).map(([call, name]) => [call, name]), [
    ['privateOff', 'double-click'], ['privateOff', 'drag-start'],
  ]);
  assert.strictEqual(chartApi.log[2][2], preventChartDoubleClick, 'the same function object');
  assert.strictEqual(offCalls, 1);
}
{
  // Degenerate: TEARDOWN BEFORE ANY EVENT, and before any wiring at all. Nothing was registered, so
  // `map.off` is skipped, but the private handlers are still detached defensively and a missing
  // pointer source is tolerated via optional chaining.
  const chartApi = makeChartApi();
  const map = makeMap();
  wireLeafletInput(chartApi, makeChart(), map, false, () => {}, () => undefined);
  assert.deepStrictEqual(map.log, [], 'map.off is not called for handlers that were never added');
  assert.strictEqual(chartApi._leafletEventHandlers, null);
  assert.deepStrictEqual(chartApi.log.map(([call]) => call), ['privateOff', 'privateOff']);

  // And tearing down twice is harmless.
  wireLeafletInput(chartApi, makeChart(), map, false, () => {}, () => undefined);
  assert.strictEqual(chartApi._leafletEventHandlers, null);
}
{
  // Enabling with NO POINTER SOURCE still attaches the private handlers and the map handlers; only the
  // chart input wiring is skipped. This is the order-of-construction case where the canvas is not up
  // yet.
  const chartApi = makeChartApi();
  const map = makeMap();
  wireLeafletInput(chartApi, makeChart(), map, true, () => {}, () => null);
  assert.ok(chartApi._leafletEventHandlers, 'map handlers still registered');
  assert.deepStrictEqual(map.log, ['on']);
}

console.log('suite-input: all assertions passed');
