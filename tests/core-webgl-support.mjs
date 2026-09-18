/**
 * Persisted suite for `src/webglSupport.js` (4 importers).
 *
 * **The blocklist was entirely dead in the artifact**, and that is why this suite exists. Both `some`
 * callbacks had their parameter replaced by the enclosing array:
 *
 *     n.some(t => o.indexOf(n) > -1)     instead of     o.indexOf(t) > -1
 *
 * `String.prototype.indexOf` given an array stringifies it, so both tests were always `-1` and **every VM
 * and SwiftShader fallback was reported as WebGL-capable** — the precise slow path this check exists to
 * avoid. Every blocklist assertion below is therefore also a regression test, and they are written per
 * entry rather than as a spot check, because a half-working blocklist is the failure mode that matters.
 *
 * Two structural things make this module awkward to test, and both are handled at the top of the file:
 *
 *  - **`IN_BROWSER` is a module-level `const` evaluated at import time** from `typeof window`. So `window`
 *    and `document` doubles must be installed *before* the dynamic import, not per test.
 *  - **The probe result is cached in module state.** `resetWebglProbe` is a test seam; every case calls it.
 *
 * Run: node tests/core-webgl-support.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/** Parameter tokens, standing in for the real WebGL enum values. */
const PARAM = {
  VERSION: 'p:VERSION',
  VENDOR: 'p:VENDOR',
  RENDERER: 'p:RENDERER',
  UNMASKED_VENDOR: 'p:UNMASKED_VENDOR',
  UNMASKED_RENDERER: 'p:UNMASKED_RENDERER',
};

const ALL_REQUIRED = [
  'OES_standard_derivatives',
  'OES_element_index_uint',
  'ANGLE_instanced_arrays',
];

/**
 * A WebGL context double.
 *
 * `vendor`/`renderer` are what the debug extension reports (the *unmasked* values); `maskedVendor` and
 * `maskedRenderer` are what the plain parameters report. Real browsers mask them to something generic,
 * which is the whole reason the debug extension is consulted.
 */
const makeContext = ({
  extensions = ALL_REQUIRED,
  vendor = 'NVIDIA Corporation',
  renderer = 'GeForce RTX',
  version = 'WebGL 1.0',
  maskedVendor = 'WebKit',
  maskedRenderer = 'WebKit WebGL',
  hasDebugExtension = true,
} = {}) => {
  const calls = { getParameter: [], getExtension: [] };
  return {
    calls,
    VERSION: PARAM.VERSION,
    VENDOR: PARAM.VENDOR,
    RENDERER: PARAM.RENDERER,
    getParameter(parameter) {
      calls.getParameter.push(parameter);
      switch (parameter) {
        case PARAM.VERSION: return version;
        case PARAM.VENDOR: return maskedVendor;
        case PARAM.RENDERER: return maskedRenderer;
        case PARAM.UNMASKED_VENDOR: return vendor;
        case PARAM.UNMASKED_RENDERER: return renderer;
        default: return undefined;
      }
    },
    getExtension(name) {
      calls.getExtension.push(name);
      if (name === 'WEBGL_debug_renderer_info' && hasDebugExtension) {
        return { UNMASKED_VENDOR_WEBGL: PARAM.UNMASKED_VENDOR, UNMASKED_RENDERER_WEBGL: PARAM.UNMASKED_RENDERER };
      }
      return null;
    },
    getSupportedExtensions() {
      return extensions;
    },
  };
};

/** Mutable environment the doubles read, so each case can reconfigure it. */
const environment = {
  protocol: 'https:',
  contextOptions: {},
  contextCalls: [],
  lastContext: null,
};

globalThis.window = {};
globalThis.document = {
  location: {
    get protocol() { return environment.protocol; },
  },
  createElement() {
    return {
      getContext(name, attributes) {
        environment.contextCalls.push({ name, attributes });
        if (environment.contextOptions === null) return null;
        environment.lastContext = makeContext(environment.contextOptions);
        return environment.lastContext;
      },
    };
  },
};

const {
  getWebglContext, webglDriverInfo, disableWebgl, webglSupported, resetWebglProbe,
} = await import('../src/webgl/webglSupport.js');

/** Runs a fresh probe with the given context configuration. */
const probe = (contextOptions = {}, protocol = 'https:') => {
  resetWebglProbe();
  environment.contextOptions = contextOptions;
  environment.protocol = protocol;
  environment.contextCalls = [];
  const supported = webglSupported();
  return { supported, contextCalls: [...environment.contextCalls], context: environment.lastContext };
};

