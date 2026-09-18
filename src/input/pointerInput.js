/**
 * Pointer, gesture, wheel and keyboard input for the chart canvas.
 *
 * Wraps the DOM Pointer Events API and turns it into the higher-level vocabulary
 * the chart actually wants: click, doubleclick, dragstart/dragmove/dragend,
 * gesturestart/gesturechange/gestureend, contextmenu and a normalised wheel.
 *
 * Three things make this more than a thin wrapper:
 *
 *  - **Hit testing is folded in.** Every pointer carries the id of whatever is
 *    under it, so a click is only reported when press and release land on the
 *    *same* item. Dragging off a node and releasing elsewhere is not a click.
 *  - **Pointers are listened for twice**, on the element and on the document. The
 *    global pair keeps a drag alive after the pointer leaves the canvas, which is
 *    the common case when flinging the view around.
 *  - **Wheel deltas are normalised**, because the same physical scroll produces
 *    wildly different numbers across browsers and devices.
 *
 * Refactored from the minified bundle:
 *   pd -> PointerInput   gd -> createGestureState   md -> updatePointerState
 *   yd -> createPointerState   bd -> buttonIndexFor   xd -> elementRelativePoint
 *   fd -> platformCtrlKey   hd -> preventDefault   ld -> BUTTON_BY_BITMASK
 *   cd/ud -> MOUSE/TOUCH_DRAG_THRESHOLD_PX   dd -> DOUBLE_CLICK_WINDOW_MS
 */

import { EventEmitter } from '../core/events.js';

/**
 * `PointerEvent.buttons` is a bitmask; `PointerEvent.button` is an index. This
 * maps the mask back to the index, because the mask is the reliable one during a
 * drag while the index is only meaningful on press and release.
 *
 * Note 4 (middle) maps to 1 and 2 (right) maps to 2, matching the DOM's own
 * `button` numbering rather than the bit order. A combination such as 3
 * (left+right) is deliberately absent and resolves to -1, i.e. "no single button".
 */
const BUTTON_BY_BITMASK = new Map([
  [0, -1],
  [1, 0],
  [4, 1],
  [2, 2],
  [8, 3],
  [16, 4],
  [32, 5],
]);

/** How far a pointer must travel before it counts as a drag, not a click. */
const MOUSE_DRAG_THRESHOLD_PX = 5;
/** Higher for touch, because a fingertip never holds perfectly still. */
const TOUCH_DRAG_THRESHOLD_PX = 9;

/** Maximum gap between two clicks for them to be one double-click. */
const DOUBLE_CLICK_WINDOW_MS = 500;

/** How long a touch must be held to stand in for a right-click. */
const LONG_PRESS_MS = 1000;

/**
 * Wheel deltas of exactly these magnitudes, or any non-pixel delta mode, indicate
 * a notched wheel rather than a trackpad.
 */
const NOTCHED_WHEEL_DELTAS = [100, 120];
/** One notch, once normalised. */
const NORMALISED_NOTCH_DELTA = 60;
/** Trackpad deltas are clamped to this, to stop a fast flick zooming absurdly. */
const MAX_TRACKPAD_DELTA = 100;

/** Two fingers are the fewest that make a gesture. */
const MIN_GESTURE_POINTERS = 2;

const POINTER_EVENT_TYPES = [
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointercancel',
  'pointerout',
  'pointerleave',
  'pointerenter',
];

/**
 * macOS uses Command where other platforms use Control.
 *
 * Callers get both the literal `ctrl` and a `consistentCtrl` that means "the
 * platform's own modifier key", so shortcuts can be written once.
 */
export function platformCtrlKey(ctrlKey, metaKey) {
  return typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' ? metaKey : ctrlKey;
}

export function preventDefault(event) {
  event.preventDefault();
}

/** A pinch/pan gesture's accumulated state, relative to when it began. */
export function createGestureState() {
  return {
    centreX: 0,
    centreY: 0,
    translateX: 0,
    translateY: 0,
    pinchLength: 0,
    scale: 1,
    dx: 0,
    dy: 0,
  };
}

/**
 * Which button an event refers to, as an index.
 *
 * On `pointerup` the mask has already cleared while `button` still names the
 * button that was released, so an empty mask alongside a named button is read as
 * the primary button.
 *
 * @returns {number} -1 when no single button applies
 */
