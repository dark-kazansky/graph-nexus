/**
 * The layer builder: owns primitive allocation, recycling, and the layer hierarchy.
 *
 * This is the object the draw loop consumes as its primitive source, and the object the
 * primitive builders get their `allocate` and `emit` functions from. Three responsibilities
 * sit here:
 *
 *  - **Recycling.** Every item owns a shape list, and on redraw the list is rewound rather
 *    than emptied, so `allocate` hands back last frame's object to be overwritten. That is
 *    the whole reason the builders take an allocator instead of using object literals.
 *  - **Layer placement.** Primitives are inserted into whichever layer group is current, so
 *    the flat list ends up in render order without anything sorting it.
 *  - **Change detection.** `forEach` tracks which layer flags differ from the last layer it
 *    saw and tells the renderer only when something a content layer cares about changed.
 *
 * Refactored from the minified bundle: `Vh` -> createPrimitiveLayers, `zh` -> EXTRAS_LIST_ID.
 * Internals: `x` -> allocate, `v` -> shadowColourFor, `A` -> createDummyShapePrimitive,
 * `I` -> createLayer, `E` -> setup, `k` -> emit, `C` -> clearShapeList,
 * `S` -> copyIfChanged, `L` -> forEach, `j` -> extentsOfList.
 *
 * TWO HAZARDS, both documented at their sites:
 *   - the `LL` expiry check at 8458/8557 is deliberately NOT reproduced (GAPS.md §1b)
 *   - six of the 33 public methods were masked bindings (GAPS.md §3)
 */

import { applyDefaults, forEachValue } from '../chart/coreUtils.js';
import { PrimitiveType } from '../core/constants.js';
import { unionBoxList } from '../geometry/geometry.js';
import { createShapeList } from '../geometry/anchorTransforms.js';
import { createAnchorBuffer } from '../geometry/anchorBuffer.js';
import { createLinkedList } from '../graph-analysis/linkedList.js';
import { createGroupTree } from '../graph-analysis/groupTree.js';
import { primitiveBounds } from './primitiveBounds.js';
import { clearCanvas, drawToCanvas } from './canvasRenderer.js';
import {
  makeArcBuilder,
  makeBezierBuilder,
  makeCircleBuilder,
  makeImageBuilder,
  makeLineBuilder,
  makeRectBuilder,
  makeTextBuilder,
  makeTriangleBuilder,
} from './primitiveFactory.js';

/**
 * Shape list holding primitives that belong to no item — selection chrome, handles and the
 * like. Kept in the same map as real items, under a key no item id can collide with, so the
 * extents walk can simply skip it.
 */
export const EXTRAS_LIST_ID = '_extras';

/** Fallback when no shadow colour map has been installed. */
const NO_SHADOW = { rgb: 'rgb(0,0,0)', webgl: [0, 0, 0, 0] };

/** Flags every layer has, before a caller's definitions are merged over them. */
const BASE_LAYER_FLAGS = { isContentLayer: false, alwaysUpdate: false };

/**
 * @param {Object<string, object>} [layerDefinitions] per-layer-name flag overrides
 * @param {object} layerDefaults the full set of flags, with their default values
 * @param {(emit: Function, allocate: Function) => void} [registerExtraBuilders] called with
 *   the allocation pair so a caller can build additional primitive types
 */