// --- getWebglContext ------------------------------------------------------------------------------
{
  // The names are tried IN ORDER, and the first that yields a context wins -- so a browser offering both
  // gets the standard `webgl` rather than the experimental one.
  const tried = [];
  const canvas = {
    getContext(name) {
      tried.push(name);
      return name === 'webgl' ? 'STANDARD' : 'EXPERIMENTAL';
    },
  };
  assert.strictEqual(getWebglContext(canvas, {}), 'STANDARD');
  assert.deepStrictEqual(tried, ['webgl'], 'the second name is not even tried');
}
{
  // Falling back to `experimental-webgl` when the standard name gives nothing.
  const tried = [];
  const canvas = {
    getContext(name) {
      tried.push(name);
      return name === 'experimental-webgl' ? 'EXPERIMENTAL' : null;
    },
  };
  assert.strictEqual(getWebglContext(canvas, {}), 'EXPERIMENTAL');
  assert.deepStrictEqual(tried, ['webgl', 'experimental-webgl'], 'both tried, in order');
}
{
  // A THROWING `getContext` IS CAUGHT AND THE NEXT NAME TRIED. Some browsers throw rather than returning
  // null, which is the entire reason for the try/catch -- without it the whole probe would blow up on
  // those browsers instead of falling back.
  const canvas = {
    getContext(name) {
      if (name === 'webgl') throw new Error('context creation failed');
      return 'EXPERIMENTAL';
    },
  };
  assert.strictEqual(getWebglContext(canvas, {}), 'EXPERIMENTAL');
}
{
  // Every name throwing gives null rather than propagating.
  const canvas = { getContext() { throw new Error('no webgl at all'); } };
  assert.doesNotThrow(() => getWebglContext(canvas, {}));
  assert.strictEqual(getWebglContext(canvas, {}), null);
}
{
  // Every name returning null also gives null.
  assert.strictEqual(getWebglContext({ getContext: () => null }, {}), null);
  // A falsy-but-not-null return does not count as a context either -- but note the function hands back
  // whatever the LAST attempt returned rather than normalising to null, so `undefined` propagates. The
  // `null` initialiser only survives when every attempt throws.
  assert.strictEqual(getWebglContext({ getContext: () => undefined }, {}), undefined,
    'undefined is returned as-is, not coerced to null');
  assert.strictEqual(getWebglContext({ getContext: () => false }, {}), false);
  // Every caller uses it in a boolean context, so the distinction never matters -- pinned because the
  // doc comment says "or null" and that is only true for the throwing case.
  [null, undefined, false, 0, ''].forEach(returned => {
    assert.ok(!getWebglContext({ getContext: () => returned }, {}), `${String(returned)} is falsy`);
  });
}
{
  // THE ATTRIBUTES ARE FORWARDED to every attempt, which matters because
  // `failIfMajorPerformanceCaveat` is how the browser is asked to refuse a context it knows will be slow.
  const seen = [];
  const attributes = { failIfMajorPerformanceCaveat: true };
  getWebglContext({
    getContext(name, attrs) {
      seen.push({ name, attrs });
      return null;
    },
  }, attributes);
  assert.strictEqual(seen.length, 2);
  seen.forEach(({ attrs }) => assert.strictEqual(attrs, attributes, 'the same object, not a copy'));
}

