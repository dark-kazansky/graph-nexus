/**
 * The WebGL renderer core: framebuffers, the draw loop, and the shadow/overview/pixel passes.
 *
 * Artifact provenance (28036-28319): `kS` -> `createWebglRendererCore`. Inner functions:
 *
 *   `p` -> `finish`                  `m` -> `deleteFramebuffer`     `y` -> `clearFramebuffers`
 *   `b` -> `assignGlobalUniforms`    `x` -> `clearTextureAtlas`     `v` -> `floatTextureUniform`
 *   `A` -> `render`                  `w` -> `drawShadowCanvas`      `M` -> `getPixels`
 *   `I` -> `renderOverview`          `E` -> `createPlaceholderAtlas` `k` -> `createTexture`
 *   `C` -> `bindFramebuffer`         `S` -> `useFramebuffer`        `L` -> `createContext`
 *   `B` -> `overviewQuad`            `T` -> `drawFramebufferToScreen` `R` -> `cameraParamsFor`
 *   `Y` -> `drawLayer`               `Z` -> `cameraFrom`            `D` -> `drawLines`
 *   `O` -> `drawArcs`                `P` -> `drawBeziers`           `F` -> `drawTriangles`
 *   `G` -> `bindDefaultFramebuffer`  `z` -> `clearRebuildFlag`      `V` -> `unbindAllTextures`
 *   `X` -> `deleteAtlasTexture`
 *
 * Named "core" to leave `createWebglRenderer` for `LS`, the facade above it — that name is already
 * the injection contract `componentBuilder.js` declares, `(canvas, imageStore, graphemes)`.
 *
 * ### The five shader programs
 * `uS` (lines), `sS` (arcs), `lS` (beziers), `pS` (triangles, which also carries text and images) and
 * `ES` (render-to-texture). These were injected constructors while artifact region 26000-27999 was
 * unported; they are now `webglShaders.js` and imported directly.
 *
 * The five share a shape worth stating, because it is what makes the draw loop as short as it is:
 * every one exposes `drawItems` and `finish`, and the four geometry shaders also expose
 * `assignGlobalUniforms`. Nothing here knows what any of them does internally.
 *
 * **One asymmetry, and it matters:** the triangle shader is constructed from the **scene** while the
 * other four take the GL context. That is the artifact's call shape (`pS(scene)` against `uS(gl)`),
 * and it is not cosmetic — `createTriangleShader(gl)` reads `gl.gl`, gets `undefined`, and throws on
 * its first uniform lookup. Recorded because the two arguments are otherwise interchangeable-looking.
 *
 * ### One lost declaration
 * `{ ..., isFloatingPointSupported: g, ... }` — `g` is declared nowhere in `kS`. Its consumer pins the
 * contract exactly: `LS` calls `renderer.isFloatingPointSupported(options._rendering.disableFloatTexture)`
 * and passes the result straight into `render` as its float-textures flag. So it is a one-argument
 * predicate whose argument is an opt-out. The *body* is a reconstruction; see the function.
 *
 * ### Where the float texture goes
 * `floatTextureUniform` is the one piece of per-frame state that is neither a layer nor a camera: a
 * `{ data, size, rebuild }` blob handed to the triangle shader as a data texture. It carries per-item
 * values that will not fit in a vertex attribute, and it is only refreshed when float textures are
 * actually available and the mode is not the plain-redraw one.
 */
import { toRgbaChannelsCached } from '../core/color.js';
import { getWebglContext } from '../core/webglSupport.js';
import { createWebglCamera } from '../core/webglCamera.js';
import {
  createArcShader, createBezierShader, createLineShader,
  createRenderToTextureShader, createTriangleShader,
} from './webglShaders.js';

/** Texture units the renderer may have bound, unbound together at the end of every frame. */
const TEXTURE_UNITS = 8;

/** How many placeholder image atlases the draw loop needs before it can run. */
const PLACEHOLDER_ATLAS_COUNT = 3;

/** Named framebuffer for the shadow (hit-test) pass, and for the overview inset. */
const SHADOW_FRAMEBUFFER = 'shadow';
const OVERVIEW_FRAMEBUFFER = 'overview';

/** Render mode that means "full redraw", as opposed to the incremental default. */
const MODE_FULL_REDRAW = 2;

