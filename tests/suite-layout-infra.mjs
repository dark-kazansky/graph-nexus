/**
 * Persisted suite for the layout **infrastructure**: the seam between the public `layout(name, ...)` call and
 * the individual algorithms, plus the sequential layout's coordinate helpers and the component-creation
 * pipeline that sits underneath the chart.
 *
 * Covered modules (all statically imported so the coverage audit sees them):
 *   layoutDispatcher, layoutFactory, layoutProperties, layoutOrchestrator, layoutGraphBuilder, layoutMath,
 *   hierarchyLayout, radialHierarchy, structuralLayout, sequentialLayout, sequentialAlignment,
 *   sequentialSpacing, sequentialVertical, componentOrdering, componentFactory, componentInstantiation.
 *
 * Three things are worth knowing about how this is tested.
 *
 *  - **The dispatcher is driven for real.** No layout is stubbed: a three-node graph goes in and the real
 *    hierarchy / radial / sequential / structural / organic drivers run to completion. That is deliberate,
 *    because what the dispatcher contributes is *routing and option policy*, and a double would let every
 *    routing decision be wrong while the assertions still passed. Routing is therefore proved by observable
 *    behaviour unique to each driver (see the dispatch section), not by spying.
 *  - **The engine layouts are real too.** `layoutFactory` builds actual engine layouts, so the assertions
 *    there pin the *translation* from chart options (`klOpts`) to engine options (`libgOpts`) — argument
 *    order, merge direction, and which spelling of `initializationOptions` each layout uses.
 *  - **`layoutOrchestrator` is only partially covered.** Its interesting paths (`applyResult`,
 *    `boundsAfterLayout`) need a model with combo ancestry, a widget cache and an animation runner, i.e. most
 *    of the chart. What is pinned here is the surface reachable without one: `updateEdges`, the reconstructed
 *    `isLayingOut`, and `destroy`. Noted at each block.
 *
 * Run: node tests/suite-layout-infra.mjs
 */
import assert from 'node:assert';

import { createLayoutDispatcher, reconcilePackingAndTidy } from '../src/layout/infra/layoutDispatcher.js';
import { createLayoutFactory } from '../src/layout-core/layoutFactory.js';
import {
  LENS_BASE, PACKING_PADDING, buildFixedGroupProperties, buildLayoutProperties,
} from '../src/layout-core/layoutProperties.js';
import { createLayoutOrchestrator } from '../src/layout/infra/layoutOrchestrator.js';
import { createLayoutGraphBuilder } from '../src/layout/infra/layoutGraphBuilder.js';
import { ARROW_AXIS_RATIO, arrowLength } from '../src/render/arrowheads.js';
import { dot2d, layoutMath } from '../src/layout-core/layoutMath.js';
import { layoutHierarchy } from '../src/layout/infra/hierarchyLayout.js';
import {
  applyOrientation, groupByComponentAndLevel, layoutRadial, meanRealNodeRadius,
} from '../src/layout/infra/radialHierarchy.js';
import {
  LAYOUT_NAMES, LAYOUTS_WITH_CONSISTENT, LAYOUTS_WITH_FIXED, LAYOUTS_WITH_PACKING,
  buildStructuralGraph, groupByIdenticalNeighbourhood, layoutStructural, placeUnlessFixed,
} from '../src/layout/infra/structuralLayout.js';
import { adaptiveStateFor, layoutSequential } from '../src/layout/infra/sequentialLayout.js';
import { poolLevelsAcrossComponents, shiftedX } from '../src/layout-core/sequentialAlignment.js';
import {
  distributeGroupPosition, spaceAndPackComponents, spaceLevelsEqually, spaceLevelsJustified,
} from '../src/layout/infra/sequentialSpacing.js';
import {
  assignVerticalCoordinates, gapBetweenLevels, levelExtents,
} from '../src/layout/infra/sequentialVertical.js';
import {
  orderComponentsByPosition, partitionComponentsForPacking,
} from '../src/graph-core/componentOrdering.js';
import {
  create, createChart, createOne, isDomElement, missingElementError, normaliseDefinition,
  reportMissingElement, throwMissingElement,
} from '../src/layout/infra/componentFactory.js';
import { createComponent, instantiateComponent } from '../src/layout/infra/componentInstantiation.js';
import { resetWebglProbe, webglSupported } from '../src/webgl/webglSupport.js';

import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { STYLE } from '../src/core/constants.js';
import { buildAnalysisGraph } from '../src/graph-core/analysisGraph.js';
import { emptyAdaptiveState } from '../src/layout-core/layoutDrivers.js';
import { DUMMY_ID_PREFIX } from '../src/layout-core/layoutGeometry.js';
import { privateCharts, publicCharts, renderingMode } from '../src/chart/chartRegistry.js';

/* ------------------------------------------------------------------ shared harness ------------- */

/**
 * A sizer of the shape every layout expects. Uniform on purpose: with all nodes the same size, any
 * asymmetry in a result comes from the layout rather than from the measurements.
 *
 * `legacyRadius` is required by `assignLegacyRadii`, which the dispatcher calls for every non-engine
 * layout — omit it and every dispatch throws before reaching its driver.
 */
const uniformSizes = (extent = 5) => ({
  box: () => ({ x1: -extent, y1: -extent, x2: extent, y2: extent }),
  circle: (id, detail) => ({ x: 0, y: 0, r: detail === 2 ? extent + 3 : extent }),
  bodyRadius: () => extent,
  legacyRadius: () => extent,
});

/**
 * Waits long enough for a `requestFrame` (a `setTimeout` of one frame here) or a `delay(fn)` plus any promise
 * ticks, so a deferred callback can be asserted rather than merely assumed.
 */
const settled = () => new Promise((resolve) => { setTimeout(resolve, 60); });

/** Event buses that record what they were told, in arrival order. */
const recordingBuses = () => {
  const fired = [];
  const triggered = [];
  const priv = [];
  return {
    fired,
    triggered,
    priv,
    events: {
      fire: (...args) => fired.push(args),
      privateFire: (...args) => priv.push(args),
    },
    legacyEvents: { trigger: (...args) => triggered.push(args) },
  };
};

/**
 * A model that answers `distances(rootId)` for real, by breadth-first search over the graph's edges.
 *
 * Needed rather than stubbed: `assignLevelsByDistance` levels every node by its graph distance to the
 * nearest root, so a model returning `{}` leaves the whole graph unlevelled and every hierarchy/sequential
 * assertion downstream becomes vacuous.
 */
const bfsModel = (graph) => {
  const neighbours = {};
  const link = (from, to) => {
    (neighbours[from] = neighbours[from] || []).push(to);
  };
  graph.edges.forEach((edge) => { link(edge.id1, edge.id2); link(edge.id2, edge.id1); });

  return {
    getNodes: () => graph.vertices,
    /**
     * `{distance, one}` — the hop count and the node ids along one shortest path.
     *
     * Real rather than stubbed because `reconnectOrphans` reads `bestPath.one` with no guard (a documented
     * fragility, GAPS §5), so a stub that returns `{}` turns any orphaned node into a TypeError.
     */
    shortestPaths(from, to) {
      const parents = { [from]: null };
      const queue = [from];
      while (queue.length > 0) {
        const at = queue.shift();
        if (at === to) break;
        (neighbours[at] || []).forEach((next) => {
          if (parents[next] === undefined) {
            parents[next] = at;
            queue.push(next);
          }
        });
      }
      if (parents[to] === undefined) return { distance: Infinity, one: [] };
      const path = [];
      for (let at = to; at !== null; at = parents[at]) path.unshift(at);
      return { distance: path.length - 1, one: path };
    },
    /** `{nodes}` for the union of the given ids' neighbours — what the custom-level fill asks for. */
    neighbours: (ids) => {
      const found = new Set();
      (ids || []).forEach(id => (neighbours[id] || []).forEach(next => found.add(next)));
      return { nodes: [...found] };
    },
    distances(rootId) {
      const found = { [rootId]: 0 };
      const queue = [rootId];
      while (queue.length > 0) {
        const at = queue.shift();
        (neighbours[at] || []).forEach((next) => {
          if (found[next] === undefined) {
            found[next] = found[at] + 1;
            queue.push(next);
          }
        });
      }
      return found;
    },
  };
};

/** `a-b` connected plus an isolated `c`: enough to exercise components without being slow. */
const smallGraph = () => ({
  vertices: {
    a: { id: 'a', x: 0, y: 0, r: 5, lc: 1, d: {} },
    b: { id: 'b', x: 30, y: 0, r: 5, lc: 1, d: {} },
    c: { id: 'c', x: 90, y: 40, r: 5, lc: 0, d: {} },
  },
  edges: [{ id: 'a-b', id1: 'a', id2: 'b', links: [], numLinks: 1, arrowSize: 0 }],
});

/** Runs a dispatch and returns what the completion handler received, or the error it threw. */
const dispatch = (name, options, graph = smallGraph(), sizes = uniformSizes()) => {
  const buses = recordingBuses();
  const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
  const seen = [];
  let thrown = null;
  try {
    dispatcher.layout(
      name, graph, () => bfsModel(graph), sizes, options,
      (result, usedOptions) => seen.push({ result, usedOptions }),
    );
  } catch (error) {
    thrown = error;
  }
  return { buses, seen, thrown, graph, options };
};

/* ------------------------------------------------------------------ layoutMath ------------------ */
{
  // The whole point of this module is that the bundle's public names still resolve after the rename, so
  // the assertion that matters is presence, not behaviour.
  const expected = [
    'nbody', 'delaunay', 'hull', 'circlePacking', 'binPacking', 'radialExtents', 'dbscan',
    'LinearQuadTree', 'Rect', 'fastStress', 'origin', 'unit', 'dot', 'lerp2d',
    'circleIntersecting', 'pointExtents', 'circleExtents', 'rectExtents',
  ];
  expected.forEach((name) => {
    assert.notStrictEqual(layoutMath[name], undefined, `layoutMath.${name} must resolve`);
  });
  // `__proto__: null` means the namespace inherits nothing — a lookup miss cannot land on Object.prototype.
  assert.strictEqual(Object.getPrototypeOf(layoutMath), null);
}
{
  // `dot` is a RECONSTRUCTION (GAPS §1): nothing in the artifact calls it, so its shape is only pinned
  // here. Two-dimensional dot product, and the namespace alias must be the same function.
  assert.strictEqual(dot2d({ x: 3, y: 4 }, { x: 2, y: 1 }), 10);
  assert.strictEqual(dot2d({ x: 1, y: 0 }, { x: 0, y: 1 }), 0, 'perpendicular vectors give zero');
  assert.strictEqual(layoutMath.dot, dot2d, 'the original public name aliases the same function');
}
{
  // `Rect` is a getter, not a value. If it were a plain property the boxes namespace would be captured at
  // module load; as a getter it is resolved per access, which is what breaks an import cycle here.
  const descriptor = Object.getOwnPropertyDescriptor(layoutMath, 'Rect');
  assert.strictEqual(typeof descriptor.get, 'function', 'Rect is deliberately lazy');
  assert.strictEqual(layoutMath.Rect, layoutMath.Rect, 'and stable across reads');
}

/* ------------------------------------------------------------------ name lists ------------------ */
{
  // These four lists *are* the dispatcher's option policy, so their membership is load-bearing: adding a
  // name to `LAYOUTS_WITH_FIXED` silently changes what `fixed` does for that layout.
  assert.deepStrictEqual(LAYOUT_NAMES, [
    'standard', 'hierarchy', 'lens', 'sequential', 'radial', 'structural', 'tweak', 'organic',
  ]);
  assert.deepStrictEqual(LAYOUTS_WITH_CONSISTENT, ['standard', 'lens', 'structural', 'organic']);
  assert.deepStrictEqual(LAYOUTS_WITH_FIXED, ['standard', 'tweak', 'organic']);
  assert.deepStrictEqual(LAYOUTS_WITH_PACKING, [
    'standard', 'structural', 'organic', 'radial', 'hierarchy', 'sequential',
  ]);
}
{
  // `structural` honours `consistent` but NOT `fixed`, which is what makes the documented behaviour of
  // `buildStructuralGraph` (class pseudo-nodes always unpinned) intended rather than a bug.
  assert.ok(LAYOUTS_WITH_CONSISTENT.includes('structural'));
  assert.ok(!LAYOUTS_WITH_FIXED.includes('structural'));
  // `tweak` nudges an existing drawing and never packs, so it is absent from the packing list.
  assert.ok(!LAYOUTS_WITH_PACKING.includes('tweak'));
  assert.ok(!LAYOUTS_WITH_PACKING.includes('lens'));
}

/* ------------------------------------------------------------------ packing / tidy --------------- */
{
  // No `packing` and a *present, falsy* `tidy`: the only case that forces 'none'.
  const options = { tidy: false };
  reconcilePackingAndTidy(options);
  assert.strictEqual(options.packing, 'none');
  assert.strictEqual(options.tidy, false, 'tidy is left as the caller set it');
}
{
  // A nullish `tidy` is deliberately left alone, so the factory's own default applies. Asserting the
  // absence is the point: setting `packing` here would override a default nobody asked to override.
  const missing = {};
  reconcilePackingAndTidy(missing);
  assert.deepStrictEqual(missing, {}, 'nothing is invented when neither option is given');

  const nulled = { tidy: null };
  reconcilePackingAndTidy(nulled);
  assert.strictEqual(nulled.packing, undefined, 'null tidy is not the same as false tidy');
}
{
  // A truthy tidy also leaves packing absent.
  const options = { tidy: true };
  reconcilePackingAndTidy(options);
  assert.strictEqual(options.packing, undefined);
}
{
  // An explicit strategy always wins: `tidy` is overwritten from it, not merged with it.
  const options = { packing: 'circle', tidy: false };
  reconcilePackingAndTidy(options);
  assert.strictEqual(options.tidy, true, 'a real strategy means "tidy" whatever the caller said');
  assert.strictEqual(options.packing, 'circle');

  const none = { packing: 'none', tidy: true };
  reconcilePackingAndTidy(none);
  assert.strictEqual(none.tidy, false, "and 'none' means not tidy, again whatever the caller said");
}

/* ------------------------------------------------------------------ dispatch --------------------- */
{
  // An unknown name is the ONE hard error in the dispatcher — everything else degrades. It is thrown
  // after the prechange events, which is observable and preserved.
  const { thrown, buses, seen } = dispatch('sideways', {});
  assert.ok(thrown instanceof Error);
  assert.strictEqual(thrown.message, 'The layout name is not valid.');
  assert.strictEqual(seen.length, 0, 'nothing completes');
  assert.deepStrictEqual(buses.triggered[0], ['prechange', 'layout']);
  assert.deepStrictEqual(buses.fired[0], ['prechange', { type: 'layout' }]);
}
{
  // Unsupported options are DELETED, not ignored, so no later stage can act on them. `hierarchy`
  // supports neither `consistent` nor `fixed`.
  const options = { consistent: true, fixed: ['a'], tightness: 5 };
  const { seen } = dispatch('hierarchy', options);
  assert.strictEqual(seen.length, 1, 'hierarchy ran to completion');
  assert.ok(!('consistent' in options), 'consistent deleted for hierarchy');
  assert.ok(!('fixed' in options), 'fixed deleted for hierarchy');
}
{
  // `standard` is in both lists, so the same options survive untouched — proving the deletion above is
  // driven by the lists rather than being unconditional.
  const options = { consistent: true, fixed: ['a'] };
  dispatch('standard', options);
  assert.strictEqual(options.consistent, true);
  assert.deepStrictEqual(options.fixed, ['a']);
}
{
  // Packing reconciliation happens only for layouts in LAYOUTS_WITH_PACKING. `hierarchy` is; `tweak` is
  // not, and its options come back with no `packing` invented.
  const packed = { tidy: false };
  dispatch('hierarchy', packed);
  assert.strictEqual(packed.packing, 'none', 'reconciled for a packing layout');

  const unpacked = { tidy: false };
  dispatch('tweak', unpacked);
  assert.strictEqual(unpacked.packing, undefined, 'left alone for a layout that never packs');
}
{
  // ROUTING PROOF for `sequential`. `layoutSequential` reads `settings.orderBy.property` with no guard —
  // a documented, unvalidated precondition (GAPS §5). So a missing `orderBy` throwing a TypeError is
  // behaviour unique to that driver, and is what proves the name routed there rather than anywhere else.
  const { thrown } = dispatch('sequential', {});
  assert.ok(thrown instanceof TypeError);
  assert.match(thrown.message, /property/);
}
{
  // With `orderBy` supplied the sequential driver completes, and reports through the completion handler
  // with the (mutated) options as its second argument.
  const options = { orderBy: { property: 'group' } };
  const { seen } = dispatch('sequential', options);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].usedOptions, options, 'the caller sees its own options object back');
  assert.deepStrictEqual(Object.keys(seen[0].result).sort(), ['updatedEdges', 'vertices']);
}
{
  // ROUTING PROOF for `radial` vs every other name. Radii are assigned with labels included *except* for
  // radial, which measures its own shells and would double-count them: `assignLegacyRadii(graph, sizes,
  // name !== 'radial')`. Recording the flag the sizer is called with therefore reads the dispatcher's
  // per-name decision directly, without depending on the geometry the driver then produces.
  const flags = [];
  const spySizes = () => Object.assign(uniformSizes(), {
    legacyRadius: (id, includeLabels) => { flags.push(includeLabels); return 5; },
  });

  dispatch('radial', { tidy: true }, smallGraph(), spySizes());
  assert.ok(flags.length > 0, 'radial assigns radii');
  assert.ok(flags.every(flag => flag === false), 'radial excludes labels');

  flags.length = 0;
  dispatch('hierarchy', { tidy: true }, smallGraph(), spySizes());
  assert.ok(flags.every(flag => flag === true), 'every other layout includes labels');

  // Both names still reach `layoutHierarchy` and complete: radial is that driver with a flag set, not a
  // separate implementation.
  assert.strictEqual(dispatch('radial', { tidy: true }).seen.length, 1);
  assert.strictEqual(dispatch('hierarchy', { tidy: true }).seen.length, 1);
}
{
  // Progress is reported at 0 on both buses when a layout starts, and the guard in `onProgress` means no
  // progress event ever announces 1 — completion does that.
  const { buses, seen } = dispatch('hierarchy', { tidy: true });
  assert.strictEqual(seen.length, 1);
  const progress = buses.fired.filter(([name]) => name === 'progress');
  assert.ok(progress.length > 0, 'at least the initial progress event');
  assert.deepStrictEqual(progress[0], ['progress', { task: 'layout', progress: 0 }]);
  // The dispatcher's own `onProgress` is guarded at `< 1`, so the single event reporting 1 is the one the
  // completion handler emits — and it is the last one. Announcing 1 from a batch would mark the layout
  // finished before the packing phase had run.
  const completions = progress.filter(([, payload]) => payload.progress === 1);
  assert.strictEqual(completions.length, 1, 'exactly one progress event claims 1');
  assert.strictEqual(progress[progress.length - 1], completions[0], 'and it is the final one');
  assert.deepStrictEqual(
    buses.triggered.filter(([name]) => name === 'progress').pop(),
    ['progress', 'layout', 1],
    'the legacy bus is told in parallel',
  );
}
{
  // Degenerate: an empty graph. Every driver must still complete rather than throwing on a zero-node
  // component list — this is the path a chart with nothing on it takes.
  ['hierarchy', 'radial', 'standard', 'tweak', 'structural'].forEach((name) => {
    const { seen, thrown } = dispatch(name, { tidy: true }, { vertices: {}, edges: [] });
    assert.strictEqual(thrown, null, `${name} survives an empty graph`);
    assert.strictEqual(seen.length, 1, `${name} completes on an empty graph`);
    assert.deepStrictEqual(seen[0].result.vertices, {});
  });
}
{
  // Degenerate: a single node, no edges. Radial is the interesting one — a lone node on the innermost
  // ring goes to the centre, which is the `isInnermost && ids.length === 1` branch of `radiusToFit`.
  const single = () => ({ vertices: { only: { id: 'only', x: 12, y: -3, r: 5, lc: 0, d: {} } }, edges: [] });
  const { seen, thrown } = dispatch('radial', { tidy: true }, single());
  assert.strictEqual(thrown, null);
  const placed = seen[0].result.vertices.only;
  assert.ok(Number.isFinite(placed.x) && Number.isFinite(placed.y), 'a lone node gets real coordinates');
}
{
  // Degenerate: two disconnected components. Every node must come back with finite coordinates and the
  // node set must be unchanged — the synthetic dummy nodes the hierarchy phase inserts are dropped again
  // before the caller sees the result, so a `_dummy` leaking out here would be a real defect.
  //
  // Note the *positions* are not asserted: the packing phase runs after the driver and rearranges the
  // components, so component restore is pinned at the `layoutHierarchy` level below where packing is a
  // no-op instead.
  const { seen } = dispatch('hierarchy', {}, smallGraph());
  const vertices = seen[0].result.vertices;
  assert.deepStrictEqual(Object.keys(vertices).sort(), ['a', 'b', 'c']);
  Object.values(vertices).forEach((item) => {
    assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y), `${item.id} is placed`);
    assert.ok(!item.id.startsWith(DUMMY_ID_PREFIX), 'no synthetic node survives');
  });
}
{
  // The dispatcher's other two exports are wiring, and worth pinning because they are what the
  // orchestrator calls: `arrange` is passed straight through and `extractStructure` is a built builder.
  const buses = recordingBuses();
  const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
  assert.strictEqual(typeof dispatcher.arrange, 'function');
  assert.strictEqual(typeof dispatcher.extractStructure, 'function');
  assert.strictEqual(typeof dispatcher.layout, 'function');
}

/*
 * THE DISPATCHER'S OBSERVABLE SURFACE, driven properly.
 *
 * Mutation showed the blocks above were checking that each name COMPLETES, not what it dispatched to.
 * A large number of mutants survived them; the measured figures are in
 * tests/mutation-fragments/layout-infra.md rather than quoted here, because the run that first wrote this
 * block was interrupted before it recorded any. The gaps:
 *
 *  - `organic` and `lens` were never dispatched at all, so the two early returns, the factory calls, the
 *    engine-options argument and the entire `onProgress` guard were untested.
 *  - Only `hierarchy`/`standard` were used for the option-deletion lists, and those two agree on every
 *    entry that distinguishes the lists. `structural`, `tweak` and `lens` are the discriminating names.
 *  - `standard` is in `LAYOUTS_WITH_PACKING` at index 0, so `indexOf(name) >= 0` and `> 0` disagree only
 *    for that one name — and it was never reconciled.
 *  - Nothing observed the seed, so `consistent` could be ignored, inverted or always applied.
 *  - No positions were asserted for any driver, so `radial`'s flag could be flipped either way, the
 *    packing runner could be withheld from any driver, `tweak` could be routed through the component
 *    orchestrator, and `mode: 'adaptive'` could be inverted.
 *  - `klOpts` and `pinTo` reach the engine layouts only, so they need `organic` to be observed at all.
 *
 * The engine layouts are real here, as they are in the factory section. Positions are asserted exactly,
 * under `consistent: true` so the run is reproducible.
 */

/** Reads the graph's positions after a dispatch. */
const positionsAfter = graph => Object.fromEntries(
  Object.values(graph.vertices).map(item => [item.id, [item.x, item.y]]),
);

/** `r` over `x`,`y` over `z` — a three-level component, so radial and cartesian differ visibly. */
const levelledGraph = () => ({
  vertices: {
    r: { id: 'r', x: 0, y: 0, r: 5, lc: 2, d: {} },
    x: { id: 'x', x: 10, y: 0, r: 5, lc: 2, d: {} },
    y: { id: 'y', x: 20, y: 0, r: 5, lc: 1, d: {} },
    z: { id: 'z', x: 30, y: 0, r: 5, lc: 1, d: {} },
  },
  edges: [
    { id: 'r-x', id1: 'r', id2: 'x', links: [], numLinks: 1, arrowSize: 0 },
    { id: 'r-y', id1: 'r', id2: 'y', links: [], numLinks: 1, arrowSize: 0 },
    { id: 'x-z', id1: 'x', id2: 'z', links: [], numLinks: 1, arrowSize: 0 },
  ],
});