// --- webglDriverInfo ------------------------------------------------------------------------------
{
  // THE UNMASKED VALUES ARE PREFERRED. Browsers mask `VENDOR` and `RENDERER` to something generic, so the
  // real driver identity comes from `WEBGL_debug_renderer_info` -- and the blocklist is useless without it.
  const context = makeContext({
    maskedVendor: 'WebKit', maskedRenderer: 'WebKit WebGL',
    vendor: 'Google Inc.', renderer: 'Google SwiftShader',
  });
  const info = webglDriverInfo(context);
  assert.strictEqual(info.vendor, 'Google Inc.', 'the unmasked vendor');
  assert.strictEqual(info.renderer, 'Google SwiftShader', 'the unmasked renderer');
  assert.strictEqual(info.version, 'WebGL 1.0', 'version comes from the plain parameter');
  assert.ok(context.calls.getExtension.includes('WEBGL_debug_renderer_info'));
}
{
  // WITHOUT THE DEBUG EXTENSION the masked values are kept -- so an unidentifiable driver reports whatever
  // the browser is willing to say rather than nothing.
  const context = makeContext({
    hasDebugExtension: false,
    maskedVendor: 'WebKit', maskedRenderer: 'WebKit WebGL',
    vendor: 'ignored', renderer: 'ignored',
  });
  const info = webglDriverInfo(context);
  assert.strictEqual(info.vendor, 'WebKit');
  assert.strictEqual(info.renderer, 'WebKit WebGL');
}
{
  // FIREFOX IS SKIPPED BY NAME. It reports a vendor of `Mozilla` and does not expose unmasked values, so
  // the extension is not even requested -- and the masked values are used as-is.
  const context = makeContext({
    maskedVendor: 'Mozilla', maskedRenderer: 'Mozilla',
    vendor: 'should not be read', renderer: 'should not be read',
  });
  const info = webglDriverInfo(context);
  assert.strictEqual(info.vendor, 'Mozilla');
  assert.strictEqual(info.renderer, 'Mozilla');
  assert.deepStrictEqual(context.calls.getExtension, [],
    'the debug extension is never requested on Firefox');
}
{
  // The Firefox check is on the VENDOR only, and is an exact match -- a renderer of `Mozilla` does not
  // trigger it, nor does a vendor that merely contains the word.
  const byRenderer = makeContext({ maskedVendor: 'WebKit', maskedRenderer: 'Mozilla', vendor: 'REAL' });
  assert.strictEqual(webglDriverInfo(byRenderer).vendor, 'REAL', 'the extension was still consulted');
  const contains = makeContext({ maskedVendor: 'Mozilla Firefox', vendor: 'REAL' });
  assert.strictEqual(webglDriverInfo(contains).vendor, 'REAL', 'exact match, not substring');
}

// --- webglSupported: the happy path and the gates --------------------------------------------------
{
  // A real GPU with every extension: supported. One context is created, with the performance-caveat flag.
  const { supported, contextCalls } = probe();
  assert.strictEqual(supported, true);
  assert.strictEqual(contextCalls.length, 1);
  assert.strictEqual(contextCalls[0].name, 'webgl');
  assert.deepStrictEqual(contextCalls[0].attributes, { failIfMajorPerformanceCaveat: true },
    'the browser is asked to refuse a context it knows will be slow');
}
{
  // A `file://` PAGE IS UNUSABLE, because the shaders cannot be loaded.
  assert.strictEqual(probe({}, 'file:').supported, false);
  // Other protocols are fine, and the check is EXACT rather than a prefix. `filesystem:` is the fixture
  // that shows the difference -- it is a real Chrome protocol that contains "file", so a
  // `indexOf('file') === -1` test would wrongly rule it out. A mutant doing exactly that survived until
  // this case existed, because every other protocol in the list shares no prefix with `file:`.
  ['https:', 'http:', 'blob:', 'data:', 'about:', 'filesystem:'].forEach(protocol => {
    assert.strictEqual(probe({}, protocol).supported, true, `${protocol} is usable`);
  });
  // And a protocol that merely ends with it is not `file:` either.
  assert.strictEqual(probe({}, 'notfile:').supported, true);
}
{
  // THE CONTEXT IS STILL CREATED ON A file:// PAGE. The protocol check sets `usable` to false but does not
  // short-circuit the creation, so the expensive call happens anyway and is then discarded.
  //
  // Pinned as the actual behaviour -- wasteful, harmless, and exactly the sort of thing a reader would
  // "optimise" into a short circuit, changing nothing but worth knowing is not there.
  const { contextCalls } = probe({}, 'file:');
  assert.strictEqual(contextCalls.length, 1, 'a context was created and thrown away');
}
{
  // NO CONTEXT AT ALL: unsupported, and both names were tried.
  const { supported, contextCalls } = probe(null);
  assert.strictEqual(supported, false);
  assert.deepStrictEqual(contextCalls.map(call => call.name), ['webgl', 'experimental-webgl']);
}
{
  // ALL THREE EXTENSIONS ARE REQUIRED -- their absence counts as "no WebGL" rather than a degraded mode,
  // because the renderer cannot draw correctly without them. Each one is checked on its own, since a
  // blocklist-style bug could easily leave two of three working.
  ALL_REQUIRED.forEach(missing => {
    const extensions = ALL_REQUIRED.filter(name => name !== missing);
    assert.strictEqual(probe({ extensions }).supported, false, `missing ${missing} is fatal`);
  });
  // All three present: supported. Extra unrelated extensions do not interfere.
  assert.strictEqual(probe({ extensions: [...ALL_REQUIRED, 'EXT_something_else'] }).supported, true);
  // None at all.
  assert.strictEqual(probe({ extensions: [] }).supported, false);
}

