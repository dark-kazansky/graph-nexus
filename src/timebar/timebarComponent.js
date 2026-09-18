/**
 * The time bar component: composition root and public API.
 *
 * This is the factory `componentBuilder.js` calls when the requested component type is not
 * `"chart"` (artifact 28473: `"chart" === f ? VI(c, a, w, v, l) : Rk(c, a, w)`). It owns no
 * behaviour of its own beyond promise-wrapping: it builds the four collaborators — settings,
 * model, drawing, controller — wires the pointer/keyboard bindings onto the controller, wraps
 * the controller's callback-style methods as promises, and returns the `{public, internal}`
 * pair the component builder hands out.
 *
 * The public object is also the destruction sentinel. `destroy` overwrites every one of its own
 * members with `throwDestroyed`, so calling anything on a destroyed time bar throws rather than
 * silently operating on a torn-down closure.
 *
 * Artifact provenance (test.js):
 *   `Tk` -> `throwDestroyed`  (26085-26087)
 *   `Rk` -> `createTimebarComponent`  (26088-26164)
 *
 * Inner functions of `Rk`, in artifact order:
 *
 *   `m` -> `load`              `y` -> `options`         `b` -> `pan`
 *   `A` -> `range`             `w` -> `merge`           `M` -> `removeItem`
 *   `k` -> `zoom`              `C` -> `inRange`         `S` -> `setRemoveComponentReference`
 *   `L` -> `setContainer`      `Z` -> `destroy`
 *
 * Resolved callees (grepped from src/ provenance headers, all already ported):
 *   `g`  -> `createHandlerRegistry`  (src/handlerRegistry.js, artifact 121)
 *   `c`  -> `createEventBus`         (src/events.js, artifact 94)
 *   BE / createTimebarOptions    in src/timebarOptions.js
 *   Bk / createTimebarModel      in src/timebarModel.js
 *   mk / createTimeBarDrawing    in src/timebarDrawing.js
 *   WE / createTimebarController in src/timebarController.js
 *   lk / bindTimeBarInput        in src/timebarPointer.js
 * (written without provenance arrows on purpose: those five are owned by the modules above, and an
 * arrow here would read as a second ownership claim for the same artifact function.)
 *   `pd` -> `PointerInput`           (src/pointerInput.js, artifact 6799)
 *   `vd` -> `createDrawScheduler`    (src/drawScheduler.js, artifact 7059)
 *   `ad` -> `resolveContainer`       (src/canvasSizing.js, artifact 6770)
 *   `Zt` -> `unwrapItems`, `Dt` -> `toArray`, `Pt` -> `applyDefaults` (src/coreUtils.js,
 *           artifact 314 / 321 / 329)
 *
 * Seams wired here
 * ----------------
 * `Rk` is where `timebarModel.js`'s `buildHistogram` / `buildSmoothArea` hooks belong, because
 * both live in `timebarDrawing.js` and the model is constructed here. They are wired from the
 * real implementations.
 *
 * PARTIAL PORT
 * ------------
 * 1. Six members of the public API are referenced by the facade literal at artifact 26154
 *    (`clear: h, getIds: p, mark: E, pause: x, play: v, selection: I`) but **no declaration for
 *    any of them exists anywhere between 26088 and 26164**. This is the same minifier-name
 *    collision that erased members of `Bk` and `WE`: the single letters collide with
 *    module-scope helpers (`h` is `forEachEventName` at artifact 118, `p` is
 *    `nullHandlerRegistry`, `g` is `createHandlerRegistry` at 121), so the region's own
 *    declarations were lost. Their bodies, argument shapes and return values are not inferable
 *    — `pause`/`play`/`mark`/`selection` all have plausible counterparts on both the controller
 *    and the model, and the artifact does not say which, nor whether they promise-wrap. They are
 *    exposed as injected factory seams (`hooks.createClear` and friends) that throw when
 *    unsupplied.
 * 2. The seams `timebarModel.js` and `timebarController.js` had to inject that `Rk` itself gives
 *    no evidence for — `inMainBarOrHistogram`, `applyOptionUpdates`, `applyZoomStep`,
 *    `getWidgets` — are passed straight through from this factory's own caller. Nothing in
 *    26088-26164 constrains them, so inventing them here would be a guess.
 *
 * Anti-tamper junk: none. Lines 26085-26164 contain no `new Date / N` division, no
 * `window["D" + N..toString(radix)]` expression and no stray numeric array. The only numeric
 * literals are `200` (the default zoom animation duration, at 26134) and the `2011`-era dates
 * live in `timebarController.js`, not here. Nothing was dropped.
 */