{
  // An explicitly NULL packing is nullish, so it is treated like an absent one: the falsy `tidy` still
  // forces `'none'`. Testing `undefined` alone would let the null arm of the test be deleted, and testing
  // only `tidy: null` (as the block above does) never puts a value in `packing` at all.
  const nulled = { packing: null, tidy: false };
  reconcilePackingAndTidy(nulled);
  assert.strictEqual(nulled.packing, 'none');
  assert.strictEqual(nulled.tidy, false, 'and tidy is not derived back from it');

  // With a truthy tidy the nullish packing is left exactly as the caller wrote it — null, not 'none' and
  // not overwritten from tidy.
  const nulledTruthy = { packing: null, tidy: true };
  reconcilePackingAndTidy(nulledTruthy);
  assert.strictEqual(nulledTruthy.packing, null);
  assert.strictEqual(nulledTruthy.tidy, true);
}
{
  // THE OPTION LISTS ARE DISCRIMINATED. `hierarchy` and `standard` are the two names that cannot tell the
  // consistent list from the fixed list, because one is in neither and the other in both. These three can:
  // `structural` and `lens` honour `consistent` only, `tweak` honours `fixed` only.
  const structural = { consistent: true, fixed: ['a'], tightness: 5 };
  dispatch('structural', structural);
  assert.deepStrictEqual(Object.keys(structural), ['consistent', 'tightness'], 'structural: fixed goes');

  const tweak = { consistent: true, fixed: ['a'], tightness: 5 };
  dispatch('tweak', tweak);
  assert.deepStrictEqual(Object.keys(tweak), ['fixed', 'tightness'], 'tweak: consistent goes');

  const lens = { consistent: true, fixed: ['a'], tightness: 5 };
  dispatch('lens', lens);
  assert.deepStrictEqual(Object.keys(lens), ['consistent', 'tightness'], 'lens: fixed goes');
}
{
  // `standard` is the FIRST entry of `LAYOUTS_WITH_PACKING`, so its index is 0 and it is the only name for
  // which `indexOf(name) >= 0` and `indexOf(name) > 0` disagree. It must still be reconciled.
  const options = { tidy: false, consistent: true, tightness: 5 };
  dispatch('standard', options);
  assert.strictEqual(options.packing, 'none', 'the layout at index 0 is still a packing layout');
}
{
  // THE SEED. `consistent` pins the PRNG to a fixed constant, so the same graph laid out twice comes out
  // identical; without it the seed comes from the clock and two runs diverge. The exact coordinates pin the
  // constant itself — a different seed reproduces just as faithfully, so reproducibility alone cannot see it.
  const first = dispatch('standard', { consistent: true, tightness: 5 });
  const second = dispatch('standard', { consistent: true, tightness: 5 });
  assert.deepStrictEqual(positionsAfter(first.graph), positionsAfter(second.graph));
  // THESE THREE COORDINATES MOVED WHEN THE `createSeededRandom` PORT ERROR WAS REVERSED. They read
  // `a: [0.8629437376807942, 41.470105600169134]`, `b: [23.9834630944234, -0.21385649301007703]`,
  // `c: [89.13705626231922, -1.4701056001691306]` while `coreUtils.createSeededRandom` carried an added
  // `Math.floor` on the second term of artifact:465. The artifact truncates neither term, so the stream
  // differs from the first draw, and `consistent: true` feeds that stream straight into placement.
  //
  // This assertion is doing exactly its job by moving: it exists to pin the seed constant, and it turns
  // out to pin the generator's arithmetic too. Reproducibility (the `first`/`second` comparison above) is
  // unaffected either way, which is precisely why the exact coordinates are here.
  assert.deepStrictEqual(positionsAfter(first.graph), {
    a: [-1.8134503523953356, 39.44519436891697],
    b: [32.01264536465178, 5.860877200746389],
    c: [91.81345035239534, 0.5548056310830276],
  });

  const clockA = dispatch('standard', { tightness: 5 });
  const clockB = dispatch('standard', { tightness: 5 });
  assert.notDeepStrictEqual(
    positionsAfter(clockA.graph), positionsAfter(clockB.graph),
    'without `consistent` the seed comes from the clock, so two runs differ',
  );
}
{
  // THE COMPONENT ORCHESTRATOR IS HANDED `sizes.box`, and it measures each component with it to derive that
  // component's starting temperature. With the default 5-unit boxes the temperature is set by the node
  // count instead (`120 * sqrt(n) / 2` dominates the measured extent), so the measurement is invisible —
  // which is exactly why passing the wrong sizer survived every assertion above.
  //
  // A 300-unit box makes the measured extent dominate, and the positions then depend on it. Three nodes in
  // a chain also keep the run to a single batch, so it completes inline and can be asserted exactly.
  const wideBoxes = () => ({
    box: () => ({ x1: -300, y1: -300, x2: 300, y2: 300 }),
    circle: (id, detail) => ({ x: 0, y: 0, r: detail === 2 ? 8 : 5 }),
    bodyRadius: () => 5,
    legacyRadius: () => 5,
  });
  const chain = () => ({
    vertices: {
      a: { id: 'a', x: 0, y: 0, r: 5, lc: 1, d: {} },
      b: { id: 'b', x: 21, y: 13, r: 5, lc: 1, d: {} },
      c: { id: 'c', x: 42, y: 26, r: 5, lc: 1, d: {} },
    },
    edges: [
      { id: 'a-b', id1: 'a', id2: 'b', links: [], numLinks: 1, arrowSize: 0 },
      { id: 'b-c', id1: 'b', id2: 'c', links: [], numLinks: 1, arrowSize: 0 },
    ],
  });
  const wide = dispatch('standard', { consistent: true, tightness: 5 }, chain(), wideBoxes());
  assert.strictEqual(wide.seen.length, 1, 'a three-node chain finishes in one batch');
  assert.deepStrictEqual(positionsAfter(wide.graph), {
    a: [-0.2982626319804744, -4.7653905792771525],
    b: [42.29826263198047, 13],
    c: [0.38842159598417325, 30.765390579277152],
  });
  // With small boxes the node count sets the temperature instead, and the result is different — so the
  // measurement really is being used above rather than ignored.
  const narrow = dispatch('standard', { consistent: true, tightness: 5 }, chain(), uniformSizes());
  assert.deepStrictEqual(positionsAfter(narrow.graph), {
    a: [52.09033452743967, 12.99999999999999],
    b: [14.882777900427357, 0.8846042265406666],
    c: [-10.090334527439673, 25.115395773459337],
  });
}
{
  // `mode: 'adaptive'` routes `standard` to the SYNCHRONOUS organic run instead of the per-component
  // orchestrator — a different algorithm, and therefore different coordinates. Only exact positions can
  // see this: both paths complete and both produce finite coordinates.
  const adaptive = dispatch('standard', { consistent: true, tightness: 5, mode: 'adaptive' });
  assert.deepStrictEqual(positionsAfter(adaptive.graph), {
    a: [-37.433692966663095, 2.352964304889067],
    b: [2.1656516907010603, 0.5928237687448309],
    c: [89.33241861588691, 42.19451070053993],
  });
  // An unrecognised mode takes the component path, i.e. the same result as no mode at all.
  const other = dispatch('standard', { consistent: true, tightness: 5, mode: 'incremental' });
  assert.deepStrictEqual(positionsAfter(other.graph), {
    a: [-1.8134503523953356, 39.44519436891697],
    b: [32.01264536465178, 5.860877200746389],
    c: [91.81345035239534, 0.5548056310830276],
  });
}
{
  // SYNCHRONOUS VERSUS BATCHED, which is what actually separates the two organic entry points.
  //
  // `tweak` and `standard` under `mode: 'adaptive'` run the blocking organic pass and report completion
  // before `layout` returns. Plain `standard` goes through the per-component orchestrator, which yields
  // between components — so on a graph large enough to need more than one batch it has NOT completed yet.
  //
  // This is the channel to use rather than coordinates, because `tweak` is absent from
  // `LAYOUTS_WITH_CONSISTENT`: its `consistent` option is deleted before it runs, so its output is
  // clock-seeded and irreproducible by design. An exact-position assertion for it would be flaky.
  const wideGraph = () => {
    const vertices = {};
    const edges = [];
    for (let at = 0; at < 60; at++) {
      vertices[`n${at}`] = { id: `n${at}`, x: (at * 37) % 400, y: (at * 53) % 300, r: 5, lc: 1, d: {} };
      if (at > 0) {
        edges.push({
          id: `e${at}`, id1: `n${at - 1}`, id2: `n${at}`, links: [], numLinks: 1, arrowSize: 0,
        });
      }
    }
    return { vertices, edges };
  };
  assert.strictEqual(
    dispatch('tweak', { tightness: 5 }, wideGraph()).seen.length, 1,
    'tweak completes inline: it is the synchronous nudge, not the orchestrator',
  );
  assert.strictEqual(
    dispatch('standard', { consistent: true, tightness: 5, mode: 'adaptive' }, wideGraph()).seen.length, 1,
    'adaptive standard is the synchronous run too',
  );
  assert.strictEqual(
    dispatch('standard', { consistent: true, tightness: 5 }, wideGraph()).seen.length, 0,
    'plain standard yields between components and has not finished yet',
  );
  assert.strictEqual(
    dispatch('standard', { consistent: true, tightness: 5, mode: 'other' }, wideGraph()).seen.length, 0,
    'and only the exact string `adaptive` selects the synchronous path',
  );

  // `structural` collapses identical neighbourhoods, lays the classes out and fans them back — and its
  // packing runner IS supplied, unlike tweak's.
  const structural = dispatch('structural', { consistent: true, tightness: 5 });
  assert.deepStrictEqual(positionsAfter(structural.graph), {
    a: [32.01264536465178, 5.860877200746389],
    b: [-1.8134503523953356, 39.44519436891697],
    c: [91.81345035239534, 0.5548056310830276],
  });
}
{
  // `radial` IS `layoutHierarchy` WITH ITS FLAG SET, and the flag has to be set the right way round. The
  // legacy-radius spy above reads the dispatcher's per-name decision but not the flag it passes on, so this
  // compares the geometry: the cartesian layout puts a level on a shared y, the radial one on a ring.
  const cartesian = dispatch('hierarchy', { top: ['r'], packing: 'circle' }, levelledGraph());
  assert.deepStrictEqual(positionsAfter(cartesian.graph), {
    r: [15, -34], x: [-2, 0], y: [32, 0], z: [-2, 34],
  });
  const radial = dispatch('radial', { top: ['r'], packing: 'circle' }, levelledGraph());
  assert.deepStrictEqual(positionsAfter(radial.graph), {
    r: [4.989636736467276, 0.4551459913296325],
    x: [24.989636736467276, 0.4551459913296325],
    y: [-14.989636736467276, -0.4551459913296335],
    z: [44.989636736467276, 0.4551459913296325],
  });
  // And the packing STRATEGY reaches the packer: 'adaptive' preserves positions where it can, so it lands
  // somewhere else again.
  const adaptivePacked = dispatch('hierarchy', { top: ['r'], packing: 'adaptive' }, levelledGraph());
  assert.deepStrictEqual(positionsAfter(adaptivePacked.graph), {
    r: [23.5, -34], x: [6.5, 0], y: [40.5, 0], z: [6.5, 34],
  });
}
{
  // THE TWO ENGINE LAYOUTS. Each returns from the dispatcher BEFORE the switch, and before the seeding, the
  // packing runner and the radius assignment — so the proof has two halves: each produces geometry the other
  // does not, and neither reaches `assignLegacyRadii`.
  //
  // Positions are compared to each other rather than to literals: they depend on engine state that earlier
  // blocks in this suite have already touched. Reproducibility is asserted first, so the inequalities below
  // cannot pass by drift.
  const engineRun = (name, options) => {
    const flags = [];
    const sizes = Object.assign(uniformSizes(), {
      legacyRadius: (id, includeLabels) => { flags.push(includeLabels); return 5; },
    });
    const run = dispatch(name, { ...options }, smallGraph(), sizes);
    return { positions: positionsAfter(run.graph), flags, seen: run.seen.length };
  };

  const organic = engineRun('organic', { consistent: true, tightness: 5 });
  const organicAgain = engineRun('organic', { consistent: true, tightness: 5 });
  const lens = engineRun('lens', { consistent: true, tightness: 5 });

  assert.strictEqual(organic.seen, 1, 'organic completes');
  assert.strictEqual(lens.seen, 1, 'lens completes');
  assert.deepStrictEqual(
    organic.positions, organicAgain.positions,
    'a consistent engine run is reproducible — which is what makes the comparisons below meaningful',
  );
  assert.notDeepStrictEqual(
    organic.positions, lens.positions, 'the two engine layouts are distinguishable',
  );
  // Radii are assigned for every layout implemented in this repository and for NEITHER engine layout,
  // because both return first. An empty call list is the observable form of that early return.
  assert.deepStrictEqual(organic.flags, [], 'organic returns before the radius pass');
  assert.deepStrictEqual(lens.flags, [], 'lens returns before the radius pass');
  // Contrast: a repository layout does reach it.
  assert.ok(engineRun('hierarchy', { tidy: true }).flags.length > 0);
}
{
  // `klOpts` DEFAULTS TIGHTNESS TO 5, and the default does NOT override a caller who said otherwise. Only
  // the engine layouts read `klOpts.tightness` (as `clamp(t) / 5 - 1`), so `organic` is where this is
  // visible at all.
  const at = (tightness) => {
    const options = { consistent: true };
    if (tightness !== undefined) options.tightness = tightness;
    return positionsAfter(dispatch('organic', options).graph);
  };
  // Reproducible first, so none of the inequalities below can be satisfied by noise.
  assert.deepStrictEqual(at(5), at(5));
  assert.notDeepStrictEqual(at(0), at(10), 'tightness reaches the engine');
  assert.notDeepStrictEqual(at(0), at(5));
  assert.notDeepStrictEqual(at(5), at(10));
  // Absent tightness behaves as 5 — the default — and as neither of the extremes, nor as 4.
  assert.deepStrictEqual(at(undefined), at(5), 'the default is 5');
  assert.notDeepStrictEqual(at(undefined), at(0));
  assert.notDeepStrictEqual(at(undefined), at(4));
  assert.notDeepStrictEqual(at(undefined), at(10));
  // A caller's own tightness survives, so the defaults go UNDER the options rather than over them.
  assert.notDeepStrictEqual(at(0), at(undefined), 'the default does not overwrite an explicit value');
}
{
  // PINNING, proved by the two things a pin actually guarantees.
  //
  // `pinTo.firstFixed` pins to the FIRST FIXED NODE: `b` was at (30, 0) and is still at exactly (30, 0)
  // afterwards. With no fixed nodes the fallback is used instead — the centre of the graph as it stands —
  // and the observable consequence is that the RESULT is centred on that same point. The graph spans
  // x -5..95 and y -5..45 with the uniform boxes, so its centre is (45, 20).
  const centreOf = (positions) => {
    const xs = Object.values(positions).map(([x]) => x);
    const ys = Object.values(positions).map(([, y]) => y);
    return [
      (Math.min(...xs) - 5 + Math.max(...xs) + 5) / 2,
      (Math.min(...ys) - 5 + Math.max(...ys) + 5) / 2,
    ];
  };
  const originalCentre = centreOf(positionsAfter(smallGraph()));
  assert.deepStrictEqual(originalCentre, [45, 20], 'the fixture centre, measured the same way');

  const pinned = dispatch('organic', {
    consistent: true, tightness: 5, fixed: ['b'], pinToFirstFixed: true, packing: 'circle',
  });
  assert.deepStrictEqual(
    positionsAfter(pinned.graph).b, [30, 0], 'the first fixed node did not move at all',
  );

  // Fixed nodes WITHOUT the flag do not pin: the flag is read on its own and not inferred from `fixed`.
  const unflagged = dispatch('organic', {
    consistent: true, tightness: 5, fixed: ['b'], packing: 'circle',
  });
  assert.notDeepStrictEqual(
    positionsAfter(unflagged.graph).b, [30, 0], 'without the flag the fixed node is free to move',
  );

  // THE FALLBACK, AND ITS CONDITION ON THE PACKING STRATEGY. Under a real strategy the fallback centre is
  // supplied and the packed result comes back centred exactly where the graph started. Under 'adaptive' and
  // 'none' the packer preserves positions or does nothing, so pinning to an old centre would fight it — the
  // fallback is withheld and the result is NOT centred there.
  const centreUnder = packing => centreOf(positionsAfter(dispatch('organic', {
    consistent: true, tightness: 5, pinToFirstFixed: true, packing,
  }).graph));
  ['circle', 'rectangle'].forEach((packing) => {
    const centre = centreUnder(packing);
    assert.ok(
      Math.abs(centre[0] - 45) < 1e-9 && Math.abs(centre[1] - 20) < 1e-9,
      `packing '${packing}' keeps the centre of gravity at (45, 20), got (${centre})`,
    );
  });
  ['none', 'adaptive'].forEach((packing) => {
    const centre = centreUnder(packing);
    assert.ok(
      Math.abs(centre[0] - 45) > 1 || Math.abs(centre[1] - 20) > 1,
      `packing '${packing}' gets no fallback, so it is not re-centred, got (${centre})`,
    );
  });
  // The two withheld cases are also distinguishable from each other, so neither arm of the condition can be
  // dropped in favour of the other.
  assert.notDeepStrictEqual(centreUnder('none'), centreUnder('adaptive'));
}
{
  // THE PACKING RUNNER REACHES EVERY DRIVER THAT SHOULD HAVE IT, and it is created before the drivers run
  // so `request.libgOpts` exists for `layoutSequential` to write into when `expanding` is set. Exact
  // positions for both, because withholding the runner leaves the driver's own unpacked geometry — which is
  // still finite, still ordered, and passes every assertion above.
  const sequential = dispatch('sequential', { orderBy: { property: 'group' }, tidy: true });
  assert.deepStrictEqual(positionsAfter(sequential.graph), {
    a: [15, -15.799999999999997], b: [15, 94.2], c: [75, -54.2],
  });
  const expanding = dispatch('sequential', {
    orderBy: { property: 'group' }, tidy: true, expanding: true,
  });
  assert.deepStrictEqual(positionsAfter(expanding.graph), {
    a: [38.280758340042446, -19.81860970992217],
    b: [38.280758340042446, 90.18139029007783],
    c: [51.719241659957554, -50.18139029007783],
  });
  assert.notDeepStrictEqual(positionsAfter(sequential.graph), positionsAfter(expanding.graph));
}
{
  // Progress 0 is reported on BOTH buses, and the legacy bus gets the same two-element sequence the modern
  // one does. Asserting only the last legacy event (as the block above does) cannot see the first being
  // dropped or misreported as 1.
  const { buses } = dispatch('hierarchy', { tidy: true });
  assert.deepStrictEqual(
    buses.triggered.filter(([name]) => name === 'progress'),
    [['progress', 'layout', 0], ['progress', 'layout', 1]],
  );
  assert.deepStrictEqual(
    buses.fired.filter(([name]) => name === 'progress').map(([, payload]) => payload.progress),
    [0, 1],
  );
}
{
  // `extractStructure` is the BUILT builder, not the factory that builds it. Both are functions, so
  // `typeof` cannot tell them apart — which is what made the assertion above vacuous.
  const buses = recordingBuses();
  const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
  assert.notStrictEqual(
    dispatcher.extractStructure, createLayoutGraphBuilder, 'built, not the factory itself',
  );
  // The factory takes no arguments and returns a builder; the builder needs a model and options and throws
  // without them. "Throws when called bare" is therefore what separates the two.
  assert.throws(() => dispatcher.extractStructure(), TypeError);
  assert.strictEqual(
    typeof createLayoutGraphBuilder(), 'function', 'whereas the factory hands a builder back',
  );
}
{
  // THE ENGINE'S FRACTIONAL PROGRESS, and the `< 1` guard that filters it.
  //
  // The dispatcher's `onProgress` is handed only to the two engine layouts, so nothing above could reach it.
  // The seventh argument of `layout` is forwarded to the factory as its `synchronous` flag — the parameter is
  // named `engineOptions` here but the factory's second parameter is `synchronous` (GAPS-adjacent naming
  // mismatch) — so passing it truthy runs the blocking driver and every intermediate batch reports inline.
  const withBatches = (name) => {
    const vertices = {};
    const edges = [];
    for (let at = 0; at < 60; at++) {
      vertices[`n${at}`] = { id: `n${at}`, x: (at * 37) % 400, y: (at * 53) % 300, r: 5, lc: 1, d: {} };
      if (at > 0) {
        edges.push({
          id: `e${at}`, id1: `n${at - 1}`, id2: `n${at}`, links: [], numLinks: 1, arrowSize: 0,
        });
      }
    }
    const buses = recordingBuses();
    const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
    const graph = { vertices, edges };
    dispatcher.layout(
      name, graph, () => bfsModel(graph), uniformSizes(), { consistent: true, tightness: 5 },
      () => {}, true,
    );
    return {
      fired: buses.fired.filter(([topic]) => topic === 'progress').map(([, p]) => p.progress),
      legacy: buses.triggered.filter(([topic]) => topic === 'progress').map(([, , value]) => value),
    };
  };

  ['organic', 'lens'].forEach((name) => {
    const { fired, legacy } = withBatches(name);
    // Many intermediate reports, not just the bookends — this is what proves the progress callback is wired
    // to the engine at all.
    assert.ok(fired.length > 10, `${name} reports intermediate progress (${fired.length} events)`);
    // The fraction is passed through rather than replaced by a constant, and the sequence never goes
    // backwards.
    for (let at = 1; at < fired.length; at++) {
      assert.ok(fired[at] > fired[at - 1], `${name} progress is strictly increasing at ${at}`);
    }
    // THE GUARD. Exactly one event claims 1 and it is the last, so the completion handler is the only thing
    // that ever announces completion. Without the `< 1` filter a batch reporting 1 would say the layout had
    // finished while the packing phase was still to run.
    assert.strictEqual(fired.filter(value => value === 1).length, 1, `${name}: one completion report`);
    assert.strictEqual(fired[fired.length - 1], 1);
    assert.ok(fired[fired.length - 2] < 1, `${name}: the report before it is a real fraction`);
    // The legacy bus is told exactly the same sequence, in parallel.
    assert.deepStrictEqual(legacy, fired, `${name}: both buses agree`);
  });

  // WITHOUT the flag the batching driver is used instead and the intermediate reports do not appear, so the
  // seventh argument is load-bearing rather than decorative.
  const buses = recordingBuses();
  const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
  const graph = smallGraph();
  dispatcher.layout(
    'lens', graph, () => bfsModel(graph), uniformSizes(), { consistent: true, tightness: 5 }, () => {},
  );
  assert.deepStrictEqual(
    buses.fired.filter(([topic]) => topic === 'progress').map(([, p]) => p.progress), [0, 1],
    'no seventh argument means no inline batch reporting',
  );
}
{
  // THE COMPLETION RESULT CARRIES THE GRAPH'S OWN VERTEX DICTIONARY, by identity.
  //
  // Every block above reads coordinates off the graph it passed in, never off what the completion handler
  // was handed — so the two engine branches could complete with any object at all. The handler wraps its
  // first argument as `result.vertices` and the chart then applies positions from it, so handing over the
  // wrong object is a silent no-op at the chart level rather than an error. `strictEqual` on the reference
  // is what closes this: a structurally equal copy would still be the wrong object to mutate.
  ['organic', 'lens', 'hierarchy', 'radial', 'sequential', 'standard', 'tweak'].forEach(
    (name) => {
      const run = dispatch(name, {
        consistent: true, tightness: 5, tidy: true, orderBy: { property: 'group' },
      });
      assert.strictEqual(run.seen.length, 1, `${name} completes`);
      assert.strictEqual(
        run.seen[0].result.vertices, run.graph.vertices,
        `${name} reports the caller's own vertex dictionary`,
      );
      assert.deepStrictEqual(run.seen[0].result.updatedEdges, {}, `${name}: no edge updates`);
    },
  );
  // `structural` is the exception, and deliberately so: it reports the dictionary it rebuilt while fanning
  // each equivalence class back out, so the object is new even though every ITEM in it is the caller's own.
  // Pinned both ways round, since "not the same dictionary" and "not the same items" are different defects.
  const structural = dispatch('structural', { consistent: true, tightness: 5, tidy: true });
  const reported = structural.seen[0].result.vertices;
  assert.notStrictEqual(reported, structural.graph.vertices, 'structural rebuilds the dictionary');
  assert.deepStrictEqual(Object.keys(reported).sort(), ['a', 'b', 'c']);
  Object.keys(reported).forEach((id) => {
    assert.strictEqual(reported[id], structural.graph.vertices[id], `${id} is the caller's own item`);
  });
}
{
  // THE ADAPTIVE STATE IS SHARED ACROSS RUNS OF ONE DISPATCHER, which is the whole reason it is created
  // once in `createLayoutDispatcher` rather than per call.
  //
  // Nothing above could see this, because every other block builds a fresh dispatcher per dispatch. The
  // observable consequence: an adaptive organic run reuses the previous run's converged state as its
  // starting point, so on the SAME dispatcher the second run of an identical graph lands somewhere else
  // than the first. Reseeding the state per call makes all three runs identical instead.
  //
  // `mode: 'adaptive'` is required — that is what puts the organic layout in an adaptive slot at all — and
  // twelve nodes are needed for the carried state to shift the result measurably.
  const adaptiveChain = () => {
    const vertices = {};
    const edges = [];
    for (let at = 0; at < 12; at++) {
      vertices[`n${at}`] = { id: `n${at}`, x: (at * 37) % 400, y: (at * 53) % 300, r: 5, lc: 1, d: {} };
      if (at > 0) {
        edges.push({
          id: `e${at}`, id1: `n${at - 1}`, id2: `n${at}`, links: [], numLinks: 1, arrowSize: 0,
        });
      }
    }
    return { vertices, edges };
  };
  const buses = recordingBuses();
  const dispatcher = createLayoutDispatcher(buses.events, buses.legacyEvents);
  const runOnce = () => {
    const graph = adaptiveChain();
    dispatcher.layout(
      'organic', graph, () => bfsModel(graph), uniformSizes(),
      { consistent: true, tightness: 5, mode: 'adaptive' }, () => {}, true,
    );
    return positionsAfter(graph);
  };
  const first = runOnce();
  const second = runOnce();
  const third = runOnce();
  // The state carried out of run 1 changes run 2 — this is the assertion a per-call state fails.
  assert.notDeepStrictEqual(
    first, second, 'the second run starts from what the first one learned',
  );
  // And it then settles: run 3 sees the same carried state run 2 did, so the two agree. Asserted so the
  // inequality above cannot be satisfied by mere noise — the runs are otherwise fully reproducible.
  assert.deepStrictEqual(second, third, 'and the carried state then converges');
  // A fresh dispatcher starts cold again, so run 1 is reproducible across dispatchers.
  const cold = createLayoutDispatcher(recordingBuses().events, recordingBuses().legacyEvents);
  const coldGraph = adaptiveChain();
  cold.layout(
    'organic', coldGraph, () => bfsModel(coldGraph), uniformSizes(),
    { consistent: true, tightness: 5, mode: 'adaptive' }, () => {}, true,
  );
  assert.deepStrictEqual(positionsAfter(coldGraph), first, 'a new dispatcher has no history');
}

/* ------------------------------------------------------------------ layoutFactory --------------- */

/** A two-node snapshot in the shape `createLayoutFactory` expects (`vertices` is a dict). */
const factorySnapshot = () => ({
  vertices: {
    a: { id: 'a', x: 0, y: 0, r: 5, lc: 1, d: {} },
    b: { id: 'b', x: 30, y: 10, r: 5, lc: 1, d: {} },
  },
  edges: [{ id: 'a-b', id1: 'a', id2: 'b' }],
});

{
  const factory = createLayoutFactory(factorySnapshot(), uniformSizes(), emptyAdaptiveState());
  assert.deepStrictEqual(
    Object.keys(factory),
    ['state', 'adaptiveState', 'organic', 'reduceOverlaps', 'pack', 'lens'],
  );
  // The analysis graph is built once per factory and shared by every layout it makes, which is what lets
  // several phases run over the same vertex numbering.
  assert.strictEqual(factory.state.nodeList.length, 2);
  assert.deepStrictEqual(Object.keys(factory.adaptiveState), ['organic', 'pack']);
}
{
  // Passing no adaptive state must yield `null`, not `undefined`: `layoutSequential` tests
  // `layoutFactory.adaptiveState` for truthiness and would otherwise depend on which falsy value it got.
  const factory = createLayoutFactory(factorySnapshot(), uniformSizes(), null);
  assert.strictEqual(factory.adaptiveState, null);
  assert.strictEqual(adaptiveStateFor(factory), null, 'and no proxy is created for it');
}
{
  // OPTION MERGE DIRECTION. `organic` builds its engine options and then `Object.assign(defaults,
  // request.libgOpts)` — caller second, so **the caller wins**. Getting this backwards would make every
  // engine option the chart computed unoverridable.
  const request = {
    klOpts: { tightness: 5, packing: 'circle' },
    pinTo: {},
    libgOpts: { packing: 'CALLER', extra: 1 },
  };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(request);

  assert.strictEqual(request.libgOpts.packing, 'CALLER', 'the caller overrides the derived packing');
  assert.strictEqual(request.libgOpts.extra, 1, 'and unknown caller keys are preserved');
  assert.strictEqual(request.libgOpts.liveUpdate, false, 'derived keys still land');
  assert.strictEqual(request.libgOpts.adaptive, false);
  assert.strictEqual(request.libgOpts.packingOptions.padding, PACKING_PADDING);
}
{
  // Tightness 5 is the neutral point: remapped as `clamp(t)/5 - 1`, so 5 -> 0, 0 -> -1, 10 -> 1.
  const attenuationFor = (tightness) => {
    const request = { klOpts: { tightness }, pinTo: {} };
    createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(request);
    return request.libgOpts.scale.attenuation;
  };
  assert.strictEqual(attenuationFor(5), 0);
  assert.strictEqual(attenuationFor(0), -1);
  assert.strictEqual(attenuationFor(10), 1);
  // Out of range and non-numeric values are clamped rather than passed through, so the engine can never
  // be handed an attenuation outside -1..1.
  assert.strictEqual(attenuationFor(1000), 1);
  assert.strictEqual(attenuationFor('nonsense'), 0, 'unusable tightness falls back to the default 5');
}
{
  // `consistent` picks a FIXED seed; its absence leaves the seed `undefined` rather than null, so the
  // engine seeds itself randomly. Asserting the absence is the point.
  const consistent = { klOpts: { tightness: 5, consistent: true }, pinTo: {} };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(consistent);
  assert.strictEqual(consistent.libgOpts.initializationOptions.seed, 7);
  assert.strictEqual(consistent.libgOpts.initializationOptions.consistentSeeds, true);

  const random = { klOpts: { tightness: 5 }, pinTo: {} };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(random);
  assert.strictEqual(random.libgOpts.initializationOptions.seed, undefined);
}
{
  // Adaptive mode is derived from `mode === 'adaptive'` and, only then, defaults packing to 'adaptive'.
  const adaptive = { klOpts: { tightness: 5, mode: 'adaptive' }, pinTo: {} };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(adaptive);
  assert.strictEqual(adaptive.libgOpts.adaptive, true);
  assert.strictEqual(adaptive.libgOpts.packing, 'adaptive');

  const plain = { klOpts: { tightness: 5 }, pinTo: {} };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(plain);
  assert.strictEqual(plain.libgOpts.packing, undefined, 'left absent so the engine decides');
}
{
  // CORRUPTION FIXED (GAPS §2b): `pinTo.firstFixed` pins to the FIRST FIXED NODE, resolved through the
  // vertex map. Stale ids are filtered against the snapshot first, so `'ghost'` cannot resolve to a bogus
  // vertex index — and because it is filtered out, the surviving first fixed id is `'b'`.
  const factory = createLayoutFactory(factorySnapshot(), uniformSizes(), null);
  const request = {
    klOpts: { tightness: 5, fixed: ['ghost', 'b'], absoluteFixed: true },
    pinTo: { firstFixed: true, fallback: { x: 999, y: 999 } },
  };
  const runner = factory.organic(request);

  assert.deepStrictEqual(runner.fixConfig.nodeIds, ['b'], 'the stale id is dropped');
  assert.strictEqual(runner.fixConfig.absolute, true, 'absoluteFixed is carried through');
  assert.strictEqual(
    runner.fixConfig.pinOptions.pinTo,
    factory.state.vertexMap.getUniqueInverse('b'),
    'pinned to the vertex index of the first surviving fixed node, not to the fallback',
  );
}
{
  // With no fixed nodes the fallback point is used instead — that is how a layout about to be packed keeps
  // its centre of gravity.
  const fallback = { x: 12, y: -7 };
  const request = { klOpts: { tightness: 5, fixed: [] }, pinTo: { firstFixed: true, fallback } };
  const runner = createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(request);
  assert.strictEqual(runner.fixConfig.pinOptions.pinTo, fallback);
  assert.deepStrictEqual(runner.fixConfig.nodeIds, []);
}
{
  // A non-array `fixed` degrades to no fixed nodes rather than throwing, and with no `pinTo` block at all
  // nothing is pinned — `pinOptions` stays empty so the engine sees `pinTo: undefined`.
  const request = { klOpts: { tightness: 5, fixed: 'a' } };
  const runner = createLayoutFactory(factorySnapshot(), uniformSizes(), null).organic(request);
  assert.deepStrictEqual(runner.fixConfig.nodeIds, []);
  assert.deepStrictEqual(runner.fixConfig.pinOptions, {});
  assert.strictEqual(request.libgOpts.pinTo, undefined);
}
{
  // A runner is a *function* with metadata hung off it, so callers can both invoke it and interrogate it.
  const request = { klOpts: { tightness: 5 }, pinTo: {} };
  const factory = createLayoutFactory(factorySnapshot(), uniformSizes(), null);
  const runner = factory.pack(request);
  assert.strictEqual(typeof runner, 'function');
  assert.strictEqual(typeof runner.cancel, 'function');
  assert.strictEqual(runner.state, factory.state, 'the shared analysis graph, not a copy');
  assert.ok(runner.fixConfig);
}
{
  // Overlap removal ASSIGNS its engine options outright instead of merging: it has no caller-tunable
  // options, so a caller's `libgOpts` is discarded rather than respected. The opposite direction from
  // `organic`, and easy to "fix" wrongly.
  const request = { klOpts: { tightness: 5 }, pinTo: {}, libgOpts: { packing: 'CALLER' } };
  createLayoutFactory(factorySnapshot(), uniformSizes(), null).reduceOverlaps(request);
  assert.strictEqual(request.libgOpts.packing, undefined, 'the caller key is gone');
  assert.deepStrictEqual(request.libgOpts.iterations, { min: 3, max: 3 });
  assert.strictEqual(request.libgOpts.padding.min, 0.5);
  assert.strictEqual(request.libgOpts.padding.max, Infinity, 'unbounded above by design');
}
{
  // Padding is INVERTED from tightness — tighter means less separation — via `(10 - tightness) / 100`.
  const proportionFor = (tightness) => {
    const request = { klOpts: { tightness }, pinTo: {} };
    createLayoutFactory(factorySnapshot(), uniformSizes(), null).reduceOverlaps(request);
    return request.libgOpts.padding.proportion;
  };
  assert.strictEqual(proportionFor(0), 0.1, 'loosest gives the most padding');
  assert.strictEqual(proportionFor(10), 0, 'tightest gives none');
  assert.ok(proportionFor(2) > proportionFor(8), 'monotonically decreasing in tightness');
}
{
  // Overlap removal never honours fixed nodes: a pinned node might be the very thing that has to move.
  const request = { klOpts: { tightness: 5, fixed: ['a'] }, pinTo: { fallback: { x: 1, y: 1 } } };
  const runner = createLayoutFactory(factorySnapshot(), uniformSizes(), null).reduceOverlaps(request);
  assert.deepStrictEqual(runner.fixConfig, { absolute: false, nodeIds: [] });
  assert.strictEqual(request.libgOpts.pinTo, undefined, 'and nothing is pinned');
}
{
  // Lens uses `initializationOpts`, NOT organic's `initializationOptions` (GAPS §5). Two spellings of the
  // same idea, and the engine reads them per layout — so the misspelling is load-bearing.
  const request = { klOpts: { tightness: 0, consistent: true }, pinTo: {} };
  const runner = createLayoutFactory(factorySnapshot(), uniformSizes(), null).lens(request);
  assert.strictEqual(request.libgOpts.initializationOpts.seed, 7);
  assert.strictEqual(request.libgOpts.initializationOptions, undefined, 'the other spelling is absent');
  assert.strictEqual(request.libgOpts.scale.base, LENS_BASE);
  assert.strictEqual(request.libgOpts.scale.attenuation, -1);
  assert.strictEqual(request.libgOpts.liveUpdate, false);
  assert.deepStrictEqual(runner.fixConfig, { absolute: false, nodeIds: [] }, 'lens pins nothing either');
}
{
  // The adaptive slot protocol: `null` means "adaptive, not yet started" and is replaced by a proxy on
  // first use; a subsequent run reuses that same proxy rather than replacing it, which is what carries
  // momentum across edits.
  const adaptiveState = emptyAdaptiveState();
  assert.strictEqual(adaptiveState.organic, null);

  const first = createLayoutFactory(factorySnapshot(), uniformSizes(), adaptiveState);
  first.organic({ klOpts: { tightness: 5 }, pinTo: {} });
  const proxy = adaptiveState.organic;
  assert.ok(proxy, 'a proxy now occupies the slot');

  const second = createLayoutFactory(factorySnapshot(), uniformSizes(), adaptiveState);
  second.organic({ klOpts: { tightness: 5 }, pinTo: {} });
  assert.strictEqual(adaptiveState.organic, proxy, 'reset onto the new graph, not recreated');
}
{
  // `adaptiveStateFor` is the sequential layout's own accessor. The slot is keyed by the layout name, and
  // `run({})` is what populates `vMap` — without it the incremental branch could not tell new nodes apart.
  const adaptiveState = emptyAdaptiveState();
  const factory = createLayoutFactory(factorySnapshot(), uniformSizes(), adaptiveState);
  const proxy = adaptiveStateFor(factory);
  assert.ok(proxy, 'a proxy is created on demand');
  // On a FIRST run there is no previous layout to compare against, so `vMap` is still null — which is why
  // `layoutSequential` guards its incremental branch on `adaptive.vMap?.size > 0` and not on the proxy.
  assert.strictEqual(proxy.vMap, null);
  assert.strictEqual(adaptiveStateFor(factory), proxy, 'reset and reused on a second call');
  assert.ok(factory.adaptiveState.sequential === proxy, 'cached under the layout\'s own name');
}

/* ------------------------------------------------------------------ layoutProperties ------------ */
{
  // Constants the engine is handed by reference, so their identity matters as much as their value.
  assert.deepStrictEqual(PACKING_PADDING, { proportion: 0.12, min: 20, max: 200 });
  assert.strictEqual(LENS_BASE, 42);
}
{
  const snapshot = factorySnapshot();
  const state = buildAnalysisGraph(Object.values(snapshot.vertices), snapshot.edges);
  const properties = buildLayoutProperties(state, uniformSizes(), { nodeIds: ['a'] });

  // SIZING: one slot per vertex, in every property, because the bag is addressed by vertex index.
  Object.keys(properties).forEach((key) => {
    assert.strictEqual(properties[key].size, 2, `${key} is sized by vertex count`);
  });

  // The three size notions are all present and distinct: level-2 box and circle for overlap removal and
  // packing, level-1 circle for force repulsion. A layout picks the one it needs.
  const indexA = state.vertexMap.getUniqueInverse('a');
  assert.deepStrictEqual(properties[LayoutProperty.boundingBox].get(indexA), {
    tl: { x: -5, y: -5 }, br: { x: 5, y: 5 },
  }, 'the sizer speaks x1/y1/x2/y2 and the engine speaks tl/br');
  assert.strictEqual(properties[LayoutProperty.boundingCircle].get(indexA).r, 8, 'level 2');
  assert.strictEqual(properties[LayoutProperty.circumcircle].get(indexA).r, 5, 'level 1');
  assert.strictEqual(properties[LayoutProperty.radius].get(indexA), 5);

  // `position2d` maps each item to ITSELF — no copy is made, so the layout writes positions back through
  // the same reference. Copying here would silently break every layout's output.
  assert.strictEqual(properties[LayoutProperty.position2d].get(indexA), snapshot.vertices.a);

  // Pinning is expressed as zero speed, not a flag, so every layout honours it without knowing about it.
  assert.strictEqual(properties[LayoutProperty.speed].get(indexA), 0, 'fixed node is pinned');
  assert.strictEqual(
    properties[LayoutProperty.speed].get(state.vertexMap.getUniqueInverse('b')), 1, 'free node',
  );

  // Structural properties are derived from the graph, not supplied.
  [LayoutProperty.degree, LayoutProperty.avgNeighbourDegree, LayoutProperty.kcore].forEach((key) => {
    assert.ok(key in properties, `${key} derived from the static graph`);
  });
}
{
  // An unmeasurable item falls back to a TINY extent rather than zero: a zero-sized vertex makes overlap
  // removal and packing degenerate, since there is no separation left to solve for.
  const snapshot = factorySnapshot();
  const state = buildAnalysisGraph(Object.values(snapshot.vertices), snapshot.edges);
  const blindSizes = {
    box: () => null,
    circle: () => null,
    bodyRadius: () => 0,
    legacyRadius: () => 0,
  };
  const properties = buildLayoutProperties(state, blindSizes, null);
  const indexA = state.vertexMap.getUniqueInverse('a');
  assert.deepStrictEqual(properties[LayoutProperty.boundingBox].get(indexA), {
    tl: { x: -0.5, y: -0.5 }, br: { x: 0.5, y: 0.5 },
  });
  assert.strictEqual(properties[LayoutProperty.boundingCircle].get(indexA).r, 0.5);
  assert.strictEqual(properties[LayoutProperty.circumcircle].get(indexA).r, 0.5);
  // A null `fixed` means nothing is pinned, and no group pinning is computed at all.
  assert.strictEqual(properties[LayoutProperty.speed].get(indexA), 1);
  assert.strictEqual(properties[LayoutProperty.groupCenter], undefined);
}
{
  // `absolute` fixing pins the fixed nodes' GROUPS, so the layout cannot drift the group as a whole.
  const snapshot = factorySnapshot();
  const state = buildAnalysisGraph(Object.values(snapshot.vertices), snapshot.edges);
  const properties = buildLayoutProperties(
    state, uniformSizes(), { nodeIds: ['a'], absolute: true },
  );
  const group = properties[LayoutProperty.group].get(state.vertexMap.getUniqueInverse('a'));
  assert.deepStrictEqual(properties[LayoutProperty.groupCenter].get(group), { x: 0, y: 0 });
  assert.strictEqual(properties[LayoutProperty.groupSpeed].get(group), 0, 'that group is pinned');
}
{
  // `buildFixedGroupProperties` centres on the BOX CENTRE of the fixed positions, not their mean. With
  // three points bunched left and one far right the two differ, and the box centre is the correct answer:
  // it reflects the space the fixed nodes occupy rather than being dragged towards the crowd.
  const positions = new Map([[0, { x: 0, y: 0 }], [1, { x: 0, y: 0 }], [2, { x: 0, y: 0 }], [3, { x: 100, y: 40 }]]);
  const groupOf = new Map([[0, 0], [1, 0], [2, 0], [3, 0]]);
  const vertexMap = { size: 4, getUniqueInverse: id => Number(id) };
  const bag = buildFixedGroupProperties({ vertexMap }, positions, groupOf, [0, 1, 2, 3]);

  assert.deepStrictEqual(bag[LayoutProperty.groupCenter].get(0), { x: 50, y: 20 }, 'box centre, not mean');
  assert.strictEqual(bag[LayoutProperty.groupSpeed].get(0), 0);

  // Groups with no fixed node fall back to free: `null` centre and speed 1. That is why those, and not
  // the pinned values, are the defaults.
  assert.strictEqual(bag[LayoutProperty.groupCenter].get(2), null);
  assert.strictEqual(bag[LayoutProperty.groupSpeed].get(2), 1);

  // PRESERVED ODDITY: the bag is sized by VERTEX count while addressed by GROUP id. Safe rather than
  // wrong, since group ids are themselves vertex indices — but it over-allocates, and that is the shape.
  assert.strictEqual(bag[LayoutProperty.groupSpeed].size, 4);
}
{
  // Positions are COPIED into the group calculation, not referenced, because the live item is about to be
  // moved by the layout. Mutating the source afterwards must not change the computed centre.
  const live = { x: 10, y: 10 };
  const positions = new Map([[0, live]]);
  const bag = buildFixedGroupProperties(
    { vertexMap: { size: 1, getUniqueInverse: id => Number(id) } },
    positions, new Map([[0, 0]]), [0],
  );
  live.x = 999;
  assert.deepStrictEqual(bag[LayoutProperty.groupCenter].get(0), { x: 10, y: 10 });
}
{
  // An explicit group assignment is passed straight through rather than derived, which is how the packing
  // and lens layouts impose their own grouping.
  const snapshot = factorySnapshot();
  const state = buildAnalysisGraph(Object.values(snapshot.vertices), snapshot.edges);
  const groups = { get: () => 7, size: 2 };
  const properties = buildLayoutProperties(state, uniformSizes(), null, groups);
  assert.strictEqual(properties[LayoutProperty.group], groups);
}

/* ------------------------------------------------------------------ hierarchyLayout ------------- */

/** `r` over `x`,`y` over `z`, plus an isolated node far away. Two components, three levels. */
const treeGraph = () => ({
  vertices: {
    r: { id: 'r', x: 0, y: 0, r: 5, lc: 2, d: {} },
    x: { id: 'x', x: 10, y: 0, r: 5, lc: 2, d: {} },
    y: { id: 'y', x: 20, y: 0, r: 5, lc: 1, d: {} },
    z: { id: 'z', x: 30, y: 0, r: 5, lc: 1, d: {} },
    iso: { id: 'iso', x: 500, y: 300, r: 5, lc: 0, d: {} },
  },
  edges: [
    { id: 'r-x', id1: 'r', id2: 'x', links: [], numLinks: 1, arrowSize: 0 },
    { id: 'r-y', id1: 'r', id2: 'y', links: [], numLinks: 1, arrowSize: 0 },
    { id: 'x-z', id1: 'x', id2: 'z', links: [], numLinks: 1, arrowSize: 0 },
  ],
});

/**
 * Runs `layoutHierarchy` with packing stubbed to a pass-through.
 *
 * Packing is the last phase of a real layout and rearranges components, which would mask the driver's own
 * geometry — so it is neutralised here and pinned separately at the dispatcher level.
 */
const runHierarchy = (options, radial = false, graph = treeGraph()) => {
  let result;
  let packed = 0;
  layoutHierarchy(
    graph, uniformSizes(), () => bfsModel(graph), options, radial,
    (vertices) => { result = vertices; },
    (onDone) => { packed += 1; onDone(); },
  );
  return { result, packed, graph };
};

