/**
 * Time bar pointer, keyboard, gesture and wheel input handling.
 *
 * Every handler has the same shape: `(inputEvent, context)`. The context bundles the two event
 * buses (the modern `events` fan-out and the `legacyEvents` positional-argument bus), the time bar
 * model and its controller facade. Each handler fires on the modern bus first, then honours
 * `defaultPrevented` / the legacy handler's return value before running the chart's own response.
 *
 * Artifact provenance (test.js 24959-25130):
 *   `NE` -> `handleClick`
 *   `UE` -> `handleContextMenu`
 *   `jE` -> `handleDoubleClick`
 *   `KE` -> `handleDragEnd`
 *   `HE` -> `handleDragMove`
 *   `QE` -> `handleDragStart`
 *   `JE` -> `pointerPairXExtent`
 *   `_E` -> `createGestureZoom`
 *   `qE` -> `activeGestureZoom`
 *   `$E` -> `handleGestureStart`
 *   `tk` -> `handleGestureChange`
 *   `ek` -> `handleGestureEnd`
 *   `nk` -> `handleKeyDown`
 *   `ok` -> `handleKeyUp`
 *   `ik` -> `handlePointerDown`
 *   `rk` -> `handlePointerMove`
 *   `sk` -> `handlePointerUp`
 *   `ak` -> `handleWheel`
 *   `lk` -> `bindTimeBarInput`
 *
 * Three call sites in the artifact are corrupted: the callee had been folded onto the wrong
 * destructured binding. Each is quoted at its site and repaired only where the surrounding code
 * supplies evidence (in all three cases the intended binding is destructured in the same statement
 * and is otherwise never used, and the corrupted call's argument shape does not match the callee it
 * points at). No injected seams are required, so this port is complete rather than PARTIAL.
 */
import { createKeyEvent, createPointerEvent } from '../core/eventPayloads.js';

/**
 * @typedef {object} TimeBarInputContext
 * @property {{fire: function(string, object): void,
 *             privateFire: function(string): void}} events modern event bus
 * @property {{trigger: function(...*): boolean}} legacyEvents positional-argument event bus; a
 *   truthy return means a legacy handler consumed the event
 * @property {{inMainBarOrHistogram: function(number, number): boolean,
 *             findRange: function(number, number): {t1: number, t2: number},
 *             limitInnerRange: function(number, number, boolean): {t1: number, t2: number},
 *             xtot: function(number): number,
 *             ttox: function(number): number,
 *             getInnerRange: function(): {t1: number, t2: number},
 *             setInner: function(number, number, boolean): void,
 *             triggerTimeBarChanged: function(string): void}} model
 * @property {{getPointerEventInfo: function(object): object,
 *             getActiveDragger: function(): (object|undefined),
 *             createDragger: function(object): void,
 *             stopDrag: function(): void,
 *             doClickAction: function(string): void,
 *             getConfig: function(): object,
 *             animateInnerTo: function(number, number, object): void,
 *             drawButtonHighlight: function(): void,
 *             highlightAt: function(number, number): void,
 *             clearHighlight: function(): void,
 *             setCursorByType: function(string): void,
 *             triggerHover: function(string, object): void,
 *             isPlaying: function(): boolean,
 *             play: function(object): void,
 *             pause: function(): void,
 *             midSlidersTime: function(): number,
 *             zoomOnTimeSlot: function(number, number, number, object): void}} controller
 */

/**
 * A click that ends a drag is swallowed — the drag already was the interaction.
 *
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handleClick(pointerEvent, context) {
  const {
    events,
    controller: { getPointerEventInfo, getActiveDragger, doClickAction },
  } = context;
  if (getActiveDragger() && pointerEvent.dragging.started) return;
  const clickEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  events.fire('click', clickEvent);
  if (pointerEvent.id && !clickEvent.defaultPrevented && pointerEvent.isPrimary) {
    doClickAction(pointerEvent.id);
  }
}

/**
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 * @returns {boolean} whether a handler suppressed the default context menu
 */
export function handleContextMenu(pointerEvent, context) {
  const {
    events,
    legacyEvents,
    controller: { getPointerEventInfo },
  } = context;
  const contextMenuEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  const {
    type,
    index,
    value,
    tooltipX,
    tooltipY,
    rangeStart,
    rangeEnd,
    groupIndex,
    groupValues,
  } = contextMenuEvent;
  legacyEvents.trigger(
    'contextmenu',
    type,
    index,
    value,
    tooltipX,
    tooltipY,
    rangeStart,
    rangeEnd,
    groupIndex,
    groupValues,
  );
  events.fire('context-menu', contextMenuEvent);
  return contextMenuEvent.defaultPrevented;
}

