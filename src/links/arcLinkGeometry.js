/**
 * Where an arc link enters and leaves its endpoint nodes.
 *
 * Artifact provenance (18535-18609):
 *
 *   `jw` -> `arcEndpointsInsideShape`      `Kw` -> `arcEndpointsVisible`
 *   `Hw` -> `circleHorizontalSegmentAngles`  `Qw` -> `circleVerticalSegmentAngles`
 *   `Jw` -> `circleBoxAngles`              `_w` -> `circleCircleAngles`
 *   `qw` -> `foldTrimAngle`                `$w` -> `trimArcAngleToNode`
 *
 * An arc link is a circular sweep, so clipping it to a node is not the fraction-along-a-line problem
 * that `linkClipping.js` solves for straight and Bezier links. It is an **angle** problem: find the
 * angles at which the link's circle crosses the node's outline, and move the sweep's start or end to
 * the crossing.
 *
 * Every angle in this module is measured from the *link circle's* centre, not the node's, and is in
 * radians with no normalisation applied beyond what `foldTrimAngle` does. The sweep runs from
 * `startAngle` to `endAngle` with `endAngle > startAngle` guaranteed by the caller, which is why a
 * candidate below the start can be lifted by a full turn rather than rejected.
 *
 * The node's clip geometry is the same pair the straight-link code uses: a bounding radius `_c`, and
 * a list `_cl` of circles (`{r, cx, cy}`) and axis-aligned boxes (`{x1, y1, x2, y2}`) in node-local
 * coordinates.
 */

/**
 * Slack allowed when deciding an arc endpoint is buried inside a shape, in pixels.
 *
 * Without it, an endpoint sitting exactly on a node's outline — which is the normal result of
 * clipping — would test as outside, and the arc would be kept when it should be dropped. Four pixels
 * is enough to absorb that plus a link's own half-width at ordinary widths.
 */
const ENDPOINT_TOLERANCE = 4;

/** Half a turn: the largest distance a trim candidate may sit from the angle it replaces. */
const HALF_TURN = Math.PI;

/** A full turn, used to lift a candidate angle into the sweep's range. */
const FULL_TURN = 2 * Math.PI;

/**
 * Whether **both** ends of an arc fall inside one clip shape.
 *
 * Used as a rejection test, not a clipping one: if both endpoints are inside the same shape then the
 * arc is entirely swallowed and there is nothing worth drawing, whereas one endpoint inside is the
 * ordinary case that clipping handles.
 *
 * A circle shape is tested by distance to its centre, a box by containment, both grown by
 * `ENDPOINT_TOLERANCE`. The shape's `cx`/`cy` or `x1..y2` are node-local, so the node's own position
 * is added in.
 *
 * `!!shape.r` rather than `'r' in shape` distinguishes the two kinds, which means a circle of radius
 * **0** is read as a box and then indexes `x1..y2` that are not there, giving `NaN` comparisons and
 * a `false`. Harmless — a zero-radius clip circle contains nothing — and consistent with how the
 * rest of the clipping code discriminates shapes.
 *
 * @param {number} centreX arc circle's centre
 * @param {number} centreY arc circle's centre
 * @param {number} radius arc circle's radius
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {number} nodeX
 * @param {number} nodeY
 * @param {object} shape `{r, cx, cy}` or `{x1, y1, x2, y2}`, node-local
 * @returns {boolean}
 */
export function arcEndpointsInsideShape(
  centreX, centreY, radius, startAngle, endAngle, nodeX, nodeY, shape,
) {
  const startX = centreX + radius * Math.cos(startAngle);
  const startY = centreY + radius * Math.sin(startAngle);
  const endX = centreX + radius * Math.cos(endAngle);
  const endY = centreY + radius * Math.sin(endAngle);

  if (shape.r) {
    const shapeX = nodeX + shape.cx;
    const shapeY = nodeY + shape.cy;
    const startDistance = Math.sqrt(
      (shapeX - startX) * (shapeX - startX) + (shapeY - startY) * (shapeY - startY),
    );
    const endDistance = Math.sqrt(
      (shapeX - endX) * (shapeX - endX) + (shapeY - endY) * (shapeY - endY),
    );
    return startDistance <= shape.r + ENDPOINT_TOLERANCE
      && endDistance <= shape.r + ENDPOINT_TOLERANCE;
  }

  const left = nodeX + shape.x1 - ENDPOINT_TOLERANCE;
  const right = nodeX + shape.x2 + ENDPOINT_TOLERANCE;
  const top = nodeY + shape.y1 - ENDPOINT_TOLERANCE;
  const bottom = nodeY + shape.y2 + ENDPOINT_TOLERANCE;
  const endInside = left <= endX && endX <= right && top <= endY && endY <= bottom;
  return left <= startX && startX <= right && top <= startY && startY <= bottom && endInside;
}

