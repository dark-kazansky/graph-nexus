/**
 * Link end clipping: how much of a link must be trimmed at each end so that the
 * visible line starts at the boundary of the node it connects to, rather than
 * running into (or under) the node's fill.
 *
 * Everything in this module works in a normalised **link space**: the straight
 * line from the source endpoint to the target endpoint is rotated onto the
 * positive x axis and divided by its length, so the source sits at `(0, 0)` and
 * the target at `(1, 0)`. Every function therefore returns a *fraction of the
 * link's length* — `0` means "no trimming", `0.3` means "the first 30% of the
 * link is inside the node", and anything `> 1` means the node swallows the whole
 * link (callers use that to decide the link cannot be drawn at all).
 *
 * The reason for normalising is that the link body is not a line but a band of
 * the link's own thickness. Asking "where does this node stop covering the
 * link?" is then "what is the largest x at which the node's outline still
 * intersects the horizontal band `|y| <= halfThickness`?", which is cheap to
 * answer per shape.
 *
 * A node's clip geometry arrives as two things, either of which may be absent:
 *   - a single bounding radius (`_c` on the item), used for round nodes; and
 *   - a list of clip shapes (`_cl`), each either `{ r, cx, cy }` for a circle or
 *     `{ x1, y1, x2, y2 }` for an axis-aligned box in node-local coordinates.
 * The fraction taken is the *maximum* over all of them, since the link has to
 * clear every part of the node.
 *
 * Two families exist, differing only in whether the shapes are shrunk before
 * testing:
 *   - `endpointClipFraction` / `shapesExitFraction`: plain, used for normal
 *     link ends. Takes the angle and derives sin/cos itself.
 *   - `endpointClipFractionShrunk` / `shapesExitFractionShrunkAndShifted`: takes
 *     a shrink amount (an inset applied to each shape) and a centre shift, and
 *     expects sin/cos to be supplied by the caller. Used where the link should
 *     stop short of, or reach inside, the nominal outline.
 *
 * Artifact provenance (17840-17911), the `PA`…`UA` cluster:
 *
 *   `PA` -> `toLinkSpace`          `FA` -> `bandExitFraction`
 *   `GA` -> `rayExitFraction`      `zA` -> `boxBandExitFraction`
 *   `VA` -> `circleExitFraction`   `XA` -> `shapesExitFraction`
 *   `WA` -> `shapesExitFractionShrunkAndShifted`
 *   `NA` -> `endpointClipFraction` `UA` -> `endpointClipFractionShrunk`
 *
 * (This table was previously only in `GAPS.md`, which `audit:coverage` deliberately does not read —
 * so all nine scored as unported while being fully ported. A provenance claim has to live in `src/`
 * to count, and rightly: the audit's whole purpose is to distinguish porting a function from writing
 * about it.)
 */

/**
 * Projects a world point into link space.
 *
 * `sin`/`cos` are supplied by the caller and are expected to be those of the
 * *negated* link angle, so that multiplying through rotates the link onto the
 * x axis. `length` divides out, producing the normalised coordinates described
 * in the module comment.
 */
export function toLinkSpace(length, sin, cos, originX, originY, pointX, pointY) {
  const dx = pointX - originX;
  const dy = pointY - originY;
  return { x: (dx * cos - dy * sin) / length, y: (dx * sin + dy * cos) / length };
}

/**
 * For one straight edge of a clip shape, the largest fraction along the link at
 * which that edge still lies within the band `|y| <= halfBand`.
 *
 * `-Infinity` means "this edge never enters the band", which callers treat as
 * "contributes no clipping". Passing `halfBand === 0` degenerates the band to
 * the link's centre line, which is what the shrunk/ray variants want.
 *
 * The three cases:
 *   - both endpoints on the same side of the band: no intersection at all;
 *   - the edge is (near enough) horizontal in link space: it is either wholly
 *     inside or wholly outside, so the answer is just the further endpoint;
 *   - otherwise each endpoint is clamped onto the nearer band edge by linear
 *     interpolation along the segment, and the further of the two clamped x
 *     values wins.
 */
export function bandExitFraction(
  halfBand, length, sin, cos, originX, originY, ax, ay, bx, by,
) {
  const a = toLinkSpace(length, sin, cos, originX, originY, ax, ay);
  const b = toLinkSpace(length, sin, cos, originX, originY, bx, by);
  if ((a.y > halfBand && b.y > halfBand) || (a.y < -halfBand && b.y < -halfBand)) {
    return -Infinity;
  }
  if (Math.abs(b.y - a.y) < 0.00001) return Math.max(a.x, b.x);
  const upper = a.y > b.y ? a : b;
  const lower = a.y > b.y ? b : a;
  const fromUpper = halfBand < upper.y
    ? upper.x - ((upper.y - halfBand) * (upper.x - lower.x)) / (upper.y - lower.y)
    : upper.x;
  const fromLower = lower.y < -halfBand
    ? lower.x - ((lower.y - -halfBand) * (lower.x - upper.x)) / (lower.y - upper.y)
    : lower.x;
  return fromUpper > fromLower ? fromUpper : fromLower;
}

