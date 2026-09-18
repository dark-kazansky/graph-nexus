/**
 * `VI` itself: the chart controller, assembled from its eight slices.
 *
 * PARTIAL PORT: `VI` [23338-23338] [24144-24144] [24149-24149] — the chart controller (23338-24149,
 * 812 lines). This is slice **nine**, and it closes the function by line: the three lines here are
 * `function VI(t, e, n, o, i) {` and its two closing braces, which belong to no other slice because no
 * other slice *is* the function. The other eight are `chartQueryHelpers.js`, `chartItemsApi.js`,
 * `chartLifecycleApi.js`, `chartExportApi.js`, `chartViewportApi.js`, `chartExpandApi.js`,
 * `chartApiSurface.js` and `chartWiring.js`.
 *
 * Artifact provenance:
 *
 *   `VI` -> `createChartController`   (23338-24149, the only call site is `buildComponent` at 28473)
 *
 * The five parameters are resolved from that call site — `VI(c, a, w, v, l)`:
 *
 *   `t` -> `chartId`        `e` -> `imageManager`   `n` -> `canvasApi`
 *   `o` -> `webglRenderer`  `i` -> `graphemes`
 *
 * ### This module supersedes the earlier DECISION not to write it
 * `GAPS.md` recorded a decision that no facade module would exist, because the artifact's two API object
 * literals name bindings whose declarations are destroyed and a facade would have to invent them. That
 * decision is **reversed, not overruled**: nothing about the destroyed bindings was recovered. What
 * changed is the treatment. They are now **required seams** — named, documented, and throwing a
 * descriptive error when a caller has not supplied them — which is the convention this project already
 * uses for `_M`, `KM`, `zM`, `xM` and `timebarController.js`. A seam that reports its own absence is
 * strictly better than a missing module: the shape of the API is recovered, and the fourteen holes in it
 * are visible at the point of use rather than described in prose. **Strict coverage 100% is not semantic
 * 100% here**, and `CHART_SEAMS` is the list of what is still missing.
 *
 * ### The fourteen seams
 * Eleven are the destroyed literal members catalogued in `GAPS.md` (`graph: F`, `hidden: zt`, `ggwp: X`,
 * `chartType: j`, `getLastError: ie`, `privateEach: q`, `privateUseAutoSizing: D`,
 * `privateGetMapContainer: P`, `privateGetMaxLabelLength: te`, `privateGetAncestryIds: nt`, and
 * `getExtents: R`, whose only `R` is local to `toDataURL`). Two are `animateProperties: bt` and
 * `privateAnimateProperties: vt`, already written off: their bodies are the signature-9 corruption
 * fragment, so the argument order they forwarded to `animatePropertiesInternal` is gone.
 *
 * **`lock: ee` is a twelfth destroyed member, found here.** It is not in the `GAPS.md` list, and it
 * should be: `ee` has no declaration anywhere inside `VI` — checked across 23338-24149 at every indent —
 * and the only factory-scope `ee` (artifact 356) reduces an id list into a `Set`. A `Set` builder cannot
 * be the public `lock`, so that is a name collision of exactly the kind `nt` is, not a survivor.
 *
 * ### Late binding, which is what the artifact gets for free
 * `VI` builds its two API literals out of **hoisted function declarations** and closes over `x` (the
 * model), `E` (the controller) and `M` (the viewport), which are assigned *after* the literals exist.
 * That is not incidental: `xM` — the map facade — needs the internal API, and the internal API's members
 * need the collaborators, so something has to be late. Here the literals are built from small delegating
 * thunks that resolve through a registry the slices fill in afterwards, which reproduces hoisting without
 * relying on it.
 *
 * ### `liveModel` and `liveView`, which is what the artifact gets from `let`
 * `chartViewportApi.js` and `chartItemsApi.js` take `model` and `view` **by value**, because a slice
 * built for testing should not have to know about the facade's mutable state. But `VI` reassigns both —
 * `load` destroys and rebuilds the model, and every resize *replaces* the viewport. Capturing either by
 * value would pin the dead one, which is the same bug the `getView` thunk in `chartWiring.js` exists to
 * avoid. Both are therefore passed as forwarding views onto `state`, with methods bound to the current
 * target so `this` is right. Read the two proxies as the explicit form of `VI`'s `let x` and `let M`.
 */

