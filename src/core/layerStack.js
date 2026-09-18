/**
 * The chart's layer stack: the named layers, their flags, and the builder that assembles
 * them in render order.
 *
 * Layer order *is* z-order — the flat list is walked front to back — so the sequence the
 * layers are created in below is the drawing order, and that is the whole specification.
 *
 * The recurring structure is a **segment**: a `BG` group and an `FG` group, each containing
 * the same set of content layers. Anything that can hold graph content gets one, so content
 * can sit behind or in front of its container without reordering anything.
 *
 * Refactored from the minified bundle:
 *   Nh -> LAYER, Uh -> SELECTION_BORDER_FOR, jh -> LAYER_FLAGS, Kh -> SEGMENT_CONTENT_LAYERS,
 *   Hh -> ALL_LAYER_FLAGS, Xh/Wh -> SHADOW_ONLY/SHADOW_NONE, Qh -> createLayerStack.
 * Internals: `s` -> createItemLayersAt, `a` -> createComboSegment, `l` -> removeAllItems,
 *   `c` -> startGeneratingFor, `f` -> setNodeAnchorPosition.
 */

import { createPrimitiveLayers } from '../render/primitiveLayers.js';

/** A layer drawn only in the shadow pass. */
const SHADOW_ONLY = 1;
/** A layer that casts no shadow. */
const SHADOW_NONE = -1;

/** Prefix marking a combo's own layer, as opposed to a fixed chart layer. */
const COMBO_LAYER_PREFIX = 'COMBO_';

/** Every layer name, used as both key and value so a typo fails loudly. */
export const LAYER = Object.freeze({
  MAIN: 'MAIN',
  BG: 'BG',
  FG: 'FG',
  COMBOS: 'COMBOS',
  REVEALED: 'REVEALED',
  TRANSIENT: 'TRANSIENT',
  OVERVIEW_IMAGE: 'OVERVIEW_IMAGE',
  COMBO_CONTAINER: 'COMBO_CONTAINER',
  TIMEBAR: 'TIMEBAR',
  BANDS: 'BANDS',
  UNDERLAYS: 'UNDERLAYS',
  SHAPES_SEL_BORDER: 'SHAPES_SEL_BORDER',
  SHAPES: 'SHAPES',
  HALOS: 'HALOS',
  HANDLES: 'HANDLES',
  NODES_SEL_BORDER: 'NODES_SEL_BORDER',
  LINKS: 'LINKS',
  NODES: 'NODES',
  DRAGGERS: 'DRAGGERS',
  BUBBLES: 'BUBBLES',
  NODESSEL: 'NODESSEL',
  BUBBLESSEL: 'BUBBLESSEL',
  BANDLABELS: 'BANDLABELS',
  OVERLAYS: 'OVERLAYS',
  OVERLAYS_REQUIRED: 'OVERLAYS_REQUIRED',
  OVERLAYSSHADOW: 'OVERLAYSSHADOW',
  OVERVIEW: 'OVERVIEW',
  OVERVIEWSHADOW: 'OVERVIEWSHADOW',
  WAIT: 'WAIT',
});

/**
 * Where a layer's selection borders are drawn.
 *
 * Borders live in their own layer *beneath* the thing they surround, so a selected node's
 * border cannot overdraw a neighbouring node.
 */
export const SELECTION_BORDER_FOR = Object.freeze({
  [LAYER.COMBO_CONTAINER]: LAYER.NODES_SEL_BORDER,
  [LAYER.NODES]: LAYER.NODES_SEL_BORDER,
  [LAYER.SHAPES]: LAYER.SHAPES_SEL_BORDER,
});

/** Content layers repeated inside both halves of a segment, in z-order. */
export const SEGMENT_CONTENT_LAYERS = Object.freeze([
  LAYER.SHAPES_SEL_BORDER,
  LAYER.SHAPES,
  LAYER.HALOS,
  LAYER.NODES_SEL_BORDER,
  LAYER.LINKS,
  LAYER.NODES,
  LAYER.BUBBLES,
]);

/**
 * Per-layer flag overrides. Anything unlisted takes the defaults below.
 *
 * The recurring combination `useView: false, alwaysUpdate: true, isContentLayer: true,
 * hideFromExport: true` marks chart *chrome* — overlays, handles, the wait spinner. It is
 * pinned to the view rather than the world, redrawn every frame, and left out of exports.
 */