import { createHandlerRegistry } from '../core/handlerRegistry.js';
import { createEventBus } from '../core/events.js';
import { createTimebarOptions } from './timebarOptions.js';
import { createTimebarModel } from './timebarModel.js';
import { buildHistogram, buildSmoothArea, createTimeBarDrawing } from './timebarDrawing.js';
import { createTimebarController } from './timebarController.js';
import { bindTimeBarInput } from './timebarPointer.js';
import { PointerInput } from '../input/pointerInput.js';
import { createDrawScheduler } from '../render/drawScheduler.js';
import { resolveContainer } from '../chart/canvasSizing.js';
import { applyDefaults, toArray, unwrapItems } from '../chart/coreUtils.js';
/**
 * `Tk` (26085). Installed over every public member by `destroy`.
 *
 * @throws {Error} always
 */
export function throwDestroyed() {
  throw new Error('Time bar has been destroyed');
}
/** Builds a seam that reports its own absence instead of guessing. */
function unsupplied(name, detail) {
  return () => {
    throw new Error(
      `timebarComponent: \`${name}\` is erased from the source artifact and was not injected. ${detail}`,
    );
  };
}
/**
 * Builds an erased public-API member from its injected factory, or a thrower.
 *
 * @param {Function|undefined} factory receives the component context, returns the method
 * @param {string} name public member name
 * @param {string} artifactBinding the minified binding the facade literal referenced
 * @param {object} context `{model, getController, events, legacyEvents, settings}`
 * @returns {Function}
 */
function erasedMember(factory, name, artifactBinding, context) {
  if (typeof factory === 'function') return factory(context);
  return unsupplied(
    name,
    `The facade literal at artifact 26154 reads \`${name}: ${artifactBinding}\`, but no `
      + `declaration for \`${artifactBinding}\` survives in 26088-26164. Supply `
      + `hooks.create${name[0].toUpperCase()}${name.slice(1)}(context) returning the method.`,
  );
}
/** Artifact 26134. The zoom option defaults `Pt(e, {animate: true, time: 200})` fills in. */
const ZOOM_ANIMATION_DEFAULTS = { animate: true, time: 200 };
/**
 * @typedef {object} TimebarComponentHooks
 * @property {Function} [inMainBarOrHistogram] forwarded to `createTimebarModel`; artifact `yt`,
 *   erased there. `Rk` supplies no evidence for it, so it is passed through from the caller.
 * @property {Function} [applyOptionUpdates] forwarded to `createTimebarModel`; the erased tail
 *   of the model's `updateOptions`. Passed through from the caller.
 * @property {Function} [applyZoomStep] forwarded to `createTimebarController`; artifact
 *   `Yt`/`Zt` (24868) keep only their direction sign. Passed through from the caller.
 * @property {Function} [getWidgets] forwarded to `createTimebarController`; artifact `Ut`,
 *   erased with no surviving consumer. Passed through from the caller.
 * @property {Function} [createClear] factory for the erased public `clear` (artifact `h`).
 * @property {Function} [createGetIds] factory for the erased public `getIds` (artifact `p`).
 * @property {Function} [createMark] factory for the erased public `mark` (artifact `E`).
 * @property {Function} [createPause] factory for the erased public `pause` (artifact `x`).
 * @property {Function} [createPlay] factory for the erased public `play` (artifact `v`).
 * @property {Function} [createSelection] factory for the erased public `selection` (artifact `I`).
 * @property {Function} [createTickFormatters] returns the five erased tick label formatters
 *   `createTimebarOptions` takes; see that module's header. `Rk` calls `BE()` with no arguments
 *   (26089), so the artifact leaves them unsupplied too and the table entries throw on use.
 */
/**
 * Builds a time bar component.
 *
 * `componentId` is the artifact's first parameter (`t`) and is genuinely unread inside
 * 26088-26164 — the component's own id is reached through `canvasApi` instead. It is kept in the
 * signature because the call site at artifact 28473 passes it positionally.
 *
 * @param {string|number} componentId artifact `t`, unused (see above)
 * @param {{get: Function, hasPendingImages: function(): boolean, destroy: function(): void,
 *          createImageLookup: Function}} imageStore artifact `e`
 * @param {{privateGetElement: function(): HTMLElement,
 *          privateSetContainer: function(HTMLElement|null): void}} canvasApi artifact `n`
 * @param {TimebarComponentHooks} [hooks]
 * @returns {{public: object, internal: {api: object}}}
 */
