/**
 * WebGL scene state, and the per-frame draw list built from it.
 *
 * Artifact provenance (28320-28357):
 *
 *   `CS` -> `createWebglScene`   `SS` -> `buildDrawList`
 *
 * `createWebglScene` is the mutable bag of GPU-side resources that outlives a frame: the canvas,
 * the texture atlases, the framebuffers, and a `Map` of every layer the renderer has ever seen.
 * `buildDrawList` walks the layer stack once per frame and produces the ordered list of layers to
 * draw, together with the primitives collected into each.
 */

/**
 * The rebuild level that means "discard the previous draw list and build a fresh one".
 *
 * The artifact uses the bare literal `2` here and at every site that raises a rebuild request
 * (`createLinkDragger`, `linkOffsetDragger`, `resizeDragger` all set `rebuild: 2`). Named locally
 * rather than introduced as a shared enum: the levels are compared numerically in places this
 * module cannot see, so promoting them to a shared symbol would be a larger change than it looks.
 */
const REBUILD_ALL = 2;

/** The single framebuffer name the background layers render into. */
const BACKGROUND_FRAMEBUFFER = 'bg';

/**
 * A fresh, empty scene.
 *
 * Field names are kept exactly as the artifact has them, because this object is the interface
 * between the scene builder, the atlas code and the renderer — renaming a field here would need
 * every one of those to change in step, and several are not yet ported.
 *
 * `allLayers` is a `Map` keyed on layer path and is **cumulative**: layers are added as they are
 * first seen and are not removed when they stop being drawn. That is what makes the incremental
 * path in `buildDrawList` possible, since it looks layers up by path rather than rebuilding them.
 *
 * `alpha` starts fully opaque for both the background and the ghost (drag preview) pass.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Function} stringSplitter grapheme splitter, carried so the text atlas can reach it
 */
export function createWebglScene(canvas, stringSplitter) {
  return {
    canvas,
    layersToDraw: [],
    textAtlas: null,
    fontIconAtlas: null,
    imageAtlases: [],
    allLayers: new Map(),
    framebuffers: {},
    alpha: { background: 1, ghost: 1 },
    stringSplitter,
  };
}

/**
 * Walks the layer stack and returns the ordered list of layers to draw this frame.
 *
 * Two modes, selected by `rebuildLevel`:
 *
 * - **`REBUILD_ALL`** — build a brand new list. Each walked layer becomes a fresh descriptor
 *   object, pushed in walk order.
 * - **anything else** — reuse the previous list. Layer descriptors are looked up from
 *   `scene.allLayers` by path and only their primitive counters are reset, so their GPU-side
 *   identity survives the frame.
 *
 * The distinction is passed down to the walker as its third argument, `!isRebuild`, which is how
 * the walker knows whether it may skip unchanged layers.
 *
 * ### Framebuffer handoff
 * Background layers render into a framebuffer rather than straight to the canvas, so that the
 * background can be composited at its own alpha. The bookkeeping is a one-slot pending value:
 *
 * - a background layer, while the walker is in background mode, sets the pending name and records
 *   it as its own `drawFramebuffer` — that is, "draw *into* this";
 * - on reaching a **non**-background layer, the pending name is written to the **previous**
 *   descriptor as its `useFramebuffer` — "composite *from* this" — and the slot is cleared;
 * - if the walk ends with the slot still set, every layer was a background layer, so the last
 *   descriptor picks it up.
 *
 * The handoff therefore lands on the *last background* layer, not on the foreground layer that
 * consumes it. Verified by test rather than assumed, because the assignment reads as though it
 * were setting up the layer being visited.
 *
 * SLOPPINESS, PRESERVED. The handoff block is guarded by
 * `walkState.bg && currentLayer && !layer.bg`, and since `currentLayer` is always truthy and
 * `walkState.bg` is fixed for the whole walk, it runs for **every** non-background layer — not just
 * the first. After the pending slot has been consumed it is `null`, so each subsequent non-background
 * layer writes `null` over its predecessor's `useFramebuffer`, replacing the `''` the descriptor was
 * built with. A run of foreground layers therefore ends up with `useFramebuffer: null` on all but
 * the last. This is harmless only because every consumer treats `''` and `null` alike, and it is
 * transcribed as found and asserted, so the distinction cannot be lost to a later tidy-up that
 * assumes the field is always a string.
 *
 * ### Two things that look wrong and are not
 * **The shadowed `r`.** In the artifact the outer `isRebuild` flag and the layer visitor's second
 * parameter are both named `r`, so inside the visitor the flag is unreachable — which is why the
 * visitor re-tests `REBUILD_ALL === rebuildLevel` instead of using the boolean it already has.
 * This is the sixth masked-binding instance found in the artifact. The two are given distinct names
 * here, but the redundant re-test is **kept**, because collapsing it to the outer flag would be a
 * behavioural change if the two could ever disagree, and nothing available proves they cannot.
 *
 * **The `currentLayer` truthiness guard.** `currentLayer` is seeded with a placeholder descriptor
 * and reassigned on every visit, so the guard can never fail. Retained as written.
 *
 * ### A latent trap, documented not fixed
 * The seed placeholder exists so that a primitive arriving *before* the first layer has somewhere
 * to go. It is never pushed onto the result, so any such primitive is **silently discarded**. That
 * cannot happen with the current walker, which always announces a layer first, but it is a real
 * hazard for a future walker that does not, and it will fail silently rather than throw.
 *
 * ### Aliasing
 * On a rebuild, `scene.layersToDraw` is **truncated in place** while the new list is built into a
 * *different* array, which is then returned. The scene's own array is therefore left empty and it
 * is the caller's job to store the result. On the incremental path the returned array is a shallow
 * copy, so reordering it is safe but the descriptors inside it are shared with the scene and are
 * mutated here.
 *
 * @param {{forEach: Function}} layerStack walked with `(onPrimitive, onLayer, mayReuse, false)`
 * @param {object} scene from `createWebglScene`
 * @param {number} rebuildLevel `REBUILD_ALL` forces a fresh list
 * @param {{backgroundAlpha: number}} options
 * @returns {object[]} the layer descriptors to draw, in order
 */