{
  // LEVELS ARE MONOTONE IN DEPTH: distance from the nominated root is the level, and `down` orientation
  // turns level into increasing y. A node two hops out must sit strictly below one hop out.
  const { result, packed } = runHierarchy({ top: ['r'], tidy: true });
  assert.strictEqual(packed, 1, 'packing runs exactly once, as the final phase');

  assert.strictEqual(result.r.level, 0);
  assert.strictEqual(result.x.level, 1);
  assert.strictEqual(result.y.level, 1);
  assert.strictEqual(result.z.level, 2);

  assert.ok(result.x.y > result.r.y, 'level 1 below level 0');
  assert.ok(result.z.y > result.x.y, 'level 2 below level 1');
  assert.strictEqual(result.x.y, result.y.y, 'nodes on one level share a level line');
  assert.notStrictEqual(result.x.x, result.y.x, 'and are separated along it');
}
{
  // The level *lines* are evenly spaced, and siblings do not overlap: their separation exceeds the node
  // diameter, which is what makes the drawing readable.
  const { result } = runHierarchy({ top: ['r'], tidy: true });
  const firstGap = result.x.y - result.r.y;
  const secondGap = result.z.y - result.x.y;
  assert.strictEqual(firstGap, secondGap, 'uniform level spacing');
  assert.ok(Math.abs(result.y.x - result.x.x) >= 10, 'siblings clear each other');
}
{
  // Tightness controls the along-level gap only: looser spreads siblings further apart while the level
  // spacing is unchanged. `gap = 10 * (5 - clampTightness(t))`, so 0 is the widest and 5 the neutral point.
  const loose = runHierarchy({ top: ['r'], tidy: true, tightness: 0 }).result;
  const middling = runHierarchy({ top: ['r'], tidy: true, tightness: 4 }).result;
  const tight = runHierarchy({ top: ['r'], tidy: true, tightness: 5 }).result;

  const spread = out => Math.abs(out.y.x - out.x.x);
  assert.ok(spread(loose) > spread(middling), 'looser spreads siblings');
  assert.ok(spread(middling) > spread(tight), 'monotone in tightness');
  assert.strictEqual(loose.x.y - loose.r.y, tight.x.y - tight.r.y, 'level spacing is unaffected');
}
{
  // Orientation is a transform applied AFTER positioning, so the level structure survives it. `up` mirrors
  // y; `right` swaps the axes so levels run along x instead.
  const down = runHierarchy({ top: ['r'], tidy: true }).result;
  const up = runHierarchy({ top: ['r'], tidy: true, orientation: 'up' }).result;
  const right = runHierarchy({ top: ['r'], tidy: true, orientation: 'right' }).result;

  assert.strictEqual(up.z.y, -down.z.y, 'up is a mirror of down');
  assert.ok(up.z.y < up.r.y, 'and deeper levels now go upwards');
  assert.strictEqual(right.z.x, down.z.y, 'right swaps the axes');
  assert.strictEqual(right.x.x, right.y.x, 'so one level now shares an x');

  // An unrecognised orientation degrades to `down` rather than throwing, via `orientationTransform`'s
  // fallback — a chart with a typo'd option still draws.
  const bogus = runHierarchy({ top: ['r'], tidy: true, orientation: 'northwest' }).result;
  assert.strictEqual(bogus.z.y, down.z.y);
}
{
  // COMPONENT RESTORE. Without `tidy` each component is translated back so its bounding-box centre is
  // where it was: the layout works around the origin, so otherwise every component would pile up there.
  // The levelled component started spanning x 0..30 at y 0, so its centre was (15, 0).
  const centreOf = (result, ids) => {
    const xs = ids.map(id => result[id].x);
    const ys = ids.map(id => result[id].y);
    return {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
  };
  const kept = centreOf(runHierarchy({ top: ['r'] }).result, ['r', 'x', 'y', 'z']);
  assert.ok(Math.abs(kept.x - 15) < 1e-9 && Math.abs(kept.y) < 1e-9, 'restored to its original centre');

  // With `tidy` the restore is skipped and the component is left around the origin, which is what gives
  // the packer somewhere neutral to work from.
  const tidied = centreOf(runHierarchy({ top: ['r'], tidy: true }).result, ['r', 'x', 'y', 'z']);
  assert.ok(Math.abs(tidied.x) < 1e-9, 'tidied output is centred on the origin instead');

  // The unlevelled isolated node is never touched by either path: the restore walks the LEVEL structure,
  // not the item dictionary, so an item excluded from the layering keeps its position.
  assert.strictEqual(runHierarchy({ top: ['r'] }).result.iso.x, 500);
  assert.strictEqual(runHierarchy({ top: ['r'], tidy: true }).result.iso.y, 300);
}
{
  // Restoring preserves SHAPE: the relative geometry is identical either way, only the offset differs.
  const kept = runHierarchy({ top: ['r'] }).result;
  const tidied = runHierarchy({ top: ['r'], tidy: true }).result;
  assert.strictEqual(kept.x.y - kept.r.y, tidied.x.y - tidied.r.y);
  assert.strictEqual(kept.y.x - kept.x.x, tidied.y.x - tidied.x.x);
}
{
  // Synthetic dummy nodes bridge the multi-level edges and are DELETED before the caller sees the result.
  // Their synthetic *edges* are deliberately left in place (GAPS §5), so the edge list can outgrow the
  // vertex set — which is why this checks the vertices rather than the edges.
  const { result, graph } = runHierarchy({ top: ['r'], tidy: true });
  assert.deepStrictEqual(Object.keys(result).sort(), ['iso', 'r', 'x', 'y', 'z']);
  assert.ok(
    graph.edges.some(edge => String(edge.id).startsWith(DUMMY_ID_PREFIX))
    || graph.edges.length === 3,
    'either dummy edges remain or none were needed; both are consistent with the module',
  );
}
{
  // Degenerate: empty graph and single node. Neither has any level structure, and both must complete with
  // packing still invoked — the driver has no early return.
  const empty = runHierarchy({ tidy: true }, false, { vertices: {}, edges: [] });
  assert.deepStrictEqual(empty.result, {});
  assert.strictEqual(empty.packed, 1);

  const lone = { vertices: { solo: { id: 'solo', x: 3, y: 4, r: 5, lc: 0, d: {} } }, edges: [] };
  const single = runHierarchy({ top: ['solo'], tidy: true }, false, lone);
  assert.strictEqual(single.result.solo.level, 0);
  assert.ok(Number.isFinite(single.result.solo.x) && Number.isFinite(single.result.solo.y));
}
{
  // With no roots nominated the distance strategy is called with an empty root list, so nothing is
  // levelled and nothing moves — the graph comes back untouched. Worth pinning because it looks like a
  // no-op bug and is actually the documented consequence of `align: false` for this driver (GAPS §5).
  const { result } = runHierarchy({ tidy: true });
  assert.strictEqual(result.r.level, undefined, 'no roots means no levels');
  assert.strictEqual(result.r.x, 0, 'and therefore no movement');
  assert.strictEqual(result.z.x, 30);
}
{
  // An explicit `level` data property makes nominated roots meaningless, so they are dropped. Here `top`
  // names a node that the property does not put on level 0, and the property wins.
  const graph = treeGraph();
  Object.values(graph.vertices).forEach((item, at) => { item.d = { tier: at % 2 }; });
  let result;
  layoutHierarchy(
    graph, uniformSizes(), () => bfsModel(graph), { top: ['z'], level: 'tier', tidy: true },
    false, (vertices) => { result = vertices; }, onDone => onDone(),
  );
  const levels = new Set(Object.values(result).map(item => item.level));
  assert.ok(levels.has(0) && levels.has(1), 'levels came from the data property');
  assert.ok(levels.size <= 2, 'and only the two values the property holds');
}

/*
 * A LAYERED DAG, TWO LEVELLED COMPONENTS, AND ABSOLUTE COORDINATES.
 *
 * `treeGraph` above is a balanced two-child tree with one unlevelled node, and mutation showed how much that
 * hides. Many mutants survived the blocks above; the measured figures are recorded in
 * tests/mutation-fragments/layout-infra.md. The recurring causes:
 *
 *  - No node had two possible parents, so the whole claiming mechanism — the thing that turns a layered DAG
 *    into a tree — was never exercised. `claimed` could be ignored, shared, inverted or never appended to.
 *  - `children`, `parent` and `subChildrenCount` are fields the CALLER can read off the returned items, and
 *    nothing asserted them, so the tree could be built wrongly as long as the coordinates came out plausible.
 *  - Only relative spacing was asserted, so `gap = 10 * (5 - t)` could become `5 * (5 - t)` or `10 * (4 - t)`,
 *    and the node radius could be zeroed, without any assertion noticing.
 *  - The fan-out widening never bound at the default tightness, so `flatten` was a no-op in every fixture.
 *  - Only one component was ever levelled, so `originalBounds[componentKey]` could be `originalBounds[0]`.
 *  - Every fixture measured nodes with one uniform box, which makes a component's bounding box symmetric
 *    about the origin after layout — and `(b1 + b2 - (a1 + a2)) / 2` indistinguishable from `+ (a1 + a2)`.
 *  - The radial path was never driven through `layoutHierarchy` at all, only through `layoutRadial` directly.
 *
 * The fixture below fixes each of those: a root with five children of four different subtree widths, one
 * grandchild reachable from two parents, one grandchild contested between two other parents, a second
 * levelled component, per-id box extents, and tightness values away from the neutral point.
 */

/**
 * `p0` over five children; `c1`/`c2` both reach `g1`, and `c4`/`c5` both reach `sh`. Plus a separate
 * three-node chain component `q0-q1-q2`.
 */
const dagGraph = () => {
  const vertices = {};
  [['p0', 0, 0], ['c1', 10, 0], ['c2', 20, 0], ['c3', 30, 0], ['c4', 40, 0], ['c5', 50, 0],
    ['g1', 60, 0], ['g2', 70, 0], ['g3', 80, 0], ['sh', 90, 0],
    ['q0', 400, 200], ['q1', 410, 200], ['q2', 420, 200],
  ].forEach(([id, x, y]) => { vertices[id] = { id, x, y, r: 5, lc: 1, d: {} }; });
  const link = (a, b) => ({ id: `${a}-${b}`, id1: a, id2: b, links: [], numLinks: 1, arrowSize: 0 });
  return {
    vertices,
    edges: [
      link('p0', 'c1'), link('p0', 'c2'), link('p0', 'c3'), link('p0', 'c4'), link('p0', 'c5'),
      link('c1', 'g1'), link('c2', 'g2'), link('c2', 'g3'), link('c2', 'g1'),
      link('c4', 'sh'), link('c5', 'sh'),
      link('q0', 'q1'), link('q1', 'q2'),
    ],
  };
};

const DAG_IDS = ['p0', 'c1', 'c2', 'c3', 'c4', 'c5', 'g1', 'g2', 'g3', 'sh', 'q0', 'q1', 'q2'];

/** As `runHierarchy`, but with a caller-supplied sizer and the second completion argument kept. */
const runHierarchyWith = (options, radial, graph, sizes) => {
  let result;
  let second;
  let packed = 0;
  let thrown = null;
  try {
    layoutHierarchy(
      graph, sizes, () => bfsModel(graph), options, radial,
      (vertices, extra) => { result = vertices; second = extra; },
      (onDone) => { packed += 1; onDone(); },
    );
  } catch (error) { thrown = error; }
  return { result, second, packed, thrown };
};

/** Half-extents that differ per id, so a component's box is not symmetric about its nodes' centres. */
const lopsidedSizes = () => ({
  box: (id) => {
    const half = {
      p0: 4, c1: 30, c2: 6, c3: 7, c4: 8, c5: 9, g1: 3, g2: 11, g3: 12, sh: 13,
    }[id] ?? 2;
    return { x1: -half, y1: -half, x2: half, y2: half };
  },
  circle: () => ({ x: 0, y: 0, r: 5 }),
  bodyRadius: () => 5,
  legacyRadius: () => 5,
});

const fieldMap = (result, field, ids = DAG_IDS) =>
  Object.fromEntries(ids.map(id => [id, result[id][field]]));

{
  // THE TREE THE POSITIONER CONSUMES, asserted field by field. These are properties of the returned items,
  // so a caller reads them; getting them wrong is a real defect even when the coordinates look fine.
  //
  // Three separate mechanisms are pinned here:
  //  - FIRST CLAIMANT WINS. `g1` is adjacent to both `c1` and `c2`, and `sh` to both `c4` and `c5`. Each is a
  //    child of exactly one of them, and the loser's `children` is EMPTY — not absent, which is why the
  //    comparison is a deepStrictEqual against `[]` rather than a length check.
  //  - `subChildrenCount` COUNTS SUBTREE WIDTH, NOT CHILDREN. `p0` has five children but a width of six,
  //    because `c2`'s two grandchildren each occupy a slot while `c3` and `c5` are leaves counting 1.
  //  - CLAIMED CANDIDATES ARE EXCLUDED FROM THE WIDTH TOO. `c2` sees three candidates and keeps two, so a
  //    width computed from the candidate list would read 3.
  const { result } = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 5 }, false, dagGraph(), uniformSizes(),
  );
  assert.deepStrictEqual(fieldMap(result, 'children'), {
    p0: ['c1', 'c2', 'c3', 'c4', 'c5'],
    c1: ['g1'],
    c2: ['g2', 'g3'],
    c3: [],
    c4: ['sh'],
    c5: [],
    g1: [], g2: [], g3: [], sh: [],
    q0: ['q1'], q1: ['q2'], q2: [],
  });
  assert.deepStrictEqual(fieldMap(result, 'subChildrenCount'), {
    p0: 6, c1: 1, c2: 2, c3: 0, c4: 1, c5: 0, g1: 0, g2: 0, g3: 0, sh: 0, q0: 1, q1: 1, q2: 0,
  });
  // `parent` is written only by the claimant, so the two contested nodes name one parent each, and the two
  // roots have none at all. `undefined` here is an ABSENT key rather than an assigned one — the level 0 nodes
  // are never a claim target — so it is checked with `in` as well as by value.
  assert.deepStrictEqual(fieldMap(result, 'parent'), {
    p0: undefined,
    c1: 'p0', c2: 'p0', c3: 'p0', c4: 'p0', c5: 'p0',
    g1: 'c1', g2: 'c2', g3: 'c2', sh: 'c4',
    q0: undefined, q1: 'q0', q2: 'q1',
  });
  assert.ok(!('parent' in result.p0), 'a root is never claimed, so it has no parent key at all');
  assert.ok('parent' in result.g1, 'and a claimed node really does carry one');
}
{
  // ABSOLUTE COORDINATES at two tightness settings. The gap is `10 * (5 - clamp(t))` and the cell pitch is
  // `2 * meanRadius + 24 + gap`, so tightness 5 gives a pitch of 34 and tightness 0 a pitch of 84. Pinning
  // the positions rather than their ordering is what makes the multiplier, the reference point of 5, and the
  // mean node radius all load-bearing — every one of them survived a monotonicity-only assertion.
  const tight = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 5 }, false, dagGraph(), uniformSizes(),
  ).result;
  assert.deepStrictEqual(fieldMap(tight, 'x'), {
    p0: 0, c1: -85, c2: -34, c3: 17, c4: 51, c5: 85, g1: -85, g2: -51, g3: -17, sh: 51,
    q0: 0, q1: 0, q2: 0,
  });
  // The wide subtrees claim proportionally more room: `c1`..`c2` are 51 apart (1.5 cells) while the leaves
  // `c3`..`c5` are exactly one 34-wide cell apart.
  assert.strictEqual(tight.c5.x - tight.c4.x, 34);
  assert.strictEqual(tight.c2.x - tight.c1.x, 51);

  const loose = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0 }, false, dagGraph(), uniformSizes(),
  ).result;
  assert.deepStrictEqual(fieldMap(loose, 'x'), {
    p0: 0, c1: -210, c2: -84, c3: 42, c4: 126, c5: 210, g1: -210, g2: -126, g3: -42, sh: 126,
    q0: 0, q1: 0, q2: 0,
  });
  assert.strictEqual(loose.c5.x - loose.c4.x, 84, 'pitch 84 at the loosest tightness');
}
{
  // FLATTEN suppresses the fan-out widening, which only ever binds when a parent's children spread wider than
  // the level is tall — so it needs a five-child root at a loose tightness to be observable at all. Unflattened
  // the level lines are pushed apart to 121.24; flattened they fall back to the plain 34-per-level stacking.
  const spread = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0 }, false, dagGraph(), uniformSizes(),
  ).result;
  assert.deepStrictEqual(fieldMap(spread, 'y'), {
    p0: 0,
    c1: 121.24355652982145,
    c2: 121.24355652982145,
    c3: 121.24355652982145,
    c4: 121.24355652982145,
    c5: 121.24355652982145,
    g1: 155.24355652982143,
    g2: 155.24355652982143,
    g3: 155.24355652982143,
    sh: 155.24355652982143,
    q0: 0, q1: 34, q2: 68,
  });

  const flat = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0, flatten: true }, false, dagGraph(), uniformSizes(),
  ).result;
  assert.deepStrictEqual(fieldMap(flat, 'y'), {
    p0: 0, c1: 34, c2: 34, c3: 34, c4: 34, c5: 34,
    g1: 68, g2: 68, g3: 68, sh: 68, q0: 0, q1: 34, q2: 68,
  });
  // The narrow component is unaffected either way, because two nodes in a chain cannot fan out.
  assert.strictEqual(spread.q1.y, flat.q1.y);
  // And `flatten` defaults to OFF, so the unflattened numbers are what an unspecified option produces.
  const defaulted = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0 }, false, dagGraph(), uniformSizes(),
  ).result;
  assert.strictEqual(defaulted.c1.y, 121.24355652982145);
}
{
  // COMPONENT RESTORE with per-id box extents and TWO levelled components.
  //
  // Two hazards close here. With one uniform box the post-layout bounding box is symmetric about the origin,
  // so `before.x1 + before.x2 - (after.x1 + after.x2)` and `... + (after.x1 + after.x2)` agree; lopsided
  // extents break that (the shift is 52, not 31). And with only one levelled component,
  // `originalBounds[componentKey]` and `originalBounds[0]` agree; the `q` chain started at x 410 and must
  // return there, which only its own recorded bounds can achieve.
  const { result } = runHierarchyWith(
    { top: ['p0', 'q0'], tightness: 5 }, false, dagGraph(), lopsidedSizes(),
  );
  assert.deepStrictEqual(fieldMap(result, 'x'), {
    p0: 52, c1: -33, c2: 18, c3: 69, c4: 103, c5: 137, g1: -33, g2: 1, g3: 35, sh: 103,
    q0: 410, q1: 410, q2: 410,
  });
  assert.deepStrictEqual(fieldMap(result, 'y'), {
    p0: -46.037386440559104,
    c1: 3.0373864405591036,
    c2: 3.0373864405591036,
    c3: 3.0373864405591036,
    c4: 3.0373864405591036,
    c5: 3.0373864405591036,
    g1: 37.037386440559104,
    g2: 37.037386440559104,
    g3: 37.037386440559104,
    sh: 37.037386440559104,
    q0: 166, q1: 200, q2: 234,
  });
  // The second component's centre really is preserved: it started at (410, 200) and comes back centred there.
  assert.strictEqual((result.q0.y + result.q2.y) / 2, 200);
}
{
  // THE RADIAL PATH THROUGH `layoutHierarchy`, which nothing above drove — the radial assertions elsewhere
  // call `layoutRadial` directly and so cannot see which arguments the driver passes it.
  //
  // Radial uses a FIXED unit gap rather than the tightness-derived one (tightness controls ring spacing
  // instead), so the along-level pitch is 2*5 + 24 + 1 = 35 — and that pitch is what the ring angles are
  // derived from. The absolute coordinates below therefore pin the gap constant, the ring spacing, and the
  // argument order of `layoutRadial(items, levels, components, meanRadius, tightness)` at once. The last of
  // those needs `tightness !== meanRadius`, which is why this runs at tightness 0 and not at the default 5.
  const radial = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0 }, true, dagGraph(), uniformSizes(),
  ).result;
  // `p0` lands on a NEGATIVE zero in x — the innermost lone node is placed by negating a zero radius. Kept
  // as `-0` because `deepStrictEqual` distinguishes the two, and rounding it to 0 here would be inventing a
  // value the module does not produce.
  assert.deepStrictEqual(fieldMap(radial, 'x'), {
    p0: -0,
    c1: 45,
    c2: -0.3382065513774807,
    c3: -44.99491628127135,
    c4: -21.714471566879677,
    c5: 23.46916479911354,
    g1: 93,
    g2: 46.09586933015896,
    g3: -47.30474904724539,
    sh: -44.87657457155133,
    q0: 0, q1: 45, q2: 93,
  });
  assert.deepStrictEqual(fieldMap(radial, 'y'), {
    p0: 0,
    c1: 0,
    c2: 44.998729052369974,
    c3: -0.6763939986298533,
    c4: -39.41423251277607,
    c5: -38.395290123035274,
    g1: 0,
    g2: 80.77233951481726,
    g3: 80.07034855411295,
    sh: -81.45608052640388,
    q0: 0, q1: 0, q2: 0,
  });
  // Each level is one ring, and the rings grow outwards: radii 0, 45, 93.
  const radiusOf = id => Math.hypot(radial[id].x, radial[id].y);
  assert.strictEqual(radiusOf('p0'), 0);
  ['c1', 'c2', 'c3', 'c4', 'c5'].forEach((id) => {
    assert.ok(Math.abs(radiusOf(id) - 45) < 1e-9, `${id} on the first ring`);
  });
  ['g1', 'g2', 'g3', 'sh'].forEach((id) => {
    assert.ok(Math.abs(radiusOf(id) - 93) < 1e-9, `${id} on the second ring`);
  });

  // FLATTENING IS CARTESIAN: a radial layout has no level lines to flatten onto, so `flatten` is ignored.
  // Every coordinate is identical.
  //
  // READ THIS AS DOCUMENTATION, NOT AS A GUARD. Mutation showed it cannot detect `!radial && settings.flatten`
  // becoming plain `settings.flatten`, and it never could: `flatten` reaches only `assignTreeY`, which writes
  // `node.y` and nothing else, and `layoutRadial` then derives both coordinates from `x` and `level` without
  // ever reading `y`. So under radial the option is structurally dead rather than deliberately suppressed, and
  // the mutant is recorded as equivalent in tests/mutation-fragments/layout-infra.md. Kept because the
  // behaviour is worth pinning — if `layoutRadial` ever starts reading `y`, this is what will notice.
  const radialFlat = runHierarchyWith(
    { top: ['p0', 'q0'], tidy: true, tightness: 0, flatten: true }, true, dagGraph(), uniformSizes(),
  ).result;
  assert.deepStrictEqual(fieldMap(radialFlat, 'x'), fieldMap(radial, 'x'));
  assert.deepStrictEqual(fieldMap(radialFlat, 'y'), fieldMap(radial, 'y'));
}
{
  // An unknown id in `top` is FILTERED OUT before levelling. It has to be: `assignLevelsByDistance` reads
  // `itemsById[rootId].c` with no guard, so an unfiltered stale id is a TypeError rather than a degradation.
  // The surviving root still levels its component.
  const { result, thrown } = runHierarchyWith(
    { top: ['ghost', 'p0'], tidy: true, tightness: 5 }, false, dagGraph(), uniformSizes(),
  );
  assert.strictEqual(thrown, null, 'a stale root id is survivable');
  assert.strictEqual(result.p0.level, 0);
  assert.strictEqual(result.c1.x, -85, 'and the real root still drives the layout');
}
{
  // AN UNMEASURABLE COMPONENT PRODUCES NaN, not a no-op. `boundsOf` falls back to `createUniformBox()`, whose
  // default extent is -Infinity — so the fallback box is `{x1: Infinity, x2: -Infinity}` and the shift
  // computed from it is `Infinity + -Infinity`, i.e. NaN. Pinned as found (and asserted with `Number.isNaN`
  // rather than a comparison, since NaN fails every comparison): removing the `?? createUniformBox()` would
  // leave the bounds null, the guard would reject them, and the component would simply not move — which is
  // arguably better behaviour but is not this module's behaviour.
  const sizes = Object.assign(uniformSizes(), {
    box: id => (id.startsWith('q') ? null : { x1: -5, y1: -5, x2: 5, y2: 5 }),
  });
  const { result, thrown } = runHierarchyWith(
    { top: ['p0', 'q0'], tightness: 5 }, false, dagGraph(), sizes,
  );
  assert.strictEqual(thrown, null);
  ['q0', 'q1', 'q2'].forEach((id) => {
    assert.ok(Number.isNaN(result[id].x), `${id} x is NaN`);
    assert.ok(Number.isNaN(result[id].y), `${id} y is NaN`);
  });
  // The measurable component is unaffected, so this is per-component rather than a global failure.
  assert.strictEqual(result.p0.x, 45);
}

/**
 * Explicit tiers, and three edge shapes that only a level PROPERTY can produce.
 *
 *  - `t0 -> t2` SKIPS level 1, so a dummy chain is inserted to bend it around. No distance-levelled graph can
 *    contain such an edge: the edge itself would make `t2` one hop from the root.
 *  - `t2 -> orph` joins two nodes on the SAME level, which the hierarchy mode deliberately leaves alone and
 *    the sequential mode would route around instead — the one place the mode string is load-bearing.
 *  - `orph` therefore has no edge from anything shallower, which is what the orphan-reconnect pass exists
 *    for; that pass runs only when a level property is in use.
 *
 * `real_dummyz` is a real node whose id merely contains the dummy prefix.
 */
const tieredGraph = () => {
  const vertices = {};
  const lookalike = `real${DUMMY_ID_PREFIX}z`;
  [['t0', 0, 0, 0], ['t1', 20, 0, 1], ['t2', 40, 0, 2], [lookalike, 60, 0, 2], ['orph', 80, 0, 2]].forEach(
    ([id, x, y, tier]) => { vertices[id] = { id, x, y, r: 5, lc: 1, d: { tier } }; },
  );
  const link = (a, b) => ({ id: `${a}-${b}`, id1: a, id2: b, links: [], numLinks: 1, arrowSize: 0 });
  return {
    vertices,
    edges: [
      link('t0', 't1'), link('t1', 't2'), link('t0', 't2'), link('t1', lookalike), link('t2', 'orph'),
    ],
  };
};

{
  // DUMMY CHAINS AND THEIR CLEANUP, which `treeGraph` cannot reach: every edge there joins adjacent levels,
  // so no dummy is ever inserted and the "no synthetic node survives" assertion above is VACUOUS. Explicit
  // tiers plus a `t0 -> t2` edge skipping level 1 is what actually creates one.
  const lookalike = `real${DUMMY_ID_PREFIX}z`;
  const graph = tieredGraph();
  const { result } = runHierarchyWith(
    { level: 'tier', tidy: true, tightness: 5 }, false, graph, uniformSizes(),
  );

  // Two dummies really were created — both visible in `t0`'s children, which are NOT cleaned up — and then
  // removed from the item dictionary. `_dummyt2-0` heads the chain for the level-skipping edge;
  // `_dummyorph-1` is the anchor the orphan pass gave `orph`, and it exists ONLY because a level property is
  // in use, since that is what enables the reconnect pass. Both are in the width too, so `t0` spans 4.
  assert.deepStrictEqual(result.t0.children, ['t1', `${DUMMY_ID_PREFIX}t2-0`, `${DUMMY_ID_PREFIX}orph-1`]);
  assert.strictEqual(result.t0.subChildrenCount, 4);
  assert.deepStrictEqual(result.t1.children, ['t2', lookalike]);
  assert.strictEqual(result.orph.parent, `${DUMMY_ID_PREFIX}orph-1`, 'the orphan was anchored from above');
  assert.strictEqual(graph.edges.length, 10, 'five real edges plus five synthetic ones');
  // The same-level `t2 -> orph` edge is left as it is: routing it around is the SEQUENTIAL mode's behaviour,
  // and under `'hierarchy'` no internal-link dummy appears for it. Were the mode changed, `orph` would be
  // detoured and the edge count and positions below would both move.
  assert.deepStrictEqual(Object.keys(result).sort(), ['orph', 't0', 't1', 't2', lookalike].sort());
  Object.keys(result).forEach((id) => {
    assert.ok(!id.startsWith(DUMMY_ID_PREFIX), `${id} is not a dummy`);
  });
  // Absolute coordinates, so a differently shaped dummy set cannot pass by producing the same node count.
  assert.deepStrictEqual(
    fieldMap(result, 'x', ['t0', 't1', 't2', lookalike, 'orph']),
    { t0: 0, t1: -34, t2: -51, [lookalike]: -17, orph: 51 },
  );
  assert.deepStrictEqual(
    fieldMap(result, 'y', ['t0', 't1', 't2', lookalike, 'orph']),
    {
      t0: 0, t1: 34, t2: 74.66666666666667, [lookalike]: 74.66666666666667, orph: 74.66666666666667,
    },
  );

  // THE DUMMY TEST IS ANCHORED. `real_dummyz` merely contains the prefix and must survive the cleanup with a
  // real position — checked for presence separately from its coordinates, since a deleted key reads as
  // `undefined` for every field.
  assert.ok(lookalike in result, 'a mid-id prefix is not a dummy marker');
  assert.ok(Number.isFinite(result[lookalike].x) && Number.isFinite(result[lookalike].y));

  // Levels came from the property, and the tier-2 nodes share a level line below tier 1.
  assert.deepStrictEqual(
    [result.t0.level, result.t1.level, result.t2.level, result[lookalike].level, result.orph.level],
    [0, 1, 2, 2, 2],
  );
  assert.ok(result.t2.y > result.t1.y && result.t1.y > result.t0.y);
}
{
  // The completion handler is called with an EMPTY second argument. The dispatcher's handler passes it on to
  // the caller as the layout's `updatedEdges` payload, so inventing a key here would change what a chart
  // sees. Asserted by value rather than by absence, since `{}` and `{updatedEdges: {}}` are both objects.
  const { second, packed } = runHierarchyWith(
    { top: ['p0'], tidy: true }, false, dagGraph(), uniformSizes(),
  );
  assert.deepStrictEqual(second, {});
  assert.strictEqual(packed, 1, 'and it is reported from inside the packing callback, exactly once');
}
{
  // THE COMPONENT-RESTORE PASS WALKS IDS THAT NO LONGER EXIST, and the `if (!item) continue` guard is what
  // makes that survivable.
  //
  // The level structure is built BEFORE the dummies are discarded, so every dummy id is still listed in
  // `levels[n].vertices` when the restore loop walks it — by which point the item has been deleted from the
  // dictionary. Reaching that needs a graph that actually gets dummies AND a run that actually restores,
  // i.e. `tidy` off. Every dummy block above uses `tidy: true`, which skips the restore entirely, so the
  // guard was never executed against a missing item at all.
  //
  // Absolute coordinates, because the failure mode without the guard is a throw and the failure mode of a
  // wrongly-computed shift is a plausible-looking offset.
  const lookalike = `real${DUMMY_ID_PREFIX}z`;
  const graph = tieredGraph();
  const { result, thrown } = runHierarchyWith(
    { level: 'tier', tightness: 5 }, false, graph, uniformSizes(),
  );
  assert.strictEqual(thrown, null, 'a deleted dummy in the level list is survivable');
  assert.deepStrictEqual(Object.keys(result).sort(), ['orph', 't0', 't1', 't2', lookalike].sort());
  assert.deepStrictEqual(
    fieldMap(result, 'x', ['t0', 't1', 't2', lookalike, 'orph']),
    { t0: 40, t1: 6, t2: -11, [lookalike]: 23, orph: 91 },
  );
  assert.deepStrictEqual(
    fieldMap(result, 'y', ['t0', 't1', 't2', lookalike, 'orph']),
    {
      t0: -37.333333333333336,
      t1: -3.3333333333333357,
      t2: 37.333333333333336,
      [lookalike]: 37.333333333333336,
      orph: 37.333333333333336,
    },
  );
  // The restore really did move things: these differ from the tidied run, which leaves the layout at the
  // origin. Without that contrast the numbers above would pass just as well with the restore skipped.
  const tidied = runHierarchyWith(
    { level: 'tier', tidy: true, tightness: 5 }, false, tieredGraph(), uniformSizes(),
  ).result;
  assert.strictEqual(tidied.t0.x, 0, 'the tidied run stays at the origin');
  assert.notStrictEqual(result.t0.x, tidied.t0.x);
}

/* ------------------------------------------------------------------ radialHierarchy ------------- */
{
  // Grouping is by component then level, and the two collections are asymmetric on purpose (GAPS §5):
  // `vertices` holds ids while `edges` holds edge objects.
  const itemsById = {
    a: { id: 'a', c: 0, level: 0 },
    b: { id: 'b', c: 0, level: 1 },
    c: { id: 'c', c: 1, level: 0 },
    loose: { id: 'loose', c: 1 },
  };
  const edge = { id: 'a-b', id1: 'a', id2: 'b', c: 0, level: 0 };
  const grouped = groupByComponentAndLevel(itemsById, [edge, { id: 'no-level', c: 0 }]);

  assert.deepStrictEqual(grouped[0][0].vertices, ['a']);
  assert.deepStrictEqual(grouped[0][1].vertices, ['b']);
  assert.deepStrictEqual(grouped[1][0].vertices, ['c'], 'the unlevelled item is skipped');
  assert.strictEqual(grouped[0][0].edges[0], edge, 'edges are objects, not ids');
  assert.strictEqual(grouped[0][0].edges.length, 1, 'and an unlevelled edge has no ring to join');
}
{
  // Degenerate: nothing levelled at all gives an empty grouping rather than throwing.
  assert.deepStrictEqual(groupByComponentAndLevel({ a: { id: 'a', c: 0 } }, []), {});
  assert.deepStrictEqual(groupByComponentAndLevel({}, []), {});
}
{
  // Dummies are excluded from the mean radius: their radius is a placeholder, not a measurement, so
  // including them would drag the mean towards the dummy extent.
  const itemsById = {
    a: { id: 'a', level: 0, r: 10 },
    b: { id: 'b', level: 1, r: 20 },
    [`${DUMMY_ID_PREFIX}1`]: { id: `${DUMMY_ID_PREFIX}1`, level: 1, r: 1000 },
    unlevelled: { id: 'unlevelled', r: 1000 },
  };
  assert.strictEqual(meanRealNodeRadius(itemsById), 15);

  // NaN when there are no real levelled nodes, since the divisor is zero. Preserved (GAPS §5), and pinned
  // because a caller guarding on `> 0` rather than `Number.isFinite` would behave differently.
  assert.ok(Number.isNaN(meanRealNodeRadius({})));
}
{
  // `applyOrientation` walks the LEVEL structure, not the item dictionary, so an item left out of the
  // layering is untouched. That is what protects unlevelled nodes from being transformed.
  const itemsById = {
    a: { id: 'a', c: 0, level: 0, x: 3, y: 7 },
    out: { id: 'out', c: 0, x: 3, y: 7 },
  };
  const grouped = groupByComponentAndLevel(itemsById, []);
  applyOrientation(itemsById, grouped, 'up');
  assert.deepStrictEqual({ x: itemsById.a.x, y: itemsById.a.y }, { x: 3, y: -7 });
  assert.deepStrictEqual({ x: itemsById.out.x, y: itemsById.out.y }, { x: 3, y: 7 }, 'not levelled');

  // An unknown direction falls back to `down`, which is a no-op.
  applyOrientation(itemsById, grouped, 'sideways-ish');
  assert.strictEqual(itemsById.a.y, -7);
}

/** Builds a levelled item set: `perLevel` nodes on each level, spread along x. */
const ringFixture = (perLevel) => {
  const itemsById = {};
  perLevel.forEach((count, level) => {
    for (let at = 0; at < count; at++) {
      const id = `L${level}n${at}`;
      itemsById[id] = { id, c: 0, level, x: at * 40, y: 0, r: 10 };
    }
  });
  return itemsById;
};

/**
 * A levelled item set from an explicit `[[x, r], ...]` per level.
 *
 * `ringFixture` gives every node the same radius and an even x spacing, which makes the tightest-gap solve
 * indistinguishable from any other gap and hides which of the two radii in a pair is which. This one lets a
 * level carry uneven gaps and differing radii.
 */
const unevenRingFixture = (perLevel) => {
  const itemsById = {};
  perLevel.forEach((nodes, level) => {
    nodes.forEach(([x, r], at) => {
      const id = `L${level}n${at}`;
      itemsById[id] = { id, c: 0, level, x, y: 0, r };
    });
  });
  return itemsById;
};

/** Distance from the origin, which is what a ring radius is. */
const radiusFrom = (item) => Math.hypot(item.x, item.y);