export function createTimebarComponent(componentId, imageStore, canvasApi, hooks = {}) {
  /** `o`. Set by the component builder so `destroy` can unregister the component. */
  let removeComponentReference;
  /** `i`. The legacy positional-argument bus, exposed as `bind`/`unbind`. */
  let legacyEvents = createHandlerRegistry();
  /** `r`. */
  const settings = createTimebarOptions(
    typeof hooks.createTickFormatters === 'function' ? hooks.createTickFormatters() : undefined,
  );
  /** `s`. The modern bus: `on`/`off` public, `privateOn`/`privateFire` internal. */
  const events = createEventBus();
  /** `a`. */
  const model = createTimebarModel(events, legacyEvents, settings, {
    // Wired here because both live in timebarDrawing.js and the model is built at this site.
    buildHistogram,
    buildSmoothArea,
    // No evidence in 26088-26164; passed through from this factory's caller.
    inMainBarOrHistogram: hooks.inMainBarOrHistogram,
    applyOptionUpdates: hooks.applyOptionUpdates,
  });
  /** `l`. */
  const drawing = createTimeBarDrawing(imageStore);
  /** `u`. Nulled by `destroy`. */
  let controller = createTimebarController(events, legacyEvents, model, drawing, settings, imageStore, {
    applyZoomStep: hooks.applyZoomStep,
    getWidgets: hooks.getWidgets,
  });
  /** `d`. */
  const element = canvasApi.privateGetElement();
  /**
   * `f`. The hit test deliberately declines to run for pointer *moves*: hover highlighting is
   * driven by `highlightAt` from the move handler instead, and hit testing every move would
   * repaint the shadow canvas on each frame.
   *
   * Artifact 26093 calls `controller.hittest(x, y)` with two arguments while the ported
   * `hittest` signature is `(x, y, renderSource)` — see src/timebarController.js, where its
   * declaration is likewise erased and recovered as a pass-through. The artifact's call shape is
   * reproduced verbatim rather than repaired, since nothing here holds a render source.
   */
  const pointerInput = new PointerInput(element, pointer =>
    pointer.pointerEvent.type === 'pointer-move' ? null : controller.hittest(pointer.x, pointer.y),
  );
  bindTimeBarInput(pointerInput, { model, controller, legacyEvents, events });
  /**
   * `m` (26095). Resolves once the controller has finished loading.
   *
   * @param {{items: Array}} data
   * @returns {Promise<*>}
   */
  function load(data) {
    return new Promise(function (resolve) {
      if (typeof data === 'object' && data && 'items' in data) {
        const dataWithItems = /** @type {{items: Array}} */ (data);
        if (dataWithItems.items) {
          controller.load(dataWithItems, resolve);
          return;
        }
      }
      throw Error('Unknown data format passed');
    });
  }
  /**
   * `y` (26106). Setter form returns a promise; getter form returns the options synchronously.
   *
   * @param {object} [nextOptions]
   * @returns {Promise<*>|object}
   */
  function options(nextOptions) {
    return nextOptions
      ? new Promise(function (resolve) {
          controller.options(nextOptions, resolve);
        })
      : controller.options();
  }
  /**
   * `b` (26111).
   *
   * @param {*} amount
   * @param {*} panOptions
   * @returns {Promise<*>}
   */
  function pan(amount, panOptions) {
    return new Promise(function (resolve) {
      controller.pan(amount, panOptions, resolve);
    });
  }
  /**
   * `A` (26116). Zero arguments is the getter; anything else sets. `arguments.length` is the
   * artifact's own test, so passing an explicit `undefined` still takes the setter path.
   *
   * @param {*} [start]
   * @param {*} [end]
   * @param {*} [rangeOptions]
   * @returns {Promise<*>|object}
   */
  function range(start, end, rangeOptions) {
    return arguments.length !== 0
      ? new Promise(function (resolve) {
          controller.range(start, end, rangeOptions, resolve);
        })
      : controller.range();
  }
  /**
   * `w` (26121). Accepts either an items array, a single item, or a `{items}` wrapper —
   * `unwrapItems` unwraps the last, `toArray` normalises the first two.
   *
   * @param {*} data
   * @returns {Promise<*>}
   */
  function merge(data) {
    return new Promise(function (resolve) {
      const items = toArray(unwrapItems(data));
      return controller.merge(items, resolve);
    });
  }
  /**
   * `M` (26127). Synchronous, unlike its neighbours.
   *
   * @param {*} id
   */
  function removeItem(id) {
    controller.removeItem(id);
  }
  /**
   * `k` (26130).
   *
   * @param {string} [direction] `"in"` or `"out"`; defaults to `"in"`
   * @param {object} [zoomOptions] merged over `{animate: true, time: 200}`
   * @returns {Promise<*>}
   */
  function zoom(direction, zoomOptions) {
    return new Promise(function (resolve) {
      const mergedOptions = applyDefaults(zoomOptions, ZOOM_ANIMATION_DEFAULTS);
      controller.zoom(direction || 'in', mergedOptions, resolve);
    });
  }
  /**
   * `C` (26136). True when the id currently falls inside the selected range. Accepts an id or an
   * object with one; `Date` and array arguments are stringified rather than treated as objects,
   * which is the artifact's guard.
   *
   * @param {*} idOrItem
   * @returns {boolean}
   */
  function inRange(idOrItem) {
    if (idOrItem === null || idOrItem === undefined) return false;
    const isPlainObject =
      !(
        typeof idOrItem !== 'object'
        || idOrItem === null
        || idOrItem instanceof Date
        || Array.isArray(idOrItem)
      );
    const id = `${isPlainObject ? idOrItem.id : idOrItem}`;
    return !!model.getIdcounts()[id];
  }
  /**
   * `S` (26142). The component builder hands in its own unregister callback.
   *
   * @param {Function} callback
   */
  function setRemoveComponentReference(callback) {
    removeComponentReference = callback;
  }
  /**
   * `L` (26145). `setContainer(null)` detaches, which is how `destroy` starts.
   *
   * @param {string|HTMLElement|null} container element or element id
   */
  function setContainer(container) {
    const resolved = resolveContainer(container);
    canvasApi.privateSetContainer(resolved);
    controller.setContainer(resolved);
  }
  /** `B` (26150). Frame scheduler; its `redraw` is what the internal `redraw` event triggers. */
  const drawScheduler = createDrawScheduler(controller.draw, controller.animate, controller.getCanvas);
  events.privateOn('redraw', drawScheduler.redraw);
  const componentContext = {
    model,
    getController: () => controller,
    events,
    legacyEvents,
    settings,
  };
  /**
   * `T` (26152). The public surface, in the artifact's key order. Six members are erased seams;
   * see the PARTIAL note in the module header.
   */
  const publicApi = {
    bind: legacyEvents.bind,
    clear: erasedMember(hooks.createClear, 'clear', 'h', componentContext),
    destroy,
    getIds: erasedMember(hooks.createGetIds, 'getIds', 'p', componentContext),
    inRange,
    load,
    mark: erasedMember(hooks.createMark, 'mark', 'E', componentContext),
    merge,
    on: events.on,
    off: events.off,
    options,
    pan,
    pause: erasedMember(hooks.createPause, 'pause', 'x', componentContext),
    play: erasedMember(hooks.createPlay, 'play', 'v', componentContext),
    range,
    removeItem,
    selection: erasedMember(hooks.createSelection, 'selection', 'I', componentContext),
    setContainer,
    unbind: legacyEvents.unbind,
    zoom,
  };
  /**
   * `R` (26152). The internal surface. The spread order is the artifact's: scheduler, then the
   * legacy registry, then the public API — so `bind`/`unbind` come from `publicApi` and win over
   * the registry's own copies, and both are the same functions anyway.
   */
  const internalApi = {
    _getItems: model.privateGetItems,
    privateCanvasApi: canvasApi,
    privateInit: controller.privateInit,
    privateSetRemoveComponentReference: setRemoveComponentReference,
    privateSetSize: controller.privateSetSize,
    privateOn: events.privateOn.bind(events),
    privateOff: events.privateOff.bind(events),
    privateFire: events.privateFire.bind(events),
    privateUseAutoSizing: () => true,
    privateXToT: model.xtot.bind(model),
    privateTToX: model.ttox.bind(model),
    __getW: controller.getWidgets.bind(controller),
    ...drawScheduler,
    ...legacyEvents,
    ...publicApi,
  };
  /**
   * `Y` (26153). A copy of `publicApi`, and the object actually handed out. `destroy` poisons
   * this copy, which is why `internalApi`'s spread of `publicApi` keeps working afterwards.
   */
  const exposedApi = { ...publicApi };
  /**
   * `Z` (26155). Detaches, tears down input and controller, unregisters the component, then
   * replaces every member of the returned public object with `throwDestroyed`.
   */
  function destroy() {
    setContainer(null);
    pointerInput.destroy();
    controller.destroy();
    if (removeComponentReference != null) removeComponentReference();
    controller = null;
    legacyEvents = null;
    Object.keys(exposedApi).forEach(memberName => {
      exposedApi[memberName] = throwDestroyed;
    });
  }
  return { public: exposedApi, internal: { api: internalApi } };
}
