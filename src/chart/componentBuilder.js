/**
 * Builds a single component: its canvas, its image store, its controller, and the frame loop that
 * drives it.
 *
 * Artifact provenance (28401-28526): `RS` -> `buildComponent`, `BS` -> the tab-index counter.
 *
 * This is the last step of the creation pipeline. By the time it is called, the definition has been
 * normalised, a renderer has been chosen and the target element resolved; what remains is to make
 * the DOM real and wire the controller to it. It returns the three things the rest of the pipeline
 * needs: the canvas element, the public API, and the private API.
 *
 * DEVIATION (matching `componentFactory.js` and `componentInstantiation.js`): the three controllers this
 * reaches into are taken as **injected functions rather than imports**. When this was written none of them
 * was ported; all three now are, and the injection stays for one of them on purpose:
 *
 *  - the timebar controller (`Rk`) is `timebarComponent.js` and the WebGL renderer (`LS`) is
 *    `webglRenderer.js` — both could now be imported, and the only reason they are not is that changing
 *    the wiring would alter behaviour with no test standing behind the change;
 *  - the chart controller (`VI`) **has no single counterpart to import.** It is ported as eight slices,
 *    and deliberately has no facade module, because its two API object literals name ten bindings whose
 *    declarations are destroyed in the artifact. See the DECISION in `GAPS.md`. So this seam is the honest
 *    shape for it, not a placeholder.
 *
 * The parameter list below is worth reading as evidence in its own right: `createChartController(id,
 * imageStore, canvasApi, webglRenderer, graphemes)` was derived here from the call site, independently of
 * the later work on `VI` itself, and it is what confirmed that `VI`'s fourth parameter is the renderer
 * rather than a canvas factory.
 */

import { createImageStore, defaultImageFactory } from '../export/imageStore.js';
import { createGraphemeCache } from '../core/unicode.js';
import { sizeCanvasToContainer } from '../core/canvasSizing.js';
import { requestFrame, cancelFrame } from './coreUtils.js';
import { webglSupported } from '../core/webglSupport.js';
import {
  getBrowserFontState, applyFont, setBrowserMinimumFontSize, setMinimumFontChecked,
} from './textMeasurement.js';
import { installInternalApiHandle } from './apiHandle.js';

/**
 * Next tab index to hand out, shared across every component on the page.
 *
 * Starts at a deliberately high number so component canvases sort *after* whatever the host page
 * already has in its tab order, rather than interleaving with it. Monotonic and never reused: two
 * components must not share a tab index, and a destroyed component's index is not recycled because
 * doing so would silently reorder the survivors.
 */
const FIRST_TAB_INDEX = 8888;
let nextTabIndex = FIRST_TAB_INDEX;

/**
 * Resets the counter. Test-only; nothing in the pipeline calls it.
 *
 * Seeded from `FIRST_TAB_INDEX` rather than repeating the literal. When it carried its own copy,
 * mutating the initial declaration was undetectable: every test reset the counter first, so the
 * declaration's value never reached an assertion.
 */
export function resetTabIndex() {
  nextTabIndex = FIRST_TAB_INDEX;
}

/** The probe used to find the browser's minimum font size, and the range it searches. */
const FONT_PROBE_TEXT = 'Hello';
const FONT_PROBE_CANVAS_SIZE = 100;
const FONT_PROBE_MAX_SIZE = 30;

/**
 * @param {object} definition normalised definition: `{ id, type, containerElement, elementToReplace }`
 * @param {number} width
 * @param {number} height
 * @param {string} imageBaseUrl prefix for relative image URLs
 * @param {boolean} isWebglMode whether the WebGL renderer was selected
 * @param {boolean} forceWebgl fail rather than fall back to canvas
 * @param {Function} resolveCrossOrigin CORS adapter, passed to the image store
 * @param {object} controllers injected, see the module comment
 * @param {Function} controllers.createChartController `(id, imageStore, canvasApi, webgl, graphemes)`
 * @param {Function} controllers.createTimebarController `(id, imageStore, canvasApi)`
 * @param {Function} controllers.createWebglRenderer `(canvas, imageStore, graphemes)`
 * @returns {{element: HTMLCanvasElement, publicApi: object, privateApi: object}}
 */
