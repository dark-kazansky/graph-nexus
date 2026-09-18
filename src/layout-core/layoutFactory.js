/**
 * Configuring and starting a layout run.
 *
 * One factory per graph snapshot, exposing one method per layout the chart offers. Each method
 * translates the chart's own options (`klOpts`) into the layout engine's options (`libgOpts`), builds
 * the property bag, and hands back a runner.
 *
 * The translation is the whole point of this module: chart options are user-facing and stable, while
 * engine options are internal and shaped for the algorithms. Keeping the mapping in one place is what
 * lets the two vocabularies drift apart safely.
 *
 * Refactored from the minified bundle: `Kp` -> createLayoutFactory.
 */

import { buildAnalysisGraph } from '../graph-core/analysisGraph.js';
import { ComponentGroups } from '../graph-core/connectedComponents.js';
import { clampTightness } from './layoutGeometry.js';
import { AdaptiveProxy, LayoutName, createLayout } from './layoutRunner.js';
import { runLayoutAsync, runLayoutSync } from './layoutDrivers.js';
import { LENS_BASE, PACKING_PADDING, buildLayoutProperties } from './layoutProperties.js';

/** Fixed seed used when the caller asks for reproducible output. */
const CONSISTENT_SEED = 7;

/** Overlap removal runs a fixed, small number of passes — it converges quickly. */
const OVERLAP_ITERATIONS = { min: 3, max: 3 };

/** Smallest gap overlap removal will settle for. */
const OVERLAP_MIN_PADDING = 0.5;

/** Initial batch size for the lens layout, which has cheap iterations. */
const LENS_INITIAL_BATCH = 2;

/**
 * @param {object} snapshot `{ vertices, edges }` — the graph to lay out
 * @param {object} sizes provides `box`, `circle` and `bodyRadius` per id
 * @param {?object} adaptiveState slots from `emptyAdaptiveState`, or null for no adaptivity
 */
