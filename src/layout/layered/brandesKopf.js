/**
 * Brandes-Köpf horizontal coordinate assignment.
 *
 * The standard method for giving a layered graph its x coordinates. It works in four passes — every combination
 * of {top-down, bottom-up} × {leftmost, rightmost} — and takes a per-node **median** of the four results. Doing
 * it four ways and averaging removes the bias any single sweep direction introduces, which is what makes the
 * output look balanced rather than pushed towards one corner.
 *
 * Each pass has three stages:
 *
 *  1. **Align.** Every node tries to align with its *median* neighbour on the previous level, subject to the
 *     alignments not crossing. Chains of aligned nodes form **blocks** that will share an x coordinate.
 *  2. **Place blocks.** Each block is pushed as far towards the sweep origin as its predecessors allow. Blocks
 *     that cannot be resolved locally record a separation against another block's **class**.
 *  3. **Shift classes.** Those recorded separations are resolved, moving whole classes at once.
 *
 * Refactored from the minified bundle:
 *   Dy -> sizeSplitFor   Oy -> alignToMedianNeighbour   Fy -> placeBlock
 *   Py -> alignOnePass   Gy -> assignOneCorner          Yy -> assignHorizontalCoordinates
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { DUMMY_ID_PREFIX } from '../../layout-core/layoutGeometry.js';
import { poolLevelsAcrossComponents, shiftedX } from '../../layout-core/sequentialAlignment.js';

/** Matches the synthetic ids created by the dummy phase. */
const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/**
 * A dummy created to detour a same-level edge, as opposed to one bridging levels.
 * Those are excluded from alignment for the reasons given in `sequentialAlignment.js`.
 */
const isIntraDummy = item => DUMMY_ID_PATTERN.test(item.id) && item.duType === 'intra';

/**
 * Whether an edge to this neighbour is an **inner segment** — one whose far end is a dummy.
 *
 * RECONSTRUCTED (GAPS.md §3). The artifact calls `.filter(og)`, and **`og` is declared nowhere in the bundle**,
 * so this threw `ReferenceError: og is not defined` on the first alignment attempt.
 *
 * The reconstruction is the canonical Brandes-Köpf rule: inner segments — the links of a long edge's dummy chain
 * — get **priority** when choosing an alignment partner, because a long edge should be drawn straight and that
 * only happens if its dummies align. The whole dummy-chain apparatus exists to make that possible, so this is
 * the predicate the algorithm requires at exactly this point.
 *
 * The original token is unrecoverable, so this is inference from the algorithm rather than a decode. See the
 * uncertainty note in GAPS.md.
 */
const isInnerSegment = id => DUMMY_ID_PATTERN.test(id);

/**
 * A node's extent either side of its alignment point, mirrored for a rightward pass.
 *
 * The rightward passes measure from the opposite edge, so `before` and `after` swap. Without this a node's
 * asymmetric extents would bias every rightward pass in the same direction as the leftward ones, defeating the
 * point of running both.
 */
export function sizeSplitFor(item, leftward) {
  if (leftward) return item.extentsAlongLevel;
  return {
    before: item.extentsAlongLevel.after,
    after: item.extentsAlongLevel.before,
  };
}

/**
 * Aligns a node with its median neighbour on the adjacent level, if that does not cross an existing alignment.
 *
 * Medians are computed over **slots**, not neighbours: a grouped pseudo-node occupies as many slots as it has
 * members, so a group of eight counts eight times when finding the middle. That keeps the alignment honest about
 * where the visual centre of mass is.
 *
 * For an even slot count there are two medians and both are tried, in an order depending on the sweep direction.
 * The `lastPos` guard is what prevents crossings: alignments must be discovered in increasing neighbour position,
 * so a candidate at or before the last successful one is rejected.
 *
 * CORRUPTION FIXED (GAPS.md §2m) — **five sites** in this function. The two median indices are computed into a
 * local array and then never read; instead the literals `"arrange"` and `"createLink"` appear where `e[0]` and
 * `e[1]` belong. They decode to exactly those, and the array being otherwise dead is the proof. Left as found,
 * `u[r + 1] <= "arrange"` compares a number against a string (always false, so neither walk loop ran) and
 * `"arrange" - u[r]` is NaN, so every `groupIdx` was NaN.
 *
 * @param {object} details the node's own record
 * @param {'parents'|'children'} side which adjacent level to align with
 * @param {number} lastPos position of the last successful alignment on that level
 * @param {Object<string, object>} detailsById
 * @param {boolean} leftward
 * @param {Object<string, object>} itemsById
 * @param {Function} sizeSplit `(id, groupIdx) => {before, after}`
 * @returns {number} the new `lastPos`
 */
