/**
 * Cursors, wheel handling, and wiring every input event to its handler.
 *
 * `wireInputHandlers` is where the chart's whole input surface is attached. Two things run through it:
 *
 *   - **Every handler is gated on the chart lock.** A locked chart still receives events but acts on none of them,
 *     which is simpler and safer than detaching and reattaching listeners.
 *   - **Two flags are threaded between handlers** because the underlying events cannot carry them: whether the press
 *     that preceded a click was a real one, and the zoom a gesture started from.
 *
 * Refactored from the minified bundle:
 *   Bx -> cursorForItem        Tx -> handlePointerMoveRaw   Rx -> handleHoverMove
 *   Yx -> handlePointerUpEvent Zx -> createWheelEvent       Dx -> handleWheel
 *   Ox -> wireInputHandlers
 */

import { idWithoutSuffix } from '../chart/coreUtils.js';
import { createItemEvent } from '../core/eventPayloads.js';
import { handleDragMove } from '../core/dragInteraction.js';
import { CURSOR_ASSETS } from '../core/cursorAssets.js';
import { linkIsPathRouted } from '../draggers/resizeDragger.js';
import { resizeSubIdOf } from '../draggers/resizeDragger.js';
import {
  handleClick, handleContextMenu, handleDoubleClick, handleDragStart, handlePointerDown,
  handlePointerUp, applyGesture, stopDragAndReadZoom,
} from './pointerHandlers.js';
import { handleKeyDown, handleKeyUp } from './keyboardHandlers.js';

/** The grab cursor, as a CSS value falling back to `pointer` where the image cannot load. */
const GRAB_CURSOR = `url("${CURSOR_ASSETS['openhand.png']}"), pointer`;

/**
 * The cursor for an item.
 *
 * A resize handle names its own cursor through its sub-id, so that wins. Otherwise anything with an id gets the grab
 * cursor and empty space gets the browser default.
 */
export function cursorForItem(id, subItem) {
  const resizeCursor = resizeSubIdOf(subItem);
  if (resizeCursor) return resizeCursor;

  return id ? GRAB_CURSOR : 'auto';
}

/**
 * Handles raw pointer movement, before any hover logic.
 *
 * A move with no button down ends any drag — the press must have been released outside the chart, so no `pointerup`
 * ever arrived. Then the movement is recorded so the drag machinery can tell a genuine drag from a stationary press.
 */
export function handlePointerMoveRaw(pointer, chart) {
  const { interactionsController: { stopDrag, setPointerMoved } } = chart;

  if (!pointer.down) stopDrag(false);

  setPointerMoved(pointer);
}

/**
 * Reports pointer movement and updates the cursor and hover state.
 *
 * **The early exit is the interesting part.** While dragging nodes, the pointer often leaves the node it grabbed —
 * and hit-testing would then report whatever is underneath, so the event would name a different item mid-drag. When
 * a node drag is in progress and the originally pressed id is among the dragged ids, the event is re-pointed at that
 * id and the cursor and hover are left alone. Without this, dragging a node across the chart would flicker the
 * cursor and fire hover events for everything it passed over.
 *
 * Cursor selection, for anything else:
 *
 *   - **a path-routed link** gets `pointer`, since it cannot be reshaped by dragging
 *   - **anything else with an item** gets its item cursor
 *   - **an id with no item** is a widget, so the overlays decide
 *
 * PRESERVED DEVIATION (GAPS §5). The artifact's cursor expression is
 * `"node" !== t.type && e ? e ? "pointer" : f : Bx(...)`, whose inner ternary is unreachable — it is only evaluated
 * when `e` is already truthy, so it always yields `"pointer"`. Simplified here, with the redundancy noted rather
 * than reproduced.
 */
