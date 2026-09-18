/**
 * Node measurement for layout: how much space a node actually takes up.
 *
 * A layout needs several different answers to that question and they are genuinely different
 * shapes, not conversions of one another:
 *
 *   `nodeBox`         an axis-aligned box — for packing and for fitting the view
 *   `nodeCircle`      the smallest enclosing circle — for radial and force layouts, where
 *                     rotation-invariance matters
 *   `nodeBodyRadius`  the body alone, ignoring decoration — for collision
 *   `nodeLayoutHeight` a legacy radius blending body and label extent
 *
 * All four take a **detail mode** controlling how much decoration counts. The modes are not a
 * simple scale: which parts are included depends on whether the node has a body at all, because
 * a bodyless node is *defined* by its glyphs and labels.
 *
 * Refactored from the minified bundle:
 *   yg -> nodeLayoutHeight   bg -> nodeBox        xg -> nodeCircle
 *   vg -> nodeBodyRadius     Ag -> createNodeMetrics
 *   wg -> nodeBoxAt          Mg -> boundsOfNodes  Ig -> centreOfNodes
 *   Eg -> boundsOfCachedBoxes
 */

import { forEachValue } from '../chart/coreUtils.js';
import { PrimitiveType } from '../core/constants.js';
import {
  boxAroundCircle,
  boxAroundTriangle,
  createUniformBox,
  scaleBox,
  scaleCircle,
  translateBox,
  unionBoxList,
} from '../geometry/geometry.js';
import { radialExtents } from '../geometry/enclosingCircle.js';
import { BASE_RADIUS, DEFAULT_NODE_RADIUS, asRect, boxCentre, boxCorners, bodyRadiusAndHeight } from './layoutGeometry.js';

/**
 * Smallest extent a node is ever reported as having.
 *
 * A node measuring exactly zero would make a layout divide by zero, and would let an unlimited
 * number of nodes occupy the same point.
 */
const MIN_EXTENT = 0.5;

/** Detail modes, in increasing order of what they include. */
export const DETAIL = Object.freeze({
  /** Body only. */
  BODY: 0,
  /** Body plus labels. */
  WITH_LABELS: 1,
  /** Everything: glyphs, halos, donuts, bubbles, disjoint labels. */
  EVERYTHING: 2,
});

/** Smallest length treated as non-zero. */
const MIN_LENGTH = 0.0001;
const safeDistance = (dx, dy) => Math.max(MIN_LENGTH, Math.sqrt(dx * dx + dy * dy));

/**
 * A radius blending the node's body with its label extent.
 *
 * Kept because older layouts calibrated their spacing against it; the geometry is not something
 * that would be chosen afresh. With labels included it takes the furthest label corner measured
 * from the *body's* edge rather than its centre. Without them it adds half the label stack's
 * total height, which spaces rows apart rather than columns.
 *
 * A bodyless node gets a base radius added, since it would otherwise measure only its labels.
 *
 * @param {boolean} includeLabels
 * @param {number} [emptyRadiusFactor] scales the bodyless allowance
 */
export function nodeLayoutHeight(node, includeLabels, emptyRadiusFactor = 1) {
  if (!node) return DEFAULT_NODE_RADIUS;

  const { radius: bodyRadius, height: bodyHeight } = bodyRadiusAndHeight(node);
  let radius = bodyRadius;

  if (includeLabels && node.hasLabel && node.labels.length > 0) {
    node.labels.forEach(label => {
      const halfWidth = (label.x2 - label.x1) / 2;
      const halfHeight = (label.y2 - label.y1) / 2;
      // Measured from the body's lower edge, since a label sits below the node.
      const reach = node.body
        ? safeDistance(halfWidth, bodyHeight / 2 + halfHeight)
        : // With no body, a nominal body is assumed so the label is not treated as the
          // whole node. Its width is divided down heavily because a long label should not
          // push neighbours far apart horizontally.
          safeDistance(Math.max(halfWidth / 5, BASE_RADIUS) / 2, BASE_RADIUS + halfHeight);
      radius = Math.max(radius, reach);
    });
  } else {
    if (node.hasLabel && node.labels) {
      const span = node.labels.reduce(
        (acc, label) => ({
          top: Math.min(acc.top, label.y1),
          bottom: Math.max(acc.bottom, label.y2),
        }),
        { top: 0, bottom: 0 }
      );
      radius += (span.bottom - span.top) / 2;
    }
    if (!node.body) radius += BASE_RADIUS * emptyRadiusFactor;
  }

  return Math.round(radius) * node.scaleFactorToApply;
}