import {
  applyDefaults, idSuffix, idWithoutSuffix, mergeInto, unwrapItems,
} from './coreUtils.js';
import { parseSubId } from '../core/subItemIds.js';
import { resolveContainer } from '../core/canvasSizing.js';
import {
  clearAppliedFont, clearTextMeasurementCaches, forgetContainerDirection,
} from './textMeasurement.js';
import { clearBidiCache } from '../core/bidi.js';
import { clearColorCaches } from '../core/color.js';
import { clearFontSizeCaches } from '../core/autoFitFontSize.js';
import { assembleChartApi } from './chartApiSurface.js';
import { wireChartServices, wireDrawScheduling } from './chartWiring.js';
import { createChartQueryHelpers } from './chartQueryHelpers.js';
import { createChartItemsApi } from './chartItemsApi.js';
import { createChartViewportApi } from './chartViewportApi.js';
import { createChartLifecycleApi } from './chartLifecycleApi.js';
import { createChartExportApi } from '../export/chartExportApi.js';
import { createChartExpandApi } from './chartExpandApi.js';

/**
 * The API members whose implementations are destroyed in the artifact, keyed by the property name the
 * literals use and carrying the artifact binding that was lost.
 *
 * Exported so a consumer can enumerate the gap rather than discover it one throw at a time, and so a
 * test can assert that the list has not quietly grown or shrunk.
 */
export const CHART_SEAMS = Object.freeze({
  animateProperties: 'bt (23xxx) — body replaced by the corruption fragment `45 * mt.indexOf(t)`. The '
    + 'implementation survives as `animatePropertiesInternal`; what is lost is the argument order it '
    + 'was called with. Supply `(...args) => internal.privateAnimatePropertiesInternal(...)`.',
  graph: 'F — no declaration anywhere in the artifact.',
  lock: 'ee — no declaration inside `VI`; the only factory-scope `ee` (356) builds a Set of ids and '
    + 'cannot be this.',
  chartType: 'j — no declaration anywhere in the artifact.',
  getExtents: 'R — the only `R` in `VI` is local to `toDataURL` (23478), so the reference cannot '
    + 'resolve to it.',
  getLastError: 'ie — no declaration anywhere in the artifact.',
  ggwp: 'X — no declaration anywhere in the artifact.',
  hidden: 'zt — no declaration anywhere in the artifact.',
  privateAnimateProperties: 'vt — the private twin of `animateProperties`, corrupted the same way.',
  privateEach: 'q — no declaration anywhere in the artifact. `chartExpandApi.js` calls it, so an expand '
    + 'will not run without it.',
  privateGetAncestryIds: 'nt — no declaration inside `VI`; the factory-scope `nt` (239) is `t => true`, '
    + 'a collision. `chartWiring.js` hands this to the item generator.',
  privateGetMapContainer: 'P — no declaration anywhere in the artifact.',
  privateGetMaxLabelLength: 'te — no declaration inside `VI`; the factory-scope `te` (350) builds a '
    + 'lookup of ids, a collision.',
  privateUseAutoSizing: 'D — no declaration anywhere in the artifact.',
});

/** Builds a seam that reports its own absence instead of silently doing the wrong thing. */
function unsupplied(name) {
  return () => {
    throw new Error(
      `chartApi: \`${name}\` is erased from the source artifact and was not injected. `
      + `${CHART_SEAMS[name]} See CHART_SEAMS and the DECISION in GAPS.md.`,
    );
  };
}

/**
 * The public API's property names, in the artifact's order (23367).
 *
 * The order is not behaviour — an object literal's key order is only observable through enumeration —
 * but it is kept so this list can be diffed against the artifact line by eye, which is the only check
 * available on a surface with no runnable original.
 */
export const CHART_PUBLIC_MEMBERS = Object.freeze([
  'animateProperties', 'arrange', 'bind', 'clear', 'combo', 'contains', 'createLink', 'destroy', 'each',
  'expand', 'export', 'filter', 'foreground', 'getAggregateInfo', 'getItem', 'getItemInfoAt', 'graph',
  'hide', 'labelPosition', 'layout', 'load', 'lock', 'map', 'merge', 'off', 'on', 'options', 'pan',
  'ping', 'removeItem', 'selection', 'serialize', 'setContainer', 'setItem', 'setProperties', 'show',
  'toDataURL', 'unbind', 'viewCoordinates', 'viewOptions', 'worldCoordinates', 'zoom',
]);