export function buttonIndexFor({ buttons, button }) {
  let mask = buttons;
  if (button >= 0 && mask <= 0) mask = 1;
  const index = BUTTON_BY_BITMASK.get(mask);
  return index !== null && index !== undefined ? index : -1;
}

/** Event coordinates relative to an element's top-left corner, in CSS pixels. */
export function elementRelativePoint(element, event) {
  const bounds = element.getBoundingClientRect();
  return {
    x: Math.round(event.clientX - bounds.left),
    y: Math.round(event.clientY - bounds.top),
  };
}

function modifierKeysOf({ altKey, metaKey, shiftKey, ctrlKey }) {
  return {
    alt: altKey,
    meta: metaKey,
    shift: shiftKey,
    ctrl: ctrlKey,
    consistentCtrl: platformCtrlKey(ctrlKey, metaKey),
  };
}

/** Fresh tracking state for a pointer we have not seen before. */
export function createPointerState(event, element, isGlobalEvent) {
  const { x, y } = elementRelativePoint(element, event);
  const button = buttonIndexFor(event);

  return {
    button,
    id: null,
    pointerEvent: event,
    down: button > -1,
    dragging: { started: false, startX: x, startY: y },
    isPrimary: event.isPrimary,
    modifierKeys: modifierKeysOf(event),
    pointerType: event.pointerType,
    pointerId: event.pointerId,
    timestamp: event.timeStamp,
    x,
    y,
    isGlobalEvent,
    pointers: [],
    // Only a genuine press starts a valid interaction; a move or an enter does not.
    validDownEvent: event.type === 'pointerdown',
  };
}

/**
 * Folds a new event into an existing pointer's state, in place.
 *
 * `validDownEvent` is the interesting one: it stays true only while the pointer
 * remains pressed, so a pointer that entered the element mid-drag from elsewhere
 * never becomes draggable. It is deliberately *not* cleared on `pointerup`, since
 * the click logic still needs to know the release followed a real press.
 */
export function updatePointerState(pointer, event, element, isGlobalEvent) {
  const { type, button } = event;
  const { x, y } = elementRelativePoint(element, event);

  pointer.isGlobalEvent = isGlobalEvent;
  pointer.pointerEvent = event;

  if (type !== 'pointerup') {
    // `button` is -1 for a plain move, which must not overwrite the held button.
    if (button >= 0) pointer.button = buttonIndexFor(event);
    pointer.down = pointer.button > -1;
    pointer.validDownEvent = (pointer.validDownEvent || type === 'pointerdown') && pointer.down;
  } else {
    pointer.down = false;
  }

  pointer.modifierKeys = modifierKeysOf(event);
  pointer.x = x;
  pointer.y = y;
  pointer.timestamp = event.timeStamp;

  // DEAD GUARD, PRESERVED (GAPS.md §5): `createPointerState` always sets
  // `startX`, so this never fires. Kept because removing it would be a guess
  // about which of the two is the intended origin.
  const dragging = pointer.dragging;
  if (pointer.validDownEvent && dragging.startX === undefined) {
    dragging.startX = x;
    dragging.startY = y;
  }
}

export class PointerInput {
  /**
   * @param {HTMLElement} element the canvas to listen on
   * @param {(pointer: object) => string|null} hitTest returns the id of whatever
   *   lies under a pointer, or null
   */
  constructor(element, hitTest) {
    this.pointerEvents = POINTER_EVENT_TYPES;
    this.elementEventHandlers = new Map();
    this.globalEventHandlers = new Map();
    this.lastClickId = undefined;
    this.gestureStarted = false;
    this.activePointers = new Map();
    this.element = element;
    this.hitTest = hitTest;
    this.events = new EventEmitter();
    this.gestureState = createGestureState();

    // Not initialised in the artifact; declared here so the shape is honest.
    this.doubleClickState = undefined;
    this.contextMenuTimer = undefined;
    this.normaliseWheelDelta = 0;

    this.setup();
  }

  /* ----------------------------------------------------------- listeners */

  addEventListener(type, handler, options) {
    this.element.addEventListener(type, handler, options);
    this.elementEventHandlers.set(type, handler);
  }