{
  // EACH LEVEL GETS ITS OWN RING. Every node on a level must sit at the same distance from the centre, and
  // the rings must grow strictly outwards — that is the whole contract of the radial wrap, and it is what
  // the CORRUPTION FIX at GAPS §2l restored: left as found every radius is NaN and the layout collapses.
  const itemsById = ringFixture([3, 4, 5]);
  const grouped = groupByComponentAndLevel(itemsById, []);
  const components = [{ c: 0, vertices: itemsById }];

  layoutRadial(itemsById, grouped, components, 10, 5);

  const radiusOf = id => Math.hypot(itemsById[id].x, itemsById[id].y);
  const ringRadii = grouped[0].map(level => level.vertices.map(radiusOf));

  ringRadii.forEach((radii, level) => {
    radii.forEach((radius) => {
      assert.ok(Number.isFinite(radius), `level ${level} radius is a real number`);
      assert.ok(Math.abs(radius - radii[0]) < 1e-9, `level ${level} is a single ring`);
    });
  });
  assert.ok(ringRadii[1][0] > ringRadii[0][0], 'ring 1 outside ring 0');
  assert.ok(ringRadii[2][0] > ringRadii[1][0], 'ring 2 outside ring 1');
}
{
  // A ring's radius is solved from its tightest angular gap, so a level with more nodes crammed into the
  // same angular span needs a bigger radius than one with fewer. Compare two graphs differing only in how
  // many nodes the outer level holds.
  const radiusOfOuter = (count) => {
    const itemsById = ringFixture([2, count]);
    const grouped = groupByComponentAndLevel(itemsById, []);
    layoutRadial(itemsById, grouped, [{ c: 0, vertices: itemsById }], 10, 5);
    const id = grouped[0][1].vertices[0];
    return Math.hypot(itemsById[id].x, itemsById[id].y);
  };
  assert.ok(radiusOfOuter(8) > radiusOfOuter(3), 'a crowded ring is pushed further out');
}
{
  // A LONE node on the innermost ring goes to the exact centre: it needs no separation from anything.
  const itemsById = ringFixture([1, 2]);
  const grouped = groupByComponentAndLevel(itemsById, []);
  layoutRadial(itemsById, grouped, [{ c: 0, vertices: itemsById }], 10, 5);
  assert.strictEqual(itemsById.L0n0.x, 0);
  assert.strictEqual(itemsById.L0n0.y, 0);
  assert.ok(Math.hypot(itemsById.L1n0.x, itemsById.L1n0.y) > 0, 'and the next ring is outside it');
}
{
  // Tightness widens the ring spacing: looser means more space between rings. Same node counts, so the
  // angular requirement is identical and only the `spacing` term differs.
  const gapAt = (tightness) => {
    const itemsById = ringFixture([3, 3]);
    const grouped = groupByComponentAndLevel(itemsById, []);
    layoutRadial(itemsById, grouped, [{ c: 0, vertices: itemsById }], 10, tightness);
    return Math.hypot(itemsById.L1n0.x, itemsById.L1n0.y)
      - Math.hypot(itemsById.L0n0.x, itemsById.L0n0.y);
  };
  assert.ok(gapAt(0) > gapAt(5), 'looser rings are further apart');
  assert.ok(gapAt(5) >= gapAt(10), 'and monotone in tightness');
}
{
  // Angles are derived as `x` measured from the component's left edge, scaled onto a full turn — and the
  // module throws if that ever leaves [0, 2*PI]. A node placed left of the component's own extent is
  // exactly that case, and the guard is load-bearing: without it the node would silently wrap.
  const itemsById = ringFixture([2, 2]);
  const grouped = groupByComponentAndLevel(itemsById, []);
  // The component bounds come from a SEPARATE vertex collection, so narrowing it makes a node out of range.
  const narrow = [{ c: 0, vertices: { only: { x: 100, y: 0 } } }];
  assert.throws(
    () => layoutRadial(itemsById, grouped, narrow, 10, 5),
    /Theta angle should be in the range/,
  );
}
{
  // Ordering along the ring follows x: the node further right in the Cartesian pass gets the larger angle.
  // That is what carries the crossing-reduction work over into the radial drawing.
  const itemsById = ringFixture([1, 3]);
  const grouped = groupByComponentAndLevel(itemsById, []);
  layoutRadial(itemsById, grouped, [{ c: 0, vertices: itemsById }], 10, 5);
  // Unwrapped onto [0, 2*PI) because `atan2` returns negatives past half a turn, and the third node here
  // sits beyond it.
  const angleOf = (id) => {
    const raw = Math.atan2(itemsById[id].y, itemsById[id].x);
    return raw < 0 ? raw + 2 * Math.PI : raw;
  };
  assert.ok(angleOf('L1n0') < angleOf('L1n1'), 'angles increase with x');
  assert.ok(angleOf('L1n1') < angleOf('L1n2'));
}
/** Ring radii and unwrapped angles, level by level, for one run — the whole geometry in one value. */
const ringGeometry = (perLevel, tightness = 5, nodeRadius = 10) => {
  const itemsById = unevenRingFixture(perLevel);
  const grouped = groupByComponentAndLevel(itemsById, []);
  layoutRadial(itemsById, grouped, [{ c: 0, vertices: itemsById }], nodeRadius, tightness);
  const round = (value) => Number(value.toFixed(6));
  return {
    radii: grouped[0].map(level => level.vertices.map(id => round(radiusFrom(itemsById[id])))),
    angles: grouped[0].map(level => level.vertices.map((id) => {
      const raw = Math.atan2(itemsById[id].y, itemsById[id].x);
      return round(raw < 0 ? raw + 2 * Math.PI : raw);
    })),
  };
};

/**
 * Uneven on purpose. Every level has differently-sized nodes at unequal x gaps, so the tightest-gap solve
 * picks a specific pair rather than any pair, and the two radii in `(r1 + r2)` are distinguishable.
 */
const UNEVEN_RINGS = [
  [[0, 8], [30, 12], [200, 20]],
  [[0, 6], [10, 30], [180, 9], [400, 15]],
  [[0, 25], [420, 5]],
];

{
  // The EXACT geometry, not just its shape. `Number.isFinite` on a radius passes for a layout that moved
  // nothing, and `ok(outer > inner)` passes for almost any wrong arithmetic — so both the radii and the
  // angles are pinned to value here.
  assert.deepStrictEqual(ringGeometry(UNEVEN_RINGS, 5), {
    radii: [
      [49.231929, 49.231929, 49.231929],
      [265.852417, 265.852417, 265.852417, 265.852417],
      [374.662661, 374.662661],
    ],
    angles: [
      [0, 0.40624, 2.70827],
      [0, 0.135413, 2.437443, 5.416539],
      [0, 5.687366],
    ],
  });

  // Tightness moves the rings apart without touching the angles at all: it only feeds the `spacing` term.
  const loose = ringGeometry(UNEVEN_RINGS, 0);
  assert.deepStrictEqual(loose.radii, [
    [99.231929, 99.231929, 99.231929],
    [315.852417, 315.852417, 315.852417, 315.852417],
    [449.662661, 449.662661],
  ], 'tightness 0 gives a spacing of 50');
  assert.deepStrictEqual(loose.angles, ringGeometry(UNEVEN_RINGS, 5).angles, 'angles are unaffected');

  const tight = ringGeometry(UNEVEN_RINGS, 10);
  assert.deepStrictEqual(tight.radii, [
    [49.231929, 49.231929, 49.231929],
    [215.852417, 215.852417, 215.852417, 215.852417],
    [274.662661, 274.662661],
  ], 'tightness 10 gives a spacing of MINUS 50, which pulls the rings back in');

  // Tightness is CLAMPED to 0..10 rather than extrapolated, in both directions.
  assert.deepStrictEqual(ringGeometry(UNEVEN_RINGS, 20).radii, tight.radii);
  assert.deepStrictEqual(ringGeometry(UNEVEN_RINGS, -9).radii, loose.radii);
}
{
  // The innermost ring is separated by only HALF the usual amount, and not at all when it is a lone node —
  // which is what puts a single root at the exact centre.
  assert.deepStrictEqual(ringGeometry([[[0, 8]], [[0, 6], [400, 15]]], 5).radii, [[0], [40, 40]],
    'a lone inner node is at the centre, and ring 1 is a full separation out');
  assert.deepStrictEqual(ringGeometry([[[0, 8], [400, 12]], [[0, 6], [200, 30], [400, 15]]], 5).radii,
    [[20, 20], [60, 60, 60]], 'two inner nodes get half a separation, so 20 then 20 + 40');
}
{
  // A ring that had to jump much further out than any before it widens the running separation — but a SPARSE
  // innermost ring (fewer than three nodes) does not warrant the full jump and is halved back.
  const sparse = ringGeometry([[[0, 60], [8, 60]], [[0, 5], [400, 5]]], 5);
  assert.deepStrictEqual(sparse.radii, [[529.98596, 529.98596], [1060.471921, 1060.471921]],
    'the two-node inner ring is halved: 1059.97 becomes 529.99');

  // Three nodes is not sparse, so the same jump is kept whole.
  const crowded = ringGeometry([[[0, 60], [8, 60], [16, 60]], [[0, 5], [400, 5]]], 5);
  assert.deepStrictEqual(crowded.radii,
    [[1059.971921, 1059.971921, 1059.971921], [1590.457881, 1590.457881]],
    'three on the inner ring keeps the full jump');
  assert.ok(
    Math.abs(sparse.radii[0][0] * 2 - crowded.radii[0][0]) < 0.02,
    'and the sparse case is that same solve halved, bar the differing angular gap',
  );
}
{
  // Spacing goes NEGATIVE past tightness 5, and a ring whose padded radius would come out non-positive falls
  // back to the unpadded radius rather than turning inside out.
  assert.deepStrictEqual(ringGeometry([[[0, 8], [400, 12]], [[0, 6], [200, 30], [400, 15]]], 10).radii,
    [[20, 20], [35, 35, 35]],
    'the inner ring would pad to -5, so it keeps 20; the outer pads to 35');
  assert.deepStrictEqual(ringGeometry([[[0, 8]], [[0, 6], [400, 15]]], 10).radii, [[0], [15, 15]]);
}
{
  // A level bucket can exist with NO vertices at all — `groupByComponentAndLevel` creates it for an edge —
  // and the innermost-ring separation is applied only when that level holds more than one node. So an empty
  // level 0 contributes no separation, and ring 1 lands where a lone-node ring 0 would have put it.
  const itemsById = unevenRingFixture([[], [[0, 6], [200, 30], [400, 15]]]);
  const grouped = groupByComponentAndLevel(itemsById, [{ id: 'e', c: 0, level: 0 }]);
  assert.deepStrictEqual(grouped[0][0].vertices, [], 'a bucket holding only an edge');
  const radiiAt = (tightness) => {
    const items = unevenRingFixture([[], [[0, 6], [200, 30], [400, 15]]]);
    const levels = groupByComponentAndLevel(items, [{ id: 'e', c: 0, level: 0 }]);
    layoutRadial(items, levels, [{ c: 0, vertices: items }], 10, tightness);
    return levels[0].map(level => level.vertices.map(id => Number(radiusFrom(items[id]).toFixed(6))));
  };
  assert.deepStrictEqual(radiiAt(5), [[], [40, 40, 40]]);
  // At tightness 0 the spacing term is 50, which is what makes the empty level's non-contribution visible:
  // an empty level 0 is padded from radius 0, not from half a ring separation.
  assert.deepStrictEqual(radiiAt(0), [[], [90, 90, 90]]);
}
{
  // The tightest gap on a level is not always the FIRST pair. Here the first pair is far apart and the last
  // two are close, so the solve has to scan the whole ring — and since the first node's angle is always 0,
  // a level whose tightest pair is the first one cannot tell an angular difference from an angular sum.
  const geometry = ringGeometry([
    [[0, 8], [400, 12]],
    [[0, 10], [200, 10], [215, 10]],
  ], 5);
  assert.deepStrictEqual(geometry.angles[1], [0, 2.830264, 3.042533]);
  assert.deepStrictEqual(geometry.radii, [[20, 20], [94.219726, 94.219726, 94.219726]],
    'the 200-to-215 pair decides the ring, not the 0-to-200 pair');
}
{
  // Padding that lands EXACTLY on zero is not accepted: the guard is `> 0`, so the ring keeps its unpadded
  // radius. Reached with a node radius of 12.5 — half a ring separation is 25 — and a spacing of -50.
  assert.deepStrictEqual(
    ringGeometry([[[0, 8], [400, 12]], [[0, 6], [200, 30], [400, 15]]], 10, 12.5).radii,
    [[25, 25], [50, 50, 50]],
    'the inner ring pads to exactly 0 and so keeps 25',
  );
}
{
  // A JUMP THAT LANDS EXACTLY ON THE RUNNING `widestJump`. The widening guard is `>`, so equality does NOT
  // widen — and on the innermost ring that is directly visible, because the widening branch also halves a
  // sparse inner ring. Every fixture above misses the boundary, so `>` and `>=` are interchangeable there.
  //
  // Hitting it exactly, in binary and not by luck: `widestJump` starts at `4 * nodeRadius`, and level 0 with
  // two nodes starts from `ringSeparation / 2 = 2 * nodeRadius`. Give the pair an angular gap wide enough
  // that the overlap solve asks for nothing (so `growth` is 0 and the half-spacing branch is taken) and the
  // radius becomes `2 * nodeRadius + spacing / 2`. With `nodeRadius = 10` and tightness 1 — a spacing of 40 —
  // that is 20 + 20 = 40, which is `4 * nodeRadius` to the last bit.
  const onTheBoundary = [[[0, 10], [100, 10]], [[0, 10], [100, 10]], [[0, 10], [100, 10]]];
  assert.deepStrictEqual(ringGeometry(onTheBoundary, 1, 10).radii,
    [[40, 40], [100, 100], [160, 160]],
    'the jump equals `widestJump`, so it is NOT widened and the sparse ring is NOT halved');

  // The neighbouring cases, so the boundary is bracketed rather than merely hit. One less unit of spacing and
  // the jump is under the threshold; one more and it is over, which halves the inner ring and adds a unit to
  // every gap after it.
  assert.deepStrictEqual(ringGeometry(onTheBoundary, 1.2, 10).radii,
    [[39, 39], [98, 98], [157, 157]], 'spacing 38: a jump of 39, under the threshold, no halving');
  assert.deepStrictEqual(ringGeometry(onTheBoundary, 0.8, 10).radii,
    [[20.5, 20.5], [81.5, 81.5], [142.5, 142.5]],
    'spacing 42: a jump of 41 crosses it, so the sparse inner ring is halved to 20.5');
}

/* ------------------------------------------------------------------ sequentialSpacing ----------- */

/** Nodes with the `extentsAlongLevel` the spacing modes read, laid out as `levels` of ids. */
const spacingFixture = (levels, halfWidth = 10) => {
  const itemsById = {};
  const structure = levels.map(ids => ({
    vertices: ids,
    edges: [],
  }));
  levels.flat().forEach((id) => {
    itemsById[id] = { id, x: 0, y: 0, extentsAlongLevel: { before: halfWidth, after: halfWidth } };
  });
  return { itemsById, structure };
};

{
  // EQUAL spacing: each node takes its own extents plus `gap`, and the level is then centred on the origin.
  // Positions must be strictly increasing and non-overlapping — adjacent centres at least a node apart.
  const { itemsById, structure } = spacingFixture([['a', 'b', 'c']]);
  spaceLevelsEqually(structure, itemsById, 6);

  const xs = ['a', 'b', 'c'].map(id => itemsById[id].x);
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], 'monotone left to right');
  assert.strictEqual(xs[1] - xs[0], 26, 'own extents (10+10) plus the gap (6)');
  assert.strictEqual(xs[2] - xs[1], 26, 'and uniform along the level');
  assert.ok(xs[1] - xs[0] > 20, 'so neighbouring nodes cannot overlap');

  // Centred: the trailing gap after the last node is NOT part of the width, which is why the mid node
  // lands exactly on the origin for an odd count.
  assert.strictEqual(xs[0] + xs[2], 0, 'the level straddles the origin');
  assert.strictEqual(xs[1], 0);
}
{
  // Levels of different sizes get DIFFERENT widths under equal spacing — that is the mode's defining
  // property, and the contrast with justified below.
  const { itemsById, structure } = spacingFixture([['a', 'b'], ['c', 'd', 'e', 'f']]);
  spaceLevelsEqually(structure, itemsById, 6);
  const width = ids => Math.max(...ids.map(id => itemsById[id].x)) - Math.min(...ids.map(id => itemsById[id].x));
  assert.ok(width(['c', 'd', 'e', 'f']) > width(['a', 'b']), 'wider level stays wider');
}
{
  // Dummies occupy no space on a level: they are skipped by the cursor entirely, so the real nodes are
  // spaced as if the dummy were not there.
  const dummyId = `${DUMMY_ID_PREFIX}9`;
  const { itemsById, structure } = spacingFixture([['a', dummyId, 'b']]);
  spaceLevelsEqually(structure, itemsById, 6);
  assert.strictEqual(itemsById.b.x - itemsById.a.x, 26, 'the dummy consumed no width');
}
{
  // JUSTIFIED spacing: the widest level sets the target and narrower levels spread their slack across their
  // internal gaps, so every level spans the same width. Straight edges are traded for a tidy rectangle.
  const { itemsById, structure } = spacingFixture([['a', 'b'], ['c', 'd', 'e', 'f']]);
  spaceLevelsJustified(structure, itemsById, 6);

  const span = ids => Math.max(...ids.map(id => itemsById[id].x + 10))
    - Math.min(...ids.map(id => itemsById[id].x - 10));
  assert.ok(Math.abs(span(['a', 'b']) - span(['c', 'd', 'e', 'f'])) < 1e-9, 'levels share one width');

  // Still monotone and still non-overlapping: the narrow level's gap grew, it did not invert.
  assert.ok(itemsById.a.x < itemsById.b.x);
  assert.ok(itemsById.b.x - itemsById.a.x >= 20, 'spread never pulls nodes into each other');
  ['c', 'd', 'e'].forEach((id, at) => {
    const next = ['d', 'e', 'f'][at];
    assert.ok(itemsById[next].x - itemsById[id].x >= 20, `${id} clears ${next}`);
  });
}
{
  // A LONE node cannot distribute anything, so it is centred on the target width instead. That is the only
  // place the target is used directly rather than as a budget.
  const { itemsById, structure } = spacingFixture([['solo'], ['c', 'd', 'e']]);
  spaceLevelsJustified(structure, itemsById, 6);
  const target = Math.max(...['c', 'd', 'e'].map(id => itemsById[id].x + 10));
  assert.strictEqual(itemsById.solo.x, target / 2 + 5 - 5, 'centred on the target, not on the origin');
  assert.ok(itemsById.solo.x > 0);
}
{
  // Degenerate: a level with only dummies, and an empty level list. Neither may throw — a level can end up
  // holding nothing but chain dummies once twins are merged.
  const dummyId = `${DUMMY_ID_PREFIX}1`;
  const { itemsById, structure } = spacingFixture([[dummyId]]);
  spaceLevelsEqually(structure, itemsById, 6);
  // A dummy is never *placed* by these modes, but it IS moved by the centring shift, which is applied
  // outside the dummy guard. With no real node on the level the running width is 0, so the shift is
  // `-(0 - gap)/2` — half a gap to the right. Pinned as found; it documents that the centring pass and the
  // placement pass disagree about which items they own.
  assert.strictEqual(itemsById[dummyId].x, 3);
  spaceLevelsJustified(structure, itemsById, 6);
  assert.strictEqual(itemsById[dummyId].x, 3, 'justified leaves a dummy-only level alone');

  spaceLevelsEqually([], {}, 6);
  spaceLevelsJustified([], {}, 6);
}
{
  // A grouped pseudo-node pushes its x out to its members at their recorded offsets — that is how a merged
  // twin set ends up spread out rather than stacked on one point.
  const itemsById = {
    p: { id: 'p', x: 0, group: { ids: ['m1', 'm2'], positions: [-7, 7] } },
    m1: { id: 'm1', x: 0 },
    m2: { id: 'm2', x: 0 },
  };
  distributeGroupPosition(itemsById, { group: itemsById.p.group, x: 100 });
  assert.strictEqual(itemsById.m1.x, 93);
  assert.strictEqual(itemsById.m2.x, 107);
}
{
  // Group members follow their pseudo-node through the spacing modes as well, via the same distribution.
  const structure = [{ vertices: ['p', 'b'], edges: [] }];
  const itemsById = {
    p: {
      id: 'p', x: 0, extentsAlongLevel: { before: 10, after: 10 },
      group: { ids: ['m1', 'm2'], positions: [0, 20] },
    },
    b: { id: 'b', x: 0, extentsAlongLevel: { before: 10, after: 10 } },
    m1: { id: 'm1', x: 0 },
    m2: { id: 'm2', x: 0 },
  };
  spaceLevelsEqually(structure, itemsById, 6);
  assert.strictEqual(itemsById.m2.x - itemsById.m1.x, 20, 'the members keep their relative offsets');
  // The centring shift is applied to the MEMBERS and not to the pseudo-node, which keeps the position it
  // was placed at. So the pseudo-node's x is no longer meaningful once its members have been expanded.
  assert.strictEqual(itemsById.p.x, 10, 'the pseudo-node is left where it was placed');
  assert.strictEqual(itemsById.m1.x, -13, 'members carry the centring shift instead');
  assert.strictEqual(itemsById.m2.x, 7);
}
{
  // COMPONENT PACKING: each component is spaced, then shifted so its left edge sits `gap` right of the
  // previous component's right edge. CORRUPTION FIXED (GAPS §2o) — as found the mode string was called as
  // a function, so neither spacing mode ran at all.
  const itemsById = {};
  const makeComponent = (ids) => {
    const vertices = {};
    ids.forEach((id) => {
      itemsById[id] = { id, x: 0, y: 0, extentsAlongLevel: { before: 10, after: 10 } };
      vertices[id] = itemsById[id];
    });
    return { vertices, edges: [] };
  };
  const components = { 0: makeComponent(['a', 'b']), 1: makeComponent(['c', 'd']) };
  const byComponentAndLevel = {
    0: [{ vertices: ['a'], edges: [] }, { vertices: ['b'], edges: [] }],
    1: [{ vertices: ['c'], edges: [] }, { vertices: ['d'], edges: [] }],
  };

  spaceAndPackComponents(
    ['0', '1'], byComponentAndLevel, itemsById, 6, components, 'equal', uniformSizes(),
  );

  const rightOfFirst = Math.max(itemsById.a.x, itemsById.b.x) + 5;
  const leftOfSecond = Math.min(itemsById.c.x, itemsById.d.x) - 5;
  assert.ok(leftOfSecond > rightOfFirst, 'the second component sits entirely to the right of the first');
  assert.ok(leftOfSecond - rightOfFirst >= 6, 'with at least the requested gap between them');
}
{
  // Packing order is the order given, so reversing the keys reverses the components. Determinism here is
  // what makes `componentOrdering`'s output meaningful.
  const build = (order) => {
    const itemsById = {};
    const component = (ids) => {
      const vertices = {};
      ids.forEach((id) => {
        itemsById[id] = { id, x: 0, y: 0, extentsAlongLevel: { before: 10, after: 10 } };
        vertices[id] = itemsById[id];
      });
      return { vertices, edges: [] };
    };
    const components = { 0: component(['a']), 1: component(['c']) };
    const levels = { 0: [{ vertices: ['a'], edges: [] }], 1: [{ vertices: ['c'], edges: [] }] };
    spaceAndPackComponents(order, levels, itemsById, 6, components, 'justified', uniformSizes());
    return itemsById;
  };
  assert.ok(build(['0', '1']).a.x < build(['0', '1']).c.x);
  assert.ok(build(['1', '0']).c.x < build(['1', '0']).a.x, 'order in, order out');
}

/*
 * ASYMMETRY FIXTURES for the spacing modes.
 *
 * Everything above uses `spacingFixture`, whose nodes all have `before === after === 10`. That symmetry makes a
 * long list of distinct arithmetic indistinguishable: swapping `before` for `after`, counting `before` twice,
 * nudging the gap multiplier, or reseeding the target all land on the same numbers. Mutation confirmed it —
 * most of the survivors lived in that symmetry. Measured figures: tests/mutation-fragments/layout-infra.md.
 *
 * So every quantity below differs from every other: each node has a different `before`, a different `after`,
 * before never equals after, no two levels hold the same node count, the widest level is deliberately NOT the
 * last one, and the per-node box half-extents used for packing differ again from the level extents. The
 * assertions are then whole-position `deepStrictEqual`s rather than orderings, because the survivors were
 * producing the right ORDER at the wrong COORDINATES.
 */

/** Distinct `before`/`after` per id — no two equal, and `before !== after` everywhere. */
const ASYM_EXTENTS = {
  a: [3, 11], b: [7, 2], c: [5, 13], d: [9, 1], e: [2, 6], f: [4, 10], solo: [6, 12],
};

/** Items carrying `ASYM_EXTENTS`, all starting at x 0 so an unwritten x is visibly 0. */
const asymItems = (ids) => {
  const itemsById = {};
  ids.forEach((id) => {
    const [before, after] = ASYM_EXTENTS[id];
    itemsById[id] = { id, x: 0, y: 0, extentsAlongLevel: { before, after } };
  });
  return itemsById;
};

/** `[['a','b'], ['c']]` -> the level structure the spacing modes walk. */
const asymLevels = levels => levels.map(ids => ({ vertices: ids, edges: [] }));

/** Reads a whole set of positions at once, so a mutant cannot pass by moving an unwatched node. */
const positionsOf = (itemsById, ids) => Object.fromEntries(ids.map(id => [id, itemsById[id].x]));

{
  // EQUAL spacing, exact coordinates on a level where every extent differs.
  //
  // Load-bearing because the advance step is `after + gap` while the placement step is `before`: with
  // `before === after` the two are interchangeable and a mutant that advances by `before` is invisible. Traced:
  // cursor 0 -> +3 places a at 3 -> +11+4=18 -> +7 places b at 25 -> +2+4=31 -> +5 places c at 36. The running
  // total is 53, minus the trailing gap gives a width of 49, so the level shifts left by 24.5.
  const itemsById = asymItems(['a', 'b', 'c']);
  spaceLevelsEqually(asymLevels([['a', 'b', 'c']]), itemsById, 4);
  assert.deepStrictEqual(
    positionsOf(itemsById, ['a', 'b', 'c']),
    { a: -21.5, b: 0.5, c: 11.5 },
  );
  // The level straddles the origin measured by its EXTENTS, not by its centres — which is only checkable when
  // the extents are lopsided.
  assert.strictEqual(itemsById.a.x - 3, -(itemsById.c.x + 13), 'left edge mirrors the right edge');
}
{
  // The dummy pattern is ANCHORED at the start of the id. A real node whose id merely *contains* the prefix
  // must still be placed, so the anchor is load-bearing: drop it and this node is skipped as a dummy and both
  // its neighbours move. Note the id is checked for being placed at all as well as where, because "skipped"
  // leaves x at its initial 0 and 0 is a plausible coordinate here.
  const lookalike = `x${DUMMY_ID_PREFIX}1`;
  const itemsById = asymItems(['a', 'b']);
  itemsById[lookalike] = { id: lookalike, x: 0, y: 0, extentsAlongLevel: { before: 5, after: 13 } };

  spaceLevelsEqually(asymLevels([['a', lookalike, 'b']]), itemsById, 4);
  assert.deepStrictEqual(
    positionsOf(itemsById, ['a', lookalike, 'b']),
    { a: -21.5, [lookalike]: -1.5, b: 22.5 },
    'a prefix in the middle of an id is not a dummy marker',
  );
}
{
  // JUSTIFIED spacing, exact coordinates, with the WIDEST level FIRST.
  //
  // Two separate hazards are covered by that ordering. `targetWidth = Math.max(target, minimumWidth)` is
  // indistinguishable from `targetWidth = minimumWidth` whenever the widest level is scanned last, and the
  // target's `gap * (count - 1)` term can be nudged either way without changing a purely relative assertion.
  //
  // Traced: level 0 nodes total 36 wide with 2 internal gaps, so the target is 36 + 8 = 44; level 1 totals 23
  // with 1 gap, so 27. The target is 44, level 0 spreads (44-36)/2 = 4 per gap and level 1 spreads
  // (44-23)/1 = 21 into its single gap.
  const itemsById = asymItems(['a', 'b', 'c', 'd', 'e']);
  spaceLevelsJustified(asymLevels([['c', 'd', 'e'], ['a', 'b']]), itemsById, 4);
  assert.deepStrictEqual(
    positionsOf(itemsById, ['c', 'd', 'e', 'a', 'b']),
    { c: 5, d: 31, e: 38, a: 3, b: 42 },
  );
  // And the two levels really do span one width, measured edge to edge: 0..44 both.
  assert.strictEqual(itemsById.c.x - 5, 0);
  assert.strictEqual(itemsById.e.x + 6, 44);
  assert.strictEqual(itemsById.a.x - 3, 0);
  assert.strictEqual(itemsById.b.x + 2, 44);
}
{
  // A dummy on a level contributes NOTHING to the justified measurement pass — not to the level's node width
  // and not to its count. Given a dummy three times wider than any real node, dropping the guard would inflate
  // the target and re-space every level; the real nodes must land exactly where they did without it.
  const dummyId = `${DUMMY_ID_PREFIX}7`;
  const itemsById = asymItems(['a', 'b', 'c', 'd', 'e']);
  itemsById[dummyId] = { id: dummyId, x: 0, y: 0, extentsAlongLevel: { before: 30, after: 30 } };

  spaceLevelsJustified(asymLevels([['c', dummyId, 'd', 'e'], ['a', 'b']]), itemsById, 4);
  assert.deepStrictEqual(
    positionsOf(itemsById, ['c', 'd', 'e', 'a', 'b']),
    { c: 5, d: 31, e: 38, a: 3, b: 42 },
    'a 60-wide dummy changes nothing',
  );
  // The dummy itself is never positioned by justified — and it was seeded at 0, so this distinguishes "left
  // alone" from "placed at the origin" only in combination with the real nodes above being unmoved.
  assert.strictEqual(itemsById[dummyId].x, 0);
}
{
  // Grouped pseudo-nodes propagate under BOTH justified branches, which are separate code paths: the
  // multi-node branch distributes inside its cursor walk, the lone-node branch after centring on the target.
  // Members start at 0, and every expected value here is non-zero, so a dropped propagation cannot pass.
  const itemsById = asymItems(['a', 'b', 'c', 'd', 'e', 'solo']);
  itemsById.b.group = { ids: ['n1', 'n2'], positions: [0, 5] };
  itemsById.solo.group = { ids: ['m1', 'm2'], positions: [-5, 9] };
  ['n1', 'n2', 'm1', 'm2'].forEach((id) => { itemsById[id] = { id, x: 0 }; });

  spaceLevelsJustified(asymLevels([['c', 'd', 'e'], ['a', 'b'], ['solo']]), itemsById, 4);

  // `b` sits at 42 on the two-node level, so its members land at 42 and 47.
  assert.deepStrictEqual(positionsOf(itemsById, ['b', 'n1', 'n2']), { b: 42, n1: 42, n2: 47 });
  // `solo` is alone on its level, so it is centred on half the target — 22, not on the origin — and its
  // members follow it there.
  assert.deepStrictEqual(positionsOf(itemsById, ['solo', 'm1', 'm2']), { solo: 22, m1: 17, m2: 31 });
}

{
  // The justified target has a FLOOR AT ZERO, because the running maximum is seeded at 0 rather than at
  // -Infinity. That only becomes observable when every level's minimum width is negative, which needs a gap
  // more negative than the level is wide — reachable here because `spaceLevelsJustified` is a public export
  // (src/index.js) and nothing validates the gap.
  //
  // Pinned because the seed looks like an arbitrary accumulator initialiser and is not: with -Infinity the
  // level below spreads by -30 instead of -23 and the second node lands at -9 rather than -2. The one
  // caller in this codebase derives its gap as 50 + 10 * (5 - clamp(t)), i.e. 0..100, so this path is
  // API-only — which is exactly why nothing else would catch a change to it.
  const itemsById = asymItems(['a', 'b']);
  spaceLevelsJustified(asymLevels([['a', 'b']]), itemsById, -30);
  assert.deepStrictEqual(positionsOf(itemsById, ['a', 'b']), { a: 3, b: -2 });
}

/** Boxes whose half-extents differ per id, and differ from the along-level extents. */
const perIdSizes = () => ({
  box: (id) => {
    const half = { a: 3, b: 4, c: 5, d: 6, e: 7, f: 8 }[id] ?? 2;
    return { x1: -half, y1: -half, x2: half, y2: half };
  },
});

/**
 * Two components with DIFFERENT level shapes — `[[a,b],[c]]` against `[[d],[e,f]]`.
 *
 * Different shapes matter: with both components identically shaped, spacing one component's levels twice is
 * indistinguishable from spacing each once, and a mode swap moves both by the same amount.
 */
const packFixture = () => {
  const itemsById = asymItems(['a', 'b', 'c', 'd', 'e', 'f']);
  const pick = ids => Object.fromEntries(ids.map(id => [id, itemsById[id]]));
  return {
    itemsById,
    components: { 0: { vertices: pick(['a', 'b', 'c']) }, 1: { vertices: pick(['d', 'e', 'f']) } },
    byComponentAndLevel: { 0: asymLevels([['a', 'b'], ['c']]), 1: asymLevels([['d'], ['e', 'f']]) },
  };
};

{
  // COMPONENT PACKING, exact coordinates, and the two modes must DISAGREE.
  //
  // The blocks above only assert that component 1 ends up right of component 0 with at least the gap between
  // them, which every one of these survives: seeding the cursor, never calling the spacer at all, spacing with
  // a zero gap, spacing the wrong component's levels, and selecting the wrong mode. Absolute positions plus a
  // mode contrast close all of them. The first component's left edge landing exactly at 0 is what pins the
  // cursor's seed.
  const equal = packFixture();
  spaceAndPackComponents(
    ['0', '1'], equal.byComponentAndLevel, equal.itemsById, 4, equal.components, 'equal', perIdSizes(),
  );
  assert.deepStrictEqual(
    positionsOf(equal.itemsById, ['a', 'b', 'c', 'd', 'e', 'f']),
    { a: 3, b: 25, c: 9.5, d: 55, e: 40, f: 54 },
  );
  assert.strictEqual(equal.itemsById.a.x - 3, 0, 'the first component starts at the origin');

  const justified = packFixture();
  spaceAndPackComponents(
    ['0', '1'], justified.byComponentAndLevel, justified.itemsById, 4, justified.components,
    'justified', perIdSizes(),
  );
  assert.deepStrictEqual(
    positionsOf(justified.itemsById, ['a', 'b', 'c', 'd', 'e', 'f']),
    { a: 3, b: 25, c: 13.5, d: 51, e: 40, f: 54 },
  );
  // The mode selector is load-bearing in both directions: only `'equal'` selects equal spacing, and anything
  // else — including the name of the other mode — selects justified.
  assert.notStrictEqual(equal.itemsById.c.x, justified.itemsById.c.x, 'the modes are distinguishable');
  const named = packFixture();
  spaceAndPackComponents(
    ['0', '1'], named.byComponentAndLevel, named.itemsById, 4, named.components,
    'justified', perIdSizes(),
  );
  const unknown = packFixture();
  spaceAndPackComponents(
    ['0', '1'], unknown.byComponentAndLevel, unknown.itemsById, 4, unknown.components,
    'anything-else', perIdSizes(),
  );
  assert.deepStrictEqual(
    positionsOf(named.itemsById, ['c', 'd']), positionsOf(unknown.itemsById, ['c', 'd']),
    'an unrecognised mode is justified, exactly as the documented default',
  );
}
{
  // A component with nothing measurable in it is SKIPPED, guard included: `unionBoxList` of no boxes is null,
  // and without the `if (!bounds) return` the next line dereferences it and the whole pack throws. Placing the
  // empty component between two real ones also proves the skip does not disturb the cursor — the surviving
  // components land exactly where they did without it.
  const { itemsById, components, byComponentAndLevel } = packFixture();
  components.hollow = { vertices: {} };
  byComponentAndLevel.hollow = asymLevels([]);

  assert.doesNotThrow(() => spaceAndPackComponents(
    ['0', 'hollow', '1'], byComponentAndLevel, itemsById, 4, components, 'equal', perIdSizes(),
  ));
  assert.deepStrictEqual(
    positionsOf(itemsById, ['a', 'b', 'c', 'd', 'e', 'f']),
    { a: 3, b: 25, c: 9.5, d: 55, e: 40, f: 54 },
    'an unmeasurable component consumes no space',
  );
}
{
  // POSITIONS ARE OVERWRITTEN, NOT ACCUMULATED ONTO.
  //
  // Every fixture above seeds `x` at 0, which makes `item.x = cursor` and `item.x += cursor`
  // indistinguishable — and both spacing modes and the group propagation are all written as plain
  // assignments. That matters in practice because these functions run on items that already carry a
  // position from the previous layout: were the write an accumulation, a second layout of the same graph
  // would drift instead of settling.
  //
  // The expected numbers are deliberately the SAME as the zero-seeded blocks above. That is the assertion:
  // the incoming `x` makes no difference at all.
  const seeded = (ids, startX) => {
    const itemsById = {};
    ids.forEach((id, n) => {
      const [before, after] = ASYM_EXTENTS[id];
      itemsById[id] = { id, x: startX[n], y: 0, extentsAlongLevel: { before, after } };
    });
    return itemsById;
  };

  const equal = seeded(['a', 'b', 'c'], [100, -50, 7]);
  spaceLevelsEqually(asymLevels([['a', 'b', 'c']]), equal, 4);
  assert.deepStrictEqual(
    positionsOf(equal, ['a', 'b', 'c']), { a: -21.5, b: 0.5, c: 11.5 },
    'equal spacing ignores the incoming x',
  );

  // Justified, both branches, with grouped members seeded away from the origin as well. Negative and large
  // starting values on either side, so an accumulation cannot land on the right answer by luck.
  const justified = seeded(['c', 'd', 'e', 'a', 'b', 'solo'], [11, -3, 400, 60, -7, 250]);
  justified.b.group = { ids: ['n1', 'n2'], positions: [0, 5] };
  justified.solo.group = { ids: ['m1', 'm2'], positions: [-5, 9] };
  [['n1', 17], ['n2', -300], ['m1', 44], ['m2', 900]].forEach(([id, x]) => {
    justified[id] = { id, x };
  });
  spaceLevelsJustified(asymLevels([['c', 'd', 'e'], ['a', 'b'], ['solo']]), justified, 4);
  assert.deepStrictEqual(
    positionsOf(justified, ['c', 'd', 'e', 'a', 'b', 'solo', 'n1', 'n2', 'm1', 'm2']),
    { c: 5, d: 31, e: 38, a: 3, b: 42, solo: 22, n1: 42, n2: 47, m1: 17, m2: 31 },
    'justified spacing and group propagation both ignore the incoming x',
  );

  // And `distributeGroupPosition` on its own, which is the one place the accumulation would be invisible
  // even in the two spacing modes if their own writes were correct.
  const host = { id: 'h', x: 12, group: { ids: ['g1', 'g2', 'g3'], positions: [-4, 0, 9] } };
  const members = {
    h: host, g1: { id: 'g1', x: 500 }, g2: { id: 'g2', x: -80 }, g3: { id: 'g3', x: 3 },
  };
  distributeGroupPosition(members, host);
  assert.deepStrictEqual(
    positionsOf(members, ['g1', 'g2', 'g3']), { g1: 8, g2: 12, g3: 21 },
    'a member lands at the pseudo-node x plus its offset, wherever it started',
  );
}

