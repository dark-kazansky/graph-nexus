/**
 * The drag gesture that rubber-band selects.
 *
 * The marquee rectangle is kept in **two coordinate spaces at once**, and the split is the heart of
 * this module. The visible rectangle lives in view (screen) coordinates, because that is where the
 * pointer is and where it must be drawn. The rectangle used to decide what is selected lives in
 * world coordinates, because item positions do. Every move updates both.
 *
 * That in turn is why the anchor corner is mutable. If the chart pans mid-drag — auto-scrolling at
 * the edge of the viewport, say — the world slides beneath a screen-space anchor, so the anchor is
 * nudged by the pan delta to keep it pinned to the same world point. Zooming is explicitly *not*
 * compensated: the check requires the zoom to be unchanged before applying a pan correction, since
 * a zoom would need the anchor rescaled about the zoom centre rather than translated.
 *
 * Refactored from the minified bundle: `yp` -> marqueeDragger.
 */

import { forEachValue } from '../chart/coreUtils.js';
import { NAMED_COLORS, toRgbaChannelsCached } from '../core/color.js';
import { PrimitiveType } from '../core/constants.js';
import { LAYER } from '../render/layerStack.js';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'area';

/** The dragger type seen by the interactions controller. */
const DRAGGER_TYPE = 'marquee';

/**
 * @param {object} chart needs `legacyEvents`, `events`, `getView`, `model`, `controller`
 * @param {object} pointerProps the pointer state at drag start
 * @returns {?object} a dragger, or null if a legacy `dragstart` handler vetoed the gesture
 */