  addGlobalEventListener(type, handler, options) {
    document.addEventListener(type, handler, options);
    this.globalEventHandlers.set(type, handler);
  }

  setup() {
    const element = this.element;

    // Stops the browser from panning, zooming or showing tap highlights, all of
    // which would fight the chart's own gesture handling.
    element.style.touchAction = 'none';
    element.style.webkitTapHighlightColor = 'rgba(0,0,0,0)';

    this.pointerEvents.forEach(type => {
      this.addEventListener(type, this.onPointerEvent.bind(this));
    });

    // The chart raises its own context menu, and its own double-click.
    this.addEventListener('contextmenu', preventDefault);
    this.addEventListener('dblclick', preventDefault);
    this.addEventListener('keydown', this.onKeyEvent.bind(this));
    this.addEventListener('keyup', this.onKeyEvent.bind(this));
    // Legacy IE/Edge press-and-hold visual.
    this.addEventListener('MSHoldVisual', preventDefault);

    // On the document, so a drag survives the pointer leaving the canvas.
    this.addGlobalEventListener('pointerup', this.onGlobalPointerEvent.bind(this));
    this.addGlobalEventListener('pointermove', this.onGlobalPointerEvent.bind(this));

    // Not passive, because zooming must be able to cancel the page scroll.
    this.addEventListener('wheel', this.onWheelEvent.bind(this), { passive: false });
  }

  on(type, handler) {
    this.events.on(type, handler);
  }

  off(type, handler) {
    this.events.off(type, handler);
  }

  destroy() {
    this.elementEventHandlers.forEach((handler, type) => {
      this.element.removeEventListener(type, handler);
    });
    this.globalEventHandlers.forEach((handler, type) => {
      document.removeEventListener(type, handler);
    });
  }

  /* -------------------------------------------------------------- pointers */

  /**
   * Adds a pointer to the active set, evicting whatever cannot coexist with it.
   *
   * Touch is multi-pointer but must not mix with a mouse or pen; mouse and pen are
   * strictly exclusive, so a new one clears every other. Only a press or an enter
   * actually registers — a move for an untracked pointer is just hover.
   */
  addPointerIfNeeded(pointer) {
    const { pointerType, pointerId } = pointer;
    const type = pointer.pointerEvent.type;
    const active = this.activePointers;

    if (pointerType === 'touch') {
      active.forEach((other, key) => {
        if (other.pointerType !== 'touch') active.delete(key);
      });
    } else {
      active.forEach((other, key) => {
        if (other.pointerId !== pointerId) active.delete(key);
      });
    }

    if (type === 'pointerdown' || type === 'pointerenter') active.set(pointerId, pointer);
  }

  /** @returns {boolean} whether the pointer was actually removed */
  removePointerIfNeeded(pointer) {
    const { pointerId } = pointer;
    const type = pointer.pointerEvent.type;
    if (type !== 'pointerup' && type !== 'pointercancel') return false;
    return this.activePointers.delete(pointerId);
  }

  /** The active pointers, in the flat form handlers receive. */
  getTouches() {
    const touches = [];
    this.activePointers.forEach(pointer => {
      touches.push({
        id: pointer.pointerId,
        x: pointer.x,
        y: pointer.y,
        pointerType: pointer.pointerType,
      });
    });
    return touches;
  }

  /* ------------------------------------------------------------ dragging */

  /**
   * Promotes a pressed pointer to a drag once it has moved far enough, then keeps
   * reporting movement.
   *
   * The threshold exists so a slightly shaky click is still a click. Crossing it
   * also cancels the pending long-press context menu, since the user is plainly
   * dragging rather than holding still.
   *
   * `dragstart` carries `lastDownId` as its `id`: the drag belongs to whatever was
   * under the original press, not to whatever the pointer has since moved over.
   */
  startDraggingIfNeeded(pointer) {
    if (!pointer.validDownEvent) return;

    const dragging = pointer.dragging;

    if (dragging.started) {
      this.events.fire('dragmove', { ...pointer, pointers: this.getTouches() });
      return;
    }

    const threshold =
      pointer.pointerType === 'mouse' ? MOUSE_DRAG_THRESHOLD_PX : TOUCH_DRAG_THRESHOLD_PX;
    const dx = pointer.x - dragging.startX;
    const dy = pointer.y - dragging.startY;
    // The artifact floored this distance at 0.0001, which cannot affect a
    // comparison against a threshold of 5 or 9. Dropped as a no-op.
    dragging.started = Math.sqrt(dx * dx + dy * dy) > threshold;

    if (!dragging.started) return;

    clearTimeout(this.contextMenuTimer);
    this.events.fire('dragstart', {
      ...pointer,
      pointers: this.getTouches(),
      id: pointer.lastDownId || null,
    });
  }

