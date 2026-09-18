/**
 * Leaflet-backed map navigation.
 *
 * Artifact provenance (20234-20388): `bM` -> `createMapNavigation`.
 * This factory is fully reconstructed. The artifact's lost `g`, `p`, and `r` getter
 * declarations are recovered from the map instance held by the factory.
 */

import { callSync, isFiniteNumber } from '../chart/coreUtils.js';
import { onceEvent } from '../core/onceEvent.js';

function hasGeoPosition(item) {
  const position = item?.pos;
  return typeof position === 'object' && position !== null
    && !(position instanceof Date) && !Array.isArray(position)
    && position.lat !== null && position.lat !== undefined
    && position.lng !== null && position.lng !== undefined;
}

export function createMapNavigation(chart, options, leaflet = globalThis.L) {
  let map = null;

  function setLeafletMap(nextMap) { map = nextMap; }
  function onMoveEnd(callback) {
    if (typeof callback === 'function') onceEvent(map, 'moveend', callback);
  }
  function setZoom(zoom, animate, _unused, callback) {
    onMoveEnd(callback);
    map.setZoom(zoom, { animate });
  }
  function boundsFromLatLngs(points) {
    if (!points.length) return undefined;
    let bounds = leaflet.latLngBounds(points);
    const north = bounds.getNorth();
    const south = bounds.getSouth();
    const west = bounds.getWest();
    const east = bounds.getEast();
    if (north === south && west === east) {
      bounds = leaflet.latLngBounds([[north - 0.01, west - 0.01], [north + 0.01, east + 0.01]]);
    }
    return bounds;
  }
  function centerNeedsChange(center, zoom) {
    if (map.getZoom() !== zoom) return true;
    const limited = map._limitCenter(center, zoom, map.options.maxBounds);
    const offset = map._getCenterOffset(limited).floor();
    return !!(offset.x || offset.y);
  }
  function boundsNeedChange(bounds) {
    const padding = leaflet.point([2 * (options.padding || 0), 2 * (options.padding || 0)]);
    const zoom = map.getBoundsZoom(bounds, false, padding);
    if (map.getZoom() !== zoom) return true;
    const southWest = map.project(bounds.getSouthWest(), zoom);
    const northEast = map.project(bounds.getNorthEast(), zoom);
    return centerNeedsChange(map.unproject(southWest.add(northEast).divideBy(2), zoom), zoom);
  }
  function fitMapToBounds(points, animate, callback) {
    const bounds = boundsFromLatLngs(points || map.getZoom());
    if (bounds) {
      if (map.getZoom() === undefined || boundsNeedChange(bounds)) {
        onMoveEnd(callback);
        map.fitBounds(bounds, { animate: !!animate, padding: [options.padding || 0, options.padding || 0] });
      } else callSync(callback);
      return;
    }
    const center = leaflet.latLng(0, 0);
    if (centerNeedsChange(center, 2)) {
      onMoveEnd(callback);
      map.setView(center, 2, { animate: !!animate });
    } else callSync(callback);
  }
  function fitChartBounds(bounds, animate, callback) {
    const first = chart.viewCoordinates(bounds.x1, bounds.y1);
    const second = chart.viewCoordinates(bounds.x2, bounds.y2);
    fitMapToBounds([
      map.containerPointToLatLng([first.x, first.y]),
      map.containerPointToLatLng([second.x, second.y]),
    ], !!animate, callback);
  }
  function geoPoints(items) {
    return items.filter(item => hasGeoPosition(item) && !item.hi)
      .map(item => leaflet.latLng(item.pos.lat, item.pos.lng));
  }
  function fitItems(items, animate, callback) {
    const points = geoPoints(items);
    points.length ? fitMapToBounds(points, !!animate, callback) : callSync(callback);
  }
  function zoom(command, animate, duration, items, extents, callback) {
    const animation = { animate: !!animate, duration: isFiniteNumber(duration) ? duration / 1000 : 0.25 };
    if (command === 'in' || command === 'out') {
      onMoveEnd(callback);
      const step = Math.min(1, (map.getMaxZoom() - map.getMinZoom()) / 10);
      map[command === 'in' ? 'zoomIn' : 'zoomOut'](step, animation);
    } else if (command === 'fitToExtents') fitChartBounds(extents, animate, callback);
    else if (command === 'fit' || command === 'fitToModel') {
      items ? fitItems(items, animate, callback) : fitMapToBounds(map.getZoom(), !!animate, callback);
    } else if (command === 'height' || command === 'fitModelHeight') {
      const candidates = [];
      const collect = item => { if (hasGeoPosition(item) && !item.hi) candidates.push(item); };
      items ? items.filter(item => item.type === 'node').forEach(collect)
        : chart.privateEach({ type: 'node', items: 'toplevel' }, collect);
      if (candidates.length) {
        const north = candidates.reduce((best, item) => item.pos.lat > best.pos.lat ? item : best);
        const south = candidates.reduce((best, item) => item.pos.lat < best.pos.lat ? item : best);
        fitMapToBounds([[north.pos.lat, north.pos.lng], [south.pos.lat, south.pos.lng]], !!animate, callback);
      } else callSync(callback);
    }
    return map.getZoom() / map.getMaxZoom();
  }
  function pan(direction, animate, duration, callback) {
    const animation = { animate: !!animate, duration: isFiniteNumber(duration) ? duration / 1000 : 0.25 };
    onMoveEnd(callback);
    if (direction === 'selection') {
      const selected = chart.getItem(chart.selection());
      const points = geoPoints(selected);
      if (selected.length) map.panInsideBounds(boundsFromLatLngs(points), animation);
      return;
    }
    const offsets = { up: [0, -100], down: [0, 100], left: [-100, 0], right: [100, 0] };
    if (offsets[direction]) map.panBy(offsets[direction], animation);
  }

  return {
    fitMapToBounds,
    getMaxZoom: () => map.getMaxZoom(),
    getMinZoom: () => map.getMinZoom(),
    getZoom: () => map.getZoom(),
    pan,
    panBy: (offset, eventOptions) => map.panBy(offset, eventOptions),
    setLeafletMap,
    centerView: view => map.setView([view.lat, view.lng], view.zoom, { reset: true }),
    setZoom,
    zoom,
  };
}
