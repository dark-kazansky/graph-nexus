/**
 * Chart export: `toDataURL` and `serialize`.
 *
 * PARTIAL PORT: `VI` [23415-23532] [23786-23792] — the chart controller (23338-24149, 812 lines). This
 * is slice **four** of six; the others are `chartViewportApi.js`, `chartItemsApi.js`,
 * `chartLifecycleApi.js` and the two still outstanding, catalogued in `GAPS.md`.
 *
 * Artifact provenance. These are `VI`'s **inner** bindings, not module-scope names:
 *
 *   `N`  -> `toDataURL`      `Ut` -> `serialize`
 *   `d`  -> `downscaleBy`    `R`  -> `renderAndCapture`  (both local to `toDataURL`)
 *
 * ---
 *
 * ## What `toDataURL` actually does, and why it is 120 lines
 *
 * It builds an **entire second chart** — its own canvas, viewport, overlays, controller and interaction
 * layer — draws the model into it off-screen, and reads the pixels back. It does not touch the live
 * chart's rendering at all.
 *
 * That is the only way to honour the arguments. An export has a requested pixel size, a requested fit,
 * and a set of decorations to include or omit; the on-screen chart has none of those. Rendering the live
 * chart and scaling the result would resample text and line widths, and temporarily resizing the live
 * chart would be visible to the user and would fight any animation in flight.
 *
 * The live chart is read for exactly three things — its options, its background opacity and its image
 * generator — and mutated for exactly one: the selection is cleared and restored, because selection lives
 * on the shared model.
 *
 * ### The size negotiation, in order
 *  1. **map mode ignores the arguments** and uses the view's own size, because the map tiles are only
 *     valid at the size they were fetched for.
 *  2. A non-positive dimension falls back to the view's settings, so `toDataURL(0, 0)` means "as it is
 *     on screen" rather than producing an empty image.
 *  3. `fit: 'oneToOne'` **overrides the size entirely** and derives it from the chart's own extents, so
 *     one world unit becomes one pixel.
 *  4. The result is then shrunk to fit two independent budgets: a total of 16 million pixels, and 8000 on
 *     each axis. Both are canvas limits rather than choices — browsers refuse or silently blank a canvas
 *     beyond them. Applied as three separate shrinks rather than one, so a very wide image is reduced by
 *     area first and then by width.
 *
 * ### The scale factor, and `noScale`
 * `scale = requestedWidth / liveViewWidth` — so asking for a wider image draws everything proportionally
 * larger rather than showing more of the chart. `oneToOne` sets `noScale`, which pins the scale at 1
 * because it has already chosen the size *from* the world extents and scaling again would undo that.
 *
 * ---
 *
 * ## CORRUPTION, recovered: the promise's callback was destroyed
 *
 * The artifact ends `toDataURL` with
 *
 *     return new Promise(function (t) {
 *       E.getItemExtents(Dt(t));
 *     });
 *     function R(t) { ... }
 *
 * `R` is **declared and never called** — `npm run audit:deadfns` flags it — and `R`'s own parameter is
 * used as the promise's `resolve`: its last statement is `else t(e)`, handing over the data URL. `Dt` is
 * the module-level `toArray`, so `Dt(t)` is `[resolve]`: an **array** where `getItemExtents` expects a
 * callback, which would throw the moment it tried to call it.
 *
 * So the callback expression was destroyed, and the recovery is forced by three things agreeing: `R` is
 * dead, `R` takes the resolve function, and `getItemExtents` takes a callback. Ported as
 * `getItemExtents(() => renderAndCapture(resolve))`.
 *
 * What *cannot* be recovered is whether `getItemExtents` passed its extents to the callback and `R`
 * ignored them, or passed nothing. `R` never reads a second parameter, so the two are indistinguishable
 * here and the arrow form is used, which works either way.
 *
 * ### Why an extents pass is needed at all before drawing
 * `getItemExtents` forces the live chart to measure every item. Export draws at a different scale, and
 * label and glyph sizes are cached per item; without a measuring pass the second chart would draw from
 * whatever the on-screen scale happened to leave behind.
 */
import { applyDefaults } from '../chart/coreUtils.js';

/** Canvas area limit. Beyond this browsers refuse the canvas or silently blank it. */
const MAX_PIXELS = 16e6;
/** Per-axis canvas limit, for the same reason. */
const MAX_DIMENSION = 8e3;
/** Margin added on every side of a `oneToOne` export, in world units. */
const ONE_TO_ONE_PADDING = 10;
/** Extents used when the chart is empty, so a `oneToOne` export of nothing still has a size. */
const EMPTY_EXTENTS = Object.freeze({ x1: 0, y1: 0, x2: 100, y2: 100 });

