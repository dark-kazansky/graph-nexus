/**
 * The chart's lifecycle: initialise, resize, load, clear, merge, destroy.
 *
 * PARTIAL PORT: `VI` [23378-23414] [23533-23571] [23625-23660] — the chart controller (23338-24149,
 * 812 lines). This is slice **three** — artifact
 * 23378-23414 and 23533-23572, plus `ht`/`gt` at 23625-23660, about 190 lines. Slices one and two are
 * `chartViewportApi.js` and `chartItemsApi.js`; the remaining three are catalogued in `GAPS.md`, and
 * `npm run audit:coverage` reports `VI` as *partially ported*.
 *
 * Artifact provenance for this slice. These are `VI`'s **inner** bindings, not module-scope names:
 *
 *   `Y`  -> `initialise`      `Z`  -> `setSize`        `O`  -> `setMapSize`
 *   `G`  -> `mapApi`          `W`  -> `comboApi`       `U`  -> `load`
 *   `K`  -> `clear`           `H`  -> `merge`          `Q`  -> `mergeItems`
 *   `J`  -> `privateMerge`    `ht` -> `destroy`        `gt` -> `setContainer`
 *
 * ### Why this slice is different from the other two
 * Slices one and two are thin delegations and pure normalisers. This one is **order-sensitive and
 * stateful**: it swaps the view out from under a running chart, replaces the model wholesale on load, and
 * tears down a dozen module-level caches on destroy. The order of operations is the behaviour, so the
 * suite for it asserts sequences rather than arguments.
 *
 * Because it reassigns `view` and `model`, those cannot be captured by value the way the other slices
 * capture them. They are held in a small mutable `state` object the caller shares with the rest of the
 * facade — the same thing `VI` achieves with closure variables, made explicit so the sharing is visible
 * rather than implied.
 */

/**
 * Builds the lifecycle half of the chart API.
 *
 * @param {object} collaborators
 * @param {object} collaborators.state shared, mutable: `{ model, view, controller, ... }`. Reassigned
 *   here and read by the other slices.
 * @param {object} collaborators.services the service bag handed to the controller; its `model` field is
 *   updated in place on load, because the controller holds the same object
 * @param {object} collaborators.imageManager resolves once images have loaded
 * @param {object} collaborators.events the modern event bus
 * @param {object} collaborators.legacyEvents the legacy event bus
 * @param {object} collaborators.canvasApi the private canvas API; `id`, `privateSetContainer`
 * @param {object} [collaborators.mapComponent] the map component, when present
 * @param {object} collaborators.interactions the interaction controller
 * @param {object} collaborators.hitTester the pointer/hit-test layer
 * @param {object} collaborators.iconAlignmentStore per-item icon alignment records; cleared on destroy
 * @param {object} collaborators.unicode the grapheme/text service, which owns a cache of its own
 * @param {Function} collaborators.createView builds a viewport
 * @param {Function} collaborators.createModel builds a model
 * @param {Function} collaborators.resolveContainer coerces a container argument to an element
 * @param {Function} collaborators.unwrapItems normalises a merge payload
 * @param {Function} collaborators.disableAllMethods from `chartItemsApi`, for the destroy sweep
 * @param {object} collaborators.publicApi the object whose methods `destroy` disables
 * @param {object} collaborators.caches the module-level caches to clear on destroy
 */
