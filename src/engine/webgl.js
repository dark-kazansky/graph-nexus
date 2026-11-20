/**
 * Graph Nexus WebGL layer. Original code.
 *
 * Sits under the 2D canvas and draws the bulk geometry — link lines and node
 * bodies (circles and boxes with an optional border, anti-aliased in the
 * fragment shader). Everything else (arrowheads, labels, glyphs, halos,
 * decorations) stays on the 2D canvas above it. Buffers are rebuilt each
 * frame, which is fine for tens of thousands of items.
 *
 * Ordered mode (the 3D view): primitives draw in submission order instead of
 * halos / lines / discs passes, so a depth-sorted scene interleaves correctly.
 * Each buffer is still uploaded once; the order is a list of draw ranges.
 */

const DISC_VS = `
attribute vec2 a_corner; attribute vec2 a_center; attribute vec2 a_half;
attribute vec4 a_fill; attribute vec4 a_border; attribute vec3 a_extra; // bw, box, alpha
uniform vec2 u_size;
varying vec2 v_local; varying vec2 v_half; varying vec4 v_fill; varying vec4 v_border; varying vec3 v_extra;
void main() {
  vec2 grown = a_half + 1.0;
  vec2 pos = a_center + a_corner * grown;
  v_local = a_corner * grown; v_half = a_half; v_fill = a_fill; v_border = a_border; v_extra = a_extra;
  gl_Position = vec4(pos / u_size * 2.0 - 1.0, 0.0, 1.0) * vec4(1.0, -1.0, 1.0, 1.0);
}`;

const DISC_FS = `
precision mediump float;
uniform float u_shade; // 1: light round bodies like spheres (3D view)
varying vec2 v_local; varying vec2 v_half; varying vec4 v_fill; varying vec4 v_border; varying vec3 v_extra;
void main() {
  float outer = v_extra.y > 0.5
    ? max(abs(v_local.x) - v_half.x, abs(v_local.y) - v_half.y)
    : length(v_local) - v_half.x;
  float coverage = clamp(0.5 - outer, 0.0, 1.0);
  if (coverage <= 0.0) discard;
  bool border = v_extra.x > 0.0 && outer > -v_extra.x;
  vec4 col = border ? v_border : v_fill;
  if (u_shade > 0.5 && v_extra.y < 0.5 && !border) {
    // Same look as the canvas path: top-left highlight, darker rim.
    vec2 q = v_local / max(v_half.x - v_extra.x, 1.0);
    float glow = 1.0 - smoothstep(0.0, 0.95, length(q - vec2(-0.35, -0.4)));
    float rim = smoothstep(0.6, 1.0, length(q));
    col.rgb = mix(col.rgb, vec3(1.0), glow * 0.5) * (1.0 - rim * 0.38);
  }
  gl_FragColor = vec4(col.rgb, col.a * coverage * v_extra.z);
}`;

const LINE_VS = `
attribute vec2 a_pos; attribute vec4 a_color;
uniform vec2 u_size;
varying vec4 v_color;
void main() {
  v_color = a_color;
  gl_Position = vec4(a_pos / u_size * 2.0 - 1.0, 0.0, 1.0) * vec4(1.0, -1.0, 1.0, 1.0);
}`;

const LINE_FS = `
precision mediump float;
varying vec4 v_color;
void main() { gl_FragColor = v_color; }`;

function compile(gl, vs, fs) {
  const prog = gl.createProgram();
  [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(prog, sh);
  });
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  return prog;
}

/** CSS colour -> [r, g, b, a] in 0..1, normalised through a 2D context and cached. */
const colourCache = new Map();
let probe = null;
export function parseColour(css) {
  if (css == null) return [0, 0, 0, 0];
  if (Array.isArray(css)) return css;
  if (colourCache.has(css)) return colourCache.get(css);
  if (!probe) probe = document.createElement('canvas').getContext('2d');
  probe.fillStyle = '#000000';
  probe.fillStyle = css;
  const v = probe.fillStyle;
  let out;
  if (v[0] === '#') out = [parseInt(v.slice(1, 3), 16) / 255, parseInt(v.slice(3, 5), 16) / 255, parseInt(v.slice(5, 7), 16) / 255, 1];
  else {
    const m = v.match(/[\d.]+/g).map(Number);
    out = [m[0] / 255, m[1] / 255, m[2] / 255, m[3] ?? 1];
  }
  colourCache.set(css, out);
  return out;
}

