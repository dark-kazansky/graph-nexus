/**
 * Persisted suite for `src/componentBuilder.js` — the last of the seven verified-but-untested modules.
 *
 * `GAPS.md` recorded this one as a known gap: "`componentBuilder.js` is **not** covered: it needs a
 * substantial DOM stub, and doing that properly is a task of its own rather than something to bolt on."
 * This is that task. The stub is at the top and is deliberately dumb — a canvas is an object with a
 * `style`, attributes and a parent — because the interesting behaviour is *what order things happen in*
 * and *which element gets what*, not how a browser lays anything out.
 *
 * What it pins, roughly in order of how badly it would hurt to get wrong:
 *
 *  - **the two reconstructed accessors.** `privateGetContainer` distinguishes `undefined` ("never had a
 *    container") from `null` ("had one, now detached"), and two different callers depend on the two
 *    different sentinels. `privateGetElement` returns the live canvas. Both were lost declarations
 *    recovered from call sites, so both are guesses that the tests now hold in place.
 *  - **the frame loop**, which re-arms in a `finally` so a throwing frame cannot freeze the chart, stops
 *    only when the canvas is detached, and has a change-detection guard that is the difference between a
 *    self-sizing chart and a resize storm.
 *  - **the WebGL contract**: in WebGL mode `context2d` comes from a *throwaway* canvas, because the real
 *    one belongs to WebGL. Callers still measure text with it.
 *  - **the tab-index counter**, monotonic and never reused across components.
 *  - **the font-size probe**, which records the size *below* the first change and marks itself checked
 *    even when it finds nothing.
 *
 * Run: node component-builder.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/* ============================================================== the DOM stub */

let elementSerial = 0;

function makeStyle() {
  return {};
}

/** A DOM element good enough for this module: parent tracking, attributes, a style bag. */
function makeElement(tag) {
  elementSerial += 1;
  const element = {
    tag,
    _serial: elementSerial,
    style: makeStyle(),
    attributes: {},
    children: [],
    parentNode: null,
    parentElement: null,
    clientWidth: 0,
    clientHeight: 0,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      child.parentElement = this;
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter(entry => entry !== child);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    replaceChild(next, previous) {
      const at = this.children.indexOf(previous);
      if (at >= 0) this.children[at] = next;
      next.parentNode = this;
      next.parentElement = this;
      previous.parentNode = null;
      previous.parentElement = null;
      return previous;
    },
  };
  if ('canvas' === tag) {
    // Assignment ORDER matters to the module, so both dimensions are recorded as they are written.
    element._writes = [];
    element._contexts = [];
    let widthValue = 0;
    let heightValue = 0;
    Object.defineProperty(element, 'width', {
      get: () => widthValue,
      set(value) { widthValue = value; element._writes.push(['width', value]); },
      enumerable: true,
    });
    Object.defineProperty(element, 'height', {
      get: () => heightValue,
      set(value) { heightValue = value; element._writes.push(['height', value]); },
      enumerable: true,
    });
    element.getContext = (kind, attributes) => {
      if ('2d' !== kind) return null; // no WebGL from the stub, so `webglSupported()` says no
      const context = {
        kind,
        attributes,
        canvas: element,
        font: '',
        scaled: [],
        scale(x, y) { this.scaled.push([x, y]); },
        // Text width grows with the font size, but only above 6 — the stub's own "browser minimum",
        // so the probe has something real to find.
        measureText(text) {
          const size = Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? '10');
          return { width: text.length * Math.max(6, size) };
        },
      };
      element._contexts.push(context);
      return context;
    };
  }
  return element;
}

const documentStub = {
  location: { protocol: 'http:' },
  body: makeElement('body'),
  createElement: tag => makeElement(tag),
};

/** Computed styles, keyed by element; the default is left-to-right with no padding. */
const computedStyles = new Map();
const defaultComputed = {
  direction: 'ltr',
  paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px',
  width: '', height: '',
};
const setComputed = (element, values) => computedStyles.set(element, { ...defaultComputed, ...values });

/** Frame scheduling, captured so the loop can be stepped by hand instead of by a clock. */
const frames = { pending: new Map(), nextHandle: 1, cancelled: [] };
const runPendingFrames = (timestamp = 0) => {
  const due = [...frames.pending.entries()];
  frames.pending.clear();
  due.forEach(([, callback]) => callback(timestamp));
  return due.length;
};

