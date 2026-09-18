/**
 * Compiling and linking the GLSL programs, and resetting the GL state afterwards.
 *
 * Artifact provenance (24170-24175, 24176-24182, 24209-24219, 24220-24229):
 *
 *   `$I` -> `linkShaderPair`   `tE` -> `resetGlBindings`
 *   `nE` -> `compileShader`    `oE` -> `linkProgram`
 *
 * These four live in artifact region 24000-25999 rather than 26000-27999, but every one of the five
 * shader programs needs them, so they are ported here as that region's prerequisite. Small, pure, and
 * with no dependency of their own beyond the generated source table.
 *
 * ### Both failure paths delete before throwing
 * `compileShader` and `linkProgram` each read the info log, delete the object, and only then throw.
 * The ordering matters: `getShaderInfoLog` on a deleted shader returns nothing useful, and leaking a
 * failed shader on a context that is about to be reported as broken makes the leak the harder problem
 * to see. Both messages carry the driver's log, which is the only diagnostic a GLSL failure gives.
 */
import { SHADER_SOURCES } from '../data/shaderSources.js';

/**
 * Compiles one shader from the generated source table.
 *
 * The sources are base64-encoded — see `data/shaderSources.js` for why they are kept that way — so
 * this decodes with `atob` before handing the GLSL to the driver.
 *
 * An unknown name yields `undefined` from the table and `atob(undefined)` throws a `DOMException`
 * rather than a useful error. Left as found: every caller passes a literal, so a bad name is a typo
 * caught the first time the shader is built rather than a runtime condition to defend against.
 *
 * @param {WebGLRenderingContext} gl
 * @param {string} name a key of `SHADER_SOURCES`
 * @param {number} type `gl.VERTEX_SHADER` or `gl.FRAGMENT_SHADER`
 * @returns {WebGLShader}
 */
export function compileShader(gl, name, type) {
  const shader = gl.createShader(type);
  const source = atob(SHADER_SOURCES[name]);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Error in shader: ${log}`);
  }
  return shader;
}

/**
 * Attaches a list of shaders to a new program and links it.
 *
 * @param {WebGLRenderingContext} gl
 * @param {WebGLShader[]} shaders
 * @returns {WebGLProgram}
 */
export function linkProgram(gl, shaders) {
  const program = gl.createProgram();
  for (let index = 0; index < shaders.length; ++index) {
    gl.attachShader(program, shaders[index]);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    // No space before the log, matching the artifact; the shader message above has one.
    throw new Error(`Error in program linking:${log}`);
  }
  return program;
}

/**
 * Links a vertex/fragment pair and records both on the program object.
 *
 * The two shaders are stored as `program.vertexShader` and `program.fragmentShader`, which is how the
 * renderer core later finds them to delete: it deletes programs off the GL object, and the shaders
 * hang off the programs. Nothing else reads them.
 *
 * @param {WebGLRenderingContext} gl
 * @param {WebGLShader} vertexShader
 * @param {WebGLShader} fragmentShader
 * @returns {WebGLProgram} with `vertexShader` and `fragmentShader` attached
 */
export function linkShaderPair(gl, vertexShader, fragmentShader) {
  const program = linkProgram(gl, [vertexShader, fragmentShader]);
  program.vertexShader = vertexShader;
  program.fragmentShader = fragmentShader;
  return program;
}

/**
 * Selects a program and clears every buffer and target binding.
 *
 * Each shader wrapper's `finish` calls this. The point is not tidiness: a shader that leaves its
 * vertex buffer bound leaves the *next* shader's attribute pointers reading from it, which produces
 * geometry from the wrong primitive rather than an error. Clearing on the way out means each shader
 * can assume nothing about what ran before it.
 *
 * `useProgram` first looks redundant when everything else is being unbound, and is not: the buffer
 * unbinding applies to whatever program is current, so selecting the one being finished is what makes
 * this shader's state the state that gets cleared.
 */
export function resetGlBindings(gl, program) {
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
