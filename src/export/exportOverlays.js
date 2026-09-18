/**
 * Supplemental overlays used only while exporting.
 *
 * Artifact provenance (17725-17807):
 * `kA` -> `createAttributionImage`, `LA` -> `createMapAttributionExportOverlays`,
 * `BA` -> `createBackgroundExportOverlays`, `TA` -> `createRequiredExportOverlays`,
 * `RA` -> `renderExportOverlays`.
 */

import { cloneDeep } from '../chart/coreUtils.js';
import { createLayerStack, LAYER } from '../render/layerStack.js';
import { FALLBACK_FONT_FAMILY, measureText, wrapTextByEstimate } from '../chart/textMeasurement.js';
import { createOverlayManager } from '../items/overlayManager.js';
import { drawLayers } from '../render/drawLoop.js';

export function createAttributionImage(width, height, text, imageManager, style) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  const background = style.backgroundColor || 'rgba(255, 255, 255, 0.7)';
  const colour = style.color || 'rgb(51, 51, 51)';
  const family = style.fontFamily.split(',')[0].replace(/"/g, '') || 'Helvetica';
  const fontSize = Number(style.fontSize.replace('px', ''));
  const left = Number(style.paddingLeft.replace('px', ''));
  const right = Number(style.paddingRight.replace('px', ''));
  const lineHeight = Number(style.lineHeight.replace('px', ''));
  const textWidth = measureText(context, text, fontSize, false, family).width;
  const lines = [];
  const naturalWidth = textWidth + left + right;
  if (naturalWidth > width) wrapTextByEstimate(text, lines, width, textWidth, context, fontSize, family);
  else lines.push(text);
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.fillStyle = colour;
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.font = `${fontSize}px '${family}', ${FALLBACK_FONT_FAMILY}`;
  lines.forEach((line, index) => context.fillText(line, left, lineHeight * (0.5 + index)));
  return imageManager.get(canvas.toDataURL(), false, true);
}

function makeOverlayManager(imageManager, scale, deps) {
  return createOverlayManager(deps.events, deps.legacyEvents, null, imageManager, scale, deps.overlayDependencies);
}

export function createMapAttributionExportOverlays(text, style, classes, imageManager, scale, deps = {}) {
  const widgets = createLayerStack({ [LAYER.UNDERLAYS]: { isContentLayer: true, hideFromExport: false, useView: false } });
  const overlays = makeOverlayManager(imageManager, scale, deps);
  const width = Number(style.width.replace('px', ''));
  const height = Number(style.height.replace('px', ''));
  overlays.addMapAttribution(createAttributionImage(width, height, text, imageManager, style), width * scale, height * scale, classes);
  return { widgets, overlays };
}

export function createBackgroundExportOverlays(imageManager, options, scale, deps = {}) {
  const widgets = createLayerStack({
    [LAYER.UNDERLAYS]: { isContentLayer: true, hideFromExport: false, useView: false },
    [LAYER.BANDS]: { isContentLayer: true, hideFromExport: false, useView: false },
  });
  const overlays = makeOverlayManager(imageManager, scale, deps);
  if (options.bands?.bands) overlays.addBanding(options.bands, options.fontFamily);
  if (options.watermark) overlays.addTextWatermark(options.watermark, options.fontFamily);
  return { widgets, overlays };
}

export function createRequiredExportOverlays(imageManager, options, scale, initOverlays, deps = {}) {
  const widgets = createLayerStack({
    [LAYER.BANDLABELS]: { isContentLayer: true, hideFromExport: false, useView: false },
    [LAYER.OVERLAYS_REQUIRED]: { shadowType: -1, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: false },
  });
  const overlays = makeOverlayManager(imageManager, scale, deps);
  const copied = {};
  if (options.bands?.bands) copied.bands = cloneDeep(options.bands);
  initOverlays(overlays, copied, false);
  return { widgets, overlays };
}

export function renderExportOverlays(renderer, widgets, overlays, options, exportView, renderLayers = drawLayers) {
  const context = document.createElement('canvas').getContext('2d');
  widgets.startGeneratingForExtras();
  overlays.generate(widgets, context, exportView, null, true);
  renderLayers(widgets, exportView, options, false, false, options.backgroundAlpha, 1, true, undefined, renderer);
}