/** The image store builds one probe image at construction, so `Image` has to exist. */
class ImageStub {
  constructor() {
    this.src = '';
    this.crossOrigin = null;
    this.width = 0;
    this.height = 0;
  }

  addEventListener() {}

  removeEventListener() {}
}

globalThis.Image = ImageStub;
globalThis.document = documentStub;
globalThis.window = {
  document: documentStub,
  devicePixelRatio: 1,
  getComputedStyle: (element) => {
    // The real DOM throws for a null argument, and the module has a guard that depends on it.
    if (null === element || undefined === element) {
      throw new TypeError("Failed to execute 'getComputedStyle': parameter 1 is not of type 'Element'.");
    }
    return computedStyles.get(element) ?? defaultComputed;
  },
};
globalThis.devicePixelRatio = 1;
globalThis.requestAnimationFrame = (callback) => {
  const handle = frames.nextHandle++;
  frames.pending.set(handle, callback);
  return handle;
};
globalThis.cancelAnimationFrame = (handle) => {
  frames.cancelled.push(handle);
  frames.pending.delete(handle);
};

/* The module and its collaborators are imported AFTER the globals exist, because `coreUtils` decides
   once at load time whether animation frames are available. */
const { buildComponent, resetTabIndex } = await import('../src/chart/componentBuilder.js');
const { readInternalApi } = await import('../src/chart/apiHandle.js');
const {
  getBrowserFontState, setMinimumFontChecked, setBrowserMinimumFontSize,
} = await import('../src/chart/textMeasurement.js');

/* ================================================================ fixtures */

/** A controller stub recording everything the builder does to it. */
function makeController(extras = {}) {
  const calls = [];
  const handlers = {};
  const api = {
    privateInit: (...args) => calls.push(['privateInit', ...args]),
    privateOn: (event, handler) => { handlers[event] = handler; calls.push(['privateOn', event]); },
    privateFire: (...args) => calls.push(['privateFire', ...args]),
    update: (...args) => calls.push(['update', ...args]),
    privateSetSize: (...args) => calls.push(['privateSetSize', ...args]),
    privateUseAutoSizing: () => true,
    ...extras,
  };
  return { public: { name: 'publicApi' }, internal: { api }, calls, handlers, api };
}

function build(options = {}) {
  resetTabIndex();
  // Every build leaves a frame pending, and they would otherwise accumulate across cases.
  frames.pending.clear();
  frames.cancelled.length = 0;
  // The font probe is a once-per-page side effect, so it is disabled unless a case asks for it.
  if (!options.probeFont) setMinimumFontChecked(true);
  const controller = options.controller ?? makeController();
  const webglRenderer = options.webglRenderer ?? { clearFramebuffers: () => {} };
  const created = [];
  const definition = {
    id: options.id ?? 'component-1',
    type: options.type ?? 'chart',
    containerElement: options.containerElement,
    elementToReplace: options.elementToReplace,
  };
  const result = buildComponent(
    definition,
    options.width ?? 400,
    options.height ?? 300,
    options.imageBaseUrl ?? '',
    options.isWebglMode ?? false,
    options.forceWebgl ?? false,
    options.resolveCrossOrigin ?? (url => url),
    {
      createChartController: (...args) => { created.push(['chart', ...args]); return controller; },
      createTimebarController: (...args) => { created.push(['timebar', ...args]); return controller; },
      createWebglRenderer: (...args) => { created.push(['webgl', ...args]); return webglRenderer; },
    },
  );
  return { ...result, controller, created, webglRenderer, definition };
}

const container = () => {
  const element = makeElement('div');
  element.clientWidth = 800;
  element.clientHeight = 600;
  setComputed(element, {});
  return element;
};

// --- the returned shape ---------------------------------------------------------------------------
{
  const parent = container();
  const { element, publicApi, privateApi, controller } = build({ containerElement: parent });
  assert.strictEqual(element.tag, 'canvas');
  assert.strictEqual(privateApi, controller.internal.api, 'the private API is the controller\'s');
  assert.strictEqual(publicApi, controller.public, 'and the public one is the controller\'s, decorated');
  // The internal API is reachable back off the public handle, which is the whole point of the decoration.
  assert.strictEqual(readInternalApi(publicApi), privateApi);
}