  handleDragEnd(payload, previousPointerCount) {
    this.events.fire('dragend', payload);
    // Dropping below two pointers ends any gesture that was running.
    if (this.activePointers.size < MIN_GESTURE_POINTERS && previousPointerCount > 1) {
      this.events.fire('gestureend', payload);
    }
  }

  /* ------------------------------------------------------------ gestures */

  /** Midpoint and separation of the first two active pointers. */
  extractGestureState(state) {
    const pointers = [];
    this.activePointers.forEach(pointer => {
      pointers.push(pointer);
    });
    if (pointers.length <= 1) return;

    const [first, second] = pointers;
    state.centreX = (first.x + second.x) / 2;
    state.centreY = (first.y + second.y) / 2;
    // Floored at 1 so it is safe to divide by when computing scale.
    const dx = second.x - first.x;
    const dy = second.y - first.y;
    state.pinchLength = Math.max(1, Math.sqrt(dx * dx + dy * dy));
  }

  /**
   * Pan and zoom implied by the current two-finger arrangement.
   *
   * `this.gestureState` is the baseline the gesture is measured against. When the
   * pointer count changes the baseline is rebuilt from the *current* positions,
   * which makes `current` and the baseline the same object — so this frame reports
   * `dx: 0, dy: 0, scale: 1`. That is what stops the view jumping when a third
   * finger lands or one lifts: the gesture silently re-anchors instead.
   *
   * @returns {object|undefined} undefined when fewer than two pointers are down
   */
  calculateGesture(activePointers, previousPointerCount) {
    if (activePointers.size <= 1) return undefined;

    let current;
    if (previousPointerCount !== activePointers.size) {
      this.gestureState = createGestureState();
      this.extractGestureState(this.gestureState);
      current = this.gestureState;
    } else {
      current = createGestureState();
      this.extractGestureState(current);
    }

    const baseline = this.gestureState;
    const { centreX, centreY } = current;

    // Rounded to whole pixels so the reported translation does not drift on
    // sub-pixel jitter.
    const dx = Math.round(centreX - baseline.centreX - baseline.translateX);
    const dy = Math.round(centreY - baseline.centreY - baseline.translateY);
    baseline.translateX += dx;
    baseline.translateY += dy;

    const gesture = {
      dx,
      dy,
      centreX,
      centreY,
      scale: current.pinchLength / baseline.pinchLength,
      translateX: baseline.translateX,
      translateY: baseline.translateY,
      pinchLength: current.pinchLength,
    };
    baseline.scale = gesture.scale;
    return gesture;
  }

  /**
   * Raises gesturestart/change/end around a gesture.
   *
   * A change in pointer count ends the previous gesture and starts a new one,
   * rather than continuing with a discontinuous baseline.
   */
  handleGestures(gesture, payload, previousPointerCount) {
    if (!gesture) return;
    const count = this.activePointers.size;

    if (count >= MIN_GESTURE_POINTERS && previousPointerCount !== count) {
      if (previousPointerCount > 1) this.events.fire('gestureend', payload);
      this.events.fire('gesturestart', payload);
      this.gestureStarted = true;
    } else if (count > 1) {
      this.events.fire('gesturechange', payload);
    }
  }

  /* -------------------------------------------------------------- events */

  onKeyEvent(event) {
    const { keyCode } = event;
    this.events.fire(event.type, {
      keyboardEvent: event,
      keyCode,
      modifierKeys: modifierKeysOf(event),
    });
  }

