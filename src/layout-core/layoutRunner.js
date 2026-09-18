/**
 * Layout driving: adaptive state carry-over, time-sliced execution, and the
 * top-level factory.
 *
 * `AdaptiveProxy` wraps a layout so successive runs over a *changing* graph can
 * reuse the previous result. It keeps the previous run's state and builds id
 * mappings from the old label set to the new one, injecting them as
 * `@@vAdaptive` / `@@eAdaptive` so layouts can tell which nodes and edges are
 * new. Node indices shift as the graph changes; labels do not, which is why the
 * mapping is keyed on them.
 *
 * `SetTimeoutRunner` spreads a layout across timer ticks so the UI stays
 * responsive. It measures how long each iteration takes and sizes the next batch
 * to fit the time budget, so a small graph runs many iterations per tick and a
 * large one runs few.
 *
 * Refactored from the minified bundle. Names come from the `mu` namespace at
 * line 5700:
 *   hu -> AdaptiveProxy   gu -> SetTimeoutRunner
 *   uu -> LayoutName      pu -> createLayout      mu -> layouts
 */

import { buildLabelMapping } from '../core/propertyBags.js';
import { once } from '../chart/coreUtils.js';
import { LayoutProperty, noopLayout } from './layoutCommon.js';
import { PhasedLayout, nodeSizer, boundingBoxFromRadiusProp, circumcircleFromRadiusProp }
  from './phasedLayout.js';
import { createRandomScatter } from './layoutCommon.js';
import { createGroupPacking, diskPacking, removeOverlaps } from '../packing-core/diskPacking.js';
import { createRectPacking, rectPacking, pin } from '../layout/packing/rectPacking.js';
import { createPack, pack } from '../layout/packing/pack.js';
import { createForceDirected, forceDirected } from '../layout/force/forceDirected.js';
import { createOrganic, organic } from '../layout/force/organic.js';
import { createLens, lens, analysisProps } from '../items/lens.js';
import { linkRelaxation } from '../layout/force/linkRelaxation.js';

/** Layout names accepted by `createLayout`. */
export const LayoutName = Object.freeze({
  forceDirected: 'forcedirected',
  random: 'random',
  organic: 'organic',
  diskpacking: 'diskpacking',
  removeOverlaps: 'remove-overlaps',
  rectpacking: 'rectpacking',
  pack: 'pack',
  lens: 'lens',
});

/**
 * Carries layout state across runs of a changing graph.
 *
 * Usage is `reset(labels, layout)` before each run, then `initialize`/`run` as
 * normal. `reset` harvests the *previous* layout's state first — but only if it
 * actually finished, since a half-converged state is worse than none.
 */
export class AdaptiveProxy {
  constructor(currentLabels, layout) {
    this.currLabels = currentLabels;
    this.layout = layout;
    this.state = null;
    this.prevLabels = null;
    this.vMap = null;
    this.eMap = null;
  }

  progress() {
    return this.layout === null ? 1 : this.layout.progress();
  }

  /** Injects the adaptive maps into a property bag, when they exist. */
  addAdaptiveProps(properties) {
    this.props = properties;
    if (this.vMap !== null) properties[LayoutProperty.vAdaptive] = this.vMap;
    if (this.eMap !== null) properties[LayoutProperty.eAdaptive] = this.eMap;
    return properties;
  }

  initialize(properties) {
    if (this.layout === undefined) return;
    this.layout.initialize(this.addAdaptiveProps(properties), this.state);
  }

  run(properties) {
    if (this.layout === undefined) return;
    this.layout.run(this.addAdaptiveProps(properties));
  }

  /**
   * Swaps in a new layout and label set, preserving what the old run learned.
   *
   * @param {{vertexMap: object, edgeMap: object}} labels the new label maps
   * @param {object} layout the layout for the coming run
   */
  reset(labels, layout) {
    const previous = this.layout;

    // Only a completed run's state is worth keeping.
    if (previous !== undefined && typeof previous.state === 'function' && previous.progress() === 1) {
      this.state = previous.state(this.props);
      this.prevLabels = this.currLabels;
    }

    this.layout = layout;

    // Map new indices to old ones through the shared labels. This reads the `labels` PARAMETER and
    // `prevLabels`, never `currLabels`, so its position relative to the `currLabels` assignment below is
    // immaterial — swapping the two is a verified equivalent mutant.
    if (this.prevLabels !== null) {
      this.vMap = buildLabelMapping(labels.vertexMap, this.prevLabels.vertexMap);
      this.eMap = buildLabelMapping(labels.edgeMap, this.prevLabels.edgeMap);
    }

    this.currLabels = labels;
  }
}

/**
 * Runs a layout in time-sliced batches on `setTimeout`.
 *
 * @param {object} layout
 * @param {number} [interval] delay between batches, in ms
 * @param {number} [batchBudget] target wall-clock time per batch, in ms
 * @param {number} [initialBatchSize] iterations to try before any timing data
 */