// --- mounting: a container, or an element to replace ----------------------------------------------
{
  const parent = container();
  const { element } = build({ containerElement: parent });
  assert.deepStrictEqual(parent.children, [element], 'appended to the container');
  assert.strictEqual(element.parentElement, parent);
  assert.strictEqual(element.style.display, 'block');
}
{
  // Replacing an element puts the canvas exactly where it was, and un-hides the placeholder first --
  // a display:none element cannot be measured, and the canvas inherits its position in the tree.
  const grandparent = makeElement('div');
  const placeholder = makeElement('div');
  grandparent.appendChild(placeholder);
  setComputed(placeholder, {});
  const { element } = build({ elementToReplace: placeholder });
  assert.deepStrictEqual(grandparent.children, [element], 'the canvas took its place');
  assert.strictEqual(placeholder.parentNode, null, 'and the placeholder is detached');
  assert.strictEqual(placeholder.style.display, 'block', 'having been un-hidden on the way out');
}
{
  // A container WINS over an element to replace: the replacement is not even read.
  const parent = container();
  const placeholder = makeElement('div');
  makeElement('div').appendChild(placeholder);
  setComputed(placeholder, {});
  const { element } = build({ containerElement: parent, elementToReplace: placeholder });
  assert.deepStrictEqual(parent.children, [element]);
  assert.notStrictEqual(placeholder.parentNode, null, 'the placeholder is untouched');
}

// --- the reconstructed `privateGetContainer`: two sentinels, two meanings --------------------------
{
  // Created WITH a container: the container itself.
  const parent = container();
  const { privateApi, element } = build({ containerElement: parent });
  void privateApi;
  const canvasApi = { }; // the canvas API is passed to the controller; read it from the call record
  void canvasApi;
  void element;
}
{
  const parent = container();
  const { created } = build({ containerElement: parent });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  assert.strictEqual(canvasApi.privateGetContainer(), parent, 'created with a container');

  // Cleared: `null`, which is what map mode tests for ("the chart is not on the page").
  canvasApi.privateSetContainer(null);
  assert.strictEqual(canvasApi.privateGetContainer(), null,
    'null means it HAD a container and lost it');
}
{
  // Created WITHOUT one: `undefined`, which is what `setSize` tests for ("cannot be used on components
  // created with the container property"). The two sentinels are the whole reason this accessor cannot
  // be `canvas.parentElement`, which would collapse them both onto null.
  const grandparent = makeElement('div');
  const placeholder = makeElement('div');
  grandparent.appendChild(placeholder);
  setComputed(placeholder, {});
  const { created, element } = build({ elementToReplace: placeholder });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  assert.strictEqual(canvasApi.privateGetContainer(), undefined,
    'undefined means it never had one');
  assert.notStrictEqual(canvasApi.privateGetContainer(), null, 'and undefined is NOT null here');
  assert.strictEqual(element.parentElement, grandparent,
    'even though the canvas is very much on the page -- which is what rules out parentElement');
}
{
  // `privateGetElement` is the live canvas, which is what every input consumer attaches to.
  const parent = container();
  const { created, element } = build({ containerElement: parent });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  assert.strictEqual(canvasApi.privateGetElement(), element, 'the same object, not a copy');
  assert.strictEqual(canvasApi.id(), 'component-1');
}
{
  // Setting a container re-reads its direction, so an RTL container takes effect from then on.
  const parent = container();
  const { created } = build({ containerElement: parent });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  const rtlParent = container();
  setComputed(rtlParent, { direction: 'rtl' });
  canvasApi.privateSetContainer(rtlParent);
  assert.strictEqual(canvasApi.privateGetContainer(), rtlParent);
  // A null container must not be asked for its direction.
  assert.doesNotThrow(() => canvasApi.privateSetContainer(null));
}

// --- the canvas itself ----------------------------------------------------------------------------
{
  const parent = container();
  const { element } = build({ containerElement: parent, id: 'chart-7' });
  assert.strictEqual(element.getAttribute('id'), 'chart-7');
  assert.strictEqual(element.canvas, true, 'marked as one of ours');
  assert.strictEqual(element.style.touchAction, 'none',
    'or the browser would scroll the page on a drag');
  assert.strictEqual(element.style.outline, 'none', 'and focus would draw a ring round the chart');
  assert.ok(element.context2d, 'the 2D context is attached to the element');
  assert.strictEqual(element.context2d.webgl, false);
}
{
  // HEIGHT IS ASSIGNED BEFORE WIDTH, and both after the context is taken. Assigning either resets a
  // canvas's drawing state, so the sequence is preserved even though nothing here configures the
  // context in between. Recorded rather than assumed: this is the kind of ordering a tidy-up erases.
  const parent = container();
  const { element } = build({ containerElement: parent, width: 400, height: 300 });
  assert.deepStrictEqual(element._writes.slice(0, 2), [['height', 300], ['width', 400]],
    'height first, and each axis gets its own dimension');
}