export function createChartLifecycleApi({
  state, services, imageManager, events, legacyEvents, canvasApi, mapComponent,
  interactions, hitTester, iconAlignmentStore, unicode,
  createView, createModel, resolveContainer, unwrapItems, disableAllMethods,
  publicApi, caches,
}) {
  /** Set by `initialise` and used by every later resize. */
  let createCanvas;
  /** Set by `setRemoveComponentReference`; called once on destroy. See the note there. */
  let removeComponentReference = () => {};

  const mapIsShown = () => Boolean(mapComponent && mapComponent.api.isShown());

  /**
   * First-time setup: records the factories the chart will need, then sizes itself.
   *
   * The canvas factory is stored **before** anything uses it, because `setSize` immediately calls it to
   * build the shadow canvas. Everything else here is a one-way handoff to the controller.
   *
   * The final `false` to `setSize` is the "preserve the old view's animation state" flag, and it is false
   * because on first setup there is no old view to preserve. That also makes the literal **unobservable**
   * — mutating it to `true` changes nothing, since the branch that reads it is guarded on a previous view
   * existing. Kept as the artifact has it.
   */
  function initialise(context, width, height, canvasFactory, cursorFn, imageGenFn, startGameLoopFn) {
    createCanvas = canvasFactory;
    interactions.setCursorFn(cursorFn);
    state.controller.setCreateCanvasFn(canvasFactory);
    state.controller.imageGenFn(imageGenFn);
    state.controller.setStartGameLoopFn(startGameLoopFn);
    setSize(context, width, height, false);
  }

  /**
   * Resizes the chart, which means **replacing its viewport**.
   *
   * A viewport is built around fixed dimensions, so a resize cannot mutate one — a new one is created and
   * the old one's state is transferred across. That transfer is the whole reason this is fifteen lines
   * rather than two:
   *
   *  - the old view's scroll animation is **cancelled first**, or it would keep running against a view
   *    nothing points at any more;
   *  - the zoom limits are copied, because they are policy the caller set rather than geometry;
   *  - `fromOldSettings` re-derives pan and zoom for the new dimensions.
   *
   * On the very first call there is no old view and all of that is skipped.
   *
   * The shadow canvas is created with `willReadFrequently`, which tells the browser to keep the backing
   * store in software rather than on the GPU. That is a large hint: the shadow canvas exists to be *read*
   * — it is the off-screen surface hit-testing samples — and a GPU-backed one makes every read a stall.
   *
   * The applied-font cache is cleared because font state is per-context and the context has just changed.
   *
   * @param {boolean} preserveAnimation passed through to `fromOldSettings`
   */
  function setSize(context, width, height, preserveAnimation) {
    const shadow = createCanvas(width, height, false, { willReadFrequently: true });
    state.controller.makeBackgroundCanvas(width, height);

    const previousView = state.view;
    state.view = createView(width, height, events, legacyEvents, 1, mapComponent);
    state.controller.setView(state.view);
    state.controller.setCanvasContext(context);
    state.controller.setShadowCanvas(shadow.context2d);
    caches.clearAppliedFont();

    if (previousView) {
      previousView.cancelScroll();
      state.view.setMinZoom(previousView.getMinZoom());
      state.view.setMaxItemZoom(previousView.getMaxItemZoom());
      state.view.fromOldSettings(previousView.settings(), false, preserveAnimation);
    }

    mapComponent.internalUse.setView(state.view);
    state.controller.initOverlays();
  }

  /** Resizes the map. The map owns its own surface, so this does not touch the chart's view. */
  function setMapSize(width, height) {
    mapComponent.internalUse.setSize(width, height);
  }

  /** The public map API. */
  function mapApi() {
    return mapComponent.api;
  }

  /** The public combo API, which lives on the controller rather than the model. */
  function comboApi() {
    return state.controller.combo.api;
  }

  /**
   * Replaces the chart's contents.
   *
   * Two refusals, and they are different kinds:
   *
   *  - a payload that is not a `LinkChart` is a **programming error** and throws;
   *  - loading **during a map show or hide** throws too, because the transition is interpolating node
   *    positions between chart space and geographic space, and swapping the model out from under it would
   *    leave the animation reading freed state.
   *
   * Both throw *inside* the promise executor, so they surface as a rejection rather than synchronously —
   * a caller doing `load(...).catch(...)` sees them, and a caller ignoring the promise gets an unhandled
   * rejection rather than an exception at the call site.
   *
   * The model is **destroyed and rebuilt** rather than emptied, and `services.model` is updated in place
   * because the controller holds a reference to the same bag. Missing that assignment would leave the
   * controller talking to the destroyed model.
   */
  function load(payload) {
    return new Promise((resolve) => {
      if ('LinkChart' !== (payload && payload.type)) {
        throw new Error('Unknown chart type passed to load');
      }
      if (mapComponent && mapComponent.internalUse.isTransitioning()) {
        throw new Error('Cannot load chart during map show or hide operation');
      }
      state.model.destroy();
      state.model = createModel();
      services.model = state.model;
      state.controller.setServices(services);
      state.controller.load(payload, () => {
        state.controller.initOverlays();
        imageManager.invokeWhenImagesHaveLoaded(resolve);
      });
    });
  }

  /**
   * Empties the chart.
   *
   * Implemented as a load of nothing rather than a bespoke teardown, so the two paths cannot drift apart.
   * `keepSameMode: true` on the map is what stops clearing a map chart from dropping back to the plain
   * view — clearing the items is not a request to change mode.
   *
   * Announces a `'delete'` prechange on both buses, since from a listener's point of view that is what
   * this is. Note it does **not** return a promise, unlike `load`.
   */
  function clear() {
    legacyEvents.trigger('prechange', 'delete');
    events.fire('prechange', { type: 'delete' });
    state.controller.load(
      { type: 'LinkChart', items: [], map: { keepSameMode: true } },
      () => { state.controller.render(); },
    );
  }

  /**
   * Merges items in, resolving once their images have loaded.
   *
   * `updateGlyph: true` is hard-wired: a merge can change a glyph's content, and not refreshing it would
   * leave the old badge on the new data.
   */
  function merge(items) {
    return new Promise((resolve) => {
      mergeItems(items, { updateGlyph: true });
      state.controller.render();
      imageManager.invokeWhenImagesHaveLoaded(resolve);
    });
  }

  /**
   * The merge itself.
   *
   * Null and undefined **throw** rather than being treated as an empty merge. That is deliberately
   * stricter than the rest of this API — `setItem(null)` is a no-op and `hide(null)` resolves quietly —
   * and the reason is that a merge is normally the result of building a payload, so a null one means the
   * building failed and silently succeeding would hide the bug.
   */
  function mergeItems(items, options) {
    if (null === items || undefined === items) {
      throw new Error('Null or undefined object passed to merge');
    }
    state.controller.merge(unwrapItems(items), options);
  }

  /**
   * The internal merge: straight into the model, bypassing the controller.
   *
   * On a map the payload goes through `preMerge` first, which projects geographic coordinates into chart
   * space. Skipping it would place every merged node at its raw latitude and longitude.
   *
   * No `updateGlyph`, no image wait and no promise — internal callers merge already-normalised data and
   * handle their own sequencing.
   */
  function privateMerge(items) {
    let payload = items;
    if (mapIsShown()) payload = mapComponent.internalUse.preMerge(payload);
    state.model.merge(payload);
    state.controller.render();
  }

  /**
   * Records the callback that detaches this chart from its component registry.
   *
   * A setter rather than a constructor argument because the registry entry is created *after* the chart
   * is, so the reference does not exist yet at construction. Defaults to a no-op, so a chart never
   * registered can still be destroyed.
   */
  function setRemoveComponentReference(callback) {
    removeComponentReference = callback;
  }

  /**
   * Tears the chart down.
   *
   * The order is the behaviour, and it is outside-in:
   *
   *  1. **detach the container** first, so nothing can be drawn into a half-destroyed chart;
   *  2. **remove the Leaflet map** if there is one, and drop the overlay context it drew into. Leaflet
   *     owns DOM and listeners this code did not create, so it has to be asked rather than discarded;
   *  3. tear down the **input** layers before the things they call — hit-tester, then interactions, then
   *     controller — because a pointer event arriving mid-teardown would otherwise reach a dead
   *     controller;
   *  4. clear the **module-level caches**. These outlive any one chart, so leaving a destroyed chart's
   *     text metrics, colours and fonts in them would leak and, worse, could be read by the *next* chart;
   *  5. detach from the component registry and release the canvas;
   *  6. **disable the API objects** — nested ones first — so a stale caller gets a named error;
   *  7. null the references.
   *
   * `state.controller` is nulled **twice** in the artifact, and `state.view`, `state.model` and the rest
   * once each. The duplicate is harmless and is not reproduced.
   *
   * Nulling is not just tidiness: these are the only remaining paths into several megabytes of buffers,
   * and the facade methods test them (`model ? ... : null`) to decide whether the chart is still alive.
   */
  function destroy() {
    state.internalApi.setContainer(null);

    if (state.controller.isMapMode()) {
      mapComponent.api.leafletMap().remove();
      state.controller.setOverlayContext(null);
    }

    hitTester.destroy();
    interactions.destroy();
    state.controller.destroy();

    caches.clearBidiCache();
    caches.forgetContainerDirection(canvasApi.id());
    removeComponentReference();
    caches.clearColorCaches();
    caches.clearTextMeasurementCaches();
    caches.clearAppliedFont();
    caches.clearFontSizeCaches();

    // `unicode` is the grapheme service, not the canvas API: it holds its own cache and is the `i`
    // parameter of `VI`, while the canvas API is `n`. Easy to conflate, since both are destroyed here.
    unicode.destroy();
    state.model.destroy();

    disableAllMethods(publicApi.map());
    disableAllMethods(publicApi.combo());
    disableAllMethods(publicApi);

    iconAlignmentStore.clear();

    state.controller = null;
    state.view = null;
    state.overlays = null;
    state.model = null;
    state.interactions = null;
    state.legacyEvents = null;
    state.events = null;
    state.internalApi = null;
  }

  /**
   * Moves the chart into a different container.
   *
   * The argument is resolved to an element first — it may be an id, a selector or an element — and the
   * resolved element is given to **both** the canvas API and the controller. Two consumers because the
   * canvas API owns the DOM node while the controller owns the drawing surface inside it, and they would
   * otherwise disagree about where the chart is.
   */
  function setContainer(container) {
    const element = resolveContainer(container);
    canvasApi.privateSetContainer(element);
    state.controller.setContainer(element);
  }

  return {
    initialise,
    setSize,
    setMapSize,
    mapApi,
    comboApi,
    load,
    clear,
    merge,
    mergeItems,
    privateMerge,
    setRemoveComponentReference,
    destroy,
    setContainer,
    /**
     * Reads the canvas factory `initialise` recorded.
     *
     * Not an artifact member: in `VI` the factory is a closure variable that `toDataURL` reads directly,
     * and the slices cannot share a closure. `chartApi.js` needs it for the export slice, so the
     * variable is exposed rather than duplicated. Additive; nothing else reads it.
     */
    privateGetCreateCanvasFn: () => createCanvas,
  };
}
