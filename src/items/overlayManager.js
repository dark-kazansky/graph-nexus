/**
 * View-pinned chart overlays: logos, watermarks, controls, overview and bands.
 *
 * Artifact provenance (17190-17634): `AA` -> `createOverlayManager`.
 * The damaged/unported `bA` is deliberately injected as `createView`.
 */

import { LAYER } from '../render/layerStack.js';
import { DEFAULT_FONT_SIZE, measureText } from '../chart/textMeasurement.js';
import { rgba, scaleAlpha } from '../core/color.js';

const DEFAULT_COLOURS = {
  white: 'white', lightgrey: 'rgb(211, 211, 211)', darkmodegrey: 'rgb(64, 64, 64)',
  darkmodeblue: 'rgb(40, 120, 220)', transparent: 'transparent',
};
const OPPOSITE = { ne: 'sw', nw: 'se', se: 'nw', sw: 'ne' };

export function createOverlayManager(events, legacyEvents, webgl, imageManager, deviceScale = 1, deps = {}) {
  const {
    assets = {}, colours = DEFAULT_COLOURS, createView, createCanvas,
    chooseDefaultDragger, normaliseStyle = value => value,
    resolveBands = (_defaults, value) => value, renderOverview,
    scheduleInterval = (fn, ms) => setInterval(fn, ms),
    watermarkFontSize = DEFAULT_FONT_SIZE, bandFontSize = DEFAULT_FONT_SIZE,
  } = deps;
  let defaultColour;
  let draggerTypes = {};
  let dragOwners = {};
  let cursors = {};
  let generators = [];
  let clicks = {};
  let overviewCanvas;
  let overviewSize;
  let overviewShown;
  let overviewNorth;
  let overviewWest;

  function reset() {
    draggerTypes = {};
    dragOwners = {};
    cursors = {};
    generators = [];
    clicks = {};
  }
  function setup(rgb) { reset(); defaultColour = rgba(rgb[0], rgb[1], rgb[2], 1); }
  function doclick(id, event, item, ...rest) { if (id && clicks[id]) clicks[id](id, event, item, ...rest); }
  function createDragger(id, props) { return id in draggerTypes ? draggerTypes[id](props) : null; }
  function getCursor(id) { return id && id in cursors ? cursors[id] : 'auto'; }
  function generate(target, context, view, options, extras) {
    target.setLayerPath(null);
    generators.forEach(generator => generator.generate(target, context, view, options, extras));
  }
  function getWatermarkSize(context) {
    const generator = generators.find(candidate => candidate.watermarkSize);
    return generator ? generator.watermarkSize(context) : null;
  }

  function addLogo(options) {
    const margin = 15;
    const id = '_logo';
    const url = options.u;
    const record = imageManager.get(url, window.devicePixelRatio >= 1.5, true);
    generators.push({ generate(target, _context, view) {
      target.setLayer(LAYER.OVERLAYS);
      const { width, height } = record.im;
      const position = options.p || 'ne';
      const x = (position[1] === 'w' ? margin : view.width() - width - margin) + (options.x || 0);
      const y = (position[0] === 'n' ? margin : view.height() - height - margin) + (options.y || 0);
      target.image(view.scale(x), view.scale(y), view.scale(x + width), view.scale(y + height), url, id, -1, null, 0, true);
    } });
  }

  function addMapAttribution(image, width, height, classes) {
    generators.push({ generate(target, _context, view) {
      target.setLayer(LAYER.UNDERLAYS);
      const x = classes.indexOf('leaflet-left') === -1 ? view.width() - width : 0;
      const y = classes.indexOf('leaflet-top') === -1 ? view.height() - height : 0;
      if (image) target.image(x, y, x + width, y + height, image.src, null, -1, null, 0, false);
    } });
  }

  function addTextWatermark(options, fontFamily) {
    const style = normaliseStyle(options, {
      fs: watermarkFontSize, fc: colours.lightgrey, ff: fontFamily,
    });
    const fontSize = style.fs * deviceScale;
    const image = style.u ? imageManager.get(style.u, false, true) : null;
    generators.push({
      watermarkSize(context) {
        let width;
        let height;
        if (image) ({ width, height } = image.im);
        else if (style.t) { width = measureText(context, style.t, fontSize, style.fb, style.ff).width; height = fontSize; }
        return width ? { width: width + 10, height: height + 10 } : null;
      },
      generate(target, context, view) {
        target.setLayer(LAYER.UNDERLAYS);
        if (image) {
          const x = view.scale((view.width() - image.im.width) / 2);
          const y = view.scale((view.height() - image.im.height) / 2);
          target.image(x, y, x + view.scale(image.im.width), y + view.scale(image.im.height), style.u, null, -1, null, 0, false);
        } else if (style.t) {
          const scaledSize = view.scale(fontSize);
          const width = measureText(context, style.t, fontSize, style.fb, style.ff).width;
          const x = view.scale((view.width() - width) / 2);
          let y = view.scale((view.height() + fontSize) / 2);
          if (style.a === 'top') y = scaledSize;
          if (style.a === 'bottom') y = view.scale(view.height()) + 1;
          if (style.fbc) target.rect(x, y - scaledSize, x + width, y, undefined, -1, style.fbc, true, null, -1);
          target.text(view.scale(view.width() / 2), y - scaledSize / 2, style.t, style.fc, scaledSize, !!style.fb, null, -1, style.ff, true, width, false, false, x, y - scaledSize, x + width, y);
        }
      },
    });
  }

  function hitRect(target, view, x1, y1, x2, y2, id) {
    target.rect(view.scale(x1), view.scale(y1), view.scale(x2), view.scale(y2), undefined, -1, colours.transparent, true, id, -1);
  }

  function addNavigation(controller, view, mapApi, eventBus, options, theme) {
    const suffix = theme === 'dark' ? 'DM.png' : '.png';
    const head = assets[`Nav-Control-Head${suffix}`];
    const zoomImage = assets[`Nav-Control-Zoom${suffix}`];
    const shortZoom = assets[`Nav-Control-Short-Zoom${suffix}`];
    const slider = assets[`Slider${suffix}`];
    const hand = assets[`Hand${suffix}`];
    const arrow = assets[`Arrow${suffix}`];
    imageManager.getControlColourImage(head, false);
    const zoomRecord = imageManager.getControlColourImage(zoomImage, false);
    const shortRecord = imageManager.getControlColourImage(shortZoom, false);
    imageManager.get(slider, false, true); imageManager.get(hand, false, true); imageManager.get(arrow, false, true);
    const controlHeight = view.height() < 300 ? 145 : 247;
    const position = options.p || 'nw';
    const left = (position[1] === 'w' ? 7 : view.width() - 69) + (options.x || 0);
    const top = (position[0] === 'n' ? 17 : view.height() - 17 - controlHeight) + (options.y || 0);
    const sliderLeft = left + 21;
    const sliderTop = top + 118;
    const sliderBottom = top + 215;
    clicks._zoomIn = () => controller.zoomIn(true); clicks._zoomOut = () => controller.zoomOut(true);
    clicks._panLeft = () => controller.pan('left', true); clicks._panRight = () => controller.pan('right', true);
    clicks._panUp = () => controller.pan('up', true); clicks._panDown = () => controller.pan('down', true);
    clicks._fitToWindow = () => controller.fitToModel(true);
    clicks._toggleMode = () => { const next = controller.options(); next.handMode = !next.handMode; controller.options(next); };
    const zoomAtY = y => {
      const ratio = 1 - (y - sliderTop) / (sliderBottom - sliderTop);
      if (mapApi?.api.isShown()) {
        const map = mapApi.internalUse;
        return (map.getMaxZoom() - map.getMinZoom()) * ratio + map.getMinZoom();
      }
      return Math.exp(ratio * (Math.log(view.getMaxZoom()) - Math.log(view.getMinZoom())) + Math.log(view.getMinZoom()));
    };
    const setFromY = (y, animate) => controller.setZoom(zoomAtY(y - 6), animate);
    clicks._scale = (_id, _event, props) => setFromY(props, true);
    ['_zoomIn','_zoomOut','_panLeft','_panRight','_panUp','_panDown','_fitToWindow','_toggleMode','_scale'].forEach(id => { cursors[id] = 'pointer'; });
    cursors._slider = `grab, url("${assets['openhand.png']}"), pointer`;
    draggerTypes._slider = props => {
      if (view.height() < 300 || eventBus.trigger('dragstart', 'slider')) return null;
      let last = props; let ended = false;
      const original = mapApi?.api.isShown() ? view.zoom() : view.settings();
      if (mapApi?.api.isShown()) mapApi.internalUse.enableDragging(false);
      dragOwners._slider = 'slider';
      return { type: 'slider', rebuild: 0, getCursor: () => 'move', setLastProps: value => { last = value; }, getLastProps: () => last,
        dragMove(value) { last = value; if (value.dragging.started) setFromY(value.y, false); },
        endDrag(cancelled) { if (ended) return; ended = true; if (eventBus.trigger('dragend', 'slider') || cancelled) { if (mapApi?.api.isShown() && typeof original === 'number') controller.setZoom(original, false); else if (typeof original !== 'number') view.fromSettingsDirect(original, false); } if (mapApi?.api.isShown()) mapApi.internalUse.enableDragging(!!controller.options().handMode); eventBus.trigger('dragcomplete', 'slider'); },
      };
    };
    const sliderY = zoom => {
      let min; let max; let value;
      if (mapApi?.internalUse.isMapLoaded()) { min = mapApi.internalUse.getMinZoom(); max = Math.max(mapApi.internalUse.getMaxZoom(), min + 1); value = zoom; }
      else { min = Math.log(view.getMinZoom()); max = Math.log(view.getMaxZoom()); value = Math.log(zoom); }
      return Math.floor(sliderTop + (1 - (value - min) / (max - min)) * (sliderBottom - sliderTop));
    };
    generators.push({ generate(target, _context, drawView, _renderOptions, extras) {
      if (extras) return;
      target.setLayer(LAYER.OVERLAYS);
      target.image(drawView.scale(left + 5), drawView.scale(top + 6), drawView.scale(left + 57), drawView.scale(top + 58), head, null, -1, 'co', 0, true);
      const record = view.height() < 300 ? shortRecord : zoomRecord;
      const imageUrl = view.height() < 300 ? shortZoom : zoomImage;
      target.image(drawView.scale(left + 16), drawView.scale(top + 100), drawView.scale(left + 16 + record.im.width / 2), drawView.scale(top + 100 + record.im.height / 2), imageUrl, null, -1, 'co', 0, true);
      const modeImage = controller.options().handMode ? hand : arrow;
      const x1 = drawView.scale(left + 19); const y1 = drawView.scale(top + 64);
      const x2 = drawView.scale(left + 47); const y2 = drawView.scale(top + 96);
      target.image(x1, y1, x2, y2, modeImage, null, -1, null, 0, true);
      target.setLayer(LAYER.OVERLAYSSHADOW); target.image(x1, y1, x2, y2, modeImage, '_toggleMode', -1, null, 0, false);
      const bottom = view.height() < 300 ? 124 : 222;
      hitRect(target, drawView, left + 23, top + 105, left + 39, top + 123, '_zoomIn');
      hitRect(target, drawView, left + 23, top + bottom, left + 39, top + bottom + 18, '_zoomOut');
      hitRect(target, drawView, left + 5, top + 23, left + 23, top + 39, '_panLeft'); hitRect(target, drawView, left + 39, top + 23, left + 57, top + 39, '_panRight');
      hitRect(target, drawView, left + 23, top + 5, left + 39, top + 23, '_panUp'); hitRect(target, drawView, left + 23, top + 39, left + 39, top + 57, '_panDown');
      hitRect(target, drawView, left + 23, top + 23, left + 39, top + 39, '_fitToWindow'); hitRect(target, drawView, left + 20, top + 68, left + 42, top + 90, '_toggleMode');
      if (view.height() >= 300) { hitRect(target, drawView, left + 23, top + 123, left + 39, top + 222, '_scale'); const y = sliderY(drawView.zoom()); const sx1 = drawView.scale(sliderLeft); const sy1 = drawView.scale(y); const sx2 = drawView.scale(sliderLeft + 21); const sy2 = drawView.scale(y + 12); target.image(sx1 - 4, sy1 - 4, sx2 + 4, sy2 + 4, slider, '_slider', -1, null, 0, false); target.setLayer(LAYER.OVERLAYS); target.image(sx1, sy1, sx2, sy2, slider, null, -1, null, 0, true); }
    } });
  }

  function addOverview(controller, renderer, currentView, canvasFactory, options, theme, fallbackColour) {
    if (!createView) throw new Error('createOverlayManager requires createView for overview overlays');
    const position = options.p && OPPOSITE[options.p] ? options.p : 'se';
    const closedIcon = assets[`Arrow-${OPPOSITE[position]}${theme === 'dark' ? 'DM.png' : '.png'}`];
    const openIcon = assets[`Arrow-${position}${theme === 'dark' ? 'DM.png' : '.png'}`];
    options.size ||= 100; overviewSize = options.size; overviewShown = !!options.shown;
    overviewNorth = position[0] === 'n'; overviewWest = position[1] === 'w';
    overviewCanvas = canvasFactory(overviewSize, overviewSize); const context = overviewCanvas.getContext('2d');
    const overviewView = createView(overviewSize, overviewSize, events, legacyEvents);
    // PORT REPAIR: `autoPanX`/`autoPanY` (artifact 17430 `z`, `V`) are the *accumulated* auto-scroll
    // offset, distinct from the per-tick step `autoX`/`autoY` (artifact `Y.x`, `Y.y`). An earlier port
    // dropped them, which left `autoX`/`autoY` written but never read — see artifact 17434-17435
    // (`z += Y.x; V += Y.y;`), 17499 (`-(F - z) * ...`) and 17513 (`O && T.panBy(z, V, false, true)`).
    let bounds = null; let dragging = false; let dx = 0; let dy = 0; let autoX = 0; let autoY = 0; let autoPanX = 0; let autoPanY = 0; let timer;
    clicks._overviewIcon = () => { options.shown = !options.shown; overviewShown = options.shown; legacyEvents.trigger('overview', overviewShown ? 'open' : 'close'); events.privateFire('redraw', 0); };
    cursors._overviewIcon = 'pointer'; cursors._overviewBox = `url("${assets['openhand.png']}"), pointer`;
    const boxInOverview = margin => { const world = { x1: currentView.viewToWorldX(currentView.scale(-margin)), x2: currentView.viewToWorldX(currentView.scale(currentView.width() + margin)), y1: currentView.viewToWorldY(currentView.scale(-margin)), y2: currentView.viewToWorldY(currentView.scale(currentView.height() + margin)) }; return { x1: overviewView.worldToViewX(world.x1), x2: overviewView.worldToViewX(world.x2), y1: overviewView.worldToViewY(world.y1), y2: overviewView.worldToViewY(world.y2) }; };
    const stopTimer = () => { if (timer) clearInterval(timer); timer = null; };
    draggerTypes._overviewBox = props => { if (legacyEvents.trigger('dragstart', 'overview')) return null; let last = props; let ended = false; dragging = props.dragging.started; dx = 0; dy = 0; autoPanX = 0; autoPanY = 0; dragOwners._overviewBox = 'overview'; const pad = 2; const minX = -bounds.x1 + pad; const maxX = overviewSize - bounds.x2 - pad; const minY = -bounds.y1 + pad; const maxY = overviewSize - bounds.y2 - pad;
      return { type: 'overview', rebuild: 0, getCursor: () => 'move', setLastProps: value => { last = value; }, getLastProps: () => last,
        dragMove(value) { last = value; if (!value.dragging.started) return; stopTimer(); dx = value.x - value.dragging.startX; dy = value.y - value.dragging.startY; autoX = 0; autoY = 0; if (dx < minX) { dx = minX; autoX = 2; } if (dx > maxX) { dx = maxX; autoX = -2; } if (dy < minY) { dy = minY; autoY = 2; } if (dy > maxY) { dy = maxY; autoY = -2; } if (autoX || autoY) timer = scheduleInterval(() => { autoPanX += autoX; autoPanY += autoY; events.privateFire('redraw'); }, 50); },
        endDrag(cancelled) { if (ended) return; ended = true; dragging = false; stopTimer(); if (!(legacyEvents.trigger('dragend', 'overview') || cancelled)) controller.panBy(-(dx - autoPanX) * (currentView.zoom() / overviewView.zoom()), -(dy - autoPanY) * (currentView.zoom() / overviewView.zoom()), true); legacyEvents.trigger('dragcomplete', 'overview'); },
      };
    };
    const fit = drawView => { overviewView.reset(false); overviewView.fitExtents(boxInOverview(Math.max(drawView.width(), drawView.height()) / 2), null, false, false, undefined, undefined, undefined, true); const max = drawView.getMaxItemZoom(); if (max !== Infinity) overviewView.setMaxItemZoom(max / 8); if (dragging) overviewView.panBy(autoPanX, autoPanY, false, true); };
    const anchored = (drawView, size) => ({ x1: drawView.scale(overviewWest ? -1 : drawView.width() - size), y1: drawView.scale(overviewNorth ? -1 : drawView.height() - size), x2: drawView.scale(overviewWest ? size : drawView.width() + 1), y2: drawView.scale(overviewNorth ? size : drawView.height() + 1) });
    generators.push({ generate(target, measureContext, drawView, renderOptions, extras) { if (extras) return; const line = Math.max(1, drawView.scale(1)); if (overviewShown) { const outer = anchored(drawView, overviewSize); const border = options.borderColour || colours.lightgrey; const background = options.backColour || fallbackColour || colours.white; target.setLayer(LAYER.OVERLAYSSHADOW); target.rect(outer.x1, outer.y1, outer.x2, outer.y2, undefined, -1, background, true, '_overviewBorder1', -1); target.rect(outer.x1, outer.y1, outer.x2, outer.y2, border, line, background, false, '_overviewBorder2', -1); target.setLayer(LAYER.OVERVIEW); target.rect(outer.x1, outer.y1, outer.x2, outer.y2, border, line, background, false, null, -1); if (renderer) { fit(drawView); if (renderOptions.webgl) renderer.setOverviewView(overviewView); else { context.clearRect(0, 0, overviewSize, overviewSize); context.fillStyle = scaleAlpha(background, 1); context.fillRect(0, 0, overviewSize, overviewSize); renderOverview?.(target, context, overviewView, renderer.options(), imageManager); } bounds = boxInOverview(0); const ox = dragging ? dx : 0; const oy = dragging ? dy : 0; const id = dragging ? '_overviewBoxDragging' : '_overviewBox'; const x1 = drawView.scale(overviewWest ? bounds.x1 + ox : drawView.width() - overviewSize + bounds.x1 + ox); const y1 = drawView.scale(overviewNorth ? bounds.y1 + oy : drawView.height() - overviewSize + bounds.y1 + oy); const x2 = drawView.scale(overviewWest ? bounds.x2 + ox : drawView.width() - overviewSize + bounds.x2 + ox); const y2 = drawView.scale(overviewNorth ? bounds.y2 + oy : drawView.height() - overviewSize + bounds.y2 + oy); const boxColour = options.borderColour || defaultColour || colours.lightgrey; target.setLayer(LAYER.OVERVIEWSHADOW); target.rect(x1, y1, x2, y2, boxColour, Math.max(1, drawView.scale(2)), scaleAlpha(boxColour, 0.5), !dragging, id, -1); target.setLayer(LAYER.OVERVIEW); target.rect(x1, y1, x2, y2, boxColour, Math.max(1, drawView.scale(2)), scaleAlpha(boxColour, 0.5), !dragging, id, -1); } }
      const iconUrl = overviewShown ? openIcon : closedIcon; const icon = imageManager.get(iconUrl, false, true).im; if (options.icon) { const half = icon.width / 2; const rect = anchored(drawView, half); target.setLayer(LAYER.OVERVIEW); target.rect(rect.x1, rect.y1, rect.x2, rect.y2, theme === 'dark' ? colours.darkmodegrey : colours.lightgrey, line, theme === 'dark' ? colours.darkmodeblue : colours.white, true, '_overviewIconRect', -1); target.image(drawView.scale(overviewWest ? 0 : drawView.width() - half), drawView.scale(overviewNorth ? 0 : drawView.height() - half), drawView.scale(overviewWest ? half : drawView.width()), drawView.scale(overviewNorth ? half : drawView.height()), iconUrl, '_overviewIcon', -1, 'co', 0, true); imageManager.getControlColourImage(iconUrl); target.setLayer(LAYER.OVERVIEWSHADOW); const full = 2 * half; target.rect(drawView.scale(overviewWest ? -1 : drawView.width() - full), drawView.scale(overviewNorth ? -1 : drawView.height() - full), drawView.scale(overviewWest ? full : drawView.width() + 1), drawView.scale(overviewNorth ? full : drawView.height() + 1), undefined, -1, colours.white, true, '_overviewIcon', -1); } } });
  }

  function remove(message, foreground, shadow) {
    const size = 42 * deviceScale;
    generators.push({ generate(target, context, view) { target.setLayer(LAYER.OVERLAYS_REQUIRED); const width = measureText(context, message, size).width; const x = view.scale((view.width() - width) / 2); const y = view.scale((view.height() + size) / 2); target.text(x + 2, y + 2 - view.scale(size) / 2, message, shadow, view.scale(size), true, null, -1, undefined, false, width, false, false, x + 2, y + 2 - view.scale(size), x + 2 + width, y + 2); target.text(x, y - view.scale(size) / 2, message, foreground, view.scale(size), true, null, -1, undefined, false, width, false, false, x, y - view.scale(size), x + width, y); } });
  }
  function drawOverviewContent(context, view) { if (overviewShown && overviewCanvas) { const size = view.scale(overviewSize); context.drawImage(overviewCanvas, 0, 0, size, size, view.scale(overviewWest ? 0 : view.width() - overviewSize), view.scale(overviewNorth ? 0 : view.height() - overviewSize), size, size); } }

  function addBanding(options, fontFamily) {
    generators.push({ generate(target, context, view) {
      const resolved = resolveBands({ top: true }, options); if (!resolved?.bands) return;
      target.setLayer(LAYER.BANDS); let commonSize = Infinity;
      resolved.bands.forEach(band => { if (!band.t) return; const halfWidth = view.worldToViewDistance(band.w / 2); const family = band.ff || fontFamily; let size = (band.fs || bandFontSize) * deviceScale; const halfText = measureText(context, band.t, size, band.fb, family).width / 2; if (halfText + 0.75 * size > halfWidth) size = Math.floor(size * halfWidth / (halfText + 0.75 * size)); commonSize = Math.min(commonSize, size); });
      resolved.bands.forEach(band => { const centre = view.x(band.x); const left = view.x(band.x - band.w / 2); const right = view.x(band.x + band.w / 2); const top = view.scale(-1); const bottom = view.scale(view.height() + 1); const colour = band.c || '#f7f7f7'; target.rect(left, top, right, bottom, undefined, -1, colour, true, '', -1); if (!band.t || commonSize <= 3) return; target.setLayer(LAYER.BANDLABELS); const family = band.ff || fontFamily; const halfText = measureText(context, band.t, commonSize, band.fb, family).width / 2; const textColour = band.fc || colours.lightgrey; const scaled = view.scale(commonSize); const inset = (right - left) / 2 - halfText; if (resolved.top) { const baseline = 6 + scaled; target.rect(left, top, right, baseline + 3, undefined, -1, colour, true, '', -1); target.text(centre, baseline - scaled / 2, band.t, textColour, scaled, band.fb, '', -1, family, true, 2 * halfText, false, false, left + inset, top + 6, right + inset, baseline + 6); } if (resolved.bottom) { const baseline = view.height() - 3; const y = baseline - scaled - 6; target.rect(left, y, right, bottom, undefined, -1, colour, true, '', -1); target.text(centre, baseline - scaled / 2, band.t, textColour, scaled, band.fb, '', -1, family, true, 2 * halfText, false, false, left + inset, y + 6, right + inset, y + 6 + commonSize); } target.setLayer(LAYER.BANDS); });
    } });
  }

  return { addBanding, addLogo, addMapAttribution, addNavigation, addOverview, addTextWatermark,
    chooseDefaultDragger, createDragger, doclick, drawOverviewContent, generate, getCursor,
    getWatermarkSize, remove, reset, setup };
}