/**
 * Double-clicking inside the bar or histogram zooms the inner range to the range under the pointer,
 * animated over a duration that differs when the sliders are free.
 *
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handleDoubleClick(pointerEvent, context) {
  const {
    events,
    legacyEvents,
    model: { inMainBarOrHistogram, findRange, limitInnerRange },
    controller: { getPointerEventInfo, getActiveDragger, getConfig, animateInnerTo },
  } = context;
  if (getActiveDragger() && pointerEvent.dragging.started) return;
  // Artifact reads `const d = sp(t, r(t, []));` — `r` is `findRange`, which takes (x, y) and is
  // called that way three lines later. `a` (getPointerEventInfo) is destructured above and used
  // nowhere else, and every sibling handler builds its payload as `sp(t, getPointerEventInfo(t))`.
  const doubleClickEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  events.fire('double-click', doubleClickEvent);
  const { type, x, y, defaultPrevented } = doubleClickEvent;
  if (
    !defaultPrevented &&
    !legacyEvents.trigger('dblclick', type, x, y) &&
    inMainBarOrHistogram(x, y)
  ) {
    let range = findRange(x, y);
    range = limitInnerRange(range.t1, range.t2, true);
    const config = getConfig();
    const zoomTime =
      'free' === config.options.sliders
        ? config.doubleClickZoomTimeFree
        : config.doubleClickZoomTime;
    animateInnerTo(range.t1, range.t2, { time: zoomTime });
  }
}

/**
 * @param {object} _pointerEvent unused; the dragger holds its own state
 * @param {TimeBarInputContext} context
 */
export function handleDragEnd(_pointerEvent, context) {
  const {
    controller: { stopDrag },
  } = context;
  stopDrag();
}

/**
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handleDragMove(pointerEvent, context) {
  const {
    events,
    controller: { getActiveDragger },
  } = context;
  const dragger = getActiveDragger();
  if (dragger) {
    dragger.dragMove(pointerEvent);
    events.privateFire('redraw');
  }
}

/**
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handleDragStart(pointerEvent, context) {
  const {
    controller: { createDragger },
  } = context;
  createDragger(pointerEvent);
}

/**
 * The x span covered by a two-pointer gesture, ordered low to high.
 *
 * @param {Array<{x: number}>} pointers
 * @returns {{xmin: number, xmax: number}}
 */
export function pointerPairXExtent(pointers) {
  return pointers[0].x > pointers[1].x
    ? { xmin: pointers[1].x, xmax: pointers[0].x }
    : { xmin: pointers[0].x, xmax: pointers[1].x };
}

/**
 * Captures the range and pointer span at gesture start and returns a `change` callback that maps
 * later pointer spans onto a new inner range.
 *
 * With free sliders each edge follows its own pointer independently, in pixel space. Otherwise the
 * gesture is treated as a pinch: the span ratio scales the captured time range about the pointers,
 * and the result is reported as a range change.
 *
 * @param {{pointers: Array<{x: number}>}} gestureEvent
 * @param {TimeBarInputContext} context
 * @returns {{change: function({pointers: Array<{x: number}>}): void}}
 */
export function createGestureZoom(gestureEvent, context) {
  const {
    model,
    controller: { getConfig },
  } = context;
  const startExtent = pointerPairXExtent(gestureEvent.pointers);
  const startTimeMin = model.xtot(startExtent.xmin);
  const startTimeMax = model.xtot(startExtent.xmax);
  const startTimeSpan = startTimeMax - startTimeMin;
  const innerRange = model.getInnerRange();
  const innerX1 = model.ttox(innerRange.t1);
  const innerX2 = model.ttox(innerRange.t2);
  return {
    change(moveEvent) {
      const extent = pointerPairXExtent(moveEvent.pointers);
      if ('free' === getConfig().options.sliders) {
        const x1 = innerX1 + (extent.xmin - startExtent.xmin);
        const x2 = innerX2 + (extent.xmax - startExtent.xmax);
        model.setInner(model.xtot(x1), model.xtot(x2), true);
      } else if (extent.xmax !== extent.xmin) {
        const scale = startTimeSpan / (extent.xmax - extent.xmin);
        const t1 = Math.floor(startTimeMin - scale * (extent.xmin - innerX1));
        const t2 = Math.floor(startTimeMax + scale * (innerX2 - extent.xmax));
        model.setInner(t1, t2, true);
        model.triggerTimeBarChanged('range');
      }
    },
  };
}

/**
 * Module-level: only one gesture can be in flight, and `gesturechange` / `gestureend` arrive
 * without the context object.
 *
 * @type {{change: function(object): void}|null|undefined}
 */