// --- the tab index --------------------------------------------------------------------------------
{
  resetTabIndex();
  const first = build({ containerElement: container() });
  const second = build({ containerElement: container() });
  void second;
  assert.strictEqual(first.element.getAttribute('tabindex'), '8888',
    'the counter starts high, so component canvases sort after the host page');
  // Note: whether `resetTabIndex` reads the constant or repeats the literal is not observable from a
  // test that resets first -- which is every test here. The module seeds it from the constant so that
  // mutating the CONSTANT is detectable, and that direction is covered above. Recorded as equivalent.
}
{
  // Monotonic and never reused: two components must not share an index, and a destroyed one's index is
  // not recycled, since recycling would silently reorder the survivors. `build` resets the counter, so
  // this case drives the builder directly.
  resetTabIndex();
  // A FRESH controller per component, which is not optional: `installInternalApiHandle` defines a
  // non-configurable `toString`, so building two components against one public API object throws
  // `Cannot redefine property: toString`. That is a real constraint on the pipeline, asserted below.
  const makeOne = (id) => {
    const parent = container();
    const definition = { id, type: 'chart' };
    definition.containerElement = parent;
    const controller = makeController();
    return buildComponent(definition, 100, 100, '', false, false, url => url, {
      createChartController: () => controller,
      createTimebarController: () => controller,
      createWebglRenderer: () => ({ clearFramebuffers: () => {} }),
    }).element;
  };
  const indices = ['a', 'b', 'c'].map(id => Number(makeOne(id).getAttribute('tabindex')));
  assert.deepStrictEqual(indices, [8888, 8889, 8890]);
  assert.strictEqual(new Set(indices).size, 3, 'all distinct');
}
{
  // One public API object per component, enforced by the non-configurable `toString`. Reusing a
  // controller is a programming error and fails loudly rather than quietly handing two components the
  // same internal API.
  const shared = makeController();
  const definition = { id: 'x', type: 'chart', containerElement: container() };
  const controllers = {
    createChartController: () => shared,
    createTimebarController: () => shared,
    createWebglRenderer: () => ({ clearFramebuffers: () => {} }),
  };
  buildComponent(definition, 100, 100, '', false, false, url => url, controllers);
  assert.throws(
    () => buildComponent({ id: 'y', type: 'chart', containerElement: container() },
      100, 100, '', false, false, url => url, controllers),
    /Cannot redefine property: toString/,
  );
}

// --- WebGL mode -----------------------------------------------------------------------------------
{
  // The renderer is built for a CHART in WebGL mode, and the canvas is flagged so the context2d can
  // point back at it.
  const parent = container();
  const { element, created, webglRenderer } = build({
    containerElement: parent, isWebglMode: true, forceWebgl: true,
  });
  const webglCall = created.find(entry => 'webgl' === entry[0]);
  assert.ok(webglCall, 'the renderer was constructed');
  assert.strictEqual(webglCall[1], element, 'onto the component canvas');
  // The renderer is then handed to the chart controller in its fourth position, which is what
  // `chartWiring.js` reads as `webglRenderer`. Pinned as a full argument list, because a dropped
  // argument here shifts every one after it.
  const chartCall = created.find(entry => 'chart' === entry[0]);
  assert.strictEqual(chartCall.length, 6, 'id, imageStore, canvasApi, renderer, graphemes');
  assert.strictEqual(chartCall[1], 'component-1');
  assert.strictEqual(chartCall[4], webglRenderer, 'the renderer, in position four');
  assert.strictEqual(typeof chartCall[5], 'object', 'and the grapheme cache last');
  assert.strictEqual(element.webgl, true);
  assert.strictEqual(element.context2d.webgl, true);
  assert.strictEqual(element.context2d.webglCanvas, element,
    'the 2D context points back at the WebGL canvas, which is how consumers find it');
  void webglRenderer;

  // THE WEBGL CONTRACT: the 2D context comes from a THROWAWAY canvas, because the real one belongs to
  // WebGL and cannot carry a 2D context as well. Callers still measure text with it.
  assert.notStrictEqual(element.context2d.canvas, element,
    'the context is onto a different, discarded canvas');
  assert.strictEqual(element._contexts.length, 0,
    'and no 2D context was ever requested from the component canvas itself');
}
{
  // A TIMEBAR gets no renderer even in WebGL mode -- the `'chart' === type` guard is what does it.
  const parent = container();
  const { created, element } = build({
    containerElement: parent, type: 'timebar', isWebglMode: true,
  });
  assert.strictEqual(created.find(entry => 'webgl' === entry[0]), undefined);
  assert.strictEqual(element.webgl, undefined);
  assert.ok(created.find(entry => 'timebar' === entry[0]), 'and the timebar controller is used');

  // Which means `forceWebgl` can never be satisfied by a timebar: the demand and the type guard are
  // checked independently, so the combination always fails. Worth knowing, since it reads like it
  // should merely be ignored.
  assert.throws(
    () => build({ containerElement: container(), type: 'timebar', isWebglMode: true, forceWebgl: true }),
    /WebGL Failed to start/,
  );
}
{
  // Without `forceWebgl`, a renderer that cannot start is a SILENT, successful fall back to canvas --
  // the stub's `getContext` returns null for webgl, so `webglSupported()` is false here.
  const parent = container();
  assert.doesNotThrow(() => build({ containerElement: parent, isWebglMode: true }));
  const { element, created } = build({ containerElement: parent, isWebglMode: true });
  assert.strictEqual(created.find(entry => 'webgl' === entry[0]), undefined);
  assert.strictEqual(element.webgl, undefined, 'no renderer, no flag');
  // With it, the same situation is an error.
  assert.throws(
    () => build({ containerElement: container(), isWebglMode: false, forceWebgl: true }),
    /WebGL Failed to start/,
    'forceWebgl turns the fall back into a failure',
  );
}

