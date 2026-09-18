/**
 * The structural layout: collapse structurally equivalent nodes, lay out the collapsed graph, then expand.
 *
 * Two nodes are **structurally equivalent** when they connect to exactly the same neighbours. In a graph with many
 * such nodes — a hub with fifty identical leaves, say — an ordinary force layout spends its effort separating nodes
 * that carry no distinguishing information, and the result is a hairball. This layout instead groups each
 * equivalence class into a single pseudo-node, runs the organic layout over the far smaller collapsed graph, and
 * then fans each class back out around the position its pseudo-node landed at.
 *
 * Refactored from the minified bundle:
 *   kb -> groupByIdenticalNeighbourhood   Eb -> buildStructuralGraph
 *   Ib -> placeUnlessFixed                Sb -> layoutStructural
 *   Lb/Bb/Tb/Rb -> the layout-name lists
 */

import { forEachValue, indexById } from '../../chart/coreUtils.js';
import { STYLE } from '../../core/constants.js';
import { buildAdjacencyMap } from '../../layout-core/layoutGeometry.js';
import { createUniformBox } from '../../geometry/geometry.js';
import { boundsOfCachedBoxes } from '../../layout-core/nodeMetrics.js';
import { sizeAround } from '../../layout-core/layoutSizing.js';
import { createComboConcentricLayout } from '../../combos/comboConcentricLayout.js';
import { runOrganicComponents } from '../force/organicOrchestrator.js';

/** Every layout the chart accepts. */
export const LAYOUT_NAMES = [
  'standard', 'hierarchy', 'lens', 'sequential', 'radial', 'structural', 'tweak', 'organic',
];

/** Layouts that honour the `consistent` option; others have it deleted. */
export const LAYOUTS_WITH_CONSISTENT = ['standard', 'lens', 'structural', 'organic'];

/** Layouts that honour the `fixed` option. */
export const LAYOUTS_WITH_FIXED = ['standard', 'tweak', 'organic'];

/** Layouts where `packing` and `tidy` are reconciled with each other. */
export const LAYOUTS_WITH_PACKING = [
  'standard', 'structural', 'organic', 'radial', 'hierarchy', 'sequential',
];

/**
 * Groups nodes by their neighbourhood, so nodes with identical connections land together.
 *
 * The grouping key is each node's sorted neighbour list concatenated into a string.
 *
 * PRESERVED DEVIATION (GAPS §5). **The concatenation has no separator**, so distinct neighbourhoods can collide:
 * neighbours `['a', 'bc']` and `['ab', 'c']` both produce the key `'abc'`, and those two nodes would be treated as
 * equivalent when they are not. Requires ids that concatenate ambiguously, which is unlikely with generated ids but
 * entirely possible with user-supplied ones. Left as found — inserting a separator would change which nodes group
 * together, and so the drawing, on exactly the inputs where the current behaviour is wrong.
 *
 * @param {Object<string, string[]>} adjacency node id -> neighbour ids; **sorted in place**
 * @returns {{rev: Object<string, string[]>, ids: Object<string, string>, index: Object}}
 *   `rev` maps class key -> member ids, `ids` maps node id -> its class key, `index` is the adjacency map
 */
export function groupByIdenticalNeighbourhood(adjacency) {
  /** Class key -> member ids. */
  const membersByKey = {};
  /** Node id -> its class key. */
  const keyByNode = {};

  forEachValue(adjacency, (neighbours, nodeId) => {
    // Sorted so the key does not depend on the order edges happened to be walked.
    neighbours.sort();

    let key = '';
    for (let at = 0; at < neighbours.length; at++) key += neighbours[at];

    if (!membersByKey[key]) membersByKey[key] = [];
    membersByKey[key].push(nodeId);
    keyByNode[nodeId] = key;
  });

  return { rev: membersByKey, ids: keyByNode, index: adjacency };
}

