/**
 * The drag gesture that pans the view.
 *
 * Distinct from `panDragger`, which is a near-empty placeholder for a pan driven elsewhere. This one
 * does the work: it holds the view offsets as of drag start and rewrites them each frame from the
 * pointer's displacement.
 *
 * The interesting part is `rebaseline`. Panning is expressed as "original offset plus pointer
 * displacement", which is only meaningful while the zoom is fixed — a zoom changes how many world
 * units a pixel of displacement is worth, so the accumulated delta becomes wrong the instant the
 * user zooms mid-pan. Rather than trying to rescale it, the baseline is reset: current offsets and
 * the current pointer position become the new origin, so the drag continues smoothly from wherever
 * the zoom left it.
 *
 * Refactored from the minified bundle: `Ap` -> viewPanDragger.
 */

/** The dragger type seen by the interactions controller. */
const DRAGGER_TYPE = 'pan';

/** The gesture name reported to the legacy event API. */
const GESTURE = 'hand';

/**
 * @param {object} chart needs `events`, `legacyEvents`, `getView`
 * @param {object} pointerProps the pointer state at drag start
 * @param {function} onRefused called if a legacy handler refuses the gesture, so the caller can
 *   undo whatever it did in anticipation of a pan
 * @returns {?object} a dragger, or null if a legacy `dragstart` handler refused
 */
export function viewPanDragger(chart, pointerProps, onRefused) {
  const { events, legacyEvents, getView } = chart;

  // Reassigned by `rebaseline`, hence `let`.
  let { dragging: { startX, startY } } = pointerProps;

  let ended = false;

  /** Axis constraints. Both permitted unless a legacy handler narrows them. */
  const direction = { horizontalMovement: true, verticalMovement: true };

  /*
   * CORRUPTION FIXED (GAPS.md §2c, three sites in this function). Each read `events(pointer, [])`,
   * calling the event bus as a function — the `X(t, [])` fingerprint. The intended callee is
   * `getView()`, which is unambiguous here: the result is immediately asked for `.offsetX()`,
   * `.offsetY()` and `.zoom()`, and `events.fire('view-change')` appears two lines later in the same
   * scope, so `events` is definitely the event bus and definitely not callable.
   */
  const view = getView();

  /** The view offsets this pan is measured from. Reset by `rebaseline` after a zoom. */
  let baseOffsetX = view.offsetX();
  let baseOffsetY = view.offsetY();

  /** The accumulated pan, kept so `endDrag` can tell whether anything actually moved. */
  let panX = 0;
  let panY = 0;

  let lastProps = pointerProps;
  let baseZoom = view.zoom();

  const legacyRequest = legacyEvents.trigger('dragstart', GESTURE, null, startX, startY, null);

  if (legacyRequest) {
    /*
     * Inverted relative to `nodeMoveDragger`: there a plain object is a request and `true` is the
     * veto, whereas here *anything that is not a plain object* refuses. A plain object is instead
     * read as axis constraints, so a handler can permit a horizontal-only pan.
     */
    const isPlainish = typeof legacyRequest === 'object'
      && legacyRequest !== null
      && !(legacyRequest instanceof Date)
      && !Array.isArray(legacyRequest);

    if (!isPlainish) {
      onRefused();
      return null;
    }

    // `x` and `y` rather than the long names, since this is the legacy API's own vocabulary.
    // Nullish-coalesced, so an explicit `false` narrows and an absent key leaves the default.
    direction.horizontalMovement = legacyRequest.x ?? direction.horizontalMovement;
    direction.verticalMovement = legacyRequest.y ?? direction.verticalMovement;
  }

  /** Recomputes the pan from the pointer's total displacement, honouring axis locks. */
  const updatePan = (pointerX, pointerY) => {
    panX = pointerX - startX;
    panY = pointerY - startY;

    if (direction) {
      if (!direction.horizontalMovement) panX = 0;
      if (!direction.verticalMovement) panY = 0;
    }
  };

  /**
   * Resets the baseline if the zoom changed since the last frame.
   *
   * Both halves have to move together: the offsets are re-read *and* the drag origin is set to the
   * last pointer position. Doing only one would make the view jump by the whole accumulated delta.
   */
  const rebaseline = (currentView) => {
    const zoom = currentView.zoom();
    if (zoom === baseZoom) return;

    baseOffsetX = currentView.offsetX();
    baseOffsetY = currentView.offsetY();
    startX = lastProps.x;
    startY = lastProps.y;
    baseZoom = zoom;
  };

  /** Writes offsets relative to the baseline and announces the change on both event APIs. */
  const applyOffsets = (currentView, offsetX, offsetY) => {
    currentView.offsetX(baseOffsetX + offsetX);
    currentView.offsetY(baseOffsetY + offsetY);
    events.fire('view-change');
    legacyEvents.trigger('viewchange');
  };

  return {
    type: DRAGGER_TYPE,
    // Panning changes no item geometry.
    rebuild: 0,
    direction,
    getCursor: () => 'move',
    getLastProps: () => lastProps,
    setLastProps: (props) => {
      lastProps = props;
    },

    dragMove: (pointer) => {
      if (ended) return;

      /*
       * DEVIATION PRESERVED (GAPS.md §5): `started` is read from the *initial* props object, not
       * from the incoming pointer. This works only because the pointer layer mutates its props
       * object in place rather than allocating a new one each frame (the same aliasing
       * `handleDragMove` relies on when it assigns `pointer.id`). Every other dragger consults the
       * current pointer. Left as found: correcting it would change when a pan first engages, and
       * the aliasing means the two agree in practice.
       */
      if (pointerProps.dragging.started) {
        const currentView = getView();

        rebaseline(currentView);
        updatePan(pointer.x, pointer.y);

        currentView.offsetX(baseOffsetX + panX);
        currentView.offsetY(baseOffsetY + panY);
        events.fire('view-change');
        legacyEvents.trigger('viewchange');
      }

      // Recorded even before the drag threshold, so `rebaseline` has a pointer position to fall
      // back on and `endDrag` can report where the gesture finished.
      lastProps = pointer;
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      const { x, y, dragging: { started } } = lastProps;

      if (legacyEvents.trigger('dragend', GESTURE, null, x, y) || cancelled) {
        // Rewind to the baseline offsets, but only if the view actually moved — otherwise this
        // would fire a spurious `view-change` for a pan that never happened.
        if (Math.abs(panX) + Math.abs(panY) > 0) applyOffsets(getView(), 0, 0);
      } else if (!started) {
        // A press that never became a drag is a background click, which the legacy API reports as a
        // selection change. Only on the committed branch, since a cancelled click is not a click.
        legacyEvents.trigger('selectionchange');
      }

      legacyEvents.trigger('dragcomplete', GESTURE, null, x, y);
    },
  };
}
