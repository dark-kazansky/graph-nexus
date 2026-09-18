/**
 * The drag gesture that bows a link away from the straight line between its ends.
 *
 * A link's curvature is stored as a single number, `off` — the signed perpendicular distance from
 * the straight line joining its endpoints. Dragging a link sets that number from where the pointer
 * is relative to that line, which means the maths here is point-to-line distance rather than
 * anything about the rendered curve.
 *
 * Two thresholds shape the feel of the gesture, and both matter:
 *
 *   **8** a dead zone before the drag engages. Grabbing an already-bowed link would otherwise
 *         snap it instantly to the pointer. The link stays put until the pointer has moved 8 units
 *         of perpendicular distance away from the link's *original* offset, at which point the
 *         pointer has effectively caught up with the link and can take it over smoothly.
 *   **12** a snap-to-straight zone. Restoring a link to exactly straight by hand is fiddly, so any
 *         resulting offset within 12 of zero becomes exactly zero.
 *
 * Dragging one link of a multi-link selection drags them all. The grabbed link follows the pointer
 * **absolutely**, while the others shift **relatively** — the same world displacement applied on
 * top of each link's own original offset, evaluated at its own midpoint. That distinction is the
 * point: links that started out differently bowed keep their difference in curvature instead of
 * being flattened to a single value.
 *
 * Refactored from the minified bundle: `pp` -> linkOffsetDragger.
 */

import { forEachValue, idSuffix } from '../chart/coreUtils.js';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'offset';

/** Perpendicular travel required before the drag takes hold of the link. */
const ENGAGE_THRESHOLD = 8;

/** Offsets closer to straight than this snap to exactly straight. */
const SNAP_TO_STRAIGHT = 12;

/**
 * @param {object} chart needs `legacyEvents`, `events`, `model`, `getView`
 * @param {object} grabbedLink the link under the pointer
 * @param {object} pointerProps the pointer state at drag start
 * @returns {?object} a dragger, or null if a legacy `dragstart` handler vetoed the gesture
 */
