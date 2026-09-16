/**
 * The five GLSL programs: arcs, beziers, lines, triangles, and render-to-texture.
 *
 * Artifact provenance (27201-27207, 27208-27302, 27302-27397, 27398-27491, 27491-27620,
 * 27997-28035):
 *
 *   `sS` -> `createArcShader`       `lS` -> `createBezierShader`
 *   `uS` -> `createLineShader`      `pS` -> `createTriangleShader`
 *   `ES` -> `createRenderToTextureShader`
 *   `qC` -> `ARC_POSITION_FLOATS`   `$C` -> `ARC_CORE_FLOATS`
 *   `tS` -> `ARC_SHADOW_BYTES`      `eS` -> `ARC_COLOUR_BYTES`
 *   `aS` -> `BEZIER_VERTEX_FLOATS`  `cS` -> `LINE_VERTEX_FLOATS`
 *   `dS` -> `TRIANGLE_POSITION_FLOATS`  `fS` -> `TRIANGLE_COLOUR_BYTES`
 *   `hS` -> `TRIANGLE_TEXTURE_FLOATS`   `gS` -> `TRIANGLE_SHADOW_BYTES`
 *   `nS`/`oS`/`iS`/`rS` -> the byte strides derived from the four arc counts
 *
 * All five follow one shape: compile the pair, cache the program **on the GL context**, look up every
 * attribute and uniform location once, and return `{ drawItems, finish }` plus — for the four
 * geometry shaders — `assignGlobalUniforms`. `webglRendererCore.js` depends on exactly that shape and
 * nothing more.
 *
 * ### Programs are cached on the context, not in the closure
 * Each factory checks `gl.arcShader` (and so on) before compiling, so building two renderers over one
 * context compiles the shaders once. That is also why `webglRendererCore.finish(true)` deletes the
 * programs by reaching for `gl.arcShader.program` rather than asking the wrappers: the wrappers do not
 * own them, the context does.
 *
 * ### Two buffer layouts, for a reason
 * Arcs and triangles use **several buffers**, one per attribute group, because their attributes are
 * refreshed on different schedules — a moved triangle needs its positions re-uploaded but not its
 * colours. Lines and beziers use **one interleaved buffer**, because their geometry is rebuilt whole
 * whenever anything about them changes, so splitting it would buy nothing and cost a bind per group.
 *
 * The interleaved strides are self-checking: bezier vertices are 14 floats and their last attribute
 * sits at byte 55 of 56; line vertices are 10 floats and end at byte 39 of 40. Both add up exactly,
 * which is the kind of thing worth confirming once and recording.
 *
 * ### RECOVERED: the camera memo, from two siblings that kept it
 * All four geometry shaders hold a `lastCamera` local and guard the transform upload with
 * `if (camera !== lastCamera)`. In the artifact, **`createLineShader` and `createTriangleShader`
 * assign `lastCamera = camera` inside that guard; `createArcShader` and `createBezierShader` do
 * not** — so in those two the local is never written, the guard is always true, and the matrix and
 * zoom uniforms are re-uploaded on every draw call.
 *
 * The write is restored in all four. Two of four parallel implementations retaining it is the same
 * class of evidence that recovered the `PrimitiveType` shadow in `itemGenerator.js`, and it is
 * stronger here because the four functions are near-identical line for line: there is no reading
 * under which an arc shader would want to skip the memo that a line shader wants.
 *
 * It is also safe, which had to be checked rather than assumed. A camera is mutated in place by
 * `pan`/`zoom`, so a stale memo could in principle skip a needed upload — but the renderer core
 * builds a **fresh** camera object per frame for the view and holds one **never-mutated** camera for
 * screen-space chrome, so identity is a sound proxy for "unchanged" at every call site that exists.
 * Recorded because a future caller that mutates and re-submits the same camera would break it.
 */
import { compileShader, linkShaderPair, resetGlBindings } from './shaderProgram.js';

/* ------------------------------------------------------------ arc strides */

/** Floats per arc vertex: `vec2 position`, radius, startAngle, endAngle, width. */
export const ARC_POSITION_FLOATS = 6;

/** Floats per arc vertex in the core buffer: one `vec3`. */
export const ARC_CORE_FLOATS = 3;

/** Bytes per arc vertex in the shadow buffer: `vec3` hit-test colour plus a line type. */
export const ARC_SHADOW_BYTES = 4;

/** Bytes per arc vertex in the colour buffer: two RGBA colours, for the gradient. */
export const ARC_COLOUR_BYTES = 8;

const ARC_POSITION_STRIDE = ARC_POSITION_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const ARC_CORE_STRIDE = ARC_CORE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const ARC_SHADOW_STRIDE = ARC_SHADOW_BYTES * Uint8Array.BYTES_PER_ELEMENT;
const ARC_COLOUR_STRIDE = ARC_COLOUR_BYTES * Uint8Array.BYTES_PER_ELEMENT;

/* -------------------------------------------- bezier, line, triangle strides */

/** Floats per bezier vertex, interleaved. Four control points, width, flow, core, colours, type. */
export const BEZIER_VERTEX_FLOATS = 14;

/** Floats per line vertex, interleaved. Three positions, vertex info, colours, type. */
export const LINE_VERTEX_FLOATS = 10;

