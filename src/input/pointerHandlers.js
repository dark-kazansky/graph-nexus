/**
 * Translating raw pointer and gesture events into chart behaviour.
 *
 * Every handler here follows the same three-part shape, and it is worth understanding once rather than nine times:
 *
 *   1. **Build a payload** with `createItemEvent`, which resolves what was under the pointer.
 *   2. **Fire the modern event**, giving listeners a chance to call `preventDefault`.
 *   3. **Do the default thing**, unless prevented — and separately notify the legacy bus, which uses positional
 *      arguments and a return value of `true` to mean "refused".
 *
 * The two buses are not interchangeable. The legacy bus can *veto* an action by returning truthy; the modern one
 * communicates the same thing through `defaultPrevented` on the payload. Several handlers check both.
 *
 * A recurring subtlety is the **fake dragger**: a dragger created on pointer-down but not yet promoted to active.
 * If a click or context menu arrives before any movement, the fake dragger has to be stopped and cleared, or it
 * would linger and capture the next gesture.
 *
 * Refactored from the minified bundle:
 *   px -> handlePointerDown     mx -> updateSelectionFromClick   yx -> handleClick
 *   bx -> handleContextMenu     xx -> handleDoubleClick          vx -> handlePointerUp
 *   Ax -> inertDragger          wx -> draggerForRequestedType    Mx -> handleDragStart
 *   Ix -> defaultDragOptions    Ex -> applyGesture               kx -> stopDragAndReadZoom
 */

import { applyDefaults, idWithoutSuffix } from '../chart/coreUtils.js';
import { createItemEvent, createKeyEvent } from '../core/eventPayloads.js';
import { handleDragMove } from '../core/dragInteraction.js';
import { alsoDragFromLegacyRequest, nodeMoveDragger } from '../draggers/nodeMoveDragger.js';
import { marqueeDragger } from '../draggers/marqueeDragger.js';
import { viewPanDragger } from '../core/viewPanDragger.js';
import { chooseDraggerKind, createDragger } from '../draggers/resizeDragger.js';

/** The right mouse button, which never starts or stops a drag. */
const SECONDARY_BUTTON = 2;

/** The primary button, the only one that acts. */
const PRIMARY_BUTTON = 0;

/** Drag options before anything narrows them. */
export function defaultDragOptions() {
  return {
    dragCombos: true,
    alsoDrag: [],
    horizontalMovement: true,
    verticalMovement: true,
  };
}

/**
 * A dragger that does nothing but track the pointer.
 *
 * Used when a press should be *captured* but has no behaviour — without it the press would fall through to whatever
 * is underneath, and releasing it would not cancel scrolling. `type: null` marks it as inert, and it reports no drag
 * ids so nothing is considered to be moving.
 */
export function inertDragger(pointerProps, chart) {
  let lastProps = pointerProps;

  return {
    type: null,
    rebuild: 0,
    direction: { horizontalMovement: true, verticalMovement: true },
    dragMove: (props) => { lastProps = props; },
    getCursor: () => 'pointer',
    setLastProps: (props) => { lastProps = props; },
    getLastProps: () => lastProps,
    endDrag() { chart.getView().cancelScroll(); },
    getDragIds: () => [],
    scrollable: false,
  };
}

/**
 * Updates the selection for a click, honouring the additive modifiers.
 *
 * Four cases:
 *
 *   - **Clicking an unselected item with no modifier** clears the selection and selects it.
 *   - **Clicking a selected item** leaves the selection alone, so a click-drag on a multi-selection does not
 *     collapse it to one item.
 *   - **With a modifier and a non-empty selection**, the selection is extended — `consistentCtrl` toggles, `shift`
 *     adds.
 *   - **Clicking empty space** clears, but only if something was selected; the `true` argument marks it as an
 *     implicit clear rather than a user request.
 *
 * @param {string|null} id
 * @param {{selection: object}} model
 * @param {object} payload
 */