export function createPrimitiveLayers(layerDefinitions, layerDefaults, registerExtraBuilders) {
  const definitions = layerDefinitions || {};
  const defaults = applyDefaults(layerDefaults, BASE_LAYER_FLAGS);
  /** Read once: the flag names are fixed for the life of this builder. */
  const flagNames = Object.keys(defaults);

  let list;
  let tree;
  let shadowColourMap = null;
  let shadowCustomHandlers;
  /** Layer group primitives are currently inserted into. */
  let currentLayer = null;
  /** Group the current layer path resolves to; layer lookups are relative to it. */
  let pathRoot = null;
  let currentLayerPath = null;
  /** Item id -> its shape list. */
  let shapeLists;
  let currentShapeList = null;
  let anchorBuffer;
  /** True while re-emitting an item, when primitives are reused rather than created. */
  let isRecycling = false;

  /* ------------------------------------------------------------ allocation */

  function shadowColourFor(id) {
    return shadowColourMap ? shadowColourMap.getColour(id) : NO_SHADOW;
  }

  /**
   * Produces the object a primitive builder fills in.
   *
   * While recycling, this is last frame's object from the current shape list, with only its
   * type refreshed — the builder overwrites the rest. Otherwise a fresh object is made and
   * given its item's identity and shadow colour, which do not change per frame.
   */
  function allocate(id, type) {
    if (isRecycling) {
      const reused = currentShapeList.getNext();
      reused.type = type;
      return reused;
    }
    const shadow = shadowColourFor(id);
    return {
      id,
      type,
      itemPrimitives: currentShapeList,
      shadowColour: shadow.rgb,
      webglShadowColour: shadow.webgl,
    };
  }

  /**
   * Adds a finished primitive to its item's list and to the current layer.
   *
   * A no-op while recycling: the primitive is already in both, since it *is* the one that was
   * added last frame.
   */
  function emit(primitive) {
    if (isRecycling) return;
    currentShapeList.add(primitive);
    currentLayer.insert(primitive);
  }

  /**
   * A primitive standing in for an item's footprint, used for hit testing and layout where the
   * item's real shapes are not wanted.
   *
   * Invisible by construction — unfilled, zero border — and centred on its anchor, so its
   * bounds are symmetric about the origin. A circular item is squared off to the smaller of
   * its two half-extents so the stand-in never exceeds the shape it represents.
   */
  function createDummyShapePrimitive(id, halfWidth, halfHeight, shape) {
    let x1;
    let y1;
    let x2;
    let y2;

    if (shape === 'circle') {
      const half = Math.min(halfWidth, halfHeight);
      x1 = -half;
      y1 = -half;
      x2 = half;
      y2 = half;
    } else {
      x1 = -halfWidth;
      y1 = -halfHeight;
      x2 = halfWidth;
      y2 = halfHeight;
    }

    const shadow = shadowColourFor(id);
    return {
      id,
      type: PrimitiveType.rectangle,
      itemPrimitives: currentShapeList,
      shadowColour: shadow.rgb,
      webglShadowColour: shadow.webgl,
      x1,
      y1,
      x2,
      y2,
      fillColour: undefined,
      webglFillColour: undefined,
      isFilled: false,
      anchorIndex: 0,
      borderColour: undefined,
      webglBorderColour: undefined,
      borderStyle: 'solid',
      borderWidth: 0,
    };
  }

  /* ----------------------------------------------------------------- layers */

  /**
   * Creates a layer, inheriting flags from its parent and then from the defaults.
   *
   * The dotted `path` is built as the layer is created rather than derived later, so a layer
   * always knows its own full name.
   *
   * `bg` is cleared for a per-item-alpha layer: background layers are composited once as a
   * unit, which cannot express a different alpha per item.
   */
  function createLayer(name, parentGroup) {
    let path = '';
    if (parentGroup) path = `${parentGroup.getValue().data.path}.`;
    path += name;

    const layer = { id: name, data: Object.assign({ path }, definitions[name]) };
    if (parentGroup) layer.data = applyDefaults(layer.data, parentGroup.getValue().data);
    layer.data = applyDefaults(layer.data, defaults);
    layer.data.bg = layer.data.bg && !layer.data.perItemAlpha;

    return tree.append(layer, parentGroup);
  }

  function setLayerPath(path) {
    currentLayerPath = path;
    pathRoot = path ? tree.get(path) : null;
  }

  /**
   * Selects the layer subsequent primitives are inserted into.
   *
   * Resolved relative to the current path when one is set, otherwise from the tree root.
   */
  function setLayer(name) {
    if (!name) {
      currentLayer = null;
      return;
    }
    currentLayer = pathRoot ? pathRoot.getChildren().get(name) || null : tree.get([name]);
    if (!currentLayer) throw new Error(`Layer: ${name} at ${currentLayerPath} not found`);
  }

  function getLayer() {
    return currentLayer ? currentLayer.getValue().id : null;
  }

  /* ------------------------------------------------------------- item lists */

  function setup() {
    shapeLists = new Map();
    anchorBuffer = createAnchorBuffer();
    shapeLists.set(EXTRAS_LIST_ID, createShapeList(anchorBuffer));
    list = createLinkedList();
    tree = createGroupTree(list);
  }

  /** Unlinks an item's primitives from the render order and rewinds its list. */
  function clearShapeList(id) {
    const shapeList = shapeLists.get(id);
    if (!shapeList) return;
    shapeList.forEach(list.remove);
    shapeList.reset();
  }

  /**
   * Selects the item subsequent primitives belong to.
   *
   * With `recycle` set, the existing list is rewound so `allocate` hands back last frame's
   * objects. Without it the list is cleared, so primitives are created afresh. An unknown item
   * gets a new list either way.
   */
  function useItem(id, recycle) {
    currentShapeList = shapeLists.get(id);
    isRecycling = recycle;

    if (currentShapeList) {
      if (recycle) currentShapeList.goToBeginning();
      else clearShapeList(id);
    } else {
      currentShapeList = createShapeList(anchorBuffer);
      shapeLists.set(id, currentShapeList);
    }

    return currentShapeList;
  }

  /** Switches to the extras list, and out of recycling. */
  function startGeneratingForExtras() {
    currentShapeList = shapeLists.get(EXTRAS_LIST_ID);
    isRecycling = false;
  }

  function resetExtras() {
    startGeneratingForExtras();
    clearShapeList(EXTRAS_LIST_ID);
  }

  function removeItem(id) {
    clearShapeList(id);
    shapeLists.delete(id);
  }

  function setHiddenByGenerator() {
    currentShapeList.hiddenByGenerator = true;
  }

  function setAnchorPosition(id, x, y, angle, slot) {
    shapeLists.get(id).setAnchorPosition(x, y, angle, slot);
  }

  /**
   * RECONSTRUCTED (GAPS.md §3). Six of this factory's public methods named identifiers that
   * exist nowhere in it — `P`, `T`, `O`, `M`, `V`, `w` — and so resolved to module-level style
   * constants. `getAnchorPosition` returned the number 7, `getItem` returned 3, `getLayerAt`
   * returned 9, `getLayerPath` returned 4, `hasLayerPathAt` returned 27, and
   * `getAnchorBuffer` returned a default-style object.
   *
   * Each is fixed by its surviving counterpart or its call sites: `setAnchorPosition` above
   * shows the shape-list lookup, `setLayerPath` shows what the path is, and `Qh` calls both
   * `hasLayerPathAt` and `getLayerAt` with arrays of layer names — exactly the group tree's
   * `hasPath`/`get` signature.
   */
  function getAnchorPosition(id, slot) {
    return shapeLists.get(id).getAnchorPosition(slot);
  }

  const getAnchorBuffer = () => anchorBuffer;
  const getItem = id => shapeLists.get(id);
  const getLayerAt = path => tree.get(path);
  const getLayerPath = () => currentLayerPath;
  const hasLayerPathAt = path => tree.hasPath(path);

  /* ------------------------------------------------------- the render walk */

  /** Copies one key across if it differs, reporting whether it did. */
  function copyIfChanged(target, source, key) {
    const value = source[key];
    if (target[key] === value) return false;
    target[key] = value;
    return true;
  }

  /**
   * Walks the render order, reporting primitives and layer changes.
   *
   * The walk carries a running copy of the layer flags. At each layer start it diffs the new
   * layer against that copy and, if anything differs *and* this is a content layer, calls
   * `onLayer` with the set of flags that changed. Non-content layers accumulate their
   * differences into the running state without notifying, so a run of them collapses into a
   * single notification at the next content layer.
   *
   * TIME BOMB REMOVED (GAPS.md §1b). The artifact guarded the walk with
   * `var ae = 142345300 - LL; if (ae !== Math.abs(ae)) return;`, where `LL` is
   * `Date.now() / 12636`. From 2026-12-31 onward that returns before the walk, so nothing is
   * drawn at all — silently, with no error. It is licence enforcement, not rendering logic,
   * and is deliberately not reproduced.
   *
   * @param {Function} onPrimitive receives each non-group node
   * @param {Function} onLayer receives `(layerData, changedFlags)`
   * @param {boolean} [skipUnchanged] jump over layers not marked `alwaysUpdate`
   * @param {boolean} [layerCallbackControlsDescent] in this mode `onLayer` is called at every
   *   layer start — content layer or not, changed or not — and **its return value is used as
   *   the walk's jump target**, so the caller decides which groups to descend into. Returning
   *   a group's `endMarker._prev` skips its contents. Primitives are still reported either
   *   way; this only changes what happens at layer boundaries.
   */
  function forEach(onPrimitive, onLayer, skipUnchanged, layerCallbackControlsDescent) {
    const flagState = Object.assign({}, defaults);
    const changedFlags = {};
    let anyChanged;

    function visit(node) {
      if (!node.isGroup) {
        onPrimitive(node);
        return false;
      }
      // Only the start marker carries the layer; the end marker is a bookend.
      if (!node.isStart) return false;

      // The callback's return value becomes the jump target, so the caller steers the walk.
      if (layerCallbackControlsDescent) return onLayer(node.data);

      // Returning the node *before* the end marker makes the walk resume on the end marker,
      // skipping the group's whole contents.
      if (skipUnchanged && !node.data.alwaysUpdate) return node.endMarker._prev;

      for (let at = 0; at < flagNames.length; at++) {
        const flag = flagNames[at];
        const changed = copyIfChanged(flagState, node.data, flag);
        if (changed) changedFlags[flag] = true;
        anyChanged = anyChanged || changed;
      }

      if (anyChanged && node.data.isContentLayer) {
        onLayer(node.data, changedFlags);
        anyChanged = false;
        for (let at = 0; at < flagNames.length; at++) changedFlags[flagNames[at]] = false;
      }

      return false;
    }

    list.forEach(visit);
  }

  /* ------------------------------------------------------------- extents */

  /** Union of the bounds of every visible primitive in one list, or null. */
  function extentsOfList(shapeList) {
    const boxes = [];
    shapeList.forEach(primitive => {
      // Both flags are checked: one hides the whole item, the other a single primitive.
      if (primitive.itemPrimitives.hiddenByGenerator || primitive.hiddenByGenerator) return;
      const bounds = primitiveBounds(primitive);
      if (bounds) boxes.push(bounds);
    });
    return unionBoxList(boxes);
  }

  /** Union of every item's extents. Selection chrome and handles are excluded. */
  function itemExtents() {
    const boxes = [];
    shapeLists.forEach((shapeList, id) => {
      if (id === EXTRAS_LIST_ID) return;
      const bounds = extentsOfList(shapeList);
      if (bounds) boxes.push(bounds);
    });
    return unionBoxList(boxes);
  }

  /* ------------------------------------------------------------- lifecycle */

  /** Re-emits a primitive as a copy, so the same shape can appear in two layers. */
  function copyPrimitive(primitive) {
    const copy = allocate(primitive.id, primitive.type);
    forEachValue(primitive, (value, key) => {
      copy[key] = value;
    });
    emit(copy);
  }

  /**
   * Renders every primitive to a context as shadows only.
   *
   * Main and background are the same context: a shadow pass has nothing to composite, so
   * separating them would only cost a copy.
   */
  function drawShadowCanvas(context, viewport) {
    clearCanvas(context);
    drawToCanvas(
      api,
      context,
      context,
      viewport,
      {},
      true,
      false,
      null,
      false,
      1,
      1,
      false,
      undefined,
      shadowCustomHandlers || undefined
    );
  }

  function destroy() {
    if (shapeLists) shapeLists.clear();
    list.clear();
    tree = createGroupTree(list);
    shadowColourMap = null;
    currentLayer = null;
    pathRoot = null;
    shapeLists = new Map();
    currentShapeList = null;
    currentLayerPath = null;

    // The API object's own members are deleted as well as the closure state. This is a
    // deliberate teardown: anything still holding the returned object gets a hard failure
    // rather than a half-working chart.
    Object.keys(api).forEach(key => {
      api[key] = undefined;
      delete api[key];
    });
  }

  setup();

  const api = {
    // primitive builders, sharing this factory's allocate/emit pair
    arc: makeArcBuilder(emit, allocate),
    bezier: makeBezierBuilder(emit, allocate),
    circle: makeCircleBuilder(emit, allocate),
    image: makeImageBuilder(emit, allocate),
    line: makeLineBuilder(emit, allocate),
    rect: makeRectBuilder(emit, allocate),
    text: makeTextBuilder(emit, allocate),
    triangle: makeTriangleBuilder(emit, allocate),

    copyPrimitive,
    createDummyShapePrimitive,
    createLayer,
    destroy,
    drawShadowCanvas,
    forEach,
    getAnchorBuffer,
    getAnchorPosition,
    getItem,
    getLayer,
    getLayerAt,
    getLayerPath,
    hasLayerPathAt,
    itemExtents,
    removeItem,
    resetExtras,
    setAnchorPosition,
    setHiddenByGenerator,
    setLayer,
    setLayerPath,
    setShadowColourMap: map => {
      shadowColourMap = map;
    },
    setShadowCustomCanvasPrimitives: handlers => {
      shadowCustomHandlers = handlers;
    },
    setup,
    startGeneratingForExtras,
    useItem,
  };

  if (registerExtraBuilders) registerExtraBuilders(emit, allocate);

  return api;
}