/** Floats per triangle vertex in the position buffer: `vec2 position`, width, anchor. */
export const TRIANGLE_POSITION_FLOATS = 4;

/** Bytes per triangle vertex in the colour buffer: one RGBA. */
export const TRIANGLE_COLOUR_BYTES = 4;

/** Floats per triangle vertex in the texture buffer. The widest attribute group here. */
export const TRIANGLE_TEXTURE_FLOATS = 14;

/** Bytes per triangle vertex in the shadow buffer: `vec3` hit-test colour plus a vertex index. */
export const TRIANGLE_SHADOW_BYTES = 4;

/**
 * Texture units, in the order the triangle shader's sampler array expects them.
 *
 * Units 0-2 are the text atlas's banks, 3 is the font-icon atlas, 4-6 are image atlases, and 7 is the
 * anchor/float data texture. The fragment shader declares `uniform sampler2D u_image[7]` and takes
 * the anchor texture separately, which is why the array bound below is `[0..6]` and 7 is set on its
 * own.
 */
const IMAGE_ATLAS_FIRST_UNIT = 4;
const FONT_ICON_UNIT = 3;
const ANCHOR_TEXTURE_UNIT = 7;

/** How much of a two-colour gradient is solid at each end, derived from the transition setting. */
const gradientStartFor = (isShadowPass, options) => (
  isShadowPass ? 0 : (1 - options.linkStyle.transition) / 2
);

/** Whether adaptive styling is on, as the `1`/`0` the uniform wants. */
const adaptiveStylingFlag = options => (
  options && options.zoom && options.zoom.adaptiveStyling ? 1 : 0
);

/**
 * Uploads an attribute buffer, replacing it wholesale on a resize and patching it otherwise.
 *
 * `bufferData` reallocates and `bufferSubData` writes into the existing allocation. The distinction is
 * the main per-frame saving in this layer: a chart whose item count is stable patches, and only a
 * chart that grew reallocates.
 *
 * The caller binds first, because the attribute pointers below each upload need the binding whether or
 * not an upload happened.
 */
function uploadBuffer(gl, needsResize, data, usage) {
  if (needsResize) gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
}

/** Clears both buffer bindings, so the next shader inherits nothing. */
function unbindBuffers(gl) {
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
}

/**
 * The arc shader: circular link segments and donut rings.
 *
 * Four separate buffers, and the only one of the five that draws with `drawArrays` — an arc's vertices
 * are generated in triangle order by the packing layer, so there is no index buffer to share.
 *
 * @param {WebGLRenderingContext} gl
 */
