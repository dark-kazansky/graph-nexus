/**
 * Radial hierarchy: levels become concentric rings.
 *
 * The layout is computed as an ordinary left-to-right hierarchy first, then wrapped: a node's **x position
 * becomes its angle** and its **level becomes its ring radius**. So all the ordering and crossing-reduction
 * work done in Cartesian terms carries over unchanged.
 *
 * The hard part is the ring radii. Two nodes at nearly the same angle need a large radius to be far enough
 * apart, so each ring's radius is solved from the tightest angular gap it contains — and rings grow outwards
 * monotonically, each starting from the previous one.
 *
 * Refactored from the minified bundle:
 *   Sy -> layoutRadial   Ly -> groupByComponentAndLevel
 *   By -> meanRealNodeRadius   Ty -> applyOrientation
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { boxAroundPoints } from '../../geometry/geometry.js';
import { clampTightness, DUMMY_ID_PREFIX } from '../../layout-core/layoutGeometry.js';
import { orientationTransform } from '../../layout-core/treeLayout.js';

/** Matches the synthetic ids created by the dummy phase. */
const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/** Fixed slack added to the angular span so the last node does not wrap onto the first. */
const ANGULAR_MARGIN = 24;

/** Initial ring separation, as a multiple of the node radius. */
const RING_SPACING_FACTOR = 4;

/** An innermost ring holding fewer than this many nodes is pulled in. */
const SPARSE_INNER_RING = 3;

const TWO_PI = 2 * Math.PI;

/**
 * Groups vertices and edges by component and level.
 *
 * The result is `byComponent[componentId][level] = { vertices, edges }`, with `vertices` an **array of ids**
 * and `edges` an **array of edge objects**. That asymmetry is preserved from the artifact; see GAPS.md §5.
 *
 * Anything without a `level` is skipped — an unlevelled item has no ring to belong to.
 */
export function groupByComponentAndLevel(itemsById, edges) {
  const byComponent = {};

  const add = (componentId, level, kind, entry) => {
    byComponent[componentId] = byComponent[componentId] || [];
    byComponent[componentId][level] = byComponent[componentId][level] || {
      vertices: [], edges: [],
    };
    byComponent[componentId][level][kind] = byComponent[componentId][level][kind] || [];
    byComponent[componentId][level][kind].push(entry);
  };

  forEachValue(itemsById, (item, id) => {
    if ('level' in item) add(item.c, item.level, 'vertices', id);
  });

  for (let at = 0; at < edges.length; at++) {
    if ('level' in edges[at]) add(edges[at].c, edges[at].level, 'edges', edges[at]);
  }

  return byComponent;
}

/**
 * Mean radius of the **real** levelled nodes.
 *
 * Dummies are excluded because their radius is a placeholder, not a measurement — including them would drag
 * the mean towards the dummy extent and misjudge how much room the real content needs.
 *
 * Returns NaN when there are no real levelled nodes, since the divisor is then zero. Preserved; see
 * GAPS.md §5.
 */
export function meanRealNodeRadius(itemsById) {
  let total = 0;
  let count = 0;

  forEachValue(itemsById, (item) => {
    if (!('level' in item) || DUMMY_ID_PATTERN.test(item.id)) return;
    total += item.r;
    count += 1;
  });

  return total / count;
}

/**
 * Applies a growth-direction transform to every levelled vertex.
 *
 * Walks the level structure rather than the item dictionary, so items excluded from the layering are left
 * untouched.
 */
export function applyOrientation(itemsById, byComponent, direction) {
  const transform = orientationTransform(direction);

  forEachValue(byComponent, (levels) => {
    for (let level = 0; level < levels.length; level++) {
      const ids = levels[level].vertices;
      for (let at = 0; at < ids.length; at++) transform(itemsById[ids[at]]);
    }
  });
}

/**
 * Places every node on a ring, converting x to angle and level to radius.
 *
 * @param {Object<string, object>} itemsById mutated: nodes gain final `x`/`y`
 * @param {Object<string, Array>} byComponent from `groupByComponentAndLevel`
 * @param {Array} components used for each component's x-extent
 * @param {number} nodeRadius the layout's nominal node radius
 * @param {number} tightness 0..10
 */