/**
 * Fully opaque white, as RGBA channels.
 *
 * The fallback background when neither the chart nor the overview names one. Overview compositing
 * needs *some* opaque backdrop or the tiles behind it show through the inset.
 */
const OPAQUE_WHITE = [255, 255, 255, 255];

/**
 * Builds the renderer for one scene.
 *
 * @param {object} scene the scene state from `createWebglScene`
 */
export function createWebglRendererCore(scene) {
  const canvas = scene.canvas;
  let shadowPixel;
  let framebuffers = scene.framebuffers;
  let gl = createContext();
  let lineShader = createLineShader(gl);
  let arcShader = createArcShader(gl);
  let bezierShader = createBezierShader(gl);
  // The scene, not the context; see the module comment.
  let triangleShader = createTriangleShader(scene);
  let rttShader = createRenderToTextureShader(gl);

  /** One transparent pixel, reused as the source for every placeholder texture. */
  const blankPixel = new Uint8Array(4);

  /** Whether this frame is using float textures; read by `assignGlobalUniforms`. */
  let useFloatTextures;

  const maxRenderbufferSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);

  /**
   * The identity camera, for layers that do not follow the view.
   *
   * Built once and never touched again. Chrome — handles, overlays, the watermark — is positioned in
   * screen space already, so it draws through a camera with no pan and unit zoom rather than being
   * inverse-transformed per frame.
   */
  const screenCamera = createWebglCamera();
  screenCamera.pan(0, 0);
  screenCamera.zoom(1);

  /** The float-texture blob handed to the triangle shader. See the module comment. */
  const floatTextureUniform = { data: new Float32Array(4), size: 2, rebuild: false };

  /**
   * Creates the WebGL context and puts the scene into its initial state.
   *
   * The context attributes are all deliberate: no antialiasing, because every edge here is either
   * shader-antialiased or deliberately hard; no depth or stencil buffer, because draw order is the
   * only ordering this renderer uses; and no low-power preference, because a chart is the page's main
   * content.
   *
   * `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)` is **premultiplied-alpha** blending, which is why
   * `createTexture` turns `UNPACK_PREMULTIPLY_ALPHA_WEBGL` off — the atlases arrive already
   * premultiplied and letting the driver do it again would darken every edge.
   *
   * Both extensions are requested and neither is checked. `OES_standard_derivatives` gives the shaders
   * `fwidth` for analytic antialiasing and `OES_element_index_uint` allows more than 65k indices in
   * one draw call. Left unchecked as found: on a context that lacks them the shaders fail to compile,
   * which surfaces as a shader error rather than as silent mis-rendering.
   */
  function createContext() {
    const context = getWebglContext(canvas, {
      antialias: false,
      preferLowPowerToHighPerformance: false,
      depth: false,
      stencil: false,
    });
    scene.gl = context;
    context.getExtension('OES_standard_derivatives');
    context.getExtension('OES_element_index_uint');
    context.viewport(0, 0, context.drawingBufferWidth, context.drawingBufferHeight);
    context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA);
    context.enable(context.BLEND);
    context.clearColor(0, 0, 0, 0);
    scene.framebuffers = {};
    framebuffers = scene.framebuffers;
    shadowPixel = new Uint8Array(4);
    return context;
  }

  /**
   * A texture configured for atlas and framebuffer use.
   *
   * `NEAREST` filtering on both axes, and `CLAMP_TO_EDGE` on both wraps. Neither is a default worth
   * changing: a glyph atlas sampled with linear filtering bleeds neighbouring glyphs into each other
   * at fractional positions, and repeating wrap on a framebuffer texture would wrap the far edge of
   * the chart into the near one.
   *
   * Flipping is off because the atlases are authored in the same top-left origin the canvas uses.
   */
  function createTexture() {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }

  /**
   * A 1x1 transparent stand-in atlas.
   *
   * The triangle shader samples a fixed number of image atlases, so the draw loop cannot run with
   * fewer bound than the shader declares. Rather than branch in the shader, three of these are pushed
   * when the scene has no images at all.
   */
  function createPlaceholderAtlas() {
    const atlas = {
      alphaChannel: false, img: blankPixel, rebuild: false, size: 0, texture: createTexture(),
    };
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, blankPixel,
    );
    return atlas;
  }

  /** Binds a framebuffer, or the default one when given nothing. */
  function bindFramebuffer(target) {
    if (target) gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    else bindDefaultFramebuffer();
  }

  function bindDefaultFramebuffer() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Selects a named framebuffer, creating or resizing it as needed, and sets the viewport to it.
   *
   * Passing no name selects the default framebuffer — that is the `if (name && ...)` guard, not an
   * oversight: `useFramebuffer(null)` is how the overview pass returns to the screen.
   *
   * ### The size dance
   * Requested dimensions of 0 mean "the drawing buffer", and everything is then clamped to
   * `MAX_RENDERBUFFER_SIZE`. Note the clamped values are used for the texture, the renderbuffer *and*
   * the viewport, but the **unclamped** ones are what get recorded on the framebuffer record and
   * compared on the next call. So a framebuffer requested larger than the device allows is created at
   * the clamped size and is not recreated on every frame, which is the point — it renders smaller
   * rather than thrashing.
   *
   * ### Why the shadow buffer is RGB
   * The shadow pass encodes an item id in the colour channels and reads one pixel back. It has no use
   * for alpha, and asking for `RGB` lets the driver pick a tighter format for what is, at a full
   * window, one of the larger allocations here.
   *
   * A depth renderbuffer is still attached even though the context was created without depth. That is
   * not contradictory — the context attribute governs the *default* framebuffer, and these are
   * offscreen ones — but nothing in the draw loop enables depth testing, so it is unused. Transcribed
   * as found.
   *
   * Throws on an incomplete framebuffer rather than degrading, which is correct: every later pass
   * would draw into nothing and the failure would surface as a blank chart with no explanation.
   */
  function useFramebuffer(name, requestedWidth = 0, requestedHeight = 0) {
    let record = framebuffers[name] || null;
    let format = gl.RGBA;
    const wantedWidth = Math.max(1, requestedWidth || gl.drawingBufferWidth);
    const wantedHeight = Math.max(1, requestedHeight || gl.drawingBufferHeight);
    const clampedWidth = Math.min(maxRenderbufferSize, wantedWidth);
    const clampedHeight = Math.min(maxRenderbufferSize, wantedHeight);
    let resized = false;

    if (record
      && (record.bufferHeight !== requestedHeight || record.bufferWidth !== requestedWidth)) {
      deleteFramebuffer(record);
      resized = true;
    }

    if (name && (!record || resized)) {
      record = {
        framebuffer: gl.createFramebuffer(),
        renderbuffer: gl.createRenderbuffer(),
        texture: createTexture(),
        bufferHeight: requestedHeight,
        bufferWidth: requestedWidth,
      };
      framebuffers[name] = record;
      if (SHADOW_FRAMEBUFFER === name) format = gl.RGB;
      gl.texImage2D(
        gl.TEXTURE_2D, 0, format, clampedWidth, clampedHeight, 0,
        format, gl.UNSIGNED_BYTE, null,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, record.framebuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, record.renderbuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.renderbufferStorage(
        gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, clampedWidth, clampedHeight,
      );
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, record.texture, 0,
      );
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, record.renderbuffer,
      );
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (gl.FRAMEBUFFER_COMPLETE !== status) throw new Error(status.toString());
    }

    bindFramebuffer(record);
    gl.viewport(0, 0, clampedWidth, clampedHeight);
  }

  /** Releases a framebuffer and both of its attachments. */
  function deleteFramebuffer(record) {
    gl.deleteFramebuffer(record.framebuffer);
    gl.deleteRenderbuffer(record.renderbuffer);
    gl.deleteTexture(record.texture);
  }

  /**
   * Drops every framebuffer.
   *
   * Called on a resize, since all of them are sized from the drawing buffer. `scene.framebuffers` is
   * replaced with a fresh object rather than emptied, and the local alias re-pointed at it — so a
   * consumer holding the old object sees a stable snapshot rather than a collection emptying under it.
   */
  function clearFramebuffers() {
    Object.values(scene.framebuffers).forEach(deleteFramebuffer);
    scene.framebuffers = {};
    framebuffers = scene.framebuffers;
  }

  /** Releases an atlas's texture and drops its backing canvas. */
  function deleteAtlasTexture(atlas) {
    if (atlas && atlas.texture) {
      gl.deleteTexture(atlas.texture);
      atlas.texture = undefined;
      atlas.ctx = undefined;
      atlas.img = undefined;
    }
  }

  /** Releases one atlas or a list of them. */
  function clearTextureAtlas(atlas) {
    if (atlas) {
      if (Array.isArray(atlas)) atlas.forEach(deleteAtlasTexture);
      else deleteAtlasTexture(atlas);
    }
  }

  /**
   * Whether float textures can be used this frame.
   *
   * RECONSTRUCTION of a lost declaration. The contract is fixed by the only consumer —
   * `LS` calls `isFloatingPointSupported(options._rendering.disableFloatTexture)` and feeds the answer
   * straight into `render`'s float flag — so it is a one-argument predicate whose argument is an
   * opt-out. The body is the reconstruction, and it is the minimal one: honour the opt-out, then probe
   * the extension.
   *
   * `OES_texture_float` is the only WebGL 1 extension that provides what the caller's flag is named
   * after, and this renderer already probes two other `OES_*` extensions in `createContext`, so the
   * mechanism is in keeping. The probe is cached because `getExtension` is not free and this is asked
   * once per frame.
   *
   * What is *not* claimed: whether the original also verified that a float texture could be created
   * and sampled, which some renderers do because a driver can advertise the extension and then fail on
   * a non-power-of-two float texture. If a float-texture bug ever surfaces, this is the first place to
   * look — the flag would be reporting support the driver does not really have.
   */
  let floatSupportProbe;
  function isFloatingPointSupported(disableFloatTexture) {
    if (disableFloatTexture) return false;
    if (undefined === floatSupportProbe) {
      floatSupportProbe = !!gl.getExtension('OES_texture_float');
    }
    return floatSupportProbe;
  }

  /* ------------------------------------------------------------ the camera */

  /**
   * Camera parameters for a viewport, or the identity when there is none.
   *
   * The three members read here — `offsetXtoWebglPanX`, `offsetYtoWebglPanY` and `getZoomScale` —
   * exist on the viewport for this function and essentially nothing else, which is a useful
   * cross-check in both directions: all three were among `bA`'s lost declarations, and this is the
   * call site that says what they are for.
   */
  function cameraParamsFor(viewport) {
    return viewport
      ? {
        panX: viewport.offsetXtoWebglPanX(),
        panY: viewport.offsetYtoWebglPanY(),
        zoom: viewport.getZoomScale(),
      }
      : { panX: 0, panY: 0, zoom: 1 };
  }

  /** A camera from a parameter triple. Allocates; called once per view per frame, not per layer. */
  function cameraFrom({ panX, panY, zoom }) {
    const camera = createWebglCamera();
    camera.pan(panX, panY);
    camera.zoom(zoom);
    return camera;
  }

  /* -------------------------------------------------------------- drawing */

  /**
   * Pushes the per-frame uniforms into all four geometry shaders.
   *
   * The triangle shader takes a different list from the other three — it also needs the float-texture
   * blob and the float flag, because it is the one that draws text and images. Everything else is
   * shared: viewport size, device pixel ratio, whether this is the shadow pass, the options, and the
   * frame timestamp that drives flow animation.
   */
  function assignGlobalUniforms(width, height, pixelRatio, isShadowPass, options, timestamp) {
    triangleShader.assignGlobalUniforms(
      width, height, pixelRatio, isShadowPass,
      floatTextureUniform, useFloatTextures, options,
    );
    lineShader.assignGlobalUniforms(
      width, height, pixelRatio, isShadowPass, options, timestamp,
    );
    bezierShader.assignGlobalUniforms(
      width, height, pixelRatio, isShadowPass, options, timestamp,
    );
    arcShader.assignGlobalUniforms(
      width, height, pixelRatio, isShadowPass, options, timestamp,
    );
  }

  /** Lines and their arrowheads. Skipped when the layer has neither. */
  function drawLines(layer, buffers, camera) {
    if (0 !== buffers.numOfLines || 0 !== buffers.numOfArrowheads) {
      lineShader.drawItems(layer, layer.lineBuffers, camera);
    }
  }

  /** Arc links and donut segments. */
  function drawArcs(layer, camera) {
    if (0 !== layer.arcBuffers.totalnumOfVertices) arcShader.drawItems(layer, camera);
  }

  /** Bezier links and their arrowheads. */
  function drawBeziers(layer, buffers, camera) {
    if (0 !== buffers.totalnumOfVertices || 0 !== buffers.numOfArrowheads) {
      bezierShader.drawItems(layer, buffers, camera);
    }
  }

  /** Everything quad-shaped: node bodies, rectangles, text, images, icons. */
  function drawTriangles(layer, textAtlas, fontIconAtlas, imageAtlases, camera) {
    if (0 !== layer.triangleBuffers.numOfTriangles) {
      triangleShader.drawItems(
        layer, textAtlas, fontIconAtlas, imageAtlases, floatTextureUniform, camera,
      );
    }
  }

  /**
   * Draws one layer, in the fixed order lines, arcs, beziers, triangles.
   *
   * The order is the layer's internal z-order and it is not configurable: link geometry goes under
   * node bodies and text, always. A layer with no primitives at all returns immediately, which is the
   * common case for the many empty combo segments a deep hierarchy produces.
   */
  function drawLayer(layer, camera, textAtlas, fontIconAtlas, imageAtlases) {
    if (0 !== layer.numOfPrimitives) {
      drawLines(layer, layer.lineBuffers, camera);
      drawArcs(layer, camera);
      drawBeziers(layer, layer.bezierBuffers, camera);
      drawTriangles(layer, textAtlas, fontIconAtlas, imageAtlases, camera);
    }
  }

  /** Composites a named framebuffer's texture to the current target through the RTT shader. */
  function drawFramebufferToScreen(name, alpha, quad, tint) {
    let texture;
    if (framebuffers[name]) texture = framebuffers[name].texture;
    rttShader.drawItems(alpha, texture, quad, tint);
  }

  /** Clears a layer's rebuild request, once its buffers have been uploaded. */
  function clearRebuildFlag(layer) {
    layer.rebuildBuffers = 0;
  }

  /**
   * Unbinds every texture unit the renderer might have used.
   *
   * Runs at the end of each frame. Not housekeeping for its own sake: leaving an atlas bound means the
   * next consumer of this context — a second chart, or the browser's own compositor path — can find a
   * texture attached to a unit it did not bind, and on some drivers a framebuffer whose texture is
   * still bound as a sampler is an incomplete-attachment error rather than a no-op.
   */
  function unbindAllTextures() {
    for (let unit = 0; unit < TEXTURE_UNITS; unit++) {
      gl.activeTexture(gl[`TEXTURE${unit}`]);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  /**
   * The six vertices of the overview inset's quad, in clip space, for each corner it can sit in.
   *
   * Two triangles, each vertex carrying `x, y, u, v` — so 24 floats. The inset's size arrives in
   * pixels and is converted to clip space by `1 - size / viewportSize * 2`; the corner then decides
   * which pair of edges the quad is anchored to and which way the texture coordinates run.
   *
   * `se` is the default rather than a listed case, so an unrecognised position falls to the
   * bottom-right corner instead of drawing nothing. Worth keeping: the overview is chrome, and chrome
   * appearing in an unexpected corner is a far better failure than chrome vanishing.
   */
  function overviewQuad(insetWidth, insetHeight, viewWidth, viewHeight, options) {
    const right = 1 - (insetWidth / viewWidth) * 2;
    const bottom = 1 - (insetHeight / viewHeight) * 2;
    switch (options.overview.p) {
      case 'ne':
        return new Float32Array([
          right, bottom, 0, 0, 1, bottom, 1, 0, right, 1, 0, 1,
          right, 1, 0, 1, 1, bottom, 1, 0, 1, 1, 1, 1,
        ]);
      case 'nw':
        return new Float32Array([
          -1, bottom, 0, 0, -right, bottom, 1, 0, -1, 1, 0, 1,
          -1, 1, 0, 1, -right, bottom, 1, 0, -right, 1, 1, 1,
        ]);
      case 'sw':
        return new Float32Array([
          -1, -1, 0, 0, -right, -1, 1, 0, -1, -bottom, 0, 1,
          -1, -bottom, 0, 1, -right, -1, 1, 0, -right, -bottom, 1, 1,
        ]);
      default:
        return new Float32Array([
          right, -1, 0, 0, 1, -1, 1, 0, right, -bottom, 0, 1,
          right, -bottom, 0, 1, 1, -1, 1, 0, 1, -bottom, 1, 1,
        ]);
    }
  }

  /**
   * Renders the overview inset into its own framebuffer and composites it twice.
   *
   * ### Why twice
   * The first composite carries an opaque background tint and the second does not. That is what gives
   * the inset a solid backdrop without flattening its contents: pass one lays down the background
   * colour through the quad, pass two draws the same texture over it unmodified. One pass with the
   * tint would apply it to the content as well.
   *
   * ### Only overview-flagged layers are drawn
   * A chart typically wants its nodes and links in the overview but not its handles, labels or
   * watermark, so each layer carries its own `overview` flag.
   *
   * ### DELIBERATE DEVIATION: the channel array is copied before its alpha is forced
   * The artifact writes `channels[3] = 255` directly onto the array returned by
   * `toRgbaChannelsCached`, which returns **the cached array itself**. Forcing the alpha therefore
   * poisons the cache entry for that colour string, so every later use of that colour anywhere in the
   * renderer becomes fully opaque. Worse, when the overview names no background of its own the two
   * locals alias the *same* array, so the chart's background colour is corrupted too.
   *
   * A copy is taken here instead. This follows the precedent already set for `DEGENERATE_BEZIER` in
   * `linkPrimitives.js`, which was frozen rather than transcribed for the same reason: silent
   * cross-contamination through a shared mutable value is worth a one-line deviation. Note the colour
   * module even offers the safe path — `toRgbaChannelsCached(colour, true)` skips the cache — which is
   * some evidence the hazard was known.
   */
  function renderOverview(
    insetWidth, insetHeight, pixelRatio, camera, textAtlas, fontIconAtlas, imageAtlases, options,
  ) {
    useFramebuffer(OVERVIEW_FRAMEBUFFER, insetWidth * pixelRatio, insetHeight * pixelRatio);
    const chartBackground = toRgbaChannelsCached(options.backColour) || OPAQUE_WHITE;
    const overviewBackground = toRgbaChannelsCached(options.overview.backColour)
      || chartBackground;
    // Copied, not mutated in place; see the note above.
    const backdrop = new Uint8Array(overviewBackground);
    backdrop[3] = 255;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const layers = scene.layersToDraw;
    for (let index = 0, count = layers.length; index < count; index++) {
      const layer = layers[index];
      if (layer.overview) {
        drawLayer(
          layer, layer.useView ? camera : screenCamera,
          textAtlas, fontIconAtlas, imageAtlases,
        );
      }
    }
    useFramebuffer(null);
    const quad = overviewQuad(
      insetWidth, insetHeight, canvas.clientWidth, canvas.clientHeight, options,
    );
    drawFramebufferToScreen(OVERVIEW_FRAMEBUFFER, 1, quad, backdrop);
    drawFramebufferToScreen(OVERVIEW_FRAMEBUFFER, 1, quad);
  }

  /**
   * Draws one frame.
   *
   * ### The framebuffer handshake
   * Layers can declare `drawFramebuffer` ("render me into this offscreen buffer") and `useFramebuffer`
   * ("now composite that buffer back"). They are matched by *position in the layer list*, not by name:
   * `pendingComposite` is raised by any layer that drew into a buffer and consumed by the next layer
   * that asks to use one. That is how the background group is rendered once, at its own opacity, and
   * composited under everything else — and it is why layer order is load-bearing here in a way the
   * flags alone do not suggest.
   *
   * The composite clears the offscreen buffer to transparent afterwards, so the next frame starts
   * clean without a separate pass.
   *
   * ### Shadow passes force full alpha
   * When `_showShadowCanvas` is on, the composite alpha is 1 rather than the layer's own `fbAlpha`.
   * The shadow canvas is a debugging view of the hit-test buffer, and a faded one would be unreadable.
   *
   * ### The placeholder atlases
   * If the scene has no image atlases, three transparent 1x1 ones are pushed **into the caller's
   * array**. The mutation is deliberate — they are created once and reused for the life of the scene —
   * but it does mean `render` is not free of side effects on its arguments.
   *
   * @param {object} view the main viewport
   * @param {object} [overviewView] the overview's own viewport
   * @param {object} textAtlas
   * @param {object} fontIconAtlas
   * @param {object[]} imageAtlases mutated when empty; see above
   * @param {object} options reads `_showShadowCanvas`, `overview`, `backColour`
   * @param {boolean} viewLayersOnly skip layers that do not follow the view
   * @param {object} floatDataSource supplies `getTextureSize()` and `getData()`
   * @param {boolean} floatTexturesAvailable
   * @param {number} mode 0 incremental, 2 full redraw
   */
  function render(
    view, overviewView, textAtlas, fontIconAtlas, imageAtlases, options,
    viewLayersOnly, floatDataSource, floatTexturesAvailable, mode,
  ) {
    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    useFloatTextures = floatTexturesAvailable;
    const pixelRatio = canvas.width / cssWidth;
    const layers = scene.layersToDraw;
    const viewCamera = cameraFrom(cameraParamsFor(view));
    const timestamp = performance.now();
    scene.view = view;

    if (useFloatTextures && 0 !== mode) {
      floatTextureUniform.rebuild = true;
      floatTextureUniform.size = floatDataSource.getTextureSize();
      floatTextureUniform.data = floatDataSource.getData();
    }

    if (0 === imageAtlases.length) {
      for (let index = 0; index < PLACEHOLDER_ATLAS_COUNT; index++) {
        imageAtlases.push(createPlaceholderAtlas());
      }
    }

    let pendingComposite = false;
    const isShadowPass = options._showShadowCanvas;
    bindDefaultFramebuffer();
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    assignGlobalUniforms(cssWidth, cssHeight, pixelRatio, isShadowPass, options, timestamp);

    for (let index = 0, count = layers.length; index < count; index++) {
      const layer = layers[index];
      if (layer.isOverviewImage) {
        if (options.overview && options.overview.shown && overviewView) {
          const insetWidth = overviewView.width();
          const insetHeight = overviewView.height();
          const overviewCamera = cameraFrom(cameraParamsFor(overviewView));
          // The overview has its own viewport size, so the uniforms are swapped for its pass
          // and swapped back afterwards.
          assignGlobalUniforms(
            insetWidth, insetHeight, pixelRatio, isShadowPass, options, timestamp,
          );
          renderOverview(
            insetWidth, insetHeight, pixelRatio, overviewCamera,
            textAtlas, fontIconAtlas, imageAtlases, options,
          );
          assignGlobalUniforms(
            cssWidth, cssHeight, pixelRatio, isShadowPass, options, timestamp,
          );
        }
      } else {
        if (!(viewLayersOnly && !layer.useView)) {
          if (layer.drawFramebuffer) pendingComposite = true;
          useFramebuffer(layer.drawFramebuffer);
          drawLayer(
            layer, layer.useView ? viewCamera : screenCamera,
            textAtlas, fontIconAtlas, imageAtlases,
          );
          clearRebuildFlag(layer);
        }
        if (layer.useFramebuffer && pendingComposite) {
          pendingComposite = false;
          bindDefaultFramebuffer();
          drawFramebufferToScreen(
            layer.useFramebuffer, isShadowPass ? 1 : layer.fbAlpha,
          );
          useFramebuffer(layer.useFramebuffer);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
      }
    }
    unbindAllTextures();
  }

  /**
   * Renders the hit-test pass and reads back the item id under one point.
   *
   * The whole scene is drawn into the shadow framebuffer with `isShadowPass` true, one pixel is read,
   * and the buffer is cleared again. Expensive for a single pixel, and unavoidable: the id is encoded
   * by the shaders, so there is no way to ask the question without running them.
   *
   * ### The y flip and the bounds check
   * WebGL's `readPixels` origin is bottom-left, so the y coordinate is subtracted from the buffer
   * height. The bounds test then guards the read, because `readPixels` outside the buffer is undefined
   * behaviour rather than an error — on a point outside the canvas the result is a fresh zeroed array,
   * which decodes as "nothing here".
   *
   * Note it returns the **shared** `shadowPixel` buffer on the in-bounds path and a fresh array on the
   * out-of-bounds one, and the out-of-bounds case *reassigns* the shared reference. So a caller that
   * keeps the returned array sees it change under them on the next call. Transcribed as found — every
   * surviving caller decodes it immediately.
   *
   * Returns whatever the buffer last held when there are no layers, which for the first call is four
   * zeroes.
   */
  function drawShadowCanvas(x, y) {
    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    const pixelRatio = canvas.width / cssWidth;
    const bufferWidth = gl.drawingBufferWidth;
    const bufferHeight = gl.drawingBufferHeight;

    if (scene.layersToDraw.length > 0) {
      assignGlobalUniforms(cssWidth, cssHeight, pixelRatio, true, null, 0);
      const camera = cameraFrom(cameraParamsFor(scene.view));
      const deviceRatio = bufferWidth / canvas.clientWidth;
      const deviceX = x * deviceRatio;
      const deviceY = bufferHeight - y * deviceRatio;

      useFramebuffer(SHADOW_FRAMEBUFFER);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (let index = 0, count = scene.layersToDraw.length; index < count; index++) {
        const layer = scene.layersToDraw[index];
        drawLayer(
          layer, layer.useView ? camera : screenCamera,
          scene.textAtlas, scene.fontIconAtlas, scene.imageAtlases,
        );
      }
      if (deviceX >= 0 && deviceY >= 0 && deviceX < bufferWidth && deviceY < bufferHeight) {
        gl.readPixels(
          deviceX, deviceY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, shadowPixel,
        );
      } else {
        shadowPixel = new Uint8Array([0, 0, 0, 0]);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      bindDefaultFramebuffer();
    }
    return shadowPixel;
  }

  /**
   * Renders a full frame and reads the whole drawing buffer back as RGBA bytes.
   *
   * For image export. The clear colour is set to opaque white first — an exported PNG with a
   * transparent background is rarely what a user asking for a picture of their chart wants — and the
   * mode is forced to a full redraw so nothing is left over from the incremental path.
   *
   * The returned buffer is bottom-up, as `readPixels` gives it; whoever writes the file flips it.
   */
  function getPixels(
    view, overviewView, textAtlas, fontIconAtlas, imageAtlases, options,
    viewLayersOnly, floatDataSource, floatTexturesAvailable,
  ) {
    bindDefaultFramebuffer();
    gl.clearColor(1, 1, 1, 1);
    render(
      view, overviewView, textAtlas, fontIconAtlas, imageAtlases, options,
      viewLayersOnly, floatDataSource, floatTexturesAvailable, MODE_FULL_REDRAW,
    );
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(
      0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    );
    return pixels;
  }

  /**
   * Releases everything.
   *
   * Two levels, and the distinction matters. Without `deleteShaders` the GPU resources go but the
   * shader programs stay, so the renderer can be rebuilt cheaply — that is what a resize or a context
   * refresh wants. With it, the programs are deleted and **every key is stripped from the scene
   * object**, which makes the scene unusable rather than merely empty.
   *
   * `flush` then `finish` before any deletion: `finish` blocks until the GPU has drained, so nothing
   * is deleted while still referenced by an in-flight command.
   *
   * The four programs are read off the GL object rather than from the shader wrappers, because the
   * shader factories stash them there. That is their doing, not this module's, and it is why the
   * wrappers' own `finish` is called first.
   */
  function finish(deleteShaders) {
    clearFramebuffers();
    arcShader.finish();
    bezierShader.finish();
    lineShader.finish();
    triangleShader.finish();
    scene.imageAtlases.forEach(deleteAtlasTexture);
    if (scene.textAtlas) clearTextureAtlas(scene.textAtlas.atlases);
    deleteAtlasTexture(scene.fontIconAtlas);
    scene.layersToDraw = [];
    scene.allLayers = new Map();
    gl.flush();
    gl.finish();

    if (deleteShaders) {
      gl.deleteProgram(gl.arcShader.program);
      gl.deleteProgram(gl.lineShader.program);
      gl.deleteProgram(gl.rttShader.program);
      gl.deleteProgram(gl.triangleShader.program);
      Object.keys(scene).forEach((key) => {
        delete scene[key];
      });
    }

    gl = undefined;
    scene.gl = undefined;
    lineShader = undefined;
    arcShader = undefined;
    bezierShader = undefined;
    triangleShader = undefined;
    rttShader = undefined;
  }

  return {
    finish,
    isFloatingPointSupported,
    clearFramebuffers,
    clearTextureAtlas,
    render,
    drawShadowCanvas,
    getPixels,
  };
}
