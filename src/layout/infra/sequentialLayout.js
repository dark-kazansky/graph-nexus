/**
 * The sequential layout driver — the entry point everything from `layerAssignment` onwards exists to serve.
 *
 * The pipeline, in order:
 *
 *   1. measure each node's extents in the layout's own axes
 *   2. assign levels, merge twins, insert dummy chains for long and same-level edges
 *   3. build the component → level index, wire up adjacency
 *   4. reduce crossings by sweeping barycenters, then by adjacent swaps
 *   5. assign coordinates, and route same-level edges around what is in their way
 *   6. apply the flow orientation, drop the synthetic nodes, and pack the components
 *
 * **One structural choice runs through the whole thing.** When packing is `'aligned'` every component is laid out
 * in a single pass so their levels line up horizontally; otherwise each component is laid out on its own and the
 * packer places the results wherever they fit. That is the `layoutTogether` flag, and it decides both how many times
 * the coordinate pass runs and whether component ordering matters.
 *
 * Refactored from the minified bundle:
 *   wb -> layoutSequential   Mb -> adaptiveStateFor
 */

import {
  applyDefaults, filterKnown, forEachValue, isFiniteNumber, isString, oneOf,
} from '../../chart/coreUtils.js';
import { DUMMY_ID_PATTERN, splitIntoComponents, clampTightness } from '../../layout-core/layoutGeometry.js';
import { componentsFromGroups } from '../../graph-core/analysisGraph.js';
import { noopLayout } from '../../layout-core/layoutCommon.js';
import { AdaptiveProxy } from '../../layout-core/layoutRunner.js';
import { assignLevels } from '../force/distanceLevels.js';
import { mergeTwins } from '../layered/twinMerging.js';
import { insertDummiesForEdges } from '../layered/dummyInsertion.js';
import {
  buildLevelStructure, initialiseLevelAdjacency, measureExtents, runSequentialCoordinates,
  SEQUENTIAL_LAYOUT_NAME,
} from '../../layout-core/sequentialStructure.js';
import { reduceCrossingsBySweeping } from '../layered/crossingSweep.js';
import {
  orderComponentsByPosition, partitionComponentsForPacking,
} from '../../graph-core/componentOrdering.js';
import {
  applyOrientationToLevels, assignInternalLinkOffsets, ORIENTATIONS, toNonNegativeNumber,
} from '../../links/internalLinkDetours.js';

/** Packing strategies this layout accepts; anything else falls back to `'aligned'`. */
const PACKING_MODES = ['adaptive', 'circle', 'rectangle', 'aligned', 'none'];

/** Tightness 5 gives a gap of 50; each step looser adds 10. */
const GAP_AT_LOOSEST = 50;
const GAP_PER_TIGHTNESS_STEP = 10;
const REFERENCE_TIGHTNESS = 5;

/**
 * Gets or creates the adaptive-layout proxy used for incremental sequential layouts.
 *
 * The proxy holds the previous run's vertex mapping, which is how a re-layout knows which nodes are new. It is
 * cached on the factory under the layout's own name so several layout types can keep separate incremental state.
 *
 * An existing proxy is **reset** rather than replaced, preserving its mapping; a fresh one is constructed. Either
 * way it is then run with no options, which is what populates `vMap`.
 *
 * `noopLayout` is passed as the inner layout because nothing is being laid out here — the proxy is wanted purely for
 * its bookkeeping.
 *
 * @param {{adaptiveState: object, state: object}} layoutFactory
 * @returns {object|null} null when the factory carries no adaptive state
 */
export function adaptiveStateFor(layoutFactory) {
  if (!layoutFactory.adaptiveState) return null;

  let proxy;

  if (layoutFactory.adaptiveState[SEQUENTIAL_LAYOUT_NAME]) {
    proxy = layoutFactory.adaptiveState[SEQUENTIAL_LAYOUT_NAME];
    proxy.reset(layoutFactory.state, noopLayout);
  } else {
    proxy = new AdaptiveProxy(layoutFactory.state, noopLayout);
    layoutFactory.adaptiveState[SEQUENTIAL_LAYOUT_NAME] = proxy;
  }

  proxy.run({});

  return proxy;
}

