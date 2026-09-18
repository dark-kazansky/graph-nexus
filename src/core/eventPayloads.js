/**
 * The event objects handed to user callbacks.
 *
 * Each carries a `preventDefault()` and a `defaultPrevented` getter, so a handler can suppress the
 * chart's own response the same way it would with a DOM event. `defaultPrevented` is a **getter
 * over a closure variable** rather than a plain property, so a handler cannot fake it by assigning
 * — only calling `preventDefault()` sets it.
 *
 * Refactored from the minified bundle:
 *   rp -> createItemEvent   sp -> createPointerEvent   ap -> createKeyEvent
 */

import { idSuffix, idWithoutSuffix } from '../chart/coreUtils.js';
import { parseSubId } from '../chart/subItemIds.js';

/**
 * An event about a specific item.
 *
 * The pointer's id is split: the part before the separator identifies the item, the part after is
 * a sub-id naming which part of it was hit. The item is looked up so the sub-id can be resolved
 * against its actual contents — the same string means different things on a node and a link.
 *
 * `subItem` is `{}` rather than undefined when nothing was hit, so handlers can read
 * `event.subItem.type` unguarded.
 *
 * @param {object} pointer from the pointer input layer
 * @param {{model: object}} chart the model is consulted to resolve the sub-id
 * @param {object} [extra] merged in last, so a caller can add or override fields
 */
export function createItemEvent(pointer, chart, extra = {}) {
  const { id, button, pointerType, modifierKeys, pointerId, x, y } = pointer;

  let prevented = false;

  const { model } = chart;
  const itemId = idWithoutSuffix(id);
  const subId = idSuffix(id);

  let subItem = {};
  if (model) {
    const item = itemId && model.getByID(itemId);
    // An id that resolves to nothing leaves `subItem` empty, as does an item with no sub-id.
    if (item && subId) subItem = parseSubId(item, subId) || {};
  }

  return {
    id: itemId,
    subItem,
    button,
    pointerType,
    pointerId,
    x,
    y,
    modifierKeys,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    ...extra,
  };
}

/** A pointer event with no item context — background clicks, drags over empty space. */
export function createPointerEvent(pointer, extra) {
  const { button, pointerType, modifierKeys, pointerId, x, y } = pointer;

  let prevented = false;

  return {
    button,
    pointerType,
    pointerId,
    x,
    y,
    modifierKeys,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    ...extra,
  };
}

/** A keyboard event. */
export function createKeyEvent(keyEvent) {
  const { keyCode, modifierKeys } = keyEvent;

  let prevented = false;

  return {
    keyCode,
    modifierKeys,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
  };
}
