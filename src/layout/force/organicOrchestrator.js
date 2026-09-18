/**
 * Running the organic layout across a graph's disconnected components.
 *
 * Components are laid out **one at a time, in sequence**, not together. Two disconnected clusters exert
 * no forces on each other, so simulating them jointly would waste every repulsion calculation between
 * them and let them drift arbitrarily far apart; they are packed afterwards instead.
 *
 * That sequencing is what makes the progress arithmetic here non-trivial: each component gets a slice of
 * the overall progress bar proportional to its *estimated* cost, so a graph of one big and ten tiny
 * components reports progress that tracks real work rather than component count.
 *
 * Refactored from the minified bundle: `Bm` -> collapseUnpinnedToCentre, `Tm` -> runOrganicComponents.
 */

import { forEachValue, toArray, toIdLookup } from '../../chart/coreUtils.js';
import { unionBoxList } from '../../geometry/geometry.js';
import { splitIntoComponents } from '../../layout-core/layoutGeometry.js';
import {
  layoutParameters, orientToFurthest, runOrganicAsync, vertexBoxes,
} from '../../layout-core/organicLayout.js';

/** Milliseconds of uninterrupted work before yielding to the event loop. */
const YIELD_AFTER_MS = 16;

/** Components processed back-to-back before yielding regardless of elapsed time. */
const YIELD_AFTER_COMPONENTS = 1e3;

/**
 * Moves every unpinned vertex onto the centroid of the pinned ones.
 *
 * A deliberate reset before layout: starting every free node from one point discards whatever previous
 * arrangement existed, so the result depends only on the graph and not on where things happened to be.
 * Stacking them is harmless because the layout's jitter separates them on the first pass.
 *
 * With no pinned nodes the centroid is the origin, which is the natural neutral start.
 *
 * @param {{fixed?: string[]}} options
 * @param {{vertices: object}} graph mutated in place
 */
export function collapseUnpinnedToCentre(options, graph) {
  const fixedIds = toArray(options.fixed || []);
  const fixedLookup = toIdLookup(fixedIds);

  let centreX = 0;
  let centreY = 0;

  if (fixedIds.length) {
    forEachValue(fixedLookup, (_flag, id) => {
      if (id in graph.vertices) {
        centreX += graph.vertices[id].x;
        centreY += graph.vertices[id].y;
      }
    });

    /*
     * DEVIATION PRESERVED (GAPS.md §5): divided by the number of ids *requested*, not the number
     * actually found. A fixed id naming a node absent from this graph therefore drags the centroid
     * towards the origin. Left as found — the caller is expected to have filtered its fixed list, and
     * `layoutFactory` does exactly that.
     */
    centreX /= fixedIds.length;
    centreY /= fixedIds.length;
  }

  forEachValue(graph.vertices, (_vertex, id) => {
    // Keyed on the vertex's own `id`, matching the artifact, rather than the dictionary key.
    if (fixedLookup[graph.vertices[id].id]) return;
    graph.vertices[id].x = centreX;
    graph.vertices[id].y = centreY;
  });
}

/**
 * Lays out every component in sequence, reporting progress across the whole run.
 *
 * Progress slices are proportional to estimated cost. `tidy` scales the whole range down to
 * `nodeCount / (nodeCount + componentCount)`, reserving the remainder for the packing phase that
 * follows — a graph with many components spends proportionally more of its time packing, so it gets a
 * bigger reserved tail.
 *
 * Between components the loop yields only if it has been running for more than 16ms, so a graph of many
 * trivial components is not slowed by a timer round-trip per component.
 *
 * @param {object} events
 * @param {object} legacyEvents
 * @param {{vertices: object, edges: object[]}} graph
 * @param {function} boxFor `(id, detail) => box`
 * @param {object} options `tightness`, `tidy`, `fixed`
 * @param {object} random
 * @param {function} onComplete `(vertices, {})`
 * @param {Function} [runPacking] packing runner; when given, packing runs before completion is reported
 */
