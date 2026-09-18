/**
 * The shared mechanics of a drag in progress.
 *
 * A drag is owned by a **dragger** — an object supplied by whichever gesture started it (moving
 * nodes, creating a link, lassoing). This module holds the parts every dragger needs: converting
 * pointer movement into world-space deltas, edge-of-viewport auto-scrolling, firing `drag-move`
 * and `drag-over`, and temporarily excusing an item from hit testing.
 *
 * Refactored from the minified bundle:
 *   lp -> panAtBoundaryEnabled   cp -> maybeScrollDuringDrag   up -> handleDragMove
 *   dp -> fireDragOver           fp -> dragDelta               hp -> setHitTestingDisabled
 */

import { idWithoutSuffix } from '../chart/coreUtils.js';
import { createItemEvent } from '../core/eventPayloads.js';

/**
 * Whether dragging towards the edge of the viewport should scroll the chart.
 *
 * Two independent settings have to agree. `dragPan` is the master switch for pan-by-drag; the
 * per-drag `panAtBoundary` can opt out of just the auto-scroll part while leaving dragging itself
 * enabled. Absent drag options mean "no objection", so the master switch alone decides.
 */
export function panAtBoundaryEnabled(options) {
  const boundaryPanOptedOut = options.drag && !options.drag.panAtBoundary;
  const dragPanDisabled = !options.dragPan;
  return !(boundaryPanOptedOut || dragPanDisabled);
}

/**
 * Scrolls the view if the pointer has reached the edge, when the dragger allows it.
 *
 * `onMove` is handed to the view rather than called here: once auto-scrolling starts it repeats
 * every frame, and the drag has to keep updating as the world slides beneath a stationary pointer.
 * The returned animation is pushed onto the controller to drive that.
 *
 * @returns {boolean} true if scrolling took over, meaning the caller should *not* also apply the
 *   move itself
 */
export function maybeScrollDuringDrag(pointer, dragger, chart, onMove) {
  const { controller, getView } = chart;
  const options = controller.options();

  if (dragger.scrollable && panAtBoundaryEnabled(options)) {
    const animation = getView().maybeScroll(pointer, dragger, onMove);
    if (animation) {
      controller.pushAnimation(animation);
      return true;
    }
  }
  return false;
}

/**
 * Advances the active drag for one pointer move.
 *
 * Ignores non-primary pointers, so a second finger during a drag does not fight the first.
 *
 * @param {object} chart needs `events` and `interactionsController`
 */
export function handleDragMove(pointer, chart) {
  const { events, interactionsController } = chart;

  const dragger = interactionsController.getActiveDragger();
  if (!dragger || !pointer.isPrimary) return;

  const { x, y } = pointer;

  // Snapshotted once, not per frame: the set of items being dragged is fixed when the drag
  // starts, and auto-scrolling can invoke the callback many times.
  const dragIds = dragger.getDragIds ? dragger.getDragIds() : [];

  const applyMove = (movedPointer) => {
    // Re-fetched rather than closed over, because a dragger can hand off mid-drag.
    const current = interactionsController.getActiveDragger();
    if (!current) return;

    current.dragMove(movedPointer);

    /*
     * The reported id is the one captured at pointer-down, not whatever is under the cursor now.
     * Mid-drag the pointer is usually somewhere else entirely, but a `drag-move` handler wants to
     * know what is being dragged, so the origin id is restored before the event is built.
     */
    pointer.id = pointer.lastDownId ?? null;

    const event = createItemEvent(pointer, chart, {
      dragIds: [...dragIds],
      // DEVIATION PRESERVED (GAPS.md §5): `type` comes from the dragger captured on entry, while
      // `dragMove` and `getCursor` go to the re-fetched current one. On a mid-drag handoff the
      // event reports the outgoing dragger's type. Left as found — no evidence of intent either
      // way, and changing it would alter the payload user handlers observe.
      type: dragger.type,
    });
    events.fire('drag-move', event);

    // The original pointer position, not the possibly-scrolled one: the cursor is chosen by where
    // the user's finger is.
    interactionsController.updateCursor(current.getCursor(x, y));
  };

  // If auto-scrolling took over it will drive `applyMove` per frame; otherwise apply it once.
  maybeScrollDuringDrag(pointer, dragger, chart, applyMove) || applyMove(pointer);
}

/**
 * Fires `drag-over` when the item beneath the pointer changes, and reports what it now is.
 *
 * Edge-triggered: the caller threads the previous result back in as `previousOverId` so the event
 * fires once per item entered rather than once per frame.
 *
 * CORRUPTION FIXED (GAPS.md §2b, line 9180). The guard read `if ("arrange" === u)`, comparing the
 * hovered id against a literal method name. `"arrange"` decodes to `e[0]` — element 0 of the local
 * `dragIds`. So the intent is *skip the dragged item itself*: dragging a node inevitably hovers
 * over that node, and reporting a drag-over onto the very thing being dragged is meaningless. As
 * written the check could never be true, so `drag-over` fired for the dragged item, and returning
 * its id also clobbered the edge-trigger state — suppressing the *next* genuine drag-over onto it.
 *
 * Note the artifact tests only `dragIds[0]`, not the whole set, so with a multi-item drag the
 * secondary items still report drag-over. Preserved: that is what the index says.
 *
 * @returns {string|undefined} the id now hovered, to be passed back next call
 */
export const fireDragOver = (type, dragIds, pointer, previousOverId, events, legacyEvents, chart) => {
  const { id, x, y } = pointer;
  const overId = idWithoutSuffix(id);

  if (dragIds[0] === overId) return previousOverId;

  if (overId !== previousOverId) {
    const event = createItemEvent(pointer, chart, { dragIds: [...dragIds], type });
    const { subItem } = event;

    legacyEvents.trigger('dragover', overId, x, y, subItem.subId || null);
    events.fire('drag-over', event);
  }

  return overId;
};

/**
 * How far the drag has travelled in world coordinates, from its origin.
 *
 * Screen distance is not enough: at half zoom a 100px drag moves an item 200 world units, so both
 * ends are converted before subtracting. A missing view means coordinates are already world-space.
 *
 * Reports no movement until the gesture has been recognised as a drag, so the slop before the drag
 * threshold does not leak in as an initial jump.
 *
 * @param {?object} view
 * @param {{x: number, y: number, dragging: {started: boolean}}} pointer
 * @param {{x: number, y: number}} origin in world coordinates
 */
export function dragDelta(view, pointer, origin) {
  const { x, y, dragging: { started } } = pointer;
  if (!started) return { dx: 0, dy: 0 };

  const worldX = view ? view.viewToWorldX(x) : x;
  const worldY = view ? view.viewToWorldY(y) : y;

  return { dx: worldX - origin.x, dy: worldY - origin.y };
}

/**
 * Excuses an item from hit testing, or restores it.
 *
 * Used while dragging so the item under the cursor does not shadow whatever is beneath it — a
 * link being created needs to find its target, and the dragged node itself is in the way. Marks
 * the item dirty so the change reaches the render pass.
 */
export function setHitTestingDisabled(model, id, disabled) {
  const item = model.getByID(id);
  if (item) {
    item._disableHitTesting = disabled;
    model.setDirty(id);
  }
}