export function marqueeDragger(chart, pointerProps) {
  const { legacyEvents, events, getView, model, controller } = chart;
  const { dragging: { startX, startY } } = pointerProps;
  const options = controller.options();

  let lastProps = pointerProps;
  let ended = false;

  if (legacyEvents.trigger('dragstart', GESTURE, null, startX, startY, null)) return null;

  /**
   * The selection as it was before the drag.
   *
   * Serves two purposes: it is what an additive (ctrl/shift) marquee adds to rather than replaces,
   * and it is what a cancelled drag restores.
   */
  const selectionAtStart = new Set();
  model.selection.get().forEach((id) => {
    selectionAtStart.add(id);
  });

  const borderColour = NAMED_COLORS.midgrey;
  const fillColour = NAMED_COLORS.blue;

  /**
   * The rectangle drawn on screen. A single primitive object, mutated in place and copied into the
   * handles layer each frame rather than reallocated.
   *
   * `isFilled` is false, so this is an outline. The fill colour is still supplied because the
   * primitive shape is shared with filled rectangles and the renderer expects the field.
   */
  const outline = {
    id: null,
    type: PrimitiveType.rectangle,
    x1: startX, y1: startY, x2: startX, y2: startY,
    borderColour,
    borderWidth: 1,
    fillColour,
    isFilled: false,
    // Pre-converted once here rather than per frame, since the colours never change.
    webglBorderColour: toRgbaChannelsCached(borderColour),
    webglFillColour: toRgbaChannelsCached(fillColour),
  };

  /** The view transform as of the last update, to detect a pan or zoom between frames. */
  let lastOffsetX = getView().offsetX();
  let lastOffsetY = getView().offsetY();
  let lastZoom = getView().zoom();

  /*
   * The fixed corner of the marquee, in view coordinates.
   *
   * CORRUPTION FIXED (GAPS.md §3, line ~9352). `anchorX` was **lost from the declarator list** —
   * the artifact declares only the y counterpart (`M = l`) and leaves `w` undeclared, so `w`
   * silently resolved to the module-scope constant `baseRadius = 27` from line 213 of the bundle.
   *
   * Two consequences. `outline.x1/x2` were computed against a constant 27, so the marquee's left
   * edge was pinned near the left of the viewport no matter where the drag began — horizontal
   * selection was simply wrong. And `w -= panDeltaX` was an assignment to a `const`, so panning
   * mid-marquee threw `TypeError: Assignment to constant variable`.
   *
   * Reconstruction is unambiguous: the y counterpart is initialised to `startY` and adjusted by the
   * y pan delta, so this is `startX` adjusted by the x pan delta. Confirmed a masked binding rather
   * than a genuinely absent one by locating the `const w = 27` it was resolving to.
   */
  let anchorX = startX;
  let anchorY = startY;

  /** The same rectangle in world coordinates, mutated in place alongside `outline`. */
  const worldRect = { x1: 0, y1: 0, x2: 0, y2: 0 };

  /**
   * Brings both rectangles up to date for a pointer at (`viewX`, `viewY`).
   *
   * The min/max normalisation is what lets the user drag in any direction: the anchor may end up
   * being the bottom-right corner, and the rectangle still comes out well-formed.
   */
  const updateRects = (view, viewX, viewY) => {
    const panDeltaX = lastOffsetX - view.offsetX();
    const panDeltaY = lastOffsetY - view.offsetY();
    const zoomDelta = lastZoom - view.zoom();

    // Only a pure pan is compensated. A zoom would require rescaling about the zoom centre, which
    // this correction cannot express, so it is skipped rather than applied wrongly.
    if ((panDeltaX !== 0 || panDeltaY !== 0) && zoomDelta === 0) {
      anchorX -= panDeltaX;
      anchorY -= panDeltaY;
    }

    outline.x1 = Math.min(anchorX, viewX);
    outline.y1 = Math.min(anchorY, viewY);
    outline.x2 = Math.max(anchorX, viewX);
    outline.y2 = Math.max(anchorY, viewY);

    worldRect.x1 = view.viewToWorldX(outline.x1);
    worldRect.y1 = view.viewToWorldY(outline.y1);
    worldRect.x2 = view.viewToWorldX(outline.x2);
    worldRect.y2 = view.viewToWorldY(outline.y2);

    lastOffsetX = view.offsetX();
    lastOffsetY = view.offsetY();
    lastZoom = view.zoom();
  };

  /**
   * Makes the model's selection match `wanted`, firing one event for the whole reconciliation.
   *
   * Each add and remove passes `true` to suppress the model's own per-item event, and a single
   * `selection-change` is fired at the end — otherwise dragging a marquee across a large chart
   * would emit an event per item per frame.
   *
   * @param {Set} wanted the ids inside the marquee
   * @param {boolean} additive when true the pre-drag selection is also kept
   */
  const reconcileSelection = (wanted, additive) => {
    let changed = false;

    model.selection.get().forEach((id) => {
      if (wanted.has(id)) return;
      if (additive && selectionAtStart.has(id)) return;
      model.selection.remove(id, true);
      changed = true;
    });

    wanted.forEach((id) => {
      if (model.selection.has(id)) return;
      model.selection.add(id, true);
      changed = true;
    });

    if (changed) {
      events.privateFire('redraw', 2);
      events.fire('selection-change');
    }
  };

  /**
   * Finds everything inside the world-space rectangle and selects it.
   *
   * Nodes are tested by centre point, so a node counts as selected only when its position is
   * inside — not when it merely overlaps. Links follow the `marqueeLinkSelection` option:
   *
   *   `off`     links are never selected by marquee
   *   `centre`  the link's own midpoint must be inside
   *   `ends`    both endpoints must be inside, so a link is only caught along with both its nodes
   */
  const selectWithinRect = (additive) => {
    const linkMode = options.marqueeLinkSelection;
    const wanted = new Set();

    const nodes = model.getShownNodes();
    const links = model.getShownLinks();

    forEachValue(nodes, (node, id) => {
      if (worldRect.x1 <= node.x && node.x <= worldRect.x2
        && worldRect.y1 <= node.y && node.y <= worldRect.y2) {
        wanted.add(id);
      }
    });

    if (linkMode !== 'off') {
      forEachValue(links, (link, id) => {
        if (linkMode === 'centre') {
          // `_x`/`_y` are the link's computed midpoint, which accounts for any offset curvature.
          if (worldRect.x1 <= link._x && link._x <= worldRect.x2
            && worldRect.y1 <= link._y && link._y <= worldRect.y2) {
            wanted.add(id);
          }
        } else if (linkMode === 'ends') {
          const from = nodes[link.id1];
          const to = nodes[link.id2];
          if (worldRect.x1 <= from.x && from.x <= worldRect.x2
            && worldRect.y1 <= from.y && from.y <= worldRect.y2
            && worldRect.x1 <= to.x && to.x <= worldRect.x2
            && worldRect.y1 <= to.y && to.y <= worldRect.y2) {
            wanted.add(id);
          }
        }
      });
    }

    reconcileSelection(wanted, additive);
  };

  return {
    type: DRAGGER_TYPE,
    // Selection changes no geometry, so no rebuild is needed.
    rebuild: 0,
    scrollable: true,
    getCursor: () => 'crosshair',
    getLastProps: () => lastProps,
    setLastProps: (props) => {
      lastProps = props;
    },

    /**
     * Draws the marquee into the handles layer.
     *
     * The layer and layer path are saved and restored around the copy, so this reaches over the
     * caller's current target without disturbing it — the marquee belongs on top of everything
     * regardless of what was being drawn when the generate pass reached it. The path is cleared
     * because the marquee is chart furniture, not part of any item's tree.
     */
    generate(target) {
      const previousLayer = target.getLayer();
      const previousPath = target.getLayerPath();

      target.setLayerPath(null);
      target.setLayer(LAYER.HANDLES);
      target.copyPrimitive(outline);

      target.setLayerPath(previousPath);
      target.setLayer(previousLayer);
    },

    dragMove(pointer) {
      lastProps = pointer;
      if (ended) return;

      // Either modifier means "add to what was already selected". `consistentCtrl` is the
      // platform-normalised control key, so this is cmd on a Mac.
      const { consistentCtrl, shift } = pointer.modifierKeys;
      const additive = consistentCtrl || shift;

      updateRects(getView(), pointer.x, pointer.y);
      selectWithinRect(additive);
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      getView().cancelScroll();
      const { x, y } = lastProps;

      if (legacyEvents.trigger('dragend', GESTURE, null, x, y) || cancelled) {
        /*
         * Rolled back to the pre-drag selection. `hasChanged` is asked *before* the rollback,
         * because afterwards the selection matches `selectionAtStart` by construction and the
         * question could no longer be answered. The event is then fired only if the round trip
         * actually left things different from where they started.
         */
        const changed = model.selection.hasChanged(selectionAtStart);

        model.selection.clear(true);
        selectionAtStart.forEach((id) => {
          model.selection.add(id, true);
        });

        if (changed) events.fire('selection-change');
      } else {
        // DEVIATION PRESERVED (GAPS.md §5): the committed path fires the legacy
        // `selectionchange` with no arguments, while the cancelled path fires the modern
        // `selection-change` instead. The two event APIs are notified on opposite branches. Left
        // as found — both are public, and either change would break one set of handlers.
        legacyEvents.trigger('selectionchange');
      }

      legacyEvents.trigger('dragcomplete', GESTURE, null, x, y);
    },
  };
}