// --- right-to-left --------------------------------------------------------------------------------
{
  // Direction only resolves for an element in the document, so an RTL canvas is briefly attached and
  // hidden. TRANSCRIBED DEFECT: it is never removed, so each RTL canvas leaks one hidden node.
  const parent = container();
  setComputed(parent, { direction: 'rtl' });
  const bodyBefore = documentStub.body.children.length;
  const { element } = build({ containerElement: parent });
  assert.strictEqual(element.dir, 'rtl');
  assert.ok(documentStub.body.children.length > bodyBefore,
    'the canvas was attached to the body to resolve its direction');
  assert.ok(documentStub.body.children.includes(element),
    'and left there -- the leak is transcribed, not fixed');
  // Note: the `display: none` the factory sets on an rtl canvas is not observable on the component
  // canvas, because the builder assigns `display: block` immediately afterwards. Recorded as an
  // equivalent mutant. It would matter if any other caller passed the direction flag; none does.
}
{
  // A left-to-right container does none of that.
  const parent = container();
  const before = documentStub.body.children.length;
  const { element } = build({ containerElement: parent });
  assert.strictEqual(element.dir, undefined);
  assert.strictEqual(documentStub.body.children.length, before);
}
{
  // Only the COMPONENT canvas asks for direction handling. Every off-screen canvas the controller makes
  // later goes through the same factory, and must not be marked rtl or attached to the body -- otherwise
  // each measurement canvas would leak a node too.
  const parent = container();
  setComputed(parent, { direction: 'rtl' });
  const controller = makeController({ privateUseAutoSizing: () => false });
  build({ containerElement: parent, controller });
  const [, , , , makeCanvas] = controller.calls.find(entry => 'privateInit' === entry[0]);
  const attachedBefore = documentStub.body.children.length;
  const offscreen = makeCanvas(10, 10);
  assert.strictEqual(offscreen.dir, undefined, 'not marked rtl');
  assert.strictEqual(documentStub.body.children.length, attachedBefore, 'and not attached');
}
{
  // Setting a container RE-READS its direction, and the next canvas from the factory reflects it. That
  // is the only way the re-read is observable, and without it a chart moved into an rtl container would
  // keep measuring text left to right.
  const parent = container();
  const controller = makeController({ privateUseAutoSizing: () => false });
  const { created } = build({ containerElement: parent, controller });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  const rtlParent = container();
  setComputed(rtlParent, { direction: 'rtl' });
  canvasApi.privateSetContainer(rtlParent);
  const [, , , , makeCanvas] = controller.calls.find(entry => 'privateInit' === entry[0]);
  const rtlCanvas = makeCanvas(10, 10, true);
  assert.strictEqual(rtlCanvas.dir, 'rtl', 'the new container\'s direction took effect');

  // And clearing the container does NOT ask a null element for its style -- the real DOM throws for that,
  // so the guard is load-bearing rather than decorative.
  assert.doesNotThrow(() => canvasApi.privateSetContainer(null));
  assert.doesNotThrow(() => canvasApi.privateSetContainer(undefined));
}

