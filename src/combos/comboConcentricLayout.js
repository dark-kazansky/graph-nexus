/**
 * Arranging the children of an open combo in concentric rings.
 *
 * Not a general circle-packing algorithm. Small child counts get **hand-tuned arrangements** — a
 * single centred node, a vertical pair, a triangle, a diamond — because a generic packer produces
 * visibly lopsided results at those sizes and combos with two or three children are common. From
 * five children up, nodes are laid into rings whose radius grows to fit whatever it is given.
 *
 * Children are sorted **largest first** throughout, so the biggest nodes take the inner positions
 * where space is cheapest and the small ones fill the outer rings.
 *
 * Refactored from the minified bundle: `Op` -> createComboConcentricLayout.
 */

import { applyDefaults, indexById } from '../chart/coreUtils.js';
import { expandBox } from '../geometry/geometry.js';
import { clampTightness } from '../layout-core/layoutGeometry.js';
import { tightnessToSpacing } from '../layout-core/layoutSizing.js';
import { nodeSizer } from '../layout-core/phasedLayout.js';
import { HALF_PI, TWO_PI, paddingMultiplier } from './comboPacking.js';

/** Default padding between packed children, and between rings. */
const DEFAULT_PADDING = 8;
const DEFAULT_RADIAL_PADDING = 0;

/**
 * Rotation applied to the small fixed arrangements: -15°.
 *
 * Purely cosmetic. A triangle sitting exactly on the axes looks like a diagram; tilting it slightly
 * reads as organic. The same angle is reused to nudge a four-item ring, so the two agree.
 */
const TILT = -Math.PI / 12;

/** Below this many children a ring layout is skipped in favour of a fixed arrangement. */
const MIN_FOR_RINGS = 5;

/**
 * When a ring layout has fewer than this many children left to place, they are all forced into the
 * current ring rather than starting another. A final ring holding one or two nodes looks like a
 * mistake, so the ring is grown instead.
 */
const MIN_REMAINDER_FOR_NEW_RING = 5;

/** Bounds for the size attenuation curve applied to child radii. */
const SIZER_RANGE = { min: 1.5, max: 4 };

/**
 * Builds the layout. The two returned functions are exposed separately because the comparator is
 * reused by callers that need the same largest-first ordering.
 */
