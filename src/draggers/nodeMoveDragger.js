/**
 * The drag gesture that moves nodes.
 *
 * The most involved dragger, because working out *which* nodes to move is most of the job. The set
 * is assembled from up to four sources — the grabbed node, the current selection, an `alsoDrag`
 * option, and the combo parents of all of those — and then reduced to **roots**: nodes with no
 * dragged ancestor. Only roots are actually moved, since moving a combo already carries its
 * children, and moving both would displace the children twice.
 *
 * Positions are mutated live during the drag and committed at the end, with a rewind so `prechange`
 * handlers observe the pre-drag state (the same pattern as `linkOffsetDragger`).
 *
 * Refactored from the minified bundle: `bp` -> comboParentsOf, `xp` -> alsoDragFromLegacyRequest,
 * `vp` -> nodeMoveDragger.
 */

import { idSuffix, idWithoutSuffix, toIdLookup } from '../chart/coreUtils.js';
import { dragDelta, fireDragOver, setHitTestingDisabled } from '../input/dragInteraction.js';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'move';

/** The dragger type seen by the interactions controller. */
const DRAGGER_TYPE = 'node';

/**
 * The top-level combo ancestor of every node in `ids` that has a parent.
 *
 * Used when `dragCombos` is on: grabbing a node inside a combo should move the whole combo, so the
 * combo is added to the drag set and the root reduction later drops the node itself.
 *
 * Non-nodes and parentless nodes contribute nothing.
 */
export function comboParentsOf(model, ids) {
  const { topParentId, getByID } = model;
  const parents = [];

  ids.forEach((id) => {
    const item = getByID(id);
    if (item?.type === 'node' && item.parentId) parents.push(topParentId(item.parentId));
  });

  return parents;
}

/**
 * Reads an `alsoDrag` set out of whatever a legacy `dragstart` handler returned.
 *
 * The legacy API is loose here: a handler may return an array of ids, or an object with an `add`
 * array, or something meaningless. Anything unrecognised yields an empty lookup rather than
 * throwing, so a stray return value from user code cannot break the drag.
 *
 * The `Date` and `Array` exclusions look redundant against the `Array.isArray` already tested, but
 * they guard the `typeof x === 'object'` branch, which is true for both.
 *
 * @returns {Object<string, true>} a base-id lookup
 */
export function alsoDragFromLegacyRequest(request) {
  if (Array.isArray(request)) return toIdLookup(request);

  const isPlainish = typeof request === 'object'
    && request !== null
    && !(request instanceof Date)
    && !Array.isArray(request);

  if (isPlainish && Array.isArray(request.add)) return toIdLookup(request.add);

  return {};
}

/**
 * @param {object} chart needs `model`, `legacyEvents`, `events`, `getView`
 * @param {object} pointerProps the pointer state at drag start
 * @param {object} options `alsoDrag`, `dragCombos`, `horizontalMovement`, `verticalMovement`
 * @returns {?object} a dragger, or null if a legacy handler returned exactly `true`
 */