// --- the font-size probe --------------------------------------------------------------------------
{
  // The probe walks upwards until the measured width CHANGES, and records the size one below -- the
  // largest size that was still being clamped. The stub clamps everything under 6, so 5 is the answer.
  setMinimumFontChecked(false);
  setBrowserMinimumFontSize(1);
  build({ containerElement: container(), probeFont: true });
  const state = getBrowserFontState();
  assert.strictEqual(state.minimumFontChecked, true);
  // The stub clamps every size below 6, so sizes 1..6 all measure the same and 7 is the first change.
  // The recorded minimum is the size BELOW that -- the largest one still being clamped.
  assert.strictEqual(state.browserMinimumFontSize, 6,
    'one below the first size that measured differently');
  // Note: starting the walk at 2 rather than 1 is an equivalent mutant -- size 1 is the baseline, so
  // comparing it against itself can never register a change. It saves one iteration, nothing more.
}
{
  // Once checked, it does not run again -- it is a per-page probe, not a per-component one.
  setMinimumFontChecked(true);
  setBrowserMinimumFontSize(99);
  build({ containerElement: container() });
  assert.strictEqual(getBrowserFontState().browserMinimumFontSize, 99, 'left alone');
}

// --- privateInit and the redraw bridge ------------------------------------------------------------
{
  const parent = container();
  const { controller, element } = build({ containerElement: parent, width: 640, height: 480 });
  const init = controller.calls.find(entry => 'privateInit' === entry[0]);
  assert.ok(init, 'the controller is initialised');
  const [, context, width, height, makeCanvas, setCursor] = init;
  assert.strictEqual(context, element.context2d);
  assert.strictEqual(width, 640);
  assert.strictEqual(height, 480);
  assert.strictEqual(typeof makeCanvas, 'function', 'the canvas factory is handed over');
  assert.strictEqual(typeof setCursor, 'function');

  // Every later off-screen canvas comes from that factory, and inherits its behaviour.
  const extra = makeCanvas(50, 60);
  assert.strictEqual(extra.tag, 'canvas');
  assert.ok(extra.context2d, 'with a 2D context attached');
  assert.deepStrictEqual(extra._writes.map(([name]) => name), ['height', 'width'],
    'and the same assignment order');
}
{
  // `forceRedraw` is bridged to a `redraw` fire plus an immediate update: a consumer asking for a
  // redraw gets one now, not on the next frame.
  const parent = container();
  const { controller } = build({ containerElement: parent });
  controller.calls.length = 0;
  controller.handlers.forceRedraw({ reason: 'test' });
  assert.deepStrictEqual(controller.calls, [
    ['privateFire', 'redraw', { reason: 'test' }],
    ['update'],
  ], 'fired then updated, in that order');
}

// --- setCursor: whichever element is actually on top ----------------------------------------------
{
  // No map at all -- a timebar -- so the canvas takes the cursor. The `'map' in privateApi` guard is
  // what keeps this working for components that have no map.
  const parent = container();
  const controller = makeController();
  const { element } = build({ containerElement: parent, type: 'timebar', controller });
  const [, , , , , setCursor] = controller.calls.find(entry => 'privateInit' === entry[0]);
  setCursor('crosshair');
  assert.strictEqual(element.style.cursor, 'crosshair');
}
{
  // A map that is NOT shown: still the canvas.
  const mapContainer = makeElement('div');
  const controller = makeController({
    map: () => ({ isShown: () => false }),
    privateGetMapContainer: () => mapContainer,
  });
  const { element } = build({ containerElement: container(), controller });
  const [, , , , , setCursor] = controller.calls.find(entry => 'privateInit' === entry[0]);
  setCursor('grab');
  assert.strictEqual(element.style.cursor, 'grab');
  assert.strictEqual(mapContainer.style.cursor, undefined);
}
{
  // A map that IS shown covers the canvas, so setting the cursor there would have no visible effect.
  const mapContainer = makeElement('div');
  const controller = makeController({
    map: () => ({ isShown: () => true }),
    privateGetMapContainer: () => mapContainer,
  });
  const { element } = build({ containerElement: container(), controller });
  const [, , , , , setCursor] = controller.calls.find(entry => 'privateInit' === entry[0]);
  setCursor('pointer');
  assert.strictEqual(mapContainer.style.cursor, 'pointer', 'the map container takes it');
  assert.strictEqual(element.style.cursor, undefined, 'and the canvas does not');
}