/**
 * Whether an arc is worth drawing against one node — that is, whether *some* part of it escapes.
 *
 * Returns `false` as soon as any single clip shape contains both endpoints. Note the quantifier: it
 * is not "the endpoints are outside the union of the shapes" but "no *one* shape holds both". An arc
 * whose two ends are buried in two different shapes of the same node still passes, on the grounds
 * that the span between them is likely to be visible.
 *
 * The bounding radius is tested as a circle centred on the node, which is what `{cx: 0, cy: 0}`
 * expresses.
 *
 * @param {number} centreX arc circle's centre
 * @param {number} centreY arc circle's centre
 * @param {number} radius arc circle's radius
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {object} node reads `x`, `y`, `_c`, `_cl`
 * @returns {boolean}
 */
export function arcEndpointsVisible(centreX, centreY, radius, startAngle, endAngle, node) {
  const nodeX = node.x;
  const nodeY = node.y;
  if (node._c) {
    if (arcEndpointsInsideShape(
      centreX, centreY, radius, startAngle, endAngle, nodeX, nodeY,
      { cx: 0, cy: 0, r: node._c },
    )) return false;
  }
  if (node._cl) {
    for (let index = 0; index < node._cl.length; index++) {
      if (arcEndpointsInsideShape(
        centreX, centreY, radius, startAngle, endAngle, nodeX, nodeY, node._cl[index],
      )) return false;
    }
  }
  return true;
}

/**
 * Angles at which a circle crosses a **horizontal** segment.
 *
 * Two early rejections, both cheap and both necessary — the second especially, since without it a
 * segment far to one side would still report the crossings of the infinite line through it:
 *   - the segment's line is further from the centre than the radius, so there is no crossing at all;
 *   - the segment's x range and the circle's x range do not overlap.
 *
 * Each crossing that survives is checked individually against the segment's endpoints, so a segment
 * that spans only one of the two crossings returns a single angle.
 *
 * ### The two representatives of the left-hand crossing
 * The right-hand crossing is `asin(dy / radius)`, straightforwardly. The left-hand one is at
 * `PI - asin(...)` above the centre and `-PI - asin(...)` below it. Both name the *same* point —
 * `sin` and `cos` agree for either — so the choice is purely about which winding the value lands on.
 * Picking the one that shares the sign of `dy` keeps the returned angle on the same side of zero as
 * the crossing itself, which is what lets `foldTrimAngle`'s half-turn window accept it rather than
 * discard it as a full turn away.
 *
 * @param {number} centreX
 * @param {number} centreY
 * @param {number} radius
 * @param {number} lineY the segment's y
 * @param {number} xA one end of the segment
 * @param {number} xB the other end
 * @returns {number[]} 0, 1 or 2 angles
 */
export function circleHorizontalSegmentAngles(centreX, centreY, radius, lineY, xA, xB) {
  const dy = lineY - centreY;
  if (Math.abs(dy) > radius) return [];
  const high = Math.max(xA, xB);
  const low = Math.min(xA, xB);
  if (high < centreX - radius || centreX + radius < low) return [];

  const angle = Math.asin(dy / radius);
  const halfChord = radius * Math.cos(angle);
  const angles = [];
  if (low <= centreX - halfChord && centreX - halfChord <= high) {
    angles.push(dy > 0 ? Math.PI - angle : -Math.PI - angle);
  }
  if (low <= centreX + halfChord && centreX + halfChord <= high) {
    angles.push(angle);
  }
  return angles;
}