export function buildComponent(
  definition, width, height, imageBaseUrl, isWebglMode, forceWebgl, resolveCrossOrigin,
  { createChartController, createTimebarController, createWebglRenderer },
) {
  const imageStore = createImageStore(
    defaultImageFactory, false, imageBaseUrl, resolveCrossOrigin,
  );
  const graphemes = createGraphemeCache();
  const id = definition.id;
  let container = definition.containerElement;
  // Captured once, before anything can call `privateSetContainer`. It records how the component
  // was *created*, which is not the same as whether it currently has a container — see
  // `privateGetContainer` below.
  const createdWithContainer = undefined !== container;
  const type = definition.type;
  let frameHandle;
  let elementToReplace = null;
  if (!createdWithContainer) elementToReplace = definition.elementToReplace;
  let isRightToLeft = false;
  if (container || elementToReplace) {
    isRightToLeft = 'rtl' === window.getComputedStyle(container || elementToReplace).direction;
  }

  /**
   * Makes a canvas and attaches a 2D context to it as `context2d`.
   *
   * Handed to the controller as its canvas factory, so every off-screen canvas the component needs
   * later comes from here and inherits the same two behaviours:
   *
   * - **In WebGL mode the 2D context comes from a throwaway canvas**, not from the one returned.
   *   The returned canvas belongs to WebGL and cannot also carry a 2D context — asking for one
   *   would fail — but callers still expect `context2d` to be usable for measuring text. So they
   *   get a context onto a different, discarded canvas: fine for measurement, useless for drawing,
   *   which is exactly the contract in WebGL mode.
   * - **A right-to-left canvas is briefly attached to the document.** Direction only resolves for
   *   an element in the tree, so the canvas is appended and hidden. It is never removed, so each
   *   RTL canvas leaks one hidden node — transcribed as found; see GAPS.md.
   *
   * Note `width`/`height` are assigned **after** the context is taken, and in the order height then
   * width. Setting either resets a canvas's drawing state, so the order matters to anything that
   * configured the context in between; nothing here does, but the sequence is preserved.
   */
  function makeCanvas(canvasWidth, canvasHeight, applyDirection, contextAttributes) {
    const canvas = document.createElement('canvas');
    if (applyDirection && isRightToLeft) {
      canvas.dir = 'rtl';
      document.body.appendChild(canvas);
      canvas.style.display = 'none';
    }
    let context;
    if (isWebglMode) {
      context = document.createElement('canvas').getContext('2d');
    } else {
      context = canvas.getContext('2d', contextAttributes);
    }
    canvas.context2d = context;
    canvas.height = canvasHeight;
    canvas.width = canvasWidth;
    return canvas;
  }

  /**
   * Finds the smallest font size the browser will actually honour, once per page.
   *
   * Browsers silently clamp very small font sizes, so measuring text at size 1 can return the same
   * width as size 4. The probe walks upwards from 1 until the measured width of a fixed string
   * *changes*, and records the size **one below** that as the minimum — the largest size that was
   * still being clamped.
   *
   * `setMinimumFontChecked(true)` runs unconditionally at the end, even when no change was ever
   * found within the search range. That is deliberate: if 30 sizes all measure identically
   * something is badly wrong with the context, and re-probing on every component would not fix it.
   * In that case no minimum is recorded and the default of 1 stands.
   */
  function probeMinimumFontSize() {
    if (!getBrowserFontState().minimumFontChecked) {
      const probeContext = makeCanvas(FONT_PROBE_CANVAS_SIZE, FONT_PROBE_CANVAS_SIZE).context2d;
      let changed = false;
      const widthAt = (size) => {
        applyFont(probeContext, size);
        return probeContext.measureText(FONT_PROBE_TEXT).width;
      };
      const widthAtOne = widthAt(1);
      let size = 2;
      while (!changed && size < FONT_PROBE_MAX_SIZE) {
        changed = widthAtOne !== widthAt(size);
        if (changed) setBrowserMinimumFontSize(size - 1);
        size++;
      }
      setMinimumFontChecked(true);
    }
  }

  const canvas = makeCanvas(width, height, true);
  canvas.style.display = 'block';
  const context2d = canvas.context2d;
  canvas.setAttribute('id', id);

  let webglRenderer = null;
  if (isWebglMode && 'chart' === type && (webglSupported() || forceWebgl)) {
    webglRenderer = createWebglRenderer(canvas, imageStore, graphemes);
    canvas.webgl = true;
  }
  // Only `forceWebgl` turns a failure into an error. Without it a null renderer is a silent,
  // successful fall back to canvas rendering.
  if (forceWebgl && !webglRenderer) throw new Error('WebGL Failed to start');

  if (container) {
    container.appendChild(canvas);
  } else if (!createdWithContainer) {
    elementToReplace.style.display = 'block';
    elementToReplace.parentNode.replaceChild(canvas, elementToReplace);
  }
  canvas.canvas = true;
  if (canvas.webgl) {
    context2d.webgl = true;
    context2d.webglCanvas = canvas;
  } else {
    context2d.webgl = false;
  }
  sizeCanvasToContainer(canvas, context2d, isWebglMode, !!container);
  probeMinimumFontSize();
  canvas.style.touchAction = 'none';
  canvas.style.outline = 'none';
  canvas.setAttribute('tabindex', `${nextTabIndex++}`);

  /**
   * Returns the container the component is currently mounted in.
   *
   * RECONSTRUCTED (lost declaration, corruption signature 4). The artifact references this as a
   * bare `S` inside the canvas-API object and declares it nowhere. Two surviving call sites pin the
   * semantics precisely, and between them they rule out the obvious alternatives:
   *
   * - `setSize` (28736) rejects a component when `undefined !== privateGetContainer()`, with the
   *   message "cannot be used on components created with the container property";
   * - map mode (19885, 20014) throws when `null === privateGetContainer()`, with the message
   *   "the chart is not on the page".
   *
   * Two *different* sentinels for two *different* conditions, which is what makes `() => container`
   * the answer rather than anything computed. `container` is `undefined` when the component was
   * never given one, and becomes `null` only when `privateSetContainer(null)` clears it — so
   * `undefined` means "never had a container" and `null` means "had one, now detached". A version
   * returning `canvas.parentElement` would collapse both onto `null` and break `setSize`; a version
   * returning `createdWithContainer` would lose the detached case and break map mode.
   */
  function privateGetContainer() {
    return container;
  }

  /**
   * Returns the component's canvas element.
   *
   * RECONSTRUCTED (lost declaration, corruption signature 4), same as above — referenced as a bare
   * `B`. Every consumer treats the result as the live DOM element for input handling: 23340 and
   * 26092 both attach pointer handling to it, and 19730 reads it for geometry. There is exactly one
   * element in scope that fits, and the artifact keeps a second binding (`A`) aliased to the same
   * canvas, so the return value is unambiguous.
   */
  function privateGetElement() {
    return canvas;
  }

  /** Records a new container, and re-reads its text direction. */
  function privateSetContainer(nextContainer) {
    container = nextContainer;
    if (container) {
      isRightToLeft = 'rtl' === window.getComputedStyle(container).direction;
    }
  }

  /**
   * Resizes the canvas and tells the controller.
   *
   * Framebuffers are cleared last, because their size is derived from the canvas and they must be
   * rebuilt against the new dimensions rather than the old.
   */
  function privateInternalSetSize(nextWidth, nextHeight) {
    if ('privateMapSetSize' in privateApi) privateApi.privateMapSetSize(nextWidth, nextHeight);
    canvas.width = nextWidth;
    canvas.height = nextHeight;
    const fillContainer = container && privateApi.privateUseAutoSizing();
    sizeCanvasToContainer(canvas, context2d, isWebglMode, !!fillContainer);
    privateApi.privateSetSize(context2d, nextWidth, nextHeight, !!fillContainer);
    if (webglRenderer) webglRenderer.clearFramebuffers();
  }

  const canvasApi = {
    id: () => id,
    privateGetContainer,
    privateGetElement,
    privateInternalSetSize,
    privateSetContainer,
  };

  const controller = 'chart' === type
    ? createChartController(id, imageStore, canvasApi, webglRenderer, graphemes)
    : createTimebarController(id, imageStore, canvasApi);
  const internal = controller.internal;
  const publicApi = installInternalApiHandle(controller.public, internal.api);
  const privateApi = internal.api;

  /**
   * Sets the cursor on whichever element is actually on top.
   *
   * In map mode a Leaflet container covers the canvas, so setting the cursor on the canvas would
   * have no visible effect. The `'map' in privateApi` guard is what keeps this working for timebars,
   * which have no map at all.
   */
  function setCursor(cursor) {
    let target = canvas;
    if ('map' in privateApi && privateApi.map().isShown()) {
      target = privateApi.privateGetMapContainer();
    }
    target.style.cursor = cursor;
  }

  /** Cancels any pending frame and schedules a fresh one. */
  function scheduleFrame() {
    cancelFrame(frameHandle);
    frameHandle = requestFrame(onFrame);
  }

  /**
   * The frame loop.
   *
   * Re-arms itself from a `finally`, so an exception thrown by the controller's `update` propagates
   * to the caller *and* the loop survives. Losing the loop on a single bad frame would leave a
   * permanently frozen chart, which is far worse than a logged error.
   *
   * The loop stops entirely when the canvas is detached (`!canvas.parentElement`) — the natural
   * end of life for a component whose element was removed, and the only exit.
   *
   * The container-tracking block is why a container-backed component resizes itself. It measures
   * the container's *content* box by subtracting its padding, guards against non-finite and
   * non-positive values, and only calls through when the device-pixel size actually changed — that
   * last check is what stops a resize storm, since `privateInternalSetSize` mutates the canvas the
   * next tick would measure.
   */
  function onFrame(timestamp) {
    if (!canvas.parentElement) return;
    if (container) {
      let contentWidth = container.clientWidth;
      let contentHeight = container.clientHeight;
      const {
        paddingLeft, paddingRight, paddingTop, paddingBottom,
      } = window.getComputedStyle(container);
      contentWidth = contentWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      contentHeight = contentHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      if (Number.isFinite(contentWidth) && Number.isFinite(contentHeight)
        && contentHeight > 0 && contentWidth > 0) {
        const devicePixelWidth = contentWidth * devicePixelRatio;
        const devicePixelHeight = contentHeight * devicePixelRatio;
        if (canvas._currentWidth !== devicePixelWidth
          || canvas._currentHeight !== devicePixelHeight) {
          canvas._currentWidth = devicePixelWidth;
          canvas._currentHeight = devicePixelHeight;
          privateInternalSetSize(contentWidth, contentHeight);
        }
      }
    }
    try {
      privateApi.update(timestamp);
    } finally {
      frameHandle = requestFrame(onFrame);
    }
  }

  privateApi.privateInit(
    context2d, width, height, makeCanvas, setCursor, defaultImageFactory, scheduleFrame,
  );

  privateApi.privateOn('forceRedraw', (event) => {
    privateApi.privateFire('redraw', event);
    privateApi.update();
  });
  frameHandle = requestFrame(onFrame);

  return { element: canvas, publicApi, privateApi };
}