export function createComboConcentricLayout() {
  const sinTilt = Math.sin(TILT);
  const cosTilt = Math.cos(TILT);

  /**
   * Orders children largest first, breaking ties by id.
   *
   * The id tiebreak matters more than it looks: without it, equal-sized nodes would be ordered by
   * whatever `Object.keys` happened to yield, so a combo could re-arrange itself between renders
   * with no change to the data.
   */
  const compareCircles = (left, right) => {
    if (left.actualRadius === right.actualRadius) {
      if (left.id === right.id) return 0;
      return left.id < right.id ? -1 : 1;
    }
    return left.actualRadius < right.actualRadius ? 1 : -1;
  };

  /**
   * @param {Object<string, object>} childrenById the nodes to arrange
   * @param {object} sizes provides `bodyRadius`, `circle` and `box` per id
   * @param {object} [layoutOptions] `padding`, `radialPadding`, `tightness`
   * @returns {Object<string, object>} placed nodes keyed by id, carrying `x`, `y`, `r` and `bb`
   */
  const concentricLayout = (childrenById, sizes, layoutOptions) => {
    if (!childrenById || !(Object.keys(childrenById).length > 0)) return {};

    const children = Object.values(childrenById);

    const options = applyDefaults(layoutOptions, {
      padding: DEFAULT_PADDING,
      radialPadding: DEFAULT_RADIAL_PADDING,
    });
    const { padding, tightness } = options;

    /*
     * Attenuation derived from tightness, remapped from the 0..10 dial onto -1..1. A tighter setting
     * attenuates size differences more, so a combo of very unequal nodes packs closer.
     */
    const attenuation = clampTightness(tightness) / 5 - 1;

    // Half the child count, which is what the sizer expects as its node-count basis.
    const sizerBasis = Object.keys(childrenById).length / 2;
    const sizer = nodeSizer(sizerBasis, attenuation, SIZER_RANGE);

    const bodyRadii = children.map(child => sizes.bodyRadius(child.id));
    const circles = children.map(child => sizes.circle(child.id, 1));
    const boxes = children.map(child => sizes.box(child.id, 1));

    /** Packing radii: attenuated rather than actual, so one huge node cannot dominate. */
    const packingRadii = children.map((child, at) => sizer(bodyRadii[at], circles[at].r));

    // Padding is scaled twice over: once by tightness, once by how large these nodes are.
    const paddingScale = tightnessToSpacing(tightness) * paddingMultiplier(packingRadii);
    const gap = padding * paddingScale;

    const circleById = Object.fromEntries(children.map((child, at) => [child.id, circles[at]]));

    /**
     * The working records. `r` is the padded packing radius used for placement, while
     * `actualRadius` is the true drawn size used for sorting and for ring-width decisions.
     * `dx`/`dy` carry the offset of the node's circle from its own origin.
     */
    const placed = children.map((child, at) => ({
      id: child.id,
      x: child.x,
      y: child.y,
      r: packingRadii[at] + gap,
      actualRadius: circles[at].r,
      bb: expandBox(boxes[at], gap),
      dx: circles[at].x,
      dy: circles[at].y,
    }));

    placed.sort(compareCircles);

    /** Rings accumulated by `startRing`, positioned later by `positionRings`. */
    const rings = [];

    let next = 0;
    let ringRadius = 0;
    let previousRadius;
    let firstRingOffset;
    let current = placed[next++];

    /** One child: dead centre. */
    const placeOne = () => {
      placed[0].x = 0;
      placed[0].y = 0;
    };

    /**
     * Two children: stacked vertically, touching, centred on the origin.
     *
     * Positioned from their bounding boxes rather than their radii, so labels below a node are
     * accounted for and the pair does not visually overlap. `dy` is zeroed because the box already
     * expresses the offset.
     *
     * @returns {number} the half-height used, which the ring code takes as its starting radius
     */
    const placeTwo = () => {
      const top = current;
      const bottom = placed[next++];

      const halfHeight = ((top.bb.y2 - top.bb.y1) + (bottom.bb.y2 - bottom.bb.y1)) / 2;

      top.x = 0;
      top.y = -halfHeight - top.bb.y1;
      bottom.x = 0;
      bottom.y = halfHeight - bottom.bb.y2;
      top.dy = 0;
      bottom.dy = 0;

      return halfHeight;
    };

    /**
     * Three children: a triangle, tilted by `TILT`.
     *
     * The circumradius `(r1 + r2) / sqrt(3)` is the equilateral-triangle relation — for three
     * mutually touching circles of radius r the centres sit at r/sqrt(3)·... — approximated here
     * from the two largest so unequal children still fit. The third is placed at 1.25π, i.e. down
     * and left, and the whole figure is shifted by half the radius difference to re-centre it.
     */
    const placeThree = () => {
      const first = current;
      const second = placed[next++];
      const third = placed[next++];

      const circumradius = (first.r + second.r) / Math.sqrt(3);
      const recentre = (first.r - second.r) / 2;
      const thirdAngle = 1.25 * Math.PI;

      first.x = circumradius * sinTilt;
      first.y = -circumradius * cosTilt + recentre;
      second.x = circumradius * cosTilt;
      second.y = -circumradius * sinTilt + recentre;
      third.x = circumradius * Math.sin(thirdAngle);
      third.y = -circumradius * Math.cos(thirdAngle) + recentre;
    };

    /**
     * Four children: a diamond.
     *
     * The swap when all three trailing radii are equal is not cosmetic. With equal sizes the sort's
     * id tiebreak decides the order, which would place children alphabetically around the diamond;
     * exchanging two of them restores the arrangement the geometry below assumes. Preserved exactly,
     * including that it indexes `placed` directly rather than the local variables.
     */
    const placeFour = () => {
      const anchor = current;
      let second = placed[next++];
      let third = placed[next++];
      const fourth = placed[next++];

      if (second.r === third.r && third.r === fourth.r) {
        second = placed[2];
        third = placed[1];
      }

      const span = anchor.r + third.r;
      const halfWidth = Math.sqrt(span * span - anchor.r * anchor.r);
      const offset = anchor.r - second.r;
      const tilted = sinTilt * halfWidth;

      anchor.x = -second.r;
      anchor.y = -tilted;
      second.x = anchor.r;
      second.y = tilted;
      third.x = offset + tilted;
      third.y = -halfWidth;
      fourth.x = offset - tilted;
      fourth.y = halfWidth;
    };

    /**
     * Opens a ring and fills it until the circumference runs out.
     *
     * The ring's radius steps out by the previous node's radius, this one's, and any radial padding,
     * so consecutive rings clear each other. Nodes are then admitted while budget remains, where the
     * budget is the circumference less the diameters already committed.
     *
     * The tail case is the interesting part: if fewer than five children remain unplaced, they are
     * *all* forced into this ring and the radius is recomputed to accommodate them, because a final
     * ring of one or two nodes looks like an error. The recomputed radius is derived from the total
     * committed diameter rather than by trial, so it fits exactly.
     */
    const startRing = () => {
      ringRadius += current.r + previousRadius + options.radialPadding;
      previousRadius = current.r;

      const circumference = TWO_PI * ringRadius;

      // The first node's own diameter is committed up front.
      let budget = circumference - 2 * current.r;

      const ring = { items: [], radius: ringRadius, spaceLeft: 0, circumference };
      rings.push(ring);

      while (current && budget > 0) {
        ring.items.push(current);
        current = placed[next++];
        if (current) budget -= 2 * current.r;
      }

      // The node that broke the budget was never added, so give its allowance back.
      if (current) budget += 2 * current.r;
      ring.spaceLeft = budget;

      if (current && placed.length - next < MIN_REMAINDER_FOR_NEW_RING) {
        let extraDiameter = 0;
        while (current) {
          extraDiameter += 2 * current.r;
          ring.items.push(current);
          current = placed[next++];
        }

        // Grow the ring to exactly hold what it now contains.
        ring.radius = (circumference - budget + extraDiameter) / TWO_PI;
        ring.circumference = TWO_PI * ring.radius;
        ring.spaceLeft = 0;
      }
    };

    /**
     * Spreads each ring's nodes around it, allocating angle in proportion to size.
     *
     * A node's share of the ring is its diameter over the *used* circumference, so a large node
     * takes a wider arc and gaps stay even. Angles are measured from `-HALF_PI`, i.e. straight up.
     *
     * Each node is then offset by half its own arc so it is centred on its slot rather than starting
     * at it. A four-item ring gets the extra `TILT` so it does not sit squarely on the axes — the
     * same nudge the fixed arrangements use.
     */
    const positionRings = () => {
      rings.forEach((ring) => {
        const anglePerUnit = TWO_PI / (ring.circumference - ring.spaceLeft);

        let angle = 0;
        let centring = anglePerUnit * ring.items[0].r;
        if (ring.items.length === 4) centring -= TILT;

        ring.items.forEach((item) => {
          const halfArc = anglePerUnit * item.r;
          const at = angle + halfArc;

          item.x = ring.radius * Math.cos(at - HALF_PI - centring);
          item.y = ring.radius * Math.sin(at - HALF_PI - centring);

          angle += anglePerUnit * (2 * item.r);
        });
      });
    };

    if (placed.length === 1) {
      placeOne();
    } else if (placed.length === 2) {
      placeTwo();
    } else if (placed.length === 3) {
      placeThree();
    } else if (placed.length === 4) {
      placeFour();
    } else if (placed.length > 4) {
      /*
       * Choosing a centre for five or more.
       *
       * The three largest are compared: if the third is still more than half the largest, the sizes
       * are similar enough that a triangle makes a good hub. If only the second is, a vertical pair
       * does. Otherwise one node is clearly dominant and goes in the middle alone.
       *
       * The `> 10` guard means small-but-not-tiny combos always take the single centre, since a
       * triangular hub only pays off once there are enough outer nodes to ring it.
       */
      const topThree = placed.slice(0, 3)
        .map(item => circleById[item.id].r)
        .sort((a, b) => b - a);
      const largest = topThree[0];

      let pairHalfHeight;

      if (topThree[2] / largest > 0.5 && placed.length > 10) {
        placeThree();
      } else if (topThree[1] / largest > 0.5 && placed.length > 10) {
        pairHalfHeight = placeTwo();
      } else {
        placeOne();
      }

      /*
       * Where the first ring starts. A vertical pair reports its own half-height; otherwise the
       * hub's topmost extent is used. Note this reads `placed[0]` regardless of which arrangement
       * ran, which is correct because every branch puts a hub node there.
       */
      previousRadius = pairHalfHeight ?? (Math.abs(placed[0].y - placed[0].r) + options.radialPadding);

      current = placed[next++];
      while (current) startRing();
      positionRings();
    }

    /*
     * Report using the *actual* geometry, not the padded packing values. Positions were computed
     * with padding included, but callers need real radii and unpadded boxes to draw with.
     */
    const result = indexById(placed);
    children.forEach((child, at) => {
      result[child.id].r = circles[at].r;
      result[child.id].bb = boxes[at];
    });

    return result;
  };

  return { compareCircles, concentricLayout };
}
