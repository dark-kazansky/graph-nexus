/**
 * The chart's viewport, layout, options and selection API.
 *
 * PARTIAL PORT: `VI` [23782-23891] — the chart controller (23338-24149, 812 lines). This module is its
 * viewport/layout/options slice, artifact 23782-23891 — about 110 lines of the 812. The rest is
 * catalogued in `GAPS.md`; `npm run audit:coverage` reports `VI` as *partially ported* and counts it as
 * outstanding, so the headline figure does not claim work that is not done.
 *
 * Artifact provenance for this slice. These are `VI`'s **inner** bindings, not module-scope names — the
 * artifact reuses short names in every closure, and at least one of these (`le`) collides with an
 * unrelated module-scope function that `coreUtils.js` records as dropped:
 *
 *   `Wt` -> `labelPosition`      `Nt` -> `contains`         `Qt` -> `viewCoordinates`
 *   `jt` -> `worldCoordinates`  (declaration lost — reconstructed, see below)
 *   `_t` -> `viewOptions`        `qt` -> `options`          `ne` -> `zoom`
 *   `oe` -> `pan`                `se` -> `cancelAnimation`  `le` -> `layout`
 *   `ce` -> `viewAspectRatio`    `ue` -> `resolveTightness` `de` -> `resolveOrderBy`
 *   `fe` -> `layoutOptions`      `he` -> `arrange`          `ge` -> `arrangeOptions`
 *   `pe` -> `selection`
 *
 * ### Why this is a separate module
 * `VI` is 812 lines and the largest function in the artifact — a facade assembling the model, the
 * controller, the view, the overlays and the interaction layer, then exposing about seventy methods over
 * them. Porting it as one function would produce something no one can read and nothing can test.
 *
 * This slice is the part that is genuinely separable: every function here is either a **pure option
 * normaliser** or a **thin delegation** to one of three collaborators, so it can be built against a
 * small stub and verified on its own. `VI`'s remaining slices are catalogued in `GAPS.md`.
 *
 * ### The promise/animate convention, which every method here follows
 * Each mutating call returns a promise and takes an options argument that is either
 *
 *   - `true`, meaning "animate with the default duration", or
 *   - an object, or
 *   - absent, meaning no animation.
 *
 * `applyDefaults(true === options ? { animate: true } : options, { animate: false, time: 1000 })` is the
 * idiom, repeated verbatim at four sites in the artifact. It is spelt out as `animationOptions` here
 * because four copies of a defaulting rule is four chances to change one of them.
 *
 * ### Reading a value versus setting one
 * `viewOptions` and `options` are dual-purpose: called with an argument they set and return a promise,
 * called without one they return the current value **synchronously**. That is why they cannot simply
 * always return a promise, and why the falsiness test is on the argument rather than on `undefined` —
 * `chart.options(null)` reads rather than clearing.
 *
 * ### `worldCoordinates` — a lost declaration
 * The public API names `jt`, which is declared nowhere in `VI`. Its counterpart `viewCoordinates` is
 * `{x: view.worldToViewX(x), y: view.worldToViewY(y)}`, and the viewport exposes exactly one inverse
 * pair, so `worldCoordinates` is the same shape through `viewToWorldX`/`viewToWorldY`. The
 * reconstruction is forced by the pairing: a public API offering world-to-view without view-to-world
 * would be unusable for hit-testing, which is what these are for.
 */
import { applyDefaults, isString, toArray } from './coreUtils.js';

/** The artifact's default animation duration, repeated at four sites. */
const DEFAULT_ANIMATION_MS = 1000;

/**
 * Normalises the `true`-or-object-or-absent animation argument.
 *
 * `true` is shorthand for "animate", and anything else is merged over `{animate: false, time: 1000}`.
 * Note an object *without* `animate` therefore does **not** animate, even though passing an object at
 * all suggests intent — the artifact is explicit about this and it is preserved.
 */
function animationOptions(options) {
  return applyDefaults(
    true === options ? { animate: true } : options,
    { animate: false, time: DEFAULT_ANIMATION_MS },
  );
}

/**
 * Builds the viewport/layout/options half of the chart API.
 *
 * @param {object} collaborators
 * @param {object} collaborators.model the chart model; may be absent before `load`
 * @param {object} collaborators.controller the chart controller
 * @param {object} collaborators.view the viewport
 * @param {object} [collaborators.mapComponent] the map component, when the chart is in map mode
 * @param {Function} collaborators.readViewOptions returns the current view settings, for the aspect
 *   ratio. Supplied separately because the internal API object closes over it and this module is built
 *   before that object exists.
 */
