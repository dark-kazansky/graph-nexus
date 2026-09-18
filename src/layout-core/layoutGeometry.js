/**
 * Geometry and graph helpers shared by the layout algorithms.
 *
 * These answer the questions a layout has to ask before it can place anything: how much room
 * does a node actually occupy, which nodes are connected to which, and which nodes form
 * independent components that can be laid out separately.
 *
 * The recurring theme is that a node's *layout* size is not its body size. Labels and glyphs
 * extend well past the body, and a layout that ignored them would produce visually overlapping
 * results even though the bodies were clear of one another.
 *
 * Refactored from the minified bundle:
 *   $h -> DEFAULT_NODE_RADIUS   qh -> BASE_RADIUS   tg/eg -> DUMMY_ID_PREFIX/DUMMY_ID_PATTERN
 *   ng -> LINK_LENGTH_MODES     Jh -> HALF
 *   ig -> defaultDummyBounds    rg -> clampTightness   lg -> jitterPositions
 *   cg -> splitIntoComponents   ug -> buildAdjacencyMap
 *   fg -> boxCentre             hg -> boxCorners       gg -> asRect
 *   pg -> bodyRadiusAndHeight   mg -> nodeLayoutWidth
 */

import { forEachValue, isFiniteNumber } from '../chart/coreUtils.js';
import { PrimitiveType, STYLE } from '../core/constants.js';
import { boxAroundCircle } from '../geometry/geometry.js';
import { iterators } from '../core/lazyIterators.js';
import { connectedComponents } from '../graph-core/connectedComponents.js';
import { buildAnalysisGraph } from '../graph-core/analysisGraph.js';

/** Radius assumed for a node with no measurable body. */
export const DEFAULT_NODE_RADIUS = 10;

/** The standard node radius, used as a fallback spacing unit. */
export const BASE_RADIUS = STYLE.baseRadius;

/** Prefix marking a synthetic node the layout invented rather than the caller supplying. */
export const DUMMY_ID_PREFIX = '_dummy';
export const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/** How a layout interprets its configured link length. */
export const LINK_LENGTH_MODES = Object.freeze([
  'ratio',
  'absoluteFixed',
  'pinToFirstFixed',
  'expanding',
]);

/** Tightness is a 0..10 dial; this is the middle of it. */
const DEFAULT_TIGHTNESS = 5;
const MIN_TIGHTNESS = 0;
const MAX_TIGHTNESS = 10;

/** Default spread of the positional jitter, in world units. */
const DEFAULT_JITTER = 30;

/** Smallest length treated as non-zero, so a distance never divides by zero. */
const MIN_LENGTH = 0.0001;

/** Distance between two points, floored so it is always safe to divide by. */
const safeDistance = (dx, dy) => Math.max(MIN_LENGTH, Math.sqrt(dx * dx + dy * dy));

/** Bounds for a dummy node, which has no real extent of its own. */
export function defaultDummyBounds() {
  return {
    x1: -DEFAULT_NODE_RADIUS,
    y1: -DEFAULT_NODE_RADIUS,
    x2: DEFAULT_NODE_RADIUS,
    y2: DEFAULT_NODE_RADIUS,
  };
}

/** Coerces a tightness option into the 0..10 range, defaulting anything unusable to 5. */
export function clampTightness(value) {
  const tightness = isFiniteNumber(value) ? value : DEFAULT_TIGHTNESS;
  return Math.min(MAX_TIGHTNESS, Math.max(MIN_TIGHTNESS, tightness));
}

/**
 * Nudges every unfixed node by a small random amount.
 *
 * Force layouts need this: nodes at identical positions have a zero separation vector, so no
 * repulsion can push them apart and they stay stacked forever. A jitter breaks that symmetry.
 * Fixed nodes are left alone, since their position is the caller's instruction.
 *
 * @param {object} nodes id -> node
 * @param {{next: () => number}} random a seeded generator, so layouts stay reproducible
 * @param {number} [spread]
 */
export function jitterPositions(nodes, random, spread) {
  const amount = spread || DEFAULT_JITTER;
  forEachValue(nodes, node => {
    if (node.fixed) return;
    // Centred on zero, so the jitter does not drift the graph in any direction.
    node.x += amount * (random.next() - 0.5);
    node.y += amount * (random.next() - 0.5);
  });
}

/**
 * Splits a graph into its connected components.
 *
 * Each component is laid out independently and the results packed together afterwards, which
 * is both faster and produces a better arrangement than treating disconnected parts as one
 * graph. Every node and link is stamped with its component index `c` so later passes can tell
 * them apart without re-deriving the split.
 *
 * @param {object} nodes id -> node
 * @param {object[]} links
 * @returns {Array<{vertices: object, edges: object[], c: number}>}
 */