  /**
   * Wheel input, normalised across devices.
   *
   * A notched wheel reports a fixed magnitude per click — 100 or 120 depending on
   * the browser — or uses a line/page delta mode. Those are collapsed to a single
   * notch value so one detent always means the same thing. Anything else is a
   * trackpad reporting near-continuous pixels, which is passed through but clamped
   * so a hard flick cannot zoom an unbounded amount in one event.
   *
   * `deltaX` is forwarded untouched, since horizontal scroll is used for panning
   * rather than zooming.
   */
  onWheelEvent(event) {
    const { deltaX, deltaY, deltaMode, offsetX, offsetY, button } = event;
    const magnitude = Math.abs(deltaY);

    this.normaliseWheelDelta = 0;
    let delta = 0;

    if (magnitude > 0) {
      if (NOTCHED_WHEEL_DELTAS.includes(magnitude) || deltaMode > 0) {
        this.normaliseWheelDelta = NORMALISED_NOTCH_DELTA;
      }
      const direction = deltaY > 0 ? 1 : -1;
      delta =
        this.normaliseWheelDelta > 0
          ? this.normaliseWheelDelta * direction
          : Math.min(MAX_TRACKPAD_DELTA, magnitude) * direction;
    }

    // A wheel event with no movement on either axis carries no information.
    if (Math.abs(delta) === 0 && Math.abs(deltaX) === 0) return;

    this.events.fire('wheel', {
      button,
      deltaX,
      deltaY: delta,
      deltaMode,
      modifierKeys: modifierKeysOf(event),
      isNormalised: this.normaliseWheelDelta > 0,
      x: offsetX,
      y: offsetY,
      wheelEvent: event,
    });
  }

  /**
   * Pointer events arriving on the element itself.
   *
   * `pointerdown` is the one event left un-prevented, so the browser can still
   * move focus to the canvas and deliver keyboard events to it.
   */
  onPointerEvent(event) {
    const { pointerId, type } = event;
    const previousPointerCount = this.activePointers.size;

    if (type !== 'pointerdown') event.preventDefault();

    const isDown = type === 'pointerdown';
    let pointer = this.activePointers.get(pointerId);
    if (pointer && !isDown) {
      updatePointerState(pointer, event, this.element, false);
    } else {
      // A fresh press discards any stale state for the same pointer id.
      pointer = createPointerState(event, this.element, false);
    }

    this.addPointerIfNeeded(pointer);
    pointer.id = this.hitTest(pointer);
    // Remembered so click and dragstart can be attributed to what was pressed.
    if (pointer.validDownEvent && isDown) pointer.lastDownId = pointer.id;

    const removed = this.removePointerIfNeeded(pointer);
    if (!removed) this.startDraggingIfNeeded(pointer);

    const gesture = this.calculateGesture(this.activePointers, previousPointerCount);
    const payload = { ...pointer, pointers: this.getTouches(), gesture };

    this.handleGestures(gesture, payload, previousPointerCount);
    this.firePointerEvent(payload);
    if (removed && pointer.dragging.started) this.handleDragEnd(payload, previousPointerCount);
  }

  /**
   * Pointer events arriving on the document, for pointers that have left the
   * element.
   *
   * Two kinds are dropped. The element handler sees the same event object first
   * as it bubbles, so an identical `pointerEvent` reference means this is a
   * duplicate. And a move or release for a pointer that is not pressed is just
   * hover happening somewhere else on the page.
   *
   * Hit testing is deliberately skipped: the pointer is outside the canvas, so it
   * keeps whatever id it last had inside it.
   */
  onGlobalPointerEvent(event) {
    const { pointerId, type } = event;
    const previousPointerCount = this.activePointers.size;
    const pointer = this.activePointers.get(pointerId);
    if (!pointer) return;

    const alreadyHandled = pointer.pointerEvent === event;
    const notPressed = !pointer.down && (type === 'pointermove' || type === 'pointerup');
    if (alreadyHandled || notPressed) return;

    updatePointerState(pointer, event, this.element, true);

    const removed = this.removePointerIfNeeded(pointer);
    if (!removed) this.startDraggingIfNeeded(pointer);

    const gesture = this.calculateGesture(this.activePointers, previousPointerCount);
    const payload = { ...pointer, gesture, pointers: this.getTouches() };

    this.events.fire(type, payload);

    const count = this.activePointers.size;
    if (gesture && count >= MIN_GESTURE_POINTERS && previousPointerCount !== count) {
      if (previousPointerCount >= MIN_GESTURE_POINTERS) this.events.fire('gestureend', payload);
      this.events.fire('gesturestart', payload);
      this.gestureStarted = true;
    } else if (gesture && count >= MIN_GESTURE_POINTERS) {
      this.events.fire('gesturechange', payload);
    }

    if (removed && pointer.dragging.started) this.handleDragEnd(payload, previousPointerCount);
  }

