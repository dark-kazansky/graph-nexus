/**
 * Builds the chart's collaborators and introduces them to each other.
 *
 * PARTIAL PORT: `VI` [23339-23340] [23368-23379] [24145-24147] — the chart controller (23338-24149, 812
 * lines). This is slice **eight**, and with `chartApiSurface.js` it closes `VI`.
 *
 * Artifact provenance. `VI`'s inner bindings, and the module-scope factories they call:
 *
 *   `a`  -> `element`        (`n.privateGetElement()`)   `l`  -> `iconAlignment`  (`Md`)
 *   `m`  -> `itemGenerator`  (`cM`)                      `y`  -> `normalizer`     (`or`)
 *   `b`  -> `widgetBuilder`  (`GI`)                      `x`  -> `model`          (`_M`)
 *   `w`  -> `mapFacade`      (`xM`)                      `M`  -> `viewport`       (`bA`)
 *   `I`  -> `overlays`       (`AA`)                      `E`  -> `controller`     (`lv`)
 *   `k`  -> `interactions`   (`uM`)                      `C`  -> `services`
 *   `S`  -> `imageExporter`  (`DA`)                      `L`  -> `pointerInput`   (`pd`)
 *   `ve` -> `drawScheduler`  (`vd`)                      `re` -> `mergeInto`
 *
 * ### Why the factories are injected rather than imported
 * Every one of them is a ported module, so importing them would be possible for most — but `lv`, the
 * controller, is **decomposed** across `brandingStrings.js`, `chartFadeAnimations.js` and
 * `waitSpinner.js`, so there is no single `createController` to import. Injecting the whole set keeps one
 * rule instead of two, and makes this module testable without standing up the entire library. The
 * construction **order** is the behaviour here, and that is what the suite pins.
 *
 * ### The order is not incidental
 * Nothing here can be reordered freely:
 *
 *  - the **item generator needs the icon alignment store**, so that comes first;
 *  - the **model needs the generator, the normaliser and the widget builder**, because it builds items;
 *  - the **map facade needs the internal API**, which is why the API objects are assembled *before* this
 *    runs even though they are useless until it finishes — a genuine circular dependency, broken by the
 *    facade only reading the API later;
 *  - the **controller needs almost everything**, so it is last;
 *  - and `setServices` is a **second pass**: the service bag mentions the controller and the controller
 *    needs the bag, so the bag cannot be a constructor argument.
 *
 * ### `getView` is a thunk, and that is load-bearing
 * The service bag holds `getView: () => viewport`, not `view: viewport`. `chartLifecycleApi.js` replaces
 * the viewport when the chart is resized or reloaded, and every holder of the bag has to see the new one.
 * A direct reference would pin the dead viewport.
 */

/** The viewport's initial size, replaced by the first real `setSize`. */
const INITIAL_VIEW_WIDTH = 100;
const INITIAL_VIEW_HEIGHT = 100;

/** The viewport's initial zoom. */
const INITIAL_ZOOM = 1;

/**
 * Constructs the collaborators, wires the service bag, and starts input handling.
 *
 * @param {object} parts
 * @param {object} parts.internalApi the assembled internal API (`chartApiSurface.js`)
 * @param {object} parts.events the modern event bus
 * @param {object} parts.legacyEvents the legacy event bus
 * @param {object} parts.imageManager
 * @param {object} parts.canvasApi the private canvas API; `privateGetElement`
 * @param {object|null} parts.webglRenderer `VI`'s fourth parameter, passed straight through to the
 *   controller and used nowhere else here. **`null` when WebGL is unavailable** — `componentBuilder.js`
 *   only builds one for a chart when WebGL is supported or explicitly demanded, and throws if it was
 *   demanded and failed. So the controller has to cope with its absence; that is the canvas2d path.
 * @param {object} parts.graphemes the unicode/grapheme helper
 * @param {object} parts.validatorTables the property-validator tables the normaliser is built from
 * @param {object} parts.factories the module factories, named as their exports
 * @returns {object} the collaborators, for the facade to keep in its shared `state`
 */