export function createArcShader(gl) {
  let program;
  let lastCamera;

  if (!gl.arcShader) {
    const vertexShader = compileShader(gl, 'line-arc-vertex', gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, 'line-fragment', gl.FRAGMENT_SHADER);
    program = linkShaderPair(gl, vertexShader, fragmentShader);
    gl.arcShader = { vertexShader, fragmentShader, program };
  }
  program = gl.arcShader.program;

  const attributes = {
    position: gl.getAttribLocation(program, 'a_position'),
    radius: gl.getAttribLocation(program, 'a_radius'),
    startAngle: gl.getAttribLocation(program, 'a_startAngle'),
    endAngle: gl.getAttribLocation(program, 'a_endAngle'),
    width: gl.getAttribLocation(program, 'a_width'),
    colour: gl.getAttribLocation(program, 'a_colour'),
    colour2: gl.getAttribLocation(program, 'a_colour2'),
    core: gl.getAttribLocation(program, 'a_core'),
    type: gl.getAttribLocation(program, 'a_lineType'),
    shadowColour: gl.getAttribLocation(program, 'a_hitTestColour'),
  };
  const uniforms = {
    hitTest: gl.getUniformLocation(program, 'u_hitTest'),
    zoom: gl.getUniformLocation(program, 'u_zoom'),
    transform: gl.getUniformLocation(program, 'u_transform'),
    resolution: gl.getUniformLocation(program, 'u_resolution'),
    shadowType: gl.getUniformLocation(program, 'u_shadowType'),
    gradientStartFraction: gl.getUniformLocation(program, 'u_gradientStartFraction'),
    time: gl.getUniformLocation(program, 'u_time'),
    adaptiveStyling: gl.getUniformLocation(program, 'u_adaptiveStyling'),
  };

  function assignGlobalUniforms(width, height, pixelRatio, isShadowPass, options, timestamp) {
    gl.useProgram(program);
    gl.uniform3f(uniforms.resolution, width, height, pixelRatio);
    gl.uniform1f(uniforms.hitTest, isShadowPass ? 1 : 0);
    gl.uniform1f(uniforms.adaptiveStyling, adaptiveStylingFlag(options));
    gl.uniform1f(uniforms.gradientStartFraction, gradientStartFor(isShadowPass, options));
    gl.uniform1f(uniforms.time, timestamp);
  }

  /** Per-layer uniforms. `| 0` coerces an absent shadow type to 0. */
  function assignLayerUniforms(layer, camera) {
    gl.uniform1f(uniforms.shadowType, 0 | layer.shadowType);
    if (camera !== lastCamera) {
      gl.uniformMatrix4fv(uniforms.transform, false, camera.get());
      gl.uniform1f(uniforms.zoom, camera.getZoomLevel());
      // RECOVERED; see the module comment.
      lastCamera = camera;
    }
  }

  function createBuffers(layer) {
    const buffers = layer.arcBuffers;
    if (!buffers.positionBuffer) buffers.positionBuffer = gl.createBuffer();
    if (!buffers.colourBuffer) buffers.colourBuffer = gl.createBuffer();
    if (!buffers.shadowBuffer) buffers.shadowBuffer = gl.createBuffer();
    if (!buffers.coreBuffer) buffers.coreBuffer = gl.createBuffer();
  }

  function bindColours(layer) {
    const buffers = layer.arcBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.colourBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.colourData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.colour);
    gl.enableVertexAttribArray(attributes.colour2);
    gl.vertexAttribPointer(attributes.colour, 4, gl.UNSIGNED_BYTE, false, ARC_COLOUR_STRIDE, 0);
    gl.vertexAttribPointer(attributes.colour2, 4, gl.UNSIGNED_BYTE, false, ARC_COLOUR_STRIDE, 4);
  }

  function bindShadow(layer) {
    const buffers = layer.arcBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.shadowBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.shadowData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.shadowColour);
    gl.enableVertexAttribArray(attributes.type);
    gl.vertexAttribPointer(
      attributes.shadowColour, 3, gl.UNSIGNED_BYTE, false, ARC_SHADOW_STRIDE, 0,
    );
    gl.vertexAttribPointer(attributes.type, 1, gl.UNSIGNED_BYTE, false, ARC_SHADOW_STRIDE, 3);
  }

  function bindCore(layer) {
    const buffers = layer.arcBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.coreBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(gl, buffers.needsResize, buffers.coreData, gl.STATIC_DRAW);
    }
    gl.enableVertexAttribArray(attributes.core);
    gl.vertexAttribPointer(attributes.core, 3, gl.FLOAT, false, ARC_CORE_STRIDE, 0);
  }

  /**
   * Positions upload on **any** rebuild level, not just a full one.
   *
   * That is the difference between this and the other three groups: level 1 means "moved", and a move
   * changes positions while leaving colours, shadow ids and core data alone.
   */
  function bindPositions(layer) {
    const buffers = layer.arcBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.positionBuffer);
    if (0 !== layer.rebuildBuffers || layer.alwaysUpdate) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.positionData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.position);
    gl.enableVertexAttribArray(attributes.radius);
    gl.enableVertexAttribArray(attributes.startAngle);
    gl.enableVertexAttribArray(attributes.endAngle);
    gl.enableVertexAttribArray(attributes.width);
    gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, ARC_POSITION_STRIDE, 0);
    gl.vertexAttribPointer(attributes.radius, 1, gl.FLOAT, false, ARC_POSITION_STRIDE, 8);
    gl.vertexAttribPointer(attributes.startAngle, 1, gl.FLOAT, false, ARC_POSITION_STRIDE, 12);
    gl.vertexAttribPointer(attributes.endAngle, 1, gl.FLOAT, false, ARC_POSITION_STRIDE, 16);
    gl.vertexAttribPointer(attributes.width, 1, gl.FLOAT, false, ARC_POSITION_STRIDE, 20);
  }

  function drawItems(layer, camera) {
    gl.useProgram(program);
    assignLayerUniforms(layer, camera);
    createBuffers(layer);
    bindColours(layer);
    bindShadow(layer);
    bindPositions(layer);
    bindCore(layer);
    layer.arcBuffers.needsResize = false;
    gl.drawArrays(gl.TRIANGLES, 0, layer.arcBuffers.totalnumOfVertices);
    unbindBuffers(gl);
  }

  return {
    drawItems,
    finish: () => resetGlBindings(gl, program),
    assignGlobalUniforms,
  };
}

/**
 * The bezier shader: curved links and their arrowheads.
 *
 * One interleaved vertex buffer plus a 32-bit index buffer, which is why it requests
 * `OES_element_index_uint` — a dense chart's curves exceed 65k indices, and without the extension the
 * draw silently wraps.
 *
 * `DYNAMIC_DRAW` rather than `STATIC_DRAW` here and in the line shader: these two buffers are rebuilt
 * whenever anything about a link changes, which on a chart with animation is most frames.
 *
 * @param {WebGLRenderingContext} gl
 */