// --- privateInternalSetSize -----------------------------------------------------------------------
{
  // Framebuffers are cleared LAST, because their size derives from the canvas and they must be rebuilt
  // against the new dimensions rather than the old.
  const order = [];
  const controller = makeController({
    privateSetSize: (...args) => order.push(['privateSetSize', ...args.slice(1)]),
    privateUseAutoSizing: () => false,
  });
  const webglRenderer = { clearFramebuffers: () => order.push(['clearFramebuffers']) };
  const { created } = build({
    containerElement: container(), controller, webglRenderer,
    isWebglMode: true, forceWebgl: true,
  });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  order.length = 0;
  canvasApi.privateInternalSetSize(200, 150);
  assert.deepStrictEqual(order.map(entry => entry[0]), ['privateSetSize', 'clearFramebuffers']);
  const [, sizeCall] = order[0];
  void sizeCall;
  assert.deepStrictEqual(order[0].slice(1, 3), [200, 150], 'with the requested dimensions');
}
{
  // A map is told about the resize FIRST, and only when the component has one.
  const order = [];
  const controller = makeController({
    privateMapSetSize: (...args) => order.push(['privateMapSetSize', ...args]),
    privateSetSize: () => order.push(['privateSetSize']),
    privateUseAutoSizing: () => false,
  });
  const { created } = build({ containerElement: container(), controller });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  order.length = 0;
  canvasApi.privateInternalSetSize(320, 240);
  assert.deepStrictEqual(order, [['privateMapSetSize', 320, 240], ['privateSetSize']],
    'the map resizes before the chart, or the projection would be computed against the old size');
}
{
  // Without a map, no map call and no error.
  const controller = makeController({ privateUseAutoSizing: () => false });
  const { created } = build({ containerElement: container(), controller });
  const [, , , canvasApi] = created.find(entry => 'chart' === entry[0]);
  assert.doesNotThrow(() => canvasApi.privateInternalSetSize(10, 10));
}

