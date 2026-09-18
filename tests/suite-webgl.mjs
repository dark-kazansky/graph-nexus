/**
 * Persisted suite for the WebGL rendering stack:
 *
 *   webglQuadPacking.js  webglLineWriters.js  webglPrimitiveWriters.js  webglShaders.js
 *   webglRendererCore.js webglRenderer.js     webglAtlasLayers.js       shaderProgram.js
 *   textureAtlas.js      atlasGlyphs.js
 *
 * Everything in this stack is arithmetic that nothing else checks: a vertex writer that puts a float
 * one slot out, or a stride that disagrees with the shader's attribute pointer, produces geometry
 * rather than an error. So the assertions here are *exact* — offsets, per-vertex counts, winding
 * order, uv rectangles — not "looks plausible".
 *
 * Three kinds of harness are used, and the choice is forced by the layer:
 *
 *  - **pure buffer writers** (`webglQuadPacking`, `webglLineWriters`, `webglPrimitiveWriters`) get
 *    plain typed arrays plus a cursor object, and every assertion reads the array back;
 *  - **GL consumers** (`shaderProgram`, `webglShaders`, `webglRendererCore`, `webglRenderer`) get a
 *    recording fake context: every call is appended to a log and the assertions read the log. That is
 *    the only way to check a `vertexAttribPointer` stride, since nothing observable comes back;
 *  - **atlas packers** (`textureAtlas`, `webglAtlasLayers`, the text-atlas half of
 *    `webglPrimitiveWriters`) get canvas/2d-context doubles, and the invariants asserted are the ones
 *    a packer can violate silently: regions inside the texture, regions not overlapping, one entry per
 *    distinct glyph key.
 *
 * DOM and `atob` stubs are installed **before** the dynamic imports, because several modules in the
 * graph touch `document` while being evaluated and `compileShader` decodes base64 at call time.
 *
 * Defects and oddities pinned below rather than fixed in src/ (each is asserted at the block that
 * finds it):
 *
 *  1. `webglRendererCore.finish(true)` deletes four programs — arc, line, rtt, triangle — and **never
 *     the bezier program**. Pinned in the core block.
 *  2. `packTriangle` reads `shapeList.positionIndex[-1]` for an un-anchored primitive and writes
 *     `undefined`, i.e. `NaN`, into the position buffer. Documented in src/ as known; asserted here.
 *  3. `writeLineVertices` never writes byte 27 of its 40-byte vertex. Asserted as *unchanged*, so a
 *     later "tidy-up" that zeroes it fails this suite.
 *  4. `shouldRebuildItem` decrements `dirty` on every call including when it already answered true,
 *     and runs negative without clamping.
 *  5. `atlasGlyphs`' missing-glyph set records emoji too, so the text atlas packs entries that
 *     `getGlyphsFromText` never looks up.
 *  6. `buildFontIconAtlas` writes `fillStyle` twice, the first write dead; and lets the last cell of a
 *     row hang half a cell past the right edge (by design — only the centre is sampled).
 *
 * Run: node tests/suite-webgl.mjs
 */
import assert from 'node:assert';

/* ===================================================================== stubs */

/** A recording 2d context double. `measureText` is linear in length, so widths are predictable. */
function make2dContext(canvas) {
  const calls = [];
  const context = {
    canvas,
    calls,
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    globalCompositeOperation: '',
    fillRect(...args) { calls.push(['fillRect', ...args]); },
    fillText(...args) { calls.push(['fillText', ...args, this.fillStyle, this.font]); },
    drawImage(...args) { calls.push(['drawImage', ...args]); },
    /**
     * 10px per code point for every family but one.
     *
     * `AtlasWideProbe` measures twelve times wider. Real font metrics do differ by family, and a
     * double that ignores its own `font` cannot witness *which* family a measurement was taken in —
     * which is exactly what the font-icon atlas's `request.ff || iconFontFamily` fallback needs. No
     * other fixture names that family, so every existing width stays at the predictable 10px.
     */
    measureText(text) {
      const perCodePoint = this.font.includes('AtlasWideProbe') ? 120 : 10;
      return { width: perCodePoint * [...String(text)].length };
    },
    getImageData() { return { data: new Uint8ClampedArray(4) }; },
    putImageData() {},
    clearRect() {},
    save() {},
    restore() {},
  };
  return context;
}

/** The fake GL context the current `document.createElement('canvas')` should hand out. */
let currentGlContext = null;

function makeCanvas() {
  let width = 0;
  const canvas = {
    id: '',
    height: 0,
    style: {},
    parentNode: null,
    // Assigning `width` on a real canvas RESETS its 2d context state — that is the whole reason
    // `renderGlyphToCanvas` sets the font twice. The double models the reset, because otherwise the
    // second assignment is unobservable and a "tidy-up" that deleted it would pass this suite.
    get width() { return width; },
    set width(value) {
      width = value;
      if (this._2d) {
        // Back to the spec defaults, which is what makes the difference visible: `font` has a default
        // nothing here would set on purpose, while `fillStyle` defaults to black — so a lost
        // `fillStyle` write is invisible and a lost `font` write is not.
        this._2d.font = '10px sans-serif';
        this._2d.fillStyle = '#000000';
      }
    },
    /**
     * Records `(kind, attributes)` for every request.
     *
     * The context attributes are the only observable of `createContext`'s attribute object, and every
     * one of them is a deliberate choice the module comment defends at length — `depth: false` because
     * draw order is the only ordering used, `antialias: false` because every edge is either
     * shader-antialiased or deliberately hard. Without recording them all four are unobservable and
     * flipping any one survives.
     */
    contextRequests: [],
    getContext(kind, attributes) {
      this.contextRequests.push([kind, attributes]);
      if (kind === '2d') {
        if (!this._2d) this._2d = make2dContext(this);
        return this._2d;
      }
      return currentGlContext;
    },
  };
  return canvas;
}

const createdCanvases = [];
/**
 * Every node `createDebugCanvas` appends to the document body.
 *
 * Recorded because `show` is the only argument of that call with a visible effect, and the atlas
 * packers pass it differently for real banks and for 1x1 padding placeholders. Without this the
 * difference is unobservable.
 */
const bodyAppends = [];
globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement(tag) {
    if (tag === 'canvas') {
      const canvas = makeCanvas();
      createdCanvases.push(canvas);
      return canvas;
    }
    return { style: {}, innerText: '', className: '', offsetHeight: 200, appendChild() {} };
  },
  getElementById() { return null; },
  getElementsByTagName() {
    return [{ appendChild(node) { bodyAppends.push(node); }, removeChild() {} }];
  },
};
globalThis.window = {
  devicePixelRatio: 1,
  getComputedStyle: () => ({ getPropertyValue: () => '', width: '', height: '' }),
};

/**
 * A recording WebGL context double.
 *
 * Unknown SCREAMING_CASE property reads resolve to the property name, so every GL enum is a distinct
 * token without enumerating them; ordinary property reads fall through, which matters because the
 * shader factories cache their programs as `gl.arcShader` and must see `undefined` first.
 */
function makeGl(options = {}) {
  const log = [];
  let nextId = 1;
  const attribLocations = new Map();
  const base = {
    log,
    compileOk: options.compileOk !== false,
    linkOk: options.linkOk !== false,
    extensions: options.extensions || {},
    drawingBufferWidth: options.width || 800,
    drawingBufferHeight: options.height || 600,
    /** Every recorded call of one name, as an array of argument arrays. */
    opsOf(name) { return log.filter(entry => entry[0] === name).map(entry => entry.slice(1)); },
    countOf(name) { return log.filter(entry => entry[0] === name).length; },

    createShader(type) { log.push(['createShader', type]); return { kind: 'shader', type, id: nextId++ }; },
    shaderSource(shader, source) { log.push(['shaderSource', shader, source]); },
    compileShader(shader) { log.push(['compileShader', shader]); },
    getShaderParameter(shader) { return this.compileOk; },
    getShaderInfoLog() { return 'SHADER_LOG'; },
    deleteShader(shader) { log.push(['deleteShader', shader]); },

    createProgram() { log.push(['createProgram']); return { kind: 'program', id: nextId++ }; },
    attachShader(program, shader) { log.push(['attachShader', program, shader]); },
    linkProgram(program) { log.push(['linkProgram', program]); },
    getProgramParameter() { return this.linkOk; },
    getProgramInfoLog() { return 'PROGRAM_LOG'; },
    deleteProgram(program) { log.push(['deleteProgram', program]); },
    useProgram(program) { log.push(['useProgram', program]); },

    getAttribLocation(program, name) {
      if (!attribLocations.has(name)) attribLocations.set(name, attribLocations.size);
      return attribLocations.get(name);
    },
    /**
     * The attribute name a location came from.
     *
     * Needed because `vertexAttribPointer`'s first argument is an opaque integer, and an assertion that
     * drops it cannot tell `a_colour` from `a_colour2` — the two differ only in which slot they point
     * at, which is exactly the mistake this layer can make.
     */
    attribName(location) {
      for (const [name, index] of attribLocations) if (index === location) return name;
      return `?${location}`;
    },
    getUniformLocation(program, name) { return `u:${name}`; },

    uniform1f(...a) { log.push(['uniform1f', ...a]); },
    uniform1i(...a) { log.push(['uniform1i', ...a]); },
    uniform1iv(...a) { log.push(['uniform1iv', ...a]); },
    uniform3f(...a) { log.push(['uniform3f', ...a]); },
    uniform4f(...a) { log.push(['uniform4f', ...a]); },
    uniformMatrix4fv(...a) { log.push(['uniformMatrix4fv', ...a]); },

    createBuffer() { log.push(['createBuffer']); return { kind: 'buffer', id: nextId++ }; },
    bindBuffer(...a) { log.push(['bindBuffer', ...a]); },
    bufferData(...a) { log.push(['bufferData', ...a]); },
    bufferSubData(...a) { log.push(['bufferSubData', ...a]); },
    enableVertexAttribArray(...a) { log.push(['enableVertexAttribArray', ...a]); },
    vertexAttribPointer(...a) { log.push(['vertexAttribPointer', ...a]); },
    drawArrays(...a) { log.push(['drawArrays', ...a]); },
    drawElements(...a) { log.push(['drawElements', ...a]); },

    createTexture() { log.push(['createTexture']); return { kind: 'texture', id: nextId++ }; },
    bindTexture(...a) { log.push(['bindTexture', ...a]); },
    deleteTexture(...a) { log.push(['deleteTexture', ...a]); },
    activeTexture(...a) { log.push(['activeTexture', ...a]); },
    pixelStorei(...a) { log.push(['pixelStorei', ...a]); },
    texParameteri(...a) { log.push(['texParameteri', ...a]); },
    texImage2D(...a) { log.push(['texImage2D', ...a]); },
    generateMipmap(...a) { log.push(['generateMipmap', ...a]); },

    createFramebuffer() { log.push(['createFramebuffer']); return { kind: 'fb', id: nextId++ }; },
    createRenderbuffer() { log.push(['createRenderbuffer']); return { kind: 'rb', id: nextId++ }; },
    bindFramebuffer(...a) { log.push(['bindFramebuffer', ...a]); },
    bindRenderbuffer(...a) { log.push(['bindRenderbuffer', ...a]); },
    deleteFramebuffer(...a) { log.push(['deleteFramebuffer', ...a]); },
    deleteRenderbuffer(...a) { log.push(['deleteRenderbuffer', ...a]); },
    renderbufferStorage(...a) { log.push(['renderbufferStorage', ...a]); },
    framebufferTexture2D(...a) { log.push(['framebufferTexture2D', ...a]); },
    framebufferRenderbuffer(...a) { log.push(['framebufferRenderbuffer', ...a]); },
    checkFramebufferStatus() { return 'FRAMEBUFFER_COMPLETE'; },

    viewport(...a) { log.push(['viewport', ...a]); },
    blendFunc(...a) { log.push(['blendFunc', ...a]); },
    enable(...a) { log.push(['enable', ...a]); },
    disable(...a) { log.push(['disable', ...a]); },
    clear(...a) { log.push(['clear', ...a]); },
    clearColor(...a) { log.push(['clearColor', ...a]); },
    scissor(...a) { log.push(['scissor', ...a]); },
    flush() { log.push(['flush']); },
    finish() { log.push(['finish']); },
    readPixels(...a) { log.push(['readPixels', ...a]); },
    getError() { return 0; },
    getParameter(parameter) {
      log.push(['getParameter', parameter]);
      if (parameter === 'MAX_RENDERBUFFER_SIZE') return options.maxRenderbufferSize || 8192;
      return 4096;
    },
    getExtension(name) {
      log.push(['getExtension', name]);
      return Object.prototype.hasOwnProperty.call(this.extensions, name)
        ? this.extensions[name]
        : null;
    },
  };
  return new Proxy(base, {
    get(target, property) {
      if (property in target) return target[property];
      if (typeof property === 'string' && /^[A-Z][A-Z0-9_]*$/.test(property)) return property;
      return undefined;
    },
  });
}

/**
 * The GL call log as an ORDERED script, with every argument rendered readably.
 *
 * `gl.opsOf(name)` — used throughout the blocks below — filters the log to one call name, which throws
 * away the interleaving. That is a filter on the observable surface, and a whole class of defect hides
 * behind it: a bind that happens after the pointer that needs it, an upload ordered after the attribute
 * set-up, a `needsResize` cleared before the upload that reads it. None of those change any single
 * call's arguments, so every per-name assertion passes.
 *
 * Attribute locations are resolved back to their GLSL names, because the raw integers cannot separate
 * `a_colour` from `a_colour2`.
 *
 * @param {object} gl the recording context
 * @param {string[]} [only] restrict to these call names
 */
function glScript(gl, only) {
  const render = value => {
    if (value === null) return 'null';
    if (ArrayBuffer.isView(value)) return `${value.constructor.name}[${value.length}]`;
    if (value && typeof value === 'object') {
      if (value.kind) return `${value.kind}#${value.id}`;
      if (value.tag) return `<${value.tag}>`;
      return `{${Object.keys(value).join(',')}}`;
    }
    return value;
  };
  return gl.log
    .filter(entry => !only || only.includes(entry[0]))
    .map((entry) => {
      const [name, ...args] = entry;
      if (name === 'vertexAttribPointer' || name === 'enableVertexAttribArray') {
        return [name, gl.attribName(args[0]), ...args.slice(1).map(render)];
      }
      return [name, ...args.map(render)];
    });
}

/* =================================================================== imports */

const quadPacking = await import('../src/webgl/webglQuadPacking.js');
const lineWriters = await import('../src/webgl/webglLineWriters.js');
const primitiveWriters = await import('../src/webgl/webglPrimitiveWriters.js');
const shaders = await import('../src/webgl/webglShaders.js');
const shaderProgramModule = await import('../src/webgl/shaderProgram.js');
const rendererCoreModule = await import('../src/webgl/webglRendererCore.js');
const rendererModule = await import('../src/webgl/webglRenderer.js');
const atlasLayers = await import('../src/webgl/webglAtlasLayers.js');
const textureAtlasModule = await import('../src/webgl/textureAtlas.js');
const atlasGlyphsModule = await import('../src/webgl/atlasGlyphs.js');
const { SHADER_SOURCES } = await import('../src/data/shaderSources.js');
// For the overview backdrop: the renderer copies the cached channel array before forcing its alpha, and
// the only way to see that it did is to ask the cache afterwards.
const { toRgbaChannelsCached } = await import('../src/core/color.js');
const { LinkShape } = await import('../src/core/constants.js');

const {
  shouldRebuildItem, shadowColourFor, writeQuadColours, writeQuadShadow, writeQuadPositions,
  writeQuadTexture, packQuad, packCircle, writeArcShadow, writeArcCore, writeArcPositions,
  writeArcColours, packArc, packArcPrimitive,
  ARC_SEGMENTS, ARC_SEGMENT_VERTICES, DEFAULT_ARC_COLOUR, LINE_TYPE,
  OPAQUE_WHITE, QUAD_VERTICES, TRANSPARENT_BLACK, TRANSPARENT_WHITE,
} = quadPacking;

/* ================================================================= harnesses */

/** Triangle-buffer double: the four attribute groups plus the two cursors' skip helpers. */
function makeTriangleBuffers(quads = 8) {
  const buffers = {
    positionData: new Float32Array(quads * 6 * shaders.TRIANGLE_POSITION_FLOATS),
    positionIndex: 0,
    colourData: new Uint8Array(quads * 6 * shaders.TRIANGLE_COLOUR_BYTES),
    colourIndex: 0,
    shadowData: new Uint8Array(quads * 6 * shaders.TRIANGLE_SHADOW_BYTES),
    shadowIndex: 0,
    textureData: new Float32Array(quads * 6 * shaders.TRIANGLE_TEXTURE_FLOATS),
    textureIndex: 0,
    skips: 0,
    skipManyCalls: [],
    skip() {
      this.skips += 1;
      this.positionIndex += 6 * shaders.TRIANGLE_POSITION_FLOATS;
    },
    skipMany(count) {
      this.skipManyCalls.push(count);
      this.positionIndex += 6 * shaders.TRIANGLE_POSITION_FLOATS * count;
    },
  };
  return buffers;
}

/** Arc-buffer double, sized for `primitives` arcs of 24 vertices each. */
function makeArcBuffers(primitives = 4) {
  const vertices = primitives * ARC_SEGMENTS * ARC_SEGMENT_VERTICES;
  return {
    positionData: new Float32Array(vertices * shaders.ARC_POSITION_FLOATS),
    positionIndex: 0,
    colourData: new Uint8Array(vertices * shaders.ARC_COLOUR_BYTES),
    colourIndex: 0,
    shadowData: new Uint8Array(vertices * shaders.ARC_SHADOW_BYTES),
    shadowIndex: 0,
    coreData: new Float32Array(vertices * shaders.ARC_CORE_FLOATS),
    coreIndex: 0,
    skips: 0,
    skip() { this.skips += 1; this.positionIndex += 6 * shaders.ARC_POSITION_FLOATS * ARC_SEGMENTS; },
  };
}

/**
 * Interleaved element-buffer double: one `ArrayBuffer` seen as floats and as bytes, exactly as the
 * line and bezier writers assume.
 */
function makeElementBuffers(floats = 8192, indices = 4096) {
  const backing = new ArrayBuffer(floats * 4);
  return {
    elementData: new Float32Array(backing),
    elementIntegerData: new Uint8Array(backing),
    elementIndex: new Uint32Array(indices),
    elementDataIndex: 0,
    elementIndexIndex: 0,
    elementMappingIndex: 0,
    skips: 0,
    skip() { this.skips += 1; },
  };
}

/** A layer double carrying whichever buffer families a test needs. */
function makeLayer(overrides = {}) {
  return {
    triangleBuffers: makeTriangleBuffers(),
    arcBuffers: makeArcBuffers(),
    lineBuffers: makeElementBuffers(),
    bezierBuffers: makeElementBuffers(),
    useAbsolutePosition: false,
    useView: true,
    shadowType: 0,
    rebuildBuffers: 2,
    alwaysUpdate: false,
    ...overrides,
  };
}

/** A shape list with an anchor buffer, for the anchored-position paths. */
function makeShapeList(anchorData = [7, 11, 0], slotOffset = 0) {
  const data = new Float32Array(16);
  data.set(anchorData, slotOffset);
  return {
    positionIndex: [slotOffset],
    anchorBuffer: { getData: () => data },
    isHitTested: true,
    dirty: 0,
  };
}

const camera = () => ({
  matrix: new Float32Array(16),
  get() { return this.matrix; },
  getZoomLevel() { return 2; },
});

console.log('suite-webgl: harnesses ready');

/* ============================================ 1. webglQuadPacking: constants */

{
  // The counts below are the contract the whole stack is built on: a quad is SIX vertices (two
  // triangles, no index buffer) and an arc is FOUR spans of six. Every buffer size, skip stride and
  // draw count downstream is derived from these three numbers, so they are asserted literally.
  assert.strictEqual(QUAD_VERTICES, 6, 'a quad is two triangles, not four indexed corners');
  assert.strictEqual(ARC_SEGMENT_VERTICES, 6, 'each arc segment is itself a quad');
  assert.strictEqual(ARC_SEGMENTS, 4, 'an arc is subdivided four ways');
  assert.deepStrictEqual(TRANSPARENT_BLACK, [0, 0, 0, 0]);
  assert.deepStrictEqual(OPAQUE_WHITE, [255, 255, 255, 255]);
  assert.deepStrictEqual(TRANSPARENT_WHITE, [255, 255, 255, 0]);
  assert.deepStrictEqual(DEFAULT_ARC_COLOUR, [145, 146, 149, 255]);
  // LINE_TYPE starts at 2 because the fragment shader reserves 0 (unset) and 1 (solid), and tests
  // `>= 1.5` for "dashed or beyond" and `>= 5` for an arrowhead. Shifting these silently restyles
  // every link in the library.
  assert.deepStrictEqual(LINE_TYPE, { dashed: 2, dotted: 3, flow: 4 });
  assert.ok(LINE_TYPE.dashed > 1.5, 'dashed must clear the shader\'s dashed-or-beyond threshold');
  assert.ok(LINE_TYPE.flow < 5, 'and no style may reach the arrowhead range');
}

/* --------------------------------------------------- shouldRebuildItem */

{
  // DEFECT 4, pinned. `dirty` is decremented on EVERY call — including the calls that already
  // answered true for another reason — and is never clamped, so it runs negative. That makes it a
  // countdown of frames, not a flag, and a caller that read it as a flag would be wrong.
  const item = { itemPrimitives: { dirty: 2 } };
  assert.strictEqual(shouldRebuildItem(item, false, 0), true, 'dirty > 0 qualifies');
  assert.strictEqual(item.itemPrimitives.dirty, 1, 'and the counter is spent');
  assert.strictEqual(shouldRebuildItem(item, false, 0), true);
  assert.strictEqual(item.itemPrimitives.dirty, 0);
  assert.strictEqual(shouldRebuildItem(item, false, 0), false, 'zero no longer qualifies');
  assert.strictEqual(item.itemPrimitives.dirty, -1, 'and it keeps going negative, unclamped');

  const clean = { itemPrimitives: { dirty: 0 } };
  assert.strictEqual(shouldRebuildItem(clean, false, 2), true, 'level 2 is a full rebuild');
  assert.strictEqual(clean.itemPrimitives.dirty, -1, 'which still spends a tick');
  assert.strictEqual(shouldRebuildItem(clean, true, 0), true, 'force qualifies on its own');
  assert.strictEqual(shouldRebuildItem({ itemPrimitives: { dirty: 0 } }, false, 1), false,
    'level 1 alone is a move, not a rebuild');
}

/* ------------------------------------------------------ shadowColourFor */

{
  // The shadow pass encodes an item id as a colour, so a primitive that must not be clickable has to
  // write TRANSPARENT_BLACK rather than be skipped: its vertices exist either way and would otherwise
  // carry whatever the buffer last held — i.e. some other item's id.
  const hitTested = { itemPrimitives: { isHitTested: true }, webglShadowColour: [1, 2, 3, 4] };
  assert.deepStrictEqual(shadowColourFor(hitTested), [1, 2, 3, 4]);
  assert.strictEqual(
    shadowColourFor({ itemPrimitives: { isHitTested: false }, webglShadowColour: [1, 2, 3, 4] }),
    TRANSPARENT_BLACK, 'not hit-tested writes transparent, by identity with the shared constant',
  );
  assert.strictEqual(
    shadowColourFor({ itemPrimitives: { isHitTested: true } }), TRANSPARENT_BLACK,
    'and so does a hit-tested primitive with no encoded colour',
  );
  assert.strictEqual(shadowColourFor({}), TRANSPARENT_BLACK, 'no itemPrimitives at all is safe');
}

/* ------------------------------------------------------ writeQuadColours */

{
  const buffers = makeTriangleBuffers(2);
  writeQuadColours(buffers, [10, 20, 30, 200], 0.5);
  assert.strictEqual(buffers.colourIndex, 24, '6 vertices x 4 bytes, exactly one quad');
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 4;
    // The colour is constant across the quad and only the ALPHA is scaled: that is how a ghosting or
    // background fade is applied without recomputing a colour per frame.
    assert.deepStrictEqual(
      [...buffers.colourData.slice(at, at + 4)], [10, 20, 30, 100],
      `vertex ${vertex} carries the same rgb with alpha scaled`,
    );
  }
  // A second quad continues from the cursor rather than restarting, which is what keeps a layer's
  // primitives at stable buffer offsets across frames.
  writeQuadColours(buffers, null, 1);
  assert.strictEqual(buffers.colourIndex, 48);
  assert.deepStrictEqual([...buffers.colourData.slice(24, 28)], [255, 255, 255, 255],
    'an absent colour falls back to OPAQUE_WHITE');
}

/* ------------------------------------------------------- writeQuadShadow */

{
  const buffers = makeTriangleBuffers(2);
  writeQuadShadow(buffers, [9, 8, 7]);
  assert.strictEqual(buffers.shadowIndex, 24, '6 vertices x 4 bytes');
  // THE WINDING ORDER, and the load-bearing assertion of this file. The fourth byte is the corner
  // number, and its sequence 0,1,2,2,1,3 is what the fragment shader uses to recover which corner it
  // is shading. It also pins the vertex order every other writer here follows: top-left, top-right,
  // bottom-left, bottom-left, top-right, bottom-right.
  const corners = [];
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 4;
    assert.deepStrictEqual([...buffers.shadowData.slice(at, at + 3)], [9, 8, 7],
      'the hit-test colour is RGB only — three channels, because the shadow framebuffer is RGB');
    corners.push(buffers.shadowData[at + 3]);
  }
  assert.deepStrictEqual(corners, [0, 1, 2, 2, 1, 3], 'the shared winding, byte for byte');
  writeQuadShadow(buffers, null);
  assert.deepStrictEqual([...buffers.shadowData.slice(24, 27)], [0, 0, 0],
    'an absent shadow colour is transparent black');
}

/* ----------------------------------------------------- writeQuadPositions */

{
  const buffers = makeTriangleBuffers(2);
  // Unanchored: corners are written axis-aligned and the anchor offset is the -1 sentinel, which the
  // vertex shader tests as `anchor > -1`.
  writeQuadPositions(buffers, 10, 20, 30, 40, 3, -1, makeShapeList(), false);
  assert.strictEqual(buffers.positionIndex, 24, '6 vertices x 4 floats (x, y, width, anchor)');
  const expected = [
    [10, 20], [30, 20], [10, 40], [10, 40], [30, 20], [30, 40],
  ];
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 4;
    assert.deepStrictEqual(
      [buffers.positionData[at], buffers.positionData[at + 1]], expected[vertex],
      `vertex ${vertex} follows the same winding as the shadow buffer's corner numbers`,
    );
    assert.strictEqual(buffers.positionData[at + 2], 3, 'width is per-vertex and constant');
    assert.strictEqual(buffers.positionData[at + 3], -1, '-1 means "no anchor"');
  }
}

{
  // ABSOLUTE but UNANCHORED. The fixture above turns absolute positioning off, so nothing else here
  // covers this combination — and an absolute layer holds plenty of unanchored primitives (the chart
  // background, for one). The outcome must be the axis-aligned path: -1 is the sentinel for "no
  // anchor", not a slot to look up.
  //
  // Worth knowing while reading `writeQuadPositions`: relaxing its `anchorSlot > -1` to `>= -1` is
  // BEHAVIOURALLY EQUIVALENT, and this block cannot fail on it. `transformRectByAnchor` writes the
  // four axis-aligned corners first and only then returns early on `slot <= -1`, so the sentinel slot
  // produces the same eight scratch values the else-branch would; and the else-branch's own
  // `anchorSlot > -1` test would leave `anchorOffset` at -1 regardless. The guard is a shortcut, not
  // a correctness barrier. Asserted here for the values, not as a mutation kill.
  const buffers = makeTriangleBuffers(2);
  writeQuadPositions(buffers, 10, 20, 30, 40, 3, -1, makeShapeList(), true);
  const expected = [[10, 20], [30, 20], [10, 40], [10, 40], [30, 20], [30, 40]];
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 4;
    assert.deepStrictEqual([buffers.positionData[at], buffers.positionData[at + 1]],
      expected[vertex], `vertex ${vertex} is written axis-aligned, not transformed`);
    assert.strictEqual(buffers.positionData[at + 3], -1, 'and still reports no anchor');
  }
}

{
  // Anchored but NOT absolute: the shader resolves the position, so the anchor's buffer offset goes
  // into every vertex and the corners stay axis-aligned. This is why panning an anchored layer needs
  // no vertex upload at all.
  const buffers = makeTriangleBuffers(2);
  const shapeList = makeShapeList([0, 0, 0], 4);
  shapeList.positionIndex = [4];
  writeQuadPositions(buffers, 0, 0, 2, 2, 1, 0, shapeList, false);
  for (let vertex = 0; vertex < 6; vertex++) {
    assert.strictEqual(buffers.positionData[vertex * 4 + 3], 4,
      'the anchor slot resolves to its buffer offset');
  }
  assert.strictEqual(buffers.positionData[0], 0, 'and the corner is untransformed');
}

{
  // Anchored AND absolute: `transformRectByAnchor` rotates and translates on the CPU, and the anchor
  // offset stays -1 to mean "already positioned". Checked against a quarter turn, where the numbers
  // are exact enough to compare after rounding.
  const buffers = makeTriangleBuffers(2);
  const angle = Math.PI / 2;
  const shapeList = makeShapeList([100, 200, angle], 0);
  writeQuadPositions(buffers, 0, 0, 10, 4, 1, 0, shapeList, true);
  const round = value => Math.round(value * 1e6) / 1e6;
  // (x, y) -> (x cos + y sin + ax, y cos - x sin + ay) with angle negated inside the transform.
  assert.deepStrictEqual([round(buffers.positionData[0]), round(buffers.positionData[1])],
    [100, 200], 'the first corner lands on the anchor');
  assert.deepStrictEqual([round(buffers.positionData[4]), round(buffers.positionData[5])],
    [100, 210], 'and the top-right corner has rotated a quarter turn');
  for (let vertex = 0; vertex < 6; vertex++) {
    assert.strictEqual(buffers.positionData[vertex * 4 + 3], -1,
      'a CPU-transformed vertex must report -1, or the shader would transform it twice');
  }
}

/* ------------------------------------------------------ writeQuadTexture */

{
  const buffers = makeTriangleBuffers(2);
  writeQuadTexture(
    buffers, 0.1, 0.2, 0.3, 0.4, 1, 2, 3, 4,
    5, 6, 7, 8, 9, [11, 12, 13, 14], 15,
  );
  assert.strictEqual(buffers.textureIndex, 84, '6 vertices x 14 floats — the widest attribute group');
  assert.strictEqual(shaders.TRIANGLE_TEXTURE_FLOATS, 14,
    'and 14 is the stride the triangle shader declares, so the two layouts agree');
  // Only the first four floats vary, and they vary as TWO PAIRS: (u, z) switch on left/right and
  // (v, w) on top/bottom. Everything from float 4 on is per-primitive.
  const varying = [
    [0.1, 0.2, 1, 2], [0.3, 0.2, 3, 2], [0.1, 0.4, 1, 4],
    [0.1, 0.4, 1, 4], [0.3, 0.2, 3, 2], [0.3, 0.4, 3, 4],
  ];
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 14;
    const slice = [...buffers.textureData.slice(at, at + 4)].map(v => Math.round(v * 10) / 10);
    assert.deepStrictEqual(slice, varying[vertex], `vertex ${vertex}'s two interpolated pairs`);
    assert.deepStrictEqual([...buffers.textureData.slice(at + 4, at + 14)],
      [5, 6, 7, 8, 9, 11, 12, 13, 14, 15],
      'bank, radius, both angles, four corner radii and text height are constant per quad');
  }
}

/* ---------------------------------------------------------------- packQuad */

{
  // A circle is not tessellated: it is one quad the fragment shader rounds off, which is why radius
  // and both angles are vertex attributes rather than geometry.
  const layer = makeLayer();
  packQuad(
    100, 200, 10, [1, 2, 3, 255], [4, 5, 6], 2, 0.5, 0.5,
    layer, makeShapeList(), 1, false, 2, 0.25, 1.75, false, -1,
  );
  const buffers = layer.triangleBuffers;
  assert.strictEqual(buffers.positionIndex, 24, 'one quad of positions');
  assert.strictEqual(buffers.textureIndex, 84, 'one quad of texture attributes');
  // The quad is the circle's bounding box: centre minus radius, side = diameter.
  assert.deepStrictEqual([buffers.positionData[0], buffers.positionData[1]], [90, 190]);
  assert.deepStrictEqual([buffers.positionData[20], buffers.positionData[21]], [110, 210]);
  assert.strictEqual(buffers.positionData[2], 2, 'a solid border keeps its width positive');
  assert.strictEqual(buffers.textureData[6], 10, 'the radius rides in texture slot 6');
  assert.strictEqual(buffers.textureData[7], 0.25, 'startAngle in slot 7');
  assert.strictEqual(buffers.textureData[8], 1.75, 'endAngle in slot 8');
}

{
  // A dashed border is signalled to the shader as a NEGATIVE width — there is no separate attribute.
  const layer = makeLayer();
  packQuad(0, 0, 5, [1, 1, 1, 1], null, 3, 0.5, 0.5, layer, makeShapeList(),
    1, false, 2, null, null, true, -1);
  assert.strictEqual(layer.triangleBuffers.positionData[2], -3, 'dashed negates the width');
}

{
  // THE CIRCLE PATH'S CONSTANT TEXTURE SLOTS, on an ASYMMETRIC uv pair.
  //
  // Every caller of `packQuad` in src/ passes `0.5, 0.5` for the uv pair, so `halfU` and `halfV` are
  // interchangeable throughout and a crossed argument is invisible. `packQuad` is exported and taking
  // it directly with two different values is what separates them. The rest of the group is the
  // circle reading `writeQuadTexture` documents: a constant uv, `0,0 -> 1,1` as the size pair so
  // `.zw` interpolates to the corner, and `-1, -1` in the bank slots because there is no atlas.
  const layer = makeLayer();
  packQuad(0, 0, 5, [1, 2, 3, 255], null, 3, 0.25, 0.75, layer, makeShapeList(),
    1, false, 2, null, null, false, -1);
  const texture = layer.triangleBuffers.textureData;
  const sizePairs = [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]];
  for (let vertex = 0; vertex < 6; vertex++) {
    const at = vertex * 14;
    assert.deepStrictEqual([texture[at], texture[at + 1]], [0.25, 0.75],
      `vertex ${vertex} carries the uv pair unswapped and constant across the quad`);
    assert.deepStrictEqual([texture[at + 2], texture[at + 3]], sizePairs[vertex],
      'while the size pair interpolates 0,0 -> 1,1 in the shared winding');
    assert.deepStrictEqual([texture[at + 4], texture[at + 5]], [-1, -1],
      'both bank slots are -1: a circle samples no atlas');
    // Null angles fall back to 0, not to 1 — a full disc, not a hairline wedge. Nothing else here
    // passes null angles AND reads the slots back.
    assert.deepStrictEqual([texture[at + 7], texture[at + 8]], [0, 0], 'absent angles are zero');
    assert.deepStrictEqual([...texture.slice(at + 9, at + 13)], [0, 0, 0, 0],
      'and a circle has no corner radii');
  }
  // An absent shadow colour becomes OPAQUE_WHITE here — `packQuad` is the one site that does not fall
  // back to TRANSPARENT_BLACK. Transcribed as found, and pinned because the two fallbacks differ.
  assert.deepStrictEqual([...layer.triangleBuffers.shadowData.slice(0, 4)], [255, 255, 255, 0],
    'packQuad\'s own shadow fallback is opaque white, unlike every other writer\'s');
}

{
  // No colour means a DEGENERATE quad, not a skipped one: radius and border are zeroed so the shader
  // draws nothing, while the six vertices still consume their slots. Skipping instead would shift
  // every later primitive in the buffer.
  const layer = makeLayer();
  packQuad(50, 50, 20, null, null, 4, 0.5, 0.5, layer, makeShapeList(),
    1, false, 2, null, null, false, -1);
  const buffers = layer.triangleBuffers;
  assert.strictEqual(buffers.positionIndex, 24, 'the slots are still consumed');
  assert.strictEqual(buffers.textureData[6], 0, 'the radius is forced to zero');
  assert.strictEqual(buffers.positionData[2], 0, 'and so is the border width');
  assert.deepStrictEqual([buffers.positionData[0], buffers.positionData[1]], [50, 50],
    'the quad collapses to the centre point');
  assert.deepStrictEqual([...buffers.colourData.slice(0, 4)], [255, 255, 255, 255],
    'and an absent colour still writes OPAQUE_WHITE into the colour buffer');
}

{
  // The two write conditions are INDEPENDENT, and that split is what makes panning cheap: at level 1
  // with an absolute layer, positions are rewritten and the appearance groups are not.
  const layer = makeLayer({ useAbsolutePosition: true });
  packQuad(1, 2, 3, [1, 2, 3, 4], null, 0, 0.5, 0.5, layer, makeShapeList(),
    1, false, 1, null, null, false, -1);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24, 'positions move');
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0, 'colours do not');
  assert.strictEqual(layer.triangleBuffers.textureIndex, 0, 'nor texture attributes');

  const anchored = makeLayer({ useAbsolutePosition: false });
  packQuad(1, 2, 3, [1, 2, 3, 4], null, 0, 0.5, 0.5, anchored, makeShapeList(),
    1, false, 1, null, null, false, -1);
  assert.strictEqual(anchored.triangleBuffers.positionIndex, 0,
    'an anchored layer writes nothing at all on a move — the anchor texture carries it');
}

/* -------------------------------------------------------------- packCircle */

{
  // Fill and border are SEPARATE quads, so a node's content can be drawn between them. Each is
  // guarded independently, and whichever is absent is `skip()`ped so later primitives keep their
  // offsets.
  const both = makeLayer();
  packCircle(true, both, {
    isFilled: true, borderWidth: 2, borderStyle: 'dashed', x: 0, y: 0, r: 4,
    webglFillColour: [1, 1, 1, 255], webglBorderColour: [2, 2, 2, 255],
    itemPrimitives: makeShapeList(), anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(both.triangleBuffers.positionIndex, 48, 'two quads: fill then border');
  assert.strictEqual(both.triangleBuffers.positionData[26], -2,
    'and the border quad carries a negative width, because "dashed" maps above 1');
  // WHICH COLOUR GOES TO WHICH QUAD. The two quads' colours are the only thing distinguishing them
  // apart from the width, and nothing above read them back — so the fill quad drawing the border
  // colour, or either quad drawing the other's, was invisible.
  assert.deepStrictEqual([...both.triangleBuffers.colourData.slice(0, 4)], [1, 1, 1, 255],
    'the first quad is the FILL, and carries webglFillColour');
  assert.deepStrictEqual([...both.triangleBuffers.colourData.slice(24, 28)], [2, 2, 2, 255],
    'the second is the BORDER, and carries webglBorderColour');
  // And the fill quad passes a border width of 0, not the circle's: a fill has no stroke. Read off
  // the first quad's third position float, where `packQuad` puts the signed border.
  assert.strictEqual(both.triangleBuffers.positionData[2], 0,
    'the fill quad is passed a zero border width regardless of the circle\'s');

  const fillOnly = makeLayer();
  packCircle(true, fillOnly, {
    isFilled: true, borderWidth: 0, x: 0, y: 0, r: 4, webglFillColour: [1, 1, 1, 255],
    itemPrimitives: makeShapeList(), anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(fillOnly.triangleBuffers.positionIndex, 24, 'no border, one quad');

  // AN UNRECOGNISED BORDER STYLE IS SOLID. The dashed test reads `(LINE_TYPE[style] || 0) > 1`, and
  // the `|| 0` is the half of it no fixture above exercises: the styled case is 'dashed' and the
  // unstyled case has no border quad at all. A fallback above 1 would dash every plain border in the
  // library, signalled to the shader as a negated width.
  const plainBorder = makeLayer();
  packCircle(true, plainBorder, {
    isFilled: false, borderWidth: 2, borderStyle: 'nonsense', x: 0, y: 0, r: 4,
    webglBorderColour: [2, 2, 2, 255], itemPrimitives: makeShapeList(), anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(plainBorder.triangleBuffers.positionData[2], 2,
    'an unknown style keeps the width positive — solid, not dashed');
  assert.strictEqual(plainBorder.triangleBuffers.positionIndex, 24,
    'and an unfilled circle emits only its border quad');

  const skipped = makeLayer();
  packCircle(false, skipped, {
    isFilled: true, borderWidth: 1, x: 0, y: 0, r: 4,
    itemPrimitives: makeShapeList(), anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(skipped.triangleBuffers.skips, 2,
    'not writing must skip once per quad that would have been written');
  assert.strictEqual(skipped.triangleBuffers.positionIndex, 48,
    'so the cursor lands exactly where the written version left it');
}

/* ------------------------------------------------------------------- arcs */

{
  const buffers = makeArcBuffers(1);
  writeArcShadow(buffers.shadowData, buffers, 3, 4, 5, LINE_TYPE.dotted);
  assert.strictEqual(buffers.shadowIndex, 96, '24 vertices x 4 bytes');
  for (let vertex = 0; vertex < 24; vertex++) {
    const at = vertex * 4;
    // Unlike a quad's shadow, the fourth byte here is the LINE TYPE, not a corner number: an arc's
    // shader recovers its corner from the core attribute's sign instead.
    assert.deepStrictEqual([...buffers.shadowData.slice(at, at + 4)], [3, 4, 5, 3],
      `arc vertex ${vertex}`);
  }
}

{
  const buffers = makeArcBuffers(1);
  writeArcCore(buffers.coreData, buffers, -0.5);
  assert.strictEqual(buffers.coreIndex, 72, '24 vertices x 3 floats');
  // The encoding: per 1-based segment n, the six vertices get n, n+1, -n, -n, n+1, -(n+1). The shader
  // reads `sign()` for which edge and `abs() - 1` for which segment, so one float carries both.
  const first = [];
  for (let vertex = 0; vertex < 24; vertex++) first.push(buffers.coreData[vertex * 3]);
  assert.deepStrictEqual(first, [
    1, 2, -1, -1, 2, -2,
    2, 3, -2, -2, 3, -3,
    3, 4, -3, -3, 4, -4,
    4, 5, -4, -4, 5, -5,
  ], 'segment index with the edge in its sign');
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.strictEqual(buffers.coreData[vertex * 3 + 1], -0.5, 'the flow offset is uniform');
    assert.strictEqual(buffers.coreData[vertex * 3 + 2], 0,
      'and the third component is deliberately never written — the shader reads only .xy');
  }
}

{
  const buffers = makeArcBuffers(1);
  writeArcPositions(buffers.positionData, buffers, 1, 2, 3, 4, 5, 6);
  assert.strictEqual(buffers.positionIndex, 144, '24 vertices x 6 floats');
  // Every vertex carries the WHOLE arc; the vertex shader works out where each one goes from its core
  // attribute. So there is no per-vertex geometry here at all.
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.deepStrictEqual([...buffers.positionData.slice(vertex * 6, vertex * 6 + 6)],
      [1, 2, 3, 4, 5, 6], `vertex ${vertex} repeats the arc`);
  }
}

{
  const buffers = makeArcBuffers(1);
  writeArcColours(buffers.colourData, buffers, [10, 11, 12, 200], [20, 21, 22, 100], 0.5);
  assert.strictEqual(buffers.colourIndex, 192, '24 vertices x 8 bytes — two RGBA, for the gradient');
  for (let vertex = 0; vertex < 24; vertex++) {
    assert.deepStrictEqual([...buffers.colourData.slice(vertex * 8, vertex * 8 + 8)],
      [10, 11, 12, 100, 20, 21, 22, 50], 'both alphas are scaled, so a gradient fades whole');
  }
  const defaults = makeArcBuffers(1);
  writeArcColours(defaults.colourData, defaults, null, null, 1);
  assert.deepStrictEqual([...defaults.colourData.slice(0, 8)],
    [145, 146, 149, 255, 145, 146, 149, 255],
    'an absent colour falls back to the palette mid grey, and the second to the first');
  // The two halves of that sentence need separating: with BOTH colours absent, "the second defaults
  // to the first" and "the second defaults to the mid grey" give the same eight bytes. Only a present
  // first colour with an absent second tells them apart — and that is the common case, a single
  // -colour arc whose gradient must collapse to flat rather than fade into the palette grey.
  const oneColour = makeArcBuffers(1);
  writeArcColours(oneColour.colourData, oneColour, [10, 11, 12, 200], null, 1);
  assert.deepStrictEqual([...oneColour.colourData.slice(0, 8)],
    [10, 11, 12, 200, 10, 11, 12, 200],
    'an absent second colour repeats the FIRST, not the default');

  // `!= null`, NOT a truthiness test — the distinction the module comment claims, and nothing above
  // could see it: every fixture passes either an array (truthy) or `null`/`undefined` (both null-ish),
  // and those agree under either operator. A falsy non-null value is the only separator. Under
  // `!= null` a `0` is accepted as the colour and its channel reads come back undefined, which the
  // Uint8 view stores as 0; under a truthiness test the palette grey would appear instead. Asserting
  // that the grey does NOT appear is what pins the operator as transcribed.
  const falsyColour = makeArcBuffers(1);
  writeArcColours(falsyColour.colourData, falsyColour, 0, 0, 1);
  assert.deepStrictEqual([...falsyColour.colourData.slice(0, 8)], [0, 0, 0, 0, 0, 0, 0, 0],
    'a falsy non-null colour is honoured as given, not replaced by DEFAULT_ARC_COLOUR');
  assert.notStrictEqual(falsyColour.colourData[0], DEFAULT_ARC_COLOUR[0],
    'so the mid grey must be absent — this is the whole content of `!= null` here');
}

{
  // The recovered colour selection: a NEGATIVE offset exchanges the two colours and negates the flow,
  // which keeps a gradient running source-to-target whichever way the arc bows. If the reconstruction
  // were wrong the arc would render in its hit-test colour, so this is the assertion that pins it.
  const forward = makeArcBuffers(1);
  packArc(forward, 0, 0, 5, +1, 0, 1, [1, 1, 1, 255], [2, 2, 2, 255], [9, 9, 9], 2, 0.25, 1,
    1, false, 2);
  assert.deepStrictEqual([...forward.colourData.slice(0, 8)], [1, 1, 1, 255, 2, 2, 2, 255]);
  assert.strictEqual(forward.coreData[1], 0.25, 'flow runs forward');
  assert.strictEqual(forward.shadowData[0], 9, 'and the shadow colour went to the shadow buffer');

  const reversed = makeArcBuffers(1);
  packArc(reversed, 0, 0, 5, -1, 0, 1, [1, 1, 1, 255], [2, 2, 2, 255], [9, 9, 9], 2, 0.25, 1,
    1, false, 2);
  assert.deepStrictEqual([...reversed.colourData.slice(0, 8)], [2, 2, 2, 255, 1, 1, 1, 255],
    'a negative offset swaps them');
  assert.strictEqual(reversed.coreData[1], -0.25, 'and negates the flow');

  // ZERO OFFSET IS NOT A REVERSAL. The test is `offset < 0`, and only an offset of exactly 0 tells it
  // from `<= 0` — an arc with no bow at all, which is a real case (a link between two nodes at the
  // same depth). It must keep its gradient and flow running source-to-target like any other
  // non-negative offset.
  const flat = makeArcBuffers(1);
  packArc(flat, 0, 0, 5, 0, 0, 1, [1, 1, 1, 255], [2, 2, 2, 255], [9, 9, 9], 2, 0.25, 1,
    1, false, 2);
  assert.deepStrictEqual([...flat.colourData.slice(0, 8)], [1, 1, 1, 255, 2, 2, 2, 255],
    'offset 0 keeps the source order');
  assert.strictEqual(flat.coreData[1], 0.25, 'and the flow direction');

  // THE SHADOW CHANNELS, ON A COLOUR WHOSE CHANNELS DIFFER. `[9, 9, 9]` above is a grey, so the three
  // arguments `packArc` unpacks into `writeArcShadow` are interchangeable — any rotation of them
  // passes. The shadow colour is an ENCODED ITEM ID, so a rotation is a wrong hit-test answer, not a
  // wrong tint.
  const distinct = makeArcBuffers(1);
  packArc(distinct, 0, 0, 5, 1, 0, 1, [1, 1, 1, 255], null, [9, 8, 7], 2, 0, 3, 1, false, 2);
  assert.deepStrictEqual([...distinct.shadowData.slice(0, 4)], [9, 8, 7, 3],
    'red, green, blue, then the line type — unpacked in order');

  // An absent shadow colour is TRANSPARENT_BLACK here, unlike `packQuad`'s opaque white. Both
  // fixtures above pass a colour, so the fallback was never reached at level 2.
  const noShadow = makeArcBuffers(1);
  packArc(noShadow, 0, 0, 5, 1, 0, 1, [1, 1, 1, 255], null, null, 2, 0, 1, 1, false, 2);
  assert.deepStrictEqual([...noShadow.shadowData.slice(0, 3)], [0, 0, 0],
    'an arc with no hit-test colour writes transparent, so it cannot win a hit test');
}

{
  // Level 1 writes positions ONLY, and — unlike packQuad — it is an `else if`, so it does not fall
  // through to the appearance writers. Transcribed as found; asserted so a later refactor cannot
  // quietly turn it into two independent guards.
  const buffers = makeArcBuffers(1);
  packArc(buffers, 1, 2, 3, 1, 0, 1, [1, 1, 1, 1], null, null, 1, 0, 1, 1, false, 1);
  assert.strictEqual(buffers.positionIndex, 144, 'positions move');
  assert.strictEqual(buffers.colourIndex, 0, 'colours do not');
  assert.strictEqual(buffers.shadowIndex, 0, 'nor the shadow ids');
  assert.strictEqual(buffers.coreIndex, 0, 'nor the core data');

  const idle = makeArcBuffers(1);
  packArc(idle, 1, 2, 3, 1, 0, 1, [1, 1, 1, 1], null, null, 1, 0, 1, 1, false, 0);
  assert.strictEqual(idle.positionIndex, 0, 'level 0 writes nothing');

  // `else if`, not a second independent `if` — and FORCE AT LEVEL 1 is the input that shows it. Under
  // two independent guards the full path and the move path both run, so the positions are written
  // TWICE and every later arc in the buffer is displaced by one arc's worth of floats. Level 1 alone
  // cannot see the difference, because then only one guard is true either way.
  const forced = makeArcBuffers(2);
  packArc(forced, 1, 2, 3, 1, 0, 1, [1, 1, 1, 255], null, [9, 8, 7], 1, 0, 1, 1, true, 1);
  assert.strictEqual(forced.positionIndex, 144, 'a forced level-1 arc writes its positions once');
  assert.strictEqual(forced.colourIndex, 192, 'through the full path, which force selects');
}

{
  // A DONUT goes through the quad path (a ring round a node, angular clipping in the shader); a LINK
  // arc goes through the arc path (subdivided, gradients, flow). The skip paths must target DIFFERENT
  // buffers, because the primitive occupies space in whichever one it would have used — getting this
  // wrong shifts every later primitive in the other buffer.
  const donut = makeLayer();
  packArcPrimitive(true, donut, {
    isDonut: true, x: 1, y: 2, r: 3, width: 1, webglColour: [1, 1, 1, 255],
    startAngle: 0.5, endAngle: 2.5, itemPrimitives: makeShapeList(),
  }, 1, false, 2);
  assert.strictEqual(donut.triangleBuffers.positionIndex, 24, 'a donut is one triangle-buffer quad');
  assert.strictEqual(donut.arcBuffers.positionIndex, 0, 'and touches no arc buffer');
  // The four fixed arguments the donut path passes through to `packQuad`, none of which was read back
  // before: the two angles IN ORDER (the fragment shader clips from start to end, so swapping them
  // clips the complement of the ring), `isDashed: false` (a donut's width must stay positive — a
  // negative width is the dashed signal), and anchor slot 0, not the -1 sentinel, because a donut is
  // always positioned by its node's first anchor.
  assert.deepStrictEqual([donut.triangleBuffers.textureData[7], donut.triangleBuffers.textureData[8]],
    [0.5, 2.5], 'startAngle then endAngle');
  assert.strictEqual(donut.triangleBuffers.positionData[2], 1,
    'the ring width stays positive: a donut is never dashed');
  assert.strictEqual(donut.triangleBuffers.positionData[3], 0,
    'and slot 0 resolves to its anchor offset rather than the no-anchor sentinel');

  const link = makeLayer();
  packArcPrimitive(true, link, {
    isDonut: false, x: 1, y: 2, r: 3, offset: 1, startAngle: 0, endAngle: 1,
    webglColour: [1, 1, 1, 255], width: 2, flowVelocity: 0, lineStyle: 'nonsense',
    itemPrimitives: makeShapeList(),
  }, 1, false, 2);
  assert.strictEqual(link.arcBuffers.positionIndex, 144, 'a link arc fills the arc buffers');
  assert.strictEqual(link.arcBuffers.shadowData[3], 1,
    'an unrecognised style falls back to 1 (solid) here, not 0 as the line packer does');
  assert.deepStrictEqual([...link.arcBuffers.colourData.slice(0, 8)],
    [1, 1, 1, 255, 1, 1, 1, 255],
    'an arc link with no second colour repeats its OWN colour, collapsing the gradient to flat');
  // THE TWO FALLBACKS ARE NOT REDUNDANT, and this is the input that shows it. `packArcPrimitive`
  // guards with `webglColour2 || webglColour` while `writeArcColours` guards with `!= null`, so they
  // cover different sets: for `undefined` or `null` they agree (the writer's default is `first`, which
  // is the same array), and the packer's `||` is the ONLY thing standing between a falsy non-nullish
  // second colour and a zeroed gradient half. Drop the `||` chain and the writer waves a `0` straight
  // through, whose channel reads are undefined and land in the Uint8 view as four zero bytes.
  const falsySecond = makeLayer();
  packArcPrimitive(true, falsySecond, {
    isDonut: false, x: 1, y: 2, r: 3, offset: 1, startAngle: 0, endAngle: 1,
    webglColour: [1, 1, 1, 255], webglColour2: 0, width: 2, flowVelocity: 0,
    itemPrimitives: makeShapeList(),
  }, 1, false, 2);
  assert.deepStrictEqual([...falsySecond.arcBuffers.colourData.slice(0, 8)],
    [1, 1, 1, 255, 1, 1, 1, 255],
    'a falsy second colour is replaced by the first HERE, because the writer would not catch it');
  // With a real second colour the chain must not collapse the other way.
  const gradient = makeLayer();
  packArcPrimitive(true, gradient, {
    isDonut: false, x: 1, y: 2, r: 3, offset: 1, startAngle: 0, endAngle: 1,
    webglColour: [1, 1, 1, 255], webglColour2: [2, 3, 4, 255], width: 2, flowVelocity: 0,
    itemPrimitives: makeShapeList(),
  }, 1, false, 2);
  assert.deepStrictEqual([...gradient.arcBuffers.colourData.slice(0, 8)],
    [1, 1, 1, 255, 2, 3, 4, 255], 'a present second colour is passed through untouched');

  const skippedDonut = makeLayer();
  packArcPrimitive(false, skippedDonut, { isDonut: true }, 1, false, 2);
  assert.strictEqual(skippedDonut.triangleBuffers.skips, 1, 'a skipped donut skips a quad');
  assert.strictEqual(skippedDonut.arcBuffers.skips, 0);

  const skippedLink = makeLayer();
  packArcPrimitive(false, skippedLink, { isDonut: false }, 1, false, 2);
  assert.strictEqual(skippedLink.arcBuffers.skips, 1, 'a skipped link arc skips an arc');
  assert.strictEqual(skippedLink.triangleBuffers.skips, 0);
}
console.log('suite-webgl: quad packing ok');

/* ============================================ 2. shaderProgram + source table */

{
  // SOURCE TABLE INTEGRITY. Eight sources, and every one of the five programs the renderer builds must
  // find both halves of its pair. A missing key is not a graceful failure: `compileShader` does
  // `atob(undefined)`, which throws a DOMException rather than naming the shader.
  const keys = Object.keys(SHADER_SOURCES);
  assert.strictEqual(keys.length, 8, 'eight GLSL blobs');
  const programPairs = {
    arc: ['line-arc-vertex', 'line-fragment'],
    bezier: ['line-bezier-vertex', 'line-fragment'],
    line: ['line-vertex', 'line-fragment'],
    triangle: ['triangle-vertex', 'triangle-fragment'],
    renderToTexture: ['renderToTexture-vertex', 'renderToTexture-fragment'],
  };
  const decoded = new Map();
  for (const key of keys) {
    const source = SHADER_SOURCES[key];
    assert.strictEqual(typeof source, 'string', `${key} is a string`);
    assert.ok(source.length > 0, `${key} is non-empty`);
    const glsl = atob(source);
    assert.ok(glsl.includes('void main('), `${key} decodes to GLSL with an entry point`);
    assert.ok(/vertex$/.test(key) ? glsl.includes('gl_Position') : glsl.includes('gl_FragColor')
      || glsl.includes('discard'), `${key} writes the output its stage owns`);
    // Uniqueness matters both ways: a duplicated blob would mean two programs sharing a stage by
    // accident, and the table is generated, so a copy-paste slip is the plausible failure.
    for (const [otherKey, otherGlsl] of decoded) {
      assert.notStrictEqual(glsl, otherGlsl, `${key} and ${otherKey} are distinct sources`);
    }
    decoded.set(key, glsl);
  }
  for (const [name, [vertex, fragment]] of Object.entries(programPairs)) {
    assert.ok(SHADER_SOURCES[vertex], `${name} has a vertex source`);
    assert.ok(SHADER_SOURCES[fragment], `${name} has a fragment source`);
    assert.notStrictEqual(vertex, fragment, `${name}'s two stages are different keys`);
  }
  // The three curve programs deliberately SHARE one fragment shader — that is why the arc, bezier and
  // line vertex shaders all emit the same varyings.
  assert.strictEqual(programPairs.arc[1], programPairs.line[1]);
  assert.strictEqual(programPairs.bezier[1], programPairs.line[1]);
  // And the triangle fragment shader is the only one declaring the sampler array the atlases bind to.
  assert.ok(decoded.get('triangle-fragment').includes('u_image[7]'),
    'seven samplers, matching the [0..6] array the triangle shader uploads');
}

{
  const gl = makeGl();
  const shader = shaderProgramModule.compileShader(gl, 'line-vertex', gl.VERTEX_SHADER);
  assert.strictEqual(shader.type, 'VERTEX_SHADER', 'the requested stage reaches createShader');
  const [[, source]] = gl.opsOf('shaderSource');
  assert.strictEqual(source, atob(SHADER_SOURCES['line-vertex']),
    'the table is base64 and is decoded before the driver sees it');
  assert.strictEqual(gl.countOf('compileShader'), 1);
  assert.strictEqual(gl.countOf('deleteShader'), 0, 'a good compile leaks nothing and deletes nothing');
}

{
  // Both failure paths read the log, THEN delete, THEN throw. The order is load-bearing:
  // getShaderInfoLog on a deleted shader returns nothing useful, so a delete-first version would
  // report an empty driver log — the only diagnostic a GLSL failure gives.
  const gl = makeGl({ compileOk: false });
  assert.throws(
    () => shaderProgramModule.compileShader(gl, 'line-vertex', gl.VERTEX_SHADER),
    /^Error: Error in shader: SHADER_LOG$/,
    'the driver log is carried in the message',
  );
  assert.strictEqual(gl.countOf('deleteShader'), 1, 'and the failed shader is not leaked');
  const order = gl.log.map(entry => entry[0]);
  assert.ok(order.indexOf('deleteShader') > order.indexOf('compileShader'));
}

{
  const gl = makeGl();
  const vertex = { kind: 'shader', id: 'v' };
  const fragment = { kind: 'shader', id: 'f' };
  const program = shaderProgramModule.linkProgram(gl, [vertex, fragment]);
  assert.deepStrictEqual(gl.opsOf('attachShader').map(args => args[1]), [vertex, fragment],
    'every shader in the list is attached, in order');
  assert.strictEqual(gl.countOf('linkProgram'), 1);
  assert.strictEqual(program.kind, 'program');

  const paired = shaderProgramModule.linkShaderPair(makeGl(), vertex, fragment);
  // The wrapper records both shaders ON the program, which is how the renderer core later finds them:
  // it deletes programs off the GL object and the shaders hang off the programs.
  assert.strictEqual(paired.vertexShader, vertex);
  assert.strictEqual(paired.fragmentShader, fragment);
}

{
  const gl = makeGl({ linkOk: false });
  assert.throws(
    () => shaderProgramModule.linkProgram(gl, []),
    // No space after the colon — the artifact's message, and the shader message above has one.
    /^Error: Error in program linking:PROGRAM_LOG$/,
  );
  assert.strictEqual(gl.countOf('deleteProgram'), 1, 'a failed program is deleted before throwing');
}

{
  // `useProgram` first is not redundant: the unbinding below applies to whatever program is current,
  // so selecting the one being finished is what makes THIS shader's state the state that gets cleared.
  // A shader that left its vertex buffer bound would leave the next shader's attribute pointers
  // reading from it — wrong geometry, no error.
  const gl = makeGl();
  const program = { kind: 'program' };
  shaderProgramModule.resetGlBindings(gl, program);
  assert.deepStrictEqual(gl.log.map(entry => [entry[0], entry[1], entry[2]]), [
    ['useProgram', program, undefined],
    ['bindBuffer', 'ARRAY_BUFFER', null],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', null],
    ['bindRenderbuffer', 'RENDERBUFFER', null],
    ['bindFramebuffer', 'FRAMEBUFFER', null],
  ], 'select, then clear all four bindings');
}

{
  // WHICH ENUM, IN WHICH ARGUMENT SLOT, AND WHETHER THE LOG IS STILL READABLE.
  //
  // The shared `makeGl` double answers `getShaderParameter`/`getProgramParameter` from a flag and
  // ignores both arguments, and returns a constant info log forever. That makes four real defects
  // invisible to every block above: querying COMPILE_STATUS where LINK_STATUS belongs (and the
  // reverse), passing the enum and the object the wrong way round, and deleting the object *before*
  // reading its log — which on a real driver yields an empty diagnostic, the single thing a GLSL
  // failure gives you. So this block wraps the same double with a driver-faithful status query and a
  // log that goes dark once the object is deleted, and asserts against that.
  const strictGl = (options = {}) => {
    const gl = makeGl(options);
    let shaderDeleted = false;
    let programDeleted = false;
    // A real driver returns the compile status only for COMPILE_STATUS on a shader object, in that
    // order. Anything else is a query about something the caller did not mean to ask about.
    gl.getShaderParameter = (object, parameter) => (
      object && object.kind === 'shader' && parameter === 'COMPILE_STATUS' ? gl.compileOk : false
    );
    gl.getProgramParameter = (object, parameter) => (
      object && object.kind === 'program' && parameter === 'LINK_STATUS' ? gl.linkOk : false
    );
    gl.getShaderInfoLog = () => (shaderDeleted ? '' : 'SHADER_LOG');
    gl.getProgramInfoLog = () => (programDeleted ? '' : 'PROGRAM_LOG');
    const { deleteShader, deleteProgram } = gl;
    gl.deleteShader = (shader) => { shaderDeleted = true; deleteShader.call(gl, shader); };
    gl.deleteProgram = (program) => { programDeleted = true; deleteProgram.call(gl, program); };
    return gl;
  };

  // A healthy compile must not throw. It only does so if the status query names the wrong parameter
  // or hands the driver its arguments reversed — both of which read as "compile failed" above.
  const okShaderGl = strictGl();
  assert.doesNotThrow(
    () => shaderProgramModule.compileShader(okShaderGl, 'line-vertex', okShaderGl.VERTEX_SHADER),
    'COMPILE_STATUS is asked of the shader, shader first',
  );
  const okProgramGl = strictGl();
  assert.doesNotThrow(
    () => shaderProgramModule.linkProgram(okProgramGl, [{ kind: 'shader' }]),
    'LINK_STATUS is asked of the program, program first',
  );

  // And the failure messages must still carry the driver's log, which means the log is read while the
  // object still exists. Delete-then-read produces `Error in shader: ` with nothing after the colon.
  const badShaderGl = strictGl({ compileOk: false });
  assert.throws(
    () => shaderProgramModule.compileShader(badShaderGl, 'line-vertex', badShaderGl.VERTEX_SHADER),
    /^Error: Error in shader: SHADER_LOG$/,
    'the shader log is read BEFORE the delete, or it would come back empty',
  );
  // The deleted object is the shader that was just compiled, not null and not something else: a
  // `deleteShader(null)` still shows up as one deleteShader call, so counting calls cannot see it.
  // `shaderSource`'s recorded first argument is the only handle on the shader the module created.
  const [[compiledShader]] = badShaderGl.opsOf('shaderSource');
  assert.ok(compiledShader && compiledShader.kind === 'shader', 'the double did hand out a shader');
  assert.deepStrictEqual(badShaderGl.opsOf('deleteShader'), [[compiledShader]],
    'exactly one delete, of exactly the failed shader');

  const badProgramGl = strictGl({ linkOk: false });
  const attached = { kind: 'shader', id: 'only' };
  assert.throws(
    () => shaderProgramModule.linkProgram(badProgramGl, [attached]),
    /^Error: Error in program linking:PROGRAM_LOG$/,
    'and the program log likewise, read before the delete',
  );
  const [[deletedProgram]] = badProgramGl.opsOf('deleteProgram');
  assert.strictEqual(deletedProgram, badProgramGl.opsOf('linkProgram')[0][0],
    'the program deleted is the one that failed to link');
}

{
  // linkShaderPair's ARGUMENT ORDER AND ARITY. The block above only reads the two properties back off
  // the returned program, and those are assigned from the parameters directly — so passing the pair to
  // `linkProgram` fragment-first, or dropping the fragment shader from the array altogether, leaves
  // both properties correct and every existing assertion passing. The attach log is where it shows.
  const gl = makeGl();
  const vertex = { kind: 'shader', id: 'v' };
  const fragment = { kind: 'shader', id: 'f' };
  shaderProgramModule.linkShaderPair(gl, vertex, fragment);
  assert.deepStrictEqual(gl.opsOf('attachShader').map(args => args[1]), [vertex, fragment],
    'both stages are attached, vertex first — a linker sees the list, not the properties');
}
console.log('suite-webgl: shader program ok');

/* ================================================= 3. webglShaders: strides */

{
  // The strides declared here are the other half of every layout asserted in block 1. Both self-checks
  // recorded in the module comment are verified arithmetically rather than trusted: an interleaved
  // buffer whose last attribute does not land inside its stride reads a neighbouring vertex.
  assert.strictEqual(shaders.ARC_POSITION_FLOATS, 6);
  assert.strictEqual(shaders.ARC_CORE_FLOATS, 3);
  assert.strictEqual(shaders.ARC_SHADOW_BYTES, 4);
  assert.strictEqual(shaders.ARC_COLOUR_BYTES, 8);
  assert.strictEqual(shaders.BEZIER_VERTEX_FLOATS, 14);
  assert.strictEqual(shaders.LINE_VERTEX_FLOATS, 10);
  assert.strictEqual(shaders.TRIANGLE_POSITION_FLOATS, 4);
  assert.strictEqual(shaders.TRIANGLE_COLOUR_BYTES, 4);
  assert.strictEqual(shaders.TRIANGLE_TEXTURE_FLOATS, 14);
  assert.strictEqual(shaders.TRIANGLE_SHADOW_BYTES, 4);
  // bezier: last attribute (`a_lineType`, 1 unsigned byte) at offset 55 of a 56-byte stride.
  assert.strictEqual(shaders.BEZIER_VERTEX_FLOATS * 4, 56);
  assert.strictEqual(55 + 1, shaders.BEZIER_VERTEX_FLOATS * 4);
  // line: last attribute at offset 39 of a 40-byte stride.
  assert.strictEqual(shaders.LINE_VERTEX_FLOATS * 4, 40);
  assert.strictEqual(39 + 1, shaders.LINE_VERTEX_FLOATS * 4);
  // triangle texture group: `a_textHeight` (1 float) at byte 52 of 56.
  assert.strictEqual(52 + 4, shaders.TRIANGLE_TEXTURE_FLOATS * 4);
}

/** Layer double for the arc shader, whose four buffers are bound separately. */
function arcShaderLayer(overrides = {}) {
  const buffers = makeArcBuffers(2);
  buffers.totalnumOfVertices = 48;
  return {
    arcBuffers: buffers, shadowType: 0, useView: true, rebuildBuffers: 2, alwaysUpdate: false,
    ...overrides,
  };
}

{
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  assert.deepStrictEqual(Object.keys(arc).sort(), ['assignGlobalUniforms', 'drawItems', 'finish'],
    'the shape the renderer core depends on, and nothing more');
  // PROGRAMS ARE CACHED ON THE CONTEXT, not in the closure, so two renderers over one context compile
  // once. That is also why `finish(true)` in the core reaches for `gl.arcShader.program`.
  assert.ok(gl.arcShader && gl.arcShader.program, 'the program is stashed on the context');
  const compiles = gl.countOf('createShader');
  const second = shaders.createArcShader(gl);
  assert.strictEqual(gl.countOf('createShader'), compiles, 'a second wrapper compiles nothing');
  assert.notStrictEqual(second, arc, 'but it is a separate wrapper with its own camera memo');

  const layer = arcShaderLayer();
  const view = camera();
  arc.drawItems(layer, view);
  // Attribute pointers, exactly. Each pair is (components, type, stride, offset), and every offset is
  // a byte position inside the stride asserted above.
  const pointers = gl.opsOf('vertexAttribPointer')
    .map(([location, size, type, normalise, stride, offset]) => [size, type, stride, offset]);
  assert.deepStrictEqual(pointers, [
    // colour buffer: two RGBA at 0 and 4 of an 8-byte stride.
    [4, 'UNSIGNED_BYTE', 8, 0],
    [4, 'UNSIGNED_BYTE', 8, 4],
    // shadow buffer: RGB then the line type at byte 3 of 4.
    [3, 'UNSIGNED_BYTE', 4, 0],
    [1, 'UNSIGNED_BYTE', 4, 3],
    // position buffer: vec2, radius, startAngle, endAngle, width across 24 bytes.
    [2, 'FLOAT', 24, 0],
    [1, 'FLOAT', 24, 8],
    [1, 'FLOAT', 24, 12],
    [1, 'FLOAT', 24, 16],
    [1, 'FLOAT', 24, 20],
    // core buffer: one vec3.
    [3, 'FLOAT', 12, 0],
  ], 'the arc shader\'s four buffers, attribute by attribute');
  // The arc shader is the only one of the five drawing with drawArrays and no index buffer: the packer
  // already emits its vertices in triangle order.
  assert.deepStrictEqual(gl.opsOf('drawArrays'), [['TRIANGLES', 0, 48]]);
  assert.strictEqual(layer.arcBuffers.needsResize, false, 'the resize flag is cleared by the draw');
}

{
  // THE CAMERA MEMO, restored in all four geometry shaders. The transform and zoom uniforms are
  // uploaded on the first draw with a camera and skipped on the next draw with the SAME camera object.
  // Without the memo they are re-uploaded every draw call, which is what two of the four artifact
  // implementations did.
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  const view = camera();
  arc.drawItems(arcShaderLayer(), view);
  assert.strictEqual(gl.countOf('uniformMatrix4fv'), 1, 'first draw uploads the transform');
  arc.drawItems(arcShaderLayer(), view);
  assert.strictEqual(gl.countOf('uniformMatrix4fv'), 1, 'same camera, no second upload');
  arc.drawItems(arcShaderLayer(), camera());
  assert.strictEqual(gl.countOf('uniformMatrix4fv'), 2, 'a different camera object uploads again');
  // The zoom uniform travels with the matrix, inside the same guard.
  assert.strictEqual(gl.opsOf('uniform1f').filter(args => args[0] === 'u:u_zoom').length, 2);
}

{
  // Global uniforms are per-frame rather than per-layer, and the two derived values are worth pinning:
  // the gradient's solid fraction is zero on the shadow pass (a hit-test id must not be interpolated)
  // and (1 - transition) / 2 otherwise, and adaptive styling is coerced to 1/0 for the uniform.
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  const options = { linkStyle: { transition: 0.4 }, zoom: { adaptiveStyling: true } };
  arc.assignGlobalUniforms(800, 600, 2, false, options, 1234);
  const floats = new Map(gl.opsOf('uniform1f').map(([name, value]) => [name, value]));
  assert.deepStrictEqual(gl.opsOf('uniform3f'), [['u:u_resolution', 800, 600, 2]]);
  assert.strictEqual(floats.get('u:u_hitTest'), 0);
  assert.strictEqual(floats.get('u:u_adaptiveStyling'), 1);
  assert.strictEqual(Math.round(floats.get('u:u_gradientStartFraction') * 1e6) / 1e6, 0.3);
  assert.strictEqual(floats.get('u:u_time'), 1234);

  const shadowGl = makeGl();
  const shadowArc = shaders.createArcShader(shadowGl);
  shadowArc.assignGlobalUniforms(1, 1, 1, true, options, 0);
  const shadowFloats = new Map(shadowGl.opsOf('uniform1f').map(([n, v]) => [n, v]));
  assert.strictEqual(shadowFloats.get('u:u_hitTest'), 1);
  assert.strictEqual(shadowFloats.get('u:u_gradientStartFraction'), 0,
    'the shadow pass has no gradient — an encoded id must stay flat');
  const offGl = makeGl();
  shaders.createArcShader(offGl).assignGlobalUniforms(1, 1, 1, false, { linkStyle: { transition: 0 } }, 0);
  assert.strictEqual(
    new Map(offGl.opsOf('uniform1f').map(([n, v]) => [n, v])).get('u:u_adaptiveStyling'), 0,
    'absent zoom options mean adaptive styling off, as 0 not undefined',
  );
}

/** Interleaved buffer double for the line and bezier shaders. */
function elementShaderBuffers(counts = {}) {
  return {
    elementBuffer: null,
    indexBuffer: null,
    elementData: new Float32Array(64),
    elementIndex: new Uint32Array(64),
    needsResize: true,
    totalnumOfVertices: counts.vertices || 20,
    numOfLines: counts.lines || 5,
    numOfArrowheads: counts.arrowheads || 2,
  };
}

{
  const gl = makeGl();
  const bezier = shaders.createBezierShader(gl);
  assert.ok(gl.opsOf('getExtension').some(([name]) => name === 'OES_element_index_uint'),
    'a dense chart exceeds 65k indices, so the 32-bit index extension is requested');
  const buffers = elementShaderBuffers();
  const layer = { shadowType: 3, rebuildBuffers: 2, alwaysUpdate: false, useView: true };
  bezier.drawItems(layer, buffers, camera());
  const pointers = gl.opsOf('vertexAttribPointer')
    .map(([location, size, type, normalise, stride, offset]) => [size, type, stride, offset]);
  assert.deepStrictEqual(pointers, [
    [2, 'FLOAT', 56, 0], [2, 'FLOAT', 56, 8], [2, 'FLOAT', 56, 16], [2, 'FLOAT', 56, 24],
    [1, 'FLOAT', 56, 32], [1, 'FLOAT', 56, 36],
    // Signed bytes: the core attribute carries offsets that go negative.
    [4, 'BYTE', 56, 40],
    [4, 'UNSIGNED_BYTE', 56, 44], [4, 'UNSIGNED_BYTE', 56, 48],
    [3, 'UNSIGNED_BYTE', 56, 52], [1, 'UNSIGNED_BYTE', 56, 55],
  ], 'one interleaved 56-byte vertex, every attribute inside it');
  // DYNAMIC_DRAW, not STATIC: this buffer is rebuilt whenever anything about a link changes.
  assert.ok(gl.opsOf('bufferData').every(([, , usage]) => usage === 'DYNAMIC_DRAW'));
  // Curve bodies plus three indices per arrowhead triangle.
  assert.deepStrictEqual(gl.opsOf('drawElements'), [['TRIANGLES', 20 + 3 * 2, 'UNSIGNED_INT', 0]]);
  assert.strictEqual(buffers.needsResize, false);
  // The layer's shadow type reaches the fragment shader coerced with `| 0`.
  assert.ok(gl.opsOf('uniform1f').some(([name, value]) => name === 'u:u_shadowType' && value === 3));
}

{
  // A second draw with `needsResize` false patches with bufferSubData instead of reallocating. That
  // distinction is the main per-frame saving in this layer.
  const gl = makeGl();
  const bezier = shaders.createBezierShader(gl);
  const buffers = elementShaderBuffers();
  const layer = { shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true };
  bezier.drawItems(layer, buffers, camera());
  const dataCalls = gl.countOf('bufferData');
  bezier.drawItems(layer, buffers, camera());
  assert.strictEqual(gl.countOf('bufferData'), dataCalls, 'a stable item count reallocates nothing');
  assert.ok(gl.countOf('bufferSubData') >= 2, 'and patches both the vertex and index buffers');

  // Rebuild level 0 with alwaysUpdate off uploads nothing at all, but still binds and draws — the
  // data is already on the GPU from last frame.
  const idleGl = makeGl();
  const idle = shaders.createBezierShader(idleGl);
  idle.drawItems({ shadowType: 0, rebuildBuffers: 0, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera());
  assert.strictEqual(idleGl.countOf('bufferData'), 0);
  assert.strictEqual(idleGl.countOf('bufferSubData'), 0);
  assert.strictEqual(idleGl.countOf('drawElements'), 1, 'yet the draw still happens');
}

{
  const gl = makeGl();
  const line = shaders.createLineShader(gl);
  const buffers = elementShaderBuffers({ lines: 7, arrowheads: 3 });
  // `useView: false` is screen-space chrome, which must not have its stroke scaled by the zoom. That is
  // the one extra uniform this shader carries, and the polarity is inverted: useView -> 0.
  line.drawItems({ shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: false },
    buffers, camera());
  assert.ok(gl.opsOf('uniform1f').some(([n, v]) => n === 'u:u_viewIndependent' && v === 1),
    'a layer that does not follow the view is view-independent');
  const pointers = gl.opsOf('vertexAttribPointer')
    .map(([location, size, type, normalise, stride, offset]) => [size, type, stride, offset]);
  assert.deepStrictEqual(pointers, [
    [2, 'FLOAT', 40, 0], [2, 'FLOAT', 40, 8], [2, 'FLOAT', 40, 16],
    [4, 'UNSIGNED_BYTE', 40, 24], [4, 'UNSIGNED_BYTE', 40, 28], [4, 'UNSIGNED_BYTE', 40, 32],
    [3, 'UNSIGNED_BYTE', 40, 36], [1, 'UNSIGNED_BYTE', 40, 39],
  ], 'the 40-byte line vertex; note byte 27 is inside a_vertexInfo and is never written by the packer');
  // Six indices per line quad, three per arrowhead.
  assert.deepStrictEqual(gl.opsOf('drawElements'), [['TRIANGLES', 6 * 7 + 3 * 3, 'UNSIGNED_INT', 0]]);
  const viewGl = makeGl();
  shaders.createLineShader(viewGl).drawItems(
    { shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera(),
  );
  assert.ok(viewGl.opsOf('uniform1f').some(([n, v]) => n === 'u:u_viewIndependent' && v === 0));
}

/** Triangle-shader layer plus the atlases its draw binds. */
function triangleShaderFixtures(layerOverrides = {}) {
  const buffers = makeTriangleBuffers(4);
  buffers.numOfTriangles = 12;
  buffers.needsResize = true;
  const layer = {
    triangleBuffers: buffers,
    shadowType: 0,
    useView: true,
    rebuildBuffers: 2,
    alwaysUpdate: false,
    useAbsolutePosition: false,
    ...layerOverrides,
  };
  const atlasImage = () => ({ alphaChannel: true, img: { width: 1 }, rebuild: false });
  return {
    layer,
    textAtlas: { atlases: [atlasImage(), atlasImage(), atlasImage()] },
    fontIconAtlas: { alphaChannel: false, img: { width: 1 }, rebuild: false },
    imageAtlases: [atlasImage(), atlasImage(), atlasImage()],
    anchorTexture: { data: new Float32Array(4), size: 2, rebuild: false },
  };
}

{
  // The triangle shader is constructed from the SCENE, not the context — `createTriangleShader(gl)`
  // reads `gl.gl`, gets undefined, and throws on the first uniform lookup. Both halves asserted,
  // because the two arguments look interchangeable at the call site.
  const gl = makeGl();
  const scene = { gl };
  const triangle = shaders.createTriangleShader(scene);
  assert.ok(gl.triangleShader.program);
  assert.throws(() => shaders.createTriangleShader(gl), TypeError,
    'passing the context where the scene belongs fails immediately, not subtly');

  const fixtures = triangleShaderFixtures();
  triangle.assignGlobalUniforms(400, 300, 2, false, fixtures.anchorTexture, true, {
    zoom: { adaptiveStyling: false },
  });
  // Units 0-6 are the sampler array (three text banks, the font-icon atlas, three image atlases) and
  // unit 7 is the anchor/float data texture, set on its own because the shader takes it separately.
  assert.deepStrictEqual(gl.opsOf('uniform1iv'), [['u:u_image[0]', [0, 1, 2, 3, 4, 5, 6]]]);
  assert.deepStrictEqual(gl.opsOf('uniform1i'), [['u:u_anchorTexture', 7], ['u:u_useAnchor', 1]]);
  assert.ok(gl.opsOf('uniform1f').some(([n, v]) => n === 'u:u_anchorTextureSize' && v === 2));

  triangle.drawItems(fixtures.layer, fixtures.textAtlas, fixtures.fontIconAtlas,
    fixtures.imageAtlases, fixtures.anchorTexture, camera());
  const pointers = gl.opsOf('vertexAttribPointer')
    .map(([location, size, type, normalise, stride, offset]) => [size, type, stride, offset]);
  assert.deepStrictEqual(pointers, [
    // shadow group: RGB plus the corner number at byte 3 of 4.
    [3, 'UNSIGNED_BYTE', 4, 0], [1, 'UNSIGNED_BYTE', 4, 3],
    // texture group: the 56-byte layout writeQuadTexture fills, slot for slot.
    [4, 'FLOAT', 56, 0], [2, 'FLOAT', 56, 16], [1, 'FLOAT', 56, 24], [1, 'FLOAT', 56, 28],
    [1, 'FLOAT', 56, 32], [4, 'FLOAT', 56, 36], [1, 'FLOAT', 56, 52],
    // colour group: one RGBA.
    [4, 'UNSIGNED_BYTE', 4, 0],
    // position group: vec2, width, anchor across 16 bytes.
    [2, 'FLOAT', 16, 0], [1, 'FLOAT', 16, 8], [1, 'FLOAT', 16, 12],
  ], 'every triangle attribute, against the strides the packers write');
  // Three vertices per triangle, drawn unindexed.
  assert.deepStrictEqual(gl.opsOf('drawArrays'), [['TRIANGLES', 0, 36]]);
  // Eight units bound in the sampler array's order, ending on the anchor texture at unit 7.
  assert.deepStrictEqual(gl.opsOf('activeTexture').map(([unit]) => unit), [
    'TEXTURE0', 'TEXTURE1', 'TEXTURE2', 'TEXTURE3', 'TEXTURE4', 'TEXTURE5', 'TEXTURE6', 'TEXTURE7',
  ]);
  // The anchor texture is float data, not an image: LUMINANCE/FLOAT, NEAREST, no mipmap, and its
  // source is dropped afterwards so the data is not held twice.
  const luminance = gl.opsOf('texImage2D').filter(args => args[2] === 'LUMINANCE');
  assert.strictEqual(luminance.length, 1, 'exactly one data texture');
  assert.strictEqual(luminance[0][7], 'FLOAT');
  assert.strictEqual(fixtures.anchorTexture.data, undefined, 'and its source is released');
  assert.strictEqual(fixtures.imageAtlases[0].img, undefined, 'as is every image atlas canvas');
  assert.strictEqual(gl.countOf('generateMipmap'), 7,
    'the seven image-backed atlases are mipmapped; the float texture is not');
}

{
  // Positions upload on a MOVE only when the layer positions absolutely. An anchored layer's vertices
  // do not change when it moves — the anchor texture does — so this is the guard that keeps panning a
  // large chart cheap.
  const absolute = triangleShaderFixtures({ rebuildBuffers: 1, useAbsolutePosition: true });
  const absoluteGl = makeGl();
  const absoluteShader = shaders.createTriangleShader({ gl: absoluteGl });
  absoluteShader.drawItems(absolute.layer, absolute.textAtlas, absolute.fontIconAtlas,
    absolute.imageAtlases, absolute.anchorTexture, camera());
  assert.deepStrictEqual(absoluteGl.opsOf('bufferData').map(([, , usage]) => usage),
    ['DYNAMIC_DRAW'], 'only the position buffer, and it is the dynamic one');

  const anchored = triangleShaderFixtures({ rebuildBuffers: 1, useAbsolutePosition: false });
  const anchoredGl = makeGl();
  shaders.createTriangleShader({ gl: anchoredGl }).drawItems(
    anchored.layer, anchored.textAtlas, anchored.fontIconAtlas,
    anchored.imageAtlases, anchored.anchorTexture, camera(),
  );
  assert.strictEqual(anchoredGl.countOf('bufferData'), 0, 'an anchored layer uploads no vertices');
  assert.strictEqual(anchoredGl.countOf('bufferSubData'), 0);
}

{
  const gl = makeGl();
  const rtt = shaders.createRenderToTextureShader(gl);
  // The simplest of the five, and the only one with NO assignGlobalUniforms — it has no per-frame
  // state, and the renderer core correspondingly never calls one on it.
  assert.deepStrictEqual(Object.keys(rtt).sort(), ['drawItems', 'finish']);
  const texture = { kind: 'texture' };
  rtt.drawItems(0.75, texture, undefined, new Uint8Array([10, 20, 30, 40]));
  const [[, quad, usage]] = gl.opsOf('bufferData');
  // The default quad is two triangles covering clip space, as x, y, u, v per vertex: 6 vertices x 4.
  assert.strictEqual(quad.length, 24, 'six vertices of four floats');
  assert.deepStrictEqual([...quad], [
    -1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1,
    -1, 1, 0, 1, 1, -1, 1, 0, 1, 1, 1, 1,
  ], 'full-screen clip space with matching texture coordinates');
  assert.strictEqual(usage, 'STATIC_DRAW');
  const pointers = gl.opsOf('vertexAttribPointer')
    .map(([location, size, type, normalise, stride, offset]) => [size, type, stride, offset]);
  assert.deepStrictEqual(pointers, [[2, 'FLOAT', 16, 0], [2, 'FLOAT', 16, 8]]);
  // The recovered background colour: four channels of the passed array, in order.
  assert.deepStrictEqual(gl.opsOf('uniform4f'), [['u:u_backgroundColour', 10, 20, 30, 40]]);
  assert.deepStrictEqual(gl.opsOf('uniform1f'), [['u:u_globalAlpha', 0.75]]);
  assert.deepStrictEqual(gl.opsOf('drawArrays'), [['TRIANGLES', 0, 6]]);

  // No background colour defaults to a transparent Uint8Array, and a caller compositing an inset —
  // the overview — supplies its own quad instead of the full-screen one.
  const insetGl = makeGl();
  const inset = shaders.createRenderToTextureShader(insetGl);
  const ownQuad = new Float32Array(24).fill(0.5);
  inset.drawItems(1, texture, ownQuad);
  assert.strictEqual(insetGl.opsOf('bufferData')[0][1], ownQuad, 'the caller\'s quad is used as-is');
  assert.deepStrictEqual(insetGl.opsOf('uniform4f'), [['u:u_backgroundColour', 0, 0, 0, 0]]);
}

{
  // Every wrapper's `finish` resets the bindings through the shared helper, so no shader can inherit
  // another's buffer state. Checked for all five, since the core calls four of them and the rtt one
  // never — a difference worth having asserted rather than assumed.
  for (const build of [
    gl => shaders.createArcShader(gl),
    gl => shaders.createBezierShader(gl),
    gl => shaders.createLineShader(gl),
    gl => shaders.createTriangleShader({ gl }),
    gl => shaders.createRenderToTextureShader(gl),
  ]) {
    const gl = makeGl();
    const wrapper = build(gl);
    const before = gl.countOf('bindBuffer');
    wrapper.finish();
    const after = gl.log.slice(gl.log.length - 4).map(entry => entry[0]);
    assert.deepStrictEqual(after,
      ['bindBuffer', 'bindBuffer', 'bindRenderbuffer', 'bindFramebuffer']);
    assert.ok(gl.countOf('bindBuffer') >= before + 2);
  }
}
/* ------------------------------------------------ the ORDERED GL call scripts
 *
 * Everything above this point asserts through `gl.opsOf(name)`, which filters the log to one call name
 * and so throws the interleaving away. A whole class of defect lives in that gap: a buffer bound after
 * the pointer that needs it, an upload ordered after the attribute set-up, the wrong one of four
 * identically-shaped buffers bound for a group. None of those change any single call's arguments.
 *
 * So each of the five draws is pinned as a literal script, buffer identities and all. `buffer#N` is the
 * creation order, which is what makes "the colour group bound the POSITION buffer" visible.
 */
/** The GLSL a shader name compiles to. The table holds base64; `compileShader` decodes with `atob`. */
const glslOf = name => atob(SHADER_SOURCES[name]);

{
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  arc.drawItems(arcShaderLayer(), camera());
  // `createBuffers` allocates position, colour, shadow, core in that order, so they are #4..#7 — the
  // program and its two shaders took #1..#3. The draw then binds them colour, shadow, POSITION, core:
  // the position group is third despite being allocated first, which no per-name assertion can see.
  assert.deepStrictEqual(glScript(gl, ['bindBuffer', 'bufferData', 'bufferSubData',
    'enableVertexAttribArray', 'vertexAttribPointer', 'drawArrays', 'useProgram']), [
    ['useProgram', 'program#3'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#5'],
    // `needsResize` is absent on a fresh buffer set, hence the patch rather than a reallocation.
    ['bufferSubData', 'ARRAY_BUFFER', 0, 'Uint8Array[384]'],
    ['enableVertexAttribArray', 'a_colour'],
    ['enableVertexAttribArray', 'a_colour2'],
    ['vertexAttribPointer', 'a_colour', 4, 'UNSIGNED_BYTE', false, 8, 0],
    ['vertexAttribPointer', 'a_colour2', 4, 'UNSIGNED_BYTE', false, 8, 4],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#6'],
    ['bufferSubData', 'ARRAY_BUFFER', 0, 'Uint8Array[192]'],
    ['enableVertexAttribArray', 'a_hitTestColour'],
    ['enableVertexAttribArray', 'a_lineType'],
    ['vertexAttribPointer', 'a_hitTestColour', 3, 'UNSIGNED_BYTE', false, 4, 0],
    ['vertexAttribPointer', 'a_lineType', 1, 'UNSIGNED_BYTE', false, 4, 3],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferSubData', 'ARRAY_BUFFER', 0, 'Float32Array[288]'],
    ['enableVertexAttribArray', 'a_position'],
    ['enableVertexAttribArray', 'a_radius'],
    ['enableVertexAttribArray', 'a_startAngle'],
    ['enableVertexAttribArray', 'a_endAngle'],
    ['enableVertexAttribArray', 'a_width'],
    ['vertexAttribPointer', 'a_position', 2, 'FLOAT', false, 24, 0],
    ['vertexAttribPointer', 'a_radius', 1, 'FLOAT', false, 24, 8],
    ['vertexAttribPointer', 'a_startAngle', 1, 'FLOAT', false, 24, 12],
    ['vertexAttribPointer', 'a_endAngle', 1, 'FLOAT', false, 24, 16],
    ['vertexAttribPointer', 'a_width', 1, 'FLOAT', false, 24, 20],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#7'],
    ['bufferSubData', 'ARRAY_BUFFER', 0, 'Float32Array[144]'],
    ['enableVertexAttribArray', 'a_core'],
    ['vertexAttribPointer', 'a_core', 3, 'FLOAT', false, 12, 0],
    ['drawArrays', 'TRIANGLES', 0, 48],
    // The arc shader is the only one of the five that unbinds after its draw.
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
  ], 'the arc draw, call for call');

  // The compile sequence: vertex first, then fragment, then one program with both attached, in that
  // order. The sources are checked by identity below rather than inline, since they are kilobytes each.
  assert.deepStrictEqual(glScript(gl, ['createShader', 'compileShader', 'createProgram',
    'attachShader', 'linkProgram']), [
    ['createShader', 'VERTEX_SHADER'],
    ['compileShader', 'shader#1'],
    ['createShader', 'FRAGMENT_SHADER'],
    ['compileShader', 'shader#2'],
    ['createProgram'],
    ['attachShader', 'program#3', 'shader#1'],
    ['attachShader', 'program#3', 'shader#2'],
    ['linkProgram', 'program#3'],
  ], 'compile the pair, link once');
  // Which two sources, and against which shader object each was set. The arc shader shares the
  // `line-fragment` source with the line and bezier shaders, so the pairing is worth pinning.
  assert.deepStrictEqual(gl.opsOf('shaderSource').map(([shader, source]) => [shader.type, source]), [
    ['VERTEX_SHADER', glslOf('line-arc-vertex')],
    ['FRAGMENT_SHADER', glslOf('line-fragment')],
  ]);
}
{
  const bgl = makeGl();
  const bez = shaders.createBezierShader(bgl);
  bez.drawItems({ shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera());
  // Note the shape here: `drawItems` unbinds BOTH targets first, then `uploadData` binds the element
  // buffer, uploads, unbinds, binds the index target, uploads, unbinds — and only then does
  // `bindAttributes` re-bind the element buffer for the pointers. Three separate bindings of
  // `buffer#4`'s target across one draw, which is exactly the interleaving `opsOf` cannot show.
  assert.deepStrictEqual(glScript(bgl, ['bindBuffer', 'bufferData', 'bufferSubData',
    'enableVertexAttribArray', 'vertexAttribPointer', 'drawElements', 'useProgram']), [
    ['useProgram', 'program#3'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[64]', 'DYNAMIC_DRAW'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'buffer#5'],
    ['bufferData', 'ELEMENT_ARRAY_BUFFER', 'Uint32Array[64]', 'DYNAMIC_DRAW'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    // Every attribute is enabled by an `Object.values` walk over the declaration object, so the enable
    // order is the DECLARATION order — core and type before the shadow colour — while the pointer order
    // below is the hand-written one, which puts the shadow colour before the type. The two differ, and
    // only an ordered script shows that they do.
    ['enableVertexAttribArray', 'a_p0'],
    ['enableVertexAttribArray', 'a_p1'],
    ['enableVertexAttribArray', 'a_p2'],
    ['enableVertexAttribArray', 'a_p3'],
    ['enableVertexAttribArray', 'a_width'],
    ['enableVertexAttribArray', 'a_flowVelocity'],
    ['enableVertexAttribArray', 'a_colour'],
    ['enableVertexAttribArray', 'a_colour2'],
    ['enableVertexAttribArray', 'a_core'],
    ['enableVertexAttribArray', 'a_lineType'],
    ['enableVertexAttribArray', 'a_hitTestColour'],
    ['vertexAttribPointer', 'a_p0', 2, 'FLOAT', false, 56, 0],
    ['vertexAttribPointer', 'a_p1', 2, 'FLOAT', false, 56, 8],
    ['vertexAttribPointer', 'a_p2', 2, 'FLOAT', false, 56, 16],
    ['vertexAttribPointer', 'a_p3', 2, 'FLOAT', false, 56, 24],
    ['vertexAttribPointer', 'a_width', 1, 'FLOAT', false, 56, 32],
    ['vertexAttribPointer', 'a_flowVelocity', 1, 'FLOAT', false, 56, 36],
    ['vertexAttribPointer', 'a_core', 4, 'BYTE', false, 56, 40],
    ['vertexAttribPointer', 'a_colour', 4, 'UNSIGNED_BYTE', false, 56, 44],
    ['vertexAttribPointer', 'a_colour2', 4, 'UNSIGNED_BYTE', false, 56, 48],
    ['vertexAttribPointer', 'a_hitTestColour', 3, 'UNSIGNED_BYTE', false, 56, 52],
    ['vertexAttribPointer', 'a_lineType', 1, 'UNSIGNED_BYTE', false, 56, 55],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'buffer#5'],
    ['drawElements', 'TRIANGLES', 26, 'UNSIGNED_INT', 0],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
  ], 'the bezier draw, call for call');
  assert.deepStrictEqual(bgl.opsOf('shaderSource').map(([shader, source]) => [shader.type, source]), [
    ['VERTEX_SHADER', glslOf('line-bezier-vertex')],
    ['FRAGMENT_SHADER', glslOf('line-fragment')],
  ]);
}
{
  const lgl = makeGl();
  const line = shaders.createLineShader(lgl);
  line.drawItems({ shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera());
  // Structurally the bezier script with a 40-byte vertex, and the same three-binding shape. Pinned
  // separately because the two functions are near-duplicates: a defect introduced in one would
  // otherwise be masked by the other's coverage.
  assert.deepStrictEqual(glScript(lgl, ['bindBuffer', 'bufferData', 'bufferSubData',
    'vertexAttribPointer', 'drawElements', 'useProgram']), [
    ['useProgram', 'program#3'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[64]', 'DYNAMIC_DRAW'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'buffer#5'],
    ['bufferData', 'ELEMENT_ARRAY_BUFFER', 'Uint32Array[64]', 'DYNAMIC_DRAW'],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['vertexAttribPointer', 'a_position1', 2, 'FLOAT', false, 40, 0],
    ['vertexAttribPointer', 'a_position2', 2, 'FLOAT', false, 40, 8],
    ['vertexAttribPointer', 'a_position3', 2, 'FLOAT', false, 40, 16],
    ['vertexAttribPointer', 'a_vertexInfo', 4, 'UNSIGNED_BYTE', false, 40, 24],
    ['vertexAttribPointer', 'a_colour', 4, 'UNSIGNED_BYTE', false, 40, 28],
    ['vertexAttribPointer', 'a_colour2', 4, 'UNSIGNED_BYTE', false, 40, 32],
    ['vertexAttribPointer', 'a_hitTestColour', 3, 'UNSIGNED_BYTE', false, 40, 36],
    ['vertexAttribPointer', 'a_lineType', 1, 'UNSIGNED_BYTE', false, 40, 39],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'buffer#5'],
    // Six per line quad, three per arrowhead: 6*5 + 3*2.
    ['drawElements', 'TRIANGLES', 36, 'UNSIGNED_INT', 0],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
  ], 'the line draw, call for call');
  // Both extensions, in order. `OES_standard_derivatives` is the line shader's alone — the fragment
  // source guards on it with `#ifdef`, and the bezier shader sharing that source does NOT request it.
  assert.deepStrictEqual(lgl.opsOf('getExtension').map(([name]) => name),
    ['OES_standard_derivatives', 'OES_element_index_uint']);
}
{
  const tgl = makeGl();
  const tri = shaders.createTriangleShader({ gl: tgl });
  const fx = triangleShaderFixtures();
  tri.drawItems(fx.layer, fx.textAtlas, fx.fontIconAtlas, fx.imageAtlases, fx.anchorTexture, camera());
  // Allocation order is position, texture, colour, shadow (#4..#7); the draw binds them shadow,
  // texture, colour, POSITION — so #7 comes first and #4 last. Three groups get STATIC_DRAW and only
  // the position group DYNAMIC, which is the one distinction the strides cannot carry.
  assert.deepStrictEqual(glScript(tgl, ['bindBuffer', 'bufferData', 'bufferSubData',
    'enableVertexAttribArray', 'vertexAttribPointer', 'drawArrays']), [
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#7'],
    ['bufferData', 'ARRAY_BUFFER', 'Uint8Array[96]', 'STATIC_DRAW'],
    ['enableVertexAttribArray', 'a_hitTestColour'],
    ['enableVertexAttribArray', 'a_vertexIndex'],
    ['vertexAttribPointer', 'a_hitTestColour', 3, 'UNSIGNED_BYTE', false, 4, 0],
    ['vertexAttribPointer', 'a_vertexIndex', 1, 'UNSIGNED_BYTE', false, 4, 3],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#5'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[336]', 'STATIC_DRAW'],
    ['enableVertexAttribArray', 'a_texCoord'],
    ['enableVertexAttribArray', 'a_textureBank'],
    ['enableVertexAttribArray', 'a_circleRadius'],
    ['enableVertexAttribArray', 'a_startAngle'],
    ['enableVertexAttribArray', 'a_endAngle'],
    ['enableVertexAttribArray', 'a_cornerRadii'],
    ['enableVertexAttribArray', 'a_textHeight'],
    ['vertexAttribPointer', 'a_texCoord', 4, 'FLOAT', false, 56, 0],
    ['vertexAttribPointer', 'a_textureBank', 2, 'FLOAT', false, 56, 16],
    ['vertexAttribPointer', 'a_circleRadius', 1, 'FLOAT', false, 56, 24],
    ['vertexAttribPointer', 'a_startAngle', 1, 'FLOAT', false, 56, 28],
    ['vertexAttribPointer', 'a_endAngle', 1, 'FLOAT', false, 56, 32],
    ['vertexAttribPointer', 'a_cornerRadii', 4, 'FLOAT', false, 56, 36],
    ['vertexAttribPointer', 'a_textHeight', 1, 'FLOAT', false, 56, 52],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#6'],
    ['bufferData', 'ARRAY_BUFFER', 'Uint8Array[96]', 'STATIC_DRAW'],
    ['enableVertexAttribArray', 'a_colour'],
    ['vertexAttribPointer', 'a_colour', 4, 'UNSIGNED_BYTE', false, 4, 0],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[96]', 'DYNAMIC_DRAW'],
    ['enableVertexAttribArray', 'a_position'],
    ['enableVertexAttribArray', 'a_width'],
    ['enableVertexAttribArray', 'a_anchor'],
    ['vertexAttribPointer', 'a_position', 2, 'FLOAT', false, 16, 0],
    ['vertexAttribPointer', 'a_width', 1, 'FLOAT', false, 16, 8],
    ['vertexAttribPointer', 'a_anchor', 1, 'FLOAT', false, 16, 12],
    // And no unbind afterwards: unlike the other four, the triangle draw leaves the position buffer
    // bound. Transcribed as found — the core always draws triangles last in a pass.
    ['drawArrays', 'TRIANGLES', 0, 36],
  ], 'the triangle draw, call for call');

  // The eight texture uploads, unit by unit. Every parameter of both paths, in order: the seven image
  // atlases premultiply / mipmap / LINEAR, and unit 7 alone is LUMINANCE-FLOAT with NEAREST and no
  // mipmap. Unit 3 is the font-icon atlas and is the only RGB one, because its `alphaChannel` is false.
  const imageUnit = (unit, texture, format) => [
    ['activeTexture', `TEXTURE${unit}`],
    ['createTexture'],
    ['bindTexture', 'TEXTURE_2D', `texture#${texture}`],
    ['pixelStorei', 'UNPACK_FLIP_Y_WEBGL', false],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_S', 'CLAMP_TO_EDGE'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_T', 'CLAMP_TO_EDGE'],
    ['pixelStorei', 'UNPACK_PREMULTIPLY_ALPHA_WEBGL', true],
    // Internal format and format are the SAME value, twice — not one of each.
    ['texImage2D', 'TEXTURE_2D', 0, format, format, 'UNSIGNED_BYTE', '{width}'],
    ['generateMipmap', 'TEXTURE_2D'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MIN_FILTER', 'LINEAR_MIPMAP_LINEAR'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MAG_FILTER', 'LINEAR'],
  ];
  assert.deepStrictEqual(glScript(tgl, ['activeTexture', 'createTexture', 'bindTexture', 'pixelStorei',
    'texParameteri', 'texImage2D', 'generateMipmap']), [
    // Units 0-2: the text atlas's three banks.
    ...imageUnit(0, 8, 'RGBA'),
    ...imageUnit(1, 9, 'RGBA'),
    ...imageUnit(2, 10, 'RGBA'),
    // Unit 3: the font-icon atlas, RGB.
    ...imageUnit(3, 11, 'RGB'),
    // Units 4-6: the image atlases.
    ...imageUnit(4, 12, 'RGBA'),
    ...imageUnit(5, 13, 'RGBA'),
    ...imageUnit(6, 14, 'RGBA'),
    // Unit 7: the anchor/float DATA texture — a table, not an image, so any filtering would
    // interpolate between unrelated values.
    ['activeTexture', 'TEXTURE7'],
    ['createTexture'],
    ['bindTexture', 'TEXTURE_2D', 'texture#15'],
    ['pixelStorei', 'UNPACK_FLIP_Y_WEBGL', false],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_S', 'CLAMP_TO_EDGE'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_T', 'CLAMP_TO_EDGE'],
    ['pixelStorei', 'UNPACK_PREMULTIPLY_ALPHA_WEBGL', false],
    ['texImage2D', 'TEXTURE_2D', 0, 'LUMINANCE', 2, 2, 0, 'LUMINANCE', 'FLOAT', 'Float32Array[4]'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MIN_FILTER', 'NEAREST'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MAG_FILTER', 'NEAREST'],
  ], 'eight units, both upload paths, every parameter');
}
{
  const rgl = makeGl();
  const rtt = shaders.createRenderToTextureShader(rgl);
  rtt.drawItems(0.75, { kind: 'texture', id: 99 }, undefined, new Uint8Array([10, 20, 30, 40]));
  // The uniforms are assigned BEFORE the quad is bound and the texture before the draw. The quad buffer
  // is #4 and is created once at construction, not per draw.
  assert.deepStrictEqual(glScript(rgl, ['useProgram', 'uniform1f', 'uniform4f', 'bindBuffer',
    'bufferData', 'enableVertexAttribArray', 'vertexAttribPointer', 'activeTexture', 'bindTexture',
    'drawArrays']), [
    ['useProgram', 'program#3'],
    ['uniform1f', 'u:u_globalAlpha', 0.75],
    ['uniform4f', 'u:u_backgroundColour', 10, 20, 30, 40],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[24]', 'STATIC_DRAW'],
    ['enableVertexAttribArray', 'a_position'],
    ['enableVertexAttribArray', 'a_texCoord'],
    ['vertexAttribPointer', 'a_position', 2, 'FLOAT', false, 16, 0],
    ['vertexAttribPointer', 'a_texCoord', 2, 'FLOAT', false, 16, 8],
    ['activeTexture', 'TEXTURE0'],
    ['bindTexture', 'TEXTURE_2D', 'texture#99'],
    ['drawArrays', 'TRIANGLES', 0, 6],
  ], 'the render-to-texture composite, call for call');
  // No sampler uniform is ever assigned: `u_image` is looked up and never used, so the composite relies
  // on unit 0 being the default. Pinned as found.
  assert.strictEqual(rgl.countOf('uniform1i'), 0);
  assert.strictEqual(rgl.countOf('uniform1iv'), 0);
}
{
  // REBUILD LEVEL 1 — a MOVE — is the level that separates the four buffer groups, and every block
  // above draws at level 2, where all four upload and the distinction is invisible.
  //
  // For the arc shader positions upload on ANY non-zero level while the other three need a full
  // rebuild, so a move uploads exactly one of the four buffers. Asserted as the ordered script, because
  // "one bufferSubData happened" cannot say WHICH group it belonged to — and the four binds are the
  // only thing that can.
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  arc.drawItems(arcShaderLayer({ rebuildBuffers: 1 }), camera());
  assert.deepStrictEqual(glScript(gl, ['bindBuffer', 'bufferData', 'bufferSubData', 'drawArrays']), [
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#5'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#6'],
    // Only the position buffer, #4, is uploaded on a move.
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#4'],
    ['bufferSubData', 'ARRAY_BUFFER', 0, 'Float32Array[288]'],
    ['bindBuffer', 'ARRAY_BUFFER', 'buffer#7'],
    ['drawArrays', 'TRIANGLES', 0, 48],
    ['bindBuffer', 'ELEMENT_ARRAY_BUFFER', 'null'],
    ['bindBuffer', 'ARRAY_BUFFER', 'null'],
  ], 'a moved arc layer re-sends its positions and nothing else');
  // `alwaysUpdate` overrides the level for all four, which is the other half of every guard.
  const alwaysGl = makeGl();
  shaders.createArcShader(alwaysGl)
    .drawItems(arcShaderLayer({ rebuildBuffers: 0, alwaysUpdate: true }), camera());
  assert.strictEqual(alwaysGl.countOf('bufferSubData'), 4, 'alwaysUpdate uploads all four groups');
  // And level 0 without it uploads none, yet still binds and draws.
  const idleGl = makeGl();
  shaders.createArcShader(idleGl).drawItems(arcShaderLayer({ rebuildBuffers: 0 }), camera());
  assert.strictEqual(idleGl.countOf('bufferSubData'), 0);
  assert.strictEqual(idleGl.countOf('bufferData'), 0);
  assert.strictEqual(idleGl.countOf('drawArrays'), 1);
}
{
  // `needsResize` is cleared AFTER all four groups have bound, so every one of them reallocates on the
  // same frame. Clearing it a line earlier would leave the last group — the core buffer — patching an
  // allocation that never grew, which is a GL error on a grown buffer and silently wrong data on a
  // shrunk one. Only visible with the flag actually set.
  const gl = makeGl();
  const arc = shaders.createArcShader(gl);
  const layer = arcShaderLayer();
  layer.arcBuffers.needsResize = true;
  arc.drawItems(layer, camera());
  assert.deepStrictEqual(glScript(gl, ['bufferData', 'bufferSubData']), [
    ['bufferData', 'ARRAY_BUFFER', 'Uint8Array[384]', 'STATIC_DRAW'],
    ['bufferData', 'ARRAY_BUFFER', 'Uint8Array[192]', 'STATIC_DRAW'],
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[288]', 'STATIC_DRAW'],
    // The core buffer, bound LAST, still sees the flag.
    ['bufferData', 'ARRAY_BUFFER', 'Float32Array[144]', 'STATIC_DRAW'],
  ], 'all four groups reallocate, including the one bound after the flag is read for the third time');
  assert.strictEqual(layer.arcBuffers.needsResize, false);
}
{
  // `0 | layer.shadowType` coerces an ABSENT shadow type to 0. Every block above passes a numeric
  // `shadowType`, where the coercion is the identity — so a layer that simply has no such property is
  // the only case that can see it, and without the coercion the uniform gets NaN.
  const gl = makeGl();
  shaders.createArcShader(gl).drawItems(arcShaderLayer({ shadowType: undefined }), camera());
  assert.deepStrictEqual(gl.opsOf('uniform1f').filter(([name]) => name === 'u:u_shadowType'),
    [['u:u_shadowType', 0]], 'an absent shadow type reaches the shader as 0, not NaN');
  // And a fractional one is truncated rather than rounded, since `| 0` is a truncating cast.
  const fractionGl = makeGl();
  shaders.createArcShader(fractionGl).drawItems(arcShaderLayer({ shadowType: 2.9 }), camera());
  assert.deepStrictEqual(
    fractionGl.opsOf('uniform1f').filter(([name]) => name === 'u:u_shadowType'),
    [['u:u_shadowType', 2]],
  );
}
{
  // The interleaved shaders have ONE buffer family, so their upload guard is `rebuildBuffers !== 0`
  // rather than `=== 2`: a move rebuilds the whole vertex, since a line's geometry is its endpoints.
  // Level 1 is therefore an uploading level here and a non-uploading one for three of the arc's four
  // groups — the same number meaning opposite things in two shaders, which is worth pinning on both.
  for (const build of [gl => shaders.createBezierShader(gl), gl => shaders.createLineShader(gl)]) {
    const gl = makeGl();
    const shader = build(gl);
    const buffers = elementShaderBuffers();
    shader.drawItems({ shadowType: 0, rebuildBuffers: 1, alwaysUpdate: false, useView: true },
      buffers, camera());
    assert.deepStrictEqual(gl.opsOf('bufferData').map(([target, data]) =>
      [target, data.constructor.name]), [
      ['ARRAY_BUFFER', 'Float32Array'],
      ['ELEMENT_ARRAY_BUFFER', 'Uint32Array'],
    ], 'a move re-sends both the vertices and the indices');
    assert.strictEqual(buffers.needsResize, false);
  }
}
{
  // `anchorTextureSize` comes from the FLOAT TEXTURE, not from the pixel ratio. The earlier check
  // passed a pixel ratio of 2 and a texture size of 2, which cannot separate the two sources — and
  // they sit two arguments apart in the same call.
  const gl = makeGl();
  const triangle = shaders.createTriangleShader({ gl });
  triangle.assignGlobalUniforms(400, 300, 3, false, { size: 64 }, true,
    { zoom: { adaptiveStyling: false } });
  assert.deepStrictEqual(gl.opsOf('uniform1f'), [
    ['u:u_hitTest', 0],
    ['u:u_anchorTextureSize', 64],
    ['u:u_adaptiveStyling', 0],
  ], 'the size is the texture\u2019s own, and the three floats arrive in this order');
  assert.deepStrictEqual(gl.opsOf('uniform3f'), [['u:u_resolution', 400, 300, 3]]);
  // `useAnchor` is coerced to 1/0 rather than passed through, so a truthy non-boolean still arrives as
  // an integer the sampler branch can compare.
  const offGl = makeGl();
  shaders.createTriangleShader({ gl: offGl })
    .assignGlobalUniforms(1, 1, 1, true, { size: 8 }, 0, {});
  assert.deepStrictEqual(offGl.opsOf('uniform1i'), [['u:u_anchorTexture', 7], ['u:u_useAnchor', 0]]);
  assert.ok(offGl.opsOf('uniform1f').some(([n, v]) => n === 'u:u_hitTest' && v === 1));
}
{
  // `if (fontIconAtlas)` — a chart with no font icons has none, and unit 3 is then left holding
  // whatever the previous frame bound. Every block above supplies one, so the guard is never taken.
  const gl = makeGl();
  const triangle = shaders.createTriangleShader({ gl });
  const fixtures = triangleShaderFixtures();
  triangle.drawItems(fixtures.layer, fixtures.textAtlas, null, fixtures.imageAtlases,
    fixtures.anchorTexture, camera());
  // Seven units, and unit 3 is SKIPPED entirely rather than bound to null: 0-2, then 4-7.
  assert.deepStrictEqual(gl.opsOf('activeTexture').map(([unit]) => unit),
    ['TEXTURE0', 'TEXTURE1', 'TEXTURE2', 'TEXTURE4', 'TEXTURE5', 'TEXTURE6', 'TEXTURE7']);
  assert.strictEqual(gl.countOf('createTexture'), 7);
  // The image atlases still start at unit 4 — the missing icon atlas does not shift them down.
  assert.strictEqual(gl.countOf('generateMipmap'), 6, 'six image uploads, the float texture excluded');
}
{
  // `if (!atlas.texture || atlas.rebuild)` — the second half is the repack path: an atlas whose glyphs
  // were re-laid out keeps its texture object but its contents are stale, so a NEW texture is created
  // and the old one abandoned. Every fixture above arrives with no texture at all, where the first half
  // alone decides.
  const gl = makeGl();
  const triangle = shaders.createTriangleShader({ gl });
  const fixtures = triangleShaderFixtures();
  const stale = { alphaChannel: true, img: { width: 1 }, texture: { kind: 'texture', id: 900 },
    rebuild: true };
  const reusable = { alphaChannel: true, img: { width: 1 }, texture: { kind: 'texture', id: 901 },
    rebuild: false };
  fixtures.textAtlas = { atlases: [stale, reusable, fixtures.textAtlas.atlases[0]] };
  triangle.drawItems(fixtures.layer, fixtures.textAtlas, null, [], fixtures.anchorTexture, camera());
  assert.deepStrictEqual(glScript(gl, ['activeTexture', 'createTexture', 'bindTexture']).slice(0, 8), [
    // Unit 0: rebuild requested, so a fresh texture replaces #900.
    ['activeTexture', 'TEXTURE0'],
    ['createTexture'],
    ['bindTexture', 'TEXTURE_2D', 'texture#8'],
    // Unit 1: no rebuild and a texture already there, so it is bound and nothing is uploaded.
    ['activeTexture', 'TEXTURE1'],
    ['bindTexture', 'TEXTURE_2D', 'texture#901'],
    // Unit 2: no texture yet.
    ['activeTexture', 'TEXTURE2'],
    ['createTexture'],
    ['bindTexture', 'TEXTURE_2D', 'texture#9'],
  ], 'the three uploadTexture outcomes, side by side');
  assert.notStrictEqual(stale.texture.id, 900, 'the repacked atlas got a new texture object');
  // The flag is CLEARED by the upload, so the next frame reuses rather than re-creating. Left set, a
  // repacked atlas would reallocate its texture every frame for the life of the chart.
  assert.strictEqual(stale.rebuild, false, 'and the rebuild request is consumed');
  assert.strictEqual(stale.img, undefined);
  const created = gl.countOf('createTexture');
  const bound = gl.countOf('bindTexture');
  triangle.drawItems(fixtures.layer, fixtures.textAtlas, null, [], fixtures.anchorTexture, camera());
  assert.strictEqual(gl.countOf('createTexture'), created,
    'a second frame creates no textures at all');
  assert.deepStrictEqual(gl.opsOf('bindTexture').slice(bound).map(([, texture]) => texture),
    [stale.texture, reusable.texture, fixtures.textAtlas.atlases[2].texture,
      fixtures.anchorTexture.texture],
    'it rebinds the very four textures the first frame made');
  // The reusable atlas kept its `img`, because the reuse branch uploads nothing — worth pinning, since
  // the release is easy to read as unconditional.
  assert.deepStrictEqual(reusable.img, { width: 1 });
}
console.log('suite-webgl: shaders ok');

/* =================================================== 4. webglLineWriters */

const {
  writeBezierPositions, writeBezierVertices, packBezierPrimitive, packTexturedQuad,
  packImagePrimitive, packFontIconPrimitive, writeLineVertices, packLinePrimitive,
  packRectangleQuad, packRectanglePrimitive,
  BEZIER_SEGMENTS, JOIN_FRACTION_MAX, LINE_CORNER_ACROSS, LINE_CORNER_ALONG,
} = lineWriters;

{
  assert.strictEqual(BEZIER_SEGMENTS, 50, 'aliased from bezierMath\'s FINE_SAMPLE_COUNT');
  // 65535, not 65536: a join fraction of exactly 1 must pack to high 127 / low 127, both inside signed
  // byte range, instead of overflowing to 256.
  assert.strictEqual(JOIN_FRACTION_MAX, 65535);
  assert.strictEqual((JOIN_FRACTION_MAX / 256 | 0) - 128, 127);
  assert.strictEqual(JOIN_FRACTION_MAX % 256 - 128, 127);
  // The line quad's corner codes: 0/1 picks the endpoint, 0/2 picks the side. The `2` is the
  // artifact's, and it doubles as the "which triangle" discriminator.
  assert.deepStrictEqual(LINE_CORNER_ALONG, [0, 1, 0, 1]);
  assert.deepStrictEqual(LINE_CORNER_ACROSS, [0, 0, 2, 2]);
}

const singleCubic = () => ({ xs: [0, 10, 20, 30], ys: [1, 11, 21, 31] });
const joinedCubics = () => ({
  xs: [0, 10, 20, 30, 40, 50, 60], ys: [1, 11, 21, 31, 41, 51, 61], joinFraction: 0.25,
});

{
  const buffers = makeElementBuffers();
  writeBezierVertices(buffers, singleCubic(), [10, 20, 30, 200], [40, 50, 60, 100],
    [70, 80, 90], 4, 0.5, LINE_TYPE.dashed, 0.5);
  const vertexCount = 2 * (BEZIER_SEGMENTS + 1);
  assert.strictEqual(vertexCount, 102, 'two vertices per sample point, one more point than segments');
  // The cursor advance and the actual write must agree exactly, or the next curve starts inside this
  // one: 28 * (segments + 1) floats is 102 vertices of 14.
  assert.strictEqual(buffers.elementDataIndex, 28 * (BEZIER_SEGMENTS + 1));
  assert.strictEqual(buffers.elementDataIndex, vertexCount * shaders.BEZIER_VERTEX_FLOATS);

  // Vertex 0's ten floats, then its sixteen bytes at float offset 10 (byte 40) — the layout the
  // bezier shader's attribute pointers read.
  assert.deepStrictEqual([...buffers.elementData.slice(0, 10)],
    [0, 1, 10, 11, 20, 21, 30, 31, 4, 0.5],
    'four control points as x,y pairs, then width, then flow velocity');
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(40, 56)], [
    0, 50, 127, 127,          // vertex index, signed half-segment count, join high/low
    10, 20, 30, 100,          // colour with alpha scaled by 0.5
    40, 50, 60, 50,           // second colour, likewise
    70, 80, 90,               // shadow RGB only — the hit-test framebuffer has no alpha
    2,                        // the line style
  ], 'the whole byte block of vertex 0');
  // A single cubic never reaches the second-half switch, so every vertex keeps the same geometry and
  // the vertex index just counts up.
  const lastBase = 101 * 14;
  assert.deepStrictEqual([...buffers.elementData.slice(lastBase, lastBase + 8)],
    [0, 1, 10, 11, 20, 21, 30, 31], 'the last vertex re-reads the same four control points');
  assert.strictEqual(buffers.elementIntegerData[(lastBase + 10) * 4], 101,
    'and its vertex index is 101');

  // Index buffer: a strip stitched from vertex pairs, `n, n+2, n+1, n+1, n+2, n+3`, n advancing by 2.
  assert.deepStrictEqual([...buffers.elementIndex.slice(0, 12)],
    [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5]);
  const lastSegment = 6 * (BEZIER_SEGMENTS - 1);
  assert.deepStrictEqual([...buffers.elementIndex.slice(lastSegment, lastSegment + 6)],
    [98, 100, 99, 99, 100, 101], 'the last segment ends on the last vertex pair');
  // The writer reads the base vertex but advances NEITHER cursor: packBezierPrimitive does both, so
  // that the skip path can advance them without writing.
  assert.strictEqual(buffers.elementIndexIndex, 0);
  assert.strictEqual(buffers.elementMappingIndex, 0);
}

{
  // THE INDEX PROLOGUE STOPS AT ITS RESERVATION. Reading the first and last segments back says nothing
  // about how far PAST the last one the loop went, and the over-run is the dangerous direction: the
  // caller advances `elementIndexIndex` by exactly `6 * BEZIER_SEGMENTS`, so an extra segment writes
  // over the next primitive's indices — which is a wrong triangle somewhere else in the chart, not
  // here. Sentinels in the six slots after the reservation make the over-run visible.
  const buffers = makeElementBuffers();
  const firstUnreserved = 6 * BEZIER_SEGMENTS;
  for (let at = 0; at < 6; at++) buffers.elementIndex[firstUnreserved + at] = 0xFFFF;
  writeBezierVertices(buffers, singleCubic(), [1, 1, 1, 255], [1, 1, 1, 255], [1, 1, 1],
    1, 0, 1, 1);
  assert.deepStrictEqual(
    [...buffers.elementIndex.slice(firstUnreserved, firstUnreserved + 6)],
    [0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF],
    'the prologue writes exactly 6 * BEZIER_SEGMENTS indices and not one more',
  );

  // An absent shadow colour is three ZERO bytes. Every fixture here passes one, and
  // `packBezierPrimitive` always supplies `shadowColourFor`'s array, so the `|| [0, 0, 0]` fallback is
  // otherwise dead to the suite — and a white fallback would encode a hit-test id of 255,255,255.
  const noShadow = makeElementBuffers();
  writeBezierVertices(noShadow, singleCubic(), [10, 20, 30, 255], [40, 50, 60, 255], null,
    1, 0, 1, 1);
  assert.deepStrictEqual([...noShadow.elementIntegerData.slice(52, 55)], [0, 0, 0],
    'no hit-test colour writes transparent black, not white');
}

{
  // Two joined cubics: at the halfway mark the writer re-destructures from index 3, resets the vertex
  // index origin, flips the segment count negative and complements the join fraction. One code path,
  // both curve shapes.
  const buffers = makeElementBuffers();
  writeBezierVertices(buffers, joinedCubics(), [1, 1, 1, 255], [2, 2, 2, 255], [3, 3, 3],
    2, 0, 1, 1);
  const joinScaled = Math.round(0.25 * JOIN_FRACTION_MAX);
  // The `- 128` bias makes these values signed, and they are stored through an unsigned view, so the
  // comparison has to happen in the byte domain the shader's signed BYTE pointer reads back from.
  const asByte = value => value & 255;
  assert.strictEqual(buffers.elementIntegerData[40 + 1], 25,
    'the first half carries half the segment count');
  assert.strictEqual(buffers.elementIntegerData[40 + 2], asByte((joinScaled / 256 | 0) - 128));
  assert.strictEqual(new Int8Array([buffers.elementIntegerData[40 + 2]])[0],
    (joinScaled / 256 | 0) - 128, 'read back as the signed high byte');
  assert.strictEqual(buffers.elementIntegerData[40 + 3], asByte(joinScaled % 256 - 128));

  const switchVertex = 2 * (25 + 1); // 52
  const base = switchVertex * 14;
  assert.deepStrictEqual([...buffers.elementData.slice(base, base + 8)],
    [30, 31, 40, 41, 50, 51, 60, 61], 'the second half reads the second cubic');
  assert.strictEqual(buffers.elementIntegerData[(base + 10) * 4], switchVertex - 50,
    'and its vertex index restarts from the new origin');
  // 25 - 50 = -25, stored through the Uint8 view as 231 and read back by the shader as a signed BYTE.
  assert.strictEqual(buffers.elementIntegerData[(base + 10) * 4 + 1], 231);
  assert.strictEqual(new Int8Array([231])[0], -25, 'which the BYTE attribute pointer reads as -25');
  const complement = JOIN_FRACTION_MAX - joinScaled;
  assert.strictEqual(buffers.elementIntegerData[(base + 10) * 4 + 2],
    asByte((complement / 256 | 0) - 128));
  assert.strictEqual(buffers.elementIntegerData[(base + 10) * 4 + 3],
    asByte(complement % 256 - 128));
  // The two halves' join fractions complement each other, which is what keeps a two-cubic curve's
  // gradient and dash phase continuous across the join.
  assert.strictEqual(joinScaled + complement, JOIN_FRACTION_MAX);
}

{
  // The cheap path. Positions and width are rewritten; the flow velocity float and every appearance
  // byte are left exactly as the buffer held them, which is what lets the two paths interleave across
  // frames for the same curve.
  const buffers = makeElementBuffers();
  writeBezierVertices(buffers, singleCubic(), [10, 20, 30, 255], [40, 50, 60, 255],
    [70, 80, 90], 4, 0.75, LINE_TYPE.flow, 1);
  buffers.elementDataIndex = 0;
  writeBezierPositions(buffers, { xs: [100, 101, 102, 103], ys: [200, 201, 202, 203] }, 9);
  assert.strictEqual(buffers.elementDataIndex, 28 * (BEZIER_SEGMENTS + 1), 'same stride advance');
  assert.deepStrictEqual([...buffers.elementData.slice(0, 9)],
    [100, 200, 101, 201, 102, 202, 103, 203, 9], 'geometry and width are refreshed');
  assert.strictEqual(buffers.elementData[9], 0.75, 'the flow velocity slot is skipped, not zeroed');
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(44, 56)],
    [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 4],
    'and the twelve appearance bytes survive untouched');
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(40, 44)], [0, 50, 127, 127],
    'while the four bytes this path does own are rewritten');
}

{
  // All three rebuild levels advance the index and mapping cursors, because a curve's slot is reserved
  // whether or not it is written. Level 0 writes nothing at all.
  const full = makeLayer();
  packBezierPrimitive(true, full, {
    bezier: singleCubic(), lineStyle: 'dotted', webglColour: [1, 1, 1, 255],
    width: 2, flowVelocity: 0.75, itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.strictEqual(full.bezierBuffers.elementIndexIndex, 6 * BEZIER_SEGMENTS);
  assert.strictEqual(full.bezierBuffers.elementMappingIndex, 2 * (BEZIER_SEGMENTS + 1));
  assert.strictEqual(full.bezierBuffers.elementIntegerData[55], LINE_TYPE.dotted);
  // Width and flow velocity are ADJACENT floats and both were 2 and 0 in the fixture below, which
  // makes the two arguments interchangeable. Distinct non-zero values pin which is which: float 8 is
  // the width the vertex shader expands the ribbon by, float 9 the dash-phase velocity.
  assert.deepStrictEqual([...full.bezierBuffers.elementData.slice(8, 10)], [2, 0.75],
    'width in float 8, flow velocity in float 9');
  assert.deepStrictEqual([...full.bezierBuffers.elementIntegerData.slice(48, 52)],
    [1, 1, 1, 255], 'an absent second colour repeats the first, collapsing the gradient to flat');

  const moved = makeLayer();
  packBezierPrimitive(true, moved, {
    bezier: singleCubic(), webglColour: [1, 1, 1, 255], width: 2,
    itemPrimitives: { isHitTested: false },
  }, 1, false, 1);
  assert.strictEqual(moved.bezierBuffers.elementIndexIndex, 6 * BEZIER_SEGMENTS,
    'a move still reserves the index slots');
  assert.strictEqual(moved.bezierBuffers.elementIntegerData[44], 0,
    'but writes no colour bytes');

  const idle = makeLayer();
  packBezierPrimitive(true, idle, {
    bezier: singleCubic(), webglColour: [1, 1, 1, 255], width: 2,
    itemPrimitives: { isHitTested: false },
  }, 1, false, 0);
  assert.strictEqual(idle.bezierBuffers.elementDataIndex, 0, 'level 0 writes nothing');
  assert.strictEqual(idle.bezierBuffers.elementIndexIndex, 6 * BEZIER_SEGMENTS,
    'and still reserves the slots');

  // AN UNRECOGNISED STYLE IS SOLID, ENCODED AS 1 — the curve shaders' encoding, and the opposite of
  // `packLinePrimitive`'s `|| 0`. Every bezier fixture above either names a real style or writes no
  // appearance bytes at all, so the fallback itself was never observed.
  const unstyled = makeLayer();
  packBezierPrimitive(true, unstyled, {
    bezier: singleCubic(), lineStyle: 'nonsense', webglColour: [1, 1, 1, 255],
    width: 1, flowVelocity: 0, itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.strictEqual(unstyled.bezierBuffers.elementIntegerData[55], 1,
    'solid is 1 for a bezier, because the curve shaders reserve 0');

  // A primitive with no curve is skipped wholesale — `skip()` is the buffers' own reserve-and-move-on.
  const missing = makeLayer();
  packBezierPrimitive(true, missing, { itemPrimitives: {} }, 1, false, 2);
  assert.strictEqual(missing.bezierBuffers.skips, 1);
  const notWriting = makeLayer();
  packBezierPrimitive(false, notWriting, { bezier: singleCubic() }, 1, false, 2);
  assert.strictEqual(notWriting.bezierBuffers.skips, 1);
}

/* -------------------------------------------------- textured quads */

const atlasEntry = (overrides = {}) => ({
  u1: 0.1, v1: 0.2, u2: 0.3, v2: 0.4,
  cu1: 0.11, cv1: 0.21, cu2: 0.29, cv2: 0.39,
  textureBank: 5, colourComponentTexture: 1, maxDimension: 'width',
  isLoaded: true, isMissing: false, ...overrides,
});

{
  const layer = makeLayer();
  const primitive = {
    x1: 10, y1: 20, x2: 40, y2: 60, imageInflate: 3, anchorIndex: -1, specifier: 'im',
    itemPrimitives: { isHitTested: true }, webglShadowColour: [1, 2, 3, 4],
  };
  packTexturedQuad(primitive, atlasEntry(), [9, 8, 7, 200], layer, makeShapeList(),
    0.5, false, 2);
  const buffers = layer.triangleBuffers;
  assert.strictEqual(buffers.positionIndex, 24, 'one quad through the shared writers');
  assert.strictEqual(buffers.textureIndex, 84);
  // `imageInflate` is clamped to 2 and halved before it becomes the per-vertex width.
  assert.strictEqual(buffers.positionData[2], 1, 'inflate 3 clamps to 2, halved to 1');
  assert.deepStrictEqual([...buffers.colourData.slice(0, 4)], [9, 8, 7, 100]);
  // Plain (non-circular) images pass the flat uv rectangle, radius 0, and 0,0 -> 1,1 as the size pair
  // so the shader's texCoord.xy / texCoord.zw lands on the atlas uv directly.
  assert.deepStrictEqual([...buffers.textureData.slice(0, 4)].map(v => Math.round(v * 100) / 100),
    [0.1, 0.2, 0, 0]);
  assert.strictEqual(buffers.textureData[4], 5, 'the texture bank');
  assert.strictEqual(buffers.textureData[5], 1, 'and the colour-component texture');
  assert.strictEqual(buffers.textureData[6], 0, 'radius 0 — not a circular crop');
  // The tail of the texture group, which no assertion here read: a textured quad passes zero angles,
  // zero corner radii and zero text height. Those slots are live for rectangles and arcs, so writing
  // anything into them from an image would round or clip the sprite — visibly, and only on a chart
  // whose images happen to sit where a rectangle's radii are read.
  assert.deepStrictEqual([...buffers.textureData.slice(7, 14)], [0, 0, 0, 0, 0, 0, 0],
    'angles, four corner radii and text height are all zero for an image');
}

{
  // The `"ci"` branch: a circular image samples the atlas entry's CENTRED square (cu/cv) and passes a
  // non-zero radius so the fragment shader clips it to a disc. The radius is half the extent of the
  // axis `maxDimension` does NOT name — wider than tall means the height decides the inscribed circle.
  const wide = makeLayer();
  packTexturedQuad(
    { x1: 0, y1: 0, x2: 100, y2: 40, anchorIndex: -1, specifier: 'ci', itemPrimitives: {} },
    atlasEntry({ maxDimension: 'width' }), [1, 1, 1, 255], wide, makeShapeList(), 1, false, 2,
  );
  assert.strictEqual(wide.triangleBuffers.textureData[6], 20, 'half the height');
  assert.deepStrictEqual(
    [...wide.triangleBuffers.textureData.slice(0, 2)].map(v => Math.round(v * 100) / 100),
    [0.11, 0.21], 'and the centred uv rectangle');

  const tall = makeLayer();
  packTexturedQuad(
    { x1: 0, y1: 0, x2: 40, y2: 100, anchorIndex: -1, specifier: 'ci', itemPrimitives: {} },
    atlasEntry({ maxDimension: 'height' }), [1, 1, 1, 255], tall, makeShapeList(), 1, false, 2,
  );
  assert.strictEqual(tall.triangleBuffers.textureData[6], 20, 'half the width, symmetrically');

  // A missing image falls back to the plain rectangle even under `"ci"`, because the placeholder sprite
  // has no meaningful centred crop.
  const broken = makeLayer();
  packTexturedQuad(
    { x1: 0, y1: 0, x2: 40, y2: 100, anchorIndex: -1, specifier: 'ci', itemPrimitives: {} },
    atlasEntry({ isMissing: true }), [1, 1, 1, 255], broken, makeShapeList(), 1, false, 2,
  );
  assert.strictEqual(broken.triangleBuffers.textureData[6], 0);
}

{
  // Positions go on a SUPERSET of the appearance condition: at level 1 an absolute layer still moves
  // its vertices while writing no colour or texture.
  const layer = makeLayer({ useAbsolutePosition: true });
  packTexturedQuad(
    { x1: 1, y1: 2, x2: 3, y2: 4, anchorIndex: -1, specifier: 'im', itemPrimitives: {} },
    atlasEntry(), [1, 1, 1, 1], layer, makeShapeList(), 1, false, 1,
  );
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 0);
}

{
  // An UNLOADED image is tinted TRANSPARENT_WHITE rather than skipped, so it occupies its slot and
  // appears the moment the atlas fills in — no buffer rebuild when a download completes.
  const store = { get: url => atlasEntry({ isLoaded: url !== 'pending.png' }) };
  const loaded = makeLayer();
  packImagePrimitive(true, loaded, {
    id: 'n1', url: 'ok.png', x1: 0, y1: 0, x2: 1, y2: 1, anchorIndex: -1, specifier: 'im',
    itemPrimitives: {},
  }, 1, false, 2, store);
  assert.deepStrictEqual([...loaded.triangleBuffers.colourData.slice(0, 4)], [255, 255, 255, 255]);

  const pending = makeLayer();
  packImagePrimitive(true, pending, {
    id: 'n2', url: 'pending.png', x1: 0, y1: 0, x2: 1, y2: 1, anchorIndex: -1, specifier: 'im',
    itemPrimitives: {},
  }, 1, false, 2, store);
  assert.deepStrictEqual([...pending.triangleBuffers.colourData.slice(0, 4)], [255, 255, 255, 0]);

  // The chart background is special-cased to a transparent hit-test colour: it must never win a hit
  // test against anything drawn on top of it.
  const background = makeLayer();
  const backgroundPrimitive = {
    id: '_background', url: 'ok.png', x1: 0, y1: 0, x2: 1, y2: 1, anchorIndex: -1,
    specifier: 'im', webglShadowColour: [5, 6, 7], itemPrimitives: { isHitTested: true },
  };
  packImagePrimitive(true, background, backgroundPrimitive, 1, false, 2, store);
  assert.strictEqual(backgroundPrimitive.webglShadowColour, TRANSPARENT_BLACK);
  assert.deepStrictEqual([...background.triangleBuffers.shadowData.slice(0, 3)], [0, 0, 0]);

  const skipped = makeLayer();
  packImagePrimitive(false, skipped, {}, 1, false, 2, store);
  assert.strictEqual(skipped.triangleBuffers.skips, 1);
}

{
  // A font icon's atlas key is `text + (fontFamily || '')` — concatenated with no separator, which is
  // the glyph cache's own key shape, so two fonts rendering the same glyph get separate entries.
  const iconAtlas = {
    'AFontAwesome': atlasEntry({ textureBank: 3 }),
    'A': atlasEntry({ textureBank: 9 }),
  };
  const withFamily = makeLayer();
  packFontIconPrimitive(true, withFamily, {
    text: 'A', fontFamily: 'FontAwesome', x1: 0, y1: 0, x2: 1, y2: 1, anchorIndex: -1,
    specifier: 'fi', webglFontColour: [1, 2, 3, 255], itemPrimitives: {},
  }, 1, false, 2, iconAtlas);
  assert.strictEqual(withFamily.triangleBuffers.textureData[4], 3);
  const withoutFamily = makeLayer();
  packFontIconPrimitive(true, withoutFamily, {
    text: 'A', x1: 0, y1: 0, x2: 1, y2: 1, anchorIndex: -1, specifier: 'fi',
    webglFontColour: [1, 2, 3, 255], itemPrimitives: {},
  }, 1, false, 2, iconAtlas);
  assert.strictEqual(withoutFamily.triangleBuffers.textureData[4], 9, 'no family, bare key');
  const skipped = makeLayer();
  packFontIconPrimitive(false, skipped, {}, 1, false, 2, iconAtlas);
  assert.strictEqual(skipped.triangleBuffers.skips, 1);
}

/* -------------------------------------------------- straight lines */

{
  const buffers = makeElementBuffers();
  buffers.elementIntegerData[27] = 0xAB; // a sentinel in the byte the writer must never touch
  writeLineVertices(1, 2, 3, 4, [10, 20, 30, 200], [40, 50, 60, 100], [70, 80, 90],
    LINE_TYPE.flow, 5, 0.25, buffers, 0.5, false, 2);
  // Four vertices, ten floats each, and both cursors advanced by this writer itself — unlike the
  // bezier writer, which leaves them to its caller.
  assert.strictEqual(buffers.elementDataIndex, 4 * shaders.LINE_VERTEX_FLOATS);
  assert.strictEqual(buffers.elementIndexIndex, 6);
  assert.strictEqual(buffers.elementMappingIndex, 4);
  assert.deepStrictEqual([...buffers.elementIndex.slice(0, 6)], [0, 1, 2, 2, 1, 3],
    'six indices, written once rather than per vertex — the four vertices always stitch the same way');

  for (let vertex = 0; vertex < 4; vertex++) {
    const floatBase = vertex * 10;
    assert.deepStrictEqual([...buffers.elementData.slice(floatBase, floatBase + 6)],
      [1, 2, 3, 4, 5, 0.25], 'endpoints, width, flow velocity');
    const byteBase = (floatBase + 6) * 4;
    assert.strictEqual(buffers.elementIntegerData[byteBase], LINE_CORNER_ALONG[vertex]);
    assert.strictEqual(buffers.elementIntegerData[byteBase + 1], LINE_CORNER_ACROSS[vertex]);
    assert.strictEqual(buffers.elementIntegerData[byteBase + 2], 0, 'byte 26 is a reserved zero');
    assert.deepStrictEqual([...buffers.elementIntegerData.slice(byteBase + 4, byteBase + 16)],
      [10, 20, 30, 100, 40, 50, 60, 50, 70, 80, 90, LINE_TYPE.flow]);
  }
  // DEFECT 3, pinned. Byte 27 of the first vertex is genuinely never written — an actual gap in the
  // layout, accounted for by both the stride arithmetic and the shader's pointers. Asserted as
  // UNCHANGED so a later tidy-up that zeroes it (a behaviour change on a re-pack) fails here.
  assert.strictEqual(buffers.elementIntegerData[27], 0xAB, 'byte 27 is left exactly as it was');
}

{
  // Positions on any non-zero level, appearance only on a full rebuild: level 1 moves a line without
  // touching its colours.
  const buffers = makeElementBuffers();
  writeLineVertices(1, 2, 3, 4, [10, 20, 30, 255], null, null, 1, 5, 0, buffers, 1, false, 2);
  buffers.elementDataIndex = 0;
  buffers.elementIndexIndex = 0;
  buffers.elementMappingIndex = 0;
  writeLineVertices(9, 9, 9, 9, [1, 1, 1, 255], null, null, 1, 6, 0, buffers, 1, false, 1);
  assert.deepStrictEqual([...buffers.elementData.slice(0, 5)], [9, 9, 9, 9, 6], 'geometry moved');
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(28, 32)], [10, 20, 30, 255],
    'and the colour bytes are the ones written at level 2');

  const idle = makeElementBuffers();
  writeLineVertices(1, 2, 3, 4, [1, 1, 1, 1], null, null, 1, 5, 0, idle, 1, false, 0);
  assert.deepStrictEqual([...idle.elementData.slice(0, 5)], [0, 0, 0, 0, 0],
    'level 0 writes no data at all');
  assert.strictEqual(idle.elementIndexIndex, 6, 'while still reserving the slots');

  // The colour default chain: absent colour -> DEFAULT_ARC_COLOUR, absent second -> the first.
  const defaults = makeElementBuffers();
  writeLineVertices(0, 0, 1, 1, null, null, null, 1, 1, 0, defaults, 1, false, 2);
  assert.deepStrictEqual([...defaults.elementIntegerData.slice(28, 36)],
    [145, 146, 149, 255, 145, 146, 149, 255]);
  assert.deepStrictEqual([...defaults.elementIntegerData.slice(36, 39)], [0, 0, 0],
    'and an absent shadow colour is three zero bytes');
}

{
  // The line shader treats 0 as solid, so this packer's fallback is `|| 0` — where the arc and bezier
  // packers use `|| 1`. That difference is the reason LINE_TYPE's values start at 2.
  const layer = makeLayer();
  packLinePrimitive(true, layer, {
    x1: 0, y1: 0, x2: 1, y2: 1, webglColour: [1, 1, 1, 255], width: 1, flowVelocity: 0,
    lineStyle: 'nonsense', itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.strictEqual(layer.lineBuffers.elementIntegerData[39], 0,
    'an unrecognised style is solid, encoded as 0 for the line shader');
  const dashed = makeLayer();
  packLinePrimitive(true, dashed, {
    x1: 0, y1: 0, x2: 1, y2: 1, webglColour: [1, 1, 1, 255], width: 1, flowVelocity: 0,
    lineStyle: 'dashed', itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.strictEqual(dashed.lineBuffers.elementIntegerData[39], 2);
  const skipped = makeLayer();
  packLinePrimitive(false, skipped, {}, 1, false, 2);
  assert.strictEqual(skipped.lineBuffers.skips, 1);
}

/* ------------------------------------------------------- rectangles */

{
  // A rectangle has no texture, so the texture group carries GEOMETRY instead. The slot mapping is
  // undocumented anywhere in the code, which is exactly why it is asserted here.
  const layer = makeLayer();
  packRectangleQuad(
    { anchorIndex: -1, itemPrimitives: {}, webglShadowColour: [1, 2, 3] },
    10, 20, 50, 60, [4, 5, 6, 255], layer, makeShapeList(), 1,
    3, -3, false, 2, [7, 8], [1, 2, 3, 4], 12,
  );
  const texture = layer.triangleBuffers.textureData;
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24);
  assert.strictEqual(layer.triangleBuffers.positionData[2], 3, 'the stroke width rides in positions');
  assert.deepStrictEqual([...texture.slice(0, 14)], [
    40, 40,       // u1, v1: the rectangle's width and height (50-10, 60-20)
    40, 40,       // z1, w1: width and height again
    -3, 0,        // bankX carries the shape kind, bankY is zero
    -1,           // circleRadius: the "not a circle" sentinel
    7, 8,         // the angle slots carry the first two margins
    1, 2, 3, 4,   // corner radii
    12,           // text height
  ], 'every reused slot, in order');
  // u2/v2 are passed as 0,0, so vertex 1 (which takes u2, v1) reads 0 across and the width/height
  // pair in `z`/`w` is what actually interpolates.
  assert.deepStrictEqual([...texture.slice(14, 18)], [0, 40, 40, 40], 'vertex 1 of the same quad');
}

{
  // A missing colour zeroes all four coordinates first, collapsing the quad to a point while still
  // consuming its slot. Same reasoning as packQuad zeroing an unfilled circle's radius.
  const layer = makeLayer();
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 10, 20, 50, 60, null,
    layer, makeShapeList(), 1, 2, -1, false, 2, undefined);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24);
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(0, 2)], [0, 0]);
  assert.strictEqual(layer.triangleBuffers.textureData[0], 0, 'and the recorded size is zero');
  assert.deepStrictEqual([...layer.triangleBuffers.textureData.slice(7, 9)], [0, 0],
    'absent margins default to zero rather than undefined');

  // The absolute-position tail: no rebuild, but the vertices still move.
  const absolute = makeLayer({ useAbsolutePosition: true });
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 1, 2, 3, 4, [1, 1, 1, 1],
    absolute, makeShapeList(), 1, 0, -1, false, 1, null);
  assert.strictEqual(absolute.triangleBuffers.positionIndex, 24);
  assert.strictEqual(absolute.triangleBuffers.textureIndex, 0);
  const anchored = makeLayer();
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 1, 2, 3, 4, [1, 1, 1, 1],
    anchored, makeShapeList(), 1, 0, -1, false, 1, null);
  assert.strictEqual(anchored.triangleBuffers.positionIndex, 0, 'an anchored layer writes nothing');
}

{
  // Shape codes, checked in the order the source tests them: a selection border wins over a label
  // backing, which wins over a dashed one.
  const cases = [
    [{ isSelectionBorder: true, isLabelBacking: true, borderStyle: 'dashed' }, -5],
    [{ isLabelBacking: true, borderStyle: 'dashed' }, -4],
    [{ borderStyle: 'dashed' }, -3],
    [{ borderStyle: 'nonsense' }, -1],
  ];
  for (const [flags, expected] of cases) {
    const layer = makeLayer();
    packRectanglePrimitive(true, layer, {
      isFilled: false, borderColour: 'red', borderWidth: 2, x1: 0, y1: 0, x2: 4, y2: 4,
      webglBorderColour: [1, 1, 1, 255], itemPrimitives: {}, anchorIndex: -1, ...flags,
    }, 1, false, 2);
    assert.strictEqual(layer.triangleBuffers.textureData[4], expected,
      `border shape code ${expected}`);
  }
  // Fill codes: -4 for a label backing, -1 otherwise.
  const backing = makeLayer();
  packRectanglePrimitive(true, backing, {
    isFilled: true, isLabelBacking: true, borderWidth: -1, x1: 0, y1: 0, x2: 4, y2: 4,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(backing.triangleBuffers.textureData[4], -4);
}

{
  // The fill's margins gain `borderWidth / 2` when the shape is filled AND the width is non-negative,
  // so the fill is inset by half the border rather than bleeding under it. A NEGATIVE width is the
  // artifact's "no border reserved" encoding, and the two tests are independent of `borderColour`.
  const inset = makeLayer();
  packRectanglePrimitive(true, inset, {
    isFilled: true, borderColour: 'red', borderWidth: 6, selectionMargin: 2,
    x1: 0, y1: 0, x2: 4, y2: 4, webglFillColour: [1, 1, 1, 255],
    webglBorderColour: [2, 2, 2, 255], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  const texture = inset.triangleBuffers.textureData;
  assert.deepStrictEqual([texture[7], texture[8]], [2, 3], 'fill margins: selection, then half border');
  // The border quad is the second, 84 floats along, and always passes the selection margin alone.
  assert.deepStrictEqual([texture[84 + 7], texture[84 + 8]], [2, 0]);
  assert.strictEqual(inset.triangleBuffers.positionIndex, 48, 'two quads: fill then border');

  const negative = makeLayer();
  packRectanglePrimitive(true, negative, {
    isFilled: true, borderColour: 'red', borderWidth: -1, selectionMargin: 2,
    x1: 0, y1: 0, x2: 4, y2: 4, webglFillColour: [1, 1, 1, 255],
    webglBorderColour: [2, 2, 2, 255], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(negative.triangleBuffers.textureData[8], 0,
    'a negative width reserves no border, so the fill is not inset');
  assert.strictEqual(negative.triangleBuffers.positionIndex, 48,
    'yet the border quad is still packed, because borderColour is defined');
}

{
  // The skip path mirrors the write path quad for quad. Getting this count wrong is what misaligns a
  // buffer, which is why the branch is duplicated in src/ rather than folded.
  const both = makeLayer();
  packRectanglePrimitive(false, both, { isFilled: true, borderColour: 'red' }, 1, false, 2);
  assert.strictEqual(both.triangleBuffers.skips, 2);
  const fill = makeLayer();
  packRectanglePrimitive(false, fill, { isFilled: true }, 1, false, 2);
  assert.strictEqual(fill.triangleBuffers.skips, 1);
  const neither = makeLayer();
  packRectanglePrimitive(false, neither, { isFilled: false }, 1, false, 2);
  assert.strictEqual(neither.triangleBuffers.skips, 0);
}

/* ------------------------------ the positions-only bezier path, on a JOINED curve */

{
  // THE CHEAP PATH HAS ITS OWN COPY OF THE TWO-CUBIC MACHINERY, and until now nothing exercised it.
  // Every `writeBezierPositions` fixture above passes a SINGLE cubic, which never reaches the
  // halfway switch — so the second-half re-destructure, the origin reset, the negated segment count
  // and the complemented join fraction were all dead to the suite in this function, even though the
  // identical block in `writeBezierVertices` is covered. The two are separate transcriptions and a
  // slip in one is invisible from the other.
  //
  // The join fraction here is 0.3, deliberately NOT 0.25. `round(0.25 * 65535)` is 16384, an exact
  // multiple of 256, so the truncating `| 0` in the high-byte split has nothing to truncate and
  // dropping it changes no byte. 0.3 scales to 19661, which is not, and that is the only kind of
  // input that can tell the split apart from an untruncated one.
  const buffers = makeElementBuffers();
  // A sentinel across the whole reservation plus one vertex beyond it: a buffer of zeros cannot show
  // which floats were left unwritten, and the closing sample pair is exactly what a short vertex
  // count drops.
  buffers.elementIntegerData.fill(0xAB);
  const joined = {
    xs: [0, 10, 20, 30, 40, 50, 60], ys: [1, 11, 21, 31, 41, 51, 61], joinFraction: 0.3,
  };
  writeBezierPositions(buffers, joined, 7);

  const joinScaled = Math.round(0.3 * 65535);
  assert.strictEqual(joinScaled, 19661, 'not a multiple of 256, so the truncation is observable');
  const complement = JOIN_FRACTION_MAX - joinScaled;
  const asByte = value => value & 255;
  const bytesOf = vertex => [...buffers.elementIntegerData.slice(vertex * 56 + 40, vertex * 56 + 44)];
  const geometryOf = vertex => [...buffers.elementData.slice(vertex * 14, vertex * 14 + 8)];

  // Vertex 0 and vertex 51 are the first and LAST of the first half. The switch point is
  // `2 * (halfSegmentCount + 1)` = 52, so vertex 51 is the input that separates it from `2 * 25`.
  assert.deepStrictEqual(geometryOf(0), [0, 1, 10, 11, 20, 21, 30, 31], 'first half, first vertex');
  assert.deepStrictEqual(bytesOf(0),
    [0, 25, asByte((joinScaled / 256 | 0) - 128), asByte(joinScaled % 256 - 128)],
    'index 0, half the segment count, and the truncated two-byte join split');
  assert.strictEqual(bytesOf(0)[2], 204, 'the high byte, pinned literally: 76 - 128, not 76.8 - 128');
  assert.deepStrictEqual(geometryOf(51), [0, 1, 10, 11, 20, 21, 30, 31],
    'vertex 51 is still the FIRST cubic — the switch is at 52, not 50');
  assert.strictEqual(bytesOf(51)[0], 51, 'and its index has not been reset yet');

  // Vertex 52 is the first of the second half: second cubic, origin reset to 2 * 25, count negated,
  // join complemented.
  assert.deepStrictEqual(geometryOf(52), [30, 31, 40, 41, 50, 51, 60, 61],
    'the second half re-destructures from index 3, so it starts at the shared midpoint');
  assert.deepStrictEqual(bytesOf(52), [
    2,                                              // 52 - (2 * 25): subtracted, not added
    asByte(25 - BEZIER_SEGMENTS),                   // 25 - 50 = -25, flipped negative
    asByte((complement / 256 | 0) - 128),
    asByte(complement % 256 - 128),
  ], 'the whole second-half byte group');
  assert.strictEqual(bytesOf(52)[1], 231, 'a negative half-segment count, as the shader reads it');
  assert.notStrictEqual(bytesOf(52)[2], bytesOf(0)[2],
    'and the complemented join really is a different byte from the first half\'s');

  // The closing sample pair, and nothing past it. `2 * (BEZIER_SEGMENTS + 1)` vertices means 101 is
  // the last one written and 102 must still hold the sentinel.
  assert.deepStrictEqual(geometryOf(101), [30, 31, 40, 41, 50, 51, 60, 61],
    'vertex 101 is written — the vertex count includes the closing sample point');
  assert.strictEqual(bytesOf(101)[0], 51, 'its index, counted from the second-half origin');
  assert.deepStrictEqual(bytesOf(102), [0xAB, 0xAB, 0xAB, 0xAB],
    'and vertex 102 is untouched, so the loop stops exactly at its reservation');
  assert.strictEqual(buffers.elementDataIndex, 28 * (BEZIER_SEGMENTS + 1));
}

{
  // THE BEZIER INDEX PROLOGUE STARTS FROM THE BUFFER'S OWN CURSOR. Every fixture above begins with
  // `elementIndexIndex` and `elementMappingIndex` at 0, which makes "read the cursor" and "start at
  // 0" the same code. A second curve in the same buffer is what separates them — and that is the
  // normal case, since a layer packs every link into one buffer.
  const buffers = makeElementBuffers();
  buffers.elementIndexIndex = 6 * BEZIER_SEGMENTS;
  buffers.elementMappingIndex = 2 * (BEZIER_SEGMENTS + 1);
  buffers.elementIndex.fill(0xFFFF, 0, 6 * BEZIER_SEGMENTS);
  writeBezierVertices(buffers, singleCubic(), [1, 1, 1, 255], [1, 1, 1, 255], [1, 1, 1], 1, 0, 1, 1);
  assert.strictEqual(buffers.elementIndex[0], 0xFFFF,
    'the first curve\'s indices are not overwritten by the second');
  const base = 2 * (BEZIER_SEGMENTS + 1);
  assert.deepStrictEqual([...buffers.elementIndex.slice(6 * BEZIER_SEGMENTS, 6 * BEZIER_SEGMENTS + 6)],
    [base, base + 2, base + 1, base + 1, base + 2, base + 3],
    'and the second curve\'s indices are offset by the mapping index it was handed');
}

{
  // `packBezierPrimitive`'s LEVEL-1 CALL passes `link.width`, and the level-1 fixture above leaves
  // `flowVelocity` undefined — so the two arguments were interchangeable there. Float 8 is the width
  // the vertex shader expands the ribbon by; handing it the dash-phase velocity gives a hairline.
  const moved = makeLayer();
  packBezierPrimitive(true, moved, {
    bezier: singleCubic(), webglColour: [1, 1, 1, 255], width: 5, flowVelocity: 0.125,
    itemPrimitives: { isHitTested: false },
  }, 1, false, 1);
  assert.strictEqual(moved.bezierBuffers.elementData[8], 5,
    'the cheap path writes the WIDTH into float 8, not the flow velocity');
  assert.notStrictEqual(moved.bezierBuffers.elementData[8], 0.125, 'the two are not interchangeable');
}

{
  // A TEXTURED QUAD'S ACTUAL CORNERS AND PER-VERTEX UVS. The fixtures above read the width float, the
  // colours, and only vertex 0's `u1, v1` — so nothing checked that `top` comes from `y1` and `right`
  // from `x2`, and nothing read `u2`/`v2` at all, which are the floats every other vertex depends on.
  // The rectangle is deliberately NOT square and the uv extents deliberately unequal: a square quad
  // makes width and height interchangeable, and equal uv extents hide a transposed coordinate.
  const layer = makeLayer();
  packTexturedQuad(
    { x1: 10, y1: 20, x2: 70, y2: 40, anchorIndex: -1, specifier: 'im', itemPrimitives: {} },
    atlasEntry(), [1, 1, 1, 255], layer, makeShapeList(), 1, false, 2,
  );
  const position = layer.triangleBuffers.positionData;
  const corners = [];
  for (let vertex = 0; vertex < 6; vertex++) corners.push([position[vertex * 4], position[vertex * 4 + 1]]);
  assert.deepStrictEqual(corners,
    [[10, 20], [70, 20], [10, 40], [10, 40], [70, 20], [70, 40]],
    'left/top from x1/y1 and right/bottom from x2/y2, in the shared winding');
  const texture = layer.triangleBuffers.textureData;
  const round = value => Math.round(value * 100) / 100;
  const uvs = [];
  for (let vertex = 0; vertex < 6; vertex++) {
    uvs.push([round(texture[vertex * 14]), round(texture[vertex * 14 + 1])]);
  }
  assert.deepStrictEqual(uvs, [
    [0.1, 0.2], [0.3, 0.2], [0.1, 0.4], [0.1, 0.4], [0.3, 0.2], [0.3, 0.4],
  ], 'all four corners of the atlas rectangle reach the vertices that need them');
}

{
  // AN ANCHORED textured quad. Every fixture above passes `anchorIndex: -1`, which makes the argument
  // indistinguishable from a hardcoded sentinel — and an anchored glyph or icon is the common case,
  // not the exception. With the anchor slot dropped, a label would draw at the chart origin.
  const layer = makeLayer();
  const shapeList = makeShapeList([0, 0, 0], 4);
  shapeList.positionIndex = [4];
  packTexturedQuad(
    { x1: 0, y1: 0, x2: 2, y2: 2, anchorIndex: 0, specifier: 'im', itemPrimitives: {} },
    atlasEntry(), [1, 1, 1, 255], layer, shapeList, 1, false, 2,
  );
  for (let vertex = 0; vertex < 6; vertex++) {
    assert.strictEqual(layer.triangleBuffers.positionData[vertex * 4 + 3], 4,
      'the primitive\'s own anchor slot resolves to its buffer offset');
  }
}

{
  // writeLineVertices' COLOUR DEFAULT CHAIN, separated. The fixture above passes BOTH colours as null,
  // where "second falls back to the first" and "second falls back to the palette grey" give the same
  // bytes — the first colour IS the grey. A present first colour with an absent second is the only
  // input that tells them apart, and it is the common case: a single-colour link whose gradient must
  // collapse to flat rather than fade into grey.
  const buffers = makeElementBuffers();
  writeLineVertices(0, 0, 1, 1, [10, 20, 30, 200], null, null, 1, 1, 0, buffers, 1, false, 2);
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(28, 36)],
    [10, 20, 30, 200, 10, 20, 30, 200],
    'an absent second colour repeats the FIRST, not DEFAULT_ARC_COLOUR');
  assert.notStrictEqual(buffers.elementIntegerData[32], DEFAULT_ARC_COLOUR[0],
    'so the mid grey must not appear in the second half of the gradient');

  // `!= null`, not a truthiness test — same distinction as `writeArcColours`, and equally invisible to
  // any fixture that only ever passes an array or a nullish value.
  const falsy = makeElementBuffers();
  writeLineVertices(0, 0, 1, 1, 0, 0, null, 1, 1, 0, falsy, 1, false, 2);
  assert.deepStrictEqual([...falsy.elementIntegerData.slice(28, 36)], [0, 0, 0, 0, 0, 0, 0, 0],
    'a falsy non-null colour is honoured as given, not replaced by the palette grey');
  assert.notStrictEqual(falsy.elementIntegerData[28], DEFAULT_ARC_COLOUR[0]);
}

{
  // packLinePrimitive's ARGUMENT ORDER. The fixtures above use `0,0 -> 1,1` with width 1 and flow 0,
  // which makes the four endpoint arguments and the width/flow pair mutually interchangeable — a
  // regrouped call passes them all. Distinct values pin each slot: floats 0-3 are the endpoints in
  // x1,y1,x2,y2 order, float 4 the width, float 5 the dash-phase velocity.
  const layer = makeLayer();
  packLinePrimitive(true, layer, {
    x1: 11, y1: 22, x2: 33, y2: 44, webglColour: [1, 1, 1, 255], width: 5, flowVelocity: 0.375,
    lineStyle: 'dashed', itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.deepStrictEqual([...layer.lineBuffers.elementData.slice(0, 6)],
    [11, 22, 33, 44, 5, 0.375], 'x1, y1, x2, y2, width, flow velocity — each in its own slot');

  // The gradient fallback is the PACKER's `||`, and it is not redundant with the writer's `!= null`:
  // for a nullish second colour the two agree, so only a falsy non-nullish one shows that the packer's
  // chain is what stands between it and a zeroed gradient half.
  const falsySecond = makeLayer();
  packLinePrimitive(true, falsySecond, {
    x1: 0, y1: 0, x2: 1, y2: 1, webglColour: [10, 20, 30, 255], webglColour2: 0,
    width: 1, flowVelocity: 0, itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.deepStrictEqual([...falsySecond.lineBuffers.elementIntegerData.slice(28, 36)],
    [10, 20, 30, 255, 10, 20, 30, 255],
    'a falsy second colour is replaced by the first HERE, because the writer would not catch it');
}

{
  // packRectangleQuad's DEFAULTS AND ITS DEGENERATE COLLAPSE, both read back in full.
  //
  // A stroke width of 0 is a real input (an unbordered fill), and `borderWidth || 0` is
  // indistinguishable from `|| 1` unless something reads the width back on a falsy value. The
  // `cornerRadii` and `textHeight` parameter defaults have the same problem: the fixture above lets
  // both default and then reads neither slot.
  const plain = makeLayer();
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 0, 0, 8, 4, [1, 2, 3, 255],
    plain, makeShapeList(), 1, 0, -1, false, 2, [0, 0]);
  assert.strictEqual(plain.triangleBuffers.positionData[2], 0,
    'a zero stroke width stays zero — the shader reads it as the border to draw');
  assert.deepStrictEqual([...plain.triangleBuffers.textureData.slice(9, 13)], [0, 0, 0, 0],
    'the cornerRadii default is four zeros, or every rectangle would be rounded');
  assert.strictEqual(plain.triangleBuffers.textureData[13], 0,
    'and the textHeight default is zero');

  // THE COLLAPSE MUST ZERO ALL FOUR EDGES. The fixture above reads the top-left corner and the
  // recorded width, both of which come out zero if only `left`, `right` and `top` are zeroed —
  // `bottom` survives into the HEIGHT and into three of the six vertices, so a partial collapse
  // leaves a sliver drawn down the left edge of the chart rather than nothing.
  const collapsed = makeLayer();
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 10, 20, 50, 60, null,
    collapsed, makeShapeList(), 1, 0, -1, false, 2, [0, 0]);
  const position = collapsed.triangleBuffers.positionData;
  for (let vertex = 0; vertex < 6; vertex++) {
    assert.deepStrictEqual([position[vertex * 4], position[vertex * 4 + 1]], [0, 0],
      `vertex ${vertex} of a colourless rectangle sits on the origin`);
  }
  assert.deepStrictEqual([...collapsed.triangleBuffers.textureData.slice(0, 4)], [0, 0, 0, 0],
    'and its recorded width AND height are both zero');

  // The absolute-position tail writes the COLLAPSED box too, not the raw arguments. The fixture above
  // passes a colour, so the two are the same values there; a colourless primitive on an absolute layer
  // separates them, and that combination is what a hidden shape on a panning layer looks like.
  const absolute = makeLayer({ useAbsolutePosition: true });
  packRectangleQuad({ anchorIndex: -1, itemPrimitives: {} }, 10, 20, 50, 60, null,
    absolute, makeShapeList(), 1, 0, -1, false, 1, null);
  assert.strictEqual(absolute.triangleBuffers.positionIndex, 24, 'the tail still writes its quad');
  assert.deepStrictEqual([...absolute.triangleBuffers.positionData.slice(0, 2)], [0, 0],
    'from the collapsed box, not from x1/y1');
  assert.deepStrictEqual([absolute.triangleBuffers.positionData[20],
    absolute.triangleBuffers.positionData[21]], [0, 0], 'including its far corner');
}

{
  // WHICH COLOUR GOES ON WHICH QUAD, and the fill's stroke width. `packRectanglePrimitive` emits fill
  // then border; the fixtures above assert the margin slots and the quad COUNT but never read the
  // colour buffer, so the two colours were interchangeable — and a swap paints a node's fill in its
  // border colour, which is a visible defect on every bordered shape in a chart. The fill quad also
  // passes a hardcoded 0 as its stroke width, never the shape's border width: the fill is inset via
  // its margins instead, and passing the width would double the inset.
  const layer = makeLayer();
  packRectanglePrimitive(true, layer, {
    isFilled: true, borderColour: 'red', borderWidth: 6, selectionMargin: 2,
    x1: 0, y1: 0, x2: 8, y2: 4, webglFillColour: [10, 20, 30, 255],
    webglBorderColour: [40, 50, 60, 255], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  const colour = layer.triangleBuffers.colourData;
  assert.deepStrictEqual([...colour.slice(0, 4)], [10, 20, 30, 255], 'quad 1 is the FILL');
  assert.deepStrictEqual([...colour.slice(24, 28)], [40, 50, 60, 255], 'quad 2 is the BORDER');
  assert.strictEqual(layer.triangleBuffers.positionData[2], 0,
    'the fill quad carries a zero stroke width — it is inset by its margins, not stroked');
  assert.strictEqual(layer.triangleBuffers.positionData[24 + 2], 6,
    'while the border quad carries the shape\'s actual border width');

  // An absent selectionMargin is 0, not 1. Every fixture above sets one, so the `|| 0` was never read.
  const noMargin = makeLayer();
  packRectanglePrimitive(true, noMargin, {
    isFilled: true, borderWidth: -1, x1: 0, y1: 0, x2: 4, y2: 4,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {}, anchorIndex: -1,
  }, 1, false, 2);
  assert.strictEqual(noMargin.triangleBuffers.textureData[7], 0,
    'no selection margin means no inset at all');
}

/* ---------------- the written byte set, against the shaders' own attribute pointers */

{
  // WHICH BYTES THE WRITERS ACTUALLY TOUCH, cross-checked against the offsets each shader issues.
  //
  // Block 3 checks the STRIDES agree and block 4 checks individual values land where expected. Neither
  // can see a byte the writer never wrote: a buffer of zeros looks identical to a buffer whose bytes
  // were left alone, which is how the byte-27 gap stayed invisible for so long. Pre-filling with a
  // sentinel turns "unwritten" into an observable, and comparing the written SET against the union of
  // the shader's attribute ranges is what ties the two halves of the layout together — either side
  // moving on its own fails here.
  const sentinel = 0xAB;
  const writtenBytesOf = (buffers, stride) => {
    const written = [];
    for (let at = 0; at < stride; at++) {
      if (buffers.elementIntegerData[at] !== sentinel) written.push(at);
    }
    return written;
  };

  const bezierStride = shaders.BEZIER_VERTEX_FLOATS * 4;
  const bezier = makeElementBuffers();
  bezier.elementIntegerData.fill(sentinel);
  // Every value distinct from the sentinel, so "written" and "written with 0xAB" cannot be confused.
  writeBezierVertices(bezier, singleCubic(), [10, 20, 30, 200], [40, 50, 60, 100],
    [70, 80, 90], 4, 0.5, LINE_TYPE.dashed, 0.5);
  // The full writer owns every byte of the vertex: nothing in a bezier vertex is reserved.
  assert.strictEqual(writtenBytesOf(bezier, bezierStride).length, bezierStride,
    'writeBezierVertices leaves no gap in its 56-byte vertex');

  const bezierGl = makeGl();
  shaders.createBezierShader(bezierGl).drawItems(
    { shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera(),
  );
  const covered = (gl, stride) => {
    const bytes = new Set();
    const width = { FLOAT: 4, BYTE: 1, UNSIGNED_BYTE: 1, SHORT: 2, UNSIGNED_SHORT: 2 };
    for (const [, size, type, , declaredStride, offset] of gl.opsOf('vertexAttribPointer')) {
      assert.strictEqual(declaredStride, stride, 'every attribute shares the interleaved stride');
      for (let at = 0; at < size * width[type]; at++) bytes.add(offset + at);
    }
    return [...bytes].sort((a, b) => a - b);
  };
  assert.deepStrictEqual(covered(bezierGl, bezierStride),
    writtenBytesOf(bezier, bezierStride),
    'the bezier shader reads exactly the bytes the bezier writer writes — no gap, no overlap');

  // The LINE vertex is the interesting one: byte 27 sits INSIDE `a_vertexInfo` (4 unsigned bytes at
  // offset 24) and is deliberately never written. So the writer's set is the shader's set minus 27,
  // and asserting the difference is exactly {27} is what pins the gap as a single known hole rather
  // than "some bytes are missing".
  const lineStride = shaders.LINE_VERTEX_FLOATS * 4;
  const line = makeElementBuffers();
  line.elementIntegerData.fill(sentinel);
  writeLineVertices(1, 2, 3, 4, [10, 20, 30, 200], [40, 50, 60, 100], [70, 80, 90],
    LINE_TYPE.flow, 5, 0.25, line, 0.5, false, 2);
  const lineWritten = writtenBytesOf(line, lineStride);
  const lineGl = makeGl();
  shaders.createLineShader(lineGl).drawItems(
    { shadowType: 0, rebuildBuffers: 2, alwaysUpdate: false, useView: true },
    elementShaderBuffers(), camera(),
  );
  const lineCovered = covered(lineGl, lineStride);
  assert.deepStrictEqual(lineCovered.filter(at => !lineWritten.includes(at)), [27],
    'byte 27 is the ONLY byte the line shader reads and the line writer never writes');
  assert.deepStrictEqual(lineWritten.filter(at => !lineCovered.includes(at)), [],
    'and the writer never writes a byte no attribute reads');
  assert.strictEqual(line.elementIntegerData[27], sentinel,
    'stated the other way round: the gap still holds whatever the buffer held');
}
console.log('suite-webgl: line writers ok');

/* ============================================== 5. webglPrimitiveWriters */

const {
  buildTextAtlas, createAtlasBankContext, buildAtlasesForFonts, chooseAtlasTextureSize,
  measureFontGlyphRunWidth, layoutAndDrawAtlases, atlasContextForBank, drawFontGlyphs,
  layoutFontGlyphs, writeGlyphQuadTexture, writeTextQuads, packTextPrimitive,
  writeArrowheadArcShadow, writeArrowheadArcCore, writeArrowheadArcPositions,
  writeArrowheadArcColours, packArrowheadArc, writeArrowheadElement, packArrowhead,
  packTriangle, packTrianglePrimitive,
} = primitiveWriters;

/** A glyph resolver double: only `getNonEmojiGlyphs` is used by the atlas builders. */
const glyphResolverFor = glyphs => ({
  getNonEmojiGlyphs: () => glyphs,
  getGlyphsFromText: () => [],
});

{
  // buildTextAtlas is the entry point and it RESETS the font size first, so a rebuild after a previous
  // overflow starts large again instead of inheriting the halved size. Asserted by driving an overflow
  // (below) and then rebuilding here.
  const built = buildTextAtlas({ Arial: true }, glyphResolverFor(['a', 'b']), false);
  assert.strictEqual(built.fontSize, 128, 'the nominal rasterisation size');
  // Three banks always: the shader samples three unconditionally, so unused ones are 1x1 placeholders
  // with no `ctx` — safe precisely because nothing draws into them.
  assert.strictEqual(built.atlases.length, 3);
  assert.ok(built.atlases[0].ctx, 'bank 0 is real');
  assert.strictEqual(built.atlases[1].ctx, undefined, 'banks 1 and 2 are placeholders');
  assert.strictEqual(built.atlases[1].img.width, 1);
  assert.strictEqual(built.atlases[0].alphaChannel, false,
    'the text atlas is read additively per channel, so it carries no alpha');

  // ATLAS ALLOCATION INVARIANTS. Regular and bold are distinct keys at distinct positions, every uv
  // rectangle is inside the texture, and no two glyph boxes overlap on the same row/bank/channel.
  const glyphs = built.glyphInfo.Arial;
  assert.deepStrictEqual(Object.keys(glyphs).sort(), ['a', 'aB', 'b', 'bB'],
    'bold is a separate atlas entry, keyed with the B suffix');
  const placements = Object.entries(glyphs);
  for (const [key, placement] of placements) {
    assert.ok(placement.u1 >= 0 && placement.u2 <= 1, `${key} is inside the texture horizontally`);
    assert.ok(placement.u2 > placement.u1, `${key} has positive width`);
    // v1 is the box's BOTTOM (baseline + font size) and v2 its top (baseline - descender room), so v2
    // is the smaller of the two: the atlas is sampled with the canvas's downward y.
    assert.ok(placement.v2 < placement.v1, `${key}'s v pair runs bottom-to-top`);
    assert.ok(placement.v2 >= -1 && placement.v1 <= 1, `${key} is inside the texture vertically`);
    assert.strictEqual(placement.textureBank, 0, `${key} landed on the only real bank`);
    assert.ok(placement.colourComponent >= 0 && placement.colourComponent <= 2,
      `${key} uses a real colour channel`);
  }
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      const [keyA, a] = placements[i];
      const [keyB, b] = placements[j];
      if (a.textureBank !== b.textureBank || a.colourComponent !== b.colourComponent) continue;
      const separated = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y !== b.y;
      assert.ok(separated, `${keyA} and ${keyB} do not overlap`);
    }
  }
  // Padding is real: consecutive glyphs on a row are GLYPH_PADDING (16px) apart, not flush.
  assert.strictEqual(glyphs.b.x - (glyphs.a.x + glyphs.a.width), 16);
  assert.strictEqual(glyphs.a.x, 16, 'and the row starts at the same padding as its left margin');
}

{
  // The size probe: total advance of every glyph in every font and weight, divided by 3 because three
  // colour channels share the same texels. Small inputs fit the smallest candidate.
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a', 'b']), false);
  assert.strictEqual(chooseAtlasTextureSize(['Arial']), 256, 'two glyphs need the minimum');
  // The doubling loop is driven by area, so a large glyph set grows the texture. 400 glyphs at
  // 10px + 16px padding each, both weights, is well past 3 rows of 256.
  const many = Array.from({ length: 400 }, (unused, index) => String.fromCharCode(0x41 + index % 26));
  buildTextAtlas({ Arial: true }, glyphResolverFor(many), false);
  assert.ok(chooseAtlasTextureSize(['Arial']) > 256, 'a large glyph set grows the texture');
  assert.strictEqual(chooseAtlasTextureSize(['Arial']) % 256, 0, 'and stays a power-of-two multiple');
}

{
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a']), false);
  const context = make2dContext(makeCanvas());
  // Each glyph contributes its advance plus one padding, and the font string carries the weight prefix
  // and the fallback family — that string is what the measurement is only valid for.
  assert.strictEqual(measureFontGlyphRunWidth(context, ['a', 'b'], 'Arial', false), 52);
  assert.strictEqual(context.font, '128px Arial, sans-serif');
  measureFontGlyphRunWidth(context, ['a'], 'Arial', true);
  assert.strictEqual(context.font, 'bold 128px Arial, sans-serif', 'bold is a font-string prefix');
  // Arabic is measured at 11/14 of the nominal size, the same ratio textMeasurement applies to its
  // line height — so a mixed-script atlas keeps Arabic inside its box.
  measureFontGlyphRunWidth(context, ['\u0628'], 'Arial', false);
  assert.strictEqual(context.font, `${Math.floor(128 * 0.7857142857142857)}px Arial, sans-serif`);
}

{
  // Bank contexts are cleared to OPAQUE BLACK, not transparent: the atlas is read additively, so an
  // empty texel must contribute nothing to any channel and rgb(0,0,0) is that.
  const context = createAtlasBankContext(64, 0, false);
  assert.deepStrictEqual(context.calls[0], ['fillRect', 0, 0, 64, 64]);
  assert.strictEqual(context.canvas.width, 64);
  assert.strictEqual(context.canvas.id, 'webglDebugtextCanvas0', 'the debug id names kind and bank');
}

{
  // Painting is a SECOND pass, after the final texture size is known: `layoutFontGlyphs` only measures
  // and positions. `'lighter'` composition is what makes channel packing work — the three glyph sets
  // are summed rather than overwriting one another.
  const resolver = glyphResolverFor(['a', 'b']);
  const built = buildTextAtlas({ Arial: true }, resolver, false);
  const context = atlasContextForBank(built.atlases, 0, '128px Arial');
  assert.strictEqual(context.globalCompositeOperation, 'lighter');
  assert.strictEqual(context.font, '128px Arial');

  const fills = built.atlases[0].ctx.calls.filter(call => call[0] === 'fillText');
  assert.strictEqual(fills.length, 4, 'four glyphs painted: two characters, two weights');
  for (const call of fills) {
    assert.strictEqual(call[4], 'rgba(255,0,0,1)',
      'all four landed on the red channel of bank 0');
  }
  // The baseline is three quarters down the row, leaving the last quarter (DESCENDER_FACTOR) for
  // descenders.
  const placement = built.glyphInfo.Arial.a;
  const paintedA = fills.find(call => call[1] === 'a');
  assert.strictEqual(paintedA[3], placement.y + 0.75 * 128);
  assert.strictEqual(paintedA[2], placement.x, 'and the pen sits where the layout recorded it');
}

{
  // Arabic glyphs are lifted 8px because they are drawn at the reduced size and would otherwise sit
  // low in the box.
  const built = buildTextAtlas({ Arial: true }, glyphResolverFor(['\u0628']), false);
  const fill = built.atlases[0].ctx.calls.filter(call => call[0] === 'fillText')[0];
  assert.strictEqual(fill[3], built.glyphInfo.Arial['\u0628'].y + 0.75 * 128 - 8);
}

{
  // The overflow path. A texture far too small for the glyph set walks the three colour channels, then
  // the three banks, and finally throws — which is the signal `layoutAndDrawAtlases` retries on.
  // Note the glyph list comes from the module-level resolver, not from an argument: `layoutFontGlyphs`
  // re-reads `getNonEmojiGlyphs()` itself, which is why the resolver is installed rather than passed.
  const glyphs = Array.from({ length: 40 }, (unused, index) => String.fromCharCode(0x100 + index));
  buildTextAtlas({ Arial: true }, glyphResolverFor(glyphs), false);
  const atlases = [];
  const cursor = { x: 16, y: 48, colourComponent: 0, textureBank: 0 };
  assert.throws(
    () => layoutFontGlyphs(atlases, 40, { Arial: {} }, cursor, 'Arial', false, false),
    /restarting build with larger Texture/,
    'the last bank\'s last channel overflowing is a throw, not a silent truncation',
  );
  assert.strictEqual(cursor.textureBank, 2, 'all three banks were used first');
  assert.strictEqual(cursor.colourComponent, 2, 'and all three channels of the last one');
}

{
  // THE RETRY LOOP. `layoutFontGlyphs`' throw is caught, the texture is doubled, and the layout is
  // re-entered — which only works because `layout` resets `atlases` and the cursor on entry. Driven
  // through `layoutAndDrawAtlases` with a deliberately too-small initial size, since `buildTextAtlas`
  // would have picked a size that fits and the retry would never fire.
  //
  // This block covers the doubling only — no halving. The halving and the give-up arm are covered by
  // the next block, which reaches them for ~240ms; an earlier note here claimed they were unreachable
  // from a feasible fixture, and that was wrong.
  const glyphs = Array.from({ length: 300 }, (unused, index) => String.fromCharCode(0x100 + index));
  buildTextAtlas({ Arial: true }, glyphResolverFor(glyphs), false);
  const glyphInfo = { Arial: {} };
  const built = layoutAndDrawAtlases(glyphInfo, ['Arial'], 64, false);
  assert.strictEqual(built.fontSize, 128, 'growing the texture was enough — no halving needed');
  assert.strictEqual(Object.keys(glyphInfo.Arial).length, 600,
    'and after the retry every glyph is placed, in both weights');
  // Every placement is inside the final texture, which is the invariant a mid-retry leftover would
  // break: a stale `atlases` array from the failed attempt would leave uvs above 1.
  for (const placement of Object.values(glyphInfo.Arial)) {
    assert.ok(placement.u1 >= 0 && placement.u2 <= 1);
    assert.ok(placement.textureBank <= 2, 'and inside the three banks the shader samples');
  }
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a']), false);
}

{
  // THE HALVING AND THE GIVE-UP ARM, reached in full: 128 -> 64 -> 32 -> 16, then the console message
  // and a PARTIAL atlas handed back to the caller.
  //
  // How it is reached cheaply. `layoutAndDrawAtlases` takes the initial texture size as a parameter, so
  // the fixture starts at MAX_ATLAS_TEXTURE_SIZE itself: then the very first overflow doubles past the
  // maximum and every retry after it halves the font size. And each glyph is a 1650-code-point "glyph"
  // string, which the shared 2d double measures at 16500px — wider than any texture the retry loop
  // reaches, so every glyph consumes a whole row and a whole-atlas overflow costs one placement per
  // row rather than one per glyph box. 1320 glyphs in two weights overflow 4096 (198 rows), 8192 (756)
  // and 16384 (2627), and the fourth halving would take the font size to 16, below the floor of 32.
  //
  // Counts are pinned exactly, not as inequalities: the three mutants this block exists for
  // (MIN_ATLAS_FONT_SIZE lowered to 16, the floor test made `<=`, the give-up removed) all still give
  // up or still place glyphs, and only the arithmetic tells them apart.
  const glyphs = Array.from({ length: 1320 }, (unused, index) => `${'a'.repeat(1650)}${index}`);
  // An EMPTY font map installs the resolver and resets the font size to 128 without running a build,
  // which is what keeps the setup off the bill.
  buildTextAtlas({}, glyphResolverFor(glyphs), false);
  const glyphInfo = { Arial: {} };
  const logged = [];
  const realLog = console.log;
  console.log = (...args) => { logged.push(args.join(' ')); };
  let built;
  try {
    built = layoutAndDrawAtlases(glyphInfo, ['Arial'], 4096, false);
  } finally {
    console.log = realLog;
  }
  // The give-up is a LOG AND RETURN, not a throw: the caller is left with whatever the last failed
  // attempt laid out.
  assert.deepStrictEqual(logged, [
    'Number of unique text characters exceeded, try reducing the number of fonts or use canvas mode',
  ], 'the give-up arm logs exactly once, and only on the fourth attempt');
  // 16, not 32: the halving happens BEFORE the floor test, so the size that is reported is the one that
  // failed it. `< 32` gives up here; `<= 32` would have given up one attempt earlier, at 32.
  assert.strictEqual(built.fontSize, 16, 'the reported size is the one below the floor');
  assert.strictEqual(Object.keys(glyphInfo.Arial).length, 2627,
    'and the atlas is partial: 2627 of 2640 placements survive from the 16384 attempt');
  // Which 2627. Every regular glyph is placed and the last thirteen BOLD ones are not, because the
  // throw happened part-way through the bold pass.
  assert.ok(glyphInfo.Arial[`${'a'.repeat(1650)}1319`], 'the last regular glyph is placed');
  assert.ok(glyphInfo.Arial[`${'a'.repeat(1650)}1306B`], 'as is bold 1306');
  assert.strictEqual(glyphInfo.Arial[`${'a'.repeat(1650)}1307B`], undefined,
    'and the bold pass stops there — the throw truncated it');
  // The banks are the failed attempt's, at 16384. Under a lowered floor the loop would have gone on to
  // 32768 and succeeded, so the texture size is what separates "gave up" from "kept trying".
  assert.strictEqual(built.atlases.length, 3);
  assert.deepStrictEqual(built.atlases.map(atlas => atlas.img.width), [16384, 16384, 16384],
    'all three banks are real and all three are the 16384 attempt — no 1x1 placeholder padding ran');
  // The row height tracks the halved size: at font size 32 the baseline offset is 16 + 32/4 = 24, so
  // consecutive rows are 56 apart. A placement pair pins it.
  const first = glyphInfo.Arial[`${'a'.repeat(1650)}0`];
  const second = glyphInfo.Arial[`${'a'.repeat(1650)}1`];
  // Every glyph is wider than the texture, so even the first one wraps before it is placed: the cursor
  // starts at y = 24 and the first row used is 24 + 56.
  assert.strictEqual(first.y, 80, 'the first placement is already one row down');
  assert.strictEqual(second.y - first.y, 56, 'and rows are font size plus baseline offset apart');
  assert.strictEqual(first.v1, (80 + 32) / 16384, 'v1 is the box bottom, a halved font size below');
  assert.strictEqual(first.v2, (80 - 32 * 0.25) / 16384, 'and v2 the top, a halved descender above');
  // Restore the module's font size for every block after this one.
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a']), false);
}

{
  // buildAtlasesForFonts exposes the per-font lookup, closed over a `glyphInfo` that is still empty
  // when the accessor is created — which is why it must read through rather than capture.
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a']), false);
  const built = buildAtlasesForFonts({ Arial: true, Helvetica: true }, false);
  assert.strictEqual(typeof built.getGlyphInfoForFont, 'function');
  assert.ok(built.getGlyphInfoForFont('Arial').a, 'each font gets its own glyph table');
  assert.ok(built.getGlyphInfoForFont('Helvetica').a);
  assert.notStrictEqual(built.getGlyphInfoForFont('Arial'), built.getGlyphInfoForFont('Helvetica'));
  assert.strictEqual(built.getGlyphInfoForFont('Nothing'), undefined, 'and an unknown font is absent');
  // Two fonts share one bank's channels rather than taking a bank each, so the second font's glyphs
  // are packed after the first's on the same row.
  assert.ok(built.getGlyphInfoForFont('Helvetica').a.x > built.getGlyphInfoForFont('Arial').a.x);
}

{
  // A directly-driven layoutAndDrawAtlases, to pin the placeholder padding independently of a build.
  buildTextAtlas({ Arial: true }, glyphResolverFor(['a']), false);
  const glyphInfo = { Arial: {} };
  const result = layoutAndDrawAtlases(glyphInfo, ['Arial'], 512, false);
  assert.strictEqual(result.atlases.length, 3);
  assert.strictEqual(result.glyphInfo, glyphInfo, 'the caller\'s object is filled in place');
  assert.ok(result.atlases.every(atlas => atlas.rebuild === false && atlas.texture === undefined),
    'no bank claims a texture yet — the shader creates those on first upload');
}

/* --------------------------------------------------------------- text quads */

{
  const buffers = makeTriangleBuffers(4);
  writeGlyphQuadTexture(buffers, 0.1, 0.2, 0.3, 0.4, 14, 2, 1);
  // All four of z1, w1, z2, w2 are the same glyph box size, so the shader's texCoord.xy / texCoord.zw
  // resolves inside the glyph box independent of where the glyph sits in the atlas.
  assert.deepStrictEqual([...buffers.textureData.slice(0, 14)].map(v => Math.round(v * 100) / 100),
    [0.1, 0.2, 14, 14, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.strictEqual(buffers.textureData[4], 1, 'bankX carries the texture bank');
  assert.strictEqual(buffers.textureData[5], 2, 'and bankY the colour channel');
}

const glyphPlacement = (overrides = {}) => ({
  u1: 0.1, v1: 0.5, u2: 0.2, v2: 0.4, width: 40, colourComponent: 0, textureBank: 0, ...overrides,
});

{
  const buffers = makeTriangleBuffers(8);
  const primitive = {
    webglFontColour: [10, 20, 30, 200], fontSize: 14, wmargin: 5, yOffset: 2,
    paddingFactor: 0.5, x1: 100, y1: 200, anchorIndex: -1,
  };
  writeTextQuads(buffers, primitive, [glyphPlacement(), glyphPlacement({ width: 20 })],
    128, makeShapeList(), 0.5, false, 2, false);
  assert.strictEqual(buffers.positionIndex, 48, 'one quad per glyph');
  assert.strictEqual(buffers.textureIndex, 168);
  assert.strictEqual(buffers.colourIndex, 48);
  // The default scale is 14/128; the glyph box is therefore exactly the primitive's font size.
  const scale = 0.109375;
  const glyphHeight = 128 * scale;
  assert.strictEqual(glyphHeight, 14);
  const baseline = 200 + 2 + 14 * 0.25;
  // First glyph: pen at 0, so left = x1 + wmargin, and the box runs from baseline + height down to
  // baseline - the descender lift (bank 0, so the lift applies).
  assert.strictEqual(buffers.positionData[0], 105);
  assert.strictEqual(buffers.positionData[1], baseline + glyphHeight);
  assert.strictEqual(buffers.positionData[4], 105 + 40 * scale, 'and the box is width * scale wide');
  assert.strictEqual(buffers.positionData[21], baseline - glyphHeight * 0.25);
  // Second glyph starts exactly where the first ended: the pen advances by the scaled glyph width.
  assert.strictEqual(buffers.positionData[24], 105 + 40 * scale);
  // A glyph's shadow is always TRANSPARENT_BLACK — text is never independently hit-tested.
  assert.deepStrictEqual([...buffers.shadowData.slice(0, 3)], [0, 0, 0]);
  assert.deepStrictEqual([...buffers.colourData.slice(0, 4)], [10, 20, 30, 100]);
}

{
  // A non-default font size recomputes the scale. It is transcribed in the artifact's unreduced form
  // because the two divisions are not associative in floating point and the atlas uvs were computed
  // the same way, so the assertion uses the same expression.
  const buffers = makeTriangleBuffers(4);
  writeTextQuads(buffers, {
    webglFontColour: [1, 1, 1, 255], fontSize: 28, wmargin: 0, yOffset: 0, paddingFactor: 0,
    x1: 0, y1: 0, anchorIndex: -1,
  }, [glyphPlacement()], 128, makeShapeList(), 1, false, 2, false);
  const scale = 26 / 128 * (28 / 26);
  assert.strictEqual(buffers.positionData[1], 128 * scale, 'the glyph box tracks the font size');

  // No font colour means scale 0: every quad collapses to a point, and the slots are still consumed so
  // later vertices stay aligned.
  const invisible = makeTriangleBuffers(4);
  writeTextQuads(invisible, {
    fontSize: 14, wmargin: 0, yOffset: 0, paddingFactor: 0, x1: 0, y1: 0, anchorIndex: -1,
  }, [glyphPlacement(), glyphPlacement()], 128, makeShapeList(), 1, false, 2, false);
  assert.strictEqual(invisible.positionIndex, 48, 'the slots are consumed');
  assert.deepStrictEqual([...invisible.positionData.slice(0, 2)], [0, 0], 'but nothing has extent');

  // Bank 3 is the placeholder bank, whose glyphs have no descender room reserved — lifting it would
  // crop them, so the lift applies only to banks 0-2.
  const placeholder = makeTriangleBuffers(4);
  writeTextQuads(placeholder, {
    webglFontColour: [1, 1, 1, 255], fontSize: 14, wmargin: 0, yOffset: 0, paddingFactor: 0,
    x1: 0, y1: 0, anchorIndex: -1,
  }, [glyphPlacement({ textureBank: 3 })], 128, makeShapeList(), 1, false, 2, false);
  assert.strictEqual(placeholder.positionData[21], 0, 'no lift on the placeholder bank');

  // Level 1 with a non-absolute layer writes nothing; with an absolute one it rewrites everything,
  // because a text run's quads are geometry the shader cannot re-derive.
  const idle = makeTriangleBuffers(4);
  writeTextQuads(idle, {
    webglFontColour: [1, 1, 1, 255], fontSize: 14, wmargin: 0, yOffset: 0, paddingFactor: 0,
    x1: 0, y1: 0, anchorIndex: -1,
  }, [glyphPlacement()], 128, makeShapeList(), 1, false, 1, false);
  assert.strictEqual(idle.positionIndex, 0);
}

{
  // The backing rectangle is extended by `fontSize * paddingFactor` and packed with shape code -4, the
  // label-backing marker, so the shader rounds its corners the way label backings are rounded.
  const layer = makeLayer();
  const glyphs = [glyphPlacement(), glyphPlacement(), glyphPlacement()];
  packTextPrimitive(true, layer, {
    back: true, webglBackColour: [1, 2, 3, 255], webglFontColour: [4, 5, 6, 255],
    fontSize: 14, paddingFactor: 0.5, wmargin: 0, yOffset: 0, x1: 0, y1: 0, x2: 100, y2: 20,
    anchorIndex: -1, itemPrimitives: makeShapeList(),
  }, 1, false, 2, glyphs, 128);
  assert.strictEqual(layer.triangleBuffers.textureData[4], -4, 'the backing quad is a label backing');
  assert.strictEqual(layer.triangleBuffers.textureData[1], 20 + 7,
    'and its height carries the vertical padding');
  assert.strictEqual(layer.triangleBuffers.positionIndex, 24 * (1 + glyphs.length),
    'one quad for the backing plus one per glyph');

  // Not writing must skip BOTH parts, or every later cursor is out: one skip for the backing quad and
  // skipMany for the run.
  const skipped = makeLayer();
  packTextPrimitive(false, skipped, { back: true }, 1, false, 2, glyphs, 128);
  assert.strictEqual(skipped.triangleBuffers.skips, 1);
  assert.deepStrictEqual(skipped.triangleBuffers.skipManyCalls, [3]);
  assert.strictEqual(skipped.triangleBuffers.positionIndex, 24 * 4,
    'landing exactly where the written version would have');

  const noBacking = makeLayer();
  packTextPrimitive(false, noBacking, { back: false }, 1, false, 2, glyphs, 128);
  assert.strictEqual(noBacking.triangleBuffers.skips, 0, 'no backing, no backing skip');
  assert.deepStrictEqual(noBacking.triangleBuffers.skipManyCalls, [3]);
}

/* ---------------------------------------------------- arrowhead arcs */

{
  const buffers = makeArcBuffers(1);
  writeArrowheadArcShadow(buffers.shadowData, buffers, 1, 2, 3);
  assert.strictEqual(buffers.shadowIndex, 12, 'three vertices x 4 bytes');
  // The fourth byte is the per-corner line type 5, 6, 7 — the range the fragment shader tests with
  // `lineType >= 5` to recognise an arrowhead.
  assert.deepStrictEqual([...buffers.shadowData.slice(0, 12)],
    [1, 2, 3, 5, 1, 2, 3, 6, 1, 2, 3, 7]);

  const core = makeArcBuffers(1);
  writeArrowheadArcCore(core.coreData, core);
  assert.strictEqual(core.coreIndex, 9);
  // A barycentric identity, one axis per corner — what lets the fragment shader antialias three edges.
  assert.deepStrictEqual([...core.coreData.slice(0, 9)], [0, 1, 0, 1, 0, 0, 0, 0, 1]);

  const positions = makeArcBuffers(1);
  writeArrowheadArcPositions(positions.positionData, positions, 1, 2, 3, 4, 5, 6);
  assert.strictEqual(positions.positionIndex, 18, 'three vertices x 6 floats');
  // Every vertex carries the WHOLE triangle, because the arc shader expands the arrowhead's curve from
  // all three corners; the barycentric triple is what distinguishes the vertices.
  assert.deepStrictEqual([...positions.positionData.slice(0, 18)],
    [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6]);

  const colours = makeArcBuffers(1);
  writeArrowheadArcColours(colours.colourData, colours, 10, 20, 30, 200, 0.5);
  assert.strictEqual(colours.colourIndex, 24, 'three vertices x 8 bytes');
  for (let vertex = 0; vertex < 3; vertex++) {
    assert.deepStrictEqual([...colours.colourData.slice(vertex * 8, vertex * 8 + 8)],
      [10, 20, 30, 100, 10, 20, 30, 100],
      'an arrowhead has one colour, so both gradient slots get the same value');
  }
}

{
  // The same two-condition split as everywhere else: appearance on a rebuild or force, positions on
  // anything other than level 0.
  const full = makeArcBuffers(1);
  packArrowheadArc(full, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [7, 8, 9], 1, false, 2);
  assert.strictEqual(full.shadowIndex, 12);
  assert.strictEqual(full.colourIndex, 24);
  assert.strictEqual(full.coreIndex, 9);
  assert.strictEqual(full.positionIndex, 18);

  const moved = makeArcBuffers(1);
  packArrowheadArc(moved, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], null, 1, false, 1);
  assert.strictEqual(moved.positionIndex, 18, 'a move rewrites positions');
  assert.strictEqual(moved.colourIndex, 0, 'and nothing else');

  const idle = makeArcBuffers(1);
  packArrowheadArc(idle, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], null, 1, false, 0);
  assert.strictEqual(idle.positionIndex, 0);
  const defaulted = makeArcBuffers(1);
  packArrowheadArc(defaulted, 0, 0, 0, 0, 0, 0, [1, 1, 1, 1], null, 1, true, 0);
  assert.deepStrictEqual([...defaulted.shadowData.slice(0, 3)], [0, 0, 0],
    'an absent shadow colour is three zero bytes');
}

/* --------------------------------------- arrowhead lines and beziers */

{
  // A LINE arrowhead: 6 float corners then 16 bytes at float offset 6, and the cursor advances by
  // vertexFloats + 4 — ten floats — not by the six actually written.
  const buffers = makeElementBuffers();
  writeArrowheadElement(buffers, 6, 1, 2, 3, 4, 5, 6, [10, 20, 30, 200], [40, 50, 60],
    0.5, false, 2);
  assert.strictEqual(buffers.elementDataIndex, 3 * (6 + 4), 'three vertices of ten floats');
  assert.strictEqual(6 + 4, shaders.LINE_VERTEX_FLOATS, 'which is the line vertex stride');
  assert.strictEqual(buffers.elementIndexIndex, 3);
  assert.strictEqual(buffers.elementMappingIndex, 3);
  assert.deepStrictEqual([...buffers.elementIndex.slice(0, 3)], [0, 1, 2]);
  const firstFour = [[0, 1, 0, 0], [1, 0, 0, 1], [0, 0, 1, 2]];
  for (let vertex = 0; vertex < 3; vertex++) {
    const floatAt = vertex * 10;
    assert.deepStrictEqual([...buffers.elementData.slice(floatAt, floatAt + 6)], [1, 2, 3, 4, 5, 6],
      'all three corners on every vertex');
    const byteAt = (floatAt + 6) * 4;
    // Only the first four bytes differ between the vertices: the barycentric triple and the corner
    // number. Everything after is the colour twice and the shadow plus the arrowhead line type.
    assert.deepStrictEqual([...buffers.elementIntegerData.slice(byteAt, byteAt + 16)], [
      ...firstFour[vertex],
      10, 20, 30, 100,
      10, 20, 30, 100,
      40, 50, 60, 5,
    ], `vertex ${vertex}`);
  }
}

{
  // A BEZIER arrowhead uses the same three vertices at a 14-float stride: its shader reads four extra
  // floats between the corners and the integer block, written by the curve's own geometry pass.
  const buffers = makeElementBuffers();
  writeArrowheadElement(buffers, 10, 1, 2, 3, 4, 5, 6, [1, 1, 1, 255], [2, 2, 2], 1, false, 2);
  assert.strictEqual(buffers.elementDataIndex, 3 * (10 + 4));
  assert.strictEqual(10 + 4, shaders.BEZIER_VERTEX_FLOATS, 'the bezier vertex stride');
  assert.strictEqual(buffers.elementIntegerData[(0 + 10) * 4 + 3], 0, 'corner 0 of the first vertex');
  assert.strictEqual(buffers.elementIntegerData[(14 + 10) * 4 + 3], 1);
  assert.strictEqual(buffers.elementIntegerData[(28 + 10) * 4 + 3], 2);

  // The index and mapping cursors advance unconditionally, so a skipped arrowhead still occupies its
  // three index slots — but the indices themselves are only written on a rebuild.
  const idle = makeElementBuffers();
  writeArrowheadElement(idle, 6, 1, 2, 3, 4, 5, 6, [1, 1, 1, 1], null, 1, false, 1);
  assert.strictEqual(idle.elementIndexIndex, 3);
  assert.strictEqual(idle.elementMappingIndex, 3);
  assert.deepStrictEqual([...idle.elementIndex.slice(0, 3)], [0, 0, 0], 'no indices written');
  assert.deepStrictEqual([...idle.elementData.slice(0, 6)], [1, 2, 3, 4, 5, 6],
    'yet the corners still move, because level 1 is a move');
}

{
  // Dispatch by link shape, each to a DIFFERENT buffer family and stride. `None` writes nothing at all,
  // which is correct: a primitive with no arrowhead never reaches here.
  const line = makeLayer();
  packArrowhead(true, line, {
    arrowhead: LinkShape.Line, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(line.lineBuffers.elementDataIndex, 30);
  assert.strictEqual(line.bezierBuffers.elementDataIndex, 0);
  assert.strictEqual(line.arcBuffers.positionIndex, 0);

  const bezier = makeLayer();
  packArrowhead(true, bezier, {
    arrowhead: LinkShape.Bezier, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(bezier.bezierBuffers.elementDataIndex, 42);
  assert.strictEqual(bezier.lineBuffers.elementDataIndex, 0);

  const arc = makeLayer();
  packArrowhead(true, arc, {
    arrowhead: LinkShape.Arc, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(arc.arcBuffers.positionIndex, 18);

  const none = makeLayer();
  packArrowhead(true, none, {
    arrowhead: LinkShape.None, x1: 0, y1: 0, x2: 0, y2: 0, x3: 0, y3: 0,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(none.lineBuffers.elementDataIndex, 0);
  assert.strictEqual(none.bezierBuffers.elementDataIndex, 0);
  assert.strictEqual(none.arcBuffers.positionIndex, 0);

  // `shouldWrite` is accepted and never read — the three writers decide from force and rebuildLevel.
  // Pinned, because the parameter is passed positionally by packTrianglePrimitive.
  const ignored = makeLayer();
  packArrowhead(false, ignored, {
    arrowhead: LinkShape.Line, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(ignored.lineBuffers.elementDataIndex, 30, 'shouldWrite=false writes anyway');
}

/* ------------------------------------------------------------ triangles */

{
  const layer = makeLayer();
  const shapeList = makeShapeList([0, 0, 0], 0);
  packTriangle({ anchorIndex: 0, webglShadowColour: [7, 8, 9] },
    1, 2, 3, 4, 5, 6, [10, 20, 30, 200], -2, layer, shapeList, 0.5, false, 2);
  const buffers = layer.triangleBuffers;
  assert.strictEqual(buffers.positionIndex, 12, 'three vertices x 4 floats');
  assert.strictEqual(buffers.colourIndex, 12, 'three vertices x 4 bytes');
  assert.strictEqual(buffers.shadowIndex, 12);
  assert.strictEqual(buffers.textureIndex, 42, 'three vertices x 14 floats');
  assert.deepStrictEqual([...buffers.positionData.slice(0, 12)],
    [1, 2, 0, 0, 3, 4, 0, 0, 5, 6, 0, 0],
    'each corner, a zero width, and the anchor offset');
  for (let vertex = 0; vertex < 3; vertex++) {
    assert.deepStrictEqual([...buffers.colourData.slice(vertex * 4, vertex * 4 + 4)],
      [10, 20, 30, 100]);
    // The shadow's fourth byte is 0, not a corner number: a triangle's vertices are distinguished by
    // the barycentric triple in textureData instead.
    assert.deepStrictEqual([...buffers.shadowData.slice(vertex * 4, vertex * 4 + 4)],
      [7, 8, 9, 0]);
  }
  const barycentric = [[0, 1, 0], [1, 0, 0], [0, 0, 1]];
  for (let vertex = 0; vertex < 3; vertex++) {
    const at = vertex * 14;
    assert.deepStrictEqual([...buffers.textureData.slice(at, at + 3)], barycentric[vertex]);
    assert.strictEqual(buffers.textureData[at + 4], -2, 'slot 4 carries the shape marker');
    assert.deepStrictEqual([...buffers.textureData.slice(at + 5, at + 14)], Array(9).fill(0),
      'and everything after it is zero — a triangle has no texture');
  }
}

{
  // Shadow default is OPAQUE WHITE here, not transparent black: a triangle with no hit-test colour
  // still writes an opaque entry.
  const layer = makeLayer();
  packTriangle({ anchorIndex: 0 }, 1, 2, 3, 4, 5, 6, null, -2, layer,
    makeShapeList([0, 0, 0], 0), 1, false, 2);
  assert.deepStrictEqual([...layer.triangleBuffers.shadowData.slice(0, 4)], [255, 255, 255, 0]);
  // No colour zeroes all six coordinates rather than skipping the write — the slots must be consumed
  // or every later vertex shifts.
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(0, 12)],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(0, 4)], [255, 255, 255, 255],
    'and the colour buffer still gets OPAQUE_WHITE');
}

{
  // CPU-side rotation for an absolute layer: the corners are rotated by -rotation and translated by
  // the anchor's position, and the offset becomes -1, the "already positioned" sentinel.
  const layer = makeLayer({ useAbsolutePosition: true });
  const angle = Math.PI / 2;
  const shapeList = makeShapeList([100, 200, angle], 0);
  packTriangle({ anchorIndex: 0 }, 10, 0, 0, 10, 0, 0, [1, 1, 1, 255], -2, layer, shapeList,
    1, false, 2);
  const round = value => Math.round(value * 1e6) / 1e6;
  const positions = layer.triangleBuffers.positionData;
  assert.deepStrictEqual([round(positions[0]), round(positions[1])], [100, 210],
    'x\' = x cos + y sin, y\' = y cos - x sin, with the angle negated, then translated');
  assert.deepStrictEqual([round(positions[4]), round(positions[5])], [90, 200],
    'the second corner turns the same way — the two-temporary swap reads no overwritten value');
  for (let vertex = 0; vertex < 3; vertex++) {
    assert.strictEqual(positions[vertex * 4 + 3], -1, 'and every vertex reports "already positioned"');
  }

  // With no rotation the corners are only translated.
  const flat = makeLayer({ useAbsolutePosition: true });
  packTriangle({ anchorIndex: 0 }, 1, 2, 3, 4, 5, 6, [1, 1, 1, 255], -2, flat,
    makeShapeList([100, 200, 0], 0), 1, false, 2);
  assert.deepStrictEqual([...flat.triangleBuffers.positionData.slice(0, 2)], [101, 202]);
}

{
  // DEFECT 2, pinned. `packTriangle` reads `shapeList.positionIndex[anchorIndex]` with no `-1` guard —
  // unlike `writeQuadPositions`, which tests `anchorSlot > -1` first. An un-anchored primitive
  // therefore stores `undefined`, i.e. NaN, as its anchor offset. Documented in src/ as known and
  // deliberately not repaired; asserted here so it cannot change unnoticed.
  const layer = makeLayer();
  packTriangle({ anchorIndex: -1 }, 1, 2, 3, 4, 5, 6, [1, 1, 1, 255], -2, layer,
    makeShapeList([0, 0, 0], 0), 1, false, 2);
  assert.ok(Number.isNaN(layer.triangleBuffers.positionData[3]),
    'an un-anchored triangle writes NaN into the anchor slot');
  assert.ok(Number.isNaN(layer.triangleBuffers.positionData[11]), 'on every vertex');
}

{
  // Three write conditions, not two: at level 1 with an absolute layer, only positions move.
  const layer = makeLayer({ useAbsolutePosition: true });
  packTriangle({ anchorIndex: 0 }, 1, 2, 3, 4, 5, 6, [1, 1, 1, 255], -2, layer,
    makeShapeList([0, 0, 0], 0), 1, false, 1);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 12);
  assert.strictEqual(layer.triangleBuffers.colourIndex, 0);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 0);
}

{
  // Fill and border are two SEPARATE triangles at the same coordinates, differing only in colour —
  // which is why no width is passed. `-2` is the plain-triangle marker in both calls.
  const both = makeLayer();
  const primitive = {
    isFilled: true, borderWidth: 2, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2, anchorIndex: 0,
    webglFillColour: [1, 1, 1, 255], webglBorderColour: [2, 2, 2, 255],
    itemPrimitives: makeShapeList([0, 0, 0], 0),
  };
  packTrianglePrimitive(true, both, primitive, 1, false, 2);
  assert.strictEqual(both.triangleBuffers.positionIndex, 24, 'two triangles');
  assert.deepStrictEqual([...both.triangleBuffers.colourData.slice(12, 16)], [2, 2, 2, 255],
    'the second is the border colour');
  assert.strictEqual(both.triangleBuffers.textureData[14 * 3 + 4], -2);

  const fillOnly = makeLayer();
  packTrianglePrimitive(true, fillOnly, { ...primitive, borderWidth: 0 }, 1, false, 2);
  assert.strictEqual(fillOnly.triangleBuffers.positionIndex, 12);

  // An arrowhead primitive routes to the arrowhead path instead, touching no triangle buffer.
  const arrow = makeLayer();
  packTrianglePrimitive(true, arrow, {
    arrowhead: LinkShape.Line, x1: 0, y1: 0, x2: 1, y2: 1, x3: 2, y3: 2,
    webglFillColour: [1, 1, 1, 255], itemPrimitives: {},
  }, 1, false, 2);
  assert.strictEqual(arrow.triangleBuffers.positionIndex, 0);
  assert.strictEqual(arrow.lineBuffers.elementDataIndex, 30);
}
/* -------------------- the atlas layout, exactly rather than relationally */

/**
 * A measuring-context double that RECORDS the font every measurement was taken at.
 *
 * The blocks above asserted the atlas layout with `assert.ok(u1 >= 0 && u2 <= 1)` and
 * `assert.ok(u2 > u1)` — true of the right rectangle and of almost every wrong one. They also could not
 * see the font string at all, so the bold pass, the fallback family and the Arabic size reduction were
 * invisible: three separate decisions that only show up in the `font` a measurement was taken at.
 *
 * `measureText` is 10px per code UNIT, matching the shared 2d double, so glyph "characters" of
 * different lengths give different widths — which is what separates an x cursor that advances by the
 * width from one that advances by the padding, and a `u2` built from the width from one built without.
 */
function measuringContextDouble() {
  const measured = [];
  return {
    font: '',
    fillStyle: '',
    measured,
    measureText(text) {
      measured.push([this.font, text]);
      return { width: 10 * [...String(text)].length };
    },
    fillText() {},
    fillRect() {},
  };
}

/** Glyph "characters" of three distinct widths: 10, 20 and 30 pixels. */
const WIDTH_GLYPHS = ['a', 'bb', 'ccc'];

/**
 * `count` DISTINCT glyph keys, each `units` code units wide, so each measures `10 * units` pixels.
 *
 * Distinctness matters: the glyph table is keyed by the character, so a set of identical strings
 * collapses to one entry however long the array is — which would make a layout test of forty glyphs
 * silently a test of one.
 */
const distinctGlyphs = (count, units) => {
  const glyphs = [];
  for (let index = 0; index < count; index++) {
    glyphs.push(String.fromCharCode(0x100 + index) + 'z'.repeat(units - 1));
  }
  return glyphs;
};

{
  // `measureFontGlyphRunWidth` sums width PLUS padding per glyph, and the padding is per glyph rather
  // than per row — 3 glyphs at 10/20/30 plus 16 each is 108, which no other combination of the two
  // reaches.
  const context = measuringContextDouble();
  buildTextAtlas({}, glyphResolverFor(WIDTH_GLYPHS), false);
  assert.strictEqual(measureFontGlyphRunWidth(context, WIDTH_GLYPHS, 'Georgia', false),
    (10 + 16) + (20 + 16) + (30 + 16));
  context.measured.length = 0;
  assert.strictEqual(measureFontGlyphRunWidth(context, WIDTH_GLYPHS, 'Georgia', false), 108);
  // THE FONT STRINGS, one per glyph: the nominal atlas size, the family, and the fallback after it.
  assert.deepStrictEqual(context.measured.map(([font]) => font), [
    '128px Georgia, sans-serif', '128px Georgia, sans-serif', '128px Georgia, sans-serif',
  ], 'the rasterisation size, the requested family, then the fallback');

  // The BOLD pass differs only in the weight prefix, and the width is unchanged by it here — so the
  // prefix is the only observable, and it has to be asserted directly.
  const bold = measuringContextDouble();
  assert.strictEqual(measureFontGlyphRunWidth(bold, WIDTH_GLYPHS, 'Georgia', true), 108);
  assert.deepStrictEqual(bold.measured.map(([font]) => font), [
    'bold 128px Georgia, sans-serif', 'bold 128px Georgia, sans-serif',
    'bold 128px Georgia, sans-serif',
  ], 'bold prefixes the size; regular does not');

  // ARABIC glyphs are measured at 11/14 of the nominal size, FLOORED — 128 * 0.7857... is 100.57, so
  // 100. Ceiling it, or not reducing at all, both give a different font string.
  const arabic = measuringContextDouble();
  measureFontGlyphRunWidth(arabic, ['\u0645', 'a'], 'Georgia', false);
  assert.deepStrictEqual(arabic.measured.map(([font]) => font), [
    '100px Georgia, sans-serif', '128px Georgia, sans-serif',
  ], 'Arabic at the reduced size, floored; everything else at the nominal one');
}

{
  // `chooseAtlasTextureSize` EXACTLY. The block above asserted only `> 256`, which is true of 512, 1024
  // and 4096 alike — and true of a required area computed with the wrong divisor, the wrong row height
  // or a non-square texture.
  //
  // For three glyphs of total advance 108 in each of two weights, the required area is
  // (128 + 48) * 216 / 3 = 12672, which is under 3 * 256 * 256, so the smallest texture is chosen.
  buildTextAtlas({}, glyphResolverFor(WIDTH_GLYPHS), false);
  assert.strictEqual(chooseAtlasTextureSize(['Georgia']), 256, 'a small glyph set needs no growth');

  // The threshold is "more than THREE rows' worth of area", so the size grows only when the estimate
  // passes 3 * size^2. 100 glyphs of 30px advance each is 100 * 46 = 4600 per weight, 9200 for both;
  // area (176 * 9200) / 3 = 539733, and 3 * 256^2 = 196608 < that, while 3 * 512^2 = 786432 is not.
  const hundred = [];
  for (let index = 0; index < 100; index++) hundred.push('ccc');
  buildTextAtlas({}, glyphResolverFor(hundred), false);
  assert.strictEqual(chooseAtlasTextureSize(['Georgia']), 512,
    'one doubling, not two — the ladder is powers of two of a SQUARE');
  // Two fonts double the advance again, which pushes it past 3 * 512^2 to the next rung.
  assert.strictEqual(chooseAtlasTextureSize(['Georgia', 'Helvetica']), 1024,
    'and every font contributes its own full glyph set, in both weights');
}

{
  // THE PLACEMENT RECORDS, snapshotted. Every field is derived from a different pair of cursor and
  // constant, and the relational assertions above could not separate any of them:
  //
  //  - `x`/`y` are the cursor, in pixels; `u1`/`u2` the same divided by the texture size;
  //  - `v1` is the box BOTTOM, `cursor.y + atlasFontSize`; `v2` its top, `cursor.y` minus the
  //    descender allowance — so `v2 < v1`, but which is which was never pinned;
  //  - `width` is the measured advance WITHOUT the padding, while the cursor advances WITH it.
  //
  // Three glyphs of 10, 20 and 30px, both weights, all on one row of a 256px texture. The x cursor
  // starts at GLYPH_PADDING and advances width + padding: 16, 42, 78, 124, 150, 186.
  const built = buildTextAtlas({ Georgia: true }, glyphResolverFor(WIDTH_GLYPHS), false);
  assert.strictEqual(built.atlases[0].img.width, 256, 'the chosen texture size');
  const glyphs = built.glyphInfo.Georgia;
  assert.deepStrictEqual(Object.keys(glyphs), ['a', 'bb', 'ccc', 'aB', 'bbB', 'cccB'],
    'regular pass first, then bold, sharing one cursor');
  assert.deepStrictEqual(glyphs.a, {
    text: 'a',
    x: 16,
    y: 48,
    u1: 16 / 256,
    v1: (48 + 128) / 256,
    u2: (16 + 10) / 256,
    v2: (48 - 128 * 0.25) / 256,
    colourComponent: 0,
    textureBank: 0,
    width: 10,
  });
  assert.deepStrictEqual(glyphs.ccc, {
    text: 'ccc',
    x: 78,
    y: 48,
    u1: 78 / 256,
    v1: 176 / 256,
    u2: (78 + 30) / 256,
    v2: 16 / 256,
    colourComponent: 0,
    textureBank: 0,
    width: 30,
  }, 'the third glyph, at 16 + (10 + 16) + (20 + 16)');
  // The BOLD entry is a separate record at a separate x, and its `text` is the BARE glyph — the weight
  // suffix belongs to the key, not to the character the painter draws.
  assert.deepStrictEqual(glyphs.aB, {
    text: 'a',
    x: 124,
    y: 48,
    u1: 124 / 256,
    v1: 176 / 256,
    u2: 134 / 256,
    v2: 16 / 256,
    colourComponent: 0,
    textureBank: 0,
    width: 10,
  });
  assert.deepStrictEqual([glyphs.aB.x, glyphs.bbB.x, glyphs.cccB.x], [124, 150, 186],
    'the bold pass continues the same row');
  // ARABIC is placed with the reduced measurement but the SAME row geometry, since the row height comes
  // from the nominal size.
  const withArabic = buildTextAtlas({ Georgia: true }, glyphResolverFor(['\u0645']), false);
  const arabicPlacement = withArabic.glyphInfo.Georgia['\u0645'];
  assert.strictEqual(arabicPlacement.width, 10, 'one code unit, measured at the reduced size');
  assert.strictEqual(arabicPlacement.y, 48, 'and on the same first row');
}

{
  // ROW, CHANNEL and BANK advance. Reached by handing `layoutAndDrawAtlases` a texture size directly,
  // which is the only way to force overflow without also growing the texture: nothing above ever ran a
  // second row, so the row height, the channel increment, the channel reset and the bank switch were
  // all untested.
  //
  // At 512 with a 128px font the row pitch is atlasFontSize + atlasBaselineOffset = 176 and a row is
  // usable while `y + 128 <= 512`, so rows sit at y = 48 and y = 224 — TWO rows per channel. A 30px
  // glyph advances 46, and a row holds glyphs while `x + 30 + 16 <= 512`, so x runs 16 to 460 — TEN per
  // row. Twenty placements per channel, sixty per bank.
  const many = distinctGlyphs(40, 3);
  buildTextAtlas({}, glyphResolverFor(many), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  const placements = Object.values(glyphInfo.Georgia);
  assert.strictEqual(placements.length, 80, '40 glyphs in two weights');

  // The first row, then the second: y advances by the pitch and x restarts at the padding, NOT at zero.
  assert.deepStrictEqual(placements.slice(0, 10).map(p => p.x),
    [16, 62, 108, 154, 200, 246, 292, 338, 384, 430]);
  assert.ok(placements.slice(0, 10).every(p => p.y === 48 && p.colourComponent === 0));
  assert.strictEqual(placements[10].x, 16, 'the second row restarts at the left MARGIN');
  assert.strictEqual(placements[10].y, 48 + 128 + 48, 'one row pitch down: font size plus baseline');
  assert.strictEqual(placements[10].y, 224);
  assert.strictEqual(placements[10].colourComponent, 0, 'still the same channel');

  // The third row does not fit, so the CHANNEL advances and y resets to the baseline offset — not to
  // zero, which would clip every ascender on the first row of every channel after the first.
  assert.strictEqual(placements[20].colourComponent, 1);
  assert.strictEqual(placements[20].y, 48, 'back to the first row of the new channel');
  assert.strictEqual(placements[20].x, 16);
  assert.strictEqual(placements[20].textureBank, 0, 'and still the same bank');
  assert.strictEqual(placements[40].colourComponent, 2);
  assert.strictEqual(placements[59].colourComponent, 2, 'sixty placements fill one bank');
  assert.strictEqual(placements[59].textureBank, 0);

  // Then the BANK advances and the channel resets to 0. A channel that carried over would paint the
  // new bank's first glyphs into the blue channel and the shader would sample nothing.
  assert.strictEqual(placements[60].textureBank, 1);
  assert.strictEqual(placements[60].colourComponent, 0, 'the channel resets with the bank');
  assert.strictEqual(placements[60].y, 48);
  assert.strictEqual(placements[60].x, 16);
  assert.deepStrictEqual([...new Set(placements.map(p => p.textureBank))], [0, 1],
    'exactly two banks were used');
  // Each real bank is its own canvas at the requested size, indexed by bank number.
  assert.strictEqual(laid.atlases.length, 3);
  assert.strictEqual(laid.atlases[0].img.width, 512);
  assert.strictEqual(laid.atlases[1].img.width, 512);
  assert.notStrictEqual(laid.atlases[0].img, laid.atlases[1].img, 'two distinct canvases');
  assert.ok(laid.atlases[1].ctx, 'bank 1 is real, not a placeholder');
  assert.strictEqual(laid.atlases[2].ctx, undefined, 'bank 2 was never needed');
  assert.strictEqual(laid.atlases[2].img.width, 1, 'so it is the 1x1 padding placeholder');
  assert.strictEqual(laid.atlases[2].alphaChannel, false);
  assert.strictEqual(laid.atlases[2].rebuild, false);
  assert.strictEqual(laid.atlases[2].size, 0);
  assert.strictEqual(laid.atlases[2].texture, undefined);

  // THE PAINTING PASS, per bank and per channel. `drawFontGlyphs` picks the fill from the placement's
  // COLOUR COMPONENT and the context from its TEXTURE BANK — two different fields that both index
  // small integers, so swapping them is invisible to any per-call assertion that drops one.
  const paints = laid.atlases[0].ctx.calls.filter(call => call[0] === 'fillText');
  assert.strictEqual(paints.length, 60, 'bank 0 was painted sixty times');
  assert.strictEqual(paints[0][4], 'rgba(255,0,0,1)');
  assert.strictEqual(paints[20][4], 'rgba(0,255,0,1)');
  assert.strictEqual(paints[40][4], 'rgba(0,0,255,1)');
  assert.strictEqual(laid.atlases[1].ctx.calls.filter(c => c[0] === 'fillText').length, 20,
    'and bank 1 the remaining twenty');
  assert.strictEqual(laid.atlases[1].ctx.calls.filter(c => c[0] === 'fillText')[0][4],
    'rgba(255,0,0,1)', 'starting again on the red channel');
  assert.strictEqual(laid.atlases[0].ctx.globalCompositeOperation, 'lighter',
    'additive, which is what lets three channels share texels');
  // The BASELINE: three quarters down the row, leaving the last quarter for descenders.
  assert.strictEqual(paints[0][2], 16, 'x is the placement x');
  assert.strictEqual(paints[0][3], 48 + 0.75 * 128, 'y is the placement y plus 0.75 of the font size');
  assert.strictEqual(paints[0][3], 144);
  // And the font each glyph was painted at, regular then bold.
  assert.strictEqual(paints[0][5], '128px Georgia, sans-serif');
  assert.strictEqual(paints[40][5], 'bold 128px Georgia, sans-serif',
    'the bold half of the set is painted bold');
}

{
  // Arabic PAINTING: drawn at the reduced size and lifted 8px, because a glyph rasterised smaller would
  // otherwise sit low in its box.
  buildTextAtlas({}, glyphResolverFor(['\u0645', 'a']), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  const paints = laid.atlases[0].ctx.calls.filter(call => call[0] === 'fillText');
  const arabicPaint = paints.find(call => call[1] === '\u0645');
  const latinPaint = paints.find(call => call[1] === 'a');
  assert.strictEqual(arabicPaint[5], '100px Georgia, sans-serif', 'the reduced size');
  assert.strictEqual(latinPaint[5], '128px Georgia, sans-serif');
  assert.strictEqual(latinPaint[3], 48 + 96, 'no lift for a Latin glyph');
  assert.strictEqual(arabicPaint[3], 48 + 96 - 8, 'and exactly 8px of lift for an Arabic one');
}

{
  // `atlasContextForBank` selects by BANK INDEX and sets the font on the context it returns. Both are
  // easy to get wrong in a way no atlas-level assertion sees, because bank 0 exists in every fixture.
  buildTextAtlas({}, glyphResolverFor(['a']), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia', 'Helvetica'], 512, false);
  const bankOne = createAtlasBankContext(64, 1, false);
  laid.atlases[1] = { ...laid.atlases[1], ctx: bankOne };
  const chosen = atlasContextForBank(laid.atlases, 1, '20px Marker');
  assert.strictEqual(chosen, bankOne, 'the bank asked for, not bank 0');
  assert.notStrictEqual(chosen, laid.atlases[0].ctx);
  assert.strictEqual(chosen.font, '20px Marker', 'and the font was applied to it');
  assert.strictEqual(chosen.globalCompositeOperation, 'lighter');
}

{
  // A bank's canvas is cleared to BLACK over its whole area, because the atlas is summed per channel and
  // an unwritten texel must contribute nothing. White would add to every channel everywhere.
  const context = createAtlasBankContext(128, 0, false);
  assert.strictEqual(context.canvas.width, 128, 'the size is the first argument, the index the second');
  assert.strictEqual(context.canvas.height, 128);
  assert.deepStrictEqual(context.calls, [['fillRect', 0, 0, 128, 128]]);
  assert.strictEqual(context.fillStyle, 'black', 'and the fill it was cleared with was black');
}

{
  // THE RETRY. Overflowing the last bank's last channel throws, and the handler doubles the texture and
  // starts over — which means the bank list has to be discarded, or the retry paints into canvases of
  // the previous size.
  //
  // Sixty placements fill a bank at 512 and three banks is 180, so 95 glyphs in two weights (190) do not
  // fit. At 1024 a row holds 21 and a channel holds 5 rows, which is 945 per bank — so the retry
  // succeeds on the first doubling.
  const overflow = distinctGlyphs(95, 3);
  buildTextAtlas({}, glyphResolverFor(overflow), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  const placements = Object.values(glyphInfo.Georgia);
  assert.strictEqual(placements.length, 190);
  assert.strictEqual(laid.atlases[0].img.width, 1024,
    'the bank list was rebuilt at the NEW size, not reused from the failed attempt');
  assert.strictEqual(laid.atlases.length, 3, 'and no bank was left over from it');
  assert.strictEqual(placements[0].u1, 16 / 1024, 'the uvs are against the new size');
  assert.strictEqual(placements[0].x, 16);
  // 21 per row at 1024, so the second row starts at index 21 rather than 10.
  assert.deepStrictEqual([placements[20].y, placements[21].y], [48, 224]);
  assert.strictEqual(placements[189].textureBank, 0, 'and it all fits on one bank now');
  assert.strictEqual(laid.fontSize, 128, 'the font size was not reduced — the texture grew instead');
  // Every glyph was placed exactly once: a retry that kept the old glyph table would leave stale
  // records pointing into a discarded canvas.
  assert.strictEqual(new Set(placements.map(p => `${p.textureBank}:${p.colourComponent}:${p.x}:${p.y}`)).size,
    190, 'no two placements share a slot');
}

{
  // Once the texture cannot grow any further the FONT SIZE halves instead, and the baseline offset is
  // recomputed with it — the offset is what reserves descender room, so leaving it at the old size
  // spaces rows for a font that is no longer being drawn.
  //
  // Reached with glyphs too wide to share a row: at 4096 a 3000px glyph takes a row to itself and a
  // channel holds 23 rows, so 9 channel-planes hold 207. 110 glyphs in two weights is 220.
  const wides = distinctGlyphs(110, 300);
  buildTextAtlas({}, glyphResolverFor(wides), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 4096, false);
  assert.strictEqual(laid.fontSize, 64, 'halved once, and reported as the atlas font size');
  assert.strictEqual(laid.atlases[0].img.width, 8192, 'at the doubled — now over-max — texture size');
  const placements = Object.values(glyphInfo.Georgia);
  assert.strictEqual(placements.length, 220);
  // The row geometry moved with the font: the baseline offset is 16 + 0.25 * 64 = 32, so the first row
  // is at 32 and the pitch is 64 + 32 = 96.
  assert.strictEqual(placements[0].y, 32, 'the first row sits at the RECOMPUTED baseline offset');
  assert.strictEqual(placements[0].v1, (32 + 64) / 8192, 'and the box is one font size tall');
  assert.strictEqual(placements[0].v2, (32 - 64 * 0.25) / 8192);
  const rows = [...new Set(placements.map(p => p.y))].sort((a, b) => a - b);
  assert.strictEqual(rows[1] - rows[0], 96, 'the pitch is font size plus the new baseline offset');
  // And a FRESH build resets the size, rather than inheriting the halved one.
  const rebuilt = buildTextAtlas({ Georgia: true }, glyphResolverFor(['a']), false);
  assert.strictEqual(rebuilt.fontSize, 128, 'the next build starts large again');
  assert.strictEqual(rebuilt.glyphInfo.Georgia.a.y, 48, 'with the nominal baseline offset restored');
}

{
  // An existing glyph table is EXTENDED, not replaced, when a second layout runs against it — which is
  // what lets one `glyphInfo` accumulate two fonts, and what a retry relies on when only some fonts
  // were laid out before the throw.
  buildTextAtlas({}, glyphResolverFor(['a']), false);
  const glyphInfo = { Georgia: { keepMe: { text: 'keep' } } };
  layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  assert.ok(glyphInfo.Georgia.keepMe, 'the pre-existing entry survived');
  assert.ok(glyphInfo.Georgia.a, 'alongside the newly laid-out one');
}

/* ---------------------------- the text quad writers, exactly */

{
  // `writeGlyphQuadTexture` fills a whole 14-float texture stride per vertex, and eleven of those
  // fourteen are constants that text does not use. Snapshotting the first vertex is what pins which
  // slot the bank goes in, which the channel, and that everything after is zero.
  const buffers = makeTriangleBuffers(2);
  writeGlyphQuadTexture(buffers, 0.1, 0.2, 0.3, 0.4, 7, 2, 1);
  assert.strictEqual(buffers.textureIndex, 6 * 14, 'six vertices at fourteen floats each');
  assert.deepStrictEqual([...buffers.textureData.slice(0, 14)].map(v => Math.round(v * 1e6) / 1e6), [
    0.1, 0.2, 7, 7, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0,
  ], 'uv, then the glyph box size in BOTH z and w, then bank then channel, then eleven zeroes');
  // Vertex 1 is the top-right corner: u2 with v1, and z2/w1 — which are the same size again. All four
  // of z1, w1, z2, w2 carry the glyph box size, so `texCoord.xy / texCoord.zw` is a position inside the
  // glyph box wherever the glyph sits in the atlas.
  assert.deepStrictEqual([...buffers.textureData.slice(14, 20)].map(v => Math.round(v * 1e6) / 1e6),
    [0.3, 0.2, 7, 7, 1, 2]);
  assert.deepStrictEqual([...buffers.textureData.slice(28, 34)].map(v => Math.round(v * 1e6) / 1e6),
    [0.1, 0.4, 7, 7, 1, 2], 'and vertex 2 is bottom-left');
  assert.ok([...buffers.textureData.slice(0, 6 * 14)].every((v, i) => i % 14 < 6 || v === 0),
    'no vertex carries a radius, an angle, a corner radius or a text height');
}

{
  // `writeTextQuads`. The glyph run's geometry is four independent quantities — the pen, the left
  // margin, the glyph height and the descender lift — and the blocks above asserted the cursor count
  // rather than the coordinates, so any of the four could be dropped.
  //
  // The fixture keeps every one of them distinct and non-zero: a font size that is NOT the default (so
  // the scale is recomputed), a non-zero margin, a non-zero yOffset, a non-zero padding factor, and
  // glyph widths that differ.
  const buffers = makeTriangleBuffers(8);
  const primitive = {
    x1: 100, y1: 200, x2: 300, y2: 240,
    fontSize: 26, paddingFactor: 0.5, wmargin: 5, yOffset: 3,
    anchorIndex: -1, webglFontColour: [10, 20, 30, 200],
  };
  const glyphs = [
    { u1: 0.1, v1: 0.2, u2: 0.15, v2: 0.05, width: 40, colourComponent: 1, textureBank: 0 },
    { u1: 0.3, v1: 0.4, u2: 0.36, v2: 0.25, width: 80, colourComponent: 2, textureBank: 3 },
  ];
  const shapeList = { positionIndex: [0], isHitTested: true, dirty: 0 };
  writeTextQuads(buffers, primitive, glyphs, 128, shapeList, 0.5, false, 2, false);

  // The scale is `REFERENCE_FONT_SIZE / atlasFontSize * (fontSize / REFERENCE_FONT_SIZE)`, spelled in
  // the artifact's unreduced form: 26 / 128 * (26 / 26) = 0.203125.
  const scale = 26 / 128 * (26 / 26);
  const glyphHeight = 128 * scale;
  assert.strictEqual(glyphHeight, 26, 'the glyph box is the primitive\'s own font size tall');
  const baseline = 200 + 3 + 26 * (0.5 / 2);
  assert.strictEqual(baseline, 209.5, 'y1 plus the offset plus HALF the padding factor');

  // Quad 0: bank 0, so the descender lift applies. Positions are top-left, top-right, bottom-left,
  // bottom-left, top-right, bottom-right, each `x, y, width, anchorOffset`.
  const lift = glyphHeight * 0.25;
  assert.deepStrictEqual([...buffers.positionData.slice(0, 8)],
    [100 + 0 + 5, baseline + glyphHeight, 0, -1, 100 + (0 + 40 * scale) + 5, baseline + glyphHeight, 0, -1],
    'left edge is x1 + pen + margin; the right edge adds the SCALED glyph width');
  assert.strictEqual(buffers.positionData[1], 235.5);
  assert.strictEqual(buffers.positionData[4], 113.125, 'the right edge of the first glyph');
  assert.strictEqual(buffers.positionData[9], baseline - lift,
    'the bottom edge is lifted by a quarter of the glyph height for banks 0 to 2');
  assert.strictEqual(buffers.positionData[9], 203);

  // Quad 1: the pen has advanced by the FIRST glyph's scaled width, and bank 3 gets NO lift, because
  // the placeholder bank reserves no descender room and lifting it would crop the glyph.
  const pen = 40 * scale;
  assert.strictEqual(buffers.positionData[24], 100 + pen + 5, 'the pen carries the scaled width');
  assert.strictEqual(buffers.positionData[24], 113.125);
  assert.strictEqual(buffers.positionData[28], 100 + pen + 80 * scale + 5);
  assert.strictEqual(buffers.positionData[33], baseline, 'bank 3 is NOT lifted');

  // The texture attributes carry each glyph's own bank and channel, in that slot order.
  assert.deepStrictEqual([...buffers.textureData.slice(4, 6)], [0, 1], 'bank then channel');
  assert.deepStrictEqual([...buffers.textureData.slice(6 * 14 + 4, 6 * 14 + 6)], [3, 2]);
  assert.strictEqual(buffers.textureData[2], glyphHeight,
    'and the glyph box size is the HEIGHT, not the width');
  assert.strictEqual(buffers.textureData[6 * 14 + 2], glyphHeight,
    'the same height for both glyphs, whatever their widths');

  // Shadow first, then colour: two different arrays, but they share a cursor discipline and writing them
  // in the other order swaps which quad each lands on for the second glyph onwards.
  assert.deepStrictEqual([...buffers.shadowData.slice(0, 4)], [0, 0, 0, 0],
    'text writes a TRANSPARENT shadow — glyphs are not hit-tested individually');
  assert.deepStrictEqual([...buffers.colourData.slice(0, 4)], [10, 20, 30, 100],
    'and the font colour with the alpha scaled by the item alpha');
  assert.strictEqual(buffers.colourIndex, 12 * 4);
  assert.strictEqual(buffers.shadowIndex, 12 * 4);
}

{
  // A primitive at the DEFAULT font size keeps the precomputed 14/128 scale rather than recomputing it.
  const buffers = makeTriangleBuffers(4);
  const primitive = {
    x1: 0, y1: 0, x2: 10, y2: 10, fontSize: 14, paddingFactor: 0, wmargin: 0, yOffset: 0,
    anchorIndex: -1, webglFontColour: [1, 2, 3, 255],
  };
  const glyph = { u1: 0, v1: 0, u2: 1, v2: 1, width: 128, colourComponent: 0, textureBank: 0 };
  writeTextQuads(buffers, primitive, [glyph], 128, { positionIndex: [0] }, 1, false, 2, false);
  assert.strictEqual(buffers.textureData[2], 128 * 0.109375);
  assert.strictEqual(buffers.textureData[2], 14, 'the default scale is 14 / 128');
  assert.strictEqual(buffers.positionData[4], 128 * 0.109375, 'and the width scales by it too');

  // A primitive with NO font colour gets scale 0, collapsing every quad to a point while still
  // consuming its slots — so the vertices after it stay aligned.
  const collapsed = makeTriangleBuffers(4);
  writeTextQuads(collapsed, { ...primitive, webglFontColour: undefined, fontSize: 26 },
    [glyph], 128, { positionIndex: [0] }, 1, false, 2, false);
  assert.strictEqual(collapsed.positionIndex, 6 * 4, 'the slots were consumed');
  assert.deepStrictEqual([...collapsed.positionData.slice(0, 8)], [0, 0, 0, -1, 0, 0, 0, -1],
    'and every corner collapsed to the origin');
  assert.strictEqual(collapsed.textureData[2], 0, 'the glyph box has no size either');

  // The three write conditions. Level 0 with no force and no absolute positioning writes NOTHING; the
  // absolute case writes on its own.
  const quiet = makeTriangleBuffers(4);
  writeTextQuads(quiet, primitive, [glyph], 128, { positionIndex: [0] }, 1, false, 0, false);
  assert.strictEqual(quiet.positionIndex, 0);
  const absolute = makeTriangleBuffers(4);
  writeTextQuads(absolute, primitive, [glyph], 128, { positionIndex: [0] }, 1, false, 0, true);
  assert.strictEqual(absolute.positionIndex, 6 * 4, 'an absolute layer rewrites its glyphs');
  const forced = makeTriangleBuffers(4);
  writeTextQuads(forced, primitive, [glyph], 128, { positionIndex: [0] }, 1, true, 0, false);
  assert.strictEqual(forced.positionIndex, 6 * 4, 'and so does a forced write');
}

{
  // `packTextPrimitive`'s backing rectangle. Its four arguments after the colour are all distinct
  // decisions: a border width of 0, the label-backing marker -4, no corner radii, and the font size as
  // the TEXT HEIGHT the shader rounds the backing with. The height also gets the FULL padding factor,
  // not the half `writeTextQuads` uses for the baseline.
  const layer = makeLayer({ useAbsolutePosition: false });
  const primitive = {
    back: true, x1: 10, y1: 20, x2: 90, y2: 60,
    fontSize: 26, paddingFactor: 0.5, wmargin: 0, yOffset: 0, anchorIndex: -1,
    webglBackColour: [7, 8, 9, 255], webglFontColour: [1, 2, 3, 255],
    itemPrimitives: { positionIndex: [0], isHitTested: true, dirty: 0 },
  };
  const backGlyph = { u1: 0, v1: 0, u2: 1, v2: 1, width: 40, colourComponent: 0, textureBank: 0 };
  packTextPrimitive(true, layer, primitive, 0.5, false, 2, [backGlyph], 128);
  // The item ALPHA reaches the backing rectangle as an alpha, and `force` as a boolean — they are
  // adjacent in the call and swapping them would scale the colour by `false` and force the write.
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(0, 4)], [7, 8, 9, 127],
    'the backing colour with its alpha halved by the item alpha, truncated into a byte');
  // The backing quad is the first six vertices: y2 extended by fontSize * paddingFactor = 13.
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(0, 8)],
    [10, 20, 0, -1, 90, 20, 0, -1]);
  assert.strictEqual(layer.triangleBuffers.positionData[9], 60 + 26 * 0.5,
    'the backing is extended by the FULL padding factor');
  assert.strictEqual(layer.triangleBuffers.positionData[9], 73);
  // Texture slot 4 is the bank marker and slot 13 the text height.
  assert.strictEqual(layer.triangleBuffers.textureData[4], -4,
    'the label-backing marker, not the plain-triangle -2');
  assert.strictEqual(layer.triangleBuffers.textureData[13], 26,
    'and the font size as the text height');
  assert.deepStrictEqual([...layer.triangleBuffers.textureData.slice(9, 13)], [0, 0, 0, 0],
    'with no corner radii of its own');
  assert.strictEqual(layer.triangleBuffers.textureData[6], -1,
    'a rectangle passes -1 as its circle radius — the "not a disc" marker');
  // The glyph RUN follows the backing quad, and it too is handed the item alpha as an alpha and `force`
  // as a boolean — the two are adjacent in the call, so a swap scales the colour by `false` instead.
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(24, 28)], [1, 2, 3, 127],
    'the font colour with the item alpha applied');
  assert.strictEqual(layer.triangleBuffers.positionIndex, 2 * 6 * 4,
    'the backing quad and one glyph quad');

  // Not writing skips ONE quad for the backing and `glyphs.length` for the run — two different skips,
  // because a text run's quad count is not known to the buffer.
  const skipped = makeLayer();
  skipped.triangleBuffers.skips = 0;
  skipped.triangleBuffers.skipManyCalls = [];
  packTextPrimitive(false, skipped, primitive, 1, false, 2, [{}, {}, {}], 128);
  assert.strictEqual(skipped.triangleBuffers.skips, 1, 'one skip for the backing quad');
  assert.deepStrictEqual(skipped.triangleBuffers.skipManyCalls, [3],
    'and skipMany with the glyph count for the run');
  assert.strictEqual(skipped.triangleBuffers.positionIndex,
    6 * shaders.TRIANGLE_POSITION_FLOATS * 4, 'four quads\' worth of cursor, and nothing written');

  // A primitive with NO backing skips neither and packs only the run.
  const noBack = makeLayer();
  noBack.triangleBuffers.skips = 0;
  packTextPrimitive(false, noBack, { ...primitive, back: false }, 1, false, 2, [{}], 128);
  assert.strictEqual(noBack.triangleBuffers.skips, 0);
  assert.deepStrictEqual(noBack.triangleBuffers.skipManyCalls, [1]);

  // The run is handed the LAYER's absolute flag and the primitive's OWN item list — not the layer's,
  // and not a constant.
  const absoluteLayer = makeLayer({ useAbsolutePosition: true });
  const anchored = {
    ...primitive,
    back: false,
    anchorIndex: 0,
    itemPrimitives: makeShapeList([50, 60, 0]),
  };
  packTextPrimitive(true, absoluteLayer, anchored, 1, false, 0, [
    { u1: 0, v1: 0, u2: 1, v2: 1, width: 128, colourComponent: 0, textureBank: 0 },
  ], 128);
  assert.strictEqual(absoluteLayer.triangleBuffers.positionIndex, 6 * 4,
    'level 0, so only the absolute flag can have let it write');
  assert.strictEqual(absoluteLayer.triangleBuffers.positionData[3], -1,
    'and an absolute anchored quad is resolved on the CPU, marked with the -1 sentinel');
  assert.strictEqual(absoluteLayer.triangleBuffers.positionData[0], 10 + 50,
    'translated by the anchor position');
}

/* ------------------------- arrowhead writers: the argument plumbing */

{
  // `packArrowheadArc`'s five pass-through arguments. Every one of them is read by a writer that takes
  // them positionally, so a shifted argument produces plausible-looking output — which is why these are
  // asserted as exact bytes rather than as "something was written".
  const buffers = makeArcBuffers(2);
  const primitive = { webglShadowColour: [11, 22, 33, 255] };
  packArrowheadArc(
    buffers, 1, 2, 3, 4, 5, 6, [40, 50, 60, 200], [11, 22, 33], 0.5, false, 2,
  );
  // Positions: the WHOLE triangle repeated per vertex, in corner order.
  assert.deepStrictEqual([...buffers.positionData.slice(0, 18)], [
    1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6,
  ]);
  assert.strictEqual(buffers.positionIndex, 18);
  // Colours: RGB then the alpha CHANNEL times the item alpha, written twice per vertex.
  assert.deepStrictEqual([...buffers.colourData.slice(0, 8)], [40, 50, 60, 100, 40, 50, 60, 100]);
  assert.strictEqual(buffers.colourIndex, 24, 'three vertices at eight bytes');
  // Shadow: the shadow RGB in order, then this corner's line type — 5, 6, 7.
  assert.deepStrictEqual([...buffers.shadowData.slice(0, 12)], [
    11, 22, 33, 5, 11, 22, 33, 6, 11, 22, 33, 7,
  ]);
  assert.strictEqual(buffers.shadowIndex, 12);
  // Core: the barycentric triple, and it goes in coreData rather than any other array.
  assert.deepStrictEqual([...buffers.coreData.slice(0, 9)], [0, 1, 0, 1, 0, 0, 0, 0, 1]);
  assert.strictEqual(buffers.coreIndex, 9);
  assert.strictEqual(primitive.webglShadowColour[0], 11, 'the caller\'s colour is not mutated');
}

{
  // `packArrowhead` routes by link shape, and hands the LINE family 6 vertex floats and the BEZIER
  // family 10 — a bezier's shader reads four extra floats between the corners and the integer block.
  // The two are otherwise identical calls, so the stride is the only thing separating them.
  const layer = makeLayer();
  const line = {
    arrowhead: LinkShape.Line, x1: 1, y1: 2, x2: 3, y2: 4, x3: 5, y3: 6,
    webglFillColour: [9, 8, 7, 100], webglBorderColour: [1, 1, 1, 255],
    webglShadowColour: [70, 80, 90, 255],
    itemPrimitives: { isHitTested: true },
  };
  packArrowhead(true, layer, line, 0.5, false, 2);
  assert.strictEqual(layer.lineBuffers.elementDataIndex, 3 * (6 + 4),
    'three vertices, each 6 corner floats plus 4 floats of integer room');
  assert.strictEqual(layer.bezierBuffers.elementDataIndex, 0, 'and nothing in the bezier buffers');
  // The integer block starts `vertexFloats` floats into each vertex, i.e. 24 bytes in for a line.
  const bytes = layer.lineBuffers.elementIntegerData;
  assert.deepStrictEqual([...bytes.slice(6 * 4, 6 * 4 + 16)], [
    0, 1, 0, 0, 9, 8, 7, 50, 9, 8, 7, 50, 70, 80, 90, 5,
  ], 'barycentric plus corner 0, the colour twice with scaled alpha, then the shadow and line type');
  assert.deepStrictEqual([...bytes.slice((10 + 6) * 4, (10 + 6) * 4 + 4)], [1, 0, 0, 1],
    'vertex 1 is corner 1');
  assert.deepStrictEqual([...bytes.slice((20 + 6) * 4, (20 + 6) * 4 + 4)], [0, 0, 1, 2],
    'and vertex 2 is corner 2');
  // The corners themselves, per vertex, at the float cursor.
  assert.deepStrictEqual([...layer.lineBuffers.elementData.slice(0, 6)], [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual([...layer.lineBuffers.elementData.slice(10, 16)], [1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual([...layer.lineBuffers.elementData.slice(20, 26)], [1, 2, 3, 4, 5, 6]);
  // The index and mapping cursors advance by 3 and the indices are consecutive from the mapping.
  assert.deepStrictEqual([...layer.lineBuffers.elementIndex.slice(0, 3)], [0, 1, 2]);
  assert.strictEqual(layer.lineBuffers.elementIndexIndex, 3);
  assert.strictEqual(layer.lineBuffers.elementMappingIndex, 3);

  // A BEZIER arrowhead: same three vertices, but the integer block sits 40 bytes in and the cursor
  // advances 14 floats per vertex.
  const bezierLayer = makeLayer();
  packArrowhead(true, bezierLayer, { ...line, arrowhead: LinkShape.Bezier }, 0.5, false, 2);
  assert.strictEqual(bezierLayer.bezierBuffers.elementDataIndex, 3 * (10 + 4));
  assert.strictEqual(bezierLayer.lineBuffers.elementDataIndex, 0);
  assert.deepStrictEqual([...bezierLayer.bezierBuffers.elementIntegerData.slice(10 * 4, 10 * 4 + 4)],
    [0, 1, 0, 0], 'the integer block starts ten floats in for a bezier');

  // An ARC arrowhead goes to the arc buffers instead, and nowhere near either element buffer.
  const arcLayer = makeLayer();
  packArrowhead(true, arcLayer, { ...line, arrowhead: LinkShape.Arc }, 0.5, false, 2);
  assert.strictEqual(arcLayer.arcBuffers.positionIndex, 18);
  assert.strictEqual(arcLayer.lineBuffers.elementDataIndex, 0);
  assert.strictEqual(arcLayer.bezierBuffers.elementDataIndex, 0);
  // The FILL colour is what an arrowhead is drawn in, not the border colour.
  assert.deepStrictEqual([...arcLayer.arcBuffers.colourData.slice(0, 4)], [9, 8, 7, 50]);
  // And the shadow colour comes through `shadowColourFor`, so a primitive that is NOT hit-tested
  // writes transparent black rather than its own colour.
  const unhit = makeLayer();
  packArrowhead(true, unhit, {
    ...line, arrowhead: LinkShape.Arc, itemPrimitives: { isHitTested: false },
  }, 1, false, 2);
  assert.deepStrictEqual([...unhit.arcBuffers.shadowData.slice(0, 4)], [0, 0, 0, 5],
    'an un-hit-tested arrowhead has no id colour');
  assert.deepStrictEqual([...arcLayer.arcBuffers.shadowData.slice(0, 3)], [70, 80, 90],
    'while a hit-tested one carries its own');
}

{
  // The arrowhead writers' two INDEPENDENT conditions. Positions are rewritten on any level other than
  // 0, but shadow, colour and core only on a full rebuild or a force — that split is what makes a pan
  // cheap, and asserting only the position cursor cannot see it.
  const buffers = makeArcBuffers(2);
  packArrowheadArc(buffers, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [4, 5, 6], 1, false, 1);
  assert.strictEqual(buffers.positionIndex, 18, 'level 1 rewrites positions');
  assert.deepStrictEqual([buffers.colourIndex, buffers.shadowIndex, buffers.coreIndex], [0, 0, 0],
    'and nothing else');
  const quiet = makeArcBuffers(2);
  packArrowheadArc(quiet, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [4, 5, 6], 1, false, 0);
  assert.strictEqual(quiet.positionIndex, 0, 'level 0 rewrites nothing at all');
  const forced = makeArcBuffers(2);
  packArrowheadArc(forced, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [4, 5, 6], 1, true, 0);
  assert.deepStrictEqual(
    [forced.positionIndex, forced.colourIndex, forced.shadowIndex, forced.coreIndex],
    [18, 24, 12, 9], 'while a force writes everything, whatever the level',
  );

  // `writeArrowheadElement` at level 0: the corners are written UNCONDITIONALLY, the integer block is
  // not, and the index and mapping cursors advance either way so a skipped arrowhead keeps its slots.
  const element = makeElementBuffers();
  element.elementIntegerData.fill(0xEE);
  writeArrowheadElement(element, 6, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [4, 5, 6, 255], 1, false, 0);
  assert.deepStrictEqual([...element.elementData.slice(0, 6)], [1, 2, 3, 4, 5, 6],
    'the geometry is always refreshed');
  assert.strictEqual(element.elementDataIndex, 30);
  assert.strictEqual(element.elementIndexIndex, 3, 'and the index cursor advanced regardless');
  assert.strictEqual(element.elementMappingIndex, 3);
  assert.strictEqual(element.elementIndex[0], 0, 'but no index was written');
  assert.strictEqual(element.elementIntegerData[6 * 4], 0xEE, 'nor any integer attribute');

  // The mapping is a VERTEX number and the index cursor a slot number; they are equal here only because
  // both start at zero, so the second arrowhead separates them from each other's role.
  const second = makeElementBuffers();
  second.elementIndexIndex = 3;
  second.elementMappingIndex = 12;
  writeArrowheadElement(second, 6, 1, 2, 3, 4, 5, 6, [1, 2, 3, 255], [4, 5, 6, 255], 1, false, 2);
  assert.deepStrictEqual([...second.elementIndex.slice(0, 6)], [0, 0, 0, 12, 13, 14],
    'written at the index cursor, counting from the MAPPING cursor');
}

/* ------------------------------------- packTriangle and its primitive */

{
  // The CPU-side rotation for an absolute anchored triangle. `x' = x * cos + y * sin`,
  // `y' = y * cos - x * sin` with `sin`/`cos` of MINUS the rotation, per corner, and each corner read
  // before it is overwritten. A fixture whose corners are symmetric, or whose rotation is 0 or a
  // quarter turn, cannot separate any of those choices — so the angle here is 0.3 radians and the three
  // corners are all different.
  const rotation = 0.3;
  const sin = Math.sin(-rotation);
  const cos = Math.cos(-rotation);
  const layer = makeLayer({ useAbsolutePosition: true });
  const shapeList = makeShapeList([1000, 2000, rotation]);
  const primitive = {
    anchorIndex: 0, webglShadowColour: [1, 2, 3, 255], webglFillColour: [4, 5, 6, 200],
  };
  packTriangle(primitive, 10, 20, 30, 40, 50, 70, [4, 5, 6, 200], -2, layer, shapeList, 0.5, false, 2);
  const expect = (x, y) => [x * cos + y * sin + 1000, y * cos - x * sin + 2000];
  const positions = [...layer.triangleBuffers.positionData.slice(0, 12)];
  const [ex1, ey1] = expect(10, 20);
  const [ex2, ey2] = expect(30, 40);
  const [ex3, ey3] = expect(50, 70);
  // Rounded to two decimals because the buffer is a Float32Array while the expectations are computed in
  // double precision, and because the module adds the translation in a separate statement from the
  // rotation so the two associate differently. Every mutation of this arithmetic moves the result by
  // whole pixels, so two decimals separates them all with room to spare.
  const round = value => Math.round(value * 100) / 100;
  assert.deepStrictEqual(positions.map(round), [
    round(ex1), round(ey1), 0, -1,
    round(ex2), round(ey2), 0, -1,
    round(ex3), round(ey3), 0, -1,
  ], 'each corner rotated by minus the anchor rotation, then translated, then marked resolved');
  // Sanity on the direction: with a positive rotation and a negative sin, y' is pulled the other way
  // from x', which is what a sign flip on either term destroys.
  assert.ok(ey1 - 2000 > 20, 'the y term gains from the negative sin on x');
  assert.ok(ex1 - 1000 < 10, 'while the x term loses');

  // With NO rotation the corners are translated only — and the rotation guard is what skips the
  // trigonometry, so an unguarded version must still produce exactly this.
  const plain = makeLayer({ useAbsolutePosition: true });
  packTriangle(primitive, 10, 20, 30, 40, 50, 70, [4, 5, 6, 200], -2, plain,
    makeShapeList([1000, 2000, 0]), 1, false, 2);
  assert.deepStrictEqual([...plain.triangleBuffers.positionData.slice(0, 12)], [
    1010, 2020, 0, -1, 1030, 2040, 0, -1, 1050, 2070, 0, -1,
  ], 'every corner translated by the anchor, the third included');

  // A NON-absolute layer leaves the corners alone and passes the anchor SLOT through, so the vertex
  // shader resolves the position from the anchor texture instead.
  const relative = makeLayer({ useAbsolutePosition: false });
  packTriangle(primitive, 10, 20, 30, 40, 50, 70, [4, 5, 6, 200], -2, relative,
    makeShapeList([1000, 2000, rotation], 4), 1, false, 2);
  assert.deepStrictEqual([...relative.triangleBuffers.positionData.slice(0, 12)], [
    10, 20, 0, 4, 30, 40, 0, 4, 50, 70, 0, 4,
  ], 'untransformed, carrying the anchor slot rather than the -1 sentinel');

  // An absolute layer with an UNANCHORED primitive is the preserved defect: `anchorIndex` of -1 indexes
  // the shape list at -1 and writes NaN, and the corners are not transformed.
  const unanchored = makeLayer({ useAbsolutePosition: true });
  packTriangle({ ...primitive, anchorIndex: -1 }, 10, 20, 30, 40, 50, 70,
    [4, 5, 6, 200], -2, unanchored, makeShapeList([1000, 2000, rotation]), 1, false, 2);
  assert.deepStrictEqual([...unanchored.triangleBuffers.positionData.slice(0, 2)], [10, 20],
    'the corners are left alone');
  assert.ok(Number.isNaN(unanchored.triangleBuffers.positionData[3]),
    'and the anchor slot is NaN — DEFECT 2, pinned');
}

{
  // The texture stride a triangle writes: barycentric triple, a zero, the caller's bank MARKER in slot
  // 4, then nine zeroes. The marker's slot is what tells the shader this is a flat triangle rather than
  // a textured quad, and it is the only non-constant in the whole 14.
  const layer = makeLayer();
  const primitive = { anchorIndex: 0, webglShadowColour: [1, 2, 3, 255] };
  packTriangle(primitive, 1, 2, 3, 4, 5, 6, [9, 9, 9, 200], -7, layer,
    makeShapeList([0, 0, 0]), 0.5, false, 2);
  assert.strictEqual(layer.triangleBuffers.textureIndex, 3 * 14);
  assert.deepStrictEqual([...layer.triangleBuffers.textureData.slice(0, 14)],
    [0, 1, 0, 0, -7, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'vertex 0');
  assert.deepStrictEqual([...layer.triangleBuffers.textureData.slice(14, 28)],
    [1, 0, 0, 0, -7, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'vertex 1');
  assert.deepStrictEqual([...layer.triangleBuffers.textureData.slice(28, 42)],
    [0, 0, 1, 0, -7, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'vertex 2');
  // The shadow's fourth byte is 0, NOT a corner number: a triangle's vertices are told apart by the
  // barycentric triple above, so the shadow byte is free and is left at zero.
  assert.deepStrictEqual([...layer.triangleBuffers.shadowData.slice(0, 12)],
    [1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0]);
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(0, 8)],
    [9, 9, 9, 100, 9, 9, 9, 100], 'and the colour alpha is scaled by the item alpha');

  // The texture group is written on a rebuild or force ONLY — not when the layer merely positions
  // absolutely, which is the whole point of separating the three conditions.
  const moved = makeLayer({ useAbsolutePosition: true });
  packTriangle(primitive, 1, 2, 3, 4, 5, 6, [9, 9, 9, 200], -7, moved,
    makeShapeList([0, 0, 0]), 1, false, 0);
  assert.strictEqual(moved.triangleBuffers.positionIndex, 12, 'the positions moved');
  assert.strictEqual(moved.triangleBuffers.textureIndex, 0, 'the texture did not');
  assert.strictEqual(moved.triangleBuffers.colourIndex, 0);
  assert.strictEqual(moved.triangleBuffers.shadowIndex, 0);

  // No colour at all: the coordinates are ZEROED rather than skipped, and the colour written is opaque
  // white — the slots must be consumed or every later vertex shifts.
  const degenerate = makeLayer();
  packTriangle(primitive, 1, 2, 3, 4, 5, 6, undefined, -7, degenerate,
    makeShapeList([0, 0, 0]), 1, false, 2);
  assert.deepStrictEqual([...degenerate.triangleBuffers.positionData.slice(0, 12)],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual([...degenerate.triangleBuffers.colourData.slice(0, 4)], [255, 255, 255, 255],
    'an uncoloured triangle writes OPAQUE WHITE, not transparent black');
  // And the SHADOW default is opaque white too, which is not the same as the hit-test helper's default.
  const noShadow = makeLayer();
  packTriangle({ anchorIndex: 0 }, 1, 2, 3, 4, 5, 6, [1, 1, 1, 255], -7, noShadow,
    makeShapeList([0, 0, 0]), 1, false, 2);
  assert.deepStrictEqual([...noShadow.triangleBuffers.shadowData.slice(0, 4)], [255, 255, 255, 0],
    'white with a zero fourth byte, not the transparent black shadowColourFor would give');
}

{
  // `packTrianglePrimitive`: fill and border are two SEPARATE triangles at the same coordinates,
  // differing only in colour, and both carry the -2 plain-triangle marker. Fill comes first.
  const layer = makeLayer();
  const primitive = {
    arrowhead: 0, isFilled: true, borderWidth: 3,
    x1: 1, y1: 2, x2: 3, y2: 4, x3: 5, y3: 6,
    webglFillColour: [10, 10, 10, 255], webglBorderColour: [20, 20, 20, 255],
    webglShadowColour: [1, 2, 3, 255], anchorIndex: 0,
    itemPrimitives: makeShapeList([0, 0, 0]),
  };
  packTrianglePrimitive(true, layer, primitive, 1, false, 2);
  assert.strictEqual(layer.triangleBuffers.positionIndex, 2 * 12, 'two triangles');
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(0, 4)], [10, 10, 10, 255],
    'the FILL triangle first');
  assert.deepStrictEqual([...layer.triangleBuffers.colourData.slice(12, 16)], [20, 20, 20, 255],
    'then the border, in its own colour');
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(0, 2)], [1, 2]);
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(12, 14)], [1, 2],
    'at the same coordinates');
  assert.deepStrictEqual([...layer.triangleBuffers.positionData.slice(8, 10)], [5, 6],
    'and the third corner is x3, y3 in that order');
  assert.strictEqual(layer.triangleBuffers.textureData[4], -2);
  assert.strictEqual(layer.triangleBuffers.textureData[14 * 3 + 4], -2,
    'both triangles carry the plain marker');

  // An UNFILLED triangle with a border writes only the border, and a filled one with no border only the
  // fill — the two guards are independent.
  const borderOnly = makeLayer();
  packTrianglePrimitive(true, borderOnly, { ...primitive, isFilled: false }, 1, false, 2);
  assert.strictEqual(borderOnly.triangleBuffers.positionIndex, 12);
  assert.deepStrictEqual([...borderOnly.triangleBuffers.colourData.slice(0, 4)], [20, 20, 20, 255]);
  const fillOnly = makeLayer();
  packTrianglePrimitive(true, fillOnly, { ...primitive, borderWidth: 0 }, 1, false, 2);
  assert.strictEqual(fillOnly.triangleBuffers.positionIndex, 12);
  assert.deepStrictEqual([...fillOnly.triangleBuffers.colourData.slice(0, 4)], [10, 10, 10, 255]);
  const neither = makeLayer();
  packTrianglePrimitive(true, neither, { ...primitive, isFilled: false, borderWidth: 0 }, 1, false, 2);
  assert.strictEqual(neither.triangleBuffers.positionIndex, 0,
    'a zero border width writes nothing — the test is strictly greater than zero');

  // An arrowhead goes to the arrowhead path instead and touches no triangle buffer.
  const arrow = makeLayer();
  packTrianglePrimitive(true, arrow, { ...primitive, arrowhead: LinkShape.Line }, 1, false, 2);
  assert.strictEqual(arrow.triangleBuffers.positionIndex, 0);
  assert.strictEqual(arrow.lineBuffers.elementDataIndex, 30);
}
{
  // `layoutFontGlyphs` on its own, against a RECORDING context. The layout pass paints nothing, so its
  // font strings and its fill style are invisible from the atlas it produces — which left the bold
  // prefix, the Arabic size reduction and the measure-only black fill all unobservable. Driving it
  // directly also lets the texture size be chosen so a boundary lands exactly on a comparison.
  buildTextAtlas({}, glyphResolverFor(['a', '\u0645']), false);
  const recorder = measuringContextDouble();
  const atlases = [{ ctx: recorder }];
  const glyphInfo = { Georgia: {} };
  const cursor = { x: 16, y: 48, colourComponent: 0, textureBank: 0 };
  layoutFontGlyphs(atlases, 4096, glyphInfo, cursor, 'Georgia', false, false);
  assert.deepStrictEqual(recorder.measured.map(([font]) => font), [
    '128px Georgia, sans-serif', '100px Georgia, sans-serif',
  ], 'the nominal size, then the Arabic reduction — floored, at 11/14 of it');
  assert.strictEqual(recorder.fillStyle, 'black',
    'the layout pass sets BLACK before measuring, so any incidental draw is invisible');
  assert.deepStrictEqual(Object.keys(glyphInfo.Georgia), ['a', '\u0645'],
    'and the regular pass keys are unsuffixed');

  const boldRecorder = measuringContextDouble();
  layoutFontGlyphs([{ ctx: boldRecorder }], 4096, glyphInfo,
    { x: 16, y: 48, colourComponent: 0, textureBank: 0 }, 'Georgia', true, false);
  assert.deepStrictEqual(boldRecorder.measured.map(([font]) => font), [
    'bold 128px Georgia, sans-serif', 'bold 100px Georgia, sans-serif',
  ], 'the bold pass prefixes the weight, and still reduces the Arabic size');
  assert.deepStrictEqual(Object.keys(glyphInfo.Georgia), ['a', '\u0645', 'aB', '\u0645B'],
    'and its keys carry the B suffix');
  assert.strictEqual(glyphInfo.Georgia.aB.text, 'a',
    'while the character it records is the BARE glyph');
}

{
  // The row-wrap test is `>`, not `>=`. Driven with a texture exactly wide enough for the padding, the
  // glyph and the trailing padding: 16 + 10 + 16 = 42, which fits by the artifact's test and does not
  // by the off-by-one one.
  buildTextAtlas({}, glyphResolverFor(['a']), false);
  const cursor = { x: 16, y: 48, colourComponent: 0, textureBank: 0 };
  const glyphInfo = { Georgia: {} };
  layoutFontGlyphs([{ ctx: measuringContextDouble() }], 42, glyphInfo, cursor, 'Georgia', false, false);
  assert.strictEqual(glyphInfo.Georgia.a.colourComponent, 0,
    'the glyph fitted the row exactly and did not wrap');
  assert.strictEqual(glyphInfo.Georgia.a.x, 16);
  assert.strictEqual(cursor.x, 42, 'and the cursor ends flush with the right edge');
}

{
  // The row-FULL test is `>` too, and its boundary is `nextRowY + atlasFontSize === textureSize`. The
  // next row sits at 48 + 128 + 48 = 224, so a 352px texture is the exact fit: the second row is usable
  // by the artifact's test and is not by the off-by-one one, which would advance the colour channel.
  buildTextAtlas({}, glyphResolverFor(['a', 'z'.repeat(32)]), false);
  const glyphInfo = { Georgia: {} };
  const cursor = { x: 16, y: 48, colourComponent: 0, textureBank: 0 };
  layoutFontGlyphs([{ ctx: measuringContextDouble() }], 352, glyphInfo, cursor, 'Georgia', false, false);
  const wide = glyphInfo.Georgia['z'.repeat(32)];
  assert.strictEqual(wide.y, 224, 'the second row fits exactly and was used');
  assert.strictEqual(wide.colourComponent, 0, 'so no channel was consumed');
  assert.strictEqual(wide.x, 16);
}

{
  // When the rows really do run out the CHANNEL advances, y resets to the baseline offset, and the
  // context's fill style is set to the NEW CHANNEL's colour — indexed by the colour component, not by
  // the bank. That write is dead (the painting pass sets its own fill) but it is the artifact's, and
  // asserting it is the only way a later tidy-up cannot quietly change which channel it names.
  buildTextAtlas({}, glyphResolverFor(['a', 'z'.repeat(32)]), false);
  const context = measuringContextDouble();
  const glyphInfo = { Georgia: {} };
  const cursor = { x: 16, y: 48, colourComponent: 0, textureBank: 0 };
  layoutFontGlyphs([{ ctx: context }], 200, glyphInfo, cursor, 'Georgia', false, false);
  const wide = glyphInfo.Georgia['z'.repeat(32)];
  assert.strictEqual(wide.colourComponent, 1, 'the rows ran out, so the channel advanced');
  assert.strictEqual(wide.y, 48, 'and y went back to the baseline offset');
  assert.strictEqual(wide.textureBank, 0, 'without leaving the bank');
  assert.strictEqual(context.fillStyle, 'rgba(0,255,0,1)',
    'the fill follows the CHANNEL — green for channel 1 — not the bank');
}

{
  // `chooseAtlasTextureSize`'s measurements happen on a canvas it creates itself, so the only trace they
  // leave is the font left on that context: the LAST measurement, which is the bold pass of the last
  // font. Without this the bold pass could be dropped, or measured as regular, or measured without the
  // fallback family, and the chosen size would be identical.
  buildTextAtlas({}, glyphResolverFor(WIDTH_GLYPHS), false);
  const before = createdCanvases.length;
  chooseAtlasTextureSize(['Georgia']);
  const measuringCanvas = createdCanvases[before];
  assert.ok(measuringCanvas, 'a measuring canvas was created');
  assert.strictEqual(measuringCanvas._2d.font, 'bold 128px Georgia, sans-serif',
    'the last measurement was the BOLD pass, at the nominal size, with the fallback appended');
}

{
  // The texture stops growing at MAX_ATLAS_TEXTURE_SIZE and the FONT halves instead — and the test is
  // `>`, so a doubling that lands exactly on the maximum still grows rather than halving.
  //
  // Fifty 3000px glyphs in two weights is a hundred placements. At 2048 a channel holds 11 rows, so nine
  // channel-planes hold 99 and the build fails; at 4096 a channel holds 23 and nine hold 207, so it
  // succeeds — and it must succeed at the FULL font size.
  buildTextAtlas({}, glyphResolverFor(distinctGlyphs(50, 300)), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 2048, false);
  assert.strictEqual(Object.values(glyphInfo.Georgia).length, 100);
  assert.strictEqual(laid.atlases[0].img.width, 4096, 'grown to exactly the maximum');
  assert.strictEqual(laid.fontSize, 128,
    'and the font was NOT halved — landing on the maximum is still a growth, not an overflow');
}

{
  // The required-area threshold is "more than three rows' worth", and the boundary is exactly three.
  // Unreachable at the nominal 128px font — the row height is then 176 and 176 * advance / 3 cannot
  // equal 3 * size^2 for any integer advance, because 11 divides 176 and not 9 * size^2 — so it is
  // driven from the HALVED font, where the row height is 96 and 32 * advance = 3 * 256^2 gives an
  // advance of 6144 exactly.
  //
  // The resolver's glyph set is swapped WITHOUT rebuilding, because `buildTextAtlas` is what resets the
  // font size and resetting it would put the boundary back out of reach.
  let currentGlyphs = distinctGlyphs(110, 300);
  const mutableResolver = {
    getNonEmojiGlyphs: () => currentGlyphs,
    getGlyphsFromText: () => [],
  };
  buildTextAtlas({}, mutableResolver, false);
  const halved = layoutAndDrawAtlases({}, ['Georgia'], 4096, false);
  assert.strictEqual(halved.fontSize, 64, 'the font halved, as the block above establishes');

  // Two glyphs of 1520px each: (1520 + 16) * 2 = 3072 per weight, 6144 for both. The required area is
  // (64 + 32) * 6144 / 3 = 196608, which is exactly 3 * 256 * 256.
  currentGlyphs = distinctGlyphs(2, 152);
  assert.strictEqual(chooseAtlasTextureSize(['Georgia']), 256,
    'exactly three rows\' worth still fits the smallest texture — the test is strictly greater');
}

{
  // A glyph the resolver reports but the layout never placed is SKIPPED by the painter rather than
  // dereferenced. Reached by widening the glyph set after the layout, which is what a resolver that has
  // seen a new character does before the atlas is rebuilt.
  let currentGlyphs = ['a', 'bb'];
  const mutableResolver = {
    getNonEmojiGlyphs: () => currentGlyphs,
    getGlyphsFromText: () => [],
  };
  buildTextAtlas({}, mutableResolver, false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  assert.deepStrictEqual(Object.keys(glyphInfo.Georgia), ['a', 'bb', 'aB', 'bbB']);
  const before = laid.atlases[0].ctx.calls.length;
  currentGlyphs = ['a', 'bb', 'ccc'];
  drawFontGlyphs(laid.atlases, glyphInfo, 'Georgia', false);
  const added = laid.atlases[0].ctx.calls.slice(before).filter(call => call[0] === 'fillText');
  assert.deepStrictEqual(added.map(call => call[1]), ['a', 'bb'],
    'the unplaced glyph was skipped, not painted at an undefined position');
}

{
  // The placeholder banks are created FOR the bank index they are stored at, which is visible in the
  // debug canvas id — the only observable of the index the factory was given.
  buildTextAtlas({}, glyphResolverFor(['a']), false);
  const glyphInfo = {};
  const laid = layoutAndDrawAtlases(glyphInfo, ['Georgia'], 512, false);
  assert.strictEqual(laid.atlases[0].img.id, 'webglDebugtextCanvas0');
  assert.strictEqual(laid.atlases[1].img.id, 'webglDebugtextCanvas1',
    'the first padding bank is created as bank 1');
  assert.strictEqual(laid.atlases[2].img.id, 'webglDebugtextCanvas2',
    'and the second as bank 2 — the counter is bumped BEFORE the canvas is made');
  assert.strictEqual(laid.atlases.length, 3, 'and exactly three banks come back');
}

{
  // The descender lift applies to banks 0, 1 and 2 — every REAL bank — and not to bank 3, the
  // placeholder, whose glyphs have no descender room reserved. The block above had banks 0 and 3 only,
  // which cannot separate `< 3` from `< 2`.
  const buffers = makeTriangleBuffers(8);
  const primitive = {
    x1: 0, y1: 100, x2: 50, y2: 130, fontSize: 26, paddingFactor: 0, wmargin: 0, yOffset: 0,
    anchorIndex: -1, webglFontColour: [1, 2, 3, 255],
  };
  const at = bank => ({ u1: 0, v1: 0, u2: 1, v2: 1, width: 40, colourComponent: 0, textureBank: bank });
  writeTextQuads(buffers, primitive, [at(0), at(1), at(2), at(3)], 128,
    { positionIndex: [0] }, 1, false, 2, false);
  const lift = 26 * 0.25;
  // The bottom edge of each quad is vertex 2's y, at float offset 9 within each 24-float quad.
  assert.deepStrictEqual([0, 1, 2, 3].map(quad => buffers.positionData[quad * 24 + 9]), [
    100 - lift, 100 - lift, 100 - lift, 100,
  ], 'banks 0, 1 and 2 are lifted by a quarter of the glyph height; bank 3 is not');
}

{
  // `writeArrowheadElement`'s shadow DEFAULT. Unreachable through `packArrowhead`, which always supplies
  // a colour from `shadowColourFor`, but the function is part of the module's surface and the default is
  // transparent black rather than white — an opaque default would make every arrowhead hit-test as
  // whatever id 255,255,255 decodes to.
  const buffers = makeElementBuffers();
  writeArrowheadElement(buffers, 6, 1, 2, 3, 4, 5, 6, [7, 8, 9, 255], undefined, 1, false, 2);
  assert.deepStrictEqual([...buffers.elementIntegerData.slice(6 * 4 + 12, 6 * 4 + 16)], [0, 0, 0, 5],
    'no shadow colour means transparent, plus the arrowhead line type');
}
console.log('suite-webgl: primitive writers ok');

/* ================================================== 6. textureAtlas (images) */

const {
  newTextureBank, downscaleFor, prepareImages, chooseAtlasSize, packImageAtlas,
  renderGlyphToCanvas,
} = textureAtlasModule;

{
  const canvas = makeCanvas();
  // `rebuild` and `size` start out false and zero; the renderer maintains them, and the shader reads
  // `alphaChannel` to pick RGB or RGBA.
  assert.deepStrictEqual(newTextureBank(canvas),
    { alphaChannel: true, img: canvas, rebuild: false, size: 0 });
}

{
  // The two-tier limit: while the large-image allowance lasts an image may keep up to 512px, and once
  // it is spent everything is squeezed to 264. That lets a chart with a couple of detailed images keep
  // them sharp without letting fifty of them exhaust the atlas.
  assert.deepStrictEqual(downscaleFor(100, 2), { imageRatio: 1, largeImage: false },
    'below the normal limit nothing is scaled');
  assert.deepStrictEqual(downscaleFor(264, 2), { imageRatio: 1, largeImage: false },
    'the threshold itself is exclusive');
  assert.deepStrictEqual(downscaleFor(300, 2), { imageRatio: 1, largeImage: true },
    'large but under 512 with allowance left: unscaled, still counted as large');
  assert.deepStrictEqual(downscaleFor(512, 2), { imageRatio: 1, largeImage: true },
    'the LARGE limit is exclusive too: exactly 512 is not scaled');
  assert.deepStrictEqual(downscaleFor(513, 2), { imageRatio: 513 / 512, largeImage: true },
    'and one pixel over it is');
  assert.deepStrictEqual(downscaleFor(1024, 2), { imageRatio: 2, largeImage: true },
    'over 512 with allowance: scaled to 512');
  assert.deepStrictEqual(downscaleFor(265, 0), { imageRatio: 265 / 264, largeImage: true },
    'and the normal limit is exclusive at its own boundary as well');
  assert.deepStrictEqual(downscaleFor(300, 0), { imageRatio: 300 / 264, largeImage: true },
    'no allowance left: squeezed to 264');
  assert.deepStrictEqual(downscaleFor(1024, 0), { imageRatio: 1024 / 264, largeImage: true });
}

const imageEntry = (overrides = {}) => ({
  isLoaded: true, width: 100, height: 100, im: { tag: 'img' }, ...overrides,
});

const storeOf = (images, missing) => ({
  forEach(visit) { images.forEach(visit); },
  getMissingImage() { return missing; },
  get(url) { return images.find(image => image.url === url); },
});

{
  // Unloaded images are dropped — they have no dimensions yet and will be packed on a later rebuild.
  const loaded = imageEntry({ width: 40, height: 40 });
  const result = prepareImages(storeOf([loaded, imageEntry({ isLoaded: false })]));
  assert.deepStrictEqual(result, [loaded]);
  assert.strictEqual(loaded.size, 40, 'size is the longer axis over the downscale ratio');
  assert.strictEqual(loaded.nonSquare, false, 'a square image records false, not an axis name');
}

{
  // SVGs are rasterised to a fixed budget on their longest side, since a vector has no natural pixel
  // size; the shorter side is scaled to match.
  const svg = imageEntry({ src: 'icon.svg', width: 512, height: 256 });
  prepareImages(storeOf([svg]));
  assert.deepStrictEqual([svg.width, svg.height], [256, 128]);
  assert.strictEqual(svg.nonSquare, 'width', 'and the longer axis is recorded by name');
  // A degenerate SVG reporting no dimensions falls back to a square rather than dividing by zero.
  const degenerate = imageEntry({ src: 'broken.svg', width: 0, height: 0 });
  prepareImages(storeOf([degenerate]));
  assert.deepStrictEqual([degenerate.width, degenerate.height], [256, 256]);

  // 512x256 is a DEGENERATE fixture for this pair of statements: `scale` is exactly 0.5, and the
  // width is written before the height is read, so `height * scale` and `width * scale` produce the
  // same 128. A ratio that is not a power of two, on an axis pair that is not 2:1, separates them —
  // and separates the width statement from the height one, which the 2:1 case cannot.
  const skew = imageEntry({ src: 'skew.svg', width: 400, height: 100 });
  prepareImages(storeOf([skew]));
  assert.deepStrictEqual([skew.width, skew.height], [256, 64],
    'each axis is scaled from its OWN pre-raster extent, by 256 / the longest');

  // `indexOf('.svg') > -1`, not `> 0`: a src that IS the extension matches at index 0. Contrived,
  // but it is the only input that distinguishes the two thresholds, and the wrong one silently
  // stops rasterising a whole class of source.
  const bare = imageEntry({ src: '.svg', width: 400, height: 100 });
  prepareImages(storeOf([bare]));
  assert.deepStrictEqual([bare.width, bare.height], [256, 64],
    'a match at index 0 still counts as a match');
  const notSvg = imageEntry({ src: 'photo.png', width: 400, height: 100 });
  prepareImages(storeOf([notSvg]));
  assert.deepStrictEqual([notSvg.width, notSvg.height], [400, 100], 'and a non-SVG is untouched');
}

{
  // The allowance is spent by the first two large images, so the third is squeezed to 264 — and it is
  // judged on HEIGHT only, not the longer axis, which is preserved from the artifact.
  const first = imageEntry({ width: 1000, height: 600 });
  const second = imageEntry({ width: 1000, height: 600 });
  const third = imageEntry({ width: 1000, height: 600 });
  prepareImages(storeOf([first, second, third]));
  assert.strictEqual(first.imageRatio, 600 / 512);
  assert.strictEqual(second.imageRatio, 600 / 512);
  assert.strictEqual(third.imageRatio, 600 / 264, 'the third pays the tighter limit');
  // The recorded `size` is the longer axis DIVIDED by the ratio — the packed extent, not the source
  // extent. Multiplying instead is invisible on any fixture whose ratio is 1, which is every other
  // fixture in this block.
  assert.strictEqual(first.size, 1000 / (600 / 512), 'size is the packed width, so ratio DIVIDES');
  assert.strictEqual(third.size, 1000 / (600 / 264));

  // The allowance is spent only by images that ARE large: `&&`, not `||`. Two small images ahead of
  // a large one must leave the allowance untouched, or the large one is squeezed to 264. Every
  // fixture above is all-large, which cannot tell the two operators apart.
  const smallA = imageEntry({ width: 100, height: 100 });
  const smallB = imageEntry({ width: 100, height: 100 });
  const large = imageEntry({ width: 1000, height: 600 });
  prepareImages(storeOf([smallA, smallB, large]));
  assert.strictEqual(smallA.imageRatio, 1);
  assert.strictEqual(large.imageRatio, 600 / 512,
    'small images must not consume the large-image allowance');
  // A wide image whose HEIGHT is small keeps ratio 1 however wide it is — the axis choice is the point.
  const wide = imageEntry({ width: 2000, height: 100 });
  prepareImages(storeOf([wide]));
  assert.strictEqual(wide.imageRatio, 1);
  assert.strictEqual(wide.size, 2000, 'while its recorded size is still the long axis');

  // Sorted by packed size, smallest first: that is what makes the shelf packing behave, since similar
  // heights land on the same shelf.
  const sorted = prepareImages(storeOf([
    imageEntry({ width: 80, height: 80 }),
    imageEntry({ width: 20, height: 20 }),
    imageEntry({ width: 50, height: 50 }),
  ]));
  assert.deepStrictEqual(sorted.map(image => image.size), [20, 50, 80]);
}

{
  // The size probe is a dry run of the same shelf walk against 1024px, and the ladder is: fewer than
  // four banks needed means the smallest atlas will do, up to twelve means the middle one.
  assert.strictEqual(chooseAtlasSize([]), 1024, 'no images still needs one bank');
  const fill = count => prepareImages(storeOf(
    Array.from({ length: count }, () => imageEntry({ width: 200, height: 200 })),
  ));
  assert.strictEqual(chooseAtlasSize(fill(4)), 1024);
  assert.strictEqual(chooseAtlasSize(fill(1)), 1024);
  // The probe mutates nothing: no coordinates, no bank numbers.
  const probed = fill(4);
  assert.ok(probed.every(image => image.u1 === undefined && image.textureBank === undefined));
}

{
  // THE SIZE LADDER, PINNED BY ITS TWO STEP POINTS.
  //
  // `chooseAtlasSize` returns one of three numbers, so asserting the return value on a handful of
  // fixtures says almost nothing — `assert.ok([2048, 4096].includes(size))` is true for a dry run
  // that counted banks any of a dozen wrong ways. What is falsifiable is the exact image count at
  // which each step happens, because that single number is a function of the whole shelf walk: the
  // starting inset, both padding terms, the row and bank comparisons, the shelf-height tracking, the
  // ratio divisions and the two ladder thresholds. Move any one of them and a step point moves.
  //
  // The fixture alternates two shapes so that no axis is interchangeable with the other and no
  // `imageRatio` is 1: a portrait 100x200 at ratio 2 (packed 50x100) and a landscape 180x135 at
  // ratio 1.5 (packed 120x90). Descriptors are built directly rather than through `prepareImages`,
  // because the probe reads only `width`, `height` and `imageRatio`, and the sort would otherwise
  // group the two shapes and flatten the walk.
  const shapes = count => Array.from({ length: count }, (unused, index) => (index % 2
    ? { width: 180, height: 135, imageRatio: 1.5 }
    : { width: 100, height: 200, imageRatio: 2 }));

  /** The smallest image count at which the chosen size exceeds `below`. Monotone, so bisectable. */
  const stepPoint = below => {
    let low = 0;
    let high = 4000;
    assert.ok(chooseAtlasSize(shapes(high)) > below, `the ladder must reach past ${below} by 4000`);
    while (low < high) {
      const middle = (low + high) >> 1;
      if (chooseAtlasSize(shapes(middle)) > below) high = middle;
      else low = middle + 1;
    }
    return low;
  };

  assert.strictEqual(stepPoint(1024), 272,
    'the 1024 -> 2048 step is at exactly 272 images: the 272nd needs a fourth probe bank, and four '
    + 'is where `banksNeeded < MAX_BANKS_BEFORE_GROWING` first fails');
  assert.strictEqual(stepPoint(2048), 1082,
    'and the 2048 -> 4096 step at exactly 1082: the 1082nd needs a thirteenth bank, one past '
    + '4 * (MAX_BANKS_BEFORE_GROWING - 1)');
  // Either side of each step, named separately so a failure says which direction moved.
  assert.strictEqual(chooseAtlasSize(shapes(271)), 1024);
  assert.strictEqual(chooseAtlasSize(shapes(272)), 2048);
  assert.strictEqual(chooseAtlasSize(shapes(1081)), 2048);
  assert.strictEqual(chooseAtlasSize(shapes(1082)), 4096);
}

{
  // THE PROBE WALK'S OWN GEOMETRY, PINNED BY SIX BOUNDARY-TIGHT FAMILIES.
  //
  // One shape family gives one pair of step points, and a step point only moves when the mutation
  // changes how many sprites a row or a bank holds FOR THAT FAMILY. So a single family leaves most of
  // the probe's arithmetic free: its starting inset, the `>` in either comparison, the x reset after
  // a row wrap and the shelf-height reset all survived on the family above. Each family below is
  // dimensioned so that one of those decisions changes its row or bank capacity:
  //
  //  - `w120h100` and `w120h120`: 120 + IMAGE_PADDING is 128, and 8 * 128 is exactly 1024, so the
  //    row holds eight sprites from x = 0 and only seven from x = IMAGE_PADDING. That pins both the
  //    initial x and the x the row wrap resets to (0, not the padding).
  //  - `w136h100`: 7 * (136 + 8) is 1008, so the seventh sprite's right edge plus its padding lands
  //    on 1024 exactly — the one input that tells the row comparison's `>` from `>=`.
  //  - `w400h120`: shelves start at y = 8 and step by 128, so the eighth shelf's bottom edge is 1024
  //    exactly — the same boundary for the bank comparison.
  //  - `w1000h1000r4`: the only family whose `imageRatio` is not 1, so the two ratio divisions are
  //    load-bearing in the count rather than only in the pack.
  //  - `tallHead`: three tall sprites then a run of short ones, so the first shelf is taller than
  //    every later shelf. A uniform-height family cannot tell whether `shelfHeight` is reset per
  //    shelf, because the maximum never falls; this one spaces every later shelf by 60 rather than
  //    by 200 and shifts the step point from 130 to something else if the reset is dropped.
  //
  // Descriptors are built directly, for the same reason as the block above: the probe reads only
  // `width`, `height` and `imageRatio`, and sorting would flatten the walk.
  const uniform = (width, height, imageRatio = 1) => count => Array
    .from({ length: count }, () => ({ width, height, imageRatio }));
  const tallHead = count => Array.from({ length: count }, (unused, index) => ({
    width: 300, height: index < 3 ? 200 : 60, imageRatio: 1,
  }));

  /** The smallest count at which the chosen size exceeds `below`. Monotone, so bisectable. */
  const stepPoint = (shapes, below) => {
    let low = 0;
    let high = 20000;
    assert.ok(chooseAtlasSize(shapes(high)) > below, `the ladder must reach past ${below}`);
    while (low < high) {
      const middle = (low + high) >> 1;
      if (chooseAtlasSize(shapes(middle)) > below) high = middle;
      else low = middle + 1;
    }
    return low;
  };

  const families = [
    ['w120h100', uniform(120, 100), [216, 864]],
    ['w136h100', uniform(136, 100), [190, 757]],
    ['w400h120', uniform(400, 120), [49, 193]],
    ['w120h120', uniform(120, 120), [192, 768]],
    ['w1000h1000r4', uniform(1000, 1000, 4), [28, 109]],
    ['tallHead', tallHead, [130, 535]],
  ];
  for (const [name, shapes, expected] of families) {
    assert.deepStrictEqual([stepPoint(shapes, 1024), stepPoint(shapes, 2048)], expected,
      `${name}: both step points, exactly`);
  }
}

{
  // EIGHT DISTINCT COORDINATES. The placeholder used to read u1 = v1 = cu1 = cv1 = 0.9 and
  // u2 = v2 = cu2 = cv2 = 0.95, which makes the eight copy statements below interchangeable in
  // pairs: `entry.u1 = missingImage.v1` is indistinguishable from the real thing. Every value here
  // is different from every other, so each statement is separately falsifiable.
  const missing = {
    u1: 0.81, v1: 0.82, u2: 0.83, v2: 0.84, cu1: 0.85, cv1: 0.86, cu2: 0.87, cv2: 0.88,
    textureBank: 6,
  };
  const images = [
    imageEntry({ width: 100, height: 100 }),
    imageEntry({ width: 200, height: 100, hasControlColour: true, co: { tag: 'recoloured' } }),
    imageEntry({ width: 100, height: 200 }),
    imageEntry({ width: 300, height: 300, isEmoji: true }),
    imageEntry({ isMissing: true }),
    imageEntry({ isMissing: true }),
  ];
  const store = storeOf(images, missing);
  const banks = packImageAtlas(store, false);

  // THREE IMAGE BANKS, for texture units 4, 5 and 6. The renderer binds a fixed number, so a short
  // atlas is padded with 1x1 placeholders and the shader's sampler array never changes shape.
  //
  // This assertion is a REPAIR of a port error and it used to read 7. `bankIndex` starts at the
  // artifact's 4 — 4 is the texture UNIT of the first image bank, not a miscopied pixel inset. Units
  // 0-2 are the text atlas and 3 the font-icon atlas, and the triangle fragment shader samples those
  // four through a colour-channel coverage path; only 4-6 sample an image as an image. The decisive
  // count is the artifact's own: `webglRendererCore`'s empty-scene fallback pushes exactly THREE
  // placeholder image atlases. Seven banks would also have `bindTextures` upload to units 4..10,
  // clobbering the anchor texture at 7 and overrunning the 8-unit budget. See GAPS.md.
  assert.strictEqual(banks.length, 3, 'units 4, 5 and 6');
  assert.ok(banks.every(bank => bank.alphaChannel === true && bank.rebuild === false));
  assert.strictEqual(banks[banks.length - 1].img.width, 1, 'the tail banks are 1x1');
  // The FIRST bank's debug canvas is created with a literal `0`, not with `bankIndex`. That argument
  // is only a DOM id suffix — it has no functional effect, which is precisely the point of the
  // GAPS.md argument that the third `4` in the artifact's `o = 4, i = 4, r = 4` could not have been
  // this one. Asserted through the id so the claim is checked rather than asserted in prose.
  assert.strictEqual(banks[0].img.id, 'webglDebugImageCanvas0',
    'bank 0\'s canvas id carries the literal 0 the artifact passes, not the texture unit');
  // The 1x1 padding placeholders pass `show: false` unconditionally, so they are never attached to
  // the document however the caller asked for debugging. Nothing else observes that argument.
  assert.strictEqual(bodyAppends.length, 0, 'nothing was attached with showDebugCanvases false');
  // The tag is the texture unit, and the array index is the tag minus the first unit. That
  // relationship is what `bindTextures` relies on, and it is what a bank index of 0 would break.
  assert.ok(images.filter(image => !image.isMissing)
    .every(image => image.textureBank >= 4 && image.textureBank <= 6),
  'every packed image is tagged with an image texture unit, never a text or font-icon one');
  const atlasSize = banks[0].img.width;
  assert.ok([1024, 2048, 4096].includes(atlasSize));

  const packed = images.filter(image => !image.isMissing);
  for (const image of packed) {
    // WITHIN BOUNDS: every uv is normalised into 0..1 by 1 / atlasSize.
    for (const key of ['u1', 'v1', 'u2', 'v2', 'cu1', 'cv1', 'cu2', 'cv2']) {
      assert.ok(image[key] >= 0 && image[key] <= 1, `${key} is inside the texture`);
    }
    assert.strictEqual(image.textureBank, 4, 'these all fit on one bank, and the first image bank is unit 4');
    assert.strictEqual(image.colourComponentTexture, -1,
      'an image atlas entry uses no colour channel — that is the text atlas\'s trick');
    assert.strictEqual(image.maxDimension, image.nonSquare);
  }
  // NO OVERLAP, checked in pixel space from the recorded drawImage calls, which is the only place the
  // packer's actual placement is observable.
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, source, x, y, width, height]) => ({ source, x, y, width, height }));
  assert.strictEqual(draws.length, packed.length, 'every non-missing image was drawn once');
  for (let i = 0; i < draws.length; i++) {
    const a = draws[i];
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= atlasSize && a.y + a.height <= atlasSize,
      'each sprite is inside the bank');
    for (let j = i + 1; j < draws.length; j++) {
      const b = draws[j];
      const separated = a.x + a.width <= b.x || b.x + b.width <= a.x
        || a.y + a.height <= b.y || b.y + b.height <= a.y;
      assert.ok(separated, `sprites ${i} and ${j} do not overlap`);
    }
  }
  // A recoloured image draws from its prepared copy, everything else from its source.
  const recoloured = draws.find(draw => draw.source.tag === 'recoloured');
  assert.ok(recoloured, 'the recoloured copy is what gets packed');

  // EMOJI V COORDINATES ARE INVERTED, because emoji are rasterised through a canvas whose y axis runs
  // opposite to the texture's — cheaper than flipping the pixels.
  const emoji = images.find(image => image.isEmoji);
  assert.ok(emoji.v1 > emoji.v2, 'v1 and v2 are assigned the other way round for an emoji');
  const plain = images.find(image => image.width === 100 && image.height === 100 && !image.isEmoji);
  assert.ok(plain.v2 > plain.v1, 'while a plain image runs top to bottom');

  // NON-SQUARE images get a second, centred uv set describing the largest square inside them, inset
  // along the LONGER axis — so one packed image serves both a rectangular and a circular node.
  const wide = images.find(image => image.nonSquare === 'width');
  assert.ok(wide.cu1 > wide.u1 && wide.cu2 < wide.u2, 'a wide image is inset horizontally');
  assert.strictEqual(wide.cv1, wide.v1, 'and not vertically');
  const inset = (wide.cu1 - wide.u1) + (wide.u2 - wide.cu2);
  assert.ok(Math.abs((wide.u2 - wide.u1) - inset - (wide.v2 - wide.v1)) < 1e-9,
    'leaving a square: the remaining u span equals the v span');
  const tall = images.find(image => image.nonSquare === 'height' && !image.isEmoji);
  assert.ok(tall.cv1 > tall.v1 && tall.cv2 < tall.v2, 'a tall image is inset vertically');
  assert.strictEqual(tall.cu1, tall.u1);
  assert.strictEqual(tall.cu2, tall.u2, 'and not horizontally');
  // The SAME square test as the wide case, which the inequalities above cannot make: with the inset
  // doubled (the `/ 2` dropped) `cv1` and `cv2` collapse onto each other and both inequalities still
  // hold. What pins the halving is that the leftover v span equals the u span.
  const tallInset = (tall.cv1 - tall.v1) + (tall.v2 - tall.cv2);
  assert.ok(Math.abs((tall.v2 - tall.v1) - tallInset - (tall.u2 - tall.u1)) < 1e-9,
    'the remaining v span equals the u span, so the centred rectangle is square');
  assert.ok(tall.cv1 < tall.cv2, 'and it has not collapsed to a line');
  // A square image's centred set is just its plain set — all FOUR of them, since asserting two of
  // the four leaves the other two free to be copied from the wrong source.
  assert.deepStrictEqual([plain.cu1, plain.cv1, plain.cu2, plain.cv2],
    [plain.u1, plain.v1, plain.u2, plain.v2]);

  // MISSING IMAGES ARE NOT PACKED INDIVIDUALLY: they all point at the placeholder's sprite, so one
  // packed image serves every broken image on the chart.
  for (const broken of images.filter(image => image.isMissing)) {
    // All nine copied fields, each against its own source, because the placeholder's coordinates are
    // now pairwise distinct and a crossed copy is therefore visible.
    assert.deepStrictEqual(
      [broken.u1, broken.v1, broken.u2, broken.v2,
        broken.cu1, broken.cv1, broken.cu2, broken.cv2, broken.textureBank],
      [0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.87, 0.88, 6],
      'a broken image takes the placeholder\'s eight coordinates and its bank, field for field',
    );
  }
}

{
  // THE SHELF WALK, IN EXACT PIXELS.
  //
  // The block above establishes that sprites land inside the bank and do not overlap. Those are the
  // right properties, but they are satisfied by a great many wrong walks: the initial 4,4 inset can
  // be 0,0 or 8,8, the row wrap can reset x to the padding instead of to 0, either padding term can
  // vanish, and the shelf height can track the width instead of the height — none of it breaks
  // containment or separation on a fixture that never fills a row. So the placements are pinned
  // literally here, on a fixture chosen to overflow exactly once.
  //
  // Five landscape sprites, widths 200..240 at height 100, ratio 1. Ascending widths are also
  // ascending `size`, so `prepareImages`' sort leaves them in this order and the sequence below is
  // deterministic. Four fit on the first shelf; the fifth overflows it.
  const widths = [200, 210, 220, 230, 240];
  const row = widths.map(width => imageEntry({ width, height: 100 }));
  const banks = packImageAtlas(storeOf(row, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  const atlasSize = banks[0].img.width;
  assert.strictEqual(atlasSize, 1024, 'five small sprites need one probe bank, so the atlas is 1024');
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y, width, height]) => [x, y, width, height]);
  assert.deepStrictEqual(draws, [
    // The first sprite sits at 4,4 — HALF the padding, so it is not flush against the edge. That
    // literal 4 is the artifact's, and it is a different number from IMAGE_PADDING and from 0.
    [4, 4, 200, 100],
    // x then advances by width + IMAGE_PADDING each time: 4 -> 212 -> 430 -> 658.
    [212, 4, 210, 100],
    [430, 4, 220, 100],
    [658, 4, 230, 100],
    // The fifth would need 896 + 240 + 8 = 1144 > 1024, so a new shelf opens. x resets to 0 — NOT to
    // the padding, and not back to 4 — and y advances by the tallest sprite on the closed shelf plus
    // one padding: 4 + 100 + 8 = 112.
    [0, 112, 240, 100],
  ], 'the whole walk, pixel for pixel');
  // The uv rectangle is those same pixels over the atlas size, and nothing downstream would notice an
  // approximation, so it is compared exactly rather than rounded.
  assert.strictEqual(row[0].u1, 4 / 1024);
  assert.strictEqual(row[0].v1, 4 / 1024);
  assert.strictEqual(row[0].u2, 204 / 1024);
  assert.strictEqual(row[0].v2, 104 / 1024);
  assert.strictEqual(row[4].u1, 0);
  assert.strictEqual(row[4].v1, 112 / 1024);
  assert.strictEqual(row[4].u2, 240 / 1024);
  assert.strictEqual(row[4].v2, 212 / 1024);
  // One shelf overflow is not a bank overflow: all five stay on unit 4.
  assert.ok(row.every(image => image.textureBank === 4));
  assert.strictEqual(banks.length, 3);
}

{
  // `shelfHeight` IS RESET WHEN A SHELF CLOSES, and that needs THREE shelves of DECREASING height to
  // observe. Added because a mutant deleting the reset survived every other fixture in this file.
  //
  // Why the existing fixtures cannot see it: with equal heights, or with heights ascending — which is
  // what `prepareImages`' sort produces from ascending `size` — the running maximum at each break is
  // the same number as the closed shelf's own maximum, so carrying it over is invisible. The trick is
  // landscape sprites whose WIDTH ascends (so the sort keeps them in this order) while their HEIGHT
  // descends. Then the third shelf's y depends on which maximum was used: 80 if the reset happened,
  // 200 if the first shelf's tallest sprite was still being carried.
  const widths = [200, 210, 220, 230, 240, 250, 260, 262];
  const heights = [200, 150, 100, 90, 80, 70, 60, 50];
  const shelves = widths.map((width, at) => imageEntry({ width, height: heights[at] }));
  const banks = packImageAtlas(storeOf(shelves, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y, width, height]) => [x, y, width, height]);
  assert.deepStrictEqual(draws, [
    // Shelf 1: four sprites, x advancing by width + 8 from the 4,4 inset.
    [4, 4, 200, 200], [212, 4, 210, 150], [430, 4, 220, 100], [658, 4, 230, 90],
    // Shelf 2 opens at y = 4 + 200 + 8 = 212, using shelf 1's TALLEST (200), not the last sprite's 90.
    [0, 212, 240, 80], [248, 212, 250, 70], [506, 212, 260, 60],
    // Shelf 3 opens at y = 212 + 80 + 8 = 300, using shelf 2's tallest (80). Under a mutant that never
    // resets, shelf 2's maximum would still be 200 and this would be 420 — the whole point of the case.
    [0, 300, 262, 50],
  ], 'three shelves, and the y of each is the previous shelf\'s own tallest sprite');
}

{
  // THE PACKED SIZE IS THE SOURCE SIZE OVER `imageRatio`, and a fixture of undownscaled images cannot
  // tell that from the source size itself. Added for the same reason as the block above: a mutant
  // dropping the division survived everything else.
  //
  // Forcing a ratio takes some care, because the large-image allowance is judged on HEIGHT ONLY (a
  // preserved artifact quirk, noted at `prepareImages`). Two images over 264 tall consume the whole
  // allowance at ratio 1; the third is squeezed to 264 tall, giving a ratio of 340/264.
  const tall = [
    imageEntry({ width: 300, height: 300 }),
    imageEntry({ width: 320, height: 320 }),
    imageEntry({ width: 400, height: 340 }),
  ];
  const banks = packImageAtlas(storeOf(tall, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  const squeezed = tall.find(image => image.height === 340);
  assert.strictEqual(squeezed.imageRatio, 340 / 264, 'the third tall image exhausts the allowance');
  assert.strictEqual(tall[0].imageRatio, 1, 'while the first two keep their pixels');
  // Its packed box is BOTH axes over the ratio — 264 tall by construction, and the width scaled to
  // match. A mutant that divides only the height leaves the width at 400 and is caught here.
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , , , width, height]) => [width, height]);
  assert.deepStrictEqual(draws.find(([, height]) => height === 264), [400 / (340 / 264), 264]);
  // And the uv rectangle is measured from the PACKED width, not the source width: sorted by `size` the
  // squeezed image is second, so it starts at 4 + 300 + 8 = 312.
  assert.strictEqual(squeezed.u1, 312 / 1024);
  assert.strictEqual(squeezed.u2, (312 + 400 / (340 / 264)) / 1024);
}

{
  // THE ROW COMPARISON IS STRICTLY GREATER, checked at the one input that can tell `>` from `>=`:
  // a sprite that fits the shelf to the pixel. 4 + 1012 + 8 is exactly 1024.
  const exact = imageEntry({ width: 1012, height: 100 });
  const next = imageEntry({ width: 1013, height: 100 });
  const banks = packImageAtlas(storeOf([exact, next], { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y]) => [x, y]);
  assert.deepStrictEqual(draws, [[4, 4], [0, 112]],
    'a sprite whose right edge plus padding lands exactly on the boundary stays on the shelf');
}

{
  // THE PADDING TERM IS INSIDE THE ROW COMPARISON, not just added afterwards. Every fixture above
  // clears or busts the boundary by more than IMAGE_PADDING, so dropping the `+ IMAGE_PADDING` from
  // the test changes nothing there. The one input that separates them is a sprite whose right edge
  // lands on the atlas edge EXACTLY: 4 + 1020 = 1024 fits without the padding and overflows with it.
  // The trailing gap is what keeps texture filtering from bleeding the next shelf's first sprite in,
  // so the padding belongs in the test and not only in the advance.
  const edge = imageEntry({ width: 1020, height: 100 });
  const banks = packImageAtlas(storeOf([edge], { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  assert.strictEqual(banks[0].img.width, 1024);
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y]) => [x, y]);
  // It wraps before it is ever drawn, so the very first sprite opens the second shelf: x back to 0
  // and y = 4 + shelfHeight(0) + 8 = 12.
  assert.deepStrictEqual(draws, [[0, 12]],
    'the reserved trailing padding is part of the row test, so this sprite never sits on shelf one');
  assert.strictEqual(edge.u1, 0);
  assert.strictEqual(edge.v1, 12 / 1024);
}

{
  // THE UV DIVISOR IS THE CHOSEN ATLAS SIZE, NOT THE PROBE SIZE. Both are 1024, and every other
  // fixture in this block chooses the smallest atlas, so `1 / atlasSize` and `1 / PROBE_SIZE` are
  // indistinguishable throughout — a whole class of normalisation error (uv scaled by half or by
  // double on any chart big enough to grow its atlas) is invisible without a fixture that grows.
  //
  // 28 squares of 250x250 are the fewest that need a fourth probe bank, which is where the ladder
  // steps to 2048. Ratio is 1 (250 is under the normal limit), so the packed extents are the source
  // extents and the arithmetic below is exact.
  const grown = Array.from({ length: 28 }, () => imageEntry({ width: 250, height: 250 }));
  const banks = packImageAtlas(storeOf(grown, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  assert.strictEqual(banks[0].img.width, 2048, 'the atlas grew past the probe size');
  // Same pixel walk as at 1024 — the first sprite still sits at the 4,4 half-padding inset — but
  // normalised by 2048. Compared exactly: nothing downstream would notice an approximation.
  assert.strictEqual(grown[0].u1, 4 / 2048);
  assert.strictEqual(grown[0].v1, 4 / 2048);
  assert.strictEqual(grown[0].u2, 254 / 2048);
  assert.strictEqual(grown[0].v2, 254 / 2048);
  // A larger atlas is chosen precisely so the images fit in ONE bank, which is the point of growing
  // rather than adding banks.
  assert.ok(grown.every(image => image.textureBank === 4));
  assert.strictEqual(banks.length, 3);
}

{
  // A SQUARE IMAGE'S CENTRED SET, ON A SPRITE THAT IS NOT ON THE DIAGONAL. The square case in the
  // big fixture above is the first sprite packed, at 4,4 — so u1 === v1 and u2 === v2, and all four
  // copy statements are interchangeable in pairs there: `cu1 = v1` is indistinguishable from
  // `cu1 = u1`. Two squares of different sizes put the second at x = 112, y = 4, where every one of
  // the four coordinates differs from every other and each statement is separately falsifiable.
  const small = imageEntry({ width: 100, height: 100 });
  const larger = imageEntry({ width: 120, height: 120 });
  packImageAtlas(storeOf([larger, small], { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  // Sorted smallest first, so `small` takes the 4,4 inset and `larger` follows one padding along.
  assert.deepStrictEqual([larger.u1, larger.v1, larger.u2, larger.v2],
    [112 / 1024, 4 / 1024, 232 / 1024, 124 / 1024], 'off-diagonal, with four distinct values');
  assert.deepStrictEqual([larger.cu1, larger.cv1, larger.cu2, larger.cv2],
    [larger.u1, larger.v1, larger.u2, larger.v2],
    'a square image\'s centred set is a field-for-field copy of its plain set');
  assert.strictEqual(larger.nonSquare, false, 'and it took the square branch to get there');
}

{
  // THE BANK COMPARISON IS STRICTLY GREATER TOO, and this is the fixture that exercises a bank
  // overflow at all — nothing else in this file does, which is why every piece of the bank arithmetic
  // survived mutation. Heights of 249 put shelves at y = 4, 261, 518, 775, and 775 + 249 is exactly
  // 1024: the fourth shelf fits to the pixel. Widths of 400 give two sprites per shelf, so seven
  // sprites reach that fourth shelf.
  const seven = Array.from({ length: 7 }, () => imageEntry({ width: 400, height: 249 }));
  const banks = packImageAtlas(storeOf(seven, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  assert.strictEqual(banks[0].img.width, 1024);
  assert.strictEqual(seven.filter(image => image.textureBank === 4).length, 7,
    'the shelf that ends exactly on the boundary does NOT open a new bank');
  const draws = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y]) => [x, y]);
  assert.deepStrictEqual(draws, [
    [4, 4], [412, 4],       // first shelf: 4, then 4 + 400 + 8
    [0, 261], [408, 261],   // second: x back to 0, y advanced by 249 + 8
    [0, 518], [408, 518],
    [0, 775],               // the fourth shelf, whose bottom edge is the atlas edge exactly
  ]);
}

{
  // AND ONE THAT DOES OVERFLOW THE BANK. Eight sprites of 400x250 put the fourth shelf at y = 778,
  // whose bottom edge is 1028 — one pixel past the atlas — so the seventh sprite opens a bank. Then:
  // `bankIndex` steps to 5, y resets to IMAGE_PADDING (8, which is neither 0 nor the initial 4), the
  // filled canvas is pushed, and a fresh one is created for the new bank.
  const eight = Array.from({ length: 8 }, () => imageEntry({ width: 400, height: 250 }));
  const banks = packImageAtlas(storeOf(eight, { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  assert.strictEqual(eight.filter(image => image.textureBank === 4).length, 6,
    'three shelves of two fill the first bank');
  assert.strictEqual(eight.filter(image => image.textureBank === 5).length, 2,
    'and the remaining two are tagged with the NEXT texture unit, 5');
  const first = banks[0].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y]) => [x, y]);
  assert.deepStrictEqual(first, [[4, 4], [412, 4], [0, 262], [408, 262], [0, 520], [408, 520]]);
  const second = banks[1].img._2d.calls.filter(call => call[0] === 'drawImage')
    .map(([, , x, y]) => [x, y]);
  assert.deepStrictEqual(second, [[0, 8], [408, 8]],
    'the new bank restarts at y = IMAGE_PADDING, keeping the x the row wrap had already reset');
  assert.strictEqual(eight[6].v1, 8 / 1024, 'and the uv follows the reset, not the initial inset');
  // Two real banks plus ONE 1x1 placeholder: bankIndex ran 4, 5, then 6, and BANK_LIMIT is 7.
  assert.strictEqual(banks.length, 3);
  assert.strictEqual(banks[2].img.width, 1, 'unit 6 is the only one left to pad');
  assert.strictEqual(banks[1].img.width, 1024, 'while unit 5 is a real, full-size bank');
  assert.strictEqual(banks[1].img.id, 'webglDebugImageCanvas5',
    'and its debug id carries the texture unit, because that call passes bankIndex');
}

{
  // `showDebugCanvases` reaches the document, and only for real banks: the padding placeholders pass
  // `false` unconditionally. Nothing else in the module observes that argument, so without this the
  // whole flag is dead to the suite.
  bodyAppends.length = 0;
  const two = Array.from({ length: 8 }, () => imageEntry({ width: 400, height: 250 }));
  packImageAtlas(storeOf(two, { u1: 0, v1: 0, u2: 0, v2: 0 }), true);
  assert.strictEqual(bodyAppends.length, 2, 'both real bank canvases were attached');
  assert.ok(bodyAppends.every(canvas => canvas.width === 1024),
    'and no 1x1 placeholder was, whatever the caller asked for');
  bodyAppends.length = 0;
}

{
  // An empty store still yields the full image bank count -- three, for units 4, 5 and 6 -- because the
  // draw loop cannot run with fewer bound than the shader declares. Same count as the placeholder
  // fallback in webglRendererCore, which is the artifact's own statement of how many there are.
  const banks = packImageAtlas(storeOf([], { u1: 0, v1: 0, u2: 0, v2: 0 }), false);
  assert.strictEqual(banks.length, 3);
}

{
  // The canvas is sized in TWO passes because a glyph's width is not known until it is measured, and
  // setting `width` resets the context — which is why the font is assigned twice.
  const canvas = renderGlyphToCanvas('ab');
  const context = canvas._2d;
  assert.strictEqual(canvas.height, 128);
  // measureText gives 20 for two characters here; the canvas width is that times 128/105.
  assert.strictEqual(canvas.width, 20 * (128 / 105));
  assert.strictEqual(128 / 105, 1.2190476190476192,
    'the derived ratio is bit-identical to the artifact\'s literal');
  const fill = context.calls.find(call => call[0] === 'fillText');
  assert.strictEqual(fill[1], 'ab');
  assert.strictEqual(fill[2], (canvas.width - 20) / 2, 'the glyph is centred on its canvas');
  assert.strictEqual(fill[3], 96, 'and sits on a fixed baseline');
  // The font at DRAW time, recorded by the fillText double, not the font left on the context
  // afterwards. Assigning `canvas.width` clears the context (the harness models that), so the second
  // assignment is what the glyph is actually drawn with; reading the trailing property value cannot
  // distinguish the two assignments.
  assert.strictEqual(fill[5], '105px sans-serif',
    'the glyph is drawn with the font reassigned AFTER the resize cleared it');
  // The `fillStyle = 'black'` write is on the OTHER side of the resize and is therefore dead — the
  // glyph is drawn with the context's own default, which happens to be black too. Pinned so the
  // asymmetry with the font is on the record: only one of the two writes is repeated, and only one
  // needed to be.
  assert.strictEqual(fill[4], '#000000',
    'the pre-resize fillStyle write is lost, and the default happens to agree with it');
  assert.strictEqual(context.font, '105px sans-serif', 'the font survives the resize');
  // Width is clamped to at least 1, since a zero-width canvas throws on some platforms.
  assert.strictEqual(renderGlyphToCanvas('').width, 1);
}
console.log('suite-webgl: texture atlas ok');

/* ==================================================== 7. atlasGlyphs */

const { createGlyphResolver } = atlasGlyphsModule;

const graphemesDouble = { unicodeAwareCharacters: text => [...text] };

/** An emoji image store double; `has`/`getEmojiImage` are the only members read. */
const emojiStoreOf = (available = {}) => ({
  has: character => Object.prototype.hasOwnProperty.call(available, character),
  getEmojiImage: character => available[character],
});

{
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const seed = resolver.getNonEmojiGlyphs();
  // The seed is what makes ordinary text render without an atlas rebuild on the first frame: basic
  // Latin in both cases, the ten digits, two currency symbols, both brackets and a space.
  assert.strictEqual(seed.length, 67);
  assert.ok(seed.includes('a') && seed.includes('Z') && seed.includes('0'));
  assert.ok(seed.includes('$') && seed.includes('\u00A3') && seed.includes(' '));
  assert.ok(seed.includes('(') && seed.includes(')'));
  assert.strictEqual(new Set(seed).size, seed.length, 'and it contains no duplicates');
  // The result is an array of SINGLE characters, which is what the atlas packer walks.
  assert.ok(seed.every(entry => [...entry].length === 1));
}

{
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const glyphInfo = { a: { text: 'a' }, b: { text: 'b' }, aB: { text: 'a', bold: true } };
  const textAtlas = { getGlyphInfoForFont: () => glyphInfo };
  const flags = {};
  const resolved = resolver.getGlyphsFromText('ab', 'Arial', 'sans-serif', false, flags, false,
    textAtlas);
  // One entry per drawable character, in visual order, and the entries are the atlas's own objects —
  // REUSE of an identical glyph key must give the identical placement, not a copy.
  assert.deepStrictEqual(resolved, [glyphInfo.a, glyphInfo.b]);
  assert.strictEqual(resolved[0], glyphInfo.a);
  assert.deepStrictEqual(flags, {}, 'nothing was missing, so no rebuild is requested');
  const again = resolver.getGlyphsFromText('aa', 'Arial', 'sans-serif', false, flags, false,
    textAtlas);
  assert.strictEqual(again[0], again[1], 'the same character resolves to the same entry object');
  assert.strictEqual(again[0], glyphInfo.a);

  // Bold is a separate atlas entry, keyed with a 'B' suffix — and the suffix applies to the LOOKUP
  // only, since the packer adds both weights itself.
  const bold = resolver.getGlyphsFromText('a', 'Arial', 'sans-serif', true, flags, false, textAtlas);
  assert.strictEqual(bold[0], glyphInfo.aB);
  assert.notStrictEqual(bold[0], glyphInfo.a);
  // A bold character with no bold entry is missing, even though the regular entry exists.
  const missingBold = {};
  assert.deepStrictEqual(
    resolver.getGlyphsFromText('b', 'Arial', 'sans-serif', true, missingBold, false, textAtlas),
    [], 'no bold entry, nothing drawable',
  );
  assert.strictEqual(missingBold.textAtlas, true, 'and the text atlas is flagged for rebuild');

  // The font family falls back when none is given: asserted through what the accessor is asked for.
  let requested;
  resolver.getGlyphsFromText('a', undefined, 'Fallback', false, {}, false,
    { getGlyphInfoForFont: family => { requested = family; return glyphInfo; } });
  assert.strictEqual(requested, 'Fallback');
}

{
  // Missing characters are silently OMITTED from the result and recorded for the next rebuild — so the
  // first frame after new text appears draws it incompletely, and the frame after the rebuild draws it
  // in full. That is why the rebuild flags exist.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const textAtlas = { getGlyphInfoForFont: () => ({ a: { text: 'a' } }) };
  const flags = {};
  // Two characters deliberately outside the seed, so the set genuinely grows: a seeded character would
  // make the assertion below pass for the wrong reason.
  const resolved = resolver.getGlyphsFromText('a\u00F1\u00A7', 'Arial', 'sans-serif', false, flags,
    false, textAtlas);
  assert.strictEqual(resolved.length, 1, 'only the resolvable character comes back');
  assert.deepStrictEqual(flags, { textAtlas: true });
  const glyphs = resolver.getNonEmojiGlyphs();
  assert.ok(glyphs.includes('\u00F1') && glyphs.includes('\u00A7'),
    'and both missing characters joined the set the packer reads');
  assert.strictEqual(glyphs.length, 69, 'the seed plus exactly the two new characters');
}

{
  // Emoji come from a separate IMAGE atlas rather than the text atlas, and boldness is ignored for them
  // — an emoji image has no weight.
  const emojiImage = { tag: 'emoji' };
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf({ '\u{1F600}': emojiImage }));
  const textAtlas = { getGlyphInfoForFont: () => ({}) };
  const flags = {};
  const resolved = resolver.getGlyphsFromText('\u{1F600}', 'Arial', 'sans-serif', true, flags, false,
    textAtlas);
  assert.deepStrictEqual(resolved, [emojiImage]);
  assert.deepStrictEqual(flags, {}, 'an available emoji needs no rebuild');

  // An unavailable emoji raises the IMAGE atlas flag, not the text one — and both can be raised by a
  // single string, since a mixed label needs the text atlas repacked and the images fetched.
  const mixedFlags = {};
  const mixed = resolver.getGlyphsFromText('q\u{1F601}', 'Arial', 'sans-serif', false, mixedFlags,
    false, textAtlas);
  assert.deepStrictEqual(mixed, []);
  assert.deepStrictEqual(mixedFlags, { imageAtlas: true, textAtlas: true });

  // DEFECT 5, pinned. The insert into the glyph set is unconditional, so the missing EMOJI lands in the
  // set the text-atlas packer reads and a text entry is packed for it that nothing ever looks up.
  // Wasted atlas space rather than a wrong result; src/ records the competing reading.
  assert.ok(resolver.getNonEmojiGlyphs().includes('\u{1F601}'),
    'an emoji is recorded in the "non-emoji" set');
}

{
  // Visual order, not logical: the string goes through the bidi resolver BEFORE glyph lookup, because
  // the atlas is indexed by character and reordering afterwards would need the entries mapped back.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const entries = {};
  for (const character of 'abc\u05D0\u05D1') entries[character] = { text: character };
  const textAtlas = { getGlyphInfoForFont: () => entries };
  const logical = resolver.getGlyphsFromText('\u05D0\u05D1', 'Arial', 'sans-serif', false, {}, false,
    textAtlas);
  assert.deepStrictEqual(logical.map(entry => entry.text), ['\u05D1', '\u05D0'],
    'a right-to-left run comes back reordered');
  // `forceRtl` sets the paragraph direction and is passed straight through, but it does not reverse a
  // strongly left-to-right run — those keep their implicit levels. Asserted so the flag is not mistaken
  // for "reverse everything".
  const forced = resolver.getGlyphsFromText('abc', 'Arial', 'sans-serif', false, {}, true, textAtlas);
  assert.deepStrictEqual(forced.map(entry => entry.text), ['a', 'b', 'c']);
}
{
  // The emoji range test is a CLOSED interval on both ends, and the reconstruction recovered both
  // comparisons from the decoder table — so both endpoints have to be pinned. U+2194..U+2199 is a
  // six-codepoint range with nothing adjacent to it, so the two endpoints and the two characters
  // immediately outside it separate `>=`/`>` and `<=`/`<` on their own.
  const images = {
    '\u2194': { tag: 'low-endpoint' },
    '\u2199': { tag: 'high-endpoint' },
    '\u2193': { tag: 'below' },
    '\u219A': { tag: 'above' },
  };
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf(images));
  // Text-atlas entries exist for ALL FOUR, so "resolved from the image store" is the only way an
  // entry can carry `tag`: a character misclassified as non-emoji resolves to the text entry instead.
  const glyphInfo = {};
  for (const character of Object.keys(images)) glyphInfo[character] = { tag: 'text', character };
  const textAtlas = { getGlyphInfoForFont: () => glyphInfo };
  const resolvedFor = text =>
    resolver.getGlyphsFromText(text, 'Arial', 'sans-serif', false, {}, false, textAtlas);
  assert.deepStrictEqual(resolvedFor('\u2194'), [images['\u2194']], 'the low endpoint IS emoji');
  assert.deepStrictEqual(resolvedFor('\u2199'), [images['\u2199']], 'the high endpoint IS emoji');
  assert.deepStrictEqual(resolvedFor('\u2193'), [glyphInfo['\u2193']],
    'and one below the low endpoint is not');
  assert.deepStrictEqual(resolvedFor('\u219A'), [glyphInfo['\u219A']],
    'and one above the high endpoint is not');
}

{
  // The emoji verdict is `some` over the code points of the character, and the recovered callback
  // ignores its own parameter and re-tests the whole cluster — which makes `some` and `every` agree on
  // every non-empty cluster and differ only on the empty one, where `every` answers TRUE vacuously.
  // A grapheme splitter that yields an empty run is the only way to see it, and the splitter is
  // injected, so the double supplies one.
  const emptyGraphemes = { unicodeAwareCharacters: () => ['', 'a'] };
  const resolver = createGlyphResolver(emptyGraphemes, emojiStoreOf());
  const glyphInfo = { '': { text: 'empty' }, a: { text: 'a' } };
  const flags = {};
  const resolved = resolver.getGlyphsFromText('xa', 'Arial', 'sans-serif', false, flags, false,
    { getGlyphInfoForFont: () => glyphInfo });
  assert.deepStrictEqual(resolved, [glyphInfo[''], glyphInfo.a],
    'an empty run is NOT emoji, so it resolves against the text atlas');
  assert.deepStrictEqual(flags, {});
}

{
  // `fontFamily` wins when both are supplied. Asserted with two DISTINCT families and a recording
  // accessor, because the earlier check only passed `undefined` for the preferred family and so could
  // not tell `fontFamily || fallbackFamily` from `fallbackFamily || fontFamily`.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const requested = [];
  const textAtlas = { getGlyphInfoForFont: family => { requested.push(family); return { a: {} }; } };
  resolver.getGlyphsFromText('a', 'Preferred', 'Fallback', false, {}, false, textAtlas);
  resolver.getGlyphsFromText('a', '', 'Fallback', false, {}, false, textAtlas);
  resolver.getGlyphsFromText('a', undefined, 'Fallback', false, {}, false, textAtlas);
  assert.deepStrictEqual(requested, ['Preferred', 'Fallback', 'Fallback'],
    'the preferred family is used when truthy and the fallback only otherwise');
}

{
  // `forceRtl` is the PARAGRAPH direction and is passed through unnegated. A neutral-only string is
  // where that shows: it has no strong characters of its own, so the paragraph level decides the order
  // outright.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const entries = {};
  for (const character of '()[]') entries[character] = { text: character };
  const textAtlas = { getGlyphInfoForFont: () => entries };
  const order = forceRtl =>
    resolver.getGlyphsFromText('()[]', 'Arial', 'sans-serif', false, {}, forceRtl, textAtlas)
      .map(entry => entry.text);
  assert.deepStrictEqual(order(false), ['(', ')', '[', ']']);
  assert.deepStrictEqual(order(true), ['[', ']', '(', ')'],
    'the neutral runs come back in the opposite order under an RTL paragraph');
}

{
  // Emoji availability is `emojiImages.has(character)`, NOT the truthiness of the image it returns. A
  // store that knows a character but has no bitmap for it yet resolves to a present-but-undefined
  // entry, and the earlier assertions could not tell that from "missing".
  const resolver = createGlyphResolver(graphemesDouble, {
    has: character => character === '\u{1F600}',
    getEmojiImage: () => undefined,
  });
  const flags = {};
  const resolved = resolver.getGlyphsFromText('\u{1F600}', 'Arial', 'sans-serif', false, flags, false,
    { getGlyphInfoForFont: () => ({}) });
  assert.deepStrictEqual(resolved, [undefined], 'one slot, holding the store\u2019s undefined image');
  assert.strictEqual(resolved.length, 1);
  assert.deepStrictEqual(flags, {}, 'and nothing is flagged for rebuild, because `has` said yes');
}

{
  // The result is written at a SEPARATE running count, not at the loop index, so a leading missing
  // character does not leave a hole. The earlier missing-character case put the resolvable character
  // FIRST, where the two indices coincide.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const entry = { text: 'a' };
  const textAtlas = { getGlyphInfoForFont: () => ({ a: entry }) };
  const flags = {};
  const resolved = resolver.getGlyphsFromText('\u00F1\u00A7a', 'Arial', 'sans-serif', false, flags,
    false, textAtlas);
  assert.deepStrictEqual(resolved, [entry], 'packed at index 0 even though it is the third character');
  assert.strictEqual(0 in resolved, true, 'and slot 0 is really present, not a hole');
  assert.deepStrictEqual(flags, { textAtlas: true });

  // A missing BOLD character records the BARE character for the next rebuild — the 'B' suffix is a
  // lookup key only, since the packer adds both weights itself. Checked with a non-seeded character,
  // because a seeded one is in the set already and hides the difference.
  const boldFlags = {};
  assert.deepStrictEqual(
    resolver.getGlyphsFromText('\u00E9', 'Arial', 'sans-serif', true, boldFlags, false, textAtlas),
    [],
  );
  const glyphs = resolver.getNonEmojiGlyphs();
  assert.ok(glyphs.includes('\u00E9'), 'the bare character joined the set');
  assert.ok(!glyphs.includes('\u00E9B'), 'and the suffixed key did not');
}

{
  // An emoji-only missing string raises the IMAGE flag ALONE. The mixed-string case above cannot show
  // that, because it also contains a missing non-emoji character and so raises both flags whatever the
  // branch does.
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const flags = {};
  assert.deepStrictEqual(
    resolver.getGlyphsFromText('\u{1F602}', 'Arial', 'sans-serif', false, flags, false,
      { getGlyphInfoForFont: () => ({}) }),
    [],
  );
  assert.deepStrictEqual(flags, { imageAtlas: true }, 'the text atlas is NOT flagged');

  // And a non-emoji-only missing string raises the TEXT flag alone.
  const textOnly = {};
  resolver.getGlyphsFromText('\u00FE', 'Arial', 'sans-serif', false, textOnly, false,
    { getGlyphInfoForFont: () => ({}) });
  assert.deepStrictEqual(textOnly, { textAtlas: true });
}
console.log('suite-webgl: atlas glyphs ok');

/* ================================================== 8. webglAtlasLayers */

const {
  chooseFontIconAtlasSize, buildFontIconAtlas, copyLayerDescriptor, createLayerState,
  DEFAULT_PACKERS, UNPORTED_PACKERS, createTextureUpdater,
} = atlasLayers;

{
  // The capacity ladder is 12 icons at 512 and then times four per doubling, which is the area growing
  // four-fold while the 256px cell size stays fixed. Past the top it returns the maximum anyway —
  // overflow is caught later, by the channel-slot throw.
  assert.strictEqual(chooseFontIconAtlasSize(0), 512);
  assert.strictEqual(chooseFontIconAtlasSize(12), 512);
  assert.strictEqual(chooseFontIconAtlasSize(13), 1024);
  assert.strictEqual(chooseFontIconAtlasSize(48), 1024);
  assert.strictEqual(chooseFontIconAtlasSize(49), 2048);
  assert.strictEqual(chooseFontIconAtlasSize(100000), 2048, 'and it never exceeds the maximum');
}

{
  const requests = {
    a: { t: 'a', ff: 'Icons' },
    b: { t: 'b' },
    c: { t: 'c' },
  };
  const atlas = buildFontIconAtlas(requests, 'FallbackIcons', false);
  assert.strictEqual(atlas.alphaChannel, false, 'read additively, like the text atlas');
  assert.strictEqual(atlas.texture, undefined);
  assert.strictEqual(atlas.img.width, 512, 'three icons fit the smallest atlas');
  const context = atlas.img._2d;
  // The whole atlas is cleared to black first, because an empty texel must contribute nothing.
  assert.deepStrictEqual(context.calls[0], ['fillRect', 0, 0, 512, 512]);
  // DEFECT 6a, pinned: `fillStyle` is written as 'rgb(0,0,0)' and immediately overwritten with 'black'.
  // Dead but harmless — the same colour — and the assertion below is that the surviving value is the
  // red channel fill, i.e. neither of the two blacks leaked into the glyph painting.
  const painted = context.calls.filter(call => call[0] === 'fillText');
  assert.strictEqual(painted.length, 3);
  assert.ok(painted.every(call => call[4] === 'rgba(255,0,0,1)'), 'all three on the red channel');
  assert.strictEqual(context.textAlign, 'center', 'icons are drawn from their cell centre');
  assert.strictEqual(context.textBaseline, 'top');
  assert.strictEqual(context.globalCompositeOperation, 'lighter');

  for (const request of Object.values(requests)) {
    assert.strictEqual(request.textureBank, 3, 'the font-icon atlas is bound to unit 3');
    assert.strictEqual(request.colourComponentTexture, 0);
    for (const key of ['u1', 'v1', 'u2', 'v2']) {
      assert.ok(request[key] >= 0 && request[key] <= 1, `${key} is inside the texture`);
    }
    // The sampled rectangle is a SQUARE of side usableCellSize (248px) — the icon's aspect ratio is
    // preserved by the font size, not by the rectangle.
    const width = (request.u2 - request.u1) * 512;
    const height = (request.v2 - request.v1) * 512;
    assert.ok(Math.abs(width - height) < 1e-9, 'the sampled region is square');
    assert.strictEqual(Math.round(width), 248, 'a cell minus its padding');
  }
  // NO OVERLAP: two cells per row at 512, so the first two share a row and the third starts a new one.
  assert.strictEqual(requests.a.v1, requests.b.v1, 'the first two are on one row');
  assert.ok(requests.b.u1 >= requests.a.u2, 'and do not overlap horizontally');
  assert.ok(requests.c.v1 > requests.a.v1, 'the third wrapped to the next row');
  assert.strictEqual(Math.round(requests.c.v1 * 512), 256, 'exactly one cell down');
  assert.strictEqual(requests.c.u1, requests.a.u1, 'restarting from the same left edge');
  // DEFECT 6b, by design: the last cell of a row may hang half a cell past the right edge, because only
  // usableCellSize around the centre is ever sampled. Asserted as the *cell centre* still being inside
  // the atlas while the nominal cell is not.
  assert.ok(requests.b.u2 * 512 <= 512, 'the sampled region stays inside');
  assert.strictEqual(Math.round((requests.b.u1 + requests.b.u2) / 2 * 512), 384,
    'and the centre is at the second cell pitch');
  // The family falls back per request, which is observable in the font string of the last paint.
  assert.ok(/FallbackIcons/.test(context.font) || /Icons/.test(context.font));
}

{
  // With no icons requested it STILL returns a descriptor, backed by a 1x1 canvas, because the renderer
  // binds this atlas unconditionally and a missing texture is a GL error rather than a blank draw.
  const atlas = buildFontIconAtlas({}, 'Icons', false);
  assert.strictEqual(atlas.img.width, 1);
  assert.strictEqual(atlas.img.height, 1);
  assert.strictEqual(atlas.img.id, 'webglFontIconDebugCanvas');
  assert.strictEqual(atlas.alphaChannel, false);
}

{
  // Overflowing the last colour channel throws rather than packing icons on top of each other. 250
  // icons exceed the 192 the largest atlas holds across three channels.
  const requests = {};
  for (let index = 0; index < 250; index++) requests[`i${index}`] = { t: String(index % 10) };
  assert.throws(() => buildFontIconAtlas(requests, 'Icons', false),
    /Maximum number of icons exceeded!/);
}

{
  // An oversized icon is scaled down by its overflow ratio and re-centred vertically by half the
  // shortfall — the ratio is applied twice over, once to the size and once as the inset.
  const requests = { big: { t: 'wwwwwwwwwwwwwwwwwwwwwwwwwwwwww' } };
  buildFontIconAtlas(requests, 'Icons', false);
  const atlas = createdCanvases[createdCanvases.length - 1];
  const paint = atlas._2d.calls.filter(call => call[0] === 'fillText').pop();
  const fontSize = Number(/^([\d.]+)px/.exec(paint[5])[1]);
  assert.ok(fontSize < 248, 'the font size was reduced to fit the cell');
  assert.ok(paint[3] > 0, 'and the glyph was pushed down to re-centre it');
  assert.strictEqual(paint[3], (248 - fontSize) / 2, 'by exactly half the shortfall');
}

{
  // WHICH FAMILY THE MEASUREMENT IS TAKEN IN. `request.ff || iconFontFamily` appears twice: once in the
  // `measureText` call that decides the font size, and once in the painted font string. Only the second
  // was observable, because the 2d double measured every family identically — so swapping the operands
  // of the *first* survived. `AtlasWideProbe` is 12x wider per code point in the double, which is what
  // makes the per-request family reach the size.
  const requests = { icon: { t: 'ab', ff: 'AtlasWideProbe' } };
  buildFontIconAtlas(requests, 'Icons', false);
  const atlas = createdCanvases[createdCanvases.length - 1];
  const paint = atlas._2d.calls.filter(call => call[0] === 'fillText').pop();
  // Measured in AtlasWideProbe: 2 code points at 120 = 240px at the 26px reference, scaled to the
  // 248px cell is 2289, against a DOM line height of 1908 — so the WIDTH is what overflows the cell,
  // and the overflow ratio is 248/2289.
  assert.strictEqual(paint[5], `${248 * (248 / 2289)}px AtlasWideProbe, sans-serif`,
    'the size comes from the request family, and so does the painted family');
  assert.strictEqual(paint[3], (248 - 248 * (248 / 2289)) / 2, 'and the inset from the same ratio');
  // Stated as the falsifiable difference: measured in `Icons` instead, the width would be 191 and the
  // DOM height 1908 would decide the size, giving a visibly larger glyph.
  assert.notStrictEqual(248 * (248 / 2289), 248 * (248 / 1908));

  // The other way round, to pin the fallback rather than just the override: no `ff` on the request, and
  // the chart-level family is the wide one.
  const fallback = { icon: { t: 'ab' } };
  buildFontIconAtlas(fallback, 'AtlasWideProbe', false);
  const fallbackPaint = createdCanvases[createdCanvases.length - 1]._2d.calls
    .filter(call => call[0] === 'fillText').pop();
  assert.strictEqual(fallbackPaint[5], `${248 * (248 / 2289)}px AtlasWideProbe, sans-serif`,
    'an absent request family falls back to the chart family in the measurement too');
}

/* ------------------------------------------------- layer state */

const descriptorFor = (overrides = {}) => ({
  id: 'LAYER_1',
  useFramebuffer: 'shadow',
  drawFramebuffer: 'overview',
  fbAlpha: 0.5,
  useView: true,
  shadowType: 1,
  alwaysUpdate: false,
  isOverviewImage: false,
  numOfPrimitives: 0,
  primitives: [],
  overview: null,
  ...overrides,
});

{
  const state = createLayerState(descriptorFor());
  assert.strictEqual(state.id, 'LAYER_1');
  assert.strictEqual(state.rebuildBuffers, 0);
  assert.strictEqual(state.useAbsolutePosition, false);
  assert.deepStrictEqual(
    [state.framebuffer, state.renderbuffer, state.framebufferTexture], [null, null, null],
    'GPU objects are the core\'s to create, not the descriptor\'s to carry',
  );

  // THE SKIP STRIDES. Each is exactly one primitive's worth of data, and each is derived from a
  // different count — getting any of them wrong misaligns the buffer for every later primitive.
  state.triangleBuffers.skip();
  assert.strictEqual(state.triangleBuffers.positionIndex, 6 * shaders.TRIANGLE_POSITION_FLOATS);
  state.triangleBuffers.skipMany(3);
  assert.strictEqual(state.triangleBuffers.positionIndex,
    6 * shaders.TRIANGLE_POSITION_FLOATS * 4, 'skipMany is the only one text can use');
  state.lineBuffers.skip();
  assert.strictEqual(state.lineBuffers.elementDataIndex, 4 * shaders.LINE_VERTEX_FLOATS,
    'four vertices per line quad');
  state.arcBuffers.skip();
  assert.strictEqual(state.arcBuffers.positionIndex,
    6 * shaders.ARC_POSITION_FLOATS * ARC_SEGMENTS, 'six vertices for each of four segments');
  state.bezierBuffers.skip();
  assert.strictEqual(state.bezierBuffers.elementDataIndex,
    2 * shaders.BEZIER_VERTEX_FLOATS * (1 + BEZIER_SEGMENTS),
    'two vertices per sample point, one more point than segments');

  // The skips reach back through the closed-over layer state rather than their own group object, so a
  // reassigned buffer group is still advanced correctly. Asserted by swapping the group out.
  const original = state.triangleBuffers;
  state.triangleBuffers = { ...original, positionIndex: 0 };
  state.triangleBuffers.skip();
  assert.strictEqual(state.triangleBuffers.positionIndex, 6 * shaders.TRIANGLE_POSITION_FLOATS);
  assert.strictEqual(original.positionIndex, 6 * shaders.TRIANGLE_POSITION_FLOATS * 4,
    'and the old group is untouched');
}

{
  // copyLayerDescriptor keeps the typed arrays a layer already holds, which is the whole point of
  // calling it instead of createLayerState. The three framebuffer handles are CLEARED rather than
  // copied, because they are GPU objects sized from the drawing buffer.
  const state = createLayerState(descriptorFor());
  state.triangleBuffers.positionData = new Float32Array(8);
  const arrays = state.triangleBuffers.positionData;
  state.framebuffer = { kind: 'fb' };
  state.rebuildBuffers = 2;
  state.useAbsolutePosition = true;
  copyLayerDescriptor(state, descriptorFor({
    id: 'IGNORED', fbAlpha: 0.25, shadowType: -1, numOfPrimitives: 4,
  }));
  assert.strictEqual(state.triangleBuffers.positionData, arrays, 'the buffers survive');
  assert.strictEqual(state.id, 'LAYER_1', 'the id is NOT copied — it is the map key');
  assert.strictEqual(state.fbAlpha, 0.25);
  assert.strictEqual(state.shadowType, -1);
  assert.strictEqual(state.numOfPrimitives, 4);
  assert.strictEqual(state.framebuffer, null);
  assert.strictEqual(state.rebuildBuffers, 0, 'reset; the caller sets it straight afterwards');
  assert.strictEqual(state.useAbsolutePosition, false);
}

{
  // The eight packers are wired to the real implementations, and the mapping of the two easy-to-confuse
  // ones is the one the artifact's own dispatch dictates: font icons through packFontIconPrimitive,
  // glyph runs through packTextPrimitive.
  assert.deepStrictEqual(Object.keys(DEFAULT_PACKERS).sort(), [
    'createTextAtlas', 'packBezierPrimitive', 'packFontIconPrimitive', 'packImagePrimitive',
    'packLinePrimitive', 'packRectPrimitive', 'packTextPrimitive', 'packTrianglePrimitive',
  ]);
  assert.strictEqual(DEFAULT_PACKERS.packBezierPrimitive, packBezierPrimitive);
  assert.strictEqual(DEFAULT_PACKERS.packFontIconPrimitive, packFontIconPrimitive);
  assert.strictEqual(DEFAULT_PACKERS.packRectPrimitive, packRectanglePrimitive);
  assert.strictEqual(DEFAULT_PACKERS.packTextPrimitive, packTextPrimitive);
  assert.strictEqual(DEFAULT_PACKERS.createTextAtlas, buildTextAtlas);
  // The retained unported set exists so a caller can deliberately run without a packer and get a NAMED
  // error rather than a TypeError.
  assert.deepStrictEqual(Object.keys(UNPORTED_PACKERS).sort(), Object.keys(DEFAULT_PACKERS).sort());
  for (const [name, packer] of Object.entries(UNPORTED_PACKERS)) {
    assert.throws(() => packer(), new RegExp(`packer "${name}".*was not supplied`),
      `${name} names itself when missing`);
  }
}

/* ------------------------------------------- the texture updater */

const sceneFor = (overrides = {}) => ({
  canvas: makeCanvas(),
  layersToDraw: [],
  allLayers: new Map(),
  textAtlas: null,
  fontIconAtlas: null,
  imageAtlases: [],
  framebuffers: {},
  alpha: { background: 1, ghost: 1 },
  stringSplitter: graphemesDouble,
  ...overrides,
});

/** A renderer-core double: the updater reads exactly these two members. */
const coreDouble = (floatSupported = true) => {
  const cleared = [];
  return {
    cleared,
    isFloatingPointSupported: () => floatSupported,
    clearTextureAtlas(atlas) { cleared.push(atlas); },
  };
};

const optionsFor = (overrides = {}) => ({
  fontFamily: 'Arial',
  iconFontFamily: 'Icons',
  linkStyle: { transition: 0.5, glyphs: 'none' },
  zoom: { adaptiveStyling: false },
  _rendering: {
    disableFloatTexture: false, showTextAtlas: false, showFontIconAtlas: false,
    showImageAtlas: false,
  },
  ...overrides,
});

{
  const scene = sceneFor();
  const store = storeOf([imageEntry({ url: 'a.png', width: 64, height: 64 })],
    { u1: 0, v1: 0, u2: 1, v2: 1, cu1: 0, cv1: 0, cu2: 1, cv2: 1, textureBank: 0 });
  const updater = createTextureUpdater(scene, createGlyphResolver(graphemesDouble, emojiStoreOf()),
    store);
  assert.deepStrictEqual(Object.keys(updater).sort(), ['generate', 'updateImageTextures']);

  const core = coreDouble();
  const previousAtlases = scene.imageAtlases;
  updater.updateImageTextures(core, false);
  assert.deepStrictEqual(core.cleared, [previousAtlases],
    'the old atlas textures are released before the new ones are packed');
  assert.strictEqual(scene.imageAtlases.length, 3, 'and the scene gets a full set of image banks -- units 4, 5, 6');
  // FINDING recorded in src/, pinned here: the second argument is a `showDebugCanvases` flag, but the
  // renderer facade calls this as `updateImageTextures(core, changedImageIds)` — an ARRAY, which is
  // always truthy and so attaches every bank's canvas to the document. Asserted as passed straight
  // through, which is what makes the mismatch observable.
  const before = createdCanvases.length;
  updater.updateImageTextures(core, ['n1', 'n2']);
  assert.ok(createdCanvases.length > before,
    'an array reaches packImageAtlas as a truthy debug flag');
}

{
  // A full generate() pass over one layer: counting, resizing and packing, then the three atlas
  // refreshes. The return value is the rebuild level actually used, escalated to 2 when an atlas came
  // up short.
  const scene = sceneFor();
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const store = storeOf([], { u1: 0, v1: 0, u2: 1, v2: 1, cu1: 0, cv1: 0, cu2: 1, cv2: 1 });
  const updater = createTextureUpdater(scene, resolver, store);
  const core = coreDouble();
  const primitives = [
    {
      type: 'circle', isFilled: true, borderWidth: 0, x: 10, y: 10, r: 5,
      webglFillColour: [1, 2, 3, 255], anchorIndex: -1,
      itemPrimitives: { dirty: 1, isHitTested: true, positionIndex: [0] },
    },
    {
      type: 'line', x1: 0, y1: 0, x2: 10, y2: 10, width: 1, flowVelocity: 0,
      webglColour: [4, 5, 6, 255], lineStyle: 'dashed',
      itemPrimitives: { dirty: 1, isHitTested: true, positionIndex: [0] },
    },
  ];
  const descriptors = [descriptorFor({ id: 'LAYER_A', primitives, numOfPrimitives: 2 })];
  const level = updater.generate(descriptors, 2, optionsFor(), core);
  // The text atlas is missing on the first frame and the font family is new, so the walk escalates and
  // restarts — which is why 2 comes back rather than the level asked for being echoed blindly.
  assert.strictEqual(level, 2);
  assert.strictEqual(scene.layersToDraw.length, 1, 'the layer list was rebuilt from scratch');
  const layerState = scene.allLayers.get('LAYER_A');
  assert.ok(layerState, 'and the layer state is cached by id');
  assert.strictEqual(layerState.rebuildBuffers, 2);
  // Counting: one filled circle is two triangles, one line is one line quad.
  assert.strictEqual(layerState.triangleBuffers.numOfTriangles, 2);
  assert.strictEqual(layerState.lineBuffers.numOfLines, 1);
  // Resizing sized the arrays from those counts, and packing filled them.
  assert.strictEqual(layerState.triangleBuffers.positionData.length,
    2 * 3 * shaders.TRIANGLE_POSITION_FLOATS);
  assert.strictEqual(layerState.triangleBuffers.positionIndex,
    layerState.triangleBuffers.positionData.length, 'every triangle slot was written');
  assert.strictEqual(layerState.lineBuffers.elementDataIndex, 4 * shaders.LINE_VERTEX_FLOATS);
  assert.deepStrictEqual([...layerState.triangleBuffers.colourData.slice(0, 4)], [1, 2, 3, 255]);
  // Both atlases exist afterwards, including the font-icon placeholder that no icon asked for.
  assert.ok(scene.textAtlas && scene.textAtlas.atlases.length === 3);
  assert.ok(scene.fontIconAtlas, 'the placeholder icon atlas is built unconditionally on frame one');
  // Float textures are supported here, so a full rebuild still uses absolute positions (level !== 0),
  // matching the first of the two independent reasons in src/.
  assert.strictEqual(layerState.useAbsolutePosition, false,
    'with float textures the layer stays view-relative');

  // A second pass at level 0 reuses the state and does not rebuild the layer list.
  const secondLevel = updater.generate(descriptors, 0, optionsFor(), core);
  assert.strictEqual(secondLevel, 0, 'nothing came up short, so no escalation');
  assert.strictEqual(scene.allLayers.get('LAYER_A'), layerState, 'the same state object is reused');
  assert.strictEqual(scene.layersToDraw.length, 1, 'and the draw list is untouched');
}

{
  // Without float textures, any layer being rewritten must hold absolute positions, because the
  // per-item view offset cannot be uploaded.
  const scene = sceneFor();
  const updater = createTextureUpdater(scene, createGlyphResolver(graphemesDouble, emojiStoreOf()),
    storeOf([], {}));
  const core = coreDouble(false);
  updater.generate([descriptorFor({ id: 'LAYER_B' })], 2, optionsFor(), core);
  assert.strictEqual(scene.allLayers.get('LAYER_B').useAbsolutePosition, true);

  // And a layer whose id contains "LINK" is absolute whenever glyphs run along links, whatever the
  // float-texture answer — the substring test is the artifact's, transcribed as found.
  const alongScene = sceneFor();
  const alongUpdater = createTextureUpdater(alongScene,
    createGlyphResolver(graphemesDouble, emojiStoreOf()), storeOf([], {}));
  alongUpdater.generate([descriptorFor({ id: 'LINK_GLYPHS' })], 0,
    optionsFor({ linkStyle: { transition: 0.5, glyphs: 'along' } }), coreDouble(true));
  assert.strictEqual(alongScene.allLayers.get('LINK_GLYPHS').useAbsolutePosition, true);
}

{
  // A text primitive registers its family and discovers the atlas shortfall through the glyph resolver,
  // which is what escalates an incremental frame to a full rebuild.
  const scene = sceneFor();
  const resolver = createGlyphResolver(graphemesDouble, emojiStoreOf());
  const updater = createTextureUpdater(scene, resolver, storeOf([], {}));
  const core = coreDouble(true);
  const text = {
    type: 'text', text: 'ab', fontFamily: 'Georgia', fontSize: 14, paddingFactor: 0,
    wmargin: 0, yOffset: 0, x1: 0, y1: 0, x2: 20, y2: 14, anchorIndex: -1, back: false,
    itemPrimitives: { dirty: 1, isHitTested: true, positionIndex: [0] },
  };
  updater.generate([descriptorFor({ id: 'TEXT_LAYER', primitives: [text], numOfPrimitives: 1 })],
    2, optionsFor(), core);
  assert.ok(scene.textAtlas.glyphInfo.Georgia, 'the primitive\'s own family was packed');
  assert.ok(scene.textAtlas.glyphInfo.Arial, 'alongside the options\' family');
  const layerState = scene.allLayers.get('TEXT_LAYER');
  // Two glyphs, two triangles each.
  assert.strictEqual(layerState.triangleBuffers.numOfTriangles, 4);
  assert.strictEqual(layerState.triangleBuffers.positionIndex,
    2 * 6 * shaders.TRIANGLE_POSITION_FLOATS, 'one quad per glyph, written');

  // A font icon registers a request and flags the icon atlas, so the icon appears in the built atlas.
  const iconScene = sceneFor();
  const iconUpdater = createTextureUpdater(iconScene,
    createGlyphResolver(graphemesDouble, emojiStoreOf()), storeOf([], {}));
  const icon = {
    type: 'text', text: '\uF001', isFontIcon: true, fontFamily: 'Icons',
    x1: 0, y1: 0, x2: 10, y2: 10, anchorIndex: -1, webglFontColour: [1, 1, 1, 255],
    itemPrimitives: { dirty: 1, isHitTested: true, positionIndex: [0] },
  };
  iconUpdater.generate([descriptorFor({ id: 'ICON_LAYER', primitives: [icon], numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true));
  assert.strictEqual(iconScene.fontIconAtlas.img.width, 512,
    'the requested icon forced a real atlas rather than the 1x1 placeholder');
  assert.strictEqual(iconScene.allLayers.get('ICON_LAYER').triangleBuffers.numOfTriangles, 2);
}

{
  // The packer override is the documented test seam, and it is what proves the dispatch table is read
  // per call rather than captured at module load.
  const scene = sceneFor();
  const calls = [];
  const updater = createTextureUpdater(scene, createGlyphResolver(graphemesDouble, emojiStoreOf()),
    storeOf([], {}), {
      packLinePrimitive: (...args) => calls.push(['line', args.length]),
      packRectPrimitive: (...args) => calls.push(['rect', args.length]),
    });
  const primitives = [
    {
      type: 'line', x1: 0, y1: 0, x2: 1, y2: 1, width: 1,
      itemPrimitives: { dirty: 1, positionIndex: [0] },
    },
    {
      type: 'rectangle', isFilled: true, x1: 0, y1: 0, x2: 1, y2: 1,
      itemPrimitives: { dirty: 1, positionIndex: [0] },
    },
  ];
  updater.generate([descriptorFor({ id: 'OVERRIDDEN', primitives, numOfPrimitives: 2 })],
    2, optionsFor(), coreDouble(true));
  assert.deepStrictEqual(calls, [['line', 6], ['rect', 6]],
    'both overrides ran, each with the common six-argument shape');
}
/* ------------------------ counting, sizing and the exact buffer lengths */

/**
 * A `createTextureUpdater` whose eight injectable packers are recorders and whose text atlas is a stub.
 *
 * Written because the blocks above only ever fed the updater circles, lines and text, so five of the
 * eight primitive cases in `countPrimitives` never ran and three of the four `resize*Buffers`
 * functions only ever ran with a count of zero — a zero count makes every stride and every
 * vertices-per-primitive factor multiply out to the same 0. Recording packers let a layer hold arcs,
 * beziers, arrowheads, images and rectangles without any of them needing to be valid geometry, which
 * is what makes the counters and the array LENGTHS observable on their own.
 */
const PACKER_NAMES = [
  'packBezierPrimitive', 'packImagePrimitive', 'packFontIconPrimitive', 'packLinePrimitive',
  'packRectPrimitive', 'packTextPrimitive', 'packTrianglePrimitive',
];

function stubTextAtlas(index, glyphs) {
  const lookups = [];
  return {
    atlases: [{ bank: index }],
    fontSize: 20 + index,
    lookups,
    getGlyphInfoForFont(name) { lookups.push(name); return glyphs; },
  };
}

function recordingUpdater(config = {}) {
  const calls = [];
  const atlasBuilds = [];
  const packers = {};
  for (const name of PACKER_NAMES) {
    packers[name] = (...args) => { calls.push([name, args]); };
  }
  // Every glyph the fixtures below draw is present, so a text primitive does not escalate the frame
  // through the missing-glyph path unless a test asks it to.
  const glyphs = {};
  for (const character of ['a', 'b', 'c', 'x', 'y']) {
    glyphs[character] = { text: character, u1: 0, v1: 0, u2: 1, v2: 1, width: 4, height: 6 };
    glyphs[character + 'B'] = { text: character, bold: true, u1: 0, v1: 0, u2: 1, v2: 1 };
  }
  packers.createTextAtlas = (families, resolver, show) => {
    atlasBuilds.push({ families: { ...families }, show, resolver });
    return stubTextAtlas(atlasBuilds.length, glyphs);
  };
  const scene = sceneFor(config.scene);
  const resolver = config.resolver || createGlyphResolver(graphemesDouble, emojiStoreOf());
  const updater = createTextureUpdater(scene, resolver, config.store || storeOf([], {}), packers);
  return { scene, updater, calls, atlasBuilds, packers, glyphs };
}

/** Any old item bag; `dirty` is high enough that no fixture depends on the decrement running out. */
const itemBag = (extra = {}) => ({
  itemPrimitives: { dirty: 9, isHitTested: true, positionIndex: [0], ...extra },
});

{
  // ONE layer holding every primitive shape `countPrimitives` distinguishes, so the six counters and
  // then all four buffer groups' array lengths come out of a single pass. The mix is deliberately
  // asymmetric — 2 lines but 1 line arrowhead, 1 bezier but 1 bezier arrowhead, 1 arc triangle — so no
  // two counters share a value and a counter written to the wrong group is visible.
  const { scene, updater, calls } = recordingUpdater();
  const core = coreDouble(true);
  const primitives = [
    { type: 'line', ...itemBag() },
    { type: 'line', ...itemBag() },
    { type: 'bezier', bezier: { x1: 0 }, ...itemBag() },
    // No `bezier` field: counted by nothing, but still dispatched to the packer.
    { type: 'bezier', ...itemBag() },
    { type: 'triangle', arrowhead: LinkShape.Line, ...itemBag() },
    { type: 'triangle', arrowhead: LinkShape.Bezier, ...itemBag() },
    { type: 'triangle', arrowhead: LinkShape.Arc, ...itemBag() },
    { type: 'triangle', arrowhead: 0, isFilled: true, borderWidth: 2, ...itemBag() },
    { type: 'triangle', arrowhead: 0, isFilled: false, borderWidth: 0, ...itemBag() },
    { type: 'rectangle', isFilled: true, borderWidth: 3, borderColour: [1, 2, 3, 4], ...itemBag() },
    // Border WIDTH without a border COLOUR contributes nothing: the two are ANDed.
    { type: 'rectangle', isFilled: false, borderWidth: 3, ...itemBag() },
    { type: 'image', ...itemBag() },
    { type: 'arc', isDonut: true, ...itemBag() },
  ];
  const descriptors = [descriptorFor({ id: 'MIX', primitives, numOfPrimitives: primitives.length })];
  updater.generate(descriptors, 2, optionsFor(), core);
  const layer = scene.allLayers.get('MIX');

  // THE SIX COUNTERS, exactly. An arc-shaped arrowhead lands on `arcBuffers.numOfTriangles` rather
  // than on an arrowhead counter of its own, which is why arcs have no arrowhead field.
  assert.strictEqual(layer.lineBuffers.numOfLines, 2);
  assert.strictEqual(layer.lineBuffers.numOfArrowheads, 1);
  assert.strictEqual(layer.bezierBuffers.numOfBeziers, 1, 'the bezier with no curve is not counted');
  assert.strictEqual(layer.bezierBuffers.numOfArrowheads, 1);
  assert.strictEqual(layer.arcBuffers.numOfTriangles, 1, 'the arc arrowhead, and nothing else');
  // 2 for the donut arc, 2 for the image, 1 + 1 for the filled bordered triangle, 2 + 2 for the
  // filled bordered rectangle. The unfilled rectangle's border has no colour, so it adds nothing.
  assert.strictEqual(layer.triangleBuffers.numOfTriangles, 10);

  // THE LINE ARRAYS. Four vertices per line, three per arrowhead, in the interleaved float array; the
  // index array is six per line (two triangles) plus three per arrowhead.
  assert.strictEqual(layer.lineBuffers.elementData.length, 2 * 10 * 4 + 1 * 10 * 3);
  assert.strictEqual(layer.lineBuffers.elementData.length, 110);
  assert.strictEqual(layer.lineBuffers.elementIndex.length, 6 * 2 + 3 * 1);
  assert.strictEqual(layer.lineBuffers.elementIndex.constructor, Uint32Array);
  // `elementIntegerData` is a VIEW over the float array's own buffer, not a second allocation.
  assert.strictEqual(layer.lineBuffers.elementIntegerData.buffer,
    layer.lineBuffers.elementData.buffer);
  assert.strictEqual(layer.lineBuffers.elementIntegerData.byteOffset, 0);
  assert.strictEqual(layer.lineBuffers.elementIntegerData.length, 110 * 4);

  // THE BEZIER ARRAYS. Six vertices per segment for the vertex count, but two records per sample
  // POINT — one more point than there are segments — for the data array.
  assert.strictEqual(layer.bezierBuffers.totalnumOfVertices, 1 * BEZIER_SEGMENTS * 6);
  assert.strictEqual(layer.bezierBuffers.totalnumOfVertices, 300);
  assert.strictEqual(layer.bezierBuffers.elementData.length,
    1 * (BEZIER_SEGMENTS + 1) * 2 * 14 + 1 * 14 * 3);
  assert.strictEqual(layer.bezierBuffers.elementData.length, 1470);
  assert.strictEqual(layer.bezierBuffers.elementIndex.length, 300 + 3 * 1);
  assert.strictEqual(layer.bezierBuffers.elementIntegerData.buffer,
    layer.bezierBuffers.elementData.buffer);

  // THE ARC ARRAYS. Three vertices per triangle, then a different stride per attribute group — 6, 8,
  // 4 and 3 floats/bytes — which is what makes one group sized with another's stride visible.
  assert.strictEqual(layer.arcBuffers.totalnumOfVertices, 3);
  assert.strictEqual(layer.arcBuffers.positionData.length, 3 * 6);
  assert.strictEqual(layer.arcBuffers.colourData.length, 3 * 8);
  assert.strictEqual(layer.arcBuffers.shadowData.length, 3 * 4);
  assert.strictEqual(layer.arcBuffers.coreData.length, 3 * 3);
  assert.strictEqual(layer.arcBuffers.positionData.constructor, Float32Array);
  assert.strictEqual(layer.arcBuffers.colourData.constructor, Uint8Array);
  assert.strictEqual(layer.arcBuffers.shadowData.constructor, Uint8Array,
    'shadows are bytes, not floats');
  assert.strictEqual(layer.arcBuffers.coreData.constructor, Float32Array);

  // THE TRIANGLE ARRAYS. Three vertices per triangle; position 4 floats, texture 14 floats, and the
  // two byte groups 4 each.
  assert.strictEqual(layer.triangleBuffers.totalnumOfVertices, 30);
  assert.strictEqual(layer.triangleBuffers.positionData.length, 30 * 4);
  assert.strictEqual(layer.triangleBuffers.textureData.length, 30 * 14);
  assert.strictEqual(layer.triangleBuffers.colourData.length, 30 * 4);
  assert.strictEqual(layer.triangleBuffers.shadowData.length, 30 * 4);
  assert.strictEqual(layer.triangleBuffers.textureData.constructor, Float32Array);
  assert.strictEqual(layer.triangleBuffers.colourData.constructor, Uint8Array);

  // EVERY primitive was dispatched EXACTLY ONCE. The counting pass runs before the atlases are
  // refreshed, so a frame that discovers a shortfall counts, skips packing, and packs on the restart —
  // if the pre-restart pass packed too, `shouldRebuildItem` would decrement each item's dirty counter
  // twice and every cursor would be advanced twice.
  const dispatched = calls.map(([name]) => name).sort();
  assert.deepStrictEqual(dispatched, [
    'packBezierPrimitive', 'packBezierPrimitive', 'packImagePrimitive', 'packLinePrimitive',
    'packLinePrimitive', 'packRectPrimitive', 'packRectPrimitive', 'packTrianglePrimitive',
    'packTrianglePrimitive', 'packTrianglePrimitive', 'packTrianglePrimitive',
    'packTrianglePrimitive',
  ], 'twelve dispatches for twelve non-arc primitives, none of them twice');
  assert.strictEqual(primitives[0].itemPrimitives.dirty, 8, 'and one dirty decrement each');

  // The image packer is the only one that is WRAPPED, to close over the image store, so it arrives
  // with a seventh argument the common shape does not carry.
  const [, imageArgs] = calls.find(([name]) => name === 'packImagePrimitive');
  assert.strictEqual(imageArgs.length, 7, 'the image packer is handed the store as a 7th argument');
  assert.strictEqual(imageArgs[6], scene.imageAtlases === undefined ? undefined : imageArgs[6]);
  assert.strictEqual(typeof imageArgs[6].forEach, 'function', 'and that argument is the store');
  assert.strictEqual(imageArgs[4], false, 'force, then rebuildLevel — not the other way round');
  assert.strictEqual(imageArgs[5], 2);

  // A SECOND full pass must reproduce the counters exactly, which is what `resetPrimitiveCounts` is
  // for: without it every counter accumulates frame on frame and the arrays grow without bound.
  updater.generate(descriptors, 2, optionsFor(), core);
  const again = scene.allLayers.get('MIX');
  assert.strictEqual(again, layer, 'the same state object');
  assert.deepStrictEqual([
    again.lineBuffers.numOfLines, again.lineBuffers.numOfArrowheads,
    again.bezierBuffers.numOfBeziers, again.bezierBuffers.numOfArrowheads,
    again.arcBuffers.numOfTriangles, again.triangleBuffers.numOfTriangles,
  ], [2, 1, 1, 1, 1, 10], 'every counter was zeroed before the second count');
  assert.strictEqual(again.lineBuffers.elementData.length, 110, 'so no array grew');
  assert.strictEqual(again.arcBuffers.coreData.length, 9);
}

{
  // A NON-DONUT arc is the one primitive that reaches the arc buffers in bulk: two triangles for each
  // of the four segments. It also has to survive the real `packArcPrimitive`, which is why this is a
  // separate layer with real arc geometry rather than another entry in the mix above.
  const { scene, updater } = recordingUpdater();
  const arc = {
    type: 'arc',
    isDonut: false,
    x: 40,
    y: 25,
    r: 12,
    startAngle: 0,
    endAngle: 1,
    lineWidth: 3,
    webglColour: [9, 8, 7, 255],
    anchorIndex: -1,
    ...itemBag(),
  };
  updater.generate([descriptorFor({ id: 'ARCS', primitives: [arc], numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true));
  const layer = scene.allLayers.get('ARCS');
  assert.strictEqual(layer.arcBuffers.numOfTriangles, 2 * 4,
    'two triangles per segment, four segments');
  assert.strictEqual(layer.triangleBuffers.numOfTriangles, 0,
    'a plain arc does NOT go to the triangle buffers; only a donut does');
  assert.strictEqual(layer.arcBuffers.totalnumOfVertices, 24);
  assert.strictEqual(layer.arcBuffers.positionData.length, 24 * 6);
  assert.strictEqual(layer.arcBuffers.colourData.length, 24 * 8);
  assert.strictEqual(layer.arcBuffers.coreData.length, 24 * 3);
  // And it was packed by the ARC packer, which fills the arc buffers, not by `packCircle`, which fills
  // the triangle ones. Asserted by where the cursors ended up.
  assert.strictEqual(layer.arcBuffers.positionIndex, 24 * 6, 'every arc position slot was written');
  assert.strictEqual(layer.triangleBuffers.positionIndex, 0,
    'and nothing was written to the triangle buffers');
}

{
  // `markResizeIfChanged` is STICKY: the flag survives one array's check so a resize discovered by the
  // first array is not cancelled by a second array that happens to be unchanged. The two fixtures
  // below are chosen so exactly one of the line group's two lengths moves.
  //
  // `needsResize` is cleared by hand between passes because in production only the shader clears it,
  // after uploading with `bufferData` rather than `bufferSubData` — without that, every pass after the
  // first reallocates unconditionally and none of this is observable.
  const { scene, updater } = recordingUpdater();
  const core = coreDouble(true);
  //
  // Every fixture carries one arc arrowhead and one filled triangle as well, so the arc and triangle
  // groups have a NON-ZERO vertex count throughout. With a count of zero every stride multiplies out to
  // the same 0 and a length check written against the wrong array, or against another group's stride,
  // agrees with the right one.
  const layerWith = (lines, arrows) => {
    const primitives = [
      { type: 'triangle', arrowhead: LinkShape.Arc, ...itemBag() },
      { type: 'triangle', arrowhead: 0, isFilled: true, borderWidth: 1, ...itemBag() },
      { type: 'bezier', bezier: { x1: 0 }, ...itemBag() },
    ];
    for (let index = 0; index < lines; index++) primitives.push({ type: 'line', ...itemBag() });
    for (let index = 0; index < arrows; index++) {
      primitives.push({ type: 'triangle', arrowhead: LinkShape.Line, ...itemBag() });
    }
    return [descriptorFor({ id: 'STICKY', primitives, numOfPrimitives: primitives.length })];
  };

  // 2 lines + 1 arrowhead: data 2*40 + 1*30 = 110, index 6*2 + 3*1 = 15.
  updater.generate(layerWith(2, 1), 2, optionsFor(), core);
  const layer = scene.allLayers.get('STICKY');
  assert.deepStrictEqual(
    [layer.lineBuffers.elementData.length, layer.lineBuffers.elementIndex.length], [110, 15],
  );
  layer.lineBuffers.needsResize = false;

  // 1 line + 3 arrowheads: data 1*40 + 3*30 = 130 — CHANGED — index 6*1 + 3*3 = 15, unchanged. The
  // second `markResizeIfChanged` must not overwrite the first one's verdict.
  updater.generate(layerWith(1, 3), 2, optionsFor(), core);
  assert.strictEqual(layer.lineBuffers.elementIndex.length, 15, 'the index length did not move');
  assert.strictEqual(layer.lineBuffers.elementData.length, 130,
    'but the data array grew, so the unchanged index length must not have cleared needsResize');
  assert.strictEqual(layer.lineBuffers.needsResize, true);
  layer.lineBuffers.needsResize = false;

  // The mirror image: 3 lines + 0 arrowheads is data 120, index 18; 0 lines + 4 arrowheads is data 120
  // — unchanged — index 12. So the INDEX array's own check has to be there.
  updater.generate(layerWith(3, 0), 2, optionsFor(), core);
  assert.deepStrictEqual(
    [layer.lineBuffers.elementData.length, layer.lineBuffers.elementIndex.length], [120, 18],
  );
  layer.lineBuffers.needsResize = false;
  updater.generate(layerWith(0, 4), 2, optionsFor(), core);
  assert.strictEqual(layer.lineBuffers.elementData.length, 120, 'the data length did not move');
  assert.strictEqual(layer.lineBuffers.elementIndex.length, 12,
    'but the index array shrank, which only its own length check can notice');
  layer.lineBuffers.needsResize = false;

  // An UNCHANGED pass reallocates nothing at all: same array objects, in every group. This is what a
  // length check written against the wrong array — one whose stride differs from the length it is
  // compared with — gets wrong, because it then never matches and reallocates every frame.
  const held = {
    lineData: layer.lineBuffers.elementData,
    lineIndex: layer.lineBuffers.elementIndex,
    arcPositions: layer.arcBuffers.positionData,
    arcColours: layer.arcBuffers.colourData,
    triPositions: layer.triangleBuffers.positionData,
    triTextures: layer.triangleBuffers.textureData,
    bezData: layer.bezierBuffers.elementData,
  };
  layer.arcBuffers.needsResize = false;
  layer.triangleBuffers.needsResize = false;
  layer.bezierBuffers.needsResize = false;
  updater.generate(layerWith(0, 4), 2, optionsFor(), core);
  assert.strictEqual(layer.lineBuffers.elementData, held.lineData);
  assert.strictEqual(layer.lineBuffers.elementIndex, held.lineIndex);
  assert.strictEqual(layer.arcBuffers.positionData, held.arcPositions,
    'the arc group checks its POSITION length, whose stride is the one it is compared against');
  assert.strictEqual(layer.arcBuffers.colourData, held.arcColours);
  assert.strictEqual(layer.triangleBuffers.positionData, held.triPositions,
    'and the triangle group likewise');
  assert.strictEqual(layer.triangleBuffers.textureData, held.triTextures);
  assert.strictEqual(layer.bezierBuffers.elementData, held.bezData);
  assert.strictEqual(layer.arcBuffers.needsResize, false, 'nothing latched');
  assert.strictEqual(layer.triangleBuffers.needsResize, false);
  // And those groups really do hold something, so the agreement above is not zero equalling zero.
  assert.strictEqual(layer.arcBuffers.positionData.length, 3 * 6);
  assert.strictEqual(layer.arcBuffers.colourData.length, 3 * 8);
  assert.strictEqual(layer.triangleBuffers.positionData.length, 2 * 3 * 4);
  assert.strictEqual(layer.triangleBuffers.textureData.length, 2 * 3 * 14);
  assert.strictEqual(layer.bezierBuffers.elementData.length, 1 * (BEZIER_SEGMENTS + 1) * 2 * 14);

  // A GROWN length reallocates, so the equality test is not a one-sided "shrunk only" test.
  layer.lineBuffers.needsResize = false;
  updater.generate(layerWith(6, 0), 2, optionsFor(), core);
  assert.strictEqual(layer.lineBuffers.elementData.length, 240, 'growth is noticed too');
  assert.notStrictEqual(layer.lineBuffers.elementData, held.lineData);

  // EVERY write cursor is rewound by its resize, whether or not anything was reallocated. Poisoned by
  // hand first, because the recording packers never advance them.
  layer.lineBuffers.needsResize = false;
  Object.assign(layer.lineBuffers, {
    elementDataIndex: 77, elementIndexIndex: 78, elementMappingIndex: 79,
    elementIntegerDataIndex: 80,
  });
  Object.assign(layer.arcBuffers, {
    positionIndex: 71, colourIndex: 72, shadowIndex: 73, coreIndex: 74,
  });
  Object.assign(layer.triangleBuffers, {
    positionIndex: 61, colourIndex: 62, textureIndex: 63, shadowIndex: 64,
  });
  Object.assign(layer.bezierBuffers, {
    elementDataIndex: 51, elementIndexIndex: 52, elementMappingIndex: 53,
    elementIntegerDataIndex: 54,
  });
  updater.generate(layerWith(6, 0), 2, optionsFor(), core);
  assert.deepStrictEqual([
    layer.lineBuffers.elementDataIndex, layer.lineBuffers.elementIndexIndex,
    layer.lineBuffers.elementMappingIndex, layer.lineBuffers.elementIntegerDataIndex,
  ], [0, 0, 0, 0], 'the line cursors');
  assert.deepStrictEqual([
    layer.arcBuffers.positionIndex, layer.arcBuffers.colourIndex,
    layer.arcBuffers.shadowIndex, layer.arcBuffers.coreIndex,
  ], [0, 0, 0, 0], 'the arc cursors, including the core one');
  assert.deepStrictEqual([
    layer.triangleBuffers.positionIndex, layer.triangleBuffers.colourIndex,
    layer.triangleBuffers.textureIndex, layer.triangleBuffers.shadowIndex,
  ], [0, 0, 0, 0], 'the triangle cursors, including the texture one');
  assert.deepStrictEqual([
    layer.bezierBuffers.elementDataIndex, layer.bezierBuffers.elementIndexIndex,
    layer.bezierBuffers.elementMappingIndex, layer.bezierBuffers.elementIntegerDataIndex,
  ], [0, 0, 0, 0], 'the bezier cursors');
}

{
  // TEXT counting resolves content to get a count, and the count is the BIDI result's length, not the
  // grapheme count. The two differ whenever the string carries explicit embedding controls, which the
  // bidi algorithm removes: 'a<LRE>b<PDF>c' is five graphemes and three visual characters.
  const { scene, updater } = recordingUpdater();
  const text = {
    type: 'text', text: 'a\u202Ab\u202Cc', fontFamily: 'Georgia', back: true, ...itemBag(),
  };
  updater.generate([descriptorFor({ id: 'BIDI', primitives: [text], numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true));
  const layer = scene.allLayers.get('BIDI');
  // Two triangles per visual character, plus two for the background plate.
  assert.strictEqual(layer.triangleBuffers.numOfTriangles, 2 * 3 + 2);
  assert.strictEqual(layer.triangleBuffers.totalnumOfVertices, 24);

  // Without the plate, six. `back` is a separate quad, not part of the per-character run.
  const plain = recordingUpdater();
  plain.updater.generate([descriptorFor({
    id: 'BIDI2',
    primitives: [{ type: 'text', text: 'a\u202Ab\u202Cc', back: false, ...itemBag() }],
    numOfPrimitives: 1,
  })], 2, optionsFor(), coreDouble(true));
  assert.strictEqual(plain.scene.allLayers.get('BIDI2').triangleBuffers.numOfTriangles, 6);
}

{
  // The nine arguments `packTextPrimitive` receives, and the seven the glyph resolver receives. Every
  // one of them is a plumbing decision the blocks above could not see, because they only ever asserted
  // the RESULT of packing rather than what was handed to the packer.
  const resolverCalls = [];
  const glyphs = { a: { text: 'a' }, b: { text: 'b' } };
  const resolver = {
    getNonEmojiGlyphs: () => ['a', 'b'],
    getGlyphsFromText(...args) { resolverCalls.push(args); return [glyphs.a, glyphs.b]; },
  };
  const harness = recordingUpdater({ resolver });
  const text = {
    type: 'text', text: 'ab', fontFamily: 'Georgia', isBold: true, back: false, ...itemBag(),
  };
  harness.updater.generate([descriptorFor({ id: 'PLUMB', primitives: [text], numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true));

  assert.strictEqual(resolverCalls.length, 1, 'resolved once, on the packing pass');
  const [resolved] = resolverCalls;
  assert.strictEqual(resolved.length, 7);
  assert.strictEqual(resolved[0], 'ab', 'the primitive\'s text');
  assert.strictEqual(resolved[1], 'Georgia', 'the primitive\'s OWN family first');
  assert.strictEqual(resolved[2], 'Arial', 'then the options\' family as the fallback');
  assert.strictEqual(resolved[3], true, 'the primitive\'s bold flag, not a constant');
  assert.deepStrictEqual(resolved[4], { textAtlas: false, fontIcons: false, imageAtlas: false },
    'the SHARED rebuild flags — this is how a missing glyph escalates the frame');
  assert.strictEqual(resolved[5], false,
    'the container\'s reading direction, read once per full rebuild and passed through unaltered');
  assert.strictEqual(resolved[6], harness.scene.textAtlas, 'and the live atlas');

  const [, textArgs] = harness.calls.find(([name]) => name === 'packTextPrimitive');
  assert.strictEqual(textArgs.length, 8);
  assert.strictEqual(textArgs[1], harness.scene.allLayers.get('PLUMB'));
  assert.strictEqual(textArgs[2], text);
  assert.strictEqual(textArgs[4], false, 'force');
  assert.strictEqual(textArgs[5], 2, 'rebuild level');
  assert.deepStrictEqual(textArgs[6], [glyphs.a, glyphs.b], 'the resolved glyph run');
  assert.strictEqual(textArgs[7], harness.scene.textAtlas.fontSize,
    'and the atlas FONT SIZE, which is a distinct field from the atlas size');
  assert.strictEqual(textArgs[7], 21, 'a real number, not undefined');

  // A font ICON goes to the other packer, and it is handed the accumulating request bag itself — the
  // same object `countPrimitives` registered the request in, not a copy.
  const iconHarness = recordingUpdater();
  const icon = {
    type: 'text', text: '\uF002', isFontIcon: true, fontFamily: 'Icons', ...itemBag(),
  };
  iconHarness.updater.generate(
    [descriptorFor({ id: 'ICONPLUMB', primitives: [icon], numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true),
  );
  const iconCall = iconHarness.calls.find(([name]) => name === 'packFontIconPrimitive');
  assert.ok(iconCall, 'an icon does NOT go through the glyph-run packer');
  assert.ok(!iconHarness.calls.some(([name]) => name === 'packTextPrimitive'));
  const requests = iconCall[1][6];
  assert.deepStrictEqual(Object.keys(requests), ['\uF002Icons'],
    'keyed by text PLUS family, so one glyph in two families is packed twice');
  // Checked field by field rather than as a whole object, because `buildFontIconAtlas` has since
  // written its uv rectangle onto the same record.
  assert.strictEqual(requests['\uF002Icons'].t, '\uF002', 'the text goes in `t`');
  assert.strictEqual(requests['\uF002Icons'].ff, 'Icons', 'and the family in `ff`');
}

{
  // Text is only repacked on a full rebuild, on an always-update layer, or when the layer holds
  // absolute positions — the third of those three is the one no block above reached, because it needs
  // an incremental frame on a layer that is absolute for the glyphs-along-links reason.
  const harness = recordingUpdater();
  const primitives = [{ type: 'text', text: 'ab', back: false, ...itemBag() }];
  harness.updater.generate(
    [descriptorFor({ id: 'LINK_TEXT', primitives, numOfPrimitives: 1 })],
    2, optionsFor({ linkStyle: { glyphs: 'along' } }), coreDouble(true),
  );
  const packedOnFull = harness.calls.filter(([name]) => name === 'packTextPrimitive').length;
  assert.strictEqual(packedOnFull, 1);
  // Level 0, alwaysUpdate false. The only thing that can reach the packer is useAbsolutePosition.
  harness.updater.generate(
    [descriptorFor({ id: 'LINK_TEXT', primitives, numOfPrimitives: 1 })],
    0, optionsFor({ linkStyle: { glyphs: 'along' } }), coreDouble(true),
  );
  assert.strictEqual(harness.scene.allLayers.get('LINK_TEXT').useAbsolutePosition, true);
  assert.strictEqual(harness.calls.filter(([name]) => name === 'packTextPrimitive').length, 2,
    'an absolute layer repacks its text on an incremental frame');

  // And a layer that is NOT absolute does not, at level 0.
  const quiet = recordingUpdater();
  quiet.updater.generate([descriptorFor({ id: 'PLAIN', primitives, numOfPrimitives: 1 })],
    2, optionsFor(), coreDouble(true));
  const after = quiet.calls.length;
  quiet.updater.generate([descriptorFor({ id: 'PLAIN', primitives, numOfPrimitives: 1 })],
    0, optionsFor(), coreDouble(true));
  assert.strictEqual(quiet.calls.length, after, 'an incremental frame packs nothing on a plain layer');
}

{
  // The per-item alpha. The scene's two alphas are DISTINCT and neither is 1, because with both at 1 —
  // as every fixture above had them — a background/ghost mix-up, a `*=` turned into `=`, and dropping
  // either multiplication are all invisible.
  const harness = recordingUpdater({ scene: { alpha: { background: 0.5, ghost: 0.25 } } });
  const primitives = [
    { type: 'line', ...itemBag() },
    { type: 'line', ...itemBag({ bg: true }) },
    { type: 'line', ...itemBag({ gh: true }) },
    { type: 'line', ...itemBag({ bg: true, gh: true }) },
  ];
  harness.updater.generate([descriptorFor({ id: 'ALPHA', primitives, numOfPrimitives: 4 })],
    2, optionsFor(), coreDouble(true));
  const alphas = harness.calls.filter(([name]) => name === 'packLinePrimitive')
    .map(([, args]) => args[3]);
  assert.deepStrictEqual(alphas, [1, 0.5, 0.25, 0.125],
    'a ghosted background item is faded TWICE — the artifact\'s arithmetic, kept');
}

{
  // `shouldRebuildItem`'s answer, and the two arguments after it. The `force` and `rebuildLevel`
  // arguments are in that order and are not interchangeable: level 2 rebuilds everything, `force`
  // rebuilds regardless of level, and a merely dirty item rebuilds once.
  const harness = recordingUpdater();
  const clean = { type: 'line', itemPrimitives: { dirty: 0, positionIndex: [0] } };
  const dirty = { type: 'line', itemPrimitives: { dirty: 1, positionIndex: [0] } };
  const descriptors = [descriptorFor({
    id: 'DIRTY', primitives: [clean, dirty], numOfPrimitives: 2, alwaysUpdate: false,
  })];
  harness.updater.generate(descriptors, 2, optionsFor(), coreDouble(true));
  let recorded = harness.calls.filter(([n]) => n === 'packLinePrimitive').map(([, a]) => a);
  assert.deepStrictEqual(recorded.map(a => [a[0], a[4], a[5]]), [
    [true, false, 2], [true, false, 2],
  ], 'a full rebuild writes both, and reports level 2 with force false');
  // DEFECT 4, pinned: `dirty` is decremented on every call including the ones that answered true, and
  // runs negative without clamping. After the full rebuild both counters have gone down.
  assert.strictEqual(clean.itemPrimitives.dirty, -1);
  assert.strictEqual(dirty.itemPrimitives.dirty, 0);

  harness.calls.length = 0;
  // `force` comes from the LAYER STATE's `alwaysUpdate`, not the descriptor's, and the state only
  // re-reads the descriptor on a FULL rebuild — so an always-update descriptor has to arrive on a
  // level-2 frame before it can force anything on a later incremental one.
  harness.updater.generate([descriptorFor({
    id: 'DIRTY', primitives: [clean, dirty], numOfPrimitives: 2, alwaysUpdate: true,
  })], 2, optionsFor(), coreDouble(true));
  recorded = harness.calls.filter(([n]) => n === 'packLinePrimitive').map(([, a]) => a);
  assert.deepStrictEqual(recorded.map(a => [a[0], a[4], a[5]]), [
    [true, true, 2], [true, true, 2],
  ], 'alwaysUpdate reaches the packer as `force`');
  assert.strictEqual(clean.itemPrimitives.dirty, -2, 'and the decrement keeps running');

  harness.calls.length = 0;
  // Now level 0 on that same state. Neither item is dirty any more, but `force` is still true, so both
  // are written — which is what separates `force` from the level.
  harness.updater.generate([descriptorFor({
    id: 'DIRTY', primitives: [clean, dirty], numOfPrimitives: 2, alwaysUpdate: true,
  })], 0, optionsFor(), coreDouble(true));
  recorded = harness.calls.filter(([n]) => n === 'packLinePrimitive').map(([, a]) => a);
  assert.deepStrictEqual(recorded.map(a => [a[0], a[4], a[5]]), [
    [true, true, 0], [true, true, 0],
  ], 'the level is the frame\'s own 0 while force stays true');

  // Now a layer that is neither full nor forced: the answer must track `dirty` per item. Reached via an
  // absolute layer, since that is the only way an unforced level-0 layer packs at all.
  const second = recordingUpdater();
  const fresh = { type: 'line', itemPrimitives: { dirty: 0, positionIndex: [0] } };
  const stale = { type: 'line', itemPrimitives: { dirty: 3, positionIndex: [0] } };
  const alongOptions = optionsFor({ linkStyle: { glyphs: 'along' } });
  second.updater.generate([descriptorFor({
    id: 'LINK_MIXED', primitives: [fresh, stale], numOfPrimitives: 2, alwaysUpdate: false,
  })], 2, alongOptions, coreDouble(true));
  second.calls.length = 0;
  second.updater.generate([descriptorFor({
    id: 'LINK_MIXED', primitives: [fresh, stale], numOfPrimitives: 2, alwaysUpdate: false,
  })], 0, alongOptions, coreDouble(true));
  recorded = second.calls.filter(([n]) => n === 'packLinePrimitive').map(([, a]) => a);
  assert.deepStrictEqual(recorded.map(a => [a[0], a[4], a[5]]), [
    [false, false, 0], [true, false, 0],
  ], 'the clean item is skipped and the still-dirty one is written');
}

{
  // The rebuild LEVEL a layer is stamped with, and the framebuffer alpha it is stamped with, are two
  // different values written by the same function — so swapping them is only visible if both are
  // asserted, and only if the descriptor's alpha is not itself a plausible level.
  const harness = recordingUpdater();
  harness.updater.generate([descriptorFor({ id: 'STAMP', fbAlpha: 0.375 })],
    2, optionsFor(), coreDouble(true));
  const layer = harness.scene.allLayers.get('STAMP');
  assert.strictEqual(layer.rebuildBuffers, 2);
  assert.strictEqual(layer.fbAlpha, 0.375);
  harness.updater.generate([descriptorFor({ id: 'STAMP', fbAlpha: 0.875 })],
    0, optionsFor(), coreDouble(true));
  assert.strictEqual(layer.rebuildBuffers, 0, 'the frame\'s level, every frame');
  assert.strictEqual(layer.fbAlpha, 0.875, 'and the descriptor\'s alpha, every frame');
}

{
  // The float-texture question is asked with the OPTION as given, not negated: the option is named
  // `disableFloatTexture` and the method is named `isFloatingPointSupported`, so the two read in
  // opposite senses and a stray `!` is easy to write and impossible to see from the answer alone.
  const asked = [];
  const core = {
    cleared: [],
    isFloatingPointSupported(disabled) { asked.push(disabled); return true; },
    clearTextureAtlas(atlas) { this.cleared.push(atlas); },
  };
  const harness = recordingUpdater();
  harness.updater.generate([descriptorFor({ id: 'FLOAT' })], 2,
    optionsFor({ _rendering: { disableFloatTexture: true, showTextAtlas: false, showFontIconAtlas: false, showImageAtlas: false } }), core);
  assert.deepStrictEqual(asked, [true, true],
    'the option is forwarded verbatim, once per pass including the restart');
}

{
  // The three atlas refreshes, their ORDER, and what each releases. Order is observable only through
  // the renderer core's `clearTextureAtlas`, which all three call — a per-call assertion cannot see it.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  // Frame one: no text atlas and no icon atlas, so both are built. The image atlas is not, because
  // nothing came up short.
  harness.updater.generate([descriptorFor({ id: 'REFRESH' })], 2, optionsFor(), core);
  assert.strictEqual(harness.atlasBuilds.length, 1, 'the text atlas was built once');
  const firstText = harness.scene.textAtlas;
  const firstIcons = harness.scene.fontIconAtlas;
  assert.ok(firstIcons, 'and the icon placeholder unconditionally');
  // The first text refresh has no previous atlas to release, so only the icon atlas is cleared — with
  // `scene.fontIconAtlas`, which is undefined at that point, and that is the artifact's shape.
  assert.deepStrictEqual(core.cleared, [null], 'only the (absent) icon atlas');

  // Frame two, forced by the debug flags: the TEXT atlas is released first and the ICON atlas second,
  // which is the order the two refresh calls appear in.
  core.cleared.length = 0;
  harness.updater.generate([descriptorFor({ id: 'REFRESH' })], 2, optionsFor({
    _rendering: {
      disableFloatTexture: false, showTextAtlas: true, showFontIconAtlas: true, showImageAtlas: false,
    },
  }), core);
  // Two releases, not four: the debug flags force a REBUILD but they do not set the pending-rebuild
  // flags, so the walk is not restarted and each refresh runs once.
  assert.strictEqual(core.cleared.length, 2);
  assert.strictEqual(core.cleared[0], firstText.atlases,
    'the text atlas is released by its `atlases` ARRAY, not as the atlas object');
  assert.strictEqual(core.cleared[1], firstIcons,
    'and the icon atlas as the descriptor itself — then in that order, text before icons');
  assert.notStrictEqual(harness.scene.textAtlas, firstText, 'both were rebuilt');
  assert.notStrictEqual(harness.scene.fontIconAtlas, firstIcons);

  // With no flag and nothing pending, NOTHING is rebuilt or released — including the icon atlas, whose
  // guard also fires when the atlas is merely absent.
  const held = { text: harness.scene.textAtlas, icons: harness.scene.fontIconAtlas };
  core.cleared.length = 0;
  const builds = harness.atlasBuilds.length;
  harness.updater.generate([descriptorFor({ id: 'REFRESH' })], 2, optionsFor(), core);
  assert.deepStrictEqual(core.cleared, [], 'a settled frame releases nothing');
  assert.strictEqual(harness.atlasBuilds.length, builds);
  assert.strictEqual(harness.scene.textAtlas, held.text);
  assert.strictEqual(harness.scene.fontIconAtlas, held.icons);

  // `showTextAtlas` and `showFontIconAtlas` are separate options and go to separate refreshes.
  core.cleared.length = 0;
  harness.updater.generate([descriptorFor({ id: 'REFRESH' })], 2, optionsFor({
    _rendering: {
      disableFloatTexture: false, showTextAtlas: true, showFontIconAtlas: false, showImageAtlas: false,
    },
  }), core);
  assert.deepStrictEqual(core.cleared, [held.text.atlases],
    'the text flag rebuilds the text atlas and ONLY the text atlas');
  assert.strictEqual(harness.scene.fontIconAtlas, held.icons);
  // And the flag reaches the builder, which is what attaches the debug canvas.
  assert.strictEqual(harness.atlasBuilds[harness.atlasBuilds.length - 1].show, true);
}

{
  // `showImageAtlas` drives the image refresh, and the flag is passed THROUGH to the packer rather
  // than being consumed by the guard — which is what attaches every bank's canvas to the document.
  const harness = recordingUpdater({ store: storeOf([imageEntry({ url: 'a.png', width: 8, height: 8 })], {}) });
  const core = coreDouble(true);
  harness.updater.generate([descriptorFor({ id: 'IMG' })], 2, optionsFor(), core);
  const quietAtlases = harness.scene.imageAtlases;
  const appendsBefore = bodyAppends.length;

  harness.updater.generate([descriptorFor({ id: 'IMG' })], 2, optionsFor({
    _rendering: {
      disableFloatTexture: false, showTextAtlas: false, showFontIconAtlas: false, showImageAtlas: true,
    },
  }), core);
  assert.notStrictEqual(harness.scene.imageAtlases, quietAtlases, 'the image atlas was repacked');
  assert.ok(bodyAppends.length > appendsBefore,
    'and the flag reached packImageAtlas, which attached the bank canvases');
  assert.ok(core.cleared.includes(quietAtlases),
    'the previous banks are released BEFORE the new ones are packed');

  // Without the flag and with nothing pending, the image atlas is left alone entirely.
  const held = harness.scene.imageAtlases;
  const appends = bodyAppends.length;
  harness.updater.generate([descriptorFor({ id: 'IMG' })], 2, optionsFor(), core);
  assert.strictEqual(harness.scene.imageAtlases, held);
  assert.strictEqual(bodyAppends.length, appends);
}

{
  // The family bookkeeping, which is three maps and easy to conflate. `frameFontFamilies` holds what
  // THIS walk saw and is what the next atlas is built from; `packedFontFamilies` is what the current
  // atlas was built from and is REPLACED, not merged, so a family that fell out of use is dropped.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  const withFamily = (id, family) => [descriptorFor({
    id,
    primitives: [{ type: 'text', text: 'ab', fontFamily: family, back: false, ...itemBag() }],
    numOfPrimitives: 1,
  })];

  harness.updater.generate(withFamily('FAM', 'Georgia'), 2, optionsFor(), core);
  // Two builds: the pre-restart refresh finds the atlas short, and the restart's refresh runs again.
  const built = harness.atlasBuilds[harness.atlasBuilds.length - 1];
  assert.deepStrictEqual(built.families, { Arial: true, Georgia: true },
    'the options\' family and the primitive\'s, both recorded as `true`');
  assert.strictEqual(built.resolver, harness.updater ? built.resolver : null);

  // Frame two uses a DIFFERENT primitive family. The atlas that comes out must not carry Georgia,
  // which is only true if `frameFontFamilies` was emptied at the end of the previous walk and
  // `packedFontFamilies` was replaced rather than merged.
  const builds = harness.atlasBuilds.length;
  harness.updater.generate(withFamily('FAM', 'Verdana'), 2, optionsFor(), core);
  assert.ok(harness.atlasBuilds.length > builds, 'a new family forces a rebuild');
  assert.deepStrictEqual(harness.atlasBuilds[harness.atlasBuilds.length - 1].families,
    { Arial: true, Verdana: true }, 'Georgia is gone — the frame map starts empty each walk');

  // Frame three repeats frame two exactly, so nothing came up short and the level is NOT escalated.
  // This is what proves the family was recorded as packed: without that, every frame re-flags.
  const level = harness.updater.generate([descriptorFor({
    id: 'FAM',
    primitives: [{ type: 'text', text: 'ab', fontFamily: 'Verdana', back: false, ...itemBag() }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })], 0, optionsFor(), core);
  assert.strictEqual(level, 0, 'a settled incremental frame stays incremental');
}

{
  // The RETURN value is the level actually used, so an incremental frame that discovers a shortfall
  // reports 2 — the caller uses it to decide what to upload. Asserted from level 0, which is the only
  // input that separates "the level used" from "the level asked for".
  const harness = recordingUpdater();
  const core = coreDouble(true);
  harness.updater.generate([descriptorFor({ id: 'ESC' })], 2, optionsFor(), core);
  // Settled. Now an incremental frame with a brand-new family on an always-update layer.
  const level = harness.updater.generate([descriptorFor({
    id: 'ESC',
    primitives: [{ type: 'text', text: 'ab', fontFamily: 'Tahoma', back: false, ...itemBag() }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })], 0, optionsFor(), core);
  assert.strictEqual(level, 2, 'escalated from 0, and it is the escalated level that comes back');
  // The layer was stamped 0 on the first walk and 2 on the restart, so the restart really re-walked.
  assert.strictEqual(harness.scene.allLayers.get('ESC').rebuildBuffers, 2);

  // A NEW ICON discovered on an incremental frame escalates the same way, through the other flag.
  const icons = recordingUpdater();
  icons.updater.generate([descriptorFor({ id: 'ESCI' })], 2, optionsFor(), coreDouble(true));
  const iconLevel = icons.updater.generate([descriptorFor({
    id: 'ESCI',
    primitives: [{
      type: 'text', text: '\uF00A', isFontIcon: true, fontFamily: 'Icons', ...itemBag(),
    }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })], 0, optionsFor(), coreDouble(true));
  assert.strictEqual(iconLevel, 2, 'a newly-seen icon escalates the frame');
  assert.strictEqual(icons.scene.fontIconAtlas.img.width, 512,
    'and the rebuilt atlas is a real one rather than the 1x1 placeholder');
  // The icon's own text is what gets painted, from `t` — not its family.
  const painted = icons.scene.fontIconAtlas.img._2d.calls.filter(call => call[0] === 'fillText');
  assert.deepStrictEqual(painted.map(call => call[1]), ['\uF00A']);

  // A REPEAT of that frame does not escalate again: the request is remembered.
  const settled = icons.updater.generate([descriptorFor({
    id: 'ESCI',
    primitives: [{
      type: 'text', text: '\uF00A', isFontIcon: true, fontFamily: 'Icons', ...itemBag(),
    }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })], 0, optionsFor(), coreDouble(true));
  assert.strictEqual(settled, 0);
}

{
  // A CHANGE of icon family flags a rebuild; the same family twice does not. The guard is an AND of
  // "an icon family is set" and "it differs", and both halves matter.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  harness.updater.generate([descriptorFor({ id: 'ICONFAM' })], 2, optionsFor(), core);
  const first = harness.scene.fontIconAtlas;
  harness.updater.generate([descriptorFor({ id: 'ICONFAM' })], 2, optionsFor(), core);
  assert.strictEqual(harness.scene.fontIconAtlas, first, 'the same family rebuilds nothing');
  harness.updater.generate([descriptorFor({ id: 'ICONFAM' })], 2,
    optionsFor({ iconFontFamily: 'OtherIcons' }), core);
  assert.notStrictEqual(harness.scene.fontIconAtlas, first, 'a changed family rebuilds');
  const second = harness.scene.fontIconAtlas;
  // No icon family at all leaves the remembered one in place rather than clearing it.
  harness.updater.generate([descriptorFor({ id: 'ICONFAM' })], 2,
    optionsFor({ iconFontFamily: '' }), core);
  assert.strictEqual(harness.scene.fontIconAtlas, second, 'an empty family flags nothing');
}

{
  // The text family DEFAULT. A null or undefined `fontFamily` is written back onto the options as
  // 'sans-serif' — the options object is mutated, which is how the rest of the frame sees it — and the
  // two cases are tested separately because they are ORed, not ANDed.
  for (const missing of [null, undefined]) {
    const harness = recordingUpdater();
    const options = optionsFor({ fontFamily: missing });
    harness.updater.generate([descriptorFor({ id: 'DEF' })], 2, options, coreDouble(true));
    assert.strictEqual(options.fontFamily, 'sans-serif',
      `a ${String(missing)} family is defaulted, and written back onto the options`);
    assert.deepStrictEqual(harness.atlasBuilds[0].families, { 'sans-serif': true },
      'and that is the family the atlas is built from, recorded as `true`');
  }
}

{
  // `copyLayerDescriptor` on the second full rebuild. Every field the descriptor owns has to arrive,
  // and the fixture gives each a DISTINCT value so a field copied from its neighbour is visible —
  // `useFramebuffer` and `drawFramebuffer` are different strings, `useView` and `overview` different
  // truthy values.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  const primitives = [{ type: 'line', ...itemBag() }];
  harness.updater.generate([descriptorFor({ id: 'COPY', primitives, numOfPrimitives: 1 })],
    2, optionsFor(), core);
  const layer = harness.scene.allLayers.get('COPY');
  const arrays = layer.lineBuffers.elementData;
  assert.strictEqual(arrays.length, 40, 'one line quad');
  // Cleared as the shader would after uploading, so a needless reallocation is visible below.
  layer.lineBuffers.needsResize = false;
  layer.framebuffer = { kind: 'fb' };
  layer.renderbuffer = { kind: 'rb' };
  layer.framebufferTexture = { kind: 'texture' };

  harness.updater.generate([descriptorFor({
    id: 'COPY',
    useFramebuffer: 'SHADOW_FB',
    drawFramebuffer: 'OVERVIEW_FB',
    useView: false,
    overview: 'OV',
    shadowType: 3,
    isOverviewImage: true,
    alwaysUpdate: true,
    primitives,
    numOfPrimitives: 1,
  })], 2, optionsFor(), core);

  assert.strictEqual(harness.scene.allLayers.get('COPY'), layer, 'the state object is kept');
  assert.strictEqual(layer.lineBuffers.elementData, arrays, 'and so are its typed arrays');
  assert.strictEqual(layer.useFramebuffer, 'SHADOW_FB');
  assert.strictEqual(layer.drawFramebuffer, 'OVERVIEW_FB');
  assert.strictEqual(layer.useView, false, 'the descriptor\'s own useView, not its overview');
  assert.strictEqual(layer.overview, 'OV');
  assert.strictEqual(layer.shadowType, 3);
  assert.strictEqual(layer.isOverviewImage, true);
  assert.strictEqual(layer.alwaysUpdate, true);
  assert.strictEqual(layer.numOfPrimitives, 1);
  assert.strictEqual(layer.primitives, primitives, 'the primitive array itself, by reference');
  assert.deepStrictEqual([layer.framebuffer, layer.renderbuffer, layer.framebufferTexture],
    [null, null, null], 'the three GPU handles are CLEARED, because the core owns them');
  assert.strictEqual(layer.id, 'COPY', 'and the id is never copied — it is the map key');

  // On an INCREMENTAL frame an existing state is returned untouched, descriptor changes and all.
  harness.updater.generate([descriptorFor({
    id: 'COPY', useFramebuffer: 'IGNORED', shadowType: -9, primitives, numOfPrimitives: 1,
  })], 0, optionsFor(), core);
  assert.strictEqual(layer.useFramebuffer, 'SHADOW_FB',
    'an incremental frame cannot have changed the descriptor\'s shape, so it is not re-read');
  assert.strictEqual(layer.shadowType, 3);
}

{
  // `createLayerState`'s four buffer groups all start UNRESIZED, which is what makes the first frame's
  // length checks the thing that latches the flag rather than a hardcoded first-time resize.
  const state = createLayerState(descriptorFor());
  for (const group of ['triangleBuffers', 'lineBuffers', 'arcBuffers', 'bezierBuffers']) {
    assert.strictEqual(state[group].needsResize, false, `${group} starts unresized`);
  }
  // Each `skip` reaches back through the closed-over layer state rather than through `this`, so it
  // still works DETACHED from its group — which is the property the src comment claims and which the
  // block above could not test, because it called the helper as a method either way.
  const detached = state.triangleBuffers.skip;
  detached();
  assert.strictEqual(state.triangleBuffers.positionIndex, 6 * shaders.TRIANGLE_POSITION_FLOATS,
    'a detached skip still advances the right cursor');
  const detachedArc = state.arcBuffers.skip;
  detachedArc();
  assert.strictEqual(state.arcBuffers.positionIndex,
    6 * shaders.ARC_POSITION_FLOATS * ARC_SEGMENTS);
  const detachedLine = state.lineBuffers.skip;
  detachedLine();
  assert.strictEqual(state.lineBuffers.elementDataIndex, 4 * shaders.LINE_VERTEX_FLOATS);
  const detachedBezier = state.bezierBuffers.skip;
  detachedBezier();
  assert.strictEqual(state.bezierBuffers.elementDataIndex,
    2 * shaders.BEZIER_VERTEX_FLOATS * (1 + BEZIER_SEGMENTS));
}

{
  // The font-icon atlas descriptor's remaining two fields. Neither is read by this module, but both are
  // read by the renderer core's texture uploader, where `rebuild: true` would re-upload every frame and
  // a non-zero `size` would be taken for a real texture edge.
  const atlas = buildFontIconAtlas({ q: { t: 'q' } }, 'Icons', false);
  assert.strictEqual(atlas.rebuild, false);
  assert.strictEqual(atlas.size, 0);
  assert.strictEqual(atlas.texture, undefined, 'undefined, not null — the core tests for undefined');
  const empty = buildFontIconAtlas({}, 'Icons', false);
  assert.strictEqual(empty.rebuild, false);
  assert.strictEqual(empty.size, 0);
}

{
  // The icon MEASUREMENT scale. Icons are measured at the USABLE cell size, not the full cell pitch,
  // and the difference is a font size of 248 with no vertical inset versus 240.25 with one — so
  // asserting the font string and the y is what separates the two.
  //
  // The measurement double returns a width of 10 per character and the DOM line-height probe resolves
  // to the reference size, so a one-character icon measures exactly `usableCellSize` on its height
  // axis. That makes it the boundary case for the overflow test as well: at equality the scale-down is
  // the identity and the inset is zero, so the icon is drawn unscaled at the cell top.
  const requests = { one: { t: 'q', ff: 'Icons' } };
  buildFontIconAtlas(requests, 'Icons', false);
  const canvas = createdCanvases[createdCanvases.length - 1];
  const [paint] = canvas._2d.calls.filter(call => call[0] === 'fillText');
  assert.strictEqual(paint[1], 'q');
  assert.strictEqual(paint[2], 128, 'drawn at the first cell centre');
  assert.strictEqual(paint[3], 0, 'and at the row top, with no inset — it did not overflow');
  assert.strictEqual(Number(/^([\d.]+)px/.exec(paint[5])[1]), 248,
    'measured against the cell MINUS its padding, so the font size is the usable size exactly');
}

{
  // The COLOUR-CHANNEL packing: three icon sets share one texture, one per channel, and the slot only
  // advances when the rows run off the bottom. At 2048 that is eight cells across by eight rows down,
  // so icon 65 is the first on the green channel and icon 129 the first on blue.
  //
  // No fixture above ever filled a channel, so `channelSlot` never left 0 — which made the second and
  // third entries of the fill table, the row-overflow test and the slot's own increment all invisible.
  const requests = {};
  for (let index = 0; index < 130; index++) requests['i' + index] = { t: String.fromCharCode(97 + (index % 26)) };
  buildFontIconAtlas(requests, 'Icons', false);
  const keys = Object.keys(requests);
  assert.strictEqual(requests[keys[0]].colourComponentTexture, 0);
  assert.strictEqual(requests[keys[63]].colourComponentTexture, 0, 'the 64th is the last red one');
  assert.strictEqual(requests[keys[64]].colourComponentTexture, 1, 'and the 65th starts green');
  assert.strictEqual(requests[keys[127]].colourComponentTexture, 1);
  assert.strictEqual(requests[keys[128]].colourComponentTexture, 2, 'the 129th starts blue');
  // Restarting a channel restarts at the TOP LEFT, not wherever the rows had got to.
  assert.strictEqual(requests[keys[64]].v1, 0, 'a new channel restarts at the top');
  assert.strictEqual(requests[keys[64]].u1, requests[keys[0]].u1, 'and at the same left edge');
  assert.strictEqual(Math.round(requests[keys[63]].v1 * 2048), 1792, 'the last red row is the 8th');
  // The fill colours, in order, are pure red then pure green then pure blue — each fully opaque,
  // because additive compositing of a transparent fill contributes nothing at all.
  const canvas = createdCanvases[createdCanvases.length - 1];
  const painted = canvas._2d.calls.filter(call => call[0] === 'fillText');
  assert.strictEqual(painted.length, 130);
  assert.strictEqual(painted[0][4], 'rgba(255,0,0,1)');
  assert.strictEqual(painted[64][4], 'rgba(0,255,0,1)');
  assert.strictEqual(painted[128][4], 'rgba(0,0,255,1)');
  assert.strictEqual(new Set(painted.slice(0, 64).map(call => call[4])).size, 1,
    'and the channel does not change mid-set');
}
{
  // ONE pending flag, not three. Every frame above had at least two flags set at once — a new font
  // family AND a new icon family — which makes the packing guard's three-way AND indistinguishable
  // from an OR of any two of its terms. Dropping the icon family from the options leaves the text
  // atlas as the only thing outstanding.
  const harness = recordingUpdater();
  const options = optionsFor({ iconFontFamily: '' });
  const primitives = [{ type: 'line', ...itemBag() }, { type: 'line', ...itemBag() }];
  harness.updater.generate(
    [descriptorFor({ id: 'ONEFLAG', primitives, numOfPrimitives: 2 })], 2, options, coreDouble(true),
  );
  assert.strictEqual(harness.calls.filter(([n]) => n === 'packLinePrimitive').length, 2,
    'the pre-restart pass counts but does NOT pack, so each primitive is packed exactly once');
  // And the font-icon atlas was still built, from the OTHER half of its guard: no icon was requested
  // and no icon family changed, so the only thing that can have fired is the atlas being absent.
  assert.ok(harness.scene.fontIconAtlas, 'the placeholder atlas comes from the `!fontIconAtlas` term');
  assert.strictEqual(harness.scene.fontIconAtlas.img.width, 1, 'and it is the 1x1 placeholder');
}

{
  // `showFontIconAtlas` is passed THROUGH to the builder, where it attaches the atlas canvas to the
  // document. Only observable with a real icon requested, because the empty-atlas branch never calls
  // the debug-canvas factory at all — which is why every block above missed it.
  const harness = recordingUpdater();
  const icon = { type: 'text', text: '\uF0FF', isFontIcon: true, fontFamily: 'Icons', ...itemBag() };
  const descriptors = [descriptorFor({ id: 'SHOWICON', primitives: [icon], numOfPrimitives: 1 })];
  const before = bodyAppends.length;
  harness.updater.generate(descriptors, 2, optionsFor(), coreDouble(true));
  assert.strictEqual(harness.scene.fontIconAtlas.img.width, 512, 'a real atlas was built');
  assert.strictEqual(bodyAppends.length, before,
    'and with the flag off nothing was attached to the document');
  harness.updater.generate(descriptors, 2, optionsFor({
    _rendering: {
      disableFloatTexture: false, showTextAtlas: false, showFontIconAtlas: true, showImageAtlas: false,
    },
  }), coreDouble(true));
  assert.ok(bodyAppends.length > before, 'with it on, the atlas canvas is attached');
}

{
  // The IMAGE atlas flag, raised by the GLYPH RESOLVER rather than by anything in this module: an emoji
  // with no image in the store is a missing IMAGE, not a missing glyph. Reaching the image refresh that
  // way — instead of through the `showImageAtlas` option — is what shows the option is forwarded to the
  // packer rather than merely consumed by the guard.
  //
  // The resolver double raises the flag ONCE. A resolver that raised it on every call would recurse
  // without end, because the restart re-walks the same primitive and re-discovers the same shortfall —
  // which is a real property of this module and the reason a real atlas rebuild must satisfy the
  // request that triggered it.
  let raised = false;
  const resolver = {
    getNonEmojiGlyphs: () => ['a', 'b'],
    getGlyphsFromText(text, family, fallback, bold, rebuildFlags) {
      if (!raised) { raised = true; rebuildFlags.imageAtlas = true; }
      return [];
    },
  };
  const harness = recordingUpdater({ resolver });
  const core = coreDouble(true);
  const descriptors = [descriptorFor({
    id: 'EMOJI',
    primitives: [{ type: 'text', text: 'ab', back: false, ...itemBag() }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })];
  const before = bodyAppends.length;
  const settled = harness.scene.imageAtlases;
  harness.updater.generate(descriptors, 2, optionsFor(), core);
  assert.strictEqual(raised, true);
  assert.notStrictEqual(harness.scene.imageAtlases, settled,
    'the flag reached the image refresh and the atlas was repacked');
  assert.strictEqual(bodyAppends.length, before,
    'and with showImageAtlas off no bank canvas was attached — the flag is forwarded, not assumed');
  assert.ok(core.cleared.includes(settled), 'the previous banks were released first');
}

{
  // BOLDNESS is the primitive's own, so a regular primitive must resolve against the regular keys. The
  // block above used a bold primitive, which cannot separate "the flag is forwarded" from "the flag is
  // hardcoded true".
  const resolverCalls = [];
  const resolver = {
    getNonEmojiGlyphs: () => ['a'],
    getGlyphsFromText(...args) { resolverCalls.push(args); return []; },
  };
  const harness = recordingUpdater({ resolver });
  harness.updater.generate([descriptorFor({
    id: 'REGULAR',
    primitives: [
      { type: 'text', text: 'ab', isBold: false, back: false, ...itemBag() },
      { type: 'text', text: 'ab', isBold: true, back: false, ...itemBag() },
    ],
    numOfPrimitives: 2,
  })], 2, optionsFor(), coreDouble(true));
  assert.deepStrictEqual(resolverCalls.map(args => args[3]), [false, true],
    'each primitive\'s own weight, in order');
}

{
  // `packedFontFamilies` is REPLACED by the frame's families, not merged with them, so a family that
  // falls out of use is forgotten and its re-appearance forces a fresh atlas. Merging would leave the
  // old family remembered for ever, and the atlas would never be rebuilt to contain it again.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  const withFamily = family => [descriptorFor({
    id: 'DROP',
    primitives: [{ type: 'text', text: 'ab', fontFamily: family, back: false, ...itemBag() }],
    numOfPrimitives: 1,
    alwaysUpdate: true,
  })];
  harness.updater.generate(withFamily('Georgia'), 2, optionsFor(), core);
  harness.updater.generate(withFamily('Verdana'), 2, optionsFor(), core);
  // Settled on Verdana. Georgia is now absent from the atlas AND must be absent from the remembered
  // set, so bringing it back has to escalate.
  const builds = harness.atlasBuilds.length;
  const level = harness.updater.generate(withFamily('Georgia'), 0, optionsFor(), core);
  assert.strictEqual(level, 2, 'a family that fell out of use is not remembered');
  assert.ok(harness.atlasBuilds.length > builds, 'so it forces a rebuild when it comes back');
  assert.deepStrictEqual(harness.atlasBuilds[harness.atlasBuilds.length - 1].families,
    { Arial: true, Georgia: true }, 'and Verdana is gone in its turn');
}

{
  // `noteFontFamily` records the options' family against BOTH maps, and the write to
  // `packedFontFamilies` is the one that stops a primitive drawn in the options' own family from being
  // treated as new. It only matters when the previous frame refreshed the atlas without walking any
  // layer — then `packedFontFamilies` is replaced by an EMPTY frame map, and this write is all that
  // repopulates it.
  const harness = recordingUpdater();
  const core = coreDouble(true);
  const inOptionsFamily = alwaysUpdate => [descriptorFor({
    id: 'OPTFAM',
    primitives: [{ type: 'text', text: 'ab', fontFamily: 'Arial', back: false, ...itemBag() }],
    numOfPrimitives: 1,
    alwaysUpdate,
  })];
  harness.updater.generate(inOptionsFamily(true), 2, optionsFor(), core);

  // A frame that walks no layer at all but still refreshes the text atlas, on the debug flag. Its
  // frame map is empty, so `packedFontFamilies` is emptied with it.
  harness.updater.generate([descriptorFor({ id: 'OPTFAM', numOfPrimitives: 0, primitives: [] })], 0,
    optionsFor({
      _rendering: {
        disableFloatTexture: false, showTextAtlas: true, showFontIconAtlas: false,
        showImageAtlas: false,
      },
    }), core);

  // Now a primitive in the options' family, on an incremental frame. Nothing is new, so nothing should
  // escalate — which is only true if the options' family was recorded as packed on the way past.
  const level = harness.updater.generate(inOptionsFamily(true), 0, optionsFor(), core);
  assert.strictEqual(level, 0,
    'the options\' family counts as already packed, so a primitive using it is not a shortfall');
}
console.log('suite-webgl: atlas layers ok');

/* ================================================== 9. webglRendererCore */

const { createWebglRendererCore } = rendererCoreModule;

/**
 * A canvas the core will accept: CSS size, device size, and a fake GL context.
 *
 * The four numbers are deliberately pairwise distinct and the device size is deliberately not the CSS
 * size — 800/400 gives a device pixel ratio of 2, and 800x600 against 400x320 means a width/height swap
 * anywhere in the module changes an observable. A square canvas at ratio 1, which is the tempting
 * fixture, makes `pixelRatio`, both axes and both viewport arguments interchangeable.
 */
function coreCanvas(gl, cssHeight = 320) {
  const canvas = makeCanvas();
  canvas.clientWidth = 400;
  canvas.clientHeight = cssHeight;
  canvas.width = 800;
  canvas.height = 600;
  currentGlContext = gl;
  return canvas;
}

/** A drawable layer with non-zero, pairwise distinct counts in all four buffer families. */
function drawableLayer(overrides = {}) {
  const layer = makeLayer(overrides);
  layer.numOfPrimitives = 4;
  layer.id = overrides.id || 'L';
  layer.arcBuffers.totalnumOfVertices = 24;
  // Every count here is DISTINCT and NON-ZERO on purpose. The four `0 !== a || 0 !== b` guards and the
  // four `drawItems` argument lists are only separable if no two of the numbers agree: with the
  // arrowhead counts both left at 0, `||` and `&&` decide the same way, and handing the line buffers to
  // the bezier shader draws the same vertex count as handing it its own.
  layer.lineBuffers.numOfLines = 1;
  layer.lineBuffers.numOfArrowheads = 3;
  layer.lineBuffers.totalnumOfVertices = 30;
  layer.lineBuffers.needsResize = true;
  layer.bezierBuffers.totalnumOfVertices = 102;
  layer.bezierBuffers.numOfArrowheads = 5;
  layer.bezierBuffers.numOfLines = 7;
  layer.bezierBuffers.needsResize = true;
  layer.triangleBuffers.numOfTriangles = 2;
  layer.isOverviewImage = false;
  layer.overview = false;
  layer.useFramebuffer = '';
  layer.drawFramebuffer = '';
  layer.fbAlpha = 1;
  return { ...layer, ...overrides };
}

const atlasSet = () => ({
  textAtlas: {
    atlases: [
      { alphaChannel: false, img: { tag: 'bank0' }, rebuild: false },
      { alphaChannel: false, img: { tag: 'bank1' }, rebuild: false },
      { alphaChannel: false, img: { tag: 'bank2' }, rebuild: false },
    ],
  },
  fontIconAtlas: { alphaChannel: false, img: { tag: 'icons' }, rebuild: false },
});

const viewportDouble = (panX = 10, panY = 20, zoom = 2, width = 100, height = 40) => ({
  offsetXtoWebglPanX: () => panX,
  offsetYtoWebglPanY: () => panY,
  getZoomScale: () => zoom,
  width: () => width,
  height: () => height,
});

const renderOptions = (overrides = {}) => ({
  _showShadowCanvas: false,
  _rendering: { disableFloatTexture: false },
  overview: { shown: false },
  backColour: 'white',
  linkStyle: { transition: 0.5 },
  zoom: { adaptiveStyling: false },
  ...overrides,
});

const floatSource = (size = 64) => ({
  getTextureSize: () => size,
  getData: () => new Float32Array(4),
});

/**
 * A log slice viewed as a context, so `glScript` can render ONE operation rather than the whole run.
 *
 * The suite's older core assertions all read `gl.opsOf(name)` over the entire log, which is both
 * order-blind and history-blind: `opsOf('texImage2D').find(args => args[2] === 'RGB')` was meant to
 * catch the shadow framebuffer's format and in fact matched an *atlas* upload three calls later, so
 * making the shadow buffer RGBA survived. Windowing the log is what makes a per-operation script
 * assertable at all.
 */
const since = (gl, mark) => ({
  log: gl.log.slice(mark),
  attribName: location => gl.attribName(location),
});

/** Every camera matrix uploaded in a window, as plain arrays, in order. */
const matricesIn = window => window.log
  .filter(entry => entry[0] === 'uniformMatrix4fv').map(entry => [...entry[3]]);

/** Every `uniform4f` in a window, as `[location, ...channels]`. */
const uniform4fIn = window => window.log
  .filter(entry => entry[0] === 'uniform4f').map(entry => entry.slice(1));

/**
 * `cameraFrom({panX, panY, zoom})` as the 16 floats the shaders receive.
 *
 * `pan` runs BEFORE `zoom`, and `zoom` does not touch the translation column, so the translation is the
 * raw pan and the basis is the raw scale. Written out rather than asserted as "some matrix", because
 * `pan(panY, panX)` and `zoom(-z)` both produce a perfectly plausible-looking matrix.
 */
const cameraMatrix = (panX, panY, zoom) => [
  zoom, 0, 0, 0,
  0, zoom, 0, 0,
  0, 0, 1, 0,
  panX, panY, 0, 1,
];
const IDENTITY_MATRIX = cameraMatrix(0, 0, 1);

{
  const gl = makeGl();
  const canvas = coreCanvas(gl);
  const scene = sceneFor({ canvas });
  const core = createWebglRendererCore(scene);
  assert.deepStrictEqual(Object.keys(core).sort(), [
    'clearFramebuffers', 'clearTextureAtlas', 'drawShadowCanvas', 'finish', 'getPixels',
    'isFloatingPointSupported', 'render',
  ]);
  assert.strictEqual(scene.gl, gl, 'the context is published on the scene for the triangle shader');
  // EVERY context attribute, exactly. All four are argued for in the module comment — no antialiasing
  // because every edge is either shader-antialiased or deliberately hard, no depth or stencil because
  // draw order is the only ordering this renderer uses, no low-power preference because a chart is the
  // page's main content — and none of them is observable unless the double records them.
  assert.deepStrictEqual(canvas.contextRequests, [
    ['webgl', {
      antialias: false,
      preferLowPowerToHighPerformance: false,
      depth: false,
      stencil: false,
    }],
  ], 'one request, for `webgl`, with all four attributes');
  // Construction as an ORDERED script. The two extension probes come first, then the viewport, then
  // premultiplied-alpha blending, then blending on, then the transparent clear colour. The repeats are
  // the line and bezier shaders probing the same extensions for themselves.
  assert.deepStrictEqual(glScript(gl, ['getExtension', 'viewport', 'blendFunc', 'enable', 'disable',
    'clearColor', 'getParameter']), [
    ['getExtension', 'OES_standard_derivatives'],
    ['getExtension', 'OES_element_index_uint'],
    ['viewport', 0, 0, 800, 600],
    ['blendFunc', 'ONE', 'ONE_MINUS_SRC_ALPHA'],
    ['enable', 'BLEND'],
    ['clearColor', 0, 0, 0, 0],
    ['getExtension', 'OES_standard_derivatives'],
    ['getExtension', 'OES_element_index_uint'],
    ['getExtension', 'OES_element_index_uint'],
    ['getParameter', 'MAX_RENDERBUFFER_SIZE'],
  ]);
  assert.deepStrictEqual(scene.framebuffers, {}, 'and the framebuffer table starts empty');
  // Five programs, each compiled once and cached on the context.
  for (const key of ['arcShader', 'bezierShader', 'lineShader', 'triangleShader', 'rttShader']) {
    assert.ok(gl[key] && gl[key].program, `${key} is on the context`);
  }
  assert.strictEqual(gl.countOf('createProgram'), 5);
}

{
  // The reconstructed predicate: honour the opt-out first, then probe — and cache the probe, because it
  // is asked once per frame and `getExtension` is not free.
  const withFloat = makeGl({ extensions: { OES_texture_float: {} } });
  const core = createWebglRendererCore(sceneFor({ canvas: coreCanvas(withFloat) }));
  const probes = () => withFloat.opsOf('getExtension')
    .filter(([name]) => name === 'OES_texture_float').length;
  assert.strictEqual(probes(), 0, 'nothing is probed at construction');
  assert.strictEqual(core.isFloatingPointSupported(true), false, 'the opt-out short-circuits');
  assert.strictEqual(probes(), 0, 'without probing at all');
  assert.strictEqual(core.isFloatingPointSupported(false), true);
  assert.strictEqual(core.isFloatingPointSupported(false), true);
  assert.strictEqual(probes(), 1, 'probed exactly once');

  const withoutFloat = createWebglRendererCore(sceneFor({ canvas: coreCanvas(makeGl()) }));
  assert.strictEqual(withoutFloat.isFloatingPointSupported(false), false,
    'no extension, no float textures — and the answer is a boolean, not the extension object');
}

{
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  // One atlas or a list of them; each releases the texture AND drops the backing canvas, which is the
  // only reason a chart with many large images does not hold two copies of each.
  const single = { texture: { kind: 'texture' }, ctx: {}, img: {} };
  const singleTexture = single.texture;
  core.clearTextureAtlas(single);
  assert.deepStrictEqual(gl.opsOf('deleteTexture'), [[singleTexture]]);
  assert.strictEqual(single.texture, undefined);
  assert.strictEqual(single.ctx, undefined);
  assert.strictEqual(single.img, undefined);
  const list = [{ texture: { kind: 'a' } }, { texture: { kind: 'b' } }, { /* never uploaded */ }];
  core.clearTextureAtlas(list);
  assert.strictEqual(gl.countOf('deleteTexture'), 3, 'an atlas with no texture is skipped');
  core.clearTextureAtlas(null);
  core.clearTextureAtlas(undefined);
  assert.strictEqual(gl.countOf('deleteTexture'), 3, 'and nothing at all is a no-op');
  // A NON-array atlas must not be iterated and an array must not be treated as one atlas: with the
  // `Array.isArray` test inverted the list above would reach `deleteAtlasTexture` whole, whose
  // `atlas.texture` is undefined, so nothing would be deleted and the count would still look sane.
  const oneMore = { texture: { kind: 'c' } };
  core.clearTextureAtlas([oneMore]);
  assert.strictEqual(oneMore.texture, undefined, 'a one-element list is still a list');
}

{
  // FRAMEBUFFER CREATION, as an ordered script, with the device clamp biting.
  //
  // `MAX_RENDERBUFFER_SIZE` is 500 against an 800x600 drawing buffer, so both axes clamp. The clamped
  // values go to the texture, the renderbuffer and the viewport; the UNCLAMPED request — here 0, meaning
  // "the drawing buffer" — is what lands on the record and is compared next frame. That asymmetry is
  // the whole point of the size dance: a framebuffer requested larger than the device allows renders
  // small instead of being torn down and rebuilt every frame.
  const gl = makeGl({ maxRenderbufferSize: 500 });
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.layersToDraw = [drawableLayer({ id: 'bg', drawFramebuffer: 'background' })];
  const mark = gl.log.length;
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  const frame = since(gl, mark);
  assert.deepStrictEqual(glScript(frame, ['createFramebuffer', 'createRenderbuffer',
    'bindFramebuffer', 'bindRenderbuffer', 'renderbufferStorage', 'framebufferTexture2D',
    'framebufferRenderbuffer', 'viewport']), [
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['viewport', 0, 0, 800, 600],
    ['createFramebuffer'],
    ['createRenderbuffer'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'fb#20'],
    ['bindRenderbuffer', 'RENDERBUFFER', 'rb#21'],
    ['renderbufferStorage', 'RENDERBUFFER', 'DEPTH_COMPONENT16', 500, 500],
    ['framebufferTexture2D', 'FRAMEBUFFER', 'COLOR_ATTACHMENT0', 'TEXTURE_2D', 'texture#22', 0],
    ['framebufferRenderbuffer', 'FRAMEBUFFER', 'DEPTH_ATTACHMENT', 'RENDERBUFFER', 'rb#21'],
    // The record is bound AGAIN after the attachments — that trailing bind is `bindFramebuffer(record)`
    // at the end of `useFramebuffer`, and it is the one that makes the offscreen draw actually land
    // offscreen. Binding the default framebuffer there instead changes nothing any per-name assertion
    // can see.
    ['bindFramebuffer', 'FRAMEBUFFER', 'fb#20'],
    ['viewport', 0, 0, 500, 500],
  ]);
  // The colour texture is allocated at the CLAMPED size, as RGBA — only the shadow buffer is RGB.
  assert.deepStrictEqual(glScript(frame, ['texImage2D']).filter(entry => entry[9] === 'null'), [
    ['texImage2D', 'TEXTURE_2D', 0, 'RGBA', 500, 500, 0, 'RGBA', 'UNSIGNED_BYTE', 'null'],
  ]);
  // The record carries the UNCLAMPED request.
  assert.deepStrictEqual(
    { ...scene.framebuffers.background, framebuffer: 0, renderbuffer: 0, texture: 0 },
    { framebuffer: 0, renderbuffer: 0, texture: 0, bufferHeight: 0, bufferWidth: 0 },
  );
  assert.deepStrictEqual(Object.keys(scene.framebuffers), ['background'],
    'and only the NAMED buffer is recorded — the many layers asking for `` get no record');
  // Which is what stops it thrashing: a second identical frame reuses it.
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  assert.strictEqual(gl.countOf('createFramebuffer'), 1, 'not recreated on the next frame');
  assert.strictEqual(gl.countOf('deleteFramebuffer'), 0);

  // Dropping them takes all three attachments down per buffer, in that order.
  const beforeClear = gl.log.length;
  core.clearFramebuffers();
  assert.deepStrictEqual(glScript(since(gl, beforeClear),
    ['deleteFramebuffer', 'deleteRenderbuffer', 'deleteTexture']), [
    ['deleteFramebuffer', 'fb#20'],
    ['deleteRenderbuffer', 'rb#21'],
    ['deleteTexture', 'texture#22'],
  ], 'the RECORDS are deleted, not the names — `Object.values`, not `Object.keys`');
  assert.deepStrictEqual(scene.framebuffers, {});
  // The table is REPLACED and the module's own alias re-pointed at the replacement. Skipping the
  // re-point leaves the closure writing new records into the object the consumer already walked away
  // with, so `scene.framebuffers` would stay empty for the life of the renderer.
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  assert.deepStrictEqual(Object.keys(scene.framebuffers), ['background'],
    'the fresh table is the one the renderer writes to');
}

{
  // Resize detection compares the UNCLAMPED request against the record, on either axis. Three frames:
  // 200x80, then 100x80, then 100x80 again. Only the middle one is a resize.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  const overviewImage = drawableLayer({ id: 'ov' });
  overviewImage.isOverviewImage = true;
  overviewImage.numOfPrimitives = 0;
  scene.layersToDraw = [overviewImage];
  const frameAt = (insetWidth) => core.render(
    viewportDouble(3, 4, 0.5, insetWidth, 40), viewportDouble(3, 4, 0.5, insetWidth, 40),
    atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions({ overview: { shown: true, p: 'se' } }), false, floatSource(), true, 2,
  );
  frameAt(100);
  frameAt(50);
  frameAt(50);
  // `||` not `&&`: a change on ONE axis is a resize. `!==` not `===`: an unchanged size is not.
  assert.strictEqual(gl.countOf('createFramebuffer'), 2, 'created once, resized once, then reused');
  assert.strictEqual(gl.countOf('deleteFramebuffer'), 1);
  assert.deepStrictEqual(Object.keys(scene.framebuffers), ['overview'],
    '`useFramebuffer(null)` returns to the screen — it does not record a buffer called `null`');
}

{
  // ONE `createTexture`, as an ordered script, plus the placeholder atlas it belongs to.
  //
  // NEAREST on both filters and CLAMP_TO_EDGE on both wraps: linear filtering on a glyph atlas bleeds
  // neighbouring glyphs together at fractional positions, and a repeating wrap on a framebuffer texture
  // wraps the far edge of the chart into the near one. Premultiply is OFF because the atlases arrive
  // premultiplied and the driver doing it again darkens every edge; flip is OFF because the atlases use
  // the canvas's top-left origin.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  const imageAtlases = [];
  scene.layersToDraw = [drawableLayer()];
  const mark = gl.log.length;
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, imageAtlases,
    renderOptions(), false, floatSource(), true, 2);
  const frame = since(gl, mark);
  const placeholder = imageAtlases[0];
  assert.deepStrictEqual(glScript(frame, ['createTexture', 'bindTexture', 'pixelStorei',
    'texParameteri', 'texImage2D']).slice(0, 9), [
    ['createTexture'],
    ['bindTexture', 'TEXTURE_2D', `texture#${placeholder.texture.id}`],
    ['pixelStorei', 'UNPACK_PREMULTIPLY_ALPHA_WEBGL', false],
    ['pixelStorei', 'UNPACK_FLIP_Y_WEBGL', false],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_S', 'CLAMP_TO_EDGE'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_WRAP_T', 'CLAMP_TO_EDGE'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MIN_FILTER', 'NEAREST'],
    ['texParameteri', 'TEXTURE_2D', 'TEXTURE_MAG_FILTER', 'NEAREST'],
    // 1x1 RGBA from the four-byte transparent pixel — the placeholder's whole content.
    ['texImage2D', 'TEXTURE_2D', 0, 'RGBA', 1, 1, 0, 'RGBA', 'UNSIGNED_BYTE', 'Uint8Array[4]'],
  ]);
  // THREE PLACEHOLDER ATLASES are pushed into the CALLER'S array when the scene has no images, because
  // the triangle shader samples a fixed number and branching in the shader is the alternative.
  assert.strictEqual(imageAtlases.length, 3, 'render mutates its argument — deliberately');
  for (const atlas of imageAtlases) {
    assert.deepStrictEqual({ ...atlas, texture: 0, img: 0 },
      { alphaChannel: false, img: 0, rebuild: false, size: 0, texture: 0 },
      'the exact stand-in shape: no alpha channel, size 0, and no rebuild pending');
    assert.strictEqual(atlas.img.length, 4, 'and the source is the shared transparent pixel');
  }
  // The three share the one pixel rather than allocating one each.
  assert.strictEqual(imageAtlases[0].img, imageAtlases[2].img);
  // Reused across frames rather than re-pushed.
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, imageAtlases,
    renderOptions(), false, floatSource(), true, 2);
  assert.strictEqual(imageAtlases.length, 3);
}

{
  // ONE FRAME, as the ordered sequence of programs and draws.
  //
  // Two layers: one following the view, one screen-space chrome. `assignGlobalUniforms` pushes the
  // frame's uniforms into all four geometry shaders in the order triangle, line, bezier, arc; then each
  // layer draws in the fixed within-layer z-order line, arc, bezier, triangle. Nothing about that is
  // visible through `countOf` — swapping which shader gets the line shader's uniforms leaves every
  // per-name count identical.
  const gl = makeGl();
  const canvas = coreCanvas(gl);
  const scene = sceneFor({ canvas });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  const programs = {
    line: `program#${gl.lineShader.program.id}`,
    arc: `program#${gl.arcShader.program.id}`,
    bezier: `program#${gl.bezierShader.program.id}`,
    triangle: `program#${gl.triangleShader.program.id}`,
    rtt: `program#${gl.rttShader.program.id}`,
  };
  const view = drawableLayer({ id: 'view' });
  const chrome = drawableLayer({ id: 'chrome', useView: false });
  scene.layersToDraw = [view, chrome];
  const viewport = viewportDouble(10, 20, 2);
  const mark = gl.log.length;
  core.render(viewport, null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  const frame = since(gl, mark);

  assert.strictEqual(scene.view, viewport, 'the viewport is published on the scene for the hit test');
  assert.deepStrictEqual(glScript(frame, ['useProgram']), [
    // The frame's global uniforms: triangle first, then line, bezier, arc.
    ['useProgram', programs.triangle],
    ['useProgram', programs.line],
    ['useProgram', programs.bezier],
    ['useProgram', programs.arc],
    // Layer one, then layer two, each in z-order.
    ['useProgram', programs.line],
    ['useProgram', programs.arc],
    ['useProgram', programs.bezier],
    ['useProgram', programs.triangle],
    ['useProgram', programs.line],
    ['useProgram', programs.arc],
    ['useProgram', programs.bezier],
    ['useProgram', programs.triangle],
  ]);
  // The draw calls, exactly. Lines and beziers are indexed and their counts come from DIFFERENT fields
  // of DIFFERENT buffer objects: 6*numOfLines + 3*numOfArrowheads for lines, totalnumOfVertices +
  // 3*numOfArrowheads for beziers. Passing either family's buffers to the other shader, or swapping
  // `drawItems(layer, buffers, ...)`, changes only these numbers.
  assert.deepStrictEqual(glScript(frame, ['drawElements', 'drawArrays']), [
    ['drawElements', 'TRIANGLES', 6 * 1 + 3 * 3, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 24],
    ['drawElements', 'TRIANGLES', 102 + 3 * 5, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 6],
    ['drawElements', 'TRIANGLES', 6 * 1 + 3 * 3, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 24],
    ['drawElements', 'TRIANGLES', 102 + 3 * 5, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 6],
  ]);
  // THE CAMERAS. `pan` runs before `zoom` and `zoom` leaves the translation alone, so the view camera
  // is the raw pan with the raw scale; the screen camera is the identity, built once and never touched
  // so that chrome is not inverse-transformed per frame. Four uploads each, one per geometry shader.
  assert.deepStrictEqual(matricesIn(frame), [
    ...Array(4).fill(cameraMatrix(10, 20, 2)),
    ...Array(4).fill(IDENTITY_MATRIX),
  ], 'view layers get the view camera, chrome gets the identity — in that order');
  // The frame's resolution uniform: CSS size and the device pixel ratio, once per geometry shader.
  assert.deepStrictEqual(
    frame.log.filter(entry => entry[0] === 'uniform3f').map(entry => entry.slice(1)),
    Array(4).fill(['u:u_resolution', 400, 320, 800 / 400]),
    'CSS width, CSS height, then the ratio — three values no two of which agree',
  );
  // The default framebuffer, sized from the DRAWING buffer rather than the CSS box, all three times.
  assert.deepStrictEqual(glScript(frame, ['bindFramebuffer']), [
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
  ]);
  assert.deepStrictEqual(glScript(frame, ['viewport']), [
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 800, 600],
  ]);
  // Each layer's rebuild request is cleared once its buffers have been uploaded.
  assert.strictEqual(view.rebuildBuffers, 0);
  assert.strictEqual(chrome.rebuildBuffers, 0);
  // The frame ends by unbinding ALL EIGHT texture units, unit by unit. Leaving an atlas bound means the
  // next consumer of the context finds a texture on a unit it did not bind, and on some drivers a
  // framebuffer whose texture is still bound as a sampler is an incomplete-attachment error.
  assert.deepStrictEqual(glScript(frame, ['activeTexture', 'bindTexture']).slice(-16),
    [0, 1, 2, 3, 4, 5, 6, 7].flatMap(unit => [
      ['activeTexture', `TEXTURE${unit}`],
      ['bindTexture', 'TEXTURE_2D', 'null'],
    ]));
}

{
  // THE FLOAT-TEXTURE BLOB: refreshed only when float textures are available and the mode is not the
  // plain-redraw one, and re-uploaded every frame because `rebuild` is raised every frame.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.layersToDraw = [drawableLayer()];
  const luminance = () => gl.opsOf('texImage2D')
    .filter(args => args[2] === 'LUMINANCE').map(args => [args[3], args[4], args[8].length]);
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(64), true, 2);
  // `size` reaches the sampler's size uniform and the texture's dimensions; `data` reaches its pixels.
  // Swapping the two assignments puts a Float32Array in the uniform and a 64 in the texture.
  assert.deepStrictEqual(gl.opsOf('uniform1f')
    .filter(([name]) => name === 'u:u_anchorTextureSize'), [['u:u_anchorTextureSize', 64]]);
  assert.deepStrictEqual(luminance(), [[64, 64, 4]]);
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(64), true, 2);
  assert.deepStrictEqual(luminance(), [[64, 64, 4], [64, 64, 4]],
    '`rebuild` is raised every frame, so the data texture is re-uploaded every frame');

  // No float textures: the source is not consulted at all, and the blob keeps its construction size.
  const noFloatGl = makeGl();
  const noFloatScene = sceneFor({ canvas: coreCanvas(noFloatGl) });
  const noFloatCore = createWebglRendererCore(noFloatScene);
  noFloatScene.layersToDraw = [drawableLayer()];
  const source = { calls: 0, getTextureSize() { this.calls++; return 8; }, getData: () => null };
  noFloatCore.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, source, false, 2);
  assert.strictEqual(source.calls, 0, 'no float textures, no data upload');
  assert.deepStrictEqual(noFloatGl.opsOf('uniform1f')
    .filter(([name]) => name === 'u:u_anchorTextureSize'), [['u:u_anchorTextureSize', 2]],
  'the blob is still handed over, at its construction size');

  // Mode 0 is the incremental path and does not refresh either, even with float textures available.
  const modeGl = makeGl();
  const modeScene = sceneFor({ canvas: coreCanvas(modeGl) });
  const modeCore = createWebglRendererCore(modeScene);
  modeScene.layersToDraw = [drawableLayer()];
  modeCore.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(64), true, 0);
  assert.deepStrictEqual(modeGl.opsOf('uniform1f')
    .filter(([name]) => name === 'u:u_anchorTextureSize'), [['u:u_anchorTextureSize', 2]]);
}

{
  // Layers with no primitives return immediately.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  const empty = drawableLayer();
  empty.numOfPrimitives = 0;
  scene.layersToDraw = [empty];
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  assert.strictEqual(gl.countOf('drawArrays'), 0, 'nothing was drawn');
  assert.strictEqual(gl.countOf('drawElements'), 0);

  // Each of the four families is guarded independently, and each guard is `||` — either count being
  // non-zero draws. A layer with lines but no arrowheads still draws its lines.
  const partialGl = makeGl();
  const partialScene = sceneFor({ canvas: coreCanvas(partialGl) });
  const partialCore = createWebglRendererCore(partialScene);
  const partial = drawableLayer();
  partial.lineBuffers.numOfArrowheads = 0;
  partial.bezierBuffers.totalnumOfVertices = 0;
  partial.arcBuffers.totalnumOfVertices = 0;
  partial.triangleBuffers.numOfTriangles = 0;
  partialScene.layersToDraw = [partial];
  partialCore.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  assert.deepStrictEqual(glScript(partialGl, ['drawElements', 'drawArrays']), [
    ['drawElements', 'TRIANGLES', 6 * 1, 'UNSIGNED_INT', 0],
    // Beziers still draw, on their arrowheads alone.
    ['drawElements', 'TRIANGLES', 3 * 5, 'UNSIGNED_INT', 0],
  ], 'lines on their line count, beziers on their arrowhead count, arcs and triangles skipped');
}

{
  // `viewLayersOnly` skips layers that do not follow the view — and ONLY those. The guard is
  // `!(viewLayersOnly && !layer.useView)`, so a view layer is drawn either way.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.layersToDraw = [drawableLayer({ id: 'v' }), drawableLayer({ id: 'c', useView: false })];
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), true, floatSource(), true, 2);
  assert.deepStrictEqual(glScript(gl, ['drawElements', 'drawArrays']), [
    ['drawElements', 'TRIANGLES', 15, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 24],
    ['drawElements', 'TRIANGLES', 117, 'UNSIGNED_INT', 0],
    ['drawArrays', 'TRIANGLES', 0, 6],
  ], 'exactly one layer drew — the view one');
  assert.deepStrictEqual(matricesIn(since(gl, 0)), Array(4).fill(cameraMatrix(10, 20, 2)),
    'and it drew through the view camera, not the screen one');
}

{
  // THE FRAMEBUFFER HANDSHAKE, matched by POSITION in the layer list rather than by name: a layer that
  // drew into a buffer raises the pending flag, and the NEXT layer asking to use one consumes it. Three
  // layers, one producer and two would-be consumers, so that "consumed" is distinguishable from "any
  // layer with a `useFramebuffer` composites".
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.layersToDraw = [
    drawableLayer({ id: 'bg', drawFramebuffer: 'background' }),
    // The composite alpha comes from the CONSUMING layer's `fbAlpha`, not the producing one's.
    drawableLayer({ id: 'mid', useFramebuffer: 'background', fbAlpha: 0.25 }),
    drawableLayer({ id: 'top', useFramebuffer: 'background', fbAlpha: 0.75 }),
  ];
  const mark = gl.log.length;
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  const frame = since(gl, mark);
  const record = scene.framebuffers.background;
  assert.strictEqual(frame.log.filter(entry => entry[0] === 'useProgram'
    && entry[1] === gl.rttShader.program).length, 1, 'exactly ONE composite for one producer');
  assert.deepStrictEqual(frame.log.filter(entry => entry[0] === 'uniform1f'
    && entry[1] === 'u:u_globalAlpha').map(entry => entry[2]), [0.25],
  'at the FIRST consumer\'s alpha; the pending flag is consumed, not left raised');
  // The buffer's TEXTURE is what gets sampled. Its framebuffer handle is not a texture and binding it
  // is not something any per-name assertion notices.
  // Twice: once when `createTexture` allocated it, once when the composite sampled it.
  assert.strictEqual(frame.log.filter(entry => entry[0] === 'bindTexture'
    && entry[1] === 'TEXTURE_2D' && entry[2] === record.texture).length, 2);
  assert.ok(!frame.log.some(entry => entry[0] === 'bindTexture'
    && entry[2] === record.framebuffer), 'the framebuffer handle is never bound as a texture');
  // The unclamped layer buffer takes the drawing buffer's size, per axis.
  assert.deepStrictEqual(glScript(frame, ['texImage2D']).filter(entry => entry[9] === 'null'), [
    ['texImage2D', 'TEXTURE_2D', 0, 'RGBA', 800, 600, 0, 'RGBA', 'UNSIGNED_BYTE', 'null'],
  ], 'width from drawingBufferWidth and height from drawingBufferHeight — not both from one');
  // The offscreen buffer is cleared to TRANSPARENT afterwards, so the next frame starts clean without a
  // separate pass. Clearing it to opaque anything would show as a block over the tiles behind.
  assert.deepStrictEqual(glScript(frame, ['clearColor']), [
    ['clearColor', 0, 0, 0, 0],
    ['clearColor', 0, 0, 0, 0],
  ]);
  // Bind order: screen, the new buffer twice (attachments then select), back to screen for the
  // composite, then the buffer again to clear it, then back to screen.
  assert.deepStrictEqual(glScript(frame, ['bindFramebuffer']), [
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', `fb#${record.framebuffer.id}`],
    ['bindFramebuffer', 'FRAMEBUFFER', `fb#${record.framebuffer.id}`],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', `fb#${record.framebuffer.id}`],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
  ]);
  // No tint on a layer composite — only the overview passes one.
  assert.deepStrictEqual(uniform4fIn(frame), [['u:u_backgroundColour', 0, 0, 0, 0]]);

  // On a shadow pass the composite alpha is forced to 1: the shadow canvas is a debugging view of the
  // hit-test buffer and a faded one would be unreadable.
  const shadowGl = makeGl();
  const shadowScene = sceneFor({ canvas: coreCanvas(shadowGl) });
  const shadowCore = createWebglRendererCore(shadowScene);
  shadowScene.layersToDraw = [
    drawableLayer({ id: 'bg', drawFramebuffer: 'background' }),
    drawableLayer({ id: 'mid', useFramebuffer: 'background', fbAlpha: 0.25 }),
  ];
  shadowCore.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions({ _showShadowCanvas: true }), false, floatSource(), true, 2);
  assert.deepStrictEqual(shadowGl.opsOf('uniform1f')
    .filter(([name]) => name === 'u:u_globalAlpha'), [['u:u_globalAlpha', 1]]);
  // And `isShadowPass` reaches every geometry shader's hit-test uniform.
  assert.deepStrictEqual(shadowGl.opsOf('uniform1f')
    .filter(([name]) => name === 'u:u_hitTest').map(([, value]) => value), [1, 1, 1, 1]);
}

{
  // THE OVERVIEW INSET'S QUAD, per corner, to the float.
  //
  // The inset is 100x40 CSS pixels in a 400x320 CSS box, so `right` is 1 - (100/400)*2 = 0.5 and
  // `bottom` is 1 - (40/320)*2 = 0.75. Two DIFFERENT exact binary fractions, from the two DIFFERENT
  // axes: on a square inset in a square box the two are equal and every axis mix-up in this function is
  // invisible. `se` is the DEFAULT rather than a listed case, so an unrecognised corner puts chrome in
  // the bottom right instead of drawing nothing.
  const quadFor = (corner) => {
    const gl = makeGl();
    const scene = sceneFor({ canvas: coreCanvas(gl) });
    const core = createWebglRendererCore(scene);
    const atlases = atlasSet();
    const overviewImage = drawableLayer({ id: 'ov' });
    overviewImage.isOverviewImage = true;
    overviewImage.numOfPrimitives = 0;
    scene.layersToDraw = [overviewImage];
    core.render(viewportDouble(), viewportDouble(3, 4, 0.5, 100, 40), atlases.textAtlas,
      atlases.fontIconAtlas, [], renderOptions({ overview: { shown: true, p: corner } }),
      false, floatSource(), true, 2);
    const quads = gl.log.filter(entry => entry[0] === 'bufferData'
      && entry[1] === 'ARRAY_BUFFER' && entry[2] && entry[2].length === 24);
    // Uploaded once per composite, and both composites use the same quad.
    assert.strictEqual(quads.length, 2, `${corner}: one quad per composite`);
    assert.deepStrictEqual([...quads[0][2]], [...quads[1][2]]);
    return [...quads[0][2]];
  };
  // Two triangles of `x, y, u, v`. Each corner anchors to a different pair of edges and runs its
  // texture coordinates a different way; a sign flip or a `right`/`bottom` swap is a plausible-looking
  // quad in the wrong place.
  assert.deepStrictEqual(quadFor('ne'), [
    0.5, 0.75, 0, 0, 1, 0.75, 1, 0, 0.5, 1, 0, 1,
    0.5, 1, 0, 1, 1, 0.75, 1, 0, 1, 1, 1, 1,
  ]);
  assert.deepStrictEqual(quadFor('nw'), [
    -1, 0.75, 0, 0, -0.5, 0.75, 1, 0, -1, 1, 0, 1,
    -1, 1, 0, 1, -0.5, 0.75, 1, 0, -0.5, 1, 1, 1,
  ]);
  assert.deepStrictEqual(quadFor('sw'), [
    -1, -1, 0, 0, -0.5, -1, 1, 0, -1, -0.75, 0, 1,
    -1, -0.75, 0, 1, -0.5, -1, 1, 0, -0.5, -0.75, 1, 1,
  ]);
  const southEast = [
    0.5, -1, 0, 0, 1, -1, 1, 0, 0.5, -0.75, 0, 1,
    0.5, -0.75, 0, 1, 1, -1, 1, 0, 1, -0.75, 1, 1,
  ];
  assert.deepStrictEqual(quadFor('se'), southEast);
  assert.deepStrictEqual(quadFor('nowhere'), southEast, 'an unknown corner falls to the default');
  assert.deepStrictEqual(quadFor(undefined), southEast);
}

{
  // THE OVERVIEW PASS. Its own framebuffer at the DEVICE size, only overview-flagged layers, its own
  // camera for the ones that follow the view, then TWO composites of the same texture — the first with
  // an opaque background tint, the second without. One pass with the tint would flatten the contents;
  // no pass with it would let the tiles behind show through.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  const programs = { rtt: `program#${gl.rttShader.program.id}` };
  const overviewImage = drawableLayer({ id: 'ov' });
  overviewImage.isOverviewImage = true;
  overviewImage.numOfPrimitives = 0;
  const inset = drawableLayer({ id: 'inset', overview: true });
  const insetChrome = drawableLayer({ id: 'insetChrome', overview: true, useView: false });
  const excluded = drawableLayer({ id: 'excluded' });
  scene.layersToDraw = [overviewImage, inset, insetChrome, excluded];
  const mark = gl.log.length;
  core.render(viewportDouble(10, 20, 2), viewportDouble(3, 4, 0.5, 100, 40), atlases.textAtlas,
    atlases.fontIconAtlas, [],
    renderOptions({ overview: { shown: true, p: 'se' }, backColour: 'red' }),
    false, floatSource(), true, 2);
  const frame = since(gl, mark);
  // The inset's framebuffer is sized in DEVICE pixels: 100x40 CSS at ratio 2.
  assert.deepStrictEqual(glScript(frame, ['texImage2D']).filter(entry => entry[9] === 'null'), [
    ['texImage2D', 'TEXTURE_2D', 0, 'RGBA', 200, 80, 0, 'RGBA', 'UNSIGNED_BYTE', 'null'],
  ]);
  assert.deepStrictEqual(glScript(frame, ['renderbufferStorage']), [
    ['renderbufferStorage', 'RENDERBUFFER', 'DEPTH_COMPONENT16', 200, 80],
  ]);
  // And its viewport, between the two full-frame ones.
  // The three trailing full-frame viewports are the three ordinary layers, each of which asks
  // `useFramebuffer('')` and so re-selects the screen.
  assert.deepStrictEqual(glScript(frame, ['viewport']), [
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 200, 80],
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 800, 600],
    ['viewport', 0, 0, 800, 600],
  ]);
  // Bind order: screen, the inset buffer twice, back to SCREEN before compositing, then screen again
  // for the layers after the overview. Compositing without returning to the screen first draws the
  // inset into itself.
  const overviewFb = `fb#${scene.framebuffers.overview.framebuffer.id}`;
  assert.deepStrictEqual(glScript(frame, ['bindFramebuffer']), [
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', overviewFb],
    ['bindFramebuffer', 'FRAMEBUFFER', overviewFb],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
  ]);
  // THE TWO COMPOSITES, as a script. Same alpha, same texture, DIFFERENT tint: the chart's background
  // colour with its alpha forced opaque, then nothing.
  assert.deepStrictEqual(frame.log
    .filter(entry => (entry[0] === 'useProgram' && entry[1] === gl.rttShader.program)
      || entry[0] === 'uniform1f' && entry[1] === 'u:u_globalAlpha'
      || entry[0] === 'uniform4f')
    .map(entry => [entry[0], ...entry.slice(1).map(a => (a && a.kind ? programs.rtt : a))]), [
    ['useProgram', programs.rtt],
    ['uniform1f', 'u:u_globalAlpha', 1],
    ['uniform4f', 'u:u_backgroundColour', 255, 0, 0, 255],
    ['useProgram', programs.rtt],
    ['uniform1f', 'u:u_globalAlpha', 1],
    ['uniform4f', 'u:u_backgroundColour', 0, 0, 0, 0],
  ]);
  // ONLY overview-flagged layers are drawn into the inset, and each gets the OVERVIEW camera — not the
  // main view's. A chart wants its nodes and links in the inset but not its handles or watermark.
  //
  // Order: the two flagged layers into the inset (view camera then screen camera), then the three
  // drawable layers in the main pass.
  assert.deepStrictEqual(matricesIn(frame), [
    ...Array(4).fill(cameraMatrix(3, 4, 0.5)),
    ...Array(4).fill(IDENTITY_MATRIX),
    ...Array(4).fill(cameraMatrix(10, 20, 2)),
    ...Array(4).fill(IDENTITY_MATRIX),
    ...Array(4).fill(cameraMatrix(10, 20, 2)),
  ], 'the inset draws through the inset\'s camera');
  // Three layers drew twice-over in the inset, three in the main pass.
  assert.strictEqual(gl.countOf('drawArrays'),
    2 /* inset layers */ * 2 /* arcs + triangles */
    + 2 /* composites */
    + 3 /* main-pass layers */ * 2);
  // The uniforms are swapped for the inset's own viewport size and swapped BACK afterwards: three
  // assignments per geometry shader in one frame, and the middle one carries the inset's size.
  assert.deepStrictEqual(
    frame.log.filter(entry => entry[0] === 'uniform3f').map(entry => entry.slice(1)),
    [
      ...Array(4).fill(['u:u_resolution', 400, 320, 2]),
      ...Array(4).fill(['u:u_resolution', 100, 40, 2]),
      ...Array(4).fill(['u:u_resolution', 400, 320, 2]),
    ],
  );

  // With the overview hidden the layer is skipped entirely, uniforms and all. All THREE conjuncts of
  // the guard are needed and each is covered here: no `overview` options at all, an `overview` that is
  // present but not shown even though a viewport was supplied, and a shown one with NO viewport — which
  // is the case that dereferences null if the third conjunct goes.
  for (const [overview, overviewView] of [
    [undefined, null],
    [{ shown: false }, viewportDouble(3, 4, 0.5, 100, 40)],
    [{ shown: true }, null],
  ]) {
    const hiddenGl = makeGl();
    const hiddenScene = sceneFor({ canvas: coreCanvas(hiddenGl) });
    const hiddenCore = createWebglRendererCore(hiddenScene);
    const hidden = drawableLayer();
    hidden.isOverviewImage = true;
    hiddenScene.layersToDraw = [hidden, drawableLayer({ id: 'x', overview: true })];
    hiddenCore.render(viewportDouble(), overviewView, atlases.textAtlas, atlases.fontIconAtlas,
      [], renderOptions({ overview }), false, floatSource(), true, 2);
    assert.deepStrictEqual(Object.keys(hiddenScene.framebuffers), [],
      'no inset framebuffer was ever created');
    assert.strictEqual(hiddenGl.countOf('drawArrays'), 2, 'only the ordinary layer drew');
  }
}

{
  // THE OVERVIEW BACKDROP, and the DELIBERATE DEVIATION around it.
  //
  // The artifact forces the alpha onto the array `toRgbaChannelsCached` returns, which IS the cache
  // entry — so every later use of that colour anywhere in the renderer becomes opaque, and when the
  // overview names no background of its own the chart's colour is corrupted too. A copy is taken here
  // instead. These three cases pin the resolution order, the alpha forcing, and the copy.
  const backdropFor = (backColour, overviewBackColour) => {
    const gl = makeGl();
    const scene = sceneFor({ canvas: coreCanvas(gl) });
    const core = createWebglRendererCore(scene);
    const atlases = atlasSet();
    const overviewImage = drawableLayer({ id: 'ov' });
    overviewImage.isOverviewImage = true;
    overviewImage.numOfPrimitives = 0;
    scene.layersToDraw = [overviewImage];
    core.render(viewportDouble(), viewportDouble(3, 4, 0.5, 100, 40), atlases.textAtlas,
      atlases.fontIconAtlas, [],
      renderOptions({ overview: { shown: true, p: 'se', backColour: overviewBackColour },
        backColour }), false, floatSource(), true, 2);
    return uniform4fIn(since(gl, 0))[0].slice(1);
  };
  // Neither named: the opaque-white fallback, which overview compositing needs or the tiles behind the
  // inset show through.
  assert.deepStrictEqual(backdropFor(undefined, undefined), [255, 255, 255, 255]);
  // Only the chart named one: the inset inherits it.
  assert.deepStrictEqual(backdropFor('red', undefined), [255, 0, 0, 255]);
  // Both named: the OVERVIEW's wins.
  assert.deepStrictEqual(backdropFor('red', 'rgba(0,128,64,0.5)'), [0, 128, 64, 255],
    'the overview\'s own colour, with its alpha forced opaque — slot 3, not slot 0');
  // And the cache entry it came from is UNCHANGED. Writing the alpha in place would leave every later
  // use of this colour string fully opaque, anywhere in the renderer.
  assert.deepStrictEqual([...toRgbaChannelsCached('rgba(0,128,64,0.5)')], [0, 128, 64, 127],
    'the cached channels were copied before the alpha was forced, not mutated');
}

{
  // THE HIT-TEST PASS. The whole scene into the shadow framebuffer with the shadow flag set, one pixel
  // read back, the buffer cleared, then back to the screen.
  const gl = makeGl();
  const canvas = coreCanvas(gl, 300);
  const scene = sceneFor({ canvas });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.textAtlas = atlases.textAtlas;
  scene.fontIconAtlas = atlases.fontIconAtlas;
  scene.imageAtlases = [];
  scene.layersToDraw = [drawableLayer({ id: 'v' }), drawableLayer({ id: 'c', useView: false })];
  scene.view = viewportDouble(10, 20, 2);
  const mark = gl.log.length;
  const pixel = core.drawShadowCanvas(100, 50);
  const pass = since(gl, mark);
  // The shadow framebuffer is RGB, not RGBA: the pass encodes an item id in the colour channels and has
  // no use for alpha, which lets the driver pick a tighter format for a full-window buffer. Identified
  // by being the framebuffer upload — the atlas uploads in the same frame are ALSO RGB, which is what
  // made the old `opsOf('texImage2D').find(args => args[2] === 'RGB')` pass on an RGBA shadow buffer.
  assert.deepStrictEqual(glScript(pass, ['texImage2D']).filter(entry => entry[9] === 'null'), [
    ['texImage2D', 'TEXTURE_2D', 0, 'RGB', 800, 600, 0, 'RGB', 'UNSIGNED_BYTE', 'null'],
  ]);
  assert.deepStrictEqual(Object.keys(scene.framebuffers), ['shadow']);
  // `readPixels`' origin is bottom-left, so y is subtracted from the buffer HEIGHT; both coordinates
  // scale from CSS pixels by the device ratio, which comes from the WIDTHS (800 / 400 = 2).
  assert.deepStrictEqual(glScript(pass, ['readPixels']), [
    ['readPixels', 100 * 2, 600 - 50 * 2, 1, 1, 'RGBA', 'UNSIGNED_BYTE', 'Uint8Array[4]'],
  ]);
  assert.strictEqual(pixel.length, 4, 'and the shared four-byte buffer comes back');
  // Every layer is drawn with the shadow flag, through the hit-test camera or the screen one.
  assert.deepStrictEqual(pass.log.filter(entry => entry[0] === 'uniform1f'
    && entry[1] === 'u:u_hitTest').map(entry => entry[2]), [1, 1, 1, 1]);
  assert.deepStrictEqual(matricesIn(pass), [
    ...Array(4).fill(cameraMatrix(10, 20, 2)),
    ...Array(4).fill(IDENTITY_MATRIX),
  ], 'the pass uses the scene\'s stored viewport, and chrome still gets the identity');
  // It ends back on the default framebuffer — leaving the shadow buffer bound would send the next frame
  // into it.
  assert.deepStrictEqual(glScript(pass, ['bindFramebuffer']).slice(-1),
    [['bindFramebuffer', 'FRAMEBUFFER', 'null']]);

  // THE BOUNDS TEST, at each of its four edges. `readPixels` outside the buffer is undefined behaviour
  // rather than an error, so the guard is the only thing between a stray coordinate and garbage — and
  // each comparison is exclusive or inclusive for a reason. Device coordinates are twice the CSS ones.
  const reads = () => gl.countOf('readPixels');
  const before = reads();
  core.drawShadowCanvas(0, 10);
  assert.strictEqual(reads(), before + 1, 'x on the left edge is IN bounds — `>= 0`, not `> 0`');
  core.drawShadowCanvas(400, 10);
  assert.strictEqual(reads(), before + 1, 'x at the full width is OUT — `<`, not `<=`');
  core.drawShadowCanvas(350, 10);
  assert.strictEqual(reads(), before + 2,
    'x between the buffer height and its width is IN — the x test is against the WIDTH');
  core.drawShadowCanvas(10, 300);
  assert.strictEqual(reads(), before + 3,
    'y at the very bottom flips to exactly 0, which is IN bounds — `>= 0`, not `> 0`');
  // Out of bounds returns a FRESH zeroed array and REASSIGNS the shared reference, so a caller holding
  // the old one sees it change under them. Transcribed as found; asserted so the aliasing cannot be
  // quietly lost.
  const outsideBefore = reads();
  const outside = core.drawShadowCanvas(-50, -50);
  assert.strictEqual(reads(), outsideBefore, 'no read attempted');
  assert.deepStrictEqual([...outside], [0, 0, 0, 0]);
  assert.notStrictEqual(outside, pixel, 'and it is a different array object');

  // With NO layers the whole pass is skipped — not merely drawn empty. Nothing is created, nothing is
  // read, and whatever the buffer last held comes back.
  const idleGl = makeGl();
  const idleScene = sceneFor({ canvas: coreCanvas(idleGl) });
  const idleCore = createWebglRendererCore(idleScene);
  const idleMark = idleGl.log.length;
  assert.deepStrictEqual([...idleCore.drawShadowCanvas(1, 1)], [0, 0, 0, 0]);
  assert.deepStrictEqual(idleGl.log.slice(idleMark), [], 'not one GL call');
}

{
  // The identity camera, for a hit test taken before any frame has published a viewport.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl, 300) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.textAtlas = atlases.textAtlas;
  scene.fontIconAtlas = atlases.fontIconAtlas;
  scene.imageAtlases = [];
  scene.layersToDraw = [drawableLayer({ id: 'v' })];
  const mark = gl.log.length;
  core.drawShadowCanvas(10, 10);
  assert.deepStrictEqual(matricesIn(since(gl, mark)), Array(4).fill(IDENTITY_MATRIX),
    'no viewport means no pan and UNIT zoom — a zoom of 0 collapses the scene to a point');
}

{
  // IMAGE EXPORT: a full redraw onto an opaque white background, then the whole drawing buffer back.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.layersToDraw = [drawableLayer()];
  const source = { sizes: 0, getTextureSize() { this.sizes++; return 32; },
    getData: () => new Float32Array(4) };
  const mark = gl.log.length;
  const pixels = core.getPixels(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas,
    [], renderOptions(), false, source, true);
  const pass = since(gl, mark);
  // Opaque white FIRST, on the default framebuffer — an exported PNG with a transparent background is
  // rarely what someone asking for a picture of their chart wants.
  assert.deepStrictEqual(glScript(pass, ['bindFramebuffer', 'clearColor']), [
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['clearColor', 1, 1, 1, 1],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
    ['bindFramebuffer', 'FRAMEBUFFER', 'null'],
  ]);
  // The mode is forced to the FULL REDRAW so nothing is left over from the incremental path — which is
  // observable exactly here, in the float-texture refresh the incremental mode skips.
  assert.strictEqual(source.sizes, 1, 'the full-redraw mode refreshed the float data');
  assert.deepStrictEqual(pass.log.filter(entry => entry[0] === 'uniform1f'
    && entry[1] === 'u:u_anchorTextureSize'), [['uniform1f', 'u:u_anchorTextureSize', 32]]);
  assert.strictEqual(pixels.length, 800 * 600 * 4, 'the whole drawing buffer, as RGBA bytes');
  assert.deepStrictEqual(glScript(pass, ['readPixels']), [
    ['readPixels', 0, 0, 800, 600, 'RGBA', 'UNSIGNED_BYTE', 'Uint8Array[1920000]'],
  ]);
}

{
  // TEARDOWN, cheap level: GPU resources go, the programs stay, so the renderer can be rebuilt without
  // recompiling. That is what a resize or a context refresh wants.
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const atlases = atlasSet();
  scene.textAtlas = atlases.textAtlas;
  scene.textAtlas.atlases[0].texture = { kind: 'textBank', id: 901 };
  scene.fontIconAtlas = { texture: { kind: 'icons', id: 902 }, ctx: {}, img: {} };
  scene.imageAtlases = [{ texture: { kind: 'image', id: 903 } }];
  scene.allLayers = new Map([['a', {}]]);
  scene.layersToDraw = [drawableLayer({ id: 'bg', drawFramebuffer: 'background' })];
  core.render(viewportDouble(), null, atlases.textAtlas, atlases.fontIconAtlas, [],
    renderOptions(), false, floatSource(), true, 2);
  const record = scene.framebuffers.background;
  // Captured before the teardown drops them.
  const banks = scene.textAtlas.atlases.map(atlas => atlas.texture);
  const mark = gl.log.length;
  core.finish();
  // Everything released, in order, and `flush` THEN `finish` BEFORE any deletion: `finish` blocks until
  // the GPU has drained, so nothing is deleted while still referenced by an in-flight command.
  //
  // The two bare `texture#` entries are the text atlas's other two banks, which the render uploaded.
  assert.deepStrictEqual(glScript(since(gl, mark), ['deleteFramebuffer', 'deleteRenderbuffer',
    'deleteTexture', 'flush', 'finish', 'deleteProgram']), [
    // The framebuffers go first, with all three attachments each.
    ['deleteFramebuffer', `fb#${record.framebuffer.id}`],
    ['deleteRenderbuffer', `rb#${record.renderbuffer.id}`],
    ['deleteTexture', `texture#${record.texture.id}`],
    // Then the image atlases, the text atlas's banks, and the font-icon atlas.
    ['deleteTexture', 'image#903'],
    ['deleteTexture', 'textBank#901'],
    ['deleteTexture', `texture#${banks[1].id}`],
    ['deleteTexture', `texture#${banks[2].id}`],
    ['deleteTexture', 'icons#902'],
    ['flush'],
    ['finish'],
  ], 'and NOT one deleteProgram — the cheap level leaves the programs compiled');
  // Each atlas loses its texture AND its backing canvas.
  assert.strictEqual(scene.textAtlas.atlases[0].texture, undefined,
    'the text atlas is released through its `atlases` LIST, not as a single atlas');
  assert.strictEqual(scene.fontIconAtlas.texture, undefined);
  assert.strictEqual(scene.fontIconAtlas.img, undefined);
  assert.strictEqual(scene.imageAtlases[0].texture, undefined);
  assert.deepStrictEqual(scene.layersToDraw, []);
  assert.strictEqual(scene.allLayers.size, 0, 'and the layer map is replaced, not left populated');
  assert.strictEqual(scene.gl, undefined);
  // The context reference is dropped, so the renderer cannot be used again by accident.
  assert.throws(() => core.clearTextureAtlas({ texture: { kind: 'late' } }), TypeError,
    'reaching for the context after teardown throws rather than talking to a dead context');
}

{
  const gl = makeGl();
  const scene = sceneFor({ canvas: coreCanvas(gl) });
  const core = createWebglRendererCore(scene);
  const programs = ['arcShader', 'lineShader', 'rttShader', 'triangleShader']
    .map(key => gl[key].program);
  const bezierProgram = gl.bezierShader.program;
  core.finish(true);
  const deleted = gl.opsOf('deleteProgram').map(([program]) => program);
  // DEFECT 1, pinned. The destructive level deletes FOUR programs — arc, line, rtt, triangle — and
  // never the bezier one, which is leaked on the context for the life of the page, one compiled program
  // per create/destroy cycle. Artifact 28060-28063 deletes exactly those four. Asserted rather than
  // repaired, since src/ is not to be touched; if the leak is ever fixed this assertion is the flag.
  assert.deepStrictEqual(deleted, programs, 'exactly the four, in that order');
  assert.ok(!deleted.includes(bezierProgram), 'the bezier program is not deleted — a leak');
  // Every key is stripped from the scene, which makes it unusable rather than merely empty. `gl` comes
  // straight back as `undefined` because the strip happens before the teardown's final assignments —
  // so the scene ends with exactly one key, holding nothing.
  assert.deepStrictEqual(Object.keys(scene), ['gl']);
  assert.strictEqual(scene.gl, undefined);
}

console.log('suite-webgl: renderer core ok');

/* ==================================================== 10. webglRenderer facade */

const { createWebglRenderer } = rendererModule;

/** Collaborator doubles for the two factories the facade is injected with. */
function facadeFixtures(options = {}) {
  const built = [];
  /**
   * One ORDERED log across every double, because several of the facade's members are two calls whose
   * only content is their order — `updateTextures` uploads then clears, `initialise` builds then
   * clears — and per-double counters cannot tell the two orders apart.
   */
  const events = [];
  const builders = [];
  const atlasStores = [];
  const collaborators = {
    createAtlasStore(graphemes, imageStore) {
      built.push('atlasStore');
      events.push(['createAtlasStore', graphemes, imageStore]);
      const store = { graphemes, imageStore, tag: 'atlasStore', nth: atlasStores.length };
      atlasStores.push(store);
      return store;
    },
    createBufferBuilder(scene, atlasStore, imageStore) {
      built.push('bufferBuilder');
      events.push(['createBufferBuilder', scene, atlasStore, imageStore]);
      const builder = {
        tag: 'bufferBuilder',
        scene,
        atlasStore,
        imageStore,
        generateCalls: [],
        updateCalls: [],
        generate(...args) {
          this.generateCalls.push(args);
          events.push(['generate', ...args]);
          return 'GENERATED';
        },
        updateImageTextures(...args) {
          this.updateCalls.push(args);
          events.push(['updateImageTextures', ...args]);
        },
      };
      builders.push(builder);
      return builder;
    },
  };
  const imageStore = {
    resetCount: 0,
    updatedCount: 0,
    /**
     * The number of programs compiled at the moment of each call — a GL CLOCK.
     *
     * `events` orders the calls that pass through a double, but the renderer core is REAL here, so its
     * construction work lands in the GL log instead and is invisible to `events`. That leaves
     * `initialise`'s last two statements — build the core, then clear the dirty set — in an order no
     * assertion could see. Sampling the GL log from inside the double closes the gap.
     */
    resetGlClock: [],
    updatedGlClock: [],
    resetUpdatedImages() {
      this.resetCount++;
      this.resetGlClock.push(gl.countOf('createProgram'));
      events.push(['resetUpdatedImages']);
    },
    imagesUpdated() {
      this.updatedCount++;
      this.updatedGlClock.push(gl.countOf('createProgram'));
      events.push(['imagesUpdated']);
    },
  };
  const gl = makeGl(options.gl);
  const canvas = coreCanvas(gl);
  return { collaborators, imageStore, gl, canvas, built, events, builders, atlasStores };
}

{
  const { collaborators, imageStore, gl, canvas, built } = facadeFixtures();
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, collaborators);
  assert.deepStrictEqual(Object.keys(renderer).sort(), [
    'build', 'clearFramebuffers', 'destroy', 'draw', 'drawShadowCanvas', 'getPixels',
    'isFloatingPointSupported', 'setAlpha', 'shutdownAndReset', 'updateTextures',
  ]);
  // RECOVERED: the artifact's destroyed `r(t, [])` at the top of the factory is the call to
  // `initialise`. Without it nothing is constructed and the very next statement fails on a null
  // builder — so the fact that all four collaborators exist is the assertion that pins the recovery.
  assert.deepStrictEqual(built, ['atlasStore', 'bufferBuilder'],
    'both injected factories ran, in dependency order');
  assert.strictEqual(imageStore.resetCount, 1,
    'and the image store\'s dirty set was cleared last, since a fresh scene has no textures yet');
  assert.strictEqual(gl.countOf('createProgram'), 5, 'the core was constructed too');
  // LAST means after the core as well, not merely after the two injected factories. All five programs
  // were already compiled when the dirty set was cleared — a counter of `1` says nothing about that,
  // because the core is real and its work never reaches the double.
  assert.deepStrictEqual(imageStore.resetGlClock, [5],
    'the clear is the final statement of `initialise`, the core included');
}

{
  const { collaborators, imageStore, canvas } = facadeFixtures();
  let capturedScene;
  collaborators.createBufferBuilder = (scene, atlasStore, store) => {
    capturedScene = scene;
    return { generate: () => 'GENERATED', updateImageTextures() {} };
  };
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, collaborators);
  renderer.setAlpha(0.25, 0.5);
  assert.deepStrictEqual(capturedScene.alpha, { ghost: 0.25, background: 0.5 },
    'the two global alphas live on the scene, since the shaders read them as uniforms');
  // Guarded on the scene existing, so a fade animation still running after `destroy` is a no-op rather
  // than a crash — exactly the case a chart torn down mid-transition produces.
  renderer.destroy();
  assert.doesNotThrow(() => renderer.setAlpha(1, 1));
}

{
  const { collaborators, imageStore, gl, canvas, built } = facadeFixtures();
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, collaborators);
  // `shutdownAndReset` is `core.finish()` — the non-destructive level — followed by a fresh
  // `initialise`, which is the second site of the same recovered call. Observable as a second round of
  // collaborator construction with the programs left intact.
  renderer.shutdownAndReset();
  assert.deepStrictEqual(built, ['atlasStore', 'bufferBuilder', 'atlasStore', 'bufferBuilder']);
  assert.strictEqual(gl.countOf('deleteProgram'), 0, 'the cheap path keeps the programs');
  assert.strictEqual(imageStore.resetCount, 2);
  // A second context was NOT compiled from scratch: the programs are cached on the GL object.
  assert.strictEqual(gl.countOf('createProgram'), 5);

  renderer.clearFramebuffers();
  assert.doesNotThrow(() => renderer.clearFramebuffers(), 'clearing twice is safe');

  // `destroy` is the destructive level and drops all four references.
  renderer.destroy();
  assert.ok(gl.countOf('deleteProgram') > 0);
  assert.throws(() => renderer.clearFramebuffers(), TypeError,
    'and afterwards the facade is genuinely dead, not silently inert');
}

{
  const { collaborators, imageStore, canvas } = facadeFixtures();
  let builder;
  const wrapped = {
    createAtlasStore: collaborators.createAtlasStore,
    createBufferBuilder(...args) {
      builder = collaborators.createBufferBuilder(...args);
      return builder;
    },
  };
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, wrapped);

  // `updateTextures` hands the core to the builder and then clears the store's dirty set — and the
  // clear is unconditional, so an image changed during the upload is missed. The window is one
  // synchronous block; pinned as found.
  renderer.updateTextures(['n1', 'n2']);
  assert.strictEqual(builder.updateCalls.length, 1);
  assert.deepStrictEqual(builder.updateCalls[0][1], ['n1', 'n2'],
    'the changed ids are passed straight through as the builder\'s second argument');
  assert.strictEqual(imageStore.updatedCount, 1);

  // `build` flattens the layer stack first and hands the DRAW LIST to the builder, not the stack — a
  // stale list would upload buffers for layers that are no longer drawn.
  // The layer stack is a walker, not a list: it calls back per layer and per primitive, which is how
  // `buildDrawList` flattens the hierarchy into draw order.
  const layerStack = {
    forEach(onPrimitive, onLayer) {
      // The second argument is the walker's own state; the walk's background mode lives there.
      onLayer({ path: 'L1', shadowType: 0, useView: true, alwaysUpdate: false, bg: false },
        { bg: false });
      onPrimitive({ type: 'circle' });
    },
  };
  const result = renderer.build(layerStack, 2, { backgroundAlpha: 1, some: 'options' });
  assert.strictEqual(result, 'GENERATED', 'whatever the builder reports is returned unchanged');
  const [drawList, level, options, core] = builder.generateCalls[0];
  assert.ok(Array.isArray(drawList), 'a flattened list, not the stack');
  assert.strictEqual(drawList.length, 1, 'one descriptor for the one walked layer');
  assert.strictEqual(drawList[0].numOfPrimitives, 1, 'carrying its primitive');
  assert.strictEqual(level, 2);
  assert.deepStrictEqual(options, { backgroundAlpha: 1, some: 'options' });
  assert.strictEqual(typeof core.render, 'function', 'and the core travels with it');
}

{
  // The three delegations recovered from the pattern every surviving member demonstrates. Each is
  // checked by observing the GL work the core does on its behalf, since the core is real here.
  const { collaborators, imageStore, gl, canvas } = facadeFixtures({
    gl: { extensions: { OES_texture_float: {} } },
  });
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, collaborators);
  assert.strictEqual(renderer.isFloatingPointSupported(false), true);
  assert.strictEqual(renderer.isFloatingPointSupported(true), false, 'the opt-out is passed through');

  const pixel = renderer.drawShadowCanvas(10, 10);
  assert.strictEqual(pixel.length, 4, 'the core\'s shared four-byte buffer');

  // `draw` resolves the float-texture capability itself and reads the three atlases off the scene — the
  // caller supplies only the option that can turn float textures off.
  const options = renderOptions();
  renderer.draw(viewportDouble(), null, options, false, floatSource(), 2);
  assert.ok(gl.opsOf('getExtension').some(([name]) => name === 'OES_texture_float'),
    'the capability was resolved inside the facade, not passed in');
  assert.ok(gl.opsOf('clear').length > 0, 'and a frame was actually drawn');

  // `getPixels` mirrors `draw` minus the mode, because the core forces a full redraw itself.
  const pixels = renderer.getPixels(viewportDouble(), null, options, false, floatSource());
  assert.strictEqual(pixels.length, 800 * 600 * 4);
}

{
  // The facade's whole job is the SHAPE of four delegations into the core, and observing them through
  // the GL work the real core happens to do cannot see an argument list at all: two atlases swapped, a
  // flag negated or the mode dropped all still clear and still draw.
  //
  // The core is not injectable, but it is *reachable*: `build` hands it to the builder as the fourth
  // argument and `updateTextures` as the first. So it is captured from there and its four methods are
  // replaced with recorders — which turns every delegation into an exact argument list.
  const { collaborators, imageStore, canvas, events, builders, atlasStores } = facadeFixtures();
  const renderer = createWebglRenderer(canvas, imageStore, graphemesDouble, collaborators);

  // Construction order and the arguments each factory is handed. The atlas store takes
  // (graphemes, imageStore) and the builder (scene, atlasStore, imageStore) — three distinct objects,
  // so a rotation or a repeat is visible.
  assert.strictEqual(events.length, 3);
  assert.deepStrictEqual(events[0], ['createAtlasStore', graphemesDouble, imageStore]);
  assert.strictEqual(events[1][0], 'createBufferBuilder');
  const scene = events[1][1];
  assert.strictEqual(typeof scene.alpha, 'object', 'the first builder argument is the scene');
  assert.strictEqual(events[1][2], atlasStores[0], 'the second is the atlas store just built');
  assert.strictEqual(events[1][3], imageStore, 'and the third is the image store');
  assert.deepStrictEqual(events[2], ['resetUpdatedImages'], 'the dirty set is cleared LAST');
  assert.strictEqual(scene.canvas, canvas, 'and the scene was built from the canvas');

  renderer.updateTextures(['n7']);
  const core = builders[0].updateCalls[0][0];
  assert.strictEqual(typeof core.render, 'function', 'the core came back through the builder');
  // The upload happens BEFORE the store's dirty set is cleared. Only an ordered log shows this; two
  // counters read `1` either way.
  assert.deepStrictEqual(events.slice(3).map(entry => entry[0]),
    ['updateImageTextures', 'imagesUpdated']);

  const calls = [];
  const marker = { tag: 'FLOAT-ANSWER' };
  core.render = (...args) => { calls.push(['render', ...args]); };
  core.getPixels = (...args) => { calls.push(['getPixels', ...args]); return 'PIXELS'; };
  core.drawShadowCanvas = (...args) => { calls.push(['drawShadowCanvas', ...args]); return 'PIXEL'; };
  core.isFloatingPointSupported = (...args) => {
    calls.push(['isFloatingPointSupported', ...args]);
    return marker;
  };
  core.clearFramebuffers = (...args) => { calls.push(['clearFramebuffers', ...args]); };
  core.finish = (...args) => { calls.push(['finish', ...args]); };

  // Distinct sentinels on the three atlas slots, so their ORDER in the argument list is observable.
  scene.textAtlas = { tag: 'TEXT' };
  scene.fontIconAtlas = { tag: 'ICON' };
  scene.imageAtlases = { tag: 'IMAGES' };

  const view = { tag: 'view' };
  const overview = { tag: 'overview' };
  const options = { _rendering: { disableFloatTexture: 'DISABLE-FLAG' } };
  const floatData = { tag: 'floatData' };

  renderer.draw(view, overview, options, 'VIEW-LAYERS-ONLY', floatData, 'MODE');
  assert.deepStrictEqual(calls, [
    ['isFloatingPointSupported', 'DISABLE-FLAG'],
    ['render', view, overview, { tag: 'TEXT' }, { tag: 'ICON' }, { tag: 'IMAGES' },
      options, 'VIEW-LAYERS-ONLY', floatData, marker, 'MODE'],
  ], 'ten arguments in exactly that order, with the capability resolved here and passed through');
  assert.strictEqual(calls[1][3], scene.textAtlas, 'the text atlas is third, by identity');
  assert.strictEqual(calls[1][4], scene.fontIconAtlas, 'the icon atlas fourth');
  assert.strictEqual(calls[1][5], scene.imageAtlases, 'the image atlases fifth');

  calls.length = 0;
  const returned = renderer.getPixels(view, overview, options, 'VIEW-LAYERS-ONLY', floatData);
  assert.strictEqual(returned, 'PIXELS', 'and the core\u2019s answer is returned unchanged');
  assert.deepStrictEqual(calls, [
    ['isFloatingPointSupported', 'DISABLE-FLAG'],
    ['getPixels', view, overview, { tag: 'TEXT' }, { tag: 'ICON' }, { tag: 'IMAGES' },
      options, 'VIEW-LAYERS-ONLY', floatData, marker],
  ], 'NINE arguments — `draw` minus the mode, because the core forces a full redraw itself');

  calls.length = 0;
  assert.strictEqual(renderer.drawShadowCanvas('X', 'Y'), 'PIXEL');
  assert.deepStrictEqual(calls, [['drawShadowCanvas', 'X', 'Y']], 'x first, y second');

  calls.length = 0;
  assert.strictEqual(renderer.isFloatingPointSupported('OPT-OUT'), marker);
  assert.deepStrictEqual(calls, [['isFloatingPointSupported', 'OPT-OUT']]);

  calls.length = 0;
  renderer.clearFramebuffers();
  assert.deepStrictEqual(calls, [['clearFramebuffers']]);

  // `shutdownAndReset` is `finish()` with NO argument, then a fresh build — the cheap path.
  calls.length = 0;
  events.length = 0;
  renderer.shutdownAndReset();
  assert.deepStrictEqual(calls, [['finish']], 'no flag: the programs stay');
  assert.deepStrictEqual(events.map(entry => entry[0]),
    ['createAtlasStore', 'createBufferBuilder', 'resetUpdatedImages'],
    'and the teardown comes first, then the rebuild');

  // `destroy` is `finish(true)` and then drops all four references. The recorders are still on the OLD
  // core, so a `destroy` that kept its reference would be caught by them; the current core is the one
  // built by the reset, so it is re-instrumented first.
  renderer.updateTextures([]);
  const liveCore = builders[1].updateCalls[0][0];
  const liveCalls = [];
  liveCore.finish = (...args) => { liveCalls.push(['finish', ...args]); };
  liveCore.clearFramebuffers = () => { liveCalls.push(['clearFramebuffers']); };
  renderer.destroy();
  assert.deepStrictEqual(liveCalls, [['finish', true]], 'the DESTRUCTIVE level');
  assert.throws(() => renderer.clearFramebuffers(), /null/,
    'and the core reference itself is dropped, not merely finished');
  assert.deepStrictEqual(liveCalls, [['finish', true]], 'so nothing reached the old core afterwards');
}
console.log('suite-webgl: renderer facade ok');
console.log('suite-webgl: all assertions passed');