export function createBezierShader(gl) {
  const stride = BEZIER_VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT;
  let program;
  let lastCamera;

  if (!gl.bezierShader) {
    const vertexShader = compileShader(gl, 'line-bezier-vertex', gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, 'line-fragment', gl.FRAGMENT_SHADER);
    program = linkShaderPair(gl, vertexShader, fragmentShader);
    gl.bezierShader = { vertexShader, fragmentShader, program };
  }
  program = gl.bezierShader.program;
  gl.getExtension('OES_element_index_uint');

  const attributes = {
    p0: gl.getAttribLocation(program, 'a_p0'),
    p1: gl.getAttribLocation(program, 'a_p1'),
    p2: gl.getAttribLocation(program, 'a_p2'),
    p3: gl.getAttribLocation(program, 'a_p3'),
    width: gl.getAttribLocation(program, 'a_width'),
    flowVelocity: gl.getAttribLocation(program, 'a_flowVelocity'),
    colour: gl.getAttribLocation(program, 'a_colour'),
    colour2: gl.getAttribLocation(program, 'a_colour2'),
    core: gl.getAttribLocation(program, 'a_core'),
    type: gl.getAttribLocation(program, 'a_lineType'),
    shadowColour: gl.getAttribLocation(program, 'a_hitTestColour'),
  };
  const uniforms = {
    hitTest: gl.getUniformLocation(program, 'u_hitTest'),
    zoom: gl.getUniformLocation(program, 'u_zoom'),
    transform: gl.getUniformLocation(program, 'u_transform'),
    resolution: gl.getUniformLocation(program, 'u_resolution'),
    shadowType: gl.getUniformLocation(program, 'u_shadowType'),
    gradientStartFraction: gl.getUniformLocation(program, 'u_gradientStartFraction'),
    time: gl.getUniformLocation(program, 'u_time'),
    adaptiveStyling: gl.getUniformLocation(program, 'u_adaptiveStyling'),
  };

  function assignGlobalUniforms(width, height, pixelRatio, isShadowPass, options, timestamp) {
    gl.useProgram(program);
    gl.uniform3f(uniforms.resolution, width, height, pixelRatio);
    gl.uniform1f(uniforms.hitTest, isShadowPass ? 1 : 0);
    gl.uniform1f(uniforms.adaptiveStyling, adaptiveStylingFlag(options));
    gl.uniform1f(uniforms.gradientStartFraction, gradientStartFor(isShadowPass, options));
    gl.uniform1f(uniforms.time, timestamp);
  }

  function assignLayerUniforms(layer, camera) {
    gl.uniform1f(uniforms.shadowType, 0 | layer.shadowType);
    if (camera !== lastCamera) {
      gl.uniformMatrix4fv(uniforms.transform, false, camera.get());
      gl.uniform1f(uniforms.zoom, camera.getZoomLevel());
      // RECOVERED; see the module comment.
      lastCamera = camera;
    }
  }

  function createBuffers(buffers) {
    if (!buffers.elementBuffer) buffers.elementBuffer = gl.createBuffer();
    if (!buffers.indexBuffer) buffers.indexBuffer = gl.createBuffer();
  }

  function bindAttributes(buffers) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.elementBuffer);
    Object.values(attributes).forEach(location => gl.enableVertexAttribArray(location));
    gl.vertexAttribPointer(attributes.p0, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(attributes.p1, 2, gl.FLOAT, false, stride, 8);
    gl.vertexAttribPointer(attributes.p2, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribPointer(attributes.p3, 2, gl.FLOAT, false, stride, 24);
    gl.vertexAttribPointer(attributes.width, 1, gl.FLOAT, false, stride, 32);
    gl.vertexAttribPointer(attributes.flowVelocity, 1, gl.FLOAT, false, stride, 36);
    // Signed bytes: the core attribute carries offsets that go negative.
    gl.vertexAttribPointer(attributes.core, 4, gl.BYTE, false, stride, 40);
    gl.vertexAttribPointer(attributes.colour, 4, gl.UNSIGNED_BYTE, false, stride, 44);
    gl.vertexAttribPointer(attributes.colour2, 4, gl.UNSIGNED_BYTE, false, stride, 48);
    gl.vertexAttribPointer(attributes.shadowColour, 3, gl.UNSIGNED_BYTE, false, stride, 52);
    gl.vertexAttribPointer(attributes.type, 1, gl.UNSIGNED_BYTE, false, stride, 55);
  }

  /**
   * Uploads the vertex and index data.
   *
   * `needsResize` is cleared **inside** the index branch rather than after both, so the vertex data
   * above it still sees the flag. The caller clears it again unconditionally, which makes this write
   * redundant — but only given that ordering, so it is transcribed rather than tidied.
   */
  function uploadData(layer, buffers) {
    if (layer.alwaysUpdate || 0 !== layer.rebuildBuffers) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.elementBuffer);
      uploadBuffer(
        gl, buffers.needsResize, buffers.elementData, gl.DYNAMIC_DRAW,
      );
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indexBuffer);
      if (buffers.needsResize) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.elementIndex, gl.DYNAMIC_DRAW);
        buffers.needsResize = false;
      } else {
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, buffers.elementIndex);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
  }

  /** Curve bodies plus three indices per arrowhead triangle. */
  function draw(buffers) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indexBuffer);
    const count = buffers.totalnumOfVertices + 3 * buffers.numOfArrowheads;
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
  }

  function drawItems(layer, buffers, camera) {
    gl.useProgram(program);
    unbindBuffers(gl);
    assignLayerUniforms(layer, camera);
    createBuffers(buffers);
    uploadData(layer, buffers);
    buffers.needsResize = false;
    bindAttributes(buffers);
    draw(buffers);
    unbindBuffers(gl);
  }

  return {
    drawItems,
    finish: () => resetGlBindings(gl, program),
    assignGlobalUniforms,
  };
}

/**
 * The line shader: straight links and their arrowheads.
 *
 * Structurally the bezier shader with a narrower vertex. It carries one extra uniform,
 * `u_viewIndependent`, set from the layer's `useView` — screen-space chrome must not have its stroke
 * width scaled by the zoom, and this is the flag that tells the vertex shader so.
 *
 * @param {WebGLRenderingContext} gl
 */
