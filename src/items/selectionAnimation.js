/**
 * Selection, hover, and item-property animation state.
 *
 * Artifact provenance (21329-21462): `HM` -> `createSelectionAnimation`.
 *
 * Complete port of artifact `HM` (`test.js` 21329–21462). The artifact's
 * selection loops shadowed `isItemShown` and `hasProp`; its three damaged
 * signature-16 calls are restored as `redrawAllItemsInCombo(id)`. The fourth
 * damaged call is restored as the otherwise-dead first-frame endpoint capture.
 *
 * Scheduling deliberately remains outside this module. `animateProperties`
 * returns the step function expected by `createAnimation`, allowing a later KM
 * binding without coupling this state holder to the animation queue or renderer.
 */

import { defaultEase, linearEase } from '../core/bezierEasing.js';
import {
  cloneDeep,
  forEachValue,
  idWithoutSuffix,
  mergeInto,
  setsEqual,
  toArray,
} from '../chart/coreUtils.js';
import { PROPERTY_INTERPOLATORS, interpolateStyleValue, prepareAnimationColours } from '../core/styleAnimation.js';
import { defaultForProperty } from '../core/styleProperties.js';

/**
 * @param {object} dependencies
 * @param {{isItemShown: Function, hasProp: Function, setDirty: Function,
 *   redrawAllItemsInCombo: Function, getByID: Function}} dependencies.model
 * @param {(id: string, selected: boolean, hovered: boolean) => void} dependencies.updateWidgetState
 * @param {{fire: Function, privateFire: Function}} dependencies.events
 * @param {{trigger: Function}} dependencies.legacyEvents
 */
export function createSelectionAnimation({ model, updateWidgetState, events, legacyEvents }) {
  const {
    isItemShown,
    hasProp,
    setDirty,
    redrawAllItemsInCombo,
    getByID,
  } = model;

  const selectedIds = new Set();
  let hoveredId = null;

  function refreshItem(id) {
    updateWidgetState(id, selectedIds.has(id), id === hoveredId);
    setDirty(id);
  }

  function refreshWidgets(ids) {
    ids.forEach(refreshItem);
  }

  function add(ids, suppressEvents = false) {
    const candidates = toArray(ids)
      .map(idWithoutSuffix)
      .filter(id => id && !selectedIds.has(id));
    let changed = false;

    for (const id of candidates) {
      if (isItemShown(id) && !hasProp(id, 'gh')) {
        changed = true;
        redrawAllItemsInCombo(id);
        selectedIds.add(id);
        refreshItem(id);
      }
    }

    if (!suppressEvents) {
      legacyEvents.trigger('selectionchange');
      if (changed) events.fire('selection-change');
    }
  }

  function remove(id, suppressEvents = false) {
    const canonicalId = idWithoutSuffix(id);
    if (!selectedIds.delete(canonicalId)) return false;

    redrawAllItemsInCombo(canonicalId);
    refreshItem(canonicalId);
    if (!suppressEvents) {
      legacyEvents.trigger('selectionchange');
      events.fire('selection-change');
    }
    return true;
  }

  function clear(suppressEvents = false) {
    const previousSize = selectedIds.size;
    const removedIds = [...selectedIds];
    selectedIds.clear();

    removedIds.forEach(id => {
      refreshItem(id);
      redrawAllItemsInCombo(id);
    });

    if (!suppressEvents) {
      legacyEvents.trigger('selectionchange');
      if (previousSize > 0) events.fire('selection-change');
    }
  }

  function get() {
    return [...selectedIds];
  }

  function set(ids) {
    clear(true);
    add(ids, true);
    events.privateFire('redraw', 2);
    return get();
  }

  function toggle(id) {
    selectedIds.has(id) ? remove(id) : add(id);
  }

  function setHovered(id, redraw = false) {
    if (hoveredId === id) return;
    const previousId = hoveredId;
    hoveredId = id;
    if (redraw) {
      if (previousId) refreshItem(previousId);
      if (hoveredId) refreshItem(hoveredId);
    }
  }

  function snapshotStartValues(properties, item) {
    const snapshot = {};
    forEachValue(properties, (unusedValue, property) => {
      if (property === 'id') return;
      if (property === 'oc' && item.oc) {
        snapshot[property] = mergeInto(
          cloneDeep(defaultForProperty(property, properties)),
          cloneDeep(item[property])
        );
      } else {
        snapshot[property] = cloneDeep(item[property] || defaultForProperty(property, properties));
      }
    });
    return snapshot;
  }

  /**
   * Builds an animation step with signature `(elapsed, isFirstFrame) => boolean`.
   * `applyUpdates` receives `(updates, rebuildHint, rawProgress)`.
   */
  function animateProperties(properties, targets, options, applyUpdates, rebuildHint) {
    const interpolators = Object.keys(properties).map(property => ({
      property,
      interpolate: PROPERTY_INTERPOLATORS[property] || interpolateStyleValue,
    }));

    const fillTargetDefaults = target => {
      forEachValue(target, (value, property) => {
        if (value === undefined) target[property] = defaultForProperty(property);
      });
    };

    const startValues = [];
    const endValues = [];
    const captureAnimationEndpoints = targetItems => {
      targetItems.forEach(target => {
        const item = getByID(target.id);
        if (!item) return;
        fillTargetDefaults(target);
        endValues.push(target);
        startValues.push(snapshotStartValues(target, item));
      });
    };

    const duration = options.time;
    const ease = options.easing === 'cubic' ? defaultEase : linearEase;
    let remaining = duration;

    return (elapsed, isFirstFrame) => {
      if (isFirstFrame) {
        captureAnimationEndpoints(targets);
        prepareAnimationColours(startValues, endValues);
      } else {
        remaining -= elapsed;
      }

      const rawProgress = duration > 0 ? (duration - remaining) / duration : 1;
      const progress = duration !== 0
        ? ease(Math.max(0, Math.min(1, rawProgress)))
        : 1;
      const updates = [];

      for (let index = 0; index < endValues.length; index += 1) {
        const end = endValues[index];
        const start = startValues[index];
        const update = { id: end.id };
        if (isFirstFrame) update._noHalos = false;

        for (const descriptor of interpolators) {
          const { property, interpolate } = descriptor;
          if (end[property] !== undefined) {
            update[property] = interpolate(start[property], end[property], progress);
          }
        }
        updates.push(update);
      }

      applyUpdates(updates, rebuildHint, rawProgress);
      return rawProgress < 1;
    };
  }

  return {
    selection: {
      add,
      remove,
      toggle,
      clear,
      set,
      get,
      getAsSet: () => new Set(selectedIds),
      has: id => selectedIds.has(idWithoutSuffix(id)),
      isEmpty: () => selectedIds.size === 0,
      hasChanged: ids => !setsEqual(ids, selectedIds),
    },
    setHovered,
    refreshWidgets,
    animateProperties,
  };
}