// --- the frame loop -------------------------------------------------------------------------------
{
  // It starts itself, and each frame arms the next.
  const parent = container();
  const { controller } = build({ containerElement: parent });
  assert.strictEqual(frames.pending.size, 1, 'a frame is pending immediately after the build');
  controller.calls.length = 0;
  runPendingFrames(16);
  assert.ok(controller.calls.some(entry => 'update' === entry[0]), 'the controller was updated');
  assert.strictEqual(frames.pending.size, 1, 'and the next frame is armed');
}
{
  // A DETACHED canvas ends the loop, and that is its only exit -- the natural end of life for a
  // component whose element was removed.
  const parent = container();
  const { element, controller } = build({ containerElement: parent });
  parent.removeChild(element);
  controller.calls.length = 0;
  runPendingFrames(16);
  assert.strictEqual(controller.calls.length, 0, 'nothing was updated');
  assert.strictEqual(frames.pending.size, 0, 'and no further frame was armed');
}
{
  // A THROWING update re-arms anyway, because the re-arm is in a `finally`. Losing the loop over one bad
  // frame would leave a permanently frozen chart, which is far worse than a logged error -- and the
  // error still propagates rather than being swallowed.
  const parent = container();
  const controller = makeController({
    update: () => { throw new Error('bad frame'); },
    privateUseAutoSizing: () => false,
  });
  build({ containerElement: parent, controller });
  assert.throws(() => runPendingFrames(16), /bad frame/, 'the exception reaches the caller');
  assert.strictEqual(frames.pending.size, 1, 'and the loop survived it');
}
{
  // A container-backed component measures its container's CONTENT box -- padding subtracted -- and
  // resizes itself to match.
  const parent = container();
  parent.clientWidth = 500;
  parent.clientHeight = 400;
  setComputed(parent, {
    paddingLeft: '10px', paddingRight: '20px', paddingTop: '5px', paddingBottom: '15px',
  });
  const sizes = [];
  const controller = makeController({
    privateSetSize: (context, width, height) => sizes.push([width, height]),
    privateUseAutoSizing: () => false,
  });
  build({ containerElement: parent, controller });
  sizes.length = 0;
  runPendingFrames(16);
  assert.deepStrictEqual(sizes, [[470, 380]], '500-30 by 400-20');
}
{
  // THE RESIZE-STORM GUARD. `privateInternalSetSize` mutates the canvas the next tick would measure, so
  // without a change check every frame would resize. A second frame at the same container size must do
  // nothing.
  const parent = container();
  parent.clientWidth = 300;
  parent.clientHeight = 200;
  setComputed(parent, {});
  const sizes = [];
  const controller = makeController({
    privateSetSize: (context, width, height) => sizes.push([width, height]),
    privateUseAutoSizing: () => false,
  });
  build({ containerElement: parent, controller });
  sizes.length = 0;
  runPendingFrames(1);
  assert.strictEqual(sizes.length, 1, 'the first frame resizes');
  runPendingFrames(2);
  assert.strictEqual(sizes.length, 1, 'and the second does not');
  // A genuine change resizes again.
  parent.clientWidth = 320;
  runPendingFrames(3);
  assert.strictEqual(sizes.length, 2);
  assert.deepStrictEqual(sizes[1], [320, 200]);
  // BOTH dimensions are compared, not just the width: a container that changes only in height must
  // still resize, which a width-only check would miss.
  parent.clientHeight = 260;
  runPendingFrames(4);
  assert.strictEqual(sizes.length, 3, 'a height-only change is detected');
  assert.deepStrictEqual(sizes[2], [320, 260]);
}
{
  // The resize is measured in CSS pixels, not device pixels -- the device-pixel figures exist only to
  // detect change. With a pixel ratio of 1 the two are identical, so the ratio has to be raised for the
  // distinction to be visible at all.
  const previousRatio = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 2;
  globalThis.window.devicePixelRatio = 2;
  try {
    const parent = container();
    parent.clientWidth = 300;
    parent.clientHeight = 200;
    setComputed(parent, {});
    const sizes = [];
    const controller = makeController({
      privateSetSize: (context, width, height) => sizes.push([width, height]),
      privateUseAutoSizing: () => false,
    });
    build({ containerElement: parent, controller });
    sizes.length = 0;
    runPendingFrames(1);
    assert.deepStrictEqual(sizes, [[300, 200]], 'css pixels, not the 600x400 device-pixel figures');
  } finally {
    globalThis.devicePixelRatio = previousRatio;
    globalThis.window.devicePixelRatio = previousRatio;
  }
}
{
  // Nonsense container dimensions are ignored rather than propagated: a zero-height container is a
  // normal transient state while a page lays out, and resizing to it would destroy the canvas.
  const parent = container();
  parent.clientWidth = 0;
  parent.clientHeight = 0;
  setComputed(parent, {});
  const sizes = [];
  const controller = makeController({
    privateSetSize: (context, width, height) => sizes.push([width, height]),
    privateUseAutoSizing: () => false,
  });
  build({ containerElement: parent, controller });
  sizes.length = 0;
  runPendingFrames(1);
  assert.deepStrictEqual(sizes, [], 'no resize to zero');

  // Non-finite padding is the same -- a computed style can be an empty string before layout.
  parent.clientWidth = 300;
  parent.clientHeight = 200;
  setComputed(parent, { paddingLeft: '' });
  runPendingFrames(2);
  assert.deepStrictEqual(sizes, [], 'and none to NaN');
}
{
  // A component with no container does not measure anything, so it never self-resizes.
  const grandparent = makeElement('div');
  const placeholder = makeElement('div');
  grandparent.appendChild(placeholder);
  setComputed(placeholder, {});
  const sizes = [];
  const controller = makeController({
    privateSetSize: (context, width, height) => sizes.push([width, height]),
    privateUseAutoSizing: () => false,
  });
  build({ elementToReplace: placeholder, controller });
  sizes.length = 0;
  runPendingFrames(1);
  assert.deepStrictEqual(sizes, [], 'nothing to measure against');
  assert.strictEqual(frames.pending.size, 1, 'but the loop still runs');
}
{
  // `scheduleFrame`, handed to the controller, CANCELS the pending frame before arming a new one -- so
  // asking for a frame twice in one tick does not queue two.
  const parent = container();
  const controller = makeController({ privateUseAutoSizing: () => false });
  build({ containerElement: parent, controller });
  const [, , , , , , , scheduleFrame] = controller.calls.find(entry => 'privateInit' === entry[0]);
  assert.strictEqual(typeof scheduleFrame, 'function');
  const before = frames.cancelled.length;
  scheduleFrame();
  assert.strictEqual(frames.pending.size, 1, 'still exactly one pending');
  assert.strictEqual(frames.cancelled.length, before + 1, 'the previous one was cancelled');
}

console.log('MODULE: all assertions passed');
