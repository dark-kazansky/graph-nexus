/**
 * WebGL capability detection.
 *
 * Deciding whether to use WebGL is not just "does the browser have it". A context
 * can be created successfully and still be backed by a software rasteriser — in a
 * virtual machine, or where the GPU is blocklisted — and rendering a large graph
 * through one of those is slower than the plain canvas path. So this probes for the
 * extensions the renderer actually needs, then interrogates the driver and rejects
 * the known-software ones by name.
 *
 * The probe runs once and is cached: creating a WebGL context is expensive, and the
 * answer cannot change during a page's life.
 *
 * Refactored from the minified bundle:
 *   _I -> getWebglContext   iE -> webglDriverInfo
 *   lE -> disableWebgl      uE -> webglSupported
 *   rE/sE/aE -> IN_BROWSER / webglDisabled / probeComplete
 */

/** Context identifiers to try, in order of preference. */
const CONTEXT_NAMES = ['webgl', 'experimental-webgl'];

/**
 * Extensions the renderer depends on. Without all three the WebGL path cannot draw
 * correctly, so its absence counts as "no WebGL" rather than a degraded mode.
 */
const REQUIRED_EXTENSIONS = [
  'OES_standard_derivatives',
  'OES_element_index_uint',
  'ANGLE_instanced_arrays',
];

/** Renderer names that indicate software rasterisation rather than a real GPU. */
const BLOCKED_RENDERERS = [
  'SwiftShader',
  'Microsoft Basic Render Driver',
  'VirtualBox',
  'Parallels',
  'VMware',
];

/** Vendor names that indicate a virtualised GPU. */
const BLOCKED_VENDORS = ['VMware', 'VirtualBox'];

const IN_BROWSER = typeof window !== 'undefined';

/** Set once WebGL has been ruled out, either by probing or explicitly. */
let webglDisabled = false;
/** Set once the probe has run, so its cost is paid at most once. */
let probeComplete = false;

/**
 * First obtainable WebGL context from a canvas, or a falsy value.
 *
 * `getContext` is wrapped because some browsers throw rather than returning null
 * when a context cannot be created.
 *
 * PRECISION: an earlier comment said "or null", which is only true when every attempt
 * throws. Otherwise the last attempt's return value is handed back as-is, so a
 * `getContext` returning `undefined` yields `undefined`. Every caller uses the result
 * in a boolean context, so the distinction has no effect -- recorded because the
 * stronger claim would be wrong. Pinned in `core-webgl-support.mjs`.
 */
export function getWebglContext(canvas, attributes) {
  let context = null;
  for (let at = 0; at < CONTEXT_NAMES.length; at++) {
    try {
      context = canvas.getContext(CONTEXT_NAMES[at], attributes);
    } catch {
      // Try the next name.
    }
    if (context) break;
  }
  return context;
}

/**
 * Driver identity behind a context.
 *
 * The plain `VENDOR` and `RENDERER` parameters are masked by most browsers to a
 * generic string, so the real values are read through `WEBGL_debug_renderer_info`
 * where available. Firefox reports a vendor of `Mozilla` and does not expose the
 * unmasked values, so it is skipped.
 *
 * @returns {{vendor: string, renderer: string, version: string}}
 */
export function webglDriverInfo(context) {
  const version = context.getParameter(context.VERSION);
  let vendor = context.getParameter(context.VENDOR);
  let renderer = context.getParameter(context.RENDERER);

  if (vendor !== 'Mozilla') {
    const debugInfo = context.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      vendor = context.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
      renderer = context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
    }
  }

  return { vendor, renderer, version };
}

/**
 * Rules WebGL out for the rest of the session.
 *
 * Called when creating a WebGL component actually failed, so the canvas fallback is
 * used from then on rather than retried per component.
 */
export function disableWebgl() {
  webglDisabled = true;
}

/**
 * Whether the WebGL renderer should be used.
 *
 * TWO CORRUPTIONS FIXED (GAPS.md §2). Both blocklist tests had their `some` callback
 * parameter replaced by the enclosing array:
 *
 *   `n.some(t => o.indexOf(n) > -1)`  ->  `o.indexOf(t) > -1`
 *   `e.some(t => i.indexOf(e) > -1)`  ->  `i.indexOf(t) > -1`
 *
 * `String.prototype.indexOf` given an array stringifies it, so both tests were
 * always -1 and the **entire software-renderer blocklist was dead**. Every VM and
 * SwiftShader fallback was reported as WebGL-capable, which is the slow path this
 * check exists to avoid. The fix is unambiguous: a `some` callback's parameter is the
 * element, and the only sensible test is whether the driver string contains it.
 *
 * DELIBERATE TIDY (GAPS.md §4): the artifact accumulated the extension check with
 * `t = t && n[o[i]]`, so a missing extension made it return `undefined` rather than
 * `false`. Both are falsy and every caller uses it in a boolean context, so this
 * returns a real boolean.
 */
export function webglSupported() {
  if (probeComplete) return !webglDisabled;
  if (!IN_BROWSER) return !webglDisabled;

  // A file:// page cannot load the shaders, so WebGL is unusable there.
  let usable = document.location.protocol !== 'file:';

  let context = getWebglContext(document.createElement('canvas'), {
    // Refuse a context the browser already knows will perform badly.
    failIfMajorPerformanceCaveat: true,
  });
  usable = usable && !!context;

  if (usable) {
    const available = {};
    const supported = context.getSupportedExtensions();
    for (let at = 0; at < supported.length; at++) available[supported[at]] = true;
    for (let at = 0; usable && at < REQUIRED_EXTENSIONS.length; at++) {
      usable = usable && !!available[REQUIRED_EXTENSIONS[at]];
    }
  }

  if (usable) {
    const { vendor, renderer } = webglDriverInfo(context);
    // Only judged when both are known; an unidentifiable driver is given the
    // benefit of the doubt.
    if (vendor && renderer) {
      usable = !(
        BLOCKED_VENDORS.some(blocked => vendor.indexOf(blocked) > -1) ||
        BLOCKED_RENDERERS.some(blocked => renderer.indexOf(blocked) > -1)
      );
    }
  }

  // Released promptly: an unused context still holds GPU resources.
  context = null;

  webglDisabled = webglDisabled || !usable;
  probeComplete = true;

  // NOTE (pinned in `core-webgl-support.mjs`): this returns `usable`, NOT `!webglDisabled`. The two differ
  // in exactly one case -- `disableWebgl()` called before the first probe. That call sets the flag, the
  // probe then succeeds, and this line reports `true` while the flag stays `true`; every later call takes
  // the cached branch and reports `false`. So the first answer contradicts the ones after it.
  //
  // Unreachable in practice: `disableWebgl` is called when creating a WebGL component has already failed,
  // which is necessarily after a probe. Transcribed as found rather than changed to `!webglDisabled`,
  // since that would be a behaviour change on no evidence.
  return usable;
}

/** Test seam: forgets the cached probe result. */
export function resetWebglProbe() {
  webglDisabled = false;
  probeComplete = false;
}
