/**
 * Routing same-level edges around the nodes that sit between their endpoints.
 *
 * A "internal link" is an edge whose two ends share a level. It cannot be drawn straight without passing through
 * whatever sits between them, so it bows out to one side. This decides which side, how far, and — when several such
 * edges share the same pair of endpoints — how to fan them out so they stay distinguishable.
 *
 * The side is chosen by counting what is in the way. Every node strictly between the two endpoints has edges going
 * up to the previous level and down to the next; the detour goes round whichever side carries **fewer** links, since
 * that is the side where it will cross least.
 *
 * Refactored from the minified bundle:
 *   bb -> assignInternalLinkOffsets   xb -> applyOrientationToLevels
 *   vb -> toNonNegativeNumber         Ab -> ORIENTATIONS
 */

import { forEachValue, isFiniteNumber } from '../chart/coreUtils.js';
import { DUMMY_ID_PATTERN } from '../layout-core/layoutGeometry.js';
import { visitExpandingGroups } from '../packing-core/gridArranger.js';
import { orientationTransform } from '../layout-core/treeLayout.js';

/** The directions a sequential layout can flow in. */
export const ORIENTATIONS = ['up', 'down', 'left', 'right'];

/** Clearance added beyond the widest node in the way. */
const BASE_CLEARANCE = 20;

/** Preferred gap between the fanned-out members of a bundle. */
const PREFERRED_FAN_STEP = 40;

/** However tight things get, fanned links stay at least this far apart. */
const MIN_FAN_STEP = 10;

/**
 * Chooses a detour side and offset for every same-level edge.
 *
 * Writes `{off}` into `offsetsOut`, keyed by sub-link id. The sign of `off` carries the side, so the renderer needs
 * no separate flag.
 *
 * **Nothing is written when every node between the endpoints is a dummy.** A dummy occupies no visual space, so
 * there is nothing to detour around and the edge can be drawn straight. That is why the whole body is guarded rather
 * than an offset of 0 being written — an absent entry and a zero offset are different downstream.
 *
 * **How far out.** The offset starts at the widest in-between node plus a fixed clearance, grows with how far apart
 * the endpoints are horizontally, and is then capped at half the relevant inter-level gap so a detour never bleeds
 * into a neighbouring level. Which gap that is depends on the side chosen: the current level's gap going one way,
 * the previous level's going the other. At level 0 there is no previous gap, so it falls back to the largest gap in
 * the graph.
 *
 * **Fanning.** Members of a bundle are stacked outwards at `PREFERRED_FAN_STEP` intervals. If the stack would exceed
 * the cap, the step shrinks to fit, but never below `MIN_FAN_STEP` — legibility is preferred over staying inside the
 * level gap.
 *
 * PRESERVED DEVIATIONS (GAPS §5), three:
 *
 *  1. **The tie-break changes both the metric and the population.** The side is normally chosen from summed
 *     `numLinks` over the nodes *between* the endpoints. When those two sums come out equal, both are recomputed
 *     from `parentEdges.length`/`childEdges.length` — an edge **count**, ignoring `numLinks` — and over the two
 *     **endpoint** nodes instead of the ones in between. So the fallback answers a different question from the
 *     primary test. Left as found; it only fires on an exact tie, but it is not a refinement of the primary metric.
 *  2. **`orderPos` is used as an index into the level's vertex array.** That holds while the two agree, which
 *     `compactOrderPositions` maintains — but only up to the first node lacking a barycenter, past which they can
 *     diverge. A divergence here silently measures the wrong span of nodes.
 *  3. The horizontal term divides by `baseGap`, so a tighter graph produces a *larger* detour for the same endpoint
 *     separation. Reads like the reciprocal of the intent, but it is unambiguous in the artifact.
 *
 * @param {Array<{c: (string|number), level: number, id1: string, id2: string, links: Array}>} internalLinks
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {Object<string, object>} itemsById
 * @param {string} [orientation] flow direction; `right` and `up` invert the side
 * @param {number} baseGap
 * @param {Object<string, {off: number}>} offsetsOut mutated
 * @param {number[]} levelGaps the gap below each level, as returned by `assignVerticalCoordinates`
 * @param {string|number} [componentKey] when given, only links in this component are processed
 */
