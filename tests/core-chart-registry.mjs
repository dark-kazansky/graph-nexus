/**
 * Persisted suite for `src/chartRegistry.js` (4 importers).
 *
 * Artifact provenance: `GS -> publicCharts`, `zS -> privateCharts`, `WS -> forgetChart`,
 * `NS/US -> renderingMode`, `qS -> idCounters`, `eL -> nextComponentId`,
 * `XS/oL -> imageBasePath`, `VS/lL -> corsAdapter`, `zI -> throwChartDestroyed` (artifact 23335).
 *
 * This module is all module-level mutable state, so the suite is written as an ordered script rather
 * than as independent blocks: the id counter's value depends on how many ids were generated before,
 * and that is exactly the bookkeeping worth pinning. Each generated id is asserted in full, because
 * a counter that fails to advance, advances twice, or is shared between component types still
 * produces a plausible-looking `graphvizs-chart-N`.
 *
 * The getter/setter pairs are pinned on their falsy behaviour: `renderingMode('')` and
 * `imageBasePath('')` are reads, not writes, so an empty string cannot clear either one.
 *
 * Run: node core-chart-registry.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  publicCharts, privateCharts, forgetChart, renderingMode, nextComponentId,
  imageBasePath, setCorsAdapter, getCorsAdapter, throwChartDestroyed,
} from '../src/chart/chartRegistry.js';

/** Ids the page already contains, i.e. not created by this library. */
const existingElements = new Set();
globalThis.document = {
  getElementById(id) {
    return existingElements.has(id) ? { id } : null;
  },
};

// --- the two registries ---------------------------------------------------------------------------
{
  // Separate objects, both empty to begin with. Sharing one would leak internal methods onto the
  // public API object.
  assert.notStrictEqual(publicCharts, privateCharts);
  assert.deepStrictEqual(publicCharts, {});
  assert.deepStrictEqual(privateCharts, {});

  publicCharts.c1 = { api: 'public' };
  privateCharts.c1 = { api: 'private' };
  assert.strictEqual(publicCharts.c1.api, 'public');
  assert.strictEqual(privateCharts.c1.api, 'private');

  // `forgetChart` drops the PUBLIC entry only; the private one is the library's own handle and
  // outlives it.
  forgetChart('c1');
  assert.strictEqual('c1' in publicCharts, false);
  assert.strictEqual(privateCharts.c1.api, 'private');
  // Forgetting an absent id is a no-op and does not create a key.
  forgetChart('nope');
  assert.deepStrictEqual(Object.keys(publicCharts), []);
  // A falsy-valued entry is still an entry, so `in` is the right test.
  publicCharts.c2 = undefined;
  assert.strictEqual('c2' in publicCharts, true);
  forgetChart('c2');
  assert.strictEqual('c2' in publicCharts, false);
  delete privateCharts.c1;
}

// --- rendering mode -------------------------------------------------------------------------------
{
  assert.strictEqual(renderingMode(), 'auto', 'the default');
  assert.strictEqual(renderingMode('canvas'), 'canvas', 'the setter returns the new value');
  assert.strictEqual(renderingMode(), 'canvas', 'and it stuck');
  assert.strictEqual(renderingMode('force-webgl'), 'force-webgl');
  // A falsy argument is a READ, not a write — so nothing can clear the mode by accident.
  assert.strictEqual(renderingMode(''), 'force-webgl');
  assert.strictEqual(renderingMode(undefined), 'force-webgl');
  assert.strictEqual(renderingMode(null), 'force-webgl');
  assert.strictEqual(renderingMode(0), 'force-webgl');
  // Unrecognised modes are stored as given: validation is the caller's job.
  assert.strictEqual(renderingMode('nonsense'), 'nonsense');
  renderingMode('auto');
  assert.strictEqual(renderingMode(), 'auto');
}