export function updateSelectionFromClick(id, { selection }, payload) {
  const { modifierKeys: { consistentCtrl, shift } } = payload;

  const alreadySelected = id && selection.has(id);
  const additive = (shift || consistentCtrl) && !selection.isEmpty();

  if (id === null && !additive) {
    if (!selection.isEmpty()) selection.clear();
    return;
  }

  // Neither already selected nor extending: start a fresh selection.
  if (!alreadySelected && !additive) selection.clear(true);

  if (!id) return;

  if (consistentCtrl) selection.toggle(id);
  else selection.add(id);
}

/**
 * Handles a pointer going down: notify, then create a dragger if the chart is unlocked.
 *
 * The lock is checked **twice**, before and after creating the dragger, because a listener on the down event may
 * lock the chart. Without the second check a dragger created a moment earlier would survive the lock.
 *
 * The legacy `click` is fired here rather than on the click event, for mouse input only — legacy consumers expect it
 * on press.
 */
export function handlePointerDown(pointer, chart) {
  const {
    events, controller, interactionsController, legacyEvents, overlays,
  } = chart;

  const { id, button, pointerType } = pointer;
  const payload = createItemEvent(pointer, chart);

  events.fire('pointer-down', payload);

  const { id: payloadId, subItem } = payload;
  const subId = subItem.subId || null;

  if (pointerType === 'mouse') {
    legacyEvents.trigger('mousedown', payloadId, pointer.x, pointer.y, button, subId);
  } else {
    legacyEvents.trigger('touchdown', payloadId, pointer.x, pointer.y, subId);
  }

  let dragger = null;

  if (button === PRIMARY_BUTTON && !controller.lock()) {
    dragger = createDragger(chart, id, pointer, subItem, {}, controller.inMapMode());
    if (id && !dragger) dragger = overlays.createDragger(id, pointer);
    interactionsController.setFakeDragger(dragger);
  }

  // A listener may have locked the chart, so discard anything just created.
  if (controller.lock()) {
    interactionsController.stopDrag(false);
    interactionsController.setFakeDragger(null);
  }

  if (pointer.pointerType === 'mouse' && button !== SECONDARY_BUTTON) {
    legacyEvents.trigger('click', payloadId, pointer.x, pointer.y, pointer.button, subId);
  }

  legacyEvents.suppress(false);
}

/**
 * Handles a click: fire it, update the selection, and clear any fake dragger.
 *
 * Returns early if a real drag is in progress — a click at the end of a drag is not a click.
 *
 * The selection is only updated for a **primary** pointer, and only when the click was not prevented. Note the
 * guard: an id that resolves to no item still updates the selection, which is how clicking a widget that is not a
 * model item clears the selection rather than being ignored.
 */
export function handleClick(pointer, chart) {
  const {
    events, legacyEvents, model, overlays,
    interactionsController: { getActiveDragger, getFakeDragger, setFakeDragger, stopDrag },
  } = chart;

  const { id, button, isPrimary, x, y } = pointer;

  if (getActiveDragger() && pointer.dragging.started) return;

  const payload = createItemEvent(pointer, chart);
  events.fire('click', payload);

  if (!payload.defaultPrevented && isPrimary) {
    const item = payload.id ? model.getByID(payload.id) : null;
    if (item || !payload.id) updateSelectionFromClick(payload.id, model, payload);
    if (id && button === PRIMARY_BUTTON) overlays.doclick(id, x, y);
  }

  const fake = getFakeDragger();
  if (fake && pointer.validDownEvent && !getActiveDragger()
    && pointer.button !== SECONDARY_BUTTON) {
    stopDrag(false, fake);
  }
  setFakeDragger(null);

  // Non-mouse input gets its legacy click here, since there was no press-time click.
  if (pointer.pointerType !== 'mouse') {
    legacyEvents.trigger('click', payload.id, pointer.x, pointer.y, pointer.button,
      payload.subItem.subId || null);
  }
}