export function handleHoverMove(pointer, chart) {
  const {
    controller: { options },
    interactionsController: { getActiveDragger, updateCursor, deferHover },
    model: { getByID },
    overlays,
    events,
  } = chart;

  const active = getActiveDragger();

  const draggingThePressedNode = active
    && active.type === 'node'
    && active.getDragIds
    && pointer.lastDownId
    && active.getDragIds().indexOf(idWithoutSuffix(pointer.lastDownId)) > -1;

  if (draggingThePressedNode) {
    // Keep the event pointed at what was grabbed, not at whatever is under the pointer now.
    const repointed = { ...pointer, id: pointer.lastDownId };
    events.fire('pointer-move', createItemEvent(repointed, chart));
    return;
  }

  const payload = createItemEvent(pointer, chart);
  events.fire('pointer-move', payload);

  const id = payload.id;
  let cursor = null;

  if (id) {
    const item = getByID(id);
    if (item) {
      const routed = linkIsPathRouted(item, options());
      cursor = item.type !== 'node' && routed
        ? 'pointer'
        : cursorForItem(payload.id, payload.subItem);
    } else {
      // An id with no item is a widget the overlays own.
      cursor = overlays.getCursor(id);
    }
  }

  // Mid-drag the cursor belongs to the dragger, so it is not touched.
  if (!active) {
    updateCursor(cursor);
    deferHover(payload);
  }
}

/** Reports a pointer release. */
export function handlePointerUpEvent(pointer, chart) {
  chart.events.fire('pointer-up', createItemEvent(pointer, chart));
}

/**
 * Builds a preventable wheel event.
 *
 * `defaultPrevented` is a getter over a closed-over flag, so a listener cannot set it directly — only
 * `preventDefault()` can, matching how DOM events behave and how the other payloads in this codebase work.
 */
export function createWheelEvent(wheel) {
  const { x, y, deltaX, deltaY, deltaMode, modifierKeys } = wheel;

  let prevented = false;

  return {
    deltaX,
    deltaY,
    x,
    y,
    deltaMode,
    modifierKeys,
    get defaultPrevented() { return prevented; },
    preventDefault() { prevented = true; },
  };
}

/**
 * Handles the wheel: zoom the view, unless a listener or map mode says otherwise.
 *
 * **The sign is inverted for the legacy bus and the view.** A positive `deltaY` means scrolling *down*, which should
 * zoom *out*, so both consumers receive `-deltaY`.
 *
 * **Map mode reverses the whole policy.** Normally the chart consumes the wheel and calls `preventDefault()` so the
 * page does not scroll. In map mode the underlying map wants the wheel, so when the event is *prevented* the chart
 * calls `stopImmediatePropagation()` to keep the map from seeing it — and when it is *not* prevented, the chart does
 * nothing at all and lets the map handle it.
 *
 * A normalised wheel (a trackpad, reporting many small deltas) has its resulting zoom pushed as an animation so the
 * motion is smooth; a discrete wheel click applies immediately.
 */
export function handleWheel(wheel, chart) {
  const { events, getView, controller, legacyEvents } = chart;
  const { x, y, deltaY, isNormalised } = wheel;

  const payload = createWheelEvent(wheel);

  // Legacy listeners receive the inverted delta, matching the zoom direction.
  const refused = legacyEvents.trigger('mousewheel', -deltaY, x, y);

  events.fire('wheel', payload);

  if (payload.defaultPrevented || refused) {
    // In map mode, being prevented means keeping the map from seeing it either.
    if (controller.isMapMode()) wheel.wheelEvent.stopImmediatePropagation();
    return;
  }

  // Not prevented and in map mode: leave it entirely to the map.
  if (controller.isMapMode()) return;

  wheel.wheelEvent.preventDefault();

  if (Math.abs(deltaY)) {
    const animation = getView().wheelToPosition(-deltaY, x, y, isNormalised);
    if (isNormalised) controller.pushAnimation(animation);
  }

  controller.render(0);
}