export const LAYER_FLAGS = Object.freeze({
  UNDERLAYS: { alwaysUpdate: true, isContentLayer: true, useView: false, hideFromExport: true },
  BANDLABELS: { alwaysUpdate: true, isContentLayer: true, useView: false, hideFromExport: true },
  BANDS: { alwaysUpdate: true, isContentLayer: true, useView: false, hideFromExport: true },
  MAIN: { overview: true },
  // Combos fade individually, so this layer cannot be batched into the background.
  COMBOS: { perItemAlpha: true, overview: true },
  COMBO_CONTAINER: { isContentLayer: true, overview: true },
  REVEALED: {},
  OVERLAYS: { shadowType: SHADOW_NONE, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  OVERLAYS_REQUIRED: { shadowType: SHADOW_NONE, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  HANDLES: { useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  OVERLAYSSHADOW: { shadowType: SHADOW_ONLY, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  OVERVIEWSHADOW: { shadowType: SHADOW_ONLY, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  WAIT: { useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  OVERVIEW: { shadowType: SHADOW_NONE, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  OVERVIEW_IMAGE: { isOverviewImage: true, shadowType: SHADOW_NONE, useView: false, alwaysUpdate: true, isContentLayer: true, hideFromExport: true },
  DRAGGERS: { alwaysUpdate: true, isContentLayer: true },
  BG: { bg: true, overview: false },
  FG: { bg: false, overview: true },
  SHAPES_SEL_BORDER: { isContentLayer: true },
  NODES_SEL_BORDER: { isContentLayer: true },
  // The only layer that forces its own draw call, because link geometry cannot be batched
  // with the nodes around it.
  LINKS: { isContentLayer: true, newDrawCall: true },
  SHAPES: { isContentLayer: true },
  NODES: { isContentLayer: true },
  HALOS: { isContentLayer: true },
  BUBBLES: { isContentLayer: true },
});

/** The full flag set with its defaults; also defines which flags exist at all. */
export const ALL_LAYER_FLAGS = Object.freeze({
  shadowType: 0,
  bg: false,
  isOverviewImage: false,
  useView: true,
  alwaysUpdate: false,
  isContentLayer: false,
  overview: false,
  newDrawCall: false,
  perItemAlpha: false,
  hideFromExport: false,
});

/**
 * Builds the chart's layer stack over a primitive layer builder.
 *
 * FOUR CORRUPTIONS FIXED (GAPS.md §2). `Qh` contained five damaged `indexOf` expressions and
 * an unresolvable export. They resolve together:
 *
 * - `a` — which creates a BG/FG segment — is **declared and never called** anywhere in the
 *   function. Entirely dead.
 * - `createComboSegment: i` names an `i` that exists only in two *nested* scopes, so at the
 *   return statement it resolved to a module-level helper (the callback-arity predicate).
 * - Four statements read `0 === «something».indexOf(o)` with their **result discarded**, which
 *   is meaningless. Three of them call `.indexOf` on a *group object*, which has no such
 *   method — so `removeAllItems` threw `indexOf is not a function` and the entire layer stack
 *   could never be built.
 *
 * One reconstruction explains all of it: those four statements were `createComboSegment(...)`
 * calls, and `createComboSegment` is `a`. That gives `MAIN`, `TRANSIENT.MAIN` and
 * `REVEALED.MAIN` their BG/FG halves — without which the segment content layers have nowhere
 * to live and the render order is incomplete — and gives each newly created combo layer its
 * own segment.
 *
 * The fifth site is a genuine condition, `0 === t.indexOf(o)`, where the local `o` shadows the
 * enclosing `COMBO_` prefix constant. Restored to test against the prefix, which is the only
 * reading under which "is this a combo layer" makes sense.
 *
 * @param {Object<string, object>} [flagOverrides] merged over `LAYER_FLAGS`
 */
export function createLayerStack(flagOverrides) {
  let flags = LAYER_FLAGS;
  if (flagOverrides) flags = Object.assign({}, flags, flagOverrides);

  let layers = createPrimitiveLayers(flags, ALL_LAYER_FLAGS);

  /**
   * Creates a BG/FG segment under `parent`, each half holding the content layers.
   *
   * Exposed as `createComboSegment` because a combo needs one when it is opened.
   */
  function createComboSegment(parent) {
    const background = layers.createLayer(LAYER.BG, parent);
    SEGMENT_CONTENT_LAYERS.forEach(name => layers.createLayer(name, background));
    const foreground = layers.createLayer(LAYER.FG, parent);
    SEGMENT_CONTENT_LAYERS.forEach(name => layers.createLayer(name, foreground));
  }

  /**
   * Ensures a layer exists for every step of a combo path, creating what is missing.
   *
   * Walks the path from the root down, reusing an existing layer where one is already there.
   * A combo's own layer is looked up under `FG`, since an open combo's contents are drawn in
   * front of its container.
   */
  function createItemLayersAt(path) {
    const walked = [];
    let group;
    let parent = null;

    path.forEach(name => {
      walked.push(name);

      let lookupPath = walked;
      if (name.indexOf(COMBO_LAYER_PREFIX) === 0) lookupPath = lookupPath.concat([LAYER.FG]);

      if (layers.hasLayerPathAt(lookupPath)) {
        group = layers.getLayerAt(walked);
      } else {
        group = layers.createLayer(name, parent);
        layers.createLayer(LAYER.COMBO_CONTAINER, group);
        createComboSegment(group);
      }

      parent = group;
    });
  }

  /**
   * Rebuilds the whole stack from empty.
   *
   * The creation order below is the render order, back to front: bands and underlays behind
   * everything, then the main content, then transient and revealed content over it, then the
   * chrome. `TRANSIENT` and `REVEALED` each get their own `MAIN`/`COMBOS` pair so temporary
   * content is layered without disturbing the real content beneath.
   */
  function removeAllItems() {
    layers.setup();

    layers.createLayer(LAYER.BANDS, null);
    layers.createLayer(LAYER.UNDERLAYS, null);

    createComboSegment(layers.createLayer(LAYER.MAIN, null));
    layers.createLayer(LAYER.COMBOS, null);

    const transient = layers.createLayer(LAYER.TRANSIENT, null);
    createComboSegment(layers.createLayer(LAYER.MAIN, transient));
    layers.createLayer(LAYER.COMBOS, transient);

    const revealed = layers.createLayer(LAYER.REVEALED, null);
    createComboSegment(layers.createLayer(LAYER.MAIN, revealed));
    layers.createLayer(LAYER.COMBOS, revealed);

    [
      LAYER.DRAGGERS,
      LAYER.HANDLES,
      LAYER.BANDLABELS,
      LAYER.OVERLAYS,
      LAYER.OVERLAYS_REQUIRED,
      LAYER.OVERVIEW_IMAGE,
      LAYER.OVERVIEW,
      LAYER.OVERLAYSSHADOW,
      LAYER.OVERVIEWSHADOW,
      LAYER.WAIT,
    ].forEach(name => layers.createLayer(name, null));
  }

  /**
   * Selects an item and configures which layers its primitives participate in.
   *
   * `bg` is additionally gated on the caller's own flag, so an item can be forced out of the
   * background even when it would otherwise qualify.
   */
  function startGeneratingFor(item, recycle, allowBackground) {
    const shapeList = layers.useItem(item.id, recycle);
    shapeList.hiddenByGenerator = false;
    shapeList.gh = !!item.gh;
    shapeList.bg = allowBackground && !!item.bg;
    shapeList.isHitTested = !item._disableHitTesting;
    return shapeList;
  }

  /**
   * Positions a node's anchor, and records the position on the node itself.
   *
   * `_sx`/`_sy` are the node's *screen* position, cached here because hit testing and dragging
   * read it far more often than the anchor buffer would like to be indexed.
   */
  function setNodeAnchorPosition(node, x, y) {
    layers.setAnchorPosition(node.id, x, y, 0, 0);
    node._sx = x;
    node._sy = y;
  }

  function setShadowColourMap(map) {
    layers.setShadowColourMap(map);
    // The stack is rebuilt because shadow colours are baked into primitives at allocation.
    removeAllItems();
  }

  function destroy() {
    layers.destroy();
    layers = null;
  }

  removeAllItems();

  return {
    ...layers,
    createComboSegment,
    createItemLayersAt,
    destroy,
    hasPath: layers.hasLayerPathAt,
    removeAllItems,
    setNodeAnchorPosition,
    setShadowColourMap,
    startGeneratingFor,
  };
}