let activeGestureZoom;

/**
 * @param {{pointers: Array<{x: number}>}} gestureEvent
 * @param {TimeBarInputContext} context
 */
export function handleGestureStart(gestureEvent, context) {
  const { controller } = context;
  controller.stopDrag();
  activeGestureZoom = createGestureZoom(gestureEvent, context);
}

/** @param {{pointers: Array<{x: number}>}} gestureEvent */
export function handleGestureChange(gestureEvent) {
  if (activeGestureZoom) activeGestureZoom.change(gestureEvent);
}

export function handleGestureEnd() {
  activeGestureZoom = null;
}

/**
 * Space toggles playback, but only unmodified and only once the chart reports a playback state.
 *
 * @param {object} keyEvent
 * @param {TimeBarInputContext} context
 */
export function handleKeyDown(keyEvent, context) {
  const {
    modifierKeys: { consistentCtrl, shift },
    keyCode,
  } = keyEvent;
  const {
    events,
    controller: { isPlaying, getConfig, play, pause },
  } = context;
  const keyDownEvent = createKeyEvent(keyEvent);
  events.fire('key-down', keyDownEvent);
  if (!keyDownEvent.defaultPrevented && !consistentCtrl && !shift && 32 === keyCode) {
    // Artifact reads `const t = r(t, []);` — `r` is the event bus and the initialiser reads the
    // binding being declared, so as written it cannot run. The value's members (`playingExtend`,
    // `options.showExtend`, `options.showPlay`) are config members, and `a` (getConfig) is
    // destructured above and used nowhere else.
    const config = getConfig();
    if (!(null === config.playingExtend || undefined === config.playingExtend)) {
      const playOptions = { extend: config.options.showExtend && !config.options.showPlay };
      if (isPlaying()) pause();
      else play(playOptions);
    }
  }
}

/**
 * @param {object} keyEvent
 * @param {TimeBarInputContext} context
 */
export function handleKeyUp(keyEvent, context) {
  const { events } = context;
  const keyUpEvent = createKeyEvent(keyEvent);
  events.fire('key-up', keyUpEvent);
}

/**
 * The legacy bus has no pointer-down event: a mouse reports `click` here, touch reports
 * `touchdown`. Right button presses are not forwarded to it at all.
 *
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handlePointerDown(pointerEvent, context) {
  const { pointerType } = pointerEvent;
  const {
    events,
    legacyEvents,
    controller: { getPointerEventInfo },
  } = context;
  const pointerDownEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  events.fire('pointer-down', pointerDownEvent);
  const {
    type,
    index,
    value,
    tooltipX,
    tooltipY,
    rangeStart,
    rangeEnd,
    groupIndex,
    groupValues,
  } = pointerDownEvent;
  if (2 !== pointerEvent.button) {
    legacyEvents.trigger(
      'mouse' === pointerType ? 'click' : 'touchdown',
      type,
      index,
      value,
      tooltipX,
      tooltipY,
      rangeStart,
      rangeEnd,
      groupIndex,
      groupValues,
    );
  }
}

/**
 * Only the primary pointer updates highlight, cursor and hover. The cursor is left alone while a
 * dragger owns it.
 *
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handlePointerMove(pointerEvent, context) {
  const {
    events,
    model: { inMainBarOrHistogram },
    controller: {
      drawButtonHighlight,
      getPointerEventInfo,
      highlightAt,
      clearHighlight,
      getActiveDragger,
      setCursorByType,
      triggerHover,
    },
  } = context;
  const pointerMoveEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  const { type, x, y } = pointerMoveEvent;
  events.fire('pointer-move', pointerMoveEvent);
  if (pointerEvent.isPrimary) {
    // Artifact reads `o(h, g) ? s(h, g) : r(t, []);` — the else branch calls `r`
    // (getPointerEventInfo) and throws its result away, while `a` (clearHighlight) is destructured
    // above and used nowhere else. The branch is the complement of `highlightAt`.
    if (inMainBarOrHistogram(x, y)) highlightAt(x, y);
    else clearHighlight();
    if (!getActiveDragger()) setCursorByType(type);
    drawButtonHighlight();
    triggerHover(pointerEvent.id, pointerMoveEvent);
  }
}

/**
 * @param {object} pointerEvent
 * @param {TimeBarInputContext} context
 */
export function handlePointerUp(pointerEvent, context) {
  const {
    events,
    controller: { getPointerEventInfo },
  } = context;
  const pointerUpEvent = createPointerEvent(pointerEvent, getPointerEventInfo(pointerEvent));
  events.fire('pointer-up', pointerUpEvent);
}

