/**
 * Image export orchestration across raster, SVG, PDF, diagnostic and map exports.
 *
 * Artifact provenance (17635-17637, 17800-17839):
 * `MA` -> `loadExportPlugin`, `ZA` -> `renderAndFinishExport`, `DA` -> `createImageExporter`.
 */

import { applyFormatOptions, drawExportBackground } from './exportSetup.js';
import { captureMapLayers, drawCapturedMapLayers } from '../map/mapTileCapture.js';
import { wrapExportErrors } from '../text/exportFonts.js';
import { createExportView } from './exportView.js';
import {
  createBackgroundExportOverlays, createMapAttributionExportOverlays,
  createRequiredExportOverlays, renderExportOverlays,
} from './exportOverlays.js';
import { drawLayers } from '../render/drawLoop.js';

export function loadExportPlugin(plugin, request, warnings, onReady) {
  if (plugin.pluginType === 'export-image' && plugin.name && typeof plugin.load === 'function') {
    plugin.load({ ...request }, warnings, onReady);
  }
}

export function renderAndFinishExport(
  widgets, required, exportView, options, renderer, scale, noAdaptive, onComplete,
  renderLayers = drawLayers,
) {
  const safeRender = wrapExportErrors(renderLayers);
  const safeExtras = wrapExportErrors(renderExportOverlays);
  safeRender(widgets, exportView, options, false, false, options.backgroundAlpha, 1, true, undefined, renderer, scale, noAdaptive);
  safeExtras(renderer, required.widgets, required.overlays, options, exportView, renderLayers);
  renderer.finish(onComplete);
}

/**
 * Dependencies are explicit because plugin construction, primitive types and the excluded view factory
 * belong to later/unported composition code rather than this orchestration layer.
 */
export function createImageExporter(component, deps) {
  const {
    createView, createMapImageStore, primitiveTypes,
    createRasterPlugin, createTestPlugin, createSvgPlugin, createPdfPlugin,
    renderLayers = drawLayers, overlayDependencies = {},
  } = deps;
  const {
    controller: { getWidgets, getInternalChartOptions, getChartCanvas, isMapMode, getMapApi, initOverlays },
    imageManager,
  } = component;
  const imageLookup = imageManager.createImageLookup();
  const plugins = new Map([
    ['png', createRasterPlugin('png', imageLookup)],
    ['jpeg', createRasterPlugin('jpeg', imageLookup)],
    ['test', createTestPlugin()],
    ['svg', createSvgPlugin(imageLookup)],
    ['pdf', createPdfPlugin(imageLookup)],
  ]);
  const overlayDeps = { events: deps.events, legacyEvents: deps.legacyEvents, overlayDependencies: { ...overlayDependencies, createView } };

  return { exportImage(options, onComplete) {
    const currentView = component.getView();
    const plugin = plugins.get(options.type);
    if (!plugin) throw new Error(`Export format '${options.type}' not supported`);
    const mapImageStore = createMapImageStore();
    const pluginSetup = plugin.initialize?.(options);
    const { scale, exportView, sizeWarnings } = createExportView(component, options, pluginSetup, { createView });
    const chartOptions = getInternalChartOptions();
    const widgets = getWidgets();
    const request = { width: exportView.width(), height: exportView.height(), backgroundAlpha: chartOptions.backgroundAlpha };
    applyFormatOptions(request, options);
    loadExportPlugin(plugin, request, sizeWarnings, renderer => {
      drawExportBackground(renderer, request, chartOptions, primitiveTypes);
      const overlayScale = Math.max(scale, Math.min(exportView.width() / currentView.width(), exportView.height() / currentView.height()));
      const required = createRequiredExportOverlays(imageManager, chartOptions, overlayScale, initOverlays, overlayDeps);
      const finish = () => renderAndFinishExport(widgets, required, exportView, chartOptions, renderer, scale, request.noAdaptive, onComplete, renderLayers);
      if (isMapMode()) {
        const chartCanvas = getChartCanvas();
        const mapApi = getMapApi();
        const map = mapApi?.api.leafletMap();
        if (!chartCanvas || !map) throw new Error('Unable to Export');
        const attribution = map.attributionControl._container;
        captureMapLayers(map, chartCanvas, false, mapImageStore, capture => {
          drawCapturedMapLayers(currentView, exportView, mapImageStore, capture, renderer, primitiveTypes);
          if (attribution?.textContent) {
            const style = window.getComputedStyle(attribution);
            const classes = Array.from(attribution.parentElement?.classList || []);
            const extras = createMapAttributionExportOverlays(attribution.textContent, style, classes, imageManager, overlayScale, overlayDeps);
            imageManager.waitForImages(() => { renderExportOverlays(renderer, extras.widgets, extras.overlays, chartOptions, exportView, renderLayers); finish(); });
          } else finish();
        });
      } else {
        const extras = createBackgroundExportOverlays(imageManager, chartOptions, overlayScale, overlayDeps);
        renderExportOverlays(renderer, extras.widgets, extras.overlays, chartOptions, exportView, renderLayers);
        finish();
      }
    });
  } };
}