/**
 * Builds the collapsed graph: one pseudo-node per equivalence class, plus any node that has no edges at all.
 *
 * Each pseudo-node is placed at its members' **centroid**, so the collapsed layout starts from roughly where the
 * real nodes already are. Its radius comes from actually running a concentric packing of its members and measuring
 * the result, which is also cached as `jit.positions` — the member offsets the expansion step later adds back. So the
 * within-class arrangement is decided here, once, and the organic layout only has to place the classes.
 *
 * HARD FAILURE, PRESERVED (GAPS §5). The edges pushed here are `{id1, id2}` with **no `id`**. Downstream,
 * `buildAnalysisGraph` keys edges by `edge.id !== undefined ? edge.id : edge.toString()`, and `toString()` on a
 * plain object is `'[object Object]'` — identical for every one of them. So the **second** inter-class edge
 * collides with the first and the edge map rejects it with "Value must be unique".
 *
 * The consequence is that the structural layout only works on graphs collapsing to **at most one** inter-class
 * edge — essentially a single hub with its leaves. Anything richer throws. Not corrected: there is no residue
 * showing what the original id scheme was, and inventing one would change behaviour on every non-trivial
 * structural layout. The fix, if you want it, is to give each pushed edge an id such as `${key}-${otherKey}`.
 *
 * PRESERVED DEVIATION (GAPS §5). Class pseudo-nodes are built with `fixed: false` unconditionally, so a pinned
 * node that has any edge is collapsed into an unpinned class and **moves anyway**. Only edgeless nodes keep their
 * pin. This is consistent with `structural` being absent from `LAYOUTS_WITH_FIXED`, i.e. the chart strips the
 * option before the layout ever sees it — so the behaviour is intended, not an oversight.
 *
 * **Inter-class edges are derived from the first member alone.** That is correct rather than a shortcut: every member
 * of a class has the same neighbours by construction, so any one of them describes the class's connections. Each
 * neighbour is mapped to its own class key and deduplicated, and an edge is emitted only when `key < otherKey`, which
 * keeps one edge per pair instead of two.
 *
 * @param {{rev: Object, ids: Object, index: Object}} groups from `groupByIdenticalNeighbourhood`
 * @param {Object<string, object>} itemsById
 * @param {{box: Function, circle: Function}} sizes
 * @param {number} tightness
 * @returns {{structure: {vertices: Object, edges: Array}, sizer: Function}}
 */
export function buildStructuralGraph(groups, itemsById, sizes, tightness) {
  const vertices = {};
  const edges = [];

  /** Cached bounds per class, so the sizer does not repack. */
  const boundsByKey = {};

  forEachValue(groups.rev, (memberIds, key) => {
    const centroid = { x: 0, y: 0 };
    const count = memberIds.length;
    for (let at = 0; at < count; at++) {
      centroid.x += itemsById[memberIds[at]].x;
      centroid.y += itemsById[memberIds[at]].y;
    }
    centroid.x /= count;
    centroid.y /= count;

    // Pack the members concentrically to find out how much room the class needs.
    const concentric = createComboConcentricLayout();
    const members = Object.values(itemsById)
      .filter(item => memberIds.indexOf(item.id) > -1)
      .map(item => ({ ...item, c: undefined, type: 'node' }));

    const positions = concentric.concentricLayout(indexById(members), sizes, { tightness });

    const { width } = sizeAround(positions, 'circle', { x: 0, y: 0 });

    boundsByKey[key] = boundsOfCachedBoxes(positions) ?? createUniformBox(0);

    vertices[key] = {
      id: key,
      x: centroid.x,
      y: centroid.y,
      r: width / 2,
      fixed: false,
      lc: 0,
      // The member offsets, added back during expansion.
      jit: { positions },
    };

    // All members share a neighbourhood, so the first one describes the whole class.
    const representative = memberIds[0];
    const neighbourKeys = {};
    const neighbours = groups.index[representative];
    for (let at = 0; at < neighbours.length; at++) {
      neighbourKeys[groups.ids[neighbours[at]]] = true;
    }

    // One edge per pair, not two.
    forEachValue(neighbourKeys, (unused, otherKey) => {
      if (key < otherKey) edges.push({ id1: key, id2: otherKey });
    });
  });

  for (let at = 0; at < edges.length; at++) {
    vertices[edges[at].id1].lc++;
    vertices[edges[at].id2].lc++;
  }

  // Nodes with no edges never entered the adjacency map, so they carry through as themselves.
  forEachValue(itemsById, (item, id) => {
    if (groups.ids[id]) return;

    const circle = sizes.circle(id, 1);
    const radius = circle?.r || STYLE.baseRadius;

    vertices[id] = {
      id,
      x: item.x,
      y: item.y,
      lc: 0,
      fixed: item.fixed,
      r: radius,
      jit: { radius, position: { x: 0, y: 0 } },
    };
  });

  return {
    structure: { vertices, edges },
    // A class reports its packed bounds; anything else falls through to the real sizer.
    sizer: (id, detail) => boundsByKey[id] ?? sizes.box(id, detail) ?? createUniformBox(0),
  };
}

