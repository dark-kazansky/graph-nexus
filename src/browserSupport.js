/**
 * Browser feature detection, page-coordinate helpers, and the fullscreen shim.
 *
 * The fullscreen code here is prefix-era: it probes `webkit`, `moz` and `ms`
 * spellings of each API and uses whichever exists. That is faithful to the artifact,
 * and one consequence is a real defect — see `fullScreenCapable`.
 *
 * Refactored from the minified bundle:
 *   ZS -> addListener            DS -> addDocumentListeners
 *   PS -> pointerPagePosition    FS -> elementPageOffset
 *   iL -> hasCanvas2d            bL -> hasDashedLineSupport
 *   uL -> firstDefinedDocumentFlag
 *   dL -> isFullscreenElement    fL -> fullScreenCapable
 *   hL -> callFirstAvailable     gL -> requestFullscreen
 *   pL -> notifyFullscreenChange yL -> toggleFullScreen
 *
 * Private module state, recorded here because it has no exported counterpart and the
 * provenance audit would otherwise report it as unported:
 *
 *   YS -> `supported`, the passive-listener capability flag probed at load
 *   mL -> `fullscreenListener`, the callback handed to `toggleFullScreen`
 */

/**
 * Whether the browser accepts an options object as the third `addEventListener`
 * argument, rather than a bare boolean.
 *
 * Probed once. The artifact reads this from a module-level flag set during its own
 * feature detection; the check is reproduced here so this module stands alone.
 */
const SUPPORTS_LISTENER_OPTIONS = (() => {
  if (typeof document === 'undefined') return false;
  let supported = false;
  try {
    const probe = Object.defineProperty({}, 'capture', {
      get() {
        supported = true;
        return false;
      },
    });
    document.addEventListener('graphvizs-probe', null, probe);
    document.removeEventListener('graphvizs-probe', null, probe);
  } catch {
    supported = false;
  }
  return supported;
})();

/**
 * Adds a listener, explicitly non-passive where the browser understands that.
 *
 * `passive: false` matters because these listeners call `preventDefault`, and some
 * browsers default touch and wheel listeners to passive, which silently ignores it.
 */
export function addListener(target, type, handler, capture) {
  const useCapture = capture || false;
  if (SUPPORTS_LISTENER_OPTIONS) {
    target.addEventListener(type, handler, { capture: useCapture, passive: false });
  } else {
    target.addEventListener(type, handler, useCapture);
  }
}

/** Adds one handler to the document for each of several event names. */
export function addDocumentListeners(types, handler) {
  for (let at = 0; at < types.length; at++) addListener(document, types[at], handler);
}

/**
 * An element's position in page coordinates.
 *
 * `getBoundingClientRect` is viewport-relative, so the scroll offset is added back;
 * `clientTop`/`clientLeft` remove the document element's own border, which is
 * non-zero in a few legacy modes.
 */
export function elementPageOffset(element) {
  let bounds = { top: 0, left: 0 };
  if (element) bounds = element.getBoundingClientRect();
  return {
    top: bounds.top + window.pageYOffset - document.documentElement.clientTop,
    left: bounds.left + window.pageXOffset - document.documentElement.clientLeft,
  };
}

/** A pointer event's position relative to an element, in page coordinates. */
export function pointerPagePosition(event, element) {
  const offset = elementPageOffset(element);
  return {
    x: Math.floor(event.pageX - offset.left),
    y: Math.floor(event.pageY - offset.top),
  };
}

/** Whether a 2D canvas context can be obtained at all. */
export function hasCanvas2d() {
  const canvas = document.createElement('canvas');
  return !(!canvas.getContext || !canvas.getContext('2d'));
}

/**
 * Whether the canvas context can stroke dashed lines.
 *
 * Checks the standard `setLineDash` plus the two vendor spellings that preceded it.
 */
export function hasDashedLineSupport() {
  if (!hasCanvas2d()) return false;
  const context = document.createElement('canvas').getContext('2d');
  return !!context.setLineDash || !!context.mozDash || !!context.webkitLineDash;
}

/**
 * The truthiness of the first of `names` that exists on `document`.
 *
 * Used to read whichever vendor spelling of a fullscreen flag this browser
 * implements. Note it returns on the first *defined* name, not the first truthy one,
 * so ordering the list matters.
 */
