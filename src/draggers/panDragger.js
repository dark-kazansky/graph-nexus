/**
 * The drag gesture that pans the chart.
 *
 * Deliberately almost empty. The actual panning is done by the view, driven from the pointer layer;
 * this dragger exists so that a pan occupies the same "active dragger" slot as any other gesture,
 * which is what stops a pan and a node drag running at once. Its only real work is bracketing the
 * gesture with the legacy `dragstart` / `dragend` / `dragcomplete` triggers.
 *
 * Two details follow from being a stub. `rebuild` is explicitly `undefined` rather than a number,
 * since panning changes no item and needs no rebuild. And unlike every other dragger here it does
 * **not** honour a `dragstart` veto — the return value is discarded, so a handler cannot refuse a
 * pan. Preserved as found; see GAPS.md §5.
 *
 * Refactored from the minified bundle: `mp` -> panDragger.
 */

import { idSuffix, idWithoutSuffix } from '../chart/coreUtils.js';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'hand';

/** The dragger type seen by the interactions controller. */
const DRAGGER_TYPE = 'map';

/**
 * @param {object} chart needs `legacyEvents`
 * @param {string} id whatever was under the pointer when the pan began
 * @param {object} pointerProps the pointer state at drag start
 */
export function panDragger(chart, id, pointerProps) {
  const legacyEvents = chart.legacyEvents;
  const { dragging: { startX, startY } } = pointerProps;

  let ended = false;
  let lastProps = pointerProps;

  const itemId = idWithoutSuffix(id);

  // DEVIATION PRESERVED (GAPS.md §5): the result is discarded, so a `dragstart` handler cannot
  // veto a pan the way it can veto every other gesture.
  legacyEvents.trigger('dragstart', GESTURE, itemId, startX, startY, idSuffix(id));

  return {
    type: DRAGGER_TYPE,
    // No item changes, so nothing to rebuild.
    rebuild: undefined,
    direction: {},
    getCursor: () => 'move',
    getLastProps: () => lastProps,
    setLastProps: (props) => {
      lastProps = props;
    },

    // Tracking only. The view is panned elsewhere; this just keeps the latest position so
    // `endDrag` can report where the gesture finished.
    dragMove(pointer) {
      lastProps = pointer;
    },

    endDrag() {
      if (ended) return;
      ended = true;

      const { x, y } = lastProps;
      legacyEvents.trigger('dragend', GESTURE, itemId, x, y);
      legacyEvents.trigger('dragcomplete', GESTURE, itemId, x, y);
    },
  };
}