/**
 * Records a node's new position unless it is fixed.
 *
 * PRESERVED DEVIATION (GAPS §5). The unfixed branch is `Object.assign(original, {x, y})`, which **mutates the
 * original item** and returns it — so the output map aliases the input items rather than describing a separate
 * result. Callers that expect to compare before and after will find both already changed. Left as found: the
 * organic layouts also position in place, so this is consistent with the rest of the pipeline even though the
 * `out[id] =` form suggests otherwise.
 *
 * @param {Object} out mutated
 * @param {string} id
 * @param {Object<string, object>} itemsById
 * @param {boolean} isFixed
 * @param {number} x
 * @param {number} y
 */
export function placeUnlessFixed(out, id, itemsById, isFixed, x, y) {
  out[id] = isFixed ? itemsById[id] : Object.assign(itemsById[id], { x, y });
}

/**
 * Lays out a graph by collapsing structurally equivalent nodes, then expanding the result.
 *
 * `tidy` is forced off for the inner organic run, because packing the collapsed graph would move classes relative
 * to each other after their positions had been chosen — the caller's own packing step handles that afterwards.
 *
 * @param {object} events
 * @param {object} legacyEvents
 * @param {{vertices: Object, edges: Array}} graph
 * @param {{box: Function, circle: Function}} sizes
 * @param {object} options
 * @param {Function} random
 * @param {(vertices: Object, updatedEdges: Object) => void} onComplete
 * @param {Function} runPacking packing runner: `(onComplete, onProgress) => void`
 */
export function layoutStructural(
  events, legacyEvents, graph, sizes, options, random, onComplete, runPacking,
) {
  const groups = groupByIdenticalNeighbourhood(buildAdjacencyMap(graph.edges));

  const { structure, sizer } = buildStructuralGraph(
    groups, graph.vertices, sizes, options.tightness,
  );

  /** Fans each class back out around wherever its pseudo-node ended up. */
  const expand = (collapsedVertices) => {
    const positioned = {};

    forEachValue(collapsedVertices, (collapsed, key) => {
      const memberIds = groups.rev[key];

      if (!memberIds) {
        // Not a class: an edgeless node that carried through as itself.
        placeUnlessFixed(
          positioned, key, graph.vertices, graph.vertices[key].fixed, collapsed.x, collapsed.y,
        );
        return;
      }

      // A class's fixedness applies to all of its members.
      const isFixed = collapsed.fixed;

      for (let at = 0; at < memberIds.length; at++) {
        const memberId = memberIds[at];

        let x = collapsed.x;
        let y = collapsed.y;

        // Add back the within-class offset decided when the class was packed.
        if (collapsed.jit.positions) {
          x += collapsed.jit.positions[memberId].x;
          y += collapsed.jit.positions[memberId].y;
        }

        placeUnlessFixed(positioned, memberId, graph.vertices, isFixed, x, y);
      }
    });

    // CORRUPTION FIXED (GAPS §2). The artifact reads `r(() => s(e, {}), [])`, where `r` is the **random
    // source** — it is passed to `runOrganicComponents` as its `random` argument two lines below.
    //
    // `random` is an object, `{setSeed, next}`, not a bare function, so this threw
    // `TypeError: r is not a function` the moment the inner organic layout completed. The structural
    // layout could therefore never return a result: the eighth confirmed hard failure in this
    // reconstruction.
    //
    // Reconstructed as `runPacking`, the eighth parameter, which is **never referenced in the body** — the
    // dead-parameter proof. Note `a` does appear four times inside this function, but every one of those
    // is a `let a` local shadowing it inside the member loop; at this statement `a` is the parameter.
    // Confirmed by the call sites at lines 12326 and 12329, which pass the *same* variable as the eighth
    // argument to both this and `layoutSequential`, whose eighth parameter is independently
    // established as the same packing runner.
    runPacking(() => onComplete(positioned, {}));
  };

  runOrganicComponents(
    events, legacyEvents, structure, sizer,
    // tidy off: the caller packs, not the inner run.
    Object.assign({}, options, { tidy: false }),
    random,
    (vertices, updatedEdges) => {
      expand(vertices);
      return { vertices, updatedEdges };
    },
  );
}