/**
 * Attaches every input handler to the event source.
 *
 * Two pieces of state are threaded across handlers:
 *
 *   - **`pressWasValid`** — set true on every press, and set from `handleContextMenu`'s return value on a
 *     context menu. **Read the polarity carefully, because the name suggests the opposite of what happens.**
 *     `handleContextMenu` returns `payload.defaultPrevented`, so a context menu a listener *consumed* sets the
 *     flag TRUE and the synthetic click that follows is acted on; an *unconsumed* one sets it FALSE and swallows
 *     that click. Faithful to the artifact — `Ox` at 14526 is `r = bx(t, e)`, `bx` at 14320 ends
 *     `return l.defaultPrevented`, and the click gate at 14538 is `r && yx(t, e)`.
 *
 *     An earlier version of this comment described the intended behaviour instead — "false when a context menu
 *     consumed it … which is what stops a right-click's synthetic click from selecting something" — which is
 *     backwards in both directions and reads as licence to "fix" the assignment. The code is not the defect
 *     here; the comment was. Both branches are pinned in `suite-input.mjs`, so changing the behaviour is
 *     possible but has to be deliberate: the repair could be negating the assignment or changing what
 *     `handleContextMenu` returns, and those differ in what a listener sees.
 *   - **`gestureStartZoom`** — captured when a gesture begins, because each `gesturechange` reports scale relative
 *     to the gesture's start rather than to the previous frame.
 *
 * `pointercancel` deliberately bypasses the lock gate: a cancelled pointer must always tear down its drag, or a
 * chart locked mid-drag would be stuck with one running.
 *
 * `gestureend` is attached with an empty handler. Kept as found — it makes the set of handled gestures explicit, and
 * removing it would change nothing except the reader's expectations.
 *
 * @param {{on: Function}} source
 * @param {object} chart
 */
export function wireInputHandlers(source, chart) {
  const { controller: { lock } } = chart;

  /** Wraps a handler so a locked chart ignores it. */
  const unlessLocked = handler => (...args) => {
    if (lock()) return;
    handler(...args);
  };

  let gestureStartZoom;
  let pressWasValid = true;

  source.on('pointerdown', unlessLocked((pointer) => {
    pressWasValid = true;
    handlePointerDown(pointer, chart);
  }));

  source.on('contextmenu', unlessLocked((pointer) => {
    // A consumed context menu invalidates the click that follows it.
    pressWasValid = handleContextMenu(pointer, chart);
  }));

  source.on('pointerup', unlessLocked(pointer => handlePointerUpEvent(pointer, chart)));
  source.on('pointermove', unlessLocked(pointer => handlePointerMoveRaw(pointer, chart)));

  // Not gated: a cancelled pointer must always tear down its drag.
  source.on('pointercancel', () => {
    chart.interactionsController.stopDrag(false);
  });

  source.on('click', unlessLocked((pointer) => {
    if (pressWasValid) handleClick(pointer, chart);
  }));

  source.on('doubleclick', unlessLocked(pointer => handleDoubleClick(pointer, chart)));

  source.on('dragstart', unlessLocked(pointer => handleDragStart(pointer, chart)));
  source.on('dragmove', unlessLocked(pointer => handleDragMove(pointer, chart)));
  source.on('dragend', unlessLocked(pointer => handlePointerUp(pointer, chart)));

  source.on('wheel', unlessLocked(wheel => handleWheel(wheel, chart)));

  source.on('keydown', unlessLocked(keyPress => handleKeyDown(keyPress, chart)));
  source.on('keyup', unlessLocked(keyPress => handleKeyUp(keyPress, chart)));

  // Not gated: the starting zoom must be captured even if the chart is locked, or a later
  // unlock mid-gesture would scale against nothing.
  source.on('gesturestart', (gesture) => {
    gestureStartZoom = stopDragAndReadZoom(gesture, chart);
  });

  source.on('gesturechange', unlessLocked(
    gesture => applyGesture(gesture, chart, gestureStartZoom),
  ));

  // Intentionally empty; see the note above.
  source.on('gestureend', () => {});
}

/** Exposed for tests and for callers that need the raw hover handler. */
export { GRAB_CURSOR };