/**
 * Box variant used by the *shrunk* family. Tests the four edges against the
 * link's centre line (`halfBand` of 0) and interprets the results as ray
 * crossings rather than as a band overlap:
 *   - exactly one crossing: the link origin is inside the box, so that single
 *     crossing is where it leaves;
 *   - two crossings: the box is ahead of the origin; the far one is the exit,
 *     but only if it falls within the link (`<= 1`);
 *   - anything else: no usable answer.
 *
 * DEVIATION FLAG (transcribed as-is): `originX`/`originY` are added to the box
 * coordinates *and* passed as the projection origin, so they cancel exactly and
 * have no effect on the result. Only `shiftX`/`shiftY` actually move the box.
 * The parameters are kept because callers still pass them and removing them
 * would change the call shape recorded in the artifact.
 */
export function rayExitFraction(
  length, sin, cos, box, originX, originY, shiftX = 0, shiftY = 0,
) {
  const left = box.x1 + originX - shiftX;
  const top = box.y1 + originY - shiftY;
  const right = box.x2 + originX - shiftX;
  const bottom = box.y2 + originY - shiftY;
  const crossings = [
    bandExitFraction(0, length, sin, cos, originX, originY, left, top, right, top),
    bandExitFraction(0, length, sin, cos, originX, originY, right, top, right, bottom),
    bandExitFraction(0, length, sin, cos, originX, originY, right, bottom, left, bottom),
    bandExitFraction(0, length, sin, cos, originX, originY, left, bottom, left, top),
  ].filter((value) => value >= 0);
  if (1 === crossings.length) return crossings[0];
  if (2 === crossings.length) {
    const far = Math.max(crossings[0], crossings[1]);
    if (far <= 1) return far;
  }
  return -Infinity;
}

/**
 * Box variant used by the *plain* family: the largest fraction at which any of
 * the box's four edges still overlaps the link's band.
 *
 * The half-band is `thickness / length / 2` — the link's half thickness
 * expressed in normalised units, which is exactly what `bandExitFraction`
 * expects.
 *
 * Same cancelling-origin caveat as `rayExitFraction`: the box is offset by
 * `originX`/`originY` and then projected from that same origin, so the offset
 * has no effect.
 */
export function boxBandExitFraction(thickness, length, sin, cos, box, originX, originY) {
  const left = box.x1 + originX;
  const top = box.y1 + originY;
  const right = box.x2 + originX;
  const bottom = box.y2 + originY;
  const halfBand = thickness / length / 2;
  return Math.max(
    bandExitFraction(halfBand, length, sin, cos, originX, originY, left, top, right, top),
    bandExitFraction(halfBand, length, sin, cos, originX, originY, right, top, right, bottom),
    bandExitFraction(halfBand, length, sin, cos, originX, originY, right, bottom, left, bottom),
    bandExitFraction(halfBand, length, sin, cos, originX, originY, left, bottom, left, top),
  );
}

/**
 * Fraction at which the link leaves a circle of radius `radius` centred at
 * `(cx, cy)` in world coordinates relative to the link origin.
 *
 * Substituting the parametrised link point into the circle equation gives a
 * quadratic in the fraction `f`:
 *
 *     length² · f² − 2 · length · (cx·cos + cy·sin) · f + (cx² + cy² − radius²) = 0
 *
 * The `(cx * cos - cy * sin)` in the code is that dot product, because the
 * caller supplies sin/cos of the negated angle. The larger root is taken, which
 * is the far intersection — the point at which the link finally escapes.
 *
 * A negative discriminant means the link misses the circle entirely, in which
 * case `-Infinity` is returned so the caller's `Math.max` ignores it.
 */
export function circleExitFraction(length, sin, cos, radius, cx, cy) {
  let result = -Infinity;
  const a = length * length;
  const b = -2 * length * (cx * cos - cy * sin);
  const discriminant = b * b - 4 * a * (cx * cx + cy * cy - radius * radius);
  if (discriminant >= 0) result = (-b + Math.sqrt(discriminant)) / (2 * a);
  return result;
}

/**
 * Maximum exit fraction over a list of clip shapes, plain variant.
 *
 * Takes the link `angle` and negates it before deriving sin/cos, so callers pass
 * the geometric angle directly. Circles go through `circleExitFraction`, boxes
 * through `boxBandExitFraction`.
 *
 * The early return on `> 1` is not just an optimisation: once one shape covers
 * the whole link there is nothing left to draw, so no other shape can change the
 * caller's decision.
 *
 * `!!shape.r` is a truthiness test, so a zero-radius circle falls into the box
 * branch. That is harmless — a zero-radius circle has no extent — and matches
 * the same idiom used elsewhere in the link geometry code.
 */
export function shapesExitFraction(thickness, length, angle, shapes, offsetX, offsetY) {
  let best = -Infinity;
  const sin = Math.sin(-angle);
  const cos = Math.cos(-angle);
  for (let i = 0; i < shapes.length; i++) {
    const shape = shapes[i];
    const fraction = !!shape.r
      ? circleExitFraction(length, sin, cos, shape.r, shape.cx, shape.cy)
      : boxBandExitFraction(thickness, length, sin, cos, shape, offsetX, offsetY);
    if (fraction > 1) return fraction;
    best = Math.max(best, fraction);
  }
  return best;
}