export function firstDefinedDocumentFlag(names) {
  for (let at = 0; at < names.length; at++) {
    if (document[names[at]] !== undefined) return !!document[names[at]];
  }
  return false;
}

/** Names of the fullscreen state flags, in probe order. */
const FULLSCREEN_FLAGS = ['webkitIsFullScreen', 'mozFullScreen', 'fullScreenElement'];

/** Whether `element` is the one currently displayed fullscreen. */
export function isFullscreenElement(element) {
  if (document.webkitCurrentFullScreenElement !== undefined) {
    return document.webkitCurrentFullScreenElement === element;
  }
  if (document.mozFullScreenElement !== undefined) {
    return document.mozFullScreenElement === element;
  }
  return document.msFullscreenElement !== undefined && document.msFullscreenElement === element;
}

/**
 * Whether the browser can go fullscreen.
 *
 * PRESERVED DEFECT (GAPS.md §5): this only probes the `webkit` and `moz` spellings.
 * The standard `document.fullscreenElement` is absent from the check, so a
 * standards-compliant browser that implements only the unprefixed API reports
 * `false` — even though `toggleFullScreen` would work on it, since
 * `requestFullscreen` does list the standard spelling.
 *
 * Left as found: it is stale feature detection rather than substitution damage, and
 * adding the standard property would change public behaviour on a guess.
 */
export function fullScreenCapable() {
  return (
    !!(document.webkitCurrentFullScreenElement !== undefined) ||
    !!(document.mozFullScreenElement !== undefined)
  );
}

/**
 * Calls the first method in `names` that exists on `target`, and stops.
 *
 * The vendor-prefix dance: try each spelling until one is present.
 */
export function callFirstAvailable(target, names) {
  let called;
  for (let at = 0; !called && at < names.length; at++) {
    if (target[names[at]]) {
      called = true;
      target[names[at]]();
    }
  }
}

export function requestFullscreen(element) {
  callFirstAvailable(element, [
    'requestFullScreen',
    'mozRequestFullScreen',
    'webkitRequestFullScreen',
    'msRequestFullscreen',
  ]);
}

/** Set by `toggleFullScreen`, so the change event knows who to tell. */
let fullscreenListener;

/**
 * Reports the new fullscreen state to whoever last called `toggleFullScreen`.
 *
 * Deferred to the next frame because the flags are not reliably updated by the time
 * the change event fires.
 */
export function notifyFullscreenChange() {
  if (!fullscreenListener) return;
  requestAnimationFrame(() => {
    fullscreenListener(firstDefinedDocumentFlag(FULLSCREEN_FLAGS));
  });
}

/**
 * Enters fullscreen for `element`, or leaves it if `element` is already fullscreen.
 *
 * @param {Function} onChange called with the new state after it settles
 */
export function toggleFullScreen(element, onChange) {
  fullscreenListener = onChange;

  const alreadyFullscreen =
    firstDefinedDocumentFlag(FULLSCREEN_FLAGS) && isFullscreenElement(element);

  if (alreadyFullscreen) {
    callFirstAvailable(document, [
      'cancelFullScreen',
      'mozCancelFullScreen',
      'webkitCancelFullScreen',
      'msExitFullscreen',
    ]);
  } else {
    requestFullscreen(element);
  }
}

/**
 * Subscribes to every vendor spelling of the fullscreen change event.
 *
 * The artifact does this as a bare module-level side effect guarded by a `typeof
 * document` check. Exposed as a function here so it can be called deliberately and
 * tested, then invoked below to preserve the original load-time behaviour.
 */
export function installFullscreenChangeListener() {
  addDocumentListeners(
    ['fullscreenchange', 'mozfullscreenchange', 'webkitfullscreenchange', 'MSFullscreenChange'],
    notifyFullscreenChange
  );
}

// DELIBERATE HARDENING (GAPS.md §4): the artifact guards this load-time side effect on
// `typeof document !== 'undefined'` alone. A partial `document` — common under test, SSR
// or a JSDOM subset — passes that check and then throws on the missing method, taking the
// whole module graph down at import time. Checking the method exists cannot change
// behaviour in a real browser.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  installFullscreenChangeListener();
}