export function nodeMoveDragger(chart, pointerProps, options) {
  const { id: pointerId, dragging: { startX, startY } } = pointerProps;
  const { model, legacyEvents, events, getView } = chart;

  let lastProps = pointerProps;
  let ended = false;
  let hitTestingSuspended = false;
  let beforeFirstDraw = true;

  /*
   * The raw pointer id is passed through, sub-id and all: the model's `getByID` strips it
   * internally (verified at bundle line 21115 — `return nodes[Kt(t)] || links[Kt(t)] || null`), so
   * grabbing a node by its label or a glyph still identifies the node. The legacy triggers below do
   * strip it explicitly, because they are handed the id rather than looking it up.
   */
  const grabbedItem = pointerId && model.getByID(pointerId);
  const grabbedNodeId = grabbedItem && grabbedItem.type === 'node' ? grabbedItem.id : null;

  /** Dragging a selected node moves the whole selection. A drag on empty space also counts. */
  const dragsSelection = !grabbedNodeId || model.selection.has(grabbedNodeId);

  let toMove = new Set();

  const legacyRequest = legacyEvents.trigger(
    'dragstart', GESTURE, grabbedNodeId, startX, startY, idSuffix(pointerId),
  );

  if (legacyRequest) {
    // Exactly `true` refuses the drag. Any other truthy value is a *request* to also drag things,
    // so the handler can extend the gesture instead of only vetoing it.
    if (legacyRequest === true) return null;
    Object.keys(alsoDragFromLegacyRequest(legacyRequest)).forEach(id => toMove.add(id));
  } else if (options.alsoDrag) {
    // The option is only consulted when no legacy handler spoke, so a handler's request wins.
    if (Array.isArray(options.alsoDrag)) {
      options.alsoDrag.forEach(id => toMove.add(id));
    } else {
      toMove.add(options.alsoDrag);
    }
  }

  // Only nodes can be moved; ids naming links or nothing are dropped rather than crashing later.
  toMove.forEach((id) => {
    if (model.getByID(id)?.type !== 'node') toMove.delete(id);
  });

  if (options.dragCombos && (dragsSelection || grabbedNodeId)) {
    const basis = dragsSelection ? model.selection.get() : [grabbedNodeId];
    comboParentsOf(model, basis).forEach(id => toMove.add(id));
  }

  /** Current positions of the given ids, as a property patch. */
  const positionsOf = ids => ids.map((id) => {
    const node = model.getByID(id);
    return { id: node.id, x: node.x, y: node.y };
  });

  if (dragsSelection) {
    model.selection.get().forEach((id) => {
      if (model.getByID(id)?.type === 'node') toMove.add(id);
    });
  }

  /**
   * Whether the grabbed node has an explicit size, i.e. is an open combo rather than a point node.
   */
  const grabbedIsSized = grabbedNodeId
    ? Boolean(grabbedItem && grabbedItem.w && grabbedItem.h)
    : false;

  if (grabbedNodeId) {
    if (grabbedIsSized) {
      /*
       * A sized node is rebuilt into the set **first**. Set iteration order is insertion order, so
       * this makes the grabbed node element 0 of the roots array below — and `fireDragOver` skips
       * `dragIds[0]`. Without this an open combo being dragged would report drag-over onto itself.
       */
      const previous = toMove;
      toMove = new Set();
      toMove.add(grabbedNodeId);
      previous.forEach(id => toMove.add(id));
    } else {
      toMove.add(grabbedNodeId);
    }
  }

  /*
   * Reduce to roots.
   *
   * `getAncestryIds(id, true)` returns the chain ending with the node itself, so the last entry is
   * dropped before asking whether any *ancestor* is also being dragged. A node with a dragged
   * ancestor is left out of `roots`: its combo will carry it. Everything stays in `allDragged`,
   * which is what gets marked dirty and reported as the drag ids.
   */
  const roots = [];
  const allDragged = [];

  toMove.forEach((id) => {
    const ancestry = model.getAncestryIds(id, true).slice(0, -1);
    if (!ancestry.some(ancestorId => toMove.has(ancestorId))) roots.push(id);
    allDragged.push(id);
  });

  /** Original positions of the roots, the baseline every frame's delta is applied to. */
  const originalPositions = new Map();
  /** Every descendant of every root, needed only for suspending hit testing. */
  const comboChildren = [];

  roots.forEach((id) => {
    model.findAllComboChildren(comboChildren, id);
  });

  roots.forEach((id) => {
    const node = model.getByID(id);
    originalPositions.set(node, { x: node.x, y: node.y });
  });

  const dragOrigin = {
    x: getView().viewToWorldX(startX),
    y: getView().viewToWorldY(startY),
  };

  /** Puts every root back where it started. A zero delta from the baseline does exactly that. */
  const resetPositions = () => {
    model.moveAllNodesTo(originalPositions, 0, 0);
  };

  let lastOverId = pointerProps.id;

  allDragged.forEach(model.setDirty);

  /** Suspends or restores hit testing across the dragged nodes and all their descendants. */
  const setHitTesting = (disabled) => {
    comboChildren.forEach(id => setHitTestingDisabled(model, id, disabled));
    roots.forEach(id => setHitTestingDisabled(model, id, disabled));
  };

  return {
    type: DRAGGER_TYPE,
    rebuild: 1,
    scrollable: true,
    direction: options,
    getDragIds: () => allDragged,
    getCursor: () => 'move',
    getLastProps: () => lastProps,
    setLastProps: (props) => {
      lastProps = props;
    },

    /** Exposes a legacy handler's request object to the caller, if it returned one. */
    getLegacyDragStartRequest() {
      if (legacyRequest && typeof legacyRequest === 'object') return legacyRequest;
    },

    dragMove(pointer) {
      if (ended) return;

      // Lazily, on first movement: a press that never moves leaves hit testing alone.
      if (!hitTestingSuspended) {
        setHitTesting(true);
        hitTestingSuspended = true;
        events.privateFire('redraw', 2);
      }

      lastProps = pointer;

      const delta = dragDelta(getView(), pointer, dragOrigin);

      /*
       * Axis locking. Zeroing the delta rather than clamping the position means a constrained drag
       * still tracks freely along its permitted axis.
       *
       * Note both flags must be *explicitly* truthy: an options object without them locks the drag
       * completely. Callers in the bundle always pass a fully populated direction object (see
       * `viewPanDragger`, which defaults both to true before applying any legacy overrides), so an
       * absent flag means "no", not "unspecified".
       */
      if (options) {
        if (!options.horizontalMovement) delta.dx = 0;
        if (!options.verticalMovement) delta.dy = 0;
      }

      model.moveAllNodesTo(originalPositions, delta.dx, delta.dy);

      // Only until the first draw, and only for an unsized grabbed node: a sized one is already
      // being redrawn as a root, so this would be redundant.
      if (beforeFirstDraw && !grabbedIsSized && grabbedNodeId) model.setDirty(grabbedNodeId);

      // Roots move every frame, so they are promoted out of the cached item layers.
      model.drawInTransientLayer(roots);
    },

    afterDraw(hitTest) {
      const { x, y } = lastProps;
      beforeFirstDraw = false;

      const overId = hitTest(x, y);
      lastProps.id = overId;

      // `roots`, not `allDragged`: element 0 is what `fireDragOver` skips, and only a root can be
      // the thing the user actually grabbed.
      lastOverId = fireDragOver(
        DRAGGER_TYPE, roots, lastProps, lastOverId, events, legacyEvents, chart,
      );
      return lastOverId;
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      const { x, y, dragging: { started } } = lastProps;
      getView().cancelScroll();

      const baseId = idWithoutSuffix(pointerId);

      if (legacyEvents.trigger('dragend', GESTURE, baseId, x, y) || cancelled) {
        resetPositions();
      } else if (started) {
        /*
         * The same rewind as `linkOffsetDragger`: positions have been mutated live every frame, so
         * the dragged positions are captured, the model is rewound to the originals, `prechange` is
         * fired against that pre-drag state, and only then are the new positions committed
         * properly through `setProperties`.
         *
         * Without the rewind an undo handler would record the post-drag positions and undo would
         * do nothing.
         */
        const finalPositions = positionsOf(roots);
        resetPositions();

        legacyEvents.trigger('prechange', GESTURE);
        events.fire('prechange', { type: GESTURE });

        model.setProperties(finalPositions, false, true);
      }

      setHitTesting(false);
      // The whole set, not just the roots: children moved with their combo and need redrawing too.
      toMove.forEach(model.setDirty);

      legacyEvents.trigger('dragcomplete', GESTURE, baseId, x, y);
    },
  };
}