export function createLineShader(gl) {
  const stride = LINE_VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT;
  let program;
  let lastCamera;

  if (!gl.lineShader) {
    const vertexShader = compileShader(gl, 'line-vertex', gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, 'line-fragment', gl.FRAGMENT_SHADER);
    program = linkShaderPair(gl, vertexShader, fragmentShader);
    gl.lineShader = { vertexShader, fragmentShader, program };
  }
  program = gl.lineShader.program;
  gl.getExtension('OES_standard_derivatives');
  gl.getExtension('OES_element_index_uint');

  const attributes = {
    position1: gl.getAttribLocation(program, 'a_position1'),
    position2: gl.getAttribLocation(program, 'a_position2'),
    position3: gl.getAttribLocation(program, 'a_position3'),
    colour: gl.getAttribLocation(program, 'a_colour'),
    colour2: gl.getAttribLocation(program, 'a_colour2'),
    vertexInfo: gl.getAttribLocation(program, 'a_vertexInfo'),
    shadowColour: gl.getAttribLocation(program, 'a_hitTestColour'),
    type: gl.getAttribLocation(program, 'a_lineType'),
  };
  const uniforms = {
    hitTest: gl.getUniformLocation(program, 'u_hitTest'),
    zoom: gl.getUniformLocation(program, 'u_zoom'),
    transform: gl.getUniformLocation(program, 'u_transform'),
    resolution: gl.getUniformLocation(program, 'u_resolution'),
    shadowType: gl.getUniformLocation(program, 'u_shadowType'),
    viewIndependent: gl.getUniformLocation(program, 'u_viewIndependent'),
    gradientStartFraction: gl.getUniformLocation(program, 'u_gradientStartFraction'),
    time: gl.getUniformLocation(program, 'u_time'),
    adaptiveStyling: gl.getUniformLocation(program, 'u_adaptiveStyling'),
  };

  function assignGlobalUniforms(width, height, pixelRatio, isShadowPass, options, timestamp) {
    gl.useProgram(program);
    gl.uniform3f(uniforms.resolution, width, height, pixelRatio);
    gl.uniform1f(uniforms.hitTest, isShadowPass ? 1 : 0);
    gl.uniform1f(uniforms.adaptiveStyling, adaptiveStylingFlag(options));
    gl.uniform1f(uniforms.gradientStartFraction, gradientStartFor(isShadowPass, options));
    gl.uniform1f(uniforms.time, timestamp);
  }

  function assignLayerUniforms(layer, camera) {
    gl.uniform1f(uniforms.shadowType, 0 | layer.shadowType);
    gl.uniform1f(uniforms.viewIndependent, layer.useView ? 0 : 1);
    if (camera !== lastCamera) {
      gl.uniformMatrix4fv(uniforms.transform, false, camera.get());
      gl.uniform1f(uniforms.zoom, camera.getZoomLevel());
      lastCamera = camera;
    }
  }

  function createBuffers(buffers) {
    if (!buffers.elementBuffer) buffers.elementBuffer = gl.createBuffer();
    if (!buffers.indexBuffer) buffers.indexBuffer = gl.createBuffer();
  }

  function bindAttributes(buffers) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.elementBuffer);
    Object.values(attributes).forEach(location => gl.enableVertexAttribArray(location));
    gl.vertexAttribPointer(attributes.position1, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(attributes.position2, 2, gl.FLOAT, false, stride, 8);
    gl.vertexAttribPointer(attributes.position3, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribPointer(attributes.vertexInfo, 4, gl.UNSIGNED_BYTE, false, stride, 24);
    gl.vertexAttribPointer(attributes.colour, 4, gl.UNSIGNED_BYTE, false, stride, 28);
    gl.vertexAttribPointer(attributes.colour2, 4, gl.UNSIGNED_BYTE, false, stride, 32);
    gl.vertexAttribPointer(attributes.shadowColour, 3, gl.UNSIGNED_BYTE, false, stride, 36);
    gl.vertexAttribPointer(attributes.type, 1, gl.UNSIGNED_BYTE, false, stride, 39);
  }

  function uploadData(layer, buffers) {
    if (layer.alwaysUpdate || 0 !== layer.rebuildBuffers) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.elementBuffer);
      uploadBuffer(
        gl, buffers.needsResize, buffers.elementData, gl.DYNAMIC_DRAW,
      );
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indexBuffer);
      if (buffers.needsResize) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.elementIndex, gl.DYNAMIC_DRAW);
        buffers.needsResize = false;
      } else {
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, buffers.elementIndex);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
  }

  /** Six indices per line quad, three per arrowhead. */
  function draw(buffers) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indexBuffer);
    const count = 6 * buffers.numOfLines + 3 * buffers.numOfArrowheads;
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
  }

  function drawItems(layer, buffers, camera) {
    gl.useProgram(program);
    unbindBuffers(gl);
    assignLayerUniforms(layer, camera);
    createBuffers(buffers);
    uploadData(layer, buffers);
    buffers.needsResize = false;
    bindAttributes(buffers);
    draw(buffers);
    unbindBuffers(gl);
  }

  return {
    drawItems,
    finish: () => resetGlBindings(gl, program),
    assignGlobalUniforms,
  };
}

