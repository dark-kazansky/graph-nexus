/**
 * Laying out the contents of a combo, and the top level around them.
 *
 * A combo's children are arranged by whichever scheme the combo asks for — concentric rings, a
 * grid, or one of the general graph layouts run over just that combo's members. This module holds
 * those dispatchers plus the top-level layout that positions everything not inside a combo.
 *
 * Extracted from `ex`, the combo pending-change accumulator (artifact 12425-13288). Reads the
 * accumulator and writes positions back through it, but holds no state of its own.
 *
 * Artifact provenance:
 *
 *   `Lt` -> `packableChildren`     `Tt` -> `layoutConcentric`     `Rt` -> `layoutGrid`
 *   `Yt` -> `createGraphLayoutRunner`                             `Mt` -> `layoutTopLevel`
 *
 * NOTE ON SCOPE. This is the *clean* part of `ex`'s layout and sizing half. The sizing functions
 * that sit among these in the artifact — `wt`, `Et`, `kt`, `Ct`, `St`, `Zt` — are badly damaged and
 * are deliberately not ported here; see GAPS section 5 for the per-function verdicts and why two of
 * them are genuinely unrecoverable rather than merely awkward. The layout dispatchers below are
 * almost undamaged by comparison: four of the five are corruption-free, and the fifth has a single
 * recoverable site.
 */

import { indexById, forEachValue } from '../chart/coreUtils.js';
import { createNodeMetrics, nodeBox, nodeCircle, boundsOfNodes } from '../layout-core/nodeMetrics.js';
import { createUniformBox } from '../geometry/geometry.js';
import { createGridArranger } from '../packing-core/gridArranger.js';

/**
 * Builds the combo layout dispatchers.
 *
 * @param {object} deps
 * @param {object} deps.pending       the combo pending-change accumulator
 * @param {object} deps.model         the chart model (`s`)
 * @param {object} deps.layoutEngine  the layout dispatcher (`c`), providing `layout(...)`
 * @param {object} deps.concentric    combo concentric layout (`l`, from `createComboConcentricLayout`)
 * @param {Function} deps.validateLayoutOptions  (`e.privateValidateLayoutOptions`)
 * @param {Function} deps.snapshot    (`v`) builds the top-level nodes/links snapshot
 * @param {string} deps.comboShape    `'circle'` or `'rectangle'` (`a`)
 * @returns {object} the layout operations
 */