export function splitIntoComponents(nodes, links) {
  const graph = buildAnalysisGraph(Object.values(nodes), links);
  const components = connectedComponents(graph.staticGraph);
  const vertexMap = graph.vertexMap;
  const byGroup = {};

  iterators.forEach(components.iterateGroups(), (group, index) => {
    const vertices = {};
    iterators.forEach(components.iterateGroup(group), vertex => {
      const id = vertexMap.get(vertex);
      const node = nodes[id];
      vertices[id] = node;
      node.c = index;
    });
    byGroup[group] = { vertices, edges: [], c: index };
  });

  for (let at = 0; at < links.length; at++) {
    const link = links[at];
    // Either endpoint identifies the component, since a link cannot span two.
    const component = byGroup[components.get(vertexMap.getUniqueInverse(link.id1))];
    component.edges.push(link);
    link.c = component.c;
  }

  return Object.values(byGroup);
}

/**
 * Undirected neighbour lists, keyed by node id.
 *
 * Both directions are recorded for every link, because layouts care about connectivity rather
 * than direction.
 *
 * @returns {Object<string, string[]>}
 */
export function buildAdjacencyMap(links) {
  const neighbours = {};

  function add(from, to) {
    if (!neighbours[to]) neighbours[to] = [];
    neighbours[to].push(from);
  }

  for (let at = 0; at < links.length; at++) {
    add(links[at].id1, links[at].id2);
    add(links[at].id2, links[at].id1);
  }

  return neighbours;
}

export function boxCentre(box) {
  return { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 };
}

/** A box's four corners as zero-radius circles, so corners and circles share one code path. */
export function boxCorners(box) {
  return [
    { x: box.x1, y: box.y1, r: 0 },
    { x: box.x2, y: box.y1, r: 0 },
    { x: box.x2, y: box.y2, r: 0 },
    { x: box.x1, y: box.y2, r: 0 },
  ];
}

/** A shape as a rectangle: rectangles pass through, circles become their bounding box. */
export function asRect(shape) {
  return shape.type === PrimitiveType.rectangle ? shape : boxAroundCircle(shape);
}

/**
 * A node body's effective radius and height.
 *
 * A rectangular body's radius is **half its diagonal**, not half its width — that is the radius
 * of the circle enclosing it, which is what a repulsion calculation needs if the body is never
 * to overlap regardless of orientation.
 *
 * @returns {{radius: number, height: number}} zeroes when the node has no body
 */
export function bodyRadiusAndHeight(node) {
  let radius = 0;
  let height = 0;

  if (!node.body) return { radius, height };

  if (node.body.type === PrimitiveType.rectangle) {
    const { x1, y1, x2, y2 } = node.body;
    radius = safeDistance(x2 - x1, y2 - y1) / 2;
    height = y2 - y1;
  } else {
    radius = node.body.r;
    height = 2 * radius;
  }

  return { radius, height };
}

/**
 * How wide a node is for layout purposes, including labels and glyphs.
 *
 * CORRUPTION FIXED (GAPS.md §2b). The glyph span read
 * `e[i - 1].x + e[i - 1].r - "arrange".x + "arrange".r`, where `"arrange"` decodes to `e[0]` —
 * the first glyph. As written both terms were `undefined`, making the span NaN, so any node
 * with glyphs and no body reported a NaN layout width. Restored, the expression is
 * `(last.x + last.r) - (first.x - first.r)`: the full span from the first glyph's leading edge
 * to the last glyph's trailing edge.
 *
 * @param {boolean} includeLabels whether labels count toward the width
 * @returns {number} scaled by the node's own factor
 */
export function nodeLayoutWidth(node, includeLabels) {
  if (!node) return DEFAULT_NODE_RADIUS;

  let { radius } = bodyRadiusAndHeight(node);
  /** Furthest right edge of any label, used when glyphs and labels compete. */
  let labelRight = 0;

  if (includeLabels && node.hasLabel && node.labels.length > 0) {
    node.labels.forEach(label => {
      const { x1, y1, x2, y2 } = label;
      labelRight = Math.max(labelRight, x2);
      // The label's furthest corner from the node centre, whichever corner that is.
      const reach = safeDistance(
        Math.max(Math.abs(x1), Math.abs(x2)),
        Math.max(Math.abs(y1), Math.abs(y2))
      );
      radius = Math.max(radius, reach);
    });
  }

  // A bodyless node is sized by its glyphs instead.
  if (!node.body && node.glyphs && node.glyphs.length > 0) {
    const glyphs = node.glyphs;
    const last = glyphs[glyphs.length - 1];
    const first = glyphs[0];
    const glyphSpan = last.x + last.r - first.x + first.r;
    radius = node.hasLabel
      ? Math.max(labelRight - last.x, glyphSpan - last.r)
      : glyphSpan / 2;
  }

  return Math.round(radius) * node.scaleFactorToApply;
}