// --- generated ids --------------------------------------------------------------------------------
{
  // The counter starts at 0 and pre-increments, so the first id is 1, not 0.
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-1');
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-2');
  // Each type counts separately.
  assert.strictEqual(nextComponentId('timebar'), 'graphvizs-timebar-1');
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-3');
  // An unknown type is seeded at 0 rather than producing `NaN`.
  assert.strictEqual(nextComponentId('map'), 'graphvizs-map-1');
  assert.strictEqual(nextComponentId('map'), 'graphvizs-map-2');

  // An id already in the REGISTRY is skipped, and the counter keeps advancing while it skips.
  publicCharts['graphvizs-chart-4'] = { api: 'taken' };
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-5');
  delete publicCharts['graphvizs-chart-4'];

  // An id already in the DOCUMENT is skipped too, even though the library did not create it.
  existingElements.add('graphvizs-chart-6');
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-7');
  existingElements.delete('graphvizs-chart-6');

  // Several in a row are skipped, so the search recurses rather than stepping once.
  existingElements.add('graphvizs-chart-8');
  existingElements.add('graphvizs-chart-9');
  publicCharts['graphvizs-chart-10'] = { api: 'taken' };
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-11');
  existingElements.clear();
  delete publicCharts['graphvizs-chart-10'];

  // The private registry is NOT consulted: only the public one and the document are.
  privateCharts['graphvizs-chart-12'] = { api: 'private' };
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-12');
  delete privateCharts['graphvizs-chart-12'];

  // The registry check reads the VALUE, not the key — unlike `forgetChart`, which uses `in`. So an
  // entry present with a falsy value does not make the candidate taken. This is the only input on
  // which the two tests differ, and the asymmetry between the two functions is worth pinning.
  publicCharts['graphvizs-chart-13'] = undefined;
  assert.strictEqual(nextComponentId('chart'), 'graphvizs-chart-13');
  delete publicCharts['graphvizs-chart-13'];
}

// --- image base path ------------------------------------------------------------------------------
{
  assert.strictEqual(imageBasePath(), '', 'the default is empty, not a slash');
  assert.strictEqual(imageBasePath('/assets/'), '/assets/');
  assert.strictEqual(imageBasePath(), '/assets/');
  // As with the render mode, a falsy argument reads rather than writes — so a caller cannot reset
  // the prefix by passing an empty string.
  assert.strictEqual(imageBasePath(''), '/assets/');
  assert.strictEqual(imageBasePath(undefined), '/assets/');
  assert.strictEqual(imageBasePath('/other/'), '/other/');
}

// --- the CORS adapter -----------------------------------------------------------------------------
{
  assert.strictEqual(getCorsAdapter(), undefined, 'none installed to begin with');
  const adapter = (url) => `proxy/${url}`;
  setCorsAdapter(adapter);
  assert.strictEqual(getCorsAdapter(), adapter, 'the function itself is stored, not a wrapper');
  assert.strictEqual(getCorsAdapter()('pic.png'), 'proxy/pic.png');
  // Only functions are accepted, and a rejected value leaves the previous adapter in place rather
  // than clearing it.
  setCorsAdapter('not-a-function');
  assert.strictEqual(getCorsAdapter(), adapter);
  setCorsAdapter(undefined);
  assert.strictEqual(getCorsAdapter(), adapter);
  setCorsAdapter({ call: () => {} });
  assert.strictEqual(getCorsAdapter(), adapter);
  // A second function replaces the first.
  const other = () => 'other';
  setCorsAdapter(other);
  assert.strictEqual(getCorsAdapter(), other);
}

// --- the destroyed-chart guard --------------------------------------------------------------------
{
  // A named error, so a caller holding a stale reference is told why the call failed.
  assert.throws(() => throwChartDestroyed(), { name: 'Error', message: 'Chart has been destroyed' });
  // It takes no arguments and can therefore stand in for any method signature.
  assert.strictEqual(throwChartDestroyed.length, 0);
  assert.throws(() => throwChartDestroyed('anything', 2, {}), /Chart has been destroyed/);
}

console.log('core-chart-registry: all assertions passed');
