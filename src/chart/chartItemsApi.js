/**
 * The chart's item, property and visibility API.
 *
 * PARTIAL PORT: `VI` [23572-23624] [23661-23781] — the chart controller (23338-24149, 812 lines).
 * This is slice **two** — artifact
 * 23572-23784, about 210 lines. Slice one is `chartViewportApi.js`; the remaining four are catalogued in
 * `GAPS.md`, and `npm run audit:coverage` reports `VI` as *partially ported*.
 *
 * Artifact provenance for this slice. These are `VI`'s **inner** bindings, not module-scope names — the
 * artifact reuses short names in every closure:
 *
 *   `$`  -> `LOOKUP_BY_TYPE`            `tt` -> `privateGetItem`
 *   `et` -> `firstVisibleNodeInAncestry` `it` -> `setAllDirty`
 *   `rt` -> `setAllLinksDirty`          `st` -> `setNonImageProperties`
 *   `at` -> `refireLinkAggregationEvents` `lt` -> `privateRemoveItem`
 *   `ct` -> `getNodeSizes`              `ut` -> `validateCombos`
 *   `dt` -> `setRemoveComponentReference` `ft` -> `disableAllMethods`
 *   `mt` -> `setProperties`             `yt` -> `animatePropertiesInternal`
 *   `At` -> `clampOpacity`              `Mt` -> `animateBackgroundOpacity`
 *   `kt` -> `setBackgroundOpacity`      `Ct` -> `ping`
 *   `St` -> `getItem`                   `Lt` -> `setItem`
 *   `Bt` -> `removeItem`                `Tt` -> `applyCombosShorthand`
 *   `Rt` -> `each`                      `Yt` -> `filter`
 *   `Ot` -> `filterOptions`             `Ft` -> `foreground`
 *   `Gt` -> `hide`                      `Vt` -> `show`
 *
 * ---
 *
 * ## A recovered pair: a dead clamp and two destroyed call sites
 *
 * `At` is declared in `VI` and **called nowhere** — its only occurrence in the whole 812-line region is
 * its own declaration. The two functions immediately after it read
 *
 *     E.animateBackgroundOpacity(t >>> 0 === parseFloat(t), o.time, n);
 *     E.backgroundOpacity(t >>> 0 === parseFloat(t));
 *
 * where `t >>> 0 === parseFloat(t)` is the integer-test fragment this bundle substitutes for destroyed
 * expressions — it also appears in `timebarController.js` at artifact 24700. A **boolean** where a
 * background opacity belongs.
 *
 * `At` clamps a number into `[0, 1]` and coerces anything else to `1` or `0`: an opacity normaliser, and
 * nothing else in `VI` has that shape. So the recovery is `clampOpacity(value)` at both sites. Two
 * independent supports, the same pattern used for `kS`'s shader call sites:
 *
 *  1. a function that exists but is called from nowhere had its call site lost;
 *  2. the lost call sites are *adjacent to it* and each needs a value of exactly its shape.
 *
 * ## WRITTEN OFF: `bt` and `vt`, the public and private `animateProperties`
 *
 * Both bodies are destroyed and replaced by the signature-9 fragment `45 * mt.indexOf(t)`:
 *
 *     function bt(t, e) { const n = false; return new Promise(function (o) { 45 * mt.indexOf(t); }); }
 *     function vt(t, e, n, o) { 45 * mt.indexOf(t); }
 *
 * `yt` — the implementation they wrap — survives intact and is ported here as
 * `animatePropertiesInternal`. What is unrecoverable is *how* they call it: `yt` takes six parameters
 * and forwards four of them to `controller.animateProperties` at positions 3, 4, 5 and 8, and nothing
 * survives to say which of `bt`'s and `vt`'s arguments map to which. `bt`'s `const n = false` is a named
 * flag whose name is gone.
 *
 * Guessing an argument order here would be inventing behaviour, not recovering it, so the two wrappers
 * are **not reproduced**. `animatePropertiesInternal` is exported and documented, so a caller that knows
 * the intended shape can wrap it; that is a smaller and more honest gap than a wrapper that compiles and
 * animates the wrong properties.
 */
import { applyDefaults, cloneDeep, toArray } from './coreUtils.js';
import { nodeBox } from '../layout-core/nodeMetrics.js';
import { throwChartDestroyed } from './chartRegistry.js';

