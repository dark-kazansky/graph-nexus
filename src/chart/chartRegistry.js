/**
 * Module-level state for the library's browser entry point: the registry of live
 * charts, the rendering mode, generated element ids, and two global settings.
 *
 * This is deliberately a separate module from the entry point itself. The entry
 * point's other duties — creating charts, sizing them, gathering diagnostics — all
 * reach into this state, and several of them are still unported, so isolating the
 * state lets those arrive later without restructuring.
 *
 * Refactored from the minified bundle:
 *   GS -> publicCharts     zS -> privateCharts    WS -> forgetChart
 *   NS/US -> renderingMode qS -> idCounters        eL -> nextComponentId
 *   XS/oL -> imageBasePath VS/lL -> corsAdapter
 *   zI -> throwChartDestroyed
 */

/**
 * Live charts by element id, keyed the same in both maps.
 *
 * Two registries rather than one: `publicCharts` holds the wrapped API handed to
 * callers, `privateCharts` the internal one the library uses on itself. Keeping them
 * apart is what stops internal methods leaking onto the public object.
 */
export const publicCharts = {};
export const privateCharts = {};

/** Drops a chart from the public registry, by id. */
export function forgetChart(id) {
  if (id in publicCharts) delete publicCharts[id];
}

/**
 * Renderer selection: `auto`, `canvas`, or `force-webgl`.
 *
 * `auto` tries WebGL and silently falls back to canvas; `force-webgl` makes a WebGL
 * failure throw instead, which is what a caller wants when they need to know.
 */
let renderMode = 'auto';

/** Getter and setter in one, following the bundle's own convention. */
export function renderingMode(mode) {
  if (mode) renderMode = mode;
  return renderMode;
}

/** Per-component-type counters behind the generated ids. */
const idCounters = { chart: 0, timebar: 0 };

/**
 * A generated element id that is not already taken.
 *
 * Checks the registry *and* the document, because a page may already contain an
 * element with the same id that this library did not create. Recurses until it finds
 * a free one rather than trusting the counter, since ids can also be supplied
 * explicitly by the caller.
 *
 * @param {string} type component type, e.g. `'chart'`
 */
export function nextComponentId(type) {
  if (idCounters[type] === undefined) idCounters[type] = 0;
  idCounters[type]++;

  const candidate = `graphvizs-${type}-${idCounters[type]}`;
  const taken = publicCharts[candidate] || document.getElementById(candidate);
  return taken ? nextComponentId(type) : candidate;
}

/** Prefix prepended to bundled image and icon paths. */
let imagePath = '';

/** Getter and setter in one. */
export function imageBasePath(path) {
  if (path) imagePath = path;
  return imagePath;
}

let corsAdapterFn;

/**
 * Installs a hook that rewrites image URLs before they are fetched, so a caller can
 * route them through their own CORS-capable proxy.
 */
export function setCorsAdapter(adapter) {
  if (typeof adapter === 'function') corsAdapterFn = adapter;
}

export function getCorsAdapter() {
  return corsAdapterFn;
}

/**
 * Throws. This is what every method on a destroyed chart is replaced with.
 *
 * Artifact provenance (23335): `zI`.
 *
 * A destroyed chart's API object is not emptied — its methods are swapped for this, so calling one
 * gives a named error rather than `undefined is not a function`. That distinction is the whole point:
 * a caller holding a stale chart reference gets told *why* it failed.
 *
 * Takes no arguments and returns nothing, so it can stand in for any method signature.
 *
 * Its consumer is `VI`, the 812-line chart controller. `VI` is now ported, as eight slices — the guard it
 * installs is `chartItemsApi.js`'s `disableAllMethods` — so this no longer stands unconsumed. Kept here
 * because chart lifecycle state already lives in this module.
 */
export function throwChartDestroyed() {
  throw new Error('Chart has been destroyed');
}
