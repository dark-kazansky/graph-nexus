/**
 * The standalone analysis entry point — graph measures without a chart.
 *
 * This is the object behind the library's public `getGraphEngine()` export,
 * confirmed from the API table at the end of the bundle (`getGraphEngine: ed`). It exposes the
 * whole analysis API plus `load` and `clear`, so callers can run measures over
 * plain data with no canvas, no layout and no rendering.
 *
 * Refactored from the minified bundle: `ed` -> createStandaloneAnalysis.
 * Internal: `r` -> makeLoad, `s` -> makeClear.
 */

import { cloneDeep, forEachValue, toArray, applyDefaults } from '../chart/coreUtils.js';
import { createEventBus } from '../core/events.js';
import { createHandlerRegistry } from '../core/handlerRegistry.js';
import { createItemNormalizer } from '../items/itemNormalizer.js';
import { propagateFlagThroughCombos } from '../items/styleProperties.js';
import { createGraphAnalysis } from './graphAnalysis.js';

/**
 * The only item properties analysis cares about.
 *
 * Deliberately far narrower than the chart's schema: position, identity, and the
 * three flags that change what the graph *is* — `hi` (hidden), `a1`/`a2` (arrows).
 * Styling properties are irrelevant here, so validating them would only reject
 * data that analysis could otherwise handle.
 */
const ANALYSIS_SCHEMA = {
  numbers: { x: true, y: true },
  strings: { id: true, id1: true, id2: true },
  booleans: { hi: true, a1: true, a2: true },
};

/**
 * Items must carry an explicit `type` of `'node'` or `'link'`; there is no
 * inference step anywhere in the library, and an untyped item is silently treated
 * as a link and then discarded for having no endpoints.
 *
 * @param {object} [opts] `{selfLinks}` — whether self-links are kept on load
 * @returns {object} the analysis API plus `load(data)` and `clear()`
 */
export function createStandaloneAnalysis(opts) {
  const handlers = createHandlerRegistry();
  // Starts empty; `load` swaps the real collections in.
  const analysis = createGraphAnalysis({}, {}, createEventBus(), handlers);

  const settings = applyDefaults(opts, { selfLinks: false });
  const normalizer = createItemNormalizer(ANALYSIS_SCHEMA);

  function makeLoad(target) {
    /**
     * Replaces the graph with `data.items`.
     *
     * The input is deep-cloned first so later mutation by the caller cannot
     * corrupt the graph, but `d` is shared by reference rather than copied —
     * user data can be large or cyclic.
     *
     * PRESERVED LATENT DEFECT (GAPS.md §5): `data` must actually have an `items`
     * array. `toArray(undefined)` yields `[undefined]`, not `[]`, so `load({})`
     * hands the normalizer a hole and dies with an unhelpful TypeError deep
     * inside it. Faithful to the artifact, which has the same gap. `load({items:
     * []})` is the working way to load nothing.
     */
    return function load(data) {
      const items = toArray(cloneDeep(data, undefined, cloneDeep.dPropFilter).items);
      normalizer.typeCheck(items);

      const graph = normalizer.filterNodesAndLinks(
        items,
        {},
        {},
        { selfLinks: settings.selfLinks, filterComboNodes: true }
      );

      // Spreads `hi` from nodes onto the links that touch them. Without this a
      // hidden node's links stay visible, and every measure would happily
      // traverse straight through a node the caller has excluded.
      propagateFlagThroughCombos(graph.nodes, graph.links, 'hi');

      // Combo membership is then dropped entirely. Standalone analysis has no view
      // to collapse or expand, so the flat leaf-level graph is the only meaningful
      // one. `filterComboNodes` above has already removed any combo parent whose
      // children are present; stripping `parentId` from what is left stops the
      // cache's `combos: 'toplevel'` filter from excluding every child.
      forEachValue(graph.nodes, node => {
        delete node.parentId;
      });
      forEachValue(graph.links, link => {
        delete link.parentId;
      });

      target.privateSetProperties(graph.nodes, graph.links);
    };
  }

  function makeClear(target) {
    return function clear() {
      // One object serves as both empty collections; nothing mutates them.
      const empty = {};
      target.privateSetProperties(empty, empty);
    };
  }

  return { ...analysis, load: makeLoad(analysis), clear: makeClear(analysis) };
}
