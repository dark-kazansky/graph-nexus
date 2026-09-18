/**
 * The layout dispatcher: validate the request, reconcile the options, and hand off to the right driver.
 *
 * This is the seam between the public `layout(name, ...)` call and the eight layout implementations. It does four
 * things before dispatching:
 *
 *   1. **Rejects an unknown layout name.** The only hard error here — everything else degrades.
 *   2. **Strips options the chosen layout does not support**, rather than letting them be silently ignored. A
 *      caller passing `fixed` to a sequential layout has it deleted, so nothing downstream can act on it.
 *   3. **Reconciles `packing` and `tidy`**, which are two ways of saying the same thing and can disagree.
 *   4. **Chooses a pin point**, so a layout that will be packed afterwards keeps its centre of gravity.
 *
 * Two of the layouts — organic and lens — are engine layouts and run through the factory directly. The other six
 * are implemented in this codebase and are dispatched by name, after seeding the PRNG and assigning radii.
 *
 * Refactored from the minified bundle: `Yb` -> `createLayoutDispatcher` (lines 12291–12338).
 */

import { applyDefaults, createSeededRandom } from '../../chart/coreUtils.js';
import { boxCentre } from '../../layout-core/layoutGeometry.js';
import { boundsOfNodes } from '../../layout-core/nodeMetrics.js';
import { assignLegacyRadii } from '../../layout-core/layoutSizing.js';
import { emptyAdaptiveState, makeLayoutCompletionHandler } from '../../layout-core/layoutDrivers.js';
import { createLayoutFactory } from '../../layout-core/layoutFactory.js';
import { createLayoutGraphBuilder } from './layoutGraphBuilder.js';
import { arrange } from '../packing/arrange.js';
import { runOrganicSync } from '../../layout-core/organicLayout.js';
import { runOrganicComponents } from '../force/organicOrchestrator.js';
import { layoutHierarchy } from './hierarchyLayout.js';
import { layoutSequential } from './sequentialLayout.js';
import {
  LAYOUT_NAMES, LAYOUTS_WITH_CONSISTENT, LAYOUTS_WITH_FIXED, LAYOUTS_WITH_PACKING,
  layoutStructural,
} from './structuralLayout.js';

/**
 * The fixed seed used when `consistent` is set.
 *
 * An arbitrary constant: what matters is only that it is the *same* every run, so a graph laid out twice comes out
 * identical. Passing `null` instead seeds from the clock.
 */
const CONSISTENT_SEED = 900736044081;

/** Default tightness when the caller does not say. */
const DEFAULT_TIGHTNESS = 5;

/**
 * Reconciles `packing` against `tidy`.
 *
 * The two options overlap: `tidy` is the older boolean "pack afterwards or not", and `packing` is the newer named
 * strategy. Rather than pick one, the artifact makes each derivable from the other:
 *
 *   - With **no** `packing`, an explicitly falsy `tidy` sets `packing = 'none'`. A missing or truthy `tidy` leaves
 *     `packing` alone, so the factory's own default applies.
 *   - With a `packing`, `tidy` is **overwritten** to `packing !== 'none'` — so an explicit strategy always wins over
 *     whatever `tidy` said.
 *
 * Only applied for layouts that support packing at all; for the others both options are left untouched.
 *
 * @param {object} options mutated
 */
export function reconcilePackingAndTidy(options) {
  if (options.packing === null || options.packing === undefined) {
    // Note the ordering: a nullish `tidy` is left alone, and only a *present, falsy* one forces 'none'.
    if (options.tidy === null || options.tidy === undefined || options.tidy) return;
    options.packing = 'none';
    return;
  }

  options.tidy = options.packing !== 'none';
}

/**
 * Builds the layout entry point.
 *
 * @param {{fire: Function}} events the current event bus
 * @param {{trigger: Function}} legacyEvents the older bus, fired in parallel
 * @returns {{arrange: Function, extractStructure: object, layout: Function}}
 */
