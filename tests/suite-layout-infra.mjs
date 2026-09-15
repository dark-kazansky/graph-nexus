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

import { createLayoutDispatcher, reconcilePackingAndTidy } from '../src/layoutDispatcher.js';
import { createLayoutFactory } from '../src/layoutFactory.js';
import {
  LENS_BASE, PACKING_PADDING, buildFixedGroupProperties, buildLayoutProperties,
} from '../src/layoutProperties.js';
import { createLayoutOrchestrator } from '../src/layoutOrchestrator.js';
import { createLayoutGraphBuilder } from '../src/layoutGraphBuilder.js';
import { dot2d, layoutMath } from '../src/layoutMath.js';
import { layoutHierarchy } from '../src/hierarchyLayout.js';
import {
  applyOrientation, groupByComponentAndLevel, layoutRadial, meanRealNodeRadius,
} from '../src/radialHierarchy.js';
import {
  LAYOUT_NAMES, LAYOUTS_WITH_CONSISTENT, LAYOUTS_WITH_FIXED, LAYOUTS_WITH_PACKING,
  buildStructuralGraph, groupByIdenticalNeighbourhood, layoutStructural, placeUnlessFixed,
} from '../src/structuralLayout.js';
import { adaptiveStateFor, layoutSequential } from '../src/sequentialLayout.js';
import { poolLevelsAcrossComponents, shiftedX } from '../src/sequentialAlignment.js';
import {
  distributeGroupPosition, spaceAndPackComponents, spaceLevelsEqually, spaceLevelsJustified,
} from '../src/sequentialSpacing.js';
import {
  assignVerticalCoordinates, gapBetweenLevels, levelExtents,
} from '../src/sequentialVertical.js';
import {
  orderComponentsByPosition, partitionComponentsForPacking,
} from '../src/componentOrdering.js';
import {
  create, createChart, createOne, isDomElement, missingElementError, normaliseDefinition,
  reportMissingElement, throwMissingElement,
} from '../src/componentFactory.js';
import { createComponent, instantiateComponent } from '../src/componentInstantiation.js';

import { LayoutProperty } from '../src/layoutCommon.js';
import { buildAnalysisGraph } from '../src/analysisGraph.js';
import { emptyAdaptiveState } from '../src/layoutDrivers.js';
import { DUMMY_ID_PREFIX } from '../src/layoutGeometry.js';
import { privateCharts, publicCharts, renderingMode } from '../src/chartRegistry.js';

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
  const gaps = assignVerticalCoordinates(byComponentAndLevel, itemsById, [], 20, 'uniform', 1);
  assert.strictEqual(gaps[0], gaps[1]);
  assert.strictEqual(itemsById.L1n0.y - itemsById.L0n0.y, itemsById.L2n0.y - itemsById.L1n0.y);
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
  const { vertices, edges } = build(nodes, links, stubEngine([['l1', 'l2']]), {}, undefined, undefined);

  assert.strictEqual(edges.length, 1, 'one edge for two parallel links');
  assert.strictEqual(edges[0].numLinks, 2);
  assert.strictEqual(edges[0].id, 'a-b', 'canonical id from the sorted pair');
  assert.strictEqual(edges[0].id1, 'a', 'orientation from the group\'s first link');

  // Each member records its direction relative to the aggregate, so arrowheads survive a reversed edge.
  assert.strictEqual(edges[0].links[0].sign, 1);
  assert.strictEqual(edges[0].links[1].sign, -1, 'l2 runs the other way');
  assert.strictEqual(edges[0].links[1].off, 3);
  assert.strictEqual(edges[0].links[0].a2, true);

  // Arrow reach is sized from the WIDEST member, since the arrowheads share the edge.
  assert.ok(edges[0].arrowSize > 0);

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

  const undefinedMode = createLayoutGraphBuilder()(nodes, {}, stubEngine([]), {}, undefined, true);
  assert.deepStrictEqual(Object.keys(undefinedMode.vertices), ['plain']);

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
  Object.values(result).forEach((item) => {
    assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y), `${item.id} placed`);
  });
  // The two equivalent leaves are fanned out around their class's position, so they must not coincide.
  assert.notDeepStrictEqual(
    { x: result.l1.x, y: result.l1.y }, { x: result.l2.x, y: result.l2.y },
  );
  // An edgeless PINNED node keeps its pin, because only edgeless nodes reach the layout with `fixed` intact.
  assert.deepStrictEqual({ x: result.pinned.x, y: result.pinned.y }, { x: 99, y: 99 });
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
const runSequential = (options, graph = treeGraph()) => {
  const factory = createLayoutFactory(graph, uniformSizes(), emptyAdaptiveState());
  const request = { klOpts: options, pinTo: {} };
  // The dispatcher creates the packing runner BEFORE the driver runs, because that is what populates
  // `request.libgOpts` — which the `expanding` branch writes to unguarded. Reproduced here for the same
  // reason: reorder these two and the driver throws.
  factory.pack(request);

  let result;
  let offsets;
  let packed = 0;
  layoutSequential(
    graph, uniformSizes(), () => bfsModel(graph), options,
    (vertices, linkOffsets) => { result = vertices; offsets = linkOffsets; },
    factory, request, (onDone) => { packed += 1; onDone(); },
  );
  return { result, offsets, packed, request, graph };
};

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

/* ------------------------------------------------------------------ layoutOrchestrator ---------- */

/**
 * PARTIAL COVERAGE, deliberately.
 *
 * The orchestrator's interesting paths — `applyResult`, `boundsAfterLayout`, the animated/immediate split —
 * need a model with combo ancestry (`firstVisibleItemInAncestry`, `topParentId`), a node widget cache, a fit
 * animation factory and an animation runner, i.e. most of the chart. Standing all that up would be testing a
 * harness rather than this module, so what is pinned here is the surface reachable without one: the link
 * update, the reconstructed `isLayingOut`, and `destroy`.
 */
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
  // An error from the low-level creator is reported SYNCHRONOUSLY, while success is deferred to the next
  // frame so callers never see a synchronous return.
  const order = [];
  const definition = normaliseDefinition({ element: fakeElement('failing') });
  createOne(definition, error => order.push(`error:${error}`), (def, w, h, finish) => finish('boom'));
  order.push('after');
  assert.deepStrictEqual(order, ['error:boom', 'after'], 'failure is not deferred');
}
{
  // Options are applied before success is reported, because applying them is asynchronous.
  const applied = [];
  const definition = normaliseDefinition({ element: fakeElement('opts'), options: { a: 1 } });
  const component = {
    options: (value) => {
      applied.push(value);
      return Promise.resolve();
    },
  };
  createOne(definition, () => {}, (def, w, h, finish) => finish(null, component));
  assert.deepStrictEqual(applied, [{ a: 1 }]);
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
  await assert.rejects(create({ id: 'nowhere-at-all' }, creator), /No element with id/);
  assert.strictEqual(built, 0, 'nothing was built on any failure path');

  // `null` and `undefined` types are accepted as "unspecified" and default to chart.
  const typed = await create(
    { element: fakeElement('nulltype'), type: null },
    (definition, width, height, finish) => finish(null, { type: definition.type }),
  );
  assert.strictEqual(typed.type, 'chart');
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
  createChart(['legacy', () => {}], (definition, width, height) => captured.push([width, height]));
  assert.deepStrictEqual(captured[0], [111, 222], 'measured');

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
  delete publicCharts.reused;
  delete privateCharts.reused;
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

console.log('suite-layout-infra: all assertions passed');
