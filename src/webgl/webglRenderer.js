/**
 * The WebGL renderer facade: the single object the chart controller talks to.
 *
 * Artifact provenance (28358-28400): `LS` -> `createWebglRenderer`. Inner functions:
 *
 *   `a` -> `initialise`        `l` -> `setAlpha`          `c` -> `destroy`
 *   `u` -> `shutdownAndReset`  `f` -> `clearFramebuffers` `h` -> `updateTextures`
 *   `g` -> `build`             `p` -> `draw`
 *
 * Four collaborators are created here and never exposed: the **scene** (the mutable per-frame state),
 * the **atlas store** (text and icon glyphs packed into textures), the **buffer builder** (primitives
 * to vertex buffers) and the **renderer core** (GL calls). Every member of the returned object is a
 * thin delegation to one of those two lower layers, which is what makes the facade worth having —
 * the controller never has to know which of the four owns what.
 *
 * The name matches the injection contract `componentBuilder.js` already declares for this function,
 * `createWebglRenderer(canvas, imageStore, graphemes)`, so it becomes a one-line import there rather
 * than an injected argument.
 *
 * ### Three lost declarations, all recovered from the delegation pattern
 * `{ ..., drawShadowCanvas: y, getPixels: m, isFloatingPointSupported: d, ... }` — none of `y`, `m` or
 * `d` is declared in `LS`.
 *
 * All three are recovered, and with more confidence than the usual masked-binding case, because the
 * *pattern* is demonstrated four times over by members that did survive: `clearFramebuffers` is
 * `core.clearFramebuffers()`, `draw` is `core.render(...)`, `updateTextures` is
 * `builder.updateImageTextures(...)`, `shutdownAndReset` is `core.finish()` plus a re-init. Every
 * member is a pass-through to an identically-named method one layer down, and the renderer core
 * exposes exactly `drawShadowCanvas`, `getPixels` and `isFloatingPointSupported` with nothing else
 * claiming them.
 *
 * `getPixels`' argument list is further pinned by the core: `getPixels` there takes `render`'s first
 * nine parameters and supplies the tenth itself, so the facade's version mirrors `draw` exactly minus
 * the mode.
 *
 * ### A destroyed call, twice — corruption signature 11
 * The artifact reads `r(t, [])` at the top of `LS` and again inside `shutdownAndReset`, where `r` is
 * the **buffer builder** — an object with `generate` and `updateImageTextures` methods, not a callable.
 * Both sites therefore throw `TypeError` as written, which means neither can be what shipped.
 *
 * This is the `X(t, [])` fingerprint already catalogued here, and the recovery is the one that
 * fingerprint usually resolves to: the intended callee is the local function, `initialise`. Three
 * things agree on it. At the top of the factory nothing is constructed until `initialise` runs, so the
 * very next statement would fail on a null builder regardless. In `shutdownAndReset` the surrounding
 * code is `core.finish()` followed by the destroyed call, and "tear down, then build again" is what
 * the method's name promises. And `initialise` is otherwise **never called**, which for the function
 * that creates all four collaborators is impossible in working code.
 *
 * The `(t, [])` arguments are the substitution template rather than a real argument list —
 * `initialise` takes none — so they are dropped.
 */
import { buildDrawList, createWebglScene } from '../core/webglSceneState.js';
import { createWebglRendererCore } from './webglRendererCore.js';

/**
 * Builds the renderer facade.
 *
 * @param {HTMLCanvasElement} canvas the WebGL canvas
 * @param {object} imageStore supplies images and tracks which have changed
 * @param {object} graphemes the string splitter the text atlas needs for cluster-safe wrapping
 * @param {object} collaborators the two factories from artifact region 26000-27999, still unported
 * @param {Function} collaborators.createAtlasStore `Yk` — `(graphemes, imageStore)`
 * @param {Function} collaborators.createBufferBuilder `wS` — `(scene, atlasStore, imageStore)`
 */