export function wireChartServices({
  internalApi, events, legacyEvents, imageManager, canvasApi, webglRenderer, graphemes,
  validatorTables, factories,
}) {
  const {
    createIconAlignmentStore, createItemGenerator, createItemNormalizer, createNodeWidgetBuilder,
    createInteractionController, createMapFacade, createViewport, createOverlayManager,
    createController, createInteractionsController, createImageExporter, createPointerInput,
    wireInputHandlers,
  } = factories;

  const element = canvasApi.privateGetElement();
  const iconAlignment = createIconAlignmentStore();

  // The generator reads ancestry through the internal API rather than the model, because the model is
  // what it is being built for.
  const itemGenerator = createItemGenerator(
    graphemes, iconAlignment,
    internalApi.privateGetAncestryIds, internalApi.privateFirstVisibleNodeInAncestry,
  );
  const normalizer = createItemNormalizer(validatorTables);
  const widgetBuilder = createNodeWidgetBuilder(graphemes);

  const model = createInteractionController(
    events, legacyEvents, itemGenerator, imageManager, normalizer, widgetBuilder,
  );
  const mapFacade = createMapFacade(internalApi, events, legacyEvents);
  const viewport = createViewport(
    INITIAL_VIEW_WIDTH, INITIAL_VIEW_HEIGHT, events, legacyEvents, INITIAL_ZOOM, mapFacade,
  );
  const overlays = createOverlayManager(events, legacyEvents, mapFacade, imageManager);
  const controller = createController(
    internalApi, events, legacyEvents, overlays, mapFacade, imageManager, webglRenderer,
    model, viewport, iconAlignment,
  );
  const interactions = createInteractionsController(events, legacyEvents);

  const services = {
    model,
    controller,
    interactionsController: interactions,
    overlays,
    // A thunk, deliberately. See the note above.
    getView: () => viewport,
    events,
    legacyEvents,
    imageManager,
  };

  // The second pass: everything that needs the bag it is mentioned in.
  controller.setServices(services);
  interactions.setServices(services);
  mapFacade.internalUse.setDependencies(services);

  const imageExporter = createImageExporter(services);

  // Hover is NOT hit-tested. `pointermove` fires continuously, and a hit-test is a render; returning
  // `null` for it means the pointer layer only asks "what is under here" for gestures that care.
  const pointerInput = createPointerInput(
    element,
    pointerEvent => ('pointermove' === pointerEvent.pointerEvent.type
      ? null
      : controller.hittest(pointerEvent.x, pointerEvent.y)),
  );
  wireInputHandlers(pointerInput, services);

  return {
    element, iconAlignment, itemGenerator, normalizer, widgetBuilder, model, mapFacade, viewport,
    overlays, controller, interactions, services, imageExporter, pointerInput,
  };
}

/**
 * Installs the real draw hooks over the placeholders and subscribes them to `redraw`.
 *
 * This is what replaces `chartApiSurface.js`'s no-op `allowDraw`/`redraw`/`update`: the scheduler's
 * members are **merged onto** the internal API in place, so every reference already handed out starts
 * working at this moment and not before. The chart is drawable from here on, which is why this is the last
 * thing `VI` does.
 *
 * @param {object} parts
 * @param {object} parts.internalApi the object whose placeholders are overwritten
 * @param {object} parts.controller supplies `draw`, `animate` and `getCanvasContext`
 * @param {object} parts.events
 * @param {Function} parts.createDrawScheduler `drawScheduler.createDrawScheduler`
 * @param {Function} parts.mergeInto `coreUtils.mergeInto`
 * @returns {object} the scheduler
 */
export function wireDrawScheduling({
  internalApi, controller, events, createDrawScheduler, mergeInto,
}) {
  const drawScheduler = createDrawScheduler(
    controller.draw, controller.animate, controller.getCanvasContext,
  );
  mergeInto(internalApi, drawScheduler);
  events.privateOn('redraw', drawScheduler.redraw);
  return drawScheduler;
}