/** The internal-only property names, in the artifact's order (23370). `privateCanvasApi` is a value. */
export const CHART_PRIVATE_MEMBERS = Object.freeze([
  'cancelAnimation', 'chartType', 'displayOptions', 'getExtents', 'getLastError', 'ggwp', 'hidden',
  'interactionOptions', 'privateAllParentsOpen', 'privateAnimateBackgroundOpacity',
  'privateAnimateProperties', 'privateEach', 'privateFirstVisibleNodeInAncestry',
  'privateGetAncestryIds', 'privateGetItem', 'privateGetNodeSizes', 'privateGetMapContainer',
  'privateGetMaxLabelLength', 'privateInit', 'privateMapSetSize', 'privateMerge',
  'privateRefireLinkAggregationEvents', 'privateRemoveItem', 'privateSetAllDirty',
  'privateSetAllLinksDirty', 'privateSetBackgroundOpacity', 'privateSetNonImageProperties',
  'privateSetRemoveComponentReference', 'privateSetSize', 'privateUseAutoSizing',
  'privateValidateLayoutOptions', 'validateCombos',
]);

/**
 * Builds a chart: the model, the controller, the view, the overlays, the interaction layer, and the
 * seventy-odd methods over them. `VI`.
 *
 * @param {string} chartId `t`
 * @param {object} imageManager `e`, the shared image store (`Ev`)
 * @param {object} canvasApi `n`, the private canvas API; `id`, `privateGetElement`,
 *   `privateSetContainer`
 * @param {object|null} webglRenderer `o`, `LS(...)` or **`null`** when WebGL is unavailable. Referenced
 *   in exactly one place in `VI`'s 812 lines: the seventh argument to the controller.
 * @param {object} graphemes `i`, the grapheme cache (`Kn()`)
 * @param {object} wiring the injected collaborators, for the reason given in `chartWiring.js`
 * @param {object} wiring.factories the module factories, named as their exports
 * @param {object} wiring.validatorTables the property-validator tables the normaliser is built from
 * @param {object} [wiring.seams] implementations for the members in `CHART_SEAMS`. Anything omitted
 *   throws when called, naming itself.
 * @returns {{public: object, internal: {api: object}}} exactly what `VI` returns at 24148
 */
