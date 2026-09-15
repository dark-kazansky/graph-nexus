/**
 * Chart input while the chart is hosted inside a Leaflet map.
 *
 * Artifact provenance (19597-19599, 19600-19602, 19603, 19604-19707):
 *
 *   `dM` -> `preventNonMapDragStart`   `fM` -> `preventChartDoubleClick`
 *   `hM` -> `doubleClickZoomWasDisabled`   `gM` -> `wireLeafletInput`
 *
 * In map mode Leaflet owns panning and zooming, and the chart owns items. Both are listening to the
 * same pointer stream, so most of this module is about deciding which of the two should react.
 *
 * ### It is `wireInputHandlers` with an adapter, not a second copy
 * The artifact registers all eleven pointer/key/drag handlers again here, duplicating
 * `wireInputHandlers`' list verbatim apart from four differences. Rather than reproduce the
 * duplication, the same function is reused and the differences are applied by wrapping the event
 * source:
 *
 * 1. **a zoom gate** — nothing reaches the chart between `zoomstart` and `zoomend`, because item
 *    positions are meaningless while Leaflet is mid-transform. `pointercancel` is exempt: a
 *    cancelled pointer has to tear its drag down or the chart is left stuck mid-drag;
 * 2. **global pointer-up re-dispatch** — a pointer released outside the canvas is replayed onto the
 *    map's container, so Leaflet also learns the gesture ended;
 * 3. **double-click zoom arbitration** on every `pointerdown`, below;
 * 4. **arrow keys are withheld from the chart**, because Leaflet pans with them. The artifact spells
 *    this as `keyCode < 37 || keyCode > 40` on both key handlers.
 *
 * The one behaviour this restructuring does not preserve exactly is *which* handler each difference
 * attaches to: the artifact applies the double-click arbitration inside its own `pointerdown`
 * handler, after calling the chart's, and the adapter applies it around whatever handler
 * `wireInputHandlers` registered for `pointerdown`. Since that is exactly one handler, the ordering
 * is the same.
 *
 * ### Double-click zoom arbitration
 * A double click on a *chart overlay* should not also zoom the map. Overlay ids begin with `_`, with
 * `__dragger` excluded because a dragger is chrome rather than an overlay. When one is pressed,
 * Leaflet's double-click zoom is disabled and the fact recorded in module state; the next press on
 * anything else re-enables it.
 *
 * That state is **module-level, not per-map**, so two charts on two maps share it. Transcribed as
 * found: the flag only ever gates a re-enable, and the guard reads
 * `enabled() || wasDisabled`, so the worst case is one redundant `enable()` call.
 */

import { wireInputHandlers } from './inputWiring.js';

let doubleClickZoomWasDisabled = false;

/**
 * Drag types Leaflet is allowed to see.
 *
 * Anything else has its `drag-start` cancelled: a node drag, say, must not also pan the map. `map`
 * and `pan` are the map's own gestures, and `slider`, `marquee` and `link` are chart interactions
 * that deliberately coexist with map panning.
 */
const MAP_DRAG_TYPES = new Set(['pan', 'slider', 'marquee', 'link', 'map']);

/** Arrow key codes, inclusive: left, up, right, down. */
const ARROW_KEY_FIRST = 37;
const ARROW_KEY_LAST = 40;

export function preventNonMapDragStart(event) {
  if (!MAP_DRAG_TYPES.has(event.type)) event.preventDefault();
}

export function preventChartDoubleClick(event) {
  event.preventDefault();
}

/**
 * Enables or disables chart input while it is hosted by a Leaflet map.
 *
 * @param {object} chartApi public/private chart API and storage for map handlers
 * @param {object} chartServices services consumed by the ordinary input handlers
 * @param {object} map Leaflet map
 * @param {boolean} enabled whether map input should be attached
 * @param {Function} onMapMove invoked for a map move outside a zoom sequence
 * @param {Function} getPointerInput returns the chart's PointerInput instance
 */
export function wireLeafletInput(
  chartApi, chartServices, map, enabled, onMapMove, getPointerInput,
) {
  if (enabled) {
    if (chartApi._leafletEventHandlers) return;

    chartApi.privateOn('double-click', preventChartDoubleClick);
    chartApi.privateOn('drag-start', preventNonMapDragStart);

    let zooming = false;
    let handlingEnabled = true;
    const source = getPointerInput();
    if (source) {
      const adaptingSource = {
        on(type, handler) {
          source.on(type, (...args) => {
            // Pointer cancellation must always clean up, even while Leaflet owns input.
            if (type !== 'pointercancel' && !handlingEnabled) return;

            const pointer = args[0];
            // Leaflet pans with the arrow keys, so the chart never sees them in map mode.
            if ((type === 'keydown' || type === 'keyup')
              && pointer.keyCode >= ARROW_KEY_FIRST
              && pointer.keyCode <= ARROW_KEY_LAST) return;

            if (type === 'pointerup' && pointer.isGlobalEvent) {
              map.getContainer().dispatchEvent(
                new PointerEvent('pointerup', pointer.pointerEvent),
              );
            }

            handler(...args);
            if (type !== 'pointerdown') return;

            const overlayId = pointer.id;
            if (!(map.doubleClickZoom.enabled() || doubleClickZoomWasDisabled)) return;

            if (overlayId && overlayId.charAt(0) === '_' && overlayId !== '__dragger') {
              map.doubleClickZoom.disable();
              doubleClickZoomWasDisabled = true;
            } else {
              map.doubleClickZoom.enable();
              doubleClickZoomWasDisabled = false;
            }
          });
        },
      };
      wireInputHandlers(adaptingSource, chartServices);
    }

    const handlers = {
      contextmenu() {},
      move() {
        if (!zooming) onMapMove();
      },
      zoomstart() {
        handlingEnabled = false;
        zooming = true;
      },
      zoomend() {
        handlingEnabled = true;
        zooming = false;
      },
    };

    chartApi._leafletEventHandlers = handlers;
    map.on(handlers);
    return;
  }

  if (chartApi._leafletEventHandlers) map.off(chartApi._leafletEventHandlers);
  chartApi._leafletEventHandlers = null;
  chartApi.privateOff('double-click', preventChartDoubleClick);
  chartApi.privateOff('drag-start', preventNonMapDragStart);
  getPointerInput()?.off();
}