/**
 * Angles at which a circle crosses a **vertical** segment.
 *
 * The mirror of `circleHorizontalSegmentAngles`, and simpler: `acos` already returns the upper
 * crossing and its negation is the lower one, so there is no representative to choose. Note the
 * consequence — a vertical crossing always comes back in `[-PI, PI]`, while a horizontal one may sit
 * just outside it.
 *
 * @param {number} centreX
 * @param {number} centreY
 * @param {number} radius
 * @param {number} lineX the segment's x
 * @param {number} yA one end of the segment
 * @param {number} yB the other end
 * @returns {number[]} 0, 1 or 2 angles
 */
export function circleVerticalSegmentAngles(centreX, centreY, radius, lineX, yA, yB) {
  const dx = lineX - centreX;
  if (Math.abs(dx) > radius) return [];
  const high = Math.max(yA, yB);
  const low = Math.min(yA, yB);
  if (high < centreY - radius || centreY + radius < low) return [];

  const angle = Math.acos(dx / radius);
  const halfChord = radius * Math.sin(angle);
  const angles = [];
  if (low <= centreY - halfChord && centreY - halfChord <= high) angles.push(-angle);
  if (low <= centreY + halfChord && centreY + halfChord <= high) angles.push(angle);
  return angles;
}

/**
 * Every angle at which a circle crosses an axis-aligned box's outline.
 *
 * The box is node-local, so `offsetX`/`offsetY` place it. Up to eight angles can come back, though
 * four is the most a convex crossing pattern produces in practice.
 *
 * The concatenation order — bottom, top, right, left — is not the order the four edges are
 * *computed* in, which is bottom, top, left, right. It makes no difference to the caller, which folds
 * the whole list, and is preserved so the list is byte-comparable against the artifact if that is
 * ever needed.
 *
 * @param {number} centreX
 * @param {number} centreY
 * @param {number} radius
 * @param {{x1: number, y1: number, x2: number, y2: number}} box node-local
 * @param {number} offsetX the node's x
 * @param {number} offsetY the node's y
 * @returns {number[]}
 */
export function circleBoxAngles(centreX, centreY, radius, box, offsetX, offsetY) {
  const bottom = circleHorizontalSegmentAngles(
    centreX, centreY, radius, box.y2 + offsetY, box.x1 + offsetX, box.x2 + offsetX,
  );
  const top = circleHorizontalSegmentAngles(
    centreX, centreY, radius, box.y1 + offsetY, box.x1 + offsetX, box.x2 + offsetX,
  );
  const left = circleVerticalSegmentAngles(
    centreX, centreY, radius, box.x1 + offsetX, box.y1 + offsetY, box.y2 + offsetY,
  );
  const right = circleVerticalSegmentAngles(
    centreX, centreY, radius, box.x2 + offsetX, box.y1 + offsetY, box.y2 + offsetY,
  );
  return bottom.concat(top, right, left);
}

/**
 * The two angles at which two circles intersect, measured from the first circle's centre.
 *
 * Standard radical-line construction: project onto the line joining the centres to find the
 * intersection chord's midpoint, then step perpendicular by the half-chord.
 *
 * Returns an empty list for the three degenerate configurations — too far apart, one inside the
 * other, and concentric. Tangent circles are *not* rejected: the half-chord is 0 and the same angle
 * comes back twice, which the caller folds harmlessly.
 *
 * @param {number} centreX first circle
 * @param {number} centreY first circle
 * @param {number} radius first circle
 * @param {number} otherX second circle
 * @param {number} otherY second circle
 * @param {number} otherRadius second circle
 * @returns {number[]} two angles, or empty
 */
export function circleCircleAngles(
  centreX, centreY, radius, otherX, otherY, otherRadius,
) {
  const dx = otherX - centreX;
  const dy = otherY - centreY;
  const separation = Math.sqrt(dx * dx + dy * dy);
  if (separation > radius + otherRadius
    || separation < Math.abs(radius - otherRadius)
    || 0 === separation) return [];

  const radiusSquared = radius * radius;
  // Distance from this centre to the chord joining the two intersections.
  const alongCentres = (radiusSquared - otherRadius * otherRadius + separation * separation)
    / (2 * separation);
  const halfChord = Math.sqrt(radiusSquared - alongCentres * alongCentres);
  const midX = centreX + (alongCentres * dx) / separation;
  const midY = centreY + (alongCentres * dy) / separation;
  // The unit perpendicular to the centre line is `(dy, -dx) / separation`, so the second component
  // is subtracted below rather than added.
  const perpX = halfChord * (dy / separation);
  const perpY = halfChord * (dx / separation);

  return [
    Math.atan2(midY - perpY - centreY, midX + perpX - centreX),
    Math.atan2(midY + perpY - centreY, midX - perpX - centreX),
  ];
}