export function createLayoutDispatcher(events, legacyEvents) {
  // One PRNG for the lifetime of the dispatcher, reseeded per run so `consistent` can pin it.
  const random = createSeededRandom();

  // Adaptive bookkeeping, shared across runs so incremental layouts can see the previous one.
  const adaptiveState = emptyAdaptiveState();

  /**
   * Runs a layout.
   *
   * @param {string} name one of `LAYOUT_NAMES`
   * @param {{vertices: Object, edges: Array}} graph
   * @param {() => object} getModel
   * @param {object} sizes
   * @param {object} options mutated: unsupported keys are deleted and packing/tidy reconciled
   * @param {(result: {vertices: Object, updatedEdges: Object}, options: object) => void} onLayoutComplete
   *   called with the finished result and the (possibly mutated) options
   * @param {*} engineOptions extra argument for the engine layouts only
   */
  function layout(name, graph, getModel, sizes, options, onLayoutComplete, engineOptions) {
    legacyEvents.trigger('prechange', 'layout');
    events.fire('prechange', { type: 'layout' });

    if (LAYOUT_NAMES.indexOf(name) < 0) throw new Error('The layout name is not valid.');

    // Deleted rather than ignored, so no later stage can act on an option this layout does not honour.
    if (LAYOUTS_WITH_CONSISTENT.indexOf(name) < 0) delete options.consistent;
    if (LAYOUTS_WITH_FIXED.indexOf(name) < 0) delete options.fixed;

    if (LAYOUTS_WITH_PACKING.indexOf(name) >= 0) reconcilePackingAndTidy(options);

    /** Where the graph currently sits, measured before anything moves. */
    const currentBounds = boundsOfNodes(graph.vertices, sizes.box);

    const layoutFactory = createLayoutFactory(graph, sizes, adaptiveState);

    /**
     * The layout request handed to the factory and to the drivers.
     *
     * The `pinTo.fallback` is the centre of the graph as it stands, but **only** when packing will actually
     * rearrange things. Under `'adaptive'` and `'none'` the packer either preserves positions or does nothing, so
     * pinning to an old centre would fight it rather than help.
     */
    const request = {
      klOpts: applyDefaults(options, { tightness: DEFAULT_TIGHTNESS }),
      pinTo: {
        firstFixed: !!options.pinToFirstFixed,
        fallback: currentBounds
          && options.packing !== 'adaptive'
          && options.packing !== 'none'
          ? boxCentre(currentBounds)
          : undefined,
      },
    };

    legacyEvents.trigger('progress', 'layout', 0);
    events.fire('progress', { task: 'layout', progress: 0 });

    // Note the handler's own parameters read oddly: it takes the options as its "context" and the
    // caller's callback last, invoking it as `onComplete(result, options)`.
    const onComplete = makeLayoutCompletionHandler(
      events, legacyEvents, options, onLayoutComplete,
    );

    /**
     * Reports intermediate progress.
     *
     * Guarded at `< 1`: completion is reported by the completion handler, so emitting a progress event at 1 here
     * would announce the layout as finished before it actually is.
     */
    const onProgress = (fraction) => {
      if (fraction < 1) {
        legacyEvents.trigger('progress', 'layout', fraction);
        events.fire('progress', { task: 'layout', progress: fraction });
      }
    };

    // The two engine layouts run through the factory and never touch the code in this repository.
    if (name === 'organic') {
      layoutFactory.organic(request, engineOptions)(
        () => onComplete(graph.vertices, {}), onProgress,
      );
      return;
    }
    if (name === 'lens') {
      layoutFactory.lens(request, engineOptions)(
        () => onComplete(graph.vertices, {}), onProgress,
      );
      return;
    }

    // A fixed seed makes a layout reproducible; null seeds from the clock.
    random.setSeed(options.consistent ? CONSISTENT_SEED : null);

    /**
     * The packing runner, created **before** the drivers run.
     *
     * The order matters: creating it is what populates `request.libgOpts`, which `layoutSequential` writes to
     * directly when `expanding` is set. It is passed to each driver as the final argument, and the driver calls it
     * with its completion callback — so packing is the last phase of the layout rather than a separate step.
     */
    const runPacking = layoutFactory.pack(request);

    // Radii are needed by every remaining layout. Labels are included except for radial, which
    // measures its own shells and would otherwise double-count them.
    assignLegacyRadii(graph, sizes, name !== 'radial');

    switch (name) {
      case 'standard':
        if (options.mode === 'adaptive') {
          runOrganicSync(graph, sizes, options, random, onComplete);
        } else {
          runOrganicComponents(
            events, legacyEvents, graph, sizes.box, options, random, onComplete, runPacking,
          );
        }
        break;

      case 'hierarchy':
        layoutHierarchy(graph, sizes, getModel, options, false, onComplete, runPacking);
        break;

      case 'sequential':
        layoutSequential(
          graph, sizes, getModel, options, onComplete, layoutFactory, request, runPacking,
        );
        break;

      case 'structural':
        layoutStructural(
          events, legacyEvents, graph, sizes, options, random, onComplete, runPacking,
        );
        break;

      case 'radial':
        // Radial is the hierarchy layout with its `radial` flag set, not a separate implementation.
        layoutHierarchy(graph, sizes, getModel, options, true, onComplete, runPacking);
        break;

      case 'tweak':
        // Tweak nudges an existing drawing, so it runs synchronously and never packs.
        runOrganicSync(graph, sizes, options, random, onComplete);
        break;

      default:
        break;
    }
  }

  return {
    arrange,
    extractStructure: createLayoutGraphBuilder(),
    layout,
  };
}