/* ------------------------------------------------------------------ sequentialVertical ---------- */

/** Levelled items carrying the `extentsBetweenLevels` the vertical pass reads. */
const verticalFixture = (perLevel) => {
  const itemsById = {};
  const levels = perLevel.map((extents, level) => {
    const ids = extents.map((extent, at) => {
      const id = `L${level}n${at}`;
      itemsById[id] = { id, extentsBetweenLevels: { before: extent, after: extent } };
      return id;
    });
    return { vertices: ids, edges: [] };
  });
  return { itemsById, byComponentAndLevel: { 0: levels } };
};

{
  // Extents are POOLED across components and taken as a maximum, so a tall node in one component pushes
  // the level lines apart for all of them. Anything less and nodes could overlap the level above.
  const itemsById = {
    a: { id: 'a', extentsBetweenLevels: { before: 4, after: 9 } },
    b: { id: 'b', extentsBetweenLevels: { before: 11, after: 2 } },
  };
  const extents = levelExtents(
    { 0: [{ vertices: ['a'], edges: [] }], 1: [{ vertices: ['b'], edges: [] }] },
    itemsById,
  );
  assert.deepStrictEqual(extents[0], { before: 11, after: 9 }, 'level 0 pooled across both components');
  assert.strictEqual(extents.length, 1, 'both components contribute to the same single level');
}
{
  // The gap is the upper level's reach down, plus the lower level's reach up, plus a clearance that is the
  // GREATER of the base gap and the arrow allowance — a maximum, not a sum, so the base gap acts as a floor.
  const extents = [{ before: 0, after: 5 }, { before: 7, after: 0 }];
  assert.strictEqual(gapBetweenLevels(1, 20, extents, {}), 32, 'base gap is the floor: 5 + 7 + 20');
  assert.strictEqual(gapBetweenLevels(1, 20, extents, { 1: 50 }), 62, 'big arrows widen it: 5 + 7 + 50');
  assert.strictEqual(gapBetweenLevels(1, 20, extents, { 1: 3 }), 32, 'small arrows do not narrow it');
  // The allowance is read at THIS level, not the one above: level 0's entry is irrelevant to the 0-1 gap.
  assert.strictEqual(gapBetweenLevels(1, 20, extents, { 0: 500 }), 32);
  // With no arrows the clearance floors at ZERO before the base gap is compared, so a nonsensical negative
  // base gap cannot pull the gap below the two levels' facing extents.
  assert.strictEqual(gapBetweenLevels(1, -10, extents, {}), 12, '5 + 7 + max(-10, 0)');
}
{
  // Vertical assignment stacks the levels: y is monotone increasing in level and the gaps are derived per
  // level under `auto`.
  const { itemsById, byComponentAndLevel } = verticalFixture([[5], [30], [50]]);
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'auto', 1);

  assert.strictEqual(itemsById.L0n0.y, 0, 'the first level anchors at zero');
  assert.ok(itemsById.L1n0.y > itemsById.L0n0.y, 'levels descend');
  assert.ok(itemsById.L2n0.y > itemsById.L1n0.y);
  assert.strictEqual(gaps.length, 2, 'one gap per adjacent pair');
  assert.notStrictEqual(gaps[0], gaps[1], 'auto keeps the per-level gaps that the extents demanded');

  // No overlap: each gap must clear the two levels' facing extents.
  assert.ok(itemsById.L1n0.y - itemsById.L0n0.y > 5 + 30);
}
{
  // Anything other than `auto` forces every gap to the LARGEST, giving uniform spacing at the cost of
  // wasted space below the shallower levels.
  const { itemsById, byComponentAndLevel } = verticalFixture([[5], [30], [50]]);
  const auto = verticalFixture([[5], [30], [50]]);
  const autoGaps = assignVerticalCoordinates(auto.byComponentAndLevel, auto.itemsById, [], 20, 'auto', 1);
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'uniform', 1);
  assert.strictEqual(gaps[0], gaps[1]);
  // The LARGEST auto gap is the one adopted, not the smallest — uniform spacing must still clear every pair.
  assert.deepStrictEqual(gaps, [Math.max(...autoGaps), Math.max(...autoGaps)]);
  assert.ok(Math.max(...autoGaps) > Math.min(...autoGaps), 'the auto gaps genuinely differed');
  assert.strictEqual(itemsById.L1n0.y - itemsById.L0n0.y, itemsById.L2n0.y - itemsById.L1n0.y);
}
{
  // Each component restarts at y 0. The reset matters for a component SHALLOWER than the deepest one,
  // because its walk consumes a real gap on its last level and so leaves a finite running y behind — the
  // deepest component's walk runs off the end of `gaps` and ends at NaN instead.
  const itemsById = {};
  const level = (ids, extent) => {
    ids.forEach((id) => { itemsById[id] = { id, extentsBetweenLevels: { before: extent, after: extent } }; });
    return { vertices: ids, edges: [] };
  };
  const byComponentAndLevel = {
    // The shallow component is walked FIRST, so a missing reset would displace the deep one.
    short: [level(['s0'], 5), level(['s1'], 5)],
    deep: [level(['d0'], 5), level(['d1'], 5), level(['d2'], 5)],
  };
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'auto', 1);
  assert.strictEqual(gaps.length, 2);
  assert.strictEqual(itemsById.s0.y, 0);
  assert.strictEqual(itemsById.d0.y, 0, 'the deep component starts at zero, not after the short one');
  assert.strictEqual(itemsById.d1.y, gaps[0]);
  assert.strictEqual(itemsById.d2.y, gaps[0] + gaps[1]);
  assert.strictEqual(itemsById.s1.y, gaps[0], 'and the shallow component shares the level lines');
}
{
  // Level vertices go through `visitExpandingGroups`, so a GROUP pseudo-node distributes its level's y to
  // its real members — the pseudo-node itself is never given a y.
  const itemsById = {
    g: { id: 'g', extentsBetweenLevels: { before: 5, after: 5 }, group: { ids: ['m1', 'm2'] } },
    m1: { id: 'm1', extentsBetweenLevels: { before: 0, after: 0 }, offsetFromLevel: 3 },
    m2: { id: 'm2', extentsBetweenLevels: { before: 0, after: 0 }, offsetFromLevel: -4 },
    solo: { id: 'solo', extentsBetweenLevels: { before: 5, after: 5 } },
  };
  const byComponentAndLevel = {
    0: [{ vertices: ['g'], edges: [] }, { vertices: ['solo'], edges: [] }],
  };
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'auto', 1);
  assert.strictEqual(itemsById.m1.y, 3, 'level y 0 plus the member offset');
  assert.strictEqual(itemsById.m2.y, -4);
  assert.strictEqual(itemsById.g.y, undefined, 'the pseudo-node is not placed');
  assert.strictEqual(itemsById.solo.y, gaps[0]);
}
{
  // Arrowhead allowance is TWICE the arrow size, because an arrow needs room at both ends of the gap it
  // crosses, and it is taken per level from the largest arriving arrow.
  const bare = verticalFixture([[5], [5]]);
  const withArrows = verticalFixture([[5], [5]]);
  const plain = assignVerticalCoordinates(bare.byComponentAndLevel, bare.itemsById, [], 20, 'auto', 1);
  const armed = assignVerticalCoordinates(
    withArrows.byComponentAndLevel, withArrows.itemsById,
    [{ level: 1, arrowSize: 100 }], 20, 'auto', 1,
  );
  assert.ok(armed[0] > plain[0], 'big arrows push the levels apart');
  assert.strictEqual(armed[0] - plain[0], 200 - 20, 'exactly 2 * arrowSize, replacing the base gap floor');

  // Per level the LARGEST arriving arrow wins, whichever order the edges arrive in — so a later, smaller
  // arrow cannot overwrite the allowance an earlier, larger one established.
  const bigFirst = verticalFixture([[5], [5]]);
  const smallFirst = verticalFixture([[5], [5]]);
  const descending = assignVerticalCoordinates(
    bigFirst.byComponentAndLevel, bigFirst.itemsById,
    [{ level: 1, arrowSize: 100 }, { level: 1, arrowSize: 1 }], 20, 'auto', 1,
  );
  const ascending = assignVerticalCoordinates(
    smallFirst.byComponentAndLevel, smallFirst.itemsById,
    [{ level: 1, arrowSize: 1 }, { level: 1, arrowSize: 100 }], 20, 'auto', 1,
  );
  assert.deepStrictEqual(descending, armed, 'the big arrow still decides when it comes first');
  assert.deepStrictEqual(ascending, armed, 'and when it comes second');
}
{
  // `scale` multiplies every gap, and the base gap is applied TWICE (GAPS §5) — once as the floor inside
  // `gapBetweenLevels` and again as an additive term. Pinned rather than corrected: it is consistent across
  // every gap, so it reads as a scale choice, and changing it would alter every sequential chart.
  const single = verticalFixture([[0], [0]]);
  const gaps = assignVerticalCoordinates(single.byComponentAndLevel, single.itemsById, [], 20, 'auto', 1);
  assert.strictEqual(gaps[0], 40, 'base gap counted twice: (20 + 20) * 1');

  const scaled = verticalFixture([[0], [0]]);
  const doubled = assignVerticalCoordinates(
    scaled.byComponentAndLevel, scaled.itemsById, [], 20, 'auto', 2,
  );
  assert.strictEqual(doubled[0], 80, 'and then scaled');
}
{
  // `offsetFromLevel` is added per node, which is what lets a group's members sit at different heights
  // within one level line.
  const { itemsById, byComponentAndLevel } = verticalFixture([[5], [5]]);
  itemsById.L1n0.offsetFromLevel = 12;
  assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'auto', 1);
  const { itemsById: flat, byComponentAndLevel: flatLevels } = verticalFixture([[5], [5]]);
  assignVerticalCoordinates(flatLevels, flat, [], 20, 'auto', 1);
  assert.strictEqual(itemsById.L1n0.y - flat.L1n0.y, 12);
}
{
  // Degenerate: a single level has no adjacent pair, so there are no gaps at all — and nothing may throw
  // on the `extents.length - 1` of a one-element array.
  const { itemsById, byComponentAndLevel } = verticalFixture([[5]]);
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'auto', 1);
  assert.deepStrictEqual(gaps, []);
  assert.strictEqual(itemsById.L0n0.y, 0);
}

/* ------------------------------------------------------------------ sequentialAlignment --------- */
{
  // Every component's levels are POOLED onto common level lines — unlike the hierarchy layout, which
  // positions each component separately. So level 0 of every component becomes one level 0.
  const itemsById = { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } };
  const byComponentAndLevel = {
    0: [{ vertices: ['a'], edges: [] }, { vertices: ['b'], edges: [] }],
    1: [{ vertices: ['c'], edges: [] }],
  };
  const pooled = poolLevelsAcrossComponents(['0', '1'], byComponentAndLevel, itemsById);
  assert.deepStrictEqual(pooled[0].vertices, ['a', 'c']);
  assert.deepStrictEqual(pooled[1].vertices, ['b']);
  assert.strictEqual(pooled.length, 2, 'as many levels as the deepest component');
}
{
  // Same-level DETOUR dummies (`duType: 'intra'`) are excluded, along with any edge touching one: they
  // exist to route an edge off its level and back, which is a drawing concern, and aligning to them would
  // drag real endpoints sideways to line up with a node that is not really there.
  //
  // CHAIN dummies are kept — they are genuine intermediate positions, and aligning them is exactly what
  // straightens long edges.
  const intraId = `${DUMMY_ID_PREFIX}intra`;
  const chainId = `${DUMMY_ID_PREFIX}chain`;
  const itemsById = {
    a: { id: 'a' },
    [intraId]: { id: intraId, duType: 'intra' },
    [chainId]: { id: chainId, duType: 'inter' },
  };
  const intraEdge = { id: `${DUMMY_ID_PREFIX}e1`, id1: 'a', id2: intraId };
  const chainEdge = { id: `${DUMMY_ID_PREFIX}e2`, id1: 'a', id2: chainId };
  const realEdge = { id: 'a-a', id1: 'a', id2: 'a' };
  const pooled = poolLevelsAcrossComponents(
    ['0'],
    { 0: [{ vertices: ['a', intraId, chainId], edges: [intraEdge, chainEdge, realEdge] }] },
    itemsById,
  );
  assert.deepStrictEqual(pooled[0].vertices, ['a', chainId]);
  assert.deepStrictEqual(pooled[0].edges, [chainEdge, realEdge]);
}
{
  // Only a BLOCK ROOT carries a shift; every other member of a block inherits its root's position, so
  // shifting them individually would tear the block apart.
  const itemsById = { member: { id: 'member', root: 'root' } };
  assert.strictEqual(shiftedX(itemsById.member, 42, itemsById), 42, 'a non-root is returned untouched');
}
{
  // The shift belongs to the CLASS, found by following the root to its sink, and is the MINIMUM over the
  // recorded separations — each combined with the shift of the class it is measured against, so a chain of
  // dependent classes resolves transitively.
  const itemsById = {
    root: { id: 'root', root: 'root', sink: 'sink' },
    sink: { id: 'sink', shiftData: [{ dist: 30, vert: 'other' }, { dist: 12, vert: 'other' }] },
    other: { id: 'other', shift: 5 },
  };
  assert.strictEqual(shiftedX(itemsById.root, 100, itemsById), 117, 'min(30, 12) + the other class\'s 5');
  // Memoised onto the sink: the first root of a class to ask pays for the walk, the rest read it back.
  assert.strictEqual(itemsById.sink.shift, 17);
  assert.strictEqual(shiftedX(itemsById.root, 0, itemsById), 17, 'read back from the memo');
}
{
  // `Infinity` marks an unresolved or unconstrained shift and is treated as NO shift — not as an enormous
  // one. Both the memoised and the freshly computed paths have to honour that, or a class would fly off.
  const unresolved = {
    root: { id: 'root', root: 'root', sink: 'sink' },
    sink: { id: 'sink', shiftData: [] },
  };
  assert.strictEqual(shiftedX(unresolved.root, 55, unresolved), 55);
  assert.strictEqual(unresolved.sink.shift, Infinity, 'recorded as unresolved for next time');
  assert.strictEqual(shiftedX(unresolved.root, 55, unresolved), 55, 'and the memo path agrees');

  // A separation measured against an unresolved class contributes its own distance only.
  const partial = {
    root: { id: 'root', root: 'root', sink: 'sink' },
    sink: { id: 'sink', shiftData: [{ dist: 8, vert: 'other' }] },
    other: { id: 'other', shift: Infinity },
  };
  assert.strictEqual(shiftedX(partial.root, 0, partial), 8);
}

/* ------------------------------------------------------------------ componentOrdering ----------- */

/** Components indexed by their own key, which is the invariant this module depends on. */
const componentSet = (spec) => {
  const itemsById = {};
  const components = spec.map((ids, index) => {
    const vertices = {};
    ids.forEach(([id, x]) => {
      itemsById[id] = { id, c: index, x, y: 0 };
      vertices[id] = itemsById[id];
    });
    return { c: index, vertices };
  });
  return { components, itemsById };
};

{
  // NO SEEDS: every component is ordered, in storage order, and the packing list holds nothing but the
  // merged block.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 10]], [['c', 20]]]);
  const { orderedComponents, packingComponents } = partitionComponentsForPacking(
    components, itemsById, [],
  );
  assert.deepStrictEqual(orderedComponents, [0, 1, 2]);
  assert.strictEqual(packingComponents.length, 1, 'just the merged pseudo-component');
  assert.deepStrictEqual(Object.keys(packingComponents[0].vertices).sort(), ['a', 'b', 'c']);
  // Its `edges` is deliberately empty: the packer only needs vertices for an outline, and the real edges
  // stay on the individual components.
  assert.deepStrictEqual(packingComponents[0].edges, []);
}
{
  // WITH SEEDS: the seeds' components are ordered in the order the seeds are given, and everything else is
  // handed to the free packer — appended AFTER the merged block, which always comes first.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 10]], [['c', 20]]]);
  const { orderedComponents, packingComponents } = partitionComponentsForPacking(
    components, itemsById, ['c', 'a'],
  );
  assert.deepStrictEqual(orderedComponents, [2, 0], 'seed order, not storage order');
  assert.deepStrictEqual(Object.keys(packingComponents[0].vertices).sort(), ['a', 'c'], 'merged block');
  assert.strictEqual(packingComponents.length, 2);
  assert.strictEqual(packingComponents[1].c, 1, 'the unseeded component packs freely');
}
{
  // FIRST MENTION WINS: a second seed inside an already-claimed component does not move it.
  const { components, itemsById } = componentSet([[['a', 0], ['a2', 1]], [['b', 10]]]);
  const { orderedComponents } = partitionComponentsForPacking(components, itemsById, ['a', 'a2', 'b']);
  assert.deepStrictEqual(orderedComponents, [0, 1]);
}
{
  // When the seeds cover everything the extra scan is skipped, and the packing list is the merged block
  // alone — worth pinning because the `<` guard is an optimisation that also changes the output shape.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 10]]]);
  const { packingComponents } = partitionComponentsForPacking(components, itemsById, ['a', 'b']);
  assert.strictEqual(packingComponents.length, 1);
}
{
  // Degenerate: no components at all still yields the merged block, so the packer always has something to
  // put first.
  const { orderedComponents, packingComponents } = partitionComponentsForPacking([], {}, []);
  assert.deepStrictEqual(orderedComponents, []);
  assert.strictEqual(packingComponents.length, 1);
  assert.deepStrictEqual(packingComponents[0].vertices, {});
}

/** A model/view pair for `orderComponentsByPosition`: identity vertex map, everything mapped. */
const positionalHarness = (unmapped = []) => ({
  model: { state: { vertexMap: { getUniqueInverse: id => id } } },
  view: { vMap: { get: id => (unmapped.includes(id) ? -1 : 0) } },
});

{
  // ORDERING BY POSITION is what makes a re-layout stable: components stay roughly where the user last saw
  // them instead of being reshuffled by storage order. Scored by the mean coordinate along one axis.
  const { components, itemsById } = componentSet([[['a', 100]], [['b', 0]], [['c', 50]]]);
  const { model, view } = positionalHarness();
  const { orderedComponents } = orderComponentsByPosition(
    components, 'x', itemsById, [], model, view,
  );
  assert.deepStrictEqual(orderedComponents, [1, 2, 0], 'left to right by mean x');
}
{
  // The score is a MEAN, so a component with several nodes is placed by their average rather than by any
  // one of them.
  const { components, itemsById } = componentSet([
    [['a', 0], ['a2', 100]],
    [['b', 40]],
  ]);
  const { model, view } = positionalHarness();
  const { orderedComponents } = orderComponentsByPosition(
    components, 'x', itemsById, [], model, view,
  );
  assert.deepStrictEqual(orderedComponents, [1, 0], 'mean 50 sorts after 40');
}
{
  // DUMMIES ARE EXCLUDED from the score: their positions are interpolated artefacts of the chain they
  // belong to, not places the user put anything. Adding a far-away dummy must not move the component.
  const { components, itemsById } = componentSet([[['a', 10]], [['b', 20]]]);
  const dummyId = `${DUMMY_ID_PREFIX}1`;
  itemsById[dummyId] = { id: dummyId, c: 0, x: 10000, y: 0, duType: 'inter' };
  components[0].vertices[dummyId] = itemsById[dummyId];
  const { model, view } = positionalHarness();
  const { orderedComponents } = orderComponentsByPosition(
    components, 'x', itemsById, [], model, view,
  );
  assert.deepStrictEqual(orderedComponents, [0, 1], 'still scored on the real node alone');
}
{
  // A node whose `vMap` lookup is negative is not currently mapped and is left out. With every node in a
  // component unmapped it scores `undefined` and sorts LAST — not first, and not as zero.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 500]]]);
  const { model, view } = positionalHarness(['a']);
  const { orderedComponents } = orderComponentsByPosition(
    components, 'x', itemsById, [], model, view,
  );
  assert.deepStrictEqual(orderedComponents, [1, 0], 'the unscored component goes last');
}
{
  // DETERMINISTIC AND STABLE. Two unscored components keep their incoming relative order, which is why the
  // incoming index is captured before sorting — and repeated runs give byte-identical output.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 1]], [['c', 2]]]);
  const { model, view } = positionalHarness(['a', 'b', 'c']);
  const first = orderComponentsByPosition(components, 'x', itemsById, [], model, view);
  const second = orderComponentsByPosition(components, 'x', itemsById, [], model, view);
  assert.deepStrictEqual(first.orderedComponents, [0, 1, 2], 'incoming order preserved');
  assert.deepStrictEqual(first.orderedComponents, second.orderedComponents, 'and repeatable');
}
{
  // Stability again, this time with ties on a real score: equal means must not reorder.
  const { components, itemsById } = componentSet([[['a', 7]], [['b', 7]], [['c', 7]]]);
  const { model, view } = positionalHarness();
  const { orderedComponents } = orderComponentsByPosition(
    components, 'x', itemsById, [], model, view,
  );
  assert.deepStrictEqual(orderedComponents, [0, 1, 2]);
}
{
  // The axis is a property name, so the same function orders vertically for a sideways flow.
  const { components, itemsById } = componentSet([[['a', 0]], [['b', 0]]]);
  itemsById.a.y = 90;
  itemsById.b.y = 10;
  const { model, view } = positionalHarness();
  assert.deepStrictEqual(
    orderComponentsByPosition(components, 'y', itemsById, [], model, view).orderedComponents,
    [1, 0],
  );
}
{
  // The packing list is passed through from the partition step untouched, so seeding still controls which
  // components pack freely even when the ordered group is re-sorted by position.
  const { components, itemsById } = componentSet([[['a', 100]], [['b', 0]], [['c', 50]]]);
  const { model, view } = positionalHarness();
  const ordered = orderComponentsByPosition(components, 'x', itemsById, ['a', 'c'], model, view);
  assert.deepStrictEqual(ordered.orderedComponents, [2, 0], 'sorted by position within the seeded set');
  assert.strictEqual(ordered.packingComponents.length, 2);
  assert.strictEqual(ordered.packingComponents[1].c, 1);
}

/* ------------------------------------------------------------------ layoutGraphBuilder ---------- */

/** `getGraphEngine` returning fixed connection groups, and recording what it was asked for. */
const stubEngine = (connections, asked = []) => () => ({
  connections: (query) => { asked.push(query); return connections; },
});

{
  // PARALLEL LINKS COLLAPSE to one edge carrying a `links` array: a force layout must not pull two nodes
  // together five times as hard just because five links connect them.
  const nodes = {
    a: { id: 'a', x: 0, y: 0, d: { k: 1 } },
    b: { id: 'b', x: 10, y: 5, d: {} },
  };
  const links = {
    l1: { id: 'l1', id1: 'a', id2: 'b', w: 2, a2: true },
    l2: { id: 'l2', id1: 'b', id2: 'a', off: 3, w: 5 },
  };
  const build = createLayoutGraphBuilder();
  const { vertices, edges } = build(
    nodes, links, stubEngine([['l1', 'l2']]), { fixed: ['b'] }, undefined, undefined,
  );

  // The pinned flag is resolved on the ENDPOINT path too, not just the isolated-node walk.
  assert.strictEqual(vertices.b.fixed, true, 'endpoint vertex reads the fixed lookup');
  assert.strictEqual(vertices.a.fixed, false);

  assert.strictEqual(edges.length, 1, 'one edge for two parallel links');
  assert.strictEqual(edges[0].numLinks, 2);
  assert.strictEqual(edges[0].id, 'a-b', 'canonical id from the sorted pair');
  assert.strictEqual(edges[0].id1, 'a', 'orientation from the group\'s first link');

  // Each member records its direction relative to the aggregate, so arrowheads survive a reversed edge.
  assert.strictEqual(edges[0].links[0].sign, 1);
  assert.strictEqual(edges[0].links[1].sign, -1, 'l2 runs the other way');
  assert.strictEqual(edges[0].links[1].off, 3);
  assert.strictEqual(edges[0].links[0].off, 0, 'a link with no offset records 0, not a nudge');
  assert.deepStrictEqual(
    { a1: edges[0].links[0].a1, a2: edges[0].links[0].a2 }, { a1: false, a2: true },
    'arrowhead flags are not transposed',
  );
  assert.deepStrictEqual({ a1: edges[0].links[1].a1, a2: edges[0].links[1].a2 },
    { a1: false, a2: false });

  // Arrow reach is sized from the WIDEST member (w 5, not w 2 and not the unit floor), since the
  // arrowheads share the edge. Exact value: ARROW_AXIS_RATIO * (1.7 * 5 + 1 * ARROW_SIZES.normal).
  assert.strictEqual(edges[0].arrowSize, ARROW_AXIS_RATIO * arrowLength(5, 1, 1, undefined));
  assert.strictEqual(edges[0].arrowSize, ARROW_AXIS_RATIO * 18.5);

  // `lc` counts AGGREGATED edges, not parallel links: it measures distinct neighbours, which is what the
  // n-body layout uses to give hubs more charge.
  assert.strictEqual(vertices.a.lc, 1);
  assert.strictEqual(vertices.b.lc, 1);
}
{
  // The canonical edge id does not depend on which link was seen first, so the same two nodes always yield
  // the same edge id.
  const nodes = { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 1, y: 1 } };
  const forward = createLayoutGraphBuilder()(
    nodes, { l: { id: 'l', id1: 'a', id2: 'b' } }, stubEngine([['l']]), {}, undefined, undefined,
  );
  const backward = createLayoutGraphBuilder()(
    nodes, { l: { id: 'l', id1: 'b', id2: 'a' } }, stubEngine([['l']]), {}, undefined, undefined,
  );
  assert.strictEqual(forward.edges[0].id, backward.edges[0].id, 'a-b either way round');
  assert.strictEqual(backward.edges[0].id1, 'b', 'though the orientation still follows the link');
}
{
  // A node shared by two connection groups is created ONCE and keeps accumulating `lc`. Recreating the
  // vertex on the second group would silently reset the count the n-body layout charges from, so the
  // fixture is a path deeper than one group.
  const nodes = {
    a: { id: 'a', x: -3, y: 1 },
    b: { id: 'b', x: 4, y: -7 },
    c: { id: 'c', x: 11, y: 2 },
  };
  const links = {
    ab: { id: 'ab', id1: 'a', id2: 'b' },
    bc: { id: 'bc', id1: 'b', id2: 'c' },
  };
  const { vertices, edges } = createLayoutGraphBuilder()(
    nodes, links, stubEngine([['ab'], ['bc']]), { fixed: ['b'] }, undefined, undefined,
  );
  assert.deepStrictEqual(edges.map((e) => e.id), ['a-b', 'b-c'], 'both groups emit, in order');
  assert.strictEqual(vertices.b.lc, 2, 'the shared endpoint counts both aggregated edges');
  assert.strictEqual(vertices.a.lc, 1);
  assert.strictEqual(vertices.c.lc, 1);
  // The shared vertex still holds its original model position and pin, not a fresh copy.
  assert.deepStrictEqual(
    { x: vertices.b.x, y: vertices.b.y, fixed: vertices.b.fixed },
    { x: 4, y: -7, fixed: true },
  );
}
{
  // A layout vertex is deliberately NARROW: position, pinned flag, the caller's data, and a link count.
  // Styling is not copied because the layout has no use for it.
  const nodes = { a: { id: 'a', x: 4, y: 5, d: { own: true }, c: 'red', b: 2 } };
  const { vertices } = createLayoutGraphBuilder()(
    nodes, {}, stubEngine([]), { fixed: ['a'] }, undefined, undefined,
  );
  assert.deepStrictEqual(vertices.a, { id: 'a', x: 4, y: 5, fixed: true, d: { own: true }, lc: 0 });
}
{
  // Hidden nodes never participate, and combo children only when the combo mode says so. `undefined` and
  // `'toplevel'` both exclude them, so a collapsed combo is laid out as one body.
  const nodes = {
    plain: { id: 'plain', x: 0, y: 0 },
    hidden: { id: 'hidden', x: 0, y: 0, hi: true },
    child: { id: 'child', x: 0, y: 0, parentId: 'combo' },
  };
  const asked = [];
  const topLevel = createLayoutGraphBuilder()(
    nodes, {}, stubEngine([], asked), {}, 'toplevel', undefined,
  );
  assert.deepStrictEqual(Object.keys(topLevel.vertices), ['plain']);
  assert.deepStrictEqual(asked[0], { all: false, combos: 'toplevel', aggregateLinks: undefined });

  const askedUndefined = [];
  const undefinedMode = createLayoutGraphBuilder()(
    nodes, {}, stubEngine([], askedUndefined), {}, undefined, true,
  );
  assert.deepStrictEqual(Object.keys(undefinedMode.vertices), ['plain']);
  // `combos` and `aggregateLinks` are both forwarded verbatim to the engine query.
  assert.deepStrictEqual(askedUndefined, [{ all: false, combos: undefined, aggregateLinks: true }]);

  const withChildren = createLayoutGraphBuilder()(nodes, {}, stubEngine([]), {}, 'all', undefined);
  assert.deepStrictEqual(Object.keys(withChildren.vertices).sort(), ['child', 'plain']);
}
{
  // Link endpoints are admitted REGARDLESS of the combo filter — a link's ends must exist for the edge to
  // mean anything, even if the walk would otherwise have excluded them.
  const nodes = {
    child: { id: 'child', x: 0, y: 0, parentId: 'combo' },
    other: { id: 'other', x: 1, y: 1, parentId: 'combo' },
  };
  const { vertices } = createLayoutGraphBuilder()(
    nodes, { l: { id: 'l', id1: 'child', id2: 'other' } }, stubEngine([['l']]), {}, 'toplevel', undefined,
  );
  assert.deepStrictEqual(Object.keys(vertices).sort(), ['child', 'other']);
}
{
  // Both endpoint failures THROW rather than skipping the link: either means the caller handed over an
  // inconsistent model, and silently dropping the link would leave the layout subtly wrong with no clue why.
  const build = createLayoutGraphBuilder();
  assert.throws(
    () => build({ a: { id: 'a', x: 0, y: 0 } }, { l: { id: 'l', id1: 'a', id2: 'ghost' } },
      stubEngine([['l']]), {}, undefined, undefined),
    /link has end which is not in nodes list/,
  );
  assert.throws(
    () => build(
      { a: { id: 'a', x: 0, y: 0 }, h: { id: 'h', x: 0, y: 0, hi: true } },
      { l: { id: 'l', id1: 'a', id2: 'h' } }, stubEngine([['l']]), {}, undefined, undefined,
    ),
    /link has end which is hidden/,
  );
}
{
  // Overrides force a position, and are applied only on the isolated-node walk — so a node pulled in as a
  // link endpoint keeps the model's position. That asymmetry is in the module and is easy to "tidy" away.
  const nodes = {
    a: { id: 'a', x: 0, y: 0 },
    b: { id: 'b', x: 0, y: 0 },
    lonely: { id: 'lonely', x: 0, y: 0 },
  };
  const { vertices } = createLayoutGraphBuilder()(
    nodes, { l: { id: 'l', id1: 'a', id2: 'b' } }, stubEngine([['l']]),
    { overrides: { a: { x: 99, y: 99 }, lonely: { x: 7, y: 8 } } }, undefined, undefined,
  );
  assert.deepStrictEqual({ x: vertices.lonely.x, y: vertices.lonely.y }, { x: 7, y: 8 });
  assert.deepStrictEqual({ x: vertices.a.x, y: vertices.a.y }, { x: 99, y: 99 },
    'an endpoint already present is still overridden on the second walk');
}
{
  // Degenerate: no nodes and no connections gives an empty graph rather than throwing, and a missing
  // `overrides` is defaulted to `{}` so the walk can index it unguarded.
  const { vertices, edges } = createLayoutGraphBuilder()(
    {}, {}, stubEngine([]), {}, undefined, undefined,
  );
  assert.deepStrictEqual(vertices, {});
  assert.deepStrictEqual(edges, []);
}
{
  // Arrow reach FLOORS the width at unit scale: a sub-unit link width is sized as if it were 1, so a
  // hairline link still gets enough clearance for a drawable head.
  const { edges } = createLayoutGraphBuilder()(
    { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 1, y: 2 } },
    { l: { id: 'l', id1: 'a', id2: 'b', w: 0.25 } }, stubEngine([['l']]), {}, undefined, undefined,
  );
  assert.strictEqual(edges[0].arrowSize, ARROW_AXIS_RATIO * arrowLength(1, 1, 1, undefined));
  // A named size is threaded through from `options.arrowSize`.
  const large = createLayoutGraphBuilder()(
    { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 1, y: 2 } },
    { l: { id: 'l', id1: 'a', id2: 'b', w: 3 } }, stubEngine([['l']]),
    { arrowSize: 'large' }, undefined, undefined,
  );
  assert.strictEqual(large.edges[0].arrowSize, ARROW_AXIS_RATIO * arrowLength(3, 1, 1, 'large'));
}