/**
 * Folds a list of candidate crossing angles into a single trim angle.
 *
 * **Mutates `candidates` in place**, lifting any angle that a full turn would bring below `high`.
 * That is how a crossing expressed as, say, `-3` is compared against a sweep running from `2` to
 * `4`. The mutation is not incidental — the caller passes a freshly built array each time — but it
 * does mean a candidate list cannot be reused across two folds with different bounds.
 *
 * Only candidates strictly inside `(low, high)` are considered, so a crossing exactly at the sweep's
 * own endpoints is ignored and the arc is left alone.
 *
 * ### The half-turn window
 * A candidate is accepted only if it is within `PI` of the value being refined. This is the guard
 * against clipping to the wrong side of the circle: a node sitting near the arc's centre can be
 * crossed twice, once on the sweep the link actually travels and once on the far side, and both
 * crossings are legitimate solutions to the geometry. Half a turn is the natural cutoff because
 * anything further round is on the returning limb.
 *
 * `takeMax` selects direction: the source end pushes its angle forward to the largest acceptable
 * crossing, the target end pulls back to the smallest.
 *
 * @param {number} current the angle being refined
 * @param {number[]} candidates mutated
 * @param {number} low exclusive lower bound
 * @param {number} high exclusive upper bound
 * @param {boolean} takeMax push forward rather than pull back
 * @returns {number}
 */
export function foldTrimAngle(current, candidates, low, high, takeMax) {
  let folded = current;
  for (let index = 0; index < candidates.length; index++) {
    if (candidates[index] + FULL_TURN < high) candidates[index] += FULL_TURN;
    const candidate = candidates[index];
    if (low < candidate && candidate < high) {
      if (takeMax) {
        if (candidate - folded < HALF_TURN) folded = Math.max(folded, candidate);
      } else if (folded - candidate < HALF_TURN) {
        folded = Math.min(folded, candidate);
      }
    }
  }
  return folded;
}

/**
 * Trims one end of an arc's sweep to a node's outline.
 *
 * Returns the new angle for that end: the start angle pushed forward when `fromStart` is set, the end
 * angle pulled back otherwise. With no crossings the original bound comes back unchanged, so a node
 * the arc misses entirely costs nothing.
 *
 * The node's bounding radius and each of its clip shapes are tested in turn and folded into one
 * running answer, which is why this can only ever move the angle *inward*: each fold is a max (or a
 * min) against the value so far.
 *
 * Positions come from `_sx`/`_sy`, the node's screen position, rather than `x`/`y` — the arc's own
 * centre and radius are in the same space, and mixing the two would trim against a stale position
 * during a layout animation. Note that `arcEndpointsVisible` above uses `x`/`y` instead; the two are
 * equal outside a combo, and inside one the difference is the combo's scaling. Both are transcribed
 * as found.
 *
 * @param {number} centreX arc circle's centre
 * @param {number} centreY arc circle's centre
 * @param {number} radius arc circle's radius
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {object} node reads `_sx`, `_sy`, `_c`, `_cl`
 * @param {boolean} fromStart trim the start rather than the end
 * @returns {number}
 */
export function trimArcAngleToNode(
  centreX, centreY, radius, startAngle, endAngle, node, fromStart,
) {
  let trimmed = fromStart ? startAngle : endAngle;
  const nodeX = node._sx;
  const nodeY = node._sy;

  if (node._c) {
    trimmed = foldTrimAngle(
      trimmed,
      circleCircleAngles(centreX, centreY, radius, nodeX, nodeY, node._c),
      startAngle, endAngle, fromStart,
    );
  }
  if (node._cl) {
    for (let index = 0; index < node._cl.length; index++) {
      const shape = node._cl[index];
      const candidates = shape.r
        ? circleCircleAngles(
          centreX, centreY, radius, nodeX + shape.cx, nodeY + shape.cy, shape.r,
        )
        : circleBoxAngles(centreX, centreY, radius, shape, nodeX, nodeY);
      trimmed = foldTrimAngle(trimmed, candidates, startAngle, endAngle, fromStart);
    }
  }
  return trimmed;
}