export function assignInternalLinkOffsets(
  internalLinks, byComponentAndLevel, itemsById, orientation = 'down',
  baseGap, offsetsOut, levelGaps, componentKey,
) {
  const largestGap = Math.max(...levelGaps);

  for (let at = 0; at < internalLinks.length; at++) {
    const link = internalLinks[at];

    if (componentKey !== undefined && link.c !== componentKey) continue;

    // Order the bundle by where its members already sit, so the fan comes out monotonic.
    // A member with no offset yet sorts to the end.
    link.links.sort((a, b) => (
      (a.off !== undefined ? a.off * a.sign : Infinity)
      - (b.off !== undefined ? b.off * b.sign : Infinity)
    ));

    const levelVertices = byComponentAndLevel[link.c][link.level].vertices;

    const posA = itemsById[link.id1].orderPos;
    const posB = itemsById[link.id2].orderPos;
    const [from, to] = posA < posB ? [posA, posB] : [posB, posA];

    // Which way "outwards" is, before the link counts get a say.
    let side = posA < posB ? 1 : -1;
    if (orientation.match(/right|up/)) side *= -1;

    /** Summed links running up from the nodes in the way. */
    let parentLinks = 0;
    /** Summed links running down from them. */
    let childLinks = 0;
    /** Widest node in the way, across the levels. */
    let widest = 0;
    /** Whether everything in the way is a dummy, and so takes no space. */
    let allDummies = true;

    for (let n = from + 1; n < to; n++) {
      const between = itemsById[levelVertices[n]];

      if (!DUMMY_ID_PATTERN.test(between.id)) allDummies = false;

      for (let k = 0; k < between.parentEdges.length; k++) {
        parentLinks += between.parentEdges[k].numLinks;
      }
      for (let k = 0; k < between.childEdges.length; k++) {
        childLinks += between.childEdges[k].numLinks;
      }

      const extent = between.extentsBetweenLevels
        ? Math.max(between.extentsBetweenLevels.before, between.extentsBetweenLevels.after)
        : between.r;
      widest = Math.max(widest, extent);
    }

    // Nothing solid in the way, so no detour is recorded at all.
    if (allDummies) continue;

    if (childLinks === parentLinks) {
      // See deviation 1: different metric, different nodes.
      parentLinks = itemsById[levelVertices[from]].parentEdges.length
        + itemsById[levelVertices[to]].parentEdges.length;
      childLinks = itemsById[levelVertices[from]].childEdges.length
        + itemsById[levelVertices[to]].childEdges.length;
    }

    // Go round the side carrying fewer links.
    const chosenSide = childLinks < parentLinks ? -side : side;

    // Half the gap on the side we are detouring into; level 0 has no previous gap.
    const gapIndex = chosenSide === -1 ? link.level : link.level - 1;
    const cap = (levelGaps[gapIndex] ?? largestGap) / 2;

    let offset = widest + BASE_CLEARANCE;
    offset += Math.abs(itemsById[link.id1].x - itemsById[link.id2].x) / baseGap;
    offset = Math.min(offset, cap);

    let fanStep = PREFERRED_FAN_STEP;
    const fanned = link.links.length - 1;

    // Only possible when fanned > 0, since offset was just capped at `cap`.
    if (offset + fanned * fanStep > cap) {
      fanStep = Math.max(MIN_FAN_STEP, (cap - offset) / fanned);
    }

    for (let n = 0; n < link.links.length; n++) {
      const member = link.links[n];
      offsetsOut[member.id] = { off: chosenSide * member.sign * (offset + n * fanStep) };
    }
  }
}

/**
 * Applies the flow orientation to every node in every level.
 *
 * The layout always computes coordinates as though the graph flowed downwards; this reflects or transposes them at
 * the end. Groups are expanded so members move with their pseudo-node.
 *
 * @param {Object<string, object>} itemsById mutated
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {string} orientation
 */
export function applyOrientationToLevels(itemsById, byComponentAndLevel, orientation) {
  const transform = orientationTransform(orientation);

  forEachValue(byComponentAndLevel, (levels) => {
    for (let at = 0; at < levels.length; at++) {
      visitExpandingGroups(levels[at].vertices, itemsById, transform);
    }
  });
}

/**
 * Coerces a user-supplied value to a non-negative finite number, or falls back.
 *
 * Rejects `null`, booleans and the empty string **before** coercing, because each of those would otherwise become a
 * valid number — `+null` and `+false` are 0, `+''` is 0, `+true` is 1 — and silently accepting `false` as 0 would
 * turn a mistyped option into a real setting.
 *
 * PRESERVED DEVIATION (GAPS §5). **Arrays are not rejected**, so `[]` becomes 0 and `[5]` becomes 5. Given the
 * trouble the artifact goes to over `null`, `false` and `''`, this looks like an omission from the same list — but
 * it is unambiguous, so it stands.
 *
 * @param {*} value
 * @param {number} fallback
 */
export function toNonNegativeNumber(value, fallback) {
  if (value === null || typeof value === 'boolean' || value === '') return fallback;

  const asNumber = +value;
  return isFiniteNumber(asNumber) && asNumber >= 0 ? asNumber : fallback;
}
