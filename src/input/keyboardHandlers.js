/**
 * Keyboard handling: nudging the selection, deleting, editing, select-all and escape.
 *
 * The dispatch order matters and is not obvious from the key codes, so it is worth stating plainly:
 *
 *   1. **Either bus can veto.** A prevented modern event or a truthy legacy `keydown` calls `preventDefault()` on
 *      the underlying DOM event and stops there, so the browser does nothing either.
 *   2. **Select-all** is checked next, and is the only action that works with an empty selection.
 *   3. **Escape** cancels any drag in progress.
 *   4. Everything else **requires a non-empty selection** — arrows nudge it, Delete removes it, F2 requests an edit.
 *
 * Refactored from the minified bundle: `Cx` -> `handleKeyDown`, `Sx` -> `handleKeyUp`.
 */

import { toArray } from '../chart/coreUtils.js';
import { createKeyEvent } from '../core/eventPayloads.js';

/** How far an arrow key moves the selection, in world units. */
const NUDGE_DISTANCE = 20;

/** The keys this handler acts on. */
const KEY = {
  A: 65,
  ESCAPE: 27,
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  DELETE: 46,
  F2: 113,
};

/**
 * The nudge for an arrow key, or `null` for any other key.
 *
 * Screen coordinates, so **up is negative y**.
 */
function nudgeFor(keyCode) {
  switch (keyCode) {
    case KEY.LEFT: return { dx: -NUDGE_DISTANCE, dy: 0 };
    case KEY.RIGHT: return { dx: NUDGE_DISTANCE, dy: 0 };
    case KEY.UP: return { dx: 0, dy: -NUDGE_DISTANCE };
    case KEY.DOWN: return { dx: 0, dy: NUDGE_DISTANCE };
    default: return null;
  }
}

/**
 * The ids a Delete should actually remove.
 *
 * Two things happen here. Dummy nodes are included alongside the selection, since deleting a node has to take the
 * synthetic nodes standing in for it. And **aggregate links are filtered out with a warning** rather than silently
 * skipped: an aggregate is a summary of other links and removing it directly would leave the chart inconsistent, so
 * the user is told how to achieve what they asked for instead.
 *
 * @param {object} model
 * @returns {string[]}
 */
export function removableSelection(model) {
  const candidates = toArray(model.getSelectionPlusDummyNodes());

  return candidates.filter((id) => {
    const item = model.getItem(id);

    if (item && item._isAggregate) {
      console.warn(`aggregate link ${id} can't be removed directly. Remove it by removing all `
        + 'its child links, or prevent its creation by changing your aggregateLinks options or '
        + 'the link-aggregation handler.');
    }

    return !!item && !item._isAggregate;
  });
}

/**
 * Handles a key press.
 *
 * @param {object} keyPress carries `keyCode`, `modifierKeys` and the underlying `keyboardEvent`
 * @param {object} chart
 */
export function handleKeyDown(keyPress, chart) {
  const {
    events, controller, interactionsController, model, legacyEvents,
  } = chart;

  const { keyCode, modifierKeys } = keyPress;

  const payload = createKeyEvent(keyPress);
  events.fire('key-down', payload);

  // The legacy bus reports the modifiers positionally, and `true` means "handled".
  const refused = legacyEvents.trigger(
    'keydown', payload.keyCode, modifierKeys.ctrl, modifierKeys.shift,
  );

  if (payload.defaultPrevented || refused) {
    // Suppress the browser's own handling too, not just the chart's.
    keyPress.keyboardEvent.preventDefault();
    return;
  }

  // Select-all is the only action that does anything with an empty selection.
  if (keyCode === KEY.A && modifierKeys.consistentCtrl) {
    model.selectAll();
    controller.render();
    return;
  }

  if (keyCode === KEY.ESCAPE) {
    // Cancelled rather than completed, so a half-finished drag leaves nothing behind.
    interactionsController.stopDrag(true);
    return;
  }

  if (model.selection.isEmpty()) return;

  const nudge = nudgeFor(keyCode);
  if (nudge) {
    legacyEvents.trigger('prechange', 'move');
    events.fire('prechange', { type: 'move' });
    model.moveSelection(nudge.dx, nudge.dy);
    controller.render();
    return;
  }

  if (keyCode === KEY.DELETE) {
    // A legacy listener may claim the delete for itself.
    if (!legacyEvents.trigger('delete')) {
      legacyEvents.trigger('prechange', 'delete');
      events.fire('prechange', { type: 'delete' });
      controller.removeItem(removableSelection(model));
    }
    // Rendered either way: a claimed delete may still have changed things.
    controller.render();
    return;
  }

  if (keyCode === KEY.F2) {
    // Purely a request — the chart does not edit anything itself.
    legacyEvents.trigger('edit', model.selection.get());
  }
}

/** Handles a key release. Reports it and nothing more. */
export function handleKeyUp(keyPress, chart) {
  chart.events.fire('key-up', createKeyEvent(keyPress));
}

export { KEY, NUDGE_DISTANCE };