export function alignToMedianNeighbour(
  details, side, lastPos, detailsById, leftward, itemsById, sizeSplit,
) {
  let candidates = details[side];

  // Inner segments take priority when any are present.
  const inner = details[side].filter(isInnerSegment);
  if (inner.length > 0) candidates = inner;

  /** Cumulative slot offset at which each candidate begins. */
  let slotCount = 0;
  const slotStarts = [];

  for (let at = 0; at < candidates.length; at++) {
    const candidate = itemsById[candidates[at]];
    slotStarts.push(slotCount);
    slotCount += candidate.group ? candidate.group.ids.length : 1;
  }

  if (slotCount <= 0) return lastPos;

  // The one or two middle slots. Equal for an odd count.
  const medianSlots = [
    Math.floor((slotCount + 1) / 2) - 1,
    Math.ceil((slotCount + 1) / 2) - 1,
  ];

  // Walk to the candidate owning the first median slot.
  let at = Math.floor((slotStarts.length + 1) / 2) - 1;
  while (slotStarts[at + 1] <= medianSlots[0]) at++;
  while (slotStarts[at - 1] >= medianSlots[0]) at--;

  const chosen = [{ id: candidates[at], groupIdx: medianSlots[0] - slotStarts[at] }];

  // The second median may fall in the next candidate.
  if (slotStarts[at + 1] <= medianSlots[1]) at++;
  chosen.push({ id: candidates[at], groupIdx: medianSlots[1] - slotStarts[at] });

  for (let which = 0; which < 2; which++) {
    // A rightward pass prefers the other median first.
    const pick = leftward ? chosen[which] : chosen[1 - which];
    const neighbour = detailsById[pick.id];
    const position = neighbour.pos;

    // Rejecting anything at or before the last alignment is what keeps blocks from crossing.
    if (lastPos >= position) continue;

    neighbour.align = details.id;
    /*
     * DEVIATION PRESERVED (GAPS.md §5): `groupIdx` is passed but the supplied `sizeSplit` takes only an id and
     * ignores it. So a grouped neighbour contributes the group's overall extents rather than the specific
     * member's. Preserved — the argument is genuinely passed, so the intent was evidently per-member, but the
     * function to consume it does not exist in the artifact.
     */
    neighbour.sizeSplit = sizeSplit(pick.id, pick.groupIdx);
    details.root = neighbour.root;
    details.align = details.root;
    return position;
  }

  return lastPos;
}

/**
 * Places one block, and records separations against other classes where it cannot resolve locally.
 *
 * Walks the block's alignment cycle. For each member with a predecessor on its own level, the predecessor's block
 * must already be placed — so it recurses first, which makes this a depth-first longest-path computation over
 * blocks.
 *
 * When the predecessor belongs to the **same class** the separation is applied directly. When it belongs to a
 * different class the requirement is instead recorded on that class's sink, for `shiftedX` to resolve later. That
 * split is the crux of the method: it keeps each pass linear instead of iterating to a fixed point.
 *
 * @param {object} root the block's root record
 * @param {Object<string, object>} detailsById
 * @param {Object<string, number>} xs mutated
 * @param {number} separation minimum gap between adjacent nodes
 */
export function placeBlock(root, detailsById, xs, separation) {
  if (xs[root.id] !== undefined) return;

  xs[root.id] = 0;

  let member = root;
  do {
    if (member.predecessor !== undefined) {
      const predecessor = detailsById[member.predecessor];
      const predecessorRoot = detailsById[predecessor.root];

      placeBlock(predecessorRoot, detailsById, xs, separation);

      // The first predecessor encountered determines this block's class.
      if (root.sink === root.id) root.sink = predecessorRoot.sink;

      const required = member.sizeSplit.before + predecessor.sizeSplit.after + separation;

      if (root.sink !== predecessorRoot.sink) {
        // Different classes: defer to the class shift.
        const sink = detailsById[predecessorRoot.sink];
        sink.shiftData = sink.shiftData || [];
        sink.shiftData.push({
          vert: root.sink,
          dist: xs[root.id] - xs[predecessorRoot.id] - required,
        });
      } else {
        xs[root.id] = Math.max(xs[root.id], xs[predecessorRoot.id] + required);
      }
    }

    member = detailsById[member.align];
  } while (member.id !== root.id);
}

