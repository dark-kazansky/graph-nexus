/**
 * The drag gesture that creates a link.
 *
 * The trick is that no link is created during the drag. The caller has already inserted a
 * **placeholder link** whose target is a **placeholder node**, and this dragger simply moves that
 * invisible node under the cursor. So the rubber-band line the user sees is an ordinary link being
 * rendered normally, not special-cased draw code. Only on drop is a real link built and both
 * placeholders thrown away.
 *
 * Refactored from the minified bundle: `gp` -> createLinkDragger.
 */

import { cloneDeep, idWithoutSuffix } from '../chart/coreUtils.js';
import { dragDelta, fireDragOver, setHitTestingDisabled } from './dragInteraction.js';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'dummy';

/**
 * @param {object} chart needs `model`, `events`, `legacyEvents`, `controller`, `getView`
 * @param {object} placeholderLink the link already inserted by the caller; `id1` is the real
 *   source, `id2` is the placeholder node that will follow the cursor
 * @param {object} pointerProps the pointer state at drag start
 * @returns {?object} a dragger, or null if a legacy `dragstart` handler vetoed the gesture
 */
export function createLinkDragger(chart, placeholderLink, pointerProps) {
  const { model, events, legacyEvents, controller, getView } = chart;
  const { getByID, moveNode, moveAllNodesTo, removeItem } = model;
  const { dragging: { startX, startY } } = pointerProps;

  let lastProps = pointerProps;
  let ended = false;
  let hitTestingSuspended = false;

  // Vetoing here means the gesture never begins, so nothing needs undoing.
  if (legacyEvents.trigger('dragstart', GESTURE, placeholderLink.id, startX, startY, null)) {
    return null;
  }

  const placeholderNodeId = placeholderLink.id2;

  /*
   * CORRUPTION FIXED (GAPS.md §2c, four sites in this function). Every one of these read
   * `legacyEvents(pointer, [])` — calling the legacy event bus as if it were a function. The
   * `X(t, [])` fingerprint: the intended callee is `getView()`. Corroborated by
   * `linkOffsetDragger` immediately below in the bundle, which is undamaged and spells the same
   * idiom `getView().cancelScroll()` explicitly. Left as found these would throw
   * "legacyEvents is not a function" the instant a link drag started.
   */
  const dragOrigin = {
    x: getView().viewToWorldX(startX),
    y: getView().viewToWorldY(startY),
  };

  let lastOverId;

  // `moveAllNodesTo` works from a map of node to original position, so a delta can be applied
  // repeatedly from the same baseline without accumulating drift.
  const placeholderNode = getByID(placeholderNodeId);
  const { x: originalX, y: originalY } = placeholderNode;
  const nodesToMove = new Map();
  nodesToMove.set(placeholderNode, { x: placeholderNode.x, y: placeholderNode.y });

  const sourceId = () => placeholderLink.id1;

  /** Puts the placeholder node back, so it is deleted from where it started. */
  const restorePlaceholderNode = () => {
    moveNode(placeholderNodeId, originalX, originalY, () => {});
  };

  const dragIds = [placeholderLink.id];

  return {
    type: 'create-link',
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

      /*
       * Hit testing is suspended lazily, on the first actual move rather than at drag start.
       * A press with no movement therefore never disturbs it. Both placeholders have to be
       * excused: they sit directly under the cursor and would otherwise shadow the drop target
       * the user is aiming at.
       */
      if (!hitTestingSuspended) {
        setHitTestingDisabled(model, placeholderNodeId, true);
        setHitTestingDisabled(model, placeholderLink.id, true);
        events.privateFire('redraw', 2);
        hitTestingSuspended = true;
      }

      const delta = dragDelta(getView(), pointer, dragOrigin);
      lastProps = pointer;
      moveAllNodesTo(nodesToMove, delta.dx, delta.dy);
    },

    /**
     * Called after each draw with a hit-test function, since what is under the cursor can only be
     * known once the frame reflects the moved placeholder. The result is stashed on the pointer
     * props so `endDrag` knows the drop target without hit testing again.
     */
    afterDraw(hitTest) {
      const { x, y } = lastProps;
      const overId = hitTest(x, y);
      lastProps.id = overId;
      lastOverId = fireDragOver(
        'create-link', dragIds, lastProps, lastOverId, events, legacyEvents, chart,
      );
      return overId;
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      const { x, y, id: overId } = lastProps;
      let targetId = idWithoutSuffix(overId);

      getView().cancelScroll();

      const vetoed = legacyEvents.trigger('dragend', GESTURE, targetId, x, y) || cancelled;

      // Unconditional: the placeholder node is about to be removed either way, and leaving it
      // displaced would move the real node it stands in for if anything still refers to it.
      restorePlaceholderNode();

      // DEVIATION PRESERVED (GAPS.md §5): the legacy `prechange` fires here, before the veto is
      // consulted, so a cancelled drag still announces a change that never happens. The modern
      // `prechange` below is correctly inside the guard. Left as found — legacy handlers may rely
      // on the pairing with `dragcomplete`, which also fires unconditionally.
      legacyEvents.trigger('prechange', 'move');

      // A link needs a real target that exists, and self-links are refused.
      if (!vetoed && getByID(targetId) && targetId !== sourceId()) {
        events.fire('prechange', { type: 'move' });

        /*
         * `dPropFilter` is the *recurse* filter, not the *include* filter, so the caller's own `d`
         * data object is carried onto the real link **by reference** rather than deep-copied. That
         * is deliberate: `d` is arbitrary user data and may be large or cyclic. Sharing is safe
         * here because the placeholder is deleted immediately below, leaving one owner.
         */
        const realLink = cloneDeep(placeholderLink, undefined, cloneDeep.dPropFilter);
        realLink.id2 = targetId;

        // Transient drag state must not survive onto the real link.
        delete realLink.off;
        delete realLink._du;
        delete realLink._disableHitTesting;

        removeItem([placeholderNodeId, placeholderLink.id]);
        controller.merge([realLink]);
      } else {
        // Signals "no link was created" to the completion handler.
        targetId = null;
      }

      legacyEvents.trigger('dragcomplete', GESTURE, targetId, x, y);
    },
  };
}