export function createLayoutFactory(snapshot, sizes, adaptiveState) {
  // `vertices` is a dict keyed by id, so its values are the node list.
  const state = buildAnalysisGraph(Object.values(snapshot.vertices), snapshot.edges);

  /**
   * Works out which nodes are held still, and what the layout should be pinned to.
   *
   * Fixed ids are filtered against the snapshot, so a stale id left over from a previous graph is
   * dropped rather than resolving to a bogus vertex index.
   *
   * CORRUPTION FIXED (GAPS.md §2b). The `firstFixed` branch read
   * `vertexMap.getUniqueInverse("combo")` — a literal method name where a node id belongs.
   * `"combo"` decodes to `n[0]`, and `n` is the freshly filtered list of fixed ids, so the intended
   * value is **the first fixed node**.
   *
   * Corroborated three ways beyond the decode table: the option is called `firstFixed`; the branch is
   * guarded by `fixedIds.length > 0`, which is only meaningful if the array is about to be indexed;
   * and looking up a literal `"combo"` would either throw or return a junk index for any graph
   * without a node of that exact id.
   */
  const resolveFixed = (request) => {
    const fixedIds = request.klOpts.fixed && Array.isArray(request.klOpts.fixed)
      ? request.klOpts.fixed.filter(id => snapshot.vertices[id] !== undefined)
      : [];

    const pinOptions = {};

    if (request.pinTo) {
      if (request.pinTo.firstFixed && fixedIds.length > 0) {
        pinOptions.pinTo = state.vertexMap.getUniqueInverse(fixedIds[0]);
      } else if (request.pinTo.fallback) {
        pinOptions.pinTo = request.pinTo.fallback;
      }
    }

    return {
      nodeIds: fixedIds,
      absolute: Boolean(request.klOpts.absoluteFixed),
      pinOptions,
    };
  };

  /**
   * Creates the layout, wraps it in a driver, and returns a callable runner.
   *
   * Adaptive layouts are handled here rather than per-layout. A slot holding `null` means "adaptive,
   * not yet started", so a proxy is created; a slot holding a proxy means "already running", so it is
   * reset onto the new graph and layout instead. That is what lets an organic layout carry momentum
   * across edits rather than restarting cold. A layout with no slot at all is not adaptive and passes
   * straight through.
   *
   * The runner is a *function* with `cancel`, `state` and `fixConfig` hung off it, so callers can both
   * invoke it and interrogate it.
   *
   * @param {boolean} [synchronous] use the blocking driver instead of the timed one
   */
  const makeRunner = (name, properties, request, fixed, synchronous, initialBatchSize) => {
    let layout = createLayout(name, state.staticGraph, request.libgOpts);

    if (adaptiveState && adaptiveState[name] !== undefined) {
      const existing = adaptiveState[name];
      if (existing === null) {
        adaptiveState[name] = new AdaptiveProxy(state, layout);
      } else {
        existing.reset(state, layout);
      }
      layout = adaptiveState[name];
    }

    const driver = (synchronous ? runLayoutSync : runLayoutAsync)(
      layout, properties, initialBatchSize,
    );

    const runner = (onComplete, onProgress) => driver.start(err => onComplete(err), onProgress);
    runner.cancel = driver.cancel;
    runner.state = state;
    runner.fixConfig = fixed;

    return runner;
  };

  /** Tightness remapped from the 0..10 dial onto -1..1, which is what the engine's scaler wants. */
  const attenuationOf = tightness => clampTightness(tightness) / 5 - 1;

  /**
   * Force-directed layout.
   *
   * `packing` defaults to `'adaptive'` only when the mode is adaptive, and otherwise to `undefined` —
   * left absent rather than set to a value, so the engine applies its own default.
   */
  const organic = (request, synchronous) => {
    const options = request.klOpts;
    const isAdaptive = options.mode === 'adaptive';

    const fixed = resolveFixed(request);
    const properties = buildLayoutProperties(state, sizes, fixed);

    request.libgOpts = Object.assign({
      adaptive: isAdaptive,
      initializationOptions: {
        // Absent rather than null when inconsistent output is fine, so the engine seeds randomly.
        seed: options.consistent ? CONSISTENT_SEED : undefined,
        consistentSeeds: options.consistent,
      },
      liveUpdate: false,
      packing: options.packing ?? (isAdaptive ? 'adaptive' : undefined),
      packingOptions: { padding: PACKING_PADDING, aspectRatio: options.ratio },
      pinTo: fixed.pinOptions?.pinTo,
      scale: { attenuation: attenuationOf(options.tightness) },
    }, request.libgOpts || {});

    // Caller-supplied engine options win: they are the second argument to Object.assign.
    return makeRunner(LayoutName.organic, properties, request, fixed, synchronous);
  };

  /** Packing layout. Takes an explicit group assignment, since packing is about arranging groups. */
  const pack = (request, groups, synchronous) => {
    const options = request.klOpts;

    const fixed = resolveFixed(request);
    const properties = buildLayoutProperties(state, sizes, fixed, groups);
    const isAdaptive = options.mode === 'adaptive';

    request.libgOpts = Object.assign({
      packing: options.packing ?? (isAdaptive ? 'adaptive' : undefined),
      packingOptions: { padding: PACKING_PADDING, aspectRatio: options.ratio },
      pinTo: fixed.pinOptions?.pinTo,
    }, request.libgOpts || {});

    return makeRunner(LayoutName.pack, properties, request, fixed, synchronous);
  };

  /**
   * Overlap removal.
   *
   * Never honours fixed nodes — the config is hardcoded empty. Nothing can be pinned, because a
   * pinned node might be the very thing that has to move for the overlap to clear.
   *
   * Padding is *inverted* from tightness: a tighter setting means less separation, so the proportion
   * is `(10 - tightness) / 100`. Unbounded above, so a large graph can spread as far as it needs.
   */
  const reduceOverlaps = (request, groups, synchronous) => {
    const fixed = { absolute: false, nodeIds: [] };
    const properties = buildLayoutProperties(state, sizes, fixed, groups);

    // Assigned outright rather than merged: overlap removal has no caller-tunable engine options.
    request.libgOpts = {
      iterations: OVERLAP_ITERATIONS,
      padding: {
        proportion: (10 - clampTightness(request.klOpts.tightness)) / 100,
        min: OVERLAP_MIN_PADDING,
        max: Infinity,
      },
    };

    return makeRunner(LayoutName.removeOverlaps, properties, request, fixed, synchronous);
  };

  /**
   * Lens layout.
   *
   * Forces **every** vertex into a single group, since a lens arranges the whole graph as one figure
   * rather than packing components separately. Like overlap removal it pins nothing.
   */
  const lens = (request, synchronous) => {
    const fixed = { absolute: false, nodeIds: [] };
    const allInOneGroup = ComponentGroups.build(new Int32Array(state.nodeList.length));
    const properties = buildLayoutProperties(state, sizes, fixed, allInOneGroup);

    request.libgOpts = {
      // Note: `initializationOpts`, not `initializationOptions` as organic uses. Two spellings of
      // the same idea, preserved because the engine reads them per layout. See GAPS.md §5.
      initializationOpts: { seed: request.klOpts.consistent ? CONSISTENT_SEED : undefined },
      scale: { attenuation: attenuationOf(request.klOpts.tightness), base: LENS_BASE },
      liveUpdate: false,
    };

    return makeRunner(
      LayoutName.lens, properties, request, fixed, synchronous, LENS_INITIAL_BATCH,
    );
  };

  return {
    state,
    adaptiveState: adaptiveState || null,
    organic,
    reduceOverlaps,
    pack,
    lens,
  };
}