export class SetTimeoutRunner {
  constructor(layout, interval = 0, batchBudget = 0, initialBatchSize = 1) {
    this.layout = layout;
    this.interval = interval;
    this.batchBudget = batchBudget;
    this.initialBatchSize = initialBatchSize;
    this.timePerIteration = -1;
    this.timeid = -1;
  }

  initialize(properties) {
    this.input = properties;
    if (this.layout.initialize !== undefined) this.layout.initialize(properties);
  }

  /**
   * @param {Function} onComplete called once, with an error or undefined
   * @param {Function} [onBatch] called with progress after each batch
   */
  start(onComplete, onBatch) {
    // `once` guarantees a single completion even if a later batch also throws.
    this.onComplete = once(onComplete);
    this.onBatch = onBatch;
    this.nextStep();
  }

  /**
   * Note `timeid` is a sentinel `-1` when idle but holds whatever `setTimeout` returns when armed — a numeric
   * id in a browser, a `Timeout` **object** under Node. The `>= 0` test survives both because Node's `Timeout`
   * coerces to its numeric id, so this works in either host. It is also **inert**: `clearTimeout(-1)` does
   * nothing, so removing the guard is an equivalent mutant. Kept as the artifact has it.
   */
  cancel() {
    if (this.timeid >= 0) clearTimeout(this.timeid);
  }

  nextStep() {
    try {
      this.work(this.batchBudget);

      if (this.layout.progress() === 1) {
        this.timeid = -1;
        this.onComplete(undefined);
      } else {
        this.timeid = setTimeout(() => this.nextStep(), this.interval);
      }
    } catch (error) {
      this.onComplete(error);
    }
  }

  /**
   * Runs iterations until the budget is spent, adapting the batch size to the
   * measured cost per iteration.
   *
   * Note the budget is a *floor* on work done: at least one batch always runs, so
   * a zero budget still makes progress rather than spinning.
   */
  work(budget) {
    const { layout, input } = this;

    let clock = Date.now();
    const deadline = budget + clock;

    do {
      const batchSize = this.timePerIteration > 0
        ? Math.max(1, Math.ceil(budget / this.timePerIteration))
        : this.initialBatchSize;

      for (let step = 0; step < batchSize && layout.progress() < 1; step++) layout.run(input);

      const elapsed = Date.now() - clock;
      clock += elapsed;
      // Floor the measurement, or a sub-millisecond batch would imply an
      // unbounded batch size next time.
      this.timePerIteration = Math.max(elapsed, 0.01) / batchSize;
    } while (clock < deadline && layout.progress() < 1);

    // `.call(this, ...)` is explicit but redundant: `this.onBatch?.(...)` would bind `this` to the runner
    // anyway, since it is a method call on it. Verified equivalent. Kept because it states the intent — a
    // handler is entitled to read the runner — where the shorthand leaves that to the reader.
    this.onBatch?.call(this, this.layout.progress());
  }
}

/**
 * Builds a layout by name.
 *
 * @param {string} name one of `LayoutName`
 * @param {object} graph required by the graph-aware layouts; ignored by the
 *   packing ones, which work purely from the property bag
 * @throws {Error} on an unrecognised name
 */
export function createLayout(name, graph, opts) {
  switch (name) {
    case LayoutName.organic:
      return createOrganic(graph, opts);
    case LayoutName.lens:
      return createLens(graph, opts);
    case LayoutName.forceDirected:
      return createForceDirected(graph, opts);
    case LayoutName.random:
      return createRandomScatter(opts);
    case LayoutName.diskpacking:
      return createGroupPacking(opts);
    case LayoutName.removeOverlaps:
      return removeOverlaps(opts);
    case LayoutName.rectpacking:
      return createRectPacking(opts);
    case LayoutName.pack:
      return createPack(opts);
    default:
      throw new Error('unknown layout');
  }
}

/** Namespace matching the bundle's `mu`. */
export const layouts = {
  __proto__: null,

  diskpacking: diskPacking,
  rectpacking: rectPacking,
  pack,
  get Names() {
    return LayoutName;
  },
  createLayout,
  get KnownProperties() {
    return LayoutProperty;
  },
  forceDirected,
  organic,
  pin,
  linkRelaxation,
  lens,
  analysisProps,
  AdaptiveProxy,
  SetTimeoutRunner,
  noopLayout,
  PhasedLayout,
  nodeSizer,
  // commonTightness (`Fl`) is omitted: its declaration was lost and it has no
  // call site anywhere in the artifact, so there is nothing to reconstruct from.
  // See GAPS.md section 1.
  boundingBoxFromRadiusProp,
  circumcircleFromRadiusProp,
};