/**
 * Handles a context menu, returning whether a listener prevented the default.
 *
 * CORRUPTION FIXED (GAPS §2). The artifact reads `r(null, [])`, where `r` is `stopDrag` — which takes
 * `(cancelled, dragger)`, so `stopDrag(null, [])` would try to stop an array. `setFakeDragger` is destructured in
 * this function and **otherwise never used**, the dead-binding proof used at the other `X(t, [])` sites. The sibling
 * handlers `handlePointerDown` and `handleClick` both call `setFakeDragger(null)` at exactly this point.
 */
export function handleContextMenu(pointer, chart) {
  const {
    events, legacyEvents,
    interactionsController: { getActiveDragger, stopDrag, getFakeDragger, setFakeDragger },
  } = chart;

  const payload = createItemEvent(pointer, chart);
  events.fire('context-menu', payload);

  const fake = getFakeDragger();
  if (fake && pointer.validDownEvent && !getActiveDragger()
    && pointer.button !== SECONDARY_BUTTON) {
    stopDrag(false, fake);
  }
  setFakeDragger(null);

  legacyEvents.trigger('contextmenu', payload.id, pointer.x, pointer.y,
    payload.subItem.subId || null);

  return payload.defaultPrevented;
}

/**
 * Handles a double click: zoom in on empty space, or let the combo controller act on an item.
 *
 * Both buses can veto. The legacy `dblclick` is fired *before* the modern one and its refusal is combined with
 * `defaultPrevented`, so either can suppress the default.
 */
export function handleDoubleClick(pointer, chart) {
  const {
    controller: { combo, zoomIn },
    interactionsController: { getActiveDragger },
    model, events, legacyEvents,
  } = chart;

  if (getActiveDragger() && pointer.dragging.started) return;

  const { x, y, button } = pointer;
  const payload = createItemEvent(pointer, chart);
  const { id, subItem } = payload;

  const isPrimary = button === PRIMARY_BUTTON;
  const refused = isPrimary
    && legacyEvents.trigger('dblclick', id, x, y, subItem.subId ?? null);

  events.fire('double-click', payload);

  if (payload.defaultPrevented || refused || !isPrimary) return;

  if (id === null) zoomIn(true);
  else if (model.getByID(id)) combo.internalUse.dblclick(id);
}

/** Handles a pointer release: record the final position on the active dragger, then stop it. */
export function handlePointerUp(pointer, chart) {
  const { interactionsController: { stopDrag, getActiveDragger } } = chart;

  const active = getActiveDragger();
  if (active) active.setLastProps(pointer);

  stopDrag(false);
}

/**
 * Builds the dragger a listener explicitly asked for by setting a drag type.
 *
 * Only three types can be requested. Note a requested `'node'` uses the *item* from the drag options rather than
 * whatever was under the pointer, which is what lets a listener redirect the drag onto a different node.
 */
export function draggerForRequestedType(type, dragOptions, chart, pointer) {
  const model = chart.model;

  if (dragOptions.type === 'node') return nodeMoveDragger(chart, pointer, dragOptions);
  if (type === 'marquee') return marqueeDragger(chart, pointer);
  if (type === 'pan') return viewPanDragger(chart, pointer, model.selection.clear);

  return null;
}

/**
 * Handles the beginning of a drag: decide what is being dragged, let listeners adjust it, then commit.
 *
 * This is the most involved handler, because listeners are given two chances to intervene. The `drag-start` payload
 * carries a `setDragOptions` callback they may call to change the drag *type* or its options; and if they prevent
 * the default, an already-created fake dragger can still supply a legacy drag request.
 *
 * Three early exits, in order:
 *
 *   - the item is mid-transfer between charts, or more than one pointer is down
 *   - a create-link drag is already active, before listeners run
 *   - a create-link drag became active *because* of them
 *
 * The last two are separate checks against the same condition, deliberately: a listener may itself start a
 * create-link drag, and in that case the movement still has to be forwarded.
 */
