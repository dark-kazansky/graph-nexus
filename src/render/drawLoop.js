/**
 * The layered draw loop.
 *
 * Walks a primitive source layer by layer and feeds each primitive to
 * `renderPrimitive`, managing three things the renderers themselves know nothing about:
 *
 *  - **Which canvas is current.** Background layers accumulate into an offscreen canvas
 *    that is committed once, rather than being repainted every frame. Crossing from a
 *    background layer to a foreground one has to commit first.
 *  - **Which coordinate space a layer uses.** Most layers are in world space and pan
 *    and zoom with the graph; some are pinned to the view. They are drawn in separate
 *    passes so the transform is set once per pass rather than per primitive.
 *  - **What to skip.** Export and overview renders each exclude different layers.
 *
 * Refactored from the minified bundle: `Pf` -> drawLayers. Internals:
 *   A -> commitBackgroundIfPending   w -> onLayerChange   M -> drawOne
 */

import { createUnboundedViewport, renderPrimitive } from './primitiveRenderers.js';

/**
 * Draws every primitive in `source`, one layer at a time.
 *
 * @param {{forEach: Function}} source primitives, grouped into layers. Its `forEach`
 *   takes a per-primitive callback and a per-layer callback.
 * @param {object|undefined} viewport the live view transform, or undefined offscreen
 * @param {object} options chart options
 * @param {boolean} isShadow drawing the shadow pass
 * @param {boolean} overviewOnly restrict to layers that appear in the overview
 * @param {number} backgroundOpacity
 * @param {number} glyphOpacity
 * @param {boolean} isExport this is an export, not a screen draw
 * @param {boolean|undefined} viewSpacePass when a boolean, restricts this pass to
 *   view-pinned layers (`true`) or world-space layers (`false`). Undefined draws both.
 * @param {object} canvasApi `{drawPrimitive, commitBackground, drawToBackground,
 *   drawToForeground, overview?}`
 * @param {number} [exportScale] scale for the unbounded viewport
 * @param {boolean} [skipAdaptive] bypass the renderers' size-adaptive behaviour
 */
export function drawLayers(
  source,
  viewport,
  options,
  isShadow,
  overviewOnly,
  backgroundOpacity,
  glyphOpacity,
  isExport,
  viewSpacePass,
  canvasApi,
  exportScale = 1,
  skipAdaptive
) {
  /** The layer currently being drawn. Doubles as the shadow configuration. */
  let layer;
  /** The viewport in force for the current layer. */
  let activeViewport = viewport;
  /** Whether the current layer is excluded from this render. */
  let skipLayer = false;

  const filterByCoordinateSpace = typeof viewSpacePass === 'boolean';
  // Read once: the zoom is fixed for the duration of a frame.
  const zoomScale = viewport ? viewport.settings().zoom : 1;
  // One timestamp for the whole frame, so every flow animation is in step. Taking it
  // per primitive would shear the animation across the graph.
  const frameTime = performance.now();

  /** Layers not pinned to the view are drawn through this. */
  const worldViewport = createUnboundedViewport(exportScale);
  const drawPrimitive = canvasApi.drawPrimitive;

  /** Set when a background layer has drawn something not yet committed. */
  let backgroundPending = false;

  function commitBackgroundIfPending() {
    if (!backgroundPending) return;
    backgroundPending = false;
    canvasApi.commitBackground();
  }

  function onLayerChange(nextLayer, flags) {
    layer = nextLayer;
    layer.layerHasContent = false;

    // The overview image is captured before the layers that should not appear in it.
    if (canvasApi.overview && nextLayer.isOverviewImage && !isExport) canvasApi.overview();

    const excludedFromOverview = overviewOnly && !nextLayer.overview;
    skipLayer = (nextLayer.hideFromExport && isExport) || excludedFromOverview;

    if (flags && flags.bg) {
      if (nextLayer.bg) {
        canvasApi.drawToBackground();
      } else {
        // Leaving the background: whatever accumulated there has to be committed
        // before foreground drawing can go over the top of it.
        commitBackgroundIfPending();
        canvasApi.drawToForeground();
      }
    }

    // A layer pinned to the view uses the live transform; everything else is drawn in
    // world space through the unbounded viewport.
    activeViewport = nextLayer.useView && viewport ? viewport : worldViewport;
  }

  function drawOne(primitive) {
    if (skipLayer) return;

    if (layer.bg) backgroundPending = true;

    let inThisPass = true;
    // The shadow pass draws every layer in one go; only normal passes are split by
    // coordinate space.
    if (filterByCoordinateSpace && !isShadow) {
      inThisPass = viewSpacePass
        ? activeViewport !== worldViewport
        : activeViewport === worldViewport;
    }
    if (!inThisPass) return;

    // The layer is handed through as the shadow configuration: it carries `shadowType`.
    activeRenderer(
      primitive,
      activeViewport,
      isShadow,
      layer,
      backgroundOpacity,
      glyphOpacity,
      drawPrimitive,
      options,
      zoomScale,
      frameTime,
      skipAdaptive
    );
  }

  source.forEach(drawOne, onLayerChange, false, false);

  // A final commit, for a run that ended while still on a background layer.
  commitBackgroundIfPending();
}

/**
 * The renderer `drawLayers` dispatches through. Defaults to the real one.
 *
 * The artifact calls `Of` directly. This is a seam because the draw loop's own logic —
 * layer skipping, background commits, coordinate-space filtering — is what needs
 * testing, and exercising it through the real renderers would mean building valid
 * primitives of all nine types. See GAPS.md §4.
 */
let activeRenderer = renderPrimitive;

/** @param {Function} render pass no argument to restore the real renderer */
export function setPrimitiveRenderer(render = renderPrimitive) {
  activeRenderer = render;
}