/**
 * The triangle shader: node bodies, rectangles, text, images and icons.
 *
 * The largest of the five, and the only one that samples textures. Four attribute buffers, eight
 * texture units, and the widest uniform set.
 *
 * ### It takes the *scene*, not the GL context
 * Unlike the other four factories, this one is constructed with the scene object and reads `scene.gl`
 * itself. Worth stating because it silently breaks a caller that passes the context: `gl.gl` is
 * `undefined` and the first `getUniformLocation` throws. The renderer core's call site is
 * `createTriangleShader(scene)` while its four siblings get `gl`.
 *
 * @param {object} scene the scene state, whose `gl` is the context
 */
export function createTriangleShader(scene) {
  const gl = scene.gl;
  let program;
  let lastCamera;

  const positionStride = TRIANGLE_POSITION_FLOATS * Float32Array.BYTES_PER_ELEMENT;
  const textureStride = TRIANGLE_TEXTURE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
  const shadowStride = TRIANGLE_SHADOW_BYTES * Uint8Array.BYTES_PER_ELEMENT;
  const colourStride = TRIANGLE_COLOUR_BYTES * Uint8Array.BYTES_PER_ELEMENT;

  if (!gl.triangleShader) {
    const vertexShader = compileShader(gl, 'triangle-vertex', gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, 'triangle-fragment', gl.FRAGMENT_SHADER);
    program = linkShaderPair(gl, vertexShader, fragmentShader);
    gl.triangleShader = { vertexShader, fragmentShader, program };
  }
  program = gl.triangleShader.program;

  const uniforms = {
    transform: gl.getUniformLocation(program, 'u_transform'),
    textures: gl.getUniformLocation(program, 'u_image[0]'),
    resolution: gl.getUniformLocation(program, 'u_resolution'),
    hitTest: gl.getUniformLocation(program, 'u_hitTest'),
    shadowType: gl.getUniformLocation(program, 'u_shadowType'),
    zoom: gl.getUniformLocation(program, 'u_zoom'),
    anchorTexture: gl.getUniformLocation(program, 'u_anchorTexture'),
    anchorTextureSize: gl.getUniformLocation(program, 'u_anchorTextureSize'),
    useAnchor: gl.getUniformLocation(program, 'u_useAnchor'),
    viewIndependent: gl.getUniformLocation(program, 'u_viewIndependent'),
    adaptiveStyling: gl.getUniformLocation(program, 'u_adaptiveStyling'),
  };
  const attributes = {
    position: gl.getAttribLocation(program, 'a_position'),
    anchor: gl.getAttribLocation(program, 'a_anchor'),
    startAngle: gl.getAttribLocation(program, 'a_startAngle'),
    endAngle: gl.getAttribLocation(program, 'a_endAngle'),
    circleRadius: gl.getAttribLocation(program, 'a_circleRadius'),
    width: gl.getAttribLocation(program, 'a_width'),
    colour: gl.getAttribLocation(program, 'a_colour'),
    textCoord: gl.getAttribLocation(program, 'a_texCoord'),
    vertexIndex: gl.getAttribLocation(program, 'a_vertexIndex'),
    shadowColour: gl.getAttribLocation(program, 'a_hitTestColour'),
    textureBank: gl.getAttribLocation(program, 'a_textureBank'),
    cornerRadii: gl.getAttribLocation(program, 'a_cornerRadii'),
    textHeight: gl.getAttribLocation(program, 'a_textHeight'),
  };

  /**
   * Per-frame uniforms, including the sampler unit assignments.
   *
   * The sampler array is bound to units 0-6 and the anchor texture to 7 on every frame rather than
   * once at construction. Redundant on the face of it — sampler uniforms are program state — and kept
   * because two renderers sharing one context share the *program* too, so whichever drew last owns
   * the assignments.
   */
  function assignGlobalUniforms(
    width, height, pixelRatio, isShadowPass, floatTexture, useAnchor, options,
  ) {
    gl.useProgram(program);
    gl.uniform3f(uniforms.resolution, width, height, pixelRatio);
    gl.uniform1f(uniforms.hitTest, isShadowPass ? 1 : 0);
    gl.uniform1iv(uniforms.textures, [0, 1, 2, 3, 4, 5, 6]);
    gl.uniform1i(uniforms.anchorTexture, ANCHOR_TEXTURE_UNIT);
    gl.uniform1f(uniforms.anchorTextureSize, floatTexture.size);
    gl.uniform1i(uniforms.useAnchor, useAnchor ? 1 : 0);
    gl.uniform1f(uniforms.adaptiveStyling, adaptiveStylingFlag(options));
  }

  function assignLayerUniforms(layer, camera) {
    gl.uniform1f(uniforms.shadowType, 0 | layer.shadowType);
    gl.uniform1f(uniforms.viewIndependent, layer.useView ? 0 : 1);
    if (camera !== lastCamera) {
      gl.uniformMatrix4fv(uniforms.transform, false, camera.get());
      gl.uniform1f(uniforms.zoom, camera.getZoomLevel());
      lastCamera = camera;
    }
  }

  /**
   * Uploads an atlas to a texture unit, creating the texture on first use or on request.
   *
   * Two upload paths, and they differ in every parameter that matters:
   *
   * - **float data** (`atlas.data`): a single-channel `LUMINANCE`/`FLOAT` texture with `NEAREST`
   *   filtering, no premultiply, and no mipmaps. This is the anchor texture — a data table, not an
   *   image, so any filtering would interpolate between unrelated values.
   * - **an image** (`atlas.img`): `RGB` or `RGBA` depending on whether the atlas needs alpha,
   *   premultiplied, mipmapped, and `LINEAR_MIPMAP_LINEAR`. Glyphs and images are minified far more
   *   often than magnified, so the mipmap chain is what keeps small text legible.
   *
   * Both paths drop their source (`data`/`img`) afterwards, which is the only reason a chart with many
   * large images does not hold two copies of each — one in the texture and one in a canvas.
   */
  function uploadTexture(atlas, unit) {
    gl.activeTexture(gl[`TEXTURE${unit}`]);
    if (!atlas.texture || atlas.rebuild) {
      atlas.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (atlas.data) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(
          gl.TEXTURE_2D, 0, gl.LUMINANCE, atlas.size, atlas.size, 0,
          gl.LUMINANCE, gl.FLOAT, atlas.data,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        atlas.data = undefined;
      } else {
        const format = atlas.alphaChannel ? gl.RGBA : gl.RGB;
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, format, gl.UNSIGNED_BYTE, atlas.img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        atlas.img = undefined;
      }
      atlas.rebuild = false;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    }
  }

  /** Binds all eight units, in the order the sampler array expects. */
  function bindTextures(textAtlas, fontIconAtlas, imageAtlases, anchorTexture) {
    for (let index = 0, count = textAtlas.atlases.length; index < count; index++) {
      uploadTexture(textAtlas.atlases[index], index);
    }
    if (fontIconAtlas) uploadTexture(fontIconAtlas, FONT_ICON_UNIT);
    for (let index = 0, count = imageAtlases.length; index < count; index++) {
      uploadTexture(imageAtlases[index], index + IMAGE_ATLAS_FIRST_UNIT);
    }
    uploadTexture(anchorTexture, ANCHOR_TEXTURE_UNIT);
  }

  function createBuffers(layer) {
    const buffers = layer.triangleBuffers;
    if (!buffers.positionBuffer) buffers.positionBuffer = gl.createBuffer();
    if (!buffers.textureBuffer) buffers.textureBuffer = gl.createBuffer();
    if (!buffers.colourBuffer) buffers.colourBuffer = gl.createBuffer();
    if (!buffers.shadowBuffer) buffers.shadowBuffer = gl.createBuffer();
  }

  function bindShadow(layer) {
    const buffers = layer.triangleBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.shadowBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.shadowData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.shadowColour);
    gl.enableVertexAttribArray(attributes.vertexIndex);
    gl.vertexAttribPointer(attributes.shadowColour, 3, gl.UNSIGNED_BYTE, false, shadowStride, 0);
    gl.vertexAttribPointer(attributes.vertexIndex, 1, gl.UNSIGNED_BYTE, false, shadowStride, 3);
  }

  function bindTextureAttributes(layer) {
    const buffers = layer.triangleBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.textureBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.textureData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.textCoord);
    gl.enableVertexAttribArray(attributes.textureBank);
    gl.enableVertexAttribArray(attributes.circleRadius);
    gl.enableVertexAttribArray(attributes.startAngle);
    gl.enableVertexAttribArray(attributes.endAngle);
    gl.enableVertexAttribArray(attributes.cornerRadii);
    gl.enableVertexAttribArray(attributes.textHeight);
    gl.vertexAttribPointer(attributes.textCoord, 4, gl.FLOAT, false, textureStride, 0);
    gl.vertexAttribPointer(attributes.textureBank, 2, gl.FLOAT, false, textureStride, 16);
    gl.vertexAttribPointer(attributes.circleRadius, 1, gl.FLOAT, false, textureStride, 24);
    gl.vertexAttribPointer(attributes.startAngle, 1, gl.FLOAT, false, textureStride, 28);
    gl.vertexAttribPointer(attributes.endAngle, 1, gl.FLOAT, false, textureStride, 32);
    gl.vertexAttribPointer(attributes.cornerRadii, 4, gl.FLOAT, false, textureStride, 36);
    gl.vertexAttribPointer(attributes.textHeight, 1, gl.FLOAT, false, textureStride, 52);
  }

  function bindColours(layer) {
    const buffers = layer.triangleBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.colourBuffer);
    if (layer.alwaysUpdate || 2 === layer.rebuildBuffers) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.colourData, gl.STATIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.colour);
    gl.vertexAttribPointer(attributes.colour, 4, gl.UNSIGNED_BYTE, false, colourStride, 0);
  }

  /**
   * Positions upload on a full rebuild, on `alwaysUpdate`, or on a *move* when the layer uses absolute
   * positioning.
   *
   * That last clause is the one worth noting: an anchored layer's positions are relative to an anchor
   * the shader resolves from the anchor texture, so moving it needs no upload at all. Only a layer
   * positioned absolutely has to re-send its vertices when it moves.
   */
  function bindPositions(layer) {
    const buffers = layer.triangleBuffers;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.positionBuffer);
    if (2 === layer.rebuildBuffers
      || layer.alwaysUpdate
      || (1 === layer.rebuildBuffers && layer.useAbsolutePosition)) {
      uploadBuffer(
        gl, buffers.needsResize, buffers.positionData, gl.DYNAMIC_DRAW,
      );
    }
    gl.enableVertexAttribArray(attributes.position);
    gl.enableVertexAttribArray(attributes.width);
    gl.enableVertexAttribArray(attributes.anchor);
    gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, positionStride, 0);
    gl.vertexAttribPointer(attributes.width, 1, gl.FLOAT, false, positionStride, 8);
    gl.vertexAttribPointer(attributes.anchor, 1, gl.FLOAT, false, positionStride, 12);
  }

  function drawItems(layer, textAtlas, fontIconAtlas, imageAtlases, anchorTexture, camera) {
    gl.useProgram(program);
    assignLayerUniforms(layer, camera);
    createBuffers(layer);
    bindShadow(layer);
    bindTextureAttributes(layer);
    bindColours(layer);
    bindPositions(layer);
    layer.triangleBuffers.needsResize = false;
    bindTextures(textAtlas, fontIconAtlas, imageAtlases, anchorTexture);
    gl.drawArrays(gl.TRIANGLES, 0, 3 * layer.triangleBuffers.numOfTriangles);
  }

  return {
    drawItems,
    finish: () => resetGlBindings(gl, program),
    assignGlobalUniforms,
  };
}