  /** Presses and releases get extra treatment; everything else passes through. */
  firePointerEvent(payload) {
    const type = payload.pointerEvent.type;
    if (type === 'pointerdown') this.doPointerDown(payload);
    else if (type === 'pointerup') this.doPointerUp(payload);
    else this.events.fire(type, payload);
  }

  /* ------------------------------------------------- clicks, context menu */

  /** A held touch stands in for a right-click. */
  fireContextMenuOnLongTouch(payload) {
    clearTimeout(this.contextMenuTimer);
    this.contextMenuTimer = window.setTimeout(() => {
      this.events.fire('contextmenu', payload);
    }, LONG_PRESS_MS);
  }

  /** Right button, or Control plus the primary button on macOS. */
  fireContextMenuForMouse(payload) {
    const { button } = payload;
    const macControlClick =
      navigator.platform === 'MacIntel' && payload.modifierKeys.ctrl && button === 0;
    if (button === 2 || macControlClick) this.events.fire('contextmenu', payload);
  }

  doPointerDown(payload) {
    if (!payload.validDownEvent) return;
    this.events.fire('pointerdown', payload);

    if (payload.pointerType === 'mouse') this.fireContextMenuForMouse(payload);
    else this.fireContextMenuOnLongTouch(payload);

    this.prepareForDoubleClick(payload.timestamp, payload.button);
  }

  /**
   * Opens or extends the double-click window.
   *
   * A press that arrives too late, or with a different button, starts a new window
   * rather than completing the old one — so left-then-right is never a
   * double-click.
   */
  prepareForDoubleClick(timestamp, button) {
    const state = this.doubleClickState;
    const stale = state && timestamp - state.firstEventTime > DOUBLE_CLICK_WINDOW_MS;

    if (!state || stale || state.button !== button) {
      this.doubleClickState = { firstEventTime: timestamp, lastEventTime: timestamp, button };
      this.lastClickId = undefined;
    } else {
      state.lastEventTime = timestamp;
    }
  }

  /**
   * Decides whether a release is a click, a double-click, or neither.
   *
   * A click requires the release to land on the same item as the press and no
   * gesture to have run in between — otherwise the user was dragging or pinching,
   * and reporting a click would be wrong. Failing that test also discards the
   * double-click window, so a drag cannot become the first half of one.
   *
   * A double-click additionally requires both clicks on the same item, which is
   * what `lastClickId` tracks.
   */
  doPointerUp(payload) {
    const { id } = payload;
    const state = this.doubleClickState;

    clearTimeout(this.contextMenuTimer);
    this.events.fire('pointerup', payload);

    if (payload.lastDownId !== id || this.gestureStarted) {
      this.doubleClickState = undefined;
      this.lastClickId = undefined;
    } else {
      this.events.fire('click', payload);

      if (state) {
        const { lastEventTime, firstEventTime } = state;
        // PRESERVED FRAGILITY (GAPS.md §5): `firstEventTime` is truthiness-tested
        // rather than compared against undefined, so a press at exactly
        // timeStamp 0 can never open a double-click window. Unreachable in a
        // browser, where timeStamp is milliseconds since navigation start.
        if (firstEventTime && this.lastClickId === id) {
          if (lastEventTime - firstEventTime < DOUBLE_CLICK_WINDOW_MS) {
            this.events.fire('doubleclick', payload);
          }
          this.doubleClickState = undefined;
          this.lastClickId = undefined;
        } else if (this.lastClickId !== undefined) {
          // Slide the window forward so the next release is measured against the
          // most recent press rather than a stale one.
          state.firstEventTime = state.lastEventTime;
        }
      }

      this.lastClickId = id;
    }

    // With nothing left down, any gesture is definitively over.
    if (this.activePointers.size === 0) this.gestureStarted = false;
  }
}
