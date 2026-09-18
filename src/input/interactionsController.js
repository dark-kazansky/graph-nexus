/**
 * Draggers, hover and cursor state: the mutable part of pointer interaction.
 *
 * Artifact provenance (19500-19596): `uM` -> `createInteractionsController`.
 *
 * Two draggers exist at once and the distinction matters. The **active** dragger is a real drag in
 * progress. The **fake** dragger is a provisional one — created on hover over a resize handle or a
 * link end, so the cursor and any preview chrome are right *before* the user commits. Only the active
 * one fires `drag-end`; both are torn down by `stopDrag`.
 *
 * ### Two lost declarations, recovered from their use
 * `{ ..., getActiveDragger: s, getFakeDragger: g, ... }` — neither `s` nor `g` is declared anywhere in
 * `uM`, and both resolve outward to module scope, which is the same masked-binding shape as
 * `privateGetContainer`/`privateGetElement` in `GAPS.md`.
 *
 * Unlike the `animated`/`currentArrowLength` pair in `itemGenerator.js`, these two *are* recoverable,
 * and by the same argument that recovered `privateGetContainer`: the names are `get<X>`, the module
 * holds exactly one binding called `<X>` for each, and every other accessor in this factory is a
 * plain closure read over that binding. There is no alternative reading that also explains why the
 * two locals exist and are written by `setActiveDragger`/`setFakeDragger` but never otherwise read.
 * Reconstructed as `() => activeDragger` and `() => fakeDragger`.
 *
 * ### `stopDrag`'s two-argument story
 * It is called both as `stopDrag()` — from `setActiveDragger`, when the chart turns out to be locked —
 * and as `stopDrag(cancelled)` from the pointer handlers. The `stopping` guard makes it idempotent,
 * which is load-bearing: `endDrag` can synchronously trigger a render that lands back here.
 */

import { delay, idWithoutSuffix } from '../chart/coreUtils.js';
import { createLinkDragger } from '../core/createLinkDragger.js';
import { createItemEvent } from '../core/eventPayloads.js';
import { handleHoverMove } from './inputWiring.js';
import { LAYER } from '../core/layerStack.js';

export function createInteractionsController(events, legacyEvents) {
  let services = null;
  let activeDragger = null;
  let fakeDragger = null;
  let stopping = false;
  let movedPointer;
  let setCursor = () => {};
  let lastHoverKey;
  let hoverTimer = null;

  const getActiveDragger = () => activeDragger;
  const getFakeDragger = () => fakeDragger;

  function setActiveDragger(dragger) {
    activeDragger = dragger;
    stopping = false;
    if (services?.controller.lock()) stopDrag();
  }

  function createNewLinkEndDragger(linkId, pointer) {
    if (!services) return;

    const { startX, startY } = pointer.dragging;
    const placeholderLink = services.model.getLinkByID(idWithoutSuffix(linkId));
    setActiveDragger(createLinkDragger(services, placeholderLink, pointer));

    if (activeDragger && linkId) {
      setCursor(activeDragger.getCursor(startX, startY));
    }
  }

  function setCursorFn(callback) {
    setCursor = callback;
  }

  function updateCursor(cursor) {
    setCursor(cursor || 'auto');
  }

  function setFakeDragger(dragger) {
    fakeDragger = dragger;
    stopping = false;
  }

  function stopDrag(cancelled) {
    const dragger = activeDragger ?? fakeDragger;
    if (!dragger || stopping) return;

    stopping = true;
    let shouldCancel = !!cancelled;
    const lastProps = dragger.getLastProps();

    if (activeDragger) {
      const dragIds = activeDragger.getDragIds ? activeDragger.getDragIds() : [];
      const event = createItemEvent(lastProps, services, {
        dragIds: [...dragIds],
        type: activeDragger.type,
      });
      if (shouldCancel) event.preventDefault();
      events.fire('drag-end', event);
      shouldCancel = shouldCancel || event.defaultPrevented;
    }

    activeDragger = null;
    dragger.endDrag(shouldCancel, !!fakeDragger);
    fakeDragger = null;
    setCursor('auto');
    services?.controller.render();
  }

  function generateDragger(generator, skip) {
    if (skip || !services || !activeDragger?.generate) return;

    const previousPath = generator.getLayerPath();
    generator.setLayerPath(null);
    generator.setLayer(LAYER.DRAGGERS);
    activeDragger.generate(generator);
    generator.setLayerPath(previousPath);
  }

  function handlePointerMove(afterDraw) {
    if (!movedPointer || !services) return;

    const { hittest } = services.controller;
    let id;
    if (afterDraw && activeDragger?.afterDraw) id = activeDragger.afterDraw(hittest);
    if (id === undefined) id = hittest(movedPointer.x, movedPointer.y);

    movedPointer.id = id;
    handleHoverMove(movedPointer, services);
    movedPointer = null;
  }

  function setPointerMoved(pointer) {
    movedPointer = pointer;
  }

  function hoverCallback(pointer) {
    const { x, y, id } = pointer;
    const subId = pointer.subItem?.subId || null;
    const hoverKey = id && subId ? id + subId : id;

    return () => {
      if (activeDragger || !(id === null || (id && services?.model.getByID(id)))
        || hoverKey === lastHoverKey) return;

      const truncate = services?.controller.getInternalChartOptions().truncateLabels;
      const showTruncatedLabel = truncate?.showOnHover
        && (truncate?.maxLength ?? 0) < Number.MAX_SAFE_INTEGER;

      lastHoverKey = hoverKey;
      services?.model.setHoverState(id, showTruncatedLabel);
      legacyEvents.trigger('hover', id, x, y, subId);
      events.fire('hover', pointer);
    };
  }

  function deferHover(pointer) {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = delay(
      hoverCallback(pointer),
      services?.controller.getInternalChartOptions().hover,
    );
  }

  function destroy() {
    if (hoverTimer) clearTimeout(hoverTimer);
  }

  function setServices(chartServices) {
    services = chartServices;
  }

  return {
    createNewLinkEndDragger,
    deferHover,
    destroy,
    generateDragger,
    getActiveDragger,
    getFakeDragger,
    handlePointerMove,
    setActiveDragger,
    setCursorFn,
    setFakeDragger,
    setPointerMoved,
    setServices,
    stopDrag,
    updateCursor,
  };
}