/** Which model lookup answers a given `type` option. */
const LOOKUP_BY_TYPE = Object.freeze({
  node: 'getNodeByID',
  link: 'getLinkByID',
  all: 'getByID',
});

/** The artifact's default animation duration, shared with the viewport slice. */
const DEFAULT_ANIMATION_MS = 1000;

/** An item that cannot be measured contributes a degenerate box rather than being skipped. */
const EMPTY_BOX = Object.freeze({ x1: 0, y1: 0, x2: 0, y2: 0 });

/**
 * Normalises anything into a background opacity.
 *
 * A number is clamped into `[0, 1]`; anything else is read as a flag and becomes `1` or `0`. So
 * `true`, `'yes'` and `{}` are fully opaque while `0`, `''` and `null` are transparent.
 *
 * RECOVERED — this is the dead `At` whose two call sites were destroyed. See the note at the top.
 */
export function clampOpacity(value) {
  if ('number' === typeof value) return Math.min(Math.max(0, value), 1);
  return value ? 1 : 0;
}

/**
 * Expands the `combos` boolean shorthand into an `items` mode.
 *
 * `{combos: true}` means "reach inside combos", i.e. `items: 'underlying'`; `{combos: false}` means
 * "treat each combo as one thing", i.e. `'toplevel'`. **Mutates the caller's options object**, and only
 * when `items` was not given — an explicit `items` always wins.
 *
 * The type test is `'boolean' === typeof`, not truthiness, so `{combos: false}` is honoured rather than
 * ignored. That is the whole reason the shorthand needs a helper.
 */
export function applyCombosShorthand(options) {
  if (options && 'boolean' === typeof options.combos && !options.items) {
    options.items = options.combos ? 'underlying' : 'toplevel';
  }
}

/**
 * Builds the item/property/visibility half of the chart API.
 *
 * @param {object} collaborators
 * @param {object} collaborators.model the chart model; several methods return a null-ish value without it
 * @param {object} collaborators.controller the chart controller
 * @param {object} collaborators.view the viewport, for label projection
 * @param {object} collaborators.imageManager resolves the promise once images have loaded
 * @param {object} collaborators.events the modern event bus (`fire`)
 * @param {object} collaborators.legacyEvents the legacy event bus (`trigger`)
 * @param {object} collaborators.itemNormalizer validates and filters raw item specifications
 * @param {object} collaborators.nodeWidgetBuilder measures nodes, for `getNodeSizes`
 * @param {Function} collaborators.getAggregateInfo reports whether a link is an aggregate
 * @param {Function} [collaborators.warn] where the aggregate-link warning goes; defaults to `console.warn`
 */