/**
 * Runs the alignment stage for one sweep direction, producing per-node block membership.
 *
 * `leftward` and `topDown` select the two sweep axes. Reversing either changes which neighbour each node prefers
 * and therefore which blocks form — that is the whole reason for running four passes.
 *
 * A top-down sweep aligns each node with its **parents** (already placed, above); a bottom-up sweep with its
 * **children**. Same-level detour dummies are removed from both lists.
 *
 * @returns {{order: string[], details: object}} traversal order, and a record per node
 */
export function alignOnePass(levels, itemsById, leftward, topDown) {
  const order = [];
  const detailsById = {};

  const firstLevel = topDown ? 0 : levels.length - 1;
  const levelStep = topDown ? 1 : -1;
  const moreLevels = at => (topDown ? at < levels.length : at >= 0);

  const firstInLevel = ids => (leftward ? 0 : ids.length - 1);
  const withinStep = leftward ? 1 : -1;
  const moreInLevel = (at, ids) => (leftward ? at < ids.length : at >= 0);

  const sizeSplit = id => sizeSplitFor(itemsById[id], leftward);

  const usable = ids => ids.filter(id => !isIntraDummy(itemsById[id]));

  for (let level = firstLevel; moreLevels(level); level += levelStep) {
    const ids = levels[level].vertices;

    let previousId;
    let lastPos = -1;
    let position = 0;

    for (let at = firstInLevel(ids); moreInLevel(at, ids); at += withinStep) {
      const id = ids[at];
      const item = itemsById[id];

      order.push(id);
      detailsById[id] = {
        id: ids[at],
        pos: position++,
        predecessor: previousId,
        align: id,
        root: id,
        sink: id,
        shiftData: [],
        sizeSplit: sizeSplit(id),
        parents: usable(item.parents),
        children: usable(item.children),
      };

      const side = topDown ? 'parents' : 'children';
      lastPos = alignToMedianNeighbour(
        detailsById[id], side, lastPos, detailsById, leftward, itemsById, sizeSplit,
      );

      previousId = id;
    }
  }

  return { order, details: detailsById };
}

/**
 * Assigns x for one of the four corners, and reports the extents reached.
 *
 * CORRUPTION FIXED (GAPS.md §2m) — the artifact reads `const i = false, r = false`, hardcoding both sweep
 * directions. The `corner` parameter is then **entirely unused**, so all four passes computed identical results
 * and the median of four in the caller became a median of four copies — silently defeating the whole method.
 *
 * Reconstructed from the corner name: character 0 selects the vertical sweep (`u` = top-down) and character 1 the
 * horizontal (`l` = leftward). The horizontal polarity is **pinned by the caller**, which normalises the `l`
 * variants against `extents.min` and the `r` variants against `extents.max` — that pairing only makes sense if
 * `l` is the leftward pass. See GAPS.md for the residual uncertainty on the vertical polarity.
 *
 * @param {Array} levels pooled levels
 * @param {Object<string, object>} itemsById
 * @param {'ul'|'ur'|'dl'|'dr'} corner
 * @param {number} separation
 */