/**
 * Lays out a graph in levels.
 *
 * PRECONDITION, unvalidated. `options.orderBy` **must** be supplied — it is read as `settings.orderBy.property`
 * without a guard, and it is not among the defaults applied here, so omitting it throws a `TypeError`. This is the
 * fifth place in the hierarchy/sequential pipeline that requires something it does not check (GAPS §5). Left as
 * found: adding a default would invent a policy about which property to order by.
 *
 * CORRUPTION FIXED (GAPS §2), two sites at the tail of this function — see the comments at each.
 *
 * @param {{vertices: Object, edges: Array}} graph mutated throughout; synthetic nodes are removed at the end
 * @param {{box: Function}} sizes
 * @param {() => object} getModel
 * @param {object} options
 * @param {(itemsById: Object, linkOffsets: Object) => void} onComplete
 * @param {object} layoutFactory from `createLayoutFactory`: `{state, adaptiveState, pack, ...}`
 * @param {{klOpts: object, libgOpts: object}} request the layout request, mutated when `expanding` is set
 * @param {Function} runPacking packing runner: `(onComplete, onProgress) => void`
 */
export function layoutSequential(
  graph, sizes, getModel, options, onComplete, layoutFactory, request, runPacking,
) {
  const settings = applyDefaults(options, {
    top: [],
    orientation: 'down',
    spacing: 'auto',
    stretchType: 'equal',
  });

  settings.packing = oneOf(PACKING_MODES, options.packing, 'aligned');

  const model = getModel();

  // An unrecognised orientation degrades rather than throwing.
  if (ORIENTATIONS.indexOf(settings.orientation) === -1) settings.orientation = 'down';

  const itemsById = graph.vertices;
  const edges = graph.edges;

  measureExtents(itemsById, sizes, settings.orientation);

  const levelProperty = settings.level;
  const orderProperty = settings.orderBy.property;
  const orderDirection = settings.orderBy.sortBy;

  // An explicit level property supersedes root selection entirely, so roots are not resolved at all.
  const rootIds = levelProperty ? [] : filterKnown(settings.top, itemsById);

  const baseGap = GAP_AT_LOOSEST
    + GAP_PER_TIGHTNESS_STEP * (REFERENCE_TIGHTNESS - clampTightness(settings.tightness));

  /** The axis levels run along: sideways flows put levels on the y axis. */
  const axisAlongLevel = settings.orientation.match(/right|left/) ? 'y' : 'x';

  const scale = toNonNegativeNumber(options.stretch, 1);
  const stackAsGrid = settings.stacking?.arrange === 'grid';

  /** Aligned packing means every component shares one coordinate pass. */
  const layoutTogether = settings.packing === 'aligned';

  const components = splitIntoComponents(itemsById, edges);

  /** Same-level edges, collected by the dummy phase for later routing. */
  const internalLinks = [];

  /**
   * Assigns coordinates and routes internal links, for one component or for all of them.
   *
   * When `componentKey` is given the level index is narrowed to that single component, so the coordinate pass
   * cannot see the others and each component is positioned independently around its own origin.
   */
  const assignCoordinates = (componentKeys, byComponentAndLevel, boxes, offsetsOut, componentKey) => {
    const scoped = componentKey === undefined
      ? byComponentAndLevel
      : { [componentKey]: byComponentAndLevel[componentKey] };

    const levelGaps = runSequentialCoordinates(
      componentKeys, scoped, itemsById, baseGap, components,
      settings.spacing, settings.stretchType, boxes, edges, scale,
    );

    assignInternalLinkOffsets(
      internalLinks, scoped, itemsById, settings.orientation,
      baseGap, offsetsOut, levelGaps, componentKey,
    );
  };

  // A data property can pin nodes to columns. Numbers and strings only — anything else is ignored
  // rather than coerced, since a column key has to compare equal across nodes.
  if (orderProperty !== undefined) {
    forEachValue(itemsById, (item) => {
      if (!item.d) return;
      const value = item.d[orderProperty];
      if (isFiniteNumber(value) || isString(value)) item.col = value;
    });
  }

  const adaptive = adaptiveStateFor(layoutFactory);

  /** Ids added since the previous run. */
  const newNodes = {};
  let isIncremental = false;

  if (adaptive && options.mode === 'adaptive' && adaptive.vMap?.size > 0) {
    isIncremental = true;
    // A negative mapping means the node was not in the previous layout.
    for (let at = 0; at < adaptive.vMap.size; at++) {
      if (adaptive.vMap.get(at) < 0) newNodes[layoutFactory.state.vertexMap.get(at)] = true;
    }
  }

  const levelInfo = assignLevels(
    itemsById, model, components, true, rootIds, levelProperty,
  );

  /** Twins folded away; the returned map is the exclusion set for everything downstream. */
  const excluded = mergeTwins(
    itemsById, edges, sizes, axisAlongLevel, stackAsGrid, baseGap,
    isIncremental && !stackAsGrid,
  );

  insertDummiesForEdges(
    itemsById, edges, components, SEQUENTIAL_LAYOUT_NAME, internalLinks,
    excluded, false, model, levelInfo,
  );

  const byComponentAndLevel = buildLevelStructure(itemsById, edges, excluded);

  /** Detour offsets, keyed by sub-link id, handed to the caller at the end. */
  const linkOffsets = {};

  forEachValue(byComponentAndLevel, (levels, componentKey) => {
    // Incrementally, levels start ordered by the existing drawing rather than arbitrarily.
    initialiseLevelAdjacency(levels, itemsById, isIncremental ? axisAlongLevel : undefined);

    byComponentAndLevel[componentKey] = reduceCrossingsBySweeping(
      levels, itemsById, edges.length, orderDirection,
      isIncremental ? { newNodes, axisAlongLevel } : undefined,
    );

    // Laid out separately unless everything shares one pass.
    if (!layoutTogether) {
      assignCoordinates([componentKey], byComponentAndLevel, sizes, linkOffsets, Number(componentKey));
    }
  });

  const { orderedComponents, packingComponents } = isIncremental && adaptive?.vMap
    ? orderComponentsByPosition(components, axisAlongLevel, itemsById, rootIds, layoutFactory, adaptive)
    : partitionComponentsForPacking(components, itemsById, rootIds);

  if (layoutTogether) {
    assignCoordinates(orderedComponents, byComponentAndLevel, sizes, linkOffsets);
  }

  if (settings.orientation.match(/up|right|left/)) {
    applyOrientationToLevels(itemsById, byComponentAndLevel, settings.orientation);
  }

  // The synthetic nodes have served their purpose. Group pseudo-nodes have handed their positions to
  // their members, and dummies have been read back as bend points, so both are dropped before the
  // caller sees the result.
  forEachValue(itemsById, (item) => {
    if (item.group || DUMMY_ID_PATTERN.test(item.id)) delete itemsById[item.id];
  });

  if (layoutTogether) {
    const packable = componentsFromGroups(
      layoutFactory.state, packingComponents, component => Object.keys(component.vertices),
    );

    if (settings.expanding) {
      // Expanding a combo moves existing content, so the packer has to be free to rearrange.
      //
      // Note `request.libgOpts` is written here without a guard. It exists only because the dispatcher
      // calls `layoutFactory.pack(request)` — which creates it — *before* invoking this driver. Reorder
      // those two and this throws.
      request.klOpts.packing = 'adaptive';
      request.libgOpts.packing = 'adaptive';
    }

    // LOST DECLARATION (GAPS §1). The artifact assigns this to a bare `D`, which is declared nowhere in
    // the function or the module — an implicit global. Nothing reads it, and the function ends
    // immediately afterwards, so the call is kept for its side effect of positioning the components and
    // the result is discarded. Declared locally here rather than reproducing the leak.
    const packed = layoutFactory.pack(request, packable);
    void packed;
  }

  // CORRUPTION FIXED (GAPS §2). The artifact reads `r(() => i(f, R), [])`, calling the layout factory —
  // an object with `.state`, `.adaptiveState` and `.pack` — as a function. Two proofs, as elsewhere:
  //
  //  1. `runPacking`, the eighth parameter, is declared and then **never referenced anywhere in the body**.
  //     The dead-parameter form of the dead-function proof used at the other `X(t, [])` sites.
  //  2. The sibling driver `Ry` (`layoutHierarchy`) ends with exactly this shape,
  //     `runPacking(() => onComplete(itemsById, offsets))`, with one argument and not two.
  //
  // The surviving first argument is the arrow function; the trailing `[]` is the usual residue of the
  // lost argument list and is dropped.
  // Packs the components, then reports. The packing phase is part of the layout.
  runPacking(() => onComplete(itemsById, linkOffsets));
}