/**
 * The node's axis-aligned bounding box.
 *
 * What counts depends on the mode *and* on whether there is a body:
 *
 *   glyphs   included unless there is a body and the mode is below `EVERYTHING` — a bodyless
 *            node is defined by its glyphs, so they always count for it
 *   labels   included unless there is a body and the mode is `BODY`. A `disjoint` label —
 *            one positioned away from its node — only counts at `EVERYTHING`
 *   extras   halos, donuts and bubbles only at `EVERYTHING`
 *
 * @param {number} [mode] one of `DETAIL`
 */
export function nodeBox(node, mode = DETAIL.EVERYTHING) {
  if (!node) return createUniformBox(0);

  const boxes = [];

  if (node.body) boxes.push(asRect(node.body));

  const includeGlyphs = !node.body || mode === DETAIL.EVERYTHING;
  if (includeGlyphs && node.glyphs) {
    node.glyphs.forEach(glyph => boxes.push(asRect(glyph)));
  }

  const includeLabels = !node.body || mode !== DETAIL.BODY;
  if (includeLabels && node.hasLabel) {
    node.labels.forEach(label => {
      // A detached label is far from the node, so counting it would inflate the box wildly
      // except when the caller explicitly wants everything.
      if (label.disjoint && mode !== DETAIL.EVERYTHING) return;
      boxes.push(label);
    });
  }

  if (mode === DETAIL.EVERYTHING) {
    if (node.bubble) {
      boxes.push(node.bubble);
      boxes.push(boxAroundTriangle(node.bubble.triangle));
    }
    if (node.halos) node.halos.forEach(halo => boxes.push(asRect(halo)));
    if (node.donut) node.donut.forEach(ring => boxes.push(boxAroundCircle(ring)));
  }

  const union = unionBoxList(boxes);
  // Nothing measurable, so report the minimum rather than a degenerate box.
  if (union === null || union === undefined) return createUniformBox(MIN_EXTENT);
  return scaleBox(union, node.scaleFactorToApply);
}

/**
 * The smallest circle enclosing the node.
 *
 * Rectangles contribute their four corners rather than their bodies, because the enclosing
 * circle of a set of points is exact whereas the enclosing circle of a set of boxes would need
 * approximating.
 *
 * Preferred over `nodeBox` by radial and force layouts: a circle is rotation-invariant, so a
 * node cannot appear to change size as the layout turns it.
 *
 * @param {number} [mode] one of `DETAIL`
 */
export function nodeCircle(node, mode = DETAIL.WITH_LABELS) {
  if (!node) return { x: 0, y: 0, r: MIN_EXTENT };

  const points = [];

  if (node.body) {
    if (node.body.type === PrimitiveType.rectangle) points.push(...boxCorners(node.body));
    else points.push(node.body);
  }

  if (node.hasLabel && mode !== DETAIL.BODY) {
    node.labels.forEach(label => {
      if (label.disjoint && mode !== DETAIL.EVERYTHING) return;
      points.push(...boxCorners(label));
    });
  }

  const includeGlyphs = !node.body || mode === DETAIL.EVERYTHING;
  if (includeGlyphs && node.glyphs) {
    node.glyphs.forEach(glyph => {
      if (glyph.type === PrimitiveType.rectangle) points.push(...boxCorners(glyph));
      else points.push(glyph);
    });
  }

  const enclosing = radialExtents(points);
  if (enclosing === null || enclosing === undefined) return { x: 0, y: 0, r: MIN_EXTENT };

  const scaled = scaleCircle(enclosing, node.scaleFactorToApply);
  scaled.r = Math.max(scaled.r, MIN_EXTENT);
  return scaled;
}