/* ------------------------------------------------------------------ structuralLayout ------------ */
{
  // Two nodes are structurally equivalent when they connect to exactly the same neighbours, and the key is
  // the sorted neighbour list. Sorting is what makes the key independent of edge-walk order.
  const groups = groupByIdenticalNeighbourhood({ n1: ['b', 'a'], n2: ['a', 'b'], n3: ['a'] });
  assert.deepStrictEqual(groups.rev.ab, ['n1', 'n2'], 'same neighbourhood, one class');
  assert.deepStrictEqual(groups.rev.a, ['n3']);
  assert.strictEqual(groups.ids.n1, 'ab');
  assert.strictEqual(groups.index.n1[0], 'a', 'the adjacency list is sorted IN PLACE');
}
{
  // PRESERVED DEVIATION (GAPS §5): the key concatenation has NO SEPARATOR, so distinct neighbourhoods can
  // collide — ['a','bc'] and ['ab','c'] both key as 'abc' and would be treated as equivalent when they are
  // not. Pinned as found: inserting a separator would change which nodes group together, and so the drawing,
  // on exactly the inputs where the current behaviour is wrong.
  const groups = groupByIdenticalNeighbourhood({ n1: ['a', 'bc'], n2: ['ab', 'c'] });
  assert.deepStrictEqual(groups.rev.abc, ['n1', 'n2'], 'the documented collision');
}
{
  // A hub with two identical leaves collapses to two classes, each pseudo-node at its members' CENTROID so
  // the collapsed layout starts roughly where the real nodes already are.
  const itemsById = {
    h: { id: 'h', x: 0, y: 0, r: 5, lc: 2, fixed: false, d: {} },
    l1: { id: 'l1', x: 10, y: 0, r: 5, lc: 1, fixed: false, d: {} },
    l2: { id: 'l2', x: 20, y: 0, r: 5, lc: 1, fixed: true, d: {} },
    iso: { id: 'iso', x: 99, y: 99, r: 5, lc: 0, fixed: true, d: {} },
  };
  const groups = groupByIdenticalNeighbourhood({ h: ['l1', 'l2'], l1: ['h'], l2: ['h'] });
  const { structure, sizer } = buildStructuralGraph(groups, itemsById, uniformSizes(), 5);

  // Class 'h' is the leaves (both neighbour h); class 'l1l2' is the hub.
  assert.deepStrictEqual(Object.keys(structure.vertices).sort(), ['h', 'iso', 'l1l2']);
  assert.strictEqual(structure.vertices.h.x, 15, 'centroid of the two leaves at x 10 and 20');
  assert.strictEqual(structure.vertices.l1l2.x, 0, 'the hub class sits on the hub');

  // ONE edge per pair, emitted only when `key < otherKey`, and derived from the first member alone — valid
  // because every member of a class has the same neighbours by construction.
  assert.strictEqual(structure.edges.length, 1);
  assert.deepStrictEqual(structure.edges[0], { id1: 'h', id2: 'l1l2' });
  assert.strictEqual(structure.vertices.h.lc, 1, 'degree counted from the collapsed edges');

  // PRESERVED DEVIATION: class pseudo-nodes are `fixed: false` unconditionally, so a pinned node with any
  // edge is collapsed into an unpinned class and moves anyway. Consistent with `structural` being absent
  // from LAYOUTS_WITH_FIXED, so the chart strips the option before the layout sees it.
  assert.strictEqual(structure.vertices.h.fixed, false, 'even though l2 was pinned');
  // Only edgeless nodes keep their own pin.
  assert.strictEqual(structure.vertices.iso.fixed, true);

  // The within-class arrangement is decided here, once: `jit.positions` holds the member offsets that the
  // expansion step adds back.
  assert.deepStrictEqual(Object.keys(structure.vertices.h.jit.positions).sort(), ['l1', 'l2']);
  assert.ok(structure.vertices.h.r > 0, 'radius measured from the packed members');

  // The sizer reports a class's packed bounds and falls through to the real sizer for anything else.
  assert.ok(sizer('h', 2));
  assert.deepStrictEqual(sizer('not-a-class', 2), { x1: -5, y1: -5, x2: 5, y2: 5 });
  // Both ends of the collapsed edge are counted, not just one.
  assert.deepStrictEqual(
    [structure.vertices.h.lc, structure.vertices.l1l2.lc, structure.vertices.iso.lc], [1, 1, 0],
  );

  // Every field of the EDGELESS vertex, since a table entry is only as pinned as its least-asserted field:
  // its own position, its own pin, a radius measured at detail level 1 (5 here, where level 2 would give 8),
  // and a zero jit offset.
  assert.deepStrictEqual(structure.vertices.iso, {
    id: 'iso',
    x: 99,
    y: 99,
    lc: 0,
    fixed: true,
    r: 5,
    jit: { radius: 5, position: { x: 0, y: 0 } },
  });

  // The class's radius and packed bounds are MEASURED, not nominal: half the width of the concentric
  // packing, and bounds taller than wide because the two leaves stack.
  assert.strictEqual(structure.vertices.h.r, 16);
  assert.strictEqual(structure.vertices.l1l2.r, 5, 'a one-member class is just that member');
  assert.deepStrictEqual(sizer('h', 2), {
    x1: -5, y1: -15.718518518518518, x2: 5, y2: 15.718518518518518,
  }, 'the class bounds take precedence over the real sizer, which would give a 10x10 square');
  assert.notDeepStrictEqual(sizer('h', 2), uniformSizes().box());

  // The member offsets themselves, which the expansion adds back: symmetric about the class centre.
  assert.deepStrictEqual(
    [structure.vertices.h.jit.positions.l1.y, structure.vertices.h.jit.positions.l2.y],
    [-10.718518518518518, 10.718518518518518],
  );
  assert.deepStrictEqual(
    [structure.vertices.h.jit.positions.l1.x, structure.vertices.h.jit.positions.l2.x], [0, 0],
  );
}
{
  // Asymmetric on both axes and with an odd member count, so a centroid that averages the wrong coordinate,
  // or divides by the wrong count, cannot land on the right answer by symmetry.
  const itemsById = {
    h: { id: 'h', x: -7, y: 3, r: 5, lc: 3, fixed: false, d: {} },
    l1: { id: 'l1', x: 10, y: -4, r: 5, lc: 1, fixed: false, d: {} },
    l2: { id: 'l2', x: 22, y: 9, r: 5, lc: 1, fixed: true, d: {} },
    l3: { id: 'l3', x: 40, y: -13, r: 5, lc: 1, fixed: false, d: {} },
  };
  const adjacency = () => ({ h: ['l1', 'l2', 'l3'], l1: ['h'], l2: ['h'], l3: ['h'] });
  const built = (tightness) => buildStructuralGraph(
    groupByIdenticalNeighbourhood(adjacency()), itemsById, uniformSizes(), tightness,
  );
  const { structure, sizer } = built(3);

  assert.deepStrictEqual(Object.keys(structure.vertices), ['l1l2l3', 'h']);
  assert.deepStrictEqual(
    { x: structure.vertices.h.x, y: structure.vertices.h.y },
    { x: 24, y: -2.6666666666666665 },
    'the mean of (10,-4), (22,9) and (40,-13)',
  );
  assert.deepStrictEqual(
    { x: structure.vertices.l1l2l3.x, y: structure.vertices.l1l2l3.y }, { x: -7, y: 3 },
  );
  assert.deepStrictEqual(structure.edges, [{ id1: 'h', id2: 'l1l2l3' }], 'one edge, `h` first');

  // TIGHTNESS reaches the concentric packing, so it changes both the class radius and its bounds. Three
  // values, because the default and an explicit value must be distinguishable.
  assert.strictEqual(structure.vertices.h.r, 34, 'loose: tightness 3');
  assert.strictEqual(built(7).structure.vertices.h.r, 16, 'tight: tightness 7');
  assert.strictEqual(built(undefined).structure.vertices.h.r, 18, 'and the packer\'s own default');
  assert.deepStrictEqual(sizer('h', 2), {
    x1: -24.957595687002296,
    y1: -32.262582706903885,
    x2: 32.262582706903885,
    y2: 24.957595687002303,
  });
}
{
  // A class's connections are derived from its FIRST member. Normally every member has the same neighbours,
  // so which one is read cannot matter — except under the documented no-separator collision, where two
  // genuinely different neighbourhoods share a key. Then the first member decides, and the other's
  // neighbours are simply lost.
  const itemsById = {
    n1: { id: 'n1', x: 0, y: 0, r: 5, lc: 1, fixed: false, d: {} },
    n2: { id: 'n2', x: 4, y: 6, r: 5, lc: 1, fixed: false, d: {} },
    a: { id: 'a', x: -8, y: 1, r: 5, lc: 1, fixed: false, d: {} },
    bc: { id: 'bc', x: 30, y: -5, r: 5, lc: 1, fixed: false, d: {} },
    ab: { id: 'ab', x: 12, y: 20, r: 5, lc: 1, fixed: false, d: {} },
    c: { id: 'c', x: -20, y: -20, r: 5, lc: 1, fixed: false, d: {} },
  };
  const groups = groupByIdenticalNeighbourhood({
    n1: ['a', 'bc'],
    n2: ['ab', 'c'],
    a: ['n1'], bc: ['n1'], ab: ['n2'], c: ['n2'],
  });
  assert.deepStrictEqual(groups.rev.abc, ['n1', 'n2'], 'the collision puts them in one class');
  const { structure } = buildStructuralGraph(groups, itemsById, uniformSizes(), 5);
  // `n1` is first, so the class connects to `a` and `bc`'s classes and NOT to `ab` and `c`'s.
  assert.deepStrictEqual(structure.edges.map(edge => `${edge.id1}>${edge.id2}`).sort(), ['abc>n1'],
    'only the first member\'s neighbourhood is represented, and only `key < otherKey` is emitted');
}
{
  // The one-edge-per-pair guard is a STRICT comparison, so a class that is its own neighbour — which a
  // self-loop produces — emits no edge rather than an edge to itself.
  const itemsById = { a: { id: 'a', x: 3, y: 7, r: 5, lc: 1, fixed: false, d: {} } };
  const groups = groupByIdenticalNeighbourhood({ a: ['a'] });
  assert.strictEqual(groups.ids.a, 'a', 'its own neighbour, so its class key is its own id');
  const { structure } = buildStructuralGraph(groups, itemsById, uniformSizes(), 5);
  assert.deepStrictEqual(structure.edges, [], 'no self edge');
  assert.strictEqual(structure.vertices.a.lc, 0);
}
{
  // An edgeless node whose radius cannot be measured falls back to the base style radius rather than
  // carrying `undefined` into the layout.
  const itemsById = { lone: { id: 'lone', x: 5, y: 6, r: 5, lc: 0, fixed: false, d: {} } };
  const unmeasurable = { ...uniformSizes(), circle: () => null };
  const { structure } = buildStructuralGraph(
    groupByIdenticalNeighbourhood({}), itemsById, unmeasurable, 5,
  );
  assert.strictEqual(structure.vertices.lone.r, STYLE.baseRadius);
  assert.strictEqual(structure.vertices.lone.jit.radius, STYLE.baseRadius);
  // A zero radius is falsy too, so it takes the same fallback.
  const zero = buildStructuralGraph(
    groupByIdenticalNeighbourhood({}), itemsById,
    { ...uniformSizes(), circle: () => ({ x: 0, y: 0, r: 0 }) }, 5,
  );
  assert.strictEqual(zero.structure.vertices.lone.r, STYLE.baseRadius);
}
{
  // HARD FAILURE, PRESERVED (GAPS §5). Collapsed edges are pushed with no `id`, so downstream every one of
  // them keys as '[object Object]' and the SECOND inter-class edge collides with the first. The structural
  // layout therefore only works on graphs collapsing to at most one inter-class edge — a hub with leaves.
  // A four-node path collapses to four classes and three edges, and throws.
  const path = { vertices: {}, edges: [] };
  ['a', 'b', 'c', 'd'].forEach((id, at) => {
    path.vertices[id] = { id, x: at * 10, y: 0, r: 5, lc: 2, fixed: false, d: {} };
  });
  path.edges = [
    { id: 'a-b', id1: 'a', id2: 'b' },
    { id: 'b-c', id1: 'b', id2: 'c' },
    { id: 'c-d', id1: 'c', id2: 'd' },
  ];
  const buses = recordingBuses();
  assert.throws(
    () => layoutStructural(
      buses.events, buses.legacyEvents, path, uniformSizes(), { tightness: 5 },
      { setSeed: () => {}, next: () => 0.5 }, () => {}, onDone => onDone(),
    ),
    /Value must be unique/,
    'pinned as a known defect; the fix would be to give each pushed edge an id such as `${key}-${otherKey}`',
  );
}
{
  // PRESERVED DEVIATION (GAPS §5): the unfixed branch MUTATES the original item and returns it, so the
  // output map aliases the input rather than describing a separate result. Callers comparing before and
  // after will find both already changed.
  const itemsById = { a: { id: 'a', x: 1, y: 2 }, b: { id: 'b', x: 3, y: 4 } };
  const out = {};
  placeUnlessFixed(out, 'a', itemsById, false, 50, 60);
  assert.strictEqual(out.a, itemsById.a, 'the same object, not a copy');
  assert.deepStrictEqual({ x: itemsById.a.x, y: itemsById.a.y }, { x: 50, y: 60 });

  // A fixed node is recorded unchanged, which is the only way to be pinned once the class has moved.
  placeUnlessFixed(out, 'b', itemsById, true, 50, 60);
  assert.deepStrictEqual({ x: out.b.x, y: out.b.y }, { x: 3, y: 4 });
}
{
  // END TO END on the shape the layout actually supports. CORRUPTION FIXED (GAPS §2): as found the packing
  // runner call was `random(...)`, so the structural layout threw the moment the inner organic run
  // completed and could never return a result. Here the runner must be invoked exactly once, after the
  // members have been fanned back out.
  const graph = {
    vertices: {
      h: { id: 'h', x: 0, y: 0, r: 5, lc: 2, fixed: false, d: {} },
      l1: { id: 'l1', x: 10, y: 0, r: 5, lc: 1, fixed: false, d: {} },
      l2: { id: 'l2', x: 20, y: 0, r: 5, lc: 1, fixed: false, d: {} },
      pinned: { id: 'pinned', x: 99, y: 99, r: 5, lc: 0, fixed: true, d: {} },
    },
    edges: [{ id: 'h-l1', id1: 'h', id2: 'l1' }, { id: 'h-l2', id1: 'h', id2: 'l2' }],
  };
  const buses = recordingBuses();
  let result;
  let packed = 0;
  layoutStructural(
    buses.events, buses.legacyEvents, graph, uniformSizes(), { tightness: 5 },
    { setSeed: () => {}, next: () => 0.5 },
    (vertices) => { result = vertices; },
    (onDone) => { packed += 1; onDone(); },
  );

  assert.strictEqual(packed, 1, 'the packing runner is called once');
  assert.deepStrictEqual(Object.keys(result).sort(), ['h', 'l1', 'l2', 'pinned']);
  if (process.env.LI10_DUMP) {
    console.log('e2e', JSON.stringify(Object.fromEntries(
      Object.entries(result).map(([id, item]) => [id, [item.x, item.y]]),
    )));
  }
  // EXACT placements. A `Number.isFinite` check here passes for a layout that moved nothing at all, since an
  // unmoved coordinate is still finite — which is the one thing this must not accept.
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(result).map(([id, item]) => [id, [item.x, item.y]])),
    {
      l1: [-30.983333333333334, -10.718518518518515],
      l2: [-30.983333333333334, 10.718518518518522],
      h: [30.983333333333334, -7.588727998716433e-15],
      pinned: [99, 99],
    },
    'the two classes separated along x; the leaves fanned out on y around their class position',
  );
  // The leaves sit at their class position plus the within-class offsets decided when the class was packed —
  // the same offsets `jit.positions` holds, added rather than subtracted, and on the matching axes.
  assert.ok(Math.abs((result.l2.y - result.l1.y) - 2 * 10.718518518518518) < 1e-9);
  assert.strictEqual(result.l1.x, result.l2.x, 'the packing offset is on y only for two members');
  // An edgeless PINNED node keeps its pin, because only edgeless nodes reach the layout with `fixed` intact.
  assert.deepStrictEqual({ x: result.pinned.x, y: result.pinned.y }, { x: 99, y: 99 });
}
{
  // A PINNED member of a class moves anyway: the class's own `fixed` is what the expansion honours, and a
  // class pseudo-node is built `fixed: false` unconditionally. Here the class's FIRST member is the pinned
  // one, so reading the member's pin instead of the class's would freeze the whole class.
  const graph = {
    vertices: {
      h: { id: 'h', x: 0, y: 0, r: 5, lc: 2, fixed: false, d: {} },
      l1: { id: 'l1', x: 10, y: 0, r: 5, lc: 1, fixed: true, d: {} },
      l2: { id: 'l2', x: 20, y: 0, r: 5, lc: 1, fixed: false, d: {} },
    },
    edges: [{ id: 'h-l1', id1: 'h', id2: 'l1' }, { id: 'h-l2', id1: 'h', id2: 'l2' }],
  };
  const buses = recordingBuses();
  let result;
  layoutStructural(
    buses.events, buses.legacyEvents, graph, uniformSizes(), { tightness: 5 },
    { setSeed: () => {}, next: () => 0.5 },
    (vertices) => { result = vertices; }, onDone => onDone(),
  );
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(result).map(([id, item]) => [id, [item.x, item.y]])),
    {
      l1: [-30.983333333333334, -10.718518518518515],
      l2: [-30.983333333333334, 10.718518518518522],
      h: [30.983333333333334, -7.588727998716433e-15],
    },
    'the pinned leaf moved with its class, exactly as the unpinned one did',
  );
}
{
  // An edgeless node's pin comes from the GRAPH's item, not from the collapsed vertex — which for an
  // edgeless node happens to be the same value, so the two are pinned apart by giving the collapsed vertex a
  // different one. Reached by handing the expansion a vertex whose `fixed` disagrees with the model's.
  const graph = {
    vertices: {
      lone: { id: 'lone', x: 41, y: -13, r: 5, lc: 0, fixed: true, d: {} },
      other: { id: 'other', x: -6, y: 8, r: 5, lc: 0, fixed: false, d: {} },
    },
    edges: [],
  };
  const buses = recordingBuses();
  let result;
  layoutStructural(
    buses.events, buses.legacyEvents, graph, uniformSizes(), { tightness: 5 },
    { setSeed: () => {}, next: () => 0.5 },
    (vertices) => { result = vertices; }, onDone => onDone(),
  );
  // `lone` is pinned so it keeps its own coordinates; `other` is not, so the layout moved it.
  assert.deepStrictEqual({ x: result.lone.x, y: result.lone.y }, { x: 41, y: -13 });
  assert.notDeepStrictEqual({ x: result.other.x, y: result.other.y }, { x: -6, y: 8 });
}
{
  // TIGHTNESS reaches the inner run through the collapsed graph's packed sizes, so the whole drawing moves
  // with it. Exact placements at tightness 3, which differ from the tightness-5 default.
  const threeLeaves = () => ({
    vertices: {
      h: { id: 'h', x: -7, y: 3, r: 5, lc: 3, fixed: false, d: {} },
      l1: { id: 'l1', x: 10, y: -4, r: 5, lc: 1, fixed: false, d: {} },
      l2: { id: 'l2', x: 22, y: 9, r: 5, lc: 1, fixed: false, d: {} },
      l3: { id: 'l3', x: 40, y: -13, r: 5, lc: 1, fixed: false, d: {} },
    },
    edges: [
      { id: 'h-l1', id1: 'h', id2: 'l1' },
      { id: 'h-l2', id1: 'h', id2: 'l2' },
      { id: 'h-l3', id1: 'h', id2: 'l3' },
    ],
  });
  const run = (options) => {
    const graph = threeLeaves();
    const buses = recordingBuses();
    let result;
    layoutStructural(
      buses.events, buses.legacyEvents, graph, uniformSizes(), options,
      { setSeed: () => {}, next: () => 0.5 },
      (vertices) => { result = vertices; }, onDone => onDone(),
    );
    return {
      placement: Object.fromEntries(
        Object.entries(result).map(([id, item]) => [id, [item.x, item.y]]),
      ),
      progress: buses.fired.filter(([topic]) => topic === 'progress').map(([, p]) => p.progress),
    };
  };

  const loose = run({ tightness: 3 });
  assert.deepStrictEqual(loose.placement, {
    l1: [-62.834073214167226, -27.26258270690388],
    l2: [-28.26650348736175, 7.304987019901594],
    l3: [-75.48668188126794, 19.95759568700231],
    h: [55.52908619426564, -1.3600703533476978e-14],
  }, 'tightness 3 spreads the classes and their members further apart');

  const neutral = run({ tightness: 5 });
  assert.notDeepStrictEqual(neutral.placement, loose.placement, 'tightness 5 is a different drawing');
  assert.deepStrictEqual(run({}).placement, neutral.placement,
    'and an absent tightness is the neutral one, so the option is genuinely read');

  // `tidy` is forced OFF for the inner run — the caller packs, not the inner one. Asking for it changes
  // nothing, and neither does the override: inside `runOrganicComponents` the option reaches only the
  // progress range, and this driver passes no progress callback, so no event is emitted either way.
  assert.deepStrictEqual(run({ tightness: 5, tidy: true }).placement, neutral.placement);
  assert.deepStrictEqual(neutral.progress, [], 'the structural driver reports no inner progress at all');
}
{
  // Degenerate: no edges at all. Every node is edgeless, so nothing collapses and each carries through as
  // itself — the adjacency map is empty and `groups.ids` claims nothing.
  const graph = {
    vertices: {
      a: { id: 'a', x: 1, y: 2, r: 5, lc: 0, fixed: false, d: {} },
      b: { id: 'b', x: 3, y: 4, r: 5, lc: 0, fixed: false, d: {} },
    },
    edges: [],
  };
  const buses = recordingBuses();
  let result;
  layoutStructural(
    buses.events, buses.legacyEvents, graph, uniformSizes(), {},
    { setSeed: () => {}, next: () => 0.5 },
    (vertices) => { result = vertices; }, onDone => onDone(),
  );
  assert.deepStrictEqual(Object.keys(result).sort(), ['a', 'b']);

  // And an empty graph: the structural layout must survive having nothing to collapse.
  let emptyResult;
  layoutStructural(
    buses.events, buses.legacyEvents, { vertices: {}, edges: [] }, uniformSizes(), {},
    { setSeed: () => {}, next: () => 0.5 },
    (vertices) => { emptyResult = vertices; }, onDone => onDone(),
  );
  assert.deepStrictEqual(emptyResult, {});
}

/* ------------------------------------------------------------------ sequentialLayout ------------ */

/** Runs `layoutSequential` with a real factory and packing stubbed to a pass-through. */
const runSequential = (options, graph = treeGraph(), sizes = uniformSizes()) => {
  const factory = createLayoutFactory(graph, sizes, emptyAdaptiveState());
  const request = { klOpts: options, pinTo: {} };
  // The dispatcher creates the packing runner BEFORE the driver runs, because that is what populates
  // `request.libgOpts` — which the `expanding` branch writes to unguarded. Reproduced here for the same
  // reason: reorder these two and the driver throws.
  factory.pack(request);

  let result;
  let offsets;
  let packed = 0;
  layoutSequential(
    graph, sizes, () => bfsModel(graph), options,
    (vertices, linkOffsets) => { result = vertices; offsets = linkOffsets; },
    factory, request, (onDone) => { packed += 1; onDone(); },
  );
  return { result, offsets, packed, request, graph, factory };
};

/** `{id: [x, y]}` for a laid-out result, so a whole placement can be asserted at once. */
const placementOf = (result) => Object.fromEntries(
  Object.entries(result).map(([id, item]) => [id, [item.x, item.y]]),
);

/**
 * Deeper than the algorithm, deliberately. `treeGraph` is three levels with no same-level edge, no long
 * edge and no twins, so it exercises none of the dummy, detour or twin-merging phases the driver wires up.
 * This one has, in one graph:
 *
 *   - a SAME-LEVEL edge (`a-b`), which the dummy phase collects as an internal link and the detour phase
 *     turns into a link offset — so `linkOffsets` is non-empty;
 *   - a LONG edge (`r-deep`, spanning two levels), which needs a dummy chain;
 *   - TWINS (`a` and `b` before the same-level edge is considered) to reach `mergeTwins`;
 *   - a SECOND component (`p-q`) of a different depth, so component scoping and ordering are observable;
 *   - asymmetric starting coordinates, so an axis mix-up cannot hide.
 */