export function createWebglRenderer(canvas, imageStore, graphemes, collaborators) {
  const { createAtlasStore, createBufferBuilder } = collaborators;

  let scene = null;
  let atlasStore = null;
  let builder = null;
  let core = null;

  /**
   * Creates all four collaborators, in dependency order.
   *
   * The order is forced: the builder needs both the scene and the atlas store, and the core needs the
   * scene. `resetUpdatedImages` clears the image store's dirty set last, because a fresh scene has no
   * textures yet and anything marked changed before this point has already been accounted for by
   * building from scratch.
   */
  function initialise() {
    scene = createWebglScene(canvas, graphemes);
    atlasStore = createAtlasStore(graphemes, imageStore);
    builder = createBufferBuilder(scene, atlasStore, imageStore);
    core = createWebglRendererCore(scene);
    imageStore.resetUpdatedImages();
  }

  // RECOVERED: the artifact's `r(t, [])`; see the module comment.
  initialise();

  /**
   * Sets the two global alphas.
   *
   * `ghost` fades items being hidden or revealed, `background` fades the background group. Both live
   * on the scene rather than being passed per frame, because the shaders read them as uniforms and a
   * fade runs across many frames.
   *
   * Guarded on the scene existing, so a fade animation still running after `destroy` is a no-op rather
   * than a crash — which is exactly the case a chart torn down mid-transition produces.
   */
  function setAlpha(ghost, background) {
    if (scene) {
      scene.alpha.ghost = ghost;
      scene.alpha.background = background;
    }
  }

  /**
   * Tears everything down for good.
   *
   * `finish(true)` is the destructive level: it deletes the shader programs and strips every key from
   * the scene object, so nothing can be rebuilt from what is left. All four references are then
   * dropped, which is what makes `setAlpha`'s guard necessary.
   */
  function destroy() {
    core.finish(true);
    core = null;
    builder = null;
    atlasStore = null;
    scene = null;
  }

  /**
   * Releases GPU resources and builds a fresh set.
   *
   * `finish()` without the flag keeps the shader programs, so this is the cheap path — used when the
   * context needs refreshing but the renderer is staying. Everything above the programs is recreated,
   * which discards every atlas and buffer; that is the point, since a stale atlas is the usual reason
   * to reach for this.
   */
  function shutdownAndReset() {
    core.finish();
    initialise();
  }

  /** Drops the framebuffers, which are all sized from the drawing buffer. Called on a resize. */
  function clearFramebuffers() {
    core.clearFramebuffers();
  }

  /**
   * Re-uploads the textures for images that have changed.
   *
   * The store's dirty set is cleared afterwards, so an image changed *during* the upload is picked up
   * next frame rather than being lost — the clear is unconditional, which means an image that changes
   * between the upload and the clear is missed. Transcribed as found; the window is one synchronous
   * block.
   */
  function updateTextures(imageIds) {
    builder.updateImageTextures(core, imageIds);
    imageStore.imagesUpdated();
  }

  /**
   * Turns the layer stack into GPU buffers, returning whatever the builder reports.
   *
   * Two steps that have to stay together: `buildDrawList` flattens the layer hierarchy into the draw
   * order and, on a full rebuild, **empties the scene's layer list first** — so calling the builder
   * with a stale draw list would upload buffers for layers that are no longer drawn.
   */
  function build(layerStack, rebuildLevel, options) {
    const drawList = buildDrawList(layerStack, scene, rebuildLevel, options);
    return builder.generate(drawList, rebuildLevel, options, core);
  }

  /**
   * Draws one frame.
   *
   * The three atlases come off the scene rather than from the caller, and the float-texture capability
   * is resolved here rather than being passed in — the caller supplies only the *option* that can turn
   * it off. That is the division of labour throughout this facade: the controller says what it wants,
   * the facade knows where the state lives.
   *
   * @param {object} view the main viewport
   * @param {object} [overviewView] the overview's viewport
   * @param {object} options reads `_rendering.disableFloatTexture`, and more in the core
   * @param {boolean} viewLayersOnly skip layers that do not follow the view
   * @param {object} floatDataSource supplies the float texture's size and data
   * @param {number} mode 0 incremental, 2 full redraw
   */
  function draw(view, overviewView, options, viewLayersOnly, floatDataSource, mode) {
    core.render(
      view, overviewView, scene.textAtlas, scene.fontIconAtlas, scene.imageAtlases,
      options, viewLayersOnly, floatDataSource,
      core.isFloatingPointSupported(options._rendering.disableFloatTexture),
      mode,
    );
  }

  /**
   * Renders the hit-test pass and returns the encoded pixel under a point.
   *
   * RECOVERED lost declaration; see the module comment. Takes CSS pixels — the core converts to device
   * pixels itself — and returns the core's shared four-byte buffer, which the caller must decode
   * before the next call.
   */
  function drawShadowCanvas(x, y) {
    return core.drawShadowCanvas(x, y);
  }

  /**
   * Renders a full frame and reads the drawing buffer back, for image export.
   *
   * RECOVERED lost declaration. Mirrors `draw` exactly minus the mode, because the core's `getPixels`
   * forces a full redraw itself.
   */
  function getPixels(view, overviewView, options, viewLayersOnly, floatDataSource) {
    return core.getPixels(
      view, overviewView, scene.textAtlas, scene.fontIconAtlas, scene.imageAtlases,
      options, viewLayersOnly, floatDataSource,
      core.isFloatingPointSupported(options._rendering.disableFloatTexture),
    );
  }

  /**
   * Whether float textures are usable.
   *
   * RECOVERED lost declaration. Exposed as well as used internally because the chart controller decides
   * some layout details — how much per-item data it can afford to hand over — from the same answer.
   */
  function isFloatingPointSupported(disableFloatTexture) {
    return core.isFloatingPointSupported(disableFloatTexture);
  }

  return {
    build,
    clearFramebuffers,
    destroy,
    draw,
    drawShadowCanvas,
    getPixels,
    isFloatingPointSupported,
    setAlpha,
    shutdownAndReset,
    updateTextures,
  };
}