/**
 * Maximum exit fraction over a list of clip shapes, shrunk variant.
 *
 * Differs from `shapesExitFraction` in three ways, all of which the artifact is
 * explicit about:
 *   - sin/cos are supplied by the caller rather than derived here;
 *   - circles are inset by `shrink`, and skipped entirely when `shrink` would
 *     consume the whole radius;
 *   - the centre shift `(shiftX, shiftY)` is subtracted from the shape.
 *
 * DEFECT IN THE ORIGINAL — NOT CHANGED, FLAGGED. `fraction` is declared once
 * outside the loop and is only *conditionally* assigned inside it: the circle
 * branch skips assignment when `shape.r <= shrink`, and the box branch skips it
 * when `rayExitFraction` returns a non-positive value. The subsequent
 * `if (fraction)` therefore re-reads the **previous iteration's** value and can
 * fold one shape's result into another shape's slot. Faithful transcription is
 * the right call here: the stale value can only ever be a fraction that was
 * already contributed to `best` on an earlier iteration, so in practice it is
 * absorbed by the `Math.max` and the visible outcome is usually unchanged. It is
 * still wrong, and the one case where it bites is a shape list whose first entry
 * yields a fraction `> 1` while a later entry yields nothing — then the early
 * return fires for the wrong shape.
 *
 * Note also that only circles are shrunk. Boxes are tested at full size, so
 * `shrink` has an asymmetric effect on mixed shape lists.
 */
export function shapesExitFractionShrunkAndShifted(
  length, sin, cos, shapes, offsetX, offsetY, shiftX, shiftY, shrink,
) {
  let fraction;
  let best = -Infinity;
  for (let i = 0; i < shapes.length; i++) {
    const shape = shapes[i];
    if (!!shape.r) {
      if (shape.r > shrink) {
        fraction = circleExitFraction(
          length, sin, cos, shape.r - shrink, shape.cx - shiftX, shape.cy - shiftY,
        );
      }
    } else {
      const boxFraction = rayExitFraction(
        length, sin, cos, shape, offsetX, offsetY, shiftX, shiftY,
      );
      if (boxFraction > 0) fraction = boxFraction;
    }
    if (fraction) {
      if (fraction > 1) return fraction;
      best = Math.max(best, fraction);
    }
  }
  return best;
}

/**
 * Fraction of the link consumed by one endpoint node — the entry point for the
 * plain family and the value link routing actually trims by.
 *
 * `boundingRadius` is the node's `_c`: a single radius that already covers the
 * whole node, in world units. Dividing by the link length converts it to a
 * fraction directly, no projection needed. If that alone already exceeds the
 * link there is no point looking at the detailed shapes, hence the early return.
 *
 * `shapes` is the node's `_cl`. When present it can only ever *increase* the
 * fraction, because the bounding radius is a lower bound on the node's reach
 * along an arbitrary direction while the shape list is exact.
 *
 * Unlike the shape helpers, this returns `0` rather than `-Infinity` when
 * nothing clips, since the caller wants a usable trim amount.
 */
export function endpointClipFraction(
  thickness, length, angle, boundingRadius, shapes, offsetX, offsetY,
) {
  let fraction = 0;
  if (boundingRadius) fraction = boundingRadius / length;
  if (fraction > 1) return fraction;
  if (shapes) {
    fraction = Math.max(fraction, shapesExitFraction(thickness, length, angle, shapes, offsetX, offsetY));
  }
  return fraction;
}

/**
 * Shrunk counterpart of `endpointClipFraction`.
 *
 * The bounding radius is inset by `shrink` and tested as a circle centred at
 * `(-shiftX, -shiftY)` — negated because `circleExitFraction` wants the centre
 * relative to the link origin whereas the shift is expressed as a displacement
 * of the shape. `shapesExitFractionShrunkAndShifted` receives the shift
 * unnegated and subtracts it itself; the two conventions agree.
 *
 * Seeds with `-Infinity` rather than `0`, so a caller that clips nothing gets
 * `-Infinity` back and must handle it. That is deliberate: this variant is used
 * where "no intersection" and "zero trim" mean different things.
 */
export function endpointClipFractionShrunk(
  length, sin, cos, boundingRadius, shapes, offsetX, offsetY, shiftX, shiftY, shrink,
) {
  let fraction = -Infinity;
  if (boundingRadius && boundingRadius > shrink) {
    fraction = circleExitFraction(length, sin, cos, boundingRadius - shrink, -shiftX, -shiftY);
  }
  if (fraction > 1) return fraction;
  if (shapes) {
    fraction = Math.max(
      fraction,
      shapesExitFractionShrunkAndShifted(
        length, sin, cos, shapes, offsetX, offsetY, shiftX, shiftY, shrink,
      ),
    );
  }
  return fraction;
}