export function runOrganicComponents(
  events, legacyEvents, graph, boxFor, options, random, onComplete, runPacking,
) {
  collapseUnpinnedToCentre(options, graph);

  const nodeCount = Object.keys(graph.vertices).length;
  const components = splitIntoComponents(graph.vertices, graph.edges);

  // The share of the progress bar this phase owns when packing will follow.
  const layoutShare = nodeCount / (nodeCount + components.length);

  const progressStart = 0;
  const progressEnd = options.tidy ? layoutShare : 1;

  /** Parameters per component, and the total estimated cost. */
  const params = [];
  let totalEstimate = 0;

  for (let at = 0; at < components.length; at++) {
    const component = components[at];
    const bounds = unionBoxList(vertexBoxes(component.vertices, boxFor));
    const componentParams = layoutParameters(
      bounds, Object.keys(component.vertices).length, options,
    );
    totalEstimate += componentParams.estTime;
    params.push(componentParams);
  }

  // Carve the range into cost-proportional slices.
  let cursor = 0;
  for (let at = 0; at < components.length; at++) {
    params[at].start = cursor;
    const stop = cursor + (progressEnd - progressStart)
      * (params[at].estTime / totalEstimate);
    params[at].stop = stop;
    cursor = stop;
  }

  let lastYield = Date.now();
  let sinceYield = 0;

  const finish = () => {
    const report = () => onComplete(graph.vertices, {});

    /*
     * CORRUPTION FIXED (GAPS.md §2g, line ~10444). This read `a ? r(t, []) : t()`, calling `random`
     * as a function — `r` is passed to `runOrganicAsync` as its random source seven lines above, so it
     * is certainly not callable. The `X(t, [])` fingerprint again.
     *
     * RECONSTRUCTION REVISED. This was first reconstructed as `setTimeout(report, 0)`, reading `a` as a
     * boolean "defer or not" flag. That was wrong, and the evidence came later from the dispatcher:
     *
     *   1. The dispatcher passes `layoutFactory.pack(request)` as this argument — a **packing runner** of
     *      the form `(onComplete, onProgress) => void`. So `a` is a function at runtime, not a flag.
     *   2. `a` is otherwise unreferenced in this function, the dead-parameter proof used at every other
     *      `X(t, [])` site. Under the old reading it was referenced, but only as a condition.
     *   3. Every sibling driver receiving this same value calls it in exactly this shape:
     *      `runPacking(() => onComplete(...))`.
     *   4. Decisively: the dispatcher applies its packing/tidy reconciliation to `'standard'`, which is
     *      this code path. Under the old reading, packing would **never run** for the standard layout,
     *      contradicting the whole point of the `tidy` option.
     *
     * The surviving first argument is `t`, the report closure, which fits both readings; the parameter's
     * runtime type and the dead-parameter proof are what settle it.
     */
    if (runPacking) runPacking(report); else report();
  };

  const runFrom = (index) => {
    let at = index;
    const component = components[at];
    const componentParams = params[at];

    runOrganicAsync(
      events, legacyEvents, component, componentParams,
      componentParams.start, componentParams.stop, random,
      () => {
        // Normalised per component, so each settles into a reproducible orientation.
        orientToFurthest(component.vertices);

        at++;
        sinceYield++;

        if (at >= components.length) {
          finish();
          return;
        }

        const now = Date.now();
        if (now - lastYield > YIELD_AFTER_MS || sinceYield > YIELD_AFTER_COMPONENTS) {
          lastYield = now;
          sinceYield = 0;
          setTimeout(() => runFrom(at), 0);
        } else {
          // Cheap components continue inline rather than paying for a timer.
          runFrom(at);
        }
      },
    );
  };

  if (components.length > 0) runFrom(0); else onComplete(graph.vertices, {});
}
