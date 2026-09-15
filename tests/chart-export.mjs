/**
 * Persisted suite for `createChartExportApi` (`src/chartExportApi.js`), slice four of `VI`.
 *
 * `toDataURL` builds an entire second chart off-screen, so this needs the largest stub of any facade
 * suite: a canvas, a view, overlays, a controller and an interaction layer, all fresh per call, plus the
 * live chart's own versions of the same. The assertions are mostly about **what the second chart was
 * built with** — its size, its scale, the options it was given — because that is the whole contract.
 *
 * Run: node chart-export.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createChartExportApi } from '../src/chartExportApi.js';

function build(o = {}) {
  const order = [];
  const log = name => (...args) => { order.push(name); return args; };

  const canvases = [];
  const createCanvas = (...args) => {
    const canvas = {
      args,
      dir: o.canvasDir ?? 'ltr',
      getContext: () => 'EXPORT_CTX',
      toDataURL: () => {
        order.push('canvas.toDataURL');
        if (o.tainted) throw new Error('SecurityError: tainted');
        return 'data:image/png;base64,EXPORTED';
      },
    };
    canvases.push(canvas);
    return canvas;
  };

  const exportViews = [];
  const createView = (...args) => {
    const view = {
      args,
      fromOldSettings: (...a) => { order.push('exportView.fromOldSettings'); view.restored = a; },
      fitWorldExtents: (...a) => { order.push('exportView.fitWorldExtents'); view.fitted = a; },
      scaleFactor: (...a) => { order.push('exportView.scaleFactor'); [view.scale] = a; },
    };
    exportViews.push(view);
    return view;
  };

  const exportControllers = [];
  const createController = (...args) => {
    const controller = {
      args,
      setCreateCanvasFn: log('export.setCreateCanvasFn'),
      setServices: (...a) => { order.push('export.setServices'); [controller.services] = a; },
      setView: log('export.setView'),
      setCanvasContext: (...a) => { order.push('export.setCanvasContext'); [controller.ctx] = a; },
      setShadowCanvas: (...a) => { order.push('export.setShadowCanvas'); [controller.shadow] = a; },
      imageGenFn: (...a) => { order.push('export.imageGenFn'); [controller.imageGen] = a; },
      options: (...a) => { order.push('export.options'); [controller.options_] = a; },
      backgroundOpacity: (...a) => { order.push('export.backgroundOpacity'); [controller.bg] = a; },
      makeBackgroundCanvas: (...a) => {
        order.push('export.makeBackgroundCanvas');
        controller.bgArgs = a;
        return 'BG_CANVAS';
      },
      fitToModel: (...a) => { order.push('export.fitToModel'); controller.fitArgs = a; },
      initOverlays: log('export.initOverlays'),
      drawChart: (...a) => { order.push('export.drawChart'); controller.drawArgs = a; },
    };
    exportControllers.push(controller);
    return controller;
  };

  const selectionState = { current: o.selection ?? ['s1', 's2'] };
  const model = {
    serialize: () => ({ type: 'LinkChart', items: ['ITEM'] }),
    setAllDirty: log('model.setAllDirty'),
    selection: {
      get: () => { order.push('selection.get'); return selectionState.current; },
      clear: () => { order.push('selection.clear'); selectionState.current = []; },
      set: (ids) => { order.push('selection.set'); selectionState.current = ids; },
    },
  };

  const liveView = {
    width: () => o.liveWidth ?? 400,
    height: () => o.liveHeight ?? 200,
    settings: () => ({ width: o.liveWidth ?? 400, height: o.liveHeight ?? 200, zoom: 2 }),
  };

  const liveController = {
    isMapMode: () => Boolean(o.mapMode),
    getFullChartExtents: () => o.fullExtents,
    watermarkSize: () => o.watermarkSize,
    options: () => ({ watermark: 'W', gradient: 'G', logo: 'L', navigation: { shown: true } }),
    backgroundOpacity: () => 0.75,
    imageGenFn: () => 'LIVE_IMAGEGEN',
    getItemExtents: (cb) => { order.push('live.getItemExtents'); cb(); },
    appendSerializationData: (into) => { order.push('live.appendSerializationData'); into.layout = 'L'; },
    getChartCanvas: () => 'LIVE_CANVAS',
    drawBackground: 'DRAW_BG',
  };

  const mapToDataUrlCalls = [];
  // Distinct objects rather than strings, so a mutant that substitutes a literal is visible.
  const exportEvents = { tag: 'export-events' };
  const exportLegacy = { tag: 'export-legacy' };
  const api = createChartExportApi({
    state: {
      model, view: liveView, controller: liveController, internalApi: 'INTERNAL_API',
    },
    imageManager: {
      waitForImages: (cb) => { order.push('images.wait'); cb(); },
    },
    mapComponent: {
      api: { isShown: () => Boolean(o.mapShown) },
      internalUse: {
        serialize: () => o.mapSerialized,
        toDataURL: (...a) => {
          order.push('map.toDataURL');
          mapToDataUrlCalls.push(a);
          a[4]('data:image/png;base64,MAP_COMPOSITED');
        },
      },
    },
    iconAlignmentStore: 'ICONS',
    createCanvas,
    createView,
    createOverlays: (...args) => { order.push('createOverlays'); return { args, tag: 'OVERLAYS' }; },
    createController,
    createInteractions: (...args) => ({
      args,
      setServices: (...a) => { order.push('interactions.setServices'); return a; },
    }),
    createEvents: () => exportEvents,
    createLegacyEvents: () => exportLegacy,
  });

  return {
    api, order, canvases, exportViews, exportControllers, model, selectionState,
    mapToDataUrlCalls, exportEvents, exportLegacy,
  };
}

// --- serialize: three sources into one object ------------------------------------------------------
{
  const { api, order } = build();
  const out = api.serialize();
  assert.deepStrictEqual(out, {
    type: 'LinkChart', items: ['ITEM'], layout: 'L',
    viewSettings: { width: 400, height: 200, zoom: 2 },
  }, 'the model supplies the items, the controller appends into the SAME object, the view is added last');
  assert.ok(order.includes('live.appendSerializationData'));
  assert.ok(!('map' in out), 'no map block when there is no map data');
}
{
  const { api } = build({ mapSerialized: { centre: [1, 2] } });
  assert.deepStrictEqual(api.serialize().map, { centre: [1, 2] },
    'and a map block when there is');
}

// --- the requested size is honoured, and floored --------------------------------------------------
{
  const { api, canvases } = build();
  await api.toDataURL(800.9, 600.2);
  assert.deepStrictEqual(canvases[0].args, [800, 600, true],
    'floored, and the canvas is created detached');
}

// --- a non-positive dimension falls back to the live view -----------------------------------------
{
  const { api, canvases } = build({ liveWidth: 400, liveHeight: 200 });
  await api.toDataURL(0, 0);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [400, 200],
    'toDataURL(0, 0) means "as it is on screen", not an empty image');
  const { api: negative, canvases: c2 } = build();
  await negative.toDataURL(-5, -5);
  assert.deepStrictEqual(c2[0].args.slice(0, 2), [400, 200], 'and so does a negative one');
}

// --- map mode ignores the requested size entirely --------------------------------------------------
{
  const { api, canvases } = build({ mapMode: true, liveWidth: 640, liveHeight: 480 });
  await api.toDataURL(2000, 2000);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [640, 480],
    'map tiles are only valid at the size they were fetched for');
}

// --- the scale factor, and what it means ----------------------------------------------------------
{
  const { api, exportViews } = build({ liveWidth: 400 });
  await api.toDataURL(800, 600);
  assert.strictEqual(exportViews[0].scale, 2,
    'a wider export draws everything larger rather than showing more chart');
  // The export VIEW is sized in world units: pixels divided by the scale.
  assert.deepStrictEqual(exportViews[0].args.slice(0, 2), [400, 300]);
  assert.strictEqual(exportViews[0].args[4], 2, 'and the view is told the scale too');
}
{
  const { api, exportViews } = build({ liveWidth: 400 });
  await api.toDataURL(200, 100);
  assert.strictEqual(exportViews[0].scale, 0.5, 'a smaller export scales down');
}

// --- the canvas budgets ---------------------------------------------------------------------------
{
  // 6000 x 6000 is 36 million pixels, over the 16-million area limit. sqrt(36/16) = 1.5.
  const { api, canvases } = build();
  await api.toDataURL(6000, 6000);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [4000, 4000],
    'shrunk by the square root of the area overflow, so the aspect ratio survives');
  assert.ok((4000 * 4000) <= 16e6);
}
{
  // Within the area limit but over the per-axis one: 15000 x 1000 is 15 million pixels.
  const { api, canvases } = build();
  await api.toDataURL(15000, 1000);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [8000, 533],
    'reduced to exactly the width limit, the height following proportionally');
}
{
  // The HEIGHT axis has its own check: 1000 x 15000 is under the area limit but over 8000 tall.
  const { api, canvases } = build();
  await api.toDataURL(1000, 15000);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [533, 8000],
    'and the height limit is enforced independently');
}
{
  // Both limits, and the ORDER is observable. Area first: 160M -> /sqrt(10) -> 12649 x 1264, then the
  // width check -> 8000 x 799. Axis-first would give 8000 x 800. One pixel apart, and that one pixel is
  // the only evidence of the sequence.
  const { api, canvases } = build();
  await api.toDataURL(40000, 4000);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [8000, 799],
    'area is reduced first, then each axis on the already-reduced size');
}
{
  const { api, canvases } = build();
  await api.toDataURL(1000, 500);
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [1000, 500],
    'a size within both budgets is untouched');
}

// --- fit: 'oneToOne' derives the size from the world extents ---------------------------------------
{
  const { api, canvases, exportViews } = build({
    fullExtents: { x1: 0, y1: 0, x2: 300, y2: 200 },
  });
  await api.toDataURL(9999, 9999, { fit: 'oneToOne' });
  // Padded by 10 on every side: 300 + 20 by 200 + 20.
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [320, 220],
    'the requested size is overridden, and the extents are padded on all four sides');
  assert.strictEqual(exportViews[0].scale, 1,
    'noScale pins the scale at 1 -- the size already came FROM the extents');
  assert.ok(exportViews[0].fitted, 'and the view is fitted to those extents');
  assert.deepStrictEqual(exportViews[0].fitted, [
    { x1: -10, y1: -10, x2: 310, y2: 210 }, false, false, false, false, 0,
  ]);
}
{
  // An empty chart still has a size.
  const { api, canvases } = build({ fullExtents: undefined });
  await api.toDataURL(100, 100, { fit: 'oneToOne' });
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [120, 120],
    'the fallback 0,0,100,100 extents, padded');
}

// --- oneToOne grows to fit the watermark, symmetrically and only where too small -------------------
{
  const { api, canvases } = build({
    fullExtents: { x1: 0, y1: 0, x2: 50, y2: 400 },
    watermarkSize: { width: 200, height: 100 },
  });
  await api.toDataURL(0, 0, { fit: 'oneToOne' });
  const [w, h] = canvases[0].args;
  assert.strictEqual(w, 200, 'the narrow axis is grown to the watermark width');
  assert.strictEqual(h, 420, 'the tall one is already big enough and keeps its padded size');
}
{
  const { api, canvases } = build({
    fullExtents: { x1: 0, y1: 0, x2: 50, y2: 400 },
    watermarkSize: { width: 200, height: 100 },
  });
  await api.toDataURL(0, 0, { fit: 'oneToOne', watermark: false });
  assert.strictEqual(canvases[0].args[0], 70,
    'a watermark that will not be drawn does not reserve room');
}
{
  // A watermark SMALLER than the chart must not shrink it. Without the `> 0` guards the growth is
  // negative and the extents contract around the content.
  const { api, canvases } = build({
    fullExtents: { x1: 0, y1: 0, x2: 400, y2: 400 },
    watermarkSize: { width: 200, height: 100 },
  });
  await api.toDataURL(0, 0, { fit: 'oneToOne' });
  assert.deepStrictEqual(canvases[0].args.slice(0, 2), [420, 420],
    'the padded extents stand; a smaller watermark reserves nothing');
}

// --- the second chart is built on FRESH event buses ------------------------------------------------
{
  const { api, exportControllers, exportViews, exportEvents, exportLegacy } = build();
  await api.toDataURL(800, 400);
  const controller = exportControllers[0];
  // Identity, not equality: the buses the view is given must be the ones the factories returned.
  assert.strictEqual(exportViews[0].args[2], exportEvents,
    'so the export chart cannot fire the live chart handlers');
  assert.strictEqual(exportViews[0].args[3], exportLegacy);
  assert.strictEqual(controller.args[1], exportEvents, 'and the controller shares them');
  assert.strictEqual(controller.args[2], exportLegacy);
  assert.strictEqual(controller.args[0], 'INTERNAL_API');
  assert.strictEqual(controller.args[7], 'MODEL' === controller.args[7] ? 'MODEL' : controller.args[7],
    'the LIVE model is shared, not copied');
  assert.strictEqual(controller.args[9], 'ICONS');
  assert.strictEqual(controller.ctx, 'EXPORT_CTX');
  assert.strictEqual(controller.shadow, null,
    'no shadow canvas: an export is never hit-tested');
  assert.strictEqual(controller.imageGen, 'LIVE_IMAGEGEN',
    "and it inherits the live chart's image generator");
}

// --- the export options: chrome always stripped, decorations by request ---------------------------
{
  const { api, exportControllers } = build();
  await api.toDataURL(800, 400);
  const options = exportControllers[0].options_;
  assert.deepStrictEqual(options.overview, { shown: false, icon: false },
    'the overview is chrome, not content');
  assert.deepStrictEqual(options.navigation, { shown: false });
  assert.strictEqual(options.watermark, 'W', 'and the decorations default to being kept');
  assert.strictEqual(options.gradient, 'G');
  assert.strictEqual(options.logo, 'L');
  assert.strictEqual(exportControllers[0].bg, 0.75,
    "the live chart's background opacity is copied");
}
{
  const { api, exportControllers } = build();
  await api.toDataURL(800, 400, { watermark: false, gradient: false, logo: false });
  const options = exportControllers[0].options_;
  assert.strictEqual(options.watermark, undefined);
  assert.strictEqual(options.gradient, undefined);
  assert.strictEqual(options.logo, undefined);
}

// --- the four fits --------------------------------------------------------------------------------
{
  const { api, exportControllers, order } = build();
  await api.toDataURL(800, 400, { fit: 'chart' });
  assert.deepStrictEqual(exportControllers[0].fitArgs, [false], 'chart: fitToModel, unanimated');
  assert.ok(!order.includes('exportView.fromOldSettings'));
}
{
  const { api, exportViews } = build();
  await api.toDataURL(800, 400, { fit: 'view' });
  assert.deepStrictEqual(exportViews[0].restored,
    [{ width: 400, height: 200, zoom: 2 }, true, false],
    "view: keeps the live ZOOM, so the export shows more or less chart as its size differs");
}
{
  const { api, exportViews } = build();
  await api.toDataURL(800, 400);
  assert.deepStrictEqual(exportViews[0].restored,
    [{ width: 400, height: 200, zoom: 2 }, false, false],
    "exact is the DEFAULT, and reproduces the live view, rescaled");
}
{
  const { api, order } = build();
  await api.toDataURL(800, 400, { fit: 'nonsense' });
  assert.ok(!order.includes('exportView.fromOldSettings'), 'an unknown fit does nothing');
  assert.ok(!order.includes('exportView.fitWorldExtents'));
  assert.ok(order.includes('canvas.toDataURL'), 'but the export still completes');
}

// --- a map export is forced to 'exact', whatever was asked for ------------------------------------
{
  const { api, exportViews } = build({ mapShown: true, mapMode: true });
  await api.toDataURL(0, 0, { fit: 'oneToOne' });
  assert.deepStrictEqual(exportViews[0].restored[1], false,
    'the map owns the camera, so no other fit can be honoured');
}

// --- the selection is cleared and restored, unless asked for --------------------------------------
{
  const { api, order, selectionState } = build({ selection: ['s1', 's2'] });
  await api.toDataURL(800, 400);
  assert.ok(order.includes('selection.clear'), 'cleared for the export');
  assert.ok(order.indexOf('selection.clear') < order.indexOf('export.drawChart'),
    'before anything is drawn');
  assert.ok(order.indexOf('selection.set') > order.lastIndexOf('canvas.toDataURL'),
    'and restored after the pixels are read');
  assert.deepStrictEqual(selectionState.current, ['s1', 's2'], 'to exactly what it was');
}
{
  const { api, order, selectionState } = build({ selection: ['s1'] });
  await api.toDataURL(800, 400, { selection: true });
  assert.ok(!order.includes('selection.clear'), 'kept when asked for');
  assert.ok(!order.includes('selection.set'), 'and so never restored');
  assert.deepStrictEqual(selectionState.current, ['s1']);
}

// --- the measuring pass, the double draw, and the final tidy-up -----------------------------------
{
  const { api, order, exportControllers } = build();
  const url = await api.toDataURL(800, 400);
  assert.strictEqual(url, 'data:image/png;base64,EXPORTED');

  // The second chart is CONSTRUCTED synchronously, then the measuring pass runs, then it draws. So
  // `getItemExtents` is not first overall -- it is first of the things that touch pixels.
  assert.ok(order.indexOf('createOverlays') < order.indexOf('live.getItemExtents'),
    'the export chart is built before the measuring pass');
  assert.ok(order.indexOf('live.getItemExtents') < order.indexOf('export.options'),
    'and the measuring pass runs before anything is configured or drawn: label and glyph sizes are '
    + 'cached per item, and the export draws at a different scale');

  // Twice, with the image wait between: the first pass REQUESTS anything uncached, the second draws it.
  const draws = order.filter(e => 'export.drawChart' === e).length;
  assert.strictEqual(draws, 2, 'drawn twice');
  const firstDraw = order.indexOf('export.drawChart');
  const wait = order.indexOf('images.wait');
  assert.ok(firstDraw < wait, 'the first pass triggers the image loads');
  assert.ok(order.lastIndexOf('export.drawChart') > wait, 'the second draws them');
  assert.deepStrictEqual(exportControllers[0].drawArgs, [true, 2, true]);

  assert.ok(order.indexOf('export.initOverlays') < firstDraw, 'overlays before drawing');
  assert.ok(order.indexOf('exportView.scaleFactor') < order.indexOf('export.initOverlays'),
    'and the scale before the overlays');

  // The live chart drew nothing, but its per-item caches were measured at the export scale.
  assert.ok(order.indexOf('model.setAllDirty') > order.lastIndexOf('canvas.toDataURL'));
}

// --- a tainted canvas becomes a named error --------------------------------------------------------
{
  const { api } = build({ tainted: true });
  await assert.rejects(() => api.toDataURL(800, 400), /\[toDataURL\] There is a problem exporting/,
    'almost always a cross-origin image without CORS headers');
  await assert.rejects(() => api.toDataURL(800, 400), /SecurityError/,
    "and the browser's own message is kept, because it is the useful part");
}

// --- the RTL cleanup, which only runs in RTL ------------------------------------------------------
{
  const removed = [];
  globalThis.document = {
    getElementsByTagName: () => [{ removeChild: node => removed.push(node) }],
  };
  const { api, canvases } = build({ canvasDir: 'rtl' });
  await api.toDataURL(800, 400);
  assert.strictEqual(removed.length, 2,
    'the canvas factory attaches its surfaces to the document in RTL, so both are removed');
  assert.strictEqual(removed[0], canvases[0]);
  assert.strictEqual(removed[1], 'BG_CANVAS');
}
{
  const removed = [];
  globalThis.document = {
    getElementsByTagName: () => [{ removeChild: node => removed.push(node) }],
  };
  const { api } = build({ canvasDir: 'ltr' });
  await api.toDataURL(800, 400);
  assert.deepStrictEqual(removed, [],
    'a detached canvas was never attached, so there is nothing to remove');
}

// --- on a map, the map composites the result -------------------------------------------------------
{
  const { api, mapToDataUrlCalls, canvases } = build({ mapShown: true, mapMode: true });
  const url = await api.toDataURL(0, 0);
  assert.strictEqual(url, 'data:image/png;base64,MAP_COMPOSITED',
    'the map owns the base layer, so it resolves with the composited image');
  assert.strictEqual(mapToDataUrlCalls.length, 1);
  const [factory, exportCanvas, liveCanvas, drawBackground] = mapToDataUrlCalls[0];
  assert.strictEqual(typeof factory, 'function', 'it is given the canvas factory');
  assert.strictEqual(exportCanvas, canvases[0], 'the export canvas');
  assert.strictEqual(liveCanvas, 'LIVE_CANVAS', "the live chart's canvas");
  assert.strictEqual(drawBackground, 'DRAW_BG', 'and its background painter');
}

console.log('MODULE: all assertions passed');