export function layoutRadial(itemsById, byComponent, components, nodeRadius, tightness) {
  /**
   * Adds spacing to a grown radius.
   *
   * Full spacing when the radius actually had to grow, half when it did not — a ring that already fits its
   * contents needs only a token separation from the one inside it. Falls back to the unpadded radius if
   * padding would leave it non-positive.
   */
  const withSpacing = (radius, growth, spacing) => {
    const padded = growth > 0 ? radius + spacing : radius + spacing / 2;
    return padded > 0 ? padded : radius;
  };

  /** Angles and radii for the ring currently being placed. */
  let ring;

  /**
   * The radius a ring needs so no two adjacent nodes overlap.
   *
   * For each adjacent pair, `(r1 + r2) / (theta1 - theta2)` is the radius at which their angular separation
   * is exactly enough to clear both — the arc length must cover both radii. The largest such requirement
   * across the ring wins, and it never shrinks below the radius already reached.
   *
   * A single node on the innermost ring goes to the centre, since it needs no separation from anything.
   */
  const radiusToFit = (ids, currentRadius, spacing, isInnermost) => {
    if (isInnermost && ids.length === 1) return 0;

    let required = currentRadius;
    for (let at = 1; at < ids.length; at++) {
      const outer = ring[ids[at]];
      const inner = ring[ids[at - 1]];
      required = Math.max((outer.r + inner.r) / (outer.a - inner.a), required);
    }

    return withSpacing(required, required - currentRadius, spacing);
  };

  const spacing = 10 * (5 - clampTightness(tightness));

  forEachValue(byComponent, (levels, componentKey) => {
    // The component's x-extent sets the scale for the angle conversion.
    const bounds = boxAroundPoints(components[+componentKey].vertices);

    let radius = 0;
    let previousRadius = radius;
    let ringSeparation = RING_SPACING_FACTOR * nodeRadius;
    let widestJump = ringSeparation;

    const angularMargin = 2 * nodeRadius + ANGULAR_MARGIN;

    for (let level = 0; level < levels.length; level++) {
      const ids = levels[level].vertices;

      ring = {};

      for (let at = 0; at < ids.length; at++) {
        const id = ids[at];
        const item = itemsById[id];

        // x, measured from the component's left edge, scaled onto a full turn. The margin means the
        // rightmost node stops short of the leftmost rather than coinciding with it.
        let angle = item.x - bounds.x1;
        const span = bounds.x2 - bounds.x1 + angularMargin;
        angle *= TWO_PI / span;

        if (angle < 0 || angle > TWO_PI) {
          throw new Error('[Radial] Theta angle should be in the range [0; 2*PI]');
        }

        ring[id] = { a: angle, r: item.r };
      }

      previousRadius = radius;

      // The innermost ring is separated by only half the usual amount, and not at all if it is a lone node.
      if (level === 0) {
        if (ids.length > 1) radius += ringSeparation / 2;
      } else {
        radius += ringSeparation;
      }

      /*
       * CORRUPTION FIXED (GAPS.md §2l, line 11373). The artifact reads
       *
       *     s = (o.r + [].r) / (o.a - [].a);
       *
       * with two **empty array literals** used as objects, and `o` being the id array so `o.r` is undefined
       * as well — every operand wrong. The reconstruction is `radiusToFit(...)`: that helper's body holds
       * exactly this expression, correctly written, over consecutive pairs, and it was otherwise **never
       * called** — as was `withSpacing`, which only it invokes. Two nested dead helpers is impossible.
       *
       * Left as found, every ring radius is NaN and the whole layout collapses to the centre.
       */
      radius = radiusToFit(ids, radius, spacing, level === 0);

      /*
       * A ring that had to jump much further out than any before it widens the running separation, so
       * subsequent rings are spaced to match rather than bunching up behind it.
       */
      if (radius - previousRadius > widestJump) {
        widestJump = radius - previousRadius + 1;
        ringSeparation = Math.max(ringSeparation, widestJump / 2);
        // A sparse innermost ring does not warrant the full jump.
        if (level === 0 && ids.length < SPARSE_INNER_RING) radius /= 2;
      }

      for (let at = 0; at < ids.length; at++) {
        const item = itemsById[ids[at]];
        item.x = radius * Math.cos(ring[item.id].a);
        item.y = radius * Math.sin(ring[item.id].a);
      }
    }
  });
}