/**
 * Builds the export half of the chart API.
 *
 * @param {object} collaborators
 * @param {object} collaborators.state shared, mutable: `{ model, view, controller, internalApi }`
 * @param {object} collaborators.imageManager the shared image cache; `waitForImages`
 * @param {object} [collaborators.mapComponent]
 * @param {object} collaborators.iconAlignmentStore passed to the export controller
 * @param {Function} collaborators.createCanvas `(width, height, detached, contextOptions)`
 * @param {Function} collaborators.createView
 * @param {Function} collaborators.createOverlays
 * @param {Function} collaborators.createController
 * @param {Function} collaborators.createInteractions
 * @param {Function} collaborators.createEvents a **fresh** event bus for the export chart
 * @param {Function} collaborators.createLegacyEvents likewise
 */
export function createChartExportApi({
  state, imageManager, mapComponent, iconAlignmentStore,
  createCanvas, createView, createOverlays, createController, createInteractions,
  createEvents, createLegacyEvents,
}) {
  const mapIsShown = () => Boolean(mapComponent && mapComponent.api.isShown());

  /**
   * Serialises the chart.
   *
   * Assembled from three sources rather than one, because no single object knows the whole picture: the
   * model holds the items, the controller appends whatever it owns (layout state and the like) **into the
   * same object**, and the map contributes its own block only if there is a map to contribute one.
   *
   * `viewSettings` is attached last and unconditionally, so a round-trip restores pan and zoom.
   */
  function serialize() {
    const serialized = state.model.serialize();
    state.controller.appendSerializationData(serialized);
    const map = mapComponent.internalUse.serialize();
    if (map) serialized.map = map;
    serialized.viewSettings = state.view.settings();
    return serialized;
  }

  /**
   * Renders the chart off-screen and returns a data URL.
   *
   * See the notes at the top of this file for the size negotiation, the second-chart construction, and
   * the recovered promise callback.
   *
   * @param {number} width requested pixels; ignored in map mode, and a non-positive value falls back to
   *   the view's own width
   * @param {number} height likewise
   * @param {object} [options] `fit`, `watermark`, `gradient`, `logo`, `selection`
   * @returns {Promise<string>}
   */
  function toDataURL(width, height, options) {
    let pixelWidth;
    let pixelHeight;
    let oneToOneExtents;

    if (state.controller.isMapMode()) {
      // Map tiles are only valid at the size they were fetched for.
      pixelWidth = state.view.width();
      pixelHeight = state.view.height();
    } else {
      pixelWidth = Math.floor(width);
      pixelHeight = Math.floor(height);
    }

    const liveSettings = state.view.settings();
    pixelWidth = pixelWidth > 0 ? pixelWidth : liveSettings.width;
    pixelHeight = pixelHeight > 0 ? pixelHeight : liveSettings.height;

    const resolved = applyDefaults(options, {
      fit: 'exact', watermark: true, gradient: true, logo: true,
    });
    // On a map the camera belongs to the map, so no other fit can be honoured.
    if (mapIsShown()) resolved.fit = 'exact';

    if ('oneToOne' === resolved.fit) {
      oneToOneExtents = state.controller.getFullChartExtents() || { ...EMPTY_EXTENTS };
      oneToOneExtents.x1 -= ONE_TO_ONE_PADDING;
      oneToOneExtents.y1 -= ONE_TO_ONE_PADDING;
      oneToOneExtents.x2 += ONE_TO_ONE_PADDING;
      oneToOneExtents.y2 += ONE_TO_ONE_PADDING;

      // The watermark is a fixed pixel size, so a chart smaller than it would crop it. The extents are
      // grown symmetrically to make room, keeping the chart centred, and only on an axis that is
      // actually too small.
      const watermark = state.controller.watermarkSize();
      if (watermark && resolved.watermark) {
        const growX = (watermark.width - (oneToOneExtents.x2 - oneToOneExtents.x1)) / 2;
        if (growX > 0) {
          oneToOneExtents.x1 -= growX;
          oneToOneExtents.x2 += growX;
        }
        const growY = (watermark.height - (oneToOneExtents.y2 - oneToOneExtents.y1)) / 2;
        if (growY > 0) {
          oneToOneExtents.y1 -= growY;
          oneToOneExtents.y2 += growY;
        }
      }

      pixelWidth = oneToOneExtents.x2 - oneToOneExtents.x1;
      pixelHeight = oneToOneExtents.y2 - oneToOneExtents.y1;
      resolved.noScale = true;
    }

    /** Shrinks both dimensions by `factor`, flooring each. */
    const downscaleBy = (factor) => {
      pixelWidth = Math.floor(pixelWidth / factor);
      pixelHeight = Math.floor(pixelHeight / factor);
    };

    // Three separate shrinks, not one: area first, then each axis. A very wide image is reduced by area
    // and may still be too wide, so the axis checks run afterwards on the already-reduced size.
    const areaOverflow = (pixelWidth * pixelHeight) / MAX_PIXELS;
    if (areaOverflow > 1) downscaleBy(Math.sqrt(areaOverflow));
    const widthOverflow = pixelWidth / MAX_DIMENSION;
    if (widthOverflow > 1) downscaleBy(widthOverflow);
    const heightOverflow = pixelHeight / MAX_DIMENSION;
    if (heightOverflow > 1) downscaleBy(heightOverflow);

    const canvas = createCanvas(pixelWidth, pixelHeight, true);
    // A wider export draws everything proportionally larger rather than showing more chart. `oneToOne`
    // already chose its size from the world extents, so scaling again would undo that.
    const scale = resolved.noScale ? 1 : pixelWidth / state.view.width();

    // A whole second chart, on fresh event buses so its lifecycle cannot fire the live chart's handlers.
    const events = createEvents();
    const legacyEvents = createLegacyEvents();
    const exportView = createView(
      Math.floor(pixelWidth / scale), Math.floor(pixelHeight / scale),
      events, legacyEvents, scale, mapComponent,
    );
    const overlays = createOverlays(events, legacyEvents, null, imageManager);
    const controller = createController(
      state.internalApi, events, legacyEvents, overlays, null, imageManager, null,
      state.model, exportView, iconAlignmentStore,
    );
    const interactions = createInteractions(events, legacyEvents);
    const services = {
      model: state.model,
      controller,
      interactionsController: interactions,
      getView: () => exportView,
      events,
      legacyEvents,
      overlays,
      imageManager,
    };

    controller.setCreateCanvasFn(createCanvas);
    controller.setServices(services);
    controller.setView(exportView);
    controller.setCanvasContext(canvas.getContext('2d'));
    interactions.setServices(services);
    // No shadow canvas: hit-testing is an interaction concern and an export is never interacted with.
    controller.setShadowCanvas(null);
    controller.imageGenFn(state.controller.imageGenFn());

    /**
     * Draws the export chart and reads the pixels back.
     *
     * RECOVERED: this is the artifact's dead `R`, and its parameter is the promise's `resolve`. See the
     * corruption note at the top.
     */
    function renderAndCapture(resolve) {
      // The live chart's options, with everything interactive or unwanted stripped out. Navigation and
      // the overview are chrome, not content, and are always removed.
      const exportOptions = state.controller.options();
      exportOptions.overview = { shown: false, icon: false };
      exportOptions.navigation = { shown: false };
      if (!resolved.watermark) exportOptions.watermark = undefined;
      if (!resolved.gradient) exportOptions.gradient = undefined;
      if (!resolved.logo) exportOptions.logo = undefined;
      controller.options(exportOptions);
      controller.backgroundOpacity(state.controller.backgroundOpacity());
      const backgroundCanvas = controller.makeBackgroundCanvas(pixelWidth, pixelHeight);

      // Selection lives on the shared model, so excluding it from the export means clearing it and
      // putting it back. This is the one place export mutates the live chart.
      let selection = [];
      if (!resolved.selection) {
        selection = state.model.selection.get();
        state.model.selection.clear();
      }

      switch (resolved.fit) {
        case 'chart':
          controller.fitToModel(false);
          break;
        case 'view':
          // `true` for the second argument: keep the live view's zoom, letting the export show more or
          // less of the chart as its size differs.
          exportView.fromOldSettings(state.view.settings(), true, false);
          break;
        case 'exact':
          // `false`: reproduce the live view exactly, rescaling to the export size.
          exportView.fromOldSettings(state.view.settings(), false, false);
          break;
        case 'oneToOne':
          exportView.fitWorldExtents(oneToOneExtents, false, false, false, false, 0);
          break;
        default:
          break;
      }

      exportView.scaleFactor(scale);
      controller.initOverlays();
      // Twice, and the first is not wasted: it is what triggers the image loads. Anything not yet cached
      // is requested during this pass, and the second pass draws it once it has arrived.
      controller.drawChart(true, 2, true);

      imageManager.waitForImages(() => {
        controller.drawChart(true, 2, true);

        let dataUrl;
        try {
          dataUrl = canvas.toDataURL();
        } catch (error) {
          // Almost always a tainted canvas: a cross-origin image without CORS headers makes the whole
          // surface unreadable, and the browser's own message is the useful part.
          throw new Error(`[toDataURL] There is a problem exporting the chart.${error}`);
        } finally {
          // Only in RTL. The canvas factory attaches its surfaces to the document in that case — a
          // detached canvas has no direction to inherit — so those are the only ones needing removal.
          if ('rtl' === canvas.dir) {
            const body = document.getElementsByTagName('body')[0];
            body.removeChild(canvas);
            body.removeChild(backgroundCanvas);
          }
        }

        if (!resolved.selection) state.model.selection.set(selection);
        // The live chart drew nothing, but its per-item caches were measured at the export scale.
        state.model.setAllDirty();

        if (mapIsShown()) {
          // The map owns the base layer, so it composites the chart canvas over its own tiles and
          // resolves with the result.
          mapComponent.internalUse.toDataURL(
            createCanvas, canvas, state.controller.getChartCanvas(),
            state.controller.drawBackground, resolve,
          );
        } else {
          resolve(dataUrl);
        }
      });
    }

    return new Promise((resolve) => {
      // RECOVERED: the artifact reads `E.getItemExtents(Dt(t))`, passing an ARRAY where a callback goes.
      // The measuring pass matters — label and glyph sizes are cached per item, and the export draws at a
      // different scale.
      state.controller.getItemExtents(() => renderAndCapture(resolve));
    });
  }

  return { serialize, toDataURL };
}
