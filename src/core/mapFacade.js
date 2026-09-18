/**
 * Public/private map facade.
 *
 * Artifact provenance (20389-20511): `xM` -> `createMapFacade`.
 * PARTIAL: all orchestration is reconstructed, but the artifact's `toDataURL: v`
 * declaration is absent. The sole caller fixes its five-argument facade contract,
 * not the erased image-store construction, so export is an injected callback.
 */

import { applyCssGradient } from '../render/backgroundPaint.js';
import { callSync, cloneDeep, forEachValue, isFiniteNumber, mergeInto } from '../chart/coreUtils.js';
import { createLeafletMapController } from './leafletMapController.js';
import { createMapNavigation } from './mapNavigation.js';
import { createMapState } from './mapState.js';
import { renderMapToDataUri } from './mapTileCapture.js';

const DEFAULT_BACKGROUND_COLOUR = '#ddd';
const DEFAULT_OPTIONS = {
  animate: true,
  time: 800,
  tiles: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    minZoom: 0,
    maxZoom: 20,
  },
  transition: 'restore',
  padding: 5,
};

export function createMapFacade({
  chart,
  events,
  legacyEvents,
  leaflet = globalThis.L,
  controllerDependencies,
  createImageStore,
  exportMap,
}) {
  let warnAboutDefaultTiles = true;
  const options = cloneDeep(DEFAULT_OPTIONS);
  const navigation = createMapNavigation(chart, options, leaflet);
  const mapState = createMapState(chart);
  const controller = createLeafletMapController({
    chart, events, legacyEvents, navigation, mapState, options, leaflet,
    ...controllerDependencies,
  });
  const leafletLoaded = controller.isLeafletLoaded();

  function requireLeaflet(action) {
    if (leafletLoaded) return action;
    return () => { throw new Error('Leaflet was not found. Make sure you include leaflet.js and leaflet.css in your web page.'); };
  }
  function promiseAction(action) {
    return () => new Promise(resolve => {
      requireLeaflet(action)(resolve);
      if (warnAboutDefaultTiles) {
        warnAboutDefaultTiles = false;
        console.warn('Warning: No map tiles set so using the default OpenStreetMap provider. Configure a tile provider before production use.');
      }
    });
  }
  function setBackgroundColour(colour, gradient) {
    const container = controller.getMapContainer();
    if (colour) container.style.background = colour;
    else if (gradient) applyCssGradient(container, gradient.stops, 1);
    else container.style.background = DEFAULT_BACKGROUND_COLOUR;
  }
  function viewCoordinates(lat, lng) {
    const point = controller.getLeafletMap().latLngToContainerPoint([lat, lng]);
    return { x: point.x, y: point.y };
  }
  function mapCoordinates(x, y) {
    const point = controller.getLeafletMap().containerPointToLatLng([x, y]);
    return { lat: point.lat, lng: point.lng };
  }
  function mapOptions(nextOptions) {
    if (!nextOptions) return cloneDeep(options);
    return new Promise(resolve => {
      forEachValue(nextOptions, (value, key) => {
        if ((key === 'padding' || key === 'time') && !isFiniteNumber(value)) return;
        options[key] = value;
      });
      if ('tiles' in nextOptions) {
        warnAboutDefaultTiles = false;
        controller.changeTilesLayer(resolve);
      } else callSync(resolve);
    });
  }
  function serialize() {
    if (!leafletLoaded) return null;
    const map = controller.getLeafletMap();
    const state = { show: controller.isShown() };
    if (state.show) {
      const center = map.getCenter();
      Object.assign(state, { lat: center.lat, lng: center.lng, zoom: map.getZoom(), bounds: map.getBounds().toBBoxString() });
      const saved = mapState.serialize();
      Object.assign(state, { hiddenOnMap: saved.hiddenOnMap, openCombos: saved.openCombos, restoreXY: saved.positions });
    }
    return state;
  }
  function loadUp(state, callback) {
    if (!leafletLoaded) return callSync(callback);
    const saved = state || {};
    if (!saved.show) return controller.isShown() ? controller.restoreNetworkMode(callback) : callSync(callback);
    mapState.deserialize({ hiddenOnMap: saved.hiddenOnMap, openCombos: saved.openCombos, positions: saved.restoreXY });
    if (controller.isShown()) {
      navigation.centerView(saved);
      controller.updateNodePositions(callback);
    } else controller.restoreMapMode(saved, callback);
  }
  function preSetItem(item) {
    if (item.type !== 'node') return;
    mapState.recordNodeState(item);
    const position = item.pos;
    const isGeo = position && typeof position === 'object' && !Array.isArray(position)
      && position.lat != null && position.lng != null;
    if (isGeo) Object.assign(item, controller.latLngToWorldCoordinates(item));
    else if (!item.hi) item.hi = true;
  }
  function preMergeNode(item) {
    let merged = item;
    const existing = chart.getItem(item.id);
    if (existing) {
      const restored = {};
      if (mapState.isHiddenOnMap(item.id)) restored.hi = false;
      else if ('hi' in existing) restored.hi = existing.hi;
      const position = mapState.getPositions()[item.id];
      if (position) Object.assign(restored, { x: position.x, y: position.y });
      if (existing.pos) restored.pos = existing.pos;
      merged = mergeInto(restored, item);
    }
    preSetItem(merged);
    return merged;
  }
  function preMerge(items) {
    return items.map(item => {
      const merged = item.type === 'node' ? preMergeNode(item) : item;
      if (merged.type === 'link') mapState.recordLinkState(merged);
      return merged;
    });
  }
  function toDataURL(...args) {
    if (typeof exportMap === 'function') return exportMap(controller.getLeafletMap(), ...args);
    if (typeof createImageStore === 'function') {
      return renderMapToDataUri(controller.getLeafletMap(), ...args, createImageStore);
    }
    throw new Error('Map export requires an injected exportMap callback or createImageStore dependency; xM.toDataURL was erased in artifact lines 20389-20511.');
  }

  return {
    api: {
      show: promiseAction(controller.showMap), hide: promiseAction(controller.hideMap),
      viewCoordinates: requireLeaflet(viewCoordinates), mapCoordinates: requireLeaflet(mapCoordinates),
      isShown: () => controller && controller.isShown(), leafletMap: controller.getLeafletMap,
      options: requireLeaflet(mapOptions),
    },
    internalUse: {
      convertPos: controller.convertPos, enableDragging: controller.enableDragging,
      getDefaultBackgroundColour: () => DEFAULT_BACKGROUND_COLOUR,
      getMapContainer: controller.getMapContainer, getMaxZoom: navigation.getMaxZoom,
      getMinZoom: navigation.getMinZoom, getZoom: navigation.getZoom,
      isMapLoaded: controller.isMapLoaded, isTransitioning: controller.isTransitioning,
      loadUp, lock: controller.lockEvents, pan: navigation.pan, panBy: navigation.panBy,
      preMerge, preMergeNode, preSetItem, serialize, setBackgroundColour,
      setDependencies: controller.setDependencies, setHandMode: controller.setHandMode,
      setSize: controller.setSize, setView: controller.setView, setZoom: navigation.setZoom,
      toDataURL, zoom: navigation.zoom,
    },
  };
}