/** A growable float buffer: `a` holds the data, `n` how many floats are in use. */
const stream = () => ({ a: new Float32Array(4096), n: 0 });
/** Ensures room for `k` more floats; returns the (possibly new) backing array. */
function reserve(s, k) {
  if (s.n + k > s.a.length) {
    const next = new Float32Array(Math.max(s.a.length * 2, s.n + k));
    next.set(s.a.subarray(0, s.n));
    s.a = next;
  }
  return s.a;
}
const used = s => s.a.subarray(0, s.n);
const QUAD_X = [-1, 1, 1, -1, 1, -1];
const QUAD_Y = [-1, -1, 1, -1, 1, 1];
const NO_FILL = [0, 0, 0, 0];

/**
 * @returns {object|null} { canvas, begin(size, background), disc(..), line(..), flush(), destroy() }
 *   or null when WebGL is unavailable.
 */
export function createGLLayer(container, overlay) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { premultipliedAlpha: false, antialias: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  let disc;
  let line;
  try {
    disc = compile(gl, DISC_VS, DISC_FS);
    line = compile(gl, LINE_VS, LINE_FS);
  } catch {
    return null;
  }
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', zIndex: '0', pointerEvents: 'none' });
  container.insertBefore(canvas, overlay);
  Object.assign(overlay.style, { position: 'relative', zIndex: '1' });

  const buffer = gl.createBuffer();
  const lineBuffer = gl.createBuffer();
  // Vertex streams: grow-only Float32Arrays reused across frames (no per-frame garbage).
  const rings = stream(); // halos: drawn first, under links
  const discs = stream();
  const lines = stream();
  let size = { w: 1, h: 1 };
  let ordered = false;
  let shade = 0;
  let runs = []; // ordered mode: [{ kind: 'disc' | 'line', start, count }] in vertices
  const DISC_STRIDE = 17;
  const LINE_STRIDE = 6;
  const uniform = {
    discSize: gl.getUniformLocation(disc, 'u_size'),
    discShade: gl.getUniformLocation(disc, 'u_shade'),
    lineSize: gl.getUniformLocation(line, 'u_size'),
  };
  /** Six corners of a quad, each a full disc vertex (corner, centre, half, fill, border, extra). */
  function quad(out, x, y, hw, hh, f, b, bw, box, alpha) {
    const a = reserve(out, 6 * DISC_STRIDE);
    let i = out.n;
    for (let k = 0; k < 6; k++) {
      a[i++] = QUAD_X[k]; a[i++] = QUAD_Y[k]; a[i++] = x; a[i++] = y; a[i++] = hw; a[i++] = hh;
      a[i++] = f[0]; a[i++] = f[1]; a[i++] = f[2]; a[i++] = f[3];
      a[i++] = b[0]; a[i++] = b[1]; a[i++] = b[2]; a[i++] = b[3];
      a[i++] = bw; a[i++] = box; a[i++] = alpha;
    }
    out.n = i;
  }
  function mark(kind, start) {
    if (!ordered) return;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.count += 6;
    else runs.push({ kind, start, count: 6 });
  }

  const attr = (prog, name) => gl.getAttribLocation(prog, name);
  function bindAttrs(prog, layout, stride) {
    let offset = 0;
    layout.forEach(([name, n]) => {
      const loc = attr(prog, name);
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, offset * 4);
      }
      offset += n;
    });
  }

  return {
    canvas,
    gl,
    /** `inOrder`: draw primitives in submission order (3D depth sort) rather than in passes. */
    begin(viewSize, background, inOrder = false, sphereShading = false) {
      size = viewSize;
      ordered = inOrder;
      shade = sphereShading ? 1 : 0;
      runs = [];
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(viewSize.w * dpr);
      const h = Math.round(viewSize.h * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      const bg = parseColour(background || '#ffffff');
      gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
      gl.clear(gl.COLOR_BUFFER_BIT);
      rings.n = 0;
      discs.n = 0;
      lines.n = 0;
    },
    /** A node body: centre, half extents (px), box?, fill, border colour, border width (px), alpha. */
    disc(x, y, hw, hh, box, fill, border, bw, alpha = 1) {
      const f = parseColour(fill);
      const b = parseColour(border || fill);
      mark('disc', discs.n / DISC_STRIDE);
      quad(discs, x, y, hw + bw, hh + bw, f, b, bw, box ? 1 : 0, alpha);
    },
    /** A halo ring centred at (x, y): radius to the ring's centre line, width w (px). */
    ring(x, y, radius, w, colour, alpha = 1) {
      const c = parseColour(colour);
      const half = radius + w / 2;
      // Ordered mode keeps halos in the disc stream (same program) so they stay in sequence.
      const out = ordered ? discs : rings;
      mark('disc', discs.n / DISC_STRIDE);
      quad(out, x, y, half, half, NO_FILL, c, w, 0, alpha);
    },
    /** A straight segment of width `w` px, colour c1 at the start fading to c2 at the end. */
    line(x1, y1, x2, y2, w, c1, c2, alpha = 1) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * (w / 2);
      const ny = (dx / len) * (w / 2);
      const a = parseColour(c1);
      const b = parseColour(c2 || c1);
      mark('line', lines.n / LINE_STRIDE);
      const out = reserve(lines, 6 * LINE_STRIDE);
      let i = lines.n;
      const vert = (px, py, c) => { out[i++] = px; out[i++] = py; out[i++] = c[0]; out[i++] = c[1]; out[i++] = c[2]; out[i++] = c[3] * alpha; };
      vert(x1 + nx, y1 + ny, a); vert(x1 - nx, y1 - ny, a); vert(x2 - nx, y2 - ny, b);
      vert(x1 + nx, y1 + ny, a); vert(x2 - nx, y2 - ny, b); vert(x2 + nx, y2 + ny, b);
      lines.n = i;
    },
    flush() {
      gl.useProgram(disc);
      gl.uniform1f(uniform.discShade, shade);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const drawDiscs = data => {
        gl.useProgram(disc);
        gl.uniform2f(uniform.discSize, size.w, size.h);
        gl.bufferData(gl.ARRAY_BUFFER, used(data), gl.STREAM_DRAW);
        bindAttrs(disc, [['a_corner', 2], ['a_center', 2], ['a_half', 2], ['a_fill', 4], ['a_border', 4], ['a_extra', 3]], 17);
        gl.drawArrays(gl.TRIANGLES, 0, data.n / 17);
      };
      if (ordered) {
        const discLoc = uniform.discSize;
        const lineLoc = uniform.lineSize;
        gl.bufferData(gl.ARRAY_BUFFER, used(discs), gl.STREAM_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, used(lines), gl.STREAM_DRAW);
        // ponytail: one draw call per run; a far-to-near scene alternates often, so
        // big 3D charts make thousands of calls. Depth-buffered discs are the upgrade.
        runs.forEach(run => {
          if (run.kind === 'disc') {
            gl.useProgram(disc);
            gl.uniform2f(discLoc, size.w, size.h);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            bindAttrs(disc, [['a_corner', 2], ['a_center', 2], ['a_half', 2], ['a_fill', 4], ['a_border', 4], ['a_extra', 3]], DISC_STRIDE);
          } else {
            gl.useProgram(line);
            gl.uniform2f(lineLoc, size.w, size.h);
            gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
            bindAttrs(line, [['a_pos', 2], ['a_color', 4]], LINE_STRIDE);
          }
          gl.drawArrays(gl.TRIANGLES, run.start, run.count);
        });
        return;
      }
      if (rings.n) drawDiscs(rings);
      if (lines.n) {
        gl.useProgram(line);
        gl.uniform2f(uniform.lineSize, size.w, size.h);
        gl.bufferData(gl.ARRAY_BUFFER, used(lines), gl.STREAM_DRAW);
        bindAttrs(line, [['a_pos', 2], ['a_color', 4]], 6);
        gl.drawArrays(gl.TRIANGLES, 0, lines.n / 6);
      }
      if (discs.n) drawDiscs(discs);
    },
    /** Counts from the last frame, for tests. */
    stats: () => ({ rings: rings.n / (6 * 17), discs: discs.n / (6 * 17), segments: lines.n / (6 * 6) }),
    destroyed: false,
    destroy() {
      this.destroyed = true;
      canvas.remove();
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    },
  };
}