/**
 * The render-to-texture shader: composites an offscreen framebuffer onto the current target.
 *
 * The simplest of the five — a full-screen quad, one sampler, one alpha and one background colour. It
 * has **no `assignGlobalUniforms`**, because it has no per-frame state to receive, and the renderer
 * core correspondingly never calls one on it. It is also the one shader whose `finish` the core never
 * calls, though its program is still deleted; transcribed as found.
 *
 * The default quad covers the whole viewport in clip space with matching texture coordinates. Callers
 * compositing an inset — the overview — pass their own.
 *
 * ### RECOVERED: the background colour, from the decoder table
 * The artifact reads
 *
 *     gl.uniform4f(uniforms.backgroundColour, "combo", "getGraphEngine", "graph", "map")
 *
 * — corruption signature 12, decoder-table words standing in for arguments. The table in `GAPS.md`
 * gives `"combo"` = `n[0]`, `"getGraphEngine"` = `n[1]`, `"graph"` = `n[2]` and `"map"` = `n[3]`,
 * where `n` is this function's second parameter, defaulting to `new Uint8Array([0, 0, 0, 0])`. So the
 * call is the four channels of that array, which is exactly what a `uniform4f` for a colour wants and
 * exactly what the default's shape implies. Fully determined; this site was already decoded in
 * `GAPS.md` and is now used.
 *
 * @param {WebGLRenderingContext} gl
 */