/**
 * Wheel zooms about the pointer's time, or about the mid-slider time when the sliders are free.
 * The payload is built by hand rather than via the pointer-event helper because it carries wheel
 * deltas. The legacy bus sees the inverted vertical delta, and only when there is one.
 *
 * @param {object} wheelInput
 * @param {TimeBarInputContext} context
 */
export function handleWheel(wheelInput, context) {
  const { events, controller, legacyEvents, model } = context;
  const { x, y, deltaX, deltaY, deltaMode, modifierKeys } = wheelInput;
  let prevented = false;
  const wheelEventPayload = {
    deltaX,
    deltaY,
    x,
    y,
    deltaMode,
    modifierKeys,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
  };
  let legacyConsumed;
  if (Math.abs(deltaY) > 0) {
    legacyConsumed = legacyEvents.trigger('mousewheel', -deltaY, x, y);
  }
  events.fire('wheel', wheelEventPayload);
  if (!wheelEventPayload.defaultPrevented && !legacyConsumed) {
    wheelInput.wheelEvent.preventDefault();
    let zoomAboutTime;
    if ('free' === controller.getConfig().options.sliders) {
      zoomAboutTime = controller.midSlidersTime();
    } else {
      zoomAboutTime = model.xtot(x);
    }
    if (model.inMainBarOrHistogram(x, y) && 0 !== Math.abs(deltaY)) {
      controller.zoomOnTimeSlot(-deltaY, zoomAboutTime, 0.65, { animate: true });
    }
  }
}

/**
 * Wires every handler onto an input source.
 *
 * `clickWanted` is set from `handleContextMenu`'s return value, and **the polarity is the opposite of what
 * the name suggests.** That return value is `payload.defaultPrevented`, so a context menu a listener
 * *consumed* leaves the following synthetic click WANTED, and an *unconsumed* one suppresses it.
 * `pointerdown` re-arms the flag either way, so a click is never lost permanently.
 *
 * Faithful to the artifact: `lk` at 25082 assigns `o = UE(t, e)` at 25090, `UE` returns
 * `r.defaultPrevented` at 24970, and the gate at 25102 is `o && NE(t, e)`. The chart's own input wiring has
 * the identical shape (`inputWiring.js`, `pressWasValid`), which is what makes it legible as the original's
 * behaviour rather than a local slip.
 *
 * An earlier version of this comment said "a context menu suppresses the click that follows it", which is
 * the intent and not the code. Corrected here rather than in the code, because changing the behaviour means
 * choosing between negating the assignment and changing what `handleContextMenu` returns.
 *
 * Drag and gesture handlers are limited to the primary pointer.
 *
 * @param {{on: function(string, function(object): void): void}} inputSource
 * @param {TimeBarInputContext} context
 */
export function bindTimeBarInput(inputSource, context) {
  const {
    controller: { stopDrag },
  } = context;
  let clickWanted = true;
  inputSource.on('pointerdown', pointerEvent => {
    clickWanted = true;
    handlePointerDown(pointerEvent, context);
  });
  inputSource.on('contextmenu', pointerEvent => {
    clickWanted = handleContextMenu(pointerEvent, context);
  });
  inputSource.on('pointerup', pointerEvent => {
    handlePointerUp(pointerEvent, context);
  });
  inputSource.on('pointermove', pointerEvent => {
    handlePointerMove(pointerEvent, context);
  });
  inputSource.on('pointercancel', () => {
    stopDrag();
  });
  inputSource.on('click', pointerEvent => {
    if (clickWanted) handleClick(pointerEvent, context);
  });
  inputSource.on('doubleclick', pointerEvent => {
    handleDoubleClick(pointerEvent, context);
  });
  inputSource.on('dragstart', pointerEvent => {
    if (pointerEvent.isPrimary) handleDragStart(pointerEvent, context);
  });
  inputSource.on('dragmove', pointerEvent => {
    if (pointerEvent.isPrimary) handleDragMove(pointerEvent, context);
  });
  inputSource.on('dragend', pointerEvent => {
    if (pointerEvent.isPrimary) handleDragEnd(pointerEvent, context);
  });
  inputSource.on('wheel', wheelInput => {
    handleWheel(wheelInput, context);
  });
  inputSource.on('keydown', keyEvent => {
    handleKeyDown(keyEvent, context);
  });
  inputSource.on('keyup', keyEvent => {
    handleKeyUp(keyEvent, context);
  });
  inputSource.on('gesturestart', gestureEvent => {
    handleGestureStart(gestureEvent, context);
  });
  inputSource.on('gesturechange', handleGestureChange);
  inputSource.on('gestureend', handleGestureEnd);
}