/**
 * A collision radius for the node's body alone.
 *
 * For a non-circular body this interpolates between the *larger* half-extent and the mean of
 * the two, driven by tightness: a loose layout uses the larger extent so nothing can overlap,
 * while a tight one accepts that a long thin node may overlap slightly at its ends in exchange
 * for a denser result.
 *
 * The blend runs from tightness 3 (no reduction) to tightness 8 (halfway to the mean), and is
 * clamped outside that.
 *
 * @param {number} [tightness] 0..10
 */
export function nodeBodyRadius(node, tightness = 5) {
  if (node.body && node.body.type === PrimitiveType.circle) {
    return Math.max(node.body.r * node.scaleFactorToApply, MIN_EXTENT);
  }

  const box = node.body ? node.body : nodeBox(node, DETAIL.WITH_LABELS);
  const { x1, y1, x2, y2 } = box;

  const blend = Math.max(0, Math.min(0.5, 0.1 * (tightness - 3)));
  const width = x2 - x1;
  const height = y2 - y1;
  const radius = (Math.max(width, height) - blend * Math.abs(width - height)) / 2;

  return Math.max(radius * node.scaleFactorToApply, MIN_EXTENT);
}

/**
 * Bundles the four measurements for one set of nodes.
 *
 * Every accessor takes a node **id** and returns null for an unknown one, so callers can query
 * freely without guarding — a layout routinely holds ids for nodes that have since been removed.
 *
 * @param {object} nodes id -> node
 * @param {object} options id -> per-node options, read for the `e` (empty radius) factor
 * @param {boolean} includeLabels default for `legacyRadius`
 */
export function createNodeMetrics(nodes, options, includeLabels) {
  function withNode(id, measure) {
    const node = nodes[id];
    return node !== undefined ? measure(node, includeLabels) : null;
  }

  return {
    legacyRadius: (id, withLabels = false) =>
      withNode(id, node => nodeLayoutHeight(node, withLabels, options[id].e)),
    box: (id, mode) => withNode(id, node => nodeBox(node, mode)),
    circle: (id, mode) => withNode(id, node => nodeCircle(node, mode)),
    bodyRadius: id => withNode(id, nodeBodyRadius),
  };
}

/**
 * A node's box translated to where the node actually is.
 *
 * The measurement functions all work in node-local coordinates, centred on the origin, because
 * a node's size does not depend on its position. This is where position is applied.
 *
 * @param {(id: string, mode: number) => object|null} boxFor usually a metrics `box`
 */
export function nodeBoxAt(node, boxFor) {
  const box = boxFor(node.id, DETAIL.EVERYTHING);
  return box ? translateBox(box, node.x, node.y) : null;
}

/** Bounds enclosing every node, at its current position. Null when there are none. */
export function boundsOfNodes(nodes, boxFor) {
  const boxes = [];
  forEachValue(nodes, node => {
    const box = nodeBoxAt(node, boxFor);
    if (box) boxes.push(box);
  });
  return unionBoxList(boxes);
}

/**
 * Centre of a set of nodes, measured on bodies alone.
 *
 * `DETAIL.BODY` deliberately: a centre computed with labels included would drift toward whichever
 * side the labels happen to sit on.
 *
 * @param {object[]} nodeList
 * @param {(node: object) => object} nodeFor resolves a list entry to a measurable node
 */
export function centreOfNodes(nodeList, nodeFor) {
  if (nodeList.length === 0) return undefined;
  const boxes = nodeList.map(node =>
    translateBox(nodeBox(nodeFor(node), DETAIL.BODY), node.x, node.y)
  );
  return boxCentre(unionBoxList(boxes) ?? createUniformBox());
}

/**
 * Bounds enclosing items that already carry a cached bounding box in `bb`.
 *
 * Accepts an array or a keyed object, because callers hold node collections in both shapes.
 */
export function boundsOfCachedBoxes(items) {
  const boxes = [];
  const add = item => boxes.push(translateBox(item.bb, item.x, item.y));
  if (Array.isArray(items)) items.forEach(add);
  else forEachValue(items, add);
  return unionBoxList(boxes);
}