export function createRenderToTextureShader(gl) {
  let program;

  if (!gl.rttShader) {
    const vertexShader = compileShader(gl, 'renderToTexture-vertex', gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, 'renderToTexture-fragment', gl.FRAGMENT_SHADER);
    program = linkShaderPair(gl, vertexShader, fragmentShader);
    gl.rttShader = { vertexShader, fragmentShader, program };
  }
  program = gl.rttShader.program;

  /** Two triangles covering clip space, as `x, y, u, v` per vertex. */
  const fullScreenQuad = new Float32Array([
    -1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1,
    -1, 1, 0, 1, 1, -1, 1, 0, 1, 1, 1, 1,
  ]);
  const quadBuffer = gl.createBuffer();
  const attributes = {
    position: gl.getAttribLocation(program, 'a_position'),
    textCoord: gl.getAttribLocation(program, 'a_texCoord'),
  };
  const uniforms = {
    globalAlpha: gl.getUniformLocation(program, 'u_globalAlpha'),
    backgroundColour: gl.getUniformLocation(program, 'u_backgroundColour'),
    textures: gl.getUniformLocation(program, 'u_image'),
  };

  function bindQuad(quad) {
    const stride = 4 * Float32Array.BYTES_PER_ELEMENT;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(attributes.position);
    gl.enableVertexAttribArray(attributes.textCoord);
    gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(attributes.textCoord, 2, gl.FLOAT, false, stride, 8);
  }

  function bindTexture(texture, unit) {
    gl.activeTexture(gl[`TEXTURE${unit}`]);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  /** RECOVERED from the decoder table; see the function comment. */
  function assignUniforms(alpha, backgroundColour = new Uint8Array([0, 0, 0, 0])) {
    gl.uniform1f(uniforms.globalAlpha, alpha);
    gl.uniform4f(
      uniforms.backgroundColour,
      backgroundColour[0], backgroundColour[1], backgroundColour[2], backgroundColour[3],
    );
  }

  function drawItems(alpha, texture, quad, backgroundColour) {
    gl.useProgram(program);
    assignUniforms(alpha, backgroundColour);
    bindQuad(quad || fullScreenQuad);
    bindTexture(texture, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  return {
    drawItems,
    finish: () => resetGlBindings(gl, program),
  };
}