export function createChartViewportApi({
  model, controller, view, mapComponent, readViewOptions,
}) {
  /** Whether the map is currently on top, in which case several operations defer to it. */
  const mapIsShown = () => Boolean(mapComponent && mapComponent.api.isShown());

  /**
   * Where a label sits, in view coordinates. `null` before the model exists.
   *
   * Takes the view as an explicit argument rather than closing over it, matching the controller's
   * signature — the controller needs a view to project through and does not hold one itself.
   */
  function labelPosition(itemId, labelIndex) {
    return model ? controller.labelPosition(itemId, view, labelIndex) : null;
  }

  /** Which of the given items the model holds. An empty list before the model exists. */
  function contains(itemIds) {
    return model ? model.contains(itemIds) : [];
  }

  /** World coordinates to view coordinates. */
  function viewCoordinates(x, y) {
    return { x: view.worldToViewX(x), y: view.worldToViewY(y) };
  }

  /**
   * RECONSTRUCTED (`jt`). View coordinates to world coordinates: the inverse of `viewCoordinates`.
   *
   * See the note at the top of this file. The declaration was lost; the shape is forced by its
   * counterpart and by the viewport exposing exactly one inverse pair.
   */
  function worldCoordinates(x, y) {
    return { x: view.viewToWorldX(x), y: view.viewToWorldY(y) };
  }

  /**
   * Reads the view settings, or sets them and resolves when the move finishes.
   *
   * The explicit `render(0)` before resolving is not redundant: `setViewSettings` schedules the change,
   * and a caller awaiting this promise expects the chart to *be* in that state, not to be about to be.
   * The `0` is the animation time — draw it now.
   *
   * Settings default to the origin at zoom 1, so a partial `{zoom: 2}` recentres rather than keeping
   * the current pan. That is surprising but it is what the artifact does.
   */
  function viewOptions(settings, options) {
    if (!settings) return view.settings();
    const animation = animationOptions(options);
    const target = applyDefaults(settings, { offsetX: 0, offsetY: 0, zoom: 1 });
    return new Promise((resolve) => {
      controller.setViewSettings(target, animation.animate, animation.time, () => {
        controller.render(0);
        resolve();
      });
    });
  }

  /** Reads the chart options, or sets them and resolves when applied. */
  function options(newOptions) {
    if (!newOptions) return controller.options();
    return new Promise((resolve) => {
      controller.options(newOptions, resolve);
    });
  }

  /**
   * Zoom, by named action.
   *
   * `'fit'` splits on whether the caller supplied `extents`: with them it fits that box, without them it
   * fits the model — optionally restricted to `ids`. An **unrecognised** action resolves immediately
   * rather than throwing, so a typo is a no-op instead of a broken promise chain.
   */
  function zoom(action, options_) {
    return new Promise((resolve) => {
      const { animate, time, extents, ids } = animationOptions(options_);
      switch (action) {
        case 'in':
          controller.zoomIn(animate, time, resolve);
          break;
        case 'out':
          controller.zoomOut(animate, time, resolve);
          break;
        case 'one':
          controller.setZoom(1, animate, time, resolve);
          break;
        case 'fit':
          if (extents) controller.fitExtents(animate, time, extents, resolve);
          else controller.fitToModel(animate, time, ids, resolve);
          break;
        case 'selection':
          controller.fitToSelection(animate, time, resolve);
          break;
        case 'height':
          controller.fitModelHeight(animate, time, ids, resolve);
          break;
        default:
          resolve();
      }
    });
  }

  /**
   * Pan, by named action.
   *
   * `'selection'` is special-cased **only when the map is not shown**: off the map it becomes
   * `fitToSelection` with a fourth `true` argument, which is the "pan but do not zoom" form. On the map
   * the map owns the camera, so it goes through the ordinary pan path instead. Every other action goes
   * straight through.
   */
  function pan(action, options_) {
    return new Promise((resolve) => {
      const { animate, time } = animationOptions(options_);
      if ('selection' === action && !mapIsShown()) {
        controller.fitToSelection(animate, time, resolve, true);
      } else {
        controller.pan(action, animate, time, resolve);
      }
    });
  }

  /** Stops any running view animation. Synchronous, and safe to call when nothing is animating. */
  function cancelAnimation() {
    controller.cancelAnimation();
  }

  /**
   * The view's width-to-height ratio, used as the default aspect for both layout and arrange.
   *
   * Falls back to **1** for a zero-height view rather than dividing by zero — a chart that has not been
   * sized yet still has to produce a usable layout.
   */
  function viewAspectRatio() {
    const settings = readViewOptions();
    return settings.height > 0 ? settings.width / settings.height : 1;
  }

  /**
   * Layout tightness, coerced to a number, defaulting to 5.
   *
   * The test is specifically for `null`/`undefined`, so `tightness: 0` is honoured and
   * `tightness: '3'` is coerced. A shared helper because layout and arrange both need it and must not
   * disagree.
   */
  function resolveTightness(options_) {
    return null === options_.tightness || undefined === options_.tightness
      ? 5
      : +options_.tightness;
  }

  /**
   * Normalises `orderBy` into `{property, sortBy}`.
   *
   * Three shapes are accepted and they mean different things:
   *
   *  - a **string** is a property name, with no sort direction — `{property: name}`, and note `sortBy`
   *    is left absent rather than defaulted here;
   *  - a plain **object** supplies both, with `sortBy` defaulting to `'descending'` and a non-string
   *    `property` discarded;
   *  - **anything else** — absent, a number, a `Date`, an array — yields `{}`, i.e. no ordering.
   *
   * The object test explicitly excludes `Date` and `Array`, which `typeof` would otherwise accept. Both
   * are things a caller might plausibly pass by mistake, and treating either as an options bag would
   * silently produce `{property: undefined, sortBy: 'descending'}` instead of no ordering at all.
   */
  function resolveOrderBy({ orderBy }) {
    if (isString(orderBy)) return { property: orderBy };
    const isPlainObject = undefined !== orderBy
      && !('object' !== typeof orderBy
        || null === orderBy
        || orderBy instanceof Date
        || Array.isArray(orderBy));
    if (isPlainObject) {
      return {
        property: isString(orderBy.property) ? orderBy.property : undefined,
        sortBy: isString(orderBy.sortBy) ? orderBy.sortBy : 'descending',
      };
    }
    return {};
  }

  /**
   * The full option set a layout runs with.
   *
   * Mutates the caller's object — `tightness` and `orderBy` are written back onto it before the defaults
   * are applied. Transcribed as found; it is observable, and a caller reusing an options object across
   * calls will see the normalised values in it.
   *
   * Note `tightness` appears **twice**: once written on explicitly and once as a default of 5. The
   * explicit write always wins, since `resolveTightness` never returns `undefined`, so the default is
   * unreachable. Kept, as the artifact has it.
   */
  function layoutOptions(options_) {
    const resolved = options_ || {};
    resolved.tightness = resolveTightness(resolved);
    resolved.orderBy = resolveOrderBy(resolved);
    return applyDefaults(resolved, {
      fit: true,
      animate: true,
      expanding: false,
      tidy: true,
      ratio: viewAspectRatio(),
      pinToFirstFixed: true,
      tightness: 5,
      straighten: true,
      absoluteFixed: false,
      orderBy: {},
    });
  }

  /**
   * The full option set an arrange runs with.
   *
   * Deliberately different defaults from `layoutOptions`: `fit` and `tidy` are **false**. An arrange
   * places items on a fixed grid or shape the caller asked for, so refitting the view or tidying the
   * result would undo what was requested. No `orderBy`, `straighten` or `pinToFirstFixed` either — none
   * of them mean anything for a grid.
   */
  function arrangeOptions(options_) {
    const resolved = options_ || {};
    resolved.tightness = resolveTightness(resolved);
    return applyDefaults(resolved, {
      fit: false,
      animate: true,
      tidy: false,
      ratio: viewAspectRatio(),
      tightness: 5,
    });
  }

  /**
   * Runs a layout, defaulting to `'organic'`.
   *
   * **Refused outright while the map is shown or transitioning**, resolving immediately without laying
   * anything out. On a map, node positions are geographic; a layout would move them off their
   * coordinates. Mid-transition the positions are being interpolated between the two, so a layout would
   * fight the animation. The caller gets a resolved promise either way rather than an error, because
   * a layout call is usually fire-and-forget from a UI handler.
   */
  function layout(name, options_) {
    return new Promise((resolve) => {
      if (mapIsShown() || (mapComponent && mapComponent.internalUse.isTransitioning())) {
        resolve();
        return;
      }
      controller.layout(name || 'organic', layoutOptions(options_), resolve);
    });
  }

  /**
   * Runs an arrange, defaulting to `'grid'`.
   *
   * Unlike `layout` this is **not** refused on a map — an arrange is an explicit request to place items
   * where the caller says, which is meaningful even over a map.
   */
  function arrange(name, arrangement, options_) {
    return new Promise((resolve) => {
      controller.arrange(name || 'grid', arrangement, arrangeOptions(options_), resolve);
    });
  }

  /**
   * Reads or sets the selection.
   *
   * `null` and `undefined` pass through untouched so they reach the falsy branch and **read**; anything
   * else is coerced to an array, which means `selection([])` *clears* — an empty array is truthy. That
   * asymmetry is the only way to express "clear" through this signature, so it is load-bearing rather
   * than accidental.
   *
   * Setting renders immediately; reading does not.
   */
  function selection(itemIds) {
    const ids = (null === itemIds || undefined === itemIds) ? itemIds : toArray(itemIds);
    if (!ids) return model ? model.selection.get() : [];
    const selected = model ? model.selection.set(ids) : [];
    controller.render();
    return selected;
  }

  return {
    labelPosition,
    contains,
    viewCoordinates,
    worldCoordinates,
    viewOptions,
    options,
    zoom,
    pan,
    cancelAnimation,
    viewAspectRatio,
    resolveTightness,
    resolveOrderBy,
    layoutOptions,
    arrangeOptions,
    layout,
    arrange,
    selection,
  };
}
