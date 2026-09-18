/**
 * Export viewport sizing and positioning.
 *
 * Artifact provenance (17638-17707): `IA` -> `createExportView`.
 * The excluded `bA` viewport constructor is supplied as `createView`.
 */

import { isFiniteNumber } from '../chart/coreUtils.js';

export function createExportView(component, options, pluginSetup, { createView }) {
  const { controller: { getFullChartExtents, isMapMode } } = component;
  const currentView = component.getView();
  const availablePage = pluginSetup?.availablePage;
  const sizeWarnings = [];
  let width;
  let height;
  let centreX;
  let centreY;
  let extents = null;
  let scale = 1;

  if (options.extents === 'chart' && !isMapMode()) {
    extents = getFullChartExtents();
    if (!extents) sizeWarnings.push({
      type: 'size',
      msg: 'Cannot use chart extents of empty chart: exporting view instead',
    });
  }

  if (extents) {
    const box = currentView.worldExtentsToView(extents);
    const padding = Math.min(box.x2 - box.x1, box.y2 - box.y1) / 8;
    width = box.x2 - box.x1 + padding;
    height = box.y2 - box.y1 + padding;
    centreX = (box.x1 + box.x2) / 2;
    centreY = (box.y1 + box.y2) / 2;
  } else {
    width = currentView.width();
    height = currentView.height();
    centreX = width / 2;
    centreY = height / 2;
  }

  if (!isMapMode()) {
    const { fitTo } = options;
    let targetWidth = 0;
    let targetHeight = 0;
    if (fitTo === 'page' && availablePage) {
      targetWidth = availablePage.width;
      targetHeight = availablePage.height;
    } else if (fitTo && fitTo !== 'page') {
      targetWidth = (isFiniteNumber(fitTo.width) && fitTo.width) || 0;
      targetHeight = (isFiniteNumber(fitTo.height) && fitTo.height) || 0;
    }
    if (targetWidth > 0 && targetHeight > 0) {
      const targetRatio = targetWidth / targetHeight;
      if (width / height > targetRatio) height = width / targetRatio;
      else width = height * targetRatio;
      scale = Math.min(targetWidth / width, targetHeight / height);
    } else if (targetWidth > 0) scale = targetWidth / width;
    else if (targetHeight > 0) scale = targetHeight / height;
  }

  const minimumScale = Math.max(1 / width, 1 / height);
  if (minimumScale > scale) {
    scale = minimumScale;
    sizeWarnings.push({ type: 'size', msg: 'One or both dimensions are less than 1px: image will be scaled up.' });
  }

  let constrainedByPage = false;
  if (availablePage) {
    const pageScale = Math.min(availablePage.width / width, availablePage.height / height);
    if (pageScale < scale) {
      scale = pageScale;
      constrainedByPage = true;
      sizeWarnings.push({
        type: 'size',
        msg: 'Exported image is larger than available page space: image will be scaled to fit the page.',
      });
    }
  }

  const exportView = createView(width, height);
  const zoom = currentView.settings().zoom * scale;
  if (zoom < exportView.getMinZoom()) {
    exportView.setMinZoom(zoom, true);
    if (zoom < 0.001) {
      const outputWidth = Math.round(width * scale * 1000) / 1000;
      const outputHeight = Math.round(height * scale * 1000) / 1000;
      sizeWarnings.push({
        type: 'size',
        msg: `Export dimensions (${outputWidth}px X ${outputHeight}px) below recommended values for current chart size and zoom level. ${constrainedByPage ? 'Try increasing available page space or page size.' : 'Try supplying larger height and/or width dimensions in the fitTo export option.'}`,
      });
    }
  }

  exportView.setMaxZoom(Infinity);
  exportView.fromSettingsDirect(currentView.settings(), false);
  const worldCentre = currentView.worldCoordinates(centreX, centreY);
  exportView.width(width * scale);
  exportView.height(height * scale);
  exportView.setZoom(zoom, false);
  const viewX = exportView.worldToViewX(worldCentre.x);
  const viewY = exportView.worldToViewY(worldCentre.y);
  exportView.panBy(-(viewX - exportView.width() / 2), -(viewY - exportView.height() / 2), false, true);

  return { scale, exportView, sizeWarnings };
}