// --- webglSupported: the blocklist, which was dead in the artifact --------------------------------
{
  // BLOCKED RENDERERS, each on its own. These indicate software rasterisation rather than a real GPU, and
  // rendering a large graph through one is slower than the plain canvas path -- so being wrong here costs
  // exactly the performance this module exists to protect.
  ['SwiftShader', 'Microsoft Basic Render Driver', 'VirtualBox', 'Parallels', 'VMware'].forEach(blocked => {
    assert.strictEqual(probe({ renderer: blocked }).supported, false,
      `renderer ${JSON.stringify(blocked)} is blocked`);
  });
}
{
  // THE TEST IS A SUBSTRING MATCH, not equality -- real renderer strings carry the offending name inside a
  // longer description. This is precisely what the corruption destroyed: `indexOf` was given the array
  // rather than the element, so it always returned -1.
  [
    'Google SwiftShader',
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))',
    'VMware SVGA 3D',
    'Parallels Display Adapter (WDDM)',
    'Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0',
  ].forEach(renderer => {
    assert.strictEqual(probe({ renderer }).supported, false, `${JSON.stringify(renderer)} is blocked`);
  });
  // A real GPU string containing none of them passes.
  [
    'GeForce RTX 3080/PCIe/SSE2',
    'Apple M2 Pro',
    'AMD Radeon Pro 5500M OpenGL Engine',
    'Intel(R) Iris(TM) Plus Graphics',
  ].forEach(renderer => {
    assert.strictEqual(probe({ renderer }).supported, true, `${JSON.stringify(renderer)} is allowed`);
  });
}
{
  // BLOCKED VENDORS, which is a shorter list than the renderers -- only the two virtualisers.
  ['VMware', 'VirtualBox'].forEach(blocked => {
    assert.strictEqual(probe({ vendor: blocked }).supported, false,
      `vendor ${JSON.stringify(blocked)} is blocked`);
  });
  // Substring again, with realistic strings.
  ['VMware, Inc.', 'Oracle VirtualBox', 'innotek GmbH VirtualBox'].forEach(vendor => {
    assert.strictEqual(probe({ vendor }).supported, false, `${JSON.stringify(vendor)} is blocked`);
  });
  // And the vendor list really is shorter: `SwiftShader` as a VENDOR is not blocked, because it appears
  // only in the renderer list. Pinned so the two lists are not accidentally merged.
  assert.strictEqual(probe({ vendor: 'SwiftShader', renderer: 'GeForce' }).supported, true,
    'SwiftShader is a renderer name, not a vendor name');
  assert.strictEqual(probe({ vendor: 'Parallels', renderer: 'GeForce' }).supported, true,
    'nor is Parallels a blocked vendor');
}
{
  // EITHER LIST CAN VETO -- the two tests are OR'd, so a clean vendor does not rescue a blocked renderer.
  assert.strictEqual(probe({ vendor: 'NVIDIA', renderer: 'SwiftShader' }).supported, false);
  assert.strictEqual(probe({ vendor: 'VMware', renderer: 'GeForce' }).supported, false);
  assert.strictEqual(probe({ vendor: 'VMware', renderer: 'SwiftShader' }).supported, false);
  assert.strictEqual(probe({ vendor: 'NVIDIA', renderer: 'GeForce' }).supported, true);
}
{
  // AN UNIDENTIFIABLE DRIVER GETS THE BENEFIT OF THE DOUBT: the blocklist is only consulted when BOTH
  // vendor and renderer are known. So an empty string on either side skips the check entirely -- even when
  // the other side is plainly blocked.
  //
  // That is a deliberate asymmetry and easy to read as a bug. Pinned in both directions.
  assert.strictEqual(probe({ vendor: '', renderer: 'SwiftShader' }).supported, true,
    'an unknown vendor skips the whole blocklist');
  assert.strictEqual(probe({ vendor: 'VMware', renderer: '' }).supported, true,
    'and so does an unknown renderer');
  // `null` rather than `undefined`, because the context double uses default parameters and a default
  // swallows `undefined` -- passing it would silently substitute the healthy default vendor and test
  // nothing. A fixture whose own defaults erase the value under test is worse than no fixture.
  assert.strictEqual(probe({ vendor: null, renderer: 'SwiftShader' }).supported, true);
  assert.strictEqual(probe({ vendor: 'VMware', renderer: null }).supported, true);
}
{
  // FIREFOX'S MASKED VALUES ARE WHAT GET JUDGED, since the debug extension is skipped for it. So a
  // SwiftShader-backed Firefox reporting `Mozilla` for both is NOT blocked.
  //
  // Recorded as a real consequence of the Firefox skip rather than as an endorsement: the module cannot see
  // through Firefox's masking, so it cannot blocklist what it cannot identify.
  const { supported } = probe({
    maskedVendor: 'Mozilla', maskedRenderer: 'Mozilla',
    vendor: 'VMware', renderer: 'SwiftShader',
  });
  assert.strictEqual(supported, true, 'the unmasked values are never read on Firefox');
}