export function buildDrawList(layerStack, scene, rebuildLevel, options) {
  let drawList;
  const isRebuild = REBUILD_ALL === rebuildLevel;
  if (isRebuild) {
    drawList = [];
    scene.layersToDraw.length = 0;
  } else {
    drawList = scene.layersToDraw.slice();
  }
  let currentLayer = {
    alwaysUpdate: false,
    bg: false,
    isOverviewImage: false,
    drawFramebuffer: '',
    fbAlpha: 0,
    id: '',
    numOfPrimitives: 0,
    overview: false,
    primitives: [],
    shadowType: 0,
    useFramebuffer: '',
    useView: false,
  };
  let pendingFramebuffer = null;

  function onLayer(layer, walkState) {
    if (REBUILD_ALL === rebuildLevel) {
      if (walkState.bg && currentLayer && !layer.bg) {
        currentLayer.useFramebuffer = pendingFramebuffer;
        pendingFramebuffer = null;
      }
      currentLayer = {
        id: layer.path,
        isOverviewImage: layer.isOverviewImage,
        shadowType: layer.shadowType,
        overview: layer.overview,
        useView: layer.useView,
        alwaysUpdate: layer.alwaysUpdate,
        bg: layer.bg,
        fbAlpha: options.backgroundAlpha,
        primitives: [],
        numOfPrimitives: 0,
        drawFramebuffer: '',
        useFramebuffer: '',
      };
      if (layer.bg) {
        if (walkState.bg) pendingFramebuffer = BACKGROUND_FRAMEBUFFER;
        currentLayer.drawFramebuffer = pendingFramebuffer;
      }
      drawList.push(currentLayer);
    } else {
      currentLayer = scene.allLayers.get(layer.path);
      currentLayer.numOfPrimitives = 0;
    }
  }

  function onPrimitive(primitive) {
    currentLayer.primitives[currentLayer.numOfPrimitives++] = primitive;
  }

  layerStack.forEach(onPrimitive, onLayer, !isRebuild, false);

  if (pendingFramebuffer) {
    currentLayer.useFramebuffer = pendingFramebuffer;
    pendingFramebuffer = null;
  }
  return drawList;
}