export function linkOffsetDragger(chart, grabbedLink, pointerProps) {
  const { legacyEvents, events, model, getView } = chart;
  const { dragging: { startX, startY } } = pointerProps;

  let ended = false;
  let lastProps = pointerProps;

  if (legacyEvents.trigger(
    'dragstart', GESTURE, grabbedLink.id, startX, startY, idSuffix(grabbedLink.id),
  )) {
    return null;
  }

  /** Offsets as they were before the drag, for restoring on cancel and for relative moves. */
  const originalOffsets = {};
  /** Offsets as the drag is currently proposing them. */
  const workingOffsets = {};
  /** Per link: still inside the dead zone, so not yet following the pointer. */
  const withinDeadZone = {};

  const enrol = (id) => {
    const item = model.getByID(id);
    // Only links have an offset; a mixed selection quietly contributes just its links.
    if (item && item.type === 'link') {
      originalOffsets[id] = item.off || 0;
      workingOffsets[id] = item.off || 0;
      withinDeadZone[id] = true;
    }
  };

  // Dragging a selected link moves the whole selection; dragging an unselected one moves only it.
  if (model.selection.has(grabbedLink.id)) {
    model.selection.get().forEach(enrol);
  } else {
    enrol(grabbedLink.id);
  }

  const dragIds = Object.keys(workingOffsets);

  /**
   * Works out one link's proposed offset from a reference point, honouring both thresholds.
   *
   * For the grabbed link the reference point is the pointer in view coordinates and the resulting
   * perpendicular distance *is* the offset. For the others the reference point is already in world
   * coordinates and the distance is a delta added to that link's own original offset — so links
   * that started out differently bowed stay differently bowed.
   */
  const applyOffsetFrom = (view, link, refX, refY) => {
    const isGrabbed = link === grabbedLink;

    const worldX = isGrabbed ? view.viewToWorldX(refX) : refX;
    const worldY = isGrabbed ? view.viewToWorldY(refY) : refY;

    // An end inside a collapsed combo is represented by the visible ancestor standing in for it.
    const from = model.firstVisibleItemInAncestry(link.id1);
    const to = model.firstVisibleItemInAncestry(link.id2);

    /*
     * Signed perpendicular distance from the reference point to the line `from` -> `to`. The sign
     * is what lets a link bow to either side.
     *
     * Note the orientation: for a left-to-right link the result is *negative* below the line in
     * view coordinates, so a stored `off` of +50 corresponds to a pointer 50 units **above** it.
     * Verified by test rather than assumed — the naive reading is backwards.
     */
    const spanX = to.x - from.x;
    const spanY = to.y - from.y;
    let offset = (spanX * (from.y - worldY) - (from.x - worldX) * spanY)
      / Math.sqrt(spanX * spanX + spanY * spanY);

    // Once the pointer has pulled far enough from where the link already was, the drag engages
    // and stays engaged for the rest of the gesture.
    if (withinDeadZone[link.id] && Math.abs(offset - originalOffsets[link.id]) > ENGAGE_THRESHOLD) {
      withinDeadZone[link.id] = false;
    }

    if (!withinDeadZone[link.id]) {
      const proposed = isGrabbed ? offset : offset + originalOffsets[link.id];
      if (Math.abs(proposed) < SNAP_TO_STRAIGHT) {
        // Both branches land on a final offset of exactly zero; they differ only because the
        // grabbed link's offset is absolute and the others' is relative.
        offset = isGrabbed ? 0 : -originalOffsets[link.id];
      }
      workingOffsets[link.id] = isGrabbed ? offset : offset + originalOffsets[link.id];
    }
  };

  return {
    type: 'link',
    rebuild: 2,
    scrollable: true,
    getDragIds: () => dragIds,
    getCursor: () => 'move',
    getLastProps: () => lastProps,
    setLastProps: (props) => {
      lastProps = props;
    },

    dragMove(pointer) {
      if (ended) return;
      lastProps = pointer;

      const { x, y } = pointer;
      const view = getView();

      // Converted as a difference of two conversions rather than scaling the screen delta, so it
      // stays correct for any view transform, not just a uniform zoom.
      const worldDx = view.viewToWorldX(x) - view.viewToWorldX(startX);
      const worldDy = view.viewToWorldY(y) - view.viewToWorldY(startY);

      forEachValue(workingOffsets, (_offset, id) => {
        const link = model.getByID(id);
        if (!link) return;

        if (link === grabbedLink) {
          applyOffsetFrom(view, link, x, y);
        } else {
          // A non-grabbed link is measured from its own midpoint shifted by the world drag, so
          // every link in the selection bows by the same amount regardless of where it sits.
          const from = model.firstVisibleItemInAncestry(link.id1);
          const to = model.firstVisibleItemInAncestry(link.id2);
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;
          applyOffsetFrom(view, link, midX + worldDx, midY + worldDy);
        }

        model.setLinkOffset(id, workingOffsets[id]);
      });
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      const { x, y } = lastProps;
      getView().cancelScroll();

      const vetoed = legacyEvents.trigger('dragend', GESTURE, grabbedLink.id, x, y) || cancelled;

      // A link deleted mid-drag means there is nothing to commit or restore.
      if (model.getByID(grabbedLink.id)) {
        if (vetoed) {
          forEachValue(workingOffsets, (_offset, id) => {
            model.setLinkOffset(id, originalOffsets[id]);
          });
        } else if (lastProps.dragging.started) {
          /*
           * `prechange` exists so handlers can capture the state *before* the change, typically to
           * record an undo step. By this point the offsets have already been mutated live on every
           * frame, so the model is rewound to the original offsets, `prechange` is fired against
           * that, and the dragged offsets are then re-applied.
           *
           * Without the rewind an undo handler would record the post-drag state and undo would do
           * nothing.
           */
          const draggedOffsets = [];

          forEachValue(originalOffsets, (originalOffset, id) => {
            draggedOffsets.push({ id, off: model.getByID(id).off });
            model.setLinkOffset(id, originalOffset);
          });

          legacyEvents.trigger('prechange', GESTURE);
          events.fire('prechange', { type: GESTURE });

          draggedOffsets.forEach(({ id, off }) => {
            model.setLinkOffset(id, off);
          });
        }
      }

      legacyEvents.trigger('dragcomplete', GESTURE, grabbedLink.id, x, y);
    },
  };
}
