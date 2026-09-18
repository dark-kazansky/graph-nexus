/**
 * The ring of coloured arcs drawn around a node — its "donut".
 *
 * Artifact provenance (22591-22617): `eI` -> `describeDonut`, `$M` -> `SEAM_OVERLAP`.
 *
 * A donut is a set of proportional segments on a circle just outside the node, like a pie chart bent
 * into a ring. `values` give the proportions, `colours` the fills (cycled if there are fewer colours
 * than values), `w` the ring's thickness and `bw` the gap left between adjacent segments.
 *
 * Segments run **clockwise from the top**, and the first one starts half a gap before top dead centre
 * so the ring looks symmetric rather than having its first gap flush against the vertical.
 */

import { PrimitiveType } from '../core/constants.js';
import { makeCircleDescriptor } from '../items/itemStyleRendering.js';
import { ID_SUFFIX_SEPARATOR } from '../core/constants.js';

/**
 * A tiny angular overlap, used **only when no gap was asked for**.
 *
 * Adjacent arcs that share an exact boundary leave a visible hairline seam once antialiased, because
 * neither arc quite covers the last fraction of a pixel. Extending each segment by `PI / 256` past its
 * neighbour hides that. It is deliberately far smaller than any perceptible segment, so it changes
 * the ring's appearance only by removing the seam.
 *
 * Not applied when `bw` is non-zero: there the gap is intentional and overlapping would eat into it.
 */
const SEAM_OVERLAP = Math.PI / 256;

/** Where the ring starts: top dead centre, in the `startAngle`/`endAngle` convention. */
const TOP_OF_CIRCLE = -Math.PI / 2;

/**
 * The arc descriptors for an item's donut, or `undefined` when it has none.
 *
 * Three early exits, all returning `undefined` rather than an empty list:
 *  - no `donut` on the item;
 *  - no ring thickness, or a non-positive one — a zero-thickness ring is nothing to draw.
 *
 * ### The single-segment case
 * When exactly **one** value is positive the result is a **full circle**, not an arc. That is the right
 * answer and not a shortcut: one segment covering the whole ring has no neighbour to be separated
 * from, so there is no gap and no start angle, and drawing it as an arc from `-PI/2` round to `-PI/2`
 * would produce either nothing or a seam depending on the renderer. It takes the colour of whichever
 * value was positive — tracked as `lastPositiveIndex` during the count, which is why that variable
 * exists at all.
 *
 * ### The geometry
 * The ring's radius is `min(halfWidth, halfHeight) + nodeBorderWidth - gapWidth`, so it hugs the
 * node's *shorter* axis and sits inside the node's own border.
 *
 * The gap between segments is specified as a **width in pixels**, not an angle, so it is converted:
 * `gapAngle = gapWidth / gapReferenceRadius`, the small-angle arc-length relation. Note the reference
 * radius is `min extent + bw / 2` — the ring's *mid-line* rather than the radius used for drawing,
 * which is what keeps the visual gap even along the ring's whole thickness.
 *
 * The angle left for the segments themselves is a full turn minus every gap. **If the gaps consume the
 * whole circle, nothing is emitted** — the guard is `availableAngle > 0`, and the result is an empty
 * array rather than a ring of inverted arcs.
 *
 * ### DEFECT IN THE ORIGINAL — NOT CHANGED, FLAGGED
 * The seam-overlap branch tests `index !== positiveCount - 1` to decide whether a segment is the last
 * one. It compares an **array index** against a count of **positive** values. Those agree only when
 * every value is positive; with any zero in the list the array is longer than the positive count, so
 * the test fires on the wrong segment. The consequences are small but real: a segment in the middle
 * misses its overlap and shows a hairline seam, while the true last segment gains one and overlaps the
 * first.
 *
 * Transcribed as found. The correct test would be "is this the last positive value", which needs an
 * index the artifact does not track. Pinned by a test using a list containing a zero, so the behaviour
 * cannot change silently.
 *
 * @param {object} item the node, read for `id` and `donut`
 * @param {{halfWidth: number, halfHeight: number, bw?: number}} shape the node's measured extent
 * @returns {object[]|undefined}
 */
export function describeDonut(item, shape) {
  const { donut } = item;
  if (!donut) return undefined;
  const { bw: gapWidth, w: thickness, c: colours, v: values } = donut;
  if (!thickness || thickness <= 0) return undefined;

  const { halfWidth, halfHeight, bw: nodeBorderWidth = 0 } = shape;
  const gap = gapWidth || 0;
  const radius = Math.min(halfWidth, halfHeight) + nodeBorderWidth - gap;
  const idPrefix = `${item.id}${ID_SUFFIX_SEPARATOR}`;

  let positiveCount = 0;
  let lastPositiveIndex = -1;
  values.forEach((value, index) => {
    if (value > 0) {
      positiveCount++;
      lastPositiveIndex = index;
    }
  });

  if (1 === positiveCount) {
    return [makeCircleDescriptor(
      `${idPrefix}do${lastPositiveIndex}`, 0, 0, radius,
      { width: thickness, colour: colours[lastPositiveIndex] },
    )];
  }

  const arcs = [];
  const total = values.reduce((sum, value) => sum + value, 0);
  const gapReferenceRadius = Math.min(halfWidth, halfHeight) + nodeBorderWidth / 2;
  const gapAngle = gap / gapReferenceRadius;
  const availableAngle = 2 * Math.PI - gapAngle * positiveCount;
  const firstStart = TOP_OF_CIRCLE + gapAngle / 2;

  if (availableAngle > 0) {
    // The accumulator is the next segment's start angle; the arcs are collected by side effect and
    // the reduce's own result is discarded.
    values.reduce((nextStart, value, index) => {
      let startAngle = nextStart;
      // A zero value occupies no arc and consumes no gap, so the cursor does not advance.
      if (0 === value) return startAngle;
      let endAngle = startAngle + (availableAngle * value) / total;
      const followingStart = endAngle + gapAngle;
      const fill = colours[index % colours.length];
      if (0 === gap) {
        if (0 === index) startAngle -= SEAM_OVERLAP;
        else if (index !== positiveCount - 1) endAngle += SEAM_OVERLAP;
      }
      arcs.push({
        type: PrimitiveType.arc,
        x: 0,
        y: 0,
        r: radius,
        startAngle,
        endAngle,
        fill,
        width: thickness,
        id: `${idPrefix}do${index}`,
      });
      return followingStart;
    }, firstStart);
  }
  return arcs;
}