export function createChartController(chartId, imageManager, canvasApi, webglRenderer, graphemes, {
  factories, validatorTables, seams = {},
}) {
  const events = factories.createEvents();
  const legacyEvents = factories.createLegacyEvents();

  /**
   * `VI`'s reassignable closure variables, made explicit. `x` -> `model`, `M` -> `view`,
   * `E` -> `controller`, `v` -> `internalApi`, `S` -> `imageExporter`.
   */
  const state = {
    model: null, view: null, controller: null, internalApi: null, imageExporter: null,
  };

  /** The registry the delegating thunks resolve through. See the late-binding note in the header. */
  const impl = Object.create(null);
  const late = (name) => (...args) => {
    const target = impl[name];
    if (!target) {
      throw new Error(`chartApi: \`${name}\` was called before the chart finished assembling.`);
    }
    return target(...args);
  };

  /** A forwarding view onto a `state` field, so a replaced collaborator is picked up. See the header. */
  const liveRef = (field) => new Proxy({}, {
    get(_target, property) {
      const current = state[field];
      if (!current) return undefined;
      const value = current[property];
      return 'function' === typeof value ? value.bind(current) : value;
    },
    has: (_target, property) => Boolean(state[field]) && property in state[field],
  });
  const liveModel = liveRef('model');
  const liveView = liveRef('view');

  // --- the two literals, built before anything they name exists ---------------------------------

  const publicMethods = {};
  for (const name of CHART_PUBLIC_MEMBERS) publicMethods[name] = late(name);
  // `bind`/`unbind`/`on`/`off` are the buses' own methods in the artifact, not wrappers.
  publicMethods.bind = legacyEvents.bind;
  publicMethods.unbind = legacyEvents.unbind;
  publicMethods.on = events.on;
  publicMethods.off = events.off;

  const privateMethods = { privateCanvasApi: canvasApi };
  for (const name of CHART_PRIVATE_MEMBERS) privateMethods[name] = late(name);

  const assembled = assembleChartApi({ publicMethods, privateMethods, events, legacyEvents });
  const internalApi = assembled.internal.api;
  state.internalApi = internalApi;

  // --- the collaborators (slice eight) ----------------------------------------------------------

  const collaborators = wireChartServices({
    internalApi, events, legacyEvents, imageManager, canvasApi, webglRenderer, graphemes,
    validatorTables, factories,
  });
  state.model = collaborators.model;
  state.view = collaborators.viewport;
  state.controller = collaborators.controller;
  state.imageExporter = collaborators.imageExporter;
  const { mapFacade, services } = collaborators;

  // 23409, in the lifecycle slice's range: the real `isLayingOut` replaces the surface's no-op. It is
  // done here because the internal API object lives here, and it has to happen before anything can
  // ask a half-built chart whether it is laying out.
  internalApi.privateIsLayingOut = collaborators.controller.isLayingOut;

  // --- the slices -------------------------------------------------------------------------------

  const queryHelpers = createChartQueryHelpers({
    state, applyDefaults, idWithoutSuffix, idSuffix, parseSubId,
  });

  const itemsApi = createChartItemsApi({
    model: liveModel,
    controller: collaborators.controller,
    view: liveView,
    imageManager,
    events,
    legacyEvents,
    itemNormalizer: collaborators.normalizer,
    nodeWidgetBuilder: collaborators.widgetBuilder,
    getAggregateInfo: queryHelpers.getAggregateInfo,
  });

  const viewportApi = createChartViewportApi({
    model: liveModel,
    controller: collaborators.controller,
    view: liveView,
    mapComponent: mapFacade,
    readViewOptions: () => internalApi.viewOptions(),
  });

  const lifecycleApi = createChartLifecycleApi({
    state,
    services,
    imageManager,
    events,
    legacyEvents,
    canvasApi,
    mapComponent: mapFacade,
    interactions: collaborators.interactions,
    hitTester: collaborators.pointerInput,
    iconAlignmentStore: collaborators.iconAlignment,
    unicode: graphemes,
    createView: factories.createViewport,
    // `_M`'s six arguments, exactly as `chartWiring.js` builds the first model. `load` rebuilds rather
    // than empties, so this has to reproduce the original construction.
    createModel: () => factories.createInteractionController(
      events, legacyEvents, collaborators.itemGenerator, imageManager,
      collaborators.normalizer, collaborators.widgetBuilder,
    ),
    resolveContainer,
    unwrapItems,
    disableAllMethods: itemsApi.disableAllMethods,
    publicApi: assembled.public,
    // PORT ERROR FIXED. This bag held `{ clearAppliedFont }` alone, while `chartLifecycleApi.destroy`
    // calls SIX members of it. The artifact's teardown runs all six, in this order, at 23634-23640:
    //
    //   23634:      So();          -> clearBidiCache
    //   23635:      Si(n.id());    -> forgetContainerDirection(canvasApi.id())
    //   23636:      T();           -> removeComponentReference   (supplied separately)
    //   23637:      Dn();          -> clearColorCaches
    //   23638:      Mi();          -> clearTextMeasurementCaches
    //   23639:      bi();          -> clearAppliedFont
    //   23640:      Ow();          -> clearFontSizeCaches
    //
    // With five of them missing, `caches.clearBidiCache()` — the FIRST call in the sequence — threw a
    // TypeError, so `destroy()` never reached the model teardown, the `disableAllMethods` calls or the
    // nulling of `state`. A destroyed chart therefore kept its model, kept working methods, and kept a
    // live `state.controller`. The lifecycle slice transcribed all six correctly; only this bag was short.
    caches: {
      clearBidiCache,
      forgetContainerDirection,
      clearColorCaches,
      clearTextMeasurementCaches,
      clearAppliedFont,
      clearFontSizeCaches,
    },
  });

  const exportApi = createChartExportApi({
    state,
    imageManager,
    mapComponent: mapFacade,
    iconAlignmentStore: collaborators.iconAlignment,
    // The canvas factory is `initialise`'s, held in the lifecycle slice's closure exactly as `VI` holds
    // it in its own. Read through the accessor rather than captured, because it does not exist yet.
    createCanvas: (...args) => lifecycleApi.privateGetCreateCanvasFn()(...args),
    createView: factories.createViewport,
    createOverlays: factories.createOverlayManager,
    createController: factories.createController,
    createInteractions: factories.createInteractionsController,
    createEvents: factories.createEvents,
    createLegacyEvents: factories.createLegacyEvents,
  });

  const expandApi = createChartExpandApi({
    state,
    events,
    legacyEvents,
    mapComponent: mapFacade,
    interactions: collaborators.interactions,
    filterOptions: itemsApi.filterOptions,
    layoutOptions: viewportApi.layoutOptions,
    mergeItems: lifecycleApi.mergeItems,
    idWithoutSuffix,
    unwrapItems,
  });

  // --- the registry the literals resolve through ------------------------------------------------

  Object.assign(impl, {
    // public
    arrange: viewportApi.arrange,
    clear: lifecycleApi.clear,
    combo: lifecycleApi.comboApi,
    contains: viewportApi.contains,
    createLink: expandApi.createLink,
    destroy: lifecycleApi.destroy,
    each: itemsApi.each,
    expand: expandApi.expand,
    export: queryHelpers.exportImage,
    filter: itemsApi.filter,
    foreground: itemsApi.foreground,
    getAggregateInfo: queryHelpers.getAggregateInfo,
    getItem: itemsApi.getItem,
    getItemInfoAt: queryHelpers.getItemInfoAt,
    hide: itemsApi.hide,
    labelPosition: itemsApi.labelPosition,
    layout: viewportApi.layout,
    load: lifecycleApi.load,
    map: lifecycleApi.mapApi,
    merge: lifecycleApi.merge,
    options: viewportApi.options,
    pan: viewportApi.pan,
    ping: itemsApi.ping,
    removeItem: itemsApi.removeItem,
    selection: viewportApi.selection,
    serialize: exportApi.serialize,
    setContainer: lifecycleApi.setContainer,
    setItem: itemsApi.setItem,
    setProperties: itemsApi.setProperties,
    show: itemsApi.show,
    toDataURL: exportApi.toDataURL,
    viewCoordinates: viewportApi.viewCoordinates,
    viewOptions: viewportApi.viewOptions,
    worldCoordinates: viewportApi.worldCoordinates,
    zoom: viewportApi.zoom,
    // internal
    cancelAnimation: viewportApi.cancelAnimation,
    // Three names, one implementation (`qt`); see `chartApiSurface.js`.
    displayOptions: viewportApi.options,
    interactionOptions: viewportApi.options,
    privateAllParentsOpen: (...args) => state.model.allParentsOpen(...args),
    privateAnimateBackgroundOpacity: itemsApi.animateBackgroundOpacity,
    privateFirstVisibleNodeInAncestry: itemsApi.firstVisibleNodeInAncestry,
    privateGetItem: itemsApi.privateGetItem,
    privateGetNodeSizes: itemsApi.getNodeSizes,
    privateInit: lifecycleApi.initialise,
    privateMapSetSize: lifecycleApi.setMapSize,
    privateMerge: lifecycleApi.privateMerge,
    privateRefireLinkAggregationEvents: itemsApi.refireLinkAggregationEvents,
    privateRemoveItem: itemsApi.privateRemoveItem,
    privateSetAllDirty: itemsApi.setAllDirty,
    privateSetAllLinksDirty: itemsApi.setAllLinksDirty,
    privateSetBackgroundOpacity: itemsApi.setBackgroundOpacity,
    privateSetNonImageProperties: itemsApi.setNonImageProperties,
    privateSetRemoveComponentReference: lifecycleApi.setRemoveComponentReference,
    privateSetSize: lifecycleApi.setSize,
    privateValidateLayoutOptions: viewportApi.layoutOptions,
    validateCombos: itemsApi.validateCombos,
    // The exported-but-unwrapped implementation of the written-off pair, so a caller supplying the
    // `animateProperties` seam has something to call.
    privateAnimatePropertiesInternal: itemsApi.animatePropertiesInternal,
  });
  for (const name of Object.keys(CHART_SEAMS)) {
    impl[name] = seams[name] || unsupplied(name);
  }
  // `id` is not in either literal — the chart's id reaches consumers through `canvasApi.id` — but it is
  // `VI`'s first parameter and nothing else here reads it. Kept on the registry so the parameter is
  // demonstrably used rather than silently dropped.
  impl.privateChartId = () => chartId;

  // --- the last thing `VI` does (24145-24147) ---------------------------------------------------

  wireDrawScheduling({
    internalApi,
    controller: collaborators.controller,
    events,
    createDrawScheduler: factories.createDrawScheduler,
    mergeInto,
  });

  return assembled;
}