export function assignOneCorner(levels, itemsById, corner, separation) {
  const leftward = corner.charAt(1) === 'l';
  const topDown = corner.charAt(0) === 'u';

  const xs = {};
  let lowest = Infinity;
  let highest = -Infinity;

  const aligned = alignOnePass(levels, itemsById, leftward, topDown);

  for (let at = 0; at < aligned.order.length; at++) {
    const details = aligned.details[aligned.order[at]];
    if (details.root === details.id) placeBlock(details, aligned.details, xs, separation);
  }

  for (let at = 0; at < aligned.order.length; at++) {
    const id = aligned.order[at];
    const details = aligned.details[id];
    xs[id] = shiftedX(details, xs[details.root], aligned.details);
  }

  for (let at = 0; at < aligned.order.length; at++) {
    const id = aligned.order[at];
    const details = aligned.details[id];

    lowest = Math.min(lowest, xs[id] - details.sizeSplit.before);
    highest = Math.max(highest, xs[id] + details.sizeSplit.after);

    // A grouped node is positioned by its alignment point, so recentre it on its own extents.
    if (itemsById[id].group !== undefined) {
      xs[id] += (details.sizeSplit.after - details.sizeSplit.before) / 2;
    }
  }

  if (!leftward) {
    // A rightward pass is computed on a mirrored axis, so flip the coordinates and swap the extents back.
    forEachValue(xs, (_value, id) => {
      xs[id] *= -1;
    });
    return { xs, extents: { max: -lowest, min: -highest } };
  }

  return { xs, extents: { max: highest, min: lowest } };
}

/**
 * Assigns final x coordinates as the median of the four corner passes.
 *
 * Each pass is normalised to a common alignment — leftward passes to the shared minimum, rightward to the shared
 * maximum — and then the **middle two** of the four candidates are averaged. Taking the median pair rather than
 * the mean discards the two outlying passes, so one badly-biased sweep cannot drag a node away from where the
 * other three agree it belongs.
 *
 * The reference extent is the **narrowest** of the four, so the result is normalised against the pass that packed
 * most tightly.
 *
 * @param {string[]} componentKeys
 * @param {Object<string, Array>} byComponentAndLevel
 * @param {Object<string, object>} itemsById mutated: nodes gain final `x`
 * @param {number} separation
 */
export function assignHorizontalCoordinates(
  componentKeys, byComponentAndLevel, itemsById, separation,
) {
  const levels = poolLevelsAcrossComponents(componentKeys, byComponentAndLevel, itemsById);

  // Ordering children and parents by their level position keeps the median choice deterministic.
  forEachValue(itemsById, (item) => {
    if (item.orderPos === undefined) return;
    item.children.sort((a, b) => itemsById[a].orderPos - itemsById[b].orderPos);
    item.parents.sort((a, b) => itemsById[a].orderPos - itemsById[b].orderPos);
  });

  let upLeft;
  let upRight;
  let downLeft;
  let downRight;

  try {
    upLeft = assignOneCorner(levels, itemsById, 'ul', separation);
    upRight = assignOneCorner(levels, itemsById, 'ur', separation);
    downLeft = assignOneCorner(levels, itemsById, 'dl', separation);
    downRight = assignOneCorner(levels, itemsById, 'dr', separation);
  } catch (cause) {
    // Deliberately replaced with advice: the internal failure modes are not actionable by a caller.
    throw new Error(
      'Unable to calculate a sequential layout for the specified data and options. '
      + 'Try reducing the dataset, changing your layout options, or using a different layout.',
    );
  }

  // The narrowest pass supplies the reference frame.
  const reference = [upLeft.extents, upRight.extents, downLeft.extents, downRight.extents]
    .sort((a, b) => (a.max - a.min) - (b.max - b.min))[0];

  for (let level = 0; level < levels.length; level++) {
    const ids = levels[level].vertices;

    for (let at = 0; at < ids.length; at++) {
      const id = ids[at];
      const item = itemsById[id];

      /*
       * CORRUPTION FIXED (GAPS.md §2n). The artifact sorts with `.sort(u)`, where module-scope `u` is an
       * event-bus stub object — a `TypeError`, so this function could never run. An ascending numeric
       * comparator is required: the default lexicographic sort would misorder negative and fractional
       * coordinates, and the median pair depends on the ordering being correct.
       */
      const candidates = [
        upLeft.xs[id] - upLeft.extents.min + reference.min,
        upRight.xs[id] - upRight.extents.max + reference.max,
        downLeft.xs[id] - downLeft.extents.min + reference.min,
        downRight.xs[id] - downRight.extents.max + reference.max,
      ].sort((a, b) => a - b);

      item.x = (candidates[1] + candidates[2]) / 2;

      // A grouped node distributes its final position to its members.
      if (item.group) {
        const group = item.group;
        group.ids.forEach((memberId, memberAt) => {
          itemsById[memberId].x = item.x + group.positions[memberAt];
        });
      }
    }
  }
}