export function createComboLayouts({
  pending,
  model,
  layoutEngine,
  concentric,
  validateLayoutOptions,
  snapshot,
}) {
  /**
   * The visible children of a combo, in the form the packing and grid arrangers expect.
   *
   * Hidden children are excluded: they occupy no space, so including them would inflate the combo.
   *
   * `offsets`, when given, is a map of pending translations that have not yet been written to the
   * model. Applying them here means the arrangement is computed against where the nodes are *about
   * to be*, not where they currently are — which is what makes a resize and a re-arrange in the same
   * batch agree with each other.
   *
   * `r` and `actualRadius` are deliberately the same value. Preserved from the artifact: the
   * arrangers mutate `r` while packing and need the original to compare against.
   *
   * @param {string} comboId
   * @param {Object<string, {dx: number, dy: number}>|null} offsets
   * @returns {object[]} one entry per visible child
   */
  function packableChildren(comboId, offsets) {
    const packable = [];
    const childIds = pending.comboOf(comboId).nodeIds;

    for (let i = 0; i < childIds.length; i += 1) {
      const child = pending.resolvedItem(childIds[i]);
      if (child.hi) continue;

      const offset = offsets && offsets[child.id];
      const widgets = model.getNodeWidgets(child);
      const circle = nodeCircle(widgets, 1);

      packable.push({
        id: child.id,
        x: offset ? child.x + offset.dx : child.x,
        y: offset ? child.y + offset.dy : child.y,
        bb: nodeBox(widgets, 1),
        r: circle.r,
        actualRadius: circle.r,
        dx: circle.x,
        dy: circle.y,
      });
    }

    return packable;
  }

  /**
   * Arranges a combo's children in concentric rings.
   *
   * @param {string} comboId
   * @param {{tightness?: number}} [options]
   */
  function layoutConcentric(comboId, options) {
    const tightness = options?.tightness;

    const children = indexById(
      pending.comboOf(comboId).nodeIds.map(pending.resolvedItem).filter(child => !child.hi),
    );

    const widgetsById = {};
    forEachValue(children, child => {
      widgetsById[child.id] = model.getNodeWidgets(child);
    });

    const metrics = createNodeMetrics(widgetsById, children, tightness);
    return concentric.concentricLayout(children, metrics, { tightness });
  }

  /**
   * Arranges a combo's children on a grid.
   *
   * Passes `null` offsets: a grid assigns absolute cells rather than adjusting current positions, so
   * pending translations are irrelevant to it.
   *
   * @param {string} comboId
   * @param {{tightness?: number, gridShape?: *}} [options]
   */
  function layoutGrid(comboId, options) {
    const tightness = options?.tightness;
    const gridShape = options?.gridShape;
    const children = packableChildren(comboId, null);

    return indexById(
      createGridArranger().arrange(children, gridShape, undefined, undefined, tightness),
    );
  }

  /**
   * Builds a runner that lays a combo's children out with one of the general graph layouts.
   *
   * Used for the schemes that are not combo-specific — `'sequential'` and `'lens'` — hence the
   * factory: the layout name is bound once and the returned function is called per combo.
   *
   * Two details worth noting. Links that touch the combo itself are filtered out, because a link
   * from the combo to one of its own children is a containment relationship and not an edge the
   * layout should try to satisfy. And `consistent: true` is forced into the options so that laying
   * out the same combo twice gives the same answer.
   *
   * The layout is run **synchronously** — the trailing `true` argument — and its result is captured
   * from the callback rather than returned, which is why `arranged` is assigned and then read
   * immediately afterwards. That is safe only because of that flag.
   *
   * @param {string} layoutName
   * @returns {(comboId: string, options: object) => object} the runner
   */
  function createGraphLayoutRunner(layoutName) {
    return (comboId, options) => {
      const combo = pending.comboOf(comboId);
      const children = indexById(combo.nodeIds.map(pending.resolvedItem));

      const widgetsById = {};
      forEachValue(children, child => {
        widgetsById[child.id] = model.getNodeWidgets(child);
      });

      const internalLinks = indexById(
        combo.linkIds
          .map(pending.resolvedItem)
          .filter(link => link.id1 !== comboId && link.id2 !== comboId),
      );

      let arranged;
      layoutEngine.layout(
        layoutName,
        children,
        widgetsById,
        internalLinks,
        createNodeMetrics(widgetsById, children),
        validateLayoutOptions({ ...options, consistent: true }),
        'all',
        'underlying',
        result => { arranged = result; },
        true,
      );

      const positioned = packableChildren(comboId, null);
      positioned.forEach(child => {
        child.x = arranged.vertices[child.id].x;
        child.y = arranged.vertices[child.id].y;
      });

      return indexById(positioned);
    };
  }

  /**
   * Lays out everything that is not inside a combo.
   *
   * Combos participate as single nodes here — the snapshot excludes their children — so this is an
   * ordinary graph layout over a graph in which each combo is one vertex.
   *
   * Positions are applied with `translateSubtree` rather than by assignment, because moving a combo
   * has to carry its children with it; assigning `x`/`y` would move the combo's outline and leave
   * its contents behind.
   *
   * @param {string} layoutName
   * @param {object} options
   * @param {Function} onEdgesUpdated  receives the layout's updated edge routing
   * @param {Function} onVerticesReady RECONSTRUCTED — see below
   * @param {Function} onBoundsReady   receives the bounding box of the result
   */
  function layoutTopLevel(layoutName, options, onEdgesUpdated, onVerticesReady, onBoundsReady) {
    const graph = snapshot();
    const metrics = createNodeMetrics(graph.nodeWidgetsCache, graph.nodes);

    layoutEngine.layout(
      layoutName,
      graph.nodes,
      graph.nodeWidgetsCache,
      graph.links,
      metrics,
      options,
      'toplevel',
      'toplevel',
      result => {
        // RECONSTRUCTION. The artifact reads `"number" == typeof t.vertices && isFinite(t.vertices);`
        // — corruption signature 8, a discarded type-guard fragment where a call belonged. Two
        // pieces of evidence fix it:
        //
        //   - The fragment names its operand twice, which is how signature 8 preserves it. The
        //     operand is `t.vertices`.
        //   - The enclosing function's fourth parameter is **otherwise never referenced**. A
        //     callback parameter that is never called is dead, so it was the lost callee.
        //
        // Hence `onVerticesReady(result.vertices)`, before the positions are applied — its position
        // in the statement order is preserved from the artifact.
        onVerticesReady(result.vertices);

        Object.keys(result.vertices).forEach(vertexId => {
          const vertex = result.vertices[vertexId];
          const currentX = pending.propertyOf(vertexId, 'x');
          const currentY = pending.propertyOf(vertexId, 'y');
          pending.translateSubtree(vertexId, vertex.x - currentX, vertex.y - currentY);
        });

        onEdgesUpdated(result.updatedEdges);

        // An empty layout has no bounds; a degenerate box keeps downstream arithmetic finite.
        onBoundsReady(boundsOfNodes(result.vertices, metrics.box) ?? createUniformBox());
      },
    );
  }

  return {
    packableChildren,
    layoutConcentric,
    layoutGrid,
    createGraphLayoutRunner,
    layoutTopLevel,
  };
}
