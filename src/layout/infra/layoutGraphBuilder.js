/**
 * Reducing the chart's nodes and links to the minimal graph a layout needs.
 *
 * Two reductions happen here, and both matter for layout quality rather than just speed:
 *
 *   **Parallel links collapse.** Every link between the same pair of nodes becomes one edge carrying a
 *   `links` array. A force-directed layout must not pull two nodes together five times as hard just
 *   because five links connect them.
 *
 *   **Only participating nodes appear.** Hidden nodes are excluded, and children of combos are
 *   excluded unless the combo mode asks for them — so a collapsed combo is laid out as one body.
 *
 * Each vertex also carries `lc`, its count of *aggregated* edges. The n-body layout uses it to give
 * well-connected nodes more charge, so hubs push their neighbours further away.
 *
 * Refactored from the minified bundle: `lm` -> createLayoutGraphBuilder.
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { ARROW_AXIS_RATIO, arrowLength } from '../../render/arrowheads.js';

/**
 * Builds the reducer.
 *
 * Written as a factory returning a closure, matching the artifact — the helpers are shared rather than
 * recreated per call.
 */
export function createLayoutGraphBuilder() {
  /**
   * A layout vertex.
   *
   * Deliberately narrow: position, whether it is pinned, the caller's own data, and a link count. The
   * layout has no use for styling, so none is copied.
   */
  const makeVertex = (node, id, fixed) => ({
    id,
    x: node.x,
    y: node.y,
    fixed,
    d: node.d,
    lc: 0,
  });

  /**
   * Adds a link endpoint as a vertex if it is not already present.
   *
   * Both failures throw rather than skipping the link, because either means the caller handed over an
   * inconsistent model: a link cannot terminate at something absent, and a visible link cannot
   * terminate at a hidden node. Silently dropping such a link would leave the layout subtly wrong with
   * no indication why.
   *
   * Note endpoints are admitted here **regardless** of the combo filter applied to the main walk
   * below — a link's ends must exist for the edge to mean anything.
   */
  const ensureEndpointVertex = (vertices, nodes, id, fixedLookup) => {
    if (id in vertices) return;

    if (!(id in nodes)) throw new Error('link has end which is not in nodes list');

    const node = nodes[id];
    if (node.hi) throw new Error('link has end which is hidden');

    vertices[id] = makeVertex(node, id, id in fixedLookup);
  };

  /**
   * @param {object} nodes id -> node
   * @param {object} links id -> link
   * @param {Array<string[]>} connections groups of link ids, one group per connected pair
   * @param {Object<string, true>} fixedLookup
   * @param {boolean} includeChildren whether nodes inside combos participate
   * @param {Object<string, {x, y}>} overrides positions to force
   * @param {string} arrowSizeName
   */
  const build = (
    nodes, links, connections, fixedLookup, includeChildren, overrides, arrowSizeName,
  ) => {
    const vertices = {};
    const edges = [];

    for (let at = 0; at < connections.length; at++) {
      const group = connections[at];

      // Orientation is taken from the group's first link; the rest record their direction relative
      // to it.
      const first = links[group[0]];
      const fromId = first.id1;
      const toId = first.id2;

      ensureEndpointVertex(vertices, nodes, fromId, fixedLookup);
      ensureEndpointVertex(vertices, nodes, toId, fixedLookup);

      const members = [];
      let widest = 1;

      for (let member = 0; member < group.length; member++) {
        const linkId = group[member];
        const link = links[linkId];

        members.push({
          id: linkId,
          // Which way this link runs relative to the aggregate, so arrowheads can be drawn
          // correctly on an edge whose canonical direction may be reversed.
          sign: link.id1 === fromId ? 1 : -1,
          off: link.off || 0,
          a1: link.a1 || false,
          a2: link.a2 || false,
        });

        widest = Math.max(widest, link.w || 1);
      }

      edges.push({
        // Canonical id from the sorted pair, so the same two nodes always yield the same edge id
        // regardless of which link was encountered first.
        id: fromId < toId ? `${fromId}-${toId}` : `${toId}-${fromId}`,
        id1: fromId,
        id2: toId,
        /*
         * How far the aggregate's arrowheads reach back along the edge, so the layout can keep nodes
         * far enough apart for them to be drawn. Sized from the *widest* member at unit scale and
         * unit factor: the arrowheads all share the edge, so the largest is what must fit.
         */
        arrowSize: ARROW_AXIS_RATIO * arrowLength(widest, 1, 1, arrowSizeName),
        links: members,
        numLinks: members.length,
      });

      // Counted once per aggregated edge, not once per parallel link — this measures how many
      // distinct neighbours a node has.
      vertices[fromId].lc += 1;
      vertices[toId].lc += 1;
    }

    // Now the isolated nodes: everything not already pulled in as an endpoint.
    forEachValue(nodes, (node, id) => {
      // Hidden nodes never participate. Children participate only when the combo mode says so.
      if (node.hi || (!includeChildren && node.parentId)) return;

      /*
       * DEVIATION PRESERVED (GAPS.md §5): the fixed test here uses the node's own `id` property,
       * whereas `ensureEndpointVertex` uses the dictionary key. They agree whenever the dict is keyed
       * by id, which it should be, but the artifact is inconsistent about which it trusts.
       */
      if (!vertices[id]) vertices[id] = makeVertex(node, id, node.id in fixedLookup);

      if (overrides[id]) {
        const vertex = vertices[id];
        const override = overrides[id];
        vertex.x = override.x;
        vertex.y = override.y;
      }
    });

    return { vertices, edges };
  };

  /**
   * @param {object} nodes
   * @param {object} links
   * @param {function} getGraphEngine returns the engine exposing `connections`
   * @param {{fixed?: string[], overrides?: object, arrowSize?: string}} options
   * @param {string} [combos] combo mode; `undefined` or `'toplevel'` excludes combo children
   * @param {boolean} [aggregateLinks]
   */
  return function buildLayoutGraph(
    nodes, links, getGraphEngine, options, combos, aggregateLinks,
  ) {
    const { fixed, overrides, arrowSize } = options;

    const fixedLookup = {};
    if (fixed) {
      for (let at = 0; at < fixed.length; at++) fixedLookup[fixed[at]] = true;
    }

    const connections = getGraphEngine().connections({
      all: false,
      combos,
      aggregateLinks,
    });

    return build(
      nodes,
      links,
      connections,
      fixedLookup,
      // Any combo mode other than top-level means the children take part individually.
      combos !== undefined && combos !== 'toplevel',
      overrides ?? {},
      arrowSize,
    );
  };
}
