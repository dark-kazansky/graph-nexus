/**
 * Saved chart state used while map mode is active.
 *
 * Artifact provenance (20184-20233): `yM` -> `createMapState`.
 * This factory is fully reconstructed.
 */

import { cloneDeep } from '../chart/coreUtils.js';

function hasGeoPosition(item) {
  const position = item.pos;
  return typeof position === 'object'
    && position !== null
    && !(position instanceof Date)
    && !Array.isArray(position)
    && position.lat !== null
    && position.lat !== undefined
    && position.lng !== null
    && position.lng !== undefined;
}

export function createMapState(chart) {
  let openComboIds;
  let savedPositions;
  let hiddenOnMap;

  function clearState() {
    hiddenOnMap = new Set();
    openComboIds = [];
    savedPositions = {};
  }

  function getHiddenOnMapIds() {
    return [...hiddenOnMap];
  }

  function recordNodeState(node) {
    delete savedPositions[node.id];
    hiddenOnMap.delete(node.id);

    if (hasGeoPosition(node)) {
      savedPositions[node.id] = { id: node.id, x: node.x || 0, y: node.y || 0 };
    } else if (!node.hi) {
      hiddenOnMap.add(node.id);
    }
  }

  function recordLinkState(link) {
    if (link.type !== 'link' || link.hi) return;
    const first = chart.getItem(link.id1);
    const second = chart.getItem(link.id2);
    if (!first || !second || !hasGeoPosition(first) || !hasGeoPosition(second)) {
      hiddenOnMap.add(link.id);
    }
  }

  function recordState() {
    clearState();
    chart.privateEach({ type: 'node', items: 'all' }, node => {
      if (node._combo?.open) openComboIds.push(node.id);
      if (!node.parentId) recordNodeState(node);
    });
    chart.privateEach({ type: 'link', items: 'toplevel' }, link => {
      if (!link.hi && (hiddenOnMap.has(link.id1) || hiddenOnMap.has(link.id2))) {
        hiddenOnMap.add(link.id);
      }
    });
  }

  function serialize() {
    return {
      hiddenOnMap: getHiddenOnMapIds(),
      openCombos: cloneDeep(openComboIds),
      positions: cloneDeep(savedPositions),
    };
  }

  function deserialize(state) {
    hiddenOnMap = new Set(state.hiddenOnMap);
    openComboIds = cloneDeep(state.openCombos) || [];
    savedPositions = cloneDeep(state.positions) || {};
  }

  clearState();
  return {
    anyOpenCombos: () => openComboIds && openComboIds.length > 0,
    clearState,
    getPositions: () => savedPositions,
    getOpenCombos: () => openComboIds,
    getHiddenOnMapIds,
    isHiddenOnMap: id => hiddenOnMap.has(id),
    setHiddenOnMap: id => hiddenOnMap.add(id),
    deserialize,
    serialize,
    recordLinkState,
    recordNodeState,
    recordState,
  };
}