// --- webglSupported: caching and the disable flag --------------------------------------------------
{
  // THE PROBE RUNS ONCE. Creating a WebGL context is expensive and the answer cannot change during a
  // page's life, so the second call creates no context at all.
  resetWebglProbe();
  environment.contextOptions = {};
  environment.protocol = 'https:';
  environment.contextCalls = [];

  assert.strictEqual(webglSupported(), true);
  assert.strictEqual(environment.contextCalls.length, 1, 'one context on the first call');

  environment.contextCalls = [];
  assert.strictEqual(webglSupported(), true, 'the cached answer');
  assert.strictEqual(environment.contextCalls.length, 0, 'and no second context');
  // Repeatedly, not just once.
  webglSupported();
  webglSupported();
  assert.strictEqual(environment.contextCalls.length, 0);
}
{
  // A NEGATIVE RESULT IS CACHED TOO, so a failing environment is not re-probed on every component.
  resetWebglProbe();
  environment.contextOptions = null;
  environment.protocol = 'https:';
  environment.contextCalls = [];
  assert.strictEqual(webglSupported(), false);
  const afterFirst = environment.contextCalls.length;
  environment.contextCalls = [];
  assert.strictEqual(webglSupported(), false);
  assert.strictEqual(environment.contextCalls.length, 0, 'not re-probed');
  assert.ok(afterFirst > 0);
}
{
  // `disableWebgl` RULES IT OUT FOR THE REST OF THE SESSION, so a component whose creation actually failed
  // makes every later caller take the canvas path rather than retrying.
  resetWebglProbe();
  environment.contextOptions = {};
  environment.protocol = 'https:';
  assert.strictEqual(webglSupported(), true, 'supported to begin with');
  disableWebgl();
  assert.strictEqual(webglSupported(), false, 'and permanently off afterwards');
  assert.strictEqual(webglSupported(), false, 'it does not recover');
}
{
  // THE ONE INCONSISTENCY, pinned. The probing path returns `usable`, not `!webglDisabled` -- so
  // `disableWebgl()` called BEFORE the first probe is honoured by the flag but ignored by the return value
  // for exactly one call. The first answer contradicts every later one.
  //
  // Unreachable in practice, since `disableWebgl` is called after a component failure and so after a probe.
  // Transcribed as found and flagged in the source; changing the return to `!webglDisabled` would be a
  // behaviour change on no evidence.
  resetWebglProbe();
  environment.contextOptions = {};
  environment.protocol = 'https:';
  disableWebgl();
  assert.strictEqual(webglSupported(), true, 'the probe result wins on the first call');
  assert.strictEqual(webglSupported(), false, 'and the flag wins on every call after');
  assert.strictEqual(webglSupported(), false);
}
{
  // `resetWebglProbe` clears BOTH pieces of state, which is what makes it a usable test seam -- clearing
  // only `probeComplete` would leave a disabled session disabled forever.
  resetWebglProbe();
  environment.contextOptions = {};
  environment.protocol = 'https:';
  disableWebgl();
  webglSupported();
  assert.strictEqual(webglSupported(), false, 'disabled');
  resetWebglProbe();
  environment.contextCalls = [];
  assert.strictEqual(webglSupported(), true, 'and re-probing recovers');
  assert.strictEqual(environment.contextCalls.length, 1, 'by actually re-probing');
}
{
  // A FAILED PROBE SETS THE DISABLE FLAG, not just the cache -- so the two mechanisms agree afterwards.
  // Observable through the reset seam: after a failing probe, the cached branch reports the flag.
  resetWebglProbe();
  environment.contextOptions = { renderer: 'SwiftShader' };
  environment.protocol = 'https:';
  assert.strictEqual(webglSupported(), false);
  assert.strictEqual(webglSupported(), false, 'consistent on the cached path');
}

console.log('MODULE: all assertions passed');