const richSequentialGraph = () => ({
  vertices: {
    r: { id: 'r', x: 0, y: 0, r: 5, lc: 4, d: {} },
    a: { id: 'a', x: 13, y: -7, r: 5, lc: 2, d: {} },
    b: { id: 'b', x: 24, y: -3, r: 5, lc: 2, d: {} },
    c: { id: 'c', x: 31, y: 6, r: 5, lc: 2, d: {} },
    deep: { id: 'deep', x: 42, y: 11, r: 5, lc: 2, d: {} },
    t1: { id: 't1', x: 53, y: 17, r: 5, lc: 1, d: {} },
    t2: { id: 't2', x: 66, y: 23, r: 5, lc: 1, d: {} },
    p: { id: 'p', x: -60, y: 21, r: 5, lc: 1, d: {} },
    q: { id: 'q', x: -47, y: 44, r: 5, lc: 1, d: {} },
  },
  edges: [
    { id: 'r-a', id1: 'r', id2: 'a', links: [{ id: 'e1', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'r-b', id1: 'r', id2: 'b', links: [{ id: 'e2', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'r-c', id1: 'r', id2: 'c', links: [{ id: 'e3', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'a-c', id1: 'a', id2: 'c', links: [{ id: 'same', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'c-deep', id1: 'c', id2: 'deep', links: [{ id: 'e4', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'c-t1', id1: 'c', id2: 't1', links: [{ id: 'e6', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'c-t2', id1: 'c', id2: 't2', links: [{ id: 'e7', sign: 1 }], numLinks: 1, arrowSize: 0 },
    { id: 'p-q', id1: 'p', id2: 'q', links: [{ id: 'e5', sign: 1 }], numLinks: 1, arrowSize: 0 },
  ],
});

{
  // Levels become stacked rows: with `down` the y is monotone in level, and one level shares a level line.
  const { result, packed, offsets } = runSequential({
    top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned',
  });
  assert.strictEqual(packed, 1, 'packing is the final phase here too');
  assert.deepStrictEqual(offsets, {}, 'no same-level edges, so no detour offsets');

  assert.ok(result.x.y > result.r.y, 'level 1 below level 0');
  assert.ok(result.z.y > result.x.y, 'level 2 below level 1');
  assert.strictEqual(result.x.y, result.y.y, 'siblings share a level line');
  assert.ok(Math.abs(result.x.x - result.y.x) >= 10, 'and do not overlap along it');
}
{
  // An unrecognised packing mode falls back to `'aligned'`, and an unrecognised orientation to `'down'` —
  // both degrade rather than throwing, so a typo'd option still draws.
  const bogus = runSequential({
    top: ['r'], orderBy: { property: 'tier' }, packing: 'sideways', orientation: 'northwest',
  });
  const aligned = runSequential({ top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned' });
  assert.ok(bogus.result.x.y > bogus.result.r.y, 'still laid out downwards');
  assert.strictEqual(
    bogus.result.z.y - bogus.result.r.y,
    aligned.result.z.y - aligned.result.r.y,
    'and identically to the aligned/down pair it fell back to',
  );
}
{
  // `'aligned'` puts every component through ONE coordinate pass so their levels line up; any other mode
  // lays each component out on its own. The observable difference is whether the second component's levels
  // sit on the first's level lines.
  const together = runSequential({ top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned' });
  const apart = runSequential({ top: ['r'], orderBy: { property: 'tier' }, packing: 'circle' });
  assert.ok(Number.isFinite(together.result.iso.y));
  assert.ok(Number.isFinite(apart.result.iso.y));
  assert.strictEqual(together.packed, 1);
  assert.strictEqual(apart.packed, 1);
}
{
  // Tightness feeds the base gap as `50 + 10 * (5 - t)`, so looser levels are further apart. Monotone, and
  // the layout must never invert.
  const spacingAt = (tightness) => {
    const { result } = runSequential({
      top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned', tightness,
    });
    return result.x.y - result.r.y;
  };
  assert.ok(spacingAt(0) > spacingAt(5), 'looser stacks levels further apart');
  assert.ok(spacingAt(5) > spacingAt(10), 'monotone in tightness');
}
{
  // `stretch` scales every level gap, and a negative or unusable value falls back to 1 rather than folding
  // the drawing inside out.
  const gapAt = (stretch) => {
    const { result } = runSequential({
      top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned', stretch,
    });
    return result.x.y - result.r.y;
  };
  assert.ok(gapAt(2) > gapAt(1), 'stretching spreads the levels');
  assert.strictEqual(gapAt(-5), gapAt(1), 'a negative stretch is not honoured');
  assert.strictEqual(gapAt('lots'), gapAt(1), 'nor is a non-number');
}
{
  // A data property can pin nodes to columns, but ONLY numbers and strings — anything else is ignored
  // rather than coerced, since a column key has to compare equal across nodes.
  const graph = treeGraph();
  graph.vertices.r.d = { col: 'left' };
  graph.vertices.x.d = { col: 3 };
  graph.vertices.y.d = { col: { nested: true } };
  graph.vertices.z.d = { col: [1] };
  runSequential({ top: ['r'], orderBy: { property: 'col' }, packing: 'aligned' }, graph);
  assert.strictEqual(graph.vertices.r.col, 'left');
  assert.strictEqual(graph.vertices.x.col, 3);
  assert.strictEqual(graph.vertices.y.col, undefined, 'an object is not a usable column key');
  assert.strictEqual(graph.vertices.z.col, undefined, 'nor is an array');
}
{
  // Synthetic nodes — group pseudo-nodes and dummies — are dropped before the caller sees the result. Group
  // members have taken their positions and dummies have been read back as bend points, so neither should
  // survive as an item.
  const { result } = runSequential({ top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned' });
  assert.deepStrictEqual(Object.keys(result).sort(), ['iso', 'r', 'x', 'y', 'z']);
  Object.keys(result).forEach((id) => {
    assert.ok(!id.startsWith(DUMMY_ID_PREFIX));
    assert.strictEqual(result[id].group, undefined);
  });
}
{
  // `expanding` forces adaptive packing on BOTH option objects, because expanding a combo moves existing
  // content and the packer has to be free to rearrange. This is the branch that writes `request.libgOpts`
  // unguarded, so it also proves the pack-before-drive ordering the harness reproduces.
  const { request } = runSequential({
    top: ['r'], orderBy: { property: 'tier' }, packing: 'aligned', expanding: true,
  });
  assert.strictEqual(request.klOpts.packing, 'adaptive');
  assert.strictEqual(request.libgOpts.packing, 'adaptive');
}
{
  // Degenerate: empty graph and single node. The `orderBy` precondition still applies, so both are run with
  // it supplied — the point here is that no level structure at all must not throw.
  const empty = runSequential(
    { orderBy: { property: 'tier' }, packing: 'aligned' }, { vertices: {}, edges: [] },
  );
  assert.deepStrictEqual(empty.result, {});
  assert.strictEqual(empty.packed, 1);

  const lone = { vertices: { solo: { id: 'solo', x: 3, y: 4, r: 5, lc: 0, d: {} } }, edges: [] };
  const single = runSequential({ top: ['solo'], orderBy: { property: 'tier' }, packing: 'none' }, lone);
  assert.ok(Number.isFinite(single.result.solo.x) && Number.isFinite(single.result.solo.y));
}
{
  // PRECONDITION, unvalidated (GAPS §5): `orderBy` is read as `settings.orderBy.property` with no guard and
  // is not defaulted, so omitting it throws. Pinned rather than fixed — a default would invent a policy
  // about which property to order by.
  assert.throws(
    () => runSequential({ top: ['r'], packing: 'aligned' }),
    TypeError,
  );
}
/** Both roots named, so BOTH components are levelled and component handling is observable at all. */
const richBase = { top: ['r', 'p'], orderBy: { property: 'tier' }, packing: 'aligned' };

/** The whole placement of the rich graph under the default down/aligned settings. */
const ALIGNED_DOWN = {
  r: [60, 0],
  a: [60, 115], b: [0, 115], c: [120, 115],
  deep: [60, 230], t1: [120, 230], t2: [180, 230],
  p: [180, 0], q: [180, 115],
};

{
  // The ENTIRE placement of a graph deep enough to reach every phase the driver wires up: a same-level edge,
  // a twin pair, and a second component. Asserted whole rather than by spot checks, so a phase that stops
  // contributing cannot hide behind a surviving inequality.
  const { result, offsets, packed } = runSequential(richBase, richSequentialGraph());
  assert.deepStrictEqual(placementOf(result), ALIGNED_DOWN);
  assert.deepStrictEqual(offsets, {}, 'the same-level edge needs no detour at this ordering');
  assert.strictEqual(packed, 1);
}
{
  // `'aligned'` runs ONE coordinate pass over every component, so the second component is placed to the side
  // of the first on the shared level lines. Any other packing mode lays each component out on its own, around
  // its own origin, and leaves the packer to place it — so `p` lands at the origin instead of at x 180.
  const alone = { ...ALIGNED_DOWN, p: [0, 0], q: [0, 110] };
  for (const packing of ['circle', 'none', 'adaptive', 'rectangle']) {
    const { result } = runSequential({ ...richBase, packing }, richSequentialGraph());
    assert.deepStrictEqual(placementOf(result), alone, `${packing} lays components out separately`);
  }
  // An unrecognised mode falls back to `'aligned'`, so it must match the shared pass and not the separate one.
  const { result: bogus } = runSequential({ ...richBase, packing: 'sideways' }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(bogus), ALIGNED_DOWN, 'an unknown mode falls back to aligned');
}
{
  // Orientation is applied as a final transform over coordinates computed as though the graph flowed down.
  // `up` negates the level axis; `right` and `left` transpose it, which is also what moves levels onto the
  // y axis for the twin-merging and adjacency passes.
  const flip = (map, fn) => Object.fromEntries(Object.entries(map).map(([id, xy]) => [id, fn(xy)]));

  const up = runSequential({ ...richBase, orientation: 'up' }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(up.result), flip(ALIGNED_DOWN, ([x, y]) => [x, -y]));

  const right = runSequential({ ...richBase, orientation: 'right' }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(right.result), flip(ALIGNED_DOWN, ([x, y]) => [y, x]));

  const left = runSequential({ ...richBase, orientation: 'left' }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(left.result), flip(ALIGNED_DOWN, ([x, y]) => [-y, x]));

  // `down` is the one orientation with no final transform at all.
  const down = runSequential({ ...richBase, orientation: 'down' }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(down.result), ALIGNED_DOWN);
}
{
  // Tightness feeds the base gap as `50 + 10 * (5 - t)`: at 5 the gap is 50 and at 10 it is 0, so the whole
  // drawing collapses onto its level lines. Exact placements, since the constant table is only as pinned as
  // its least-asserted entry.
  const loose = runSequential({ ...richBase, tightness: 0 }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(loose.result), {
    r: [110, 0],
    a: [110, 215], b: [0, 215], c: [220, 215],
    deep: [110, 430], t1: [220, 430], t2: [330, 430],
    p: [330, 0], q: [330, 215],
  }, 'tightness 0 gives a base gap of 100');

  const tight = runSequential({ ...richBase, tightness: 10 }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(tight.result), {
    r: [10, 0],
    a: [10, 15], b: [0, 15], c: [20, 15],
    deep: [10, 30], t1: [20, 30], t2: [30, 30],
    p: [30, 0], q: [30, 15],
  }, 'tightness 10 gives a base gap of 0');

  // Out of range in both directions is CLAMPED to the 0..10 band rather than extrapolated.
  const overLoose = runSequential({ ...richBase, tightness: -50 }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(overLoose.result), placementOf(loose.result));
  const overTight = runSequential({ ...richBase, tightness: 99 }, richSequentialGraph());
  assert.deepStrictEqual(placementOf(overTight.result), placementOf(tight.result));
}
{
  // `stacking: { arrange: 'grid' }` changes how a merged twin pair is arranged, and it also suppresses the
  // incremental short-circuit in `mergeTwins`. Observable on `t1`/`t2`, the twin pair, and on the parent they
  // hang from.
  const grid = runSequential(
    { ...richBase, stacking: { arrange: 'grid' } }, richSequentialGraph(),
  );
  const rows = runSequential(
    { ...richBase, stacking: { arrange: 'rows' } }, richSequentialGraph(),
  );
  assert.deepStrictEqual(placementOf(rows.result), ALIGNED_DOWN,
    'any other arrangement is the default stacking');
  const near = (actual, expected, message) => assert.ok(
    Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`,
  );
  near(grid.result.t2.x - grid.result.t1.x, 80 / 3, 'the grid packs the twins tighter');
  assert.strictEqual(rows.result.t2.x - rows.result.t1.x, 60);
  near(grid.result.deep.x, 120 - 80 / 3, 'and their parent shifts with them');
  near(grid.result.t1.x, 120, 'the pair still straddles where it was');
}
{
  // An explicit `level` property SUPERSEDES root selection entirely — roots are not resolved at all, so
  // `top` stops mattering and every component is levelled from its data instead.
  const levelled = () => {
    const graph = richSequentialGraph();
    graph.vertices.r.d = { tier: 0 };
    graph.vertices.a.d = { tier: 1 };
    graph.vertices.b.d = { tier: 1 };
    graph.vertices.c.d = { tier: 1 };
    graph.vertices.deep.d = { tier: 3 };
    graph.vertices.t1.d = { tier: 2 };
    graph.vertices.t2.d = { tier: 2 };
    graph.vertices.p.d = { tier: 0 };
    graph.vertices.q.d = { tier: 1 };
    return graph;
  };
  const byLevel = runSequential({ ...richBase, level: 'tier' }, levelled());
  assert.deepStrictEqual(placementOf(byLevel.result), {
    r: [90, 0],
    a: [120, 115], b: [0, 115], c: [60, 115],
    t1: [-32.5, 230], t2: [27.5, 230],
    deep: [92.5, 345],
    p: [180, 0], q: [180, 115],
  }, 'tier 3 is a level of its own, so `deep` sits two levels below its twins\' level');

  // Naming no roots at all changes nothing, which is the point: root selection is not consulted.
  const noTop = runSequential({ ...richBase, top: [], level: 'tier' }, levelled());
  assert.deepStrictEqual(placementOf(noTop.result), placementOf(byLevel.result));
  // Whereas WITHOUT a level property, dropping the roots does change the drawing.
  const rootless = runSequential({ ...richBase, top: [] }, richSequentialGraph());
  assert.notDeepStrictEqual(placementOf(rootless.result), ALIGNED_DOWN,
    'roots matter when levels are not given');
}
{
  // A same-level edge whose endpoints are separated along the level by a SOLID node has to detour around it,
  // and the detour comes back as a link offset keyed by the sub-link id. `col` pins the order so `b` really
  // does sit between `a` and `c`.
  const graph = richSequentialGraph();
  graph.vertices.a.d = { col: 0 };
  graph.vertices.b.d = { col: 1 };
  graph.vertices.c.d = { col: 2 };
  const { result, offsets } = runSequential(
    { ...richBase, orderBy: { property: 'col' } }, graph,
  );
  assert.deepStrictEqual(offsets, { same: { off: 27.4 } },
    'one offset, for the one same-level sub-link, and it is the sub-link id that keys it');
  assert.deepStrictEqual(placementOf(result), {
    r: [60, 0],
    a: [120, 115], b: [60, 115], c: [0, 115],
    deep: [-60, 230], t1: [0, 230], t2: [60, 230],
    p: [180, 0], q: [180, 115],
  }, 'and the column pins reversed the level order');

  // Laid out per component instead, the offsets pass is scoped to that component — the same-level edge is in
  // component 0, so it is still found, and the offset is unchanged.
  const scoped = richSequentialGraph();
  scoped.vertices.a.d = { col: 0 };
  scoped.vertices.b.d = { col: 1 };
  scoped.vertices.c.d = { col: 2 };
  const apart = runSequential(
    { ...richBase, packing: 'circle', orderBy: { property: 'col' } }, scoped,
  );
  assert.deepStrictEqual(apart.offsets, { same: { off: 27.4 } });
}
{
  // The INCREMENTAL branch. It needs `mode: 'adaptive'` and a populated vertex mapping, which only exists on
  // a second run sharing the factory's adaptive state — so the harness runs the layout twice. Incrementally,
  // level order starts from the existing drawing rather than arbitrarily, which moves the result.
  const options = { ...richBase, mode: 'adaptive' };
  const adaptiveState = emptyAdaptiveState();
  const passes = [];
  for (let pass = 0; pass < 2; pass++) {
    const graph = richSequentialGraph();
    const factory = createLayoutFactory(graph, uniformSizes(), adaptiveState);
    const request = { klOpts: options, pinTo: {} };
    factory.pack(request);
    layoutSequential(
      graph, uniformSizes(), () => bfsModel(graph), options,
      (vertices) => passes.push(placementOf(vertices)), factory, request, (done) => done(),
    );
  }
  assert.strictEqual(adaptiveState.sequential.vMap.size, 9, 'the second run has a vertex mapping');
  assert.deepStrictEqual(passes[0], ALIGNED_DOWN, 'the first run has nothing to be incremental about');
  assert.deepStrictEqual(passes[1], {
    r: [120, 0],
    a: [120, 115], b: [60, 115], c: [180, 115],
    deep: [120, 230], t1: [180, 230], t2: [240, 230],
    p: [0, 0], q: [0, 115],
  }, 'the second run seeds the ordering from the previous drawing, and orders components by position');

  // `mode` must be exactly `'adaptive'`: any other value takes the non-incremental path even with a mapping.
  const graph = richSequentialGraph();
  const factory = createLayoutFactory(graph, uniformSizes(), adaptiveState);
  const request = { klOpts: options, pinTo: {} };
  factory.pack(request);
  let plain;
  layoutSequential(
    graph, uniformSizes(), () => bfsModel(graph), { ...richBase, mode: 'incremental' },
    (vertices) => { plain = placementOf(vertices); }, factory, request, (done) => done(),
  );
  assert.deepStrictEqual(plain, ALIGNED_DOWN);
}
{
  // THE SWEEP'S EDGE BUDGET. `reduceCrossingsBySweeping` is handed `edges.length`, and the only thing it does
  // with it is `edgeCount < REFINEMENT_EDGE_LIMIT` (1e4) — above ten thousand edges the swap refinement, the
  // expensive final pass, is skipped. So every fixture in this file with a handful of edges cannot tell
  // `edges.length` from any other number below the limit: the argument is free.
  //
  // The incremental fixture above is the one that is SENSITIVE to the refinement — it is the refinement that
  // swaps `a` and `b` there. Repeat it with the edge count pushed past the limit and the swap must not happen.
  // The extra edges are a separate 200-node component, so they are ten thousand real edges rather than a
  // padded count, and they are cheap: nothing about them reaches the rich component's levels.
  const bulkComponent = (graph, wanted) => {
    const width = 200;
    for (let at = 0; at < width; at++) {
      graph.vertices[`f${at}`] = { id: `f${at}`, x: 500 + at, y: 300, r: 5, lc: 1, d: {} };
    }
    let made = 0;
    for (let from = 0; from < width && made < wanted; from++) {
      for (let to = from + 1; to < width && made < wanted; to++) {
        graph.edges.push({
          id: `ff${from}_${to}`, id1: `f${from}`, id2: `f${to}`,
          links: [{ id: `fe${from}_${to}`, sign: 1 }], numLinks: 1, arrowSize: 0,
        });
        made++;
      }
    }
    return graph;
  };
  /** The rich component's placement only; the bulk component is scenery. */
  const richPlacement = (vertices) => Object.fromEntries(
    Object.keys(ALIGNED_DOWN).map(id => [id, [vertices[id].x, vertices[id].y]]),
  );

  const twoPassesWith = (extraEdges) => {
    const options = { ...richBase, mode: 'adaptive' };
    const adaptiveState = emptyAdaptiveState();
    const seen = [];
    let edgeCount = 0;
    for (let pass = 0; pass < 2; pass++) {
      const graph = bulkComponent(richSequentialGraph(), extraEdges);
      const factory = createLayoutFactory(graph, uniformSizes(), adaptiveState);
      const request = { klOpts: options, pinTo: {} };
      factory.pack(request);
      layoutSequential(
        graph, uniformSizes(), () => bfsModel(graph), options,
        (vertices) => seen.push(richPlacement(vertices)), factory, request, (done) => done(),
      );
      edgeCount = graph.edges.length;
    }
    return { second: seen[1], edgeCount };
  };

  // Ten edges of scenery: below the limit, refinement runs, `a` ends up right of `b` exactly as above.
  const under = twoPassesWith(10);
  assert.strictEqual(under.edgeCount, 21, 'eight rich edges, ten filler, three dummies');
  assert.deepStrictEqual(under.second.a, [120, 115]);
  assert.deepStrictEqual(under.second.b, [60, 115]);

  // Ten thousand: over the limit, refinement is skipped, and the pair comes out in barycenter order instead.
  const over = twoPassesWith(10000);
  assert.strictEqual(over.edgeCount, 10011, 'past `REFINEMENT_EDGE_LIMIT` by eleven');
  assert.deepStrictEqual(over.second, {
    r: [120, 0],
    a: [60, 115], b: [120, 115], c: [180, 115],
    deep: [120, 230], t1: [180, 230], t2: [240, 230],
    p: [0, 0], q: [0, 115],
  }, '`a` and `b` are NOT swapped, because the swap refinement never ran');
}
{
  // A node genuinely ADDED since the previous run is recorded as new, and the incremental ordering treats it
  // differently from a node it can find in the old drawing. Reachable only through a negative mapping, which
  // is what a node absent from the previous label set produces.
  const options = { ...richBase, mode: 'adaptive' };
  const adaptiveState = emptyAdaptiveState();
  const results = [];
  for (let pass = 0; pass < 3; pass++) {
    const graph = richSequentialGraph();
    if (pass === 2) {
      // A brand new leaf on the second component, so pass 2's label set is not pass 1's.
      // Placed far off to the right, so where it ends up says whether it was treated as new: a new node
      // BORROWS an existing neighbour's coordinate, and `a` sits at the far left.
      graph.vertices.fresh = { id: 'fresh', x: 999, y: 70, r: 5, lc: 1, d: {} };
      graph.edges.push({
        id: 'a-fresh', id1: 'a', id2: 'fresh', links: [{ id: 'e8', sign: 1 }], numLinks: 1, arrowSize: 0,
      });
    }
    const factory = createLayoutFactory(graph, uniformSizes(), adaptiveState);
    const request = { klOpts: options, pinTo: {} };
    factory.pack(request);
    layoutSequential(
      graph, uniformSizes(), () => bfsModel(graph), options,
      (vertices) => results.push(placementOf(vertices)), factory, request, (done) => done(),
    );
  }
  assert.strictEqual(adaptiveState.sequential.vMap.size, 10, 'ten vertices on the third run');
  assert.deepStrictEqual(results[2], {
    r: [120, 0],
    a: [120, 115], b: [60, 115], c: [240, 115],
    deep: [180, 230], t1: [240, 230], t2: [300, 230],
    p: [0, 0], q: [0, 115], fresh: [120, 230],
  }, 'the new node borrows its existing parent\'s position, so it sorts LEFT of the level despite x 999');
}
{
  // An incremental run with NOTHING to compare against: an empty graph gives a mapping of size 0, and the
  // guard is `size > 0`, so the incremental branch must not engage on it — engaging would index a vertex map
  // that has no entries.
  const options = { top: [], orderBy: { property: 'tier' }, packing: 'aligned', mode: 'adaptive' };
  const adaptiveState = emptyAdaptiveState();
  let last;
  for (let pass = 0; pass < 2; pass++) {
    const graph = { vertices: {}, edges: [] };
    const factory = createLayoutFactory(graph, uniformSizes(), adaptiveState);
    const request = { klOpts: options, pinTo: {} };
    factory.pack(request);
    layoutSequential(
      graph, uniformSizes(), () => bfsModel(graph), options,
      (vertices) => { last = vertices; }, factory, request, (done) => done(),
    );
  }
  assert.strictEqual(adaptiveState.sequential.vMap.size, 0, 'a mapping, but an empty one');
  assert.deepStrictEqual(last, {});
}
{
  // `top` is FILTERED against the graph before use, so naming a node that is not in the layout graph is
  // ignored rather than reaching the level assignment as an unknown root.
  const named = runSequential(
    { ...richBase, top: ['r', 'ghost', 'p'] }, richSequentialGraph(),
  );
  assert.deepStrictEqual(placementOf(named.result), ALIGNED_DOWN, 'the unknown root is dropped');
}
{
  // `orderBy.sortBy` is the tie-break DIRECTION handed to the crossing sweep, and `orderBy.property` the
  // column key — two different fields of the same option, read into two different places.
  const pinned = () => {
    const g = richSequentialGraph();
    g.vertices.a.d = { col: 0 };
    g.vertices.b.d = { col: 1 };
    g.vertices.c.d = { col: 2 };
    return g;
  };
  const run = (sortBy) => placementOf(
    runSequential({ ...richBase, orderBy: { property: 'col', sortBy } }, pinned()).result,
  );

  const COLUMNS_REVERSED = {
    r: [60, 0],
    a: [120, 115], b: [60, 115], c: [0, 115],
    deep: [-60, 230], t1: [0, 230], t2: [60, 230],
    p: [180, 0], q: [180, 115],
  };
  assert.deepStrictEqual(run(undefined), COLUMNS_REVERSED, 'no direction is the default direction');
  assert.deepStrictEqual(run('descending'), COLUMNS_REVERSED, 'and so is anything but `ascending`');
  assert.deepStrictEqual(run('ascending'), {
    r: [60, 0],
    a: [0, 115], b: [60, 115], c: [120, 115],
    deep: [60, 230], t1: [120, 230], t2: [180, 230],
    p: [180, 0], q: [180, 115],
  }, '`ascending` flips the tie-break, and so the level order');
}
{
  // Extents are measured in the LAYOUT's axes, not the chart's, so a node that is taller than it is wide
  // needs a different level gap under `down` than under `right`. A square fixture cannot see this at all,
  // which is why this one is oblong.
  const oblong = {
    box: () => ({ x1: -3, y1: -20, x2: 3, y2: 20 }),
    circle: () => ({ x: 0, y: 0, r: 20 }),
    bodyRadius: () => 20,
    legacyRadius: () => 20,
  };
  const down = runSequential({ ...richBase }, richSequentialGraph(), oblong);
  const right = runSequential({ ...richBase, orientation: 'right' }, richSequentialGraph(), oblong);

  assert.deepStrictEqual(placementOf(down.result), {
    r: [56, 0],
    a: [56, 140], b: [0, 140], c: [112, 140],
    deep: [56, 280], t1: [112, 280], t2: [168, 280],
    p: [168, 0], q: [168, 140],
  }, 'the 40-tall extent separates the levels; the 6-wide one packs them along it');
  assert.deepStrictEqual(placementOf(right.result), {
    r: [0, 90],
    a: [113, 90], b: [113, 0], c: [113, 180],
    deep: [226, 90], t1: [226, 180], t2: [226, 270],
    p: [0, 270], q: [113, 270],
  }, 'and with levels on the other axis the two extents swap roles');
  // Not merely the transpose of the `down` placement: the extents were measured differently.
  assert.notStrictEqual(right.result.deep.x - right.result.a.x, down.result.deep.y - down.result.a.y);
  // Nor the same as a square fixture laid out the same way, which is what would hide an axis mix-up.
  const square = runSequential({ ...richBase, orientation: 'right' }, richSequentialGraph());
  assert.strictEqual(square.result.deep.x - square.result.a.x, 115);
}
{
  // `stretchType` is the VERTICAL spacing mode, and the vertical pass tests it against `'auto'` — so the
  // default `'equal'` and any other non-auto value both force UNIFORM level gaps, while `'auto'` keeps the
  // per-level gaps the extents demanded. Pinned because the default is otherwise invisible.
  const graph = () => {
    const g = richSequentialGraph();
    // A tall node on one level only, so the auto gaps genuinely differ from each other.
    g.vertices.b.r = 40;
    return g;
  };
  const tall = { ...uniformSizes(), box: (id) => (id === 'b'
    ? { x1: -5, y1: -40, x2: 5, y2: 40 }
    : { x1: -5, y1: -5, x2: 5, y2: 5 }) };
  const auto = runSequential({ ...richBase, stretchType: 'auto' }, graph(), tall);
  const equal = runSequential({ ...richBase, stretchType: 'equal' }, graph(), tall);
  const other = runSequential({ ...richBase, stretchType: 'proportional' }, graph(), tall);

  const gapsOf = (r) => [r.a.y - r.r.y, r.deep.y - r.a.y];
  assert.deepStrictEqual(gapsOf(equal.result), gapsOf(other.result),
    'every non-auto mode is the same uniform mode');
  const [first, second] = gapsOf(auto.result);
  assert.notStrictEqual(first, second, 'auto keeps the per-level gaps');
  assert.deepStrictEqual(gapsOf(equal.result), [Math.max(first, second), Math.max(first, second)]);
}
{
  // Level order is seeded from the EXISTING drawing only on an incremental run. Non-incrementally the nodes'
  // current coordinates must be ignored entirely, so two graphs differing only in where their nodes already
  // sit must lay out identically.
  const shuffled = () => {
    const g = richSequentialGraph();
    g.vertices.a.x = 900;
    g.vertices.b.x = -900;
    g.vertices.c.x = 400;
    return g;
  };
  const moved = runSequential(richBase, shuffled());
  assert.deepStrictEqual(placementOf(moved.result), ALIGNED_DOWN,
    'starting positions do not seed the ordering outside adaptive mode');
}
{
  // Twin bundling is suppressed on SPARSE levels only when the incremental flag asks for it — and outside
  // adaptive mode it never does. `u`/`v` are twins whose only neighbour `q` sits alone on its level, so the
  // crowding test would reject them; non-incrementally they are bundled all the same.
  const sparseTwins = () => ({
    vertices: {
      p: { id: 'p', x: 0, y: 0, r: 5, lc: 1, d: {} },
      q: { id: 'q', x: 12, y: 30, r: 5, lc: 3, d: {} },
      u: { id: 'u', x: 4, y: 61, r: 5, lc: 1, d: {} },
      v: { id: 'v', x: 27, y: 64, r: 5, lc: 1, d: {} },
    },
    edges: [
      { id: 'p-q', id1: 'p', id2: 'q', links: [{ id: 'k1', sign: 1 }], numLinks: 1, arrowSize: 0 },
      { id: 'q-u', id1: 'q', id2: 'u', links: [{ id: 'k2', sign: 1 }], numLinks: 1, arrowSize: 0 },
      { id: 'q-v', id1: 'q', id2: 'v', links: [{ id: 'k3', sign: 1 }], numLinks: 1, arrowSize: 0 },
    ],
  });
  const { result } = runSequential(
    { top: ['p'], orderBy: { property: 'tier' }, packing: 'aligned' }, sparseTwins(),
  );
  // Bundled: the pair is arranged around its group's position rather than each getting its own level slot.
  assert.deepStrictEqual(placementOf(result), {
    p: [0, 0], q: [0, 110], u: [-30, 220], v: [30, 220],
  }, 'the twins were bundled despite their neighbour\'s level holding only itself');
}

/* ------------------------------------------------------------------ layoutOrchestrator ---------- */

const orchestratorHarness = () => {
  const links = { l1: { id: 'l1', id1: 'a', id2: 'b', off: 0 } };
  const applied = [];
  let resets = 0;
  const buses = recordingBuses();
  const model = {
    getNodes: () => ({ a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 10, y: 0 } }),
    getLinks: () => links,
    graph: () => ({ connections: () => [['l1']] }),
    setLinkOffset: (id, off) => applied.push([id, off]),
    resetAllConnectionOffsets: () => { resets += 1; },
    getNodeWidgetsCache: () => ({}),
  };
  const orchestrator = createLayoutOrchestrator(
    buses.events, buses.legacyEvents, { push: () => {} }, model, () => {}, () => {},
  );
  return { orchestrator, buses, applied, links, resets: () => resets };
};

{
  const { orchestrator } = orchestratorHarness();
  assert.deepStrictEqual(
    Object.keys(orchestrator).sort(),
    ['arrange', 'destroy', 'isLayingOut', 'layout', 'updateEdges'],
  );
  // LOST DECLARATION (GAPS §1), reconstructed as a reader of the in-progress flag: false before any layout
  // starts. It is the only thing in the module that could report that flag, which is why the reconstruction
  // is higher confidence than most.
  assert.strictEqual(orchestrator.isLayingOut(), false);
}
{
  // Offsets are written back per link, and the aggregate reprocessing is fired UNCONDITIONALLY — a layout can
  // change which links are grouped even when no offset moved.
  const harness = orchestratorHarness();
  harness.orchestrator.updateEdges({ l1: { off: 7 } }, false);
  assert.deepStrictEqual(harness.applied, [['l1', 7]]);
  assert.strictEqual(harness.resets(), 0, 'not straightening, so nothing is reset');
  assert.deepStrictEqual(
    harness.buses.priv,
    [['shouldProcessLinkAggregates', { processAllLinkGroups: true }]],
  );
}
{
  // Straightening resets the offsets FIRST, so previously bowed links do not keep their curvature.
  const harness = orchestratorHarness();
  harness.orchestrator.updateEdges({ l1: { off: 3 } }, true);
  assert.strictEqual(harness.resets(), 1);
  assert.deepStrictEqual(harness.applied, [['l1', 3]]);
}
{
  // A link with no entry in the offsets map is left alone, and no offsets at all still fires the aggregate
  // event — which is the path a layout that moved nothing takes.
  const harness = orchestratorHarness();
  harness.orchestrator.updateEdges({ other: { off: 1 } }, false);
  assert.deepStrictEqual(harness.applied, []);
  harness.orchestrator.updateEdges(undefined, false);
  assert.strictEqual(harness.buses.priv.length, 2, 'fired both times regardless');
}
{
  // `destroy` drops the dispatcher, so a result arriving afterwards has nothing to apply to. Observable as
  // `layout` no longer being usable — the flag itself stays readable.
  const { orchestrator } = orchestratorHarness();
  orchestrator.destroy();
  assert.strictEqual(orchestrator.isLayingOut(), false);
  assert.throws(() => orchestrator.layout('hierarchy', {}, () => {}, () => {}), TypeError);
}

/**
 * A model complete enough to drive `applyResult` and `boundsAfterLayout`.
 *
 * The combo ancestry is real rather than identity: `inner` lives inside the collapsed combo `combo`, so it has
 * no position of its own in a layout result and has to be resolved through its first visible ancestor. That is
 * the one interesting thing `boundsAfterLayout` does, and an identity ancestry cannot see it.
 *
 * Widget bodies are deliberately different sizes and off-centre, so a box translated on the wrong axis, or
 * taken from the wrong node, shows up as a different union.
 */
const fullOrchestrator = () => {
  const script = [];
  const nodes = {
    a: { id: 'a', type: 'node', x: 0, y: 0, r: 5, d: {} },
    b: { id: 'b', type: 'node', x: 100, y: 40, r: 5, d: {} },
    combo: { id: 'combo', type: 'node', x: 50, y: 10, r: 5, d: {} },
    inner: { id: 'inner', type: 'node', x: 62, y: 31, r: 5, d: {}, parentId: 'combo' },
    // A NESTED combo, so `boundsAfterLayout` has a case where the first visible ancestor is itself absent
    // from the result and the top-level parent has to stand in. With only one level of nesting the two are
    // always the same node and the offset term is always zero, which hides three mutations.
    midCombo: { id: 'midCombo', type: 'node', x: 44, y: 22, r: 5, d: {}, parentId: 'combo' },
    deepInner: { id: 'deepInner', type: 'node', x: 71, y: -6, r: 5, d: {}, parentId: 'midCombo' },
    // A top-level node with NO widget entry, so its box cannot be measured. Named in a `fit` list it must be
    // skipped rather than pushed as a null box.
    ghost: { id: 'ghost', type: 'node', x: 12, y: 3, r: 5, d: {} },
    // Not a node at all: named in a `fit` list it must be skipped on the type test.
    notANode: { id: 'notANode', type: 'link', x: 0, y: 0, r: 5, d: {} },
  };
  // A second link whose id COLLIDES with a node id, so a mutation reading the vertex map where the edge map
  // belongs has something to find.
  const links = {
    l1: { id: 'l1', id1: 'a', id2: 'b', off: 0 },
    a: { id: 'a', id1: 'a', id2: 'b', off: 0 },
  };
  // Rectangle bodies, each a DIFFERENT shape and none centred on the origin, so a box translated on the
  // wrong axis or taken from the wrong node produces a visibly different union.
  const rect = (x1, y1, x2, y2) => ({
    body: { type: 'rectangle', x1, y1, x2, y2 },
    // Without this the measured box scales by `undefined` and every bound comes out NaN — which reads as
    // "no measurable node" downstream and makes every fit assertion vacuous.
    scaleFactorToApply: 1,
  });
  const widgets = {
    a: rect(-10, -4, 10, 4),
    b: rect(-3, -15, 3, 15),
    combo: rect(-20, -6, 20, 6),
    inner: rect(-2, -1, 2, 1),
    // A DISJOINT label, which only detail level 2 counts. Without one, levels 1 and 2 measure the same box
    // and the detail argument is invisible.
    midCombo: {
      ...rect(-9, -2, 9, 2),
      hasLabel: true,
      labels: [{ x1: 20, y1: 30, x2: 40, y2: 44, disjoint: true }],
    },
    deepInner: rect(-1, -3, 1, 3),
    notANode: rect(-1, -1, 1, 1),
  };
  const buses = recordingBuses();
  const queries = [];
  const model = {
    getNodes: () => nodes,
    getLinks: () => links,
    graph: () => ({ connections: (query) => { queries.push(query); return [['l1', 'a']]; } }),
    setLinkOffset: (id, off) => script.push(['setLinkOffset', id, off]),
    resetAllConnectionOffsets: () => script.push(['reset']),
    getNodeWidgetsCache: () => widgets,
    getByID: id => nodes[id],
    getNodeByID: id => nodes[id],
    // A node inside the collapsed combo resolves to the combo; everything else to itself.
    // The first ancestor that is itself drawn: the immediate parent when there is one. For `deepInner` that
    // is `midCombo`, which the layout never sees, so the top-level parent has to stand in.
    firstVisibleItemInAncestry: id => (nodes[id].parentId ? nodes[nodes[id].parentId] : nodes[id]),
    topParentId: (id) => {
      let at = id;
      while (nodes[at].parentId) at = nodes[at].parentId;
      return at;
    },
    applyNodePositions: positions => script.push([
      'applyNodePositions',
      Object.fromEntries(Object.keys(positions).sort().map(
        id => [id, [positions[id].x, positions[id].y]],
      )),
    ]),
    makeNodePositionAnimator: (positions, duration, easing) => {
      script.push([
        'makeNodePositionAnimator',
        Object.fromEntries(Object.keys(positions).sort().map(
          id => [id, [positions[id].x, positions[id].y]],
        )),
        duration, easing,
      ]);
      return 'node-animator';
    },
  };
  const orchestrator = createLayoutOrchestrator(
    buses.events, buses.legacyEvents,
    { push: animation => script.push(['push', animation]) },
    model,
    (...args) => { script.push(['makeFitAnimation', ...args]); return 'fit-animator'; },
    () => script.push(['onPositionsApplied']),
  );
  return { orchestrator, model, script, buses, nodes, queries };
};

/**
 * Runs a layout end to end and returns the recorded script once the deferred apply has happened.
 *
 * `'tweak'` is used because it runs synchronously and never packs, so what the script records is the
 * orchestrator's own behaviour rather than a layout's. The apply itself is still deferred — that is the
 * behaviour being pinned — so the caller has to await.
 */
const runOrchestrated = async (options) => {
  const harness = fullOrchestrator();
  const completions = [];
  // ARGUMENT ORDER, faithful to the artifact (`s.arrange(n, t, e, i, c, r, u, m(a, l))`): the orchestrator's
  // FIRST parameter lands in `arrange`'s `shape` slot and its second in `idsToArrange`. So the shape is
  // passed first here, despite the parameter being named `items`.
  harness.orchestrator.arrange(
    'grid', ['a', 'b'], { consistent: true, tightness: 5, ...options },
    (duration, onDone) => { harness.script.push(['makeDelayAnimation', duration]); return 'delay'; },
    () => completions.push('complete'),
  );
  const midFlight = harness.orchestrator.isLayingOut();
  await settled();
  return { ...harness, completions, midFlight };
};

/** The recorded script, with functions collapsed to a name so it can be asserted whole. */
const scriptOf = (script) => script.map(entry => entry.map((part) => {
  if (typeof part === 'function') return `fn:${part.name || 'anon'}`;
  return part;
}));
if (process.env.LI10_DUMP) {
  const dump = async (label, options) => {
    const { script, completions, queries } = await runOrchestrated(options);
    console.log(label, JSON.stringify(scriptOf(script)), 'done', completions.length,
      'q', JSON.stringify(queries));
  };
  await dump('immediate      ', { animate: false });
  await dump('immediate+fit  ', { animate: false, fit: true });
  await dump('immediate+fitAB', { animate: false, fit: ['a', 'b'] });
  await dump('immediate+fitIn', { animate: false, fit: ['inner'] });
  await dump('immediate+fitDp', { animate: false, fit: ['deepInner'] });
  await dump('immediate+fitGh', { animate: false, fit: ['ghost'] });
  await dump('immediate+fitNn', { animate: false, fit: ['notANode'] });
  await dump('animate        ', { animate: true });
}

/** Where the arrange leaves every node — the same for every option combination below. */
const ARRANGED = {
  a: [25, 20], b: [75, 20], combo: [50, 10], ghost: [12, 3], notANode: [0, 0],
};

/** Bounds the whole result occupies — the fallback every `fit` variant is compared against. */
const ALL_BOUNDS = { x1: -1, y1: -1, x2: 78, y2: 35 };

{
  // IMMEDIATE (unanimated) apply, as a whole script in order: positions are written, the caller is notified,
  // and only then is the completion reported. Nothing is pushed to the animation runner at all.
  const { script, completions, buses, midFlight, queries } = await runOrchestrated({ animate: false });
  assert.deepStrictEqual(scriptOf(script), [
    ['applyNodePositions', ARRANGED],
    ['onPositionsApplied'],
  ]);
  assert.deepStrictEqual(completions, ['complete'], 'reported once, with no fit to wait on');
  // `updateEdges` ran even though nothing moved: the aggregate reprocessing is unconditional.
  assert.deepStrictEqual(
    buses.priv, [['shouldProcessLinkAggregates', { processAllLinkGroups: true }]],
  );
  assert.strictEqual(midFlight, false, '`arrange` does not raise the laying-out flag; only `layout` does');

  // THE ENGINE QUERY, verbatim. The last two arguments of the extract call are `undefined, 'toplevel'` — so
  // `'toplevel'` lands in `aggregateLinks` and `combos` is left undefined. Faithful to the artifact
  // (`s.extractStructure(..., undefined, "toplevel")`), and only the query records which is which, since both
  // `undefined` and `'toplevel'` exclude combo children from the walk.
  assert.deepStrictEqual(queries, [{ all: false, combos: undefined, aggregateLinks: 'toplevel' }]);
}
{
  // ANIMATED apply is a different script, not just a different timing: a node animator is pushed, and then a
  // plain DELAY animation carrying the completion callback — so the callback lands when the motion ends.
  const { script, completions } = await runOrchestrated({ animate: true });
  assert.deepStrictEqual(scriptOf(script), [
    ['makeNodePositionAnimator', ARRANGED, 700, 'fn:defaultEase'],
    ['push', 'node-animator'],
    ['makeDelayAnimation', 700],
    ['push', 'delay'],
  ], 'default duration 700, default easing, animator pushed before the delay');
  assert.deepStrictEqual(completions, [], 'nothing is reported until the pushed animation runs it');
}
{
  // With `fit` the animated path pushes a FIT animation instead of the delay, and hands it the easing as a
  // sixth argument — the delay branch gets no easing, so the two calls are genuinely different shapes.
  const { script } = await runOrchestrated({ animate: true, fit: true });
  assert.deepStrictEqual(scriptOf(script), [
    ['makeNodePositionAnimator', ARRANGED, 700, 'fn:defaultEase'],
    ['push', 'node-animator'],
    ['makeFitAnimation', true, 700, ALL_BOUNDS, 'fn:finish', 'fn:defaultEase'],
    ['push', 'fit-animator'],
  ], 'animated: true, and the easing is passed on');
}
{
  // Immediate + fit fits WITHOUT animation — `false` as the first argument — and is not pushed to the runner
  // at all. The completion callback goes to the fit, so it is the fit that reports.
  const { script, completions } = await runOrchestrated({ animate: false, fit: true });
  assert.deepStrictEqual(scriptOf(script), [
    ['applyNodePositions', ARRANGED],
    ['onPositionsApplied'],
    ['makeFitAnimation', false, 700, ALL_BOUNDS, 'fn:finish'],
  ], 'no easing on the immediate fit');
  assert.deepStrictEqual(completions, [], 'the fit owns the completion now, so nothing reported yet');
}
{
  // Duration and easing come from the options, with a floor of 0 and a fallback to 700.
  const timed = await runOrchestrated({ animate: true, time: 120, easing: 'linear' });
  assert.deepStrictEqual(scriptOf(timed.script)[0],
    ['makeNodePositionAnimator', ARRANGED, 120, 'fn:linearEase']);
  assert.deepStrictEqual(scriptOf(timed.script)[2], ['makeDelayAnimation', 120]);

  // A NEGATIVE duration is floored at 0 rather than run backwards.
  const negative = await runOrchestrated({ animate: true, time: -400 });
  assert.deepStrictEqual(scriptOf(negative.script)[2], ['makeDelayAnimation', 0]);
  // Zero is falsy, so it takes the DEFAULT rather than meaning "instant" — pinned because `||` and `??`
  // differ exactly here.
  const zero = await runOrchestrated({ animate: true, time: 0 });
  assert.deepStrictEqual(scriptOf(zero.script)[2], ['makeDelayAnimation', 700]);
  // Any easing name other than `'linear'` is the default curve.
  const named = await runOrchestrated({ animate: true, easing: 'ease' });
  assert.strictEqual(scriptOf(named.script)[0][3], 'fn:defaultEase');
}
{
  // Straightening resets the connection offsets BEFORE the positions are applied, so a previously bowed link
  // does not keep its curvature through the new drawing.
  const { script } = await runOrchestrated({ animate: false, straighten: true });
  assert.deepStrictEqual(scriptOf(script), [
    ['reset'],
    ['applyNodePositions', ARRANGED],
    ['onPositionsApplied'],
  ]);
}
{
  // `updateEdges`, as one ordered script rather than two bucketed reads: the reset comes FIRST, then every
  // offset, then the aggregate event. Reading resets and offsets separately cannot see the order.
  const harness = fullOrchestrator();
  harness.orchestrator.updateEdges({ l1: { off: 3 }, a: { off: -4 }, ghost: { off: 1 } }, true);
  assert.deepStrictEqual(scriptOf(harness.script), [
    ['reset'],
    ['setLinkOffset', 'l1', 3],
    ['setLinkOffset', 'a', -4],
  ], 'only the two real links, in model order, and only their `off` field');
  assert.deepStrictEqual(
    harness.buses.priv, [['shouldProcessLinkAggregates', { processAllLinkGroups: true }]],
  );
}
{
  // WHAT THE VIEW FITS TO. An `fit` ARRAY names nodes and their post-layout bounds are unioned; anything else
  // (including `true`) fits the whole result.
  const named = await runOrchestrated({ animate: false, fit: ['a', 'b'] });
  assert.deepStrictEqual(scriptOf(named.script)[2],
    ['makeFitAnimation', false, 700, { x1: 15, y1: 5, x2: 78, y2: 35 }, 'fn:finish'],
    'the union of just a and b');
  assert.notDeepStrictEqual(scriptOf(named.script)[2][3], ALL_BOUNDS);

  // A node inside a collapsed combo has no position of its own in the result, so its bounds come from the
  // FIRST VISIBLE ANCESTOR — here the combo itself, which the layout did place.
  const inner = await runOrchestrated({ animate: false, fit: ['inner'] });
  assert.deepStrictEqual(scriptOf(inner.script)[2][3], { x1: 30, y1: 4, x2: 70, y2: 16 },
    'the combo\'s box at the combo\'s laid-out position');

  // NESTED: `deepInner`'s first visible ancestor is `midCombo`, which the layout never saw either — so the
  // TOP-LEVEL parent stands in as the reference, and the box is offset by how far `midCombo` sits from it.
  // `midCombo` is at (44, 22) and `combo` at (50, 10), so the offset is (-6, +12) — different on each axis
  // and differently signed, which is what makes an axis swap or a sign flip visible.
  const deep = await runOrchestrated({ animate: false, fit: ['deepInner'] });
  // Measured at detail level 2 — everything, including the DISJOINT label — because this feeds view fitting
  // and fitting to geometry the user can see cropped would be wrong.
  assert.deepStrictEqual(scriptOf(deep.script)[2][3], { x1: 35, y1: 20, x2: 84, y2: 66 },
    'midCombo\'s full box including its disjoint label, at the combo\'s position plus the offset');

  // Named entries that are not nodes, or whose box cannot be measured, are SKIPPED rather than pushed as a
  // null box or treated as the origin — so a list of only those falls back to fitting everything.
  const ghost = await runOrchestrated({ animate: false, fit: ['ghost'] });
  assert.deepStrictEqual(scriptOf(ghost.script)[2][3], ALL_BOUNDS, 'no widget, so no measurable box');
  const notNode = await runOrchestrated({ animate: false, fit: ['notANode'] });
  assert.deepStrictEqual(scriptOf(notNode.script)[2][3], ALL_BOUNDS, 'not of type node');
  const unknown = await runOrchestrated({ animate: false, fit: ['nope'] });
  assert.deepStrictEqual(scriptOf(unknown.script)[2][3], ALL_BOUNDS, 'not in the model at all');
  const empty = await runOrchestrated({ animate: false, fit: [] });
  assert.deepStrictEqual(scriptOf(empty.script)[2][3], ALL_BOUNDS, 'an empty list is not empty bounds');

  // A usable name mixed with unusable ones fits only the usable one, so the skip is a skip and not a bail-out.
  const mixed = await runOrchestrated({ animate: false, fit: ['nope', 'a', 'notANode', 'ghost'] });
  assert.deepStrictEqual(scriptOf(mixed.script)[2][3], { x1: 15, y1: 16, x2: 35, y2: 24 },
    'a alone');
}
{
  // The apply is DEFERRED, so a layout that finishes synchronously still returns to the caller before the
  // chart is rearranged — and a `destroy` in that window discards the result entirely.
  const harness = fullOrchestrator();
  harness.orchestrator.arrange(
    'grid', ['a', 'b'], { consistent: true, tightness: 5, animate: false },
    () => 'delay', () => harness.script.push(['complete']),
  );
  assert.deepStrictEqual(harness.script, [], 'nothing applied yet, on the way out of arrange');
  await settled();
  assert.deepStrictEqual(scriptOf(harness.script), [
    ['applyNodePositions', ARRANGED], ['onPositionsApplied'], ['complete'],
  ], 'and applied afterwards, in order, with the completion last');

  const destroyedHarness = fullOrchestrator();
  destroyedHarness.orchestrator.arrange(
    'grid', ['a', 'b'], { consistent: true, tightness: 5, animate: false },
    () => 'delay', () => destroyedHarness.script.push(['complete']),
  );
  destroyedHarness.orchestrator.destroy();
  await settled();
  assert.deepStrictEqual(destroyedHarness.script, [],
    'destroyed before the deferred apply, so the result is dropped and no completion is reported');
}
{
  // `layout` raises the in-progress flag and the completion handler lowers it, which is the whole of what
  // `isLayingOut` reports. `'tweak'` runs inline, so the flag is already down by the time control returns —
  // and the handler is the only thing that could have lowered it.
  const harness = fullOrchestrator();
  assert.strictEqual(harness.orchestrator.isLayingOut(), false);
  const completions = [];
  harness.orchestrator.layout(
    'tweak', { consistent: true, tightness: 5, animate: false },
    (duration) => { harness.script.push(['makeDelayAnimation', duration]); return 'delay'; },
    () => completions.push('complete'),
  );
  assert.strictEqual(harness.orchestrator.isLayingOut(), false, 'lowered by the completion handler');
  await settled();
  assert.deepStrictEqual(completions, ['complete']);
  assert.deepStrictEqual(scriptOf(harness.script).map(entry => entry[0]),
    ['applyNodePositions', 'onPositionsApplied']);

  // A layout whose result never arrives leaves the flag UP — pinned through a name the dispatcher rejects,
  // which throws after the flag is set and before any completion.
  const stuck = fullOrchestrator();
  assert.throws(() => stuck.orchestrator.layout('nonsense', {}, () => {}, () => {}), /name is not valid/);
  assert.strictEqual(stuck.orchestrator.isLayingOut(), true, 'still laying out, as far as it knows');

  // And `options` is defaulted to `{}`, so a caller passing nothing does not crash the dispatcher.
  const bare = fullOrchestrator();
  bare.orchestrator.layout('tweak', undefined, () => 'delay', () => {});
  await settled();
  assert.deepStrictEqual(scriptOf(bare.script).map(entry => entry[0]),
    ['applyNodePositions', 'onPositionsApplied']);
}
{
  // `tightness` is threaded into the metrics the LAYOUT measures with — a third argument to the metrics
  // factory, which is what makes labels count toward a node's layout size. Observable as a different
  // arrangement at the same tightness option.
  const withTightness = fullOrchestrator();
  withTightness.orchestrator.layout(
    'tweak', { consistent: true, tightness: 5 }, () => 'd', () => {},
  );
  await settled();
  const applied = scriptOf(withTightness.script).find(entry => entry[0] === 'applyNodePositions');
  assert.ok(applied, 'the tweak completed and applied positions');
  assert.deepStrictEqual(Object.keys(applied[1]).sort(),
    ['a', 'b', 'combo', 'ghost', 'notANode'], 'over the top-level nodes only');
}
{
  // `overrides` SEED THE NEXT LAYOUT from the previous result, so a re-layout starting before the last one
  // finished begins where the last was heading rather than where the nodes currently are.
  //
  // `lastResult` is cleared by `finish`, which the fit animation owns — and this harness's fit stub never
  // calls it. So a first run WITH a fit leaves the seed in place while one without a fit clears it, and the
  // second run's arrangement differs between the two.
  const twoRuns = async (firstOptions, runDelay) => {
    const harness = fullOrchestrator();
    // The first run is ANIMATED, so it never writes positions to the model — the only thing carrying the
    // first result forward is `lastResult`.
    const base = { consistent: true, tightness: 5, animate: true };
    harness.orchestrator.arrange(
      'grid', ['a', 'b'], { ...base, ...firstOptions },
      (duration, onDone) => { if (runDelay) onDone(); return 'd'; }, () => {},
    );
    await settled();
    // The second run arranges `a` ALONE and centres it on where it already is — so its result is exactly the
    // position the structure handed in, which is the seed when there is one and the model otherwise.
    harness.orchestrator.arrange(
      'grid', ['a'], { consistent: true, tightness: 5, animate: false, position: 'average' },
      () => 'd', () => {},
    );
    await settled();
    return scriptOf(harness.script).filter(entry => entry[0] === 'applyNodePositions');
  };
  // A fit animation owns the completion, and this stub never runs it — so `finish` never runs and the seed
  // survives into the next layout.
  const seeded = await twoRuns({ fit: true }, false);
  // Without a fit the delay animation owns it, and this stub does run it — so `finish` clears the seed.
  const cleared = await twoRuns({}, true);
  assert.strictEqual(seeded.length, 1, 'the animated first run applies nothing to the model');
  assert.strictEqual(cleared.length, 1);
  assert.notDeepStrictEqual(
    seeded[0][1], cleared[0][1],
    'the second run differs: only one of them was seeded from the retained result',
  );
}
{
  // `lastResult` is cleared by `finish` ONLY IF it is still the result that handler owns. A newer layout may
  // have replaced it while the older animation ran, and clearing that would lose the newer seed.
  //
  // Staged: run 1 animated, its delay callback captured but not run; run 2 animated, which replaces the seed;
  // then run 1's callback fires late. The seed must survive, so run 3 is still seeded.
  const positionsAfterLateFinish = async () => {
    const harness = fullOrchestrator();
    const animated = { consistent: true, tightness: 5, animate: true };
    let lateFinish;
    harness.orchestrator.arrange(
      'grid', ['a', 'b'], { ...animated }, (duration, onDone) => { lateFinish = onDone; return 'd'; },
      () => {},
    );
    await settled();
    // A second, newer layout. Its own delay callback is dropped, so only run 1's is outstanding.
    harness.orchestrator.arrange('circle', ['a', 'b'], { ...animated }, () => 'd', () => {});
    await settled();
    // Run 1's animation finally ends, long after run 2 replaced the seed.
    lateFinish();
    harness.orchestrator.arrange(
      'grid', ['a'], { consistent: true, tightness: 5, animate: false, position: 'average' },
      () => 'd', () => {},
    );
    await settled();
    return scriptOf(harness.script).filter(entry => entry[0] === 'applyNodePositions')[0][1].a;
  };
  const seededByRunTwo = await positionsAfterLateFinish();
  // Run 2 was a `circle` of a and b, which does not leave `a` where the model has it — so the seed survived.
  assert.notDeepStrictEqual(seededByRunTwo, [0, 0], 'not the model position, so a seed was still in place');
  assert.deepStrictEqual(seededByRunTwo, [50, 31.2125], 'and it is run 2\'s circle position for `a`');
}

/* ------------------------------------------------------------------ componentFactory ------------ */

/** A DOM-ish element: `nodeType 1` is what `isDomElement` falls back to across frames. */
const fakeElement = (id, width = 0, height = 0) => ({
  id,
  nodeType: 1,
  parentNode: { nodeType: 1 },
  clientWidth: width,
  clientHeight: height,
  style: { width: '400px', height: '300px' },
});

/** Only the two document methods this pipeline touches. */
const knownElements = {};
globalThis.document = {
  getElementById: id => knownElements[id] || null,
  createElement: () => ({ getContext: () => ({}) }),
};

{
  // `instanceof HTMLElement` cannot be relied on alone — an element from another document or frame has a
  // different constructor — so `nodeType === 1` is the fallback that actually does the work here.
  assert.strictEqual(isDomElement({ nodeType: 1 }), true);
  assert.strictEqual(isDomElement({ nodeType: 3 }), false, 'a text node is not an element');
  assert.strictEqual(isDomElement(null), false);
  assert.strictEqual(isDomElement('div'), false);
  assert.strictEqual(isDomElement(undefined), false);
}
{
  assert.match(missingElementError('gone').message, /No element with id "gone" exists in the DOM/);
  assert.throws(() => throwMissingElement('gone'), /id "gone"/);

  // The callback form reports rather than throwing, because it predates the promise API.
  const seen = [];
  reportMissingElement('gone', error => seen.push(error));
  assert.strictEqual(seen.length, 1);
  assert.match(seen[0].message, /id "gone"/);
}
{
  // A BARE STRING is the id, and with neither `container` nor `element` the id is looked up in the document
  // and that element is replaced.
  knownElements.host = fakeElement('host');
  const normalised = normaliseDefinition('host');
  assert.strictEqual(normalised.id, 'host');
  assert.strictEqual(normalised.type, 'chart', 'default type');
  assert.strictEqual(normalised.elementToReplace, knownElements.host);
  assert.strictEqual(normalised.containerElement, undefined);
}
{
  // The definition may itself BE the element to replace, and it is stamped with the resolved id.
  const element = fakeElement('own-id');
  const normalised = normaliseDefinition(element);
  assert.strictEqual(normalised.elementToReplace, element);
  assert.strictEqual(normalised.id, 'own-id', 'the element\'s own id wins over generating one');

  // With no id anywhere, one is generated — and stamped onto the element.
  const anonymous = fakeElement(undefined);
  const generated = normaliseDefinition({ element: anonymous });
  assert.ok(generated.id, 'an id was generated');
  assert.strictEqual(anonymous.id, generated.id);

  // On the definition-IS-the-element path the id is stamped back onto that element too, so the element the
  // component replaces carries the id it is registered under.
  const bare = fakeElement(undefined);
  const bareNormalised = normaliseDefinition(bare);
  assert.strictEqual(bare.id, bareNormalised.id, 'the element itself is stamped');
  assert.ok(bareNormalised.id, 'and an id was generated for it');

  // And the type is FORCED back to the default on that path, whatever property the element happens to carry
  // — a real DOM element can have its own `type` (an `<input>` does).
  const typedElement = fakeElement('typed');
  typedElement.type = 'timebar';
  assert.strictEqual(normaliseDefinition(typedElement).type, 'chart',
    'an element\'s own `type` is not a component type');
  // Whereas a definition OBJECT wrapping an element keeps its declared type.
  assert.strictEqual(
    normaliseDefinition({ element: fakeElement('wrapped'), type: 'timebar' }).type, 'timebar',
  );
}
{
  // CONTAINER vs ELEMENT are mutually exclusive positioning modes, and the combinations that cannot mean
  // anything are rejected rather than resolved arbitrarily.
  assert.throws(
    () => normaliseDefinition({ id: 'x', element: fakeElement('e') }),
    /please pass only one/,
  );
  assert.throws(
    () => normaliseDefinition({ element: 'not-an-element' }),
    /must pass a DOM element/,
  );
  assert.throws(() => normaliseDefinition({ container: 'nowhere' }), /Container not found/);
  // A DETACHED container cannot contain anything visible.
  assert.throws(
    () => normaliseDefinition({ container: { nodeType: 1 } }),
    /Container not found/,
  );
}
{
  // `null` is allowed through deliberately, as "no container" — and it takes the container path, so the
  // duplicate-id check applies.
  const normalised = normaliseDefinition({ id: 'nulled', container: null });
  assert.strictEqual(normalised.containerElement, null);
  assert.strictEqual(normalised.elementToReplace, null, 'nothing is replaced on the container path');

  // The duplicate check exists only on the container path: on the replace path the element itself identifies
  // the target, so a reused id is not ambiguous.
  publicCharts.taken = {};
  assert.throws(
    () => normaliseDefinition({ id: 'taken', container: null }),
    /already exists/,
  );
  knownElements.taken = fakeElement('taken');
  assert.ok(normaliseDefinition({ id: 'taken' }), 'but the replace path allows it');
  delete publicCharts.taken;
}
{
  // A real container element is resolved by id through the document.
  knownElements.box = fakeElement('box');
  const normalised = normaliseDefinition({ id: 'inside', container: 'box' });
  assert.strictEqual(normalised.containerElement, knownElements.box);
}
{
  // PRESERVED DEFECT (GAPS §5): a detached element to replace throws with the id omitted, so the message
  // reads `id "undefined"`. Only the wording differs — an error is thrown either way — so it is left as
  // found, and pinned here so a "fix" is a deliberate choice.
  const detached = { id: 'detached', nodeType: 1 };
  assert.throws(() => normaliseDefinition({ element: detached }), /id "undefined"/);
}
{
  // Size comes from the element the component will occupy, falling back to the INLINE STYLE when
  // `clientWidth` is 0 — which is what a detached or `display:none` element reports.
  const captured = [];
  const definition = normaliseDefinition({ element: fakeElement('sized') });
  createOne(definition, () => {}, (def, width, height) => {
    captured.push([width, height]);
  });
  assert.deepStrictEqual(captured, [[400, 300]], 'read back from style when clientWidth is 0');

  const measured = normaliseDefinition({ element: fakeElement('measured', 640, 480) });
  createOne(measured, () => {}, (def, width, height) => captured.push([width, height]));
  assert.deepStrictEqual(captured[1], [640, 480], 'a measured element wins');
}
{
  // When a definition has BOTH — reachable, since the container path never runs the element guards — the
  // CONTAINER is measured, because that is the element the component will occupy.
  knownElements.bothbox = fakeElement('bothbox', 800, 90);
  const definition = normaliseDefinition({
    id: 'both', container: 'bothbox', element: fakeElement('inner', 12, 34),
  });
  assert.strictEqual(definition.containerElement, knownElements.bothbox);
  assert.notStrictEqual(definition.elementToReplace, null, 'the element is also recorded');
  assert.strictEqual(definition.elementToReplace.clientWidth, 12, 'and it is the inner element');
  const captured = [];
  createOne(definition, () => {}, (def, width, height) => captured.push([width, height]));
  assert.deepStrictEqual(captured, [[800, 90]], 'the container is measured, not the replaced element');
}
{
  // An error from the low-level creator is reported SYNCHRONOUSLY, while success is deferred to the next
  // frame so callers never see a synchronous return.
  const order = [];
  const definition = normaliseDefinition({ element: fakeElement('failing') });
  createOne(definition, error => order.push(`error:${error}`), (def, w, h, finish) => finish('boom'));
  order.push('after');
  assert.deepStrictEqual(order, ['error:boom', 'after'], 'failure is not deferred');

  // And the error path RETURNS: no second, deferred success report follows it.
  await settled();
  assert.deepStrictEqual(order, ['error:boom', 'after'], 'reported exactly once');
}
{
  // Success is DEFERRED to the next frame, so a caller never sees the callback run before `createOne` returns.
  const order = [];
  const definition = normaliseDefinition({ element: fakeElement('deferred') });
  const component = { tag: 'built' };
  createOne(definition, (error, built) => order.push([error, built]),
    (def, w, h, finish) => finish(null, component));
  assert.deepStrictEqual(order, [], 'nothing yet');
  await settled();
  assert.deepStrictEqual(order, [[null, component]], 'reported once, on a later frame');
}
{
  // Options are applied before success is reported, because applying them is asynchronous — and success is
  // reported exactly once, after the promise settles.
  const applied = [];
  const definition = normaliseDefinition({ element: fakeElement('opts'), options: { a: 1 } });
  const reported = [];
  const component = {
    options: (value) => {
      applied.push(value);
      return Promise.resolve();
    },
  };
  createOne(definition, (error, built) => reported.push([error, built]),
    (def, w, h, finish) => finish(null, component));
  assert.deepStrictEqual(applied, [{ a: 1 }]);
  assert.deepStrictEqual(reported, [], 'not before the options settle');
  await settled();
  assert.deepStrictEqual(reported, [[null, component]], 'once, not twice');
}
{
  // PRESERVED DEFECT (GAPS §5): when `options()` returns a NON-THENABLE the success callback is never
  // invoked and the caller waits forever. Reachable only if a component's `options` stops returning a
  // promise. Pinned so a "tidy" here is a deliberate choice.
  const definition = normaliseDefinition({ element: fakeElement('sync-opts'), options: { a: 1 } });
  const reported = [];
  createOne(definition, (error, built) => reported.push([error, built]),
    (def, w, h, finish) => finish(null, { options: () => ({ done: true }) }));
  await settled();
  assert.deepStrictEqual(reported, [], 'the caller is never told');
}
{
  // With no options there is nothing to wait on, so success goes straight to the deferred report.
  const definition = normaliseDefinition({ element: fakeElement('no-opts') });
  const reported = [];
  createOne(definition, (error, built) => reported.push([error, built]),
    (def, w, h, finish) => finish(null, { options: () => { throw new Error('not called'); } }));
  await settled();
  assert.strictEqual(reported.length, 1);
  assert.strictEqual(reported[0][0], null);
}
{
  // CORRUPTIONS FIXED (GAPS §2), two sites: both calls driving the sequence had been replaced by a call on
  // the definitions ARRAY, so `create` threw immediately and could never create anything. Components are
  // created ONE AT A TIME, each waiting for the previous, because creation measures the DOM and may insert
  // elements. The order of the results is the order of the definitions.
  const order = [];
  const result = await create(
    [{ element: fakeElement('first') }, { element: fakeElement('second') }],
    (definition, width, height, finish) => {
      order.push(definition.id);
      finish(null, { id: definition.id });
    },
  );
  assert.deepStrictEqual(order, ['first', 'second'], 'sequential, not parallel');
  assert.deepStrictEqual(result, [{ id: 'first' }, { id: 'second' }], 'an array in, an array out');
}
{
  // A single definition resolves to the component itself rather than a one-element array.
  const single = await create(
    { element: fakeElement('solo') },
    (definition, width, height, finish) => finish(null, { id: definition.id }),
  );
  assert.deepStrictEqual(single, { id: 'solo' });
}
{
  // Validation happens before anything is built: an empty list, a bad type, and a normalisation failure all
  // reject rather than throwing or half-creating.
  let built = 0;
  const creator = (definition, width, height, finish) => { built += 1; finish(null, {}); };

  await assert.rejects(create([], creator), /No definition passed/);
  await assert.rejects(create({ type: 'spreadsheet' }, creator), /type of component .* is not valid/);
  // EVERY definition must be valid, not just one of them: a mixed list is rejected whole.
  await assert.rejects(
    create([{ element: fakeElement('mixed'), type: 'chart' }, { type: 'spreadsheet' }], creator),
    /type of component .* is not valid/,
  );
  await assert.rejects(create({ id: 'nowhere-at-all' }, creator), /No element with id/);
  assert.strictEqual(built, 0, 'nothing was built on any failure path');

  // `null` and `undefined` types are accepted as "unspecified" and default to chart.
  const typed = await create(
    { element: fakeElement('nulltype'), type: null },
    (definition, width, height, finish) => finish(null, { type: definition.type }),
  );
  assert.strictEqual(typed.type, 'chart');

  // `'timebar'` is the other accepted type, so the valid-type table has two live entries.
  const bar = await create(
    { element: fakeElement('bartype'), type: 'timebar' },
    (definition, width, height, finish) => finish(null, { type: definition.type }),
  );
  assert.strictEqual(bar.type, 'timebar');
}
{
  // An error surfacing from the creator mid-sequence rejects the whole promise, so a partial batch is never
  // resolved.
  await assert.rejects(
    create(
      [{ element: fakeElement('ok1') }, { element: fakeElement('bad') }],
      (definition, width, height, finish) => (
        definition.id === 'bad' ? finish(new Error('second failed')) : finish(null, {})
      ),
    ),
    /second failed/,
  );
}
{
  // The legacy entry point has two arities: without a size the element is measured, with one the given
  // numbers win — and they are coerced, since they arrive from an untyped argument list.
  knownElements.legacy = fakeElement('legacy', 111, 222);
  const captured = [];
  const definitions = [];
  createChart(['legacy', () => {}], (definition, width, height) => {
    definitions.push(definition);
    captured.push([width, height]);
  });
  assert.deepStrictEqual(captured[0], [111, 222], 'measured');

  // The whole synthesised definition, since this is the only shape the legacy path ever builds: the located
  // element is the one being REPLACED, there is no container, and no options.
  assert.deepStrictEqual(definitions[0], {
    id: 'legacy',
    type: 'chart',
    options: undefined,
    elementToReplace: knownElements.legacy,
    containerElement: undefined,
  });

  createChart(['legacy', '50', '60', () => {}], (definition, width, height) => {
    captured.push([width, height]);
  });
  assert.deepStrictEqual(captured[1], [50, 60], 'given, and coerced to numbers');
}
{
  // A missing element is REPORTED through the callback rather than thrown, and zero arguments throws — the
  // one case where there is nothing to report to.
  const seen = [];
  createChart(['absent', error => seen.push(error)], () => {
    throw new Error('must not be called');
  });
  assert.match(seen[0].message, /id "absent"/);
  createChart(['absent', 200, 100, error => seen.push(error)], () => {});
  assert.strictEqual(seen.length, 2, 'reported on the explicit-size path too');
  assert.throws(() => createChart([], () => {}), /zero arguments/);
}

/* ------------------------------------------------------------------ componentInstantiation ------ */
{
  // A built component is registered in BOTH registries and given a callback that removes it from both, so it
  // can unregister itself when destroyed rather than being reaped from outside.
  let unregister;
  const built = {
    publicApi: {},
    privateApi: { privateSetRemoveComponentReference: (fn) => { unregister = fn; } },
  };
  const seen = [];
  instantiateComponent(
    { id: 'reg' }, 10, 20, true, false, (error, component) => seen.push([error, component]),
    () => built,
  );

  assert.strictEqual(publicCharts.reg, built.publicApi);
  assert.strictEqual(privateCharts.reg, built.privateApi);
  // The renderer flags are stamped on the public API, not passed to the builder's result.
  assert.strictEqual(publicCharts.reg.webgl, true);
  assert.strictEqual(publicCharts.reg.canvas, true, 'canvas is always true, even under WebGL');
  assert.deepStrictEqual(seen, [[null, built.publicApi]]);

  unregister();
  assert.ok(!('reg' in publicCharts) && !('reg' in privateCharts), 'it removes itself from both');
}
{
  // The builder is given the size and the ambient configuration in a fixed argument order, which is the
  // whole contribution of this function.
  const captured = [];
  instantiateComponent(
    { id: 'args' }, 33, 44, false, true, () => {},
    (...args) => {
      captured.push(args);
      return { publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } };
    },
  );
  assert.strictEqual(captured[0][1], 33, 'width third');
  assert.strictEqual(captured[0][2], 44, 'height fourth');
  assert.strictEqual(captured[0][4], false, 'useWebgl');
  assert.strictEqual(captured[0][5], true, 'forceWebgl');
  delete publicCharts.args;
  delete privateCharts.args;
}
{
  // PRESERVED FRAGILITY (GAPS §5): when the builder throws, the error goes to the callback and the function
  // returns — so WITH a callback nothing is registered and no TypeError escapes. The WebGL fallback in
  // `createComponent` depends on that TypeError, which means in practice the fallback never engages, because
  // the whole pipeline passes a callback. Pinned in both directions.
  const seen = [];
  instantiateComponent(
    { id: 'boom' }, 1, 1, true, false, error => seen.push(error),
    () => { throw new Error('builder failed'); },
  );
  assert.strictEqual(seen.length, 1);
  assert.match(seen[0].message, /builder failed/);
  assert.ok(!('boom' in publicCharts), 'nothing registered');

  // Without a callback the catch swallows the error and execution falls through to a lookup on nothing
  // registered — a TypeError, which is the only thing the fallback can ever see.
  assert.throws(
    () => instantiateComponent({ id: 'boom2' }, 1, 1, true, false, undefined, () => {
      throw new Error('builder failed');
    }),
    TypeError,
  );
}
{
  // Zero or missing dimensions fall back to 100 in each direction independently, so a component in an
  // unmeasured element still gets a usable size.
  const captured = [];
  const builder = (definition, width, height) => {
    captured.push([width, height]);
    return { publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } };
  };
  renderingMode('canvas');
  createComponent({ id: 'sized', type: 'chart' }, 0, 0, () => {}, builder);
  createComponent({ id: 'sized', type: 'chart' }, 640, 0, () => {}, builder);
  assert.deepStrictEqual(captured[0], [100, 100]);
  assert.deepStrictEqual(captured[1], [640, 100], 'only the missing dimension is defaulted');
}
{
  // Under `'canvas'` mode WebGL is never attempted, whatever the capability probe says — and any existing
  // component under the id is dropped first, so recreating in place does not leave the old one registered.
  renderingMode('canvas');
  publicCharts.reused = { stale: true };
  privateCharts.reused = { stale: true };
  const seen = [];
  createComponent(
    { id: 'reused', type: 'chart' }, 10, 10, (error, component) => seen.push([error, component]),
    () => ({ publicApi: { fresh: true }, privateApi: { privateSetRemoveComponentReference: () => {} } }),
  );
  assert.strictEqual(publicCharts.reused.fresh, true, 'the fresh component replaced the stale one');
  assert.strictEqual(publicCharts.reused.stale, undefined);
  assert.strictEqual(publicCharts.reused.webgl, false, 'canvas mode means no WebGL');
  assert.strictEqual(seen[0][0], null);
  assert.strictEqual(seen.length, 1, 'the canvas branch returns; it does not also report a failure');
  delete publicCharts.reused;
  delete privateCharts.reused;
}
{
  // `forgetChart` runs FIRST, unconditionally — so a failed recreate still leaves the id unregistered rather
  // than leaving the previous component in place under a name whose component no longer exists.
  renderingMode('canvas');
  publicCharts.gone = { stale: true };
  privateCharts.gone = { stale: true };
  const seen = [];
  createComponent({ id: 'gone', type: 'chart' }, 10, 10, error => seen.push(error), () => {
    throw new Error('builder failed');
  });
  assert.ok(!('gone' in publicCharts), 'the stale public entry was dropped before building');
  assert.match(seen[0].message, /builder failed/);
  delete privateCharts.gone;
}
{
  // AUTO mode with the capability probe passing takes the WebGL path: `useWebgl` true is passed to the
  // builder and stamped on the component, while `forceWebgl` stays false.
  resetWebglProbe();
  assert.strictEqual(webglSupported(), true, 'the probe passes outside a browser');
  renderingMode('auto');
  const captured = [];
  createComponent({ id: 'gl', type: 'chart' }, 10, 10, () => {}, (...args) => {
    captured.push(args);
    return { publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } };
  });
  assert.strictEqual(captured.length, 1, 'built once, no fallback');
  assert.strictEqual(captured[0][4], true, 'useWebgl');
  assert.strictEqual(captured[0][5], false, 'not forced in auto mode');
  assert.strictEqual(publicCharts.gl.webgl, true);
  delete publicCharts.gl;
  delete privateCharts.gl;

  // `'force-webgl'` sets the forced flag, which is what turns a WebGL failure into a throw.
  renderingMode('force-webgl');
  const forced = [];
  createComponent({ id: 'glf', type: 'chart' }, 10, 10, () => {}, (...args) => {
    forced.push(args);
    return { publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } };
  });
  assert.strictEqual(forced[0][4], true, 'useWebgl');
  assert.strictEqual(forced[0][5], true, 'forceWebgl');
  delete publicCharts.glf;
  delete privateCharts.glf;
  renderingMode('canvas');
  resetWebglProbe();
}
{
  // The WebGL FALLBACK, and the only way to reach it: no callback, so `instantiateComponent`'s catch
  // swallows the builder error and the fall-through lookup raises the TypeError this catch needs. The retry
  // is canvas (`useWebgl` false), WebGL is disabled for the rest of the session, and the function then
  // RETURNS rather than also running the canvas branch.
  resetWebglProbe();
  renderingMode('auto');
  const attempts = [];
  createComponent({ id: 'fb', type: 'chart' }, 10, 10, undefined, (...args) => {
    attempts.push(args[4]);
    if (args[4]) throw new Error('no GPU');
    return { publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } };
  });
  assert.deepStrictEqual(attempts, [true, false], 'WebGL then canvas, exactly twice');
  assert.strictEqual(publicCharts.fb.webgl, false, 'the fallback component is a canvas one');
  assert.strictEqual(webglSupported(), false, 'and WebGL is ruled out for the session');
  delete publicCharts.fb;
  delete privateCharts.fb;

  // Forced, the same failure is RETHROWN instead: the caller asked for WebGL and needs to know.
  resetWebglProbe();
  renderingMode('force-webgl');
  const forcedAttempts = [];
  assert.throws(
    () => createComponent({ id: 'fbf', type: 'chart' }, 10, 10, undefined, (...args) => {
      forcedAttempts.push(args[4]);
      throw new Error('no GPU');
    }),
    TypeError,
  );
  assert.deepStrictEqual(forcedAttempts, [true], 'no canvas retry when forced');
  assert.strictEqual(webglSupported(), true, 'and WebGL is NOT disabled on the forced path');
  renderingMode('canvas');
  resetWebglProbe();
}
{
  // A non-chart type is never eligible for WebGL even in auto mode, since the flag is `mode !== 'canvas' &&
  // type === 'chart'`.
  renderingMode('auto');
  createComponent(
    { id: 'bar', type: 'timebar' }, 10, 10, () => {},
    () => ({ publicApi: {}, privateApi: { privateSetRemoveComponentReference: () => {} } }),
  );
  assert.strictEqual(publicCharts.bar.webgl, false);
  delete publicCharts.bar;
  delete privateCharts.bar;
  renderingMode('canvas');
}
{
  // With no canvas support at all the failure is reported as a BARE STRING rather than an Error, matching
  // the artifact — a caller doing `error.message` gets `undefined`, which is worth knowing.
  const realCreateElement = globalThis.document.createElement;
  globalThis.document.createElement = () => ({});
  const seen = [];
  createComponent({ id: 'nocanvas', type: 'chart' }, 10, 10, error => seen.push(error), () => {
    throw new Error('must not be built');
  });
  assert.strictEqual(seen[0], 'Could not create HTML5 canvas.');
  assert.strictEqual(typeof seen[0], 'string');
  globalThis.document.createElement = realCreateElement;
}

/* --------------------------------------------------- layoutOrchestrator: an ENGINE layout ------- */

/** The positions an engine layout applied, rounded so the assertion is on geometry not on bit noise. */
const lensPlacement = (script) => {
  const entry = script.find(step => step[0] === 'applyNodePositions');
  return Object.fromEntries(Object.entries(entry[1]).map(
    ([id, [x, y]]) => [id, [Number(x.toFixed(6)), Number(y.toFixed(6))]],
  ));
};

/**
 * Runs `orchestrator.layout` — not `arrange` — through to the applied positions.
 *
 * `'lens'` is one of the two ENGINE layouts, and it is the reason this exists. `layout` builds its metrics as
 * `createNodeMetrics(cache, nodes, settings.tightness)`, and that third argument lands in `includeLabels`,
 * which is forwarded only by `metrics.bodyRadius` — as `nodeBodyRadius`'s `tightness`. Of the layouts the
 * orchestrator can drive, only the engine ones read `bodyRadius` at all: it becomes
 * `LayoutProperty.radius` in the property bag, and `src/lens.js` is what evaluates it. So the argument is dead
 * on `'tweak'` and on the `arrange` path, and this is the seam that makes it live.
 *
 * `consistent: true` pins the engine's seed, so the result is reproducible to the bit.
 */
const runLensLayout = async (tightness) => {
  const harness = fullOrchestrator();
  const completions = [];
  harness.orchestrator.layout(
    'lens', { consistent: true, tightness, animate: false },
    (duration, onDone) => 'delay', () => completions.push('complete'),
  );
  await settled();
  return { ...harness, completions };
};
{
  // TIGHTNESS 10, where the body-radius blend is at its maximum: `nodeBodyRadius` interpolates from the larger
  // half-extent towards the mean of the two, over tightness 3..8, and every widget body here is a NON-SQUARE
  // rectangle, so the blend actually moves the radius. Drop the argument and the radii revert to the
  // tightness-5 blend of 0.2, which moves every node the engine places.
  const tight = await runLensLayout(10);
  assert.deepStrictEqual(tight.completions, ['complete'], 'the engine layout completed');
  assert.deepStrictEqual(lensPlacement(tight.script), {
    a: [17.192517, 3.227173],
    b: [-2.25026, 15.125013],
    combo: [-9.491087, -12.041326],
    ghost: [-22.212141, 9.709477],
    notANode: [16.760971, -16.020338],
  }, 'the lens placement at tightness 10, which reads `bodyRadius` and so reads the third argument');

  // Reproducible, which is what makes the snapshot above legitimate rather than lucky.
  const again = await runLensLayout(10);
  assert.deepStrictEqual(lensPlacement(again.script), lensPlacement(tight.script));

  // Tightness 5 is where the argument goes dead TWICE OVER, which is why the fixture above uses 10. It is
  // `nodeBodyRadius`'s own default, so passing it and passing nothing are the same call; and it maps to a
  // lens attenuation of 0, at which the engine's own size blend is 1 and `initializeVertexState` takes the
  // circumcircle radius instead of `bodyRadius` altogether. Pinned so that is documented rather than assumed.
  const middling = await runLensLayout(5);
  assert.deepStrictEqual(lensPlacement(middling.script), {
    a: [47.051309, 3.16207],
    b: [-1.566587, 40.991872],
    combo: [-28.597819, -29.648001],
    ghost: [-58.042062, 31.372855],
    notANode: [41.155159, -45.878797],
  }, 'tightness 5 is the default the mutant would fall back to');
  assert.notDeepStrictEqual(lensPlacement(middling.script), lensPlacement(tight.script));
}

console.log('suite-layout-infra: all assertions passed');