export function handleDragStart(pointer, chart) {
  const {
    events, model, overlays, controller, interactionsController, legacyEvents,
  } = chart;

  const { id, button } = pointer;
  const itemId = idWithoutSuffix(id);

  if ((itemId && model.isTransferring(itemId)) || pointer.pointers.length > 1) return;

  const fake = interactionsController.getFakeDragger();

  /** A type a listener asked for, if any. */
  let requestedType;
  let dragOptions = defaultDragOptions();

  if (interactionsController.getActiveDragger()?.type === 'create-link') return;

  const payload = createItemEvent(pointer, chart, {
    dragIds: null,
    setDragOptions: (options) => {
      const merged = { ...options };
      if (merged.type === 'marquee' || merged.type === 'node' || merged.type === 'pan') {
        requestedType = merged.type;
      }
      dragOptions = applyDefaults(merged, dragOptions);
    },
    type: null,
  });

  payload.type = chooseDraggerKind(
    chart, id, model.getByID(itemId), payload.subItem, button, controller.inMapMode(),
  );

  // Building a dragger just to enumerate the ids would otherwise fire legacy events.
  legacyEvents.suppress(true);
  const provisional = createDragger(
    chart, id, pointer, payload.subItem, dragOptions, controller.inMapMode(),
  );
  payload.dragIds = provisional?.getDragIds ? [...provisional.getDragIds()] : [];
  legacyEvents.suppress(false);

  events.fire('drag-start', payload);

  // A listener may have started a create-link drag; the movement still has to be forwarded.
  if (interactionsController.getActiveDragger()?.type === 'create-link') {
    handleDragMove(pointer, chart);
    return;
  }

  const { x, y, defaultPrevented } = payload;

  let dragger = null;
  legacyEvents.suppress(true);

  if (requestedType) {
    dragger = draggerForRequestedType(requestedType, dragOptions, chart, pointer);
  } else if (!defaultPrevented && fake) {
    // A legacy listener may describe the drag through the older request shape.
    const request = fake.getLegacyDragStartRequest && fake.getLegacyDragStartRequest();
    if (request) {
      dragOptions = {
        alsoDrag: Object.keys(alsoDragFromLegacyRequest(request)),
        dragCombos: request.combos ?? true,
        horizontalMovement: request.x ?? true,
        verticalMovement: request.y ?? true,
      };
    }
    dragger = createDragger(
      chart, id, pointer, payload.subItem, dragOptions, controller.inMapMode(),
    );
  }

  if (id && !dragger) dragger = overlays.createDragger(id, pointer);

  // Capture the press even when nothing wants it, so it does not fall through.
  if (!dragger) dragger = inertDragger(pointer, chart);

  interactionsController.setActiveDragger(dragger);
  interactionsController.updateCursor(dragger.getCursor(x, y));

  legacyEvents.suppress(false);
  handleDragMove(pointer, chart);
}

/**
 * Applies a touch gesture: pinch to zoom, then pan by the movement.
 *
 * Zooming only happens with **exactly two** pointers — a three-finger gesture reports a scale, but treating it as a
 * pinch would fight the pan. The pan is applied regardless of pointer count.
 *
 * The zoom is applied about the gesture centre so the content under the fingers stays put.
 */
export function applyGesture(pointer, chart, zoomFactor) {
  if (!pointer.gesture) return;

  const { gesture: { scale, dx, dy, centreX, centreY }, pointers } = pointer;
  const view = chart.getView();

  if (pointers.length === 2) view.zoomToPosition(scale * zoomFactor, centreX, centreY);

  view.panBy(dx, dy, false);
  chart.controller.render(0);
}

/** Ends any drag and reports the current zoom, for a gesture that is finishing. */
export function stopDragAndReadZoom(pointer, chart) {
  chart.interactionsController.stopDrag(false);
  return chart.getView().zoom();
}

/** Re-exported so keyboard handling can share the payload builder. */
export { createKeyEvent };