export function createChartItemsApi({
  model, controller, view, imageManager, events, legacyEvents,
  itemNormalizer, nodeWidgetBuilder, getAggregateInfo,
  warn = (...parts) => console.warn(...parts),
}) {
  /**
   * Fires a "something is about to change" notice on **both** buses.
   *
   * Two buses, not one: `legacyEvents.trigger(name, payload)` is the old positional form and
   * `events.fire(name, {type})` the object form. Both are public, so both have to be told, and dropping
   * either silently breaks one generation of consumer code.
   */
  function announcePrechange(type) {
    legacyEvents.trigger('prechange', type);
    events.fire('prechange', { type });
  }

  /**
   * Looks an item up by id, restricted to a type. An array in gives an array out.
   *
   * `type` selects the model lookup; an absent one means `'all'`. Note the array branch passes the
   * lookup **unbound** to `map`, so it receives `(id, index, array)` — harmless for these lookups, and
   * transcribed as found.
   */
  function privateGetItem(ids, type) {
    if (!model) return null;
    const lookup = model[LOOKUP_BY_TYPE[type || 'all']];
    return Array.isArray(ids) ? ids.map(lookup) : lookup(ids);
  }

  /**
   * The nearest visible ancestor of an item, **only if it is a node**.
   *
   * A visible ancestor that turns out to be a link is discarded rather than returned, because the
   * callers of this want something with a position. Returns `null` for "nothing usable", which covers
   * both "no model" and "the ancestor is not a node".
   */
  function firstVisibleNodeInAncestry(itemId) {
    if (model) {
      const ancestor = model.firstVisibleItemInAncestry(itemId);
      if ('node' === ancestor?.type) return ancestor;
    }
    return null;
  }

  /**
   * Marks everything for redraw.
   *
   * The render comes **before** the dirty flag, which looks backwards and is transcribed as found: the
   * render flushes whatever is already pending, and the flag then applies to the next frame.
   */
  function setAllDirty() {
    controller.render();
    model.setAllDirty();
  }

  /**
   * Marks every link for redraw, optionally changing link shape or orientation first.
   *
   * The layout record is *merged*, not replaced: `linkShape` and `orientation` are written over whatever
   * the last layout recorded, so a caller can change one without knowing the rest. Passing `undefined`
   * skips that entirely and just redraws.
   */
  function setAllLinksDirty(shapeOptions) {
    if (undefined !== shapeOptions) {
      controller.setLastLayout({
        ...controller.getLastLayout(),
        linkShape: shapeOptions.linkShape,
        orientation: shapeOptions.orientation,
      });
    }
    controller.render();
    model.setAllLinksDirty();
  }

  /**
   * Sets properties that cannot affect images, so the render can happen immediately.
   *
   * `model.setProperties` returns what actually changed and that is handed straight to `render`, so an
   * update that changed nothing costs nothing. The middle `false` is the "these might be images" flag —
   * hard-wired here, which is what makes this the non-image path.
   */
  function setNonImageProperties(properties, redraw = true) {
    const changed = model.setProperties(properties, false, redraw);
    controller.render(changed);
  }

  /** Re-emits the aggregation events for every aggregate link, without changing anything. */
  function refireLinkAggregationEvents() {
    model.refireAllLinkAggregationEvents();
  }

  /** Removes items without the public path's aggregate-link checks. */
  function privateRemoveItem(ids, redraw = true) {
    model.removeItem(ids, redraw);
    controller.render();
  }

  /** Revalidates combo membership after a change made behind the model's back. */
  function validateCombos() {
    model.validateCombos();
  }

  /**
   * Measures nodes that are **not in the chart**.
   *
   * Given raw node specifications it runs them through the normaliser and the widget builder and returns
   * one box each, so a caller can size a node before adding it. The clone skips recursing into `d`, the
   * caller's data object, and the specifications are validated exactly as a real load would validate
   * them — otherwise the measurement would not match what actually gets drawn.
   *
   * `selfLinks: false` because a self-link cannot exist for a node that is not in a chart yet, and a
   * node whose widgets come back empty yields a degenerate box rather than being dropped, so the result
   * lines up positionally with the input.
   */
  function getNodeSizes(specifications) {
    const specs = toArray(cloneDeep(specifications, undefined, cloneDeep.dPropFilter));
    itemNormalizer.typeCheck(specs);
    const { nodes } = itemNormalizer.filterNodesAndLinks(specs, {}, {}, { selfLinks: false });
    return Object.values(nodes).map((node) => {
      const widgets = nodeWidgetBuilder.getWidgets(node);
      return null == widgets ? { ...EMPTY_BOX } : nodeBox(widgets);
    });
  }

  /**
   * Replaces every method of an API object with the destroyed-chart thrower.
   *
   * The object is **not emptied**: a caller holding a stale reference gets a named error explaining what
   * happened rather than "undefined is not a function". Applied to the nested API objects too, since a
   * consumer may have kept `chart.combo()` rather than `chart`.
   */
  function disableAllMethods(api) {
    Object.keys(api).forEach((key) => {
      api[key] = throwChartDestroyed;
    });
  }

  /**
   * Sets properties that may include images, resolving once those images have loaded.
   *
   * The promise waits on the image manager **whether or not anything was set**, so `setProperties(null)`
   * still resolves after any in-flight image work rather than immediately. That makes it usable as a
   * "settle" barrier, which is presumably why the guard is inside the promise rather than around it.
   *
   * The final argument to the controller is a named `false` in the artifact — a flag whose name did not
   * survive. Transcribed as the literal it now is.
   */
  function setProperties(properties, redraw = false) {
    return new Promise((resolve) => {
      if (properties) {
        const unnamedFlag = false;
        controller.setProperties(properties, redraw, false, true, unnamedFlag);
      }
      imageManager.invokeWhenImagesHaveLoaded(resolve);
    });
  }

  /**
   * Animates item properties. Artifact `yt`, the surviving implementation behind the two destroyed
   * wrappers — see the write-off note at the top of this file.
   *
   * A **negative or non-finite** duration becomes 0 rather than being rejected, so a caller asking for
   * `time: -1` or `time: NaN` gets an instant change instead of an animation that never ends.
   *
   * The two `undefined`s in the controller call are real positional gaps, not omissions: `onComplete`
   * lands in the eighth position.
   */
  function animatePropertiesInternal(items, options, thirdArg, fourthArg, fifthArg, onComplete) {
    const resolved = applyDefaults(options, {
      time: DEFAULT_ANIMATION_MS,
      easing: 'linear',
      queue: true,
    });
    if (resolved.time < 0 || !Number.isFinite(resolved.time)) resolved.time = 0;
    controller.animateProperties(
      toArray(items), resolved, thirdArg, fourthArg, fifthArg, undefined, undefined, onComplete,
    );
  }

  /**
   * Fades the background to an opacity.
   *
   * RECOVERED: the artifact passes the integer-test fragment here. See the note at the top — `clampOpacity`
   * is the dead function whose call site this is.
   */
  function animateBackgroundOpacity(opacity, options, onComplete) {
    const { time } = applyDefaults(options, { time: 500 });
    controller.animateBackgroundOpacity(clampOpacity(opacity), time, onComplete);
  }

  /** Sets the background opacity outright. RECOVERED the same way as `animateBackgroundOpacity`. */
  function setBackgroundOpacity(opacity) {
    controller.backgroundOpacity(clampOpacity(opacity));
  }

  /**
   * Pings items: an expanding ring, for drawing the eye.
   *
   * Note `r: 80` is the ring's final radius and `lw: 40` its line width, so the stroke is half the
   * radius — the ring is a thick halo rather than an outline.
   */
  function ping(ids, options) {
    return new Promise((resolve) => {
      const resolved = applyDefaults(options, {
        c: '#909090', w: 20, r: 80, time: 800, repeat: 1, lw: 40,
      });
      controller.ping(ids, resolved, resolve);
    });
  }

  /**
   * The public item lookup: whatever the model holds, by id.
   *
   * Note the array branch does **not** check for a model first, unlike the scalar branch — an array
   * lookup before `load` throws where a single lookup returns `null`. Transcribed; it is an asymmetry in
   * the original, and the two branches read as though written at different times.
   */
  function getItem(ids) {
    if (Array.isArray(ids)) return ids.map(model.getItem);
    return model ? model.getItem(ids) : null;
  }

  /**
   * Adds or updates items, resolving once their images have loaded.
   *
   * Announces a prechange on both buses **before** touching the model, so a listener can still read the
   * old state. A falsy argument resolves immediately without announcing anything — no change, no notice.
   */
  function setItem(items) {
    if (!items) return Promise.resolve();
    return new Promise((resolve) => {
      announcePrechange('properties');
      controller.setItem(items);
      controller.render();
      imageManager.invokeWhenImagesHaveLoaded(resolve);
    });
  }

  /**
   * Removes items, refusing aggregate links.
   *
   * An aggregate link is *derived* from its children, so deleting it directly would leave the model
   * describing links that the aggregation would immediately recreate. Such ids are dropped from the
   * batch with a warning naming the two ways to actually get rid of one, and the rest proceed —
   * a partial success rather than an all-or-nothing failure.
   *
   * Ids the model does not hold are dropped silently, which is the difference between "you asked for
   * something impossible" and "you asked for something already gone".
   */
  function removeItem(ids) {
    const removable = toArray(ids).filter((id) => {
      const item = getItem(id);
      const info = getAggregateInfo(id);
      const isAggregate = Boolean(info && info.isAggregate);
      if (item && isAggregate) {
        warn(`aggregate link ${id} can't be removed directly. Remove it by removing all its child `
          + 'links, or prevent its creation by changing your aggregateLinks options.');
      }
      return Boolean(item) && !isAggregate;
    });
    announcePrechange('delete');
    controller.removeItem(removable);
    controller.render();
  }

  /** Visits items. Defaults to every type, reaching inside combos. */
  function each(options, visit) {
    const resolved = applyDefaults(options, { type: 'all', items: 'underlying' });
    return model.each(resolved, false, visit);
  }

  /**
   * The options a filter runs with.
   *
   * `hideSingletons` defaults to true **only when the caller explicitly asked for `type: 'link'`** —
   * and the test reads the caller's raw options, before defaults are applied, so the `type: 'all'`
   * default below cannot trigger it. Filtering links tends to strand nodes, and hiding them is usually
   * what is wanted; filtering nodes does not, so the default flips.
   */
  function filterOptions(options) {
    applyCombosShorthand(options);
    return applyDefaults(options, {
      type: 'all',
      items: 'underlying',
      hideSingletons: !(null === options || undefined === options) && 'link' === options.type,
      animate: true,
      time: DEFAULT_ANIMATION_MS,
      updateGlyph: true,
    });
  }

  /** Runs a filter predicate over the chart. */
  function filter(predicate, options) {
    return new Promise((resolve) => {
      controller.filter(predicate, filterOptions(options), resolve);
    });
  }

  /**
   * Foregrounds items.
   *
   * Defaults to `type: 'node'`, unlike `filter` and `each` which default to `'all'` — foregrounding a
   * link without its ends would leave it floating.
   */
  function foreground(predicate, options) {
    return new Promise((resolve) => {
      applyCombosShorthand(options);
      const resolved = applyDefaults(options, {
        type: 'node',
        items: 'underlying',
        foregroundOpenCombos: true,
      });
      controller.foreground(predicate, resolved, resolve);
    });
  }

  /**
   * Hides items.
   *
   * Combos are consulted first: `combo.internalUse.hide` expands the id list to whatever else has to go
   * with it — a combo's children, or a combo that is now empty — and the expanded list is what gets
   * hidden. Hiding a combo's id alone would leave its contents visible and parentless.
   *
   * `updateGlyph` is applied as a *second* defaults pass rather than being folded into the first. That
   * matters: the caller's own `updateGlyph` survives the first pass, so the second cannot override it.
   * Doing it in one pass would be equivalent; the artifact splits it and so does this.
   */
  function hide(ids, options) {
    return new Promise((resolve) => {
      if (null === ids || undefined === ids || '' === ids) {
        resolve();
        return;
      }
      const list = toArray(ids);
      let resolved = applyDefaults(
        true === options ? { animate: true } : options,
        { animate: false, time: DEFAULT_ANIMATION_MS },
      );
      resolved = applyDefaults(resolved, { updateGlyph: true });
      controller.hide(controller.combo.internalUse.hide(list, resolved), resolved, resolve);
    });
  }

  /**
   * Shows items, then makes sure any combo they belong to is big enough to hold them.
   *
   * The second half is the interesting part. After showing, every revealed node is inspected and two
   * kinds of combo id are collected: the node's own, if it *is* a combo, and its `parentId`. Those
   * combos are then grown to fit — a combo that was open while its children were hidden may be smaller
   * than its contents now need.
   *
   * Note the empty-argument guard returns `Promise.resolve()` **outside** a promise here, where `hide`
   * builds a promise and resolves it immediately. Behaviourally identical; the asymmetry is the
   * artifact's and is kept.
   *
   * The `return false` inside the artifact's `forEach` callback is dead — `forEach` ignores what its
   * callback returns — and is dropped rather than transcribed, since it cannot be observed.
   */
  function show(ids, showLinkEnds, options) {
    if (null === ids || undefined === ids || '' === ids) return Promise.resolve();
    return new Promise((resolve) => {
      const list = toArray(ids);
      let resolved = applyDefaults(
        true === options ? { animate: true } : options,
        { animate: false, time: DEFAULT_ANIMATION_MS },
      );
      resolved = applyDefaults(resolved, { updateGlyph: true });

      const revealed = controller.combo.internalUse.show(list);
      controller.show(revealed, Boolean(showLinkEnds), resolved, resolve);

      const combosToGrow = new Set();
      revealed.forEach((id) => {
        const node = model.getNodeByID(id);
        if (node) {
          if (node._combo) combosToGrow.add(node.id);
          if (node.parentId) combosToGrow.add(node.parentId);
        }
      });
      controller.combo.internalUse.ensureMinimumOpenComboSize(Array.from(combosToGrow));
    });
  }

  /** Where a label sits, in view coordinates. `null` before the model exists. */
  function labelPosition(itemId, labelIndex) {
    return model ? controller.labelPosition(itemId, view, labelIndex) : null;
  }

  return {
    privateGetItem,
    firstVisibleNodeInAncestry,
    setAllDirty,
    setAllLinksDirty,
    setNonImageProperties,
    refireLinkAggregationEvents,
    privateRemoveItem,
    validateCombos,
    getNodeSizes,
    disableAllMethods,
    setProperties,
    animatePropertiesInternal,
    animateBackgroundOpacity,
    setBackgroundOpacity,
    ping,
    getItem,
    setItem,
    removeItem,
    each,
    filter,
    filterOptions,
    foreground,
    hide,
    show,
    labelPosition,
  };
}
